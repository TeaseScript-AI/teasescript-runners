import assert from "node:assert/strict";

import { instructionSourcePath, type InstructionPlan } from "../../src/plan/model.js";
import {
  interactionDeadlineMs,
  type RuntimeForegroundActionSnapshot,
  type RuntimePendingActionSnapshot,
} from "../../src/runtime/actions/model.js";
import type { RuntimeInterruptibleActionSnapshot } from "../../src/runtime/actions/interrupts.js";
import { hatch } from "./bridge/in-process.js";
import { instructionOfPlace } from "../../src/plan/instruction-places.js";
import { publicationFacts } from "../../player/engine-bridge/instruction-facts.js";
import type { PlayerBridge } from "../../player/runtime/player-bridge.js";
import type {
  PlayerRuntimeSession,
  PlayerRuntimeState,
} from "../../player/runtime/runtime-adapter.js";
import {
  playerRuntimeCalls,
  playerRuntimeDebugCountdown,
  playerRuntimeDebugNow,
  type PlayerDebugCall,
  type PlayerDebugSourceLocation,
  type PlayerDebugTimer,
  type PlayerRuntimeDebugCountdown,
  type PlayerRuntimeDebugNow,
  type PlayerSession,
} from "../../player/runtime/runtime-view.js";

/*
 * Playroom Debug's readers as tests use them (the view projection). The readers run in the main realm on a published view; this file
 * gives them an adapter session's view, as its publication carries it, and compares each result with the frozen oracle
 * below: the readers as they were before the view projection moved them (`player/runtime/runtime-adapter.ts` at d6e83b181, lines 646–923,
 * verbatim but for their names), which read the plan itself, not the facts a publication carries.
 */

/** A state whose position and records name their instructions, as the oracle below reads it. */
type TodayState = Omit<
  PlayerRuntimeState,
  "foregroundAction" | "backgroundActions" | "interruptions"
> & {
  readonly nextInstruction: number;
  readonly foregroundAction: RuntimeForegroundActionSnapshot | null;
  readonly backgroundActions: readonly RuntimePendingActionSnapshot[];
  readonly interruptions: readonly {
    readonly suspendedAction: RuntimeInterruptibleActionSnapshot | null;
    readonly startedAtMs: number;
  }[];
};

/**
 * `session`'s state as the oracle below reads it, its records naming their instructions: a generated session's with
 * each action's and its own place read as the plan instruction it is of
 * (`instructionOfPlace`), its root's start before its first run.
 */
function today(session: Pick<PlayerRuntimeSession, "plan" | "state">): TodayState {
  const { plan, state } = session;
  const named = <A extends object>(action: A) =>
    "place" in action && typeof action.place === "number"
      ? { ...action, owningInstruction: instructionOfPlace(action.place) }
      : action;
  const read =
    "nextInstruction" in state
      ? state
      : {
          ...state,
          nextInstruction:
            state.place === null
              ? plan.files[0]!.startInstruction
              : instructionOfPlace(state.place),
          foregroundAction: state.foregroundAction === null ? null : named(state.foregroundAction),
          interruptions: state.interruptions.map(({ suspendedAction, startedAtMs }) => ({
            suspendedAction: suspendedAction === null ? null : named(suspendedAction),
            startedAtMs,
          })),
          backgroundActions: state.backgroundActions.map(named),
        };
  assert.ok(
    namesInstructions(read),
    "The oracle reads a state whose records name their instructions.",
  );
  return read;
}

/**
 * Whether `state` names its position by instruction, as the interpreter's did; its actions then name their owning
 * instructions too, as `today` gives a generated state's.
 */
function namesInstructions(state: PlayerRuntimeState): state is TodayState {
  return "nextInstruction" in state;
}

/** `session`'s view as its publication carries it, with the call view (`calls`) or without it. */
function viewOf(
  session: PlayerRuntimeSession,
  calls = true,
): Pick<PlayerSession, "state" | "facts" | "callView"> {
  const { calls: active, ...state } = session.state;
  return {
    state,
    facts: publicationFacts(session, calls),
    callView: calls ? { calls: active } : null,
  };
}

/** Debug's Now view of `session` at `nowMs`, which must equal the oracle's. */
export function debugNow(session: PlayerRuntimeSession, nowMs: number): PlayerRuntimeDebugNow {
  const view = playerRuntimeDebugNow(viewOf(session), nowMs);
  assert.deepEqual(view, planDebugNow(session, nowMs));
  return view!;
}

/** `session`'s active calls, which must equal the oracle's. */
export function debugCalls(session: PlayerRuntimeSession): readonly PlayerDebugCall[] {
  const calls = playerRuntimeCalls(viewOf(session));
  assert.deepEqual(calls, planCalls(session));
  return calls!;
}

/** `session`'s Debug countdown, from the critical view alone, which must equal the oracle's. */
export function debugCountdown(session: PlayerRuntimeSession): PlayerRuntimeDebugCountdown | null {
  const countdown = playerRuntimeDebugCountdown(viewOf(session, false));
  assert.deepEqual(countdown, planDebugCountdown(session));
  return countdown;
}

/**
 * What Debug's readers give for a published session, with its facts and call view, comparable across backends. Without
 * the call view the call readers give `null` and the facts name only the critical set: the owners of the media, the
 * foreground and the suspended action, and no position or call. In-process, each fact is the plan's for the field the
 * host's own session holds, and each result equals the oracle's on that session, with the call view, or for the
 * countdown always.
 */
export function viewed(session: PlayerSession) {
  const result = {
    facts: session.facts,
    callView: session.callView,
    countdown: playerRuntimeDebugCountdown(session),
    calls: playerRuntimeCalls(session),
    now: playerRuntimeDebugNow(session, 0),
  };
  const { state } = session;
  const critical = [
    ...state.backgroundActions.filter((a) => a.kind === "media"),
    ...(state.foregroundAction === null ? [] : [state.foregroundAction]),
    ...state.interruptions.flatMap(({ suspendedAction }) => suspendedAction ?? []),
  ].map((action) => action.actionId);
  if (session.callView === null) {
    assert.equal(result.calls, null);
    assert.equal(result.now, null);
    assert.deepEqual(ownerIds(session), new Set(critical));
    assert.deepEqual([session.facts.next, session.facts.calls], [null, []]);
  }
  if (inProcess(session))
    hatch(session, (held) => {
      // The host's latest publication is the store's: the same revision.
      assert.equal(held.revision, session.revision);
      const { plan } = held;
      const own = today(held);
      // Each owner is its action's owning instruction's: its file, line and kind, a `wait` giving its command.
      const actions = [
        ...own.backgroundActions,
        ...(own.foregroundAction === null ? [] : [own.foregroundAction]),
        ...own.interruptions.flatMap(({ suspendedAction }) => suspendedAction ?? []),
      ];
      for (const [id, fact] of Object.entries(session.facts.owners)) {
        const action = actions.find((each) => each.actionId === Number(id));
        assert.ok(action !== undefined, `action ${id} is live`);
        assert.deepEqual(fact, planFact(plan, action.owningInstruction), `owner of action ${id}`);
      }
      assert.deepEqual(result.countdown, planDebugCountdown(held));
      if (session.callView !== null) {
        // With the call view, also every timer's owner, the next instruction's (none once halted) and each call's return
        // instruction's.
        const timers = own.backgroundActions.filter((a) => a.kind === "timer");
        assert.deepEqual(
          ownerIds(session),
          new Set([...critical, ...timers.map((a) => a.actionId)]),
        );
        assert.deepEqual(
          session.facts.next,
          own.status === "halted" ? null : planFact(plan, own.nextInstruction),
        );
        assert.deepEqual(
          session.facts.calls,
          own.calls.map((call) => planFact(plan, call.returnInstruction)),
        );
        assert.deepEqual(session.callView.calls, held.state.calls);
        assert.deepEqual(result.calls, planCalls(held));
        assert.deepEqual(result.now, planDebugNow(held, 0));
      }
    });
  return result;
}

/** The action IDs whose owners `session`'s facts name. */
function ownerIds(session: PlayerSession): Set<number> {
  return new Set(Object.keys(session.facts.owners).map(Number));
}

/** Plan instruction `index`'s file, line and kind as a fact gives them, a `wait` giving its command. */
function planFact(plan: InstructionPlan, index: number) {
  const instruction = plan.instructions[index];
  return instruction === undefined
    ? { path: instructionSourcePath(plan, index), line: 0, kind: "end" }
    : {
        path: instructionSourcePath(plan, index),
        line: instruction.span.sl + 1,
        kind: instruction.kind === "wait" ? instruction.command : instruction.kind,
      };
}

/** Whether `value` is a published session as the Playroom holds it: with its connection, lineage and call view. */
function isPublished(
  value: PlayerRuntimeSession | null,
): value is PlayerRuntimeSession & PlayerSession {
  return value !== null && "connection" in value && "lineage" in value && "callView" in value;
}

/**
 * The composable's shown session `value`, which a test's host interface types as an adapter session for the facade's
 * ops, as the published session it is.
 */
export function published(value: PlayerRuntimeSession | null): PlayerSession {
  assert.ok(isPublished(value), "a published session");
  return value;
}

/** Whether `session` belongs to an in-process backend, whose host's sessions `hatch` reads. */
function inProcess(session: PlayerSession): boolean {
  try {
    return hatch(session, () => true);
  } catch {
    return false;
  }
}

/** Starts or ends `session`'s call view; returns its latest publication after the reply merged. */
export async function viewCalls(
  bridge: PlayerBridge,
  session: PlayerSession,
  on: boolean,
): Promise<PlayerSession> {
  const merged = await bridge.viewCalls(session, on);
  assert.ok(merged !== null, "the reply is of the store's latest publication");
  assert.equal(merged, bridge.latest(session));
  return merged;
}

/**
 * `value` without its entries named `keys` (its `viewed` ones), at any depth: what a tape shows of the critical view
 * alone.
 */
export function withoutViews<T>(value: T, keys: readonly string[] = ["viewed"]): T {
  if (Array.isArray(value)) {
    // EVIDENCE: fixture: an array maps to an array of the same items' copies, for a deep comparison only.
    return value.map((item: unknown) => withoutViews(item, keys)) as T;
  }
  if (typeof value !== "object" || value === null) return value;
  // EVIDENCE: fixture: the copy has the same entries but `keys`, for a deep comparison only.
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => !keys.includes(key))
      .map(([key, item]) => [key, withoutViews(item, keys)]),
  ) as T;
}

// The oracle: the readers before the view projection, verbatim but for their names.

function planDebugCountdown(
  session: Pick<PlayerRuntimeSession, "plan" | "state">,
): PlayerRuntimeDebugCountdown | null {
  const snapshot = today(session);
  if (snapshot.status !== "running" && snapshot.status !== "waiting") return null;
  const foreground = snapshot.foregroundAction;
  let countdown: PlayerRuntimeDebugCountdown | null = null;
  if (foreground?.kind === "interaction") {
    const deadlineMs = interactionDeadlineMs(foreground);
    if (deadlineMs !== null) countdown = { kind: "button", deadlineMs };
  } else if (foreground?.kind === "delay") {
    const owner = session.plan.instructions[foreground.owningInstruction];
    if (owner?.kind === "wait" && owner.command === "wait")
      countdown = { kind: "wait", deadlineMs: foreground.deadlineMs };
  } else if (foreground?.kind === "chatPacingGate") {
    countdown = { kind: "pacing", deadlineMs: foreground.deadlineMs };
  }
  return countdown === null ? null : Object.freeze(countdown);
}

function debugLocation(
  plan: InstructionPlan,
  instruction: number,
  line = plan.instructions[instruction]!.span.sl + 1,
): PlayerDebugSourceLocation {
  return Object.freeze({ path: instructionSourcePath(plan, instruction), line });
}

function debugWaitKind(plan: InstructionPlan, action: RuntimeForegroundActionSnapshot) {
  switch (action.kind) {
    case "delay": {
      const owner = plan.instructions[action.owningInstruction];
      return owner?.kind === "wait" && owner.command === "wait" ? "wait" : "timer";
    }
    case "interaction":
      return action.interactionKind === "button" ||
        action.interactionKind === "choice" ||
        action.interactionKind === "image" ||
        action.interactionKind === "popup" ||
        action.interactionKind === "url" ||
        action.interactionKind === "export" ||
        action.interactionKind === "import"
        ? action.interactionKind
        : "input";
    case "chatPacingGate":
      return "pacing";
    case "mediaPlayback":
      return "media";
    case "storageWrite":
      return "save";
    case "capture":
      return "photo";
    case "fileStore":
      return "file";
    case "lock":
      return action.call === "encryptText" || action.call === "encryptFile" ? "lock" : "unlock";
  }
}

/**
 * The active calls, innermost first, also of a failed session, where they are the calls the error happened in. Work is
 * proportional to the call depth.
 */
function planCalls(
  session: Pick<PlayerRuntimeSession, "plan" | "state">,
): readonly PlayerDebugCall[] {
  const { plan } = session;
  const snapshot = today(session);
  // Each frame runs in the file that the next inner frame was called from, the innermost in the next statement's file.
  const calls: PlayerDebugCall[] = [];
  let runningIn = instructionSourcePath(plan, snapshot.nextInstruction);
  for (const call of [...snapshot.calls].reverse()) {
    const from =
      call.interruption === null
        ? debugLocation(plan, call.returnInstruction, call.callSiteSpan.start.line + 1)
        : debugLocation(plan, call.returnInstruction);
    calls.push(
      Object.freeze({
        kind: call.kind === "file" ? "file" : (call.interruption ?? "function"),
        name: call.kind === "file" ? runningIn : call.functionName,
        from,
      }),
    );
    runningIn = from.path;
  }
  return Object.freeze(calls);
}

/**
 * Where the session is, for Playroom Debug's Now view at display scene time `nowMs`: the next statement, the statement
 * whose foreground action it waits for, the active calls, every timer, hidden ones included, and the active media. Paths are package
 * paths, relative to the folder of the entry script. Read-only and derived on demand; it adds nothing to the session.
 */
function planDebugNow(
  session: Pick<PlayerRuntimeSession, "plan" | "state">,
  nowMs: number,
): PlayerRuntimeDebugNow {
  const { plan } = session;
  const snapshot = today(session);
  const now = Math.max(snapshot.observedSessionTimeMs, nowMs);
  const active = snapshot.status === "running" || snapshot.status === "waiting";
  const foreground = snapshot.foregroundAction;

  const timers: PlayerDebugTimer[] = [];
  const delays = [
    ...(foreground === null ? [] : [{ action: foreground, suspended: false, at: now }]),
    ...snapshot.interruptions.flatMap(({ suspendedAction, startedAtMs }) =>
      suspendedAction === null
        ? []
        : [{ action: suspendedAction, suspended: true, at: startedAtMs }],
    ),
  ];
  for (const { action, suspended, at } of delays) {
    if (action.kind !== "delay" || debugWaitKind(plan, action) !== "timer") continue;
    timers.push({
      actionId: action.actionId,
      blocking: true,
      display: action.display,
      label: action.label,
      repeat: false,
      state: suspended ? "suspended" : "running",
      remainingMs: Math.max(0, action.deadlineMs - at),
      startedAt: debugLocation(plan, action.owningInstruction),
    });
  }
  for (const action of snapshot.backgroundActions) {
    if (action.kind !== "timer") continue;
    const timer = action.timer;
    timers.push({
      actionId: action.actionId,
      blocking: false,
      display: timer.display,
      label: timer.label,
      repeat: timer.repeat,
      state: timer.deadlineMs === null ? "paused" : "running",
      remainingMs:
        timer.deadlineMs === null ? (timer.remainingMs ?? 0) : Math.max(0, timer.deadlineMs - now),
      startedAt: debugLocation(plan, action.owningInstruction),
    });
  }

  const mediaOwners = new Map<number, number>();
  for (const action of snapshot.backgroundActions)
    if (action.kind === "media") mediaOwners.set(action.media.mediaId, action.owningInstruction);
  const media = snapshot.media.map((projection) =>
    Object.freeze({
      mediaId: projection.mediaId,
      media: projection.media,
      source: projection.source,
      loaded: projection.loaded,
      state: projection.state,
      playheadMs: projection.playheadMs,
      startedAt: debugLocation(plan, mediaOwners.get(projection.mediaId)!),
    }),
  );

  return Object.freeze({
    next: active ? debugLocation(plan, snapshot.nextInstruction) : null,
    waitingAt:
      active && foreground !== null
        ? Object.freeze({
            kind: debugWaitKind(plan, foreground),
            at: debugLocation(plan, foreground.owningInstruction),
            ...(foreground.kind === "lock"
              ? {
                  // The password field of `password: askPassword(...)` is a password opener, not the dialog.
                  lock: Object.freeze({
                    dialog:
                      foreground.phase === "ask" &&
                      (foreground.passwordField === null || foreground.choices.length > 0),
                    password: foreground.password !== null || foreground.passwordField !== null,
                    publicKeys: foreground.publicKeys.length,
                    key: foreground.key !== null,
                    timeLockMs: foreground.timeLockMs,
                    choices: foreground.choices,
                  }),
                }
              : {}),
          })
        : null,
    calls: active ? planCalls(session) : Object.freeze([]),
    timers: Object.freeze(
      active
        ? timers.sort((left, right) => left.actionId - right.actionId).map((t) => Object.freeze(t))
        : [],
    ),
    media: Object.freeze(active ? media : []),
  });
}
