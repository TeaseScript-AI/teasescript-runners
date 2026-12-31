// What a creator would notice of what `apart` found (Q-777): each source's kinds, all of its runs together, and the
// lines that count them. A source's kinds are those of these that hold for one of its runs:
//   outcome      it ends otherwise: published, with errors, declined, thrown
//   new, gone    an error or a warning on the head alone or the base alone, told by its severity, code and place
//   reworded     one of both trees with other words
//   plan         the plan or its checks
//   diagnostics  another field, as a fix, of an error or a warning that both trees give, or that has another code at its
//                place on the head; or their order
//   not shown    what the replay recorded was not shown again, or not whole (`apart`'s `lacks`)
//   not made     it could not be made again
// and `analysis alone` only for a source of which none holds: every run shows what the replay recorded, whole, and that
// is in the answers, the record, the occurrences or the stops. A part of any other name is a kind by that name.
//
// The sources whose plan differs are counted once more, by the fields that differ there (`fieldsOf`): one field that a
// change gives every plan is then one line, and a source where another differs too stands in another (#9638).
import { counted, word } from "./by-change.mjs";

const KINDS = ["outcome", "new", "gone", "reworded", "plan", "diagnostics", "not shown"];
const ANALYSIS = ["answers", "record", "occurrences", "stops"];

/** An error or a warning as `apart-compile.mjs` tells it: `<severity> <code>`, `<path>:<line>:<column>`, its words. */
const TOLD = /^(\S+ \S+) (.*?:\d+:\d+) /su;
/** One told otherwise is only like itself, so that it is new or gone and never passed over. */
const codeOf = (text) => TOLD.exec(text)?.[1] ?? "of another form";
const placeOf = (text) => TOLD.exec(text)?.[2] ?? text;
const headOf = (text) => TOLD.exec(text)?.[0] ?? text;

/** `lost` and `gained` paired by `key`: those left of each, and how many pairs. */
function paired({ lost = [], gained = [] }, key) {
  const left = Map.groupBy(gained, key);
  const gone = lost.filter((text) => left.get(key(text))?.pop() === undefined);
  return { gone, new: [...left.values()].flat(), pairs: lost.length - gone.length };
}

/** What a run shows of the errors and warnings: the codes `new` and `gone`, and its kinds of them. */
function toldApart({ apart }) {
  const texts = apart["errors and warnings"] ?? {};
  const by = paired(texts, headOf);
  // (each lost or gained one that has no other at its place has one line under `diagnostics`; any more is another field)
  const { places = [], more = 0 } = apart.diagnostics ?? {};
  const atPlaces = paired(texts, placeOf);
  const fields = places.length + more > atPlaces.gone.length + atPlaces.new.length;
  return {
    new: by.new.map(codeOf),
    gone: by.gone.map(codeOf),
    kinds: [
      ...["new", "gone"].filter((kind) => by[kind].length > 0),
      ...(by.pairs > 0 ? ["reworded"] : []),
      ...(fields ? ["diagnostics"] : []),
    ],
  };
}

/** A row's kinds, in the order above; `lacks` says whether a run leaves something of what was recorded unsaid. */
export function kindsOf({ runs, failed }, lacks) {
  if (failed !== undefined) return ["not made"];
  const kinds = new Set(
    runs.flatMap((run) => [
      ...(run.base === run.head ? [] : ["outcome"]),
      ...toldApart(run).kinds,
      ...Object.keys(run.apart)
        .filter((name) => !["errors and warnings", "diagnostics", ...ANALYSIS].includes(name))
        .map((name) => (name === "checks" ? "plan" : name)),
      ...(lacks(run) ? ["not shown"] : []),
    ]),
  );
  if (kinds.size === 0) return ["analysis alone"];
  return [
    ...KINDS.filter((kind) => kinds.has(kind)),
    ...[...kinds].filter((k) => !KINDS.includes(k)),
  ];
}

/** A row's kinds as `apart` prints them and `--kind` takes them. */
export const kindName = ({ kinds }) => kinds.join("+");

/** How many lines of the plans' fields are printed, and how many fields in one. */
const [LINES, FIELDS] = [12, 20];
/** The fields in which a row's plans differ (`apart-compile.mjs`, `fieldsOf`), as one text. */
const fieldsOf = ({ runs }) =>
  JSON.stringify([...new Set(runs.flatMap(({ apart }) => apart.plan?.fields ?? []))].sort());
/** `fields` as they are printed: the first of them, and how many more. */
export const fieldsShown = (fields) =>
  fields.slice(0, FIELDS).join(", ") +
  (fields.length > FIELDS ? ` and ${fields.length - FIELDS} more fields` : "");

/** The rows whose plans differ, counted by those fields, the most first, each line with one of them. */
function linesOfPlans(rows) {
  const by = Map.groupBy(
    rows.filter(({ runs = [] }) => runs.some(({ apart }) => apart.plan !== undefined)),
    fieldsOf,
  );
  if (by.size === 0) return [];
  const lines = [...by].sort(([, a], [, b]) => b.length - a.length);
  return [
    "sources whose plan differs, by the fields that do:",
    ...lines
      .slice(0, LINES)
      .map(
        ([fields, of]) =>
          `  ${fieldsShown(JSON.parse(fields))}: ${of.length}, as ${of[0].part} ${of[0].place}`,
      ),
    ...(lines.length > LINES ? [`  and ${lines.length - LINES} more lines (--json)`] : []),
  ];
}

/** The counts of `rows`, each with its `kinds`, as lines: by those, then by outcome and by code, of sources each. */
export function linesNoticed(rows) {
  const runs = rows.flatMap((row, at) => (row.runs ?? []).map((run) => ({ at, ...run })));
  const line = (title, of, namesOf) => {
    const named = new Set(of.flatMap((run) => namesOf(run).map((name) => `${run.at} ${name}`)));
    if (named.size === 0) return [];
    return [`${title}: ${counted([...named].map((each) => each.slice(each.indexOf(" ") + 1)))}`];
  };
  const [stays, moves] = [true, false].map((same) =>
    runs.filter(({ base, head }) => (base === head) === same),
  );
  const by = [...Map.groupBy(rows, kindName)].sort(([, a], [, b]) => b.length - a.length);
  return [
    "sources by what a creator would notice:",
    ...by.map(
      ([name, of]) =>
        `  ${name}: ${of.length} (${counted(of.map(({ part }) => part))}), as ${of[0].part} ${of[0].place}`,
    ),
    ...line("outcomes", moves, ({ base, head }) => [`${word(base)} → ${word(head)}`]),
    ...["new", "gone"].flatMap((kind) => [
      ...line(`${kind}, the outcome the same`, stays, (run) => toldApart(run)[kind]),
      ...line(`${kind}, with another outcome`, moves, (run) => toldApart(run)[kind]),
    ]),
    ...linesOfPlans(rows),
  ];
}
