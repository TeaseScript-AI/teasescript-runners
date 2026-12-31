// The candidate route's fixed results (#3968): the closed list of methods whose call gives one value of its kind
// whatever the receiver, held to the contract tables, and the answers V30 and ADR 0021 give where such a result meets
// its uses, each stated beforehand, in one mode, but the cells left out under an issue (`excluded`, `formExcluded`) or
// held under one (`HELD`); the stand-alone rows, in the four modes, are `type-core-candidate-fixed-results-rows`.

import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import test from "node:test";

import { compileProjectWithBackend } from "../../../src/compiler.js";
import { DICT_METHODS } from "../../../src/dict-operations.js";
import { handleMethodNames } from "../../../src/handle-members.js";
import { LIST_METHODS } from "../../../src/list-methods.js";
import { TEMPORAL_METHODS } from "../../../src/temporal-builtins.js";
import { TEXT_METHODS } from "../../../src/text-operations.js";
import { CORE_BACKEND } from "../../../src/type-inference/core/backend.js";
import { FIXED_RESULTS, tablesResult } from "../../../src/type-inference/core/method-categories.js";
import { sampled, SWEEP } from "../../helpers/sweep.js";
import {
  alignedCalls,
  alignedDifferences,
  answer,
  MAIN,
  rejects,
  sideDifferences,
  spanIn,
  type Answer,
  type Check,
  type Item,
  type Span,
  type StatedSide,
} from "../../helpers/type-core-answer-pairs.js";

/** The methods whose result is fixed, with their kinds: text's, a collection's, a date or time value's (r4-463). */
const FIXED = {
  contains: "boolean",
  startsWith: "boolean",
  endsWith: "boolean",
  matches: "boolean",
  count: "integer",
  toSeconds: "integer",
  toMilliseconds: "integer",
  join: "string",
  uppercase: "string",
  lowercase: "string",
  trim: "string",
  trimStart: "string",
  trimEnd: "string",
  uppercaseFirst: "string",
  substring: "string",
  replace: "string",
  repeat: "string",
  padStart: "string",
  padEnd: "string",
  toISO: "string",
  formatDate: "string",
  formatTime: "string",
  formatDateTime: "string",
  toAbsoluteDateTime: "absoluteDateTime",
  toDateTime: "datetime",
} as const;
const sorted = (entries: readonly (readonly [string, string])[]): string[] =>
  entries.map(([name, kind]) => `${name}: ${kind}`).sort();

test("the fixed results are the 25 listed, and the contract tables qualify exactly those", () => {
  assert.deepEqual(sorted(Object.entries(FIXED_RESULTS)), sorted(Object.entries(FIXED)));
  const names = new Set([
    ...Object.keys(TEXT_METHODS),
    ...Object.keys(LIST_METHODS),
    ...Object.keys(DICT_METHODS),
    ...Object.keys(TEMPORAL_METHODS),
    ...handleMethodNames(),
  ]);
  const qualified = [...names].flatMap((name) => {
    const kind = tablesResult(name);
    return kind === undefined ? [] : [[name, kind] as const];
  });
  assert.deepEqual(sorted(qualified), sorted(Object.entries(FIXED)));
});

const GLOBALS = { globals: ["hostValue", "hostOther"] };

/** Each fixed method's result kind (`FIXED`), a receiver kind that has it, and its literal arguments in the hole. */
type Kind = (typeof FIXED)[keyof typeof FIXED];
type ReceiverKind = "string" | "list" | "absoluteDateTime" | "datetime";
const CALLS: Readonly<
  Record<keyof typeof FIXED, { readonly on: ReceiverKind; readonly args: string }>
> = {
  contains: { on: "string", args: '"a"' },
  startsWith: { on: "string", args: '"a"' },
  endsWith: { on: "string", args: '"a"' },
  matches: { on: "string", args: "/a/" },
  count: { on: "string", args: '"a"' },
  toSeconds: { on: "absoluteDateTime", args: "" },
  toMilliseconds: { on: "absoluteDateTime", args: "" },
  join: { on: "list", args: '","' },
  uppercase: { on: "string", args: "" },
  lowercase: { on: "string", args: "" },
  trim: { on: "string", args: "" },
  trimStart: { on: "string", args: "" },
  trimEnd: { on: "string", args: "" },
  uppercaseFirst: { on: "string", args: "" },
  substring: { on: "string", args: "0, 1" },
  replace: { on: "string", args: '"a", "b"' },
  repeat: { on: "string", args: "2" },
  padStart: { on: "string", args: '3, "x"' },
  padEnd: { on: "string", args: '3, "x"' },
  toISO: { on: "absoluteDateTime", args: "" },
  formatDate: { on: "absoluteDateTime", args: "" },
  formatTime: { on: "absoluteDateTime", args: "" },
  formatDateTime: { on: "absoluteDateTime", args: "" },
  toAbsoluteDateTime: { on: "datetime", args: "" },
  toDateTime: { on: "absoluteDateTime", args: "" },
};
type Method = keyof typeof CALLS;

/** Per receiver kind: its written type, the test that narrows an outside value to it, and a known value of it. */
const RECEIVERS: Readonly<
  Record<
    ReceiverKind,
    {
      readonly type: string;
      readonly test: string;
      readonly known: string;
      /** The null check's fallback, as its fix names it for this kind. */
      readonly fallback?: string;
    }
  >
> = {
  string: {
    type: "string",
    test: "string",
    known: '"abc"',
    fallback: `, as in '(p otherwise "")'`,
  },
  list: { type: "string[]", test: "list", known: '["a"]' },
  absoluteDateTime: {
    type: "absoluteDateTime",
    test: "absoluteDateTime",
    known: "getAbsoluteDateTime()",
  },
  datetime: { type: "datetime", test: "datetime", known: "getDateTime()" },
};

/** Per result kind: the control, a known call of that kind, and the kinds and values the uses take. */
const KINDS: Readonly<
  Record<
    Kind,
    {
      readonly control: string;
      readonly misfit: "date" | "integer" | "string";
      readonly wider: string;
      readonly literal: string;
      readonly calculation: (call: string) => string;
    }
  >
> = {
  boolean: {
    control: "chance(50)",
    misfit: "integer",
    wider: "boolean?",
    literal: '"x"',
    calculation: (c) => `${c} and true`,
  },
  integer: {
    control: "round(2.5)",
    misfit: "date",
    wider: "number",
    literal: '"x"',
    calculation: (c) => `${c} + 1`,
  },
  string: {
    control: "toString(3)",
    misfit: "integer",
    wider: "string?",
    literal: "3",
    calculation: (c) => `${c} + "x"`,
  },
  datetime: {
    control: "getDateTime()",
    misfit: "string",
    wider: "datetime?",
    literal: '"x"',
    calculation: (c) => `${c} + 1 calendar day`,
  },
  absoluteDateTime: {
    control: "getAbsoluteDateTime()",
    misfit: "string",
    wider: "absoluteDateTime?",
    literal: '"x"',
    calculation: (c) => `${c} + 1 h`,
  },
};

/**
 * Where the receiver's value comes from: lines before, block openers, the value, and whether it is outside data the
 * analysis cannot know there (ADR 0021 rule 1.7), and whether the uses stand in a function of a written parameter.
 */
interface Origin {
  readonly pre: readonly string[];
  readonly open: readonly string[];
  readonly value: string;
  readonly outside: boolean;
  /** Outside data stored where a check when the script runs enforces the place's kind, so that kind past it. */
  readonly checked?: true;
  readonly narrowed?: true;
  readonly parameter?: true;
}
const ORIGINS: Readonly<Record<string, (r: ReceiverKind) => Origin>> = {
  known: (r) => ({ pre: [], open: [], value: RECEIVERS[r].known, outside: false }),
  outside: () => ({ pre: [], open: [], value: "hostValue", outside: true }),
  "outside, tested": (r) => ({
    pre: [],
    open: [`if hostValue is ${RECEIVERS[r].test} {`],
    value: "hostValue",
    outside: false,
    narrowed: true,
  }),
  "written from outside": (r) => ({
    pre: [`let a: ${RECEIVERS[r].type} = hostValue`],
    open: [],
    value: "a",
    outside: false,
  }),
  "outside, filled in a branch": (r) => ({
    pre: ["let a = hostOther", `if hostValue is boolean { a = ${RECEIVERS[r].known} }`],
    open: [],
    value: "a",
    // (the store of `hostOther` is checked against the kind line 2 decides: V30 §12, ADR 0021 rules 1.1 and 1.7)
    outside: false,
    checked: true,
  }),
  "a written parameter": () => ({ pre: [], open: [], value: "h", outside: false, parameter: true }),
};

/** The receiver's form over the origin's value `v` of kind `t`: lines before, block openers, the receiver. */
interface Presence {
  readonly pre: readonly string[];
  readonly open: readonly string[];
  readonly receiver: string;
  /** A written `T?` with `null` on a way, unguarded or guarded by `!= null`. */
  readonly nullable?: "unguarded" | "guarded";
  /** An element of a list: the origin's value through a list literal. */
  readonly listed?: true;
}
const MAYBE_NULL = (v: string, r: ReceiverKind) => [
  `let p: ${RECEIVERS[r].type}? = ${v}`,
  "if hostOther is string { p = null }",
];
const MAYBE_EMPTY = (v: string) => [`let xs = [${v}]`, "if hostOther is string { xs = [] }"];
const PRESENCES: Readonly<Record<string, (v: string, r: ReceiverKind) => Presence>> = {
  "on every way": (v) => ({ pre: [], open: [], receiver: v }),
  "an element of a list that may be emptied": (v) => ({
    pre: MAYBE_EMPTY(v),
    open: [],
    receiver: "xs[0]",
    listed: true,
  }),
  "get with a default": (v, r) => ({
    pre: MAYBE_EMPTY(v),
    open: [],
    receiver: `xs.get(0, default: ${RECEIVERS[r].known})`,
    listed: true,
  }),
  "T? with null on a way": (v, r) => ({
    pre: MAYBE_NULL(v, r),
    open: [],
    receiver: "p",
    nullable: "unguarded",
  }),
  "T? guarded": (v, r) => ({
    pre: MAYBE_NULL(v, r),
    open: ["if p != null {"],
    receiver: "p",
    nullable: "guarded",
  }),
  "T? with otherwise": (v, r) => ({
    pre: MAYBE_NULL(v, r),
    open: [],
    receiver: `(p otherwise ${RECEIVERS[r].known})`,
  }),
};

/**
 * A use of the call `C`: its lines; whether a lazy default evaluates it; whether the null check's fix writes the use's
 * statement under a guard (`checkFix`'s `guardForms`: one that can stand in the guard's block, as a store into a name
 * declared before it, a `say` or a call).
 */
interface Use {
  readonly lines: readonly string[];
  readonly lazy?: true;
  readonly guarded?: true;
  /** Lines before all others: a function the use calls (a function is declared at the top level only). */
  readonly top?: readonly string[];
  /** The kind a function returns, whose body the cell's lines are (`return C` among them). */
  readonly returns?: Kind;
  /** Where its lines read only top-level names: a default reads no block's or function's names. */
  readonly topLevel?: true;
}
const USES: Readonly<Record<string, (kind: Kind) => Use>> = {
  "a start value, then an outside store": () => ({
    lines: ["let s = C", "s = hostOther", 'say "${s}"'],
  }),
  "a start value, then a misfit literal": (k) => ({
    lines: ["let s = C", `s = ${KINDS[k].literal}`],
  }),
  "the first value after a declaration": () => ({
    lines: ["let n = null", "n = C", "n = hostOther", 'say "${n}"'],
    guarded: true,
  }),
  "after an outside store": () => ({
    lines: ["let n = hostOther", "n = C", 'say "${n}"'],
    guarded: true,
  }),
  "a copy": () => ({ lines: ["let s = C", "let t = s", "t = hostOther", 'say "${t}"'] }),
  "an element": () => ({ lines: ["let ys = [C]", "ys[0] = hostOther", 'say "${ys[0]}"'] }),
  "a property": () => ({ lines: ["let o = { v: C }", "o.v = hostOther", 'say "${o.v}"'] }),
  "a typed store": (k) => ({ lines: [`let r: ${k} = C`] }),
  "a wider typed store": (k) => ({ lines: [`let r: ${KINDS[k].wider} = C`] }),
  "a misfit typed store": (k) => ({ lines: [`let r: ${KINDS[k].misfit} = C`] }),
  "a calculation": (k) => ({ lines: [`let r: ${k} = ${KINDS[k].calculation("C")}`] }),
  "a condition": () => ({ lines: ['if C { say "y" }'] }),
  "a list index": () => ({ lines: ["let r = [1][C]"] }),
  "an interpolation": () => ({ lines: ['say "v ${C}"'], guarded: true }),
  "a parse's default": (k) => ({
    lines: ["let e = fromJson(hostOther, default: C)", `let r: ${k} = e`],
    lazy: true,
  }),
  "a load's default": (k) => ({
    lines: ['let e = load "k", default: C', `let r: ${k} = e`],
    lazy: true,
  }),
  // (E1, E8: a method's argument and receiver; E4: a function's written argument, default and result)
  "an outer method's argument": () => ({ lines: ['let r = "x".repeat(C)'] }),
  "an outer method's receiver": () => ({ lines: ["let r = C.trim()"] }),
  "a typed function argument": (k) => ({
    top: [`function use(n: ${k}) {`, "  let m = n", "}"],
    lines: ["use(C)"],
    guarded: true,
  }),
  "a typed default": (k) => ({
    lines: [`function use(n: ${k} = C) {`, "  let m = n", "}", "use()"],
    topLevel: true,
  }),
  "a typed result": (k) => ({ lines: ["return C"], returns: k }),
};

interface Cell {
  readonly method: Method;
  readonly origin: string;
  readonly presence: string;
  readonly use: string;
}

/**
 * Cells whose answer a known defect decides, each left out whole under its issue, not asserted, as no test freezes a
 * defect: the issue's repair returns them with their whole stated answer.
 */
function excluded(cell: Cell): string | null {
  const { origin, presence, use } = sources(cell);
  if (origin.narrowed && presence.nullable === "unguarded")
    return "#3987: a T? place filled from a tested outside value";
  if (
    use.lazy &&
    ((origin.narrowed && presence.receiver === origin.value) || presence.nullable === "guarded")
  )
    return "#3990: a test's narrowing lost inside a lazy default";
  if (cell.use === "a typed default" && presence.nullable === "unguarded")
    return "#4087: a typed default reading a T? set to null on a way warns";
  return null;
}

/** A cell's two sources, the method call's and the control's, and each call's span. */
function sources(cell: Cell): {
  readonly method: string;
  readonly control: string;
  readonly at: Span;
  readonly presence: Presence;
  readonly origin: Origin;
  readonly use: Use;
} {
  const kind = FIXED[cell.method];
  const r = CALLS[cell.method].on;
  const origin = ORIGINS[cell.origin]!(r);
  const presence = PRESENCES[cell.presence]!(origin.value, r);
  const use = USES[cell.use]!(kind);
  const depth = origin.open.length + presence.open.length;
  const body = [
    ...origin.pre,
    ...origin.open,
    ...presence.pre,
    ...presence.open,
    ...use.lines.map((line) => "  ".repeat(depth) + line),
    ...Array.from({ length: depth }, () => "}"),
  ];
  // (a returning body ends in a known value of its kind where `return C` stands in a block, so every way returns)
  const result = use.returns === undefined ? "" : `: ${use.returns}`;
  const fallback =
    use.returns !== undefined && depth > 0 ? [`  return ${KINDS[use.returns].control}`] : [];
  const lines = origin.parameter
    ? [
        `function read(h: ${RECEIVERS[r].type})${result} {`,
        ...body.map((line) => `  ${line}`),
        ...fallback,
        "}",
        `${use.returns === undefined ? "" : "let r = "}read(${RECEIVERS[r].known})`,
      ]
    : use.returns !== undefined
      ? [
          `function give${result} {`,
          ...body.map((line) => `  ${line}`),
          ...fallback,
          "}",
          "let r = give()",
        ]
      : body;
  const aligned = alignedCalls(
    [...(use.top ?? []), ...lines, "exit", ""].join("\n"),
    KINDS[kind].control,
    `${presence.receiver}.${cell.method}(${CALLS[cell.method].args})`,
  );
  return { ...aligned, presence, origin, use };
}

/** The 1-based line of `text`'s one occurrence in `source`. */
const lineOf = (source: string, text: string): number => {
  const index = source.indexOf(text);
  assert.ok(index !== -1 && index === source.lastIndexOf(text), `${text} in ${source}`);
  return source.slice(0, index).split("\n").length;
};

/**
 * The receiver's own diagnostics at the call, stated from V30 and ADR 0021: outside data the analysis cannot know, a
 * method it may lack, a warning with the runtime's check (rule 1.7); a `T?` with `null` on an unguarded way, the null
 * check's error (rule 1.9, V30 §13). A known, tested, written or guarded receiver owes none, but a tested list with
 * unknown elements still owes `join`'s warning. `outside` states a held cell's answer (`heldOutside`).
 */
function receiverItems(
  cell: Cell,
  s: ReturnType<typeof sources>,
  outside = s.origin.outside,
): Item[] {
  const { at, method: source, presence, origin, use } = s;
  if (presence.nullable === "unguarded") {
    const statement = source
      .slice(source.lastIndexOf("\n", at.start) + 1, source.indexOf("\n", at.end))
      .trim();
    // (ADR 0021 rules 1.9, 3.5, V30 §18: a guard and a written fallback only where the use's statement is otherwise
    // valid; else in words)
    const [from, to] = [source.lastIndexOf("\n", at.start) + 1, source.indexOf("\n", at.end)];
    const valid = !useItems(cell, source, at, true).some(
      (each) => each.severity === "error" && from <= each.start && each.end <= to,
    );
    const written = valid ? RECEIVERS[CALLS[cell.method].on].fallback : undefined;
    const fallback = `a fallback${written ?? " of the same type with 'otherwise'"}`;
    const guarded =
      valid && (use.guarded || (cell.use === "a condition" && FIXED[cell.method] === "boolean"));
    const fix = guarded
      ? `Check 'p' first, as in 'if p != null { ${statement} }', or give ${fallback}.`
      : `Check that 'p' is not null first, or give ${fallback}.`;
    return [
      {
        severity: "error",
        code: "TSV043",
        ...at,
        sentence: `'p' must be checked for null before it is used here: it is set to null on line ${lineOf(source, "p = null")}. ${fix}`,
      },
    ];
  }
  const items: Item[] = [];
  if (outside && presence.nullable === undefined && !presence.receiver.startsWith("("))
    items.push({
      severity: "warning",
      code: "TSV043",
      ...at,
      sentence:
        `'${presence.receiver}' may not have method '${cell.method}' here. If it does not, the Tease stops with an error ` +
        `at this line. '${presence.receiver}' comes from outside the script, so its type is known only when the script runs.`,
    });
  // (a list whose elements may be outside data: tested as a list, directly or through a list literal, or a default's
  // `get` from one that holds an outside value; `join` takes only some kinds of element, so it warns, rule 1.7)
  const unknownElements =
    (origin.narrowed && (presence.receiver === origin.value || presence.listed === true)) ||
    (outside && cell.presence === "get with a default");
  if (CALLS[cell.method].on === "list" && unknownElements)
    items.push({
      severity: "warning",
      code: "TSV042",
      ...at,
      sentence:
        "join() can only join text, numbers, true or false, null, durations, angles, date and time values, script " +
        `references, and regexes, but '${presence.receiver}' may hold values of another type here. If it does, the ` +
        "Tease stops with an error at this line.",
    });
  return items;
}

/** A kind as a sentence starts with it. */
const NAMED = {
  integer: "A whole number (integer)",
  string: "Text (string)",
  boolean: "True or false (boolean)",
  datetime: "A date and time",
  absoluteDateTime: "An absolute date and time",
} as const;

const DESCRIBED = {
  integer: "a whole number (integer)",
  string: "text (string)",
  datetime: "a date and time",
  absoluteDateTime: "an absolute date and time",
  boolean: "true or false (boolean)",
  date: "a date",
} as const;

/** Result-use diagnostics whose sentence names the written call, and the misfit errors that decide plan presence. */
function useItems(cell: Cell, source: string, at: Span, hasReceiverItem: boolean): Item[] {
  const kind = FIXED[cell.method];
  const call = source.slice(at.start, at.end);
  const error = (code: string, sentence: string, where: Span = at): Item => ({
    severity: "error",
    code,
    ...where,
    sentence,
  });
  const fix = (name: string, type: string): string =>
    hasReceiverItem
      ? `declare it with the type '${type}'.`
      : `declare it as 'let ${name}: ${type} = ${call}'.`;
  switch (cell.use) {
    case "a condition":
      if (kind === "boolean") return [];
      return [
        error(
          "TSV043",
          `A condition must be true or false (boolean), but '${call}' is ${DESCRIBED[kind]}.` +
            (kind === "integer" || kind === "string" ? " Compare it instead." : ""),
        ),
      ];
    case "a list index":
      return kind === "integer"
        ? []
        : [
            error(
              "TSV043",
              `A list index must be a whole number (integer), but '${call}' is ${DESCRIBED[kind]}. Use a whole number here.`,
            ),
          ];
    case "a misfit typed store": {
      const misfit = KINDS[kind].misfit;
      return [
        error(
          "TSV041",
          `'r' is declared as ${DESCRIBED[misfit]}, so it cannot take ${DESCRIBED[kind]}. To allow both, ${fix("r", `${misfit} | ${kind}`)}`,
        ),
      ];
    }
    case "a start value, then a misfit literal": {
      const literal = KINDS[kind].literal;
      const other = literal === "3" ? "integer" : "string";
      const declarationLine = source.slice(0, at.start).split("\n").length;
      const suggestion =
        kind === "integer" || kind === "boolean"
          ? `To allow both, ${fix("s", `${kind} | string`)}`
          : kind === "string"
            ? `To show '3' as text, write '"\${3}"'. To keep different types in one variable, list them where you declare it, as in 'let answer: string | integer = "yes"'. If a use needs just one type, keep the other values in a separate variable.`
            : `Convert the text with the ${kind === "datetime" ? "toDateTime" : "toAbsoluteDateTime"} function.`;
      return [
        error(
          "TSV041",
          `'s' holds ${DESCRIBED[kind]} since line ${declarationLine}, so it cannot take ${DESCRIBED[other]}. ${suggestion}`,
          spanIn(source, `s = «${literal}»`),
        ),
      ];
    }
    case "an outer method's argument":
      return kind === "integer"
        ? []
        : [
            error(
              "TSV043",
              `repeat() needs a whole number (integer) for 'count', but '${call}' is ${DESCRIBED[kind]}.` +
                (kind === "string" ? " Convert the text with the toInteger function." : ""),
            ),
          ];
    case "an outer method's receiver":
      return kind === "string"
        ? []
        : [
            error(
              "TSV043",
              `${NAMED[kind]} has no method 'trim', so '${call}.trim()' cannot be used. Convert the value to text first with the toString function.`,
              { start: at.start, end: at.end + ".trim()".length },
            ),
          ];
    default:
      return [];
  }
}

/** Each boolean call's value on its receiver kind's known value, by V30 §8's text tables (`matches`: the whole text). */
const ON_KNOWN: Readonly<Partial<Record<Method, boolean>>> = {
  contains: true,
  startsWith: true,
  endsWith: false,
  matches: false,
};

/**
 * The warning a condition owes when its call's receiver is written as the known value: where the call is false
 * (`ON_KNOWN`), its block never runs (V30 §30, TSV065). This oracle states it for those written receivers only.
 */
function neverRuns(method: Method, source: string, at: Span): Item[] {
  if (FIXED[method] !== "boolean") return [];
  const value = ON_KNOWN[method];
  assert.ok(value !== undefined, `${method} has no stated value on a known receiver`);
  if (value) return [];
  return [
    {
      file: MAIN,
      severity: "warning",
      code: "TSV065",
      ...spanIn(source, '{ «say "y"» }'),
      sentence: `This code never runs, because the condition on line ${source.slice(0, at.start).split("\n").length} is never true. Remove it, or change the condition.`,
    },
  ];
}

/** A second file of every cell's project, whose diagnostic and check both sides share. */
const OTHER = {
  path: "other.tease",
  source: 'function other {\n  let o: integer = hostOther\n  say "${o}"\n}\n',
};

const compiled = (source: string): Answer => {
  const files = [{ path: MAIN, source }, OTHER];
  return answer(() => compileProjectWithBackend(files, GLOBALS, CORE_BACKEND), files, true);
};

/**
 * The cells past a checked store whose receiver the checker still warns of as outside data, where V30 gives no such
 * warning (#7534, the rest of #5272): all but text read directly. Each asserts that answer, failing when it changes.
 */
const HELD = {
  issue: 7534,
  v30: "no warning of the receiver's own, as its store's check enforces its kind",
} as const;
function heldOutside(cell: Cell, s: ReturnType<typeof sources>): boolean {
  if (s.origin.checked !== true) return false;
  if (CALLS[cell.method].on === "string" && cell.presence === "on every way") return false;
  return JSON.stringify(receiverItems(cell, s, true)) !== JSON.stringify(receiverItems(cell, s));
}

function pair(cell: Cell) {
  const s = sources(cell);
  const held = heldOutside(cell, s);
  const own = receiverItems(cell, s, held || s.origin.outside);
  const fixed =
    cell.use === "a condition" && s.presence.receiver === RECEIVERS[CALLS[cell.method].on].known
      ? neverRuns(cell.method, s.method, s.at)
      : [];
  const stated = (items: readonly Item[]): StatedSide => ({
    plan: !items.some((item) => item.severity === "error"),
    items,
  });
  const expected = {
    control: stated(useItems(cell, s.control, s.at, false)),
    method: stated([...own, ...useItems(cell, s.method, s.at, own.length !== 0), ...fixed]),
  };
  const actual = { control: compiled(s.control), method: compiled(s.method) };
  return {
    actual,
    source: s.method,
    held,
    compare: (answers = actual) => alignedDifferences(s, [OTHER], expected, answers),
  };
}

const AXES = {
  // EVIDENCE: invariant: `Method` is `CALLS`' keys.
  methods: Object.keys(CALLS) as Method[],
  origins: Object.keys(ORIGINS),
  presences: Object.keys(PRESENCES),
  uses: Object.keys(USES),
};
/** Whether a cell is a source: a use of top-level names only where the receiver opens no block and is no parameter. */
function isSource(cell: Cell): boolean {
  const { origin, presence, use } = sources(cell);
  return !use.topLevel || (origin.open.length + presence.open.length === 0 && !origin.parameter);
}
const product = (axes: typeof AXES): Cell[] =>
  axes.methods
    .flatMap((method) =>
      axes.origins.flatMap((origin) =>
        axes.presences.flatMap((presence) =>
          axes.uses.map((use) => ({ method, origin, presence, use })),
        ),
      ),
    )
    .filter(isSource);

test("the eight methods and their results are V30 §35's", () => {
  assert.deepEqual(
    Object.fromEntries(
      Object.entries(TEMPORAL_METHODS).map(([name, method]) => [name, method.result]),
    ),
    Object.fromEntries(
      Object.entries(FIXED).filter(([name]) => Object.hasOwn(TEMPORAL_METHODS, name)),
    ),
  );
});

test("each call outside the excluded cells answers as the known call of its result kind after the same lines, with its receiver's own diagnostics", () => {
  // (in the sample, also each method where a misfit store's error names its result kind, and the condition once)
  const known = { origin: "known", presence: "on every way" };
  const cells = [
    ...product({
      methods: sampled(AXES.methods),
      origins: sampled(AXES.origins),
      presences: sampled(AXES.presences),
      uses: sampled(AXES.uses),
    }),
    ...(SWEEP
      ? []
      : [
          ...AXES.methods.map((method) => ({ method, ...known, use: "a misfit typed store" })),
          { method: "toMilliseconds" as const, ...known, use: "a condition" },
        ]),
  ];
  const failures: string[] = [];
  for (const cell of cells) {
    if (excluded(cell) !== null) continue;
    const { compare, source, held } = pair(cell);
    const note = held ? `held under #${HELD.issue}, where V30 gives ${HELD.v30}:\n` : "";
    failures.push(...compare().map((each) => `${note}${source}\n${each}`));
  }
  // (every failure, where the first twelve below are not enough)
  const all = process.env["TEASESCRIPT_FAILURES_FILE"];
  if (all !== undefined) writeFileSync(all, failures.join("\n\n"));
  assert.equal(failures.length, 0, failures.slice(0, 12).join("\n"));
});

test("the comparison rejects a false test's warning on a true test", () => {
  const falseTest: Cell = {
    method: "endsWith",
    origin: "known",
    presence: "on every way",
    use: "a condition",
  };
  assert.deepEqual(pair(falseTest).compare(), []);
  const stated = sources(falseTest);
  const [warning] = neverRuns(falseTest.method, stated.method, stated.at);
  const trueTest = pair({ ...falseTest, method: "startsWith" });
  const real = trueTest.actual.method;
  assert.ok(warning !== undefined && !("refused" in real));
  const planted = { ...warning, ...spanIn(trueTest.source, '{ «say "y"» }') };
  rejects(
    () =>
      trueTest.compare({
        ...trueTest.actual,
        method: { ...real, items: [...real.items, planted] },
      }),
    "a false test's warning on a true test",
  );
});

/**
 * The operands inside the hole, a closed list: a `get`'s default on a known list of the method's receiver kind, and
 * `substring`'s start. `checked`: a host value stands where the route checks it when the program runs, so the side
 * that plans owes a `fallbackCheck` at that `get` (ADR 0021 rule 1.7); a host value as `substring`'s start owes its
 * warning only.
 */
interface Form {
  readonly site: "default" | "start";
  readonly bind: (known: string) => string | null;
  readonly operand: (known: string) => string;
  readonly checked: boolean;
  /** A host value as `substring`'s start, directly or by a name: its warning, rule 1.7. */
  readonly warns?: true;
}
const FORMS: Readonly<Record<string, Form>> = {
  "a default, a known value": {
    site: "default",
    bind: () => null,
    operand: (k) => k,
    checked: false,
  },
  "a default, a name of a known value": {
    site: "default",
    bind: (k) => `let d = ${k}`,
    operand: () => "d",
    checked: false,
  },
  "a default, a host value": {
    site: "default",
    bind: () => null,
    operand: () => "hostValue",
    checked: true,
  },
  "a default, a name of a host value": {
    site: "default",
    bind: () => "let d = hostValue",
    operand: () => "d",
    checked: true,
  },
  "a default, a read of a list made there": {
    site: "default",
    bind: () => null,
    operand: () => "[hostValue][0]",
    checked: true,
  },
  "a default, a host value with otherwise": {
    site: "default",
    bind: () => "let d = hostValue",
    operand: (k) => `d otherwise ${k}`,
    checked: true,
  },
  "a start, a literal": { site: "start", bind: () => null, operand: () => "1", checked: false },
  "a start, a name of a literal": {
    site: "start",
    bind: () => "let d = 1",
    operand: () => "d",
    checked: false,
  },
  "a start, a host value": {
    site: "start",
    bind: () => null,
    operand: () => "hostValue",
    checked: false,
    warns: true,
  },
  "a start, a name of a host value": {
    site: "start",
    bind: () => "let d = hostValue",
    operand: () => "d",
    checked: false,
    warns: true,
  },
  "a start, a default's get of a known value": {
    site: "start",
    bind: () => "let d = 0",
    operand: () => "[1].get(0, default: d)",
    checked: false,
  },
  "a start, a default's get of a host value": {
    site: "start",
    bind: () => "let d = hostValue",
    operand: () => "[1].get(0, default: d)",
    checked: true,
  },
};
/** The uses of a form's call: a store its kind fits, which plans, and a condition, which only a boolean fits. */
const FORM_USES: Readonly<Record<string, (kind: Kind) => string>> = {
  "a typed store": (k) => `let r: ${k} = C`,
  "a condition": () => 'if C { say "y" }',
};
/** What a `fallbackCheck` names as the type of a receiver kind's `get`. */
const GOT: Readonly<Record<ReceiverKind, string>> = {
  string: "string",
  list: "list<string>",
  absoluteDateTime: "absoluteDateTime",
  datetime: "datetime",
};

interface FormCell {
  readonly method: Method;
  readonly form: string;
  readonly use: string;
}

/**
 * A form cell's two sources and each side's whole stated answer: its diagnostics and checks, stated before compiling;
 * the route follows from them (a check one side owes: a direct row per side), and must agree with the form's
 * `checked` and the stated plan.
 */
function formRow(cell: FormCell) {
  const form = FORMS[cell.form];
  assert.ok(form !== undefined, `no operand form ${cell.form}`);
  const kind = FIXED[cell.method];
  const on = CALLS[cell.method].on;
  const known = RECEIVERS[on].known;
  const operand = form.operand(known);
  const got =
    form.site === "default" ? `[${known}].get(0, default: ${operand})` : "[1].get(0, default: d)";
  const call =
    form.site === "default"
      ? `${got}.${cell.method}(${CALLS[cell.method].args})`
      : `"abc".substring(${operand}, 2)`;
  assert.ok(
    form.site === "default" || cell.method === "substring",
    `${cell.form} on ${cell.method}`,
  );
  const bind = form.bind(known);
  const fixture = alignedCalls(
    [...(bind === null ? [] : [bind]), FORM_USES[cell.use]!(kind), "exit", ""].join("\n"),
    KINDS[kind].control,
    call,
  );
  const { at } = fixture;
  const useOf = (side: "control" | "method"): Item[] => {
    // (each control is a known call of the method's result kind)
    const own = fixture[side].slice(at.start, at.end);
    return cell.use === "a condition" && kind !== "boolean"
      ? [
          {
            file: MAIN,
            severity: "error",
            code: "TSV043",
            ...at,
            sentence:
              `A condition must be true or false (boolean), but '${own}' is ${DESCRIBED[kind]}.` +
              (kind === "integer" || kind === "string" ? " Compare it instead." : ""),
          },
        ]
      : [];
  };
  const startWarning: Item[] = form.warns
    ? [
        {
          file: MAIN,
          severity: "warning",
          code: "TSV043",
          start: at.start + '"abc".substring('.length,
          end: at.start + '"abc".substring('.length + operand.length,
          sentence:
            `substring() needs a whole number (integer) for 'start', but '${operand}' may be a value of another type here. ` +
            `If it is, the Tease stops with an error at this line. Check that '${operand}' is a whole number (integer) ` +
            `first. '${operand}' comes from outside the script, so its type is known only when the script runs.`,
        },
      ]
    : [];
  const methodItems = [...startWarning, ...useOf("method")];
  // (a default's `get` at index 0 of a list literal of the known value: the receiver is that value)
  if (cell.use === "a condition" && form.site === "default")
    methodItems.push(...neverRuns(cell.method, fixture.method, at));
  const plans = (items: readonly Item[]) => !items.some((each) => each.severity === "error");
  const offset = at.start + (form.site === "default" ? 0 : '"abc".substring('.length);
  const owed: Check[] =
    form.checked && plans(methodItems)
      ? [
          {
            field: "fallbackCheck",
            path: MAIN,
            line: fixture.method.slice(0, offset).split("\n").length,
            offset,
            end: offset + got.length,
            type: form.site === "default" ? GOT[on] : "integer|number",
            place: `the value of '${got}'`,
          },
        ]
      : [];
  const stated = {
    control: { plan: plans(useOf("control")), items: useOf("control"), checks: NO_CHECKS },
    method: { plan: plans(methodItems), items: methodItems, checks: owed },
  };
  const route =
    stated.method.checks.length > 0 || stated.control.checks.length > 0 ? "direct" : "aligned";
  return { fixture, stated, route, checked: form.checked } as const;
}

/**
 * The one form cell that answers by a known defect, not asserted, as no test freezes a defect: `join` with the
 * `otherwise` default of a list literal at the typed store, whose check the route widens to a list or set that may hold
 * `null` (#4070); at the condition no plan carries it.
 */
const formExcluded = (cell: FormCell): boolean =>
  cell.form === "a default, a host value with otherwise" &&
  CALLS[cell.method].on === "list" &&
  cell.use === "a typed store";

const NO_CHECKS: readonly Check[] = [];
const SUBSTRING: Method = "substring";
const FORM_CELLS: readonly FormCell[] = Object.entries(FORMS).flatMap(([form, { site }]) =>
  (site === "start" ? [SUBSTRING] : AXES.methods).flatMap((method) =>
    Object.keys(FORM_USES).map((use) => ({ method, form, use })),
  ),
);

const alone = (source: string): Answer => {
  const files = [{ path: MAIN, source }];
  return answer(() => compileProjectWithBackend(files, GLOBALS, CORE_BACKEND), files, true);
};

test("each operand form's cell is routed by the checks it owes before any compile, and answers as stated but #4070's", () => {
  // (before any compile: every cell from a listed form, its route the stated checks', agreeing with the form's fact)
  assert.throws(
    () => formRow({ method: "trim", form: "an unlisted form", use: "a typed store" }),
    /no operand form/,
  );
  const rows = FORM_CELLS.map((cell) => ({ cell, ...formRow(cell) }));
  for (const { cell, route, checked, stated } of rows)
    assert.equal(
      route === "direct",
      checked && stated.method.plan,
      `${cell.form}, ${cell.method}, ${cell.use}`,
    );
  const failures: string[] = [];
  // (in the sample, each form on one method per `fallbackCheck` type: one per receiver kind (`GOT`), and `substring`,
  // whose start's forms are its alone)
  const sample = ["trim", "join", "toISO", "toAbsoluteDateTime", "substring"];
  const run = (SWEEP ? rows : rows.filter(({ cell }) => sample.includes(cell.method))).filter(
    ({ cell }) => !formExcluded(cell),
  );
  for (const { fixture, stated, route } of run) {
    const actual = { control: alone(fixture.control), method: alone(fixture.method) };
    if (route === "aligned") {
      failures.push(
        ...alignedDifferences(
          fixture,
          [],
          {
            control: { plan: stated.control.plan, items: stated.control.items },
            method: { plan: stated.method.plan, items: stated.method.items },
          },
          actual,
        ),
      );
      continue;
    }
    for (const side of ["control", "method"] as const)
      failures.push(...sideDifferences(side, stated[side], actual[side]));
  }
  assert.deepEqual(failures, []);
  // (a direct row states every check: the owed one removed fails, on one direct row)
  const direct = run.find(({ route }) => route === "direct");
  assert.ok(direct !== undefined);
  const real = alone(direct.fixture.method);
  assert.ok(!("refused" in real));
  rejects(
    () => sideDifferences("method", direct.stated.method, { ...real, checks: [] }),
    `${direct.fixture.method}: owed check removed`,
  );
});
