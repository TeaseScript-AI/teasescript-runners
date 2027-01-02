import assert from "node:assert/strict";
import { test } from "node:test";
import { compileSource, parse } from "../../src/index.js";

// V30 §13 and ADR 0029 decisions 1 and 2: what a collection holds stands in brackets after its name, and the spelling
// before it is a compile error that names the new one.

const at = (site: string, text: string): string => site.replace("@", () => text);

const errorsOf = (source: string) =>
  compileSource(`${source}\nexit`, { globals: ["h"] }).diagnostics.filter(
    ({ severity }) => severity === "error",
  );

/** Each error as `code «what it marks» message`. */
const told = (source: string): string[] =>
  errorsOf(source).map(
    ({ code, message, span }) =>
      `${code} «${source.slice(span.start.offset, span.end.offset)}» ${message}`,
  );

/** The one error over `old` at `site`, and the type that it writes anew, if any, which compiles there. */
const writtenAnew = (site: string, old: string): string | null => {
  const source = at(site, old);
  const [error, ...more] = errorsOf(source);
  assert.deepEqual(more, [], source);
  assert.equal(error?.code, "TSP021", source);
  const { start, end } = error.span;
  assert.equal(source.slice(start.offset, end.offset), old, source);
  const code = /^Write this type as '([^']*)'\. /.exec(error.message)?.[1] ?? null;
  if (code !== null)
    assert.deepEqual(told(source.slice(0, start.offset) + code + source.slice(end.offset)), []);
  return code;
};

const RULE =
  "What a list, set or dict holds stands in brackets after that word, as in 'list[string]', 'set[string]' or 'dict[string, integer]'.";

test("a type in the earlier spelling is one error, which writes it anew where that compiles", () => {
  for (const [old, now, site = "let x: @ = h"] of [
    ["integer[]", "list[integer]"],
    ["integer set", "set[integer]"],
    ["(integer | string)?[]?", "list[(integer | string)?]?"],
    ["integer?[] dict set", "set[dict[string, list[integer?]]]"],
    ["list[integer[]]", "list[list[integer]]"],
    ["dict[string, integer][]", "list[dict[string, integer]]", "function f(x: @) { exit }"],
    ["list[]", "list[list]", "function f: @ { return [] }"],
    ["integer dict", "dict[string, integer]", "if h is not @ { exit }"],
    ["string | integer[]", "string | list[integer]"],
    // Where the new type meets another error, the rule alone is told.
    ["(number | integer)[]", null],
    ["object[]", null, 'global x: @ = load("saved", default: [])'],
    ["string[]", null, "let x: @ = [1]"],
    ["integer /* whole */ []", null],
  ] as const)
    assert.equal(writtenAnew(site, old), now, at(site, old));
  const two = "function f(x: integer[] = h): integer set { return x }";
  assert.deepEqual(told(two), [`TSP021 «integer[]» ${RULE}`, `TSP021 «integer set» ${RULE}`]);
  // Nothing proves a fix to a parse alone.
  const bare = `${RULE} A list of sets is 'list[set]', and a bare 'set' means a set of any values.`;
  assert.deepEqual(
    parse("let x: set[] = h").diagnostics.map(({ message }) => message),
    [bare],
  );
  assert.deepEqual(told("if h is set[] { exit }"), [
    `TSP021 «set[]» ${bare} To compare values instead, use '=='.`,
  ]);
  assert.deepEqual(told("let x: int[] = h"), [
    "TSP021 «int» 'int' is not a type. Use 'integer'.",
    `TSP021 «int[]» ${RULE}`,
  ]);
});

test("a mistake in a type is one error, and what stands behind it is read on", () => {
  const several = "For values of several types, write '|' between them, as in";
  const arity = `A list has one type in its brackets. ${several} 'list[integer | string]'.`;
  const dict =
    "A dict has two types in its brackets, of its keys and of its values, as in 'dict[string, integer]'. " +
    `${several} 'dict[string, integer | string]'.`;
  const missing =
    "Expected a type such as string, integer, number, boolean, duration, or a list type such as list[string].";
  const values =
    "Expected a comma and the type of the dict's values, as in 'dict[string, integer]'.";
  const only = "Only 'list', 'set' and 'dict' take a type in brackets, as in 'list[string]'.";
  for (const [type, error] of [
    ["list[integer, string?]?", `TSP021 «[integer, string?]» ${arity}`],
    ["list[integer string]", `TSP021 «string» ${arity}`],
    ["dict[integer | string] | string", `TSP021 «[integer | string]» ${dict}`],
    ["(dict[string, integer, string])", `TSP021 «[string, integer, string]» ${dict}`],
    ["dict[string: integer]?", `TSP021 «:» ${values}`],
    ["integer[string] | string", `TSP021 «[» ${only}`],
    ["list[integer][set[integer]]?", `TSP021 «[» ${only}`],
    ["(list[integer,])? | string", `TSP021 «» ${missing}`],
    ["set[integer | ]?", `TSP021 «» ${missing}`],
    ["list[list[int]?]?", "TSP021 «int» 'int' is not a type. Use 'integer'."],
  ] as const)
    for (const site of ["let x: @ = h", "if h is @ { exit }", "switch h { case is @ { exit } }"])
      assert.deepEqual(told(at(site, type)), [error], at(site, type));
  const body = "TSP013 «» Expected a variable identifier after 'let'.";
  const int = "TSP021 «int» 'int' is not a type. Use 'integer'.";
  const orCompare = " To compare values instead, use '=='.";
  for (const [source, errors] of [
    [
      "let x: list[int] = [1 +]",
      [int, "TSP012 «» Expected an expression after the arithmetic operator."],
    ],
    ["function f(x: list[int) { let = 3 }", [int, body]],
    ["function f(x: list[int], y): list[int] { let = 3 }", [int, int, body]],
    [
      "function f(x: set[integer, y: integer) { exit }",
      ["TSP017 «» The '[' on line 1 has no ']'. Every '[' needs its own ']', as in '[1, 2]'."],
    ],
    ["switch h { case is list[int] { let = 3 } default { let = 4 } }", [int, body, body]],
    ["function f(x: list[int, y: integer) { exit }", [int]],
    // Words that may be a value too, and that neither reading finds whole.
    ["if h is int? { exit }", [int + orCompare]],
    ["if h is set[null | ] { exit }", [`TSP021 «» ${missing}${orCompare}`]],
  ] as const)
    assert.deepEqual(told(source), errors, source);
});

test("after 'is' stands a type, unless a value stands there whole", () => {
  const TYPES = ["set", "dict", "set[\n  integer\n]", "set[set[(integer | string)?]]", "timer"];
  const VALUES = [
    "set[1, 2]",
    "set[null, set[]]",
    "set[].length",
    "set[card.text]",
    "set[h is integer]",
    'set[script("next.tease")]',
    "dict{}",
    'dict{ "count": 1 }["count"]',
    "(dict{ a: 1 })",
  ];
  for (const site of ["if h is @ { exit }", "switch h { case is @ {} default { exit } }"]) {
    for (const type of TYPES) assert.deepEqual(told(at(site, type)), [], at(site, type));
    for (const value of VALUES) {
      const [error = "no error", ...more] = told(at(site, value));
      assert.ok(error.startsWith(`TSP021 «${value}» '`), `${at(site, value)}: ${error}`);
      assert.match(error, / checks a type\. .*'=='/u);
      assert.deepEqual(more, [], at(site, value));
    }
  }
  for (const site of ["if h is not @ { exit }", "switch h { case is not @ { exit } }"]) {
    assert.deepEqual(told(at(site, "set[integer]")), []);
    assert.match(told(at(site, "set[1]")).join("\n"), /^TSP021 «set\[1\]» .*'!='[^\n]*$/);
  }
  // A name that other languages give a type is a variable's here, so both are told.
  for (const [value, type] of [
    ["set[text]", "string"],
    ["set[int]", "integer"],
  ]) {
    const error = told(`let text = 1\nif h is ${value} { exit }`).join("\n");
    assert.match(error, new RegExp(`^TSP021 .*Use '${type}'\\. To compare instead, use '=='`, "u"));
  }
  const spare = told('switch h { case is dict{ "a": 1 } case 2 { exit } }').slice(1);
  assert.deepEqual(spare, ["TSP018 «» Expected '{' to start the block."]);
  assert.deepEqual(told("switch h { case is set[1] { let = 3 } default { let = 4 } }").slice(1), [
    "TSP013 «» Expected a variable identifier after 'let'.",
    "TSP013 «» Expected a variable identifier after 'let'.",
  ]);
  const fallback = told("if h is null otherwise 1 { exit }");
  assert.match(fallback.join("\n"), /'score == \(saved otherwise 0\)'\.$/);
});
