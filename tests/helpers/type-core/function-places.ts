// What the candidate route publishes at a function's places (#2806, its table in the pull
// request's body): a cell per transfer, place and value, its source, and what the route gives where the removed checker
// answered otherwise.
// `tests/type-core/candidate/type-core-function-places.test.ts` compiles every cell.

/** How a cell's place is declared: with a written type, or without one. */
export type Place = "written" | "none";

/** The kind of value a cell stores. */
export type Value = "fits" | "wrong" | "unknown" | "depends";

/**
 * A diagnostic as a cell states it: its severity, its code and the source text it spans, at its first occurrence, or
 * in the first occurrence of the fourth, a longer text that holds it.
 */
export type Shown =
  | readonly ["error" | "warning", string, string]
  | readonly ["error" | "warning", string, string, string];

/** What the route gives for a cell, in every mode. */
export type Outcome =
  /** Exactly these diagnostics, a plan where none is an error, and where `checked` names one, its check of that place. */
  | { readonly kind: "stated"; readonly diagnostics: readonly Shown[]; readonly checked?: string }
  /** Declined, with this reason. */
  | { readonly kind: "declined"; readonly what: string }
  /**
   * A plan with its check of `checked`, and only this warning, whole, at the first `value` of the source (ADR 0021 rule
   * 1.10, a named difference).
   */
  | {
      readonly kind: "warned";
      readonly message: string;
      readonly value: string;
      readonly checked: string;
    }
  /**
   * A plan, no diagnostic, and no check of `place`: a value the route proves of that place's type, as main's route does
   * for a written `let` (a named difference).
   */
  | { readonly kind: "unchecked"; readonly place: string }
  /** No plan, and only error TSV041 at the first `at` of the source, with this sentence (ruling (a), a named difference). */
  | { readonly kind: "worded"; readonly message: string; readonly at: string }
  /** A plan and no diagnostic, where the removed checker typed the place by its default (R8, a named difference). */
  | { readonly kind: "r8" }
  /** A plan and no error: its warnings are the recorded limit `limit`, which this table does not pin. */
  | { readonly kind: "plan only"; readonly limit: string };

export interface Cell {
  readonly transfer: string;
  readonly place: Place;
  readonly value: Value | `wrong: ${string}`;
  readonly source: string;
  readonly outcome: Outcome;
}

const UNTYPED_PLACE =
  "a check or a diagnostic at a function's parameter or result without a written type";
const DERIVED = "a diagnostic that depends on an answer taken from a function's transfers";

/** A cell's stated diagnostics, and the place whose check its plan keeps. */
const stated = (diagnostics: readonly Shown[] = [], checked?: string): Outcome => ({
  kind: "stated",
  diagnostics,
  ...(checked === undefined ? {} : { checked }),
});
/** A plan and no diagnostic. */
const PLANNED = stated();
/** A value that does not fit its written place: error TSV041 at it (V30 §11, §17; #4016's ruling). */
const mismatch = (text: string): Outcome => stated([["error", "TSV041", text]]);
/** The fallback a never-null written value does not use: warning TSV062 (V30 §18). */
const UNUSED: Shown = ["warning", "TSV062", "otherwise 0"];
const ARGUMENT = "parameter 'v' of 'f'";
const RESULT = "the result of 'f'";

/** The warning a written place's unknown value gets (ADR 0021 rule 1.10), whole: its subject, its fix; its kept check. */
const warned = (subject: string, fix: string, checked: string): Outcome => ({
  kind: "warned",
  value: "hostValue",
  checked,
  message:
    `${subject}, but 'hostValue' may be a value of another type here. If it is, the Tease stops with an error at ` +
    `this line. Check ${fix}. 'hostValue' comes from outside the script, so its type is known only when the script runs.`,
});
const INTEGER = "a whole number (integer)";
/** The route's own store sentence and fix, at `at`, where a collection's element type needs one (ruling 55764 (c)). */
const worded = (message: string, at: string): Outcome => ({ kind: "worded", message, at });
const SEPARATE = "Use a separate variable for a value of another type.";
const HOLDS = "'v' holds whole numbers (list[integer]), so it cannot contain text (string).";
const ELEMENT_TEXT = `is declared as ${INTEGER}, so it cannot take text (string). Use a separate list for values of another type.`;
const CHECKED_FIRST = `that 'hostValue' is ${INTEGER} first`;
const testedIn = (code: string): string =>
  `'hostValue' first, as in 'if hostValue is integer { ${code} }'`;

const typed = (place: Place, type = "integer"): string => (place === "written" ? `: ${type}` : "");

/** The sources: `f` holds the place; `u`, where it appears, is a parameter without a written type, called with 1. */
const SOURCES: Readonly<Record<string, (place: Place, value: Value) => string>> = {
  "positional argument": (place, value) =>
    value === "depends"
      ? `function f(v${typed(place)}) {\n  say v\n}\nfunction g(u) {\n  f(u)\n}\ng(1)\nexit\n`
      : `function f(v${typed(place)}) {\n  say v\n}\n${value === "wrong" && place === "none" ? "f(1)\n" : ""}f(${VALUES[value]})\nexit\n`,
  "named argument": (place, value) =>
    value === "depends"
      ? `function f(v${typed(place)}) {\n  say v\n}\nfunction g(u) {\n  f(v: u)\n}\ng(1)\nexit\n`
      : `function f(v${typed(place)}) {\n  say v\n}\n${value === "wrong" && place === "none" ? "f(v: 1)\n" : ""}f(v: ${VALUES[value]})\nexit\n`,
  default: (place, value) =>
    value === "depends"
      ? `function f(u, v${typed(place)} = u) {\n  say v\n}\nf(1)\nexit\n`
      : `function f(v${typed(place)} = ${VALUES[value]}) {\n  say v\n}\nf()\n${value === "wrong" && place === "none" ? "f(1)\n" : ""}exit\n`,
  "returned value": (place, value) =>
    value === "depends"
      ? `function f(u)${typed(place)} {\n  return u\n}\nsay f(1) otherwise 0\nexit\n`
      : value === "wrong" && place === "none"
        ? 'function f {\n  if hostValue == null {\n    return 1\n  }\n  return "bad"\n}\nsay f()\nexit\n'
        : `function f${typed(place)} {\n  return ${VALUES[value]}\n}\nsay f()\nexit\n`,
  "store into the parameter": (place, value) =>
    value === "depends"
      ? `function f(u, v${typed(place)}) {\n  v = u\n  say v\n}\nf(1, 2)\nexit\n`
      : `function f(v${typed(place)}) {\n  v = ${VALUES[value]}\n  say v\n}\nf(1)\nexit\n`,
  "store into its property": (place, value) =>
    value === "depends"
      ? `function f(u, v${typed(place, "object")}) {\n  v.n = u\n  say v.n\n}\nf(1, {n: 2})\nexit\n`
      : `function f(v${typed(place, "object")}) {\n  v.n = ${VALUES[value]}\n  say v.n\n}\nf({n: 1})\nexit\n`,
};

const VALUES: Readonly<Record<Exclude<Value, "depends">, string>> = {
  fits: "1",
  wrong: '"bad"',
  unknown: "hostValue",
};

/** The general store sentence a written parameter's store in its body keeps (ruling (a)), as a written `let`'s. */
const STORE_SENTENCE =
  "'v' is declared as a whole number (integer), so it cannot take text (string). To allow both, declare the " +
  "parameter as 'v: integer | string'.";
/** The default sentence with the route's fix, which writes the text default whole (ruling 55764 (c)). */
const DEFAULT_SENTENCE =
  "Parameter 'v' is declared as integer, so it cannot default to text (string). To allow both, declare the " +
  `parameter as 'v: integer | string = "bad"'.`;

/**
 * Each cell's outcome, by transfer, place and value (#2806's table): a written place's check kept where its value
 * depends on an untyped parameter (ruling (b)); an untyped place takes its calls' values (V30 §11, §18).
 */
const OUTCOMES: Readonly<
  Record<string, Readonly<Record<Place, Readonly<Record<Value, Outcome>>>>>
> = {
  "positional argument": {
    written: {
      fits: PLANNED,
      wrong: mismatch('"bad"'),
      unknown: warned(`'v' is declared as ${INTEGER}`, testedIn("f(hostValue)"), ARGUMENT),
      depends: stated([], ARGUMENT),
    },
    none: { fits: PLANNED, wrong: PLANNED, unknown: PLANNED, depends: PLANNED },
  },
  "named argument": {
    written: {
      fits: PLANNED,
      wrong: mismatch('"bad"'),
      unknown: warned(`'v' is declared as ${INTEGER}`, testedIn("f(v: hostValue)"), ARGUMENT),
      depends: stated([], ARGUMENT),
    },
    none: { fits: PLANNED, wrong: PLANNED, unknown: PLANNED, depends: PLANNED },
  },
  default: {
    written: {
      fits: PLANNED,
      wrong: worded(DEFAULT_SENTENCE, '"bad"'),
      unknown: warned(`'v' is declared as ${INTEGER}`, CHECKED_FIRST, ARGUMENT),
      depends: stated([], ARGUMENT),
    },
    none: { fits: PLANNED, wrong: { kind: "r8" }, unknown: PLANNED, depends: PLANNED },
  },
  "returned value": {
    written: {
      fits: PLANNED,
      wrong: mismatch('"bad"'),
      unknown: warned(`'f()' is declared as ${INTEGER}`, CHECKED_FIRST, RESULT),
      depends: stated([UNUSED], RESULT),
    },
    none: {
      fits: PLANNED,
      // (V30 §17: no argument chooses between the two returns, so they must agree, #8137)
      wrong: mismatch('"bad"'),
      unknown: PLANNED,
      depends: { kind: "plan only", limit: "#2783: a path below an identity function's result" },
    },
  },
  "store into the parameter": {
    written: {
      fits: PLANNED,
      wrong: worded(STORE_SENTENCE, '"bad"'),
      unknown: warned(`'v' is declared as ${INTEGER}`, testedIn("v = hostValue"), "'v'"),
      depends: stated([], "'v'"),
    },
    none: {
      fits: PLANNED,
      // (V30 §11: `f(1)` makes `v` an integer, so the store of text is its error)
      wrong: mismatch('"bad"'),
      unknown: { kind: "declined", what: UNTYPED_PLACE },
      depends: PLANNED,
    },
  },
  // (an `object`'s property has no written type, so the written row plans with no diagnostic in every value, V30 §15)
  "store into its property": {
    written: { fits: PLANNED, wrong: PLANNED, unknown: PLANNED, depends: PLANNED },
    none: {
      fits: PLANNED,
      // (V30 §11, §15: `f({n: 1})` makes `v.n` an integer, so the store of text is its error)
      wrong: mismatch('"bad"'),
      unknown: { kind: "declined", what: UNTYPED_PLACE },
      depends: PLANNED,
    },
  },
};

/** The table's cells: every transfer, place and value. */
export const CELLS: readonly Cell[] = Object.entries(SOURCES).flatMap(([transfer, source]) =>
  (["written", "none"] as const).flatMap((place) =>
    (["fits", "wrong", "unknown", "depends"] as const).map((value) => ({
      transfer,
      place,
      value,
      source: source(place, value),
      outcome: OUTCOMES[transfer]![place][value],
    })),
  ),
);

/**
 * An error at a transfer, whatever the value's shape, a bare `return` and the end of a function with a written result
 * included (V30 §17): TSV041 at the value, the `return` or the function's name (#4016). A collection's element type, a
 * part of a value and an invalid fix keep the route's own sentence (#4016's ruling 55764 (c), named differences).
 */
export const TRANSFER_CELLS: readonly Cell[] = [
  ...wrongValues([
    ["a number into a whole number", "integer", "1.5", ...mismatches("1.5")],
    [
      "a list into a whole number",
      "integer",
      "[1]",
      worded(`'f' takes 'v' as ${INTEGER}, so it cannot take a list. ${SEPARATE}`, "[1]"),
      worded(
        `Parameter 'v' is declared as integer, so it cannot default to a list. ${SEPARATE}`,
        "[1]",
      ),
      worded(`'f' returns integer, so it cannot return a list. ${SEPARATE}`, "[1]"),
    ],
    [
      "text into a list of whole numbers",
      "list[integer]",
      '["a"]',
      worded(
        `${HOLDS} To allow both, declare the parameter as 'v: list[integer | string]'.`,
        '"a"',
      ),
      worded(
        `${HOLDS} To allow both, declare the parameter as 'v: list[integer | string] = ["a"]'.`,
        '"a"',
      ),
      worded(`An element of 'f()' ${ELEMENT_TEXT}`, '"a"'),
    ],
    [
      "text into a nested list",
      "list[list[integer]]",
      '[["a"]]',
      worded(`An element of an element of 'v' ${ELEMENT_TEXT}`, '"a"'),
      worded(`An element of an element of 'v' ${ELEMENT_TEXT}`, '"a"'),
      worded(`An element of an element of 'f()' ${ELEMENT_TEXT}`, '"a"'),
    ],
    ["a whole number into an object", "object", "1", ...mismatches("1")],
    // (a fix that would declare a whole list beside text, which the route's fixes do not suggest, `collectionBeside`)
    [
      "text into a whole list",
      "list[integer]",
      '"a"',
      worded(
        `'f' takes 'v' as a list (list[integer]), so it cannot take text (string). ${SEPARATE}`,
        '"a"',
      ),
      worded(
        `Parameter 'v' is declared as list[integer], so it cannot default to text (string). ${SEPARATE}`,
        '"a"',
      ),
      mismatch('"a"'),
    ],
  ]),
  {
    transfer: "a bare return",
    place: "written",
    value: "wrong",
    source: "function f: integer {\n  return\n}\nsay f()\nexit\n",
    outcome: mismatch("return"),
  },
  {
    transfer: "an end without a return",
    place: "written",
    value: "wrong",
    source: "function f(v): integer {\n  if v {\n    return 1\n  }\n}\nsay f(false)\nexit\n",
    outcome: stated([["error", "TSV041", "f", "f(v)"]]),
  },
  {
    transfer: "two bare returns",
    place: "written",
    value: "wrong",
    source:
      "function f(v: integer): integer {\n  if v == 1 {\n    return\n  }\n  if v == 2 {\n    return\n  }\n  return 3\n}\nsay f(1)\nexit\n",
    outcome: stated([
      ["error", "TSV041", "return", "return\n  }\n  if v == 2"],
      ["error", "TSV041", "return", "return\n  }\n  return 3"],
    ]),
  },
];

/** The same mismatch at each of a wrong value's three transfers. */
function mismatches(text: string): readonly [Outcome, Outcome, Outcome] {
  return [mismatch(text), mismatch(text), mismatch(text)];
}

/** Each wrong value's three transfer cells: what it is, the written type, the value, and each transfer's outcome. */
function wrongValues(
  rows: readonly (readonly [string, string, string, Outcome, Outcome, Outcome])[],
): Cell[] {
  return rows.flatMap(([what, type, value, argument, defaulted, returned]) =>
    (
      [
        [
          "positional argument",
          `function f(v: ${type}) {\n  let w = v\n}\nf(${value})\nexit\n`,
          argument,
        ],
        ["default", `function f(v: ${type} = ${value}) {\n  let w = v\n}\nf()\nexit\n`, defaulted],
        [
          "returned value",
          `function f: ${type} {\n  return ${value}\n}\nlet r = f()\nexit\n`,
          returned,
        ],
      ] as const
    ).map(([transfer, source, outcome]) => ({
      transfer,
      place: "written" as const,
      value: `wrong: ${what}` as const,
      source,
      outcome,
    })),
  );
}

/** A composed value's transfer as a source: a positional argument, a default or a returned value of `type`. */
const COMPOSED_SOURCES: readonly (readonly [
  string,
  (type: string, value: string, depends: boolean) => string,
])[] = [
  [
    "positional argument",
    (type, value, depends) =>
      depends
        ? `function f(v: ${type}) {\n  let w = v\n}\nfunction g(u) {\n  f(${value})\n}\ng(1)\nexit\n`
        : `function f(v: ${type}) {\n  let w = v\n}\nf(${value})\nexit\n`,
  ],
  [
    "default",
    (type, value, depends) =>
      depends
        ? `function f(u, v: ${type} = ${value}) {\n  let w = v\n}\nf(1)\nexit\n`
        : `function f(v: ${type} = ${value}) {\n  let w = v\n}\nf()\nexit\n`,
  ],
  [
    "returned value",
    (type, value, depends) =>
      depends
        ? `function f(u): ${type} {\n  return ${value}\n}\nlet r = f(1)\nexit\n`
        : `function f: ${type} {\n  return ${value}\n}\nlet r = f()\nexit\n`,
  ],
];

/**
 * Composed values at a written transfer, in the cells that stay published: one that fits (a plan, no diagnostic), one
 * with an unknown part (its check, and the warning at that part), and one with a part that depends on an untyped
 * parameter (its check kept). An `object` spells no member: one whose member is unknown gets no check.
 */
export const COMPOSED_CELLS: readonly Cell[] = (
  [
    [
      "a list",
      "list[integer]",
      ["[1, 2]", "[hostValue]", "[u]"],
      [
        warned("'v' holds whole numbers (list[integer])", testedIn("f([hostValue])"), ARGUMENT),
        warned("'v' holds whole numbers (list[integer])", CHECKED_FIRST, ARGUMENT),
        warned(`An element of 'f()' is declared as ${INTEGER}`, CHECKED_FIRST, RESULT),
      ],
    ],
    [
      "a nested list",
      "list[list[integer]]",
      ["[[1]]", "[[hostValue]]", "[[u]]"],
      [
        warned(
          `An element of an element of 'v' is declared as ${INTEGER}`,
          testedIn("f([[hostValue]])"),
          ARGUMENT,
        ),
        warned(
          `An element of an element of 'v' is declared as ${INTEGER}`,
          CHECKED_FIRST,
          ARGUMENT,
        ),
        warned(
          `An element of an element of 'f()' is declared as ${INTEGER}`,
          CHECKED_FIRST,
          RESULT,
        ),
      ],
    ],
    [
      "a dict",
      "dict[string, integer]",
      ["dict{a: 1}", "dict{a: hostValue}", "dict{a: u}"],
      [
        warned(
          "'v' holds whole numbers (dict[string, integer])",
          testedIn("f(dict{a: hostValue})"),
          ARGUMENT,
        ),
        warned("'v' holds whole numbers (dict[string, integer])", CHECKED_FIRST, ARGUMENT),
        warned(`A value of 'f()' is declared as ${INTEGER}`, CHECKED_FIRST, RESULT),
      ],
    ],
    [
      "an object with a member",
      "object",
      ["{n: 1}", "{n: hostValue}", "{n: u}"],
      [
        { kind: "unchecked", place: "parameter 'v' of 'f'" },
        { kind: "unchecked", place: "parameter 'v' of 'f'" },
        { kind: "unchecked", place: "the result of 'f'" },
      ],
    ],
  ] as const
).flatMap(([shape, type, [fits, unknown, depends], warnings]) =>
  COMPOSED_SOURCES.flatMap(([transfer, make], at) => [
    {
      transfer: `${transfer}, ${shape}`,
      place: "written" as const,
      value: "fits" as const,
      source: make(type, fits, false),
      outcome: PLANNED,
    },
    {
      transfer: `${transfer}, ${shape}`,
      place: "written" as const,
      value: "unknown" as const,
      source: make(type, unknown, false),
      outcome: warnings[at]!,
    },
    {
      transfer: `${transfer}, ${shape}`,
      place: "written" as const,
      value: "depends" as const,
      source: make(type, depends, true),
      outcome: stated([], transfer === "returned value" ? RESULT : ARGUMENT),
    },
  ]),
);

/**
 * Uses inside the body of a value a parameter without a written type gives.
 */
export const USE_CELLS: readonly Cell[] = [
  {
    transfer: "use in the body",
    place: "none",
    value: "wrong",
    source: 'function f(v) {\n  v.sort()\n}\nf([2, 1])\nf(["b", "a"])\nexit\n',
    // (each call sorts one type, V30 §5: a plan over all calls, #2768; its run in `type-core-candidate-function-gates`)
    outcome: { kind: "plan only", limit: "#2768: the answer over all calls" },
  },
  {
    transfer: "use in the body",
    place: "none",
    value: "fits",
    source: "function f(v) {\n  v.sort()\n}\nf([2, 1])\nexit\n",
    outcome: PLANNED,
  },
];

/**
 * The mark stops at a written type (ruling (b)): a variable, a parameter or a result declared with one, fed from a
 * parameter without one, holds that type with its check kept, so its fallback gets TSV062 (V30 §18). A place without a
 * written type, and a part the written type does not spell, keep the mark and get no warning, as V30 §18 says.
 */
export const MARK_CELLS: readonly Cell[] = (
  [
    [
      "a written variable",
      "function g(u) {\n  let x: integer = u\n  say x otherwise 0\n}\ng(1)\nexit\n",
      stated([UNUSED], "'x'"),
    ],
    [
      "a written variable's check",
      "function g(u) {\n  let x: integer = u\n  say x\n}\ng(1)\nexit\n",
      stated([], "'x'"),
    ],
    [
      "a written variable assigned",
      "function g(u) {\n  let x: integer = 0\n  x = u\n  say x otherwise 0\n}\ng(1)\nexit\n",
      stated([UNUSED], "'x'"),
    ],
    [
      "a written list variable's element",
      "function g(u) {\n  let xs: list[integer] = [u]\n  say xs[0] otherwise 0\n}\ng(1)\nexit\n",
      stated([UNUSED], "'xs'"),
    ],
    [
      "a written parameter",
      "function f(v: integer) {\n  say v otherwise 0\n}\nfunction g(u) {\n  f(u)\n}\ng(1)\nexit\n",
      stated([UNUSED], ARGUMENT),
    ],
    [
      "a written default",
      "function f(u, v: integer = u) {\n  say v otherwise 0\n}\nf(1)\nexit\n",
      stated([UNUSED], ARGUMENT),
    ],
    [
      "a written parameter assigned",
      "function f(u, v: integer) {\n  v = u\n  say v otherwise 0\n}\nf(1, 2)\nexit\n",
      stated([UNUSED], "'v'"),
    ],
    [
      "a written result into a written variable",
      "function f(u): integer {\n  return u\n}\nlet y: integer = f(1)\nsay y otherwise 0\nexit\n",
      stated([UNUSED], RESULT),
    ],
    [
      "a variable without a written type",
      "function g(u) {\n  let x = u\n  say x otherwise 0\n}\ng(1)\nexit\n",
      PLANNED,
    ],
    // (the mark stops only as far as the written type spells: an `object`'s member and a `list`'s element keep it)
    [
      "a member of a written object parameter",
      "function f(u, v: object) {\n  v.n = u\n  say v.n otherwise 0\n}\nf(1, {n: 2})\nexit\n",
      PLANNED,
    ],
    [
      "a member of a written object variable",
      "function g(u) {\n  let x: object = {n: u}\n  say x.n otherwise 0\n}\ng(1)\nexit\n",
      stated([], "'x'"),
    ],
    [
      "a member of a written list of objects' element",
      "function g(u) {\n  let xs: list[object] = [{n: u}]\n  say xs[0].n otherwise 0\n}\ng(1)\nexit\n",
      stated([], "'xs'"),
    ],
    [
      "an element of a written list without an element type",
      "function g(u) {\n  let xs: list = [u]\n  say xs[0] otherwise 0\n}\ng(1)\nexit\n",
      stated([], "'xs'"),
    ],
    [
      "a variable fed by a written result",
      "function f(v): integer {\n  return v\n}\nfunction g(u) {\n  let x: integer = f(u)\n  say x\n}\ng(1)\nexit\n",
      stated([], RESULT),
    ],
    [
      "a variable fed by a written parameter's function that returns a constant",
      "function f(v: integer): integer {\n  return 1\n}\nfunction g(u) {\n  let x: integer = f(u)\n  say x\n}\ng(1)\nexit\n",
      stated([], ARGUMENT),
    ],
  ] as const
).map(([what, source, outcome]) => ({
  transfer: what,
  place: what.startsWith("a variable without") ? ("none" as const) : ("written" as const),
  value: "depends" as const,
  source,
  outcome,
}));

/** A read of a written parameter in its body, and what each side gives there (#2806). */
export interface ParameterRow {
  readonly form: string;
  readonly transfer: string;
  readonly use: "repeat" | "written store";
  readonly source: string;
  /** The read the diagnostics stand at. */
  readonly read: string;
  /**
   * The route's diagnostic, whole, at the read, where the written type spells the read: the route rule's error for a
   * scalar (ADR 0021 rule 1.9, #2888), the warning for a list's element, which the route query does not follow. Where
   * it leaves the read open, the function's transfers answer it and the read carries the transfer mark: the
   * error at the read as `today` states it, or a plan and no diagnostic where it states none.
   */
  readonly route:
    | { readonly severity: "error" | "warning"; readonly code: string; readonly message: string }
    | "today";
  /** The error at the read where the transfers answer it, as the removed checker gave it (#2806's note). */
  readonly today: { readonly code: string; readonly message: string } | null;
}

const NULL_FIX = (read: string) => `give a fallback, as in '${read} otherwise 0'.`;
const ELEMENT = " The value is a list element, and any element of the list may be null.";
const MAYBE_NULL = (read: string) =>
  `'${read}' may be null here. If it is, the Tease stops with an error at this line.`;

/** The route rule's error at a read of a parameter written `integer?` (#2888): its written type lets the null in. */
function nullRouteError(use: ParameterRow["use"], read: string) {
  const first = `'${read}' must be checked for null before it is used here: its type is 'integer?' (line 1).`;
  return use === "repeat"
    ? {
        severity: "error" as const,
        code: "TSV011",
        message: `${first} Check '${read}' first, as in 'if ${read} != null { repeat ${read} {} }', or ${NULL_FIX(read)}`,
      }
    : {
        severity: "error" as const,
        code: "TSV041",
        message: `${first} Check that '${read}' is not null first, or ${NULL_FIX(read)}`,
      };
}

/** The route's warning at a list element the written type spells as nullable, the same as at a written `let`'s. */
function elementWarning(use: ParameterRow["use"], read: string) {
  if (use === "repeat")
    return {
      severity: "warning" as const,
      code: "TSV011",
      message:
        `A repeat count must be a whole number (integer) of at least 0, but ${MAYBE_NULL(read)} ` +
        `Keep the value in a new variable, as in 'let value2 = ${read}', and check it, as in ` +
        `'if value2 != null { repeat value2 {} }', or ${NULL_FIX(read)}${ELEMENT}`,
    };
  return {
    severity: "warning" as const,
    code: "TSV041",
    message:
      `'n' is declared as a whole number (integer), but ${MAYBE_NULL(read)} ` +
      `Keep the value in a new variable and check that it is not null first, or ${NULL_FIX(read)}${ELEMENT}`,
  };
}

/** Today's error at the same read. */
function nullError(use: ParameterRow["use"], element: boolean) {
  const fix = element
    ? "Keep it in a variable and check it first, as in: if value != null { ... }, or give a fallback: value otherwise 0"
    : "Check it first: if value != null { ... }, or give a fallback: value otherwise 0";
  if (use === "written store")
    return {
      code: "TSV041",
      message: `'n' is declared as integer, so it cannot start as a whole number (integer) or null. ${fix}`,
    };
  return {
    code: "TSV011",
    message: element
      ? `This value must be checked for null before it is used here. ${fix}`
      : `'value' must be checked for null before it is used here: its type is 'integer?' (line 1). ${fix}`,
  };
}

/**
 * Written parameter forms x calls narrower than the written type x uses in the body (#2806): a
 * spelled form's read is answered by its written type, whatever the calls give, so a scalar's is the route rule's
 * error, as today's (#2888), and a list element's the route's warning with its check and fix; an open form's read (an
 * `object`'s member, an untyped `list`'s element) is answered by the calls, as today, which pins the limit of the rule.
 */
export const PARAMETER_ROWS: readonly ParameterRow[] = (
  [
    ["integer?", "value: integer?", "value", ["inspect(11)"], "spelled"],
    [
      "integer? with a default",
      "value: integer? = 2",
      "value",
      ["inspect(11)", "inspect()"],
      "spelled",
    ],
    ["a list[integer?] element", "value: list[integer?]", "value[0]", ["inspect([11])"], "element"],
    ["an object's member", "value: object", "value.n", ["inspect({n: 11})"], "open"],
    ["an untyped list's element", "value: list", "value[0]", ["inspect([11])"], "open"],
  ] as const
).flatMap(([form, parameter, read, calls, spelled]) =>
  calls.flatMap((call) =>
    (["repeat", "written store"] as const).map((use) => {
      const body = use === "repeat" ? `repeat ${read} {}` : `let n: integer = ${read}\n  say n`;
      return {
        form,
        transfer: call,
        use,
        source: `function inspect(${parameter}) {\n  ${body}\n}\n${call}\nexit\n`,
        read,
        route:
          spelled === "spelled"
            ? nullRouteError(use, read)
            : spelled === "element"
              ? elementWarning(use, read)
              : ("today" as const),
        today: spelled === "open" ? null : nullError(use, spelled === "element"),
      };
    }),
  ),
);

/** A use in a function's body whose diagnostic the route takes from the function's transfers, or a spelled control. */
export interface DerivedRow {
  readonly form: string;
  readonly use: string;
  readonly source: string;
  /** The decline's reason; `null` for a control the route publishes. */
  readonly declined: string | null;
  /** A published control's diagnostics, `code:severity`, in the route's order. */
  readonly published: readonly string[];
}

/**
 * A diagnostic that depends on an answer taken from a function's transfers (an untyped parameter, a copy of one, the
 * part a written type leaves open): over all calls where that answer stands in (#2768), else declined. Forms x {read,
 * store} x {an error, a warning}; a present member of an `object` takes any store with no diagnostic, so its stores use
 * an absent one, V30's compile error (ADR 0021 rule 1.4).
 */
export const DERIVED_ROWS: readonly DerivedRow[] = (
  [
    // [form, parameter, before, read, store target, wrap, answers: [read error, read warning, store error, store
    // warning], each a decline's reason or the published `code:severity`]
    [
      "untyped",
      "v",
      "",
      "v.n",
      "v.n",
      "{n: X}",
      [["TSV011:error"], UNTYPED_PLACE, ["TSV041:error"], UNTYPED_PLACE],
    ],
    [
      "a copy of an untyped one",
      "v",
      "let c = v\n  ",
      "c.n",
      "c.n",
      "{n: X}",
      [["TSV011:error"], UNTYPED_PLACE, ["TSV041:error"], DERIVED],
    ],
    [
      "an object's member",
      "v: object",
      "",
      "v.n",
      "v.m",
      "{n: X}",
      [["TSV011:error"], ["TSV011:warning"], ["TSV043:error"], ["TSV043:error"]],
    ],
    [
      "a copy of an object",
      "v: object",
      "let c = v\n  ",
      "c.n",
      "c.m",
      "{n: X}",
      [["TSV011:error"], ["TSV011:warning"], ["TSV043:error"], ["TSV043:error"]],
    ],
    [
      "a list's element",
      "v: list",
      "",
      "v[0]",
      "v[0]",
      "[X]",
      // (a store into an element of a written `list` takes any value: published, with no diagnostic, as today)
      [["TSV011:error"], ["TSV011:warning"], [], []],
    ],
  ] as const
).flatMap(([form, parameter, before, read, target, wrap, answers]) =>
  (
    [
      ["read, an error", '"a"', `repeat ${read} {}`],
      ["read, a warning", "hostValue", `repeat ${read} {}`],
      ["store, an error", "1", `${target} = "s"`],
      ["store, a warning", "1", `${target} = hostValue`],
    ] as const
  ).map(([use, value, body], at) => {
    const answer = answers[at]!;
    return {
      form,
      use,
      source: `function f(${parameter}) {\n  ${before}${body}\n}\nf(${wrap.replace("X", value)})\nexit\n`,
      declined: typeof answer === "string" ? answer : null,
      published: typeof answer === "string" ? [] : answer,
    };
  }),
);

/** The same uses on a part a written type spells: published, error or warning (`PARAMETER_ROWS`, rule C, W). */
export const SPELLED_CONTROLS: readonly DerivedRow[] = (
  [
    ["read, an error", "v: string", "repeat v {}", '"a"', ["TSV011:error"]],
    // (the argument's warning beside the read's error: its written type lets the null in, #2888)
    [
      "read, an error beside a warning",
      "v: integer?",
      "repeat v {}",
      "hostValue",
      ["TSV011:error", "TSV041:warning"],
    ],
    ["store, an error", "v: integer", 'v = "s"', "1", ["TSV041:error"]],
    ["store, a warning", "v: integer", "v = hostValue", "1", ["TSV041:warning"]],
  ] as const
).map(([use, parameter, body, value, published]) => ({
  form: parameter,
  use,
  source: `function f(${parameter}) {\n  ${body}\n}\nf(${value})\nexit\n`,
  declined: null,
  published,
}));
