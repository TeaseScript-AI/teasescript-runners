import assert from "node:assert/strict";
import baseTest from "node:test";
import { loadBuild, type ProgramFunction } from "../../../src/runtime/chain/build.js";
import { createFreshGeneratedSession } from "../../../src/runtime/chain/session.js";
import type { InteractionConstant } from "../../../src/runtime/entries/interaction.js";
import type { GeneratedLibrary } from "../../../src/runtime/entries/library.js";
import type { RuntimeCapabilities } from "../../../src/runtime/host-data/capabilities.js";
import {
  expectedTest,
  fieldOf,
  playedEvents,
  playFixture,
} from "../../helpers/expected-play/expected-play.js";
import type { OperationTrace, PlayStep } from "../../helpers/expected-play/trace.js";
import { waitingFixture } from "../../helpers/generated-waiting/waiting-side.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// Asks whose controls, texts or time limits are computed (#3016) in a session of generated code, over the listed
// `ask-computed-*` fixtures of `tests/helpers/generated-waiting/`: requested from their operands, answered and timed
// out. The scripted plays go as their rows state them, saved, restored and forked at their stops; waiting fixtures
// stand in the save reader's checks and in the checks of a prepared ask's operands.

const expected = expectedTest(import.meta.url);
const FRESH = { seed: 7 };

/** What `hostThing` gives for each argument in a scenario; a function throws. */
type HostAnswers = Readonly<Record<string, unknown>>;

const VALID = {
  label: "Go",
  bg: "#336699",
  t: { kind: "duration", milliseconds: 2000 },
  hint: "A number",
} satisfies HostAnswers;

expected(
  "a prepared ask's operands are evaluated in written order with their host calls and draw, checked in the request's order, and a failing one requests nothing",
  async () => {
    const scenarios: readonly (readonly [
      string,
      HostAnswers,
      string,
      readonly string[],
      string | null,
    ])[] = [
      ["valid", VALID, "halted", ["label", "bg", "t", "hint"], null],
      // Every operand is evaluated before the request, which checks the background before the time limit.
      [
        "two invalid",
        { ...VALID, bg: "nope", t: "soon" },
        "failed",
        ["label", "bg", "t"],
        "TSR052",
      ],
      [
        "a throwing host call",
        {
          ...VALID,
          bg: () => {
            throw new Error("No background.");
          },
        },
        "failed",
        ["label", "bg"],
        null,
      ],
    ];
    for (const [label, answers, ended, log, code] of scenarios) {
      const logs: string[][] = [];
      const host = (): RuntimeCapabilities["builtins"] => {
        const calls: string[] = [];
        logs.push(calls);
        return {
          hostThing: ({ positional }: { positional: readonly unknown[] }) => {
            const key = String(positional[0]);
            calls.push(key);
            const answer = answers[key];
            return typeof answer === "function" ? answer() : answer;
          },
        };
      };
      // A failing scenario fails before its first stop, so only the valid one is continued.
      const played = await playFixture("ask-computed-order", {
        fresh: FRESH,
        host,
        record: { answers: 100 },
        // The host's values reach the button's label, background and timeout and the ask's hint, each checked when
        // it runs.
        warnings: ["TSV078", "TSV078", "TSV078", "TSV078"],
        ...(ended === "halted" ? { continued: true as const } : {}),
      });
      assert.equal(played.ending, ended, label);
      // Each traversal called the host in the order stated: the play and, for the valid one, each continuation (a
      // record run makes more).
      assert.ok(logs.length >= (ended === "halted" ? 4 : 1), label);
      for (const calls of logs) assert.deepEqual(calls, log, label);
      // A failing operand requests nothing.
      const kinds = playedEvents(played).map((event) => fieldOf(event, "kind"));
      assert.equal(kinds.includes("actionRequested"), ended === "halted", label);
      if (code !== null) assert.equal(played.failure?.code, code, label);
    }
  },
);

/** A host operation of a play. */
type Operation =
  | { readonly kind: "run" }
  | { readonly kind: "observe"; readonly nowMs: number }
  | { readonly kind: "answer"; readonly payload: Readonly<Record<string, unknown>> }
  /** An answer to the last settled interaction. */
  | { readonly kind: "answerSettled"; readonly payload: Readonly<Record<string, unknown>> };

/** `operation` as a play's step: an answer addressed to the waiting interaction, or the last settled one. */
function stepOf(name: string, operation: Operation): PlayStep {
  if (operation.kind === "run") return { kind: "run" };
  if (operation.kind === "observe")
    return { kind: "observeTime", nowMs: operation.nowMs, reports: [] };
  return (before) => {
    const state = before.at(-1)?.state;
    const action = fieldOf(
      state,
      operation.kind === "answer" ? "foregroundAction" : "lastSettlement",
    );
    const interactionKind = fieldOf(action, "interactionKind");
    assert.ok(typeof interactionKind === "string", `${name}: no interaction to answer`);
    return {
      kind: "completeAction",
      request: {
        actionId: fieldOf(action, "actionId"),
        actionKind: "interaction",
        interactionKind,
        payload: operation.payload,
      },
      admission: null,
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

/** The kinds of a record's events, and the settlement's kind and result where one completed. */
function settled(record: OperationTrace | undefined): unknown[] {
  const events = record?.events;
  assert.ok(Array.isArray(events));
  return events.map((event) => {
    const settlement = fieldOf(event, "settlement");
    return settlement === undefined
      ? fieldOf(event, "kind")
      : [
          fieldOf(event, "kind"),
          fieldOf(settlement, "settlementKind"),
          fieldOf(settlement, "result"),
        ];
  });
}

const ACTIVATE = { kind: "activate" } as const;

expected(
  "a computed time limit settles a button at its deadline, before, at and past it, its value the time it waited",
  async () => {
    const records = await played("ask-computed-controls", [
      { kind: "run" },
      { kind: "observe", nowMs: 1_999 },
      { kind: "observe", nowMs: 2_000 },
      { kind: "run" },
      { kind: "observe", nowMs: 9_000 },
      { kind: "observe", nowMs: 5_000 },
      { kind: "answerSettled", payload: ACTIVATE },
      { kind: "run" },
      { kind: "answer", payload: ACTIVATE },
    ]);
    // The statement's button, with its 2 s: not before its deadline, then at it, with no answer of its own.
    assert.deepEqual(settled(records[1]), []);
    assert.deepEqual(settled(records[2]), [["actionCompleted", "timedOut", null]]);
    // The value's button, requested at 2 s: an observation past its deadline settles it there, with its whole time limit.
    assert.deepEqual(settled(records[4]), [
      ["actionCompleted", "timedOut", { kind: "duration", milliseconds: 2_000 }],
    ]);
    // A lower observation changes nothing; an answer to the settled button replays its settlement.
    assert.deepEqual(settled(records[5]), []);
    assert.equal(fieldOf(records[6]!.outcome, "kind"), "alreadySettled");
  },
);

expected(
  "a button answered before its computed time limit gives the time it waited, also after a later observation",
  async () => {
    const records = await played("ask-computed-controls", [
      { kind: "run" },
      { kind: "answer", payload: ACTIVATE },
      { kind: "run" },
      { kind: "observe", nowMs: 1_500 },
      { kind: "answer", payload: ACTIVATE },
      { kind: "run" },
    ]);
    assert.deepEqual(settled(records[4]), [
      "playerTranscript",
      ["actionCompleted", "completed", { kind: "duration", milliseconds: 1_500 }],
    ]);
  },
);
test("a prepared ask whose operands are not its speaker and its UI's, numbered by their table, is a defect", async () => {
  const fixture = await waitingFixture("ask-computed-fields");
  /** The fixture's first ask requested through `change`, which rewrites its constant and operands. */
  const requested = (
    change: (
      constant: InteractionConstant,
      operands: unknown[],
    ) => [InteractionConstant, unknown[]],
  ) => {
    const program: ProgramFunction<GeneratedLibrary> = (rt) =>
      fixture.program({
        ...rt,
        interaction: (constant, place, ...operands) => {
          const [changed, given] = change(constant, operands);
          rt.interaction(changed, place, ...given);
        },
      });
    return () =>
      createFreshGeneratedSession(loadBuild(fixture.plan, fixture.table, program), FRESH).run();
  };
  const prepared = (constant: InteractionConstant) => {
    assert.ok("prepared" in constant);
    return constant;
  };
  const numbered = /numbered by their table/u;
  assert.throws(
    requested((constant, operands) => [constant, operands.slice(0, -1)]),
    numbered,
  );
  assert.throws(
    requested((constant, operands) => {
      const { prepared: ui } = prepared(constant);
      assert.ok(
        ui.kind === "text" && ui.prefillTemporary !== undefined && ui.hintTemporary !== null,
      );
      // Positions out of the table's order: the prefill first.
      return [
        { ...constant, prepared: { ...ui, hintTemporary: 1, prefillTemporary: 0 } },
        operands,
      ];
    }),
    numbered,
  );
});
