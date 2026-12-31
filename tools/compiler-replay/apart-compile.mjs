// What `apart` (`apart.mjs`, #8680) and `messages` (`messages.mjs`, Q-739) run in their queue jobs, given to them through
// `--in`, so that it needs nothing of the trees but their `dist/`: a tree from before this module is compared as any other.
//
//   node apart-compile.mjs <base tree> <head tree> <sources.jsonl> <i/N> [<at once>]
//
//   node apart-compile.mjs <tree> - <sources.jsonl> <i/N> [<at once>]    (`apart --by-change`, `by-change.mjs`)
//
// Each line of the file whose number is i modulo N is a source, `{ part, place, files, globals, runs }`, each run `{ mode,
// check, … }` to make on both trees; with `unknown: true`, one that uses names nothing gives it (`TSV002` on the base) has
// each run a second time with those as globals too, its row `hosted` with them. Each source runs in a process of its own,
// or shares it with so many others (`<at once>`), its flags this one's (the heap, and `--expose-gc`, as the replay's
// child has it), which prints its line: the source's part and place and, per run, its own fields and:
//   base, head   how each tree's run ended: `plan`, `errors`, `declined: <what>`, `threw: <first line>` or `unparsed`
//   ended        the word before the colon of each, and `refused` for a throw at a limit of the compiler
//   apart        what differs, by part: `{ lost, gained }` for the published errors and warnings, each `<severity> <code>
//                <path>:<line>:<column> <message>`, and for the checks, each its JSON; for every other part `{ places,
//                more }`, the first `PLACES` places as `[path, base, head]`, and how many more there are. A value's JSON is
//                cut to `SHOWN` characters, around the first that differs. Of two lists of other lengths, each item that
//                one holds more often than the other, and whether the rest stand in another order; of two objects, also
//                keys in another order, as the replay compares their text
//   unasked      where the oracle left nodes unanswered (`unanswered`), each tree's count and why: what they hold is not
//                compared
// A run is made as the replay made it: an area's publication (`publicationParts`: its answers, record, occurrences and
// route) or stop set, in the oracle library's mode; the set's compile on the route, in the held mode of its name. The
// parts are `answers`, `record`, `occurrences`, `plan`, `checks` (each `typeCheck` a plan holds, wherever it stands),
// `errors and warnings`, `diagnostics` (every other field, as an order or a fix: of those that both trees give, by their
// index among these; of one lost and one gained at the same place, by it; of any other lost or gained, whole; and their
// order, where those both trees give or reword stand in another) and `stops`.
// On one tree alone a run is `{ mode, check, outcome, unasked, parts }`: how it ended, that tree's unanswered nodes, and
// a hash of each part. The plan is compared without its version field.
// A source whose process fails is `{ part, place, failed }`. Exit 0 when each source has its line.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const PLACES = 6;
const SHOWN = 200;
const cut = (text) => (text.length > SHOWN ? `${text.slice(0, SHOWN)}…` : text);
/** How many characters two texts begin with alike. */
function alike(a, b) {
  let same = 0;
  while (same < a.length && a[same] === b[same]) same += 1;
  return same;
}
/** Two texts that differ, cut around the first character that differs. */
function cutBoth(a, b) {
  const from = Math.max(a.length, b.length) > SHOWN ? Math.max(0, alike(a, b) - 60) : 0;
  return [a, b].map((text) => `${from > 0 ? "…" : ""}${cut(text.slice(from))}`);
}
const jsonOf = (value) => (value === undefined ? "none" : JSON.stringify(value));
/** A place as it is shown, `[path, base, head]`; an item that one tree alone has is cut against the one `beside` it. */
function placeShown([at, a, b, beside]) {
  if (beside === undefined) return [at, ...cutBoth(jsonOf(a), jsonOf(b))];
  const [own] = cutBoth(jsonOf(a ?? b), jsonOf(beside));
  return a === undefined ? [at, "none", own] : [at, own, "none"];
}
const firstLine = (error) => String(error?.stack ?? error).split("\n", 1)[0];

/** A built tree's modules that make a run. */
async function load(tree) {
  const at = (file) => import(pathToFileURL(path.join(tree, "dist", file)).href);
  return {
    ...(await at("tests/helpers/type-core-oracles-modes.js")),
    ...(await at("tests/helpers/type-core-oracles-publication.js")),
    ...(await at("tests/helpers/type-core-oracles-stops.js")),
    ...(await at("tests/helpers/type-core-held-host.js")),
  };
}

/** A part of a publication: its element's JSON, which holds the part's own as a text, or null where there is none. */
const partOf = (text) => {
  const own = JSON.parse(text);
  return own === null ? null : JSON.parse(own);
};

/** A published route as its parts: the plan without its version (#8593), and its diagnostics. */
function routeParts({ plan: whole, diagnostics = [], outside }) {
  if (outside !== undefined) return { outcome: `declined: ${outside}`, parts: {} };
  if (whole == null) return { outcome: "errors", parts: { plan: null, diagnostics } };
  // (taken out, not left undefined, as `placesApart` compares the order of the names)
  const { version: _version, ...plan } = whole;
  return { outcome: "plan", parts: { plan, diagnostics } };
}

/** One run on a tree: how it ended and its parts, each a value. */
function made(tree, { files, globals = ["hostValue"] }, { mode, check }) {
  try {
    if (check === null) {
      const held = tree.HELD_MODES.find(({ name }) => name === mode);
      return routeParts(JSON.parse(held.run(() => tree.publishedRoute(files, globals)).text));
    }
    const at = tree.MODES.find(
      (m) => `${m.reversed ? "rev" : "src"}-${m.unshared ? "off" : "on"}` === mode,
    );
    if (check !== "publication") {
      const allowance = check.replace(/^stops /u, "");
      const stops = tree.stopSet(files, at, globals, allowance === "natural" ? null : +allowance);
      if (stops === null) return { outcome: "unparsed", parts: {} };
      // (`record` is a JSON text of its own; a stop set from before it has none)
      const record = stops.record === undefined ? undefined : JSON.parse(stops.record);
      return { outcome: "stops", parts: { stops: { ...stops, record } } };
    }
    const whole = tree.publicationParts(files, at, globals);
    if (whole === null) return { outcome: "unparsed", parts: {} };
    const { outcome, parts } = routeParts(partOf(whole.route));
    return {
      outcome,
      ...(whole.unanswered > 0 && {
        unasked: `${whole.unanswered} nodes unanswered (${JSON.stringify(whole.unansweredBy)})`,
      }),
      parts: {
        answers: partOf(whole.answers),
        record: partOf(whole.record),
        occurrences: whole.occurrences.map((text) => JSON.parse(text)),
        ...parts,
      },
    };
  } catch (error) {
    return { outcome: `threw: ${firstLine(error)}`, parts: {} };
  }
}

/** The indexes of the texts in `list` that `other` does not hold as often. */
function beyond(list, other) {
  const held = new Map();
  for (const text of other) held.set(text, (held.get(text) ?? 0) + 1);
  return list.flatMap((text, at) => {
    const left = held.get(text) ?? 0;
    held.set(text, left - 1);
    return left > 0 ? [] : [at];
  });
}

/** Each place where two lists of other lengths differ: an index into one of them names no item of the other. */
function* itemsApart(a, b, at) {
  yield [`${at}.length`, a.length, b.length];
  const [was, is] = [a, b].map((list) => list.map((item) => JSON.stringify(item)));
  const [lost, gained] = [beyond(was, is), beyond(is, was)];
  // (a long item is told from the one of the other list that begins most like it)
  const beside = (text, texts, list, others) =>
    text.length <= SHOWN || others.length === 0
      ? undefined
      : list[
          others.reduce((best, i) => (alike(text, texts[i]) > alike(text, texts[best]) ? i : best))
        ];
  const items = [
    ...lost.map((i) => [i, a[i], undefined, beside(was[i], is, b, gained)]),
    ...gained.map((i) => [i, undefined, b[i], beside(is[i], was, a, lost)]),
  ];
  for (const [i, ...values] of items.sort(([i], [j]) => i - j)) yield [`${at}[${i}]`, ...values];
  const rest = [was.filter((_, i) => !lost.includes(i)), is.filter((_, i) => !gained.includes(i))];
  const first = rest[0].findIndex((text, i) => text !== rest[1][i]);
  if (first !== -1)
    yield [`${at} (the others' order)`, ...rest.map((texts) => JSON.parse(texts[first]))];
}

/** Each place where two values differ, `[path, base, head]`. */
function* placesApart(a, b, at = "") {
  if (Object.is(a, b)) return;
  const nested = [a, b].every((v) => v !== null && typeof v === "object");
  if (!nested || Array.isArray(a) !== Array.isArray(b)) yield [at || "(whole)", a, b];
  else if (Array.isArray(a) && a.length !== b.length) yield* itemsApart(a, b, at);
  else {
    const own = (value, key) => (Object.hasOwn(value, key) ? value[key] : undefined);
    const order = [Object.keys(a), Object.keys(b)];
    for (const key of new Set(order.flat()))
      yield* placesApart(
        own(a, key),
        own(b, key),
        Array.isArray(a) ? `${at}[${key}]` : `${at}.${key}`,
      );
    const [was, is] = [
      order[0].filter((k) => order[1].includes(k)),
      order[1].filter((k) => order[0].includes(k)),
    ];
    if (was.some((key, i) => key !== is[i])) yield [`${at} (key order)`, was, is];
  }
}

/** A diagnostic's file and start, as a creator reads them, and the diagnostic whole; its other fields. */
const startOf = ({ path: file, span }) =>
  `${file ?? ""}:${(span?.start?.line ?? 0) + 1}:${(span?.start?.column ?? 0) + 1}`;
const told = (each) => `${each.severity} ${each.code} ${startOf(each)} ${each.message}`;
const untold = ({ severity: _s, code: _c, path: _p, message: _m, ...rest }) => rest;
/**
 * Where diagnostics that are not told alike differ besides, `alone` the indexes in each of `lists` of those one tree
 * alone tells: a lost and a gained one at one start in their other fields, any other in all of those, and the order in
 * which the ones that both trees tell or reword stand.
 */
function* untoldApart(lists, alone) {
  const [lost, left] = alone.map((indexes, tree) => indexes.map((i) => lists[tree][i]));
  const reworded = new Map();
  for (const was of lost) {
    const near = left.filter((is) => startOf(is) === startOf(was));
    const is = near.find(({ code }) => code === was.code) ?? near[0];
    if (is === undefined) yield [`${startOf(was)} ${was.code}`, untold(was), undefined];
    else {
      left.splice(left.indexOf(is), 1);
      reworded.set(was, told(is)).set(is, told(is));
      yield* placesApart(untold(was), untold(is), `${startOf(was)} ${was.code} `);
    }
  }
  for (const is of left) yield [`${startOf(is)} ${is.code}`, undefined, untold(is)];
  const [was, is] = lists.map((list, tree) =>
    list
      .filter((each, i) => reworded.has(each) || !alone[tree].includes(i))
      .map((each) => reworded.get(each) ?? told(each)),
  );
  if (reworded.size > 0 && was.some((text, i) => text !== is[i])) yield ["(order)", was, is];
}
/** Every check a plan holds (`typeCheck`), as its JSON, in the plan's order. */
function checksOf(value) {
  if (value === null || typeof value !== "object") return [];
  return Object.entries(value).flatMap(([key, held]) => [
    ...(key === "typeCheck" ? [JSON.stringify(held)] : []),
    ...checksOf(held),
  ]);
}

/** What two runs' parts differ in, by part, as the header gives it. */
function partsApart(base, head) {
  const apart = {};
  const both = (name) => [base, head].map(({ parts }) => parts[name]);
  const byText = (name, [was, is]) => {
    const [lost, gained] = [beyond(was, is), beyond(is, was)];
    if (lost.length + gained.length > 0)
      apart[name] = { lost: lost.map((i) => was[i]), gained: gained.map((i) => is[i]) };
    return [lost, gained];
  };
  const byPlace = (name, [was, is], more = []) => {
    const places = [...placesApart(was, is), ...more];
    if (places.length > 0)
      apart[name] = {
        places: places.slice(0, PLACES).map(placeShown),
        more: Math.max(0, places.length - PLACES),
      };
  };
  const diagnostics = both("diagnostics").map((list) => list ?? []);
  const alone = byText(
    "errors and warnings",
    diagnostics.map((list) => list.map(told)),
  );
  byPlace(
    "diagnostics",
    diagnostics.map((list, tree) => list.filter((_, i) => !alone[tree].includes(i))),
    untoldApart(diagnostics, alone),
  );
  const plans = both("plan");
  // (a part that one tree's run did not come to, a plan among them, is in how it ended)
  if (plans.every((plan) => plan != null)) {
    byText("checks", plans.map(checksOf));
    byPlace("plan", plans);
  }
  for (const name of ["answers", "record", "occurrences", "stops"])
    if (name in base.parts && name in head.parts) byPlace(name, both(name));
  return apart;
}

/** The names a script uses that nothing gives it, by a run's diagnostics. */
const unknownNames = ({ parts }, files) => [
  ...new Set(
    (parts.diagnostics ?? []).flatMap(({ code, path: file, span }) => {
      const source = files.find((each) => each.path === file)?.source;
      return code !== "TSV002" || source === undefined || span === undefined
        ? []
        : [source.slice(span.start.offset, span.end.offset)];
    }),
  ),
];

/** A run's row, made on both trees; with `unknown`, its second one too where it uses unknown names. */
function rowsOf(base, head, source, run, unknown) {
  const [b, h] = [made(base, source, run), made(head, source, run)];
  const unasked = [b, h].map((each) => each.unasked ?? "all answered");
  const [was, is] = cutBoth(b.outcome, h.outcome);
  const row = {
    ...run,
    base: was,
    head: is,
    ended: [b, h].map(({ outcome }) =>
      outcome.startsWith("threw: TypeAnalysisRefused") ? "refused" : outcome.split(":", 1)[0],
    ),
    apart: partsApart(b, h),
    ...((b.unasked ?? h.unasked) === undefined ? {} : { unasked }),
  };
  const hosted = unknown === true ? unknownNames(b, source.files) : [];
  if (hosted.length === 0) return [row];
  const given = { ...source, globals: [...source.globals, ...hosted] };
  return [row, ...rowsOf(base, head, given, { ...run, hosted })];
}

/** A source's line. */
const lineOf = (base, head, { part, place, files, globals, runs, unknown }) =>
  JSON.stringify({
    part,
    place,
    runs: runs.flatMap((run) => rowsOf(base, head, { files, globals }, run, unknown)),
  });

const hashOf = (value) => createHash("sha256").update(jsonOf(value)).digest("hex").slice(0, 16);

/** A source's line on one tree alone. */
const lineOn = (tree, { part, place, files, globals, runs }) =>
  JSON.stringify({
    part,
    place,
    runs: runs.map(({ mode, check }) => {
      const { outcome, parts, unasked } = made(tree, { files, globals }, { mode, check });
      const { plan, diagnostics, ...values } = parts;
      if (plan != null) Object.assign(values, { plan, checks: checksOf(plan) });
      if (diagnostics !== undefined) {
        values["errors and warnings"] = diagnostics.map(told).toSorted();
        values.diagnostics = diagnostics.map((each) => [told(each), untold(each)]);
      }
      const hashes = Object.entries(values).map(([name, value]) => [name, hashOf(value)]);
      return { mode, check, outcome: cut(outcome), unasked, parts: Object.fromEntries(hashes) };
    }),
  });

if (process.argv[2] === "--one") {
  const { trees, sources } = JSON.parse(readFileSync(0, "utf8"));
  const [base, head] = [await load(trees[0]), trees[1] === "-" ? null : await load(trees[1])];
  for (const source of sources)
    process.stdout.write(`${head === null ? lineOn(base, source) : lineOf(base, head, source)}\n`);
} else {
  const [base, head, file, slot, batch = "1"] = process.argv.slice(2);
  const [i, n] = slot.split("/").map(Number);
  const sources = readFileSync(file, "utf8")
    .split("\n")
    .filter((line, at) => line !== "" && at % n === i)
    .map((line) => JSON.parse(line));
  // (what a process left without its line, as one that a source ended, is made again, each source by itself)
  const batches = [];
  for (let from = 0; from < sources.length; from += Number(batch))
    batches.push(sources.slice(from, from + Number(batch)));
  for (const some of batches) {
    const ran = spawnSync(
      process.execPath,
      [...process.execArgv, fileURLToPath(import.meta.url), "--one"],
      {
        input: JSON.stringify({ trees: [base, head], sources: some }),
        encoding: "utf8",
        maxBuffer: 1 << 28,
      },
    );
    const lines = ran.stdout.split("\n").slice(0, -1);
    process.stdout.write(lines.map((line) => `${line}\n`).join(""));
    const left = some.slice(lines.length);
    if (some.length > 1) batches.push(...left.map((source) => [source]));
    else if (left.length > 0) {
      const errors = ran.stderr.trim().split("\n");
      const failed = /heap out of memory|Reached heap limit/u.test(ran.stderr)
        ? "out of memory"
        : `${ran.signal ?? `exit ${ran.status}`}: ${cut(errors.find((text) => /^\w*Error\b/u.test(text)) ?? errors.at(-1))}`;
      process.stdout.write(
        `${JSON.stringify({ part: left[0].part, place: left[0].place, failed })}\n`,
      );
    }
  }
}
