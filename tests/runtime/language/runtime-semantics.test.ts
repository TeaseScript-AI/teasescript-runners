import assert from "node:assert/strict";
import baseTest from "node:test";

import { type RuntimeBuiltinFunction, type SerializableRuntimeValue } from "../../../src/index.js";
import type { GeneratedEvent } from "../../../src/runtime/chain/session.js";
import { freshPlay, playValid } from "../../helpers/runtime/emitted-play.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// A host function that gives back its argument, so `dynamic(...)` gives a value that comes from the host.
const DYNAMIC: Readonly<Record<string, RuntimeBuiltinFunction>> = {
  dynamic: (call) => call.positional[0]!,
};

test("deep-copies lists for declarations and direct assignments", () => {
  const captured: unknown[] = [];
  const result = executeSource(
    [
      "let original = [1, 2]",
      "let declaredCopy = original",
      "declaredCopy[0] = 10",
      "let assignedCopy = [0, 0]",
      "assignedCopy = original",
      "assignedCopy[1] = 20",
      "capture(original)",
      "capture(declaredCopy)",
      "capture(assignedCopy)",
      "exit",
    ],
    { capture: captureInto(captured) },
  );

  assert.deepEqual(result.errors, []);
  assert.deepEqual(captured, [
    [1, 2],
    [10, 2],
    [1, 20],
  ]);
});

test("recursively deep-copies nested lists", () => {
  const captured: unknown[] = [];
  const result = executeSource(
    [
      "let original = [[1, 2], [3]]",
      "let copy = original",
      "copy[0][1] = 99",
      "copy[1].add(4)",
      "capture(original)",
      "capture(copy)",
      "exit",
    ],
    { capture: captureInto(captured) },
  );

  assert.deepEqual(result.errors, []);
  assert.deepEqual(captured, [
    [[1, 2], [3]],
    [
      [1, 99],
      [3, 4],
    ],
  ]);
});

test("list elements and object fields copy composite values when each is evaluated", () => {
  const captured: unknown[] = [];
  const result = executeSource(
    [
      "let source = [1]",
      "let copies = [source, source.add(2)]",
      "let record = { first: source, second: source.add(3) }",
      "source.add(4)",
      "capture(source)",
      "capture(copies)",
      "capture(record.first)",
      "exit",
    ],
    { capture: captureInto(captured) },
  );

  assert.deepEqual(result.errors, []);
  assert.deepEqual(captured, [
    [1, 2, 3, 4],
    [[1], null],
    [1, 2],
  ]);
});

test("passes builtins deep copies of canonical runtime values", () => {
  const captured: unknown[] = [];
  const mutate: RuntimeBuiltinFunction = (call) => {
    const value = call.positional[0];
    if (value === null || typeof value !== "object" || value.kind !== "list") {
      throw new TypeError("Expected a list argument.");
    }
    const nested = value.items[0];
    if (nested === null || typeof nested !== "object" || nested.kind !== "list") {
      throw new TypeError("Expected a nested list argument.");
    }
    nested.items[0] = 9;
    return null;
  };
  const result = executeSource(
    ["let original = [[1]]", "mutate(original)", "capture(original)", "exit"],
    { capture: captureInto(captured), mutate },
  );

  assert.deepEqual(result.errors, []);
  assert.deepEqual(captured, [[[1]]]);
});

test("recursively deep-copies ordinary objects", () => {
  const captured: unknown[] = [];
  const result = executeSource(
    [
      "let original = { nested: { value: 1 } }",
      "let copy = original",
      "copy.nested.value = 2",
      "capture(original)",
      "capture(copy)",
      "exit",
    ],
    { capture: captureInto(captured) },
  );

  assert.deepEqual(result.errors, []);
  assert.deepEqual(captured, [{ nested: { value: 1 } }, { nested: { value: 2 } }]);
});

test("deep-copies objects containing lists and sets", () => {
  const captured: unknown[] = [];
  const result = executeSource(
    [
      "let original = { items: [{ value: 1 }], values: set[1, 2] }",
      "let copy = original",
      "copy.items[0].value = 9",
      "copy.values.add(3)",
      "capture(original)",
      "capture(copy)",
      "exit",
    ],
    { capture: captureInto(captured) },
  );

  assert.deepEqual(result.errors, []);
  assert.deepEqual(captured, [
    { items: [{ value: 1 }], values: [1, 2] },
    { items: [{ value: 9 }], values: [1, 2, 3] },
  ]);
});

test("copies sets independently for declaration and assignment", () => {
  const captured: unknown[] = [];
  const result = executeSource(
    [
      "let original = set[1, 2]",
      "let declaredCopy = original",
      "declaredCopy.add(3)",
      "let assignedCopy = set[]",
      "assignedCopy = original",
      "assignedCopy.remove(1)",
      "capture(original.toList())",
      "capture(declaredCopy.toList())",
      "capture(assignedCopy.toList())",
      "exit",
    ],
    { capture: captureInto(captured) },
  );

  assert.deepEqual(result.errors, []);
  assert.deepEqual(captured, [[1, 2], [1, 2, 3], [2]]);
});

test("a collection method changes its receiver in place and no copy of it", () => {
  const captured: unknown[] = [];
  const result = executeSource(
    [
      "function grow(values) {",
      "    values.add(6)",
      "    return values",
      "}",
      "let original = [1, 2]",
      "let copy = original",
      "copy.add(3)",
      "original.removeFirst()",
      "let record = { items: original }",
      "record.items.addAll([8, 9])",
      "let table = dict{ items: original }",
      'table["items"].clear()',
      "let tableCopy = table",
      'tableCopy.remove("items")',
      "let rows = [original, original]",
      "for row in rows { row.add(7) }",
      "let grown = grow(original)",
      "let element = [5]",
      "rows.add(element)",
      "element.add(4)",
      "rows[2].add(3)",
      "capture(original)",
      "capture(copy)",
      "capture(record)",
      "capture(table)",
      "capture(tableCopy)",
      "capture(rows)",
      "capture(grown)",
      "capture(element)",
      "exit",
    ],
    { capture: captureInto(captured) },
  );

  assert.deepEqual(result.errors, []);
  assert.deepEqual(captured, [
    [2],
    [1, 2, 3],
    { items: [2, 8, 9] },
    { items: [] },
    {},
    [[2], [2], [5, 3]],
    [2, 6],
    [5, 4],
  ]);
});

test("a failing collection method leaves its receiver and every copy unchanged", () => {
  const source = [
    "function dynamic(value) {",
    "    return value",
    "}",
    "let items: list[integer] = [1]",
    "let copy = items",
    'let mixed: list[integer | string] = [2, "a"]',
    "let more = dynamic(mixed)",
    "items.addAll(more)",
    "exit",
  ].join("\n");
  const result = playValid(source);

  assert.equal(result.failure?.code, "TSR058");
  const bindings = result.session.inspectState().chain[0]!.bindings;
  for (const name of ["items", "copy"])
    assert.deepEqual(bindings.find((binding) => binding.name === name)?.value, {
      kind: "list",
      items: [1],
    });
});

test("uses scalar equality for set uniqueness and retains insertion order", () => {
  const captured: unknown[] = [];
  const result = executeSource(
    [
      'let values: set[string | boolean | number | null] = set["a", "a", true, true, 1, 1.0, null, null, false]',
      "capture(values.toList())",
      "exit",
    ],
    { capture: captureInto(captured) },
  );

  assert.deepEqual(result.errors, []);
  assert.deepEqual(captured, [["a", true, 1, null, false]]);
});

test("errors for first, last, and random on empty lists and sets", () => {
  const cases = [
    ["[]", "first", "TSR018"],
    ["[]", "last", "TSR018"],
    ["[]", "random()", "TSR019"],
    ["set[]", "first", "TSR018"],
    ["set[]", "last", "TSR018"],
    ["set[]", "random()", "TSR019"],
  ] as const;

  for (const [literal, property, code] of cases) {
    const source = `let values = dynamic(${literal})\nsay values.${property}\nexit`;
    const result = executeSource(source, DYNAMIC, ["TSV043"]);
    const start = source.indexOf(`values.${property}`);
    assert.deepEqual(
      result.errors.map((error) => [error.code, error.span.start.offset, error.span.end.offset]),
      [[code, start, start + `values.${property}`.length]],
    );
    assert.equal(
      result.errors[0]?.message,
      `Cannot read 'values.${property}': 'values' is empty. Check 'values.length' first.`,
    );
  }
});

test("does not advance RNG state for empty list or set random", async () => {
  for (const literal of ["[]", "set[]"] as const) {
    const source = `let values = dynamic(${literal})\nsay values.random()\nexit`;
    const result = playValid(source, { seed: 5, builtins: DYNAMIC, warnings: ["TSV043"] });
    assert.deepEqual(
      result.events.flatMap((event) => (event.kind === "runtimeFailure" ? [event.code] : [])),
      ["TSR019"],
    );
    // The generator's state is the fresh session's: the failed draw took no number.
    const { session } = await freshPlay(source, {
      seed: 5,
      builtins: DYNAMIC,
      warnings: ["TSV043"],
    });
    assert.deepEqual(result.session.inspectState().state.rng, session.inspectState().state.rng);
  }
});

test("uses the speaker identifier fallback and warns only once per speaker", () => {
  const source = [
    "speaker mistressVera {}",
    "speaker guest {}",
    "speaker mistressVera",
    'say "First"',
    'say as guest "Second"',
    'say "Third"',
    'say as guest "Fourth"',
    'say as mistressVera "Fifth"',
    "exit",
  ].join("\n");
  const result = executeSource(source);
  const warningSpan = (statement: string) => {
    const start = source.indexOf(statement);
    return [start, start + statement.length];
  };

  assert.deepEqual(result.errors, []);
  assert.deepEqual(
    result.events
      .filter((event) => event.kind === "say")
      .map((event) => event.speaker?.displayName),
    ["mistressVera", "guest", "mistressVera", "guest", "mistressVera"],
  );
  assert.deepEqual(
    result.warnings.map((warning) => [
      warning.kind,
      warning.severity,
      warning.code,
      warning.span.start.offset,
      warning.span.end.offset,
    ]),
    [
      ["developerWarning", "warning", "TSW001", ...warningSpan('say "First"')],
      ["developerWarning", "warning", "TSW001", ...warningSpan('say as guest "Second"')],
    ],
  );
});

test("keeps explicit and derived speaker display names warning-free", () => {
  const result = executeSource([
    "speaker explicit {",
    '  displayName: "Visible Name"',
    "}",
    "speaker derived {",
    '  title: "Doctor"',
    '  firstName: "Vera"',
    "}",
    'say as explicit "Hello"',
    'say as derived "Hello"',
    "exit",
  ]);

  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.warnings, []);
  assert.deepEqual(
    result.events
      .filter((event) => event.kind === "say")
      .map((event) => event.speaker?.displayName),
    ["Visible Name", "Doctor Vera"],
  );
});

test("warns when list.remove cannot find a matching value", () => {
  const source = [
    "let values = [1]",
    "let result = values.remove(2)",
    "capture(values)",
    "capture(result)",
    "exit",
  ].join("\n");
  const captured: unknown[] = [];
  const result = executeSource(source, { capture: captureInto(captured) });
  const call = "values.remove(2)";
  const start = source.indexOf(call);

  assert.deepEqual(result.errors, []);
  assert.deepEqual(captured, [[1], null]);
  assert.deepEqual(
    result.events.map((event) => event.kind),
    ["developerWarning", "exit"],
  );
  assert.deepEqual(
    result.warnings.map((warning) => [
      warning.severity,
      warning.code,
      warning.span.start.offset,
      warning.span.end.offset,
    ]),
    [["warning", "TSW002", start, start + call.length]],
  );
});

test("removes only the first matching list value and present-value removals do not warn", () => {
  const captured: unknown[] = [];
  const result = executeSource(
    [
      "let values = [1, 1, 2]",
      "values.remove(1)",
      "capture(values)",
      "values.removeFirst()",
      "capture(values)",
      "values.clear()",
      "capture(values)",
      "exit",
    ],
    { capture: captureInto(captured) },
  );

  assert.deepEqual(result.errors, []);
  assert.deepEqual(captured, [[1, 2], [2], []]);
  assert.equal(
    result.warnings.some((warning) => warning.code === "TSW002"),
    false,
  );
});

test("set remove of an absent value is a no-op", () => {
  const captured: unknown[] = [];
  const result = executeSource(
    ["let setValue = set[1]", "setValue.remove(2)", "capture(setValue.toList())", "exit"],
    { capture: captureInto(captured) },
  );

  assert.deepEqual(captured, [[1]]);
  // Unlike list remove(value), this no-op reports neither an error nor a warning.
  assert.deepEqual(
    result.events.map((event) => event.kind),
    ["exit"],
  );
});

interface SourceExecutionResult {
  readonly events: readonly GeneratedEvent[];
  readonly errors: readonly Extract<GeneratedEvent, { kind: "runtimeFailure" }>[];
  readonly warnings: readonly Extract<GeneratedEvent, { kind: "developerWarning" }>[];
}

function executeSource(
  source: string | readonly string[],
  builtins?: Readonly<Record<string, RuntimeBuiltinFunction>>,
  warnings: readonly string[] = [],
): SourceExecutionResult {
  const text = typeof source === "string" ? source : source.join("\n");
  const result = playValid(text, builtins === undefined ? { warnings } : { builtins, warnings });
  return {
    events: result.events,
    errors: result.events.filter(
      (event): event is Extract<GeneratedEvent, { kind: "runtimeFailure" }> =>
        event.kind === "runtimeFailure",
    ),
    warnings: result.events.filter(
      (event): event is Extract<GeneratedEvent, { kind: "developerWarning" }> =>
        event.kind === "developerWarning",
    ),
  };
}

function captureInto(values: unknown[]): RuntimeBuiltinFunction {
  return (call) => {
    values.push(toNative(call.positional[0] ?? null));
    return null;
  };
}

type NativeValue =
  null | boolean | number | string | NativeValue[] | { [key: string]: NativeValue };

function toNative(value: SerializableRuntimeValue): NativeValue {
  if (value === null || typeof value !== "object") return value;
  if (value.kind === "list" || value.kind === "set") {
    return value.items.map(toNative);
  }
  if (value.kind === "speakerReference") return value.identifier;
  if (value.kind === "dict")
    return Object.fromEntries(value.entries.map(({ key, value: item }) => [key, toNative(item)]));
  if (value.kind !== "object") return { ...value };
  return Object.fromEntries(
    value.properties.map(({ name, value: item }) => [name, toNative(item)]),
  );
}

test("an inserted value is the collection's own, from add, addAll, a set's add, and a set literal", () => {
  // Arguments and borrowed literal members are copied when evaluated, so nothing inserted shares a part with its source:
  // a later change to either side reaches only that side, also for a list adding itself.
  const result = playValid(
    [
      "let inner = [1]",
      'let record = { tags: ["a"] }',
      "let bag = set[[0]]",
      "let table = dict{ k: [1] }",
      "let lists = []",
      "lists.add(inner)",
      "lists.add([0])",
      "inner.add(2)",
      "lists[0].add(3)",
      "say lists",
      "say inner",
      "let records = []",
      "records.add(record)",
      'record.tags.add("b")',
      'records[0].tags.add("c")',
      "say records",
      "say record",
      "let bags = []",
      "bags.add(bag)",
      "bag.add([9])",
      "say bags",
      "let tables = []",
      "tables.add(table)",
      'table["k"].add(2)',
      "say tables",
      "let many = [[1], [2]]",
      "let all = []",
      "all.addAll(many)",
      "many[0].add(5)",
      "all[1].add(6)",
      "say all",
      "say many",
      "let looped = [[1]]",
      "looped.addAll(looped)",
      "looped[0].add(2)",
      "say looped",
      "let member = [1]",
      "let members = set[[0]]",
      "members.add(member)",
      "member.add(2)",
      "say members",
      "let literal = set[[1], member, [1], inner]",
      "member.add(3)",
      "say literal",
      "let order = [1]",
      "function bump: integer {",
      "    order.add(9)",
      "    return 0",
      "}",
      "let log = []",
      "log.add({ before: order, step: bump() })",
      "say log",
      "say order",
      // A later member of a set literal changes an earlier, borrowed one, which the set already holds as its own.
      "let early = [1, 9]",
      "say set[early, [early.removeLast()]]",
      "exit",
    ].join("\n"),
  );
  assert.deepEqual(result.said, [
    "[[1, 3], [0]]",
    "[1, 2]",
    '[{ tags: ["a", "c"] }]',
    '{ tags: ["a", "b"] }',
    "[[[0]]]",
    '[dict{ "k": [1] }]',
    "[[1], [2, 6]]",
    "[[1, 5], [2]]",
    "[[1, 2], [1]]",
    "[[0], [1]]",
    "[[1], [1, 2]]",
    "[{ before: [1], step: 0 }]",
    "[1, 9]",
    "[[1, 9], [9]]",
  ]);
  assert.equal(result.status, "halted");
});
