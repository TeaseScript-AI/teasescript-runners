import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileSource } from "../../../src/compiler.js";
import type {
  SerializableRuntimeList,
  SerializableRuntimeObject,
  SerializableRuntimeSet,
  SerializableRuntimeValue,
} from "../../../src/values/value-shapes.js";
import {
  DEFAULT_MAX_CALL_DEPTH,
  MAX_SUPPORTED_CALL_DEPTH,
} from "../../../src/runtime/snapshot/state.js";
import {
  freshPlay,
  playContinued,
  playValid,
  type PlayOptions,
} from "../../helpers/runtime/emitted-play.js";
import { compileValidPlan } from "../../helpers/compile-valid-plan.js";
import { emittedSession } from "../../helpers/type-core/emitted-build.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

/** A host's built-in function. */
type RuntimeBuiltinFunction = NonNullable<PlayOptions["builtins"]>[string];

test("executes positional and named function calls with returned values", () => {
  const result = runSource(
    [
      "function add(left, right) { return left + right }",
      "function subtract(left, right) { return left - right }",
      "say add(2, 3)",
      "say subtract(right: 2, left: 7)",
      "exit",
    ].join("\n"),
  );

  assert.deepEqual(result.said, ["5", "5"]);
  assert.equal(result.status, "halted");
});

test("binds defaults per invocation after all supplied parameters", () => {
  const result = runSource(
    [
      "let counter = 0",
      "function next { counter = counter + 1\nreturn counter }",
      "function describe(name, title = name, count = next()) {",
      '  return "${title}:${name}:${count}"',
      "}",
      'say describe("pet")',
      'say describe(name: "Alex", title: "puppy")',
      "exit",
    ].join("\n"),
  );

  assert.deepEqual(result.said, ["pet:pet:1", "puppy:Alex:2"]);
});

test("bare and implicit returns produce null", () => {
  const result = runSource(
    [
      "function bare { return }",
      'function implicit { say "inside" }',
      "say bare()",
      "say implicit()",
      "exit",
    ].join("\n"),
  );

  assert.deepEqual(result.said, ["null", "inside", "null"]);
});

test("parameters are deep copies of caller lists, objects, sets, and dicts", () => {
  const result = runSource(
    [
      "let listValue = [[1]]",
      "let objectValue = { nested: [1] }",
      "let setValue = set[1, 2]",
      "let dictValue = dict{ nested: [1] }",
      "function mutate(listInput, objectInput, setInput, dictInput, sameList) {",
      "  listInput[0][0] = 9",
      "  objectInput.nested[0] = 8",
      "  setInput.add(3)",
      '  dictInput["nested"][0] = 7',
      '  dictInput["added"] = [6]',
      // The same caller list passed twice gives two copies.
      '  return "${listInput[0][0]}:${objectInput.nested[0]}:${setInput.contains(3)}:${dictInput["nested"][0]}:${sameList[0][0]}"',
      "}",
      "say mutate(listValue, objectValue, setValue, dictValue, listValue)",
      "exit",
    ].join("\n"),
  );

  // The callee changed its copies, so the unchanged caller values below are not merely a failed call.
  assert.equal(result.status, "halted");
  assert.deepEqual(result.said, ["9:8:true:7:1"]);
  assert.deepEqual(rootValue(result, "listValue"), {
    kind: "list",
    items: [{ kind: "list", items: [1] }],
  });
  assert.deepEqual(rootValue(result, "dictValue"), {
    kind: "dict",
    entries: [{ key: "nested", value: { kind: "list", items: [1] } }],
  });
  assert.deepEqual(rootValue(result, "objectValue"), {
    kind: "object",
    properties: [{ name: "nested", value: { kind: "list", items: [1] } }],
  });
  // EVIDENCE: source fixture declares setValue as a set before reading its captured items.
  assert.deepEqual((rootValue(result, "setValue") as SerializableRuntimeSet).items, [1, 2]);
});

test("parameters copy mixed nested and empty containers but keep the speakers and handles they hold", () => {
  const result = runSource(
    [
      'speaker vera { displayName: "Vera"\ntitle: "Mistress" }',
      "let running = timer async 10 s",
      "let noItems: integer[] = []",
      "let noEntries: integer dict = dict{}",
      "let noMembers: integer set = set[]",
      'let caller = { rows: dict{ first: [{ tags: set["a"], empty: noItems }] }, emptyList: noItems, emptyDict: noEntries, emptySet: noMembers, crew: [vera], clocks: dict{ main: running } }',
      "function mutate(input) {",
      '  input.rows["first"][0].tags.add("b")',
      '  input.rows["first"][0].empty.add(1)',
      "  input.emptyList.add(2)",
      '  input.emptyDict["added"] = 3',
      "  input.emptySet.add(4)",
      '  input.crew[0].title = "Director"',
      '  input.clocks["main"].pause()',
      '  return "${input.rows["first"][0].tags.length}:${input.rows["first"][0].empty.length}:${input.emptyList.length}:${input.emptyDict.length}:${input.emptySet.length}"',
      "}",
      "say mutate(caller)",
      'say "${caller.rows["first"][0].tags.length}:${caller.rows["first"][0].empty.length}:${caller.emptyList.length}:${caller.emptyDict.length}:${caller.emptySet.length}"',
      "say vera.title",
      "say running.state",
      "exit",
    ].join("\n"),
  );

  // The callee's containers changed and the caller's did not; the speaker and the timer the copies name are the caller's.
  assert.deepEqual(result.said, ["2:1:1:1:1", "1:0:0:0:0", "Director", "paused"]);
});

test("returned lists, objects, and sets are independent deep copies", () => {
  const result = runSource(
    [
      "let sourceList = [[1]]",
      "let sourceObject = { nested: [1] }",
      "let sourceSet = set[1, 2]",
      "function listCopy { return sourceList }",
      "function objectCopy { return sourceObject }",
      "function setCopy { return sourceSet }",
      "let copiedList = listCopy()",
      "let copiedObject = objectCopy()",
      "let copiedSet = setCopy()",
      "copiedList[0][0] = 9",
      "copiedObject.nested[0] = 9",
      "copiedSet.add(3)",
      "exit",
    ].join("\n"),
  );

  const sourceList = rootValue(result, "sourceList");
  assert.ok(sourceList !== null && typeof sourceList === "object" && sourceList.kind === "list");
  const nestedList = sourceList.items[0];
  assert.ok(nestedList !== null && typeof nestedList === "object" && nestedList.kind === "list");
  assert.deepEqual(nestedList.items, [1]);
  const sourceObject = rootValue(result, "sourceObject");
  assert.ok(
    sourceObject !== null && typeof sourceObject === "object" && sourceObject.kind === "object",
  );
  assert.deepEqual(objectProperty(sourceObject, "nested"), { kind: "list", items: [1] });
  // EVIDENCE: source fixture declares sourceSet as a set before reading its captured items.
  assert.deepEqual((rootValue(result, "sourceSet") as SerializableRuntimeSet).items, [1, 2]);
  // EVIDENCE: source fixture declares copiedSet as a set before reading its captured items.
  assert.deepEqual((rootValue(result, "copiedSet") as SerializableRuntimeSet).items, [1, 2, 3]);
});

test("speaker parameters preserve speaker identity", () => {
  const result = runSource(
    [
      'speaker vera { displayName: "Vera"\ntitle: "Mistress" }',
      'function rename(character) { character.title = "Director"\nreturn character }',
      "let returned = rename(vera)",
      "say returned.title",
      "say vera.title",
      "exit",
    ].join("\n"),
  );

  assert.deepEqual(result.said, ["Director", "Director"]);
});

test("early return unwinds if and every loop kind", () => {
  const result = runSource(
    [
      "function fromIf { if true { return 1 }\nreturn 9 }",
      "function fromRepeat { repeat 3 { return 2 }\nreturn 9 }",
      "function fromFor { for item in [3, 4] { return item }\nreturn 9 }",
      "function fromWhile { while true { return 4 }\nreturn 9 }",
      "say fromIf()",
      "say fromRepeat()",
      "say fromFor()",
      "say fromWhile()",
      "exit",
    ].join("\n"),
    undefined,
    // Each `return 9` never runs.
    ["TSV065", "TSV065", "TSV065", "TSV065"],
  );

  assert.deepEqual(result.said, ["1", "2", "3", "4"]);
  assert.equal(result.status, "halted");
});

test("supports nested calls in arithmetic and templates", () => {
  const result = runSource(
    [
      "function one { return 1 }",
      "function add(left, right) { return left + right }",
      "say one() + add(one(), one())",
      'say "nested:${add(one(), one())}"',
      "exit",
    ].join("\n"),
  );

  assert.deepEqual(result.said, ["3", "nested:2"]);
});

test("evaluates user calls used as if and while conditions, template parts, and return values", () => {
  const result = runSource(
    [
      'let calls = ""',
      'function check(name, value) { calls = "${calls}${name},"\nreturn value }',
      "function relay(name, value) { return check(name, value) }",
      "let count = 0",
      'if check("if", count == 0) { say "then" } else { say "else" }',
      'while check("while", count < 2) { count = count + 1 }',
      'say "template:${relay("return", count)}"',
      "say calls",
      "exit",
    ].join("\n"),
    undefined,
    // The two conditions' warnings are #2768's: V30 §11 types `check`'s parameter per call.
    ["TSV043", "TSV043", "TSV078"],
  );

  // The while condition is evaluated again before every iteration and once more to stop.
  assert.deepEqual(result.said, ["then", "template:2", "if,while,while,while,return,"]);
});

test("preserves left-to-right call and named-argument side effects", () => {
  const result = runSource(
    [
      "let order = []",
      "function mark(value) { order.add(value)\nreturn value }",
      'function combine(left, right) { return "${left}${right}" }',
      'say combine(mark("a"), mark("b"))',
      'say combine(right: mark("d"), left: mark("c"))',
      'say "${order[0]}${order[1]}${order[2]}${order[3]}"',
      "exit",
    ].join("\n"),
    undefined,
    ["TSV078", "TSV078", "TSV078", "TSV078", "TSV078"],
  );

  assert.deepEqual(result.said, ["ab", "cd", "abdc"]);
});

test("retains earlier argument RNG progress when a later argument faults", () => {
  const seed = 0x1234_5678;
  const failed = playValid(
    [
      "function take(first, second) { return first }",
      // A bound the compiler cannot know, so the empty range fails when the call runs.
      "function dynamic(value) {\n    return value\n}",
      "let one = dynamic(1)",
      "take(random(), randomInteger(1..one))",
      "exit",
    ].join("\n"),
    { seed },
  );
  const advancedOnce = playValid("random()\nexit", { seed });

  assert.equal(failed.status, "failed");
  // A core built-in's own failure keeps its code and message.
  assert.equal(failed.failure?.code, "TSR041");
  assert.equal(
    failed.failure?.message,
    "randomInteger(range) needs a range that holds at least one whole number, but 1..1 holds none. Check that the range is not empty first.",
  );
  assert.deepEqual(
    failed.session.inspectState().state.rng,
    advancedOnce.session.inspectState().state.rng,
  );
  assert.deepEqual(
    failed.events.map((event) => event.kind),
    ["runtimeFailure"],
  );
});

test("evaluates a property-call receiver before its arguments", () => {
  const result = runSource(
    [
      "let order = []",
      "let values = []",
      'function receiver { order.add("receiver")\nreturn values }',
      'function argument { order.add("argument")\nreturn 7 }',
      "receiver().contains(argument())",
      'say "${order[0]}:${order[1]}"',
      "exit",
    ].join("\n"),
  );

  assert.deepEqual(result.said, ["receiver:argument"]);
});

test("evaluates assignment indexes before right-hand values", () => {
  const result = runSource(
    [
      "let order = []",
      "let items = [0]",
      'function indexFunction { order.add("index")\nreturn 0 }',
      'function valueFunction { order.add("value")\nreturn 7 }',
      "items[indexFunction()] = valueFunction()",
      'say "${order[0]}:${order[1]}:${items[0]}"',
      "exit",
    ].join("\n"),
  );

  assert.deepEqual(result.said, ["index:value:7"]);
});

test("evaluates observable built-ins in assignment target-before-value order", () => {
  const order: string[] = [];
  const indexBuiltin: RuntimeBuiltinFunction = () => {
    order.push("index");
    return 0;
  };
  const valueBuiltin: RuntimeBuiltinFunction = () => {
    order.push("value");
    return 9;
  };
  const result = playValid(
    "let items = [0]\nitems[indexBuiltin()] = valueBuiltin()\nsay items[0]\nexit",
    { builtins: { indexBuiltin, valueBuiltin }, warnings: ["TSV043", "TSV041"] },
  );

  assert.deepEqual(order, ["index", "value"]);
  assert.deepEqual(result.said, ["9"]);
});

test("preserves ordinary built-in order before later user calls in composite expressions", () => {
  const source = [
    'function userText { return mark("userText") }',
    'function userNumber { mark("userNumber")\nreturn 2 }',
    'function indexUser { mark("indexUser")\nreturn 0 }',
    'let listValue = [mark("list"), userText()]',
    'let setValue = set[mark("set"), userText()]',
    'let objectValue = { first: mark("object"), second: userText() }',
    'let templateValue = "${mark("template")}:${userText()}"',
    'let binaryValue = markNumber(1, "binary") + userNumber()',
    'let rangeValue = markNumber(1, "range")..userNumber()',
    "let indexedValue = sourceList()[indexUser()]",
    "receiverList().add(userNumber())",
    "exit",
  ].join("\n");
  const compiledResult = compileSource(source, {
    builtins: ["mark", "markNumber", "sourceList", "receiverList"],
  });
  assert.deepEqual(compiledResult.diagnostics, []);
  const order: string[] = [];
  const mark: RuntimeBuiltinFunction = (call) => {
    const label = call.positional[0];
    if (typeof label !== "string") throw new TypeError("Expected string label.");
    order.push(label);
    return label;
  };
  const markNumber: RuntimeBuiltinFunction = (call) => {
    const value = call.positional[0];
    const label = call.positional[1];
    if (typeof value !== "number") throw new TypeError("Expected numeric value.");
    if (typeof label !== "string") throw new TypeError("Expected string label.");
    order.push(label);
    return value;
  };
  const result = playValid(source, {
    builtins: {
      mark,
      markNumber,
      sourceList: () => {
        order.push("sourceList");
        return { kind: "list", items: [7] };
      },
      receiverList: () => {
        order.push("receiverList");
        return { kind: "list", items: [] };
      },
    },
  });

  assert.equal(result.status, "halted");
  assert.deepEqual(order, [
    "list",
    "userText",
    "set",
    "userText",
    "object",
    "userText",
    "template",
    "userText",
    "binary",
    "userNumber",
    "range",
    "userNumber",
    "sourceList",
    "indexUser",
    "receiverList",
    "userNumber",
  ]);
});

test("snapshots earlier composite values before a later user call mutates their source", () => {
  const result = runSource(
    [
      "let items = [1]",
      "function mutate { items.add(2)\nreturn [0] }",
      "let combined = [items, mutate()]",
      "say combined[0].length",
      "say items.length",
      "exit",
    ].join("\n"),
  );

  assert.deepEqual(result.said, ["1", "2"]);
});

test("keeps a prepared collection receiver attached through argument side effects", () => {
  const result = runSource(
    [
      "let items = []",
      "function argument { items.add(1)\nreturn 2 }",
      "items.add(argument())",
      'say "${items[0]}:${items[1]}"',
      "exit",
    ].join("\n"),
  );

  assert.deepEqual(result.said, ["1:2"]);
});

test("fails an invalid prepared receiver before evaluating a user-call argument", () => {
  const source = [
    "let order = []",
    // `dynamic` hides the receiver's type from the compiler, which rejects a known integer receiver before runtime.
    "function dynamic(value) { return value }",
    "let scalar = dynamic(1)",
    'function argument { order.add("argument")\nreturn 2 }',
    "scalar.add(argument())",
    "exit",
  ].join("\n");
  const result = runSource(source);
  const method = source.indexOf("scalar.add");

  assert.equal(result.status, "failed");
  assert.equal(result.failure?.code, "TSR016");
  assert.deepEqual(
    [result.failure.span.start.offset, result.failure.span.end.offset],
    [method, method + "scalar.add".length],
  );
  // EVIDENCE: source fixture initializes order as a list before the failing function call.
  assert.deepEqual((rootValue(result, "order") as SerializableRuntimeList).items, []);
});

test("fails an earlier ordinary expression before a later user-call side effect", () => {
  const source = [
    "let order = []",
    "function dynamic(value) {\n    return value\n}",
    "let one = dynamic(1)",
    'function later { order.add("later")\nreturn 1 }',
    "let values = [randomInteger(1..one), later()]",
    "exit",
  ].join("\n");
  const result = runSource(source);
  const call = source.indexOf("randomInteger(1..one)");

  assert.equal(result.status, "failed");
  assert.equal(result.failure?.code, "TSR041");
  assert.deepEqual(
    [result.failure.span.start.offset, result.failure.span.end.offset],
    [call, call + "randomInteger(1..one)".length],
  );
  // EVIDENCE: source fixture initializes order as a list before the failing built-in call.
  assert.deepEqual((rootValue(result, "order") as SerializableRuntimeList).items, []);
});

test("a prepared assignment is applied where its path leads after the right side ran: a rebound variable, a replaced container, a shifted list", () => {
  const result = runSource(
    [
      "let first = { value: 0 }",
      "let second = { value: 0 }",
      "let target = first",
      "let root = { child: { value: 0 } }",
      "let items = [{ value: 0 }, { value: 1 }]",
      "function replaceTarget { target = second\nreturn 5 }",
      "function replaceChild { root.child = { value: 2 }\nreturn 7 }",
      "function shiftItems { items.removeFirst()\nreturn 9 }",
      "let positions = [{ value: 0 }, { value: 1 }]",
      "function removePosition { positions.removeAt(0)\nreturn 9 }",
      "target.value = replaceTarget()",
      "root.child.value = replaceChild()",
      "items[0].value = shiftItems()",
      "positions[0].value = removePosition()",
      "say first.value",
      "say target.value",
      "say root.child.value",
      "say items[0].value",
      "say positions[0].value",
      "exit",
    ].join("\n"),
  );

  assert.deepEqual(result.said, ["0", "5", "7", "9", "9"]);
});

test("a position a right side removed is the index error when the path is used, a position it kept takes the value", () => {
  const removals: readonly (readonly [string, string, string])[] = [
    ["[{ value: 0 }, { value: 1 }]", "removeFirst()", "items[1].value = change()"],
    [
      "[{ value: 0 }, { value: 1 }, { value: 2 }]",
      "remove({ value: 1 })",
      "items[2].value = change()",
    ],
    ["[{ value: 0 }, { value: 1 }, { value: 2 }]", "removeAt(1)", "items[2].value = change()"],
  ];
  for (const [items, removal, store] of removals) {
    const result = runSource(
      [
        `let items = ${items}`,
        `function change { items.${removal}\nreturn 9 }`,
        store,
        "exit",
      ].join("\n"),
    );
    assert.equal(result.failure?.code, "TSR025", store);
  }
  const kept = runSource(
    [
      "let items = [{ value: 0 }, { value: 1 }]",
      "function change { items.removeLast()\nreturn 7 }",
      "items[0].value = change()",
      "say items[0].value",
      "exit",
    ].join("\n"),
  );
  assert.deepEqual(kept.said, ["7"]);
});

test("a speaker's list shifted through another name of the speaker is used at the path's position", () => {
  const result = runSource(
    [
      "speaker vera { items: [{ value: 0 }, { value: 1 }, { value: 2 }] }",
      "let alias = vera",
      "function shiftItems { alias.items.removeFirst()\nreturn 9 }",
      "vera.items[1].value = shiftItems()",
      'say "${vera.items[0].value} ${vera.items[1].value}"',
      "exit",
    ].join("\n"),
    undefined,
    [
      ...Array.from({ length: 7 }, () => "TSV043"),
      "TSV042",
      ...Array.from({ length: 3 }, () => "TSV043"),
      "TSV042",
      "TSV043",
    ],
  );

  assert.deepEqual(result.said, ["1 9"]);
});

test("a speaker's property replaced or shifted through another name is used where the path leads", () => {
  const result = runSource(
    [
      "speaker vera {",
      '  title: "Initial"',
      "  config: { value: 0 }",
      "  items: [{ value: 0 }, { value: 1 }]",
      "}",
      "let alias = vera",
      'function replaceTitle { alias.title = "Other"\nreturn "Final" }',
      "function replaceConfig { alias.config = { value: 2 }\nreturn 7 }",
      "function shiftItems { alias.items.removeFirst()\nreturn 9 }",
      "vera.title = replaceTitle()",
      "vera.config.value = replaceConfig()",
      "vera.items[0].value = shiftItems()",
      "say vera.title",
      "say vera.config.value",
      "say vera.items[0].value",
      "exit",
    ].join("\n"),
  );

  assert.deepEqual(result.said, ["Final", "7", "9"]);
});

test("keeps a prepared speaker receiver when a call gives its variable another speaker", () => {
  const result = runSource(
    [
      'speaker vera { title: "Mistress" }',
      'speaker anna { title: "Miss" }',
      "let current = vera",
      'function swap { current = anna\nreturn "Lady" }',
      "current.title = swap()",
      "say vera.title",
      "say anna.title",
      "exit",
    ].join("\n"),
  );

  assert.deepEqual(result.said, ["Lady", "Miss"]);
});

test("a prepared receiver in a speaker's state keeps that speaker when a call replaces or removes its holder", () => {
  const speakers = [
    "speaker vera {\n    items: [1]\n    config: { value: 1 }\n}",
    "speaker anna {\n    items: [2]\n    config: { value: 2 }\n}",
    "speaker cara {\n    boss: vera\n}",
    "speaker dora {\n    roles: dict{ boss: vera }\n}",
  ].join("\n");
  const toAnna = "let current = vera\nfunction change { current = anna\nreturn 5 }";
  // A dict's `values` is a new list at each read, which clearing the dict does not change.
  const throughValues =
    "let box = { who: dora }\nfunction change { box = { who: anna }\ndora.roles.clear()\nreturn 5 }";
  const added = "[1,5] 1 [2] 2";
  const cases: readonly (readonly [string, string, string])[] = [
    [toAnna, "current.items.add(change())", added],
    [toAnna, "current.items[0] = change()", "[5] 1 [2] 2"],
    [toAnna, "current.config.value = change()", "[1] 5 [2] 2"],
    [
      "let current = vera\nfunction change { current = vera\nreturn 5 }",
      "current.items.add(change())",
      added,
    ],
    [
      "let people = [vera]\nfunction change { people[0] = anna\nreturn 5 }",
      "people[0].items.add(change())",
      added,
    ],
    [
      "let people = [vera]\nfunction change { people.removeFirst()\nreturn 5 }",
      "people[0].items.add(change())",
      added,
    ],
    [
      'let roles = dict{ boss: vera }\nfunction change { roles.remove("boss")\nreturn 5 }',
      'roles["boss"].items.add(change())',
      added,
    ],
    [
      "let box = { who: vera }\nfunction change { box = { who: anna }\nreturn 5 }",
      "box.who.items.add(change())",
      added,
    ],
    [
      "let current = cara\nfunction change { cara.boss = anna\nreturn 5 }",
      "current.boss.items.add(change())",
      added,
    ],
    [throughValues, "box.who.roles.values[0].items.add(change())", added],
    [throughValues, "box.who.roles.values[0].items = [change()]", "[5] 1 [2] 2"],
  ];
  for (const [setup, store, expected] of cases) {
    const result = runSource(
      [
        speakers,
        setup,
        store,
        'say "${toJson(vera.items)} ${vera.config.value} ${toJson(anna.items)} ${anna.config.value}"',
        "exit",
      ].join("\n"),
    );
    assert.deepEqual(result.said, [expected], `${setup}\n${store}`);
  }

  // A read through the old holder still gives the value from before the call, which the call then changes.
  const read = runSource(
    [
      speakers,
      "let current = vera",
      "function change { current = anna\nvera.items[0] = 9\nreturn 0 }",
      'say "${current.items[0] + change()} ${vera.items[0]}"',
      "exit",
    ].join("\n"),
  );
  assert.deepEqual(read.said, ["1 9"]);
});

/**
 * Prepared paths that the right side or an argument moves, played straight or restored at each stop where they wait,
 * with the rule's value (V30 §5, "A path is resolved once and used where it leads"): `+=` with a call, which adds to
 * the value read before the right side ran; a top-level `let` a call rebinds; a path from a speaker's own name; a key
 * that changes the path inline; a `+=` whose current value is a list.
 */
const MOVED_PATHS: readonly (readonly [string, readonly string[] | string])[] = [
  ...(
    [
      ["a.b = [100, 200, 300]", ["[100, 25, 300]"]],
      ["a = { b: [100, 200, 300] }", ["[100, 25, 300]"]],
      ["a.b[1] = 200", ["[10, 25, 30]"]],
      ["a.b.removeAt(0)", ["[20, 25]"]],
      ["a.b.removeAt(1)", ["[10, 25]"]],
      ["a.b = [100]", "TSR025"],
      ['say "g", instant', ["g", "[10, 25, 30]"]],
    ] as const
  ).map(
    ([change, said]) =>
      [
        `global a = { b: [10, 20, 30] }\nfunction g {\n  wait 1 s\n  ${change}\n  wait 1 s\n  return 5\n}\na.b[1] += g()\nsay a.b, instant`,
        said,
      ] as const,
  ),
  [
    "speaker lead { b: [10, 20, 30] }\nspeaker other { b: [100, 200, 300] }\nglobal a = lead\nfunction g {\n  wait 1 s\n  a = other\n  return 5\n}\na.b[1] += g()\nsay lead.b, instant\nsay other.b, instant",
    ["[10, 25, 30]", "[100, 200, 300]"],
  ],
  [
    "speaker lead { b: [10, 20, 30] }\nglobal a = lead\nglobal second = lead\nfunction g {\n  wait 1 s\n  second.b = [100, 200, 300]\n  return 5\n}\na.b[1] += g()\nsay lead.b, instant",
    ["[100, 25, 300]"],
  ],
  [
    "speaker child { b: [10, 20, 30] }\nspeaker other { b: [100, 200, 300] }\nspeaker lead { cast: [] }\nlead.cast = [child]\nglobal alias = lead\nfunction g {\n  wait 1 s\n  lead.cast = [other]\n  return 5\n}\nalias.cast[0].b[1] += g()\nsay child.b, instant\nsay other.b, instant",
    ["[10, 25, 30]", "[100, 200, 300]"],
  ],
  [
    "global m = 20\nfunction g {\n  wait 1 s\n  m = 200\n  return 5\n}\nm += g()\nsay m, instant",
    ["25"],
  ],
  [
    "let m = [10, 20, 30]\nfunction g {\n  wait 1 s\n  m = [100, 200, 300]\n  return 5\n}\nm.add(g())\nsay m, instant",
    ["[100, 200, 300, 5]"],
  ],
  // #3516 through the speaker's own name, and a speaker reached before a key's call replaces the list it was reached
  // through.
  [
    "speaker child { items: [[1]] }\nspeaker other { items: [[10]] }\nspeaker lead { cast: [] }\nlead.cast = [child]\nglobal alias = lead\nfunction grow {\n  wait 1 s\n  alias.cast = [other]\n  return 5\n}\nlead.cast[0].items[0].add(grow())\nsay child.items, instant\nsay other.items, instant",
    ["[[1, 5]]", "[[10]]"],
  ],
  [
    "speaker lead { b: [10, 20, 30] }\nspeaker other { b: [100, 200, 300] }\nspeaker host { cast: [] }\nhost.cast = [lead]\nfunction key {\n  host.cast = [other]\n  return 1\n}\nfunction g {\n  wait 1 s\n  lead.b = [100, 200, 300]\n  return 5\n}\nhost.cast[0].b[key()] = g()\nsay lead.b, instant\nsay other.b, instant",
    ["[100, 5, 300]", "[100, 200, 300]"],
  ],
  // A key that changes the path inline is checked where the path leads once it has run.
  [
    'global a = { b: [[], [{ n: 20 }], [{ n: 39 }]] }\nfunction g {\n  say "g", instant\n  return 5\n}\na.b[0][a.b.removeFirst().length].n = g()\nsay a.b, instant',
    ["g", "[[{ n: 5 }], [{ n: 39 }]]"],
  ],
  [
    'global a = { b: [[{ n: 7 }], [], [{ n: 39 }]] }\nfunction g {\n  say "g", instant\n  return 5\n}\na.b[0][a.b.removeFirst().length - 1].n = g()',
    "TSR025",
  ],
  // An inline key runs once, when the path is resolved.
  [
    "global a = { b: [{ c: 10 }, { c: 20 }] }\nglobal ks = [1, 0]\nfunction g {\n  wait 1 s\n  return 5\n}\na.b[ks.removeFirst()].c = g()\nsay a.b, instant\nsay ks, instant",
    ["[{ c: 10 }, { c: 5 }]", "[0]"],
  ],
  // A `+=` reads its current value after its key's call, and stores where the path leads after the right side.
  [
    "global a = { b: [[7], [20], [39]] }\nfunction key {\n  a.b.removeFirst()\n  return 0\n}\nfunction g {\n  wait 1 s\n  a.b.removeFirst()\n  return 5\n}\na.b[0][key()] += g()\nsay a.b, instant",
    ["[[25]]"],
  ],
  // `last` is the position it was resolved to: gone after a removal before it, the appended element after an append.
  [
    "global a = { b: [{ c: 10 }, { c: 20 }, { c: 30 }] }\nfunction g {\n  wait 1 s\n  a.b.removeFirst()\n  return 5\n}\na.b.last.c += g()",
    "TSR025",
  ],
  [
    "global a = { b: [{ c: 10 }, { c: 20 }, { c: 30 }] }\nfunction g {\n  a.b.removeFirst()\n  a.b.add({ c: 99 })\n  wait 1 s\n  return 5\n}\na.b.last.c += g()\nsay a.b, instant",
    ["[{ c: 20 }, { c: 30 }, { c: 35 }]"],
  ],
  // A list's current value keeps what it read while its place moves: an append, then a removal before it.
  [
    "global a = { b: [[7], [20], [39]] }\nfunction g {\n  wait 1 s\n  a.b[1].add(99)\n  a.b.removeFirst()\n  wait 1 s\n  return [5]\n}\na.b[1] += g()\nsay a.b, instant",
    ["[[20, 99], [20, 5]]"],
  ],
];

test("a prepared path is applied where it leads after the right side and the arguments ran", async () => {
  for (const [source, expected] of MOVED_PATHS) {
    // A source that waits is played restored and forked at each stop; one that does not, straight.
    const ending = typeof expected === "string" ? "failed" : "halted";
    const played = /\bwait\b/u.test(source)
      ? await playContinued(`${source}\nexit`, { ending })
      : playValid(`${source}\nexit`);
    assert.equal(played.session.view().status, ending, source);
    if (typeof expected === "string") assert.equal(played.failure?.code, expected, source);
    else assert.deepEqual(played.said, expected, source);
  }
});

test("functions read and assign package-global variables without leaking locals", () => {
  const result = runSource(
    [
      "let total = 1",
      "function increase(value) {",
      "  let local = value",
      "  total = total + local",
      "  return total",
      "}",
      "say increase(2)",
      "say total",
      "exit",
    ].join("\n"),
  );

  assert.deepEqual(result.said, ["3", "3"]);
  assert.equal(
    result.session.inspectState().chain[0]?.bindings.some((binding) => binding.name === "local"),
    false,
  );
});

test("supports direct and mutual recursion", () => {
  const direct = runSource(
    [
      "function factorial(value) {",
      "  if value <= 1 { return 1 }",
      "  return value * factorial(value - 1)",
      "}",
      "say factorial(6)",
      "exit",
    ].join("\n"),
  );
  assert.deepEqual(direct.said, ["720"]);

  const mutual = runSource(
    [
      "function even(value) { if value == 0 { return true }\nreturn odd(value - 1) }",
      "function odd(value) { if value == 0 { return false }\nreturn even(value - 1) }",
      "say even(8)",
      "say odd(8)",
      "exit",
    ].join("\n"),
  );
  assert.deepEqual(mutual.said, ["true", "false"]);
});

test("fails structurally at configured call depth", () => {
  const result = playValid("function recurse { return recurse() }\nrecurse()\nexit", {
    maxCallDepth: 8,
  });

  assert.equal(result.status, "failed");
  assert.equal(result.failure?.code, "TSR047");
  assert.equal(
    result.failure?.message,
    "Function calls are nested 8 deep, the most this session allows. End the recursion sooner, or use a loop instead.",
  );
  assert.ok(result.failure?.span.start.offset !== undefined);
});

test("a session's call-depth limit takes the supported domain", () => {
  const exit = compileValidPlan("exit");
  const limit = (maxCallDepth?: number) =>
    emittedSession(
      exit,
      "release",
      maxCallDepth === undefined ? {} : { maxCallDepth },
    ).inspectState().state.maxCallDepth;
  assert.equal(limit(), DEFAULT_MAX_CALL_DEPTH);
  assert.equal(limit(MAX_SUPPORTED_CALL_DEPTH), MAX_SUPPORTED_CALL_DEPTH);
  assert.throws(() => limit(MAX_SUPPORTED_CALL_DEPTH + 1), RangeError);
});

test("exit inside nested calls terminates the complete execution", () => {
  const result = runSource(
    [
      "function inner { exit }",
      "function outer { inner()\nreturn 1 }",
      "outer()",
      'say "unreachable"',
      "exit",
    ].join("\n"),
  );

  assert.deepEqual(
    result.events.map((event) => event.kind),
    ["exit"],
  );
});

test("break and continue cannot cross function boundaries", () => {
  for (const keyword of ["break", "continue"]) {
    const result = compileSource(
      [`function invalid { ${keyword} }`, "repeat 1 { invalid() }"].join("\n"),
    );
    assert.equal(result.plan, null);
    assert.ok(result.semanticDiagnostics.some((diagnostic) => diagnostic.code === "TSV008"));
  }
});

function rootValue(
  result: { readonly session: ReturnType<typeof playValid>["session"] },
  name: string,
): SerializableRuntimeValue {
  const binding = result.session
    .inspectState()
    .chain[0]?.bindings.find((item) => item.name === name);
  assert.ok(binding !== undefined);
  return binding.value;
}

function objectProperty(object: SerializableRuntimeObject, name: string): SerializableRuntimeValue {
  const property = object.properties.find((item) => item.name === name);
  assert.ok(property !== undefined);
  return property.value;
}

test("a recursive call inside a loop runs its own instance of the loop (#587)", () => {
  const source = [
    "function visit(depth) {",
    "    repeat 2 {",
    '        say "visit ${depth}"',
    "        if depth > 0 { visit(depth - 1) }",
    "    }",
    "}",
    "visit(1)",
    "exit",
  ].join("\n");
  const result = playValid(source);
  assert.equal(result.status, "halted");
  assert.deepEqual(result.said, ["visit 1", "visit 0", "visit 0", "visit 1", "visit 0", "visit 0"]);
});

test("a call keeps its caller's live temporaries through waits, defaults, prepared references, and every save", async () => {
  // Each object field before a call stays a live temporary of its caller while the call, a call in its default, or a
  // prepared assignment target's call waits; the earlier field keeps the list as it was before the call changed it.
  // The list is a literal, so that resuming from each stop does not build it again.
  const items = Array.from(
    { length: 300 },
    (_, index) => `{ n: ${index + 1}, label: "item ${index + 1}" }`,
  );
  const result = await playContinued(
    `let big = [${items.join(", ")}]
function pausing(n) {
    wait 1 s
    return n
}
function withDefault(n = pausing(4)) {
    return n + 1
}
function middle(xs) {
    big.add({ n: 0, label: "late" })
    return { seen: xs.length, paused: pausing(2), now: big.length, fallback: withDefault() }
}
let results = { before: big, inner: middle(big), text: "count \${pausing(3)}", after: big.length }
big[1].label = "set by \${pausing(5)}"
say results.before.length
say results.inner
say results.text
say results.after
say big[1].label
say big.length
exit
`,
    { scenarioName: "parked caller temporaries" },
  );
  assert.deepEqual(result.said, [
    "300",
    "{ seen: 300, paused: 2, now: 301, fallback: 5 }",
    "count 3",
    "301",
    "set by 5",
    "301",
  ]);
});

test("a returned local that a permanent button keeps is a copy, also while the next call waits", async () => {
  const { session } = await freshPlay(
    `function make {
    let local = [[1]]
    showPermanentButton "Change" { local[0][0] = 9 }
    return local
}
function pause {
    wait 1 s
    return [[0]]
}
let results = [make(), pause()]
say results[0][0][0], instant
exit
`,
  );
  const said: string[] = [];
  const collect = (events: readonly { readonly kind: string; readonly text?: string }[]) => {
    for (const event of events) if (event.kind === "say") said.push(event.text!);
  };
  collect(session.run().events);
  assert.equal(session.view().foregroundAction?.kind, "delay");
  // The block changes the local that `make` returned while `make`'s result waits as a temporary of the caller.
  assert.equal(session.pressPermanentButton(1).outcome.kind, "pressed");
  collect(session.run().events);
  collect(session.observeTime(1_000).events);
  collect(session.run().events);
  assert.equal(session.view().status, "halted");
  assert.deepEqual(said, ["1"]);
});

/** `source` run on its generated code to its first stop, with the run's `seed` and the source's `warnings`. */
function runSource(source: string, seed?: number, warnings: readonly string[] = []) {
  return playValid(source, { ...(seed === undefined ? {} : { seed }), warnings });
}
