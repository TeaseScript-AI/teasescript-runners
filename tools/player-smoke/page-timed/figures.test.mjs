import assert from "node:assert/strict";
import { test } from "node:test";
import { passOutcome } from "./figures.mjs";

// A `turn` note as the page script posts it, its changes given as [at, ran] in ms after a release at 1000.
const note = (label, { answer, nextRow, photo, visibility = ["visible"] } = {}) => {
  const change = (pair) =>
    pair === undefined ? null : { at: 1000 + pair[0], ran: 1000 + pair[1] };
  return {
    kind: "turn",
    label,
    release: 1000,
    visibility,
    answer: change(answer),
    nextRow: change(nextRow),
    photo: change(photo),
  };
};
const played = {
  Left: () => note("Left", { answer: [10, 30], nextRow: [90, 120] }),
  Near: () => note("Near", { nextRow: [40, 50], photo: [150, 210] }),
  Next: () => note("Next", { nextRow: [60, 75] }),
};
/** `steps` steps of the fixture, each a choice, a photo and a button, as the pass taps and the page posts them. */
const pass = (steps, change = (notes) => notes) => {
  const labels = Array.from({ length: steps }, () => ["Left", "Near", "Next"]).flat();
  return passOutcome(change(labels.map((label) => played[label]())), labels, steps);
};

test("a turn's reaction is its first change's frame, its effect the photo's or else the next row's, and a pass that played has each kind's count and spread", () => {
  const { failure, kinds, turns } = pass(2);
  assert.equal(failure, null);
  assert.deepEqual(
    turns
      .slice(0, 3)
      .map(({ kind, reaction, effect, missing }) => [kind, reaction, effect, missing]),
    [
      ["choice", 30, 120, []],
      ["photo", 50, 210, []],
      ["button", 75, 75, []],
    ],
  );
  assert.deepEqual(kinds.photo, {
    count: 2,
    reaction: { median: 50, min: 50, max: 50 },
    effect: { median: 210, min: 210, max: 210 },
  });
});

test("a turn that lacks its expected change, shows it after the window, was hidden, or was never posted fails the pass", () => {
  const reasons = [
    (notes) => notes.with(1, note("Near", { nextRow: [40, 50] })),
    (notes) => notes.with(1, note("Near", { nextRow: [40, 50], photo: [2500, 2510] })),
    (notes) => notes.with(1, note("Near", { nextRow: [40, 50], photo: [2500.1, 2510] })),
    (notes) => notes.with(0, { ...notes[0], visibility: ["visible", "hidden"] }),
    (notes) => notes.slice(1),
  ].map((change) => pass(2, change).failure?.reason);
  assert.deepEqual(reasons, [
    "turn-not-played",
    undefined,
    "turn-not-played",
    "page-not-visible",
    "turn-not-played",
  ]);
});
