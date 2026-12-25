// What `ask.mjs` runs for each version, in a small question of its own on that version's built tree; also by itself:
//
//   SX_TREE=BUILT_TREE OUT=FOLDER node tools/moment-table/play.mjs CASES.json WATCH VERSION PART
//
// WATCH is `tests/helpers/type-core/moment-watch.ts` of this checkout, which plays the scripts of every version and says
// what a run does not show; what it imports comes from the built tree. CASES.json is a list of `{ files, options, runs,
// ask }`, as `ask.mjs` makes it: the options of the compile, the host values of each run, and questions `{ what, name,
// path, expected }`. It writes `{ version, part, rows }` to `OUT/rows.json`, a row for each case, or `refused`, a word of
// `expected` that is no kind:
//   table      whether the walk made its table; `why` says why not
//   answers    for each question `{ answer, run, wrong, among }`: what `Moments` answers, `null` where the script has no
//              such value; the kinds that the runs brought there; whether the answer leaves out one of these, or what is
//              expected; and which place it is where several have the name
//   wrong      each other place, or part of its value, where a run brought a kind that the table does not allow
//   ended      how the first run ended; `null` where the script was not played, and `why` says why
//   unchecked  what the type checker has against the script, which then ran without its checks
import { readFileSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { join, posix, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { MARKS, said } from "./table.mjs";

const [file, watch, version, part] = process.argv.slice(2);
const built = (path) => pathToFileURL(join(process.env.SX_TREE, "dist", path)).href;
/** The steps the type checker gets for a script: some that the walk reads at once take it minutes. */
const CHECKED = 1_000_000;

const WATCH = pathToFileURL(resolve(watch)).href;
registerHooks({
  resolve: (specifier, context, next) =>
    context.parentURL === WATCH && specifier.startsWith(".")
      ? next(built(posix.join("tests/helpers/type-core", specifier)), context)
      : next(specifier, context),
});
const { allows, partsOf, watchMoments } = await import(WATCH);
const { CORE_BACKEND } = await import(built("src/type-inference/core/backend.js"));
const { propertyStep } = await import(built("src/type-inference/core/projection-steps.js"));
const { valueKindOf, VALUE_KINDS } = await import(built("src/values/value-kinds.js"));
const { compileProjectWithBackend } = await import(built("src/compiler.js"));

/** What the type checker says of a script without a fault or a value. */
let nothingSaid;
compileProjectWithBackend(
  [{ path: "main.tease", source: "exit" }],
  {},
  { name: "core", analyze: (request) => (nothingSaid = CORE_BACKEND.analyze(request)) },
);

/** The kinds that came to a part of a place, by the question about it. */
class Brought {
  #kinds = new Map();

  /** The kinds of `value` and of its parts. */
  add(when, place, value, path = []) {
    const key = JSON.stringify([when, place, path]);
    if (!this.#kinds.has(key)) this.#kinds.set(key, new Set());
    this.#kinds.get(key).add(valueKindOf(value));
    for (const [step, inner] of partsOf(value)) this.add(when, place, inner, [...path, step]);
  }

  at(when, place, path) {
    return [...(this.#kinds.get(JSON.stringify([when, place, path])) ?? [])].sort();
  }

  *[Symbol.iterator]() {
    for (const [key, kinds] of this.#kinds) yield [...JSON.parse(key), [...kinds].sort()];
  }
}

/** What the type checker gives for `request`, or what lets the script run without its checks, with `why`. */
function checkedOr(request) {
  let why;
  const { typeAnalysisWorkLimit = CHECKED, ...options } = request.options;
  const limit = Math.min(typeAnalysisWorkLimit, CHECKED);
  try {
    const outcome = CORE_BACKEND.analyze({
      ...request,
      options: { ...options, typeAnalysisWorkLimit: limit },
    });
    const error = outcome.checked.diagnostics.flat().find(({ severity }) => severity === "error");
    if (error === undefined) return { outcome, why: null };
    why = `${error.code} at line ${error.span.start.line + 1}`;
  } catch (error) {
    why = error.message;
  }
  const checked = { ...nothingSaid.checked, diagnostics: request.files.map(() => []) };
  return { outcome: { checked, facts: () => undefined }, why };
}

/** Where a place stands in its script. */
function textAt(program, place) {
  const { site } = program.place(place);
  if (site === null) return "no place in the source";
  const { path, source } = program.files[site.file];
  const lead = source.slice(0, site.start).split("\n");
  return `${path}:${lead.length}:${lead.at(-1).length + 1}`;
}

/** The places that a question can be about, and which of `Moments`' two questions it is. */
function placesOf({ what, name }, program) {
  if (what === "result") {
    const own = program.functions.filter((each) => each.name === name);
    return ["ever", own.map(({ result }) => result)];
  }
  const named = (place, ...kinds) => {
    const { kind } = program.place(place);
    return kinds.includes(kind.kind) && kind.name === name;
  };
  if (what === "ever")
    return [
      "ever",
      [...program.ownPlaces.keys()].filter((at) => named(at, "binding", "parameter")),
    ];
  const given = program.constraints.filter(
    ({ kind, how, into }) => kind === "store" && how === "initializer" && named(into, "binding"),
  );
  return ["now", given.map(({ value }) => value)];
}

const ask = (moments, when, place, path) =>
  when === "now" ? moments.now(place, path) : moments.mayHold(place, path);

/** What a run brought and the table does not allow, but for the questions `asked`: of a value at fault not its parts. */
function contradicted({ program, moments, brought }, asked) {
  const wrong = new Set();
  const lines = [];
  for (const [when, place, path, kinds] of brought) {
    if (path.some((_, end) => wrong.has(JSON.stringify([when, place, path.slice(0, end)]))))
      continue;
    const answer = ask(moments, when, place, path);
    const other = kinds.filter((kind) => !allows(answer, kind));
    if (other.length === 0) continue;
    const key = JSON.stringify([when, place, path]);
    wrong.add(key);
    if (asked.has(key)) continue;
    const where = [`${when} ${textAt(program, place)}`, ...path].join(", ");
    lines.push(`${where}: the run brings ${other.join("|")}, not ${said(answer)}`);
  }
  return lines;
}

/** The row of a case with the one run `hostValues`: a compile of its own, whose places have numbers of their own. */
function runOf({ files, options, ask: questions }, hostValues) {
  const brought = new Brought();
  let table;
  let unchecked = null;
  let ended = null;
  let refused;
  const analyze = (request, made) => {
    table = made;
    const { outcome, why } = checkedOr(request);
    unchecked = why;
    return outcome;
  };
  const arrived = (when, place, value) => {
    // (without the checks a value of any kind comes to a place of a written type)
    const { written = null } = table.program.place(place).kind;
    if (when === "now" || written === null || unchecked === null) brought.add(when, place, value);
  };
  try {
    ({ ended, refused } = watchMoments(files, { ...options, hostValues, analyze, arrived }));
  } catch (error) {
    refused = [`${error.name}: ${error.message.split("\n")[0]}`];
  }
  // (the watch counts a line from 0)
  const why = refused[0]?.replace(/ at line \d+$/u, "");
  if (table === undefined) return { table: false, why };
  const { program, moments } = table;
  const asked = new Set();
  const answers = questions.map((question) => {
    const [when, places] = placesOf(question, program);
    if (places.length === 0) return { answer: null, run: [] };
    const [place] = places;
    // (`element` is the step to a collection's; the others that a property may be called stand quoted in the table)
    const path = question.path.map((step) =>
      step === "element" || step.startsWith("'") ? step : propertyStep(step),
    );
    asked.add(JSON.stringify([when, place, path]));
    const among =
      places.length > 1 ? `the first of ${places.length}, ${textAt(program, place)}` : undefined;
    return { answer: ask(moments, when, place, path), run: brought.at(when, place, path), among };
  });
  const wrong = contradicted({ program, moments, brought }, asked);
  return { table: true, answers, wrong, ended, why, unchecked };
}

/** Whether `answer` leaves out a kind that a run brought, or one of what is expected, in each of its ways. */
const contradicts = (answer, run, expected) =>
  run.some((kind) => !allows(answer, kind)) ||
  (expected !== null &&
    !expected.some((kinds) => kinds.every((kind) => MARKS.includes(kind) || allows(answer, kind))));

function rowOf(asked) {
  const runs = asked.runs.map((hostValues) => runOf(asked, hostValues));
  const failed = runs.find(({ table }) => !table) ?? runs.find(({ ended }) => ended === null);
  if (failed?.table === false) return failed;
  const [first] = runs;
  const answers = first.answers.map(({ answer, among }, at) => {
    const run = [...new Set(runs.flatMap((each) => each.answers[at].run))].sort();
    const wrong = answer !== null && contradicts(answer, run, asked.ask[at].expected);
    return { answer, run, wrong, among };
  });
  return { ...(failed ?? first), answers, wrong: [...new Set(runs.flatMap(({ wrong }) => wrong))] };
}

/** The first word among the KINDS of the cases that no answer has. */
function unknownKind(cases) {
  const words = new Set([...Object.keys(VALUE_KINDS), ...MARKS]);
  return cases
    .flatMap(({ ask: questions }) => questions.flatMap(({ expected }) => expected?.flat() ?? []))
    .find((word) => !words.has(word));
}

const cases = JSON.parse(readFileSync(file, "utf8"));
const refused = unknownKind(cases);
const rows = refused === undefined ? cases.map(rowOf) : [];
writeFileSync(
  join(process.env.OUT, "rows.json"),
  JSON.stringify({ version: Number(version), part: Number(part), refused, rows }),
);
console.log(`${rows.length} scripts asked`);
