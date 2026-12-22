import assert from "node:assert/strict";
import { test } from "node:test";
import { missedSlots } from "./slots.mjs";

const F = 1000 / 60;
// Callback stamps every frame from `start` while `until`, with `skip` frames left out (indexes from 0).
const stamps = (start, until, skip = []) => {
  const out = [];
  for (let i = 0; start + i * F <= until; i++) if (!skip.includes(i)) out.push(start + i * F);
  return out;
};

test("a turn whose callbacks ran in every frame of the window misses no slot and is bracketed", () => {
  const turn = { release: 1000, frameBefore: 995, frames: stamps(1005, 1520) };
  assert.deepEqual(missedSlots(turn), { interior: 0, whole: 0, bracketed: true });
});

test("each frame without a callback inside the window is one interior and one whole-window slot", () => {
  // Frames 3, 4 and 10 of the chain did not run its callback.
  const turn = { release: 1000, frameBefore: 995, frames: stamps(1005, 1520, [3, 4, 10]) };
  assert.deepEqual(missedSlots(turn), { interior: 3, whole: 3, bracketed: true });
});

test("the whole window counts the slots before the first callback from the frame current at the release", () => {
  // The frame current at the release began at 990; the chain's first callback ran 5 frames later.
  const turn = { release: 1000, frameBefore: 990, frames: stamps(990 + 5 * F, 1520) };
  const { interior, whole } = missedSlots(turn);
  assert.equal(interior, 0);
  assert.equal(whole, 4);
});

test("a release stamped before the frame current at it began counts from the frame current at the pointerdown", () => {
  // frameBefore lies after the release, so the pointerdown's frame (960) opens the window's first gap: 960 to 1040 is
  // five frames, so four slots, at about 976, 992, 1008 and 1024; the two after the release count.
  const turn = { release: 1000, frameDown: 960, frameBefore: 1040, frames: stamps(1040, 1520) };
  assert.equal(missedSlots(turn).whole, 2);
  assert.equal(missedSlots({ ...turn, frameDown: null }).whole, 0);
});

test("a turn without a stamp past the window is not bracketed, and one without the loop counts nothing", () => {
  assert.equal(
    missedSlots({ release: 1000, frameBefore: 995, frames: stamps(1005, 1300) }).bracketed,
    false,
  );
  assert.deepEqual(missedSlots({ release: 1000 }), { interior: 0, whole: 0, bracketed: false });
});
