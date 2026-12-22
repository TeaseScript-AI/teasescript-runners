import { readFileSync, writeFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { dirname, join } from "node:path";

// How many test files the full suite runs at once: one per core of `coreBudget` but one, as `node --test` runs them,
// and under the job's memory (`jobMemoryMib`: the queue's reservation or a cgroup limit, the smaller) no more than fit
// in it. The limit here allows 4 GiB plus 576 MiB a file, at least 800 MiB over the largest of three runs at every
// point (964 MiB at 4 files, the least). Remeasure when a test file's memory changes much.
export const RESERVE_MIB = 4 * 1024;
export const PER_FILE_MIB = 576;

/**
 * The smallest `memory.max` of this process's cgroup (v2) and its parents, in MiB, or `null` when none sets one or it
 * cannot be read (no cgroup v2, as under cgroup v1 or outside Linux). `root` and `read` let a test give a cgroup tree.
 */
export function memoryLimitMib({
  root = "/sys/fs/cgroup",
  read = (path) => readFileSync(path, "utf8"),
} = {}) {
  let membership;
  try {
    membership = read("/proc/self/cgroup");
  } catch {
    return null;
  }
  const line = membership.split("\n").find((entry) => entry.startsWith("0::"));
  if (line === undefined) return null;
  let limit = null;
  for (let path = line.slice(3).trim() || "/"; ; path = dirname(path)) {
    try {
      const value = read(join(root, path, "memory.max")).trim();
      const mib = Number(value) / 2 ** 20;
      if (value !== "max" && Number.isFinite(mib))
        limit = limit === null ? mib : Math.min(limit, mib);
    } catch {
      // (the root cgroup has no `memory.max`, and a parent may not be readable)
    }
    if (path === "/") return limit;
  }
}

/**
 * The cores the smallest `cpu.max` quota of this process's cgroup (v2) and its parents allows, rounded down, or `null`
 * when none sets one or it cannot be read; `root` and `read` as for `memoryLimitMib`. In a queue job (`SX_JOB` in
 * `env`), the nearest one's: the job scope's, kept for its run, not the job slice's budget, reset every 2 s and as
 * low as one core at its start (2026-11-30: full checks sized by it ran one file at a time for an hour).
 */
export function cpuQuotaCores({
  root = "/sys/fs/cgroup",
  read = (path) => readFileSync(path, "utf8"),
  env = process.env,
} = {}) {
  const nearest = Boolean(env.SX_JOB);
  let membership;
  try {
    membership = read("/proc/self/cgroup");
  } catch {
    return null;
  }
  const line = membership.split("\n").find((entry) => entry.startsWith("0::"));
  if (line === undefined) return null;
  let cores = null;
  for (let path = line.slice(3).trim() || "/"; ; path = dirname(path)) {
    try {
      const [quota, period] = read(join(root, path, "cpu.max"))
        .trim()
        .split(/\s+/u);
      const allowed = Math.floor(Number(quota) / Number(period));
      if (quota !== "max" && Number.isSafeInteger(allowed) && allowed >= 1)
        cores = cores === null ? allowed : Math.min(cores, allowed);
    } catch {
      // (the root cgroup has no `cpu.max`, and a parent may not be readable)
    }
    if (path === "/" || (nearest && cores !== null)) return cores;
  }
}

/** The queue's core hint for this job on its worker (`SX_CORES`, which the queue sets), or `null` where unset. */
export function queueCores(env = process.env) {
  const value = env.SX_CORES;
  if (value === undefined) return null;
  const cores = /^[0-9]+$/.test(value) ? Number(value) : NaN;
  if (!Number.isSafeInteger(cores) || cores < 1)
    throw new Error(`SX_CORES is not a positive whole number of cores: ${JSON.stringify(value)}`);
  return cores;
}

/**
 * The cores this process may use: the CPUs it may run on (`cpus`), no more than its cgroup's CPU quota allows, and in a
 * queue job no more than the queue's core hint (`queue`), so jobs placed side by side do not each size to the whole
 * worker (#6673).
 */
export function coreBudget({
  cpus = availableParallelism(),
  quota = cpuQuotaCores(),
  queue = queueCores(),
} = {}) {
  const machine = quota === null ? cpus : Math.min(cpus, quota);
  return queue === null ? machine : Math.min(machine, queue);
}

/**
 * The memory the suite sizes from, in MiB: the job's reservation (`SX_MEM_MIB`, which the queue sets) and the smallest
 * visible cgroup limit (`memoryLimitMib`), the smaller where both exist; either where one does; `null` with neither.
 * The reservation can only lower the figure, never raise it above a cap the runner can see: on a worker without a
 * per-job cgroup cap, the visible limit is the whole container's (#2154).
 */
export function jobMemoryMib({ env = process.env, cgroupMib = memoryLimitMib() } = {}) {
  const value = env.SX_MEM_MIB;
  if (value === undefined) return cgroupMib;
  const mib = /^[0-9]+$/.test(value) ? Number(value) : NaN;
  if (!Number.isSafeInteger(mib) || mib < 1)
    throw new Error(`SX_MEM_MIB is not a positive whole number of MiB: ${JSON.stringify(value)}`);
  return cgroupMib === null ? mib : Math.min(mib, cgroupMib);
}

/**
 * The test files to run at once on `cores` (default: one per core of `coreBudget` but one, so that a CI runner capped at
 * 8 cores runs 7 however many CPUs it sees) under `limitMib` (`null`: no limit).
 */
export function filesAtOnce({ cores = coreBudget() - 1, limitMib = jobMemoryMib() } = {}) {
  const most = Math.max(1, cores);
  if (limitMib === null) return most;
  return Math.min(most, Math.max(1, Math.floor((limitMib - RESERVE_MIB) / PER_FILE_MIB)));
}

/**
 * `filesAtOnce` for the full suite's run of `files` test files. Where `SX_CORES` makes its files at once fewer than they
 * are without it, it creates the file `SX_CORES_BOUND` names, as the queue's runner reads it: the queue then learns no
 * cores from the job, whose use only echoes the cap (#6673). `TEST_FILES_AT_ONCE` (a positive whole number) makes it
 * that number, whatever the job has, for a machine that runs nothing else (`tools/check/github-job.mjs`).
 */
export function runFilesAtOnce({
  files,
  limitMib = jobMemoryMib(),
  env = process.env,
  cpus = availableParallelism(),
  quota = cpuQuotaCores({ env }),
}) {
  const given = env.TEST_FILES_AT_ONCE;
  if (given !== undefined) {
    if (!/^[1-9][0-9]*$/u.test(given))
      throw new Error(
        `TEST_FILES_AT_ONCE is not a positive whole number: ${JSON.stringify(given)}`,
      );
    return Number(given);
  }
  const atOnce = (queue) =>
    filesAtOnce({ cores: coreBudget({ cpus, quota, queue }) - 1, limitMib });
  const capped = atOnce(queueCores(env));
  if (env.SX_CORES_BOUND && Math.min(files, capped) < Math.min(files, atOnce(null)))
    writeFileSync(env.SX_CORES_BOUND, "");
  return capped;
}
