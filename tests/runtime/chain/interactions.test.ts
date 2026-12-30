import assert from "node:assert/strict";
import test from "node:test";

import type { ProgramFunction } from "../../../src/runtime/chain/build.js";
import {
  createFreshGeneratedSession,
  type GeneratedEvent,
  type GeneratedRuntimeSession,
} from "../../../src/runtime/chain/session.js";
import type { GeneratedLibrary } from "../../../src/runtime/entries/library.js";
import { expectedTest, fieldOf, playFixture } from "../../helpers/expected-play/expected-play.js";
import {
  InstructionOwners,
  loadPlanned,
  waitingFixture,
} from "../../helpers/generated-waiting/waiting-side.js";

// Asks with a static UI in a session of generated code: requested at their instruction, owned by their await, answered
// through `completeAction`, and the answer taken by the instruction after the ask and released at the boundary after it,
// over the fixtures `ask`, `ask-function`, `ask-loop` and `ask-kinds` in `tests/helpers/generated-waiting/`.

const expected = expectedTest(import.meta.url);
const FRESH = { seed: 7 };

/** The fixture `name`'s build, its program changed by `wrap` when given, a fresh session of it, and today's owners. */
async function session(
  name: string,
  wrap: (program: ProgramFunction<GeneratedLibrary>) => ProgramFunction<GeneratedLibrary> = (
    program,
  ) => program,
) {
  const fixture = await waitingFixture(name);
  const build = loadPlanned(fixture.plan, fixture.table, wrap(fixture.program));
  return {
    plan: fixture.plan,
    running: createFreshGeneratedSession(build, FRESH),
    owners: new InstructionOwners(build.awaits, build.plan),
  };
}

/** A program given a library whose entries `change` replaces. */
function changed(
  change: (rt: GeneratedLibrary) => Partial<GeneratedLibrary>,
): (program: ProgramFunction<GeneratedLibrary>) => ProgramFunction<GeneratedLibrary> {
  return (program) => (rt) => program({ ...rt, ...change(rt) });
}

/** The kinds of `events`, and the kind and place of each request and settlement a place owns. */
function shape(events: readonly GeneratedEvent[]): string[] {
  return events.map((event) => {
    if (event.kind === "actionRequested" && "place" in event.action)
      return `actionRequested ${event.action.kind} ${event.action.place}`;
    if (event.kind === "actionCompleted" && "place" in event.settlement)
      return `actionCompleted ${event.settlement.actionKind} ${event.settlement.place}`;
    return event.kind;
  });
}

/** The answer `payload` to the session's foreground interaction. */
function answer(running: GeneratedRuntimeSession, payload: Readonly<Record<string, unknown>>) {
  const action = running.view().foregroundAction;
  assert.ok(action?.kind === "interaction");
  return running.completeAction({
    actionId: action.actionId,
    actionKind: "interaction",
    interactionKind: action.interactionKind,
    payload,
  });
}

const ADA = { kind: "submittedText", submittedText: "Ada" };

test("an ask waits at its await, its answer settles by place, and the instruction after it takes the answer the session held", async () => {
  const { running } = await session("ask");
  // The text ask is instruction 2: its await is `2 · 2 + 1`.
  assert.deepEqual(shape(running.run().events), ["say", "actionRequested interaction 5"]);
  assert.equal(running.view().status, "waiting");
  assert.equal(running.view().place, 5);
  assert.deepEqual(running.run().events, []);
  const settled = answer(running, ADA);
  assert.deepEqual(shape(settled.events), ["playerTranscript", "actionCompleted interaction 5"]);
  assert.ok(
    settled.outcome.kind === "completed" && settled.outcome.settlement.actionKind === "interaction",
  );
  assert.equal(settled.outcome.settlement.result, "Ada");
  const { state } = running.inspectState();
  assert.equal(state.status, "running");
  const action = settled.outcome.settlement.actionId;
  assert.deepEqual(state.interactionResultHandoff, {
    actionKind: "interaction",
    actionId: action,
    place: 5,
    result: "Ada",
  });
  // The variable's say shows the answer; the button, a statement, is asked at its await `2 · 8 + 1`, and the answer
  // was released at the boundary after the instruction that took it.
  const ran = running.run();
  assert.deepEqual(shape(ran.events), ["say", "actionRequested interaction 17"]);
  assert.equal(running.inspectState().state.interactionResultHandoff, null);
  // A button used as a statement gives no answer, so nothing is held for the instruction after it.
  answer(running, { kind: "activate" });
  assert.equal(running.inspectState().state.interactionResultHandoff, null);
});

test("an answer is taken only at the await that owns it, and released only at the boundary after its consumer, once", async () => {
  const cases: [string, (rt: GeneratedLibrary) => Partial<GeneratedLibrary>, RegExp][] = [
    ["a take at another place", (rt) => ({ take: (place) => rt.take(place + 2) }), /not at 7/u],
    [
      "a second take after the release",
      (rt) => ({
        take: (place) => {
          rt.take(place);
          rt.releaseHandoff(place + 3);
          return rt.take(place);
        },
      }),
      /No answer is held for the ask at place 5/u,
    ],
    [
      "a release at another place",
      (rt) => ({ releaseHandoff: (place) => rt.releaseHandoff(place + 2) }),
      /released at 10, not at its boundary/u,
    ],
    [
      "a second release",
      (rt) => ({
        releaseHandoff: (place) => {
          rt.releaseHandoff(place);
          return rt.releaseHandoff(place);
        },
      }),
      /No answer is held for the ask at place 8/u,
    ],
  ];
  for (const [label, change, message] of cases) {
    const { running } = await session("ask", changed(change));
    running.run();
    answer(running, ADA);
    assert.throws(() => running.run(), message, label);
  }
});

test("an await waits only for the interaction its own place owns", async () => {
  const seen: boolean[] = [];
  const { running } = await session(
    "ask",
    changed((rt) => ({
      await: (place) => {
        // The button's await, 17, does not own the text ask, which its own await, 5, does.
        if (place === 5) seen.push(rt.await(17));
        return rt.await(place);
      },
    })),
  );
  running.run();
  assert.deepEqual(seen, [false]);
  assert.equal(running.view().place, 5);
});

expected("a skipped reading time settles as its row states, its owner at its await", async () => {
  // The fixtures' default plays observe a reading time's deadline and never skip one.
  const played = await playFixture("paced-say", {
    fresh: FRESH,
    operations: [
      { kind: "run" },
      (before) => {
        const action = fieldOf(before.at(-1)?.state, "foregroundAction");
        assert.equal(fieldOf(action, "kind"), "chatPacingGate");
        return {
          kind: "completeAction",
          request: {
            actionId: fieldOf(action, "actionId"),
            actionKind: "chatPacingGate",
            payload: { kind: "skip" },
          },
          admission: null,
        };
      },
    ],
    continued: true,
  });
  const settlement = fieldOf(played.operations[1]?.outcome, "settlement");
  assert.deepEqual(
    [fieldOf(played.operations[1]?.outcome, "kind"), fieldOf(settlement, "settlementKind")],
    ["completed", "skipped"],
  );
});
test("a fork at an ask and at its settlement stop goes on alone, with its own copy of the action and the answer held", async () => {
  const { running } = await session("ask");
  running.run();
  const waiting = running.fork();
  answer(running, ADA);
  // The fork still waits at the ask its original answered.
  assert.equal(waiting.view().status, "waiting");
  assert.equal(waiting.inspectState().state.interactionResultHandoff, null);
  answer(waiting, { kind: "submittedText", submittedText: "Bo" });
  const settled = waiting.fork();
  assert.deepEqual(
    running.run().events.map((event) => (event.kind === "say" ? event.text : event.kind)),
    ["Ada", "actionRequested"],
  );
  assert.deepEqual(
    settled.run().events.map((event) => (event.kind === "say" ? event.text : event.kind)),
    ["Bo", "actionRequested"],
  );
  // The fork taken at the settlement stop leaves its original's answer held.
  assert.equal(waiting.inspectState().state.interactionResultHandoff?.result, "Bo");
});

expected(
  "a static UI has no time limit, so an ask still waits after six hours, and its UI is of its own kind",
  async () => {
    // A button's `timeout:` and every form are prepared UIs (`src/compiler/lowering/`), so catch-up settles no static ask.
    const later = 6 * 60 * 60 * 1000;
    const played = await playFixture("ask", {
      fresh: FRESH,
      operations: [{ kind: "run" }, { kind: "observeTime", nowMs: later, reports: [] }],
      continued: true,
    });
    const state = played.operations[1]?.state;
    assert.deepEqual(
      [fieldOf(state, "status"), fieldOf(fieldOf(state, "foregroundAction"), "kind")],
      ["waiting", "interaction"],
    );
    const number = await session(
      "ask",
      changed((rt) => ({
        interaction: (constant, place, ...operands) =>
          rt.interaction({ ...constant, interactionKind: "number" }, place, ...operands),
      })),
    );
    assert.throws(() => number.running.run(), /An interaction of kind number has a text UI/u);
  },
);
