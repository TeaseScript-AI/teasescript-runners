import assert from "node:assert/strict";
import test from "node:test";

import {
  RecordingJournal,
  type JournalHead,
  type RecordingRows,
  type WireRow,
} from "../../player/persistence/debug-recording/recording-journal.js";
import {
  connectionJournal,
  PageRecorder,
} from "../../player/persistence/debug-recording/page-recorder.js";
import {
  createRecording,
  recordingHead,
} from "../../player/persistence/debug-recording/recording-database.js";
import { HeldText, type ThinnedRow } from "../../player/persistence/debug-recording/held-text.js";
import { persistenceOwnership } from "../../player/persistence/persistence-ownership.js";
import { textSha256 } from "../../src/text-hash.js";

// Debug's recording, enqueued without waiting (owner, #3040 comment 68089), with one committed prefix and one stopped
// state (#3040 comment 68203). Each batch's write is held until the case settles it; `durable` is what committed.
function storage() {
  const writes: {
    rows: readonly WireRow[];
    head: JournalHead;
    stubs: readonly ThinnedRow[];
    commit: () => void;
    refuse: () => void;
  }[] = [];
  const durable: number[] = [];
  const rows: RecordingRows = {
    add: (batch, head, stubs = []) =>
      new Promise<void>((commit, refuse) =>
        writes.push({
          rows: batch,
          head,
          stubs,
          commit: () => {
            durable.push(...batch.map((row) => row.ordinal));
            commit();
          },
          refuse: () => refuse(new Error("refused")),
        }),
      ),
  };
  return { rows, writes, durable };
}
const settled = () => new Promise((resolve) => setImmediate(resolve));
const HEAD = recordingHead("s", { commit: null, dirty: null, mode: null, appVersion: null });
const HEAD_BUILD = { commit: null, dirty: null, mode: null, appVersion: null };

/**
 * A browser whose recordings open at once (after the first `opens`, refused for quota), whose deletions end as `deletion`
 * says, and whose row transactions the case ends; `events` is what it saw.
 */
function quotaBrowser(deletion: "deleted" | "failed", opens = Infinity) {
  const events: string[] = [];
  const writes: IDBTransaction[] = [];
  let opened = 0;
  const request = () => {
    // EVIDENCE: fixture: the browser's objects as the recording reads them; the case fires their events.
    return {} as IDBOpenDBRequest;
  };
  // EVIDENCE: fixture: as above.
  const connection = {} as IDBDatabase;
  Object.assign(connection, {
    createObjectStore: () => ({ put: () => {} }),
    close: () => {},
    transaction: () => {
      // EVIDENCE: fixture: as above.
      const write = {} as IDBTransaction;
      Object.assign(write, {
        objectStore: () => ({ add: () => ({}), put: () => ({}) }),
        abort: () => {},
        error: null,
      });
      writes.push(write);
      return write;
    },
  });
  const factory = {
    open: () => {
      const opening = request();
      opened += 1;
      const refused = opened > opens;
      queueMicrotask(() => {
        if (refused) {
          Object.assign(opening, { error: new DOMException("Full.", "QuotaExceededError") });
          return opening.onerror?.call(opening, new Event("error"));
        }
        Object.assign(opening, { result: connection, transaction: { abort: () => {} } });
        // EVIDENCE: fixture: the one field of the upgrade's event that the recording reads.
        opening.onupgradeneeded?.call(opening, { oldVersion: 0 } as IDBVersionChangeEvent);
        opening.onsuccess?.call(opening, new Event("success"));
      });
      return opening;
    },
    deleteDatabase: () => {
      const deleting = request();
      queueMicrotask(() => {
        events.push(`deletion ${deletion}`);
        if (deletion === "deleted") return deleting.onsuccess?.call(deleting, new Event("success"));
        Object.assign(deleting, { error: new DOMException("Refused.", "UnknownError") });
        deleting.onerror?.call(deleting, new Event("error"));
      });
      return deleting;
    },
    databases: () => Promise.resolve([]),
    cmp: () => 0,
  };
  const recorder = new PageRecorder(
    {
      factory,
      locks: lockManager((_options, grant) => grant()),
      uuid: () => `u${opened}`,
      digest: () => Promise.resolve("0".repeat(64)),
    },
    "development-package:debug-random",
    { commit: null, dirty: null, mode: null, appVersion: null },
  );
  return { recorder, events, writes };
}

/** Web Locks that grant a recording's own lock at once, tell `freed` when it goes, and leave the script's to `script`. */
function lockManager(
  script: <T>(options: LockOptions, grant: () => Promise<Awaited<T>>) => Promise<Awaited<T>>,
  freed = () => {},
): LockManager {
  function request<T>(name: string, callback: LockGrantedCallback<T>): Promise<Awaited<T>>;
  function request<T>(
    name: string,
    options: LockOptions,
    callback: LockGrantedCallback<T>,
  ): Promise<Awaited<T>>;
  function request<T>(
    name: string,
    options: LockOptions | LockGrantedCallback<T>,
    callback?: LockGrantedCallback<T>,
  ): Promise<Awaited<T>> {
    if (typeof options === "function" || callback === undefined)
      throw new Error("the recording asks for its locks with options");
    const grant = () => Promise.resolve(callback({ name, mode: "exclusive" }));
    if (options.ifAvailable !== true) return script(options, grant);
    return grant().then((result) => {
      freed();
      return result;
    });
  }
  return { request, query: () => Promise.resolve({ held: [], pending: [] }) };
}
const reply = (id: number) =>
  ({
    v: 1,
    kind: "reply",
    id,
    session: "s1",
    ok: true,
    revision: 2,
    eventsThrough: 3,
    result: { kind: "done" },
    view: { large: true },
  }) as const;

test("a row is kept as its JSON carries it: one JSON writes otherwise is marked inexact, and a later change to its message is not kept", async () => {
  const journal = new RecordingJournal(Infinity, () => {}, HEAD);
  journal.requested("c1", 1, { op: "resolveDraw", args: { value: Number.NaN } }, true);
  const message = { op: "viewCalls", args: { on: true } };
  journal.requested("c1", 2, message, true);
  message.args.on = false;
  const { rows, writes } = storage();
  journal.bind(rows);
  writes[0]!.commit();
  await settled();
  assert.deepEqual(
    writes.flatMap((write) => write.rows),
    [
      // NaN, which JSON writes as null: the row says its JSON is not the message.
      {
        ordinal: 1,
        connection: "c1",
        kind: "request",
        id: 1,
        posted: true,
        message: { op: "resolveDraw", args: { value: null } },
        inexact: true,
      },
      {
        ordinal: 2,
        connection: "c1",
        kind: "request",
        id: 2,
        posted: true,
        message: { op: "viewCalls", args: { on: true } },
      },
    ],
  );
});

test("rows take dense ordinals in the order the wire gave them, also those enqueued before the storage opened", async () => {
  const journal = new RecordingJournal(Infinity, () => {}, HEAD);
  journal.requested("c1", 1, { op: "start" }, true);
  journal.received("c1", reply(1));
  const { rows, writes } = storage();
  journal.bind(rows);
  journal.requested("c1", 2, { op: "cannot cross" }, false);
  writes[0]!.commit();
  await settled();
  assert.deepEqual(
    writes.flatMap((write) => write.rows),
    [
      {
        ordinal: 1,
        connection: "c1",
        kind: "request",
        id: 1,
        posted: true,
        message: { op: "start" },
      },
      {
        ordinal: 2,
        connection: "c1",
        kind: "reply",
        id: 1,
        reply: {
          v: 1,
          kind: "reply",
          id: 1,
          session: "s1",
          ok: true,
          revision: 2,
          eventsThrough: 3,
          result: { kind: "done" },
          // Of its view, only that there was one, and none of a publication's cursor.
          view: { from: null },
        },
      },
      // A request that was not posted had no effect: its message is not kept.
      { ordinal: 3, connection: "c1", kind: "request", id: 2, posted: false, message: null },
    ],
  );
});

test("rows are written in order, those enqueued meanwhile in one batch, and the frontier follows each commit", async () => {
  const journal = new RecordingJournal(Infinity, () => {}, HEAD);
  const { rows, writes } = storage();
  journal.bind(rows);
  for (const id of [1, 2, 3]) journal.requested("c1", id, { id }, true);
  assert.deepEqual([writes.length, journal.frontier], [1, 0]);
  writes[0]!.commit();
  await settled();
  assert.deepEqual([writes.map((write) => write.rows.length), journal.frontier], [[1, 2], 1]);
  writes[1]!.commit();
  await settled();
  assert.equal(journal.frontier, 3);
});

test("a journal seeded at a recording's end goes on from it; a refused write stops it once, marked on the end committed before", async () => {
  // Each stop told, with whether the recording keeps rows (#5924).
  const stops: boolean[] = [];
  const seed = { ordinal: 5, prefix: "a".repeat(64), units: 100, stopped: false };
  const journal = new RecordingJournal(
    Infinity,
    (kept) => void stops.push(kept),
    HEAD,
    seed,
    new HeldText(),
  );
  const { rows, writes, durable } = storage();
  journal.bind(rows);
  journal.requested("c1", 1, { id: 1 }, true);
  const [row] = writes[0]!.rows;
  const json = JSON.stringify(row);
  const head = {
    ordinal: 6,
    prefix: textSha256(`${seed.prefix}\n${json}`),
    units: 100 + json.length,
    stopped: false,
  };
  assert.deepEqual([writes[0]!.head, journal.frontier], [head, 5]);
  writes[0]!.commit();
  await settled();
  journal.requested("c1", 2, { id: 2 }, true);
  writes[1]!.refuse();
  await settled();
  journal.requested("c1", 3, { id: 3 }, true);
  await settled();
  // The third write marks the stop, on the end committed before, with no row; nothing after the stop is written.
  assert.deepEqual(
    [stops, journal.stopped, journal.frontier, writes.map((write) => write.rows.length), durable],
    [[true], true, 6, [1, 1, 0], [6]],
  );
  assert.deepEqual(writes[2]!.head, { ...head, stopped: true });
});

test("a stop past the budget is marked on the end committed before: at once where no batch is written, after the refused batch that carried it", async () => {
  const idle = storage();
  const journal = new RecordingJournal(200, () => {}, HEAD);
  journal.bind(idle.rows);
  journal.requested("c1", 1, { op: "small" }, true);
  idle.writes[0]!.commit();
  await settled();
  journal.requested("c1", 2, { op: "x".repeat(200) }, true);
  await settled();
  const carried = storage();
  const refused = new RecordingJournal(200, () => {}, HEAD);
  refused.bind(carried.rows);
  refused.requested("c1", 1, { op: "small" }, true);
  refused.requested("c1", 2, { op: "small" }, true);
  refused.requested("c1", 3, { op: "x".repeat(200) }, true);
  carried.writes[0]!.commit();
  await settled();
  carried.writes[1]!.refuse();
  await settled();
  const heads = (writes: typeof idle.writes) =>
    writes.map(({ rows, head }) => [rows.length, head.ordinal, head.stopped]);
  assert.deepEqual(
    [heads(idle.writes), heads(carried.writes)],
    [
      [
        [1, 1, false],
        [0, 1, true],
      ],
      [
        [1, 1, false],
        [1, 2, true],
        [0, 1, true],
      ],
    ],
  );
});

test("a save thinned while its payload waits for a batch is written as its stub", async () => {
  const journal = new RecordingJournal(5_000, () => {}, HEAD);
  const { rows, writes } = storage();
  journal.bind(rows);
  journal.requested("c1", 1, { op: "small" }, true);
  const descriptors = [1, 2, 3].map((id) => {
    const descriptor = journal.noted(() => ({
      kind: "save",
      receipt: { connection: "c1", id, ordinal: 1 },
      session: "s1",
      witness: null,
      revision: id,
      delivered: id,
      digest: "0".repeat(64),
      work: 1,
      closing: 0,
    }))!;
    journal.noted(() => ({
      kind: "savePayload",
      descriptor,
      context: {},
      save: "x".repeat(1_000),
    }));
    return descriptor;
  });
  // Past the budget while the first batch is written: the first save stays, the second is the older half's.
  journal.requested("c1", 2, { op: "x".repeat(1_000) }, true);
  writes[0]!.commit();
  await settled();
  const payloads = writes[1]!.rows.filter(
    ({ kind }) => kind === "savePayload" || kind === "thinned",
  );
  assert.deepEqual(
    payloads.map((row) => [row.kind, "descriptor" in row ? row.descriptor : null]),
    [
      ["savePayload", descriptors[0]],
      ["thinned", descriptors[1]],
      ["savePayload", descriptors[2]],
    ],
  );
});

test("a row that would take the recording past its budget, or a page row that cannot be made, stops it unwritten; the rows before it are written", async () => {
  const stops: boolean[] = [];
  const { rows, writes, durable } = storage();
  const journal = new RecordingJournal(200, (kept) => void stops.push(kept), HEAD);
  journal.bind(rows);
  journal.requested("c1", 1, { op: "small" }, true);
  journal.requested("c1", 2, { op: "small" }, true);
  journal.requested("c1", 3, { op: "x".repeat(200) }, true);
  journal.requested("c1", 4, { op: "small" }, true);
  const unmade = new RecordingJournal(Infinity, (kept) => void stops.push(kept), HEAD);
  const tooDeep = () => {
    throw new RangeError("too deep for JSON");
  };
  assert.deepEqual([unmade.noted(tooDeep), unmade.noted(tooDeep)], [null, null]);
  writes[0]!.commit();
  await settled();
  writes[1]!.commit();
  await settled();
  // The unmade first row leaves none, told at once; the budget stops a recording with rows, told once they committed.
  assert.deepEqual(
    [stops, durable],
    [
      [false, true],
      [1, 2],
    ],
  );
});

test("a recording that cannot be opened stops and writes nothing; one the page lets go writes what it has, quietly", async () => {
  const stops: boolean[] = [];
  const failed = new RecordingJournal(Infinity, (kept) => void stops.push(kept), HEAD);
  failed.requested("c1", 1, {}, true);
  failed.fail();
  const unopened = storage();
  failed.bind(unopened.rows);
  const closed = new RecordingJournal(Infinity, (kept) => void stops.push(kept), HEAD);
  const { rows, writes, durable } = storage();
  closed.bind(rows);
  closed.requested("c1", 1, {}, true);
  closed.requested("c1", 2, {}, true);
  closed.close();
  closed.requested("c1", 3, {}, true);
  let drained = false;
  void closed.settled().then(() => (drained = true));
  writes[0]!.commit();
  await settled();
  assert.equal(drained, false);
  writes[1]!.commit();
  await settled();
  assert.deepEqual(
    [stops, unopened.writes.length, closed.stopped, durable, drained],
    [[false], 0, true, [1, 2], true],
  );
});

test("a reply goes to the recording its request was admitted to, and to none where none was current", async () => {
  const first = new RecordingJournal(Infinity, () => {}, HEAD);
  const second = new RecordingJournal(Infinity, () => {}, HEAD);
  let current: RecordingJournal | null = null;
  const wire = connectionJournal("c1", () => current);
  wire.requested(1, { op: "loadDebugForm" }, true);
  current = first;
  wire.requested(2, { op: "start" }, true);
  current = second;
  wire.received(reply(1));
  wire.received(reply(2));
  wire.requested(3, { op: "answer" }, true);
  wire.received(reply(3));
  const written = (journal: RecordingJournal) => {
    const { rows, writes } = storage();
    journal.bind(rows);
    return writes
      .flatMap((write) => write.rows)
      .map((row) => `${row.kind} ${"id" in row ? row.id : ""}`);
  };
  assert.deepEqual(
    [written(first), written(second)],
    [
      ["request 2", "reply 2"],
      ["request 3", "reply 3"],
    ],
  );
});

test("a recording whose lock the browser refuses fails to open instead of waiting", async () => {
  const refused = new DOMException("The request was denied.", "SecurityError");
  const outcome = await Promise.race([
    createRecording(
      {
        // EVIDENCE: fixture: the lock is refused before any database is opened, so the factory is never read.
        factory: {} as IDBFactory,
        // A browser that refuses the request itself, without calling its callback.
        locks: {
          request: () => Promise.reject(refused),
          query: () => Promise.resolve({ held: [], pending: [] }),
        },
        uuid: () => "u1",
        digest: () => Promise.resolve("0".repeat(64)),
      },
      "development-package:debug-random",
      { commit: null, dirty: null, mode: null, appVersion: null },
      10_000,
      () => {},
    ).then(
      () => "opened",
      (error: unknown) => (error === refused ? "refused" : "failed otherwise"),
    ),
    new Promise((resolve) => setTimeout(() => resolve("waiting"), 1_000)),
  ]);
  assert.equal(outcome, "refused");
});

test("a recording whose script lock stays held past its deadline fails to open, lets its own lock go and opens nothing", async () => {
  let freed = false;
  // A page the browser froze holds the script's lock: only the request's signal ends the wait.
  const locks = lockManager(
    (options) =>
      new Promise<never>((_, reject) =>
        options.signal?.addEventListener("abort", () => reject(options.signal?.reason)),
      ),
    () => (freed = true),
  );
  const outcome = await createRecording(
    {
      // EVIDENCE: fixture: the script's lock is never granted, so the factory is never read.
      factory: {} as IDBFactory,
      locks,
      uuid: () => "u1",
      digest: () => Promise.resolve("0".repeat(64)),
    },
    "development-package:debug-random",
    { commit: null, dirty: null, mode: null, appVersion: null },
    20,
    () => {},
  ).then(
    () => "opened",
    (error: unknown) => (error instanceof Error ? error.message : "failed otherwise"),
  );
  await settled();
  assert.deepEqual([outcome, freed], ["A new recording did not open within 20 ms.", true]);
});

test("an opening step the page runs after the deadline, before the deadline's timer, finds it passed", async (t) => {
  // A page the browser froze and thawed runs its next event before the timer: a grant, an upgrade or a success. The
  // clock passes the deadline at that event; the timer stays queued.
  let now = 0;
  t.mock.method(performance, "now", () => now);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const stall = () => (now += 40);
  const outcomes: Record<string, unknown> = {};
  for (const step of ["grant", "upgrade", "success"]) {
    now = 0;
    const seen = { opens: 0, heads: 0, aborts: 0, deleted: 0, freed: 0 };
    let grant = () => {};
    const locks = lockManager(
      <T>(_options: LockOptions, granted: () => Promise<Awaited<T>>) =>
        new Promise<Awaited<T>>((resolve) => (grant = () => resolve(granted()))),
      () => (seen.freed += 1),
    );
    // EVIDENCE: fixture: the open request as the browser gives it; the case fires its events.
    const opening = {} as IDBOpenDBRequest;
    const upgrade = { abort: () => (seen.aborts += 1) };
    const db = { createObjectStore: () => ({ put: () => (seen.heads += 1) }), close: () => {} };
    Object.assign(opening, { result: db, transaction: upgrade, error: null });
    const factory = {
      open: () => {
        seen.opens += 1;
        return opening;
      },
      deleteDatabase: () => {
        seen.deleted += 1;
        // EVIDENCE: fixture: a deletion that succeeds once its handlers are set.
        const deleting = {} as IDBOpenDBRequest;
        setImmediate(() => deleting.onsuccess?.call(deleting, new Event("success")));
        return deleting;
      },
      databases: () => Promise.resolve([]),
      cmp: () => 0,
    };
    const recording = createRecording(
      { factory, locks, uuid: () => "u1", digest: () => Promise.resolve("0".repeat(64)) },
      "development-package:debug-random",
      { commit: null, dirty: null, mode: null, appVersion: null },
      20,
      () => {},
    ).then(
      () => "opened",
      () => "failed",
    );
    await settled();
    // EVIDENCE: fixture: the one field of the upgrade's event that the recording reads.
    const upgradeNeeded = { oldVersion: 0 } as IDBVersionChangeEvent;
    if (step === "grant") stall();
    grant();
    await settled();
    if (step === "upgrade") stall();
    opening.onupgradeneeded?.call(opening, upgradeNeeded);
    if (step === "success") stall();
    if (seen.aborts === 0) opening.onsuccess?.call(opening, new Event("success"));
    else opening.onerror?.call(opening, new Event("error"));
    const outcome = await recording;
    // The late deletion's success, then its lock's release.
    await settled();
    await settled();
    outcomes[step] = { outcome, ...seen };
  }
  // Too late at its grant, nothing opens; at its upgrade, it rolls back before its head; at its success, what it
  // created, its head and its journal's end, is deleted, and its own lock goes after.
  assert.deepEqual(outcomes, {
    grant: { outcome: "failed", opens: 0, heads: 0, aborts: 0, deleted: 0, freed: 1 },
    upgrade: { outcome: "failed", opens: 1, heads: 0, aborts: 1, deleted: 0, freed: 1 },
    success: { outcome: "failed", opens: 1, heads: 2, aborts: 0, deleted: 1, freed: 1 },
  });
});

test("storage that throws instead of rejecting stops the recording, and a commit reported after a stop confirms nothing", async () => {
  let stops = 0;
  const throwing = new RecordingJournal(Infinity, () => (stops += 1), HEAD);
  throwing.bind({
    add: () => {
      throw new Error("the transaction could not be made");
    },
  });
  throwing.requested("c1", 1, {}, true);
  await throwing.settled();
  const late = new RecordingJournal(Infinity, () => (stops += 1), HEAD);
  const { rows, writes } = storage();
  late.bind(rows);
  late.requested("c1", 1, {}, true);
  late.fail();
  writes[0]!.commit();
  await settled();
  assert.deepEqual([stops, throwing.stopped, late.frontier], [2, true, 0]);
});

test("a refusal for quota is made again only where the recording's deletion succeeded, and that deletion comes before a release", async () => {
  const quota = () =>
    Promise.reject(new DOMException("The quota was exceeded.", "QuotaExceededError"));
  const calls: number[] = [];
  for (const deletion of ["deleted", "failed"] as const) {
    const { recorder } = quotaBrowser(deletion);
    recorder.begin();
    await settled();
    const ownership = persistenceOwnership(
      () => true,
      () => recorder.relieve(),
    );
    let count = 0;
    await ownership.admit(() => ((count += 1), quota())).catch(() => {});
    calls.push(count);
  }
  // A Start while a write is under way: that write's quota refusal deletes the recording it ends, though a new one
  // replaces it and fails to open.
  const { recorder, events, writes } = quotaBrowser("deleted", 1);
  const wire = recorder.connection();
  recorder.begin();
  await settled();
  wire.requested(1, {}, true);
  recorder.begin();
  await settled();
  Object.assign(writes[0]!, {
    error: new DOMException("The quota was exceeded.", "QuotaExceededError"),
  });
  writes[0]!.onabort?.call(writes[0]!, new Event("abort"));
  await settled();
  await settled();
  assert.deepEqual([calls, events], [[2, 1], ["deletion deleted"]]);
});

/**
 * A copy's cut of `saves` saves of one session, each a descriptor and a payload of 1,000 units, the first with no work
 * before it: its end and the text its rows hold.
 */
function copied(saves: number) {
  const text = new HeldText();
  for (let index = 0; index < saves; index += 1) {
    const descriptor = 2 * index + 1;
    const rows = [
      {
        ordinal: descriptor,
        kind: "save",
        receipt: { connection: "c0", id: index + 1, ordinal: descriptor },
        session: "s1",
        work: index === 0 ? 0 : 1,
        closing: 0,
      },
      { ordinal: descriptor + 1, kind: "savePayload", descriptor, save: "x".repeat(1_000) },
    ];
    for (const row of rows) text.add(row, JSON.stringify(row).length);
  }
  const seed = { ordinal: 2 * saves, prefix: "a".repeat(64), units: 100, stopped: false };
  return { seed, text };
}

test("a Continue's rows offered before its copy's text is known are admitted after it as any row: none past the budget is written (#3040 comment 94112)", async () => {
  // With a second save in the cut, its payload goes and the row fits, written with its stub: in a copy, and in the
  // keep's own recording, whose text comes with its seed.
  for (const form of ["copy", "append"] as const) {
    const room = copied(2);
    const budget = room.text.units + 1;
    const thinning =
      form === "copy"
        ? new RecordingJournal(budget, () => {}, HEAD, room.seed)
        : new RecordingJournal(budget, () => {}, HEAD, room.seed, room.text);
    thinning.noted(() => ({ kind: "continue", from: null, save: null }));
    thinning.adopt(room.text);
    const thinned = storage();
    thinning.bind(thinned.rows);
    assert.deepEqual(
      [thinning.end, thinned.writes[0]!.rows.map((row) => row.kind), thinned.writes[0]!.stubs],
      [5, ["continue"], [{ ordinal: 4, kind: "thinned", descriptor: 3 }]],
      form,
    );
  }
});

test("a stop keeps rows only once the recording written to holds some: not a Continue's copy that failed, nor a first batch refused (#5924)", async () => {
  const stops: boolean[] = [];
  const seed = { ordinal: 5, prefix: "a".repeat(64), units: 100, stopped: false };
  const copy = new RecordingJournal(Infinity, (kept) => void stops.push(kept), HEAD, seed);
  copy.requested("c1", 1, {}, true);
  copy.fail();
  const start = new RecordingJournal(200, (kept) => void stops.push(kept), HEAD);
  const { rows, writes } = storage();
  start.bind(rows);
  start.requested("c1", 1, { op: "small" }, true);
  // Past the budget while the first batch is written: the stop waits for it.
  start.requested("c1", 2, { op: "x".repeat(200) }, true);
  assert.deepEqual(stops, [false]);
  writes[0]!.refuse();
  await settled();
  assert.deepEqual(stops, [false, false]);
});

test("the page tells a stop only where its recording kept rows: not where it never opened, but at its budget (#5924)", async () => {
  const told = (recorder: PageRecorder) => {
    const stops: string[] = [];
    recorder.listen({ stopped: () => void stops.push("stopped"), replaced: () => {} });
    return stops;
  };
  const refusing: Pick<IDBFactory, "open"> = {
    open: () => {
      throw new DOMException("Storage was denied.", "UnknownError");
    },
  };
  const unopened = new PageRecorder(
    {
      // EVIDENCE: fixture: the browser refuses the open itself, so nothing else of the factory is read.
      factory: refusing as IDBFactory,
      locks: lockManager((_options, grant) => grant()),
      uuid: () => "u1",
      digest: () => Promise.resolve("0".repeat(64)),
    },
    "scope",
    { commit: null, dirty: null, mode: null, appVersion: null },
  );
  const quiet = told(unopened);
  const wire = unopened.connection();
  unopened.begin();
  wire.requested(1, { op: "start" }, true);
  await new Promise((resolve) => setTimeout(resolve, 20));
  // In memory, at a budget of 1,000 units: its rows are kept until a row past it.
  const full = new PageRecorder(null, "scope", HEAD_BUILD, 1_000);
  const stopped = told(full);
  const fullWire = full.connection();
  full.begin();
  fullWire.requested(1, { op: "x" }, true);
  fullWire.requested(2, { op: "x".repeat(1_000) }, true);
  await settled();
  assert.deepEqual([quiet, stopped], [[], ["stopped"]]);
});
