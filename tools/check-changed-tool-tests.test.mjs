import assert from "node:assert/strict";
import {
  existsSync,
  globSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { test } from "node:test";
import {
  CORE_REST_NOT_RUN,
  NEVER_RUN,
  REST_NOT_RUN,
  callsFor,
  recordedPlays,
} from "./check-changed.mjs";
import {
  compiledCommand,
  environment,
  longTestList,
  partsCommand,
  repository,
  tool,
} from "./check-changed-test-support.mjs";
import { runSync, spawnTool, waitFor } from "./runner-test-support.mjs";
import {
  CORE_INVENTORY_TESTS,
  coreInventoryTestFiles,
} from "./test-runner/core-inventory-tests.mjs";
import { costlyTestSeconds, otherTestSeconds } from "./test-runner/costly-test-files.mjs";
import { suiteTestFiles } from "./test-runner/test-shards.mjs";
import { toolTestFiles } from "./test-runner/tool-tests.mjs";

test("a string or template part naming a tools/ path selects a test file; a module name, a comment or another folder does not (#3902, #3923)", () => {
  const forms = [
    ['const tool = new URL("../../../tools/refusal-count.mjs", import.meta.url);', true],
    ['if (relative.startsWith("tools/runtime-oracle/")) continue;', true],
    ["const run = `tools/x.mjs`;", true],
    ["const run = `tools/${name}.mjs`;", true],
    ["const run = `${root}/tools/${name}`;", true],
    ["const run = `${root}/x/${name}/tools/`;", true],
    ['const tool = "../t\\u006fols/x.mjs";', true],
    ['type Path = "tools/x.mjs";', true],
    ['import { a } from "../tools/a.mjs";', false],
    ['export { a } from "../tools/a.mjs";', false],
    ['import fs = require("../tools/a.mjs");', false],
    ['type T = typeof import("../tools/a.mjs");', false],
    ['const m = await import("../tools/a.mjs");', false],
    ["const m = await import(`../tools/${name}.mjs`);", false],
    ['const m = await import(("../tools/a.mjs") as string);', false],
    ["// tools/a.mjs\n/* tools/b.mjs */", false],
    ['const other = "devtools/a.mjs";', false],
  ];
  const root = mkdtempSync(join(tmpdir(), "tool-tests-"));
  try {
    mkdirSync(join(root, "tests"));
    forms.forEach(([source], i) =>
      writeFileSync(join(root, "tests", `form-${i}.test.ts`), `${source}\n`),
    );
    assert.deepEqual(
      toolTestFiles(root),
      forms.flatMap(([, names], i) => (names ? [`dist/tests/form-${i}.test.js`] : [])).sort(),
    );
    // (Node's runner reads a named test file as a glob)
    writeFileSync(join(root, "tests", "[demo].test.ts"), 'const tool = "tools/x.mjs";\n');
    assert.throws(() => toolTestFiles(root), /would read tests\/\[demo\]\.test\.ts as a glob/u);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("check-changed builds and runs the suite test files naming a tools/ path after its other checks, for every change but documentation, and without the build in a queue job's tree as the queue built it (#3902, #3923)", () => {
  for (const [changed, runs] of [
    ["src/changed.ts", true],
    ["docs/changed.md", false],
  ]) {
    const { directory } = repository({ passing: true, toolTests: true, changed });
    // (the import check, the build and the test filter record their runs in this one file, in their order)
    const calls = join(directory, "..", `${basename(directory)}-calls`);
    try {
      const result = runSync(process.execPath, [tool, "--base", "main"], {
        cwd: directory,
        encoding: "utf8",
        env: { ...environment, TOOL_TESTS_CALLS: calls, IMPORTS_CALLS: calls },
      });
      assert.equal(result.status, 0, result.stdout + result.stderr);
      const last = result.stdout.trimEnd().split("\n").at(-1);
      const lines = readFileSync(calls, "utf8").trimEnd().split("\n");
      if (runs) {
        assert.equal(lines.length, 4, lines.join("\n"));
        assert.deepEqual(lines.slice(2), ["build", '["dist/tests/runs-tool.test.js"]']);
        assert.match(result.stdout, /^PASS {2}tool tests\b/mu, changed);
        assert.match(last, /, tool tests; failed: none; not run: /u);
        assert.ok(last.endsWith(REST_NOT_RUN), last);
      } else {
        assert.equal(lines.length, 2, lines.join("\n"));
        assert.ok(last.endsWith(NEVER_RUN), last);
      }
    } finally {
      rmSync(directory, { recursive: true, force: true });
      rmSync(calls, { force: true });
    }
  }
  // (in a queue job's tree the queue built, still that commit with nothing changed and nothing in dist/ written since
  // the command started, dist/ is the build, which the queue refuses to repeat: no build; another commit, an output
  // written since or an untracked file there builds)
  const { directory } = repository({ passing: true, toolTests: true, changed: "src/changed.ts" });
  const calls = join(directory, "..", `${basename(directory)}-calls`);
  try {
    const head = runSync("git", ["rev-parse", "HEAD"], {
      cwd: directory,
      encoding: "utf8",
    }).stdout.trim();
    const main = runSync("git", ["rev-parse", "main"], {
      cwd: directory,
      encoding: "utf8",
    }).stdout.trim();
    // (an ignored dist/ the queue wrote before the command started)
    writeFileSync(join(directory, ".git/info/exclude"), "dist/\n");
    const output = join(directory, "dist/tests/runs-tool.test.js");
    mkdirSync(join(directory, "dist/tests"), { recursive: true });
    writeFileSync(output, "\n");
    const started = Date.now() / 1000;
    const builtBefore = () => {
      for (const path of ["dist", "dist/tests", "dist/tests/runs-tool.test.js"])
        utimesSync(join(directory, path), started - 60, started - 60);
    };
    builtBefore();
    for (const [built, change, builds] of [
      [head, null, false],
      [main, null, true],
      [head, "output", true],
      [head, "untracked", true],
    ]) {
      // (each case alone: the output written before stays as the queue built it)
      if (change === "output") writeFileSync(output, "// edited\n");
      else builtBefore();
      if (change === "untracked")
        writeFileSync(join(directory, "src/untracked.ts"), "export const u = 1;\n");
      rmSync(calls, { force: true });
      const result = runSync(process.execPath, [tool, "--base", "main"], {
        cwd: directory,
        encoding: "utf8",
        env: {
          ...environment,
          TOOL_TESTS_CALLS: calls,
          IMPORTS_CALLS: calls,
          SX_BUILT_HEADS: `/elsewhere=${head}:${realpathSync(directory)}=${built}`,
          SX_BUILT_AT: String(started),
        },
      });
      assert.equal(result.status, 0, result.stdout + result.stderr);
      assert.deepEqual(readFileSync(calls, "utf8").trimEnd().split("\n").slice(2), [
        ...(builds ? ["build"] : []),
        '["dist/tests/runs-tool.test.js"]',
      ]);
      assert.match(result.stdout, /^PASS {2}tool tests\b/mu);
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
    rmSync(calls, { force: true });
  }
});

test("--quick runs the tool tests that load a changed module of tools/, over other modules too, as CI does before its build: one importing a built dist/ fails, as does one whose module is deleted (#7706)", (t) => {
  const { directory } = repository({ passing: true });
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const write = (path, text) => {
    mkdirSync(dirname(join(directory, path)), { recursive: true });
    writeFileSync(join(directory, path), text);
  };
  const git = (...args) => runSync("git", args, { cwd: directory, encoding: "utf8" });
  const quick = () => {
    const { stdout, stderr } = runSync(process.execPath, [tool, "--quick", "--base", "main"], {
      cwd: directory,
      encoding: "utf8",
      env: { ...environment, NODE_TEST_CONTEXT: undefined },
    });
    return stdout + stderr;
  };
  write(".git/info/exclude", "dist/\n");
  write("dist/built.js", "export const built = 1;\n");
  // (all on main, so that the change touches the driver alone)
  git("switch", "-q", "main");
  write("tools/driver.mjs", "export const driver = 1;\n");
  write("tools/smoke/through.mjs", 'export * from "../driver.mjs";\n');
  write("tools/smoke/through.test.mjs", 'import "./through.mjs";\n');
  // (more passing tests than a failed check prints lines, before the failing file)
  write(
    "tools/driver.test.mjs",
    'import test from "node:test";\nimport "./smoke/other.mjs";\nfor (let i = 0; i < 30; i += 1) test(`t${i}`, () => {});\n',
  );
  write("tools/smoke/other.mjs", 'export const at = new URL("../driver.mjs", import.meta.url);\n');
  write("tools/other.test.mjs", "throw new Error('not selected');\n");
  // (one that the tool lists as slow, which it leaves to `test:verification`)
  write("tools/same-code.test.mjs", 'import "./driver.mjs";\nthrow new Error("not run");\n');
  git("add", "-A");
  git("commit", "-q", "-m", "tests");
  git("switch", "-q", "feature");
  git("rebase", "-q", "main");
  write("tools/driver.mjs", "export const driver = 2;\n");
  const passing = quick();
  assert.match(passing, /^ok changed tools' tests /mu, passing);
  assert.match(
    passing,
    /^not run test:verification \(all but the changed tools' tests that ran\): pnpm run test:verification$/mu,
  );
  assert.doesNotMatch(passing, /slow tests/u);
  write("tools/driver.mjs", 'import "../dist/built.js";\n');
  assert.match(quick(), /^FAIL changed tools' tests\n(?: {2}.*\n)*? {2}.*is in dist\/, and CI/mu);
  rmSync(join(directory, "tools/driver.mjs"));
  assert.match(quick(), /^FAIL changed tools' tests\n/mu);
  // (a module under tests/ that a tool's test loads)
  git("checkout", "-q", "--", "tools/driver.mjs");
  write("tests/families/module.mjs", "export const module = 1;\n");
  write(
    "tools/reads.test.mjs",
    'import test from "node:test";\nimport "../tests/families/module.mjs";\ntest("reads", () => {});\n',
  );
  write("tools/same-code.test.mjs", 'import "../tests/families/module.mjs";\n');
  git("add", "-A");
  git("commit", "-q", "-m", "module");
  git("branch", "-f", "main");
  assert.match(quick(), /^skipped changed tools' tests \(no test under tools\/ loads/mu);
  write("tests/families/module.mjs", "export const module = 2;\n");
  const module = quick();
  assert.match(module, /^ok changed tools' tests /mu);
  // (where no line for `test:verification` holds the slow ones)
  assert.match(
    module,
    /^not run changed tools' slow tests: node tools\/test-runner\/node-test\.mjs tools\/same-code\.test\.mjs$/mu,
  );
});

test("each recorded play of the runtime and the bridge is read by a test that check-changed counts among theirs (Q-875)", () => {
  const tests = suiteTestFiles("tests", ".test.ts").map(
    (name) => `dist/tests/${name.replace(/ts$/u, "js")}`,
  );
  const readers = recordedPlays(tests).map((file) =>
    file.slice("dist/".length, -".test.js".length),
  );
  const records = globSync("tests/{runtime,bridge}/**/expected/*");
  assert.ok(records.length > 0);
  const unread = records.filter((record) => {
    const name = basename(record, ".json");
    const own = join(dirname(dirname(record)), name);
    return !readers.some(
      (test) => test === own || readFileSync(`${test}.test.ts`, "utf8").includes(basename(record)),
    );
  });
  assert.deepEqual(unread, [], "name its path, `expected/NAME`, in the test that reads it");
});

test("both runs name with its command each suite they leave that the change can fail: the held tests and the type core's (#7711, #7662), it and the whole suite in parts by their files' seconds (Q-873), and the recorded plays (Q-875); a families-runner change runs the runner's tests, which --quick names (#7282)", () => {
  const held =
    "not run held tests the change frees or alters (an entry left in the held lists for a freed one fails; push the commit first, and " +
    "start it on the LXC, not in a job; --matching REGEX answers sooner, for the held files a pattern of the changed forms " +
    'matches): node tools/test-runner/main-listing.mjs compare --commit "$(git rev-parse HEAD)"';
  const core = "not run the type core's suite ";
  // (by their folder: some of their own names say nothing of the type core)
  const coreTests = Object.keys(costlyTestSeconds)
    .filter((name) => /^type-core(?:-production)?\//u.test(name))
    .map((name) => `dist/tests/${name}`);
  const plays = "not run the recorded plays ";
  const checker = "not run the new type checker's suite ";
  const checkerTests = ["dist/tests/type-core-production/checker/checker.test.js"];
  const playTests = ["bridge/folder", "runtime/chain/own", "runtime/chain/shares"].map(
    (name) => `dist/tests/${name}.test.js`,
  );
  const sources = {
    [core]: coreTests.map((file) => [file.slice("dist/".length).replace(/js$/u, "ts"), "\n"]),
    [checker]: [
      ["tests/type-core-production/checker/checker.test.ts", "\n"],
      ["tests/type-core-production/other.test.ts", "\n"],
    ],
    [plays]: [
      ["tests/bridge/folder.test.ts", "\n"],
      ["tests/bridge/expected/folder/one.json", "{}\n"],
      ["tests/runtime/chain/own.test.ts", "\n"],
      ["tests/runtime/chain/expected/own.json", "{}\n"],
      ["tests/runtime/chain/shares.test.ts", '// "expected/shared.json"\n'],
      ["tests/runtime/chain/plays-none.test.ts", "\n"],
      ["tests/semantic/expected/other.json", "{}\n"],
      ["tests/semantic/other.test.ts", "\n"],
    ],
  };
  for (const [changed, runner, named] of [
    ["src/type-inference/core/answers.ts", false, [held, core]],
    ["src/type-inference/checker/values.ts", false, [held, checker]],
    ["src/parser.ts", false, [held]],
    ["src/plan/waits.ts", false, [held, plays]],
    ["src/runtime/chain/blocks.ts", false, [held, plays]],
    ["src/compiler/javascript/generate.ts", false, [held, plays]],
    ["tests/families/run.mjs", true, []],
    ["tests/families/copies/cases.mjs", false, []],
  ]) {
    const { directory } = repository({ passing: true, toolTests: true, changed });
    const command = (...files) => compiledCommand(directory, files);
    const git = (...args) => runSync("git", args, { cwd: directory, encoding: "utf8" });
    const added = sources[named.at(-1)] ?? [];
    if (added.length > 0) {
      git("switch", "-q", "main");
      for (const [path, text] of added) {
        mkdirSync(dirname(join(directory, path)), { recursive: true });
        writeFileSync(join(directory, path), text);
      }
      git("add", "--", ...added.map(([path]) => path));
      git("commit", "-q", "-m", "tests");
      git("rebase", "-q", "main", "feature");
    }
    const calls = join(directory, "..", `${basename(directory)}-calls`);
    try {
      const files = [
        ...(runner ? ["dist/tests/families-runner/run.test.js"] : []),
        "dist/tests/runs-tool.test.js",
      ];
      for (const quick of [false, true]) {
        const at = `${changed}${quick ? ", --quick" : ""}`;
        const { stdout, stderr } = runSync(
          process.execPath,
          [tool, ...(quick ? ["--quick"] : []), "--base", "main"],
          { cwd: directory, encoding: "utf8", env: { ...environment, TOOL_TESTS_CALLS: calls } },
        );
        const lines = stdout.split("\n").filter((line) => line.startsWith("not run "));
        assert.deepEqual(
          lines.filter((line) =>
            /held|type core's suite|type checker's suite|recorded plays/u.test(line),
          ),
          named.map((line) => {
            if (line === core) return core + longTestList(directory, "type-core", coreTests);
            if (line === checker) return `${checker}(1 files): ${command(...checkerTests)}`;
            return line === plays ? `${plays}(3 files): ${command(...playTests)}` : line;
          }),
          `${at}: ${stdout}${stderr}`,
        );
        const suite = partsCommand(
          directory,
          [...files, ...(named.includes(core) ? coreTests : [])],
          "suite",
          "--shard={i1}/{n}:even",
          () => "node tools/test-output-filter.mjs",
        );
        assert.equal(lines.at(-1), `not run ${REST_NOT_RUN}: ${suite}`, at);
        if (quick)
          // (each on its own line: the tool tests are every change's)
          for (const file of files)
            assert.ok(
              lines.some((line) => line.endsWith(command(file))),
              stdout,
            );
        else assert.ok(readFileSync(calls, "utf8").includes(JSON.stringify(files)), stdout);
      }
    } finally {
      rmSync(directory, { recursive: true, force: true });
      rmSync(calls, { force: true });
    }
  }
});

test("a failed fast check prints its verdict and output while the type check still runs, and keeps the build and the compiled tests from starting", async (t) => {
  const { directory } = repository({ passing: true, toolTests: true, changed: "src/changed.ts" });
  const calls = join(directory, "..", `${basename(directory)}-calls`);
  try {
    // (a trailing space: `git diff --check` fails)
    writeFileSync(join(directory, "src/changed.ts"), "export const changed = 1; \n");
    const { child, done, output } = spawnTool(t, process.execPath, [tool, "--base", "main"], {
      cwd: directory,
      env: { ...environment, TOOL_TESTS_CALLS: calls, HOLD_TSC: "1" },
    });
    await waitFor(
      "the failure's output",
      () => output().includes("\n--- diff --check ---\nsrc/changed.ts:1: trailing whitespace."),
      child,
    );
    writeFileSync(join(directory, "release-tsc"), "");
    const { code, stdout } = await done;
    assert.equal(code, 1, output());
    // (tsc, released, ran to its end)
    assert.match(stdout, /^PASS {2}tsc /mu);
    // (neither the build nor the test filter ran)
    assert.ok(!existsSync(calls));
    assert.match(
      stdout.trimEnd().split("\n").at(-1),
      /; failed: diff --check; not run: .*, tool tests \(not started, nor the build: diff --check failed\), /u,
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
    rmSync(calls, { force: true });
  }
});

test("check-changed also runs the checked tree's listed core inventory tests, and the listed source-reader tests that read a changed file, each file once beside the tool tests, for a change to the type core but its documentation, plain and merged, and --quick names them with the command that runs them; a listed file missing fails the selection (#3926, #3967)", () => {
  // (the repository's own list names files that exist)
  assert.doesNotThrow(() => coreInventoryTestFiles());
  const [first, moved] = Object.keys(CORE_INVENTORY_TESTS);
  const renamed = moved.replace(/\.test\.ts$/u, "-renamed.test.ts");
  for (const [changed, merged] of [
    ["src/type-inference/core/changed.ts", false],
    ["src/type-inference/core/changed.ts", true],
    ["src/type-inference/core/changed.md", false],
  ]) {
    const { directory } = repository({
      passing: true,
      toolTests: true,
      coreInventories: true,
      sourceReaders: true,
      changed,
    });
    const git = (...args) => runSync("git", args, { cwd: directory, encoding: "utf8" });
    if (merged) {
      // (the base renames a listed test and its entry: the merge's list is read, not this tool's)
      const list = join(directory, "tools/test-runner/core-inventory-tests.mjs");
      git("switch", "-q", "main");
      git("mv", `tests/${moved}`, `tests/${renamed}`);
      writeFileSync(list, readFileSync(list, "utf8").replace(moved, renamed));
      git("commit", "-q", "-am", "rename");
      git("switch", "-q", "feature");
    }
    const inventories = Object.keys(CORE_INVENTORY_TESTS).map(
      (name) =>
        `dist/tests/${(merged && name === moved ? renamed : name).replace(/\.ts$/u, ".js")}`,
    );
    // (the main-realm walk and the pass rows read what any change may touch, the route, rewording, diagnostic-codes and
    // trace-inventory tests all of `src/`, the exceptions list's test all of `src/type-inference/`; two of them are
    // core inventories too)
    const readers = [
      "dist/tests/player/player-main-realm.test.js",
      "dist/tests/type-core/candidate/type-core-pass-rows.test.js",
      "dist/tests/type-core/candidate/type-core-candidate-route.test.js",
      "dist/tests/type-core/candidate/type-core-rewording.test.js",
      "dist/tests/semantic/diagnostic-codes.test.js",
      "dist/tests/runtime/chain/trace-inventory.test.js",
      "dist/tests/type-core/type-core-exceptions-list.test.js",
    ];
    const calls = join(directory, "..", `${basename(directory)}-calls`);
    try {
      // (`--quick` first: it names the same files with the command that runs them, and builds and runs none)
      if (!merged) {
        const quick = runSync(process.execPath, [tool, "--quick", "--base", "main"], {
          cwd: directory,
          encoding: "utf8",
          env: { ...environment, TOOL_TESTS_CALLS: calls },
        });
        assert.equal(quick.status, 0, quick.stdout + quick.stderr);
        // (the one it runs from its source, #8704)
        const kept = "type-core/type-core-kept.test";
        assert.equal(
          existsSync(calls) ? readFileSync(calls, "utf8") : null,
          changed.endsWith(".ts") ? `["tests/${kept}.ts"]\n` : null,
        );
        rmSync(calls, { force: true });
        const files = [...new Set([...inventories, ...readers])].filter(
          (file) => file !== `dist/tests/${kept}.js`,
        );
        const named = quick.stdout
          .split("\n")
          .filter((line) => /^not run (?:tool|core) .*files\)/u.test(line));
        const last = quick.stdout.trimEnd().split("\n").at(-1);
        if (changed.endsWith(".ts")) {
          assert.deepEqual(named, [
            `not run core inventory tests and source-reader tests ${longTestList(directory, "selected", files.sort())}`,
            `not run tool tests not called for (1 files): ${compiledCommand(directory, ["dist/tests/runs-tool.test.js"])}`,
          ]);
          assert.match(
            last,
            /; STILL NEEDED for this change, not run: core inventory tests and source-reader tests \(--tests selected\), held tests the change frees or alters, the type core's suite \(--tests type-core\); .*; left by every quick run: test:lint, test:build:typescript, tool tests not called for \(--tests uncalled-tools\), /u,
          );
          assert.match(
            last,
            new RegExp(` ${CORE_REST_NOT_RUN.replace(/[()]/gu, "\\$&")} \\(`, "u"),
          );
        } else {
          assert.deepEqual(named, []);
          assert.match(last, new RegExp(` ${NEVER_RUN.replace(/[()]/gu, "\\$&")} \\(`, "u"));
        }
      }
      const result = runSync(
        process.execPath,
        [tool, ...(merged ? ["--merged"] : []), "--base", "main"],
        {
          cwd: directory,
          encoding: "utf8",
          // (`SX_JOB`: the commands print as queue jobs on any host)
          env: { ...environment, TOOL_TESTS_CALLS: calls, IMPORTS_CALLS: calls, SX_JOB: "1" },
        },
      );
      assert.equal(result.status, 0, result.stdout + result.stderr);
      // (a job starts from where the branch left the base, also where the base has moved on)
      if (changed.endsWith(".ts"))
        assert.ok(
          result.stdout.includes(
            ` --worktree-onto ${git("merge-base", "main", "feature").stdout.trim()} --merged-with main -- `,
          ),
          result.stdout,
        );
      const last = result.stdout.trimEnd().split("\n").at(-1);
      if (changed.endsWith(".ts")) {
        const lines = readFileSync(calls, "utf8").trimEnd().split("\n");
        assert.deepEqual(lines.slice(2), [
          "build",
          JSON.stringify(
            [...new Set(["dist/tests/runs-tool.test.js", ...inventories, ...readers])].sort(),
          ),
        ]);
        assert.match(
          last,
          /, tool tests, core inventory tests and source-reader tests; failed: none; not run: /u,
        );
        assert.ok(last.endsWith(CORE_REST_NOT_RUN), last);
      } else {
        // (nothing built: documentation selects no compiled test)
        assert.doesNotMatch(readFileSync(calls, "utf8"), /^build$/mu);
        assert.ok(last.endsWith(NEVER_RUN), last);
        rmSync(join(directory, "tests", first));
        assert.throws(
          () => coreInventoryTestFiles(directory),
          (error) => error.message.includes(first),
        );
      }
    } finally {
      rmSync(directory, { recursive: true, force: true });
      rmSync(calls, { force: true });
    }
  }
});

test("check-changed also runs the frozen subset and the instrument's test for a change to the type core, and --quick names them; another src/ change selects neither, and a subset name without its file cannot be selected (#5570)", () => {
  const subset = [
    "dist/tests/type-core/retained-instrument.test.js",
    "dist/tests/type-core/x/type-core-a.test.js",
  ];
  for (const [changed, selects] of [
    ["src/type-inference/core/changed.ts", true],
    ["src/changed.ts", false],
  ]) {
    const { directory } = repository({
      passing: true,
      toolTests: true,
      frozenSubset: true,
      changed,
    });
    const calls = join(directory, "..", `${basename(directory)}-calls`);
    const files = ["dist/tests/runs-tool.test.js", ...(selects ? subset : [])].sort();
    try {
      const quick = runSync(process.execPath, [tool, "--quick", "--base", "main"], {
        cwd: directory,
        encoding: "utf8",
        env: { ...environment, TOOL_TESTS_CALLS: calls },
      });
      assert.equal(quick.status, 0, quick.stdout + quick.stderr);
      assert.deepEqual(
        quick.stdout.split("\n").filter((line) => /^not run (?:tool|the frozen)/u.test(line)),
        [
          ...(selects
            ? [`not run the frozen subset (2 files): ${compiledCommand(directory, subset)}`]
            : []),
          `not run tool tests not called for (1 files): ${compiledCommand(directory, ["dist/tests/runs-tool.test.js"])}`,
        ],
        changed,
      );
      const result = runSync(process.execPath, [tool, "--base", "main"], {
        cwd: directory,
        encoding: "utf8",
        env: { ...environment, TOOL_TESTS_CALLS: calls, IMPORTS_CALLS: calls },
      });
      assert.equal(result.status, 0, result.stdout + result.stderr);
      const lines = readFileSync(calls, "utf8").trimEnd().split("\n");
      assert.deepEqual(lines.slice(2), ["build", JSON.stringify(files)], changed);
    } finally {
      rmSync(directory, { recursive: true, force: true });
      rmSync(calls, { force: true });
    }
  }
  const { directory } = repository({
    passing: true,
    toolTests: true,
    frozenSubset: true,
    changed: "src/type-inference/core/changed.ts",
  });
  try {
    rmSync(join(directory, "tests/type-core/x/type-core-a.test.ts"));
    const quick = runSync(process.execPath, [tool, "--quick", "--base", "main"], {
      cwd: directory,
      encoding: "utf8",
      env: environment,
    });
    assert.equal(quick.status, 2, quick.stdout + quick.stderr);
    assert.match(
      quick.stdout + quick.stderr,
      /the frozen subset cannot be selected: tests\/helpers\/retained-subset\.ts names no single test file under tests\/type-core\/ for type-core-a\.test: no file/u,
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("--quick runs type-core-kept from its source, also where its compiled file is older, for a change that selects it, and its last line names what the change calls for and did not run, the listed pinning suites among them (#5320, #8704)", () => {
  const kept = "type-core/type-core-kept.test";
  // (what lets it run unbuilt)
  const text = readFileSync(new URL(`../tests/${kept}.ts`, import.meta.url), "utf8");
  const modules = [...text.matchAll(/^(?:import|export|\} from)\b.*"([^"]+)";$/gmu)];
  assert.ok(modules.length > 0 && modules.every(([, name]) => name.startsWith("node:")), text);
  // (a check of every change is called for by a path of its own project, or one of no project)
  for (const [path, called] of [
    ["src/changed.ts", []],
    ["tools/check-changed.mjs", ["test:verification"]],
    ["tools/issues/integration.mjs", ["test:lint", "test:verification"]],
    ["package.json", ["test:lint", "test:verification"]],
    [".oxlintrc.json", ["test:lint", "test:verification"]],
    ["docs/changed.md", []],
  ])
    assert.deepEqual(
      ["test:lint", "test:verification"].filter((check) => callsFor(check, [path])),
      called,
      path,
    );
  for (const [changed, runs, needed] of [
    [
      "src/type-inference/core/changed.ts",
      true,
      "1 pinning suite listed, core inventory tests (--tests selected), held tests the change frees or alters, the type core's suite (--tests type-core)",
    ],
    ["src/changed.ts", false, "held tests the change frees or alters"],
    ["docs/changed.md", false, null],
  ]) {
    const { directory } = repository({
      passing: true,
      toolTests: true,
      coreInventories: true,
      changed,
    });
    const calls = join(directory, "..", `${basename(directory)}-calls`);
    try {
      // (built before its source was written, as in every queue job's checkout)
      const built = join(directory, `dist/tests/${kept}.js`);
      writeFileSync(join(directory, ".git/info/exclude"), "dist/\n");
      mkdirSync(dirname(built), { recursive: true });
      writeFileSync(built, "\n");
      utimesSync(built, 0, 0);
      writeFileSync(
        join(directory, "tools/repository-checks/pin-suites.mjs"),
        'console.log("pin-suites: 1 core file; 2 pinning suites:\\n  dist/tests/type-core/type-core-kept.test.js  sites\\n  dist/tests/a.test.js  work");\n',
      );
      // (named, so that the stand-in just written is no part of the change)
      const { status, stdout, stderr } = runSync(
        process.execPath,
        [tool, "--quick", "--base", "main", changed],
        { cwd: directory, encoding: "utf8", env: { ...environment, TOOL_TESTS_CALLS: calls } },
      );
      assert.equal(status, 0, stdout + stderr);
      assert.equal(
        existsSync(calls) && readFileSync(calls, "utf8").includes(`["tests/${kept}.ts"]`),
        runs,
        stdout,
      );
      assert.match(
        stdout,
        runs ? /^ok type-core-kept /mu : /^skipped type-core-kept \(no change selects it\)$/mu,
      );
      // (the whole suite of the type core holds it all the same)
      assert.doesNotMatch(stdout, /^not run (?!the type core's suite ).*type-core-kept/mu);
      const last = stdout.trimEnd().split("\n").at(-1);
      assert.equal(
        /; STILL NEEDED for this change, not run: ([^;]*); /u.exec(last)?.[1] ?? null,
        needed,
      );
    } finally {
      rmSync(directory, { recursive: true, force: true });
      rmSync(calls, { force: true });
    }
  }
});

test("--quick names the tests that mention a diagnostic the change alters, by its code or by words it no longer writes, and none for a comment or a text that only moves (Q-738)", () => {
  const { directory } = repository({ passing: true, toolTests: true, changed: "src/changed.ts" });
  const calls = join(directory, "..", `${basename(directory)}-calls`);
  const git = (...args) => {
    const { status, stderr } = runSync("git", args, { cwd: directory, encoding: "utf8" });
    assert.equal(status, 0, stderr);
  };
  const write = (path, text) => {
    mkdirSync(dirname(join(directory, path)), { recursive: true });
    writeFileSync(join(directory, path), text);
  };
  const quick = (...files) => {
    const { status, stdout, stderr } = runSync(
      process.execPath,
      [tool, "--quick", "--base", "main", ...files],
      { cwd: directory, encoding: "utf8", env: { ...environment, TOOL_TESTS_CALLS: calls } },
    );
    assert.equal(status, 0, stdout + stderr);
    return stdout;
  };
  try {
    git("switch", "-q", "main");
    write(
      "src/messages.ts",
      '// TSV003 is no part of this\nexport const [a, b] = ["TSV001", `${1} may be missing here. ${2}`, "Moves without a change."];\n',
    );
    write("tests/semantic/words.test.ts", '// "0 may be missing here. "\n');
    write("tests/runtime/code.test.ts", "// TSV001\n");
    write("tests/type-core/code.test.ts", "// TSV001\n");
    write("tests/runtime/others.test.ts", "// TSV002 TSV003 Moves without a change.\n");
    git("add", "-A");
    git("commit", "-q", "-m", "messages");
    git("switch", "-q", "feature");
    git("rebase", "-q", "main");
    write(
      "src/messages.ts",
      '// TSV003 is no part of that\nexport const [a, b] = ["TSV001", `${1} may be absent here. ${2}`];\n',
    );
    // (in a new file that Git does not have yet)
    write("src/moved.ts", 'export const c = "Moves without a change.";\n');
    const files = ["runtime/code", "semantic/words", "type-core/code"];
    assert.ok(
      quick().includes(
        "\nnot run tests that mention a changed diagnostic (3 files: TSV001 and words it no longer writes): " +
          `${compiledCommand(
            directory,
            files.map((file) => `dist/tests/${file}.test.js`),
          )}\n`,
      ),
      quick(),
    );
    // (the type core's own are in its suite's line)
    write("src/type-inference/core/changed.ts", "export const d = 1;\n");
    const stdout = quick();
    assert.match(stdout, /^not run tests that mention a changed diagnostic \(2 files: /mu);
    assert.match(stdout, /; STILL NEEDED for this change, .*tests that mention a changed/u);
    // (one that the change holds itself is named by the frozen run's line alone)
    rmSync(join(directory, "src/type-inference/core/changed.ts"));
    write("tests/type-core/code.test.ts", "// TSV001, changed\n");
    assert.match(quick(), /^not run tests that mention a changed diagnostic \(2 files: /mu);
    // (of the files named alone)
    write("docs/named.md", "Named.\n");
    assert.doesNotMatch(quick("docs/named.md"), /changed diagnostic/u);
    git("checkout", "-q", "main", "--", "src/messages.ts");
    assert.doesNotMatch(quick(), /changed diagnostic/u);
  } finally {
    rmSync(directory, { recursive: true, force: true });
    rmSync(calls, { force: true });
  }
});

test("--quick names the changed tests and those that load a changed test helper, over any number of modules", () => {
  const { directory } = repository({ passing: true, toolTests: true, changed: "src/changed.ts" });
  const calls = join(directory, "..", `${basename(directory)}-calls`);
  const write = (path, text) => {
    mkdirSync(dirname(join(directory, path)), { recursive: true });
    writeFileSync(join(directory, path), text);
  };
  let last;
  const named = () => {
    const { status, stdout, stderr } = runSync(
      process.execPath,
      [tool, "--quick", "--base", "main"],
      { cwd: directory, encoding: "utf8", env: { ...environment, TOOL_TESTS_CALLS: calls } },
    );
    assert.equal(status, 0, stdout + stderr);
    last = stdout;
    const line = /^not run changed tests and those that load a changed test helper .*$/mu.exec(
      stdout,
    );
    if (line !== null)
      assert.match(
        stdout,
        /; STILL NEEDED for this change, .*those that load a changed test helper/u,
      );
    return line?.[0] ?? null;
  };
  /** The names of `--tests` in the last line, each of which runs its tests. */
  const runnable = () => {
    const names = [...last.matchAll(/\(--tests ([\w-]+)\)/gu)].map(([, name]) => name);
    for (const name of names) {
      const { status, stdout, stderr } = runSync(
        process.execPath,
        [tool, "--quick", "--base", "main", "--tests", name],
        { cwd: directory, encoding: "utf8", env: { ...environment, TOOL_TESTS_CALLS: calls } },
      );
      assert.equal(status, 0, `${name}: ${stdout}${stderr}`);
    }
    return names;
  };
  const files = (...names) =>
    `not run changed tests and those that load a changed test helper (${names.length} files): ` +
    compiledCommand(
      directory,
      names.map((name) => `dist/tests/${name}.test.js`),
    );
  try {
    write("tests/helpers/text.ts", "export const text = 1;\n");
    write("tests/helpers/all.ts", 'export * from "./text.js";\n');
    write(
      "tests/runtime/through.test.ts",
      'import { text } from "../helpers/all.js"; // expected/all.json\n',
    );
    write("tests/type-core/loads.test.ts", 'import { text } from "../helpers/text.js";\n');
    write("tests/runtime/other.test.ts", "export const other = 1;\n");
    write("tests/type-core/same.test.ts", 'import { text } from "../helpers/text.js";\n');
    write(
      "tests/runtime/tool.test.ts",
      'import { text } from "../helpers/text.js";\nexport const run = "tools/check-changed.mjs";\n',
    );
    for (const args of [
      ["add", "-A"],
      ["commit", "-q", "-m", "tests"],
      ["branch", "-f", "main"],
    ])
      assert.equal(runSync("git", args, { cwd: directory }).status, 0);
    write("src/changed.ts", "export const changed = 3;\n");
    assert.equal(named(), null);
    assert.match(last, /; left by every quick run: .*tool tests not called for/u);
    assert.deepEqual(runnable(), ["uncalled-tools"]);
    write("tests/helpers/text.ts", "export const text = 2;\n");
    assert.equal(named(), files("runtime/through", "type-core/loads", "type-core/same"));
    // (a tool test that loads the helper is needed, in the tool tests' line)
    assert.match(last, /^not run tool tests \(1 files\): .*dist\/tests\/runtime\/tool\.test\.js/mu);
    assert.match(last, /; STILL NEEDED for this change, not run: tool tests \(--tests selected\)/u);
    // (a changed type-core test runs frozen in this run; a changed one of another folder nothing else names)
    write(
      "tests/type-core/loads.test.ts",
      'import { text } from "../helpers/text.js"; // changed\n',
    );
    write("tests/runtime/other.test.ts", "export const other = 2;\n");
    assert.equal(named(), files("runtime/other", "runtime/through", "type-core/same"));
    // (the type core's own are in its suite's line)
    write("src/type-inference/core/changed.ts", "export const d = 1;\n");
    assert.equal(named(), files("runtime/other", "runtime/through"));
    // (as the recorded plays are in theirs)
    write("src/plan/changed.ts", "export const e = 1;\n");
    assert.equal(named(), files("runtime/other"));
    assert.deepEqual(runnable(), [
      "selected",
      "loading",
      "type-core",
      "recorded-plays",
      "uncalled-tools",
    ]);
  } finally {
    rmSync(directory, { recursive: true, force: true });
    rmSync(calls, { force: true });
  }
});

test("of more than 20 compiled tests --quick names none but their count and a short command, whose parts run each file once and say how many ran (#8814)", () => {
  const { directory } = repository({ passing: true, toolTests: true, changed: "src/changed.ts" });
  const calls = join(directory, "..", `${basename(directory)}-calls`);
  const write = (path, text) => {
    mkdirSync(dirname(join(directory, path)), { recursive: true });
    writeFileSync(join(directory, path), text);
  };
  const git = (...args) => {
    const { status, stdout, stderr } = runSync("git", args, { cwd: directory, encoding: "utf8" });
    assert.equal(status, 0, stderr);
    return stdout.trim();
  };
  const quick = (args, variables = {}) => {
    rmSync(calls, { force: true });
    const { status, stdout, stderr } = runSync(
      process.execPath,
      [tool, "--quick", ...(args.includes("--base") ? [] : ["--base", "main"]), ...args],
      {
        cwd: directory,
        encoding: "utf8",
        env: { ...environment, TOOL_TESTS_CALLS: calls, ...variables },
      },
    );
    const ran = existsSync(calls)
      ? JSON.parse(readFileSync(calls, "utf8").trim().split("\n").at(-1))
      : [];
    return { status, stderr, ran, stdout, last: stdout.trimEnd().split("\n").at(-1) };
  };
  // (over 1,200 listed seconds: three parts)
  const costly = Object.entries(costlyTestSeconds)
    .filter(([file]) => !file.startsWith("type-core") && !file.startsWith("families-runner"))
    .toSorted(([, a], [, b]) => b - a);
  const all = [];
  let seconds = 0;
  for (const [file, cost] of costly) {
    if (seconds > 1200 && all.length >= 21) break;
    all.push(file);
    seconds += cost;
  }
  const parts = Math.ceil(seconds / 600);
  assert.ok(parts > 1 && all.length > 20);
  try {
    write("tests/helpers/text.ts", "export const text = 1;\n");
    for (const file of all)
      write(
        `tests/${file.replace(/js$/u, "ts")}`,
        `import "${"../".repeat(file.split("/").length - 1) || "./"}helpers/text.js";\n`,
      );
    git("add", "-A");
    git("commit", "-q", "-m", "tests");
    git("branch", "-f", "main");
    write("tests/helpers/text.ts", "export const text = 2;\n");
    const line = /^not run changed tests and those .*$/mu.exec(quick([]).stdout)?.[0] ?? "";
    const files = all.map((file) => `dist/tests/${file}`).toSorted();
    assert.equal(
      line,
      `not run changed tests and those that load a changed test helper ${longTestList(directory, "loading", files)}`,
    );
    const ran = [];
    for (let part = 1; part <= parts; part += 1) {
      const one = quick(["--tests", "loading", "--part", `${part}/${parts}`]);
      assert.equal(one.status, 0, one.stdout + one.stderr);
      assert.match(
        one.last,
        new RegExp(
          `^check-changed --quick --tests loading, part ${part}/${parts}: ${one.ran.length} of ${one.ran.length} test files ran, ` +
            `of ${files.length} in all parts: passed \\([\\d.]+ s\\); NONE OF THE CHECKS ran, which .*--quick\` runs$`,
          "u",
        ),
      );
      ran.push(...one.ran);
    }
    assert.deepEqual(ran.toSorted(), files);
    // (whole: a failing test's exit; a file without its count is no pass)
    const failed = quick(["--tests", "loading"], { FILTER_STATUS: "1" });
    assert.equal(failed.status, 1);
    assert.match(
      failed.last,
      new RegExp(`: ${files.length} of ${files.length} test files ran: FAILED`, "u"),
    );
    const uncounted = quick(["--tests", "loading"], { UNCOUNTED: files[0] });
    assert.equal(uncounted.status, 1);
    assert.match(
      uncounted.last,
      new RegExp(`: ${files.length - 1} of ${files.length} test files ran: FAILED`, "u"),
    );
    // (a name this change leaves nothing of ran nothing, and says so)
    const none = quick(["--tests", "diagnostic"]);
    assert.deepEqual([none.status, none.ran], [2, []]);
    assert.match(
      none.stderr,
      /--tests diagnostic: this change leaves none of that name \(.*loading/u,
    );
    // (the queue's command merges with the branch the change is based on, given by name or as a commit, #8720)
    const mergedWith = (base) =>
      new Set(
        [
          ...quick(["--base", base], { SX_JOB: "1" }).stdout.matchAll(/ --merged-with (.+?) -- /gu),
        ].map(([, branch]) => branch),
      );
    const based = git("rev-parse", "HEAD");
    git("update-ref", "refs/remotes/origin/next", based);
    assert.deepEqual([...mergedWith("origin/next")], ["next"]);
    assert.deepEqual([...mergedWith(based)], ["next"]);
    git("update-ref", "refs/remotes/origin/feature", based);
    assert.deepEqual([...mergedWith("origin/feature")], ["<its base branch>"]);
    git("update-ref", "-d", "refs/remotes/origin/feature");
    git("update-ref", "refs/remotes/origin/other", based);
    assert.deepEqual([...mergedWith(based)], ["<its base branch>"]);
    git("update-ref", "refs/remotes/origin/main", based);
    assert.deepEqual([...mergedWith(based)], ["main"]);
    // (merged there, the merged base selects this change's tests alone; the base it left, also those of main's)
    git("commit", "-q", "-am", "helper");
    git("switch", "-q", "-c", "moved", "main");
    write("tests/helpers/other.ts", "export const other = 1;\n");
    write("tests/other.test.ts", 'import "./helpers/other.js";\n');
    git("add", "-A");
    git("commit", "-q", "-m", "other");
    git("merge", "-q", "--no-ff", "--no-edit", "feature");
    const merged = quick(["--tests", "loading", "--base", "moved^1"]);
    assert.equal(merged.status, 0, merged.stdout + merged.stderr);
    assert.deepEqual(merged.ran.toSorted(), files);
    const old = quick(["--tests", "loading", "--base", based]);
    assert.deepEqual(old.ran.toSorted(), [...files, "dist/tests/other.test.js"].toSorted());
    // (where the queue made that merge, its base is taken whatever `--base` names, and a job starts from the fork, Q-883)
    git("switch", "-q", "--detach", "feature");
    git("merge", "-q", "--no-ff", "--no-edit", "moved^1");
    const queue = {
      SX_JOB: "1",
      SX_MERGED_HEAD: git("rev-parse", "feature"),
      SX_MERGED_BASE: git("rev-parse", "moved^1"),
    };
    const own = quick(["--tests", "loading", "--base", based], queue);
    assert.deepEqual(own.ran.toSorted(), files);
    const inJob = quick(["--base", based], queue).stdout;
    assert.match(
      inJob,
      new RegExp(`those that load a changed test helper \\(${files.length} files`, "u"),
    );
    assert.deepEqual(
      new Set([...inJob.matchAll(/--worktree-onto (\S+)/gu)].map(([, onto]) => onto)),
      new Set([based]),
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
    rmSync(calls, { force: true });
  }
});

test("--quick runs the type-core test files a change touches once under the frozen instrument, the quickest within a minute of CI's, and names the others with the command (#6084)", () => {
  const quick = (directory, variables = {}) => {
    const calls = join(directory, "..", `${basename(directory)}-calls`);
    rmSync(calls, { force: true });
    const { status, stdout } = runSync(process.execPath, [tool, "--quick", "--base", "main"], {
      cwd: directory,
      encoding: "utf8",
      env: { ...environment, TOOL_TESTS_CALLS: calls, ...variables },
    });
    const frozen = existsSync(calls) ? readFileSync(calls, "utf8").match(/^.* frozen$/gmu) : null;
    rmSync(calls, { force: true });
    return { status, stdout, frozen };
  };
  const step = "changed type-core tests, frozen";
  const changed = "tests/type-core/candidate/type-core-new.test.ts";
  // (of CI's table: the slowest that fits beside the new file, and one over the bound by itself)
  const table = Object.entries(costlyTestSeconds).filter(([file]) => file.startsWith("type-core/"));
  const fits = table
    .filter(([, seconds]) => seconds + otherTestSeconds <= 60)
    .toSorted(([, a], [, b]) => b - a)[0][0];
  const over = table.find(([, seconds]) => seconds > 60)[0];
  const { directory } = repository({ passing: true, toolTests: true, changed });
  try {
    for (const file of [fits, over]) {
      const source = join(directory, "tests", file.replace(/js$/u, "ts"));
      mkdirSync(dirname(source), { recursive: true });
      writeFileSync(source, "\n");
    }
    const passes = quick(directory);
    assert.equal(passes.status, 0, passes.stdout);
    assert.deepEqual(passes.frozen, [
      `${JSON.stringify(["dist/tests/type-core/candidate/type-core-new.test.js", `dist/tests/${fits}`])} frozen`,
    ]);
    assert.ok(passes.stdout.includes(`\nok ${step} `), passes.stdout);
    assert.ok(
      passes.stdout.includes(
        `\nnot run ${step} (over 60 s in all, 1 of 3 files): ` +
          `${compiledCommand(directory, [`dist/tests/${over}`], "RETAINED_FREEZE=all ")}\n`,
      ),
      passes.stdout,
    );
    // (what ran frozen is not named again among the compiled tests left to run)
    assert.equal(passes.stdout.split(`dist/tests/${fits}`).length, 1, passes.stdout);
    const refused = quick(directory, { FROZEN_STATUS: "1" });
    assert.deepEqual([refused.status, refused.stdout.includes(`\nFAIL ${step}\n`)], [1, true]);
    const unbuilt = quick(directory, { BUILD_STATUS: "2" });
    assert.deepEqual([unbuilt.status, unbuilt.frozen], [1, null]);
    assert.match(unbuilt.stdout, /\n {2}not run: the build failed /u);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
  const other = repository({ passing: true, toolTests: true, changed: "src/changed.ts" });
  try {
    const { stdout, frozen } = quick(other.directory);
    assert.equal(frozen, null);
    assert.ok(stdout.includes(`\nskipped ${step} (no type-core test file changed)\n`), stdout);
  } finally {
    rmSync(other.directory, { recursive: true, force: true });
  }
});

test("both runs run the core refusal issues' test for a change to the list, its issues or the test, the full run where test:verification does not, and --quick skips it for another change (#6428)", () => {
  const TEST = "tools/test-runner/core-refusal-issues.test.mjs";
  // (changed path, whether --quick runs it, whether the full run runs it as its own step; the fixture has no
  // test:verification script)
  for (const [changed, quickRuns, fullRuns] of [
    ["tests/helpers/core-refusals.ts", true, true],
    ["tests/helpers/core-refusal-issues.tsv", true, false],
    [TEST, true, false],
    ["tests/helpers/changed.ts", false, false],
  ]) {
    const { directory } = repository({ passing: true, changed });
    const git = (...args) => runSync("git", args, { cwd: directory, encoding: "utf8" });
    // (a failing stand-in for the test: on main as well, so that only `changed` selects it, or as the change itself)
    const standIn = () => {
      mkdirSync(join(directory, "tools/test-runner"), { recursive: true });
      writeFileSync(
        join(directory, TEST),
        'console.log("issue 9999 has no row");\nprocess.exitCode = 1;\n',
      );
    };
    if (changed !== TEST) {
      git("switch", "-q", "main");
      standIn();
      git("add", ".");
      git("commit", "-q", "-m", "issues test");
      git("switch", "-q", "feature");
      git("merge", "-q", "--no-edit", "main");
    }
    if (changed === TEST) standIn();
    // (the changed list as one the tool tests' selection reads)
    if (changed.endsWith("core-refusals.ts"))
      writeFileSync(join(directory, changed), "const LISTED = [\n];\n");
    git("add", ".");
    git("commit", "-q", "--allow-empty", "-m", "the change as the test needs it");
    try {
      const quick = runSync(process.execPath, [tool, "--quick", "--base", "main"], {
        cwd: directory,
        encoding: "utf8",
        env: environment,
      });
      const full = runSync(process.execPath, [tool, "--base", "main"], {
        cwd: directory,
        encoding: "utf8",
        env: environment,
      });
      if (quickRuns) {
        assert.equal(quick.status, 1, quick.stdout + quick.stderr);
        assert.match(
          quick.stdout,
          /^FAIL core refusal issues\n(?: {2}.*\n)*? {2}issue 9999 has no row/mu,
        );
      } else {
        assert.match(
          quick.stdout,
          /^skipped core refusal issues \(no change to the core refusal list or its issues\)$/mu,
        );
      }
      if (fullRuns) {
        assert.equal(full.status, 1, full.stdout + full.stderr);
        assert.match(full.stdout, /^FAIL {2}core refusal issues /mu);
      } else assert.doesNotMatch(full.stdout, /core refusal issues/u, changed);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  }
});

test("both runs run the test lists' test, and each tool test that walks the suite, for a change to a module under tests/ but the fixtures, and --quick skips them for another change", () => {
  for (const [changed, runs] of [
    ["tests/helpers/changed.ts", true],
    ["tests/fixtures/changed.ts", false],
  ]) {
    const { directory } = repository({ passing: true, changed });
    // (a failing stand-in for the test, on main as well, so that only `changed` selects it)
    const git = (...args) => runSync("git", args, { cwd: directory, encoding: "utf8" });
    git("switch", "-q", "main");
    mkdirSync(join(directory, "tools/test-runner"), { recursive: true });
    writeFileSync(
      join(directory, "tools/test-runner/test-uses.test.mjs"),
      'console.log("tests/x.test.ts is unlisted");\nprocess.exitCode = 1;\n',
    );
    writeFileSync(
      join(directory, "tools/walks.test.mjs"),
      'const suiteTestFiles = () => "tests/x.test.ts";\nconsole.log(`${suiteTestFiles()} names a document`);\nprocess.exitCode = 1;\n',
    );
    git("add", ".");
    git("commit", "-q", "-m", "lists test");
    git("switch", "-q", "feature");
    git("merge", "-q", "--no-edit", "main");
    try {
      const quick = runSync(process.execPath, [tool, "--quick", "--base", "main"], {
        cwd: directory,
        encoding: "utf8",
        env: environment,
      });
      const full = runSync(process.execPath, [tool, "--base", "main"], {
        cwd: directory,
        encoding: "utf8",
        env: environment,
      });
      if (runs) {
        assert.equal(quick.status, 1, quick.stdout + quick.stderr);
        assert.match(
          quick.stdout,
          /^FAIL test lists\n(?: {2}.*\n)*? {2}.*tests\/x\.test\.ts is unlisted/mu,
        );
        assert.match(
          quick.stdout,
          /^FAIL tools\/walks\.test\.mjs\n(?: {2}.*\n)*? {2}.*tests\/x\.test\.ts names a document/mu,
        );
        assert.equal(full.status, 1, full.stdout + full.stderr);
        assert.match(full.stdout, /^FAIL {2}test lists /mu);
        assert.match(full.stdout, /^FAIL {2}tools\/walks\.test\.mjs /mu);
      } else {
        assert.equal(quick.status, 0, quick.stdout + quick.stderr);
        assert.match(
          quick.stdout,
          /^skipped test lists \(no module under tests\/ or of the test lists changed\)$/mu,
        );
        assert.doesNotMatch(full.stdout, /test lists/u);
      }
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  }
});

test("a selected test file the type core's list leaves out whole is not run, and one line says how many; a list it cannot read cannot be selected (#5692)", () => {
  const { directory } = repository({
    passing: true,
    toolTests: true,
    sourceReaders: true,
    changed: "src/type-inference/core/changed.ts",
  });
  const git = (...args) => runSync("git", args, { cwd: directory, encoding: "utf8" });
  const list = join(directory, "tests/helpers/core-refusals.ts");
  const entries = (...lines) => `const LISTED = [\n${lines.join("\n")}\n];\n`;
  git("switch", "-q", "main");
  mkdirSync(join(directory, "tests/helpers"), { recursive: true });
  writeFileSync(
    list,
    entries(
      '  { file: "tests/semantic/diagnostic-codes.test.ts", test: "*", issue: 5691 },',
      '  { file: "tests/runtime/chain/trace-inventory.test.ts", test: "a row", issue: 5691 },',
    ),
  );
  git("add", ".");
  git("commit", "-q", "-m", "list");
  git("switch", "-q", "feature");
  git("merge", "-q", "--no-edit", "main");
  const quick = (...files) =>
    runSync(process.execPath, [tool, "--quick", "--base", "main", ...files], {
      cwd: directory,
      encoding: "utf8",
      env: environment,
    });
  try {
    const result = quick();
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.match(
      result.stdout,
      /^left out 1 selected test files whose script the type core refuses \(tests\/helpers\/core-refusals\.ts, tests\/helpers\/player-refusals\.ts, #5692\)$/mu,
    );
    const named = result.stdout
      .split("\n")
      .find((line) => line.startsWith("not run source-reader"));
    assert.doesNotMatch(named, /diagnostic-codes/u);
    // (an entry for one test of a file leaves the file in)
    assert.match(named, /dist\/tests\/runtime\/chain\/trace-inventory\.test\.js/u);
    // (a held test's own change can free it)
    writeFileSync(join(directory, "tests/runtime/chain/trace-inventory.test.ts"), "// edited\n");
    assert.match(
      quick("tests/runtime/chain/trace-inventory.test.ts").stdout,
      /^not run held tests the change frees or alters /mu,
    );
    writeFileSync(
      list,
      entries('  { file: "tests/semantic/diagnostic-codes.test.ts", test: "*" },'),
    );
    git("commit", "-q", "-am", "malformed");
    const refused = quick();
    assert.equal(refused.status, 2, refused.stdout + refused.stderr);
    // (the tool tests' selection reads the list first, through the suite's files)
    assert.match(refused.stderr, /cannot be selected: .*core-refusals\.ts:2: a malformed entry/u);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
