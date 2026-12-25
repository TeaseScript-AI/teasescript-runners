import { isConversion } from "../../conversions.js";
import type { DeveloperWarningCode } from "../../diagnostic-codes.js";
import type { LazyDefaultOperation } from "../../lazy-defaults.js";
import type { PlanSourceLocation, TypeCheckPlan, TypePlan } from "../../plan/model.js";
import { copySpan } from "../../plan/source-location.js";
import type { SourceSpan } from "../../source.js";
import type { DeveloperWarningEvent } from "../events.js";
import { acceptedDefault } from "../expression-rules/support.js";
import { owedCompletionEvents, takeSequenceOwing } from "../operations/support.js";
import { jsonRead, jsonRepaired } from "../values/expected-reading.js";
import { CORE_RUNTIME_BUILTINS } from "../../language-facts.js";
import { isNumericFunction } from "../../numeric-functions.js";
import { isRandomFunction } from "../../random-functions.js";
import { isClockFunction } from "../../temporal-builtins.js";
import { isListFunction } from "../../list-function-rules.js";
import { noValueYet } from "../expression-rules/bindings.js";
import { speakerWithId } from "../expression-rules/speakers.js";
import { canonicalSpeaker } from "../native/operations/speakers.js";
import { randomFunction } from "../expression-rules/draws.js";
import { temporalCaptureAt, temporalNow } from "../host-data/temporal-captures.js";
import { fromCanonical, toCanonical } from "../native/values/codec.js";
import type { NativeValue } from "../native/values/native-value.js";
import type { EntryState } from "../operations/catch-up-state.js";
import { currentTemporalContext } from "../snapshot/state.js";
import {
  builtinReturn,
  capabilityCall,
  conversionRefusal,
  escapedMarkup,
  hashedText,
  scriptReference,
  uncallableName,
} from "../values/builtin-calls.js";
import { listFunctionValue } from "../values/list-statistics.js";
import { conversionResult, numericFunction } from "../values/pure-operations.js";
import type { SerializableRuntimeValue } from "../../values/value-shapes.js";
import { visibleText } from "../values/value-text.js";
import type { PlaceId, SessionState } from "./library.js";
import { atPlace, sessionDraws } from "./support.js";

/** A call's arguments as generated code passes them: each one's name when it is named, and its label for messages. */
export interface CallConstant {
  /** The function's name. */
  readonly name: string;
  /** For each argument in written order, its name when it is named, else `null`; no name twice. */
  readonly names: readonly (string | null)[];
  /** For each argument, the source's label for it (`planLabel`), or `null`; a conversion's refusal can name the first. */
  readonly labels: readonly (string | null)[];
  /** Present when the call has a `default:` (its instruction's `defaultTemporary`); `builtin` then gives a pair. */
  readonly defaulted?: true;
  /** For `fromJson`, the type its result is read as (`CallExpressionPlan.expected`), when it has one. */
  readonly expected?: TypePlan;
}

/**
 * What `builtin` gives for a call with a `default:`: `[value, false]`, or `[record, true]` where the call needs its
 * default, `record` what the default repairs (`fromJson` read as `K.expected`) or `null`. Only with `true` does the
 * caller evaluate the default; the call's value is then what `acceptDefault` gives for `record` and it.
 */
export type DefaultPair = readonly [value: NativeValue, owed: boolean];

/**
 * How a call's `default:` is checked once generated code has evaluated it (`acceptedDefault`): for `fromJson` with an
 * expected type, also that type, by which the default repairs the value the call left, and the call's place, where
 * the repair's `TSW020` stands.
 */
export interface DefaultConstant {
  /** The call the default belongs to. */
  readonly operation: LazyDefaultOperation;
  readonly typeCheck?: TypeCheckPlan;
  readonly fallbackCheck?: TypeCheckPlan;
  readonly repair?: TypePlan;
  /** Present exactly where the default repairs: by `repair`, or by the entry's `reader`. */
  readonly call?: PlaceId;
}

/** A host function's call: its name, each argument's name when it is named, and the place of its name. */
export interface HostCallConstant extends Pick<CallConstant, "name" | "names"> {
  /** The place of the callee, where a function the host does not give fails. */
  readonly callee: PlaceId;
}

/**
 * The entries of calls, each failing where its member says. Each argument has the value it had when it was evaluated
 * (V30 §5), the generator copying one a later evaluation could change. `builtin` and `host` read canonical copies and
 * give a new native value (`randomWeighted`, `min` and `max` an item of an argument's copy; `host` a copy of what it
 * returns), which generated code copies where it keeps it, as it copies every call's result (`owned()`).
 */
export interface CallEntries {
  /**
   * long-comment -- Which built-ins the library calls, what each reads, draws or warns and how it fails is this entry's.
   * A call of a built-in function with its evaluated arguments, `default:` left out, by that function's rule:
   * its result, or the rule's code and message at `P`'s span. The library calls the conversions (`conversionResult`,
   * refused by `conversionRefusal`, which uses `K.labels[0]` where its fix names the first argument; `toJson` reads a
   * speaker's properties from the state; a typed `fromJson` read can warn `TSW020` at `P`'s span, as `jsonRead` says,
   * each warning numbered as `warn`'s, its `TSR101` without a span after the read's earlier warnings), `hashText`
   * (`hashedText`), the random functions (`randomFunction`: after the arguments are checked, as many draws of the
   * session's generator as the function takes; `TSR067` at `P`'s span where a start value reaches a draw), the numeric
   * and list functions (`numericFunction`, `listFunctionValue`), `script` (`scriptReference`), the clock functions
   * (`temporalNow`, on the session's time and its capture) and `escapeMarkup` (`escapedMarkup`, through
   * `builtinReturn`). With `K.defaulted` it gives a `DefaultPair`. `reader` is `fromJson`'s expected type where the call
   * chose it (`readByCall`), in place of `K.expected`. Another name, `K.defaulted` on a function that is no conversion,
   * arguments that do not match `K.names`, or a result owed a default without `K.defaulted` are defects of the caller.
   */
  builtin(
    constant: CallConstant,
    place: PlaceId,
    args: readonly NativeValue[],
    reader?: TypePlan,
  ): NativeValue | DefaultPair;
  /**
   * The default `fallback` a call needed, evaluated only then, as a canonical copy checked by `acceptedDefault`,
   * failing at `P`'s span. It gives a new native value: with a type to repair by, `K.repair` or the `reader` the call
   * chose, and a `record`, the value `jsonRepaired` builds from `record` (left as it is) and the checked fallback, each
   * `TSW020` at `K.call`'s span; else that fallback.
   */
  acceptDefault(
    constant: DefaultConstant,
    place: PlaceId,
    record: NativeValue,
    fallback: NativeValue,
    reader?: TypePlan,
  ): NativeValue;
  /**
   * long-comment -- The order of a host call's argument read, lookup, call and return checks is this entry's alone.
   * A call of the host function `K.name` with its evaluated arguments (`builtinReturn`). In order:
   * 1. A core built-in or `escapeMarkup`, or arguments that do not match `K.names`, is a defect of the caller; the
   *    arguments are read as canonical copies.
   * 2. The function the session's host gives (`SessionState.builtins`), else, unless a replay gives the result (3.),
   *    `TSR011` at `P` with `K.callee`'s span, naming the value of a global of that name where there is one.
   * 3. One call with one frozen record `{ positional, named, span }` of the copies and `P`'s span (`capabilityCall`,
   *    its `positional` and `named` frozen too); while the unit before a paused draw runs again, the recorded result
   *    stands for the call (`RandomControl.replayedBuiltin`); each result is recorded (`recordBuiltin`). A
   *    `SerializableValueError` thrown while it runs is `TSR031` when it is a cycle's, else `TSR013`; a `TSR084` fault
   *    passes as it is; any other throw is `TSR012` with its message; each new fault at `P`'s span.
   * 4. What it returns, copied: a value a script cannot hold, a cycle included, or one holding a handle or speaker
   *    reference anywhere in it, fails `TSR013` at `P`'s span.
   */
  host(constant: HostCallConstant, place: PlaceId, args: readonly NativeValue[]): NativeValue;
  /**
   * A read of the top-level variable `K.name` before its `let` ran in the activation, where the caller found its binding
   * absent: `TSR070` at `P`'s span, never a global of that name (V30 §29, #3706).
   */
  unset(constant: { readonly name: string }, place: PlaceId): NativeValue;
  /**
   * `K.name = value` before its `let` ran in the activation, after the value's checks, behind `unset`'s test: `TSR070` at
   * `P`'s span, never a store into a global of that name (V30 §29, #3706). The variable stays unset.
   */
  unsetStore(constant: { readonly name: string }, place: PlaceId, value: NativeValue): void;
}

/** The call entries for the session `state` is. */
export function callEntries<S extends EntryState<S>>(state: SessionState<S>): CallEntries {
  return {
    builtin: (constant, place, args, reader) =>
      atPlace(state, place, () => {
        const { positional, named } = callArguments(constant, args);
        const result = builtinValue(
          state,
          reader === undefined ? constant : { ...constant, expected: reader },
          positional,
          named,
          place,
        );
        if (constant.defaulted !== true) {
          if (result instanceof Owed)
            throw new Error(`'${constant.name}' needs a default it has not.`);
          return fromCanonical(result);
        }
        return result instanceof Owed
          ? [fromCanonical(result.record), true]
          : [fromCanonical(result), false];
      }),
    acceptDefault: (constant, place, record, fallback, reader) =>
      atPlace(state, place, () => {
        const span = state.span(place);
        const { operation, typeCheck, fallbackCheck } = constant;
        const value = acceptedDefault(
          operation,
          toCanonical(fallback),
          typeCheck,
          span,
          fallbackCheck,
        );
        const { repair = reader, call } = constant;
        if (repair === undefined || record === null) return fromCanonical(value);
        if (call === undefined) throw new Error("A default that repairs names its call's place.");
        const at = state.span(call);
        return fromCanonical(
          jsonRepaired(toCanonical(record), value, repair, (message) =>
            warn(state, "TSW020", message, at),
          ),
        );
      }),
    host: (constant, place, args) =>
      atPlace(state, place, () => {
        const { name } = constant;
        if (name === "escapeMarkup" || CORE_RUNTIME_BUILTINS.some((core) => core === name))
          throw new Error(`'${name}' is no host function.`);
        const { positional, named } = callArguments(constant, args);
        const builtins = state.builtins;
        const builtin =
          builtins !== undefined && Object.hasOwn(builtins, name) ? builtins[name] : undefined;
        // While the unit before a paused draw runs again, a host builtin returns its recorded result without being
        // called, so it need not be registered then (`RandomControl.replayedBuiltin`).
        const control = state.randomControl;
        const recorded = control?.replayedBuiltin();
        if (builtin === undefined && recorded === undefined) {
          // A configured global may have the name too (the compiler accepts both), and the message gives its value.
          const bound = state.globals.get(name);
          const value = bound === undefined ? undefined : toCanonical(bound);
          throw uncallableName(name, value, state.span(constant.callee));
        }
        const span = state.span(place);
        const call = capabilityCall(positional, named, span);
        const result = builtinReturn(
          name,
          true,
          () => (recorded === undefined ? builtin!(call) : recorded),
          span,
        );
        control?.recordBuiltin(result);
        return fromCanonical(result);
      }),
    unset: ({ name }, place) =>
      atPlace(state, place, () => {
        throw noValueYet(name, state.span(place));
      }),
    unsetStore: ({ name }, place) =>
      atPlace(state, place, () => {
        throw noValueYet(name, state.span(place));
      }),
  };
}

/** The arguments as generated code passed them, not copied: positional ones in order, named ones by name. */
export function nativeArguments(
  constant: Pick<CallConstant, "name" | "names">,
  args: readonly NativeValue[],
): { positional: NativeValue[]; named: Record<string, NativeValue> } {
  if (constant.names.length !== args.length)
    throw new Error(
      `A call of '${constant.name}' has ${args.length} arguments but names ${constant.names.length}.`,
    );
  const positional: NativeValue[] = [];
  // Without a prototype, as a host function takes its named arguments.
  const named: Record<string, NativeValue> = Object.create(null);
  for (let index = 0; index < args.length; index += 1) {
    const value = args[index]!;
    const name = constant.names[index]!;
    if (name === null) positional.push(value);
    else if (Object.hasOwn(named, name))
      throw new Error(`A call of '${constant.name}' names the argument '${name}' twice.`);
    else named[name] = value;
  }
  return { positional, named };
}

/** The arguments as the built-ins take them: positional ones in order, named ones by name, each a canonical copy. */
function callArguments(
  constant: Pick<CallConstant, "name" | "names">,
  args: readonly NativeValue[],
): { positional: SerializableRuntimeValue[]; named: Record<string, SerializableRuntimeValue> } {
  return canonicalArguments(nativeArguments(constant, args));
}

/** Canonical copies of arguments `nativeArguments` gave, without a prototype for the named ones. */
export function canonicalArguments(given: ReturnType<typeof nativeArguments>): {
  positional: SerializableRuntimeValue[];
  named: Record<string, SerializableRuntimeValue>;
} {
  const named: Record<string, SerializableRuntimeValue> = Object.create(null);
  for (const name of Object.keys(given.named)) named[name] = toCanonical(given.named[name]!);
  return { positional: given.positional.map(toCanonical), named };
}

/** A call that needs its default, with the record the default repairs, or `null`. */
export class Owed {
  public constructor(public readonly record: SerializableRuntimeValue) {}
}

function builtinValue<S extends EntryState<S>>(
  state: SessionState<S>,
  { name, labels, defaulted, expected }: CallConstant,
  positional: readonly SerializableRuntimeValue[],
  named: Readonly<Record<string, SerializableRuntimeValue>>,
  place: PlaceId,
): SerializableRuntimeValue | Owed {
  const span = state.span(place);
  if (defaulted === true && !isConversion(name))
    throw new Error(`The runtime library calls no '${name}' with a default.`);
  if (isConversion(name)) {
    const converted = conversionResult(name, positional, named, defaulted === true, {
      span,
      text: (value) => visibleText(value, span, currentTemporalContext(state.snapshot)),
      speakerProperties: (speaker) =>
        canonicalSpeaker(speakerWithId(state.speakers, speaker.speakerId, span)).properties,
    });
    if (converted === undefined) {
      if (defaulted === true) return new Owed(null);
      throw conversionRefusal(name, positional, () => labels[0] ?? null, span);
    }
    // the JSON read as the call's expected type (ADR 0021 rule 2.6)
    if (name !== "fromJson" || expected === undefined) return converted;
    const read = jsonRead(converted, expected, (message) => warn(state, "TSW020", message, span));
    return read.needed ? new Owed(read.value) : read.value;
  }
  if (name === "hashText") return hashedText(positional, named, span);
  if (isRandomFunction(name)) {
    return randomFunction(sessionDraws(state, place), name, positional, named, span);
  }
  if (isNumericFunction(name)) return numericFunction(name, positional, named, span);
  if (isListFunction(name)) return listFunctionValue(name, positional, named, span);
  if (name === "script") return scriptReference(positional, named, span);
  if (isClockFunction(name)) {
    const now = state.snapshot.currentSessionTimeMs;
    const capture = temporalCaptureAt(state.snapshot.temporalCaptures, now);
    return temporalNow(name, positional, named, capture, now, span);
  }
  if (name === "escapeMarkup")
    return builtinReturn(
      name,
      false,
      () => escapedMarkup(capabilityCall(positional, named, span)),
      span,
    );
  throw new Error(`The runtime library calls no built-in function '${name}'.`);
}

/** A developer warning `code` at `span`, leaving room for the completions the session owes. */
export function warn<S extends EntryState<S>>(
  state: SessionState<S>,
  code: DeveloperWarningCode,
  message: string,
  span: PlanSourceLocation | SourceSpan,
): void {
  warnEach(state, code, [message], span);
}

/** `warn` for each of `messages`, the completions owed counted once, as no action changes between them (#423). */
export function warnEach<S extends EntryState<S>>(
  state: SessionState<S>,
  code: DeveloperWarningCode,
  messages: readonly string[],
  span: PlanSourceLocation | SourceSpan,
): void {
  if (messages.length === 0) return;
  const snapshot = state.snapshot;
  const owed = owedCompletionEvents(snapshot, state.execution.parkedActions(snapshot));
  for (const message of messages)
    state.events.push(
      Object.freeze({
        kind: "developerWarning",
        sequence: takeSequenceOwing(snapshot, owed),
        severity: "warning",
        code,
        message,
        span: copySpan(span),
      } satisfies DeveloperWarningEvent),
    );
}
