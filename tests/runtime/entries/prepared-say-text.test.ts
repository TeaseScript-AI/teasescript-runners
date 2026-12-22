import assert from "node:assert/strict";
import { testPlace } from "../../helpers/resume-place.js";

import { ProgramTable } from "../../../src/compiler/javascript/places.js";
import { escapeMarkup } from "../../../src/message-markup.js";
import { loadBuild } from "../../../src/runtime/chain/build.js";
import {
  createFreshGeneratedSession,
  type GeneratedRuntimeSession,
  restoreGeneratedSession,
} from "../../../src/runtime/chain/session.js";
import { validatedPlanSha256 } from "../../../src/runtime/debug/source-sidecar.js";
import { RUNTIME_ABI } from "../../../src/runtime/entries/library.js";
import type { RuntimeCapabilities } from "../../../src/runtime/host-data/capabilities.js";
import type { SayConstant } from "../../../src/runtime/entries/say.js";
import { RuntimeFault } from "../../../src/runtime/errors.js";
import { fromCanonical } from "../../../src/runtime/native/values/codec.js";
import { compileValidPlan } from "../../helpers/compile-valid-plan.js";
import { directState } from "../../helpers/expected-play/direct-state.js";
import { expectedTest } from "../../helpers/expected-play/expected-play.js";
import {
  type WaitingFixture,
  waitingFixture,
} from "../../helpers/generated-waiting/waiting-side.js";
import { playFixture } from "./hand-written.js";

// A say's prepared text (`prepareSayText`, and a `say` given it): the waiting fixtures for a say paced by a call, played
// from the generator's output and checked against their expected rows, and the entries called directly where no valid
// plan reaches a failure.

const test = expectedTest(import.meta.url);

const FRESH = { seed: 7 };

/** A fresh session of `fixture`, run to its first stop. */
function started(fixture: WaitingFixture): GeneratedRuntimeSession {
  const running = createFreshGeneratedSession(
    loadBuild(fixture.plan, fixture.table, fixture.program),
    FRESH,
  );
  running.run();
  return running;
}

/** The texts of the say events `running` gives as it settles each stop and runs on, to its end. */
function saidToEnd(running: GeneratedRuntimeSession): string[] {
  const said: string[] = [];
  for (let turn = 0; turn < 5 && running.view().status === "waiting"; turn += 1) {
    const action = running.view().foregroundAction;
    assert.ok(action !== null && (action.kind === "delay" || action.kind === "chatPacingGate"));
    running.observeTime(action.deadlineMs);
    for (const event of running.run().events) if (event.kind === "say") said.push(event.text);
  }
  return said;
}

/** A defect of the entries: a plain error, no fault of the script, whose message `message` matches. */
const defect = (message: RegExp) => (error: unknown) =>
  error instanceof Error && !(error instanceof RuntimeFault) && message.test(error.message);

/** `running`'s save, restored on `fixture`'s build: it writes the same save again. */
function restored(
  fixture: WaitingFixture,
  running: GeneratedRuntimeSession,
): GeneratedRuntimeSession {
  const text = running.exportSave();
  const again = restoreGeneratedSession(
    loadBuild(fixture.plan, fixture.table, fixture.program),
    text,
  );
  assert.equal(again.exportSave(), text);
  return again;
}

test("a say's own prepared text, held while its pacing's callee waits, shows as today's, with its speaker and presentation, also saved and continued at each stop", async () => {
  const trace = await playFixture("prepared-text", FRESH, {
    record: { answers: 5 },
    continued: true,
  });
  assert.equal(trace.ending, "halted");
});

test("while the callee waits, the caller's slot holds the prepared text: its save, a fork and the session each go on to show it", async () => {
  const fixture = await waitingFixture("prepared-text");
  const running = started(fixture);
  const [caller, callee] = running.inspectState().chain;
  assert.equal(callee?.kind, "function");
  assert.equal(caller?.place, 12);
  const text = caller?.slots[3];
  assert.ok(typeof text === "string" && /^Hi [abc] \*now\*$/u.test(text), String(text));
  // The message shows the prepared text's markup parsed.
  const shown = text.replace("*now*", "now");
  const saved = restored(fixture, running);
  assert.equal(saved.inspectState().chain[0]?.slots[3], text);
  const fork = running.fork();
  assert.deepEqual(saidToEnd(saved), [shown]);
  assert.deepEqual(saidToEnd(fork), [shown]);
  assert.deepEqual(saidToEnd(running), [shown]);
});

test("a say that fails after its text was prepared fails as today's: the text's draw stays, its slot holds the text", async () => {
  const trace = await playFixture("prepared-text-fault", FRESH, {
    record: { answers: 5 },
    continued: true,
  });
  assert.equal(trace.ending, "failed");
  const fixture = await waitingFixture("prepared-text-fault");
  const running = started(fixture);
  const { state, chain } = running.inspectState();
  assert.equal(state.failure?.code, "TSR050");
  // The projection drops temporaries and slots: the failed frame's text is the interpreter's failed temporary, "a"
  // (recorded once from the interpreter, its `prepareSayText` temporary after the failed run).
  const kept = "a";
  assert.equal(chain[0]?.slots[2], kept);
  // Its save holds the failed frame's text, and is restored as it was.
  assert.equal(restored(fixture, running).inspectState().chain[0]?.slots[2], kept);
});

test("a field's prepared text is today's field text: a list fails with TSR021, where a say's shows its notation", async () => {
  // The ask's question, a call that waits, is prepared as a field's text; the host gives it a list. The row holds the
  // say's notation and the field's failure, also after a restore at each stop.
  const trace = await playFixture("prepared-text-field", FRESH, {
    record: { answers: 5 },
    continued: true,
    warnings: ["TSV078"],
    host: (): RuntimeCapabilities["builtins"] => ({
      hostThing: () => ({ kind: "list", items: ["a", "b"] }),
    }),
  });
  assert.equal(trace.ending, "failed");
});

/**
 * One session's library over a fresh state of a plan whose place 0 is a say that stages selectively, a say that stages
 * the whole state (`false`, its text a host call), or an exit (`"none"`).
 */
function direct(selective: boolean | "none" = true) {
  const plan =
    selective === "none"
      ? compileValidPlan("exit")
      : selective
        ? compileValidPlan('say "a", instant\nexit')
        : compileValidPlan("say hostThing(), instant\nexit", { builtins: ["hostThing"] });
  const { rt, state } = directState(plan, { fresh: FRESH });
  return { rt, state, events: state.events };
}

/** An unset slot as generated code reads it: `undefined`, which no native value is. */
// EVIDENCE: fixture: the value the type refuses is the one an unset slot gives generated code at run time.
const UNSET = undefined as never;

const PREPARED: SayConstant = {
  selective: true,
  pacing: "instant",
  skipPolicy: null,
  literal: false,
  text: 0,
  speaker: null,
  prepared: false,
  presentation: false,
  preparedText: true,
};

test("a prepared text that is no text is today's internal TSR052 at the say, and changes nothing", () => {
  const { rt, state, events } = direct();
  const before = JSON.stringify(state.snapshot);
  assert.throws(
    () => rt.say(PREPARED, 0, 5),
    (error: unknown) =>
      error instanceof RuntimeFault &&
      error.code === "TSR052" &&
      error.place === 0 &&
      error.message.includes("The prepared text of a say is invalid."),
  );
  assert.equal(JSON.stringify(state.snapshot), before);
  assert.deepEqual(events, []);
});

test("a say shows each prepared text it is given at one place, parsing a changed one again", () => {
  const { rt, events } = direct();
  rt.say(PREPARED, 0, "*one*");
  rt.say(PREPARED, 0, "*one*");
  rt.say(PREPARED, 0, "two");
  const said = events.flatMap((event) => (event.kind === "say" ? [event] : []));
  assert.deepEqual(
    said.map((event) => event.text),
    ["one", "one", "two"],
  );
  assert.equal(said[0]!.content, said[1]!.content);
});

test("a say's constant that its operands or its plan contradict is a defect, named before anything is staged", () => {
  const { rt, state, events } = direct();
  const whole = direct(false);
  const none = direct("none");
  let stages = 0;
  for (const counted of [state, whole.state, none.state]) {
    const stage = counted.stage;
    counted.stage = function (selective) {
      stages += 1;
      return stage.call(this, selective);
    };
  }
  const before = JSON.stringify(state.snapshot);
  const cases: [() => void, RegExp][] = [
    [() => rt.say(PREPARED, 0, () => "a"), /prepared text was given a text callback/u],
    [() => rt.say({ ...PREPARED, preparedText: false }, 0, "a"), /given no text callback/u],
    // An unset slot, which generated code passes as it is.
    [() => rt.say(PREPARED, 0, UNSET), /its slot is unset/u],
    [() => rt.say({ ...PREPARED, literal: true }, 0, "a"), /cannot have a literal text/u],
    [
      () => rt.say({ ...PREPARED, selective: false }, 0, "a"),
      /^The say at place 0 has selective: false in its constant, but its plan's say stages selectively/u,
    ],
    // A value-paced say without its pacing callback, and an instant and a smart one given one.
    [
      () => rt.say({ ...PREPARED, pacing: "value", resume: testPlace(1) }, 0, "a"),
      /^A say's pacing operand does not match its constant/u,
    ],
    [
      () => rt.say(PREPARED, 0, "a", () => 1),
      /^A say's pacing operand does not match its constant/u,
    ],
    [
      () => rt.say({ ...PREPARED, pacing: "smart", resume: testPlace(1) }, 0, "a", () => 1),
      /^A say's pacing operand does not match its constant/u,
    ],
    [
      () => rt.say({ ...PREPARED, resume: testPlace(1) }, 0, "a"),
      /^An instant say's constant has a resume place/u,
    ],
  ];
  for (const [call, message] of cases) assert.throws(call, defect(message));
  assert.throws(
    () => whole.rt.say(PREPARED, 0, "a"),
    defect(
      /^The say at place 0 has selective: true in its constant, but its plan's say stages the whole state/u,
    ),
  );
  assert.throws(() => none.rt.say(PREPARED, 0, "a"), defect(/^Place 0 is no say's place/u));
  assert.equal(stages, 0);
  assert.equal(JSON.stringify(state.snapshot), before);
  assert.deepEqual(events, []);
});

test("prepareSayText gives the text a say or a field shows, on the session's state, and fails at its place", () => {
  const { rt, state, events } = direct();
  const before = JSON.stringify(state.snapshot);
  const list = fromCanonical({ kind: "list", items: ["a", 2] });
  assert.equal(rt.prepareSayText({ field: false }, 0, list), escapeMarkup('["a", 2]'));
  assert.equal(rt.prepareSayText({ field: true }, 0, 2.5), "2.5");
  assert.throws(
    () => rt.prepareSayText({ field: true }, 0, list),
    (error: unknown) =>
      error instanceof RuntimeFault && error.code === "TSR021" && error.place === 0,
  );
  assert.equal(JSON.stringify(state.snapshot), before);
  assert.deepEqual(events, []);
});

test("a build takes each place's say staging once: whole for a say whose text calls the host, selective for another", () => {
  const plan = compileValidPlan('say hostThing(), instant\nsay "a", instant\nexit', {
    builtins: ["hostThing"],
  });
  const table = new ProgramTable(plan, validatedPlanSha256(plan));
  const places = [0, 1, 2].map((index) => table.place(index));
  assert.deepEqual(places, [0, 1, 2]);
  const build = loadBuild(plan, { ...table.table(), runtimeAbi: RUNTIME_ABI }, () => ({
    files: [],
    functions: {},
  }));
  assert.deepEqual(build.saySelective, [false, true, undefined]);
});
