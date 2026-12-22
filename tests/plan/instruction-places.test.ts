import assert from "node:assert/strict";
import baseTest from "node:test";

import {
  beforePlace,
  instructionOfPlace,
  startedPlace,
} from "../../src/plan/instruction-places.js";
import { skipping } from "../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// Written from the save format (`2i` before instruction `i`, `2i + 1` once it has started), not from the conversions:
// every layer uses them, so a shift in one would agree with itself everywhere else.
test("instruction 7's resume places are 14 before it and 15 once it has started, and both belong to it", () => {
  assert.deepEqual(
    [beforePlace(0), beforePlace(7), startedPlace(0), startedPlace(7)],
    [0, 14, 1, 15],
  );
  assert.deepEqual([0, 1, 14, 15].map(instructionOfPlace), [0, 0, 7, 7]);
});
