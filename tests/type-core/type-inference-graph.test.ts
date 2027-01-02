import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import test from "node:test";

import { compareProjectPaths } from "../../src/project-paths.js";
import { collectGraph } from "../../src/type-inference/collector.js";
import type { ConstraintGraph } from "../../src/type-inference/graph.js";
import { graphText, referencesExist, request } from "../helpers/type-core/type-inference-graph.js";

function collect(source: string): {
  readonly graph: ConstraintGraph;
  readonly lines: readonly string[];
} {
  const made = request([{ path: "main.tease", source }]);
  assert.notEqual(made, null, "the source parses and its names resolve");
  const graph = collectGraph(made!);
  return { graph, lines: graphText(graph).split("\n") };
}

/** Asserts that one line of the dump matches, with `#N` ids left open by the pattern. */
function expectLine(lines: readonly string[], pattern: RegExp): void {
  assert.ok(
    lines.some((line) => pattern.test(line)),
    `a line matching ${pattern} among:\n${lines.join("\n")}`,
  );
}

function rejectLine(lines: readonly string[], pattern: RegExp): void {
  assert.ok(
    !lines.some((line) => pattern.test(line)),
    `no line matching ${pattern} among:\n${lines.join("\n")}`,
  );
}

test("an empty literal's cell is bottom and a load without a declaration is a plain view", () => {
  const { lines } = collect('let xs = []\nsave 1 as "k"\nlet v = load("k", default: null)\nexit');
  // The literal owns its cell; nothing stores into it, so the solver sees no evidence, not dynamic data.
  expectLine(lines, /^has @\d+#\d+ list<ref list@\d+\[\]#\d+> @0:9-11 operand in file 0$/);
  rejectLine(lines, /^store .* -> list@\d+\[\]#\d+ /);
  expectLine(lines, /^store @\d+#\d+ -> xs#\d+ initializer @0:9-11 initializer in file 0$/);
  // A load without a receiving declaration has a view without a written type; its default is its own operand.
  expectLine(
    lines,
    /^load "k" view load@\d+#\d+ default @\d+#\d+ -> @\d+#\d+ @0:\d+-\d+ load in file 0$/,
  );
  expectLine(lines, /^save @\d+#\d+ as "k" /);
});

test("a declared receiver reaches the load, and an annotated union fits a literal store", () => {
  const { lines } = collect(
    [
      'let a: integer = load("k", default: 1)',
      'let xs: list[integer | string] = [1, "a"]',
      'let b: string = ""',
      'b = load("k", default: "x")',
      "exit",
    ].join("\n"),
  );
  expectLine(lines, /^load "k" view load@\d+#\d+ as integer default @\d+#\d+ -> @\d+#\d+ /);
  expectLine(lines, /^load "k" view load@\d+#\d+ as string default @\d+#\d+ -> @\d+#\d+ /);
  expectLine(lines, /^xs#\d+: let xs: list<\(integer \| string\)> /);
  // The literal's members store into its own cell; the literal stores into the written place; nothing is a conflict yet.
  expectLine(lines, /^store @\d+#\d+ -> list@\d+\[\]#\d+ element @0:\d+-\d+ element in file 0$/);
});

test("element and property reads are held projections; stores through them mutate the root", () => {
  const { lines } = collect(
    ["let a = [[]]", "a[0].add(1)", "let o = { x: 1 }", "o.y.z = 2", "let c = a[0]", "exit"].join(
      "\n",
    ),
  );
  // `a[0]` is a target of the occurrence of `a`, and the add projects its element from that target.
  expectLine(lines, /^project @\d+#\d+\[index\] -> @\d+#\d+ @0:13-17 read in file 0$/);
  expectLine(lines, /^project @\d+#\d+\[element\] -> @13\[\]#\d+ @0:13-24 element in file 0$/);
  expectLine(lines, /^store @\d+#\d+ -> @13\[\]#\d+ element @0:22-23 element in file 0$/);
  expectLine(lines, /^mutate a#\d+ at 0:13-24 /);
  // A nested property store projects twice and mutates `o`.
  expectLine(lines, /^project @\d+#\d+\.y -> @\d+#\d+ @0:\d+-\d+ read in file 0$/);
  expectLine(lines, /^project @\d+#\d+\.z -> @\d+#\d+ @0:\d+-\d+ assignment in file 0$/);
  expectLine(lines, /^mutate o#\d+ /);
  // The copy of `a[0]` happens at the initializer, not at the read.
  expectLine(lines, /^store @\d+#\d+ -> c#\d+ initializer /);
  rejectLine(lines, /^copy /);
});

test("compound assignments read the place first; `x = x otherwise d` is a fallback of the read", () => {
  const { lines } = collect("let n = 1\nn += 2\nlet v = null\nv = v otherwise 0\nexit");
  expectLine(lines, /^read n#\d+ -> @10#\d+ at 0:10-11 /);
  expectLine(
    lines,
    /^operation operator\.\+\(@10#\d+, @15#\d+\) -> @10#\d+ @0:10-16 compound assignment in file 0$/,
  );
  expectLine(lines, /^store @10#\d+ -> n#\d+ compound /);
  expectLine(lines, /^assign @10#\d+ -> n#\d+ at 0:10-16 /);
  expectLine(lines, /^fallback @34#\d+ otherwise @46#\d+ -> @34#\d+ /);
  expectLine(lines, /^store @34#\d+ -> v#\d+ assignment /);
});

test("functions have parameter and result places, defaults, body stores, returns and an exit", () => {
  const source = [
    "function f(a, b: integer, c = 1) {",
    "  c = c * 1.5",
    "  if a { return b }",
    "  return c",
    "}",
    "say f(true, 2)",
    "exit",
  ].join("\n");
  const { graph, lines } = collect(source);
  assert.equal(graph.functions.length, 1);
  expectLine(lines, /^f\.b#\d+: parameter 1 b of fn#0: integer /);
  expectLine(
    lines,
    /^store @\d+#\d+ -> f\.c#\d+ parameter default @0:30-31 parameter default in fn#0$/,
  );
  // The body's store into the parameter is an ordinary assignment; a call's argument is never a store.
  expectLine(lines, /^store @\d+#\d+ -> f\.c#\d+ assignment @0:41-48 assignment in fn#0$/);
  expectLine(lines, /^call fn#0\(@\d+#\d+, @\d+#\d+\) -> @\d+#\d+ @0:86-96 call in file 0$/);
  rejectLine(lines, /^store .* -> f\.a#\d+ /);
  expectLine(lines, /^return @\d+#\d+ from fn#0 @0:58-66 return in fn#0$/);
  expectLine(lines, /^exit fn#0 @0:33-81 return in fn#0$/);
});

test("loops copy the iteration value, addAll stores elements, and get keeps its default off the receiver", () => {
  const { lines } = collect(
    [
      "let xs = [1, 2]",
      "for item in xs { say item }",
      'let d = dict{"a": 1}',
      "for key, value in d { say key }",
      "xs.addAll([3])",
      "let g = xs.get(0, default: 9)",
      "exit",
    ].join("\n"),
  );
  expectLine(lines, /^project @\d+#\d+\[iteration\] -> item's source#\d+ /);
  expectLine(lines, /^store item's source#\d+ -> item#\d+ loop variable /);
  expectLine(lines, /^project @\d+#\d+\[entry\] -> value's source#\d+ /);
  expectLine(lines, /^store @\d+#\d+ -> xs\[\]#\d+ elements /);
  expectLine(lines, /^get @\d+#\d+\[@\d+#\d+\] default @\d+#\d+ -> @\d+#\d+ /);
  // Q2: the default does not flow into the receiver's cell.
  rejectLine(lines, /^store @139#\d+ /);
});

test("speaker stores name the speaker, stores through a parameter project, and the player profile copy seeds the player", () => {
  const { lines } = collect(
    [
      "speaker vera {",
      '  mood: "calm"',
      "}",
      'vera.mood = "glad"',
      'function cheer(who) { who.mood = "x" }',
      "player.copyFrom(playerProfile)",
      "say vera.mood",
      "exit",
    ].join("\n"),
  );
  expectLine(lines, /^speaker store vera\.mood <- @\d+#\d+ @0:23-29 start value in start$/);
  expectLine(lines, /^speaker store vera\.mood <- @\d+#\d+ @0:44-50 assignment in file 0$/);
  expectLine(lines, /^speaker read vera\.mood -> @\d+#\d+ /);
  // Through a parameter the store is a projection; the solver decides whether the owner may be a speaker.
  expectLine(lines, /^project @\d+#\d+\.mood -> @\d+#\d+ @0:\d+-\d+ assignment in fn#0$/);
  expectLine(lines, /^mutate cheer\.who#\d+ /);
  expectLine(
    lines,
    /^speaker store player\.firstName <- player\.firstName#\d+ @0:\d+-\d+ start value in start$/,
  );
  expectLine(
    lines,
    /^speaker store player\.petNames <- player\.petNames#\d+ @0:\d+-\d+ assignment in file 0$/,
  );
  expectLine(lines, /^has player\.petNames#\d+ list<string> /);
});

test("a choice ask and an askImage carry the evidence their result rules read, and handlers are regions of their own", () => {
  const { graph, lines } = collect(
    [
      'let answer = askChoice back: "Back", "Lines"',
      'let picture = askImage("Picture", allowSkip: false)',
      'let several = askChoices rope: "Rope", "Lines", prefill: ["rope"]',
      'let t = timer async 5 s { say "done" }',
      'let m = playAudio async "a.mp3" { say m.volume }',
      "exit",
    ].join("\n"),
  );
  // A label written before `:` is evidence, not source: the option's expression is the operand, and the label
  // is what the button returns.
  rejectLine(lines, /^read .* -> @23#\d+ /);
  expectLine(
    lines,
    /^operation interaction\.choice\(@29#\d+, @37#\d+\) -> @\d+#\d+ \{"kind":"choice","options":\[\{"label":"string","content":\{"kind":"other"\}\},\{"label":null,"content":\{"kind":"other"\}\}\]\} /,
  );
  expectLine(
    lines,
    /^operation interaction\.askImage\(@\d+#\d+, allowSkip: @\d+#\d+\) -> @\d+#\d+ \{"kind":"image","skippable":false\} @/,
  );
  expectLine(
    lines,
    /^operation interaction\.choices\(@\d+#\d+, @\d+#\d+, prefill: @\d+#\d+\) -> @\d+#\d+ \{"kind":"choice","options":\[\{"label":"string","content":\{"kind":"other"\}\},\{"label":null,"content":\{"kind":"other"\}\}\]\} /,
  );
  expectLine(lines, /^operation timer\.short\(@\d+#\d+\) -> @\d+#\d+ @/);
  expectLine(lines, /^operation media\.audio\(@\d+#\d+\) -> @\d+#\d+ @/);
  assert.deepEqual(
    graph.handlers.map((handler) => ({ created: handler.created, selfHandle: handler.selfHandle })),
    [
      { created: { kind: "file", file: 0 }, selfHandle: null },
      { created: { kind: "file", file: 0 }, selfHandle: "m" },
    ],
  );
  // The media block reads its own handle, bound as a media value inside the block's region.
  expectLine(lines, /^has m#\d+ media @0:\d+-\d+ initializer in handler#1$/);
  expectLine(lines, /^read m#\d+ -> @\d+#\d+ at 0:\d+-\d+ @0:\d+-\d+ read in handler#1$/);
  expectLine(lines, /^project @\d+#\d+\.volume -> @\d+#\d+ @0:\d+-\d+ read in handler#1$/);
  // That read resolves to the block's own handle, which has no declaration site, not to the outer `let m`.
  const reads = graph.constraints.filter((constraint) => constraint.kind === "read");
  const inside = reads.find((constraint) => constraint.region.kind === "handler");
  assert.ok(inside !== undefined && inside.kind === "read");
  const self = graph.places[inside.binding]!;
  const outer = graph.places.find(
    (place) => place.kind.kind === "binding" && place.kind.name === "m" && place.site !== null,
  );
  assert.equal(self.kind.kind === "binding" && self.kind.name === "m" && self.site, null);
  assert.ok(outer !== undefined && outer.id !== self.id);
});

test("reads of unwritten variables link to their initializers; host globals and unknown callees are dynamic", () => {
  const made = request(
    [
      {
        path: "main.tease",
        source: "let d = 1\nsay d\nlet w = 2\nw = 3\nsay w\nsay unknownHost\nexit",
      },
    ],
    ["unknownHost"],
  );
  assert.notEqual(made, null);
  const graph = collectGraph(made!);
  const lines = graphText(graph).split("\n");
  expectLine(lines, /^known @\d+#\d+ from 0:8-9 @0:14-15 read in file 0$/);
  rejectLine(lines, /^known .* @0:\d+-\d+ read in file 0$.*w/);
  assert.equal(lines.filter((line) => line.startsWith("known ")).length, 1);
  expectLine(lines, /^unknownHost#\d+: host unknownHost$/);
  expectLine(lines, /^read unknownHost#\d+ -> @\d+#\d+ /);
});

test("a long operator chain and deep nesting collect without native recursion", () => {
  const chain = `let x = ${Array.from({ length: 4000 }, () => "1").join(" + ")}\nexit`;
  const operators = collect(chain).graph.constraints.filter(
    (constraint) => constraint.kind === "operation" && constraint.contract.family === "operator",
  );
  assert.equal(operators.length, 3999);
  const nested = `let y = ${"[".repeat(2000)}1${"]".repeat(2000)}\nexit`;
  const cells = collect(nested).graph.places.filter((place) => place.kind.kind === "cell");
  assert.equal(cells.length, 2000);
  // A receiver that is a long property path: one held projection per access, then the element the call adds to.
  const made = request(
    [{ path: "main.tease", source: `hostValue${".x".repeat(16000)}.add(1)\nexit` }],
    ["hostValue"],
  );
  assert.notEqual(made, null);
  const projections = collectGraph(made!).constraints.filter(
    (constraint) => constraint.kind === "project",
  );
  assert.equal(projections.filter((constraint) => constraint.step === "element").length, 1);
  assert.equal(
    projections.filter(
      (constraint) => typeof constraint.step === "object" && constraint.step.property === "x",
    ).length,
    16000,
  );
  // Written annotations as deep as they are written, through collection, the dump and the reference check.
  for (const [annotation, written] of [
    [
      `${"list[".repeat(16000)}integer${"]".repeat(16000)}`,
      `${"list<".repeat(16000)}integer${">".repeat(16000)}`,
    ],
    [`integer${"?".repeat(16000)}`, `${"(".repeat(16000)}integer${" | null)".repeat(16000)}`],
    [
      `${"(".repeat(4000)}integer${" | string)".repeat(4000)}`,
      `${"(".repeat(4000)}integer${" | string)".repeat(4000)}`,
    ],
  ]) {
    const deep = request(
      [{ path: "main.tease", source: `let x: ${annotation} = hostValue\nexit` }],
      ["hostValue"],
    );
    assert.notEqual(deep, null);
    const graph = collectGraph(deep!);
    assert.ok(referencesExist(graph));
    const lines = graphText(graph).split("\n");
    assert.ok(lines.some((line) => line.includes(`: let x: ${written} @`)));
  }
});

test("only a default that runs when it is needed moves last; other named arguments keep their written order", () => {
  const made = request(
    [
      {
        path: "main.tease",
        source: [
          'let t = "t"',
          "let a = 1",
          "let b = 2",
          "let k = 0",
          "let xs = [1]",
          "hostFn(default: a, other: b)",
          "let opened = decryptText(t, default: a, key: b)",
          "let got = xs.get(k, default: a)",
          "exit",
        ].join("\n"),
      },
    ],
    [],
    ["hostFn"],
  );
  assert.notEqual(made, null);
  const graph = collectGraph(made!);
  const reads = graph.constraints
    .filter((constraint) => constraint.kind === "read")
    .map((constraint) => {
      const binding = graph.places[constraint.binding]!.kind;
      return binding.kind === "binding" ? binding.name : "?";
    });
  // `hostFn` takes its arguments as written; `decryptText` runs its `default:` after `key:`; `get` after the key.
  assert.deepEqual(reads, ["a", "b", "t", "b", "a", "xs", "k", "a"]);
  const names = graph.constraints
    .filter((constraint) => constraint.kind === "operation" && constraint.named.length > 0)
    .map((constraint) =>
      constraint.kind === "operation" ? constraint.named.map((entry) => entry.name) : [],
    );
  assert.deepEqual(names, [
    ["default", "other"],
    ["key", "default"],
  ]);
});

test("the dump of a small source is deterministic and complete", () => {
  const source = "let x = 1\nx = x + 1\nexit";
  const first = collect(source);
  const second = collect(source);
  assert.equal(first.lines.join("\n"), second.lines.join("\n"));
  assert.deepEqual(first.lines, [
    "@8#0: value numberLiteral @0:8-9",
    "x#1: let x @0:0-9",
    "@14#2: value identifier @0:14-15",
    "@18#3: value numberLiteral @0:18-19",
    "@14#4: value binaryExpression @0:14-19",
    "has @8#0 integer @0:8-9 operand in file 0",
    "store @8#0 -> x#1 initializer @0:8-9 initializer in file 0",
    "read x#1 -> @14#2 at 0:14-15 @0:14-15 read in file 0",
    "has @18#3 integer @0:18-19 operand in file 0",
    "operation operator.+(@14#2, @18#3) -> @14#4 @0:14-19 operand in file 0",
    "store @14#4 -> x#1 assignment @0:14-19 assignment in file 0",
    "assign @14#4 -> x#1 at 0:10-19 @0:10-19 assignment in file 0",
  ]);
});

/** Every `.tease` project and file under `tests/fixtures` and `examples`: a folder with a `main.tease` is one project. */
function repositorySources(): readonly {
  readonly id: string;
  readonly files: readonly { readonly path: string; readonly source: string }[];
}[] {
  const found: { id: string; files: { path: string; source: string }[] }[] = [];
  const visit = (directory: string): void => {
    const entries = readdirSync(directory).sort();
    if (entries.includes("main.tease")) {
      const files: { path: string; source: string }[] = [];
      const walk = (inner: string): void => {
        for (const entry of readdirSync(inner).sort()) {
          const path = join(inner, entry);
          if (statSync(path).isDirectory()) walk(path);
          else if (entry.endsWith(".tease"))
            files.push({ path: relative(directory, path), source: readFileSync(path, "utf8") });
        }
      };
      walk(directory);
      files.sort((left, right) => compareProjectPaths(left.path, right.path));
      found.push({ id: directory, files });
      return;
    }
    for (const entry of entries) {
      const path = join(directory, entry);
      if (statSync(path).isDirectory()) visit(path);
      else if (entry.endsWith(".tease"))
        found.push({
          id: path,
          files: [{ path: "main.tease", source: readFileSync(path, "utf8") }],
        });
    }
  };
  for (const root of ["tests/fixtures", "examples"]) visit(root);
  return found;
}

/** Sources beside the repository's for constructs the fixtures and examples lack. */
const EXTRA_SOURCES: readonly {
  readonly id: string;
  readonly files: readonly { readonly path: string; readonly source: string }[];
}[] = [
  {
    id: "a media block's own handle",
    files: [
      {
        path: "main.tease",
        source: 'let m = playAudio async "a.mp3" { say m.volume }\nsay m.volume\nexit',
      },
    ],
  },
  {
    id: "compound targets in loops",
    files: [{ path: "main.tease", source: "let n = 1\nn += 1\nfor i in 1..3 { n += i }\nexit" }],
  },
];

test("the collector's graph names only what it holds, and collecting again gives it, on every fixture and example that parses and resolves", () => {
  let collected = 0;
  for (const { id, files } of [...repositorySources(), ...EXTRA_SOURCES]) {
    const made = request(files);
    if (made === null) continue;
    const graph = collectGraph(made);
    // Structure: every place and function a constraint names exists, and collecting again gives the same graph.
    assert.ok(referencesExist(graph), `the references of ${id}`);
    assert.equal(
      graphText(collectGraph(made)),
      graphText(graph),
      `the dump of ${id} is deterministic`,
    );
    collected += 1;
  }
  assert.ok(collected >= 15, `${collected} sources collected`);
});
