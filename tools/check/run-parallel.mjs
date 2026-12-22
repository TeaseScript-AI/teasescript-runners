// Runs package scripts side by side, no more at once than `stepsAtOnce` gives (one under `VERIFY_SERIAL=1`), started in
// the order given, each to its end: a failed step stops no
// other, so one run shows every failure (#2106). Each step's output prints together when it ends, after `[name] PASS`,
// `FAIL` or `ABORTED` and its seconds; a failed step's leftover descendants (its session) are stopped. SIGINT and
// SIGTERM stop every running step, labelled `ABORTED`, and start no other. The last line says what ran, failed and did
// not run (`summaryLine`). A script named twice is refused before any step runs, since each step is reported by its
// name:
//
//   node tools/check/run-parallel.mjs <package script>...
//   node tools/check/run-parallel.mjs --list <file>
//
// `--list` runs the package scripts a text file lists, one per line, so that two branches adding a step at different places
// merge by themselves, the end included (`listedSteps`; `check:pretest`'s, in `tools/check/check-pretest-steps.txt`,
// longest first, so that a step waiting for room does not lengthen the run).
//
// Exit status: the first failed step's, or 130 or 143 for a signal that came first, else 0. `runSteps` does the same for another tool, and
// leaves the last line to it.

import { spawn, spawnSync } from "node:child_process";
import { openSync, closeSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { jobGate, stepEnv } from "./steps-at-once.mjs";

function signalTree(child, signal) {
  if (!child.pid) return;
  if (process.platform === "win32") {
    return (
      spawnSync("taskkill", ["/pid", String(child.pid), "/t", "/f"], { stdio: "ignore" }).status ===
      0
    );
  } else {
    let group = true;
    try {
      // pnpm and shell scripts can outlive their immediate parent.
      process.kill(-child.pid, signal);
    } catch (error) {
      if (error.code !== "ESRCH") throw error;
      group = false;
    }
    // pnpm runs a script in a process group of its own, inside the session `detached` made for the step
    const session = spawnSync("pkill", [
      `-${signal.replace(/^SIG/u, "")}`,
      "-s",
      String(child.pid),
    ]);
    return group || session.status === 0;
  }
}

/** Stops `child`'s session, escalating to SIGKILL after a grace period; resolves when that is done. */
function stopTree(child) {
  if (!signalTree(child, "SIGTERM")) return Promise.resolve();
  return new Promise((resolve) =>
    setTimeout(() => {
      signalTree(child, "SIGKILL");
      resolve();
    }, 2000),
  );
}

/**
 * `ran: …; failed: …; not run: …` for `steps`, each `{ name, status }`: a step that ended (`PASS` or `FAIL`) ran, one
 * that failed is also named under failed, and any other status (stopped, never started) did not run but `PENDING`, a
 * step whose result is still to come, which a last part names, `result pending: …`, where there is one. An empty list
 * reads `none`.
 */
export function summaryLine(steps) {
  const list = (names) => (names.length > 0 ? names.join(", ") : "none");
  const named = (keep) => list(steps.filter(keep).map(({ name }) => name));
  const pending = steps.some(({ status }) => status === "PENDING");
  return (
    `ran: ${named(({ status }) => status === "PASS" || status === "FAIL")}; ` +
    `failed: ${named(({ status }) => status === "FAIL")}; ` +
    `not run: ${named(({ status }) => !["PASS", "FAIL", "PENDING"].includes(status))}` +
    (pending ? `; result pending: ${named(({ status }) => status === "PENDING")}` : "")
  );
}

/**
 * Runs the package scripts `names` as the header says, and returns each one's `{ name, status }` (`PASS`, `FAIL`,
 * `ABORTED`, or `NOT RUN` for a step a signal kept from starting) and the exit status; `gate` (default: the job's,
 * `jobGate`) holds how many run at once.
 */
export async function runSteps(names, { gate = jobGate() } = {}) {
  const repeated = new Set(names.filter((name, index) => names.indexOf(name) !== index));
  if (repeated.size > 0)
    throw new Error(`a step is named more than once: ${[...repeated].join(", ")}`);
  const scratch = mkdtempSync(join(tmpdir(), "verification-"));
  const children = new Set();
  const status = new Map(names.map((name) => [name, "NOT RUN"]));
  const stopping = [];
  // (the steps a signal stopped, labelled ABORTED whatever their exit)
  const aborted = new Set();
  let signalled = false;
  let exitCode = 0;
  const onSignal = (code) => () => {
    if (signalled) return;
    signalled = true;
    if (exitCode === 0) exitCode = code;
    for (const child of children) {
      aborted.add(child);
      stopping.push(stopTree(child));
    }
  };
  const interrupt = onSignal(130);
  const terminate = onSignal(143);
  process.on("SIGINT", interrupt);
  process.on("SIGTERM", terminate);

  async function run(name, index) {
    const path = join(scratch, `${index}.log`);
    const fd = openSync(path, "w");
    const start = performance.now();
    let child;
    try {
      child = spawn("pnpm", ["run", name], {
        stdio: ["ignore", fd, fd],
        env: stepEnv(),
        detached: process.platform !== "win32",
        shell: process.platform === "win32",
      });
    } finally {
      closeSync(fd);
    }
    children.add(child);
    await new Promise((resolve) => {
      let failure = null;
      child.on("error", (error) => (failure = error.message));
      child.on("close", (code, signal) => {
        children.delete(child);
        const result =
          code === 0 && failure === null ? "PASS" : aborted.has(child) ? "ABORTED" : "FAIL";
        status.set(name, result);
        console.log(`\n[${name}] ${result} (${((performance.now() - start) / 1000).toFixed(2)}s)`);
        process.stdout.write(readFileSync(path));
        if (result === "FAIL") {
          console.error(`${name}: ${failure ?? (signal ? `signal ${signal}` : `exit ${code}`)}`);
          // (a spawn error closes with a negative system code, which reads as 1)
          if (exitCode === 0) exitCode = failure === null && code > 0 ? code : 1;
          stopping.push(stopTree(child));
        }
        resolve();
      });
    });
  }

  try {
    await Promise.all(
      names.map((name, index) => gate(() => (signalled ? null : run(name, index)))),
    );
    // Keep each escalation deadline even if pnpm exits before a stubborn descendant.
    await Promise.all(stopping);
  } finally {
    process.removeListener("SIGINT", interrupt);
    process.removeListener("SIGTERM", terminate);
    rmSync(scratch, { recursive: true, force: true });
  }
  return { steps: names.map((name) => ({ name, status: status.get(name) })), exitCode };
}

/**
 * The package scripts `text` lists, one per line, a line beginning `#` and an empty one aside: at least one, each a script of
 * `pkg`. Throws naming what is wrong, and `file`, where the text is from.
 */
export function listedSteps(pkg, text, file) {
  const names = text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("#"));
  if (names.length === 0) throw new Error(`${file} lists no package script`);
  const unknown = names.filter((name) => !Object.hasOwn(pkg.scripts ?? {}, name));
  if (unknown.length > 0)
    throw new Error(`${file} lists what is not a package script: ${unknown.join(", ")}`);
  return names;
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  if (args[0] === "--list" && args.length !== 2)
    throw new Error("usage: node tools/check/run-parallel.mjs --list <file>");
  const names =
    args[0] === "--list"
      ? listedSteps(
          JSON.parse(readFileSync("package.json", "utf8")),
          readFileSync(args[1], "utf8"),
          args[1],
        )
      : args;
  if (names.length === 0) throw new Error("Pass package script names to run.");
  // (runSteps's handlers stop the steps; these keep a signal from killing the process until it exits, so one that comes
  // while the last line waits for a slow reader changes neither the line nor the status)
  for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => {});
  const { steps, exitCode } = await runSteps(names);
  console.log(`\n${summaryLine(steps)}`);
  process.exitCode = exitCode;
}
