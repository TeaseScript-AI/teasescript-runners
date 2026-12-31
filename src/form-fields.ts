/** The field vocabulary of `askForm` (V30 §20), shared by the compiler's checks and the runtime's. */

import type { FormFieldKind } from "./plan/model.js";

export const FORM_FIELD_KINDS: readonly FormFieldKind[] = [
  "boolean",
  "cycle",
  "integer",
  "number",
  "text",
  "date",
  "time",
  "datetime",
];

/** The properties of a field descriptor. */
export const FORM_FIELD_PROPERTIES: readonly string[] = [
  "type",
  "value",
  "text",
  "options",
  "optional",
  "min",
  "max",
  "hint",
  "background",
  "description",
];

export const FORM_FIELD_PROPERTIES_TEXT =
  "A field has type, value, text, options, optional, min, max, hint, background, and description.";

export function isFormFieldKind(value: unknown): value is FormFieldKind {
  return FORM_FIELD_KINDS.some((kind) => kind === value);
}
