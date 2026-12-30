import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileProject } from "../../../src/compiler.js";
import { generateJavaScript } from "../../../src/compiler/javascript/generate.js";
import {
  type GeneratedBuild,
  loadBuild,
  type ProgramFunction,
} from "../../../src/runtime/chain/build.js";
import {
  createFreshGeneratedSession,
  type GeneratedRunResult,
  type GeneratedRuntimeSession,
  restoreGeneratedSession,
} from "../../../src/runtime/chain/session.js";
import { RANDOM_DRAW_KINDS } from "../../../src/language-facts.js";
import type { GeneratedLibrary } from "../../../src/runtime/entries/library.js";
import { RuntimeSessionError } from "../../../src/runtime/errors.js";
import {
  checkedOutcome,
  RandomDecisionError,
  RandomInvalidDecision,
  RandomInvalidOutcome,
  RandomSuspendUnsupported,
  type RandomChoiceReceipt,
  type RandomControlOptions,
  type RandomDrawKind,
  type RandomDrawView,
  type RandomOutcome,
  replayRandomChoices,
} from "../../../src/runtime/random/random-control.js";
import { CASES, type DrawCase, IMPOSSIBLE, PLACES, type Step } from "./chosen-outcomes.cases.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// A host answers each draw of a session of generated code at once (#3027 step 5,
// docs/runtime/DEBUGGING.md#controlled-randomness): every case of `chosen-outcomes.cases.ts`, in both build forms, under
// every answer. A natural answer and an unselected draw play as no control does; a chosen outcome replaces only the
// result, gets a receipt that replays, and is counted; every other answer ends the session by its named fault.

const SEED = 7;
/** The generator's states from the seed, by the published xorshift32 steps: the ID of each draw in order. */
const STATES = ((): number[] => {
  const states = [SEED];
  for (let step = 0; step < 4; step++) {
    let state = states[step]!;
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    states.push(state >>> 0);
  }
  return states;
})();

const ANSWERS = [
  "natural",
  "choose",
  "choose the natural outcome",
  "unselected",
  "suspend",
  "an outcome the draw does not take",
  "malformed",
  "decide throws",
] as const;
type Answer = (typeof ANSWERS)[number];

/** The named fault each refusing answer ends the session with. */
const FAULTS: Partial<Record<Answer, abstract new (...args: never[]) => Error>> = {
  suspend: RandomSuspendUnsupported,
  "an outcome the draw does not take": RandomInvalidOutcome,
  malformed: RandomInvalidDecision,
  "decide throws": RandomDecisionError,
};

/** `drawCase`'s own build in `form`: each case is built apart, since two cases may share a kind, place and site. */
async function built(
  drawCase: DrawCase,
  form: "release" | "debug",
): Promise<GeneratedBuild<GeneratedLibrary>> {
  const label = `${drawCase.kind} ${drawCase.place} ${drawCase.site} ${form}`;
  const { diagnostics, plan } = compileProject(
    Object.entries(drawCase.files).map(([path, source]) => ({ path, source })),
    drawCase.images === undefined ? {} : { images: drawCase.images },
  );
  assert.deepEqual(
    diagnostics.filter((diagnostic) => diagnostic.severity === "error"),
    [],
    label,
  );
  assert.ok(plan !== null);
  const { module, table } = generateJavaScript(plan, form === "debug" ? { form } : {});
  const imported: unknown = await import(
    `data:text/javascript;base64,${Buffer.from(module).toString("base64")}`
  );
  assert.ok(typeof imported === "object" && imported !== null && "default" in imported);
  // EVIDENCE: `PROGRAM_HEAD` writes `program(rt)` as the module's default export.
  return loadBuild(plan!, table, imported.default as ProgramFunction<GeneratedLibrary>);
}

function perform(session: GeneratedRuntimeSession, steps: readonly Step[]): GeneratedRunResult[] {
  return steps.map((step) =>
    step.op === "run"
      ? session.run()
      : step.op === "observeTime"
        ? session.observeTime(step.at, step.reports ?? [])
        : session.reportMediaLoad(step.id, step.report),
  );
}

/** What the play shows of the draw's outcome, read as the case says. */
function observed(
  drawCase: DrawCase,
  session: GeneratedRuntimeSession,
  results: readonly GeneratedRunResult[],
): string {
  const state = session.inspectState().state;
  const events = results.flatMap((result) => result.events);
  if (drawCase.observed === "say") {
    const said = events.flatMap((event) =>
      event.kind === "say" ? [/^=(.*)=$/.exec(event.text)?.[1]] : [],
    );
    return String(said.filter((text) => text !== undefined).at(-1));
  }
  if (drawCase.observed === "stage") return String(state.stageImage);
  if (drawCase.observed === "requested") {
    const requested = events
      .flatMap((event) => (event.kind === "actionRequested" ? [event.action] : []))
      .at(-1)!;
    const deadline =
      requested.kind === "timer"
        ? requested.timer.deadlineMs
        : "deadlineMs" in requested
          ? requested.deadlineMs
          : null;
    return String(deadline! - state.currentSessionTimeMs);
  }
  const timer = state.backgroundActions
    .flatMap((action) =>
      action.kind === "timer" && action.timer.range !== null ? [action.timer] : [],
    )
    .at(-1)!;
  return String(drawCase.observed === "timer deadline" ? timer.deadlineMs : timer.remainingMs);
}

/** The draw a refusing fault carries. */
function drawOf(error: unknown): RandomDrawView | null {
  return error instanceof RandomSuspendUnsupported ||
    error instanceof RandomInvalidOutcome ||
    error instanceof RandomInvalidDecision
    ? error.draw
    : null;
}

/** An outcome of another kind than the support takes, which `checkedOutcome` refuses. */
function outside(view: RandomDrawView): RandomOutcome {
  return view.support.kind === "order"
    ? { kind: "number", value: 0 }
    : { kind: "order", order: [0] };
}

function control(drawCase: DrawCase, answer: Answer, seen: RandomDrawView[]): RandomControlOptions {
  const kinds: readonly RandomDrawKind[] =
    answer === "unselected" ? [drawCase.kind === "random" ? "chance" : "random"] : [drawCase.kind];
  return {
    filter: { kinds },
    decide(view) {
      seen.push(view);
      if (answer === "natural") return { kind: "natural" };
      if (answer === "suspend") return { kind: "suspend" };
      if (answer === "malformed") return JSON.parse('{ "kind": "pick" }');
      if (answer === "decide throws") throw new Error("host stopped");
      if (answer === "an outcome the draw does not take")
        return { kind: "choose", outcome: outside(view) };
      if (answer === "choose the natural outcome") {
        if (view.natural.kind === "failure")
          throw new Error("Each case's natural result is an outcome.");
        return { kind: "choose", outcome: view.natural };
      }
      return { kind: "choose", outcome: drawCase.chosen };
    },
  };
}

async function playCase(drawCase: DrawCase, form: "release" | "debug"): Promise<void> {
  const build = await built(drawCase, form);
  const fresh = { seed: SEED, ...drawCase.fresh };
  const expectedView = {
    drawId: STATES[drawCase.drawsBefore],
    site: drawCase.site,
    kind: drawCase.kind,
    support: drawCase.support,
  };
  if (drawCase.startValueFault) {
    // The start value fails before any host is asked, whatever the answer would be.
    const seen: RandomDrawView[] = [];
    const session = createFreshGeneratedSession(build, fresh, undefined, {
      randomControl: control(drawCase, "choose", seen),
    });
    const events = perform(session, drawCase.after).flatMap((result) => result.events);
    assert.deepEqual(
      events.map((event) => (event.kind === "runtimeFailure" ? event.code : event.kind)),
      ["TSR067"],
    );
    assert.deepEqual(seen, []);
    return;
  }
  const original = createFreshGeneratedSession(build, fresh);
  perform(original, drawCase.before);
  const save = original.exportSave();
  const plain = restoreGeneratedSession(build, save);
  const plainResults = perform(plain, drawCase.after);
  const naturalShown = observed(drawCase, plain, plainResults);
  assert.notEqual(
    naturalShown,
    drawCase.shown,
    "the chosen outcome is another than the natural one",
  );

  for (const answer of ANSWERS) {
    const seen: RandomDrawView[] = [];
    const randomControl = control(drawCase, answer, seen);
    const session = restoreGeneratedSession(build, save, undefined, { randomControl });
    const fault = FAULTS[answer];
    if (fault !== undefined) {
      assert.throws(
        () => perform(session, drawCase.after),
        (error: unknown) => {
          assert.ok(error instanceof fault, `${answer}: ${String(error)}`);
          if (error instanceof RandomDecisionError)
            assert.ok(
              error.cause instanceof Error && error.cause.message === "host stopped",
              answer,
            );
          else {
            const draw = drawOf(error);
            assert.deepEqual(draw, seen[0], answer);
            const { natural: _natural, ...view } = draw!;
            assert.deepEqual(view, expectedView, answer);
            assert.ok(Object.isFrozen(draw) && Object.isFrozen(draw!.support), answer);
          }
          if (error instanceof RandomInvalidOutcome)
            assert.equal(error.reason, checkedOutcome(drawCase.support, outside(seen[0]!)), answer);
          return true;
        },
        answer,
      );
      assert.equal(seen.length, 1, answer);
      assert.throws(() => session.view(), RuntimeSessionError, answer);
      continue;
    }
    const results = perform(session, drawCase.after);
    const receipts = results.flatMap((result) => result.randomChoices ?? []);
    if (answer === "unselected") assert.deepEqual(seen, [], answer);
    else {
      assert.equal(seen.length, 1, answer);
      const { natural, ...view } = seen[0]!;
      assert.deepEqual(view, expectedView, answer);
      assert.ok(Object.isFrozen(seen[0]) && Object.isFrozen(seen[0]!.support), answer);
      assert.notEqual(natural.kind, "failure", answer);
    }
    if (answer === "natural" || answer === "unselected") {
      assert.deepEqual(results, plainResults, answer);
      assert.equal(session.exportSave(), plain.exportSave(), answer);
      continue;
    }
    const natural = seen[0]!.natural;
    if (natural.kind === "failure") throw new Error("Each case's natural result is an outcome.");
    const outcome = answer === "choose" ? drawCase.chosen : natural;
    const expectedReceipts: RandomChoiceReceipt[] = [
      { drawId: expectedView.drawId!, site: drawCase.site, kind: drawCase.kind, outcome },
    ];
    assert.deepEqual(receipts, expectedReceipts, answer);
    assert.equal(
      observed(drawCase, session, results),
      answer === "choose" ? drawCase.shown : naturalShown,
      answer,
    );
    assert.equal(session.view().forcedRandomChoices, 1, answer);
    assert.deepEqual(
      session.inspectState().state.randomControl,
      { forcedChoices: 1, pending: null },
      answer,
    );
    if (answer === "choose the natural outcome")
      assert.deepEqual(
        results.map((result) => result.events),
        plainResults.map((result) => result.events),
        answer,
      );
    const replay = restoreGeneratedSession(build, save, undefined, {
      randomControl: replayRandomChoices(receipts),
    });
    assert.deepEqual(perform(replay, drawCase.after), results, answer);
    assert.equal(replay.exportSave(), session.exportSave(), answer);
  }
}

// A case's name is its own: two cases at one site (a glob's `call` and `goto`) are numbered, so a list can name each.
const named = new Map<string, number>();
for (const drawCase of CASES) {
  const site = `${drawCase.kind} at ${drawCase.place} (${drawCase.site})`;
  const count = (named.get(site) ?? 0) + 1;
  named.set(site, count);
  test(`${site}${count === 1 ? "" : `, case ${count}`}: every answer, both forms`, async () => {
    await playCase(drawCase, "release");
    await playCase(drawCase, "debug");
  });
}

test("every draw kind at every place is a case or is named with the reason it has none", () => {
  const key = (kind: string, place: string) => `${kind} at ${place}`;
  const cases = new Set(CASES.map(({ kind, place }) => key(kind, place)));
  const impossible = new Map(
    IMPOSSIBLE.map(({ kind, place, reason }) => [key(kind, place), reason]),
  );
  assert.equal(impossible.size, IMPOSSIBLE.length, "a combination without a case is named once");
  const missing: string[] = [];
  for (const kind of RANDOM_DRAW_KINDS)
    for (const place of PLACES) {
      const name = key(kind, place);
      if (cases.has(name) === impossible.has(name)) missing.push(name);
    }
  assert.deepEqual(
    missing,
    [],
    "each combination is exactly one of a case and one named without a case",
  );
  for (const name of [...cases, ...impossible.keys()])
    assert.ok(
      RANDOM_DRAW_KINDS.some((kind) => PLACES.some((place) => key(kind, place) === name)),
      `${name} is of the lists`,
    );
});
