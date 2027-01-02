import assert from "node:assert/strict";
import { test } from "node:test";
import { parse } from "../../src/index.js";

// V30 §13 and ADR 0029 decisions 1 and 2: what a collection holds stands in brackets after its name, and the spelling
// before it is a compile error that names the new one.

const told = (source: string): string[] =>
  parse(source).diagnostics.map(
    ({ code, message, span }) =>
      `${code} «${source.slice(span.start.offset, span.end.offset)}» ${message}`,
  );

test("a type in the earlier spelling is one error that writes the whole type anew", () => {
  const rule = "The type of what a list, set or dict holds stands in brackets after that word.";
  for (const [old, written, rest = `. ${rule}`] of [
    ["integer[]", "list[integer]"],
    ["integer set", "set[integer]"],
    ["integer dict", "dict[string, integer]"],
    ["(integer | string)[]", "list[integer | string]"],
    ["(integer | string)?[]?", "list[(integer | string)?]?"],
    ["integer?[] dict set", "set[dict[string, list[integer?]]]"],
    ["string | integer[] | boolean set", "string | list[integer] | set[boolean]"],
    ["list[integer[]]", "list[list[integer]]"],
    ["dict[string, integer][]", "list[dict[string, integer]]"],
    ["list[]", "list[list]", " for a list of lists, or as 'list' for a list of any values."],
    ["set[]", "list[set]", " for a list of sets, or as 'set' for a set of any values."],
  ] as const) {
    const error = `TSP021 «${old}» Write this type as '${written}'${rest}`;
    assert.deepEqual(told(`let x: ${old} = y`), [error]);
    assert.deepEqual(told(`function f(x: ${old} = y): ${old} { return x }`), [error, error]);
    assert.deepEqual(told(`if x is ${old} { exit }`), [error]);
    assert.deepEqual(told(`switch x { case is not ${old} { exit } }`), [error]);
    assert.deepEqual(told(`let x: ${written} = y`), []);
  }
  assert.deepEqual(told("let x: int[] = y"), [
    "TSP021 «int» 'int' is not a type. Use 'integer'.",
    `TSP021 «int[]» Write this type as 'list[integer]'. ${rule}`,
  ]);
});

test("brackets that do not hold what their collection takes say what to write", () => {
  const two = "A dict has two types in its brackets, of its keys and of its values.";
  for (const [type, error] of [
    [
      "list[integer, string?]",
      "TSP021 «[integer, string?]» A list has one type in its brackets. To allow each of these, write 'list[integer | string?]'.",
    ],
    [
      "dict[integer | string]",
      `TSP021 «[integer | string]» ${two} For text keys, write 'dict[string, integer | string]'.`,
    ],
    [
      "dict[string, integer, string]",
      `TSP021 «[string, integer, string]» ${two} To allow values of each of these types, write 'dict[string, integer | string]'.`,
    ],
    [
      "dict[integer, string]",
      "TSP021 «[integer, string]» The keys of a dict are text, so its first type is 'string', as in 'dict[string, string]'. Keys of other types are planned for TeaseScript and do not work yet.",
    ],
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
    assert.deepEqual(told(`let x: ${type} = y`), [error]);
});

test("after 'is', 'set[' starts a type or a set of values by what stands in it", () => {
  for (const type of ["set[integer]", "set[(integer | string)?]", "set[\n  set[string]\n]", "set"])
    assert.deepEqual(told(`if x is ${type} { exit }`), [], type);
  for (const value of ["set[1, 2]", "set[mood]", 'set[set["a"]]'])
    assert.deepEqual(
      told(`if x is ${value} { exit }`),
      [`TSP021 «${value}» 'is' checks a type. Use '==' to compare values.`],
      value,
    );
});
