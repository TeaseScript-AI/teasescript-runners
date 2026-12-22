import assert from "node:assert/strict";
import test from "node:test";

import { type AwaitResumePlace, awaitResumePlace } from "../../../src/plan/resume-rows.js";
import { testPlace } from "../../helpers/resume-place.js";

// An await's resume place, by the brand that makes one.

test("an await's resume place is a positive safe odd whole number, and nothing else is one", () => {
  assert.equal(awaitResumePlace(testPlace(1)), 1);
  assert.equal(awaitResumePlace(testPlace(41)), 41);
  for (const place of [0, -1, 2, 1.5, Number.MAX_SAFE_INTEGER + 2, Number.NaN])
    assert.throws(
      () => awaitResumePlace(testPlace(place)),
      /positive odd whole number/u,
      String(place),
    );
  const plain = (place: number): void => {
    // @ts-expect-error -- a plain number is no await's resume place.
    const resume: AwaitResumePlace = place;
    void resume;
  };
  assert.equal(typeof plain, "function");
});
