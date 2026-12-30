import assert from "node:assert/strict";
import { test } from "node:test";
import { parse } from "../../src/parser.js";
import { reach } from "../../src/type-inference/checker/reach.js";
import { Walk } from "../../src/type-inference/checker/walk.js";
import {
  BOOLEAN,
  LIST,
  ITEM,
  NULL,
  TEXT,
  WHOLE,
  UNKNOWN,
  brought,
  depthOf,
  join,
  listOf,
  part,
  same,
} from "../../src/type-inference/checker/values.js";

function graph(source: string) {
  const { program, diagnostics } = parse(source);
  assert.deepEqual(diagnostics, []);
  return reach({ files: [{ program, path: "main.tease" }], options: {} });
}

test("V30 §§7, 23, only the loop that must run hides the store before it", () => {
  const text = graph(`let count: integer | string | boolean = false
repeat 2 { count = 1 }
if "😀" < "\uE000" { count = false }
while askBoolean("Again?") { count = "many" }
repeat 0 { count = false }
say count, instant
exit`);
  const { main } = new Walk(text);
  const read = main.body.steps.find((step) => step.read?.name === "count")!;
  assert.ok(same(brought(main.value(read)), join(WHOLE, TEXT)));
});

test("V30 §§11, 14, a call can change a captured name and registration alone cannot", () => {
  const text = graph(`let score: integer | string | boolean = false
function reset { score = 1 }
function start { reset() }
showPermanentButton "More" { score = "more" }
say score, instant
start()
say score, instant
wait 1 s
say score, instant
exit`);
  const { main } = new Walk(text);
  const reads = main.body.steps.filter((step) => step.read?.name === "score");
  assert.equal(reads.length, 3);
  for (const [i, expected] of [BOOLEAN, WHOLE, join(WHOLE, TEXT)].entries())
    assert.ok(same(brought(main.value(reads[i]!)), expected), "read " + i);
});

test("ADR 0021 rule 1.3, a button can supply an item only after registration and a wait", () => {
  const { main } = new Walk(
    graph(`let xs = []
wait 1 s
let early = xs
showPermanentButton "Set" { xs = [1] }
let shown = xs
wait 1 s
let later = xs
exit`),
  );
  const reads = main.body.steps.filter((step) => step.read?.name === "xs");
  assert.deepEqual(
    reads.map((step) => brought(main.value(step))),
    [LIST, LIST, listOf(WHOLE, true)],
  );
});

test("ADR 0016 and ADR 0021 rule 1.10, a second button can run in the same wait", () => {
  const drain = 'showPermanentButton "Drain" { fuel = null }';
  const unlock = 'showPermanentButton "Unlock"';
  const both = `${unlock} { ${drain} }`;
  const maybe = join(WHOLE, NULL);
  for (const [before, after, expected] of [
    ["", "", WHOLE],
    [`if false { ${both} }`, "", WHOLE],
    [`${unlock} { if false { ${drain} } }`, "", WHOLE],
    ["", both, WHOLE],
    [drain, "", maybe],
    [`function arm { ${drain} }\narm()`, "", maybe],
    [both, "", maybe],
    [`function arm { ${drain} }\nfunction install { ${unlock} { arm() } }\ninstall()`, "", maybe],
  ] as const) {
    const source = `let fuel: integer? = 6
${before}
if fuel != null {
  say fuel + 1, instant
  wait 2 s
  say fuel + 2, instant
}
${after}
exit`;
    const { main } = new Walk(graph(source));
    const reads = main.body.steps.filter((step) => step.read?.name === "fuel");
    assert.equal(reads.length, 3, source);
    assert.ok(same(brought(main.value(reads[1]!)), WHOLE), source);
    assert.ok(same(brought(main.value(reads[2]!)), expected), source);
  }
});

test("ADR 0021 rule 1.11, the argument opens its own side and only an omission runs the default", () => {
  const text = graph(`function pickValue(v, other = 1) {
  if v == null { return other } else { return v }
}
say pickValue(null), instant
say pickValue("yes", 2), instant
exit`);
  const { main } = new Walk(text);
  const results = main.body.calls.map((call) => {
    const frame = main.targets.get(call)!;
    const fallback = frame.body.steps.find((step) => step.omission === 1)!;
    return [fallback, ...frame.body.returns].map((step) => frame.runs(step).kind === "somebody");
  });
  assert.deepEqual(results, [
    [true, true, false],
    [false, false, true],
  ]);
});

test("ADR 0033 §§1, 3, a recursive call waits for a preceding helper's store", () => {
  for (const [value, expected] of [
    ["null", NULL],
    ["3", WHOLE],
  ] as const) {
    const text = graph(`let a: integer? = 5
function turn(x) {
  if askBoolean("Again?") { return turn(x) }
  return x
}
function setValue { a = ${value} }
setValue()
a = turn(a)
say a + 1, instant
exit`);
    const { main } = new Walk(text);
    const read = main.body.steps.findLast((step) => step.read?.name === "a")!;
    assert.ok(same(brought(main.value(read)), expected), value);
  }
});

function finalBoxes(source: string) {
  const { main } = new Walk(
    graph(`${source}
say boxes, instant
exit`),
  );
  const read = main.body.steps.findLast((step) => step.read?.name === "boxes")!;
  return brought(main.value(read));
}

test("ADR 0021 rule 1.1, a growing list keeps the entering levels and exactly one more", () => {
  for (const [source, levels] of [
    ["let boxes = []\nrepeat 3 { boxes = [[boxes]] }", 2],
    ["let boxes = [[]]\nrepeat 3 { boxes = [[boxes]] }", 3],
    ["let boxes: list = []\nrepeat 3 { boxes = [boxes] }", 2],
    [
      `function tree(n) {
  if n < 1 { return [] }
  return [tree(n - 1)]
}
let boxes = tree(3)`,
      2,
    ],
  ] as const) {
    const value = finalBoxes(source);
    assert.equal(depthOf(value), levels, source);
    let at = value;
    for (let i = 0; i < levels; i++) at = part(at, ITEM);
    assert.ok(same(at, UNKNOWN), source);
  }
  const exact = finalBoxes("let boxes = [[1]]\nrepeat 3 { boxes = [boxes][0] }");
  assert.ok(same(part(part(exact)), WHOLE));
});
