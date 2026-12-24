import {
  ARGUMENT_KIND_RULES,
  argumentKindFits,
  argumentKindMessage,
  type ArgumentPart,
  type ArgumentKindRule,
} from "../../../argument-kind-rules.js";
import { booleansLengthProblem, EMPTY_FORM_MESSAGE } from "../../../ask-options.js";
import { normalizeOpaqueColor } from "../../../color.js";
import {
  type Conversion,
  CONVERSIONS,
  conversionTo,
  numberFromText,
} from "../../../conversions.js";
import { isTimeoutLength, timeoutLengthMessage } from "../../../delay-rules.js";
import {
  isBlankTextAnswer,
  numberAnswerText,
  temporalAnswer,
  temporalAnswerText,
} from "../../../interaction-answers.js";
import {
  interactionStringFits,
  MAX_INTERACTION_OPTION_ENTRIES,
  MAX_INTERACTION_STRING_UTF8_BYTES,
} from "../../../interaction-limits.js";
import { nearestName } from "../../../nearest-name.js";
import type {
  FormField,
  FormFieldKind,
  FormScalarField,
  FormUi,
  InteractionAccessibleName,
  InteractionChoiceOption,
  PlanSourceLocation,
  PreparedFormShape,
  TypePlan,
} from "../../../plan/model.js";
import type { SourceSpan as RichSourceSpan } from "../../../source.js";
import { formatIsoTimestamp, type TemporalContext } from "../../../temporal.js";
import { expandChoiceOptions } from "../choice-options.js";
import { internalFault, RuntimeFault } from "../../errors.js";
import { getSerializableProperty, serializableEquals } from "../../values/serializable-values.js";
import type {
  SerializableRuntimeObject,
  SerializableRuntimeValue,
} from "../../../values/value-shapes.js";
import {
  isAbsoluteDateTime,
  isAnyDuration,
  isCalendarDuration,
  isDate,
  isDateTime,
  isDict,
  isList,
  isObject,
  isTime,
} from "../../../values/value-predicates.js";
import { fieldText } from "../../values/value-text.js";
import { exactDurationMilliseconds } from "../../values/temporal-operations.js";
import {
  describeShownValue,
  describeType,
  matchesValueType,
  shownChoice,
} from "../../values/value-types.js";
import { escapedMarkupLength, escapeMarkup } from "../../../message-markup.js";
import { checkTextLength, MAX_TEXT_LENGTH, messageText } from "../../values/text-length.js";
import {
  FORM_FIELD_KINDS,
  FORM_FIELD_PROPERTIES,
  FORM_FIELD_PROPERTIES_TEXT,
  isFormFieldKind,
} from "../../../form-fields.js";
import type { RuntimeFormStateSnapshot, RuntimeFormValue } from "../model.js";
import { describeValue, valueKindOf } from "../../../values/value-kinds.js";
import { copySpan } from "../../../plan/source-location.js";
import { cycleValueKind, withinBounds, boundsText } from "./shared-helpers.js";
import { literalMarkup } from "../../expression-rules/speakers.js";

type SourceSpan = RichSourceSpan | PlanSourceLocation;

const DEFAULT_SUBMIT_TEXT = "OK";
const BACKGROUND_RULE = 'must be an opaque CSS colour, such as "#336699"';
const LISTED_OPTIONS = 10;

function fault(message: string, span: SourceSpan): RuntimeFault {
  return new RuntimeFault("TSR052", message, copySpan(span));
}

/** How a message names a field, whose id may be a dict key of any length. */
function fieldName(id: string): string {
  return `askForm field '${messageText(id)}'`;
}

function typedField(kind: FormFieldKind): string {
  return `${kind === "integer" ? "an" : "a"} ${kind} field`;
}

/** `value` as the text `rule` takes (V30 §20), shown as a field shows it; a value of another kind fails (#5749). */
function argumentText(
  rule: ArgumentKindRule,
  value: SerializableRuntimeValue,
  context: TemporalContext,
  span: SourceSpan,
  part: ArgumentPart = "this",
): string {
  if (!argumentKindFits(rule, valueKindOf(value), part))
    throw fault(argumentKindMessage(rule, [valueKindOf(value)], part), span);
  return fieldText(value, span, context);
}

/**
 * A form as it opens: its definition, the starting answers, and the prose the asking speaker says as it opens: a line
 * `<label>: <description>` for each field with a description, then the outro, or `null` without either.
 */
export interface MaterializedForm {
  readonly ui: FormUi;
  readonly state: RuntimeFormStateSnapshot;
  readonly prose: string | null;
}

/**
 * Builds a form from its prepared request (V30 §20): `fields`, an object or dict of starting values and field
 * descriptors, or for `askBooleans` its parallel `texts` and `defaults` (its `prefill:`), and the optional `hint`,
 * `outro`, `submit` and `cancel`. An invalid field fails, mostly with `TSR052`, and a message that names it.
 */
export function materializeForm(
  request: SerializableRuntimeValue,
  prepared: PreparedFormShape,
  accessibleName: InteractionAccessibleName,
  context: TemporalContext,
  span: SourceSpan,
): MaterializedForm {
  if (!isObject(request))
    throw fault(internalFault("The prepared askForm request is malformed."), span);
  let fieldsValue: SerializableRuntimeValue | undefined;
  let texts: SerializableRuntimeValue | undefined;
  let defaults: SerializableRuntimeValue | undefined;
  let hint: string | null = null;
  let outro: string | null = null;
  let submit: FormUi["submit"] = { text: DEFAULT_SUBMIT_TEXT };
  let cancel: FormUi["cancel"] = null;
  let timeoutValue: SerializableRuntimeValue | undefined;
  let onTimeout: SerializableRuntimeValue | undefined;
  for (const { name, value } of request.properties) {
    if (name === "message") continue;
    if (name === "fields") fieldsValue = value;
    else if (name === "texts") texts = value;
    else if (name === "defaults") defaults = value;
    else if (name === "hint") hint = fieldText(value, span, context);
    else if (name === "outro")
      outro = argumentText(ARGUMENT_KIND_RULES["askForm.outro"], value, context, span);
    else if (name === "submit")
      submit = formButton(
        "askForm submit",
        ARGUMENT_KIND_RULES["askForm.submit"],
        value,
        context,
        span,
      );
    else if (name === "cancel")
      cancel = formButton(
        prepared.kind === "booleanList" ? "askBooleans cancel" : "askForm cancel",
        prepared.kind === "booleanList"
          ? ARGUMENT_KIND_RULES["askBooleans.cancel"]
          : ARGUMENT_KIND_RULES["askForm.cancel"],
        value,
        context,
        span,
      );
    else if (name === "timeout") timeoutValue = value;
    else if (name === "onTimeout") onTimeout = value;
    else throw fault(internalFault("The prepared askForm request is malformed."), span);
  }

  const fields: FormField[] = [];
  const values: RuntimeFormValue[] = [];
  const descriptions: { readonly label: string; readonly description: string }[] = [];
  // The length of the description lines, without the line breaks between them, counted as they are added.
  let described = 0;
  // Fields and their options share the interaction's entry limit, checked as each field is added.
  let entries = 0;
  const add = (field: FormField, value: RuntimeFormValue) => {
    entries +=
      1 + (field.kind === "boolean" || field.kind === "cycle" ? (field.options?.length ?? 0) : 0);
    if (entries > MAX_INTERACTION_OPTION_ENTRIES)
      throw fault(
        `A form can have at most ${MAX_INTERACTION_OPTION_ENTRIES} fields and options together.`,
        span,
      );
    fields.push(field);
    values.push(value);
  };
  let shape: FormUi["shape"] = "booleanList";
  if (prepared.kind === "booleanList") {
    if (texts === undefined || defaults === undefined || fieldsValue !== undefined)
      throw fault(internalFault("The prepared askForm request is malformed."), span);
    for (const [rule, value] of [
      [ARGUMENT_KIND_RULES["askBooleans.texts"], texts],
      [ARGUMENT_KIND_RULES["askBooleans.prefill"], defaults],
    ] as const)
      if (!argumentKindFits(rule, valueKindOf(value)))
        throw fault(argumentKindMessage(rule, [valueKindOf(value)]), span);
    if (!isList(texts) || !isList(defaults))
      throw fault(internalFault("The prepared askForm request is malformed."), span);
    const lengths = booleansLengthProblem(texts.items.length, defaults.items.length);
    if (lengths?.kind === "unequal")
      throw new RuntimeFault("TSR058", lengths.message, copySpan(span));
    texts.items.forEach((text, index) => {
      const shown = argumentText(
        ARGUMENT_KIND_RULES["askBooleans.texts"],
        text,
        context,
        span,
        "element",
      );
      const start = defaults.items[index]!;
      if (typeof start !== "boolean")
        throw fault(
          `askBooleans prefill ${index} (${JSON.stringify(messageText(shown))}): takes true or false, not ${describeValue(start)}.`,
          span,
        );
      add({ id: String(index), text: shown, kind: "boolean", options: null }, start);
    });
  } else {
    if (fieldsValue === undefined || texts !== undefined || defaults !== undefined)
      throw fault(internalFault("The prepared askForm request is malformed."), span);
    // An unknown form takes the shape of its fields.
    const written =
      prepared.kind !== "dict" && isObject(fieldsValue)
        ? fieldsValue.properties.map(({ name, value }) => ({ id: name, value }))
        : prepared.kind !== "object" && isDict(fieldsValue)
          ? fieldsValue.entries.map(({ key, value }) => ({ id: key, value }))
          : undefined;
    if (written === undefined)
      throw fault(
        `askForm fields: must be ${prepared.kind === "object" ? "an object" : prepared.kind === "dict" ? "a dict" : "an object or a dict"} of fields, not ${describeValue(fieldsValue)}.`,
        span,
      );
    shape = isObject(fieldsValue) ? "object" : "dict";
    const numericKinds = new Map(
      prepared.kind === "object"
        ? prepared.numericKinds.map((entry) => [entry.name, entry.numericKind] as const)
        : [],
    );
    for (const { id, value } of written) {
      const numericKind =
        prepared.kind === "dict" ? prepared.numericKind : (numericKinds.get(id) ?? null);
      const field = fieldWithContext(id, () =>
        materializeField(id, value, numericKind, context, span),
      );
      add(field.field, field.value);
      // The label is shown as written; the description is said as `say` says its value.
      if (field.description !== null) {
        // Escaping puts a backslash before some characters, so only a label that could get too long is measured first.
        if (field.field.text.length * 2 > MAX_TEXT_LENGTH)
          checkTextLength(escapedMarkupLength(field.field.text), "askForm", span);
        const label = escapeMarkup(field.field.text);
        descriptions.push({ label, description: field.description });
        described += label.length + 2 + field.description.length;
      }
    }
  }
  if (fields.length === 0) throw fault(EMPTY_FORM_MESSAGE, span);
  const mismatch = formAnswerMismatch(fields, prepared);
  if (mismatch !== null)
    throw new RuntimeFault(
      "TSR058",
      `${fieldName(mismatch.field.id)} was checked to answer ${describeType(mismatch.type)}, but it can answer ${describeValue(mismatch.answer)}. Write type: where the field's starting object is created, so the compiler sees its kind.`,
      copySpan(span),
    );
  const timeout = formTimeout(timeoutValue, onTimeout, span);
  // Submitting at the time limit returns the answers as they stand, so every field needs one from the start.
  if (timeout?.onTimeout === "submit") {
    const unset = fields.find((_field, index) => values[index] === null);
    if (unset !== undefined)
      throw fault(
        `${fieldName(unset.id)}: onTimeout: "submit" needs a value in every field, but it has none.`,
        span,
      );
  }
  // Each description is `<label>: <description>` on a line of its own, and the outro follows after a blank line.
  const lines = described + Math.max(0, descriptions.length - 1);
  checkTextLength(lines + (outro ? outro.length + (lines > 0 ? 2 : 0) : 0), "askForm", span);
  const prose = [
    descriptions.map(({ label, description }) => `${label}: ${description}`).join("\n"),
    outro ?? "",
  ]
    .filter((part) => part !== "")
    .join("\n\n");
  return {
    ui: { kind: "form", shape, fields, hint, submit, cancel, timeout, accessibleName },
    state: { values, editor: null },
    prose: prose === "" ? null : prose,
  };
}

/**
 * The first field that can answer outside the type the compiler gave it, with that answer, or `null`. Each kind is
 * checked by its possible answers: a toggle's two states, each option of a cycle, a value of its kind for a typed
 * field, and `null` for an optional one. The compiler infers what a computed descriptor shows, which a value may not
 * keep, so this check keeps every answer within its checked type.
 */
function formAnswerMismatch(
  fields: readonly FormField[],
  prepared: PreparedFormShape,
): {
  readonly field: FormField;
  readonly type: TypePlan;
  readonly answer: SerializableRuntimeValue;
} | null {
  const answers =
    prepared.kind === "object"
      ? new Map(prepared.answers.map((answer) => [answer.name, answer.type] as const))
      : null;
  for (const field of fields) {
    const type =
      prepared.kind === "dict"
        ? prepared.answer
        : prepared.kind === "object"
          ? (answers!.get(field.id) ?? null)
          : null;
    if (type === null) continue;
    const answer = possibleFormAnswers(field).find((value) => !matchesValueType(value, type));
    if (answer !== undefined) return { field, type, answer };
  }
  return null;
}

function possibleFormAnswers(field: FormField): readonly SerializableRuntimeValue[] {
  if (field.kind === "boolean") return [false, true];
  if (field.kind === "cycle") return field.options.map((option) => option.value);
  const sample: SerializableRuntimeValue =
    field.kind === "integer"
      ? 0
      : field.kind === "number"
        ? 0.5
        : field.kind === "text"
          ? "text"
          : temporalAnswer(field.kind, SAMPLE_TEMPORAL_TEXT[field.kind])!;
  return field.optional ? [sample, null] : [sample];
}

const SAMPLE_TEMPORAL_TEXT = {
  date: "2000-01-01",
  time: "00:00",
  datetime: "2000-01-01T00:00",
} as const;

/**
 * A form's time limit: `timeout:`, an elapsed duration greater than zero, with `onTimeout:` `"submit"` or `"cancel"`;
 * each needs the other.
 */
function formTimeout(
  value: SerializableRuntimeValue | undefined,
  onTimeout: SerializableRuntimeValue | undefined,
  span: SourceSpan,
): FormUi["timeout"] {
  if (value === undefined && onTimeout === undefined) return null;
  if (onTimeout !== "submit" && onTimeout !== "cancel")
    throw fault(
      `askForm onTimeout: takes "submit" or "cancel", ${onTimeout === undefined ? "and timeout: needs it" : `but this is ${describeShownValue(onTimeout)}`}.`,
      span,
    );
  if (value === undefined)
    throw fault("askForm onTimeout: needs timeout:, such as 'timeout: 30 s'.", span);
  // A calendar duration has no fixed length.
  const milliseconds = isAnyDuration(value)
    ? exactDurationMilliseconds(value, "An askForm timeout", span)
    : Number.NaN;
  if (!isTimeoutLength(milliseconds))
    throw fault(
      typeof value === "number"
        ? `An askForm timeout is a duration, but this is ${describeShownValue(value)}. Give the number a unit, such as '${describeShownValue(value)} s'.`
        : timeoutLengthMessage("askForm", describeShownValue(value)),
      span,
    );
  return { milliseconds, onTimeout };
}

/** Names the field in a failure of its text or options, such as an invalid colour. */
function fieldWithContext<T>(id: string, build: () => T): T {
  try {
    return build();
  } catch (error) {
    const prefix = `${fieldName(id)}: `;
    if (!(error instanceof RuntimeFault) || error.message.startsWith(prefix)) throw error;
    throw new RuntimeFault(error.code, `${prefix}${error.message}`, error.span);
  }
}

function materializeField(
  id: string,
  raw: SerializableRuntimeValue,
  numericKind: "integer" | "number" | null,
  context: TemporalContext,
  span: SourceSpan,
  /** The type to read the field with instead of its written one. */
  type?: FormFieldKind,
): {
  readonly field: FormField;
  readonly value: RuntimeFormValue;
  readonly description: string | null;
} {
  const problem = (message: string) => fault(`${fieldName(id)}: ${message}`, span);
  const descriptor: SerializableRuntimeObject | null = isObject(raw) ? raw : null;
  const unknown = descriptor?.properties.find(
    (property) => !FORM_FIELD_PROPERTIES.includes(property.name),
  );
  if (unknown !== undefined)
    throw problem(`unknown property '${messageText(unknown.name)}'. ${FORM_FIELD_PROPERTIES_TEXT}`);
  const read = (name: string): SerializableRuntimeValue | undefined =>
    descriptor === null ? undefined : getSerializableProperty(descriptor, name);
  const start = descriptor !== null ? read("value") : isList(raw) ? undefined : raw;
  const typeValue = type ?? read("type");
  const options = descriptor === null ? (isList(raw) ? raw : undefined) : read("options");

  let kind: FormFieldKind;
  if (typeValue !== undefined) {
    if (!isFormFieldKind(typeValue))
      throw problem(
        typeof typeValue === "string"
          ? unknownFormTypeMessage(typeValue, (meant) =>
              opens(() => materializeField(id, raw, numericKind, context, span, meant)),
            )
          : `type: must be text such as "integer", not ${describeShownValue(typeValue)}.`,
      );
    kind = typeValue;
  } else if (options !== undefined) kind = typeof start === "boolean" ? "boolean" : "cycle";
  else if (start === undefined || start === null)
    throw problem('add a type, such as type: "integer", because it has no value to infer it from.');
  else if (typeof start === "boolean") kind = "boolean";
  else if (typeof start === "string") kind = "text";
  else if (typeof start === "number") {
    if (numericKind === null)
      throw problem('add type: "integer" or type: "number" for its number.');
    kind = numericKind;
  } else if (isDate(start)) kind = "date";
  else if (isTime(start)) kind = "time";
  else if (isDateTime(start)) kind = "datetime";
  else throw problem(`a field cannot start as ${describeValue(start)}.`);

  const textValue = read("text");
  const text = textValue === undefined ? id : fieldText(textValue, span, context);
  const backgroundValue = read("background");
  let background: string | undefined;
  if (backgroundValue !== undefined) {
    const normalized = normalizeOpaqueColor(backgroundValue);
    if (normalized === null)
      throw problem(
        `background: ${BACKGROUND_RULE}, but this is ${describeShownValue(backgroundValue)}.`,
      );
    background = normalized;
  }
  const base = { id, text, ...(background === undefined ? {} : { background }) };
  const descriptionValue = read("description");
  let description: string | null = null;
  if (descriptionValue !== undefined) {
    const shown = fieldText(descriptionValue, span, context);
    description = typeof descriptionValue === "string" ? shown : literalMarkup(shown);
  }

  if (kind === "boolean" || kind === "cycle") {
    for (const name of ["optional", "min", "max", "hint"])
      if (read(name) !== undefined)
        throw problem(
          `${name}: is for fields typed in the composer, not ${kind === "boolean" ? "a toggle" : "a cycle"}.`,
        );
    const buttons =
      options === undefined
        ? null
        : isList(options) && options.items.length > 0
          ? expandChoiceOptions([options], [null], context, span)
          : null;
    if (options !== undefined && buttons === null)
      throw problem(
        `options: must be a list with at least one option, not ${isList(options) ? "an empty list" : describeShownValue(options)}.`,
      );
    if (kind === "boolean") {
      if (start !== undefined && typeof start !== "boolean")
        throw problem(`a toggle starts true or false, not ${describeShownValue(start)}.`);
      if (
        buttons !== null &&
        !(
          buttons.length === 2 &&
          buttons.some((option) => option.value === false) &&
          buttons.some((option) => option.value === true)
        )
      )
        throw problem("a toggle's options are one with value: false and one with value: true.");
      return { field: { ...base, kind, options: buttons }, value: start ?? false, description };
    }
    if (buttons === null) throw problem("a cycle needs options:.");
    const valueKind = cycleValueKind(buttons[0]!.value);
    if (buttons.some((option) => option.value === null))
      throw problem("each cycle option needs a value other than null.");
    const other = buttons.find((option) => cycleValueKind(option.value) !== valueKind);
    if (other !== undefined)
      throw problem(
        `the options of a cycle must all have the same type, but these hold ${describeValue(buttons[0]!.value)} and ${describeValue(other.value)}.`,
      );
    const index =
      start === undefined
        ? 0
        : buttons.findIndex((option) => serializableEquals(option.value, start));
    if (index === -1) throw problem(notAnOptionMessage(start!, buttons));
    return { field: { ...base, kind, options: buttons }, value: index, description };
  }

  if (options !== undefined)
    throw problem(`options: is for a toggle or a cycle, not ${typedField(kind)}.`);
  const optionalValue = read("optional");
  if (optionalValue !== undefined && typeof optionalValue !== "boolean")
    throw problem(`optional: takes true or false, not ${describeShownValue(optionalValue)}.`);
  const hintValue = read("hint");
  const bound = (name: "min" | "max"): number | null => {
    const value = read(name);
    if (value === undefined) return null;
    if (kind !== "integer" && kind !== "number")
      throw problem(`${name}: is for integer and number fields, not ${typedField(kind)}.`);
    if (typeof value !== "number" || !Number.isFinite(value))
      throw problem(`${name}: must be a number, not ${describeShownValue(value)}.`);
    if (kind === "integer" && !Number.isSafeInteger(value))
      throw problem(
        `${name}: must be ${wholeNumberRule(value)} for an integer field, not ${describeShownValue(value)}.`,
      );
    return Object.is(value, -0) ? 0 : value;
  };
  const min = bound("min");
  const max = bound("max");
  if (min !== null && max !== null && min > max)
    throw problem(`min ${numberAnswerText(min)} exceeds max ${numberAnswerText(max)}.`);
  const field: FormScalarField = {
    ...base,
    kind,
    optional: optionalValue === true,
    min,
    max,
    hint: hintValue === undefined ? null : fieldText(hintValue, span, context),
  };
  const value = scalarStart(field, start === undefined ? null : start);
  if (value === undefined)
    throw problem(
      kind === "text" && typeof start === "string"
        ? `its text is longer than an answer may be (${MAX_INTERACTION_STRING_UTF8_BYTES} UTF-8 bytes).`
        : wrongStartMessage(field, start!),
    );
  if (typeof value === "number" && !withinBounds(field, value))
    throw problem(`its value ${numberAnswerText(value)} is outside ${boundsText(field)}.`);
  return { field, value, description };
}

/** Whether `build` makes its field. */
function opens(build: () => void): boolean {
  try {
    build();
    return true;
  } catch (error) {
    if (error instanceof RuntimeFault) return false;
    throw error;
  }
}

/** The message for a `type:` that is no field kind: the kind its word is near, where the field `fits` it, else them all. */
function unknownFormTypeMessage(type: string, fits: (kind: FormFieldKind) => boolean): string {
  const near = nearFieldKind(type);
  const kinds = near === undefined || !fits(near) ? FORM_FIELD_KINDS : [near];
  return `unknown type '${messageText(type)}' (use ${kinds.map((kind) => `'${kind}'`).join(", ")}).`;
}

/** The kind that `type` shortens, as `int`, or misspells, or `text` for `string`, the type of a text field's answer. */
function nearFieldKind(type: string): FormFieldKind | undefined {
  const word = type.trim().toLowerCase();
  if (isFormFieldKind(word)) return word;
  if (word === "string") return "text";
  const shortened = word.length < 3 ? [] : FORM_FIELD_KINDS.filter((kind) => kind.startsWith(word));
  if (shortened.length === 1) return shortened[0];
  const nearest = nearestName(word, FORM_FIELD_KINDS, word.length < 6 ? 1 : 2);
  return isFormFieldKind(nearest) ? nearest : undefined;
}

/** A cycle's value in a message, where `shownChoice` names no date or time and shows `0 calendar days + 1 h` as `1 h`. */
function shownOption(value: SerializableRuntimeValue): string {
  if (isDate(value) || isTime(value) || isDateTime(value)) return temporalAnswerText(value);
  if (isAbsoluteDateTime(value)) return formatIsoTimestamp(value.epochMilliseconds);
  const exactPartOnly =
    isCalendarDuration(value) && value.months === 0 && value.days === 0 && value.milliseconds !== 0;
  return `${shownChoice(value)}${exactPartOnly ? " (calendar duration)" : ""}`;
}

function notAnOptionMessage(
  start: SerializableRuntimeValue,
  options: readonly InteractionChoiceOption[],
): string {
  const listed = options.slice(0, LISTED_OPTIONS).map((option) => shownOption(option.value));
  const more = options.length - listed.length;
  const textFix = options.some((option) => option.text === start)
    ? " 'value:' gives an option's value, not its text."
    : "";
  return `its value is ${shownOption(start)}, which is not one of its options: ${listed.join(", ")}${more > 0 ? `, and ${more} more` : ""}.${textFix}`;
}

/** What a message says a value must be where a whole number is needed: with its range for one that is too large. */
export function wholeNumberRule(value: SerializableRuntimeValue): string {
  return typeof value === "number" && Number.isInteger(value)
    ? `a whole number from ${Number.MIN_SAFE_INTEGER} through ${Number.MAX_SAFE_INTEGER}`
    : "a whole number";
}

/** How to make a number, or text that holds one, whole, without the sentence's end; `null` where neither works. */
export function wholeNumberFix(value: SerializableRuntimeValue): string | null {
  const held = typeof value === "string" ? numberFromText(value) : value;
  if (typeof held !== "number") return null;
  if (Number.isInteger(held))
    return typeof value === "string" && Number.isSafeInteger(held)
      ? "Convert the text with the toInteger function"
      : null;
  return typeof value === "string"
    ? "Convert the text with the toNumber function and round it with the floor, round or ceil function"
    : "Round the number with the floor, round or ceil function";
}

/** Why `field` cannot start as `start`, with a fix only where the fixed value is one it takes, else its bounds. */
function wrongStartMessage(field: FormScalarField, start: SerializableRuntimeValue): string {
  const fix = startFix(field, start);
  return `${typedField(field.kind)} cannot start as ${describeShownValue(start)}.${fix === null ? "" : ` ${fix}.`}`;
}

function startFix(field: FormScalarField, start: SerializableRuntimeValue): string | null {
  if (field.kind === "integer" || field.kind === "number") return numericStartFix(field, start);
  const name = field.kind === "text" ? undefined : conversionTo(field.kind);
  if (typeof start !== "string" || name === undefined) return null;
  const conversion: Conversion = CONVERSIONS[name];
  return conversion.takes === "value" && conversion.textProblem(start) === undefined
    ? `Convert the text with the ${name} function`
    : null;
}

function numericStartFix(field: FormScalarField, start: SerializableRuntimeValue): string | null {
  const whole = field.kind === "integer";
  const held = typeof start === "string" ? numberFromText(start) : start;
  // Whichever way the creator rounds, the field must take the result.
  const results =
    typeof held !== "number" ? [] : whole ? [Math.floor(held), Math.ceil(held)] : [held];
  const toNumber = results.length > 0 ? "Convert the text with the toNumber function" : null;
  const fix = whole ? wholeNumberFix(start) : toNumber;
  const fits = results.length > 0 && results.every((value) => withinBounds(field, value));
  if (fix !== null && fits) return fix;
  if (fits || (field.min === null && field.max === null))
    return whole && typeof start === "number" ? `It takes ${wholeNumberRule(start)}` : null;
  const between = field.min !== null && field.max !== null;
  return `It takes ${whole ? "a whole number" : "a number"} ${between ? "" : "of "}${boundsText(field)}`;
}

/** A typed field's starting value, `null` when it starts without one, or `undefined` when it does not fit. */
function scalarStart(
  field: FormScalarField,
  start: SerializableRuntimeValue,
): RuntimeFormValue | undefined {
  // Like an ask's prefill, `null` or blank text prefills nothing.
  if (start === null || (typeof start === "string" && isBlankTextAnswer(start))) return null;
  switch (field.kind) {
    case "integer":
      return typeof start === "number" && Number.isSafeInteger(start)
        ? Object.is(start, -0)
          ? 0
          : start
        : undefined;
    case "number":
      return typeof start === "number" && Number.isFinite(start)
        ? Object.is(start, -0)
          ? 0
          : start
        : undefined;
    case "text":
      // A text start must also be an answer the composer could submit.
      return typeof start === "string" && interactionStringFits(start)
        ? start.replace(/\r\n?/gu, "\n")
        : undefined;
    case "date":
      return isDate(start) ? { ...start } : undefined;
    case "time":
      return isTime(start) ? { ...start } : undefined;
    case "datetime":
      return isDateTime(start) ? { ...start } : undefined;
  }
}

function formButton(
  /** The ask and its argument, as a message names them: `askForm submit`. */
  subject: string,
  rule: ArgumentKindRule,
  value: SerializableRuntimeValue,
  context: TemporalContext,
  span: SourceSpan,
): FormUi["submit"] {
  if (!argumentKindFits(rule, valueKindOf(value)))
    throw fault(argumentKindMessage(rule, [valueKindOf(value)]), span);
  if (!isObject(value)) return { text: fieldText(value, span, context) };
  const unknown = value.properties.find(
    (property) => property.name !== "text" && property.name !== "background",
  );
  if (unknown !== undefined)
    throw fault(
      `${subject}: takes ${rule.takes}, which has no property '${messageText(unknown.name)}'.`,
      span,
    );
  const text = getSerializableProperty(value, "text");
  if (text === undefined) throw fault(`${subject}: needs text.`, span);
  const label = argumentText(rule, text, context, span, "text");
  const background = getSerializableProperty(value, "background");
  if (background === undefined) return { text: label };
  const normalized = normalizeOpaqueColor(background);
  if (normalized === null)
    throw fault(
      `${subject}: background ${BACKGROUND_RULE}, but this is ${describeShownValue(background)}.`,
      span,
    );
  return { text: label, background: normalized };
}
