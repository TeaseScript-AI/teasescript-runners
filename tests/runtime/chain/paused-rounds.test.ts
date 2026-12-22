import assert from "node:assert/strict";
import baseTest from "node:test";

import type { GeneratedBuild } from "../../../src/runtime/chain/build.js";
import { savedAtDebugStop } from "../../../src/runtime/chain/save.js";
import {
  checkGeneratedSave,
  createFreshGeneratedSession,
  type GeneratedRandomOptions,
  type GeneratedRunResult,
  type GeneratedRuntimeSession,
  restoreGeneratedSession,
} from "../../../src/runtime/chain/session.js";
import type { GeneratedLibrary } from "../../../src/runtime/entries/library.js";
import {
  RandomSuspendUnsupported,
  type RandomControlOptions,
  type RandomDrawView,
  type RandomOutcome,
} from "../../../src/runtime/random/random-control.js";
import {
  CASES,
  type Command,
  type Form,
  IMPOSSIBLE,
  OBSERVED,
  REACHED,
  type RoundCase,
  type Shown,
} from "./paused-rounds.cases.js";
import {
  built,
  holdsWhilePending,
  NATURAL,
  receipts,
  SEED,
  standing,
  STATES,
} from "./paused-draws.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// A session of generated code pauses at a ranged timer's next round reached in catch-up under `mayPause` (#3027 step 6,
// docs/runtime/DEBUGGING.md#controlled-randomness), every case of `paused-rounds.cases.ts` in its forms. A pause resolved
// with an outcome plays as step 5's immediate choice of it at that draw, and a natural resume as no control ("Inputs").

function perform(session: GeneratedRuntimeSession, command: Command): GeneratedRunResult {
  switch (command.op) {
    case "run":
    case "runOn":
    case "step":
    case "stepToEvent":
      return session[command.op]();
    case "observeTime":
      return session.observeTime(command.at, command.reports ?? []);
    case "reportMediaLoad":
      return session.reportMediaLoad(command.id, command.report);
    case "press":
      return session.pressPermanentButton(command.id);
  }
}

function shown(result: GeneratedRunResult): Shown[] {
  return result.events.flatMap((event): Shown[] => {
    if (event.kind === "say") return [["say", event.text]];
    if (event.kind === "actionRequested") {
      const { action } = event;
      const deadline =
        action.kind === "timer"
          ? action.timer.deadlineMs
          : "deadlineMs" in action
            ? action.deadlineMs
            : null;
      return [["request", action.kind, action.actionId, deadline ?? null]];
    }
    if (event.kind === "actionCompleted")
      return [["complete", event.settlement.actionKind, event.settlement.actionId]];
    if (event.kind === "developerWarning") return [["developerWarning", event.code]];
    return [];
  });
}

/** Step 5's immediate control choosing `choices` by draw ID: the oracle of a pause resolved with those outcomes. */
function immediate(choices: ReadonlyMap<number, RandomOutcome>): RandomControlOptions {
  return {
    decide: (view) => {
      const outcome = choices.get(view.drawId);
      return outcome === undefined ? NATURAL : { kind: "choose", outcome };
    },
  };
}

/** How the pausing control asks for the pause at a paused round's draw. */
const ASKS = [
  "suspend",
  "no decide",
  "an outcome the draw does not take",
  "a malformed decision",
] as const;
type Ask = (typeof ASKS)[number];

/**
 * A `mayPause` control: a pause, asked as `ask`, at each round of `paused`, the case's earlier choices, else natural;
 * `asked` counts each draw's questions.
 */
function pausing(
  drawCase: RoundCase,
  paused: ReadonlySet<number>,
  ask: Ask = "suspend",
  asked = new Map<number, number>(),
): GeneratedRandomOptions {
  const earlier = new Map(
    (drawCase.chosenBefore ?? []).map(([at, outcome]) => [STATES[at]!, outcome]),
  );
  if (ask === "no decide")
    // Without `decide` every selected draw pauses; the filter selects the paused rounds' site alone.
    return {
      randomControl: { mayPause: true, filter: { kinds: ["timerRepeat"], sites: [drawCase.site] } },
    };
  return {
    randomControl: {
      mayPause: true,
      decide(view: RandomDrawView) {
        asked.set(view.drawId, (asked.get(view.drawId) ?? 0) + 1);
        const outcome = earlier.get(view.drawId);
        if (outcome !== undefined) return { kind: "choose", outcome };
        if (!paused.has(view.drawId) || view.kind !== "timerRepeat") return NATURAL;
        if (ask === "an outcome the draw does not take")
          return { kind: "choose", outcome: { kind: "number", value: 99 } };
        if (ask === "a malformed decision") return JSON.parse('{ "kind": "pick" }');
        return { kind: "suspend" };
      },
    },
  };
}

const fresh = (
  build: GeneratedBuild<GeneratedLibrary>,
  drawCase: RoundCase,
  options?: GeneratedRandomOptions,
) => createFreshGeneratedSession(build, { seed: SEED, ...drawCase.fresh }, undefined, options);

/** Plays `drawCase` in `form` against its oracle, live, restored, forked and moved; with `meanwhile`, each operation too. */
async function playCase(drawCase: RoundCase, form: Form, meanwhile: boolean): Promise<void> {
  const play = drawCase.forms[form]!;
  const build = await built(drawCase.source, form);
  const other = await built(drawCase.source, form === "release" ? "debug" : "release");
  const pausedIds = new Set(play.pauses.map(({ at }) => STATES[at]!));
  const choices = new Map([
    ...(drawCase.chosenBefore ?? []).map(([at, outcome]) => [STATES[at]!, outcome] as const),
    ...play.pauses.flatMap(({ at, outcome }) =>
      outcome === "natural" ? [] : [[STATES[at]!, outcome] as const],
    ),
  ]);
  const after = play.after ?? [];

  // The oracle: step 5's immediate choice of the same outcomes.
  const oracle = fresh(build, drawCase, { randomControl: immediate(choices) });
  const oracleBefore = play.before.map((command) => perform(oracle, command));
  const oracleTrigger = perform(oracle, play.trigger);
  const oracleStanding = standing(oracle);
  const oracleAfter = after.map((command) => perform(oracle, command));

  const asked = new Map<number, number>();
  const session = fresh(build, drawCase, pausing(drawCase, pausedIds, "suspend", asked));
  assert.deepEqual(
    play.before.map((command) => perform(session, command)),
    oracleBefore,
  );
  const commands = [perform(session, play.trigger)];
  /** The first pause's restored, forked and moved sessions, which its resume must finish as the live one. */
  const firstBranches: GeneratedRuntimeSession[] = [];
  for (const [index, pause] of play.pauses.entries()) {
    const drawId = STATES[pause.at]!;
    const label = `pause ${index + 1}`;
    assert.deepEqual(shown(commands.at(-1)!), pause.events, label);
    assert.deepEqual(session.view().randomDraw, {
      drawId,
      site: drawCase.site,
      kind: "timerRepeat",
      support: { kind: "integer", ...drawCase.support },
      natural: session.view().randomDraw?.natural,
    });
    const { state } = session.inspectState();
    assert.equal(state.status, "waiting", label);
    assert.equal(state.rng.state, drawId, label);
    assert.equal(state.currentSessionTimeMs, pause.time, label);
    assert.deepEqual(state.randomControl?.pending, {
      draw: session.view().randomDraw,
      unit: "dueWork",
      root: pause.root,
      instructionBudget: null,
      instructionsUsed: null,
      eventsBefore: pause.eventsBefore ?? false,
      forced: [],
      builtinResults: [],
    });
    const request = { drawId, outcome: pause.outcome };
    if (index === 0) {
      assert.deepEqual(
        session.inspectState().chain.map((frame) => frame.kind),
        drawCase.chain ?? ["root"],
      );
      const saved = session.exportSave();
      checkGeneratedSave(build, saved);
      const stepped = pause.root === "step" || pause.root === "stepToEvent";
      assert.equal(savedAtDebugStop(saved), stepped);
      if (stepped) {
        assert.throws(() => checkGeneratedSave(other, saved), /read by a debug build/);
      }
      // Each way of asking for the pause stands at the same state; a refused outcome or decision says why.
      // Without `decide` no earlier draw is chosen, so that way is played where the command chooses none.
      const asks = meanwhile ? ASKS : [];
      for (const ask of asks.filter((way) => way !== "no decide" || !drawCase.chosenBefore)) {
        const asked = fresh(build, drawCase, pausing(drawCase, pausedIds, ask));
        play.before.forEach((command) => perform(asked, command));
        const result = perform(asked, play.trigger);
        assert.equal(asked.exportSave(), saved, ask);
        if (ask === "an outcome the draw does not take" || ask === "a malformed decision")
          assert.equal(result.randomRefusal?.drawId, drawId, ask);
        else assert.equal(result.randomRefusal, undefined, ask);
      }
      const restored = restoreGeneratedSession(
        build,
        saved,
        undefined,
        pausing(drawCase, pausedIds),
      );
      assert.equal(restored.exportSave(), saved);
      assert.deepEqual(restored.inspectState(), session.inspectState());
      const forked = session.fork(pausing(drawCase, pausedIds));
      const branches = firstBranches;
      branches.push(restored, forked);
      if (meanwhile)
        for (const branch of [session, ...branches])
          holdsWhilePending(branch, form === "release", drawId, saved, { build: other, stepped });
      if (!stepped) {
        const moved = restoreGeneratedSession(build, saved).forkInto(
          other,
          pausing(drawCase, pausedIds),
        );
        if (meanwhile)
          holdsWhilePending(moved, form !== "release", drawId, saved, { build, stepped });
        branches.push(moved);
      }
      // A restored, a forked and a moved session finish as the live one.
    }
    const resumed = session.resumeRandomDraw(request);
    assert.deepEqual(resumed.outcome, { kind: "resolved", forced: pause.outcome !== "natural" });
    for (const branch of firstBranches.splice(0)) {
      assert.deepEqual(branch.resumeRandomDraw(request), resumed);
      assert.deepEqual(branch.inspectState(), session.inspectState());
    }
    commands.push(resumed);
  }
  assert.equal(session.view().randomDraw, null);
  // A resume replays its paused draw and asks for each later one once, as the play asks for every draw.
  assert.deepEqual(
    [...asked.values()].filter((count) => count !== 1),
    [],
  );
  assert.deepEqual(shown(commands.at(-1)!), play.resumed);
  const { state } = session.inspectState();
  assert.equal(state.currentSessionTimeMs, play.finalTime);
  if (play.queued !== undefined) assert.equal(state.pendingTimerHandlers.length, play.queued);
  const stop = session.statementStop();
  assert.equal(stop === null ? undefined : stop.span.sl + 1, play.stopLine);
  const sequences = commands.flatMap((result) => result.events.map((event) => event.sequence));
  assert.deepEqual(
    sequences,
    sequences.map((_, index) => sequences[0]! + index),
  );
  // Against the immediate choice: the same events and receipts, state, later play and save.
  assert.deepEqual(
    commands.flatMap((result) => result.events),
    oracleTrigger.events,
  );
  assert.deepEqual(commands.flatMap(receipts), receipts(oracleTrigger));
  assert.deepEqual(standing(session), oracleStanding);
  assert.deepEqual(
    after.map((command) => perform(session, command)),
    oracleAfter,
  );
  assert.equal(session.exportSave(), oracle.exportSave());

  // Resumed naturally at every pause, and under a control that never pauses: no control's play.
  const plain = fresh(
    build,
    drawCase,
    drawCase.chosenBefore === undefined ? undefined : { randomControl: immediate(choices) },
  );
  play.before.forEach((command) => perform(plain, command));
  const plainTrigger = perform(plain, play.trigger);
  const natural = fresh(build, drawCase, pausing(drawCase, pausedIds));
  play.before.forEach((command) => perform(natural, command));
  const naturalCommands = [perform(natural, play.trigger)];
  for (let draw = natural.view().randomDraw; draw !== null; draw = natural.view().randomDraw)
    naturalCommands.push(natural.resumeRandomDraw({ drawId: draw.drawId, outcome: "natural" }));
  if (drawCase.chosenBefore === undefined) {
    assert.deepEqual(
      naturalCommands.flatMap((result) => result.events),
      plainTrigger.events,
    );
    assert.deepEqual(naturalCommands.flatMap(receipts), []);
    assert.deepEqual(standing(natural), standing(plain));
    const never = fresh(build, drawCase, {
      randomControl: { mayPause: true, decide: () => NATURAL },
    });
    play.before.forEach((command) => perform(never, command));
    assert.deepEqual(perform(never, play.trigger), plainTrigger);
    assert.equal(never.exportSave(), plain.exportSave());
  }
}

/** A case's first pause's root and its chain there: the pending guard reads neither, so one case of each checks it. */
const shape = (drawCase: RoundCase, form: Form) =>
  `${drawCase.forms[form]!.pauses[0]!.root} ${(drawCase.chain ?? ["root"]).join(" ")}`;

for (const drawCase of CASES)
  for (const form of ["release", "debug"] as const)
    if (drawCase.forms[form] !== undefined) {
      const meanwhile =
        CASES.find(
          (other) =>
            other.forms[form] !== undefined && shape(other, form) === shape(drawCase, form),
        ) === drawCase;
      const checks = meanwhile
        ? "the pause, every operation meanwhile, and its resumes"
        : "the pause and its resumes";
      test(`${drawCase.name} (${form}): ${checks}`, async () => {
        await playCase(drawCase, form, meanwhile);
      });
    }

test("every way a round is reached is a case in each form or is named with the reason it has none", () => {
  const missing: string[] = [];
  for (const reached of REACHED)
    for (const form of ["release", "debug"] as const) {
      const covered = CASES.some((drawCase) => {
        const play = drawCase.forms[form];
        return play !== undefined && (play.reached ?? drawCase.reached).includes(reached);
      });
      const named = IMPOSSIBLE[`${reached} in ${form}`] !== undefined;
      if (covered === named)
        missing.push(`${reached} in ${form}: ${covered ? "a case and named" : "neither"}`);
    }
  assert.deepEqual(missing, []);
});

/** The parts of a paused save the tests below edit. */
interface Saved {
  readonly state: {
    status: string;
    readonly rng: { state: number };
    randomControl: {
      forcedChoices: number;
      readonly pending: Record<string, unknown> & { readonly draw: Record<string, unknown> };
    };
  };
}

/** A session of `source` paused at its round drawing at generator step `at`, by an observation, with its save. */
async function pausedAt(source: string, form: Form, at = 1) {
  const build = await built(source, form);
  const session = createFreshGeneratedSession(
    build,
    { seed: SEED },
    undefined,
    pausing({ ...OBSERVED, source }, new Set([STATES[at]!])),
  );
  session.run();
  session.observeTime(1000);
  assert.equal(session.view().randomDraw?.drawId, STATES[at]);
  return {
    build,
    session,
    // EVIDENCE: the session's save, a paused one, as `exportSave` writes it.
    saved: JSON.parse(session.exportSave()) as Saved,
  };
}

test("a mayPause that is not a boolean is a TypeError before anything runs, at creation, a command and a resume", async () => {
  const build = await built(OBSERVED.source, "release");
  // A host's option the session's type does not take: `mayPause` is read before `decide`.
  const given: GeneratedRandomOptions = JSON.parse('{ "randomControl": { "mayPause": "yes" } }');
  assert.throws(
    () => createFreshGeneratedSession(build, { seed: SEED }, undefined, given),
    /mayPause must be a boolean/,
  );
  const { session } = await pausedAt(OBSERVED.source, "release");
  const text = session.exportSave();
  assert.throws(() => session.run(given), /mayPause must be a boolean/);
  assert.throws(
    () => session.resumeRandomDraw({ drawId: STATES[1], outcome: "natural" }, given),
    /mayPause must be a boolean/,
  );
  assert.equal(session.exportSave(), text);
});

test("a resume takes the control it is given: null leaves later rounds natural, step 5's cannot pause", async () => {
  // `OBSERVED`'s observation at 2500 ms reaches a second round after the first.
  const chosen: RandomOutcome = { kind: "number", value: 1 };
  const request = { drawId: STATES[1], outcome: chosen };
  const pausedTwice = async () => {
    const build = await built(OBSERVED.source, "release");
    const session = fresh(build, OBSERVED, pausing(OBSERVED, new Set([STATES[1]!, STATES[2]!])));
    session.run();
    session.observeTime(2500);
    assert.equal(session.view().randomDraw?.drawId, STATES[1]);
    return { build, session };
  };
  const { build, session: unpaused } = await pausedTwice();
  unpaused.resumeRandomDraw(request, { randomControl: null });
  assert.equal(unpaused.view().randomDraw, null);
  const oracle = fresh(build, OBSERVED, {
    randomControl: immediate(new Map([[STATES[1]!, chosen]])),
  });
  oracle.run();
  oracle.observeTime(2500);
  assert.equal(unpaused.exportSave(), oracle.exportSave());

  const { session: answered } = await pausedTwice();
  const suspend = { randomControl: { decide: () => ({ kind: "suspend" }) as const } };
  assert.throws(
    () => answered.resumeRandomDraw(request, suspend),
    (error: unknown) =>
      error instanceof RandomSuspendUnsupported && error.draw.drawId === STATES[2],
  );

  const { session: again } = await pausedTwice();
  again.resumeRandomDraw(request, pausing(OBSERVED, new Set([STATES[2]!])));
  assert.equal(again.view().randomDraw?.drawId, STATES[2]);
});

test("a resume request that does not fit the paused draw changes nothing", async () => {
  const { session } = await pausedAt(OBSERVED.source, "release");
  const saved = session.exportSave();
  const drawId = STATES[1]!;
  const refusals: [unknown, unknown][] = [
    [
      { drawId: drawId + 1, outcome: "natural" },
      { kind: "staleDraw", drawId },
    ],
    [
      "natural",
      {
        kind: "invalidOutcome",
        message:
          'A random draw request is { drawId, outcome }, with outcome "natural" or a chosen outcome.',
      },
    ],
    [
      { drawId: "x", outcome: "natural" },
      {
        kind: "invalidOutcome",
        message:
          'A random draw request is { drawId, outcome }, with outcome "natural" or a chosen outcome.',
      },
    ],
  ];
  for (const [request, outcome] of refusals) {
    const result = session.resumeRandomDraw(request);
    assert.deepEqual(result.outcome, outcome);
    assert.deepEqual(result.events, []);
    assert.equal(session.exportSave(), saved);
  }
  const outside = session.resumeRandomDraw({ drawId, outcome: { kind: "number", value: 4 } });
  assert.equal(outside.outcome.kind, "invalidOutcome");
  assert.equal(session.exportSave(), saved);
  session.resumeRandomDraw({ drawId, outcome: "natural" });
  assert.deepEqual(session.resumeRandomDraw({ drawId, outcome: "natural" }).outcome, {
    kind: "noPendingDraw",
  });
});
