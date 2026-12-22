// Runs `node --test` with the arguments given (`node tools/test-runner/node-test.mjs ARG...`), and in a queue job, where
// `SX_CORES` is set, no more test files at once than its core hint allows (`filesAtOnce`, #6703). Elsewhere, as CI and a
// developer's machine run it, it adds nothing: Node's own default stands. It creates no stop-learning marker, which only
// the full suite's launch does (#6702).
import { spawn } from "node:child_process";
import { coreBudget, filesAtOnce, queueCores } from "./test-files-at-once.mjs";

/** Node's arguments for `args`: `--test`, then in a queue job (`env.SX_CORES`) its files at once, then `args`. */
export function nodeTestArguments(args, env = process.env) {
  const capped =
    queueCores(env) === null
      ? []
      : [
          `--test-concurrency=${filesAtOnce({ cores: coreBudget({ queue: queueCores(env) }) - 1, limitMib: null })}`,
        ];
  return ["--test", ...capped, ...args];
}

if (import.meta.main) {
  const child = spawn(process.execPath, nodeTestArguments(process.argv.slice(2)), {
    stdio: "inherit",
  });
  // (a stop sent to this process alone reaches Node's runner too, which cancels its files as `node --test` does)
  const forward = (signal) => child.kill(signal);
  for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, forward);
  child.on("error", (error) => {
    throw error;
  });
  child.on("exit", (code, signal) => {
    if (signal === null) process.exit(code ?? 1);
    process.removeListener(signal, forward);
    process.kill(process.pid, signal);
  });
}
