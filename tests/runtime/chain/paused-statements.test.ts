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
import type { RandomDrawView, RandomOutcome } from "../../../src/runtime/random/random-control.js";
import { statementUnits, positionAt } from "../../../src/runtime/random/statement-units.js";
import { built, holdsWhilePending, NATURAL, receipts, SEED } from "./paused-draws.js";
import {
  CASES,
  type Command,
  type DrawAt,
  IMPOSSIBLE,
  PHASES,
  REGIONS,
  ROOTS,
  ROUTES,
  type StatementCase,
  UNDOS,
} from "./paused-statements.cases.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// A generated session in the Debug form pausing at an author's draw a statement stop stands right before (#3027 step
// 6, docs/runtime/DEBUGGING.md#controlled-randomness). Oracles: a session without control stepped to the same stop is
// where the pause stands; step 5's immediate choice is what a chosen resume plays, no control what a natural one does.

type Build = GeneratedBuild<GeneratedLibrary>;
const SUSPEND = { kind: "suspend" } as const;

/** A host that gives `counter`, 10 at each call, and counts its calls; or none. */
interface Host {
  calls: number;
  readonly builtins: { readonly counter: () => number } | undefined;
}
function hostOf(counter: boolean): Host {
  const host: Host = {
    calls: 0,
    builtins: counter ? { counter: () => (host.calls++, 10) } : undefined,
  };
  return host;
}

function perform(session: GeneratedRuntimeSession, command: Command): GeneratedRunResult {
  return command[0] === "observeTime" ? session.observeTime(command[1]) : session[command[0]]();
}

/** The site ID of `at` in `source` of `path`: the place its text begins, counted from 1. */
function siteOf(source: string, path: string, at: DrawAt): string {
  let index = -1;
  for (let found = 0; found < (at.occurrence ?? 1); found++) {
    index = source.indexOf(at.find, index + 1);
    assert.ok(index >= 0, `no ${at.find} in ${path}`);
  }
  const before = source.slice(0, index).split("\n");
  return `${path}:${before.length}:${before.at(-1)!.length + 1}`;
}

/** A session's save and state without its random control, which a pause adds to, and the save's checksum, which covers it. */
function withoutControl(session: GeneratedRuntimeSession) {
  // EVIDENCE: `exportSave` writes a JSON object with the session's `state`.
  const saved = JSON.parse(session.exportSave()) as {
    state: Record<string, unknown>;
    checksum?: string;
  };
  delete saved.state.randomControl;
  delete saved.checksum;
  const view = structuredClone(session.inspectState());
  const state = Object.fromEntries(
    Object.entries(view.state).filter(([key]) => key !== "randomControl"),
  );
  return { saved, view: { ...view, state } };
}

const eventsOf = (results: readonly GeneratedRunResult[]) => results.flatMap((r) => r.events);

/** What a case's draws are and what its oracles play. */
interface Oracle {
  readonly target: RandomDrawView;
  /** The ID of the case's earlier draw, when there is one. */
  readonly earlierId: number | null;
  /** Step 5's immediate choice of the earlier outcomes alone, as a decide. */
  readonly earlier: (
    view: RandomDrawView,
  ) => typeof NATURAL | { kind: "choose"; outcome: RandomOutcome };
  readonly chosen: {
    readonly results: readonly GeneratedRunResult[];
    readonly save: string;
    readonly calls: number;
  };
  readonly plain: {
    readonly results: readonly GeneratedRunResult[];
    readonly save: string;
    readonly calls: number;
  };
  readonly stepped: {
    readonly state: ReturnType<typeof withoutControl>;
    readonly events: readonly unknown[];
    readonly calls: number;
  };
}

async function oracleOf(drawCase: StatementCase, build: Build): Promise<Oracle> {
  const path = drawCase.path ?? "main.tease";
  const source = drawCase.files[path]!;
  const site = siteOf(source, path, drawCase.target);
  const earlierSite =
    drawCase.earlier === undefined ? null : siteOf(source, path, drawCase.earlier);
  const fresh = (options: GeneratedRandomOptions | undefined, host: Host) =>
    createFreshGeneratedSession(build, { seed: SEED }, host.builtins, options);
  const all = [...drawCase.commands, ...(drawCase.after ?? [])];
  let target: RandomDrawView | null = null;
  let earlierId: number | null = null;
  let turn = 0;
  const finder: GeneratedRandomOptions = {
    randomControl: {
      decide: (view) => {
        if (target === null && view.site === site && view.kind === drawCase.kind)
          if (++turn === (drawCase.target.turn ?? 1)) {
            target = view;
            return { kind: "choose", outcome: drawCase.outcome };
          }
        if (target === null && view.site === earlierSite) {
          earlierId ??= view.drawId;
          return { kind: "choose", outcome: drawCase.earlier!.outcome };
        }
        return NATURAL;
      },
    },
  };
  const chosenHost = hostOf(drawCase.counter === true);
  const chosen = fresh(finder, chosenHost);
  const chosenResults = all.map((command) => perform(chosen, command));
  assert.ok(target !== null, `${drawCase.name}: no draw at ${site}`);
  const found: RandomDrawView = target;
  const earlier: Oracle["earlier"] = (view) =>
    view.site === earlierSite && view.drawId !== found.drawId
      ? { kind: "choose", outcome: drawCase.earlier!.outcome }
      : NATURAL;
  const onlyEarlier = earlierSite === null ? undefined : { randomControl: { decide: earlier } };
  const plainHost = hostOf(drawCase.counter === true);
  const plain = fresh(onlyEarlier, plainHost);
  const plainResults = all.map((command) => perform(plain, command));
  // Without control, stepped to the stop: Step armed from the start, or, under a stepped root, from where the commands
  // before it stand.
  const stepHost = hostOf(drawCase.counter === true);
  const stepped = fresh(onlyEarlier, stepHost);
  const events: unknown[] = [];
  const stepRoot = (drawCase.root ?? "run") !== "run";
  if (!stepRoot) stepped.step();
  let seen = 0;
  walk: for (const command of stepRoot ? drawCase.commands.slice(0, -1) : drawCase.commands) {
    if (!(command[0] === "run" && stepped.statementStop() !== null))
      events.push(...perform(stepped, command).events);
    if (stepRoot) continue;
    for (let guard = 0; guard < 200; guard++) {
      const stop = stepped.statementStop();
      if (stop === null) break;
      if (
        stop.path === path &&
        stop.span.sl + 1 === drawCase.stop.line &&
        ++seen === (drawCase.stop.arrival ?? 1)
      )
        break walk;
      events.push(...stepped.step().events);
    }
  }
  if (stepRoot)
    for (
      let guard = 0;
      guard < 200 && stepped.statementStop()?.span.sl !== drawCase.stop.line - 1;
      guard++
    )
      events.push(...stepped.step().events);
  const stop = stepped.statementStop();
  assert.equal(stop?.path, path, `${drawCase.name}: the stepped stop's file`);
  assert.equal(stop.span.sl + 1, drawCase.stop.line, `${drawCase.name}: the stepped stop`);
  return {
    target: found,
    earlierId,
    earlier,
    chosen: { results: chosenResults, save: chosen.exportSave(), calls: chosenHost.calls },
    plain: { results: plainResults, save: plain.exportSave(), calls: plainHost.calls },
    stepped: { state: withoutControl(stepped), events, calls: stepHost.calls },
  };
}

/** How the pausing control asks for the pause at the target. */
const ASKS = [
  "suspend",
  "no decide",
  "an outcome the draw does not take",
  "a malformed decision",
] as const;
type Ask = (typeof ASKS)[number];

/** A `mayPause` control: the pause, asked as `ask`, at `target`, the case's earlier outcomes, else natural. */
function pausing(oracle: Oracle, ask: Ask = "suspend"): GeneratedRandomOptions {
  const { target } = oracle;
  const isTarget = (view: RandomDrawView) =>
    view.drawId === target.drawId && view.site === target.site && view.kind === target.kind;
  if (ask === "no decide")
    return {
      randomControl: { mayPause: true, filter: { sites: [target.site], kinds: [target.kind] } },
    };
  return {
    randomControl: {
      mayPause: true,
      decide: (view) => {
        if (!isTarget(view)) return oracle.earlier(view);
        if (ask === "an outcome the draw does not take")
          return { kind: "choose", outcome: { kind: "number", value: 99.5 } };
        if (ask === "a malformed decision") return JSON.parse('{ "kind": "pick" }');
        return SUSPEND;
      },
    },
  };
}

/** Plays `commands`, each result kept, and stops after the one that leaves a pending draw. */
function playUntilPaused(session: GeneratedRuntimeSession, commands: readonly Command[]) {
  const results: GeneratedRunResult[] = [];
  for (const command of commands) {
    results.push(perform(session, command));
    if (session.view().randomDraw !== null) break;
  }
  return results;
}

async function playCase(drawCase: StatementCase, meanwhile: boolean): Promise<void> {
  const build = await built(drawCase.files, "debug", drawCase.counter ? ["counter"] : []);
  const release = await built(drawCase.files, "release", drawCase.counter ? ["counter"] : []);
  const oracle = await oracleOf(drawCase, build);
  const { target } = oracle;
  const fresh = (options: GeneratedRandomOptions | undefined, host: Host) =>
    createFreshGeneratedSession(build, { seed: SEED }, host.builtins, options);
  const all = [...drawCase.commands, ...(drawCase.after ?? [])];

  // Without a control, and with controls that never pause: no control's play, command by command.
  for (const options of [
    { randomControl: { mayPause: true, decide: oracle.earlier } },
    { randomControl: { mayPause: true, filter: { kinds: [target.kind] }, decide: oracle.earlier } },
  ]) {
    const host = hostOf(drawCase.counter === true);
    const never = fresh(options, host);
    assert.deepEqual(
      all.map((command) => perform(never, command)),
      oracle.plain.results,
    );
    assert.equal(never.exportSave(), oracle.plain.save);
    assert.equal(host.calls, oracle.plain.calls);
  }

  // The pause stands where the session stepped to the stop stands.
  const host = hostOf(drawCase.counter === true);
  const session = fresh(pausing(oracle), host);
  const paused = playUntilPaused(session, drawCase.commands);
  assert.equal(paused.length, drawCase.commands.length, "paused at the last command");
  assert.deepEqual(session.view().randomDraw, target);
  const { state, chain } = session.inspectState();
  assert.deepEqual(state.randomControl?.pending, {
    draw: target,
    unit: "instruction",
    root: drawCase.root ?? "run",
    instructionBudget: null,
    instructionsUsed: null,
    eventsBefore: false,
    forced:
      drawCase.earlier?.inUnit === true
        ? [{ drawId: oracle.earlierId, outcome: drawCase.earlier.outcome }]
        : [],
    builtinResults: drawCase.journal ?? [],
  });
  assert.equal(paused.at(-1)!.randomRefusal, undefined);
  assert.deepEqual(withoutControl(session), oracle.stepped.state);
  assert.deepEqual(eventsOf(paused), oracle.stepped.events);
  assert.equal(host.calls, oracle.stepped.calls + (drawCase.journal?.length ?? 0));
  const saved = session.exportSave();
  checkGeneratedSave(build, saved);
  assert.equal(savedAtDebugStop(saved), true);
  assert.throws(() => checkGeneratedSave(release, saved), /is read by a debug build/);
  const unit = statementUnits(build.plan, build.debug!)[
    positionAt(build.debug!, chain.at(-1)!.place)!
  ];
  assert.equal(unit?.copy, drawCase.undo === "copy", "what the undo keeps");

  if (meanwhile) {
    // Each way of asking for the pause stands at the same state; an outcome the draw does not take or a decision of no
    // known shape says why.
    for (const ask of ASKS.filter((way) => way !== "no decide" || drawCase.earlier === undefined)) {
      const asked = fresh(pausing(oracle, ask), hostOf(drawCase.counter === true));
      const result = playUntilPaused(asked, drawCase.commands).at(-1)!;
      assert.equal(asked.exportSave(), saved, ask);
      assert.equal(
        result.randomRefusal?.drawId,
        ask === "an outcome the draw does not take" || ask === "a malformed decision"
          ? target.drawId
          : undefined,
        ask,
      );
    }
  }

  // A restore needs no builtin the unit called before its draw.
  const afterDraw = oracle.chosen.calls - oracle.stepped.calls - (drawCase.journal?.length ?? 0);
  const restoredHost = afterDraw === 0 ? hostOf(false) : hostOf(drawCase.counter === true);
  const restored = restoreGeneratedSession(build, saved, restoredHost.builtins, pausing(oracle));
  assert.equal(restored.exportSave(), saved);
  const forked = session.fork();
  if (meanwhile)
    for (const branch of [session, restored, forked])
      holdsWhilePending(branch, false, target.drawId, saved, { build: release, stepped: true });

  // Resumed with the outcome, live, restored and forked alike: step 5's immediate choice of it.
  const request = { drawId: target.drawId, outcome: drawCase.outcome };
  const before = host.calls;
  const resumed = session.resumeRandomDraw(request);
  const resumeCalls = host.calls - before;
  assert.deepEqual(resumed.outcome, { kind: "resolved", forced: true });
  assert.deepEqual(receipts(resumed).at(-1), {
    drawId: target.drawId,
    site: target.site,
    kind: target.kind,
    outcome: drawCase.outcome,
  });
  const liveSave = session.exportSave();
  assert.deepEqual(restored.resumeRandomDraw(request), resumed);
  assert.equal(restored.exportSave(), liveSave);
  assert.equal(restoredHost.calls, resumeCalls);
  // A fork calls the builtins of the session it is forked from.
  assert.deepEqual(forked.resumeRandomDraw(request), resumed);
  assert.equal(forked.exportSave(), liveSave);
  assert.equal(host.calls, before + 2 * resumeCalls);
  const later = (drawCase.after ?? []).map((command) => perform(session, command));
  assert.deepEqual(
    [...eventsOf(paused), ...resumed.events, ...eventsOf(later)],
    eventsOf(oracle.chosen.results),
  );
  assert.equal(session.exportSave(), oracle.chosen.save);
  assert.equal(host.calls - resumeCalls, oracle.chosen.calls);

  // Resumed naturally from the save: the play without control.
  const naturalHost = hostOf(drawCase.counter === true);
  const natural = restoreGeneratedSession(build, saved, naturalHost.builtins);
  const naturally = natural.resumeRandomDraw({ drawId: target.drawId, outcome: "natural" });
  assert.deepEqual(naturally.outcome, { kind: "resolved", forced: false });
  const naturalLater = (drawCase.after ?? []).map((command) => perform(natural, command));
  assert.deepEqual(
    [...eventsOf(paused), ...naturally.events, ...eventsOf(naturalLater)],
    eventsOf(oracle.plain.results),
  );
  assert.equal(natural.exportSave(), oracle.plain.save);
}

for (const drawCase of CASES) {
  // The operations while pending and the ways of asking read neither the place nor the undo: once per root.
  const meanwhile =
    CASES.find((other) => (other.root ?? "run") === (drawCase.root ?? "run")) === drawCase;
  test(`${drawCase.name}: ${meanwhile ? "the pause, every operation meanwhile, and its resumes" : "the pause and its resumes"}`, async () => {
    await playCase(drawCase, meanwhile);
  });
}

test("every region, phase, route, root and undo is a case or is named with the reason it has none", () => {
  const missing: string[] = [];
  const dimensions = [
    ["region", REGIONS, (c: StatementCase): string => c.region],
    ["phase", PHASES, (c: StatementCase): string => c.phase],
    ["route", ROUTES, (c: StatementCase): string => c.route],
    ["root", ROOTS, (c: StatementCase): string => c.root ?? "run"],
    ["undo", UNDOS, (c: StatementCase): string => c.undo],
  ] as const;
  for (const [dimension, members, of] of dimensions)
    for (const member of members) {
      const covered = CASES.some((drawCase) => of(drawCase) === member);
      const named = IMPOSSIBLE[`${dimension} ${member}`] !== undefined;
      if (covered === named)
        missing.push(`${dimension} ${member}: ${covered ? "a case and named" : "neither"}`);
    }
  assert.deepEqual(missing, []);
});
test("Step to event under a control that never pauses stops past its event as without control", async () => {
  const source = [
    'say "a", instant',
    "let x = randomInteger(1..=3)",
    'say "${x}", instant',
    "let y = randomInteger(1..=3)",
    "exit",
  ].join("\n");
  const build = await built(source, "debug");
  const commands: Command[] = [
    ["step"],
    ["run"],
    ["stepToEvent"],
    ["stepToEvent"],
    ["stepToEvent"],
    ["run"],
  ];
  const play = (options: GeneratedRandomOptions | undefined) => {
    const session = createFreshGeneratedSession(build, { seed: SEED }, undefined, options);
    return commands.map((command) => ({
      result: perform(session, command),
      stop: session.statementStop(),
    }));
  };
  assert.deepEqual(
    play({ randomControl: { mayPause: true, decide: () => NATURAL } }),
    play(undefined),
  );
});

test("a second pause in the same unit keeps the first answer and asks for it no more", async () => {
  const source = CASES[0]!.files["main.tease"]!;
  const build = await built(source, "debug");
  const session = createFreshGeneratedSession(build, { seed: SEED }, undefined, {
    randomControl: { mayPause: true, filter: { kinds: ["randomInteger"] } },
  });
  playUntilPaused(session, [["run"], ["observeTime", 1], ["run"]]);
  const first = session.view().randomDraw!;
  const two: RandomOutcome = { kind: "number", value: 2 };
  const resumed = session.resumeRandomDraw({ drawId: first.drawId, outcome: two });
  assert.deepEqual(resumed.events, []);
  const second = session.view().randomDraw!;
  assert.notEqual(second.drawId, first.drawId);
  const { state } = session.inspectState();
  assert.equal(state.rng.state, first.drawId);
  assert.deepEqual(state.randomControl?.pending?.forced, [{ drawId: first.drawId, outcome: two }]);
  const restored = restoreGeneratedSession(build, session.exportSave());
  const three: RandomOutcome = { kind: "number", value: 3 };
  const finished = restored.resumeRandomDraw({ drawId: second.drawId, outcome: three });
  assert.deepEqual(session.resumeRandomDraw({ drawId: second.drawId, outcome: three }), finished);
  assert.deepEqual(
    finished.events.flatMap((event) => (event.kind === "say" ? [event.text] : [])),
    ["6 1"],
  );
  assert.equal(session.inspectState().state.randomControl?.forcedChoices, 2);
});

test("a round Run's catch-up reaches after a unit that can draw a round pauses as due work", async () => {
  const source = [
    "let v = timer(duration: (1..=3) ms, async: true, repeat: true)",
    "let u = timer(duration: 5 s, async: true)",
    "wait 10 ms",
    'say "${u.pause()}", 2 s',
    "wait 10 ms",
    "exit",
  ].join("\n");
  const build = await built(source, "debug");
  const site = siteOf(source, "main.tease", { find: "1..=3" });
  const commands: Command[] = [["run"], ["observeTime", 10], ["observeTime", 3000]];
  const whole: Command[] = [...commands, ["run"], ["observeTime", 3000], ["run"]];
  const plain = createFreshGeneratedSession(build, { seed: SEED });
  const plainEvents = eventsOf(whole.map((command) => perform(plain, command)));
  let armed = false;
  const session = createFreshGeneratedSession(build, { seed: SEED }, undefined, {
    randomControl: {
      mayPause: true,
      decide: (view) =>
        armed && view.site === site && view.kind === "timerRepeat"
          ? ((armed = false), SUSPEND)
          : NATURAL,
    },
  });
  const results = commands.map((command) => perform(session, command));
  armed = true;
  results.push(session.run());
  const pending = session.inspectState().state.randomControl?.pending;
  assert.equal(pending?.unit, "dueWork");
  assert.equal(pending.root, "run");
  const resumed = session.resumeRandomDraw({ drawId: pending.draw.drawId, outcome: "natural" });
  const rest = [session.observeTime(3000), session.run()];
  assert.deepEqual([...eventsOf(results), ...resumed.events, ...eventsOf(rest)], plainEvents);
  assert.equal(session.exportSave(), plain.exportSave());
});
