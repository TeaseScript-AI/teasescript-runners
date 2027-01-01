import { numberAnswerText } from "../../../interaction-answers.js";
import type { FormScalarField } from "../../../plan/model.js";

export function withinBounds(field: FormScalarField, value: number): boolean {
  return (field.min === null || value >= field.min) && (field.max === null || value <= field.max);
}

export function boundsText(field: FormScalarField): string {
  if (field.min !== null && field.max !== null)
    return `from ${numberAnswerText(field.min)} to ${numberAnswerText(field.max)}`;
  return field.min !== null
    ? `at least ${numberAnswerText(field.min)}`
    : `at most ${numberAnswerText(field.max!)}`;
}

export function refused(message: string): { readonly ok: false; readonly message: string } {
  return { ok: false, message };
}
