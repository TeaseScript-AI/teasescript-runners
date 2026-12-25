// A store of a value a null test leaves only `null` (V30 §13) into an unwritten place decided as a kind makes the
// place optional (V30 §12, ADR 0021 rules 1.2 and 1.3) on the candidate route (#4917). After an assignment under the
// test, the store copies the assigned member, so a later value of another type stops (#4951); a later null from outside
// passes (owner decision, 180579 on #7927). Past the all-proved shortcut, an `unknown` (#5071) and an integer into a
// `number` place (#5060) keep main's answer.

import assert from "node:assert/strict";
import test from "node:test";

import { HELD_MODES } from "../../helpers/type-core-held-host.js";
import { publishedRoute } from "../../helpers/type-core-oracles.js";
import { runGlobals } from "../../helpers/type-core-route.js";

/** Each place's setup decides its kind, which the store of `v` widens. */
const PLACES = {
  "a place a literal decided": ['let c = "seed"', "c = v", "c", ""],
  "a place a type test decided": ["let a = w\nif a is string {\nlet c = a", "c = v", "c", "}"],
  "a property": ['let c = {n: "seed"}', "c.n = v", "c.n", ""],
  "an element": ['let c = ["seed"]', "c[0] = v", "c[0]", ""],
  "a dict value": ['let c = dict{ "k": "seed" }', 'c["k"] = v', 'c["k"]', ""],
} as const;

/** Source forms after which V30 §13 leaves `v` only `null` at `BODY`. */
const FORMS = {
  "==": "if v == null {\nBODY\n}",
  "== reversed": "if null == v {\nBODY\n}",
  "not !=": "if not (v != null) {\nBODY\n}",
  "else of !=": "if v != null {\nsay 1\n} else {\nBODY\n}",
  "after an early exit": "if v != null {\nexit\n}\nBODY",
  "and's true outcome": "if v == null and flag {\nBODY\n}",
  "or's false outcome": "if v != null or not flag {\nsay 1\n} else {\nBODY\n}",
  "a while body": "while v == null {\nBODY\nbreak\n}",
  "after a break": "while true {\nif v != null {\nbreak\n}\nBODY\nbreak\n}",
  "case null": "switch v {\ncase null {\nBODY\n}\ndefault {\nsay 1\n}\n}",
} as const;

const SECONDS = {
  "is not": "if v is not integer {\nBODY\n}",
  "else of is": "if v is integer {\nsay 1\n} else {\nBODY\n}",
  "is optional": "if v is string? {\nBODY\n}",
} as const;

const COMPOSED_FORMS = ["==", "after an early exit", "case null"] as const;

/** Forms that may leave more than `null`, so the store keeps its check: the untested store at each place, the rest at one. */
const CONTROLS = {
  "!=": ["if v != null {\nBODY\n}", 7],
  "is not": ["if v is not integer {\nBODY\n}", true],
  "or of ==": ["if v == null or flag {\nBODY\n}", 7],
} as const;

type Place = (typeof PLACES)[keyof typeof PLACES];
type Wrap = readonly [name: string, wrap: (body: string) => string];
type Row = readonly [name: string, source: string, v: number | boolean | null, answer: string];

const around = (outer: string, inner: string): string => outer.replace("BODY", inner);

function source([setup, store, read, end]: Place, wrap: (body: string) => string): string {
  return `${setup}\n${wrap(`${store}\nsay ${read}`)}\n${end}\nexit\n`.replaceAll("\n\n", "\n");
}

function compositions(form: string, text: string): readonly Wrap[] {
  const nested = Object.entries(SECONDS).flatMap(([second, test]): Wrap[] => [
    [`${second} inside ${form}`, (body) => around(text, around(test, body))],
    [`${form} inside ${second}`, (body) => around(test, around(text, body))],
  ]);
  return form === "=="
    ? [
        ...nested,
        ["== and is not", (body) => around("if v == null and v is not integer {\nBODY\n}", body)],
        ["is not and ==", (body) => around("if v is not integer and v == null {\nBODY\n}", body)],
      ]
    : nested;
}

const ROWS: Row[] = [];
const [first] = Object.entries(PLACES);
for (const [place, at] of Object.entries(PLACES)) {
  for (const [form, text] of Object.entries(FORMS))
    ROWS.push([`${form}, ${place}`, source(at, (body) => around(text, body)), null, "said null"]);
  for (const [name, wrap] of compositions("==", FORMS["=="]))
    ROWS.push([`${name}, ${place}`, source(at, wrap), null, "said null"]);
  ROWS.push([`control untested, ${place}`, source(at, (body) => body), 7, "TSR058 «v»"]);
}
for (const [name, [form, v]] of Object.entries(CONTROLS))
  ROWS.push([
    `control ${name}, ${first![0]}`,
    source(first![1], (body) => around(form, body)),
    v,
    "TSR058 «v»",
  ]);
for (const form of COMPOSED_FORMS.filter((each) => each !== "=="))
  for (const [name, wrap] of compositions(form, FORMS[form]))
    ROWS.push([`${name}, ${first![0]}`, source(first![1], wrap), null, "said null"]);

for (const [name, body, v, answer] of ROWS)
  test(`a store of a value tested null makes its place optional: ${name}`, () => {
    for (const mode of HELD_MODES) {
      const compiled = mode.run(() =>
        publishedRoute([{ path: "main.tease", source: body }], ["flag", "v", "w"]),
      );
      assert.deepEqual(
        compiled.diagnostics.filter((d) => d.severity === "error"),
        [],
        `${name}, ${mode.name}`,
      );
      const plan = compiled.plan;
      assert.ok(plan !== null && plan !== "outside", `${name}, ${mode.name}: plan`);
      const run = runGlobals(plan, { flag: true, v, w: "x" });
      const stop = /^(\w+)@(\d+):(\d+)$/.exec(run.failure ?? "");
      const found =
        stop === null
          ? `said ${run.said.map(({ text }) => text).join(", ")}`
          : `${stop[1]} «${body.slice(Number(stop[2]), Number(stop[3]))}»`;
      assert.equal(found, answer, `${name}, ${mode.name}`);
    }
  });

/** A source and its runs: `other`'s value and the answer the text gives. */
type Assigned = readonly [
  name: string,
  source: string,
  runs: readonly (readonly [other: number | string | boolean | null, answer: string])[],
];

/** `v`'s later definition `v = "replacement"` under a form, stored into a place, then outside data stored there. */
function assigned(
  form: string,
  text: string,
  place: string,
  at: Place,
  runs: Assigned[2],
): Assigned {
  const [setup, store, read, end] = at;
  const body = around(text, `v = "replacement"\n${store}`);
  return [
    `${form}, ${place}`,
    `let v = null\n${setup}\n${body}\n${store.replace(/v$/, "other")}\nsay ${read}\n${end}\nexit\n`,
    runs,
  ];
}

/** Each form at the first place, and each other place under `==`; the first row with fitting text and a number too. */
const ASSIGNED: Assigned[] = [
  ...Object.entries(FORMS).map(([form, text], index) =>
    assigned(form, text, first![0], first![1], [
      ...(index === 0
        ? ([
            ["text", "said text"],
            [4, "TSR058 «other»"],
          ] as const)
        : []),
      [null, "said null"],
    ]),
  ),
  ...Object.entries(PLACES)
    .slice(1)
    .map(([place, at]) =>
      assigned("==", FORMS["=="], place, at, [
        [null, "said null"],
        [4, "TSR058 «other»"],
      ]),
    ),
];

/** A number place (ADR 0021 rules 1.2, 2.1 and 5.2), and the reads that keep `null` or a type test of `v`'s own. */
const NUMBERS: readonly Assigned[] = [
  [
    "an integer into an inferred number",
    "let v = null\nlet c = 1\nif v == null {\nv = 1\nc = v\n}\nv = 2.5\nc = other\nsay c\nexit\n",
    [[7.25, "said 7.25"]],
  ],
  [
    "an integer into a written number",
    "let v: number? = null\nlet c = 1\nif v == null {\nv = 1\nc = v\n}\nc = other\nsay c\nexit\n",
    [[7.25, "said 7.25"]],
  ],
  [
    "an integer a test of another place proved, beside null",
    "let v: number? = null\nlet c = 1\nif n is integer {\nlet xs = [n, null]\nif v == null {\nv = xs.random\nc = v\n}\n}\nc = other\nsay c\nexit\n",
    [[7.25, "said 7.25"]],
  ],
  [
    "an integer a test of v before the assignment proved",
    "let v: number? = null\nlet c = 1\nif n is integer {\nlet xs = [n, null]\nif v is integer? {\nif v == null {\nv = xs.random\nc = v\n}\n}\n}\nc = other\nsay c\nexit\n",
    [[7.25, "said 7.25"]],
  ],
  [
    "control: an integer a test of v proved on every way into a join",
    "let v: number? = null\nlet c = 1\nif n is integer {\nif v == null {\nv = n\nif flag {\nif v is not integer {\nexit\n}\n} else {\nif v is not integer {\nexit\n}\n}\nc = v\n}\n}\nc = other\nsay c\nexit\n",
    [[7.25, "TSR058 «other»"]],
  ],
  [
    "control: an integer an optional test of v proved, under number tests",
    "let v: number? = null\nlet c = 1\nif n is integer {\nif v == null {\nv = n\nif v is integer? {\nif v is number? {\nc = v\n}\n}\n}\n}\nc = other\nsay c\nexit\n",
    [[7.25, "TSR058 «other»"]],
  ],
  [
    "control: an integer a test of v proved",
    "let v: number? = null\nlet c = 1\nif v == null {\nv = 4\nif v is integer {\nc = v\n}\n}\nc = other\nsay c\nexit\n",
    [[7.25, "TSR058 «other»"]],
  ],
  [
    "an integer into an integer place",
    "let v = null\nlet c = 1\nif v == null {\nv = 1\nc = v\n}\nc = other\nsay c\nexit\n",
    [
      [7.25, "TSR058 «other»"],
      [null, "said null"],
    ],
  ],
  [
    "control: an assignment on one way",
    'let v = null\nlet c = "seed"\nif v == null {\nif flag {\nv = "replacement"\n}\nc = v\n}\nc = other\nsay c\nexit\n',
    [[null, "said null"]],
  ],
  [
    "an integer written after a join that proves one",
    "let v: number? = null\nlet c = 1\nif n is integer {\nif v == null {\nv = n\nif flag {\nif v is not integer {\nexit\n}\n} else {\nif v is not integer {\nexit\n}\n}\nv = 9\nc = v\n}\n}\nc = other\nsay c\nexit\n",
    [[7.25, "said 7.25"]],
  ],
];

/** Outside data assigned under the test, its `null` admitted by an optional type: a valid `null` reaches the copy. */
const OUTSIDE_RUNS: Assigned[2] = [
  [null, "said null"],
  ["given", "said given"],
  [true, "TSR058 «other»"],
];
const OUTSIDE: readonly Assigned[] = [
  [
    "a written optional input",
    'let input: string? = other\nlet v = null\nlet dest = "seed"\nif null == v {\nv = input\ndest = v\n}\nsay dest\nexit\n',
    OUTSIDE_RUNS,
  ],
  [
    "a written optional input in a nested literal",
    'let input: string? = other\nlet v = null\nlet dest = {value: "seed"}\nif v == null {\nv = input\ndest = {value: v}\n}\nsay dest.value\nexit\n',
    OUTSIDE_RUNS,
  ],
  [
    "outside data a later text store decides",
    'let v = null\nlet dest = "seed"\nif v == null {\nv = other\ndest = v\n}\nsay dest\nv = "later"\nexit\n',
    OUTSIDE_RUNS,
  ],
];

for (const [name, body, runs] of [...ASSIGNED, ...NUMBERS, ...OUTSIDE])
  test(`a store of a variable assigned under a null test copies the assigned member: ${name}`, () => {
    for (const mode of HELD_MODES) {
      const compiled = mode.run(() =>
        publishedRoute([{ path: "main.tease", source: body }], ["flag", "n", "other", "w"]),
      );
      const plan = compiled.plan;
      assert.ok(plan !== null && plan !== "outside", `${name}, ${mode.name}: plan`);
      for (const [other, answer] of runs) {
        const run = runGlobals(plan, { flag: true, n: 4, other, w: "x" });
        const stop = /^(\w+)@(\d+):(\d+)$/.exec(run.failure ?? "");
        const found =
          stop === null
            ? `said ${run.said.map(({ text }) => text).join(", ")}`
            : `${stop[1]} «${body.slice(Number(stop[2]), Number(stop[3]))}»`;
        assert.equal(found, answer, `${name}, ${mode.name}, other ${String(other)}`);
      }
    }
  });
