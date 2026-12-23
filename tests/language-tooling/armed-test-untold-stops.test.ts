import test from "node:test";
import { assertHeld } from "../helpers/armed-test.js";

test("in the scripts that stop without a warning, the armed test shows the listed stops and no other", async () => {
  await assertHeld(new URL("../../../tests/fixtures/armed-test/untold-stops.txt", import.meta.url));
});
