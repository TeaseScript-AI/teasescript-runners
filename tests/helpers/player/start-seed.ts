import type { TestContext } from "node:test";

import { DEFAULT_PLAYGROUND_SEED } from "../../../src/runtime/random/random.js";

/**
 * Makes the seeds the page's Start draws known for the rest of test `context` (#4339): `crypto.getRandomValues` gives
 * each one-word `Uint32Array` the next word of `words`, the last one again once they run out, and every other array
 * the real values. By default the Start's seed is the engine's own default, so a session plays as one started without
 * a seed. Returns how many one-word draws there were so far.
 */
export function fixedStartSeeds(
  context: TestContext,
  words: readonly number[] = [DEFAULT_PLAYGROUND_SEED - 1],
): () => number {
  const real = crypto.getRandomValues.bind(crypto);
  let draws = 0;
  const fixed: typeof crypto.getRandomValues = (array) => {
    if (!(array instanceof Uint32Array) || array.length !== 1) return real(array);
    array[0] = words[Math.min(draws, words.length - 1)]!;
    draws += 1;
    return array;
  };
  context.mock.method(crypto, "getRandomValues", fixed);
  return () => draws;
}
