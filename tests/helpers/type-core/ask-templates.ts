/*
 * The asks' part of the row guard's tables.
 */

/** The basic asks with a `prefill:` (`askPassword` takes none), by the name an ask's position starts with. */
const PREFILLED_ASKS = ["askText", "askNumber", "askInteger", "askDate", "askTime", "askDateTime"];

/** The templates of a mode's options that have a row (`PRESENTATION`), `written` with the mode where it stands. */
export const presentationTemplates = (
  written: (mode: string) => string,
): Readonly<Record<string, readonly string[]>> => ({
  "presentation.position": [written("prose(position: hostValue)")],
  "presentation.align": [written("prose(align: hostValue)")],
  "presentation.font": [written("bubble(font: hostValue)")],
});

/**
 * The operand positions of the asks (`askParts`), a computed prefill's among them (`PREFILL_RULES`), but the prefills the
 * slice takes only as a literal (`PREFILL_OPERANDS`), by ask and operand, each a `let` of the answer with the host global
 * there. An `askChoice`'s option stands alone, so the buttons' kinds are the sample's (two kinds are refused as a mixed
 * choice, `outsideAnswers`).
 */
export const ASK_OPERANDS: Readonly<Record<string, readonly string[]>> = {
  ...Object.fromEntries(
    [...PREFILLED_ASKS, "askPassword"].flatMap((ask) => [
      [`${ask}.question`, [`let r = ${ask}(hostValue)`]],
      [`${ask}.hint`, [`let r = ${ask}("q", hint: hostValue)`]],
    ]),
  ),
  ...Object.fromEntries(
    ["askText", "askNumber", "askInteger", "askChoice"].map((ask) => [
      `${ask}.prefill`,
      [`let r = ${ask}("q", prefill: hostValue)`],
    ]),
  ),
  "askText.color": ['let r = askText bubble(color: hostValue) "q"'],
  ...presentationTemplates((mode) => `let r = askText ${mode} "q"`),
  "askChoice.question": [
    "let r = askChoice(message: hostValue)",
    'let r = askChoice("A", "B", message: hostValue)',
  ],
  "askChoice.option": ['let r = askChoice hostValue, "B"'],
  "askChoice.element": ["let r = askChoice [hostValue]"],
  "askChoice.label": ['let r = askChoice a: hostValue, b: "B"'],
  "askChoice.labelledElement": ["let r = askChoice a: [hostValue]"],
  "askChoice.background": ['let r = askChoice {text: "t", background: hostValue}, "B"'],
  "askChoice.text": ['let r = askChoice {text: hostValue, value: "A"}, "B"'],
  "askBooleans.question": ['let r = askBooleans(hostValue, texts: ["A"], prefill: [true])'],
  "askBooleans.prefill": ['let r = askBooleans("q", texts: ["A"], prefill: hostValue)'],
  // (`askForm`'s, its fields descriptors written in place, #3770)
  "askForm.question": ['let r = askForm(hostValue, fields: { n: { type: "text" } })'],
  "askForm.hint": ['let r = askForm("q", fields: { n: { type: "text" } }, hint: hostValue)'],
  "askForm.outro": ['let r = askForm("q", fields: { n: { type: "text" } }, outro: hostValue)'],
  "askForm.timeout": [
    'let r = askForm("q", fields: { n: { type: "text" } }, timeout: hostValue, onTimeout: "submit")',
  ],
  "askForm.text": ['let r = askForm("q", fields: { n: { type: "text", text: hostValue } })'],
  "askForm.description": [
    'let r = askForm("q", fields: { n: { type: "text", description: hostValue } })',
  ],
  "askForm.optionText": [
    'let r = askForm("q", fields: { n: { type: "boolean", options: [{ value: false, text: hostValue }, { value: true, text: "b" }] } })',
  ],
  "askForm.optionBackground": [
    'let r = askForm("q", fields: { n: { type: "boolean", options: [{ value: false, text: "a", background: hostValue }, { value: true, text: "b" }] } })',
  ],
  "askForm.optionValue": [
    'let r = askForm("q", fields: { n: { type: "boolean", options: [{ value: hostValue, text: "a" }, { value: true, text: "b" }] } })',
  ],
  ...Object.fromEntries(
    ["boolean", "integer", "number", "text", "date", "time", "datetime"].map((type) => [
      `askForm.${type}Value`,
      [`let r = askForm("q", fields: { n: { type: "${type}", value: hostValue } })`],
    ]),
  ),
};

/**
 * The prefill positions whose scalar literals the slice takes only as the request takes them as written
 * (`PREFILL_LITERALS`), each a `let` of the answer with the host global there.
 */
export const PREFILL_OPERANDS: Readonly<Record<string, string>> = {
  ...Object.fromEntries(
    ["askDate", "askTime", "askDateTime"].map((ask) => [
      `${ask}.prefill`,
      `let r = ${ask}("q", prefill: hostValue)`,
    ]),
  ),
  "askChoice.prefill": "let r = askChoice 1, 2, prefill: hostValue",
};

/** The literals the slice writes in place that are scalars: the ones a prefill written as a literal is read as. */
export const SCALAR_LITERALS: readonly string[] = [
  "integer",
  "number",
  "string",
  "boolean",
  "null",
];

/**
 * The kinds of the scalar literals each prefill takes as written (V30 §20; `askPrefillAdmitted` in
 * `src/type-inference/core/slice-syntax.ts` admits these and refuses the others): stated here apart from it. For these
 * samples text is not blank; a literal `null` warns on the date and time asks (owner, 2026-11-29, #4794).
 */
export const PREFILL_LITERALS: Readonly<Record<string, readonly string[]>> = {
  "askDate.prefill": ["null"],
  "askTime.prefill": ["null"],
  "askDateTime.prefill": ["null"],
  "askChoice.prefill": SCALAR_LITERALS,
};
