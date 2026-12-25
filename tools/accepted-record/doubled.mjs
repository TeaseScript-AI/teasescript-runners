// The accepted record's entries that a landing would double without a conflict, as its pages merge by union
// (`.gitattributes`): two changes, or a change and main, that give one number to an entry of their own, or that edit one
// paragraph. `doubledEntries` finds them on the built tree; here the changes that hold each are named (Q-782).

import { doubledEntries, entryHeadings, isRecordPage, RECORD } from "./entries.mjs";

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
