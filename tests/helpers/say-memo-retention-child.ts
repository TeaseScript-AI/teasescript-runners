import { compileSource } from "../../src/compiler.js";
import { generateJavaScript } from "../../src/compiler/javascript/generate.js";
import {
  createFreshGeneratedSession,
  type GeneratedEvent,
} from "../../src/runtime/chain/session.js";
import { loadPlay } from "./expected-play/trace.js";
import { childCases, markerOf, snapshotForRetention } from "./retention-child.js";

/*
 * The retention child of the say memo's test (`say-markup-memo.test.ts`; see `retention-witness.ts`). Each case runs a
 * generated session of a build of its own, kept until the snapshot, whose say interpolates the saved value the session
 * starts with: the case's marker. `ended`: the session and its events are let go of, so nothing of its text may stay
 * while the build lives. `kept`: its events are kept, the control the witness must find.
 */

const SOURCE = [
  'let probe = load "probe", default: ""',
  'say "Said: ${probe}", instant',
  "exit",
].join("\n");
// What stays until the snapshot: each case's build, and the kept events.
const builds: unknown[] = [];
const kept: unknown[] = [];

/** Runs a session of a new build, kept, whose saved value is `marker`, and returns its events. */
async function session(marker: string): Promise<readonly GeneratedEvent[]> {
  const plan = compileSource(SOURCE).plan!;
  const build = await loadPlay(plan, generateJavaScript(plan));
  builds.push(build);
  return createFreshGeneratedSession(build, {
    scriptStorage: [{ key: "probe", value: marker }],
  }).run().events;
}

async function runCases(): Promise<void> {
  for (const { name, seed } of childCases()) {
    const events = await session(markerOf(seed));
    if (name === "kept") kept.push(events);
  }
}

await runCases();
const snapshot = await snapshotForRetention();
process.stdout.write(
  JSON.stringify({ report: { builds: builds.length, kept: kept.length }, snapshot }),
);
