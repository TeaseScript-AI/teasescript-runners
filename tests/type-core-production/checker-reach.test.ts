import assert from "node:assert/strict";
import { test } from "node:test";
import { parse } from "../../src/parser.js";
import { reach } from "../../src/type-inference/checker/reach.js";
import { NotTaken } from "../../src/type-inference/checker/graph.js";
import { Walk } from "../../src/type-inference/checker/walk.js";
import { NONE, WHOLE, part } from "../../src/type-inference/checker/values.js";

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
  const read = text.bodies[0]!.steps.find((step) => step.read);
  assert.ok(read?.read);
  assert.deepEqual(
    text
      .sources(read, read.read)
      .map((step) => step.node.span.start.line + 1)
      .sort(),
    [2, 4],
  );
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
  const reads = text.bodies[0]!.steps.filter((step) => step.read);
  assert.deepEqual(
    reads.map((read) => text.sources(read, read.read!).map((step) => step.node.kind)),
    [["letStatement"], ["callExpression"], ["waitStatement"]],
  );
  assert.equal(text.bodies[1]!.live, true);
  assert.equal(text.bodies[2]!.waits, false);
});

test("ADR 0021 rule 1.3, a later button can give an empty list its item type only across a wait", () => {
  const { main } = new Walk(
    graph(`let xs = []
let before = xs
wait 1 s
let after = xs
showPermanentButton "Set" { xs = [1] }
exit`),
  );
  const copies = main.body.steps.filter((step) => step.read?.name === "xs");
  assert.deepEqual(
    copies.map((step) => part(main.value(step))),
    [NONE, WHOLE],
  );
});

test("V30 §§10, 23, a form outside the thread is named where it stands", () => {
  assert.throws(
    () => graph("let n = 0\nrepeat 2 { break }\nexit"),
    (error) =>
      error instanceof NotTaken && error.span.start.line === 1 && error.message.includes("break"),
  );
});
