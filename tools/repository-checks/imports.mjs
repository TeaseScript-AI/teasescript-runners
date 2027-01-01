#!/usr/bin/env node
// The direction of the imports the repository's documents declare, and cycles (`pnpm run check:imports`, part of
// `check:pretest` and `tools/check-changed.mjs`):
//
//   node tools/repository-checks/imports.mjs              (in the repository's top folder)
//   node tools/repository-checks/imports.mjs --groups     (the same check, and each group's files on standard output)
//   node tools/repository-checks/imports.mjs --base REV   (the waiting list against REV's, below; no cruise)
//
// Any other argument list exits 2, but for `--cruise root|vue`, the check's own call of each cruise.
//
// The claim: dependency-cruiser, cruising each tsconfig with the compiler's import elision, reports no edge a rule
// forbids, and its graph has no value cycle outside the waiting list; and no file of the values layer imports a file
// outside it in the forms B4 reads (B4, which reads its files itself, below).
//
// The files are Git's list (tracked, and untracked but not ignored) of `.ts`, `.tsx`, `.mts`, `.cts`, `.js`, `.mjs`,
// `.cjs` and `.vue` files that are regular files in the working tree, outside `tests/fixtures/`, whose files are
// deliberate shapes. dependency-cruiser cruises them twice, in two processes at once, because what the compiler erases
// depends on the project's options: `player/vue/` with `player/vue/tsconfig.json` (`verbatimModuleSyntax`, the `@/`
// paths), everything else with the root `tsconfig.json`. Each file's imports come from its own project's cruise, so a
// code file that such an import reaches and its own project's cruise did not read is refused: it is not among Git's
// files. `tsPreCompilationDeps: "specify"` marks each import the compiler erases; the others are value imports. It reads
// `.vue` scripts with `@vue/compiler-sfc`.
//
// The declared boundaries count every import, erased ones too, as they couple the folders alike:
// - B1, `src/` imports nothing under `player/` or `playground/`: `docs/ARCHITECTURE.md` "Implemented deterministic
//   vertical slice" (parse … runtime state and events, then the playground and the framework-independent Playroom
//   adapter, then the Vue Playroom).
// - B2, `src/` imports only the packages `PACKAGES` admits for it: `CURRENT-DESIGN.md` "System map" ("The engine and
//   shared domain contracts remain framework-independent TypeScript") and `docs/ARCHITECTURE.md` "Accepted
//   boundaries".
// - B3, `player/` outside `player/vue/` imports nothing under `player/vue/`, and only the packages `PACKAGES` admits for
//   it: `docs/ARCHITECTURE.md` "Implemented deterministic vertical slice" (the framework-independent Playroom adapter
//   before the Vue Playroom) and "Implemented source-layout seams"; `player/README.md` "Implementation seams".
// - B4, a file of the values layer imports only files of the layer in the forms B4 reads, so no chain of those imports
//   reaches `src/runtime/`: `docs/ARCHITECTURE.md` "Implemented source-layout seams". The layer is a closed set, read
//   from the working tree, not from the cruises. A member is a regular `.ts` file other than `.d.ts` under
//   `src/values/`, at any depth outside a folder named `node_modules`, ignored and untracked ones included, or a shared
//   module `SHARED_VALUES` lists, a `.ts` file directly in `src/` whose name is ASCII letters, digits, `_` and `-`.
//   `walk` in `valuesLayer` decides every other entry under the folder, and `valuesLayer` every other path in the list.
//   Each member must be a regular file whose real path is its path and that TypeScript parses, read as UTF-8.
//   `valuesLayer` reads these forms in a member's text: import and export declarations, `import()` types and calls,
//   `import =`, `import.` properties, string-named module declarations, the three triple-slash reference kinds,
//   compiler pragmas and calls of a `require` the layer does not define (Vite and Rolldown bundle a literal `require()`
//   call's target; a `declare`d one defines nothing). Of them it admits only an import whose specifier is relative,
//   ends in `.js` (plain path segments), names a member and has no `.js` entry beside it, and refuses each other one at
//   its line, every compiler pragma TypeScript's parser records included. The waiting list holds no entry of a member's imports. B4's pass, its
//   waiting-list refusals included, runs and prints before the cruises: its lines are complete when that pass
//   completes, and a failure to read or parse a member ends the check non-zero and promises nothing more. The compile
//   side's own imports of the runtime (`RUNTIME_ABI`, the type `GeneratedLibrary`, the plan's digest, the operations
//   the type core shares with the engine) come from files outside the layer.
// - B5, `player/` and `playground/` import nothing under `src/runtime/`: they reach the engine through its entry
//   modules, such as `src/playback.ts`: `docs/ARCHITECTURE.md` "Implemented source-layout seams". The crossings that
//   remain are listed in `imports-waiting.json`, one entry per importing file and runtime file, whose `waits` names
//   the work it waits for or the reason it is kept (#3220); a new name imported over a pair already listed is not
//   refused.
// - B6, the parser (`src/parser.ts` and `src/parser/`) imports nothing from the constant evaluator,
//   `src/static-evaluation.ts`: `src/parser/README.md` "Imports". It refuses the direct import only, not one through
//   another module: in this cruise, which keeps erased imports for the boundaries, a `reachable` rule follows them
//   too, and a rule cannot leave them out.
// - B7, `src/runtime/values/` imports nothing under `src/runtime/debug/` or `src/runtime/host-data/`, as constant
//   folding runs that code too: `docs/ARCHITECTURE.md` "Implemented source-layout seams".
// - B8, a reader of the type checker's analysis, a file of its check publication (`CORE_READERS`), imports from
//   `src/type-inference/core/` only another reader and the modules `READER_MODULES` admits, each by its group of
//   #7383's reading: the answers, the facts' own types, work accounting, the slice's syntax rules and stateless rules.
//   A module is admitted whole, as a rule judges paths and not names, so a rule or a type that lives beside the
//   analysis's state or work, such as `ExactPath`'s solver reads or the collector's program, is not admitted: its
//   imports wait with the reaches into that state. Three admitted modules hold state on purpose: `answers.ts` (the
//   answers, `CorePass` too), `items.ts` (the facts' types, `IngressGraph` too) and `budget.ts` (the work ledger, which
//   every reader charges). #7383 (readings 135024, 135033); its readers
//   take what they need through `Answers` (`src/type-inference/core/README.md` "Query owners": the check result "owns
//   no analysis state").
// - B9, the new type checker in `src/type-inference/checker/` and the rest of `src/` stand apart until it takes over:
//   it imports nothing of `src/type-inference/core/`, and no other file of `src/` imports it, so that no compile asks
//   it and its last piece deletes the old one. ADR 0033, with 190117, 190201 and 190243 on #7927.
// - B10, inside that folder a file imports only files that stand before it in `CHECKER_FILES`, those of `PLAN_LOOK` only
//   each other, as they look again at what the others decided, and only those of `CHECKER_READS_SCRIPT` read the syntax:
//   what a form means is said once, in the graph. ADR 0033, decision 11, with 190117 and 190201 on #7927.
// An area's admitted set is closed: anything it imports that is not one of the repository's files and not an admitted
// package is refused, Node's built-ins and an import dependency-cruiser cannot resolve included. Each admitted package
// names its reason; a package that belongs is one more line there, and adding a dependency needs `AGENTS.md`'s
// justification first. Node's built-ins are admitted only in `NODE_FILES`: the browser bundle loads the rest of
// `player/`.
//
// Cycles (`IMPLEMENTATION-AND-REVIEW.md` "Code structure": "dependencies run one way, without cycles"): a group of two
// or more files that reach each other through value imports is refused (a file that imports itself is no group). The
// groups are the strongly connected components of
// dependency-cruiser's graph, computed here: its `circular` rule judges one cycle per module, and named 4 files of a
// 10-file group in `player/engine-bridge/ops/` (#2026). One exception: `player/vue/src/components/ui/` is shadcn-vue's
// generated code (`player/vue/components.json`), whose `<dir>/index.ts` re-exports `<dir>/X.vue` while `X.vue` imports
// its variants from `"."`. A group of one `components/ui/<dir>/index.ts` and `.vue` files directly in that `<dir>` is
// admitted; any other group there is refused.
//
// `imports-waiting.json` lists what waits for other work or is kept, which each entry's `waits` cites: a cycle group,
// exactly, or one boundary crossing (the importing file, and the file or package dependency-cruiser resolves its import
// to: `player/p.ts`, not `../player/p.js`). A crossing may also name, as `pending`, the open pull request (`#N`) that
// makes it, for a rule that lands while that pull request is open: the check takes the entry whether or not it finds
// the crossing, so the pull request lands as planned. No check sees a pull request land, change or close: whoever lands
// it removes `pending` from its rows whose crossing it still makes, which then wait like any other, and deletes the
// others, as whoever closes it unlanded deletes them all; a row the base lists without `pending` cannot gain it. The
// list only shrinks: the check fails on an entry it no longer finds (but a pending one) and on a row listed twice, and
// `--base REV` compares the list with the list of the commit REV names, without a cruise,
// refusing a crossing row whose pair (its file and import; its `waits` may change) REV's list lacks and a cycle row
// whose files are not all in one of REV's cycle rows, so a renamed or moved file's row is a new one. The one exception
// is a rule REV's check lacks: a new crossing row is allowed where every boundary that forbids its pair is new, its id
// (`B10`) absent from the keys of REV's `BOUNDARIES` (`boundaryIds`; where they cannot be read, no rule is new).
// `forbiddingRules` judges a pair by its rules' paths alone, and a pair no rule matches is refused. So a new rule
// comes with its waiting entries, and its list shrinks like the others' from then on. Rows compare by
// their fields: a crossing by its file and import, a cycle by its set of files. Only `--base` compares; its callers
// pass a commit: `tools/check-changed.mjs` and CI the merge base with their base. Cycles through an erased import
// set no load order: they are not refused, and a line on standard output counts the groups that form a cycle once
// erased imports count, advisory (when the check fails, the count of findings follows it on standard error). With
// `--groups` each group follows it, one line apiece: `check:imports: group, value|erased, N files: FILE, …`, its files
// sorted, a value group (listed, admitted or refused) before the erased ones, so that a change's groups can be
// measured before and after it by one command.
//
// Not seen by the cruises: a `<script src>` block; a `.js` file beside a same-name `.ts`, which resolves to the `.js`
// (TypeScript picks the `.ts`); a `.vue` file Vue's parser refuses, which yields no imports (vue-tsc refuses it in CI);
// a computed `import()`, `new Worker(new URL(…))` and `new URL(…, import.meta.url)`. B4 trusts TypeScript and Vite to
// resolve a relative `.js` specifier to the member it names: a tsconfig's rootDirs, moduleSuffixes or paths option, or
// a Vite plugin or alias, that redirects one is reviewed against the emitted and bundled graph. B4 reads the forms
// above written in a member's own text, and nothing a host or a runtime value provides to it: a call of `require`
// through a property, parentheses or another name is not read.
// Ambient compiler inputs, and loads through runtime APIs, `eval` or generated code, are outside every claim here. Not
// declared, so not checked: product code importing `tests/` or `tools/`; `src/runtime/` importing the compiler or the
// parser; `player/vue/` importing `playground/` (`player/vue/src/packageHost.ts` → `playground/package-catalog.ts`);
// ADR 0017's Standard Library and privileged adapter layers, which have no modules yet.
//
// Exit status: 0 when nothing is refused; 1 when a boundary is crossed, an unlisted value cycle outside the
// generated-component exception exists, an imported code file is not among Git's files, a listed entry is gone, B4
// refuses a file, an import or a waiting entry of the values layer, a row is listed twice or, with `--base`, a row the
// base's list does not allow; 2 when it cannot run, as when the arguments are of another form or `--base` names no
// commit, the waiting list, or with `--base` the base's, is missing, malformed or has an entry of another shape, Git
// cannot list the files (as outside a checkout), or a cruise fails or gives no JSON. It installs no signal handler:
// interrupted, it stops by the signal, and a cruise left running only reads files and ends by itself.

import { execFileSync, spawn } from "node:child_process";
import { lstatSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { join, posix } from "node:path";
import { fileURLToPath } from "node:url";

import { cruise } from "dependency-cruiser";
import extractTSConfig from "dependency-cruiser/config-utl/extract-ts-config";
import ts from "typescript";

import { throughFocusedRun } from "../test-runner/focused-run-route.mjs";

const CODE = /\.(?:ts|tsx|mts|cts|js|mjs|cjs|vue)$/u;

/** The packages each framework-independent area may import, each with why it may. */
export const PACKAGES = {
  "src/": {
    re2js: "regular expressions on RE2, as the built-ins rule requires (`src/regex-engine.ts`)",
  },
  "player/": {
    "@material/material-color-utilities":
      "the Playroom's theme palettes (`player/theme/material.ts`)",
    "@noble/ciphers": "the encryption of locked values (`player/encryption/age.ts`)",
    "@noble/curves": "the encryption's key agreement and time locks (`player/encryption/`)",
    "@noble/hashes": "the encryption's hashes (`player/encryption/`)",
    "colorjs.io": "theme colours (`player/theme/color.ts`)",
  },
};

/** The `player/` files that only Node loads, which may import Node's built-ins, with why. */
export const NODE_FILES = {
  pattern: "^player/engine-bridge/node-[^/]+\\.ts$",
  reason:
    "the engine host's Node transport (`node:worker_threads`), which the browser bundle does not load",
};

const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
/** A path pattern for the files of `packages`, wherever `node_modules` is. */
const packagesPattern = (packages) =>
  `(?:^|/)node_modules/(?:${Object.keys(packages).map(escape).join("|")})/`;
const FREE_PLAYER = "^player/(?!vue/)";

const CORE = "src/type-inference/core/";
/** B8's readers: the type checker's check publication. */
export const CORE_READERS = `^${CORE}(?:check-result/|messages/|(?:messages|slice-answers|written-union-reads|stop-diagnostics)\\.ts$)`;
/** What B8's readers may import of `src/type-inference/core/`, a module or a folder (`/`), each with its group (header). */
export const READER_MODULES = {
  "answers.ts": "A, B, C, E: the finished pass's answers (`Answers`)",
  "items.ts": "the facts' own types",
  "result.ts": "the facts' own types",
  "flow-graph/model.ts": "the facts' own types",
  "budget.ts": "D: work accounting",
  "charged-iteration.ts": "D: work accounting",
  "slice-syntax.ts": "G: the slice's syntax rules",
  "slice-syntax/": "G: the slice's syntax rules",
  "program-syntax.ts": "G: the slice's syntax rules",
  "slice-builtins.ts": "G: the slice's syntax rules",
  "method-categories.ts": "G: the slice's syntax rules",
  "admission/kinds.ts": "H: stateless rules",
  "narrowing/kind-bits.ts": "H: stateless rules",
  "contract/terms.ts": "H: stateless rules",
  "written.ts": "H: stateless rules",
  "explicit-stack.ts": "H: stateless rules",
  "projection-steps.ts": "H: stateless rules",
  "storage/plan-types.ts": "H: stateless rules",
  "invocations/gate.ts": "H: stateless rules",
  "identity-view.ts": "H: stateless rules",
};

const CHECKER = "src/type-inference/checker/";
/** B10's files of the new type checker: each imports only those before it. */
export const CHECKER_FILES = [
  "values",
  "circles",
  "fitting",
  "graph",
  "forms",
  "making",
  "operators",
  "literals",
  "expressions",
  "lines",
  "facts",
  "showing",
  "held",
  "takers",
  "times",
  "choices",
  "cases",
  "givers",
  "needs",
  "asking",
  "frames",
  "kinds",
  "tools",
  "endings",
  "moments",
  "exits",
  "starts",
  "record",
  "runs",
  "types",
  "tables",
  "here",
  "returns",
  "offers",
  "order",
  "choosing",
  "naming",
  "blocks",
  "stands",
  "coming-back",
  "deciding",
  "placing",
  "rounds",
  "steps",
  "calling",
  "walk",
  "pass",
  "turning",
  "tracing",
  "disputes",
  "settling",
  "solving",
  "findings",
  "judge",
  "blame",
  "messages",
  "plan-reading",
  "plan-check",
  "bodies",
  "index",
];
/** B10's files that look at the finished plan. */
const PLAN_LOOK = ["plan-reading", "plan-check"];
/** B10's files that read the script's syntax: what makes the graph, and what hands the plan and the compile the source's nodes. */
const CHECKER_READS_SCRIPT = ["graph", "making", "expressions", "lines", "bodies", "index"];
const checkerFiles = (names) => `^${CHECKER}(?:${names.map(escape).join("|")})\\.ts$`;

/** The boundaries as dependency-cruiser rules, each with the words its message quotes. */
const BOUNDARIES = {
  B1: {
    rule: "`src/` imports nothing under `player/` or `playground/`",
    source: '`docs/ARCHITECTURE.md` "Implemented deterministic vertical slice"',
    forbidden: [{ from: { path: "^src/" }, to: { path: "^(?:player|playground)/" } }],
  },
  B2: {
    rule: "`src/` imports only the packages `PACKAGES` admits for it",
    source: '`CURRENT-DESIGN.md` "System map", `docs/ARCHITECTURE.md` "Accepted boundaries"',
    forbidden: [
      {
        from: { path: "^src/" },
        to: { dependencyTypesNot: ["local"], pathNot: packagesPattern(PACKAGES["src/"]) },
      },
    ],
  },
  B3: {
    rule: "`player/` outside `player/vue/` imports nothing under `player/vue/`, and only the packages `PACKAGES` admits for it",
    source:
      '`docs/ARCHITECTURE.md` "Implemented deterministic vertical slice", `player/README.md` "Implementation seams"',
    forbidden: [
      { from: { path: FREE_PLAYER }, to: { path: "^player/vue/" } },
      {
        from: { path: FREE_PLAYER, pathNot: NODE_FILES.pattern },
        to: { dependencyTypesNot: ["local"], pathNot: packagesPattern(PACKAGES["player/"]) },
      },
      {
        from: { path: NODE_FILES.pattern },
        to: {
          dependencyTypesNot: ["local", "core"],
          pathNot: packagesPattern(PACKAGES["player/"]),
        },
      },
    ],
  },
  B5: {
    rule: "`player/` and `playground/` import nothing under `src/runtime/` (they use an entry module such as `src/playback.ts`)",
    source: '`docs/ARCHITECTURE.md` "Implemented source-layout seams"',
    forbidden: [{ from: { path: "^(?:player|playground)/" }, to: { path: "^src/runtime/" } }],
  },
  B6: {
    rule: "the parser (`src/parser.ts`, `src/parser/`) imports nothing from the constant evaluator (`src/static-evaluation.ts`)",
    source: '`src/parser/README.md` "Imports"',
    forbidden: [
      { from: { path: "^src/parser(?:\\.ts$|/)" }, to: { path: "^src/static-evaluation\\.ts$" } },
    ],
  },
  B7: {
    rule: "`src/runtime/values/` imports nothing under `src/runtime/debug/` or `src/runtime/host-data/`",
    source: '`docs/ARCHITECTURE.md` "Implemented source-layout seams"',
    forbidden: [
      { from: { path: "^src/runtime/values/" }, to: { path: "^src/runtime/(?:debug|host-data)/" } },
    ],
  },
  B8: {
    rule: "a reader of the type checker's analysis (`CORE_READERS`) imports from `src/type-inference/core/` only another reader and the modules `READER_MODULES` admits",
    source: '#7383 (135024, 135033), `src/type-inference/core/README.md` "Query owners"',
    forbidden: [
      {
        from: { path: CORE_READERS },
        to: {
          path: `^${CORE}`,
          pathNot: `${CORE_READERS}|^${CORE}(?:${Object.keys(READER_MODULES)
            .map((module) => (module.endsWith("/") ? `${escape(module)}.+` : escape(module)))
            .join("|")})$`,
        },
      },
    ],
  },
  B9: {
    rule: "the new type checker (`src/type-inference/checker/`) imports nothing of `src/type-inference/core/`, and no other file of `src/` imports it",
    source: "ADR 0033, #7927 (190117, 190201, 190243)",
    forbidden: [
      { from: { path: `^${CHECKER}` }, to: { path: `^${CORE}` } },
      { from: { path: "^src/", pathNot: `^${CHECKER}` }, to: { path: `^${CHECKER}` } },
    ],
  },
  B10: {
    rule: "a file of the new type checker imports only files before it in `CHECKER_FILES`, one of `PLAN_LOOK` only those of it, and only those of `CHECKER_READS_SCRIPT` read `src/ast.ts`",
    source: "ADR 0033, decision 11, #7927 (190117, 190201)",
    forbidden: [
      ...CHECKER_FILES.map((name, at) => {
        const all = CHECKER_FILES.slice(0, at);
        const before = PLAN_LOOK.includes(name)
          ? all.filter((each) => PLAN_LOOK.includes(each))
          : all;
        const to = { path: `^${CHECKER}` };
        return {
          from: { path: checkerFiles([name]) },
          to: before.length === 0 ? to : { ...to, pathNot: checkerFiles(before) },
        };
      }),
      {
        from: { path: `^${CHECKER}`, pathNot: checkerFiles(CHECKER_FILES) },
        to: { path: `^${CHECKER}` },
      },
      {
        from: { path: `^${CHECKER}`, pathNot: checkerFiles(CHECKER_READS_SCRIPT) },
        to: { path: "^src/ast\\.ts$" },
      },
    ],
  },
};

/** B4's shared modules outside `src/values/`, each a file of the values layer (header); sorted. */
export const SHARED_VALUES = [
  "src/angle.ts",
  "src/argument-rules.ts",
  "src/ast.ts",
  "src/conversions.ts",
  "src/deterministic-math.ts",
  "src/diagnostic-codes.ts",
  "src/diagnostics.ts",
  "src/dict-operations.ts",
  "src/duration.ts",
  "src/interaction-answers.ts",
  "src/language-facts.ts",
  "src/list-methods.ts",
  "src/public-keys.ts",
  "src/source.ts",
  "src/temporal.ts",
  "src/token.ts",
];
const B4 = {
  rule: "a file of the values layer imports only files of the layer",
  source: '`docs/ARCHITECTURE.md` "Implemented source-layout seams"',
};
/** The one specifier form B4 admits: relative, plain path segments, ending in `.js`. */
const LAYER_SPECIFIER = /^(?:\.\/|(?:\.\.\/)+)(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]+\.js$/u;
/** The one path form `SHARED_VALUES` may list: a `.ts` file of plain name directly in `src/`. */
const SHARED_PATH = /^src\/[A-Za-z0-9_-]+\.ts$/u;

/**
 * The values layer (header, B4), read from the working tree: `{ members, findings }`, the paths it declares members
 * (each `.ts` file `walk` admits and each listed shared path of the admitted form, whether or not it is a readable
 * regular file) and one finding per entry, path, pragma or import it refuses.
 */
export function valuesLayer() {
  const top = realpathSync(".");
  const findings = [];
  const refuse = (where, why) =>
    findings.push(`${where}: B4 (${B4.source}): ${B4.rule}, but ${why}`);
  // a regular file, or folder, whose real path is its path: no symlink on the way
  const real = (path, kind) =>
    lstatSync(path, { throwIfNoEntry: false })?.[kind]() === true &&
    realpathSync(path) === join(top, path);
  const members = new Set();
  const walk = (folder) => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const path = `${folder}/${entry.name}`;
      if (entry.isDirectory() && entry.name !== "node_modules") walk(path);
      else if (entry.isFile() && entry.name.endsWith(".ts") && !entry.name.endsWith(".d.ts"))
        members.add(path);
      else if (!(entry.isFile() && entry.name === "README.md"))
        refuse(path, "it is in `src/values/` and is not a `.ts` module or `README.md`");
    }
  };
  if (real("src/values", "isDirectory")) walk("src/values");
  else refuse("src/values", "it is not a folder whose real path is its path");
  for (const path of SHARED_VALUES)
    if (SHARED_PATH.test(path)) members.add(path);
    else refuse(path, "`SHARED_VALUES` lists it, and lists only a `.ts` file directly in `src/`");

  const sources = new Map();
  for (const member of [...members].sort()) {
    if (!real(member, "isFile")) {
      refuse(member, "it is not a regular file whose real path is its path");
      continue;
    }
    const text = readFileSync(member, "utf8");
    sources.set(
      member,
      ts.createSourceFile(member, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS),
    );
  }
  // the parser's own diagnostics, through the public program interface; nothing is resolved or emitted
  const options = { noLib: true, noResolve: true, types: [] };
  const host = ts.createCompilerHost(options);
  host.getSourceFile = (name) => sources.get(name);
  const program = ts.createProgram({ rootNames: [...sources.keys()], options, host });
  // the binder's scopes only (no lib, nothing resolved): a `require` the layer defines has a declaration outside an
  // ambient context
  const checker = program.getTypeChecker();
  const defined = (identifier) =>
    checker
      .getSymbolAtLocation(identifier)
      ?.declarations?.some((declaration) => (declaration.flags & ts.NodeFlags.Ambient) === 0) ===
    true;

  for (const [member, source] of sources) {
    const [diagnostic] = program.getSyntacticDiagnostics(source);
    if (diagnostic !== undefined) {
      refuse(
        member,
        `TypeScript cannot parse it: ${ts.flattenDiagnosticMessageText(diagnostic.messageText, " ")}`,
      );
      continue;
    }
    const at = (position) => {
      const { line, character } = source.getLineAndCharacterOfPosition(position);
      return `${member}:${line + 1}:${character + 1}`;
    };
    const admit = (node, specifier) => {
      const where = at(node.getStart(source));
      if (!LAYER_SPECIFIER.test(specifier))
        return refuse(
          where,
          `it imports '${specifier}', which is not an admitted relative \`.js\` specifier of plain path segments`,
        );
      const target = posix.normalize(posix.join(posix.dirname(member), specifier));
      const module = target.replace(/\.js$/u, ".ts");
      if (!members.has(module))
        return refuse(
          where,
          `it imports '${specifier}' (${module}), which is not a file of the layer`,
        );
      if (lstatSync(target, { throwIfNoEntry: false }) !== undefined)
        refuse(where, `it imports '${specifier}', and the entry ${target} exists beside ${module}`);
    };
    const referenced = [];
    for (const [kind, references] of [
      ["path", source.referencedFiles],
      ["types", source.typeReferenceDirectives],
      ["lib", source.libReferenceDirectives],
    ])
      for (const reference of references) {
        referenced.push(reference.pos);
        refuse(
          at(reference.pos),
          `it has a triple-slash reference (\`${kind}\`) to '${reference.fileName}'`,
        );
      }
    // a member carries no compiler pragma: each one the parser's own table records is refused at its tag (the table
    // is not in TypeScript's declared API; without it, the member is refused), but for one a reference refusal above
    // already covers
    if (!(source.pragmas instanceof Map))
      refuse(member, "TypeScript's parser gives no pragma table to read");
    else {
      const searched = new Map();
      for (const [name, value] of source.pragmas)
        for (const { range } of [value].flat()) {
          if (referenced.some((pos) => pos >= range.pos && pos < range.end)) continue;
          // the tag's own place in its comment: the next `@name` or `<name` after the last one found there
          const key = `${range.pos}:${name}`;
          const from = searched.get(key) ?? range.pos;
          const tag = new RegExp(`[@<]${name.replace(/[^a-z0-9-]/giu, "")}(?![a-z0-9-])`, "giu");
          tag.lastIndex = from;
          const found = tag.exec(source.text.slice(0, range.end));
          searched.set(key, found === null ? from : found.index + 1);
          refuse(
            at(found === null ? range.pos : found.index),
            `it carries the compiler pragma '${name}'`,
          );
        }
    }
    // the forms the header lists are read wherever they stand
    const visit = (node) => {
      if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
        if (node.attributes !== undefined)
          refuse(
            at(node.getStart(source)),
            `${ts.isImportDeclaration(node) ? "an import" : "a re-export"} has attributes`,
          );
        else if (node.moduleSpecifier !== undefined) admit(node, node.moduleSpecifier.text);
      } else if (ts.isImportEqualsDeclaration(node)) {
        refuse(at(node.getStart(source)), "it has an `import =` declaration");
      } else if (ts.isImportTypeNode(node)) {
        if (node.attributes !== undefined)
          refuse(at(node.getStart(source)), "an `import()` type has attributes");
        else if (ts.isLiteralTypeNode(node.argument) && ts.isStringLiteral(node.argument.literal))
          admit(node, node.argument.literal.text);
        else refuse(at(node.getStart(source)), "an `import()` type names no plain string");
      } else if (
        ts.isCallExpression(node) &&
        node.expression.kind === ts.SyntaxKind.ImportKeyword
      ) {
        const [argument] = node.arguments;
        if (
          node.arguments.length === 1 &&
          (ts.isStringLiteral(argument) || ts.isNoSubstitutionTemplateLiteral(argument))
        )
          admit(node, argument.text);
        else
          refuse(
            at(node.getStart(source)),
            "an `import()` call requires exactly one string literal or no-substitution template literal argument",
          );
      } else if (ts.isMetaProperty(node) && node.keywordToken === ts.SyntaxKind.ImportKeyword) {
        refuse(at(node.getStart(source)), `it reads \`import.${node.name.text}\``);
      } else if (
        ts.isCallExpression(node) &&
        ts.isIdentifier(node.expression) &&
        node.expression.text === "require" &&
        !defined(node.expression)
      ) {
        refuse(at(node.getStart(source)), "it calls a `require` the layer does not define");
      } else if (ts.isModuleDeclaration(node) && ts.isStringLiteral(node.name)) {
        refuse(
          at(node.getStart(source)),
          `it has a string-named module declaration, '${node.name.text}'`,
        );
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return { members, findings };
}

/** The two projects: which files each owns, and the tsconfig its cruise reads. */
const PROJECTS = {
  root: { owns: (file) => !file.startsWith("player/vue/"), tsconfig: "tsconfig.json" },
  vue: { owns: (file) => file.startsWith("player/vue/"), tsconfig: "player/vue/tsconfig.json" },
};

/** Why the check cannot run: exit 2. */
export class CannotRun extends Error {}

/** Git's list of the code files this check reads, relative to the top folder. */
function codeFiles() {
  let listed;
  try {
    listed = execFileSync(
      "git",
      ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--deduplicate"],
      { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] },
    );
  } catch (error) {
    throw new CannotRun(
      `check:imports: Git cannot list the files: ${String(error.stderr ?? error.message).trim()}`,
      { cause: error },
    );
  }
  const files = listed
    .split("\0")
    .filter((file) => CODE.test(file) && !file.startsWith("tests/fixtures/"))
    // a working-tree deletion, a symlink and a submodule are no file to read
    .filter((file) => lstatSync(file, { throwIfNoEntry: false })?.isFile() === true);
  // dependency-cruiser reads a name with one of these as a glob pattern
  const glob = files.find((file) => /[*?[\]{}()!]/u.test(file));
  if (glob !== undefined)
    throw new CannotRun(
      `check:imports: '${glob}' has a glob character in its name, which dependency-cruiser would read as a pattern: rename it`,
    );
  return files;
}

/** One project's cruise, in this process: dependency-cruiser's JSON result, on standard output. */
async function cruiseProject(name) {
  const project = PROJECTS[name];
  const result = await cruise(
    codeFiles().filter(project.owns),
    {
      validate: true,
      ruleSet: {
        forbidden: Object.entries(BOUNDARIES).flatMap(([boundary, { forbidden }]) =>
          forbidden.map((rule, index) => ({
            name: `${boundary}.${index}`,
            severity: "error",
            ...rule,
          })),
        ),
      },
      outputType: "json",
      tsPreCompilationDeps: "specify",
      tsConfig: { fileName: project.tsconfig },
      moduleSystems: ["es6", "cjs"],
      doNotFollow: { path: "(?:^|/)node_modules/" },
      exclude: { path: "^tests/fixtures/" },
      enhancedResolveOptions: {
        exportsFields: ["exports"],
        conditionNames: ["import", "require", "node", "default", "types"],
        extensions: [".ts", ".tsx", ".mts", ".cts", ".js", ".mjs", ".cjs", ".vue", ".json"],
      },
    },
    {},
    { tsConfig: extractTSConfig(project.tsconfig) },
  );
  process.stdout.write(result.output);
}

/** The two cruises, each in its own process at once, by project. */
async function childResults() {
  const jobs = Object.keys(PROJECTS).map((name) => ({
    name,
    what: `the ${name} project's cruise`,
    args: ["--cruise", name],
  }));
  const children = jobs.map(({ name, what, args }) => {
    const child = spawn(process.execPath, [fileURLToPath(import.meta.url), ...args], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    const chunks = [];
    let stderr = "";
    child.stdout.on("data", (chunk) => chunks.push(chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    const done = new Promise((resolve) =>
      child.on("close", (status, signal) => resolve({ status, signal })),
    );
    return { name, what, done, chunks, stderr: () => stderr };
  });
  const results = {};
  for (const { name, what, done, chunks, stderr } of children) {
    const { status, signal } = await done;
    if (status !== 0)
      throw new CannotRun(
        `check:imports: ${what} failed (${signal ?? `exit ${status}`}):\n${stderr()}`,
      );
    try {
      results[name] = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch (error) {
      throw new CannotRun(`check:imports: ${what} printed no JSON result: ${error.message}`, {
        cause: error,
      });
    }
  }
  return results;
}

const WAITING = "tools/repository-checks/imports-waiting.json";
const CHECK = "tools/repository-checks/imports.mjs";

/** The working tree's waiting list, which must be a regular file: a symlink's commit holds no list for the next base. */
function readWaitingList() {
  if (lstatSync(WAITING, { throwIfNoEntry: false })?.isFile() === false)
    throw new Error("it is not a regular file (a symlink, or a folder)");
  return readFileSync(WAITING, "utf8");
}

/**
 * The waiting list, as `read` gives its text and `where` names it: each entry a cycle (`cycle`, `waits`) or a crossing
 * (`file`, `imports`, `waits`, and `pending` where an open pull request makes it), or exit 2.
 */
export function waitingList(read = readWaitingList, where = WAITING) {
  let entries;
  try {
    entries = JSON.parse(read());
  } catch (error) {
    throw new CannotRun(`check:imports: cannot read ${where}: ${error.message}`, { cause: error });
  }
  const text = (value) => typeof value === "string" && value !== "";
  const shapeOf = (entry) =>
    typeof entry === "object" && entry !== null ? Object.keys(entry).sort().join(", ") : "";
  const valid = (entry) =>
    (shapeOf(entry) === "cycle, waits" &&
      Array.isArray(entry.cycle) &&
      entry.cycle.length > 1 &&
      entry.cycle.every(text) &&
      text(entry.waits)) ||
    (shapeOf(entry) === "file, imports, waits" &&
      text(entry.file) &&
      text(entry.imports) &&
      text(entry.waits)) ||
    (shapeOf(entry) === "file, imports, pending, waits" &&
      text(entry.file) &&
      text(entry.imports) &&
      text(entry.pending) &&
      /^#[1-9][0-9]*$/u.test(entry.pending) &&
      text(entry.waits));
  const invalid = Array.isArray(entries) ? entries.findIndex((entry) => !valid(entry)) : -1;
  if (!Array.isArray(entries) || invalid !== -1)
    throw new CannotRun(
      `check:imports: ${where}${Array.isArray(entries) ? `, entry ${invalid + 1},` : ""} is not a list of cycles ({ "cycle": [files], "waits" }) and crossings ({ "file", "imports", "waits" }, and "pending": "#N" where an open pull request makes it), each \`waits\` naming the work it waits for, or the reason it is kept`,
    );
  return entries;
}

/**
 * The list at the commit `rev` names and its check's boundary ids (`list`, `rules`), or exit 2: `rev`, as written, must
 * name an object that peels to a commit (a gitlink's entry names its commit; an empty argument, an option, a tree or an
 * index entry naming no commit is refused), and the list there must be a regular file, present and well formed. With no
 * check there whose boundaries this file reads, `rules` is this check's own: no rule is new.
 */
export function baseCheck(rev) {
  const git = (...args) =>
    execFileSync("git", args, {
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
    });
  let commit;
  try {
    const object = git("rev-parse", "--verify", "--quiet", "--end-of-options", rev).trim();
    commit = git("rev-parse", "--verify", "--quiet", `${object}^{commit}`).trim();
  } catch (error) {
    throw new CannotRun(`check:imports: --base '${rev}' names no commit`, { cause: error });
  }
  const read = () => {
    // `git ls-tree` gives the entry's mode: 100644 or 100755 for a regular file, 120000 for a symlink
    const mode = git("ls-tree", "-z", commit, "--", WAITING).split(" ")[0];
    if (mode !== "" && mode !== "100644" && mode !== "100755")
      throw new Error(`it is not a regular file there (mode ${mode})`);
    return git("show", `${commit}:${WAITING}`);
  };
  const list = waitingList(read, `${rev}:${WAITING}`);
  let rules = null;
  try {
    rules = boundaryIds(git("show", `${commit}:${CHECK}`));
  } catch {
    // (no check at that commit: none of its rules is new)
  }
  return { list, rules: rules ?? new Set(Object.keys(BOUNDARIES)) };
}

/**
 * The boundary ids a version of this file declares, such as `B7`: the keys of its top-level `BOUNDARIES` object, as
 * TypeScript parses them, or null where the text does not parse whole (TypeScript recovers a part, which is no
 * declaration), there is no such object, or a key is not a plain name or a string.
 */
function boundaryIds(text) {
  const file = ts.createSourceFile(CHECK, text, ts.ScriptTarget.Latest, false, ts.ScriptKind.JS);
  // (`parseDiagnostics` is outside TypeScript's public interface, which gives the parse errors only through a program)
  if (file.parseDiagnostics?.length !== 0) return null;
  const declaration = file.statements
    .filter(ts.isVariableStatement)
    .flatMap((statement) => statement.declarationList.declarations)
    .find((each) => ts.isIdentifier(each.name) && each.name.text === "BOUNDARIES");
  const value = declaration?.initializer;
  if (value === undefined || !ts.isObjectLiteralExpression(value)) return null;
  const ids = new Set();
  for (const property of value.properties) {
    const { name } = property;
    if (!ts.isPropertyAssignment(property) || !(ts.isIdentifier(name) || ts.isStringLiteral(name)))
      return null;
    ids.add(name.text);
  }
  return ids.size === 0 ? null : ids;
}

/**
 * The boundaries whose rules forbid a crossing row's pair, judged by their paths alone: the row's file matches a rule's
 * `from.path` and not its `from.pathNot`, and its import the rule's `to.path` and not its `to.pathNot`. A rule of
 * packages (`dependencyTypesNot` holds `local`) forbids only an import that is no repository code file.
 */
function forbiddingRules({ file, imports }) {
  const matches = (pattern, text) => pattern === undefined || new RegExp(pattern).test(text);
  const misses = (pattern, text) => pattern === undefined || !new RegExp(pattern).test(text);
  const local = CODE.test(imports) && !imports.includes("node_modules/");
  return Object.entries(BOUNDARIES)
    .filter(([, { forbidden }]) =>
      forbidden.some(
        ({ from, to }) =>
          matches(from.path, file) &&
          misses(from.pathNot, file) &&
          matches(to.path, imports) &&
          misses(to.pathNot, imports) &&
          !(local && to.dependencyTypesNot?.includes("local")),
      ),
    )
    .map(([id]) => id);
}

/**
 * The waiting list's own findings (header): a row listed twice, and, given `base` (the base's parsed list), a row it
 * does not allow. A crossing row is its pair, whatever its `waits`, allowed when `base` lists it or when every boundary
 * that forbids it is absent from `baseRules` (the base check's boundary ids), but a pair `base` lists as found does not
 * become pending; a cycle row is its set of files, allowed when they are all in one cycle row of `base`.
 */
export function listFindings(waiting, base, baseRules = new Set(Object.keys(BOUNDARIES))) {
  const findings = [];
  const rows = new Map();
  for (const entry of waiting) {
    const key = rowKey(entry);
    if (rows.has(key))
      findings.push(`imports-waiting.json lists the ${rowText(entry)} twice: remove one`);
    else rows.set(key, entry);
  }
  if (base === undefined) return findings;
  const baseCrossings = new Set(base.filter((entry) => entry.cycle === undefined).map(rowKey));
  const basePending = new Set(base.filter((entry) => entry.pending !== undefined).map(rowKey));
  const baseCycles = base.filter((entry) => entry.cycle !== undefined).map((e) => new Set(e.cycle));
  for (const [key, entry] of rows) {
    if (entry.pending !== undefined && baseCrossings.has(key) && !basePending.has(key)) {
      findings.push(
        `imports-waiting.json lists the ${rowText(entry)} as pending, which the base's list holds as found: a row does not become pending, so remove \`pending\``,
      );
      continue;
    }
    const forbidding = entry.cycle === undefined ? forbiddingRules(entry) : [];
    const allowed =
      entry.cycle === undefined
        ? baseCrossings.has(key) ||
          (forbidding.length > 0 && forbidding.every((id) => !baseRules.has(id)))
        : baseCycles.some((cycle) => entry.cycle.every((file) => cycle.has(file)));
    if (!allowed)
      findings.push(
        `imports-waiting.json lists the ${rowText(entry)}, which the base's list does not allow: the list only shrinks, so ${entry.cycle === undefined ? "remove the crossing and its row" : "break the cycle and remove the row, or reduce it to files that one cycle row of the base lists and record that group"}`,
      );
  }
  return findings;
}

/** A crossing's pair or a cycle's set of files, as one key: rows compare by their fields, never by their text. */
function crossingKey(file, imports) {
  return JSON.stringify([file, imports]);
}
function cycleKey(files) {
  return JSON.stringify([...new Set(files)].sort());
}
function rowKey(entry) {
  return entry.cycle === undefined
    ? `crossing ${crossingKey(entry.file, entry.imports)}`
    : `cycle ${cycleKey(entry.cycle)}`;
}
/** A row as a finding names it. */
function rowText(entry) {
  return entry.cycle === undefined
    ? `crossing ${JSON.stringify(entry.file)} importing ${JSON.stringify(entry.imports)}`
    : `cycle ${cycleKey(entry.cycle)}`;
}

/** The strongly connected groups of more than one file in `edges` (a map from a file to the files it imports). */
export function cycleGroups(edges) {
  let next = 0;
  const index = new Map();
  const low = new Map();
  const stack = [];
  const onStack = new Set();
  const groups = [];
  const visit = (file) => {
    index.set(file, next);
    low.set(file, next);
    next += 1;
    stack.push(file);
    onStack.add(file);
    for (const target of edges.get(file) ?? []) {
      if (!index.has(target)) {
        visit(target);
        low.set(file, Math.min(low.get(file), low.get(target)));
      } else if (onStack.has(target)) low.set(file, Math.min(low.get(file), index.get(target)));
    }
    if (low.get(file) === index.get(file)) {
      const group = [];
      let member;
      do {
        member = stack.pop();
        onStack.delete(member);
        group.push(member);
      } while (member !== file);
      if (group.length > 1) groups.push(group.sort());
    }
  };
  for (const file of edges.keys()) if (!index.has(file)) visit(file);
  return groups;
}

/** Whether a value-cycle `group` is shadcn-vue's generated shape (header): one `<dir>/index.ts` and `.vue` files there. */
export function isGeneratedComponentGroup(group) {
  const shape = /^player\/vue\/src\/components\/ui\/([^/]+)\/([^/]+)$/u;
  const parts = group.map((file) => shape.exec(file));
  if (parts.some((part) => part === null)) return false;
  const dirs = new Set(parts.map((part) => part[1]));
  const indexes = parts.filter((part) => part[2] === "index.ts").length;
  return (
    dirs.size === 1 &&
    indexes === 1 &&
    parts.every((part) => /^(?:index\.ts|[^/]+\.vue)$/u.test(part[2]))
  );
}

/**
 * The findings of the two cruises' results against `waiting` (the parsed `imports-waiting.json`): `{ findings,
 * advisory, groups }`, each finding one line, the advisory line on the cycles through erased imports, and every group
 * as `{ kind: "value" | "erased", files }`.
 */
export function judge(results, waiting) {
  const findings = [];
  const valueEdges = new Map();
  const allEdges = new Map();
  const crossings = new Map();
  const readBy = Object.fromEntries(
    Object.entries(results).map(([name, result]) => [
      name,
      new Set(result.modules.map((module) => module.source)),
    ]),
  );
  const unread = new Map();
  for (const [name, result] of Object.entries(results)) {
    const { owns } = PROJECTS[name];
    for (const module of result.modules) {
      if (!owns(module.source) || module.source.includes("node_modules/")) continue;
      const local = module.dependencies.filter(
        (dependency) => !dependency.couldNotResolve && dependency.dependencyTypes.includes("local"),
      );
      for (const { resolved } of local) {
        const [owner] = Object.entries(PROJECTS).find(([, project]) => project.owns(resolved));
        if (CODE.test(resolved) && !readBy[owner].has(resolved) && !unread.has(resolved))
          unread.set(resolved, module.source);
      }
      allEdges.set(
        module.source,
        local.map((dependency) => dependency.resolved),
      );
      valueEdges.set(
        module.source,
        local
          .filter((dependency) => !dependency.preCompilationOnly)
          .map((dependency) => dependency.resolved),
      );
    }
    for (const violation of result.summary.violations ?? []) {
      if (!owns(violation.from) || violation.cycle !== undefined) continue;
      const boundary = violation.rule.name.split(".")[0];
      // (an import two boundaries forbid is one crossing of both)
      const key = crossingKey(violation.from, violation.to);
      const crossing = crossings.get(key) ?? {
        boundaries: new Set(),
        file: violation.from,
        imports: violation.to,
      };
      crossing.boundaries.add(boundary);
      crossings.set(key, crossing);
    }
  }
  for (const [file, importer] of [...unread].sort())
    findings.push(
      `${file}: ${importer} imports it, but it is not among Git's files (ignored, or outside the list), so its own project's cruise does not read it: track it, or stop importing it`,
    );

  const listedCrossings = new Set(
    waiting
      .filter((entry) => entry.file !== undefined && entry.pending === undefined)
      .map((entry) => crossingKey(entry.file, entry.imports)),
  );
  const pendingCrossings = new Set(
    waiting
      .filter((entry) => entry.pending !== undefined)
      .map((entry) => crossingKey(entry.file, entry.imports)),
  );
  for (const [key, { boundaries, file, imports }] of [...crossings].sort()) {
    if (listedCrossings.delete(key) || pendingCrossings.has(key)) continue;
    for (const boundary of [...boundaries].sort()) {
      const { rule, source } = BOUNDARIES[boundary];
      findings.push(`${file}: ${boundary} (${source}): ${rule}, but this imports '${imports}'`);
    }
  }
  for (const key of listedCrossings) {
    const [file, imports] = JSON.parse(key);
    findings.push(
      `imports-waiting.json lists ${file} importing '${imports}', which no longer crosses a boundary: remove the entry (the list only shrinks)`,
    );
  }

  const valueGroups = cycleGroups(valueEdges).sort((one, other) => (one[0] < other[0] ? -1 : 1));
  const listedCycles = new Set(
    waiting.filter((entry) => entry.cycle !== undefined).map((entry) => cycleKey(entry.cycle)),
  );
  for (const group of valueGroups) {
    if (listedCycles.delete(cycleKey(group)) || isGeneratedComponentGroup(group)) continue;
    findings.push(
      `${group[0]}: ${group.length} files reach each other through imports the compiler keeps (\`IMPLEMENTATION-AND-REVIEW.md\` "Code structure": dependencies run one way, without cycles): ${group.join(", ")}: break the cycle, or, when its files are all in one cycle row of the base's imports-waiting.json, record this group in that row's place (a row the base does not allow is refused)`,
    );
  }
  for (const key of listedCycles)
    findings.push(
      `imports-waiting.json lists the cycle ${JSON.parse(key).join(", ")}, which no longer exists as listed: remove or correct the entry (the list only shrinks)`,
    );

  const valueKeys = new Set(valueGroups.map(cycleKey));
  const erased = cycleGroups(allEdges).filter((group) => !valueKeys.has(cycleKey(group)));
  const largest = erased.reduce(
    (best, group) => (group.length > (best?.length ?? 0) ? group : best),
    null,
  );
  const advisory =
    largest === null
      ? "check:imports: no group of files forms a cycle once imports the compiler erases count (advisory)"
      : `check:imports: ${erased.length} groups of files form a cycle once imports the compiler erases count (advisory, not refused); the largest, ${largest.length} files, holds ${largest[0]}`;
  const groups = [
    ...valueGroups.map((files) => ({ kind: "value", files })),
    ...[...erased]
      .sort((one, other) => (one[0] < other[0] ? -1 : 1))
      .map((files) => ({ kind: "erased", files })),
  ];
  return { findings, advisory, groups };
}

/**
 * The argument list as one of the forms the check accepts: none, `--groups`, `--base REV`, or the internal `--cruise
 * root|vue`; null for any other list.
 */
export function argumentsForm(args) {
  if (args.length === 0) return { form: "check" };
  if (args.length === 1 && args[0] === "--groups") return { form: "check", groups: true };
  if (args.length === 2 && args[0] === "--base") return { form: "base", rev: args[1] };
  if (args.length === 2 && args[0] === "--cruise" && Object.hasOwn(PROJECTS, args[1]))
    return { form: "cruise", project: args[1] };
  return null;
}

async function main() {
  const given = argumentsForm(process.argv.slice(2));
  if (given === null) {
    console.error("check:imports: usage: imports.mjs [--groups], or imports.mjs --base REV");
    process.exitCode = 2;
    return;
  }
  if (given.form === "cruise") return cruiseProject(given.project);
  // (45 s of CPU and 1.1 GB: on the LXC, the queue)
  if (given.form === "check" && (await throughFocusedRun(import.meta.filename))) return;
  try {
    let findings;
    if (given.form === "base") {
      const { rev } = given;
      const base = baseCheck(rev);
      findings = listFindings(waitingList(), base.list, base.rules);
      for (const finding of findings) console.error(finding);
      if (findings.length === 0)
        console.log(`check:imports: ${rev}'s waiting list allows every row of the waiting list`);
    } else {
      // B4's whole pass runs and prints before the cruises, so a cruise that fails cannot hide its lines
      const layer = valuesLayer();
      for (const finding of layer.findings) console.error(finding);
      const waiting = waitingList();
      // the list holds no entry of a file of the values layer: such an entry is refused, and counts as unlisted
      const ofLayer = (entry) => entry.file !== undefined && layer.members.has(entry.file);
      const entries = waiting
        .filter(ofLayer)
        .map(
          (entry) =>
            `imports-waiting.json lists ${entry.file} importing '${entry.imports}', but ${entry.file} is a file of the values layer, whose imports the list cannot hold (B4): remove the entry`,
        );
      for (const finding of entries) console.error(finding);
      codeFiles();
      const judged = judge(
        await childResults(),
        waiting.filter((entry) => !ofLayer(entry)),
      );
      const later = [...judged.findings, ...listFindings(waiting)];
      for (const finding of later) console.error(finding);
      console.log(judged.advisory);
      if (given.groups)
        for (const { kind, files } of judged.groups)
          console.log(`check:imports: group, ${kind}, ${files.length} files: ${files.join(", ")}`);
      findings = [...layer.findings, ...entries, ...later];
    }
    if (findings.length > 0) {
      console.error(`check:imports: ${findings.length} findings`);
      process.exitCode = 1;
    }
  } catch (error) {
    if (!(error instanceof CannotRun)) throw error;
    console.error(error.message);
    process.exitCode = 2;
  }
}

if (import.meta.main) await main();
