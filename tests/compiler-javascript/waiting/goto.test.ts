import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileProject } from "../../../src/compiler.js";
import { NATIVE_BINDINGS } from "../../../src/compiler/javascript/expressions.js";
import { generateJavaScript } from "../../../src/compiler/javascript/generate.js";
import type { InstructionPlan } from "../../../src/plan/model.js";
import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import { moduleBindings } from "../bindings.js";
import { type Expected, exit, type Files, fault, says, waited } from "../played.js";
import { wrongRow } from "./played-rows.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

function compiled(files: Readonly<Record<string, string>>): InstructionPlan {
  const result = compileProject(Object.entries(files).map(([path, source]) => ({ path, source })));
  assert.deepEqual(
    result.diagnostics.filter((diagnostic) => diagnostic.severity === "error"),
    [],
  );
  return result.plan!;
}

test("a goto of a file runs on the chain: another file entered at its entry with a fresh record, and main.tease again after its startup", async () => {
  // Each program's files, its lines and its globals at the end: a `goto` ends the running file and enters another at
  // its entry with a fresh record of its own, the globals kept, main.tease after its startup (V30 §26, §29).
  const programs: readonly (readonly [
    name: string,
    files: Files,
    lines: readonly Expected[],
    globals: Readonly<Record<string, unknown>>,
  ])[] = [
    // main.tease twice more after its startup, the room from inside a loop and an `if`.
    [
      "there and back",
      {
        "main.tease": [
          "global visits = 0",
          "visits = visits + 1",
          'let mood = "main"',
          "if visits > 2 {",
          "    say mood, instant",
          "    exit",
          "}",
          'goto "room.tease"',
        ].join("\n"),
        "room.tease": [
          'let items = ["a", "b"]',
          "for item in items {",
          "    say item, instant",
          '    if item == "b" {',
          '        goto "main.tease"',
          "    }",
          "}",
          "exit",
        ].join("\n"),
      },
      [...says("a", "b", "a", "b", "main"), exit("exit", "main.tease")],
      { visits: 3 },
    ],
    // The room's second visit has a record of its own, without the first's `first`, and exits there.
    [
      "a file again",
      {
        "main.tease": 'global rounds = 0\ngoto "room.tease"',
        "room.tease": [
          "rounds = rounds + 1",
          "if rounds > 1 {",
          '    say "again", instant',
          "    exit",
          "}",
          'let first = "kept"',
          "say first, instant",
          'goto "room.tease"',
        ].join("\n"),
      },
      [...says("kept", "again"), exit("exit", "room.tease")],
      { rounds: 2 },
    ],
    // The room's case at its await and its record's `let`, restored there.
    [
      "a wait in another file",
      {
        "main.tease": 'goto "room.tease"',
        "room.tease": "let n = 1\nwait 1 s\nsay n, instant\nexit",
      },
      [...waited(1000), ...says("1"), exit("exit", "room.tease")],
      {},
    ],
    [
      "a fault in another file",
      {
        "main.tease": 'goto "room.tease"',
        "room.tease": "let items = [1]\nsay items[3], instant\nexit",
      },
      [fault("TSR025", "key", "3", { file: "room.tease" })],
      {},
    ],
  ];
  for (const [name, files, lines, globals] of programs)
    assert.equal(await wrongRow({ files, lines, stores: { globals }, ways: ["R"] }), null, name);
});

test("a computed, picked or tagged goto of a file runs: its destination and its draw", async () => {
  const room = (name: string) => `---\ntags: "t"\n---\nsay "${name}", instant\nexit`;
  const one = { "room-a.tease": room("a") };
  const two = { ...one, "room-b.tease": room("b") };
  // The room entered says its name and exits there; a held handle's say is `""`, an `otherwise`'s fallback is not
  // evaluated where its left gives a value (V30 §26).
  const entered = (...before: readonly string[]): Expected[] => [
    ...says(...before, "a"),
    exit("exit", "room-a.tease"),
  ];
  const programs: readonly (readonly [
    name: string,
    main: string,
    h: SerializableRuntimeValue,
    rooms: Files,
    lines: readonly Expected[],
    draws?: number,
  ])[] = [
    ["from a variable", 'let next = script("room-a.tease")\ngoto (next)', null, one, entered()],
    // RECORDED, the next two rows and "tagged through a held handle": which room seed 7 draws, its say and exit. A glob and
    // a tag query each draw one file from the session's generator, once (V30 §29, §41); no document says which.
    ["a pick", 'goto "room-*.tease"', null, two, entered(), 1],
    ["tagged", 'goto tagged "t"', null, two, entered(), 1],
    // A destination read through a handle the frame holds at the `goto`, which the driver releases; one never prepared.
    [
      "through a held handle",
      'goto script(["room-a.tease"][(say "", instant).text.length])',
      null,
      one,
      entered(""),
    ],
    [
      "through a held handle in a function",
      'function go {\n    let xs = ["room-a.tease"]\n    goto script(xs[(say "", instant).text.length])\n}\ngo()\nexit',
      null,
      one,
      entered(""),
    ],
    [
      "tagged through a held handle",
      'goto tagged all: [["t"][(say "", instant).text.length]]',
      null,
      two,
      entered(""),
      1,
    ],
    [
      "a skipped operand",
      'goto script("room-a.tease" otherwise ["room-b.tease"][(say "", instant).text.length])',
      null,
      two,
      entered(),
    ],
    // From inside a loop and an `if`: nothing is unset before it, the driver removes the frame.
    [
      "from a loop",
      "for x in [1, 2] {\n    say x, instant\n    if x == 2 {\n        goto script(h)\n    }\n}\nexit",
      "room-a.tease",
      one,
      entered("1", "2"),
    ],
  ];
  for (const [name, main, h, rooms, lines, draws = 0] of programs) {
    const files = { "main.tease": main, ...rooms };
    const fresh = { seed: 7, globals: { h } };
    assert.equal(await wrongRow({ files, fresh, lines, draws, ways: ["R"] }), null, name);
  }
});

test("program(rt) declares no region, so a plan of more files than NATIVE_BINDINGS keeps the bound", () => {
  const files: Record<string, string> = { "main.tease": "exit" };
  for (let index = 0; index <= NATIVE_BINDINGS; index += 1)
    files[`f${String(index)}.tease`] = "exit";
  const { module } = generateJavaScript(compiled(files));
  assert.ok(moduleBindings(module).most <= NATIVE_BINDINGS);
});
