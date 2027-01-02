// How many check steps run at once, and the gate that holds them to it (#7280): `run-parallel.mjs`'s steps and
// `tools/check-changed.mjs`'s checks share it. The figure comes from the cores and the memory the job has, read as the
// test runner reads them (`coreBudget`, `jobMemoryMib`: the queue's hints and the visible cgroup limits, #6673): one
// step per core, and no more than fit in the job's memory at `RESERVE_MIB` plus `PER_STEP_MIB` a step.
// `VERIFY_SERIAL=1` runs one at a time, and `VERIFY_AT_ONCE=N` runs N, whatever the job has.

import { coreBudget, jobMemoryMib } from "../test-runner/test-files-at-once.mjs";

// (#7280: on the queue, check:pretest and a broad check-changed --quick peaked at most 5,635 MiB at two at once, 8,627
// at three and 7,630 at four; so four run under a queue job's cap of 12,288 MiB, two under the laptop's 6,848. One
// always runs, even where it does not fit.)
export const RESERVE_MIB = 2048;
export const PER_STEP_MIB = 2400;

/**
 * The steps to run at once with `cores` under `limitMib` (`null`: no limit), at least one.
 * `env`'s `VERIFY_SERIAL=1` makes it one and `VERIFY_AT_ONCE` (a positive whole number) that number, without reading
 * the job.
 */
export function stepsAtOnce({ env = process.env, cores, limitMib } = {}) {
  if (env.VERIFY_SERIAL === "1") return 1;
  if (env.VERIFY_AT_ONCE !== undefined) {
    const value = env.VERIFY_AT_ONCE;
    const number = /^[0-9]+$/u.test(value) ? Number(value) : NaN;
    if (!Number.isSafeInteger(number) || number < 1)
      throw new Error(`VERIFY_AT_ONCE is not a positive whole number: ${JSON.stringify(value)}`);
    return number;
  }
  const most = Math.max(1, cores ?? coreBudget());
  const limit = limitMib === undefined ? jobMemoryMib({ env }) : limitMib;
  if (limit === null) return most;
  return Math.min(most, Math.max(1, Math.floor((limit - RESERVE_MIB) / PER_STEP_MIB)));
}

/**
 * A gate that runs the tasks given to it, at most `atOnce` (default: the job's, `stepsAtOnce`) at a time, started in the
 * order given, the next as one ends; what it returns resolves or rejects as the task does.
 */
export function stepGate(atOnce = stepsAtOnce()) {
  let running = 0;
  const waiting = [];
  const next = () => {
    while (running < atOnce && waiting.length > 0) {
      const { task, resolve, reject } = waiting.shift();
      running += 1;
      // (each outcome reaches the task's own promise, so this chain never rejects)
      void Promise.resolve()
        .then(task)
        .then(resolve, reject)
        .finally(() => {
          running -= 1;
          next();
        });
    }
  };
  return (task) =>
    new Promise((resolve, reject) => {
      waiting.push({ task, resolve, reject });
      next();
    });
}
