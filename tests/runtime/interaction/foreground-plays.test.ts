import assert from "node:assert/strict";
import baseTest from "node:test";

import { generateJavaScript } from "../../../src/compiler/javascript/generate.js";
import { MAX_INTERACTION_STRING_UTF8_BYTES } from "../../../src/interaction-limits.js";
import {
  createFreshGeneratedSession,
  restoreGeneratedSession,
} from "../../../src/runtime/chain/session.js";
import { compileValidPlan } from "../../helpers/compile-valid-plan.js";
import { loadPlay, type PlayStep, type PlayTrace } from "../../helpers/expected-play/trace.js";
import type { PlainData } from "../../helpers/generated-play/record.js";
import {
  answer,
  eventsAt,
  FRESH,
  outcomeAt,
  played,
  RUN,
  stateAt,
  submitted,
  unchanged,
} from "./interaction-play.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// The foreground interaction family on generated code: how each kind completes, what it refuses without a change, and
// whose it is, each play also restored from its save at every stop, the two required equal.

const ACTIVATE = { kind: "activate" };

/** The result of the settlement the answer at `trace`'s operation `index` made. */
function resultAt(trace: PlayTrace, index: number): PlainData {
  // EVIDENCE: invariant: a completed answer's projected outcome holds its settlement and the settlement its result.
  const outcome = trace.operations[index]!.outcome as { settlement: { result: PlainData } };
  return outcome.settlement.result;
}

test("a text answer keeps its whitespace and normalizes its line endings, a lone CR too", async () => {
  const text = await played('let a = askText hint: "Answer"\nexit', [
    RUN,
    answer("text", submitted("  A\r\nB\r  ")),
  ]);
  assert.equal(outcomeAt(text, 1), "completed");
  assert.equal(resultAt(text, 1), "  A\nB\n  ");
  assert.equal(eventsAt(text, 1)[0]!.text, "  A\nB\n  ");
});

test("number accepts TeaseScript decimal and scientific text and keeps its trimmed transcript", async () => {
  const accepted = await played("let n = askNumber\nexit", [
    RUN,
    answer("number", submitted("  -0e2  ")),
  ]);
  assert.ok(Object.is(resultAt(accepted, 1), 0));
  assert.equal(eventsAt(accepted, 1)[0]!.text, "-0e2");
  const refused = [
    "1\n2",
    "\u20281",
    "1\u2029",
    "1,5",
    "1 000",
    "1px",
    "Infinity",
    "1e999",
    "one",
    "+",
    "0x10",
  ];
  const trace = await played("let n = askNumber\nexit", [
    RUN,
    ...refused.map((text) => answer("number", submitted(text))),
  ]);
  refused.forEach((text, index) => unchanged(trace, index + 1, "invalidPayload", text));
});

test("a choice takes typed text that one option shows, and refuses text two options show", async () => {
  const typed = await played('let result = askChoice "Alpha", "Beta"\nexit', [
    RUN,
    answer("choice", submitted("Alpha")),
  ]);
  assert.equal(resultAt(typed, 1), "Alpha");
  const ambiguous = await played('let result = askChoice first: "Same", second: "Same"\nexit', [
    RUN,
    answer("choice", submitted("Same")),
  ]);
  unchanged(ambiguous, 1, "invalidPayload");
});

test("a completion of another action kind is classified and changes nothing", async () => {
  const trace = await played("let a = askText\nexit", [
    RUN,
    (before) => ({
      kind: "completeAction",
      request: {
        actionId: stateAt({ operations: before }).foregroundAction!.actionId,
        actionKind: "delay",
        payload: { kind: "time", currentSessionTimeMs: 1 },
      },
    }),
  ]);
  unchanged(trace, 1, "wrongActionKind");
});

test("an answer's transcript and completion take the event numbers after its request", async () => {
  const trace = await played('showButton "Continue"\nexit', [RUN, answer("button", ACTIVATE)]);
  const pending = stateAt(trace, 0);
  assert.deepEqual(
    eventsAt(trace, 1).map((event) => event.sequence),
    [pending.nextEventSequence, pending.nextEventSequence + 1],
  );
});

test("a text answer is measured against the UTF-8 limit", async () => {
  const half = "é".repeat(MAX_INTERACTION_STRING_UTF8_BYTES / 2);
  const trace = await played("let a = askText\nexit", [
    RUN,
    answer("text", submitted(`${half}x`)),
    answer("text", submitted(half)),
  ]);
  unchanged(trace, 1, "invalidPayload", "one byte over");
  assert.equal(outcomeAt(trace, 2), "completed");
});

test("huge completion kind tokens are not reflected or allowed to change the state", async () => {
  // Each slot's tokens repeat a marker of its own, a character no label the runtime gives contains.
  const lengths = [MAX_INTERACTION_STRING_UTF8_BYTES + 1, MAX_INTERACTION_STRING_UTF8_BYTES * 2];
  for (const [marker, request] of [
    ["#", (actionId: number, token: string) => ({ actionId, actionKind: token })],
    [
      "%",
      (actionId: number, token: string) => ({
        actionId,
        actionKind: "interaction",
        interactionKind: token,
      }),
    ],
  ] as const) {
    const tokens = lengths.map((length) => marker.repeat(length));
    const steps: PlayStep[] = tokens.map((token) => (before) => ({
      kind: "completeAction",
      request: request(stateAt({ operations: before }).foregroundAction!.actionId, token),
    }));
    const trace = await played('showButton "Continue"\nexit', [RUN, ...steps]);
    const received = tokens.map((token, index) => {
      unchanged(trace, index + 1, "wrongActionKind", marker);
      // EVIDENCE: invariant: a wrong-kind outcome holds the kind it received, as text.
      const outcome = trace.operations[index + 1]!.outcome as { receivedActionKind: string };
      assert.notEqual(outcome.receivedActionKind, token);
      // Not one copy of the marker: no part of the token, of any length, is reflected.
      assert.equal(outcome.receivedActionKind.includes(marker), false);
      return outcome.receivedActionKind;
    });
    // A sanitized token is bounded independently of the oversized input it replaces.
    assert.equal(received[0]!.length, received[1]!.length);
    assert.ok(received[0]!.length < tokens[0]!.length);
  }
});

test("a completed button before exit runs the exit only on the next run", async () => {
  const trace = await played('showButton "Done"\nexit', [RUN, answer("button", ACTIVATE), RUN]);
  assert.equal(stateAt(trace, 1).status, "running");
  assert.deepEqual(
    eventsAt(trace, 1).map((event) => event.kind),
    ["playerTranscript", "actionCompleted"],
  );
  assert.deepEqual(
    eventsAt(trace, 2).map((event) => event.kind),
    ["exit"],
  );
  assert.equal(trace.ending, "halted");
});

test("a completion request is refused before its getters run, with no change, event or draw", async () => {
  const plan = compileValidPlan("let a = askText\nexit");
  const session = createFreshGeneratedSession(
    await loadPlay(plan, generateJavaScript(plan)),
    FRESH,
  );
  session.run();
  const before = session.exportSave();
  let invoked = false;
  const rejected = session.completeAction({
    actionId: session.view().foregroundAction!.actionId,
    actionKind: "interaction",
    interactionKind: "text",
    get payload() {
      invoked = true;
      return {};
    },
  });
  assert.equal(rejected.outcome.kind, "invalidPayload");
  assert.equal(invoked, false);
  assert.deepEqual(rejected.events, []);
  assert.equal(session.exportSave(), before);
});

test("text completion limits the raw submitted string before line-ending normalization", async () => {
  // Each CRLF pair is two raw bytes but normalizes to one, so only the raw text exceeds the limit.
  const raw = `x${"\r\n".repeat(MAX_INTERACTION_STRING_UTF8_BYTES / 2)}`;
  assert.ok(raw.length > MAX_INTERACTION_STRING_UTF8_BYTES);
  assert.ok(raw.replace(/\r\n/gu, "\n").length <= MAX_INTERACTION_STRING_UTF8_BYTES);
  const trace = await played("let a = askText\nexit", [RUN, answer("text", submitted(raw))]);
  unchanged(trace, 1, "invalidPayload");
});

test("a popup's or button's elapsed result clicked between whole milliseconds is saved and restored as it reads (#4130)", async () => {
  for (const [source, interactionKind] of [
    ['let t = showPopup "Read"\nsay toString(t / 1 ms)\nexit', "popup"],
    ['let t = showButton "Read", timeout: 5 ms\nsay toString(t / 1 ms)\nexit', "button"],
  ] as const) {
    const plan = compileValidPlan(source);
    const build = await loadPlay(plan, generateJavaScript(plan));
    const session = createFreshGeneratedSession(build, FRESH);
    session.run();
    session.observeTime(0.6, []);
    const completed = session.completeAction({
      actionId: session.view().foregroundAction!.actionId,
      actionKind: "interaction",
      interactionKind,
      payload: ACTIVATE,
    });
    assert.equal(completed.outcome.kind, "completed", interactionKind);
    // Saved while the result is handed off: its whole 1 ms lies after the scene time 0.6.
    const said = [session, restoreGeneratedSession(build, session.exportSave())].map((played) =>
      played.run().events.flatMap((event) => (event.kind === "say" ? [event.text] : [])),
    );
    assert.deepEqual(said, [["1"], ["1"]], interactionKind);
  }
});
