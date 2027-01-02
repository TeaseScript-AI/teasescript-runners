import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileSource } from "../../../src/compiler.js";
import type { RuntimeCapabilityCall } from "../../../src/runtime/values/builtin-calls.js";
import { playContinued, type PlayOptions, playValid } from "../../helpers/runtime/emitted-play.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

/** A script identity: the compiler follows its calls (V30 §11), so it knows what one gives, unlike a host value. */
const DYNAMIC = "function dynamic(value) {\n    return value\n}\n";

/** A host function that gives back its argument, so `dynamic(...)` gives a value that comes from the host. */
function host(...warnings: string[]): PlayOptions {
  return { builtins: { dynamic: (call: RuntimeCapabilityCall) => call.positional[0]! }, warnings };
}

function says(source: string): string[] {
  const result = playValid(source);
  assert.equal(result.failure, null, JSON.stringify(result.failure));
  return result.said;
}

function failure(source: string, options: PlayOptions = {}): [string, string] | null {
  const failed = playValid(source, options).failure;
  return failed === null ? null : [failed.code, failed.message];
}

function codes(source: string): [string, string][] {
  return compileSource(source).diagnostics.map((diagnostic) => [
    diagnostic.code,
    source.slice(diagnostic.span.start.offset, diagnostic.span.end.offset),
  ]);
}

test("a set of lists, objects, dicts, or sets keeps the first of members equal by ==, in insertion order", () => {
  assert.deepEqual(
    says(
      [
        "let groups = set[[1, 2], [2, 1], [1, 2]]",
        "say groups",
        // Objects and dicts are equal in any property or entry order, and sets in any member order.
        'let doors = set[{ name: "front", locked: true }, { locked: true, name: "front" }, { name: "back" }]',
        "say doors",
        "let tables = set[dict{ a: 1, b: 2 }, dict{ b: 2, a: 1 }]",
        "say tables",
        "let nested = set[set[1, 2], set[2, 1], set[3]]",
        "say nested",
        // Integers and numbers, and -0 and 0, are equal by ==, so they are one member.
        "let numbers = set[[1], [1.0], [-0], [0]]",
        "say numbers",
        "say groups.length",
        "exit",
      ].join("\n"),
    ),
    [
      "[[1, 2], [2, 1]]",
      '[{ name: "front", locked: true }, { name: "back" }]',
      '[dict{ "a": 1, "b": 2 }]',
      "[[1, 2], [3]]",
      "[[1], [0]]",
      "2",
    ],
  );
});

test("add, contains, remove, and the set operations compare composite members with ==", () => {
  assert.deepEqual(
    says(
      [
        'let doors = set[{ name: "front" }]',
        'doors.add({ name: "back" })',
        'doors.add({ name: "front" })',
        "say doors.length",
        'say doors.contains({ name: "back" })',
        'say doors.contains({ name: "side" })',
        'doors.remove({ name: "front" })',
        'doors.remove({ name: "nowhere" })',
        "say doors",
        "let a = set[[1], [2], [3]]",
        "let b = set[[3], [4]]",
        "say a.intersection(b)",
        "say a.union(b)",
        "say a.difference(b)",
        // A list keeps duplicates; its set operations give each element once, like a set's.
        "say [[1], [1], [2]].union([[2], [5]])",
        "say [[1], [1], [2]].toSet()",
        "say a.toList()",
        "say a == set[[3], [1], [2]]",
        "say a == set[[1], [2]]",
        "exit",
      ].join("\n"),
    ),
    [
      "2",
      "true",
      "false",
      '[{ name: "back" }]',
      "[[3]]",
      "[[1], [2], [3], [4]]",
      "[[1], [2]]",
      "[[1], [2], [5]]",
      "[[1], [2]]",
      "[[1], [2], [3]]",
      "true",
      "false",
    ],
  );
});

test("a member is copied on insert, and first, last, random, and iteration give copies", () => {
  assert.deepEqual(
    says(
      [
        "let item = [1]",
        // The compiler rejects a change through a read member of a set whose members it knows: it would be lost with
        // the copy (V30 §16).
        "let holder: set = set[item]",
        "holder.add([2])",
        "item.add(9)",
        "say holder",
        // Changing a read member changes only the copy, so the set keeps its members and their uniqueness.
        "holder.first.add(2)",
        "holder.random().add(2)",
        "holder.last.add(1)",
        "let member = holder.first",
        "member.add(5)",
        "for value in holder {",
        "    value.add(7)",
        "}",
        "say holder",
        "say holder.contains([1])",
        "let doors: set = set[{ open: false }]",
        "doors.first.open = true",
        "say doors",
        "exit",
      ].join("\n"),
    ),
    ["[[1], [2]]", "[[1], [2]]", "true", "[{ open: false }]"],
  );
});

// A read member is a computed copy. Changing it leaves the set's type alone (V30 §16).
for (const selector of ["first", "last", "random()"])
  test(`adding through a set's ${selector} copy does not decide the member type`, () => {
    assert.deepEqual(
      codes(`let s = set[[]]\ns.${selector}.add("x")\ns.add([1])\nexit`),
      [
        ["TSV041", '"x"'],
        ["TSV067", `s.${selector}`],
      ],
      selector,
    );
  });

test("a change through a set member property is lost with its copy", () => {
  assert.deepEqual(
    codes('let s = set[{ items: [] }]\ns.first.items.add("x")\ns.add({ items: [1] })\nexit'),
    [
      ["TSV041", '"x"'],
      ["TSV067", "s.first.items"],
    ],
  );
});

test("a change through a set member does not widen its integer list", () => {
  assert.deepEqual(
    codes("let s = set[[1]]\ns.first.add(2.5)\nlet xs: list[integer] = s.first\nexit"),
    [
      ["TSV041", "2.5"],
      ["TSV067", "s.first"],
    ],
  );
});

// A list element is a place, so changing it can decide or widen the list's element type.
test("an add through the first list element decides its type", () => {
  assert.deepEqual(says('let l = [[]]\nl.first.add("x")\nsay l\nexit'), ['[["x"]]']);
});

test("an add through the first list element widens its type", () => {
  assert.deepEqual(
    codes("let l = [[1]]\nl.first.add(2.5)\nlet xs: list[integer] = l.first\nexit"),
    [["TSV041", "l.first"]],
  );
});

test("collections nest in every direction", () => {
  assert.deepEqual(
    says(
      [
        "let listsInLists = [[1, 2], [3]]",
        "let setsInLists = [set[1], set[1, 2]]",
        "let listsInSets = set[[1], [1]]",
        "let setsInSets = set[set[1], set[1]]",
        "let dictsInSets = set[dict{ a: [1] }, dict{ a: [1] }]",
        "let objectsInSets = set[{ tags: set[1] }]",
        "let setsInDicts = dict{ first: set[[1]], second: set[] }",
        "let listsInDicts = dict{ a: [1, 2] }",
        "let dictsInLists = [dict{ a: set[1] }]",
        "let setsInObjects = { members: set[{ n: 1 }] }",
        "say listsInLists",
        "say setsInLists",
        "say listsInSets",
        "say setsInSets",
        "say dictsInSets",
        "say objectsInSets",
        "say setsInDicts",
        "say listsInDicts",
        "say dictsInLists",
        "say setsInObjects",
        'setsInDicts["second"].add([2])',
        'say setsInDicts["second"]',
        "exit",
      ].join("\n"),
    ),
    [
      "[[1, 2], [3]]",
      "[[1], [1, 2]]",
      "[[1]]",
      "[[1]]",
      '[dict{ "a": [1] }]',
      "[{ tags: [1] }]",
      'dict{ "first": [[1]], "second": [] }',
      'dict{ "a": [1, 2] }',
      '[dict{ "a": [1] }]',
      "{ members: [{ n: 1 }] }",
      "[[2]]",
    ],
  );
});

test("element types of sets follow the list rules", () => {
  assert.deepEqual(
    codes("let groups: set[list[integer]] = set[[1], [2]]\ngroups.add([3])\nexit"),
    [],
  );
  // #6398: one warning for each level of the host value.
  assert.deepEqual(
    failure(
      `let groups: set[list[integer]] = dynamic(set[["x"]])\nexit`,
      host("TSV041", "TSV041", "TSV041"),
    ),
    [
      "TSR058",
      `'groups' holds a set (set[list[integer]]), so it cannot take a set with text (string) "x" at [0][0].`,
    ],
  );
});

test("an add of a list of text to a set of integer lists is a compile error", () => {
  const source = 'let groups = set[[1]]\ngroups.add(["x"])\nexit';
  assert.deepEqual(
    compileSource(source).diagnostics.map((diagnostic) => [
      diagnostic.severity,
      diagnostic.code,
      source.slice(diagnostic.span.start.offset, diagnostic.span.end.offset),
    ]),
    [["error", "TSV041", '"x"']],
  );
});

test("a member of a set of number lists cannot initialize an integer list", () => {
  // V30 §12 and ADR 0021 rule 1.2: a `number` where a whole number is required is a compile error.
  const source = "let groups = set[[1], [2.5]]\nlet first: list[integer] = groups.first\nexit";
  assert.deepEqual(
    compileSource(source).diagnostics.map((diagnostic) => [
      diagnostic.severity,
      diagnostic.code,
      source.slice(diagnostic.span.start.offset, diagnostic.span.end.offset),
    ]),
    [["error", "TSV041", "groups.first"]],
  );
});

test("sets compare speakers and timer handles by identity", () => {
  assert.deepEqual(
    says(
      [
        "speaker vera {}",
        "speaker mira {}",
        "let voices = set[vera, mira, vera]",
        "say voices",
        "let beat = timer async 10 s",
        "let clocks = set[beat, beat]",
        "say clocks.length",
        "exit",
      ].join("\n"),
    ),
    ["[<speaker vera>, <speaker mira>]", "1"],
  );
});

test("a set of speakers cannot be saved", () => {
  assert.deepEqual(
    failure(`${DYNAMIC}speaker vera {}\nsave dynamic(set[vera]) as "voices"\nexit`)?.[0],
    "TSV043",
  );
});

test("askChoice gives one button per member of a set of choice objects, like a list without duplicates", () => {
  const source = [
    'let options = set[{ value: 1, text: "Kneel" }, { value: 1, text: "Kneel" }, { value: 2, text: "Beg" }]',
    "let answer = askChoice options",
    "say [answer]",
    "exit",
  ].join("\n");
  const { session } = playValid(source);
  const action = session.view().foregroundAction;
  assert.ok(action?.kind === "interaction" && action.ui.kind === "choice");
  assert.deepEqual(
    action.ui.options.map((option) => [option.text, option.value]),
    [
      ["Kneel", 1],
      ["Beg", 2],
    ],
  );
  session.completeAction({
    actionId: action.actionId,
    actionKind: "interaction",
    interactionKind: "choice",
    payload: { kind: "selectedOption", optionIndex: 1 },
  });
  assert.deepEqual(
    session.run().events.flatMap((event) => (event.kind === "say" ? [event.text] : [])),
    ["[2]"],
  );
});

test("storage keeps sets of composite members, and a save restores them", async () => {
  assert.deepEqual(
    says(
      [
        'save set[{ name: "front", tags: set[[1]] }, { name: "back", tags: set[] }] as "doors"',
        'let doors: set = load "doors", default: set[]',
        "say doors",
        'say doors.contains({ tags: set[], name: "back" })',
        "exit",
      ].join("\n"),
    ),
    ['[{ name: "front", tags: [[1]] }, { name: "back", tags: [] }]', "true"],
  );
  const played = await playContinued(
    [
      'let doors = set[{ name: "front", locked: true }]',
      'doors.add({ name: "back", locked: false })',
      "wait 1 s",
      'doors.add({ locked: true, name: "front" })',
      'say doors.contains({ name: "back", locked: false })',
      'doors.remove({ name: "front", locked: true })',
      "let groups = set[set[[1]], set[[2]]]",
      "for group in groups {",
      "    say group",
      "}",
      'say doors.union(set[{ name: "side" }])',
      "exit",
    ].join("\n"),
  );
  assert.deepEqual(played.said, [
    "true",
    "[[1]]",
    "[[2]]",
    '[{ name: "back", locked: false }, { name: "side" }]',
  ]);
});
