// Whether the Playroom build the smoke serves reads Debug's recordings. One with local changes, as a queue job's
// patched tree builds, is refused them by design, so a scenario that reads one checks that refusal instead (#5998).
// Residual: the recovery Worker answers a refused recording as it answers an error thrown before it loads the build
// (no point), and the smoke cannot see its console, so `debugRecovery` says what it saw, not why.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { delay } from "./driver.mjs";

const ASSETS = fileURLToPath(new URL("../../dist/player-app/assets/", import.meta.url));
// `__PLAYER_BUILD__` (`player/vue/vite.config.ts`) as the minifier writes it into the bundle.
const IDENTITY = /\{commit:(null|[`'"][0-9a-f]{40}[`'"]),dirty:(!0|!1|true|false|null),/gu;
/** The page's words for a recording of a build it does not read (`player/persistence/debug-recording/recording-facts.ts`). */
const RECORDING_REFUSED = "The recording is of another format or build, or of no one build.";

/**
 * The identity the build in `assets` carries: its commit, `null` where unknown, and whether it had local changes,
 * `null` where unknown. Throws where its bundle carries none, or two that differ.
 */
export function playroomBuild(assets = ASSETS) {
  const found = new Set();
  for (const file of readdirSync(assets).filter((name) => name.endsWith(".js")))
    for (const [, commit, dirty] of readFileSync(join(assets, file), "utf8").matchAll(IDENTITY))
      found.add(`${commit} ${dirty}`);
  if (found.size !== 1)
    throw new Error(
      `The Playroom build in ${assets} carries ${found.size === 0 ? "no build identity" : `${found.size} build identities: ${[...found].join("; ")}`}`,
    );
  const [commit, dirty] = [...found][0].split(" ");
  return {
    commit: commit === "null" ? null : commit.slice(1, -1),
    dirty: dirty === "null" ? null : dirty === "!0" || dirty === "true",
  };
}

/** Whether Debug reads the recordings `build` makes: its commit known and its tree clean (`unambiguous`, as above). */
export const readsRecordings = (build) => build.commit !== null && build.dirty === false;

/** The status of a run with nothing failed that did not play all it was asked: no pass (0) and no failure (1). */
export const NOT_PLAYED = 77;

/** What `recordingRefused` found not played in this run, each `<scenario> (<what>)`. */
export const notPlayed = [];

/**
 * On `build`, which Debug refuses its recordings, presses `press` until `refused` gives the page's refusal (its reason),
 * within `ms`, then prints and keeps (`notPlayed`) that scenario `name` did not play `what`; rejects where `played` finds the recording read.
 */
export async function recordingRefused(name, what, build, { press, refused, played }, ms = 15_000) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (await played())
      throw new Error(
        `${name}: ${what} played on a locally changed build, whose recording Debug refuses by design (#5998)`,
      );
    const reason = await refused();
    if (reason !== null) {
      notPlayed.push(`${name} (${what})`);
      console.log(
        `player-browser-smoke: ${name}: ${what} not played on a locally changed build (commit ${build.commit}, dirty ${build.dirty}), where Debug reads no recording by design (#5998); seen: ${reason}`,
      );
      return;
    }
    await press();
    await delay(250);
  }
  throw new Error(
    `${name}: no refusal of ${what} within ${ms / 1_000} s on a locally changed build (#5998)`,
  );
}

/** The first console line of the tab of `cdp` with `RECORDING_REFUSED` since the call, or `null`, until `stop()`. */
export function consoleRefusal(cdp) {
  let line = null;
  const stop = cdp.on("Runtime.consoleAPICalled", ({ args }) => {
    const text = args.map((arg) => arg.value ?? arg.description ?? "").join(" ");
    if (line === null && text.includes(RECORDING_REFUSED)) line = text;
  });
  return { refused: async () => line, stop };
}
