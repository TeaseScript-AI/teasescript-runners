// #3728: a transfer's read and a division at the `checked` positions; each key's one answer, V30's, is stated from V30
// and ERRORS.md, alike in the four modes (#6372): a key held under its issue is a test of its own (`HOLDS`); the other
// tests whose answers differ stand on the list (#2720, #4367, #5691).

import assert from "node:assert/strict";
import baseTest from "node:test";

import { calendarDuration, wholeDuration } from "../../../src/duration.js";
import type { Expression } from "../../../src/ast.js";
import { compileProjectWithBackend, type ProjectCompilationResult } from "../../../src/compiler.js";
import { CONVERSIONS, isConversion, type ConversionResult } from "../../../src/conversions.js";
import { atan2Degrees, atanDegrees, exp } from "../../../src/deterministic-math.js";
import { unwrap } from "../../../src/expression-children.js";
import type { InstructionPlan } from "../../../src/plan/model.js";
import type { GeneratedEvent } from "../../../src/runtime/chain/session.js";
import { CandidateOutsideSlice, CORE_BACKEND } from "../../../src/type-inference/core/backend.js";
import { SliceIndex } from "../../../src/type-inference/core/check-result/slice-index.js";
import { identityView } from "../../../src/type-inference/core/identity-view.js";
import { OPERATOR_ROWS } from "../../../src/type-inference/core/operator-table.js";
import {
  OPERAND_POSITIONS,
  operandRules,
  positionsOf,
} from "../../../src/type-inference/core/slice-syntax/operand-rules.js";
import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import { spanIn, type Written } from "../../helpers/type-core-answer-pairs.js";
import { coreRequest } from "../../helpers/type-core-analysis.js";
import { HELD_MODES } from "../../helpers/type-core-held-host.js";
import { firstStop } from "../../helpers/type-core/emitted-build.js";
import { skipping } from "../../helpers/core-refusals.js";
import { SWEEP } from "../../helpers/sweep.js";

const test = skipping(baseTest, import.meta.url);

const ARGUMENT = "an argument that its built-in checks";
const OPERAND = "an operand its instruction does not take";
/** #2686's gate, after this change's: a mix of a known kind and outside data at a parameter without a written type. */
const PARAMETER =
  "a check or a diagnostic at a function's parameter or result without a written type";
const NEEDED: readonly (readonly [kind: string, words: string])[] = [
  ["number", "a number"],
  ["duration", "a duration"],
  ["calendarDuration", "a calendar duration"],
  ["angle", "an angle"],
];

/**
 * The keys held under an issue, each V30's answer (#6372, ruling 103336): a value of a kind the position does not take,
 * an object or `null` where it takes none, reached through a parameter or a result without a written type, is V30's
 * error at the operand (ADR 0021 rule 1.5), by the diagnostics table's code; a key the route still refuses states
 * V30's plan or error under the refusal's issue (102995 points 2 and 5).
 */
const HOLDS = {
  unshown: {
    issue: 2720,
    title:
      "a value a position cannot show, reached through a parameter or a result without a written type, is V30's TSV042 error at the operand",
  },
  unsupported: {
    issue: 4367,
    title:
      "a value a number's or a conversion's operand does not take, reached through a parameter or a result without a written type, is V30's TSV043 error at the operand",
  },
  refused: {
    issue: 5691,
    title: "a key the route still refuses is V30's answer, its plan or its error",
  },
} as const;
type Hold = keyof typeof HOLDS;

/**
 * The core's warning at outside data `subject` whose type a use needs, which today's checker does not give (V30 §13: a
 * value of unknown type there warns, checked as the script runs; `DIVIDES` in `type-core-candidate-builtins.test.ts`).
 */
const fromOutside = (lead: string, subject: string, check = ""): string =>
  `${lead}, but '${subject}' may be a value of another type here. If it is, the Tease stops with an error at this line. ${check}'${subject}' comes from outside the script, so its type is known only when the script runs.`;

/**
 * `fromOutside` at `side` of a `/` in `statement`: the kinds `/` takes beside the other side's (`others`, `OPERATOR_ROWS`,
 * an integer a number; `null` where that side is unknown too). Its fix wraps a `say` beside a known side in the check (ADR
 * 0021 rules 1.9, 3.5) where the route takes its type in a test: one kind, or a union without `number` (#6918); else in
 * words, as a `let`'s name would be scoped, or beside the other side's own warning (`guardForms`).
 */
function divides(
  statement: string,
  side: 0 | 1,
  others: readonly string[] | null,
  subject = HOST,
): string {
  const taken = new Set<string>(
    SLASH.filter((row) => others === null || others.includes(row.operands[1 - side]!)).map((row) =>
      row.operands[side] === "integer" ? "number" : row.operands[side]!,
    ),
  );
  const needed = NEEDED.filter(([kind]) => taken.has(kind));
  const words = needed.map(([, text]) => text);
  const described =
    words.length < 3 ? words.join(" or ") : `${words.slice(0, -1).join(", ")}, or ${words.at(-1)}`;
  const check =
    statement.startsWith("say ") &&
    others !== null &&
    (needed.length === 1 || needed.every(([kind]) => kind !== "number"))
      ? `Check '${subject}' first, as in 'if ${subject} is ${needed.map(([kind]) => kind).join(" | ")} { ${statement} }'. `
      : `Check that '${subject}' is ${described} first. `;
  return fromOutside(`'/' needs ${described}`, subject, check);
}

type Class = "number" | "conversion" | "shown";
type Host = SerializableRuntimeValue;
const MAIN = "main.tease";
const HOST = "hostValue";

// --- the positions and their statements ---

interface Position {
  readonly id: string;
  readonly kind: string;
  readonly slot: string;
  readonly name: string;
  readonly cls: Class;
  readonly takes: readonly string[];
  readonly takesNull: boolean;
  readonly anyUnknown: boolean;
}

/** The table's `checked` positions (46). */
const CHECKED: readonly Position[] = Object.keys(OPERAND_POSITIONS).flatMap((kind) =>
  Object.entries(operandRules(kind) ?? {}).flatMap(([slot, rule]) =>
    rule.checked === undefined
      ? []
      : [
          {
            id: `${kind}:${slot}`,
            kind,
            slot,
            name: slot.split(".")[0]!,
            cls: rule.checked,
            takes: rule.takes,
            takesNull: rule.takes.includes("null"),
            anyUnknown: rule.unknowns === "any",
          },
        ],
  ),
);

/**
 * Where a refusal or a fault stands: the operand as written (the gate's refusal), the read it unwraps to (`${…}`'s
 * fault, an ask's text), the operation, or the instruction.
 */
type Site = "operand" | "read" | "operation" | "statement";

/** The request an action opens, read from its event: its kind, its UI, a delay's label and a form's starting values. */
interface Action {
  readonly interactionKind?: unknown;
  readonly label?: unknown;
  readonly button?: { readonly text?: unknown };
  readonly timer?: { readonly label?: unknown };
  readonly ui?: {
    readonly buttonText?: unknown;
    readonly title?: unknown;
    readonly message?: unknown;
    readonly text?: unknown;
    readonly hint?: unknown;
    readonly options?: readonly { readonly text?: unknown; readonly value?: unknown }[];
    readonly fields?: readonly {
      readonly id?: unknown;
      readonly text?: unknown;
      readonly kind?: unknown;
      readonly options?: readonly { readonly text?: unknown; readonly value?: unknown }[] | null;
    }[];
  };
  readonly form?: { readonly values?: readonly unknown[] };
}

/**
 * A position's operation around its operand, the statement lines around that, and the request its action opens: its
 * kind, where its UI shows the text (`shows`), how the text is said where it is said instead (`says`: the question, a
 * form's prose), and whether the ask's question `"q"` is said first (`asked`). V30 §§20–21, ADR 0018: the question is
 * said before the field opens; a form's descriptions and outro are said as it opens, after the question.
 */
interface Template {
  readonly operation: (operand: string) => string;
  readonly lines?: (operation: string) => readonly string[];
  readonly site?: Site;
  /** the operand may be a button object (V30 §21), so one without a `text` fails as a button, not as a shown text */
  readonly button?: true;
  readonly request?: {
    readonly kind: string;
    readonly shows?: (action: Action, text: string) => boolean;
    readonly says?: (text: string) => string;
    readonly asked?: true;
    /** the run goes on past the request: a permanent button (V30 §28) and an asynchronous timer (V30 §27) wait for nothing */
    readonly waits?: false;
  };
}

const say = (operation: string): readonly string[] => [`say ${operation}`];
const bound = (name: string) => (operation: string) => [`let ${name} = ${operation}`];
const iso = (operation: string): readonly string[] => [`let r = ${operation}`, "say r.toISO()"];
const alone = (operation: string): readonly string[] => [operation];
const asIs = (text: string) => text;
const FIELDS = 'fields: { n: { type: "text" } }';
const ASKS: readonly (readonly [string, string])[] = [
  ["askText", "text"],
  ["askNumber", "number"],
  ["askInteger", "number"],
  ["askDate", "temporal"],
  ["askTime", "temporal"],
  ["askDateTime", "temporal"],
  ["askPassword", "password"],
];

/** Every `checked` position's template, by the table's key (`kind:position`). */
const TEMPLATES: Readonly<Record<string, Template>> = {
  "callExpression:round.value": { operation: (x) => `round(${x})` },
  "callExpression:floor.value": { operation: (x) => `floor(${x})` },
  "callExpression:ceil.value": { operation: (x) => `ceil(${x})` },
  "callExpression:sign.value": { operation: (x) => `sign(${x})` },
  "callExpression:exp.value": { operation: (x) => `exp(${x})` },
  "callExpression:atan.value": { operation: (x) => `atan(${x})` },
  "callExpression:atan2.y": { operation: (x) => `atan2(${x}, 1)` },
  "callExpression:atan2.x": { operation: (x) => `atan2(1, ${x})` },
  // (a spread of 0, which V30 §4 permits, draws the mean)
  "callExpression:randomNormal.mean": { operation: (x) => `randomNormal(${x}, 0)` },
  "callExpression:toNumber.value": { operation: (x) => `toNumber(${x})` },
  "callExpression:toInteger.value": { operation: (x) => `toInteger(${x})` },
  "callExpression:toBoolean.value": { operation: (x) => `toBoolean(${x})` },
  "callExpression:toString.value": { operation: (x) => `toString(${x})` },
  "callExpression:toDate.value": { operation: (x) => `toDate(${x})`, lines: iso },
  "callExpression:toTime.value": { operation: (x) => `toTime(${x})`, lines: iso },
  "callExpression:toDateTime.value": { operation: (x) => `toDateTime(${x})`, lines: iso },
  "callExpression:toAbsoluteDateTime.value": {
    operation: (x) => `toAbsoluteDateTime(${x})`,
    lines: iso,
  },
  "stringLiteral:interpolation": { operation: (x) => `"\${${x}}"`, site: "read" },
  "exportTextStatement:title": {
    operation: (x) => `exportText("data", title: ${x})`,
    lines: alone,
    site: "statement",
    request: { kind: "export", shows: (action, text) => action.ui?.title === text },
  },
  "showPopupStatement:message": {
    operation: (x) => `showPopup(message: ${x})`,
    lines: alone,
    site: "statement",
    request: { kind: "popup", shows: (action, text) => action.ui?.message === text },
  },
  "showPopupStatement:buttonText": {
    operation: (x) => `showPopup(message: "q", buttonText: ${x})`,
    lines: alone,
    site: "statement",
    request: { kind: "popup", shows: (action, text) => action.ui?.buttonText === text },
  },
  "showPopupExpression:message": {
    operation: (x) => `showPopup(message: ${x})`,
    lines: bound("r"),
    request: { kind: "popup", shows: (action, text) => action.ui?.message === text },
  },
  "showPopupExpression:buttonText": {
    operation: (x) => `showPopup(message: "q", buttonText: ${x})`,
    lines: bound("r"),
    request: { kind: "popup", shows: (action, text) => action.ui?.buttonText === text },
  },
  "importTextExpression:title": {
    operation: (x) => `importText(title: ${x})`,
    lines: bound("r"),
    request: { kind: "import", shows: (action, text) => action.ui?.title === text },
  },
  "showPermanentButtonStatement:text": {
    button: true,
    operation: (x) => `showPermanentButton ${x} {\n  say "b"\n}`,
    lines: alone,
    site: "statement",
    request: {
      kind: "permanentButton",
      shows: (action, text) => action.button?.text === text,
      waits: false,
    },
  },
  "showPermanentButtonStatement:caption": {
    operation: (x) => `showPermanentButton { text: ${x} } {\n  say "b"\n}`,
    lines: alone,
    site: "statement",
    request: {
      kind: "permanentButton",
      shows: (action, text) => action.button?.text === text,
      waits: false,
    },
  },
  "showPermanentButtonExpression:text": {
    button: true,
    operation: (x) => `showPermanentButton ${x} {\n  say "b"\n}`,
    lines: bound("b"),
    request: {
      kind: "permanentButton",
      shows: (action, text) => action.button?.text === text,
      waits: false,
    },
  },
  "showPermanentButtonExpression:caption": {
    operation: (x) => `showPermanentButton { text: ${x} } {\n  say "b"\n}`,
    lines: bound("b"),
    request: {
      kind: "permanentButton",
      shows: (action, text) => action.button?.text === text,
      waits: false,
    },
  },
  "timerExpression:label": {
    operation: (x) => `timer(duration: 1 s, async: true, label: ${x})`,
    lines: bound("t"),
    site: "read",
    request: { kind: "timer", shows: (action, text) => action.timer?.label === text, waits: false },
  },
  "showButtonStatement:label": {
    button: true,
    operation: (x) => `showButton ${x}`,
    lines: alone,
    site: "statement",
    request: { kind: "button", shows: (action, text) => action.ui?.text === text },
  },
  "showButtonStatement:caption": {
    operation: (x) => `showButton { text: ${x} }`,
    lines: alone,
    site: "statement",
    request: { kind: "button", shows: (action, text) => action.ui?.text === text },
  },
  "showButtonExpression:label": {
    button: true,
    operation: (x) => `showButton ${x}`,
    lines: bound("b"),
    request: { kind: "button", shows: (action, text) => action.ui?.text === text },
  },
  "showButtonExpression:caption": {
    operation: (x) => `showButton { text: ${x} }`,
    lines: bound("b"),
    request: { kind: "button", shows: (action, text) => action.ui?.text === text },
  },
  "timerStatement:label": {
    operation: (x) => `timer(duration: 1 s, label: ${x})`,
    lines: alone,
    site: "read",
    request: { kind: "delay", shows: (action, text) => action.label === text },
  },
  ...Object.fromEntries(
    ASKS.flatMap(([name, kind]) => [
      [
        `interactionExpression:${name}.question`,
        // (the question is said, its fault at the read; an ask's other texts fail at the ask)
        {
          operation: (x: string) => `${name}(${x})`,
          lines: bound("r"),
          site: "read",
          request: { kind, says: asIs },
        },
      ],
      [
        `interactionExpression:${name}.hint`,
        {
          operation: (x: string) => `${name}("q", hint: ${x})`,
          lines: bound("r"),
          request: {
            kind,
            asked: true,
            shows: (action: Action, text: string) => action.ui?.hint === text,
          },
        },
      ],
    ]),
  ),
  // (V30 §20: the message is said before the request opens, as an ask's question; its faults, and the hint's, at the call)
  "callExpression:askImage.message": {
    operation: (x) => `askImage(${x})`,
    lines: bound("r"),
    request: { kind: "image", says: asIs },
  },
  "callExpression:askImage.hint": {
    operation: (x) => `askImage("q", hint: ${x})`,
    lines: bound("r"),
    request: { kind: "image", asked: true, shows: (action, text) => action.ui?.hint === text },
  },
  "interactionExpression:askChoice.question": {
    operation: (x) => `askChoice("A", "B", message: ${x})`,
    lines: bound("r"),
    site: "read",
    request: { kind: "choice", says: asIs },
  },
  "interactionExpression:askForm.question": {
    operation: (x) => `askForm(${x}, ${FIELDS})`,
    lines: bound("r"),
    request: { kind: "form", says: asIs },
  },
  "interactionExpression:askForm.hint": {
    operation: (x) => `askForm("q", ${FIELDS}, hint: ${x})`,
    lines: bound("r"),
    request: { kind: "form", asked: true, shows: (action, text) => action.ui?.hint === text },
  },
  "interactionExpression:askForm.text": {
    operation: (x) => `askForm("q", fields: { n: { type: "text", text: ${x} } })`,
    lines: bound("r"),
    request: {
      kind: "form",
      asked: true,
      shows: (action, text) => action.ui?.fields?.find((one) => one.id === "n")?.text === text,
    },
  },
  "interactionExpression:askForm.description": {
    operation: (x) => `askForm("q", fields: { n: { type: "text", description: ${x} } })`,
    lines: bound("r"),
    // (a line `<label>: <description>`, V30 §20)
    request: { kind: "form", asked: true, says: (text) => `n: ${text}` },
  },
  "interactionExpression:askForm.optionText": {
    operation: (x) =>
      `askForm("q", fields: { n: { type: "boolean", options: [{ value: false, text: ${x} }, { value: true, text: "yes" }] } })`,
    lines: bound("r"),
    request: {
      kind: "form",
      asked: true,
      shows: (action, text) =>
        action.ui?.fields
          ?.find((one) => one.id === "n")
          ?.options?.find((option) => option.value === false)?.text === text,
    },
  },
};

/** The statement lines of `position` with `operand`, and the line holding `site`, marked for `spanIn`. */
function written(
  position: Position,
  operand: string,
  site: Site,
): { lines: readonly string[]; at: string } {
  const template = TEMPLATES[position.id]!;
  const lines = (template.lines ?? say)(template.operation(operand));
  const mark = (text: string) => `«${text}»`;
  // (an instruction with a block stands at its head, before the block)
  const headed = (text: string) =>
    text.includes(" {\n")
      ? `${mark(text.slice(0, text.indexOf(" {\n")))}${text.slice(text.indexOf(" {\n"))}`
      : mark(text);
  const inner =
    operand.startsWith("(") && operand.endsWith(")")
      ? `(${mark(operand.slice(1, -1))})`
      : mark(operand);
  const marked =
    site === "operand" || site === "read"
      ? (template.lines ?? say)(template.operation(site === "read" ? inner : mark(operand)))
      : site === "operation"
        ? (template.lines ?? say)(headed(template.operation(operand)))
        : lines.map((line, index) => (index === 0 ? headed(line) : line));
  return { lines, at: marked.find((line) => line.includes("«"))! };
}

// --- values, and what each operation makes of them (V30 §§4, 8, 13, 35; ERRORS.md) ---

type Value =
  | { readonly k: "integer" | "number"; readonly n: number }
  | { readonly k: "text"; readonly t: string }
  | { readonly k: "boolean"; readonly b: boolean }
  | { readonly k: "null" | "object" | "list" }
  | { readonly k: "duration"; readonly ms: number }
  | { readonly k: "angle"; readonly deg: number }
  | { readonly k: "calendarDuration"; readonly months: number };

const num = (n: number): Value => ({ k: Number.isInteger(n) ? "integer" : "number", n });
const text = (t: string): Value => ({ k: "text", t });
const OBJECT: Value = { k: "object" };
const NULL: Value = { k: "null" };
const isNumber = (value: Value): value is Extract<Value, { n: number }> =>
  value.k === "integer" || value.k === "number";

function hostOf(value: Value): Host {
  switch (value.k) {
    case "integer":
    case "number":
      return value.n;
    case "text":
      return value.t;
    case "boolean":
      return value.b;
    case "null":
      return null;
    case "object":
      return { kind: "object", properties: [{ name: "item", value: 1 }] };
    case "list":
      return { kind: "list", items: ["x"] };
    case "duration":
      return wholeDuration(value.ms);
    case "angle":
      return { kind: "angle", degrees: value.deg };
    case "calendarDuration":
      return calendarDuration({ months: value.months, days: 0, milliseconds: 0 });
  }
}

/** A value as the source writes it. */
function source(value: Value): string {
  switch (value.k) {
    case "integer":
    case "number":
      return String(value.n);
    case "text":
      return JSON.stringify(value.t);
    case "boolean":
      return String(value.b);
    case "null":
      return "null";
    case "object":
      return "{ item: 1 }";
    case "duration":
      return `(${value.ms / 1000} s)`;
    case "angle":
      return `(${value.deg} deg)`;
    case "calendarDuration":
      return `(${value.months} calendar months)`;
    case "list":
      throw new Error("no list is written");
  }
}

/** A value's text as `say` shows it: a duration's or calendar duration's below a minute or a year (V30 §35), an angle's
 * in degrees (V30 §4), `null` for an object or a list. */
function shownText(value: Value): string | null {
  const unit = (amount: number, word: string) =>
    `${amount} ${word}${Math.abs(amount) === 1 ? "" : "s"}`;
  switch (value.k) {
    case "integer":
    case "number":
      return String(value.n);
    case "text":
      return value.t;
    case "boolean":
      return String(value.b);
    case "null":
      return "null";
    case "duration":
      return value.ms === 0
        ? "0 seconds"
        : value.ms < 1000
          ? unit(value.ms, "millisecond")
          : unit(value.ms / 1000, "second");
    case "calendarDuration":
      return unit(value.months, "calendar month");
    case "angle":
      return `${value.deg}°`;
    default:
      return null;
  }
}

/** One step of a run: a said text, a fault by its code and site after the action's says, or a request after them. */
type Step =
  | { readonly said: string }
  | { readonly fault: string; readonly at: string; readonly said?: readonly string[] }
  | {
      readonly kind: string;
      readonly shows: string;
      readonly said: readonly string[];
      readonly waits?: false;
    };

/** What each numeric position's operation says of a number, by the position (angles in degrees, as the runtime's). */
const NUMBER_SAYS: Readonly<Record<string, (n: number) => string>> = {
  "callExpression:round.value": (n) => String(Math.round(n)),
  "callExpression:floor.value": (n) => String(Math.floor(n)),
  "callExpression:ceil.value": (n) => String(Math.ceil(n)),
  "callExpression:randomNormal.mean": (n) => String(n),
  "callExpression:sign.value": (n) => String(Math.sign(n)),
  "callExpression:exp.value": (n) => String(exp(n)),
  "callExpression:atan.value": (n) => `${atanDegrees(n)}°`,
  "callExpression:atan2.y": (n) => `${atan2Degrees(n, 1)}°`,
  "callExpression:atan2.x": (n) => `${atan2Degrees(1, n)}°`,
};

/** A conversion's result text (temporal ones by `.toISO()`), `undefined` for a value it does not convert. */
function converted(name: string, value: Value): string | undefined {
  const number = isNumber(value)
    ? value.n
    : value.k === "text" && /^-?\d+(\.\d+)?$/u.test(value.t)
      ? Number(value.t)
      : undefined;
  const isoText = (pattern: RegExp) =>
    value.k === "text" && pattern.test(value.t) ? value.t : undefined;
  switch (name) {
    case "toNumber":
      return number === undefined ? undefined : String(number);
    case "toInteger":
      return number === undefined ? undefined : String(Math.trunc(number));
    case "toBoolean":
      return value.k === "boolean"
        ? String(value.b)
        : value.k === "text" && (value.t === "true" || value.t === "false")
          ? value.t
          : undefined;
    case "toString":
      return value.k === "object" || value.k === "list" ? undefined : (shownText(value) ?? "");
    case "toDate":
      return isoText(/^\d{4}-\d{2}-\d{2}$/u);
    case "toTime":
      return isoText(/^\d{2}:\d{2}$/u);
    case "toDateTime":
      return isoText(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/u);
    case "toAbsoluteDateTime":
      return isoText(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/u);
  }
  throw new Error(name);
}

/** What `position`'s operation does with `value` (`fallback`: a conversion's default's text), the operand `operand`. */
function stepAt(position: Position, value: Value, operand: string, fallback?: string): Step {
  const template = TEMPLATES[position.id]!;
  if (position.cls === "number") {
    // (`callNumbers`: a value that is not a number)
    if (!isNumber(value))
      return { fault: "TSV043", at: written(position, operand, "operation").at };
    return { said: NUMBER_SAYS[position.id]!(value.n) };
  }
  if (position.cls === "conversion") {
    const result = converted(position.name, value) ?? fallback;
    if (result === undefined)
      return { fault: "TSR058", at: written(position, operand, "operation").at };
    return { said: result };
  }
  const site = template.site ?? "operation";
  if (value.k === "object" || (value.k === "list" && position.id !== "stringLiteral:interpolation"))
    // (`${…}` takes no object; `fieldText` no list, `visibleText` no object; an ask's question said before its other texts)
    return position.id === "stringLiteral:interpolation"
      ? { fault: "TSV042", at: written(position, operand, "read").at }
      : {
          fault: template.button === true && value.k === "object" ? "TSR052" : "TSR021",
          at: written(position, operand, site).at,
          said: template.request?.asked === true ? ["q"] : [],
        };
  const shown = value.k === "list" ? "x" : (shownText(value) ?? "");
  const request = template.request;
  if (request === undefined) return { said: shown };
  return {
    kind: request.kind,
    shows: shown,
    said: [
      ...(request.asked === true ? ["q"] : []),
      ...(request.says === undefined ? [] : [request.says(shown)]),
    ],
    ...(request.waits === false ? { waits: false as const } : {}),
  };
}

/** What a run ends with: its status, its fault's code and site, its says in order, and a request's kind and text. */
/** A run's said text, or a request it goes on past, with its kind and text. */
type Said = string | { readonly request: string; readonly shown: string };

interface Ended {
  readonly status: "halted" | "failed" | "waiting";
  readonly failure: { readonly code: string; readonly at: string } | null;
  readonly said: readonly Said[];
  readonly request?: { readonly kind: string; readonly shown: string };
}

function ended(steps: readonly Step[]): Ended {
  const says: Said[] = [];
  for (const step of steps) {
    if ("fault" in step)
      return {
        status: "failed",
        failure: { code: step.fault, at: step.at },
        said: [...says, ...(step.said ?? [])],
      };
    if ("shows" in step) {
      if (step.waits === false) {
        says.push(...step.said, { request: step.kind, shown: step.shows });
        continue;
      }
      return {
        status: "waiting",
        failure: null,
        said: [...says, ...step.said],
        request: { kind: step.kind, shown: step.shows },
      };
    }
    says.push(step.said);
  }
  return { status: "halted", failure: null, said: says };
}

// --- the inventory, from the code that decides the forms, before any case ---

/**
 * The product's operand forms, each by the operand as the identity view gives it, unwrapped: an untyped transfer's read,
 * and a division of outside data.
 */
const FORMS = {
  transfer: (written: Expression): boolean => written.kind === "identifier",
  division: (written: Expression): boolean =>
    written.kind === "binaryExpression" && written.operator === "/",
};
type Form = keyof typeof FORMS;

/**
 * The wrappers the gate reads through (it takes the operand as the identity view gives it, unwrapped):
 * none; the parentheses `unwrap` strips; and an identity call, which the view reads as its argument in parentheses
 * (`identity-view.ts`, r4-452), written directly, in parentheses, or nested.
 */
const WRAPPERS = [
  ["bare", (x: string) => x],
  ["parenthesized", (x: string) => `(${x})`],
  ["identity", (x: string) => `pass(${x})`],
  ["parenthesized identity", (x: string) => `(pass(${x}))`],
  ["nested identity", (x: string) => `pass(pass(${x}))`],
] as const;
/** The identity function the identity wrappers call. */
const PASS = ["function pass(q) {", "  return q", "}"];
/** A function the identity view does not rewrite (its body is not `return` of its parameter): a call's real result. */
const RESULT = ["function g(p) {", "  let held = p", "  return held", "}"];
/** Each ingress of a transfer's read, with the calls it can join at one place. */
const INGRESSES = [
  ["argument", 2],
  ["argument copy", 2],
  ["result", 1],
  ["result copy", 1],
] as const;
/** Each item class, with the calls it needs: a kind taken, outside data, a known kind not taken, `null`, and the mixes. */
const ITEMS = [
  ["fits", 1],
  ["outside", 1],
  ["wrong", 1],
  ["null", 1],
  ["mix outside", 2],
  ["mix wrong", 2],
  ["mix null", 2],
] as const;
type Wrapper = (typeof WRAPPERS)[number][0];
const wrap = (wrapper: Wrapper, x: string): string =>
  WRAPPERS.find(([name]) => name === wrapper)![1](x);
/** The source lines a wrapper needs before the case's own. */
const wrapperLines = (wrapper: Wrapper): readonly string[] =>
  wrapper.includes("identity") ? PASS : [];
type Ingress = (typeof INGRESSES)[number][0];
type ItemClass = (typeof ITEMS)[number][0];
const callsAt = (ingress: Ingress): number => INGRESSES.find(([name]) => name === ingress)![1];

/** Each transfer key's wrapper, ingress and item class at a position, a mix only where two calls join. */
const transferAxes = (position: Position): readonly (readonly [Wrapper, Ingress, ItemClass])[] =>
  WRAPPERS.map(([wrapper]) => wrapper)
    .filter((wrapper) => !excluded(position, wrapper))
    .flatMap((wrapper) =>
      INGRESSES.flatMap(([ingress, calls]) =>
        ITEMS.filter(([item, needed]) => needed <= calls && !internal(position, ingress, item)).map(
          ([item]) => [wrapper, ingress, item] as const,
        ),
      ),
    );

/**
 * A result's outside data at `${…}`: its key compared the transfers' own answer, internal to the analysis, so it went
 * (#6372, 102995 point 3); the same read through an argument, and a result's fitting value there, stay.
 */
const internal = (position: Position, ingress: Ingress, item: ItemClass): boolean =>
  position.id === "stringLiteral:interpolation" &&
  ingress.startsWith("result") &&
  item === "outside";

/** The grammar's exclusion: the parentheses of `showButton (x)` are the button's own (V30 §21), so none are around `x`. */
const excluded = (position: Position, wrapper: Wrapper): boolean =>
  wrap(wrapper, "x").startsWith("(") && position.kind.startsWith("showButton");

/** One literal per kind a `/` row takes as its known operand (`OPERATOR_ROWS`); a kind without one fails here. */
const LITERALS: Readonly<Record<string, Value>> = {
  integer: num(2),
  number: num(2.5),
  duration: { k: "duration", ms: 2000 },
  calendarDuration: { k: "calendarDuration", months: 2 },
  angle: { k: "angle", deg: 2 },
};
const SLASH = OPERATOR_ROWS.filter((row) => row.operator === "/");
const sides = (index: number): string[] => [...new Set(SLASH.map((row) => row.operands[index]!))];

interface Division {
  readonly key: string;
  readonly left: Value | typeof HOST | "deferred";
  readonly right: Value | typeof HOST;
}

/**
 * The slash's cases: outside data beside each known operand kind of `OPERATOR_ROWS`' `/` rows, on either side (a
 * definite number on the left is `operationItems`' own branch, ADR 0021 rule 1.7); its two other branches, every
 * operand unknown and a deferred one (a transfer's read divided); and a zero exact duration over outside data.
 */
const DIVISIONS: readonly Division[] = [
  ...sides(1).map(
    (kind) => ({ key: `outside / ${kind}`, left: HOST, right: LITERALS[kind]! }) as const,
  ),
  ...sides(0).map(
    (kind) => ({ key: `${kind} / outside`, left: LITERALS[kind]!, right: HOST }) as const,
  ),
  { key: "outside / outside", left: HOST, right: HOST },
  { key: "deferred / integer", left: "deferred", right: num(2) },
  { key: "zero duration / outside", left: { k: "duration", ms: 0 }, right: HOST },
];
const FALLBACKS = ["none", "fitting", "null"] as const;
type Fallback = (typeof FALLBACKS)[number];

/** A conversion's fitting fallback by its contract's result, and its text through `.toISO()` or `say`. */
const FITTING: { readonly [K in ConversionResult]: readonly [written: string, shown: string] } = {
  string: ['"none"', "none"],
  // (a whole number is no default `toNumber` takes on the route: its existing refusal, the built-ins' witnesses)
  number: ["0.5", "0.5"],
  integer: ["0", "0"],
  boolean: ["false", "false"],
  date: ['toDate("2026-11-24")', "2026-11-24"],
  time: ['toTime("11:24")', "11:24"],
  datetime: ['toDateTime("2026-11-24T11:24")', "2026-11-24T11:24"],
  absoluteDateTime: ['toAbsoluteDateTime("2026-11-24T11:24:00Z")', "2026-11-24T11:24:00Z"],
  regex: ['toRegex("a")', "a"],
};
const fittingOf = (position: Position): readonly [string, string] => {
  assert.ok(isConversion(position.name), position.id);
  const result = CONVERSIONS[position.name].result;
  assert.ok(result !== "unknown", position.id);
  return FITTING[result];
};

/** Each form's keys at a position. */
const PARTS: { readonly [F in Form]: (position: Position) => readonly string[] } = {
  transfer: (position) => [
    ...transferAxes(position).map(
      ([wrapper, ingress, item]) => `transfer ${position.id} ${wrapper} ${ingress} ${item}`,
    ),
    ...(position.cls === "conversion"
      ? (["fitting", "null"] as const).map(
          (fallback) => `transfer ${position.id} fallback ${fallback}`,
        )
      : []),
  ],
  division: (position) =>
    position.cls === "shown"
      ? []
      : WRAPPERS.flatMap(([wrapper]) =>
          DIVISIONS.flatMap((division) =>
            (position.cls === "conversion" ? FALLBACKS : (["none"] as const)).map(
              (fallback) => `division ${position.id} ${wrapper} ${division.key} ${fallback}`,
            ),
          ),
        ),
};

const inventory = (): string[] =>
  CHECKED.flatMap((position) => Object.values(PARTS).flatMap((part) => part(position)));

// --- the cases ---

interface Play {
  readonly hosts: Readonly<Record<string, Host>>;
  readonly ended: Ended;
}

interface Case {
  readonly key: string;
  readonly source: string;
  readonly globals?: readonly string[];
  /** the key's slot and form, checked on the parsed source before the case counts */
  readonly operand?: { readonly position: Position; readonly text: string; readonly form: Form };
  readonly answer:
    | { readonly refused: string; readonly at: string }
    | { readonly erred: string; readonly at: string }
    | readonly Play[];
  /** a plan's diagnostics, each stated, in order */
  readonly warns?: readonly Stated[];
  /** a refused key's planning control, another key */
  readonly control?: string;
  /** where V30's answer differs from today's, what holds the key (`HOLDS`) */
  readonly held?: Hold;
  /** what a run picks it by (`taken`) */
  readonly axes?: {
    /** its form, a space and its position */
    readonly at: string;
    readonly wrapper: Wrapper;
    /** whether it plays the widest hosts */
    readonly strong: boolean;
    /** played under every wrapper */
    readonly always?: boolean;
    /** whether its position has rules of its own: any but a shown field */
    readonly own: boolean;
  };
}

/** Each class's fitting values over two calls. */
function fits(position: Position): readonly [Value, Value] {
  if (position.cls === "number") return [num(3), num(2.25)];
  if (position.cls === "shown") return [text("Sure"), num(2.5)];
  const rows: Readonly<Record<string, readonly [Value, Value]>> = {
    toNumber: [text("12"), num(2.5)],
    toInteger: [text("12"), num(2.5)],
    toBoolean: [text("true"), { k: "boolean", b: true }],
    toDate: [text("2026-07-01"), text("2026-07-02")],
    toTime: [text("12:30"), text("13:45")],
    toDateTime: [text("2026-07-01T12:30"), text("2026-07-02T13:45")],
    toAbsoluteDateTime: [text("2026-07-01T12:00:00Z"), text("2026-07-02T12:00:00Z")],
  };
  return position.name === "toString" ? [text("Sure"), num(2.5)] : rows[position.name]!;
}

/** Outside values a run receives: a fitting one, an invalid text, a number, `true`, `null`, an object, a list. */
function outsideValues(position: Position): readonly Value[] {
  return [
    fits(position)[0],
    text("word"),
    num(2.25),
    { k: "boolean", b: true },
    NULL,
    OBJECT,
    ...(position.cls === "shown" ? [{ k: "list" } as const] : []),
  ];
}

function callsOf(position: Position, item: ItemClass): readonly (Value | typeof HOST)[] {
  const [a, b] = fits(position);
  const calls: Readonly<Record<ItemClass, readonly (Value | typeof HOST)[]>> = {
    fits: [a, b],
    outside: [HOST, HOST],
    wrong: [OBJECT, OBJECT],
    null: [NULL, NULL],
    "mix outside": [HOST, a],
    "mix wrong": [a, OBJECT],
    "mix null": [a, NULL],
  };
  return calls[item];
}

/** A diagnostic as a case states it: by severity, code and site, and by its sentence where it gives one. */
type Stated = Written | readonly [severity: string, code: string, at: string];

/**
 * Where the route still refuses a known wrong kind (#5691): at a call that refuses a division of unknown operands, and
 * elsewhere an object a copy or a result brings; it plans one a parameter reads directly, and a `null` either way.
 */
const routeRefuses = (position: Position, ingress: Ingress, object: boolean): boolean =>
  (position.cls !== "shown" && !dividesUnknown(position)) || (object && ingress !== "argument");

/** The line of `position`'s use that holds `read` inside `wrapper`, the read alone marked. */
function markedRead(position: Position, wrapper: Wrapper, read: string): string {
  const { operation, lines = say } = TEMPLATES[position.id]!;
  return lines(operation(wrap(wrapper, `«${read}»`))).find((line) => line.includes("«"))!;
}

function transferCase(
  position: Position,
  wrapper: Wrapper,
  ingress: Ingress,
  item: ItemClass,
): Case {
  const key = `transfer ${position.id} ${wrapper} ${ingress} ${item}`;
  const argument = ingress.startsWith("argument");
  const copied = ingress.endsWith("copy");
  const read = copied ? "w" : argument ? "p" : "v";
  const operand = wrap(wrapper, read);
  const calls = callsOf(position, item).slice(0, callsAt(ingress));
  const arg = (value: Value | typeof HOST): string => (value === HOST ? HOST : source(value));
  const { lines } = written(position, operand, "operand");
  const body = [...(copied ? [`let w = ${argument ? "p" : "v"}`] : []), ...lines];
  const text = [
    ...wrapperLines(wrapper),
    ...(argument
      ? [
          "function f(p) {",
          ...body.map((line) => `  ${line}`),
          "}",
          ...calls.map((value) => `f(${arg(value)})`),
        ]
      : [...RESULT, `let v = g(${arg(calls[0]!)})`, ...body]),
  ]
    .concat("exit")
    .join("\n");
  const base = {
    key,
    source: text,
    operand: { position, text: operand, form: "transfer" as const },
    axes: {
      at: `transfer ${position.id}`,
      wrapper,
      strong: item === "outside",
      own: position.cls !== "shown" || position.id === "stringLiteral:interpolation",
    },
  };
  const known = calls.filter((value): value is Value => value !== HOST);
  // (text that reaches a conversion may not convert, and so may another kind beside it: V30 §13's warning at the read)
  const unsure =
    position.cls === "conversion" &&
    position.name !== "toString" &&
    known.some((value) => value.k === "text") &&
    !known.some((value) => value.k === "null");
  // (a known kind the position does not take, an object or a `null` it takes none of: V30's error at the operand, by
  // the diagnostics table's code, TSV042 for a value it cannot show, held; 103336)
  if (
    !unsure &&
    known.some((value) => value.k === "object" || (value.k === "null" && !position.takesNull))
  ) {
    const code = position.cls === "shown" ? "TSV042" : "TSV043";
    return {
      ...base,
      answer: { erred: code, at: written(position, operand, "operand").at },
      held: routeRefuses(
        position,
        ingress,
        known.some((value) => value.k === "object"),
      )
        ? "refused"
        : code === "TSV042"
          ? "unshown"
          : "unsupported",
    };
  }
  // (outside data at `${…}` warns at the read; outside data beside a known kind at a parameter without a written type
  // warns at the call that brings it, checked where it is used; outside data alone warns at the use, V30 §13)
  const interpolation = position.id === "stringLiteral:interpolation";
  const warns: Stated[] = [
    ...(interpolation && calls.includes(HOST)
      ? [["warning", "TSV042", `"\${${wrap(wrapper, `«${read}»`)}}"`] as const]
      : []),
    ...((item === "outside" && !interpolation) || unsure
      ? [["warning", "TSV078", markedRead(position, wrapper, read)] as const]
      : []),
    ...(argument && item === "mix outside" ? [["warning", "TSV078", `f(«${HOST}»)`] as const] : []),
  ];
  const hosts = calls.includes(HOST) ? outsideValues(position) : [null];
  return {
    ...base,
    ...(warns.length === 0 ? {} : { warns }),
    answer: hosts.map((host) => ({
      hosts: host === null ? {} : { hostValue: hostOf(host) },
      ended: ended(calls.map((value) => stepAt(position, value === HOST ? host! : value, operand))),
    })),
  };
}

/** A conversion's copied result of outside data with a fallback: the fallback's text where the value does not convert. */
function fallbackCase(position: Position, fallback: "fitting" | "null"): Case {
  const key = `transfer ${position.id} fallback ${fallback}`;
  const [fitting, shown] = fittingOf(position);
  const operandText = `w, default: ${fallback === "null" ? "null" : fitting}`;
  const lines = written(position, operandText, "operand").lines;
  const text = [...RESULT, "let v = g(hostValue)", "let w = v", ...lines, "exit"].join("\n");
  const base = { key, source: text, operand: { position, text: "w", form: "transfer" as const } };
  // (V30 §18 permits `default: null`, which the route refuses by name: held with V30's plan, `null` where the value does
  // not convert, or its error where the optional result is read for its text)
  if (fallback === "null")
    return nullableRead(position)
      ? { ...base, answer: NULLABLE_READ, held: "refused" }
      : {
          ...base,
          answer: outsideValues(position).map((host) => ({
            hosts: { hostValue: hostOf(host) },
            ended: ended([stepAt(position, host, operandText, "null")]),
          })),
          held: "refused",
        };
  return {
    ...base,
    answer: outsideValues(position).map((host) => ({
      hosts: { hostValue: hostOf(host) },
      ended: ended([stepAt(position, host, operandText, shown)]),
    })),
  };
}

const ARITHMETIC = ["integer", "number", "duration", "angle", "calendarDuration"];
const isZero = (value: Value): boolean =>
  (isNumber(value) && value.n === 0) ||
  (value.k === "duration" && value.ms === 0) ||
  (value.k === "angle" && value.deg === 0) ||
  (value.k === "calendarDuration" && value.months === 0);

/**
 * `/` as the script runs (V30 §4, §35; ERRORS.md): a number of numbers or of one family; a duration, an angle or a
 * calendar duration over a number; `TSR027` for an operand that is no number beside a number (`side`: which), `TSR009`
 * for a pair that cannot combine (a calendar duration over zero or to a part that is not whole included), `TSR036` for
 * another zero divisor.
 */
function quotient(
  left: Value,
  right: Value,
): Value | { readonly fault: string; readonly side?: 0 | 1 } {
  if (!ARITHMETIC.includes(left.k) || !ARITHMETIC.includes(right.k)) {
    // (`binaryValues`: an angle or a duration on either side takes its own rules; else each operand must be a number)
    const unit = (value: Value) =>
      value.k === "duration" || value.k === "angle" || value.k === "calendarDuration";
    if (unit(left) || unit(right)) return { fault: "TSR009" };
    return { fault: "TSR027", side: isNumber(left) ? 1 : 0 };
  }
  if (isNumber(right)) {
    if (left.k === "calendarDuration")
      return right.n === 0 || !Number.isInteger(left.months / right.n)
        ? { fault: "TSR009" }
        : { k: "calendarDuration", months: left.months / right.n };
    if (right.n === 0) return { fault: "TSR036" };
    if (isNumber(left)) return { k: "number", n: left.n / right.n };
    if (left.k === "duration") return { k: "duration", ms: left.ms / right.n };
    if (left.k === "angle") return { k: "angle", deg: left.deg / right.n };
  }
  if (left.k !== right.k || isNumber(left)) return { fault: "TSR009" };
  if (isZero(right)) return { fault: left.k === "calendarDuration" ? "TSR009" : "TSR036" };
  if (left.k === "duration" && right.k === "duration")
    return { k: "number", n: left.ms / right.ms };
  if (left.k === "angle" && right.k === "angle") return { k: "number", n: left.deg / right.deg };
  if (left.k === "calendarDuration" && right.k === "calendarDuration")
    return { k: "number", n: left.months / right.months };
  return { fault: "TSR009" };
}

const DIVISION_HOSTS: readonly Value[] = [
  num(2),
  num(0),
  num(2.5),
  { k: "duration", ms: 1000 },
  { k: "angle", deg: 2 },
  { k: "calendarDuration", months: 2 },
  { k: "boolean", b: false },
  NULL,
  text("3"),
];

/** A site in `expression`, a written `/`: the operand `side` names, else the quotient. */
function siteIn(expression: string, side: 0 | 1 | undefined): string {
  const [left, right] = expression.split(" / ");
  return side === undefined
    ? `«${expression}»`
    : side === 0
      ? `«${left}» / ${right}`
      : `${left} / «${right}»`;
}

/** The calls whose argument the route still refuses where a division of no known kind reaches it (#5691). */
const REFUSES_UNKNOWN = new Set(["atan", "atan2", "exp", "sign"]);
/** Whether the route plans a division of operands of no known kind at `position`: one that takes a number. */
const dividesUnknown = (position: Position): boolean =>
  position.takes.includes("number") && !REFUSES_UNKNOWN.has(position.name);
/** Whether a conversion's optional result is read for its text (`r.toISO()`): with `default: null`, V30's error there. */
const nullableRead = (position: Position): boolean => TEMPLATES[position.id]!.lines === iso;
/** That error: a method of a value that may be `null` (V30 §18; the diagnostics table's TSV043). */
const NULLABLE_READ = { erred: "TSV043", at: "say «r».toISO()" } as const;

function divisionCase(
  position: Position,
  wrapper: Wrapper,
  division: Division,
  fallback: Fallback,
): Case {
  const key = `division ${position.id} ${wrapper} ${division.key} ${fallback}`;
  const side = (value: Value | typeof HOST | "deferred"): string =>
    value === HOST ? HOST : value === "deferred" ? "m" : source(value);
  const expression = `${side(division.left)} / ${side(division.right)}`;
  const [fitting, shown] = position.cls === "conversion" ? fittingOf(position) : ["", ""];
  const extra =
    fallback === "fitting" ? `, default: ${fitting}` : fallback === "null" ? ", default: null" : "";
  const operand = wrap(wrapper, expression);
  const { lines } = written(position, `${operand}${extra}`, "operand");
  const deferred = division.left === "deferred";
  const text = [
    ...wrapperLines(wrapper),
    ...(deferred
      ? ["function f(m) {", ...lines.map((line) => `  ${line}`), "}", "f(120)", "f(hostValue)"]
      : lines),
  ]
    .concat("exit")
    .join("\n");
  const base = {
    key,
    source: text,
    operand: { position, text: operand, form: "division" as const },
    axes: {
      at: `division ${position.id}`,
      wrapper,
      strong: division.key === "outside / integer",
      always:
        fallback === "none" &&
        (division.left === "deferred" || (division.left === HOST && division.right === HOST)),
      own: true,
    },
  };
  const { left, right } = division;
  const outsideBoth = left === HOST && right === HOST;
  // (the text a conversion's default gives where the value does not convert)
  const fallbackShown = fallback === "none" ? undefined : fallback === "null" ? "null" : shown;
  const isoNull = fallback === "null" && nullableRead(position);
  // (operands of no known kind, a deferred one, a transfer's read divided, or two outside values where the position takes
  // no unknown: each warns, and the quotient warns where no default stands in; where the route refuses them, or a
  // `default: null` V30 §18 permits, held with the answer V30 gives, its `null` where the conversion fails: 103336)
  if (left === "deferred" || (outsideBoth && !position.anyUnknown)) {
    const held = !dividesUnknown(position) || fallback === "null";
    const at = (side: 0 | 1) => ["warning", "TSV043", siteIn(expression, side)] as const;
    const sideWarnings = [at(0), ...(left === "deferred" ? [] : [at(1)])];
    if (isoNull) return { ...base, answer: NULLABLE_READ, warns: sideWarnings, held: "refused" };
    // (a deferred read's divisor is the written integer; `f(120)` runs before `f(hostValue)`)
    const divisor = (host: Value): Value => (right === HOST ? host : right);
    // (a quotient whose every kind the position does not take, with no default: V30 §13's error, the route's refusal)
    const fitting = DIVISION_HOSTS.some((host) => {
      const q = quotient(host, divisor(host));
      return !("fault" in q) && position.takes.includes(q.k);
    });
    if (!fitting && fallback === "none")
      return {
        ...base,
        answer: { erred: "TSV043", at: operand },
        warns: sideWarnings,
        held: "refused",
      };
    const step = (l: Value, r: Value): Step => {
      const q = quotient(l, r);
      return "fault" in q
        ? { fault: q.fault, at: siteIn(expression, q.side) }
        : stepAt(position, q, `${operand}${extra}`, fallbackShown);
    };
    return {
      ...base,
      warns: [
        at(0),
        ...(fallback === "none"
          ? [["warning", "TSV078", siteIn(expression, undefined)] as const]
          : []),
        ...(left === "deferred" ? [] : [at(1)]),
      ],
      answer: DIVISION_HOSTS.map((host) => ({
        hosts: { hostValue: hostOf(host) },
        ended: ended(
          left === "deferred"
            ? [step(num(120), divisor(host)), step(host, divisor(host))]
            : [step(host, host)],
        ),
      })),
      ...(held ? { held: "refused" as const } : {}),
    };
  }
  const each = (host: Value) =>
    quotient(left === HOST ? host : left, right === HOST ? host : right);
  const kinds = new Set(
    DIVISION_HOSTS.flatMap((host) => {
      const q = each(host);
      return "fault" in q ? [] : [q.k];
    }),
  );
  // (two outside values give an unknown without a place: a row that takes any unknown admits it, the branch above)
  const admitted = outsideBoth || [...kinds].some((kind) => position.takes.includes(kind));
  const statement = lines.find((line) => line.includes(operand))!;
  // (each outside side warns, with today's sentence where the quotient plans)
  const sides = (sentence: boolean): Stated[] =>
    ([0, 1] as const).flatMap((side) => {
      const [value, other] = side === 0 ? [left, right] : [right, left];
      if (value !== HOST) return [];
      const site = siteIn(expression, side);
      return [
        sentence
          ? ([
              "warning",
              "TSV043",
              site,
              divides(statement, side, other === HOST ? null : [other.k]),
            ] as const)
          : (["warning", "TSV043", site] as const),
      ];
    });
  // (a known number divided by outside data is a number whatever its right side, ADR 0021 rule 1.7: where the position
  // takes none and no default stands in, its compile error, #3971; so V30 gives a quotient whose every kind the position
  // does not take, where the route refuses it, held)
  const numberOverOutside =
    left !== HOST && isNumber(left) && right === HOST && !position.takes.includes("number");
  if ((numberOverOutside || !admitted) && fallback === "none")
    return {
      ...base,
      answer: {
        erred: /^ask(Text|Number|Integer|Choice)\.prefill$/.test(position.slot)
          ? "TSV039"
          : "TSV043",
        at: operand,
      },
      warns: sides(false),
      ...(numberOverOutside ? {} : { held: "refused" as const }),
    };
  if (isoNull) return { ...base, answer: NULLABLE_READ, warns: sides(false), held: "refused" };
  // (a quotient that may also be a kind the position does not take, or that is of two outside values and so of no known
  // kind, is checked there, V30 §12 and §13: it warns where no default stands in)
  const checked: readonly Stated[] =
    fallback === "none" &&
    (outsideBoth || [...kinds].some((kind) => !position.takes.includes(kind)))
      ? [["warning", "TSV078", siteIn(expression, undefined)]]
      : [];
  return {
    ...base,
    warns: [...sides(true), ...checked],
    answer: DIVISION_HOSTS.map((host) => {
      const q = each(host);
      if ("fault" in q)
        return {
          hosts: { hostValue: hostOf(host) },
          ended: ended([{ fault: q.fault, at: siteIn(expression, q.side) }]),
        };
      return {
        hosts: { hostValue: hostOf(host) },
        ended: ended([stepAt(position, q, `${operand}${extra}`, fallbackShown)]),
      };
    }),
    ...(!admitted || fallback === "null" ? { held: "refused" as const } : {}),
  };
}

/** Each form's cases at a position. */
const BUILDERS: { readonly [F in Form]: (position: Position) => readonly Case[] } = {
  transfer: (position) => [
    ...transferAxes(position).map(([wrapper, ingress, item]) =>
      transferCase(position, wrapper, ingress, item),
    ),
    ...(position.cls === "conversion"
      ? (["fitting", "null"] as const).map((fallback) => fallbackCase(position, fallback))
      : []),
  ],
  division: (position) =>
    position.cls === "shown"
      ? []
      : WRAPPERS.flatMap(([wrapper]) =>
          DIVISIONS.flatMap((division) =>
            (position.cls === "conversion" ? FALLBACKS : (["none"] as const)).map((fallback) =>
              divisionCase(position, wrapper, division, fallback),
            ),
          ),
        ),
};

// --- judging a case ---

/** The operand at `position`'s slot in the parsed source: its text and form must be the key's. */
function operandProblem(c: Case): string | null {
  if (c.operand === undefined) return null;
  const request = coreRequest([{ path: MAIN, source: `${c.source}\n` }], c.globals ?? [HOST]);
  if (request === null) return "does not parse";
  // (the gate reads the identity view, an identity call as its argument in parentheses: so does this check)
  const index = new SliceIndex(identityView(request).request.files.map((file) => file.program));
  const nodes = [
    ...index.statements,
    ...index.asks,
    ...index.buttons,
    ...index.interpolated,
    ...index.calls,
    ...index.commands,
  ];
  const all: Expression[] = nodes
    .filter((node) => node.kind === c.operand!.position.kind)
    .flatMap((node) =>
      positionsOf(node)
        .filter(([slot]) => slot === c.operand!.position.slot)
        .map(([, operand]) => operand),
    );
  const text = (operand: Expression) =>
    `${c.source}\n`.slice(operand.span.start.offset, operand.span.end.offset);
  // (another operand at the slot, a second option's text or a typed fallback's own conversion, is not the key's)
  const found = all.filter((operand) => text(operand) === c.operand!.text);
  if (found.length !== 1) return `${found.length} operands ${c.operand.text} at the slot`;
  return FORMS[c.operand.form](unwrap(found[0]!)) ? null : `the slot holds no ${c.operand.form}`;
}

/** A request's action as `Action` reads it (its JSON, every field checked where it is read). */
function actionOf(action: unknown): Action {
  const read: Action = JSON.parse(JSON.stringify(action));
  return read;
}

/** A run's says, requests (by kind) and faults (by code, file and offsets), in the order its events give them. */
function traceOf(events: readonly GeneratedEvent[]): string[] {
  return events.flatMap((event) =>
    event.kind === "say"
      ? [`say ${event.text}`]
      : event.kind === "actionRequested"
        ? [`request ${String(actionOf(event.action).interactionKind ?? event.action.kind)}`]
        : event.kind === "runtimeFailure"
          ? [
              `fault ${event.code}@${event.path}:${event.span.start.offset}:${event.span.end.offset}`,
            ]
          : [],
  );
}

function endOf(plan: InstructionPlan, hosts: Readonly<Record<string, Host>>) {
  const result = firstStop(plan, { globals: hosts });
  return {
    status: result.status,
    trace: traceOf(result.events),
    requests: result.events.flatMap((event) =>
      event.kind === "actionRequested" ? [actionOf(event.action)] : [],
    ),
  };
}

type Outcome =
  | {
      readonly refused: string;
      readonly path: string;
      readonly start: number;
      readonly end: number;
    }
  | { readonly plan: InstructionPlan | null; readonly diagnostics: readonly string[] };

/** A compilation's diagnostics, each whole: severity, code, file path, offsets and message. */
const diagnosticsOf = (result: ProjectCompilationResult): string[] =>
  result.diagnostics.map(
    ({ severity, code, path, span, message }) =>
      `${severity} ${code}@${path}:${span.start.offset}:${span.end.offset} ${message}`,
  );

function routed(source: string, globals: readonly string[]): Outcome[] {
  const files = [{ path: MAIN, source }];
  return HELD_MODES.map((mode) =>
    mode.run((): Outcome => {
      try {
        const result = compileProjectWithBackend(files, { globals: [...globals] }, CORE_BACKEND);
        return { plan: result.plan, diagnostics: diagnosticsOf(result) };
      } catch (error) {
        if (!(error instanceof CandidateOutsideSlice)) throw error;
        return {
          refused: error.what,
          path: error.path,
          start: error.site.start,
          end: error.site.end,
        };
      }
    }),
  );
}

/** Each difference of a case from its stated answer; none where it holds. */
function judged(c: Case, template: Template | undefined): string[] {
  const globals = c.globals ?? [HOST];
  const source = `${c.source}\n`;
  const problems: string[] = [];
  const parsed = operandProblem(c);
  if (parsed !== null) problems.push(parsed);
  const modes = routed(source, globals);
  const first = modes[0]!;
  for (const [index, mode] of modes.entries())
    if (JSON.stringify(mode) !== JSON.stringify(first))
      problems.push(`${HELD_MODES[index]!.name} differs`);
  // (each diagnostic by severity, code and site, in source order, and by its sentence where the case states one; an
  // error first where it shares a start with a warning)
  const stated = [
    ...("erred" in c.answer ? [["error", c.answer.erred, c.answer.at] as const] : []),
    ...(c.warns ?? []),
  ]
    .map(([severity, code, at, sentence]: Stated) =>
      (({ start, end }) =>
        [start, `${severity} ${code}@${MAIN}:${start}:${end}`, sentence] as const)(
        spanIn(source, at),
      ),
    )
    .toSorted(([a], [b]) => a - b)
    .map(([, head, sentence]) => [head, sentence] as const);
  const compiled = (real: readonly string[]): string | null =>
    stated.length === real.length &&
    stated.every(([head, sentence], index) =>
      sentence === undefined
        ? real[index]!.startsWith(`${head} `)
        : real[index] === `${head} ${sentence}`,
    )
      ? null
      : `expected ${JSON.stringify(stated.map(([head, sentence]) => (sentence === undefined ? head : `${head} ${sentence}`)))}, got ${JSON.stringify(real)}`;
  if ("erred" in c.answer) {
    if ("refused" in first || first.plan !== null)
      problems.push(
        `expected no plan, got ${JSON.stringify("refused" in first ? first : "a plan")}`,
      );
    else {
      const problem = compiled(first.diagnostics);
      if (problem !== null) problems.push(problem);
    }
    return problems;
  }
  if ("refused" in c.answer) {
    const at = spanIn(source, c.answer.at);
    if (
      !("refused" in first) ||
      first.refused !== c.answer.refused ||
      first.path !== MAIN ||
      first.start !== at.start ||
      first.end !== at.end
    )
      problems.push(
        `expected refused ${c.answer.refused} at ${c.answer.at}, got ${JSON.stringify("refused" in first ? first : "a compile")}`,
      );
    return problems;
  }
  if ("refused" in first || first.plan === null)
    return [
      ...problems,
      `expected a plan, got ${JSON.stringify("refused" in first ? first : "errors")}`,
    ];
  const problem = compiled(first.diagnostics);
  if (problem !== null) problems.push(problem);
  if (c.answer.length === 0) problems.push("no play");
  for (const { hosts, ended: expected } of c.answer) {
    const got = endOf(first.plan, hosts);
    const label = JSON.stringify(hosts);
    // (one ordered trace: the says and the requests the run goes on past, then the request or the fault that ends it)
    const trace = [
      ...expected.said.map((item) =>
        typeof item === "string" ? `say ${item}` : `request ${item.request}`,
      ),
      ...(expected.request === undefined ? [] : [`request ${expected.request.kind}`]),
      ...(expected.failure === null
        ? []
        : [
            (({ start, end }) => `fault ${expected.failure!.code}@${MAIN}:${start}:${end}`)(
              spanIn(source, expected.failure.at),
            ),
          ]),
    ];
    if (got.status !== expected.status || JSON.stringify(got.trace) !== JSON.stringify(trace))
      problems.push(
        `${label}: expected ${expected.status} ${JSON.stringify(trace)}, got ${got.status} ${JSON.stringify(got.trace)}`,
      );
    // (each request the run opens, in order, shows its text: those it goes on past, then the one it waits at)
    const wanted = [
      ...expected.said.flatMap((item) =>
        typeof item === "string" ? [] : [{ kind: item.request, shown: item.shown }],
      ),
      ...(expected.request === undefined ? [] : [expected.request]),
    ];
    for (const [index, { kind, shown }] of wanted.entries()) {
      const request = got.requests[index];
      if (request !== undefined && !(template?.request?.shows?.(request, shown) ?? true))
        problems.push(`${label}: expected ${kind} request ${index + 1} to show ${shown}`);
    }
  }
  return problems;
}

test("every checked position has its template and every template a checked position", () => {
  assert.deepEqual(CHECKED.map((position) => position.id).sort(), Object.keys(TEMPLATES).sort());
});

/** The product's cases, one per inventory key, built once for the tests that judge them. */
let built: readonly Case[] | undefined;
const productCases = (): readonly Case[] =>
  (built ??= CHECKED.flatMap((position) =>
    Object.values(BUILDERS).flatMap((builder) => builder(position)),
  ));

/**
 * The cases a run judges (`docs/TESTING.md`, "Sampled sweeps"): each one written bare, and at each position and form,
 * for each other wrapper, two in turn, one with the widest hosts and one other, and where the position has rules of its
 * own each kind of case under one wrapper in turn; every case under `SWEEP`.
 */
function taken(cases: readonly Case[]): readonly Case[] {
  if (SWEEP) return cases;
  const always = ({ axes }: Case): boolean =>
    axes === undefined || axes.wrapper === "bare" || axes.always === true;
  const kept = new Set(cases.filter(always));
  const turns = new Map<string, number>();
  const wrapped = Map.groupBy(
    cases.filter((c) => !always(c)),
    (c) => c.axes!.at,
  );
  for (const [at, here] of wrapped) {
    const form = at.split(" ")[0]!;
    const turn = turns.get(form) ?? 0;
    turns.set(form, turn + 1);
    const byWrapper = [...Map.groupBy(here, (c) => c.axes!.wrapper).values()];
    for (const [index, group] of byWrapper.entries())
      for (const strong of [true, false]) {
        const part = group.filter((c) => c.axes!.strong === strong);
        if (part.length > 0) kept.add(part[(turn + index) % part.length]!);
      }
    if (!here[0]!.axes!.own) continue;
    const kinds = Math.max(...byWrapper.map((group) => group.length));
    for (let kind = 0; kind < kinds; kind += 1) {
      // (a wrapper with a held row lists one kind fewer)
      const c = byWrapper[(kind + turn) % byWrapper.length]![kind];
      if (c !== undefined) kept.add(c);
    }
  }
  return [...kept];
}

/** Each difference of `cases` from their stated answers, the first 20. */
const differing = (cases: readonly Case[]): string[] =>
  cases
    .flatMap((c) =>
      judged(c, TEMPLATES[c.operand!.position.id]).map(
        (problem) => `${c.key}: ${problem}\n${c.source}`,
      ),
    )
    .slice(0, 20);

test("the product: every inventory key made once, each case a run judges its stated answer", () => {
  const cases = productCases();
  const keys = cases.map((c) => c.key);
  assert.equal(new Set(keys).size, keys.length, "a duplicate key");
  assert.deepEqual([...keys].sort(), [...inventory()].sort());
  assert.deepEqual(differing(taken(cases.filter((c) => c.held === undefined))), []);
});

for (const [hold, { title }] of Object.entries(HOLDS))
  test(title, () => {
    const held = productCases().filter((c) => c.held === hold);
    assert.ok(held.length > 0);
    assert.deepEqual(differing(held), []);
  });

/** An outside instant past the shown window (2101-07-01T12:00:00Z). */
const INSTANT: Host = { kind: "absoluteDateTime", epochMilliseconds: 4_149_777_600_000 };
const LATE = 'let v = toAbsoluteDateTime("2101-07-01T12:00:00Z")';
const plays = (...rows: readonly [Host, Ended][]): readonly Play[] =>
  rows.map(([hostValue, end]) => ({ hosts: { hostValue }, ended: end }));
const fails = (code: string, at: string): Ended => ({
  status: "failed",
  failure: { code, at },
  said: [],
});
const HALTED: Ended = { status: "halted", failure: null, said: [] };
const OBJECT_HOST: Host = hostOf(OBJECT);

/**
 * The clauses' controls outside the product, each with its answer: forms not on the list and places off it (refused by
 * name), divisions certain to fail, the positions with a domain (#4197), and the residual (#3728): limits within a taken
 * kind, and a fit the answer permits that no run reaching the use supplies, each stopped by the receiving operation.
 */
const CONTROLS: readonly Case[] = [
  {
    key: "T1 written",
    source: 'function f(m) {\n  let s: string = m\n  say "${s}"\n}\nf("a")\nf("b")\nexit',
    // (#4452: the written string's store is checked, so its read is text, which `${…}` takes)
    answer: plays(["x", { status: "halted", failure: null, said: ["a", "b"] }]),
  },
  {
    key: "T1 decided",
    source:
      'function f(m) {\n  let n = "a"\n  n = m\n  return round(n)\n}\nsay f(2)\nsay f(3)\nexit',
    answer: { refused: ARGUMENT, at: "round(«n»)" },
  },
  {
    key: "T1 property",
    source: "function f(p) {\n  let v = { n: p }\n  say round(v.n)\n}\nf(2)\nf(2.5)\nexit",
    answer: { refused: ARGUMENT, at: "v.n" },
  },
  {
    key: "T1 index",
    source: "function f(p) {\n  let v = [p]\n  say round(v[0])\n}\nf(2)\nf(2.5)\nexit",
    answer: { refused: ARGUMENT, at: "v[0]" },
  },
  {
    key: "T2 first",
    source: 'let o = { a: 1 }\nlet v = o.first\nsay "${v}"\nexit',
    answer: { refused: OPERAND, at: "${«v»}" },
  },
  {
    key: "T2 last",
    source: "let o = { a: 1 }\nlet v = o.last\nsay round(v)\nexit",
    answer: { refused: ARGUMENT, at: "round(«v»)" },
  },
  {
    key: "T3 shown list (#3144)",
    source: 'function f(m) {\n  say "${m}"\n}\nf(2)\nf([1])\nexit',
    // (V30 §16: `${…}` shows one element of a list)
    answer: plays(["x", { status: "halted", failure: null, said: ["2", "1"] }]),
  },
  {
    key: "P decimals",
    source: "function f(m) {\n  return round(2.567, decimals: m)\n}\nsay f(1)\nsay f(2)\nexit",
    answer: { refused: ARGUMENT, at: "decimals: «m»" },
  },
  {
    key: "D2 an angle beside a number",
    source: "say round((hostValue otherwise 2 deg) / 2)\nexit",
    answer: { refused: ARGUMENT, at: "(hostValue otherwise 2 deg) / 2" },
  },
  {
    key: "D2 a known duration",
    source: "let d = 5 s\nsay round(d / 2)\nexit",
    // (a known duration, which `round` does not take: today's error, #3971)
    answer: { erred: "TSV043", at: "d / 2" },
  },
  {
    key: "domain ln",
    source: 'say "${ln((0 s) / hostValue)}"\nexit',
    // (a duration over a duration is a number, V30 §35; that it is 0 here is a check of a value, V30 §13)
    warns: [
      ["warning", "TSV078", "«(0 s) / hostValue»"],
      ["warning", "TSV043", "(0 s) / «hostValue»"],
    ],
    answer: plays([2, fails("TSV043", "«ln((0 s) / hostValue)»")]),
  },
  {
    key: "domain sqrt",
    source: "function f(p) {\n  let v = p\n  say sqrt(v)\n}\nf(hostValue)\nf(hostValue)\nexit",
    answer: { refused: ARGUMENT, at: "sqrt(«v»)" },
  },
  {
    key: "within a kind: shown",
    source: `${LATE}\nsay "\${v}"\nexit`,
    answer: plays([INSTANT, fails("TSR063", '"${«v»}"')]),
  },
  {
    key: "within a kind: toString",
    source: `${LATE}\nsay toString(v, default: "fallback")\nexit`,
    answer: plays([INSTANT, fails("TSR063", 'toString(v, default: "fallback")')]),
  },
  {
    key: "within a kind: outside",
    source: 'say "${hostValue}"\nexit',
    warns: [
      [
        "warning",
        "TSV042",
        '"${«hostValue»}"',
        fromOutside("'${hostValue}' shows its value as text", HOST),
      ],
    ],
    answer: plays([INSTANT, fails("TSR063", '"${«hostValue»}"')]),
  },
  {
    key: "unreached fit: a guarded copy divided",
    source: "let copy = hostValue\nif hostValue is duration {\n  say round(copy / 2)\n}\nexit",
    warns: [
      [
        "warning",
        "TSV043",
        "round(«copy» / 2)",
        divides("say round(copy / 2)", 0, ["integer"], "copy"),
      ],
      ["warning", "TSV078", "round(«copy / 2»)"],
    ],
    answer: plays([wholeDuration(1000), fails("TSV043", "round(copy / 2)")], [6, HALTED]),
  },
  {
    key: "unreached fit: a guarded transfer",
    source:
      "function f(v) {\n  let w = v\n  if v is duration {\n    say round(w)\n  }\n}\nf(hostValue)\nf(hostValue)\nexit",
    answer: plays([wholeDuration(1000), fails("TSV043", "round(w)")], [6, HALTED]),
  },
  {
    key: "unreached fit: a guarded popup",
    source:
      "function f(v) {\n  let w = v\n  if v is object {\n    showPopup(message: w)\n  }\n}\nf(hostValue)\nf(hostValue)\nexit",
    answer: plays(
      [{ kind: "object", properties: [] }, fails("TSR021", "showPopup(message: w)")],
      [6, HALTED],
    ),
  },
  {
    key: "unreached fit: a divisor only zero",
    source: "say round(hostValue / (hostValue * 0))\nexit",
    // (the divisor's own warning, at `*`, beside the dividend's)
    warns: [
      [
        "warning",
        "TSV043",
        "«hostValue» / (",
        divides("say round(hostValue / (hostValue * 0))", 0, null),
      ],
      ["warning", "TSV078", "round(«hostValue / (hostValue * 0)»)"],
      [
        "warning",
        "TSV043",
        "(«hostValue» * 0)",
        fromOutside(
          "'*' needs a number, a duration, a calendar duration, or an angle",
          HOST,
          "Check that 'hostValue' is a number, a duration, a calendar duration, or an angle first. ",
        ),
      ],
    ],
    answer: plays([2, fails("TSR036", "hostValue / (hostValue * 0)")]),
  },
];

/**
 * An operation on outside data where its result is used (V30 §12, §13): of unknown type, so it plans with a warning there
 * and the run checks it, unless no result of the operation fits, which the route refuses.
 */
const RESULTS: readonly Case[] = [
  {
    key: "a product where a number is needed",
    source: "say round(hostValue * 2)\nexit",
    // (a product may be a duration too, which `*` lets pass: checked and warned of where it is used, V30 §12)
    warns: [
      ["warning", "TSV043", "«hostValue» * 2"],
      ["warning", "TSV078", "«hostValue * 2»"],
    ],
    answer: plays(
      [3, { status: "halted", failure: null, said: ["6"] }],
      [wholeDuration(1000), fails("TSV043", "«round(hostValue * 2)»")],
      ["3", fails("TSR027", "«hostValue» * 2")],
    ),
  },
  {
    key: "a product no result of which fits",
    source: "say round(5 s * hostValue)\nexit",
    answer: { refused: ARGUMENT, at: "5 s * hostValue" },
  },
  {
    key: "a quotient of outside data with a number to fall back on",
    source: "say round((hostValue otherwise 2) / 2)\nexit",
    // (the script's own 2 makes a number too, V30 §18: a kind that fits, whoever brings it)
    warns: [
      ["warning", "TSV043", "(«hostValue otherwise 2») / 2"],
      ["warning", "TSV078", "«(hostValue otherwise 2) / 2»"],
    ],
    answer: plays(
      [null, { status: "halted", failure: null, said: ["1"] }],
      [6, { status: "halted", failure: null, said: ["3"] }],
      [wholeDuration(1000), fails("TSV043", "«round((hostValue otherwise 2) / 2)»")],
    ),
  },
  {
    key: "a product into a parameter its default decides",
    source: "function f(p = 0) {\n  say round(p)\n}\nf(hostValue * 2)\nexit",
    warns: [
      ["warning", "TSV078", "round(«p»)"],
      ["warning", "TSV043", "«hostValue» * 2"],
    ],
    answer: plays(
      [3, { status: "halted", failure: null, said: ["6"] }],
      [wholeDuration(1000), fails("TSV043", "«round(p)»")],
    ),
  },
  {
    key: "a product into such a parameter, no result of which fits",
    source: "function f(p = 0) {\n  say round(p)\n}\nf(5 s * hostValue)\nexit",
    // (the default's own whole number is no result of the product)
    answer: { refused: ARGUMENT, at: "round(«p»)" },
  },
  {
    key: "a quotient where a whole number is required",
    source: "say pow(-1, hostValue / 2)\nexit",
    // (V30 §12: a quotient is a `number`, also a whole one, which the run's check would let pass; ruling 85907)
    answer: { refused: ARGUMENT, at: "hostValue / 2" },
  },
  {
    key: "a quotient there, beside another call's whole number",
    source: "function f(v) {\n  say pow(-8, v)\n}\nf(hostValue / 2)\nf(2)\nexit",
    // (the 2 that fits is no result of the quotient)
    answer: { refused: ARGUMENT, at: "pow(-8, «v»)" },
  },
  {
    key: "a quotient as an amount of calendar days",
    source: "let d = (hostValue / 2) calendar days\nexit",
    // (V30 §12: a whole number is required there, though the amount of any other unit may be a number)
    answer: { refused: "this unit expression", at: "(hostValue / 2) calendar days" },
  },
  {
    key: "a quotient beside the program's own duration",
    source: "say round((hostValue otherwise 2 s) / 2)\nexit",
    answer: { refused: ARGUMENT, at: "(hostValue otherwise 2 s) / 2" },
  },
];

test("an operation on outside data plans with a check where its result is used, unless none of its results fits", () => {
  const failures = RESULTS.flatMap((c) =>
    judged(c, undefined).map((problem) => `${c.key}: ${problem}`),
  );
  assert.deepEqual(failures, []);
});

test("each clause's control outside the product has its stated answer", () => {
  const failures = CONTROLS.flatMap((c) =>
    judged(c, undefined).map((problem) => `${c.key}: ${problem}`),
  );
  assert.deepEqual(failures, []);
});

const positionOf = (id: string): Position => CHECKED.find((position) => position.id === id)!;
const TO_INTEGER = positionOf("callExpression:toInteger.value");
const TO_STRING = positionOf("callExpression:toString.value");
const ROUND = positionOf("callExpression:round.value");
const DEFERRED_RIGHT = "function use(m) {\n  say toInteger(12 / m, default: 7)\n}\nuse(8)\n";
/** The deferred reads' planning control: the product's definite number beside outside data at `toInteger`. */
const NUMBER_LEFT = "division callExpression:toInteger.value bare integer / outside fitting";
const twice = (said: string): Ended => ({ status: "halted", failure: null, said: [said, said] });
const INGRESS_PLAYS = plays(
  [3, twice("3")],
  ["Sure", twice("Sure")],
  [OBJECT_HOST, twice("fallback")],
);

/** The computed known set's runs: `hostValue`, `anotherValue` and what `round(x / anotherValue)` does (V30 §4). */
const COMPUTED: readonly (readonly [Value, Value, Step])[] = [
  [num(6), num(2), { said: "2" }],
  [num(6), num(0), { fault: "TSR036", at: "«x / anotherValue»" }],
  [num(6), { k: "boolean", b: true }, { fault: "TSR027", at: "x / «anotherValue»" }],
  [{ k: "boolean", b: true }, num(2), { fault: "TSR027", at: "«hostValue» / 2" }],
  [{ k: "duration", ms: 1000 }, num(2), { fault: "TSV043", at: "«round(x / anotherValue)»" }],
];

/**
 * Item combinations from producers the inventory's axes do not reach (#3728): representative rows, each named by its
 * producer, a later gate's refusal with its planning control.
 */
const PRODUCED: readonly Case[] = [
  {
    key: "a definite number beside a deferred read on the right, a known value and outside data",
    source: `${DEFERRED_RIGHT}use(hostValue)\nexit`,
    operand: { position: TO_INTEGER, text: "12 / m", form: "division" },
    // (the default takes the number and the deferred unknown, V30 §13's `any`; #2686's gate refuses the mix)
    answer: { refused: PARAMETER, at: "use(«hostValue»)" },
    control: NUMBER_LEFT,
  },
  {
    key: "a definite number beside a deferred read on the right, outside data twice",
    source:
      "function use(m) {\n  say toInteger(12 / m, default: 7)\n}\nuse(hostValue)\nuse(hostValue)\nexit",
    operand: { position: TO_INTEGER, text: "12 / m", form: "division" },
    // (each call's own argument, outside data, is checked at the use, which names both calls: ADR 0021 rule 1.5)
    warns: [
      [
        "warning",
        "TSV043",
        "12 / «m»",
        `${divides("say toInteger(12 / m, default: 7)", 1, ["integer"], "m")} The calls on line 4, line 5 are checked here when the script runs.`,
      ],
    ],
    answer: plays(
      [3, twice("4")],
      ["Sure", fails("TSR027", "12 / «m»")],
      [0, fails("TSR036", "«12 / m»")],
    ),
  },
  {
    key: "a definite number beside a deferred read on the right, at round",
    source: "function use(m) {\n  say round(12 / m)\n}\nuse(8)\nuse(hostValue)\nexit",
    operand: { position: ROUND, text: "12 / m", form: "division" },
    // (the deferred unknown is neither taken nor outside data: D2)
    answer: { refused: ARGUMENT, at: "12 / m" },
  },
  {
    key: "a computed known set beside outside data",
    source: "let x = hostValue / 2\nsay round(x / anotherValue)\nexit",
    globals: [HOST, "anotherValue"],
    operand: { position: ROUND, text: "x / anotherValue", form: "division" },
    // (x's fanned kinds, each from outside data, over another outside value: D3 takes the number among them)
    warns: [
      ["warning", "TSV043", "«hostValue» / 2", divides("let x = hostValue / 2", 0, ["integer"])],
      ["warning", "TSV078", "round(«x / anotherValue»)"],
      [
        "warning",
        "TSV043",
        "x / «anotherValue»",
        divides(
          "say round(x / anotherValue)",
          1,
          ["number", "duration", "calendarDuration", "angle"],
          "anotherValue",
        ),
      ],
    ],
    answer: COMPUTED.map(([host, another, step]) => ({
      hosts: { hostValue: hostOf(host), anotherValue: hostOf(another) },
      ended: ended([step]),
    })),
  },
  {
    key: "a known alternative on the right of a duration (D2)",
    source: "let x = hostValue otherwise 2\nsay round((6 s) / x)\nexit",
    operand: { position: ROUND, text: "(6 s) / x", form: "division" },
    answer: { refused: ARGUMENT, at: "(6 s) / x" },
  },
  {
    key: "a fallback join of outside data and a known number on the left (D2)",
    source: "let x = hostValue otherwise 5\nsay round(x / anotherValue)\nexit",
    globals: [HOST, "anotherValue"],
    operand: { position: ROUND, text: "x / anotherValue", form: "division" },
    answer: { refused: ARGUMENT, at: "x / anotherValue" },
  },
  {
    key: "a transfer through an omitted argument's default (V30 §18, ADR 0021 §1.5)",
    source:
      'function use(p = hostValue) {\n  say toString(p, default: "fallback")\n}\nuse()\nuse()\nexit',
    operand: { position: TO_STRING, text: "p", form: "transfer" },
    answer: INGRESS_PLAYS,
  },
  {
    key: "a transfer through a later assignment",
    source:
      'function use(p) {\n  let x = null\n  x = p\n  say toString(x, default: "fallback")\n}\nuse(hostValue)\nuse(hostValue)\nexit',
    operand: { position: TO_STRING, text: "x", form: "transfer" },
    answer: INGRESS_PLAYS,
  },
  {
    key: "a transfer through a nested result call",
    source:
      "function carry(p) {\n  let held = p\n  return held\n}\nfunction use(p) {\n  let x = carry(p)\n  say round(x)\n}\nuse(hostValue)\nuse(hostValue)\nexit",
    operand: { position: ROUND, text: "x", form: "transfer" },
    answer: plays(
      [3, twice("3")],
      [2.25, twice("2")],
      [OBJECT_HOST, fails("TSV043", "«round(x)»")],
    ),
  },
];

test("each producer's item combination outside the inventory's axes has its stated answer, a later gate's refusal its planning control", () => {
  const answers = new Map(
    [...PRODUCED, ...BUILDERS.division(TO_INTEGER)].map((c) => [c.key, c.answer]),
  );
  const failures = PRODUCED.flatMap((c) => [
    ...(c.control !== undefined &&
    (answers.get(c.control) === undefined || !Array.isArray(answers.get(c.control)))
      ? [`${c.key}: its control ${c.control} plans no runs`]
      : []),
    ...judged(c, undefined).map((problem) => `${c.key}: ${problem}`),
  ]);
  assert.deepEqual(failures, []);
});

/** The first text request answered `reply`: the run's ordered trace (`traceOf`), its status and its whole events. */
function replied(plan: InstructionPlan, globals: Readonly<Record<string, Host>>) {
  const first = firstStop(plan, { globals });
  const action = first.session.view().foregroundAction;
  assert.ok(action?.kind === "interaction" && action.interactionKind === "text");
  const reply = first.session.completeAction({
    actionId: action.actionId,
    actionKind: "interaction",
    interactionKind: "text",
    payload: { kind: "submittedText", submittedText: "reply" },
  });
  const second = first.session.run();
  const events = [...first.events, ...reply.events, ...second.events];
  return { trace: traceOf(events), status: first.session.view().status };
}

/**
 * Runs through a reply, each its stated trace (V30 §20): a mixed transfer at `askText`'s question asks twice in order
 * (`2` and `no` are both valid question texts); a description an object fills fails after the earlier request's reply
 * and the form's question, with no form request.
 */
const REPLIED: readonly {
  readonly key: string;
  readonly source: string;
  readonly globals: Readonly<Record<string, Host>>;
  /** a say or a request as `traceOf` writes it, or a fault by its code and its marked site (`spanIn`) */
  readonly trace: readonly (string | { readonly fault: string; readonly at: string })[];
  readonly status: string;
}[] = [
  {
    key: "a mixed transfer at askText's question",
    source: 'function f(p) {\n  let v = p\n  let r = askText(v)\n}\nf(2)\nf("no")\nexit\n',
    globals: {},
    trace: ["say 2", "request text", "say no", "request text"],
    status: "waiting",
  },
  {
    key: "an object at a form's description after a resumed request",
    source:
      'function use(p) {\n  let x = p\n  let a = askText("Resume?")\n  let r = askForm("q", fields: { n: { type: "text", description: x } })\n}\nuse(hostValue)\nuse(hostValue)\nexit\n',
    globals: { hostValue: OBJECT_HOST },
    trace: [
      "say Resume?",
      "request text",
      "say q",
      { fault: "TSR021", at: '«askForm("q", fields: { n: { type: "text", description: x } })»' },
    ],
    status: "failed",
  },
];

test("each run through a reply has its stated trace in order (V30 §20)", () => {
  for (const c of REPLIED) {
    const files = [{ path: MAIN, source: c.source }];
    const names = Object.keys(c.globals);
    const trace = c.trace.map((step) =>
      typeof step === "string"
        ? step
        : (({ start, end }) => `fault ${step.fault}@${MAIN}:${start}:${end}`)(
            spanIn(c.source, step.at),
          ),
    );
    for (const mode of HELD_MODES) {
      const plan = mode.run(
        () => compileProjectWithBackend(files, { globals: names }, CORE_BACKEND).plan!,
      );
      const got = replied(plan, c.globals);
      assert.deepEqual(got.trace, trace, `${c.key}, ${mode.name}`);
      assert.equal(got.status, c.status, c.key);
    }
  }
});
