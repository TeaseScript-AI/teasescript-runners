import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileProject } from "../../src/compiler.js";
import { takersOfHeldResults } from "../../src/plan/held-results.js";
import { skipping } from "../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

const OPEN = 'decryptText("bG9jaw==", password: "p", default: "1")';

/**
 * The instruction the held step's result goes to, for the forms whose play
 * `tests/compiler-javascript/waiting/held-results.test.ts` does not show.
 */
const TAKERS: Readonly<Record<string, string>> = {
  'say "photo ${takePhoto()}"': "say",
  "showImage takePhoto()": "showImage",
  [`showPermanentButton ${OPEN} { say "pressed" }`]: "showPermanentButton",
  [`timer(duration: toInteger(${OPEN}, default: 1) s, async: true)`]: "startTimer",
  'playAudio decryptFile("file", password: "p", default: null)': "playMedia",
  'let sure = takePhoto() != null or askBoolean("Sure?")': "declareBinding",
};

test("a held step's result goes past copies and choices to the instruction that takes it", () => {
  for (const [statement, expected] of Object.entries(TAKERS)) {
    const { plan, diagnostics } = compileProject([
      { path: "main.tease", source: `${statement}\nexit` },
    ]);
    assert.ok(plan, `${statement}: ${diagnostics.map(({ message }) => message).join(" ")}`);
    const takers = [...takersOfHeldResults(plan.instructions).values()];
    assert.deepEqual(
      takers.map((taker) => plan.instructions[taker]!.kind),
      [expected],
      statement,
    );
  }
});
