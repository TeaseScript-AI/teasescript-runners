import test from "node:test";
import { assertHeld } from "../helpers/armed-test.js";

test("where a function's calls bring a wrong value unchecked, the armed test shows the listed stops and no other", async () => {
  await assertHeld(
    new URL("../../../tests/fixtures/armed-test/function-stops.txt", import.meta.url),
  );
});
