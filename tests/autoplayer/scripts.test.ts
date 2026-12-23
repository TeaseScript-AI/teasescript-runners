import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";

import { playScript } from "../../autoplayer/play.js";
import { LIMITS } from "../../autoplayer/world.js";

// Small examples, among them the planning document's own (docs/planning/AUTOPLAYER.md), each played for a set number of
// steps.

const cache = mkdtempSync(join(tmpdir(), "autoplayer-"));
after(() => rmSync(cache, { recursive: true }));

const play = (name: string, steps: number) =>
  playScript(`autoplayer/scripts/${name}.tease`, cache, {
    seconds: 30,
    steps,
    seed: 1,
    patience: 20_000,
    off: new Set(),
  });

test("comes back on the days a script asks for, and later for what it stored", async () => {
  for (const name of ["new-year", "play-again"])
    assert.equal((await play(name, 5_000)).percent, 100, name);
});

test("finds the password, and the count below zero that never ends", async () => {
  const { percent, findings } = await play("password-door", 200);
  assert.equal(percent, 100);
  assert.deepEqual(
    findings.map(({ kind, at, way, replayed }) => [kind, at, way.at(-1), replayed]),
    [["frozen", "main.tease:18", 'type "-1"', true]],
  );
});

test("finds both answers that break a timer, and the session of years", async () => {
  const { findings } = await play("corner-time", 500);
  assert.deepEqual(findings.map(({ kind, way, replayed }) => [kind, ...way, replayed]).sort(), [
    ["crash", 'type "-1"', true],
    ["crash", 'type "999999999999999"', true],
    ["long", 'type "1000000"', true],
  ]);
});

test("says which code it did not reach, and calls nothing unreachable that ran", async () => {
  const { unreached, contradictions } = await play("out-of-reach", 500);
  assert.deepEqual(unreached, ["main.tease:4", "main.tease:5"]);
  assert.equal(contradictions, 0);
});

test("says how much code lies behind a crash no session gets past", async () => {
  const { findings, unreached } = await play("empty-shelf", 200);
  assert.deepEqual(unreached, ["main.tease:5", "main.tease:6"]);
  assert.deepEqual(
    findings.map(({ kind, at, behind }) => [kind, at, behind > 0]),
    [["crash", "main.tease:4", true]],
  );
});

test("gets eleven of twelve guesses right by looking before it answers", async () => {
  assert.equal((await play("quiz", 5_000)).percent, 100);
});

test("knows what a small random range and a key built from it leave closed", async () => {
  const { percent, percentOfAll, contradictions } = await play("three-rooms", 300);
  assert.deepEqual([percent, percentOfAll < 100, contradictions], [100, true, 0]);
});

test("plays the same through playOn as wait by wait, over a resumed sound and a stored file", async () => {
  const played = async (name: string, playOn: boolean) => {
    LIMITS.playOn = playOn;
    const { percent, sessions, ends, findings, longestSessionHours } = await play(name, 300);
    return { percent, sessions, ends, findings, longestSessionHours };
  };
  for (const name of ["resumed-tune", "stored-file"]) {
    const through = await played(name, true);
    assert.deepEqual(through, await played(name, false), name);
    assert.deepEqual([through.findings, through.ends > 0], [[], true], name);
  }
  LIMITS.playOn = true;
});
