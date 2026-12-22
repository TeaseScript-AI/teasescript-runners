// `pnpm run check`, in three parts (#2106):
//
// 1. the checks before the tests: the steps `check:pretest` runs, each to its end, through `tools/check/run-parallel.mjs`;
// 2. whatever they found, the build (`pnpm run build`), without UI source maps (`BUILD_SOURCEMAPS=0`, the build's
//    alone: in the suite's environment, the variable would keep focused-run from sending it to the queue);
// 3. when the build passed, the compiled suite (`tools/test-output-filter.mjs`). It runs what the build wrote, so after a
//    failed build it does not run: it would test stale or missing code. No check before the tests writes what it runs.
//    A suite whose queue job focused-run left running (exit 3 with the filter's `PENDING` line) has its result pending.
//
// The last line names what ran, failed and did not run (`summaryLine`), the suite with why when it did not run, and a
// pending suite with its job and the command that waits for its result.
//
// SIGINT and SIGTERM: it passes the signal to the running part and starts no other; a part either signal ended counts
// as stopped by it even when that end is handled before the signal (#2549), and one another signal ended before any
// stop as failed. It kills nothing itself and has no deadline of its own: the part stops as it handles the signal
// (run-parallel stops the process groups it made, and is the only one to escalate to SIGKILL). A part's output is
// relayed, not inherited, so its end is the end of every process still writing that output, a run-parallel finishing
// its escalation included; the last line follows that end, once, whatever signals come later.
// The parts run in its own process group, so a signal to that group (a terminal's Ctrl-C, a harness's stop) reaches
// them as it reaches it. Exit status: the first failed part's, or 130 or 143 for a signal that came first, else 3 for a
// pending suite, else 0. A signal that comes after the last line's write has finished can still end the process, by
// that signal, as it exits.
// `VERIFY_SERIAL=1` runs the checks before the tests one after another.

import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { listedSteps, runSteps, summaryLine } from "./run-parallel.mjs";
import { stepEnv } from "./steps-at-once.mjs";
import { PENDING } from "../test-runner/queue-pending.mjs";

/**
 * The steps of `pkg`'s `check:pretest`, which must be one `tools/check/run-parallel.mjs --list <file>` call: those the file
 * holds (`listedSteps`), read by `read`.
 */
export function pretestSteps(pkg, read = (file) => readFileSync(file, "utf8")) {
  const script = pkg.scripts?.["check:pretest"] ?? "";
  const listed = /^node tools\/check\/run-parallel\.mjs --list (\S+)$/u.exec(script);
  if (listed === null)
    throw new Error(
      "check:pretest is not one `node tools/check/run-parallel.mjs --list <file>` call",
    );
  return listedSteps(pkg, read(listed[1]), listed[1]);
}

const SIGNALS = { SIGINT: 130, SIGTERM: 143 };

async function main() {
  const pkg = JSON.parse(readFileSync("package.json", "utf8"));
  let signalled = 0;
  let running = null;
  // (installed until the process exits, the last line's write included: a later signal is passed on to a running part
  // too, but the status stays the first's)
  for (const [signal, code] of Object.entries(SIGNALS))
    process.on(signal, () => {
      if (signalled === 0) signalled = code;
      running?.kill(signal);
    });
  const pnpm = "pnpm";
  /**
   * A part's run: `PASS`, `FAIL`, or `ABORTED` when a signal stopped it, its exit status (1 for a spawn error), and the
   * end of its standard output.
   */
  const part = (command, args, env = process.env) =>
    new Promise((resolve) => {
      let failed = false;
      let tail = "";
      // (its output relayed, so the part ends when every process writing it has: the last line then comes after it)
      running = spawn(command, args, {
        stdio: ["inherit", "pipe", "pipe"],
        env: stepEnv(env),
        shell: process.platform === "win32" && command === pnpm,
      });
      running.stdout.pipe(process.stdout, { end: false });
      running.stdout
        .setEncoding("utf8")
        .on("data", (chunk) => (tail = (tail + chunk).slice(-8192)));
      running.stderr.pipe(process.stderr, { end: false });
      running.on("error", (error) => {
        failed = true;
        console.error(`${args.join(" ")}: ${error.message}`);
      });
      running.on("close", (code, signal) => {
        running = null;
        // (a part SIGINT or SIGTERM ended was stopped by it, whether run-check's own handler has run yet or not)
        if (signalled === 0 && Object.hasOwn(SIGNALS, signal)) signalled = SIGNALS[signal];
        if (code === 0 && !failed) resolve({ status: "PASS", code: 0, tail });
        else if (signalled !== 0) resolve({ status: "ABORTED", code: signalled, tail });
        else resolve({ status: "FAIL", code: !failed && code > 0 ? code : 1, tail });
      });
    });

  const pretest = await runSteps(pretestSteps(pkg));
  const steps = [...pretest.steps];
  let exitCode = pretest.exitCode;
  let pending = false;
  const fail = (code) => {
    if (exitCode === 0) exitCode = code;
  };
  const build =
    signalled === 0
      ? await part(pnpm, ["run", "build"], { ...process.env, BUILD_SOURCEMAPS: "0" })
      : null;
  steps.push({ name: "build", status: build?.status ?? "NOT RUN" });
  if (build !== null && build.status !== "PASS") fail(build.code);
  if (build?.status === "PASS" && signalled === 0) {
    const suite = await part(process.execPath, ["tools/test-output-filter.mjs"]);
    const job =
      suite.status === "FAIL" && suite.code === 3 ? PENDING.exec(suite.tail)?.[1] : undefined;
    if (job === undefined) {
      steps.push({ name: "test suite", status: suite.status });
      if (suite.status !== "PASS") fail(suite.code);
    } else {
      steps.push({
        name: `test suite (queue job ${job}: \`sx-job wait ${job}\`)`,
        status: "PENDING",
      });
      pending = true;
    }
  } else
    steps.push({
      name: `test suite (${signalled !== 0 ? "stopped" : "the build failed"})`,
      status: "NOT RUN",
    });
  if (signalled !== 0) fail(signalled);
  if (pending) fail(3);
  console.log(`\n${summaryLine(steps)}`);
  process.exitCode = exitCode;
}

if (import.meta.main) await main();
