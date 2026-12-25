import type { DelayDisplay, DurationUnitPlan, PlanSourceLocation } from "../../plan/model.js";
import type { Variable } from "../../plan/names.js";
import { copySpan } from "../../plan/source-location.js";
import { cloneTimerCore, timerProperty } from "../background/timers.js";
import { creatorOf, type Creators, type SharedCapture } from "../chain/creators.js";
import type { ChainFrame, GeneratedState, RecordSlot, RegionSlotFacts } from "../chain/chain.js";
import { scopeRecordBreak } from "../chain/records.js";
import { type GeneratedBuild, regionFacts } from "../chain/build.js";
import { isScopeRecord, type ScopeRecord } from "../snapshot/save-records.js";
import {
  assignTimerProperty,
  callTimer,
  readHandleProperty,
  timerOf,
  type TimerSession,
} from "../expression-rules/handles.js";
import { randomIntegerInRange, type RangeDraw } from "../expression-rules/draws.js";
import type { RoundRecorder } from "../operations/timer-lifecycle.js";
import { timerRequest } from "../statement-rules/timers.js";
import { fromCanonical, toCanonical } from "../native/values/codec.js";
import type { NativeValue } from "../native/values/native-value.js";
import type { EntryState } from "../operations/catch-up-state.js";
import type {
  SerializableRuntimeValue,
  SerializableTimerHandle,
} from "../../values/value-shapes.js";
import type { ChainCalls } from "./await.js";
import { warn } from "./calls.js";
import type { PlaceId, SessionState } from "./library.js";
import { atPlace, sessionDraws } from "./support.js";

// Asynchronous timers in generated code, by the rules of `../statement-rules/timers.ts`, `../expression-rules/handles.ts` and
// `../operations/timer-lifecycle.ts`. The timer handle's functions below serve the
// `property`, `method` and `storeProperty` entries: they need nothing of their entry's `K` beyond what it holds, and
// their faults and warnings alike use the `span` it passes, its `P`'s.

/**
 * The entry that starts an asynchronous timer, which belongs to the activation of the frame that runs, shared by a
 * function callee with its caller. A handle the caller keeps nowhere asks nothing of it (no release, no count): a
 * settled timer goes when, at an operation's end, no handle and no queued or running block of it reaches it. Due rounds
 * settle by a timer's catch-up, and a round of one with a block queues that block (`../chain/README.md`).
 */
export interface TimerEntries {
  /**
   * long-comment -- The request's spans and codes, the handle's shape and the entry's defects are its own.
   * `timer async`, by `timerRequest`; the caller evaluates `duration`, then `display` and `label` (`null` for none), in
   * that order as Wait's `timer` evaluates them, the display and label checked, and gives `captures`, one record per
   * name of the instruction's `captures` in that order, `[]` for none (`sharedCaptures`), which its blocks run with
   * (`fr.captures`). At `K.duration`'s span its `TSR050` and
   * the duration's and deadline's failures; at `P`'s instruction's span its `TSR051` and its events (`actionRequested`,
   * and a zero one-shot round's completion); its `TSR101` without a span. It gives a frozen `{ kind: "timerHandle",
   * timerId }`. Defects first: an absent or foreign `P` (`atPlace`), then no running frame or place of the build, a `P`
   * not `K.block`'s `startTimer`, a `captures` `sharedCaptures` refuses, no place `K.duration`.
   */
  startTimer(
    constant: StartTimerConstant,
    place: PlaceId,
    duration: NativeValue,
    display: DelayDisplay,
    label: string | null,
    captures: readonly ScopeRecord[],
  ): NativeValue;
}

/**
 * A `startTimer`'s constant: the unit after its duration or `null`, the place of its duration's span, its plan's flags
 * and its block, the plan's `handlerFunctionId`.
 */
export interface StartTimerConstant {
  readonly unit: DurationUnitPlan | null;
  readonly duration: PlaceId;
  readonly repeat: boolean;
  readonly persist: boolean;
  readonly block: number | null;
}

/**
 * The timer entries of the session `state` is: `build` gives its table's places, `calls` its chain, whose top frame
 * runs, and `creators` who started each of its timers.
 */
export function timerEntries(
  state: SessionState<GeneratedState>,
  build: Pick<
    GeneratedBuild<unknown>,
    "places" | "plan" | "captured" | "roots" | "functions" | "blocks"
  >,
  calls: ChainCalls,
  creators: Creators,
): TimerEntries {
  return {
    startTimer: (constant, place, duration, display, label, captures) =>
      atPlace(state, place, () => {
        const frame = calls.chain.at(-1);
        const at = build.places[place];
        if (frame === undefined || at === undefined)
          throw new Error(`A timer started at place ${place} with no frame or place of the build.`);
        const instruction = build.plan.instructions[at.instruction];
        if (instruction?.kind !== "startTimer" || instruction.handlerFunctionId !== constant.block)
          throw new Error(`The place ${place} is no startTimer of the block ${constant.block}.`);
        const shared = sharedCaptures(
          build,
          frame,
          constant.block === null ? [] : (build.captured.get(constant.block) ?? []),
          captures,
          place,
          "timer",
        );
        const snapshot = state.snapshot;
        const action = timerRequest(
          snapshot,
          state.timers,
          {
            creator: () => ({}),
            copy: cloneTimerCore,
            created: ({ timer }) =>
              creators.timers.set(
                timer.timerId,
                creatorOf(frame, regionFacts(build, frame), shared),
              ),
          },
          durationDraws(state, place),
          {
            duration: toCanonical(duration),
            unit: constant.unit,
            display,
            label,
            repeat: constant.repeat,
            persist: constant.persist,
            handlerFunctionId: constant.block,
          },
          at.instruction,
          copySpan(state.span(constant.duration)),
          copySpan(state.instructionSpan(place)),
          state.events,
          null,
          state.randomControl,
        );
        return fromCanonical({ kind: "timerHandle", timerId: action.timer.timerId });
      }),
  };
}

/**
 * The records `captures` gives for `variables`, the ones the block of the `source` at `place` shares, checked against
 * `frame`, the creating one; each a defect otherwise: one per variable, binding it, scopes and records one to one
 * (`scopeRecordBreak`), and the frame's own where it can tell: its region record, or a block's capture. A scope
 * block's or round's it cannot tell: the frame's slot holds it only from its next save.
 */
export function sharedCaptures(
  build: Pick<GeneratedBuild<unknown>, "captured" | "roots" | "functions" | "blocks">,
  frame: ChainFrame,
  variables: readonly Variable[],
  captures: readonly ScopeRecord[],
  place: PlaceId,
  source: "timer" | "button" | "media",
): readonly SharedCapture[] {
  if (!Array.isArray(captures) || captures.length !== variables.length)
    throw new Error(
      `The ${source} at place ${place} gives no list of ${variables.length} records, one per variable its block shares.`,
    );
  if (variables.length === 0) return [];
  const shared = variables.map((variable, index): SharedCapture => {
    const record: unknown = captures[index];
    if (!isScopeRecord(record) || !record.bindings.has(variable.name))
      throw new Error(
        `The ${source} at place ${place} gives at ${index} no record binding '${variable.name}'.`,
      );
    return { variable, record };
  });
  const broken = scopeRecordBreak(shared);
  if (broken !== null)
    throw new Error(
      `The ${source} at place ${place} gives at ${broken} for '${variables[broken]!.name}' another record than for its scope's other variables, or one another scope's has.`,
    );
  const owners = recordOwners(regionFacts(build, frame));
  const inherited =
    frame.kind === "block" ? captureIndexes(build.captured.get(frame.functionId) ?? []) : null;
  for (const [index, { variable, record }] of shared.entries()) {
    const own = owners.get(variable.id);
    const capture = inherited?.get(variable.id);
    const expected =
      own !== undefined
        ? own[1].scope.kind === "region"
          ? frame.slots[own[0]]
          : record
        : frame.kind === "block" && capture !== undefined
          ? frame.captures[capture]
          : undefined;
    if (expected !== record)
      throw new Error(
        `The ${source} at place ${place} gives at ${index} a record of '${variable.name}' its frame does not hold.`,
      );
  }
  return shared;
}

/** By variable ID, the record slot of a region's that holds it, made once per region. */
const OWNERS = new WeakMap<RegionSlotFacts, ReadonlyMap<number, [number, RecordSlot]>>();
function recordOwners(slots: RegionSlotFacts): ReadonlyMap<number, [number, RecordSlot]> {
  let owners = OWNERS.get(slots);
  if (owners === undefined) {
    const made = new Map<number, [number, RecordSlot]>();
    for (const [index, slot] of slots.records)
      for (const field of slot.fields) made.set(field.id, [index, slot]);
    OWNERS.set(slots, (owners = made));
  }
  return owners;
}

/** By variable ID, its index among a block's captures, made once per block. */
const CAPTURES = new WeakMap<readonly Variable[], ReadonlyMap<number, number>>();
function captureIndexes(variables: readonly Variable[]): ReadonlyMap<number, number> {
  let indexes = CAPTURES.get(variables);
  if (indexes === undefined) {
    indexes = new Map(variables.map((variable, index) => [variable.id, index]));
    CAPTURES.set(variables, indexes);
  }
  return indexes;
}

/** A range's draw at `place`, as the library's random functions draw (`calls.ts`). */
function durationDraws(state: SessionState<GeneratedState>, place: PlaceId): RangeDraw {
  const draws = sessionDraws(state, place);
  return {
    randomIntegerInRange: (range, at, subject, operation) =>
      randomIntegerInRange(draws, range, at, subject, operation),
  };
}

/** Whether a native value is a timer handle's frozen record. */
export function isTimerHandleValue(value: NativeValue): value is SerializableTimerHandle {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    value.kind === "timerHandle"
  );
}

/**
 * A read of `handle`'s property `name`: no record `TSR053` (`timerOf`), then a name it lacks `TSR017`
 * (`readHandleProperty`); else the property at the current scene time (`timerProperty`), a primitive as it is, a
 * duration a frozen copy.
 */
export function readTimer<S extends EntryState<S>>(
  state: SessionState<S>,
  handle: SerializableTimerHandle,
  name: string,
  span: PlanSourceLocation,
): NativeValue {
  const snapshot = state.snapshot;
  const timer = timerOf(snapshot, handle, span);
  return fromCanonical(
    timerProperty(timer, readHandleProperty("timer", name, span), snapshot.currentSessionTimeMs),
  );
}

/**
 * A call of `handle`'s method `name`, its arguments canonical (`callTimer`): `pause()`, `resume()` or `stop()`
 * (`handleMethodName`), then the record (`timerOf`, `TSR053`), then the outcome by state, as `callTimer` gives it. It
 * gives `null`.
 */
export function callTimerMethod<S extends EntryState<S>>(
  state: SessionState<S>,
  handle: SerializableTimerHandle,
  name: string,
  positional: readonly SerializableRuntimeValue[],
  named: Readonly<Record<string, SerializableRuntimeValue>>,
  span: PlanSourceLocation,
  pause: RoundRecorder<"method.pauseDueTimer">,
): null {
  return callTimer(session(state), handle, name, positional, named, span, pause);
}

/**
 * A store of `value` into `handle`'s property `name` (`assignTimerProperty`): the record (`timerOf`, `TSR053`), the
 * property and value as an assignment's (`checkedHandleProperty`, `TSV041`), the duration's checks, then the setter's
 * outcome by state, as `assignTimerProperty` gives them.
 */
export function storeTimer<S extends EntryState<S>>(
  state: SessionState<S>,
  handle: SerializableTimerHandle,
  name: string,
  value: NativeValue,
  span: PlanSourceLocation,
  label: () => string | null,
  expiry: RoundRecorder<"storeProperty.timerExpiry">,
): void {
  assignTimerProperty(session(state), handle, name, toCanonical(value), span, label, expiry);
}

/** The session's state, events, timer hooks and warnings, as the timer handle rules take them. */
function session<S extends EntryState<S>>(state: SessionState<S>): TimerSession<S> {
  return {
    state: state.snapshot,
    events: state.events,
    hooks: state.timers,
    warn: (warning, span) => warn(state, warning.code, warning.message, span),
  };
}
