import assert from "node:assert/strict";
import test from "node:test";

import { connectBridge } from "../../player/engine-bridge/client.js";
import { admissionOf, type HeldMedia } from "../../player/engine-bridge/held-media.js";
import { nodeWorkerPort } from "../../player/engine-bridge/node-client.js";
import { PlayerBridge } from "../../player/runtime/player-bridge.js";
import {
  adoptPlayerRuntimeCatchUp,
  answerPlayerRuntimeCapture,
  beginPlayerRuntimeCatchUp,
  completePlayerRuntimeStorageWrite,
  dropPlayerRuntimeCatchUp,
  observePlayerRuntimeTime,
  reportPlayerRuntimeMediaLoad,
  stepPlayerRuntimeCatchUp,
  submitPlayerRuntimeComposer,
  type PlayerRuntimeCatchUp,
  type PlayerRuntimeSession,
} from "../../player/runtime/runtime-adapter.js";
import {
  activePlayerRuntimeCapture,
  activePlayerRuntimeInteraction,
  pendingPlayerRuntimeStorageWrite,
  playerRuntimeMedia,
  type PlayerSession,
} from "../../player/runtime/runtime-view.js";
import { DEFAULT_TEMPORAL_CONTEXT } from "../../src/temporal.js";
import { untypedBridge } from "../helpers/bridge/untyped.js";
import {
  buildsOf,
  generatedBuildOf,
  generatedSessionOf,
  preparedBuild,
} from "../helpers/player/generated-builds.js";

// Each engine call of one tape (`TAPE`) gives, over a Worker, the adapter's own result and publication.

const BUILD = { commit: null, dirty: null, mode: null, appVersion: null };
const WORKER = new URL("../../player/engine-bridge/node-worker.js", import.meta.url);
const TEMPORAL = DEFAULT_TEMPORAL_CONTEXT;
const START = {
  wallClockMs: 0,
  temporalContext: TEMPORAL,
  scriptStorage: [],
  persistentScriptStorage: true,
};
const HELD: HeldMedia = [{ reference: "photo-1", kind: "image" }];

/**
 * An input, a save and its acknowledgement, a medium with a cue (an async play waits for its load), a capture, a timer,
 * and long waits to catch up on.
 */
const SCRIPT = [
  'let name = askText "Name?"',
  'save name as "name"',
  'let m = playAudio async "loop.mp3" {',
  "  at 1 s {",
  '    say "cue ${name}", instant',
  "  }",
  "}",
  "let photo = takePhoto()",
  "timer async 2 s {",
  '  say "tick", instant',
  "}",
  "wait 4 s",
  "wait 4 s",
  "m.stop()",
  'say "done", instant',
  "exit",
].join("\n");
const SCRIPT_BUILD = generatedBuildOf(SCRIPT);

/** A Node engine Worker, given the build, with test settings in its environment while it starts. */
async function worker(env: Readonly<Record<string, string>> = {}): Promise<PlayerBridge> {
  const previous = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));
  Object.assign(process.env, env);
  try {
    return new PlayerBridge(
      await connectBridge(nodeWorkerPort(WORKER, BUILD, buildsOf(SCRIPT_BUILD)), BUILD),
    );
  } finally {
    for (const [key, value] of Object.entries(previous))
      if (value === undefined) Reflect.deleteProperty(process.env, key);
      else process.env[key] = value;
  }
}

/** One step of the tape, as an op and its arguments, from what the session shows; `null` once the step is not due. */
type Step = (shown: Pick<PlayerSession, "state">) => { op: string; args: unknown } | null;

/** The medium's progress at `atMs`, from its start at 0 ms, as the Playroom samples it. */
const progress = (shown: Pick<PlayerSession, "state">, atMs: number) =>
  playerRuntimeMedia(shown.state).media.flatMap((medium) =>
    medium.loaded ? [{ mediaId: medium.mediaId, segment: medium.segment, progressMs: atMs }] : [],
  );

const TAPE: readonly (readonly [string, Step])[] = [
  [
    "answer",
    (shown) => ({
      op: "submitComposer",
      args: {
        actionId: activePlayerRuntimeInteraction(shown.state)!.actionId,
        text: "Ann",
        input: "enter",
      },
    }),
  ],
  [
    "acknowledge",
    (shown) => ({
      op: "completeStorageWrite",
      args: { actionId: pendingPlayerRuntimeStorageWrite(shown.state)!.actionId, stored: true },
    }),
  ],
  [
    "load",
    (shown) => ({
      op: "reportMediaLoad",
      args: {
        mediaId: playerRuntimeMedia(shown.state).media[0]!.mediaId,
        report: { kind: "loaded", durationMs: 20_000 },
      },
    }),
  ],
  [
    "photo",
    (shown) => ({
      op: "answerCapture",
      args: {
        actionId: activePlayerRuntimeCapture(shown.state)!.actionId,
        answer: { kind: "captured", reference: "photo-1" },
        held: HELD,
      },
    }),
  ],
  ["cue", (shown) => ({ op: "observeTime", args: { atMs: 1_500, media: progress(shown, 1_500) } })],
  ["catch up", () => ({ op: "beginCatchUp", args: { targetMs: 5_000 } })],
  ["step", () => ({ op: "stepCatchUp", args: { budgetMs: 0 } })],
  ["step", () => ({ op: "stepCatchUp", args: { budgetMs: 0 } })],
  ["adopt", () => ({ op: "adoptCatchUp", args: null })],
  ["catch up again", () => ({ op: "beginCatchUp", args: { targetMs: 9_000 } })],
  ["step", () => ({ op: "stepCatchUp", args: { budgetMs: 0 } })],
  ["drop", () => ({ op: "dropCatchUp", args: null })],
  ["end", (shown) => ({ op: "observeTime", args: { atMs: 9_500, media: progress(shown, 9_500) } })],
];

/** Every argument a step of the tape gives, by name. */
interface TapeArguments {
  readonly actionId: number;
  readonly text: string;
  readonly input: "enter";
  readonly stored: boolean;
  readonly answer: { readonly kind: "captured"; readonly reference: string };
  readonly held: HeldMedia;
  readonly mediaId: number;
  readonly report: { readonly kind: "loaded"; readonly durationMs: number };
  readonly atMs: number;
  readonly media: readonly { mediaId: number; segment: number; progressMs: number }[];
  readonly targetMs: number;
}

/**
 * What a step shows, comparable across the two runs: a publication's critical view (the view projection), so the
 * adapter's own session is compared without its active calls.
 */
const shownOf = (session: Pick<PlayerSession, "state" | "events">) => {
  const { calls: _calls, ...state } = { calls: undefined, ...session.state };
  return { state, events: [...session.events] };
};

/** The tape over the bridge: each step's result and what shows after it. */
async function overBridge(bridge: PlayerBridge) {
  let session = await bridge.start(await preparedBuild(bridge, SCRIPT_BUILD), START, false);
  const steps: unknown[] = [shownOf(session)];
  for (const [name, step] of TAPE) {
    const sent = step(session)!;
    const result = await untypedBridge(bridge).request(session, sent.op, sent.args);
    session = bridge.latest(session)!;
    steps.push({ name, result, ...shownOf(session) });
  }
  return steps;
}

/** The same tape on the adapter itself, on a session of the same build: the oracle. */
async function onAdapter() {
  let session: PlayerRuntimeSession = await generatedSessionOf(SCRIPT_BUILD, START);
  let catchUp: PlayerRuntimeCatchUp | null = null;
  const steps: unknown[] = [shownOf(session)];
  for (const [name, step] of TAPE) {
    const { op, args } = step(session)!;
    // EVIDENCE: fixture: the tape's arguments for each op, as written above.
    const a = args as TapeArguments;
    let result: object | string | null = null;
    const apply = (next: { readonly session: PlayerRuntimeSession; readonly outcome: object }) => {
      session = next.session;
      result = next.outcome;
    };
    if (op === "submitComposer") apply(submitPlayerRuntimeComposer(session, a.text)!);
    else if (op === "completeStorageWrite")
      apply(completePlayerRuntimeStorageWrite(session, a.actionId, a.stored));
    else if (op === "answerCapture")
      apply(answerPlayerRuntimeCapture(session, a.actionId, a.answer, admissionOf(a.held)));
    else if (op === "reportMediaLoad")
      apply(reportPlayerRuntimeMediaLoad(session, a.mediaId, a.report));
    else if (op === "observeTime") {
      catchUp = null;
      apply(observePlayerRuntimeTime(session, a.atMs, a.media));
    } else if (op === "beginCatchUp") catchUp = beginPlayerRuntimeCatchUp(session, a.targetMs);
    else if (op === "stepCatchUp") result = stepPlayerRuntimeCatchUp(catchUp!, () => false);
    else if (op === "adoptCatchUp") {
      session = adoptPlayerRuntimeCatchUp(session, catchUp!) ?? session;
      catchUp = null;
      result = { adopted: true };
    } else if (op === "dropCatchUp") {
      dropPlayerRuntimeCatchUp(catchUp!);
      catchUp = null;
    }
    steps.push({ name, result, ...shownOf(session) });
  }
  return steps;
}

test("each engine call of the tape in a Worker gives the adapter's own result and shows what the adapter shows", async () => {
  const oracle = await onAdapter();
  const remote = await worker();
  try {
    assert.deepEqual(await overBridge(remote), oracle, "every step shows what the adapter shows");
  } finally {
    remote.client.terminate();
  }
});
