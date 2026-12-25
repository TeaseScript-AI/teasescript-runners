// Family G of adds on `let xs = []` (#3706) and `let xs = set[]` (#4321), V30's answer first (ADR 0021 rules 1.1-1.7):
// the earliest known content decides, a number beside integers widens, text beside numbers is TSV041 at the later store,
// outside data is checked at its call against a decided kind, also inside an `addAll`'s list, an `addAll` of no list
// stops with TSV043, a set keeps one of equal members (V30 §16).
import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";

type Receiver = "list" | "set";
type Method = "add" | "addAll";
type Operand = "integer" | "fraction" | "text" | "outside" | "outside list";
/** The operand is the receiver's first content; after an `xs.add(1)`; before a later `xs.add(1)`. */
type State = "first" | "after" | "before";
type Placement = "top" | "branch" | "loop" | "function";

const METHODS: readonly Method[] = ["add", "addAll"];
const STATES: readonly State[] = ["first", "after", "before"];
const PLACEMENTS: readonly Placement[] = ["top", "branch", "loop", "function"];
/** The operands of each method: `addAll`'s are the same in a list, and the bare outside list. */
const OPERANDS: Readonly<Record<Method, readonly Operand[]>> = {
  add: ["integer", "fraction", "text", "outside"],
  addAll: ["integer", "fraction", "text", "outside", "outside list"],
};

/** A run's end: what it said, or the code it stopped with. */
export type RunEnd = readonly string[] | { readonly fails: string };

const OWED = "an add whose argument check cannot be published where it is owed";

export interface FamilyRow {
  readonly name: string;
  readonly source: string;
  /** V30's answer: a compile error's code and 1-based line, or each run's host values and end; or the refusal. */
  readonly answer:
    | { readonly refused: string }
    | { readonly error: string; readonly line: number }
    | {
        readonly runs: readonly {
          readonly globals: Readonly<Record<string, SerializableRuntimeValue>>;
          readonly end: RunEnd;
        }[];
      };
}

const list = (...items: SerializableRuntimeValue[]): SerializableRuntimeValue => ({
  kind: "list",
  items,
});
const SCALARS: readonly SerializableRuntimeValue[] = [2, 2.5, "x"];
const BULKS: readonly SerializableRuntimeValue[] = [
  list(2),
  list(2, "x"),
  list("x", 2),
  "x",
  list(2.5),
];

const TEXT: Readonly<Record<Operand, string>> = {
  integer: "1",
  fraction: "2.5",
  text: '"a"',
  outside: "hostValue",
  "outside list": "hostValue",
};
const KIND: Readonly<Record<Operand, "integer" | "number" | "string" | null>> = {
  integer: "integer",
  fraction: "number",
  text: "string",
  outside: null,
  "outside list": null,
};

/**
 * Every row of the family, in a fixed order: a list's 48 `add` rows and 60 `addAll` rows, then a set's 12 `add` rows at
 * top level and its integer `add` after `xs.add(1)` in each other placement.
 */
export function familyRows(): FamilyRow[] {
  const rows: FamilyRow[] = [];
  for (const method of METHODS)
    for (const operand of OPERANDS[method])
      for (const state of STATES)
        for (const placement of PLACEMENTS)
          rows.push(row("list", method, operand, state, placement));
  for (const operand of OPERANDS.add)
    for (const state of STATES) rows.push(row("set", "add", operand, state, "top"));
  for (const placement of PLACEMENTS.slice(1))
    rows.push(row("set", "add", "integer", "after", placement));
  return rows;
}

function row(
  receiver: Receiver,
  method: Method,
  operand: Operand,
  state: State,
  placement: Placement,
): FamilyRow {
  const value =
    method === "addAll" && operand !== "outside list" ? `[${TEXT[operand]}]` : TEXT[operand];
  const op = `xs.${method}(${value})`;
  const opLines =
    placement === "branch"
      ? ["if hostFlag {", op, "}"]
      : placement === "loop"
        ? ["for v in [0] {", op, "}"]
        : [op];
  const body = [
    receiver === "set" ? "let xs = set[]" : "let xs = []",
    ...(state === "after" ? ["xs.add(1)"] : []),
    ...opLines,
    ...(state === "before" ? ["xs.add(1)"] : []),
    "say xs.length, instant",
  ];
  const lines = placement === "function" ? ["function f {", ...body, "}", "f()"] : body;
  const source = `${lines.join("\n")}\nexit\n`;
  const name = `${receiver === "set" ? "set " : ""}${method} ${operand} ${state} ${placement}`;
  const lineOf = (text: string, from = 0): number => lines.indexOf(text, from) + 1;
  const kind = KIND[operand];
  // (an outside value of no known kind inside an `addAll`'s list as the list's first content: past its gate the plan has
  // no element check to carry, so the gate's refusal stands, #5780; in a function body of no parameter the element is
  // one type in every call, r4-495)
  if (method === "addAll" && operand === "outside" && state === "first")
    return { name, source, answer: { refused: OWED } };
  // a known conflict: text beside the integer `1`, at the later of the two stores (ADR 0021 rule 1.1)
  if (kind === "string" && state !== "first") {
    const opLine = lineOf(op);
    const line = state === "after" ? opLine : lineOf("xs.add(1)", opLine);
    return { name, source, answer: { error: "TSV041", line } };
  }
  const runsOp = placement === "branch" ? [true, false] : [true];
  const decided = state === "first" ? null : "integer";
  const runs: { globals: Record<string, SerializableRuntimeValue>; end: RunEnd }[] = [];
  const hosts = operand === "outside list" ? BULKS : operand === "outside" ? SCALARS : [1];
  const others = state === "first" ? 0 : 1;
  // (an outside `addAll` member with the branch off: one host value its taken run stops on, enough to see no eager check)
  const failing = hosts
    .filter((host) => "fails" in endOf(operand, host, decided, others))
    .slice(0, 1);
  const skipped =
    method === "addAll" && operand === "outside" && failing.length > 0 ? failing : hosts;
  for (const taken of runsOp)
    for (const host of taken ? hosts : skipped) {
      const globals: Record<string, SerializableRuntimeValue> = {
        hostValue: host,
        hostFlag: taken,
      };
      if (!taken) {
        runs.push({ globals, end: [`${others}`] });
        continue;
      }
      // (a set keeps the first of equal members: the integer operand `1` beside `xs.add(1)` is one member)
      const equal = receiver === "set" && operand === "integer" ? others : 0;
      runs.push({ globals, end: endOf(operand, host, decided, others - equal) });
    }
  return { name, source, answer: { runs } };
}

/** A run's end where the operand's call runs once, with `others` other elements added. */
function endOf(
  operand: Operand,
  host: SerializableRuntimeValue,
  decided: "integer" | null,
  others: number,
): RunEnd {
  if (operand === "outside list") {
    if (typeof host !== "object" || host === null || !("kind" in host) || host.kind !== "list")
      return { fails: "TSV043" };
    const items = host.items;
    if (
      decided === "integer" &&
      !items.every((item) => typeof item === "number" && Number.isInteger(item))
    )
      return { fails: "TSR058" };
    return [`${others + items.length}`];
  }
  if (
    operand === "outside" &&
    decided === "integer" &&
    !(typeof host === "number" && Number.isInteger(host))
  )
    return { fails: "TSR058" };
  return [`${others + 1}`];
}

/** A leaf of G3's operand: a name proved by its `let`, an outside name, a literal; each `2` where it is known. */
type Leaf = "proved" | "outside" | "literal";
/** A producer that holds the operand: a list element, a record field, a dict's value or key, a set member. */
type Producer = "list" | "record" | "dict value" | "dict key" | "set";

const LEAF_NAMES: readonly Leaf[] = ["proved", "outside", "literal"];
const LEAVES: Readonly<Record<Leaf, string>> = {
  proved: "held",
  outside: "hostValue",
  literal: "2",
};
const PRODUCERS: readonly Producer[] = ["list", "record", "dict value", "dict key", "set"];
/** G3's outside values, each with what `say` gives for it. */
const HOST_SAYS: readonly (readonly [SerializableRuntimeValue, string])[] = [
  [2, "2"],
  [2.5, "2.5"],
  ["x", "x"],
  [null, "null"],
];
const NUMBER: RunEnd = { fails: "TSR027" };
const COMPARE: RunEnd = { fails: "TSR009" };
const BUILTIN: RunEnd = { fails: "TSV043" };
const PICK = "function pick(n: integer): integer {\n  return n\n}";

/**
 * G3's operations on the way: what each says for a leaf `2`; `call`, an author call, whose function the source declares;
 * `direct`, an outside leaf directly in an `add`: its end per `HOST_SAYS` value (said, or its operation's own fault:
 * TSR027 a number's, TSR009 a comparison's, TSV043 a built-in's argument), or the sentence that refuses it.
 */
const STEPS: readonly {
  readonly name: string;
  readonly text: (leaf: string) => string;
  readonly says: string;
  readonly call?: true;
  readonly direct?: readonly [RunEnd, RunEnd, RunEnd, RunEnd] | string;
}[] = [
  { name: "bare", text: (l) => l, says: "2" },
  { name: "parentheses", text: (l) => `(${l})`, says: "2" },
  { name: "unary", text: (l) => `-${l}`, says: "-2", direct: [["-2"], ["-2.5"], NUMBER, NUMBER] },
  { name: "arithmetic", text: (l) => `${l} + 1`, says: "3", direct: "a check that no store takes" },
  {
    name: "interpolation",
    text: (l) => `"${"$"}{${l}}"`,
    says: "2",
    direct: [["2"], ["2.5"], ["x"], ["null"]],
  },
  {
    name: "unit",
    text: (l) => `(${l} s) == (2 s)`,
    says: "true",
    direct: [["true"], ["false"], NUMBER, NUMBER],
  },
  { name: "index", text: (l) => `[${l}][0]`, says: "2" },
  { name: "member", text: (l) => `{v: ${l}}.v`, says: "2" },
  { name: "method receiver", text: (l) => `[${l}].contains(2)`, says: "true" },
  {
    name: "method argument",
    text: (l) => `[2].contains(${l})`,
    says: "true",
    direct: [["true"], ["false"], ["false"], ["false"]],
  },
  {
    name: "builtin",
    text: (l) => `floor(${l})`,
    says: "2",
    direct: [["2"], ["2"], BUILTIN, BUILTIN],
  },
  {
    name: "and",
    text: (l) => `${l} > 1 and true`,
    says: "true",
    direct: [["true"], ["true"], COMPARE, COMPARE],
  },
  {
    name: "or",
    text: (l) => `${l} > 1 or false`,
    says: "true",
    direct: [["true"], ["true"], COMPARE, COMPARE],
  },
  { name: "author call", text: (l) => `"${"$"}{pick(${l})}"`, says: "2", call: true },
  { name: "conversion", text: (l) => `toInteger(${l})`, says: "2" },
];
/** The steps whose result is an outside leaf's value of no known kind. */
const OWN_VALUE = new Set(["bare", "parentheses", "unary", "index", "member"]);

const PRODUCE: Readonly<Record<Producer, (inner: string) => string>> = {
  list: (inner) => `[${inner}]`,
  record: (inner) => `{p: ${inner}}`,
  "dict value": (inner) => `dict{k: ${inner}}`,
  "dict key": (inner) => `dict{["k${"$"}{${inner}}"]: 1}`,
  set: (inner) => `set[${inner}]`,
};
/** How a row reads its value back from `xs[0]`; a dict's row reads the list's length. */
const READ: Readonly<Record<Producer, string>> = {
  list: "[0]",
  record: ".p",
  "dict value": "",
  "dict key": "",
  set: "",
};

/**
 * G3, the argument walk's family (#3706): method × producer × step × leaf × depth, each answer stated first: an
 * operation's own refusal where it is the add's operand (`direct`); the owed gate's where the list's only content is an
 * outside value of no known kind behind it (`OWN_VALUE`, r4-493); else V30's runs, a dict key's placeholder showing any.
 */
export function walkRows(): FamilyRow[] {
  const rows: FamilyRow[] = [];
  for (const method of METHODS)
    for (const depth of [0, 1, 2])
      for (const producer of depth === 0 ? (["list"] as const) : PRODUCERS)
        for (const step of STEPS)
          for (const leaf of LEAF_NAMES) {
            const row = walkRow(method, depth, producer, step, leaf);
            if (row !== null) rows.push(row);
          }
  return rows;
}

function walkRow(
  method: Method,
  depth: number,
  producer: Producer,
  step: (typeof STEPS)[number],
  leaf: Leaf,
): FamilyRow | null {
  let value = step.text(LEAVES[leaf]);
  if (depth > 0) value = PRODUCE[producer](value);
  if (depth > 1) value = `[${value}]`;
  const argument = method === "addAll" ? `[${value}]` : value;
  const counted = depth > 0 && READ[producer] === "";
  const read = depth === 0 ? "" : depth === 1 ? READ[producer] : `[0]${READ[producer]}`;
  const say = counted ? "say xs.length, instant" : `say xs[0]${read}, instant`;
  const lines = [
    ...(step.call === true ? [PICK] : []),
    "let held = 2",
    "let xs = []",
    `xs.${method}(${argument})`,
    say,
  ];
  const name = `${method} depth ${depth} ${producer} ${step.name} ${leaf}`;
  const source = `${lines.join("\n")}\nexit\n`;
  const direct = step.direct;
  const placed = depth > 0 && producer === "dict key";
  if (leaf === "outside" && typeof direct === "string" && !placed)
    return { name, source, answer: { refused: direct } };
  if (
    leaf === "outside" &&
    depth === 0 &&
    OWN_VALUE.has(step.name) &&
    (method === "addAll" || step.name === "index" || step.name === "member")
  )
    return { name, source, answer: { refused: OWED } };
  // (#5780: an element holding a list, a set or a dict, a collection producer or a level more, gets no published check
  // at a lifted add, an outside leaf's or an owed call's, so the add keeps its refusal)
  const nested = depth > 1 || (depth === 1 && producer !== "record");
  if (nested && (leaf === "outside" || step.name === "author call" || step.name === "conversion"))
    return { name, source, answer: { refused: OWED } };
  if (leaf !== "outside")
    return { name, source, answer: { runs: [{ globals: {}, end: [counted ? "1" : step.says] }] } };
  // (the list's only add, its value's outside level settling nothing: the run says what the step gives for each host
  // value, or stops where the step does; a list a dict or a set holds is counted)
  const ends: readonly RunEnd[] =
    OUTSIDE_ENDS[step.name] ??
    (typeof direct === "object" ? direct : HOST_SAYS.map(([, says]) => [says]));
  return {
    name,
    source,
    answer: {
      runs: HOST_SAYS.map(([host], at) => {
        const end = ends[at]!;
        return { globals: { hostValue: host }, end: counted && !("fails" in end) ? ["1"] : end };
      }),
    },
  };
}

/** An outside leaf's end per `HOST_SAYS` value where the step is no `direct` row's: a check or a result of its own. */
const OUTSIDE_ENDS: Readonly<Record<string, readonly [RunEnd, RunEnd, RunEnd, RunEnd]>> = {
  // (`h + 1`, as a dict key's placeholder shows it: text plus a number stops with TSR009, `null` with TSR027)
  arithmetic: [["3"], ["3.5"], COMPARE, NUMBER],
  // (`[h].contains(2)`)
  "method receiver": [["true"], ["false"], ["false"], ["false"]],
  // (`pick(n: integer)` checks its argument, TSR058)
  "author call": [["2"], { fails: "TSR058" }, { fails: "TSR058" }, { fails: "TSR058" }],
  // (V30 §13: `toInteger(2.5)` is 2; text that is no number and `null` do not convert, TSR058)
  conversion: [["2"], ["2"], { fails: "TSR058" }, { fails: "TSR058" }],
};
