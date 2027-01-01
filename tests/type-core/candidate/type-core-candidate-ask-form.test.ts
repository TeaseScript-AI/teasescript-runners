// `askForm` on the candidate route (#3770, V30 §20): its operands and answer as V30 gives them, each position's kinds,
// the extraction of marked operands, its submit buttons, and the descriptors and operands it refuses.

import assert from "node:assert/strict";
import baseTest from "node:test";
import { isDeepStrictEqual } from "node:util";

import { isArgumentKindPosition } from "../../../src/argument-kind-rules.js";
import { normalizeColor } from "../../../src/color.js";
import { compileProject, compileProjectWithBackend } from "../../../src/compiler.js";
import { parse } from "../../../src/parser.js";
import type { InstructionPlan } from "../../../src/plan/model.js";
import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import { CandidateOutsideSlice, CORE_BACKEND } from "../../../src/type-inference/core/backend.js";
import {
  operandRules,
  positionsOf,
} from "../../../src/type-inference/core/slice-syntax/operand-rules.js";
import { HELD_MODES } from "../../helpers/type-core-held-host.js";
import { SWEEP } from "../../helpers/sweep.js";
import { firstStop } from "../../helpers/type-core/emitted-build.js";
import { checksOf } from "../../helpers/type-core/type-core-candidate-setup.js";
import { answers, answersWithRuns, routed, sitedIn } from "../../helpers/type-core/one-answer.js";
import {
  OPTIONS,
  DOMAIN,
  answered,
  today,
  route,
  formAsToday,
  type Stated,
  refusedAsToday,
  refusedWhereTodayPlans,
  askOf,
  NOT_TAKEN,
  erredAsToday,
} from "../../helpers/type-core/type-core-candidate-asks-setup.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// `askForm` whose `fields:` is an object written in place (#3770; V30 §20): each field a descriptor with a written
// `type:`, every other form refused at the ask but a dict of toggles (`type-core-candidate-ask-form-dict.test.ts`).
// Each row's answer is stated from V30 before the run.

/** A source the route refuses in every mode with `refused`, whatever today's checker gives. */
function routeRefuses(source: string, refused: string): void {
  for (const mode of HELD_MODES)
    assert.deepEqual(route(source, mode), { refused }, `${source} [${mode.name}]`);
}

/** Each written type: a start of it, a value of another kind, and its answer's type. */
const FORM_KINDS = [
  { type: "boolean", fit: "true", other: '"x"', answer: "boolean" },
  { type: "integer", fit: "3", other: "2.5", answer: "integer" },
  { type: "number", fit: "2.5", other: '"x"', answer: "number" },
  { type: "text", fit: '"Ada"', other: "5", answer: "string" },
  { type: "date", fit: 'toDate("2026-10-05")', other: '"x"', answer: "date" },
  { type: "time", fit: 'toTime("20:00")', other: "5", answer: "time" },
  { type: "datetime", fit: 'toDateTime("2026-10-05T20:00")', other: "5", answer: "datetime" },
  { type: "cycle", fit: '"A"', other: "5", answer: "string" },
] as const;
type FormKind = (typeof FORM_KINDS)[number];

/** A start's carriers: what it declares first, and its `value:`, or none. */
const FORM_STARTS: Readonly<
  Record<string, (kind: FormKind) => { readonly prelude: string; readonly value: string | null }>
> = {
  none: () => ({ prelude: "", value: null }),
  written: (kind) => ({ prelude: "", value: kind.fit }),
  letLiteral: (kind) => ({ prelude: `let v = ${kind.fit}\n`, value: "v" }),
  loadInPlace: (kind) => ({ prelude: "", value: `load("k", default: ${kind.fit})` }),
  letLoad: (kind) => ({ prelude: `let v = load("k", default: ${kind.fit})\n`, value: "v" }),
  callInPlace: (kind) => ({
    prelude: `function start {\n  return ${kind.fit}\n}\n`,
    value: "start()",
  }),
  letCall: (kind) => ({
    prelude: `function start {\n  return ${kind.fit}\n}\nlet v = start()\n`,
    value: "v",
  }),
  host: () => ({ prelude: "", value: "hostValue" }),
  other: (kind) => ({ prelude: "", value: kind.other }),
  blank: () => ({ prelude: "", value: '""' }),
};
/** The other operands: the descriptor's and the form's. */
const FORM_OTHERS: Readonly<Record<string, { readonly field: string; readonly form: string }>> = {
  none: { field: "", form: "" },
  labels: { field: ', text: "Label", description: "About"', form: "" },
  texts: { field: "", form: ', hint: "h", outro: "o", submit: "Go"' },
  options: {
    field: ', options: [{ value: false, text: "Off" }, { value: true, text: "On" }]',
    form: "",
  },
};
/** How a form ends whose field of `kind` starts as `value`: a typed field's `null` or blank start is none (V30 §20). */
function startedBy(kind: FormKind, value: SerializableRuntimeValue): string {
  const blank = value === null || (typeof value === "string" && value.trim() === "");
  const fits =
    kind.type === "integer"
      ? Number.isInteger(value)
      : ["boolean", "number", "string"].includes(kind.answer) && typeof value === kind.answer;
  return fits || (blank && kind.type !== "boolean") ? "halted" : "TSR052";
}
/** F1: every written type × start × other operands, its answer read into a typed place. */
const F1 = FORM_KINDS.flatMap((kind, k) =>
  Object.entries(FORM_STARTS).flatMap(([start, carrier], s) =>
    Object.keys(FORM_OTHERS).map((other, o) => {
      const { prelude, value } = carrier(kind);
      // (a cycle needs its options, which `options` gives where that is the other operand)
      const cycle = kind.type === "cycle" && other !== "options" ? ', options: ["A", "B"]' : "";
      const ask = `askForm "Q", fields: { f: { type: "${kind.type}"${value === null ? "" : `, value: ${value}`}${cycle}${FORM_OTHERS[other]!.field} } }${FORM_OTHERS[other]!.form}`;
      return {
        key: `${kind.type} ${start} ${other}`,
        kind,
        start,
        other,
        value,
        ask,
        source: `${prelude}let r = ${ask}\nlet t: ${kind.answer} = r.f\nsay "\${t}"\nsay "after"\nexit\n`,
        // (CI's sample: each type with each start once, the other operands turning)
        sampled: o === (k + s) % 4,
      };
    }),
  ),
);

test("F1, askForm's operands: each written type, start and other operand, as V30 §20 gives them (built whole)", () => {
  assert.equal(F1.length, 8 * 10 * 4);
  assert.equal(new Set(F1.map((row) => row.key)).size, F1.length);
  for (const row of SWEEP ? F1 : F1.filter((each) => each.sampled)) {
    const operand = `${NOT_TAKEN}: ${row.value}`;
    // (outside the closed set: a cycle, options off a toggle)
    if (row.kind.type === "cycle" || (row.other === "options" && row.kind.type !== "boolean"))
      routeRefuses(row.source, `this ask: ${row.ask}`);
    else if (row.start === "other")
      if (row.kind.type === "integer") refusedAsToday(row.source, "TSV043", operand);
      else refusedWhereTodayPlans(row.source, operand);
    // (blank text gives a typed field no start; a toggle's start is true or false, so its form fails as it opens)
    else if (row.start === "blank" && row.kind.type === "boolean") {
      refusedWhereTodayPlans(row.source, operand);
      assert.match(answered(today(row.source).plan!, null), /^failed TSR052@/u, row.source);
    }
    // (an integer start as `askInteger`'s prefill: a `load` written in place, or a call of a function that returns a
    // literal, is typed by more than its values)
    else if (
      row.kind.type === "integer" &&
      (row.start === "loadInPlace" || row.start === "callInPlace")
    )
      refusedWhereTodayPlans(row.source, operand);
    else if (row.start === "host")
      formAsToday(row.source, DOMAIN, undefined, {
        warns: ["TSV078 «hostValue»"],
        ends: DOMAIN.map((value) => startedBy(row.kind, value)),
      });
    else formAsToday(row.source);
  }
});

/** F2's uses of the answer of a field named `name`, of the written type `kind`. */
const FORM_USES: Readonly<Record<string, (name: string, kind: FormKind) => string>> = {
  read: (name, kind) => `let t: ${kind.answer} = r.${name}\nsay "\${t}"`,
  shown: (name) => `say "\${r.${name}}"`,
  test: (name, kind) => `if r.${name} == ${kind.fit} {\n  say "same"\n}`,
  copy: (name, kind) => `let c = r\nlet t: ${kind.answer} = c.${name}\nsay "\${t}"`,
  missing: () => "say r.missing",
  whole: () => 'let o: object = r\nsay "after"',
  relay: (name, kind) => `let y = relay(r)\nlet t: ${kind.answer} = y.${name}\nsay "\${t}"`,
  start: (name, kind) =>
    `let s = askForm "Q2", fields: { m: { type: "${kind.type}", value: r.${name} } }\nlet u: ${kind.answer} = s.m\nsay "\${u}"`,
};
const FORM_NAMES = ["f", "element", "length", "first"] as const;

/** F2: every admitted written type × field name × use of the answer. */
const F2 = FORM_KINDS.filter((kind) => kind.type !== "cycle").flatMap((kind, k) =>
  FORM_NAMES.flatMap((name, n) =>
    Object.entries(FORM_USES).map(([use, code], u) => {
      const ask = `askForm "Q", fields: { ${name}: { type: "${kind.type}", value: ${kind.fit} } }`;
      return {
        key: `${kind.type} ${name} ${use}`,
        kind,
        name,
        use,
        ask,
        source: `function relay(x) {\n  return x\n}\nlet r = ${ask}\n${code(name, kind)}\nsay "after"\nexit\n`,
        sampled: n === (k + u) % FORM_NAMES.length,
      };
    }),
  ),
);

/**
 * A source whose typed `store` of a field's answer of type `answer` the route plans with no warning and no check (the
 * descriptor's `type:` types the field, V30 §20, and an answer's field holds its type's kind, as the run reads and
 * restores it, `validFieldValue`), and plays alike in each mode with each typed field edited and a save and restore
 * before each step. Its play: editing a text-entry field changes what it says.
 */
function provedStore(source: string, store: string, answer: string): string {
  const current = today(source);
  assert.deepEqual(current.diagnostics, [], source);
  const at = `${source.indexOf(store)}:${source.indexOf(store) + store.length} `;
  const todays = answered(current.plan!, null, false, { restored: true, edit: true });
  assert.match(todays, /^halted - after [1-4] /u, source);
  // (and the edit itself: each typed field's text differs from its start, so the field says another value; a boolean
  // is not typed)
  if (answer !== "boolean")
    assert.notEqual(
      /\[(.*?)\]/u.exec(todays)?.[1],
      /\[(.*?)\]/u.exec(answered(current.plan!, null, false, { restored: true }))?.[1],
      source,
    );
  assert.deepEqual(
    checksOf(current.plan!).filter((check) => check.startsWith(at)),
    [],
    source,
  );
  for (const mode of HELD_MODES.slice(1)) {
    const own = route(source, mode);
    assert.ok("plan" in own && own.plan !== null, `${source} [${mode.name}]`);
    assert.ok(isDeepStrictEqual(own.plan, current.plan), `${source} [${mode.name}]: another plan`);
  }
  return todays;
}

test("F2, askForm's answer: each written type, field name and use, as V30 §20 gives it (built whole)", () => {
  assert.equal(F2.length, 7 * 4 * 8);
  assert.equal(new Set(F2.map((row) => row.key)).size, F2.length);
  for (const row of SWEEP ? F2 : F2.filter((each) => each.sampled)) {
    if (row.use === "missing") erredAsToday(row.source.replace(/\nexit\n$/u, ""), "TSV043", true);
    else if (row.use === "relay")
      provedStore(row.source, `let t: ${row.kind.answer} = y.${row.name}`, row.kind.answer);
    else formAsToday(row.source);
  }
});

test("a field read through a written object, `let o: object = r`, into a typed place needs no check (V30 §12, §20)", () => {
  const todays = provedStore(
    'let r = askForm "Q", fields: { n: { type: "integer", value: 3 } }\nlet o: object = r\nlet n: integer = o.n\nsay "${n}"\nexit\n',
    "let n: integer = o.n",
    "integer",
  );
  // (the question, then the field: it starts at 3, and its edit types 2)
  assert.match(todays, /^halted - after 1 \[Q \| 2\] /u);
});

const FORM_TYPES = ["boolean", "integer", "number", "text", "date", "time", "datetime"] as const;
type FormType = (typeof FORM_TYPES)[number];

/**
 * The kinds each written `type:`'s start takes (V30 §20), but the `null` that leaves a typed field empty
 * (`COMPOSER_STARTS`).
 */
const FORM_START_KINDS = {
  boolean: ["boolean"],
  integer: ["integer"],
  number: ["integer", "number"],
  text: ["string"],
  date: ["date"],
  time: ["time"],
  datetime: ["datetime"],
} as const satisfies Readonly<Record<FormType, readonly string[]>>;

/**
 * An operand of each value kind that reaches an operand past the route's syntax screen: written in place where it has a
 * form the screen takes, else a typed read of the host global (its declaration first): the screen refuses `script(…)`
 * and `dict{…}` at the call and the literal, before any operand.
 */
const FORM_VALUES: Readonly<Record<string, { readonly prelude?: string; readonly value: string }>> =
  {
    integer: { value: "2" },
    number: { value: "2.5" },
    string: { value: '"x"' },
    boolean: { value: "false" },
    null: { value: "null" },
    regex: { value: "/a/" },
    range: { value: "1..=3" },
    list: { value: "[1]" },
    object: { value: '{ text: "x" }' },
    duration: { value: "2 s" },
    calendarDuration: { value: "1 calendar month" },
    angle: { value: "90 deg" },
    date: { value: 'toDate("2027-04-17")' },
    time: { value: 'toTime("14:30")' },
    datetime: { value: 'toDateTime("2027-04-17T18:00")' },
    absoluteDateTime: { value: 'toAbsoluteDateTime("2027-04-17T18:00:00Z")' },
    ...Object.fromEntries(
      ["set", "dict", "script"].map((kind) => [
        kind,
        { prelude: `let m: ${kind} = hostValue\n`, value: "m" },
      ]),
    ),
  };

/** What interpolation shows on its own (V30 §16, "Lists in text"). */
const FORM_SHOWN = [
  "string",
  "integer",
  "number",
  "boolean",
  "null",
  "duration",
  "calendarDuration",
  "angle",
  "date",
  "time",
  "datetime",
  "absoluteDateTime",
  "script",
  "regex",
];

const FORM_FIELD = 'fields: { n: { type: "text" } }';
const FORM_KINDS_BY_POSITION = [
  ["question", `askForm(@, ${FORM_FIELD})`, FORM_SHOWN],
  ["hint", `askForm("q", ${FORM_FIELD}, hint: @)`, FORM_SHOWN],
  ["outro", `askForm("q", ${FORM_FIELD}, outro: @)`, ["string"]],
  ["submit", `askForm("q", ${FORM_FIELD}, submit: @)`, ["string", "object"]],
  ["cancel", `askForm("q", ${FORM_FIELD}, cancel: @)`, ["string", "object"]],
  ["timeout", `askForm("q", ${FORM_FIELD}, timeout: @, onTimeout: "submit")`, ["duration"]],
  ["onTimeout", `askForm("q", ${FORM_FIELD}, timeout: 1 s, onTimeout: @)`, ["string"]],
  ["optional", 'askForm("q", fields: { n: { type: "text", optional: @ } })', ["boolean"]],
  ["text", 'askForm("q", fields: { n: { type: "text", text: @ } })', FORM_SHOWN],
  ["description", 'askForm("q", fields: { n: { type: "text", description: @ } })', FORM_SHOWN],
  [
    "optionText",
    'askForm("q", fields: { n: { type: "boolean", options: [{ value: false, text: @ }, { value: true, text: % }] } })',
    FORM_SHOWN,
  ],
  [
    "optionValue",
    'askForm("q", fields: { n: { type: "boolean", options: [{ value: @, text: "a" }, { value: true, text: "b" }] } })',
    ["boolean"],
  ],
  ...FORM_TYPES.map(
    (type) =>
      [
        `${type}Value`,
        `askForm("q", fields: { n: { type: "${type}", value: @ } })`,
        FORM_START_KINDS[type],
      ] as const,
  ),
] as const;

function formOutcome(source: string): string | readonly [string, number, number, number] {
  try {
    const { plan, diagnostics } = compileProjectWithBackend(
      [{ path: "main.tease", source }],
      OPTIONS,
      CORE_BACKEND,
    );
    if (plan !== null) return "plan";
    const error = diagnostics.find((diagnostic) => diagnostic.severity === "error");
    return error === undefined
      ? "no plan"
      : [error.code, 0, error.span.start.offset, error.span.end.offset];
  } catch (error) {
    if (!(error instanceof CandidateOutsideSlice)) throw error;
    return [error.what, error.site.file, error.site.start, error.site.end];
  }
}

/** The starts of a typed composer field, which may open empty (V30 §20); a toggle's may not. */
const COMPOSER_STARTS: readonly string[] = [
  "integer",
  "number",
  "text",
  "date",
  "time",
  "datetime",
].map((kind) => `${kind}Value`);

test("each askForm position's admitted kinds and its canonical operand agree", () => {
  const rules = operandRules("interactionExpression")!;
  assert.deepEqual(
    Object.keys(rules)
      .filter((position) => position.startsWith("askForm."))
      // (a button's colour is judged by its value, not by its kind alone: `button-backgrounds.test.ts`)
      .filter((position) => position !== "askForm.optionBackground")
      .sort(),
    FORM_KINDS_BY_POSITION.map(([position]) => `askForm.${position}`).sort(),
  );
  for (const [position, template, takes] of FORM_KINDS_BY_POSITION) {
    const admitted: readonly string[] = takes;
    assert.deepEqual(
      [...rules[`askForm.${position}`]!.takes].sort(),
      [...admitted].sort(),
      position,
    );
    for (const [kind, { prelude = "", value }] of Object.entries(FORM_VALUES)) {
      const plans =
        admitted.includes(kind) || (kind === "null" && COMPOSER_STARTS.includes(position));
      const prefix = `${prelude}let r = `;
      const fixture = template.replace("%", admitted.includes(kind) ? value : '"b"');
      const start = prefix.length + fixture.indexOf("@");
      const source = `${prefix}${fixture.replace("@", value)}\nexit\n`;
      assert.deepEqual(
        formOutcome(source),
        plans ? "plan" : notTakenAt(position, start, start + value.length, kind),
        `${position} ${kind}: ${source}`,
      );
    }
  }
});

const FORM_FIT: Readonly<Record<string, string>> = {
  question: '"Q"',
  hint: '"Help"',
  outro: '"Done"',
  submit: '"Go"',
  text: '"Label"',
  description: '"About"',
  optionText: '"Option"',
  optionValue: "false",
  booleanValue: "false",
  integerValue: "2",
  numberValue: "2.5",
  textValue: '"Ada"',
  dateValue: 'toDate("2027-04-17")',
  timeValue: 'toTime("14:30")',
  datetimeValue: 'toDateTime("2027-04-17T18:00")',
};

function formMarker(position: string, variant = ""): string {
  return `@${position}${variant}@`;
}

/**
 * A value of a kind a position does not take, at `start`–`end`: the error of an argument whose kinds V30 names
 * (`ARGUMENT_KIND_RULES`, #5749) or of an option's value that no button returns (TSV029), else the refusal of an
 * operand the ask does not take.
 */
function notTakenAt(
  position: string,
  start: number,
  end: number,
  kind: string,
): readonly [string, number, number, number] {
  const returned: readonly string[] =
    operandRules("interactionExpression")!["askChoice.value"]!.takes;
  const answer = isArgumentKindPosition(`askForm.${position}`)
    ? "TSV043"
    : position === "optionValue" && !returned.includes(kind)
      ? "TSV029"
      : NOT_TAKEN;
  return [answer, 0, start, end];
}

/** Expected occurrence and span come from the source fixture's marks. */
function markedForm(
  template: string,
  valueAt: (index: number, fit: string) => string,
): { readonly source: string; readonly pairs: readonly (readonly [string, number, number])[] } {
  let source = "let r = ";
  const pairs: [string, number, number][] = [];
  let cursor = 0;
  for (const match of template.matchAll(/@(\w+?)(True|Wrapped)?@/gu)) {
    source += template.slice(cursor, match.index);
    const position = match[1]!;
    const fit = match[2] === "True" ? "true" : FORM_FIT[position]!;
    const raw = valueAt(pairs.length, fit);
    const value = match[2] === "Wrapped" ? `((${raw}))` : raw;
    pairs.push([`askForm.${position}`, source.length, source.length + value.length]);
    source += value;
    cursor = match.index + match[0].length;
  }
  return { source: `${source}${template.slice(cursor)}\nexit\n`, pairs };
}

function formExtraction(template: string): void {
  const { source, pairs } = markedForm(template, () => "[1]");
  const parsed = parse(source);
  assert.deepEqual(parsed.diagnostics, [], source);
  const [statement] = parsed.program.statements;
  assert.ok(statement?.kind === "letStatement", source);
  assert.deepEqual(
    positionsOf(statement.initializer).map(([position, value]) => [
      position,
      value.span.start.offset,
      value.span.end.offset,
    ]),
    pairs,
    source,
  );
}

const FORM_WRAP = ["fields", "descriptor", "type", "options", "option"] as const;
type FormWrap = (typeof FORM_WRAP)[number];

function denseForm(
  depths: Readonly<Partial<Record<FormWrap, number>>> = {},
  extras = false,
): string {
  const wrap = (where: FormWrap, value: string) => {
    const depth = depths[where] ?? 0;
    return `${"(".repeat(depth)}${value}${")".repeat(depth)}`;
  };
  const option = (parts: string) => wrap("option", `{ ${parts} }`);
  const fields = [...FORM_TYPES, "boolean"].map((type, index) => {
    const options =
      type !== "boolean"
        ? ""
        : `, options: ${wrap(
            "options",
            `[
      ${option("text: @optionText@, value: @optionValue@")},
      ${option("value: @optionValueTrue@, text: @optionText@")}${extras ? `, ${option("text: @optionText@")}, ${option("value: @optionValue@")}, ${option("")}` : ""}
    ]`,
          )}`;
    return `n${index}: ${wrap("descriptor", `{ description: @description@, value: ${formMarker(`${type}Value`)}, type: ${wrap("type", `"${type}"`)}, text: @textWrapped@${options} }`)}`;
  });
  return `askForm(@question@, outro: @outro@, fields: ${wrap("fields", `{ ${fields.join(", ")} }`)}, submit: @submit@, hint: @hint@)`;
}

/** Every subset and order of these keys containing the mandatory key. */
function orderedKeys(keys: readonly string[], mandatory: string): string[][] {
  return [
    ...(keys.includes(mandatory) ? [] : [[]]),
    ...keys.flatMap((key) =>
      orderedKeys(
        keys.filter((each) => each !== key),
        mandatory,
      ).map((tail) => [key, ...tail]),
    ),
  ];
}

/**
 * The form layouts the extraction is held on (plan section 18, design round 1's (c)), each in CI: the dense form under
 * every assignment of no or two parentheses to its five structural layers, once with one each and extra options, an
 * empty toggle; one field of each type under every order and subset of its descriptor keys with `type:`; and the named
 * arguments under every order and subset with `fields:`, without and with a question.
 */
const FORM_LAYOUTS: readonly string[] = (() => {
  const layouts: string[] = [];
  for (let mask = 0; mask < 2 ** FORM_WRAP.length; mask += 1)
    layouts.push(
      denseForm(
        Object.fromEntries(FORM_WRAP.map((part, bit) => [part, mask & (1 << bit) ? 2 : 0])),
      ),
    );
  layouts.push(denseForm({ fields: 1, descriptor: 1, type: 1, options: 1, option: 1 }, true));
  layouts.push('askForm(fields: ({ n: ({ type: "boolean", options: ([]) }) }))');
  for (const type of FORM_TYPES) {
    const parts: Readonly<Record<string, string>> = {
      type: `type: "${type}"`,
      value: `value: ${formMarker(`${type}Value`)}`,
      text: "text: @text@",
      description: "description: @description@",
      ...(type === "boolean"
        ? { options: "options: [{ value: @optionValue@, text: @optionText@ }]" }
        : {}),
    };
    for (const order of orderedKeys(Object.keys(parts), "type"))
      layouts.push(
        `askForm @question@, fields: { target: { ${order.map((key) => parts[key]).join(", ")} } }`,
      );
  }
  const named: Readonly<Record<string, string>> = {
    fields: FORM_FIELD,
    hint: "hint: @hint@",
    outro: "outro: @outro@",
    submit: "submit: @submit@",
  };
  for (const order of orderedKeys(Object.keys(named), "fields")) {
    const args = order.map((key) => named[key]).join(", ");
    layouts.push(`askForm(${args})`, `askForm @question@, ${args}`);
  }
  return layouts;
})();

test("askForm extraction preserves marked positions, spans and order on the form layouts", () => {
  // (32 wrappings, one with extra options, an empty toggle; 6 × 49 and 261 descriptor orders; 2 × 49 argument orders)
  assert.equal(FORM_LAYOUTS.length, 687);
  assert.equal(new Set(FORM_LAYOUTS).size, FORM_LAYOUTS.length);
  for (const layout of FORM_LAYOUTS) formExtraction(layout);
});

test("askForm checks every marked operand: a kind V30 names for it is an error, another refused, the first of two refusals in source order", () => {
  const fixture = denseForm({ fields: 2, descriptor: 2, type: 2, options: 2, option: 2 });
  const valid = markedForm(fixture, (_index, fit) => fit);
  assert.equal(valid.pairs.length, 36);
  assert.equal(formOutcome(valid.source), "plan", valid.source);
  for (const index of valid.pairs.keys()) {
    const { source, pairs } = markedForm(fixture, (at, fit) => (at === index ? "[1]" : fit));
    const [position, start, end] = pairs[index]!;
    assert.deepEqual(
      formOutcome(source),
      notTakenAt(position.replace("askForm.", ""), start, end, "list"),
      `${position}: ${source}`,
    );
  }
  const [first, second] = valid.pairs.flatMap(([position], at) =>
    isArgumentKindPosition(position) ? [] : [at],
  );
  const { source, pairs } = markedForm(fixture, (at, fit) =>
    at === first || at === second ? "[1]" : fit,
  );
  assert.deepEqual(
    formOutcome(source),
    [NOT_TAKEN, 0, pairs[first!]![1], pairs[first!]![2]],
    source,
  );
});

test("askForm opens each written submit button shape", () => {
  for (const [button, background] of [
    ['{ text: "Go" }', null],
    ['({ text: "Go", background: "firebrick" })', "firebrick"],
    ['{ background: "firebrick", text: "Go" }', "firebrick"],
  ] as const) {
    const source = `let r = askForm("q", ${FORM_FIELD}, submit: ${button})\nexit\n`;
    const files = [{ path: "main.tease", source }];
    const open = (plan: InstructionPlan | null) => {
      assert.ok(plan, source);
      const action = firstStop(plan, { globals: { hostValue: null } }).session.view()
        .foregroundAction;
      assert.ok(action?.kind === "interaction" && action.ui.kind === "form", source);
      return action.ui.submit;
    };
    assert.deepEqual(
      open(compileProject(files, OPTIONS).plan),
      { text: "Go", ...(background === null ? {} : { background: normalizeColor(background) }) },
      source,
    );
  }
});

test("askForm opens a typed toggle with coloured options, and passes over no wrong colour (V30 §20)", () => {
  const toggle = (colour: string) =>
    `let r = askForm "Access?", fields: { enabled: { type: "boolean", options: [{ value: false, text: "Off", background: "firebrick" }, { value: true, text: "On", background: ${colour} }] } }\nexit\n`;
  answers(toggle('"seagreen"'), { plan: true, diagnostics: [] }, (plan) => {
    const action = firstStop(plan).session.view().foregroundAction;
    assert.ok(action?.kind === "interaction" && action.ui.kind === "form");
    const [field] = action.ui.fields;
    assert.ok(field?.kind === "boolean" && field.options !== null);
    assert.deepEqual(
      field.options.map(({ text, background }) => [text, typeof background]),
      [
        ["Off", "string"],
        ["On", "string"],
      ],
    );
  });
  for (const wrong of ['"nocolour"', '"#33669980"', '"${"sea"}weed"'])
    assert.notDeepEqual(routed(toggle(wrong)).answer, { plan: true, diagnostics: [] }, wrong);
});

const integerForm = (value: string) =>
  `askForm "Q", fields: { n: { type: "integer", value: ${value}, text: "N" } }`;

test("askForm's descriptor errors today's checker gives are refused, at the ask or at the operand (V30 §20)", () => {
  const ask = (source: string) => `this ask: ${askOf(source)}`;
  for (const [source, code] of [
    ['let r = askForm "Q", fields: { n: { type: "integer", value: 5, colour: "red" } }', "TSV043"],
    ['let r = askForm "Q", fields: { n: { type: "intger", value: 5 } }', "TSV043"],
    ['let r = askForm "Q", fields: 5', "TSV043"],
  ] as const)
    refusedAsToday(`${source}\nexit\n`, code, ask(source));
  // an integer start of a number, by its place as `askInteger`'s prefill is typed
  for (const [prelude, value] of [
    ["", "5.0"],
    ["", "10 / 2"],
    ["let x: number = 5\n", "x"],
    ["let x: number = hostValue\n", "x"],
    ["let x = 2\n", "x"],
    ["", "[1, 2.5][0]"],
  ] as const) {
    const later = value === "x" && prelude === "let x = 2\n" ? "x = 2.5\n" : "";
    refusedAsToday(
      `${prelude}let r = ${integerForm(value)}\n${later}exit\n`,
      "TSV043",
      `${NOT_TAKEN}: ${value}`,
    );
  }
  for (const [form, code, operand] of [
    ['askForm [1], fields: { n: { type: "text" } }', "TSV040", "[1]"],
    ['askForm "Q", fields: { n: { type: "text" } }, hint: [1]', "TSV040", "[1]"],
  ] as const)
    refusedAsToday(`let r = ${form}\nexit\n`, code, `${NOT_TAKEN}: ${operand}`);
});

// V30 §20: `timeout:` and `onTimeout:` each need the other, `onTimeout:` takes "submit" or "cancel", and "submit"
// needs a start in every field written where the form is asked, which the compiler checks; the route plans each and
// the request stops the run.
test("askForm's time limit without its partner, with another onTimeout: or without a start in every field is V30's error", () => {
  for (const operands of [
    'fields: { n: { type: "integer" } }, timeout: 20 s, onTimeout: "submit"',
    'fields: { n: { type: "integer", value: 5 } }, timeout: 20 s',
    'fields: { n: { type: "integer", value: 5 } }, timeout: 20 s, onTimeout: "stop"',
  ]) {
    const source = `let r = askForm "Q", ${operands}\nexit\n`;
    answers(source, { plan: false, diagnostics: sitedIn(source, 'error TSV043 askForm "Q"') });
  }
});

test("askForm rejects a list as the submit button (V30 §20)", () => {
  const source = 'let r = askForm "Q", fields: { n: { type: "text" } }, submit: [1]\nexit\n';
  answers(source, { plan: false, diagnostics: sitedIn(source, "error TSV043 «[1]»") });
});

test("askForm plans computed and guarded starts, shorthand and a stored descriptor, and rejects a number as its submit button", () => {
  const HALTED = "halted -";
  const STORE = "failed TSR058";
  const outside = ["warning TSV041 «hostValue»", "warning TSV078 value: «x»"];
  for (const [body, plan, diagnostics, played] of [
    // The start is known even though its read still warns (#5799, #5908).
    [
      `let r = ${integerForm("({ v: 5 }).v")}`,
      true,
      ["warning TSV078 «({ v: 5 }).v»"],
      [[null, HALTED]],
    ],
    [
      `let x: number = hostValue\nif x is integer {\n  let r = ${integerForm("x")}\n}`,
      true,
      outside,
      [
        [1, HALTED],
        [true, STORE],
        [null, STORE],
        ["outside", STORE],
      ],
    ],
    [
      `let x: integer? = hostValue\nif x != null {\n  let r = ${integerForm("x")}\n}`,
      true,
      ["warning TSV041 «hostValue»"],
      [
        [1, HALTED],
        [null, HALTED],
        [true, STORE],
        ["outside", STORE],
      ],
    ],
    ['let r = askForm "Q", fields: { n: false }', true, [], [[null, HALTED]]],
    [
      'let d = { type: "integer" }\nlet r = askForm "Q", fields: { n: d }',
      true,
      [],
      [[null, HALTED]],
    ],
    [
      'let r = askForm "Q", fields: { s: { type: "number", value: 5 } }, submit: 3',
      false,
      ["error TSV043 submit: «3»"],
      [],
    ],
  ] as const) {
    const source = `${body}\nexit\n`;
    answersWithRuns(source, { plan, diagnostics: sitedIn(source, ...diagnostics) }, played);
  }
});

// V30 §20 gives each written descriptor its declared answer type, regardless of the field name.
for (const [name, body] of [
  [
    "askForm accepts a field named last",
    'let r = askForm "Q", fields: { last: { type: "integer", value: 1 } }',
  ],
  [
    "askForm accepts a field named random",
    'let r = askForm "Q", fields: { random: { type: "boolean" } }',
  ],
] as const)
  test(name, () => {
    const current = today(`${body}\nexit\n`);
    assert.ok(current.plan !== null);
    assert.deepEqual(current.diagnostics, []);
  });

// V30 §20: a guarded copy of the field owes the field's check; a parameter that takes the form, and an identity call
// around its fields, change nothing (#5346).
test("askForm's field named first or last is the form's own field, through a guard, a parameter and wrapped fields", () => {
  const form = (name: string) => `askForm "Q", fields: { ${name}: "Ada" }`;
  const guarded = `let r = ${form("first")}\nif r.first is string {\n  let v = r.first\n  v = hostValue\n  say v\n}\nexit\n`;
  answersWithRuns(
    guarded,
    { plan: true, diagnostics: sitedIn(guarded, "warning TSV041 v = «hostValue»") },
    [
      ["x", "halted -"],
      [2, "failed TSR058"],
    ],
  );
  answers(`let r = ${form("last")}\nfunction show(x) {\n  say "\${x.last}"\n}\nshow(r)\nexit\n`, {
    plan: true,
    diagnostics: [],
  });
  answers(
    'function keep(x) {\n  return x\n}\nlet r = askForm "Q", fields: keep({ first: "Ada" })\nlet xs: integer[] = [1, 2]\nsay "${r.first} ${xs.last}"\nexit\n',
    { plan: true, diagnostics: [] },
  );
});

test("an askForm start or operand V30 or the route's rules do not take is refused where today plans (V30 §20)", () => {
  refusedWhereTodayPlans(
    `let a = askForm "Q", fields: { n: { type: "text", value: "a" } }\nlet r = ${integerForm("a.n")}\nexit\n`,
    `${NOT_TAKEN}: a.n`,
  );
});

/** A form of one field `f` of `type`, started by `value`. */
const startedForm = (type: string, value: string, options = "") =>
  `let r = askForm "Q", fields: { f: { type: "${type}", value: ${value} } }${options}`;
const TYPED_KINDS = FORM_KINDS.filter(({ type }) => type !== "boolean" && type !== "cycle");

// V30 §20, #4794, #6581: a start that is `null` or blank gives no value, a warning where it is written so and an error
// where it is otherwise known; the runs are `ask-form.test.ts`'s.
test("a typed field's empty start: a warning written, nothing where it may be null, an error where known to be null", () => {
  const states = (body: string, plan: boolean, ...diagnostics: readonly string[]): void => {
    const source = `${body}\nexit\n`;
    answers(source, { plan, diagnostics: sitedIn(source, ...diagnostics) });
  };
  for (const { type, fit, answer } of TYPED_KINDS) {
    states(startedForm(type, "null"), true, "warning TSV039 «null»");
    states(startedForm(type, '("  ")'), true, 'warning TSV039 «"  "»');
    const may = `let s: ${answer}? = null\nif hostValue == 1 {\n  s = ${fit}\n}\n`;
    states(`${may}${startedForm(type, "s")}`, true);
    states(
      `let s: ${answer}? = ${fit}\nif hostValue == 1 {\n  s = null\n} else {\n  s = null\n}\n${startedForm(type, "s")}`,
      false,
      "error TSV039 value: «s»",
    );
    // (the time limit submits the form as it stands, which stops the run where the field is empty)
    states(
      `${may}${startedForm(type, "s", ', timeout: 20 s, onTimeout: "submit"')}`,
      true,
      "warning TSV078 value: «s»",
    );
  }
  // a value stored after the ask in the source and before it in a run
  states(
    `let s: string? = null\nfor i in 1..=2 {\n  ${startedForm("text", "s")}\n  s = r.f\n}`,
    true,
  );
  // outside data its typed store checked: `null` still leaves a form that submits by itself without a value
  const outside = "let s: string? = hostValue\n";
  states(
    `${outside}${startedForm("text", "s", ', timeout: 20 s, onTimeout: "submit"')}`,
    true,
    "warning TSV041 «hostValue»",
    "warning TSV078 value: «s»",
  );
  states(
    `${outside}${startedForm("text", "s", ', timeout: 20 s, onTimeout: "cancel"')}`,
    true,
    "warning TSV041 «hostValue»",
  );
  // (a check for `null` before the form leaves it a value)
  states(
    `${outside}if s == null { exit }\n${startedForm("text", "s", ', timeout: 20 s, onTimeout: "submit"')}`,
    true,
    "warning TSV041 «hostValue»",
  );
});

const TEXT_FORM = 'askForm "Q", fields: { n: { type: "text", value: "Ada" } }';
const INTEGER_FORM = 'askForm "Q", fields: { n: { type: "integer", value: 5 } }';
/** A form's answer `r`, maybe `null` after it by `hostValue` 1, and a fallback `second` form where it is. */
const fallbackForm = (second: string) =>
  `let r = ${INTEGER_FORM}\nif hostValue == 1 {\n  r = null\n}\nlet y = r otherwise ${second}\nlet n: integer = y.n\nsay "\${n}"\nexit\n`;

test("askForm's answer: a store of a property no field gives is an error, a read a second form's fields may lack warns and is checked, and a load's default gives a misfit field", () => {
  // ADR 0021 rule 1.8
  const store = `let r = ${TEXT_FORM}\nr.extra = 3\nsay "after"\nexit\n`;
  answers(store, { plan: false, diagnostics: sitedIn(store, "error TSV043 r.extra = «3»") });
  // a receiver from outside the script that may lack the property: its warning, and the store's check
  const outside = 'let r = hostValue\nif r is object {\n  r.extra = 3\n}\nsay "after"\nexit\n';
  answers(
    outside,
    { plan: true, diagnostics: sitedIn(outside, "warning TSV043 «r.extra»") },
    (plan) => {
      assert.match(
        answered(plan, { kind: "object", properties: [{ name: "n", value: "x" }] }),
        /^failed TSR017@/,
      );
      assert.match(answered(plan, 2), /^halted - after 0 \[after\]/);
    },
  );
  // V30 §15: objects of other property names share a place, and a read some may lack warns and is checked
  const other = fallbackForm('askForm("Again", fields: { m: { type: "text", value: "Ada" } })');
  const read = sitedIn(
    other,
    "warning TSV041 integer = «y.n»", // #6398: a second warning at the one value
    "warning TSV043 integer = «y.n»",
  );
  answers(other, { plan: true, diagnostics: read }, (plan) => {
    assert.match(answered(plan, 1), /^failed TSR017@/);
    assert.match(answered(plan, 2), /^halted - after 1 \[Q \| 5\]/);
  });
  // stored data under a default holding the answer: the load takes the default's field where the stored one does not
  // fit (ADR 0021 rule 6.5)
  const load = `function relay(x) {\n  return x\n}\nlet r = ${INTEGER_FORM}\nlet y = load("saved", default: relay(r))\nlet n: integer = y.n\nsay "\${n}"\nexit\n`;
  const stored = (n: SerializableRuntimeValue) => [
    { key: "saved", value: { kind: "object" as const, properties: [{ name: "n", value: n }] } },
  ];
  answers(load, { plan: true, diagnostics: [] }, (plan) => {
    const play = (n?: SerializableRuntimeValue) =>
      answered(plan, null, false, {
        restored: true,
        ...(n === undefined ? {} : { scriptStorage: stored(n) }),
      });
    assert.match(play("x"), /^halted - after 1 \[Q \| 5\]/);
    assert.match(play(11), /^halted - after 1 \[Q \| 11\]/);
    assert.match(play(), /^halted - after 1 \[Q \| 5\]/);
  });
});

// A value none of whose kinds fits its place is a compile error (ADR 0021 rule 1.7), and objects sharing a place give a
// property they share one type (V30 §15); the route warns and the run checks it.
test("askForm's answer: a text field read into an integer place below a test of it, or two forms whose shared field differs in kind, is V30's TSV041 error", () => {
  for (const guard of ["r != null", "r is object"]) {
    const source = `let r = ${TEXT_FORM}\nif ${guard} {\n  let x: integer = r.n\n}\nsay "after"\nexit\n`;
    answers(source, { plan: false, diagnostics: sitedIn(source, "error TSV041 «r.n»") });
  }
  const shared = fallbackForm('askForm("Again", fields: { n: { type: "text", value: "Ada" } })');
  const diagnostics = sitedIn(
    shared,
    "error TSV041 «r otherwise»",
    "warning TSV041 integer = «y.n»",
  );
  answers(shared, { plan: false, diagnostics });
});

// V30 §20: a start decides its field's kind, so an answer that is calculated and stored back into the start settles on
// the start's own kind (#9781); what never settles on one keeps the run's check.
test("askForm's answer calculated and stored back into its field's start plans, as the field's kind shows", () => {
  const settings = (start: string, field: string, store: string): string =>
    `global level = ${start}\nfunction ask {\n  let r = askForm "Level", fields: ${field}\n  level = ${store}\n}\nask()\nexit\n`;
  const object = "{ n: { value: level } }";
  for (const source of [
    settings("20", object, "max(5, r.n)"),
    settings('load("level", default: 3)', object, "clamp(r.n + 1, 1, 5)"),
    settings("null", object, "r.n + 1"),
    settings("null", 'dict { "m": { value: 10 }, "n": { value: level } }', 'r["m"] + 1'),
  ])
    answers(source, { plan: true, diagnostics: [] });
  const text = settings('"a"', object, "r.n + 1");
  answers(text, { plan: false, diagnostics: sitedIn(text, "error TSV043 level = «r.n + 1»") });
});

test("askForm's answer in functions that call each other without end keeps its check: their start never gets a kind", () => {
  const source =
    'function one(x) {\n  let r = askForm "T", fields: { n: { value: x } }\n  let m: integer = r.n\n  two(r.n)\n}\nfunction two(y) { one(y) }\none("a")\nexit\n';
  answers(
    source,
    { plan: true, diagnostics: sitedIn(source, "warning TSV041 integer = «r.n»") },
    (plan) => assert.equal(checksOf(plan).length, 1),
  );
});

// V30 §20: the options of a field may give values of different types, and `null` where the creator put it in one.
test("askForm's field answers with each type its options give, and with null only where one holds it", () => {
  const days = '[{ text: "3 days", value: 3 }, { text: "You decide", value: null }]';
  const form = (field: string): string => `let r = askForm "Q", fields: { n: ${field} }\n`;
  const taken = (source: string): void =>
    answers(`${source}exit\n`, { plan: true, diagnostics: [] });
  for (const field of ['[5, "Ten"]', '{ options: [5, "Ten"] }', '{ options: set[5, "Ten"] }']) {
    const narrow = `${form(field)}let wide: integer | string = r.n\nlet n: integer = r.n\nexit\n`;
    answers(
      narrow,
      { plan: true, diagnostics: sitedIn(narrow, "warning TSV041 integer = «r.n»") },
      (plan) => assert.equal(checksOf(plan).length, 1),
    );
  }
  taken(`${form('[{ text: "All", value: "all" }, { text: "None", value: 0 }]')}say r.n\n`);
  taken(`${form('[{ text: 5, value: 1 }, { text: "Ten", value: 2 }]')}say r.n + 1\n`);
  for (const field of [days, `{ options: ${days}, value: null }`]) {
    taken(`${form(field)}if r.n == null { say "x" } else { say r.n + 1 }\n`);
    const untested = `${form(field)}let n: integer = r.n\nexit\n`;
    answers(untested, {
      plan: false,
      diagnostics: sitedIn(untested, "error TSV041 integer = «r.n»"),
    });
  }
  taken(
    'let r = askForm "Q", fields: dict { "n": { options: [5, "Ten"] } }\nlet n: integer | string = r["n"]\n',
  );
  // A label beside a `value` is never an answer, and a field that surely starts `true` or `false` is a toggle.
  taken(
    `let title: string? = "Home"\n${form('[{ text: title, value: "home" }, { text: "away" }]')}let n: string = r.n\n`,
  );
  taken(
    'let opt: boolean? = true\nlet f = { value: true, options: [opt, false] }\nlet r = askForm "Q", fields: { direct: { value: true, options: [hostValue, false] }, held: f }\nlet a: boolean = r.direct\nlet b: boolean = r.held\n',
  );
  // A menu from outside the script, a descriptor held by a name, and an answer that goes back into the start or a button.
  taken(
    `let d = fromJson("[]", default: ${days})\nlet r = askForm "Q", fields: { n: d }\nlet n: integer? = r.n\n`,
  );
  taken(
    'let f = { value: hostValue, options: set["a", "b"] }\nlet r = askForm "Q", fields: { n: f }\nlet n: string = r.n\n',
  );
  taken(
    'let s = { a: true }\nfor i in [1, 2] {\n  let r = askForm "Q", fields: { n: { value: s.a, options: [{ text: "a", value: true }, { text: "b", value: false }, { text: "c", value: null }] } }\n  s.a = r.n\n}\n',
  );
  taken(
    'let a = [{ text: "a", value: 1 }, { text: "b", value: 2 }]\nfor i in [1, 2] {\n  let r = askForm "Q", fields: { n: { options: a } }\n  a[1].value = r.n\n}\n',
  );
});

test("a mixed list that is no field's options stays an error, and so does a dict as a field's options", () => {
  const kept =
    'let steps = [5, "Ten"]\nlet r = askForm "Q", fields: { n: { options: steps } }\nexit\n';
  answers(kept, { plan: false, diagnostics: sitedIn(kept, 'error TSV044 [5, «"Ten"»]') });
  const other = 'let form = { options: [5, "Ten"] }\nexit\n';
  answers(other, { plan: false, diagnostics: sitedIn(other, 'error TSV044 [5, «"Ten"»]') });
  const colour =
    'let r = askForm "Q", fields: { n: { options: set[{ text: "A", background: "blurple" }, "B"] } }\nexit\n';
  answers(colour, {
    plan: false,
    diagnostics: sitedIn(colour, 'error TSV029 background: «"blurple"»'),
  });
  const dict = 'dict { "a": "A" }';
  const options = `{ options: ${dict} }`;
  for (const [before, fields, sited] of [
    ["", `{ n: ${options} }`, 'options: «dict { "a": "A" }»'],
    ["", `dict { "n": ${options} }`, 'options: «dict { "a": "A" }»'],
    [`let held = ${options}\n`, "{ n: held }", "n: «held»"],
    [`let held = dict { "n": ${options}, "m": { value: "a" } }\n`, "held", "fields: «held»"],
    ['let kind = "cycle"\n', `{ n: { type: kind, options: ${dict} } }`, `options: «${dict}»`],
    ['let k = "m"\n', `dict { "n": ${options}, [k]: { value: "a" } }`, `options: «${dict}»`],
  ] as const) {
    // (the field that is told of gives the answer nothing, and another of its dict does)
    const use = fields.startsWith("{") ? "let n: integer = r.n\n" : 'let m: string = r["m"]\n';
    const source = `${before}let r = askForm "Q", fields: ${fields}\n${use}exit\n`;
    answers(source, { plan: false, diagnostics: sitedIn(source, `error TSV029 ${sited}`) });
  }
  // An entry that a later one replaces never reaches the form (V30 §40).
  const replaced = `let k = "n"\nlet r = askForm "Q", fields: dict { "n": ${options}, [k]: { value: "a" } }\nexit\n`;
  answers(replaced, { plan: true, diagnostics: [] });
});

// V30 §19, §20: a button returns its `value` as it holds it when it is asked, and `null` comes only where the creator
// put it in one.
test("a store into a menu's button changes its field's answer, and keeps a null written beside it or in a copy", () => {
  const menu = 'let a = [{ text: "away" }, { text: "a", value: "home" }]\n';
  const decide = 'let a = [{ text: "3 days", value: 3 }, { text: "You decide", value: null }]\n';
  const fresh = '[{ text: "You decide", value: null }, a[0]]';
  // (each with the type it answers, and what a type it does not fit is told)
  for (const [before, options, types, told] of [
    [`${menu}a[0].text = null\na[0].text = "x"\n`, "a", "string", "error TSV041 integer"],
    [`${decide}a[1].value = 4\n`, "a", "integer", "error TSV041 string"],
    ['let t: string? = "Home"\n', '[t, "away"]', "string", "error TSV041 integer"],
    [`${menu}a[0].text = "x"\n`, fresh, "string?", "error TSV041 string"],
    [`${decide}let copy = a\na[0].text = "x"\n`, "copy", "integer?", "error TSV041 integer"],
    [
      'let b = { text: "Later", value: null }\nb.value = 4\n',
      '[b, "away"]',
      "integer | string",
      "warning TSV041 string",
    ],
  ] as const) {
    const form = `${before}let r = askForm "Q", fields: { n: ${options} }\n`;
    answers(`${form}let n: ${types} = r.n\nexit\n`, { plan: true, diagnostics: [] }, (plan) =>
      assert.deepEqual(checksOf(plan), []),
    );
    const narrow = `${form}let n: ${told.split(" ")[2]!} = r.n\nexit\n`;
    const diagnostics = sitedIn(narrow, `${told} = «r.n»`);
    answers(narrow, { plan: told.startsWith("warning"), diagnostics });
  }
});

// V30 §15: a store or read is a compile error where every receiver it can reach lacks the property; below a test of
// the answer the route warns and the run checks it.
test("askForm's answer below a test of it: a store or read of a property no field gives is V30's TSV043 error", () => {
  const store = `let r = ${TEXT_FORM}\nif r is object {\n  r.extra = 3\n}\nsay "after"\nexit\n`;
  answers(store, { plan: false, diagnostics: sitedIn(store, "error TSV043 r.extra = «3»") });
  const read = `let r = null\nr = ${TEXT_FORM}\nif hostValue == 1 {\n  r = null\n}\nif r != null {\n  say r.absent\n}\nsay "end"\nexit\n`;
  answers(read, { plan: false, diagnostics: sitedIn(read, "error TSV043 «r.absent»") });
});

test("askForm's answer in other places: a second form with other fields, an outside object's fallback, outside data stored into it", () => {
  const integer = 'askForm "Q", fields: { impact: { type: "integer", value: 5, text: "Impact" } }';
  const host: SerializableRuntimeValue = {
    kind: "object",
    properties: [{ name: "impact", value: "x" }],
  };
  const OUTSIDE = "TSV041 «hostValue»";
  const kept = ["halted", ...Array.from({ length: 7 }, () => "TSR058")];
  const rows: readonly (string | readonly [string, Stated])[] = [
    // the corpus's form: a load's and a function result's `let`, descriptions, a toggle's options
    `function start {\n  return true\n}\nlet saved = load("k", default: 5)\nlet on = start()\nlet r = askForm "Q", fields: { impact: { type: "integer", value: saved, text: "Impact", description: "1 to 10" }, on: { type: "boolean", value: on, text: "On", options: [{ value: false, text: "Off" }, { value: true, text: "On" }] } }, submit: "Go"\nsay "\${r.impact} \${r.on}"`,
    // parentheses around the fields, a descriptor, its type and start, a toggle's options and an option
    'let r = askForm "Q", fields: ({ n: ({ type: ("integer"), value: (3) }), on: { type: "boolean", options: ([({ value: false, text: "Off" }), { value: true, text: "On" }]) } })\nsay "${r.n} ${r.on}"',
    // (the second form has no such field: V30 §15 makes the read an error, #6656; until then the run stops there)
    [
      `let r = ${integer}\nlet t: integer = r.impact\nr = askForm "Q2", fields: { other: { type: "text" } }\nsay "\${r.impact}"`,
      { warns: ["TSV042 «r.impact»", "TSV043 «r.impact»"], ends: ["TSR017"] },
    ],
    // (#6705: a second warning at the one read)
    [
      `let o: object? = hostValue\nlet r = ${integer}\nlet y = o otherwise r\nlet n: integer = y.impact\nsay "\${n}"`,
      {
        warns: [OUTSIDE, "TSV041 «y.impact»", "TSV043 «y.impact»"],
        ends: [...DOMAIN, host].map((value) => (value === null ? "halted" : "TSR058")),
      },
    ],
    // (each store is checked, so V30 §13 asks no warning at the read after it: #4862)
    [
      `let r = ${integer}\nr.impact = hostValue\nlet t: integer = r.impact\nsay "\${t}"`,
      { warns: [OUTSIDE, "TSV041 «r.impact»"], ends: kept },
    ],
    [
      `let r = ${integer}\nlet c = r\nc.impact = hostValue\nlet t: integer = c.impact\nsay "\${t}"`,
      { warns: [OUTSIDE, "TSV041 «c.impact»"], ends: kept },
    ],
  ];
  for (const row of rows) {
    const [body, stated] = typeof row === "string" ? [row, {}] : row;
    formAsToday(
      `${body}\nsay "after"\nexit\n`,
      body.includes("hostValue") ? [...DOMAIN, host] : [null],
      undefined,
      stated,
    );
  }
  for (const [use, code] of [
    ['for x in r {\n  say "x"\n}', "TSV012"],
    ["say r[0]", "TSV043"],
    ['r.impact = "x"', "TSV041"],
    ['r = { impact: "x" }', "TSV041"],
    ["let s: string = r.impact", "TSV041"],
  ] as const)
    erredAsToday(`let r = ${integer}\n${use}`, code);
});
