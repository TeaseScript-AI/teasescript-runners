import { sampleDraw } from "../debug/debug-trace.js";
import type { PendingReference } from "../native/operations/prepared-references.js";
import type { PlanSourceLocation } from "../../plan/model.js";
import { copySpan } from "../../plan/source-location.js";
import type { DrawnProperty } from "../../list-methods.js";
import { startValueMessage, type StartValueOwner } from "../../start-value-rules.js";
import { RuntimeFault } from "../errors.js";
import { putBackContents, type KeptContents } from "../native/operations/kept-contents.js";
import { copyNativeValue } from "../native/values/copy.js";
import type { NativeValue, NativeView } from "../native/values/native-value.js";
import { toCanonical } from "../native/values/codec.js";
import { VIEW_TYPES } from "../native/values/type-checks.js";
import { sampleIndex } from "../random/random-draws.js";
import { nextXorShift32 } from "../random/random.js";
import {
  checkCollectionLength,
  collectionTooLarge,
  exceedsHostCollectionSize,
} from "../values/collection-size.js";
import { textTooLong } from "../values/text-length.js";
import { type Missing, STOPS, TELLS_TEST, type TestedRead } from "../values/access-rules.js";
import type { RuntimeSnapshot } from "../snapshot/state.js";
import type { PlaceId, SessionState } from "./library.js";
import type { AppendFacts } from "./stores.js";
import { controlledIndex, type RandomControl } from "../random/random-control.js";
import type { LibraryDraws } from "../expression-rules/draws.js";
import type { SerializableRuntimeValue } from "../../values/value-shapes.js";
import type { EntryTrace } from "../chain/trace-hooks.js";
import { checkAddedToNativeList } from "../native/operations/speakers.js";

// What the entry families share: a draw from the session's generator, running an entry's work at its place, and a join
// in place.

/** What a draw reads of a session: its generator, of the state or the stage it runs on, and the start value it runs in. */
export interface DrawState {
  readonly snapshot: Pick<RuntimeSnapshot, "rng">;
  readonly startValue: StartValueOwner | null;
  readonly randomControl: RandomControl | null;
  /** The running operation's value trace (#3027 step 7), which records each draw. */
  readonly trace: EntryTrace | null;
  span(place: PlaceId): PlanSourceLocation;
  placeInstruction(place: PlaceId): number;
}

/**
 * An index among `count` drawn by `sampleIndex` from one xorshift step; under random control the host may
 * choose another of `candidates`, copied only for the control's support. In a start value it fails (`TSR067`)
 * at `place`'s span, `use` naming the draw (`random()`, a shown list). Its sampler's record (#3027 step 7) previews only
 * what `shown`, which the selecting branch hands over, gives of the settled index.
 */
export function draw(
  state: DrawState,
  count: number,
  use: DrawnProperty | "shownList",
  place: PlaceId,
  candidates: Iterable<NativeView>,
  shown: (index: number) => SerializableRuntimeValue,
): number {
  if (state.startValue !== null)
    throw new RuntimeFault(
      "TSR067",
      startValueMessage(state.startValue, { kind: use }),
      copySpan(state.span(place)),
    );
  const control = state.randomControl;
  const trace = state.trace?.draws() ?? null;
  const kind: "collectionRandom" | "interpolation" =
    use === "shownList" ? "interpolation" : "collectionRandom";
  if (control === null) {
    const rng = state.snapshot.rng;
    const before = rng.state;
    let draws = 0;
    const index = sampleIndex(() => {
      draws += 1;
      return nextXorShift32(rng);
    }, count);
    if (trace === null || draws === 0) return index;
    const facts = {
      operation: kind,
      span: state.span(place),
      choices: count,
      range: null,
      stateBefore: before,
      stateAfter: rng.state,
      draws,
    };
    return sampleDraw(trace, facts, () => ({
      result: index,
      forced: false,
      shown: () => shown(index),
    }));
  }
  return controlledIndex(
    state.snapshot.rng,
    control,
    state.placeInstruction(place),
    state.span(place),
    kind,
    count,
    () => Array.from(candidates, toCanonical),
    trace,
    shown,
  );
}

/** What the shared draws of `expression-rules/draws.ts` read of a session drawing at `place`: its generator and control. */
export function sessionDraws(state: DrawState, place: PlaceId): LibraryDraws {
  return {
    trace: state.trace?.draws() ?? null,
    control: state.randomControl,
    startValue: state.startValue,
    snapshot: state.snapshot,
    drawInstruction: state.randomControl === null ? -1 : state.placeInstruction(place),
    drawId: 0,
  };
}

/**
 * Runs `work` under a stage of the operation's trace (#3027 step 7), as the atomic `say` and speaker declaration
 * stage theirs: what it records publishes when it returns, and goes when it throws, a suspension at a draw too.
 */
export function tracedStage<T>(state: Pick<SessionState, "trace">, work: () => T): T {
  const trace = state.trace;
  if (trace === null) return work();
  const stage = trace.beginStage();
  let result: T;
  try {
    result = work();
  } catch (error) {
    trace.rollbackStage(stage);
    throw error;
  }
  trace.commitStage(stage);
  return result;
}

/**
 * Runs an entry's work at `place`, a place of the running frame's region (`here`), its faults as `faultsAt` gives them.
 */
export function atPlace<T>(
  state: Pick<SessionState, "instructionSpan" | "here">,
  place: PlaceId,
  work: () => T,
): T {
  state.here(place);
  return faultsAt(state, place, work);
}

/**
 * Runs `work` for an entry whose `place` is already checked. A fault without a place gets this one, so the innermost
 * entry's place stands; a text or collection too long for V8 fails at the place's
 * instruction.
 */
export function faultsAt<T>(
  state: Pick<SessionState, "instructionSpan">,
  place: PlaceId,
  work: () => T,
): T {
  try {
    return work();
  } catch (error) {
    if (error instanceof RuntimeFault) throw error.place === null ? error.at(place) : error;
    if (error instanceof RangeError && error.message === "Invalid string length")
      throw textTooLong("this line", state.instructionSpan(place), null).at(place);
    if (exceedsHostCollectionSize(error))
      throw collectionTooLarge("this line", state.instructionSpan(place)).at(place);
    throw error;
  }
}

/**
 * `a += b` once `held` is known: `false` unless `held` is a list, `left` is `held` itself and `right` a
 * list that passes `typeCheck`. Else the joined length (`checkCollectionLength`, "joining with +", at `place`, `a += b`),
 * `detach` (the store's freeze), copies of `right`'s items taken first, then `true`.
 */
export function append(
  state: Pick<SessionState, "span" | "speakers" | "heldNameLists">,
  { typeCheck }: AppendFacts,
  place: PlaceId,
  held: NativeValue | undefined,
  left: NativeValue,
  right: NativeValue,
  detach?: () => void,
): boolean {
  if (
    held === undefined ||
    !Array.isArray(held) ||
    left !== held ||
    !Array.isArray(right) ||
    (typeCheck !== null && !VIEW_TYPES.matchesValueType(right, typeCheck.type))
  )
    return false;
  checkCollectionLength(
    "list",
    held.length + right.length,
    Math.max(held.length, right.length),
    "joining with +",
    state.span(place),
  );
  checkAddedToNativeList(state, held, right, state.span(place), true);
  detach?.();
  // Copies are taken first, so a list can add itself.
  const added = right.map(copyNativeValue);
  for (const item of added) held.push(item);
  return true;
}

/**
 * Runs `work`, an entry's stage with caller code in it, with `state.kept` keeping the contents of each value `method`
 * changes in place: if `work` throws, each gets them back before the throw goes on.
 */
export function keepingContents<T>(state: Pick<SessionState, "kept">, work: () => T): T {
  const kept: KeptContents = new Map();
  state.kept = kept;
  try {
    return work();
  } catch (error) {
    putBackContents(kept);
    throw error;
  } finally {
    state.kept = null;
  }
}

/**
 * What a read at `place` does where nothing is there: it fails, but on a tested path it tells its test, and a play in
 * Debug keeps the name it asked for (`SessionState.missing`). `walked` is the reference that a walk at `place` goes
 * along, `pending` how many steps of `place`'s path come after the walk.
 */
export function missingIn(
  state: Pick<SessionState, "missing">,
  { tested }: TestedRead,
  place: PlaceId,
  walked?: PendingReference,
  pending = 0,
): Missing<undefined> {
  if (tested !== true) return STOPS;
  const { missing } = state;
  return missing === null ? TELLS_TEST : tellsDebugToo(missing, place, walked, pending);
}

/** Apart from `missingIn`, so that a play without Debug makes nothing for this function's sake. */
function tellsDebugToo(
  missing: NonNullable<SessionState["missing"]>,
  place: PlaceId,
  walked: PendingReference | undefined,
  pending: number,
): Missing<undefined> {
  return (_fault, name, there, steps) => {
    if (name === undefined) return undefined;
    if (walked === undefined || steps === undefined) missing(place, name, there);
    else {
      const depth = walked.detached ? null : walked.path.length - steps;
      missing(place, name, there, { after: steps + pending, depth });
    }
    return undefined;
  };
}

/** Whether two plan spans are the same: a place's and the plan's span of what it names. */
export function sameSpan(left: PlanSourceLocation, right: PlanSourceLocation): boolean {
  return (
    left.so === right.so &&
    left.eo === right.eo &&
    left.sl === right.sl &&
    left.sc === right.sc &&
    left.el === right.el &&
    left.ec === right.ec
  );
}
