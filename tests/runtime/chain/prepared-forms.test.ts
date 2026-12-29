import assert from "node:assert/strict";
import type { PlainData } from "../../helpers/generated-play/record.js";
import { expectedTest, fieldOf, playFixture } from "../../helpers/expected-play/expected-play.js";
import type { OperationTrace, PlayStep } from "../../helpers/expected-play/trace.js";
// Forms (#3016) in a session of generated code, over the listed `ask-form-*` fixtures of
// `tests/helpers/generated-waiting/`: opened from their requests, edited, submitted, cancelled and timed out; the
// scripted plays as their rows state them, saved, restored and forked at their stops, the others in reader checks.

const expected = expectedTest(import.meta.url);
const FRESH = { seed: 7 };

/** A host operation of a play, on the waiting form unless it names another action. */
type Operation =
  | { readonly kind: "run" }
  | { readonly kind: "observe"; readonly nowMs: number }
  | { readonly kind: "answer"; readonly payload: Readonly<Record<string, unknown>> }
  | {
      readonly kind: "update";
      readonly update: unknown;
      readonly actionId?: number;
      readonly interactionKind?: string;
    };

/** `operation` as a play's step: an answer or update addressed to the form the play waits on before it. */
function stepOf(name: string, operation: Operation): PlayStep {
  if (operation.kind === "run") return { kind: "run" };
  if (operation.kind === "observe")
    return { kind: "observeTime", nowMs: operation.nowMs, reports: [] };
  return (before) => {
    const action = fieldOf(before.at(-1)?.state, "foregroundAction");
    assert.equal(fieldOf(action, "kind"), "interaction", `${name}: no interaction waits`);
    const request = {
      actionId: fieldOf(action, "actionId"),
      actionKind: "interaction",
      interactionKind: fieldOf(action, "interactionKind"),
    };
    return operation.kind === "answer"
      ? {
          kind: "completeAction",
          request: { ...request, payload: operation.payload },
          admission: null,
        }
      : {
          kind: "updateInteraction",
          request: {
            ...request,
            ...(operation.actionId === undefined ? {} : { actionId: operation.actionId }),
            ...(operation.interactionKind === undefined
              ? {}
              : { interactionKind: operation.interactionKind }),
            update: operation.update,
          },
        };
  };
}

/** Fixture `name` played by `operations` against the test's next row, saved, restored and forked at every stop. */
async function played(
  name: string,
  operations: readonly Operation[],
): Promise<readonly OperationTrace[]> {
  const trace = await playFixture(name, {
    fresh: FRESH,
    operations: operations.map((operation) => stepOf(name, operation)),
    continued: true,
  });
  return trace.operations;
}

/** An operation's outcome kind. */
function outcome(record: OperationTrace): string {
  const kind = fieldOf(record.outcome, "kind");
  assert.ok(typeof kind === "string");
  return kind;
}

/** A typed field's value, edited, drafted and committed. */
function typed(fieldId: string, text: string): (readonly [Operation, string])[] {
  return [
    [{ kind: "update", update: { kind: "edit", fieldId } }, "updated"],
    [{ kind: "update", update: { kind: "draft", fieldId, text } }, "updated"],
    [{ kind: "update", update: { kind: "commit", fieldId } }, "updated"],
  ];
}

expected(
  "a form's scripted edits, refused edit and outcome play as its row states, its answers and editor kept through each stop",
  async () => {
    const steps: readonly (readonly [Operation, string])[] = [
      [
        { kind: "update", update: { kind: "select", fieldId: "enabled", optionIndex: 1 } },
        "updated",
      ],
      [
        { kind: "update", update: { kind: "select", fieldId: "enabled", optionIndex: 1 } },
        "unchanged",
      ],
      [
        { kind: "update", update: { kind: "select", fieldId: "name", optionIndex: 0 } },
        "invalidPayload",
      ],
      [{ kind: "update", update: { kind: "edit", fieldId: "count" } }, "updated"],
      [{ kind: "update", update: { kind: "draft", fieldId: "count", text: "1e" } }, "updated"],
      [{ kind: "update", update: { kind: "commit", fieldId: "count" } }, "invalidPayload"],
      [{ kind: "update", update: { kind: "dismiss", fieldId: "count" } }, "updated"],
      [{ kind: "update", update: { kind: "edit", fieldId: "name" } }, "updated"],
      [{ kind: "update", update: { kind: "draft", fieldId: "name", text: "Ada" } }, "updated"],
      [{ kind: "update", update: { kind: "commit", fieldId: "name" } }, "updated"],
      // A required field cannot be cleared.
      [{ kind: "update", update: { kind: "clear", fieldId: "name" } }, "invalidPayload"],
      [{ kind: "update", update: { kind: "select", fieldId: "level", optionIndex: 0 } }, "updated"],
      [
        {
          kind: "update",
          update: { kind: "select", fieldId: "level", optionIndex: 0 },
          actionId: 99,
        },
        "unknownAction",
      ],
      [
        {
          kind: "update",
          update: { kind: "select", fieldId: "level", optionIndex: 0 },
          interactionKind: "text",
        },
        "wrongActionKind",
      ],
      // A required field without a value refuses the submit.
      [{ kind: "answer", payload: { kind: "submit" } }, "invalidPayload"],
      ...typed("count", "4"),
      ...typed("weight", "2.5"),
      ...typed("day", "2026-07-13"),
      [{ kind: "update", update: { kind: "clear", fieldId: "weight" } }, "updated"],
      [{ kind: "answer", payload: { kind: "submit" } }, "completed"],
    ];
    const run: Operation = { kind: "run" };
    const records = await played("ask-form-fields", [
      run,
      ...steps.map(([operation]) => operation),
      run,
    ]);
    steps.forEach(([operation, kind], index) =>
      assert.equal(outcome(records[index + 1]!), kind, JSON.stringify(operation)),
    );
  },
);

expected("a form cancelled by its own button gives null", async () => {
  const records = await played("ask-form-fields", [
    { kind: "run" },
    { kind: "answer", payload: { kind: "cancel" } },
    { kind: "run" },
  ]);
  assert.equal(outcome(records[1]!), "completed");
  assert.equal(fieldOf(fieldOf(records[1]!.state, "lastSettlement"), "result"), null);
});

expected(
  "a form's time limit submits or cancels it at its deadline, before, at and past it, as its row states",
  async () => {
    await played("ask-form-limits", [
      { kind: "run" },
      { kind: "observe", nowMs: 1_999 },
      { kind: "observe", nowMs: 2_000 },
      { kind: "run" },
      { kind: "update", update: { kind: "edit", fieldId: "n" } },
      { kind: "observe", nowMs: 9_000 },
      { kind: "run" },
    ]);
  },
);

expected(
  "a form a block parks keeps its open draft and its answers, and its time limit runs out the block's time later, saved, restored and forked at every stop",
  async () => {
    const [, , , , parked, , returned, before, at] = await played("block-prepared-form", [
      { kind: "run" },
      { kind: "update", update: { kind: "edit", fieldId: "count" } },
      { kind: "update", update: { kind: "draft", fieldId: "count", text: "5x" } },
      { kind: "observe", nowMs: 1_000 },
      { kind: "run" },
      { kind: "observe", nowMs: 1_400 },
      { kind: "run" },
      // The limit of 2 s ends 400 ms later than it would have, at 2.4 s.
      { kind: "observe", nowMs: 2_399 },
      { kind: "observe", nowMs: 2_400 },
      { kind: "run" },
    ]);
    assert.deepEqual(field(fieldOf(parked!.interrupt, "action"), "form"), {
      values: [2],
      editor: { fieldId: "count", text: "5x" },
    });
    const back = field(returned!.state, "foregroundAction");
    assert.deepEqual(
      [back.pausedMs, field(back, "form").editor],
      [400, { fieldId: "count", text: "5x" }],
    );
    assert.equal(field(before!.state, "foregroundAction").interactionKind, "form");
    assert.equal(foreground(at!), null);
  },
);

expected(
  "a form whose time limit runs out with a timer whose block parks it has no time left when the block returns and runs out then, saved, restored and forked at every stop",
  async () => {
    const [, , parked, , ended] = await played("block-prepared-form-tie", [
      { kind: "run" },
      { kind: "observe", nowMs: 2_000 },
      { kind: "run" },
      { kind: "observe", nowMs: 2_400 },
      { kind: "run" },
    ]);
    assert.equal(field(fieldOf(parked!.interrupt, "action"), "form").editor, null);
    assert.equal(field(parked!.state, "foregroundAction").kind, "delay");
    assert.deepEqual(
      [foreground(ended!), field(ended!.state, "lastSettlement").interactionKind],
      [null, "form"],
    );
  },
);

/** The foreground action of an operation's state, `null` for none. */
function foreground(record: OperationTrace): PlainData | undefined {
  return fieldOf(record.state, "foregroundAction");
}

/** A save's state as a test edits it. */
type Data = Record<string, unknown>;

/** The object at `key` of `record`, a save's plain data. */
function field(record: unknown, key: string | number): Data {
  assert.ok(typeof record === "object" && record !== null);
  // EVIDENCE: validation: the assert above checks that the save holds an object or a list here.
  const value = (record as Data)[key];
  assert.ok(typeof value === "object" && value !== null, `no ${key}`);
  // EVIDENCE: validation: the assert above checks that the save holds an object here.
  return value as Data;
}
