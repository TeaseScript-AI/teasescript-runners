import assert from "node:assert/strict";
import test from "node:test";
import { opened } from "./timer-play.js";

// A wait's request and the settlement of a reading time or a wait, as the host reads them, and the script continuing
// after each settlement.

/** The span an event names: `length` characters of line `line`, from offset `start`. */
const span = (line: number, start: number, length: number) => ({
  start: { offset: start, line, column: 0 },
  end: { offset: start + length, line, column: length },
});

test("a settled reading time and wait give their records, and the script continues after each", async () => {
  const { session } = await opened('say "first"\nwait 1 s\nexit');
  session.run();
  const gate = session.view().foregroundAction;
  assert.ok(gate?.kind === "chatPacingGate");
  const read = session.observeTime(gate.deadlineMs, []);
  const requested = session.run();
  const delay = session.view().foregroundAction;
  assert.ok(delay?.kind === "delay");
  assert.deepEqual(requested.events, [
    {
      kind: "actionRequested",
      sequence: 4,
      action: {
        kind: "delay",
        actionId: delay.actionId,
        place: delay.place,
        createdAtMs: gate.deadlineMs,
        deadlineMs: gate.deadlineMs + 1_000,
        expectedCompletion: "time",
        display: delay.display,
        label: null,
        requestEventSequence: 4,
      },
      span: span(1, 12, 8),
    },
  ]);
  const settled = session.observeTime(delay.deadlineMs, []);
  // Each record's event numbers: the gate requested as 2 and completed as 3, the wait requested as 4 and completed as 5.
  for (const [action, observed, at, requestedAs, completedAs] of [
    [gate, read, span(0, 0, 11), 2, 3],
    [delay, settled, span(1, 12, 8), 4, 5],
  ] as const) {
    assert.deepEqual(
      observed.events,
      [
        {
          kind: "actionCompleted",
          sequence: completedAs,
          settlement: {
            actionId: action.actionId,
            actionKind: action.kind,
            settlementKind: "completed",
            place: action.place,
            requestEventSequence: requestedAs,
            completionEventSequence: completedAs,
            deadlineMs: action.deadlineMs,
            completedAtMs: action.deadlineMs,
          },
          span: at,
        },
      ],
      action.kind,
    );
  }
  assert.deepEqual(
    session.run().events.map((event) => event.kind),
    ["exit"],
  );
});
