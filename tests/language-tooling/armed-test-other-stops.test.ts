import test from "node:test";
import { assertHeld } from "../helpers/armed-test.js";

test("where a wrong value passes unchecked another way, the armed test shows the listed stops and no other", async () => {
  await assertHeld(new URL("../../../tests/fixtures/armed-test/other-stops.txt", import.meta.url));
});
