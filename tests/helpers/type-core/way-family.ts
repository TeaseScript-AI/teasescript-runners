// #2660's family: each row a script whose ways the route publishes, worked out before it compiles from what its subject
// can hold (V30 §5, §13, §19, §32): V30's, except where the claim keeps a way possible (a range case, a compound
// assignment's result, a speaker from outside data).
import type { ControlOrigin } from "../../../src/compiler/compile-program.js";
import type { ConditionShape } from "../../../src/type-inference/narrowing-shapes.js";

/** A value a run can hold, as V30 compares it: a duration by its length, a calendar one by its parts, an angle by size. */
type Value =
  | string
  | number
  | boolean
  | null
  | { readonly duration: number }
  | { readonly calendar: readonly [number, number] }
  | { readonly degrees: number }
  | { readonly list: readonly Value[] }
  | { readonly set: readonly Value[] }
  | { readonly dict: true }
  | { readonly object: true }
  | { readonly speaker: string };

/** A written value: its source and the value it is. */
interface Written {
  readonly source: string;
  readonly value: Value;
}

const w = (source: string, value: Value): Written => ({ source, value });

/** A type test's type: its source, and whether a value passes it (V30 §13). */
interface TypeCase {
  readonly source: string;
  readonly passes: (value: Value) => boolean;
}

const isNumber = (value: Value): value is number => typeof value === "number";
/** Whether `value` is of the kind `field` names (`list`, `set`, `dict`, `object`, `speaker`). */
const isKind = (value: Value, field: string): boolean =>
  typeof value === "object" && value !== null && field in value;
const TYPES: readonly TypeCase[] = [
  { source: "integer", passes: (value) => isNumber(value) && Number.isInteger(value) },
  { source: "number", passes: isNumber },
  { source: "string", passes: (value) => typeof value === "string" },
  { source: "boolean", passes: (value) => typeof value === "boolean" },
  {
    source: "duration",
    passes: (value) => typeof value === "object" && value !== null && "duration" in value,
  },
  {
    source: "calendarDuration",
    passes: (value) => typeof value === "object" && value !== null && "calendar" in value,
  },
  {
    source: "angle",
    passes: (value) => typeof value === "object" && value !== null && "degrees" in value,
  },
  {
    source: "integer?",
    passes: (value) => value === null || (isNumber(value) && Number.isInteger(value)),
  },
  { source: "string?", passes: (value) => value === null || typeof value === "string" },
  // (a kind alone passes every value of it)
  ...["list", "set", "dict", "object", "speaker"].map((kind): TypeCase => ({
    source: kind,
    passes: (value) => isKind(value, kind),
  })),
  // (a collection type passes some values of its kind: its elements decide)
  {
    source: "integer[]",
    passes: (value) =>
      typeof value === "object" &&
      value !== null &&
      "list" in value &&
      value.list.every((element) => isNumber(element) && Number.isInteger(element)),
  },
];

/** V30 §5 `==` on two values. */
function equal(a: Value, b: Value): boolean {
  if (typeof a !== "object" || a === null || typeof b !== "object" || b === null) return a === b;
  // (a speaker by its identity; no case of the family names a collection or an object)
  if ("speaker" in a) return "speaker" in b && a.speaker === b.speaker;
  if ("duration" in a) return "duration" in b && a.duration === b.duration;
  if ("degrees" in a) return "degrees" in b && a.degrees === b.degrees;
  if ("calendar" in a)
    return "calendar" in b && a.calendar[0] === b.calendar[0] && a.calendar[1] === b.calendar[1];
  return false;
}

/**
 * What a script's subject can hold: `listed`, exactly these values; `open`, any value of these kinds, which the
 * family samples by the values its cases name and one more of each kind.
 */
type Holding =
  | { readonly kind: "listed"; readonly values: readonly Value[] }
  | { readonly kind: "open"; readonly fresh: readonly Value[] };

/** A domain: its values, and the literals of its kind a case can name (the values and one more). */
interface Domain {
  readonly name: string;
  /** The declarations every script of it starts with. */
  readonly prelude?: string;
  /** The `askChoice` buttons, or the open ask, that produce it. */
  readonly producer: string;
  readonly holding: Holding;
  readonly literals: readonly Written[];
  /** A declaration's rest, `= value` or `: type = value`, for the store before the producer's. */
  readonly other: string;
  /**
   * A value of each part of the stored name's kinds, which is all a `while` test of it after the producer's store knows:
   * the exact path answers no read at a loop's head (#2660's claim), where a later round may have written it.
   */
  readonly kinds: readonly Value[];
  /** A range case on its numbers, where it has them. */
  readonly range?: string;
  /** A compound assignment to the name after its producer's store, whose result the claim does not list. */
  readonly compound?: string;
}

const DOMAINS: readonly Domain[] = [
  {
    name: "text buttons",
    producer: 'askChoice "a", "b"',
    compound: '+= "x"',
    holding: { kind: "listed", values: ["a", "b"] },
    literals: [w('"a"', "a"), w('"b"', "b"), w('"c"', "c")],
    other: '= "z"',
    kinds: ["z"],
  },
  {
    name: "whole buttons",
    producer: "askChoice 1, 2",
    compound: "+= 1",
    holding: { kind: "listed", values: [1, 2] },
    range: "1..2",
    literals: [w("1", 1), w("2", 2), w("3", 3)],
    other: "= 9",
    kinds: [9],
  },
  {
    name: "whole and fractional buttons",
    producer: "askChoice 2, 2.5",
    holding: { kind: "listed", values: [2, 2.5] },
    range: "2..3",
    literals: [w("2", 2), w("2.5", 2.5), w("3", 3)],
    other: "= 0.5",
    kinds: [2, 0.5],
  },
  {
    name: "whole buttons written as decimals",
    producer: "askChoice 2.0, 3.0",
    holding: { kind: "listed", values: [2, 3] },
    literals: [w("2", 2), w("3.0", 3), w("4", 4)],
    other: "= 0.5",
    kinds: [2, 0.5],
  },
  {
    name: "duration buttons",
    producer: "askChoice 1 s, 2 s",
    holding: { kind: "listed", values: [{ duration: 1000 }, { duration: 2000 }] },
    literals: [
      w("1000 ms", { duration: 1000 }),
      w("2 s", { duration: 2000 }),
      w("3 s", { duration: 3000 }),
    ],
    other: "= 9 s",
    kinds: [{ duration: 9000 }],
  },
  {
    name: "calendar buttons",
    producer: "askChoice 1 calendar week, 1 calendar month",
    holding: { kind: "listed", values: [{ calendar: [0, 7] }, { calendar: [1, 0] }] },
    // (by parts: a week is seven days, and a month is not thirty)
    literals: [
      w("7 calendar days", { calendar: [0, 7] }),
      w("1 calendar month", { calendar: [1, 0] }),
      w("30 calendar days", { calendar: [0, 30] }),
    ],
    other: "= 9 calendar days",
    kinds: [{ calendar: [0, 9] }],
  },
  {
    name: "angle buttons",
    producer: "askChoice 90 deg, 180 deg",
    holding: { kind: "listed", values: [{ degrees: 90 }, { degrees: 180 }] },
    literals: [
      w("90 deg", { degrees: 90 }),
      w("180 deg", { degrees: 180 }),
      w("45 deg", { degrees: 45 }),
    ],
    other: "= 9 deg",
    kinds: [{ degrees: 9 }],
  },
  {
    name: "boolean buttons",
    producer: "askChoice true",
    holding: { kind: "listed", values: [true] },
    literals: [w("true", true), w("false", false)],
    other: "= false",
    kinds: [true, false],
  },
  {
    name: "null and text buttons",
    producer: 'askChoice null, "a"',
    holding: { kind: "listed", values: [null, "a"] },
    literals: [w("null", null), w('"a"', "a"), w('"b"', "b")],
    other: ': string? = "z"',
    kinds: [null, "z"],
  },
  {
    name: "an asked whole number",
    producer: 'askInteger "q"',
    holding: { kind: "open", fresh: [7] },
    range: "1..3",
    literals: [w("1", 1), w("2.0", 2)],
    other: "= 9",
    kinds: [9],
  },
  {
    name: "an asked number",
    producer: 'askNumber "q"',
    holding: { kind: "open", fresh: [7, 7.5] },
    literals: [w("1", 1), w("2.5", 2.5)],
    other: "= 0.5",
    kinds: [9, 0.5],
  },
  {
    name: "an asked text",
    producer: 'askText "q"',
    holding: { kind: "open", fresh: ["fresh"] },
    literals: [w('"a"', "a")],
    other: '= "z"',
    kinds: ["z"],
  },
  {
    name: "an asked boolean",
    producer: 'askBoolean "q"',
    holding: { kind: "listed", values: [true, false] },
    literals: [w("true", true), w("false", false)],
    other: "= false",
    kinds: [true, false],
  },
  {
    name: "a host value",
    producer: "hostValue",
    // (a value of each kind a type test here tells apart)
    holding: {
      kind: "open",
      fresh: [
        7,
        7.5,
        "fresh",
        true,
        false,
        null,
        { duration: 5 },
        { calendar: [0, 5] },
        { degrees: 5 },
        { list: [] },
        { list: [1] },
        { list: ["a"] },
        { set: [] },
        { dict: true },
        { object: true },
        // (no host value is a speaker, but the claim keeps every kind of outside data possible)
        { speaker: "outside" },
      ],
    },
    literals: [w("1", 1), w('"a"', "a")],
    other: "= hostValue",
    kinds: [],
    range: "1..3",
  },
  {
    name: "a list",
    producer: "[hostValue]",
    // (a collection type test passes some lists: their elements decide)
    holding: { kind: "open", fresh: [{ list: [1] }, { list: ["a"] }] },
    literals: [],
    other: "= [9]",
    kinds: [{ list: [9] }, { list: ["z"] }],
  },
  {
    name: "a set",
    producer: "set[hostValue]",
    holding: { kind: "open", fresh: [{ set: [1] }] },
    literals: [],
    other: "= set[9]",
    kinds: [{ set: [9] }],
  },
  {
    name: "a dict",
    producer: "dict{a: hostValue}",
    holding: { kind: "open", fresh: [{ dict: true }] },
    literals: [],
    other: "= dict{a: 9}",
    kinds: [{ dict: true }],
  },
  {
    name: "an object",
    producer: "{a: hostValue}",
    holding: { kind: "open", fresh: [{ object: true }] },
    literals: [],
    other: "= {a: 9}",
    kinds: [{ object: true }],
  },
  {
    name: "a declared speaker",
    prelude: 'speaker dom { firstName: "Dom" }\nspeaker sub { firstName: "Sub" }',
    producer: "dom",
    // (a speaker by its identity, V30 §32)
    holding: { kind: "listed", values: [{ speaker: "dom" }] },
    literals: [
      w("dom", { speaker: "dom" }),
      w("sub", { speaker: "sub" }),
      w("player", { speaker: "player" }),
    ],
    other: "= sub",
    kinds: [{ speaker: "dom" }, { speaker: "sub" }],
  },
];

/**
 * How a script's subject gets its value: written in place, a variable's initializer, a later store to it, or a
 * compound assignment after its initializer.
 */
type Route = "in place" | "initializer" | "store" | "compound";
const ROUTES: readonly Route[] = ["in place", "initializer", "store"];

/** The lines before the tested code and the subject expression. */
function subjectOf(
  domain: Domain,
  route: Route,
): { readonly before: string[]; readonly subject: string } {
  const prelude = domain.prelude === undefined ? [] : [domain.prelude];
  // (in parentheses: an ask's last argument would take a test written after it)
  if (route === "in place") return { before: prelude, subject: `(${domain.producer})` };
  if (route === "initializer")
    return { before: [...prelude, `let s = ${domain.producer}`], subject: "s" };
  if (route === "compound")
    return { before: [`let s = ${domain.producer}`, `s ${domain.compound!}`], subject: "s" };
  return { before: [...prelude, `let s ${domain.other}`, `s = ${domain.producer}`], subject: "s" };
}

/**
 * A case: values (`==`), a type test, possibly negated, or a range, which the claim leaves out (decision 55095 on
 * #2660): it may match wherever a value is left, and takes none.
 */
type Matcher =
  | { readonly kind: "values"; readonly values: readonly Written[] }
  | { readonly kind: "type"; readonly type: TypeCase; readonly negated: boolean }
  | { readonly kind: "range"; readonly source: string };

function matcherSource(matcher: Matcher): string {
  if (matcher.kind === "range") return matcher.source;
  return matcher.kind === "values"
    ? matcher.values.map((value) => value.source).join(", ")
    : `is ${matcher.negated ? "not " : ""}${matcher.type.source}`;
}

/** Whether `value` matches a value or type case (a range is never asked). */
function matches(matcher: Matcher, value: Value): boolean {
  if (matcher.kind === "range") return false;
  return matcher.kind === "values"
    ? matcher.values.some((each) => equal(each.value, value))
    : matcher.type.passes(value) !== matcher.negated;
}

/** The values the family runs a domain's cases over: its own, or its fresh ones and those its literals name. */
function sample(domain: Domain): readonly Value[] {
  if (domain.holding.kind === "listed") return domain.holding.values;
  return [...domain.holding.fresh, ...domain.literals.map((literal) => literal.value)];
}

/** One generated script and its ways: V30's, or possible where the claim keeps them so. */
export interface Row {
  readonly name: string;
  readonly origin: ControlOrigin["kind"];
  /** The condition's shape (`conditionShape`) or the case forms, for the members' count. */
  readonly form: string;
  readonly domain: string;
  readonly route: Route;
  readonly source: string;
  /** The ways the route publishes: an `if`'s two, a `switch`'s per case then none's, an operand's run and skip. */
  readonly expected: readonly boolean[];
}

/** A condition, its shape, and whether it can be true and can be false. */
interface Condition {
  readonly source: string;
  readonly form: string;
  readonly truth: readonly [boolean, boolean];
}

const typeCase = (source: string): TypeCase => TYPES.find((type) => type.source === source)!;

/**
 * A domain's cases: each literal, all of its own values in one case where they are more than one, and each type test
 * both ways; `paired`, those a second case follows: the literals, its own values, a range, and the tests that split
 * numbers and `null` from text. A range stands only beside another case, where what the first leaves decides.
 */
function matchers(domain: Domain): { readonly single: Matcher[]; readonly paired: Matcher[] } {
  const literals: Matcher[] = domain.literals.map((literal) => ({
    kind: "values",
    values: [literal],
  }));
  const holding = domain.holding;
  const own = domain.literals.filter(
    (literal) =>
      holding.kind === "listed" && holding.values.some((value) => equal(value, literal.value)),
  );
  if (own.length > 1) literals.push({ kind: "values", values: own });
  const tests = (types: readonly TypeCase[]): Matcher[] =>
    types.flatMap((type) =>
      [false, true].map((negated): Matcher => ({ kind: "type", type, negated })),
    );
  const range: Matcher[] =
    domain.range === undefined ? [] : [{ kind: "range", source: domain.range }];
  return {
    single: [...literals, ...tests(TYPES)],
    paired: [
      ...literals,
      ...range,
      ...tests(["integer", "number", "string?", "integer[]"].map(typeCase)),
    ],
  };
}

/**
 * The ways a `switch` of `cases` takes over `values`: each case's, then none's (V30 §32: the first match runs); a range
 * case's wherever a value reaches it.
 */
function switchWays(cases: readonly Matcher[], values: readonly Value[]): boolean[] {
  const ways = [...cases.map(() => false), false];
  for (const value of values) {
    const first = cases.findIndex((matcher, index) => {
      if (matcher.kind === "range") ways[index] = true;
      return matches(matcher, value);
    });
    ways[first < 0 ? cases.length : first] = true;
  }
  return ways;
}

const block = (body: string): string => `{\n    ${body}\n  }`;

/**
 * The family: over each domain and route, `switch`es of one case and, written in place, of two, `if`s and `while`s of
 * each condition, and, written in place, operands of each. Every type test stands in place in a `switch` and an `if`;
 * elsewhere the tests some value of the domain passes, beside one of whole numbers and one of text or `null`.
 */
export function rows(): Row[] {
  const list: Row[] = [];
  for (const domain of DOMAINS) {
    const { single, paired } = matchers(domain);
    const near = TYPES.filter(
      (type) =>
        type.source === "integer" ||
        type.source === "string?" ||
        sample(domain).some((value) => type.passes(value)),
    );
    const routes: readonly Route[] =
      domain.producer === "hostValue"
        ? ["initializer"]
        : [...ROUTES, ...(domain.compound === undefined ? [] : (["compound"] as const))];
    for (const route of routes) {
      // (the claim lists no compound assignment's result: any value of the name's kinds, those its cases name and one
      // more)
      const values =
        route === "compound"
          ? [...domain.kinds, ...domain.literals.map((literal) => literal.value)]
          : sample(domain);
      const { before, subject } = subjectOf(domain, route);
      const script = (lines: readonly string[]): string =>
        `${[...before, ...lines, "exit"].join("\n")}\n`;
      const sequences: Matcher[][] = [
        ...single
          .filter(
            (matcher) =>
              route === "in place" || matcher.kind !== "type" || near.includes(matcher.type),
          )
          .map((one) => [one]),
        ...(route !== "in place"
          ? []
          : paired.flatMap((first) =>
              paired
                // (a type case repeated: what failed it once fails it again)
                .filter(
                  (second) =>
                    (second !== first || first.kind === "type") && overlapFree(first, second),
                )
                .map((second) => [first, second]),
            )),
      ];
      for (const [at, cases] of sequences.entries()) {
        const withDefault = at % 2 === 1;
        list.push({
          name: `${domain.name}, ${route}: switch ${cases.map(matcherSource).join(" / ")}${withDefault ? " / default" : ""}`,
          origin: "case",
          form: cases
            .map((matcher) =>
              matcher.kind !== "type" ? matcher.kind : matcher.negated ? "is not" : "is",
            )
            .join(", "),
          domain: domain.name,
          route,
          source: script([
            `switch ${subject} {`,
            ...cases.map(
              (matcher, index) =>
                `  case ${matcherSource(matcher)} ${block(`say "case ${index}"`)}`,
            ),
            ...(withDefault ? [`  default ${block('say "default"')}`] : []),
            "}",
          ]),
          expected: switchWays(cases, values),
        });
      }
      const row = (
        origin: Row["origin"],
        form: string,
        line: string,
        expected: readonly boolean[],
      ): void => {
        list.push({
          name: `${domain.name}, ${route}: ${line}`,
          origin,
          form,
          domain: domain.name,
          route,
          source: script([line]),
          expected,
        });
      };
      for (const { source, form, truth } of conditions(
        subject,
        values,
        route === "in place" ? TYPES : near,
      ))
        row("if", form, `if ${source} ${block('say "then"')}`, truth);
      for (const { source, form, truth } of conditions(subject, values, near)) {
        // (an operand's way reads its left side's answer as an `if` does, so one route of each suffices; `and` runs its
        // right side after a true left side, `or` after a false one)
        if (form === "and" || form === "or" || route !== "in place") continue;
        row("operand", `${form}, and`, `let r = (${source}) and askBoolean "x"`, truth);
        row("operand", `${form}, or`, `let r = (${source}) or askBoolean "x"`, [
          truth[1],
          truth[0],
        ]);
      }
      for (const { source, form, truth } of conditions(
        subject,
        route === "store" ? domain.kinds : values,
        near,
      ))
        row("loop", form, `while ${source} ${block("break")}`, truth);
    }
  }
  return list;
}

/**
 * The conditions on `subject`, a test of each of `types` among them, and whether each can be true and can be false
 * where it holds one of `values`.
 */
function conditions(
  subject: string,
  values: readonly Value[],
  types: readonly TypeCase[],
): Condition[] {
  const tested = (form: string, source: string, passes: (value: Value) => boolean): Condition => ({
    source,
    form,
    truth: [values.some(passes), values.some((value) => !passes(value))],
  });
  const list: Condition[] = [
    ...types.flatMap((type) =>
      [false, true].map((negated) =>
        tested(
          "type",
          `${subject} is ${negated ? "not " : ""}${type.source}`,
          (value) => type.passes(value) !== negated,
        ),
      ),
    ),
    tested("null", `${subject} == null`, (value) => value === null),
    tested("null", `${subject} != null`, (value) => value !== null),
  ];
  if (values.every((value) => typeof value === "boolean"))
    list.push(
      tested("other", subject, (value) => value === true),
      tested("not", `not ${subject}`, (value) => value === false),
    );
  // (a test beside an answer that may be either: `and` true where the test passes, `or` false where it fails)
  for (const type of ["integer", "string?"].map(typeCase)) {
    const test = tested("type", `${subject} is ${type.source}`, type.passes);
    list.push(
      { source: `(${test.source}) and askBoolean "k"`, form: "and", truth: [test.truth[0], true] },
      { source: `(${test.source}) or askBoolean "k"`, form: "or", truth: [true, test.truth[1]] },
    );
  }
  return list;
}

/**
 * Whether two case matchers can stand in one `switch`: two cases may not share a value (V30 §32), and a family range
 * holds its domain's first literal.
 */
function overlapFree(first: Matcher, second: Matcher): boolean {
  if (first.kind === "range" || second.kind === "range")
    return first.kind !== "values" && second.kind !== "values";
  if (first.kind !== "values" || second.kind !== "values") return true;
  return !first.values.some((a) => second.values.some((b) => equal(a.value, b.value)));
}

/** Each way origin, and the condition shapes, that the family covers: a new one is a type error until listed. */
export const ORIGINS = {
  if: true,
  loop: true,
  case: true,
  operand: true,
  default: false,
} as const satisfies Record<ControlOrigin["kind"], boolean>;

export const SHAPES = {
  literal: false,
  not: true,
  and: true,
  or: true,
  null: true,
  type: true,
  other: true,
} as const satisfies Record<ConditionShape["kind"], boolean>;
