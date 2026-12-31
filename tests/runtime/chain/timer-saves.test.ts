import assert from "node:assert/strict";
import baseTest from "node:test";

import { generateJavaScript } from "../../../src/compiler/javascript/generate.js";
import {
  type GeneratedBuild,
  loadBuild,
  type ProgramFunction,
} from "../../../src/runtime/chain/build.js";
import {
  createFreshGeneratedSession,
  type GeneratedEvent,
  type GeneratedRuntimeSession,
  restoreGeneratedSession,
} from "../../../src/runtime/chain/session.js";
import type { GeneratedLibrary } from "../../../src/runtime/entries/library.js";
import type { FreshRuntimeOptions } from "../../../src/runtime/snapshot/state.js";
import { compileValidPlan } from "../../helpers/compile-valid-plan.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// A timer's state in a save of generated code and what a late observation gives, each save read back at every step.

/** No reading times. */
const IMMEDIATE = { seed: 0x1234_5678, baseDelayMs: 0, delayPerWordMs: 0, delayPerCharacterMs: 0 };

async function generated(
  source: string,
  warnings: readonly string[] = [],
): Promise<GeneratedBuild<GeneratedLibrary>> {
  const plan = compileValidPlan(source, {}, warnings);
  const { module, table } = generateJavaScript(plan);
  const imported: unknown = await import(
    `data:text/javascript;base64,${Buffer.from(module).toString("base64")}`
  );
  assert.ok(typeof imported === "object" && imported !== null && "default" in imported);
  // EVIDENCE: `PROGRAM_HEAD` writes `program(rt)` as the module's default export.
  return loadBuild(plan, table, imported.default as ProgramFunction<GeneratedLibrary>);
}

/** A session of generated code that runs when made and is saved and read back after every step, the save unchanged. */
class Play {
  readonly events: GeneratedEvent[] = [];
  #session: GeneratedRuntimeSession;

  private constructor(
    readonly build: GeneratedBuild<GeneratedLibrary>,
    fresh: FreshRuntimeOptions,
  ) {
    this.#session = createFreshGeneratedSession(build, fresh);
    this.run();
  }

  /**
   * A play of `source`, which gives `warnings`, with no reading times unless `pacing`, as today's tests' `Session` made
   * one.
   */
  static async of(
    source: string,
    fresh: FreshRuntimeOptions = {},
    pacing = false,
    warnings: readonly string[] = [],
  ): Promise<Play> {
    return new Play(
      await generated(source, warnings),
      pacing ? { seed: IMMEDIATE.seed, ...fresh } : { ...IMMEDIATE, ...fresh },
    );
  }

  get session(): GeneratedRuntimeSession {
    return this.#session;
  }

  run(): this {
    this.events.push(...this.#session.run().events);
    this.#restore();
    return this;
  }

  at(nowMs: number): this {
    const observed = this.#session.observeTime(nowMs);
    assert.equal(observed.outcome.kind, "observed");
    this.events.push(...observed.events);
    this.#restore();
    return this.run();
  }

  save(): string {
    return this.#session.exportSave();
  }

  /** Continues from `text`, a save of this build, read back as the play's own saves are. */
  restore(text: string): this {
    this.#session = restoreGeneratedSession(this.build, text);
    this.#restore();
    return this;
  }

  state() {
    return this.#session.inspectState().state;
  }

  timers() {
    return this.state().backgroundActions.flatMap((action) =>
      action.kind === "timer" ? [action] : [],
    );
  }

  said(): string[] {
    return this.events.flatMap((event) => (event.kind === "say" ? [event.text] : []));
  }

  #restore(): void {
    const save = this.#session.exportSave();
    this.#session = restoreGeneratedSession(this.build, save);
    assert.equal(this.#session.exportSave(), save, "a save reads back to itself");
  }
}

test("pausing an overdue round stays paused", async () => {
  const paused = (
    await Play.of(
      "let t = timer(duration: 1 s, async: true, repeat: true) { t.pause() }\nwait 10 s\nexit",
    )
  ).at(3_000);
  const pausedTimer = paused.timers()[0]!.timer;
  assert.equal(pausedTimer.state, "paused", "pausing an overdue round ends it and stays paused");
  assert.equal(pausedTimer.remainingMs, 1_000);
});

test("a late observation replays the script at scene time", async () => {
  const source = 'wait 1 s\nsay "done", instant\nwait 1 s\nsay "later"\nexit';
  const late = (await Play.of(source)).at(5_000);
  const delays = late.events.flatMap((event) =>
    event.kind === "actionCompleted" && event.settlement.actionKind === "delay"
      ? [event.settlement.completedAtMs]
      : [],
  );
  assert.deepEqual(delays, [1_000, 2_000], "every delay settles at its deadline");
  assert.deepEqual(late.said(), ["done", "later"]);
  const onTime = await Play.of(source);
  for (const nowMs of [1_000, 2_000, 5_000]) onTime.at(nowMs);
  assert.equal(late.save(), onTime.save());

  const waiting = await Play.of('wait 1 s\nsay "done"\nexit');

  // Observed but not yet replayed: the script is runnable at the delay deadline behind the horizon.
  waiting.session.observeTime(5_000);
  const held = waiting.state();
  assert.equal(held.status, "running");
  assert.equal(held.currentSessionTimeMs, 1_000);
  assert.equal(held.observedSessionTimeMs, 5_000);
  waiting.restore(waiting.save());
});

test("skipped rounds keep tie order, termination and restorable rounds", async () => {
  const onTime = async (
    source: string,
    horizonMs: number,
    initialSessionTimeMs = 0,
    warnings: readonly string[] = [],
  ) => {
    const play = await Play.of(source, { initialSessionTimeMs }, false, warnings);
    for (let guard = 0; play.state().observedSessionTimeMs < horizonMs; guard += 1) {
      assert.ok(guard < 100, "on-time schedule must reach the horizon");
      const deadlines = play
        .timers()
        .map((action) => action.timer.deadlineMs)
        .filter((deadline): deadline is number => deadline !== null);
      play.at(Math.min(horizonMs, ...deadlines));
    }
    return play;
  };
  const tie =
    'function show {\n  if t.remaining == 0 ms { say "due", 0 s }\n  else { say "next round", 0 s }\n}\ntimer async 1 ms { show() }\nlet t = timer(duration: 1 ms, async: true, repeat: true)\nwait 10 ms\nexit';
  assert.deepEqual((await onTime(tie, 1, 0, [])).said(), ["due"]);
  assert.deepEqual(
    (await Play.of(tie, {}, false, [])).at(1).said(),
    ["due"],
    "a lower action ID runs first at a tie",
  );

  const origin = Number.MAX_SAFE_INTEGER - 4;
  const terminal =
    'let t = timer(duration: 1 ms, async: true, repeat: true)\ntimer async 0 ms { wait 4 ms }\nlet answer = askText "Hold"\nexit';
  const timely = await onTime(terminal, Number.MAX_SAFE_INTEGER, origin);
  const late = (await Play.of(terminal, { initialSessionTimeMs: origin })).at(
    Number.MAX_SAFE_INTEGER,
  );
  const finished = (play: Play) =>
    play.events.filter(
      (event) => event.kind === "actionCompleted" && event.settlement.actionKind === "timer",
    );
  assert.deepEqual(finished(late), finished(timely));

  // A paused record's remaining time is measured, so it is not whole: a 3 ms timer paused 1 ms later, in a scene that
  // began at 0.3 ms, keeps 1.9999999999999998 ms.
  const paused = (
    await Play.of("let t = timer async 3 ms\nwait 1 ms\nt.pause()\nwait 1 s\nexit", {
      initialSessionTimeMs: 0.3,
    })
  ).at(1.3);
  assert.equal(
    paused.timers()[0]!.timer.state,
    "paused",
    "a rounded paused record stays restorable",
  );
  // Just below 2^40 ms the clock's step doubles within a millisecond: the record keeps 1.0001220703125 ms.
  const large = await Play.of("let t = timer async 1 ms\nt.pause()\nwait 1 s\nexit", {
    initialSessionTimeMs: 2 ** 40 - 2 ** -13,
  });
  assert.equal(large.timers()[0]!.timer.state, "paused");
  assert.deepEqual(
    [paused, large].map((play) => play.timers()[0]!.timer.remainingMs),
    [1.9999999999999998, 1.0001220703125],
  );
});

test("a failed session settles nothing at later observations", async () => {
  const failed = (
    await Play.of(
      'function dynamic(value) {\n    return value\n}\ntimer async 1 ms { let n = dynamic(0)\nlet x = 1 / n }\nsay "pacing", 0.001 s\nwait 2 ms\nexit',
      {},
      true,
    )
  ).at(1);
  assert.equal(failed.state().status, "failed");
  // The block, due during the reading time, failed when it ended.
  assert.equal(failed.state().currentSessionTimeMs, 1);
  const observed = failed.session.observeTime(5);
  assert.deepEqual(observed.events, []);
  assert.equal(failed.state().observedSessionTimeMs, 5);
  assert.equal(failed.state().currentSessionTimeMs, 1);
});

test("a save holds the stopped timer's record while its handle lives, and the next operation drops it after release", async () => {
  const play = await Play.of(
    "let t: timer | integer = timer async 5 s\nt.stop()\nwait 1 s\nt = 0\nwait 1 s\nexit",
  );
  // The handle in `t` keeps the stopped timer's record.
  assert.equal(play.state().settledTimers.length, 1);
  // Once `t = 0` ran, the operation drops the record.
  play.at(1_000);
  assert.equal(play.state().settledTimers.length, 0);
});
