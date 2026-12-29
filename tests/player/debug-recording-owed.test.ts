import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";

import {
  markRecordings,
  settleOwed,
} from "../../player/persistence/debug-recording/owed-deletion.js";
import { PageRecorder } from "../../player/persistence/debug-recording/page-recorder.js";
import type { RecordingEnvironment } from "../../player/persistence/debug-recording/recording-database.js";

// A hosted Clear's owed deletion (`owed-deletion.ts`; 78857 on #5800, 79223 F1): the recordings marked at the Clear and
// nothing else, done once none of them is left, each Clear's apart.
const SCRIPT = `teasescript-recording-${"a".repeat(32)}-`;
const OTHER = `teasescript-recording-${"b".repeat(32)}-1`;

/**
 * A browser's recordings, each a head store of rows by key, `held` naming those a page holds; `listing` says whether
 * it lists them.
 */
function browser(names: readonly string[], listing: "ok" | "fails" = "ok") {
  const recordings = new Map(names.map((name) => [name, new Map<string, unknown>()]));
  const held = new Set<string>();
  const opening = (name: string) => {
    // EVIDENCE: fixture: the open request as `inRecordingHead` reads it; the case fires its events.
    const request = {} as IDBOpenDBRequest;
    const define = (key: string, value: unknown) => Object.defineProperty(request, key, { value });
    queueMicrotask(() => {
      const rows = recordings.get(name);
      if (rows === undefined) {
        // No such database: the upgrade is aborted, and the opening fails.
        define("transaction", { abort: () => {} });
        // EVIDENCE: fixture: the handler reads no field of its event.
        request.onupgradeneeded?.call(request, new Event("upgradeneeded") as IDBVersionChangeEvent);
        return request.onerror?.call(request, new Event("error"));
      }
      define("result", database(rows));
      request.onsuccess?.call(request, new Event("success"));
    });
    return request;
  };
  const database = (rows: Map<string, unknown>) => ({
    close: () => {},
    transaction: () => {
      const writes: (() => void)[] = [];
      const transaction: { objectStore: () => object; oncomplete?: () => void } = {
        objectStore: () => ({
          put: (row: unknown, key: string) => void writes.push(() => rows.set(key, row)),
          delete: (key: string) => void writes.push(() => rows.delete(key)),
          getAll: () => ({ result: [...rows.values()] }),
        }),
      };
      queueMicrotask(() => {
        for (const write of writes) write();
        transaction.oncomplete?.();
      });
      return transaction;
    },
  });
  const fake: Pick<IDBFactory, "open" | "deleteDatabase" | "databases"> = {
    open: opening,
    deleteDatabase(name: string) {
      // EVIDENCE: fixture: the browser's request as the deletion reads it; the case fires its success.
      const request = {} as IDBOpenDBRequest;
      queueMicrotask(() => {
        recordings.delete(name);
        request.onsuccess?.call(request, new Event("success"));
      });
      return request;
    },
    databases: () =>
      listing === "fails"
        ? Promise.reject(new Error("Not now."))
        : Promise.resolve([...recordings.keys()].map((name) => ({ name, version: 1 }))),
  };
  // EVIDENCE: fixture: the methods of the browser's factory that the owed deletion calls.
  const factory = fake as IDBFactory;
  function request<T>(
    name: string,
    options: LockOptions | LockGrantedCallback<T>,
    callback?: LockGrantedCallback<T>,
  ): Promise<Awaited<T>> {
    const granted = typeof options === "function" ? options : callback!;
    const taken = typeof options === "object" && options.ifAvailable === true && held.has(name);
    // EVIDENCE: fixture: the lock manager resolves with its callback's settled result, as the browser's does.
    return Promise.resolve(granted(taken ? null : { name, mode: "exclusive" })) as Promise<
      Awaited<T>
    >;
  }
  // EVIDENCE: fixture: the lock manager's `request`, the one method the owed deletion calls.
  const locks = { request } as LockManager;
  const env: RecordingEnvironment = {
    factory,
    locks,
    uuid: () => "u",
    digest: () => Promise.resolve("a".repeat(64)),
  };
  const add = (name: string) => void recordings.set(name, new Map());
  return { env, held, add, recordings };
}

const release = async () => {};

test("a Clear owes the recordings it marked and no later one: a held one keeps it owed, each Clear's settles apart, a withdrawn one owes nothing", async () => {
  const { env, held, add, recordings } = browser([`${SCRIPT}1`, `${SCRIPT}2`, OTHER]);
  held.add(`${SCRIPT}2`);
  const first = await markRecordings(env, "scope", "clear-1", 3, []);
  assert.equal(first.recordings, 2);
  // A session after the Clear records anew; a second Clear marks it too.
  add(`${SCRIPT}3`);
  const second = await markRecordings(env, "scope", "clear-2", 4, []);
  assert.equal(second.recordings, 3);
  // The held one keeps both owed; the others go.
  assert.deepEqual(await settleOwed(env, "scope", ["clear-1", "clear-2"], release), new Set());
  assert.deepEqual([...recordings.keys()].sort(), [`${SCRIPT}2`, OTHER]);
  // Released: both are done. Another script's recording and a later one stay.
  held.delete(`${SCRIPT}2`);
  add(`${SCRIPT}4`);
  assert.deepEqual(
    await settleOwed(env, "scope", ["clear-1", "clear-2"], release),
    new Set(["clear-1", "clear-2"]),
  );
  assert.deepEqual([...recordings.keys()].sort(), [`${SCRIPT}4`, OTHER]);
  // A Clear declined or refused takes its marks down: it owes nothing, and nothing is deleted.
  const declined = await markRecordings(env, "scope", "clear-3", 5, []);
  await declined.withdraw();
  assert.deepEqual(
    await settleOwed(env, "scope", ["clear-3"], release, new Set()),
    new Set(["clear-3"]),
  );
  assert.deepEqual([...recordings.keys()].sort(), [`${SCRIPT}4`, OTHER]);
  // One whose answer was lost keeps its row while its lifetime may still hear it; a later lifetime, to which the parent
  // names no such Clear, takes the row down and keeps the recording.
  await markRecordings(env, "scope", "clear-5", 6, []);
  const rows = () => recordings.get(`${SCRIPT}4`)?.size;
  await settleOwed(env, "scope", [], release, new Set(["clear-5"]));
  assert.equal(rows(), 1);
  await settleOwed(env, "scope", [], release, new Set());
  assert.equal(rows(), 0);
  assert.deepEqual([...recordings.keys()].sort(), [`${SCRIPT}4`, OTHER]);
});

test("a Clear whose recordings cannot be listed is not sent, and a deletion that cannot list them leaves every Clear owed, also on a secure page without the recorder's browser parts", async (context: TestContext) => {
  const { env } = browser([`${SCRIPT}1`], "fails");
  await assert.rejects(markRecordings(env, "scope", "clear-1", 1, []), /Not now/u);
  assert.deepEqual(await settleOwed(env, "scope", ["clear-1"], release), new Set());
  // A secure page with IndexedDB whose Web Locks are gone may still have recordings another page made.
  for (const [name, value] of [
    ["indexedDB", {}],
    ["isSecureContext", true],
  ] as const) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    context.after(() =>
      previous === undefined
        ? Reflect.deleteProperty(globalThis, name)
        : Object.defineProperty(globalThis, name, previous),
    );
  }
  const BUILD = { commit: null, dirty: null, mode: null, appVersion: null };
  const recorder = new PageRecorder(null, "scope", BUILD);
  await assert.rejects(recorder.mark("clear-2", 1), /cannot list/u);
  assert.deepEqual(await recorder.settleOwed(["clear-1"], new Set()), new Set());
});
