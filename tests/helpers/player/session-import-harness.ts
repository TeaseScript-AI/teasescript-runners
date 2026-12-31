import assert from "node:assert/strict";
import type { TestContext } from "node:test";

import {
  keptSession,
  memoryKeptRoomStore,
  memoryKeptSessionStore,
  type KeptSessionUpdate,
  type SavedDataStore,
} from "../../../player/persistence/kept-sessions.js";
import {
  storedText,
  type ScriptStorageProvider,
} from "../../../player/persistence/script-storage.js";
import type { SessionTransfer } from "../../../player/persistence/session-transfer.js";
import type { RuntimeScriptStorageEntrySnapshot } from "../../../src/index.js";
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
import { importStorage } from "./import-storage.js";
import { until } from "./worker-topology.js";

/*
 * One browser's stores for the import tests, the file's session and an earlier kept one, and the page and request
 * helpers those tests share.
 */

/** A store call is held before it runs or after it took effect, or refused. */
type Position = "before" | "after" | "refuse";

/** One browser: its saved values and kept sessions in memory, and their calls, which a case can hold or refuse. */
export function storesOf() {
  const inner = memoryKeptSessionStore();
  let armed: { name: string; position: Position } | null = null;
  let reached = Promise.withResolvers<void>();
  let gate = Promise.withResolvers<void>();
  const run = async <T>(name: string, effect: () => Promise<T>): Promise<T> => {
    if (armed?.name !== name) return effect();
    const { position } = armed;
    armed = null;
    if (position === "refuse") throw new DOMException("The storage is full.", "QuotaExceededError");
    const result = position === "after" ? await effect() : null;
    reached.resolve();
    await gate.promise;
    return result ?? effect();
  };
  const kept: SavedDataStore = {
    ...inner,
    session: (scope) => run("session", () => inner.session(scope)),
    // Its result is nothing, so a call held after its effect gives a value of its own.
    replaceScope: async (...given) =>
      void (await run("replaceScope", async () => (await inner.replaceScope(...given), true))),
  };
  const own = importStorage(SCOPE, kept);
  const scriptStorage: ScriptStorageProvider = {
    ...own.provider,
    load: () => run("load", () => own.provider.load()),
  };
  return {
    inner,
    repositories: {
      scriptStorage,
      keptSessions: kept,
      sessionImports: own.sessionImports,
      debugRooms: memoryKeptRoomStore(),
    },
    /** Holds or refuses the next store call `name`; resolves with its release once it is reached. */
    arm(name: "session" | "replaceScope" | "load", position: Position) {
      armed = { name, position };
      reached = Promise.withResolvers<void>();
      gate = Promise.withResolvers<void>();
      const release = gate.resolve;
      return reached.promise.then(() => release);
    },
    /** The scope's saved values and kept session as stored. */
    state: async () => ({
      values: await inner.values(SCOPE).load(),
      session: await inner.session(SCOPE),
    }),
  };
}
export type Browser = ReturnType<typeof storesOf>;
type EarlierSession = Omit<Extract<KeptSessionUpdate, { readonly replaces?: undefined }>, "values">;

/** Keeps `earlier` of `donorsOf` in `at`, holding `entries`, the values its run would have saved. */
export const keepEarlier = (
  at: Browser,
  earlier: EarlierSession,
  entries: readonly RuntimeScriptStorageEntrySnapshot[],
) =>
  at.inner.publish(SCOPE, {
    ...earlier,
    values: {
      rows: entries.map(({ key, value }) => [key, storedText(value)] as const),
      changed: entries.map(({ key }) => key),
      at: at.inner.placeSeen(SCOPE),
    },
  });

let donors: Promise<{
  readonly transfer: SessionTransfer;
  readonly earlier: EarlierSession;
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
    let stored: Awaited<ReturnType<Browser["state"]>>["session"] = null;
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
    readonly repositories?: Browser["repositories"];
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

/** Fails the next `times` requests `op` of `bridge`'s page to its host, as replies lost on the way are. */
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
}

/** Makes `bridge`'s host answer each kept session's restore that the plan is another. */
export function rejectRestore(context: TestContext, bridge: Page["bridge"]) {
  context.mock.method(bridge, "restoreKept", () => Promise.resolve("otherPlan" as const));
}

/** `value` as JSON reads it back, to compare events and states whatever object their fields came from. */
export const json = (value: unknown): object | null => JSON.parse(JSON.stringify(value));
