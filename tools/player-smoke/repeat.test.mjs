import assert from "node:assert/strict";
import test from "node:test";
import { playTimes, repeatOption } from "./repeat.mjs";

const SAY = "player-browser-smoke:";
const passed = { status: 0, stdout: `${SAY} PASS only card\n`, stderr: "" };
const failing = (text) => ({
  status: 1,
  stdout: `${SAY} FAIL card: ${text}\n${SAY} FAIL 1 of 1 scenarios failed: card\n`,
  stderr: `${SAY} failure artifacts retained at /out/x\nError: 1 of 1 scenarios failed: card\n`,
});

/** Whether the plays that give `results` in turn passed, how many ran, and the lines printed. */
function played(results) {
  const lines = [];
  let ran = 0;
  const ok = playTimes(
    { scenario: "card", times: results.length },
    () => results[ran++],
    (line) => lines.push(line),
  );
  return { ok, ran, lines };
}

test("a scenario played several times ends with each failure's text and how many failed", () => {
  const { ok, ran, lines } = played([passed, failing("no reply"), passed, failing("it moved")]);
  assert.deepEqual([ok, ran], [false, 4]);
  assert.deepEqual(lines.slice(-3), [
    `${SAY} play 2: card: no reply`,
    `${SAY} play 4: card: it moved`,
    `${SAY} FAIL card failed 2 of 4 plays, each in a fresh browser`,
  ]);
  assert.deepEqual(played([passed, passed]), {
    ok: true,
    ran: 2,
    lines: [
      `${SAY} 1 of 1 plays passed so far, of 2`,
      `${SAY} 2 of 2 plays passed so far, of 2`,
      `${SAY} PASS card failed 0 of 2 plays, each in a fresh browser`,
    ],
  });
});

test("a play that gives no result for the scenario ends the run and is no pass", () => {
  const skipped = {
    status: 0,
    stdout: `${SAY} SKIP Chromium executable not available\n`,
    stderr: "",
  };
  const unplayed = { status: 77, stdout: `${SAY} NOT PLAYED in full\n`, stderr: "" };
  const lost = { status: 1, stdout: "", stderr: "Error: the browser did not start\n" };
  assert.equal(played([skipped, passed]).ok, false);
  for (const each of [skipped, unplayed, lost]) {
    const { ok, ran, lines } = played([failing("no reply"), each, passed]);
    assert.deepEqual([ok, ran], [false, 2]);
    assert.equal(lines.at(-2), `${each.stdout}${each.stderr}`.trimEnd());
    assert.match(lines.at(-1), /FAIL play 2 of 3 gave no result .* of the 1 before it 1 failed$/u);
  }
});

test("a repeat takes one scenario and a whole number of plays", () => {
  const env = { PLAYER_SMOKE_TIMES: "64", PLAYER_SMOKE_ONLY: "card" };
  assert.deepEqual(repeatOption(env), { scenario: "card", times: 64 });
  assert.equal(repeatOption({ PLAYER_SMOKE_ONLY: "card" }), null);
  for (const wrong of [
    { PLAYER_SMOKE_TIMES: "0" },
    { PLAYER_SMOKE_ONLY: "" },
    { PLAYER_SMOKE_ONLY: "card,other" },
    { PLAYER_SMOKE_PART: "1/2" },
    { PLAYER_SMOKE_STOP_AT_FIRST: "1" },
  ])
    assert.throws(() => repeatOption({ ...env, ...wrong }), /PLAYER_SMOKE_TIMES/u);
});
