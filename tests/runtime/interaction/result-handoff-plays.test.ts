import assert from "node:assert/strict";
import test from "node:test";

import type { PlayStep, PlayTrace } from "../../helpers/expected-play/trace.js";
import type { PlainData } from "../../helpers/generated-play/record.js";
import {
  answer,
  outcomeAt,
  played,
  RUN,
  said,
  stateAt,
  submitted,
  unchanged,
} from "./interaction-play.js";

// An answer's handoff to the code that takes it, on generated code: taken once, then ordinary state, its settlement
// kept by a failure, and replayed as already settled or stale, each play also restored from its save at every stop,
// the two equal.

const COMMIT = answer("text", submitted("committed"));
const at = (nowMs: number) => ({ kind: "observeTime", nowMs, reports: [] }) as const;

/** The first answer of the play, replayed, or with the action id after it. */
function replay(offset = 0): PlayStep {
  return (before) => {
    const first = before.find((trace) => trace.operation.kind === "completeAction")!.operation;
    assert.ok(first.kind === "completeAction");
    // EVIDENCE: invariant: the first completion of these plays is the answer, made with a numeric action id.
    const actionId = first.request.actionId as number;
    return {
      kind: "completeAction",
      request: {
        actionId: actionId + offset,
        actionKind: "interaction",
        interactionKind: first.request.interactionKind,
        payload: first.request.payload,
      },
    };
  };
}

/** Asserts that `trace`'s operation `index` is already settled, holding the settlement retained before it. */
function alreadySettled(trace: PlayTrace, index: number): void {
  unchanged(trace, index, "alreadySettled", String(index));
  // EVIDENCE: invariant: an already-settled outcome holds the retained settlement.
  const { settlement } = trace.operations[index]!.outcome as { settlement: PlainData };
  assert.deepEqual(settlement, stateAt(trace, index - 1).lastSettlement, String(index));
}

function settledKind(trace: PlayTrace, index: number): string {
  // EVIDENCE: invariant: a projected state's retained settlement is today's settlement record or null.
  const settlement = stateAt(trace, index).lastSettlement as { actionKind: string } | null;
  return settlement?.actionKind ?? "none";
}

test("an answer is taken once; replaying it is already settled at every later stop, and the next id unknown", async () => {
  const trace = await played("let answer = askText\nsay answer\nexit", [
    RUN,
    COMMIT,
    replay(),
    RUN,
    replay(),
    replay(1),
  ]);
  assert.equal(outcomeAt(trace, 1), "completed");
  assert.deepEqual(said(trace), ["committed"]);
  alreadySettled(trace, 2);
  alreadySettled(trace, 4);
  unchanged(trace, 5, "unknownAction");
  assert.deepEqual(trace.operations[5]!.outcome, {
    kind: "unknownAction",
    actionId: stateAt(trace, 0).foregroundAction!.actionId + 1,
  });
});

test("a taken interaction result is ordinary state that later writes may change", async () => {
  const trace = await played(
    'let answer = askText\nanswer = "changed"\nwait 1 ms\nsay answer\nexit',
    [RUN, COMMIT, RUN, at(1), RUN],
  );
  // At the wait the interaction's settlement is still the retained one, and the binding holds the later write.
  const waiting = stateAt(trace, 2);
  assert.equal(waiting.foregroundAction?.kind, "delay");
  assert.equal(settledKind(trace, 2), "interaction");
  assert.equal(trace.ending, "halted");
  assert.deepEqual(said(trace), ["changed"]);
});

test("a fault in the code that takes the answer fails the session and keeps its settlement", async () => {
  const trace = await played("let picked = [10, 20][askInteger]\nexit", [
    RUN,
    (before) => ({
      kind: "completeAction",
      request: {
        actionId: stateAt({ operations: before }).foregroundAction!.actionId,
        actionKind: "interaction",
        interactionKind: "number",
        payload: submitted("5"),
      },
    }),
    RUN,
    replay(),
  ]);
  assert.equal(outcomeAt(trace, 1), "completed");
  assert.equal(trace.ending, "failed");
  assert.equal(trace.failure?.code, "TSR025");
  assert.equal(settledKind(trace, 1), "interaction");
  assert.deepEqual(stateAt(trace, 2).lastSettlement, stateAt(trace, 1).lastSettlement);
  alreadySettled(trace, 3);
});

test("an answer resumes through the calls that wait for it, nested or as an argument", async () => {
  for (const [source, depth, line] of [
    [
      [
        "function inner { return askText }",
        "function outer { let answer = inner()",
        "say answer",
        "return }",
        "outer()",
        "exit",
      ].join("\n"),
      2,
      "committed",
    ],
    [
      [
        "function prompt { return askText }",
        'function send(before, answer) { say "${before}:${answer}"',
        "return }",
        'send("first", prompt())',
        "exit",
      ].join("\n"),
      1,
      "first:committed",
    ],
  ] as const) {
    const trace = await played(source, [RUN, COMMIT, RUN]);
    // EVIDENCE: invariant: a trace's calls are the projected call stack, a list of frame records.
    assert.equal((trace.operations[0]!.calls as PlainData[]).length, depth, source);
    assert.equal(trace.ending, "halted", source);
    assert.deepEqual(said(trace), [line], source);
  }
});

test("a later settlement keeps the taken result and makes the answer's replay stale", async () => {
  const trace = await played("let answer = askText\nwait 1 ms\nsay answer\nexit", [
    RUN,
    COMMIT,
    RUN,
    at(1),
    RUN,
    replay(),
  ]);
  assert.equal(settledKind(trace, 3), "delay");
  assert.deepEqual(said(trace), ["committed"]);
  assert.equal(trace.ending, "halted");
  unchanged(trace, 5, "staleAction");
  assert.deepEqual(trace.operations[5]!.outcome, {
    kind: "staleAction",
    actionId: stateAt(trace, 0).foregroundAction!.actionId,
  });
});
