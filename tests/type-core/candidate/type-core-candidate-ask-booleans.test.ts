// `askBooleans` on the candidate route (V30 §20): each operand form it takes planned and run as today's compiler does,
// its answer, the operands it refuses, and outside data stored where its answer decided the type.

import baseTest from "node:test";
import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import {
  DOMAIN,
  asToday,
  type Stated,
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
  stated: Stated = {},
) => asToday(`${body}\nsay "after"\nexit\n`, domain, cancel, stated);
/** Each host value's end: halted for `fits`, `code` for any other. */
const but = (code: string, ...fits: readonly SerializableRuntimeValue[]): string[] => {
  const known = fits.map((value) => JSON.stringify(value));
  return TOGGLE_DOMAIN.map((value) => (known.includes(JSON.stringify(value)) ? "halted" : code));
};
/** A host value of a wrong length stops the ask (TSR058), one of another kind the operand's check (TSR052). */
const LISTED = TOGGLE_DOMAIN.map((value) =>
  JSON.stringify(value) === JSON.stringify(listOf(true, false))
    ? "halted"
    : value !== null && typeof value === "object"
      ? "TSR058"
      : "TSR052",
);
const OUTSIDE = "TSV041 «hostValue»";
/** V30 §13's warning at an operand that may hold a host value (#5754). */
const operand = (text: string): string => `TSV078 «${text}»`;

test("askBooleans plans as today's, with today's checks and runs, for each operand form it takes (V30 §20)", () => {
  const scalars: readonly SerializableRuntimeValue[] = ["text", 2];
  const lists: readonly SerializableRuntimeValue[] = [listOf("A"), listOf(1), 2];
  const rows: readonly (string | readonly [string, Stated])[] = [
    // the message
    `let r = ${toggles(`"Q?", ${TEXTS}, ${PREFILL}`)}`,
    `let r = ${toggles(`message: "Q?", ${TEXTS}, ${PREFILL}`)}`,
    `let r = ${toggles(`${TEXTS}, ${PREFILL}`)}`,
    `let n = 3\nlet r = ${toggles(`"Q \${n}?", ${TEXTS}, ${PREFILL}`)}`,
    `let r = askBooleans bubble(background: "gold") "Q?", ${TEXTS}, ${PREFILL}`,
    // `texts:`, proven text: written, a let, typed (its check at the `let`, below), a computed list of known text, a host
    // value a test proves text
    `let ts = ["A", "B"]\nlet r = ${toggles(`"Q?", texts: ts, ${PREFILL}`)}`,
    // (#6358: a second warning at the same store)
    [
      `function f(ts: string[]) {\n  let r = ${toggles(`"Q?", texts: ts, prefill: [true]`)}\n}\nf(["A"])\nf(hostValue)`,
      { warns: [OUTSIDE, OUTSIDE], ends: but("TSR058", listOf("A")) },
    ],
    `let ns: string[] = ["A"]\nlet r = ${toggles('"Q?", texts: ns + [], prefill: [true]')}`,
    `let h = hostValue\nif h is string {\n  let r = ${toggles(`"Q?", texts: [h], prefill: [true]`)}\n}`,
    // `prefill:`, whose run checks each element (TSR052)
    `let ps = [true, false]\nlet r = ${toggles(`"Q?", ${TEXTS}, prefill: ps`)}`,
    `let n = 3\nlet r = ${toggles(`"Q?", ${TEXTS}, prefill: [n > 1, n == 2]`)}`,
    [
      `let r = ${toggles(`"Q?", ${TEXTS}, prefill: hostValue`)}`,
      { warns: [operand("hostValue")], ends: LISTED },
    ],
    [
      `let r = ${toggles(`"Q?", ${TEXTS}, prefill: [hostValue, true]`)}`,
      { warns: [operand("[hostValue, true]")], ends: but("TSR052", true) },
    ],
    `let first = ${toggles(`"Q?", ${TEXTS}, ${PREFILL}`)}\nlet r = ${toggles(`"Again?", ${TEXTS}, prefill: first`)}`,
    // a list read from a place whose elements the rule takes, whatever it holds now
    // (here none, for one text: the ask's lists need one length)
    [
      `let p: boolean[] = []\nlet r = ${toggles('"Q?", texts: ["A"], prefill: p')}`,
      { ends: ["TSR058"] },
    ],
    [`let p = []\nlet r = ${toggles('"Q?", texts: ["A"], prefill: p')}`, { ends: ["TSR058"] }],
    `let o = { v: [true] }\nlet q = o.v\nlet r = ${toggles('"Q?", texts: ["A"], prefill: q')}`,
    `let b: boolean? = null\nb = true\nlet r = ${toggles('"Q?", texts: ["A"], prefill: [b]')}`,
    // a text the value proves where its place has an open element (`list`)
    `let labels: list = ["A"]\nlet r = ${toggles('"Q?", texts: labels, prefill: [true]')}`,
    `let ts: string[]? = ["A"]\nlet r = ${toggles('"Q?", texts: ts, prefill: [true]')}`,
    // `cancel:`, text or a button object
    `let r = ${toggles(`"Q?", ${TEXTS}, ${PREFILL}, cancel: "No"`)}`,
    [
      `let c: string = hostValue\nlet r = ${toggles(`"Q?", ${TEXTS}, ${PREFILL}, cancel: c`)}`,
      {
        warns: [OUTSIDE],
        ends: [...but("TSR058", "text", "", "  "), ...but("TSR058", "text", "", "  ")],
      },
    ],
    `let c = hostValue\nif c is string {\n  let r = ${toggles(`"Q?", ${TEXTS}, ${PREFILL}, cancel: c`)}\n}`,
    `let r = ${toggles(`"Q?", ${TEXTS}, ${PREFILL}, cancel: { text: "No", background: "firebrick" }`)}`,
    `let c = { text: "No" }\nlet r = ${toggles(`"Q?", ${TEXTS}, ${PREFILL}, cancel: c`)}`,
  ];
  for (const row of rows) {
    const [body, stated] = typeof row === "string" ? [row, {}] : row;
    togglesAsToday(body, undefined, undefined, stated);
  }
  // (its message is text, V30 §20; a number is still shown, #6308)
  togglesAsToday(
    `let r = ${toggles(`hostValue, ${TEXTS}, ${PREFILL}`)}`,
    ["text", listOf("A")],
    false,
    { warns: [operand("hostValue")], ends: ["halted", "TSR021"] },
  );
  // (#6358: a second warning at the same store)
  togglesAsToday(
    `let ts: string[] = hostValue\nlet r = ${toggles(`"Q?", texts: ts, prefill: [true]`)}`,
    lists,
    false,
    { warns: [OUTSIDE, OUTSIDE], ends: ["halted", "TSR058", "TSR058"] },
  );
  // its operands evaluated once, in written order, before the form opens
  togglesAsToday(
    'function t {\n  say "t"\n  return ["A"]\n}\nfunction p {\n  say "p"\n  return [true]\n}\n' +
      `let r = ${toggles('"Q?", prefill: p(), cancel: "No", texts: t()')}`,
    [null],
    false,
    { says: ["p | t | Q? | after"] },
  );
  // each element of a list written in place proven by the place it is read from: a text, a value of another kind
  // stopped at its store, a list of either and one of no list
  for (const [body, domain, warns, ends] of [
    [
      `let caption: string = hostValue\nlet r = ${toggles(`"Q?", texts: [caption], prefill: [true]`)}`,
      scalars,
      [OUTSIDE],
      ["halted", "TSR058"],
    ],
    // (#6358: a second warning at the same store)
    [
      `let labels: string[] = hostValue\nlet r = ${toggles(`"Q?", texts: [labels[0]], prefill: [true]`)}`,
      lists,
      [OUTSIDE, OUTSIDE],
      ["halted", "TSR058", "TSR058"],
    ],
    [
      `function f(labels: list) {\n  if labels[0] is string {\n    let r = ${toggles('"Q?", texts: [labels[0]], prefill: [true]')}\n  }\n}\nf(hostValue)`,
      lists,
      [OUTSIDE],
      ["halted", "halted", "TSR058"],
    ],
    [
      `let b: boolean = hostValue\nlet r = ${toggles('"Q?", texts: ["A"], prefill: [b]')}`,
      [true, 2],
      [OUTSIDE],
      ["halted", "TSR058"],
    ],
  ] as const)
    togglesAsToday(body, domain, false, { warns, ends });
  // an element place of no written kind, filled from outside: a fitting list, an element the run refuses, no list
  togglesAsToday(
    `let p: list = hostValue\nlet r = ${toggles('"Q?", texts: ["A"], prefill: p')}`,
    [listOf(true), listOf(1), 2],
    false,
    { warns: [OUTSIDE, operand("p")], ends: ["halted", "TSR052", "TSR058"] },
  );
  // an open place's element as a toggle's text and the cancel label it opens with (known text, which V30 warns nothing
  // about: #6319, here and in the next row)
  togglesAsToday(
    `let labels: list = ["A"]\nlet r = ${toggles('"Q?", texts: [labels[0]], prefill: [true], cancel: labels[0]')}`,
    [null],
    false,
    { warns: [operand("labels[0]")] },
  );
  // a text read from a place that may hold `null`, which its known value does not: the label it opens with
  togglesAsToday(
    `let c: string? = "No"\nlet r = ${toggles(`"Q?", ${TEXTS}, ${PREFILL}, cancel: c`)}`,
    [null],
    false,
    { warns: [operand("c")] },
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
  for (const [operands, at] of [
    ['"Q?", texts: "A", prefill: [true]', '"A"'],
    [`"Q?", texts: [["A"], ["B"]], ${PREFILL}`, '[["A"], ["B"]]'],
    [`"Q?", ${TEXTS}, prefill: null`, "null"],
    [`"Q?", ${TEXTS}, prefill: [1, 0]`, "[1, 0]"],
    [`"Q?", ${TEXTS}, prefill: [true, null]`, "[true, null]"],
    [`"Q?", ${TEXTS}, ${PREFILL}, cancel: ["No"]`, '["No"]'],
  ] as const)
    errorsAsToday(`let r = ${toggles(operands)}\nexit\n`, [`error TSV043 «${at}»`]);
  // (a list holding a read of a place written `integer` that outside data is stored into: every run fails, at the store
  // or at the ask)
  const source = `let n: integer = hostValue\nlet r = ${toggles('"Q?", texts: ["A"], prefill: [n]')}\nexit\n`;
  errorsAsToday(source, [`warning ${OUTSIDE}`, "error TSV043 «[n]»"]);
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
    // outside data, read directly (with V30 §13's warning, #5754), through a variable or a written open list
    [
      `let r = ${toggles(`"Q?", texts: hostValue, ${PREFILL}`)}`,
      true,
      ["warning TSV078 texts: «hostValue»"],
      [
        [listOf("A", "B"), HALTED],
        [1, TSR052],
        [null, TSR052],
      ],
    ],
    [
      `let r = ${toggles(`"Q?", texts: [hostValue, "B"], ${PREFILL}`)}`,
      true,
      ['warning TSV078 «[hostValue, "B"]»'],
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
      // (the store checks a list, not its elements)
      ["warning TSV041 «hostValue»", "warning TSV078 texts: «ts»"],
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
  const refusal = (body: string, at: string) => [`${body}\nexit\n`, `${NOT_TAKEN}: ${at}`] as const;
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
  const lists = listOf(true, false);
  const kept = but("TSR058", null, lists);
  // (each store is checked, so V30 §13 asks no warning at the reads after it, #4862; it asks one at the last row's
  // store, which has none, #8089)
  for (const [body, warns, ends] of [
    [
      `${plain}\nr = hostValue\nsay "\${r[0]}"`,
      [OUTSIDE, "TSV042 «r[0]»", "TSV043 «r[0]»"],
      but("TSR058", lists),
    ],
    [
      `${plain}\nlet x = r[0]\nx = hostValue\nsay "\${x}"`,
      [OUTSIDE, "TSV042 «x»"],
      but("TSR058", true),
    ],
    [`${plain}\nr[0] = hostValue\nsay "\${r[0]}"`, [OUTSIDE, "TSV042 «r[0]»"], but("TSR058", true)],
    [
      `let r = ${toggles(`"Q?", ${TEXTS}, ${PREFILL}, cancel: "No"`)}\nlet c = r\nc = hostValue\nif c != null {\n  say "\${c[0]}"\n}`,
      ["TSV042 «c[0]»", "TSV043 «c[0]»"],
      [...kept, ...kept],
    ],
  ] as const)
    togglesAsToday(body, undefined, undefined, { warns, ends });
});
