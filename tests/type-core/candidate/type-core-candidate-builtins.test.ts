// The built-in calls the type checker's route takes beside the conversions and the kinded ones (#3702, #3703, #3264):
// each other callee of `SLICE_BUILTINS` and `toJson(value, files: false)`, each row's one answer, V30's, stated before
// the compiler runs (#6372). A row runs where it is today's answer; one the route refuses, or where V30 gives a
// diagnostic its script's subject is and today does not, is held under its issue with V30's answer (`HOLDS`).

import assert from "node:assert/strict";
import baseTest from "node:test";

import {
  KINDED_NUMBER_FUNCTIONS,
  SLICE_BUILTINS,
} from "../../../src/type-inference/core/slice-builtins.js";
import { sampled } from "../../helpers/sweep.js";
import {
  answerDifferences,
  routed,
  sitedIn,
  type OneAnswer,
  type Routed,
} from "../../helpers/type-core/one-answer.js";
import { plannedStores, runGlobals } from "../../helpers/type-core-route.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

type Kind =
  | "integer"
  | "number"
  | "boolean"
  | "text"
  | "null"
  | "list"
  | "range"
  | "duration"
  | "angle"
  | "date"
  | "time"
  | "datetime"
  | "absolute"
  | "outside"
  | "optional";

/** The argument values, each with its kind, ordered so that a sample visits a misfit and outside data. */
const VALUES: readonly (readonly [string, Kind])[] = [
  ["3", "integer"],
  ["2.5", "number"],
  ["true", "boolean"],
  ["null", "null"],
  ['"t"', "text"],
  ["[1]", "list"],
  ["2 s", "duration"],
  ["hostValue", "outside"],
  ["30 deg", "angle"],
  ["1..=6", "range"],
  ["getDate()", "date"],
  ["m", "optional"],
];
const PRELUDE =
  "let m: integer? = 3\nif hostValue is boolean { m = null }\nlet k = -1\nlet x = 2.5\nlet xs = [1, 2]\n";

/**
 * The rows held under an issue, by what holds them: the route's refusal of a call's shape or of an argument, where V30
 * gives an error or a plan; a comparison with `null` that V30 §13 warns is always false, the subject of its place; a
 * `number` at a whole-number place, an error by V30 §12 also where it holds a whole number (ruling 103007), by how it
 * reaches the place; a `fromBase64` result where text does not fit and its `default:` is outside data.
 */
const HOLDS = {
  call: {
    issue: 5697,
    title:
      "a built-in call of a shape V30 calls wrong is V30's error, where the route refuses the call",
  },
  argument: {
    issue: 5691,
    title:
      "a built-in argument V30 calls wrong or checks when the script runs is V30's answer, where the route refuses the argument",
  },
  comparison: {
    issue: 5711,
    title:
      "a built-in call's result that is never null, compared with null, is V30's TSV046 warning",
  },
  bound: {
    issue: 6775,
    title:
      "an operation on a written number that holds a whole value, at a drawn range's or a loop's bound, is V30's TSV010 error",
  },
  boundElement: {
    issue: 6552,
    title: "a number element of a list at a drawn range's or a loop's bound is V30's TSV010 error",
  },
  boundFallback: {
    issue: 6654,
    title:
      "a fallback over a number that may be null, at a drawn range's or a loop's bound, is V30's TSV010 error",
  },
  decimals: {
    issue: 6654,
    title:
      "a number at round's decimals: is V30's TSV043 error, also where it may hold a whole number",
  },
  fallbackStore: {
    issue: 6640,
    title:
      "a fromBase64 result with a default from outside, stored where text does not fit, is V30's TSV041 error",
  },
  fallbackCondition: {
    issue: 6640,
    title:
      "a fromBase64 result with a default from outside, read as a condition, is V30's TSV043 error",
  },
} as const;
type Hold = keyof typeof HOLDS;

/** An argument's slot: the kinds it takes (V30 §4, §6, §13); `fallback`, `fromBase64`'s `default:`, takes text or `null`. */
type Slot =
  | "number"
  | "angle"
  | "decimals"
  | "text"
  | "shown"
  | "json"
  | "default"
  | "range"
  | "base64"
  | "fallback";

/**
 * Whether a value of `kind` at `slot` is a known misfit: V30's error at the argument. Outside data is checked as the
 * script runs, with a warning (`WARNED`).
 */
function misfit(slot: Slot, kind: Kind): boolean {
  if (kind === "outside") return false;
  switch (slot) {
    case "number":
      return kind !== "integer" && kind !== "number";
    case "decimals":
      return kind !== "integer";
    case "angle":
      return kind !== "angle";
    case "text":
    case "base64":
      return kind !== "text";
    case "default":
      return kind !== "text" && kind !== "null";
    case "range":
      return kind !== "range";
    case "shown":
      return kind === "list" || kind === "range";
    case "fallback":
    case "json":
      return false;
  }
}

/**
 * The code V30 §13's warning has at outside data in each slot, `null` where no value stops the run: `toJson` takes each,
 * and `fromBase64` gives its `default:`.
 */
const WARNED: Readonly<Record<Slot, string | null>> = {
  number: "TSV078",
  angle: "TSV078",
  decimals: "TSV043",
  text: "TSV078",
  shown: "TSV078",
  json: null,
  default: "TSV078",
  range: "TSV078",
  base64: null,
  fallback: "TSV041",
};

/** A form's argument: its callee, slot, value and kind, and its offset in the form's text. */
interface Argument {
  readonly callee: string;
  readonly slot: Slot;
  readonly value: string;
  readonly kind: Kind;
  readonly offset: number;
}
/**
 * A form: its text and result kind, and its argument or, for a written form, V30's errors at its parts (each the part's
 * last occurrence in the text), held where the route refuses it, by its shape or its argument; or a range bound from
 * outside, or another part, which V30 warns at with `outside`'s code.
 */
interface Form {
  readonly text: string;
  readonly result: Kind;
  readonly argument?: Argument;
  readonly errors?: readonly (readonly [code: string, part: string])[];
  readonly held?: "call" | "argument";
  readonly outside?: readonly [code: string, part: string];
}

const withArgument =
  (callee: string, slot: Slot, result: Kind, before: string, after = ")") =>
  ([value, kind]: readonly [string, Kind]): Form => ({
    text: `${before}${value}${after}`,
    result,
    argument: { callee, slot, value, kind, offset: before.length },
  });
const NUMBER_RESULTS: readonly (readonly [string, Slot, Kind])[] = [
  ["round", "number", "integer"],
  ["floor", "number", "integer"],
  ["ceil", "number", "integer"],
  ["sqrt", "number", "number"],
  ["ln", "number", "number"],
  ["chance", "number", "boolean"],
  ["sin", "angle", "number"],
  ["cos", "angle", "number"],
];

/** Each callee's forms over `values`. */
const argumentForms = (values: readonly (readonly [string, Kind])[]): Form[] =>
  values.flatMap((value) =>
    [
      ...NUMBER_RESULTS.map(([callee, slot, result]) =>
        withArgument(callee, slot, result, `${callee}(`),
      ),
      withArgument("toString", "shown", "text", "toString("),
      withArgument("toBase64", "text", "text", "toBase64("),
      withArgument("toJson", "json", "text", "toJson("),
      withArgument("toJson", "json", "text", "toJson(", ", files: false)"),
      withArgument("round", "number", "number", "round(", ", decimals: 1)"),
      withArgument("randomNormal", "number", "number", "randomNormal(", ", 1)"),
      withArgument("randomNormal", "number", "number", "randomNormal(0, "),
      // (`pow` of a fractional exponent or a fractional base: a `number` on both, #2724 apart)
      withArgument("pow", "number", "number", "pow(", ", 0.5)"),
      withArgument("pow", "number", "number", "pow(2.5, "),
      withArgument("round", "decimals", "number", "round(2.5, decimals: "),
      withArgument("toString", "default", "text", "toString(hostValue, default: "),
      withArgument("randomInteger", "range", "integer", "randomInteger("),
      withArgument("fromBase64", "base64", "text", "fromBase64(", ', default: "")'),
      withArgument("fromBase64", "fallback", "text", 'fromBase64("dA==", default: '),
    ].map((form) => form(value)),
  );

/** A known argument V30 calls wrong, which the route refuses. */
const known = (text: string, result: Kind, part: string, code = "TSV043"): Form => ({
  text,
  result,
  errors: [[code, part]],
  held: "argument",
});
/** A written form whose argument is of a kind its slot does not take: V30's error, which the route gives (#3971). */
const misfitting = (text: string, result: Kind, part: string): Form => ({
  text,
  result,
  errors: [["TSV043", part]],
});
/** A shape V30 calls wrong (V30 §13: another number of arguments, other named arguments), which the route refuses. */
const shape = (text: string, result: Kind, errors: NonNullable<Form["errors"]>): Form => ({
  text,
  result,
  errors,
  held: "call",
});
/** A bound of `randomInteger`'s range that may not be whole: V30 §12's error at the bound. */
const wholeBound = (text: string, part: string): Form => ({
  text,
  result: "integer",
  errors: [["TSV010", part]],
});

/** The written forms: clock reads, shapes V30 calls wrong, known values a domain refuses, kinds through variables. */
const WRITTEN_FORMS: readonly Form[] = [
  { text: "random()", result: "number" },
  { text: "getDate()", result: "date" },
  { text: "getTime()", result: "time" },
  { text: "getDateTime()", result: "datetime" },
  { text: "getAbsoluteDateTime()", result: "absolute" },
  shape("round()", "integer", [["TSV020", "round()"]]),
  shape("round(1, 2)", "integer", [["TSV020", "round(1, 2)"]]),
  shape("random(1)", "number", [["TSV020", "random(1)"]]),
  shape("getDate(1)", "date", [["TSV020", "1"]]),
  shape("round(2.5, places: 1)", "integer", [["TSV022", "places"]]),
  shape("getDate(round())", "date", [
    ["TSV020", "round()"],
    ["TSV020", "round()"],
  ]),
  known("sqrt(-1)", "number", "-1"),
  known("sqrt(k)", "number", "k"),
  known("sqrt(1 - 2)", "number", "1 - 2"),
  known("ln(0)", "number", "0"),
  known("chance(150)", "boolean", "150"),
  known("chance(k)", "boolean", "k"),
  known("round(2.5, decimals: -1)", "number", "-1"),
  known("round(2.5, decimals: 1.5)", "number", "1.5"),
  known("round(2.5, decimals: k)", "number", "k"),
  { ...known("round(hostValue, decimals: -1)", "number", "-1"), outside: ["TSV078", "hostValue"] },
  known("round(2.5, decimals: x)", "number", "x"),
  known("randomNormal(0, -1)", "number", "-1"),
  known("randomNormal(hostValue, -1)", "number", "-1"),
  known("pow(0, -1)", "number", "pow(0, -1)"),
  known("pow(k, 0.5)", "number", "pow(k, 0.5)"),
  // (a result too large to represent)
  known("pow(10, 400)", "number", "pow(10, 400)"),
  known("pow(x, 1000)", "number", "pow(x, 1000)"),
  misfitting("sin(90)", "number", "90"),
  misfitting("toString(xs)", "text", "xs"),
  misfitting("toString(1..=3)", "text", "1..=3"),
  misfitting('toString(round("x"))', "text", '"x"'),
  { text: "sqrt(xs.length)", result: "number" },
  { text: "sin(90 deg)", result: "number" },
  { text: "cos(30 deg)", result: "number" },
  { text: 'toString(3, default: "")', result: "text" },
  { text: "round(x)", result: "integer" },
  { text: "floor(x / 2)", result: "integer" },
  { text: "toString(getDate())", result: "text" },
  shape("randomInteger()", "integer", [["TSV020", "randomInteger()"]]),
  shape("randomInteger(1, 6)", "integer", [["TSV020", "randomInteger(1, 6)"]]),
  shape('fromBase64("dA==")', "text", [["TSV020", 'fromBase64("dA==")']]),
  shape("pow(2)", "number", [["TSV020", "pow(2)"]]),
  shape("pow(2, exponent: 3)", "number", [
    ["TSV022", "exponent"],
    ["TSV020", "pow(2, exponent: 3)"],
  ]),
  known("randomInteger(6..=1)", "integer", "6..=1", "TSV010"),
  known("randomInteger((6..=1))", "integer", "6..=1", "TSV010"),
  known("randomInteger(1..1)", "integer", "1..1", "TSV010"),
  known("randomInteger(k..=-3)", "integer", "k..=-3", "TSV010"),
  wholeBound("randomInteger(1.5..=3)", "1.5"),
  wholeBound("randomInteger(1..=x)", "x"),
  wholeBound("randomInteger(x..=3)", "x"),
  wholeBound("randomInteger((1..=x))", "x"),
  // (`m` may be null at a bound: V30 §13's null check, an error)
  wholeBound("randomInteger(1..=m)", "m"),
  { text: "randomInteger(1..=hostValue)", result: "integer", outside: ["TSV010", "hostValue"] },
  { text: "randomInteger(0..xs.length)", result: "integer" },
  { text: "randomInteger(1..=floor(x))", result: "integer" },
  // the rest of `SLICE_BUILTINS`, each called as V30 §4 and §13 take it, with its result's kind
  { text: "sign(3)", result: "integer" },
  { text: "exp(1)", result: "number" },
  { text: "log10(10)", result: "number" },
  { text: "tan(30 deg)", result: "number" },
  { text: "asin(0.5)", result: "angle" },
  { text: "acos(0.5)", result: "angle" },
  { text: "atan(1)", result: "angle" },
  { text: "atan2(1, 2)", result: "angle" },
  { text: "toDeg(1.5 rad)", result: "number" },
  { text: "toRad(90 deg)", result: "number" },
  { text: "randomBeta(2, 3)", result: "number" },
  { text: "randomPert(1, 2, 3)", result: "number" },
];

/** The forms the sweep crosses with the places. */
const FORMS: readonly Form[] = [...argumentForms(sampled(VALUES)), ...WRITTEN_FORMS];

/** A place a call's result is used in: its text around the call, and what it takes. */
interface Place {
  readonly before: string;
  readonly after: string;
  readonly store?: "integer" | "text" | "date";
  readonly condition?: true;
  readonly compared?: true;
  readonly said?: true;
  readonly interpolated?: true;
}
const PLACES: readonly Place[] = [
  { before: "let r = ", after: "" },
  { before: "let r: integer = ", after: "", store: "integer" },
  { before: "let r = ", after: " == null", compared: true },
  { before: "let r: string = ", after: "", store: "text" },
  { before: "let r: date = ", after: "", store: "date" },
  { before: "if ", after: ' { say "y" }', condition: true },
  { before: "say ", after: "", said: true },
  { before: 'say "v ${', after: '}"', interpolated: true },
];

/**
 * Whether the sweep crosses `form` with `place`: a `fromBase64` whose `default:` is a known kind but text is left out
 * at a place that reads its result's kind; the witnesses hold two of its typed stores.
 */
const crosses = (form: Form, place: Place): boolean =>
  form.argument?.slot !== "fallback" ||
  form.argument.kind === "text" ||
  form.argument.kind === "outside" ||
  !(place.store !== undefined || place.condition || place.compared);

/**
 * Whether the route gives V30's error at a misfit argument itself (#3971): a number's, an angle's or a shown value's
 * slot, every value of a known kind it does not take; it refuses a possibly `null` one and the other slots' misfits.
 */
const routeErrs = ({ slot, kind }: Argument): boolean =>
  (slot === "number" || slot === "angle" || slot === "shown") && kind !== "optional";

/** A place's text around the call, `…` for the call. */
const around = (place: Place): string => `${place.before}…${place.after}`;

/** A row: its source, its one answer, V30's, and where the route does not give it yet, what holds it. */
interface Row {
  readonly source: string;
  readonly answer: OneAnswer;
  readonly hold?: Hold;
}

/** A generated row, its answer built from the form and the place alone, each diagnostic at its start (V30 §4, §13). */
function generated(form: Form, place: Place): Row {
  const statement = `${place.before}${form.text}${place.after}`;
  const start = PRELUDE.length + place.before.length;
  const at = (part: string): number => start + form.text.lastIndexOf(part);
  const items: (readonly [offset: number, line: string])[] = [];
  const add = (severity: string, code: string, offset: number): void => {
    items.push([offset, `${severity} ${code}@${offset}`]);
  };
  let hold: Hold | undefined = form.held;
  for (const [code, part] of form.errors ?? []) add("error", code, at(part));
  if (form.outside !== undefined) add("warning", form.outside[0], at(form.outside[1]));
  const { argument } = form;
  // (a `fromBase64` default from outside is checked as the script runs, and its result is text, V30 §13, §18; today
  // warns where V30 errs; a `default: null` makes a conversion's result optional, V30 §18, and the route refuses it)
  const outsideFallback = argument?.slot === "fallback" && argument.kind === "outside";
  const nullDefault = argument?.slot === "default" && argument.kind === "null";
  if (argument !== undefined) {
    const offset = start + argument.offset;
    if (argument.slot === "json" && argument.kind === "range") add("error", "TSV043", offset);
    else if (nullDefault) hold = "argument";
    else if (argument.slot === "fallback" && argument.kind !== "text" && !outsideFallback) {
      // (V30 §13: text or `null`, or a value of another type only where a written union holds both; the route refuses
      // any other default, and a range at `${…}` cannot be shown)
      if (argument.kind !== "null") add("error", "TSV041", offset);
      if (place.interpolated && argument.kind === "range") add("error", "TSV043", start);
      hold = "argument";
    } else if (misfit(argument.slot, argument.kind)) {
      add("error", "TSV043", offset);
      if (!routeErrs(argument)) hold = "argument";
    } else if (argument.kind === "outside") {
      const code = WARNED[argument.slot];
      if (code !== null) add("warning", code, offset);
    }
  }
  const { result } = form;
  if (place.store !== undefined) {
    if (place.store !== result || nullDefault) {
      add("error", "TSV041", start);
      if (outsideFallback) hold ??= "fallbackStore";
    } else if (outsideFallback) add("warning", "TSV041", start);
  }
  if (place.condition && result !== "boolean") {
    add("error", "TSV043", start);
    if (outsideFallback) hold ??= "fallbackCondition";
  }
  if (place.compared && !outsideFallback && !nullDefault) {
    add("warning", "TSV046", start);
    hold ??= "comparison";
  }
  if (place.interpolated && outsideFallback) add("warning", "TSV042", start);
  const diagnostics = items.toSorted(([a], [b]) => a - b).map(([, line]) => line);
  return {
    source: `${PRELUDE}${statement}\nexit\n`,
    answer: { plan: !diagnostics.some((line) => line.startsWith("error ")), diagnostics },
    ...(hold === undefined ? {} : { hold }),
  };
}

/** A witness row: its source (`exit` follows) and its answer as `sitedIn` reads it, in the compiler's order. */
interface Witness {
  readonly source: string;
  readonly answer: readonly string[];
  readonly hold?: Hold;
  /** its run with `hostValue` 2 stops at this text */
  readonly stops?: string;
  /** its plan's checked stores, as target, value and type, and its run with each `hostValue`: what it says, or the code
   * and text it stops at */
  readonly played?: {
    readonly stores: readonly string[];
    readonly runs: readonly (readonly [host: number | string, ran: string])[];
  };
}

/**
 * The bound forms of a `number` place (#3719, where the route judges the values that reach them): an operation, a
 * copy, a list element, a fallback, and parentheses, where the error is at the place inside them.
 */
const BOUND_FORMS: readonly Witness[] = [
  {
    source: "let n: number = 2\nlet r = randomInteger(1..=n - 1)",
    answer: ["error TSV010 «n - 1»"],
    hold: "bound",
  },
  {
    source: "let n: number = 2\nlet r = randomInteger(-n..=9)",
    answer: ["error TSV010 «-n»"],
    hold: "bound",
  },
  {
    source: "let n: number = 2\nlet c = n\nlet r = randomInteger(1..=c - 1)",
    answer: ["error TSV010 «c - 1»"],
    hold: "bound",
  },
  { source: "let n: number = 2\nlet r = randomInteger(1..=(n))", answer: ["error TSV010 («n»)"] },
  {
    source: "let xs = [2, 2.5]\nlet r = randomInteger(1..=xs[0])",
    answer: ["error TSV010 «xs[0]»"],
    hold: "boundElement",
  },
  {
    source:
      "let n: number? = 2\nif hostValue is boolean { n = null }\nlet r = randomInteger(1..=(n otherwise 3))",
    answer: ["error TSV010 «(n otherwise 3)»"],
    hold: "boundFallback",
  },
  {
    source: "let n: number? = 2\nlet r = randomInteger(1..=(n otherwise 3))",
    answer: ["error TSV010 «(n otherwise 3)»", "warning TSV062 «otherwise 3»"],
    hold: "bound",
  },
];

/** A bound form's row with a `for` loop over its range in place of the draw: the same answer. */
const inLoop = (row: Witness): Witness => ({
  ...row,
  source: row.source.replace(/let r = randomInteger\((.*)\)$/u, 'for i in $1 { say "x" }'),
});

/**
 * A row where a copy of `p`, a `pow` result, decides a place after `p`'s `integer` test (#3844): the place is an
 * `integer`, so a later store of outside data into `target` is checked `integer` and stops the run on 2.5.
 */
function testedCopy(body: string, target: string): Witness {
  return {
    source: `let p = pow(3, 2)\n${body}`,
    answer: ["warning TSV041 «hostValue»"],
    played: {
      stores: [`${target.replace(/\[.*\]$/u, "[…]")} hostValue integer`],
      runs: [[2.5, "TSR058 hostValue"]],
    },
  };
}

/**
 * Rows of their own: narrowing, contextual JSON and an author's identity function, written places fed from outside,
 * the whole-number forms at `decimals:` and at a drawn range's bounds, `fromBase64`'s defaults at a typed store, nested
 * shapes, `pow`'s `number`, and a witness of each answer the CI's sample does not visit.
 */
/**
 * A division of outside data (`hostValue`) at a number function's value: the core's warning, and one at the quotient,
 * which may be a duration, checked as it runs (V30 §12).
 */
const DIVIDES: Witness = {
  source: "let r = round(hostValue / 60)",
  answer: ["warning TSV043 «hostValue»", "warning TSV078 «hostValue / 60»"],
};

const WITNESSES: readonly Witness[] = [
  // a known value narrowed: the block never runs (V30 §13 also warns of the test the compiler proves false: #5711)
  {
    source: "let n: number = -1.5\nif n is integer { let r = sqrt(n) }",
    answer: ["warning TSV065 let r = sqrt(n)"],
  },
  {
    source: "let n: number = -1.5\nif n < 0 { let r = sqrt(n) }",
    answer: ["error TSV043 «n»)"],
    hold: "argument",
  },
  // (a parse lands in its written place's type, and takes its default where the text does not fit: ADR 0021 rule 2.6)
  {
    source: 'let n: integer = fromJson("-0.5", default: 1, files: false)\nlet r = sqrt(n)',
    answer: [],
  },
  // a parameter typed by its call (ADR 0021 rule 1.5)
  {
    source: "function pass(v) {\n  return v\n}\nlet r = sqrt(pass(-1))",
    answer: ["error TSV043 «pass(-1)»"],
    hold: "argument",
  },
  {
    source: "function pass(v) {\n  return v\n}\nlet r = toBase64(pass(3))",
    answer: ["error TSV043 «pass(3)»"],
    hold: "argument",
  },
  // outside data through a written place of a kind the argument does not take: the store's warning, V30's error at the
  // argument; through an untyped place or a call, the argument's check as the script runs
  {
    source: "let n: string = hostValue\nlet r = sqrt(n)",
    answer: ["warning TSV041 «hostValue»", "error TSV043 «n»)"],
  },
  {
    source: "let n: string = hostValue\nlet r = round(2.5, decimals: n)",
    answer: ["warning TSV041 «hostValue»", "error TSV043 «n»)"],
    hold: "argument",
  },
  {
    source: "let n: number = hostValue\nlet r = sin(n)",
    answer: ["warning TSV041 «hostValue»", "error TSV043 «n»)"],
    hold: "argument",
  },
  {
    source: "let n: list[integer] = hostValue\nlet r = toString(n)",
    // (#6358: a second warning at the same store)
    answer: ["warning TSV041 «hostValue»", "warning TSV041 «hostValue»", "error TSV043 «n»)"],
  },
  {
    source: "let n: integer = hostValue\nlet r = toString(hostValue, default: n)",
    answer: ["warning TSV041 = «hostValue»", "error TSV043 «n»)"],
    hold: "argument",
  },
  {
    source: "let n: integer = hostValue\nlet r = toBase64(n)",
    answer: ["warning TSV041 «hostValue»", "error TSV043 «n»)"],
    hold: "argument",
  },
  { source: "let n = hostValue\nlet r = sqrt(n)", answer: ["warning TSV078 «n»)"] },
  {
    source: "function pass(v) {\n  return v\n}\nlet r = sqrt(pass(hostValue))",
    answer: ["warning TSV078 «hostValue»"],
  },
  {
    source: "let n: number? = 2\nif hostValue is boolean { n = null }\nlet r = sqrt(n)",
    answer: ["error TSV043 «n»)"],
    hold: "argument",
  },
  { source: 'let s: string? = "a"\nlet r = toBase64(s)', answer: [] },
  // an optional place that holds a value on every way
  { source: "let n: number? = 2\nlet r = sqrt(n)", answer: [] },
  // an unknown that is no plain outside data, with no place: checked as the script runs (V30 §13)
  {
    source: 'let r = sqrt(fromJson("1", default: null))',
    answer: ['warning TSV043 «fromJson("1", default: null)»'],
    hold: "argument",
  },
  // a parameter without a written type read through a copy, and a division of outside data, at a number function's
  // value: each value is checked as the script runs (#3728)
  {
    source: "function f(m) {\n  let n = m\n  return round(n)\n}\nlet a = f(2)\nlet b = f(2.5)",
    answer: [],
  },
  DIVIDES,
  // a written place fed from outside, read where its type cannot be used: its store is checked, so the read is that
  // type (#4452), and the use errs
  {
    source: "let n: range = hostValue\nlet r = toJson(n)",
    answer: ["warning TSV041 «hostValue»", "error TSV043 «n»)"],
  },
  {
    source: "let n: range = hostValue\nlet r = toJson(n, files: false)",
    answer: ["warning TSV041 «hostValue»", "error TSV043 «n»,"],
  },
  {
    source: "let n: range = hostValue\nlet r = toJson((n))",
    answer: ["warning TSV041 «hostValue»", "error TSV043 «n»)"],
  },
  {
    source: "let n: range = hostValue\nlet c = n\nlet r = toJson(c)",
    answer: ["warning TSV041 «hostValue»", "error TSV043 «c»)"],
  },
  {
    source: "let n: range = hostValue\nif n < 0 { let r = toJson(n, files: false) }",
    // (the read in the branch warns where the comparison errs: #6398)
    answer: ["warning TSV041 «hostValue»", "error TSV043 «n» <", "warning TSV043 «n»,"],
  },
  // `decimals:` is a whole-number place (V30 §12): a `number` there is an error, a copy of one too
  {
    source: "let n: number = hostValue\nlet c = n\nlet r = round(2.5, decimals: c)",
    answer: ["warning TSV041 «hostValue»", "error TSV043 «c»)"],
  },
  {
    source: "let xs: list[number] = [2]\nlet r = round(2.5, decimals: xs.get(0, default: 3))",
    answer: ["error TSV043 «xs.get(0, default: 3)»"],
  },
  {
    source: 'let n: number = askNumber("n")\nlet r = round(2.5, decimals: n)',
    answer: ["error TSV043 «n»)"],
  },
  {
    source: 'let n: number = askNumber("n")\nif n is integer { let r = round(2.5, decimals: n) }',
    answer: [],
  },
  { source: "let r = round(2.5, decimals: 2.0)", answer: ["error TSV043 «2.0»"] },
  { source: "let n = 2\nlet r = round(2.5, decimals: n)\nn = 2.5", answer: ["error TSV043 «n»)"] },
  { source: "let n: number = 2\nlet r = round(2.5, decimals: n)", answer: ["error TSV043 «n»)"] },
  { source: "let n: number = 2\nlet r = round(2.5, decimals: (n))", answer: ["error TSV043 «n»)"] },
  { source: 'let r = round(2.5, decimals: askInteger("n"))', answer: [] },
  {
    source: "let xs = [2, 2.5]\nlet r = round(2.5, decimals: xs[0])",
    answer: ["error TSV043 «xs[0]»"],
    hold: "decimals",
  },
  {
    source:
      "let n: number? = 2\nif hostValue is boolean { n = null }\nlet r = round(2.5, decimals: (n otherwise 3))",
    answer: ["error TSV043 «n otherwise 3»"],
    hold: "decimals",
  },
  // a whole-number error at a bound comes before the range's emptiness
  { source: "let n: number = 3\nlet r = randomInteger(n..=1)", answer: ["error TSV010 «n»..="] },
  { source: "let n: number = 3\nlet r = randomInteger((n)..=1)", answer: ["error TSV010 («n»)"] },
  {
    source:
      "let xs = [0, 0.5]\nlet r = randomInteger(floor(round(6, decimals: xs.get(0, default: 0)))..=1)",
    answer: [
      "error TSV010 «floor(round(6, decimals: xs.get(0, default: 0)))..=1»",
      "error TSV043 «xs.get(0, default: 0)»",
    ],
    hold: "argument",
  },
  {
    source: 'let r = randomInteger(toInteger("6", default: hostValue)..=1)',
    answer: ['error TSV010 «toInteger("6", default: hostValue)..=1»'],
    hold: "argument",
  },
  ...BOUND_FORMS,
  ...BOUND_FORMS.map(inLoop),
  { source: "let n: number = 0\nlet r = randomInteger(1..=n)", answer: ["error TSV010 «n»)"] },
  { source: "let r = randomInteger(6..=6)", answer: [] },
  // a range at another callee has no range-bound use
  { source: "function f(v) {\n  return 1\n}\nlet x = 2.5\nlet r = f(1..=x)", answer: [] },
  // `fromBase64`'s defaults at a typed store, which the sweep leaves to these rows (`crosses`): V30 §13
  {
    source: 'let r: string = fromBase64("dA==", default: 0)',
    answer: ["error TSV041 «0»)"],
    hold: "argument",
  },
  { source: 'let r: string? = fromBase64("dA==", default: null)', answer: [], hold: "argument" },
  // a default from outside that is not text, used: the plan stops at it (V30 §13)
  {
    source: 'say fromBase64("@@", default: hostValue)',
    answer: ["warning TSV041 «hostValue»"],
    stops: "hostValue",
  },
  // (its result is text, so an integer place errs: a sample reaches no store place)
  {
    source: 'let r: integer = fromBase64("dA==", default: hostValue)',
    answer: ['error TSV041 «fromBase64("dA==", default: hostValue)»', "warning TSV041 «hostValue»"],
    hold: "fallbackStore",
  },
  // nested shapes
  {
    source: 'if getDate(1) {\n  say "y"\n}',
    answer: ["error TSV043 «getDate(1)»", "error TSV020 getDate(«1»)"],
    hold: "call",
  },
  {
    source: "let r = toString(getDate(round()))",
    answer: ["error TSV020 «round()»", "error TSV020 «round()»"],
    hold: "call",
  },
  { source: "let r = sin(90)", answer: ["error TSV043 «90»"] },
  { source: "let r = cos(30 deg)", answer: [] },
  {
    source: "let r = round(hostValue, decimals: -1)",
    answer: ["warning TSV078 «hostValue»", "error TSV043 «-1»"],
    hold: "argument",
  },
  // answers the CI's sample does not visit: outside data at `${…}`, a typed store of a misfit
  {
    source: 'say "v ${ fromBase64("@@", default: (hostValue)) }"',
    answer: ['warning TSV042 «fromBase64("@@"»', "warning TSV041 «hostValue»"],
  },
  { source: "let r: date = toString(3)", answer: ["error TSV041 «toString(3)»"] },
  { source: "let r: integer = sqrt(4)", answer: ["error TSV041 «sqrt(4)»"] },
  // the error at a parenthesised operand is inside the parentheses
  { source: "let r = toJson((1..=2), files: false)", answer: ["error TSV043 «1..=2»"] },
  // `pow` always gives a `number` (V30 §13)
  { source: "let r: integer = pow(2, 3)", answer: ["error TSV041 «pow(2, 3)»"] },
  { source: 'repeat pow(2, 3) { say "x" }', answer: ["error TSV011 «pow(2, 3)»"] },
  {
    source: "let n = 3\nlet r = randomInteger(1..=pow(2, n))",
    answer: ["error TSV010 «pow(2, n)»"],
  },
  {
    source: 'function f(p: integer) { say "${p}" }\nf(pow(3, 2))',
    answer: ["error TSV041 «pow(3, 2)»"],
  },
  {
    source: "let r: string = pow(hostValue, 2)",
    answer: ["error TSV041 «pow(hostValue, 2)»", "warning TSV078 «hostValue»"],
  },
  // (a store of a `pow` result widens its place, ADR 0021 rule 1.2: no check, the run goes on)
  {
    source: "let r = 1\nr = pow(hostValue, 2)\nsay r",
    answer: ["warning TSV078 «hostValue»"],
    played: { stores: [], runs: [[2.5, "6.25"]] },
  },
  {
    source: "let n = 2\nn = pow(n, hostValue)\nsay n",
    answer: ["warning TSV078 «hostValue»"],
    played: { stores: [], runs: [[2.5, "5.656854249492381"]] },
  },
  // (a place a `pow` result decides is a `number`: a later store of outside data owes that check)
  {
    source: "let r = pow(2, 3)\nr = hostValue\nsay r",
    answer: ["warning TSV041 «hostValue»"],
    played: {
      stores: ["r hostValue number"],
      runs: [
        [2.5, "2.5"],
        ["t", "TSR058 hostValue"],
      ],
    },
  },
  // (finite with parenthesised operands, and too small to represent)
  { source: "let r = pow((2), (1023))", answer: [] },
  { source: "let r = pow(2, -1100)", answer: [] },
  // (a `floor` before a `sqrt` leaves the `sqrt`'s known argument known)
  {
    source:
      'say floor(toInteger("0".repeat(9999998), default: 0))\nsay sqrt(toInteger("-1", default: 0))',
    answer: ['error TSV043 «toInteger("-1", default: 0)»'],
    hold: "argument",
  },
  // `testedCopy`'s: a local, a second copy, an element, a property (#3844), and the exit a test the compiler proves false
  // keeps from running (V30's code for the proved test is TSV046: #5711)
  {
    ...testedCopy("if p is not integer { exit }\nlet n = p\nn = hostValue\nsay n", "n"),
    answer: ["warning TSV041 «hostValue»", "warning TSV066 { «exit» }"],
  },
  testedCopy("if p is integer {\n  let n = p\n  n = hostValue\n  say n\n}", "n"),
  testedCopy("if p is integer {\n  let n = p\n  let m = n\n  m = hostValue\n  say m\n}", "m"),
  testedCopy("if p is integer {\n  let xs = [p]\n  xs[0] = hostValue\n  say xs[0]\n}", "xs[0]"),
  testedCopy("if p is integer {\n  let o = { a: p }\n  o.a = hostValue\n  say o.a\n}", "o.a"),
];

/** A witness row as a row: its source with `exit`, and its answer at its starts. */
function witnessed(row: Witness): Row {
  const source = `${row.source}\nexit\n`;
  const diagnostics = sitedIn(source, ...row.answer);
  return {
    source,
    answer: { plan: !diagnostics.some((line) => line.startsWith("error ")), diagnostics },
    ...(row.hold === undefined ? {} : { hold: row.hold }),
  };
}

/** Each generated row over the sampled places, and each witness row. */
function rows(): Row[] {
  return [
    ...FORMS.flatMap((form) =>
      sampled(PLACES)
        .filter((place) => crosses(form, place))
        .map((place) => generated(form, place)),
    ),
    ...WITNESSES.map(witnessed),
  ];
}

/** How each row's real answer differs from its stated one: a line per row that differs; `real` takes each source's. */
function differing(
  list: readonly Row[],
  real = new Map<string, ReturnType<typeof routed>>(),
): string[] {
  return list.flatMap(({ source, answer }) => {
    const found = routed(source);
    real.set(source, found);
    return answerDifferences(answer, found.answer).map(
      (line) => `${JSON.stringify(source)}: ${line}`,
    );
  });
}

test("each built-in call's answer is its row's, V30's, stated before the compiler runs, alike in the four modes", (t) => {
  // (`script(…)`'s answers are V30 §29's, in `type-core-candidate-labels-and-calls.test.ts`)
  const callees = [
    ...[...SLICE_BUILTINS.keys()].filter(
      (name) => !Object.hasOwn(KINDED_NUMBER_FUNCTIONS, name) && name !== "script",
    ),
    "toJson",
  ];
  assert.deepEqual(
    callees.filter((name) => !FORMS.some((form) => form.text.startsWith(`${name}(`))),
    [],
  );
  // (the rows `crosses` leaves out are exactly a `fromBase64` default of these kinds at these places)
  const cell = (form: Form, place: Place): string => `${form.text} at ${around(place)}`;
  const left = FORMS.flatMap((form) =>
    sampled(PLACES)
      .filter((place) => !crosses(form, place))
      .map((place) => cell(form, place)),
  );
  const KINDS = [
    "integer",
    "number",
    "boolean",
    "null",
    "list",
    "duration",
    "angle",
    "range",
    "date",
    "optional",
  ];
  const READING = [
    "let r: integer = …",
    "let r = … == null",
    "let r: string = …",
    "let r: date = …",
    'if … { say "y" }',
  ];
  const expected = FORMS.flatMap((form) =>
    form.argument?.callee === "fromBase64" &&
    form.argument.slot === "fallback" &&
    KINDS.includes(form.argument.kind)
      ? sampled(PLACES)
          .filter((place) => READING.includes(around(place)))
          .map((place) => cell(form, place))
      : [],
  );
  assert.deepEqual(left.sort(), expected.sort());
  const all = rows();
  const running = all.filter((row) => row.hold === undefined);
  const real = new Map<string, ReturnType<typeof routed>>();
  assert.deepEqual(differing(running, real), []);
  for (const row of WITNESSES) {
    if (row.hold !== undefined || (row.stops === undefined && row.played === undefined)) continue;
    const { source } = witnessed(row);
    for (const plan of real.get(source)!.plans) {
      if (row.stops !== undefined) {
        const start = source.indexOf(row.stops);
        assert.equal(
          runGlobals(plan, { hostValue: 2 }).failure,
          `TSR058@${start}:${start + row.stops.length}`,
          source,
        );
      }
      if (row.played === undefined) continue;
      const stores = plannedStores(plan).map((line) => {
        const [, target, from, to, type] = /^(.*) \d+:\d+ (\d+):(\d+) (.*)$/u.exec(line)!;
        return `${target} ${source.slice(Number(from), Number(to))} ${type}`;
      });
      const ran = (host: number | string): string => {
        const { failure, said } = runGlobals(plan, { hostValue: host });
        if (failure === null) return said.map((each) => each.text).join("/");
        const [code, span] = failure.split("@");
        const [from, to] = span!.split(":").map(Number);
        return `${code} ${source.slice(from, to)}`;
      };
      assert.deepEqual(
        { stores, runs: row.played.runs.map(([host]) => [host, ran(host)]) },
        row.played,
        source,
      );
    }
  }
  t.diagnostic(
    `rows: ${running.length} run, ${all.length - running.length} held (${Object.keys(HOLDS)
      .map((hold) => `${hold} ${all.filter((row) => row.hold === hold).length}`)
      .join(", ")})`,
  );
});

for (const [hold, { title }] of Object.entries(HOLDS))
  test(title, () => {
    const held = rows().filter((row) => row.hold === hold);
    assert.ok(held.length > 0);
    assert.deepEqual(differing(held), []);
  });

/**
 * Single changes to a real answer: its plan, each diagnostic's severity, code and start, a diagnostic left out, given
 * twice or swapped with the one before, one added, and a refusal in its place.
 */
function plants({ plan, diagnostics }: OneAnswer): Routed[] {
  const of = (list: readonly string[]): OneAnswer => ({ plan, diagnostics: list });
  return [
    { plan: !plan, diagnostics },
    of([...diagnostics, "warning TSV000@0"]),
    { refused: "a refusal@0" },
    ...diagnostics.flatMap((line, index) => [
      of(
        diagnostics.toSpliced(
          index,
          1,
          line.replace(/^\w+/u, (s) => (s === "error" ? "warning" : "error")),
        ),
      ),
      of(diagnostics.toSpliced(index, 1, line.replace("@", "0@"))),
      of(
        diagnostics.toSpliced(
          index,
          1,
          line.replace(/\d+$/u, (n) => String(Number(n) + 1)),
        ),
      ),
      of(diagnostics.toSpliced(index, 1)),
      of(diagnostics.toSpliced(index, 0, line)),
      ...(index > 0 && diagnostics[index - 1] !== line
        ? [of(diagnostics.toSpliced(index - 1, 2, line, diagnostics[index - 1]!))]
        : []),
    ]),
  ];
}

test("a row's answer takes its real one and rejects each change of one part of it", () => {
  // every running witness row, and the first generated row of each answer at each place over the whole construction
  const chosen = WITNESSES.map(witnessed).filter((row) => row.hold === undefined);
  const seen = new Set<string>();
  for (const form of [...argumentForms(VALUES), ...WRITTEN_FORMS])
    for (const place of PLACES.filter((each) => crosses(form, each))) {
      const row = generated(form, place);
      const key = `${around(place)} ${row.answer.diagnostics.map((line) => line.replace(/@\d+$/u, "")).join(" ")}`;
      if (row.hold !== undefined || seen.has(key)) continue;
      seen.add(key);
      chosen.push(row);
    }
  assert.ok(
    chosen.some(({ answer }) => new Set(answer.diagnostics).size > 1),
    "a row with two diagnostics",
  );
  for (const { source, answer } of chosen) {
    const real = routed(source).answer;
    assert.deepEqual(answerDifferences(answer, real), [], source);
    assert.ok(!("refused" in real), source);
    for (const planted of plants(real))
      assert.notDeepEqual(
        answerDifferences(answer, planted),
        [],
        `${JSON.stringify(planted)} in ${source}`,
      );
  }
});
