import assert from "node:assert/strict";
import test, { before, type TestContext } from "node:test";
import { watch } from "vue";

import { keepsImports } from "../../player/persistence/kept-sessions.js";
import type { SessionTransfer } from "../../player/persistence/session-transfer.js";
import {
  browser,
  FORMS,
  formsOf,
  loadDebugStepsPage,
  page,
  pause,
  place,
  replies,
  says,
  sceneClock,
  SCOPE,
  stores,
  type Forms,
  type Gate,
  type Page,
  type PageOptions,
  type Stores,
} from "../helpers/player/debug-steps-page.js";
import { readForImport } from "../helpers/player/transfer-read.js";
import { until } from "../helpers/player/worker-topology.js";

/*
 * Debug's transitions while a reply is held (#3027): each page action against each kind of reply the page can wait for,
 * through the real composables and in-process host, the reply held at the port until the action. An admitted cell
 * asserts the deciding requests in order (clock requests apart), `debugMode` as read, what shows and is offered; a cell
 * that admits nothing asserts that the control is not offered, or that the action changes nothing.
 */

before(loadDebugStepsPage);

const ROWS = [
  "Debug off",
  "Debug on",
  "Step",
  "Run",
  "Armed Start",
  "Unarmed Start",
  "Continue",
  "Import",
  "New preparation",
  "Halt",
  "Loss",
  "Reload",
] as const;
const COLUMNS = ["S", "R", "M", "T", "W", "F", "P", "A", "U", "C", "I", "H"] as const;
type Row = (typeof ROWS)[number];
type Column = (typeof COLUMNS)[number];
type Cell = `${Row} × ${Column}`;

/** The action table's codes (the report's table): each row's code by pending reply. */
const CODES: Readonly<Record<Row, readonly string[]>> = {
  "Debug off": ["Q−", "Q−", "Q−", "Q−", "Q−", "F−", "D−", "B−", "B−", "C−", "D−", "D−"],
  "Debug on": ["Q+", "Q+", "Q+", "Q+", "Q+", "F+", "D+", "B+", "B+", "C+", "D+", "D+"],
  Step: ["s", "s", "s", "s", "s", "fS", "pS", "b", "b", "b", "i", "h"],
  Run: ["r", "r", "r", "r", "r", "fR", "pR", "b", "b", "b", "i", "h"],
  "Armed Start": ["v", "v", "v", "v", "v", "fA", "pA", "b", "b", "b", "i", "h"],
  "Unarmed Start": ["v", "v", "v", "v", "v", "fU", "pU", "b", "b", "b", "i", "h"],
  Continue: ["v", "v", "v", "v", "v", "fC", "pC", "b", "b", "b", "i", "h"],
  Import: ["I", "I", "I", "I", "I", "I*", "I", "aI", "I", "I", "i", "I"],
  "New preparation": ["N", "N", "N", "N", "N", "N", "N", "N", "N", "N", "N", "N"],
  Halt: ["H", "H", "H", "H", "H", "Fh", "Ph", "Ah", "Ah", "Ch", "Ih", "Hh"],
  Loss: ["L", "L", "L", "L", "L", "L", "L", "L", "L", "L", "L", "L"],
  Reload: ["v/Rl", "v/Rl", "v/Rl", "v/Rl", "v/Rl", "Rl", "Rl", "Rl", "Rl", "Rl", "i/Rl", "h/Rl"],
};
/** The codes of the cells where the current owner admits nothing ordinary. */
const NOTHING = new Set(["v", "b", "i", "h", "Hh"]);

const code = (row: Row, column: Column) => CODES[row][COLUMNS.indexOf(column)]!;

// What reaches the wire that decides a transition: the Debug setting (`on`, `off`), Step, Run, Start, Continue, the
// import's commit and the error stop's halt.
const DECIDING = new Set(["debugStep", "debugRun", "start", "continue", "transferCommit", "halt"]);
function deciding(wire: Gate, from = 0): string[] {
  return wire.posts.slice(from).flatMap(({ op, args }) => {
    if (op === "setDebugMode") {
      // EVIDENCE: fixture: `setDebugMode`'s arguments are `{ on }`.
      return [(args as { readonly on: boolean }).on ? "on" : "off"];
    }
    return DECIDING.has(op) ? [op] : [];
  });
}
/** A short wait in real time, after which nothing more arrives for what the case holds. */
const quiet = () => pause(40);
/** The `debug` of the last `start` posted since `from`: a Debug Start's arm, `null` for an unarmed Start. */
function startArm(wire: Gate, from = 0): { readonly step: boolean } | null {
  const start = wire.posts.slice(from).findLast((post) => post.op === "start");
  assert.ok(start !== undefined, "a Start was posted");
  // EVIDENCE: fixture: `start`'s arguments carry the Debug Start's `debug`.
  return (start.args as { readonly debug?: { readonly step: boolean } }).debug ?? null;
}

const TIMED = formsOf(
  ["wait 5 s", 'say "after ${debugMode}", instant', "wait 60 s", "exit"].join("\n"),
);
const COPIED = formsOf(["wait 1 s", 'say "a", instant', "wait 60 s", "exit"].join("\n"));

/** `page`, whose lost connection a click replaces. */
const open = (
  ...[context, repositories, debug, active, release, options]: Parameters<typeof page>
) => page(context, repositories, debug, active, release, { recovers: true, ...options });

/** A page whose armed Start stands at its first statement stop, `main.tease:1:1`. */
async function stopped(
  context: TestContext,
  wire: Gate,
  forms: Forms = FORMS,
  repositories: Stores = stores(),
  options: PageOptions = {},
): Promise<Page> {
  const shown = await open(context, repositories, forms.debug, true, forms.release, {
    wire,
    ...options,
  });
  await until(() => shown.view()?.step === "offered", "the debug form", "host");
  shown.debug.steps.value!.step();
  await shown.player.activate();
  await until(
    () => shown.player.session.value?.facts.steps?.stop != null,
    "the first stop",
    "host",
  );
  return shown;
}
/** A page whose unarmed Start runs, with Debug as `active`. */
async function running(
  context: TestContext,
  wire: Gate,
  active: boolean,
  forms: Forms = FORMS,
  repositories: Stores = stores(),
  options: PageOptions = {},
): Promise<Page> {
  const shown = await open(context, repositories, forms.debug, active, forms.release, {
    wire,
    ...options,
  });
  await shown.player.activate();
  await until(
    () => shown.player.session.value?.state.status === "waiting",
    "the session waits",
    "host",
  );
  return shown;
}

/** A kept session of a debug room at its first stop, which the next page of `repositories` offers to continue. */
async function keptAtStop(
  context: TestContext,
  repositories: Stores,
  surface: ReturnType<typeof browser>,
) {
  const first = await stopped(context, replies(), FORMS, repositories);
  surface.hideAndShow();
  let kept = false;
  await until(
    () => {
      void repositories.debugRooms.read(SCOPE).then((room) => void (kept = room?.session === true));
      return kept;
    },
    "the stop kept",
    "host",
  );
  first.scope.stop();
}

/**
 * A session export of a debug session at its first stop, read through the host as the import dialog reads a file; one
 * donor's, which each receiving page reads and reviews on its own connection.
 */
let donorTransfer: Promise<SessionTransfer> | null = null;
function stoppedTransfer(context: TestContext): Promise<SessionTransfer> {
  donorTransfer ??= exportStopped(context);
  return donorTransfer;
}
async function exportStopped(context: TestContext): Promise<SessionTransfer> {
  const donor = await stopped(context, replies());
  const shown = donor.player.session.value!;
  const capture = await donor.bridge.read(shown, "captureCheckpoint");
  donor.scope.stop();
  return {
    scope: SCOPE,
    release: null,
    name: null,
    session: {
      checkpointJson: capture.checkpointJson,
      events: shown.events.slice(0, capture.eventsThrough),
    },
    entries: [],
    media: [],
  };
}
/** A page of the normal room with a reviewed session import of `transfer` (`review`) and how to review another. */
async function importer(
  context: TestContext,
  wire: Gate,
  transfer: SessionTransfer,
  repositories: Stores = stores(),
  active = false,
) {
  const shown = await open(context, repositories, FORMS.debug, active, FORMS.release, {
    wire,
    room: "normal",
  });
  const reviewAgain = async () =>
    shown.player.reviewSessionImport(await readForImport(shown.player, transfer));
  return { ...shown, review: await reviewAgain(), reviewAgain };
}

/** A promise's outcome once it settled: its value, or what it threw. */
function outcome<T>(promise: Promise<T>) {
  let settled: { readonly value: T } | { readonly error: unknown } | null = null;
  void promise.then(
    (value) => void (settled = { value }),
    (error: unknown) => void (settled = { error }),
  );
  return () => settled;
}

/** A page and its port gate, with the reply of one request withheld until `release`. */
interface Held<P extends Page = Page> {
  readonly p: P;
  readonly wire: Gate;
  /** The gate's log position when the held request was posted. */
  readonly from: number;
  readonly release: () => void;
}
async function held<P extends Page, T>(
  p: P,
  wire: Gate,
  op: string,
  act: () => T,
): Promise<Held<P>> {
  const from = wire.posts.length;
  const holding = wire.hold(op);
  void act();
  return { p, wire, from, release: await holding };
}

/** S: a Step from the first stop, its reply (the second stop) held. */
async function heldStep(context: TestContext, options?: PageOptions): Promise<Held> {
  const wire = replies();
  const p = await stopped(context, wire, FORMS, stores(), options);
  return held(p, wire, "debugStep", () => p.debug.steps.value!.step());
}
/** R: a Run from the first stop, its reply (the session running to its wait) held. */
async function heldRun(context: TestContext, options?: PageOptions): Promise<Held> {
  const wire = replies();
  const p = await stopped(context, wire, FORMS, stores(), options);
  return held(p, wire, "debugRun", () => p.debug.steps.value!.run());
}
/** M: Debug turned off at the first stop, the setting's acknowledgement held. */
async function heldOff(context: TestContext, options?: PageOptions): Promise<Held> {
  const wire = replies();
  const p = await stopped(context, wire, FORMS, stores(), options);
  return held(p, wire, "setDebugMode", () => (p.debug.active.value = false));
}
/** M: Debug turned on in a session that runs with it off, the setting's acknowledgement held. */
async function heldOn(context: TestContext): Promise<Held> {
  const wire = replies();
  const p = await running(context, wire, false);
  return held(p, wire, "setDebugMode", () => (p.debug.active.value = true));
}
/**
 * T: a session armed in its first wait (Step from the stop before it), observed past the wait, the observation's reply
 * (a stop before the `say` after it) held. `TIMED`'s session.
 */
async function heldObservation(context: TestContext, options?: PageOptions): Promise<Held> {
  const clock = sceneClock(context);
  const wire = replies();
  const p = await stopped(context, wire, TIMED, stores(), options);
  p.debug.steps.value!.step();
  await until(
    () => stop(p) === null && p.player.session.value?.facts.steps?.stepping === true,
    "armed in the wait",
    "host",
  );
  clock.advance(5_100);
  return held(p, wire, "observeTime", () => p.player.observe());
}
/**
 * T: a release session's late observation caught up on a copy (`COPIED`), with Debug as `active`, `op`'s reply held:
 * `adoptCatchUp`, once the host adopted the copy, or `stepCatchUp`, while it still holds it.
 */
async function heldCopy(
  context: TestContext,
  surface: ReturnType<typeof browser>,
  op: "adoptCatchUp" | "stepCatchUp",
  active = true,
): Promise<Held> {
  const clock = sceneClock(context);
  const wire = replies();
  const p = await running(context, wire, active, COPIED);
  clock.advance(20_250);
  return held(p, wire, op, () => surface.show());
}
/** W: a Debug Storage edit at the first stop, its reply held; the stop stays. */
async function heldEdit(context: TestContext, options?: PageOptions): Promise<Held> {
  const wire = replies();
  const p = await stopped(context, wire, FORMS, stores(), options);
  return held(p, wire, "applyStorageEdit", () =>
    p.player.editSavedData({ key: "k", value: 1, expected: undefined }),
  );
}
/** F: the prepared Start's debug form, its reply held: the first offer. */
async function heldForm(context: TestContext, active = true): Promise<Held> {
  const wire = replies();
  const holding = wire.hold("loadDebugForm");
  const p = await open(context, stores(), FORMS.debug, active, FORMS.release, { wire });
  const release = await holding;
  return { p, wire, from: 0, release };
}
/** F at a stop: the first stop, its form known, and a fresh read of that form held at the port. */
async function heldFormRead(context: TestContext): Promise<Held> {
  const wire = replies();
  const p = await stopped(context, wire);
  const { planToken: plan, connection: issuer } = p.player.session.value!;
  return held(p, wire, "loadDebugForm", () => p.player.statementSteps.form({ plan, issuer }));
}
/**
 * Stores whose next read of a kept session (the normal room's observation or `session`, the debug room's `session`),
 * once `hold()` was called, waits until the returned promise's release: a preparation's read before it offers Start or
 * Continue.
 */
function gatedStores(repositories: Stores = stores()) {
  let next: ((release: () => void) => void) | null = null;
  const gated =
    <A extends unknown[], R>(read: (...args: A) => Promise<R>) =>
    async (...args: A): Promise<R> => {
      const take = next;
      next = null;
      if (take !== null) await new Promise<void>((resolve) => take(resolve));
      return read(...args);
    };
  // The normal room reads its kept session in one observation, through the session imports over this store.
  const kept = repositories.keptSessions;
  if (keepsImports(kept)) kept.observe = gated(kept.observe.bind(kept));
  repositories.keptSessions = {
    ...repositories.keptSessions,
    session: gated(repositories.keptSessions.session.bind(repositories.keptSessions)),
  };
  repositories.debugRooms = {
    ...repositories.debugRooms,
    session: gated(repositories.debugRooms.session.bind(repositories.debugRooms)),
  };
  return { repositories, hold: () => new Promise<() => void>((resolve) => (next = resolve)) };
}
/** P: a new preparation of the script while its Start is offered (and, `armed`, armed), its kept-session read held. */
async function heldPreparation(context: TestContext, active = true, armed = false): Promise<Held> {
  const wire = replies();
  const { repositories, hold } = gatedStores();
  const p = await open(context, repositories, FORMS.debug, active, FORMS.release, { wire });
  if (active) await until(() => p.view()?.step === "offered", "the debug form", "host");
  if (armed) p.debug.steps.value!.step();
  const from = wire.posts.length;
  const holding = hold();
  void p.prepare();
  return { p, wire, from, release: await holding };
}
/** A, U: the Start clicked, armed or not, its reply held; Debug as `active`. */
async function heldStart(context: TestContext, armed: boolean, active = true): Promise<Held> {
  const wire = replies();
  const p = await open(context, stores(), FORMS.debug, active, FORMS.release, { wire });
  if (armed) {
    await until(() => p.view()?.step === "offered", "the debug form", "host");
    p.debug.steps.value!.step();
  }
  return held(p, wire, "start", () => p.player.activate());
}
/** C: Continue of a session kept at its first stop, its reply held; Debug as `active`. */
async function heldContinue(
  context: TestContext,
  surface: ReturnType<typeof browser>,
  active = true,
): Promise<Held> {
  const repositories = stores();
  await keptAtStop(context, repositories, surface);
  const wire = replies();
  const p = await open(context, repositories, FORMS.debug, active, FORMS.release, { wire });
  assert.equal(p.player.activation.value, "continue");
  return held(p, wire, "continue", () => p.player.activate());
}
/** I: a session import committing in the normal room, its commit's reply held. */
async function heldImport(context: TestContext, repositories: Stores = stores()) {
  // The script keeps a value and a session of its own, which an import that does not take effect leaves as they are.
  await repositories.scriptStorage.write("earlier", 1, []);
  await repositories.keptSessions.publish(SCOPE, {
    planJson: '{"earlier":"plan"}',
    snapshotJson: '{"earlier":"state"}',
    eventsFrom: 0,
    events: [],
    eventsJson: [],
    marks: { editedWhileDebugging: null, rewoundWhileDebugging: null },
  });
  const transfer = await stoppedTransfer(context);
  const wire = replies();
  const p = await importer(context, wire, transfer, repositories);
  let importing: Promise<void> = Promise.resolve();
  const hold = await held(p, wire, "transferCommit", () => {
    importing = p.player.importSession(p.review);
  });
  return { ...hold, importing, transfer };
}
/** The script's own saved values, kept session and staged import, as stored. */
async function keptState(repositories: Stores) {
  return {
    values: await repositories.scriptStorage.load(),
    session: await repositories.keptSessions.session(SCOPE),
    staged: await repositories.keptSessions.staged(SCOPE),
  };
}
/** H: a Playroom error at the first stop, the halt's acknowledgement held. */
async function heldHalt(context: TestContext, options?: PageOptions): Promise<Held> {
  const wire = replies();
  const p = await stopped(context, wire, FORMS, stores(), options);
  return held(p, wire, "halt", () => p.player.reportHostError(new Error("The Playroom failed.")));
}

/** Whether the shown session stands at a statement stop, and what Debug mode it reads. */
const stop = (p: Page) => p.player.session.value?.facts.steps?.stop ?? null;
const mode = (p: Page) => p.player.session.value?.state.debugMode ?? null;

const CELLS: Readonly<Record<Cell, (context: TestContext) => Promise<void>>> = {
  // Debug off (Q−, F−, D−, B−, C−): behind the work admitted before it, from then on nothing runs with Debug on.
  "Debug off × S": async (context) => {
    browser(context);
    const { p, wire, from, release } = await heldStep(context);
    p.debug.active.value = false;
    await quiet();
    assert.deepEqual(deciding(wire, from), ["debugStep"], "the off waits for the Step's reply");
    release();
    await until(() => says(p.player).length === 2, "the session runs on", "host");
    assert.deepEqual(deciding(wire, from), ["debugStep", "off", "debugRun"]);
    assert.deepEqual(says(p.player), ["start false", "a false"]);
    assert.equal(stop(p), null);
    // From a session that runs: the Step's reply arms its wait, which nothing shown says yet; the off runs it on.
    const runningWire = replies();
    const q = await running(context, runningWire, true);
    const armed = await held(q, runningWire, "debugStep", () => q.debug.steps.value!.step());
    q.debug.active.value = false;
    armed.release();
    await until(() => deciding(runningWire, armed.from).length === 3, "the off's turn", "host");
    assert.deepEqual(deciding(runningWire, armed.from), ["debugStep", "off", "debugRun"]);
    await quiet();
    assert.equal(
      q.player.session.value?.facts.steps?.stepping ?? false,
      false,
      "no Step left armed",
    );
  },
  "Debug off × R": async (context) => {
    browser(context);
    const { p, wire, from, release } = await heldRun(context);
    p.debug.active.value = false;
    await quiet();
    assert.deepEqual(deciding(wire, from), ["debugRun"], "it waits for its turn");
    release();
    await until(() => mode(p) === false, "the off applied", "host");
    assert.deepEqual(deciding(wire, from), ["debugRun", "off"]);
    assert.deepEqual(
      says(p.player),
      ["start true", "a true"],
      "the Run sent before it ran with Debug on",
    );
    assert.equal(stop(p), null);
  },
  "Debug off × M": async (context) => {
    browser(context);
    const { p, wire, from, release } = await heldOn(context);
    p.debug.active.value = false;
    await quiet();
    assert.deepEqual(deciding(wire, from), ["on"]);
    release();
    await until(
      () => deciding(wire, from).length === 2 && mode(p) === false,
      "the off applied",
      "host",
    );
    assert.deepEqual(deciding(wire, from), ["on", "off"]);
  },
  "Debug off × T": async (context) => {
    browser(context);
    const { p, wire, from, release } = await heldObservation(context);
    p.debug.active.value = false;
    await quiet();
    assert.deepEqual(deciding(wire, from), []);
    release();
    await until(
      () => says(p.player).length === 1,
      "the stop the observation reached is released",
      "host",
    );
    assert.deepEqual(says(p.player), ["after false"]);
    assert.deepEqual(deciding(wire, from), ["off", "debugRun"]);
  },
  "Debug off × W": async (context) => {
    browser(context);
    const { p, wire, from, release } = await heldEdit(context);
    p.debug.active.value = false;
    await quiet();
    assert.deepEqual(deciding(wire, from), []);
    release();
    await until(() => says(p.player).length === 2, "the session runs on", "host");
    assert.deepEqual(deciding(wire, from), ["off", "debugRun"]);
    assert.deepEqual(says(p.player), ["start false", "a false"]);
  },
  "Debug off × F": async (context) => {
    browser(context);
    const { p, wire, release } = await heldForm(context);
    assert.equal(p.view()?.step, "waiting");
    p.debug.active.value = false;
    release();
    await quiet();
    await p.player.activate();
    await until(() => says(p.player).length === 2, "the Start runs", "host");
    const start = wire.posts.find((post) => post.op === "start")!;
    // EVIDENCE: fixture: `start`'s arguments carry the session's options and the Debug Start's `debug`.
    const args = start.args as {
      readonly options: { readonly debugMode: boolean };
      readonly debug?: unknown;
    };
    assert.deepEqual(
      [args.options.debugMode, args.debug ?? null],
      [false, null],
      "a late form arms nothing",
    );
    assert.deepEqual(deciding(wire), ["start"]);
  },
  "Debug off × P": async (context) => {
    browser(context);
    const { p, wire, from, release } = await heldPreparation(context, true, true);
    p.debug.active.value = false;
    release();
    await until(() => p.player.activation.value === "start", "the new preparation's Start", "host");
    assert.deepEqual(deciding(wire, from), [], "no setting goes to a preparation");
    await p.player.activate();
    await until(() => says(p.player).length === 2, "the Start runs", "host");
    assert.deepEqual(says(p.player), ["start false", "a false"]);
    assert.equal(stop(p), null, "the arm went with Debug");
  },
  "Debug off × A": async (context) => {
    browser(context);
    const { p, wire, from, release } = await heldStart(context, true);
    const shownStops: unknown[] = [];
    const watching = p.scope.run(() =>
      watch(
        p.player.session,
        (next) => void (next?.facts.steps?.stop != null && shownStops.push(next)),
        { flush: "sync" },
      ),
    )!;
    context.after(watching);
    p.debug.active.value = false;
    assert.equal(p.player.session.value, null);
    release();
    await until(() => says(p.player).length === 2, "the Start runs on", "host");
    assert.deepEqual(shownStops, [], "the stop the Start reached never shows");
    assert.deepEqual(deciding(wire, from), ["start", "off", "debugRun"]);
    assert.deepEqual(says(p.player), ["start false", "a false"]);
  },
  "Debug off × U": async (context) => {
    browser(context);
    const { p, wire, from, release } = await heldStart(context, false);
    p.debug.active.value = false;
    release();
    await until(() => mode(p) === false, "the off applied", "host");
    assert.deepEqual(deciding(wire, from), ["start", "off"]);
    assert.deepEqual(
      says(p.player),
      ["start true", "a true"],
      "the Start sent before it ran with Debug on",
    );
  },
  "Debug off × C": async (context) => {
    const surface = browser(context);
    const { p, wire, from, release } = await heldContinue(context, surface);
    p.debug.active.value = false;
    release();
    await until(() => says(p.player).length === 2, "the Continue runs on", "host");
    assert.deepEqual(deciding(wire, from), ["continue", "off", "debugRun"]);
    assert.deepEqual(says(p.player), ["start false", "a false"]);
  },
  "Debug off × I": async (context) => {
    browser(context);
    // The normal room of a script with saved data runs with the Debug features off; turning off the Debug menu, which
    // the switch is part of, is the action here.
    const { p, wire, from, release, importing } = await heldImport(context);
    p.debug.menu.value = false;
    release();
    await importing;
    assert.equal(p.player.activation.value, "continue");
    assert.deepEqual(deciding(wire, from), ["transferCommit"]);
    await p.player.activate();
    await until(() => says(p.player).length === 2, "the imported stop runs on", "host");
    assert.deepEqual(deciding(wire, from), ["transferCommit", "off", "continue", "debugRun"]);
    assert.deepEqual(says(p.player), ["start false", "a false"]);
  },
  "Debug off × H": async (context) => {
    browser(context);
    const { p, wire, from, release } = await heldHalt(context);
    const shown = p.player.session.value;
    p.debug.active.value = false;
    release();
    await until(() => p.player.hostError.value !== null, "the error stop", "host");
    await quiet();
    assert.deepEqual(deciding(wire, from), ["halt"], "only the preference changes");
    assert.equal(p.player.session.value?.lineage, shown?.lineage);
    assert.equal(place(p.view()), null);
    p.player.prepare(p.preparation);
    await until(() => p.player.activation.value === "start", "a new Start", "host");
    await p.player.activate();
    await until(() => p.player.session.value?.state.status === "waiting", "it runs", "host");
    assert.equal(mode(p), false, "the preference changed during the stop");
  },

  // Debug on (Q+, F+, D+, B+, C+): sets the mode only, behind admitted work; an earlier off's release stays before it.
  "Debug on × S": async (context) => {
    browser(context);
    const { p, wire, from, release } = await heldStep(context);
    p.debug.active.value = false;
    p.debug.active.value = true;
    release();
    await until(() => mode(p) === true && says(p.player).length === 2, "off, then on", "host");
    assert.deepEqual(deciding(wire, from), ["debugStep", "off", "debugRun", "on"]);
    assert.deepEqual(says(p.player), ["start false", "a false"]);
    assert.equal(stop(p), null);
  },
  "Debug on × R": async (context) => {
    browser(context);
    const { p, wire, from, release } = await heldRun(context);
    p.debug.active.value = false;
    p.debug.active.value = true;
    release();
    await until(
      () => deciding(wire, from).length === 3 && mode(p) === true,
      "off, then on",
      "host",
    );
    assert.deepEqual(deciding(wire, from), ["debugRun", "off", "on"]);
    assert.deepEqual(says(p.player), ["start true", "a true"]);
  },
  "Debug on × M": async (context) => {
    browser(context);
    const { p, wire, from, release } = await heldOff(context);
    p.debug.active.value = true;
    await quiet();
    assert.deepEqual(deciding(wire, from), ["off"]);
    release();
    await until(
      () => mode(p) === true && says(p.player).length === 2,
      "the release, then on",
      "host",
    );
    assert.deepEqual(deciding(wire, from), ["off", "debugRun", "on"]);
    assert.deepEqual(says(p.player), ["start false", "a false"]);
    assert.equal(stop(p), null);
  },
  "Debug on × T": async (context) => {
    const surface = browser(context);
    const { p, wire, from, release } = await heldCopy(context, surface, "adoptCatchUp", false);
    p.debug.active.value = true;
    await quiet();
    assert.deepEqual(deciding(wire, from), [], "the setting waits for the copy");
    release();
    await until(() => mode(p) === true, "on applied", "host");
    assert.deepEqual(deciding(wire, from), ["on"]);
    const ops = wire.ops(from);
    assert.ok(ops.indexOf("adoptCatchUp") < ops.indexOf("setDebugMode"), ops.join(","));
  },
  "Debug on × W": async (context) => {
    browser(context);
    const { p, wire, from, release } = await heldEdit(context);
    p.debug.active.value = false;
    p.debug.active.value = true;
    release();
    await until(() => mode(p) === true && says(p.player).length === 2, "off, then on", "host");
    assert.deepEqual(deciding(wire, from), ["off", "debugRun", "on"]);
    assert.deepEqual(says(p.player), ["start false", "a false"]);
  },
  "Debug on × F": async (context) => {
    browser(context);
    const { p, wire, release } = await heldForm(context);
    p.debug.active.value = false;
    p.debug.active.value = true;
    await until(() => p.view()?.step === "offered", "the new Steps' own form", "host");
    release();
    await quiet();
    assert.equal(p.view()?.line, "Choose Step to stop before the first statement when you start.");
    assert.deepEqual(deciding(wire), [], "no setting goes to a preparation");
  },
  "Debug on × P": async (context) => {
    browser(context);
    const { p, wire, from, release } = await heldPreparation(context, false);
    p.debug.active.value = true;
    release();
    await until(() => p.player.activation.value === "start", "the new preparation's Start", "host");
    assert.deepEqual(deciding(wire, from), []);
    await p.player.activate();
    await until(() => says(p.player).length === 2, "the Start runs", "host");
    assert.deepEqual(says(p.player), ["start true", "a true"]);
  },
  "Debug on × A": async (context) => {
    browser(context);
    const { p, wire, from, release } = await heldStart(context, true);
    p.debug.active.value = false;
    p.debug.active.value = true;
    assert.equal(p.player.session.value, null);
    release();
    await until(() => mode(p) === true && says(p.player).length === 2, "off, then on", "host");
    assert.deepEqual(deciding(wire, from), ["start", "off", "debugRun", "on"]);
    assert.deepEqual(says(p.player), ["start false", "a false"]);
  },
  "Debug on × U": async (context) => {
    browser(context);
    const { p, wire, from, release } = await heldStart(context, false, false);
    p.debug.active.value = true;
    release();
    await until(() => mode(p) === true, "on applied", "host");
    assert.deepEqual(deciding(wire, from), ["start", "on"]);
    assert.deepEqual(says(p.player), ["start false", "a false"]);
  },
  "Debug on × C": async (context) => {
    const surface = browser(context);
    const { p, wire, from, release } = await heldContinue(context, surface, false);
    p.debug.active.value = true;
    release();
    await until(
      () => mode(p) === true && says(p.player).length === 2,
      "the release, then on",
      "host",
    );
    assert.deepEqual(deciding(wire, from), ["off", "continue", "debugRun", "on"]);
    assert.deepEqual(says(p.player), ["start false", "a false"]);
    // Debug on while the Continue's own setting (off) is acknowledged: the Continue sets it again before it goes on.
    const repositories = stores();
    await keptAtStop(context, repositories, surface);
    const before = replies();
    const q = await open(context, repositories, FORMS.debug, false, FORMS.release, {
      wire: before,
    });
    const setting = await held(q, before, "setDebugMode", () => q.player.activate());
    q.debug.active.value = true;
    setting.release();
    await until(() => stop(q) !== null, "the kept stop with Debug on", "host");
    assert.deepEqual(deciding(before, setting.from), ["off", "on", "continue"]);
  },
  "Debug on × I": async (context) => {
    browser(context);
    const repositories = stores();
    let creating = false;
    let open: (() => void) | undefined;
    const create = repositories.debugRooms.create;
    repositories.debugRooms = {
      ...repositories.debugRooms,
      create: async (...args: Parameters<typeof create>) => {
        creating = true;
        await new Promise<void>((resolve) => (open = resolve));
        return create(...args);
      },
    };
    const { p, wire, from, release, importing } = await heldImport(context, repositories);
    const before = await keptState(repositories);
    p.debug.active.value = true;
    await until(() => creating, "the room copy creates the debug room", "host");
    assert.equal(p.player.rooms.current.value, "debug");
    release();
    // Moved to the debug room before its commit, the import imported nothing and says so.
    await assert.rejects(importing, /A session can't be imported right now/u);
    assert.deepEqual(await keptState(repositories), before, "the script's data stays as it was");
    assert.equal(p.player.activation.value, null, "the room copy took the import's preparation");
    p.player.discardSessionReview(p.review.transfer);
    await until(() => wire.ops(from).includes("releaseTransfer"), "the ticket released", "host");
    open!();
    await until(() => p.player.activation.value === "start", "the debug room's Start", "host");
    assert.deepEqual(deciding(wire, from), ["transferCommit"]);
  },
  "Debug on × H": async (context) => {
    browser(context);
    const { p, wire, from, release } = await heldHalt(context);
    p.debug.active.value = false;
    p.debug.active.value = true;
    release();
    await until(() => p.player.hostError.value !== null, "the error stop", "host");
    await quiet();
    assert.deepEqual(deciding(wire, from), ["halt"], "only the preference changes");
    p.scope.stop();
    // A normal room with script storage: the room-copy route runs, and nothing is sent to the stopped session.
    const normal = replies();
    const shown = await running(context, normal, false, FORMS, stores(), { room: "normal" });
    const halting = await held(shown, normal, "halt", () =>
      shown.player.reportHostError(new Error("The Playroom failed.")),
    );
    shown.debug.active.value = true;
    halting.release();
    await until(() => shown.player.rooms.current.value === "debug", "the room copy", "host");
    await quiet();
    assert.deepEqual(
      deciding(normal, halting.from).filter((op) => !["halt", "start"].includes(op)),
      [],
      "no mode, Step or Run",
    );
  },

  // Step (s, fS, pS): where offered, it takes its turn in the session's queue and acts on the session as it is then.
  "Step × S": async (context) => {
    browser(context);
    const { p, wire, from, release } = await heldStep(context);
    p.debug.steps.value!.step();
    await quiet();
    assert.deepEqual(deciding(wire, from), ["debugStep"]);
    release();
    await until(() => place(p.view()) === "main.tease:3:1", "two stops on", "host");
    assert.deepEqual(deciding(wire, from), ["debugStep", "debugStep"]);
  },
  "Step × R": async (context) => {
    browser(context);
    const { p, wire, from, release } = await heldRun(context);
    p.debug.steps.value!.step();
    await quiet();
    assert.deepEqual(deciding(wire, from), ["debugRun"], "it waits for its turn");
    release();
    await until(
      () => p.player.session.value?.facts.steps?.stepping === true,
      "Step arms the wait",
      "host",
    );
    assert.deepEqual(deciding(wire, from), ["debugRun", "debugStep"]);
    assert.deepEqual(says(p.player), ["start true", "a true"]);
  },
  "Step × M": async (context) => {
    browser(context);
    // The off's acknowledgement held, Debug on again shows the Steps of the stop still shown.
    const { p, wire, from, release } = await heldOff(context);
    p.debug.active.value = true;
    await until(() => p.view()?.step === "offered", "Step offered again", "host");
    p.debug.steps.value!.step();
    release();
    await until(() => deciding(wire, from).length === 4, "the Step's turn", "host");
    await until(
      () => stop(p) === null && p.player.session.value?.facts.steps?.stepping === true,
      "Step arms the wait",
      "host",
    );
    assert.deepEqual(deciding(wire, from), ["off", "debugRun", "on", "debugStep"]);
    assert.deepEqual(says(p.player), ["start false", "a false"]);
  },
  "Step × T": async (context) => {
    const surface = browser(context);
    // The host adopted the copy: the Step after its reply forks the session and arms its wait.
    const adopted = await heldCopy(context, surface, "adoptCatchUp");
    await until(() => adopted.p.view()?.step === "offered", "Step offered", "host");
    adopted.p.debug.steps.value!.step();
    await quiet();
    assert.deepEqual(deciding(adopted.wire, adopted.from), []);
    adopted.release();
    await until(
      () => adopted.p.player.session.value?.facts.steps?.stepping === true,
      "Step arms the wait",
      "host",
    );
    assert.equal(stop(adopted.p), null);
    assert.deepEqual(deciding(adopted.wire, adopted.from), ["debugStep"]);
    adopted.p.scope.stop();
    // The host still holds the copy: the Step drops it, and the observation it falls back to reaches a stop.
    const copying = await heldCopy(context, surface, "stepCatchUp");
    await until(() => copying.p.view()?.step === "offered", "Step offered", "host");
    copying.p.debug.steps.value!.step();
    copying.release();
    await until(() => stop(copying.p) !== null, "the stop", "host");
    const ops = copying.wire.ops(copying.from);
    assert.equal(
      ops.includes("adoptCatchUp") && ops.indexOf("adoptCatchUp") < ops.indexOf("debugStep"),
      false,
      ops.join(","),
    );
  },
  "Step × W": async (context) => {
    browser(context);
    const { p, wire, from, release } = await heldEdit(context);
    p.debug.steps.value!.step();
    await quiet();
    assert.deepEqual(deciding(wire, from), []);
    release();
    await until(() => place(p.view()) === "main.tease:2:1", "the next stop", "host");
    assert.deepEqual(deciding(wire, from), ["debugStep"]);
  },
  "Step × F": async (context) => {
    browser(context);
    const { p, wire, release } = await heldForm(context);
    assert.equal(p.view()?.step, "waiting", "no Step before the form is known");
    release();
    await until(() => p.view()?.step === "offered", "Step offered", "host");
    p.debug.steps.value!.step();
    await p.player.activate();
    await until(() => stop(p) !== null, "the armed Start's first stop", "host");
    assert.deepEqual(deciding(wire), ["start"]);
    p.scope.stop();
    const { p: atStop, wire: read, from, release: answer } = await heldFormRead(context);
    atStop.debug.steps.value!.step();
    await until(() => place(atStop.view()) === "main.tease:2:1", "the next stop", "host");
    assert.deepEqual(deciding(read, from), ["debugStep"], "sent while the form read is held");
    answer();
  },
  "Step × P": async (context) => {
    browser(context);
    const { p, wire, from, release } = await heldPreparation(context);
    p.debug.steps.value!.step();
    assert.equal(p.view()?.run, true, "the rendered Start is armed");
    release();
    await until(
      () => p.view()?.line === "Choose Step to stop before the first statement when you start.",
      "the new Start unarmed",
      "host",
    );
    await p.player.activate();
    await until(() => says(p.player).length === 2, "the Start runs", "host");
    assert.equal(stop(p), null);
    assert.deepEqual(deciding(wire, from), ["start"]);
    assert.equal(startArm(wire, from), null, "the commit cleared the arm");
  },
  "Step × A": nothingWhileBeginning("A"),
  "Step × U": nothingWhileBeginning("U"),
  "Step × C": nothingWhileBeginning("C"),
  "Step × I": nothingWhileImporting,
  "Step × H": nothingWhileHalting,

  // Run (r, fR, pR).
  "Run × S": async (context) => {
    browser(context);
    const { p, wire, from, release } = await heldStep(context);
    p.debug.steps.value!.run();
    await quiet();
    assert.deepEqual(deciding(wire, from), ["debugStep"], "it waits for its turn");
    release();
    await until(() => says(p.player).length === 2, "the session runs on", "host");
    assert.deepEqual(deciding(wire, from), ["debugStep", "debugRun"]);
    assert.equal(stop(p), null);
  },
  "Run × R": async (context) => {
    browser(context);
    const { p, wire, from, release } = await heldRun(context);
    p.debug.steps.value!.run();
    await quiet();
    assert.deepEqual(deciding(wire, from), ["debugRun"], "it waits for its turn");
    release();
    await until(() => deciding(wire, from).length === 2, "both Runs", "host");
    await quiet();
    assert.deepEqual(deciding(wire, from), ["debugRun", "debugRun"]);
    assert.deepEqual(says(p.player), ["start true", "a true"]);
    assert.equal(stop(p), null);
  },
  "Run × M": async (context) => {
    browser(context);
    const { p, wire, from, release } = await heldOff(context);
    p.debug.active.value = true;
    await until(() => p.view()?.run === true, "Run offered again", "host");
    p.debug.steps.value!.run();
    release();
    await until(() => deciding(wire, from).length === 4, "the Run's turn", "host");
    assert.deepEqual(deciding(wire, from), ["off", "debugRun", "on", "debugRun"]);
    assert.deepEqual(says(p.player), ["start false", "a false"]);
    assert.equal(stop(p), null);
  },
  "Run × T": async (context) => {
    browser(context);
    const { p, wire, from, release } = await heldObservation(context);
    assert.equal(p.view()?.run, true, "Run offered in the armed wait");
    p.debug.steps.value!.run();
    await quiet();
    assert.deepEqual(deciding(wire, from), [], "it waits for its turn");
    release();
    await until(
      () => says(p.player).length === 1,
      "the stop the observation reached runs on",
      "host",
    );
    assert.deepEqual(deciding(wire, from), ["debugRun"]);
    assert.deepEqual(says(p.player), ["after true"]);
    assert.equal(stop(p), null);
  },
  "Run × W": async (context) => {
    browser(context);
    const { p, wire, from, release } = await heldEdit(context);
    p.debug.steps.value!.run();
    await quiet();
    assert.deepEqual(deciding(wire, from), [], "it waits for its turn");
    release();
    await until(() => says(p.player).length === 2, "the session runs on", "host");
    assert.deepEqual(deciding(wire, from), ["debugRun"]);
  },
  "Run × F": async (context) => {
    browser(context);
    const { p, wire, release } = await heldForm(context);
    assert.equal(p.view()?.run, false, "no Run on an unarmed Start");
    release();
    await until(() => p.view()?.step === "offered", "Step offered", "host");
    p.debug.steps.value!.step();
    p.debug.steps.value!.run();
    await p.player.activate();
    await until(() => says(p.player).length === 2, "the Start runs", "host");
    assert.equal(stop(p), null, "Run took the arm back");
    assert.deepEqual(deciding(wire), ["start"]);
    p.scope.stop();
    const { p: atStop, wire: read, from, release: answer } = await heldFormRead(context);
    atStop.debug.steps.value!.run();
    await until(() => says(atStop.player).length === 2, "the session runs on", "host");
    assert.equal(stop(atStop), null);
    assert.deepEqual(deciding(read, from), ["debugRun"], "sent while the form read is held");
    answer();
  },
  "Run × P": async (context) => {
    browser(context);
    const { p, wire, from, release } = await heldPreparation(context, true, true);
    p.debug.steps.value!.run();
    assert.equal(p.view()?.run, false, "the rendered Start disarmed");
    release();
    await until(() => p.player.activation.value === "start", "the new Start", "host");
    await p.player.activate();
    await until(() => says(p.player).length === 2, "the Start runs", "host");
    assert.equal(stop(p), null);
    assert.deepEqual(deciding(wire, from), ["start"]);
    assert.equal(startArm(wire, from), null, "unarmed");
  },
  "Run × A": nothingWhileBeginning("A"),
  "Run × U": nothingWhileBeginning("U"),
  "Run × C": nothingWhileBeginning("C"),
  "Run × I": nothingWhileImporting,
  "Run × H": nothingWhileHalting,

  // Armed Start, Unarmed Start, Continue (fA, fU, fC, pA, pU, pC): only the one offered starts.
  "Armed Start × S": nothingWhileShown("S"),
  "Armed Start × R": nothingWhileShown("R"),
  "Armed Start × M": nothingWhileShown("M"),
  "Armed Start × T": nothingWhileShown("T"),
  "Armed Start × W": nothingWhileShown("W"),
  "Armed Start × F": async (context) => {
    browser(context);
    // The form is known; another connection-level read (a file read for an import) is held.
    const wire = replies();
    const p = await open(context, stores(), FORMS.debug, true, FORMS.release, { wire });
    await until(() => p.view()?.step === "offered", "the debug form", "host");
    p.debug.steps.value!.step();
    const { release } = await held(p, wire, "readTransfer", () =>
      p.player.readTransfer({ bytes: new Uint8Array([1, 2, 3]) }).catch(() => {}),
    );
    await p.player.activate();
    await until(() => stop(p) !== null, "the armed Start's first stop", "host");
    release();
    await quiet();
    assert.equal(place(p.view()), "main.tease:1:1");
    assert.deepEqual(deciding(wire), ["start"]);
    assert.deepEqual(startArm(wire), { step: true });
  },
  "Armed Start × P": async (context) => {
    browser(context);
    const { p, wire, from, release } = await heldPreparation(context, true, true);
    await p.player.activate();
    await until(() => stop(p) !== null, "the armed Start's first stop", "host");
    release();
    await quiet();
    assert.equal(
      p.player.activation.value,
      null,
      "the preparation's reply offers nothing over the session",
    );
    assert.equal(place(p.view()), "main.tease:1:1");
    assert.deepEqual(deciding(wire, from), ["start"]);
  },
  "Armed Start × A": nothingWhileBeginning("A"),
  "Armed Start × U": nothingWhileBeginning("U"),
  "Armed Start × C": nothingWhileBeginning("C"),
  "Armed Start × I": nothingWhileImporting,
  "Armed Start × H": nothingWhileHalting,

  "Unarmed Start × S": nothingWhileShown("S"),
  "Unarmed Start × R": nothingWhileShown("R"),
  "Unarmed Start × M": nothingWhileShown("M"),
  "Unarmed Start × T": nothingWhileShown("T"),
  "Unarmed Start × W": nothingWhileShown("W"),
  "Unarmed Start × F": async (context) => {
    browser(context);
    const { p, wire, release } = await heldForm(context);
    await p.player.activate();
    await until(() => says(p.player).length === 2, "the Start runs", "host");
    assert.equal(startArm(wire), null, "unarmed while the form is pending");
    release();
    await until(() => p.view()?.step === "offered", "Step offered on the session", "host");
    assert.equal(
      p.player.session.value?.facts.steps?.stepping ?? false,
      false,
      "the form's reply arms nothing",
    );
    assert.deepEqual(deciding(wire), ["start"]);
  },
  "Unarmed Start × P": async (context) => {
    browser(context);
    const { p, wire, from, release } = await heldPreparation(context);
    await p.player.activate();
    await until(() => says(p.player).length === 2, "the Start runs", "host");
    release();
    await quiet();
    assert.equal(p.player.activation.value, null);
    assert.deepEqual(says(p.player), ["start true", "a true"]);
    assert.deepEqual(deciding(wire, from), ["start"]);
  },
  "Unarmed Start × A": nothingWhileBeginning("A"),
  "Unarmed Start × U": nothingWhileBeginning("U"),
  "Unarmed Start × C": nothingWhileBeginning("C"),
  "Unarmed Start × I": nothingWhileImporting,
  "Unarmed Start × H": nothingWhileHalting,

  "Continue × S": nothingWhileShown("S"),
  "Continue × R": nothingWhileShown("R"),
  "Continue × M": nothingWhileShown("M"),
  "Continue × T": nothingWhileShown("T"),
  "Continue × W": nothingWhileShown("W"),
  "Continue × F": async (context) => {
    const surface = browser(context);
    const repositories = stores();
    await keptAtStop(context, repositories, surface);
    const wire = replies();
    const p = await open(context, repositories, FORMS.debug, true, FORMS.release, { wire });
    assert.equal(p.player.activation.value, "continue");
    // A connection-level read (a file read for an import) held.
    const { release } = await held(p, wire, "readTransfer", () =>
      p.player.readTransfer({ bytes: new Uint8Array([1, 2, 3]) }).catch(() => {}),
    );
    await p.player.activate();
    await until(() => stop(p) !== null, "the kept stop", "host");
    release();
    await quiet();
    assert.equal(place(p.view()), "main.tease:1:1");
    assert.deepEqual(deciding(wire), ["continue"]);
  },
  "Continue × P": async (context) => {
    const surface = browser(context);
    const repositories = stores();
    await keptAtStop(context, repositories, surface);
    const wire = replies();
    const p = await open(context, repositories, FORMS.debug, true, FORMS.release, { wire });
    const { from, release } = await held(p, wire, "restoreKept", () => p.prepare());
    await p.player.activate();
    await until(() => stop(p) !== null, "the kept stop", "host");
    release();
    await quiet();
    assert.equal(
      p.player.activation.value,
      null,
      "the preparation's reply offers nothing over the session",
    );
    assert.deepEqual(deciding(wire, from), ["continue"]);
  },
  "Continue × A": nothingWhileBeginning("A"),
  "Continue × U": nothingWhileBeginning("U"),
  "Continue × C": nothingWhileBeginning("C"),
  "Continue × I": nothingWhileImporting,
  "Continue × H": nothingWhileHalting,

  // Admit a current-script import's commit (I, I*, aI): it retires the activation and offers the import's own once its
  // preparation commits; a session with Steps lives in the debug room, where a session import is refused.
  "Import × S": async (context) => {
    const surface = browser(context);
    const { p, wire, review, room } = await copyPending(context, surface);
    const from = wire.posts.length;
    const release = await held(p, wire, "debugStep", () => p.debug.steps.value!.step()).then(
      (each) => each.release,
    );
    assert.equal(p.player.rooms.current.value, "normal");
    await assert.rejects(p.player.importSession(review), /can't be imported right now/u);
    release();
    await until(() => p.player.session.value?.facts.steps?.stepping === true, "Step arms", "host");
    room();
    await until(() => p.player.rooms.current.value === "debug", "the room copy", "host");
    await assert.rejects(p.reviewAgain(), /can't be imported into the debug room/u);
    // The room copy applies Debug to the session that goes on in the debug room.
    assert.deepEqual(deciding(wire, from), ["debugStep", "on"]);
  },
  "Import × R": async (context) => {
    const surface = browser(context);
    const { p, wire, review, room } = await copyPending(context, surface);
    p.debug.steps.value!.step();
    await until(() => p.view()?.run === true, "Run offered", "host");
    const from = wire.posts.length;
    const release = await held(p, wire, "debugRun", () => p.debug.steps.value!.run()).then(
      (each) => each.release,
    );
    await assert.rejects(p.player.importSession(review), /can't be imported right now/u);
    release();
    await until(() => p.view()?.run === false, "Run runs on", "host");
    room();
    await until(() => p.player.rooms.current.value === "debug", "the room copy", "host");
    await assert.rejects(p.reviewAgain(), /can't be imported into the debug room/u);
    assert.deepEqual(deciding(wire, from), ["debugRun", "on"]);
  },
  "Import × M": async (context) => {
    const surface = browser(context);
    const { p, wire, review, room } = await copyPending(context, surface);
    p.debug.steps.value!.step();
    await until(() => p.player.session.value?.facts.steps?.stepping === true, "Step arms", "host");
    const from = wire.posts.length;
    // Debug off in the normal room: the host's mode is off already, so the off transition is its Run, held.
    const release = await held(p, wire, "debugRun", () => (p.debug.active.value = false)).then(
      (each) => each.release,
    );
    await assert.rejects(p.player.importSession(review), /can't be imported right now/u);
    release();
    await until(
      () => p.player.session.value?.facts.steps?.stepping === false,
      "the off ran on",
      "host",
    );
    room();
    assert.deepEqual(deciding(wire, from), ["debugRun"]);
  },
  "Import × T": async (context) => {
    const surface = browser(context);
    const transfer = await stoppedTransfer(context);
    const clock = sceneClock(context);
    const wire = replies();
    const p = await importer(context, wire, transfer);
    await p.player.activate();
    await until(
      () => p.player.session.value?.state.status === "waiting",
      "the session waits",
      "host",
    );
    clock.advance(2_000);
    const { from, release } = await held(p, wire, "observeTime", () => surface.show());
    await importsOver(p, from, release, wire);
  },
  "Import × W": async (context) => {
    browser(context);
    const transfer = await stoppedTransfer(context);
    const wire = replies();
    const p = await importer(context, wire, transfer);
    await p.player.activate();
    await until(
      () => p.player.session.value?.state.status === "waiting",
      "the session waits",
      "host",
    );
    const { from, release } = await held(p, wire, "applyStorageEdit", () =>
      p.player.editSavedData({ key: "k", value: 1, expected: undefined }),
    );
    await importsOver(p, from, release, wire);
  },
  "Import × F": async (context) => {
    browser(context);
    const transfer = await stoppedTransfer(context);
    const wire = replies();
    const p = await importer(context, wire, transfer);
    // A second review of the file, its reply held: its ticket cannot commit before it is reviewed.
    const reviewing = outcome(
      readForImport(p.player, transfer).then(async (read) => {
        const holding = wire.hold("reviewTransfer");
        const review = p.player.reviewSessionImport(read);
        return { release: await holding, review };
      }),
    );
    await until(() => reviewing() !== null, "the second review held", "host");
    const second = reviewing()!;
    assert.ok("value" in second);
    // The ticket reviewed before it commits as any import.
    await p.player.importSession(p.review);
    assert.equal(p.player.activation.value, "continue");
    second.value.release();
    await second.value.review.catch(() => {});
    assert.deepEqual(deciding(wire), ["transferCommit"]);
  },
  "Import × P": async (context) => {
    browser(context);
    const transfer = await stoppedTransfer(context);
    const wire = replies();
    const { repositories, hold } = gatedStores();
    const p = await importer(context, wire, transfer, repositories);
    const from = wire.posts.length;
    const holding = hold();
    void p.prepare();
    await importsOver(p, from, await holding, wire);
  },
  "Import × A": async (context) => {
    browser(context);
    // With script storage, an armed Start is the debug room's (the room copy excludes Start while it is pending), where
    // a session import is refused.
    const transfer = await stoppedTransfer(context);
    const wire = replies();
    const p = await open(context, stores(), FORMS.debug, true, FORMS.release, { wire });
    await until(() => p.view()?.step === "offered", "the debug form", "host");
    p.debug.steps.value!.step();
    const armed = await held(p, wire, "start", () => p.player.activate());
    await assert.rejects(
      readForImport(p.player, transfer).then((read) => p.player.reviewSessionImport(read)),
      /can't be imported into the debug room/u,
    );
    armed.release();
    await until(() => stop(p) !== null, "the armed Start's stop", "host");
    // Without script storage, there is no current-script import.
    const { scriptStorage: _, ...bare } = stores();
    const bareWire = replies();
    const q = await open(context, bare, FORMS.debug, true, FORMS.release, {
      wire: bareWire,
      room: "normal",
    });
    await until(() => q.view()?.step === "offered", "the debug form", "host");
    q.debug.steps.value!.step();
    const start = await held(q, bareWire, "start", () => q.player.activate());
    await assert.rejects(q.player.importSession(null), /can't be imported right now/u);
    start.release();
    await until(() => stop(q) !== null, "the armed Start's stop", "host");
  },
  "Import × U": async (context) => {
    browser(context);
    const transfer = await stoppedTransfer(context);
    const wire = replies();
    const p = await importer(context, wire, transfer);
    const { from, release } = await held(p, wire, "start", () => p.player.activate());
    await importsOver(p, from, release, wire, ["start", "transferCommit"]);
    await p.player.activate();
    await until(() => says(p.player).length === 2, "the imported stop runs on", "host");
    assert.deepEqual(deciding(wire, from), [
      "start",
      "transferCommit",
      "off",
      "continue",
      "debugRun",
    ]);
    assert.deepEqual(says(p.player), ["start false", "a false"]);
  },
  "Import × C": async (context) => {
    const surface = browser(context);
    const transfer = await stoppedTransfer(context);
    const repositories = stores();
    const first = await running(context, replies(), false, FORMS, repositories, { room: "normal" });
    surface.hideAndShow();
    let kept = false;
    await until(
      () => {
        void repositories.keptSessions.session(SCOPE).then((each) => void (kept = each !== null));
        return kept;
      },
      "the normal session kept",
      "host",
    );
    first.scope.stop();
    const wire = replies();
    const p = await importer(context, wire, transfer, repositories);
    assert.equal(p.player.activation.value, "continue");
    const { from, release } = await held(p, wire, "continue", () => p.player.activate());
    // The Continue under way retires: its session, once named, is halted.
    await importsOver(p, from, release, wire, ["continue", "halt", "transferCommit"]);
  },
  "Import × I": async (context) => {
    browser(context);
    const { p, release, importing } = await heldImport(context);
    assert.equal(p.player.activation.value, null);
    await assert.rejects(
      p.player.importSession(await p.reviewAgain()),
      /can't be imported right now/u,
    );
    release();
    await importing;
    assert.equal(p.player.activation.value, "continue");
    // A saved-data import of the script, held at the switch of its values' head: it replaces the keep and offers Start.
    const repositories = stores();
    let replacing: ((release: () => void) => void) | null = null;
    const gate = repositories.keptSessions.gate.bind(repositories.keptSessions);
    repositories.keptSessions.gate = async (...args: Parameters<typeof gate>) => {
      const take = replacing;
      replacing = null;
      if (take !== null) await new Promise<void>((resolve) => take(resolve));
      return gate(...args);
    };
    const transfer = await stoppedTransfer(context);
    const q = await importer(context, replies(), transfer, repositories);
    await q.player.importSession(q.review);
    assert.equal(q.player.activation.value, "continue");
    const reviewed = await q.player.reviewSavedDataImport({
      scripts: [{ scope: SCOPE, name: null, photos: [], entries: [{ key: "k", value: 1 }] }],
      images: [],
    });
    const holding = new Promise<() => void>((resolve) => (replacing = resolve));
    const saving = q.player.importSavedData(reviewed, new Set([SCOPE]));
    const releaseSaving = await holding;
    assert.equal(q.player.activation.value, null);
    await assert.rejects(
      q.player.importSession(await q.reviewAgain()),
      /can't be imported right now/u,
    );
    releaseSaving();
    await saving;
    assert.equal(q.player.activation.value, "start");
  },
  "Import × H": async (context) => {
    browser(context);
    const transfer = await stoppedTransfer(context);
    const wire = replies();
    const p = await importer(context, wire, transfer);
    await p.player.activate();
    await until(
      () => p.player.session.value?.state.status === "waiting",
      "the session waits",
      "host",
    );
    const { from, release } = await held(p, wire, "halt", () =>
      p.player.reportHostError(new Error("The Playroom failed.")),
    );
    await p.player.importSession(p.review);
    release();
    await quiet();
    assert.equal(p.player.session.value, null, "the stopped session is not revived");
    assert.equal(p.player.activation.value, "continue");
    assert.deepEqual(deciding(wire, from), ["halt", "transferCommit"]);
  },

  // New preparation commits (N): it retires the old epoch and offers only its own Start; the old lineage gets no later
  // Step, Run or setting, and of its held work only an observation's or a Storage edit's reply shows (#4325).
  "New preparation × S": newPreparationOver(heldStep, { off: true }),
  "New preparation × R": newPreparationOver(heldRun, { off: true }),
  "New preparation × M": async (context) => {
    browser(context);
    // Debug on again shows the Steps of the stop still shown; a Step queued behind the off, of the old epoch, never posts.
    const { p, wire, from, release } = await heldOff(context);
    p.debug.active.value = true;
    await until(() => p.view()?.step === "offered", "Step offered again", "host");
    p.debug.steps.value!.step();
    p.player.prepare(p.preparation);
    release();
    await until(() => p.player.activation.value === "start", "the new preparation's Start", "host");
    await quiet();
    assert.deepEqual(
      deciding(wire, from),
      ["off"],
      "no Run, setting or Step of the old epoch after it",
    );
    await p.player.activate();
    assert.equal(startArm(wire, from), null, "the new Start is unarmed");
    await until(() => p.player.session.value?.state.status === "waiting", "its Start runs", "host");
    assert.equal(stop(p), null);
  },
  "New preparation × T": newPreparationOver(heldObservation, { goesOn: true }),
  "New preparation × W": newPreparationOver(heldEdit, { off: true, goesOn: true }),
  "New preparation × F": newPreparationOver(heldForm),
  "New preparation × P": newPreparationOver(heldPreparation),
  "New preparation × A": newPreparationOver((context) => heldStart(context, true)),
  "New preparation × U": newPreparationOver((context) => heldStart(context, false)),
  "New preparation × C": async (context) => {
    const surface = browser(context);
    await newPreparationOver(() => heldContinue(context, surface), { ownsBrowser: false })(context);
  },
  "New preparation × I": async (context) => {
    browser(context);
    const { p, wire, from, release, importing } = await heldImport(context);
    p.player.prepare(p.preparation);
    release();
    await importing.catch(() => {});
    await until(() => p.player.activation.value === "start", "the new preparation's Start", "host");
    await quiet();
    assert.equal(
      p.player.activation.value,
      "start",
      "the commit's reply offers no Continue over it",
    );
    assert.equal(p.player.session.value, null);
    assert.deepEqual(deciding(wire, from), ["transferCommit"]);
  },
  "New preparation × H": async (context) => {
    browser(context);
    const { p, wire, from, release } = await heldHalt(context);
    const shown = p.player.session.value;
    p.player.prepare(p.preparation);
    release();
    await until(() => p.player.activation.value === "start", "the new preparation's Start", "host");
    assert.equal(p.player.session.value?.lineage ?? shown?.lineage, shown?.lineage);
    await p.player.activate();
    await until(() => says(p.player).length === 2, "its own Start runs", "host");
    assert.deepEqual(deciding(wire, from), ["halt", "start"]);
  },

  // A Playroom error (H, Fh, Ph, Ah, Ch, Ih): the session it names is halted out of band; nothing after shows.
  "Halt × S": async (context) => {
    browser(context);
    const { p, wire, from, release } = await heldStep(context);
    const shown = p.player.session.value!;
    const halting = wire.hold("halt");
    p.player.reportHostError(new Error("The Playroom failed."));
    const acknowledge = await halting;
    assert.equal(p.view(), null);
    release();
    await until(
      () => p.bridge.latest(shown)?.facts.steps?.stop?.line === 2,
      "the Step's reply in the bridge",
      "host",
    );
    assert.equal(p.player.session.value, shown, "a reply during the halt shows nothing");
    assert.equal(p.view(), null);
    acknowledge();
    await until(() => p.player.hostError.value !== null, "the error stop", "host");
    assert.equal(p.view(), null);
    assert.deepEqual(deciding(wire, from), ["debugStep", "halt"]);
  },
  "Halt × R": haltOver(heldRun, ["debugRun", "halt"]),
  "Halt × M": haltOver(heldOff, ["off", "halt"]),
  "Halt × T": haltOver(heldObservation, ["halt"]),
  "Halt × W": haltOver(heldEdit, ["halt"]),
  "Halt × F": async (context) => {
    browser(context);
    const { p, wire, release } = await heldForm(context);
    p.player.reportHostError(new Error("The Playroom failed."));
    release();
    await until(() => p.player.hostError.value !== null, "the error stop", "host");
    await quiet();
    assert.deepEqual(deciding(wire), [], "a form alone has no session to halt");
    assert.equal(p.view(), null);
  },
  "Halt × P": async (context) => {
    const surface = browser(context);
    const repositories = stores();
    await keptAtStop(context, repositories, surface);
    const wire = replies();
    const p = await open(context, repositories, FORMS.debug, true, FORMS.release, { wire });
    const { from, release } = await held(p, wire, "restoreKept", () => p.prepare());
    p.player.reportHostError(new Error("The Playroom failed."));
    release();
    await quiet();
    assert.deepEqual(deciding(wire, from), [], "no session to halt");
    assert.notEqual(p.player.hostError.value, null, "the error stays shown");
    assert.equal(p.player.session.value, null, "the Continue stays dormant");
    // With a live owner beside the preparation, that owner is halted.
    const live = replies();
    const { repositories: gated, hold } = gatedStores();
    const q = await stopped(context, live, FORMS, gated);
    const from2 = live.posts.length;
    const holding = hold();
    void q.prepare();
    const releaseRead = await holding;
    q.player.reportHostError(new Error("The Playroom failed."));
    releaseRead();
    await until(() => deciding(live, from2).includes("halt"), "the live owner halted", "host");
  },
  "Halt × A": haltBeginning(true),
  "Halt × U": haltBeginning(false),
  "Halt × C": async (context) => {
    const surface = browser(context);
    const { p, wire, from, release } = await heldContinue(context, surface);
    p.player.reportHostError(new Error("The Playroom failed."));
    await until(
      () => deciding(wire, from).includes("halt"),
      "the continuing target halted at once",
      "host",
    );
    release();
    await until(() => p.player.hostError.value !== null, "the error stop", "host");
    await quiet();
    assert.equal(p.view(), null);
    assert.deepEqual(deciding(wire, from), ["continue", "halt"]);
  },
  "Halt × I": async (context) => {
    browser(context);
    const { p, wire, from, release, importing } = await heldImport(context);
    p.player.reportHostError(new Error("The Playroom failed."));
    release();
    await importing.catch(() => {});
    await quiet();
    assert.equal(p.player.session.value, null, "the import is no live activation");
    assert.deepEqual(deciding(wire, from), ["transferCommit"]);
  },
  "Halt × H": async (context) => {
    browser(context);
    const { p, wire, from, release } = await heldHalt(context);
    const transcript = says(p.player);
    p.player.reportHostError(new Error("The Playroom failed again."));
    await quiet();
    assert.deepEqual(deciding(wire, from), ["halt", "halt"], "the second error's own halt");
    release();
    await until(() => p.player.hostError.value !== null, "the error stop", "host");
    await quiet();
    assert.deepEqual(says(p.player), transcript, "the stopped transcript stays");
    assert.equal(p.view(), null);
    assert.deepEqual(deciding(wire, from), ["halt", "halt"]);
  },

  // Connection lost (L): the owner and its pending settings retire; a run with its own save restarts by itself, else the
  // last state stays, with the recovery offer.
  "Loss × S": restartOver(heldStep),
  "Loss × R": restartOver(heldRun),
  "Loss × M": restartOver(heldOff),
  "Loss × T": restartOver(heldObservation),
  "Loss × W": restartOver(heldEdit),
  "Loss × F": lossOver(heldForm),
  "Loss × P": lossOver(heldPreparation),
  "Loss × A": lossOver((context) => heldStart(context, true)),
  "Loss × U": lossOver((context) => heldStart(context, false)),
  "Loss × C": async (context) => {
    const surface = browser(context);
    await lossOver(() => heldContinue(context, surface), false)(context);
  },
  "Loss × I": async (context) => {
    browser(context);
    const repositories = stores();
    const { p, wire, from, release, importing } = await heldImport(context, repositories);
    const before = await keptState(repositories);
    const failed = assert.rejects(importing, { name: "StorageTransferError" });
    p.lose();
    await until(() => p.player.stopped.value, "the connection lost", "host");
    release();
    await failed;
    assert.equal(p.player.session.value, null);
    assert.deepEqual(deciding(wire, from), ["transferCommit"]);
    assert.deepEqual(await keptState(repositories), before, "the script's data stays as it was");
  },
  "Loss × H": restartOver(heldHalt, true),

  // Debug room reload (Rl): through its composable action, it retires at the session's end and starts fresh,
  // unarmed; the held reply installs nothing.
  "Reload × S": reloadOver(heldStep),
  "Reload × R": reloadOver(heldRun),
  "Reload × M": reloadOver(heldOff),
  "Reload × T": reloadOver(heldObservation),
  "Reload × W": reloadOver(heldEdit),
  "Reload × F": reloadOver(heldForm, { publishes: false }),
  "Reload × P": reloadOver(heldPreparation, { publishes: false }),
  "Reload × A": reloadOver((context) => heldStart(context, true)),
  "Reload × U": reloadOver((context) => heldStart(context, false)),
  "Reload × C": async (context) => {
    const surface = browser(context);
    await reloadOver(() => heldContinue(context, surface), { ownsBrowser: false })(context);
  },
  "Reload × I": async (context) => {
    browser(context);
    const { p, wire, from, release, importing } = await heldImport(context);
    await p.player.rooms.reloadDebug();
    assert.equal(
      p.player.rooms.current.value,
      "normal",
      "the normal room's import offers no reload",
    );
    release();
    await importing;
    assert.equal(p.player.activation.value, "continue");
    assert.deepEqual(deciding(wire, from), ["transferCommit"]);
  },
  "Reload × H": reloadOver(heldHalt),
};

type Fixture = (context: TestContext) => Promise<Held>;
const SHOWN: Readonly<Record<"S" | "R" | "M" | "T" | "W", Fixture>> = {
  S: heldStep,
  R: heldRun,
  M: heldOff,
  T: heldObservation,
  W: heldEdit,
};

/** v: a page that shows a session offers no Start or Continue while its held reply is pending. */
function nothingWhileShown(column: keyof typeof SHOWN) {
  return async (context: TestContext) => {
    browser(context);
    const { p, release } = await SHOWN[column](context);
    assert.equal(p.player.activation.value, null, "no Start or Continue while a session shows");
    release();
    await quiet();
    assert.equal(p.player.activation.value, null);
  };
}
/** b: a Start or Continue clicked and not shown offers no Start, Continue, Step or Run until it shows. */
function nothingWhileBeginning(column: "A" | "U" | "C") {
  return async (context: TestContext) => {
    const surface = browser(context);
    const { p, release } =
      column === "C"
        ? await heldContinue(context, surface)
        : await heldStart(context, column === "A");
    assert.equal(p.player.session.value, null);
    assert.equal(p.player.activation.value, null, "no second Start or Continue");
    assert.equal(p.view(), null, "no Step or Run before the session shows");
    release();
    await until(() => p.player.session.value !== null, "the session shows", "host");
  };
}
/** i: an import committing excludes Start, Continue, Step and Run (another import: Import × I). */
async function nothingWhileImporting(context: TestContext) {
  browser(context);
  const { p, release, importing } = await heldImport(context);
  assert.equal(p.player.activation.value, null);
  assert.equal(p.view(), null);
  release();
  await importing;
}
/** h: a session the Playroom stopped offers no Step, Run or reactivation. */
async function nothingWhileHalting(context: TestContext) {
  browser(context);
  const { p, release } = await heldHalt(context);
  assert.equal(p.view(), null);
  assert.equal(p.player.activation.value, null);
  release();
  await until(() => p.player.hostError.value !== null, "the error stop", "host");
  assert.equal(p.view(), null);
}

/**
 * N over `fixture`'s held reply; with `off`, Debug turned off behind it first, which the new epoch retires. With
 * `goesOn`, the reply applies to the session still shown, which goes on until the new Start (#4325).
 */
function newPreparationOver(
  fixture: Fixture,
  { ownsBrowser = true, off = false, goesOn = false } = {},
) {
  return async (context: TestContext) => {
    if (ownsBrowser) browser(context);
    const { p, wire, from, release } = await fixture(context);
    if (off) p.debug.active.value = false;
    const lineage = p.player.session.value?.lineage ?? null;
    p.player.prepare(p.preparation);
    const before = deciding(wire, from);
    const shown = p.player.session.value;
    release();
    await until(() => p.player.activation.value === "start", "the new preparation's Start", "host");
    await quiet();
    if (!goesOn) assert.equal(p.player.session.value, shown, "the late reply takes over nothing");
    assert.deepEqual(deciding(wire, from), before, "nothing more for the old lineage");
    assert.equal(p.player.activation.value, "start", "only the new preparation's offer");
    if (p.player.session.value !== null) assert.equal(p.player.session.value.lineage, lineage);
    await p.player.activate();
    assert.equal(startArm(wire, from), null, "unarmed");
    await until(() => p.player.session.value?.state.status === "waiting", "its Start runs", "host");
    assert.equal(stop(p), null);
  };
}
/** H over `fixture`'s held reply: the halt passes it; what shows stays. */
function haltOver(fixture: Fixture, expected: readonly string[]) {
  return async (context: TestContext) => {
    browser(context);
    const { p, wire, from, release } = await fixture(context);
    const halting = wire.hold("halt");
    p.player.reportHostError(new Error("The Playroom failed."));
    const acknowledge = await halting;
    const shown = p.player.session.value;
    release();
    await quiet();
    assert.equal(p.player.session.value, shown, "a reply during the halt shows nothing");
    acknowledge();
    await until(() => p.player.hostError.value !== null, "the error stop", "host");
    await quiet();
    assert.equal(p.view(), null);
    assert.deepEqual(deciding(wire, from), expected);
  };
}
/** Ah: a Start not shown yet is halted once its session is named, and never shows. */
function haltBeginning(armed: boolean) {
  return async (context: TestContext) => {
    browser(context);
    const { p, wire, from, release } = await heldStart(context, armed);
    p.debug.active.value = false;
    p.player.reportHostError(new Error("The Playroom failed."));
    release();
    await until(() => deciding(wire, from).includes("halt"), "the named Start halted", "host");
    await until(() => p.player.hostError.value !== null, "the error stop", "host");
    await quiet();
    assert.deepEqual(deciding(wire, from), ["start", "halt"], "its pending setting never runs");
    assert.equal(p.view(), null);
  };
}
/** L over `fixture`'s held reply: the loss retires it; a recovering click starts anew with the current setting. */
function lossOver(fixture: Fixture, ownsBrowser = true) {
  return async (context: TestContext) => {
    if (ownsBrowser) browser(context);
    const { p, wire, from, release } = await fixture(context);
    const lineage = p.player.session.value?.lineage ?? null;
    p.lose();
    await until(() => p.player.stopped.value, "the connection lost", "host");
    const lost = deciding(wire, from);
    release();
    await quiet();
    assert.deepEqual(deciding(wire, from), lost, "nothing more on the lost connection");
    assert.equal(p.view(), null, "no Step or Run on the lost page");
    // Changed after the loss: the recovery takes it as it is at the click.
    p.debug.active.value = !p.debug.active.value;
    const setting = p.debug.active.value;
    void p.player.activate();
    await until(
      () => p.player.session.value !== null && p.player.session.value.lineage !== lineage,
      "the recovery's own session",
      "host",
    );
    assert.equal(mode(p), setting, "the recovery reads the current setting");
  };
}
/**
 * L over `fixture`'s held reply, where the run kept its own save: the loss retires the reply, and the Playroom restarts
 * the session by itself, without a dialog (docs/ui/playroom-ui/START-RESUME-AND-END-A-SESSION.md, "Session end and
 * failure"); the restored session reads the Debug setting as it stands when it begins. Behind the dialog of an error of
 * the Playroom itself (`errorDialog`), the loss takes its turn once that closes.
 */
function restartOver(
  fixture: (context: TestContext, options: PageOptions) => Promise<Held>,
  errorDialog = false,
) {
  return async (context: TestContext) => {
    browser(context);
    const fresh = replies();
    let restored: (() => void) | null = null;
    void fresh.hold("restoreKept").then((release) => (restored = release));
    const { p, wire, from, release } = await fixture(context, { next: [{ wire: fresh }] });
    const lost = deciding(wire, from);
    const before = p.debug.active.value;
    p.lose();
    if (errorDialog) {
      await until(() => p.player.hostError.value !== null, "the error's dialog", "host");
      p.player.stopDialogOpened(true);
      await quiet();
      p.player.stopDialogOpened(false);
    }
    await until(() => restored !== null, "the restart's restore", "host");
    release();
    await quiet();
    assert.equal(p.player.stopped.value, true, "the stopped session shows while it restarts");
    assert.equal(p.player.recovery.value, null, "no dialog");
    assert.equal(p.view(), null, "no Step or Run on the stopped session");
    assert.equal(p.debug.active.value, before, "the loss leaves the switch as the player left it");
    // Changed while it restarts: the restored session takes it as it is when it begins.
    const setting = !before;
    p.debug.active.value = setting;
    await quiet();
    assert.equal(p.view(), null, "no Step or Run after the switch while it restarts");
    restored!();
    await until(
      () => p.player.notices.value.some((notice) => notice.key === "restarted"),
      "the restart's row",
      "host",
    );
    await quiet();
    assert.equal(p.player.recovery.value, null, "no dialog after the restart");
    assert.equal(p.player.stopped.value, false, "the restored session shows");
    assert.equal(
      p.player.session.value?.connection,
      p.replacements[0]?.bridge,
      "the fresh host's session",
    );
    assert.deepEqual(deciding(wire, from), lost, "nothing more on the lost connection");
    assert.equal(p.debug.active.value, setting, "the setting stays as the player left it");
    assert.equal(mode(p), setting, "the restored session reads the current setting");
    // With Debug on, the save's first stop offers Step and Run; with it off, no stop stays.
    if (setting)
      assert.deepEqual(
        [p.view()?.step, p.view()?.run],
        ["offered", true],
        "Step and Run at the stop",
      );
    else await until(() => stop(p) === null, "no stop with Debug off", "host");
  };
}
/**
 * Rl over `fixture`'s held reply, released once the reload has ended the session and waits for the debug room's saved
 * values: a reply that publishes (`publishes`) shows nothing there, and a form's or a preparation's offers no Step.
 */
function reloadOver(fixture: Fixture, { ownsBrowser = true, publishes = true } = {}) {
  return async (context: TestContext) => {
    if (ownsBrowser) browser(context);
    const { p, wire, from, release } = await fixture(context);
    const lineage = p.player.session.value?.lineage ?? null;
    assert.ok(p.repositories.holdLoad !== undefined, "the fixture's stores hold a load");
    const holding = p.repositories.holdLoad();
    const reloading = p.player.rooms.reloadDebug();
    const releaseLoad = await holding;
    const atCut = p.player.session.value;
    const published: unknown[] = [];
    const watching = watch(p.player.session, (next) => published.push(next), { flush: "sync" });
    release();
    await quiet();
    watching();
    if (publishes) {
      assert.deepEqual(
        published,
        [],
        "the held reply shows nothing once the reload ended the session",
      );
      assert.equal(p.player.session.value, atCut);
      assert.equal(p.player.hostError.value, null, "and commits no error");
    } else assert.equal(p.view()?.step ?? null, null, "no Step offered at the reload's cut");
    releaseLoad();
    await reloading;
    await until(
      () => p.player.session.value !== null && p.player.session.value.lineage !== lineage,
      "the fresh session",
      "host",
    );
    await quiet();
    assert.equal(stop(p), null, "fresh, unarmed");
    assert.equal(startArm(wire, from), null);
    assert.equal(
      deciding(wire, from).at(-1),
      "start",
      "nothing of the old lineage after the fresh Start",
    );
  };
}

/**
 * A normal-room page of a script with saved data whose session runs while Debug turned on copies it to the debug room:
 * the copy waits for the session's keep, whose publication is held until `room()`; meanwhile Step and Run are offered.
 */
async function copyPending(context: TestContext, surface: ReturnType<typeof browser>) {
  const transfer = await stoppedTransfer(context);
  const repositories = stores();
  let gated = false;
  let open: (() => void) | undefined;
  const publish = repositories.keptSessions.publish;
  repositories.keptSessions = {
    ...repositories.keptSessions,
    publish: async (...args: Parameters<typeof publish>) => {
      if (gated) await new Promise<void>((resolve) => (open = resolve));
      return publish(...args);
    },
  };
  const wire = replies();
  const p = await importer(context, wire, transfer, repositories);
  await p.player.activate();
  await until(
    () => p.player.session.value?.state.status === "waiting",
    "the session waits",
    "host",
  );
  gated = true;
  surface.hideAndShow();
  await until(() => open !== undefined, "the keep publishes", "host");
  p.debug.active.value = true;
  await until(() => p.view()?.step === "offered", "Step offered in the normal room", "host");
  return {
    p,
    wire,
    review: p.review,
    room: () => {
      gated = false;
      open!();
    },
  };
}
/** The import commits over a held reply: the old activation retires, its reply shows nothing, Continue is offered. */
async function importsOver(
  p: Awaited<ReturnType<typeof importer>>,
  from: number,
  release: () => void,
  wire: Gate,
  expected: readonly string[] = ["transferCommit"],
) {
  await p.player.importSession(p.review);
  assert.equal(p.player.activation.value, "continue");
  release();
  await quiet();
  assert.equal(p.player.session.value, null, "the held reply shows nothing");
  assert.equal(p.player.activation.value, "continue");
  assert.deepEqual(deciding(wire, from), expected);
}

test("the family has one case for each cell of the action table, and 42 cells admit nothing", () => {
  const cells = ROWS.flatMap((row) => COLUMNS.map((column) => `${row} × ${column}`));
  assert.deepEqual(Object.keys(CELLS).sort(), [...cells].sort());
  const nothing = ROWS.flatMap((row) => COLUMNS.filter((column) => NOTHING.has(code(row, column))));
  assert.equal(nothing.length, 42);
});

for (const row of ROWS)
  for (const column of COLUMNS)
    test(`${row} × ${column} (${code(row, column)})`, CELLS[`${row} × ${column}`]);
