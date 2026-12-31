import { formatAngle } from "../../angle.js";
import { formatDuration } from "../../duration.js";
import type { PlanSourceLocation } from "../../plan/model.js";
import type { SourceSpan as RichSourceSpan } from "../../source.js";
import {
  formatIsoDate,
  formatIsoTime,
  formatIsoTimestamp,
  localFields,
  presentDate,
  presentDateTime,
  presentTime,
  type TemporalContext,
} from "../../temporal.js";
import { fault } from "../errors.js";
import type { NativeLeaf, NativeListView, NativeView } from "../native/values/native-value.js";
import { checkTextLength, textLengthLimit, textTooLong } from "./text-length.js";
import type {
  SerializableRuntimeScalar,
  SerializableMediaHandle,
  SerializablePermanentButtonHandle,
  SerializableCameraViewHandle,
  SerializableRuntimeTemporal,
  SerializableRuntimeValue,
  SerializableRegex,
  SerializableScriptReference,
  SerializableTimerHandle,
} from "../../values/value-shapes.js";
import {
  isAngle,
  isAnyDuration,
  isList,
  isMediaHandle,
  isMessageHandle,
  isPermanentButton,
  isCameraView,
  isObject,
  isRange,
  isRegex,
  isScriptReference,
  isSet,
  isSpeakerReference,
  isTemporal,
  isTimerHandle,
} from "../../values/value-predicates.js";
import {
  emptyInterpolatedListMessage,
  INTERPOLATED_LIST_MESSAGE,
  interpolatedDictMessage,
  interpolationMessage,
  joinElementMessage,
} from "../../shown-text-rules.js";
import {
  describeValue,
  VALUE_KINDS,
  valueKindOf,
  type ValueKind,
} from "../../values/value-kinds.js";

type SourceSpan = RichSourceSpan | PlanSourceLocation;

type TextValue = SerializableRuntimeValue | NativeView;
export type TextLeaf = SerializableRuntimeScalar | NativeLeaf;

function isArrayValue(value: TextValue): value is NativeListView {
  return Array.isArray(value);
}

function isLeaf(value: TextValue): value is TextLeaf {
  return (
    typeof value !== "object" ||
    value === null ||
    (!isArrayValue(value) &&
      value.kind !== "list" &&
      value.kind !== "set" &&
      value.kind !== "dict" &&
      value.kind !== "object")
  );
}

function textKind(value: TextValue): ValueKind {
  return isLeaf(value) ? valueKindOf(value) : isArrayValue(value) ? "list" : value.kind;
}

/**
 * Scalar visible text: strings, finite numbers, booleans, `null`, durations, angles, date and time values, script
 * references, and regexes. Dates and times use the player's numeric presentation from `context`, and an absolute date and time shows
 * as the local date and time it is.
 */
export function visibleText(
  value: SerializableRuntimeValue,
  span: SourceSpan,
  context: TemporalContext,
): string {
  return isTemporal(value) ? temporalText(value, span, context) : plainScalarText(value, span);
}

function temporalText(
  value: SerializableRuntimeTemporal,
  span: SourceSpan,
  context: TemporalContext,
): string {
  switch (value.kind) {
    case "date":
      return presentDate(context.presentation, value);
    case "time":
      return presentTime(context.presentation, value);
    case "datetime":
      return presentDateTime(context.presentation, value);
    case "absoluteDateTime": {
      const local = localFields(context.zone, value.epochMilliseconds);
      if (!local.ok)
        throw fault(
          "TSR063",
          `This absolute date and time cannot be shown as local time: ${local.reason}. Show it with toISO() instead.`,
          span,
        );
      return presentDateTime(context.presentation, local.value);
    }
  }
}

/** The fixed notation of a date or time value inside a collection, such as `<date 2026-10-04>`. */
function temporalNotation(value: SerializableRuntimeTemporal): string {
  switch (value.kind) {
    case "date":
      return `<date ${formatIsoDate(value)}>`;
    case "time":
      return `<time ${formatIsoTime(value)}>`;
    case "datetime":
      return `<datetime ${formatIsoDate(value)} ${formatIsoTime(value)}>`;
    case "absoluteDateTime":
      return `<absoluteDateTime ${formatIsoTimestamp(value.epochMilliseconds)}>`;
  }
}

function plainScalarText(value: SerializableRuntimeValue, span: SourceSpan): string {
  if (typeof value === "string") return value;
  if (isFiniteNumber(value)) return String(Object.is(value, -0) ? 0 : value);
  if (typeof value === "boolean") return value ? "true" : "false";
  if (value === null) return "null";
  if (isAnyDuration(value)) return formatDuration(value);
  if (isAngle(value)) return formatAngle(value);
  if (isScriptReference(value)) return scriptNotation(value, span);
  if (isRegex(value)) return regexNotation(value, span);
  throw fault(
    "TSR021",
    `${describeValue(value).replace(/^a/u, "A")} cannot be shown as text here.${isObject(value) ? " Show one of its properties instead." : isSet(value) ? " Show its elements with toList().join() instead." : ""}`,
    span,
  );
}

/**
 * A script reference as the call that makes it: `script("rooms/hall.tease")`. A `limit` cuts its path before it is
 * quoted. Notation longer than any text can be fails with `TSR084` for `script(…)`.
 */
function scriptNotation(
  value: SerializableScriptReference,
  span: SourceSpan,
  limit = Infinity,
): string {
  return quotedTextWithin("script(", prefix(value.path, limit), ")", "script(…)", span);
}

/**
 * A regex as its literal: `/\d+/i`. A `limit` cuts its pattern. Notation longer than any text can be fails with
 * `TSR084` for `/…/`.
 */
function regexNotation(value: SerializableRegex, span: SourceSpan, limit = Infinity): string {
  const source = prefix(value.source, limit);
  checkTextLength(source.length + value.flags.length + 2, "/…/", span);
  return `/${source}/${value.flags}`;
}

function prefix(text: string, limit: number): string {
  return text.length > limit ? text.slice(0, limit) : text;
}

/** How the source spells a value, `null` where it spells none: read only for a failure's message. */
export interface LabelSource {
  readonly label: string | null;
}

/** A template part as its text rule reads it: how the source spells it (`planLabel`), and a list element's draw. */
export interface InterpolationPart extends LabelSource {
  pick(items: readonly TextLeaf[]): TextLeaf;
}

/**
 * `${...}` text of `value`, a part at `span` (its label read only for a dict's or an empty list's message). A list
 * shows one element, the one `part.pick` draws from its elements, again at every evaluation.
 */
export function interpolationTextOf(
  value: TextValue,
  part: InterpolationPart,
  span: SourceSpan,
  context: TemporalContext,
): string {
  if (isLeaf(value)) {
    if (!isVisibleScalar(value))
      throw fault("TSV042", interpolationMessage(valueKindOf(value)), span);
    return visibleText(value, span, context);
  }
  if (!isArrayValue(value) && value.kind === "dict")
    throw fault("TSV042", interpolatedDictMessage(part.label), span);
  const items: readonly TextValue[] | null = isArrayValue(value)
    ? value
    : value.kind === "list"
      ? value.items
      : null;
  if (items === null) throw fault("TSV042", interpolationMessage(textKind(value)), span);
  if (items.length === 0) throw fault("TSV042", emptyInterpolatedListMessage(part.label), span);
  if (!items.every((item): item is TextLeaf => isLeaf(item) && isVisibleScalar(item)))
    throw fault("TSV042", INTERPOLATED_LIST_MESSAGE, span);
  return visibleText(part.pick(items), span, context);
}

/** Whether `visibleText` accepts the value: one of a kind that is `shown`, and a finite number. */
export function isVisibleScalar(value: SerializableRuntimeValue): boolean {
  return typeof value === "number"
    ? Number.isFinite(value)
    : VALUE_KINDS[valueKindOf(value)].shown !== null;
}

/** An element as `join` shows it: a value `visibleText` shows, and otherwise a failure. */
export function joinedText(item: TextValue, span: SourceSpan, context: TemporalContext): string {
  if (!isLeaf(item) || !isVisibleScalar(item))
    throw fault("TSV042", joinElementMessage(textKind(item)), span);
  return visibleText(item, span, context);
}

/** Text of a field such as a button label or an input hint. Only `${...}` selects from a list. */
export function fieldText(
  value: SerializableRuntimeValue,
  span: SourceSpan,
  context: TemporalContext,
): string {
  if (isList(value))
    throw fault(
      "TSR021",
      'A list cannot be used as this text. Select one element with "${list}" or list.random().',
      span,
    );
  return visibleText(value, span, context);
}

/**
 * Code-like notation of any value, as `say` shows a value that is not a scalar: `["pet", 2.5, { name: "Bo" }]`,
 * `dict{ "collar": "leather" }`, `1..=5`, or `<speaker mistress>`. Nested text and dict keys are quoted with the
 * string-literal escapes, other scalars use `visibleText`, and `handleNotation` describes a handle from its current
 * state. Notation longer than any text can be fails with `TSR084` for `operation` as soon as it is.
 */
export function valueNotation(
  value: TextValue,
  span: SourceSpan,
  handleNotation: (
    handle:
      | SerializableTimerHandle
      | SerializableMediaHandle
      | SerializablePermanentButtonHandle
      | SerializableCameraViewHandle,
  ) => string,
  operation: string,
): string {
  return writeNotation(value, span, handleNotation, Infinity, operation).text;
}

/**
 * At most `limit` characters of `valueNotation`, written only as far as the limit, so that a large value is never
 * materialized whole. `truncated` tells whether notation was cut off.
 */
export function valueNotationPrefix(
  value: SerializableRuntimeValue,
  span: SourceSpan,
  handleNotation: Parameters<typeof valueNotation>[2],
  limit: number,
): { readonly text: string; readonly truncated: boolean } {
  return writeNotation(value, span, handleNotation, limit, null);
}

/** Work of `writeNotation`: text, a value, or the next of a collection's members, written one at a time. */
type NotationWork =
  | { readonly text: string }
  | { readonly value: TextValue }
  | { readonly items: Iterator<TextValue>; first: boolean }
  | { readonly properties: readonly { name: string; value: TextValue }[]; index: number }
  | { readonly entries: readonly { key: string; value: TextValue }[]; index: number };

function writeNotation(
  value: TextValue,
  span: SourceSpan,
  handleNotation: Parameters<typeof valueNotation>[2],
  limit: number,
  /** Without a limit, the operation that fails when the notation gets longer than any text can be. */
  operation: string | null,
): { readonly text: string; readonly truncated: boolean } {
  const output: string[] = [];
  let length = 0;
  // The whole notation is not known before it is written, so only that it is too long is.
  const tooLong = (added: number) => {
    if (operation !== null && length + added > textLengthLimit())
      throw textTooLong(operation, span, null);
  };
  // A text cut to the limit and quoted. Quoting adds two quotes and at most one escape for each character, so only a
  // text that could be too long is measured first.
  const quoted = (text: string) => {
    if (operation !== null && text.length * 2 + 2 > textLengthLimit() - length)
      tooLong(quotedLength(text));
    return quotedText(prefix(text, limit));
  };
  // Members are taken one at a time, so a limit stops a large collection after the members it writes.
  const work: NotationWork[] = [{ value }];
  while (work.length > 0) {
    if (length >= limit) {
      const text = output.join("");
      return { text: text.slice(0, limit), truncated: true };
    }
    const next = work.pop()!;
    if ("text" in next) {
      tooLong(next.text.length);
      output.push(next.text);
      length += next.text.length;
      continue;
    }
    if ("items" in next) {
      const item = next.items.next();
      if (item.done) continue;
      work.push(next, { value: item.value });
      if (!next.first) work.push({ text: ", " });
      next.first = false;
      continue;
    }
    if ("properties" in next) {
      if (next.index === next.properties.length) continue;
      const property = next.properties[next.index]!;
      next.index += 1;
      // Whether to quote depends on the whole name; it is cut to the limit before it is written.
      const name = /^[A-Za-z_][A-Za-z0-9_]*$/u.test(property.name)
        ? prefix(property.name, limit)
        : quoted(property.name);
      work.push(
        next,
        { value: property.value },
        { text: `${next.index > 1 ? ", " : ""}${name}: ` },
      );
      continue;
    }
    if ("entries" in next) {
      if (next.index === next.entries.length) continue;
      const entry = next.entries[next.index]!;
      next.index += 1;
      work.push(
        next,
        { value: entry.value },
        { text: `${next.index > 1 ? ", " : ""}${quoted(entry.key)}: ` },
      );
      continue;
    }
    const current = next.value;
    const before = output.length;
    if (typeof current === "string")
      // A long text is cut before it is quoted; the closing quote then marks no end.
      output.push(quoted(current));
    else if (!isLeaf(current)) {
      // Keep canonical arrays as they are. A native map gives only this level's names and borrowed values.
      if (!isArrayValue(current) && current.kind === "object") {
        const properties = Array.isArray(current.properties)
          ? current.properties
          : Array.from(current.properties, ([name, value]) => ({ name, value }));
        if (properties.length === 0) output.push("{}");
        else work.push({ text: " }" }, { properties, index: 0 }, { text: "{ " });
      } else if (!isArrayValue(current) && current.kind === "dict") {
        const entries = Array.isArray(current.entries)
          ? current.entries
          : Array.from(current.entries, ([key, value]) => ({ key, value }));
        if (entries.length === 0) output.push("dict{}");
        else work.push({ text: " }" }, { entries, index: 0 }, { text: "dict{ " });
      } else {
        const items = "items" in current ? current.items : current;
        work.push({ text: "]" }, { items: items[Symbol.iterator](), first: true }, { text: "[" });
      }
    } else if (isRange(current))
      output.push(
        `${plainScalarText(current.start, span)}${current.inclusive ? "..=" : ".."}${plainScalarText(current.end, span)}`,
      );
    else if (isSpeakerReference(current))
      output.push(`<speaker ${prefix(current.identifier, limit)}>`);
    // A message handle shows its identity, not its text, so a message never shows another one within it.
    else if (isMessageHandle(current)) output.push(`<message ${current.messageId}>`);
    else if (
      isTimerHandle(current) ||
      isMediaHandle(current) ||
      isPermanentButton(current) ||
      isCameraView(current)
    )
      output.push(handleNotation(current));
    else if (isTemporal(current)) output.push(temporalNotation(current));
    else if (isScriptReference(current)) output.push(scriptNotation(current, span, limit));
    else if (isRegex(current)) output.push(regexNotation(current, span, limit));
    else output.push(plainScalarText(current, span));
    for (let index = before; index < output.length; index += 1) {
      tooLong(output[index]!.length);
      length += output[index]!.length;
    }
  }
  const text = output.join("");
  return length > limit
    ? { text: text.slice(0, limit), truncated: true }
    : { text, truncated: false };
}

/**
 * `text` quoted with `before` and `after` around it, or `TSR084` for `operation` when that would be longer than any text
 * can be.
 */
export function quotedTextWithin(
  before: string,
  text: string,
  after: string,
  operation: string,
  span: SourceSpan,
): string {
  // Quoting adds two quotes and at most one escape for each character, so only a text that could get too long is
  // measured.
  const around = before.length + after.length;
  if (text.length * 2 + 2 + around > textLengthLimit())
    checkTextLength(quotedLength(text) + around, operation, span);
  return `${before}${quotedText(text)}${after}`;
}

/** The length of `quotedText(text)`, found without writing it: each character it escapes adds one. */
function quotedLength(text: string): number {
  let length = text.length + 2;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    // Backslash, quote, line feed, carriage return, tab, and a `$` before `{`.
    if (
      code === 0x5c ||
      code === 0x22 ||
      code === 0x0a ||
      code === 0x0d ||
      code === 0x09 ||
      (code === 0x24 && text.charCodeAt(index + 1) === 0x7b)
    )
      length += 1;
  }
  return length;
}

/** A double-quoted string literal with the TeaseScript escapes, including `\${`. */
export function quotedText(text: string): string {
  const escaped = text.replace(/[\\"\n\r\t]|\$(?=\{)/gu, (character) =>
    character === "\n"
      ? "\\n"
      : character === "\r"
        ? "\\r"
        : character === "\t"
          ? "\\t"
          : `\\${character}`,
  );
  return `"${escaped}"`;
}

function isFiniteNumber(value: SerializableRuntimeValue): value is number {
  return typeof value === "number" && Number.isFinite(value);
}
