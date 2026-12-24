import assert from "node:assert/strict";
import type { TestContext } from "node:test";

import {
  DiscardRefused,
  keptSession,
  memoryKeptRoomStore,
  memoryKeptSessionStore,
  type KeptImportStore,
  type KeptRead,
  type KeptSessionStore,
  type KeptSessionUpdate,
  type ObservePlan,
} from "../../../player/persistence/kept-sessions.js";
import {
  createLocalScriptStorage,
  localScriptStorageGenerations,
  type ScriptStorageProvider,
} from "../../../player/persistence/script-storage.js";
import type { SessionTransfer } from "../../../player/persistence/session-transfer.js";
import { serializeValidatedRuntimeJson } from "../../../src/runtime/snapshot/checkpoint-json.js";
import {
  browser,
  FORMS,
  page,
  replies,
  SCOPE,
  type Gate,
  type Page,
  type PageOptions,
} from "./debug-steps-page.js";
import { importStorage, MemoryStorage } from "./import-storage.js";
import { until } from "./worker-topology.js";

/*
 * One browser's stores for the session import families (#4261), the file's session and an earlier kept one, and the
 * page and request helpers the families share.
 */

export const GUARD = "A session can't be imported right now. Try again in a moment.";
export const READ = "This browser's saved data can't be read, so nothing can be imported.";
export const NOTHING =
  "Nothing was imported: this browser could not save the session's data, for example because storage is full.";
export const LOST =
  "The session read for this import was lost with the engine's connection. Read the file again.";
export const UNREADABLE =
  "Session imported, but this browser can't open it right now. Reload the page to continue. Start begins a new session with its saved data instead.";

/** A store call is held before it runs or after it took effect; a host request once it reached the host. */
export type Position = "before" | "after" | "reply";
/** A refusal inside the kept store's observation: of its record, of a stage's events, or of the ordinary session. */
export type ObserveFault = "recordHeader" | "stagedEvents" | "ordinaryRead";

const REFUSED: KeptRead = { record: "refused", stage: "refused", session: "refused" };
const quota = () => new DOMException("The storage is full.", "QuotaExceededError");

/**
 * One browser: its local storage, a durable kept store in memory, and the calls of both a case can hold or refuse; and
 * `fallback`, the same browser's page-memory stores, whose calls it records alike.
 */
export function storesOf() {
  const storage = new MemoryStorage();
  const inner: KeptSessionStore & KeptImportStore = { ...memoryKeptSessionStore(), durable: true };
  const calls: string[] = [];
  // The targets of Start's discards, in order.
  const targets: (string | null)[] = [];
  // How each next Start's discard is refused, in order: before it reads the record, or once it read its stage.
  const discardFaults: ("refuse" | "readThenRefuse" | null)[] = [];
  // Calls refused each time, by name, with how many more times (`Infinity`: until removed).
  const refusing = new Map<string, number>();
  // Called once after the first finish settled, whatever its result: a case's refusal that begins after an import's.
  let afterFinish: (() => void) | null = null;
  let observeFault: ObserveFault | null = null;
  let armed: { name: string; skip: number; position: Position | "refuse" } | null = null;
  let reached = Promise.withResolvers<void>();
  let gate = Promise.withResolvers<void>();
  const run = async <T>(name: string, effect: () => Promise<T>): Promise<T> => {
    calls.push(name);
    const times = refusing.get(name) ?? 0;
    if (times > 0) {
      refusing.set(name, times - 1);
      throw quota();
    }
    if (armed === null || armed.name !== name) return effect();
    if (armed.skip > 0) {
      armed.skip -= 1;
      return effect();
    }
    const { position } = armed;
    armed = null;
    if (position === "refuse") {
      reached.resolve();
      throw quota();
    }
    if (position === "before") {
      reached.resolve();
      await gate.promise;
      return effect();
    }
    const result = await effect();
    reached.resolve();
    await gate.promise;
    return result;
  };
  /** `store`'s observation with the case's fault: each step from the refused one on is refused, as a transaction's. */
  const observed = async (
    store: KeptImportStore,
    scope: string,
    plan: (header: Parameters<Parameters<KeptImportStore["observe"]>[1]>[0]) => ObservePlan,
  ): Promise<KeptRead> => {
    if (observeFault === "recordHeader") return REFUSED;
    let wants: ObservePlan = { stage: false, session: false };
    const read = await store.observe(scope, (header) => (wants = plan(header)));
    if (observeFault === "stagedEvents" && wants.stage && read.stage !== null)
      return { ...read, stage: "refused", session: wants.session ? "refused" : "unread" };
    if (observeFault === "ordinaryRead" && wants.session) return { ...read, session: "refused" };
    return read;
  };
  const wrap = (store: KeptSessionStore & KeptImportStore): KeptSessionStore & KeptImportStore => ({
    ...store,
    session: (scope) => run("kept.session", () => store.session(scope)),
    staged: (scope) => run("kept.staged", () => store.staged(scope)),
    observe: (scope, plan) =>
      run("kept.observe", () => observed(store, scope, plan)).catch((error: unknown) => {
        if (error instanceof DOMException) return REFUSED;
        throw error;
      }),
    stage: (scope, update, photos) => run("kept.stage", () => store.stage(scope, update, photos)),
    stageDiscard: (scope, generation) =>
      run("kept.stageDiscard", () => store.stageDiscard(scope, generation)),
    gate: (scope, generation, apply) =>
      run("kept.gate", () => store.gate(scope, generation, apply)),
    finish: (scope, generation, selected, finished) => {
      const result = run("kept.finish", () => store.finish(scope, generation, selected, finished));
      const after = afterFinish;
      afterFinish = null;
      if (after !== null) void result.then(after, after);
      return result;
    },
    drop: (scope, generation, selected) =>
      run("kept.drop", () => store.drop(scope, generation, selected)),
    discardAll: (scope) => run("kept.discardAll", () => store.discardAll(scope)),
    discardTarget: (scope, generation) => {
      targets.push(generation);
      return run("kept.discardTarget", async () => {
        const fault = discardFaults.shift() ?? null;
        if (fault === "refuse") throw quota();
        if (fault === "readThenRefuse") {
          const staged = await store.staged(scope);
          throw new DiscardRefused(
            typeof staged?.generation === "string" ? staged.generation : null,
          );
        }
        return store.discardTarget(scope, generation);
      });
    },
    discard: (scope) => run("kept.discard", () => store.discard(scope)),
    publish: (scope, update, base) => run("kept.publish", () => store.publish(scope, update, base)),
  });
  const kept = wrap(inner);
  const own = importStorage(SCOPE, kept, storage);
  const scriptStorage: ScriptStorageProvider = {
    ...own.provider,
    load: () => run("provider.load", () => own.provider.load()),
  };
  const memory = memoryKeptSessionStore();
  const memoryKept = wrap(memory);
  const over = importStorage(SCOPE, memoryKept, storage);
  const generations = localScriptStorageGenerations(storage);
  return {
    storage,
    inner,
    calls,
    targets,
    discardFaults,
    refusing,
    repositories: {
      scriptStorage,
      keptSessions: kept,
      sessionImports: own.sessionImports,
      debugRooms: memoryKeptRoomStore(),
    },
    /** The page-memory kept store `fallback` gives, as stored. */
    memory,
    /** The same browser with its kept sessions' database unopenable: a page-memory store over the same local storage. */
    fallback() {
      return {
        scriptStorage: {
          ...over.provider,
          load: () => run("provider.load", () => over.provider.load()),
        },
        keptSessions: memoryKept,
        sessionImports: over.sessionImports,
        debugRooms: memoryKeptRoomStore(),
      };
    },
    /** Refuses `fault`'s step of every observation from now on; `null` ends it. */
    refuseObserve(fault: ObserveFault | null) {
      observeFault = fault;
    },
    /** Runs `then` once the next finish settled. */
    afterFinish(then: () => void) {
      afterFinish = then;
    },
    /** Holds or refuses the store call `name`'s occurrence after `skip`; resolves with its release once it is reached. */
    arm(name: string, skip: number, position: Position | "refuse") {
      armed = { name, skip, position };
      reached = Promise.withResolvers<void>();
      gate = Promise.withResolvers<void>();
      const release = gate.resolve;
      return reached.promise.then(() => release);
    },
    /**
     * The scope's data as stored: values through a fresh provider, the head, the raw records and the markers, each read
     * synchronously within the call, as the stores in memory read them.
     */
    async state(store: KeptSessionStore & KeptImportStore = inner) {
      // As stored, whatever a case refuses the page's reads of the local storage.
      const { refuseRead, refuseKeys } = storage;
      storage.refuseRead = null;
      storage.refuseKeys = false;
      let reads;
      try {
        const head = generations.published(SCOPE);
        const markers = generations.markers(SCOPE);
        reads = { head, markers, loading: createLocalScriptStorage(storage, SCOPE).load() };
      } finally {
        storage.refuseRead = refuseRead;
        storage.refuseKeys = refuseKeys;
      }
      const { head, markers, loading } = reads;
      const [values, session, staged] = await Promise.all([
        loading,
        store.session(SCOPE),
        store.staged(SCOPE),
      ]);
      return { values, head, session, staged, markers };
    },
  };
}
export type Browser = ReturnType<typeof storesOf>;
export type Stored = Awaited<ReturnType<Browser["state"]>>;

let donors: Promise<{
  readonly transfer: SessionTransfer;
  readonly earlier: KeptSessionUpdate;
}> | null = null;
/**
 * The file's session, a debug room's two statements after its first stop, exported as
 * `player-debug-held-replies.test.ts` does, and a session another run kept in the normal room, waiting: two different
 * sessions of the script.
 */
export function donorsOf(context: TestContext) {
  donors ??= (async () => {
    const surface = browser(context);
    const debugStores = storesOf();
    const donor = await page(context, debugStores.repositories, FORMS.debug, true);
    await until(() => donor.view()?.step === "offered", "the debug form", "host");
    donor.debug.steps.value!.step();
    await donor.player.activate();
    await until(() => donor.player.session.value?.facts.steps?.stop != null, "the stop", "host");
    // Two statements on, at a later stop: the file's session has events of its own (a button and a message).
    for (let statement = 0; statement < 2; statement += 1) {
      const before = donor.player.session.value!.events.length;
      await until(() => donor.view()?.step === "offered", "the next step", "host");
      donor.debug.steps.value!.step();
      await until(
        () =>
          (donor.player.session.value?.events.length ?? 0) > before &&
          donor.player.session.value?.facts.steps?.stop != null,
        "the next stop",
        "host",
      );
    }
    const shown = donor.player.session.value!;
    const capture = await donor.bridge.read(shown, "captureCheckpoint");
    donor.scope.stop();
    const normal = storesOf();
    const runner = await page(context, normal.repositories, FORMS.debug, false, FORMS.release, {
      room: "normal",
    });
    await runner.player.activate();
    await until(() => runner.player.session.value?.state.status === "waiting", "the run", "host");
    surface.hideAndShow();
    let stored: Stored["session"] = null;
    await until(
      () => {
        void normal.inner.session(SCOPE).then((session) => void (stored = session));
        return stored !== null;
      },
      "the run kept",
      "host",
    );
    runner.scope.stop();
    const kept = keptSession(stored!);
    assert.ok(kept !== null, "the run kept a session the store admits");
    const { events } = kept;
    return {
      transfer: {
        scope: SCOPE,
        release: null,
        name: null,
        session: {
          checkpointJson: capture.checkpointJson,
          events: shown.events.slice(0, capture.eventsThrough),
        },
        entries: [],
        media: [],
      },
      earlier: {
        planJson: kept.planJson,
        snapshotJson: kept.snapshotJson,
        eventsFrom: 0,
        events,
        eventsJson: events.map((event) => serializeValidatedRuntimeJson(event)),
        marks: kept.marks,
      },
    };
  })();
  return donors;
}

/** A page of the normal room on `at`'s stores (or `repositories`), its Start or Continue prepared. */
export const open = (
  context: TestContext,
  at: Browser,
  wire: Gate = replies(),
  {
    repositories = at.repositories,
    beforePrepare,
    next,
  }: {
    readonly repositories?: Omit<Browser["repositories"], "sessionImports"> &
      Partial<Pick<Browser["repositories"], "sessionImports">>;
    readonly beforePrepare?: (bridge: Page["bridge"]) => void;
    readonly next?: PageOptions["next"];
  } = {},
): Promise<Page> =>
  page(context, repositories, FORMS.debug, false, FORMS.release, {
    wire,
    room: "normal",
    recovers: true,
    ...(beforePrepare === undefined ? {} : { beforePrepare }),
    ...(next === undefined ? {} : { next }),
  });

/**
 * Fails the next `times` requests `op` of `bridge`'s page to its host, as replies lost on the way are; `heal` ends the
 * failures.
 */
export function refuseRequest(context: TestContext, bridge: Page["bridge"], op: string, times = 1) {
  const request = bridge.client.request.bind(bridge.client);
  let left = times;
  context.mock.method(bridge.client, "request", (...args: Parameters<typeof request>) => {
    if (left > 0 && args[0] === op) {
      left -= 1;
      return Promise.reject(new Error("The request failed."));
    }
    return request(...args);
  });
  return { heal: () => void (left = 0) };
}

/** Makes `bridge`'s host answer each kept session's restore that the plan is another, until `heal`. */
export function rejectRestore(context: TestContext, bridge: Page["bridge"]) {
  const restore = bridge.restoreKept.bind(bridge);
  let rejecting = true;
  context.mock.method(bridge, "restoreKept", (...args: Parameters<typeof restore>) =>
    rejecting ? Promise.resolve("otherPlan" as const) : restore(...args),
  );
  return { heal: () => void (rejecting = false) };
}

/** How a settled promise came out, read without waiting for one that never settles. */
export function watched(promise: Promise<void>) {
  let result: { readonly error: unknown } | "resolved" | null = null;
  promise.then(
    () => void (result = "resolved"),
    (error: unknown) => void (result = { error }),
  );
  return () => result;
}

export const exact = (text: string) =>
  new RegExp(`^${text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")}$`, "u");
/** `value` as JSON reads it back, to compare events and states whatever object their fields came from. */
export const json = (value: unknown): object | null => JSON.parse(JSON.stringify(value));
export const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : String(error);
/** The events of the stored session, as JSON reads them back, or `null`. */
export const eventsOf = (state: Stored) => json(state.session?.events ?? null);

/** The kept session or stage is the file's: its checkpoint's state and its events, as the engine read them. */
export function assertImported(
  session: unknown,
  imported: { readonly events: readonly unknown[]; readonly checkpointJson: string },
) {
  assert.ok(
    session !== null &&
      typeof session === "object" &&
      "events" in session &&
      "snapshotJson" in session &&
      typeof session.snapshotJson === "string",
    "no session kept",
  );
  assert.deepEqual(
    JSON.parse(session.snapshotJson).state,
    JSON.parse(imported.checkpointJson).state,
    "the imported session's state",
  );
  assert.deepEqual(json(session.events), json(imported.events), "the imported session's events");
}

export const markerName = (generation: unknown) =>
  "player-storage-import:" + JSON.stringify([SCOPE, generation]);
export const headName = "player-storage-head:" + JSON.stringify(SCOPE);

/** Whether the page shows the owner's words over an unknown result. */
export const unreadable = (p: Page) =>
  p.player.notices.value.some((notice) => notice.message === UNREADABLE);

/** Counts each reason `reasonOf` names over `cells`, and how many cells it leaves. */
export function census<T>(cells: readonly T[], reasonOf: (cell: T) => string | null) {
  const named: Record<string, number> = {};
  let left = 0;
  for (const cell of cells) {
    const reason = reasonOf(cell);
    if (reason === null) left += 1;
    else named[reason] = (named[reason] ?? 0) + 1;
  }
  return { named, left };
}

/** Each reason, widened by one free cell and narrowed by one of its own, fails the completeness check. */
export function plantedChanges<T>(
  cells: readonly T[],
  reasonOf: (cell: T) => string | null,
  named: Readonly<Record<string, number>>,
) {
  const free = cells.find((each) => reasonOf(each) === null)!;
  for (const reason of Object.keys(named)) {
    const own = cells.find((each) => reasonOf(each) === reason)!;
    const widened = census(cells, (each) => (each === free ? reason : reasonOf(each)));
    const narrowed = census(cells, (each) => (each === own ? null : reasonOf(each)));
    assert.throws(() => assert.deepEqual(widened.named, named), `${reason} widened`);
    assert.throws(() => assert.deepEqual(narrowed.named, named), `${reason} narrowed`);
  }
}
