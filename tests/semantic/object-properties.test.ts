import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileProject, compileSource } from "../../src/compiler.js";
import { playValid } from "../helpers/runtime/emitted-play.js";
import { skipping } from "../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// A script's own identity function, whose result the compiler types by each call's argument (V30 §11).
const PICK = "function pick(value) {\n    return value\n}\n";

/** The diagnostics of `source` as code, message, and the source each span covers. */
function diagnostics(source: string): [string, string, string][] {
  return compileSource(source).diagnostics.map((diagnostic) => [
    diagnostic.code,
    diagnostic.message,
    source.slice(diagnostic.span.start.offset, diagnostic.span.end.offset),
  ]);
}

/** What a valid program, which gives no diagnostic but its `warnings`, says, and its runtime failure as code and message. */
function outcome(
  source: string,
  warnings: readonly string[] = [],
): { said: string[]; failure: [string, string] | null } {
  const result = playValid(source, { warnings });
  const fault = result.failure;
  return { said: result.said, failure: fault === null ? null : [fault.code, fault.message] };
}

test("reading a property that no object at its place can have is a compile error with the runtime's text", () => {
  const read = diagnostics('let d = { name: "x" }\nsay "${d.color}"\nexit');
  // #6398: a second warning for the one missing property.
  assert.deepEqual(
    read.map(([code]) => code),
    ["TSV042", "TSV043"],
  );
  assert.deepEqual(read[1], [
    "TSV043",
    "'d' has no property 'color'. Its only property is 'name'.",
    "d.color",
  ]);
  assert.deepEqual(diagnostics('let d = { name: "x" }\nsay d.nmae\nexit'), [
    [
      "TSV043",
      "'d' has no property 'nmae'. Its only property is 'name'. Did you mean 'name'?",
      "d.nmae",
    ],
  ]);
  // The same read of a value the compiler cannot know fails with the same text when the script runs.
  assert.deepEqual(
    outcome('let d = load("d" + "", default: { name: "x" })\nsay d.color\nexit', ["TSV043"])
      .failure,
    ["TSR017", "'d' has no property 'color'. Its only property is 'name'."],
  );
  // A near miss is named among several properties too.
  assert.deepEqual(diagnostics('let door = { name: "x", locked: true }\nsay door.nmae\nexit'), [
    [
      "TSV043",
      "'door' has no property 'nmae'. Its properties are 'name' and 'locked'. Did you mean 'name'?",
      "door.nmae",
    ],
  ]);
});

test("a compound store of a property the object lacks is a compile error", () => {
  assert.deepEqual(
    compileSource("let stats = { hp: 1 }\nstats.xp += 1\nexit")
      .diagnostics.filter(({ severity }) => severity === "error")
      .map(({ code }) => code),
    ["TSV043"],
  );
});

test("a store of a property the object lacks is a compile error, on every path that stores it (V30 §15)", () => {
  const store = (line: number) =>
    `This object has no property 'color', so 'd.color' on line ${line} cannot set 'color'. Its only property is 'name'. Add 'color' to this object.`;
  const lacking =
    "'d' may hold an object without property 'color' here. If it does, the Tease stops with an error at this line.";
  assert.deepEqual(
    diagnostics(
      'let d = { name: "x" }\nlet ready = true\nif ready {\n    d.color = "red"\n} else {\n    d.color = "blue"\n}\nsay d.color\nexit',
    ),
    [
      ["TSV043", store(4), '{ name: "x" }'],
      ["TSV043", store(6), '{ name: "x" }'],
      ["TSV043", lacking, "d.color"],
    ],
  );
  assert.deepEqual(
    diagnostics(
      'let d = { name: "x" }\nlet ready = false\nif ready {\n    d.color = "red"\n}\nsay d.color\nexit',
    ),
    [
      ["TSV043", store(4), '{ name: "x" }'],
      ["TSV043", lacking, "d.color"],
    ],
  );
});

test("a property that only some objects of a place have is checked when the script runs", () => {
  // The elements of a list or dict share their place, which has the properties of all of them.
  assert.deepEqual(
    outcome(
      'let rooms = [{ name: "hall" }, { name: "cellar", locked: true }]\nsay "${rooms[1].locked}"\nsay "${rooms[0].locked}"\nexit',
      ["TSV042", "TSV043", "TSV042", "TSV043"],
    ),
    {
      said: ["true"],
      failure: ["TSR017", "This object has no property 'locked'. Its only property is 'name'."],
    },
  );
  assert.deepEqual(
    diagnostics(
      'let rooms = [{ name: "hall" }, { name: "cellar", locked: true }]\nsay rooms[1].color\nlet doors = dict{ main: { name: "main" } }\ndoors["back"] = { name: "back", open: true }\nsay doors["main"].colour\nexit',
    ),
    [
      [
        "TSV043",
        "'rooms[1]' has no property 'color'. Its properties are 'name' and 'locked'.",
        "rooms[1].color",
      ],
      [
        "TSV043",
        `'doors["main"]' has no property 'colour'. Its properties are 'name' and 'open'.`,
        'doors["main"].colour',
      ],
    ],
  );
});

test("the error names every property that the objects read can have, through each place they come from", () => {
  // `chosen` takes the objects of `target.left` and of `target.right`, which the block's objects reach later.
  assert.deepEqual(
    diagnostics(
      'let target = { left: { first: 1 }, right: { second: 2 } }\nlet incoming = { name: "incoming", left: { first: 0 }, right: { second: 0 } }\ntimer async 1 s {\n    incoming.left = { first: 3, size: 4 }\n    incoming.right = { second: 5, color: "red" }\n}\nwait 2 s\ntarget = incoming\nlet chosen = target.left\nchosen = target.right\nsay target.left.colro\nsay chosen.colro\nexit',
    ),
    [
      [
        "TSV043",
        "'target.left' has no property 'colro'. Its properties are 'first' and 'size'.",
        "target.left.colro",
      ],
      [
        "TSV043",
        "'chosen' has no property 'colro'. Its properties are 'second', 'color', 'first', and 'size'. Did you mean 'color'?",
        "chosen.colro",
      ],
    ],
  );
  // The objects of one place, reached at two of its properties, are not a place that holds itself.
  assert.deepEqual(
    diagnostics(
      'let a = { left: { name: "left" }, right: { name: "right" } }\nlet b = a\nb.left = a.right\nsay b.left.color\nexit',
    ),
    [["TSV043", "'b.left' has no property 'color'. Its only property is 'name'.", "b.left.color"]],
  );
  // A place whose own property feeds it, as a linked list does, may hold objects at any depth: the runtime decides.
  assert.deepEqual(
    outcome(
      'let node = { value: 1, next: { value: 2 } }\nnode = node.next\nsay "${node.value}"\nsay node.other\nexit',
      ["TSV043"],
    ),
    {
      said: ["2"],
      failure: ["TSR017", "'node' has no property 'other'. Its only property is 'value'."],
    },
  );
});

test("a value the compiler cannot know may have any property", () => {
  for (const [source, warnings] of [
    // An object of the type `object`.
    [
      'let o: object = { name: "x", color: "red" }\nlet d = { name: "y" }\nd = o\nsay d.color\nexit',
      [],
    ],
    // Stored data, which may come from an older version of the script.
    ['let d = load("door", default: { name: "x" })\nsay "${d.color}"\nexit', ["TSV042", "TSV043"]],
    [
      'let d = { name: "x" }\nd = load("door", default: d)\nsay "${d.color}"\nexit',
      ["TSV042", "TSV043"],
    ],
  ] as const)
    assert.deepEqual(
      compileSource(source).diagnostics.map(({ severity, code }) => `${severity} ${code}`),
      warnings.map((code) => `warning ${code}`),
      source,
    );
  assert.deepEqual(
    outcome(
      `${PICK}let d = { name: "x" }\nd = pick({ name: "y", color: "red" })\nsay d.color\nexit`,
    ),
    { said: ["red"], failure: null },
  );
});

test("a store of a property the object lacks is a compile error also in code the compiler checks later", () => {
  // A timer block is checked after the top level, and a function that only a block calls after the top level too.
  const store = (place: string, property: string, line: number) =>
    `This object has no property '${property}', so '${place}.${property}' on line ${line} cannot set '${property}'. Its only property is 'name'. Add '${property}' to this object.`;
  assert.deepEqual(
    diagnostics(
      'let a = { name: "a" }\nlet d = { name: "d" }\ntimer async 1 s {\n    a.color = "red"\n    paint()\n}\nwait 2 s\nexit\nfunction paint {\n    d.shade = "dark"\n}',
    ),
    [
      ["TSV043", store("a", "color", 4), '{ name: "a" }'],
      ["TSV043", store("d", "shade", 10), '{ name: "d" }'],
    ],
  );
  // Another file is checked after `main.tease`.
  const project = compileProject([
    { path: "main.tease", source: 'global door = { name: "main" }\ncall "paint.tease"\nexit' },
    { path: "paint.tease", source: 'door.color = "red"\nend' },
  ]);
  assert.deepEqual(
    project.diagnostics.map(({ severity, code }) => `${severity} ${code}`),
    ["error TSV043"],
  );
});

test("a call passes an object with more properties than the parameter's default has", () => {
  assert.deepEqual(
    outcome(
      'function show(door = { name: "x" }) {\n    say door.color\n}\nshow({ name: "y", color: "red" })\nexit',
    ),
    { said: ["red"], failure: null },
  );
});
