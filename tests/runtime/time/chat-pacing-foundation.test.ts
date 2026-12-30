import assert from "node:assert/strict";
import test from "node:test";

import { compileSource } from "../../../src/compiler.js";
import {
  calculatePacingDeadlineMs,
  calculateSmartPacingDurationMs,
  exactPacingMilliseconds,
} from "../../../src/runtime/actions/pacing.js";
import { factsOf } from "../../helpers/plan-facts.js";
import type { ChatPacingSettings } from "../../../src/runtime/snapshot/state.js";
import { createFreshGeneratedState } from "../../../src/runtime/snapshot/snapshot-construction.js";

function facts() {
  const compiled = compileSource("exit");
  assert.deepEqual(compiled.diagnostics, []);
  assert.notEqual(compiled.plan, null);
  return factsOf(compiled.plan!);
}

function settings(overrides: Partial<ChatPacingSettings> = {}): ChatPacingSettings {
  return { baseDelayMs: 1500, delayPerWordMs: 300, delayPerCharacterMs: 30, ...overrides };
}

test("fresh runtime captures default and explicit chat pacing settings", () => {
  const compiled = facts();
  assert.deepEqual(createFreshGeneratedState(compiled).chatPacingSettings, settings());
  assert.deepEqual(
    createFreshGeneratedState(compiled, {
      baseDelayMs: 0,
      delayPerWordMs: 0,
      delayPerCharacterMs: 0,
    }).chatPacingSettings,
    settings({ baseDelayMs: 0, delayPerWordMs: 0, delayPerCharacterMs: 0 }),
  );
  assert.deepEqual(
    createFreshGeneratedState(compiled, {
      baseDelayMs: 17,
      delayPerWordMs: 19,
      delayPerCharacterMs: 23,
    }).chatPacingSettings,
    settings({ baseDelayMs: 17, delayPerWordMs: 19, delayPerCharacterMs: 23 }),
  );
});

test("fresh runtime rejects invalid captured chat pacing settings at its input boundary", () => {
  const compiled = facts();
  for (const [name, value] of [
    ["baseDelayMs", -1],
    ["delayPerWordMs", 0.5],
    ["delayPerCharacterMs", Number.MAX_SAFE_INTEGER + 1],
    ["baseDelayMs", Number.NaN],
    ["delayPerWordMs", Number.POSITIVE_INFINITY],
  ] as const) {
    assert.throws(() => createFreshGeneratedState(compiled, { [name]: value }));
  }
});

test("captured pacing settings and representable pacing arithmetic retain the safe-integer boundary", () => {
  const compiled = facts();
  assert.equal(
    createFreshGeneratedState(compiled, {
      baseDelayMs: Number.MAX_SAFE_INTEGER,
      delayPerWordMs: 0,
      delayPerCharacterMs: 0,
    }).chatPacingSettings.baseDelayMs,
    Number.MAX_SAFE_INTEGER,
  );
  assert.equal(
    calculateSmartPacingDurationMs(
      "",
      settings({ baseDelayMs: Number.MAX_SAFE_INTEGER, delayPerWordMs: 0, delayPerCharacterMs: 0 }),
    ),
    Number.MAX_SAFE_INTEGER,
  );
  assert.equal(
    calculateSmartPacingDurationMs(
      "word",
      settings({ baseDelayMs: 0, delayPerWordMs: Number.MAX_SAFE_INTEGER, delayPerCharacterMs: 0 }),
    ),
    Number.MAX_SAFE_INTEGER,
  );
  assert.equal(calculatePacingDeadlineMs(0, Number.MAX_SAFE_INTEGER), Number.MAX_SAFE_INTEGER);
});

test("smart pacing duration counts words, whitespace, and Unicode code points", () => {
  assert.equal(calculateSmartPacingDurationMs("one two", settings()), 2100);
  assert.equal(calculateSmartPacingDurationMs(" one\t\ntwo  ", settings()), 2100);
  assert.equal(
    calculateSmartPacingDurationMs(
      "😀",
      settings({ baseDelayMs: 0, delayPerWordMs: 0, delayPerCharacterMs: 10 }),
    ),
    10,
  );
  assert.equal(
    calculateSmartPacingDurationMs(
      "anything",
      settings({ baseDelayMs: 0, delayPerWordMs: 0, delayPerCharacterMs: 0 }),
    ),
    0,
  );
});

test("smart pacing duration rejects multiplication and addition overflow", () => {
  assert.throws(() =>
    calculateSmartPacingDurationMs(
      "aa",
      settings({ baseDelayMs: 0, delayPerWordMs: 0, delayPerCharacterMs: Number.MAX_SAFE_INTEGER }),
    ),
  );
  assert.throws(() =>
    calculateSmartPacingDurationMs(
      "a",
      settings({ baseDelayMs: Number.MAX_SAFE_INTEGER, delayPerWordMs: 1, delayPerCharacterMs: 0 }),
    ),
  );
});

test("exact pacing preserves fractional milliseconds and rejects unsupported values", () => {
  assert.equal(exactPacingMilliseconds(0), 0);
  assert.equal(exactPacingMilliseconds(2000), 2000);
  assert.equal(exactPacingMilliseconds(0.5), 0.5);
  for (const value of [
    -1,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.MAX_SAFE_INTEGER + 1,
    Number.MAX_VALUE,
    "1",
  ]) {
    assert.throws(() => exactPacingMilliseconds(value));
  }
});

test("pacing deadlines remain within session-time representation and move forward", () => {
  assert.equal(calculatePacingDeadlineMs(10, 0), 10);
  assert.equal(calculatePacingDeadlineMs(10, 0.5), 10.5);
  assert.throws(() => calculatePacingDeadlineMs(Number.MAX_SAFE_INTEGER, 1));
  assert.throws(() => calculatePacingDeadlineMs(Number.MAX_SAFE_INTEGER, 0.5));
});
