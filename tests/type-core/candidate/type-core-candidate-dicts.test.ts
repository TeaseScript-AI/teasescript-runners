// The dict literal on the candidate route (#3911): keys in source order, a key that is not text, two identical literal
// keys (V30 §40), and the written types `T dict`, `dict` alone and a union as a dict's value type (V30 §13). Each row's
// pair, today's answer and the candidate's, is stated before either compiler runs: a generated row's by this file's
// tables, a witness row's as written; it passes only as its pair in four modes.

import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileProject, compileProjectWithBackend } from "../../../src/compiler.js";
import { parse } from "../../../src/parser.js";
import { CORE_BACKEND } from "../../../src/type-inference/core/backend.js";
import { SLICE_DEPTH } from "../../../src/type-inference/core/contract-descriptors.js";
import { outsideSyntax } from "../../../src/type-inference/core/slice-syntax.js";
import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import {
  answered,
  compiled,
  differences,
  spanIn,
  witnessed,
  type Pair,
  type Witness,
} from "../../helpers/type-core-answer-pairs.js";
import { runGlobals } from "../../helpers/type-core-route.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

const OPERAND = "this operand";
const WRITTEN_TYPE = "this written type";

/**
 * A row: its source, with `exit`, its pair, the differences it names and the runs that decide it; a generated row's
 * `id`, its place in its table's product (see `PRODUCTS`).
 */
interface Row {
  readonly source: string;
  readonly pair: Pair;
  readonly named: readonly string[];
  readonly runs?: readonly Run[];
  readonly id?: string;
}

/** A run's outcome: the texts said, or the failure's code and its span by text (see `spanIn`). */
type Outcome = readonly string[] | { readonly fails: string; readonly at: string };
/** A run with `hostValue`, today's plan's outcome and the core's, the same unless given. */
type Run = readonly [host: SerializableRuntimeValue, today: Outcome, candidate?: Outcome];

const at = (source: string, text: string): { start: number; end: number } => {
  const start = source.lastIndexOf(text);
  assert.ok(start !== -1, `${text} in ${source}`);
  return { start, end: start + text.length };
};
const error = (code: string, span: { start: number; end: number }, sentence: string) => ({
  severity: "error",
  code,
  ...span,
  sentence,
});

// --- A key shown twice: each earlier form × each later form, of the text `a` (V30 §40, #5066)

const DUPLICATE = (key: string): string =>
  `Duplicate dict key "${key}". Each key may appear only once. Remove one of the entries.`;

/**
 * A key form of the text `a`: its source, the `let` it reads, its span's text; `literal`: a literal key, which V30 §40
 * detects twice, where a key from a variable or another expression is not detected.
 */
const KEY_FORMS: readonly {
  readonly key: string;
  readonly prelude: string;
  readonly span: string;
  readonly literal: boolean;
}[] = [
  { key: "a", prelude: "", span: "a", literal: true },
  { key: '"a"', prelude: "", span: '"a"', literal: true },
  { key: '["a"]', prelude: "", span: '"a"', literal: true },
  { key: "[k]", prelude: 'let k = "a"\n', span: "k", literal: false },
  { key: '["" + "a"]', prelude: "", span: '"" + "a"', literal: false },
  { key: '"${t}"', prelude: 'let t = "a"\n', span: '"${t}"', literal: false },
];

function duplicated(earlier: (typeof KEY_FORMS)[number], later: (typeof KEY_FORMS)[number]): Row {
  const prelude = [...new Set([earlier.prelude, later.prelude])].join("");
  const source = `${prelude}let d = dict{ ${earlier.key}: 1, ${later.key}: 2 }\nexit\n`;
  const items =
    earlier.literal && later.literal
      ? [error("TSV007", at(source, later.span), DUPLICATE("a"))]
      : [];
  return {
    source,
    pair: { today: answered(items), candidate: answered(items) },
    named: [],
    id: `duplicate ${earlier.key} ${later.key}`,
  };
}

// --- The key rule (C12) of each kind of key at a literal's key and at the rule's other sites

const KEY = "A dict key is text (string), but";
const AS_TEXT = 'Write a number key as text, as in "${id}".';

const STOPS = "If it is, the Tease stops with an error at this line.";
const OUTSIDE = (name: string): string =>
  `'${name}' comes from outside the script, so its type is known only when the script runs.`;
const OUTSIDE_KEY = (name: string): string =>
  `${KEY} '${name}' may be a value of another type here. ${STOPS} Check that '${name}' is text (string) first. ${OUTSIDE(name)}`;
const NO_DEFAULT = (key: string): string =>
  `'load("${key}", default: value)' needs a 'default:' for a key that has not been saved. Add one, such as 'default: 0', or 'default: null' to check for a missing value with '!= null'.`;
const LOADED_KEY = `${KEY} 'load("a")' may be a value of another type here. ${STOPS} Keep 'load("a")' in a new variable and check that it is text (string) first. ${OUTSIDE('load("a")')}`;

/** A kind of key, its sentence today and the core's at a literal's key (`null`: none), and the difference named. */
const KEY_KINDS: readonly {
  readonly key: string;
  readonly prelude?: string;
  readonly today: string | null;
  readonly candidate: readonly [severity: string, sentence: string] | null;
  readonly named?: string;
}[] = [
  { key: '"a"', today: null, candidate: null },
  {
    key: "1",
    today: `${KEY} this is a whole number (integer). ${AS_TEXT}`,
    candidate: ["error", `${KEY} '1' is a whole number (integer). Write a number key as text.`],
  },
  {
    key: "2.5",
    today: `${KEY} this is a number. ${AS_TEXT}`,
    candidate: ["error", `${KEY} '2.5' is a number. Write a number key as text.`],
  },
  {
    key: "true",
    today: `${KEY} this is true or false (boolean).`,
    candidate: ["error", `${KEY} 'true' is true or false (boolean).`],
  },
  { key: "null", today: `${KEY} this is null.`, candidate: ["error", `${KEY} 'null' is null.`] },
  {
    key: "[1]",
    today: `${KEY} this is a list (integer[]).`,
    candidate: ["error", `${KEY} '[1]' is a list.`],
  },
  {
    key: "dict{ b: 1 }",
    today: `${KEY} this is a dict (integer dict).`,
    candidate: ["error", `${KEY} 'dict{ b: 1 }' is a dict.`],
  },
  {
    key: "k",
    prelude: 'let k: string? = "a"\nif hostValue == 1 { k = null }\n',
    today:
      "'k' must be checked for null before it is used here: its type is 'string?' (line 1). Check it first: if k != null { ... }, or give a fallback: k otherwise \"\"",
    candidate: [
      "error",
      "'k' must be checked for null before it is used here: it is set to null on line 2. Check that 'k' is not null first, or give a fallback, as in 'k otherwise \"\"'.",
    ],
  },
  {
    key: "keys[0]",
    prelude: 'let keys = ["a", null]\n',
    today:
      'This value must be checked for null before it is used here. Keep it in a variable and check it first, as in: if value != null { ... }, or give a fallback: value otherwise ""',
    candidate: [
      "warning",
      `${KEY} 'keys[0]' may be null here. If it is, the Tease stops with an error at this line. Keep 'keys[0]' in a new variable and check that it is not null first, or give a fallback, as in 'keys[0] otherwise ""'. 'keys[0]' is a list element, and any element of the list may be null.`,
    ],
    named: "#3920",
  },
  {
    key: "hostValue",
    today: null,
    candidate: [
      "warning",
      `${KEY} 'hostValue' may be a value of another type here. If it is, the Tease stops with an error at this line. Check that 'hostValue' is text (string) first. 'hostValue' comes from outside the script, so its type is known only when the script runs.`,
    ],
    named: "warns",
  },
];

/** The rule's sites around the key; at all but a literal's key the core's diagnostic refuses the program (#3712, #3706). */
const KEY_SITES: readonly {
  readonly name: string;
  readonly before: string;
  readonly after: string;
  readonly named?: string;
}[] = [
  { name: "literal", before: "let e = dict{ [", after: "]: 1 }" },
  { name: "index", before: "let d = dict{ a: 1 }\nlet n = d[", after: "]", named: "#3712" },
  {
    name: "get",
    before: "let d = dict{ a: 1 }\nlet n = d.get(",
    after: ", default: 0)",
    named: "#3712",
  },
  {
    name: "contains",
    before: "let d = dict{ a: 1 }\nlet c = d.contains(",
    after: ")",
    named: "#3712",
  },
  { name: "store", before: "let d = dict{ a: 1 }\nd[", after: "] = 2", named: "#3706" },
];

/** The kinds tried in parentheses: at a literal's key text, an error and a warning; at the other sites the error. */
const GROUPED: readonly string[] = ['"a"', "1", "hostValue"];

/** The kinds tried at the rule's other sites: a known other kind and outside data, its error and its warning. */
const OTHER_SITES: readonly string[] = ["1", "hostValue"];

/** A key at a site, in parentheses when `grouped`: today's checker reports at the key as written, the core inside them. */
function keyed(
  kind: (typeof KEY_KINDS)[number],
  site: (typeof KEY_SITES)[number],
  grouped: boolean,
): Row {
  const lead = `${kind.prelude ?? ""}${site.before}${grouped ? "(" : ""}`;
  const source = `${lead}${kind.key}${grouped ? ")" : ""}${site.after}\nexit\n`;
  const span = { start: lead.length, end: lead.length + kind.key.length };
  const written = grouped ? { start: span.start - 1, end: span.end + 1 } : span;
  const today = answered(kind.today === null ? [] : [error("TSV043", written, kind.today)]);
  const named = grouped && kind.today !== null ? ["parentheses"] : [];
  const id = `key ${kind.key} ${site.name} ${grouped ? "grouped" : "bare"}`;
  if (kind.candidate === null)
    return { source, pair: { today, candidate: answered([]) }, named, id };
  if (site.named !== undefined)
    return {
      source,
      pair: { today, candidate: { refused: OPERAND, ...span } },
      named: [...named, site.named],
      id,
    };
  const [severity, sentence] = kind.candidate;
  return {
    source,
    pair: { today, candidate: answered([{ ...error("TSV043", span, sentence), severity }]) },
    named: [...named, kind.named ?? "words"],
    id,
  };
}

// --- The written types the slice takes, at each store and each type test (see `PRODUCTS` for the combinations)

/**
 * A written type: a value that fits and one that does not, with the part of it that does not (`bad`), host values of
 * both for its tests, and the misfit's sentences at a `let`: today's from its words, the value's kind and its fix;
 * the core's.
 */
interface Form {
  readonly type: string;
  readonly fit: string;
  readonly misfit: string;
  readonly bad: string;
  readonly hosts: readonly [fit: SerializableRuntimeValue, misfit: SerializableRuntimeValue];
  readonly today: string;
  readonly candidate: string;
}

const list = (items: SerializableRuntimeValue[]): SerializableRuntimeValue => ({
  kind: "list",
  items,
});
const dict = (
  values: Readonly<Record<string, SerializableRuntimeValue>>,
): SerializableRuntimeValue => ({
  kind: "dict",
  entries: Object.entries(values).map(([key, value]) => ({ key, value })),
});
const TEXT = "text (string)";
const WHOLE = "a whole number (integer)";
const BOOLEAN = "true or false (boolean)";
const ELEMENT = (what: string): string =>
  `An element of 'd' is declared as ${what}, so it cannot contain ${WHOLE}. Use a separate variable for a value of another type.`;
const HOLDS = (words: string, kind: string, fix: string): string =>
  `'d' holds ${words}, so it cannot contain ${kind}. To allow both, declare it as 'let d: ${fix} = ...'.`;
const BOTH = (fix: string, value: string): string =>
  `To allow both, declare it as 'let d: ${fix} = ${value}'.`;

const FORMS: readonly Form[] = [
  {
    type: "integer dict",
    fit: "dict{ a: 1 }",
    misfit: 'dict{ a: "x" }',
    bad: '"x"',
    hosts: [dict({ a: 1 }), dict({ a: null })],
    today: HOLDS("integer values (integer dict)", TEXT, "(integer | string) dict"),
    candidate: `'d' holds whole numbers (integer dict), so it cannot contain ${TEXT}. ${BOTH("(integer | string) dict", 'dict{ a: "x" }')}`,
  },
  {
    type: "integer? dict",
    fit: "dict{ a: null }",
    misfit: 'dict{ a: "x" }',
    bad: '"x"',
    hosts: [dict({ a: null }), dict({ a: "x" })],
    today: HOLDS("integer? values (integer? dict)", TEXT, "(integer | string | null) dict"),
    candidate: `'d' holds whole numbers or null (integer? dict), so it cannot contain ${TEXT}. ${BOTH("(integer | string | null) dict", 'dict{ a: "x" }')}`,
  },
  {
    type: "integer dict?",
    fit: "null",
    misfit: 'dict{ a: "x" }',
    bad: '"x"',
    hosts: [null, dict({ a: "x" })],
    today: HOLDS("integer values (integer dict)", TEXT, "(integer | string) dict?"),
    candidate: `'d' holds whole numbers (integer dict), so it cannot contain ${TEXT}. ${BOTH("(integer | string) dict", 'dict{ a: "x" }')}`,
  },
  {
    type: "integer[] dict",
    fit: "dict{ a: [1] }",
    misfit: "dict{ a: 1 }",
    bad: "1",
    hosts: [dict({ a: list([1]) }), dict({ a: 1 })],
    today: HOLDS("integer[] values (integer[] dict)", WHOLE, "(integer[] | integer) dict"),
    candidate: ELEMENT("a list"),
  },
  {
    type: "integer dict[]",
    fit: "[dict{ a: 1 }]",
    misfit: "[1]",
    bad: "1",
    hosts: [list([dict({ a: 1 })]), list([1])],
    today: HOLDS("integer dict values (integer dict[])", WHOLE, "(integer dict | integer)[]"),
    candidate: ELEMENT("a dict"),
  },
  {
    type: "integer dict dict",
    fit: "dict{ a: dict{ b: 1 } }",
    misfit: "dict{ a: 1 }",
    bad: "1",
    hosts: [dict({ a: dict({ b: 1 }) }), dict({ a: 1 })],
    today: HOLDS("integer dict values (integer dict dict)", WHOLE, "(integer dict | integer) dict"),
    candidate: ELEMENT("a dict"),
  },
  {
    type: "(integer | string) dict",
    fit: 'dict{ a: 1, b: "x" }',
    misfit: "dict{ a: true }",
    bad: "true",
    hosts: [dict({ a: 1, b: "x" }), dict({ a: true })],
    today: HOLDS(
      "integer or string values ((integer | string) dict)",
      BOOLEAN,
      "(integer | string | boolean) dict",
    ),
    candidate: `'d' holds whole numbers or texts ((integer | string) dict), so it cannot contain ${BOOLEAN}. ${BOTH("(integer | string | boolean) dict", "dict{ a: true }")}`,
  },
  {
    type: "(integer | string)? dict",
    fit: 'dict{ a: null, b: "x" }',
    misfit: "dict{ a: true }",
    bad: "true",
    hosts: [dict({ a: null, b: "x" }), dict({ a: true })],
    today: HOLDS(
      "integer or string or null values ((integer | string | null) dict)",
      BOOLEAN,
      "(integer | string | boolean | null) dict",
    ),
    candidate: `'d' holds whole numbers, texts, or null ((integer | string | null) dict), so it cannot contain ${BOOLEAN}. ${BOTH("(integer | string | boolean | null) dict", "dict{ a: true }")}`,
  },
  {
    type: "(integer | string | boolean) dict",
    fit: 'dict{ a: 1, b: "x", c: true }',
    misfit: "dict{ a: 2.5 }",
    bad: "2.5",
    hosts: [dict({ a: 1, b: "x", c: true }), dict({ a: 2.5 })],
    today: HOLDS(
      "integer or string or boolean values ((integer | string | boolean) dict)",
      "a number",
      "(number | string | boolean) dict",
    ),
    candidate:
      "'d' holds whole numbers, texts, or true or false values ((integer | string | boolean) dict), so it cannot contain a number. Round the number with the floor, round or ceil function first.",
  },
  {
    type: "(integer | string | null) dict",
    fit: "dict{ a: null }",
    misfit: "dict{ a: true }",
    bad: "true",
    hosts: [dict({ a: null }), dict({ a: true })],
    today: HOLDS(
      "integer or string or null values ((integer | string | null) dict)",
      BOOLEAN,
      "(integer | string | boolean | null) dict",
    ),
    candidate: `'d' holds whole numbers, texts, or null ((integer | string | null) dict), so it cannot contain ${BOOLEAN}. ${BOTH("(integer | string | boolean | null) dict", "dict{ a: true }")}`,
  },
  {
    type: "(integer[] | null) dict",
    fit: "dict{ a: [1], b: null }",
    misfit: "dict{ a: 1 }",
    bad: "1",
    hosts: [dict({ a: list([1]), b: null }), dict({ a: 1 })],
    today: HOLDS("integer[]? values (integer[]? dict)", WHOLE, "(integer[] | integer | null) dict"),
    candidate: ELEMENT("a list or null"),
  },
  {
    type: "dict",
    fit: "dict{ a: 1 }",
    misfit: "[1]",
    bad: "[1]",
    hosts: [dict({ a: 1, b: "x" }), list([1])],
    today:
      "'d' is declared as dict, so it cannot start as a list (integer[]). To allow both, declare it as 'let d: dict | integer[] = ...'.",
    candidate:
      "'d' is declared as a dict, so it cannot take a list. Use a separate variable for a value of another type.",
  },
];

/** The stores a written type is tried at: a value that fits at each, one that does not at a `let` (see `PRODUCTS`). */
const STORES: readonly {
  readonly name: string;
  readonly make: (type: string, value: string) => string;
}[] = [
  { name: "let", make: (type, value) => `let d: ${type} = ${value}` },
  {
    name: "argument",
    make: (type, value) => `function f(d: ${type}) { return 1 }\nlet r = f(${value})`,
  },
  { name: "return", make: (type, value) => `function f: ${type} { return ${value} }\nlet r = f()` },
];

function fitted(form: Form, store: (typeof STORES)[number]): Row {
  const source = `${store.make(form.type, form.fit)}\nexit\n`;
  return {
    source,
    pair: { today: answered([]), candidate: answered([]) },
    named: [],
    id: `store ${form.type} ${store.name} fits`,
  };
}

function misfitted(form: Form, store: (typeof STORES)[number]): Row {
  const source = `${store.make(form.type, form.misfit)}\nexit\n`;
  const span = at(source, form.bad);
  return {
    source,
    pair: {
      today: answered([error("TSV041", span, form.today)]),
      candidate: answered([error("TSV041", span, form.candidate)]),
    },
    named: ["words"],
    id: `store ${form.type} ${store.name} misfits`,
  };
}

/** The type tests of an outside value, each with what a value that fits and one that does not say (ADR 0021 rule 4.2). */
const TESTS: readonly {
  readonly name: string;
  readonly make: (type: string) => string;
  readonly says: readonly [string, string];
}[] = [
  {
    name: "is",
    make: (type) => `if hostValue is ${type} { say "yes" } else { say "no" }`,
    says: ["yes", "no"],
  },
  {
    name: "is not",
    make: (type) => `if hostValue is not ${type} { say "yes" } else { say "no" }`,
    says: ["no", "yes"],
  },
  {
    name: "case is",
    make: (type) =>
      `switch hostValue {\n  case is ${type} { say "yes" }\n  default { say "no" }\n}`,
    says: ["yes", "no"],
  },
];

// --- Witness rows

interface Witnessed extends Witness {
  readonly runs?: readonly Run[];
}

const rowOf = (row: Witnessed): Row => ({
  ...witnessed(row),
  named: row.named,
  ...(row.runs === undefined ? {} : { runs: row.runs }),
});

const WITNESSES: readonly Witnessed[] = [
  // key then value order
  {
    source:
      'function k { say "key"\n  return "a" }\nfunction v { say "value"\n  return 1 }\nlet d = dict{ [k()]: v(), [k()]: v() }',
    named: [],
    today: [],
    candidate: [],
    runs: [[0, ["key", "value", "key", "value"]]],
  },
  // a key and its value without `default:`: the name pass's errors (ADR 0021 rule 6.1), and the key's warning
  {
    source: 'let d = dict{ [load("a")]: load("b") }',
    named: [],
    today: [
      ["error", "TSV020", 'load("a")', NO_DEFAULT("a")],
      ["warning", "TSV043", 'load("a")', LOADED_KEY],
      ["error", "TSV020", 'load("b")', NO_DEFAULT("b")],
    ],
    candidate: [
      ["error", "TSV020", 'load("a")', NO_DEFAULT("a")],
      ["warning", "TSV043", 'load("a")', LOADED_KEY],
      ["error", "TSV020", 'load("b")', NO_DEFAULT("b")],
    ],
  },
  // key unseen, outside
  {
    source: 'let d = dict{ [hostValue]: "a" }\nsay "made"',
    named: ["warns"],
    today: [],
    candidate: [["warning", "TSV043", "hostValue", OUTSIDE_KEY("hostValue")]],
    runs: [
      [2, { fails: "TSR062", at: "hostValue" }],
      ["a", ["made"]],
    ],
  },
  // duplicate three times
  {
    source: "let d = dict{ a: 1, b: 2, a: 3, a: 4 }",
    named: [],
    today: [
      ["error", "TSV007", "2, «a»: 3", DUPLICATE("a")],
      ["error", "TSV007", "3, «a»: 4", DUPLICATE("a")],
    ],
    candidate: [
      ["error", "TSV007", "2, «a»: 3", DUPLICATE("a")],
      ["error", "TSV007", "3, «a»: 4", DUPLICATE("a")],
    ],
  },
  // duplicate of text and a non-text key
  {
    source: "let d = dict{ a: 1, [1]: 2, a: 3 }",
    named: ["words"],
    today: [
      [
        "error",
        "TSV043",
        "[«1»]",
        'A dict key is text (string), but this is a whole number (integer). Write a number key as text, as in "${id}".',
      ],
      ["error", "TSV007", ", «a»: ", DUPLICATE("a")],
    ],
    candidate: [
      [
        "error",
        "TSV043",
        "[«1»]",
        "A dict key is text (string), but '1' is a whole number (integer). Write a number key as text.",
      ],
      ["error", "TSV007", ", «a»: ", DUPLICATE("a")],
    ],
  },
  // an outside key tested equal to a written one: equal only when it runs, so no TSV007; the key's warning
  {
    source: 'if hostValue == "a" {\n  let d = dict{ a: 1, [hostValue]: 2 }\n  say d["a"]\n}',
    named: ["warns"],
    today: [],
    candidate: [["warning", "TSV043", "[«hostValue»]", OUTSIDE_KEY("hostValue")]],
  },
  // equal keys only at run time
  {
    source: 'let d = dict{ [hostValue]: 1, a: 2, b: 3 }\nsay d["a"]',
    named: ["warns"],
    today: [],
    candidate: [["warning", "TSV043", "hostValue", OUTSIDE_KEY("hostValue")]],
    runs: [
      ["a", ["2"]],
      ["b", ["2"]],
    ],
  },
  // #4969's null-arm source: a key read from a variable equals no literal key, whatever the known-value fold gives it
  // in an arm narrowed to null; today's checker also warns of the test, the route that the arm never runs (#4934)
  {
    source:
      'let xs: string[]? = ["a"]\nif xs == null {\n  let k = dict{ "a": 1, [(xs otherwise ["b"]).get(0, default: "b")]: 2 }\n}\nsay "done"',
    named: ["today's always-false test"],
    today: [
      [
        "warning",
        "TSV046",
        "xs == null",
        "'xs' holds a list (string[]), never null, so this comparison is always false.",
      ],
    ],
    candidate: [
      [
        "warning",
        "TSV065",
        'let k = dict{ "a": 1, [(xs otherwise ["b"]).get(0, default: "b")]: 2 }',
        "This code never runs, because the condition on line 2 is never true. Remove it, or change the condition.",
      ],
    ],
  },
  // outside duplicate preserves entry position
  {
    source: 'let d = dict{ a: 1, b: 2, [hostValue]: 3, c: 4 }\nfor k in d { say "${k}=${d[k]}" }',
    named: ["warns"],
    today: [],
    candidate: [["warning", "TSV043", "hostValue", OUTSIDE_KEY("hostValue")]],
    runs: [
      ["a", ["a=3", "b=2", "c=4"]],
      ["d", ["a=1", "b=2", "d=3", "c=4"]],
    ],
  },
  // integer values, a text store
  {
    source: 'let d = dict{ a: 1 }\nd = dict{ a: "x" }',
    named: ["words"],
    today: [
      [
        "error",
        "TSV041",
        '"x"',
        "'d' holds integer values (integer dict), so it cannot contain text (string). To allow both, declare it as 'let d: (integer | string) dict = ...'.",
      ],
    ],
    candidate: [
      [
        "error",
        "TSV041",
        '"x"',
        "'d' holds whole numbers (integer dict) since line 1, so it cannot contain text (string). To allow both, declare it as 'let d: (integer | string) dict = dict{ a: 1 }'.",
      ],
    ],
  },
  // mix without written type
  {
    source: 'let d = dict{ a: 1, b: "x" }',
    named: ["TSV044 at the value"],
    today: [
      [
        "error",
        "TSV044",
        'dict{ a: 1, b: "x" }',
        "This dict mixes a whole number (integer) and text (string). A dict holds one type. To keep both, declare a union type, as in 'let d: (integer | string) dict = ...'.",
      ],
    ],
    candidate: [
      [
        "error",
        "TSV044",
        '"x"',
        "This dict mixes a whole number (integer) and text (string). A dict holds one type. To allow both, declare it as 'let d: (integer | string) dict = dict{ a: 1, b: \"x\" }'.",
      ],
    ],
  },
  // mix with dict alone
  {
    source: 'let d: dict = dict{ a: 1, b: "x" }\nsay d["b"]',
    named: ["dict alone"],
    today: [
      [
        "error",
        "TSV044",
        'dict{ a: 1, b: "x" }',
        "This dict mixes a whole number (integer) and text (string). A dict holds one type. To keep both, declare a union type, as in 'let values: (integer | string) dict = ...'.",
      ],
    ],
    candidate: [],
  },
  // null with text
  {
    source: 'let d = dict{ a: "x", b: null }\nlet s: string = d["a"]',
    named: ["#3920"],
    today: [
      [
        "error",
        "TSV041",
        'd["a"]',
        "'s' is declared as string, so it cannot start as text (string) or null. Keep it in a variable and check it first, as in: if value != null { ... }, or give a fallback: value otherwise \"\"",
      ],
    ],
    candidate: [
      [
        "warning",
        "TSV041",
        'd["a"]',
        `'s' is declared as text (string), but 'd["a"]' may be null here. ${STOPS} Keep 'd["a"]' in a new variable and check that it is not null first, or give a fallback, as in 'd["a"] otherwise ""'. 'd["a"]' is a dict value, and any value of the dict may be null.`,
      ],
    ],
  },
  // written union value read as integer
  {
    source: 'let d: (integer | string) dict = dict{ a: 1 }\nlet n: integer = d["a"]',
    named: ["narrowed"],
    today: [
      [
        "error",
        "TSV041",
        'd["a"]',
        "'n' is declared as integer, so it cannot start as a whole number (integer) or text (string). Keep it in a variable and check it first, as in: if value is integer { ... }",
      ],
    ],
    candidate: [],
  },
  // empty then stores by key
  {
    source: 'let d = dict{}\nd["a"] = 1\nd["b"] = "x"',
    named: ["words"],
    today: [
      [
        "error",
        "TSV041",
        '"x"',
        "'d' holds integer values (integer dict) since line 2, so it cannot contain text (string). To allow both, declare it as 'let d: (integer | string) dict = ...'.",
      ],
    ],
    candidate: [
      [
        "error",
        "TSV041",
        '"x"',
        "'d' holds whole numbers (integer dict) since line 2, so it cannot contain text (string). To allow both, declare it as 'let d: (integer | string) dict = dict{}'.",
      ],
    ],
  },
  // dict of objects, two kinds of a property
  {
    source: 'let d = dict{ a: { n: 1 }, b: { n: "x" } }',
    named: ["TSV044 at the value"],
    today: [
      [
        "error",
        "TSV044",
        'dict{ a: { n: 1 }, b: { n: "x" } }',
        "This dict mixes objects whose property 'n' holds a whole number (integer) in one and text (string) in another. A dict holds one type. Give 'n' one type in every element.",
      ],
    ],
    candidate: [
      [
        "error",
        "TSV044",
        '"x"',
        "This dict mixes objects whose property 'n' holds a whole number (integer) in one and text (string) in another. A dict holds one type. Give 'n' one type in every value.",
      ],
    ],
  },
  // host beside integer
  {
    source: 'let d = dict{ a: 1, b: hostValue }\nlet n: integer = d["b"]\nsay n',
    named: ["checked at the literal"],
    today: [],
    candidate: [
      [
        "warning",
        "TSV041",
        "hostValue",
        `'d' holds whole numbers (integer dict) since line 1, but 'hostValue' may be a value of another type here. ${STOPS} Check that 'hostValue' is a whole number (integer) first. ${OUTSIDE("hostValue")}`,
      ],
      [
        "warning",
        "TSV041",
        'd["b"]',
        `'n' is declared as a whole number (integer), but 'd["b"]' may be a value of another type here. ${STOPS} Keep 'd["b"]' in a new variable and check that it is a whole number (integer) first. ${OUTSIDE('d["b"]')}`,
      ],
    ],
    runs: [
      [
        "x",
        { fails: "TSR058", at: 'd["b"]' },
        { fails: "TSR058", at: "dict{ a: 1, b: hostValue }" },
      ],
    ],
  },
  // host into written integer dict
  {
    source: 'let d: integer dict = dict{ a: hostValue }\nsay d["a"]',
    named: ["warns"],
    today: [],
    candidate: [
      [
        "warning",
        "TSV041",
        "hostValue",
        `'d' holds whole numbers (integer dict), but 'hostValue' may be a value of another type here. ${STOPS} Check that 'hostValue' is a whole number (integer) first. ${OUTSIDE("hostValue")}`,
      ],
    ],
  },
  // outside first, text later, outside again
  {
    source:
      'let d = dict{ a: hostValue }\nd = dict{ a: "x" }\nd = dict{ a: hostValue }\nsay d["a"]',
    named: ["checked at the literal"],
    today: [],
    candidate: [
      [
        "warning",
        "TSV041",
        " a: «hostValue» }\nd",
        `'d' holds texts (string dict) because of line 2, but 'hostValue' may be a value of another type here. ${STOPS} Check that 'hostValue' is text (string) first.`,
      ],
      [
        "warning",
        "TSV041",
        " a: «hostValue» }\ns",
        `'d' holds texts (string dict) since line 2, but 'hostValue' may be a value of another type here. ${STOPS} Check 'hostValue' first, as in 'if hostValue is string { d = dict{ a: hostValue } }'. ${OUTSIDE("hostValue")}`,
      ],
    ],
    runs: [[2, ["2"], { fails: "TSR058", at: "let d = «dict{ a: hostValue }»" }]],
  },
  // text first, then outside
  {
    source: 'let d = dict{ a: "x" }\nd = dict{ a: hostValue }\nsay d["a"]',
    named: ["warns"],
    today: [],
    candidate: [
      [
        "warning",
        "TSV041",
        "hostValue",
        `'d' holds texts (string dict) since line 1, but 'hostValue' may be a value of another type here. ${STOPS} Check 'hostValue' first, as in 'if hostValue is string { d = dict{ a: hostValue } }'. ${OUTSIDE("hostValue")}`,
      ],
    ],
  },
  // copy of an outside dict, then text store
  {
    source: 'let d = hostValue\nlet e = dict{ a: d }\ne = dict{ a: "x" }\nsay e["a"]',
    named: ["checked at the literal"],
    today: [],
    candidate: [
      [
        "warning",
        "TSV041",
        "dict{ a: d }",
        `'e' holds texts (string dict) because of line 3, but 'dict{ a: d }' may be a value of another type here. ${STOPS} Keep 'dict{ a: d }' in a new variable and check that every value of it is text (string) first.`,
      ],
    ],
    runs: [[2, ["x"], { fails: "TSR058", at: "dict{ a: d }" }]],
  },
  // an invalid key stops the run only after the later entries run (#3919): its run with a text key
  {
    source:
      'function key { say "key"\n  return "b" }\nfunction value { say "value"\n  return 1 }\nlet d = dict{ [hostValue]: value(), [key()]: value() }',
    named: ["warns"],
    today: [],
    candidate: [["warning", "TSV043", "hostValue", OUTSIDE_KEY("hostValue")]],
    runs: [["a", ["value", "key", "value"]]],
  },
  // the same through a key a function returns (#3919): its run with a text key
  {
    source:
      'function k { say "key"\n  return hostValue }\nfunction v { say "value"\n  return 1 }\nlet d = dict{ [k()]: v() }',
    named: ["warns"],
    today: [],
    candidate: [
      [
        "warning",
        "TSV043",
        "k()",
        `A dict key is text (string), but 'k()' may be a value of another type here. ${STOPS} Keep 'k()' in a new variable and check that it is text (string) first. ${OUTSIDE("k()")}`,
      ],
    ],
    runs: [["a", ["key", "value"]]],
  },
  // the value decided by a later store by key: checked at the literal
  {
    source: 'let d = dict{ a: hostValue }\nd["b"] = "x"\nsay d["a"]',
    named: ["checked at the literal"],
    today: [],
    candidate: [
      [
        "warning",
        "TSV041",
        "hostValue",
        `'d' holds texts (string dict) because of line 2, but 'hostValue' may be a value of another type here. ${STOPS} Check that 'hostValue' is text (string) first.`,
      ],
    ],
    runs: [[2, ["2"], { fails: "TSR058", at: "dict{ a: hostValue }" }]],
  },
  // a value of a written parameter decides: the later store's check on both
  {
    source:
      'function f(x: string) {\n  let d = dict{ a: x }\n  d = dict{ a: hostValue }\n  say d["a"]\n}\nf("x")',
    named: ["warns"],
    today: [],
    candidate: [
      [
        "warning",
        "TSV041",
        "hostValue",
        `'d' holds texts (string dict) because its values are copies of 'x', declared 'string' on line 1, but 'hostValue' may be a value of another type here. ${STOPS} Check 'hostValue' first, as in 'if hostValue is string { d = dict{ a: hostValue } }'. ${OUTSIDE("hostValue")}`,
      ],
    ],
    runs: [[2, { fails: "TSR058", at: "dict{ a: hostValue }" }]],
  },
  // two keys of one known kind, not text: no duplicate
  {
    source: "let d = dict{ [1]: 1, [1]: 2 }",
    named: ["words"],
    today: [
      ["error", "TSV043", "[«1»]: 1", `${KEY} this is a whole number (integer). ${AS_TEXT}`],
      ["error", "TSV043", "[«1»]: 2", `${KEY} this is a whole number (integer). ${AS_TEXT}`],
    ],
    candidate: [
      [
        "error",
        "TSV043",
        "[«1»]: 1",
        `${KEY} '1' is a whole number (integer). Write a number key as text.`,
      ],
      [
        "error",
        "TSV043",
        "[«1»]: 2",
        `${KEY} '1' is a whole number (integer). Write a number key as text.`,
      ],
    ],
  },
  // written types the slice does not take: a union under a list, nested, of whole dicts or outside a dict
  {
    source: "let d: (integer | string)[] dict = dict{}",
    named: ["refused union"],
    today: [],
    candidate: { refused: WRITTEN_TYPE, at: "integer | string" },
  },
  {
    source: "let d: (integer | (string | boolean)) dict = dict{}",
    named: ["nested union"],
    today: [],
    candidate: { refused: WRITTEN_TYPE, at: "string | boolean" },
  },
  {
    source: "let d: integer | string = dict{}",
    named: ["words"],
    today: [
      [
        "error",
        "TSV041",
        "dict{}",
        "'d' is declared as integer | string, so it cannot start as a dict. Use a separate variable for a value of another type.",
      ],
    ],
    candidate: [
      [
        "error",
        "TSV041",
        "dict{}",
        "'d' is declared as a whole number (integer) or text (string), so it cannot take a dict. Use a separate variable for a value of another type.",
      ],
    ],
  },
  {
    source: "let d: integer set = dict{}",
    named: ["words"],
    today: [
      [
        "error",
        "TSV041",
        "dict{}",
        "'d' is declared as integer set, so it cannot start as a dict. Use a separate variable for a value of another type.",
      ],
    ],
    candidate: [
      [
        "error",
        "TSV041",
        "dict{}",
        "'d' is declared as a set, so it cannot take a dict. Use a separate variable for a value of another type.",
      ],
    ],
  },
];

/** Sources both compilers plan with no diagnostic. */
const PLAIN: readonly string[] = [
  // all three forms, issue example
  'let spare = "spare"\nlet toys = dict{ collar: "leather collar", "soft cuffs": "wrist cuffs", [spare]: "spare gag" }\nsay toys["collar"]',
  // number key as text
  'let i = 3\nlet d = dict{ ["${i}"]: "a" }\nsay d["3"]',
  // no duplicate across nested literals
  'let d = dict{ a: dict{ a: 1 } }\nsay d["a"]["a"]',
  // no duplicate across sibling literals
  'let xs = [dict{ a: 1 }, dict{ a: 2 }]\nsay xs[1]["a"]',
  // keys differing in case
  'let d = dict{ a: 1, A: 2 }\nsay d["A"]',
  // mix with written union
  'let d: (integer | string) dict = dict{ a: 1, b: "x" }\nsay d["b"]',
  // optional value type
  'let d: integer? dict = dict{ a: 1, b: null }\nsay d["a"]',
  // dict of dicts
  'let d = dict{ a: dict{ b: 1 } }\nlet n: integer = d["a"]["b"]\nsay n',
  // dict of objects
  'let d = dict{ a: { n: 1 }, b: { n: 2 } }\nlet n: integer = d["a"].n\nsay n',
  // object holding a dict
  'let o = { d: dict{ a: 1 } }\nlet n: integer = o.d["a"]\nsay n',
  // untyped parameter
  'function f(d) { say d["a"] }\nf(dict{ a: 1 })',
  // written parameter fits
  'function f(d: integer dict) { say d["a"] }\nf(dict{ a: 1 })',
  // returned
  'function f { return dict{ a: 1 } }\nlet d = f()\nlet n: integer = d["a"]\nsay n',
  // result of written dict
  'function f: integer dict { return dict{ a: 1 } }\nlet n: integer = f()["a"]\nsay n',
  // list of dicts
  'let xs = [dict{ a: 1 }, dict{ b: 2 }]\nlet n: integer = xs[0]["a"]\nsay n',
  // a value in interpolation
  'let d = dict{ a: 1 }\nsay "v ${d["a"]}"',
  // host value
  'let d = dict{ a: hostValue }\nsay d["a"]',
  // load as value
  'let d = dict{ a: load("k", default: 1) }\nlet n: integer = d["a"]\nsay n',
  // dict alone typed later store
  'let d: dict = dict{ a: 1 }\nd = dict{ a: "x" }\nsay d["a"]',
  // written dict alone keeps any
  'let d: dict = dict{ a: 1 }\nd = dict{ b: [1] }\nlet x = d["b"]',
];

/** An expected outcome of `source`, in the form `ran` gives a real run's. */
function outcome(source: string, outcomeOf: Outcome): string {
  if (!("fails" in outcomeOf)) return JSON.stringify({ failure: null, said: outcomeOf });
  const span = spanIn(source, outcomeOf.at);
  return JSON.stringify({
    failure: `${outcomeOf.fails}@${span.start}:${span.end}`,
    said: undefined,
  });
}
function ran(source: string, runs: readonly Run[]): string[] {
  const files = [{ path: "main.tease", source }];
  const options = { globals: ["hostValue"] };
  const plans = [
    compileProject(files, options).plan,
    compileProjectWithBackend(files, options, CORE_BACKEND).plan,
  ];
  const failures: string[] = [];
  for (const [host, ...outcomes] of runs)
    for (const [side, plan] of plans.entries()) {
      const expected = outcomes[side] ?? outcomes[0]!;
      assert.ok(plan !== null, source);
      const run = runGlobals(plan, { hostValue: host });
      const actual = JSON.stringify(
        run.failure === null
          ? { failure: null, said: run.said.map((said) => said.text) }
          : { failure: run.failure, said: undefined },
      );
      if (actual !== outcome(source, expected))
        failures.push(
          `${["today", "core"][side]} with ${JSON.stringify(host)}: ${actual} in ${source}`,
        );
    }
  return failures;
}

/** Every generated row, with each test's runs. */
function generatedRows(): Row[] {
  const rows: Row[] = [];
  for (const earlier of KEY_FORMS)
    for (const later of KEY_FORMS) rows.push(duplicated(earlier, later));
  for (const kind of KEY_KINDS)
    for (const site of KEY_SITES)
      if (site === KEY_SITES[0] || OTHER_SITES.includes(kind.key))
        for (const grouped of [false, true])
          if (
            !grouped ||
            (GROUPED.includes(kind.key) && (site === KEY_SITES[0] || kind.key === "1"))
          )
            rows.push(keyed(kind, site, grouped));
  for (const form of FORMS)
    for (const store of STORES) {
      if (form.type !== "dict" || store !== STORES[0]) rows.push(fitted(form, store));
      if (store === STORES[0]) rows.push(misfitted(form, store));
    }
  for (const form of FORMS)
    for (const { name, make, says } of form.type === EVERY_TEST ? TESTS : TESTS.slice(0, 1)) {
      const source = `${make(form.type)}\nexit\n`;
      rows.push({
        source,
        pair: { today: answered([]), candidate: answered([]) },
        named: [],
        runs: [
          [form.hosts[0], [says[0]]],
          [form.hosts[1], [says[1]]],
        ],
        id: `test ${form.type} ${name}`,
      });
    }
  return rows;
}

/**
 * The generated tables' axes, as declared here apart from the tables that build the rows: the key forms, the key kinds,
 * the key sites, the written types, the stores and the type tests, each by its name (`PRODUCTS`).
 */
const AXES = {
  keyForms: ["a", '"a"', '["a"]', "[k]", '["" + "a"]', '"${t}"'],
  keyKinds: ['"a"', "1", "2.5", "true", "null", "[1]", "dict{ b: 1 }", "k", "keys[0]", "hostValue"],
  keySites: ["literal", "index", "get", "contains", "store"],
  types: [
    "integer dict",
    "integer? dict",
    "integer dict?",
    "integer[] dict",
    "integer dict[]",
    "integer dict dict",
    "(integer | string) dict",
    "(integer | string)? dict",
    "(integer | string | boolean) dict",
    "(integer | string | null) dict",
    "(integer[] | null) dict",
    "dict",
  ],
  stores: ["let", "argument", "return"],
  tests: ["is", "is not", "case is"],
} as const;

/** The written type tried with every type test; the others with `is` alone. */
const EVERY_TEST = "integer dict";

/**
 * Each generated table's product, from `AXES` alone: every identity a row may hold, and the exclusions, each named with
 * its reason and the row or mutant that covers its obligation instead, no identity taken by two. A row holds an
 * identity of its table's product that no exclusion takes, each one once. The identities are the rows' places, not
 * their sources: each row's builder makes its source and its identity from the same table entry.
 */
const PRODUCTS: readonly {
  readonly table: string;
  readonly identities: readonly string[];
  readonly exclusions: readonly {
    readonly name: string;
    readonly excludes: (identity: string) => boolean;
  }[];
}[] = [
  {
    table: "a key shown twice: earlier form × later form",
    identities: AXES.keyForms.flatMap((earlier) =>
      AXES.keyForms.map((later) => `duplicate ${earlier} ${later}`),
    ),
    exclusions: [],
  },
  {
    table: "the key rule: kind × site × bare or grouped",
    identities: AXES.keyKinds.flatMap((kind) =>
      AXES.keySites.flatMap((site) =>
        ["bare", "grouped"].map((grouping) => `key ${kind} ${site} ${grouping}`),
      ),
    ),
    exclusions: [
      {
        // at the other sites text gives no diagnostic and the other known kinds an error alike: the core's diagnostic
        // refuses the program whatever its kind (ruling 1), and 1 and hostValue give its error and its warning;
        // mutant `c4b-site`
        name: "bare at a site but a literal's key, a kind but 1 and hostValue",
        excludes: (identity) =>
          !/ literal /u.test(identity) &&
          identity.endsWith(" bare") &&
          !/^key (1|hostValue) /u.test(identity),
      },
      {
        // the parentheses move only the site: text, an error and a warning, each answered as bare; mutant `c4c-grouped`
        name: 'grouped at a literal\'s key, a kind but "a", 1 and hostValue',
        excludes: (identity) =>
          identity.endsWith(" literal grouped") && !/^key ("a"|1|hostValue) /u.test(identity),
      },
      {
        // the site refuses inside the parentheses, which grouped 1 at each site shows; mutant `c4b-site`
        name: "grouped at a site but a literal's key, a kind but 1",
        excludes: (identity) =>
          !/ literal /u.test(identity) &&
          identity.endsWith(" grouped") &&
          !identity.startsWith("key 1 "),
      },
    ],
  },
  {
    table: "the written types: form × store × fits or misfits",
    identities: AXES.types.flatMap((type) =>
      AXES.stores.flatMap((store) =>
        ["fits", "misfits"].map((value) => `store ${type} ${store} ${value}`),
      ),
    ),
    exclusions: [
      {
        // the witness rows' later stores and `PLAIN`'s fit `dict` at a `let`
        name: "dict alone fitting at a let",
        excludes: (identity) => identity === "store dict let fits",
      },
      {
        // a misfit at a function's place refuses the program (#2686, a base gate): such a row only freezes a refusal;
        // `type-core-function-places`' transfer cells cover the error at an argument and a returned value
        name: "a misfit at an argument or a return",
        excludes: (identity) => / (argument|return) misfits$/u.test(identity),
      },
    ],
  },
  {
    table: "the written types: form × test",
    identities: AXES.types.flatMap((type) => AXES.tests.map((each) => `test ${type} ${each}`)),
    exclusions: [
      {
        // the form reaches `is not` and `case is` only through the type test, which `is` decides for every form;
        // each of the two keeps its own branch, decided for `integer dict`
        name: "is not and case is of a form but integer dict",
        excludes: (identity) =>
          / (is not|case is)$/u.test(identity) &&
          identity !== "test integer dict is not" &&
          identity !== "test integer dict case is",
      },
    ],
  },
];

test("each generated table holds its product, but for the exclusions named, each identity once", () => {
  // the tables that build the rows hold the axes' entries, each once
  for (const [axis, names] of [
    ["keyForms", KEY_FORMS.map((form) => form.key)],
    ["keyKinds", KEY_KINDS.map((kind) => kind.key)],
    ["keySites", KEY_SITES.map((site) => site.name)],
    ["types", FORMS.map((form) => form.type)],
    ["stores", STORES.map((store) => store.name)],
    ["tests", TESTS.map((each) => each.name)],
  ] as const)
    assert.deepEqual([...names].sort(), [...AXES[axis]].sort(), axis);
  const held = generatedRows().map((row) => row.id);
  const expected: string[] = [];
  for (const { table, identities, exclusions } of PRODUCTS) {
    assert.equal(new Set(identities).size, identities.length, `${table}: its axes' identities`);
    for (const exclusion of exclusions)
      assert.ok(identities.some(exclusion.excludes), `${table}: ${exclusion.name} takes one`);
    for (const identity of identities)
      assert.ok(
        exclusions.filter((each) => each.excludes(identity)).length <= 1,
        `${table}: ${identity} taken by two exclusions`,
      );
    expected.push(
      ...identities.filter((identity) => !exclusions.some((each) => each.excludes(identity))),
    );
  }
  assert.deepEqual([...held].sort(), expected.sort());
});

test("each dict literal's and written dict type's answers are its row's pair, alike in the four modes", (t) => {
  const rows = [
    ...generatedRows(),
    ...WITNESSES.map(rowOf),
    ...PLAIN.map((source) => rowOf({ source, named: [], today: [], candidate: [] })),
  ];
  const failures: string[] = [];
  const counts = new Map<string, number>();
  for (const row of rows) {
    const found = differences(row.pair, compiled(row.source));
    if (found.length > 0) failures.push(`${JSON.stringify(row.source)}: ${found.join("; ")}`);
    else if (row.runs !== undefined) failures.push(...ran(row.source, row.runs));
    const key = row.named.length === 0 ? "equal" : [...row.named].sort().join("+");
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  assert.deepEqual(failures, []);
  t.diagnostic(`rows: ${JSON.stringify(Object.fromEntries([...counts].sort()))}`);
});

test("a dict type nested to the slice's depth is refused at its deepest dict, one level less is taken", () => {
  const refusal = (levels: number) => {
    const source = `let d: integer${" dict".repeat(levels)} = dict{}\nexit\n`;
    const parsed = parse(source);
    assert.deepEqual(parsed.diagnostics, []);
    const outside = outsideSyntax(
      [{ path: "main.tease", program: parsed.program, source, picks: new Map() }],
      new Set(["hostValue"]),
    );
    return outside === null
      ? null
      : [outside.what, source.slice(outside.span.start.offset, outside.span.end.offset)];
  };
  assert.equal(refusal(SLICE_DEPTH - 1), null);
  assert.deepEqual(refusal(SLICE_DEPTH), [WRITTEN_TYPE, "integer dict"]);
});
