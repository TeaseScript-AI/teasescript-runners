import assert from "node:assert/strict";
import test from "node:test";
import { playScenarios, ScenariosFailed, stopAtFirstOption } from "./scenario-run.mjs";

/** Scenarios `a` to `e`, of which those in `failing` fail, played as `PLAYER_SMOKE_STOP_AT_FIRST=option` asks. */
async function playFive(t, option, failing) {
  t.mock.method(console, "log", () => {});
  const seen = [];
  const scenarios = ["a", "b", "c", "d", "e"].map((name) => [
    name,
    async () => {
      seen.push(`play ${name}`);
      if (failing.includes(name)) throw new Error(`${name} broke\nat its second line`);
    },
  ]);
  const ran = [];
  const failed = [];
  let thrown;
  try {
    await playScenarios(scenarios, {
      stopAtFirst: stopAtFirstOption(option),
      ran,
      failed,
      play: (_name, run) => run(),
      record: async (name) => seen.push(`record ${name}`),
      fresh: async () => seen.push("fresh"),
      note: () => "; the note",
    });
  } catch (error) {
    thrown = error;
  }
  return { seen, ran: ran.map(({ name }) => name), failed, thrown };
}

test("a run goes on past a failing scenario, plays the later ones in a fresh page and fails at its end naming each failure (#7521)", async (t) => {
  const { seen, ran, failed, thrown } = await playFive(t, undefined, ["b", "d"]);
  assert.ok(thrown instanceof ScenariosFailed);
  assert.equal(thrown.message, "2 of 5 scenarios failed: b, d; the note");
  assert.deepEqual(seen, [
    "play a",
    "play b",
    "record b",
    "fresh",
    "play c",
    "play d",
    "record d",
    "fresh",
    "play e",
  ]);
  assert.deepEqual(ran, ["a", "b", "c", "d", "e"]);
  assert.deepEqual(
    failed.map(({ scenario }) => scenario),
    ["b", "d"],
  );
  assert.match(failed[0].error, /^Error: b broke/);

  const one = await playFive(t, "", ["b"]);
  assert.equal(one.thrown?.message, "1 of 5 scenarios failed: b; the note");
});

test("asked to stop at the first failure, the run records that scenario's page and stops with its error", async (t) => {
  const { seen, ran, failed, thrown } = await playFive(t, "1", ["b", "d"]);
  assert.equal(thrown?.message, "b broke\nat its second line");
  assert.deepEqual(seen, ["play a", "play b", "record b"]);
  assert.deepEqual(ran, ["a", "b"]);
  assert.deepEqual(failed, []);
});
