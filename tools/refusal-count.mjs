#!/usr/bin/env node
// The candidate route's refusals over packages (below), counted per sentence and form, at the built tree it runs on
// (#3753): what a change that opens the route's syntax screen (`src/type-inference/core/slice-syntax.ts`) reports in its
// READY. A package is a folder of the folder given, or a link to one, its project every `.tease` file in it and its
// subfolders, at its path from the package's folder, with no host globals; or a case of a cases file, in each form
// `probe.mjs --route --cases` takes and by its reader (`probe-route.mjs`' header), compiled as the probe compiles it: a
// lone `source`, and the host names its `globals`, `hostFunctions` and `inputs` give, or else those `--domain FILE`'s do.
//
//   node tools/refusal-count.mjs count (--packages DIR | --cases FILE [--domain FILE]) [--matching REGEX] [--shard I/N]
//     [--tree DIR] [--deadline SECONDS] [--names | --hash-names] [--modes] [--gates [--uses]]
//   node tools/refusal-count.mjs summary [--names] [--function NAMES] ROWS...
//   node tools/refusal-count.mjs compare [--names] [--modes (--packages DIR | --cases FILE [--domain FILE])
//     [--work-factor F]] [--function NAMES] BASE_ROWS HEAD_ROWS
//   node tools/refusal-count.mjs run --owner O --campaign C --base SHA --head SHA [--head-patch FILE] --packages DIR
//     [--matching REGEX] [--shards N] [--timeout DURATION] [--deadline SECONDS] [--modes [--work-factor F]] [--gates [--uses]]
//     [--function NAMES] [--fresh-base]
//   node tools/refusal-count.mjs report --owner O MERGE_ID
//
// `--matching REGEX` counts only the packages with a file whose text it matches, as the forms a change is about
// (`--matching 'askForm|prefill:'`), chosen before they are divided into shards (Q-755). Each row holds it: `summary`
// and `compare` say it, and `compare` refuses rows of two parts, or of a part and a whole. In `run` the head must have
// this option, as its tool counts both sides.
//
// `run` counts the base's and the head's tree over DIR's packages through the queue, in N shard jobs and one merge
// job, and prints `compare`'s output over both sides' rows (with `--modes`, `compare --modes --packages DIR`): what one
// job's count of both trees below gives, byte for byte. It waits up to 50 minutes, so run it as a background command
// with a timeout of 55; where the count takes longer its jobs go on, and its last line gives the `report` command for
// the answer, which it prints first too. `count-run.mjs` gives its contract.
// `count` prints one JSON line per package (of shard I of N, 0-based, by name):
// - `route`, the route's outcome: plan, errors, refused (at the syntax screen or at the answers), a limit (`TSC012`),
//   an internal error (a throw, or native stack exhaustion, `TSC007`), or `reached: false` before the analysis;
// - `screen`, every refusal of the syntax screen, by sentence and form: the walk goes on into a refused construct's
//   parts, where a name a `let`, a `for` loop or a parameter declares anywhere in the file is no unknown name;
// - `trace`, the analysis: the route's own where the screen passes, else forced past the screen (`coreOutcome`).
//   It is completed (a plan or errors), stopped at its first refusal of the analysis, a limit, or an internal error.
// A route that plans or gives errors carries `runChecks` where it warns at a gate it plans past, the value checked when
// the script runs (#5691): the sites per key `code | kind | gate` (the diagnostic's `runCheck`, the gate a sentence as
// below). `summary` prints each key's sites and packages and the sites per kind; `compare` each key whose sites differ.
// `warnings` counts every warning of a compile that gave a result, by code and first sentence, its quoted parts
// `(name)` (`warningSentence`): a kind of warning. `summary` prints each kind's sites and packages; `compare` "warnings
// by kind", before and after, over the packages that planned or gave errors on both sides: how many those are of all,
// each side's sites, each kind whose sites or packages differ and how many do not. A package one side alone compiled
// is left out, counted with its warnings, so that a lifted refusal is not read as new warnings; one whose row lacks its
// warnings on a side (counted before rows held them, or cut off in the screen's walk) is left out and counted too.
// Where no package is left it says `NO WARNINGS WERE COMPARED`.
// A sentence is the route's own, with a quoted name replaced by `(name)`; a form is the refused node's kind, a call's
// with what it calls (a name the language lists), an ask's with its name and the kind of its prefill where it has one
// (`interactionExpression askForm`, `interactionExpression askInteger prefill stringLiteral`: the AST's `interactionKind`
// named by the language's `COMMANDS`), and an operand's owner and position, after the ask's form where the operand is one
// (`interactionExpression askChoice in interactionExpression askText.question`). Each package runs in a child process,
// which reads a folder's files itself and is sent a case's: a hang (past `--deadline`, 600 s of the child's own CPU
// time, so a loaded worker does not cut it: `refusal-count-packages.mjs`'s `forked`) or a crash is its row's,
// or, past the route, the end of the part it cut (`screenCut` for the screen's walk, the trace's outcome for a forced
// trace). A link inside a package stops the count at that package, the rows before it printed, with exit 2.
// Each row gives its `deadline` in seconds, which `summary` prints with its packages, and `compare` for each side.
// A row holds its package's name, counts, sentences and forms: no package text. A package's name is its folder entry's
// or its case's, a creator's title, so rows are no text to quote, but those of `count --hash-names`, which hold hashes,
// codes, places and counts alone, with `--modes` and `--gates` too (`refusal-count-hashed.mjs`) and which `summary` and
// `compare` read as any others; every other output (`summary`, `compare`, each mode's diagnostics, a refusal of the
// packages given) gives counts, sentences and forms, and names packages only with `--names`.
// `summary` reads the rows of the files given and of every `.jsonl` file below a folder given (a gathered campaign). It
// prints packages per sentence and form, the planned packages, those with no refusal, those stopped before the analysis,
// the traces by where they ran and by outcome, and those a deadline or a crash cut off. The analysis's counts are lower
// bounds, marked `≥`, since a trace ends at its first refusal there. `compare` prints both trees' counts and how many
// packages' route, screen or trace differ, how many were analysed on neither side and so are not compared (none left to
// compare: `NOTHING WAS COMPARED`, exit 1), and each package that moved, by its hash: what differs, its route on
// both sides, and the screen's refusals, the warnings and, with `--gates`, the held gates it lost and gained; warnings
// are not compared where a side's row lacks them (above). Each side is a file or a folder, read as `summary`
// reads them. A row counted before the ask's kind gives an ask the bare form `interactionExpression`, or at an operand
// only its position: keys apart from the head's (`interactionExpression askForm`). `compare` says so where only one side
// has a bare form; both sides are counted again with this tool to compare their asks.
// A part that a deadline or a crash cut on a side is no answer, so `compare` leaves it out on both sides (Q-791), the
// whole package where it is the route or the screen, and lists it under `NO ANSWER`, by the package's hash, with how
// each side ended; such a package is not counted among those that did not move. Cut modes are `--modes`' undecided pairs
// (below), and `--function` leaves that package's modes out on both sides.
// A line is a row when it is a JSON object with `name` and `route`. Below a folder, a `.jsonl` file with no such line is
// another tool's and passed over, named on stderr; every line of a file given, or of a file holding a row, must be a
// row.
// `count --modes` adds the route's answer in each of the tree's four modes (`HELD_MODES`), each its own compile, in a
// child of their own after the row's: `digest`, of the compile's options and the files that child compiles, and
// `modes`, each mode's name to its answer: `plan` (its plan's hash and checks, `planCheckList`, both by this checkout's
// own build), `errors`, `refused` (the route's exact words and their sentence as above, its stage, file and offsets,
// and whether a limit's), `limit` (a stop, `TSC012`), or `internal error` (a throw's class, or `TSC007`); all but a
// refusal with the diagnostics by file, offsets, severity and code. A deadline or a crash ends the modes not yet given
// (`modesCut`). `work` gives each mode's work: the most units one of the compile's work ledgers holds, as the work
// limit reads them (`WorkLedger`'s `total`; an analysis retried, its larger attempt's), where the tree has `WorkLedger`.
// Such a row holds names and offsets of its package's text, so without `--hash-names` it stays where that name may be.
// `compare --modes --packages DIR` or `--cases FILE` (in `refusal-count-modes.mjs`) checks both sides against those
// packages, their digests and this checkout's four modes: a pair (a package in a mode) analysed on neither side is
// counted apart, neither alike nor different; one with no row, no mode, another digest or an answer of another shape (a
// field missing or of another type, a sentence not its words', a severity, a code or a check's field of no such
// category's form) on a side is undecided and counted. Answers are compared whatever their keys' order. It counts every
// pair by its base and head answer; answered to refused by the head's sentence; refused to answered by the base's
// sentence and the head's answer (plan or errors); refused to refused, apart, by both
// sentences; the sites whose diagnostics differ where both answered, by severity and code, with warning to error apart;
// and the checks lost and gained where both planned, by field; where both answered, the pairs whose work differs by
// more than `--work-factor` (2 by default) either way, each by its package's hash (below), its mode and both sides'
// units, and the pairs with a side's work unrecorded. Its modes part prints counts by these categories and those
// hashes alone, `--names` or not; the rest of `compare` names packages with `--names`, as above.
// `count --gates` adds `gates`, the refusals of the analysis the package meets (`coreGates`, `backend.ts`), from a
// compile of its own past the screen after the trace: each of the route's own gates listed where the route throws it,
// the analysis going on past it; `first: true` marks the first one the route holds (`lift: "held"`, below) in the
// route's order, why it refuses unless its answers per call plan the package; its trace's stop is the first function
// place's gate it went past where there is one, lifted or not. Listed and gone past: each gate of the answers (a
// construct's first refused part alone, as of a command's operands or a choice's texts), the known values' first
// refusal of each kind, each check `runtimeChecks` refuses, each save, each diagnostic at a function's places, each
// store of outside data, and each literal cell's refusal (`literalCellChecks`). Any other refusal (one thrown in a
// gate's helper, the capture's exit) ends the list as its last gate, as the allowance ends it. `met` gives each gate's
// sentence, stage (`capture`, `answers`, `publication`, `outside data`, `copy cycles`, `literal cells`), site (file
// path and offsets) and `order`, its place in the route's order, in source order; a function place's gate that the
// answer over all calls stands in for, which the route goes on past, its `lift` (`checked`, `named` or `unowed`,
// `CoreGate`'s), and every other gate `lift: "held"` (a function place's held there is lifted only where the route's
// answers per call plan the package, as its `route` shows); and a gate's `because` where the route names which of its
// conditions refused it. `end` is `null` where the analysis ran to its end, else what ended it: `gate`, `allowance`, an
// internal error, a limit, a deadline or a crash; with `endedIn`, its last gate's stage, so that the stages before it
// were met whole. Such a row holds sites of its package's text, as `--modes`' does. `summary` adds packages and sites
// per gate (its sentence and stage), all and held, sites and packages per gate, `lift` and `because` where it gives
// one, packages per pair (the `first` gate → a gate the route meets after it), and in its last line's `perPackage`,
// per package by the first 12 hex digits of its name's SHA-256, its route's outcome, the screen's keys, `end` and each
// held gate in its list's order as `sentence (stage) | because`, `(none)` where it names none (#6909). `summary` and
// `compare` refuse a
// rows file whose gates lack a mark (`lift`, `order`, one `first` at the first held gate: counted before #5952), which
// is counted again. `summary` counts the reasons by line too, a reason's lines joined by `; ` (`reasonLines`). `compare`
// adds the counts per gate, held apart, and per pair where the sides differ, then both sides' per gate whole; of the
// packages whose base's `first` gate, held, the head lifts (its list met that stage whole and holds that sentence at
// that stage nowhere), packages per gate the head holds, a head that holds it elsewhere, or has no such list,
// undecided; and the sites both sides list with another `lift`, a site's gates matched as a multiset (identical lifts
// cancel; a rest that does not pair one way, ambiguous). These parts print counts alone, `--names` or not.
// A row of `--modes` or `--gates` lists the package's `functions` (each declaration, a nested one too: its name, file
// path and offsets). With `--function NAMES` (names separated by commas, a trailing `*` a prefix: `sexscriptLegacy*`,
// the importer's emitted helpers), `summary` adds the sites by the function they stand in, the innermost whose
// declaration holds a site's start: each mode's refusal by its sentence and diagnostics by severity and code, with
// their sites, (package, mode) pairs and packages; each gate by its sentence, stage and `lift`, with its sites and
// packages. A function NAMES takes is named, any other is `another function` (named with `--names`), a site outside
// every function `(top level)`, and one of a row without the list (counted before #7095) `(no function list)`, such
// rows counted; an answer `compare --modes` counts malformed names no site, and is counted. `compare` prints both
// sides' sites and packages of every key either side has; each side's sites stand in its own rows' functions, so the
// sides' texts may differ. `run` passes `--function` to its comparison.
// `count --gates --uses` gives each gate `use`, what stands around its site in the files the analysis received
// (`refusal-count-uses.mjs`): `node`, the kind of the innermost node with the site's span (a call's argument and a call
// alone as a statement share their value's span; the refusal is the value's); `at`, the use: its parent past
// parentheses, a call's argument by its callee (`author function NAME`, a name the language lists, `.METHOD`, `(other
// name)`) and position (`#N`, `NAME:`), an operand's side, a member's name, a `let`'s or `global`'s initializer with or
// without a written type, an assignment's value with its target's root (`typed root` where a declaration of its name has
// a written type), a `return` with its function's result typed or not, `${…}`, else the parent's kind and field, and
// `(no node at the site)`; `function`, the innermost function holding the site, as `--function` reads it, `null` at the
// top level; `declared`, where the read's root (past members, elements and parentheses) is a name, each declaration of
// that name in the package by name alone, not by scope (`let`, `global`, `parameter`, `for`), or where it calls an author
// function, its `result`, each `{ kind, type }`, `type` the written type by kinds, unions sorted, `null` without one;
// and at an author function's argument `parameter`, the one it binds (`boundParameterName`), `{ type, uses }`, `uses`
// the `at` of each place its name stands in the function's body, by name, a store into it included (`assignment target
// =`), or `null` where it binds none. `summary` adds sites and packages per sentence and stage, `lift`, function, `at`,
// declarations and parameter (an author function, there and in `at`, named as `--function` names it; a member's and a
// named argument's name `(name)` unless `--names`; a type's bars unspaced), and `compare` each such key whose counts
// differ; both count the gates without a `use` (a row counted without `--uses`).
// Imported, it runs no mode and gives `refusalPlaces`, what the listed run records of each refusal.
// On a patched tree, through the queue (`/opt/teasescript-agents/central-queue/README.md`), DIR the packages' folder, a
// path under `~/work` (such as `~/work/evidence/runtime-K-corpus/packages`), the same both times in a command:
//   sx-job submit --owner O --campaign C --shards 4 --checkout SHA [--patch FILE] --data DIR -- \
//     bash -c 'cd "$SX_CHECKOUT" && node tools/refusal-count.mjs count --packages "$0" --shard "$1/$2" \
//       > "$SX_OUT/rows.jsonl"' DIR '{i}' '{n}'
// Over packages whose folder names may not leave the job (the converted packages: a name is a creator's title), the
// rows stay in it: one job counts both trees and brings back only the comparison's counts (the four modes' too, with
// `--modes` in both counts and `--modes --packages "$0"` in the comparison; the gates', with `--gates` in both counts).
//   sx-job submit --owner O --campaign C --commit base=BASE --commit head=HEAD --data DIR -- bash -c '
//     c="$SX_TREE_head/tools/refusal-count.mjs"
//     node "$c" count --packages "$0" --tree "$SX_TREE_base" > "$TMPDIR/base.jsonl" &&
//       node "$c" count --packages "$0" --tree "$SX_TREE_head" > "$TMPDIR/head.jsonl" &&
//       node "$c" compare "$TMPDIR/base.jsonl" "$TMPDIR/head.jsonl" > "$SX_OUT/compare.txt"' DIR
// The screen's refusals are its own walk's (`syntaxRefusals`, #3788). A tree without that export is a usage error: an
// older tree is counted by its own `tools/refusal-count.mjs`, and one before #3772, which has none, by `main`
// `ed12b9de8e`'s, copied in with `--in` and given the tree with `--tree "$SX_CHECKOUT"`.
// Its counts are the queue's: another Node (the LXC's system Node 24, where a shell has no mise shims, against the
// workers' 26) runs out of stack or of a call's arguments elsewhere, so a row cut short there may be whole in the queue.
// Each mode exits 1 when a row it gives or reads has a screen its walk crashed in (past the route's first refusal, the
// walk runs only here: a walk that crashed gives no count), `compare` when no package is left to compare (above), and
// `compare --modes` when a pair is undecided or a row is of no package given; 2 on a usage error, an option `count` does
// not know included, or an unreadable input (a folder or a cases file that gives no package, a
// link in the folder to no folder, a package holding a link (at that package), a case of another shape, a case's name
// or a path in a case twice; a tree not built or without `syntaxRefusals`, with `--modes` one without `HELD_MODES` or
// this checkout not built, with `--gates` one without `coreGates`, a package twice among the rows read, a line of a
// rows file that is no row, a row whose `name` or `route.outcome` is no string, or a rows file whose gates lack a
// mark; `--uses` without `--gates`, or with a tree without `boundParameterName`); else 0.
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  answerSites,
  compareModes,
  hashOf,
  oneSpaced,
  packageDigest,
  printModes,
  sentence,
  warningSentence,
  workFactorOf,
} from "./refusal-count-modes.mjs";
import {
  compareGates,
  gatesTally,
  heldMoved,
  marksLacking,
  printGates,
} from "./refusal-count-gates.mjs";
import { hashedRow, hashedRows, packageHash } from "./refusal-count-hashed.mjs";
import {
  folderPackages,
  forked,
  linkRefused,
  readPackage,
  usageOf,
} from "./refusal-count-packages.mjs";
import {
  compareUses,
  innermostFunction,
  printUses,
  usesOf,
  usesTally,
  rowsWithUses,
} from "./refusal-count-uses.mjs";
import { casesOf, compileOptionsFor, inputsOf } from "./probe/cases.mjs";

const here = fileURLToPath(import.meta.url);
const usage = usageOf("refusal-count");
/** A folder's package's compile options: no host globals. */
const OPTIONS = { globals: [] };
const option = (args, name, fallback) => {
  const at = args.indexOf(name);
  if (at < 0) return fallback;
  if (at + 1 >= args.length) usage(`${name} takes a value`);
  if (args.lastIndexOf(name) !== at) usage(`${name} is given twice`);
  return args[at + 1];
};
/** Whether a row's package reached the analysis: a row without a screen stopped before it, or its child ended first. */
const analysed = (row) => row.screen !== undefined;
/** The arguments without `--names`, and whether it was given. */
const named = (args) => [args.filter((arg) => arg !== "--names"), args.includes("--names")];
/** A list of packages as printed: its count, and their names with `--names`. */
const listed = (names, withNames) =>
  `${names.length}${withNames && names.length > 0 ? ` (${names.join(", ")})` : ""}`;

/**
 * The built tree's modules this command reads: the operand table's too where the tree has it apart from the screen's;
 * `load(file)` imports one of `dist/src` (the probe's names one the tree lacks).
 */
async function treeOf(
  root,
  load = (file) => import(pathToFileURL(join(root, "dist", "src", file)).href),
) {
  const operands = "type-inference/core/slice-syntax/operand-rules.js";
  const [compiler, backend, syntax, facts, parser, operandTable] = await Promise.all([
    load("compiler.js"),
    load("type-inference/core/backend.js"),
    load("type-inference/core/slice-syntax.js"),
    load("language-facts.js"),
    load("parser.js"),
    existsSync(join(root, "dist", "src", operands)) ? load(operands) : {},
  ]);
  const builtins = new Set([
    ...(facts.CORE_RUNTIME_BUILTINS ?? []),
    ...(facts.TEASESCRIPT_PROTECTED_NAMES ?? []),
  ]);
  // (each ask's current name by its kind; an earlier name is `renamed`)
  const asks = new Map(
    Object.entries(facts.COMMANDS ?? {})
      .filter(([, word]) => word.interaction !== undefined && word.renamed === undefined)
      .map(([name, word]) => [word.interaction, name]),
  );
  return {
    ...compiler,
    ...backend,
    ...syntax,
    ...operandTable,
    parseSource: parser.parse,
    builtins,
    asks,
  };
}

/**
 * The package's function declarations (`--modes` or `--gates` rows' `functions`), a nested one too: each with its name,
 * its file's path and its offsets, by path and start.
 */
function declaredFunctions(tree, files) {
  const found = [];
  for (const { path, source } of files) {
    // (a walk of its own stack: a 5,000-term sum is deep for a recursive one)
    const stack = [tree.parseSource(source).program];
    const seen = new WeakSet();
    while (stack.length > 0) {
      const node = stack.pop();
      if (seen.has(node)) continue;
      seen.add(node);
      if (Array.isArray(node)) {
        for (const item of node) stack.push(item);
        continue;
      }
      if (node.kind === "functionDeclaration")
        found.push({
          name: node.name.name,
          path,
          start: node.span.start.offset,
          end: node.span.end.offset,
        });
      for (const [key, value] of Object.entries(node))
        if (key !== "span" && value !== null && typeof value === "object") stack.push(value);
    }
  }
  return found.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : a.start - b.start));
}

/** A built test helper of this checkout's own (`--modes`). */
const ownHelper = (file) =>
  import(pathToFileURL(join(dirname(here), "..", "dist", "tests", "helpers", file)).href);

/** The tree's `boundParameterName` (`function-arguments.ts`), by which `--uses` binds an argument; else `undefined`. */
const bindingOf = (root) =>
  import(pathToFileURL(join(root, "dist", "src", "function-arguments.js")).href).then(
    (module) => module.boundParameterName,
    () => undefined,
  );

/** The tree's four modes (`HELD_MODES`), each with its `name` and its `run`. */
async function heldModesOf(root) {
  const { HELD_MODES } = await import(
    pathToFileURL(join(root, "dist", "tests", "helpers", "type-core-held-host.js")).href
  );
  return HELD_MODES;
}

/** The JSON of `file`. */
function jsonOf(file) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    // (not the parser's message: it may quote a source)
    usage(`cannot read ${file} as JSON (${error?.code ?? error?.constructor?.name})`);
  }
}

/**
 * The packages of a cases file, read as the probe reads it (`casesOf`), sorted by name, each `{ name, files, options,
 * sent }`: its files sorted by path as a folder's are, its compile's options (`compileOptionsFor`: what it declares, the
 * host names of its own inputs or else of the domain file `domain`'s), and `sent` them for its child. No case, a case or
 * an input of another shape, or a name or a path in a case twice is a usage error.
 */
function casePackages(file, domain, withNames) {
  const refuse = (problem) => usage(`${file} is no cases file: ${problem}`);
  const cases = casesOf(jsonOf(file), refuse);
  const inputs =
    domain === null
      ? [{}]
      : inputsOf(jsonOf(domain), "--domain", (problem) => usage(`${domain}: ${problem}`));
  if (cases.length === 0) refuse("it holds no case");
  const names = new Set();
  const packages = cases.map((item, index) => {
    const what = `case ${index}${withNames ? ` (${JSON.stringify(item.name)})` : ""}`;
    if (names.has(item.name)) refuse(`${what} has a name an earlier case has`);
    names.add(item.name);
    const files = item.files;
    if (new Set(files.map(({ path }) => path)).size !== files.length)
      refuse(`${what} has a path twice`);
    const sorted = [...files].sort((a, b) => (a.path < b.path ? -1 : 1));
    const options = compileOptionsFor(item, item.inputs ?? inputs, [], undefined);
    return {
      name: item.name,
      files: () => sorted,
      options,
      sent: { name: item.name, files: sorted, options },
    };
  });
  return packages.sort((a, b) => (a.name < b.name ? -1 : 1));
}

/**
 * The packages `--packages DIR`, or `--cases FILE` with `--domain FILE` where given, gives, one of them in `args` (`mode`
 * names the mode for a usage error), or those of them that `matching` matches, where given.
 */
function packagesOf(args, withNames, mode, matching) {
  const folder = option(args, "--packages", null);
  const cases = option(args, "--cases", null);
  const domain = option(args, "--domain", null);
  if ((folder === null) === (cases === null))
    usage(`${mode} takes one of --packages DIR and --cases FILE`);
  if (domain !== null && cases === null)
    usage(`${mode} takes --domain with --cases, whose cases it gives host values`);
  const packages =
    folder === null
      ? casePackages(cases, domain, withNames)
      : folderPackages(folder, withNames, "refusal-count");
  if (matching === undefined) return packages;
  const pattern = patternOf(matching) ?? usage(MATCHING_USAGE);
  const chosen = packages.filter(({ files }) => files().some(({ source }) => pattern.test(source)));
  if (chosen.length === 0) usage(`none of the ${packages.length} packages matches ${pattern}`);
  return chosen;
}

const MATCHING_USAGE = "--matching takes a regular expression, as 'askForm|prefill:'";
/** The regular expression `text`, `^` and `$` at each line's ends, or `null` where it is none. */
function patternOf(text) {
  try {
    return new RegExp(text, "m");
  } catch {
    return null;
  }
}

/** What the syntax screen reads of a compile's `options`: the host globals' names and the host functions'. */
const hostsOf = (tree, { globals, builtins = [] }) => [
  new Set(globals),
  ...(typeof tree.hostFunctions === "function" ? [tree.hostFunctions(builtins)] : []),
];

/**
 * Every refusal of the syntax screen, in its order, with its form (`syntaxRefusals`): a part a row refuses is of the
 * form `<row> part`.
 */
function screenRefusals(tree, files, hosts) {
  const functionsOf = tree.authorFunctions(files.map((file) => file.program));
  return [...tree.syntaxRefusals(files, ...hosts)].map(({ file, span, what, node, part }) => ({
    file,
    span,
    what,
    form: part ? `${node.kind} part` : formOf(tree, node, functionsOf(file)),
  }));
}

/**
 * A refused node's form: its kind, and for a call what it calls: a name the language lists (a built-in, or a protected
 * name: the prelude, `takePhoto`), else an author function, a method or a computed callee (`(other name)`, which no known source
 * reaches, closes the set); for an ask its name, and its prefill's kind where it has one. No name of the package's.
 */
function formOf(tree, node, functions) {
  if (node.kind === "interactionExpression") {
    let prefill =
      node.prefill ??
      node.formArguments.find((argument) => argument.name.name === "prefill")?.value ??
      null;
    while (prefill?.kind === "parenthesizedExpression") prefill = prefill.expression;
    const ask = `${node.kind} ${tree.asks.get(node.interactionKind) ?? node.interactionKind}`;
    return prefill === null ? ask : `${ask} prefill ${prefill.kind}`;
  }
  if (node.kind !== "callExpression") return node.kind;
  const callee = node.callee;
  if (callee.kind === "identifier")
    return functions.has(callee.name)
      ? "callExpression (author function)"
      : tree.builtins.has(callee.name)
        ? `callExpression ${callee.name}`
        : "callExpression (other name)";
  return callee.kind === "propertyAccessExpression"
    ? "callExpression (method)"
    : "callExpression (computed callee)";
}

/** The form at an analysis refusal's site: the outermost node there, and its position where it is a command's operand. */
function formAt(tree, program, site, functions) {
  // the outermost node at the site whose kind is a row's, found by an explicit stack of the nodes holding the site
  let found = null;
  const pending = [{ value: program.statements, up: null }];
  for (let next = pending.pop(); next !== undefined && found === null; next = pending.pop()) {
    const { value, up } = next;
    if (value === null || typeof value !== "object") continue;
    if (Array.isArray(value)) {
      for (const item of value) pending.push({ value: item, up });
      continue;
    }
    const isNode = typeof value.kind === "string" && value.span?.start !== undefined;
    if (isNode && (value.span.start.offset > site.start || value.span.end.offset < site.end))
      continue;
    const here = isNode ? { node: value, up } : up;
    if (
      isNode &&
      value.span.start.offset === site.start &&
      value.span.end.offset === site.end &&
      value.kind in tree.DISPOSITIONS
    )
      found = here;
    else
      for (const [key, child] of Object.entries(value))
        if (key !== "span") pending.push({ value: child, up: here });
  }
  if (found === null) return "(no node at the site)";
  const node = found.node;
  // (an ask at an operand is named, before its position)
  const ask = node.kind === "interactionExpression" ? `${formOf(tree, node, functions)} in ` : "";
  for (let owner = found.up; owner !== null; owner = owner.up) {
    const position = tree.positionsOf(owner.node).find(([, operand]) => operand === node)?.[0];
    if (position !== undefined) return `${ask}${owner.node.kind} ${position}`;
    if (
      owner.node.kind === "callExpression" &&
      owner.node.arguments.some((argument) => argument.value === node)
    )
      return `${ask}${formOf(tree, owner.node, functions)} argument`;
  }
  return formOf(tree, node, functions);
}

/**
 * The kind of the node a refused form at `site` stands in: the smallest node of `program` that holds the site and is
 * wider than it, such as the `letStatement` or the `functionParameter` of a written type, or the type it is part of;
 * `program` for a statement of the file's own.
 */
function standsIn(program, site) {
  let holder = null;
  const pending = [program.statements];
  for (let value = pending.pop(); value !== undefined; value = pending.pop()) {
    if (value === null || typeof value !== "object") continue;
    if (Array.isArray(value)) {
      for (const item of value) pending.push(item);
      continue;
    }
    if (typeof value.kind === "string" && value.span?.start !== undefined) {
      const { start, end } = value.span;
      if (start.offset > site.start || end.offset < site.end) continue;
      const width = end.offset - start.offset;
      if (width > site.end - site.start && (holder === null || width < holder.width))
        holder = { kind: value.kind, width };
    }
    for (const [key, child] of Object.entries(value)) if (key !== "span") pending.push(child);
  }
  return holder?.kind ?? "program";
}

/**
 * Over the built tree at `root`, what the listed run records of a refusal `error` the route gave `request` at `stage`
 * (`recordRefusals`, `tests/helpers/core-refusals.ts`): at the screen, `in`, the kind of node the refused form stands
 * in; past it, `form`, as `count` gives a refused route's, and `because`, its site's held gate's reason (`coreGates`, as
 * `--gates` gives it) or why none. The probe's `load` imports the tree's modules, its `treeAsRead` guards their reads.
 */
export async function refusalPlaces(root, load = undefined, treeAsRead = (tree) => tree) {
  const tree = treeAsRead(await treeOf(root, load));
  return (request, error, stage) => refusalPlace(tree, request, error, stage);
}

function refusalPlace(tree, request, error, stage) {
  const programs = request.files.map((file) => file.program);
  const { site, what } = error;
  if (stage === "screen") return { in: standsIn(programs[site.file], site) };
  const form = formAt(tree, programs[site.file], site, tree.authorFunctions(programs)(site.file));
  let gates;
  try {
    gates = tree.coreGates(request).gates;
  } catch (failure) {
    return { form, because: `(no gates listed: ${failure?.constructor?.name ?? typeof failure})` };
  }
  const gate = gates.find(
    ({ refusal, lift }) =>
      lift === undefined &&
      refusal.what === what &&
      refusal.site.file === site.file &&
      refusal.site.start === site.start &&
      refusal.site.end === site.end,
  );
  if (gate === undefined) return { form, because: "(no held gate at its site)" };
  return { form, because: reasonOf(gate.because).because ?? "(none named)" };
}

/** A compile's result, or what it threw. */
function settle(compile) {
  try {
    return { result: compile() };
  } catch (error) {
    return { error };
  }
}

/** A compile of `files` with `options` on the candidate route, and its analysis's request (none before the analysis). */
function compiled(tree, files, options) {
  let request;
  const tracked = {
    name: tree.CORE_BACKEND.name,
    analyze(received) {
      request = received;
      return tree.CORE_BACKEND.analyze(received);
    },
  };
  const settled = settle(() => tree.compileProjectWithBackend(files, options, tracked));
  return { settled, request };
}

/** A compile's outcome: plan, errors, refused (its sentence, and its form at the site), or an internal error. */
function outcomeOf(tree, settled, programs, functionsOf) {
  if (settled.result !== undefined) {
    const codes = new Set(settled.result.diagnostics.map((diagnostic) => diagnostic.code));
    // (the compiler's own ends of an analysis: a limit, and native stack exhaustion)
    if (codes.has("TSC012")) return { outcome: "limit" };
    if (codes.has("TSC007"))
      return { outcome: "internal error", class: "stack exhaustion (TSC007)" };
    const runChecks = runChecksOf(settled.result.diagnostics);
    return {
      outcome: settled.result.plan !== null ? "plan" : "errors",
      ...(Object.keys(runChecks).length > 0 ? { runChecks } : {}),
    };
  }
  const error = settled.error;
  if (!(error instanceof tree.CandidateOutsideSlice))
    return { outcome: "internal error", class: error?.constructor?.name ?? typeof error };
  return {
    outcome: "refused",
    what: sentence(error.what),
    form: formAt(tree, programs[error.site.file], error.site, functionsOf(error.site.file)),
    ...(error.limit ? { limit: true } : {}),
  };
}

const traceOf = ({ outcome, ...rest }) =>
  outcome === "refused"
    ? { outcome: "stopped", ...rest }
    : outcome === "plan" || outcome === "errors"
      ? { outcome: "completed" }
      : { outcome, ...rest };

/** A run-checked warning's key (`runCheck`, #5691): its code, its kind and the gate it planned past. */
const runCheckKey = (diagnostic) =>
  `${diagnostic.code} | ${diagnostic.runCheck.kind} | ${sentence(diagnostic.runCheck.gate)}`;

/** The sites of each run-checked warning's key among a compile's warnings, by key, in key order. */
function runChecksOf(diagnostics) {
  const counts = new Map();
  for (const diagnostic of diagnostics)
    if (diagnostic.severity === "warning" && diagnostic.runCheck !== undefined)
      counts.set(runCheckKey(diagnostic), (counts.get(runCheckKey(diagnostic)) ?? 0) + 1);
  return Object.fromEntries([...counts].sort(([a], [b]) => (a < b ? -1 : 1)));
}

/** The sites of each warning of the compile's `result` of `files`, by its code and sentence, in that order. */
function warningsOf({ diagnostics }, files) {
  const sources = files.map(({ source }) => oneSpaced(source));
  const counts = {};
  for (const { severity, code, message } of diagnostics) {
    if (severity !== "warning") continue;
    const key = `${code} ${warningSentence(message, sources)}`;
    counts[key] = (counts[key] ?? 0) + 1;
  }
  return Object.fromEntries(Object.entries(counts).sort(([a], [b]) => (a < b ? -1 : 1)));
}

/** The analysis's gates past the screen (`--gates`, see the header), in source order, the first held gate marked. */
function gatesOf(tree, files, options) {
  let listed;
  const stop = new Error("listed");
  const settled = settle(() =>
    tree.compileProjectWithBackend(files, options, {
      name: "core",
      analyze(received) {
        listed = tree.coreGates(received);
        throw stop;
      },
    }),
  );
  // (no gate, where the compile ended of itself: a limit, or an internal error)
  if (listed === undefined) {
    const { outcome, class: cause } = outcomeOf(tree, settled, [], () => new Map());
    return { met: [], end: outcome === "internal error" ? `internal error (${cause})` : outcome };
  }
  // (`first`, as the header says: the first gate the route holds in its order; one the answer over all calls lifts is
  // gone past, and the trace's stop can be such a gate)
  const firstHeld = listed.gates.findIndex((gate) => gate.lift === undefined);
  const met = listed.gates
    .map(({ refusal, stage, because, lift }, at) => ({
      sentence: sentence(refusal.what),
      stage,
      path: refusal.path,
      start: refusal.site.start,
      end: refusal.site.end,
      order: at,
      ...(at === firstHeld ? { first: true } : {}),
      lift: lift ?? "held",
      ...reasonOf(because),
      file: refusal.site.file,
    }))
    .sort((a, b) => a.file - b.file || a.start - b.start || a.end - b.end)
    .map((gate) => {
      const { file: _file, ...listed } = gate;
      return listed;
    });
  // (where the list ended early, the stage of its last gate: the stages before it were met whole)
  const last = listed.gates.at(-1);
  return {
    met,
    end: listed.end,
    ...(listed.end !== null && last !== undefined ? { endedIn: last.stage } : {}),
  };
}

/** A gate's reason where the route names one (`CoreGate`'s `because`), or why it gave none. */
function reasonOf(because) {
  if (typeof because !== "function") return {};
  try {
    return { because: because() };
  } catch (error) {
    return { because: `unclassed (${error?.constructor?.name ?? typeof error})` };
  }
}

/**
 * The gates' reasons (`--gates`' `because`), each split into its parts by `partsOf`: per sentence, stage, `lift` and
 * part, its sites, its packages and, as the first refusal, its packages; each package by `hashOf` its name, never its
 * name. `heading` is the table's heading, its columns named.
 */
function printReasons(rows, heading, partsOf) {
  const tally = new Map();
  for (const row of rows)
    for (const gate of Array.isArray(row.gates?.met) ? row.gates.met : []) {
      if (gate.because === undefined) continue;
      for (const part of new Set(partsOf(gate.because))) {
        const key = `${gate.sentence} (${gate.stage}) | ${gate.lift} | ${part}`;
        let entry = tally.get(key);
        if (entry === undefined)
          tally.set(key, (entry = { sites: 0, packages: new Set(), first: new Set() }));
        const hash = packageHash(row);
        entry.sites += 1;
        entry.packages.add(hash);
        if (gate.first === true) entry.first.add(hash);
      }
    }
  if (tally.size === 0) return null;
  const ranked = [...tally].sort((a, b) => b[1].sites - a[1].sites || (a[0] < b[0] ? -1 : 1));
  console.log(`\n## ${heading}`);
  for (const [key, { sites, packages, first }] of ranked)
    console.log(
      `${String(sites).padStart(6)} | ${String(packages.size).padStart(6)} | ${String(first.size).padStart(6)} | ${key}\n         ${[...packages].sort().join(" ")}`,
    );
  return Object.fromEntries(
    ranked.map(([key, { sites, packages, first }]) => [
      key,
      { sites, packages: [...packages].sort(), first: [...first].sort() },
    ]),
  );
}

/** `summary`'s `perPackage` (the header): each package of `rows` by `hashOf` its name, in the hashes' order. */
function perPackage(rows) {
  const entries = rows.map((row) => {
    const met = Array.isArray(row.gates?.met) ? row.gates.met : [];
    const held = met
      .filter((gate) => gate.lift === "held")
      .map((gate) => `${gate.sentence} (${gate.stage}) | ${gate.because ?? "(none)"}`);
    const screen = Object.keys(row.screen ?? {});
    return [
      packageHash(row),
      { route: row.route.outcome, screen, end: row.gates?.end ?? null, held },
    ];
  });
  return Object.fromEntries(entries.sort(([a], [b]) => (a < b ? -1 : 1)));
}

/**
 * `--function`'s test of a function's name: NAMES separated by commas, each a name, or with a trailing `*` its prefix
 * (`sexscriptLegacy*`, the importer's helpers); `null` where NAMES holds none.
 */
function functionTest(names) {
  const parts = names.split(",").filter((part) => part !== "" && part !== "*");
  if (parts.length === 0) return null;
  return (name) =>
    parts.some((part) => (part.endsWith("*") ? name.startsWith(part.slice(0, -1)) : name === part));
}

const FUNCTION_USAGE = "--function takes NAMES, separated by commas, a trailing * a prefix";

/**
 * The group of a site of `row`, by `row.functions`: the innermost function holding its start, by its name where
 * `named` takes it or `withNames`, else `another function`; `(top level)` outside every function; `(no function list)`
 * for a row without one (counted before #7095).
 */
function groupsOf(row, named, withNames) {
  if (!Array.isArray(row.functions)) return () => "(no function list)";
  return (path, start) => {
    const inner = innermostFunction(row.functions, path, start);
    if (inner === null) return "(top level)";
    return named(inner.name) || withNames ? inner.name : "another function";
  };
}

/**
 * The sites of `rows` by the function they stand in (`--function`, the header): each mode's refusal (by its sentence)
 * and diagnostics (by severity and code), with their sites, (package, mode) pairs and packages; each gate (by its
 * sentence, stage and `lift`), with its sites and packages; and the rows of sites without a function list.
 */
function functionTally(rows, named, withNames) {
  const tally = { without: 0, malformed: 0, modes: new Map(), gates: new Map() };
  const add = (map, key, name, pair) => {
    let entry = map.get(key);
    if (entry === undefined)
      map.set(key, (entry = { sites: 0, pairs: new Set(), packages: new Set() }));
    entry.sites += 1;
    entry.packages.add(name);
    if (pair !== undefined) entry.pairs.add(pair);
  };
  for (const row of rows) {
    const met = Array.isArray(row.gates?.met) ? row.gates.met : [];
    const modes =
      row.modes !== null && typeof row.modes === "object" ? Object.entries(row.modes) : [];
    // (a row of `--modes` or `--gates`, whatever it holds, against a plain row, which lists no function)
    if (!Array.isArray(row.functions) && (row.modes !== undefined || row.gates !== undefined))
      tally.without += 1;
    const group = groupsOf(row, named, withNames);
    for (const [mode, answer] of modes) {
      const sites = answerSites(answer);
      // (counted, as `compare --modes` counts it undecided; it names no site)
      if (sites === null) tally.malformed += 1;
      for (const [path, start, what] of sites ?? [])
        add(tally.modes, `${group(path, start)} | ${what}`, row.name, `${row.name}\0${mode}`);
    }
    for (const gate of met)
      add(
        tally.gates,
        `${group(gate.path, gate.start)} | ${gate.sentence} (${gate.stage}) | ${gate.lift}`,
        row.name,
      );
  }
  return tally;
}

/** A count's cells, each padded as the tables' are. */
const cells = (...counts) => counts.map((n) => String(n).padStart(6)).join(" | ");

/** `summary`'s part by function (`--function NAMES`), and its JSON part. */
function printFunctions(rows, names, named, withNames) {
  const tally = functionTally(rows, named, withNames);
  console.log(
    `\n## by function (--function ${names}; rows of sites without a function list, counted before #7095: ${tally.without}; malformed answers, no site counted: ${tally.malformed}): the modes' answers: sites | pairs | packages | function | answer`,
  );
  const keys = (map) => [...map.keys()].sort();
  for (const key of keys(tally.modes)) {
    const { sites, pairs, packages } = tally.modes.get(key);
    console.log(`${cells(sites, pairs.size, packages.size)} | ${key}`);
  }
  console.log("\n## by function: the gates: sites | packages | function | sentence (stage) | lift");
  for (const key of keys(tally.gates)) {
    const { sites, packages } = tally.gates.get(key);
    console.log(`${cells(sites, packages.size)} | ${key}`);
  }
  const object = (map, withPairs) =>
    Object.fromEntries(
      keys(map).map((key) => {
        const { sites, pairs, packages } = map.get(key);
        return [
          key,
          { sites, ...(withPairs ? { pairs: pairs.size } : {}), packages: packages.size },
        ];
      }),
    );
  return {
    names,
    without: tally.without,
    malformed: tally.malformed,
    modes: object(tally.modes, true),
    gates: object(tally.gates, false),
  };
}

/** `compare`'s part by function (`--function NAMES`): both sides' counts of every key either side has. */
function compareFunctions(base, head, names, named, withNames) {
  const [b, h] = [base, head].map((rows) => functionTally(rows, named, withNames));
  console.log(
    `\n## by function (--function ${names}; rows of sites without a function list, counted before #7095: base ${b.without}, head ${h.without}; malformed answers, no site counted: base ${b.malformed}, head ${h.malformed}): the modes' answers: sites base | head | packages base | head | function | answer`,
  );
  for (const part of ["modes", "gates"]) {
    if (part === "gates")
      console.log(
        "\n## by function: the gates: sites base | head | packages base | head | function | sentence (stage) | lift",
      );
    for (const key of [...new Set([...b[part].keys(), ...h[part].keys()])].sort()) {
      const [x, y] = [b[part].get(key), h[part].get(key)];
      console.log(
        `${cells(x?.sites ?? 0, y?.sites ?? 0, x?.packages.size ?? 0, y?.packages.size ?? 0)} | ${key}`,
      );
    }
  }
}

/** One package's row (see the header). */
async function row(treeRoot, name, files, options, withGates, withFunctions, withUses, send) {
  const tree = await treeOf(treeRoot);
  const hosts = hostsOf(tree, options);
  const { settled, request } = compiled(tree, files, options);
  const result = {
    name,
    files: files.length,
    ...(withFunctions ? { functions: declaredFunctions(tree, files) } : {}),
  };
  // (stopped before the analysis: the compiler's own errors)
  if (request === undefined)
    return { ...result, reached: false, route: outcomeOf(tree, settled, [], () => new Map()) };
  const core = request.files;
  const programs = core.map((file) => file.program);
  const functionsOf = tree.authorFunctions(programs);
  const first = tree.outsideSyntax(core, ...hosts);
  const route = outcomeOf(tree, settled, programs, functionsOf);
  if (route.outcome === "refused") route.stage = first === null ? "answers" : "syntax";
  // (sent before the screen's walk, without the form the walk gives: a deadline or a crash in it ends the screen,
  // and a forced trace not yet run)
  const early = { ...route };
  if (early.stage === "syntax") delete early.form;
  await send({
    ...result,
    route: early,
    screen: "pending",
    ...(first === null ? { trace: traceOf(route) } : {}),
  });
  const refusals = screenRefusals(tree, core, hosts);
  const screen = {};
  for (const refusal of refusals) {
    const key = `${sentence(refusal.what)} | ${refusal.form}`;
    screen[key] = (screen[key] ?? 0) + 1;
  }
  if (route.outcome === "refused" && first !== null && refusals.length > 0)
    route.form = refusals[0].form;
  const past = () =>
    settle(() =>
      tree.compileProjectWithBackend(files, options, {
        name: "core",
        analyze: (received) => tree.coreOutcome(received),
      }),
    );
  const known = {
    ...result,
    route,
    screen,
    ...(settled.result === undefined ? {} : { warnings: warningsOf(settled.result, files) }),
  };
  let traced;
  if (first === null) traced = { ...known, trace: traceOf(route) };
  else {
    // (sent before the forced trace, so a deadline or a crash in it ends the trace alone)
    await send({ ...known, trace: { outcome: "pending", forced: true } });
    traced = {
      ...known,
      trace: { ...traceOf(outcomeOf(tree, past(), programs, functionsOf)), forced: true },
    };
  }
  if (!withGates) return traced;
  // (sent before the gates, so a deadline or a crash in their compile ends them alone)
  await send({ ...traced, gates: "pending" });
  const gates = gatesOf(tree, files, options);
  if (withUses) {
    const useOf = usesOf(
      { ...tree, boundParameterName: await bindingOf(treeRoot) },
      core,
      result.functions,
    );
    gates.met = gates.met.map((gate) => ({ ...gate, use: useOf(gate) }));
  }
  return { ...traced, gates };
}

/** A compile's answer in one mode (`--modes`, see the header). */
function modeAnswer(tree, own, options, { settled, request }) {
  if (settled.result === undefined) {
    const error = settled.error;
    if (!(error instanceof tree.CandidateOutsideSlice))
      return { answer: "internal error", cause: error?.constructor?.name ?? typeof error };
    const files = request.files;
    return {
      answer: "refused",
      refusal: {
        what: error.what,
        sentence: sentence(error.what),
        stage: tree.outsideSyntax(files, ...hostsOf(tree, options)) === null ? "answers" : "syntax",
        path: files[error.site.file].path,
        start: error.site.start,
        end: error.site.end,
        ...(error.limit ? { limit: true } : {}),
      },
    };
  }
  const { plan, diagnostics } = settled.result;
  const codes = new Set(diagnostics.map((diagnostic) => diagnostic.code));
  const answer = codes.has("TSC012")
    ? "limit"
    : codes.has("TSC007")
      ? "internal error"
      : plan !== null
        ? "plan"
        : "errors";
  const ordered = diagnostics
    .map(({ severity, code, path, span }) => ({
      severity,
      code,
      path,
      start: span.start.offset,
      end: span.end.offset,
    }))
    .map((diagnostic) => [JSON.stringify(diagnostic), diagnostic])
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([, diagnostic]) => diagnostic);
  return {
    answer,
    ...(answer === "internal error" ? { cause: "stack exhaustion (TSC007)" } : {}),
    ...(request === undefined ? { reached: false } : {}),
    diagnostics: ordered,
    ...(answer === "plan"
      ? {
          plan: {
            // (without its version, which a change raises in every plan alike, #8593)
            hash: createHash("sha256")
              .update(own.jsonText({ ...plan, version: undefined }))
              .digest("hex"),
            checks: own.planCheckList(plan),
          },
        }
      : {}),
  };
}

/**
 * The tree's work meter (`--modes`' `work`): `measured(run)` runs `run` and returns its value and the most units one
 * work ledger it charged holds (`WorkLedger`'s `total`, what its allowance is held to; a regional ledger's units are
 * its parent's too, so a sum would count them twice). `null` where the tree has no `WorkLedger`.
 */
async function workMeterOf(root) {
  const file = join(root, "dist", "src", "type-inference", "core", "budget.js");
  const ledger = existsSync(file) ? (await import(pathToFileURL(file).href)).WorkLedger : undefined;
  if (typeof ledger?.prototype?.charge !== "function") return null;
  const { charge } = ledger.prototype;
  let charged = new Set();
  let last = null;
  ledger.prototype.charge = function (...args) {
    // (one ledger charges many times in a row: the set is read only at its change)
    if (this !== last) charged.add((last = this));
    return charge.apply(this, args);
  };
  return (run) => {
    [charged, last] = [new Set(), null];
    const value = run();
    return [value, Math.max(0, ...[...charged].map((work) => work.total))];
  };
}

/** One package's answer in each of the tree's modes, and its work where the tree has a meter, each sent once made. */
async function modesOf(treeRoot, files, options, send) {
  const [tree, held, checks, publication, measured] = await Promise.all([
    treeOf(treeRoot),
    heldModesOf(treeRoot),
    ownHelper("plan-checks.js"),
    ownHelper("type-core-oracles-publication.js"),
    workMeterOf(treeRoot),
  ]);
  const own = { planCheckList: checks.planCheckList, jsonText: publication.jsonText };
  await send({ digest: packageDigest(files, options) });
  for (const mode of held) {
    const run = () => mode.run(() => compiled(tree, files, options));
    const [settled, work] = measured === null ? [run()] : measured(run);
    await send({
      mode: mode.name,
      answer: modeAnswer(tree, own, options, settled),
      ...(work === undefined ? {} : { work }),
    });
  }
}

/** A screen the walk crashed in, which gives no count (a deadline is a cut too, but no failure of the walk). */
const walkCrashed = (row) => row.screenCut?.startsWith("exit") === true;

/** The parts of a row without an answer, as their child did not end of itself (`forked`), each with how it ended. */
const cutParts = (row) =>
  Object.entries({
    route: row.route.outcome,
    screen: row.screenCut,
    trace: row.trace?.outcome,
    gates: row.gates?.end,
    modes: row.modesCut,
  }).filter(([, end]) => end === "deadline" || end?.startsWith("exit ") === true);

/**
 * Both sides' rows with each part that is cut on a side taken out on both, a package whose route or screen is taken out
 * whole; `partial`, the names of the packages cut in a part but their modes; and `cuts`, `[package's hash, part, base's
 * state, head's state]` for each part cut, the modes' left to `compareModes` where it runs (`withModes`): how it ended,
 * `answered`, or that the side does not have it.
 */
function answeredOnBoth(base, head, withModes) {
  const sides = [base, head].map((rows) => new Map(rows.map((row) => [row.name, row])));
  const taken = new Map();
  const partial = new Set();
  const cuts = [];
  const state = (row, part) =>
    row === undefined
      ? "no row"
      : (cutParts(row).find(([cut]) => cut === part)?.[1] ??
        (row[part] === undefined ? "none counted" : "answered"));
  for (const name of new Set([...base, ...head].map((row) => row.name))) {
    const both = sides.map((rows) => rows.get(name));
    const parts = new Set(
      both.flatMap((row) => (row === undefined ? [] : cutParts(row))).map(([part]) => part),
    );
    if (parts.size === 0) continue;
    taken.set(name, parts);
    if (parts.size > 1 || !parts.has("modes")) partial.add(name);
    for (const part of parts)
      if (part !== "modes" || !withModes)
        cuts.push([packageHash(both[0] ?? both[1]), part, ...both.map((row) => state(row, part))]);
  }
  const answered = (rows) =>
    rows.flatMap((row) => {
      const parts = taken.get(row.name);
      if (parts === undefined) return [row];
      if (parts.has("route") || parts.has("screen")) return [];
      return [Object.fromEntries(Object.entries(row).filter(([key]) => !parts.has(key)))];
    });
  return { base: answered(base), head: answered(head), partial, cuts };
}

/** `count`'s flags, and its options with a value. */
const COUNT_FLAGS = ["--names", "--hash-names", "--modes", "--gates", "--uses"];
const COUNT_VALUED = [
  "--packages",
  "--cases",
  "--domain",
  "--matching",
  "--shard",
  "--tree",
  "--deadline",
];

async function count(input) {
  for (let at = 0; at < input.length; at += 1)
    if (COUNT_VALUED.includes(input[at])) at += 1;
    else if (!COUNT_FLAGS.includes(input[at])) usage(`count does not take ${input[at]}`);
  const [args, withNames] = named(input);
  const withHashes = args.includes("--hash-names");
  if (withHashes && withNames) usage("count takes one of --names and --hash-names");
  const withModes = args.includes("--modes");
  const withGates = args.includes("--gates");
  const withUses = args.includes("--uses");
  if (withUses && !withGates) usage("count takes --uses with --gates, whose gates it describes");
  const treeRoot = resolve(option(args, "--tree", join(dirname(here), "..")));
  const [shard, shards] = option(args, "--shard", "0/1").split("/").map(Number);
  if (!(shards >= 1 && shard >= 0 && shard < shards)) usage("--shard is I/N with 0 <= I < N");
  const seconds = Number(option(args, "--deadline", "600"));
  const deadline = seconds * 1000;
  // (a timer takes at most 2^31 - 1 ms; past it Node fires at once)
  if (!(deadline > 0 && deadline <= 2 ** 31 - 1))
    usage("--deadline is seconds above 0, at most 2147483");
  const matching = option(args, "--matching", undefined);
  const packages = packagesOf(args, withNames, "count", matching);
  let tree;
  try {
    tree = await treeOf(treeRoot);
  } catch (error) {
    usage(
      `cannot load the built tree ${treeRoot} (${error?.code ?? error?.constructor?.name}): build it first`,
    );
  }
  if (typeof tree.syntaxRefusals !== "function")
    usage(
      `the tree ${treeRoot} has no export syntaxRefusals: an older tree is counted by its own tools/refusal-count.mjs`,
    );
  if (withGates && typeof tree.coreGates !== "function")
    usage(
      `the tree ${treeRoot} has no export coreGates: --gates counts a tree that lists its gates`,
    );
  if (withUses && typeof (await bindingOf(treeRoot)) !== "function")
    usage(
      `the tree ${treeRoot} has no built boundParameterName (function-arguments.js): --uses binds an argument by it`,
    );
  if (withModes) {
    const held = await heldModesOf(treeRoot).catch(() => undefined);
    if (!Array.isArray(held)) usage(`the tree ${treeRoot} has no built HELD_MODES`);
    await Promise.all(
      ["plan-checks.js", "type-core-oracles-publication.js"].map((file) => ownHelper(file)),
    ).catch(() => usage("this checkout's test helpers are not built: build it first"));
  }
  let crashed = 0;
  let cut = 0;
  for (const [index, { name, files, sent }] of packages.entries()) {
    if (index % shards !== shard) continue;
    const line = await childRow(
      treeRoot,
      name,
      sent,
      deadline,
      withNames,
      withGates,
      withModes,
      withUses,
    );
    if (walkCrashed(line)) crashed += 1;
    if (withModes) {
      Object.assign(line, await childModes(treeRoot, name, sent, deadline, withNames));
      if (line.modesCut !== undefined) cut += 1;
    }
    const whole = { ...line, deadline: seconds, matching };
    const paths = () => files().map(({ path }) => path);
    console.log(JSON.stringify(withHashes ? hashedRow(whole, paths()) : whole));
  }
  if (cut > 0)
    console.error(`refusal-count: a deadline or a crash cut the modes off in ${cut} package(s)`);
  if (crashed > 0) {
    console.error(`refusal-count: the screen walk crashed in ${crashed} package(s)`);
    process.exitCode = 1;
  }
}

async function childRow(treeRoot, name, sent, deadline, withNames, withGates, withModes, withUses) {
  let line = null;
  const end = await forked(
    here,
    [
      "child",
      treeRoot,
      withNames ? "--names" : "",
      withGates ? "--gates" : "",
      // (a row of sites, the modes' or the gates', lists the functions they stand in)
      withModes || withGates ? "--functions" : "",
      withUses ? "--uses" : "",
    ],
    sent,
    deadline,
    (message) =>
      Object.hasOwn(message, "link")
        ? linkRefused(name, sent.root, message.link, withNames, "refusal-count")
        : (line = message),
  );
  if (line === null) return { name, route: { outcome: end } };
  // (gates not listed where the analysis was reached: cut by how the child ended)
  const gates =
    withGates && line.reached !== false && line.gates?.met === undefined
      ? { gates: { met: [], end } }
      : {};
  if (line.screen === "pending") return { ...line, screen: {}, screenCut: end, ...gates };
  if (line.trace?.outcome === "pending")
    return { ...line, trace: { outcome: end, forced: true }, ...gates };
  return { ...line, ...gates };
}

/** The package's `digest`, `modes` and `work`, and `modesCut` where its child did not end of itself. */
async function childModes(treeRoot, name, sent, deadline, withNames) {
  let digest;
  const modes = {};
  const work = {};
  const end = await forked(
    here,
    ["modes-child", treeRoot, withNames ? "--names" : ""],
    sent,
    deadline,
    (message) => {
      if (Object.hasOwn(message, "link"))
        linkRefused(name, sent.root, message.link, withNames, "refusal-count");
      else if (Object.hasOwn(message, "digest")) digest = message.digest;
      else {
        modes[message.mode] = message.answer;
        if (message.work !== undefined) work[message.mode] = message.work;
      }
    },
  );
  return {
    ...(digest === undefined ? {} : { digest }),
    modes,
    ...(Object.keys(work).length === 0 ? {} : { work }),
    ...(end === "exit 0" ? {} : { modesCut: end }),
  };
}

/** A row's shape (see the header): every row a version of `count` wrote has `name` and `route`. */
const claimsRow = (value) =>
  value !== null &&
  typeof value === "object" &&
  !Array.isArray(value) &&
  Object.hasOwn(value, "name") &&
  Object.hasOwn(value, "route");

function rowsOf(paths, withNames) {
  const rows = [];
  for (const path of paths) {
    let files;
    let gathered;
    try {
      gathered = statSync(path).isDirectory();
      files = gathered
        ? readdirSync(path, { recursive: true, withFileTypes: true })
            .filter((entry) => entry.isFile() && entry.name.endsWith(".jsonl"))
            .map((entry) => join(entry.parentPath, entry.name))
            .sort()
        : [path];
    } catch {
      usage(`cannot read ${path}`);
    }
    for (const file of files) {
      let text;
      try {
        text = readFileSync(file, "utf8");
      } catch {
        usage(`cannot read ${file}`);
      }
      const lines = text
        .split("\n")
        .filter((line) => line.trim() !== "")
        .map((line) => {
          try {
            return JSON.parse(line);
          } catch {
            return undefined;
          }
        });
      // (below a folder, another tool's file holds no row)
      if (gathered && !lines.some(claimsRow)) {
        // (named, so that a shard cut short before its first row is not missed unseen)
        console.error(
          `refusal-count: passed over ${file}: no row (another tool's file, or a rows file cut short?)`,
        );
        continue;
      }
      const lacking = new Map();
      for (const row of lines) {
        if (row === undefined) usage(`a line of ${file} is no JSON (a rows file cut short?)`);
        if (!claimsRow(row)) usage(`a line of ${file} is no row (no name and route)`);
        if (typeof row.name !== "string" || typeof row.route?.outcome !== "string")
          usage(`a row of ${file} has no string name or route.outcome`);
        if (rows.some((other) => other.name === row.name))
          usage(
            `${withNames ? row.name : "a package"} is twice among the rows read (two campaigns in one folder?)`,
          );
        for (const mark of marksLacking(row)) lacking.set(mark, (lacking.get(mark) ?? 0) + 1);
        rows.push(row);
      }
      // (the gates' counts read only rows that carry the marks: an older file is counted again, never read)
      const marks = [...lacking].map(([mark, n]) => `${mark} ${n}`).join(", ");
      if (lacking.size > 0)
        usage(
          `rows of ${file} lack the gates' marks (#5952), rows per mark: ${marks}; count their commit again with this tool's \`count --gates\` (its header gives the queue's command)`,
        );
    }
  }
  return rows;
}

/** Packages per key of each part: the screen's sentence and form, the route's first refusal, the trace's stop. */
function tally(rows) {
  const parts = { screen: new Map(), route: new Map(), trace: new Map() };
  const add = (part, key) => parts[part].set(key, (parts[part].get(key) ?? 0) + 1);
  const outcomes = { route: new Map(), trace: new Map() };
  const clean = [];
  const planned = [];
  const before = [];
  const sources = { own: 0, forced: 0 };
  // (each run-checked warning's key: its sites and the packages that have it)
  const warnings = new Map();
  for (const row of rows) {
    for (const key of Object.keys(row.screen ?? {})) add("screen", key);
    for (const [key, n] of Object.entries(row.route.runChecks ?? {})) {
      const at = warnings.get(key) ?? { sites: 0, packages: 0 };
      warnings.set(key, { sites: at.sites + n, packages: at.packages + 1 });
    }
    if (row.route.outcome === "refused")
      add(
        "route",
        `${row.route.what} | ${row.route.form ?? "(walk cut off)"} (${row.route.stage})`,
      );
    if (row.trace?.outcome === "stopped") add("trace", `${row.trace.what} | ${row.trace.form}`);
    const outcomeOf = (part, value) => part.set(value, (part.get(value) ?? 0) + 1);
    outcomeOf(
      outcomes.route,
      row.reached === false ? "stopped before the analysis" : row.route.outcome,
    );
    if (row.trace !== undefined) {
      sources[row.trace.forced ? "forced" : "own"] += 1;
      outcomeOf(
        outcomes.trace,
        row.trace.outcome === "internal error"
          ? `internal error (${row.trace.class})`
          : row.trace.outcome,
      );
    }
    if (row.reached === false) before.push(row.name);
    else if (row.route.outcome === "plan" || row.route.outcome === "errors") clean.push(row.name);
    if (row.reached !== false && row.route.outcome === "plan") planned.push(row.name);
  }
  return { parts, outcomes, clean, planned, before, sources, warnings };
}

/** The run-checked warnings' total sites by kind, from `tally`'s keys (`code | kind | gate`). */
function warningKinds(warnings) {
  const kinds = new Map();
  for (const [key, { sites }] of warnings) {
    const kind = key.split(" | ")[1];
    kinds.set(kind, (kinds.get(kind) ?? 0) + sites);
  }
  return kinds;
}

const sorted = (map) => [...map].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));

const compiledRow = (row) => analysed(row) && ["plan", "errors"].includes(row.route.outcome);
const holdsWarnings = (row) => compiledRow(row) && row.warnings !== undefined;
/** Whether a row whose compile gave a plan or errors is without its warnings: an older row, or one cut off. */
const lacksWarnings = (row) => compiledRow(row) && row.warnings === undefined;

/** Each kind of warning (`warnings`' keys, see the header) among `rows`: its sites and the packages that have it. */
function warningsByKind(rows) {
  const kinds = new Map();
  for (const row of rows)
    for (const [kind, n] of Object.entries(row.warnings)) {
      const at = kinds.get(kind) ?? { sites: 0, packages: 0 };
      kinds.set(kind, { sites: at.sites + n, packages: at.packages + 1 });
    }
  return kinds;
}

const sitesOf = (kinds) => [...kinds.values()].reduce((total, { sites }) => total + sites, 0);

/** `compare`'s warnings by kind (see the header): only packages both sides compiled are counted against each other. */
function printWarningsByKind(base, head) {
  const [before, after] = [base, head].map(
    (rows) => new Map(rows.filter(holdsWarnings).map((row) => [row.name, row])),
  );
  const both = [...before.keys()].filter((name) => after.has(name));
  const [b, h] = [before, after].map((rows) => warningsByKind(both.map((name) => rows.get(name))));
  const unread = new Set([...base, ...head].filter(lacksWarnings).map((row) => row.name));
  const alone = [
    [before, after],
    [after, before],
  ].map(([side, other]) =>
    [...side].filter(([name]) => !other.has(name) && !unread.has(name)).map(([, row]) => row),
  );
  const all = new Set([...base, ...head].map((row) => row.name)).size;
  console.log(
    "\n## warnings by kind: sites base | head | packages base | head | code and first sentence",
  );
  if (both.length === 0)
    console.log(
      `NO WARNINGS WERE COMPARED: none of the ${all} packages compiled on both sides with its warnings counted`,
    );
  else
    console.log(
      `packages compiled on both sides: ${both.length} of ${all}; their warnings: base ${sitesOf(b)}, head ${sitesOf(h)}`,
    );
  const kinds = [...new Set([...b.keys(), ...h.keys()])].sort();
  let alike = 0;
  for (const kind of kinds) {
    const [x, y] = [b, h].map((side) => side.get(kind) ?? { sites: 0, packages: 0 });
    if (x.sites === y.sites && x.packages === y.packages) alike += 1;
    else
      console.log(
        `${[x.sites, y.sites, x.packages, y.packages].map((n) => String(n).padStart(6)).join(" | ")} | ${kind}`,
      );
  }
  if (both.length > 0) console.log(`kinds with the same counts on both sides: ${alike}`);
  console.log(
    `packages compiled on one side alone, not compared: ${["base", "head"]
      .map(
        (side, at) =>
          `${side} ${alone[at].length} (${sitesOf(warningsByKind(alone[at]))} warnings)`,
      )
      .join(", ")}`,
  );
  if (unread.size > 0)
    console.log(
      `packages whose row lacks its warnings on a side, not compared: ${unread.size} (count an older side again; a row cut off at its deadline takes a longer one)`,
    );
}

/** The rows' deadlines (`count`'s `deadline`, in seconds), each with its packages; `not recorded` before #7024. */
function deadlinesOf(rows) {
  const deadlines = new Map();
  for (const row of rows) {
    const key = row.deadline === undefined ? "not recorded" : `${row.deadline} s`;
    deadlines.set(key, (deadlines.get(key) ?? 0) + 1);
  }
  return deadlines;
}

/** The deadlines as printed: each with its packages, as `summary` prints the route's outcomes. */
const deadlinesText = (deadlines) =>
  sorted(deadlines)
    .map(([key, n]) => `${key} ${n}`)
    .join(", ") || "no package";

/** The rows' parts, as `--matching` chose them, each with its packages. */
const partsText = (rows) =>
  [...Map.groupBy(rows, (row) => row.matching ?? "every package")]
    .map(([part, of]) => `${part} ${of.length}`)
    .join(", ");

/** A count as printed: `≥ n` where it is the analysis's, a lower bound (a trace ends at its first refusal there). */
const counted = (part, key, n) =>
  (part === "trace" || key.endsWith("(answers)") ? `≥ ${n}` : String(n)).padStart(6);

function summary(input) {
  const [given, withNames] = named(input);
  const names = option(given, "--function", null);
  const args = given.filter((arg, at) => arg !== "--function" && given[at - 1] !== "--function");
  if (args.length === 0) usage("summary needs ROWS...");
  const chosen = names === null ? null : (functionTest(names) ?? usage(FUNCTION_USAGE));
  const rows = rowsOf(args, withNames);
  const { parts, outcomes, clean, planned, before, sources, warnings } = tally(rows);
  const list = (names) => listed(names, withNames);
  console.log(
    `packages ${rows.length}; the route: ${sorted(outcomes.route)
      .map(([k, n]) => `${k} ${n}`)
      .join(", ")}`,
  );
  console.log(`planned: ${list(planned)}`);
  console.log(`no refusal (a plan, or errors after the analysis): ${list(clean)}`);
  console.log(`stopped before the analysis (the compiler's own errors): ${list(before)}`);
  console.log(
    `traces ${sources.own + sources.forced} (the route's own where the screen passed ${sources.own}, forced past the screen ${sources.forced}): ${sorted(
      outcomes.trace,
    )
      .map(([k, n]) => `${k} ${n}`)
      .join(", ")}`,
  );
  const screensCut = rows.filter((row) => row.screenCut !== undefined).map((row) => row.name);
  console.log(`screens cut off (a deadline or a crash in the walk): ${list(screensCut)}`);
  const cut = rows.filter(
    (row) => row.trace?.outcome === "deadline" || row.trace?.outcome?.startsWith("exit"),
  );
  console.log(
    `traces cut off (a deadline or a crash past the route): ${list(cut.map((row) => row.name))}`,
  );
  if (rows.some((row) => row.matching !== undefined))
    console.log(`packages per --matching: ${partsText(rows)}`);
  const deadlines = deadlinesOf(rows);
  console.log(`packages per deadline (a package child's CPU time): ${deadlinesText(deadlines)}`);
  console.log(
    "a count at the analysis stage is a lower bound: a trace ends at its first refusal there (marked ≥)",
  );
  const titles = {
    screen: "the screen, every refusal",
    route: "the route's first refusal",
    trace: "the analysis, where its trace stopped",
  };
  for (const part of ["screen", "route", "trace"]) {
    console.log(`\n## ${titles[part]}: packages | sentence | form`);
    for (const [key, n] of sorted(parts[part])) console.log(`${counted(part, key, n)} | ${key}`);
  }
  const kinds = warningKinds(warnings);
  console.log(
    `\n## warnings where the route plans past a gate, a value checked when the script runs: ${[...kinds].map(([kind, n]) => `${kind} ${n}`).join(", ") || "none"}; sites | packages | code | kind | gate`,
  );
  for (const [key, { sites, packages }] of [...warnings].sort(
    (a, b) => b[1].sites - a[1].sites || (a[0] < b[0] ? -1 : 1),
  ))
    console.log(`${String(sites).padStart(6)} | ${String(packages).padStart(6)} | ${key}`);
  const byKind = warningsByKind(rows.filter(holdsWarnings));
  console.log(
    `\n## warnings by kind, ${sitesOf(byKind)} in the ${rows.filter(holdsWarnings).length} of ${rows.length} packages with their warnings counted: sites | packages | code and first sentence`,
  );
  for (const [kind, { sites, packages }] of [...byKind].sort(
    (a, b) => b[1].sites - a[1].sites || (a[0] < b[0] ? -1 : 1),
  ))
    console.log(`${String(sites).padStart(6)} | ${String(packages).padStart(6)} | ${kind}`);
  // (`count --gates`' rows: every gate of the analysis, the first refusal's and those behind it)
  const gates = rows.some((row) => row.gates !== undefined) ? printGates(gatesTally(rows)) : null;
  const reasons =
    gates === null
      ? null
      : printReasons(
          rows,
          "the gates' reasons: sites | packages | first in | sentence (stage) | reason; packages by hash",
          (because) => [because],
        );
  // (a reason names each condition that refused the gate on a line of its own, the lines joined by "; ", #6900)
  const reasonLines =
    gates === null
      ? null
      : printReasons(
          rows,
          "the gates' reasons by line: sites | packages | first in | sentence (stage) | a line of the reason; packages by hash",
          (because) => because.split("; "),
        );
  const byFunction = names === null ? null : printFunctions(rows, names, chosen, withNames);
  const takes = chosen ?? (() => false);
  const uses = rowsWithUses(rows)
    ? printUses(usesTally(rows, (row) => groupsOf(row, takes, withNames), takes, withNames))
    : null;
  const crashed = rows.filter(walkCrashed).map((row) => row.name);
  if (crashed.length > 0) {
    console.log(`\nthe screen walk crashed: ${list(crashed)}`);
    process.exitCode = 1;
  }
  const object = (map) => Object.fromEntries(sorted(map));
  console.log(
    JSON.stringify({
      packages: rows.length,
      planned: planned.length,
      clean: clean.length,
      before: before.length,
      outcomes: object(outcomes.route),
      traceSources: sources,
      traces: object(outcomes.trace),
      screen: object(parts.screen),
      first: object(parts.route),
      stops: object(parts.trace),
      warnings: Object.fromEntries([...warnings].sort(([a], [b]) => (a < b ? -1 : 1))),
      warningKinds: object(kinds),
      lowerBounds:
        "stops, and first refusals at the answers: a trace ends at its first refusal there",
      deadlines: object(deadlines),
      ...(gates === null ? {} : { gates }),
      ...(reasons === null ? {} : { reasons }),
      ...(reasonLines === null ? {} : { reasonLines }),
      ...(byFunction === null ? {} : { byFunction }),
      ...(uses === null ? {} : { uses }),
      ...(gates === null ? {} : { perPackage: perPackage(rows) }),
    }),
  );
}

/** Whether a key's form is an ask's bare kind, as a row counted before the ask's name gives it. */
const bareAsk = (key) => /\| interactionExpression( \((syntax|answers)\))?$/.test(key);

/** A row's route as `compare` names it for a package that moved. */
const routeText = (row) =>
  row === undefined
    ? "no row"
    : row.reached === false
      ? "stopped before the analysis"
      : row.route.outcome === "refused"
        ? `refused: ${row.route.what} (${row.route.stage})`
        : row.route.outcome;

/** What `was` counts more of than `is`, as `compare` lists it under `sign`: `counts` a key's sites on each side. */
const more = (sign, what, was = {}, is = {}) =>
  Object.entries(was)
    .filter(([key, n]) => n > (is[key] ?? 0))
    .map(([key, n]) => `${sign} ${what} ${key} ×${n - (is[key] ?? 0)}`);

/**
 * `compare`'s packages that moved, each by its hash: which parts of its row differ (`partsApart` of two rows), its route
 * on both sides, where both sides list gates how many each holds, and what it lost and gained of the screen's refusals,
 * the held gates and the warnings; then how many packages did not move, but those analysed on neither side and those
 * `partial`, of which a part was not compared.
 */
function printMoved(base, head, partial, partsApart) {
  const [before, after] = [base, head].map((rows) => new Map(rows.map((row) => [row.name, row])));
  const lines = [];
  let [alike, unread] = [0, 0];
  for (const name of new Set([...before.keys(), ...after.keys()])) {
    const [was, is] = [before.get(name), after.get(name)];
    const parts = partsApart(was, is);
    const held = heldMoved(was, is);
    const gates = [
      ...more("-", "gate", Object.fromEntries(held?.left ?? [])),
      ...more("+", "gate", Object.fromEntries(held?.came ?? [])),
    ];
    if (gates.length > 0) parts.push("held gates");
    const unknown = [was, is].some((row) => row !== undefined && lacksWarnings(row));
    if (unknown) unread += 1;
    const warnings = unknown
      ? []
      : [
          ...more("-", "warning", was?.warnings, is?.warnings),
          ...more("+", "warning", is?.warnings, was?.warnings),
        ];
    if (warnings.length > 0) parts.push("warnings");
    if (parts.length === 0) {
      if (analysed(was) && !partial.has(name)) alike += 1;
      continue;
    }
    const refusals = [
      ...more("-", "refusal", was?.screen, is?.screen),
      ...more("+", "refusal", is?.screen, was?.screen),
    ];
    lines.push(
      `${packageHash(was ?? is)} | ${parts.join(", ")} | ${routeText(was)} → ${routeText(is)} | ${held === null ? "-" : `${held.base} → ${held.head}`} | ${[...refusals, ...gates, ...warnings].join("; ") || "-"}`,
    );
  }
  console.log(
    `\n## packages that moved: package (hash) | what differs | route base → head | held gates base → head | lost (-) and gained (+): the screen's refusals, held gates by site, warnings${
      unread === 0
        ? ""
        : ` (warnings not compared in ${unread} packages, whose row lacks them on a side)`
    }`,
  );
  for (const line of lines.sort()) console.log(line);
  console.log(`packages that did not move: ${alike}`);
}

/**
 * `compare`'s line on the packages analysed on neither side, whose rows are alike without a comparison; where none of
 * the `all` packages was analysed on either side, that nothing was compared, and exit 1.
 */
function printUncompared(base, head, all, withNames) {
  const reached = new Set([...base, ...head].filter(analysed).map((row) => row.name));
  const given = new Set([...base, ...head].map((row) => row.name));
  const neither = [...given].filter((name) => !reached.has(name)).sort();
  if (reached.size === 0) {
    console.log(
      `NOTHING WAS COMPARED: none of the ${all} packages was analysed on either side with an answer on both (each stopped at the compiler's own errors, or its child ended first; a case names its host values in its globals or inputs, or takes them from --domain)`,
    );
    process.exitCode = 1;
  } else if (neither.length > 0)
    console.log(
      `packages analysed on neither side, so not compared: ${listed(neither, withNames)} of ${all}`,
    );
}

async function compare(input) {
  const [given, withNames] = named(input);
  const withModes = given.includes("--modes");
  const sourced = given.includes("--packages") || given.includes("--cases");
  const factorText = option(given, "--work-factor", null);
  const names = option(given, "--function", null);
  const chosen = names === null ? null : (functionTest(names) ?? usage(FUNCTION_USAGE));
  const valued = ["--packages", "--cases", "--domain", "--work-factor", "--function"];
  const args = given.filter(
    (arg, at) => arg !== "--modes" && !valued.includes(arg) && !valued.includes(given[at - 1]),
  );
  if (args.length !== 2) usage("compare needs BASE_ROWS HEAD_ROWS");
  if (withModes !== sourced || (given.includes("--domain") && !withModes))
    usage(
      "compare takes --modes with --packages DIR or --cases FILE [--domain FILE], the packages both sides counted",
    );
  const factor = workFactorOf(factorText ?? "2");
  if (factorText !== null && !withModes)
    usage("compare takes --work-factor with --modes, whose rows hold the work");
  if (factor === null) usage("--work-factor is a number above 1");
  const [baseRows, headRows] = args.map((path) => rowsOf([path], withNames));
  const rows = [...baseRows, ...headRows];
  const parts = new Set(rows.map((row) => row.matching));
  if (parts.size > 1)
    usage(`the rows are of several parts (${partsText(rows)}): count both sides alike`);
  const [matching] = parts;
  const packages = withModes ? packagesOf(given, withNames, "compare --modes", matching) : [];
  const hashed = hashedRows(rows);
  if (hashed === null)
    usage("some rows are of count --hash-names and some are not: count both sides alike");
  const { base, head, partial, cuts } = answeredOnBoth(baseRows, headRows, withModes);
  const [b, h] = [tally(base), tally(head)];
  const crashed = rows.filter(walkCrashed).map((row) => row.name);
  console.log(
    `packages: base ${baseRows.length}, head ${headRows.length}; no refusal: base ${b.clean.length}, head ${h.clean.length}`,
  );
  if (cuts.length > 0) {
    console.log(
      `NO ANSWER on a side, so not compared: in ${new Set(cuts.map(([hash]) => hash)).size} packages a deadline or a crash (out of memory: exit SIGABRT) cut a part short: package (hash) | part | base | head`,
    );
    for (const cut of cuts) console.log(cut.join(" | "));
  }
  if (matching !== undefined) console.log(`only the packages with a text that matches ${matching}`);
  console.log("a count at the analysis stage is a lower bound (marked ≥)");
  console.log(
    `packages per deadline (a package child's CPU time): base ${deadlinesText(deadlinesOf(baseRows))}; head ${deadlinesText(deadlinesOf(headRows))}`,
  );
  for (const part of ["screen", "route", "trace"]) {
    console.log(`\n## ${part}: base | head | sentence | form`);
    const keys = [...new Set([...b.parts[part].keys(), ...h.parts[part].keys()])].sort();
    for (const key of keys) {
      const [x, y] = [b.parts[part].get(key) ?? 0, h.parts[part].get(key) ?? 0];
      if (x !== y) console.log(`${counted(part, key, x)} | ${counted(part, key, y)} | ${key}`);
    }
  }
  const bare = [b, h].map((side) =>
    Object.values(side.parts).some((keys) => [...keys.keys()].some(bareAsk)),
  );
  const [bk, hk] = [warningKinds(b.warnings), warningKinds(h.warnings)];
  console.log(
    `\n## warnings where the route plans past a gate: sites base | head | code | kind | gate (by kind: ${
      [...new Set([...bk.keys(), ...hk.keys()])]
        .sort()
        .map((kind) => `${kind} ${bk.get(kind) ?? 0} → ${hk.get(kind) ?? 0}`)
        .join(", ") || "none"
    })`,
  );
  for (const key of [...new Set([...b.warnings.keys(), ...h.warnings.keys()])].sort()) {
    const [x, y] = [b.warnings.get(key)?.sites ?? 0, h.warnings.get(key)?.sites ?? 0];
    if (x !== y) console.log(`${String(x).padStart(6)} | ${String(y).padStart(6)} | ${key}`);
  }
  printWarningsByKind(baseRows, headRows);
  if (bare[0] !== bare[1])
    console.log(
      `\nthe ${bare[0] ? "base" : "head"}'s rows give an ask the bare form interactionExpression, without its name: count both sides with this tool to compare their asks`,
    );
  // (in any order of keys, as two versions of this command may write them)
  const canonical = (part) =>
    JSON.stringify(part, (_, value) =>
      value !== null && typeof value === "object" && !Array.isArray(value)
        ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)))
        : value,
    );
  const refusalsOf = (row) => canonical([row.route, row.screen, row.trace]);
  const before = new Map(base.map((row) => [row.name, refusalsOf(row)]));
  const after = new Map(head.map((row) => [row.name, refusalsOf(row)]));
  const moved = [...new Set([...before.keys(), ...after.keys()])]
    .filter((name) => before.get(name) !== after.get(name))
    .sort();
  console.log(`\npackages whose refusals differ: ${listed(moved, withNames)}`);
  printUncompared(base, head, new Set(rows.map((row) => row.name)).size, withNames);
  printMoved(base, head, partial, (was, is) =>
    ["route", "screen", "trace"].filter((part) => canonical(was?.[part]) !== canonical(is?.[part])),
  );
  if ([...base, ...head].some((row) => row.gates !== undefined)) compareGates(base, head);
  if (names !== null) compareFunctions(base, head, names, chosen, withNames);
  if (rowsWithUses([...base, ...head])) {
    const takes = chosen ?? (() => false);
    const [b, h] = [base, head].map((rows) =>
      usesTally(rows, (row) => groupsOf(row, takes, withNames), takes, withNames),
    );
    compareUses(b, h);
  }
  if (crashed.length > 0) {
    console.log(`\nthe screen walk crashed: ${listed(crashed, withNames)}`);
    process.exitCode = 1;
  }
  if (withModes) {
    const manifest = new Map(
      packages.map(({ name, files, options = OPTIONS }) => [
        hashed ? hashOf(name) : name,
        packageDigest(files(), options),
      ]),
    );
    const held = await ownHelper("type-core-held-host.js").catch(() =>
      usage("this checkout's test helpers are not built: build it first"),
    );
    const counts = compareModes(
      baseRows,
      headRows,
      manifest,
      held.HELD_MODES.map((mode) => mode.name),
      factor,
      hashed ? (name) => name : hashOf,
    );
    printModes(counts);
    if (counts.undecided > 0 || counts.foreign.base > 0 || counts.foreign.head > 0)
      process.exitCode = 1;
  }
}

const [mode, ...rest] = process.argv.slice(2);
if (!import.meta.main) {
  // (imported, as the listed run imports `refusalPlaces`: its exports alone)
} else if (mode === "child" || mode === "modes-child") {
  const [treeRoot, withNames, withGates, withFunctions, withUses] = rest;
  const {
    name,
    files: given,
    root,
    options = OPTIONS,
  } = await new Promise((received) => process.once("message", received));
  try {
    // (each message delivered before the work after it, which a deadline may cut)
    const send = (message) => new Promise((sent) => process.send(message, sent));
    const files = given ?? readPackage(root);
    if (!Array.isArray(files)) {
      await send(files);
      process.exit(0);
    }
    if (mode === "child")
      await send(
        await row(
          treeRoot,
          name,
          files,
          options,
          withGates === "--gates",
          withFunctions === "--functions",
          withUses === "--uses",
          send,
        ),
      );
    else await modesOf(treeRoot, files, options, send);
    process.exit(0);
  } catch (error) {
    // (no message: it may quote a package)
    console.error(
      `refusal-count: ${withNames === "--names" ? name : "a package"}: ${error?.constructor?.name}`,
    );
    process.exit(3);
  }
} else if (mode === "run" || mode === "report") {
  const { runMode, RunUsage } = await import("./count-run.mjs");
  const tool = {
    name: "refusal-count",
    file: "tools/refusal-count.mjs",
    flags: ["--modes", "--gates", "--uses"],
    valued: ["--deadline", "--matching"],
    compareValued: ["--work-factor", "--function"],
    cutShort: (row) => cutParts(row).map(([part, end]) => `${part} ${end}`),
    compare: (flags, { "work-factor": factor, function: names, matching }) => {
      if (matching !== undefined && patternOf(matching) === null)
        throw new RunUsage(MATCHING_USAGE);
      if (flags.includes("--uses") && !flags.includes("--gates"))
        throw new RunUsage("run takes --uses with --gates, whose gates it describes");
      if (factor !== undefined && !flags.includes("--modes"))
        throw new RunUsage("run takes --work-factor with --modes, whose rows hold the work");
      if (factor !== undefined && workFactorOf(factor) === null)
        throw new RunUsage("--work-factor is a number above 1");
      if (names !== undefined && !flags.includes("--modes") && !flags.includes("--gates"))
        throw new RunUsage("run takes --function with --modes or --gates, whose rows hold sites");
      if (names !== undefined && functionTest(names) === null) throw new RunUsage(FUNCTION_USAGE);
      return [
        ...(flags.includes("--modes")
          ? [
              "--modes",
              "--packages",
              "{packages}",
              ...(factor === undefined ? [] : ["--work-factor", factor]),
            ]
          : []),
        ...(names === undefined ? [] : ["--function", names]),
      ];
    },
  };
  process.exitCode = runMode(tool, mode, rest, usage);
} else if (mode === "count") await count(rest);
else if (mode === "summary") summary(rest);
else if (mode === "compare") await compare(rest);
else usage("the mode is count, summary, compare, run or report (see the header)");
