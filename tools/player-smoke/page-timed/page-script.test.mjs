import assert from "node:assert/strict";
import { test } from "node:test";
import { answerRow, pageScript, preferenceScript } from "./page-script.mjs";

/** A row as the page script reads it: its text, and the choice marker or none. */
const row = (text, marker) => ({
  textContent: text,
  querySelector: (selector) => (marker && selector === ".choice-marker" ? {} : null),
});

test("a row is a player's answer by its choice marker, not by its first character (#6980)", () => {
  assert.equal(answerRow(row("Selected option: › Left", true)), true);
  assert.equal(answerRow(row("› Left", false)), false);
});

test("the page's script compiles with answerRow in it, with and without the frame loop", () => {
  for (const frames of [false, true]) {
    const text = pageScript({ frames });
    assert.doesNotThrow(() => new Function(text));
    assert.match(text, /const answerRow = function answerRow\(row\)/u);
  }
});

test("only a pass with a timer gets the offer's timer filter; without it the offer's observer is the baseline's (#6860)", () => {
  for (const frames of [false, true]) {
    const plain = pageScript({ frames });
    const timer = pageScript({ frames, timer: true });
    assert.match(plain, /new MutationObserver\(offerSoon\)/u);
    assert.doesNotMatch(plain, /timer-region/u);
    assert.doesNotThrow(() => new Function(timer));
    assert.doesNotMatch(timer, /new MutationObserver\(offerSoon\)/u);
    assert.match(timer, /closest\('\[role="timer"\], \.timer-region'\)/u);
  }
});

test("a pass stores each Playroom preference it is given before the Playroom starts, and refuses a malformed one", () => {
  const stored = new Map();
  new Function(
    "localStorage",
    preferenceScript(["player-controls-tint=subtle", "player-photo-fade-time=0.3s"]),
  )({ setItem: (key, value) => stored.set(key, value) });
  assert.deepEqual(
    [...stored],
    [
      ["player-controls-tint", "subtle"],
      ["player-photo-fade-time", "0.3s"],
    ],
  );
  for (const entry of [
    "controls-tint=subtle",
    "player-controls-tint",
    "player-controls-tint=a b",
    "player-Fade=b",
  ])
    assert.throws(() => preferenceScript([entry]), /--preference/u, entry);
});
