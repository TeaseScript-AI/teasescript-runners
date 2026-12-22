// `askBooleans` on the candidate route (V30 §20): each operand form it takes planned and run as today's compiler does,
// its answer, the operands it refuses, and outside data stored where its answer decided the type.

import assert from "node:assert/strict";
import baseTest from "node:test";
import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import {
  DOMAIN,
  today,
  asToday,
  refusedAsToday,
  refusedWhereTodayPlans,
  errorsAsToday,
  NOT_TAKEN,
  erredAsToday,
} from "../../helpers/type-core/type-core-candidate-asks-setup.js";
import { answers, answersWithRuns as runs, sitedIn } from "../../helpers/type-core/one-answer.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

const listOf = (...items: SerializableRuntimeValue[]): SerializableRuntimeValue => ({
  kind: "list",
  items,
});
/** Host values for an `askBooleans`' operands: `DOMAIN`, lists of a text, a number, a list, and two booleans. */
const TOGGLE_DOMAIN: readonly SerializableRuntimeValue[] = [
  ...DOMAIN,
  listOf("A"),
  listOf(1),
  listOf(listOf("A")),
  listOf(true, false),
];
const TEXTS = 'texts: ["A", "B"]';
const PREFILL = "prefill: [true, false]";
const toggles = (operands: string) => `askBooleans(${operands})`;
/** `asToday` over what a body can tell apart: the host values where it reads one, a cancel where it has `cancel:`. */
const togglesAsToday = (
  body: string,
  domain: readonly SerializableRuntimeValue[] = body.includes("hostValue") ? TOGGLE_DOMAIN : [null],
  cancel = body.includes("cancel:"),
) => asToday(`${body}\nsay "after"\nexit\n`, domain, cancel);

test("askBooleans plans as today's, with today's checks and runs, for each operand form it takes (V30 §20)", () => {
  const scalars: readonly SerializableRuntimeValue[] = ["text", 2];
  const lists: readonly SerializableRuntimeValue[] = [listOf("A"), listOf(1), 2];
  for (const body of [
    // the message
    `let r = ${toggles(`"Q?", ${TEXTS}, ${PREFILL}`)}`,
    `let r = ${toggles(`message: "Q?", ${TEXTS}, ${PREFILL}`)}`,
    `let r = ${toggles(`${TEXTS}, ${PREFILL}`)}`,
    `let n = 3\nlet r = ${toggles(`"Q \${n}?", ${TEXTS}, ${PREFILL}`)}`,
    `let r = ${toggles(`hostValue, ${TEXTS}, ${PREFILL}`)}`,
    `let r = askBooleans bubble(background: "gold") "Q?", ${TEXTS}, ${PREFILL}`,
    // `texts:`, proven text: written, a let, typed (its check at the `let`, below), a computed list of known text, a host
    // value a test proves text
    `let ts = ["A", "B"]\nlet r = ${toggles(`"Q?", texts: ts, ${PREFILL}`)}`,
    `function f(ts: string[]) {\n  let r = ${toggles(`"Q?", texts: ts, prefill: [true]`)}\n}\nf(["A"])\nf(hostValue)`,
    `let ns: string[] = ["A"]\nlet r = ${toggles('"Q?", texts: ns + [], prefill: [true]')}`,
    `let h = hostValue\nif h is string {\n  let r = ${toggles(`"Q?", texts: [h], prefill: [true]`)}\n}`,
    // `prefill:`, whose run checks each element (TSR052)
    `let ps = [true, false]\nlet r = ${toggles(`"Q?", ${TEXTS}, prefill: ps`)}`,
    `let n = 3\nlet r = ${toggles(`"Q?", ${TEXTS}, prefill: [n > 1, n == 2]`)}`,
    `let r = ${toggles(`"Q?", ${TEXTS}, prefill: hostValue`)}`,
    `let r = ${toggles(`"Q?", ${TEXTS}, prefill: [hostValue, true]`)}`,
    `let first = ${toggles(`"Q?", ${TEXTS}, ${PREFILL}`)}\nlet r = ${toggles(`"Again?", ${TEXTS}, prefill: first`)}`,
    // a list read from a place whose elements the rule takes, whatever it holds now
    `let p: boolean[] = []\nlet r = ${toggles('"Q?", texts: ["A"], prefill: p')}`,
    `let p = []\nlet r = ${toggles('"Q?", texts: ["A"], prefill: p')}`,
    `let o = { v: [true] }\nlet q = o.v\nlet r = ${toggles('"Q?", texts: ["A"], prefill: q')}`,
    `let b: boolean? = null\nb = true\nlet r = ${toggles('"Q?", texts: ["A"], prefill: [b]')}`,
    // a text the value proves where its place has an open element (`list`)
    `let labels: list = ["A"]\nlet r = ${toggles('"Q?", texts: labels, prefill: [true]')}`,
    `let ts: string[]? = ["A"]\nlet r = ${toggles('"Q?", texts: ts, prefill: [true]')}`,
    // `cancel:`, text or a button object
    `let r = ${toggles(`"Q?", ${TEXTS}, ${PREFILL}, cancel: "No"`)}`,
    `let c: string = hostValue\nlet r = ${toggles(`"Q?", ${TEXTS}, ${PREFILL}, cancel: c`)}`,
    `let c = hostValue\nif c is string {\n  let r = ${toggles(`"Q?", ${TEXTS}, ${PREFILL}, cancel: c`)}\n}`,
    `let r = ${toggles(`"Q?", ${TEXTS}, ${PREFILL}, cancel: { text: "No", background: "firebrick" }`)}`,
    `let c = { text: "No" }\nlet r = ${toggles(`"Q?", ${TEXTS}, ${PREFILL}, cancel: c`)}`,
  ])
    togglesAsToday(body);
  togglesAsToday(
    `let ts: string[] = hostValue\nlet r = ${toggles(`"Q?", texts: ts, prefill: [true]`)}`,
    lists,
  );
  // its operands evaluated once, in written order, before the form opens
  togglesAsToday(
    'function t {\n  say "t"\n  return ["A"]\n}\nfunction p {\n  say "p"\n  return [true]\n}\n' +
      `let r = ${toggles('"Q?", prefill: p(), cancel: "No", texts: t()')}`,
    [null],
    false,
  );
  // each element of a list written in place proven by the place it is read from: a text, a value of another kind
  // stopped at its store, a list of either and one of no list
  for (const [body, domain] of [
    [
      `let caption: string = hostValue\nlet r = ${toggles(`"Q?", texts: [caption], prefill: [true]`)}`,
      scalars,
    ],
    [
      `let labels: string[] = hostValue\nlet r = ${toggles(`"Q?", texts: [labels[0]], prefill: [true]`)}`,
      lists,
    ],
    [
      `function f(labels: list) {\n  if labels[0] is string {\n    let r = ${toggles('"Q?", texts: [labels[0]], prefill: [true]')}\n  }\n}\nf(hostValue)`,
      lists,
    ],
    [
      `let b: boolean = hostValue\nlet r = ${toggles('"Q?", texts: ["A"], prefill: [b]')}`,
      [true, 2],
    ],
  ] as const)
    togglesAsToday(body, domain);
  // an element place of no written kind, filled from outside: a fitting list, an element the run refuses, no list
  togglesAsToday(`let p: list = hostValue\nlet r = ${toggles('"Q?", texts: ["A"], prefill: p')}`, [
    listOf(true),
    listOf(1),
    2,
  ]);
  // an open place's element as a toggle's text and the cancel label it opens with
  togglesAsToday(
    `let labels: list = ["A"]\nlet r = ${toggles('"Q?", texts: [labels[0]], prefill: [true], cancel: labels[0]')}`,
    [null],
    false,
  );
  // a text read from a place that may hold `null`, which its known value does not: the label it opens with
  togglesAsToday(
    `let c: string? = "No"\nlet r = ${toggles(`"Q?", ${TEXTS}, ${PREFILL}, cancel: c`)}`,
    [null],
    false,
  );
});

test("askBooleans stores and uses boolean lists with and without cancellation", () => {
  const plain = `let r = ${toggles(`"Q?", ${TEXTS}, ${PREFILL}`)}`;
  const cancellable = `let r = ${toggles(`"Q?", ${TEXTS}, ${PREFILL}, cancel: "No"`)}`;
  for (const body of [
    `let r: boolean[] = ${toggles(`"Q?", ${TEXTS}, ${PREFILL}`)}`,
    `${plain}\nlet x: boolean = r[0]`,
    `${plain}\nif r[1] {\n  say "on"\n}`,
    `${plain}\nfor b in r {\n  if b {\n    say "on"\n  }\n}`,
    `let r: boolean[]? = ${toggles(`"Q?", ${TEXTS}, ${PREFILL}, cancel: "No"`)}`,
    `${cancellable}\nif r != null {\n  say "\${r[0]}"\n}`,
    `let r = ${toggles(`"Q?", ${TEXTS}, ${PREFILL}, cancel: "No"`)} otherwise [false, false]\nsay "\${r[0]}"`,
  ])
    togglesAsToday(body);
  erredAsToday(`let r: integer[] = ${toggles(`"Q?", ${TEXTS}, ${PREFILL}`)}`, "TSV041");
  erredAsToday(`${plain}\nlet x: integer = r[0]`, "TSV041");
  erredAsToday(`${plain}\nlet x = r[0] + 1`, "TSV043");
  erredAsToday(`${plain}\nr = [1]`, "TSV041");
  erredAsToday(`${cancellable}\nsay "\${r[0]}"`, "TSV043");
  erredAsToday(`${cancellable}\nfor b in r {\n  say "x"\n}`, "TSV012");
  // A later null makes the inferred place optional (ADR 0021 rule 1.2, #3771).
  runs(`${plain}\nr = null\nsay "after"\nexit\n`, { plan: true, diagnostics: [] }, [
    [null, "halted -"],
  ]);
});

test("askBooleans' answer is a list of booleans, never empty, and with cancel: also null (V30 §20)", () => {
  // With cancel: the answer may be null, so its store into a list that holds no null is a compile error (V30 §13).
  const store = `let r: boolean[] = ${toggles(`"Q?", ${TEXTS}, ${PREFILL}, cancel: "No"`)}\nsay "after"\nexit\n`;
  answers(store, { plan: false, diagnostics: sitedIn(store, 'error TSV041 askBooleans("Q?"') });
});

test("askBooleans rejects known misfits (V30 §20)", () => {
  // every value a known misfit (ADR 0021 rule 1.10): written text, lists of lists, `null`, numbers, and `cancel:` a list
  for (const operands of [
    '"Q?", texts: "A", prefill: [true]',
    `"Q?", texts: [["A"], ["B"]], ${PREFILL}`,
    `"Q?", ${TEXTS}, prefill: null`,
    `"Q?", ${TEXTS}, prefill: [1, 0]`,
    `"Q?", ${TEXTS}, prefill: [true, null]`,
    `"Q?", ${TEXTS}, ${PREFILL}, cancel: ["No"]`,
  ])
    errorsAsToday(`let r = ${toggles(operands)}\nexit\n`);
  // (a list holding a read of a place written `integer` that outside data is stored into: every run fails, at the store
  // or at the ask)
  const source = `let n: integer = hostValue\nlet r = ${toggles('"Q?", texts: ["A"], prefill: [n]')}\nexit\n`;
  assert.deepEqual(
    today(source).diagnostics.map(({ severity, code }) => `${severity} ${code}`),
    ["warning TSV041", "error TSV043"],
    source,
  );
  errorsAsToday(source);
});

test("an askBooleans operand gives its one answer, V30's, and each run ends as it states (V30 §20)", () => {
  const TSR052 = "failed TSR052";
  const TSR058 = "failed TSR058";
  const HALTED = "halted -";
  const rows: readonly (readonly [
    body: string,
    plan: boolean,
    diagnostics: readonly string[],
    played: readonly (readonly [SerializableRuntimeValue, string])[],
  ])[] = [
    // a written list place whose elements may be null, its known value fitting
    [
      `let p: boolean?[] = [true]\nlet r = ${toggles('"Q?", texts: ["A"], prefill: p')}`,
      true,
      ["warning TSV078 prefill: «p»"],
      [[null, HALTED]],
    ],
    // a fallback of another kind than the elements, never used (V30 §18)
    [
      `let ns: integer[] = []\nlet r = ${toggles('"Q?", texts: ["A"], prefill: ns otherwise [true]')}`,
      false,
      [
        "warning TSV078 «ns otherwise [true]»",
        "warning TSV062 «otherwise [true]»",
        "error TSV041 [«true»]",
      ],
      [],
    ],
    // a known misfit: numbers or null as texts, a number as the cancel button
    [`let r = ${toggles(`"Q?", texts: [1, 2], ${PREFILL}`)}`, false, ["error TSV043 «[1, 2]»"], []],
    [
      `let r = ${toggles(`"Q?", texts: ["A", null], ${PREFILL}`)}`,
      false,
      ['error TSV043 «["A", null]»'],
      [],
    ],
    [
      `let r = ${toggles(`"Q?", ${TEXTS}, ${PREFILL}, cancel: 3`)}`,
      false,
      ["error TSV043 cancel: «3»"],
      [],
    ],
    // outside data, read directly (still without V30's warning, #6309), through a variable or a written open list
    [
      `let r = ${toggles(`"Q?", texts: hostValue, ${PREFILL}`)}`,
      true,
      [],
      [
        [listOf("A", "B"), HALTED],
        [1, TSR052],
        [null, TSR052],
      ],
    ],
    [
      `let r = ${toggles(`"Q?", texts: [hostValue, "B"], ${PREFILL}`)}`,
      true,
      [],
      [
        [true, TSR052],
        [1, TSR052],
        [null, TSR052],
        ["outside", HALTED],
      ],
    ],
    [
      `let ts = hostValue\nlet r = ${toggles('"Q?", texts: ts, prefill: [true]')}`,
      true,
      ["warning TSV078 texts: «ts»"],
      [
        [listOf("A"), HALTED],
        [true, TSR052],
        [null, TSR052],
        ["outside", TSR052],
      ],
    ],
    [
      `let h = hostValue\nlet r = ${toggles('"Q?", texts: [h], prefill: [true]')}`,
      true,
      ["warning TSV078 «[h]»"],
      [
        [true, TSR052],
        [null, TSR052],
        ["outside", HALTED],
      ],
    ],
    [
      `let ts: list = hostValue\nlet r = ${toggles('"Q?", texts: ts, prefill: [true]')}`,
      true,
      ["warning TSV041 «hostValue»"],
      [
        [listOf("A"), HALTED],
        [listOf("A", "B"), TSR058],
        [1, TSR058],
        [null, TSR058],
      ],
    ],
    [
      `let r = ${toggles(`"Q?", ${TEXTS}, ${PREFILL}, cancel: hostValue`)}`,
      true,
      ["warning TSV078 cancel: «hostValue»"],
      [
        ["No", HALTED],
        [1, TSR052],
        [null, TSR052],
      ],
    ],
  ];
  for (const [body, plan, diagnostics, played] of rows) {
    const source = `${body}\nexit\n`;
    runs(source, { plan, diagnostics: sitedIn(source, ...diagnostics) }, played);
  }
});

// A list of whole numbers where V30 §20 takes booleans is a compile error (ADR 0021 rule 1.7), here read through a
// function's result, where the route warns and the run checks it.
test("an askBooleans prefill of whole numbers read through a function's result is V30's error", () => {
  const prelude = "let ns: integer[] = hostValue\nfunction f {\n  return ns\n}\nlet m = f()";
  for (const read of ["m", "[m[0]]"]) {
    const source = `${prelude}\nlet r = ${toggles(`"Q?", texts: ["A"], prefill: ${read}`)}\nexit\n`;
    // (#6358: a second warning at the same store)
    const diagnostics = sitedIn(
      source,
      "warning TSV041 «hostValue»",
      "warning TSV041 «hostValue»",
      `error TSV043 prefill: «${read}»`,
    );
    answers(source, { plan: false, diagnostics });
  }
});

// A list place its first store decided takes no list of another element kind (ADR 0021 rule 1.7, #4012), where the
// route warns and the run checks it.
test("a list of whole numbers stored into a list place an earlier store decided is V30's error", () => {
  for (const [decided, operands] of [
    ["let m = [true]", 'texts: ["A"], prefill: m'],
    ['let m = ["Z"]', "texts: m, prefill: [true]"],
  ] as const) {
    const source = `let ns: integer[] = hostValue\n${decided}\nm = ns\nlet r = ${toggles(`"Q?", ${operands}`)}\nexit\n`;
    // (#6358: a second warning at the same store)
    const diagnostics = sitedIn(
      source,
      "warning TSV041 «hostValue»",
      "warning TSV041 «hostValue»",
      "error TSV041 m = «ns»",
    );
    answers(source, { plan: false, diagnostics });
  }
});

test("an askBooleans operand none of whose values it takes is today's error (V30 §20); any other it does not take is refused at the operand, where today errs and where nothing proves V30's text", () => {
  const refusal = (body: string, at: string, what = NOT_TAKEN) =>
    [`${body}\nexit\n`, `${what}: ${at}`] as const;
  const LENGTH = "this list, of a length askBooleans does not take";
  // where today's checker errs
  for (const [source, refused, code] of [
    [
      ...refusal(
        `let ps: boolean[]? = hostValue\nlet r = ${toggles(`"Q?", ${TEXTS}, prefill: ps`)}`,
        "ps",
      ),
      "TSV043",
    ],
    // a call no run returns from, which today's checker types `null`
    [
      ...refusal(
        `function f {\n  exit\n}\nlet r = ${toggles('"Q?", texts: f(), prefill: [true]')}`,
        "f()",
      ),
      "TSV043",
    ],
    [
      ...refusal(
        `let ts: string[]? = hostValue\nlet r = ${toggles('"Q?", texts: ts, prefill: [true]')}`,
        "ts",
      ),
      "TSV043",
    ],
    // a list read from a place of elements the rule does not take, empty or emptied, outside data stored into it, copied,
    // an element or a property, or a list written in place of such reads
    ...[
      ["let p = [1]\np = []", "p"],
      ["let p: integer[] = [1]\np = hostValue", "p"],
      ["let p: integer[] = []\nlet q = p", "q"],
      ["let ps: integer[][] = [[]]", "ps[0]"],
      ["let o = { v: [1] }\no.v = []", "o.v"],
      ["let xs: integer[] = []", "[xs[0]]"],
      // a computed list of a typed source of outside data
      ["let ns: integer[] = hostValue", "ns + []"],
    ].map(
      ([prelude, read]) =>
        [
          ...refusal(
            `${prelude}\nlet r = ${toggles(`"Q?", texts: ["A"], prefill: ${read}`)}`,
            read!,
          ),
          "TSV043",
        ] as const,
    ),
    [
      ...refusal(
        `let r = ${toggles(`"Q?", ${TEXTS}, prefill: [true, false, true]`)}`,
        "[true, false, true]",
        LENGTH,
      ),
      "TSV043",
    ],
  ] as const)
    refusedAsToday(source, code, refused);
  // where today plans: a text nothing proves text, outside data among them
  for (const [source, refused] of [
    refusal(`let ts: integer[] = []\nlet r = ${toggles('"Q?", texts: ts, prefill: [true]')}`, "ts"),
    refusal(
      `let labels: integer[] = []\nlet r = ${toggles('"Q?", texts: [labels[0]], prefill: [true]')}`,
      "[labels[0]]",
    ),
    refusal(
      `let ts: integer[] = hostValue\nlet r = ${toggles('"Q?", texts: ts, prefill: [true]')}`,
      "ts",
    ),
  ])
    refusedWhereTodayPlans(source, refused);
});

test("outside data stored into a place askBooleans' answer decided keeps today's check (#3844)", () => {
  const plain = `let r = ${toggles(`"Q?", ${TEXTS}, ${PREFILL}`)}`;
  for (const body of [
    `${plain}\nr = hostValue\nsay "\${r[0]}"`,
    `${plain}\nlet x = r[0]\nx = hostValue\nsay "\${x}"`,
    `${plain}\nr[0] = hostValue\nsay "\${r[0]}"`,
    `let r = ${toggles(`"Q?", ${TEXTS}, ${PREFILL}, cancel: "No"`)}\nlet c = r\nc = hostValue\nif c != null {\n  say "\${c[0]}"\n}`,
  ])
    togglesAsToday(body);
});
