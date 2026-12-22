// How many check steps run at once, and the gate that holds them to it (#7280): `run-parallel.mjs`'s steps and
// `tools/check-changed.mjs`'s checks share it. The figure comes from the cores and the memory the job has, read as the
// test runner reads them (`coreBudget`, `jobMemoryMib`: the queue's hints and the visible cgroup limits, #6673): one
// step per core, and no more than fit in the job's memory at `RESERVE_MIB` plus `PER_STEP_MIB` a step.
// `VERIFY_SERIAL=1` runs one at a time, and `VERIFY_AT_ONCE=N` runs N, whatever the job has.
// Where the job's memory alone held a run below `STEPS_WORTH_ASKING` and a step had to wait, `jobGate` writes the cap at
// which one more would run in the file `SX_MEM_BOUND` names, and the queue gives the next run at least that cap.
// Its steps get the environment without it (`stepEnv`), so that a runner or a test inside a step does not answer for
// the job.

import { writeFileSync } from "node:fs";
import { coreBudget, jobMemoryMib } from "../test-runner/test-files-at-once.mjs";

// (#7280: on the queue, check:pretest and a broad check-changed --quick peaked at most 5,635 MiB at two at once, 8,627
// at three and 7,630 at four; so four run at the 11,851 MiB check:pretest's history gets, two at the 9,092 a new
// command got. One always runs, even where it does not fit.)
export const RESERVE_MIB = 2048;
export const PER_STEP_MIB = 2400;
// (on truenas check:pretest took 335 s at four against 273 s with all at once, its peak flat from three on; the figure
// rests on lint's cost, which #7281 is about)
export const STEPS_WORTH_ASKING = 4;

/**
 * `{ atOnce, ask }`: the steps to run at once with `cores` under `limitMib` (`null`: no limit), at least one, and the
 * cap in MiB at which one more would run where the memory alone held them below `STEPS_WORTH_ASKING`, else `null`.
 * `env`'s `VERIFY_SERIAL=1` makes it one and `VERIFY_AT_ONCE` (a positive whole number) that number, without reading
 * the job, and asks for nothing.
 */
export function stepSizing({ env = process.env, cores, limitMib } = {}) {
  if (env.VERIFY_SERIAL === "1") return { atOnce: 1, ask: null };
  if (env.VERIFY_AT_ONCE !== undefined) {
    const value = env.VERIFY_AT_ONCE;
    const number = /^[0-9]+$/u.test(value) ? Number(value) : NaN;
    if (!Number.isSafeInteger(number) || number < 1)
      throw new Error(`VERIFY_AT_ONCE is not a positive whole number: ${JSON.stringify(value)}`);
    return { atOnce: number, ask: null };
  }
  const most = Math.max(1, cores ?? coreBudget());
  const limit = limitMib === undefined ? jobMemoryMib({ env }) : limitMib;
  if (limit === null) return { atOnce: most, ask: null };
  const fit = Math.max(1, Math.floor((limit - RESERVE_MIB) / PER_STEP_MIB));
  if (fit >= most) return { atOnce: most, ask: null };
  return {
    atOnce: fit,
    ask: fit < STEPS_WORTH_ASKING ? RESERVE_MIB + (fit + 1) * PER_STEP_MIB : null,
  };
}

/** `stepSizing`'s steps at once. */
export function stepsAtOnce(options) {
  return stepSizing(options).atOnce;
}

/**
 * The gate `stepSizing` sizes for this job, which writes its `ask` in the file `env.SX_MEM_BOUND` names once a step has
 * to wait for its turn; one it cannot write is named on stderr and changes no step.
 */
export function jobGate({ env = process.env, cores, limitMib } = {}) {
  const { atOnce, ask } = stepSizing({ env, cores, limitMib });
  const marker = env.SX_MEM_BOUND;
  return stepGate(
    atOnce,
    ask === null || !marker
      ? null
      : () => {
          try {
            writeFileSync(marker, `${ask}\n`);
          } catch (error) {
            process.stderr.write(`steps-at-once: cannot write SX_MEM_BOUND: ${error.message}\n`);
          }
        },
  );
}

/** `env` without `SX_MEM_BOUND`, for a step's process. */
export function stepEnv(env = process.env) {
  const { SX_MEM_BOUND: _marker, ...rest } = env;
  return rest;
}

/**
 * A gate that runs the tasks given to it, at most `atOnce` at a time, started in the order given, the next as one ends;
 * what it returns resolves or rejects as the task does. `held`, where given, runs once, when a task first has to wait.
 */
export function stepGate(atOnce, held = null) {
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
      if (waiting.length > 0 && held !== null) {
        const once = held;
        held = null;
        once();
      }
    });
}
