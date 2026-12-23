import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { BOUND_SECONDS } from "../runner-test-support.mjs";
import { FROZEN_STOP_MS, trackInFlight } from "./test-in-flight.mjs";

/** How long a run here may take to come to its end by itself, which no passing run waits out. */
const BOUND_MS = BOUND_SECONDS * 1000;

/**
 * A tracker on hand-made events and a hand-set clock: `emit(type, data)`, `at(ms)`, `look()`, the lines written, and in
 * `acts` the files given to `stop` and the calls of `end`. A `stopAfter` of null leaves the tracker its own default.
 */
function tracker(after = 300_000, stopAfter = 900_000, late = Infinity) {
  const listeners = new Map();
  const lines = [];
  const acts = [];
  let clock = 0;
  const look = trackInFlight((type, listener) => listeners.set(type, listener), {
    after,
    ...(stopAfter === null ? {} : { stopAfter }),
    late,
    stop: (file) => (acts.push(`stop ${file}`), file.includes("unowned") ? 0 : 1),
    end: () => acts.push("end"),
    write: (line) => lines.push(line.trim()),
    now: () => clock,
    every: () => {},
  });
  return {
    emit: (type, data) => listeners.get(type)(data),
    at: (ms) => void (clock = ms),
    look,
    lines,
    acts,
  };
}

test("by default a silent file is stopped at 30 minutes, in a run that freezes every file at 45", () => {
  const names = ["RETAINED_SURVEY", "RETAINED_FREEZE", "RETAINED_MEASURE"];
  const cases = [
    [{}, 30 * 60_000],
    [{ RETAINED_FREEZE: "0" }, 30 * 60_000],
    [{ RETAINED_SURVEY: "/tmp/survey" }, FROZEN_STOP_MS],
    [{ RETAINED_MEASURE: "/tmp/measure" }, FROZEN_STOP_MS],
    [{ RETAINED_FREEZE: "all" }, FROZEN_STOP_MS],
  ];
  for (const [env, stopAt] of cases) {
    const saved = names.map((name) => process.env[name]);
    for (const name of names) delete process.env[name];
    Object.assign(process.env, env);
    let run;
    try {
      run = tracker(300_000, null);
    } finally {
      names.forEach((name, index) =>
        saved[index] === undefined ? delete process.env[name] : (process.env[name] = saved[index]),
      );
    }
    const file = "/r/dist/tests/silent.test.js";
    run.emit("test:dequeue", { file, name: file, nesting: 0 });
    run.emit("test:dequeue", { file, entryFile: file, name: "first", nesting: 0 });
    run.emit("test:complete", { file, entryFile: file, name: "first", nesting: 0 });
    run.at(stopAt - 1);
    run.look();
    assert.deepEqual(run.acts, [], JSON.stringify(env));
    run.at(stopAt);
    run.look();
    assert.deepEqual(run.acts, [`stop ${file}`], JSON.stringify(env));
  }
});

test("a file's innermost test is named once the file has gone the threshold without a test beginning or ending, and again each threshold after", () => {
  const { emit, at, look, lines } = tracker();
  emit("test:dequeue", {
    file: "/r/dist/tests/a.test.js",
    name: "/r/dist/tests/a.test.js",
    nesting: 0,
  });
  emit("test:dequeue", { file: "/r/dist/tests/a.test.js", name: "outer", nesting: 0 });
  at(1_000);
  emit("test:dequeue", { file: "/r/dist/tests/a.test.js", name: "inner", nesting: 1 });
  at(300_999);
  look();
  assert.deepEqual(lines, []);
  at(301_000);
  look();
  at(400_000);
  look();
  at(601_000);
  look();
  assert.equal(lines.length, 2);
  assert.match(
    lines[0],
    /^test-in-flight: 5m 0s without a test beginning or ending in .*a\.test\.js › outer › inner$/u,
  );
  assert.match(lines[1], /^test-in-flight: 10m 0s without .* › outer › inner$/u);
});

test("a test that ends restarts its file's clock at its parent, the file alone between its tests, and a finished file is dropped", () => {
  const { emit, at, look, lines } = tracker();
  const file = "/r/dist/tests/b.test.js";
  emit("test:dequeue", { file, name: file, nesting: 0 });
  emit("test:dequeue", { file, name: "outer", nesting: 0 });
  emit("test:dequeue", { file, name: "first", nesting: 1 });
  at(200_000);
  emit("test:complete", { file, name: "first", nesting: 1 });
  at(400_000);
  look();
  assert.deepEqual(lines, [], "200 s since the last test ended");
  at(500_000);
  look();
  assert.match(lines[0], /^test-in-flight: 5m 0s without .*b\.test\.js › outer$/u);
  emit("test:complete", { file, name: "outer", nesting: 0 });
  at(800_000);
  look();
  assert.match(
    lines[1],
    /^test-in-flight: 5m 0s without .*b\.test\.js$/u,
    "between top-level tests",
  );
  emit("test:complete", { file, name: file, nesting: 0 });
  at(2_000_000);
  look();
  assert.equal(lines.length, 2);
});

test("events without the file's own entry, or that it cannot place, never throw", () => {
  const { emit, at, look, lines } = tracker();
  const file = "/r/dist/tests/c.test.js";
  emit("test:complete", { file, name: "never began", nesting: 2 });
  emit("test:dequeue", { file, name: "outer", nesting: 0 });
  emit("test:dequeue", { file, name: "inner", nesting: 1 });
  emit("test:complete", { file, name: "inner", nesting: 1 });
  emit("test:complete", { file, name: "outer", nesting: 0 });
  emit("test:complete", { file, name: "outer", nesting: 0 });
  emit("test:dequeue", { file: undefined, name: "loose", nesting: 0 });
  at(400_000);
  look();
  assert.match(lines.join("\n"), /^test-in-flight: 6m 40s without .* › loose$/u);
});

// Child events carry `entryFile`, the file whose process ran them, as Node's runner gives them; `file` is where the
// test was registered. The stub `stop` ends nothing for a file whose path says `unowned`.
test("a file with no test running is stopped once it has gone the stop time without a test beginning or ending, the run ended once if one still runs at the next look, and again after progress; a running test is not stopped", () => {
  const { emit, at, look, lines, acts } = tracker();
  const idle = "/r/dist/tests/idle.test.js";
  const other = "/r/dist/tests/other.test.js";
  const busy = "/r/dist/tests/busy.test.js";
  const unowned = "/r/dist/tests/unowned.test.js";
  for (const file of [idle, other, busy, unowned])
    emit("test:dequeue", { file, name: file, nesting: 0 });
  emit("test:dequeue", { file: idle, entryFile: idle, name: "first", nesting: 0 });
  emit("test:dequeue", {
    file: "/r/dist/tests/helpers/h.js",
    entryFile: busy,
    name: "long",
    nesting: 0,
  });
  at(100_000);
  emit("test:complete", { file: idle, entryFile: idle, name: "first", nesting: 0 });
  emit("test:dequeue", { file: other, entryFile: other, name: other, nesting: 0 });
  emit("test:complete", { file: other, entryFile: other, name: other, nesting: 0 });
  emit("test:dequeue", { file: unowned, entryFile: unowned, name: "t", nesting: 0 });
  emit("test:complete", { file: unowned, entryFile: unowned, name: "t", nesting: 0 });
  at(999_999);
  look();
  assert.deepEqual(acts, [], "899 s since each idle file's test ended");
  at(1_000_000);
  look();
  assert.deepEqual(
    acts,
    [`stop ${idle}`, `stop ${other}`, `stop ${unowned}`],
    "the helper's test still runs",
  );
  assert.match(
    lines.find((line) => line.includes(" stopped ")) ?? lines.join("\n"),
    /^test-in-flight: stopped .*idle\.test\.js: 15m 0s without a test beginning or ending, none of its tests running$/u,
  );
  assert.ok(
    lines.some((line) => /unowned\.test\.js: 15m 0s .*, so it is not stopped$/u.test(line)),
    lines.join("\n"),
  );
  at(1_060_000);
  look();
  assert.deepEqual(
    acts.slice(3),
    ["end"],
    "ended once for two files that still run, never for one not stopped",
  );
  assert.match(
    lines.at(-1),
    /^test-in-flight: .*\.test\.js still runs after it was stopped; ending the run$/u,
  );
  emit("test:dequeue", { file: idle, entryFile: idle, name: "second", nesting: 0 });
  emit("test:complete", { file: idle, entryFile: idle, name: "second", nesting: 0 });
  at(2_000_000);
  look();
  assert.deepEqual(
    acts.slice(4),
    [`stop ${idle}`],
    "a file that went on is stopped again, the run not ended again",
  );
  const alone = tracker();
  alone.emit("test:dequeue", { file: unowned, name: unowned, nesting: 0 });
  alone.at(900_000);
  alone.look();
  alone.at(960_000);
  alone.look();
  assert.deepEqual(alone.acts, [`stop ${unowned}`], "a file no stop reached does not end the run");
});

// node:test's `run()` refuses to run files from inside a test file, so a script of its own runs the hung file and
// follows it. The script is a file, not `node -e`: `run()` gives its files' processes this process's `execArgv`, which
// would carry the `-e` code into them. On a loaded machine the threshold can pass before the hung subtest begins, so an
// earlier line may rightly name the file or `outer` alone.
test("a real hung file is named down to its hung subtest from node:test's own events", () => {
  const directory = mkdtempSync(join(tmpdir(), "test-in-flight-"));
  try {
    const file = join(directory, "hung.test.mjs");
    writeFileSync(
      file,
      [
        'import test from "node:test";',
        'test("outer", async (t) => {',
        '  await t.test("inner passes", () => {});',
        '  await t.test("inner hangs", () => new Promise(() => setInterval(() => {}, 1000)));',
        "});",
        "",
      ].join("\n"),
    );
    const tracker = pathToFileURL(join(import.meta.dirname, "test-in-flight.mjs")).href;
    const script = [
      'import { run } from "node:test";',
      `import { trackInFlight } from ${JSON.stringify(tracker)};`,
      "const controller = new AbortController();",
      `const stream = run({ files: [${JSON.stringify(file)}], isolation: "process", signal: controller.signal });`,
      "const write = (line) => {",
      "  process.stdout.write(line);",
      '  if (line.includes(" › inner hangs")) controller.abort();',
      "};",
      `setTimeout(() => controller.abort(), ${BOUND_MS}).unref();`,
      "trackInFlight((type, listener) => stream.on(type, listener), { after: 200, look: 50, write });",
      'stream.on("data", () => {});',
    ].join("\n");
    const follower = join(directory, "follow.mjs");
    writeFileSync(follower, script);
    const { NODE_TEST_CONTEXT: _, ...env } = process.env;
    const result = spawnSync(process.execPath, [follower], {
      env,
      encoding: "utf8",
      timeout: 2 * BOUND_MS,
    });
    const lines = result.stdout.split("\n").filter(Boolean);
    assert.match(
      lines.find((line) => line.includes(" › inner hangs")) ?? lines.join("\n"),
      /^test-in-flight: \d+m \d+s without a test beginning or ending in .*hung\.test\.mjs › outer › inner hangs$/u,
      result.stderr,
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

// The other file's test waits until the follower has seen the first fail, so a stop that ended every file's process
// would fail it. The machine's load decides how soon each file's test begins and how soon the runner reports a stopped
// file's end: so the follower's clock stands until the first file's test has ended and the other's has begun, and its
// `end` does nothing. Its own child with the file as last argument is no runner's and must survive.
test(
  "a real file whose process outlives its tests is stopped with the process it started and fails, while the run's other file passes",
  { skip: process.platform !== "linux" && "the stop reads Linux's /proc" },
  () => {
    const directory = mkdtempSync(join(tmpdir(), "test-in-flight-"));
    const started = join(directory, "started");
    const control = join(directory, "control");
    try {
      const lingers = join(directory, "lingers.test.mjs");
      writeFileSync(
        lingers,
        [
          'import { spawn } from "node:child_process";',
          'import { writeFileSync } from "node:fs";',
          'import test from "node:test";',
          'test("leaves a process running", () => {',
          '  const { pid } = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });',
          `  writeFileSync(${JSON.stringify(started)}, String(pid));`,
          "});",
          "",
        ].join("\n"),
      );
      const passes = join(directory, "passes.test.mjs");
      const marker = join(directory, "stopped");
      writeFileSync(
        passes,
        [
          'import { existsSync } from "node:fs";',
          'import test from "node:test";',
          'test("passes", () => new Promise((done) => {',
          `  const timer = setInterval(() => existsSync(${JSON.stringify(marker)}) && (clearInterval(timer), done()), 20);`,
          "}));",
          "",
        ].join("\n"),
      );
      const tracker = pathToFileURL(join(import.meta.dirname, "test-in-flight.mjs")).href;
      const script = [
        'import { spawn } from "node:child_process";',
        'import { writeFileSync } from "node:fs";',
        'import { run } from "node:test";',
        `import { trackInFlight } from ${JSON.stringify(tracker)};`,
        `const other = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)", ${JSON.stringify(lingers)}], { stdio: "ignore" });`,
        `writeFileSync(${JSON.stringify(control)}, String(other.pid));`,
        "other.unref();",
        "const controller = new AbortController();",
        `setTimeout(() => (process.stdout.write("cancelled\\n"), controller.abort()), ${BOUND_MS}).unref();`,
        "const { signal } = controller;",
        `const stream = run({ files: ${JSON.stringify([lingers, passes])}, concurrency: 2, isolation: "process", signal });`,
        "const write = (line) => process.stdout.write(line);",
        'const awaited = new Set(["test:complete leaves a process running", "test:dequeue passes"]);',
        "const now = () => (awaited.size === 0 ? 2_000 : 0);",
        "trackInFlight((type, listener) => stream.on(type, listener), { stopAfter: 2_000, look: 100, write, now, end: () => {} });",
        'for (const type of ["test:complete", "test:dequeue"]) stream.on(type, ({ name }) => awaited.delete(`${type} ${name}`));',
        'stream.on("test:pass", (data) => data.nesting === 0 && write(`pass ${data.name}\\n`));',
        'stream.on("test:fail", (data) => {',
        "  if (data.nesting !== 0) return;",
        "  write(`fail ${data.name}\\n`);",
        `  writeFileSync(${JSON.stringify(marker)}, "");`,
        "});",
        'stream.on("data", () => {});',
      ].join("\n");
      const follower = join(directory, "follow.mjs");
      writeFileSync(follower, script);
      const { NODE_TEST_CONTEXT: _, ...env } = process.env;
      const result = spawnSync(process.execPath, [follower], {
        env,
        encoding: "utf8",
        timeout: 2 * BOUND_MS,
      });
      const lines = result.stdout.split("\n").filter(Boolean);
      assert.match(
        lines.find((line) => line.includes(" stopped ")) ?? lines.join("\n"),
        /^test-in-flight: stopped .*lingers\.test\.mjs: /u,
        result.stderr,
      );
      assert.ok(lines.includes(`fail ${lingers}`), lines.join("\n"));
      assert.ok(lines.includes("pass passes"), lines.join("\n"));
      assert.ok(!lines.includes("cancelled"), lines.join("\n"));
      const pid = Number(readFileSync(started, "utf8"));
      // (an ended process stays visible until its new parent reaps it)
      const wait = new Int32Array(new SharedArrayBuffer(4));
      const until = performance.now() + BOUND_MS;
      while (alive(pid) && performance.now() < until) Atomics.wait(wait, 0, 0, 50);
      assert.ok(!alive(pid), `the process the file started, ${pid}, still runs`);
      assert.ok(alive(Number(readFileSync(control, "utf8"))), "the follower's own child was ended");
    } finally {
      for (const left of [started, control])
        if (existsSync(left)) alive(Number(readFileSync(left, "utf8")), "SIGKILL");
      rmSync(directory, { recursive: true, force: true });
    }
  },
);

/** Whether `pid` is a process, sending it `signal` (by default none). */
function alive(pid, signal = 0) {
  try {
    process.kill(pid, signal);
    return true;
  } catch {
    return false;
  }
}

test("once the run has gone its late time, each look names every running file's innermost test, a busy one too (#3299)", () => {
  const { emit, at, look, lines } = tracker(Infinity, Infinity, 540_000);
  const file = "/r/dist/tests/a.test.js";
  emit("test:dequeue", { file, name: file, nesting: 0 });
  emit("test:dequeue", { file, name: "outer", nesting: 0 });
  at(539_999);
  look();
  assert.deepEqual(lines, []);
  at(540_000);
  emit("test:complete", { file, name: "outer", nesting: 0, details: { passed: true } });
  emit("test:dequeue", { file, name: "next", nesting: 0 });
  look();
  at(600_000);
  look();
  assert.deepEqual(
    lines.map((line) => line.replace(/ in .*a\.test\.js/u, " in a.test.js")),
    [
      "test-in-flight: the run has gone 9m 0s; each file still running:",
      "test-in-flight: 0m 0s without a test beginning or ending in a.test.js › next",
      "test-in-flight: the run has gone 10m 0s; each file still running:",
      "test-in-flight: 1m 0s without a test beginning or ending in a.test.js › next",
    ],
  );
});
