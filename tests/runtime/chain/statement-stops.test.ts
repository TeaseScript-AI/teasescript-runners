import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileProject } from "../../../src/compiler.js";
import { generateJavaScript } from "../../../src/compiler/javascript/generate.js";
import type { InstructionPlan } from "../../../src/plan/model.js";
import {
  type GeneratedBuild,
  loadBuild,
  type ProgramFunction,
  type Region,
} from "../../../src/runtime/chain/build.js";
import {
  createFreshGeneratedSession,
  type GeneratedRuntimeSession,
  restoreGeneratedSession,
} from "../../../src/runtime/chain/session.js";
import { savedAtDebugStop } from "../../../src/runtime/chain/save.js";
import { SessionStops } from "../../../src/runtime/chain/stepping.js";
import type { EventHolds } from "../../../src/runtime/debug/event-holds.js";
import type { StatementStop, StatementStops } from "../../../src/runtime/debug/statement-stops.js";
import { VOID } from "../../../src/runtime/entries/await.js";
import type { GeneratedLibrary } from "../../../src/runtime/entries/library.js";
import type { PlayOperation } from "../../helpers/expected-play/trace.js";
import {
  CASES,
  type StopCase,
  TIMED,
} from "../../compiler-javascript/debug/statement-stops.cases.js";
import { skipping } from "../../helpers/core-refusals.js";
import { debugRowsOf, placesOf } from "../../helpers/plan-facts.js";

const test = skipping(baseTest, import.meta.url);

// A session of the debug form stopped before its statements (#3027): Step and Run through the session, a save, a restore
// and a fork at each stop, and both forms continuing each other's saves at every stop they share (ADR 0028 points 4 and
// 7), over #4082's cases of the debug form's constructs.

type Build = GeneratedBuild<GeneratedLibrary>;

const FRESH = { seed: 7, globals: {} } as const;

function compiled(files: Readonly<Record<string, string>>): InstructionPlan {
  const result = compileProject(Object.entries(files).map(([path, source]) => ({ path, source })));
  assert.deepEqual(
    result.diagnostics.filter((diagnostic) => diagnostic.severity === "error"),
    [],
  );
  return result.plan!;
}

async function built(
  plan: InstructionPlan,
  debug: boolean,
  around: (rt: GeneratedLibrary, d: StatementStops) => MarkStops = (_, d) => d,
): Promise<Build> {
  const { module, table } = generateJavaScript(plan, debug ? { form: "debug" } : {});
  const imported: unknown = await import(
    `data:text/javascript;base64,${Buffer.from(module).toString("base64")}`
  );
  assert.ok(typeof imported === "object" && imported !== null && "default" in imported);
  // EVIDENCE: the generator writes `program(rt)`, or in the debug form `program(rt, d)`, as the default export.
  const program = imported.default as ProgramFunction<GeneratedLibrary>;
  return loadBuild<GeneratedLibrary>(plan, table, (rt, d) =>
    program(rt, d === undefined ? d : withHolds(d, around(rt, d))),
  );
}

type Call = { readonly kind: "step" } | { readonly kind: "runOn" } | PlayOperation;

type Gave = ReturnType<GeneratedRuntimeSession[Call["kind"]]>;

function called(session: GeneratedRuntimeSession, call: Call): Gave {
  switch (call.kind) {
    case "step":
      return session.step();
    case "runOn":
      return session.runOn();
    case "run":
      return session.run();
    case "observeTime":
      return session.observeTime(call.nowMs, call.reports);
    case "completeAction":
      return session.completeAction(call.request);
    case "updateInteraction":
      return session.updateInteraction(call.request);
    case "reportMediaLoad":
      return session.reportMediaLoad(call.mediaId, call.report);
    case "pressPermanentButton":
      return session.pressPermanentButton(call.buttonId);
  }
}

interface Play {
  readonly calls: Call[];
  readonly results: Gave[];
  readonly stops: (string | null)[];
  readonly saves: (string | undefined)[];
  readonly forks: (GeneratedRuntimeSession | undefined)[];
  readonly end: string;
}

function stopText(session: GeneratedRuntimeSession, files: Readonly<Record<string, string>>) {
  const stop = session.statementStop();
  return stop === null ? null : files[stop.path]!.slice(stop.span.so, stop.span.eo);
}

/**
 * The play of `row`'s operations on a fresh session of `build`: stepping, each run then Step until no statement stop is
 * left, or not, with a save and a fork after each call where `keep` asks for them.
 */
function played(
  build: Build,
  row: StopCase,
  stepping: boolean,
  keep: (session: GeneratedRuntimeSession) => boolean,
): Play {
  const session = createFreshGeneratedSession(build, FRESH);
  const play: Play = { calls: [], results: [], stops: [], saves: [], forks: [], end: "" };
  const make = (call: Call) => {
    play.calls.push(call);
    play.results.push(called(session, call));
    play.stops.push(stopText(session, row.files));
    const kept = keep(session);
    play.saves.push(kept ? session.exportSave() : undefined);
    play.forks.push(kept ? session.fork() : undefined);
  };
  if (stepping) make({ kind: "step" });
  for (const operation of row.operations ?? TIMED) {
    make(operation);
    while (stepping && session.statementStop() !== null) make({ kind: "step" });
  }
  return { ...play, end: session.exportSave() };
}

function continued(session: GeneratedRuntimeSession, calls: readonly Call[]) {
  return { results: calls.map((call) => called(session, call)), end: session.exportSave() };
}

const events = (results: readonly unknown[]): unknown[] =>
  results.flatMap((result) =>
    typeof result === "object" &&
    result !== null &&
    "events" in result &&
    Array.isArray(result.events)
      ? result.events
      : [],
  );

const atStop = (session: GeneratedRuntimeSession) => session.statementStop() !== null;
const anywhere = () => true;

for (const [name, row] of Object.entries(CASES)) {
  test(`${name}: Step stops at each statement in its stated order, and the play is the release form's`, async () => {
    const plan = compiled(row.files);
    const release = played(await built(plan, false), row, false, () => false);
    const stepped = played(await built(plan, true), row, true, () => false);
    assert.deepEqual(
      stepped.stops.filter((stop) => stop !== null),
      row.stops,
    );
    assert.deepEqual(events(stepped.results), events(release.results));
    assert.equal(stepped.end, release.end);
  });

  test(`${name}: a save and a fork at each statement stop continue as the play, and only the debug form reads the save`, async () => {
    const plan = compiled(row.files);
    const [release, debug] = [await built(plan, false), await built(plan, true)];
    const play = played(debug, row, true, atStop);
    let stops = 0;
    play.saves.forEach((save, at) => {
      if (save === undefined) return;
      stops += 1;
      const rest = play.calls.slice(at + 1);
      const expected = { results: play.results.slice(at + 1), end: play.end };
      assert.deepEqual(
        continued(restoreGeneratedSession(debug, save), rest),
        expected,
        `save ${at}`,
      );
      assert.deepEqual(continued(play.forks[at]!, rest), expected, `fork ${at}`);
      // A save at a statement stop is the debug form's; a host chooses the debug build first.
      assert.throws(
        () => restoreGeneratedSession(release, save),
        /is read by a debug build/,
        `save ${at}`,
      );
    });
    assert.equal(stops, row.stops.length);
  });

  test(`${name}: at each stop both forms have, each continues the other's save and fork`, async () => {
    const plan = compiled(row.files);
    const builds = { release: await built(plan, false), debug: await built(plan, true) };
    // At each stop both forms have, the two forms' saves are the same text.
    assert.deepEqual(
      played(builds.debug, row, false, anywhere).saves,
      played(builds.release, row, false, anywhere).saves,
    );
    for (const [from, to] of [
      ["release", "debug"],
      ["debug", "release"],
    ] as const) {
      const play = played(builds[from], row, false, anywhere);
      play.saves.forEach((save, at) => {
        const rest = play.calls.slice(at + 1);
        const expected = { results: play.results.slice(at + 1), end: play.end };
        assert.deepEqual(
          continued(restoreGeneratedSession(builds[to], save!), rest),
          expected,
          `${from} save ${at} on ${to}`,
        );
        assert.deepEqual(
          continued(play.forks[at]!.forkInto(builds[to]), rest),
          expected,
          `${from} fork ${at} into ${to}`,
        );
      });
    }
  });
}

async function stoppedAt(source: string, at: string) {
  const files = { "main.tease": source };
  const plan = compiled(files);
  const debug = await built(plan, true);
  const session = createFreshGeneratedSession(debug, FRESH);
  session.step();
  session.run();
  for (let steps = 0; stopText(session, files) !== at; steps += 1) {
    assert.ok(steps < 50 && session.statementStop() !== null, `no stop at ${at}`);
    session.step();
  }
  return { plan, debug, session, files };
}

test("an observation at a stop is recorded and runs nothing; Step spends it through the next wait, and Run plays as the release form", async () => {
  const files = { "main.tease": 'say "a", instant\nwait 1 s\nsay "b", instant\nwait 10 s\nexit' };
  const plan = compiled(files);
  const [release, debug] = [await built(plan, false), await built(plan, true)];
  const session = createFreshGeneratedSession(debug, FRESH);
  session.step();
  session.run();
  session.step();
  assert.equal(stopText(session, files), "wait 1 s");
  const before = session.exportSave();
  const observed = session.observeTime(5000);
  assert.deepEqual([observed.outcome.kind, observed.events], ["observed", []]);
  const save = session.exportSave();
  // The observation writes its time and nothing else.
  assert.deepEqual(differing(before, save), ["observedSessionTimeMs"]);
  const clocks = (from: GeneratedRuntimeSession) => {
    const view = from.view();
    return [view.currentSessionTimeMs, view.observedSessionTimeMs];
  };
  assert.deepEqual(clocks(session), [0, 5000]);
  assert.deepEqual(
    session.step().events.map((event) => event.kind),
    ["actionRequested", "actionCompleted"],
  );
  assert.equal(stopText(session, files), 'say "b", instant');
  assert.deepEqual(clocks(session), [1000, 5000]);
  // Run from the stop gives what the release form gives for the same observation at the same wait.
  const ran = restoreGeneratedSession(debug, save);
  ran.runOn();
  const played = createFreshGeneratedSession(release, FRESH);
  played.run();
  played.observeTime(5000);
  played.run();
  assert.equal(ran.exportSave(), played.exportSave());
});

const stateOf = (save: string) => {
  // EVIDENCE: test-only: an `exportSave()` text, whose state is a record.
  const parsed = JSON.parse(save) as { state: Record<string, unknown> };
  return parsed.state;
};

/** The media samples of a save whose one background action is its audio. */
function pointsOf(save: string): unknown[] {
  // EVIDENCE: test-only: the source's one background action is its `playAudio`, a media action.
  const [audio] = stateOf(save).backgroundActions as [{ media: { points: unknown[] } }];
  return audio.media.points;
}

/** The top-level fields of two saves' states that differ, whole: media samples, captures and queues included. */
function differing(left: string, right: string): string[] {
  const [a, b] = [left, right].map(stateOf);
  return Object.keys({ ...a, ...b }).filter(
    (key) => JSON.stringify(a![key]) !== JSON.stringify(b![key]),
  );
}

test("by a late observation, whole or followed by one at the stop, taking the stop writes only its frame, and a restored stop and its fork play as the release form given the same observations", async () => {
  const source =
    'let music = playAudio async "music.mp3"\nwait 1 s\nsay music.position, instant\nwait 10 s\nexit';
  const files = { "main.tease": source };
  const plan = compiled(files);
  const [release, debug] = [await built(plan, false), await built(plan, true)];
  // The audio loads and plays on while the script waits; a report at 500 ms leaves a sample before the wait's end.
  const starting = createFreshGeneratedSession(debug, FRESH);
  starting.run();
  assert.equal(
    starting.reportMediaLoad(1, { kind: "loaded", durationMs: 30_000 }).outcome.kind,
    "accepted",
  );
  starting.run();
  const { segment } = starting.mediaPlaybackProjection()[0]!;
  const report = (atMs: number) => [{ mediaId: 1, segment, progressMs: atMs }];
  starting.observeTime(500, report(500));
  starting.run();
  const start = starting.exportSave();
  // One late observation with its report, as a debug build's session gets it (no catch-up copy); or one at the wait's
  // end and another, with its report, while the stop is shown.
  const routes: Record<string, readonly (readonly [number, ReturnType<typeof report>])[]> = {
    whole: [[3000, report(3000)]],
    "at the stop": [
      [1000, report(1000)],
      [3000, report(3000)],
    ],
  };
  for (const [name, route] of Object.entries(routes)) {
    const session = restoreGeneratedSession(debug, start);
    session.step();
    for (const [atMs, reports] of route) {
      if (session.statementStop() === null) {
        session.observeTime(atMs, reports);
        const held = session.exportSave();
        assert.deepEqual(
          session.run().events,
          [],
          `${name}: the run to the stop runs nothing else`,
        );
        assert.equal(stopText(session, files), "say music.position, instant");
        assert.deepEqual(
          differing(held, session.exportSave()),
          ["chain"],
          `${name}: the stop writes its frame`,
        );
      } else {
        const stopped = session.exportSave();
        assert.deepEqual(session.observeTime(atMs, reports).events, [], `${name}: nothing runs`);
        const observed = session.exportSave();
        assert.deepEqual(
          differing(stopped, observed),
          reports.length === 0
            ? ["observedSessionTimeMs"]
            : ["observedSessionTimeMs", "backgroundActions"],
          `${name}: an observation at the stop writes its time, and its sample when reported`,
        );
        assert.deepEqual(
          pointsOf(observed),
          [...pointsOf(stopped), ...reports.map(() => ({ atMs, progressMs: atMs }))],
          `${name}: the reported sample is kept`,
        );
      }
    }
    const save = session.exportSave();
    // The release form given the same observations before the same statement runs.
    const played = restoreGeneratedSession(release, start);
    for (const [atMs, reports] of route) played.observeTime(atMs, reports);
    const releaseEvents = played.run().events;
    for (const [copy, made] of [
      ["restored", restoreGeneratedSession(debug, save)],
      ["fork", session.fork()],
    ] as const) {
      assert.equal(made.exportSave(), save, `${name}, ${copy}: the stop's save`);
      assert.deepEqual(made.runOn().events, releaseEvents, `${name}, ${copy}: events`);
      assert.equal(made.exportSave(), played.exportSave(), `${name}, ${copy}: the whole save`);
    }
  }
});

test("Continue captures recorded before a stop keep their order at it, and each say reads the wall clock in force", async () => {
  const source =
    "wait 1 s\nsay getAbsoluteDateTime().toISO(), instant\nwait 2 s\nsay getAbsoluteDateTime().toISO(), instant\nwait 1 s\nsay getAbsoluteDateTime().toISO(), instant\nwait 10 s\nexit";
  const files = { "main.tease": source };
  const plan = compiled(files);
  const [release, debug] = [await built(plan, false), await built(plan, true)];
  const epoch = Date.UTC(2026, 0, 1);
  let recording = createFreshGeneratedSession(release, { ...FRESH, wallClockMs: epoch });
  recording.run();
  for (const [at, wall] of [
    [3000, 10_000],
    [4000, 20_000],
  ] as const) {
    recording.observeTime(at);
    recording = restoreGeneratedSession(release, recording.exportSave());
    assert.equal(
      recording.recordContinueCapture({ wallClockMs: epoch + wall }).outcome.kind,
      "recorded",
    );
  }
  const captured = recording.exportSave();
  const said = (results: readonly { readonly events: readonly { readonly kind: string }[] }[]) =>
    results.flatMap((result) =>
      result.events.flatMap((event) =>
        "text" in event && event.kind === "say" ? [event.text] : [],
      ),
    );
  const stopped = restoreGeneratedSession(debug, captured);
  stopped.step();
  stopped.observeTime(5000);
  stopped.run();
  assert.equal(stopText(stopped, files), "say getAbsoluteDateTime().toISO(), instant");
  const ran = restoreGeneratedSession(debug, stopped.exportSave());
  const played = restoreGeneratedSession(release, captured);
  assert.deepEqual(said([ran.runOn()]), [
    "2026-01-01T00:00:01Z",
    "2026-01-01T00:00:10Z",
    "2026-01-01T00:00:20Z",
  ]);
  played.observeTime(5000);
  played.run();
  assert.equal(ran.exportSave(), played.exportSave());
});

test("a save stands at a statement stop only by its top frame's negative place; a text that cannot say so does not", () => {
  const save = (chain: unknown) => JSON.stringify({ state: { chain } });
  assert.equal(savedAtDebugStop(save([{ place: 4 }, { place: -6 }])), true);
  for (const text of [
    save([{ place: -6 }, { place: 4 }]),
    save([{ place: 0 }]),
    save([{ place: -1.5 }]),
    save([{ place: "-6" }]),
    save([]),
    save({ place: -6 }),
    JSON.stringify({ state: null }),
    "[]",
    "not JSON",
    "",
  ])
    assert.equal(savedAtDebugStop(text), false, text);
});

test("run at a statement stop runs nothing; Run goes on and stops at no later statement", async () => {
  const { session } = await stoppedAt(
    'say "a", instant\nsay "b", instant\nexit',
    'say "b", instant',
  );
  const before = session.exportSave();
  assert.deepEqual(session.run().events, []);
  assert.equal(session.exportSave(), before);
  const ran = session.runOn();
  assert.equal(session.view().status, "halted");
  assert.deepEqual(
    ran.events.flatMap((event) => (event.kind === "say" ? [event.text] : [])),
    ["b"],
  );
});

test("Step while waiting runs nothing, and the run after the wait settles stops at the next statement", async () => {
  const files = { "main.tease": 'wait 1 s\nsay "a", instant\nexit' };
  const debug = await built(compiled(files), true);
  const session = createFreshGeneratedSession(debug, FRESH);
  session.run();
  assert.equal(session.view().status, "waiting");
  const before = session.exportSave();
  assert.deepEqual(session.step().events, []);
  assert.equal(session.exportSave(), before);
  session.observeTime(1000);
  session.run();
  assert.equal(stopText(session, files), 'say "a", instant');
});

test("a fork keeps what Step asked for, forkInto takes only a build of its own code, and a stop forks only onto its own build", async () => {
  const files = { "main.tease": 'wait 1 s\nsay "a", instant\nexit' };
  const plan = compiled(files);
  const [release, debug] = [await built(plan, false), await built(plan, true)];
  const session = createFreshGeneratedSession(debug, FRESH);
  session.run();
  session.step();
  const copy = session.fork();
  copy.observeTime(1000);
  copy.run();
  assert.equal(stopText(copy, files), 'say "a", instant');
  assert.throws(() => copy.forkInto(release), /forks only by fork, onto its own build/);
  const other = await built(compiled({ "main.tease": 'wait 1 s\nsay "b", instant\nexit' }), false);
  assert.throws(() => session.forkInto(other), /a build of its own code/);
  assert.throws(() => createFreshGeneratedSession(release, FRESH).step(), /release build/);
});
test("after a text answer, the next statement's stop holds no handoff", async () => {
  const source = 'let a = askText("Q?")\nsay a, instant\nexit';
  const files = { "main.tease": source };
  const debug = await built(compiled(files), true);
  const session = createFreshGeneratedSession(debug, FRESH);
  session.run();
  const action = session.view().foregroundAction!;
  session.completeAction({
    actionId: action.actionId,
    actionKind: "interaction",
    interactionKind: "text",
    payload: { kind: "submittedText", submittedText: "an answer" },
  });
  // The settlement stop holds the answer's handoff, which its consumer takes before the next statement.
  // EVIDENCE: test-only: an `exportSave()` text, whose state has `interactionResultHandoff`.
  const settled = JSON.parse(session.exportSave()) as {
    state: { interactionResultHandoff: unknown };
  };
  assert.notEqual(settled.state.interactionResultHandoff, null);
  session.step();
  session.run();
  assert.equal(stopText(session, files), "say a, instant");
  const save = session.exportSave();
  restoreGeneratedSession(debug, save);
  // EVIDENCE: test-only: an `exportSave()` text, whose state has `interactionResultHandoff`.
  assert.equal((JSON.parse(save) as typeof settled).state.interactionResultHandoff, null);
});

test("a statement stop behind a running block is kept", async () => {
  const source =
    'showPermanentButton "Go" {\n  say "handler", instant\n  wait 1 s\n  say "done", instant\n}\nshowPermanentButton "Other" {\n  say "other", instant\n}\nwait 1 s\nsay "after", instant\nwait 5 s\nexit';
  const files = { "main.tease": source };
  const debug = await built(compiled(files), true);
  const session = createFreshGeneratedSession(debug, FRESH);
  session.step();
  session.run();
  for (let steps = 0; stopText(session, files) !== "wait 1 s"; steps += 1) {
    assert.ok(steps < 50, "no stop at wait 1 s");
    session.step();
  }
  session.step();
  assert.equal(session.pressPermanentButton(1).outcome.kind, "pressed");
  // The block runs and stops at its statements; the other button's click waits behind it.
  session.run();
  assert.equal(stopText(session, files), 'say "handler", instant');
  session.step();
  session.step();
  assert.equal(session.view().status, "waiting");
  assert.equal(session.pressPermanentButton(2).outcome.kind, "pressed");
  session.observeTime(2000);
  session.run();
  assert.equal(stopText(session, files), 'say "done", instant');
  const save = session.exportSave();
  assert.equal(restoreGeneratedSession(debug, save).exportSave(), save);
});

/**
 * A session of `source`'s debug build whose program is given `wrap(d)` for its statement stops and `library(rt)` for
 * its library, and the regions' results passed through `result`, so that a test can break the handshake between a
 * region and the driver.
 */
async function handshake(
  source: string,
  wrap: (d: StatementStops, other: (mark: number) => number) => MarkStops,
  result: (value: ReturnType<Region>, d: StatementStops) => ReturnType<Region> = (value) => value,
  library: (rt: GeneratedLibrary) => GeneratedLibrary = (rt) => rt,
) {
  const plan = compiled({ "main.tease": source });
  const { module, table } = generateJavaScript(plan, { form: "debug" });
  const imported: unknown = await import(
    `data:text/javascript;base64,${Buffer.from(module).toString("base64")}`
  );
  assert.ok(typeof imported === "object" && imported !== null && "default" in imported);
  // EVIDENCE: the debug form writes `program(rt, d)` as the default export.
  const program = imported.default as ProgramFunction<GeneratedLibrary>;
  // A mark of another region than `mark`'s: the first whose instruction is in or out of the first function as it is not.
  const { marks } = debugRowsOf(table);
  const inFunction = (mark: number) => {
    const at = marks[mark]!.instruction;
    const f = plan.functions[0];
    return f !== undefined && at >= f.entryInstruction && at < f.endInstruction;
  };
  const other = (mark: number) =>
    marks.findIndex((_, each) => inFunction(each) !== inFunction(mark));
  const build = loadBuild<GeneratedLibrary>(plan, table, (rt, d) => {
    const parts = program(library(rt), withHolds(d!, wrap(d!, other)));
    const each =
      (region: Region): Region =>
      (frame) =>
        result(region(frame), d!);
    return { files: parts.files.map(each), functions: parts.functions, blocks: parts.blocks ?? {} };
  });
  const session = createFreshGeneratedSession(build, FRESH);
  session.step();
  return session;
}

test("the driver and the stops refuse the listed breaks of a region's handshake with a statement stop", async () => {
  const source = 'say "a", instant\nsay "b", instant\nexit';
  let token: StatementStop | undefined;
  const breaks: readonly [string, () => Promise<GeneratedRuntimeSession>, RegExp][] = [
    [
      "asked, and not stopped",
      () => {
        // The first mark is asked and passed by; the region asks no other, so it returns with that ask outstanding.
        let asked = false;
        return handshake(source, (d) => ({
          ask: (mark) => (asked ? false : ((asked = true), d.ask(mark), false)),
          stop: d.stop.bind(d),
        }));
      },
      /was asked to stop at mark \d+ and did not/,
    ],
    [
      "asked twice",
      () =>
        handshake(source, (d) => ({
          ask: (mark) => d.ask(mark) && d.ask(mark),
          stop: d.stop.bind(d),
        })),
      /after asking for or taking a stop/,
    ],
    [
      "asked again after a stop",
      () =>
        handshake(source, (d) => ({
          ask: d.ask.bind(d),
          stop: (frame, mark, values) => (
            d.stop(frame, mark, values),
            d.ask(mark),
            d.stop(frame, mark, values)
          ),
        })),
      /after asking for or taking a stop/,
    ],
    [
      "a mark no index of the table",
      () =>
        handshake(source, (d) => {
          // A region of other code may ask with any value; a method's parameter admits the wider type.
          const loose: { ask(mark: unknown): boolean } = d;
          return { ask: () => loose.ask("length"), stop: d.stop.bind(d) };
        }),
      /mark length, which the table does not have/,
    ],
    [
      "stopped, not asked",
      () => handshake(source, (d) => ({ ask: () => true, stop: d.stop.bind(d) })),
      /which it was not asked to stop at/,
    ],
    [
      "a stop of another frame",
      () =>
        handshake(source, (d) => ({
          ask: d.ask.bind(d),
          stop: (frame, mark, values) => d.stop({ ...frame }, mark, values),
        })),
      /a frame other than the running one/,
    ],
    [
      "a stop at another region's mark",
      () =>
        handshake('function f {\n  say "in", instant\n}\nf()\nexit', (d, other) => ({
          ask: (mark) => d.ask(other(mark)),
          stop: (frame, mark, values) => d.stop(frame, other(mark), values),
        })),
      /which is not of its region/,
    ],
    [
      "a stop taken, another result returned",
      () =>
        handshake(
          source,
          (d) => d,
          (value, d) => (value === tokenOf(d) ? VOID : value),
        ),
      /took a statement stop or an event hold and returned another result/,
    ],
    [
      "a stop returned, not taken",
      () =>
        handshake(
          source,
          (d) => d,
          (value, d) => {
            if (value === tokenOf(d)) token = value;
            return token !== undefined && value !== token ? token : value;
          },
        ),
      /returned a statement stop or an event hold it did not take/,
    ],
    [
      "a stop past a wait still pending",
      () =>
        handshake(
          "wait 1 s\nexit",
          (d) => d,
          undefined,
          (rt) => ({ ...rt, await: () => false }),
        ),
      /with the session waiting, or where a block may start/,
    ],
    [
      "a stop where a block may start",
      () =>
        handshake(
          'timer async 0 s {\n  say "t", instant\n}\nexit',
          (d) => d,
          undefined,
          (rt) => ({ ...rt, due: () => false }),
        ),
      /with the session running, or where a block may start/,
    ],
  ];
  for (const [name, session, message] of breaks) {
    token = undefined;
    const stepped = await session();
    assert.throws(
      () => {
        stepped.run();
        for (let steps = 0; steps < 10; steps += 1) stepped.step();
      },
      message,
      name,
    );
  }
});

test("a region that took an event hold and returns the statement stop's token, or the other way round, is refused", async () => {
  const swapped = (d: StatementStops) => {
    assert.ok(d instanceof SessionStops);
    return new Map<unknown, ReturnType<Region>>([
      [d.token, d.holdToken],
      [d.holdToken, d.token],
    ]);
  };
  const swap = (value: ReturnType<Region>, d: StatementStops) => swapped(d).get(value) ?? value;
  // A boundary row's hold, taken by the module once the timers' requests are committed.
  const held = await handshake(
    'let later = timer async 9 s {\n  say "later", instant\n}\nlet t = timer async 1 s\nt.remaining = 0 ms\nsay "after", instant\nexit',
    (d) => d,
    swap,
  );
  assert.throws(
    () => held.stepToEvent(),
    /returned a statement stop or an event hold it did not take/,
  );
  const stopped = await handshake('say "a", instant\nexit', (d) => d, swap);
  assert.throws(() => stopped.run(), /returned a statement stop or an event hold it did not take/);
});

test("a stop whose frame holds a reference slot without its handle, or a handle without its slot, is refused", async () => {
  const plan = compiled({ "main.tease": "let a = [1]\na[1] = 2\nsay a[1], instant\nexit" });
  const reference = (await built(plan, true)).roots[0]!.slots.references.keys().next().value!;
  const place = placesOf(generateJavaScript(plan).table).findIndex((entry) => entry.file === 0);
  const breaks: readonly [
    string,
    (rt: GeneratedLibrary, d: StatementStops) => MarkStops,
    RegExp,
  ][] = [
    [
      "a set reference slot without its handle",
      (_, d) => ({
        ask: d.ask.bind(d),
        stop: (frame, mark, values) => {
          const slots = [...values];
          slots[reference] = null;
          return d.stop(frame, mark, slots);
        },
      }),
      /holding no handle of the registry/,
    ],
    [
      "a handle without its slot",
      (rt, d) => ({
        ask: d.ask.bind(d),
        stop: (frame, mark, values) => {
          rt.prepareValue({ keepsRoot: false, last: true }, place, 0);
          return d.stop(frame, mark, values);
        },
      }),
      /registry holding 1 handles, expected 0/,
    ],
  ];
  for (const [name, around, message] of breaks) {
    const session = createFreshGeneratedSession(await built(plan, true, around), FRESH);
    session.step();
    assert.throws(() => session.run(), message, name);
  }
});

/** A mark's two members of the debug form's `d`, which a test wraps. */
type MarkStops = Pick<StatementStops, "ask" | "stop">;

/** `stops` as the debug form's `d`, with the session's own event holds and unit rows `d` gives (#4388, #3027). */
function withHolds(d: StatementStops & EventHolds, stops: MarkStops): StatementStops & EventHolds {
  return {
    event: d.event.bind(d),
    hold: d.hold.bind(d),
    unit: d.unit.bind(d),
    keep: d.keep.bind(d),
    ask: stops.ask.bind(stops),
    stop: stops.stop.bind(stops),
  };
}

function tokenOf(d: StatementStops): StatementStop {
  assert.ok(d instanceof SessionStops);
  return d.token;
}
