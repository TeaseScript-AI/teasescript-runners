import assert from "node:assert/strict";

import type { compileSource } from "../../../src/compiler.js";
import { generateJavaScript } from "../../../src/compiler/javascript/generate.js";
import { validateInstructionPlan } from "../../../src/plan/validation.js";
import {
  createFreshGeneratedSession,
  type GeneratedEvent,
  type GeneratedRuntimeSession,
} from "../../../src/runtime/chain/session.js";
import type { FreshRuntimeOptions } from "../../../src/runtime/snapshot/state.js";
import { compileValidPlan } from "../../helpers/compile-valid-plan.js";
import {
  loadPlay,
  type OperationTrace,
  type PlayStep,
  type PlayTrace,
  playTrace,
} from "../../helpers/expected-play/trace.js";
import type { PlainData } from "../../helpers/generated-play/record.js";
import type { PlayOptions } from "../../helpers/runtime/emitted-play.js";
import { eventsOf } from "../entries/hand-written.js";

// Plays of interactions on generated code for the interaction tests: each play runs plain and restored from its save at
// every stop, the two required equal, and its answers are made from the play so far.

/** No reading times. */
export const FRESH = {
  seed: 0x1234_5678,
  baseDelayMs: 0,
  delayPerWordMs: 0,
  delayPerCharacterMs: 0,
};
export const RUN = { kind: "run" } as const;

/** A pending interaction, as a projected state holds it. */
export type Pending = {
  kind: string;
  actionId: number;
  interactionKind: string;
  speakerId: number | null;
  ui: PlainData;
};

export type State = {
  status: string;
  foregroundAction: Pending | null;
  defaultSpeaker: number | null;
  contextualSpeaker: number | null;
  speakers: { id: number; identifier: string }[];
  rng: PlainData;
  nextActionId: number;
  nextEventSequence: number;
  lastSettlement: PlainData;
  failure: { code: string; message: string } | null;
};

export function stateOf(state: PlainData): State {
  // EVIDENCE: invariant: a trace's state is `projectRecord`'s projection of a snapshot, in today's snapshot shape.
  return state as State;
}

/** The projected state after `trace`'s operation `index` (from the end when negative). */
export function stateAt(
  trace: { readonly operations: readonly OperationTrace[] },
  index = -1,
): State {
  return stateOf(trace.operations.at(index)!.state);
}

/** The answer `payload` to the interaction the operation before it left pending. */
export function answer(
  interactionKind: string,
  payload: Readonly<Record<string, unknown>>,
): PlayStep {
  return (before) => ({
    kind: "completeAction",
    request: {
      actionId: stateAt({ operations: before }).foregroundAction!.actionId,
      actionKind: "interaction",
      interactionKind,
      payload,
    },
  });
}

export const submitted = (submittedText: string) => ({ kind: "submittedText", submittedText });
export const selected = (optionIndex: number) => ({ kind: "selectedOption", optionIndex });

/** The play of `source`, required equal when restored from its save at every stop. */
export async function played(
  source: string,
  operations: readonly PlayStep[] = [RUN],
  options: {
    readonly fresh?: FreshRuntimeOptions;
    readonly compile?: Parameters<typeof compileSource>[1];
    /** The warnings the compile gives, by code in compiler order (see `compileValidPlan`). */
    readonly warnings?: readonly string[];
    /** Makes each play's host functions: once for the plain play, once for the restored one. */
    readonly host?: () => PlayOptions["builtins"];
  } = {},
): Promise<PlayTrace> {
  const plan = compileValidPlan(source, options.compile ?? {}, options.warnings ?? []);
  assert.equal(validateInstructionPlan(plan).valid, true);
  const input = {
    build: await loadPlay(plan, generateJavaScript(plan)),
    fresh: { ...FRESH, ...options.fresh },
    operations,
    ...(options.host === undefined ? {} : { host: options.host }),
  };
  const plain = playTrace(input);
  const restored = playTrace({ ...input, continued: { restoreAtStops: true } });
  assert.deepEqual(restored.operations, plain.operations, "the restored play is the plain one");
  return plain;
}

/** The UI of the interaction pending after `trace`'s operation `index`. */
export function uiAt(trace: PlayTrace, index = -1): PlainData {
  return stateAt(trace, index).foregroundAction?.ui ?? null;
}

export function said(trace: PlayTrace): unknown[] {
  return eventsOf(trace).flatMap((event) => (event.kind === "say" ? [event.text] : []));
}

export function variable(trace: PlayTrace, name: string): PlainData | undefined {
  // EVIDENCE: invariant: a plain play's variables are main's root bindings as plain `{ name, value }` records.
  const bindings = trace.variables as { name: string; value: PlainData }[];
  return bindings.find((binding) => binding.name === name)?.value;
}

/** The kind of the outcome of `trace`'s operation `index`. */
export function outcomeAt(trace: PlayTrace, index: number): string {
  // EVIDENCE: invariant: a trace's outcome is the operation's projected outcome record.
  const outcome = trace.operations[index]!.outcome as { kind: string };
  return outcome.kind;
}

/** The projected events of `trace`'s operation `index`. */
export function eventsAt(trace: PlayTrace, index: number) {
  // EVIDENCE: invariant: a trace's events are `projectRecord`'s projected event records.
  const events = trace.operations[index]!.events as {
    kind: string;
    text: string;
    sequence: number;
    requestingSpeakerId: number | null;
  }[];
  return events;
}

/** Asserts that `trace`'s operation `index` was refused as `kind`, with no event and the state before it unchanged. */
export function unchanged(trace: PlayTrace, index: number, kind: string, label = ""): void {
  assert.equal(outcomeAt(trace, index), kind, label);
  assert.deepEqual(eventsAt(trace, index), [], label);
  assert.deepEqual(stateAt(trace, index), stateAt(trace, index - 1), label);
}

/**
 * `source`'s generated build, compiled knowing the host's `globals`, and a fresh session of it with no reading times,
 * run to its first stop.
 */
export async function started(
  source: string,
  fresh: FreshRuntimeOptions = {},
  globals: readonly string[] = [],
  warnings: readonly string[] = [],
) {
  const plan = compileValidPlan(source, { globals }, warnings);
  const build = await loadPlay(plan, generateJavaScript(plan));
  const session = createFreshGeneratedSession(build, { ...FRESH, ...fresh });
  session.run();
  return { plan, build, session };
}

/** Answers the interaction `session` waits on with `payload`, which it must complete, and gives the events. */
export function complete(
  session: GeneratedRuntimeSession,
  interactionKind: string,
  payload: Readonly<Record<string, unknown>>,
): readonly GeneratedEvent[] {
  const action = session.view().foregroundAction;
  assert.ok(action?.kind === "interaction");
  const { outcome, events } = session.completeAction({
    actionId: action.actionId,
    actionKind: "interaction",
    interactionKind,
    payload,
  });
  assert.equal(outcome.kind, "completed");
  return events;
}

/** `operate` on a fork of `session`, which stays as it was: the operation's outcome and events, and the fork. */
export function onFork<Outcome>(
  session: GeneratedRuntimeSession,
  operate: (fork: GeneratedRuntimeSession) => {
    readonly outcome: Outcome;
    readonly events: readonly GeneratedEvent[];
  },
) {
  const fork = session.fork();
  const { outcome, events } = operate(fork);
  return { outcome, events, session: fork };
}
