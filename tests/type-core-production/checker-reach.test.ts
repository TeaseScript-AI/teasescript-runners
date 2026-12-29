import assert from "node:assert/strict";
import { test } from "node:test";
import { parse } from "../../src/parser.js";
import { reach } from "../../src/type-inference/checker/reach.js";
import { Flow } from "../../src/type-inference/checker/flow.js";
import { Effects } from "../../src/type-inference/checker/effects.js";
import { runs } from "../../src/type-inference/checker/runs.js";
import { Walk, valueAt } from "../../src/type-inference/checker/walk.js";
import {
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
  waiting,
  type Value,
} from "../../src/type-inference/checker/values.js";

function graph(source: string) {
  const { program, diagnostics } = parse(source);
  assert.deepEqual(diagnostics, []);
  return reach({ files: [{ program, path: "main.tease" }], options: {} });
}

test("V30 §§7, 23, only the loop that must run hides the store before it", () => {
  const text = graph(`let count = 0
repeat 2 { count = 1 }
if "😀" < "\uE000" { count = 2 }
while askBoolean("Again?") { count = 3 }
say count, instant
exit`);
  const root = text.bodies[0]!;
  const read = root.steps.find((step) => step.read);
  assert.ok(read?.read);
  const flow = new Flow(text, runs(root));
  const feeds = new Set([flow.before(read, read.read)]);
  const lines = new Set<number>();
  for (const feed of feeds) {
    if (feed.at.write === read.read) lines.add(feed.at.node.span.start.line + 1);
    else for (const previous of feed.from) feeds.add(previous);
  }
  assert.deepEqual(lines, new Set([2, 4]));
});

test("V30 §§11, 14, a call can change a captured name and registration alone cannot", () => {
  const text = graph(`let score = 0
function reset { score = 1 }
function start { reset() }
showPermanentButton "More" { score = 2 }
say score, instant
start()
say score, instant
wait 1 s
say score, instant
exit`);
  const root = text.bodies[0]!;
  const effects = new Effects(text);
  const flow = new Flow(text, runs(root), (s, v) => effects.changes(s, v));
  const reads = root.steps.filter((step) => step.read);
  assert.deepEqual(
    reads.map((read) => flow.before(read, read.read!).at.node.kind),
    ["letStatement", "callExpression", "waitStatement"],
  );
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

test("ADR 0021 rule 1.11, a test of a parameter waits for its argument, then uses its kind", () => {
  const text = graph(`function pickValue(v, other = 1) {
  if v == null { return other } else { return v }
}
say pickValue(1), instant
exit`);
  const body = text.functions.get("pickValue")!;
  const paths = body.steps.filter((s) => s.test);
  const sides = (value: Value) => paths.map(runs(body, "live", [value]));
  assert.deepEqual(sides(waiting(7)), [
    { kind: "pending", on: [7] },
    { kind: "pending", on: [7] },
  ]);
  const live = { kind: "somebody", reason: "live" },
    excluded = { kind: "nobody", reason: "kind" };
  assert.deepEqual(sides(TEXT), [excluded, live]);
  assert.deepEqual(sides(NULL), [live, excluded]);
  assert.deepEqual(sides(join(NULL, TEXT)), [live, live]);
  const fallback = body.steps.find((step) => step.omission === 1)!;
  assert.deepEqual(runs(body, "live", [WHOLE, WHOLE])(fallback), {
    kind: "nobody",
    reason: "supplied",
  });
  assert.deepEqual(runs(body, "declaration")(fallback), {
    kind: "somebody",
    reason: "declaration",
  });
});

function finalBoxes(source: string) {
  const { main } = new Walk(
    graph(`${source}
say boxes, instant
exit`),
  );
  const read = main.body.steps.findLast((step) => step.read?.name === "boxes")!;
  return brought(valueAt(main, read.expression!)!);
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
