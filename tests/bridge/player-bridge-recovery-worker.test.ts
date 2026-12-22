// The recovery Worker after a lost engine Worker (#3040 part 5a-2, design round 11 steps 2 to 4): the page lends one
// cut, the Worker's read of it closes before recovery runs, and the page then reads only Debug's view of the point. Run
// in process, with the page's client and the Worker's host on two ends of one channel and a stand-in for the read.

import assert from "node:assert/strict";
import test from "node:test";

import { RecoveryWorker } from "../../player/debug/recovery-worker/recovery-client.js";
import { startRecoveryHost } from "../../player/debug/recovery-worker/recovery-host.js";
import type { ToRecovery } from "../../player/debug/recovery-worker/recovery-protocol.js";
import type { DebugViewRequest } from "../../player/debug/debug-view.js";
import type { RecordingSnapshot } from "../../player/persistence/debug-recording/recording-facts.js";
import type { ArtifactSource } from "../../player/debug/replay-host.js";
import { isRecord } from "../../src/values/records.js";
import { BUILD, observe, opOf, record, served } from "../helpers/bridge/debug-recordings.js";

// A promise of the code under test that never settles fails the test instead of holding the run.
const BOUNDED = { timeout: 30_000 };
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

const SCRIPT = 'let x = 3\nsay "a", instant\nwait 10 s\nx = 4\nsay "b", instant\nwait 10 s\nexit';
const VARIABLES: DebugViewRequest = {
  messages: null,
  selected: null,
  variables: { filter: "", pages: {} },
  image: false,
  trees: {},
};

/**
 * The page's client and the Worker's host on one channel, the host reading with `read` and loading builds through
 * `artifacts`, after the Worker said it holds the lock of its life (`alive`, which its entry sends); `events` in their
 * order, the kinds of message the host `received`, and `vanish`, which ends the Worker without a word.
 */
function connected(
  read: (signal: AbortSignal) => Promise<RecordingSnapshot>,
  artifacts: ArtifactSource,
) {
  const events: string[] = [];
  const received: unknown[] = [];
  let toHost: ((data: unknown) => void) | null = null;
  let toPage: ((data: unknown) => void) | null = null;
  let vanish = () => {};
  queueMicrotask(() => toPage?.({ kind: "alive" }));
  startRecoveryHost(
    {
      post: (message) => queueMicrotask(() => toPage?.(structuredClone(message))),
      listen: (listener) =>
        (toHost = (data) => {
          received.push(isRecord(data) ? data["kind"] : data);
          listener(data);
        }),
    },
    { read: (_name, _through, signal) => read(signal), build: BUILD, artifacts },
  );
  const worker = new RecoveryWorker({
    post: (message: ToRecovery) => queueMicrotask(() => toHost?.(structuredClone(message))),
    listen: (listener) => (toPage = listener),
    onFailure: () => {},
    gone: () => new Promise<void>((resolve) => (vanish = resolve)),
    terminate: () => events.push("terminated"),
  });
  void worker.returned.then((read) => events.push(`returned ${read}`));
  void worker.recovered.then((point) => events.push(`recovered ${point?.witness ?? null}`));
  return { worker, events, received, vanish: () => vanish() };
}

test(
  "a lent cut is read and closed before recovery runs, and Debug views the point it recovers",
  BOUNDED,
  async () => {
    const build = served(SCRIPT);
    const recorded = await record(
      SCRIPT,
      async ({ live, started, shown }) => {
        await observe(live, started, 10_000);
        shown();
      },
      { everySave: true, loader: build.loader, release: build.release },
    );
    const last = recorded.witnesses.at(-1)!;
    const start = recorded.rows.find((row) => opOf(row) === "start");
    assert.ok(start?.kind === "request");
    const { worker, events, received } = connected(async () => {
      events.push("read");
      return recorded.snapshot;
    }, build.loader);
    const early = worker.view(VARIABLES);
    await settle();
    assert.deepEqual(
      received,
      ["view"],
      "what the page sent before the Worker listened reaches it",
    );
    assert.equal(await early, null, "nothing is viewed before a point");
    worker.lease("recording", recorded.rows.length, { connection: "c1", id: start.id });
    const point = await worker.recovered;
    assert.deepEqual(events, ["read", "returned true", `recovered ${last}`]);
    assert.equal(point?.witness, last);
    const view = await worker.view(VARIABLES);
    assert.equal(view?.traceId, null);
    assert.equal(view?.revision, point?.revision);
    const values = view?.variables
      ?.flatMap((group) => group.variables)
      .map(({ name, value }) => `${name} ${value}`);
    assert.deepEqual(values, ["x 4"]);
  },
);

test(
  "a lease returned early closes its read, or before the Worker listens reads nothing, and recovers and views nothing",
  BOUNDED,
  async () => {
    const unheard = connected(
      async () => {
        unheard.events.push("read");
        return Promise.reject(new Error("not read"));
      },
      () => Promise.reject(new Error("No build is loaded.")),
    );
    unheard.worker.lease("recording", 10, { connection: "c1", id: 1 });
    unheard.worker.return();
    assert.equal(await unheard.worker.returned, false);
    assert.deepEqual(unheard.events, ["terminated", "returned false", "recovered null"]);

    const lent: { signal?: AbortSignal } = {};
    const { worker, events } = connected(
      (signal) =>
        new Promise((_resolve, reject) => {
          events.push("read");
          lent.signal = signal;
          signal.addEventListener("abort", () => reject(new Error("returned")));
        }),
      // A read returned early replays nothing.
      () => Promise.reject(new Error("No build is loaded.")),
    );
    worker.lease("recording", 10, { connection: "c1", id: 1 });
    await settle();
    worker.return();
    await settle();
    assert.equal(lent.signal?.aborted, true, "the return aborts the Worker's read");
    assert.equal(await worker.recovered, null);
    assert.equal(await worker.view(VARIABLES), null);
    assert.deepEqual(events, ["read", "returned false", "recovered null"]);
  },
);

test(
  "a Worker gone without a word, its read open and a return unanswered, has returned its lease, recovered nothing and views nothing",
  BOUNDED,
  async () => {
    const { worker, events, vanish } = connected(
      () => {
        events.push("read");
        return new Promise(() => {});
      },
      () => Promise.reject(new Error("No build is loaded.")),
    );
    worker.lease("recording", 10, { connection: "c1", id: 1 });
    await settle();
    const asked = worker.view(VARIABLES);
    worker.return();
    await settle();
    assert.deepEqual(events, ["read"], "nothing settles while the Worker lives");
    vanish();
    assert.equal(await worker.returned, false);
    assert.equal(await asked, null);
    assert.deepEqual(events, ["read", "terminated", "returned false", "recovered null"]);
  },
);
