import {
  argumentShapeProblem,
  NO_ARGUMENTS,
  unknownNamedArgumentMessage,
} from "../../argument-rules.js";
import {
  DICT_METHODS,
  dictArgumentsProblem,
  isDictMethod,
  missingDictMethodMessage,
} from "../../dict-operations.js";
import { receiverChangingMethodNames } from "../../list-methods.js";
import type { AddCheckPlan, TypeCheckPlan } from "../../plan/model.js";
import type { TemporalContext } from "../../temporal.js";
import { isTextMethod } from "../../text-operations.js";
import { fault } from "../errors.js";
import {
  validateCallReceiver,
  validateCollectionReceiver,
} from "../expression-rules/assignment.js";
import { checkCollectionMethod, rangeList } from "../expression-rules/collections.js";
import { handleMethodName } from "../expression-rules/handles.js";
import {
  changeList,
  changeSet,
  clearDict,
  removeDictEntry,
  type ChangeFacts,
} from "../native/operations/collection-changes.js";
import { keepContents } from "../native/operations/kept-contents.js";
import {
  referenceLabel,
  resolvePendingReference,
  type PendingReference,
} from "../native/operations/prepared-references.js";
import { fromCanonical, toCanonical } from "../native/values/codec.js";
import { NativeSet } from "../native/values/native-set.js";
import {
  NativeDict,
  NativeObject,
  isNativeComposite,
  type NativeValue,
} from "../native/values/native-value.js";
import type { EntryState } from "../operations/catch-up-state.js";
import { currentTemporalContext } from "../snapshot/state.js";
import { missingKeyValue, notWholeIndexValue, STOPS } from "../values/access-rules.js";
import { readNativeCollection } from "../values/collection-operations.js";
import { dictKeyValue } from "../values/literal-rules.js";
import { missingMemberMessage, callStringMethod } from "../values/string-operations.js";
import { temporalMethod } from "../values/temporal-operations.js";
import {
  isCameraView,
  isMediaHandle,
  isMessageHandle,
  isPermanentButton,
  isRange,
  isTemporal,
  isTimerHandle,
} from "../../values/value-predicates.js";
import { joinedText } from "../values/value-text.js";
import {
  canonicalArguments,
  nativeArguments,
  Owed,
  warn,
  type CallConstant,
  type DefaultPair,
} from "./calls.js";
import type { PlaceId, SessionState } from "./library.js";
import { callMedia } from "./media.js";
import { callMessage } from "./messages.js";
import { callTimerMethod } from "./timers.js";
import { RoundRecorder } from "../operations/timer-lifecycle.js";
import { callButtonMethod } from "./buttons.js";
import type { StepReceiver } from "./stores.js";
import type { ConstantWrite } from "../../constant-rules.js";
import { refuseConstantWrite } from "../native/operations/constant-writes.js";
import { atPlace, sessionDraws } from "./support.js";
import { type OperandFacts, propertyReads } from "./values.js";
import { checkAddedToNativeList } from "../native/operations/speakers.js";

/** A method's call as generated code passes it: the call's facts, and its first positional argument's. */
export interface MethodConstant extends Pick<
  CallConstant,
  "name" | "names" | "labels" | "defaulted"
> {
  /**
   * The first positional argument's facts whatever the method, as an index read gives its index's: its place, where a
   * dict key that is no text (`TSR062`) and, with `indexCheck`, a list `get`'s index that is no whole number (`TSR024`)
   * fail; `label` as a list index names it; `name` as a dict key names it. `null` without one.
   */
  readonly index: OperandFacts | null;
  /** Whether a list's `get` checks its index first (`CallExpressionPlan.indexCheck`). */
  readonly indexCheck: boolean;
  /** `CallExpressionPlan.constantWrite`, where the plan has one: checked first, on the receiver and its path. */
  readonly constantWrite?: ConstantWrite;
  /**
   * How a failure names the receiver, as a store's step names its object: `{ label }`, the callee's object's `planLabel`,
   * or `"reference"` for a prepared receiver, which `method` is then given as a handle too, named as it stands.
   */
  readonly receiver: StepReceiver;
  /**
   * `add`'s and `addAll`'s element check (`CallExpressionPlan.typeCheck`, absent where the plan has none), whose
   * `TSR058` falls at `index.place`, its message's label from the check itself.
   */
  readonly typeCheck?: TypeCheckPlan | AddCheckPlan;
}

/** `validateReceiver`'s constant: the method the call names. */
export interface ReceiverConstant {
  readonly method: string;
}

/** The entries of method calls. */
export interface MethodEntries {
  /**
   * long-comment -- A method call's dispatch by receiver kind, its checks in their order and its result are its own.
   * `receiver.K.name(args)`, the arguments as passed (`nativeArguments`; `K.names` not one per argument, or a name
   * twice, is a defect), `default:` left out. The caller passes `receiver` itself, never a copy, read before the call's
   * first argument, or after the arguments where one may change it (V30 §5: the path is used after them), so a change an
   * argument makes to it in place is seen; a receiver the plan prepared (checked first, `validateReceiver`) it reads by
   * `referenceValue` at the call's instruction, after the arguments still to evaluate where one is more than a value
   * already evaluated, and what a change reaches is what that path's reads gave, a stored value itself or a copy
   * (`prepareValue`, `prepareProperty`, `prepareIndex`). The caller selects as a store selects its target a changing
   * method's receiver that is no variable alone, and a path an argument may change or whose key after a step may (the
   * steps before that key walked again, `prepareAgain`): the callee's object is a path, prepared by the Stores'
   * entries, a root and one entry per step, in source order; when its value is read is the sentence above's. A
   * variable alone needs no preparation and is passed as it is. `handle`, given exactly where `K.receiver` is
   * `"reference"` or, with `K.constantWrite`, the receiver a path (else a defect), names the receiver in a failure and
   * says whether its path reached a speaker (`refuseConstantWrite`, `TSV004`), nothing read or written through it.
   * Then by the receiver's kind, at `P` but where named here or at `MethodConstant.index`:
   * 1. A message's, timer's, media or button handle's method by `callMessage`, `callTimerMethod`, `callMedia` or
   *    `callButtonMethod`; the camera view's by `handleMethodName` (`TSR016`, `TSR028`; one the library calls is a
   *    defect).
   *    Text: a named argument of a method it has `TSR015`, then `callStringMethod` (`TSR016` for another name); a date
   *    or time `temporalMethod`; a range's `toList` (`TSR028`), these three on canonical copies of it and the
   *    arguments; any other scalar, or an object, `TSR016`.
   * 2. A dict: `TSR016`, the argument count `TSR028`; `clear` (`clearDict`); the key as text (`dictKeyValue`,
   *    `TSR062`); then on the native dict `contains`, `remove` (`removeDictEntry`; a missing key `TSR061`, naming the
   *    receiver) or `get`, whose missing key owes the default.
   * 3. A list or set: with `K.indexCheck` a list's index first (`TSR024`); then `checkCollectionMethod` (`TSR015`,
   *    `TSR016`, `TSR028`); a name of `receiverChangingMethodNames()` changes it in place (`changeList`, `changeSet`:
   *    an added value's `K.typeCheck`, the length `TSR088`, `remove`'s `TSW002`, `removeAt`'s position naming the
   *    receiver, its `TSR024` at `P`, an empty list's `TSR018`, `sort`'s order, `shuffle`'s one draw), copying what it
   *    adopts; any other, a list's `get` (`TSR028`; a value no position of it owes the default) among them, by
   *    `readNativeCollection` on the receiver and the arguments as they are.
   * A change in place, a dict's `clear` and `remove` and step 3's, leaves every prepared reference as it is: each is
   * walked again where it is used (V30 §5). Before such a change the receiver's contents are kept in `state.kept`, when
   * a stage keeps them (`keepingContents`).
   * It gives a list's or dict's `get`, a list's `removeAt`, `removeFirst` and `removeLast` and a dict's `remove` the
   * element itself, not a copy, as an index read gives it; a `contains` its answer; another change `null`; any other a
   * native value that may hold parts of the receiver and the arguments, which generated code copies where it keeps it,
   * as it copies every call's result (`owned()`). With `K.defaulted`, `[value, owed]` as `builtin` gives it; an owed
   * default without it is a defect.
   */
  method(
    constant: MethodConstant,
    place: PlaceId,
    receiver: NativeValue,
    args: readonly NativeValue[],
    handle?: PendingReference,
  ): NativeValue | DefaultPair;
  /**
   * A prepared receiver checked before its call's arguments run: the value `target` leads to now, as `referenceValue`
   * reads it (a `target` whose path has not ended is a defect), then `validateCallReceiver` (a list's, set's or
   * dict's by its kind alone, `validateCollectionReceiver`): `TSR016` at `P` unless it has the method `K.method`. It
   * gives nothing.
   */
  validateReceiver(constant: ReceiverConstant, place: PlaceId, target: PendingReference): void;
}

/** The method entries for the session `state` is. */
export function methodEntries<S extends EntryState<S>>(state: SessionState<S>): MethodEntries {
  const { handleProperty } = propertyReads(state);
  // The timer arm's recorder of a due round its `pause()` ends (#3027 step 7): its own row, once per session.
  const pauseDueTimer = RoundRecorder.of(
    "method.pauseDueTimer",
    () => state.trace?.draws() ?? null,
    () => state.randomControl,
  );
  return {
    method: (constant, place, receiver, args, handle) =>
      atPlace(state, place, () => {
        if (
          constant.constantWrite === undefined &&
          (constant.receiver === "reference") !== (handle !== undefined)
        )
          throw new Error("A prepared receiver's call passes its handle, and only such a call.");
        if (constant.constantWrite !== undefined)
          refuseConstantWrite(constant.constantWrite, receiver, handle, state.span(place));
        const result = methodValue(state, constant, place, receiver, args, handle, pauseDueTimer);
        // The receiver's handoff, and a changing method's new version of its variable (#3027 step 7).
        // Only a collection's method changes a variable; a handle's changes its state.
        const collection =
          Array.isArray(receiver) ||
          receiver instanceof NativeDict ||
          receiver instanceof NativeSet;
        state.trace?.methodCalled(
          place,
          collection && RECEIVER_CHANGING.has(constant.name),
          receiver,
        );
        if (constant.defaulted !== true) {
          if (result instanceof Owed)
            throw new Error(`'${constant.name}' needs a default it has not.`);
          return result;
        }
        return result instanceof Owed ? [fromCanonical(result.record), true] : [result, false];
      }),
    validateReceiver: (constant, place, target) =>
      atPlace(state, place, () => {
        if (target.preparing !== null)
          throw new Error("Generated code used a prepared reference before its path ended.");
        const span = state.span(place);
        const value = resolvePendingReference(
          {
            globals: state.globals,
            speakers: state.speakers,
            heldNameLists: state.heldNameLists,
            snapshot: state.snapshot,
            handleProperty,
          },
          target,
          span,
          STOPS,
        );
        // A collection's check reads only its kind; any other receiver is a scalar or a leaf, whose canonical copy is
        // constant-size, or an object, which has no method and is copied only for its failure.
        if (value instanceof NativeDict) validateCollectionReceiver("dict", constant.method, span);
        else if (Array.isArray(value)) validateCollectionReceiver("list", constant.method, span);
        else if (value instanceof NativeSet)
          validateCollectionReceiver("set", constant.method, span);
        else validateCallReceiver(toCanonical(value), constant.method, span);
      }),
  };
}

/** The methods that change their receiver, which run on the native receiver in place. */
const RECEIVER_CHANGING: ReadonlySet<string> = new Set(receiverChangingMethodNames());

function methodValue<S extends EntryState<S>>(
  state: SessionState<S>,
  constant: MethodConstant,
  place: PlaceId,
  receiver: NativeValue,
  args: readonly NativeValue[],
  handle: PendingReference | undefined,
  pauseDueTimer: RoundRecorder<"method.pauseDueTimer">,
): NativeValue | Owed {
  const { name, index, defaulted } = constant;
  const span = state.span(place);
  /** How a failure names the receiver: the handle as it stands now for a prepared one. */
  const receiverLabel = (): string | null =>
    constant.receiver === "reference" ? referenceLabel(handle!) : constant.receiver.label;
  const passed = nativeArguments(constant, args);
  const namedNames = [...Object.keys(passed.named), ...(defaulted === true ? ["default"] : [])];
  if (!isNativeComposite(receiver)) {
    // A scalar or a frozen leaf, whose canonical copy is constant-size.
    const { positional, named } = canonicalArguments(passed);
    const value = toCanonical(receiver);
    if (isMessageHandle(value)) return callMessage(state, value, name, positional, named, span);
    // A timer's or media's method changes its timed state, a button's removes all of it (#3027 step 7).
    if (isTimerHandle(value)) {
      const called = callTimerMethod(state, value, name, positional, named, span, pauseDueTimer);
      state.trace?.stateWritten(value, `${name}()`, null, span, "timed");
      return called;
    }
    if (isMediaHandle(value)) {
      const called = callMedia(state, value, name, positional, named, span);
      state.trace?.stateWritten(value, `${name}()`, null, span, "timed");
      return called;
    }
    if (isPermanentButton(value)) {
      const called = callButtonMethod(state, value, name, positional, named, span);
      state.trace?.stateWritten(value, "removed", null, span, "whole");
      return called;
    }
    if (isCameraView(value)) {
      handleMethodName("camera", name, positional, named, span);
      throw new Error(`The runtime library calls no '${name}' of a camera.`);
    }
    if (typeof value === "string") {
      const namedArgument = Object.keys(named)[0];
      if (namedArgument !== undefined && isTextMethod(name))
        throw fault("TSR015", unknownNamedArgumentMessage(name, namedArgument, []), span);
      return fromCanonical(callStringMethod(value, name, positional, span));
    }
    if (isTemporal(value))
      return fromCanonical(
        temporalMethod(
          value,
          name,
          positional,
          named,
          currentTemporalContext(state.snapshot),
          span,
        ),
      );
    if (name === "toList" && isRange(value)) {
      const problem = argumentShapeProblem(
        "toList",
        NO_ARGUMENTS,
        positional.length,
        Object.keys(named),
      );
      if (problem !== undefined) throw fault("TSR028", problem.message, span);
      return fromCanonical(rangeList(value, span));
    }
    throw fault("TSR016", missingMemberMessage(value, name, "method"), span);
  }
  if (receiver instanceof NativeDict) {
    if (!isDictMethod(name)) throw fault("TSR016", missingDictMethodMessage(name), span);
    const { positional } = canonicalArguments(passed);
    const problem = dictArgumentsProblem(DICT_METHODS[name], positional.length, namedNames);
    if (problem !== undefined) throw fault("TSR028", problem.message, span);
    if (name === "clear") {
      keepContents(state.kept, receiver);
      return clearDict(receiver);
    }
    const given = positional[0]!;
    const key =
      typeof given === "string"
        ? given
        : dictKeyValue(given, index!.name, state.span(index!.place));
    if (name === "contains") {
      const there = receiver.entries.has(key);
      if (!there) state.missing?.(place, key, receiver.entries);
      return there;
    }
    if (name === "remove") {
      if (!receiver.entries.has(key))
        throw missingKeyValue(key, receiverLabel(), index!.name, span);
      keepContents(state.kept, receiver);
      return removeDictEntry(receiver, key);
    }
    // A stored null is a value: only a missing key gives the default.
    const value = receiver.entries.get(key);
    if (value !== undefined) return value;
    state.missing?.(place, key, receiver.entries);
    return new Owed(null);
  }
  if (receiver instanceof NativeObject)
    throw fault("TSR016", missingMemberMessage(toCanonical(receiver), name, "method"), span);
  const { positional, named } = passed;
  const list = Array.isArray(receiver);
  // a list `get` that checks its index rejects one that is no whole number before it selects anything
  if (list && constant.indexCheck && index !== null) {
    const value = positional[0];
    if (!(typeof value === "number" && Number.isInteger(value)))
      throw notWholeIndexValue(index.label, toCanonical(value ?? null), state.span(index.place));
  }
  checkCollectionMethod(list ? "list" : "set", name, positional.length, named, span);
  if (RECEIVER_CHANGING.has(name)) {
    const facts: ChangeFacts = {
      span,
      added:
        constant.typeCheck === undefined || index === null
          ? null
          : { check: constant.typeCheck, span: state.span(index.place) },
      receiverLabel,
      warnUnchanged: (message) => warn(state, "TSW002", message, span),
      draws: sessionDraws(state, place),
      adds: (added, elements) => {
        if (Array.isArray(receiver))
          checkAddedToNativeList(state, receiver, added, span, elements === true);
      },
    };
    const given = args.filter((_, at) => constant.names[at] === null);
    keepContents(state.kept, receiver);
    // EVIDENCE: invariant: a composite that is no dict or object is a native list or set.
    return list
      ? changeList(facts, receiver, name, given, named)
      : changeSet(facts, receiver as NativeSet, name, given);
  }
  let context: TemporalContext | undefined;
  const value = readNativeCollection(
    // EVIDENCE: invariant: a composite that is no dict or object is a native list or set.
    receiver as NativeValue[] | NativeSet,
    name,
    positional,
    named,
    defaulted === true,
    span,
    (item) => joinedText(item, span, (context ??= currentTemporalContext(state.snapshot))),
  );
  // EVIDENCE: invariant: the result is a native value; generated code copies it where it keeps it.
  return value === undefined ? new Owed(null) : (value as NativeValue);
}
