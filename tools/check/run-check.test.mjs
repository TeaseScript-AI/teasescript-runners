import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { constants, tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { pretestSteps } from "./run-check.mjs";
import { pendingLine } from "../test-runner/queue-pending.mjs";
import {
  bounded,
  idleBounded,
  killRecorded,
  spawnTool,
  slowReader,
  waitFor,
} from "../runner-test-support.mjs";

const tool = fileURLToPath(new URL("./run-check.mjs", import.meta.url));

/**
 * A package shaped as the repository's: `check:pretest` runs `lint` and `format` from run-parallel's list, `build`
 * runs `build:player` through run-parallel, and a stand-in suite. Each part exits with `exits`' status (0 if unnamed)
 * and records its run, `BUILD_SOURCEMAPS` and whether it sees `SX_MEM_BOUND`. The part `waits` names (`build` or `suite`) instead starts a descendant
 * that writes its pid to `pid` and waits, ignoring SIGTERM in the build alone.
 */
function fixture(t, exits, waits = null) {
  const cwd = mkdtempSync(join(tmpdir(), "run-check-test-"));
  // (after hooks run in the order they are registered: the recorded process's kill, then the folder's removal)
  killRecorded(t, cwd, "pid");
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const part = (name) =>
    "import { appendFileSync } from 'node:fs'; import { spawn } from 'node:child_process'; " +
    `appendFileSync('ran', '${name} ' + process.env.BUILD_SOURCEMAPS + (process.env.SX_MEM_BOUND ? ' sees SX_MEM_BOUND' : '') + '\\n'); ` +
    (name === waits
      ? `spawn(process.execPath, ['-e', "${name === "build" ? "process.on('SIGTERM', () => {}); " : ""}` +
        `require('node:fs').writeFileSync('pid', String(process.pid)); ${idleBounded}"], ` +
        `{ stdio: 'inherit' }); ${idleBounded}`
      : `process.exit(${exits[name] ?? 0});`);
  const scripts = {
    "check:pretest": "node tools/check/run-parallel.mjs --list steps.txt",
    build: "node tools/check/run-parallel.mjs build:player",
    "build:player": "node build.mjs",
  };
  writeFileSync(join(cwd, "steps.txt"), "lint\nformat\n");
  for (const name of ["lint", "format"]) {
    writeFileSync(join(cwd, `${name}.mjs`), part(name));
    scripts[name] = `node ${name}.mjs`;
  }
  writeFileSync(join(cwd, "build.mjs"), part("build"));
  mkdirSync(join(cwd, "tools", "check"), { recursive: true });
  mkdirSync(join(cwd, "tools", "test-runner"));
  writeFileSync(join(cwd, "tools", "test-output-filter.mjs"), part("suite"));
  for (const module of [
    "check/run-parallel.mjs",
    "check/steps-at-once.mjs",
    "test-runner/test-files-at-once.mjs",
  ])
    writeFileSync(
      join(cwd, "tools", module),
      readFileSync(new URL(`../${module}`, import.meta.url)),
    );
  writeFileSync(join(cwd, "package.json"), JSON.stringify({ scripts }));
  return cwd;
}

// (`SX_MEM_BOUND`: the queue job's memory marker, which no part sees)
const environment = {
  ...process.env,
  VERIFY_SERIAL: "1",
  BUILD_SOURCEMAPS: "1",
  SX_MEM_BOUND: "/nonexistent/sx-mem-bound",
};

/** `pnpm run check`'s run in `cwd`: its status, the parts that ran, its last line and its output. */
function outcome(cwd, status, stdout, stderr) {
  const ran = existsSync(join(cwd, "ran")) ? readFileSync(join(cwd, "ran"), "utf8") : "";
  return {
    status,
    ran: ran.trim().split("\n"),
    last: stdout.trimEnd().split("\n").at(-1),
    output: stdout + stderr,
  };
}

async function run(t, exits) {
  const cwd = fixture(t, exits);
  const { code, stdout, stderr } = await spawnTool(t, process.execPath, [tool], {
    cwd,
    env: environment,
  }).done;
  return outcome(cwd, code, stdout, stderr);
}

test("a failed check before the tests stops no other part: the build and the suite still run (#2106)", async (t) => {
  const result = await run(t, { lint: 3 });
  assert.equal(result.status, 3, result.output);
  assert.deepEqual(result.ran, ["lint 1", "format 1", "build 0", "suite 1"]);
  assert.equal(result.last, "ran: lint, format, build, test suite; failed: lint; not run: none");
});

test("a failed build stops the suite, and the last line says it did not run and why (#2106)", async (t) => {
  const result = await run(t, { format: 4, build: 2 });
  assert.equal(result.status, 4, result.output);
  assert.deepEqual(result.ran, ["lint 1", "format 1", "build 0"]);
  assert.equal(
    result.last,
    "ran: lint, format, build; failed: format, build; not run: test suite (the build failed)",
  );
});

test("a run that passes, and one whose suite fails, also with exit 3, name every part in the last line", async (t) => {
  const passing = await run(t, {});
  assert.equal(passing.status, 0, passing.output);
  assert.equal(passing.last, "ran: lint, format, build, test suite; failed: none; not run: none");
  // (exit 3 without the filter's pending line, focused-run's for a job not ended, is a failure)
  const failing = await run(t, { suite: 3 });
  assert.equal(failing.status, 3, failing.output);
  assert.equal(
    failing.last,
    "ran: lint, format, build, test suite; failed: test suite; not run: none",
  );
});

test("a suite whose queue job focused-run left running is pending, named with its job and the wait in the last line, exit 3", async (t) => {
  const cwd = fixture(t, {});
  writeFileSync(
    join(cwd, "tools", "test-output-filter.mjs"),
    `process.stdout.write(${JSON.stringify(pendingLine("q1"))}); process.exitCode = 3;`,
  );
  const { code, stdout, stderr } = await spawnTool(t, process.execPath, [tool], {
    cwd,
    env: environment,
  }).done;
  const pending = outcome(cwd, code, stdout, stderr);
  assert.equal(pending.status, 3, pending.output);
  assert.equal(
    pending.last,
    "ran: lint, format, build; failed: none; not run: none; result pending: test suite (queue job q1: `sx-job wait q1`)",
  );
});

test("the checks before the tests are check:pretest's run-parallel list, and another form is refused", () => {
  const pkg = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8"));
  // the repository's: listed in a text file, one per line, so that steps added at different places merge (#2440)
  assert.equal(
    pkg.scripts["check:pretest"],
    "node tools/check/run-parallel.mjs --list tools/check/check-pretest-steps.txt",
  );
  const read = (file) => readFileSync(new URL(`../../${file}`, import.meta.url), "utf8");
  assert.ok(pretestSteps(pkg, read).includes("test:verification"));
  const scripts = {
    "check:pretest": "node tools/check/run-parallel.mjs --list steps.txt",
    a: "",
    "b:c": "",
  };
  const listed = (text) => pretestSteps({ scripts }, () => text);
  assert.deepEqual(listed("# what runs\nb:c\n\n  a  \n"), ["b:c", "a"]);
  assert.throws(() => listed("# nothing\n\n"), { message: "steps.txt lists no package script" });
  for (const script of [
    undefined,
    "node tools/check/run-parallel.mjs a b:c",
    "pnpm run a && node tools/check/run-parallel.mjs b",
    "pnpm run a",
  ])
    assert.throws(() => pretestSteps({ scripts: { "check:pretest": script } }), {
      message: "check:pretest is not one `node tools/check/run-parallel.mjs --list <file>` call",
    });
});

/** `pid`'s parent, from `/proc`. */
function parentOf(pid) {
  const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
  return Number(stat.slice(stat.lastIndexOf(") ") + 2).split(" ")[1]);
}

/** The ancestor of `pid` that the runner `runner` started: the part `pid` runs under. */
function partOf(runner, pid) {
  let part = pid;
  for (let parent = parentOf(part); parent !== runner; parent = parentOf(part)) {
    if (parent <= 1) throw new Error(`process ${pid} is not under the runner ${runner}`);
    part = parent;
  }
  return part;
}

/** Whether `pid` has a handler for `signal`: the caught-signal mask of its `/proc` status. */
function handles(pid, signal) {
  const status = readFileSync(`/proc/${pid}/status`, "utf8");
  const caught = BigInt(`0x${/^SigCgt:\s*([0-9a-f]+)$/mu.exec(status)[1]}`);
  return ((caught >> BigInt(constants.signals[signal] - 1)) & 1n) === 1n;
}

// Process-group assertions target the POSIX environment used by repository CI.
test(
  "a signal to its process group, as a terminal or a harness sends it, stops the running part as the part handles it; the status is the first failure's or the signal's, and the last line comes once, after (#2106)",
  // (repeated signals: the slow-reader case below, which sends them from the first to after the last line)
  { skip: process.platform === "win32" },
  async (t) => {
    const stopped = "ran: lint, format; failed: none; not run: build, test suite (stopped)";
    for (const [waits, exits, signal, status, last] of [
      ["build", {}, "SIGTERM", 143, stopped],
      ["build", {}, "SIGINT", 130, stopped],
      ["build", { lint: 3 }, "SIGTERM", 3, stopped.replace("failed: none", "failed: lint")],
      ["suite", {}, "SIGTERM", 143, "ran: lint, format, build; failed: none; not run: test suite"],
    ]) {
      const cwd = fixture(t, exits, waits);
      // (its own process group, as a terminal's job or a harness's command has)
      const child = spawn(process.execPath, [tool], { cwd, env: environment, detached: true });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (chunk) => (stdout += chunk));
      child.stderr.on("data", (chunk) => (stderr += chunk));
      const group = (signal) => {
        try {
          process.kill(-child.pid, signal);
        } catch (error) {
          if (error.code !== "ESRCH") throw error;
        }
      };
      t.after(() => group("SIGKILL"));
      const closed = new Promise((resolve) => child.on("close", resolve));
      const pid = await waitFor(
        `the ${waits}'s descendant to start`,
        () => Number(readFileSync(join(cwd, "pid"), "utf8")),
        child,
      );
      const at = `${waits}, ${JSON.stringify(exits)}, ${signal}`;
      // (the build's part is pnpm, which runs its script in a process group of its own and passes a signal on only
      // once it handles it; before, the signal ends pnpm alone and the build runs on, a window that a loaded host
      // stretches past the descendant's start (#3454). The suite's part has no handler: the signal reaches it as it is)
      if (waits === "build")
        await waitFor(
          `pnpm to handle ${signal} (${at})`,
          () => {
            try {
              return handles(partOf(child.pid, pid), signal);
            } catch (error) {
              // (a process of the line ended, which nothing but a failure does before the signal)
              if (error.code !== "ENOENT") throw error;
              throw new Error(`A process of the build ended before pnpm handled ${signal} (${at})`);
            }
          },
          child,
        );
      group(signal);
      const result = outcome(cwd, await bounded(closed, `the run to end (${at})`), stdout, stderr);
      assert.equal(result.status, status, `${at}: ${result.output}`);
      assert.equal(result.last, last, at);
      assert.equal(stdout.split(`\n${last}\n`).length, 2, `${at}: the last line once: ${stdout}`);
      // (the descendant ends, or is a zombie its parent has not reaped: in the build, run-parallel's own escalation
      // stops the one that ignores SIGTERM before run-parallel ends; a survivor fails the wait, naming it)
      await waitFor(`the ${waits}'s descendant to end (${at})`, () => {
        try {
          process.kill(pid, 0);
          return /\) Z /u.test(readFileSync(`/proc/${pid}/stat`, "utf8"));
        } catch (error) {
          if (error.code === "ESRCH" || error.code === "ENOENT") return true;
          throw error;
        }
      });
    }
  },
);

test(
  "a part that SIGTERM or SIGINT ended before run-check handled any signal counts as stopped, and no later part starts; one SIGKILL ended has failed (#2549)",
  { skip: process.platform === "win32" },
  async (t) => {
    // (no signal reaches run-check: the order a loaded CI host once showed, the part's close handled before
    // run-check's own SIGTERM, taken to its end; pnpm ends by the signal it got once its script has)
    const stopped = "ran: lint, format; failed: none; not run: build, test suite (stopped)";
    const suite = "ran: lint, format, build; failed: none; not run: test suite";
    for (const [waits, signal, status, last] of [
      ["suite", "SIGTERM", 143, suite],
      ["suite", "SIGINT", 130, suite],
      ["build", "SIGTERM", 143, stopped],
      [
        "build",
        "SIGKILL",
        1,
        "ran: lint, format, build; failed: build; not run: test suite (the build failed)",
      ],
    ]) {
      const cwd = fixture(t, {}, waits);
      const { child, done } = spawnTool(t, process.execPath, [tool], { cwd, env: environment });
      const pid = await waitFor(
        `the ${waits}'s descendant to start`,
        () => Number(readFileSync(join(cwd, "pid"), "utf8")),
        child,
      );
      // (the descendant and its ancestors up to the part run-check started, each of which holds or waits on the part's
      // output; the build's descendant, which ignores SIGTERM, run-parallel stops. The part goes first, while nothing
      // can have ended it; one below it may have ended already, as a shell whose command was signalled, or a step that
      // run-parallel's own handler stopped)
      const line = [pid];
      for (let next = pid; ;) {
        next = parentOf(next);
        if (next === child.pid) break;
        line.push(next);
      }
      const [part, ...below] = line.reverse();
      process.kill(part, signal);
      for (const each of below)
        try {
          process.kill(each, signal);
        } catch (error) {
          if (error.code !== "ESRCH") throw error;
        }
      const result = await done;
      const at = `${waits}, ${signal}: ${result.output}`;
      assert.deepEqual([result.code, result.signal], [status, null], at);
      assert.equal(result.stdout.trimEnd().split("\n").at(-1), last, at);
      assert.equal(result.stdout.split(`\n${last}\n`).length, 2, at);
    }
  },
);

test(
  "a signal while the last line waits for a slow reader changes neither the status nor the last line, for run-check and for run-parallel alone (#2106)",
  { skip: process.platform === "win32" },
  async (t) => {
    for (const [args, waits, last] of [
      [[tool], "suite", "ran: lint, format, build; failed: none; not run: test suite"],
      [
        ["tools/check/run-parallel.mjs", "build:player"],
        "build",
        "ran: none; failed: none; not run: build:player",
      ],
    ]) {
      const cwd = fixture(t, {}, waits);
      const result = await slowReader(t, {
        cwd,
        args,
        env: environment,
        ready: "pid",
        groupSignal: true,
      });
      const at = `${args.join(" ")}: ${result.stdout}${result.stderr}`;
      assert.deepEqual([result.code, result.signal], [143, null], at);
      assert.ok(result.stdout.endsWith(`\n${last}\n`), at);
      assert.equal(result.stdout.split(last).length, 2, at);
    }
  },
);
