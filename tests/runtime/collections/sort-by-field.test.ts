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
  ["the lowest first", 'sort(by: "level")', "gag rope cuffs"],
  [
    "the highest first, equal ones still in their order",
    'sort(by: "level", descending: true)',
    "rope cuffs gag",
  ],
  [
    "the lowest first with descending: false",
    'sort(descending: false, by: "level")',
    "gag rope cuffs",
  ],
  ["by text, by code point", 'sort(by: "name")', "cuffs gag rope"],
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

test("a sort whose descending: waits plays the same restored or forked at the wait", async () => {
  const played = await playContinued(
    `${TOYS}function later {\n    wait 1 s\n    return true\n}\ntoys.sort(by: "level", descending: later())\n${NAMES}`,
  );
  assert.equal(played.said.at(-1), "rope cuffs gag");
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
    "An object in 'toys' may have no property 'levle' here. If it has none, the Tease stops with an error at this line. Did you mean 'level'?",
    'toys.sort(by: "levle")',
  ],
  [
    "a field that saved objects may lack is a warning",
    'let toys: object[] = load("toys", default: [])\ntoys.sort(by: "level")\nexit',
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
    'let toys: object[] = [{ level: 2 }, { level: "high" }]\ntoys.sort(by: "level")\nexit',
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
