import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileSource } from "../../../src/compiler.js";
import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import { freshPlay, playContinued, playValid } from "../../helpers/runtime/emitted-play.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

test("reports parser and semantic source diagnostics through the package root", () => {
  const parserFailure = compileSource("let = 1");
  assert.equal(parserFailure.plan, null);
  assert.equal(parserFailure.parserDiagnostics[0]?.code, "TSP013");
  assert.deepEqual(
    [
      parserFailure.parserDiagnostics[0]?.span.start.offset,
      parserFailure.parserDiagnostics[0]?.span.end.offset,
    ],
    [4, 4],
  );

  const semanticFailure = compileSource("say unknownName");
  assert.equal(semanticFailure.plan, null);
  assert.equal(semanticFailure.semanticDiagnostics[0]?.code, "TSV002");
  assert.deepEqual(
    [
      semanticFailure.semanticDiagnostics[0]?.span.start.offset,
      semanticFailure.semanticDiagnostics[0]?.span.end.offset,
    ],
    [4, 15],
  );
});

test("executes source output, speaker provenance, collection copies, and control flow", () => {
  const source = [
    "speaker vera {}",
    "speaker vera",
    "let source = [1, 2]",
    "let copy = source",
    "copy[0] = 9",
    'let values = set["first", "second", "first"]',
    "let total = 0",
    "for value in 1..=3 { if value == 2 { continue }\ntotal = total + value }",
    'say "Total ${total}: ${values.first}"',
    "say source[0]",
    'say as vera "Override"',
    "exit",
  ].join("\n");

  const result = playValid(source, { seed: 7 });
  assert.equal(result.status, "halted");
  assert.deepEqual(
    result.events
      .filter((event) => event.kind === "say")
      .map((event) => [event.text, event.speaker?.identifier, event.speaker?.displayName]),
    [
      ["Total 4: first", "vera", "vera"],
      ["1", "vera", "vera"],
      ["Override", "vera", "vera"],
    ],
  );
  assert.deepEqual(
    result.events.filter((event) => event.kind === "developerWarning").map((event) => event.code),
    ["TSW001"],
  );
  assert.equal(rootBinding(result.session.inspectState().chain[0]?.bindings ?? [], "total"), 4);
});

test("a speaker property continued after ':' runs like the single-line property", () => {
  const speakers = [
    'speaker vera { displayName: "Vera" }',
    'speaker vera {\n    displayName:\n        "Vera"\n}',
  ];
  for (const declaration of speakers) {
    const source = `${declaration}\nsay as vera "Hi"\nexit`;
    const result = playValid(source, { seed: 7 });
    assert.equal(result.status, "halted");
    assert.deepEqual(
      result.events
        .filter((event) => event.kind === "say")
        .map((event) => [event.text, event.speaker?.identifier, event.speaker?.displayName]),
      [["Hi", "vera", "Vera"]],
    );
  }
});

test("executes explicit block newlines, dedent, escapes, and interpolation without text loss", () => {
  const source = [
    'let name = "Ada"',
    'say """',
    "  One.",
    "   ",
    "    Two.",
    '"""',
    'say """',
    "  Before\\t ${name}",
    "    After\\nnext",
    '"""',
    'say "Escaped:\\t and explicit\\nnext"',
    "exit",
  ].join("\n");

  const result = playValid(source);
  assert.deepEqual(result.said, [
    "One.\n\n  Two.",
    "Before\t Ada\n  After\nnext",
    "Escaped:\t and explicit\nnext",
  ]);
});

test("keeps contextual say skip words available as ordinary identifier expressions", () => {
  const source = [
    "speaker vera {}",
    'let skippable = ["indexed"]',
    'let unskippable = ["unindexed"]',
    "say skippable",
    "say skippable[0]",
    "say unskippable[0]",
    "say skippable[0], instant",
    "say as vera skippable[0]",
    "exit",
  ].join("\n");

  const result = playValid(source);
  assert.deepEqual(result.said, ['["indexed"]', "indexed", "unindexed", "indexed", "indexed"]);
  assert.equal(result.status, "halted");
});

test("keeps contextual say skip words available as call expressions", () => {
  const source = [
    'function skippable(value) { return "called" }',
    'function unskippable(value) { return "also called" }',
    'say skippable("ok"), instant',
    'say unskippable("ok"), instant',
    "exit",
  ].join("\n");

  const result = playValid(source);
  assert.deepEqual(result.said, ["called", "also called"]);
  assert.equal(result.status, "halted");
});

test("preserves function evaluation, deterministic random output, and save resume equivalence", async () => {
  const source = [
    "let order = []",
    "function mark(value) { order.add(value)\nreturn value }",
    "function add(left, right = left) { return left + right }",
    "say add(mark(2))",
    "say random()",
    "wait 1 ms",
    'say "${order[0]}:${randomInteger(1..=6)}"',
    "exit",
  ].join("\n");
  const seed = 0x2468_ace1;
  const result = await playContinued(source, {
    scenarioName: "public source conformance function and RNG scenario",
    seed,
  });

  assert.equal(result.said.length, 3);
  const [sum, unit, ordered] = result.said;
  assert.equal(sum, "4");
  assert.ok(Number(unit) >= 0 && Number(unit) < 1, unit);
  assert.match(ordered!, /^2:[1-6]$/);
  // Each draw advanced the session RNG, so the resume comparisons covered its state before and after the wait.
  const { session } = await freshPlay(source, { seed });
  const atWait = playValid(source, { seed }).session.inspectState().state.rng;
  assert.notDeepEqual(atWait, session.inspectState().state.rng);
  assert.notDeepEqual(result.session.inspectState().state.rng, atWait);
});

test("resumes a blocking wait through a save and the time observation", async () => {
  const { session, restore } = await freshPlay('wait 1 ms\nsay "done"\nexit');
  const pending = session.run();
  assert.equal(session.view().status, "waiting");
  assert.deepEqual(
    pending.events.map((event) => event.kind),
    ["actionRequested"],
  );

  const restored = restore(session.exportSave());
  assert.deepEqual(restored.observeTime(1).events, session.observeTime(1).events);
  const resumed = restored.run().events;
  assert.deepEqual(resumed, session.run().events);
  assert.deepEqual(restored.inspectState(), session.inspectState());
  assert.deepEqual(
    resumed.map((event) => [event.kind, event.kind === "say" ? event.text : null]),
    [
      ["say", "done"],
      ["exit", null],
    ],
  );
  assert.equal(restored.view().status, "halted");
});

function rootBinding(
  bindings: readonly { readonly name: string; readonly value: SerializableRuntimeValue }[],
  name: string,
): SerializableRuntimeValue | undefined {
  return bindings.find((binding) => binding.name === name)?.value;
}
