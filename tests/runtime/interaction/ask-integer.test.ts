import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileSource } from "../../../src/compiler.js";
import { validateInstructionPlan } from "../../../src/plan/validation.js";
import type { PlayTrace } from "../../helpers/expected-play/trace.js";
import { eventsOf } from "../entries/hand-written.js";
import {
  answer,
  played,
  RUN,
  said,
  started,
  submitted,
  uiAt,
  unchanged,
  variable,
} from "./interaction-play.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

/** The answer `text` to the open whole-number field. */
const NUMBER = (text: string) => answer("number", submitted(text));

/** The answers `trace` put in the transcript. */
function answered(trace: PlayTrace): readonly unknown[] {
  return eventsOf(trace).flatMap((event) =>
    event.kind === "playerTranscript" ? [event.text] : [],
  );
}

test("askInteger returns a whole number as an integer and shows it as the player's answer", async () => {
  for (const { text, value } of [
    { text: "12", value: 12 },
    { text: " -7 ", value: -7 },
    { text: "+3", value: 3 },
    { text: "-0", value: 0 },
    { text: "9007199254740991", value: Number.MAX_SAFE_INTEGER },
  ]) {
    const trace = await played(
      'let count = askInteger "How many?", hint: "A whole number"\nlet doubled: integer = count * 2\nexit',
      [RUN, NUMBER(text), RUN],
    );
    // EVIDENCE: invariant: a pending number field's projected UI holds its hint and its whole-number flag.
    const ui = uiAt(trace, 0) as { kind: string; hint: string; integer: boolean };
    assert.deepEqual([ui.kind, ui.hint, ui.integer], ["number", "A whole number", true]);
    assert.equal(trace.ending, "halted", text);
    assert.equal(variable(trace, "count"), value, text);
    assert.deepEqual(answered(trace), [text.trim()]);
  }
});

test("askInteger asks again for anything but a whole number", async () => {
  const refused = [
    "2.5",
    "2.0",
    "1e3",
    "ten",
    "",
    "   ",
    "1 2",
    "7\n8",
    // Like `askNumber`, an answer is one line, even when trimming would leave a whole number.
    "\n1\n",
    "1\r",
    "1\u2028",
    "9007199254740992",
    "0x10",
  ];
  const trace = await played('let count = askInteger "How many?"\nexit', [
    RUN,
    ...refused.map(NUMBER),
  ]);
  refused.forEach((text, index) => {
    unchanged(trace, index + 1, "invalidPayload", JSON.stringify(text));
    // EVIDENCE: invariant: a refused answer's projected outcome holds its message.
    const outcome = trace.operations[index + 1]!.outcome as { message: string };
    assert.equal(outcome.message, "That is wrong. I asked for a whole number.");
  });
});

test("askInteger prefills a whole-number default answer", async () => {
  for (const { source, prefill } of [
    { source: "let count = askInteger prefill: 10\nexit", prefill: "10" },
    { source: 'let count = askInteger "How many?", prefill: -3\nexit', prefill: "-3" },
    { source: "let level = 4\nlet count = askInteger prefill: level * 2\nexit", prefill: "8" },
  ]) {
    const trace = await played(source, [RUN, NUMBER(prefill), RUN]);
    // EVIDENCE: invariant: a pending number field's projected UI holds its default answer as text.
    assert.equal((uiAt(trace, 0) as { prefill: string }).prefill, prefill, source);
    assert.equal(variable(trace, "count"), Number(prefill), source);
  }
});

// A computed default that is not whole fails before the field opens: interaction-prefills.test.ts, "an invalid dynamic
// prefill fails before the field opens".
test("an askInteger prefill the compiler sees is no valid whole number is a compile error that names the fix", () => {
  for (const { source, fix } of [
    { source: "let count = askInteger prefill: 2.5\nexit", fix: "round(...)" },
    { source: "let count = askInteger prefill: 2.0\nexit", fix: "round(...)" },
    { source: "let n = 1\nn = 1.5\nlet count = askInteger prefill: n\nexit", fix: "line 2" },
    { source: 'let count = askInteger prefill: "10"\nexit', fix: "'prefill: 10'" },
    { source: "let count = askInteger prefill: 9007199254740992\nexit", fix: "remove 'prefill:'" },
  ]) {
    const diagnostics = compileSource(source).diagnostics;
    assert.equal(diagnostics[0]?.code, "TSV039", source);
    assert.ok(diagnostics[0]?.message.includes(fix), diagnostics[0]?.message);
  }
});

test("a save while the field is open restores the whole-number field and its default", async () => {
  // Each stop's save restores the play, refused answer and default included.
  const trace = await played(
    'let base = 3\nlet count = askInteger "How many?", prefill: base + 1\nsay count, instant\nexit',
    [RUN, NUMBER("2.5"), NUMBER("4"), RUN],
  );
  // EVIDENCE: invariant: a pending number field's projected UI holds its default answer as text.
  assert.equal((uiAt(trace, 0) as { prefill: string }).prefill, "4");
  unchanged(trace, 1, "invalidPayload");
  assert.deepEqual(said(trace), ["How many?", "4"]);
  assert.equal(trace.ending, "halted");
});
test("plan validation keeps the whole-number rule", async () => {
  const { plan } = await started("let count = askInteger prefill: 10\nexit");
  const instruction = plan.instructions.find((candidate) => candidate.kind === "interaction")!;
  assert.ok("ui" in instruction && instruction.ui.kind === "number");
  const instructions = plan.instructions.map((candidate) =>
    candidate === instruction
      ? { ...instruction, ui: { ...instruction.ui, integer: "yes" } }
      : candidate,
  );
  assert.equal(validateInstructionPlan({ ...plan, instructions }).valid, false);
});
