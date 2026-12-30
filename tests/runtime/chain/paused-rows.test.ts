import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileProject } from "../../../src/compiler.js";
import { generateJavaScript } from "../../../src/compiler/javascript/generate.js";
import {
  type GeneratedBuild,
  loadBuild,
  type ProgramFunction,
} from "../../../src/runtime/chain/build.js";
import { savedAtDebugStop } from "../../../src/runtime/chain/save.js";
import {
  checkGeneratedSave,
  createFreshGeneratedSession,
  type GeneratedRandomOptions,
  type GeneratedRuntimeSession,
  restoreGeneratedSession,
} from "../../../src/runtime/chain/session.js";
import type { GeneratedState } from "../../../src/runtime/chain/chain.js";
import type { GeneratedLibrary } from "../../../src/runtime/entries/library.js";
import type { EventHolds } from "../../../src/runtime/debug/event-holds.js";
import type { StatementStops } from "../../../src/runtime/debug/statement-stops.js";
import type { RandomDecision, RandomDrawView } from "../../../src/runtime/random/random-control.js";
import { positionAt, unitOf } from "../../../src/runtime/random/statement-units.js";
import { built, holdsWhilePending, NATURAL, receipts, SEED } from "./paused-draws.js";
import { frozenEntries } from "../../helpers/frozen-files.js";
import {
  ARRIVALS,
  BEFORE,
  CASES,
  type Command,
  IMPOSSIBLE,
  REGIONS,
  ROOTS,
  ROUTES,
  type RowCase,
  UNDOS,
} from "./paused-rows.cases.js";
import type { DrawAt } from "./paused-statements.cases.js";
import { skipping } from "../../helpers/core-refusals.js";
import { debugRowsOf } from "../../helpers/plan-facts.js";

const test = skipping(baseTest, import.meta.url);

// A generated session in the Debug form pausing at an author's draw at its instruction's unit row (#3027 step 6,
// docs/runtime/DEBUGGING.md#controlled-randomness). Oracles: where the interpreter paused at the same draw
// (`expected/paused-rows.json`) is where the pause stands; step 5's immediate choice is what a chosen resume plays, no
// control what a natural one does.

type Build = GeneratedBuild<GeneratedLibrary>;
const SUSPEND = { kind: "suspend" } as const;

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

type Played = GeneratedRuntimeSession;
type Result = { readonly events: readonly unknown[] };

const stateOf = (session: Played): GeneratedState => session.inspectState().state;

/** `command` on `session`. */
function perform(session: Played, command: Command): Result {
  if (command[0] === "observeTime") return session.observeTime(command[1]);
  if (command[0] === "answer") {
    const action = stateOf(session).foregroundAction;
    assert.ok(action !== null && action.kind === "interaction", "an ask waits for its answer");
    return session.completeAction({
      actionId: action.actionId,
      actionKind: "interaction",
      interactionKind: "text",
      payload: { kind: "submittedText", submittedText: command[1] },
    });
  }
  return session[command[0]]();
}

/** Plays `commands`, each result kept, and stops after the one that leaves a pending draw. */
function playUntilPaused(session: Played, commands: readonly Command[]): Result[] {
  const results: Result[] = [];
  for (const command of commands) {
    results.push(perform(session, command));
    if (session.view().randomDraw != null) break;
  }
  return results;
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

const eventsOf = (results: readonly Result[]) => results.flatMap((r) => r.events);

/** The counters a unit's undo puts back, and the foreground action and the timer's round they leave. */
function counters(session: Played) {
  const s = stateOf(session);
  const timer = s.backgroundActions.find((entry) => entry.kind === "timer");
  return {
    status: s.status,
    rng: s.rng.state,
    time: s.currentSessionTimeMs,
    observed: s.observedSessionTimeMs,
    nextActionId: s.nextActionId,
    nextEventSequence: s.nextEventSequence,
    queued: s.pendingTimerHandlers.length,
    foreground: s.foregroundAction && [s.foregroundAction.kind, s.foregroundAction.actionId],
    timer:
      timer?.kind === "timer"
        ? [timer.timer.state, timer.timer.deadlineMs, timer.timer.remainingMs]
        : null,
  };
}

type Pending = NonNullable<NonNullable<GeneratedState["randomControl"]>["pending"]>;

/**
 * Where each case pauses at its draw, first frozen from the interpreter when generated code paused alike before that
 * engine's removal (#1695): the instruction of the unit its row stands before, the draw's view, the counters, the
 * pending record's forced draws and host results, and the host's calls.
 */
const PAUSES = frozenEntries<{
  readonly unitInstruction: number;
  readonly draw: RandomDrawView;
  readonly counters: ReturnType<typeof counters>;
  readonly forced: Pending["forced"];
  readonly builtinResults: Pending["builtinResults"];
  readonly calls: number;
}>(
  "tests/runtime/chain/expected/paused-rows.json",
  CASES.map((rowCase) => rowCase.name),
  "node tools/test-runner/record-frozen.mjs dist/tests/runtime/chain/paused-rows.test.js, after a build",
);

/** A decide: `answer` at the case's `turn`-th draw of its site and kind, else natural. */
function deciding(rowCase: RowCase, site: string, answer: RandomDecision) {
  let turn = 0;
  return (view: RandomDrawView): RandomDecision =>
    view.site === site && view.kind === rowCase.kind && ++turn === (rowCase.target.turn ?? 1)
      ? answer
      : NATURAL;
}

async function playCase(rowCase: RowCase, meanwhile: boolean): Promise<void> {
  const counter = rowCase.counter === true;
  const builtins = counter ? ["counter"] : [];
  const build: Build = await built(rowCase.files, "debug", builtins);
  const release = await built(rowCase.files, "release", builtins);
  const path = rowCase.path ?? "main.tease";
  const site = siteOf(rowCase.files[path]!, path, rowCase.target);
  const fresh = (options: GeneratedRandomOptions | undefined, host: Host, b = build) =>
    createFreshGeneratedSession(b, { seed: SEED }, host.builtins, options);
  const all = [...rowCase.commands, ...(rowCase.after ?? [])];
  const pausing = (): GeneratedRandomOptions => ({
    randomControl: { mayPause: true, decide: deciding(rowCase, site, SUSPEND) },
  });

  // Step 5's immediate choice and no control: what the resumes play.
  const chosenHost = hostOf(counter);
  const chosen = fresh(
    {
      randomControl: {
        decide: deciding(rowCase, site, { kind: "choose", outcome: rowCase.outcome }),
      },
    },
    chosenHost,
  );
  const chosenResults = all.map((command) => perform(chosen, command));
  const plainHost = hostOf(counter);
  const plain = fresh(undefined, plainHost);
  const plainResults = all.map((command) => perform(plain, command));

  // Without a control, and with controls that never pause: no control's play, command by command.
  for (const options of [
    { randomControl: { mayPause: true, decide: () => NATURAL } },
    { randomControl: { mayPause: true, filter: { kinds: [], sites: [] } } },
  ]) {
    const host = hostOf(counter);
    const never = fresh(options, host);
    assert.deepEqual(
      all.map((command) => perform(never, command)),
      plainResults,
    );
    assert.equal(never.exportSave(), plain.exportSave());
    assert.equal(host.calls, plainHost.calls);
  }
  // The release form, which has no Step, keeps step 5's named fault: once, as it has no rows.
  if (meanwhile && (rowCase.root ?? "run") === "run")
    assert.throws(
      () => playUntilPaused(fresh(pausing(), hostOf(counter), release), rowCase.commands),
      { name: "RandomSuspendUnsupported" },
    );

  // The pause stands at a unit row, as frozen: its unit's instruction, its view, its counters and its pending record.
  const host = hostOf(counter);
  const session = fresh(pausing(), host);
  const paused = playUntilPaused(session, rowCase.commands);
  assert.equal(paused.length, rowCase.commands.length, "paused at the last command");
  const draw = session.view().randomDraw!;
  const place = session.inspectState().chain.at(-1)!.place;
  const row = build.debug!.units.find((entry) => entry.place === place);
  assert.ok(row, "the top frame at a unit row");
  const pending = session.inspectState().state.randomControl?.pending;
  PAUSES.match(rowCase.name, {
    unitInstruction: row.instruction,
    draw,
    counters: counters(session),
    forced: pending!.forced,
    builtinResults: pending!.builtinResults,
    calls: host.calls,
  });
  assert.equal(session.statementStop(), null, "a unit row is no statement stop");
  assert.deepEqual(pending, {
    draw,
    unit: "instruction",
    root: rowCase.root ?? "run",
    instructionBudget: null,
    instructionsUsed: null,
    eventsBefore: rowCase.eventsBefore === true,
    forced: pending!.forced,
    builtinResults: pending!.builtinResults,
  });
  const saved = session.exportSave();
  checkGeneratedSave(build, saved);
  assert.equal(savedAtDebugStop(saved), true);
  assert.throws(() => checkGeneratedSave(release, saved), /is read by a debug build/);
  const unit = unitOf(build.debug!, positionAt(build.debug!, row.place)!);
  assert.equal(unit?.copy, rowCase.undo === "copy", "what the undo keeps");

  // Restored under a control that may pause but pauses no later draw, as the live session's pauses no other.
  const restored = restoreGeneratedSession(build, saved, undefined, {
    randomControl: { mayPause: true, decide: () => NATURAL },
  });
  assert.equal(restored.exportSave(), saved);
  assert.deepEqual(restored.inspectState(), session.inspectState());
  const forked = session.fork();
  if (meanwhile)
    for (const branch of [session, restored, forked])
      holdsWhilePending(branch, false, draw.drawId, saved, { build: release, stepped: true });
  assert.throws(() => session.forkInto(build), TypeError);

  // Resumed with the outcome, live, restored with no builtin and forked alike: step 5's immediate choice of it.
  const request = { drawId: draw.drawId, outcome: rowCase.outcome };
  const resumed = session.resumeRandomDraw(request);
  assert.deepEqual(resumed.outcome, { kind: "resolved", forced: true });
  assert.deepEqual(receipts(resumed).at(-1), {
    drawId: draw.drawId,
    site: draw.site,
    kind: draw.kind,
    outcome: rowCase.outcome,
  });
  assert.deepEqual(restored.resumeRandomDraw(request), resumed);
  assert.deepEqual(forked.resumeRandomDraw(request), resumed);
  const later = (rowCase.after ?? []).map((command) => perform(session, command));
  assert.deepEqual(
    [...eventsOf(paused), ...resumed.events, ...eventsOf(later)],
    eventsOf(chosenResults),
  );
  assert.equal(session.exportSave(), chosen.exportSave());
  assert.equal(host.calls, chosenHost.calls, "the host is called once");

  // Resumed naturally from the save: the play without control.
  const natural = restoreGeneratedSession(build, saved, plainHost.builtins);
  const naturally = natural.resumeRandomDraw({ drawId: draw.drawId, outcome: "natural" });
  assert.deepEqual(naturally.outcome, { kind: "resolved", forced: false });
  const naturalLater = (rowCase.after ?? []).map((command) => perform(natural, command));
  assert.deepEqual(
    [...eventsOf(paused), ...naturally.events, ...eventsOf(naturalLater)],
    eventsOf(plainResults),
  );
  assert.equal(natural.exportSave(), plain.exportSave());
}

for (const rowCase of CASES) {
  // The operations while pending read neither the place nor the undo: once per root.
  const meanwhile =
    CASES.find((other) => (other.root ?? "run") === (rowCase.root ?? "run")) === rowCase;
  test(`${rowCase.name}: ${meanwhile ? "the pause at its row, every operation meanwhile, and its resumes" : "the pause at its row and its resumes"}`, async () => {
    await playCase(rowCase, meanwhile);
  });
}

test("every region, statement before, route, root, undo and arrival is a row case or is named with the reason it has none", () => {
  const missing: string[] = [];
  const dimensions = [
    ["region", REGIONS, (c: RowCase): string => c.region],
    ["before", BEFORE, (c: RowCase): string => c.before],
    ["route", ROUTES, (c: RowCase): string => c.route],
    ["root", ROOTS, (c: RowCase): string => c.root ?? "run"],
    ["undo", UNDOS, (c: RowCase): string => c.undo],
    ["arrival", ARRIVALS, (c: RowCase): string => c.arrival ?? "first"],
  ] as const;
  for (const [dimension, members, of] of dimensions)
    for (const member of members) {
      const covered = CASES.some((rowCase) => of(rowCase) === member);
      const named = IMPOSSIBLE[`${dimension} ${member}`] !== undefined;
      if (covered === named)
        missing.push(`${dimension} ${member}: ${covered ? "a case and named" : "neither"}`);
    }
  assert.deepEqual(missing, []);
});

test("Step and Step to event stand only at statement stops and event holds, with a control that never pauses as without one", async () => {
  // The commands a case pauses under do not change this play: each program once.
  const programs = new Map(
    CASES.map((rowCase) => [JSON.stringify([rowCase.files, rowCase.counter]), rowCase]),
  );
  for (const rowCase of programs.values()) {
    const counter = rowCase.counter === true;
    const build = await built(rowCase.files, "debug", counter ? ["counter"] : []);
    for (const command of ["step", "stepToEvent"] as const) {
      const play = (options: GeneratedRandomOptions | undefined) => {
        const session = createFreshGeneratedSession(
          build,
          { seed: SEED },
          hostOf(counter).builtins,
          options,
        );
        const out: unknown[] = [];
        session.step();
        for (let turn = 0, at = 0; turn < 60; turn++) {
          let result: Result;
          const { status, foregroundAction } = session.inspectState().state;
          if (status === "halted" || status === "failed") break;
          if (status === "waiting" && foregroundAction?.kind === "interaction")
            result = perform(session, ["answer", "Bo"]);
          else if (status === "waiting") result = session.observeTime((at += 1000));
          else result = session.statementStop() === null ? session.run() : session[command]();
          // A frame at a negative place stands at a statement stop or an event hold, never at a unit row.
          const standing = session.inspectState().chain.at(-1)?.place ?? 0;
          assert.ok(
            standing >= 0 || session.statementStop() !== null || session.eventStop() !== null,
            `${rowCase.name}: ${command} stood at no stop`,
          );
          out.push({ result, save: session.exportSave(), stop: session.statementStop() });
        }
        return out;
      };
      assert.deepEqual(
        play({ randomControl: { mayPause: true, decide: () => NATURAL } }),
        play(undefined),
        `${rowCase.name}: ${command}`,
      );
    }
  }
});

/** A session of `source` paused under Run at its `turn`-th draw at `find`, with its save. */
async function pausedAt(
  source: string,
  find: string,
  commands: readonly Command[] = [["run"], ["observeTime", 1], ["run"]],
) {
  const build = await built(source, "debug");
  const site = siteOf(source, "main.tease", { find });
  const session = createFreshGeneratedSession(build, { seed: SEED }, undefined, {
    randomControl: { mayPause: true, decide: (view) => (view.site === site ? SUSPEND : NATURAL) },
  });
  playUntilPaused(session, commands);
  assert.ok(session.view().randomDraw !== null, find);
  return { build, session, saved: session.exportSave() };
}

interface SavedRows {
  state: {
    chain: { place: number }[];
    pendingTimerHandlers: unknown;
    settledTimers: unknown;
    randomControl: {
      pending: null | (Record<string, unknown> & { draw: Record<string, unknown> });
    };
  };
}

test("a save's pending draw at a unit row stands at that row", async () => {
  const source = [
    "wait 1 ms",
    "function id(v: integer): integer { return v }",
    "function g: integer {",
    "  let y = id(2) + randomInteger(4..=6)",
    "  return y",
    "}",
    "let x = id(1) + randomInteger(4..=6)",
    "let z = randomInteger(7..=9)",
    "let w = g()",
    'say "${x} ${z} ${w}", instant',
    "exit",
  ].join("\n");
  const { build, saved } = await pausedAt(source, "randomInteger(4..=6)\n  return");
  const units = build.debug!.units;
  const rowOf = (line: number) =>
    units.find((row) => build.facts.sites[row.instruction]!.span.sl + 1 === line)!;
  // EVIDENCE: `exportSave` writes the session's state, its chain and its pending draw.
  const text = JSON.parse(saved) as SavedRows;
  assert.equal(text.state.chain.at(-1)!.place, rowOf(4).place);
});

test("a start value's draw has no position: it faults before the control is asked", async () => {
  const build = await built(
    'global pick = (load "pi" + "cks", default: [1, 2]).random\nexit',
    "debug",
  );
  let asked = 0;
  const session = createFreshGeneratedSession(build, { seed: SEED }, undefined, {
    randomControl: { mayPause: true, decide: () => (asked++, SUSPEND) },
  });
  const result = session.run();
  assert.deepEqual(
    result.events.map((event) => (event.kind === "runtimeFailure" ? event.code : event.kind)),
    ["TSR067"],
  );
  assert.equal(asked, 0);
  assert.equal(session.view().randomDraw, null);
});

test("the driver and the stops refuse a region's breaks of its handshake with a unit row", async () => {
  // One row in `f`, its parameter default's, and one in the root, after `f()` returned; `z`'s mark starts a unit.
  const source = [
    "wait 1 ms",
    "function f(n: integer = randomInteger(1..=3)) {",
    "  return n",
    "}",
    "let x = f() + randomInteger(4..=6)",
    "let z = randomInteger(7..=9)",
    'say "${x} ${z}", instant',
    "exit",
  ].join("\n");
  const { diagnostics, plan } = compileProject([{ path: "main.tease", source }]);
  assert.deepEqual(
    diagnostics.filter((diagnostic) => diagnostic.severity === "error"),
    [],
  );
  const { module, table } = generateJavaScript(plan!, { form: "debug" });
  assert.equal(table.debug!.units.length, 2);
  const imported: unknown = await import(
    `data:text/javascript;base64,${Buffer.from(module).toString("base64")}`
  );
  assert.ok(typeof imported === "object" && imported !== null && "default" in imported);
  // EVIDENCE: the debug form writes `program(rt, d)` as the default export.
  const program = imported.default as ProgramFunction<GeneratedLibrary>;
  const zMark = debugRowsOf(table).marks.findIndex(
    (mark) => plan!.instructions[mark.instruction]!.span.sl + 1 === 6,
  );
  assert.ok(zMark >= 0);
  type Rows = Pick<StatementStops, "unit" | "keep">;
  const breaks: readonly [string, (d: StatementStops) => Rows, RegExp][] = [
    [
      "asked, and not kept",
      (d) => ({ unit: (unit) => (d.unit(unit), false), keep: d.keep.bind(d) }),
      /was asked to stand at unit row \d+ and did not/,
    ],
    [
      "asked twice",
      (d) => ({ unit: (unit) => d.unit(unit) && d.unit(unit), keep: d.keep.bind(d) }),
      /asked to stand at unit row \d+ after asking for or taking a stop/,
    ],
    [
      "asked, then a mark asked",
      (d) => ({ unit: (unit) => d.unit(unit) && d.ask(zMark), keep: d.keep.bind(d) }),
      /asked to stop at mark \d+ after asking for or taking a stop/,
    ],
    [
      "a row the table does not have",
      (d) => ({ unit: () => d.unit(99), keep: d.keep.bind(d) }),
      /unit row 99, which the table does not have/,
    ],
    [
      "kept, not asked",
      (d) => ({ unit: () => true, keep: d.keep.bind(d) }),
      /which it was not asked to stand at/,
    ],
    [
      "a keep of another frame",
      (d) => ({
        unit: d.unit.bind(d),
        keep: (frame, unit, values) => d.keep({ ...frame }, unit, values),
      }),
      /a frame other than the running one/,
    ],
    [
      "kept at another region's row",
      (d) => ({
        unit: (unit) => d.unit(1 - unit),
        keep: (frame, unit, values) => d.keep(frame, 1 - unit, values),
      }),
      /which is not of its region/,
    ],
  ];
  for (const [name, rows, message] of breaks) {
    const build = loadBuild<GeneratedLibrary>(plan!, table, (rt, d) => {
      if (d === undefined) return program(rt, d);
      const broken = rows(d);
      const stops: StatementStops & EventHolds = {
        ask: d.ask.bind(d),
        stop: d.stop.bind(d),
        event: d.event.bind(d),
        hold: d.hold.bind(d),
        unit: broken.unit.bind(broken),
        keep: broken.keep.bind(broken),
      };
      return program(rt, stops);
    });
    // A control that may pause asks at each row whose instruction draws, and decides naturally.
    const session = createFreshGeneratedSession(build, { seed: SEED }, undefined, {
      randomControl: { mayPause: true, decide: () => NATURAL },
    });
    session.run();
    session.observeTime(1);
    assert.throws(() => session.run(), message, name);
  }
});
