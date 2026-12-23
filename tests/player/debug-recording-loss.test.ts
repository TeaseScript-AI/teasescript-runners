// A lost Worker's reservation of the page's recording (#3040 part 5a-2, design round 11 steps 1 to 3): its cut once the
// writes admitted before it settled, and a revocation that settles only once the read of a lent cut closed.

import assert from "node:assert/strict";
import test, { before } from "node:test";
import { shallowRef } from "vue";

import { RecoveryWorker } from "../../player/debug/recovery-worker/recovery-client.js";
import type { FromRecovery } from "../../player/debug/recovery-worker/recovery-protocol.js";
import type { PlayerSession } from "../../player/runtime/runtime-view.js";
import type { useLossRecovery as UseLossRecovery } from "../../player/vue/src/session/activation/useLossRecovery.js";
import {
  createRecording,
  readCommitted,
  type HeldRecording,
  type RecordingEnvironment,
} from "../../player/persistence/debug-recording/recording-database.js";
import { RecordingJournal } from "../../player/persistence/debug-recording/recording-journal.js";
import { RecordingLoss } from "../../player/persistence/debug-recording/recording-loss.js";
import { PageRecorder } from "../../player/persistence/debug-recording/page-recorder.js";
import { createInProcessBackend } from "../helpers/bridge/in-process.js";
import { BUILD, START, served } from "../helpers/bridge/debug-recordings.js";
import { preparedBuild } from "../helpers/player/generated-builds.js";
import { loadPlayerModule } from "../helpers/player-modules.js";

// A promise of the code under test that never settles fails the test instead of holding the run.
const BOUNDED = { timeout: 30_000 };

let useLossRecovery: typeof UseLossRecovery;
/** The saved values' composable, typed by what this file calls: its sources import without extensions, as Vite reads. */
let useSavedValues: (host: Readonly<Record<string, unknown>>) => {
  loadScriptStorage(): Promise<void>;
  clearScriptStorage(): Promise<string>;
};
before(async () => {
  const module = await loadPlayerModule("player/vue/src/session/activation/useLossRecovery.ts");
  // EVIDENCE: validation: Vite loaded the real source module; this is its composable.
  useLossRecovery = module.useLossRecovery as typeof useLossRecovery;
  const values = await loadPlayerModule("player/vue/src/session/persistence/useSavedValues.ts");
  // EVIDENCE: validation: Vite loaded the real source module; this is its composable, of the members typed above.
  useSavedValues = values.useSavedValues as typeof useSavedValues;
});

// EVIDENCE: fixture: the cut reads only the held recording's name.
const HELD = Promise.resolve({ name: "recording" } as HeldRecording);
const ACTIVATION = { connection: "c1", id: 1 };
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
// The browser's key range, which Node lacks: the stand-in database below reads the bounds it gives.
if (!("IDBKeyRange" in globalThis))
  Object.assign(globalThis, {
    IDBKeyRange: { bound: (lower: number, upper: number) => ({ lower, upper }) },
  });

/** `value` as a `T` whose members a test reaches only where `value` gives them. */
function standIn<T>(value: Readonly<Record<string, unknown>>): T {
  // EVIDENCE: fixture: the recorder reaches only the members the stand-ins give.
  return value as T;
}

/**
 * A page recorder on a stand-in database and locks, whose rows (by kind, and kept to be read back), head writes
 * ("head"), reads ("read"), close and deletions ("delete") go to `events`, a lock held by one request at a time; a
 * session started and kept on it, with one more request recorded after the keep where `older`, the engine lost, and the
 * loss's cut lent to a read that closes on `close()`.
 */
async function leased(older = false) {
  const events: string[] = [];
  const holders = new Map<string, Promise<void>>();
  const stored = new Map<number, unknown>();
  const db = {
    close: () => events.push("closed"),
    createObjectStore: () => ({ put() {} }),
    transaction(_stores: unknown, mode: string) {
      if (mode === "readonly") events.push("read");
      const made = {
        oncomplete: () => {},
        objectStore: () => ({
          add: (row: { kind: string; ordinal: number }) => {
            stored.set(row.ordinal, row);
            events.push(row.kind);
          },
          put: () => events.push("head"),
          get: () => ({ result: undefined }),
          getAll: ({ lower, upper }: { lower: number; upper: number }) => ({
            result: [...stored]
              .filter(([ordinal]) => ordinal >= lower && ordinal <= upper)
              .sort(([a], [b]) => a - b)
              .map(([, row]) => row),
          }),
        }),
      };
      queueMicrotask(() => made.oncomplete());
      return made;
    },
  };
  const env = {
    factory: {
      open() {
        const request = {
          result: db,
          transaction: {},
          onupgradeneeded: (_: unknown) => {},
          onsuccess: () => {},
        };
        queueMicrotask(() => {
          request.onupgradeneeded({ oldVersion: 0 });
          request.onsuccess();
        });
        return request;
      },
      deleteDatabase() {
        const request = { onsuccess: () => {}, onerror: () => {}, onblocked: () => {} };
        queueMicrotask(() => {
          events.push("delete");
          request.onsuccess();
        });
        return request;
      },
    },
    locks: {
      async request(
        name: string,
        ...given:
          | [LockOptions, (lock: Lock | null) => Promise<void>]
          | [(lock: Lock | null) => Promise<void>]
      ): Promise<void> {
        const [options, callback] = given.length === 2 ? given : [{}, given[0]];
        if (holders.has(name) && options.ifAvailable === true) return callback(null);
        while (holders.has(name)) await holders.get(name);
        const granted = callback({ name, mode: "exclusive" });
        const held = granted.then(
          () => holders.delete(name),
          () => holders.delete(name),
        );
        holders.set(
          name,
          held.then(() => {}),
        );
        return granted;
      },
    },
    uuid: () => crypto.randomUUID(),
    digest: async () => "test",
  };
  const recorder = new PageRecorder(standIn<RecordingEnvironment>(env), "scope", BUILD);
  const artifact = served('let x = 1\nsay "a", instant\nwait 10 s\nexit');
  let lose: (error: Error) => void = () => {};
  const bridge = createInProcessBackend(BUILD, {
    journal: recorder.connection(),
    packageBuild: artifact.loader,
    wrapPort: (port) => ({ ...port, onFailure: (failure) => (lose = failure) }),
  });
  const plan = await preparedBuild(bridge, artifact.release);
  recorder.begin();
  const started = await bridge.start(plan, START, false);
  recorder.witness(started);
  const keep = await bridge.readRecorded(started, "captureKeep", { plan });
  const link = recorder.link(keep.receipt);
  if (older) await bridge.readRecorded(started, "captureKeep", { plan });
  lose(new Error("lost"));
  const loss = recorder.reserveLoss(started);
  assert.ok(loss !== null && link !== null && (await loss.cut) !== null);
  assert.ok(keep.result.kind === "captured");
  let close = () => {};
  loss.lend({
    returned: new Promise<void>((resolve) => (close = resolve)),
    return: () => events.push("return"),
    end: () => events.push("end"),
  });
  events.length = 0;
  return { recorder, events, link, snapshotJson: keep.result.snapshotJson, close };
}

/** A journal of three requests whose one batch commits on `commit()` or rolls back on `refuse()`. */
function journal() {
  const made = new RecordingJournal(Infinity, () => {}, { format: 1 });
  let commit = () => {};
  let refuse = () => {};
  for (const id of [1, 2, 3]) made.requested("c1", id, { op: "planMetadata" }, true);
  made.bind({
    add: () =>
      new Promise<void>((resolve, reject) => {
        commit = resolve;
        refuse = () => reject(new Error("refused"));
      }),
  });
  return { journal: made, commit: () => commit(), refuse: () => refuse() };
}

test("a loss's cut is the confirmed frontier once its writes settled, and its revocation waits for the read it lent", async () => {
  const { journal: rows, commit } = journal();
  const loss = new RecordingLoss(rows, HELD, ACTIVATION, 2);
  let cut: Awaited<typeof loss.cut> | "pending" = "pending";
  void loss.cut.then((made) => (cut = made));
  await settle();
  assert.equal(cut, "pending", "no cut before the admitted rows committed");
  commit();
  await settle();
  assert.deepEqual(cut, { name: "recording", through: 3, activation: ACTIVATION, witness: 2 });

  const events: string[] = [];
  let returned = () => {};
  loss.lend({
    returned: new Promise<void>((resolve) => (returned = resolve)).then(
      () => void events.push("returned"),
    ),
    return: () => events.push("return"),
    end: () => events.push("end"),
  });
  const revoked = loss.revoke().then(() => events.push("revoked"));
  await settle();
  assert.deepEqual(events, ["return"], "the Worker is not ended while its read is open");
  returned();
  await revoked;
  assert.deepEqual(events, ["return", "returned", "end", "revoked"]);
});

test(
  "a witness the recording never committed gives no cut, and a reservation revoked first, its recording still opening, lends nothing",
  BOUNDED,
  async () => {
    const refused = journal();
    const uncommitted = new RecordingLoss(refused.journal, HELD, ACTIVATION, 2);
    refused.refuse();
    assert.equal(await uncommitted.cut, null);

    const waiting = journal();
    const revoked = new RecordingLoss(waiting.journal, new Promise(() => {}), ACTIVATION, 2);
    waiting.commit();
    await settle();
    let cut: Awaited<typeof revoked.cut> | "pending" = "pending";
    void revoked.cut.then((made) => (cut = made));
    await revoked.revoke();
    await settle();
    assert.equal(cut, null, "the cut does not wait for the open once revoked");
    const events: string[] = [];
    revoked.lend({
      returned: Promise.resolve(),
      return: () => events.push("return"),
      end: () => events.push("end"),
    });
    assert.deepEqual(events, ["end"]);
  },
);

const VARIABLES = {
  messages: null,
  selected: null,
  variables: { filter: "", pages: {} },
  image: false,
  trees: {},
};

/** Whether `promise` settled by the next task. */
const settledNow = (promise: Promise<unknown>) =>
  Promise.race([promise.then(() => "settled"), settle().then(() => "pending")]);

/** A recovery Worker on a stand-in channel: what the page sent it, and its replies, failure and silent end, as told. */
function recoveryWorker() {
  const sent: string[] = [];
  let reply: (message: FromRecovery) => void = () => {};
  let fail = () => {};
  let vanish = () => {};
  const worker = new RecoveryWorker({
    post: (message) => sent.push(message.kind),
    listen: (listener) => (reply = listener),
    onFailure: (listener) => (fail = listener),
    gone: () => new Promise<void>((resolve) => (vanish = resolve)),
    terminate: () => sent.push("terminated"),
  });
  const listening = () => {
    reply({ kind: "alive" });
    reply({ kind: "ready" });
  };
  return {
    worker,
    sent,
    listening,
    reply: (message: FromRecovery) => reply(message),
    fail: () => fail(),
    vanish: () => vanish(),
  };
}

/** Debug's recovery of a loss on a stand-in recorder of `rows`, asked for its view, with its Worker `worker`. */
function recovering(rows: RecordingJournal, worker: RecoveryWorker) {
  const made: { loss?: RecordingLoss | null } = {};
  const session = standIn<PlayerSession>({ revision: 2 });
  const recovery = useLossRecovery({
    recorder: standIn<PageRecorder>({
      reserveLoss: () => (made.loss = new RecordingLoss(rows, HELD, ACTIVATION, 2)),
      reserves: (loss: RecordingLoss) => loss === made.loss,
      revokeLoss: () => {
        const loss = made.loss;
        made.loss = null;
        return loss?.revoke() ?? Promise.resolve();
      },
    }),
    openWorker: () => worker,
    session: shallowRef(session),
    epoch: () => 1,
    room: () => "debug",
  });
  recovery.lost(session);
  const reserved = made.loss;
  assert.ok(reserved);
  void recovery.view(session, VARIABLES);
  assert.equal(recovery.stage.value, "searching");
  return { recovery, session, reserved };
}

test(
  "Debug's search ends without a point however its Worker ends before the first view, and its revocation needs nothing more from that Worker",
  BOUNDED,
  async () => {
    // A failure reported while the admitted rows wait to commit: nothing was lent.
    const draining = journal();
    const failing = recoveryWorker();
    const early = recovering(draining.journal, failing.worker);
    failing.listening();
    failing.fail();
    await settle();
    assert.equal(early.recovery.stage.value, "unavailable", "before the rows committed");
    assert.equal(await settledNow(early.reserved.revoke()), "settled");
    draining.commit();
    await settle();
    assert.deepEqual(failing.sent, ["terminated"]);

    // Gone without a word while its read opens: the lease it holds is returned unanswered.
    const opening = journal();
    const silent = recoveryWorker();
    const reading = recovering(opening.journal, silent.worker);
    silent.listening();
    opening.commit();
    await settle();
    assert.deepEqual(silent.sent, ["lease"]);
    silent.vanish();
    await settle();
    assert.equal(reading.recovery.stage.value, "unavailable");
    assert.equal(await settledNow(reading.reserved.revoke()), "settled");
    assert.deepEqual(silent.sent, ["lease", "terminated"]);

    // A failure after the point was recovered, before its first view.
    const viewed = journal();
    const late = recoveryWorker();
    const shown = recovering(viewed.journal, late.worker);
    late.listening();
    viewed.commit();
    await settle();
    late.reply({ kind: "returned", read: true });
    late.reply({ kind: "recovered", point: { witness: 2, revision: 2 } });
    await settle();
    assert.equal(shown.recovery.stage.value, "inspected");
    late.fail();
    assert.equal(await shown.recovery.view(shown.session, VARIABLES), null);
    await settle();
    assert.equal(shown.recovery.stage.value, "unavailable");
    assert.equal(await settledNow(shown.reserved.revoke()), "settled");
  },
);

test(
  "Clear ends a lost Worker's recovery once its store cleared and before the sweep, also for a loss after the store's commit; a Clear the store refuses or the player declines ends nothing",
  BOUNDED,
  async () => {
    const events: string[] = [];
    type Recovering = ReturnType<typeof recovering>;
    /** Clear through the saved values over a store whose clear runs `clear`, the Playroom revoking `current`'s loss. */
    const cleared = async (clear: () => Promise<void>, current: () => Recovering | null) => {
      const values = useSavedValues({
        values: { storageProvider: { scope: "s", load: async () => [] }, whenLanded: () => {} },
        capturedMedia: { knownReferences: async () => new Set() },
        session: shallowRef(null),
        generation: shallowRef(0),
        stopped: shallowRef(false),
        isDisposed: () => false,
        inputSection: {},
        retireRewind: () => {},
        endSession: () => {},
        askedByParent: () => true,
        sessionInProgress: () => shallowRef(false),
        clearRecordings: () => async () =>
          void events.push(`sweep, recovery ${String(current()?.recovery.stage.value)}`),
        revokeLoss: () => {
          events.push("revoke");
          void current()?.recovery.revoke();
        },
        notices: () => ({ publish: () => {}, dismiss: () => {} }),
        keeps: () => ({
          settleKeepAttempt: async () => true,
          settleKeepWork: async () => {},
          keepsUnfinished: async () => false,
          placeSeen: () => 0,
          clearRoom: async (_endsSession: boolean, done: () => void) => {
            await clear();
            done();
          },
        }),
        inspecting: () => shallowRef(false),
        activation: () => shallowRef(null),
        beginning: () => shallowRef(false),
      });
      await values.loadScriptStorage();
      return values.clearScriptStorage();
    };
    const before = recovering(journal().journal, recoveryWorker().worker);
    const committed = async () => void events.push("commit");
    assert.equal(await cleared(committed, () => before), "cleared");
    assert.deepEqual(
      events,
      ["commit", "revoke", "sweep, recovery null"],
      "a loss before the press",
    );

    // A loss between the store's commit and the revocation: the revocation that follows ends it.
    events.length = 0;
    let after: Recovering | null = null;
    const losing = async () => {
      await committed();
      after = recovering(journal().journal, recoveryWorker().worker);
    };
    assert.equal(await cleared(losing, () => after), "cleared");
    assert.deepEqual(
      events,
      ["commit", "revoke", "sweep, recovery null"],
      "a loss after the commit",
    );

    const held = recovering(journal().journal, recoveryWorker().worker);
    const declined = Object.assign(new Error("The player kept the saved data."), {
      name: "ClearDeclined",
    });
    for (const [clear, answer] of [
      [() => Promise.reject(new Error("The store refused.")), "failed"],
      [() => Promise.reject(declined), "declined"],
    ] as const) {
      events.length = 0;
      assert.equal(await cleared(clear, () => held), answer);
      assert.deepEqual(events, []);
      assert.equal(held.recovery.stage.value, "searching");
    }
  },
);

test("a paused journal takes rows and writes them only once what it waits for settled", async () => {
  const written: number[] = [];
  const made = new RecordingJournal(Infinity, () => {}, { format: 1 });
  made.bind({ add: (batch) => Promise.resolve(void written.push(batch.length)) });
  let release = () => {};
  made.pause(new Promise<void>((resolve) => (release = resolve)));
  made.requested("c1", 1, { op: "planMetadata" }, true);
  await settle();
  assert.deepEqual(written, [], "no write while paused");
  release();
  await made.settled();
  assert.deepEqual(written, [1]);
});

test("a Continue at the leased recording's end writes to it, quota relief stops it, a Continue from an older cut copies it, and a Start or Clear lets it go, only once the read closed", async () => {
  const continued = await leased();
  continued.recorder.begin({
    link: continued.link,
    snapshotJson: continued.snapshotJson,
    events: [],
  });
  await settle();
  assert.deepEqual(continued.events, ["return"], "no row of the Continue while the read is open");
  continued.close();
  await settle();
  assert.deepEqual(continued.events.slice(0, 3), ["return", "end", "continue"]);

  const relieved = await leased();
  const relief = relieved.recorder.relieve();
  await settle();
  assert.deepEqual(relieved.events, ["return"], "no stop mark or deletion while the read is open");
  relieved.close();
  assert.equal(await relief, true, "the recording is deleted once the read closed");
  assert.deepEqual(relieved.events, ["return", "end", "head", "closed", "delete"]);

  const started = await leased();
  started.recorder.begin();
  await settle();
  assert.deepEqual(
    started.events,
    ["return"],
    "the recording is not let go while the read is open",
  );
  started.close();
  await settle();
  assert.deepEqual(started.events.slice(0, 3), ["return", "end", "closed"]);

  const copied = await leased(true);
  copied.recorder.begin({ link: copied.link, snapshotJson: copied.snapshotJson, events: [] });
  await settle();
  assert.deepEqual(
    copied.events,
    ["return"],
    "no read of the copy's source while the read is open",
  );
  copied.close();
  await settle();
  assert.deepEqual(
    copied.events.slice(0, 3),
    ["return", "end", "read"],
    "the copy starts, by its first read of the source, only once the lease's read closed",
  );

  const cleared = await leased();
  const clear = cleared.recorder.clear();
  await settle();
  assert.deepEqual(
    cleared.events,
    ["return"],
    "the recording is not let go while the read is open",
  );
  cleared.close();
  await clear;
  assert.deepEqual(cleared.events.slice(0, 3), ["return", "end", "closed"]);
});

test("a lease returned while the head is being read rejects only once that transaction aborted and closed", async () => {
  const order: string[] = [];
  let aborted = () => {};
  const transaction = {
    error: null,
    onabort: () => {},
    oncomplete: () => {},
    abort() {
      order.push("abort");
      aborted = () => transaction.onabort();
    },
    objectStore: () => ({ get: () => ({ result: undefined }) }),
  };
  const db = { close: () => order.push("closed"), transaction: () => transaction };
  const factory = {
    open() {
      const request = {
        result: db,
        onupgradeneeded: () => {},
        onsuccess: () => {},
        onerror: () => {},
      };
      queueMicrotask(() => request.onsuccess());
      return request;
    },
  };
  const lease = new AbortController();
  const reading = readCommitted(standIn<IDBFactory>(factory), "recording", 1, lease.signal).catch(
    () => void order.push("rejected"),
  );
  await settle();
  lease.abort();
  await settle();
  assert.deepEqual(order, ["abort"], "not closed while its transaction runs");
  aborted();
  await reading;
  assert.deepEqual(order, ["abort", "closed", "rejected"]);
});

test(
  "the page's read of its recording gives its rows only once their transaction completed, and rejects at its abort (#5916)",
  BOUNDED,
  async () => {
    // Each read-only transaction's `getAll` succeeds at once; the transaction then ends as the case says, when told.
    const reads: { end(how: "complete" | "abort"): void }[] = [];
    const db = {
      close() {},
      createObjectStore: () => ({ put() {} }),
      transaction() {
        const request: { result: unknown; onsuccess: (() => void) | null } = {
          result: [{ ordinal: 1 }],
          onsuccess: null,
        };
        const made = {
          error: null,
          oncomplete: () => {},
          onabort: () => {},
          abort() {},
          objectStore: () => ({ getAll: () => request }),
        };
        queueMicrotask(() => request.onsuccess?.());
        reads.push({ end: (how) => (how === "complete" ? made.oncomplete() : made.onabort()) });
        return made;
      },
    };
    const env = {
      factory: {
        open() {
          const request = {
            result: db,
            transaction: {},
            onupgradeneeded: (_: unknown) => {},
            onsuccess: () => {},
          };
          queueMicrotask(() => {
            request.onupgradeneeded({ oldVersion: 0 });
            request.onsuccess();
          });
          return request;
        },
      },
      locks: {
        request: (_name: string, _options: LockOptions, granted: (lock: Lock | null) => void) =>
          Promise.resolve(granted({ name: "lock", mode: "exclusive" })),
      },
      uuid: () => "u1",
      digest: async () => "test",
    };
    const held = await createRecording(
      standIn<RecordingEnvironment>(env),
      "scope",
      BUILD,
      10_000,
      () => {},
    );
    for (const how of ["complete", "abort"] as const) {
      let outcome = "pending";
      const reading = held.rows(1, 1).then(
        (rows) => void (outcome = `rows ${rows.length}`),
        () => void (outcome = "rejected"),
      );
      await settle();
      assert.equal(outcome, "pending", `${how}: nothing before the transaction's end`);
      reads.at(-1)!.end(how);
      await reading;
      assert.equal(outcome, how === "complete" ? "rows 1" : "rejected", how);
    }
  },
);
