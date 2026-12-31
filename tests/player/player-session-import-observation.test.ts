import assert from "node:assert/strict";
import test, { before, type TestContext } from "node:test";

import { keptPhotoReferences } from "../../player/persistence/kept-sessions.js";
import { localScriptStorageGenerations } from "../../player/persistence/script-storage.js";
import type { SessionTransfer } from "../../player/persistence/session-transfer.js";
import { HOST_ANSWER_WAIT_MS, loadGeneratedBuild } from "../../playground/package-catalog.js";
import { MANIFEST_FORMAT, MANIFEST_VERSION } from "../../player/publication/manifest.js";
import {
  browser,
  FORMS,
  loadDebugStepsPage,
  page,
  pause,
  place,
  replies,
  says,
  SCOPE,
  stores,
  type Gate,
  type Page,
} from "../helpers/player/debug-steps-page.js";
import { failingKeptStates } from "../helpers/player/keep-host.js";
import {
  census,
  donorsOf,
  eventsOf,
  headName,
  json,
  markerName,
  messageOf,
  open,
  plantedChanges,
  rejectRestore,
  refuseRequest,
  storesOf,
  unreadable,
  UNREADABLE,
  type Browser,
  type Stored,
} from "../helpers/player/session-import-harness.js";
import { readForImport } from "../helpers/player/transfer-read.js";
import { until } from "../helpers/player/worker-topology.js";

/*
 * One observation of a scope decides every offer over a session import (#4261, docs/DATA-AND-API.md#session-transfer):
 * Family B plays each state a scope can hold, met by each refused or unanswered read, on each surface that reads it;
 * Family C a checked Start over an unknown result where a stage stands; Family D the keep after an imported Continue; and
 * the cuts beside them. Each expected outcome is written from the plan (revision 4), not from the code.
 */

before(loadDebugStepsPage);

const STATES = [
  "ordinary",
  "selected",
  "selectedMemory",
  "unselected",
  "unselectedMarked",
  "unselectedOverFinished",
  "finishedMarked",
  "finishedCurrent",
  "finishedCurrentMarked",
] as const;
type State = (typeof STATES)[number];
const CAUSES = [
  "fallback",
  "markerScan",
  "recordHeader",
  "stagedEvents",
  "head",
  "malformedHead",
  "ordinaryRead",
  "restoreLost",
  "restoreRejected",
  "valuesRead",
] as const;
type Cause = (typeof CAUSES)[number];
/** The import's own dialog, a later preparation, a recovery after a loss. */
const SURFACES = ["dialog", "reopen", "recovery"] as const;
type Surface = (typeof SURFACES)[number];
const EARLIER = ["kept", "none"] as const;
type Earlier = (typeof EARLIER)[number];

/** The plan's table, a row per state and a column per cause, in `CAUSES`' order; `-`: no case. */
const TABLE: Readonly<Record<State, string>> = {
  ordinary: "-UO-RROODV",
  selected: "UUUUUU-UDV",
  selectedMemory: "-U--UU-UDV",
  unselected: "--ORUUOODV",
  unselectedMarked: "U-URUUOODV",
  unselectedOverFinished: "U-URUUUUDV",
  finishedMarked: "U-U-RRUUDV",
  finishedCurrent: "--U-RRUUDV",
  finishedCurrentMarked: "--U-RRUUDV",
};
type Outcome = "U" | "R" | "O" | "D" | "V";
const OUTCOMES: Readonly<Record<string, Outcome>> = { U: "U", R: "R", O: "O", D: "D", V: "V" };
const cellOf = (state: State, cause: Cause) => TABLE[state][CAUSES.indexOf(cause)]!;

/** The states only the page that imported holds: its own import, its own commit context. */
const OWN: ReadonlySet<State> = new Set([
  "selected",
  "selectedMemory",
  "finishedCurrent",
  "finishedCurrentMarked",
]);
const in_ = (value: string, ...values: string[]) => values.includes(value);

interface Cell {
  readonly state: State;
  readonly cause: Cause;
  readonly surface: Surface;
  readonly earlier: Earlier;
}

/** Why a cell has no case, the first reason that matches, in the plan's order. */
function bReason({ state, cause, surface, earlier }: Cell): string | null {
  if (surface === "dialog" && !OWN.has(state)) return "only the import's own page meets its dialog";
  if (surface === "reopen" && in_(state, "finishedCurrent", "finishedCurrentMarked"))
    return "the commit context lives only on the page that committed";
  if (
    cause === "fallback" &&
    !(
      in_(state, "selected", "unselectedMarked", "unselectedOverFinished", "finishedMarked") &&
      surface !== "dialog"
    )
  )
    return "`fallback` needs a page in memory and a durable marker";
  if (
    cause === "markerScan" &&
    !((in_(state, "ordinary", "selected") && surface !== "dialog") || state === "selectedMemory")
  )
    return "a refused scan is played over the states it hides alike: no marker, a durable marker, the page's own memory stage";
  if (state === "selectedMemory" && in_(cause, "recordHeader", "stagedEvents", "ordinaryRead"))
    return "a page-memory record read does not refuse";
  if (
    cause === "stagedEvents" &&
    in_(state, "ordinary", "finishedMarked", "finishedCurrent", "finishedCurrentMarked")
  )
    return "staged events exist only beside a stage";
  if (state === "selected" && cause === "ordinaryRead")
    return "a selected stage is the candidate, and no ordinary read is needed";
  if (
    in_(cause, "restoreLost", "restoreRejected") &&
    in_(state, "ordinary", "unselected", "unselectedMarked") &&
    surface !== "dialog" &&
    earlier === "none"
  )
    return "only a candidate is restored";
  if (
    earlier === "kept" &&
    in_(
      state,
      "unselectedOverFinished",
      "finishedMarked",
      "finishedCurrent",
      "finishedCurrentMarked",
    )
  )
    return "a finished import replaced the earlier keep";
  // A malformed head is refused as a failed read is (the capability's own tests parse it): one case beside a stage.
  if (
    cause === "malformedHead" &&
    !(state === "selected" && surface === "reopen" && earlier === "kept")
  )
    return "a malformed head is refused as a failed head read is";
  return null;
}

// Written beforehand from the plan (revision 4, "Family B"), each with its product.
const B_NAMED = {
  // the dialog × the 5 states that are not the import's own × 10 causes × 2
  "only the import's own page meets its dialog": 100,
  // a later preparation × finishedCurrent and finishedCurrentMarked × 10 × 2
  "the commit context lives only on the page that committed": 40,
  // the 40 fallback cells left, less 16 (4 states × a later preparation and a recovery × 2)
  "`fallback` needs a page in memory and a durable marker": 24,
  // the 40 markerScan cells left, less 14 (ordinary and selected × 2 surfaces × 2, selectedMemory × 3 × 2)
  "a refused scan is played over the states it hides alike: no marker, a durable marker, the page's own memory stage": 26,
  // selectedMemory × 3 causes × 3 × 2
  "a page-memory record read does not refuse": 18,
  // stagedEvents × 4 states' 2 surfaces left × 2
  "staged events exist only beside a stage": 16,
  // selected × ordinaryRead × 3 × 2
  "a selected stage is the candidate, and no ordinary read is needed": 6,
  // 2 causes × 3 states × 2 surfaces × no earlier keep
  "only a candidate is restored": 12,
  // an earlier keep × (9 + 8 + 7 + 7) causes × 2 surfaces
  "a finished import replaced the earlier keep": 62,
  // malformedHead's 32 cells left (ordinary, unselected and unselectedMarked × 2 surfaces × 2; selected and
  // selectedMemory × 3 × 2; the 4 states over a finished import × 2 surfaces, no earlier keep), less selected at a later
  // preparation over an earlier keep
  "a malformed head is refused as a failed head read is": 31,
};
const B_CASES = 205; // 540 cells − 335 named

const B_CELLS: Cell[] = STATES.flatMap((state) =>
  CAUSES.flatMap((cause) =>
    SURFACES.flatMap((surface) => EARLIER.map((earlier) => ({ state, cause, surface, earlier }))),
  ),
);

const B_PLAYED = B_CELLS.filter((cell) => bReason(cell) === null);

test("the observation's family has one case for each state, cause, surface and earlier keep, or names why not", () => {
  const { named, left } = census(B_CELLS, bReason);
  assert.deepEqual(named, B_NAMED);
  assert.equal(left, B_CASES);
  // Every played cell has an outcome in the plan's table.
  for (const cell of B_PLAYED)
    assert.notEqual(cellOf(cell.state, cell.cause), "-", `${cell.state} × ${cell.cause}`);
});

test("each reason of the observation's family fails its completeness check when it names a cell more or less", () =>
  plantedChanges(B_CELLS, bReason, B_NAMED));

/** The file's session, over unequal values. */
async function fileOf(context: TestContext): Promise<SessionTransfer> {
  const { transfer } = await donorsOf(context);
  return { ...transfer, entries: [{ key: "answer", value: 42 }] };
}
const EARLIER_VALUES = [{ key: "earlier", value: 1 }];

/** Imports the file on `p` through its review and its dialog's confirmation. */
async function importOn(p: Page, transfer: SessionTransfer) {
  const review = await p.player.reviewSessionImport(await readForImport(p.player, transfer));
  return p.player.importSession(review);
}

/** A browser with the earlier values, and the earlier session kept where `earlier` says. */
async function browserOf(context: TestContext, earlier: Earlier, memory = false) {
  const { earlier: session } = await donorsOf(context);
  const at = storesOf();
  await at.repositories.scriptStorage.replace(EARLIER_VALUES);
  if (earlier === "kept") await (memory ? at.memory : at.inner).publish(SCOPE, session);
  return at;
}

/** Stages the file's import on a page of `at` and closes it before the commit: an unselected stage. */
async function stagedOnly(context: TestContext, at: Browser, transfer: SessionTransfer) {
  const p = await open(context, at);
  const reaching = at.arm("kept.gate", 0, "before");
  void importOn(p, transfer).catch(() => {});
  await reaching;
  return p;
}

/** Builds `state` in `at` with pages of its own, all closed; not for the states only the importing page holds. */
async function build(context: TestContext, at: Browser, state: State, transfer: SessionTransfer) {
  const generations = localScriptStorageGenerations(at.storage);
  if (state === "ordinary") return;
  if (state === "selected") {
    const p = await open(context, at);
    at.refusing.set("kept.finish", Infinity);
    await importOn(p, transfer);
    at.refusing.delete("kept.finish");
    p.scope.stop();
  } else if (state === "unselected" || state === "unselectedMarked") {
    const p = await stagedOnly(context, at, transfer);
    if (state === "unselectedMarked")
      at.storage.setItem(markerName((await at.inner.staged(SCOPE))?.generation), "1");
    p.scope.stop();
  } else if (state === "unselectedOverFinished" || state === "finishedMarked") {
    const first = await open(context, at);
    await importOn(first, transfer);
    first.scope.stop();
    const finished = generations.published(SCOPE);
    if (state === "finishedMarked") at.storage.setItem(markerName(finished), "1");
    else {
      const second = await stagedOnly(context, at, transfer);
      at.storage.setItem(markerName(finished), "1");
      second.scope.stop();
    }
  } else throw new Error(`${state} is only the importing page's`);
  await pause(20);
}

/** Refuses the next removal of a key `match` names, as a full storage refuses it, once. */
function refuseRemoveOnce(at: Browser, match: (key: string) => boolean) {
  let left = 1;
  at.storage.refuseRemove = (key) => {
    if (left === 0 || !match(key)) return false;
    left -= 1;
    return true;
  };
}

/** The case's refusal, applied to the browser and `bridge`'s host; heals it. */
function faultOf(context: TestContext, at: Browser, cause: Cause) {
  let healBridge = () => {};
  const onBridge = (bridge: Page["bridge"]) => {
    if (cause === "restoreLost")
      healBridge = refuseRequest(context, bridge, "restoreKept", Infinity).heal;
    else if (cause === "restoreRejected") healBridge = rejectRestore(context, bridge).heal;
  };
  let raw: string | null = null;
  const apply = () => {
    if (cause === "markerScan") at.storage.refuseKeys = true;
    else if (cause === "recordHeader" || cause === "stagedEvents" || cause === "ordinaryRead")
      at.refuseObserve(cause);
    else if (cause === "head") at.storage.refuseRead = (key) => key === headName;
    else if (cause === "malformedHead") {
      raw = at.storage.items.get(headName) ?? null;
      at.storage.setItem(headName, "{not a head");
    } else if (cause === "valuesRead") at.refusing.set("provider.load", Infinity);
  };
  const heal = () => {
    healBridge();
    at.storage.refuseKeys = false;
    at.storage.refuseRead = null;
    at.refuseObserve(null);
    at.refusing.delete("provider.load");
    if (cause === "malformedHead") {
      if (raw === null) at.storage.removeItem(headName);
      else at.storage.setItem(headName, raw);
    }
  };
  return { apply, onBridge, heal };
}

/** Whether a page over `cell` keeps its kept sessions in page memory. */
const inMemory = ({ state, cause }: Cell) =>
  state === "selectedMemory" || cause === "fallback" || cause === "markerScan";

/** The offer a healthy read of `state` gives. */
const healthyOffer = (state: State, earlier: Earlier) =>
  in_(state, "ordinary", "unselected", "unselectedMarked") && earlier === "none"
    ? "start"
    : "continue";

/** `state` with its session as its events, to compare a resolved state's imported session by its events. */
const comparable = (state: Stored) => ({
  ...state,
  session: state.session === null ? null : { events: eventsOf(state) },
});
/** The writes a recovery's run must not make before its loss: the keep's and the read's, the markers' removal. */
const FROZEN = ["kept.finish", "kept.drop", "kept.discardTarget", "kept.discard", "kept.publish"];
function freeze(at: Browser) {
  for (const name of FROZEN) at.refusing.set(name, Infinity);
  at.storage.refuseRemove = (key) => key.startsWith("player-storage-import:");
}
function thaw(at: Browser) {
  for (const name of FROZEN) at.refusing.delete(name);
  at.storage.refuseRemove = null;
}

/** Both kept stores of the browser, as stored, their sessions by their events. */
async function both(at: Browser) {
  // Both read at the call, before a refusal the caller applies next.
  const [kept, inMemory] = await Promise.all([at.state(), at.state(at.memory)]);
  const { values, head, markers, ...durable } = comparable(kept);
  const { session, staged } = comparable(inMemory);
  return { values, head, markers, durable, memory: { session, staged } };
}
type Both = Awaited<ReturnType<typeof both>>;

/** What a resolved read of `state` leaves of `met` in the store `read`: its stage finished or dropped, and no marker. */
function resolvedIn(
  read: "durable" | "memory",
  state: State,
  met: Both,
  imported: SessionTransfer["session"]["events"],
): Both {
  const finished = state === "selected" || state === "selectedMemory";
  return {
    ...met,
    markers: [],
    [read]: { staged: null, session: finished ? { events: json(imported) } : met[read].session },
  };
}

/**
 * Whether a recovery's read at the loss finds the run's own save: over an unknown result it offers the checked Start,
 * which Family C plays, and a refused observation the ordinary Start; a definitive or an unanswered restore is met later.
 */
function ownSaveFound({ state, cause, earlier }: Cell) {
  const outcome = cellOf(state, cause);
  if (outcome === "U") return cause === "restoreLost";
  if (outcome === "D") return true;
  if (outcome === "O" && cause !== "restoreLost") return false;
  return healthyOffer(state, earlier) === "continue";
}
async function observationCase(context: TestContext, cell: Cell) {
  const surface = browser(context);
  const { state, cause, surface: where, earlier } = cell;
  const outcome = OUTCOMES[cellOf(state, cause)] ?? assert.fail(`no case: ${state} × ${cause}`);
  const transfer = await fileOf(context);
  const imported = transfer.session.events;
  const memory = inMemory(cell);
  const at = await browserOf(context, earlier, state === "selectedMemory");
  const fault = faultOf(context, at, cause);
  const repositories = memory ? at.fallback() : at.repositories;
  // The states the page that imported holds are made by its own import; the others before it opens.
  const own = OWN.has(state) && !(state === "selected" && where !== "dialog");
  if (!own) await build(context, at, state, transfer);

  const wire = replies();
  const fresh = replies();
  const next = [{ wire: fresh, beforePrepare: fault.onBridge }];
  // The stores as the surface's read meets them, then as it left them.
  let met!: Promise<Awaited<ReturnType<typeof both>>>;
  let p: Page;
  if (where === "recovery" && !own) freeze(at);
  if (where === "reopen" && !own) {
    met = both(at);
    await met;
    fault.apply();
  }
  if (own) {
    p = await open(context, at, wire, { repositories, next });
    if (state === "selected" || state === "selectedMemory")
      at.refusing.set("kept.finish", Infinity);
    if (state === "finishedCurrentMarked")
      if (where === "recovery")
        at.storage.refuseRemove = (key) => key.startsWith("player-storage-import:");
      else refuseRemoveOnce(at, (key) => key.startsWith("player-storage-import:"));
    met = Promise.withResolvers<Awaited<ReturnType<typeof both>>>().promise;
    if (where === "dialog")
      // Once the import's finish settled, its marker's removal included, and before its own read.
      at.afterFinish(() =>
        queueMicrotask(() => {
          at.refusing.delete("kept.finish");
          met = both(at);
          fault.apply();
          fault.onBridge(p.bridge);
        }),
      );
    const result = await importOn(p, transfer).then(
      () => "resolved",
      (error: unknown) => messageOf(error),
    );
    if (where === "dialog") {
      const offered = outcome === "R" || outcome === "V" ? healthyOffer(state, earlier) : "start";
      assert.equal(result, offered === "continue" ? "resolved" : UNREADABLE, "the import's dialog");
    } else {
      assert.equal(result, "resolved", "the import that makes the state");
      at.refusing.delete("kept.finish");
      if (where === "reopen") {
        // The import's own page prepares again, its refusal applied.
        met = both(at);
        await met;
        fault.apply();
        fault.onBridge(p.bridge);
        await p.prepare();
      }
    }
  } else
    p = await open(context, at, wire, {
      repositories,
      next,
      ...(where === "reopen" ? { beforePrepare: fault.onBridge } : {}),
    });
  await pause(20);

  // Whether the surface's read wrote what a resolved read writes.
  let wrote = outcome === "R" || outcome === "V";
  if (where === "recovery") {
    // The page plays its offer with no keep, whose capture is held until the loss.
    void wire.hold("captureKeep");
    if (own) freeze(at);
    await p.player.activate();
    await until(() => p.player.session.value !== null, "the run", "host");
    await pause(20);
    thaw(at);
    met = both(at);
    await met;
    fault.apply();
    void fresh.hold("captureKeep");
    const seen = json(p.player.session.value!.events);
    p.lose();
    if (!ownSaveFound(cell)) {
      // No save of the run's own to continue from: the dialog offers Start again.
      await until(() => p.player.recovery.value !== null, "the recovery's offer", "host");
      assert.equal(p.player.recovery.value!.offer, "start", "the recovery's offer");
      wrote = false;
    } else if (outcome === "R" || outcome === "V") {
      // The run's own save at a first loss: the Playroom restarts the session the run continued, without a dialog
      // (docs/ui/playroom-ui/START-RESUME-AND-END-A-SESSION.md, "Session end and failure").
      await until(
        () => p.player.notices.value.some((notice) => notice.key === "restarted"),
        "the restart's row",
        "host",
      );
      await pause(20);
      assert.equal(p.player.recovery.value, null, "no dialog");
      assert.equal(
        p.player.session.value?.connection,
        p.replacements[0]?.bridge,
        "the fresh host's session",
      );
      assert.equal(p.player.activation.value, null, "no Start or Continue");
      // From the save, not a new Start, whose first events the earlier session's equal.
      assert.deepEqual(
        fresh.ops().filter((op) => op === "start" || op === "continue"),
        ["continue"],
        "the save continued on the fresh host",
      );
      const resumed = in_(state, "ordinary", "unselected", "unselectedMarked")
        ? (await donorsOf(context)).earlier.events
        : imported;
      assert.equal(p.player.session.value?.state.status, "waiting", "the session goes on");
      // It goes on from the save, so its events begin with the save's.
      assert.deepEqual(
        json(p.player.session.value!.events.slice(0, resumed.length)),
        json(resumed),
        "the session resumed",
      );
    } else {
      // The fresh host refuses the save or leaves its restore unanswered: a restart that fails opens the dialog over the
      // stopped session, whose offer the tests after these play (#6393).
      await until(
        () => p.player.activation.value !== null || p.player.recovery.value !== null,
        "the restart's end",
        "host",
      );
      await pause(20);
      assert.equal(p.player.recovery.value?.where, "session", "the dialog over the session");
      assert.equal(p.player.stopped.value, true, "the stopped session behind it");
      assert.deepEqual(
        json(p.player.session.value?.events),
        seen,
        "the stopped conversation stays",
      );
      assert.equal(p.player.activation.value, null, "no start page unasked");
    }
  } else {
    const offered = outcome === "R" || outcome === "V" ? healthyOffer(state, earlier) : "start";
    assert.equal(p.player.activation.value, offered, "the offer");
  }
  // The owner's words over an unknown result, and only there, after a failed restart too (#6393).
  assert.equal(unreadable(p), outcome === "U", "the owner's words");
  // Where the surface reads the values: the import's final read, a page's mount.
  if (outcome === "V" && (where === "dialog" || (where === "reopen" && !own)))
    assert.ok(
      p.player.notices.value.some((notice) => notice.key === "storage-unavailable"),
      "the storage notice",
    );
  p.scope.stop();
  fault.heal();
  // Nothing written, or what the resolved read writes in the store the page reads; read once the refusal healed, which
  // writes none of the stores' records or markers.
  const before = await met;
  const after = await both(at);
  const expected = wrote
    ? resolvedIn(memory ? "memory" : "durable", state, before, imported)
    : before;
  assert.deepEqual(after, expected, "the stores after the read");
  at.refusing.clear();
  at.storage.refuseRemove = null;
  surface.show();
  // Healed, a page opened again finds the state's healthy offer, settled.
  const q = await open(context, at);
  const reopened = await at.state();
  assert.equal(reopened.staged, null, "a stage left on reopen");
  assert.deepEqual(reopened.markers, [], "a marker left on reopen");
  assert.equal(
    q.player.activation.value,
    state === "selectedMemory" ? "start" : healthyOffer(state, earlier),
    "the offer on reopen",
  );
  q.scope.stop();
}

for (const cell of B_PLAYED)
  test(`a scope ${cell.state}, its read met by ${cell.cause}, on ${cell.surface}, earlier session ${cell.earlier}`, (context) =>
    observationCase(context, cell));

/*
 * The dialog after the Playroom's own restart failed (#6393; docs/ui/playroom-ui/START-RESUME-AND-END-A-SESSION.md,
 * "Session end and failure"): Continue restarts as the Playroom does, and a save its check refuses shows the start page
 * with Start; Exit shows the start page with Continue in Start's place. Over the earlier session, kept.
 */
/** What each cause does to the restart's restore: the engine refuses it, or the request fails with no reply at once. */
const MET = {
  restoreRejected: "the engine's refusal",
  restoreLost: "a failure without a reply",
} as const;
const AFTER_FAILED_RESTART = [
  { cause: "restoreRejected", choice: "Continue", refused: true },
  { cause: "restoreLost", choice: "Continue", refused: false },
  { cause: "restoreRejected", choice: "Exit", refused: true },
] as const;

for (const { cause, choice, refused } of AFTER_FAILED_RESTART)
  test(`after a restart whose restore met ${MET[cause]}, ${choice} ${refused ? "over the refusal" : "on a host that restores"}`, async (context) => {
    browser(context);
    const at = await browserOf(context, "kept");
    const fail = (bridge: Page["bridge"]) =>
      void (cause === "restoreRejected"
        ? rejectRestore(context, bridge)
        : refuseRequest(context, bridge, "restoreKept", Infinity));
    const wire = replies();
    const clicked = replies();
    const p = await open(context, at, wire, {
      next: [
        { beforePrepare: fail },
        { wire: clicked, ...(refused ? { beforePrepare: fail } : {}) },
      ],
    });
    void wire.hold("captureKeep");
    await p.player.activate();
    await until(() => p.player.session.value?.state.status === "waiting", "the run", "host");
    const seen = json(p.player.session.value!.events);
    const stored = await both(at);
    p.lose();
    await until(() => p.player.recovery.value !== null, "the dialog", "host");
    assert.deepEqual(p.player.recovery.value, { offer: "continue", where: "session" }, "Continue");
    assert.equal(
      p.player.lossAfter.value,
      "failedRestart",
      "The Playroom couldn't restart this session.",
    );
    assert.deepEqual(json(p.player.session.value?.events), seen, "the stopped conversation stays");
    if (choice === "Exit") {
      p.player.recoveryToStartPage();
      assert.deepEqual(
        p.player.recovery.value,
        { offer: "continue", where: "page" },
        "Continue in Start's place",
      );
      assert.deepEqual(await both(at), stored, "the stores as they were");
      assert.equal(p.player.session.value, null, "the start page");
      return;
    }
    void clicked.hold("captureKeep");
    void p.player.activate();
    await until(
      () =>
        p.player.activation.value !== null ||
        p.player.notices.value.some((n) => n.key === "restarted"),
      "Continue's end",
      "host",
    );
    await pause(20);
    assert.equal(p.player.recovery.value, null, "no dialog");
    if (refused) {
      assert.equal(p.player.activation.value, "start", "the start page with Start");
      assert.equal(p.player.session.value, null, "nothing begins");
      return;
    }
    assert.equal(p.player.activation.value, null, "no start page");
    assert.equal(p.player.session.value?.connection, p.replacements[1]?.bridge, "the click's host");
    assert.deepEqual(
      clicked.ops().filter((op) => op === "start" || op === "continue"),
      ["continue"],
      "the save continued",
    );
    const { earlier } = await donorsOf(context);
    assert.deepEqual(
      json(p.player.session.value!.events.slice(0, earlier.events.length)),
      json(earlier.events),
      "the kept session goes on",
    );
    // Details list the loss, restarted by the click, and the failed attempt before it.
    assert.deepEqual(
      p.player.restartLog.value.map(({ outcome }) => outcome),
      ["restarted", "failed"],
      "Details",
    );
  });

/*
 * A Debug room's session saved at a statement stop, whose restart after a loss meets its Debug form unavailable, by its
 * manifest or by the package reader's deadline (#6393): the dialog keeps Continue, with the start page's explanation and its
 * reason in Technical details; a Continue that meets it again shows that explanation with Start, and only that Start
 * replaces the save. Reopened with the form available, the save continues at its stop.
 */
for (const cause of ["manifest", "deadline"] as const)
  for (const then of ["reopen", "Start"] as const)
    test(`a Debug session saved at a stop, its restart's Debug form unavailable by ${cause}: Continue, then ${then}`, async (context) => {
      const surface = browser(context);
      const repositories = stores();
      const original = Object.getOwnPropertyDescriptor(globalThis, "location");
      Object.defineProperty(globalThis, "location", {
        configurable: true,
        value: new URL("https://example.test/"),
      });
      context.after(() => {
        if (original) Object.defineProperty(globalThis, "location", original);
        else Reflect.deleteProperty(globalThis, "location");
      });
      // The package reader's deadline, run at once where the server never answers.
      let deadline = () => {};
      const timeout = globalThis.setTimeout;
      // EVIDENCE: fixture: the stand-in keeps setTimeout's call shape and only holds the reader's deadline for the fetch.
      context.mock.method(globalThis, "setTimeout", ((run: () => void, ms?: number) => {
        if (ms === HOST_ANSWER_WAIT_MS) deadline = run;
        return timeout(run, ms);
      }) as typeof setTimeout);
      context.mock.method(globalThis, "fetch", async (url: URL, init?: RequestInit) => {
        assert.match(url.pathname, /\/debug-manifest\.json$/);
        if (cause === "manifest")
          return Response.json({
            format: MANIFEST_FORMAT,
            version: MANIFEST_VERSION,
            reason: "No stepping support.",
          });
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(init.signal!.reason));
          queueMicrotask(deadline);
        });
      });
      // Each replacement host's read of the form, `unavailable` by the manifest or rejected at the deadline.
      const unavailable = () => {
        const read = loadGeneratedBuild("test", "debug");
        read.catch(() => {});
        return read;
      };
      const reason = cause === "manifest" ? /No stepping support\./ : /10 seconds/;
      const p = await page(context, repositories, FORMS.debug, true, FORMS.release, {
        wire: replies(),
        next: [{ debug: unavailable() }, { debug: unavailable() }],
      });
      await until(() => p.view()?.step === "offered", "the debug form", "host");
      p.debug.steps.value!.step();
      await p.player.activate();
      await until(() => place(p.view()) === "main.tease:1:1", "the first stop", "host");
      for (const line of [2, 3]) {
        p.debug.steps.value!.step();
        await until(() => place(p.view()) === `main.tease:${line}:1`, "the step", "host");
      }
      surface.hideAndShow();
      const kept = () => repositories.debugRooms.session(SCOPE);
      let saved: Awaited<ReturnType<typeof kept>> = null;
      await until(
        () => {
          void kept().then((found) => (saved = found));
          return (
            saved?.events.some((event) => JSON.stringify(event).includes("start true")) === true
          );
        },
        "the save at the stop",
        "host",
      );
      const snapshot = saved!.snapshotJson;
      const warning =
        "Debug isn't available for this Tease right now, so this session can't continue yet. Try again later, or choose {start} to start over (this replaces the kept session).";
      p.lose();
      await until(() => p.player.recovery.value !== null, "the dialog", "host");
      assert.deepEqual(p.player.recovery.value, { offer: "continue", where: "session" });
      const details = p.player.lossError.value?.message ?? "";
      assert.ok(details.startsWith(`${warning.replace("{start}", "Start")} `), "the explanation");
      assert.match(details, reason, "its reason");
      assert.ok(
        p.player.restartLog.value.some(({ outcome }) => outcome === "failed"),
        "Details",
      );
      // Exit, then a Continue that meets the form unavailable again: the explanation with Start.
      p.player.recoveryToStartPage();
      await p.player.activate();
      await until(() => p.player.activation.value === "start", "Start", "host");
      assert.equal(p.player.outdatedSession.value?.summary, warning, "the explanation with Start");
      assert.match(p.player.outdatedSession.value?.message ?? "", reason, "its reason with Start");
      assert.equal((await kept())?.snapshotJson, snapshot, "the save as it was");
      if (then === "Start") {
        await p.player.activate();
        await until(() => says(p.player).length > 0, "the new session", "host");
        surface.hideAndShow();
        let replaced = false;
        await until(
          () => {
            void kept().then(
              (found) => (replaced = found !== null && found.snapshotJson !== snapshot),
            );
            return replaced;
          },
          "the save replaced",
          "host",
        );
        return;
      }
      p.scope.stop();
      const again = await page(context, repositories, FORMS.debug, true, FORMS.release);
      assert.equal(again.player.activation.value, "continue");
      await again.player.activate();
      await until(() => place(again.view()) === "main.tease:3:1", "the stop again", "host");
      assert.deepEqual(says(again.player), ["start true"], "the session as it was");
    });

/*
 * Family C: a checked Start over an unknown result where a stage stands (rulings 44450 and 44465). Its click reads
 * again, still unknown, and discards the stage of the generation a read named, else the one its transaction finds;
 * refused, its first keep retries it for the same target, and stops on another stage.
 */
const C_STATES = ["selected", "unselectedMarked", "unselectedOverFinished"] as const;
type CState = (typeof C_STATES)[number];
const TARGETS = [
  "known",
  "learnedAtClick",
  "learnedInDiscard",
  "changedFinished",
  "changedStage",
  "unnamed",
] as const;
type Target = (typeof TARGETS)[number];
/** The discard: accepted; refused with the first keep's retry accepted; refused with the retry refused too. */
const DISCARDS = ["accepted", "retryAccepted", "retryRefused"] as const;
type Discard = (typeof DISCARDS)[number];
interface CCell {
  readonly state: CState;
  readonly target: Target;
  readonly discard: Discard;
  readonly earlier: Earlier;
}

function cReason({ state, target, discard, earlier }: CCell): string | null {
  if (state === "unselectedOverFinished" && earlier === "kept")
    return "a finished import replaced the earlier keep";
  if (target === "learnedInDiscard" && discard === "accepted")
    return "an accepted discard that reads its stage plays as `unnamed` accepted";
  return null;
}
// Written beforehand from the plan (revision 4, "Family C"), each with its product.
const C_NAMED = {
  // unselectedOverFinished × 6 targets × 3 discards × an earlier keep
  "a finished import replaced the earlier keep": 18,
  // learnedInDiscard × accepted × (selected 2, unselectedMarked 2, unselectedOverFinished 1)
  "an accepted discard that reads its stage plays as `unnamed` accepted": 5,
};
const C_CASES = 85; // 108 − 23 named
const C_CELLS: CCell[] = C_STATES.flatMap((state) =>
  TARGETS.flatMap((target) =>
    DISCARDS.flatMap((discard) => EARLIER.map((earlier) => ({ state, target, discard, earlier }))),
  ),
);
const C_PLAYED = C_CELLS.filter((cell) => cReason(cell) === null);

test("the checked Start's family has one case for each state, target, discard and earlier keep, or names why not", () => {
  const { named, left } = census(C_CELLS, cReason);
  assert.deepEqual(named, C_NAMED);
  assert.equal(left, C_CASES);
});

test("each reason of the checked Start's family fails its completeness check when it names a cell more or less", () =>
  plantedChanges(C_CELLS, cReason, C_NAMED));

/** Another tab's read of `at`: it settles the stage it finds, finished or dropped. */
async function anotherTab(context: TestContext, at: Browser) {
  const tab = await open(context, at);
  tab.scope.stop();
}

/** Stages a further import in `at`'s kept store, as another tab whose page closed before its commit. */
async function stageAnother(at: Browser, transfer: SessionTransfer) {
  await at.inner.stage(
    SCOPE,
    {
      generation: "f".repeat(32),
      planJson: "another tab's plan",
      snapshotJson: transfer.session.checkpointJson,
      eventsJson: [],
      marks: { editedWhileDebugging: null, rewoundWhileDebugging: null },
    },
    [],
  );
}

/** The page's Start begun, its first keep's capture held; gives the session's events and the keep's release. */
async function startHeld(p: Page, wire: Gate) {
  const keep = wire.hold("captureKeep");
  await p.player.activate();
  await until(() => p.player.session.value !== null, "the Start", "host");
  return { started: json(p.player.session.value!.events), keep };
}

/** Releases the first keep and waits until it published or retried, then settled; gives its store calls. */
async function firstKeep(at: Browser, keep: Promise<() => void>) {
  const mark = at.calls.length;
  (await keep)();
  await until(
    () =>
      at.calls.slice(mark).includes("kept.publish") ||
      at.calls.slice(mark).includes("kept.discardTarget"),
    "the first keep",
    "host",
  );
  await pause(30);
  return at.calls.slice(mark);
}

/** What a keep that stops on another stage must not call: no settle, discard or publish. */
const STOPPED = [
  "kept.observe",
  "kept.finish",
  "kept.drop",
  "kept.discard",
  "kept.discardAll",
  "kept.publish",
];

async function checkedStart(context: TestContext, { state, target, discard, earlier }: CCell) {
  browser(context);
  const transfer = await fileOf(context);
  const at = await browserOf(context, earlier);
  await build(context, at, state, transfer);
  const g = (await at.inner.staged(SCOPE))!.generation;
  const unnamedAtPreparation = in_(target, "learnedAtClick", "learnedInDiscard", "unnamed");
  const unnamedAtClick = in_(target, "learnedInDiscard", "unnamed");
  // The preparation's read: the head refused, which names the stage; or the record refused, which names none.
  if (unnamedAtPreparation) at.refuseObserve("recordHeader");
  else at.storage.refuseRead = (key) => key === headName;
  const wire = replies();
  const p = await open(context, at, wire);
  assert.equal(p.player.activation.value, "start", "the offer over an unknown result");
  assert.ok(unreadable(p), "the owner's words");
  const built = await at.state();
  // The click's read: still unknown, now naming the stage where only the record was refused before.
  if (!unnamedAtClick) {
    at.refuseObserve(null);
    at.storage.refuseRead = (key) => key === headName;
  }
  const first = target === "learnedInDiscard" ? "readThenRefuse" : "refuse";
  if (discard === "accepted") at.discardFaults.push(null);
  else at.discardFaults.push(first, discard === "retryAccepted" ? null : "refuse");
  // Held before its discard: the reads heal, and another tab changes the target where the case says so.
  const holding = at.arm("kept.discardTarget", 0, "before");
  const starting = startHeld(p, wire);
  const release = await holding;
  at.refuseObserve(null);
  at.storage.refuseRead = null;
  if (target === "changedFinished" || target === "changedStage") {
    await anotherTab(context, at);
    if (target === "changedStage") await stageAnother(at, transfer);
  }
  const met = await at.state();
  release();
  const { started, keep } = await starting;

  // At the Start: given up whole where the discard found its stage, else nothing discarded.
  const atStart = await at.state();
  assert.deepEqual(at.targets.slice(0, 1), [unnamedAtClick ? null : g], "the discard's target");
  const stood = !in_(target, "changedFinished", "changedStage");
  if (discard === "accepted" && stood) {
    assert.equal(atStart.session, null, "a kept session after the Start's discard");
    assert.equal(atStart.staged, null, "a stage after the Start's discard");
    assert.deepEqual(atStart.markers, [], "a marker after the Start's discard");
    assert.deepEqual(atStart.values, built.values, "the values at the Start");
  } else assert.deepEqual(atStart, met, "the stores a discard that removed nothing left");

  // The first keep: the retry, bound to the same target, before anything else; stopped on another stage.
  const calls = await firstKeep(at, keep);
  const retries = discard !== "accepted" || target === "changedStage";
  const retryTarget = target === "unnamed" ? null : g;
  assert.deepEqual(at.targets.slice(1), retries ? [retryTarget] : [], "the retry's target");
  const kept = await at.state();
  if (target !== "changedStage" && discard !== "retryRefused") {
    assert.deepEqual(eventsOf(kept), started, "the new session kept at its first keep");
    assert.equal(kept.staged, null, "a stage after the first keep");
    assert.deepEqual(kept.markers, [], "a marker after the first keep");
  } else {
    assert.deepEqual(kept, atStart, "the stores a stopped keep left");
    if (target === "changedStage")
      for (const name of STOPPED)
        assert.ok(!calls.includes(name), `the stopped keep called ${name}`);
  }
  p.scope.stop();
  at.refusing.clear();

  // Opened again with its reads working: settled, with the session kept or the state's own offer.
  const q = await open(context, at);
  const reopened = await at.state();
  assert.equal(reopened.staged, null, "a stage left on reopen");
  assert.deepEqual(reopened.markers, [], "a marker left on reopen");
  const continues =
    (target !== "changedStage" && discard !== "retryRefused") ||
    state !== "unselectedMarked" ||
    earlier === "kept";
  assert.equal(q.player.activation.value, continues ? "continue" : "start", "the offer on reopen");
  q.scope.stop();
}

for (const cell of C_PLAYED)
  test(`a checked Start over a scope ${cell.state}, its target ${cell.target}, its discard ${cell.discard}, earlier session ${cell.earlier}`, (context) =>
    checkedStart(context, cell));

/**
 * The page-memory Start beside Family C: over a durable marker it plays in page memory, gives nothing durable up, and a
 * whole-values replacement waits for a page that opens the store.
 */
for (const state of ["selected", "unselectedMarked", "finishedMarked"] as const)
  for (const earlier of EARLIER)
    test(`a Start in page memory over a scope ${state}, earlier session ${earlier}, discards nothing durable`, async (context) => {
      browser(context);
      const transfer = await fileOf(context);
      const at = await browserOf(context, earlier);
      await build(context, at, state, transfer);
      const built = await at.state();
      const wire = replies();
      const p = await open(context, at, wire, { repositories: at.fallback() });
      assert.ok(unreadable(p), "the owner's words");
      await startHeld(p, wire);
      assert.deepEqual(at.targets, [], "a discard of the durable stage");
      await assert.rejects(p.repositories.scriptStorage!.clear(), {
        name: "ImportStateUnreadable",
      });
      assert.deepEqual(await at.state(), built, "the durable stores");
      p.scope.stop();
      const q = await open(context, at);
      assert.equal(
        q.player.activation.value,
        state === "unselectedMarked" && earlier === "none" ? "start" : "continue",
        "the offer on reopen",
      );
      q.scope.stop();
    });

/**
 * The ordinary Start over a finished import (rulings 44465 and 44471): nothing is discarded before activation; its first
 * keep replaces the checkpoint, and refused, leaves it for the reload to continue (#4506).
 */
for (const state of ["finishedMarked", "finishedCurrent", "finishedCurrentMarked"] as const)
  for (const keepResult of ["accepted", "refused"] as const)
    test(`an ordinary Start over a scope ${state} discards nothing before it begins, its first keep ${keepResult}`, async (context) => {
      browser(context);
      const transfer = await fileOf(context);
      const at = await browserOf(context, "none");
      const wire = replies();
      let p: Page;
      if (state === "finishedMarked") {
        await build(context, at, state, transfer);
        at.refuseObserve("ordinaryRead");
        p = await open(context, at, wire);
      } else {
        p = await open(context, at, wire);
        if (state === "finishedCurrentMarked")
          refuseRemoveOnce(at, (key) => key.startsWith("player-storage-import:"));
        at.afterFinish(() => queueMicrotask(() => at.refuseObserve("ordinaryRead")));
        await assert.rejects(importOn(p, transfer), { message: UNREADABLE });
      }
      assert.ok(unreadable(p), "the owner's words");
      const built = await at.state();
      const { started, keep } = await startHeld(p, wire);
      assert.deepEqual(at.targets, [], "a discard before the Start");
      assert.deepEqual(await at.state(), built, "the stores at the Start");
      at.refuseObserve(null);
      if (keepResult === "refused") at.refusing.set("kept.publish", Infinity);
      await firstKeep(at, keep);
      const kept = await at.state();
      assert.equal(kept.staged, null, "a stage after the first keep");
      // The first keep reads nothing before its publish: a stale marker goes at the next complete observation.
      assert.deepEqual(kept.markers, built.markers, "the markers after the first keep");
      if (keepResult === "accepted")
        assert.deepEqual(eventsOf(kept), started, "the new session kept");
      else assert.deepEqual(kept.session, built.session, "the checkpoint the refused publish left");
      p.scope.stop();
      at.refusing.clear();
      const q = await open(context, at);
      assert.equal(q.player.activation.value, "continue", "the offer on reopen");
      assert.deepEqual((await at.state()).markers, [], "a marker after the reopen");
      q.scope.stop();
    });

// A finished import without events, its marker gone: its Continue's first keep is a first save from event 0, which
// refused leaves the import for the reload (#4506, comment 44815).
test("a Continue of a finished import without events whose first keep is refused leaves the import to continue", async (context) => {
  browser(context);
  const file = await fileOf(context);
  const at = await browserOf(context, "none");
  const first = await open(context, at);
  await importOn(first, { ...file, session: { ...file.session, events: [] } });
  first.scope.stop();
  const finished = await at.state();
  assert.equal(finished.staged, null, "a stage after the import");
  assert.deepEqual(finished.markers, [], "a marker after the import");
  const wire = replies();
  const p = await open(context, at, wire);
  assert.equal(p.player.activation.value, "continue", "the import's Continue");
  const { keep } = await startHeld(p, wire);
  at.refusing.set("kept.publish", Infinity);
  await firstKeep(at, keep);
  p.scope.stop();
  assert.deepEqual(await at.state(), finished, "the stores the refused first keep left");
  at.refusing.clear();
  const q = await open(context, at);
  assert.equal(q.player.activation.value, "continue", "the offer on reopen");
  q.scope.stop();
});

/*
 * Family D: the keep after an imported Continue (K1 to K3). From a stage, the keep finishes the import first, whatever
 * the session's history, then publishes a successor with no first-save discard; from an import another read finished,
 * it publishes the successor over the checkpoint its read found. A changed target stops it before any publish.
 */
const CONTINUED = ["fromStage", "fromFinished"] as const;
type Continued = (typeof CONTINUED)[number];
const HISTORIES = ["none", "events"] as const;
type History = (typeof HISTORIES)[number];
/** From a stage, its finish; from a finished import, the successor's base check (`accepted` or `changed`). */
const D_FINISHES = ["accepted", "refused", "changed"] as const;
type DFinish = (typeof D_FINISHES)[number];
const PUBLISHES = ["accepted", "refused", "held", "notAttempted"] as const;
type Publish = (typeof PUBLISHES)[number];
interface DCell {
  readonly continued: Continued;
  readonly history: History;
  readonly finish: DFinish;
  readonly publish: Publish;
  readonly earlier: Earlier;
}

function dReason({ continued, finish, publish, earlier }: DCell): string | null {
  if (continued === "fromFinished" && finish === "refused")
    return "an import already finished owes no finish";
  if (finish !== "accepted" && publish !== "notAttempted")
    return "a keep that stops attempts no publish";
  if (finish === "accepted" && publish === "notAttempted")
    return "a keep that goes on attempts its publish";
  if (continued === "fromFinished" && earlier === "kept")
    return "a finished import replaced the earlier keep";
  // The changed target's setup discards the scope's record before it stages another import.
  if (continued === "fromStage" && finish === "changed" && earlier === "kept")
    return "a changed stage's setup discards the earlier keep";
  return null;
}
// Written beforehand from the plan (revision 4, "Family D"), each with its product.
const D_NAMED = {
  // from a finished import × refused × 2 histories × 4 publishes × 2 earlier keeps
  "an import already finished owes no finish": 16,
  // refused or changed × the 3 attempted publishes: 24 from the stage, 12 from a finished import
  "a keep that stops attempts no publish": 36,
  // accepted × not attempted × 2 × 2 × 2
  "a keep that goes on attempts its publish": 8,
  // from a finished import × an earlier keep × the 4 cells left × 2 histories
  "a finished import replaced the earlier keep": 8,
  // from the stage × changed × not attempted × 2 histories × an earlier keep
  "a changed stage's setup discards the earlier keep": 2,
};
const D_CASES = 26; // 96 − 70 named
const D_CELLS: DCell[] = CONTINUED.flatMap((continued) =>
  HISTORIES.flatMap((history) =>
    D_FINISHES.flatMap((finish) =>
      PUBLISHES.flatMap((publish) =>
        EARLIER.map((earlier) => ({ continued, history, finish, publish, earlier })),
      ),
    ),
  ),
);
const D_PLAYED = D_CELLS.filter((cell) => dReason(cell) === null);

test("the imported Continue's keep family has one case for each continuation, history, finish, publish and earlier keep, or names why not", () => {
  const { named, left } = census(D_CELLS, dReason);
  assert.deepEqual(named, D_NAMED);
  assert.equal(left, D_CASES);
});

test("each reason of the imported Continue's keep family fails its completeness check when it names a cell more or less", () =>
  plantedChanges(D_CELLS, dReason, D_NAMED));

/** What a keep after an imported Continue must not call: a settle's read and any discard. */
const NO_FIRST_SAVE = ["kept.observe", "kept.discard", "kept.discardAll", "kept.discardTarget"];

async function importedKeep(
  context: TestContext,
  { continued, history, finish, publish, earlier }: DCell,
) {
  browser(context);
  const file = await fileOf(context);
  const transfer: SessionTransfer =
    history === "events" ? file : { ...file, session: { ...file.session, events: [] } };
  const imported = json(transfer.session.events);
  const at = await browserOf(context, earlier);
  const first = await open(context, at);
  // From a stage: every finish refused so far. From a finished import: its marker left, the head naming it.
  if (continued === "fromStage") at.refusing.set("kept.finish", Infinity);
  await importOn(first, transfer);
  first.scope.stop();
  if (continued === "fromFinished")
    at.storage.setItem(markerName(localScriptStorageGenerations(at.storage).published(SCOPE)), "1");
  const wire = replies();
  const p = await open(context, at, wire);
  assert.equal(p.player.activation.value, "continue", "the import's Continue");
  if (finish !== "refused") at.refusing.delete("kept.finish");
  const keep = wire.hold("captureKeep");
  await p.player.activate();
  await until(() => p.player.session.value !== null, "the import's Continue", "host");
  // A changed target: another import in the stage's place; another session in the finished checkpoint's.
  if (finish === "changed") {
    const { earlier: other } = await donorsOf(context);
    await at.inner.discardAll(SCOPE);
    if (continued === "fromStage") await stageAnother(at, transfer);
    else await at.inner.publish(SCOPE, other);
  }
  const met = await at.state();
  if (publish === "refused") at.refusing.set("kept.publish", 1);
  let second: Promise<void> | null = null;
  // The second tab's own calls, which are not the keep's.
  const tabCalls = [0, 0];
  if (publish === "held") {
    const reaching = at.arm("kept.publish", 0, "before");
    second = reaching.then(async (release) => {
      // A second tab's read meanwhile finds the import finished, and nothing between.
      const seen = await at.state();
      assert.equal(seen.staged, null, "the stage at the held publish");
      tabCalls[0] = at.calls.length;
      const tab = await open(context, at);
      assert.equal(tab.player.activation.value, "continue", "the second tab's offer");
      tab.scope.stop();
      tabCalls[1] = at.calls.length;
      release();
    });
  }
  const mark = at.calls.length;
  (await keep)();
  await until(
    () => at.calls.slice(mark).includes(continued === "fromStage" ? "kept.finish" : "kept.publish"),
    "the keep",
    "host",
  );
  await second;
  await pause(30);
  const calls = at.calls
    .map((name, index) => ({ name, index }))
    .filter(({ index }) => index >= mark && (index < tabCalls[0]! || index >= tabCalls[1]!))
    .map(({ name }) => name)
    .filter((name) => name.startsWith("kept.") && name !== "kept.media.add");
  // K1: the finish first, whatever the history; K2: no settle and no discard; K3: no publish where the keep stops.
  if (continued === "fromStage")
    assert.equal(calls[0], "kept.finish", "the keep's first store call");
  else assert.ok(!calls.includes("kept.finish"), "a finish of a finished import");
  for (const name of NO_FIRST_SAVE) assert.ok(!calls.includes(name), `the keep called ${name}`);
  const goesOn = finish === "accepted" || (continued === "fromFinished" && finish === "changed");
  assert.equal(
    calls.filter((name) => name === "kept.publish").length,
    goesOn ? 1 : 0,
    "the keep's publishes",
  );
  const kept = await at.state();
  if (finish === "accepted") {
    assert.equal(kept.staged, null, "a stage after the keep");
    assert.deepEqual(kept.markers, [], "a marker after the keep");
    const events = json((kept.session?.events ?? []).slice(0, transfer.session.events.length));
    assert.deepEqual(events, imported, "the session kept on from the import");
  } else assert.deepEqual(kept, met, "the stores a stopped keep left");
  p.scope.stop();
  at.refusing.clear();
  const q = await open(context, at);
  const reopened = await at.state();
  assert.equal(reopened.staged, null, "a stage left on reopen");
  assert.deepEqual(reopened.markers, [], "a marker left on reopen");
  // The changed stage took the earlier session with it, as another tab's discard does.
  const continues = !(continued === "fromStage" && finish === "changed");
  assert.equal(q.player.activation.value, continues ? "continue" : "start", "the offer on reopen");
  q.scope.stop();
}

for (const cell of D_PLAYED)
  test(`a keep after a Continue ${cell.continued}, history ${cell.history}, its finish ${cell.finish}, its publish ${cell.publish}, earlier session ${cell.earlier}`, (context) =>
    importedKeep(context, cell));

/*
 * The cuts beside the families (revision 4, "Cuts beside the families"): interleavings and counts the families' axes do
 * not cross. B1 and B2 are the browser smoke's (`tools/player-smoke/scenarios/storage.mjs`).
 */

test("a page-memory read whose marker scan ran before another tab staged and committed leaves that import's marker", async (context) => {
  browser(context);
  const transfer = await fileOf(context);
  const at = await browserOf(context, "none");
  const holding = at.arm("kept.observe", 0, "before");
  const passive = open(context, at, replies(), { repositories: at.fallback() });
  const release = await holding;
  // Another tab, durable, stages and commits; its finish refused, its stage and marker stay.
  at.refusing.set("kept.finish", Infinity);
  const other = await open(context, at);
  await importOn(other, transfer);
  other.scope.stop();
  at.refusing.delete("kept.finish");
  const committed = await at.state();
  assert.equal(committed.markers.length, 1, "the other tab's marker");
  release();
  const p = await passive;
  assert.deepEqual(
    (await at.state()).markers,
    committed.markers,
    "the marker after the passive read",
  );
  await assert.rejects(p.repositories.scriptStorage!.clear(), { name: "ImportStateUnreadable" });
  p.scope.stop();
  const q = await open(context, at);
  assert.equal(q.player.activation.value, "continue", "the import's Continue on a healthy reopen");
  assert.deepEqual(
    eventsOf(await at.state()),
    json(transfer.session.events),
    "the import finished",
  );
  q.scope.stop();
});

test("a marker whose removal was refused goes at the next complete observation", async (context) => {
  browser(context);
  const transfer = await fileOf(context);
  const at = await browserOf(context, "none");
  const p = await open(context, at);
  // Every removal refused while the import runs: its finish's and its own read's.
  at.storage.refuseRemove = (key) => key.startsWith("player-storage-import:");
  await importOn(p, transfer);
  p.scope.stop();
  at.storage.refuseRemove = null;
  assert.equal((await at.state()).markers.length, 1, "the marker its finish left");
  const q = await open(context, at);
  assert.deepEqual((await at.state()).markers, [], "the marker after the next observation");
  q.scope.stop();
});

test("a preparation pending across an explicit discard leaves a later stage and its marker", async (context) => {
  const surface = browser(context);
  failingKeptStates(context);
  const transfer = await fileOf(context);
  const at = await browserOf(context, "kept");
  const wire = replies();
  const p = await open(context, at, wire);
  await p.player.activate();
  await until(() => p.player.session.value?.state.status === "waiting", "the run", "host");
  // The Stop's discard, and a later import staged and committed by another tab, while a preparation's read is held.
  const holding = at.arm("kept.observe", 0, "before");
  const preparing = p.prepare();
  const release = await holding;
  p.player.stopUnanswered();
  await until(() => at.calls.includes("kept.discardAll"), "the discard", "host");
  at.refusing.set("kept.finish", Infinity);
  const other = await open(context, at);
  await importOn(other, transfer);
  other.scope.stop();
  at.refusing.delete("kept.finish");
  const later = await at.state();
  release();
  await preparing.catch(() => {});
  await pause(20);
  const after = await at.state();
  assert.deepEqual(after.markers, later.markers, "the later import's marker");
  assert.deepEqual(after.staged, later.staged, "the later import's stage");
  void surface;
  p.scope.stop();
});

test("a Clear held before its replacement settles the import another tab committed meanwhile", async (context) => {
  browser(context);
  const transfer = await fileOf(context);
  const at = await browserOf(context, "none");
  const p = await open(context, at);
  const holding = at.arm("kept.gate", 0, "before");
  const clearing = p.repositories.scriptStorage!.clear();
  const release = await holding;
  at.refusing.set("kept.finish", Infinity);
  const other = await open(context, at);
  await importOn(other, transfer);
  other.scope.stop();
  at.refusing.delete("kept.finish");
  release();
  await clearing;
  const after = await at.state();
  // Settled first: the import finished, its marker gone; then the values cleared.
  assert.equal(after.staged, null, "a stage after Clear");
  assert.deepEqual(after.markers, [], "a marker after Clear");
  assert.deepEqual(
    eventsOf(after),
    json(transfer.session.events),
    "the import's session after Clear",
  );
  assert.deepEqual(after.values, [], "the cleared values");
  p.scope.stop();
});

test("a second tab across another tab's finish finds the import selected or finished", async (context) => {
  browser(context);
  const transfer = await fileOf(context);
  const at = await browserOf(context, "kept");
  const p = await open(context, at);
  const reaching = at.arm("kept.finish", 0, "after");
  const importing = importOn(p, transfer);
  const release = await reaching;
  const tab = await open(context, at);
  assert.equal(tab.player.activation.value, "continue", "the second tab's offer");
  assert.deepEqual(
    eventsOf(await at.state()),
    json(transfer.session.events),
    "the import it found",
  );
  tab.scope.stop();
  release();
  await importing;
  p.scope.stop();
});

test("a page-memory Clear refuses once another tab's marker appears before its replacement", async (context) => {
  browser(context);
  const at = await browserOf(context, "none");
  const p = await open(context, at, replies(), { repositories: at.fallback() });
  const holding = at.arm("kept.gate", 0, "before");
  const clearing = p.repositories.scriptStorage!.clear();
  const release = await holding;
  at.storage.setItem(markerName("e".repeat(32)), "1");
  release();
  // The marker refuses the replacement; page memory cannot read that import to settle it.
  await assert.rejects(clearing, { name: "ImportStateUnreadable" });
  assert.deepEqual((await at.state()).values, EARLIER_VALUES, "the values a refused Clear left");
  p.scope.stop();
});

test("a finished import whose marker stayed and an ordinary keep beside a stale marker meet the same Start", async (context) => {
  browser(context);
  const transfer = await fileOf(context);
  const { earlier: other } = await donorsOf(context);
  const histories: Stored[] = [];
  for (const history of ["finished", "keptAfterDiscard"] as const) {
    const at = await browserOf(context, "none");
    const first = await open(context, at);
    at.storage.refuseRemove = (key) => key.startsWith("player-storage-import:");
    await importOn(first, transfer);
    first.scope.stop();
    at.storage.refuseRemove = null;
    if (history === "keptAfterDiscard") {
      // The import discarded and a session kept since, its marker left.
      await at.inner.discardAll(SCOPE);
      await at.inner.publish(SCOPE, other);
    }
    at.refuseObserve("ordinaryRead");
    const wire = replies();
    const p = await open(context, at, wire);
    assert.ok(unreadable(p), `the owner's words over ${history}`);
    const built = await at.state();
    await startHeld(p, wire);
    assert.deepEqual(at.targets, [], `a discard before the Start over ${history}`);
    assert.deepEqual(await at.state(), built, `the stores at the Start over ${history}`);
    histories.push(built);
    p.scope.stop();
  }
  // The stores alike in all a page can read: the head, the marker it names, a kept session and no stage.
  for (const built of histories) {
    assert.equal(built.staged, null);
    assert.deepEqual(built.markers, [built.head]);
  }
});

test("a room change while a Start's click reads, before its discard, discards nothing", async (context) => {
  browser(context);
  const transfer = await fileOf(context);
  const at = await browserOf(context, "kept");
  await build(context, at, "selected", transfer);
  at.storage.refuseRead = (key) => key === headName;
  const wire = replies();
  const p = await open(context, at, wire);
  const built = await at.state();
  const holding = at.arm("kept.observe", 0, "before");
  void p.player.activate();
  const release = await holding;
  p.debug.active.value = true;
  await pause(50);
  release();
  await pause(50);
  assert.deepEqual(at.targets, [], "a discard after the room change");
  assert.deepEqual(await at.state(), built, "the stores after the room change");
  at.storage.refuseRead = null;
  p.scope.stop();
});

test("an unmount while a preparation's restore is pending writes nothing", async (context) => {
  browser(context);
  const transfer = await fileOf(context);
  const at = await browserOf(context, "kept");
  await build(context, at, "selected", transfer);
  at.refusing.set("kept.finish", Infinity);
  const wire = replies();
  const p = await open(context, at, wire);
  at.refusing.delete("kept.finish");
  const built = await at.state();
  const holding = wire.hold("restoreKept");
  const preparing = p.prepare();
  const release = await holding;
  p.scope.stop();
  release();
  await preparing.catch(() => {});
  await pause(30);
  assert.deepEqual(await at.state(), built, "the stores after the unmount");
});

test("a read held at the end of its transaction decides by the head it read inside it", async (context) => {
  browser(context);
  const file = await fileOf(context);
  const later: SessionTransfer = { ...file, session: { ...file.session, events: [] } };
  const at = await browserOf(context, "none");
  await build(context, at, "selected", file);
  // The read observed `g` selected; meanwhile another tab finishes `g` and stages and commits `h`.
  const holding = at.arm("kept.observe", 0, "after");
  const opening = open(context, at);
  const release = await holding;
  const other = await open(context, at);
  at.refusing.set("kept.finish", Infinity);
  await importOn(other, later);
  other.scope.stop();
  at.refusing.delete("kept.finish");
  release();
  const p = await opening;
  // Its finish of `g` found another stage: read again, it offers `h`, the head's.
  assert.equal(p.player.activation.value, "continue", "the offer");
  assert.deepEqual(
    eventsOf(await at.state()),
    json(later.session.events),
    "the import it continues",
  );
  p.scope.stop();
});

test("a stage whose events are refused keeps its generation, which a Start's discard is bound to", async (context) => {
  browser(context);
  const transfer = await fileOf(context);
  const at = await browserOf(context, "none");
  await build(context, at, "selected", transfer);
  const g = (await at.inner.staged(SCOPE))!.generation;
  at.refuseObserve("stagedEvents");
  const wire = replies();
  const p = await open(context, at, wire);
  assert.ok(unreadable(p), "the owner's words");
  await startHeld(p, wire);
  assert.deepEqual(at.targets, [g], "the discard's target");
  p.scope.stop();
});

test("with no stage, a preparation and a whole-values replacement's settlement read no head", async (context) => {
  browser(context);
  const at = await browserOf(context, "kept");
  const p = await open(context, at);
  let reads = 0;
  at.storage.refuseRead = (key) => {
    if (key === headName) reads += 1;
    return false;
  };
  await p.prepare();
  await at.repositories.sessionImports.settle(SCOPE);
  assert.equal(reads, 0, "the head reads");
  at.storage.refuseRead = null;
  p.scope.stop();
});

// The ordinary writers decide in their own transaction (final review 45051, blocker 2): with no stage, a refused separate
// kept-store observation changes nothing, as on `main`; a stage they find is settled first, and a refused observation
// then writes nothing.
const ORDINARY = [false, true].flatMap((staged) =>
  [false, true].map((refused) => ({ staged, refused })),
);
const ordinaryName = ({ staged, refused }: { staged: boolean; refused: boolean }) =>
  `${staged ? "over another tab's stage" : "with no stage"}, ${refused ? "one kept read refused" : "every read healthy"}`;

for (const row of ORDINARY)
  test(`an ordinary Start's first keep ${ordinaryName(row)}`, async (context) => {
    browser(context);
    const transfer = await fileOf(context);
    const at = await browserOf(context, "none");
    const wire = replies();
    const p = await open(context, at, wire);
    const { started, keep } = await startHeld(p, wire);
    if (row.staged) await stageAnother(at, transfer);
    const before = await at.state();
    if (row.refused) at.refusing.set("kept.observe", 1);
    const mark = at.calls.length;
    (await keep)();
    const ends = row.staged && row.refused ? "kept.observe" : "kept.publish";
    await until(() => at.calls.slice(mark).includes(ends), "the first keep", "host");
    await pause(30);
    const calls = at.calls.slice(mark);
    const after = await at.state();
    p.scope.stop();
    if (!row.staged) assert.ok(!calls.includes("kept.observe"), "a separate read before the write");
    if (row.staged && row.refused) {
      assert.deepEqual(after, before, "the stores the refused settlement left");
    } else {
      assert.equal(after.staged, null, "a stage after the first keep");
      assert.deepEqual(eventsOf(after), started, "the new session kept");
    }
  });

for (const row of ORDINARY)
  test(`a saved-data import of the shown script ${ordinaryName(row)}`, async (context) => {
    browser(context);
    const transfer = await fileOf(context);
    const at = await browserOf(context, "kept");
    const p = await open(context, at);
    if (row.staged) await stageAnother(at, transfer);
    const before = await at.state();
    const review = await p.player.reviewSavedDataImport({
      scripts: [
        { scope: SCOPE, name: null, photos: [], entries: [{ key: "imported", value: 83 }] },
      ],
      images: [],
    });
    if (row.refused) at.refusing.set("kept.observe", 1);
    const mark = at.calls.length;
    const importing = p.player.importSavedData(review, new Set([SCOPE]));
    if (row.staged && row.refused)
      await assert.rejects(importing, /Not imported, and their saved data is unchanged/u);
    else await importing;
    // The import's own calls, before its end's read of the values and the kept sessions.
    const all = at.calls.slice(mark);
    assert.ok(all.includes("provider.load"), "the import's end read the values");
    const calls = all.slice(0, all.indexOf("provider.load"));
    const after = await at.state();
    p.scope.stop();
    if (!row.staged)
      assert.ok(!calls.includes("kept.observe"), "a separate read before the writes");
    if (row.staged && row.refused) {
      // The page's own read after the refusal may drop the stage the values do not select, as any preparation does.
      const { staged: _after, ...left } = after;
      const { staged: _before, ...was } = before;
      assert.deepEqual(left, was, "the stores the refused settlement left");
      if (after.staged !== null)
        assert.deepEqual(after.staged, before.staged, "the other tab's stage");
    } else {
      assert.equal(after.staged, null, "a stage after the import");
      assert.equal(after.session, null, "the kept session the import replaced");
      assert.deepEqual(after.values, [{ key: "imported", value: 83 }], "the imported values");
    }
  });

test("a saved-data import whose staged discard is refused with no stage imports nothing and settles nothing", async (context) => {
  browser(context);
  const at = await browserOf(context, "kept");
  const p = await open(context, at);
  const before = await at.state();
  const review = await p.player.reviewSavedDataImport({
    scripts: [{ scope: SCOPE, name: null, photos: [], entries: [{ key: "imported", value: 83 }] }],
    images: [],
  });
  at.refusing.set("kept.stageDiscard", 1);
  const mark = at.calls.length;
  await assert.rejects(
    p.player.importSavedData(review, new Set([SCOPE])),
    /Not imported, and their saved data is unchanged/u,
  );
  // The import's own calls, before its end's read of the values and the kept sessions.
  const all = at.calls.slice(mark);
  assert.ok(all.includes("provider.load"), "the import's end read the values");
  const calls = all.slice(0, all.indexOf("provider.load"));
  p.scope.stop();
  assert.ok(!calls.includes("kept.observe"), "a settlement after the refusal");
  assert.deepEqual(await at.state(), before, "the stores the refused stage left");
});

test("a durable read held after its record read leaves the marker of an import committed meanwhile", async (context) => {
  browser(context);
  const transfer = await fileOf(context);
  const at = await browserOf(context, "kept");
  const holding = at.arm("kept.observe", 0, "after");
  const opening = open(context, at);
  const release = await holding;
  at.refusing.set("kept.finish", Infinity);
  const other = await open(context, at);
  await importOn(other, transfer);
  other.scope.stop();
  at.refusing.delete("kept.finish");
  const committed = await at.state();
  release();
  const p = await opening;
  assert.deepEqual((await at.state()).markers, committed.markers, "the committed import's marker");
  p.scope.stop();
});

test("a refusal healed before the click offers the recovered Continue and begins nothing", async (context) => {
  browser(context);
  const transfer = await fileOf(context);
  const at = await browserOf(context, "none");
  await build(context, at, "selected", transfer);
  at.storage.refuseRead = (key) => key === headName;
  const p = await open(context, at);
  assert.equal(p.player.activation.value, "start", "the offer over an unknown result");
  at.storage.refuseRead = null;
  await p.player.activate();
  await until(() => p.player.activation.value === "continue", "the Continue offered", "host");
  assert.equal(p.player.session.value, null, "a session began");
  assert.ok(!unreadable(p), "the owner's words after the reads worked");
  p.scope.stop();
});

test("a recovery's Start over an unknown result checks first, and healed, offers the Continue instead", async (context) => {
  browser(context);
  const transfer = await fileOf(context);
  const at = await browserOf(context, "none");
  await build(context, at, "selected", transfer);
  at.storage.refuseRead = (key) => key === headName;
  const wire = replies();
  const p = await open(context, at, wire, { next: [{ wire: replies() }] });
  at.discardFaults.push("refuse", "refuse");
  await startHeld(p, wire);
  p.lose();
  await until(() => p.player.recovery.value !== null, "the recovery's offer", "host");
  assert.equal(p.player.recovery.value!.offer, "start", "the recovery's offer");
  assert.ok(unreadable(p), "the owner's words");
  at.storage.refuseRead = null;
  void p.player.activate();
  await until(() => p.player.activation.value === "continue", "the Continue offered", "host");
  assert.equal(p.player.stopped.value, false, "the recovery ended");
  assert.ok(!unreadable(p), "the owner's words after the reads worked");
  p.scope.stop();
});

test("a refused discard's retry ends with its run, and a later run's keep makes no call of it", async (context) => {
  browser(context);
  const transfer = await fileOf(context);
  // Unselected, with its marker left: once the reads heal, a preparation drops it and offers Start again.
  const at = await browserOf(context, "none");
  await build(context, at, "unselectedMarked", transfer);
  at.storage.refuseRead = (key) => key === headName;
  const wire = replies();
  const p = await open(context, at, wire);
  at.discardFaults.push("refuse");
  const { keep } = await startHeld(p, wire);
  assert.equal(at.targets.length, 1, "the Start's discard");
  // A new preparation ends the run the retry belonged to; its held capture then returns to an owner gone.
  at.storage.refuseRead = null;
  await p.prepare();
  (await keep)();
  await pause(30);
  const mark = at.calls.length;
  await p.player.activate();
  await until(
    () => at.calls.slice(mark).some((name) => name === "kept.publish" || name === "kept.finish"),
    "a later run's keep",
    "host",
  );
  await pause(30);
  assert.ok(!at.calls.slice(mark).includes("kept.discardTarget"), "a call of the old retry");
  assert.equal(at.targets.length, 1, "the discards");
  p.scope.stop();
});

test("a settlement held before it drops an unselected stage leaves the stage that replaced it", async (context) => {
  browser(context);
  const transfer = await fileOf(context);
  const at = await browserOf(context, "none");
  await build(context, at, "unselected", transfer);
  const holding = at.arm("kept.drop", 0, "before");
  const settling = at.repositories.sessionImports.settle(SCOPE);
  const release = await holding;
  await at.inner.discardAll(SCOPE);
  await stageAnother(at, transfer);
  release();
  await assert.rejects(settling, { name: "ImportStateUnreadable" });
  assert.equal(
    (await at.inner.staged(SCOPE))?.generation,
    "f".repeat(32),
    "the stage that replaced it",
  );
});

test("page memory with the marker scan refused refuses Clear and defers the photo sweep", async (context) => {
  browser(context);
  const at = await browserOf(context, "none");
  const p = await open(context, at, replies(), { repositories: at.fallback() });
  at.storage.refuseKeys = true;
  await assert.rejects(p.repositories.scriptStorage!.clear(), { name: "ImportStateUnreadable" });
  const sweep = keptPhotoReferences(at.fallback().keptSessions, at.fallback().sessionImports)!;
  await assert.rejects(sweep(SCOPE), { name: "StagedImportPending" });
  at.storage.refuseKeys = false;
  p.scope.stop();
});

/* The repairs of code round 1 of revision 4 (comment 44765), each a sequence it names; labels are in `cuts-map.txt`. */

test("a refused discard bound to a stage keeps that target when its transaction read another", async (context) => {
  browser(context);
  const transfer = await fileOf(context);
  const at = await browserOf(context, "none");
  await build(context, at, "selected", transfer);
  const original = await at.state();
  at.storage.refuseRead = (key) => key === headName;
  const wire = replies();
  const p = await open(context, at, wire);
  at.discardFaults.push("readThenRefuse");
  const reaching = at.arm("kept.discardTarget", 0, "before");
  const starting = startHeld(p, wire);
  const release = await reaching;
  at.storage.refuseRead = null;
  // Another tab finishes the stage, and another import stands in its place.
  await anotherTab(context, at);
  await build(context, at, "selected", transfer);
  const newer = await at.state();
  assert.notEqual(newer.head, original.head, "another import's generation");
  release();
  const { keep } = await starting;
  await firstKeep(at, keep);
  const after = await at.state();
  p.scope.stop();
  assert.deepEqual(
    at.targets,
    [original.head, original.head],
    "the click's and the retry's targets",
  );
  assert.deepEqual(after.staged, newer.staged, "the other import's stage");
});

test("a Start's first keep after its discard leaves an import another tab finished meanwhile", async (context) => {
  browser(context);
  const transfer = await fileOf(context);
  const at = await browserOf(context, "none");
  await build(context, at, "selected", transfer);
  at.storage.refuseRead = (key) => key === headName;
  const wire = replies();
  const p = await open(context, at, wire);
  const { keep } = await startHeld(p, wire);
  assert.equal((await at.state()).staged, null, "the Start discarded its target");
  at.storage.refuseRead = null;
  const other = await open(context, at);
  await importOn(other, transfer);
  other.scope.stop();
  const imported = await at.state();
  at.refusing.set("kept.publish", Infinity);
  const calls = await firstKeep(at, keep);
  const after = await at.state();
  p.scope.stop();
  assert.ok(!calls.includes("kept.discard"), "the first keep's discard");
  assert.deepEqual(after, imported, "the stores the other tab's import left");
});

test("a Start whose click the host loss interrupted checks first at the recovery's click", async (context) => {
  browser(context);
  const transfer = await fileOf(context);
  const at = await browserOf(context, "none");
  await build(context, at, "selected", transfer);
  at.storage.refuseRead = (key) => key === headName;
  const wire = replies();
  const p = await open(context, at, wire, { next: [{ wire: replies() }] });
  assert.ok(unreadable(p), "the owner's words");
  const loading = at.arm("provider.load", 0, "before");
  const clicking = p.player.activate();
  const release = await loading;
  p.lose();
  await until(() => p.player.recovery.value?.offer === "start", "the recovery's Start", "host");
  at.storage.refuseRead = null;
  release();
  await clicking;
  await p.player.activate();
  const offered = p.player.activation.value;
  const shown = p.player.session.value;
  p.scope.stop();
  // Healed, the check finds the import selected: its Continue is offered, and nothing begins.
  assert.equal(offered, "continue", "the offer after the check");
  assert.equal(shown, null, "a session begun");
});

test("a later page whose drop finds its stage selected meanwhile offers the import's Continue", async (context) => {
  browser(context);
  const transfer = await fileOf(context);
  const at = await browserOf(context, "kept");
  const owner = await open(context, at);
  const gate = at.arm("kept.gate", 0, "before");
  const importing = importOn(owner, transfer);
  const commit = await gate;
  const dropping = at.arm("kept.drop", 0, "before");
  const wire = replies();
  const opening = open(context, at, wire);
  const drop = await dropping;
  at.refusing.set("kept.finish", Infinity);
  commit();
  await importing;
  at.refusing.delete("kept.finish");
  const released = wire.posts.length;
  // The earlier session it restored before the drop is released in the host by the time the read again begins.
  const rereading = at.arm("kept.observe", 0, "before");
  drop();
  const reread = await rereading;
  const releases = wire.ops(released).filter((op) => op === "release").length;
  reread();
  const page = await opening;
  await page.player.activate();
  const events = json(
    (page.player.session.value?.events ?? []).slice(0, transfer.session.events.length),
  );
  page.scope.stop();
  owner.scope.stop();
  // The Continue goes on from the import's events.
  assert.deepEqual(events, json(transfer.session.events), "the Continue's session");
  assert.equal(releases, 1, "the abandoned restore's release");
});

test("a Start's scope-wide discard removes the marker of the stage it removed", async (context) => {
  browser(context);
  const transfer = await fileOf(context);
  const at = await browserOf(context, "none");
  await build(context, at, "selected", transfer);
  at.refuseObserve("recordHeader");
  const wire = replies();
  const p = await open(context, at, wire);
  const reaching = at.arm("kept.discardTarget", 0, "before");
  const starting = startHeld(p, wire);
  const release = await reaching;
  at.refuseObserve(null);
  await anotherTab(context, at);
  await build(context, at, "selected", transfer);
  const replaced = await at.state();
  assert.deepEqual(replaced.markers, [replaced.staged!.generation], "the other import's marker");
  release();
  await starting;
  const after = await at.state();
  const cleared = await at
    .fallback()
    .scriptStorage.clear()
    .then(
      () => true,
      () => false,
    );
  p.scope.stop();
  assert.deepEqual(
    { targets: at.targets, staged: after.staged, markers: after.markers, cleared },
    { targets: [null], staged: null, markers: [], cleared: true },
  );
});

test("the click after this page's import finished binds its discard to a stage another tab staged since", async (context) => {
  browser(context);
  const transfer = await fileOf(context);
  const at = await browserOf(context, "none");
  const wire = replies();
  const p = await open(context, at, wire);
  at.afterFinish(() => queueMicrotask(() => at.refuseObserve("ordinaryRead")));
  await assert.rejects(importOn(p, transfer), { message: UNREADABLE });
  assert.deepEqual((await at.state()).markers, [], "the finished import's marker");
  at.refuseObserve(null);
  const other = await open(context, at);
  const gate = at.arm("kept.gate", 0, "before");
  const importing = importOn(other, transfer).catch(() => {});
  const release = await gate;
  const { staged } = await at.state();
  at.refuseObserve("ordinaryRead");
  await startHeld(p, wire);
  const targets = [...at.targets];
  p.scope.stop();
  other.scope.stop();
  release();
  await importing;
  // This page's commit is evidence of an import beyond the stage, so its result is unknown and the stage is the target.
  assert.deepEqual(targets, [staged!.generation], "the click's target");
});

/*
 * A click the host's loss interrupts issues no store call through its check after the loss (#4261; a write already
 * admitted completes, #4524), played at the last wait before each write the check can make: `restore`, the restore's
 * reply held and lost; `answered`, the host lost as it answers; `observe`, lost as the click's read returns. `refused`:
 * the read the preparation finds refused, the values' head or the record's header.
 */
const INTERRUPTED = [
  {
    state: "selected",
    earlier: "none",
    refused: "head",
    heal: true,
    at: "restore",
    writes: "the discard",
    recovery: false,
  },
  {
    state: "selected",
    earlier: "none",
    refused: "head",
    heal: true,
    at: "restore",
    writes: "the discard",
    recovery: true,
  },
  {
    state: "selected",
    earlier: "none",
    refused: "head",
    heal: false,
    at: "observe",
    writes: "the discard",
    recovery: false,
  },
  {
    state: "selected",
    earlier: "none",
    refused: "head",
    heal: true,
    at: "answered",
    writes: "the finish",
    recovery: false,
  },
  {
    state: "unselected",
    earlier: "kept",
    refused: "head",
    heal: true,
    at: "answered",
    writes: "the drop",
    recovery: false,
  },
  {
    state: "unselected",
    earlier: "none",
    refused: "head",
    heal: true,
    at: "observe",
    writes: "the drop",
    recovery: false,
  },
  {
    state: "finishedMarked",
    earlier: "none",
    refused: "record",
    heal: true,
    at: "observe",
    writes: "the marker's retirement",
    recovery: false,
  },
] as const;
const CHECK_WRITES = [
  "kept.discardTarget",
  "kept.drop",
  "kept.finish",
  "kept.publish",
  "kept.discard",
];

for (const row of INTERRUPTED)
  test(`a ${row.recovery ? "recovery's " : ""}checked Start the host loss interrupts before ${row.writes} over a scope ${row.state} writes nothing`, async (context) => {
    browser(context);
    const transfer = await fileOf(context);
    const at = await browserOf(context, row.earlier);
    await build(context, at, row.state, transfer);
    at.refusing.set("kept.finish", Infinity);
    const before = await at.state();
    const refuse = (on: boolean) => {
      if (row.refused === "record") at.refuseObserve(on ? "recordHeader" : null);
      else at.storage.refuseRead = on ? (key) => key === headName : null;
    };
    refuse(true);
    const wire = replies();
    const fresh = replies();
    const p = await open(context, at, wire, { next: [{ wire: fresh }] });
    assert.ok(unreadable(p), "the owner's words");
    if (row.recovery) {
      // A first click lost while its values load: the recovery offers Start, with the check.
      const loading = at.arm("provider.load", 0, "before");
      const clicking = p.player.activate();
      const release = await loading;
      p.lose();
      release();
      await clicking;
      assert.equal(p.player.recovery.value?.offer, "start", "the recovery's Start");
    }
    if (row.heal) refuse(false);
    at.refusing.delete("kept.finish");
    const host = row.recovery ? fresh : wire;
    const lose = () => (row.recovery ? p.replacements[0]!.lose() : p.lose());
    const held =
      row.at === "observe" ? at.arm("kept.observe", 0, "after") : host.hold("restoreKept");
    const mark = at.calls.length;
    const clicking = p.player.activate();
    const release = await held;
    if (row.at === "answered") {
      release();
      lose();
    } else {
      lose();
      release();
    }
    await clicking;
    await pause(30);
    const calls = at.calls.slice(mark);
    const after = await at.state();
    const began = p.player.session.value !== null;
    p.scope.stop();
    refuse(false);
    for (const name of CHECK_WRITES)
      assert.ok(!calls.includes(name), `the interrupted click called ${name}`);
    assert.deepEqual(after, before, "the stores the interrupted click left");
    assert.equal(began, false, "a session begun");
  });

test("a Start's later keep after a refused publish still publishes over the empty record its retry left", async (context) => {
  const surface = browser(context);
  const transfer = await fileOf(context);
  const at = await browserOf(context, "none");
  await build(context, at, "selected", transfer);
  at.storage.refuseRead = (key) => key === headName;
  at.discardFaults.push("refuse");
  const wire = replies();
  const p = await open(context, at, wire);
  const { keep } = await startHeld(p, wire);
  at.refusing.set("kept.publish", Infinity);
  const first = await firstKeep(at, keep);
  assert.ok(first.includes("kept.discardTarget"), "the first keep's retry");
  assert.equal((await at.state()).staged, null, "a stage after the retry");
  at.storage.refuseRead = null;
  const other = await open(context, at);
  await importOn(other, transfer);
  other.scope.stop();
  const imported = await at.state();
  at.refusing.delete("kept.publish");
  const mark = at.calls.length;
  surface.hideAndShow();
  await until(() => at.calls.slice(mark).includes("kept.publish"), "the later keep", "host");
  await pause(30);
  const after = await at.state();
  const calls = at.calls.slice(mark);
  p.scope.stop();
  assert.ok(!calls.includes("kept.discard"), "the later keep's discard");
  assert.deepEqual(after, imported, "the stores the other tab's import left");
});

test("a Start's refused retry keeps its target through a later keep", async (context) => {
  const surface = browser(context);
  const transfer = await fileOf(context);
  const at = await browserOf(context, "none");
  await build(context, at, "selected", transfer);
  const original = await at.state();
  at.storage.refuseRead = (key) => key === headName;
  // The click's discard refused before its read, the retry's after it read another tab's stage.
  at.discardFaults.push("refuse", "readThenRefuse");
  const wire = replies();
  const p = await open(context, at, wire);
  const { keep } = await startHeld(p, wire);
  at.storage.refuseRead = null;
  await anotherTab(context, at);
  await build(context, at, "selected", transfer);
  const newer = await at.state();
  assert.notEqual(newer.head, original.head, "another import's generation");
  await firstKeep(at, keep);
  surface.hideAndShow();
  await until(() => at.targets.length === 3, "the later keep", "host");
  await pause(30);
  const after = await at.state();
  p.scope.stop();
  assert.deepEqual(
    at.targets,
    [original.head, original.head, original.head],
    "the discards' targets",
  );
  assert.deepEqual(after, newer, "the other import's stores");
});

test("a later page with no earlier session whose drop finds its stage selected meanwhile offers the import's Continue", async (context) => {
  browser(context);
  const transfer = await fileOf(context);
  const at = await browserOf(context, "none");
  const owner = await open(context, at);
  const gate = at.arm("kept.gate", 0, "before");
  const importing = importOn(owner, transfer);
  const commit = await gate;
  const dropping = at.arm("kept.drop", 0, "before");
  const opening = open(context, at);
  const drop = await dropping;
  commit();
  await importing;
  drop();
  const page = await opening;
  const offered = page.player.activation.value;
  await page.player.activate();
  const events = json(
    (page.player.session.value?.events ?? []).slice(0, transfer.session.events.length),
  );
  page.scope.stop();
  owner.scope.stop();
  assert.equal(offered, "continue", "the offer after the read again");
  assert.deepEqual(events, json(transfer.session.events), "the Continue's session");
});
