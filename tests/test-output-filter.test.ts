import assert from "node:assert/strict";
import { spawn, spawnSync, type SpawnSyncOptions } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import {
  chmodSync,
  closeSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { REFUSED_SENTENCE, refusedExpression } from "./helpers/type-core/refused-marker.js";

const filterPath = resolve(process.cwd(), "tools/test-output-filter.mjs");
// (the fixtures' runs stay here on the LXC too, where a run of the whole suite would go through focused-run: as inside
// one focused-run started)
process.env.FOCUSED_RUN_INSIDE = "1";

/** The process groups `groupEnder` registered that their tests have not ended. */
const groups = new Set<number>();
const endGroup = (group: number) => {
  try {
    process.kill(-group, "SIGKILL");
  } catch {
    // No process is left in the group that this process may signal.
  }
};

// (installed before any test starts a group, so a signal that comes while one starts finds it registered)
if (process.platform !== "win32")
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const)
    process.once(signal, () => {
      for (const each of groups) endGroup(each);
      // (the listener has gone, so the signal now takes its default action)
      process.kill(process.pid, signal);
    });

/**
 * Returns the function that ends process group `group`. Until it runs, a signal that stops this file's process ends the
 * group too, which the signal's default action alone leaves running (#3941).
 */
function groupEnder(group: number): () => void {
  groups.add(group);
  return () => {
    groups.delete(group);
    endGroup(group);
  };
}

/**
 * Runs the filter on `fixtures`, or on the arguments `argumentsIn` gives for the fixtures' directory, with `variables`
 * added to its environment.
 */
function runFixtures(
  fixtures: Record<string, string>,
  fullOutput = false,
  argumentsIn?: (directory: string) => string[],
  variables: NodeJS.ProcessEnv = {},
) {
  const directory = mkdtempSync(resolve(tmpdir(), "test-output-filter-"));
  // the filter's own temporary folders, apart from everyone else's
  const temporary = resolve(directory, "tmp");
  mkdirSync(temporary);
  // (not a queue job's SX_OUT and SX_JOB, which change where the filter writes its cut lines and whether it refuses a
  // stale compiled file, when this runs in one; a case that needs them gives them)
  const { NODE_TEST_CONTEXT: _context, SX_OUT: _out, SX_JOB: _job, ...inherited } = process.env;
  const environment: NodeJS.ProcessEnv = {
    ...inherited,
    TMPDIR: temporary,
    TEMP: temporary,
    TMP: temporary,
    ...variables,
  };

  const fixturePaths = Object.entries(fixtures).map(([name, source]) => {
    const fixturePath = resolve(directory, name);
    writeFileSync(fixturePath, source);
    return fixturePath;
  });

  try {
    const result = spawnSync(
      process.execPath,
      [
        filterPath,
        ...(fullOutput ? ["--full-output"] : []),
        ...(argumentsIn?.(directory) ?? fixturePaths),
      ],
      { encoding: "utf8", env: environment },
    );
    return { ...result, leftover: readdirSync(temporary) };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

test("filter removes passing test lines and preserves Node's full summary", () => {
  const result = runFixtures({
    "passing.test.mjs": `
      import test from "node:test";
      test("first passing test", () => {});
      test("second passing test", () => {});
    `,
  });

  assert.equal(result.status, 0, result.stderr);
  assert.doesNotMatch(result.stdout, /✔|first passing test|second passing test/);
  assert.match(result.stdout, /ℹ tests 2/);
  assert.match(result.stdout, /ℹ suites 0/);
  assert.match(result.stdout, /ℹ pass 2/);
  assert.match(result.stdout, /ℹ fail 0/);
  assert.match(result.stdout, /ℹ cancelled 0/);
  assert.match(result.stdout, /ℹ skipped 0/);
  assert.match(result.stdout, /ℹ todo 0/);
  assert.match(result.stdout, /ℹ duration_ms \d+(?:\.\d+)?/);
});

test("full-output mode preserves passing test lines", () => {
  const result = runFixtures(
    {
      "passing.test.mjs": `
      import test from "node:test";
      test("visible passing test", () => {});
    `,
    },
    true,
  );

  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /✔ visible passing test/);
});

test("--help or -h prints the usage and runs no test, a named file's neither", () => {
  for (const help of ["--help", "-h"]) {
    const result = runFixtures(
      { "ran.test.mjs": 'throw new Error("ran");\n' },
      true,
      (directory) => [help, resolve(directory, "ran.test.mjs")],
    );
    assert.deepEqual([result.status, result.stderr], [0, ""], help);
    assert.match(result.stdout, /^Usage: node tools\/test-output-filter\.mjs /m, help);
    assert.doesNotMatch(result.stdout, /ran|ℹ/, help);
  }
});

test("TEST_FULL_OUTPUT=1 gives full output, and the tests it runs do not inherit it", () => {
  // (a test that runs the filter itself, as this file does, would otherwise get full output where it expects compact)
  const result = runFixtures(
    {
      "inherits.test.mjs": `import assert from "node:assert/strict";
       import test from "node:test";
       test("visible passing test", () => assert.equal(process.env.TEST_FULL_OUTPUT, undefined));`,
    },
    false,
    undefined,
    { TEST_FULL_OUTPUT: "1" },
  );

  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
  assert.match(result.stdout, /✔ visible passing test/);
});

test("filter preserves failures, stacks, the summary, and the exit code", () => {
  const padding = "x".repeat(800);
  const module = `function fail() {\n  throw new Error('fixture error');\n}\nfail();\n// ${padding}`;
  const url = `data:text/javascript,${encodeURIComponent(module)}`;
  const fixtures = {
    "mixed.test.mjs": `
      import assert from "node:assert/strict";
      import test from "node:test";
      test("passing test stays hidden", () => {});
      test("failing test stays visible", async () => {
        await assert.rejects(import(${JSON.stringify(url)}), /wrong error/);
      });
    `,
  };

  const result = runFixtures(fixtures);
  assert.equal(result.status, 1, result.stderr);
  assert.doesNotMatch(result.stdout, /✔|passing test stays hidden/);
  assert.match(result.stdout, /✖ failing test stays visible/);
  assert.match(result.stdout, /AssertionError/);
  assert.match(result.stdout, /^\s+at .*mixed\.test\.mjs:\d+:\d+/mu);
  assert.match(result.stdout, /Error: fixture error/);
  const shortened = `data:text/javascript,… (${url.length.toLocaleString("en-US")} characters)`;
  assert.ok(result.stdout.includes(`at fail (${shortened}:2:9)`));
  assert.ok(!result.stdout.includes(padding));
  assert.match(result.stdout, /ℹ tests 2/);
  assert.match(result.stdout, /ℹ pass 1/);
  assert.match(result.stdout, /ℹ fail 1/);

  const full = runFixtures(fixtures, true);
  assert.equal(full.status, 1, full.stderr);
  assert.ok(full.stdout.includes(url));
});

test("a diagnostic line over 2,000 bytes is cut, whole in a file a failing run names, or with full output", () => {
  // 2,001 bytes, 9 before 996 two-byte characters: the cut keeps 95 of them, 199 of its 200 bytes, and cuts 1,802
  const long = `wide ${"é".repeat(996)}`;
  const fixture = (failing: boolean) => ({
    "long.test.mjs": `
      import test from "node:test";
      test("prints a long diagnostic", (t) => t.diagnostic(${JSON.stringify(long)}));
      test("prints one of 2,000 bytes", (t) => t.diagnostic(${JSON.stringify("é".repeat(998))}));
      ${failing ? 'test("fails", () => { throw new Error("fixture error"); });' : ""}
    `,
  });
  const cut = `ℹ wide ${"é".repeat(95)}… (test-output-filter: 1,802 bytes cut; `;

  const passing = runFixtures(fixture(false));
  assert.equal(passing.status, 0, passing.stderr);
  assert.ok(passing.stdout.includes(cut), passing.stdout);
  assert.ok(!passing.stdout.includes(long));
  assert.ok(passing.stdout.includes(`ℹ ${"é".repeat(998)}\n`));

  // (a temporary folder of the test's own, which keeps the named file after the run)
  const kept = mkdtempSync(resolve(tmpdir(), "test-output-filter-kept-"));
  try {
    const failing = runFixtures(fixture(true), false, undefined, {
      TMPDIR: kept,
      TEMP: kept,
      TMP: kept,
    });
    assert.equal(failing.status, 1, failing.stderr);
    assert.ok(failing.stdout.includes(cut));
    assert.ok(!failing.stdout.includes(long), failing.stdout);
    const named =
      /the lines it cut are whole in (.+)\nℹ .*long\.test\.mjs: 2 passed, 1 failed/u.exec(
        failing.stdout,
      );
    assert.ok(named?.[1], failing.stdout);
    assert.equal(readFileSync(named[1], "utf8"), `ℹ ${long}\n`);

    // in a queue job, under the folder the queue copies back, named as the job's
    const job = runFixtures(fixture(true), false, undefined, { SX_OUT: kept, SX_JOB: "j1" });
    const inJob =
      /whole in the job's out\/(.+) \(sx-job log j1 --file (.+), its last 50 lines\)\n/u.exec(
        job.stdout,
      );
    assert.ok(inJob?.[1] && inJob[2] === inJob[1], job.stdout);
    assert.equal(readFileSync(resolve(kept, inJob[1]), "utf8"), `ℹ ${long}\n`);
  } finally {
    rmSync(kept, { recursive: true, force: true });
  }

  const full = runFixtures(fixture(false), true);
  assert.equal(full.status, 0, full.stderr);
  assert.ok(full.stdout.includes(`ℹ ${long}\n`));
});

test("filter leaves skipped output and todo totals untouched", () => {
  const result = runFixtures({
    "pending.test.mjs": `
      import test from "node:test";
      test.skip("skipped test", () => {});
      test.todo("todo test");
    `,
  });

  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /skipped test/);
  assert.match(result.stdout, /ℹ skipped 1/);
  assert.match(result.stdout, /ℹ todo 1/);
});

test("compact output ends with each named file's counts, after Node's own output, and only in compact mode", () => {
  // `COUNTED_FAMILY`'s: suites alone, no test; and a process that ends before its test reports
  const fixtures = {
    "counted.test.mjs": COUNTED_FAMILY["counted.test.mjs"]!,
    "suites.test.mjs": COUNTED_FAMILY["suites-alone.test.mjs"]!,
    "silent.test.mjs": COUNTED_FAMILY["silent.test.mjs"]!,
  };
  // (what each line counts is the next test's)
  const compact = runFixtures(fixtures);
  assert.equal(compact.status, 1, compact.stderr);
  assert.doesNotMatch(compact.stdout, /first row|second row/);
  assert.match(
    compact.stdout,
    /^ℹ \S*counted\.test\.mjs: 2 passed, 1 failed, 1 cancelled, 1 skipped, 1 todo$/mu,
  );
  // a run with a failing test removes the counts' folder
  assert.deepEqual(compact.leftover, []);
  // after Node's own output: the summary and the failures
  assert.match(compact.stdout, /failing test[\s\S]*\nℹ \S*counted\.test\.mjs: /u);
  // a file that ran no test fails the run, a suite alone included, and its line says so; NODE_OPTIONS without a
  // selection's name changes nothing
  for (const [name, variables] of [
    ["suites.test.mjs", {}],
    ["silent.test.mjs", {}],
    ["silent.test.mjs", { NODE_OPTIONS: "--title=label --no-warnings" }],
  ] as const) {
    const none = runFixtures(fixtures, false, (directory) => [resolve(directory, name)], variables);
    assert.equal(none.status, 1, `${name}: ${none.stdout}${none.stderr}`);
    assert.match(
      none.stdout,
      new RegExp(
        `^ℹ \\S*${name.replace(".", "\\.")}: 0 passed; it ran no test, which fails the run$`,
        "mu",
      ),
    );
  }
  // a selection that matches no test runs none, which its line says and the exit does not: a name or skip pattern, or
  // --test-only, in each spelling Node takes, or in NODE_OPTIONS
  for (const [selection, variables] of [
    [["--test-name-pattern=no such test"], {}],
    [["--test-skip-pattern", "."], {}],
    [["--test_name_pattern=nosuch"], {}],
    [["--test-skip_pattern", "."], {}],
    [["--test-only"], {}],
    [[], { NODE_OPTIONS: "--test-name-pattern=nosuch" }],
    // (anywhere in NODE_OPTIONS, quoted or not)
    [[], { NODE_OPTIONS: '"--test-name-pattern=no such test"' }],
  ] as const) {
    const unmatched = runFixtures(
      fixtures,
      false,
      (directory) => [...selection, resolve(directory, "counted.test.mjs")],
      variables,
    );
    assert.equal(
      unmatched.status,
      0,
      `${selection.join(" ")}: ${unmatched.stdout}${unmatched.stderr}`,
    );
    assert.match(
      unmatched.stdout,
      /^ℹ \S*counted\.test\.mjs: 0 passed; the selection matched no test in it$/mu,
      selection.join(" "),
    );
    // and so does one that passes
    assert.deepEqual(unmatched.leftover, []);
  }
  // a shard past the number of files holds none: the line says so, as an exit of 0 there may be an automatic split's
  for (const [shards, line] of [
    [
      // (Node reads the last one given)
      ["1/4", "4/4"],
      "shard 4/4 is empty: it holds none of the 3 test files, and NO TEST RAN; give --test-shard=i/N with N at most 3",
    ],
    [["4/4", "1/4"], null],
  ] as const) {
    const sharded = runFixtures(
      { ...fixtures, "suites.test.mjs": "", "silent.test.mjs": "" },
      false,
      (directory) => [
        ...shards.map((shard) => `--test-shard=${shard}`),
        ...Object.keys(fixtures).map((name) => resolve(directory, name)),
      ],
    );
    assert.equal(sharded.status, line === null ? 1 : 0, sharded.stdout);
    if (line === null) assert.doesNotMatch(sharded.stdout, /NO TEST RAN/);
    else assert.ok(sharded.stdout.endsWith(`\nℹ test-output-filter: ${line}\n`), sharded.stdout);
  }
  // full output names every test, and adds no counts
  const full = runFixtures(fixtures, true);
  assert.doesNotMatch(full.stdout, /^ℹ \S*\.test\.mjs: /mu);
});

/** `child`'s exit status, once it has closed. */
async function statusOf(child: ReturnType<typeof spawn>) {
  const [code]: unknown[] = await once(child, "close");
  return typeof code === "number" ? code : null;
}

test("wherever Node applies a selection given in NODE_OPTIONS, the filter reads one: Node itself decides each case", async () => {
  const directory = mkdtempSync(resolve(tmpdir(), "test-output-filter-"));
  try {
    // One test, which leaves a marker file when it runs: a selection Node applied leaves none.
    const file = resolve(directory, "one.test.mjs");
    writeFileSync(
      file,
      'import test from "node:test"; import { writeFileSync } from "node:fs"; test("real", () => writeFileSync(process.env.MARKER, ""));\n',
    );
    // Each selection option with a quote pair, or a backslash inside quotes, put into its name at three places, the
    // whole option quoted, and a quote pair after it; after another option and one or two spaces. And round 3's three.
    const insert = [
      (option: string, at: number) => `${option.slice(0, at)}""${option.slice(at)}`,
      (option: string, at: number) =>
        `${option.slice(0, at)}"\\${option[at]}"${option.slice(at + 1)}`,
    ];
    const forms = ["--test-name-pattern=nosuch", "--test-skip-pattern=.", "--test-only"].flatMap(
      (option) => [
        ...[2, 7, 9].flatMap((at) => insert.map((put) => put(option, at))),
        `"${option}"`,
        `${option}""`,
      ],
    );
    const values = [
      ...forms.flatMap((form) => [`--no-warnings ${form}`, `--no-warnings  ${form}`]),
      '--test-"name"-pattern=missing',
      '"--test-na\\me-pattern=missing"',
      '--test-""only',
    ];
    const environment: NodeJS.ProcessEnv = { ...process.env };
    delete environment.NODE_TEST_CONTEXT;
    const results = await Promise.all(
      values.map(async (value, n) => {
        const marker = resolve(directory, `ran-${n}`);
        const env = { ...environment, NODE_OPTIONS: value, MARKER: marker };
        const node = await statusOf(
          spawn(process.execPath, ["--test", "--test-reporter=dot", file], {
            env,
            stdio: "ignore",
          }),
        );
        const applied = node === 0 && !existsSync(marker);
        const filter = await statusOf(
          spawn(process.execPath, [filterPath, file], { env, stdio: "ignore" }),
        );
        return { value, applied, filter };
      }),
    );
    // (the family is not vacuous: Node applies most of these)
    assert.ok(
      results.filter(({ applied }) => applied).length >= values.length / 2,
      JSON.stringify(results),
    );
    for (const { value, applied, filter } of results)
      if (applied)
        assert.equal(
          filter,
          0,
          `NODE_OPTIONS=${value}: Node applied a selection, the filter failed the run`,
        );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

/**
 * The counting family: files whose tests node:test classes differently (nested subtests, suites, skip and todo by option
 * and by call, a timeout, a cancelled child, a helper-registered test, a path with a space), and files that fail
 * outside their tests or run none. Each final review's probe file (#2357, round 7) as it wrote it, and the earlier
 * fixtures of this file's counts.
 */
const COUNTED_FAMILY: Readonly<Record<string, string>> = {
  "deep.test.mjs":
    "import test from 'node:test'; test('one', async t=>{await t.test('two',async t=>{await t.test('three',async t=>{await t.test('four',()=>{});});});});\n",
  "empty.test.mjs": "export const noTests=true;\n",
  "exit-code.test.mjs":
    "import test,{after} from 'node:test'; test('passed',()=>{}); after(()=>{process.exitCode=7;});\n",
  "failing.test.mjs":
    "import test from 'node:test';test('fail',()=>{throw Error('expected failure')});\n",
  "flags.test.mjs":
    "import test from 'node:test'; test('skip option',{skip:true},()=>{throw Error('never')}); test('skip call pass',t=>t.skip()); test('skip call fail',t=>{t.skip();throw Error('skip fail')}); test('todo option pass',{todo:true},()=>{}); test('todo option fail',{todo:true},()=>{throw Error('todo fail')}); test('todo call pass',t=>t.todo()); test('todo call fail',t=>{t.todo();throw Error('todo fail')}); test('false flags',{skip:false,todo:false},()=>{}); test('skip and todo',{skip:true,todo:true},()=>{});\n",
  "helper.mjs": "import test from 'node:test'; test('registered in helper',()=>{});\n",
  "imported.test.mjs": "import './helper.mjs';\n",
  "parent.test.mjs":
    "import test from 'node:test'; test('parent',t=>{t.test('cancelled child',()=>new Promise(r=>setTimeout(r,150)));throw Error('parent ends');});\n",
  "passing.test.mjs": "import test from 'node:test';test('pass',()=>{});\n",
  "shared-a.test.mjs": "import './helper.mjs'; import test from 'node:test'; test('a',()=>{});\n",
  "shared-b.test.mjs": "import './helper.mjs'; import test from 'node:test'; test('b',()=>{});\n",
  "space name.test.mjs": "import test from 'node:test';test('space',()=>{});\n",
  "suites.test.mjs":
    "import {describe,it} from 'node:test'; describe('outer',()=>{describe('inner',()=>{it('row1',()=>{});it('row2',()=>{});});describe('empty',()=>{});});\n",
  "throws.test.mjs": "throw Error('load failed');\n",
  "timeout.test.mjs":
    "import test from 'node:test'; test('timeout',{timeout:30},()=>new Promise(r=>setTimeout(r,150)));\n",
  "counted.test.mjs": `
    import assert from "node:assert/strict";
    import test, { describe, it } from "node:test";
    describe("a family", () => {
      it("first row", () => {});
      it("second row", () => {});
    });
    test("failing test", () => assert.equal(1, 2));
    test("timed out test", { timeout: 10 }, () => new Promise(() => setTimeout(() => {}, 100)));
    test.skip("skipped test", () => {});
    test.todo("todo test");
  `,
  "suites-alone.test.mjs": `import { describe } from "node:test"; describe("an empty family", () => {});`,
  // its process ends before its test reports
  "silent.test.mjs": `import test from "node:test"; test("never reported", () => process.exit(0));`,
};

/** A reporter that prints the file's own result, `passed` or `failed`, when node:test reports one. */
const OWN_RESULT_REPORTER = `export default async function* (source) {
  for await (const { type, data } of source)
    if ((type === "test:pass" || type === "test:fail") && data.entryFile === undefined && data.nesting === 0)
      yield type === "test:pass" ? "passed\\n" : "failed\\n";
}
`;

/** What `node --test` gives for `file` run alone: its spec totals, and the file's own result, if it reports one. */
async function nodeAlone(directory: string, file: string, reporter: string) {
  const environment: NodeJS.ProcessEnv = { ...process.env };
  delete environment.NODE_TEST_CONTEXT;
  const child = spawn(
    process.execPath,
    [
      "--test",
      "--test-reporter=spec",
      "--test-reporter-destination=stdout",
      `--test-reporter=${pathToFileURL(reporter).href}`,
      "--test-reporter-destination=stderr",
      file,
    ],
    { cwd: directory, env: environment, stdio: ["ignore", "pipe", "pipe"] },
  );
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8").on("data", (chunk: string) => (stdout += chunk));
  child.stderr.setEncoding("utf8").on("data", (chunk: string) => (stderr += chunk));
  await once(child, "close");
  const total = (name: string) =>
    Number(new RegExp(`^ℹ ${name} (\\d+)$`, "mu").exec(stdout)?.[1] ?? NaN);
  return {
    tests: total("tests"),
    passed: total("pass"),
    failed: total("fail"),
    cancelled: total("cancelled"),
    skipped: total("skipped"),
    todo: total("todo"),
    own: /^(passed|failed)$/mu.exec(stderr)?.[1] ?? null,
  };
}

test("each file's line, with the file's own result, reconciles with node:test's totals for that file run alone", async () => {
  const directory = mkdtempSync(resolve(tmpdir(), "test-output-filter-"));
  try {
    for (const [name, source] of Object.entries(COUNTED_FAMILY))
      writeFileSync(resolve(directory, name), source);
    const reporter = resolve(directory, "own-result-reporter.mjs");
    writeFileSync(reporter, OWN_RESULT_REPORTER);
    const files = Object.keys(COUNTED_FAMILY).filter((name) => name.endsWith(".test.mjs"));
    const environment: NodeJS.ProcessEnv = { ...process.env };
    delete environment.NODE_TEST_CONTEXT;
    const filtered = spawnSync(process.execPath, [filterPath, ...files], {
      cwd: directory,
      encoding: "utf8",
      env: environment,
    });
    const alone = await Promise.all(files.map((file) => nodeAlone(directory, file, reporter)));
    for (const [index, file] of files.entries()) {
      const node = alone[index]!;
      // the file's line by its name as written, then its counts
      const prefix = `ℹ ${file}: `;
      const lines = filtered.stdout.split("\n").filter((each) => each.startsWith(prefix));
      assert.equal(lines.length, 1, `${file}: one line\n${filtered.stdout}`);
      const line =
        /^(\d+) passed(?:, (\d+) failed)?(?:, (\d+) cancelled)?(?:, (\d+) skipped)?(?:, (\d+) todo)?(; the file failed outside any test)?(; it ran no test, which fails the run)?$/u.exec(
          lines[0]!.slice(prefix.length),
        );
      assert.ok(line, `${file}: its counts\n${lines[0]}`);
      const [passed, failed, cancelled, skipped, todo] = line
        .slice(1, 6)
        .map((count) => Number(count ?? 0));
      // (said exactly where the file ran no test and did not fail outside one)
      assert.equal(
        line[7] !== undefined,
        passed! + failed! + cancelled! + skipped! + todo! === 0 && line[6] === undefined,
        `${file}: ran no test\n${lines[0]}`,
      );
      const own = line[6] === undefined ? (node.own === "passed" ? "passed" : null) : "failed";
      assert.deepEqual(
        {
          tests: passed! + failed! + cancelled! + skipped! + todo! + (own === null ? 0 : 1),
          passed: passed! + (own === "passed" ? 1 : 0),
          failed: failed! + (own === "failed" ? 1 : 0),
          cancelled,
          skipped,
          todo,
          own,
        },
        node,
        file,
      );
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("filter refuses a path that matches no test file before Node runs any", () => {
  const fixtures = {
    "passing.test.mjs": `
      import test from "node:test";
      test("passing test", () => {});
    `,
  };
  const misspelled = runFixtures(fixtures, false, (directory) => [
    resolve(directory, "passing.test.mjs"),
    resolve(directory, "pasing.test.mjs"),
  ]);
  assert.equal(misspelled.status, 1, misspelled.stderr);
  assert.match(misspelled.stderr, /no test file matches '.*pasing\.test\.mjs'/);
  assert.doesNotMatch(misspelled.stdout, /ℹ tests/);

  // Node matches path arguments as globs, so a quoted pattern that matches runs its files.
  const pattern = runFixtures(fixtures, false, (directory) => [
    resolve(directory, "pass*.test.mjs"),
  ]);
  assert.equal(pattern.status, 0, pattern.stderr);
  assert.match(pattern.stdout, /ℹ pass 1/);

  // The value of a Node option given without `=` is not a path.
  const option = runFixtures(fixtures, false, (directory) => [
    "--test-name-pattern",
    "passing test",
    resolve(directory, "passing.test.mjs"),
  ]);
  assert.equal(option.status, 0, option.stderr);
  assert.match(option.stdout, /ℹ pass 1/);

  // A missing path counts after an option that takes no value (`tools/test-runner/test-arguments.test.mjs` covers each
  // option).
  const missing = runFixtures(fixtures, false, (directory) => [
    "--test-only",
    resolve(directory, "missing.test.mjs"),
    resolve(directory, "passing.test.mjs"),
  ]);
  assert.equal(missing.status, 1, missing.stderr);
  assert.match(missing.stderr, /no test file matches '.*missing\.test\.mjs'/);
  assert.doesNotMatch(missing.stdout, /ℹ tests/);
  // An option after the first path, where Node reads it as a path, is refused as misplaced (#5375).
  const misplaced = runFixtures(fixtures, false, (directory) => [
    resolve(directory, "passing.test.mjs"),
    "--test-name-pattern",
    "passing test",
  ]);
  assert.equal(misplaced.status, 1, misplaced.stderr);
  assert.match(misplaced.stderr, /'--test-name-pattern' comes after a test path/);
  assert.doesNotMatch(misplaced.stdout, /ℹ tests/);
  // An option the filter does not know is refused, since it cannot tell whether the next argument is its value.
  const unknown = runFixtures(fixtures, false, (directory) => [
    "--test-unknown",
    resolve(directory, "passing.test.mjs"),
  ]);
  assert.equal(unknown.status, 1, unknown.stderr);
  assert.match(unknown.stderr, /'--test-unknown' is not an option it knows/);
});

test("filter refuses a named compiled test file older than its source, unless a TypeScript build started after it or in a queue job", () => {
  const passing = `import test from "node:test";\ntest("passing test", () => {});\n`;
  // (modification times in seconds: the source's, the compiled file's, and the last build's start, if any)
  const run = (source: number, compiled: number, started?: number, variables = {}) =>
    runFixtures(
      {},
      false,
      (directory) => {
        mkdirSync(resolve(directory, "dist/tests"), { recursive: true });
        mkdirSync(resolve(directory, "tests"));
        const times: Array<[string, number | undefined]> = [
          ["tests/a.test.ts", source],
          ["dist/tests/a.test.js", compiled],
          ["dist/typescript-build-started", started],
        ];
        for (const [file, time] of times) {
          if (time === undefined) continue;
          writeFileSync(resolve(directory, file), passing);
          utimesSync(resolve(directory, file), time, time);
        }
        return [resolve(directory, "dist/tests/a.test.js")];
      },
      variables,
    );
  for (const started of [undefined, 1_500_000_000]) {
    const stale = run(1_600_000_000, 1_400_000_000, started);
    assert.equal(stale.status, 1, stale.stderr);
    assert.match(
      stale.stderr,
      /a\.test\.js is older than its source, \S*tests\/a\.test\.ts\.\n.*`pnpm run build:focused` brings it up to date/,
    );
    assert.doesNotMatch(stale.stdout, /ℹ tests/);
  }
  for (const [source, compiled, started] of [
    [1_400_000_000, 1_600_000_000],
    [1_600_000_000, 1_400_000_000, 1_700_000_000],
  ] as const) {
    const current = run(source, compiled, started);
    assert.equal(current.status, 0, current.stderr);
    assert.match(current.stdout, /ℹ pass 1/);
  }
  const queued = run(1_600_000_000, 1_400_000_000, undefined, { SX_JOB: "7" });
  assert.equal(queued.status, 0, queued.stderr);
  assert.match(queued.stdout, /ℹ pass 1/);
  // A folder whose name ends in `.js` is no compiled file, and runs as before.
  const folder = runFixtures({}, true, (directory) => {
    mkdirSync(resolve(directory, "dist/tests/folder.js"), { recursive: true });
    writeFileSync(resolve(directory, "dist/tests/folder.js/a.test.mjs"), passing);
    return [resolve(directory, "dist/tests/folder.js")];
  });
  assert.equal(folder.status, 0, folder.stderr);
  assert.match(folder.stdout, /ℹ pass 1/);
});

test("the full suite's runner refuses a test runner option given to its Node instead of ignoring it", () => {
  const directory = mkdtempSync(resolve(tmpdir(), "test-output-filter-"));
  try {
    const testFile = resolve(directory, "passing.test.mjs");
    writeFileSync(testFile, 'import test from "node:test";\ntest("passing test", () => {});\n');
    const runner = resolve(process.cwd(), "tools/test-runner/run-test-files.mjs");
    const environment = { ...process.env };
    delete environment.NODE_TEST_CONTEXT;
    // Representative test runner options (concurrency, selection, a boolean, an experimental one, the switch itself),
    // each in representative spellings Node reads: all `-` or all `_` in its name, its value after `=` or as the next
    // argument, and negated with `--no-`.
    const options: [name: string, value: string | null][] = [
      ["test-concurrency", "1"],
      ["test-name-pattern", "NO_MATCH"],
      ["test-only", null],
      ["experimental-test-coverage", null],
      ["test", null],
    ];
    const spellings: [spelling: string, args: (name: string, value: string | null) => string[]][] =
      [
        ["as named", (name, value) => (value === null ? [`--${name}`] : [`--${name}=${value}`])],
        ["separated", (name, value) => (value === null ? [`--${name}`] : [`--${name}`, value])],
        ["negated", (name) => [`--no-${name}`]],
      ];
    const refusedOptions = new Set<string>();
    for (const [name, value] of options) {
      const separators = name.includes("-") ? ["-", "_"] : ["-"];
      for (const [spelling, args] of spellings) {
        if (value === null && spelling === "separated") continue;
        for (const separator of separators) {
          const option = args(name.replaceAll("-", separator), value);
          const label = `${name} ${spelling} with ${separator}: ${option.join(" ")}`;
          // Only a spelling the running Node accepts can reach the runner; Node refuses the others itself.
          if (
            spawnSync(process.execPath, [...option, "--eval", "0"], { env: environment }).status !==
            0
          )
            continue;
          const refused = spawnSync(process.execPath, [...option, runner, testFile], {
            encoding: "utf8",
            env: environment,
          });
          assert.equal(refused.status, 1, `${label}: ${refused.stderr}`);
          assert.match(
            refused.stderr,
            /runs \d+ files at once, as `node --test` does by default or fewer under a memory limit, and takes no test runner option/,
            label,
          );
          assert.doesNotMatch(refused.stdout, /ℹ tests/, label);
          refusedOptions.add(option.join(" "));
        }
      }
    }
    // Among them, the spellings that once passed this runner, one with no test at all.
    for (const option of [
      "--test_name_pattern=NO_MATCH",
      "--test_concurrency=1",
      "--no-test-only",
      "--no-experimental-test-coverage",
    ])
      assert.ok(refusedOptions.has(option), option);
    const runs = spawnSync(process.execPath, [runner, testFile], {
      encoding: "utf8",
      env: environment,
    });
    assert.equal(runs.status, 0, runs.stderr);
    assert.match(runs.stdout, /ℹ pass 1/);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("filter refuses a pattern whose only matches are in a node_modules folder, which Node leaves out", () => {
  const directory = mkdtempSync(resolve(tmpdir(), "test-output-filter-"));
  const environment = { ...process.env };
  delete environment.NODE_TEST_CONTEXT;
  const source = `
    import test from "node:test";
    test("passing test", () => {});
  `;
  mkdirSync(resolve(directory, "node_modules"));
  mkdirSync(resolve(directory, "tests"));
  writeFileSync(resolve(directory, "node_modules/vendored.test.mjs"), source);
  writeFileSync(resolve(directory, "tests/own.test.mjs"), source);
  const filter = (pattern: string) =>
    spawnSync(process.execPath, [filterPath, pattern], {
      cwd: directory,
      encoding: "utf8",
      env: environment,
    });
  try {
    const vendored = filter("node_modules/*.test.mjs");
    assert.equal(vendored.status, 1, vendored.stderr);
    assert.match(vendored.stderr, /no test file matches 'node_modules\/\*\.test\.mjs'/);
    assert.doesNotMatch(vendored.stdout, /ℹ tests/);

    // A pattern that also matches a file outside node_modules runs that file, as Node does.
    const both = filter("*/*.test.mjs");
    assert.equal(both.status, 0, both.stderr);
    assert.match(both.stdout, /ℹ tests 1/);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("the full suite runs every file once, each in its own process, with the costly files first", async () => {
  // EVIDENCE: tools/test-runner/costly-test-files.mjs exports `costlyTestFiles` as an array of file names, as the filter reads it.
  const { costlyTestFiles } = (await import(
    pathToFileURL(resolve(process.cwd(), "tools/test-runner/costly-test-files.mjs")).href
  )) as { costlyTestFiles: string[] };
  // (two of one base name: each is a file of its own)
  const files = [...costlyTestFiles.slice(0, 8), "a.test.js", "folder/a.test.js", "z.test.js"];
  const directory = mkdtempSync(resolve(tmpdir(), "test-output-filter-"));
  const environment = { ...process.env };
  delete environment.NODE_TEST_CONTEXT;
  mkdirSync(resolve(directory, "dist/tests"), { recursive: true });
  for (const file of files) {
    // (a costly file's name is its path under dist/tests/, in a folder for most)
    mkdirSync(dirname(resolve(directory, "dist/tests", file)), { recursive: true });
    // A file that ran in the process of another would find its mark.
    writeFileSync(
      resolve(directory, "dist/tests", file),
      `const assert = require("node:assert/strict");
       assert.equal(globalThis.testFile, undefined);
       globalThis.testFile = ${JSON.stringify(file)};
       require("node:test")(${JSON.stringify(file)}, () => {
         ${file === "z.test.js" ? 'assert.fail("deliberate failure");' : ""}
       });`,
    );
  }
  try {
    const result = spawnSync(process.execPath, [filterPath, "--full-output"], {
      cwd: directory,
      encoding: "utf8",
      env: environment,
    });

    assert.equal(result.status, 1, result.stderr);
    // Node reports the files in the order the runner starts them, whichever ends first.
    const results = result.stdout.slice(0, result.stdout.indexOf("ℹ tests"));
    assert.deepEqual(
      [...results.matchAll(/^([✔✖] \S+) \(/gmu)].map((match) => match[1]),
      files.map((file) => `${file === "z.test.js" ? "✖" : "✔"} ${file}`),
    );
    // (the whole table, given to a `node:test` that starts no file and prints what it was given)
    const all = [...costlyTestFiles, "a.test.js", "folder/a.test.js", "z.test.js"];
    for (const file of all) {
      mkdirSync(dirname(resolve(directory, "dist/tests", file)), { recursive: true });
      writeFileSync(resolve(directory, "dist/tests", file), "");
    }
    const recorder =
      'import { Readable } from "node:stream"; export const run = ({ files, isolation }) => ' +
      '{ console.log("given " + JSON.stringify([isolation, ...files])); return Readable.from([]); };';
    const preload = resolve(directory, "recorder.mjs");
    writeFileSync(
      preload,
      `import { registerHooks } from "node:module";
       registerHooks({ resolve: (name, context, next) =>
         name === "node:test" && context.parentURL?.endsWith("/run-test-files.mjs")
           ? { url: ${JSON.stringify(`data:text/javascript,${encodeURIComponent(recorder)}`)}, shortCircuit: true }
           : next(name, context) });`,
    );
    const given = spawnSync(process.execPath, [filterPath, "--full-output"], {
      cwd: directory,
      encoding: "utf8",
      env: {
        ...environment,
        NODE_OPTIONS:
          `${environment.NODE_OPTIONS ?? ""} --import=${pathToFileURL(preload).href}`.trim(),
      },
    });
    assert.deepEqual(JSON.parse(/^given (.*)$/mu.exec(given.stdout)?.[1] ?? "null"), [
      "process",
      ...all.map((file) => `dist/tests/${file}`),
    ]);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("the full suite fails on a file whose process ended before its tests were done, and names it (#2154)", () => {
  const directory = mkdtempSync(resolve(tmpdir(), "test-output-filter-"));
  // (with the seconds file CI keeps, which names each failed file for a red integration run's report)
  const seconds = resolve(directory, "seconds.json");
  // (and as in a queue job on this tree, whose results name each file the run was given, #8135)
  const environment: NodeJS.ProcessEnv = {
    ...process.env,
    TEST_FILE_SECONDS: seconds,
    SX_OUT: directory,
    SX_CHECKOUT: directory,
  };
  delete environment.NODE_TEST_CONTEXT;
  mkdirSync(resolve(directory, "dist/tests"), { recursive: true });
  // Each of these reports a test of its own: one named by its file's path, one a helper registers, one importing another
  // test file, whose results are the importer's only (#2155's round 1).
  const files: Record<string, string> = {
    // (a suite that a test itself runs would else write over the job's list)
    "a.test.js": `require("node:test")("a", () => require("node:assert").equal(process.env.TEST_FILES_NAMED, undefined));`,
    "named.test.js": `require("node:test")(__filename, () => {});`,
    "helper.js": `module.exports = () => require("node:test")("from a helper", () => {});`,
    "helped.test.js": `require("./helper.js")();`,
    "importer.test.js": `require("./imported.test.js"); require("node:test")("importer", () => {});`,
    "imported.test.js": `require("node:test")("imported", () => {});`,
    // (a test registered from a microtask: node:test reports it with its entry file but no source location)
    "deferred.test.js": `queueMicrotask(require("node:test").bind(null, "deferred", () => {}));`,
    "todo.test.js": `require("node:test").todo("a failing todo", () => { throw new Error("not yet"); });`,
  };
  for (const [file, source] of Object.entries(files))
    writeFileSync(resolve(directory, "dist/tests", file), source);
  const run = (...shard: string[]) =>
    spawnSync(process.execPath, [filterPath, "--full-output", ...shard], {
      cwd: directory,
      encoding: "utf8",
      env: environment,
    });
  const early = "did not run all its tests";
  const namedFiles = (name = "test-files.txt") =>
    readFileSync(resolve(directory, name), "utf8").split("\n").filter(Boolean).sort();
  const passed = Object.keys(files)
    .filter((file) => file.endsWith(".test.js"))
    .map((file) => `dist/tests/${file}\tpassed`);
  try {
    const alone = run();
    assert.equal(alone.status, 0, alone.stderr);
    assert.ok(!alone.stderr.includes(early), alone.stderr);
    assert.deepEqual(namedFiles(), [...passed].sort());
    // (one in another folder than the job's tree, as a test's own, leaves the job's list alone)
    rmSync(resolve(directory, "test-files.txt"));
    environment.SX_CHECKOUT = tmpdir();
    assert.equal(run().status, 0);
    assert.equal(existsSync(resolve(directory, "test-files.txt")), false);
    environment.SX_CHECKOUT = directory;
    // (a shard names its own files, under its own name)
    assert.deepEqual(
      [1, 2].map((index) => run(`--shard=${index}/2:even`).status),
      [0, 0],
    );
    const shards = [1, 2].map((index) => namedFiles(`test-files-${index}-of-2.txt`));
    assert.ok(
      shards.every((lines) => lines.length > 0),
      JSON.stringify(shards),
    );
    assert.deepEqual(shards.flat().sort(), [...passed].sort());
    // (its process ends before its test reports: `node:test` passes it as its file entry alone)
    writeFileSync(
      resolve(directory, "dist/tests/exit.test.js"),
      `require("node:test")("never reported", () => process.exit(0));`,
    );
    const beside = run();
    assert.equal(beside.status, 1, beside.stderr);
    assert.ok(beside.stderr.includes(`dist/tests/exit.test.js ${early}`), beside.stderr);
    assert.equal(beside.stderr.split(early).length, 2, beside.stderr);
    assert.deepEqual(JSON.parse(readFileSync(seconds, "utf8")).failed, ["exit.test.js"]);
    assert.deepEqual(namedFiles(), [...passed, "dist/tests/exit.test.js\tfailed"].sort());
    // (its first test is reported before its process ends in the second: the third never runs)
    writeFileSync(
      resolve(directory, "dist/tests/exit.test.js"),
      `const test = require("node:test");
       const wait = () => new Promise((done) => setTimeout(done, 200));
       test("reported", wait);
       test("ends", () => wait().then(() => process.exit(0)));
       test("never run", () => { throw new Error("deliberate failure"); });`,
    );
    const halfway = run();
    assert.equal(halfway.status, 1, halfway.stderr);
    assert.match(halfway.stdout, /^✔ reported \(/mu);
    assert.ok(halfway.stderr.includes(`dist/tests/exit.test.js ${early}`), halfway.stderr);
    // (a file whose own process reports nothing is named though another file imports it and reports its test)
    writeFileSync(
      resolve(directory, "dist/tests/imported.test.js"),
      `if (require.main === module) process.exit(0); require("node:test")("imported", () => {});`,
    );
    const imported = run();
    assert.equal(imported.status, 1, imported.stderr);
    assert.ok(imported.stderr.includes(`dist/tests/imported.test.js ${early}`), imported.stderr);
    assert.match(beside.stdout, /^✔ a \(/mu);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

/** The issue the fixtures' own entries name. */
const FIXTURE_ISSUE = 9001;

/** The fixtures for `listed-outcomes.mjs`: each listed form with one outcome or more, by compiled path under `dist/tests/`. */
const LISTED_FIXTURES: Readonly<Record<string, string>> = {
  "listed/forms.test.js": `import test from "node:test";
test("passes", () => {});
test("fails", () => { throw new Error("a body's failure\\nits second line"); });
test("parent", async (t) => { await t.test("child", () => { throw new Error("a child's failure"); }); });
test("tears down", (t) => { t.after(() => { throw new Error("a teardown's failure"); }); });
test("not listed", () => {});
`,
  "listed/helper.js": `import test from "node:test";\nexport const register = (name) => test(name, () => {});\n`,
  "listed/helped.test.js": `import { register } from "./helper.js";\nregister("registered by a helper");\n`,
  "listed/hooked.test.js": `import test, { before } from "node:test";
before(async () => { await new Promise((resolve) => setImmediate(resolve)); throw new Error("a hook's failure"); });
test("after a hook", () => {});
`,
  "listed/whole.test.js": `import test from "node:test";
test("a whole file's pass", () => {});
test("a whole file's failure", () => { throw new Error("a whole file's failure"); });
`,
  "listed/whole-hooked.test.js": `import test, { beforeEach } from "node:test";
beforeEach(() => { throw new Error("a whole file's hook"); });
test("in a hooked whole file", () => {});
`,
  "listed/whole-loaded.test.js": `if (process.env.FIXTURE_BODY === "killed") process.kill(process.pid, "SIGKILL");
throw new Error("a whole file's load failure");
`,
};

/** The fixtures' entries, by source path, and the lines `TEASESCRIPT_LISTED=plain` gives for them. */
const LISTED_ENTRIES: readonly (readonly [string, string])[] = [
  ["tests/listed/forms.test.ts", "passes"],
  ["tests/listed/forms.test.ts", "fails"],
  ["tests/listed/forms.test.ts", "parent"],
  ["tests/listed/forms.test.ts", "tears down"],
  ["tests/listed/helped.test.ts", "registered by a helper"],
  ["tests/listed/hooked.test.ts", "after a hook"],
  ["tests/listed/whole.test.ts", "*"],
  ["tests/listed/whole-hooked.test.ts", "*"],
  ["tests/listed/whole-loaded.test.ts", "*"],
];
const LISTED_LINES = [
  "passes: tests/listed/forms.test.ts › passes",
  "fails: tests/listed/forms.test.ts › fails: a body's failure",
  "fails: tests/listed/forms.test.ts › parent: a child's failure",
  "fails in a hook: tests/listed/forms.test.ts › tears down: a teardown's failure",
  "passes: tests/listed/helped.test.ts › registered by a helper",
  "fails in a hook: tests/listed/hooked.test.ts › after a hook: a hook's failure",
  "passes: tests/listed/whole.test.ts › a whole file's pass",
  "fails: tests/listed/whole.test.ts › a whole file's failure: a whole file's failure",
  "fails in a hook: tests/listed/whole-hooked.test.ts › in a hooked whole file: a whole file's hook",
  "fails: tests/listed/whole-loaded.test.ts › (the file, outside its tests): test failed",
].map((line) => `listed #${FIXTURE_ISSUE} ${line}`);

/**
 * A built tree of `LISTED_ENTRIES` (`LISTED_FIXTURES`), the real list's first refused entry and two `expected-play.ts`
 * ones, through the real wrapper; it fails unless `FIXTURE_BODY=passes`. `refused` compiles `LISTED_SOURCES.screen` in
 * a listed subtest, `.answers`, and `.screen` at `whole-loaded`'s load; `rows`, `LISTED_ROWS`; `spawned`, `.screen` in
 * a child; `hooked`, `child`, `elsewhere` fail in an `after` hook, an unlisted subtest, after `ELSEWHERE`.
 */
function listedTree() {
  const directory = mkdtempSync(resolve(tmpdir(), "test-output-filter-listed-"));
  const listText = readFileSync("tests/helpers/core-refusals.ts", "utf8");
  const named = listText.slice(listText.indexOf("const LISTED")).replace(/^.*test: "\*".*$/gmu, "");
  const entryPattern = (path: string, kind = '(?:, kind: "differs")?') =>
    new RegExp(`\\{ file: (${path}), test: ("(?:[^"\\\\]|\\\\.)+"), issue: (\\d+)${kind} \\}`, "u");
  const [entry = "", file = "", name = "", issue = ""] =
    entryPattern('"[^"]+"', "").exec(named) ?? [];
  const plays = [
    ...named.matchAll(
      new RegExp(entryPattern('"tests/helpers/expected-play/expected-play.ts"').source, "gu"),
    ),
  ].slice(0, 2);
  const [[, , playName = "", playIssue = ""] = [], [, , skippedName = "", skippedIssue = ""] = []] =
    plays;
  const real = { file: String(JSON.parse(file)), name: String(JSON.parse(name)) };
  const compiled = (path: string) =>
    path.replace(/^tests\//u, "dist/tests/").replace(/\.ts$/u, ".js");
  const write = (path: string, text: string) => {
    mkdirSync(dirname(resolve(directory, path)), { recursive: true });
    writeFileSync(resolve(directory, path), text);
  };
  const head = listText.slice(0, listText.indexOf("\n", listText.indexOf("const LISTED")) + 1);
  const lines = LISTED_ENTRIES.map(
    ([path, test]) =>
      `  { file: ${JSON.stringify(path)}, test: ${JSON.stringify(test)}, issue: ${FIXTURE_ISSUE} },`,
  );
  write("tests/helpers/core-refusals.ts", `${head}  ${entry},\n${lines.join("\n")}\n];\n`);
  for (const [path, test] of LISTED_ENTRIES) if (test === "*") write(path, "");
  write("dist/package.json", `{"type": "module"}`);
  for (const [path, text] of Object.entries(LISTED_FIXTURES)) write(`dist/tests/${path}`, text);
  const refusals = pathToFileURL(resolve("dist/tests/helpers/core-refusals.js")).href;
  const compiler = pathToFileURL(resolve("dist/src/compiler.js")).href;
  const screen = JSON.stringify(LISTED_SOURCES.screen);
  write(
    "dist/tests/listed/whole-loaded.test.js",
    `if (process.env.FIXTURE_BODY === "refused") (await import(${JSON.stringify(compiler)})).compileSource(${screen});\n${LISTED_FIXTURES["listed/whole-loaded.test.js"]}`,
  );
  const realText =
    `import assert, { equal } from "node:assert/strict";\nimport { spawnSync } from "node:child_process";\nimport test from "node:test";\nimport { recordListedCompiles, skipping } from ${JSON.stringify(refusals)};\n` +
    `import { compileSource } from ${JSON.stringify(compiler)};\n` +
    `skipping(test, import.meta.url)(${JSON.stringify(real.name)}, async (t) => {\n` +
    `  if (process.env.FIXTURE_BODY === "passes") return;\n` +
    `  if (process.env.FIXTURE_BODY === "spawned")\n` +
    `    spawnSync(process.execPath, ["--input-type=module", "-e", ${JSON.stringify(`(await import(${JSON.stringify(compiler)})).compileSource(${screen});`)}]);\n` +
    `  if (process.env.FIXTURE_BODY === "slow child")\n` +
    `    equal(spawnSync(process.execPath, ["-e", "setTimeout(() => {}, 60_000)"], { timeout: 50 }).error, undefined);\n` +
    `  if (process.env.FIXTURE_BODY === "slow") {\n` +
    `    await t.test("slow subtest", { timeout: 50 }, () => new Promise((resolve) => setTimeout(resolve, 2000)));\n    return;\n  }\n` +
    `  if (process.env.FIXTURE_BODY === "hooked") {\n    t.after(() => assert.equal(1, 2));\n    return;\n  }\n` +
    `  if (process.env.FIXTURE_BODY === "elsewhere") {\n` +
    `    recordListedCompiles(() => [${JSON.stringify(ELSEWHERE)}]);\n` +
    `    equal(1, 2);\n    return;\n  }\n` +
    `  if (process.env.FIXTURE_BODY === "child") {\n` +
    `    await t.test("unlisted child", () => { recordListedCompiles(() => { console.log("compiles made"); return []; }); equal(1, 2); console.log("past the child's failure"); });\n    return;\n  }\n` +
    `  if (process.env.FIXTURE_BODY === "rows") {\n` +
    `    console.log("listed assertion details\\nlisted compile null");\n` +
    `    recordListedCompiles(() => { console.log("compiles made"); return []; });\n` +
    `    const [first, second, third, fourth] = ${JSON.stringify(LISTED_ROWS)};\n` +
    `    compileSource(first);\n    assert.equal(1, 1);\n` +
    `    compileSource(second);\n    equal("row", "the second");\n    console.log("past the failed assertion");\n` +
    `    compileSource(third);\n    console.log('listed assertion {"id":1}\\nlisted assertion {"id":1,"failed":"false"}');\n` +
    `    compileSource(fourth);\n    compileSource(second);\n    assert.ok(true);\n    return;\n` +
    `  }\n` +
    `  if (process.env.FIXTURE_BODY === "refused") {\n` +
    `    await t.test(${JSON.stringify(real.name)}, () => { compileSource(${screen}); });\n` +
    `    compileSource(${JSON.stringify(LISTED_SOURCES.answers)});\n` +
    `  }\n` +
    `  throw new Error("refused here");\n});\n`;
  write(compiled(real.file), realText);
  write(
    "dist/tests/helpers/expected-play/expected-play.js",
    `import test from "node:test";\nimport { skipping } from ${JSON.stringify(refusals)};\n` +
      `export const play = (name, options = {}) => skipping(test, import.meta.url)(name, options, () => { throw new Error("a play's failure"); });\n`,
  );
  write(
    "dist/tests/listed/plays.test.js",
    `import { play } from "../helpers/expected-play/expected-play.js";\nplay(${playName});\nplay(${skippedName}, { skip: true });\n`,
  );
  const {
    NODE_TEST_CONTEXT: _context,
    CI: _ci,
    TEASESCRIPT_LISTED: _listed,
    TEASESCRIPT_LISTED_FAILURES: _failures,
    TEASESCRIPT_LISTED_SINCE: _since,
    TEASESCRIPT_LISTED_CASES: _cases,
    ...inherited
  } = process.env;
  const run = (args: readonly string[], variables: NodeJS.ProcessEnv = {}) =>
    spawnSync(process.execPath, [filterPath, ...args], {
      cwd: directory,
      encoding: "utf8",
      env: { ...inherited, ...variables },
    });
  const files = [
    compiled(real.file),
    "dist/tests/listed/plays.test.js",
    ...Object.keys(LISTED_FIXTURES)
      .filter((path) => path.endsWith(".test.js"))
      .map((path) => `dist/tests/${path}`),
  ];
  const realLine = `listed #${issue} fails: ${real.file} › ${real.name}: refused here`;
  const playFile = "tests/helpers/expected-play/expected-play.ts";
  const playLines = [
    `listed #${playIssue} fails: ${playFile} › ${String(JSON.parse(playName))}: a play's failure`,
    `listed #${skippedIssue} is skipped: ${playFile} › ${String(JSON.parse(skippedName))}`,
  ];
  // (the line of the real fixture's failure, as a failing line names it)
  const throwLine = `${compiled(real.file)}:${realText.split("\n").findIndex((line) => line.includes("throw")) + 1}: throw new Error("refused here");`;
  // (the line of the rows' failing assertion)
  const rowLine = `${compiled(real.file)}:${realText.split("\n").findIndex((line) => line.includes('"the second"')) + 1}: equal("row", "the second");`;
  return {
    directory,
    run,
    real: compiled(real.file),
    files,
    realLine,
    playLines,
    play: { issue: playIssue, name: String(JSON.parse(playName)) },
    entry: { ...real, issue },
    throwLine,
    rowLine,
    inherited,
  };
}

/** The sources the real fixture compiles: one the candidate route's syntax screen refuses, one it refuses past it. */
const LISTED_SOURCES = {
  screen: `say ${refusedExpression()}\nexit\n`,
  answers: 'say findImages(where: "punishment" > "3")\nexit\n',
};

/**
 * The sources the real fixture compiles as rows under `FIXTURE_BODY=rows`; the third one's record, of characters of
 * three bytes, spans several of the 64 KiB chunks a test process's output comes to the runner in.
 */
const LISTED_ROWS = [
  'say "one"\nexit\n',
  'say "two"\nexit\n',
  `say "${"漢".repeat(100_000)}"\nexit\n`,
  'say "four"\nexit\n',
];

/** A compile the real fixture records as another process's under `FIXTURE_BODY=elsewhere`, as `records` gives it. */
const ELSEWHERE = {
  files: [{ path: "main.tease", source: 'say "${hostValue}"\nexit\n' }],
  globals: ["hostValue"],
  inputs: [{ globals: { hostValue: 2 } }, { globals: { hostValue: "text" } }],
};

/** The `listed …` lines of a run's output, sorted. */
const listedLines = (output: string) =>
  output
    .split("\n")
    .filter((line) => line.startsWith("listed #"))
    .sort();

/** The test files the queue reads in an output as ended without their results (`lost_test_files` in `sx-job-run`). */
const lostFiles = (output: string) =>
  [
    ...new Set(
      [...output.matchAll(/^✖ (\S+\.test\.js) \([0-9.]+ms\)\n {2}'test failed'$/gmu)].map(
        ([, file]) => file,
      ),
    ),
  ].sort();

test("unset, a listed test is skipped where it fails and fails where it passes, the full suite leaves the whole-file entries out, a run of one names its hold (#6187), and no outcome is printed", () => {
  const tree = listedTree();
  try {
    const passes = tree.run([tree.real], { FIXTURE_BODY: "passes" });
    assert.equal(passes.status, 1, passes.stdout + passes.stderr);
    assert.match(
      passes.stdout,
      /listed under #\d+ in tests\/helpers\/core-refusals\.ts but passes/u,
    );
    assert.doesNotMatch(passes.stdout, /held whole/u);
    const whole = "dist/tests/listed/whole.test.js";
    assert.match(
      tree.run([whole]).stdout,
      new RegExp(
        `^ℹ test-output-filter: ${whole} is held whole under #${FIXTURE_ISSUE} by tests/helpers/core-refusals\\.ts: the suite leaves it out, and it fails here until #${FIXTURE_ISSUE} lands$`,
        "mu",
      ),
    );
    const suite = tree.run([]);
    assert.match(suite.stdout, /skipped until #\d+ lands/u);
    assert.match(suite.stdout, /^left out 3 test files/mu);
    assert.doesNotMatch(suite.stdout, /a whole file's/u);
    assert.deepEqual(listedLines(passes.stdout + suite.stdout), []);
  } finally {
    rmSync(tree.directory, { recursive: true, force: true });
  }
});

test("TEASESCRIPT_LISTED=plain runs listed tests as plain tests, and the full suite and a run of named files print each one's outcome from Node's result, one a helper registers included, and show a whole-file entry's failure outside its tests as expected, not lost, unless a signal ended it (#6812)", () => {
  const tree = listedTree();
  const plain = { TEASESCRIPT_LISTED: "plain" };
  // (an unlisted file that fails outside its tests)
  const lost = "dist/tests/listed/lost.test.js";
  writeFileSync(resolve(tree.directory, lost), `throw new Error("an unlisted load failure");\n`);
  try {
    const suite = tree.run([], plain);
    const named = tree.run([...tree.files, lost], plain);
    for (const result of [suite, named]) {
      assert.equal(result.status, 1, result.stdout + result.stderr);
      assert.deepEqual(
        listedLines(result.stdout),
        [...LISTED_LINES, tree.realLine, ...tree.playLines].sort(),
      );
      assert.match(result.stdout, /^ {2}Error: refused here$/mu);
      assert.doesNotMatch(result.stdout, /skipped until/u);
      assert.deepEqual(lostFiles(result.stdout), [lost]);
      assert.match(
        result.stdout,
        new RegExp(
          `^✖ dist/tests/listed/whole-loaded\\.test\\.js \\([0-9.]+ms\\)\\n {2}'the list expects this file to fail outside its tests \\(listed #${FIXTURE_ISSUE}\\)'$`,
          "mu",
        ),
      );
    }
    assert.match(suite.stdout, /^runs 3 test files/mu);
    const killed = { ...plain, FIXTURE_BODY: "killed" };
    for (const args of [[], ["dist/tests/listed/whole-loaded.test.js"]])
      assert.ok(
        lostFiles(tree.run(args, killed).stdout).includes("dist/tests/listed/whole-loaded.test.js"),
      );
  } finally {
    rmSync(tree.directory, { recursive: true, force: true });
  }
});

test("TEASESCRIPT_LISTED=refusals prints below a failing listed test each refusal the candidate route gave it, its listed subtest and its child process, by stage, sentence, place and offsets, or its failing line where it met none, and records each as a row with its entry's file and test; a passing one gets its outcome line alone; an entry held as refused that met none, a whole file's at its load included, fails the run and says where its test fails, but one that a timeout ended is named so and does not (#6550, #6577, #6957, #7288, #8248)", () => {
  const tree = listedTree();
  const { file, name, issue } = tree.entry;
  const at = `${file} › ${name}`;
  const expression = refusedExpression();
  const bound = LISTED_SOURCES.answers.indexOf('"3"');
  // (a text at a tag query's numeric bound: a kind the lifted position does not take)
  const because = `a kind outside its domain: string | unmarked | literal@0:${bound}-${bound + 3}`;
  // (in the order printed: the passing subtest, then its parent)
  const refused = [
    `listed #${issue} passes: ${at}`,
    tree.realLine,
    `listed #${issue} refusal 1/2 (screen): ${at}: ${REFUSED_SENTENCE} [in sayStatement], main.tease 4-${4 + expression.length}: ${expression}`,
    `listed #${issue} refusal 2/2 (answers): ${at}: an operand its instruction does not take [at tagQueryExpression bound; held because ${because}], main.tease ${bound}-${bound + 3}: "3"`,
  ];
  const repair =
    "keep the row while its test fails, and correct the test where it fails now (a recorded answer with tools/test-runner/record-frozen.mjs), or the row's kind or issue; it fails at";
  const unmet = `listed #${issue} refused, met no refusal: ${at}: ${repair} ${tree.throwLine}`;
  const cases: readonly (readonly [string, readonly string[]])[] = [
    ["refused", refused],
    [
      "spawned",
      [
        tree.realLine,
        `listed #${issue} refusal 1/1 (screen): ${at}: ${REFUSED_SENTENCE} [in sayStatement], main.tease 4-${4 + expression.length}: ${expression}`,
      ],
    ],
    ["none", [tree.realLine, `listed #${issue} no refusal: ${at}: ${tree.throwLine}`, unmet]],
  ];
  // (each line's row in TEASESCRIPT_LISTED_RECORD, the fields it has not null)
  const nulls = [
    "stage",
    "sentence",
    "in",
    "form",
    "because",
    "path",
    "start",
    "end",
    "text",
    "line",
  ];
  const row = (fields: Record<string, unknown>) => ({
    issue: Number(issue),
    file,
    test: name,
    refusal: 0,
    of: 0,
    ...Object.fromEntries(nulls.map((field) => [field, null])),
    ...fields,
  });
  const screened = {
    stage: "screen",
    sentence: REFUSED_SENTENCE,
    in: "sayStatement",
    path: "main.tease",
    start: 4,
    end: 4 + expression.length,
    text: expression,
  };
  const rows: Readonly<Record<string, readonly unknown[]>> = {
    refused: [
      row({ refusal: 1, of: 2, ...screened }),
      row({
        refusal: 2,
        of: 2,
        stage: "answers",
        sentence: "an operand its instruction does not take",
        form: "tagQueryExpression bound",
        because,
        path: "main.tease",
        start: bound,
        end: bound + 3,
        text: '"3"',
      }),
    ],
    spawned: [row({ refusal: 1, of: 1, ...screened })],
    none: [row({ line: tree.throwLine })],
  };
  const record = resolve(tree.directory, "record.json");
  type Named = { issue: number; file: string; test: string };
  // (the record's rows, each named as its entry's outcome is, a play by the expected-play helper's file; `entry`'s own)
  const recorded = (entry = true): readonly Named[] => {
    const { outcomes, refusals } = JSON.parse(readFileSync(record, "utf8"));
    const named = new Set(
      outcomes.map((each: Named) => JSON.stringify([each.issue, each.file, each.test])),
    );
    assert.ok(
      refusals.every((each: Named) =>
        named.has(JSON.stringify([each.issue, each.file, each.test])),
      ),
    );
    return entry
      ? refusals.filter((each: Named) => each.file === file && each.test === name)
      : refusals;
  };
  const ownLines = (output: string) =>
    output.split("\n").filter((line) => line.startsWith("listed #") && line.includes(at));
  try {
    for (const [body, lines] of cases) {
      const run = tree.run([tree.real], {
        TEASESCRIPT_LISTED: "refusals",
        TEASESCRIPT_LISTED_RECORD: record,
        FIXTURE_BODY: body,
      });
      assert.equal(run.status, 1, run.stdout + run.stderr);
      assert.deepEqual(ownLines(run.stdout), lines, body);
      assert.deepEqual(recorded(), rows[body], body);
      assert.deepEqual(
        JSON.parse(readFileSync(record, "utf8")).unrefused,
        body === "none" ? [{ issue: Number(issue), file, test: name, line: tree.throwLine }] : [],
        body,
      );
      assert.equal(/^listed check: 1 entries held as refused/mu.test(run.stdout), body === "none");
    }
    // (a timeout, its child's or a test's own, says nothing of the refusal: named, and not the check's, #8248)
    for (const [body, message] of [
      ["slow child", "Expected values to be strictly equal:"],
      ["slow", "test timed out after 50ms"],
    ]) {
      const run = tree.run([tree.real], {
        TEASESCRIPT_LISTED: "refusals",
        TEASESCRIPT_LISTED_RECORD: record,
        FIXTURE_BODY: body,
      });
      const [outcome, , named] = ownLines(run.stdout);
      assert.equal(outcome, `listed #${issue} fails by a timeout: ${at}: ${message}`);
      assert.equal(
        named,
        `listed #${issue} refused, ended by a timeout: ${at}: this says nothing of its refusal; run its test file again with TEASESCRIPT_LISTED=refusals`,
      );
      const { unrefused, timedOut } = JSON.parse(readFileSync(record, "utf8"));
      assert.deepEqual([unrefused, timedOut], [[], [{ issue: Number(issue), file, test: name }]]);
      assert.deepEqual(run.stdout.match(/^listed check: .*$/gmu), [
        "listed check: 1 entries held as refused ended by a timeout before any refusal",
      ]);
    }
    // (the full suite's runner reads the same records, and a whole file's refusal at its load, as `refused` has one)
    const suite = tree.run([], {
      TEASESCRIPT_LISTED: "refusals",
      TEASESCRIPT_LISTED_RECORD: record,
      FIXTURE_BODY: "refused",
    });
    assert.deepEqual(ownLines(suite.stdout), refused);
    assert.deepEqual(recorded(), rows.refused);
    assert.ok(
      recorded(false).some((each) => each.file === "tests/helpers/expected-play/expected-play.ts"),
    );
    const wholeUnmet = (path: string) =>
      `listed #${FIXTURE_ISSUE} refused, met no refusal: ${path} › (the whole file)`;
    assert.ok(suite.stdout.includes(wholeUnmet("tests/listed/whole.test.ts")), suite.stdout);
    assert.ok(
      !suite.stdout.includes(wholeUnmet("tests/listed/whole-loaded.test.ts")),
      suite.stdout,
    );
  } finally {
    rmSync(tree.directory, { recursive: true, force: true });
  }
});

test("TEASESCRIPT_LISTED_FAILURES prints a failing listed test's failed assertion, its line and its message; _CASES, a pass with no outcome, runs its body past it, not an unlisted subtest or a hook, and writes the rows from the first failing one on as probe cases, by the filter and the full suite alike (#6730)", () => {
  const tree = listedTree();
  const { file, name, issue } = tree.entry;
  const at = `${file} › ${name}`;
  let message = "";
  try {
    assert.equal("row", "the second");
  } catch (error) {
    if (error instanceof Error) message = error.message;
  }
  const failure = [
    `listed #${issue} fails: ${at}: ${message.split("\n")[0]}`,
    `listed #${issue} failure 1/1: ${at}: ${tree.rowLine}`,
    ...message
      .split("\n")
      .filter((line) => line.trim() !== "")
      .map((line) => `listed #${issue}   ${line}`),
  ];
  // (from where each starts in a line: the spec reporter prints a test's output as it comes, so a line of the long
  // row's record may end where the listed reporter's next line begins)
  const own = (output: string) =>
    output
      .split("\n")
      .filter((line) => line.includes(`listed #${issue} `))
      .map((line) => line.slice(line.indexOf(`listed #${issue} `)));
  const main = (source: string) => [{ path: "main.tease", source }];
  const rows = [
    { name: `#${issue} ${at}: row 2 (fails)`, files: main(LISTED_ROWS[1]!) },
    { name: `#${issue} ${at}: row 3, compile 1`, files: main(LISTED_ROWS[2]!) },
    { name: `#${issue} ${at}: row 3, compile 2`, files: main(LISTED_ROWS[3]!) },
  ];
  try {
    const failures = tree.run([tree.real], {
      TEASESCRIPT_LISTED: "plain",
      TEASESCRIPT_LISTED_FAILURES: "1",
      FIXTURE_BODY: "rows",
    });
    assert.equal(failures.status, 1, failures.stdout + failures.stderr);
    assert.deepEqual(own(failures.stdout), failure);
    // (without `_CASES` the body stops at its failed assertion, as without a mode)
    assert.doesNotMatch(failures.stdout, /past the failed assertion/u);
    // (nor are another process's compiles asked for)
    assert.doesNotMatch(failures.stdout, /compiles made/u);
    for (const args of [[tree.real], []]) {
      const path = resolve(tree.directory, "cases.json");
      const cases = tree.run(args, {
        TEASESCRIPT_LISTED: "plain",
        TEASESCRIPT_LISTED_CASES: path,
        FIXTURE_BODY: "rows",
      });
      assert.equal(cases.status, 1, cases.stdout + cases.stderr);
      // (a pass for rows: its failed assertions, no outcome)
      assert.deepEqual(own(cases.stdout), failure.slice(1));
      assert.match(cases.stdout, new RegExp(`listed cases: 3 written to ${path}$`, "mu"));
      assert.match(cases.stdout, /listed cases: no outcomes in this run; /u);
      // (the assertion's stack, from which its failing line comes, holds no frame of the wrapper's)
      assert.doesNotMatch(cases.stdout, /listed assertion .*core-refusals\.js/u);
      // (without a diff, which for the long row would take more memory than the test may use)
      const saved: unknown = JSON.parse(readFileSync(path, "utf8"));
      assert.ok(isDeepStrictEqual(saved, rows), JSON.stringify(saved).slice(0, 2000));
      rmSync(path);
    }
    // (an assertion in a hook, which runs after the body, fails the test, and is no row's)
    const hooked = tree.run([tree.real], {
      TEASESCRIPT_LISTED: "plain",
      TEASESCRIPT_LISTED_CASES: resolve(tree.directory, "hooked.json"),
      FIXTURE_BODY: "hooked",
    });
    assert.equal(hooked.status, 1, hooked.stdout + hooked.stderr);
    assert.deepEqual(own(hooked.stdout), []);
    // (an unlisted subtest of a listed body stops at its failed assertion and fails, as without `_CASES`)
    for (const variables of [
      {},
      { TEASESCRIPT_LISTED_CASES: resolve(tree.directory, "child.json") },
    ]) {
      const child = tree.run([tree.real], {
        TEASESCRIPT_LISTED: "plain",
        FIXTURE_BODY: "child",
        ...variables,
      });
      assert.equal(child.status, 1, child.stdout + child.stderr);
      assert.match(child.stdout, /✖ unlisted child/u);
      assert.doesNotMatch(child.stdout, /past the child's failure/u);
      assert.doesNotMatch(child.stdout, /compiles made/u);
    }
    // (a compile another process makes, as `records` reports it, is a case with its host values)
    const path = resolve(tree.directory, "elsewhere.json");
    tree.run([tree.real], {
      TEASESCRIPT_LISTED: "plain",
      TEASESCRIPT_LISTED_CASES: path,
      FIXTURE_BODY: "elsewhere",
    });
    assert.deepEqual(JSON.parse(readFileSync(path, "utf8")), [
      { name: `#${issue} ${at}: row 1 (fails)`, ...ELSEWHERE },
    ]);
  } finally {
    rmSync(tree.directory, { recursive: true, force: true });
  }
});

test("TEASESCRIPT_LISTED_SINCE prints only the entries the list adds or moves since a revision, and names each one no result came for (#6730)", () => {
  const tree = listedTree();
  const list = resolve(tree.directory, "tests/helpers/core-refusals.ts");
  const head = readFileSync(list, "utf8");
  const entry = (path: string, test: string, issue: number) =>
    `  { file: ${JSON.stringify(path)}, test: ${JSON.stringify(test)}, issue: ${issue} },\n`;
  const git = (...args: string[]) =>
    spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], {
      cwd: tree.directory,
      encoding: "utf8",
    });
  try {
    // (the revision's list: `fails` and `after a hook` not yet there, `passes` under another issue)
    writeFileSync(
      list,
      head
        .replace(entry("tests/listed/forms.test.ts", "fails", FIXTURE_ISSUE), "")
        .replace(entry("tests/listed/hooked.test.ts", "after a hook", FIXTURE_ISSUE), "")
        .replace(
          entry("tests/listed/forms.test.ts", "passes", FIXTURE_ISSUE),
          entry("tests/listed/forms.test.ts", "passes", FIXTURE_ISSUE + 1),
        ),
    );
    for (const args of [
      ["init", "-q"],
      ["add", "tests/helpers/core-refusals.ts"],
      ["commit", "-qm", "base"],
    ])
      assert.equal(git(...args).status, 0, args.join(" "));
    writeFileSync(list, head);
    const run = tree.run(["dist/tests/listed/forms.test.js"], {
      TEASESCRIPT_LISTED: "plain",
      TEASESCRIPT_LISTED_SINCE: "HEAD",
    });
    assert.equal(run.status, 1, run.stdout + run.stderr);
    assert.deepEqual(listedLines(run.stdout), [
      `listed #${FIXTURE_ISSUE} fails: tests/listed/forms.test.ts › fails: a body's failure`,
      `listed #${FIXTURE_ISSUE} not run: tests/listed/hooked.test.ts › after a hook`,
      `listed #${FIXTURE_ISSUE} passes: tests/listed/forms.test.ts › passes`,
    ]);
    assert.match(run.stdout, /^listed since HEAD: 3 added or moved$/mu);
  } finally {
    rmSync(tree.directory, { recursive: true, force: true });
  }
});

/**
 * A fake `sx-job` for `main-listing.mjs`, its jobs in `$FAKE_QUEUE/jobs.json`: `submit` queues a job, `status` lists the
 * campaign's or the ids', `wait` runs each queued one in the checkout FAKE_CHECKOUTS maps its commit to, failing it
 * with 83 where its command exited 0 and its output names a lost test file as the queue reads one, or with
 * `FAKE_WAIT=open` ends nothing and says NOT ENDED.
 */
const FAKE_QUEUE = `import { spawnSync } from "node:child_process";
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
const state = join(process.env.FAKE_QUEUE, "jobs.json");
const jobs = existsSync(state) ? JSON.parse(readFileSync(state, "utf8")) : [];
const [command, ...args] = process.argv.slice(2);
const option = (name) => args[args.indexOf(name) + 1];
if (command === "submit") {
  const id = String(jobs.length + 1).padStart(14, "0");
  const inputs = join(process.env.FAKE_QUEUE, "in", id);
  mkdirSync(inputs, { recursive: true });
  if (args.includes("--in")) copyFileSync(option("--in"), join(inputs, basename(option("--in"))));
  jobs.push({ id, owner: option("--owner"), campaign: option("--campaign"), name: option("--name"), state: "queued",
    exit: null, checkouts: { "": option("--checkout") }, command: args.slice(args.indexOf("--") + 1) });
  console.log(id);
} else if (command === "status") {
  const ids = args.filter((arg) => /^\\d{14}$/.test(arg));
  const found = jobs.filter((job) => ids.length > 0 ? ids.includes(job.id)
    : job.campaign === option("--campaign") && job.owner === option("--owner"));
  console.log(JSON.stringify(found));
  if (found.length === 0) process.exitCode = 1;
} else if (command === "wait") {
  if (process.env.FAKE_WAIT === "open") {
    console.log("sx-job wait: NOT ENDED: the bound ran out");
    process.exit(3);
  }
  for (const job of jobs.filter((job) => args.includes(job.id) && job.state === "queued")) {
    const out = join(homedir(), "jobs/results", job.owner, job.campaign, job.id, "out");
    mkdirSync(out, { recursive: true });
    const checkout = JSON.parse(process.env.FAKE_CHECKOUTS)[job.checkouts[""]];
    const inputs = join(process.env.FAKE_QUEUE, "in", job.id);
    const ran = spawnSync(job.command[0], job.command.slice(1), { env: { ...process.env, SX_CHECKOUT: checkout, SX_OUT: out, SX_JOB: job.id, SX_IN: inputs } });
    const lost = () => ${String(/^✖ \S+\.test\.js \([0-9.]+ms\)\n {2}'test failed'$/mu)}.test(readFileSync(join(out, "listed.txt"), "utf8"));
    job.exit = ran.status === 0 && lost() ? 83 : ran.status;
    job.state = job.exit === 0 ? "done" : "failed";
  }
  process.exitCode = jobs.some((job) => args.includes(job.id) && job.exit !== 0) ? 1 : 0;
}
appendFileSync(join(process.env.FAKE_QUEUE, "calls"), [command, option("--campaign"), option("--patch")].join(" ") + "\\n");
writeFileSync(state, JSON.stringify(jobs));
`;

test("main-listing makes a commit's listing once from queue jobs that run only the files that can hold a listed test, or the whole suite where an entry gets no outcome from them (#7457), a later request waiting on them, keeps it, and compares a head's with main's; a shard whose file ended without its results fails it (#6812)", () => {
  const main = listedTree();
  const head = listedTree();
  const queue = mkdtempSync(resolve(tmpdir(), "main-listing-"));
  const mainCommit = "a".repeat(40);
  const headCommit = "b".repeat(40);
  const lostCommit = "c".repeat(40);
  const refusedCommit = "d".repeat(40);
  const exitsCommit = "e".repeat(40);
  const olderCommit = "f".repeat(40);
  try {
    for (const tree of [main, head])
      symlinkSync(resolve("tools"), resolve(tree.directory, "tools"));
    // (head: an entry moved, two added, one removed, and the real fixture freed; the second added one's title is a
    // failing entry's line, title and message)
    const list = resolve(head.directory, "tests/helpers/core-refusals.ts");
    const forms = `  { file: "tests/listed/forms.test.ts", test: "passes", issue: ${FIXTURE_ISSUE} },\n`;
    writeFileSync(
      list,
      readFileSync(list, "utf8")
        .replace(
          forms,
          `${forms.replace(String(FIXTURE_ISSUE), "9002")}${forms.replace('"passes"', '"not listed"')}${forms.replace('"passes"', `"fails: a body's failure"`).replace(String(FIXTURE_ISSUE), "9002")}`,
        )
        .replace(/^.*whole-hooked.*\n/mu, ""),
    );
    const real = resolve(head.directory, head.real);
    writeFileSync(real, readFileSync(real, "utf8").replace('throw new Error("refused here");', ""));
    // (titles one tab or `: ` apart, one entry each; at main only the tab's fails, as its title's start's message
    // could also read)
    const titles = ["parse", "parse\tinvalid input", "parse: invalid input"];
    const playFile = "tests/helpers/expected-play/expected-play.ts";
    for (const tree of [main, head]) {
      const treeList = resolve(tree.directory, "tests/helpers/core-refusals.ts");
      const added = titles.map(
        (title, at) =>
          `  { file: "tests/listed/titles.test.ts", test: ${JSON.stringify(title)}, issue: ${9101 + at} },`,
      );
      // (registered by the helper `plays.test.js` imports)
      added.push(
        `  { file: "${playFile}", test: ${JSON.stringify(tree.play.name)}, issue: ${tree.play.issue} },`,
      );
      writeFileSync(
        treeList,
        readFileSync(treeList, "utf8").replace(/\n\];/u, `\n${added.join("\n")}\n];`),
      );
      writeFileSync(
        resolve(tree.directory, "dist/tests/listed/titles.test.js"),
        `import test from "node:test";\n${titles
          .map(
            (title) =>
              `test(${JSON.stringify(title)}, () => { if (${String(tree === main && title.includes("\t"))}) throw new Error("invalid input"); });`,
          )
          .join("\n")}\n`,
      );
    }
    // (it can hold no listed test, so main's listing does not run it, which would fail its shard)
    const unlisted = resolve(main.directory, "dist/tests/listed/unlisted.test.js");
    writeFileSync(unlisted, `throw new Error("an unlisted load failure");\n`);
    // (an earlier tool's listing, never read)
    mkdirSync(resolve(queue, "work/listings"), { recursive: true });
    writeFileSync(
      resolve(queue, "work/listings", `${mainCommit}.json`),
      JSON.stringify({ entries: [], outcomes: [], refusals: [], unrefused: [] }),
    );
    const fake = resolve(queue, "sx-job.mjs");
    writeFileSync(fake, `#!${process.execPath}\n${FAKE_QUEUE}`);
    chmodSync(fake, 0o755);
    const run = (args: string[], variables: NodeJS.ProcessEnv = {}) =>
      spawnSync(process.execPath, [resolve("tools/test-runner/main-listing.mjs"), ...args], {
        encoding: "utf8",
        env: {
          ...main.inherited,
          HOME: queue,
          SX_JOB: fake,
          FAKE_QUEUE: queue,
          GITHUB_CI_PORT: "1",
          FAKE_CHECKOUTS: JSON.stringify({
            [mainCommit]: main.directory,
            [headCommit]: head.directory,
            [lostCommit]: main.directory,
            [refusedCommit]: head.directory,
            [exitsCommit]: main.directory,
            [olderCommit]: main.directory,
          }),
          ...variables,
        },
      });
    const calls = () => readFileSync(resolve(queue, "calls"), "utf8").split("\n").filter(Boolean);
    const submitted = () =>
      calls()
        .filter((call) => call.startsWith("submit "))
        .map((call) => call.split(" ")[1]);
    const open = run(["list", headCommit], { FAKE_WAIT: "open" });
    assert.equal(open.status, 3, open.stderr);
    assert.match(
      open.stderr,
      /^main-listing: NOT ENDED: .* lose their place .* background command \(timeout \d+ ms\): node \S+\/main-listing\.mjs list b{40}$/mu,
    );
    const comparison = run(["compare", "--commit", headCommit, "--main", mainCommit]);
    // (the entries the head holds as refused that fail with no refusal, the check's, #7288, are main's too)
    assert.equal(comparison.status, 0, comparison.stderr);
    // (the head's two jobs, waited on again, main's, and the head's whole suite, as one of its entries has no test)
    assert.match(
      comparison.stderr,
      /^main-listing: b{12}: the files that can hold a listed test gave 1 entries no outcome \(the first, tests\/listed\/forms\.test\.ts › fails: a body's failure\), so the whole suite runs$/mu,
    );
    assert.deepEqual(submitted(), [
      ...Array(2).fill(`listing-${headCommit.slice(0, 12)}`),
      ...Array(2).fill(`listing-${mainCommit.slice(0, 12)}`),
      ...Array(8).fill(`listing-${headCommit.slice(0, 12)}`),
    ]);
    const { issue, file, name } = main.entry;
    const unmet = [
      `listed #${head.play.issue} tests/helpers/expected-play/expected-play.ts › ${head.play.name}`,
      "forms.test.ts › fails",
      "forms.test.ts › parent",
      "forms.test.ts › tears down",
      "hooked.test.ts › after a hook",
      "whole-loaded.test.ts › *",
      "whole.test.ts › *",
    ]
      .map((line) =>
        line.startsWith("listed") ? line : `listed #${FIXTURE_ISSUE} tests/listed/${line}`,
      )
      .sort();
    assert.equal(
      comparison.stdout.split("\n").slice(2).join("\n"),
      `added 2:
  listed #${FIXTURE_ISSUE} tests/listed/forms.test.ts › not listed: passes at head
  listed #9002 tests/listed/forms.test.ts › fails: a body's failure: no result at head
removed 1:
  listed #${FIXTURE_ISSUE} tests/listed/whole-hooked.test.ts › *: fails at main
moved 1:
  tests/listed/forms.test.ts › passes: #${FIXTURE_ISSUE} refused at main, #9002 refused at head
freed 2:
  listed #${issue} ${file} › ${name}
  listed #9102 tests/listed/titles.test.ts › parse\tinvalid input
other outcomes changed 0:
passing at main too 4:
  listed #9002 tests/listed/forms.test.ts › passes
  listed #${FIXTURE_ISSUE} tests/listed/helped.test.ts › registered by a helper
  listed #9101 tests/listed/titles.test.ts › parse
  listed #9103 tests/listed/titles.test.ts › parse: invalid input
refused, met no refusal at head 0:
refused, met no refusal at main too ${unmet.length}:
${unmet.map((line) => `  ${line}`).join("\n")}
refused, ended by a timeout at head 0:
`,
    );
    const asked = calls().length;
    const kept = run(["list", mainCommit]);
    const listingOf = (commit: string) =>
      resolve(queue, "work/listings/listed-files", `${commit}.json`);
    assert.equal(kept.stdout, `${listingOf(mainCommit)}\n`);
    assert.equal(calls().length, asked);
    // (a patch: on main's commit, its own campaign; its jobs are not run)
    const patch = resolve(queue, "change.patch");
    writeFileSync(patch, "a change\n");
    const patched = run(["compare", "--patch", patch, "--onto", mainCommit], { FAKE_WAIT: "open" });
    assert.equal(patched.status, 3, patched.stderr);
    assert.deepEqual(
      calls()
        .filter((call) => call.startsWith("submit "))
        .slice(12),
      Array(2).fill(
        `submit listing-${mainCommit.slice(0, 12)}-p${createHash("sha256").update("a change\n").digest("hex").slice(0, 8)} ${patch}`,
      ),
    );
    // (a malformed list: the filter refuses it before the run)
    writeFileSync(list, readFileSync(list, "utf8").replace(/\n\];/u, "\n  { file: 1 },\n];"));
    const refused = run(["list", refusedCommit]);
    assert.match(refused.stderr, /: shard 1 \(job \d+\) did not pass: its run wrote no record$/mu);
    const importing = `import "../helpers/expected-play/expected-play.js";\n`;
    writeFileSync(
      resolve(main.directory, "dist/tests/listed/lost.test.js"),
      `${importing}throw new Error("a load failure");\n`,
    );
    const lost = run(["list", lostCommit]);
    assert.equal(lost.status, 1, lost.stderr);
    assert.match(lost.stderr, /: shard \d \(job \d+\) did not pass: failed, exit 83$/mu);
    assert.ok(!existsSync(listingOf(lostCommit)));
    // (a file whose process ends before its test reports: the run is incomplete, and only that shard runs again)
    rmSync(resolve(main.directory, "dist/tests/listed/lost.test.js"));
    const exiting = resolve(main.directory, "dist/tests/listed/exits.test.js");
    writeFileSync(
      exiting,
      `${importing}import test from "node:test";\ntest("never reported", () => process.exit(0));\n`,
    );
    const exits = run(["list", exitsCommit]);
    assert.equal(exits.status, 1, exits.stderr);
    assert.match(exits.stderr, /: shard \d \(job \d+\) did not pass: its run was incomplete/u);
    assert.ok(!existsSync(listingOf(exitsCommit)));
    const before = submitted().length;
    assert.equal(run(["list", exitsCommit], { FAKE_WAIT: "open" }).status, 3);
    assert.deepEqual(submitted().slice(before), [`listing-${exitsCommit.slice(0, 12)}`]);
    // (a tree from before the choice of files: the whole suite)
    rmSync(exiting);
    rmSync(unlisted);
    rmSync(resolve(main.directory, "tools"));
    mkdirSync(resolve(main.directory, "tools"));
    symlinkSync(
      resolve("tools/test-output-filter.mjs"),
      resolve(main.directory, "tools/test-output-filter.mjs"),
    );
    const older = run(["list", olderCommit]);
    assert.equal(older.status, 0, older.stderr);
    assert.match(
      older.stderr,
      /: its tree is from before the choice of files \(#7457\), so the whole suite runs$/mu,
    );
    assert.equal(submitted().length, before + 1 + 2 + 8);
    assert.ok(existsSync(listingOf(olderCommit)));
  } finally {
    for (const directory of [main.directory, head.directory, queue])
      rmSync(directory, { recursive: true, force: true });
  }
});

/** The driver of GitHub's runs for `main-listing.mjs`: it prints its port, notes each request in a file and answers them in turn. */
const FAKE_DRIVER = `import { createServer } from "node:net";
import { appendFileSync } from "node:fs";
const answers = JSON.parse(process.argv[1]);
const server = createServer((socket) => socket.once("data", (data) => {
  appendFileSync(process.argv[2], data);
  socket.end(JSON.stringify(answers.shift()) + "\\n");
}));
server.listen(0, "127.0.0.1", () => console.log(server.address().port));
`;

test("main-listing keeps the listing GitHub made of a commit and queues nothing; where GitHub does not make it whole it says why and queues its jobs, which a later request waits on without asking again; a patch is not asked", async () => {
  const queue = mkdtempSync(resolve(tmpdir(), "main-listing-github-"));
  const listOf = (file: string) =>
    `const LISTED = [\n  { file: "${file}", test: "held", issue: 7 },\n];\n`;
  const files = ["tests/a.test.ts", "tests/player/b.test.ts"];
  const outcomes = files.map((file) => ({ issue: 7, file, test: "held", outcome: "fails" }));
  const left = (found: typeof outcomes) => ({
    passed: "made there",
    files: {
      "record.json": JSON.stringify({
        complete: true,
        outcomes: found,
        refusals: [],
        unrefused: [],
      }),
    },
  });
  // (the third lacks the outcome of the second list's entry)
  const answers = [left(outcomes), { here: "no minutes" }, left(outcomes.slice(0, 1))];
  const requests = resolve(queue, "requests");
  const driver = spawn(
    process.execPath,
    ["--input-type=module", "-e", FAKE_DRIVER, JSON.stringify(answers), requests],
    { stdio: ["ignore", "pipe", "inherit"] },
  );
  try {
    const early = once(driver, "exit").then(() => assert.fail("the driver ended early"));
    early.catch(() => {});
    const port = String((await Promise.race([once(driver.stdout, "data"), early]))[0]).trim();
    const sources = resolve(queue, "sources");
    const git = (...args: string[]) => {
      const ran = spawnSync("git", args, { cwd: sources, encoding: "utf8" });
      assert.equal(ran.status, 0, ran.stderr);
      return ran.stdout.trim();
    };
    mkdirSync(resolve(sources, "tests/helpers"), { recursive: true });
    git("init", "-q", "-b", "main");
    for (const [at, name] of ["core-refusals.ts", "player-refusals.ts"].entries())
      writeFileSync(resolve(sources, "tests/helpers", name), listOf(files[at]!));
    git("add", "-A");
    const [made, refused, partial] = ["one", "two", "three"].map((message) => {
      const who = ["-c", "user.name=t", "-c", "user.email=t@t"];
      git(...who, "commit", "-q", "--allow-empty", "-m", message);
      return git("rev-parse", "HEAD");
    });
    const fake = resolve(queue, "sx-job.mjs");
    writeFileSync(fake, `#!${process.execPath}\n${FAKE_QUEUE}`);
    chmodSync(fake, 0o755);
    const run = (...args: string[]) =>
      spawnSync(process.execPath, [resolve("tools/test-runner/main-listing.mjs"), ...args], {
        cwd: sources,
        encoding: "utf8",
        env: {
          ...process.env,
          HOME: queue,
          SX_JOB: fake,
          FAKE_QUEUE: queue,
          FAKE_WAIT: "open",
          GITHUB_CI_PORT: port,
        },
      });
    const submits = () =>
      existsSync(resolve(queue, "calls"))
        ? readFileSync(resolve(queue, "calls"), "utf8").match(/^submit .*$/gmu)?.length
        : 0;
    const kept = run("list", made!);
    assert.equal(kept.status, 0, kept.stderr);
    assert.match(kept.stderr, /^main-listing: [0-9a-f]{12}: GitHub: made there$/mu);
    const listing = JSON.parse(readFileSync(kept.stdout.trim(), "utf8"));
    assert.deepEqual(listing.outcomes, outcomes);
    assert.deepEqual(
      listing.entries,
      files.map((file) => ({ file, test: "held", issue: 7, kind: "refused" })),
    );
    assert.ok(!submits());
    const here = run("list", refused!);
    assert.equal(here.status, 3, here.stderr);
    assert.match(here.stderr, /^main-listing: [0-9a-f]{12}: GitHub: not there: no minutes$/mu);
    assert.equal(submits(), 2);
    const again = run("list", refused!);
    assert.equal(again.status, 3, again.stderr);
    assert.doesNotMatch(again.stderr, /GitHub/u);
    assert.equal(submits(), 2);
    const without = run("list", partial!);
    assert.equal(without.status, 3, without.stderr);
    assert.match(without.stderr, /: made there, but the files .* gave 1 entries no outcome/u);
    assert.equal(submits(), 4);
    const patch = resolve(queue, "change.patch");
    writeFileSync(patch, "a change\n");
    assert.equal(run("compare", "--patch", patch, "--onto", made!).status, 3);
    const asked = readFileSync(requests, "utf8").trim().split("\n");
    assert.deepEqual(
      asked.map((request) => JSON.parse(request)),
      [made, refused, partial].map((head) => ({ listing: true, head })),
    );
  } finally {
    driver.kill();
    rmSync(queue, { recursive: true, force: true });
  }
});

test("main-listing compare --matching plays only the held files whose text matches at main or at the head, says that it is a part, keeps no listing of it, and reads a commit's kept one (#8435)", () => {
  const main = listedTree();
  const head = listedTree();
  const queue = mkdtempSync(resolve(tmpdir(), "main-listing-matching-"));
  const sources = resolve(queue, "sources");
  const git = (...args: string[]) => {
    const ran = spawnSync("git", args, { cwd: sources, encoding: "utf8", env: main.inherited });
    assert.equal(ran.status, 0, ran.stderr);
    return ran.stdout.trim();
  };
  const forms = "tests/listed/forms.test.ts";
  const commit = (text: string) => {
    writeFileSync(resolve(sources, forms), text);
    git("add", "-A");
    git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "step");
    return git("rev-parse", "HEAD");
  };
  try {
    for (const tree of [main, head])
      symlinkSync(resolve("tools"), resolve(tree.directory, "tools"));
    const compiled = resolve(head.directory, "dist/tests/listed/forms.test.js");
    writeFileSync(
      compiled,
      readFileSync(compiled, "utf8")
        .replace(/^test\("fails".*$/mu, 'test("fails", () => {});')
        .replace(
          /^test\("passes".*$/mu,
          'test("passes", { timeout: 50 }, () => new Promise((resolve) => setTimeout(resolve, 2000)));',
        ),
    );
    // (at main one entry passes that fails at the head with no refusal)
    const compiledMain = resolve(main.directory, "dist/tests/listed/forms.test.js");
    writeFileSync(
      compiledMain,
      readFileSync(compiledMain, "utf8").replace(
        /^test\("tears down".*$/mu,
        'test("tears down", () => {});',
      ),
    );
    cpSync(resolve(main.directory, "tests"), resolve(sources, "tests"), { recursive: true });
    git("init", "-q", "-b", "main");
    const mainCommit = commit("a form the change touches\n");
    const headCommit = commit("another form\n");
    const fake = resolve(queue, "sx-job.mjs");
    writeFileSync(fake, `#!${process.execPath}\n${FAKE_QUEUE}`);
    chmodSync(fake, 0o755);
    const compare = (pattern: string, variables: NodeJS.ProcessEnv = {}) =>
      spawnSync(
        process.execPath,
        [resolve("tools/test-runner/main-listing.mjs"), "compare", "--commit", headCommit].concat([
          "--main",
          mainCommit,
          "--matching",
          pattern,
        ]),
        {
          cwd: sources,
          encoding: "utf8",
          env: {
            ...main.inherited,
            HOME: queue,
            SX_JOB: fake,
            FAKE_QUEUE: queue,
            GITHUB_CI_PORT: "1",
            FAKE_CHECKOUTS: JSON.stringify({
              [mainCommit]: main.directory,
              [headCommit]: head.directory,
            }),
            ...variables,
          },
        },
      );
    const calls = () => readFileSync(resolve(queue, "calls"), "utf8").split("\n").filter(Boolean);
    const none = compare("no held text");
    assert.equal(none.status, 1);
    assert.match(none.stderr, /matches none of the 7 held files$/mu);
    assert.ok(!existsSync(resolve(queue, "calls")));
    const open = compare("the change", { FAKE_WAIT: "open" });
    assert.equal(open.status, 3, open.stderr);
    assert.match(open.stderr, /NOT ENDED: .* --matching 'the change'$/mu);
    const part = compare("the change");
    // (the refused entry that fails with no refusal at the head alone)
    assert.equal(part.status, 1, part.stderr);
    const tearsDown = LISTED_FIXTURES["listed/forms.test.js"]?.split("\n")[4];
    const [first = "", mainLine = "", headLine = "", ...sections] = part.stdout.split("\n");
    assert.match(first, /^A PART: the entries of 1 of 7 held files, .* \/the change\/mu /u);
    assert.match(mainLine, /^main [0-9a-f]{12} \(job \d+\): 4 entries, 4 refused, 0 differs$/u);
    assert.match(headLine, /^head [0-9a-f]{12} \(job \d+\): 4 entries, 4 refused, 0 differs$/u);
    assert.equal(
      sections.join("\n"),
      `added 0:
removed 0:
moved 0:
freed 1:
  listed #${FIXTURE_ISSUE} ${forms} › fails
other outcomes changed 2:
  listed #${FIXTURE_ISSUE} ${forms} › passes: passes at main, fails at head
  listed #${FIXTURE_ISSUE} ${forms} › tears down: passes at main, fails at head
passing at main too 0:
refused, met no refusal at head 1:
  listed #${FIXTURE_ISSUE} ${forms} › tears down: keep the row while its test fails, and correct the test where it fails now (a recorded answer with tools/test-runner/record-frozen.mjs), or the row's kind or issue; it fails at dist/tests/listed/forms.test.js:5: ${tearsDown}
refused, met no refusal at main too 1:
  listed #${FIXTURE_ISSUE} ${forms} › parent
refused, ended by a timeout at head 1:
  listed #${FIXTURE_ISSUE} ${forms} › passes: this says nothing of its refusal; run its test file again with TEASESCRIPT_LISTED=refusals
`,
    );
    // (one job a commit, which the second request took from the first, and which played that file alone)
    assert.equal(calls().filter((call) => call.startsWith("submit ")).length, 2);
    for (const id of readdirSync(resolve(queue, "in")))
      assert.equal(
        readFileSync(resolve(queue, "in", id, "files.txt"), "utf8"),
        "dist/tests/listed/forms.test.js\n",
      );
    const store = resolve(queue, "work/listings/listed-files");
    assert.deepEqual(
      readdirSync(store).filter((name) => name.endsWith(".json")),
      [],
    );
    // (main's kept listing, of a tree without the check, which gives one of the part's entries no outcome)
    const outcomes = ["passes", "fails", "parent"].map((name) => ({
      issue: FIXTURE_ISSUE,
      file: forms,
      test: name,
      outcome: "passes",
    }));
    const kept = resolve(store, `${mainCommit}.json`);
    writeFileSync(kept, JSON.stringify({ entries: [], outcomes, refusals: [], unrefused: null }));
    const read = compare("the change").stdout;
    assert.ok(read.includes(`(${kept}): 4 entries`), read);
    assert.match(read, /^refused, met no refusal at head 2:$/mu);
    assert.match(read, /^main's tree records no check of refused entries, so /mu);
    // (the head's, of a tree from before #8248: a place from its `no refusal` row, or none, and no timeout)
    const headKept = resolve(store, `${headCommit}.json`);
    const old = (name: string) => ({ issue: FIXTURE_ISSUE, file: forms, test: name });
    writeFileSync(
      headKept,
      JSON.stringify({
        entries: [],
        outcomes,
        refusals: [{ ...old("fails"), refusal: 0, line: "dist/tests/a.test.js:1: a()" }],
        unrefused: [old("fails"), old("parent")],
      }),
    );
    const before = compare("the change").stdout;
    assert.ok(before.includes("; it fails at dist/tests/a.test.js:1: a()\n"), before);
    assert.ok(before.includes("; it fails at a place its record lacks\n"), before);
    assert.match(before, /^refused, ended by a timeout at head 0:$/mu);
    assert.ok(
      read.endsWith(
        `no outcome in this part 1:\n  at main: listed #${FIXTURE_ISSUE} ${forms} › tears down\n`,
      ),
      read,
    );
  } finally {
    for (const directory of [main.directory, head.directory, queue])
      rmSync(directory, { recursive: true, force: true });
  }
});

test("TEASESCRIPT_LISTED with another value, with CI set, another isolation or a configuration file is refused before any file is chosen, by the filter for each entry and by the list's wrapper; a result without its test file fails the run", () => {
  const tree = listedTree();
  const plain = { TEASESCRIPT_LISTED: "plain" };
  const isolation = "TEASESCRIPT_LISTED runs each test file in its own process only";
  const configuration = "TEASESCRIPT_LISTED takes no configuration file";
  // (round 3's case of #5963: a configuration that runs in-process, and a test titled with its file's path)
  writeFileSync(resolve(tree.directory, "isolation.json"), `{"test": {"test-isolation": "none"}}`);
  const titled = "dist/tests/listed/path-title.test.js";
  writeFileSync(
    resolve(tree.directory, titled),
    `import test from "node:test";\ntest(import.meta.filename, () => {});\n`,
  );
  try {
    for (const [variables, entries, why] of [
      [
        { TEASESCRIPT_LISTED: "yes" },
        [[], tree.files],
        'TEASESCRIPT_LISTED is "plain", "refusals" or unset, not "yes"',
      ],
      [
        { ...plain, CI: "" },
        [[], tree.files, ["--naming", "noFixtureNamesThis"]],
        "TEASESCRIPT_LISTED does not run in CI",
      ],
      [
        plain,
        [
          ["--test-isolation=none", ...tree.files],
          ["--test-isolation", "none", ...tree.files],
          ["--experimental_test_isolation=none", ...tree.files],
        ],
        isolation,
      ],
      [{ ...plain, NODE_OPTIONS: "--test-isolation=none" }, [tree.files], isolation],
      [
        { TEASESCRIPT_LISTED_FAILURES: "1" },
        [[], tree.files],
        "TEASESCRIPT_LISTED_FAILURES, _SINCE, _CASES, _RECORD and _SHARD go with TEASESCRIPT_LISTED",
      ],
      [
        plain,
        [
          ["--experimental-config-file=isolation.json", titled],
          ["--experimental_config_file", "isolation.json", titled],
        ],
        configuration,
      ],
    ] as const) {
      for (const args of entries) {
        const result = tree.run(args, variables);
        assert.equal(result.status, 1, result.stdout + result.stderr);
        assert.ok(result.stderr.includes(why), result.stderr);
        assert.doesNotMatch(
          result.stdout + result.stderr,
          /ℹ tests|^listed #|no test file names/mu,
        );
      }
      // (the list's wrapper reads only `_CASES`, and only beside a mode)
      if (why === isolation || why === configuration || why.startsWith("TEASESCRIPT_LISTED_"))
        continue;
      const direct = spawnSync(process.execPath, ["--test", tree.real], {
        cwd: tree.directory,
        encoding: "utf8",
        env: { ...tree.inherited, ...variables, FIXTURE_BODY: "passes" },
      });
      assert.equal(direct.status, 1, direct.stdout + direct.stderr);
      assert.ok(direct.stdout.includes(why), direct.stdout);
    }
    // (as under an isolation the switch cannot see: a test's result that names no test file; its record is incomplete)
    const outcomes = pathToFileURL(resolve("tools/test-runner/listed-outcomes.mjs")).href;
    const record = resolve(tree.directory, "record.json");
    const unattributed = spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `import { trackListed } from ${JSON.stringify(outcomes)};
const listeners = new Map();
const finish = trackListed((type, listener) => listeners.set(type, listener));
listeners.get("test:pass")({ nesting: 0, name: "passes", file: ${JSON.stringify(resolve(tree.directory, "dist/tests/listed/forms.test.js"))}, details: {} });
finish();`,
      ],
      {
        cwd: tree.directory,
        encoding: "utf8",
        env: { ...tree.inherited, ...plain, TEASESCRIPT_LISTED_RECORD: record },
      },
    );
    assert.equal(unattributed.status, 1, unattributed.stdout + unattributed.stderr);
    assert.match(unattributed.stdout, /^listed run: a test's result came without its test file/u);
    assert.equal(JSON.parse(readFileSync(record, "utf8")).complete, false);
  } finally {
    rmSync(tree.directory, { recursive: true, force: true });
  }
});

test("a test past the time limit fails by name and its file's later tests still run, for named files and in the full suite (#2454)", async () => {
  // EVIDENCE: tools/test-runner/test-in-flight.mjs exports `TEST_LIMIT_MS` as a number of milliseconds, as both runners read it.
  const { TEST_LIMIT_MS } = (await import(
    pathToFileURL(resolve(process.cwd(), "tools/test-runner/test-in-flight.mjs")).href
  )) as { TEST_LIMIT_MS: number };
  const directory = mkdtempSync(resolve(tmpdir(), "test-output-filter-"));
  const environment = { ...process.env };
  delete environment.NODE_TEST_CONTEXT;
  mkdirSync(resolve(directory, "dist/tests"), { recursive: true });
  // (the options a test file's process was given: the last `--test-timeout` is the one Node applies)
  const options = `require("node:test")("options", () => {
    const given = process.execArgv.filter((option) => option.startsWith("--test-timeout="));
    console.log("given: " + given.at(-1));
  });`;
  writeFileSync(resolve(directory, "dist/tests/options.test.js"), options);
  writeFileSync(
    resolve(directory, "hangs.test.js"),
    `require("node:test")("passes", () => {});
     require("node:test")("hangs", () => new Promise((resolve) => setTimeout(resolve, 1_000)));
     require("node:test")("after it", () => {});`,
  );
  // (a hook has a limit of its own: the test it delays fails)
  writeFileSync(
    resolve(directory, "hook.test.js"),
    `require("node:test").beforeEach(() => new Promise((resolve) => setTimeout(resolve, 1_000)));
     require("node:test")("behind a slow hook", () => {});`,
  );
  const run = (args: string[]) =>
    spawnSync(process.execPath, [filterPath, "--full-output", ...args], {
      cwd: directory,
      encoding: "utf8",
      env: environment,
      timeout: 60_000,
    });
  const given = `given: --test-timeout=${TEST_LIMIT_MS}`;
  try {
    const suite = run([]);
    assert.equal(suite.status, 0, suite.stderr);
    assert.ok(suite.stdout.includes(given), suite.stdout);
    const named = run(["dist/tests/options.test.js"]);
    assert.equal(named.status, 0, named.stderr);
    assert.ok(named.stdout.includes(given), named.stdout);
    // (a shorter limit given to the filter replaces its own; the file's process ends when the timer the test left does)
    const hangs = run(["--test-timeout=300", "hangs.test.js", "hook.test.js"]);
    assert.equal(hangs.status, 1, `${hangs.error ?? ""}${hangs.stderr}`);
    assert.match(hangs.stdout, /^✔ passes \(/mu);
    assert.match(hangs.stdout, /^✖ hangs \(/mu);
    assert.match(hangs.stdout, /^✔ after it \(/mu);
    assert.match(hangs.stdout, /^✖ behind a slow hook \(/mu);
    assert.equal(hangs.stdout.split("'test timed out after 300ms'").length, 3, hangs.stdout);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test(
  "Ctrl+C stops the full suite without an error",
  { skip: process.platform === "win32" },
  async () => {
    const directory = mkdtempSync(resolve(tmpdir(), "test-output-filter-"));
    const environment = { ...process.env };
    delete environment.NODE_TEST_CONTEXT;
    const started = resolve(directory, "started");
    mkdirSync(resolve(directory, "dist/tests"), { recursive: true });
    writeFileSync(
      resolve(directory, "dist/tests/running.test.js"),
      `require("node:test")("running", () => {
         require("node:fs").writeFileSync(${JSON.stringify(started)}, "");
         return new Promise(() => setInterval(() => {}, 1000));
       });`,
    );
    // In a process group of its own, which receives the signal as a terminal's group does.
    const filter = spawn(process.execPath, [filterPath], {
      cwd: directory,
      env: environment,
      detached: true,
      stdio: ["ignore", "ignore", "pipe"],
    });
    let stderr = "";
    filter.stderr.setEncoding("utf8").on("data", (chunk: string) => (stderr += chunk));
    const closed = once(filter, "close");
    const group = filter.pid;
    assert.ok(group !== undefined);
    const endFilter = groupEnder(group);
    try {
      for (let wait = 0; wait < 500 && !existsSync(started); wait++) await delay(10);
      assert.ok(existsSync(started), stderr);
      process.kill(-group, "SIGINT");
      // The close waits for the runner too, which writes to the same error output.
      assert.deepEqual(await closed, [null, "SIGINT"]);
      assert.doesNotMatch(stderr, /Error/);
    } finally {
      endFilter();
      rmSync(directory, { recursive: true, force: true });
    }
  },
);

test(
  "the full suite's runner stops without an error when its output has no reader before the signal",
  { skip: process.platform === "win32" },
  async () => {
    const directory = mkdtempSync(resolve(tmpdir(), "test-output-filter-"));
    const environment = { ...process.env };
    delete environment.NODE_TEST_CONTEXT;
    const ended = resolve(directory, "ended");
    const file = resolve(directory, "ending.test.js");
    // Ctrl+C ends the filter and a file's process at once, and the runner can report that file before it handles the
    // signal itself. Here the file's process ends only after the runner's output has lost its reader, and no signal
    // comes at all.
    writeFileSync(
      file,
      `setInterval(() => require("node:fs").existsSync(${JSON.stringify(ended)}) && process.exit(1), 10);`,
    );
    const runner = spawn(
      process.execPath,
      [resolve(process.cwd(), "tools/test-runner/run-test-files.mjs"), file],
      { env: environment, stdio: ["ignore", "pipe", "pipe"] },
    );
    let stderr = "";
    runner.stderr.setEncoding("utf8").on("data", (chunk: string) => (stderr += chunk));
    const closed = once(runner, "close", { signal: AbortSignal.timeout(30_000) });
    try {
      runner.stdout.destroy();
      writeFileSync(ended, "");
      assert.deepEqual(await closed, [1, null]);
      assert.doesNotMatch(stderr, /Error/);
    } finally {
      if (runner.exitCode === null && runner.signalCode === null) runner.kill("SIGKILL");
      rmSync(directory, { recursive: true, force: true });
    }
  },
);

const pipedInput = /takes no standard input, so do not pipe into it/;

test("filter refuses data piped or redirected to its standard input", () => {
  const directory = mkdtempSync(resolve(tmpdir(), "test-output-filter-"));
  const environment = { ...process.env };
  delete environment.NODE_TEST_CONTEXT;
  const testFile = resolve(directory, "passing.test.mjs");
  writeFileSync(testFile, 'import test from "node:test";\ntest("passing test", () => {});\n');
  const log = resolve(directory, "log.txt");
  writeFileSync(log, "output of another command\n");
  const logFile = openSync(log, "r");
  try {
    const inputs: SpawnSyncOptions[] = [
      { input: "output of another command\n" },
      { stdio: [logFile, "pipe", "pipe"] },
    ];
    for (const input of inputs) {
      const result = spawnSync(process.execPath, [filterPath, testFile], {
        ...input,
        encoding: "utf8",
        env: environment,
      });
      assert.equal(result.status, 1, result.stderr);
      assert.match(result.stderr, pipedInput);
      assert.doesNotMatch(result.stdout, /ℹ tests/);
    }
  } finally {
    closeSync(logFile);
    rmSync(directory, { recursive: true, force: true });
  }
});

test("a pipe on standard input that stays open without data does not stop the filter", async () => {
  const directory = mkdtempSync(resolve(tmpdir(), "test-output-filter-"));
  const environment = { ...process.env };
  delete environment.NODE_TEST_CONTEXT;
  const testFile = resolve(directory, "passing.test.mjs");
  writeFileSync(testFile, 'import test from "node:test";\ntest("passing test", () => {});\n');
  // The other tests give a pipe that ends at once, as a GitHub Actions step does. This one stays open, as from ssh.
  const filter = spawn(process.execPath, [filterPath, testFile], { env: environment });
  let stdout = "";
  filter.stdout.setEncoding("utf8").on("data", (chunk: string) => (stdout += chunk));
  try {
    const closed = once(filter, "close", { signal: AbortSignal.timeout(30_000) });
    assert.deepEqual(await closed, [0, null]);
    assert.match(stdout, /ℹ pass 1/);
  } finally {
    if (filter.exitCode === null && filter.signalCode === null) filter.kill("SIGKILL");
    rmSync(directory, { recursive: true, force: true });
  }
});

test(
  "data that arrives on standard input during the full suite stops it",
  { skip: process.platform === "win32" },
  async () => {
    const directory = mkdtempSync(resolve(tmpdir(), "test-output-filter-"));
    const environment = { ...process.env };
    delete environment.NODE_TEST_CONTEXT;
    const started = resolve(directory, "started");
    mkdirSync(resolve(directory, "dist/tests"), { recursive: true });
    writeFileSync(
      resolve(directory, "dist/tests/running.test.js"),
      `require("node:test")("running", () => {
         require("node:fs").writeFileSync(${JSON.stringify(started)}, String(process.pid));
         return new Promise(() => setInterval(() => {}, 1000));
       });`,
    );
    // In a process group of its own, so that a failure leaves nothing running.
    const filter = spawn(process.execPath, [filterPath], {
      cwd: directory,
      env: environment,
      detached: true,
    });
    const group = filter.pid;
    assert.ok(group !== undefined);
    const endFilter = groupEnder(group);
    let stdout = "";
    let stderr = "";
    filter.stdout.setEncoding("utf8").on("data", (chunk: string) => (stdout += chunk));
    filter.stderr.setEncoding("utf8").on("data", (chunk: string) => (stderr += chunk));
    const closed = once(filter, "close", { signal: AbortSignal.timeout(30_000) });
    try {
      for (let wait = 0; wait < 500 && !existsSync(started); wait++) await delay(10);
      assert.ok(existsSync(started), stderr);
      filter.stdin.write("output of another command\n");
      assert.deepEqual(await closed, [1, null]);
      assert.match(stderr, pipedInput);
      assert.doesNotMatch(stdout, /ℹ tests/);

      // The test's process stops too.
      const pid = Number(readFileSync(started, "utf8"));
      const running = () => {
        try {
          return process.kill(pid, 0);
        } catch {
          return false;
        }
      };
      for (let wait = 0; wait < 500 && running(); wait++) await delay(10);
      assert.equal(running(), false);
    } finally {
      endFilter();
      rmSync(directory, { recursive: true, force: true });
    }
  },
);

test(
  "on the LXC, the whole suite goes to focused-run as this filter's run, without a pnpm script's variables, which stops on data piped late; --local too, and pnpm saying nothing of what it adds is refused",
  { skip: process.platform === "win32" },
  async () => {
    const directory = mkdtempSync(resolve(tmpdir(), "test-output-filter-"));
    // (a stand-in focused-run that keeps its arguments and environment and runs the command in its own process, as
    // focused-run's lanes do, which an end by SIGTERM leaves going)
    const focusedRun = resolve(directory, "focused-run");
    const calls = resolve(directory, "calls");
    writeFileSync(
      focusedRun,
      `#!/bin/sh\nprintf '%s\\n' "$@" > '${calls}'\nenv > '${calls}.env'\n` +
        `while [ "\${1#-}" != "$1" ]; do [ "$1" != --within ] || shift; shift; done\nFOCUSED_RUN_INSIDE=1 "$@"\n`,
    );
    chmodSync(focusedRun, 0o755);
    // (a `ps` that lists nothing: no `timeout` this suite runs under is seen)
    const noTimeout = resolve(directory, "bin");
    mkdirSync(noTimeout);
    writeFileSync(resolve(noTimeout, "ps"), "#!/bin/sh\n");
    chmodSync(resolve(noTimeout, "ps"), 0o755);
    const started = resolve(directory, "started");
    mkdirSync(resolve(directory, "dist/tests"), { recursive: true });
    writeFileSync(
      resolve(directory, "dist/tests/a.test.js"),
      `require("node:test")("ran a", () => {
         // (the mark that the filter which handed the run on says a refusal stays with the filters)
         if (process.env.FOCUSED_RUN_FROM_TEST_FILTER !== undefined) throw new Error("the mark reached a test");
         if (!process.env.HANG) return;
         require("node:fs").writeFileSync(${JSON.stringify(started)}, String(process.pid));
         return new Promise(() => setInterval(() => {}, 1000));
       });`,
    );
    // (a fixed environment, so that no setting of the caller's changes what the fixture runs; PATH for the stand-in)
    const environment: NodeJS.ProcessEnv = {
      PATH: `${noTimeout}:${process.env.PATH}`,
      FOCUSED_RUN_COMMAND: focusedRun,
    };
    const run = (args: string[], variables: NodeJS.ProcessEnv = {}) =>
      spawnSync(process.execPath, [filterPath, ...args], {
        cwd: directory,
        encoding: "utf8",
        env: { ...environment, ...variables },
      });
    try {
      // (TEST_FULL_OUTPUT is passed on as its option)
      const suite = run([], { npm_lifecycle_event: "test", TEST_FULL_OUTPUT: "1" });
      assert.equal(suite.status, 0, suite.stderr);
      assert.deepEqual(readFileSync(calls, "utf8").trimEnd().split("\n"), [
        "--wait",
        process.execPath,
        filterPath,
        "--full-output",
      ]);
      assert.match(
        suite.stdout,
        /^ℹ test-output-filter: the suite goes to focused-run.*\n(?:.*\n)*✔ ran a /mu,
      );
      const given = readFileSync(`${calls}.env`, "utf8");
      assert.doesNotMatch(given, /^(npm_lifecycle_event|TEST_FULL_OUTPUT)=/mu);
      assert.match(given, /^FOCUSED_RUN_COMMAND=/mu);
      // (a caller's FOCUSED_RUN_WITHIN bounds the wait instead)
      const bounded = run([], { FOCUSED_RUN_WITHIN: "900" });
      assert.equal(bounded.status, 0, bounded.stderr);
      assert.equal(readFileSync(calls, "utf8").split("\n")[0], process.execPath);
      // (as a `timeout` around the filter does, #8111)
      const timed = spawnSync("timeout", ["900", process.execPath, filterPath], {
        cwd: directory,
        encoding: "utf8",
        env: { ...environment, PATH: process.env.PATH },
      });
      assert.equal(timed.status, 0, timed.stderr);
      assert.match(readFileSync(calls, "utf8"), /^--within\n\d+\n/u);
      rmSync(calls);
      const here = run(["--local", "--full-output"]);
      assert.equal(here.status, 0, here.stderr);
      assert.match(
        here.stdout,
        /^ℹ test-output-filter: the suite goes to focused-run, which says where it runs \(--local keeps only up to 5 test files here\)\n/mu,
      );
      assert.equal(existsSync(calls), true);
      rmSync(calls);
      // (an option alone names no test file, and Node would find every one: it goes to focused-run too)
      const optionOnly = run(["--test-name-pattern=ran a"]);
      assert.equal(optionOnly.status, 0, optionOnly.stderr);
      assert.match(
        optionOnly.stdout,
        /^ℹ test-output-filter: a run that names no test file goes to focused-run/mu,
      );
      assert.equal(existsSync(calls), true);
      rmSync(calls);
      // (pnpm started this run and says nothing of what it adds: refused, not run here)
      const unsaid = run(["--full-output"], {
        npm_config_user_agent: "pnpm/12",
        npm_execpath: resolve(directory, "absent"),
      });
      assert.equal(unsaid.status, 1, unsaid.stdout);
      assert.match(
        unsaid.stderr,
        /^test-output-filter: the suite goes through focused-run on the LXC, and cannot: /mu,
      );
      assert.doesNotMatch(unsaid.stdout, /ran a/u);
      assert.equal(existsSync(calls), false);

      // In a process group of its own, so that a failure leaves nothing running.
      const filter = spawn(process.execPath, [filterPath], {
        cwd: directory,
        env: { ...environment, HANG: "1" },
        detached: true,
      });
      assert.ok(filter.pid !== undefined);
      const endFilter = groupEnder(filter.pid);
      let stderr = "";
      filter.stdout.resume();
      filter.stderr.setEncoding("utf8").on("data", (chunk: string) => (stderr += chunk));
      const closed = once(filter, "close", { signal: AbortSignal.timeout(30_000) });
      try {
        for (let wait = 0; wait < 1000 && !existsSync(started); wait++) await delay(10);
        assert.ok(existsSync(started), stderr);
        filter.stdin.write("output of another command\n");
        assert.deepEqual(await closed, [1, null]);
        // (said once, by this filter, not again by the one focused-run runs)
        assert.equal(stderr.split(pipedInput).length, 2, stderr);
        const pid = Number(readFileSync(started, "utf8"));
        const running = () => {
          try {
            return process.kill(pid, 0);
          } catch {
            return false;
          }
        };
        for (let wait = 0; wait < 500 && running(); wait++) await delay(10);
        assert.equal(running(), false);
      } finally {
        endFilter();
      }
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  },
);

test(
  "a run focused-run leaves on the queue (exit 3) reports its job pending with the wait for it, kept or not, and the same run again checks that job first: none queued while it runs, while sx-job reports no state or the record cannot be read, a new one once it ended",
  { skip: process.platform === "win32" },
  () => {
    const directory = mkdtempSync(resolve(tmpdir(), "test-output-filter-"));
    spawnSync("git", ["init", "-q"], { cwd: directory });
    mkdirSync(resolve(directory, "dist/tests"), { recursive: true });
    // (a stand-in focused-run that leaves job q1 on the queue as sx-job's wait cap does, or with `bound` as its own
    // bound does, or with `ends` exits 0)
    const focusedRun = resolve(directory, "focused-run");
    const calls = resolve(directory, "calls");
    writeFileSync(
      focusedRun,
      `#!/bin/sh\necho run >> '${calls}'\n[ -e '${directory}/ends' ] && exit 0\n` +
        `[ -e '${directory}/bound' ] && echo 'focused-run: queue job q1 not ended at 540 s, 0.9 of the 600 s tool timeout' >&2 && exit 3\n` +
        "echo 'sx-job wait: NOT ENDED: the cap ended this wait, not the jobs: 1 of 1 still run; to wait on: sx-job wait q1 --max 50m' >&2\nexit 3\n",
    );
    mkdirSync(resolve(directory, "bin"));
    const sxJob = resolve(directory, "bin/sx-job");
    const answers = (shell: string) => writeFileSync(sxJob, `#!/bin/sh\n${shell}\n`);
    chmodSync(focusedRun, 0o755);
    answers("exit 9");
    chmodSync(sxJob, 0o755);
    const run = () =>
      spawnSync(process.execPath, [filterPath], {
        cwd: directory,
        encoding: "utf8",
        env: {
          PATH: `${resolve(directory, "bin")}:${process.env.PATH}`,
          FOCUSED_RUN_COMMAND: focusedRun,
        },
      });
    const pending =
      "ℹ test-output-filter: result pending: queue job q1 has not ended, which is no failure; `sx-job wait q1` waits " +
      "for its result\n";
    const runs = () => readFileSync(calls, "utf8").split("\n").length - 1;
    const record = resolve(directory, ".git/test-output-filter-pending.json");
    try {
      // (a git folder the record cannot be written to, which root writes all the same: the result is pending anyway)
      if (process.getuid?.() !== 0) {
        chmodSync(resolve(directory, ".git"), 0o555);
        const unkept = run();
        chmodSync(resolve(directory, ".git"), 0o755);
        assert.deepEqual([unkept.status, unkept.stdout.endsWith(pending)], [3, true]);
        assert.match(
          unkept.stdout,
          /^ℹ test-output-filter: queue job q1 is not kept for a rerun to check /mu,
        );
        rmSync(calls);
      }
      const left = run();
      assert.equal(left.status, 3, left.stderr);
      assert.ok(left.stdout.endsWith(pending), left.stdout);
      assert.match(left.stderr, /to wait on: sx-job wait q1 /u);
      answers(`echo '[{"state": "running"}]'`);
      const again = run();
      assert.deepEqual(
        [again.status, again.stdout.endsWith(pending), runs()],
        [3, true, 1],
        again.stdout,
      );
      // (sx-job's answer for a state it cannot read, as for a job it no longer keeps)
      answers("echo '[]'; exit 1");
      const unread = run();
      assert.deepEqual([unread.status, runs()], [1, 1], unread.stdout);
      assert.match(
        unread.stderr,
        /^test-output-filter: an earlier run of this left queue job q1 pending, and sx-job status q1 reports no state \(exit 1: \): .*; nothing queued$/mu,
      );
      const kept = readFileSync(record, "utf8");
      // (a record that is no JSON, and one that cannot be read at all)
      for (const spoil of [
        () => writeFileSync(record, "{"),
        () => (rmSync(record), mkdirSync(record)),
      ]) {
        spoil();
        const unreadable = run();
        assert.deepEqual([unreadable.status, runs()], [1, 1], unreadable.stdout);
        assert.match(
          unreadable.stderr,
          /^test-output-filter: the record of runs left pending, .* cannot be read /mu,
        );
      }
      rmSync(record, { recursive: true });
      writeFileSync(record, kept);
      answers(`echo '[{"state": "done"}]'`);
      writeFileSync(resolve(directory, "ends"), "");
      const ended = run();
      assert.equal(ended.status, 0, ended.stderr);
      assert.match(
        ended.stdout,
        /^ℹ test-output-filter: queue job q1, which an earlier run of this left pending, has ended \(done\): `sx-job wait q1` gives its result; this run queues a new one$/mu,
      );
      assert.equal(runs(), 2);
      // (forgotten once ended: the next run checks no job, and queues one its bound leaves)
      answers("exit 2");
      rmSync(resolve(directory, "ends"));
      writeFileSync(resolve(directory, "bound"), "");
      const bounded = run();
      assert.deepEqual([bounded.status, bounded.stdout.endsWith(pending), runs()], [3, true, 3]);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  },
);

test(
  "a stopped suite run lists each file it cut off or never started without a result, and one whose list cannot be written runs its tests all the same (#8135)",
  { skip: process.platform === "win32" },
  () => {
    const directory = mkdtempSync(resolve(tmpdir(), "test-output-filter-"));
    const [stops, next] = ["a.test.cjs", "b.test.cjs"].map((name) => resolve(directory, name));
    // (its parent is the runner)
    writeFileSync(
      stops!,
      `require("node:test")("stops the run", () => { process.kill(process.ppid, "SIGTERM"); return new Promise(() => setInterval(() => {}, 1000)); });`,
    );
    writeFileSync(next!, `require("node:test")("b", () => {});`);
    const run = (list: string, ...files: string[]) => {
      const environment: NodeJS.ProcessEnv = {
        ...process.env,
        TEST_FILES_AT_ONCE: "1",
        TEST_FILES_NAMED: resolve(directory, list),
      };
      delete environment.NODE_TEST_CONTEXT;
      const runner = resolve(process.cwd(), "tools/test-runner/run-test-files.mjs");
      return spawnSync(process.execPath, [runner, ...files], {
        encoding: "utf8",
        env: environment,
      });
    };
    try {
      const stopped = run("list.txt", stops!, next!);
      assert.equal(stopped.status, 1, stopped.stderr);
      assert.equal(
        readFileSync(resolve(directory, "list.txt"), "utf8"),
        [stops, next].map((file) => `${file}\tno result: the run did not end\n`).join(""),
      );
      const unwritten = run("absent/list.txt", next!);
      assert.equal(unwritten.status, 0, unwritten.stderr);
      assert.match(unwritten.stdout, /ℹ pass 1/);
      assert.match(unwritten.stderr, /^run-test-files: the list of its test files: ENOENT/mu);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  },
);
