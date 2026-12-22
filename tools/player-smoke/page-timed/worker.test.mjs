import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { SPOILED_EFFECT, cpuTimes, spoiled, submitArgs, workerRecord } from "./worker.mjs";

test("the CPU times count user, nice, system, irq, softirq and steal as busy, idle and I/O wait as not", () => {
  // user nice system idle iowait irq softirq steal (guest fields after them are inside user and nice already)
  assert.deepEqual(cpuTimes("cpu  100 5 20 800 50 3 2 0 7 0\ncpu0 1 2 3 4 5 6 7 8"), {
    busy: 130,
    total: 980,
  });
});

test("the record gives the busy share of all CPUs' time between two readings", () => {
  const before = { at: 0, load: [1, 1, 1], cpu: { busy: 100, total: 1000 } };
  const after = { at: 30_000, load: [6, 3, 1], cpu: { busy: 700, total: 2000 } };
  assert.deepEqual(workerRecord(before, after, 8), {
    cpus: 8,
    seconds: 30,
    loadBefore: [1, 1, 1],
    loadAfter: [6, 3, 1],
    busy: 0.6,
  });
  assert.equal(workerRecord({ ...before, cpu: null }, { ...after, cpu: null }, 8).busy, null);
});

test("a dry play is spoiled only where its photo turns' median effect lies above the threshold", () => {
  const kinds = (median) => ({ photo: { count: 12, effect: { median, min: 80, max: 600 } } });
  assert.equal(spoiled(kinds(SPOILED_EFFECT)), null);
  assert.equal(spoiled(kinds(SPOILED_EFFECT + 0.1)).reason, "spoiled");
  assert.equal(spoiled({ photo: { count: 0, effect: null } }), null);
});

const base = { owner: "o", campaign: "c", tree: "abc123" };
const after = (args, flag) => args[args.indexOf(flag) + 1];

test("a traced dry play asks for a worker held alone; a plain one does not", () => {
  const traced = submitArgs({ ...base, trace: true });
  assert.ok(traced.includes("--alone"));
  assert.match(traced.at(-1), /pass\.mjs" "\$SX_TREE_tree" --dry --browser-trace;/u);
  assert.match(traced.at(-1), /trace-figures\.mjs" window/u);
  const plain = submitArgs(base);
  assert.ok(!plain.includes("--alone"));
  assert.match(plain.at(-1), /--dry --frames$/u);
});

test("the play's tree and the tools' commit are the ones given, the tools from main unless named", () => {
  const args = submitArgs({ ...base, tools: "def456", check: true });
  assert.equal(args[1], "--check");
  assert.deepEqual(
    args.filter((arg, i) => args[i - 1] === "--commit"),
    ["tools=def456", "tree=abc123"],
  );
  assert.equal(after(submitArgs(base), "--commit"), "tools=main");
});

test("a traced job reads the figures only from a pass that played, and fails where the pass or the reader fails", (t) => {
  const scratch = mkdtempSync(join(tmpdir(), "queue-play-"));
  t.after(() => rmSync(scratch, { recursive: true, force: true }));
  // Stand-ins for the tools: the pass writes a trace and exits PASS; the reader leaves a mark and exits READ.
  const tools = join(scratch, "tools-tree");
  const dir = join(tools, "tools/player-smoke/page-timed");
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "pass.mjs"),
    'import { writeFileSync } from "node:fs"; writeFileSync(`${process.env.SX_OUT}/browser-trace.json`, "{}"); process.exit(Number(process.env.PASS));',
  );
  writeFileSync(
    join(dir, "trace-figures.mjs"),
    'import { writeFileSync } from "node:fs"; writeFileSync(`${process.env.SX_OUT}/read`, ""); process.exit(Number(process.env.READ));',
  );
  const job = (pass, read) => {
    const out = mkdtempSync(join(scratch, "out-"));
    const { status } = spawnSync("bash", ["-c", submitArgs({ ...base, trace: true }).at(-1)], {
      env: {
        ...process.env,
        SX_TREE_tools: tools,
        SX_TREE_tree: scratch,
        SX_OUT: out,
        PASS: pass,
        READ: read,
      },
    });
    return {
      status,
      read: existsSync(join(out, "read")),
      zipped: existsSync(join(out, "browser-trace.json.gz")),
    };
  };
  assert.deepEqual(job(0, 0), { status: 0, read: true, zipped: true });
  assert.deepEqual(job(0, 1), { status: 1, read: true, zipped: true });
  assert.deepEqual(job(1, 0), { status: 1, read: false, zipped: true });
});
