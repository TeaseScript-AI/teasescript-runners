import { anglePropertyMessage } from "../../angle.js";
import { missingKeyMessage } from "../../dict-operations.js";
import { numberFromText } from "../../conversions.js";
import { durationPropertyMessage } from "../../duration.js";
import {
  emptyListPropertyFailure,
  listProperty,
  missingListPropertyMessage,
  type ElementProperty,
} from "../../list-methods.js";
import { ROUND_COUNT_FIX } from "../../loop-rules.js";
import { missingPropertyMessage } from "../../object-properties.js";
import { LIST_INDEX_RULE, negativeListIndexMessage } from "../../operand-rules.js";
import type { PlanSourceLocation } from "../../plan/model.js";
import type { SourceSpan as RichSourceSpan } from "../../source.js";
import { calendarDurationPropertyMessage } from "../../temporal-builtins.js";
import { fault, RuntimeFault } from "../errors.js";
import { listHasPosition } from "./collection-operations.js";
import type { SerializableRuntimeValue } from "../../values/value-shapes.js";
import { missingMemberMessage } from "./string-operations.js";
import {
  calendarDurationProperty,
  missingTemporalMember,
  temporalProperty,
} from "./temporal-operations.js";
import { messageText } from "./text-length.js";
import {
  isAngle,
  isCalendarDuration,
  isDuration,
  isSet,
  isTemporal,
} from "../../values/value-predicates.js";
import { quotedText, type LabelSource } from "./value-text.js";
import { describeShownValue } from "./value-types.js";

// The rules of reading a property or an element, over the parts of a value they need and the labels the source spells:
// `../expression-rules/access.ts` and the native reads (`../native/operations/access.ts`) both apply them. They read no
// plan.

/**
 * What a read does where nothing is there: a name an object lacks, a field a speaker or the profile lacks, a key a dict
 * lacks, a position a list lacks, an element of an empty list or set. Any other failure is thrown where it is found.
 */
export type Missing<M extends undefined> = (fault: () => RuntimeFault) => M;

/** A read outside a type test: the Tease stops. */
export const STOPS: Missing<never> = (fault) => {
  throw fault();
};

/** A read on a tested path (V30 §13), which ends the path instead (ADR 0021 rule 4.6). */
const TELLS_TEST: Missing<undefined> = () => undefined;

/**
 * A use that looks like a test and still stops where nothing is there: a bare condition, also under `not`, `and` or
 * `or`, or a comparison of order, by its operator.
 */
export type StoppingUse = "condition" | "<" | "<=" | ">" | ">=";

/** A read in a `StoppingUse`, whose fault also says how to go on, or why `==` does and this does not. */
const STOPS_IN: Readonly<Record<StoppingUse, Missing<never>>> = {
  condition: stopsWith("To go on where it is missing, write '== true' after it."),
  "<": stopsWith(orderedAdvice("<")),
  "<=": stopsWith(orderedAdvice("<=")),
  ">": stopsWith(orderedAdvice(">")),
  ">=": stopsWith(orderedAdvice(">=")),
};

function orderedAdvice(operator: string): string {
  return `'==' goes on where something is missing, but '${operator}' needs a value.`;
}

function stopsWith(advice: string): Missing<never> {
  return (missing) => {
    const { code, message, span } = missing();
    throw fault(code, `${message} ${advice}`, span);
  };
}

/** A read's constant: `tested` on a tested path, else `use` in a `StoppingUse`. */
export interface TestedRead {
  readonly tested?: true;
  readonly use?: StoppingUse;
}

export function missingIn({ tested, use }: TestedRead): Missing<undefined> {
  if (tested === true) return TELLS_TEST;
  return use === undefined ? STOPS : STOPS_IN[use];
}

/**
 * Whether a prepared path's property step from `value` keeps the property it reads as a detached root instead of a
 * step: a message's text is state of the message, outside the value that holds the handle, so the reference keeps the
 * text read then, as it would keep a text variable's value.
 */
export function detachesPropertyStep(value: unknown): boolean {
  return (
    typeof value === "object" && value !== null && "kind" in value && value.kind === "messageHandle"
  );
}

/**
 * `TSR024` for a list index `value` that is not a whole number, written `indexLabel` (`null` where the source spells
 * none).
 */
export function notWholeIndexValue(
  indexLabel: string | null,
  value: SerializableRuntimeValue,
  span: SourceSpan,
): RuntimeFault {
  const subject = indexLabel === null ? "this" : `'${indexLabel}'`;
  const fix =
    typeof value === "number"
      ? ROUND_COUNT_FIX
      : value === null
        ? ` Check that ${indexLabel === null ? "the index" : `'${indexLabel}'`} is not null first.`
        : typeof value === "string" && numberFromText(value) !== undefined
          ? " Convert the text with the toInteger function."
          : "";
  return fault(
    "TSR024",
    `${LIST_INDEX_RULE}, but ${subject} is ${describeShownValue(value)}.${fix}`,
    span,
  );
}

/** How the source spells a list (`owner`) and an index into it, each `null` where it spells none. */
export interface ListPositionLabels {
  readonly owner: string | null;
  readonly index: string | null;
}

/**
 * The position `value` gives in a list of `length` elements: `TSR024` unless it is a whole number; `missing` with
 * `TSV045` for one below 0, and with `TSR025` beyond the list's end. `labels` is read only for a failure.
 */
export function listPositionValue<M extends undefined>(
  length: number,
  value: SerializableRuntimeValue,
  use: "read" | "assign" | "remove",
  labels: ListPositionLabels,
  span: SourceSpan,
  missing: Missing<M>,
): number | M {
  if (typeof value === "number" && listHasPosition(length, value)) return value;
  if (typeof value !== "number" || !Number.isInteger(value))
    throw notWholeIndexValue(labels.index, value, span);
  return missing(() => missingPosition(length, value, use, labels, span));
}

function missingPosition(
  length: number,
  value: number,
  use: "read" | "assign" | "remove",
  { owner, index: indexLabel }: ListPositionLabels,
  span: SourceSpan,
): RuntimeFault {
  if (value < 0) return fault("TSV045", negativeListIndexMessage(value, indexLabel, owner), span);
  const named = owner === null ? "the list" : `'${owner}'`;
  const action = `Cannot ${use === "assign" ? "assign to" : use} ${owner === null || indexLabel === null ? `index ${value}` : `'${owner}[${indexLabel}]'`}`;
  const given =
    owner === null || indexLabel === null || indexLabel === String(value)
      ? ""
      : `'${indexLabel}' is ${value}, and `;
  return fault(
    "TSR025",
    length === 0
      ? `${action}: ${given}${named} is empty. Check ${owner === null ? "its length" : `'${owner}.length'`} first.`
      : `${action}: ${given}${named} has ${length === 1 ? "1 element, so its only index is 0" : `${length} elements, so its indexes run from 0 through ${length - 1}`}. Check the index against ${owner === null ? "the list's length" : `'${owner}.length'`} first.`,
    span,
  );
}

/** `TSR004` for a set, and `code` for any other `value`, which the source spells `label`, that is not a list or dict. */
export function notIndexableValue(
  code: "TSR004" | "TSR005" | "TSR008",
  label: string | null,
  value: SerializableRuntimeValue,
  span: SourceSpan,
): RuntimeFault {
  const subject = label === null ? "this" : `'${label}'`;
  return isSet(value)
    ? fault(
        "TSR004",
        `Only a list or a dict can be indexed, but ${subject} is a set. Copy it into a list with toList() first.`,
        span,
      )
    : fault(
        code,
        `Only a list or a dict can be indexed, but ${subject} is ${describeShownValue(value)}.`,
        span,
      );
}

/**
 * `TSR003` for a property store into `value`, which the source spells `label` (`null` where it spells none), that has no
 * properties to assign.
 */
export function noAssignablePropertiesValue(
  label: string | null,
  value: SerializableRuntimeValue,
  span: SourceSpan,
): RuntimeFault {
  return fault(
    "TSR003",
    `Only objects, speakers, camera views, and handles for timers, media, and messages have assignable properties, but ${label === null ? "this" : `'${label}'`} is ${describeShownValue(value)}.`,
    span,
  );
}

/** `TSR061` for `key`, which a dict the source spells `dictLabel` lacks, the key written `keyLabel` (`missingKeyMessage`). */
export function missingKeyValue(
  key: string,
  dictLabel: string | null,
  keyLabel: string | null,
  span: SourceSpan,
  read = false,
): RuntimeFault {
  return fault(
    "TSR061",
    missingKeyMessage(quotedText(messageText(key)), dictLabel, keyLabel, read),
    span,
  );
}

/** `TSR017` for the property `name`, which an object the source spells `label`, with properties `names`, lacks. */
export function missingObjectProperty(
  label: string | null,
  name: string,
  names: readonly string[],
  span: SourceSpan,
): RuntimeFault {
  return fault("TSR017", missingPropertyMessage(label, name, names), span);
}

/**
 * What the property `name` of a list or set reads: its length, or the element a property gives, which an empty one
 * lacks (`emptyCollection`); `TSR017` for another name.
 */
export function collectionProperty(
  kind: "list" | "set",
  name: string,
  span: SourceSpan,
): "length" | ElementProperty {
  const property = listProperty(name);
  if (property?.gives === "length") return "length";
  // EVIDENCE: invariant: the properties that give an element are the names of `ElementProperty`.
  const element = property?.gives === "element" ? (name as ElementProperty) : undefined;
  if (element === undefined) throw fault("TSR017", missingListPropertyMessage(kind, name), span);
  return element;
}

/** The fault of the element `name` of an empty list or set, which the source spells `label`. */
export function emptyCollection(
  name: ElementProperty,
  kind: "list" | "set",
  label: string | null,
  span: SourceSpan,
): RuntimeFault {
  const failure = emptyListPropertyFailure(name, kind, label);
  return fault(failure.code, failure.message, span);
}

/**
 * The property `name` of `value`, a value that holds no others and reads no session state, which the source spells
 * `owner.label`.
 */
export function leafProperty(
  value: SerializableRuntimeValue,
  name: string,
  owner: LabelSource,
  span: SourceSpan,
): SerializableRuntimeValue {
  if (isCalendarDuration(value)) {
    const property = calendarDurationProperty(value, name);
    if (property === undefined) throw fault("TSR017", calendarDurationPropertyMessage(name), span);
    return property;
  }
  if (isDuration(value)) throw fault("TSR017", durationPropertyMessage(name), span);
  if (isAngle(value)) throw fault("TSR017", anglePropertyMessage(name), span);
  if (isTemporal(value)) {
    const property = temporalProperty(value, name);
    if (property === undefined)
      throw fault("TSR017", missingTemporalMember(value, name, "property", owner.label), span);
    return property;
  }
  throw fault("TSR017", missingMemberMessage(value, name, "property"), span);
}

type SourceSpan = RichSourceSpan | PlanSourceLocation;
