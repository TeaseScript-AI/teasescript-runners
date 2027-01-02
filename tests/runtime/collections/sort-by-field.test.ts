import assert from "node:assert/strict";
import test from "node:test";

import { compileSource } from "../../../src/compiler.js";
import { playContinued, type PlayOptions, playValid } from "../../helpers/runtime/emitted-play.js";
import type {
  SerializableRuntimeObject,
  SerializableRuntimeValue,
} from "../../../src/values/value-shapes.js";

// `sort(by: "level", descending: true)`: V30 §16, ADR 0037 decision 5.

const TOYS =
  'let toys = [{ name: "rope", level: 2 }, { name: "gag", level: 1 }, { name: "cuffs", level: 2 }]\n';
const NAMES = 'say "${toys[0].name} ${toys[1].name} ${toys[2].name}"\nexit';

function diagnostics(source: string): [string, string, string][] {
  return compileSource(source).diagnostics.map((diagnostic) => [
    `${diagnostic.severity} ${diagnostic.code}`,
    diagnostic.message,
    source.slice(diagnostic.span.start.offset, diagnostic.span.end.offset),
  ]);
}

for (const [title, call, expected] of [
  [
    "the lowest first with descending: false",
    'sort(descending: false, by: "level")',
    "gag rope cuffs",
  ],
  ["the lowest first without it, text by code point", 'sort(by: "name")', "cuffs gag rope"],
] as const)
  test(`sort by a field puts ${title}`, () => {
    assert.deepEqual(playValid(`${TOYS}toys.${call}\n${NAMES}`).said, [expected]);
  });

test("sort with descending: alone orders the elements themselves", () => {
  assert.deepEqual(
    playValid("let xs = [2, 3.5, 1]\nxs.sort(descending: true)\nsay xs.join()\nexit").said,
    ["3.5, 2, 1"],
  );
});

test("a sort by a field of an empty list leaves it empty", () => {
  assert.deepEqual(playValid('let toys = []\ntoys.sort(by: "level")\nsay toys.length\nexit').said, [
    "0",
  ]);
});

test("a sort orders what its descending: left in the list, the same restored or forked at a wait in it", async () => {
  const { said } = await playContinued(
    `let toys = [{ name: "rope", level: null }, { name: "gag", level: null }, { name: "cuffs", level: null }]\nfunction refill {\n    wait 1 s\n    toys[0].level = 2\n    toys[1].level = 1\n    toys[2].level = 2\n    return true\n}\ntoys.sort(by: "level", descending: refill())\n${NAMES}`,
    { warnings: ["TSV043"] },
  );
  assert.equal(said.at(-1), "rope cuffs gag");
});

const ORDERS = "sort() sorts numbers, text, durations, angles, or date and time values";
for (const [title, source, code, message, text] of [
  [
    "a field that no object has names the fields there are",
    `${TOYS}toys.sort(by: "levle")\nexit`,
    "error TSV043",
    "No object in 'toys' has a property 'levle'. Their properties are 'name' and 'level'. Did you mean 'level'?",
    '"levle"',
  ],
  [
    "a field that some object lacks is a warning",
    'let toys = [{ name: "rope", level: 2 }, { name: "gag" }]\ntoys.sort(by: "level")\nexit',
    "warning TSV043",
    "An object in 'toys' may have no property 'level' here. If it has none, the Tease stops with an error at this line.",
    'toys.sort(by: "level")',
  ],
  [
    "a field that a saved list's default lacks asks about the one it may misspell",
    'let toys = load("toys", default: [{ name: "none", level: 0 }])\ntoys.sort(by: "levle")\nexit',
    "warning TSV043",
    "An object in 'toys' may have no property 'levle' here. If it has none, the Tease stops with an error at this line. Known properties include 'name' and 'level'. Did you mean 'level'?",
    'toys.sort(by: "levle")',
  ],
  [
    "a field that saved objects may lack is a warning",
    'let toys: list[object] = load("toys", default: [])\ntoys.sort(by: "level")\nexit',
    "warning TSV043",
    "An object in 'toys' may have no property 'level' here. If it has none, the Tease stops with an error at this line.",
    'toys.sort(by: "level")',
  ],
  [
    "a field of a kind that has no order",
    'let toys = [{ clean: true }, { clean: false }]\ntoys.sort(by: "clean")\nexit',
    "error TSV043",
    `${ORDERS}, but 'clean' of the objects in 'toys' holds true or false values.`,
    'toys.sort(by: "clean")',
  ],
  [
    "a field that may hold two kinds is a warning",
    'let toys: list[object] = [{ level: 2 }, { level: "high" }]\ntoys.sort(by: "level")\nexit',
    "warning TSV043",
    "sort() sorts elements of one type, but 'level' of the objects in 'toys' may hold both numbers and text here. If it does, the Tease stops with an error at this line.",
    'toys.sort(by: "level")',
  ],
  [
    "a field of elements that are no objects",
    'let xs = [2, 1]\nxs.sort(by: "level")\nexit',
    "error TSV043",
    "sort(by: ...) needs a list of objects, but 'xs' holds whole numbers.",
    'xs.sort(by: "level")',
  ],
  [
    "a field whose name is not written in the call",
    `${TOYS}let field = "level"\ntoys.sort(by: field)\nexit`,
    "error TSV043",
    "sort(...) needs the name of a property as its by:, written in the call as text, as in 'by: \"level\"'.",
    "field",
  ],
  [
    "a descending: that is not true or false",
    `${TOYS}toys.sort(by: "level", descending: "yes")\nexit`,
    "error TSV043",
    "sort() needs true or false (boolean) for 'descending', but '\"yes\"' is text (string).",
    '"yes"',
  ],
  [
    "a name that sort does not take",
    `${TOYS}toys.sort(by: "level", desc: true)\nexit`,
    "error TSV022",
    "sort() has no parameter 'desc'. Its named arguments are 'by:' and 'descending:'.",
    "desc",
  ],
  [
    "a field that no object had before a function in descending: ran is a warning",
    `${TOYS}function chosen {\n    return true\n}\ntoys.sort(by: "levle", descending: chosen())\nexit`,
    "warning TSV043",
    "An object in 'toys' may have no property 'levle' here. If it has none, the Tease stops with an error at this line. Known properties include 'name' and 'level'. Did you mean 'level'?",
    'toys.sort(by: "levle", descending: chosen())',
  ],
  [
    "a field that no object has after a removal, beside a descending: that only reads",
    `${TOYS}toys.removeFirst()\nlet order = "down"\ntoys.sort(by: "levle", descending: not order.contains("up"))\nexit`,
    "error TSV043",
    "No object in 'toys' has a property 'levle'. Their properties are 'name' and 'level'. Did you mean 'level'?",
    '"levle"',
  ],
  [
    "null in the field before a method in descending: took it out",
    'let toys = [{ level: null }]\ntoys.sort(by: "level", descending: toys.removeFirst().level == null)\nexit',
    "warning TSV043",
    "sort() sorts numbers, text, durations, angles, or date and time values, but 'level' of the objects in 'toys' may hold null here. If it does, the Tease stops with an error at this line.",
    'toys.sort(by: "level", descending: toys.removeFirst().level == null)',
  ],
  [
    "a field of an empty list whose objects never had it",
    `${TOYS}let none = toys.take(0)\nnone.sort(by: "levle")\nexit`,
    "error TSV043",
    "No object in 'none' has a property 'levle'. Their properties are 'name' and 'level'. Did you mean 'level'?",
    '"levle"',
  ],
  [
    "a field that no object had before a function cleared the list is a warning",
    `${TOYS}function empty {\n    toys.removeFirst()\n    toys.clear()\n}\nempty()\nlet left = toys.take(1)\nleft.sort(by: "levle")\nexit`,
    "warning TSV043",
    "An object in 'left' may have no property 'levle' here. If it has none, the Tease stops with an error at this line. Known properties include 'name' and 'level'. Did you mean 'level'?",
    'left.sort(by: "levle")',
  ],
  [
    "a field that no object had before a key in the path took it out is a warning",
    'let boxes = [[{ slot: 0 }]]\nboxes[boxes[0].removeFirst().slot].sort(by: "level")\nexit',
    "warning TSV043",
    "An object in 'boxes[boxes[0].removeFirst().slot]' may have no property 'level' here. If it has none, the Tease stops with an error at this line. Known properties include 'slot'.",
    'boxes[boxes[0].removeFirst().slot].sort(by: "level")',
  ],
  [
    "elements that have no order in a list that is cleared later",
    "let xs = [true]\nxs.sort()\nxs.clear()\nexit",
    "error TSV043",
    `${ORDERS}, but 'xs' holds true or false values.`,
    "xs.sort()",
  ],
  [
    "elements that have no order in a copy that may be empty, with descending:, is a warning",
    "let xs = [true]\nlet none = xs.take(0)\nnone.sort(descending: true)\nexit",
    "warning TSV043",
    `${ORDERS}, but 'none' may hold true or false values here. If it does, the Tease stops with an error at this line.`,
    "none.sort(descending: true)",
  ],
  [
    "a field that no object has in a list from a dict's values and difference(...)",
    'let boards = dict{ red: [{ level: 1 }] }\nlet red = boards.values.first\nlet rows = red.difference([])\nrows.sort(by: "levle")\nexit',
    "warning TSV043",
    "An object in 'rows' may have no property 'levle' here. If it has none, the Tease stops with an error at this line. Known properties include 'level'. Did you mean 'level'?",
    'rows.sort(by: "levle")',
  ],
  [
    "a field whose name looks like a path",
    'let toys = [{ level: { now: 2 } }]\ntoys.sort(by: "level.now")\nexit',
    "error TSV043",
    "No object in 'toys' has a property 'level.now'. Their only property is 'level'.",
    '"level.now"',
  ],
  [
    "a field in a list of which the compiler does not know that it holds objects",
    'let toys = [{ level: 1 }, { score: 2 }]\nlet left = toys.difference([])\nlet rows = [left].first\nrows.sort(by: "levle")\nexit',
    "warning TSV043",
    "sort(by: ...) needs a list of objects, but 'rows' may hold values of another type here. If it does, the Tease stops with an error at this line. Known properties include 'level' and 'score'. Did you mean 'level'?",
    'rows.sort(by: "levle")',
  ],
] as const)
  test(`the compiler reports at a sort ${title}`, () => {
    assert.deepEqual(diagnostics(source), [[code, message, text]]);
  });

const thing = (name: string, value: string | number): SerializableRuntimeObject => ({
  kind: "object",
  properties: [{ name, value }],
});

/** A host function that gives `value`, which the compiler cannot know. */
const given = (value: SerializableRuntimeValue): PlayOptions => ({
  builtins: { given: () => value },
  warnings: ["TSV043"],
});

for (const [title, items, code, message] of [
  [
    "an object without the field",
    [thing("level", 2), thing("level", 1), thing("name", "gag")],
    "TSV043",
    "sort(...): an object in the list has no property 'level'.",
  ],
  [
    "an element that is no object",
    [thing("level", 2), 1],
    "TSV043",
    "sort(...) needs a list of objects for by:, not a list that holds a whole number (integer).",
  ],
  [
    "fields of two kinds",
    [thing("level", 2), thing("level", "high")],
    "TSR060",
    "sort() needs values of 'level' of one kind, but this list has numbers and texts.",
  ],
] as const)
  test(`a sort by a field of outside data stops at ${title} and leaves the list as it was`, () => {
    const { failure, session } = playValid(
      'let toys = given()\nlet before = toys\ntoys.sort(by: "level")\nexit',
      given({ kind: "list", items: [...items] }),
    );
    assert.deepEqual([failure?.code, failure?.message], [code, message]);
    const bindings = session.inspectState().chain[0]!.bindings;
    const held = (name: string) => bindings.find((binding) => binding.name === name)?.value;
    assert.notEqual(held("before"), undefined);
    assert.deepEqual(held("toys"), held("before"));
  });

test("a sort by a field of text from outside says that text has no such method", () => {
  const { failure } = playValid('given().sort(by: "level")\nexit', given("rope"));
  assert.deepEqual([failure?.code, failure?.message], ["TSR016", "Text has no method 'sort'."]);
});

test("a sort stops at a descending: from outside that is not true or false", () => {
  const { failure } = playValid("let xs = [2, 1]\nxs.sort(descending: given())\nexit", given(3));
  assert.deepEqual(
    [failure?.code, failure?.message],
    [
      "TSV043",
      "'descending:' of sort(...) takes true or false (boolean), not a whole number (integer).",
    ],
  );
});
