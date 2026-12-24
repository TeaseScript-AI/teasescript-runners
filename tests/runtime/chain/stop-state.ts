import assert from "node:assert/strict";

import type { GeneratedRuntimeSession } from "../../../src/runtime/chain/session.js";
import { compareStructures, renderPath } from "../../helpers/runtime-state-comparison.js";

// The stops of a loop a test states by hand on a session of generated code: at each, what the comparison with the
// interpreter compared there, its state and globals whole, their keys in order, and no suspended action.

/** What a stop holds: the session's state and its globals, as `inspectState()` gives them. */
type Stop = Pick<ReturnType<GeneratedRuntimeSession["inspectState"]>, "state" | "globals">;

/** A fresh session's state with seed 7, in its order: each loop's start is it with the fields that loop's start sets. */
export const FRESH_STATE = {
  format: "teasescript-runtime-snapshot",
  version: 100,
  globals: [],
  speakers: [],
  defaultSpeaker: null,
  contextualSpeaker: null,
  rng: { algorithm: "xorshift32-v1", state: 7 },
  warnedSpeakerIds: [],
  nextEventSequence: 1,
  nextSpeakerId: 1,
  currentSessionTimeMs: 0,
  observedSessionTimeMs: 0,
  chatPacingSettings: { baseDelayMs: 1500, delayPerWordMs: 300, delayPerCharacterMs: 30 },
  temporalCaptures: [
    {
      boundaryMs: 0,
      sinceEventSequence: 0,
      epochMs: null,
      context: {
        zone: { name: "UTC", initialOffsetSeconds: 0, transitions: [] },
        presentation: {
          date: "{year}-{month}-{day}",
          time: "{hour}:{minute}",
          timeWithSeconds: "{hour}:{minute}:{second}",
          dateTime: "{year}-{month}-{day} {hour}:{minute}",
          dateTimeWithSeconds: "{year}-{month}-{day} {hour}:{minute}:{second}",
          padDay: true,
          padMonth: true,
          padHour: true,
          hourCycle: "h23",
          dayPeriods: ["AM", "PM"],
        },
      },
    },
  ],
  foregroundAction: null,
  backgroundActions: [],
  nextActionId: 1,
  lastSettlement: null,
  interactionResultHandoff: null,
  settledTimers: [],
  nextTimerId: 1,
  pendingTimerHandlers: [],
  admittedPresses: [],
  stageImage: null,
  capturedImages: [],
  storedFiles: [],
  scriptStorage: [],
  scriptStoragePersistent: false,
  settledMedia: [],
  nextMediaId: 1,
  cameraView: null,
  nextPermanentButtonId: 1,
  liveMessages: [],
  debugMode: false,
  playerProfile: [],
  randomControl: null,
  maxCallDepth: 1024,
  status: "ready",
  failure: null,
} as const;

/** Asserts that `actual` equals `expected`, the keys of each record in order, as the comparison compared them. */
export function sameOrdered(label: string, expected: unknown, actual: unknown): void {
  const compared = compareStructures(expected, actual);
  if (!compared.equal)
    assert.fail(`${label}: differs at ${renderPath(compared.mismatches[0]!.path)}`);
}

/**
 * Asserts that `session` holds `before`'s state with `changes` over it and `before`'s globals, each in order, and no
 * suspended action. Gives the stop, the next one's `before`.
 */
export function stopIs(
  label: string,
  session: GeneratedRuntimeSession,
  before: { readonly state: object; readonly globals: readonly unknown[] },
  changes: Readonly<Record<string, unknown>>,
): Stop {
  const { state, globals } = session.inspectState();
  sameOrdered(
    `${label}, the stop`,
    { state: { ...before.state, ...changes }, globals: before.globals },
    { state, globals },
  );
  assert.deepEqual(
    [session.view().suspendedAction, session.view().suspendedAtMs],
    [null, null],
    label,
  );
  return { state, globals };
}
