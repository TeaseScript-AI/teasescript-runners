// The row guard's declared lists and the declared positions' samples (#2488's reach).

import { calendarDuration, wholeDuration } from "../../../src/duration.js";
import { type SyntaxKind } from "../../../src/type-inference/core/slice-syntax.js";
import {
  operandRules,
  runCheckedPosition,
} from "../../../src/type-inference/core/slice-syntax/operand-rules.js";
import { CONVERSIONS, isConversion } from "../../../src/conversions.js";
import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import type { ValueKind } from "../../../src/values/value-kinds.js";
import {
  CHOICE_REFUSED,
  PREFILL_LITERALS,
  PREFILL_OPERANDS,
  PREFILLED_ASKS,
  SCALAR_LITERALS,
} from "./ask-templates.js";
import {
  CONVERSION_INPUTS,
  declaration,
  spoken,
  NESTED_OPERANDS,
  OPERAND_TEMPLATES,
  SAMPLED_TEMPLATES,
} from "./row-templates.js";

/** A literal of each kind the slice writes one of: a sample's first origin. */
const LITERALS: Readonly<Partial<Record<ValueKind, string>>> = {
  integer: "2",
  number: "2.5",
  string: '"text"',
  boolean: "true",
  null: "null",
  regex: "/a/",
  range: "1..=2",
  list: "[1]",
  object: "{v: 1}",
  duration: "2 s",
  calendarDuration: "1 calendar month",
  angle: "90 deg",
};

/** The kinds no host value can be (`HOSTLESS_VALUES`). */
type HostlessKind = "speaker" | "timer" | "media" | "messageHandle" | "camera" | "permanentButton";

/**
 * A host value of each other kind (`VALUE_KINDS`): a sample's third origin, a typed ingress of the host global
 * (`let m: <kind> = hostValue`) whose runs take that value too. A new kind does not type-check here until it is placed.
 */
export const HOST_VALUES: Readonly<
  Record<Exclude<ValueKind, HostlessKind>, SerializableRuntimeValue>
> = {
  integer: 2,
  number: 2.5,
  string: "text",
  boolean: true,
  null: null,
  duration: wholeDuration(2000),
  calendarDuration: calendarDuration({ months: 1, days: 0, milliseconds: 0 }),
  angle: { kind: "angle", degrees: 90 },
  date: { kind: "date", year: 2027, month: 4, day: 17 },
  time: { kind: "time", hour: 14, minute: 30, second: 0, millisecond: 0 },
  datetime: {
    kind: "datetime",
    year: 2027,
    month: 4,
    day: 17,
    hour: 14,
    minute: 30,
    second: 0,
    millisecond: 0,
  },
  absoluteDateTime: { kind: "absoluteDateTime", epochMilliseconds: 1807000000000 },
  // (a file the transfer rows' projects hold, which ends: a `goto` of `main.tease` would start the sample forever)
  script: { kind: "script", path: "part.tease" },
  regex: { kind: "regex", source: "a", flags: "" },
  range: { kind: "range", start: 1, end: 2, inclusive: true },
  list: { kind: "list", items: [1] },
  set: { kind: "set", items: [1] },
  dict: { kind: "dict", entries: [{ key: "n", value: 1 }] },
  object: { kind: "object", properties: [{ name: "v", value: 1 }] },
};

/**
 * A value of each kind no host value can be: a speaker reference and a timer, media or message handle, which only the
 * runtime creates, and a camera view and a permanent button, which have no written type either. The declared positions'
 * test requires the host to refuse each.
 */
export const HOSTLESS_VALUES: Readonly<Record<HostlessKind, SerializableRuntimeValue>> = {
  speaker: { kind: "speakerReference", speakerId: 0, identifier: "guide" },
  timer: { kind: "timerHandle", timerId: 1 },
  media: { kind: "mediaHandle", mediaId: 1 },
  messageHandle: { kind: "messageHandle", messageId: 1 },
  camera: { kind: "cameraView" },
  permanentButton: { kind: "permanentButtonHandle", buttonId: 1 },
};

/** A command operand's first template, or a prefill's (`PREFILL_OPERANDS`), with `value` in place of the host global. */
const commandWith = (row: SyntaxKind, operand: string, value: string): string =>
  (SAMPLED_TEMPLATES[row]?.[operand]?.[0] ?? PREFILL_OPERANDS[operand]!).replace(
    "hostValue",
    value,
  );

/** A value of one kind, from one origin, in one command operand position. */
export interface Sample {
  readonly row: SyntaxKind;
  readonly operand: string;
  /** Its value's kind; none where the value fails before it is one (`FAILING_PRODUCER`). */
  readonly kind: string;
  readonly origin:
    | "literal"
    | "conversion"
    | "ingress"
    | "failing"
    | "nested"
    | "carrier"
    | "otherwise"
    | "property"
    | "narrowed";
  /** What stands before the command. */
  readonly prelude: string;
  /** The operand's value as the command writes it. */
  readonly value: string;
  /** The command holding it. */
  readonly command: string;
  /** The host value its runs take besides `DOMAIN`'s: the ingress's kind. */
  readonly host?: SerializableRuntimeValue;
}

/**
 * A value whose producer the slice admits and which fails at run time, before it is a value of any kind: a list read past
 * its end. A sample's fourth origin, without a kind.
 */
const FAILING_PRODUCER = "[1][4]";

/** The kinds a typed ingress is read with through an element, as a property or narrowed. */
const NESTED_KINDS = ["integer", "string", "boolean", "list", "date"] as const;

/** The host global carried, or a read of a place whose type is undecided, as (prelude, value). */
const CARRIERS: readonly (readonly [string, string])[] = [
  ["", "[hostValue][0]"],
  ["", "[hostValue].get(0, default: hostValue)"],
  ["", "{v: hostValue}.v"],
  ["let u = hostValue\n", "[u][0]"],
  ["let u = hostValue\n", "u"],
  ["let u = {v: hostValue}\n", "u.v"],
];

/**
 * Every sample: each command operand position (`SAMPLED_TEMPLATES`, or the templates given) with each origin's values,
 * each origin with its own kinds.
 */
export function samples(
  templates: Readonly<
    Partial<Record<SyntaxKind, Readonly<Record<string, readonly string[]>>>>
  > = SAMPLED_TEMPLATES,
): Sample[] {
  const values = [
    ...Object.entries(LITERALS).map(([kind, value]) => ({
      kind,
      origin: "literal" as const,
      prelude: "",
      value: value!,
    })),
    ...Object.entries(CONVERSION_INPUTS).map(([name, text]) => ({
      kind: isConversion(name) ? CONVERSIONS[name].result : name,
      origin: "conversion" as const,
      prelude: "",
      value: `${name}(${text}, default: hostValue)`,
    })),
    ...Object.entries(HOST_VALUES).map(([kind, host]) => ({
      kind,
      origin: "ingress" as const,
      prelude: `let m: ${kind} = hostValue\n`,
      value: "m",
      host,
    })),
    { kind: "none", origin: "failing" as const, prelude: "", value: FAILING_PRODUCER },
    // (a typed ingress read through an element: the outside value its store's check stands for, carried)
    ...NESTED_KINDS.flatMap((kind) =>
      ["[m][0]", "[m].get(0, default: m)"].map((value) => ({
        kind,
        origin: "nested" as const,
        prelude: `let m: ${kind} = hostValue\n`,
        value,
        host: HOST_VALUES[kind],
      })),
    ),
    ...CARRIERS.map(([prelude, value]) => ({
      kind: "unknown",
      origin: "carrier" as const,
      prelude,
      value,
    })),
    ...NESTED_KINDS.flatMap((kind) =>
      LITERALS[kind] === undefined
        ? []
        : [
            {
              kind,
              origin: "otherwise" as const,
              prelude: "",
              value: `hostValue otherwise ${LITERALS[kind]}`,
            },
          ],
    ),
    // (a typed ingress's property: an outside value its store's check does not stand for)
    ...NESTED_KINDS.map((kind) => ({
      kind,
      origin: "property" as const,
      prelude: "let m: object = hostValue\n",
      value: "m.v",
      host: {
        kind: "object",
        properties: [{ name: "v", value: HOST_VALUES[kind] }],
      } satisfies SerializableRuntimeValue,
    })),
    ...NESTED_KINDS.map((kind) => ({
      kind,
      origin: "narrowed" as const,
      prelude: `let m: ${kind}? = hostValue\nif m == null {\n  exit\n}\n`,
      value: "m",
      host: HOST_VALUES[kind],
    })),
  ];
  return Object.entries(templates).flatMap(([key, operands]) => {
    // EVIDENCE: invariant: the templates' keys are AST kinds (`SAMPLED_TEMPLATES`' type).
    const row = key as SyntaxKind;
    return Object.keys(operands!).flatMap((operand) =>
      values.map((value) => ({
        row,
        operand,
        ...value,
        command: commandWith(row, operand, value.value),
      })),
    );
  });
}

/** A fitting value of each declared position: the command with it is a sample's fitting twin. */
const FITTING_OPERANDS: Readonly<Partial<Record<SyntaxKind, Readonly<Record<string, string>>>>> = {
  showImageStatement: { image: '"a.png"' },
  openUrlStatement: { url: '"https://example.com"', buttonText: '"Go"', alwaysButton: "true" },
  exportTextStatement: { text: '"t"', title: '"t"', fileName: '"f.txt"' },
  showPopupStatement: { message: '"m"', buttonText: '"Go"' },
  importTextExpression: { title: '"t"', prefill: '"p"' },
  waitStatement: { duration: "2 s" },
  timerStatement: { display: '"hidden"', duration: "2 s", amount: "2", label: '"t"' },
  playMediaStatement: {
    file: '"a.mp3"',
    repeat: "false",
    startAt: "1 s",
    endAt: "2 s",
    volume: "0.5",
  },
  saveStatement: { key: '"k"' },
  deleteStatement: { key: '"k"' },
  showButtonStatement: { label: '"Go"', background: '"red"', timeout: "2 s" },
  sayStatement: { pacing: "instant" },
  sayExpression: { pacing: "instant" },
  gotoStatement: { target: 'script("part.tease")' },
  callFileStatement: { target: 'script("part.tease")' },
  interactionExpression: {
    ...Object.fromEntries(
      [...PREFILLED_ASKS, "askPassword"].flatMap((ask) => [
        [`${ask}.question`, '"q"'],
        [`${ask}.hint`, '"h"'],
      ]),
    ),
    "askText.prefill": '"p"',
    "askNumber.prefill": "2.5",
    "askInteger.prefill": "2",
    "askBoolean.question": '"q"',
    "askBoolean.yesText": '"y"',
    "askBoolean.noText": '"n"',
    "askBoolean.prefill": "true",
    "askChoice.prefill": "2",
    "askChoice.option": "1",
    "askChoice.element": "1",
    "askChoice.label": '"A"',
    "askChoice.labelledElement": '"A"',
    "askChoice.background": '"red"',
    "askChoice.text": '"t"',
  },
};

/**
 * The fitting twins written whole, for a position whose fitting value no expression of the slice writes without the host
 * global, which a context narrows to no value of its kind: a date or time prefill, whose twin asks without one.
 */
const FITTING_COMMANDS: Readonly<Record<string, string>> = {
  "askDate.prefill": 'let r = askDate("q")',
  "askTime.prefill": 'let r = askTime("q")',
  "askDateTime.prefill": 'let r = askDateTime("q")',
};

/** The kind a date or time ask's prefill takes (V30 §20, Prefilled answers). */
const OWN_KINDS: Readonly<Record<string, string>> = {
  "askDate.prefill": "date",
  "askTime.prefill": "time",
  "askDateTime.prefill": "datetime",
};

/** A sample's fitting twin: its command with the position's fitting value, or the twin written whole. */
const twinCommand = (sample: Sample): string =>
  FITTING_COMMANDS[sample.operand] ??
  commandWith(sample.row, sample.operand, FITTING_OPERANDS[sample.row]![sample.operand]!);

/**
 * The positions of open rows whose host global, or sample (`samples`), the route refuses after the syntax gate, by
 * name: that source, which must be refused with `text` in every mode, and the same position with a value the slice
 * admits, which must pass the guard's three rules. `gate` names the refusal's place; the record carries only `text`,
 * which only that gate writes. A refusal not listed fails the guard, and so does a listed one that no longer occurs.
 */
export const DECLARED_REFUSALS: readonly {
  readonly row: SyntaxKind;
  readonly position: string;
  readonly refused: string;
  readonly admitted: string;
  readonly gate: string;
  readonly text: string;
}[] = [
  // (the operators' stores of outside data that the analysis cannot show to fit their place: R, #2977)
  ...[
    ['let t = "a" + hostValue', 'let t = "a" + "b"'],
    ["let xs = [1] + hostValue", "let xs = [1] + [2]"],
  ].map(([refused, admitted], at) => ({
    row: "binaryExpression" as const,
    position: `a join or a text \`+\` of host data, ${at}`,
    refused: refused!,
    admitted: admitted!,
    gate: "outcomeOf, after every other refusal (src/type-inference/core/backend.ts)",
    text: "a store of outside data that the analysis cannot show fits its place",
  })),
  {
    row: "unitExpression",
    position: "the amount, text",
    refused: 'let t = "a"\nlet d = t s',
    admitted: "let t = 2\nlet d = t s",
    gate: "outsideAnswers (src/type-inference/core/slice-answers.ts)",
    text: "this unit expression",
  },
  {
    row: "unitExpression",
    position: "the amount, a known fraction of calendar months",
    refused: "let n = 1.5\nlet c = n calendar months",
    admitted: "let n = 1\nlet c = n calendar months",
    gate: "coreCheckResult (src/type-inference/core/check-result/check-result.ts)",
    text: "this unit expression",
  },
  ...samples()
    .filter(
      (sample) =>
        (sample.row === "gotoStatement" || sample.row === "callFileStatement") &&
        ["literal", "conversion", "failing"].includes(sample.origin) &&
        sample.kind !== "script",
    )
    .map((sample) => ({
      row: sample.row,
      position: `the computed target, ${sample.kind} (${sample.origin})`,
      refused: sample.command,
      admitted: `${sample.row === "gotoStatement" ? "goto" : "call"} script("part.tease")`,
      gate: "outsideAnswers (src/type-inference/core/slice-answers.ts)",
      text: "an operand its instruction does not take",
    })),
  // (a built-in speaker field's value of a kind it does not take, or unknown where no runtime check is cited; a
  // `defaultSaySkippable` of any known kind but a truth value is today's compile error, so it has no entry here)
  ...(
    [
      ["displayName", "/a/", '"Vera"'],
      ["title", "/a/", '"Vera"'],
      ["shortTitle", "/a/", '"Vera"'],
      ["firstName", "/a/", '"Vera"'],
      ["lastName", "/a/", '"Vera"'],
      ["presentation", "[1]", '"bubble"'],
      ["bubble", '"x"', '{background: "#334455"}'],
      ["prose", '"x"', '{align: "left"}'],
      ["font", "5", '"Georgia"'],
      ["avatar", "5", '"a.jpg"'],
      ["color", "[1]", '"#336699"'],
      ["color", "hostValue", '"#336699"'],
      ["alias", "5", '"pet"'],
      ["alias", "null", '"pet"'],
      ["gender", "5", '"female"'],
      ["gender", "hostValue", '"female"'],
    ] as const
  ).map(([field, refused, admitted]) => ({
    row: "speakerDeclaration" as const,
    position: `the field ${field}, ${refused}`,
    refused: spoken(declaration(field, refused)),
    admitted: spoken(declaration(field, admitted)),
    gate: "outsideAnswers (src/type-inference/core/slice-answers.ts)",
    text: "this speaker property",
  })),
  // (a check into a parameter or a result without a written type, whose contract the core reads from every call: the
  // route publishes none there, #2667's R1; the twin writes the type. A parameter every use of which takes each call's
  // own argument owes none, #2686: `type-core-candidate-direct.test.ts`)
  {
    row: "functionDeclaration",
    position: "a property of an untyped parameter that the host value fills in the body",
    refused: "function f(p) {\n  p.n = hostValue\n  say p.n\n}\nf({n: 1})",
    admitted: "function f(p: object) {\n  p.n = hostValue\n  say p.n\n}\nf({n: 1})",
    gate: "runtimeChecks (src/type-inference/core/check-result/runtime-plan.ts)",
    text: "a check or a diagnostic at a function's parameter or result without a written type",
  },
  // (a play's handle, `let m = …`, which the `null` ingress's own `m` declares again: TSV001 before its written type)
  ...samples()
    .filter(
      (sample) =>
        sample.origin === "ingress" &&
        sample.kind === "null" &&
        sample.row !== "playMediaExpression",
    )
    .map((sample) => ({
      row: sample.row,
      position: `${sample.operand}, ${sample.kind} (${sample.origin})`,
      refused: `${sample.prelude}${sample.command}`,
      // (where the host global is refused, a value of the position's kind: a choice object's text or value,
      // `askBooleans`' texts and cancel shorthand and `askForm`'s submit shorthand, which take only proven text; a
      // cue's position, a date or time prefill, `askForm`'s `onTimeout:` and a field's `optional:`, #5691)
      admitted: commandWith(
        sample.row,
        sample.operand,
        {
          "askChoice.returnedText": '"t"',
          "askChoice.value": '"t"',
          "askBooleans.texts": '["A"]',
          "askBooleans.cancel": '"No"',
          "askForm.submit": '"Go"',
          at: "1 s",
          beforeEnd: "1 s",
          "askDate.prefill": 'toDate("2026-10-05")',
          "askTime.prefill": 'toTime("20:00")',
          "askDateTime.prefill": 'toDateTime("2026-10-05T20:00")',
          "askForm.onTimeout": '"submit"',
          "askForm.optional": "true",
        }[sample.operand] ?? "hostValue",
      ),
      gate: "annotationOutside (src/type-inference/core/slice-syntax.ts)",
      text: "this written type",
    })),
  // (a date or time ask's prefill: a scalar literal, which the syntax check refuses; past it, the host global, which
  // V30 §20 checks as the input opens (#5691), and every other sample of the first four origins but the ask's own
  // kind, V30's compile error the refusal stands in for (#2720); the `null` ingress aside, which its written type
  // refuses first. `askChoice`'s every prefill plans, V30 §19)
  ...[
    ...Object.entries(PREFILL_OPERANDS).map(([operand, template]) => ({
      operand,
      position: `${operand}, the host global`,
      refused: template,
      kind: "the host global",
      literal: false,
    })),
    ...samples({
      interactionExpression: Object.fromEntries(
        Object.entries(PREFILL_OPERANDS).map(([operand, template]) => [operand, [template]]),
      ),
    })
      .filter(
        (sample) =>
          ["literal", "conversion", "ingress", "failing"].includes(sample.origin) &&
          !(
            sample.origin === "literal" && PREFILL_LITERALS[sample.operand]!.includes(sample.kind)
          ) &&
          !(sample.origin === "ingress" && sample.kind === "null"),
      )
      .map((sample) => ({
        operand: sample.operand,
        position: `${sample.operand}, ${sample.kind} (${sample.origin})`,
        refused: `${sample.prelude}${sample.command}`,
        kind: sample.kind,
        literal: sample.origin === "literal",
      })),
  ]
    .filter(({ operand, kind }) => Object.hasOwn(OWN_KINDS, operand) && kind !== OWN_KINDS[operand])
    .map(({ operand, position, refused, kind, literal }) => {
      const screened = literal && SCALAR_LITERALS.includes(kind);
      return {
        row: "interactionExpression" as const,
        position,
        refused,
        admitted:
          FITTING_COMMANDS[operand] ??
          commandWith(
            "interactionExpression",
            operand,
            FITTING_OPERANDS.interactionExpression![operand]!,
          ),
        gate: screened
          ? "askPrefillAdmitted (src/type-inference/core/slice-syntax.ts)"
          : "outsideAnswers (src/type-inference/core/slice-answers.ts)",
        text: screened ? "this ask" : "an operand its instruction does not take",
      };
    }),
  // (an `askChoice` button the core's check of the buttons has something to say of, `CHOICE_REFUSED`)
  ...samples()
    .filter((sample) => CHOICE_REFUSED[sample.operand]?.includes(`${sample.origin} ${sample.kind}`))
    .map((sample) => ({
      row: "interactionExpression" as const,
      position: `${sample.operand}, ${sample.kind} (${sample.origin})`,
      refused: `${sample.prelude}${sample.command}`,
      admitted: twinCommand(sample),
      gate: "outsideAnswers (src/type-inference/core/slice-answers.ts)",
      text: "this operand",
    })),
  ...Object.entries(OPERAND_TEMPLATES).flatMap(([row, operands]) =>
    Object.entries(operands ?? {}).flatMap(([operand, templates]) =>
      // (a position the route plans past with TSV078 and the run's check takes any unknown, nested too, #5691)
      operandRules(row)?.[operand] === undefined || runCheckedPosition(row, operand)
        ? []
        : templates.flatMap((template, at) =>
            // (a property or element read and a `get` beside a default are values made at the operand, admitted, #6791)
            NESTED_OPERANDS.filter((nested) => nested.startsWith("fromJson(")).map((nested) => ({
              // EVIDENCE: invariant: the templates' keys are AST kinds (`OPERAND_TEMPLATES`' type).
              row: row as SyntaxKind,
              position: `${operand} ${at}, ${nested}`,
              refused: template.replace("hostValue", nested),
              admitted: template,
              gate: "outsideAnswers (src/type-inference/core/slice-answers.ts)",
              text: "an operand its instruction does not take",
            })),
          ),
    ),
  ),
  // (a choice object's text or value from the host: what the button returns, which the script cannot know)
  ...[
    [
      "askChoice.returnedText",
      "let r = askChoice {text: hostValue}",
      'let r = askChoice {text: "t"}',
    ],
    [
      "askChoice.value",
      'let r = askChoice {value: hostValue, text: "t"}',
      'let r = askChoice {value: 1, text: "t"}',
    ],
  ].map(([position, refused, admitted]) => ({
    row: "interactionExpression" as const,
    position: `${position!}, the host global`,
    refused: refused!,
    admitted: admitted!,
    gate: "outsideAnswers (src/type-inference/core/slice-answers.ts)",
    text: "this operand",
  })),
];

/**
 * The runs of a template whose failure the row guard requires in every mode: the template, why the failure stands (an
 * accepted record, or the open issue that decides it while nothing accepted does), the check's field and place in the
 * route's plan, and the failure's code at `at`.
 */
export const DECLARED_RUN_FAILURES: readonly {
  readonly template: string;
  readonly basis: { readonly record: string } | { readonly issue: number };
  readonly field: string;
  /** The template's text the check stands at in the route's plan (`main.tease`). */
  readonly checkAt: string;
  readonly code: string;
  readonly at: string;
}[] = [
  {
    template: "let xs = [1]\nlet x: integer = xs.get(hostValue, default: 0)",
    basis: {
      record:
        "V30 §16, reading an element with a default: a non-whole index of unknown type fails with TSR024",
    },
    field: "indexCheck",
    checkAt: "xs.get(hostValue, default: 0)",
    code: "TSR024",
    at: "hostValue",
  },
  // undecided (#2536): which span TSR058 stands at when the value arrives through a call's default
  ...[
    'let v: integer = fromJson("bad", default: hostValue)',
    'let t: string = decryptText("x", password: "pw", default: hostValue)',
  ].map((template) => ({
    template,
    basis: { issue: 2536 },
    field: "fallbackCheck",
    checkAt: "hostValue",
    code: "TSR058",
    at: "hostValue",
  })),
  {
    template: "let a: integer? = null\nlet x: integer = a otherwise hostValue",
    basis: {
      record:
        "r4-484, a fallback after a value with a written type takes that type: a written left's fallback is checked against its type at the fallback",
    },
    field: "fallbackCheck",
    checkAt: "a otherwise hostValue",
    code: "TSR058",
    at: "hostValue",
  },
];

/** The control-flow contexts the guard samples a command in (R12, R16). */
export const CONTEXTS: Readonly<Record<string, (command: string) => string>> = {
  straight: (command) => `${command}\nexit\n`,
  "after exit": (command) => `exit\n${command}\n`,
  "after an exiting if": (command) => `if true {\n  exit\n}\n${command}\nexit\n`,
  "after an exiting for": (command) => `for part in [1] {\n  exit\n}\n${command}\nexit\n`,
  "in a branch": (command) => `let b = hostValue == null\nif b {\n  ${command}\n}\nexit\n`,
  "where the host global is null": (command) => `if hostValue == null {\n  ${command}\n}\nexit\n`,
  "where it is not null": (command) =>
    `if hostValue == null {\n  say "n"\n} else {\n  ${command}\n}\nexit\n`,
  "where it is text": (command) => `if hostValue is string {\n  ${command}\n}\nexit\n`,
  "where it is no text": (command) =>
    `if hostValue is string {\n  say "t"\n} else {\n  ${command}\n}\nexit\n`,
};
