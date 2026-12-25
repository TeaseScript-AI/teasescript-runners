// The errors and warnings of a compile as texts, `<severity> <code> <path>:<line>:<column> <message>`, and what two
// lists of them differ in; then, for `evidence-report`, what the packages' differ in (`packagesTold`), its lines and the
// text of the file with the places. Pure: it reads and writes nothing.
//
// `packagesTold` gives `packages`, each `{ package, at }`, `at` one entry for the base against the head (`change` null),
// then one for each change of a list that moves something, each `{ change, new, gone, reworded, ended, other }`: the
// counts by severity and code, a message once whichever modes give it; how the compiles end where they end otherwise;
// and whether a span, a fix or the order differs alone. `missing` holds the labels not told, by why, `notByChange` those
// told for the base against the head alone, by why, and `unlike` those that came out otherwise than the run recorded.

/** An error or a warning as a text, its line and column as a creator reads them. */
export const told = ({ severity, code, path, span, message }) =>
  `${severity} ${code} ${path ?? ""}:${(span?.start?.line ?? 0) + 1}:${(span?.start?.column ?? 0) + 1} ${message}`;

/** Such a text's parts, `said` its message. */
export function read(text) {
  const [, severity, code, start, said] = /^(\S+) (\S+) (.*?:\d+:\d+) (.*)$/su.exec(text);
  return { text, severity, code, start, said };
}

/**
 * The texts that one list alone holds, as `read`, each `[was, is]`: a lost and a gained one that start at one place are
 * one with other words, one of the same code before any other; any other has no `is` or no `was`.
 */
export function paired(lost, gained) {
  const [gone, left, pairs] = [lost.map(read), gained.map(read), []];
  for (const alike of [(was, is) => is.code === was.code, () => true])
    for (const was of gone.slice()) {
      const is = left.find((each) => each.start === was.start && alike(was, each));
      if (is === undefined) continue;
      gone.splice(gone.indexOf(was), 1);
      left.splice(left.indexOf(is), 1);
      pairs.push([was, is]);
    }
  return [...pairs, ...gone.map((was) => [was]), ...left.map((is) => [undefined, is])];
}

/** The texts of `list` that `other` does not hold as often. */
function beyond(list, other) {
  const held = new Map();
  for (const text of other) held.set(text, (held.get(text) ?? 0) + 1);
  return list.filter((text) => {
    const left = held.get(text) ?? 0;
    held.set(text, left - 1);
    return left <= 0;
  });
}

/** What two lists of texts differ in, whole texts compared first: `{ new, gone, reworded }`, a reworded one `[was, is]`. */
export function apartIn(was, is) {
  const out = { new: [], gone: [], reworded: [] };
  for (const [b, h] of paired(beyond(was, is), beyond(is, was)))
    if (b === undefined) out.new.push(h.text);
    else if (h === undefined) out.gone.push(b.text);
    else out.reworded.push([b.text, h.text]);
  return out;
}

const KINDS = ["new", "gone", "reworded"];
const kindOf = (text) => {
  const { severity, code } = read(text);
  return `${severity} ${code}`;
};
const nameOf = (item) =>
  typeof item === "string" ? kindOf(item) : [...new Set(item.map(kindOf))].join(" → ");

/** The items of several modes' lists as one list, each as often as the mode with the most of it has it. */
function union(lists) {
  const most = new Map();
  for (const list of lists) {
    const counts = new Map();
    for (const item of list) {
      const key = JSON.stringify(item);
      counts.set(key, (counts.get(key) ?? 0) + 1);
      most.set(key, Math.max(most.get(key) ?? 0, counts.get(key)));
    }
  }
  return [...most].flatMap(([key, n]) => Array(n).fill(JSON.parse(key)));
}

/** `items` counted by severity and code. */
function byCode(items) {
  const counts = {};
  for (const item of items) counts[nameOf(item)] = (counts[nameOf(item)] ?? 0) + 1;
  return counts;
}

/**
 * `{ changes, packages, missing, notByChange, unlike }` as the header gives it, without a text of a package: `rows` the lines of
 * `package-messages.mjs` by label, `changes` the list's names, `expected` the labels whose compiles differ in them.
 */
export function packagesTold({ rows, changes }, expected) {
  const out = { changes, packages: [], missing: {}, notByChange: {}, unlike: [] };
  for (const label of expected) {
    const row = rows[label] ?? { failed: "no line of it" };
    if (row.failed !== undefined) {
      (out.missing[row.failed] ??= []).push(label);
      continue;
    }
    if (row.notByChange !== undefined) (out.notByChange[row.notByChange] ??= []).push(label);
    if (row.runs.some(({ unlike }) => unlike.length > 0)) out.unlike.push(label);
    const changes = [...new Set(row.runs.flatMap(({ at }) => at.map(({ change }) => change)))];
    out.packages.push({
      package: label,
      at: changes.map((change) => {
        const of = row.runs.flatMap(({ at }) => at.filter((each) => each.change === change));
        return {
          change,
          ...Object.fromEntries(
            KINDS.map((kind) => [kind, byCode(union(of.map((each) => each[kind])))]),
          ),
          ended: [...new Set(of.flatMap(({ ended }) => (ended === null ? [] : ended.join(" → "))))],
          other: of.some(({ other }) => other),
        };
      }),
    });
  }
  return out;
}

const sum = (counts) => Object.values(counts).reduce((all, n) => all + n, 0);
const listed = (counts) =>
  Object.entries(counts)
    .sort(([a, m], [b, n]) => n - m || (a < b ? -1 : 1))
    .map(([code, n]) => `${code} ${n}`)
    .join(", ");

/** The entries `of` several packages as one text: each kind's count by code and in how many packages. */
function totalled(of) {
  const parts = KINDS.map((kind) => {
    const counts = {};
    for (const each of of)
      for (const [code, n] of Object.entries(each[kind])) counts[code] = (counts[code] ?? 0) + n;
    const packages = of.filter((each) => sum(each[kind]) > 0).length;
    return packages === 0
      ? `${kind} 0`
      : `${kind} ${sum(counts)} in ${packages} package${packages === 1 ? "" : "s"} (${listed(counts)})`;
  });
  const ended = of.filter((each) => each.ended.length > 0).length;
  const other = of.filter((each) => each.other).length;
  return [
    ...parts,
    ...(ended > 0 ? [`${ended} compiled otherwise`] : []),
    ...(other > 0 ? [`${other} with the same messages, another span, fix or order`] : []),
  ].join("; ");
}

/** One entry of a package as a text. */
const entryText = (each) =>
  [
    ...KINDS.filter((kind) => sum(each[kind]) > 0).map((kind) => `${kind} ${listed(each[kind])}`),
    ...(each.ended.length > 0 ? [`compiled ${each.ended.join(", ")}`] : []),
    ...(each.other ? ["the same messages, another span, fix or order"] : []),
  ].join("; ") || "nothing";

/**
 * `packagesTold`'s value as lines, with what the step adds to it: `file`, the one that holds the places, and `ask`, how
 * many changes of a list were not told apart, whether packages are left that can be, and the command that does either.
 */
export function toldLines({ changes, packages, missing, notByChange, unlike, file, ask }) {
  const at = (change) =>
    packages.flatMap(({ at: entries }) => entries.filter((each) => each.change === change));
  const several = changes.length > 1;
  const only = changes.length === 1 ? `, all at ${changes[0]}, the list's one change to src/` : "";
  const lines = [];
  if (packages.length > 0) {
    lines.push(`errors and warnings${only}: ${totalled(at(null))}`);
    for (const change of several ? changes : [])
      lines.push(
        `errors and warnings at ${change}: ${at(change).length === 0 ? "none" : totalled(at(change))}`,
      );
    for (const [why, labels] of Object.entries(notByChange))
      lines.push(
        `errors and warnings NOT TOLD BY CHANGE of ${labels.length}: ${why}: ${labels.join(", ")}`,
      );
    for (const { package: label, at: entries } of packages) {
      const [whole, ...moves] = entries;
      const by = moves.map((each) => `${entryText(each)} at ${each.change}`).join("; ");
      lines.push(`errors and warnings of ${label}: ${by === "" ? entryText(whole) : by}`);
    }
  }
  for (const [why, labels] of Object.entries(missing))
    lines.push(`errors and warnings NOT TOLD of ${labels.length}: ${why}: ${labels.join(", ")}`);
  if (unlike.length > 0)
    lines.push(
      `errors and warnings made again otherwise than the run recorded, of ${unlike.length}: ${unlike.join(", ")}`,
    );
  if (ask !== undefined) {
    const what = [
      ...(ask.list > 1 ? [`by change, of the list's ${ask.list} that touch src/`] : []),
      ...(ask.left ? ["of those not told"] : []),
    ].join(", and ");
    lines.push(
      `errors and warnings ${what} (a background command, which queues jobs and waits for them): ${ask.by}`,
    );
  }
  if (file !== undefined && packages.length > 0)
    lines.push(
      `errors and warnings with their places and words, the packages' own text, so keep it local: ${file}`,
    );
  return lines;
}

/** The file of places: each of `rows`, `[label, line]`, with its modes, its changes and their texts. */
export const placesText = (rows) =>
  rows
    .flatMap(([label, { runs }]) => [
      label,
      ...runs.flatMap(({ modes, at }) => [
        `  ${modes.join("; ")}`,
        ...at.flatMap((each) => [
          `    ${each.change === null ? "base against head" : `at ${each.change}`}${each.ended === null ? "" : `, compiled ${each.ended.join(" → ")}`}${each.other ? ": the same messages, another span, fix or order" : ""}`,
          ...each.new.map((text) => `      + ${text}`),
          ...each.gone.map((text) => `      - ${text}`),
          ...each.reworded.flatMap(([was, is]) => [`      was ${was}`, `      is  ${is}`]),
        ]),
      ]),
    ])
    .map((line) => `${line}\n`)
    .join("");
