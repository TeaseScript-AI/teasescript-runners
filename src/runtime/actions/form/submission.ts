import { cloneInteractionChoiceValue, isInteractionChoiceValue } from "../../../choice-values.js";
import { formValueText } from "../../../interaction-answers.js";
import { interactionStringFits } from "../../../interaction-limits.js";
import type { FormField, FormUi, InteractionChoiceValue } from "../../../plan/model.js";
import { presentationSettingsProblem, type PresentationSettings } from "../../../temporal.js";
import { serializableEquals } from "../../values/serializable-values.js";
import type { SerializableRuntimeValue } from "../../../values/value-shapes.js";
import type {
  InteractionResultValue,
  RuntimeFormStateSnapshot,
  RuntimeFormValue,
} from "../model.js";
import { hasExactKeys } from "../../../plan/validation-support.js";
import { isPlainRecord } from "../../values/plain-data.js";
import { refused } from "./shared-helpers.js";
import { commitEditor } from "./editing.js";
import { validFieldValue } from "./ui-state.js";

export type FormSubmission =
  | {
      readonly ok: true;
      readonly result: InteractionResultValue;
      readonly transcriptText: string;
      readonly shownOptions: readonly (number | null)[];
      readonly temporalPresentation: PresentationSettings;
    }
  | { readonly ok: false; readonly message: string };

/**
 * Submits a form: commits the text being edited, requires a value for every required field, and returns the answers
 * in field order as the form's shape: an object, a dict, or the list of the values its checked buttons give. An
 * optional field without a value returns `null`. The transcript line is the overview of the answers in
 * `presentation`, the player's presentation now.
 */
export function submitForm(
  ui: FormUi,
  state: RuntimeFormStateSnapshot,
  presentation: PresentationSettings,
): FormSubmission {
  const committed = commitEditor(ui, state);
  if (!committed.ok) return committed;
  const values = committed.state.values;
  const missing = ui.fields.find(
    (field, index) =>
      field.kind !== "boolean" &&
      field.kind !== "cycle" &&
      !field.optional &&
      values[index] === null,
  );
  if (missing !== undefined) return refused(`That is wrong. ${missing.text} needs a value.`);
  // The form's state, not its result, knows which of several cycle options with the same value is shown.
  const transcriptText = formSummaryText(formSummaryLines(ui, values, presentation));
  // Every answer is shown in full; answers too long for one transcript line are refused rather than cut.
  if (!interactionStringFits(transcriptText))
    return refused("That is wrong. These answers are too long to send at once.");
  return {
    ok: true,
    result: formResult(ui, values),
    transcriptText,
    shownOptions: formShownOptions(ui, values),
    temporalPresentation: presentation,
  };
}

/**
 * Whether no answer to this form could ever be sent: it has toggles alone, whose line is as long whatever is checked,
 * and that line is too long for `submitForm`.
 */
export function neverSent(ui: FormUi): boolean {
  return (
    ui.fields.every((field) => field.kind === "boolean" && field.options === null) &&
    !interactionStringFits(
      formSummaryText(ui.fields.map((field) => ({ kind: "toggle", label: field.text, on: false }))),
    )
  );
}

/**
 * For each field, the position of the option a cycle shows, or `0`, its one button, for a checked one of `askChoices`;
 * else `null` (see the form settlement's `shownOptions`).
 */
export function formShownOptions(
  ui: FormUi,
  values: readonly RuntimeFormValue[],
): readonly (number | null)[] {
  return ui.fields.map((field, index) => {
    const value = values[index];
    if (ui.shape === "choices") return value === true ? 0 : null;
    return field.kind === "cycle" && typeof value === "number" ? value : null;
  });
}

/**
 * What a form returns when its time limit is reached: `null` for `onTimeout: "cancel"`, or for `"submit"` its answers
 * as they stand, without the text being edited. Every required field has had a value from the start.
 */
export function timedOutFormResult(
  ui: FormUi,
  state: RuntimeFormStateSnapshot,
): InteractionResultValue {
  if (ui.timeout?.onTimeout !== "submit") return null;
  return formResult(ui, state.values);
}

/** What a form with the field values `values` returns, in its shape. */
function formResult(ui: FormUi, values: readonly RuntimeFormValue[]): InteractionResultValue {
  if (ui.shape === "choices") return { kind: "list", items: checkedChoiceValues(ui, values) };
  const answers = ui.fields.map((field, index) => formAnswer(field, values[index]!));
  return ui.shape === "object"
    ? {
        kind: "object",
        properties: ui.fields.map((field, index) => ({ name: field.id, value: answers[index]! })),
      }
    : {
        kind: "dict",
        entries: ui.fields.map((field, index) => ({ key: field.id, value: answers[index]! })),
      };
}

/** The values that the checked buttons of an `askChoices` give, in the buttons' order. */
function checkedChoiceValues(
  ui: FormUi,
  values: readonly RuntimeFormValue[],
): InteractionChoiceValue[] {
  return ui.fields.flatMap((field, index) =>
    field.kind === "boolean" && field.value !== undefined && values[index] === true
      ? [cloneInteractionChoiceValue(field.value)]
      : [],
  );
}

function formAnswer(field: FormField, value: RuntimeFormValue): SerializableRuntimeValue {
  if (field.kind === "cycle") {
    if (typeof value !== "number") throw new Error("A cycle holds its option index.");
    const option = field.options[value]!.value;
    return typeof option === "object" && option !== null ? { ...option } : option;
  }
  return typeof value === "object" && value !== null ? { ...value } : value;
}

export type FormSummaryLine =
  | { readonly kind: "toggle"; readonly label: string; readonly on: boolean }
  | { readonly kind: "value"; readonly label: string; readonly value: string };

/**
 * The summary of a form's settled `result` with the options its cycles showed (V30 askForm; owner decision
 * 2026-10-07): every field in field order, a toggle with its state and any other field with its value as its button
 * shows it, `Not set` for an optional field without one. `null` when they are not what this form settles with.
 */
export function formSummaryOf(
  ui: FormUi,
  result: unknown,
  shownOptions: unknown,
  presentation: PresentationSettings,
): readonly FormSummaryLine[] | null {
  const values = formValuesOf(ui, result, shownOptions);
  return values === null ? null : formSummaryLines(ui, values, presentation);
}

function formSummaryLines(
  ui: FormUi,
  values: readonly RuntimeFormValue[],
  presentation: PresentationSettings,
): readonly FormSummaryLine[] {
  return ui.fields.map((field, index): FormSummaryLine => {
    const value = values[index] ?? null;
    if (field.kind === "boolean" && field.options === null)
      return { kind: "toggle", label: field.text, on: value === true };
    const shown =
      field.kind === "boolean"
        ? field.options?.find((option) => option.value === value)?.text
        : field.kind === "cycle"
          ? typeof value === "number"
            ? field.options[value]?.text
            : undefined
          : value === null
            ? "Not set"
            : formValueText(value, presentation);
    return { kind: "value", label: field.text, value: shown ?? "" };
  });
}

/**
 * The plain text of a form's summary, for the transcript, exports, and screen readers: `✓ label` or `✗ label` for a
 * toggle and `label: value` for any other field, joined with `, `.
 */
function formSummaryText(lines: readonly FormSummaryLine[]): string {
  return lines
    .map((line) =>
      line.kind === "toggle"
        ? `${line.on ? "✓" : "✗"} ${line.label}`
        : `${line.label}: ${line.value}`,
    )
    .join(", ");
}

/**
 * The field values a form's settled `result` holds, as its form state held them (a cycle by the position of the option
 * it showed, from `shownOptions`), or `null` when they are not what this form settles with: one answer per field, and
 * for each cycle the position of an option with its answer as value; for `askChoices`, the values of its checked
 * buttons, which `shownOptions` alone tells.
 */
function formValuesOf(
  ui: FormUi,
  result: unknown,
  shownOptions: unknown,
): readonly RuntimeFormValue[] | null {
  if (!Array.isArray(shownOptions) || shownOptions.length !== ui.fields.length) return null;
  if (ui.shape === "choices") {
    if (!shownOptions.every((shown) => shown === 0 || shown === null)) return null;
    const checked = shownOptions.map((shown) => shown === 0);
    return isValueList(result, checkedChoiceValues(ui, checked)) ? checked : null;
  }
  const answers = formAnswersOf(ui, result);
  if (answers === null) return null;
  const values: RuntimeFormValue[] = [];
  for (const [index, field] of ui.fields.entries()) {
    const answer = answers[index]!;
    const shown: unknown = shownOptions[index];
    if (field.kind !== "cycle") {
      if (shown !== null) return null;
      // EVIDENCE: validation: formAnswersOf checked every answer as a value of its field.
      values.push(answer as RuntimeFormValue);
      continue;
    }
    if (
      typeof shown !== "number" ||
      !Number.isSafeInteger(shown) ||
      shown < 0 ||
      shown >= field.options.length ||
      !serializableEquals(field.options[shown]!.value, answer)
    )
      return null;
    values.push(shown);
  }
  return values;
}

/** Whether `result` is a list of exactly these `items`. */
function isValueList(result: unknown, items: readonly InteractionChoiceValue[]): boolean {
  return (
    isPlainRecord(result) &&
    hasExactKeys(result, ["kind", "items"]) &&
    result.kind === "list" &&
    Array.isArray(result.items) &&
    result.items.length === items.length &&
    result.items.every(
      (item: unknown, index) =>
        isInteractionChoiceValue(item) && serializableEquals(item, items[index]!),
    )
  );
}

/**
 * Whether `result` is what this valid form definition can return, with a transcript that fits it: one answer per field,
 * by ID and in order, with only optional fields `null`, and for submitted answers the summary of them in
 * `temporalPresentation`.
 */
export function validFormResult(
  ui: FormUi,
  result: unknown,
  transcriptText: unknown,
  shownOptions: unknown,
  temporalPresentation: unknown,
  timedOut = false,
): boolean {
  // A form that returns `null` showed no options; one with answers shows, for each cycle, an option with its answer.
  const values = result === null ? null : formValuesOf(ui, result, shownOptions);
  if (result === null ? shownOptions !== null : values === null) return false;
  // At its time limit a form says nothing for the player, and returns `null` or its answers as its limit says.
  if (timedOut) {
    if (ui.timeout === null || transcriptText !== null || temporalPresentation !== null)
      return false;
    return (ui.timeout.onTimeout === "cancel") === (result === null);
  }
  // A cancelled form returns `null`, with its cancel button's text.
  if (result === null)
    return ui.cancel !== null && transcriptText === ui.cancel.text && temporalPresentation === null;
  if (values === null || presentationSettingsProblem(temporalPresentation) !== null) return false;
  // EVIDENCE: validation: presentationSettingsProblem accepted the presentation above.
  const presentation = temporalPresentation as PresentationSettings;
  // A submitted form's line is the summary of its answers in the presentation they were shown in.
  return transcriptText === formSummaryText(formSummaryLines(ui, values, presentation));
}

/**
 * The answers of `result` in field order when it is what this valid definition of an object or dict form can return:
 * one answer per field, by ID and in order, with only optional fields `null`; otherwise `null`.
 */
function formAnswersOf(ui: FormUi, result: unknown): readonly SerializableRuntimeValue[] | null {
  if (!isPlainRecord(result)) return null;
  let answers: readonly unknown[];
  if (ui.shape === "object") {
    if (!hasExactKeys(result, ["kind", "properties"]) || result.kind !== "object") return null;
    const properties = result.properties;
    if (
      !Array.isArray(properties) ||
      properties.length !== ui.fields.length ||
      !properties.every(
        (property: unknown, index) =>
          isPlainRecord(property) &&
          hasExactKeys(property, ["name", "value"]) &&
          property.name === ui.fields[index]!.id,
      )
    )
      return null;
    answers = properties.map((property: Record<string, unknown>) => property.value);
  } else {
    if (!hasExactKeys(result, ["kind", "entries"]) || result.kind !== "dict") return null;
    const entries = result.entries;
    if (
      !Array.isArray(entries) ||
      entries.length !== ui.fields.length ||
      !entries.every(
        (entry: unknown, index) =>
          isPlainRecord(entry) &&
          hasExactKeys(entry, ["key", "value"]) &&
          entry.key === ui.fields[index]!.id,
      )
    )
      return null;
    answers = entries.map((entry: Record<string, unknown>) => entry.value);
  }
  const valid = ui.fields.every((field, index) => {
    const answer = answers[index];
    if (field.kind !== "cycle") return validFieldValue(field, answer, false);
    return (
      isInteractionChoiceValue(answer) &&
      field.options.some((option) => serializableEquals(option.value, answer))
    );
  });
  // EVIDENCE: validation: every answer was checked as a value of its field above.
  return valid ? (answers as readonly SerializableRuntimeValue[]) : null;
}
