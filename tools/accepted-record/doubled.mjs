// The accepted record's entries that a landing would double without a conflict, as its pages merge by union
// (`.gitattributes`): two changes, or a change and main, that give one number to an entry of their own, or that edit one
// paragraph. `doubledEntries` finds them on the built tree; here the changes that hold each are named (Q-782). So are
// those whose lines leave a pointer or an index row wrong there (`pointers.mjs`, Q-794).

import { doubledEntries, entryHeadings, isRecordPage, keyedEntries, RECORD } from "./entries.mjs";
import { pointers } from "./pointers.mjs";

/** An entry's first paragraph, its bold title, which two versions of one entry share. */
const titleOf = ({ body }) => body.split("\n\n", 1)[0].replace(/\s+/gu, " ");
const textOf = (entries) => entries.map(({ page, body }) => `${page}\n${body}`).join("\n");
const placeOf = ([{ page, line }]) => `${page.slice(RECORD.length + 1)}:${line}`;

/**
 * The lines, for each number that `tip`, `changes` built on `main`, doubles and `main` does not, that name who holds it
 * and say what to do. Each change is `{ key, head, from }`, `from` the commit its head's own part begins at; `git` and
 * `spawn` run Git (`gitIn` in `integration.mjs`).
 */
export function doubledIn({ git, spawn }, { main, tip, changes }) {
  const textAt = (rev) => (page) => spawn(["show", `${rev}:${page}`]).stdout;
  const foundAt = (rev) => {
    const files = git(["ls-tree", "-rz", "--name-only", rev, "--", RECORD]).split("\0");
    return doubledEntries(files.filter(isRecordPage), textAt(rev)).findings;
  };
  const found = foundAt(tip);
  if (found.length === 0) return [];
  const saidOf = ({ message }) => message.replace(/ \(the first .*$/u, "");
  const mains = new Set(foundAt(main).map(saidOf));
  const added = found.filter((finding) => !mains.has(saidOf(finding)));
  const entriesAt = (rev, number) =>
    spawn(["grep", "-lzF", `r4-${number}`, rev, "--", RECORD])
      .stdout.split("\0")
      .map((name) => name.slice(rev.length + 1))
      .filter(isRecordPage)
      .flatMap((page) =>
        entryHeadings(textAt(rev)(page))
          .filter((entry) => entry.number === number)
          .map((entry) => ({ ...entry, page })),
      );
  let renumbered = 0;
  return [...new Map(added.map((finding) => [finding.number, finding]))].flatMap(
    ([number, { fileName, line, message }]) => {
      const own = changes
        .map(({ key, head, from }) => ({
          key,
          now: entriesAt(head, number),
          before: entriesAt(from, number),
        }))
        .filter(({ now, before }) => now.length > 0 && textOf(now) !== textOf(before));
      const onMain = { key: "main", now: entriesAt(main, number) };
      const givers = [
        ...(onMain.now.length > 0 ? [onMain] : []),
        ...own.filter(({ before }) => before.length === 0),
      ];
      const lines = givers.slice(1).flatMap(({ key, now }, index) => {
        const earlier = givers.slice(0, index + 1);
        if (earlier.some((giver) => textOf(giver.now) === textOf(now))) return [];
        const same = earlier.find((giver) => titleOf(giver.now[0]) === titleOf(now[0]));
        const first = same ?? earlier[0];
        const places = `(${placeOf(first.now)} and ${placeOf(now)})`;
        if (same !== undefined)
          return `${first.key} and ${key} hold two versions of the entry r4-${number} ${places}, which the accepted record's union merge joins without a conflict: merge ${first.key} into ${key} and keep one version there`;
        renumbered += 1;
        return (
          `${first.key} and ${key} each give r4-${number} to an entry of their own ${places}, which the accepted record's ` +
          `union merge joins without a conflict: give ${key}'s the number node tools/accepted-record/entry-numbers.mjs ` +
          `prints, there and where it is cited${renumbered > 1 ? ", once the number of the line before this one is pushed" : ""}`
        );
      });
      if (lines.length > 0) return lines;
      // (an edited entry, or a line that the merge put under an entry the change does not hold)
      const holders =
        own.length > 0
          ? own
          : changes.filter(
              ({ from, head }) =>
                spawn(["diff", "--quiet", from, head, "--", fileName]).status !== 0,
            );
      return `${holders.map(({ key }) => key).join(" and ")}: ${fileName}:${line}: ${message}`;
    },
  );
}

/** How many findings of one set of changes a line names, and where a finding turns to what to do, which the line says. */
const SHOWN = 5;
const TO_DO = /: (?=run |take |write |make |begin )/u;

/**
 * The paragraphs and table rows of `pages`, each its `page`, its lines `from` up to `to` (0-based), the entry it stands
 * in (`key`), the entry it points at or is the row of (`named`), and whether it is its entry's title.
 */
function paragraphsOf(pages) {
  const all = [];
  for (const [page, text] of pages) {
    const lines = text.split("\n");
    const { entries } = keyedEntries(text);
    for (let from = 0, to; from < lines.length; from = to) {
      to = from + 1;
      if (lines[from].trim() === "") continue;
      const row = lines[from].startsWith("|");
      while (!row && to < lines.length && lines[to].trim() !== "") to++;
      const entry = entries.find(({ line, end }) => from >= line - 1 && from < end - 1);
      const [, named] = /^(?:\*\*Change(?:s|d by) |\| )\[([\w-]+)\]/u.exec(lines[from]) ?? [];
      all.push({
        page,
        from,
        to,
        row,
        key: entry?.key,
        named,
        title:
          entry !== undefined &&
          from >= entry.line &&
          lines.slice(entry.line, from).every((line) => line.trim() === ""),
      });
    }
  }
  return all;
}

/**
 * Whether paragraph or row `at` is one that a finding of `pointers` is about: the one it stands on, or of the entries it
 * names one that points at another of them, or for a finding on the index a title or row.
 */
function concerns({ page, line, message }, at) {
  const keys = new Set(message.match(/\b(?:r4-\d+|section-[\w-]+)/gu));
  const onIndex = /\b(?:index|title)\b/u.test(message);
  if (at.page === page && line > at.from && line <= at.to) return true;
  if (at.row) return onIndex && keys.has(at.named);
  return keys.has(at.key) && (keys.has(at.named) || (onIndex && at.title));
}

/**
 * The lines, for the pointers and index rows wrong on `tip` and not so on `main`, that name the changes that wrote the
 * paragraphs and rows concerned (`concerns`) and say how to repair them. Each change is `{ key, head, from, sha }`, as
 * `doubledIn` has it, `sha` its commit on `tip`. Not seen: who took a paragraph out, whose line the merge brought back.
 */
export function misplacedIn({ git, spawn }, { main, tip, changes }) {
  const pagesAt = (rev) =>
    new Map(
      git(["ls-tree", "-rz", "--name-only", rev, "--", RECORD])
        .split("\0")
        .filter(isRecordPage)
        .map((file) => [file.slice(RECORD.length + 1), spawn(["show", `${rev}:${file}`]).stdout]),
    );
  const pages = pagesAt(tip);
  const { findings } = pointers(pages);
  if (findings.length === 0) return [];
  const idOf = ({ page, message }) => `${page}\t${message}`;
  const mains = new Set(pointers(pagesAt(main)).findings.map(idOf));
  const added = findings.filter((finding) => !mains.has(idOf(finding)));
  /** Per page, the commit that gave each line. */
  const blamed = new Map();
  const givers = (page) => {
    if (!blamed.has(page)) {
      const said = git(["blame", "-l", "-s", `${main}..${tip}`, "--", `${RECORD}/${page}`]);
      blamed.set(
        page,
        said.split("\n").map((line) => line.split(" ", 1)[0]),
      );
    }
    return blamed.get(page);
  };
  const paragraphs = paragraphsOf(pages);
  const holds = (upper, lower) =>
    spawn(["merge-base", "--is-ancestor", lower.head, upper.head]).status === 0;
  const byNames = new Map();
  for (const finding of added) {
    const shas = new Set(
      paragraphs
        .filter((at) => concerns(finding, at))
        .flatMap(({ page, from, to }) => givers(page).slice(from, to)),
    );
    let own = changes.filter(({ sha }) => shas.has(sha));
    // (a row or paragraph that a change took out)
    if (own.length === 0)
      own = changes.filter(({ from, head }) =>
        [finding.page, "README.md"].some(
          (page) => spawn(["diff", "--quiet", from, head, "--", `${RECORD}/${page}`]).status !== 0,
        ),
      );
    const names = own
      .map(({ key }) => key)
      .join(", ")
      .replace(/, (?=[^,]+$)/u, " and ");
    if (!byNames.has(names)) byNames.set(names, { own, found: [] });
    byNames.get(names).found.push(finding);
  }
  return [...byNames].map(([names, { own, found }]) => {
    // (one after another, as the landing takes a head from the last listed one it holds: with the changes a stacked one
    // stands on, and two merged into a third would bring their lines twice)
    const chain = changes.filter(
      (change, at) =>
        own.includes(change) || own.some((one) => changes.indexOf(one) > at && holds(one, change)),
    );
    const merges = chain.map(
      ({ key }, at) => `${at === 0 ? "main" : chain[at - 1].key} into ${key}`,
    );
    const shown = found
      .slice(0, SHOWN)
      .map(({ page, line, message }) => `${page}:${line}: ${message.split(TO_DO, 1)[0]}`);
    const more = found.length > SHOWN ? [`and ${found.length - SHOWN} more`] : [];
    return (
      `${names}: the accepted record as merged holds a wrong pointer or index row: ${[...shown, ...more].join("; ")}. ` +
      `Merge ${merges.join(", then ")}${merges.length > 1 ? ", and after each merge" : ", then"} run node ` +
      "tools/accepted-record/pointers.mjs --write there, do by hand what it asks, and commit"
    );
  });
}
