// The asks on the candidate route (#2488's step 1d): each ask but `askBooleans` and `askForm`, its answer stored into
// typed places and run with the player's answers as today's compiler runs it, `as` each speaker, the prefills, choices
// and forms the route refuses, and the order an ask refuses a request in, the derived oracle's too.

import assert from "node:assert/strict";
import baseTest from "node:test";
import { isDeepStrictEqual } from "node:util";

import { compileProject, compileProjectWithBackend } from "../../../src/compiler.js";
import type { InstructionPlan } from "../../../src/plan/model.js";
import { CORE_BACKEND } from "../../../src/type-inference/core/backend.js";
import { EMPTY_CHOICE_MESSAGE, TOO_MANY_CHOICES_MESSAGE } from "../../../src/choice-rules.js";
import { MAX_INTERACTION_OPTION_ENTRIES } from "../../../src/interaction-limits.js";
import { parse } from "../../../src/parser.js";
import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import { SliceIndex } from "../../../src/type-inference/core/check-result/slice-index.js";
import { positionsOf } from "../../../src/type-inference/core/slice-syntax/operand-rules.js";
import { compactAnalysis, coreRequest } from "../../helpers/type-core-analysis.js";
import { recordOfFile, runGlobals } from "../../helpers/type-core-route.js";
import { evaluateProject } from "../../helpers/type-core/derived/derived-transfers.js";
import { syntaxOf } from "../../helpers/type-core/derived/type-core-derived.js";
import { derive } from "../../helpers/type-core/derived/type-core-derived-checks.js";
import { HELD_MODES } from "../../helpers/type-core-held-host.js";
import { answer as answerOf, changes, differences } from "../../helpers/type-core-answer-pairs.js";
import {
  routedAnswer,
  stated,
  type Written,
  type WrittenRefusal,
} from "../../helpers/type-core-speaker-route.js";
import {
  OPTIONS,
  DOMAIN,
  answered,
  today,
  route,
  asToday,
  refusedAsToday,
  errorsAsToday,
  askOf,
  NOT_TAKEN,
} from "../../helpers/type-core/type-core-candidate-asks-setup.js";
import { skipping } from "../../helpers/core-refusals.js";
import { firstStop } from "../../helpers/type-core/emitted-build.js";
import { answers, answersWithRuns, routed, sitedIn } from "../../helpers/type-core/one-answer.js";

const test = skipping(baseTest, import.meta.url);

/** A host value no field shows: a list. */
const LIST = { kind: "list", items: [1] } satisfies SerializableRuntimeValue;

/**
 * Where the route refuses a source's misfit prefill: at the prefill, a computed one of the four asks the operand table
 * judges (#3102); at the ask, any other.
 */
function prefillRefusal(source: string): string {
  const ask = askOf(source);
  const prefill = /prefill: (.*)\)$/.exec(ask)?.[1];
  return prefill !== undefined && /^ask(Text|Number|Integer|Boolean)\(/.test(ask)
    ? `an operand its instruction does not take: ${prefill}`
    : `this ask: ${ask}`;
}

/** Each ask but `askForm` and `askBooleans` and the type of its answer. */
const ANSWERS: readonly (readonly [string, string])[] = [
  ['askText("q")', "string"],
  ['askNumber("q")', "number"],
  ['askInteger("q")', "integer"],
  ['askDate("q")', "date"],
  ['askTime("q")', "time"],
  ['askDateTime("q")', "datetime"],
  ['askPassword("q")', "string"],
  ['askBoolean("q")', "boolean"],
  ["askChoice 1, 2", "integer"],
  ['askChoice "a", "b"', "string"],
];

test("each ask's answer stored into a typed place runs as today's: its type, optional, through a later typed let", () => {
  for (const [ask, type] of ANSWERS) {
    asToday(`let r: ${type} = ${ask}\nsay "after"\nexit\n`);
    asToday(`let r: ${type}? = ${ask}\nsay "after"\nexit\n`);
    asToday(`let r = ${ask}\nlet s: ${type} = r\nsay "after"\nexit\n`);
    // the answer in place of the host global where that is null, with the host global's run checks: any other value runs
    // on only where it is of the ask's type
    const fits = (value: SerializableRuntimeValue): boolean =>
      value === null || (type === "integer" ? Number.isInteger(value) : typeof value === type);
    asToday(`let r: ${type} = hostValue otherwise ${ask}\nsay "after"\nexit\n`, DOMAIN, false, {
      warns: ["TSV041 «hostValue»"],
      ends: DOMAIN.map((value) => (fits(value) ? "halted" : "TSR058")),
    });
  }
});

test("an ask's answer stored where it does not fit is today's compile error, and the route publishes nothing", () => {
  for (const [ask, type] of ANSWERS) {
    const misfit = type === "integer" ? "string" : "integer";
    const source = `let r: ${misfit} = ${ask}\nexit\n`;
    const current = today(source);
    assert.equal(current.plan, null, source);
    for (const mode of HELD_MODES) {
      const own = route(source, mode);
      assert.ok(!("plan" in own) || own.plan === null, `${source} [${mode.name}]`);
    }
  }
});

test("an ask as a speaker, declared or the player, and in a message, a condition, a count and an index runs as today's", () => {
  for (const source of [
    'speaker boss {\n  displayName: "Boss"\n}\nlet r: integer = askInteger as boss("q")\nsay as boss "after"\nexit\n',
    'let r: boolean = askBoolean as player "q", yesText: "y", noText: "n"\nexit\n',
    'say askText("q")\nexit\n',
    'if askBoolean("q") {\n  say "y"\n}\nexit\n',
    'repeat askInteger("q") {\n  say "r"\n}\nexit\n',
    'let r = askText bubble(color: hostValue) "q"\nexit\n',
  ])
    asToday(source);
  // (outside data warns, V30 §13, #5754)
  asToday(
    'let r = askText as player prose(align: "center") ("q", hint: hostValue, prefill: "p")\nexit\n',
    DOMAIN,
    false,
    { warns: ["TSV078 «hostValue»"] },
  );
  // (the answer 2 is past the list's end, V30 §16)
  asToday('let r = [1, 2][askInteger("q")]\nexit\n', [null], false, { ends: ["TSR025"] });
});
/** Today's TSV039 at a prefill, by its text and sentence. */
const tsv039 = (at: string, sentence: string): Written => ["error", "TSV039", at, sentence];

/**
 * A row of the computed prefills (#3102): its source, today's diagnostics and the route's answer, each stated before
 * either compiler runs; where it plans, what its ask opens with.
 */
type PrefillRow = readonly [
  source: string,
  today: readonly Written[],
  route: readonly Written[] | WrittenRefusal,
  opens?: Opening | ((hostValue: SerializableRuntimeValue) => Opening),
];

/** How a row's run opens its ask: `prefill/preselected button`, one of several, or the code it stops with instead. */
type Opening = string | readonly string[];

/** A row whose route answer is today's: a prefill every value of which misfits (V30 §20, ADR 0021 rule 1.10). */
const erredRow = (source: string, written: readonly Written[]): PrefillRow => [
  source,
  written,
  written,
];

/** V30 §13's warning at a prefill that may hold a host value, read by name (#5754). */
const OUTSIDE_PREFILL: Written = [
  "warning",
  "TSV078",
  "prefill: «hostValue»",
  "'hostValue' may be a value of another type here. If it is, the Tease stops with an error at this line. Check its type first. 'hostValue' comes from outside the script, so its type is known only when the script runs.",
];

/** V30 §13's warning at a host value that a conversion without a `default:` may not convert. */
const unconverted = (conversion: string): Written => [
  "warning",
  "TSV078",
  `${conversion}(«hostValue»)`,
  `The compiler cannot check here yet that ${conversion}(...) converts 'hostValue'; it is checked when the script runs. Give a fallback with 'default:' if the value may not convert.`,
];

/** Each row's stated answers against the real ones, in every mode. */
function prefillRows(rows: readonly PrefillRow[]): void {
  for (const [body, written, own, opens] of rows) {
    const files = [{ path: "main.tease", source: `${body}\nexit\n` }];
    if (
      own === written ||
      !("refused" in own || written.some(([severity]) => severity === "error"))
    ) {
      const plans: (InstructionPlan | null)[] = [];
      for (const mode of HELD_MODES) {
        const real = answerOf(() => {
          const result = mode.run(() => compileProjectWithBackend(files, OPTIONS, CORE_BACKEND));
          plans.push(result.plan);
          return result;
        }, files);
        assert.deepEqual(
          differences({ candidate: stated(files, own) }, { candidate: real }),
          [],
          `${body} [${mode.name}]`,
        );
        assert.ok(
          isDeepStrictEqual(plans.at(-1), plans[0]),
          `${body} [${mode.name}]: another plan`,
        );
      }
      const plan = plans[0];
      if (plan) {
        assert.ok(opens !== undefined, `${body}: states no opening`);
        for (const hostValue of DOMAIN) {
          const ran = answered(plan, hostValue);
          const opening = typeof opens === "function" ? opens(hostValue) : opens;
          assert.ok(
            [opening]
              .flat()
              .some((one) =>
                one.startsWith("TSR")
                  ? ran.startsWith(`failed ${one}@`)
                  : ran.startsWith("halted - after 1 ") && ran.endsWith(` {${one}}`),
              ),
            `${body}, ${JSON.stringify(hostValue)}: ${ran}`,
          );
        }
      }
      continue;
    }
    const today = answerOf(() => compileProject(files, OPTIONS), files);
    for (const mode of HELD_MODES)
      assert.deepEqual(
        differences(
          { today: stated(files, written), candidate: stated(files, own) },
          { today, candidate: mode.run(() => routedAnswer(files, OPTIONS)) },
        ),
        [],
        `${body} [${mode.name}]`,
      );
  }
}

/** Each prefilled ask's fitting value, written (#3102). */
const FITTING = {
  askText: '"Ada"',
  askNumber: "2.5",
  askInteger: "3",
  askBoolean: "true",
} as const;
type PrefilledAsk = keyof typeof FITTING;
/** What each ask opens with where its prefill is its fitting value: the field's text, or the button (Yes is 0). */
const OPENED: Readonly<Record<PrefilledAsk, string>> = {
  askText: "Ada/-",
  askNumber: "2.5/-",
  askInteger: "3/-",
  askBoolean: "-/0",
};
/** How an ask opens whose prefill is `value` (V30 §20). */
function openedBy(ask: PrefilledAsk, value: SerializableRuntimeValue): string {
  if (value === null || (typeof value === "string" && value.trim() === "")) return "-/-";
  if (ask === "askText") return typeof value === "string" ? `${value}/-` : "TSR052";
  if (ask === "askBoolean") return typeof value === "boolean" ? `-/${value ? 0 : 1}` : "TSR052";
  return typeof value === "number" && (ask === "askNumber" || Number.isInteger(value))
    ? `${value}/-`
    : "TSR052";
}
const EVERY_ASK: readonly PrefilledAsk[] = ["askText", "askNumber", "askInteger", "askBoolean"];
const NUMBERS: readonly PrefilledAsk[] = ["askNumber", "askInteger"];

/**
 * The operand forms the prefill rules admit (#3102): each with the asks it applies to, and its source, `ask(operand)`
 * being the ask's `let r = …` with that prefill and `v` its fitting value. A form the rules take and this table lacks is
 * untested, so a rule's change shows here. The forms the rules refuse where today plans are its costs (#3780's body).
 */
const ADMITTED_FORMS: readonly (readonly [
  form: string,
  asks: readonly PrefilledAsk[],
  source: (ask: (operand: string) => string, v: string) => string,
  /** How the ask opens where the form's value is not the fitting one. */
  opens?: Opening | ((hostValue: SerializableRuntimeValue, ask: PrefilledAsk) => Opening),
  /** Its warning, where it has one. */
  warned?: Written,
])[] = [
  ["a read", EVERY_ASK, (ask, v) => `let p = ${v}\n${ask("p")}`],
  ["a read in parentheses", EVERY_ASK, (ask, v) => `let p = ${v}\n${ask("((p))")}`],
  ["a property read", EVERY_ASK, (ask, v) => `let p = {a: ${v}}\n${ask("p.a")}`],
  ["an element read", EVERY_ASK, (ask, v) => `let p = [${v}]\n${ask("p[0]")}`],
  [
    "an element a store changed (#3760)",
    EVERY_ASK,
    (ask, v) => `let p = [${v}]\np[0] = ${v}\n${ask("p[0]")}`,
  ],
  ["a parameter", EVERY_ASK, (ask, v) => `function f(p) {\n  ${ask("p")}\n}\nf(${v})`],
  ["a parameter's default", EVERY_ASK, (ask, v) => `function f(p = ${v}) {\n  ${ask("p")}\n}\nf()`],
  ["a loop variable", EVERY_ASK, (ask, v) => `for p in [${v}] {\n  ${ask("p")}\n}`],
  [
    "outside data by name",
    EVERY_ASK,
    (ask) => ask("hostValue"),
    (value, ask) => openedBy(ask, value),
    OUTSIDE_PREFILL,
  ],
  [
    "an identity call",
    EVERY_ASK,
    (ask, v) => `function id(x) {\n  return x\n}\n${ask(`id(${v})`)}`,
  ],
  [
    "`otherwise` after a known `null`",
    ["askText", "askNumber", "askBoolean"],
    (ask, v) => ask(`null otherwise ${v}`),
  ],
  [
    "a call of an author function",
    ["askText", "askNumber", "askBoolean"],
    (ask, v) => `function f {\n  return ${v}\n}\n${ask("f()")}`,
  ],
  ["`+`", NUMBERS, (ask) => ask("(3) + 2"), "5/-"],
  ["`-`", NUMBERS, (ask) => ask("(3) - 2"), "1/-"],
  ["`*`", NUMBERS, (ask) => ask("(3) * 2"), "6/-"],
  ["`%`", NUMBERS, (ask) => ask("(3) % 2"), "1/-"],
  ["`/`", ["askNumber"], (ask) => ask("(3) / 2"), "1.5/-"],
  ["arithmetic on a read", NUMBERS, (ask) => `let p = 3\n${ask("p + 2")}`, "5/-"],
  ["a sign", NUMBERS, (ask) => ask("-(3)"), "-3/-"],
  ["a sign of a read", NUMBERS, (ask) => `let p = 3\n${ask("-p")}`, "-3/-"],
  ["a comparison", ["askBoolean"], (ask) => ask("3 == 3")],
  ["`and`", ["askBoolean"], (ask) => ask("true and true")],
  ["`or`", ["askBoolean"], (ask) => ask("false or false"), "-/1"],
  ["`not`", ["askBoolean"], (ask) => `let b = true\n${ask("not b")}`, "-/1"],
  ["an interpolation", ["askText"], (ask) => `let t = "Ada"\n${ask('"${t}"')}`],
  [
    "a conversion with `default:`",
    ["askText"],
    (ask) => ask('toString(hostValue, default: "s")'),
    (value) => openedBy("askText", String(value)),
  ],
  [
    "a conversion with `default:`",
    ["askNumber"],
    (ask) => ask("toNumber(hostValue, default: 2.5)"),
    (value) => (typeof value === "number" ? `${value}/-` : "2.5/-"),
  ],
  [
    "a conversion with `default:`",
    ["askNumber"],
    (ask) => ask("toInteger(hostValue, default: 3)"),
    (value) => (typeof value === "number" ? `${Math.trunc(value)}/-` : "3/-"),
  ],
  [
    "a conversion with `default:`",
    ["askBoolean"],
    (ask) => ask("toBoolean(hostValue, default: false)"),
    (value) => (value === true ? "-/0" : "-/1"),
  ],
  ...(
    [
      ["askText", "toString", (value) => openedBy("askText", String(value))],
      ["askNumber", "toNumber", (value) => (typeof value === "number" ? `${value}/-` : "TSR058")],
      ["askBoolean", "toBoolean", (value) => (value === true ? "-/0" : "TSR058")],
    ] satisfies readonly (readonly [
      PrefilledAsk,
      string,
      (value: SerializableRuntimeValue) => Opening,
    ])[]
  ).map(
    ([asked, conversion, opens]) =>
      [
        "a conversion without `default:`",
        [asked],
        (ask: (operand: string) => string) => ask(`${conversion}(hostValue)`),
        opens,
        unconverted(conversion),
      ] as const,
  ),
  [
    "`randomInteger` of a written range",
    ["askNumber"],
    (ask) => ask("randomInteger(1..=3)"),
    ["1/-", "2/-", "3/-"],
  ],
];

test("each operand form the prefill rules admit plans as today on each ask it applies to, and opens it as stated", () => {
  prefillRows(
    ADMITTED_FORMS.flatMap(([, asks, source, opens, warned]) =>
      asks.map((ask): PrefillRow => {
        const warnings = warned === undefined ? [] : [warned];
        return [
          source((operand) => `let r = ${ask}("q", prefill: ${operand})`, FITTING[ask]),
          warnings,
          warnings,
          typeof opens === "function"
            ? (hostValue) => opens(hostValue, ask)
            : (opens ?? OPENED[ask]),
        ];
      }),
    ),
  );
});

test("a computed prefill of the four asks is taken where today's checker takes it, and opens the ask as stated", () => {
  const store: readonly Written[] = [
    [
      "warning",
      "TSV041",
      "let v: integer = «hostValue»",
      "'v' is declared as a whole number (integer), but 'hostValue' may be a value of another type here. If it is, the Tease stops with an error at this line. Check that 'hostValue' is a whole number (integer) first. 'hostValue' comes from outside the script, so its type is known only when the script runs.",
    ],
  ];
  prefillRows([
    ['let v: integer? = 3\nlet r = askInteger("q", prefill: v)', [], [], "3/-"],
    // (the typed store stops any other value first, V30 §12)
    [
      'let v: integer = hostValue\nlet r = askInteger("q", prefill: v)',
      store,
      store,
      (value) => (Number.isInteger(value) ? `${value}/-` : "TSR058"),
    ],
    // (an identity call's literal is read as the call's argument, at no position: today types the call, not the literal,
    // and plans; the run checks it)
    [
      'function id(x) {\n  return x\n}\nlet r = askInteger("q", prefill: id(2.5))',
      [],
      [],
      "TSR052",
    ],
    ['function id(x) {\n  return x\n}\nlet r = askText("q", prefill: id("  "))', [], [], "-/-"],
    // (`randomInteger` through a place on `askInteger`)
    [
      'let n = randomInteger(1..=3)\nlet r = askInteger("q", prefill: n)',
      [],
      [],
      ["1/-", "2/-", "3/-"],
    ],
  ]);
});

test("text with a visible literal part is no prefill position: the screen takes it as written, with no answer query", () => {
  const positions = (source: string): readonly string[] => {
    const [statement] = parse(source).program.statements;
    assert.ok(statement?.kind === "letStatement", source);
    return positionsOf(statement.initializer).map(([position]) => position);
  };
  assert.ok(
    !positions('let r = askText("q", prefill: "prefix ${hostValue}")\n').includes(
      "askText.prefill",
    ),
  );
  assert.ok(
    positions('let r = askText("q", prefill: "${hostValue}")\n').includes("askText.prefill"),
  );
  assert.ok(
    positions('let r = askNumber("q", prefill: "n ${hostValue}")\n').includes("askNumber.prefill"),
  );
});

test("known prefill misfits give TSV039 on both routes", () => {
  prefillRows([
    erredRow('let v = 3\nlet r = askText("q", prefill: v)', [
      tsv039(
        "prefill: «v»",
        "The prefill of askText must be text, but 'v' holds a whole number (integer). Write it as text: 'prefill: \"${v}\"'.",
      ),
    ]),
    erredRow('let r = askText("q", prefill: toInteger(hostValue))', [
      tsv039(
        "toInteger(hostValue)",
        "The prefill of askText must be text, not a whole number (integer). Write it as text with interpolation: 'prefill: \"${...}\"'.",
      ),
      unconverted("toInteger"),
    ]),
    erredRow('let r = askBoolean("q", prefill: randomInteger(1..=3))', [
      tsv039(
        "randomInteger(1..=3)",
        "The prefill of askBoolean must be true or false, not a whole number (integer).",
      ),
    ]),
  ]);
});

test("a computed prefill today's checker refuses: today's error where every value misfits, else refused at the prefill: a misfit, a known one, by its place or form, or only `null`", () => {
  prefillRows([
    // (text at a prefill where a blank text opens the field empty, V30 §20: refused, #3971)
    [
      'let s = "x"\nlet r = askBoolean("q", prefill: s)',
      [
        tsv039(
          "prefill: «s»",
          "The prefill of askBoolean must be true or false, but 's' holds text (string).",
        ),
      ],
      { refused: NOT_TAKEN, at: "prefill: «s»" },
    ],
    // (a known whole number past the safe range, computed or signed: the lowering would put it into the request)
    ...["9007199254740991 + 1", "-9007199254740993"].map((prefill): PrefillRow => [
      `let r = askInteger("q", prefill: ${prefill})`,
      [
        tsv039(
          prefill,
          "The prefill of askInteger must be a whole number from -9007199254740991 through 9007199254740991. Use a smaller number, or remove 'prefill:'.",
        ),
      ],
      { refused: NOT_TAKEN, at: prefill },
    ]),
    // A number holding a whole value, read directly or in arithmetic.
    [
      'let v: number = 3\nlet r = askInteger("q", prefill: v)',
      [
        tsv039(
          "prefill: «v»",
          "The prefill of askInteger must be a whole number (integer), but 'v' holds a number. Round it with floor(...), round(...), or ceil(...).",
        ),
      ],
      { refused: NOT_TAKEN, at: "prefill: «v»" },
    ],
    // (text with an interpolation on another ask)
    [
      'let t = "a"\nlet r = askNumber("q", prefill: "n ${t}")',
      [
        tsv039(
          '"n ${t}"',
          "The prefill of askNumber must be a number, not text (string). Use a number, such as 'prefill: 10'.",
        ),
      ],
      { refused: NOT_TAKEN, at: '"n ${t}"' },
    ],
    [
      'let l = [1, 2]\nl[0] = 2.5\nlet r = askInteger("q", prefill: l[0])',
      [
        tsv039(
          "prefill: «l[0]»",
          "The prefill of askInteger must be a whole number (integer), not a number. Round it with floor(...), round(...), or ceil(...).",
        ),
      ],
      { refused: NOT_TAKEN, at: "prefill: «l[0]»" },
    ],
    // (a parameter whose default decides its place's type, called with another kind: refused by the place, as the
    // values the run reaches are the argument's only)
    [
      'function f(p = 3) {\n  let r = askText("q", prefill: p)\n}\nf("Bo")',
      [
        tsv039(
          "prefill: «p»",
          "The prefill of askText must be text, but 'p' holds a whole number (integer). Write it as text: 'prefill: \"${p}\"'.",
        ),
        [
          "error",
          "TSV041",
          '"Bo"',
          "'f' takes 'p' as a whole number (integer), so it cannot take text (string). To allow both, declare the parameter as 'p: integer | string = 3'.",
        ],
      ],
      { refused: NOT_TAKEN, at: "prefill: «p»" },
    ],
    [
      'function f: number {\n  return 3\n}\nlet r = askInteger("q", prefill: f())',
      [
        tsv039(
          "f()",
          "The prefill of askInteger must be a whole number (integer), not a number. Round it with floor(...), round(...), or ceil(...).",
        ),
      ],
      { refused: NOT_TAKEN, at: "f()" },
    ],
    // A function that always exits, called directly and through a let.
    [
      'function f {\n  exit\n}\nlet r = askText("q", prefill: f())',
      [
        tsv039(
          "f()",
          "The prefill of askText must be text, not null. Remove 'prefill:' to start with an empty field.",
        ),
      ],
      { refused: NOT_TAKEN, at: "f()" },
    ],
    [
      'function f {\n  exit\n}\nlet v = f()\nlet r = askInteger("q", prefill: v)',
      [
        tsv039(
          "prefill: «v»",
          "The prefill of askInteger must be a whole number (integer), but 'v' holds null. Remove 'prefill:' to start with an empty field.",
        ),
      ],
      { refused: NOT_TAKEN, at: "prefill: «v»" },
    ],
  ]);
});

// V30 §20: an askInteger prefill of type number (V30 §12: also a copy, an element or an operation of one) is a compile
// error; the route warns and the request checks it (#3810).
test("an askInteger prefill of a number is V30's TSV039 error", () => {
  for (const [body, ...diagnostics] of [
    ['let n: number = 3\nlet r = askInteger("q", prefill: n + 1)', "error TSV039 «n + 1»"],
    ['let p: number = 3\nlet r = askInteger("q", prefill: [p][0])', "error TSV039 «[p][0]»"],
    ['let p: number = 3\nlet r = askInteger("q", prefill: {a: p}.a)', "error TSV039 «{a: p}.a»"],
  ]) {
    const source = `${body}\nexit\n`;
    answers(source, { plan: false, diagnostics: sitedIn(source, ...diagnostics) });
  }
});

test("a prefill whose own test leaves it none of today's values plans where that test proves its kind and the run stops at a wrong value (#8144)", () => {
  const codes = (test: string, ask: string, start = "null"): string[] =>
    compileProject([
      {
        path: "main.tease",
        source: `function f(x = ${start}) {\n  if ${test} {\n    let r = ${ask}\n  }\n}\nf()\nexit\n`,
      },
    ]).diagnostics.map(({ code }) => code);
  for (const [kind, ask] of [
    ["integer", "askInteger(prefill: x)"],
    ["number", "askNumber(prefill: x)"],
    ["date", "askDate(prefill: x)"],
    ["string", 'askForm("q", fields: { a: { type: "text", value: x } })'],
  ] as const)
    assert.deepEqual(codes(`x is ${kind}`, ask), [], ask);
  // (a blank text opens the field empty without a word, where V30 §20 makes a known one an error; no test proves the
  // others a whole number, which a half need not be)
  for (const [test, ask] of [
    ["x is string", "askText(prefill: x)"],
    ["x is number", "askInteger(prefill: x)"],
    ["x is integer", "askInteger(prefill: x / 2)"],
  ] as const)
    assert.deepEqual(codes(test, ask), ["TSC014"], `${test}: ${ask}`);
  assert.deepEqual(codes("x is integer?", "askInteger(prefill: x)", '"a"'), ["TSC014"]);
});

test("a value the analysis loses on its way to a tested prefill stops the run as the input opens, with no warning yet (#8089)", () => {
  const { diagnostics, plan } = compileProject([
    {
      path: "main.tease",
      source:
        "function f(x) {\n  if x is integer {\n    say askInteger(prefill: x)\n  }\n  exit\n}\nf(100000000000000000000)\nexit\n",
    },
  ]);
  assert.deepEqual(diagnostics, []);
  assert.match(answered(plan!, null), /^failed TSR052@/u);
});

// V30 §20: a prefill "known at compile time to be `null`" is an error, and one that may be `null` is ordinary.
test("a prefill that is null on every way to the ask is V30's TSV039 error; one that may be null has no message", () => {
  for (const [ask, type, value] of [
    ["askText", "string", '"x"'],
    ["askNumber", "number", "2.5"],
    ["askInteger", "integer", "3"],
    ["askBoolean", "boolean", "true"],
    ["askDate", "date", 'toDate("2026-10-05")'],
  ] as const) {
    const prefilled = `let r = ${ask}("q", prefill: v)\nexit\n`;
    const known = `let v: ${type}? = ${value}\nif hostValue == 1 {\n  v = null\n} else {\n  v = null\n}\n${prefilled}`;
    answers(known, { plan: false, diagnostics: sitedIn(known, "error TSV039 prefill: «v»") });
    // (the way past the `if` holds the declaration's own `null`)
    const again = `let v: ${type}? = null\nif hostValue == 1 {\n  v = null\n}\n${prefilled}`;
    answers(again, { plan: false, diagnostics: sitedIn(again, "error TSV039 prefill: «v»") });
    const tested = `let v: ${type}? = hostValue\nif v is ${type} {\n  exit\n}\n${prefilled}`;
    answers(tested, {
      plan: false,
      diagnostics: sitedIn(tested, "warning TSV041 «hostValue»", "error TSV039 prefill: «v»"),
    });
    const may = `let v: ${type}? = ${value}\nif hostValue == 1 {\n  v = null\n}\n${prefilled}`;
    answers(may, { plan: true, diagnostics: [] });
    const kept = `let v: ${type}? = hostValue\nif v is not ${type} {\n  exit\n}\n${prefilled}`;
    answers(kept, { plan: true, diagnostics: sitedIn(kept, "warning TSV041 «hostValue»") });
  }
  // a store that a run reaches before the ask, below it in the source, in a function or in a block
  for (const body of [
    'let v: string? = null\nfor i in 1..=2 {\n  let r = askText("q", prefill: v)\n  v = r\n}',
    'let v: string? = null\nfunction f {\n  let r = askText("q", prefill: v)\n}\nf()\nv = "x"\nf()',
    'let v: string? = null\nfunction f {\n  v = "x"\n}\nf()\nlet r = askText("q", prefill: v)',
    'let v: string? = null\ntimer async 1 s {\n  v = "x"\n}\nwait 2 s\nlet r = askText("q", prefill: v)',
  ])
    answers(`${body}\nexit\n`, { plan: true, diagnostics: [] });
});

test("a computed prefill that may fit its ask plans: outside data warned and checked when the input opens (V30 §20)", () => {
  // (outside data in a place that may hold `null`, which its store checks, an `otherwise` of outside data, a rounding, a
  // conversion without `default:`, whose value warns too, and `randomInteger`; the warning at a prefill the compiler
  // proves fits is #3810's)
  const unchecked = (at: string, name = "this value"): Written => [
    "warning",
    "TSV078",
    at,
    `The compiler cannot check the type of ${name} here yet; it is checked when the script runs.`,
  ];
  const fromOutside: Written = [
    "warning",
    "TSV041",
    "let m: integer? = «hostValue»",
    "'m' is declared as a whole number (integer) or null, but 'hostValue' may be a value of another type here. If it is, the Tease stops with an error at this line. Check that 'hostValue' is a whole number (integer) first. 'hostValue' comes from outside the script, so its type is known only when the script runs.",
  ];
  const rows: [string, Written[], (value: SerializableRuntimeValue) => Opening][] = [
    [
      'let m: integer? = hostValue\nlet r = askInteger("q", prefill: m)',
      [fromOutside],
      // (the typed store stops any other value first, V30 §12)
      (value) =>
        value === null || Number.isInteger(value) ? openedBy("askInteger", value) : "TSR058",
    ],
    [
      'let r = askNumber("q", prefill: hostValue otherwise 2)',
      [
        [
          "warning",
          "TSV078",
          "prefill: «hostValue otherwise 2»",
          "This value may be of another type here. If it is, the Tease stops with an error at this line. Keep the value in a new variable only when the script gets to it, and check its type first. The value comes from outside the script, so its type is known only when the script runs.",
        ],
      ],
      (value) => openedBy("askNumber", value ?? 2),
    ],
    ...(
      [
        ["floor(2.5)", () => "2/-"],
        [
          "toInteger(hostValue)",
          (value) => (typeof value === "number" ? `${Math.trunc(value)}/-` : "TSR058"),
        ],
        ["randomInteger(1..=3)", () => ["1/-", "2/-", "3/-"]],
      ] satisfies [string, (value: SerializableRuntimeValue) => Opening][]
    ).map(([prefill, opens]): (typeof rows)[number] => [
      `let r = askInteger("q", prefill: ${prefill})`,
      [
        unchecked(`let r = askInteger("q", prefill: «${prefill}»)`),
        ...(prefill === "toInteger(hostValue)" ? [unconverted("toInteger")] : []),
      ],
      opens,
    ]),
  ];
  prefillRows(rows.map(([source, written, opens]) => [source, written, written, opens]));
});

test("a prefill the decision of an untyped parameter takes answers as the same source without the ask, at every other construct", () => {
  // (#2686: the decision leaves out the argument of a call no run reaches, where today's checker gives TSV041; the
  // source without the ask is the control, not accepted behaviour)
  for (const [ask, given, argument, sentence] of [
    [
      "askText",
      '"Bo"',
      "3",
      "'f' takes 'p' as text (string), so it cannot take a whole number (integer). To show it as text, write \"${3}\".",
    ],
    [
      "askInteger",
      "3",
      "2.5",
      "'f' takes 'p' as a whole number (integer), so it cannot take a number. Round it with floor(...), round(...), or ceil(...), or declare the parameter as 'p: number = 3'.",
    ],
    [
      "askNumber",
      "1.5",
      '"x"',
      "'f' takes 'p' as a number, so it cannot take text (string). To allow both, declare the parameter as 'p: number | string = 1.5'.",
    ],
    [
      "askBoolean",
      "false",
      "1",
      "'f' takes 'p' as true or false (boolean), so it cannot take a whole number (integer). To allow both, declare the parameter as 'p: boolean | integer = false'.",
    ],
  ] as const) {
    const of = (body: string) => [
      {
        path: "main.tease",
        source: `function never {\n  f(${argument})\n}\nfunction f(p = ${given}) {\n  ${body}\n}\nf()\nexit\n`,
      },
    ];
    const files = of(`let r = ${ask}("q", prefill: p)`);
    const control = of("let r = p");
    const written: Written[] = [["error", "TSV041", `f(«${argument}»)`, sentence]];
    for (const mode of HELD_MODES) {
      const sides = (each: typeof files) => ({
        today: answerOf(() => compileProject(each, OPTIONS), each),
        candidate: mode.run(() => routedAnswer(each, OPTIONS)),
      });
      const actual = sides(files);
      const controlled = sides(control);
      const where = `${ask} [${mode.name}]`;
      assert.deepEqual(
        differences({ today: stated(files, written), candidate: stated(files, []) }, actual),
        [],
        where,
      );
      assert.deepEqual(
        differences(
          { today: stated(control, written), candidate: stated(control, []) },
          controlled,
        ),
        [],
        where,
      );
      // (the ask's answer is its control's; any change of it parts them, so the row fails where the two answer otherwise)
      assert.deepEqual(differences(controlled, actual), [], where);
      for (const other of changes(actual.candidate))
        assert.notDeepEqual(differences(controlled, { ...actual, candidate: other }), [], where);
    }
  }
});

test("a literal prefill the request takes is shown or preselects its button; on `askChoice`, `null` or a value no button has preselects none (V30 §19, §20)", () => {
  // (as the ask opens: the prefill shown / the button preselected)
  for (const [ask, opened] of [
    ['askText("q", prefill: "p")', "p/-"],
    ['askNumber("q", prefill: 2)', "2/-"],
    ['askInteger("q", prefill: (2))', "2/-"],
    ['askBoolean("q", prefill: false)', "-/1"],
    ["askChoice 1, 2, prefill: null", "-/-"],
    ['askChoice "a", "b", prefill: "c"', "-/-"],
  ] as const) {
    const source = `let r = ${ask}\nexit\n`;
    for (const mode of HELD_MODES) {
      const found = route(source, mode);
      assert.ok("plan" in found && found.plan !== null, `${source} [${mode.name}]`);
      const action = firstStop(found.plan, { globals: { hostValue: null } }).session.view()
        .foregroundAction;
      assert.ok(action?.kind === "interaction", `${source} [${mode.name}]`);
      const { ui } = action;
      const shown = `${("prefill" in ui ? ui.prefill : null) ?? "-"}/${("preselected" in ui ? ui.preselected : null) ?? "-"}`;
      assert.equal(shown, opened, `${source} [${mode.name}]`);
    }
  }
});

function runAsk(
  source: string,
  warnings: readonly string[] = [],
  end: (hostValue: SerializableRuntimeValue) => string = () => "halted",
): void {
  // (a source without a host value is played once)
  const domain = source.includes("hostValue") ? DOMAIN : [null];
  assert.deepEqual(
    asToday(source, domain, false, { warns: null, ends: domain.map(end) }).diagnostics.map(
      ({ severity, code }) => `${severity} ${code}`,
    ),
    warnings,
    source,
  );
}

test("literal and computed prefills run with their stated warnings", () => {
  // on the list: a literal the request takes, in parentheses or not, called or compact, by `prefill:` on a basic ask
  // and on a choice, and by `askBoolean`'s named argument
  for (const source of [
    'let r = askText("q", prefill: ("p"))\nexit\n',
    'let r = askText "q", prefill: "p"\nexit\n',
    'let r = askNumber "q", hint: "h", prefill: 2.5\nexit\n',
    'let r = askBoolean "q", prefill: true\nexit\n',
    'let r = askBoolean("q", yesText: "y", prefill: false)\nexit\n',
    "let r = askChoice 1, 2, prefill: (null)\nexit\n",
  ])
    runAsk(source);
  // off the list, a computed prefill its position's rule judges (#3102): a negative number (an operator, not a literal)
  // and text with an interpolation
  runAsk('let r = askNumber("q", prefill: -2)\nexit\n');
  runAsk('let r = askText("q", prefill: "${hostValue}")\nexit\n', ["warning TSV042"]);
});

// V30 §20 (owner, 2026-11-29, #4794): a literal `null` or blank prefill warns, and the field opens empty
for (const [name, source] of [
  ["askText warns on a null prefill", 'let r = askText("q", prefill: null)\nexit\n'],
  ["askDate warns on a null prefill", 'let r = askDate "q", prefill: null\nexit\n'],
  ["askText warns on a blank prefill", 'let r = askText("q", prefill: "  ")\nexit\n'],
  ["askBoolean warns on a null prefill", 'let r = askBoolean("q", prefill: null)\nexit\n'],
] as const)
  test(name, () => {
    assert.deepEqual(
      today(source).diagnostics.map(({ severity, code }) => `${severity} ${code}`),
      ["warning TSV039"],
    );
    for (const mode of HELD_MODES) {
      const found = route(source, mode);
      assert.ok("plan" in found && found.plan !== null, mode.name);
      const action = firstStop(found.plan, {}).session.view().foregroundAction;
      assert.ok(action?.kind === "interaction", mode.name);
      const { ui } = action;
      const shown = [
        ("prefill" in ui ? ui.prefill : null) ?? null,
        ("preselected" in ui ? ui.preselected : null) ?? null,
      ];
      assert.deepEqual(shown, [null, null], mode.name);
    }
  });

test("the prefill list, decided on syntax alone: each token on its side", () => {
  for (const source of [
    'let r = askNumber("q", prefill: "2")\nexit\n',
    'let r = askInteger("q", prefill: 2.5)\nexit\n',
    'let r = askBoolean "q", prefill: 1\nexit\n',
  ])
    refusedAsToday(source, "TSV039", `this ask: ${askOf(source)}`);
});

test("a choice whose buttons are one type by V30's rules runs as today's", () => {
  // (a whole number with a number, and `null` beside a type, are one type)
  for (const ask of ["askChoice 1, 2.5", "askChoice 1, null", "askChoice [1, 2.5]"])
    asToday(`let r = ${ask}\nsay "after"\nexit\n`);
});

test("a choice of two types is taken where its answer goes straight to a let, a store, a return, an argument, a switch, an equality or inequality comparison or ${…}, and refused elsewhere (V30 §19, #6685)", () => {
  const choice = 'askChoice "None", 5';
  // (each place keeps the answer whole, V30 §19's own example first, and the first button's text runs to the end)
  for (const body of [
    'let rounds: integer | string = askChoice "None", [5, 10]\nsay "${rounds}"',
    `let r: integer | string = 0\nr = ${choice}\nsay "\${r}"`,
    `function pick: integer | string {\n  return ${choice}\n}\nsay "\${pick()}"`,
    `function take(x: integer | string) {\n  say "\${x}"\n}\ntake(${choice})`,
    `switch ${choice} {\n  case "None" { say "n" }\n  case 5 { say "f" }\n}`,
    `let same = 5 == ${choice}\nsay "\${same}"`,
    `say "\${${choice}}"`,
  ])
    answersWithRuns(`${body}\nexit\n`, { plan: true, diagnostics: [] }, [[null, "halted -"]]);
  // (an inferred place is V30's error; a place that holds part of the union keeps its warning and its check)
  const inferred = `let r = ${choice}\nexit\n`;
  answers(inferred, { plan: false, diagnostics: sitedIn(inferred, `error TSV044 «${choice}»`) });
  const part = `let r: integer | boolean = ${choice}\nsay "\${r}"\nexit\n`;
  answersWithRuns(part, { plan: true, diagnostics: sitedIn(part, `warning TSV041 «${choice}»`) }, [
    [null, "failed TSR058"],
  ]);
  // (any other parent: a list's cell, which no place checks (#6692), a built-in's argument, parentheses, `+=`)
  for (const body of [
    `say [1, ${choice}]`,
    `say toString(${choice})`,
    `let same = 5 == (${choice})`,
    `let r: integer | string = 0\nr += ${choice}`,
  ]) {
    const source = `${body}\nexit\n`;
    assert.deepEqual(
      routed(source).answer,
      { refused: `this ask@${source.indexOf(choice)}` },
      source,
    );
  }
});

test("null prefill errors and a shorthand askForm that plans", () => {
  const host = ["warning TSV041", "error TSV039"];
  for (const [source, expected] of [
    ['let r = askText("q", prefill: [null][0])\nexit\n', ["error TSV039"]],
    ['let r = askText("q", prefill: null otherwise null)\nexit\n', ["error TSV039"]],
    [
      'let m: string? = hostValue\nif m == null {\n  let r = askText("q", prefill: m)\n}\nexit\n',
      host,
    ],
    [
      'let m: string? = hostValue\nif m != null {\n  exit\n}\nlet r = askNumber("q", prefill: [m].get(0, default: null))\nexit\n',
      host,
    ],
    [
      'let m: string? = hostValue\nif m != null {\n  exit\n}\nlet p = m otherwise m\nlet r = askInteger("q", prefill: p)\nexit\n',
      host,
    ],
    [
      'let m: string? = hostValue\nif m != null {\n  exit\n}\nfor x in [m otherwise m] {\n  let r = askBoolean("q", prefill: x)\n}\nexit\n',
      host,
    ],
    [
      'let m: integer? = hostValue\nlet p = null\nif m == null {\n  p = m\n}\nlet r = askInteger("q", prefill: p)\nexit\n',
      host,
    ],
  ] as const) {
    assert.deepEqual(
      errorsAsToday(source).map(({ severity, code }) => `${severity} ${code}`),
      expected,
      source,
    );
  }
  // The field uses the shorthand for a descriptor written in place (#3770).
  const files = [
    { path: "main.tease", source: 'let r = askForm "q", fields: {name: "text"}\nexit\n' },
  ];
  const expected = stated(files, []);
  assert.deepEqual(
    answerOf(() => compileProject(files, OPTIONS), files),
    expected,
  );
  for (const mode of HELD_MODES)
    assert.deepEqual(
      mode.run(() => routedAnswer(files, OPTIONS)),
      expected,
      mode.name,
    );
});

test("the prefills, choices and asks today's checker refuses: the route's error where it is today's, else its refusal", () => {
  // An askPassword request takes no prefill.
  refusedAsToday(
    'let r = askPassword("q", prefill: hostValue)\nexit\n',
    "TSV043",
    'this ask: askPassword("q", prefill: hostValue)',
  );
  // The request cannot hold an unsafe integer.
  for (const [ask, prefill] of [
    ["askText", "2"],
    ["askInteger", "2.0"],
    ["askInteger", "9007199254740993"],
    ["askDate", '"2027-04-17"'],
  ])
    refusedAsToday(
      `let r = ${ask}("q", prefill: ${prefill})\nexit\n`,
      "TSV039",
      `this ask: ${ask}("q", prefill: ${prefill})`,
    );
  // a written type only `null` fills, wherever the value goes from it: the slice takes no such type
  for (const [written, at, prefill] of [
    ["null", "null", "m"],
    ["null", "null", "[m][0]"],
    ["null", "null", "m otherwise m"],
    ["null", "null", "[[m]][0][0]"],
    ["null", "null", "[m].get(0, default: null)"],
    ["null?", "null?", "m otherwise m"],
    ["null[]", "null", "[m[0]][0]"],
  ] as const)
    refusedAsToday(
      `let m: ${written} = hostValue\nlet r = askText("q", prefill: ${prefill})\nexit\n`,
      "TSV039",
      `this written type: ${at}`,
    );
  refusedAsToday(
    'let m: null = hostValue\nlet p = m otherwise m\nlet r = askInteger("q", prefill: p)\nexit\n',
    "TSV039",
    "this written type: null",
  );
  refusedAsToday(
    'let m: null = hostValue\nfor x in [m otherwise m] {\n  let r = askBoolean("q", prefill: x)\n}\nexit\n',
    "TSV039",
    "this written type: null",
  );
  // text at an ask of another kind, blank or not (blank text is none to the runtime, V30 §20: some text runs, so refused)
  for (const ask of ["askNumber", "askInteger", "askDate", "askTime", "askDateTime", "askBoolean"])
    for (const [prelude, prefill] of [
      ['let b = ""\n', "b"],
      ['let b = "  "\n', "b"],
      ["let m: string = hostValue\n", "m"],
      ["let m: string? = hostValue\n", "m"],
      ['let o = {p: ""}\n', "o.p"],
      ["let m: string = hostValue\n", "[m][0]"],
      ["let m: string = hostValue\n", "m otherwise m"],
      ["let m: string = hostValue\n", "{p: m}.p"],
    ]) {
      const source = `${prelude}let r = ${ask}("q", prefill: ${prefill})\nexit\n`;
      refusedAsToday(source, "TSV039", prefillRefusal(source));
    }
});

const max = MAX_INTERACTION_OPTION_ENTRIES;
const list = (length: number) => `[${Array.from({ length }, (_, at) => at + 1).join(", ")}]`;
const counted = [
  ["", "0", []],
  ["let n = 1\n", "n", []],
  ["let m: integer = hostValue\n", "m", ["warning TSV041"]],
  ["let m: integer? = hostValue\n", "m", ["warning TSV041"]],
  ["let m: integer = hostValue\nlet w = m\n", "w", ["warning TSV041"]],
] as const;

test("choice button counts up to the limit run as today's for seven option origins", () => {
  // (each option alone and at the limit, in every mode: a miscount may be one mode's only)
  runAsk(`let r = askChoice ${list(max)}\nexit\n`);
  for (const [prelude, option, warnings] of counted) {
    // (outside data that is no whole number stops at the typed `let`, V30 §12)
    const end = (value: SerializableRuntimeValue): string =>
      !prelude.includes("hostValue") ||
      Number.isInteger(value) ||
      (value === null && prelude.includes("integer?"))
        ? "halted"
        : "TSR058";
    for (const length of [0, max - 1])
      runAsk(`${prelude}let r = askChoice ${list(length)}, ${option}\nexit\n`, warnings, end);
  }
  // (an option whose buttons the source does not show counts none: unknown, `null`, or a computed list; as the choice
  // opens, `null` and each value of `DOMAIN` is a button, one more than the limit, and the empty list none)
  for (const [option, gives, warnings] of [
    ["null", true, []],
    ["hostValue", true, ["warning TSV078"]],
    ["[1].take(0)", false, []],
  ] as const)
    for (const [length, opens] of [
      [0, gives],
      [max, !gives],
    ] as const)
      runAsk(`let r = askChoice ${list(length)}, ${option}\nexit\n`, warnings, () =>
        opens ? "halted" : "TSR052",
      );
  // (a set holds each value once, V30 §16, so more members than the limit, all one value, give one button)
  runAsk(`let r = askChoice set[${Array.from({ length: max + 1 }, () => 1).join(", ")}]\nexit\n`);
});

test("a choice's buttons, for an option of seven origins: none, or more than a choice shows, is TSV029 at the ask in every mode (V30 §19)", () => {
  for (const [prelude, buttons, message] of [
    ["", "[]", EMPTY_CHOICE_MESSAGE],
    ["", "[], []", EMPTY_CHOICE_MESSAGE],
    ["", list(max + 1), TOO_MANY_CHOICES_MESSAGE],
    ...counted.map(
      ([prelude, option]) =>
        [prelude, `${list(max)}, ${option}`, TOO_MANY_CHOICES_MESSAGE] as const,
    ),
    // (a set with members gives a button, also where none of them is known)
    ["", `${list(max)}, set[hostValue]`, TOO_MANY_CHOICES_MESSAGE],
  ] as const) {
    const ask = `askChoice ${buttons}`;
    const source = `${prelude}let r = ${ask}\nexit\n`;
    const start = source.indexOf(ask);
    assert.deepEqual(
      errorsAsToday(source)
        .filter(({ severity }) => severity === "error")
        .map(({ code, span, message }) => [code, span.start.offset, span.end.offset, message]),
      [["TSV029", start, start + ask.length, message]],
      source.slice(0, 60),
    );
  }
});

test("a labelled option's list elements and choice objects, and a computed choice object's text: today's compile error, the route's refusal at the operand", () => {
  // (a labelled button returns its label, so an element shows; a choice object's text shows, a computed one's too)
  for (const [source, code, operand] of [
    ['let r = askChoice a: [{text: "t", value: 1}]', "TSV029", '{text: "t", value: 1}'],
    ['let r = askChoice a: [{text: "t", n: 1}]', "TSV029", '{text: "t", n: 1}'],
    ['let r = askChoice a: [{background: "red"}]', "TSV029", '{background: "red"}'],
    ["let r = askChoice a: [[1]]", "TSV029", "[1]"],
    ['let r = askChoice a: [{text: "t", background: "nope"}]', "TSV029", '"nope"'],
    ["let r = askChoice a: [{text: [1]}]", "TSV040", "[1]"],
    ["let m: dict = hostValue\nlet r = askChoice a: [m]", "TSV029", "m"],
    ["let o = {text: [1]}\nlet r = askChoice a: o", "TSV040", "o"],
    ["let o = {text: [1], value: 1}\nlet r = askChoice o", "TSV040", "o"],
    ["let o = [{text: [1], value: 1}]\nlet r = askChoice o", "TSV040", "o"],
    ["let o = {text: [1], value: 1}\nlet r = askChoice [o]", "TSV040", "o"],
  ] as const)
    refusedAsToday(
      `${source}\nexit\n`,
      code,
      `an operand its instruction does not take: ${operand}`,
    );
});

test("choice objects with displayable or unknown text run as today's", () => {
  // a text that may show, or that the script cannot know, is the runtime's to check, as today
  for (const source of [
    'let r = askChoice a: [{text: "t"}]',
    "let o = {text: hostValue}\nlet r = askChoice a: o",
    'let o = {text: "t", value: 1}\nlet r = askChoice o',
  ])
    asToday(`${source}\nexit\n`);
});

test("a button that never fits is an error at it; one that may not fit warns, plays where it fits and stops as the ask opens where it does not (V30 §13, §19)", () => {
  const error = (source: string, ...sites: readonly string[]) =>
    answers(source, {
      plan: false,
      diagnostics: sitedIn(source, ...sites.map((site) => `error TSV029 ${site}`)),
    });
  error('let c = askChoice {text: "A", value: /x/}, "C"\nexit\n', "/x/");
  error('let names = ["a"]\nlet c = askChoice [names]\nexit\n', "[«names»]");
  error('let b = {text: "A", value: /x/}\nlet c = askChoice b, "C"\nexit\n', "askChoice «b»");
  // (an error inside a button is none of the button: this one has no `text` too, and the choice stops)
  const inside =
    'let c = askChoice {value: false and (1 + true)}, {text: "C", value: true}\nexit\n';
  assert.ok("refused" in routed(inside).answer, inside);

  // `hostValue` 1 brings the misfit, 2 does not
  const swapped = (start: string, wrong: string, option = "b") =>
    `let b${start}\nif hostValue == 1 {\n  b = ${wrong}\n}\nlet c = askChoice ${option}, "C"\nexit\n`;
  for (const [source, site] of [
    [swapped(' = {text: "A"}', '{text: "A", value: /x/}'), "askChoice «b»"],
    [swapped(": object? = null", "{text: /x/}"), "askChoice «b»"],
    [swapped(": object? = null", "{text: /x/}", "[b]"), "askChoice [«b»]"],
    // (an empty list gives no buttons, whatever type its elements have)
    [
      'let all = [{text: "A", value: /x/}]\nlet n = 0\nif hostValue == 1 {\n  n = 1\n}\nlet c = askChoice all.take(n), "C"\nexit\n',
      "askChoice «all.take(n)»",
    ],
    [
      'let all: regex[] = []\nif hostValue == 1 {\n  all = [/x/]\n}\nlet none = []\nlet c = askChoice all + none, "C"\nexit\n',
      "askChoice «all + none»",
    ],
  ] as const)
    answersWithRuns(
      source,
      { plan: true, diagnostics: sitedIn(source, `warning TSV029 ${site}`) },
      [
        [1, "failed TSR052"],
        [2, "halted -"],
      ],
    );
  const outside = 'say askChoice {text: "A", value: hostValue}, "C"\nexit\n';
  answersWithRuns(
    outside,
    { plan: true, diagnostics: sitedIn(outside, "warning TSV029 hostValue") },
    [
      ["a", "halted -"],
      [LIST, "failed TSR052"],
    ],
  );
  // (a property another object may lack is no fault of the button that reads it: its own read tells it)
  const lent =
    'function button(place) {\n  return {text: "Go", value: place.id}\n}\nlet room = {}\nif hostValue == 1 {\n  room = {id: "open"}\n}\nlet c = askChoice button(room), "C"\nexit\n';
  assert.ok(!JSON.stringify(routed(lent).answer).includes("TSV029"), lent);
});

test("a button without a value returns its text, also beside a store into another object's value (V30 §19)", () => {
  const far = "let level = { value: 1 }\nlevel.value += 1\n";
  answers(
    `${far}let options = [{ text: "A" }, { text: "B" }]\nsay askChoice options\nexit\n`,
    { plan: true, diagnostics: [] },
    (plan) => {
      const action = firstStop(plan).session.view().foregroundAction;
      assert.ok(action?.kind === "interaction" && action.ui.kind === "choice");
      assert.deepEqual(
        action.ui.options.map(({ text, value }) => [text, value]),
        [
          ["A", "A"],
          ["B", "B"],
        ],
      );
    },
  );
  // (never let through without a word: a button that may have neither part, and one whose value may be missing or from
  // outside)
  for (const wrong of [
    'let one = { text: "A" }\nif askBoolean "?" {\n  one = { background: "red" }\n}',
    'let one = { text: "A" }\nif askBoolean "?" {\n  one = { text: "A", value: hostValue }\n}',
  ]) {
    const { answer } = routed(`${far}${wrong}\nsay askChoice one, "C"\nexit\n`);
    assert.notDeepEqual(answer, { plan: true, diagnostics: [] }, wrong);
  }
});

test("an ask refuses a request's value after saying its question, as today's runtime does", () => {
  // a hint the runtime checks as the field opens: today's plan and the route's both say the question, then fail at the
  // ask, opening no field
  const source = 'let r = askInteger("q", hint: hostValue)\nexit\n';
  const current = today(source);
  assert.ok(current.plan !== null);
  const ask = source.indexOf("askInteger");
  const end = source.indexOf("\n");
  for (const mode of HELD_MODES) {
    const own = route(source, mode);
    assert.ok("plan" in own && own.plan !== null, mode.name);
    for (const plan of [own.plan, current.plan])
      assert.equal(answered(plan, LIST), `failed TSR021@${ask}:${end} after 0 [q]`, mode.name);
  }
});

test("the derived oracle ends an ask's run as the route's plan does: its question said, then its request's failure", () => {
  // (a request that fails after its question is said keeps it said; a failing question says nothing; a wait)
  const cases: readonly (readonly [string, SerializableRuntimeValue])[] = [
    ['let r = askInteger("q", hint: hostValue)\nexit\n', LIST],
    ['let r = askText("q", hint: hostValue)\nexit\n', LIST],
    ['let r = askDate("q", hint: hostValue)\nexit\n', LIST],
    ['let r = askBoolean("q", yesText: hostValue)\nexit\n', LIST],
    ['let r = askBoolean("q", noText: hostValue)\nexit\n', LIST],
    ["let r = askText(hostValue)\nexit\n", LIST],
    ['let r = askInteger("q", hint: hostValue, prefill: 2)\nexit\n', "h"],
  ];
  for (const [source, hostValue] of cases) {
    const files = [{ path: "main.tease", source }];
    const request = coreRequest(files, OPTIONS.globals);
    assert.ok(request !== null, source);
    const record = compactAnalysis(request);
    const syntax = syntaxOf(source);
    const project = [
      { path: "main.tease", syntax, ...derive(syntax, recordOfFile(record, "main.tease")) },
    ];
    const own = route(source, HELD_MODES[0]!);
    assert.ok("plan" in own && own.plan !== null, source);
    assert.deepEqual(
      evaluateProject(project, { hostValue }).run,
      runGlobals(own.plan, { hostValue }),
      `${source} with ${JSON.stringify(hostValue)}`,
    );
  }
});

test("an ask's presentation options are no written property names: the program's field order is its records'", () => {
  const source = 'let a = askText prose(align: "center") "q"\nlet r = {zeta: 1, align: 2}\nexit\n';
  const request = coreRequest([{ path: "main.tease", source }]);
  assert.ok(request !== null);
  const index = new SliceIndex(request.files.map((file) => file.program));
  assert.deepEqual(index.inWrittenOrder(["align", "zeta"]), ["zeta", "align"]);
});
