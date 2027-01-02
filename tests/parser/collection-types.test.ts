import assert from "node:assert/strict";
import { test } from "node:test";
import { compileSource } from "../../src/index.js";

// V30 §13 and ADR 0029 decisions 1 and 2: what a collection holds stands in brackets after its name, and the spelling
// before it is a compile error that names the new one.

const PLACES = {
  let: (type: string) => `let x: ${type} = h`,
  is: (type: string) => `if h is ${type} { exit }`,
  "is not": (type: string) => `if h is not ${type} { exit }`,
  "case is": (type: string) => `switch h { case is ${type} { exit } }`,
  "case is not": (type: string) => `switch h { case is not ${type} { exit } }`,
};
const AFTER_IS = Object.values(PLACES).slice(1);

const errors = (source: string): string[] =>
  compileSource(`${source}\nexit`, { globals: ["h"] })
    .diagnostics.filter(({ severity }) => severity === "error")
    .map(
      ({ code, message, span }) =>
        `${code} «${source.slice(span.start.offset, span.end.offset)}» ${message}`,
    );

/** The one error of a source; every type that it names compiles. */
const told = (source: string): string => {
  const [error, ...more] = errors(source);
  assert.deepEqual(more, [], source);
  for (const [, type] of error?.matchAll(/'((?:list|set|dict)\[.*?\]\??)'/g) ?? [])
    assert.deepEqual(errors(PLACES.let(type!)), [], `${source}: ${type}`);
  return error ?? "no error";
};

const RULE = "The type of what a list, set or dict holds stands in brackets after that word";

test("a type in the earlier spelling is one error that writes the whole type anew", () => {
  for (const [old, written, rest = `. ${RULE}.`] of [
    ["integer[]", "list[integer]"],
    ["integer set", "set[integer]"],
    ["integer dict", "dict[string, integer]"],
    ["(integer?)[]?", "list[integer?]?"],
    ["integer?[] dict set", "set[dict[string, list[integer?]]]"],
    ["list[integer[]]", "list[list[integer]]"],
    ["dict[string, integer][]", "list[dict[string, integer]]"],
    ["list[]", "list[list]", " for a list of lists. A bare 'list' means a list of any values."],
    ["set[]", "list[set]", " for a list of sets. A bare 'set' means a set of any values."],
  ] as const)
    for (const place of Object.values(PLACES))
      assert.equal(told(place(old)), `TSP021 «${old}» Write this type as '${written}'${rest}`);
  const places = "function f(x: integer[] = h): integer set { return x }";
  assert.deepEqual(
    errors(places).map((error) => error.split(".")[0]),
    [
      "TSP021 «integer[]» Write this type as 'list[integer]'",
      "TSP021 «integer set» Write this type as 'set[integer]'",
    ],
  );
});

test("a type in the earlier spelling is written anew only where that is sure to compile", () => {
  for (const old of [
    "(integer | string)[]",
    "string | integer[] | boolean set",
    "list[(object | integer[])?]",
    "null[]",
  ])
    assert.equal(
      told(PLACES.let(old)),
      `TSP021 «${old}» ${RULE}, as in 'list[string]', 'set[string]' or 'dict[string, integer]'.`,
    );
  assert.equal(told("let x: int[] = h"), "TSP021 «int» 'int' is not a type. Use 'integer'.");
  for (const lost of ["list[integer, string]", "set[object, list[integer]]", "dict[integer]"])
    for (const old of [`${lost}[]`, `${lost} set`, `list[${lost}] dict`, `${lost} | integer[]`])
      assert.match(told(PLACES.let(old)), /^TSP021 «\[[^»]*\]» A (list|set|dict) has /);
});

test("brackets that do not hold what their collection takes say what to write", () => {
  const several = "For values of several types, write '|' between them, as in";
  const dict =
    "A dict has two types in its brackets, of its keys and of its values, as in 'dict[string, integer]'. " +
    `${several} 'dict[string, integer | string]'.`;
  for (const [type, error] of [
    [
      "list[integer, string?]",
      `TSP021 «[integer, string?]» A list has one type in its brackets. ${several} 'list[integer | string]'.`,
    ],
    ["dict[integer | string]", `TSP021 «[integer | string]» ${dict}`],
    ["dict[string, integer, string]", `TSP021 «[string, integer, string]» ${dict}`],
    [
      "integer[string]",
      "TSP021 «[» Only 'list', 'set' and 'dict' take a type in brackets, as in 'list[string]'.",
    ],
    ["set[integer", "TSP017 «» Expected ']' after what the set holds."],
    [
      "dict[string: integer]",
      "TSP017 «» Expected a comma and the type of the dict's values, as in 'dict[string, integer]'.",
    ],
  ] as const)
    assert.equal(told(PLACES.let(type)), error);
});

test("after 'is' stands a type, unless the same words read whole only as a value", () => {
  for (const place of AFTER_IS) {
    for (const type of [
      "set",
      "dict",
      "set[\n  integer\n]",
      "set[dict]",
      "set[set[(integer | string)?]]",
    ])
      assert.equal(told(place(type)), "no error", place(type));
    for (const value of [
      "set[1, 2]",
      "set[h]",
      "set[null, 1]",
      "set[null == h]",
      "set[dict{}]",
      "set[dict{ a: 1 }, 1]",
      "set[set[], set[1]]",
      "(set[dict{}])",
      "dict{}",
      "dict{ a: 1 }",
      "null otherwise 1",
    ])
      assert.match(
        told(place(value)),
        /^TSP021 «.*» '(case )?is( not)?' checks a type\. /,
        place(value),
      );
    for (const [type, error] of [
      ["set[null, integer]", "«[null, integer]» A set has one type in its brackets."],
      ["set[dict[integer]]", "«[integer]» A dict has two types in its brackets"],
      ["set[int]", "«int» 'int' is not a type. Use 'integer'."],
    ] as const)
      assert.ok(told(place(type)).startsWith(`TSP021 ${error}`), place(type));
  }
});
