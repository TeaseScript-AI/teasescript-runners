import assert from "node:assert/strict";
import baseTest from "node:test";

import { generateJavaScript } from "../../../src/compiler/javascript/generate.js";
import type { GeneratedBuild } from "../../../src/runtime/chain/build.js";
import {
  createFreshGeneratedSession,
  type GeneratedRuntimeSession,
  restoreGeneratedSession,
} from "../../../src/runtime/chain/session.js";
import type { GeneratedLibrary } from "../../../src/runtime/entries/library.js";
import { compileValidPlan } from "../../helpers/compile-valid-plan.js";
import { loadPlay, type PlayOperation, playTrace } from "../../helpers/expected-play/trace.js";
import { eventsOf } from "../entries/hand-written.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// Saves of reading times on generated code: the gate, its settlement and the counters it takes, each save read back.

/** The default smart pacing, so that each say has a reading time. */
const FRESH = { seed: 77 };
type Build = GeneratedBuild<GeneratedLibrary>;
type Step = (session: GeneratedRuntimeSession) => void;

/** A save's plain data, as a test edits it. */
interface Action {
  kind: string;
  actionId: number;
  deadlineMs: number;
  requestEventSequence: number;
  [key: string]: unknown;
}

interface State {
  status: string;
  foregroundAction: Action | null;
  backgroundActions: unknown[];
  lastSettlement: Action & {
    actionKind: string;
    settlementKind: string;
    completionEventSequence: number;
    transcriptEventSequence: number;
    completedAtMs: number;
  };
  nextActionId: number;
  nextEventSequence: number;
  currentSessionTimeMs: number;
  chatPacingSettings: Record<string, unknown>;
  speakers: { properties: { name: string; value: unknown }[] }[];
  chain: { slots: unknown[] }[];
}

async function generated(source: string, warnings: readonly string[] = []): Promise<Build> {
  const plan = compileValidPlan(source, {}, warnings);
  return loadPlay(plan, generateJavaScript(plan));
}

const run: Step = (session) => session.run();
const at =
  (nowMs: number): Step =>
  (session) =>
    session.observeTime(nowMs);
/** Skips the pending reading time. */
const skip: Step = (session) => {
  const gate = session.view().foregroundAction;
  assert.equal(gate?.kind, "chatPacingGate");
  return session.completeAction({
    actionId: gate.actionId,
    actionKind: "chatPacingGate",
    payload: { kind: "skip" },
  });
};

/** The save of a fresh session of `build` after `steps`. */
function saveAfter(build: Build, ...steps: Step[]): string {
  const session = createFreshGeneratedSession(build, FRESH);
  for (const step of steps) step(session);
  return session.exportSave();
}

function stateOf(text: string): State {
  // EVIDENCE: fixture: a generated save is plain JSON data whose state holds these fields.
  return (JSON.parse(text) as { state: State }).state;
}

function readsBack(build: Build, text: string): void {
  assert.equal(restoreGeneratedSession(build, text).exportSave(), text);
}

test("a session that exits after a reading time saves no pacing work", async () => {
  for (const [source, warnings] of [
    ['say "first", 5 s\nexit', []],
    // The last message never runs.
    ['say "first", 5 s\nif true { exit }\nsay "never", instant', ["TSV065"]],
    ['say "first", 5 s\nif true { if true { exit } }\nsay "never", instant', ["TSV065"]],
  ] as const) {
    const build = await generated(source, warnings);
    const gate = stateOf(saveAfter(build, run)).foregroundAction;
    assert.equal(gate?.kind, "chatPacingGate", source);
    const halted = saveAfter(build, run, skip, run);
    assert.equal(stateOf(halted).status, "halted", source);
    readsBack(build, halted);
  }
});

test("a reading time settles completed at its deadline or skipped before it, each saved", async () => {
  const build = await generated('say "first"\nsay "second"\nexit');
  const deadlineMs = stateOf(saveAfter(build, run)).foregroundAction!.deadlineMs;
  // Observed or skipped, before the script runs on.
  const completed = saveAfter(build, run, at(deadlineMs));
  const skipped = saveAfter(build, run, skip);
  for (const [text, kind] of [
    [completed, "completed"],
    [skipped, "skipped"],
  ] as const) {
    assert.deepEqual(
      [stateOf(text).lastSettlement.actionKind, stateOf(text).lastSettlement.settlementKind],
      ["chatPacingGate", kind],
    );
    readsBack(build, text);
  }
});

test("a speaker's defaultSaySkippable false is read back", async () => {
  const build = await generated(
    'speaker vera { defaultSaySkippable: false\ncustom: "kept" }\nexit',
  );
  const halted = saveAfter(build, run);
  assert.equal(stateOf(halted).speakers[0]!.properties[0]!.value, false);
  readsBack(build, halted);
});

test("a say's text keeps a caller's held part through a waiting text call", async () => {
  const build = await generated(
    [
      "let paceCalls = 0",
      'function prefix { return "prefix " }',
      "function textValue {",
      "  wait 1 ms",
      '  return "hello"',
      "}",
      "function pace { paceCalls = paceCalls + 1\nreturn 1 s }",
      'say "${prefix()}${textValue()}", pace()',
      "exit",
    ].join("\n"),
  );
  // Played plain and restored from its save at the wait, the two equal: the text, and the pacing call run once.
  const operations: PlayOperation[] = [
    { kind: "run" },
    { kind: "observeTime", nowMs: 1, reports: [] },
    { kind: "run" },
  ];
  const input = { build, fresh: FRESH, operations };
  const plain = playTrace(input);
  assert.deepEqual(
    playTrace({ ...input, continued: { restoreAtStops: true } }).operations,
    plain.operations,
  );
  assert.deepEqual(
    eventsOf(plain).flatMap((event) => (event.kind === "say" ? [event.text] : [])),
    ["prefix hello"],
  );
  // EVIDENCE: invariant: a plain play's variables are main's root bindings as plain `{ name, value }` records.
  const bindings = plain.variables as { name: string; value: unknown }[];
  assert.equal(bindings.find(({ name }) => name === "paceCalls")?.value, 1);
  const waiting = saveAfter(build, run);
  // The caller holds the result of `prefix()` until `textValue()` returns.
  const slots = stateOf(waiting).chain[0]!.slots;
  const held = slots.indexOf("prefix ");
  assert.ok(held >= 0 && slots.indexOf("prefix ", held + 1) < 0);
});

test("a say's prepared speaker and text in a caller waiting in its pacing call are saved as captured", async () => {
  const build = await generated(
    [
      'speaker vera { title: "Captain"\ndelay: 1 s }',
      "speaker other {}",
      'function textValue { return "hello" }',
      "function pace { wait 1 ms\nreturn 1 s }",
      'say as vera "${speaker.title} ${textValue()}", speaker.delay + pace()',
      "exit",
    ].join("\n"),
  );
  const waiting = saveAfter(build, run);
  const slots = stateOf(waiting).chain[0]!.slots;
  const speaker = slots.findIndex(
    (slot) => typeof slot === "object" && slot !== null && "kind" in slot && slot.kind === "object",
  );
  const contextual = slots.findIndex(
    (slot) =>
      typeof slot === "object" &&
      slot !== null &&
      "kind" in slot &&
      slot.kind === "speakerReference",
  );
  const text = slots.indexOf("Captain hello");
  assert.ok(speaker >= 0 && contextual >= 0 && text >= 0);
});
