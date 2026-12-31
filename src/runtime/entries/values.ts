import { previewCanonical } from "../chain/variable-previews.js";
import { isCalledProperty } from "../../list-methods.js";
import type { AngleUnit, CalendarDurationUnit, DurationUnit } from "../../ast.js";
import { calendarDuration, wholeDuration } from "../../duration.js";
import type { BinaryExpressionPlan, TypePlan, UnaryExpressionPlan } from "../../plan/model.js";
import {
  elementAt,
  indexValue,
  propertyValue,
  validateDrawReceiver,
} from "../native/operations/access.js";
import { type PendingReference, referenceLabel } from "../native/operations/prepared-references.js";
import { fromCanonical, toCanonical } from "../native/values/codec.js";
import { copyNativeValue } from "../native/values/copy.js";
import { NativeSet } from "../native/values/native-set.js";
import { NativeDict, NativeObject, type NativeValue } from "../native/values/native-value.js";
import { VIEW_TYPES } from "../native/values/type-checks.js";
import { currentTemporalContext } from "../snapshot/state.js";
import {
  angleAmountValue,
  dictKeyValue,
  rangeBoundValue,
  unitAmountValue,
  type RangeContext,
} from "../values/literal-rules.js";
import type { TestedRead } from "../values/access-rules.js";
import { binaryValues, inRange, numbersResult, unaryValue } from "../values/operator-rules.js";
import type { SerializableRuntimeRange } from "../../values/value-shapes.js";
import { templateText } from "../values/text-length.js";
import {
  interpolationTextOf,
  type InterpolationPart,
  type LabelSource,
  type TextLeaf,
} from "../values/value-text.js";
import type { EntryState } from "../operations/catch-up-state.js";
import type { PlaceId, SessionState } from "./library.js";
import { isCameraViewValue } from "./captures.js";
import { isMediaHandleValue, readMedia } from "./media.js";
import { isMessageHandleValue, readMessage } from "./messages.js";
import { cameraProperty } from "../expression-rules/handles.js";
import { isTimerHandleValue, readTimer } from "./timers.js";
import { isButtonHandleValue, readButton } from "./buttons.js";
import { atPlace, draw, type DrawState, faultsAt, missingIn } from "./support.js";
import type { PropertyReads } from "../native/operations/access.js";
import type { PlanSourceLocation } from "../../plan/model.js";
import { sourceSpanToPlanLocation } from "../../plan/source-location.js";
import type { StepReceiver } from "./stores.js";

/**
 * The entries that build, combine, read and test values, each by its rule where one exists (`../values/`,
 * `../native/operations/access.ts`), its results, messages and codes that rule's. None writes state or events, but a
 * draw advances the session's generator; a draw (`textPart`'s list, `random()`) inside a start value is `TSR067` at the
 * drawing entry's `P`. A record-valued literal or leaf property is a new frozen record.
 */
export interface ValueEntries {
  /**
   * An independent copy of a value, where a store, an argument or a return takes one: composites copied, frozen leaves
   * shared (`copyNativeValue`). It never fails.
   */
  copy: typeof copyNativeValue;
  /** A regex literal, from `K`; it never fails. */
  regex(constant: { readonly source: string; readonly flags: string }, place: PlaceId): NativeValue;
  /** An exact duration literal, from `K`; it never fails. */
  duration(constant: { readonly milliseconds: number }, place: PlaceId): NativeValue;
  /** A calendar duration literal, from `K`; it never fails. */
  calendarDuration(
    constant: { readonly months: number; readonly days: number; readonly milliseconds: number },
    place: PlaceId,
  ): NativeValue;
  /**
   * `+`, `-` or `not` of the native operand. Its kind fails at its span (`K.operand`). The result may share
   * the operand, so the caller copies a result it keeps.
   */
  unary(
    constant: {
      readonly operator: UnaryExpressionPlan["operator"];
      readonly operand: OperandFacts;
    },
    place: PlaceId,
    value: NativeValue,
  ): NativeValue;
  /**
   * Eager binary operators read native operands. The caller copies a result it keeps, including a list join's
   * borrowed elements. `in` checks a number against a range and gives false for a non-number on the left. A
   * non-range on the right is a plan the compiler did not make (`TSR035` at `P`). An operand's kind fails at
   * its span (`K.left`, `K.right`), a combination or result at `P`'s span.
   */
  binary(
    constant: BinaryConstant,
    place: PlaceId,
    left: NativeValue,
    right: NativeValue,
  ): NativeValue;
  /**
   * Appends `value` as text to the running template text `text`, then the literal `next`. `interpolationTextOf` takes a
   * native view and its context. It refuses an empty list or an unshowable member before drawing, then shows only the
   * drawn member. Its faults, its length included, are at `P`'s span. `templateText` checks the part's append, then a
   * nonempty `next`'s (`TSR084` at `K.template`'s span), before the next part is evaluated.
   */
  textPart(
    constant: { readonly part: OperandFacts; readonly next: string; readonly template: PlaceId },
    place: PlaceId,
    text: string,
    value: NativeValue,
  ): string;
  /**
   * A list literal: the caller's fresh `items` array, adopted without a copy and given as it is; it never fails.
   */
  list(constant: null, place: PlaceId, items: NativeValue[]): NativeValue;
  /**
   * A set literal of `items`; the first of equal members stays. It fails only at the host's sizes, which keying a large
   * member can reach.
   */
  set(constant: null, place: PlaceId, items: NativeValue[]): NativeValue;
  /** An object literal: `values` in the order of `names`. It fails only at the host's sizes. */
  object(
    constant: { readonly names: readonly string[] },
    place: PlaceId,
    values: NativeValue[],
  ): NativeValue;
  /**
   * A dict literal's key, checked before its value is evaluated: the key's text, a key that is not text converted to a
   * canonical copy and checked by `dictKeyValue`'s rule at `P`'s span.
   */
  dictKey(constant: { readonly key: OperandFacts }, place: PlaceId, key: NativeValue): string;
  /**
   * A dict literal of `entries`, its checked keys and their values in turn, in their order; a later equal key replaces
   * the value in the first one's place. It fails only at the host's sizes; a key that is not text is a defect.
   */
  dict(constant: null, place: PlaceId, entries: NativeValue[]): NativeValue;
  /**
   * long-comment -- This read owns six receiver routes beside result ownership, draw and names.
   * The property `name` of `value`, read as it is, by `propertyValue`'s rules at `P`'s span: a stored value itself, not
   * a copy, a speaker's own property too; a computed one new, a dict's `keys` a new list and its `values` a new list of
   * copies. Only `random()` draws or builds a draw; a derived `displayName` builds its speaker's shown properties. A
   * speaker's property fails as the speaker registry's rules do (`readSpeakerProperty`), a message handle's as
   * `readMessage`, a camera view's as `cameraProperty`, a timer handle's as `readTimer`, a media handle's as
   * `readMedia` and a button handle's as `readButton` (`TSR017`). `handle` as `receiver`'s.
   * With `K.tested`, `undefined` where nothing is there (`Missing`).
   */
  property(
    constant: TestedRead & { readonly name: string; readonly object: StepReceiver },
    place: PlaceId,
    value: NativeValue,
    handle?: PendingReference,
  ): NativeValue | undefined;
  /**
   * A place kept in the emitted order before an index read's key, which checks nothing of the receiver (`index` checks
   * it after the key, V30 §5). `handle` is given exactly for a receiver read through a prepared reference (`K.object`
   * `"reference"`), named as it stands (`referenceLabel`); a handle without `"reference"`, or the reverse, is a defect.
   */
  receiver(
    constant: IndexConstant,
    place: PlaceId,
    value: NativeValue,
    handle?: PendingReference,
  ): void;
  /**
   * `value[index]`, read as they are (converted only for a fault): the element itself, not a copy, else by
   * `indexValue`'s rule. `value` is checked first; an index that is no whole number, outside a list, or no text for a
   * dict fails at `K.index`'s span, a dict's missing key and a receiver that is no list or dict at `P`'s span.
   * `handle` as `receiver`'s. With `K.tested`, `undefined` where nothing is there (`Missing`).
   */
  index(
    constant: IndexConstant,
    place: PlaceId,
    value: NativeValue,
    index: NativeValue,
    handle?: PendingReference,
  ): NativeValue | undefined;
  /**
   * A duration of `amount` units, on a canonical copy with the context object its rule reads (`unitAmountValue`): the
   * amount's kind fails at its span (`K.amount`), the whole value at `P`'s span.
   */
  unit(constant: UnitConstant, place: PlaceId, amount: NativeValue): NativeValue;
  /**
   * An angle of `amount` units, on a canonical copy with the context object its rule reads (`angleAmountValue`): the
   * amount's kind fails at its span (`K.amount`), the whole value at `P`'s span.
   */
  angle(
    constant: { readonly unit: AngleUnit; readonly amount: OperandFacts },
    place: PlaceId,
    amount: NativeValue,
  ): NativeValue;
  /**
   * A range's start, checked before its end is evaluated, on a canonical copy with the context object its rule reads
   * (`rangeBoundValue`): the start's number, or its failure at `K.start`'s span.
   */
  rangeStart(constant: RangeConstant, place: PlaceId, start: NativeValue): number;
  /**
   * A range from `start`, `rangeStart`'s checked number, to `end`, checked by `rangeBoundValue` on a canonical copy with
   * its context object, failing at `K.end`'s span.
   */
  range(constant: RangeConstant, place: PlaceId, start: number, end: NativeValue): NativeValue;
  /** `value is type` (or `is not`), by `matchesValueType` on `value`'s view; it never fails. */
  typeTest(
    constant: { readonly type: TypePlan; readonly negated: boolean },
    place: PlaceId,
    value: NativeValue,
  ): boolean;
}

/**
 * What a message says of an operand, as the generator computes it from the plan: its place; `label`, how the message
 * that reads this operand spells it, by that message's rule; `name`, as `planLabel` spells it, which a dict's missing
 * key names; and whether the lowered operand is a literal.
 */
export interface OperandFacts {
  readonly place: PlaceId;
  readonly label: string | null;
  readonly name: string | null;
  readonly literal: boolean;
}

/** A binary operator and what its failures say of its operands. */
export interface BinaryConstant {
  readonly operator: BinaryExpressionPlan["operator"];
  /** For a comparison of two versions as text (`BinaryExpressionPlan.versions`). */
  readonly versions?: true;
  readonly left: OperandFacts;
  readonly right: OperandFacts;
}

/**
 * An index read's receiver and index. A failure names the receiver as `object` says: `{ label }`, its `planLabel`, or
 * `"reference"` for one read through a prepared reference, by that reference as it stands.
 */
export interface IndexConstant extends TestedRead {
  readonly object: StepReceiver;
  readonly index: OperandFacts;
}

/** A duration literal's unit and amount. */
export type UnitConstant = (
  | { readonly calendar: false; readonly unit: DurationUnit }
  | { readonly calendar: true; readonly unit: CalendarDurationUnit }
) & { readonly amount: OperandFacts };

/** A range literal's bounds. */
export interface RangeConstant {
  readonly inclusive: boolean;
  readonly start: OperandFacts;
  readonly end: OperandFacts;
}

/** The value entries for the session `state` is. */
export function valueEntries<S extends EntryState<S>>(state: SessionState<S>): ValueEntries {
  const reads = propertyReads(state);
  return {
    copy: copyNativeValue,
    regex: ({ source, flags }, place) =>
      atPlace(state, place, () => fromCanonical({ kind: "regex", source, flags })),
    duration: ({ milliseconds }, place) =>
      atPlace(state, place, () => fromCanonical(wholeDuration(milliseconds))),
    calendarDuration: (parts, place) =>
      atPlace(state, place, () => fromCanonical(calendarDuration(parts))),
    unary: ({ operator, operand }, place, value) =>
      atPlace(state, place, () =>
        unaryValue({ operator, label: operand.label, span: state.span(operand.place) }, value),
      ),
    binary: (constant, place, a, b) => {
      if (typeof a === "number" && typeof b === "number") {
        state.here(place);
        const result = numbersResult(constant.operator, a, b);
        if (result !== undefined) return result;
      }
      return binaryAtPlace(state, constant, place, a, b);
    },
    textPart: ({ part, next, template }, place, text, value) =>
      atPlace(state, place, () => {
        const span = state.span(template);
        // A frame a taken shared exit left open closes into the placeholder before its conversion (#3027 step 7).
        state.trace?.placeholder(place);
        const shown = interpolationTextOf(
          value,
          new TemplatePart(state, part.label, place),
          state.span(place),
          currentTemporalContext(state.snapshot),
        );
        // The placeholder's frame, open through its conversion and its draw, is its interpolation, settled before the
        // append, which may fail (#3027 step 7).
        state.trace?.interpolation(place, shown);
        const appended = templateText(text, shown, span);
        return next === "" ? appended : templateText(appended, next, span);
      }),
    list: (_constant, place, items) => atPlace(state, place, () => items),
    set: (_constant, place, items) => atPlace(state, place, () => NativeSet.of(items)),
    object: ({ names }, place, values) =>
      atPlace(state, place, () => {
        // The caller names each property once.
        return new NativeObject(new Map(names.map((name, index) => [name, values[index]!])));
      }),
    dictKey: ({ key }, place, value) =>
      atPlace(state, place, () =>
        typeof value === "string"
          ? value
          : dictKeyValue(toCanonical(value), key.label, state.span(place)),
      ),
    dict: (_constant, place, flat) =>
      atPlace(state, place, () => {
        const entries = new Map<string, NativeValue>();
        for (let index = 0; index < flat.length; index += 2) {
          const key = flat[index];
          if (typeof key !== "string") throw new Error("A dict literal's key was not checked.");
          entries.set(key, flat[index + 1]!);
        }
        return new NativeDict(entries);
      }),
    property: (constant, place, value, handle) =>
      atPlace(state, place, () => {
        const { name, object } = constant;
        // Checked before the value's kind is known, so a mismatched handle is a defect for every receiver.
        const receiver = receiverLabel(object, handle);
        const draws = isCalledProperty(name);
        if (draws) validateDrawReceiver(value, state.span(place));
        // A speaker's or a handle's property is state, read before the property is.
        state.trace?.propertyRead(value, name, state.speakers);
        const result = propertyValue(
          reads,
          value,
          name,
          receiver,
          state.span(place),
          draws
            ? (count, candidates, select) =>
                draw(state, count, "random", place, candidates, (index) =>
                  previewCanonical(select(index)),
                )
            : NO_DRAW,
          missingIn(state, constant, place),
        );
        return result;
      }),
    receiver: ({ object }, place, _value, handle) => {
      state.here(place);
      checkReceiver(object, handle);
    },
    index: (constant, place, value, key, handle) => {
      state.here(place);
      checkReceiver(constant.object, handle);
      const element = elementAt(value, key);
      return element === undefined
        ? indexAtPlace(state, constant, place, value, key, handle)
        : element;
    },
    unit: (constant, place, amount) =>
      atPlace(state, place, () =>
        fromCanonical(
          unitAmountValue(
            { ...constant, amount: state.span(constant.amount.place), span: state.span(place) },
            toCanonical(amount),
          ),
        ),
      ),
    angle: ({ unit, amount }, place, value) =>
      atPlace(state, place, () =>
        fromCanonical(
          angleAmountValue(
            { unit, amount: state.span(amount.place), span: state.span(place) },
            toCanonical(value),
          ),
        ),
      ),
    rangeStart: (constant, place, start) =>
      atPlace(state, place, () =>
        rangeBoundValue(rangeContext(state, constant), "start", toCanonical(start)),
      ),
    range: (constant, place, start, end) =>
      atPlace(state, place, () =>
        fromCanonical({
          kind: "range",
          start,
          end: rangeBoundValue(rangeContext(state, constant), "end", toCanonical(end)),
          inclusive: constant.inclusive,
        }),
      ),
    typeTest: ({ type, negated }, place, value) =>
      atPlace(state, place, () => VIEW_TYPES.matchesValueType(value, type) !== negated),
  };
}

// `binary` and `index` answer the ordinary case themselves; the rest of each builds its closure in a function of its
// own, so that the ordinary case creates none.

/** `binary` of any two operands, its faults at `place`. */
function binaryAtPlace(
  state: Pick<SessionState, "here" | "instructionSpan" | "span">,
  { operator, versions, left, right }: BinaryConstant,
  place: PlaceId,
  a: NativeValue,
  b: NativeValue,
): NativeValue {
  return atPlace(state, place, () =>
    operator === "in"
      ? inRange(a, isRangeLeaf(b) ? b : toCanonical(b), state.span(place))
      : binaryValues(
          {
            operator,
            ...(versions === undefined ? {} : { versions }),
            span: state.span(place),
            left: { label: left.label, span: state.span(left.place) },
            right: { label: right.label, span: state.span(right.place) },
          },
          a,
          b,
        ),
  );
}

/** `index` of any receiver and key, at a `place` already checked, its faults there. */
function indexAtPlace(
  state: Pick<SessionState, "instructionSpan" | "span" | "missing">,
  constant: IndexConstant,
  place: PlaceId,
  value: NativeValue,
  key: NativeValue,
  handle: PendingReference | undefined,
): NativeValue | undefined {
  const { object, index } = constant;
  return faultsAt(state, place, () =>
    indexValue(
      value,
      key,
      {
        owner: receiverLabel(object, handle).label,
        index: index.label,
        key: index.name,
        indexSpan: state.span(index.place),
        span: state.span(place),
      },
      missingIn(state, constant, place),
    ),
  );
}

/** Whether `value` is a range, a frozen canonical record that the value rules read as it is. */
function isRangeLeaf(value: NativeValue): value is Readonly<SerializableRuntimeRange> {
  return (
    typeof value === "object" && value !== null && !Array.isArray(value) && value.kind === "range"
  );
}

/** The draw of a property other than `random()`, which no rule calls. */
const NO_DRAW = (): never => {
  throw new Error("Only 'random()' draws.");
};

/** A range literal's bounds as its rule names them. */
function rangeContext(
  state: Pick<SessionState, "span">,
  { inclusive, start, end }: RangeConstant,
): RangeContext {
  return {
    inclusive,
    start: { label: start.label, span: state.span(start.place) },
    end: { label: end.label, span: state.span(end.place) },
  };
}

/** A template part as its text rule reads it: the generator's label, and a list's element drawn as `draw` does. */
class TemplatePart implements InterpolationPart {
  readonly state: DrawState;
  readonly label: string | null;
  readonly place: PlaceId;
  constructor(state: DrawState, label: string | null, place: PlaceId) {
    this.state = state;
    this.label = label;
    this.place = place;
  }
  pick(items: readonly TextLeaf[]): TextLeaf {
    return items[
      draw(this.state, items.length, "shownList", this.place, items, (index) => items[index]!)
    ]!;
  }
}

/**
 * The property `name` of the session-reading value `value` at `span`: a message handle's (`readMessage`), a
 * camera view's, a timer handle's (`readTimer`), a media handle's (`readMedia`) or a button handle's (`readButton`);
 * `undefined` for any other value.
 */
function handleProperty<S extends EntryState<S>>(
  state: SessionState<S>,
  value: NativeValue,
  name: string,
  span: PlanSourceLocation,
): NativeValue | undefined {
  return isMessageHandleValue(value)
    ? readMessage(state, value, name, span)
    : isCameraViewValue(value)
      ? cameraProperty(state.snapshot.cameraView, name, span)
      : isTimerHandleValue(value)
        ? readTimer(state, value, name, span)
        : isMediaHandleValue(value)
          ? readMedia(state, value, name, span)
          : isButtonHandleValue(value)
            ? readButton(name, span)
            : undefined;
}

/** What a property read reads of `state`: its speakers and clock, and a handle's property (`handleProperty`). */
export function propertyReads<S extends EntryState<S>>(state: SessionState<S>): PropertyReads {
  return {
    speakers: state.speakers,
    heldNameLists: state.heldNameLists,
    get snapshot() {
      return state.snapshot;
    },
    handleProperty: (value, name, span) =>
      handleProperty(state, value, name, "so" in span ? span : sourceSpanToPlanLocation(span)),
  };
}

/** Holds `handle` to `object`: a receiver read through a prepared reference passes it, and no other does. */
function checkReceiver(object: StepReceiver, handle: PendingReference | undefined): void {
  if ((object === "reference") !== (handle !== undefined))
    throw new Error(
      "A receiver read through a prepared reference passes its handle, and only such a receiver.",
    );
}

/** How a read's failure names its receiver: by `handle` as it stands for `"reference"`, else by its label. */
function receiverLabel(object: StepReceiver, handle: PendingReference | undefined): LabelSource {
  checkReceiver(object, handle);
  return object === "reference" ? new ReferenceName(handle!) : object;
}

/** A prepared reference's name (`referenceLabel`), spelled only where a failure reads it. */
class ReferenceName implements LabelSource {
  readonly #reference: PendingReference;
  constructor(reference: PendingReference) {
    this.#reference = reference;
  }
  get label(): string | null {
    return referenceLabel(this.#reference);
  }
}
