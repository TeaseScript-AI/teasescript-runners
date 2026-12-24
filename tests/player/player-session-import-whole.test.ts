import assert from "node:assert/strict";
import test, { before, type TestContext } from "node:test";

import type { SessionTransfer } from "../../player/persistence/session-transfer.js";
import type { RuntimeScriptStorageEntrySnapshot } from "../../src/index.js";
import {
  browser,
  loadDebugStepsPage,
  pause,
  replies,
  SCOPE,
} from "../helpers/player/debug-steps-page.js";
import { failingKeptStates, faults } from "../helpers/player/keep-host.js";
import {
  assertImported,
  census,
  donorsOf,
  eventsOf,
  exact,
  GUARD,
  json,
  LOST,
  messageOf,
  NOTHING,
  open,
  plantedChanges,
  READ,
  refuseRequest,
  storesOf,
  UNREADABLE,
  watched,
  type Position,
} from "../helpers/player/session-import-harness.js";
import { readForImport } from "../helpers/player/transfer-read.js";
import { until } from "../helpers/player/worker-topology.js";

/*
 * A session import takes effect whole or leaves the script's data as it was (#4261, docs/DATA-AND-API.md#session-transfer):
 * each phase of its path, at each position, meets each end the page can reach there, over each fixture, through the real
 * composables and in-process host; each case asserts the outcome and the stores, then reopens the page and asserts them.
 */

before(loadDebugStepsPage);

/** The import's path, in order: the store calls by name and occurrence, and the host requests whose reply is held. */
const PHASES = {
  observe: { call: "kept.observe", skip: 0 },
  transferCommit: { op: "transferCommit" },
  planText: { op: "planText" },
  stage: { call: "kept.stage", skip: 0 },
  commit: { call: "kept.gate", skip: 0 },
  finish: { call: "kept.finish", skip: 0 },
  reread: { call: "provider.load", skip: 0 },
  reobserve: { call: "kept.observe", skip: 1 },
  restore: { op: "restoreKept" },
} as const;
type Phase = keyof typeof PHASES;
// EVIDENCE: invariant: `Object.keys` of the literal above gives its own keys, in order.
const ORDER = Object.keys(PHASES) as Phase[];
const positions = (phase: Phase): readonly Position[] =>
  "op" in PHASES[phase] ? ["reply"] : ["before", "after"];

/** What meets the import at its held position. */
const ENDS = [
  "complete",
  "refused",
  "loss",
  "debugOn",
  "prepare",
  "unmount",
  "reload",
  "secondTab",
] as const;
type End = (typeof ENDS)[number];

/** The values before and in the file, and whether the file's session has its events or none. */
const VALUES = {
  unequal: {
    earlier: [{ key: "earlier", value: 1 }],
    imported: [{ key: "answer", value: 42 }],
    events: true,
  },
  equal: {
    earlier: [{ key: "answer", value: 42 }],
    imported: [{ key: "answer", value: 42 }],
    events: true,
  },
  empty: { earlier: [{ key: "earlier", value: 1 }], imported: [], events: true },
  noEvents: {
    earlier: [{ key: "earlier", value: 1 }],
    imported: [{ key: "answer", value: 42 }],
    events: false,
  },
} as const satisfies Record<
  string,
  {
    readonly earlier: RuntimeScriptStorageEntrySnapshot[];
    readonly imported: RuntimeScriptStorageEntrySnapshot[];
    readonly events: boolean;
  }
>;
type Values = keyof typeof VALUES;
const EARLIER = ["kept", "none"] as const;
type Earlier = (typeof EARLIER)[number];

interface At {
  readonly phase: Phase;
  readonly position: Position;
}
interface Case {
  readonly at: At | null;
  readonly end: End;
  readonly values: Values;
  readonly earlier: Earlier;
}

/**
 * Why a phase × position × end has no case, from the import's callers and the stores' types. Each store call is one
 * transaction: it takes effect whole and resolves, or rejects having changed nothing, so a refusal has no side after
 * the effect; the gate resolves once its switch ran (`KeptImportStore.gate`). A complete import holds nothing.
 */
function impossible(at: At | null, end: End): string | null {
  if (end === "complete") return at === null ? null : "a complete import holds no call";
  if (at === null) return "every other end meets the import at a held call";
  if (end === "refused" && at.position === "after")
    return "a store call that took effect resolves: its transaction committed";
  return null;
}

/** Whether the values' head names the import's generation at `at`, held there. */
const written = (at: At) =>
  ORDER.indexOf(at.phase) > ORDER.indexOf("commit") ||
  (at.phase === "commit" && at.position === "after");

/** Whether the values' head published the import once `end` met it at `at`: from then on it is whole. */
function commits({ at, end }: Case): boolean {
  if (at === null) return true;
  // A second tab reads the stores and goes on; its resolved read drops a stage the head does not select yet, so the
  // gate finds none (docs/DATA-AND-API.md: tabs are not coordinated).
  if (end === "secondTab")
    return !(
      (at.phase === "stage" && at.position === "after") ||
      (at.phase === "commit" && at.position === "before")
    );
  if (end === "refused") return ORDER.indexOf(at.phase) > ORDER.indexOf("commit");
  return written(at);
}

/** The import's outcome the case expects: resolved, a rejection with these words, or one that is no import's text. */
function outcome(c: Case): "resolves" | "settles" | RegExp | string {
  const whole = commits(c);
  if (c.end === "reload") return "settles";
  if (c.end === "loss") return whole ? "settles" : LOST;
  if (c.end === "refused") {
    const phase = c.at!.phase;
    if (phase === "observe") return READ;
    if (phase === "transferCommit" || phase === "planText") return /The request failed/u;
    if (phase === "stage" || phase === "commit") return NOTHING;
    // Committed, the page's own read cannot offer the import's Continue: its observation refused, or the restore
    // unanswered.
    if (phase === "reobserve" || phase === "restore") return UNREADABLE;
    return "resolves";
  }
  if (whole) return "resolves";
  return c.end === "secondTab" ? NOTHING : GUARD;
}

/** The store calls and the host requests the import made once held at `at`, in order: the phases up to it. */
function pathTo(at: At) {
  const upTo = ORDER.slice(0, ORDER.indexOf(at.phase) + 1);
  return {
    stores: upTo.flatMap((phase) => ("call" in PHASES[phase] ? [PHASES[phase].call] : [])),
    requests: upTo.flatMap((phase) => ("op" in PHASES[phase] ? [PHASES[phase].op] : [])),
  };
}
const hostOps = new Set<string>(
  Object.values(PHASES).flatMap((phase) => ("op" in phase ? [phase.op] : [])),
);

/** The file's session for `values`: its events, or none. */
async function fileOf(context: TestContext, values: Values): Promise<SessionTransfer> {
  const { transfer } = await donorsOf(context);
  const fixture = VALUES[values];
  return {
    ...transfer,
    entries: fixture.imported,
    session: fixture.events ? transfer.session : { ...transfer.session, events: [] },
  };
}

async function play(context: TestContext, c: Case) {
  const surface = browser(context);
  const { earlier } = await donorsOf(context);
  const fixture = VALUES[c.values];
  const transfer = await fileOf(context, c.values);
  const at = storesOf();
  await at.repositories.scriptStorage.replace(fixture.earlier);
  if (c.earlier === "kept") await at.inner.publish(SCOPE, earlier);
  const before = await at.state();
  const wire = replies();
  const p = await open(context, at, wire);
  const review = await p.player.reviewSessionImport(await readForImport(p.player, transfer));
  const mark = at.calls.length;
  const from = wire.posts.length;

  let release: (() => void) | null = null;
  let reaching: Promise<() => void> | null = null;
  if (c.at !== null) {
    const phase = PHASES[c.at.phase];
    if ("op" in phase) {
      if (c.end === "refused") refuseRequest(context, p.bridge, phase.op);
      else reaching = wire.hold(phase.op);
    } else
      reaching = at.arm(phase.call, phase.skip, c.end === "refused" ? "refuse" : c.at.position);
  }
  const importing = p.player.importSession(review);
  const result = watched(importing);
  if (reaching !== null) release = await reaching;
  // One timeline: held, the import made the calls of the phases up to its position, and no other.
  if (c.at !== null && c.end !== "refused") {
    const path = pathTo(c.at);
    assert.deepEqual(at.calls.slice(mark), path.stores, "the store calls up to the hold");
    assert.deepEqual(
      wire.ops(from).filter((op) => hostOps.has(op)),
      path.requests,
      "the host requests up to the hold",
    );
  }

  // The end, at the held position.
  let tab: { readonly committed: boolean } | null = null;
  let moving: Promise<void> = Promise.resolve();
  if (c.end === "loss") {
    p.lose();
    await until(() => p.player.stopped.value, "the connection lost", "host");
  } else if (c.end === "debugOn") p.debug.active.value = true;
  else if (c.end === "prepare") moving = p.prepare();
  else if (c.end === "unmount" || c.end === "reload") p.scope.stop();
  else if (c.end === "secondTab") {
    const other = await open(context, at);
    const seen = await at.state();
    tab = { committed: seen.head !== before.head };
    other.scope.stop();
  }
  if (c.end !== "reload") {
    release?.();
    await importing.catch(() => {});
    await moving;
  }
  await pause(20);

  const whole = commits(c);
  const expected = outcome(c);
  const settled = result();
  if (expected === "resolves") assert.equal(settled, "resolved", "the import resolved");
  else if (expected === "settles")
    assert.ok(
      settled === null ||
        settled === "resolved" ||
        ![GUARD, NOTHING, READ].includes(messageOf(settled.error)),
      "a committed import says nothing was imported",
    );
  else {
    assert.ok(settled !== null && settled !== "resolved", "the import did not reject");
    assert.match(
      messageOf(settled.error),
      typeof expected === "string" ? exact(expected) : expected,
    );
  }
  if (tab !== null) assert.equal(tab.committed, written(c.at!), "what the second tab found");

  // The stores: the import whole, or the data as it was.
  const after = await at.state();
  const imported = {
    events: transfer.session.events,
    checkpointJson: transfer.session.checkpointJson,
  };
  if (whole) {
    assert.deepEqual(after.values, fixture.imported, "the file's values");
    assert.notEqual(after.head, before.head, "a fresh generation published");
    if (after.staged === null) assertImported(after.session, imported);
    else {
      assert.equal(after.staged.generation, after.head, "the stage selected");
      assertImported(after.staged, imported);
      assert.deepEqual(after.session, before.session, "the earlier session waits for the finish");
      // The marker tells a later page that the stage the head names may have committed.
      assert.ok(after.markers.includes(after.head!), "the active import's marker");
    }
  } else {
    assert.deepEqual(after.values, fixture.earlier, "the earlier values");
    assert.equal(after.head, before.head, "the earlier generation");
    assert.deepEqual(after.session, before.session, "the earlier session");
    if (after.staged !== null)
      assert.notEqual(after.staged.generation, after.head, "a stage selected");
  }
  // A marker names the stage, or the finished import whose page closed before removing it, which alone admits nothing.
  const stagedGeneration = after.staged?.generation;
  for (const marker of after.markers)
    assert.ok(
      marker === stagedGeneration || (whole && marker === after.head),
      "a marker of no import",
    );

  p.scope.stop();

  // Opened again, the page finds the same data, settled, and offers its Continue or Start.
  surface.show();
  const q = await open(context, at);
  const reopened = await at.state();
  assert.deepEqual(
    reopened.values,
    whole ? fixture.imported : fixture.earlier,
    "the values on reopen",
  );
  assert.equal(reopened.staged, null, "a stage left on reopen");
  assert.deepEqual(reopened.markers, [], "a marker left on reopen");
  if (whole) assertImported(reopened.session, imported);
  else assert.deepEqual(reopened.session, before.session, "the earlier session on reopen");
  assert.equal(
    q.player.activation.value,
    whole || c.earlier === "kept" ? "continue" : "start",
    "the offer on reopen",
  );
  q.scope.stop();
}

const ATS = [
  null,
  ...ORDER.flatMap((phase) => positions(phase).map((position) => ({ phase, position }))),
];
/** Why a cell has no case: an impossible phase, position and end, or a file without events away from its one case. */
function aReason({ at, end, values, earlier }: Case): string | null {
  const reason = impossible(at, end);
  if (reason !== null) return reason;
  // A file without events has one representative case: the completed import over an earlier keep, whose events must
  // not stay.
  if (values === "noEvents" && !(at === null && end === "complete" && earlier === "kept"))
    return "a file without events plays as one with them, but for what a completed import keeps";
  return null;
}
// EVIDENCE: invariant: `Object.keys` of the literal above gives its own keys.
const aCells: Case[] = (Object.keys(VALUES) as Values[]).flatMap((values) =>
  EARLIER.flatMap((earlier) =>
    ENDS.flatMap((end) => ATS.map((at) => ({ at, end, values, earlier }))),
  ),
);
const CASES = aCells.filter((cell) => aReason(cell) === null);

test("the import's path makes the calls of its phases, in order", async (context) => {
  browser(context);
  const transfer = await fileOf(context, "unequal");
  const at = storesOf();
  const wire = replies();
  const p = await open(context, at, wire);
  const review = await p.player.reviewSessionImport(await readForImport(p.player, transfer));
  const from = wire.posts.length;
  at.calls.length = 0;
  await p.player.importSession(review);
  const path = pathTo({ phase: "restore", position: "reply" });
  assert.deepEqual(at.calls, path.stores);
  assert.deepEqual(
    wire.ops(from).filter((op) => hostOps.has(op)),
    path.requests,
  );
});

// Written beforehand from the plan (revision 4, "Family A"), each with its product.
const A_NAMED = {
  // complete × the 15 held positions (6 store calls before and after, 3 host replies) × 4 fixtures × 2 earlier keeps
  "a complete import holds no call": 120,
  // nothing held × the 7 ends other than complete × 4 × 2
  "every other end meets the import at a held call": 56,
  // refused × the 6 store calls' after × 4 × 2
  "a store call that took effect resolves: its transaction committed": 48,
  // without events: the 100 cells left × 2 earlier keeps, less the complete import over an earlier keep
  "a file without events plays as one with them, but for what a completed import keeps": 199,
};
// (1 + 15) positions × 8 ends × 4 fixtures × 2 earlier keeps = 1,024 cells, less 423 named
const A_CASES = 601;

test("the family has one case for each phase, position, end, fixture and earlier keep, or names why there is none", () => {
  const { named, left } = census(aCells, aReason);
  assert.deepEqual(named, A_NAMED);
  assert.equal(left, A_CASES);
  assert.equal(CASES.length, A_CASES);
});

test("each reason of the import's family fails its completeness check when it names a cell more or less", () =>
  plantedChanges(aCells, aReason, A_NAMED));

for (const c of CASES)
  test(`a session import ${c.at === null ? "" : `at ${c.at.phase} (${c.at.position}) `}meets ${c.end}, ${c.values} values, earlier session ${c.earlier}`, (context) =>
    play(context, c));

/*
 * A committed import whose finish is owed (#4261): what retries it. Each row with those of its finishes that play
 * differently: accepted at its first retry, refused once, refused until the page is opened again. The keep after its
 * Continue is the observation family's (`player-session-import-observation.test.ts`, "Family D").
 */
const RETRIES = ["secondImport", "secondImportRefused", "clear"] as const;
type Retry = (typeof RETRIES)[number];
const FINISHES = ["first", "once", "untilReopen"] as const;
type Finish = (typeof FINISHES)[number];

/** A browser whose import committed and whose finish every attempt refused so far: its stage stays selected. */
async function owedFinish(context: TestContext, earlier: Earlier) {
  const { earlier: earlierSession } = await donorsOf(context);
  const fixture = VALUES.unequal;
  const transfer = await fileOf(context, "unequal");
  const at = storesOf();
  await at.repositories.scriptStorage.replace(fixture.earlier);
  if (earlier === "kept") await at.inner.publish(SCOPE, earlierSession);
  const first = await open(context, at);
  const review = await first.player.reviewSessionImport(
    await readForImport(first.player, transfer),
  );
  at.refusing.set("kept.finish", Infinity);
  await first.player.importSession(review);
  first.scope.stop();
  const before = await at.state();
  const p = await open(context, at);
  assert.equal(p.player.activation.value, "continue", "the import's Continue from its stage");
  return { at, transfer, fixture, before, p };
}

async function retried(context: TestContext, row: Retry, finish: Finish, earlier: Earlier) {
  const surface = browser(context);
  const { at, transfer, fixture, before, p } = await owedFinish(context, earlier);
  const refuseFinish = () => {
    if (finish === "first") at.refusing.delete("kept.finish");
    else at.refusing.set("kept.finish", finish === "once" ? 1 : Infinity);
  };
  const imported = json(transfer.session.events);
  // What the page opened again finds: the import, finished, with `values`.
  let reopenValues: readonly RuntimeScriptStorageEntrySnapshot[] = fixture.imported;

  if (row === "secondImport" || row === "secondImportRefused") {
    // The same file again: an earlier import not settled is settled first, or nothing is imported.
    const review = await p.player.reviewSessionImport(await readForImport(p.player, transfer));
    refuseFinish();
    if (row === "secondImportRefused") {
      at.refusing.delete("kept.finish");
      at.refusing.set("kept.gate", 1);
    }
    const importing = p.player.importSession(review);
    const settles = row === "secondImport" && finish === "first";
    if (settles) await importing;
    else await assert.rejects(importing, { message: NOTHING });
    const after = await at.state();
    if (settles) assert.notEqual(after.head, before.head, "the second import's generation");
    else assert.equal(after.head, before.head, "the first import's generation");
    assert.deepEqual(after.values, fixture.imported, "the values");
    // Refused once, the refused import's own read finishes the first one.
    if (row === "secondImportRefused" || finish === "once")
      assert.deepEqual(eventsOf(after), imported, "the first import finished");
    else if (!settles)
      assert.deepEqual(after.staged, before.staged, "the first import still staged");
  } else {
    // The page offers no Clear beside the import's Continue; the whole-values replacement Clear makes settles first.
    assert.equal(await p.player.clearScriptStorage(), false, "Clear beside Continue");
    assert.deepEqual(await at.state(), before, "Clear beside Continue changed the data");
    refuseFinish();
    const cleared = await p.repositories.scriptStorage!.clear().then(
      () => true,
      () => false,
    );
    const after = await at.state();
    assert.equal(cleared, finish === "first", "the clear ran");
    if (cleared) {
      // Settled first: the import finished, then the values cleared.
      assert.deepEqual(after.values, [], "the cleared values");
      assert.equal(after.staged, null, "a stage after Clear");
      assert.deepEqual(eventsOf(after), imported, "the import's session after Clear");
      reopenValues = [];
    } else {
      assert.deepEqual(after.values, fixture.imported, "the values a refused Clear left");
      assert.equal(after.head, before.head, "the generation a refused Clear left");
      assert.deepEqual(after.staged, before.staged, "the stage a refused Clear left");
    }
  }
  p.scope.stop();
  at.refusing.clear();

  surface.show();
  const q = await open(context, at);
  const reopened = await at.state();
  assert.equal(reopened.staged, null, "a stage left on reopen");
  assert.deepEqual(reopened.markers, [], "a marker left on reopen");
  assert.deepEqual(reopened.values, reopenValues, "the values on reopen");
  assert.deepEqual(eventsOf(reopened), imported, "the session on reopen");
  assert.equal(q.player.activation.value, "continue", "the offer on reopen");
  q.scope.stop();
}

// A refused second import's gate decides before any finish, and Clear tries its finish once, so their other finishes
// play the same refusal.
const FINISHES_OF: Readonly<Record<Retry, readonly Finish[]>> = {
  secondImport: FINISHES,
  secondImportRefused: ["first"],
  clear: ["first", "untilReopen"],
};

test("the owed finish's rows are the plan's 12", () => {
  // (3 + 1 + 2) finishes × 2 earlier keeps
  assert.equal(RETRIES.flatMap((row) => FINISHES_OF[row]).length * EARLIER.length, 12);
});

for (const row of RETRIES)
  for (const finish of FINISHES_OF[row])
    for (const earlier of EARLIER)
      test(`a committed import whose finish is owed meets ${row}, its finish ${finish}, earlier session ${earlier}`, (context) =>
        retried(context, row, finish, earlier));

/** The explicit discards of a committed import still staged: the Stop's, and a state's that cannot be kept. */
for (const discard of ["stop", "unkeepable"] as const)
  for (const earlier of EARLIER)
    test(`a committed import still staged meets the ${discard} discard, earlier session ${earlier}`, async (context) => {
      const surface = browser(context);
      failingKeptStates(context);
      context.after(() => void (faults.nextSnapshot = false));
      const { at, fixture, p } = await owedFinish(context, earlier);
      await p.player.activate();
      await until(
        () => p.player.session.value?.state.status === "waiting",
        "the import's Continue",
        "host",
      );
      if (discard === "stop") p.player.stopUnanswered();
      else {
        faults.nextSnapshot = true;
        surface.hideAndShow();
      }
      await until(() => at.calls.includes("kept.discardAll"), "the discard", "host");
      await pause(20);
      // The stage, the earlier session and then the marker go; the imported values stay.
      const after = await at.state();
      assert.equal(after.session, null, "a session after the discard");
      assert.equal(after.staged, null, "a stage after the discard");
      assert.deepEqual(after.markers, [], "a marker after the discard");
      assert.deepEqual(after.values, fixture.imported, "the values after the discard");
      if (discard === "unkeepable")
        assert.ok(
          p.player.notices.value.some((notice) => notice.key === "session-not-kept"),
          "the warning that a reload would lose the session",
        );
      p.scope.stop();
      at.refusing.clear();
      const q = await open(context, at);
      assert.equal(q.player.activation.value, "start", "the offer on reopen");
      q.scope.stop();
    });

/** A second tab's read while a keep finishes the import: it finds it selected, or finished, and nothing between. */
for (const position of ["before", "after"] as const)
  test(`a second tab reads while a keep's finish is held ${position} it`, async (context) => {
    const surface = browser(context);
    const { at, transfer, p } = await owedFinish(context, "kept");
    at.refusing.delete("kept.finish");
    await p.player.activate();
    await until(() => p.player.session.value !== null, "the import's Continue", "host");
    const reaching = at.arm("kept.finish", 0, position);
    surface.hideAndShow();
    const release = await reaching;
    const seen = await at.state();
    if (position === "before") assert.notEqual(seen.staged, null, "the stage before the finish");
    else assert.equal(seen.staged, null, "the stage after the finish");
    const tab = await open(context, at);
    assert.equal(tab.player.activation.value, "continue", "the second tab's offer");
    const read = await at.state();
    assert.equal(read.staged, null, "the second tab's read left a stage");
    assert.deepEqual(
      json((read.session?.events ?? []).slice(0, transfer.session.events.length)),
      json(transfer.session.events),
      "the session the second tab found",
    );
    tab.scope.stop();
    release();
    await pause(20);
    p.scope.stop();
  });
