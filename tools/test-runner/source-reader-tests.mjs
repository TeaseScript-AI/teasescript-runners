// The compiled tests `check-changed` also runs when a change touches a file they read (docs/agents/BUILDER.md, "What
// reads the source"): each holds a table of what files it reads or walks contain, so a change to one can fail it
// though the change touches neither the test nor its table. Each is listed with the paths it reads (a folder ends in
// `/`), its own file aside, as read by every change, where a walk or a table decides at run time what it reads, or as
// a function of the checkout's folder that gives the paths; a new one goes here, or its reading module in
// `UNSELECTED_READERS` (#5250: `test-uses.test.mjs` finds each). A documentation path selects only a test
// whose `documents` it is under (#4432). A listed file that does not exist fails the selection. `COMPARING_TESTS` are
// selected the same way: they read no source, but hold one part of the compiler against another it does not import, or
// a table of their own against members listed at run time, where no type holds it to them (#9485).
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";

/**
 * A relative module a static `import` or `export … from` names in a quoted string, `import type` and `export type` left
 * out; a comment between `from` and the string hides it.
 */
const VALUE_IMPORT =
  /(?:^|[\s;])(?:import|export)\s(?!type\s)(?:[^;"']*?\sfrom\s)?["'](\.{1,2}\/[^"']+)["']/gu;

/**
 * The `.ts` files under `root` that `entries` reach through the relative modules their code imports, themselves
 * included (an entry missing there reaches none). A type-only import is left out, as compiling erases it; a module
 * named only by `import()` is not seen.
 */
function valueImports(root, entries) {
  const reached = new Set();
  const stack = entries.filter((entry) => existsSync(join(root, entry)));
  while (stack.length > 0) {
    const file = stack.pop();
    if (reached.has(file)) continue;
    reached.add(file);
    for (const [, module] of readFileSync(join(root, file), "utf8").matchAll(VALUE_IMPORT)) {
      const target = posix.join(posix.dirname(file), module).replace(/\.js$/u, ".ts");
      if (existsSync(join(root, target))) stack.push(target);
    }
  }
  return [...reached];
}

/** The files under `src/` that `table`'s quoted strings name, as a table of cited checks names them; none without it. */
const cited = (root, table) =>
  existsSync(join(root, table))
    ? [...readFileSync(join(root, table), "utf8").matchAll(/"(src\/[^"]+\.ts)"/gu)]
        .map(([, file]) => file)
        .filter((file) => existsSync(join(root, file)))
    : [];

/** The version check's test files, each a part of its set (`generator-version-parts.ts`). */
const VERSION_TESTS = ["", "-2", "-3"].map(
  (part) => `compiler-javascript/generator-version${part}.test.ts`,
);

/**
 * What the accepted record's resolved names (its README, after "Resolved names:") are read in: each listed `.ts` path,
 * and `src/` while it lists a class member, whose class may move.
 */
const recordResolvedPaths = (root) => {
  const readme = join(root, "docs/specifications/type-inference-accepted-record/README.md");
  const text = existsSync(readme) ? readFileSync(readme, "utf8") : "";
  const start = text.indexOf("Resolved names:");
  if (start < 0) return [];
  const rest = text.slice(start);
  const end = rest.search(/\n(?:- |\n)/u);
  const names = [...rest.slice(0, end < 0 ? rest.length : end).matchAll(/`([^`]+)`/gu)].map(
    ([, name]) => name,
  );
  return [
    ...names.filter((name) => name.endsWith(".ts")),
    ...(names.some((name) => /^[A-Z][A-Za-z]+\.#?[a-z][A-Za-z]+$/u.test(name)) ? ["src/"] : []),
  ];
};

/**
 * What a TypeScript program over the project's configuration reads besides the files it checks, the types it follows
 * into other modules aside: the configuration and the compiler's version.
 */
const PROGRAM_CONFIGURATION = ["tsconfig.json", "package.json", "pnpm-lock.yaml"];

/**
 * Each test file under `tests/`: what it reads, and the paths it reads, `every` (every change but documentation), or a
 * function of the checkout's folder that gives the paths.
 */
export const SOURCE_READER_TESTS = {
  "plan/handle-operations.test.ts": {
    what: "per file of src/runtime/, the uses of the names a block becomes due through",
    reads: ["src/runtime/"],
  },
  "player/player-main-realm.test.ts": {
    what: "the modules the Playroom's main realm loads, walked through their imports from its entry",
    reads: "every",
  },
  "type-core/candidate/type-core-pass-rows.test.ts": {
    what: "the runtime function each operand of the operand table cites, read in its source",
    reads: "every",
  },
  "type-core/candidate/type-core-accepted-record-names.test.ts": {
    what: "the class members and `.ts` paths the accepted record names, each resolved name read where it resolves",
    reads: recordResolvedPaths,
    documents: ["docs/specifications/type-inference-accepted-record/"],
  },
  "type-core/candidate/type-core-candidate-unions.test.ts": {
    what: "the read positions and fixed-result operators the screen admits for a written union",
    reads: ["src/type-inference/core/slice-syntax/union-reads.ts"],
  },
  "type-core/candidate/type-core-rewording.test.ts": {
    what: "each module the compiler loads, whose messages it rewords as they load, and the texts the types of src/ name",
    // (all of `src/`, but of `src/runtime/` the modules the compiler loads alone)
    reads: (root) => [
      ...(existsSync(join(root, "src"))
        ? readdirSync(join(root, "src"), { withFileTypes: true })
        : []
      )
        .filter(({ name }) => name !== "runtime")
        .map((each) => `src/${each.name}${each.isDirectory() ? "/" : ""}`),
      ...valueImports(root, ["src/compiler.ts"]).filter((path) => path.startsWith("src/runtime/")),
    ],
  },
  "semantic/diagnostic-codes.test.ts": {
    what: "every code the sources name, and each code's section in the documents that explain it",
    reads: ["src/"],
    documents: ["docs/"],
  },
  ...Object.fromEntries(
    VERSION_TESTS.map((file) => [
      file,
      {
        what: "what the compilation and the generator give for its part of the version check's set, in its record",
        reads: (root) => [
          ...valueImports(
            root,
            VERSION_TESTS.map((test) => `tests/${test}`),
          ),
          "tests/fixtures/generator-version/",
          "package.json",
          "pnpm-lock.yaml",
        ],
      },
    ]),
  ),
  "runtime/chain/trace-inventory.test.ts": {
    what: "the functions and methods its rows name in the src/runtime/ files src/runtime/chain/session.ts reaches, by a TypeScript program over every module that file imports, tsconfig.json, package.json and the TypeScript pnpm-lock.yaml pins",
    reads: ["src/", "tsconfig.json", "package.json", "pnpm-lock.yaml"],
  },
  "bridge/player-engine-bridge-protocol.test.ts": {
    what: "each `import()` written under player/engine-bridge/, which is a loader a `loadWorkerPart` call is given but two it exempts",
    reads: ["player/engine-bridge/"],
  },
  "player/player-persistence-operations-source.test.ts": {
    what: "the syntax tree of each module of the Playroom's session host under player/vue/src/session/, every use in it classified by its tables of the persistence operations",
    // (all of its host root, player/vue/src, which it names and joins `session` to; and the ownership module its handles
    // come from, which its comment names)
    reads: ["player/vue/src/", "player/persistence/persistence-ownership.ts"],
  },
  "bridge/player-bridge-delivery-census.test.ts": {
    what: "each module under player/engine-bridge/, the state it holds read in its source",
    reads: ["player/engine-bridge/"],
  },
  "bridge/player-bridge-generated-variables.test.ts": {
    what: "every .ts and .vue file under player/, which only the bridge may send a debug view from, and its rows",
    reads: ["player/", "tests/bridge/expected/player-bridge-generated-variables.json"],
  },
  "bridge/player-bridge-session.test.ts": {
    what: "the bridge's and the development scenario build's source",
    reads: [
      "player/runtime/player-bridge.ts",
      "player/engine-bridge/development-scenario-build.ts",
    ],
  },
  "bridge/player-bridge-transfer.test.ts": {
    what: "the session transfer reader's source",
    reads: ["player/persistence/session-transfer-read.ts"],
  },
  "compiler-javascript/entries.test.ts": {
    what: "each module of the generator, the library texts and emitter calls it holds",
    reads: ["src/compiler/javascript/"],
  },
  "player/player-clock-observations.test.ts": {
    what: "the scene clock's source, its observations, and the timer display's script it runs",
    reads: [
      "player/vue/src/interaction/TimerDisplay.vue",
      "player/vue/src/session/useRuntimeSceneClock.ts",
    ],
  },
  "player/player-clock-work.test.ts": {
    what: "the scene clock's source, its work and section states",
    reads: ["player/vue/src/session/useRuntimeSceneClock.ts"],
  },
  "player/player-composer-space.test.ts": {
    what: "the composer's source",
    reads: ["player/vue/src/interaction/Composer.vue"],
  },
  "player/player-destructive-colours.test.ts": {
    what: "the Playroom's style sheet, compiled by its Tailwind",
    reads: ["player/vue/src/style.css", "package.json", "pnpm-lock.yaml"],
  },
  "player/player-dialog-buttons.test.ts": {
    what: "every .vue file under player/vue/src, the buttons its dialogs hold outside their button row, and the document that names the exceptions",
    reads: ["player/vue/src/"],
    documents: ["docs/ui/PLAYROOM-UI.md"],
  },
  "player/player-random-control.test.ts": {
    what: "each module under player/engine-bridge/ and the session's modules it lists, the random ops each sends",
    reads: [
      "player/engine-bridge/",
      "player/vue/src/debug/history/useDebugRewind.ts",
      "player/vue/src/session/activation/useSessionActivation.ts",
      "player/vue/src/session/activation/work/adopt.ts",
      "player/vue/src/session/activation/work/continue.ts",
      "player/vue/src/session/activation/work/draw.ts",
      "player/vue/src/session/activation/work/stop.ts",
      "player/vue/src/session/activation/work/target.ts",
      "player/vue/src/session/debugModeTransition.ts",
      "player/vue/src/session/persistence/useKeptSession.ts",
      "player/vue/src/session/persistence/useSavedDataTransfer.ts",
      "player/vue/src/session/persistence/useSavedValues.ts",
      "player/vue/src/session/persistence/useSessionTransfer.ts",
      "player/vue/src/session/persistence/useStorageRoute.ts",
      "player/vue/src/session/rewindOwner.ts",
      "player/vue/src/session/useDebugModeAndTrace.ts",
      "player/vue/src/session/usePlayerSession.ts",
      "player/vue/src/session/useRandomControl.ts",
      "player/vue/src/session/useSessionMedia.ts",
      "player/vue/src/session/useSessionRewind.ts",
    ],
  },
  "player/player-random-picker-state.test.ts": {
    what: "the random draw picker's modules, each reader of a draw's ID",
    reads: [
      "player/vue/src/shell/PlayerApp.vue",
      "player/vue/src/debug/random/RandomDrawPicker.vue",
      "player/vue/src/debug/random/useRandomDrawPickerState.ts",
      "player/vue/src/debug/random/randomDrawPresentation.ts",
      "player/vue/src/debug/random/useDebugRandom.ts",
      "player/debug/random-draw-identity.ts",
    ],
  },
  "player/player-saved-data-import-dialog.test.ts": {
    what: "the saved data import dialog's source",
    reads: ["player/vue/src/shell/SavedDataImport.vue"],
  },
  "player/player-session-marks.test.ts": {
    what: "every module under player/, where a session mark is made",
    reads: ["player/"],
  },
  "playground/playground-example.test.ts": {
    what: "each example the playground lists",
    reads: ["examples/playground/"],
  },
  "language-tooling/language-facts.test.ts": {
    what: "the engine names the accepted syntax's protected-names list holds",
    reads: [],
    documents: ["docs/specifications/accepted-syntaxes-v30.md"],
  },
  "runtime/language/foreign-forms.test.ts": {
    what: "the forms the accepted syntax quotes as foreign",
    reads: [],
    documents: ["docs/specifications/accepted-syntaxes-v30.md"],
  },
  "type-core-production/checker/built-ins.test.ts": {
    what: "every built-in that the accepted syntax has, against the new checker's rows",
    reads: [],
    documents: ["docs/specifications/accepted-syntaxes-v30.md"],
  },
  "runtime/values/colour-conversion.test.ts": {
    what: "the four colour modules' operations and imports, by a TypeScript program over them",
    reads: [
      "src/color.ts",
      "src/color-text.ts",
      "src/deterministic-math.ts",
      "src/numeric-functions.ts",
      ...PROGRAM_CONFIGURATION,
    ],
  },
  "semantic/backward-analyses.test.ts": {
    what: "the playground's examples, the timer fixtures and the fixture packages, analysed",
    reads: ["examples/playground/", "tests/fixtures/timers/", "tests/fixtures/packages/"],
  },
  "type-core/candidate/type-core-candidate-durations.test.ts": {
    what: "the value entries' source and the check each amount's row cites, of every file the operand table cites",
    reads: (root) => [
      "src/runtime/entries/values.ts",
      ...cited(root, "src/type-inference/core/slice-syntax/operand-rules.ts"),
    ],
  },
  "type-core/candidate/type-core-candidate-speaker-rows.test.ts": {
    what: "the check each speaker field's row cites",
    reads: (root) => cited(root, "src/type-inference/core/slice-answers.ts"),
  },
  "type-core/contract/type-core-contributions.test.ts": {
    what: "every producing read in the contract layer, by a TypeScript program over it",
    reads: [
      "src/type-inference/core/contract/",
      "src/type-inference/core/items.ts",
      "src/type-inference/core/solver.ts",
      ...PROGRAM_CONFIGURATION,
    ],
  },
  "type-core/type-core-identity-view-family.test.ts": {
    what: "the syntax tree's node kinds, read in src/ast.ts",
    reads: ["src/ast.ts"],
  },
  "type-core/type-core-identity.test.ts": {
    what: "each type-inference file's count of unwrapping calls, read in its source",
    reads: ["src/type-inference/"],
  },
  "type-core/type-core-exceptions-list.test.ts": {
    what: "the type checker's exceptions list, the declarations of each file it names and the accepted record's entries",
    reads: ["src/type-inference/", "tools/accepted-record/"],
    documents: ["docs/specifications/type-inference-accepted-record/"],
  },
  "type-core/type-inference-graph.test.ts": {
    what: "every .tease project and file under examples/ and tests/fixtures/, collected",
    reads: ["examples/", "tests/fixtures/"],
  },
};

/**
 * The modules under `tests/` whose file reads (`test-uses.mjs`) select no test, each with why: what they read, which is
 * no repository source, or a source read left to CI for its cost. The completeness test leaves their reads out.
 */
export const UNSELECTED_READERS = {
  "tests/helpers/generated-waiting/waiting-side.ts":
    "the .tease and .mjs modules under tests/helpers/generated-waiting/modules/",
  "tests/helpers/expected-play/expected-play.ts":
    "the expected-play records under tests/ its callers name",
  "tests/helpers/families-runner/families-runner-stand-ins.ts":
    "what it and the stand-ins write in a temporary tree",
  "tests/helpers/player/media/photo-swatches-fixture.ts": "tests/fixtures/photo-swatches/",
  "tests/helpers/type-core/row-guard-records.ts": "the output it has the differential write",
  "tests/helpers/core-refusals.ts":
    "the refusals a listed body's child processes write to a temporary file under TEASESCRIPT_LISTED=refusals",
  "tests/helpers/frozen-files.ts": "the frozen files under tests/ its callers name",
  "tests/helpers/bridge/frozen-record.ts": "the frozen records under tests/ its callers name",
  "tests/bridge/frozen-record.test.ts": "what it writes in a temporary folder",
  "tests/families-runner/families-base-record.test.ts": "what it writes in a temporary tree",
  "tests/families-runner/families-differential.test.ts": "what it writes in a temporary tree",
  "tests/families-runner/families-stored-lines.test.ts": "what it writes in a temporary tree",
  "tests/families-runner/families-runner-compare.test.ts": "what it writes in a temporary tree",
  "tests/families-runner/families-runner-limits.test.ts": "what it writes in a temporary tree",
  "tests/families-runner/families-split.test.ts": "what it writes in a temporary tree",
  "tests/families-runner/families-stalls.test.ts": "what it writes in a temporary tree",
  "tests/player/player-activation-family.test.ts":
    "nothing: its import() of node:fs/promises takes writeFile alone, and the Playroom modules it names it loads",
  "tests/bridge/player-bridge-generated.test.ts":
    "every source file, for its guard that none imports the build registry: 21 s, left to CI for every change",
  "tests/player/player-build.test.ts":
    "the Playroom's build output and package.json's build scripts: it needs the app's build, which check-changed does not make",
  "tests/playground/playground-server.test.ts":
    "the playground's served files, package.json and examples/playground/: it needs the Playroom app's build, which check-changed does not make",
  "tests/player/player-public-keys.test.ts": "the key files it writes in a temporary folder",
  "tests/playground/playground-tls.test.ts": "the certificates it writes in a temporary folder",
};

/** What decides the order a script runs in: the lowering, the generator and the plan's analyses. */
const ORDER = ["src/compiler/", "src/plan/"];

/** What narrowing decides by: its own modules, the flow graph, and which call may clear a tested value. */
const NARROWING = [
  "src/type-inference/core/narrowing/",
  "src/type-inference/core/flow-graph/",
  "src/type-inference/core/definitions.ts",
];

/**
 * Each test file under `tests/` that holds one part of the compiler's answer against another part's, or a run's (every
 * test that plays through `tests/helpers/flow-differential.ts`; #8500: a stop the plan gained and the flow graph
 * lacked), `reads` both parts' paths; or its own table against members listed at run time, `reads` where one is added.
 */
export const COMPARING_TESTS = {
  "bridge/player-bridge-event-steps.test.ts": {
    what: "each op of the Playroom's host, with its reply at a hold or the reason it has none",
    reads: ["player/engine-bridge/player-ops.ts"],
  },
  "type-core/type-core-flow-graph.test.ts": {
    what: "the type core's flow graph, its stops and ends, against the plan's of the same programs",
    reads: [
      ...ORDER,
      "src/way-facts.ts",
      "src/type-inference/core/check-result/tested-steps.ts",
      "src/type-inference/core/check-result/ways.ts",
      "src/type-inference/core/flow-graph.ts",
      "src/type-inference/core/flow-graph/",
    ],
  },
  "type-core/narrowing/narrowing-order-differential.test.ts": {
    what: "narrowing against the order a run evaluates each construct's parts in",
    reads: [...ORDER, ...NARROWING],
  },
  "type-core/narrowing/narrowing-line-order.test.ts": {
    what: "narrowing against a run, where a line changes a list beside a tested read of it",
    reads: [...ORDER, ...NARROWING],
  },
  "type-core/type-core-operator-table.test.ts": {
    what: "the type core's operator table against the runtime's operators on every pair of kinds",
    reads: [
      "src/type-inference/core/operator-table.ts",
      "src/values/value-kinds.ts",
      "src/compiler/javascript/expression-steps.ts",
      "src/runtime/values/",
      "src/runtime/entries/",
    ],
  },
  "compiler-javascript/names.test.ts": {
    what: "the names `planNames` gives each program against its lowered plan",
    reads: ORDER,
  },
  "compiler-javascript/names-emission.test.ts": {
    what: "the names the generated code reads and the calls it makes against what `planNames` gives",
    reads: ORDER,
  },
  "compiler-javascript/resume-dispatch.test.ts": {
    what: "the generator's places to resume at against the plan's structure and resume rows",
    reads: ORDER,
  },
  "semantic/reachability-differential.test.ts": {
    what: "the statements reported as never running against every way a run takes",
    reads: [
      ...ORDER,
      "src/way-facts.ts",
      "src/type-inference/core/check-result/tested-steps.ts",
      "src/type-inference/core/check-result/ways.ts",
      "src/reachability.ts",
      "src/reachability-warnings.ts",
    ],
  },
  "semantic/speaker-flow-differential.test.ts": {
    what: "the flow check of speaker properties against every way a run takes",
    reads: [
      ...ORDER,
      "src/way-facts.ts",
      "src/speaker-flow.ts",
      "src/type-inference/core/check-result/speaker-flow-input.ts",
      "src/runtime/native/operations/speakers.ts",
    ],
  },
  // (a raised snapshot number fails each until its stored plays are recorded again, as its failure says; the tests of
  // the expected plays too, some 50 files that docs/runtime/FORMATS.md names as `recorded` and no list here does)
  ...Object.fromEntries(
    [
      "runtime/chain/unadmitted.test.ts",
      "type-core/candidate/type-core-candidate-direct.test.ts",
      "type-core/region/region-family.test.ts",
    ].map((file) => [
      file,
      {
        what: "its stored plays, whose states hold the snapshot's number, against a run's",
        reads: ["src/runtime/snapshot/snapshot-format.ts"],
      },
    ]),
  ),
};

/** Every test this module selects by the paths it reads. */
const SELECTED = { ...SOURCE_READER_TESTS, ...COMPARING_TESTS };

/** Whether `path` is `read`, a file, or under it, a folder. */
const under = (path, read) => (read.endsWith("/") ? path.startsWith(read) : path === read);

/**
 * The compiled files, `dist/tests/<name>.js` relative to `root`, of the `SELECTED` tests that read one of `paths`
 * or are one of them, or whose `documents` hold one of `documentation`, sorted; none without a `tests/` folder. Throws for a listed file not under `<root>/tests/`. The caller leaves documentation out of `paths`.
 */
export function sourceReaderTestFiles(paths, root = ".", documentation = []) {
  if (!existsSync(join(root, "tests"))) return [];
  const names = Object.keys(SELECTED);
  const missing = names.filter((name) => !existsSync(join(root, "tests", name)));
  if (missing.length > 0)
    throw new Error(
      `listed in tools/test-runner/source-reader-tests.mjs but not under tests/: ${missing.join(", ")}`,
    );
  const computed = new Map();
  const readsOf = (name) => {
    const { reads: read } = SELECTED[name];
    if (typeof read !== "function") return read;
    if (!computed.has(name)) computed.set(name, read(root));
    return computed.get(name);
  };
  const reads = (name, path) => {
    const read = readsOf(name);
    return read === "every" || path === `tests/${name}` || read.some((each) => under(path, each));
  };
  const lists = (name, path) => (SELECTED[name].documents ?? []).some((each) => under(path, each));
  return names
    .filter(
      (name) =>
        paths.some((path) => reads(name, path)) || documentation.some((path) => lists(name, path)),
    )
    .map((name) => `dist/tests/${name.replace(/\.ts$/u, ".js")}`)
    .sort();
}
