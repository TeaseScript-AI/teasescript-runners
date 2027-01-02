// V30 §13's union rule matrix: a union holds a whole list, set or dict only beside `null`, a scalar type or another whole
// list, set or dict (ADR 0029 decision 1).

import {
  type Form,
  SCALAR_NAMES,
  CONTROL_NAMES,
  name,
  optional,
  union,
  collection,
  formText,
  members,
} from "./type-core-written.js";

/** The bare collection names (V30 §13), each a whole list, set or dict of open contents. */
const COLLECTIONS: readonly string[] = ["list", "set", "dict"];

/** A source of V30 §13's union rule (`UNION_RULE_MATRIX`): one written type at one place. */
export interface UnionRuleCase {
  readonly name: string;
  /** Where the type is written: a holder (`UNION_PLACES`), or a nesting inside a variable's type (`UNION_NESTINGS`). */
  readonly placement: string;
  readonly source: string;
  /**
   * Its one diagnostic, a compile error at the written type (`start:end`) naming the offending union (`start:end`) and
   * the suggestion V30 gives for its example `h`'s form, else `null`; `null` for a valid control, which has none.
   */
  readonly error: {
    readonly site: string;
    readonly union: string;
    readonly suggestion: string | null;
  } | null;
  /**
   * For a union of two distinct members besides `null` that is no error, whether the type checker's screen takes it
   * (#4795, rulings 81118, 81559 and 81726): at a variable, a result or under a variable's `?`, each member a scalar type
   * but `number` or a whole list, set or dict, of one element type, a bare one's being its own; else it holds the union
   * at the written type. `null` for an error and for a union of one type.
   */
  readonly taken: boolean | null;
}

/** The places a type is written (V30 §13; ADR 0021 3.4, and 4.1 for a type test), each with a value that fits it. */
const UNION_PLACES: readonly (readonly [string, (type: string, value: string) => string])[] = [
  ["a variable", (type, value) => `let x: ${type} = ${value}`],
  ["a global", (type, value) => `global x: ${type} = ${value}`],
  ["a parameter", (type) => `function use(x: ${type}) {\n}`],
  ["a result", (type, value) => `function make: ${type} {\n return ${value}\n}`],
  ["a type test", (type) => `if hostValue is ${type} {\n say "yes"\n}`],
  [
    "a case's type test",
    (type) => `switch hostValue {\n case is ${type} { say "yes" }\n default { say "no" }\n}`,
  ],
];

/** The places inside another type, at a variable: a list or set element, a dict value, an optional, a list's list. */
const UNION_NESTINGS: readonly (readonly [string, (of: Form) => Form])[] = [
  ["a list's element", (of) => collection("list", of)],
  ["a set's element", (of) => collection("set", of)],
  ["a dict's value", (of) => collection("dict", of)],
  ["an optional", (of) => optional(of)],
  ["a list's list's element", (of) => collection("list", collection("list", of))],
];

/** An empty value of a form's first whole collection, else `null`: a value that every form here admits. */
function emptyOf(form: Form): string {
  for (const member of members(form)) {
    const kind =
      member.kind === "collection"
        ? member.collection
        : member.kind === "name"
          ? member.name
          : null;
    if (kind === "list") return "[]";
    if (kind === "set") return "set[]";
    if (kind === "dict") return "dict{}";
  }
  return "null";
}

/**
 * The whole collections of `integer` that have V30's suggestion for its example `h`'s form (the owner's #1104 point 3),
 * each with the text that stands for it inside the union and the collection around the union, a `?` where it is written.
 */
const SUGGESTED: Readonly<Record<string, readonly [string, (inside: string) => string]>> = {
  "list[integer]": ["integer", (inside) => `list[${inside}]`],
  "set[integer]": ["integer", (inside) => `set[${inside}]`],
  "dict[string, integer]": ["integer", (inside) => `dict[string, ${inside}]`],
  "list[integer?]": ["integer?", (inside) => `list[${inside}]`],
  "list[integer]?": ["integer", (inside) => `list[${inside}]?`],
};

/**
 * V30's suggestion for its example `h`'s form, here a `SUGGESTED` collection beside a type name that is no collection,
 * not `null` and not `integer` (`g`'s form has none): the union inside the collection, its members in their written order.
 */
function suggestionOf(pair: readonly Form[]): string | null {
  const texts = pair.map(formText);
  const at = texts.findIndex((text) => Object.hasOwn(SUGGESTED, text));
  const other = pair[1 - at];
  if (
    at < 0 ||
    other?.kind !== "name" ||
    ["integer", "null", "list", "set", "dict"].includes(other.name)
  )
    return null;
  const [element, around] = SUGGESTED[texts[at]!]!;
  return around(texts.map((text, index) => (index === at ? element : text)).join(" | "));
}

/** The placements where the screen takes a union that holds a whole collection: a root union. */
export const TAKING_PLACEMENTS: ReadonlySet<string> = new Set([
  "a variable",
  "a result",
  "a variable, inside an optional",
]);

/** `taken` of a pair at a placement (`UnionRuleCase`), from its members besides `null`. */
function takenOf(pair: readonly Form[], placement: string): boolean | null {
  const held = pair.flatMap(members).filter((member) => formText(member) !== "null");
  if (new Set(held.map(formText)).size !== 2) return null;
  const elements = new Set(
    held.flatMap((member) =>
      member.kind === "collection"
        ? [formText(member.of)]
        : member.kind === "name" && COLLECTIONS.some((bare) => bare === member.name)
          ? ["bare"]
          : [],
    ),
  );
  return (
    TAKING_PLACEMENTS.has(placement) &&
    elements.size <= 1 &&
    held.every((member) =>
      member.kind === "name"
        ? (SCALAR_NAMES.some((scalar) => scalar === member.name) && member.name !== "number") ||
          COLLECTIONS.some((bare) => bare === member.name)
        : member.kind === "collection",
    )
  );
}

/**
 * V30 §13's union rule (ADR 0029 decision 1): each whole collection form beside each type name (at a variable every one)
 * or another collection, both orders, at each place (`UNION_PLACES`, `UNION_NESTINGS`): beside `object` or a
 * program-control type one compile error with `suggestionOf`'s suggestion, else valid, as are its controls beside `null`
 * and beside itself. A union inside a collection and the other valid forms are `V30_TYPE_MATRIX`'s.
 */
export const UNION_RULE_MATRIX: readonly UnionRuleCase[] = (() => {
  const integer = name("integer");
  const string = name("string");
  const wholes = [
    collection("list", integer),
    collection("set", integer),
    collection("dict", integer),
    name("list"),
    name("set"),
    name("dict"),
    optional(collection("list", integer)),
    collection("list", optional(integer)),
  ];
  const otherWholes = [
    // (of `integer`, beside a whole collection of `integer` of another kind: one element type)
    collection("list", integer),
    collection("set", integer),
    collection("dict", integer),
    collection("list", string),
    collection("set", string),
    collection("dict", string),
    name("list"),
    name("set"),
    name("dict"),
  ];
  const everyName = [...SCALAR_NAMES, "object", ...CONTROL_NAMES].map(name);
  const representatives = ["integer", "string", "object", "range"].map(name);
  const places = [
    ...UNION_PLACES.map(([place, line], index) => ({
      place,
      placement: place,
      line,
      around: (of: Form) => of,
      every: index === 0,
    })),
    ...UNION_NESTINGS.map(([nesting, around]) => ({
      place: "a variable",
      placement: `a variable, inside ${nesting}`,
      line: UNION_PLACES[0]![1],
      around,
      every: false,
    })),
  ];
  const out: UnionRuleCase[] = [];
  const sources = new Set<string>();
  for (const { place, placement, line, around, every } of places)
    for (const whole of wholes) {
      const besides = [
        ...(every ? everyName : representatives),
        ...otherWholes.filter((other) => formText(other) !== formText(whole)),
      ];
      const pairs = [
        ...besides.flatMap((other) =>
          [
            [whole, other],
            [other, whole],
          ].map((pair) => ({
            pair,
            valid:
              other.kind !== "name" ||
              !["object", ...CONTROL_NAMES].some((held) => held === other.name),
          })),
        ),
        { pair: [whole, name("null")], valid: true },
        { pair: [name("null"), whole], valid: true },
        // (the same collection twice is one type, also beside `null`)
        { pair: [whole, whole], valid: true },
        { pair: [whole, name("null"), whole], valid: true },
      ];
      for (const { pair, valid } of pairs) {
        const type = formText(around(union(...pair)));
        const source = `${line(type, emptyOf(around(union(...pair))))}\nexit\n`;
        // (a pair of two unrestricted collections comes from either of them)
        if (sources.has(source)) continue;
        sources.add(source);
        const start = source.indexOf(type);
        if (start < 0 || source.lastIndexOf(type) !== start)
          throw new Error(`The written type is not once in ${JSON.stringify(source)}.`);
        const unionText = formText(union(...pair));
        const unionStart = start + type.indexOf(unionText);
        out.push({
          name: `${place}: ${type}`,
          placement,
          source,
          error: valid
            ? null
            : {
                site: `${start}:${start + type.length}`,
                union: `${unionStart}:${unionStart + unionText.length}`,
                suggestion: suggestionOf(pair),
              },
          taken: valid ? takenOf(pair, placement) : null,
        });
      }
    }
  return out;
})();
