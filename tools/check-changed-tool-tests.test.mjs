import assert from "node:assert/strict";
import {
  existsSync,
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
import { CORE_REST_NOT_RUN, NEVER_RUN, REST_NOT_RUN, quickRunsKept } from "./check-changed.mjs";
import { environment, repository, tool } from "./check-changed-test-support.mjs";
import { runSync, spawnTool, waitFor } from "./runner-test-support.mjs";
import {
  CORE_INVENTORY_TESTS,
  coreInventoryTestFiles,
} from "./test-runner/core-inventory-tests.mjs";
import { costlyTestSeconds, otherTestSeconds } from "./test-runner/costly-test-files.mjs";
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
  // (one that the tool lists as slow, which it only names)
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
  assert.match(
    passing,
    /^not run changed tools' slow tests: node tools\/test-runner\/node-test\.mjs tools\/same-code\.test\.mjs$/mu,
  );
  write("tools/driver.mjs", 'import "../dist/built.js";\n');
  assert.match(quick(), /^FAIL changed tools' tests\n(?: {2}.*\n)*? {2}.*is in dist\/, and CI/mu);
  rmSync(join(directory, "tools/driver.mjs"));
  assert.match(quick(), /^FAIL changed tools' tests\n/mu);
});

test("both runs name with its command each suite they leave that the change can fail: the held tests and the type core's (#7711, #7662); a families-runner change runs the runner's tests, which --quick names (#7282)", () => {
  const suite = "pnpm run --silent build:focused && node tools/test-output-filter.mjs";
  const held =
    "not run held tests the change frees (an entry left in the held lists for one fails; push the commit first, and " +
    "start it on the LXC, not in a job; --matching REGEX answers sooner, for the held files a pattern of the changed forms " +
    'matches): node tools/test-runner/main-listing.mjs compare --commit "$(git rev-parse HEAD)"';
  const core = `not run the type core's suite: ${suite} dist/tests/type-core dist/tests/type-core-production`;
  for (const [changed, runner, named] of [
    ["src/type-inference/core/answers.ts", false, [held, core]],
    ["src/parser.ts", false, [held]],
    ["tests/families/run.mjs", true, []],
    ["tests/families/copies/cases.mjs", false, []],
  ]) {
    const { directory } = repository({ passing: true, toolTests: true, changed });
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
          lines.filter((line) => /held|type core's suite/u.test(line)),
          named,
          `${at}: ${stdout}${stderr}`,
        );
        assert.equal(lines.at(-1), `not run ${REST_NOT_RUN}: ${suite}`, at);
        if (quick)
          assert.ok(
            lines.some((line) => line.endsWith(`${suite} ${files.join(" ")}`)),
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
        assert.ok(!existsSync(calls), quick.stdout);
        const files = [...new Set(["dist/tests/runs-tool.test.js", ...inventories, ...readers])];
        const named = quick.stdout.split("\n").filter((line) => line.startsWith("not run tool"));
        const last = quick.stdout.trimEnd().split("\n").at(-1);
        if (changed.endsWith(".ts")) {
          assert.deepEqual(named, [
            `not run tool tests, core inventory tests and source-reader tests (${files.length} files): ` +
              `pnpm run --silent build:focused && node tools/test-output-filter.mjs ${files.sort().join(" ")}`,
          ]);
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
          env: { ...environment, TOOL_TESTS_CALLS: calls, IMPORTS_CALLS: calls },
        },
      );
      assert.equal(result.status, 0, result.stdout + result.stderr);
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
        quick.stdout.split("\n").filter((line) => line.startsWith("not run tool")),
        [
          `not run tool tests${selects ? " and the frozen subset" : ""} (${files.length} files): ` +
            `pnpm run --silent build:focused && node tools/test-output-filter.mjs ${files.join(" ")}`,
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

test("--quick runs type-core-kept on its compiled file for a change that selects it where that file is newer than its source, which imports no module of its own, and names it with the other compiled tests otherwise (#5320)", async () => {
  const kept = "dist/tests/type-core/type-core-kept.test.js";
  const source = "tests/type-core/type-core-kept.test.ts";
  for (const changed of ["src/type-inference/core/changed.ts", "src/changed.ts"]) {
    const { directory } = repository({
      passing: true,
      toolTests: true,
      coreInventories: true,
      changed,
    });
    const calls = join(directory, "..", `${basename(directory)}-calls`);
    try {
      // (an ignored dist/, written before or after the test's source)
      writeFileSync(join(directory, ".git/info/exclude"), "dist/\n");
      mkdirSync(join(directory, "dist/tests/type-core"), { recursive: true });
      writeFileSync(join(directory, kept), "\n");
      const cases = changed.startsWith("src/type-inference/core/")
        ? [
            ["current", true],
            ["stale", false],
            ['import { a } from "./a.js";\n', false],
            ['import { a } from "node:fs";\n', true],
          ]
        : [["current", false]];
      for (const [state, runs] of cases) {
        // (a source of its own that imports a module of its own: a static, a side-effect or a dynamic import)
        if (!["current", "stale"].includes(state)) writeFileSync(join(directory, source), state);
        const now = Date.now() / 1000;
        utimesSync(join(directory, source), now - 60, now - 60);
        utimesSync(
          join(directory, kept),
          now - (state === "stale" ? 120 : 0),
          now - (state === "stale" ? 120 : 0),
        );
        rmSync(calls, { force: true });
        // (named, so that the test's source, which a case may rewrite, is no part of the change)
        const result = runSync(process.execPath, [tool, "--quick", "--base", "main", changed], {
          cwd: directory,
          encoding: "utf8",
          env: { ...environment, TOOL_TESTS_CALLS: calls },
        });
        assert.equal(result.status, 0, result.stdout + result.stderr);
        const named =
          result.stdout.split("\n").find((line) => line.startsWith("not run tool")) ?? "";
        if (runs) {
          assert.deepEqual(readFileSync(calls, "utf8").trimEnd().split("\n"), [
            JSON.stringify([kept]),
          ]);
          assert.match(result.stdout, /^ok type-core-kept /mu);
          assert.ok(!named.includes(kept), named);
          continue;
        }
        assert.ok(!existsSync(calls), state);
        const selects = changed.startsWith("src/type-inference/core/");
        assert.match(
          result.stdout,
          selects
            ? /^skipped type-core-kept \(its compiled file may not be its source's/mu
            : /^skipped type-core-kept \(no change selects it\)$/mu,
          state,
        );
        assert.equal(named.includes(kept), selects, state);
      }
      if (!changed.startsWith("src/type-inference/core/")) continue;
      // (each form of a source, by the decision itself, in the fixture's folder, where it reads both files)
      const before = process.cwd();
      process.chdir(directory);
      try {
        for (const [text, alone] of [
          ['import { a } from "./a.js";\n', false],
          ['import "../helpers/helper.js";\n', false],
          ['await import("./x.js");\n', false],
          // (round 2's forms: a comment in a dynamic or a side-effect import, a re-export, a computed name)
          ['await import /* load */ ("./x.js");\n', false],
          ['import /* shared "node:assert" */ "./x.js";\n', false],
          ['export { value } from "./x.js";\n', false],
          ["await import(name);\n", false],
          // (round 3's: a namespace re-export, and a quote in a regular expression before an import)
          ['export * as values from "./x.js";\n', false],
          ['const pattern = /"/; void pattern; await import("./x.js");\n', false],
          ['const pattern = /"/; void pattern; import "./x.js";\n', false],
          ['import { a } from "node:fs"; const pattern = /"/; await import("node:path");\n', true],
        ]) {
          writeFileSync(source, text);
          const now = Date.now() / 1000;
          utimesSync(source, now - 60, now - 60);
          utimesSync(kept, now, now);
          assert.equal(await quickRunsKept([kept]), alone, text);
        }
      } finally {
        process.chdir(before);
      }
    } finally {
      rmSync(directory, { recursive: true, force: true });
      rmSync(calls, { force: true });
    }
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
        `\nnot run ${step} (over 60 s in all, 1 of 3 files): pnpm run --silent build:focused && RETAINED_FREEZE=all ` +
          `node tools/test-output-filter.mjs dist/tests/${over}\n`,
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

test("both runs run the test lists' test for a change to a module under tests/ but the fixtures, and --quick skips it for another change", () => {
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
        assert.equal(full.status, 1, full.stdout + full.stderr);
        assert.match(full.stdout, /^FAIL {2}test lists /mu);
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
    const named = result.stdout.split("\n").find((line) => line.startsWith("not run tool"));
    assert.doesNotMatch(named, /diagnostic-codes/u);
    // (an entry for one test of a file leaves the file in)
    assert.match(named, /dist\/tests\/runtime\/chain\/trace-inventory\.test\.js/u);
    // (a held test's own change can free it)
    writeFileSync(join(directory, "tests/runtime/chain/trace-inventory.test.ts"), "// edited\n");
    assert.match(
      quick("tests/runtime/chain/trace-inventory.test.ts").stdout,
      /^not run held tests the change frees /mu,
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
