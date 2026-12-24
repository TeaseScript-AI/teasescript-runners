// Debug's rewind's seeks on the page's own recording (#3040 row 6a): the recorder's witnesses and reservation, the seek
// Worker's host, and the page's channel to each point, through `createRewindSeeks`. Run in process: the recording on a
// stand-in database, the Worker's host on one end of a channel and its client on the other.

import assert from "node:assert/strict";
import test from "node:test";

import { RecoveryWorker } from "../../player/debug/recovery-worker/recovery-client.js";
import { startRecoveryHost } from "../../player/debug/recovery-worker/recovery-host.js";
import type { ToRecovery } from "../../player/debug/recovery-worker/recovery-protocol.js";
import { PageRecorder } from "../../player/persistence/debug-recording/page-recorder.js";
import type { RecordingSnapshot } from "../../player/persistence/debug-recording/recording-facts.js";
import {
  recordingHead,
  type RecordingEnvironment,
} from "../../player/persistence/debug-recording/recording-database.js";
import {
  activePlayerRuntimeInteraction,
  playerRuntimeForeground,
  type PlayerSession,
} from "../../player/runtime/runtime-view.js";
import { createRewindSeeks } from "../../player/vue/src/session/rewindSeeks.js";
import { createInProcessBackend } from "../helpers/bridge/in-process.js";
import { answeringBridge } from "../helpers/bridge/untyped.js";
import { BUILD, EverySave, START, says, served } from "../helpers/bridge/debug-recordings.js";
import { isRecord } from "../../src/values/records.js";
import { SaveSpacing } from "../../player/engine-bridge/save-spacing.js";
import { preparedBuild } from "../helpers/player/generated-builds.js";
import { memoryRecordings } from "../helpers/player/memory-recordings.js";

const BOUNDED = { timeout: 30_000 };
const pause = (milliseconds: number) => new Promise((resolve) => setTimeout(resolve, milliseconds));
// One turn of the event loop: the in-memory recordings' work, all on microtasks, is done after it.
const turn = () => new Promise((resolve) => setImmediate(resolve));
const SCRIPT = [
  'let first = askChoice "Red", "Blue"',
  'say "First: ${first}.", instant',
  'let second = askChoice "Left", "Right"',
  'say "Second: ${second}.", instant',
  "exit",
].join("\n");

// The browser's key range, which Node lacks: the stand-in database below reads the bounds it gives.
if (!("IDBKeyRange" in globalThis))
  Object.assign(globalThis, {
    IDBKeyRange: { bound: (lower: number, upper: number) => ({ lower, upper }) },
  });

/** A recorder on a stand-in database whose rows it keeps, at `budget`, with locks held one at a time. */
function recorder(budget?: number) {
  const stored = new Map<number, unknown>();
  const holders = new Map<string, Promise<void>>();
  const db = {
    close() {},
    createObjectStore: () => ({ put() {} }),
    transaction() {
      const made = {
        oncomplete: () => {},
        objectStore: () => ({
          add: (row: { ordinal: number }) => void stored.set(row.ordinal, row),
          // A row put without a key is a thinned payload's stub; the journal's end is put by its key.
          put: (row: { ordinal: number }, key?: unknown) =>
            void (key === undefined && stored.set(row.ordinal, row)),
          get: () => ({ result: undefined }),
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
        holders.set(
          name,
          granted.then(
            () => void holders.delete(name),
            () => void holders.delete(name),
          ),
        );
        return granted;
      },
    },
    uuid: () => crypto.randomUUID(),
    digest: async () => "test",
  };
  const page = new PageRecorder(standIn<RecordingEnvironment>(env), "scope", BUILD, budget);
  const snapshot = () => ({
    head: recordingHead("scope", BUILD),
    rows: [...stored].sort(([a], [b]) => a - b).map(([, row]) => structuredClone(row)),
  });
  return { page, snapshot };
}

test(
  "a page past its budget puts each stub over its payload, holds no more text, and seeks its first point",
  BOUNDED,
  async () => {
    // Each answer adds to the state, so that its saves take most of the recording.
    const script = `let xs = []\nlet n = 0\nwhile n < 20 {\n    let answer = askChoice "Next", "Again"\n    for i in 1..=50 {\n        xs.add("${"x".repeat(40)}")\n    }\n    n = n + 1\n}\nexit`;
    const build = served(script);
    const play = async (budget?: number) => {
      const { page, snapshot } = recorder(budget);
      const live = createInProcessBackend(BUILD, {
        journal: page.connection(),
        packageBuild: build.loader,
        saves: new EverySave(),
      });
      const plan = await preparedBuild(live, build.release);
      page.begin();
      const points: PlayerSession[] = [];
      let shown = await live.start(plan, START, false);
      for (;;) {
        shown = live.latest(shown) ?? shown;
        page.witness(shown);
        const foreground = playerRuntimeForeground(shown);
        if (foreground?.kind !== "choose") break;
        points.push(shown);
        await answeringBridge(live).request(shown, "selectChoice", {
          actionId: activePlayerRuntimeInteraction(shown.state)!.actionId,
          optionId: foreground.options[0]!.id,
          input: "button",
        });
      }
      await pause(20);
      const rows = snapshot().rows;
      const text = rows.reduce<number>((sum, row) => sum + JSON.stringify(row).length, 0);
      return { page, snapshot, points, shown, rows, text };
    };
    const whole = await play();
    const budget = Math.floor(whole.text / 3);
    const thin = await play(budget);
    assert.ok(thin.text <= budget, `${thin.text} > ${budget}`);
    assert.ok(thin.rows.some((row) => isRecord(row) && row["kind"] === "thinned"));
    assert.equal(thin.rows.length, whole.rows.length);
    const seeks = createRewindSeeks({
      recorder: thin.page,
      openWorker: () => seekWorker(thin.snapshot, build.loader),
      build: BUILD,
    });
    // The first point is served by Start's save, which thinning keeps.
    const [point] = thin.points;
    const found = await seeks.seek(seeks.witnessRow(point!)!, thin.shown);
    assert.ok(typeof found === "object", String(found));
    assert.equal(
      activePlayerRuntimeInteraction(found.session.state)?.actionId,
      activePlayerRuntimeInteraction(point!.state)?.actionId,
    );
    found.release();
    void seeks.end();
  },
);

/**
 * A page's recording of `SCRIPT` to its first ask, kept there (`captureKeep`), and, where `further`, one answer more:
 * the browser's recordings, the recording's name, and the keep a later page's Continue takes.
 */
async function kept(further: boolean, opening?: (name: string) => Promise<void>) {
  const browser = memoryRecordings(opening);
  const page = new PageRecorder(standIn<RecordingEnvironment>(browser.env()), "scope", BUILD);
  const build = served(SCRIPT);
  const live = createInProcessBackend(BUILD, {
    journal: page.connection(),
    packageBuild: build.loader,
    saves: new SaveSpacing(() => 0),
  });
  const plan = await preparedBuild(live, build.release);
  page.begin();
  const started = await live.start(plan, START, false);
  page.witness(started);
  const read = await live.readRecorded(started, "captureKeep", { plan: null });
  assert.ok(read.result.kind === "captured");
  const link = page.link(read.receipt);
  assert.ok(link !== null);
  const keep = { link, snapshotJson: read.result.snapshotJson, events: [...started.events] };
  if (further) {
    const foreground = playerRuntimeForeground(started);
    assert.ok(foreground?.kind === "choose");
    await answeringBridge(live).request(started, "selectChoice", {
      actionId: activePlayerRuntimeInteraction(started.state)!.actionId,
      optionId: foreground.options[0]!.id,
      input: "button",
    });
  }
  await turn();
  const [name] = browser.names();
  return { browser, name: name!, keep, build };
}

/** The UTF-16 units of the rows of recording `name` through the keep's cut. */
const textOf = (browser: ReturnType<typeof memoryRecordings>, name: string, through: number) =>
  browser
    .rows(name)
    .slice(0, through)
    .reduce<number>((sum, row) => sum + JSON.stringify(row).length, 0);

test(
  "a Continue in its keep's recording counts the text through its cut: a row past the budget is not written, and the recording stops (#3040 comment 94112)",
  BOUNDED,
  async () => {
    const { browser, name, keep } = await kept(false);
    // A later page, the earlier one closed: its budget one unit above the cut's text.
    const page = new PageRecorder(
      standIn<RecordingEnvironment>(browser.env()),
      "scope",
      BUILD,
      textOf(browser, name, keep.link.ordinal) + 1,
    );
    const stops: string[] = [];
    page.listen({ stopped: () => void stops.push("stopped"), replaced: () => {} });
    page.prepare(keep);
    await turn();
    page.begin(keep);
    await turn();
    assert.deepEqual(
      [browser.names(), browser.rows(name).length, browser.head(name), stops],
      [[name], keep.link.ordinal, { ...keep.link, stopped: true }, ["stopped"]],
    );
  },
);

test(
  "a Continue that copies an older cut keeps no row of its own the copy has no room for, nor a witness of one (#3040 comment 94112)",
  BOUNDED,
  async () => {
    // A database made once the Continue began, its copy's, opens only once its session has shown its first publication.
    let begun = false;
    let open = () => {};
    const shown = new Promise<void>((resolve) => (open = resolve));
    const { browser, name, keep, build } = await kept(true, async () => {
      if (begun) await shown;
    });
    const page = new PageRecorder(
      standIn<RecordingEnvironment>(browser.env()),
      "scope",
      BUILD,
      textOf(browser, name, keep.link.ordinal) + 1,
    );
    page.prepare(keep);
    await turn();
    const live = createInProcessBackend(BUILD, {
      journal: page.connection(),
      packageBuild: build.loader,
      saves: new SaveSpacing(() => 0),
    });
    // A connection made before the Continue, which it records from.
    const plan = await preparedBuild(live, build.release);
    begun = true;
    page.begin(keep);
    const started = await live.start(plan, START, false);
    page.witness(started);
    assert.equal(typeof page.witnessRow(started), "number", "witnessed while the copy is made");
    open();
    await turn();
    const copy = browser.names().find((named) => named !== name)!;
    const end = browser.head(copy);
    assert.deepEqual(
      [page.witnessRow(started), browser.rows(copy).length, isRecord(end) && end["stopped"]],
      [null, keep.link.ordinal, true],
    );
  },
);

/** `value` as a `T` whose members the code under test reaches only where `value` gives them. */
function standIn<T>(value: Readonly<Record<string, unknown>>): T {
  // EVIDENCE: fixture: the stand-in database's rows are the recording's, and the recorder reaches only what it gives.
  return value as T;
}

/** A seek Worker's host and its client on one channel, reading `snapshot` as the lease's read. */
function seekWorker(
  snapshot: () => Readonly<Record<string, unknown>>,
  artifacts: ReturnType<typeof served>["loader"],
) {
  let toHost: ((data: unknown) => void) | null = null;
  let toPage: ((data: unknown) => void) | null = null;
  queueMicrotask(() => toPage?.({ kind: "alive" }));
  const read = async () => standIn<RecordingSnapshot>(snapshot());
  startRecoveryHost(
    {
      post: (message) => queueMicrotask(() => toPage?.(structuredClone(message))),
      listen: (listener) => (toHost = listener),
    },
    { read, build: BUILD, artifacts },
  );
  return new RecoveryWorker({
    post: (message: ToRecovery) => queueMicrotask(() => toHost?.(structuredClone(message))),
    listen: (listener) => (toPage = listener),
    onFailure: () => {},
    gone: () => new Promise<void>(() => {}),
    terminate: () => {},
  });
}

test(
  "a Back's seek on the page's own recording shows the point's state, and a later Back another",
  BOUNDED,
  async () => {
    const { page, snapshot } = recorder();
    const build = served(SCRIPT);
    const live = createInProcessBackend(BUILD, {
      journal: page.connection(),
      packageBuild: build.loader,
      // The Worker's own spacing: a save at Start, and then once the work since reaches its bound.
      saves: new SaveSpacing(),
    });
    const plan = await preparedBuild(live, build.release);
    page.begin();
    const shown: PlayerSession[] = [];
    const show = (session: PlayerSession) => {
      const latest = live.latest(session) ?? session;
      page.witness(latest);
      shown.push(latest);
      return latest;
    };
    // The point is the publication that first presented the ask, as the rewind owner follows it.
    const presented = show(await live.start(plan, START, false));
    let started = presented;
    // As the Playroom with Debug on: the script's setting, and the clock's observations.
    await live.request(started, "setDebugMode", { on: true });
    started = show(started);
    await live.request(started, "observeTime", { atMs: 500, media: [] });
    started = show(started);
    const choose = async (session: PlayerSession, label: string) => {
      const foreground = playerRuntimeForeground(session);
      assert.ok(foreground?.kind === "choose");
      const optionId = foreground.options.find((each) => each.label === label)!.id;
      const actionId = activePlayerRuntimeInteraction(session.state)!.actionId;
      // The player's answer, which only a counting section sends in the Playroom.
      await answeringBridge(live).request(session, "selectChoice", {
        actionId,
        optionId,
        input: "button",
      });
      return show(session);
    };
    const second = await choose(started, "Red");
    assert.deepEqual(says(second.events), ["First: Red."]);
    // The hold pins the store's latest publication, which the page has not shown yet: an observation applied meanwhile.
    await live.request(second, "observeTime", { atMs: 900, media: [] });
    const pinned = live.latest(second)!;
    assert.notEqual(pinned, second);
    const seeks = createRewindSeeks({
      recorder: page,
      openWorker: () => seekWorker(snapshot, build.loader),
      build: BUILD,
    });
    const first = await seeks.seek(seeks.witnessRow(presented)!, pinned);
    assert.ok(typeof first === "object", `the first point: ${String(first)}`);
    assert.deepEqual(says(first.session.events), []);
    assert.equal(
      activePlayerRuntimeInteraction(first.session.state)?.actionId,
      activePlayerRuntimeInteraction(started.state)?.actionId,
    );
    const later = await seeks.seek(seeks.witnessRow(second)!, pinned);
    assert.ok(typeof later === "object", `the second point: ${String(later)}`);
    assert.deepEqual(says(later.session.events), ["First: Red."]);
    first.release();
    later.release();
    void seeks.end();
  },
);

test(
  "the hold's end while its seek reads asks the lease back; the recording's writes wait until the read closes",
  BOUNDED,
  async () => {
    const { page, snapshot } = recorder();
    const build = served(SCRIPT);
    const live = createInProcessBackend(BUILD, {
      journal: page.connection(),
      packageBuild: build.loader,
      saves: new SaveSpacing(),
    });
    const plan = await preparedBuild(live, build.release);
    page.begin();
    const point = await live.start(plan, START, false);
    page.witness(point);
    const order: string[] = [];
    const reading = Promise.withResolvers<void>();
    const asked = Promise.withResolvers<void>();
    const close = Promise.withResolvers<void>();
    const seeks = createRewindSeeks({
      recorder: page,
      build: BUILD,
      openWorker: () => {
        let toHost: ((data: unknown) => void) | null = null;
        let toPage: ((data: unknown) => void) | null = null;
        queueMicrotask(() => toPage?.({ kind: "alive" }));
        startRecoveryHost(
          {
            post: (message) => queueMicrotask(() => toPage?.(structuredClone(message))),
            listen: (listener) => (toHost = listener),
          },
          {
            build: BUILD,
            artifacts: build.loader,
            read: async (_name, _through, signal) => {
              signal.addEventListener(
                "abort",
                () => {
                  order.push("lease asked back");
                  asked.resolve();
                },
                { once: true },
              );
              reading.resolve();
              await close.promise;
              order.push("read closed");
              signal.throwIfAborted();
              return standIn<RecordingSnapshot>(snapshot());
            },
          },
        );
        return new RecoveryWorker({
          post: (message: ToRecovery) => queueMicrotask(() => toHost?.(structuredClone(message))),
          listen: (listener) => (toPage = listener),
          onFailure: () => {},
          gone: () => new Promise<void>(() => {}),
          terminate: () => void order.push("Worker ended"),
        });
      },
    });
    const seeking = seeks.seek(seeks.witnessRow(point)!, point);
    await reading.promise;
    const before = snapshot().rows.length;
    void seeks.end();
    await asked.promise;
    const revoked = page.revokeLoss();
    await live.request(point, "observeTime", { atMs: 250, media: [] });
    assert.equal(snapshot().rows.length, before, "the live session's writes wait");
    close.resolve();
    assert.equal(await seeking, "failed");
    await revoked;
    assert.ok(snapshot().rows.length > before, "and go on once the read closed");
    assert.deepEqual(order, ["lease asked back", "read closed", "Worker ended"]);
  },
);
