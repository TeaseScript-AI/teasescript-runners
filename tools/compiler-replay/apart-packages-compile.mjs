// What `apart-packages` (`apart-packages.mjs`, #9506) runs in its queue jobs, given to them with `places-apart.mjs` and
// `record-names.mjs` through `--in`: of the trees it needs their `dist/` and the head's `tests/families/packages.mjs`,
// whose runs it makes.
//
//   node apart-packages-compile.mjs <base tree> <head tree> <sources.jsonl> <i/N> <seconds> <MB> <folder>...
//
// Each line of the file whose number is i modulo N is a package, `{ part, place, root, name, input, runs }`, its folder
// `name` in the folder numbered `root`, `input` the digest of the files that the replay read there, each run `{ mode,
// check, trace, … }` to make on both trees, `check` its role in the replay's record (`analysis`, `compile` or `route`)
// and `trace` what that holds of each tree's charges, null where the tree had nothing to analyse. A package runs
// in a process of its own, of `<MB>` of heap, or three quarters of the job's memory where that is less, and `<seconds>`.
// Its line is its part and place and, per run, the run's own fields and:
//   base, head   how each tree's run ended: `answered`, `plan`, `errors`, `unparsed`, `declined` or `threw <class>`
//   apart        what differs, by part (`answers`, `checked`, `facts`, `plan`, `diagnostics`, `error`): `{ places, ways,
//                more }`, the count of places, and the first `WAYS` ways, the most frequent first, a way being one path
//                without its indexes and one kind of change: `{ way, count, first, base, head }`; nothing where the
//                record has the run's work alone apart, as its hashes then say that no part differs
//   work         `{ units, ledger, charged, traced }`: of an analysis, each tree's units (else null) and the counters its
//                ledger differs in, both as the record takes them; of every charge made in the run, which in an analysis
//                those for its answers and its checked result are too, `charged`: `{ units, charges, counters }`; whether
//                the traces differ. A counter is `[name, base, head]`, null where a tree has none
//   unlike       the trees whose charges are not those the replay recorded: this run is not the one it made
// A package whose process fails, or whose files are not of `input`, is `{ part, place, failed }`. Exit 0 when each package
// has its line.
//
// A package is private, so a line holds nothing of its text (`hider`): a value is shown only at a position known to hold
// the compiler's own words, ids, marks or offsets; any other is `[text <n>]`, `[number <n>]` or `[boolean <n>]`, the same
// n for the same one in that package on both trees.
import { spawnSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { SHOWN, placesApart } from "./places-apart.mjs";
import { RECORD_NAMES } from "./record-names.mjs";

/** The most ways of a part that are kept. */
const WAYS = 8;
/** The parts of a run whose places are compared. */
const PARTS = ["answers", "checked", "facts", "plan", "diagnostics", "error"];
/** The runner's own (`packages.mjs`). */
const GLOBALS = ["hostValue", "hostOther", "hostInit"];
const OCCURRENCE = "answers.occurrences[]";
const ITEM = `${OCCURRENCE}.items[]`;
const DIAGNOSTIC = "answers.diagnostics[]";
/**
 * Where a value is one of a set of the compiler's own, by its type in `src/`, never a text or a number of the script:
 * its part and its path, `[]` for any index. A position not named here, as one that a later change adds, stays hidden.
 */
const KNOWN = new Set([
  "answers.outcome",
  ...["offset", "route", "place.id"].map((field) => `${OCCURRENCE}.${field}`),
  ...["tag", "cert", "reasons", "context", "word"].map((field) => `${ITEM}.${field}`),
  ...["class", "kind", "code", "kinds[]", "rule.rule"].map((field) => `${DIAGNOSTIC}.${field}`),
  ...[`${OCCURRENCE}.obligations[]`, "answers.checks[]"].flatMap((obligation) => [
    `${obligation}.kind`,
    `${obligation}.against[]`,
  ]),
  "diagnostics[].code",
  "diagnostics[].severity",
]);
/** Where a number is a place in a file, in any part: in a source's site or span, or in a plan's (`PlanSourceLocation`). */
const PLACE =
  /\.(?:site|writer)\.(?:start|end|file)$|\.(?:span|sourceSpan)\.(?:[se][olc]|(?:start|end)\.(?:offset|line|column))$/u;
/** The objects whose fields the compiler alone names: a name there is shown though the script has the word too. */
const FIXED = new Set([
  "answers",
  OCCURRENCE,
  `${OCCURRENCE}.place`,
  `${OCCURRENCE}.obligations[]`,
  ITEM,
  `${ITEM}.writer`,
  DIAGNOSTIC,
  `${DIAGNOSTIC}.rule`,
  "answers.checks[]",
]);
/** The objects that hold a `PLACE`, which are such too: their own name is the compiler's, or it is hidden. */
const SITE = /\.(?:site|writer|(?:span|sourceSpan)(?:\.(?:start|end))?)$/u;

/** The names and words that the code of the built `trees` uses. */
function vocabularyOf(trees) {
  const words = new Set();
  for (const tree of trees)
    for (const file of readdirSync(path.join(tree, "dist", "src"), { recursive: true }))
      if (file.endsWith(".js"))
        for (const [word] of readFileSync(path.join(tree, "dist", "src", file), "utf8").matchAll(
          /[A-Za-z_$][\w$]*/gu,
        ))
          words.add(word);
  return words;
}

/**
 * `hide(value, at)` for one package: `value`, at the position `at`, without the package's text. A text or a number is
 * shown only at a position of `KNOWN` or `PLACE`, and a boolean only in the answers, whose booleans are marks. A field's
 * name is shown where the object is one of `FIXED` or a `SITE`, else only where it is one of `RECORD_NAMES` that the
 * package's text does not have as a word.
 */
function hider(vocabulary, texts) {
  const own = new Set(
    texts
      .join("\n")
      .toLowerCase()
      .match(/[\p{L}\p{N}_$]+/gu),
  );
  const hidden = new Map();
  const numbered = (value) => {
    if (!hidden.has(value)) hidden.set(value, `[${typeof value} ${hidden.size + 1}]`);
    return hidden.get(value).replace("string", "text");
  };
  const isWord = (text) => text.split(/[ -]/u).every((word) => vocabulary.has(word));
  const isShown = (value, at) => {
    if (typeof value === "boolean") return at.startsWith("answers.");
    if (typeof value === "string") return KNOWN.has(at) && isWord(value);
    return Number.isInteger(value) && (KNOWN.has(at) || PLACE.test(at));
  };
  const hide = (value, at) => {
    if (value === null || value === undefined) return value;
    if (typeof value !== "object") return isShown(value, at) ? value : numbered(value);
    if (Array.isArray(value)) return value.map((each) => hide(each, `${at}[]`));
    const isNamed =
      FIXED.has(at) || SITE.test(at)
        ? isWord
        : (key) => RECORD_NAMES.has(key) && !own.has(key.toLowerCase());
    return Object.fromEntries(
      Object.entries(value).map(([key, each]) => {
        // (below a field that the script may have named no position is known)
        const name = isNamed(key) ? key : numbered(key);
        return [name, hide(each, `${at}.${name}`)];
      }),
    );
  };
  return hide;
}

/** A built tree's modules, its ledger's charges counted in `work` while a run is made. */
async function load(root) {
  const at = (file) => import(pathToFileURL(path.join(root, "dist", file)).href);
  const tree = {
    ...(await at("src/compiler.js")),
    ...(await at("src/type-inference/core/backend.js")),
    ...(await at("src/type-inference/core/answers.js")),
    ...(await at("src/type-inference/core/check-result/check-result.js")),
    ...(await at("tests/helpers/type-core-held-host.js")),
    ...(await at("tests/helpers/type-core-oracles-answers.js")),
    requestOf: (await at("tests/helpers/type-core-analysis.js")).coreRequest,
    work: null,
  };
  const { WorkLedger } = await at("src/type-inference/core/budget.js");
  const { charge } = WorkLedger.prototype;
  WorkLedger.prototype.charge = function (counter, units = 1) {
    const { work } = tree;
    if (work !== null) {
      work.charges += 1;
      work.units += units;
      work.counters.set(counter, (work.counters.get(counter) ?? 0) + units);
      // (the runner's own fold, so that a trace can be held to the one it recorded)
      for (const c of Buffer.from(`${counter}:${units}`, "latin1")) {
        work.a = Math.imul(work.a ^ c, 16777619) >>> 0;
        work.b = Math.imul(work.b ^ c, 2246822519) >>> 0;
      }
      work.a = Math.imul(work.a ^ 0xff, 16777619) >>> 0;
    }
    return charge.call(this, counter, units);
  };
  return tree;
}

/** The answers' text (`everyAnswer`) as a value, each occurrence's fields named. */
function answersIn(text) {
  const { occurrences, ...rest } = JSON.parse(text);
  const named = ([offset, route, place, obligations, items, ...more]) => ({
    offset,
    route,
    place,
    obligations,
    items,
    ...(more.length > 0 && { more }),
  });
  return { ...rest, occurrences: occurrences.map(named) };
}

/** The analysis past the gates, into `values`: how it ended. */
function analysed(tree, files, values, encoded) {
  const request = tree.requestOf(files, GLOBALS);
  if (request === null) return "unparsed";
  const { work } = tree;
  const answers = tree.analyseCore(request);
  work.analysis = work.units;
  values.answers = answersIn(tree.everyAnswer(answers));
  // (as the runner takes them: the checked result charges more)
  work.ledger = new Map(answers.budget.counts);
  values.checked = encoded(tree.checkedResult(answers, request));
  return "answered";
}

/** A creator's compile, or the research route's, into `values`: how it ended. */
function compiled(tree, role, files, values, encoded) {
  const backend = {
    ...tree.CORE_BACKEND,
    analyze(request) {
      const outcome =
        role === "route" ? tree.coreOutcome(request, "past") : tree.CORE_BACKEND.analyze(request);
      values.checked = encoded(outcome.checked);
      values.facts = encoded(outcome.facts());
      return outcome;
    },
  };
  const result = tree.compileProjectWithBackend(files, { globals: GLOBALS }, backend);
  values.diagnostics = result.diagnostics;
  if (result.plan == null) return "errors";
  const { version: _version, ...plan } = result.plan;
  values.plan = plan;
  return "plan";
}

/** One run on a tree: how it ended, its values by part, and its work. */
function made(tree, { mode, check: role }, files, encoded) {
  const work = {
    charges: 0,
    units: 0,
    a: 2166136261,
    b: 3266489917,
    counters: new Map(),
    analysis: null,
    ledger: new Map(),
  };
  const values = {};
  const run = () =>
    role === "analysis"
      ? analysed(tree, files, values, encoded)
      : compiled(tree, role, files, values, encoded);
  let ended;
  tree.work = work;
  try {
    ended = tree.HELD_MODES.find(({ name }) => name === mode).run(run);
  } catch (error) {
    const { what, site } = error;
    values.error = { message: String(error?.message), what, site };
    ended =
      error?.name === "CandidateOutsideSlice" ? "declined" : `threw ${error?.constructor?.name}`;
  } finally {
    tree.work = null;
  }
  // (the runner records no trace where there was nothing to analyse, and all units of an analysis that threw)
  const trace =
    ended === "unparsed"
      ? null
      : `${work.charges}/${work.units}/${work.a.toString(16)}${work.b.toString(16)}`;
  if (values.error !== undefined || work.analysis === null) work.analysis = work.units;
  return { ended, values, work, trace };
}

const cut = (value) => {
  const text = value === undefined ? "none" : JSON.stringify(value);
  return text.length > SHOWN ? `${text.slice(0, SHOWN)}…` : text;
};
/** What tells one way from another in a value: itself where it is a word or a mark, else only its type. */
const sortOf = (value) => {
  if (typeof value === "string") return value.startsWith("[") ? "text" : value;
  return typeof value === "number" || (value !== null && typeof value === "object")
    ? typeof value
    : String(value);
};

/** Where two values differ, by the ways they do, as the header gives it; null where they do not. */
function waysOf(was, is) {
  const ways = new Map();
  let places = 0;
  for (const [at, base, head] of placesApart(was, is)) {
    places += 1;
    const way = at.replace(/\[\d+\]/gu, "[]").replace(/\[(text|number) \d+\]/gu, "[$1]");
    const key = [way, sortOf(base), sortOf(head)].join("\n");
    if (!ways.has(key))
      ways.set(key, { way, count: 0, first: at, base: cut(base), head: cut(head) });
    ways.get(key).count += 1;
  }
  const sorted = [...ways.values()].sort((a, b) => b.count - a.count);
  return places === 0
    ? null
    : { places, ways: sorted.slice(0, WAYS), more: Math.max(0, sorted.length - WAYS) };
}

/** The counters that differ between two maps of them, each with both numbers. */
const countersApart = (was, is) =>
  [...new Set([...was.keys(), ...is.keys()])]
    .map((name) => [name, was.get(name) ?? null, is.get(name) ?? null])
    .filter(([, base, head]) => base !== head);

/** A run's row, made on both trees. */
function rowOf(trees, run, files, encoded, hide) {
  const [b, h] = trees.map((tree) => made(tree, run, files, encoded));
  const apart = {};
  const isWork = ["counts", "trace"].includes(run.recorded);
  for (const part of isWork ? [] : PARTS) {
    // (a part that one tree's run did not come to is in how it ended)
    if (!(part in b.values && part in h.values)) continue;
    const [was, is] = [b, h].map(({ values }) => hide(values[part], part));
    const ways = waysOf(was, is);
    if (ways !== null) apart[part] = ways;
  }
  const { trace, ...own } = run;
  return {
    ...own,
    base: b.ended,
    head: h.ended,
    apart,
    work: {
      units: run.check === "analysis" ? [b.work.analysis, h.work.analysis] : null,
      ledger: countersApart(b.work.ledger, h.work.ledger),
      charged: {
        units: [b.work.units, h.work.units],
        charges: [b.work.charges, h.work.charges],
        counters: countersApart(b.work.counters, h.work.counters),
      },
      traced: b.trace !== h.trace,
    },
    unlike: ["base", "head"].filter((_, tree) => [b, h][tree].trace !== trace[tree]),
  };
}

/** The child: one package, from stdin, its runs on both trees. */
async function onePackage() {
  const { roots, folder, name, part, place, input, runs } = JSON.parse(readFileSync(0, "utf8"));
  const { encode, filesOf, inputOf } = await import(
    pathToFileURL(path.join(roots[1], "tests", "families", "packages.mjs")).href
  );
  const files = filesOf(folder);
  if (inputOf(files) !== input) {
    const failed = "its files are not those that the replay read";
    process.stdout.write(`${JSON.stringify({ part, place, failed })}\n`);
    return;
  }
  const trees = [await load(roots[0]), await load(roots[1])];
  const texts = [name, ...files.flatMap((file) => [file.path, file.source])];
  const hide = hider(vocabularyOf(roots), texts);
  const encoded = (value) => JSON.parse(encode(value));
  const rows = runs.map((run) => rowOf(trees, run, files, encoded, hide));
  process.stdout.write(`${JSON.stringify({ part, place, runs: rows })}\n`);
}

/** Why a package's process gave no line, without a word of what it wrote. */
function failureOf({ error, signal, status, stderr }, seconds) {
  if (error?.code === "ETIMEDOUT") return `not ended in ${seconds} s`;
  if (/heap out of memory|Reached heap limit/u.test(stderr)) return "out of memory";
  return signal ?? error?.code ?? `exit ${status}`;
}

if (process.argv[2] === "--one") await onePackage();
else {
  const [base, head, file, slot, seconds, memory, ...folders] = process.argv.slice(2);
  const [i, n] = slot.split("/").map(Number);
  const heap = Math.min(memory, Math.floor((process.env.SX_MEM_MIB ?? Infinity) * 0.75));
  const mine = readFileSync(file, "utf8")
    .split("\n")
    .filter((line, at) => line !== "" && at % n === i);
  for (const { root, ...source } of mine.map((line) => JSON.parse(line))) {
    const { part, place, name } = source;
    const folder = path.join(folders[root], name);
    const child = spawnSync(
      process.execPath,
      [`--max-old-space-size=${heap}`, fileURLToPath(import.meta.url), "--one"],
      {
        input: JSON.stringify({ roots: [base, head], folder, ...source }),
        encoding: "utf8",
        timeout: seconds * 1000,
        maxBuffer: 1 << 28,
        env: { ...process.env, NODE_OPTIONS: "" },
      },
    );
    process.stdout.write(
      child.status === 0
        ? child.stdout
        : `${JSON.stringify({ part, place, failed: failureOf(child, seconds) })}\n`,
    );
  }
}
