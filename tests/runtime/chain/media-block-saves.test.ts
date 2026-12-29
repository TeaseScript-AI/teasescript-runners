import assert from "node:assert/strict";
import baseTest from "node:test";

import { generateJavaScript } from "../../../src/compiler/javascript/generate.js";
import type { GeneratedBuild } from "../../../src/runtime/chain/build.js";
import {
  createFreshGeneratedSession,
  type GeneratedRuntimeSession,
  restoreGeneratedSession,
} from "../../../src/runtime/chain/session.js";
import type { GeneratedLibrary } from "../../../src/runtime/entries/library.js";
import { loadPlay } from "../../helpers/expected-play/trace.js";
import { waitingFixture } from "../../helpers/generated-waiting/waiting-side.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// A save of generated code whose plays have cue and finish blocks (#3018): where it holds each play's creator, a queued
// media block's and a running one's, each on a real save of a fixture's source played by the generator's code.

const FRESH = { seed: 7 };

/** A host operation: a run, a load report, a failed one, or a scene time with each media's progress. */
type Step =
  | readonly ["run"]
  | readonly ["load", mediaId: number, durationMs: number]
  | readonly ["fail", mediaId: number]
  | readonly ["at", nowMs: number, ...progress: (readonly [mediaId: number, progressMs: number])[]];

/** A queued block in a save, a timer's or a media's: the fields these tests read or edit. */
interface Entry {
  mediaId?: number;
  timerId?: number;
  handlerFunctionId: number;
  activation?: number;
  captures: number[];
  dueAtMs: number;
  count: number;
}

/** A frame of a save's chain: the fields these tests read or edit. */
interface Frame {
  readonly functionId?: number;
  activation: number;
  captures?: number[];
  readonly place: number;
  slots: unknown[];
  interruption?: { mediaId?: number; timerId?: number; suspendedAction: unknown };
}

/** A save's state: the fields these tests read or edit. */
interface State {
  chain: Frame[];
  scopes: { bindings: { readonly name: string; value: unknown }[] }[];
  pendingTimerHandlers: Entry[];
  backgroundActions: { readonly kind: string; media?: Record<string, unknown> }[];
  settledMedia: Record<string, unknown>[];
}

interface Saved {
  readonly build: GeneratedBuild<GeneratedLibrary>;
  readonly session: GeneratedRuntimeSession;
  readonly save: string;
}

/** Fixture `name` played by `steps` on a fresh session of generated code, and its save, which reads back unchanged. */
async function saved(name: string, steps: readonly Step[]): Promise<Saved> {
  const { plan } = await waitingFixture(name);
  const build = await loadPlay(plan, generateJavaScript(plan));
  const session = createFreshGeneratedSession(build, FRESH);
  for (const step of steps)
    if (step[0] === "run") session.run();
    else if (step[0] === "load")
      session.reportMediaLoad(step[1], { kind: "loaded", durationMs: step[2] });
    else if (step[0] === "fail") session.reportMediaLoad(step[1], { kind: "failed" });
    else {
      const [, nowMs, ...progress] = step;
      const segments = session.mediaPlaybackProjection();
      session.observeTime(
        nowMs,
        progress.map(([mediaId, progressMs]) => ({
          mediaId,
          segment: segments.find((shown) => shown.mediaId === mediaId)!.segment,
          progressMs,
        })),
      );
    }
  const save = session.exportSave();
  assert.equal(restoreGeneratedSession(build, save).exportSave(), save, `${name} reads back`);
  return { build, session, save };
}

/** `save` as plain data. */
function parsed(save: string): { state: State } {
  // EVIDENCE: test-only: a save this runtime wrote, its state with these fields (`src/runtime/chain/README.md`).
  return JSON.parse(save) as { state: State };
}

const stateOf = (save: string): State => parsed(save).state;

/** The record of active media `mediaId` in `state`. */
function mediaOf(state: State, mediaId: number): Record<string, unknown> {
  return state.backgroundActions.find(
    (action) => action.kind === "media" && action.media?.mediaId === mediaId,
  )!.media!;
}

/** `media-cue-self-record` with its cue waiting at 4 s, the tick's passes to 4 s queued behind it. */
const SELF_RECORD: readonly Step[] = [
  ["run"],
  ["load", 1, 10_000],
  ["run"],
  ["load", 2, 1000],
  ["run"],
  ["at", 1000, [1, 1000], [2, 1000]],
  ["run"],
  ["at", 4000, [1, 4000], [2, 4000]],
];
test("a save holds a play's creator after its media ID, each queued block's, and the running block's own handle and media", async () => {
  const { session, save } = await saved("media-cue-self-record", SELF_RECORD);
  const state = stateOf(save);
  assert.deepEqual(Object.keys(mediaOf(state, 1)).slice(0, 4), [
    "mediaId",
    "activation",
    "captures",
    "media",
  ]);
  // The tick's pass ends at 2, 3 and 4 s, queued one after another while the cue runs, are one entry counted 3.
  assert.deepEqual(state.pendingTimerHandlers, [
    { mediaId: 2, handlerFunctionId: 2, activation: 0, captures: [], dueAtMs: 1000, count: 1 },
    { timerId: 1, handlerFunctionId: 3, activation: 0, captures: [0], dueAtMs: 1500, count: 1 },
    { mediaId: 2, handlerFunctionId: 2, activation: 0, captures: [], dueAtMs: 2000, count: 3 },
  ]);
  const block = state.chain[1]!;
  assert.deepEqual(
    [block.functionId, block.slots, block.interruption?.mediaId],
    [1, [{ scope: 0 }], 1],
  );
  // The cue's region record, which the timer it started captures, binds the cue's own handle.
  assert.deepEqual(state.scopes, [
    { bindings: [{ name: "m", value: { kind: "mediaHandle", mediaId: 1 } }] },
  ]);
  assert.deepEqual(
    session.callStack().map((call) => [call.functionName, call.interruption]),
    [["media cue", "media"]],
  );
});

test("stop() on finished media while a block waits drops its queued blocks and the function scope only they shared", async () => {
  const { save } = await saved("media-cue-shared", [
    ["run"],
    ["load", 1, 1000],
    ["run"],
    ["at", 400, [1, 400]],
    ["run"],
    ["at", 1200, [1, 1000]],
    ["run"],
  ]);
  const state = stateOf(save);
  // The timer's block still waits, after `m.stop()`.
  assert.equal(state.chain[1]!.interruption?.timerId, 1);
  assert.deepEqual([state.pendingTimerHandlers, state.scopes], [[], []]);
});
