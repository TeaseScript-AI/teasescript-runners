import assert from "node:assert/strict";

import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import {
  type ExpectedTrace,
  expectedTest,
  fieldOf,
  fixturePlay,
  playFixture,
} from "../../helpers/expected-play/expected-play.js";

// Stage images and tag queries in a session of generated code, played as their rows state them after every host
// operation, also restored and forked at every stop: the fixtures `stage-images`, `script-tags`, `stage-image-value`
// and `tag-query-faults`, the last two with `hostThing` giving the values that decide how they end.

const test = expectedTest(import.meta.url);
const FRESH = { seed: 7 };

/**
 * The play of fixture `name` whose `hostThing(n)` gives `values[n]`, against the test's next row, compiled with its
 * `FIXTURE_WARNINGS` (`waitingPlan`).
 */
const giving = (name: string, values: Readonly<Record<number, SerializableRuntimeValue>>) =>
  playFixture(name, {
    fresh: FRESH,
    record: { answers: 5 },
    continued: true,
    host: () => ({
      hostThing: ({ positional }: { positional: readonly unknown[] }) =>
        values[Number(positional[0])] ?? null,
    }),
  });

/** The Stage image after `played`'s last operation. */
const stageImage = (played: ExpectedTrace) =>
  fieldOf(played.operations.at(-1)?.state, "stageImage");

// Its play, and `script-tags`', plainly and restored at each stop, are their rows in `expected/fixtures.json`.
test("images shown, picked by tags in a root and a callee frame, then hidden, leave the Stage cleared", async () => {
  assert.equal(stageImage(await fixturePlay(["stage-images", 5, FRESH])), null);
});

test("showImage of a value shows text, clears the Stage with a warning for null, and fails for another value", async () => {
  for (const [value, ended, image, code] of [
    ["images/other.jpg", "halted", "images/other.jpg", null],
    [null, "halted", null, null],
    [3, "failed", null, "TSR050"],
  ] as const) {
    const played = await giving("stage-image-value", { 1: value });
    assert.equal(played.ending, ended, `${value}`);
    assert.equal(stageImage(played), image);
    assert.equal(played.failure?.code ?? null, code);
  }
});

test("a tag query's bound and tag list fail after a stop, a pick that finds no image goes on, and a say whose text drew from its matches before a later part failed leaves the generator as its row states", async () => {
  const valid: Record<number, SerializableRuntimeValue> = {
    1: 2,
    2: { kind: "list", items: ["bedroom"] },
    3: "shown",
    4: 0,
  };
  for (const [values, code] of [
    [valid, null],
    [{ ...valid, 1: "high" }, "TSR080"],
    [{ ...valid, 2: 3 }, "TSR081"],
    [{ ...valid, 3: { kind: "list", items: [] } }, "TSV042"],
    [{ ...valid, 4: 9 }, null],
  ] as const satisfies readonly (readonly [
    Record<number, SerializableRuntimeValue>,
    string | null,
  ])[]) {
    const played = await giving("tag-query-faults", values);
    assert.equal(played.ending, code === null ? "halted" : "failed", `${code}`);
    assert.equal(played.failure?.code ?? null, code);
  }
});
