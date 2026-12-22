/**
 * How the browser smoke plays its scenarios: on past a failing one by default, or stopping at the first failure where
 * the builder asks for that with `PLAYER_SMOKE_STOP_AT_FIRST=1` (`tools/player-browser-smoke.mjs` holds the contract).
 */

/** `PLAYER_SMOKE_STOP_AT_FIRST`: `1` stops the run at its first failing scenario; unset or empty, the run goes on. */
export function stopAtFirstOption(value = "") {
  if (value === "" || value === "1") return value === "1";
  throw new Error(`PLAYER_SMOKE_STOP_AT_FIRST takes 1 or nothing, not ${JSON.stringify(value)}`);
}

/**
 * Plays `scenarios`, `[name, run]` pairs, in order, each through `play(name, run)`, and adds each it reached with its
 * seconds to `ran`. A scenario that throws gets `record(name)`; under `stopAtFirst` its error is then thrown, else it
 * joins `failed` with its error, its FAIL line is printed and `fresh()` readies the next scenario. Once every scenario
 * has played, a run with failures prints and throws a `ScenariosFailed` naming each, `note()` after the names.
 */
export async function playScenarios(
  scenarios,
  { stopAtFirst, ran, failed, play, record, fresh, note },
) {
  for (const [name, run] of scenarios) {
    const begun = performance.now();
    const took = () =>
      ran.push({ name, seconds: Math.round((performance.now() - begun) / 100) / 10 });
    try {
      await play(name, run);
    } catch (error) {
      took();
      await record(name);
      if (stopAtFirst) throw error;
      failed.push({ scenario: name, error: errorText(error, "stack") });
      console.log(
        `player-browser-smoke: FAIL ${name}: ${errorText(error, "message").split("\n")[0]}`,
      );
      await fresh();
      continue;
    }
    took();
  }
  if (failed.length === 0) return;
  const ending = new ScenariosFailed(
    `${failed.length} of ${ran.length} scenarios failed: ${failed.map(({ scenario }) => scenario).join(", ")}${note()}`,
  );
  console.log(`player-browser-smoke: FAIL ${ending.message}`);
  throw ending;
}

/** The error that ends a run which went on past its failed scenarios; it stops at none of them. */
export class ScenariosFailed extends Error {}

/**
 * What a scenario rejected with, as text, its `stack` or its `message` where it has one: never throws, so a value
 * that cannot be converted (an object without a prototype) still leaves the run going on.
 */
function errorText(error, part) {
  try {
    const text = error?.[part] ?? error?.message;
    return String(text === undefined ? error : text);
  } catch {
    return "a rejection that cannot be read as text";
  }
}
