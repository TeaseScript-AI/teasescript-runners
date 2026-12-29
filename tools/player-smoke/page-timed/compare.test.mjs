import assert from "node:assert/strict";
import { test } from "node:test";
import { STATUS, compare, malformedBaseline, renewedFigures } from "./compare.mjs";

// Margins of half a frame, as the first baseline's: choice effect's limit 120 + 8.3 = 128.3, photo effect's 218.3.
const HALF = 8.3;
const FRAME = 16.7;
const BASELINE = {
  commit: "0".repeat(40),
  loaded: "sha256:0",
  browser: "158.0.8127.107",
  figures: {
    choice: { reaction: { median: 50, margin: HALF }, effect: { median: 120, margin: HALF } },
    photo: { reaction: { median: 50, margin: HALF }, effect: { median: 210, margin: HALF } },
    button: { reaction: { median: 50, margin: HALF }, effect: { median: 120, margin: HALF } },
  },
};
const at = (median) => ({ median, min: median - 5, max: median + 5 });
/** A measurement that played, its choice effect and photo effect medians given, the other figures within. */
const played = (choiceEffect, photoEffect = 210, browser = "158.0.8200.1") => ({
  failure: null,
  browser,
  battery: { before: null, after: null },
  kinds: {
    choice: { count: 12, reaction: at(48), effect: at(choiceEffect) },
    photo: { count: 12, reaction: at(47), effect: at(photoEffect) },
    button: { count: 12, reaction: at(46), effect: at(118) },
  },
});
const failed = (reason) => ({
  failure: { reason, detail: "" },
  browser: "158.0.8127.107",
  battery: {},
  kinds: null,
});
/** The verdict of a call whose measurements are `answers` in turn, how many it took, and the browser it gives. */
async function verdictOf(...answers) {
  let n = 0;
  const { verdict, measurements, browser } = await compare(BASELINE, async () => answers[n++]);
  assert.equal(measurements.length, n);
  assert.equal(browser, answers[n - 1].browser);
  return [verdict, n];
}

test("a failed measurement is never above, the first or the second", async () => {
  assert.deepEqual(await verdictOf(failed("phone-unreachable")), ["failed", 1]);
  assert.deepEqual(await verdictOf(played(200), failed("battery-low")), ["failed", 2]);
  assert.deepEqual(
    await verdictOf(played(200), { ...played(200), failure: { reason: "turn-not-played" } }),
    ["failed", 2],
  );
});

test("a one-frame slowdown of one figure is above, only when the second measurement has the same figure above", async () => {
  assert.deepEqual(await verdictOf(played(120 + HALF)), ["within", 1]);
  assert.deepEqual(await verdictOf(played(120 + FRAME), played(120 + FRAME)), ["above", 2]);
  assert.deepEqual(await verdictOf(played(120 + HALF + 0.1), played(120 + FRAME)), ["above", 2]);
  assert.deepEqual(await verdictOf(played(120 + FRAME), played(125)), ["within", 2]);
  assert.deepEqual(await verdictOf(played(120 + FRAME), played(125, 210 + FRAME)), ["within", 2]);
});

test("a changed major version of the browser stops the comparison, and a missing one is the tool's fault", async () => {
  assert.deepEqual(await verdictOf(played(200, 300, "159.0.1.1")), ["browser-changed", 1]);
  assert.deepEqual(await verdictOf(played(200), played(200, 210, "159.0.1.1")), [
    "browser-changed",
    2,
  ]);
  await assert.rejects(
    compare(BASELINE, async () => played(120, 210, null)),
    /no Chrome version/u,
  );
});

test("a baseline without a kind of the fixture, with another, or without a figure's margin is refused, and each verdict has its own status", () => {
  const { choice, photo, button } = BASELINE.figures;
  const refusal = (figures) => malformedBaseline({ ...BASELINE, figures });
  assert.equal(malformedBaseline(BASELINE), null);
  for (const figures of [
    { choice, button },
    { choice, photo, button, buton: button },
    { "choice, photo": choice, button },
  ])
    assert.match(refusal(figures), /^figures for /u);
  assert.match(
    refusal({ choice: { ...choice, effect: { median: 120 } }, photo, button }),
    /choice\.effect\.margin/u,
  );
  assert.deepEqual(STATUS, { within: 0, above: 3, "browser-changed": 4, failed: 5 });
});

test("a renewed baseline only goes down: a figure whose median or limit would rise keeps its earlier commit's", () => {
  // The choice effect's sittings read 100, 102 and 101, each the median of its plays.
  const sittings = [[90, 100, 130], [102], [101, 99, 103]].map((plays, sitting) =>
    plays.map((choice) => played(choice, [180, 200, 209][sitting])),
  );
  const figures = renewedFigures(BASELINE, sittings, HALF);
  assert.deepEqual(figures.choice.effect, { median: 101, spread: 2, margin: HALF });
  // Its median falls to 200, its limit would rise to 229.
  assert.deepEqual(figures.photo.effect, { median: 210, margin: HALF, keptFrom: BASELINE.commit });
  // Renewed again from a later commit: a kept figure still names its first, and one whose median would rise from 100 to
  // 101 stays, though its limit would fall from 120.
  const later = { ...BASELINE, commit: "1".repeat(40), figures };
  figures.choice.effect = { median: 100, margin: 20 };
  assert.deepEqual(renewedFigures(later, sittings, HALF), {
    ...figures,
    choice: { ...figures.choice, effect: { ...figures.choice.effect, keptFrom: later.commit } },
  });
});
