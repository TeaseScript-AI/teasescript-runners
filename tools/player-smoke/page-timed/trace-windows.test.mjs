import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { splitLines, splitMedians, threadLines, windowFigures } from "./trace-windows.mjs";

// One photo turn released at page time 5000 ms, whose mark the trace holds at 5 000 000 µs: trace µs = page ms × 1000.
// Its new photo's frame callback ran at 5200 ms. Page renderer: pid 1, main thread 10; GPU process: pid 2.
const turn = {
  kind: "turn",
  label: "Far",
  release: 5000,
  photo: { at: 5150, ran: 5200 },
  mark: { name: "turn-release-1", at: 5000 },
};
const X = (name, ts, dur, args = {}, pid = 1, tid = 10) => ({
  name,
  ph: "X",
  pid,
  tid,
  ts,
  dur,
  args,
});
const reporter = (ts, frame_sequence, state) => ({
  name: "PipelineReporter",
  ph: "b",
  pid: 1,
  tid: 12,
  ts,
  args: { chrome_frame_reporter: { frame_sequence, state } },
});
const events = [
  { name: "turn-release-1", ph: "R", pid: 1, tid: 10, ts: 5_000_000 },
  { name: "process_name", ph: "M", pid: 2, tid: 0, args: { name: "GPU Process" } },
  { name: "thread_name", ph: "M", pid: 2, tid: 20, args: { name: "CrGpuMain" } },
  X("RunTask", 5_010_000, 50_000),
  X("RunTask", 5_020_000, 10_000), // nested in the one before: not counted again
  X("UpdateLayoutTree", 5_050_000, 2000, { elementCount: 160 }),
  X("Commit", 5_060_000, 500, { frameSeqId: 7 }),
  X("Paint", 5_100_000, 3000),
  X("RasterTask", 5_250_000, 4000, {}, 1, 11),
  X("UpdateLayoutTree", 5_300_000, 1000, { elementCount: 12 }),
  X("UpdateLayoutTree", 5_500_000, 9000, { elementCount: 99 }), // begins as the window ends: outside it
  X("RunTask", 5_100_000, 30_000, {}, 2, 20),
  reporter(5_070_000, 7, "STATE_PRESENTED_PARTIAL"),
  reporter(5_071_000, 7, "STATE_DROPPED"), // one sequence, its first state in the order wins
  reporter(5_300_000, 8, "STATE_PRESENTED_ALL"),
];

test("the window's figures count what begins in the 500 ms after the release, by the turn's mark", () => {
  const unmarked = { ...turn, mark: { name: "turn-release-9", at: 1 } };
  const { summary, results, frameLines } = windowFigures(events, [turn, unmarked]);
  assert.deepEqual(
    {
      style: results[0].style,
      styleCount: results[0].styleCount,
      elements: results[0].elements,
      elementsMax: results[0].elementsMax,
      paint: results[0].paint,
      commit: results[0].commit,
      raster: results[0].raster,
      presented: results[0].presented,
      dropped: results[0].dropped,
      effect: results[0].effect,
    },
    {
      style: 3,
      styleCount: 2,
      elements: 172,
      elementsMax: 160,
      paint: 3,
      commit: 0.5,
      raster: 4,
      presented: 1,
      dropped: 1,
      effect: 200,
    },
  );
  assert.match(summary, /^turns 1 of 2; style ms 3\.0 \(3\.0–3\.0\)/u);
  assert.deepEqual(frameLines, [
    "turn 1 frame 7 commit +60.0 ms: style 2.0 ms (160 elements), layout 0.0, paint 0.0, commit 0.5; STATE_DROPPED",
  ]);
});

test("the split puts each event before or after the photo's frame callback", () => {
  const [, line] = splitLines(events, [turn]);
  const [before, after] = line
    .split(": ")
    .slice(1)
    .join(": ")
    .split(" | ")
    .map((part) => JSON.parse(part));
  assert.match(line, /^turn 1 Far, photo's frame callback \+200 ms/u);
  assert.deepEqual(
    [before.styleMs, before.elements, before.paintMs, before.frames],
    [2, 160, 3, { dropped: 1 }],
  );
  assert.deepEqual(
    [after.styleMs, after.elements, after.rasterMs, after.frames],
    [1, 12, 4, { presented_all: 1 }],
  );
  assert.deepEqual(splitMedians(events, [turn], "main"), [
    "main  before photo frame +200 style 2.0 el 160.0 paint 3.0 raster 0.0 decode 0.0 gc 0.0 dropped 1.0 partial 0.0 all 0.0 noupd 0.0",
    "main  after  photo frame +200 style 1.0 el 12.0 paint 0.0 raster 4.0 decode 0.0 gc 0.0 dropped 0.0 partial 0.0 all 1.0 noupd 0.0",
  ]);
});

test("a thread's busy time counts its outermost tasks only, the page's renderer named as such", () => {
  assert.deepEqual(threadLines(events, [turn]), [
    "50.0 (50.0–50.0) ms  page renderer / 1/10",
    "30.0 (30.0–30.0) ms  GPU Process / CrGpuMain",
  ]);
});

test("a play whose pass failed, as one a busy worker spoiled, gives no figures", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "trace-figures-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(
    join(dir, "pass.json"),
    JSON.stringify({ failure: { reason: "spoiled", detail: "median 537 ms" } }),
  );
  const tool = join(import.meta.dirname, "trace-figures.mjs");
  const run = spawnSync(process.execPath, [tool, "window", dir], { encoding: "utf8" });
  assert.equal(run.status, 1);
  assert.equal(run.stdout, "");
  assert.match(run.stderr, /spoiled: median 537 ms/u);
});
