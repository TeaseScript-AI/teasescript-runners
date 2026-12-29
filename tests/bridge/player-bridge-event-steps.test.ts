import assert from "node:assert/strict";
import baseTest from "node:test";

import {
  ADMITTED_FOR_GENERATED,
  type DebugFormUnavailable,
  type PackageBuild,
  playerBridgeOps,
} from "../../player/engine-bridge/player-ops.js";
import { NO_MARKS } from "../../player/debug/debug-history-marks.js";
import { MediaLoadQueue } from "../../player/media/media-device.js";
import type { MediaLoadReport } from "../../src/runtime/operations/media-reports.js";
import { sessionTransferText } from "../../player/persistence/session-transfer.js";
import type { PlayerSession } from "../../player/runtime/runtime-view.js";
import { compileProject } from "../../src/compiler.js";
import { generateJavaScript } from "../../src/compiler/javascript/generate.js";
import { createFreshGeneratedSession } from "../../src/runtime/chain/session.js";
import { serializeValidatedRuntimeJson } from "../../src/runtime/snapshot/checkpoint-json.js";
import { DEFAULT_TEMPORAL_CONTEXT } from "../../src/temporal.js";
import { inProcessBridge } from "../helpers/bridge/in-process.js";
import { admittedForGenerated } from "../helpers/player/worker-topology.js";
import {
  built,
  CASES,
  compiled,
  FRESH,
  heldAt,
  type HoldCase,
} from "../runtime/chain/event-holds.cases.js";
import { cell, NAMED } from "../runtime/chain/transfer-cleanup-holds.cases.js";
import { skipping } from "../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

/*
 * Debug's Step to event through the engine's host (#4407): `debugStepToEvent` and its continuation's batches, the
 * stop fact of a hold live, kept, restored and imported, every op at a hold against the statement stop after it, and a
 * media report a statement stop answered `executionPending` delivered again (#4396); a transfer cleanup's holds too
 * (#4476). No page offers the op yet.
 */

const CAPTURE = { capture: { wallClockMs: 0, temporalContext: DEFAULT_TEMPORAL_CONTEXT } };
const START = { seed: FRESH.seed, wallClockMs: 0 };
const UNAVAILABLE: DebugFormUnavailable = { kind: "unavailable", reason: "No debug form here." };
type Files = Readonly<Record<string, string>>;

function forms(files: Files) {
  const plan = compileProject(
    Object.entries(files).map(([path, source]) => ({ path, source })),
  ).plan!;
  const of = (debug: boolean): PackageBuild => {
    const { table, module } = generateJavaScript(plan, debug ? { form: "debug" } : {});
    return { plan: serializeValidatedRuntimeJson(plan), table: JSON.stringify(table), module };
  };
  return { plan, release: of(false), debug: of(true) };
}

/** A host of `files`' package, its plan prepared; its replies `delayMs` late. */
async function hostOf(
  files: Files,
  debug: "form" | DebugFormUnavailable = "form",
  delayMs?: number,
) {
  const built = forms(files);
  const bridge = await inProcessBridge(delayMs, async (_id, form) =>
    form !== "debug" ? built.release : debug === "form" ? built.debug : debug,
  );
  const reply = await bridge.client.request("prepare", { source: { kind: "package", id: "case" } });
  assert.ok(reply.result.kind === "prepared");
  return { bridge, token: reply.result.plan, plan: built.plan };
}
type Host = Awaited<ReturnType<typeof hostOf>>;

const latest = (at: Host, session: PlayerSession) => at.bridge.latest(session) ?? session;
const stopOf = (at: Host, session: PlayerSession) => latest(at, session).facts.steps?.stop ?? null;
const statusOf = (at: Host, session: PlayerSession) => latest(at, session).state.status;
const ended = (at: Host, session: PlayerSession) =>
  ["halted", "failed"].includes(statusOf(at, session));
/** An op's arguments, as this file gives them. */
type OpArguments = Readonly<Record<string, unknown>> | null;
/** One op of `session`, by name, as the page's bridge sends it; its reply. */
function request(
  at: Host,
  session: PlayerSession,
  op: string,
  args: OpArguments,
): Promise<object | string | null> {
  // EVIDENCE: test: each name this file sends is a session op of the host, with that op's arguments.
  const send = at.bridge.request.bind(at.bridge) as (
    session: PlayerSession,
    op: string,
    args: OpArguments,
  ) => Promise<object | string | null>;
  return send(session, op, args);
}
/** `request`'s reply as a short word (`summary`). */
const send = async (at: Host, session: PlayerSession, op: string, args: OpArguments) =>
  summary(await request(at, session, op, args));
/** A medium's load report, as the page's media device sends it; its outcome's kind. */
const report = async (at: Host, session: PlayerSession, mediaId: number, load: MediaLoadReport) =>
  (await at.bridge.request(session, "reportMediaLoad", { mediaId, report: load })).kind;
const observe = (at: Host, session: PlayerSession, atMs: number) =>
  send(at, session, "observeTime", { atMs, media: [] });
const sceneOf = (at: Host, session: PlayerSession) =>
  latest(at, session).state.currentSessionTimeMs;
const observedOf = (at: Host, session: PlayerSession) =>
  latest(at, session).state.observedSessionTimeMs;

/** An event as a test reads it: `say:<text>`, `<kind>:<code>` for a warning or a fault, else its kind. */
function detail(event: { readonly kind: string }): string {
  if (event.kind === "say" && "text" in event) return `say:${String(event.text)}`;
  return "code" in event && typeof event.code === "string"
    ? `${event.kind}:${event.code}`
    : event.kind;
}
const details = (at: Host, session: PlayerSession, from = 0) =>
  latest(at, session).events.slice(from).map(detail);
/** Where the session stands: `statement@L`, `event@L` with `!` when a block is due, or its status. */
function where(at: Host, session: PlayerSession): string {
  const stop = stopOf(at, session);
  if (stop === null) return statusOf(at, session);
  return `${stop.kind}@${stop.line}${stop.kind === "event" && stop.blockDue ? "!" : ""}`;
}

function debugStart(at: Host) {
  return at.bridge.start(at.token, START, false, undefined, undefined, { step: true });
}
/** Debug Start, then Step until the session stands at the statement stop of `line`. */
async function stopAt(at: Host, line: number): Promise<PlayerSession> {
  const session = await debugStart(at);
  for (let turn = 0; turn < 40 && where(at, session) !== `statement@${line}`; turn += 1)
    await send(at, session, "debugStep", null);
  assert.equal(where(at, session), `statement@${line}`);
  return session;
}

/** The session kept as the page keeps it while hidden: its keep and the events published through it. */
async function keepOf(at: Host, session: PlayerSession) {
  const keep = (
    await at.bridge.client.request("captureKeep", { session: session.id, plan: at.token })
  ).result;
  assert.ok(keep.kind === "captured");
  return {
    ...keep,
    planJson: keep.planJson!,
    events: latest(at, session).events.slice(0, keep.eventsThrough),
  };
}

/** `keep` continued in host `at`, as Continue continues it: restored, then `continue`. */
async function continued(
  at: Host,
  keep: {
    readonly snapshotJson: string;
    readonly planJson: string;
    readonly events: PlayerSession["events"];
  },
): Promise<PlayerSession> {
  const restored = await at.bridge.restoreKept(
    at.token,
    keep.planJson,
    keep.snapshotJson,
    keep.events,
    NO_MARKS,
  );
  assert.ok(typeof restored === "object");
  await send(at, restored, "continue", CAPTURE);
  return restored;
}

/** `session` exported as a session transfer, then imported into host `to` and continued. */
async function imported(from: Host, session: PlayerSession, to: Host): Promise<PlayerSession> {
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
  return continued(to, { snapshotJson, planJson, events: read.events });
}

/** The hold `row` reaches, as the chain's family reaches it (`heldAt`), as the Worker publishes it. */
async function expectedHold(row: HoldCase) {
  const plan = compiled(row.files);
  const view = heldAt(await built(plan), row).session.eventStop()!;
  const instruction = plan.instructions[view.instruction]!;
  return {
    fact: {
      kind: "event",
      path: view.path,
      line: view.span.sl + 1,
      column: view.span.sc + 1,
      blockDue: view.blockDue,
    },
    // Now is the held instruction's own line, whatever line the hold shows (#4499 comment 44355).
    next: {
      path: view.path,
      line: instruction.span.sl + 1,
      kind: instruction.kind === "wait" ? instruction.command : instruction.kind,
    },
  };
}

/**
 * The holds the Worker plays: each with what it does before its first command (by default an observation far past
 * every wait, as the family's prelude), between its commands, and at its hold, through the Worker's ops.
 */
interface WorkerHold {
  readonly row: string;
  /** The family's row as this hold reaches it. */
  readonly override?: (row: HoldCase) => HoldCase;
  readonly between?: (at: Host, session: PlayerSession) => Promise<void>;
  readonly atHold?: (at: Host, session: PlayerSession) => Promise<void>;
}
const PROGRESS = [{ mediaId: 1, segment: 1, progressMs: 20 }] as const;
const HOLDS: Readonly<Record<string, WorkerHold>> = {
  boundaryPlain: { row: "boundaryPlain" },
  boundaryBlockReady: { row: "boundaryBlockReady" },
  awaitPlain: { row: "awaitPlain" },
  entryPlain: { row: "entryPlain" },
  completedCallPlain: { row: "completedCallPlain" },
  // The family's `awaitBlockReady`: the medium loaded (10 ms) at its load wait and observed at 20 ms, held at the settled
  // `wait 20 ms`; there its progress past its end and its failure, which queue its `finish` block.
  awaitBlockReady: {
    row: "awaitBlockReady",
    override: ({ atHold: _, ...row }) => ({ ...row, state: "plain", blockDue: false }),
    between: async (at, session) => {
      if (statusOf(at, session) !== "waiting" || observedOf(at, session) !== 0) return;
      assert.equal(await report(at, session, 1, { kind: "loaded", durationMs: 10 }), "accepted");
      await observe(at, session, 20);
    },
    atHold: async (at, session) => {
      await send(at, session, "observeTime", { atMs: 20, media: PROGRESS });
      assert.equal(await report(at, session, 1, { kind: "failed" }), "accepted");
      await observe(at, session, 60_000);
    },
  },
};

/** A Debug Start of `hold`'s source stepped to its hold through the Worker, the hold's own inputs then given. */
async function heldThroughWorker(hold: WorkerHold) {
  const row = (hold.override ?? ((same: HoldCase) => same))(CASES[hold.row]!);
  const at = await hostOf(row.files);
  const expected = await expectedHold(row);
  const session = await debugStart(at);
  if (hold.between === undefined) await observe(at, session, 60_000);
  for (let turn = 0; turn < 40; turn += 1) {
    await hold.between?.(at, session);
    await send(at, session, "debugStepToEvent", null);
    if (JSON.stringify(stopOf(at, session)) === JSON.stringify(expected.fact)) break;
    assert.ok(!ended(at, session), `${hold.row}: no hold`);
  }
  assert.deepEqual(stopOf(at, session), expected.fact);
  assert.equal(latest(at, session).facts.steps?.stepping, true);
  await hold.atHold?.(at, session);
  return { at, session, row, expected };
}

/** A play released from a hold, played on to its end: its op, repeated while the session goes on. */
const RELEASES: Readonly<Record<string, (at: Host, session: PlayerSession) => Promise<void>>> = {
  "Step to event": (at, session) => drain(at, session, "debugStepToEvent"),
  Step: (at, session) => drain(at, session, "debugStep"),
  Run: (at, session) => drain(at, session, "debugRun"),
  "Debug off": async (at, session) => {
    await send(at, session, "setDebugMode", { on: false });
    await drain(at, session, "debugRun");
  },
};
async function drain(at: Host, session: PlayerSession, op: string) {
  for (let turn = 0; turn < 60 && !ended(at, session); turn += 1) {
    if (statusOf(at, session) === "waiting")
      await observe(at, session, observedOf(at, session) + 1_000);
    else await send(at, session, op, null);
  }
  assert.ok(ended(at, session), `${op} plays to the end`);
}

/** The reference of a hold's plays: the release form's, given the same host inputs. */
async function referenceOf(
  name: string,
  row: Pick<HoldCase, "files" | "reference">,
): Promise<string[]> {
  if (row.reference !== undefined) {
    // A host report at the hold: no Worker schedule lands it where the hold does, so the chain's own reference.
    const session = createFreshGeneratedSession(await built(compiled(row.files), false), FRESH);
    return row.reference(session).map(detail);
  }
  const at = await hostOf(row.files);
  const session = await at.bridge.start(at.token, START, false);
  await observe(at, session, 60_000);
  await drain(at, session, "debugRun");
  assert.ok(ended(at, session), name);
  return details(at, session);
}

test("debugStepToEvent is admitted for generated code; a release session's first press forks it into the debug form, and without one it is refused by name", async () => {
  assert.ok(admittedForGenerated("debugStepToEvent"));
  const files = { "main.tease": 'say "a", instant\nwait 2 s\nsay "b", instant\nexit' };
  const at = await hostOf(files);
  const release = await at.bridge.start(at.token, START, false);
  assert.equal(latest(at, release).facts.steps, null);
  assert.equal(await send(at, release, "debugStepToEvent", null), "null");
  assert.deepEqual(latest(at, release).facts.steps, { stop: null, stepping: true });
  // The command's event intent ends with it and statement Step stays armed: the observation past the wait stops at the
  // next statement.
  await observe(at, release, 2_000);
  assert.equal(where(at, release), "statement@3");
  const none = await hostOf(files, UNAVAILABLE);
  const refused = await none.bridge.start(none.token, START, false);
  await assert.rejects(send(none, refused, "debugStepToEvent", null), {
    message: UNAVAILABLE.reason,
  });
  // An ended session commits nothing.
  const ending = await stopAt(at, 1);
  await drain(at, ending, "debugRun");
  const events = details(at, ending);
  await send(at, ending, "debugStepToEvent", null);
  assert.deepEqual(details(at, ending), events);
});

/** A session held through the Worker at `hold`, checked to publish its fact and Now's next. */
async function heldWithFact(hold: WorkerHold) {
  const held = await heldThroughWorker(hold);
  const { at, session, expected } = held;
  // After the hold's own inputs, as the family's row states it.
  const fact = stopOf(at, session);
  assert.ok(fact?.kind === "event");
  assert.equal(fact.blockDue, CASES[hold.row]!.blockDue);
  const viewed = await at.bridge.viewCalls(session, true);
  assert.deepEqual(viewed?.facts.next, expected.next);
  await at.bridge.viewCalls(session, false);
  return { ...held, held: fact };
}

for (const [name, hold] of Object.entries(HOLDS))
  test(`${name}: held through the Worker with its fact and Now's next`, async () => {
    await heldWithFact(hold);
  });

type Next = Awaited<ReturnType<typeof expectedHold>>["next"];

/**
 * `session`, held in `at` with fact `held` and Now's next `next`, kept and imported, each with that fact and next; each
 * release of each copy and the live one's Step to event play as `reference`, where one is given.
 */
async function keptAndImported(
  at: Host,
  session: PlayerSession,
  files: Files,
  held: unknown,
  next: Next,
  reference: readonly string[] | null,
) {
  const keep = await keepOf(at, session);
  const copies: Record<string, () => Promise<{ at: Host; session: PlayerSession }>> = {
    kept: async () => {
      const to = await hostOf(files);
      return { at: to, session: await continued(to, keep) };
    },
    imported: async () => {
      const to = await hostOf(files);
      return { at: to, session: await imported(at, session, to) };
    },
  };
  for (const [copy, make] of Object.entries(copies)) {
    const first = await make();
    assert.deepEqual(stopOf(first.at, first.session), held, copy);
    const viewed = await first.at.bridge.viewCalls(first.session, true);
    assert.deepEqual(viewed?.facts.next, next, copy);
    await first.at.bridge.viewCalls(first.session, false);
    assert.equal(latest(first.at, first.session).facts.steps?.stepping, false, copy);
    if (reference === null) continue;
    for (const [release, play] of Object.entries(RELEASES)) {
      const { at: to, session: copied } = release === "Step to event" ? first : await make();
      await play(to, copied);
      assert.deepEqual(details(to, copied), reference, `${copy}, ${release}`);
    }
  }
  if (reference === null) return;
  await RELEASES["Step to event"]!(at, session);
  assert.deepEqual(details(at, session), reference, "live, Step to event");
}

// Kept and imported sessions are restored by one path (`restoreKept`) whatever the hold's role; the chain's family
// plays each role's releases.
test("awaitBlockReady: kept and imported with the same fact and Now's next; each release plays as the session that does not hold", async () => {
  const name = "awaitBlockReady";
  const { at, session, row, held, expected } = await heldWithFact(HOLDS[name]!);
  const reference = await referenceOf(name, CASES[name]!);
  await keptAndImported(at, session, row.files, held, expected.next, reference);
});

/** A transfer cleanup's hold (#4476): the chain family's source that reaches it, its stop fact and Now's next. */
interface CleanupHold {
  readonly source: string;
  readonly files: Files;
  readonly fact: NonNullable<ReturnType<typeof stopOf>>;
  readonly next: Next;
}
const CLEANUP_HOLDS: Readonly<Record<string, CleanupHold>> = {
  entry: {
    source: "functionWithPickedFile",
    files: NAMED.functionWithPickedFile!.files,
    fact: { kind: "event", path: "picked/a.tease", line: 1, column: 1, blockDue: false },
    next: { path: "picked/a.tease", line: 1, kind: "say" },
  },
  label: {
    source: "labelWithLiveButtonAndTimer",
    files: NAMED.labelWithLiveButtonAndTimer!.files,
    fact: { kind: "event", path: "main.tease", line: 6, column: 1, blockDue: false },
    next: { path: "main.tease", line: 6, kind: "say" },
  },
  // The call's line, indented in its `if` arm (#4476 comment 44200); Now is the held instruction's: the arm's scope ends
  // on the `if`'s line.
  "completedCall in an if arm": {
    source: "callEndsIfArm",
    files: NAMED.callEndsIfArm!.files,
    fact: { kind: "event", path: "main.tease", line: 2, column: 3, blockDue: false },
    next: { path: "main.tease", line: 1, kind: "leaveScope" },
  },
  // A call followed by a statement: the call's line, and Now the statement after it (#4499 comment 44355).
  "completedCall before a statement": {
    source: "end from a root, button, fourKey",
    files: cell("end", "root", "button", "fourKey").files,
    fact: { kind: "event", path: "main.tease", line: 1, column: 1, blockDue: false },
    next: { path: "main.tease", line: 2, kind: "say" },
  },
};

/** A Debug Start of `hold`'s source stepped to its hold by Step to event through the Worker; its fact and next checked. */
async function cleanupHeld(hold: CleanupHold) {
  const { files, fact } = hold;
  const at = await hostOf(files);
  const session = await debugStart(at);
  for (
    let turn = 0;
    turn < 40 && JSON.stringify(stopOf(at, session)) !== JSON.stringify(fact);
    turn += 1
  ) {
    assert.ok(!ended(at, session), `${hold.source}: no hold`);
    if (statusOf(at, session) === "waiting")
      await observe(at, session, observedOf(at, session) + 1_000);
    else await send(at, session, "debugStepToEvent", null);
  }
  assert.deepEqual(stopOf(at, session), fact, hold.source);
  assert.equal(latest(at, session).facts.steps?.stepping, true);
  const viewed = await at.bridge.viewCalls(session, true);
  assert.deepEqual(viewed?.facts.next, hold.next, hold.source);
  await at.bridge.viewCalls(session, false);
  return { at, session, files, fact };
}

// The releases through the Worker at a `completedCall` hold alone, whose line and Now's differ; the chain's family plays
// each role's.
for (const [role, hold] of Object.entries(CLEANUP_HOLDS)) {
  const releases = role === "completedCall in an if arm";
  test(`a transfer cleanup's ${role} hold: its fact and Now's next live, kept and imported${releases ? "; each release plays as the session that does not hold" : ""}`, async () => {
    const { at, session, files, fact } = await cleanupHeld(hold);
    const reference = releases ? await referenceOf(hold.source, { files }) : null;
    await keptAndImported(at, session, files, fact, hold.next, reference);
  });
}

/*
 * Every op of the Playroom at a hold, against the statement stop the session reaches from it by Step: the same reply
 * and the session where it was, except for the rows that name why: at `awaitBlockReady`'s hold before its report, where
 * a medium stands, and at a transfer cleanup's `label` hold, where none does and so no row differs.
 */
type Shown = { readonly session: PlayerSession; readonly token: string };
/** An op's reply as the table compares it: its JSON text (`undefined` for none). */
const text = (reply: Awaited<ReturnType<typeof request>> | void) =>
  JSON.stringify(reply) ?? "undefined";
interface OpRow {
  readonly args: (shown: Shown) => OpArguments;
  /** An op of no session, sent by the client, that names its session in its arguments: its reply's `text`. */
  readonly direct?: (at: Host, shown: Shown) => Promise<string>;
  /** The reply without the parts that name the place itself, which differ between the hold and the stop. */
  readonly project?: (reply: string) => string;
  /** It leaves the hold and the stop, each to where the session goes on. */
  readonly moves?: true;
  /** Why its reply at the hold differs from its reply at the stop, with both. */
  readonly differs?: { readonly why: string; readonly hold: string; readonly stop: string };
  /** Its reply at both, where a stop and a hold both hold time: a shared wrong reply would pass as equal. */
  readonly both?: string;
}
const actionOf = ({ session }: Shown) =>
  session.state.foregroundAction?.actionId ??
  session.state.interruptions[0]?.suspendedAction?.actionId ??
  1;
const interaction =
  (fields: Record<string, unknown> = {}, input = true) =>
  (shown: Shown) => ({ actionId: actionOf(shown), ...fields, ...(input ? { input: null } : {}) });
const answer = (payload: unknown) => (shown: Shown) => ({
  actionId: actionOf(shown),
  answer: payload,
  held: null,
});
const ahead = ({ session }: Shown) => ({
  atMs: session.state.observedSessionTimeMs + 120_000,
  media: [],
});
const VIEW = { messages: null, selected: null, variables: null, image: false, trees: {} };
/** A reply's text without its fields named `keys`, at any depth: what names the place, or a save of it. */
const omit =
  (...keys: readonly string[]) =>
  (reply: string): string =>
    JSON.stringify(
      JSON.parse(reply, (key, value: unknown) => (keys.includes(key) ? undefined : value)),
    );
const OPS: Readonly<Record<string, OpRow>> = {
  continue: { args: () => CAPTURE },
  viewCalls: { args: () => ({ on: true }), project: omit("next", "steps") },
  beginRecording: { args: () => null },
  observeTime: { args: ahead },
  observeInput: { args: ahead },
  stepTime: {
    args: ({ session }) => ({ targetMs: session.state.observedSessionTimeMs + 120_000 }),
    both: '{"moved":false}',
  },
  skipPacing: { args: (shown) => ({ actionId: actionOf(shown) }) },
  beginCatchUp: { args: ({ session }) => ({ targetMs: session.state.observedSessionTimeMs + 1 }) },
  stepCatchUp: { args: () => ({ budgetMs: 50 }) },
  // No catch-up copy was begun.
  adoptCatchUp: { args: () => null, both: '{"adopted":false}' },
  dropCatchUp: { args: () => null },
  submitComposer: { args: interaction({ text: "x" }) },
  selectChoice: { args: interaction({ optionId: "o1" }) },
  activateButton: { args: interaction() },
  stepFormField: { args: interaction({ fieldId: "f", draft: null }, false) },
  dismissFormField: { args: interaction({}, false) },
  clearFormField: { args: interaction({}, false) },
  draftForm: { args: interaction({ fieldId: "f", text: "x" }, false) },
  submitForm: { args: interaction({ draft: null }) },
  cancelForm: { args: interaction() },
  skipImage: { args: interaction() },
  answerImage: { args: interaction({ reference: "r", held: [] }) },
  closePopup: { args: interaction() },
  closeExport: { args: interaction() },
  importText: { args: interaction({ text: "notes" }) },
  cancelImport: { args: interaction() },
  draftImport: { args: interaction({ text: "x" }, false) },
  pressPermanentButton: { args: () => ({ buttonId: 1 }) },
  completeStorageWrite: { args: (shown) => ({ actionId: actionOf(shown), stored: true }) },
  applyStorageEdit: { args: () => ({ key: "k", value: 1 }) },
  reportMediaLoad: {
    args: () => ({ mediaId: 1, report: { kind: "failed" } }),
    differs: {
      why: "a hold of any role applies the report (#3027's reader-roles Q5); at a statement stop one whose block would start waits (#4396)",
      hold: '{"kind":"accepted"}',
      stop: '{"kind":"executionPending","mediaId":1}',
    },
  },
  answerCapture: { args: answer({ kind: "unavailable", reason: "x" }) },
  answerFileStore: { args: answer({}) },
  answerLock: { args: answer({}) },
  setDebugMode: { args: () => ({ on: false }) },
  debugStep: { args: () => null, moves: true },
  debugStepToEvent: { args: () => null, moves: true },
  debugRun: { args: () => null, moves: true },
  resolveDraw: { args: () => ({ drawId: 1, outcome: "natural", record: null }) },
  adoptRandom: {
    args: () => null,
    direct: async (at, { session }) =>
      text(
        (
          await at.bridge.client.request("adoptRandom", {
            session: session.id,
            intent: { owner: 1, control: null, resetAt: 0, intent: at.bridge.nextRandomIntent() },
          })
        ).result,
      ),
  },
  releaseRandom: {
    args: () => null,
    direct: async (at, { session }) =>
      text((await at.bridge.client.request("releaseRandom", { session: session.id })).result),
  },
  randomTried: {
    args: () => null,
    direct: async (at, { session }) =>
      text(
        (
          await at.bridge.client.request("randomTried", {
            session: session.id,
            site: "main.tease:1:1",
          })
        ).result,
      ),
  },
  captureKeep: {
    args: () => null,
    direct: async (at, { session, token }) =>
      text(
        (await at.bridge.client.request("captureKeep", { session: session.id, plan: token }))
          .result,
      ),
    project: omit("snapshotJson"),
  },
  captureCheckpoint: {
    args: () => null,
    direct: async (at, { session }) =>
      text((await at.bridge.client.request("captureCheckpoint", { session: session.id })).result),
    project: omit("checkpointJson"),
  },
  debugView: {
    args: () => null,
    direct: async (at, { session }) => text(await at.bridge.debugView(session, VIEW, null)),
  },
  halt: { args: () => null },
};
/** The ops no row plays, each with why: what a hold changes nothing of. */
const NO_STATE: ReadonlySet<string> = new Set([
  "prepare",
  "planMetadata",
  "teardown",
  "start",
  // The connection's random intent, which names no session.
  "randomControl",
  "drawCode",
  "codeLines",
  "sourceLine",
  "planText",
  "restoreKept",
  "readTransfer",
  "reviewTransfer",
  "transferCommit",
  "releaseTransfer",
  "retireRun",
  "commitIncident",
  // The connection's recording, read or captured under a ticket without running its session, and a ticket released.
  "readRecording",
  "captureRecording",
  "releaseRecording",
  "loadDebugForm",
  // Debug's tracing intent, which names no session, and Continue's restart of the trace, which arms its restore and
  // reads nothing of the session's state.
  "debugTracing",
  "restartTrace",
]);
const REASONS: Readonly<Record<string, string>> = {
  ...Object.fromEntries(
    Object.keys(playerBridgeOps())
      .filter((op) => !ADMITTED_FOR_GENERATED.has(op))
      .map((op) => [op, "refused by name for every session of generated code (`refusedOp`)"]),
  ),
  ...Object.fromEntries([...NO_STATE].map((op) => [op, "reads no session's state"])),
  release: "lets the session go (the host's op)",
};

test("every op of the Playroom's host has a row at a hold or a named reason", () => {
  const ops = [...Object.keys(playerBridgeOps()), "halt", "release"];
  for (const op of ops)
    assert.ok(op in OPS !== op in REASONS, `${op}: a row or a reason, not both`);
  assert.deepEqual(
    [...Object.keys(OPS), ...Object.keys(REASONS)].filter((op) => !ops.includes(op)),
    [],
  );
});

/** A reply as a short word for `send`'s callers and labels: the result's kind, or its keys (the op table uses `text`). */
function summary(reply: unknown): string {
  if (reply === null || reply === undefined) return String(reply);
  if (typeof reply !== "object") return typeof reply;
  if ("kind" in reply && typeof reply.kind === "string") return reply.kind;
  return Object.keys(reply).sort().join(",");
}

/** Each op whose replies at `session`'s hold and at the statement stop Step reaches from it are not as its row says. */
async function opsApart(at: Host, session: PlayerSession, medium: boolean): Promise<string[]> {
  const atHold = await keepOf(at, session);
  const stopped = await continued(at, atHold);
  await send(at, stopped, "debugStep", null);
  assert.equal(stopOf(at, stopped)?.kind, "statement");
  const atStop = await keepOf(at, stopped);
  const apart: string[] = [];
  for (const [op, row] of Object.entries(OPS)) {
    const answers: string[] = [];
    for (const keep of [atHold, atStop]) {
      const copy = await continued(at, keep);
      const before = { stop: stopOf(at, copy) };
      const shown = { session: latest(at, copy), token: at.token };
      let reply: string;
      try {
        const replied =
          op === "halt"
            ? text(await at.bridge.halt(copy))
            : row.direct !== undefined
              ? await row.direct(at, shown)
              : text(await request(at, copy, op, row.args(shown)));
        reply = row.project === undefined ? replied : row.project(replied);
      } catch (error) {
        reply = `throws ${error instanceof Error ? `${error.name}: ${error.message}` : String(error)}`;
      }
      // Where it stands; a report at a hold may make a block due there (`blockDue`), which is no move.
      const place = (stop: ReturnType<typeof stopOf>) =>
        stop === null
          ? null
          : { kind: stop.kind, path: stop.path, line: stop.line, column: stop.column };
      const after = place(stopOf(at, copy));
      if (row.moves) assert.notDeepEqual(after, place(before.stop), `${op} moves`);
      else assert.deepEqual(after, place(before.stop), `${op} leaves it where it was`);
      answers.push(reply);
    }
    const [hold, stop] =
      medium && row.differs !== undefined
        ? [row.differs.hold, row.differs.stop]
        : [row.both ?? answers[1], row.both ?? answers[1]];
    if (answers[0] !== hold || answers[1] !== stop)
      apart.push(`${op}: ${answers.map((each) => each.slice(0, 400)).join(" | ")}`);
  }
  return apart;
}

test("at a hold every op answers as at the statement stop after it, and leaves the session where it was, but for the rows that say why", async () => {
  const { atHold: _, ...beforeReport } = HOLDS.awaitBlockReady!;
  const { at, session } = await heldThroughWorker(beforeReport);
  await send(at, session, "observeTime", { atMs: 20, media: PROGRESS });
  assert.deepEqual(await opsApart(at, session, true), []);
});

test("at a transfer cleanup's label hold every op answers as at the statement stop after it, and leaves the session where it was", async () => {
  const { at, session } = await cleanupHeld(CLEANUP_HOLDS.label!);
  assert.deepEqual(await opsApart(at, session, false), []);
});

/*
 * What the continuation brings after the chain's command ended at an await its last settlement settled (R3c) or
 * waiting with a block queued (R3b): from the statement stop `from`, observed ahead, one press of Step to event; its
 * events and where it ends, which keeps, and whose copy plays on. `F` is a form that only its time limit settles.
 */
const F = (field: string, limit = "amount") =>
  `askForm "Q", fields: { ${field} }, timeout: ${limit}, onTimeout: "submit"`;
interface Batch {
  readonly files: Files;
  readonly from: number;
  /** Before the stop is reached, for a stop a block's start reaches; else Debug Start and Steps. */
  readonly reach?: (at: Host) => Promise<PlayerSession>;
  readonly events: readonly string[];
  readonly ends: string;
}
const main = (...lines: readonly string[]) => ({ "main.tease": lines.join("\n") });
const BATCHES: Readonly<Record<string, Batch>> = {
  "E1, the rest of the statement, nothing after it": {
    files: main("let amount = 4 ms", `let a = ${F("rope: false")}`, 'say "next", instant', "exit"),
    from: 1,
    events: ["say:Q", "actionRequested", "actionCompleted"],
    ends: "statement@3",
  },
  "E1a, the rest opens a further await": {
    files: main(
      "function g(a, b) {",
      '  say "g", instant',
      "}",
      "let amount = 4 ms",
      `g(${F("rope: false")}, ${F("gag: false", "9 ms")})`,
      'say "next", instant',
      "exit",
    ),
    from: 4,
    events: ["say:Q", "actionRequested", "actionCompleted", "say:Q", "actionRequested"],
    ends: "waiting",
  },
  "E1b, the caller's rest faults after a return": {
    files: main(
      "function f(t) {",
      `  return ${F("n: 5", "t")}`,
      "}",
      "let amount = 4 ms",
      "let xs = [1]",
      'say "x ${xs[f(amount).n]}", instant',
      'say "next", instant',
      "exit",
    ),
    from: 4,
    events: ["say:Q", "actionRequested", "actionCompleted", "runtimeFailure:TSR025"],
    ends: "failed",
  },
  "E2, a boundary with a block due": {
    files: main(
      "function g(v, n) {",
      '  say "g", instant',
      "}",
      "let amount = 4 ms",
      `g(${F("rope: false")}, [timer async 0 ms {`,
      '  say "z", instant',
      "}].length)",
      'say "next", instant',
      "exit",
    ),
    from: 4,
    events: ["say:Q", "actionRequested", "actionCompleted", "actionRequested", "actionCompleted"],
    ends: "statement@6",
  },
  "E3, a call": {
    files: main(
      "function g(v) {",
      '  say "g ${v.rope}", instant',
      "}",
      "let amount = 4 ms",
      `g(${F("rope: false")})`,
      'say "next", instant',
      "exit",
    ),
    from: 4,
    events: ["say:Q", "actionRequested", "actionCompleted"],
    ends: "statement@2",
  },
  "E4, a transfer's cleanup": {
    files: {
      "main.tease": [
        "let amount = 4 ms",
        "let b = timer async 1 s {",
        '  say "b fired", instant',
        "}",
        `goto script("\${(${F('name: "b"')}).name}.tease")`,
        "exit",
      ].join("\n"),
      "b.tease": 'say "in b", instant\nexit',
    },
    from: 5,
    events: ["say:Q", "actionRequested", "actionCompleted", "actionCompleted"],
    ends: "statement@1",
  },
  "E5, the caller's rest after a return": {
    files: main(
      "function f(t) {",
      `  return ${F("rope: false", "t")}`,
      "}",
      "let amount = 4 ms",
      'say "rope ${f(amount).rope}", instant',
      'say "next", instant',
      "exit",
    ),
    from: 4,
    events: ["say:Q", "actionRequested", "actionCompleted", "say:rope false"],
    ends: "statement@6",
  },
  "E6, a block's return": {
    files: main(
      "let amount = 4 ms",
      "let z = timer(duration: 2 ms, async: true, repeat: true) {",
      '  say "A", instant',
      "  wait amount",
      "}",
      "wait 10 ms",
      'say "after", instant',
      "exit",
    ),
    from: 4,
    // Run to the root wait, Step armed there, the block started by an observation, and Step to its wait.
    reach: async (at) => {
      const session = await debugStart(at);
      await send(at, session, "debugRun", null);
      await send(at, session, "debugStep", null);
      await observe(at, session, 9);
      assert.equal(where(at, session), "statement@3");
      await send(at, session, "debugStep", null);
      return session;
    },
    events: ["actionRequested", "actionCompleted", "developerWarning:TSW018"],
    ends: "statement@3",
  },
  "R3b, a wait with a block queued": {
    files: main(
      "timer async 1 ms {",
      '  say "A", instant',
      "}",
      "timer async 2 ms {",
      '  say "B", instant',
      "}",
      "wait 10 ms",
      'say "after", instant',
      "exit",
    ),
    from: 2,
    reach: async (at) => {
      const session = await debugStart(at);
      await send(at, session, "debugRun", null);
      await send(at, session, "debugStep", null);
      await observe(at, session, 9);
      return session;
    },
    events: ["say:A", "actionCompleted"],
    ends: "statement@5",
  },
  // The question a lock's default asks has the block the lock held back due over it: the page offers no question the
  // engine would refuse an answer to, but the block's own stop first (#8580).
  "R3c, a question with a held-back block queued": {
    files: main(
      "timer async 1 ms {",
      '  say "A", instant',
      "}",
      'let text = decryptText("bG9jaw==", password: "p", default: askText("Which?"))',
      "say text, instant",
      "exit",
    ),
    from: 2,
    reach: async (at) => {
      const session = await debugStart(at);
      await send(at, session, "debugRun", null);
      await send(at, session, "debugStep", null);
      await observe(at, session, 9);
      const { actionId } = latest(at, session).state.foregroundAction!;
      await send(at, session, "answerLock", {
        actionId,
        answer: { kind: "notOpened" },
        held: null,
      });
      return session;
    },
    events: ["say:A"],
    ends: "waiting",
  },
};

for (const [name, batch] of Object.entries(BATCHES))
  test(`${name}: one press brings the command's events and its continuation's, and ends where it keeps and plays on`, async () => {
    const at = await hostOf(batch.files);
    const session =
      batch.reach === undefined ? await stopAt(at, batch.from) : await batch.reach(at);
    assert.equal(where(at, session), `statement@${batch.from}`);
    if (batch.reach === undefined) await observe(at, session, sceneOf(at, session) + 9);
    const from = latest(at, session).events.length;
    await send(at, session, "debugStepToEvent", null);
    assert.deepEqual(details(at, session, from), batch.events);
    assert.equal(where(at, session), batch.ends);
    const keep = await keepOf(at, session);
    const to = await hostOf(batch.files);
    if (batch.ends === "failed") {
      const restored = await to.bridge.restoreKept(
        to.token,
        keep.planJson,
        keep.snapshotJson,
        keep.events,
        NO_MARKS,
      );
      assert.equal(restored, "ended");
      return;
    }
    // The copy stands where the session stands, and its next press brings what the session's does.
    const copy = await continued(to, keep);
    assert.deepEqual(stopOf(to, copy), stopOf(at, session));
    const [mine, its] = [latest(at, session).events.length, latest(to, copy).events.length];
    await send(at, session, "debugStepToEvent", null);
    await send(to, copy, "debugStepToEvent", null);
    assert.deepEqual(details(to, copy, its), details(at, session, mine));
    assert.deepEqual(stopOf(to, copy), stopOf(at, session));
  });

test("a media failure at a statement stop waits; the media device's queue offers it again once the session changed, and the play is the release form's", async () => {
  const files = main(
    'let m = playAudio async "m.mp3" {',
    "  finish {",
    '    say "finish", instant',
    "    wait 2 ms",
    '    say "done", instant',
    "  }",
    "}",
    "wait 20 ms",
    'say "next", instant',
    "exit",
  );
  const at = await hostOf(files);
  const session = await debugStart(at);
  await send(at, session, "debugRun", null);
  assert.equal(await report(at, session, 1, { kind: "loaded", durationMs: 10 }), "accepted");
  await send(at, session, "debugStep", null);
  await observe(at, session, 20);
  assert.equal(where(at, session), "statement@9");
  await send(at, session, "observeTime", { atMs: 20, media: PROGRESS });
  // The queue's delivery sends each report as it is offered. The page's own (`useSessionMedia`) also skips a session
  // shown at a statement stop, so the page sends none there; another order of work can, and then the queue keeps it.
  const outcomes: string[] = [];
  let delivered = Promise.resolve();
  const queue = new MediaLoadQueue((reports, _observe, acknowledge) => {
    delivered = (async () => {
      for (const [mediaId, load] of reports) {
        const outcome = await report(at, session, mediaId, load);
        outcomes.push(outcome);
        if (outcome !== "executionPending") acknowledge(mediaId);
      }
    })();
    return delivered;
  });
  queue.add(1, { kind: "failed" });
  await new Promise((resolve) => setTimeout(resolve, 0));
  await delivered;
  assert.deepEqual(outcomes, ["executionPending"]);
  assert.equal(queue.size, 1);
  await send(at, session, "debugRun", null);
  queue.retry();
  await new Promise((resolve) => setTimeout(resolve, 0));
  await delivered;
  assert.deepEqual(outcomes, ["executionPending", "ignored"]);
  assert.equal(queue.size, 0);
  const release = await hostOf(files);
  const played = await release.bridge.start(release.token, START, false);
  assert.equal(await report(release, played, 1, { kind: "loaded", durationMs: 10 }), "accepted");
  await observe(release, played, 20);
  await send(release, played, "observeTime", { atMs: 20, media: PROGRESS });
  await report(release, played, 1, { kind: "failed" });
  assert.deepEqual(details(at, session), details(release, played));
});
