import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";

import { playScript } from "../../autoplayer/play.js";

// The planning document's own examples (docs/planning/AUTOPLAYER.md), each played for a set number of steps.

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
