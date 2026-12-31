import assert from "node:assert/strict";
import baseTest from "node:test";

import { BridgeRequestError } from "../../player/engine-bridge/client.js";
import { loadBuildSource } from "../../player/engine-bridge/build-source.js";
import type { PackageBuild } from "../../player/engine-bridge/player-ops.js";
import { NO_MARKS } from "../../player/debug/debug-history-marks.js";
import { sessionTransferText } from "../../player/persistence/session-transfer.js";
import {
  DebugFormUnavailableError,
  type PlayerBridge,
} from "../../player/runtime/player-bridge.js";
import type { PlayerSession } from "../../player/runtime/runtime-view.js";
import { compileProject } from "../../src/compiler.js";
import { generateJavaScript } from "../../src/compiler/javascript/generate.js";
import type { RandomOutcome } from "../../src/playback.js";
import { serializeValidatedRuntimeJson } from "../../src/runtime/snapshot/checkpoint-json.js";
import { DEFAULT_TEMPORAL_CONTEXT } from "../../src/temporal.js";
import { inProcessBridge } from "../helpers/bridge/in-process.js";
import { clockTicket } from "../helpers/clock-ticket.js";
import { skipping } from "../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

/*
 * Debug's random control on generated code through the Playroom's host (#3027, DEBUGGER.md "Random draws"): the page's
 * requests as `useRandomControl.ts` sends them, at each operation that runs the control on a live session, and the debug
 * form at each entry, a reload and an import among them. Expected values come from DEBUGGING.md "Controlled randomness".
 */

const lines = (...parts: readonly string[]) => parts.join("\n");
/** A repeating ranged timer whose rounds the catch-up reaches, with a block that says each round. */
const ROUNDS = lines(
  'let t = timer(duration: (1..=3) s, async: true, repeat: true) { say "tick", instant }',
  "wait 10 s",
  'say "done", instant',
  "exit",
);
/** An author's draw after a wait, which a control turned on after the Start reaches. */
const AUTHOR = lines("wait 1 s", "let x = randomInteger(1..=3)", 'say "x ${x}", instant', "exit");
const TWO_DRAWS = lines(
  "wait 1 s",
  "let x = randomInteger(1..=3)",
  "let y = randomInteger(1..=3)",
  'say "${x} ${y}", instant',
  "exit",
);
/** A block returns before the round, which Step's turn reaches (#4554's "step round"). */
const STEP_ROUND = lines(
  "let t = timer(duration: (1..=3) s, async: true, repeat: true)",
  'timer async 500 ms { say "block", instant }',
  "wait 1 s",
  'say "after", instant',
  "wait 5 s",
  "exit",
);
/**
 * A medium whose failed load report settles it, and a ranged timer whose round that report's catch-up reaches: the
 * observation before it waits behind the script's storage write.
 */
const MEDIA_ROUND = lines(
  'let m = playAudio async "m.mp3" {',
  "  at 1 s {",
  '    say "cue", instant',
  "  }",
  "}",
  "let t = timer(duration: (1..=3) s, async: true, repeat: true)",
  'save 77 as "inside"',
  "wait 10 s",
  "exit",
);
const OPTIONS = { debugMode: true, wallClockMs: 0, seed: 7 };
const INTEGER_1_3 = { kind: "integer", min: 1, max: 3 };
const number = (value: number): RandomOutcome => ({ kind: "number", value });

function forms(source: string) {
  const { plan, diagnostics } = compileProject([{ path: "main.tease", source }]);
  assert.ok(plan !== null, diagnostics[0]?.message);
  const of = (debug: boolean): PackageBuild => {
    const { table, module } = generateJavaScript(plan, debug ? { form: "debug" } : {});
    return { plan: serializeValidatedRuntimeJson(plan), table: JSON.stringify(table), module };
  };
  return { plan, release: of(false), debug: of(true) };
}

interface Host {
  readonly bridge: PlayerBridge;
  readonly owner: number;
  readonly token: string;
  readonly sites: readonly { readonly id: string; readonly kinds: readonly string[] }[];
  resetAt: number;
}

/**
 * An in-process host of `source`'s package; `debug: false` gives it no debug form, and `loading` holds its debug form's
 * load until it settles (a rejection fails the load).
 */
async function host(
  source: string,
  { debug = true, loading }: { readonly debug?: boolean; readonly loading?: Promise<void> } = {},
): Promise<Host> {
  const built = forms(source);
  const bridge = await inProcessBridge(undefined, async (_id, form) => {
    if (form !== "debug") return built.release;
    await loading;
    return debug ? built.debug : { kind: "unavailable", reason: "No debug form here." };
  });
  const reply = await bridge.client.request("prepare", { source: { kind: "package", id: "case" } });
  assert.ok(reply.result.kind === "prepared");
  return {
    bridge,
    owner: bridge.claim(Symbol("playroom")),
    token: reply.result.plan,
    sites: reply.result.metadata.randomSites,
    resetAt: 0,
  };
}
/** The page loads the debug form before it offers Steps, and Choose outcomes only where Steps is offered. */
const loadForm = (at: Host) => at.bridge.client.request("loadDebugForm", { plan: at.token });

const latest = (at: Host, session: PlayerSession) => at.bridge.latest(session) ?? session;
const says = (at: Host, session: PlayerSession) =>
  latest(at, session).events.flatMap((event) => (event.kind === "say" ? [event.text] : []));
const draw = (at: Host, session: PlayerSession) => latest(at, session).state.randomDraw ?? null;
const roundSite = (at: Host) => at.sites.find((each) => each.kinds.includes("timerRepeat"))!.id;
function deadline(at: Host, session: PlayerSession): number {
  const timer = latest(at, session).state.backgroundActions.find(
    (action) => action.kind === "timer",
  );
  assert.ok(timer?.kind === "timer");
  return timer.timer.deadlineMs!;
}

/** The page's random intent (`useRandomControl.flushRandom`): Choose outcomes with `sites`, or off with `null`. */
function intentOf(
  at: Host,
  sites: readonly (readonly [string, "random" | "untried"])[] | null,
  { reset = false, owner = at.owner } = {},
) {
  const intent = at.bridge.nextRandomIntent();
  if (reset) at.resetAt = intent;
  return { owner, control: sites === null ? null : { sites }, resetAt: at.resetAt, intent };
}
async function control(
  at: Host,
  sites: readonly (readonly [string, "random" | "untried"])[] | null,
  session?: PlayerSession,
  options?: { readonly reset?: boolean; readonly owner?: number },
) {
  return (
    await at.bridge.client.request(
      "randomControl",
      { intent: intentOf(at, sites, options) },
      session === undefined ? {} : { after: session.id },
    )
  ).result;
}
/** Continue's adoption of a restored session (`activation/work/adopt.ts`), under the newest intent. */
const adopt = (at: Host, session: PlayerSession) =>
  at.bridge.client.request(
    "adoptRandom",
    { session: session.id, intent: intentOf(at, []) },
    { after: session.id },
  );
const start = (at: Host, { stepping = false, intent = false, persistent = false } = {}) =>
  at.bridge.start(
    at.token,
    persistent ? { ...OPTIONS, persistentScriptStorage: true } : OPTIONS,
    false,
    intent ? { owner: at.owner, intent: intentOf(at, []) } : { owner: at.owner },
    undefined,
    stepping ? { step: true } : undefined,
  );
const observe = (at: Host, session: PlayerSession, atMs: number) =>
  at.bridge.request(session, "observeTime", { atMs, media: [] });
const resolve = (
  at: Host,
  session: PlayerSession,
  drawId: number,
  outcome: "natural" | "untried" | RandomOutcome,
  record = false,
) =>
  at.bridge.request(session, "resolveDraw", {
    drawId,
    outcome,
    record: record ? { resetAt: at.resetAt } : null,
  });
const tried = async (at: Host, session: PlayerSession, site: string) =>
  (await at.bridge.client.request("randomTried", { session: session.id, site })).result;

async function keepOf(at: Host, session: PlayerSession) {
  const shown = latest(at, session);
  const keep = await at.bridge.read(shown, "captureKeep", { plan: at.token });
  assert.ok(keep.kind === "captured");
  return { ...keep, planJson: keep.planJson!, events: shown.events.slice(0, keep.eventsThrough) };
}
async function restoredIn(
  to: Host,
  keep: Awaited<ReturnType<typeof keepOf>>,
  save = keep.snapshotJson,
) {
  const restored = await to.bridge.restoreKept(
    to.token,
    keep.planJson,
    save,
    keep.events,
    NO_MARKS,
  );
  assert.ok(typeof restored === "object", String(restored));
  return restored;
}
async function importedIn(from: Host, session: PlayerSession, to: Host) {
  const shown = latest(from, session);
  const checkpoint = await from.bridge.read(shown, "captureCheckpoint");
  const text = await sessionTransferText(
    {
      scope: "probe",
      release: null,
      name: null,
      session: {
        checkpointJson: checkpoint.checkpointJson,
        events: shown.events.slice(0, checkpoint.eventsThrough),
      },
      entries: [],
      media: [],
    },
    false,
  );
  const read = (await to.bridge.client.request("readTransfer", { text })).result;
  assert.ok(read.kind === "session");
  await to.bridge.client.request("reviewTransfer", {
    ticket: read.ticket,
    scope: "probe",
    plan: to.token,
  });
  const { snapshotJson } = (
    await to.bridge.client.request("transferCommit", { ticket: read.ticket })
  ).result;
  const planJson = (await to.bridge.client.request("planText", { plan: to.token })).result;
  const restored = await to.bridge.restoreKept(
    to.token,
    planJson,
    snapshotJson,
    read.events,
    NO_MARKS,
  );
  assert.ok(typeof restored === "object", String(restored));
  return restored;
}

/**
 * `session` kept and restored after a reload, or exported and imported as a session file, on a fresh host of the same
 * source whose debug form is loaded.
 */
async function as(
  kind: "restored" | "imported",
  at: Host,
  session: PlayerSession,
  source: string,
): Promise<{ readonly at: Host; readonly session: PlayerSession }> {
  const to = await host(source);
  await loadForm(to);
  const moved =
    kind === "restored"
      ? await restoredIn(to, await keepOf(at, session))
      : await importedIn(at, session, to);
  return { at: to, session: moved };
}

/** How an error a request meets shows: its class, code and whether it ended the session. */
async function failure<T>(work: () => Promise<T>) {
  try {
    await work();
    return null;
  } catch (error) {
    assert.ok(error instanceof BridgeRequestError, String(error));
    return { name: error.name, code: error.code, ended: error.ended };
  }
}

/**
 * Each operation of the host that runs a command under the room's control, by the runner command it reaches, with how
 * it brings a live session to a round's or an author's pause. Every operation takes the control through
 * `sessionForOperation` whatever the session's origin, so a restored or imported one is a case of `ENTRIES` only, as
 * Continue is (ruling on test review 1 of #4607).
 */
interface OpCase {
  readonly reaches: readonly string[];
  readonly play: () => Promise<{
    readonly at: Host;
    readonly session: PlayerSession;
    readonly kind: string;
  }>;
}
const OP_CASES: Readonly<Record<string, OpCase>> = {
  observeTime: {
    reaches: ["observeTime"],
    play: async () => {
      const at = await host(ROUNDS);
      const session = await start(at);
      await loadForm(at);
      await control(at, [], session);
      await observe(at, session, deadline(at, session));
      return { at, session, kind: "timerRepeat" };
    },
  },
  stepTime: {
    reaches: ["observeTime", "run"],
    play: async () => {
      const at = await host(ROUNDS);
      const session = await start(at);
      await loadForm(at);
      await control(at, [], session);
      assert.deepEqual(await at.bridge.request(session, "stepTime", { targetMs: 10_000 }), {
        moved: true,
      });
      return { at, session, kind: "timerRepeat" };
    },
  },
  "beginCatchUp, stepCatchUp, adoptCatchUp": {
    reaches: ["observeTime", "run"],
    play: async () => {
      // Without a debug form the session keeps the release form, whose late observation catches up on a copy.
      const at = await host(ROUNDS, { debug: false });
      const session = await start(at);
      await control(at, [], session);
      await at.bridge.request(session, "observeTime", { atMs: 0, media: [] });
      await at.bridge.request(session, "beginCatchUp", { targetMs: 9000 });
      let step: string = "more";
      for (let index = 0; index < 20 && step === "more"; index += 1)
        step = await at.bridge.request(session, "stepCatchUp", { budgetMs: 1000 });
      assert.equal(step, "done");
      assert.deepEqual(await at.bridge.request(session, "adoptCatchUp", null), { adopted: true });
      assert.ok(latest(at, session).state.currentSessionTimeMs < 9000);
      return { at, session, kind: "timerRepeat" };
    },
  },
  reportMediaLoad: {
    reaches: ["reportMediaLoad"],
    play: async () => {
      const at = await host(MEDIA_ROUND);
      const session = await start(at, { persistent: true });
      await at.bridge.request(session, "reportMediaLoad", {
        mediaId: 1,
        report: { kind: "loaded", durationMs: 5000 },
      });
      await at.bridge.request(session, "observeTime", {
        atMs: 1000,
        media: [{ mediaId: 1, segment: 1, progressMs: 1000 }],
      });
      await loadForm(at);
      await control(at, [], session);
      await at.bridge.request(session, "reportMediaLoad", {
        mediaId: 1,
        report: { kind: "failed" },
      });
      return { at, session, kind: "timerRepeat" };
    },
  },
  debugStep: {
    reaches: ["step"],
    play: async () => {
      // Stepped into `wait 1 s`; the observation stops in the block that came due, and Step's turn reaches the round.
      const at = await host(STEP_ROUND);
      const session = await start(at, { stepping: true });
      for (let index = 0; index < 3; index += 1)
        await at.bridge.request(session, "debugStep", null);
      await observe(at, session, 1500);
      await control(at, [], session);
      await at.bridge.request(session, "debugStep", null);
      return { at, session, kind: "timerRepeat" };
    },
  },
  debugRun: {
    reaches: ["runOn"],
    play: async () => {
      // Stepped into `wait 1 s`; once it elapsed the session stops before the draw, which Run then reaches.
      const at = await host(AUTHOR);
      const session = await start(at, { stepping: true });
      await at.bridge.request(session, "debugStep", null);
      await observe(at, session, 1000);
      await control(at, [], session);
      await at.bridge.request(session, "debugRun", null);
      return { at, session, kind: "randomInteger" };
    },
  },
  debugStepToEvent: {
    reaches: ["stepToEvent"],
    play: async () => {
      const at = await host(AUTHOR);
      const session = await start(at, { stepping: true });
      await at.bridge.request(session, "debugStep", null);
      await observe(at, session, 1000);
      await control(at, [], session);
      await at.bridge.request(session, "debugStepToEvent", null);
      return { at, session, kind: "randomInteger" };
    },
  },
};

for (const [op, spec] of Object.entries(OP_CASES))
  test(`${op} under Choose outcomes pauses at the draw it reaches, which a chosen outcome resolves`, async () => {
    const { at, session, kind: drawKind } = await spec.play();
    const paused = draw(at, session);
    assert.notEqual(paused, null, "no draw is published");
    assert.deepEqual([paused!.kind, paused!.support], [drawKind, INTEGER_1_3]);
    assert.ok(
      at.sites.some((site) => site.id === paused!.site),
      "the picker's site lookup",
    );
    // While the draw waits an observation refuses and changes nothing.
    const later = latest(at, session).state.observedSessionTimeMs + 5000;
    assert.deepEqual(await observe(at, session, later), {
      kind: "randomDrawPending",
      drawId: paused!.drawId,
    });
    const reply = await resolve(at, session, paused!.drawId, number(2));
    assert.deepEqual(reply.outcome, { kind: "resolved", forced: true });
    assert.equal(draw(at, session)?.drawId === paused!.drawId, false);
  });

test("every runner command that carries the control is reached by an operation's case", async () => {
  const { plan, release } = forms(ROUNDS);
  const runner = (await loadBuildSource(plan, release.table, release.module)).fresh(OPTIONS);
  // The runner's methods that run a command of the session, each given the control; every other method runs none.
  const CARRIES = [
    "run",
    "step",
    "stepToEvent",
    "runOn",
    "observeTime",
    "reportMediaLoad",
    "resumeRandomDraw",
  ];
  const RUNS_NONE: Readonly<Record<string, string>> = {
    constructor: "makes the runner",
    plan: "reads the plan",
    debug: "reads the build's form",
    traced: "reads the build's form",
    deliverTrace: "sets the trace's delivery",
    statementStop: "reads",
    eventStop: "reads",
    stepping: "reads",
    forkInto: "copies the session and its control",
    fork: "copies the session and its control",
    recordContinueCapture: "records the click's capture; no code runs",
    view: "reads",
    stageProjection: "reads",
    mediaPlaybackProjection: "reads",
    permanentButtonProjection: "reads",
    callStack: "reads",
    temporalPresentation: "reads",
    answerPresentation: "reads",
    setRandomControl: "sets the control",
    exportSave: "reads",
    beginRecording: "saves the anchor",
    recording: "reads",
    standing: "reads",
    answeredBy: "runs the answer it is given, whose commands are reached as theirs",
    completeAction: "settles an action; the next run draws",
    updateInteraction: "edits a form; no code runs",
    pressPermanentButton: "queues a block; the next run draws",
    applyExternalStorageEdit: "changes storage; no code runs",
    setDebugMode: "sets debugMode; no code runs",
    debugVariables: "reads",
    missingNames: "reads",
  };
  const methods = Object.getOwnPropertyNames(Object.getPrototypeOf(runner));
  assert.deepEqual(
    methods.filter((name) => !CARRIES.includes(name) && !(name in RUNS_NONE)),
    [],
    "a method neither carries the control nor is named as running none",
  );
  const reached = new Set(Object.values(OP_CASES).flatMap((spec) => spec.reaches));
  // `resumeRandomDraw` is every case's resolution; `run` is also Continue's (`ENTRIES`).
  reached.add("resumeRandomDraw");
  assert.deepEqual(
    CARRIES.filter((command) => !reached.has(command)),
    [],
  );
});

/**
 * Each way a session comes under the room's control (ruling 46388 on #3027): its Start, Choose outcomes turned on
 * mid-session, Continue after a reload, an import. Each runs the debug form, where an author's draw pauses, and its
 * resume runs the next draw under the control. A restored or imported session is continued in the page's order
 * (`activation/work/continue.ts`): its adoption, then `continue`, the first op to run it.
 */
const sendContinue = (at: Host, session: PlayerSession) =>
  at.bridge.request(session, "continue", {
    capture: { wallClockMs: 0, temporalContext: DEFAULT_TEMPORAL_CONTEXT },
  });
async function continued(moved: { readonly at: Host; readonly session: PlayerSession }) {
  await control(moved.at, [], moved.session);
  await adopt(moved.at, moved.session);
  await sendContinue(moved.at, moved.session);
  assert.notEqual(
    latest(moved.at, moved.session).facts.steps,
    null,
    "continue left the release form",
  );
  return moved;
}
const ENTRIES: Readonly<Record<string, () => Promise<{ at: Host; session: PlayerSession }>>> = {
  "a Start whose intent carries a control": async () => {
    const at = await host(TWO_DRAWS);
    return { at, session: await start(at, { intent: true }) };
  },
  "Choose outcomes turned on mid-session": async () => {
    const at = await host(TWO_DRAWS);
    const session = await start(at);
    await loadForm(at);
    await control(at, [], session);
    return { at, session };
  },
  "Continue after a reload": async () => {
    const first = await host(TWO_DRAWS);
    return continued(await as("restored", first, await start(first), TWO_DRAWS));
  },
  "an import": async () => {
    const first = await host(TWO_DRAWS);
    return continued(await as("imported", first, await start(first), TWO_DRAWS));
  },
};
for (const [entry, enter] of Object.entries(ENTRIES))
  test(`${entry}: the session runs the debug form, so an author's draw on Ask pauses, and so does the next after its chosen resume`, async () => {
    const { at, session } = await enter();
    await observe(at, session, 1000);
    const paused = draw(at, session);
    assert.notEqual(paused, null, "no draw is published");
    assert.equal(paused!.kind, "randomInteger");
    await resolve(at, session, paused!.drawId, number(2));
    const next = draw(at, session);
    assert.notEqual(next, null, "the resume ran the next draw without the control");
    await resolve(at, session, next!.drawId, number(3));
    assert.deepEqual(says(at, session), ["2 3"]);
  });

/**
 * Each way the control reaches a release session before its plan's debug form is loaded on the connection: the session
 * runs the release form until then, and the debug form from its first op after the load.
 */
const BEFORE_LOAD: Readonly<Record<string, () => Promise<{ at: Host; session: PlayerSession }>>> = {
  "Choose outcomes turned on mid-session": async () => {
    const at = await host(AUTHOR);
    const session = await start(at);
    await control(at, [], session);
    return { at, session };
  },
  "Continue's adoption after a reload": async () => {
    const first = await host(AUTHOR);
    const at = await host(AUTHOR);
    const session = await restoredIn(at, await keepOf(first, await start(first)));
    await control(at, [], session);
    await adopt(at, session);
    await sendContinue(at, session);
    return { at, session };
  },
  "an import's adoption": async () => {
    const first = await host(AUTHOR);
    const at = await host(AUTHOR);
    const session = await importedIn(first, await start(first), at);
    await control(at, [], session);
    await adopt(at, session);
    await sendContinue(at, session);
    return { at, session };
  },
  "the intent a reconnect sends again to a fresh connection": async () => {
    const first = await host(AUTHOR);
    const keep = await keepOf(first, await start(first));
    const at = await host(AUTHOR);
    await control(at, []);
    const session = await restoredIn(at, keep);
    await adopt(at, session);
    await sendContinue(at, session);
    return { at, session };
  },
};
for (const [entry, enter] of Object.entries(BEFORE_LOAD))
  test(`${entry} before the debug form is loaded: the release form runs until the load, then an author's draw on Ask pauses`, async () => {
    const { at, session } = await enter();
    await observe(at, session, 500);
    assert.equal(latest(at, session).facts.steps, null, "the debug form ran before its load");
    await loadForm(at);
    await observe(at, session, 1000);
    const paused = draw(at, session);
    assert.notEqual(paused, null, "no draw is published");
    await resolve(at, session, paused!.drawId, number(2));
    assert.deepEqual(says(at, session), ["x 2"]);
  });

test("a keep at an author's draw whose plan's debug form fails to load is refused with why", async () => {
  const first = await host(AUTHOR);
  const session = await start(first, { intent: true });
  await observe(first, session, 1000);
  assert.notEqual(draw(first, session), null, "no draw is published");
  const keep = await keepOf(first, session);
  const failed = new Error("The package request failed with HTTP 503.");
  const loading = Promise.reject(failed);
  loading.catch(() => {}); // Marked handled: each debug fetch awaits it.
  const to = await host(AUTHOR, { loading });
  await assert.rejects(
    to.bridge.restoreKept(to.token, keep.planJson, keep.snapshotJson, keep.events, NO_MARKS),
    (error) => error instanceof DebugFormUnavailableError && error.reason === failed.message,
  );
});

for (const loads of [true, false])
  test(`a Start under a control whose run ended while its debug form ${loads ? "loaded" : "failed to load"} starts nothing: RetiredRunError`, async () => {
    let settle = (_loads: boolean) => {};
    const loading = new Promise<void>((done, fail) => {
      settle = (ok) => (ok ? done() : fail(new Error("The debug bundle did not load.")));
    });
    const at = await host(AUTHOR, { loading });
    const other = await at.bridge.start(
      at.token,
      OPTIONS,
      false,
      { owner: at.owner },
      { run: 1, retires: null },
    );
    const first = failure(() =>
      at.bridge.start(
        at.token,
        OPTIONS,
        false,
        { owner: at.owner, intent: intentOf(at, []) },
        { run: 2, retires: 1 },
      ),
    );
    // A halt is handled on receipt (`worker-host.ts`), while the Start waits for its form; its stop begins run 3.
    const halted = at.bridge.halt(other, { error: "e", run: 3, stop: 1, retires: 2 });
    await new Promise((done) => setTimeout(done, 20));
    settle(loads);
    await halted;
    assert.equal((await first)?.name, "RetiredRunError");
  });

async function pausedAtRound(source = ROUNDS) {
  const at = await host(source);
  const session = await start(at);
  await control(at, [], session);
  await observe(at, session, deadline(at, session));
  const paused = draw(at, session);
  assert.notEqual(paused, null);
  return { at, session, paused: paused! };
}

test("resolveDraw natural goes on unforced; a chosen outcome with a record is forced and enters the site's history", async () => {
  const natural = await pausedAtRound();
  assert.deepEqual(
    (await resolve(natural.at, natural.session, natural.paused.drawId, "natural")).outcome,
    { kind: "resolved", forced: false },
  );
  assert.deepEqual(says(natural.at, natural.session), ["tick"]);
  const { at, session, paused } = await pausedAtRound();
  const first = deadline(at, session);
  const before = (await tried(at, session, paused.site))!.revision;
  const reply = await resolve(at, session, paused.drawId, number(3), true);
  assert.deepEqual(reply, { outcome: { kind: "resolved", forced: true }, revision: before + 1 });
  const history = (await tried(at, session, paused.site))!;
  assert.deepEqual([history.history.length, history.counts.map(([, count]) => count)], [1, [1]]);
  // The chosen 3 s: the round after is due 3000 ms after this one.
  assert.equal(deadline(at, session), first + 3000);
});

test("resolveDraw refuses a stale draw, an outcome the draw does not take (recording nothing) and a session not paused", async () => {
  const { at, session, paused } = await pausedAtRound();
  const before = (await tried(at, session, paused.site))!;
  const stale = await resolve(at, session, paused.drawId + 1, "natural");
  const invalid = await resolve(at, session, paused.drawId, number(9), true);
  assert.deepEqual([stale.outcome.kind, invalid.outcome.kind], ["staleDraw", "invalidOutcome"]);
  const after = (await tried(at, session, paused.site))!;
  assert.deepEqual([after.revision, after.history.length], [before.revision, 0]);
  assert.deepEqual(draw(at, session), paused);
  await resolve(at, session, paused.drawId, "natural");
  assert.equal(
    (await resolve(at, session, paused.drawId, "natural")).outcome.kind,
    "noPendingDraw",
  );
});

test("untried takes an outcome the site has not taken, once its natural one was taken", async () => {
  const at = await host(ROUNDS);
  const session = await start(at);
  await control(at, [], session);
  const taken = new Set<number>();
  for (let round = 0; round < 12; round += 1) {
    const due = deadline(at, session);
    await observe(at, session, due);
    const paused = draw(at, session);
    assert.ok(paused?.natural.kind === "number", `round ${round} did not pause`);
    const natural = paused.natural.value;
    if (taken.has(natural) && [1, 2, 3].some((value) => !taken.has(value))) {
      await resolve(at, session, paused.drawId, "untried", true);
      const chosen = (deadline(at, session) - due) / 1000;
      assert.equal(taken.has(chosen), false, `untried took ${chosen}; taken: ${[...taken]}`);
      return;
    }
    await resolve(at, session, paused.drawId, number(natural), true);
    taken.add(natural);
  }
  assert.fail("no round's natural outcome repeated one taken before");
});

test("a record asked for before a reset since enters nothing, and the chosen outcome still applies", async () => {
  const { at, session, paused } = await pausedAtRound();
  const old = at.resetAt;
  await control(at, [], session, { reset: true });
  const reply = await at.bridge.request(session, "resolveDraw", {
    drawId: paused.drawId,
    outcome: number(2),
    record: { resetAt: old },
  });
  assert.deepEqual(reply.outcome, { kind: "resolved", forced: true });
  assert.equal((await tried(at, session, paused.site))!.history.length, 0);
});

test("Next time: a site on Random goes on naturally and records it; on Prefer untried it spreads its rounds over every outcome", async () => {
  for (const next of ["random", "untried"] as const) {
    const at = await host(ROUNDS);
    const session = await start(at);
    await control(at, [[roundSite(at), next]], session);
    await observe(at, session, 9000);
    assert.equal(draw(at, session), null, next);
    const history = (await tried(at, session, roundSite(at)))!;
    assert.ok(history.history.length >= 3, next);
    // EVIDENCE: validation: `captureKeep` gives the session's save, whose state holds `randomControl`.
    const saved = JSON.parse((await keepOf(at, session)).snapshotJson) as {
      state: { randomControl: { forcedChoices: number } | null };
    };
    const forced = saved.state.randomControl?.forcedChoices ?? 0;
    if (next === "random") assert.equal(forced, 0);
    else {
      const counts = history.counts.map(([, count]) => count);
      assert.equal(counts.length, 3);
      assert.ok(Math.max(...counts) - Math.min(...counts) <= 1, JSON.stringify(history));
    }
  }
});

test("Choose outcomes off leaves a waiting draw until it is resolved naturally; later rounds go on", async () => {
  const { at, session, paused } = await pausedAtRound();
  await control(at, null, session);
  assert.deepEqual(draw(at, session), paused);
  await resolve(at, session, paused.drawId, "natural");
  await observe(at, session, 9000);
  assert.equal(draw(at, session), null);
});

test("a released session goes on without the control and adoptRandom gives it back; a restored one nobody adopted runs without it", async () => {
  const at = await host(ROUNDS);
  const session = await start(at);
  await control(at, [], session);
  await at.bridge.client.request("releaseRandom", { session: session.id }, { after: session.id });
  await observe(at, session, deadline(at, session));
  assert.equal(draw(at, session), null);
  await adopt(at, session);
  await observe(at, session, deadline(at, session));
  const paused = draw(at, session);
  assert.notEqual(paused, null);
  const reloaded = await host(ROUNDS);
  await control(reloaded, []);
  const restored = await restoredIn(reloaded, await keepOf(at, session));
  await resolve(reloaded, restored, paused!.drawId, "natural");
  await observe(reloaded, restored, deadline(reloaded, restored));
  assert.equal(draw(reloaded, restored), null, "a session nobody holds paused");
});

test("another Playroom's intent: randomTried gives null and a recorded or least-tried resolveDraw notOwned", async () => {
  const { at, session, paused } = await pausedAtRound();
  await control(at, [], undefined, { owner: at.owner + 1 });
  assert.equal(await tried(at, session, paused.site), null);
  assert.equal(
    (await resolve(at, session, paused.drawId, "natural", true)).outcome.kind,
    "notOwned",
  );
  assert.equal((await resolve(at, session, paused.drawId, "untried")).outcome.kind, "notOwned");
  assert.deepEqual(draw(at, session), paused);
});

test("a resume finishes its command under the control: the same observation's next round pauses again", async () => {
  const at = await host(ROUNDS);
  const session = await start(at);
  await control(at, [], session);
  await observe(at, session, 9000);
  const first = draw(at, session)!;
  await resolve(at, session, first.drawId, "natural");
  assert.notEqual(draw(at, session)?.drawId ?? first.drawId, first.drawId);
});

test("a catch-up copy begun without a control keeps none; the control applies from the session's next op", async () => {
  const at = await host(ROUNDS, { debug: false });
  const session = await start(at);
  await at.bridge.request(session, "beginCatchUp", { targetMs: 9000 });
  await control(at, [], session);
  let step: string = "more";
  for (let index = 0; index < 20 && step === "more"; index += 1)
    step = await at.bridge.request(session, "stepCatchUp", { budgetMs: 1000 });
  assert.deepEqual(await at.bridge.request(session, "adoptCatchUp", null), { adopted: true });
  assert.equal(draw(at, session), null);
  await observe(at, session, deadline(at, session));
  assert.notEqual(draw(at, session), null);
});

/** Holds `session`'s turn until the returned function releases it. */
function holdTurn(at: Host, session: PlayerSession) {
  let release = () => {};
  const held = at.bridge.section(
    session,
    clockTicket(),
    () => new Promise<void>((done) => (release = done)),
  );
  return async () => {
    release();
    await held;
  };
}
const CHANCES = lines("repeat 3 {", "  let hit = chance(50)", "}", "wait 10 s", "exit");

test("a reset an intent overtook still resets once, and a repeated reset serial resets nothing", async () => {
  const at = await host(CHANCES);
  const hit = at.sites[0]!.id;
  const first = await at.bridge.start(at.token, OPTIONS, false, {
    owner: at.owner,
    intent: intentOf(at, [[hit, "random"]]),
  });
  assert.equal((await tried(at, first, hit))!.history.length, 3);
  // The reset waits behind the session's held turn; a newer intent that carries it overtakes it.
  const release = holdTurn(at, first);
  const reset = at.bridge.client.request(
    "randomControl",
    { intent: intentOf(at, null, { reset: true }) },
    { after: first.id },
  );
  const second = await at.bridge.start(at.token, OPTIONS, false, {
    owner: at.owner,
    intent: intentOf(at, [[hit, "random"]]),
  });
  assert.equal((await tried(at, second, hit))!.history.length, 3, "forgotten, then three anew");
  await release();
  await reset;
  await control(at, [[hit, "random"]], second);
  assert.equal((await tried(at, second, hit))!.history.length, 3);
});

test("a session of a Playroom that ended neither decides by nor records into the next Playroom's history", async () => {
  const at = await host(
    lines("wait 1 s", "let hit = chance(50)", 'say "hit ${hit}", instant', "wait 10 s", "exit"),
  );
  const hit = at.sites[0]!.id;
  const old = await at.bridge.start(at.token, OPTIONS, false, {
    owner: at.owner,
    intent: intentOf(at, [[hit, "untried"]]),
  });
  // Its observation, queued before the handover, runs after the next Playroom asks at every draw.
  const release = holdTurn(at, old);
  const observed = observe(at, old, 2000);
  const next = await at.bridge.start(at.token, OPTIONS, false, {
    owner: at.owner + 1,
    intent: intentOf(at, [], { owner: at.owner + 1 }),
  });
  const before = JSON.stringify(await tried(at, next, hit));
  await release();
  await observed;
  assert.equal(draw(at, old), null, "the old session paused");
  assert.equal(says(at, old).length, 1, "the old session did not go on naturally");
  assert.equal(JSON.stringify(await tried(at, next, hit)), before, "the next history changed");
  assert.equal(await tried(at, old, hit), null);
});

test("an old Playroom's queued Least tried is refused before it reads the next Playroom's history", async () => {
  const at = await host(AUTHOR);
  const old = await start(at, { intent: true });
  await observe(at, old, 1000);
  const drawId = draw(at, old)!.drawId;
  const release = holdTurn(at, old);
  const queued = resolve(at, old, drawId, "untried", true);
  const next = await at.bridge.start(at.token, OPTIONS, false, {
    owner: at.owner + 1,
    intent: intentOf(at, [], { owner: at.owner + 1 }),
  });
  await observe(at, next, 1000);
  await resolve(at, next, draw(at, next)!.drawId, number(3), true);
  const before = JSON.stringify(await tried(at, next, at.sites[0]!.id));
  await release();
  assert.deepEqual((await queued).outcome, { kind: "notOwned" });
  assert.notEqual(draw(at, old), null, "the old session did not wait on");
  assert.equal(JSON.stringify(await tried(at, next, at.sites[0]!.id)), before);
});

test("a catch-up copy begun again after the control changed runs with it: its round pauses the adopted session", async () => {
  const at = await host(ROUNDS, { debug: false });
  const session = await start(at);
  await at.bridge.request(session, "beginCatchUp", { targetMs: 9000 });
  await control(at, [], session);
  await at.bridge.request(session, "beginCatchUp", { targetMs: 9000 });
  let step: string = "more";
  for (let index = 0; index < 20 && step === "more"; index += 1)
    step = await at.bridge.request(session, "stepCatchUp", { budgetMs: 1000 });
  assert.equal(step, "done");
  assert.deepEqual(await at.bridge.request(session, "adoptCatchUp", null), { adopted: true });
  assert.notEqual(draw(at, session), null, "a round ran without the control");
});

test("an intent older than the newest the connection applied changes nothing", async () => {
  const at = await host(ROUNDS);
  const session = await start(at);
  const older = intentOf(at, null);
  const newer = intentOf(at, []);
  await at.bridge.client.request("randomControl", { intent: newer }, { after: session.id });
  await at.bridge.client.request("randomControl", { intent: older }, { after: session.id });
  await observe(at, session, deadline(at, session));
  assert.notEqual(draw(at, session), null, "the older intent turned Choose outcomes off");
});

test("a control changed while a catch-up runs on a copy ends that catch-up at the session's next op", async () => {
  const at = await host(ROUNDS, { debug: false });
  const session = await start(at);
  await at.bridge.request(session, "beginCatchUp", { targetMs: 9000 });
  await control(at, [], session);
  await at.bridge.request(session, "setDebugMode", { on: true });
  assert.deepEqual(await at.bridge.request(session, "adoptCatchUp", null), { adopted: false });
});

test("a fork into the loaded debug form ends a catch-up on a release copy, even at an op that runs no command", async () => {
  const at = await host(
    lines("wait 10 s", "let x = randomInteger(1..=3)", 'say "x ${x}", instant', "exit"),
  );
  const session = await start(at);
  await control(at, [], session);
  await observe(at, session, 0);
  await at.bridge.request(session, "beginCatchUp", { targetMs: 5000 });
  await loadForm(at);
  // A keep forks the session and calls no engine command, so only the fork itself can end the copy.
  await keepOf(at, session);
  assert.equal(await at.bridge.request(session, "stepCatchUp", { budgetMs: 1000 }), "dropped");
  assert.deepEqual(await at.bridge.request(session, "adoptCatchUp", null), { adopted: false });
  await observe(at, session, 10_000);
  assert.notEqual(draw(at, session), null, "the author's draw did not pause");
});

test("Step forks a release session under a control into the debug form with that control: a later round pauses", async () => {
  // The debug form is not loaded when the control comes, so the session takes it in the release form at its next op;
  // Step then loads the form and forks the session into it.
  const at = await host(ROUNDS);
  const session = await start(at);
  await control(at, [], session);
  await observe(at, session, 0);
  await at.bridge.request(session, "debugStep", null);
  await at.bridge.request(session, "debugRun", null);
  await observe(at, session, deadline(at, session));
  assert.notEqual(draw(at, session), null, "the forked session lost the control");
});

/**
 * #4623 with #4607 (comment 46704 on #3027): an author's draw that pauses at a unit row, which no statement mark
 * stands before, through the host. A row is no stop, so the Worker reports no stop while the draw waits.
 */
const ROW = lines(
  "wait 1 s",
  "function f(n: integer = randomInteger(1..=3)) {",
  "  return n",
  "}",
  "let x = f()",
  'say "x ${x}", instant',
  "exit",
);
const stopOf = (at: Host, session: PlayerSession) => {
  const steps = latest(at, session).facts.steps;
  assert.notEqual(steps, null, "the session runs no debug form");
  return steps!.stop;
};
async function pausedAtRow(): Promise<{ readonly at: Host; readonly session: PlayerSession }> {
  const at = await host(ROW);
  const session = await start(at, { intent: true });
  await observe(at, session, 1000);
  return { at, session };
}

test("a draw paused at a unit row: its view, a kept save and an import, each resume, and no stop meanwhile", async () => {
  const plain = await host(ROW);
  const unpaused = await start(plain);
  await observe(plain, unpaused, 1000);
  const natural = says(plain, unpaused);
  assert.equal(natural.length, 1);
  const shown = async (moved: { readonly at: Host; readonly session: PlayerSession }) => {
    const paused = draw(moved.at, moved.session);
    assert.notEqual(paused, null, "no draw is published");
    assert.deepEqual([paused!.kind, paused!.support], ["randomInteger", INTEGER_1_3]);
    assert.ok(moved.at.sites.some((site) => site.id === paused!.site));
    assert.equal(stopOf(moved.at, moved.session), null);
    assert.deepEqual(says(moved.at, moved.session), []);
    return paused!;
  };
  const live = await pausedAtRow();
  const first = await shown(live);
  assert.deepEqual(await observe(live.at, live.session, 6000), {
    kind: "randomDrawPending",
    drawId: first.drawId,
  });
  // Each restored or imported copy is read from `live` before it resumes; a second live session takes the other outcome.
  const moved = async (kind: "restored" | "imported") => {
    const copy = await as(kind, live.at, live.session, ROW);
    await control(copy.at, [], copy.session);
    await adopt(copy.at, copy.session);
    return copy;
  };
  const chosen = number(2);
  const resumes = [
    ["restored", await moved("restored"), chosen],
    ["restored", await moved("restored"), "natural"],
    ["imported", await moved("imported"), chosen],
    ["imported", await moved("imported"), "natural"],
    ["live", live, chosen],
    ["live", await pausedAtRow(), "natural"],
  ] as const;
  for (const [way, played, outcome] of resumes) {
    const paused = await shown(played);
    assert.deepEqual(paused, { ...first, drawId: paused.drawId }, way);
    const forced = outcome !== "natural";
    const reply = await resolve(played.at, played.session, paused.drawId, outcome);
    assert.deepEqual(reply.outcome, { kind: "resolved", forced }, `${way} ${String(forced)}`);
    assert.deepEqual(
      says(played.at, played.session),
      forced ? ["x 2"] : natural,
      `${way} ${String(forced)}`,
    );
  }
});

test("Step and Step to event pause at a unit row's draw with no stop, and finish their command after the resume", async () => {
  for (const op of ["debugStep", "debugStepToEvent"] as const) {
    // Stepped through `wait 1 s` to the stop before `let x = f()`; without the control, `op` ends where its resume does.
    const stepped = async () => {
      const at = await host(ROW);
      const session = await start(at, { stepping: true });
      await at.bridge.request(session, "debugStep", null);
      await observe(at, session, 1000);
      assert.deepEqual([stopOf(at, session)?.kind, stopOf(at, session)?.line], ["statement", 5]);
      return { at, session };
    };
    const plain = await stepped();
    await plain.at.bridge.request(plain.session, op, null);
    const { at, session } = await stepped();
    await control(at, [], session);
    await at.bridge.request(session, op, null);
    const paused = draw(at, session);
    assert.notEqual(paused, null, `${op}: no draw is published`);
    assert.equal(stopOf(at, session), null, op);
    await resolve(at, session, paused!.drawId, number(2));
    assert.deepEqual(stopOf(at, session), stopOf(plain.at, plain.session), op);
    assert.deepEqual(says(at, session), op === "debugStep" ? [] : ["x 2"], op);
  }
});

test("a draw in main.tease's first statement pauses a Start under the control, and a chosen outcome resolves it", async () => {
  const at = await host(lines("let x = randomInteger(1..=3)", 'say "x ${x}", instant', "exit"));
  const session = await start(at, { intent: true });
  const paused = draw(at, session);
  assert.notEqual(paused, null, "no draw is published");
  assert.deepEqual([paused!.kind, paused!.support], ["randomInteger", INTEGER_1_3]);
  await resolve(at, session, paused!.drawId, number(2));
  assert.deepEqual(says(at, session), ["x 2"]);
});
