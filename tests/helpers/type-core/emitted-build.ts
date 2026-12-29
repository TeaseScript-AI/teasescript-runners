// A plan played on its generated code, as `tools/probe.mjs --run` plays it, for the type core's test helpers that
// played it on the interpreter (#5139).
import vm from "node:vm";
import assert from "node:assert/strict";
import { DEBUG_PROGRAM_HEAD, PROGRAM_HEAD } from "../../../src/compiler/javascript/entries.js";
import { generateJavaScript } from "../../../src/compiler/javascript/generate.js";
import type { InstructionPlan } from "../../../src/plan/model.js";
import {
  type GeneratedBuild,
  loadBuild,
  type ProgramFunction,
} from "../../../src/runtime/chain/build.js";
import {
  createFreshGeneratedSession,
  type GeneratedEvent,
  type GeneratedRandomOptions,
  type GeneratedRuntimeSession,
  restoreGeneratedSession,
} from "../../../src/runtime/chain/session.js";
import type { GeneratedLibrary } from "../../../src/runtime/entries/library.js";
import type { RuntimeStatus } from "../../../src/runtime/snapshot/state.js";
import type { ImmediatePacingRuntimeOptions } from "../immediate-pacing-runtime.js";

/** Each plan's build in each form, generated and loaded once: a test runs one plan with many globals. */
const builds = {
  release: new WeakMap<InstructionPlan, GeneratedBuild<GeneratedLibrary>>(),
  debug: new WeakMap<InstructionPlan, GeneratedBuild<GeneratedLibrary>>(),
};

/**
 * `plan`'s build in `form`, as `tools/probe.mjs --run` loads it, but synchronously, since its callers return their runs:
 * the module's text is evaluated as a strict function body, its one export, the line `PROGRAM_HEAD` or
 * `DEBUG_PROGRAM_HEAD` (a constant holding that text is data on the line of the pool), returned instead of exported. A
 * plan the generator does not admit yet throws its `GenerationRefused`, which names the form.
 */
export function emittedBuild(
  plan: InstructionPlan,
  form: "release" | "debug" = "release",
): GeneratedBuild<GeneratedLibrary> {
  const known = builds[form].get(plan);
  if (known !== undefined) return known;
  const { module, table } = generateJavaScript(plan, form === "debug" ? { form } : {});
  const lines = module.split("\n");
  const [written, returned] =
    form === "debug"
      ? [DEBUG_PROGRAM_HEAD, "return function program(rt, d) {"]
      : [PROGRAM_HEAD, "return function program(rt) {"];
  const head = lines.indexOf(written);
  if (head === -1 || lines.indexOf(written, head + 1) !== -1)
    throw new TypeError("A generated module must hold its program's head line once.");
  lines[head] = returned;
  const body = `"use strict";\n${lines.join("\n")}`;
  // EVIDENCE: the body returns the module's `program`, the default export its head line writes.
  const program = vm.compileFunction(body)() as ProgramFunction<GeneratedLibrary>;
  const build = loadBuild(plan, table, program);
  builds[form].set(plan, build);
  return build;
}

/** A fresh session of `plan`'s build in `form` at zero reading time, with `fresh`'s other options, not yet run. */
export function emittedSession(
  plan: InstructionPlan,
  form: "release" | "debug" = "release",
  fresh: ImmediatePacingRuntimeOptions = {},
): GeneratedRuntimeSession {
  return createFreshGeneratedSession(emittedBuild(plan, form), {
    ...fresh,
    baseDelayMs: 0,
    delayPerWordMs: 0,
    delayPerCharacterMs: 0,
  });
}

/**
 * A fresh session of `plan`'s build at zero reading time, run to its first stop (its end, a failure or a wait), as the
 * interpreter's `run` ran it, with the run's random `options` and the host's `builtins`: the session's status then, the
 * run's events, and the session, to read its state.
 */
export function firstStop(
  plan: InstructionPlan,
  fresh: ImmediatePacingRuntimeOptions = {},
  options?: GeneratedRandomOptions,
  builtins?: Parameters<typeof createFreshGeneratedSession>[2],
): {
  readonly status: RuntimeStatus;
  readonly events: readonly GeneratedEvent[];
  readonly session: GeneratedRuntimeSession;
} {
  const session = createFreshGeneratedSession(
    emittedBuild(plan),
    { ...fresh, baseDelayMs: 0, delayPerWordMs: 0, delayPerCharacterMs: 0 },
    builtins,
  );
  const { events } = session.run(options);
  return { status: session.view().status, events, session };
}

/** What `events` say, in order. */
export function saidTexts(events: readonly GeneratedEvent[]): string[] {
  return events.flatMap((event) => (event.kind === "say" ? [event.text] : []));
}

/**
 * `plan` at zero reading time from `fresh`, saved before its first run and restored (the save read back as written), run
 * to its first stop as a fresh session runs: the restored run's status and events, which must be the fresh run's.
 */
export function unstartedResumed(plan: InstructionPlan, fresh: ImmediatePacingRuntimeOptions = {}) {
  const direct = emittedSession(plan, "release", fresh);
  const save = direct.exportSave();
  const restored = restoreGeneratedSession(emittedBuild(plan), save);
  assert.equal(restored.exportSave(), save, "an unstarted session's save reads back as written");
  const { events } = restored.run();
  assert.deepEqual(events, direct.run().events);
  assert.equal(restored.view().status, direct.view().status);
  return { status: restored.view().status, events };
}

/**
 * `plan`, which never waits, played on its debug build at zero reading time to its end, and again saved at each
 * statement stop in turn, restored (its save read back as written) and run on: each such play must give the whole one's
 * events and end as it does, with its save. The whole play's events must rise in sequence and it must have a stop. The
 * whole play's status, events, failure and session, and how many stops it has.
 */
export function everyStopResumed(plan: InstructionPlan, fresh: ImmediatePacingRuntimeOptions = {}) {
  const build = emittedBuild(plan, "debug");
  const start = () => emittedSession(plan, "debug", fresh);
  const whole = start();
  const events = whole.run().events;
  const ending = { status: whole.view().status, failure: whole.view().failure };
  assert.notEqual(ending.status, "waiting", "a play that never waits");
  for (let index = 1; index < events.length; index += 1)
    assert.ok(events[index]!.sequence > events[index - 1]!.sequence, `event ${index} in sequence`);
  let stops = 0;
  for (let at = 1; ; at += 1) {
    const session = start();
    const before = [...session.step().events, ...session.run().events];
    for (let step = 1; step < at && session.statementStop() !== null; step += 1)
      before.push(...session.step().events);
    if (session.statementStop() === null) break;
    stops += 1;
    const save = session.exportSave();
    const restored = restoreGeneratedSession(build, save);
    const context = `restored at statement stop ${at}`;
    assert.equal(restored.exportSave(), save, context);
    const after = restored.runOn().events;
    assert.deepEqual(
      { status: restored.view().status, failure: restored.view().failure },
      ending,
      context,
    );
    assert.deepEqual([...before, ...after], events, context);
    assert.equal(restored.exportSave(), whole.exportSave(), context);
  }
  assert.ok(stops > 0, "a play with a statement stop");
  return { ...ending, events, stops, session: whole };
}
