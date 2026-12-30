import assert from "node:assert/strict";

import { generateJavaScript } from "../../../src/compiler/javascript/generate.js";
import type { GeneratedBuild } from "../../../src/runtime/chain/build.js";
import {
  createFreshGeneratedSession,
  type GeneratedEvent,
  type GeneratedRuntimeSession,
} from "../../../src/runtime/chain/session.js";
import type { GeneratedLibrary } from "../../../src/runtime/entries/library.js";
import type { FreshRuntimeOptions } from "../../../src/runtime/snapshot/state.js";
import { compileValidPlan } from "../../helpers/compile-valid-plan.js";
import {
  loadPlay,
  type OperationTrace,
  type PlayOperation,
  type PlayStep,
  type PlayTrace,
  playTrace,
} from "../../helpers/expected-play/trace.js";
import type { PlainData } from "../../helpers/generated-play/record.js";

// Plays of timers on generated code for the timer tests: each play runs plain and restored from its save at every stop
// (and forked there, when asked), the plays required equal, and its answers and observations are made from the play
// so far.

/** No reading times. */
export const FRESH = {
  seed: 0x1234_5678,
  baseDelayMs: 0,
  delayPerWordMs: 0,
  delayPerCharacterMs: 0,
};
export const RUN = { kind: "run" } as const;
export const at = (nowMs: number): PlayOperation => ({ kind: "observeTime", nowMs, reports: [] });

/** A session that runs, then at each of `times` observes it and runs again. */
export function timeline(...times: number[]): PlayStep[] {
  return [RUN, ...times.flatMap((nowMs) => [at(nowMs), RUN])];
}

type Build = GeneratedBuild<GeneratedLibrary>;

/** Each interpolated opaque timer property warns for showing its value, then for reading the property. */
export function shownTimerProperties(count: number): string[] {
  return Array.from({ length: count }, () => ["TSV042", "TSV043"]).flat();
}

export async function generated(
  source: string,
  compileWarnings: readonly string[] = [],
  globals?: FreshRuntimeOptions["globals"],
): Promise<Build> {
  const plan = compileValidPlan(source, { globals: Object.keys(globals ?? {}) }, compileWarnings);
  return loadPlay(plan, generateJavaScript(plan));
}

/** A fresh session of `source`'s generated build, not yet run, with `fresh`'s options (normal reading times by default). */
export async function opened(source: string, fresh: FreshRuntimeOptions = {}) {
  const build = await generated(source);
  return { build, session: createFreshGeneratedSession(build, fresh) };
}

/**
 * A session run to its first stop, on which a host then operates, the session running on to its next stop after each
 * operation, and the events collected.
 */
export class Story {
  readonly events: GeneratedEvent[] = [];

  constructor(
    readonly session: GeneratedRuntimeSession,
    readonly build: Build,
  ) {
    this.events.push(...session.run().events);
  }

  #ran(result: { readonly events: readonly GeneratedEvent[] }): void {
    this.events.push(...result.events, ...this.session.run().events);
  }

  /** Observes `nowMs`, which the session must take, with the playback progress of each `[mediaId, progressMs]`. */
  at(nowMs: number, ...progress: readonly (readonly [number, number])[]): this {
    const reports = progress.map(([mediaId, progressMs]) => {
      const media = this.session
        .view()
        .backgroundActions.find(
          (action) => action.kind === "media" && action.media.mediaId === mediaId,
        );
      return { mediaId, segment: media?.kind === "media" ? media.media.segment : 0, progressMs };
    });
    const observed = this.session.observeTime(nowMs, reports);
    assert.equal(observed.outcome.kind, "observed", String(nowMs));
    this.#ran(observed);
    return this;
  }

  /** Skips the reading time that runs. */
  skip(): this {
    const gate = this.session.view().foregroundAction;
    assert.equal(gate?.kind, "chatPacingGate", "a reading time runs");
    const skipped = this.session.completeAction({
      actionId: gate!.actionId,
      actionKind: "chatPacingGate",
      payload: { kind: "skip" },
    });
    assert.equal(skipped.outcome.kind, "completed");
    this.#ran(skipped);
    return this;
  }

  load(mediaId: number, durationMs: number): this {
    const loaded = this.session.reportMediaLoad(mediaId, { kind: "loaded", durationMs });
    assert.equal(loaded.outcome.kind, "accepted");
    this.#ran(loaded);
    return this;
  }

  /** Presses the permanent button `buttonId`: the outcome's kind. */
  press(buttonId: number): string {
    const pressed = this.session.pressPermanentButton(buttonId);
    this.#ran(pressed);
    return pressed.outcome.kind;
  }

  said(): string[] {
    return this.events.flatMap((event) => (event.kind === "say" ? [event.text] : []));
  }

  /** The kinds of the actions requested so far, in order. */
  requested(): string[] {
    return this.events.flatMap((event) =>
      event.kind === "actionRequested" ? [event.action.kind] : [],
    );
  }

  reading(): boolean {
    return this.session.view().foregroundAction?.kind === "chatPacingGate";
  }

  /** The value of the script's root binding `name`. */
  binding(name: string) {
    return this.session.inspectState().chain[0]?.bindings.find((binding) => binding.name === name)
      ?.value;
  }
}

/** `source` played as a `Story` from a fresh session with `fresh`'s options (normal reading times by default). */
export async function story(source: string, fresh: FreshRuntimeOptions = {}): Promise<Story> {
  const { build, session } = await opened(source, fresh);
  return new Story(session, build);
}

/**
 * The play of `source`, required equal when restored from its save at every stop (and forked there, with `fork`), each
 * observation required `observed`.
 */
export async function timed(
  source: string,
  operations: readonly PlayStep[],
  options: {
    readonly fresh?: FreshRuntimeOptions;
    readonly fork?: boolean;
    readonly compileWarnings?: readonly string[];
  } = {},
): Promise<PlayTrace> {
  const input = {
    build: await generated(source, options.compileWarnings, options.fresh?.globals),
    fresh: options.fresh ?? FRESH,
    operations,
  };
  const plain = playTrace(input);
  const restored = playTrace({ ...input, continued: { restoreAtStops: true } });
  assert.deepEqual(restored.operations, plain.operations, "the restored play is the plain one");
  if (options.fork === true) {
    const forked = playTrace({ ...input, continued: { forkAtStops: true } });
    assert.deepEqual(forked.operations, plain.operations, "the forked play is the plain one");
  }
  plain.operations.forEach((step, index) => {
    if (step.operation.kind === "observeTime") assert.equal(outcomeAt(plain, index), "observed");
  });
  return plain;
}

/** A projected action as a trace holds it: `deadlineMs` a delay's or gate's, `timer` a timer action's. */
type Timer = {
  timerId: number;
  state: string;
  deadlineMs: number;
  roundDurationMs: number;
  label: string | null;
};
export type Action = {
  kind: string;
  actionId: number;
  createdAtMs: number;
  deadlineMs: number;
  display: string;
  label: string | null;
  speakerId: number | null;
  timer: Timer;
};
type Settlement = {
  actionId: number;
  actionKind: string;
  settlementKind: string;
  completedAtMs: number;
};
export type Event = {
  kind: string;
  sequence: number;
  text: string;
  code: string;
  action: Action;
  settlement: Settlement;
  speaker: { identifier: string } | null;
};
type State = {
  status: string;
  foregroundAction: Action | null;
  backgroundActions: Action[];
  settledTimers: { timerId: number; state: string; [key: string]: PlainData }[];
  pendingTimerHandlers: PlainData[];
  speakers: { id: number; identifier: string }[];
  defaultSpeaker: number | null;
  currentSessionTimeMs: number;
  observedSessionTimeMs: number;
  lastSettlement: Settlement | null;
  failure: { code: string } | null;
  rng: PlainData;
};

export function stateOf(state: PlainData): State {
  // EVIDENCE: invariant: a trace's state is `projectRecord`'s projection of a snapshot, in today's snapshot shape.
  return state as State;
}

export function stateAt(
  trace: { readonly operations: readonly OperationTrace[] },
  index = -1,
): State {
  return stateOf(trace.operations.at(index)!.state);
}

export function outcomeAt(trace: PlayTrace, index: number): string {
  // EVIDENCE: invariant: a trace's outcome is the operation's projected outcome record.
  return (trace.operations.at(index)!.outcome as { kind: string }).kind;
}

export function eventsOf(step: OperationTrace): Event[] {
  // EVIDENCE: invariant: a trace's events are `projectRecord`'s projected event records.
  return step.events as Event[];
}

/** The events of `trace`'s operations up to `through`, in order. */
export function events(trace: PlayTrace, through = -1): Event[] {
  const last = through < 0 ? trace.operations.length + through : through;
  return trace.operations.slice(0, last + 1).flatMap(eventsOf);
}

export function said(trace: PlayTrace, through = -1): string[] {
  return events(trace, through).flatMap((event) => (event.kind === "say" ? [event.text] : []));
}

export function warnings(trace: PlayTrace): string[] {
  return events(trace).flatMap((event) => (event.kind === "developerWarning" ? [event.code] : []));
}

export function timers(state: State): Action[] {
  return state.backgroundActions.filter((action) => action.kind === "timer");
}

/** Each event's sequence number above the one before, so no event after a restore reuses an earlier one's. */
export function assertSequencesRise(trace: PlayTrace): void {
  const sequences = events(trace).map((event) => event.sequence);
  assert.ok(
    sequences.every((sequence, index) => index === 0 || sequence > sequences[index - 1]!),
    String(sequences),
  );
}

/** The action an expiry block holds interrupted after `step`, or `null`. */
function heldAt(step: OperationTrace): Action | null {
  // EVIDENCE: invariant: a trace's interrupt is the projected `{ action, atMs }` of the held action.
  return (step.interrupt as { action: Action | null }).action;
}

/** The answer `text` to the text or number ask the play last left pending or held interrupted. */
export function answer(text: string, interactionKind: "text" | "number" = "text"): PlayStep {
  return (before) => {
    const asks = before.flatMap((step) =>
      [stateOf(step.state).foregroundAction, heldAt(step)].filter(
        (action): action is Action => action?.kind === "interaction",
      ),
    );
    return {
      kind: "completeAction",
      request: {
        actionId: asks.at(-1)!.actionId,
        actionKind: "interaction",
        interactionKind,
        payload: { kind: "submittedText", submittedText: text },
      },
    };
  };
}

/** An observation of the next deadline the play's state holds, or of its time when it holds none. */
const nextDue: PlayStep = (before) => {
  const state = stateAt({ operations: before });
  const deadlines = [
    ...(state.foregroundAction !== null && "deadlineMs" in state.foregroundAction
      ? [state.foregroundAction.deadlineMs]
      : []),
    ...timers(state).flatMap((action) =>
      action.timer.state === "running" ? [action.timer.deadlineMs] : [],
    ),
  ];
  return at(deadlines.length === 0 ? state.observedSessionTimeMs : Math.min(...deadlines));
};

/** A session that runs, then observes each next deadline and runs again, `rounds` times. */
export function serviced(rounds: number): PlayStep[] {
  return [RUN, ...Array.from({ length: rounds }, () => [nextDue, RUN]).flat()];
}
