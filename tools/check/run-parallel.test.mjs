import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, test } from "node:test";
import { summaryLine } from "./run-parallel.mjs";
import { availableParallelism } from "node:os";
import {
  PER_STEP_MIB,
  RESERVE_MIB,
  STEPS_WORTH_ASKING,
  stepGate,
  stepSizing,
  stepsAtOnce,
} from "./steps-at-once.mjs";
import {
  awaitFile,
  idleBounded,
  killRecorded,
  spawnTool,
  waitFor,
} from "../runner-test-support.mjs";

const runner = fileURLToPath(new URL("./run-parallel.mjs", import.meta.url));

function fixture(t, sources) {
  const cwd = mkdtempSync(join(tmpdir(), "verification-test-"));
  // (after hooks run in the order they are registered: the recorded process's kill, then the folder's removal)
  killRecorded(t, cwd, "pid");
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const scripts = {};
  for (const [name, source] of Object.entries(sources)) {
    writeFileSync(join(cwd, `${name}.mjs`), source);
    scripts[name] = `node ${name}.mjs`;
  }
  writeFileSync(join(cwd, "package.json"), JSON.stringify({ scripts }));
  return cwd;
}

function start(t, cwd, names, serial = false, atOnce = 2) {
  // (`output` both streams in arrival order, `stdout` alone, whose order is the runner's: the last line is read there)
  return spawnTool(t, process.execPath, [runner, ...names], {
    cwd,
    env: { ...process.env, VERIFY_SERIAL: serial ? "1" : "0", VERIFY_AT_ONCE: String(atOnce) },
  });
}

const record = `import { appendFileSync, existsSync, writeFileSync } from 'node:fs';`;

test("parallel commands run once, at most as many at once as asked, in order; serial route runs once in order (#7280)", async (t) => {
  // (under a cap of 2, `third` starts only once `first` has ended, which it does half a second after `second` started)
  const cwd = fixture(t, {
    first: `${record} appendFileSync('events', 'first-start\\n');
      if (process.env.VERIFY_SERIAL !== '1') { ${awaitFile("second-ready", "second to start beside it")}
        await new Promise((resolve) => setTimeout(resolve, 500)); }
      appendFileSync('events', 'first-end\\n');`,
    second: `${record} appendFileSync('events', 'second-start\\n'); writeFileSync('second-ready', '');
      console.error('visible warning');
      if (process.env.VERIFY_SERIAL !== '1') ${awaitFile("third-ready", "third to start after first")}
      appendFileSync('events', 'second-end\\n');`,
    third: `${record} appendFileSync('events', 'third-start\\n'); writeFileSync('third-ready', '');
      appendFileSync('events', 'third-end\\n');`,
  });
  for (const serial of [false, true]) {
    const result = await start(t, cwd, ["first", "second", "third"], serial).done;
    assert.equal(result.code, 0, result.output);
    assert.match(result.output, /visible warning/);
    const events = readFileSync(join(cwd, "events"), "utf8").trim().split("\n");
    const steps = ["first", "second", "third"];
    assert.deepEqual(
      [...events].sort(),
      steps.flatMap((step) => [`${step}-end`, `${step}-start`]).sort(),
    );
    if (serial)
      assert.deepEqual(
        events,
        steps.flatMap((step) => [`${step}-start`, `${step}-end`]),
      );
    else {
      let running = 0;
      const most = Math.max(
        ...events.map((event) => (running += event.endsWith("-start") ? 1 : -1)),
      );
      assert.equal(most, 2, events.join(", "));
      assert.ok(events.indexOf("third-start") > events.indexOf("first-end"), events.join(", "));
    }
    for (const file of ["events", "second-ready", "third-ready"]) rmSync(join(cwd, file));
  }
});

test("steps at once: one per core, as many as fit in the job's memory at the reserve plus a step's share, at least one; VERIFY_SERIAL and VERIFY_AT_ONCE set it (#7280)", () => {
  const fit = (steps) => RESERVE_MIB + steps * PER_STEP_MIB;
  assert.equal(stepsAtOnce({ env: {}, cores: 4, limitMib: null }), 4);
  assert.equal(stepsAtOnce({ env: {}, cores: 4, limitMib: fit(4) }), 4);
  assert.equal(stepsAtOnce({ env: {}, cores: 2, limitMib: fit(6) }), 2);
  assert.equal(stepsAtOnce({ env: {}, cores: 4, limitMib: fit(3) - 1 }), 2);
  assert.equal(stepsAtOnce({ env: {}, cores: 4, limitMib: fit(0) }), 1);
  assert.equal(stepsAtOnce({ env: {}, cores: 0, limitMib: null }), 1);
  // (the job's memory as the test runner reads it: `SX_MEM_MIB` lowers a visible cgroup limit, never raises it)
  assert.equal(stepsAtOnce({ env: { SX_MEM_MIB: String(fit(1)) }, cores: 4 }), 1);
  assert.equal(stepsAtOnce({ env: { VERIFY_SERIAL: "1", VERIFY_AT_ONCE: "3" }, cores: 4 }), 1);
  assert.equal(stepsAtOnce({ env: { VERIFY_AT_ONCE: "6" }, cores: 1, limitMib: fit(1) }), 6);
  for (const value of ["0", "", "2.5", "two"])
    assert.throws(() => stepsAtOnce({ env: { VERIFY_AT_ONCE: value } }), /VERIFY_AT_ONCE/u);
  // (what a run its memory alone held back asks for: one step more, up to STEPS_WORTH_ASKING, #7280)
  const ask = (options) => stepSizing({ env: {}, cores: 16, ...options }).ask;
  assert.equal(ask({ limitMib: fit(0) }), fit(2));
  assert.equal(ask({ limitMib: fit(STEPS_WORTH_ASKING - 1) }), fit(STEPS_WORTH_ASKING));
  assert.equal(ask({ limitMib: fit(STEPS_WORTH_ASKING) }), null);
  assert.equal(ask({ cores: 2, limitMib: fit(2) }), null);
  assert.equal(ask({ limitMib: null }), null);
  assert.equal(stepSizing({ env: { VERIFY_AT_ONCE: "1" }, cores: 16, limitMib: fit(1) }).ask, null);
});

test("the gate starts its tasks in order, at most its number at a time, each as one before it ends, and says once when one first waits (#7280)", async () => {
  let held = 0;
  const gate = stepGate(2, () => (held += 1));
  const started = [];
  const finish = new Map();
  const task = (name) => () => {
    started.push(name);
    return new Promise((resolve) => finish.set(name, () => resolve(name)));
  };
  const results = [gate(task("a")), gate(task("b"))];
  assert.equal(held, 0);
  results.push(gate(task("c")), gate(task("d")));
  assert.equal(held, 1);
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  await settle();
  assert.deepEqual(started, ["a", "b"]);
  finish.get("b")();
  await settle();
  assert.deepEqual(started, ["a", "b", "c"]);
  finish.get("a")();
  finish.get("c")();
  await settle();
  assert.deepEqual(started, ["a", "b", "c", "d"]);
  finish.get("d")();
  assert.deepEqual(await Promise.all(results), ["a", "b", "c", "d"]);
  // (a task that throws rejects its own result and frees its place)
  const failing = stepGate(1);
  await assert.rejects(
    failing(() => {
      throw new Error("refused");
    }),
    /refused/u,
  );
  assert.equal(await failing(() => "next"), "next");
});

test("a run its memory alone held back writes the cap at which one more step would run in SX_MEM_BOUND, a run where no step waits writes nothing, and no step sees the file (#7280)", async (t) => {
  // (two cores at least, so that the memory and not the cores hold the steps to one)
  if (availableParallelism() < 2) return t.skip("one CPU");
  const saw = `import { writeFileSync } from 'node:fs'; writeFileSync('saw', process.env.SX_MEM_BOUND ?? '');`;
  const cwd = fixture(t, { a: saw, b: "" });
  const marker = join(cwd, "mem-bound");
  const env = {
    ...process.env,
    SX_MEM_MIB: String(RESERVE_MIB + PER_STEP_MIB),
    SX_MEM_BOUND: marker,
  };
  for (const name of ["VERIFY_SERIAL", "VERIFY_AT_ONCE", "SX_CORES"]) delete env[name];
  const alone = await spawnTool(t, process.execPath, [runner, "a"], { cwd, env }).done;
  assert.equal(alone.code, 0, alone.output);
  assert.equal(existsSync(marker), false);
  const held = await spawnTool(t, process.execPath, [runner, "a", "b"], { cwd, env }).done;
  assert.equal(held.code, 0, held.output);
  assert.equal(readFileSync(marker, "utf8"), `${RESERVE_MIB + 2 * PER_STEP_MIB}\n`);
  assert.equal(readFileSync(join(cwd, "saw"), "utf8"), "");
});

test("a failed step stops no other, serial or parallel; the last line names what ran, failed and did not run (#2106)", async (t) => {
  // (`later` ends only after run-parallel has reported the failure, when the abort it no longer does would come)
  const cwd = fixture(t, {
    failure: "console.error('distinct failure diagnostic'); process.exit(7);",
    later: `${record} ${awaitFile("release", "the failure to be reported")} appendFileSync('events', 'later-end\\n');`,
  });
  for (const serial of [false, true]) {
    const run = start(t, cwd, ["failure", "later"], serial);
    await waitFor(
      "run-parallel to report the failed step",
      () => run.output().includes("[failure] FAIL"),
      run.child,
    );
    writeFileSync(join(cwd, "release"), "");
    const result = await run.done;
    assert.equal(result.code, 7, result.output);
    assert.match(result.output, /distinct failure diagnostic/);
    assert.match(result.output, /\[failure\] FAIL/);
    assert.match(result.output, /\[later\] PASS/);
    assert.equal(readFileSync(join(cwd, "events"), "utf8"), "later-end\n");
    assert.equal(
      result.stdout.trimEnd().split("\n").at(-1),
      "ran: failure, later; failed: failure; not run: none",
    );
    for (const file of ["events", "release"]) rmSync(join(cwd, file));
  }
});

test("--list runs the package scripts a file lists, in its order, and refuses a list of what is not a script or no file (#2440)", async (t) => {
  const cwd = fixture(t, { a: "", b: "" });
  writeFileSync(join(cwd, "steps.txt"), "# the steps\nb\na\n");
  writeFileSync(join(cwd, "bad.txt"), "a\nc\n");
  const listed = await start(t, cwd, ["--list", "steps.txt"], true).done;
  assert.equal(listed.code, 0, listed.output);
  assert.equal(listed.stdout.trim().split("\n").at(-1), "ran: b, a; failed: none; not run: none");
  assert.match(listed.stdout, /\[b\] PASS[\s\S]*\[a\] PASS/u);
  const refused = await start(t, cwd, ["--list", "bad.txt"]).done;
  assert.equal(refused.code, 1, refused.output);
  assert.match(refused.stderr, /bad\.txt lists what is not a package script: c/u);
  // Without its file, `--list` is a usage error, not a package script to run.
  const bare = await start(t, cwd, ["--list"]).done;
  assert.equal(bare.code, 1, bare.output);
  assert.match(bare.stderr, /usage: node tools\/check\/run-parallel\.mjs --list <file>/u);
  assert.doesNotMatch(bare.stdout, /ran:/u);
});

test("a step named twice, given or listed, is refused before any step runs (#2455)", async (t) => {
  const cwd = fixture(t, { a: "", b: "" });
  writeFileSync(join(cwd, "steps.txt"), "a\nb\na\n");
  for (const args of [
    ["a", "b", "a"],
    ["--list", "steps.txt"],
  ]) {
    const refused = await start(t, cwd, args).done;
    assert.equal(refused.code, 1, refused.output);
    assert.match(refused.stderr, /a step is named more than once: a\n/u);
    assert.doesNotMatch(refused.stdout, /\[a\]|ran:/u);
  }
});

test("a step pnpm cannot start fails with exit 1 and is named", async (t) => {
  const cwd = fixture(t, { first: "" });
  // (no pnpm on PATH: the spawn itself fails)
  const { code, output, stdout } = await spawnTool(t, process.execPath, [runner, "first"], {
    cwd,
    env: { ...process.env, PATH: cwd },
  }).done;
  assert.equal(code, 1, output);
  assert.match(output, /\[first\] FAIL/u);
  assert.match(output, /first: spawn pnpm ENOENT/u);
  assert.equal(stdout.trimEnd().split("\n").at(-1), "ran: first; failed: first; not run: none");
});

test("summaryLine names each step that ended under ran, a failed one also under failed, and every other under not run", () => {
  assert.equal(summaryLine([]), "ran: none; failed: none; not run: none");
  assert.equal(
    summaryLine([
      { name: "a", status: "PASS" },
      { name: "b", status: "FAIL" },
      { name: "c", status: "ABORTED" },
      { name: "d", status: "NOT RUN" },
    ]),
    "ran: a, b; failed: b; not run: c, d",
  );
});

// Process-group assertions target the POSIX environment used by repository CI.
describe("process cleanup", { concurrency: true }, () => {
  for (const reason of ["parent-failure", "SIGINT", "SIGTERM"]) {
    test(
      `${reason} stops pnpm descendants, including a child that ignores termination; a signal starts no step waiting for its turn (#7280)`,
      { skip: process.platform === "win32", concurrency: true },
      async (t) => {
        const cwd = fixture(t, {
          waiting: `import { existsSync } from 'node:fs'; import { spawn } from 'node:child_process';
        spawn(process.execPath, ['-e', "process.on('SIGTERM', () => {}); require('node:fs').writeFileSync('pid', String(process.pid)); ${idleBounded}"], {stdio:'inherit'});
        ${reason === "parent-failure" ? `${awaitFile("pid", "its descendant to start")} process.exit(9);` : idleBounded}`,
          later: `import { writeFileSync } from 'node:fs'; writeFileSync('later-ran', '');`,
        });
        // (one at a time: `later` waits for its turn while `waiting` runs)
        const { child, done } = start(t, cwd, ["waiting", "later"], false, 1);
        const pid = await waitFor(
          "the descendant that ignores SIGTERM to start",
          () => Number(readFileSync(join(cwd, "pid"), "utf8")),
          child,
        );
        if (reason === "SIGINT" || reason === "SIGTERM") child.kill(reason);
        const result = await done;
        assert.equal(
          result.code,
          reason === "parent-failure" ? 9 : reason === "SIGINT" ? 130 : 143,
          result.output,
        );
        // A step that failed on its own is a failure; one a signal stopped is ABORTED, and did not run.
        const failed = result.output.includes("[waiting] FAIL");
        const aborted = result.output.includes("[waiting] ABORTED");
        assert.ok(
          reason === "parent-failure" ? failed && !aborted : aborted && !failed,
          result.output,
        );
        assert.equal(
          result.stdout.trimEnd().split("\n").at(-1),
          reason === "parent-failure"
            ? "ran: waiting, later; failed: waiting; not run: none"
            : "ran: none; failed: none; not run: waiting, later",
        );
        assert.equal(existsSync(join(cwd, "later-ran")), reason === "parent-failure");
        await waitFor(
          "the descendant that ignores SIGTERM to end, after run-parallel's SIGKILL",
          () => {
            try {
              process.kill(pid, 0);
              return (
                process.platform === "linux" &&
                /\) Z /.test(readFileSync(`/proc/${pid}/stat`, "utf8"))
              );
            } catch (error) {
              if (error.code === "ESRCH") return true;
              throw error;
            }
          },
        );
      },
    );
  }
});
