#!/usr/bin/env node
// The packages and held entries that hold a syntax form (#7129), for a first reading or a ranking: a form is a
// necessary syntactic condition over the parser's tree (a superset of the sites a fault can meet, never the checker's
// answer there), written once in `form-count-forms.mjs`'s `FORMS`, with levels, each narrower than the one before.
// A FORM ending in `.mjs` is a module of one's own instead, read from that path: its default export is a form shaped as
// a `FORMS` entry (`issue`, `describe`, `levels`, `hits`), so a reading counts a new form without changing this tool.
// Every form's `hits` is called per source as `hits(program, source, { nodes, isName, programs })`: `form-count-forms.mjs`'
// tree walk and name test, so a module needs no import of its own, and the trees of every file of the source's package
// or case, for a form that needs another file's declaration (a speaker declared in one, used in another). Where no
// `hits` reads `programs`, the output says that each source was read alone and such a site is missed. It returns an
// iterable of `{ level, at }`: `level` one of its `levels` (strings), `at` a node of the source's own tree, whose
// `span.start` is the hit's place. A module not loading or not so shaped, or a hit not so shaped, is a usage error.
//
//   node tools/form-count.mjs (FORM | PATH.mjs) (--packages DIR | --cases PATH) [--tree DIR] [--names]
//   node tools/form-count.mjs --forms
//
// The set is a folder of packages (`refusal-count-packages.mjs`' `folderPackages`: a folder of it or a link to one,
// its every `.tease` file), or the cases at PATH: a probe cases file (`tools/probe-route.mjs`' header: each case
// `{ name, files: [{ path, source }] }` or `{ name, source }`, the source `main.tease`; gzipped where it ends in `.gz`),
// such as the held entries' rows `TEASESCRIPT_LISTED_CASES` writes, or a folder, every `.json` and `.json.gz` file below
// it that is such a list (others are passed over, named on stderr). A case named as a held row
// (`#N FILE › NAME: row R[, compile C][ (fails)]`, `listed-outcomes.mjs`' header) belongs to its held entry, the name
// before that last suffix, printed as it is; any other case is a package, a unit apart from an entry of its name. A
// package prints as `hashOf` its name (`refusal-count-modes.mjs`) and a file of it as its number in its sorted files,
// since a name is a creator's title; `--names` prints both as they are.
// It prints the set's units (its packages and held entries), the cases files read, sources, those with a parse error
// and those the parser threw on (named), each level's units, each hit as `LEVEL UNIT PLACE` (the place of the form's
// node, `[row R…] FILE:LINE:COLUMN`, from 1), and last the same as one JSON line. `--tree` is the built checkout whose
// `dist/src/parser.js` reads the sources (this one's by default). A usage error, a case name twice in the set included,
// exits 2.
//
// On the queue, a folder of packages (under ~/work, which only the desktop holds):
//   sx-job submit --owner O --campaign C --checkout SHA --data DIR -- bash -c 'cd "$SX_CHECKOUT" &&
//     node tools/form-count.mjs FORM --packages DIR'
// The whole held list, as the suite's 8 listing shards write it, then counted over a new campaign's results once all 8
// have written their cases file (a listing exits 1 where its entries fail, so a job ends by whether it wrote one; the
// count's first line names the cases files it read, 8):
//   sx-job submit --owner O --campaign C --checkout SHA --shards 8 --name 'held-{i1}' --timeout 1h -- bash -c \
//     'cd "$SX_CHECKOUT" && TEASESCRIPT_LISTED=plain TEASESCRIPT_LISTED_CASES="$SX_OUT/held-cases.json" \
//     node tools/test-output-filter.mjs --shard={i1}/8 < /dev/null > "$SX_OUT/listed.txt" 2>&1; \
//     test -f "$SX_OUT/held-cases.json"'
//   sx-job wait IDS && node tools/form-count.mjs FORM --cases ~/jobs/results/O/C
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { gunzipSync } from "node:zlib";
import { FORMS, isName, nodes } from "./form-count-forms.mjs";
import { folderPackages, usageOf } from "./refusal-count-packages.mjs";
import { hashOf } from "./refusal-count-modes.mjs";

const usage = usageOf("form-count");
const USAGE =
  "usage: node tools/form-count.mjs (FORM | PATH.mjs) (--packages DIR | --cases PATH) [--tree DIR] [--names] | --forms";

/** A held row's name (the header): its entry and the row's part, the last `: row R…` suffix. */
const HELD_ROW = /^(#\d+ .* › .*): (row \d+(?:, compile \d+)?(?: \(fails\))?)$/s;

/** The options of `args`: `{ form, packages, cases, tree, names }`, each refusal a usage error. */
function optionsOf(args) {
  const options = { form: null, packages: null, cases: null, tree: null, names: false };
  for (let at = 0; at < args.length; at += 1) {
    const arg = args[at];
    if (arg === "--names") options.names = true;
    else if (["--packages", "--cases", "--tree"].includes(arg)) {
      const key = arg.slice(2);
      if (at + 1 >= args.length || options[key] !== null)
        usage(`${arg} takes one value, once\n${USAGE}`);
      options[key] = args[(at += 1)];
    } else if (!arg.startsWith("--") && options.form === null) options.form = arg;
    else usage(`unexpected ${JSON.stringify(arg)}\n${USAGE}`);
  }
  if (options.form === null) usage(`no form: --forms lists them\n${USAGE}`);
  if (!options.form.endsWith(".mjs") && !Object.hasOwn(FORMS, options.form))
    usage(`no form ${JSON.stringify(options.form)}: --forms lists them`);
  if ((options.packages === null) === (options.cases === null))
    usage(`give one of --packages DIR and --cases PATH\n${USAGE}`);
  return options;
}

/** A case's files, `[{ path, source }]` (the header), or `null` where it has neither form. */
function filesOf(item) {
  if (typeof item?.name !== "string") return null;
  if (typeof item.source === "string" && item.files === undefined)
    return [{ path: "main.tease", source: item.source }];
  if (
    item.source === undefined &&
    Array.isArray(item.files) &&
    item.files.every((one) => typeof one?.path === "string" && typeof one?.source === "string")
  )
    return item.files;
  return null;
}

/** The cases of `value`, each `{ name, files }`, or why it is no cases list (a string). */
function casesOf(value) {
  if (!Array.isArray(value)) return "it is no JSON array";
  const cases = value.map((item) => ({ name: item?.name, files: filesOf(item) }));
  const bad = cases.findIndex(({ files }) => files === null);
  return bad < 0
    ? cases
    : `case ${bad} is no { name, files: [{ path, source }] } or { name, source }`;
}

/** The JSON of the file `path`, gunzipped where it ends in `.gz`; a read or parse failure throws. */
const jsonOf = (path) => {
  const bytes = readFileSync(path);
  return JSON.parse((path.endsWith(".gz") ? gunzipSync(bytes) : bytes).toString("utf8"));
};

/**
 * The cases at `path` (the header), `{ cases, files }`: each case `{ name, files }`, a folder's from its files sorted by
 * path, and the number of cases files read.
 */
function casesAt(path) {
  let folder;
  try {
    folder = statSync(path).isDirectory();
  } catch {
    usage(`cannot read ${path}`);
  }
  if (!folder) {
    let cases;
    try {
      cases = jsonOf(path);
    } catch (error) {
      // (not the parser's message: it may quote a source)
      usage(`cannot read ${path} as JSON (${error?.code ?? error?.constructor?.name})`);
    }
    const read = casesOf(cases);
    if (typeof read === "string") usage(`${path} is no cases file: ${read}`);
    return { cases: read, files: 1 };
  }
  const files = readdirSync(path, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && /\.json(\.gz)?$/.test(entry.name))
    .map((entry) => join(entry.parentPath, entry.name))
    .sort();
  const cases = [];
  let read = 0;
  for (const file of files) {
    let value;
    try {
      value = jsonOf(file);
    } catch (error) {
      console.error(
        `form-count: passed over ${relative(path, file)}: no JSON (${error?.code ?? error?.constructor?.name})`,
      );
      continue;
    }
    const listed = casesOf(value);
    if (typeof listed === "string") {
      console.error(`form-count: passed over ${relative(path, file)}: ${listed}`);
      continue;
    }
    read += 1;
    for (const one of listed) cases.push(one);
  }
  if (read === 0) usage(`${path} holds no cases file`);
  return { cases, files: read };
}

/**
 * The set's sources, each `{ key, project, unit, file, source }`: its unit's key (its kind and name), the package or case
 * it is a file of, and the unit and file as printed (the header); its `units`, each key; and `files`, the cases files
 * read (`null` for a folder of packages).
 */
function sourcesOf(options) {
  const named = (name) => (options.names ? name : hashOf(name));
  const fileOf = (files, index) => (options.names ? files[index].path : `file ${index + 1}`);
  const sources = [];
  const units = new Set();
  if (options.packages !== null) {
    for (const { name, files } of folderPackages(options.packages, options.names, "form-count")) {
      const read = files();
      const key = `package ${name}`;
      units.add(key);
      read.forEach(({ source }, index) =>
        sources.push({ key, project: name, unit: named(name), file: fileOf(read, index), source }),
      );
    }
    return { sources, units, files: null };
  }
  const seen = new Set();
  const set = casesAt(options.cases);
  for (const { name, files } of set.cases) {
    const held = HELD_ROW.exec(name);
    if (seen.has(name))
      usage(
        `${held !== null || options.names ? JSON.stringify(name) : "a case (--names names it)"} is in the set twice`,
      );
    seen.add(name);
    const key = held !== null ? `entry ${held[1]}` : `package ${name}`;
    const unit = held !== null ? held[1] : named(name);
    const sorted = [...files].sort((a, b) => (a.path < b.path ? -1 : 1));
    units.add(key);
    sorted.forEach(({ path, source }, index) =>
      sources.push({
        key,
        project: name,
        unit,
        file: held !== null ? `${held[2]} ${path}` : fileOf(sorted, index),
        source,
      }),
    );
  }
  return { sources, units, files: set.files };
}

const args = process.argv.slice(2);
if (args.length === 1 && args[0] === "--forms") {
  for (const [name, form] of Object.entries(FORMS))
    console.log(`${name} (#${form.issue}), levels ${form.levels.join(", ")}: ${form.describe}`);
  process.exit(0);
}
/** The form at `path`, a module whose default export is shaped as a `FORMS` entry; any other a usage error. */
async function formAt(path) {
  let form;
  try {
    ({ default: form } = await import(pathToFileURL(resolve(path)).href));
  } catch (error) {
    usage(`form module ${path} does not load: ${error?.message ?? error}`);
  }
  const shaped =
    form !== null &&
    typeof form === "object" &&
    Number.isInteger(form.issue) &&
    typeof form.describe === "string" &&
    Array.isArray(form.levels) &&
    form.levels.length > 0 &&
    [...form.levels].every((level) => typeof level === "string") &&
    typeof form.hits === "function";
  if (!shaped)
    usage(
      `form module ${path}: its default export needs issue, describe, levels and hits, as a FORMS entry`,
    );
  return form;
}

const options = optionsOf(args);
const form = options.form.endsWith(".mjs") ? await formAt(options.form) : FORMS[options.form];
const tree = options.tree ?? join(fileURLToPath(new URL(".", import.meta.url)), "..");
let parse;
try {
  ({ parse } = await import(pathToFileURL(join(tree, "dist", "src", "parser.js")).href));
} catch {
  usage(
    `no built parser at ${join(tree, "dist", "src", "parser.js")}: build the tree or give --tree DIR`,
  );
}
const { sources, units, files } = sourcesOf(options);
const counts = Object.fromEntries(form.levels.map((level) => [level, new Set()]));
const hits = [];
const thrown = [];
let parseErrors = 0;
const parsed = [];
const programsOf = new Map();
for (const one of sources) {
  try {
    const { program, diagnostics } = parse(one.source);
    if (diagnostics.some((diagnostic) => diagnostic.severity === "error")) parseErrors += 1;
    parsed.push({ ...one, program });
    programsOf.set(one.project, [...(programsOf.get(one.project) ?? []), program]);
  } catch (error) {
    thrown.push({ unit: one.unit, file: one.file, error: error?.constructor?.name ?? "a throw" });
  }
}
let readsProject = false;
for (const { key, project, unit, file, source, program } of parsed) {
  const found = form.hits(program, source, {
    nodes,
    isName,
    get programs() {
      readsProject = true;
      return programsOf.get(project);
    },
  });
  if (typeof found?.[Symbol.iterator] !== "function")
    usage(`form ${options.form}: its hits gave no iterable of { level, at }`);
  for (const hit of found) {
    const { level, at } = hit ?? {};
    if (typeof level !== "string" || !Object.hasOwn(counts, level))
      usage(`form ${options.form} gave the level ${JSON.stringify(level)}, not one of its levels`);
    if (!Number.isInteger(at?.span?.start?.line) || !Number.isInteger(at.span.start.column))
      usage(`form ${options.form}: a hit's at is not a node with span.start`);
    counts[level].add(key);
    const { line, column } = at.span.start;
    hits.push({ level, unit, place: `${file}:${line + 1}:${column + 1}` });
  }
}
const kind = options.packages !== null ? "packages" : "units";
const set = (options.packages ?? options.cases).split(sep).filter(Boolean).at(-1);
console.log(
  `form ${options.form} (#${form.issue}) over ${set}${files === null ? "" : ` (${files} cases file${files === 1 ? "" : "s"})`}: ${units.size} ${kind}, ${sources.length} sources, ${parseErrors} with a parse error, ${thrown.length} the parser threw on`,
);
for (const { unit, file, error } of thrown) console.log(`parser threw (${error}): ${unit} ${file}`);
if (!readsProject)
  console.log(
    "each source read alone: a site whose form needs a declaration in another file of its package is missed",
  );
for (const level of form.levels)
  console.log(`${level}: ${counts[level].size} of ${units.size} ${kind}`);
console.log("--- hits: level, unit, place");
for (const { level, unit, place } of hits) console.log(`${level} ${unit} ${place}`);
console.log(
  JSON.stringify({
    form: options.form,
    set,
    files,
    units: units.size,
    sources: sources.length,
    parseErrors,
    thrown,
    readsProject,
    counts: Object.fromEntries(form.levels.map((level) => [level, counts[level].size])),
    hits,
  }),
);
