#!/usr/bin/env node
// The analysis's compile errors by site over a folder of packages at a built tree, compared between two trees, and
// which fields of one package's answers differ between two trees (#5937). A package is a folder of the folder given, or
// a link to one, its project every `.tease` file below it, as `refusal-count.mjs` takes `--packages`.
//
//   node tools/analysis-sites.mjs count --packages DIR [--tree DIR] [--shard I/N] [--deadline SECONDS] [--names]
//   node tools/analysis-sites.mjs compare [--names] BASE_ROWS HEAD_ROWS
//   node tools/analysis-sites.mjs fields --packages DIR --package NAME|HASH --base DIR --head DIR
//     [--deadline SECONDS] [--names]
//   node tools/analysis-sites.mjs run --owner O --campaign C --base SHA --head SHA [--head-patch FILE] --packages DIR
//     [--shards N] [--timeout DURATION] [--deadline SECONDS] [--fresh-base]
//   node tools/analysis-sites.mjs report --owner O MERGE_ID
//
// `count` prints one JSON row per package (of shard I of N, 0-based, by name), each made in a child process cut off
// past `--deadline` (120 s of its own CPU time, as `refusal-count.mjs` cuts one), with no host globals: `name`, `paths`
// (its files', sorted), `route` (the compile's outcome on the candidate route: `plan`, `errors`, `refused`, `limit`,
// `internal error`, or `not reached` before the analysis) and `errors`, each `{ path, start, end, code }`: every
// `compile-error` of the core's result as the compiler reads it (`checkedResult` of `analyseCore` of the request the
// compile made, its static checks too), also where the route refuses; and every other error the compile gives: of the
// checks before the analysis (a name's, a load's), of syntax alone (a built-in call's shape) and of the checks after it
// (a markup colour's, a speaker's field read before it is assigned, a project's, as `TSV052`). Those after it do not run
// where the route refuses, nor the plan's and the flow's (`TSV052`, the speaker's) beside another error, so that such an
// error goes or comes with a refusal or an error beside it. Listed though the compiler shows it as a warning: an error
// in code that never runs. Not listed: a refusal's own `TSC014`, which `route` gives, and any warning, which
// `refusal-count.mjs` counts. Instead of `errors`: `analysis`, `limit` where the analysis stopped at a
// limit (`TypeAnalysisRefused`), else `threw <class>` for one of JavaScript's built-in error classes or `threw (another
// class)`, where the analysis or the compile before it threw; `cut`, `deadline` or `exit <code or signal>`, where the
// child did not end of itself, also named on stderr. A row holds names, paths and offsets of its package's text, so it
// stays where its package's name may be.
// `compare` reads each side's rows (a file, or every `.jsonl` file below a folder: gathered shards), each of one of the
// three forms above with its fields alone, a route, a cut, a class and a code of their forms, and prints the packages
// and the route's outcomes, the sites of the packages it compares, each site only one side has (by its package's name,
// path, offsets and code; a site twice on a side counted twice) as `PACKAGE|FILE|START-END|CODE`, and each package it
// does not compare (a row on one side only, `analysis` or `cut` on a side), whose sites it leaves out on both sides.
// `fields` runs one package (its name, or its hash as below) on both trees, in each of the base's held modes
// (`HELD_MODES`, paired with the head's of the same name), as `tests/families/packages.mjs` makes its `answers` digest:
// every answer (`everyAnswer`) of the analysis of the test helper's request (`coreRequest`, with the evidence's host
// globals). Per mode it prints `same`, or each differing leaf's path with its count and `(base only)`, `(head only)` or
// `(value)`: an index as `#`, and a key not of the form `[a-z][A-Za-z]*` as `*`. No object of the answers is keyed by
// package text (names stand in values, as `place.path`, an obligation's `target`, a rule's `into`), and values never
// print; the form guards against a key that is. A cut-off child names the modes not given.
// Without `--names`, a package is `package ` and 12 hex digits of the sha256 of `[0, name]` as JSON, as the landing
// replay's evidence report labels it (`packageLabels`), and a file `file N`, its index in `paths` (`-` for a path outside
// them); with `--names`, the package's name and the path, as JSON where it holds `|`, `"` or a control character. The
// output holds these, codes, offsets and counts alone; an error names a rows file by its index, its path with `--names`.
// On the queue, the rows in the job (`refusal-count.mjs` says how to run a patched tree):
//   sx-job submit --owner O --campaign C --commit base=BASE --commit head=HEAD --data DIR -- bash -c '
//     t="$SX_TREE_head/tools/analysis-sites.mjs"
//     node "$t" count --packages "$0" --tree "$SX_TREE_base" > "$TMPDIR/base.jsonl" &&
//       node "$t" count --packages "$0" --tree "$SX_TREE_head" > "$TMPDIR/head.jsonl" &&
//       node "$t" compare "$TMPDIR/base.jsonl" "$TMPDIR/head.jsonl" > "$SX_OUT/sites.txt"' DIR
// `run` counts both trees so in N shard jobs and one merge job and prints the `compare` that one job gives, byte for
// byte; `count-run.mjs` gives its contract, `report` and their exits.
// Exit 1 where `compare` or `fields` leaves a package or a mode undecided; 2 on a usage error or an unreadable input (a
// folder as `refusal-count.mjs` refuses it, a tree not built or without the modules named here, a `--package` that names
// no package or several, a `--shard` not of integers, a line of a rows file that is no row, or a package twice on a
// side); else 0.
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { constants } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { packageLabels } from "./compiler-replay/evidence-inputs.mjs";
import {
  folderPackages,
  forked,
  linkRefused,
  readPackage,
  usageOf,
} from "./refusal-count-packages.mjs";

const here = fileURLToPath(import.meta.url);
const usage = usageOf("analysis-sites");
const OPTIONS = { globals: [] };
/** The host globals a package's sources are analysed with. */
const EVIDENCE_GLOBALS = ["hostValue", "hostOther", "hostInit"];
const option = (args, name, fallback) => {
  const at = args.indexOf(name);
  if (at < 0) return fallback;
  if (at + 1 >= args.length) usage(`${name} takes a value`);
  return args[at + 1];
};
const named = (args) => [args.filter((arg) => arg !== "--names"), args.includes("--names")];

/** A name or a path as printed with `--names`: as JSON where it holds `|`, `"` or a control character. */
const shown = (text) =>
  /["|]/u.test(text) || [...text].some((char) => char < " ") ? JSON.stringify(text) : text;

/** Each name's label in output: itself with `--names` (`shown`), else its evidence-report label (see the header). */
const labelsOf = (names, withNames) => {
  const ids = names.map((name) => JSON.stringify([0, name]));
  const labels = packageLabels(ids);
  return new Map(names.map((name, at) => [name, withNames ? shown(name) : labels[ids[at]]]));
};

/** A built tree's modules: `count`'s, or with `helpers` `fields`'; a usage error where one is missing. */
async function treeOf(root, helpers) {
  const load = (file) => import(pathToFileURL(join(root, "dist", file)).href);
  const files = [
    "src/compiler.js",
    "src/type-inference/backend.js",
    "src/type-inference/core/backend.js",
    "src/type-inference/core/answers.js",
    "src/type-inference/core/check-result/check-result.js",
    ...(helpers
      ? [
          "tests/helpers/type-core-analysis.js",
          "tests/helpers/type-core-oracles-answers.js",
          "tests/helpers/type-core-held-host.js",
        ]
      : []),
  ];
  let tree;
  try {
    tree = Object.assign({}, ...(await Promise.all(files.map(load))));
  } catch (error) {
    usage(
      `cannot load the built tree ${root} (${error?.code ?? error?.constructor?.name}): build it first`,
    );
  }
  const needs = helpers
    ? ["analyseCore", "coreRequest", "everyAnswer", "HELD_MODES"]
    : [
        "compileProject",
        "compileProjectWithBackend",
        "CORE_BACKEND",
        "CandidateOutsideSlice",
        "analyseCore",
        "checkedResult",
        "TypeAnalysisRefused",
      ];
  const missing = needs.filter((name) => tree[name] === undefined);
  if (missing.length > 0) usage(`the tree ${root} has no export ${missing.join(", ")}`);
  return tree;
}

/**
 * JavaScript's built-in error classes, those of these names that are error constructors here: the classes a row or a
 * line names; any other is `(another class)`.
 */
const BUILT_IN_ERRORS = new Set(
  [
    "Error",
    "RangeError",
    "TypeError",
    "SyntaxError",
    "ReferenceError",
    "EvalError",
    "URIError",
    "AggregateError",
  ].filter(
    (name) =>
      typeof globalThis[name] === "function" &&
      (globalThis[name] === Error || globalThis[name].prototype instanceof Error),
  ),
);
const ANALYSIS_STOPS = new Set([
  "limit",
  "threw (another class)",
  ...[...BUILT_IN_ERRORS].map((name) => `threw ${name}`),
]);

/** What a throw is in a row or a line: `limit` (`TypeAnalysisRefused`), or `threw` and its class (see the header). */
const thrown = (tree, error) => {
  if (error instanceof tree.TypeAnalysisRefused) return "limit";
  const name = error?.constructor?.name;
  // (by the constructor itself: a class of the tree's may take a built-in's name)
  return BUILT_IN_ERRORS.has(name) && error.constructor === globalThis[name]
    ? `threw ${name}`
    : "threw (another class)";
};

/** One package's row (see the header), but `name` and `cut`. */
function rowOf(tree, files) {
  const paths = files.map((file) => file.path);
  let request;
  let route;
  let compiled = null;
  try {
    compiled = tree.compileProjectWithBackend(files, OPTIONS, {
      name: tree.CORE_BACKEND.name,
      analyze(received) {
        request = received;
        return tree.CORE_BACKEND.analyze(received);
      },
    });
    const codes = new Set(compiled.diagnostics.map((diagnostic) => diagnostic.code));
    // (the compiler's own ends of an analysis: a limit, and native stack exhaustion)
    route = codes.has("TSC012")
      ? "limit"
      : codes.has("TSC007")
        ? "internal error"
        : compiled.plan !== null
          ? "plan"
          : "errors";
  } catch (error) {
    if (request === undefined)
      return { paths, route: "not reached", analysis: thrown(tree, error) };
    route = error instanceof tree.CandidateOutsideSlice ? "refused" : "internal error";
    // (the refusal is thrown past what the checks before the analysis found, which the production compile reports)
    if (route === "refused") compiled = tree.compileProject(files, OPTIONS);
  }
  const sorted = (errors) =>
    errors.sort((a, b) =>
      a.path === b.path
        ? a.start - b.start || a.end - b.end || (a.code < b.code ? -1 : a.code > b.code ? 1 : 0)
        : a.path < b.path
          ? -1
          : 1,
    );
  const given = (compiled?.diagnostics ?? [])
    .filter(({ severity, code }) => severity === "error" && code !== "TSC014")
    .map(({ path, span, code }) => ({
      path,
      start: span.start.offset,
      end: span.end.offset,
      code,
    }));
  if (request === undefined) return { paths, route: "not reached", errors: sorted(given) };
  let checked;
  try {
    checked = tree.checkedResult(tree.analyseCore(request), request);
  } catch (error) {
    return { paths, route, analysis: thrown(tree, error) };
  }
  const errors = checked.diagnostics
    .filter((diagnostic) => diagnostic.class === "compile-error")
    .map(({ site, code }) => ({
      path: request.files[site.file].path,
      start: site.start,
      end: site.end,
      code,
    }));
  // (the compile's errors that the core's result lacks, a site twice in one of them counted twice)
  const siteOf = ({ path, start, end, code }) => JSON.stringify([path, start, end, code]);
  const listed = new Map();
  for (const error of errors) listed.set(siteOf(error), (listed.get(siteOf(error)) ?? 0) + 1);
  for (const error of given) {
    const left = listed.get(siteOf(error)) ?? 0;
    if (left > 0) listed.set(siteOf(error), left - 1);
    else errors.push(error);
  }
  return { paths, route, errors: sorted(errors) };
}

async function count(input) {
  const [args, withNames] = named(input);
  const folder = option(args, "--packages", null);
  if (folder === null) usage("count takes --packages DIR");
  const treeRoot = resolve(option(args, "--tree", join(here, "..", "..")));
  const given = option(args, "--shard", "0/1");
  const [shard, shards] = given.split("/").map(Number);
  if (!/^\d+\/\d+$/u.test(given) || !(shard < shards))
    usage("--shard is I/N, integers with 0 <= I < N");
  const deadline = deadlineOf(args);
  const packages = folderPackages(folder, withNames, "analysis-sites");
  await treeOf(treeRoot, false);
  const labels = labelsOf(
    packages.map(({ name }) => name),
    withNames,
  );
  for (const [index, { name, sent }] of packages.entries()) {
    if (index % shards !== shard) continue;
    let row = null;
    const end = await forked(here, ["count-child", treeRoot], sent, deadline, (message) =>
      Object.hasOwn(message, "link")
        ? linkRefused(name, sent.root, message.link, withNames, "analysis-sites")
        : (row = message),
    );
    if (row === null) {
      console.error(`analysis-sites: cut off (${end}): ${labels.get(name)}`);
      row = { name, cut: end };
    }
    console.log(JSON.stringify({ name, ...row }));
  }
}

function deadlineOf(args) {
  const deadline = Number(option(args, "--deadline", "120")) * 1000;
  // (a timer takes at most 2^31 - 1 ms; past it Node fires at once)
  if (!(deadline > 0 && deadline <= 2 ** 31 - 1))
    usage("--deadline is seconds above 0, at most 2147483");
  return deadline;
}

const ROUTES = new Set(["plan", "errors", "refused", "limit", "internal error", "not reached"]);
const hasKeys = (value, keys) =>
  value !== null &&
  typeof value === "object" &&
  !Array.isArray(value) &&
  Object.keys(value).sort().join() === [...keys].sort().join();
const isOffset = (value) => Number.isSafeInteger(value) && value >= 0;
/** A site of a row: a path, offsets, and a diagnostic code's form. */
const isError = (error) =>
  hasKeys(error, ["path", "start", "end", "code"]) &&
  typeof error.path === "string" &&
  isOffset(error.start) &&
  isOffset(error.end) &&
  error.start <= error.end &&
  typeof error.code === "string" &&
  /^TS[A-Z]\d{3}$/u.test(error.code);

/** A cut: `deadline`, or `exit` and an exit code or a signal's name. */
const isCut = (cut) => {
  if (typeof cut !== "string") return false;
  const end = /^exit (.+)$/u.exec(cut)?.[1];
  return (
    cut === "deadline" ||
    (end !== undefined &&
      ((/^\d{1,3}$/u.test(end) && Number(end) <= 255) || Object.hasOwn(constants.signals, end)))
  );
};

/** A line of a rows file that is a row: a cut row, a stopped analysis's or a sites row, each with its fields alone. */
const isRow = (value) =>
  (hasKeys(value, ["name", "cut"]) && typeof value.name === "string" && isCut(value.cut)) ||
  (typeof value?.name === "string" &&
    Array.isArray(value.paths) &&
    value.paths.every((path) => typeof path === "string") &&
    typeof value.route === "string" &&
    ROUTES.has(value.route) &&
    ((hasKeys(value, ["name", "paths", "route", "analysis"]) &&
      typeof value.analysis === "string" &&
      ANALYSIS_STOPS.has(value.analysis)) ||
      (hasKeys(value, ["name", "paths", "route", "errors"]) &&
        Array.isArray(value.errors) &&
        value.errors.every(isError))));

/**
 * The rows of one side (`side`, `base` or `head`), by name: a file's, or those of every `.jsonl` file below a folder,
 * which an error names by its index in their sorted list, and by its path with `--names` alone.
 */
function rowsOf(side, path, withNames) {
  let files;
  let folder;
  try {
    folder = statSync(path).isDirectory();
    files = folder
      ? readdirSync(path, { recursive: true, withFileTypes: true })
          .filter((entry) => entry.isFile() && entry.name.endsWith(".jsonl"))
          .map((entry) => join(entry.parentPath, entry.name))
          .sort()
      : [path];
  } catch {
    usage(`cannot read the ${side}'s rows${withNames ? ` (${path})` : ""}`);
  }
  const rows = new Map();
  for (const [index, file] of files.entries()) {
    const what = `the ${side}'s rows${folder ? `, file ${index} of ${files.length}` : ""}${withNames ? ` (${file})` : ""}`;
    let text;
    try {
      text = readFileSync(file, "utf8");
    } catch {
      usage(`cannot read ${what}`);
    }
    for (const [at, line] of text.split("\n").entries()) {
      if (line.trim() === "") continue;
      let row;
      try {
        row = JSON.parse(line);
      } catch {
        row = null;
      }
      if (!isRow(row)) usage(`${what}, line ${at + 1}, is no row of this tool (see the header)`);
      if (rows.has(row.name))
        usage(`${what}: ${withNames ? JSON.stringify(row.name) : "a package"} has a row twice`);
      rows.set(row.name, row);
    }
  }
  return rows;
}

/** A side's state of a package, in `compare`'s list of packages it does not compare. */
const stateOf = (row) =>
  row === undefined
    ? "no row"
    : row.cut !== undefined
      ? `cut off (${row.cut})`
      : row.analysis !== undefined
        ? `analysis ${row.analysis}`
        : `${row.errors.length} site(s)`;

function compare(input) {
  const [args, withNames] = named(input);
  if (args.length !== 2) usage("compare needs BASE_ROWS HEAD_ROWS");
  const [base, head] = [rowsOf("base", args[0], withNames), rowsOf("head", args[1], withNames)];
  const names = [...new Set([...base.keys(), ...head.keys()])].sort();
  const labels = labelsOf(names, withNames);
  const routes = (rows) => {
    const counts = new Map();
    for (const row of rows.values())
      counts.set(row.route ?? "cut off", (counts.get(row.route ?? "cut off") ?? 0) + 1);
    return (
      [...counts]
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([route, n]) => `${route} ${n}`)
        .join(", ") || "none"
    );
  };
  console.log(`packages: base ${base.size}, head ${head.size}`);
  console.log(`route: base ${routes(base)}; head ${routes(head)}`);
  const compared = names.filter((name) => base.get(name)?.errors && head.get(name)?.errors);
  const apart = names.filter((name) => !compared.includes(name));
  // (each side's sites by the raw package, path, offsets and code, a site twice counted twice; labels are only printed)
  const sitesOf = (rows) => {
    const counts = new Map();
    let total = 0;
    for (const name of compared)
      for (const { path, start, end, code } of rows.get(name).errors) {
        const key = JSON.stringify([name, path, start, end, code]);
        counts.set(key, (counts.get(key) ?? 0) + 1);
        total += 1;
      }
    return { rows, counts, total };
  };
  const line = (rows, key) => {
    const [name, path, start, end, code] = JSON.parse(key);
    const at = rows.get(name).paths.indexOf(path);
    const file = withNames ? shown(path) : `file ${at < 0 ? "-" : at}`;
    return `  ${labels.get(name)}|${file}|${start}-${end}|${code}`;
  };
  const [b, h] = [sitesOf(base), sitesOf(head)];
  console.log(
    `sites of the ${compared.length} packages compared: base ${b.total}, head ${h.total}`,
  );
  for (const [side, own, other] of [
    ["base only", b, h],
    ["head only", h, b],
  ]) {
    const lines = [...own.counts.keys()]
      .map((key) => [key, JSON.parse(key)])
      .sort(([, a], [, b]) => {
        const at = a.findIndex((part, i) => part !== b[i]);
        return at < 0 ? 0 : a[at] < b[at] ? -1 : 1;
      })
      .map(([key]) => key)
      .flatMap((key) =>
        Array(Math.max(0, own.counts.get(key) - (other.counts.get(key) ?? 0))).fill(
          line(own.rows, key),
        ),
      );
    console.log(`${side}: ${lines.length}`);
    for (const line of lines) console.log(line);
  }
  console.log(`not compared: ${apart.length}`);
  for (const name of apart)
    console.log(
      `  ${labels.get(name)}: base ${stateOf(base.get(name))}, head ${stateOf(head.get(name))}`,
    );
  if (apart.length > 0) process.exitCode = 1;
}

/** A key in a printed path: an index `#`, a key of the field form itself, any other `*` (see the header). */
const keyOf = (key, inArray) => (inArray ? "#" : /^[a-z][A-Za-z]*$/u.test(key) ? key : "*");

/** The differing leaves of two JSON values, counted by path and kind. */
function leavesApart(base, head) {
  const counts = new Map();
  const add = (path, kind) => {
    const key = `${path.join(".")} (${kind})`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  };
  const pending = [[base, head, []]];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    const [x, y, path] = next;
    if (x === undefined) add(path, "head only");
    else if (y === undefined) add(path, "base only");
    else if (
      x !== null &&
      y !== null &&
      typeof x === "object" &&
      typeof y === "object" &&
      Array.isArray(x) === Array.isArray(y)
    ) {
      const inArray = Array.isArray(x);
      for (const key of new Set([...Object.keys(x), ...Object.keys(y)]))
        pending.push([x[key], y[key], [...path, keyOf(key, inArray)]]);
    } else if (x !== y) add(path, "value");
  }
  return [...counts].sort(([a, m], [b, n]) => n - m || (a < b ? -1 : 1));
}

/** One mode's answers text on one tree: `{ text }`, or `{ state }` where there is none. */
function answersIn(tree, mode, files) {
  const request = tree.coreRequest(files, EVIDENCE_GLOBALS);
  if (request === null) return { state: "no request (its files do not parse or name)" };
  try {
    return { text: mode.run(() => tree.everyAnswer(tree.analyseCore(request))) };
  } catch (error) {
    return { state: thrown(tree, error) };
  }
}

/** One mode's comparison: `{ apart }`, the differing leaves, or `{ state, undecided }`. */
function modeFields(trees, modes, files) {
  const sides = trees.map((tree, at) => answersIn(tree, modes[at], files));
  const [x, y] = sides;
  if (x.text === undefined || y.text === undefined) {
    const same = x.state !== undefined && x.state === y.state && x.state.startsWith("no request");
    return {
      state: `base ${x.state ?? "answered"}, head ${y.state ?? "answered"}`,
      undecided: !same,
    };
  }
  if (x.text === y.text) return { apart: [] };
  try {
    return { apart: leavesApart(JSON.parse(x.text), JSON.parse(y.text)) };
  } catch {
    return { state: "an answers text is no JSON", undecided: true };
  }
}

async function fields(input) {
  const [args, withNames] = named(input);
  const [folder, wanted, baseRoot, headRoot] = ["--packages", "--package", "--base", "--head"].map(
    (name) => option(args, name, null),
  );
  if ([folder, wanted, baseRoot, headRoot].includes(null))
    usage("fields takes --packages DIR --package NAME|HASH --base DIR --head DIR");
  const deadline = deadlineOf(args);
  const packages = folderPackages(folder, withNames, "analysis-sites");
  const names = packages.map(({ name }) => name);
  const labels = labelsOf(names, false);
  const digest = (name) =>
    createHash("sha256")
      .update(JSON.stringify([0, name]))
      .digest("hex");
  const found = packages.filter(
    ({ name }) =>
      name === wanted || labels.get(name) === `package ${wanted}` || digest(name) === wanted,
  );
  if (found.length !== 1)
    usage(`--package names ${found.length === 0 ? "no package" : "several packages"} of ${folder}`);
  const [{ name, sent }] = found;
  const roots = [baseRoot, headRoot].map((root) => resolve(root));
  for (const root of roots) await treeOf(root, true);
  const label = labelsOf(names, withNames).get(name);
  const results = new Map();
  const end = await forked(here, ["fields-child", ...roots], sent, deadline, (message) =>
    Object.hasOwn(message, "link")
      ? linkRefused(name, sent.root, message.link, withNames, "analysis-sites")
      : Object.hasOwn(message, "modes")
        ? message.modes.forEach((mode) => results.set(mode, null))
        : results.set(message.mode, message),
  );
  console.log(`${label}: answers' fields by held mode, base to head`);
  let undecided = false;
  for (const [mode, result] of results) {
    if (result === null) continue;
    if (result.apart === undefined) {
      console.log(`${mode}: ${result.state}`);
      undecided ||= result.undecided;
    } else if (result.apart.length === 0) console.log(`${mode}: same`);
    else {
      console.log(`${mode}: ${result.apart.length} path(s) differ`);
      for (const [path, n] of result.apart) console.log(`  ${String(n).padStart(6)}  ${path}`);
    }
  }
  const left = [...results].filter(([, result]) => result === null).map(([mode]) => mode);
  if (end !== "exit 0" || left.length > 0) {
    console.log(
      `cut off (${end}): ${left.length > 0 ? `modes not given: ${left.join(", ")}` : "no mode given"}`,
    );
    undecided = true;
  }
  if (undecided) process.exitCode = 1;
}

/** The child of `fields`: each base mode's comparison, sent once made, after the list of modes. */
async function fieldsChild(roots, files, send) {
  const trees = await Promise.all(roots.map((root) => treeOf(root, true)));
  const [baseModes, headModes] = trees.map((tree) => tree.HELD_MODES);
  const modes = [
    ...baseModes.map((mode) => mode.name),
    ...headModes
      .map((mode) => mode.name)
      .filter((name) => !baseModes.some((mode) => mode.name === name)),
  ];
  await send({ modes });
  for (const name of modes) {
    const pair = [baseModes, headModes].map((held) => held.find((mode) => mode.name === name));
    await send(
      pair.includes(undefined)
        ? {
            mode: name,
            state: `only the ${pair[0] === undefined ? "head" : "base"} has this mode`,
            undecided: true,
          }
        : { mode: name, ...modeFields(trees, pair, files) },
    );
  }
}

const [mode, ...rest] = process.argv.slice(2);
if (mode === "count-child" || mode === "fields-child") {
  const { root } = await new Promise((received) => process.once("message", received));
  try {
    // (each message delivered before the work after it, which a deadline may cut)
    const send = (message) => new Promise((sent) => process.send(message, sent));
    const files = readPackage(root);
    if (!Array.isArray(files)) await send(files);
    else if (mode === "count-child") await send(rowOf(await treeOf(rest[0], false), files));
    else await fieldsChild(rest, files, send);
    process.exit(0);
  } catch (error) {
    // (no message: it may quote a package)
    console.error(`analysis-sites: a package: ${error?.constructor?.name}`);
    process.exit(3);
  }
} else if (mode === "run" || mode === "report") {
  const { runMode } = await import("./count-run.mjs");
  const tool = {
    name: "analysis-sites",
    file: "tools/analysis-sites.mjs",
    flags: [],
    valued: ["--deadline"],
    compare: () => [],
    cutShort: ({ cut }) => (cut === undefined ? [] : [cut]),
  };
  process.exitCode = runMode(tool, mode, rest, usage);
} else if (mode === "count") await count(rest);
else if (mode === "compare") compare(rest);
else if (mode === "fields") await fields(rest);
else usage("the mode is count, compare, fields, run or report (see the header)");
