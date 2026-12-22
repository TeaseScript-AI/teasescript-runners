import assert from "node:assert/strict";
import test from "node:test";

import { generateJavaScript } from "../../../src/compiler/javascript/generate.js";
import {
  createFreshGeneratedSession,
  restoreGeneratedSession,
} from "../../../src/runtime/chain/session.js";
import {
  createXorShift32State,
  nextXorShift32,
  XORSHIFT32_ALGORITHM,
} from "../../../src/runtime/random/random.js";
import { compileValidPlan } from "../../helpers/compile-valid-plan.js";
import { loadPlay } from "../../helpers/expected-play/trace.js";
import { playValid } from "../../helpers/runtime/emitted-play.js";

test("rejects zero xorshift32 seeds and direct zero-state advancement", () => {
  assert.throws(() => createXorShift32State(0), RangeError);

  assert.throws(() => nextXorShift32({ algorithm: XORSHIFT32_ALGORITHM, state: 0 }), TypeError);
});

test("rejects a zero seed at a fresh session", async () => {
  const plan = compileValidPlan("wait 1 s\nexit");
  const build = await loadPlay(plan, generateJavaScript(plan));
  assert.throws(() => createFreshGeneratedSession(build, { seed: 0 }), RangeError);
  const session = createFreshGeneratedSession(build, {});
  session.run();
  const text = session.exportSave();
  assert.equal(restoreGeneratedSession(build, text).exportSave(), text);
});

test("preserves deterministic advancement for valid non-zero seeds", () => {
  const first = createXorShift32State(0x1234_5678);
  const second = createXorShift32State(0x1234_5678);
  const firstValues = Array.from({ length: 5 }, () => nextXorShift32(first));
  const secondValues = Array.from({ length: 5 }, () => nextXorShift32(second));

  assert.deepEqual(firstValues, secondValues);
  assert.deepEqual(first, second);
  assert.ok(firstValues.every((value) => value >= 0 && value < 1));
});

test("xorshift32-v1 matches the published xorshift32 (13, 17, 5) known-answer sequence", () => {
  // The one canonical known-answer vector for the versioned algorithm (ADR 0015): Marsaglia's
  // 32-bit xorshift with shifts 13, 17 and 5 from seed 1, each state returned divided by 2^32.
  // A different sequence needs a new algorithm version; higher-level tests check ranges and
  // repeatability instead of output sequences.
  const rng = createXorShift32State(1);
  for (const expectedState of [270_369, 67_634_689, 2_647_435_461, 307_599_695, 2_398_689_233]) {
    assert.equal(nextXorShift32(rng), expectedState / 0x1_0000_0000);
    assert.deepEqual(rng, { algorithm: "xorshift32-v1", state: expectedState });
  }
});

test("a seeded session's draw is the generator's next value", () => {
  const seed = 0x1234_5678;
  const { status, session } = playValid("let value = random()\nexit", { seed });
  const expectedRng = createXorShift32State(seed);
  const expectedValue = nextXorShift32(expectedRng);
  assert.equal(status, "halted");
  assert.deepEqual(session.inspectState().state.rng, expectedRng);
  assert.equal(
    session.inspectState().chain[0]?.bindings.find((binding) => binding.name === "value")?.value,
    expectedValue,
  );
});
