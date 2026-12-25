import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";

import { BridgeRequestError } from "../../player/engine-bridge/client.js";
import {
  playerBridgeOps,
  type RandomIntent,
  type RandomNext,
} from "../../player/engine-bridge/player-ops.js";
import type { PackageBuild } from "../../player/engine-bridge/player-ops.js";
import type { PlayerBridge } from "../../player/runtime/player-bridge.js";
import { DEFAULT_TEMPORAL_CONTEXT } from "../../src/temporal.js";
import { inProcessBridge } from "../helpers/bridge/in-process.js";
import {
  buildLoader,
  generatedBuildOf,
  preparedBuild,
} from "../helpers/player/generated-builds.js";
import { asMalformed, untypedClient } from "../helpers/bridge/untyped.js";

/*
 * Debug's random ops as the Playroom's Debug presentation sends them: the host checks their arguments (`ops/random.ts`)
 * and answers a request that names no held session; the composable's senders and session introductions stay
 * classified. And the op table's invariant on catch-ups, which every session op keeps.
 */

const START = { wallClockMs: 0, temporalContext: DEFAULT_TEMPORAL_CONTEXT };

/** An in-process bridge whose host was given `script`'s build, and the build. */
async function servedFor(script: string): Promise<{ bridge: PlayerBridge; build: PackageBuild }> {
  const build = generatedBuildOf(script);
  return { bridge: await inProcessBridge(undefined, buildLoader(build)), build };
}

/** An intent of `owner`: Choose outcomes on with `sites` (every other site asks), or off. */
const intentOf = (
  owner: number,
  intent: number,
  sites: readonly (readonly [string, RandomNext])[] | null,
  resetAt = 0,
): RandomIntent => ({ owner, control: sites === null ? null : { sites }, resetAt, intent });

// The op-table invariant: every session op is classified by how it reaches its session (through `sessionForOperation`,
// ending a catch-up first, on the copy, or not at all); only `adoptCatchUp` reads the publication as it is, to adopt
// the copy it made.
const SESSION_OPS: Readonly<
  Record<
    string,
    | "ends a catch-up"
    | "runs through sessionForOperation"
    | "steps the copy"
    | "reads a view"
    | "adopts"
    | "refuses"
  >
> = {
  continue: "runs through sessionForOperation",
  observeTime: "ends a catch-up",
  observeInput: "ends a catch-up",
  stepTime: "ends a catch-up",
  beginCatchUp: "ends a catch-up",
  stepCatchUp: "steps the copy",
  adoptCatchUp: "adopts",
  dropCatchUp: "ends a catch-up",
  skipPacing: "ends a catch-up",
  viewCalls: "reads a view",
  beginRecording: "runs through sessionForOperation",
  restartTrace: "refuses",
  setDebugMode: "runs through sessionForOperation",
  debugStep: "ends a catch-up",
  debugStepToEvent: "ends a catch-up",
  debugRun: "runs through sessionForOperation",
  resolveDraw: "runs through sessionForOperation",
  reportMediaLoad: "ends a catch-up",
  submitComposer: "runs through sessionForOperation",
  selectChoice: "runs through sessionForOperation",
  activateButton: "runs through sessionForOperation",
  stepFormField: "runs through sessionForOperation",
  dismissFormField: "runs through sessionForOperation",
  clearFormField: "runs through sessionForOperation",
  draftForm: "runs through sessionForOperation",
  submitForm: "runs through sessionForOperation",
  cancelForm: "runs through sessionForOperation",
  skipImage: "runs through sessionForOperation",
  answerImage: "runs through sessionForOperation",
  openUrl: "runs through sessionForOperation",
  closePopup: "runs through sessionForOperation",
  closeExport: "runs through sessionForOperation",
  importText: "runs through sessionForOperation",
  cancelImport: "runs through sessionForOperation",
  draftImport: "runs through sessionForOperation",
  pressPermanentButton: "runs through sessionForOperation",
  completeStorageWrite: "runs through sessionForOperation",
  applyStorageEdit: "runs through sessionForOperation",
  answerCapture: "ends a catch-up",
  answerFileStore: "ends a catch-up",
  answerLock: "ends a catch-up",
};

test("every session op is classified, and only adoptCatchUp, the recording's read and Debug's read of generated code read the publication as it is", () => {
  const ops = Object.entries(playerBridgeOps())
    .filter(([, op]) => op.session === "existing")
    .map(([name]) => name)
    .sort();
  assert.deepEqual(ops, Object.keys(SESSION_OPS).sort(), "each session op is in the table");
  const folder = new URL("../../../player/engine-bridge/", import.meta.url);
  const readers: string[] = [];
  for (const dir of ["", "ops/"])
    for (const file of readdirSync(new URL(dir, folder))
      .filter((each) => each.endsWith(".ts"))
      .sort())
      for (const line of readFileSync(new URL(dir + file, folder), "utf8").split("\n"))
        if (/\w\.publication\b/u.test(line)) readers.push(`${dir}${file}: ${line.trim()}`);
  assert.equal(readers.length, 3, readers.join("\n"));
  assert.match(readers[0]!, /^ops\/session\.ts: .*adoptPlayerRuntimeCatchUp\(held\.publication/u);
  // The connection's recording follows the session's engine, read as it is (`ops/session.ts`, `selectionOf`).
  assert.match(
    readers[1]!,
    /^ops\/session\.ts: recording: \(\) => held\.publication\.engine\.recording\(\),$/u,
  );
  // Debug's view reads a session of generated code as published, with or without the trace (`ops/trace.ts`, `debugView`).
  assert.match(readers[2]!, /^ops\/trace\.ts: .*held\.publication/u);
});

// The introduction inventory classifies, as a Start or a restore, the lines in `SESSION_INTRODUCTIONS` that match a
// listed spelling immediately followed by `(`, excluding the definition pattern. Only a Start carries its Playroom's
// random ownership (`startRandom()`); a restore takes it at its adoption. A call in another file, or through an alias
// or another name, is not seen: add the file or the spelling.
const SESSION_INTRODUCTIONS: Readonly<Record<string, readonly (readonly [string, string])[]>> = {
  "player/vue/src/session/usePlayerSession.ts": [],
  "player/vue/src/session/activation/useSessionActivation.ts": [
    [
      "begin: (origin, sent, step, chosen) => startedSession(create, step, origin, sent, chosen)",
      "start: Start",
    ],
    [
      "return requireBridge().start(start.plan, options, true, startRandom(), origin.begin, step)",
      "by kind: `startedSession`'s held plan, or the one its `fresh` prepared, with `random`",
    ],
  ],
  "player/vue/src/session/persistence/useKeptSession.ts": [
    ["prepareRestore(found.session, found.keep)", "restore: a kept session"],
    [
      "prepareRestore(found.session, found.keep)",
      "restore: the kept session a Start's recheck found",
    ],
  ],
  "player/vue/src/session/useSessionRewind.ts": [
    ['showRewound(inspected, "inspected")', "restore: a seek's state, paused"],
    [
      'showPinned: (pinned) => showRewound(pinned, "pinned")',
      "restore: the live session's pinned publication, shown again; its control comes back in `resume`",
    ],
  ],
  "player/vue/src/debug/history/useDebugRewind.ts": [],
  "player/vue/src/session/rewindOwner.ts": [],
};

/** The session composable's files: `usePlayerSession.ts` and the owner modules it is composed of. */
const COMPOSABLE_FILES = [
  "player/vue/src/session/usePlayerSession.ts",
  "player/vue/src/session/useRandomControl.ts",
  "player/vue/src/session/useDebugModeAndTrace.ts",
  "player/vue/src/session/debugModeTransition.ts",
  "player/vue/src/session/useSessionMedia.ts",
  "player/vue/src/session/useSessionRewind.ts",
  "player/vue/src/session/persistence/useStorageRoute.ts",
  "player/vue/src/session/persistence/useSavedValues.ts",
  "player/vue/src/session/persistence/useKeptSession.ts",
  "player/vue/src/session/persistence/useSavedDataTransfer.ts",
  "player/vue/src/session/persistence/useSessionTransfer.ts",
  "player/vue/src/session/activation/useSessionActivation.ts",
  "player/vue/src/session/activation/work/adopt.ts",
  "player/vue/src/session/activation/work/continue.ts",
  "player/vue/src/session/activation/work/draw.ts",
  "player/vue/src/session/activation/work/stop.ts",
  "player/vue/src/session/activation/work/target.ts",
] as const;
/** The text of the session composable's files, one after another. */
function composableText(): string {
  return COMPOSABLE_FILES.map((file) =>
    readFileSync(new URL(`../../../${file}`, import.meta.url), "utf8"),
  ).join("\n");
}

// The senders of a random op in the session composable, found by their op names as string literals, each classified: only
// `adoptRandom` gives a session a Playroom's control, and only at the invariant's points, which its comment names; a
// settings change never does. A sender in another module needs adding here.
const RANDOM_SENDERS: readonly (readonly [string, string])[] = [
  [
    '.request("randomControl", { intent: lastRandom }',
    "not adopting: a settings change (`flushRandom`)",
  ],
  ['"randomControl",', "not adopting: the Playroom's teardown"],
  ['"adoptRandom",', "adopting: `adoptRandom`, the one adoption"],
  [
    '.request("releaseRandom",',
    "releasing: Continue without a control, before its kept draw went on",
  ],
  [
    'clock().before("randomControl");',
    "no sender: the clock's work kind before a settings change (`before`)",
  ],
];

test("every random-op sender in the composable is classified as adopting or not", () => {
  const lines = composableText()
    .split("\n")
    .filter((line) => /"(randomControl|adoptRandom|releaseRandom)"/u.test(line));
  assert.equal(lines.length, RANDOM_SENDERS.length, lines.map((line) => line.trim()).join(" / "));
  const left = [...lines];
  for (const [anchor, kind] of RANDOM_SENDERS) {
    const at = left.findIndex((line) => line.includes(anchor));
    assert.notEqual(at, -1, `${kind} at ${anchor}`);
    left.splice(at, 1);
  }
  // `adoptRandom` is called only at the invariant's points.
  const composable = composableText();
  const calls = composable
    .split("\n")
    .filter((line) => /\badoptRandom\(/u.test(line) && !/function adoptRandom/u.test(line));
  assert.deepEqual(
    calls.map((line) => line.trim()),
    [
      // The activation owner's dependency, which forwards its adoption to the random control's, and the rewind's return
      // of the control to the live session it held.
      "adoptRandom: (next, origin) => adoptRandom(next, origin),",
      "adoptRandom(live, origin);",
      "if (!paused) adoptRandom(next, origin);",
      "adoptRandom(current, activationRun.current());",
      "adopt: (target, run) => adoptRandom(sessionOf(target), run),",
      // The adoption's work and its target's operation (`work/`), which sends it.
      "return target.adoptRandom(intent).then(",
      "adoptRandom(intent: RandomIntent): Promise<BridgeResult>;",
      "adoptRandom(intent) {",
    ],
  );
});

test("every session introduction in the composable and rewind is classified as a Start or a restore", () => {
  const callee =
    /\b(startedSession|introduceNow|prepareRestore|requireBridge\(\)\.start|showRewound|host\.show)\(/u;
  const definition = /function (startedSession|prepareRestore|showRewound)\(/u;
  for (const [file, classified] of Object.entries(SESSION_INTRODUCTIONS)) {
    const calls = readFileSync(new URL(`../../../${file}`, import.meta.url), "utf8")
      .split("\n")
      .filter((line) => callee.test(line) && !definition.test(line));
    assert.equal(
      calls.length,
      classified.length,
      `${file}: ${calls.map((line) => line.trim()).join(" / ")}`,
    );
    const left = [...calls];
    for (const [anchor, kind] of classified) {
      const at = left.findIndex((line) => line.includes(anchor));
      assert.notEqual(at, -1, `${file}: ${kind} at ${anchor}`);
      left.splice(at, 1);
    }
  }
  // `startedSession` carries `startRandom()` for a Start only; the activation owner's dependency forwards it.
  const composable = composableText();
  assert.deepEqual(
    composable.match(/.*startRandom\(\).*/gu)?.map((line) => line.trim()),
    [
      "startRandom: () => startRandom(),",
      "return requireBridge().start(start.plan, options, true, startRandom(), origin.begin, step);",
    ],
  );
});

test("malformed random arguments are refused before anything runs", async () => {
  const { bridge, build } = await servedFor("let roll = randomInteger(1..=6)\nexit");
  const session = await bridge.start(await preparedBuild(bridge, build), START, false, {
    owner: 1,
  });
  const refused = (error: unknown) =>
    error instanceof BridgeRequestError && error.code === "arguments";
  for (const intent of [
    null,
    { ...intentOf(1, 2, []), owner: 0 },
    { ...intentOf(1, 2, []), intent: 0 },
    { ...intentOf(1, 2, []), resetAt: 3 },
    { ...intentOf(1, 2, []), control: { sites: [["a", "ask"]] } },
    { ...intentOf(1, 2, []), more: 1 },
  ])
    await assert.rejects(
      // Malformed on purpose, as the rest below: the host refuses them.
      bridge.client.request("randomControl", asMalformed({ intent })),
      refused,
      JSON.stringify(intent),
    );
  const drawId = 1;
  for (const args of [
    { drawId, outcome: "natural" },
    { drawId, outcome: 3, record: null },
    { drawId, outcome: "natural", record: { resetAt: "0" } },
  ])
    await assert.rejects(
      bridge.request(session, "resolveDraw", asMalformed(args)),
      refused,
      JSON.stringify(args),
    );
  await assert.rejects(
    bridge.client.request("randomTried", asMalformed({ session: session.id })),
    refused,
  );
  // A settings change names no session; `adoptRandom` does.
  await assert.rejects(
    bridge.client.request(
      "randomControl",
      asMalformed({ intent: intentOf(1, 3, []), session: session.id }),
    ),
    refused,
  );
  for (const args of [
    { session: session.id },
    { intent: intentOf(1, 3, []) },
    { session: 1, intent: intentOf(1, 3, []) },
  ])
    await assert.rejects(
      bridge.client.request("adoptRandom", asMalformed(args)),
      refused,
      JSON.stringify(args),
    );
  for (const args of [{}, { session: 1 }, { session: session.id, more: 1 }])
    await assert.rejects(
      bridge.client.request("releaseRandom", asMalformed(args)),
      refused,
      JSON.stringify(args),
    );
  await assert.rejects(
    bridge.start("p1", START, false, { owner: 1, intent: intentOf(2, 1, []) }),
    refused,
  );
});

test("each random op answers once the host admits the request, for a session and for one it does not hold; a draw's resolution with no held session is the host's session refusal", async () => {
  const { bridge, build } = await servedFor(
    'let roll = randomInteger(1..=6)\nlet answer = askText "Ready?"\nexit',
  );
  const client = untypedClient(bridge.client);
  const session = await bridge.start(await preparedBuild(bridge, build), START, false, {
    owner: 1,
  });
  const intent = intentOf(1, 1, []);
  const answer = async (op: string, args: unknown) => (await client.request(op, args)).result;
  // A first owner's intent forgets the (empty) history, which raises its revision once (`alignRandom`).
  assert.deepEqual(await answer("randomControl", { intent }), { revision: 1 });
  for (const id of [session.id, "nobody"]) {
    assert.deepEqual(await answer("adoptRandom", { session: id, intent }), { revision: 1 }, id);
    assert.equal(await answer("releaseRandom", { session: id }), null, id);
  }
  assert.deepEqual(await answer("randomTried", { session: session.id, site: "s" }), null);
  await assert.rejects(
    client.request("randomTried", { session: "nobody", site: "s" }),
    (error: unknown) => error instanceof BridgeRequestError && error.name === "SessionGoneError",
  );
  const draw = { drawId: 1, outcome: "natural", record: null } as const;
  assert.deepEqual((await bridge.request(session, "resolveDraw", draw)).outcome, {
    kind: "noPendingDraw",
  });
  await assert.rejects(
    client.request("resolveDraw", draw, { session: "nobody" }),
    (error: unknown) => error instanceof BridgeRequestError && error.code === "session",
  );
  // Nothing changed the session.
  assert.equal(bridge.latest(session)!.state.status, "waiting");
});
