import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileProject } from "../../src/compiler.js";
import { takersOfHeldResults } from "../../src/plan/held-results.js";
import { skipping } from "../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

const OPEN = 'decryptText("bG9jaw==", password: "p", default: "1")';

/**
 * The instruction each held step's result goes to, in the steps' order, for the forms whose play
 * `tests/compiler-javascript/waiting/held-results.test.ts` does not show; `null` where a block starts right after it.
 */
const TAKERS: Readonly<Record<string, readonly (string | null)[]>> = {
  'say "photo ${takePhoto()}"': ["say"],
  "showImage takePhoto()": ["showImage"],
  [`showPermanentButton ${OPEN} { say "pressed" }`]: ["showPermanentButton"],
  [`timer(duration: toInteger(${OPEN}, default: 1) s, async: true)`]: ["startTimer"],
  'playAudio decryptFile("file", password: "p", default: null)': ["playMedia"],
  'let sure = takePhoto() != null and askBoolean("Sure?")': ["declareBinding"],
  'let sure = takePhoto() != null or askBoolean("Sure?")': ["declareBinding"],
  'let one = takePhoto() otherwise takePhoto() otherwise "none"': [
    "declareBinding",
    "declareBinding",
  ],
  // The block would start in the function, the branch or the question the result only leads to.
  "shoot(takePhoto())\nfunction shoot(photo: string?) {}": [null],
  'if takePhoto() != null { say "yes" }': [null],
  'let name = askText("Photo ${takePhoto()}")': [null],
};

test("a held step's result goes past copies and choices to the instruction that takes it", () => {
  for (const [statement, expected] of Object.entries(TAKERS)) {
    const { plan, diagnostics } = compileProject([
      { path: "main.tease", source: `${statement}\nexit` },
    ]);
    assert.ok(plan, `${statement}: ${diagnostics.map(({ message }) => message).join(" ")}`);
    const takers = takersOfHeldResults(plan.instructions);
    const steps = plan.instructions.flatMap(({ kind }, index) =>
      kind === "capture" || kind === "lock" ? index : [],
    );
    assert.deepEqual(
      steps.map((step) => {
        const taker = takers.get(step);
        return taker === undefined ? null : plan.instructions[taker]!.kind;
      }),
      expected,
      statement,
    );
  }
});
