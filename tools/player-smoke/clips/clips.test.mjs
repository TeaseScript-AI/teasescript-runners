import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { access, mkdir, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { removeProfile } from "./pair.mjs";
import { clipFrames, pairCaption, pairPlan } from "./timeline.mjs";
import { readWebm, writeWebm } from "./webm.mjs";

test("a clip opens with the frame showing at its start, the later ones at their own times, the last repeated to its end", () => {
  const captured = [100, 900, 1_000.4, 1_000.6, 2_200, 2_600, 3_100].map((at) => ({
    at,
    data: String(at),
  }));
  const { frames, duration } = clipFrames(captured, 950, 3_100);
  assert.deepEqual(
    frames.slice(0, 5).map(({ at, key, data }) => [at, key, data]),
    [
      [0, true, "900"],
      [50, false, "1000.4"],
      [51, false, "1000.6"],
      // The first frame a second or more after the last key frame.
      [1_250, true, "2200"],
      [1_650, false, "2600"],
    ],
  );
  // Chromium's player ends at the last frame, so the still tail repeats it each 1/30 s.
  assert.deepEqual(
    frames.slice(5).map(({ at, key, data }) => [at, key, data]),
    Array.from({ length: 14 }, (_, index) => [
      1_650 + Math.round(((index + 1) * 1000) / 30),
      false,
      "2600",
    ]),
  );
  assert.equal(duration, 2_150);
});

test("a pair runs both clips from 0 to the longer's end, the shorter held from its own end and captioned so", () => {
  const { steps, duration } = pairPlan([100, 40]);
  assert.equal(duration, 100);
  assert.deepEqual(
    steps.map(({ at, key, sides }) => [
      at,
      key,
      ...sides.map((side) => `${side.at}${side.held ? " held" : ""}`),
    ]),
    [
      [0, true, "0", "0"],
      [33, false, "33", "33"],
      [40, false, "40", "39 held"],
      [67, false, "67", "39 held"],
      [99, false, "99", "39 held"],
    ],
  );
  // Two ends within one 1/30 s step, in either order: the shorter is held, and the longer shows its last millisecond.
  for (const durations of [
    [4_086, 4_095],
    [4_095, 4_086],
  ]) {
    const shorter = durations.indexOf(4_086);
    assert.deepEqual(
      pairPlan(durations)
        .steps.slice(-3)
        .map(({ at, sides }) => [at, sides[shorter].held, sides[1 - shorter].at]),
      [
        [4_067, false, 4_067],
        [4_086, true, 4_086],
        [4_094, true, 4_094],
      ],
    );
  }
  assert.equal(pairCaption("head", 40, true), "head · ended at 0.0 s, last frame held");
});

test("a clip's file gives back its frames, size and length, each key frame a cluster its cues point at", () => {
  const frames = [
    { at: 0, key: true, data: Uint8Array.of(1, 2, 3) },
    { at: 40, key: false, data: Uint8Array.of(4) },
    // Past a block's 16-bit offset from its cluster: a cluster of its own, which no cue names.
    { at: 40_000, key: false, data: Uint8Array.of(5, 6) },
    { at: 41_000, key: true, data: Uint8Array.of(7) },
  ];
  const file = writeWebm({ width: 360, height: 668, duration: 41_500, frames });
  assert.deepEqual(readWebm(file), { width: 360, height: 668, duration: 41_500, frames });
  // The cues' CueClusterPositions (ID 0xF1, 8 bytes), from the segment's payload, are where the first and the third
  // clusters' IDs start.
  const segment = file.indexOf(Buffer.from([0x18, 0x53, 0x80, 0x67])) + 4;
  const payload = segment + Math.clz32(file[segment]) - 23;
  const starts = (bytes) => {
    const found = [];
    for (let at = file.indexOf(bytes); at !== -1; at = file.indexOf(bytes, at + 1)) found.push(at);
    return found;
  };
  const clusters = starts(Buffer.from([0x1f, 0x43, 0xb6, 0x75]));
  assert.equal(clusters.length, 3);
  assert.deepEqual(
    starts(Buffer.from([0xf1, 0x88])).map((at) => payload + Number(file.readBigUInt64BE(at + 2))),
    [clusters[0], clusters[2]],
  );
});

test("a profile folder still written just after the browser's exit is removed", async () => {
  const profile = await mkdtemp(join(tmpdir(), "clips-profile-"));
  await mkdir(join(profile, "Default"));
  // as Chromium's network service saves its state: a temporary file, renamed into place, for 200 ms or until removed
  const writer = spawn(
    process.execPath,
    [
      "-e",
      `const { renameSync, writeFileSync } = require("node:fs");
      const folder = process.argv[1] + "/Default/";
      process.stdout.write("writing\\n");
      for (let n = 0, end = Date.now() + 200; Date.now() < end; n++) {
        try {
          writeFileSync(folder + ".state." + n, "{}");
          renameSync(folder + ".state." + n, folder + "state");
        } catch {
          break;
        }
      }`,
      profile,
    ],
    { stdio: ["ignore", "pipe", "inherit"] },
  );
  const exited = new Promise((resolve) => writer.once("exit", resolve));
  await new Promise((resolve) => writer.stdout.once("data", resolve));
  try {
    await removeProfile(profile);
  } finally {
    await exited;
  }
  await assert.rejects(access(profile), { code: "ENOENT" });
});
