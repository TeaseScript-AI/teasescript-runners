import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import baseTest from "node:test";

import { compileProject } from "../../../src/compiler.js";
import { NATIVE_BINDINGS } from "../../../src/compiler/javascript/expressions.js";
import { generateJavaScript } from "../../../src/compiler/javascript/generate.js";
import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import { waitingFixture } from "../../helpers/generated-waiting/waiting-side.js";
import { moduleBindings } from "../bindings.js";
import { type Expected, exit, type Files, fault, says, stack, waited } from "../played.js";
import { wrongRow } from "./played-rows.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// The stage's author functions and their calls on generated code, against the plays V30 gives them.

const FRESH = { seed: 7 };
const MODULES = "tests/helpers/generated-waiting/modules";
const EMPTY = "stack";

/**
 * Each fixture's play, each wait observed at its deadline, a callee's frames shown at each stop; restored too where two
 * author frames are live, a callee writes its file's variable or waits in a loop's round. A call gives its `return`'s
 * value, else `null`; a default runs only for an argument left out (V30 §10, §11); loops walk in order (V30 §17).
 */
const FUNCTIONS: readonly (readonly [
  name: string,
  restored: boolean,
  lines: readonly Expected[],
])[] = [
  ["call", false, [...waited(1000), ...says("hi!"), ...waited(2000), exit("exit")]],
  // A paced say of "tick", one word of 4 characters: 1,800 ms (`docs/runtime/INTERACTIONS.md`).
  [
    "callee-waits",
    false,
    [
      waited(1000)[0],
      stack(["pause", 'pause("tick")']),
      ...waited(1000).slice(1),
      ...says("tick"),
      "request chatPacingGate deadlineMs=2800 skippable=true",
      "observe 2800",
      "completed chatPacingGate completed deadlineMs=2800",
      ...says("tick."),
      waited(3800)[0],
      EMPTY,
      ...waited(3800).slice(1),
      exit("exit"),
    ],
  ],
  [
    "nested",
    true,
    [
      waited(500)[0],
      stack(["outer", 'outer("x")'], ["inner", 'inner(word + "a")']),
      ...waited(500).slice(1),
      waited(1000)[0],
      stack(["outer", 'outer("x")'], ["inner", "inner(m)"]),
      ...waited(1000).slice(1),
      ...says("xa.."),
      waited(2000)[0],
      EMPTY,
      ...waited(2000).slice(1),
      exit("exit"),
    ],
  ],
  [
    "shared",
    true,
    [
      waited(1000)[0],
      stack(["mark", 'mark("tick")']),
      ...waited(1000).slice(1),
      ...says("tick"),
      waited(2000)[0],
      EMPTY,
      ...waited(2000).slice(1),
      exit("exit"),
    ],
  ],
  [
    "void",
    false,
    [
      waited(1)[0],
      stack(["empty", "empty()"]),
      ...waited(1).slice(1),
      ...says("true"),
      waited(101)[0],
      EMPTY,
      ...waited(101).slice(1),
      exit("exit"),
    ],
  ],
  [
    "exit-callee",
    false,
    [
      waited(1000)[0],
      stack(["outer", "outer()"], ["inner", "inner(1)"]),
      ...waited(1000).slice(1),
      exit("wait 1 s\n  «exit»"),
      EMPTY,
    ],
  ],
  [
    "walk",
    true,
    [
      waited(1000)[0],
      stack(["walk", 'walk(["a", "b"])']),
      ...waited(1000).slice(1),
      ...waited(2000),
      waited(3000)[0],
      EMPTY,
      ...waited(3000).slice(1),
      exit("exit"),
    ],
  ],
  [
    "pairs",
    false,
    [
      waited(1000)[0],
      stack(["walk", 'walk(dict{ a: "x", b: "y" })']),
      ...waited(1000).slice(1),
      ...waited(2000),
      waited(3000)[0],
      EMPTY,
      ...waited(3000).slice(1),
      exit("exit"),
    ],
  ],
  [
    "loop-kinds",
    false,
    [
      ...says("[1]"),
      waited(1000)[0],
      stack(["walk", "walk([[1], [2, 3], []])"]),
      ...waited(1000).slice(1),
      ...says("[2, 3]"),
      ...waited(2000),
      ...says("[]"),
      ...waited(3000),
      ...says("p"),
      waited(4000)[0],
      stack(["walk", 'walk(set["p", "q", "r"])']),
      ...waited(4000).slice(1),
      ...says("q"),
      ...waited(5000),
      ...says("r"),
      ...waited(6000),
      ...says("k"),
      waited(7000)[0],
      stack(["walk", "walk(dict{ k: 1, j: 2, m: 3 })"]),
      ...waited(7000).slice(1),
      ...says("j"),
      ...waited(8000),
      ...says("m"),
      ...waited(9000),
      ...says("-1"),
      waited(10000)[0],
      stack(["walk", "walk(-1..=1)"]),
      ...waited(10000).slice(1),
      ...says("0"),
      ...waited(11000),
      ...says("1"),
      ...waited(12000),
      waited(13000)[0],
      EMPTY,
      ...waited(13000).slice(1),
      exit("exit"),
    ],
  ],
  [
    "loop-pairs",
    true,
    [
      ...says("a", "1"),
      waited(1000)[0],
      stack(["walk", "walk(dict{ a: [1, 2], b: [3], c: [4, 5] })"]),
      ...waited(1000).slice(1),
      ...says("2"),
      ...waited(2000),
      ...says("b", "3"),
      ...waited(3000),
      ...says("c", "4"),
      ...waited(4000),
      ...says("5"),
      ...waited(5000),
      waited(6000)[0],
      EMPTY,
      ...waited(6000).slice(1),
      exit("exit"),
    ],
  ],
  // `total` is 3 after the loop, beyond `[1, 2]` (TSR025).
  [
    "fault-callee",
    true,
    [
      waited(1000)[0],
      stack(["pick", "pick([1, 2])"]),
      ...waited(1000).slice(1),
      ...waited(2000),
      fault("TSR025", "key", "return xs[«total»]"),
    ],
  ],
];

test("author functions and their calls run on the chain, restored at each stop or not", async () => {
  for (const [name, restored, lines] of FUNCTIONS) {
    const { plan } = await waitingFixture(name);
    const files = { "main.tease": readFileSync(`${MODULES}/${name}.tease`, "utf8") };
    const ways = restored ? (["-", "R"] as const) : (["-"] as const);
    assert.equal(await wrongRow({ files, plan, lines, ways }), null, name);
  }
  // A call after a finished loop saves the caller with the loop's state unset.
  assert.equal(
    await wrongRow({
      files: 'function f {\n  wait 1 s\n}\nrepeat 1 {\n  say "a", instant\n}\nf()\nexit',
      lines: [
        ...says("a"),
        waited(1000)[0],
        stack(["f", "f()"]),
        ...waited(1000).slice(1),
        exit("exit"),
        EMPTY,
      ],
      ways: ["R"],
    }),
    null,
    "after a loop",
  );
  // A call in a loop's round whose callee does not wait.
  assert.equal(
    await wrongRow({
      files:
        "function sq(x) {\n  return x * x\n}\nlet total = 0\nrepeat 2 {\n  let s = sq(3)\n  total = total + s\n}\nsay total, instant\nexit",
      lines: [...says("18"), exit("exit")],
      ways: ["-"],
    }),
    null,
    "in a round",
  );
});

test("a callee's entry, its parameters supplied or left out, binds and fails as V30 says", async () => {
  // Each value a call returns is said. A supplied argument is checked by the caller, a default by the entry: `h` 3
  // passes an integer check, "s" fails it (TSR058, V30 §11); a default is evaluated only for an argument left out.
  const entry = (parameter: string, call: string) =>
    `function f(${parameter}) {\n  return x\n}\nlet a = ${call}\nsay a, instant\nexit`;
  const rows: readonly (readonly [
    files: string | Files,
    globals: Readonly<Record<string, SerializableRuntimeValue>>,
    lines: readonly Expected[],
    end?: Readonly<Record<string, unknown>>,
  ])[] = [
    [entry("x", "f(h)"), { h: "s" }, [...says("s"), exit("exit")]],
    [entry("x: integer", "f(h)"), { h: 3 }, [...says("3"), exit("exit")]],
    [entry("x: integer", "f(h)"), { h: "s" }, [fault("TSR058", "store", "f(«h»)")]],
    [entry("x = 2", "f()"), { h: 3 }, [...says("2"), exit("exit")]],
    [entry("x: integer = h", "f()"), { h: 3 }, [...says("3"), exit("exit")]],
    [
      entry("x: integer = h", "f()"),
      { h: "s" },
      [fault("TSR058", "store", "x: integer = «h»"), stack(["f", "f()"])],
    ],
    // A host global of a parameter's name, supplied or bound by its default, fails at the parameter (TSR001, V30 §14).
    [
      "function f(x) {\n  return x\n}\nlet a = f(h)\nexit",
      { h: 3, x: 9 },
      [fault("TSR001", "declare", "f(«x»)"), stack(["f", "f(h)"])],
    ],
    [
      "function f(x = 2) {\n  return x\n}\nlet a = f()\nexit",
      { h: 3, x: 9 },
      [fault("TSR001", "declare", "x = 2"), stack(["f", "f()"])],
    ],
    // A file's top-level variable read, written or joined before its `let` is `TSR070`, never the host global of its
    // name, which stays as given (V30 §29); and after.
    [
      "function g {\n  return t\n}\nlet a = g()\nlet t = 1\nexit",
      { h: 3, t: 9 },
      [fault("TSR070", "read", "return «t»"), stack(["g", "g()"])],
    ],
    [
      "function g {\n  t = 2\n}\ng()\nlet t = 1\nexit",
      { h: 3, t: 9 },
      [fault("TSR070", "target", "«t» = 2"), stack(["g", "g()"])],
    ],
    [
      "function g {\n  t += [3]\n}\ng()\nlet t = [1]\nexit",
      { h: 3, t: { kind: "list", items: [1] } },
      [fault("TSR070", "read", "«t» += [3]"), stack(["g", "g()"])],
    ],
    [
      "let t = 1\nfunction g {\n  t = t + 1\n  return t\n}\nlet a = g()\nsay a, instant\nexit",
      { h: 3 },
      [...says("2"), exit("exit")],
    ],
    // A global function, which sees no file's top-level variables.
    [
      {
        "main.tease": "let a = twice(h)\nsay a, instant\nexit",
        "lib.tease": "global function twice(n) {\n  return n * 2\n}",
      },
      { h: 3 },
      [...says("6"), exit("exit")],
    ],
  ];
  for (const [files, globals, lines, end] of rows)
    assert.equal(
      await wrongRow({
        files,
        fresh: { ...FRESH, globals },
        declared: ["h"],
        lines,
        stores: { globals: end ?? globals },
        ways: ["-"],
      }),
      null,
      JSON.stringify([files, globals]),
    );
  // Past the call-depth limit (TSR047), the session's `maxCallDepth`, here 8: the first call's frame and seven of the
  // recursive one's stand at the fault.
  const deep = Array.from({ length: 7 }, () => ["r", "r(n + 1)"] as const);
  assert.equal(
    await wrongRow({
      files: "function r(n) {\n  return r(n + 1)\n}\nlet a = r(0)\nexit",
      fresh: { ...FRESH, maxCallDepth: 8 },
      lines: [fault("TSR047", "function", "r(n + 1)"), stack(["r", "r(0)"], ...deep)],
      ways: ["-"],
    }),
    null,
    "past maxCallDepth",
  );
});

// Stops in a parameter's default (`constructCode`'s default switch): `later()` waits, then gives 3.
const LATER = "function later {\n  wait 1 s\n  return 3\n}";
/** A wait of 1 s ending at `deadlineMs` inside `frames`, observed at its deadline. */
const inside = (
  deadlineMs: number,
  ...frames: readonly (readonly [string, string])[]
): Expected[] => [waited(deadlineMs)[0], stack(...frames), ...waited(deadlineMs).slice(1)];
const DEFAULTS: readonly (readonly [string, string, readonly Expected[]])[] = [
  [
    "left out and supplied",
    `${LATER}\nfunction echo(x = later()) {\n  return x\n}\nsay echo(), instant\nsay echo(5), instant`,
    [
      ...inside(1000, ["echo", "echo()"], ["later", "later()"]),
      ...says("3", "5"),
      exit("exit"),
      EMPTY,
    ],
  ],
  [
    "a call that waits under the default's call",
    `${LATER}\nfunction twice(x) {\n  return later() + x\n}\nfunction echo(x = twice(1)) {\n  return x\n}\nsay echo(), instant`,
    [
      ...inside(1000, ["echo", "echo()"], ["twice", "twice(1)"], ["later", "later()"]),
      ...says("4"),
      exit("exit"),
      EMPTY,
    ],
  ],
  [
    "an immediate default before one that waits, in a repeat",
    `${LATER}\nfunction pair(x = 1, y = later()) {\n  return x + y\n}\nrepeat 2 {\n  say pair(), instant\n  say pair(2), instant\n  say pair(4, 5), instant\n}`,
    [
      ...inside(1000, ["pair", "pair()"], ["later", "later()"]),
      ...says("4"),
      ...inside(2000, ["pair", "pair(2)"], ["later", "later()"]),
      ...says("5", "9"),
      ...inside(3000, ["pair", "pair()"], ["later", "later()"]),
      ...says("4"),
      ...inside(4000, ["pair", "pair(2)"], ["later", "later()"]),
      ...says("5", "9"),
      exit("exit"),
      EMPTY,
    ],
  ],
  // The second default resumes at its own case after the first has bound its slot.
  [
    "two defaults that both wait",
    "let c = 0\nfunction step {\n  wait 1 s\n  c = c + 1\n  return c\n}\nfunction f(x = step(), y = step()) {\n  return x * 10 + y\n}\nsay f(), instant\nsay f(y: 9), instant\nsay f(5, 6), instant",
    [
      ...inside(1000, ["f", "f()"], ["step", "x = «step()»"]),
      ...inside(2000, ["f", "f()"], ["step", "y = «step()»"]),
      ...says("12"),
      ...inside(3000, ["f", "f(y: 9)"], ["step", "x = «step()»"]),
      ...says("39", "56"),
      exit("exit"),
      EMPTY,
    ],
  ],
  // The default's value fails its type check after the stop, at the default (TSR058).
  [
    "a typed default that fails after its stop",
    "function bad {\n  wait 1 s\n  return h\n}\nfunction f(x: integer = bad()) {\n  return x\n}\nsay f(), instant",
    [
      ...inside(1000, ["f", "f()"], ["bad", "bad()"]),
      fault("TSR058", "store", "bad()"),
      stack(["f", "f()"]),
    ],
  ],
];

test("a parameter's default that waits runs only when its argument is left out, plain, restored at each stop and forked", async () => {
  for (const [name, source, lines] of DEFAULTS)
    assert.equal(
      await wrongRow({
        files: `${source}\nexit`,
        fresh: { ...FRESH, globals: { h: "text" } },
        lines,
        ways: ["-", "R", "A"],
      }),
      null,
      name,
    );
});

test("a store to a parameter keeps the callee's value across a wait, restored there", async () => {
  // Each callee stores into its parameter, waits, and returns it, but the typed store of "s", which fails its check
  // before the wait (TSR058); the caller says what it got, and the list it passed, which the callee's copy left as it
  // was (V30 §18).
  const after = (call: string, ...said: readonly string[]): Expected[] => [
    waited(1000)[0],
    stack(["f", call]),
    ...waited(1000).slice(1),
    ...says(...said),
    exit("exit"),
    EMPTY,
  ];
  const cases: readonly (readonly [
    string,
    string,
    string,
    SerializableRuntimeValue,
    readonly Expected[],
  ])[] = [
    ["x", "x = x + 1", "1", 3, after("f(1)", "2")],
    ["x: integer", "x = h", "1", 3, after("f(1)", "3")],
    ["x: integer", "x = h", "1", "s", [fault("TSR058", "store", "x = «h»"), stack(["f", "f(1)"])]],
    ["x", "x += [h]", "l", 3, after("f(l)", "[1, 3]", "[1]")],
  ];
  for (const [parameter, store, argument, h, lines] of cases) {
    const source = [
      `function f(${parameter}) {`,
      `  ${store}`,
      "  wait 1 s",
      "  return x",
      "}",
      ...(argument === "l" ? ["let l = [1]"] : []),
      `let a = f(${argument})`,
      "say a, instant",
      ...(argument === "l" ? ["say l, instant"] : []),
      "exit",
    ].join("\n");
    assert.equal(
      await wrongRow({ files: source, fresh: { ...FRESH, globals: { h } }, lines, ways: ["R"] }),
      null,
      `${source} (h ${String(h)})`,
    );
  }
});

test("2,000 calls, each with an argument, stay within the native bindings", () => {
  const calls = Array(2_000).fill("f(xs)").join("\n");
  const result = compileProject([
    { path: "main.tease", source: `let xs = [1]\nfunction f(x) {\n  return x\n}\n${calls}\nexit` },
  ]);
  assert.ok(moduleBindings(generateJavaScript(result.plan!).module).most <= NATIVE_BINDINGS);
});
