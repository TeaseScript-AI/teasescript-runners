import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  coreBudget,
  cpuQuotaCores,
  filesAtOnce,
  jobMemoryMib,
  memoryLimitMib,
  queueCores,
  runFilesAtOnce,
} from "./test-files-at-once.mjs";

const GIB = 2 ** 30;

/** A cgroup tree: `/proc/self/cgroup`'s membership line, and each cgroup's `memory.max` (absent: no such file). */
function tree(membership, limits) {
  const files = new Map([["/proc/self/cgroup", membership]]);
  for (const [path, value] of Object.entries(limits))
    files.set(`/cg${path === "/" ? "" : path}/memory.max`, `${value}\n`);
  return {
    root: "/cg",
    read: (path) => {
      if (!files.has(path)) throw Object.assign(new Error(`ENOENT: ${path}`), { code: "ENOENT" });
      return files.get(path);
    },
  };
}

const job = "0::/user.slice/user-1000.slice/agent-heavy-normal-1.scope\n";

test("the limit is the smallest memory.max of the process's cgroup and its parents", () => {
  const scope = "/user.slice/user-1000.slice/agent-heavy-normal-1.scope";
  assert.equal(memoryLimitMib(tree(job, { [scope]: 8 * GIB, "/user.slice": "max" })), 8192);
  assert.equal(
    memoryLimitMib(tree(job, { [scope]: "max", "/user.slice/user-1000.slice": 6 * GIB })),
    6144,
  );
  assert.equal(memoryLimitMib(tree(job, { [scope]: 8 * GIB, "/user.slice": 6 * GIB })), 6144);
});

test("no limit: memory.max is max everywhere, missing, or there is no cgroup v2", () => {
  const scope = "/user.slice/user-1000.slice/agent-heavy-normal-1.scope";
  assert.equal(memoryLimitMib(tree(job, { [scope]: "max", "/user.slice": "max" })), null);
  assert.equal(memoryLimitMib(tree(job, {})), null);
  assert.equal(memoryLimitMib(tree("0::/\n", {})), null);
  // cgroup v1 only: no `0::` line
  assert.equal(memoryLimitMib(tree("12:memory:/user.slice\n", { "/user.slice": 8 * GIB })), null);
  assert.equal(
    memoryLimitMib({
      read: () => {
        throw new Error("ENOENT");
      },
    }),
    null,
  );
});

test("files at once: one per core but one without a limit, as many as fit at 4 GiB plus 576 MiB a file under one", () => {
  for (const [cores, limitMib, expected, what] of [
    [3, null, 3, "CI: 4 cores, no limit"],
    [15, null, 15, "desktop, no limit"],
    [15, 16384, 15, "desktop, --mem 16G"],
    [15, 12288, 14, "desktop, --mem 12G"],
    [15, 8192, 7, "desktop, --mem 8G"],
    [15, 6144, 3, "desktop, --mem 6G"],
    [15, 4096, 1, "desktop, --mem 4G"],
    [15, 2048, 1, "below the reserve: still one"],
    [0, null, 1, "a single core: one"],
  ])
    assert.equal(filesAtOnce({ cores, limitMib }), expected, what);
});

test("the job's memory: SX_MEM_MIB and a visible cgroup limit, the smaller, so the variable never raises a cap (#2154)", () => {
  const env = (value) => ({ SX_MEM_MIB: value });
  // (the variable smaller: a 6 GiB reservation on a worker whose only visible limit is the container's 40 GiB)
  assert.equal(jobMemoryMib({ env: env("6144"), cgroupMib: 40960 }), 6144);
  assert.equal(
    filesAtOnce({ cores: 15, limitMib: jobMemoryMib({ env: env("6144"), cgroupMib: 40960 }) }),
    3,
  );
  // (the cgroup smaller: a cap the runner can see wins over a larger reservation)
  assert.equal(jobMemoryMib({ env: env("16384"), cgroupMib: 6144 }), 6144);
  // (one of them alone, or neither)
  assert.equal(jobMemoryMib({ env: env("6144"), cgroupMib: null }), 6144);
  assert.equal(jobMemoryMib({ env: {}, cgroupMib: 8192 }), 8192);
  assert.equal(jobMemoryMib({ env: {}, cgroupMib: null }), null);
  assert.equal(jobMemoryMib({ env: env("06144"), cgroupMib: null }), 6144);
  for (const value of ["0", "00", "-1", "6G", "", "6144.5", " 6144", "9".repeat(400)])
    assert.throws(
      () => jobMemoryMib({ env: env(value), cgroupMib: null }),
      /SX_MEM_MIB/u,
      JSON.stringify(value),
    );
});

test("filesAtOnce's default sizes from SX_MEM_MIB, whatever the cgroup this runs in (#2154)", (t) => {
  // (1 MiB is below the reserve whatever the visible cgroup limit is, so the default gives one file at once, as only a
  // default that reads the variable can)
  const before = process.env.SX_MEM_MIB;
  t.after(() =>
    before === undefined ? delete process.env.SX_MEM_MIB : (process.env.SX_MEM_MIB = before),
  );
  process.env.SX_MEM_MIB = "1";
  assert.equal(filesAtOnce({ cores: 15 }), 1);
});

test("the CPU quota is the smallest cpu.max of the process's cgroup and its parents, in whole cores", () => {
  const runner = "0::/system.slice/forgejo-runner@a.service\n";
  const files = (quotas) => {
    const map = new Map([["/proc/self/cgroup", runner]]);
    for (const [path, value] of Object.entries(quotas)) map.set(`/cg${path}/cpu.max`, `${value}\n`);
    return {
      root: "/cg",
      env: {}, // (outside a queue job, as CI runs; the queue's own run sets SX_JOB)
      read: (path) => {
        if (!map.has(path)) throw Object.assign(new Error(`ENOENT: ${path}`), { code: "ENOENT" });
        return map.get(path);
      },
    };
  };
  assert.equal(
    cpuQuotaCores(files({ "/system.slice/forgejo-runner@a.service": "800000 100000" })),
    8,
  );
  assert.equal(
    cpuQuotaCores(
      files({
        "/system.slice/forgejo-runner@a.service": "800000 100000",
        "/system.slice": "650000 100000",
      }),
    ),
    6,
  );
  assert.equal(
    cpuQuotaCores(
      files({
        "/system.slice/forgejo-runner@a.service": "max 100000",
        "/system.slice": "600000 100000",
      }),
    ),
    6,
  );
  assert.equal(
    cpuQuotaCores(files({ "/system.slice/forgejo-runner@a.service": "max 100000" })),
    null,
  );
  assert.equal(cpuQuotaCores(files({})), null);
});

test("in a queue job, the CPU quota is the job scope's, not the smaller budget of the job slice above it (2026-11-30)", () => {
  const slice = "/user.slice/user-1000.slice/user@1000.service/app.slice/app-sxjobs.slice";
  const scope = `${slice}/run-p42-i43.scope`;
  const map = new Map([
    ["/proc/self/cgroup", `0::${scope}/job\n`],
    [`/cg${scope}/job/cpu.max`, "max 100000\n"],
    [`/cg${scope}/cpu.max`, "400000 100000\n"],
    [`/cg${slice}/cpu.max`, "200000 100000\n"],
  ]);
  const read = (path) => {
    if (!map.has(path)) throw Object.assign(new Error(`ENOENT: ${path}`), { code: "ENOENT" });
    return map.get(path);
  };
  const inJob = cpuQuotaCores({ root: "/cg", read, env: { SX_JOB: "11300000000001" } });
  assert.equal(inJob, 4);
  assert.equal(filesAtOnce({ cores: inJob - 1, limitMib: null }), 3);
  assert.equal(cpuQuotaCores({ root: "/cg", read, env: {} }), 2);
});

test("in a queue job the cores are no more than SX_CORES, the queue's core hint; outside one, as before (#6673)", () => {
  const budget = (quota, env) => coreBudget({ cpus: 16, quota, queue: queueCores(env) });
  assert.equal(budget(null, { SX_CORES: "4" }), 4);
  assert.equal(budget(2, { SX_CORES: "4" }), 2);
  assert.equal(budget(null, { SX_CORES: "20" }), 16);
  assert.equal(budget(null, {}), 16);
  assert.equal(budget(8, {}), 8);
  for (const value of ["0", "", "2.5", "-1", "four"])
    assert.throws(
      () => queueCores({ SX_CORES: value }),
      /SX_CORES is not a positive whole number/u,
    );
});

test("SX_CORES_BOUND is created only where SX_CORES lowers the files a run starts at once (#6673)", (t) => {
  const folder = mkdtempSync(join(tmpdir(), "files-at-once-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const run = (name, options) => {
    const marker = join(folder, name);
    const env = { SX_CORES: "4", SX_CORES_BOUND: marker };
    const atOnce = runFilesAtOnce({ cpus: 8, quota: null, env, ...options });
    return [atOnce, existsSync(marker)];
  };
  // (on 8 cores 7 files at once, at 4 cores 3; at 5,248 MiB two fit either way)
  assert.deepEqual(run("lowered", { files: 20, limitMib: null }), [3, true]);
  assert.deepEqual(run("three files", { files: 3, limitMib: null }), [3, false]);
  assert.deepEqual(run("memory", { files: 20, limitMib: 5248 }), [2, false]);
});

test("TEST_FILES_AT_ONCE sets the files at once, whatever the cores and the memory", () => {
  const run = (value) =>
    runFilesAtOnce({
      files: 20,
      cpus: 4,
      quota: null,
      limitMib: 5248,
      env: { TEST_FILES_AT_ONCE: value },
    });
  assert.equal(run("4"), 4);
  for (const value of ["0", "", "2.5", "four"])
    assert.throws(() => run(value), /TEST_FILES_AT_ONCE is not a positive whole number/u);
});
