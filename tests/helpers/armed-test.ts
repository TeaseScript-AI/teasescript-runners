// The armed test's modules (`tools/armed-test.mjs`' header) for the compiled tests, over the build they run from.
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";

// The compiled tests run from dist/tests; the tool and the fixtures live at the checkout root.
const DIST = fileURLToPath(new URL("../../", import.meta.url));

/** One script's armed test, `(files, inputs, options) => { finds, passed }`, and the counts a run adds to. */
export async function armedTest(moveMs?: number) {
  const { lookOver, NO_FAULT } = await import(
    new URL("../../../tools/armed-test/look.mjs", import.meta.url).href
  );
  const { heldToList } = await import(
    new URL("../../../tools/armed-test/fixture.mjs", import.meta.url).href
  );
  const { unseenFaults } = await import(
    new URL("../../../tools/armed-test/faults.mjs", import.meta.url).href
  );
  const { madeScript, madeSmall, sourceOf } = await import(
    new URL("../../../tools/armed-test/maker.mjs", import.meta.url).href
  );
  const look = await lookOver(DIST, moveMs);
  return { look, heldToList, unseenFaults, NO_FAULT, madeScript, madeSmall, sourceOf };
}

/** Holds the list at `url`, of `tests/fixtures/armed-test/`, to what the armed test shows today. */
export async function assertHeld(url: URL): Promise<void> {
  const { look, heldToList } = await armedTest();
  assert.deepEqual(
    heldToList(look, fileURLToPath(url)),
    [],
    "tools/armed-test.mjs' header says what to do",
  );
}
