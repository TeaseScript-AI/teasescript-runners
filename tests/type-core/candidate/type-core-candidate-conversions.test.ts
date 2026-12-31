// The value conversions the candidate route takes without `default:`, `toDateTime(date, time)` among them (#3704).
// Each row's pair, today's answer and the candidate's, is stated before either compiler runs: a generated row's from
// its form, argument and place by this file's tables (V30 §13, §35), a witness row's as written. A row passes only
// with both answers exactly its pair (`type-core-answer-pairs.ts`), alike in the four modes.

import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileProject } from "../../../src/compiler.js";
import { CONVERSIONS } from "../../../src/conversions.js";
import { sampled } from "../../helpers/sweep.js";
import {
  answered,
  compiled,
  differences,
  spanIn,
  type Answered,
  type Item,
  type Pair,
  type Refused,
  type Span,
} from "../../helpers/type-core-answer-pairs.js";
import { runGlobals } from "../../helpers/type-core-route.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

const SHAPE = "this call expression";
const ARGUMENT = "an argument that its built-in checks";

const OPTIONS = { globals: ["hostValue"] };

type Kind =
  | "integer"
  | "number"
  | "boolean"
  | "text"
  | "readable"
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
  | "optional"
  | "json";

/** Each kind in the sentences' words; an optional whole number's where a sentence names its value's kind. */
const WORDS: Readonly<Record<Kind, string>> = {
  integer: "a whole number (integer)",
  number: "a number",
  boolean: "true or false (boolean)",
  text: "text (string)",
  readable: "text (string)",
  null: "null",
  list: "a list (integer[])",
  range: "a range",
  duration: "a duration",
  angle: "an angle",
  date: "a date",
  time: "a time",
  datetime: "a date and time",
  absolute: "an absolute date and time",
  outside: "",
  optional: "a whole number (integer)",
  json: "",
};
/** Each result kind as a written type. */
const WRITTEN: Readonly<Partial<Record<Kind, string>>> = {
  integer: "integer",
  number: "number",
  boolean: "boolean",
  text: "string",
  date: "date",
  time: "time",
  datetime: "datetime",
  absolute: "absoluteDateTime",
};
const TEMPORAL: readonly Kind[] = ["date", "time", "datetime", "absolute"];

/**
 * A conversion of one value (V30 §13): its result, the kinds it takes beside text, today's words for what it converts
 * and for the text it reads, a text it reads, and today's fix for a kind it does not take, where it gives one.
 */
interface Converting {
  readonly name: string;
  readonly result: Kind;
  readonly takes: readonly Kind[];
  readonly converts: string;
  readonly reads: string;
  readonly readable: string;
  readonly fixes?: Readonly<Partial<Record<Kind, string>>>;
}
const NUMERIC_FIXES = {
  duration: "Divide a duration by a unit instead, such as value / 1 s.",
  angle: "Use toDeg(...) or toRad(...) for the size of an angle instead.",
};
const COMPARE = "Compare the number instead, such as value != 0.";
const NUMBER_TEXT = "a number such as 2.5 or -3";
const CONVERTING: readonly Converting[] = [
  {
    name: "toNumber",
    result: "number",
    takes: ["integer", "number"],
    converts: "text and numbers",
    reads: NUMBER_TEXT,
    readable: '"2.5"',
    fixes: NUMERIC_FIXES,
  },
  {
    name: "toInteger",
    result: "integer",
    takes: ["integer", "number"],
    converts: "text and numbers",
    reads: NUMBER_TEXT,
    readable: '"3"',
    fixes: NUMERIC_FIXES,
  },
  {
    name: "toBoolean",
    result: "boolean",
    takes: ["boolean"],
    converts: "text and true or false (boolean)",
    reads: '"true" or "false"',
    readable: '"true"',
    fixes: { integer: COMPARE, number: COMPARE, optional: COMPARE },
  },
  {
    name: "toDate",
    result: "date",
    takes: ["date", "datetime"],
    converts: "text, a date, or a date and time",
    reads: 'ISO date text such as "2026-10-04"',
    readable: '"2026-10-04"',
  },
  {
    name: "toTime",
    result: "time",
    takes: ["time", "datetime"],
    converts: "text, a time, or a date and time",
    reads: 'ISO time text such as "14:30"',
    readable: '"14:30"',
  },
  {
    name: "toDateTime",
    result: "datetime",
    takes: ["datetime"],
    converts: "text, a date and time, or a date and a time",
    reads: 'local ISO date and time text without an offset, such as "2026-10-04T18:00"',
    readable: '"2026-10-04T18:00"',
    fixes: { absolute: "Convert it with 'value.toDateTime()'." },
  },
  {
    name: "toAbsoluteDateTime",
    result: "absolute",
    takes: ["absolute"],
    converts: "text or an absolute date and time",
    reads: 'ISO text with Z or an offset, such as "2026-10-04T12:30:00Z"',
    readable: '"2026-10-04T12:30:00Z"',
    fixes: { datetime: "Convert it with 'value.toAbsoluteDateTime()'." },
  },
];
/** The parts of `toDateTime(date, time)`: the kind each takes, its place in today's words, the other part. */
const PARTS = [
  {
    kind: "date",
    ordinal: "first",
    convert: "toDate",
    readable: '"2026-10-04"',
    other: "getTime()",
  },
  { kind: "time", ordinal: "second", convert: "toTime", readable: '"14:30"', other: "getDate()" },
] as const;

/**
 * The argument values, each with its kind (`readable`: the conversion's own text; `json`: a value read from JSON, `null`
 * on a way), ordered so that a sample visits known text, outside data, a kind most conversions do not take and JSON.
 */
const VALUES: readonly (readonly [string, Kind])[] = [
  ['"t"', "text"],
  ["3", "integer"],
  ["2.5", "number"],
  ["true", "boolean"],
  ["null", "null"],
  ["hostValue", "outside"],
  ["[1]", "list"],
  ["2 s", "duration"],
  ["30 deg", "angle"],
  ["1..=6", "range"],
  ["getDate()", "date"],
  ["getTime()", "time"],
  ["getDateTime()", "datetime"],
  ["getAbsoluteDateTime()", "absolute"],
  ["", "readable"],
  ["m", "optional"],
  ['fromJson("1", default: null)', "json"],
];
const PRELUDE = "let m: integer? = 3\nif hostValue is boolean { m = null }\n";

/**
 * A form's argument: its value and offset in the form's text, today's sentence there (`null`: none), whether the
 * candidate gives the same item (known text that does not read, a known misfit) and the refusal's class where it refuses
 * there.
 */
interface Argument {
  readonly value: string;
  readonly offset: number;
  readonly today: string | null;
  readonly carried?: true;
  readonly refused?: "refusal" | "#3728";
}
/**
 * A form: its text and result kind, and either its argument or, for a shape, today's items at its parts (the part's
 * last occurrence in the text) and the candidate's refusal over the call.
 */
interface Form {
  readonly text: string;
  readonly result: Kind;
  readonly argument?: Argument;
  readonly today?: readonly (readonly [code: string, part: string, sentence: string])[];
}

/**
 * The candidate's answer at a pair part no conversion of it takes (V30 §13: "No other value can be converted"): today's
 * error where its every value is of a known kind (#3971), else the refusal (a possibly `null` one).
 */
const misfitAnswer = (kind: Kind): Pick<Argument, "carried" | "refused"> =>
  kind === "optional" ? { refused: "refusal" } : { carried: true };

/** `conversion` of `value`: today's sentence for it, and the candidate's answer there (V30 §13). */
function single(conversion: Converting, [written, kind]: readonly [string, Kind]): Form {
  const { name } = conversion;
  const value = kind === "readable" ? conversion.readable : written;
  const misfit = (): Argument => {
    const fix = conversion.fixes?.[kind];
    return {
      value,
      offset: name.length + 1,
      today: `${name}(...) converts ${conversion.converts}, not ${WORDS[kind]}.${fix === undefined ? "" : ` ${fix}`}`,
      carried: true,
    };
  };
  const argument: Argument =
    kind === "text"
      ? {
          value,
          offset: name.length + 1,
          today: `${name}(...) cannot convert text (string) ${value} to ${WORDS[conversion.result]}. The text must be ${conversion.reads}.`,
          carried: true,
        }
      : kind === "json"
        ? { value, offset: name.length + 1, today: null, refused: "#3728" }
        : // (a value of every kind it may hold, `null` included, that never converts is the error, V30 §13, #4905)
          kind === "outside" ||
            kind === "readable" ||
            conversion.takes.includes(kind === "optional" ? "integer" : kind)
          ? { value, offset: name.length + 1, today: null }
          : misfit();
  return { text: `${name}(${value})`, result: conversion.result, argument };
}

/** `toDateTime(date, time)` with `value` as `part`, the other part valid. */
function paired(part: (typeof PARTS)[number], [written, kind]: readonly [string, Kind]): Form {
  const value = kind === "readable" ? part.readable : written;
  const text =
    part.kind === "date"
      ? `toDateTime(${value}, ${part.other})`
      : `toDateTime(${part.other}, ${value})`;
  const offset = part.kind === "date" ? "toDateTime(".length : `toDateTime(${part.other}, `.length;
  const words = kind === "readable" ? WORDS.text : WORDS[kind];
  const fix =
    kind === "text" || kind === "readable"
      ? ` Convert the text first with ${part.convert}(...).`
      : part.kind === "time" && kind === "null"
        ? " toDateTime(value) converts one value, and its named argument 'default:' takes the result for a value that does not convert."
        : "";
  const argument: Argument =
    kind === "outside" || kind === part.kind
      ? { value, offset, today: null }
      : kind === "json"
        ? { value, offset, today: null, refused: "#3728" }
        : {
            value,
            offset,
            today: `toDateTime(date, time) needs a ${part.kind} ${part.ordinal}, not ${words}.${fix}`,
            ...misfitAnswer(kind),
          };
  return { text, result: "datetime", argument };
}

/** The shapes K1 refuses: no value, two (one without a pair, three with it), and a named argument but `default:`. */
const SHAPES: readonly Form[] = CONVERTING.flatMap(({ name, result, takes }) => {
  const count =
    name === "toDateTime" ? "1 argument (value) or 2 (date, time)" : "1 argument (value)";
  const value = VALUES.find(([, kind]) => kind === takes[0])![0];
  const many =
    name === "toDateTime"
      ? "toDateTime(getDate(), getTime(), getTime())"
      : `${name}(${value}, ${value})`;
  return [
    {
      text: `${name}()`,
      result,
      today: [["TSV020", `${name}()`, `${name}() takes ${count}, received 0.`]],
    },
    {
      text: many,
      result,
      today: [
        ["TSV020", many, `${name}() takes ${count}, received ${name === "toDateTime" ? 3 : 2}.`],
      ],
    },
    {
      text: `${name}("3", files: false)`,
      result,
      today: [
        [
          "TSV022",
          "files",
          `${name}() has no parameter 'files'. Its only named argument is 'default:'.`,
        ],
      ],
    },
  ] satisfies Form[];
});

/** A place a conversion's result is used in: its text around the call, and what it takes. */
interface Place {
  readonly before: (result: Kind) => string;
  readonly after: string;
  readonly store?: Kind;
  readonly sum?: true;
  readonly compared?: true;
  readonly condition?: true;
}
const PLACES: readonly Place[] = [
  { before: () => "let r = ", after: "" },
  { before: (result) => `let r: ${WRITTEN[result]} = `, after: "" },
  { before: (result) => `let r: ${WRITTEN[result]}? = `, after: "" },
  { before: () => "let r: string = ", after: "", store: "text" },
  { before: () => "let r: integer = ", after: "", store: "integer" },
  { before: () => "let r = ", after: " + 1", sum: true },
  { before: () => "let r = ", after: " == null", compared: true },
  { before: () => "say ", after: "" },
  { before: () => 'say "v ${', after: '}"' },
  { before: () => "if ", after: " {}", condition: true },
];

/** Today's sentence for a typed store of `type` given a `result`. */
function storeToday(type: Kind, result: Kind): string {
  const fix =
    type === "integer" && result === "number"
      ? "Round it with floor(...), round(...), or ceil(...), or declare it as 'let r: number = ...'."
      : type === "text" && ["integer", "number", "boolean"].includes(result)
        ? 'To show it as text, write "${value}".'
        : `To allow both, declare it as 'let r: ${WRITTEN[type]} | ${WRITTEN[result]} = ...'.`;
  return `'r' is declared as ${WRITTEN[type]}, so it cannot start as ${WORDS[result]}. ${fix}`;
}

/** The core's fix for a typed store of `type` given a `result`; a declaration's union in words where `inner` holds another. */
function storeFix(type: Kind, result: Kind, call: string, inner: boolean): string {
  if (type === "integer" && result === "number")
    return "Round the number with the floor, round or ceil function first.";
  const union = `${WRITTEN[type]} | ${WRITTEN[result]}`;
  if (type === "text" && ["integer", "number", "boolean"].includes(result)) {
    const shown = "To show the value as text, put it in a text.";
    if (result === "number") return shown;
    return `${shown} To keep different types in one variable, list them where you declare it, as in 'let answer: ${union} = "yes"'. If a use needs just one type, keep the other values in a separate variable.`;
  }
  return inner
    ? `To allow both, declare it with the type '${union}'.`
    : `To allow both, declare it as 'let r: ${union} = ${call}'.`;
}

/** How a date or a moment moves by a number (V30 §35, #7879). */
const movedBy = (kind: "date" | "datetime" | "absolute", operator: string): string =>
  ({
    date: `A date moves only by calendar units, as in 'getDate() ${operator} 3 calendar days'.`,
    datetime:
      `A date and time moves by calendar units, as in 'getDateTime() ${operator} 3 calendar days'. To move a date and ` +
      `time by hours, convert the date and time for the sum, as in '(getDateTime().toAbsoluteDateTime() ${operator} 3 h).toDateTime()'.`,
    absolute: `Give the number a unit, as in 'getAbsoluteDateTime() ${operator} 3 h'.`,
  })[kind];

/**
 * `C + 1`'s operator items by the result (the plan's addendum table, V30 §4, §35): today's over the operation, the
 * candidate's over the operation (`whole`) or at the call, and whether that is a named difference (D22).
 */
function sumItems(result: Kind): {
  today?: string;
  candidate?: { readonly whole: boolean; readonly sentence: (call: string) => string };
} {
  const integer = "a whole number (integer)";
  switch (result) {
    case "boolean":
      return {
        today: `'+' cannot combine true or false (boolean) and ${integer}.`,
        candidate: {
          whole: false,
          sentence: (call) => `'+' needs a number, but '${call}' is true or false (boolean).`,
        },
      };
    case "date": {
      const today = `'+' cannot combine a date and ${integer}. ${movedBy("date", "+")}`;
      return { today, candidate: { whole: true, sentence: () => today } };
    }
    case "time":
      return {
        today: `'+' cannot combine a time and ${integer}: arithmetic on a time is not available. Combine it with a date first, as in 'toDateTime(date, time)'.`,
        candidate: {
          whole: false,
          sentence: (call) =>
            `'+' needs a number, but '${call}' is a time. Arithmetic on a time is not available. Combine it with a date first, with the toDateTime function.`,
        },
      };
    case "datetime":
    case "absolute":
      return {
        today: `'+' adds only a duration to ${WORDS[result]}, not ${integer}. Give the number a unit, such as '1 s'.`,
        candidate: {
          whole: true,
          sentence: () =>
            `'+' cannot combine ${WORDS[result]} and ${integer}. ${movedBy(result, "+")}`,
        },
      };
    default:
      return {};
  }
}

const CONDITION = "A condition must be true or false (boolean)";

/**
 * A generated row: its source and its pair, built from the form and the place alone, with the named differences its
 * construction gives. Today's items are the form's and the place's; the candidate refuses by the form's shape (K1) or
 * the argument (the refusal class, #3728), or answers with today's items as each difference changes them.
 */
function generated(form: Form, place: Place): { source: string; pair: Pair; named: string[] } {
  const before = place.before(form.result);
  const statement = `${before}${form.text}${place.after}`;
  const start = PRELUDE.length + before.length;
  const call: Span = { start, end: start + form.text.length };
  const at = (part: string): Span => {
    const offset = start + form.text.lastIndexOf(part);
    return { start: offset, end: offset + part.length };
  };
  const item = (severity: string, code: string, span: Span, sentence: string): Item => ({
    severity,
    code,
    ...span,
    sentence,
  });
  const today: Item[] = (form.today ?? []).map(([code, part, sentence]) =>
    item("error", code, at(part), sentence),
  );
  let refusal: Refused | undefined =
    form.today === undefined ? undefined : { refused: SHAPE, ...call };
  const named: string[] = refusal === undefined ? [] : ["K1"];
  // the candidate's items besides those carried from today
  const ours: Item[] = [];
  const carried: Item[] = [];
  const { argument } = form;
  if (argument !== undefined) {
    const span = {
      start: start + argument.offset,
      end: start + argument.offset + argument.value.length,
    };
    if (argument.today !== null) {
      const error = item("error", "TSV043", span, argument.today);
      today.push(error);
      if (argument.carried) carried.push(error);
    }
    if (argument.refused !== undefined) {
      refusal = { refused: ARGUMENT, ...span };
      named.push(argument.refused);
    }
  }
  const result = form.result;
  const inner = carried.length > 0;
  if (place.store !== undefined && place.store !== result) {
    const type = place.store;
    today.push(item("error", "TSV041", call, storeToday(type, result)));
    const fix = storeFix(type, result, form.text, inner);
    ours.push(
      item(
        "error",
        "TSV041",
        call,
        `'r' is declared as ${WORDS[type]}, so it cannot take ${WORDS[result]}. ${fix}`,
      ),
    );
    named.push(fix.startsWith("Round") || fix.startsWith("To show") ? "D9d" : "D9a");
  }
  if (place.sum) {
    const sum = sumItems(result);
    const whole = { start, end: call.end + place.after.length };
    if (sum.today !== undefined) today.push(item("error", "TSV043", whole, sum.today));
    if (sum.candidate !== undefined) {
      ours.push(
        item(
          "error",
          "TSV043",
          sum.candidate.whole ? whole : call,
          sum.candidate.sentence(form.text),
        ),
      );
      if (sum.candidate.sentence(form.text) !== sum.today || !sum.candidate.whole)
        named.push("D22");
    }
  }
  if (place.condition && result !== "boolean") {
    today.push(item("error", "TSV043", call, `${CONDITION}, but this is ${WORDS[result]}.`));
    const temporal = TEMPORAL.includes(result);
    ours.push(
      item(
        "error",
        "TSV043",
        call,
        `${CONDITION}, but '${form.text}' is ${WORDS[result]}.${temporal ? "" : " Compare it instead."}`,
      ),
    );
    named.push(temporal ? "D9b'" : "D9b");
  }
  if (place.compared) {
    today.push(
      item(
        "warning",
        "TSV046",
        { start, end: call.end + place.after.length },
        `This value holds ${WORDS[result]}, never null, so this comparison is always false.`,
      ),
    );
    named.push("D5");
  }
  if (refusal !== undefined) named.splice(0, named.length, named[0]!);
  return {
    source: `${PRELUDE}${statement}\nexit\n`,
    pair: { today: answered(today), candidate: refusal ?? answered([...carried, ...ours]) },
    named,
  };
}

/** Each conversion and pair part over `values`, then the shapes. */
const formsOf = (values: readonly (readonly [string, Kind])[]): Form[] => [
  ...CONVERTING.flatMap((conversion) => values.map((value) => single(conversion, value))),
  ...PARTS.flatMap((part) => values.map((value) => paired(part, value))),
  ...SHAPES,
];

/** A witness row's item: severity, code, its span by text (see `spanIn`) and its sentence. */
type Written = readonly [severity: string, code: string, at: string, sentence: string];
interface Witness {
  readonly source: string;
  readonly named: readonly string[];
  readonly today: readonly Written[];
  readonly candidate: readonly Written[] | { readonly refused: string; readonly at: string };
}

/** A witness row's source and its pair, as written. */
function witnessed(row: Witness): { source: string; pair: Pair } {
  const source = `${row.source}\nexit\n`;
  const items = (written: readonly Written[]): Answered =>
    answered(
      written.map(([severity, code, at, sentence]) => ({
        severity,
        code,
        ...spanIn(source, at),
        sentence,
      })),
    );
  const { candidate } = row;
  return {
    source,
    pair: {
      today: items(row.today),
      candidate:
        "refused" in candidate
          ? { refused: candidate.refused, ...spanIn(source, candidate.at) }
          : items(candidate),
    },
  };
}

const OUTSIDE = (
  place: string,
  words: string,
  declared = words,
  subject = "hostValue",
  check = `Check that '${subject}' is ${words} first.`,
): string =>
  `'${place}' is declared as ${declared}, but '${subject}' may be a value of another type here. If it is, the Tease stops with an error at this line. ${check} '${subject}' comes from outside the script, so its type is known only when the script runs.`;
const JOINS = (words: string): string =>
  `'+' joins text only with other text, not with ${words}. Put the value in the text instead`;
const TIMES = (operand: string): string =>
  `'*' needs a number, a duration, a calendar duration, or an angle, but '${operand}' is true or false (boolean).`;
const BOTH_BOOLEANS = (operator: string): string =>
  `'${operator}' cannot combine true or false (boolean) and true or false (boolean).`;

/**
 * D15, by its cause (#2921): a read of outside data that passed a store's check into a variable written with one kind
 * reads as that kind (#4452), so a kind the call does not take is its error; into an optional it stays unknown, which
 * the argument takes. Each row is #3765's final review's source (comment 30281), beside its `default:` control, which
 * plans on both, the candidate with the store's warning alone (V30 §13, #4905).
 */
interface D15Single {
  readonly source: string;
  /** the argument as the call writes it, which the control follows with `, default: 0` */
  readonly argument: string;
  /** today's TSV043 at the plain call's argument, or `null` where today plans it */
  readonly today: string | null;
  /** the store's warning: its site (see `spanIn`) and its sentence */
  readonly store: readonly [at: string, sentence: string];
  /** where the argument reads a variable written with one kind (#4452): the candidate's error there, today's (#3971) */
  readonly known?: true;
}
const NOT_BOOLEAN = "toInteger(...) converts text and numbers, not true or false (boolean).";
const BOOLEAN_STORE = ["= «hostValue»", OUTSIDE("n", "true or false (boolean)")] as const;
const D15_SINGLES: readonly D15Single[] = [
  {
    source: 'let n: boolean = hostValue\nlet r = toInteger(n)\nsay "${r}"',
    argument: "n",
    today: NOT_BOOLEAN,
    known: true,
    store: BOOLEAN_STORE,
  },
  {
    source: 'let n: boolean = hostValue\nlet r = toInteger((n))\nsay "${r}"',
    argument: "(n)",
    today: NOT_BOOLEAN,
    known: true,
    store: BOOLEAN_STORE,
  },
  {
    source: 'let n: boolean = hostValue\nlet k = n\nlet r = toInteger(k)\nsay "${r}"',
    argument: "k",
    today: NOT_BOOLEAN,
    known: true,
    store: BOOLEAN_STORE,
  },
  {
    source: 'let n: boolean = hostValue\nlet k = n\nlet j = k\nlet r = toInteger(j)\nsay "${r}"',
    argument: "j",
    today: NOT_BOOLEAN,
    known: true,
    store: BOOLEAN_STORE,
  },
  {
    source: 'let n: boolean = hostValue\nlet k: boolean = n\nlet r = toInteger(k)\nsay "${r}"',
    argument: "k",
    today: NOT_BOOLEAN,
    known: true,
    store: BOOLEAN_STORE,
  },
  {
    source: 'let k = hostValue\nlet n: boolean = k\nlet r = toInteger(n)\nsay "${r}"',
    argument: "n",
    today: NOT_BOOLEAN,
    known: true,
    store: ["boolean = «k»", OUTSIDE("n", "true or false (boolean)", undefined, "k")],
  },
  {
    source: 'let n: boolean? = hostValue\nlet r = toInteger(n)\nsay "${r}"',
    argument: "n",
    today: NOT_BOOLEAN,
    store: [
      "= «hostValue»",
      OUTSIDE("n", "true or false (boolean)", "true or false (boolean) or null"),
    ],
  },
  {
    source: 'let n: date? = hostValue\nlet r = toInteger(n)\nsay "${r}"',
    argument: "n",
    today: "toInteger(...) converts text and numbers, not a date.",
    store: ["= «hostValue»", OUTSIDE("n", "a date", "a date or null")],
  },
  {
    source: 'let n: integer? = hostValue\nlet r = toInteger(n)\nsay "${r}"',
    argument: "n",
    today: null,
    store: [
      "= «hostValue»",
      OUTSIDE("n", "a whole number (integer)", "a whole number (integer) or null"),
    ],
  },
  {
    source: 'let n: boolean = hostValue\nif n {\n  let r = toInteger(n)\n  say "${r}"\n}',
    argument: "n",
    today: NOT_BOOLEAN,
    known: true,
    store: BOOLEAN_STORE,
  },
  {
    source: 'let n: boolean = hostValue\nfor x in [n] {\n  let r = toInteger(x)\n  say "${r}"\n}',
    argument: "x",
    today: NOT_BOOLEAN,
    known: true,
    store: BOOLEAN_STORE,
  },
  {
    source: 'let n: boolean = true\nn = hostValue\nlet r = toInteger(n)\nsay "${r}"',
    argument: "n",
    today: NOT_BOOLEAN,
    known: true,
    store: [
      "= «hostValue»",
      OUTSIDE(
        "n",
        "true or false (boolean)",
        undefined,
        "hostValue",
        "Check 'hostValue' first, as in 'if hostValue is boolean { n = hostValue }'.",
      ),
    ],
  },
];
/** A D15 row's plain call and its `default:` control: on each route the same plan or errors, the candidate's warnings its own. */
const d15Rows = (row: D15Single): Witness[] =>
  [
    row.source,
    row.source.replace(`toInteger(${row.argument})`, `toInteger(${row.argument}, default: 0)`),
  ].map((source) => {
    const defaulted = source.includes("default:");
    return {
      source,
      named: ["D15"],
      today:
        row.today === null || defaulted
          ? []
          : [["error", "TSV043", `toInteger(«${row.argument}»`, row.today]],
      candidate:
        row.known !== true || defaulted
          ? [["warning", "TSV041", ...row.store]]
          : [
              ["warning", "TSV041", ...row.store],
              ["error", "TSV043", `toInteger(«${row.argument}»`, row.today!],
            ],
    };
  });

/**
 * The pair's parts take the built-ins' rule (an outside unknown only where its place's kinds fit, as `sqrt`'s, the last
 * two rows): a read today refuses there is refused at it, with today's TSV043 at the same site; plain outside data and a
 * place of the part's kind plan.
 */
const pairRead = (
  source: string,
  at: string,
  today: string,
  before: readonly Written[] = [],
): Witness => ({
  source,
  named: ["refusal"],
  today: [...before, ["error", "TSV043", at, today]],
  candidate: { refused: ARGUMENT, at },
});
/**
 * A read of a variable written with one kind (#4452) that the part does not take: today's error on both routes, beside
 * the core's warning at the store of outside data (#3971).
 */
const pairErred = (source: string, at: string, today: string, store: Written): Witness => ({
  source,
  named: ["D15"],
  today: [["error", "TSV043", at, today]],
  candidate: [store, ["error", "TSV043", at, today]],
});
const TEXT_STORE: Written = ["warning", "TSV041", "= «hostValue»", OUTSIDE("n", "text (string)")];
const TIME_TEXT =
  "toDateTime(date, time) needs a time second, not text (string). Convert the text first with toTime(...).";
const PAIR_READS: readonly Witness[] = [
  pairErred(
    "let n: string = hostValue\nlet r = toDateTime(getDate(), n)",
    "«n»)",
    TIME_TEXT,
    TEXT_STORE,
  ),
  pairErred(
    "let n: string = hostValue\nlet k = n\nlet r = toDateTime(getDate(), k)",
    "«k»)",
    TIME_TEXT,
    TEXT_STORE,
  ),
  pairErred(
    "let n: string = hostValue\nlet k = n\nlet j = k\nlet r = toDateTime(getDate(), j)",
    "«j»)",
    TIME_TEXT,
    TEXT_STORE,
  ),
  pairRead("let n: string? = hostValue\nlet r = toDateTime(getDate(), n)", "«n»)", TIME_TEXT),
  pairRead(
    "let n: date? = hostValue\nlet r = toDateTime(getDate(), n)",
    "«n»)",
    "toDateTime(date, time) needs a time second, not a date.",
  ),
  pairRead(
    "let n: integer? = hostValue\nlet r = toDateTime(getDate(), n)",
    "«n»)",
    "toDateTime(date, time) needs a time second, not a whole number (integer).",
  ),
  pairErred(
    "let n: date = hostValue\nlet r = toDateTime(getDate(), n)",
    "«n»)",
    "toDateTime(date, time) needs a time second, not a date.",
    ["warning", "TSV041", "= «hostValue»", OUTSIDE("n", "a date")],
  ),
  pairErred(
    "let n: string = hostValue\nfor x in [n] {\n  let r = toDateTime(getDate(), x)\n}",
    "«x»)",
    TIME_TEXT,
    TEXT_STORE,
  ),
  pairErred(
    "let n: string = hostValue\nlet r = toDateTime(n, getTime())",
    "(«n»,",
    "toDateTime(date, time) needs a date first, not text (string). Convert the text first with toDate(...).",
    TEXT_STORE,
  ),
  pairRead(
    "let n: string = true\nn = hostValue\nlet r = toDateTime(getDate(), n)",
    "«n»)",
    TIME_TEXT,
    [
      [
        "error",
        "TSV041",
        "true",
        `'n' is declared as string, so it cannot start as true or false (boolean). To show it as text, write "\${true}".`,
      ],
    ],
  ),
  pairErred(
    "let n: string = hostValue\nlet r = toDateTime(getDate(), (n))",
    "«(n)»)",
    TIME_TEXT,
    TEXT_STORE,
  ),
  pairErred(
    "let k = hostValue\nlet n: string = k\nlet r = toDateTime(getDate(), n)",
    "«n»)",
    TIME_TEXT,
    ["warning", "TSV041", "string = «k»", OUTSIDE("n", "text (string)", undefined, "k")],
  ),
  {
    source: "let d: date = hostValue\nlet r = toDateTime(d, getTime())",
    named: ["D15"],
    today: [],
    candidate: [["warning", "TSV041", "hostValue", OUTSIDE("d", "a date")]],
  },
  { source: "let r = toDateTime(getDate(), hostValue)", named: [], today: [], candidate: [] },
  { source: "let r = toDateTime(hostValue, getTime())", named: [], today: [], candidate: [] },
  // (the built-ins' rule the parts share, at a built-in's argument, as at `main`)
  pairErred(
    "let n: string = hostValue\nfor x in [n] {\n  let r = sqrt(x)\n}",
    "«x»)",
    "sqrt(...) needs a number, not text (string). Convert the text with the toNumber function.",
    TEXT_STORE,
  ),
  pairRead(
    "let n: string? = hostValue\nlet r = sqrt(n)",
    "«n»)",
    "sqrt(...) takes a number, but this is text (string).",
  ),
];

/**
 * Rows of their own, each as written from the ledger row its comment names: nested conversions, the `default:`
 * controls, narrowing, the written places fed from outside (D15), an author function's known value (D21), the
 * operator tuples of D22's row, calendar arithmetic, the constructs around a call the route refuses, and the
 * forms that stop before the analysis.
 */
const WITNESSES: readonly Witness[] = [
  // nested: the inner conversion's known text is the error on both routes
  {
    source: 'let r = toInteger(toNumber("t"))',
    named: [],
    today: [
      [
        "error",
        "TSV043",
        '"t"',
        'toNumber(...) cannot convert text (string) "t" to a number. The text must be a number such as 2.5 or -3.',
      ],
    ],
    candidate: [
      [
        "error",
        "TSV043",
        '"t"',
        'toNumber(...) cannot convert text (string) "t" to a number. The text must be a number such as 2.5 or -3.',
      ],
    ],
  },
  {
    source: 'let r = toDateTime(toDate("x"), getTime())',
    named: [],
    today: [
      [
        "error",
        "TSV043",
        '"x"',
        'toDate(...) cannot convert text (string) "x" to a date. The text must be ISO date text such as "2026-10-04".',
      ],
    ],
    candidate: [
      [
        "error",
        "TSV043",
        '"x"',
        'toDate(...) cannot convert text (string) "x" to a date. The text must be ISO date text such as "2026-10-04".',
      ],
    ],
  },
  // a calendar duration in an operation whose kinds fit owes no warning (V30 §13, a check of a value)
  {
    source: 'let r = toDateTime(getDate() + 1 calendar day, toTime("18:00"))',
    named: [],
    today: [],
    candidate: [],
  },
  { source: 'let r = toInteger("3") * 1 calendar year', named: [], today: [], candidate: [] },
  { source: 'let r = toDate("2026-03-01") + 1 calendar day', named: [], today: [], candidate: [] },
  // the `default:` controls: a single as at main; the pair with it stays refused (K1)
  { source: "let r = toInteger(hostValue, default: 0)", named: [], today: [], candidate: [] },
  {
    source: "let r = toDateTime(getDateTime(), default: getDateTime())",
    named: [],
    today: [],
    candidate: [],
  },
  {
    source: "let r = toDateTime(getDate(), getTime(), default: getDateTime())",
    named: ["K1"],
    today: [],
    candidate: { refused: SHAPE, at: "toDateTime(getDate(), getTime(), default: getDateTime())" },
  },
  // a pair whose parts both misfit: today's two errors (#3971)
  {
    source: "let r = toDateTime(getDateTime(), getDateTime())",
    named: [],
    today: [
      [
        "error",
        "TSV043",
        "toDateTime(«getDateTime()», ",
        "toDateTime(date, time) needs a date first, not a date and time.",
      ],
      [
        "error",
        "TSV043",
        ", «getDateTime()»)",
        "toDateTime(date, time) needs a time second, not a date and time.",
      ],
    ],
    candidate: [
      [
        "error",
        "TSV043",
        "toDateTime(«getDateTime()», ",
        "toDateTime(date, time) needs a date first, not a date and time.",
      ],
      [
        "error",
        "TSV043",
        ", «getDateTime()»)",
        "toDateTime(date, time) needs a time second, not a date and time.",
      ],
    ],
  },
  // #3728: a division of outside data, whose rows give a duration beside a number: `conversionResult` checks each
  // value as the script runs, with the core's warning at the division; under a null test, a plan
  {
    source: "let r = toInteger(hostValue / 60)",
    named: ["#3728"],
    today: [],
    candidate: [
      [
        "warning",
        "TSV043",
        "hostValue",
        "'/' needs a number, a duration, a calendar duration, or an angle, but 'hostValue' may be a value of another type here. If it is, the Tease stops with an error at this line. Check that 'hostValue' is a number, a duration, a calendar duration, or an angle first. 'hostValue' comes from outside the script, so its type is known only when the script runs.",
      ],
    ],
  },
  {
    source: `${PRELUDE}if m != null { let r = toInteger(m) }`,
    named: [],
    today: [],
    candidate: [],
  },
  // D15: a written place fed from outside data, of a kind the conversion takes: the store's warning
  {
    source: "let n: number = hostValue\nlet r = toInteger(n)",
    named: ["D15"],
    today: [],
    candidate: [["warning", "TSV041", "hostValue", OUTSIDE("n", "a number")]],
  },
  ...D15_SINGLES.flatMap(d15Rows),
  ...PAIR_READS,
  // D21: the core knows the text through an author function
  {
    source: 'function pass(v) {\n  return v\n}\nlet r = toInteger(pass("t"))',
    named: ["D21"],
    today: [],
    candidate: [
      [
        "error",
        "TSV043",
        'pass("t")',
        'toInteger(...) cannot convert text (string) "t" to a whole number (integer). The text must be a number such as 2.5 or -3.',
      ],
    ],
  },
  // D22 (#3749): one operand fits no row in its position, an error at it
  {
    source: "let r = toBoolean(hostValue) + 1",
    named: ["D22"],
    today: [
      [
        "error",
        "TSV043",
        "toBoolean(hostValue) + 1",
        "'+' cannot combine true or false (boolean) and a whole number (integer).",
      ],
    ],
    candidate: [
      [
        "error",
        "TSV043",
        "toBoolean(hostValue)",
        "'+' needs a number, but 'toBoolean(hostValue)' is true or false (boolean).",
      ],
    ],
  },
  {
    source: "let r = 1 + toBoolean(hostValue)",
    named: ["D22"],
    today: [
      [
        "error",
        "TSV043",
        "1 + toBoolean(hostValue)",
        "'+' cannot combine a whole number (integer) and true or false (boolean).",
      ],
    ],
    candidate: [
      [
        "error",
        "TSV043",
        "toBoolean(hostValue)",
        "'+' needs a number, but 'toBoolean(hostValue)' is true or false (boolean).",
      ],
    ],
  },
  {
    source: "let r = toInteger(hostValue) + true",
    named: ["D22"],
    today: [
      [
        "error",
        "TSV043",
        "toInteger(hostValue) + true",
        "'+' cannot combine a whole number (integer) and true or false (boolean).",
      ],
    ],
    candidate: [
      ["error", "TSV043", "true", "'+' needs a number, but 'true' is true or false (boolean)."],
    ],
  },
  {
    source: "let r = true + toInteger(hostValue)",
    named: ["D22"],
    today: [
      [
        "error",
        "TSV043",
        "true + toInteger(hostValue)",
        "'+' cannot combine true or false (boolean) and a whole number (integer).",
      ],
    ],
    candidate: [
      ["error", "TSV043", "«true» +", "'+' needs a number, but 'true' is true or false (boolean)."],
    ],
  },
  {
    source: 'let r = 1 + toDateTime("2026-10-04T18:00")',
    named: ["D22"],
    today: [
      [
        "error",
        "TSV043",
        '1 + toDateTime("2026-10-04T18:00")',
        "'+' cannot combine a whole number (integer) and a date and time.",
      ],
    ],
    candidate: [
      [
        "error",
        "TSV043",
        'toDateTime("2026-10-04T18:00")',
        `'+' needs a number, but 'toDateTime("2026-10-04T18:00")' is a date and time. Write the date and time first. ${movedBy("datetime", "+")}`,
      ],
    ],
  },
  {
    source: 'let r = "x" + toDate("2026-10-04")',
    named: ["D22"],
    today: [
      ["error", "TSV043", '"x" + toDate("2026-10-04")', `${JOINS("a date")}, as in "x\${value}".`],
    ],
    candidate: [["error", "TSV043", 'toDate("2026-10-04")', `${JOINS("a date")}.`]],
  },
  // D22: each operand fits a row in its own position but no row takes both, an error over the operation
  {
    source: 'let r = toDateTime("2026-10-04T18:00") + 1',
    named: ["D22"],
    today: [
      [
        "error",
        "TSV043",
        'toDateTime("2026-10-04T18:00") + 1',
        "'+' adds only a duration to a date and time, not a whole number (integer). Give the number a unit, such as '1 s'.",
      ],
    ],
    candidate: [
      [
        "error",
        "TSV043",
        'toDateTime("2026-10-04T18:00") + 1',
        `'+' cannot combine a date and time and a whole number (integer). ${movedBy("datetime", "+")}`,
      ],
    ],
  },
  {
    source: 'let r = toDate("2026-10-04") + "x"',
    named: ["D22"],
    today: [
      ["error", "TSV043", 'toDate("2026-10-04") + "x"', `${JOINS("a date")}, as in "\${value}x".`],
    ],
    candidate: [["error", "TSV043", 'toDate("2026-10-04") + "x"', `${JOINS("a date")}.`]],
  },
  {
    source: 'let r = toDate("2026-10-04") + 1',
    named: [],
    today: [
      [
        "error",
        "TSV043",
        'toDate("2026-10-04") + 1',
        `'+' cannot combine a date and a whole number (integer). ${movedBy("date", "+")}`,
      ],
    ],
    candidate: [
      [
        "error",
        "TSV043",
        'toDate("2026-10-04") + 1',
        `'+' cannot combine a date and a whole number (integer). ${movedBy("date", "+")}`,
      ],
    ],
  },
  {
    source: 'let r = toDate("2026-10-04") - 1',
    named: [],
    today: [
      [
        "error",
        "TSV043",
        'toDate("2026-10-04") - 1',
        `'-' cannot combine a date and a whole number (integer). ${movedBy("date", "-")}`,
      ],
    ],
    candidate: [
      [
        "error",
        "TSV043",
        'toDate("2026-10-04") - 1',
        `'-' cannot combine a date and a whole number (integer). ${movedBy("date", "-")}`,
      ],
    ],
  },
  // D22: neither operand fits, an error at each
  {
    source: "let r = toBoolean(hostValue) + false",
    named: ["D22"],
    today: [["error", "TSV043", "toBoolean(hostValue) + false", BOTH_BOOLEANS("+")]],
    candidate: [
      ["error", "TSV043", "toBoolean(hostValue)", `${JOINS("true or false (boolean)")}.`],
      ["error", "TSV043", "false", `${JOINS("true or false (boolean)")}.`],
    ],
  },
  {
    source: "let r = false + toBoolean(hostValue)",
    named: ["D22"],
    today: [["error", "TSV043", "false + toBoolean(hostValue)", BOTH_BOOLEANS("+")]],
    candidate: [
      ["error", "TSV043", "false", `${JOINS("true or false (boolean)")}.`],
      ["error", "TSV043", "toBoolean(hostValue)", `${JOINS("true or false (boolean)")}.`],
    ],
  },
  {
    source: "let r = toBoolean(hostValue) * false",
    named: ["D22"],
    today: [["error", "TSV043", "toBoolean(hostValue) * false", BOTH_BOOLEANS("*")]],
    candidate: [
      ["error", "TSV043", "toBoolean(hostValue)", TIMES("toBoolean(hostValue)")],
      ["error", "TSV043", "false", TIMES("false")],
    ],
  },
  {
    source: "let r = false * toBoolean(hostValue)",
    named: ["D22"],
    today: [["error", "TSV043", "false * toBoolean(hostValue)", BOTH_BOOLEANS("*")]],
    candidate: [
      ["error", "TSV043", "false", TIMES("false")],
      ["error", "TSV043", "toBoolean(hostValue)", TIMES("toBoolean(hostValue)")],
    ],
  },
  // a written author parameter, with today's error; a construct around the call the route refuses: a case that cannot
  // match
  {
    source: "function f(n: string) {\n  say n\n}\nf(toInteger(hostValue))",
    named: [],
    today: [
      [
        "error",
        "TSV041",
        "toInteger(hostValue)",
        `'f' takes 'n' as text (string), so it cannot take a whole number (integer). To show it as text, write "\${value}".`,
      ],
    ],
    candidate: [
      [
        "error",
        "TSV041",
        "toInteger(hostValue)",
        `'f' takes 'n' as text (string), so it cannot take a whole number (integer). To show it as text, write "\${value}".`,
      ],
    ],
  },
  {
    source: 'switch toInteger(hostValue) {\n  case "a" { say "a" }\n}',
    named: ["construct"],
    today: [
      [
        "error",
        "TSV049",
        'case «"a"»',
        'This case can never match: the switched value is a whole number (integer), but "a" is text (string). Use a case value of the same type.',
      ],
    ],
    candidate: { refused: "this case", at: 'case «"a"»' },
  },
  // D24: a result's place takes `null` later, which makes it optional (V30 §12); `let r = 1` / `r = null` alike at main
  {
    source: "let r = toInteger(hostValue)\nr = null",
    named: ["D24"],
    today: [
      [
        "error",
        "TSV041",
        "null",
        "'r' holds a whole number (integer), so it cannot be set to null. To allow null, declare it as 'let r: integer? = ...'.",
      ],
    ],
    candidate: [],
  },
  // D25: a speaker's `heShe` takes text (V30 §37); `player.heShe = 3` alike at main
  {
    source: "player.heShe = toInteger(hostValue)",
    named: ["D25"],
    today: [],
    candidate: [
      [
        "error",
        "TSV043",
        "toInteger(hostValue)",
        "The speaker's heShe takes text (string), but this is a whole number (integer).",
      ],
    ],
  },
  // the forms that stop before the analysis, alike on both routes
  {
    source: "let r = toInteger(hostValue, default: 0, default: 1)",
    named: [],
    today: [
      ["error", "TSV023", "0, «default»", "Argument 'default' is given twice. Remove one of them."],
    ],
    candidate: [
      ["error", "TSV023", "0, «default»", "Argument 'default' is given twice. Remove one of them."],
    ],
  },
  {
    source: "let r = toInteger(default: 0, hostValue)",
    named: [],
    today: [
      [
        "error",
        "TSP019",
        "hostValue",
        "A positional argument may not follow a named argument. Move it before the named arguments, or name it too.",
      ],
    ],
    candidate: [
      [
        "error",
        "TSP019",
        "hostValue",
        "A positional argument may not follow a named argument. Move it before the named arguments, or name it too.",
      ],
    ],
  },
];

/**
 * The runs: outside data that does not convert stops the script at the call on both routes (V30 §13); where a row
 * gives a host value that converts, what the script then says.
 */
const RUNS: readonly {
  readonly source: string;
  readonly call: string;
  readonly converts?: readonly [hostValue: string, says: readonly string[]];
}[] = [
  { source: 'let r = toInteger(hostValue)\nsay "${r}"', call: "toInteger(hostValue)" },
  {
    source: 'let r = toDateTime(toDate("2026-10-04"), hostValue)',
    call: 'toDateTime(toDate("2026-10-04"), hostValue)',
  },
  {
    source: 'let r = toDateTime(hostValue, toTime("14:30"))',
    call: 'toDateTime(hostValue, toTime("14:30"))',
  },
  // an ordered result, which the records' runs hold back (`type-core-candidate-records.test.ts`, `RUNS_HELD`)
  {
    source: 'let r = toDate(hostValue) < toDate("2026-10-24")\nsay "${r}"',
    call: "toDate(hostValue)",
    converts: ["2026-10-23", ["true"]],
  },
];

test("each conversion's answers without a default are its row's pair, stated before either compiler runs, alike in the four modes", (t) => {
  const conversions = Object.entries(CONVERSIONS)
    .filter(([name, conversion]) => conversion.takes === "value" && name !== "toString")
    .map(([name]) => name);
  assert.deepEqual(
    conversions.filter((name) => !CONVERTING.some((row) => row.name === name)),
    [],
  );
  const failures: string[] = [];
  const counts = new Map<string, number>();
  const judge = (source: string, pair: Pair, named: readonly string[], kind: string) => {
    const found = differences(pair, compiled(source));
    if (found.length > 0) failures.push(`${JSON.stringify(source)}: ${found.join("; ")}`);
    const key = `${kind} ${named.length === 0 ? "equal" : [...named].sort().join("+")}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  };
  for (const form of formsOf(sampled(VALUES)))
    for (const place of sampled(PLACES)) {
      const row = generated(form, place);
      judge(row.source, row.pair, row.named, "generated");
    }
  for (const row of WITNESSES) {
    const { source, pair } = witnessed(row);
    judge(source, pair, row.named, "witness");
  }
  assert.deepEqual(failures, []);
  t.diagnostic(`rows: ${JSON.stringify(Object.fromEntries([...counts].sort()))}`);
});

test("outside data that does not convert stops the script with TSR058 over the call, and data that converts runs as written", () => {
  for (const { source: body, call, converts } of RUNS) {
    const source = `${body}\nexit\n`;
    const start = source.indexOf(call);
    const plan = compileProject([{ path: "main.tease", source }], OPTIONS).plan;
    assert.ok(plan !== null, source);
    assert.equal(
      runGlobals(plan, { hostValue: "x" }).failure,
      `TSR058@${start}:${start + call.length}`,
      source,
    );
    if (converts === undefined) continue;
    const [hostValue, says] = converts;
    const ran = runGlobals(plan, { hostValue });
    assert.deepEqual(
      { failure: ran.failure, says: ran.said.map((said) => said.text) },
      { failure: null, says },
      `${source} with ${hostValue}`,
    );
  }
});

test("a conversion's pair rejects each planted wrong row", () => {
  // planted wrong rows: a clean candidate beside today's TSV043, a refusal beside a clean today, a pair part refused
  // at the other part, TSV041 for today's TSV043
  const planted = (body: string, wrong: (real: Pair, source: string) => Pair) => {
    const source = `${body}\nexit\n`;
    const real = compiled(source);
    assert.notDeepEqual(differences(wrong(real, source), real), [], `planted: ${body}`);
  };
  planted("let r = toInteger(true)", (real) => ({ ...real, candidate: answered([]) }));
  planted("let r = toInteger(hostValue)", (real, source) => ({
    ...real,
    candidate: { refused: SHAPE, ...spanIn(source, "toInteger(hostValue)") },
  }));
  planted("let r = toDateTime(getDate(), true)", (real, source) => ({
    ...real,
    candidate: { refused: ARGUMENT, ...spanIn(source, "getDate()") },
  }));
  planted("let n: boolean = hostValue\nlet r = toInteger(n)", (real) => ({
    ...real,
    today:
      "refused" in real.today
        ? real.today
        : answered(real.today.items.map((item) => ({ ...item, code: "TSV041" }))),
  }));
  // and a plain call answering otherwise than its `default:` control (D15): refused at its argument, as a pair part is
  const optional = D15_SINGLES.find((row) => row.known !== true && row.argument === "n")!;
  for (const { source, pair } of d15Rows(optional).map(witnessed)) {
    assert.deepEqual(differences(pair, compiled(source)), [], source);
    const refused = { refused: ARGUMENT, ...spanIn(source, "toInteger(«n»") };
    assert.notDeepEqual(
      differences(pair, { ...pair, candidate: refused }),
      [],
      `planted: ${source}`,
    );
  }
});
