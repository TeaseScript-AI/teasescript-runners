// Debug's rewind's seek Worker (#3040 row 6a, ruling 83880): the page lends one cut to a recovery Worker of its own,
// which reads it once and seeks each point asked for to its exact witness, each served on a channel of its own. Run in
// process, with the page's client and the Worker's host on two ends of one channel, over a recording made through the
// bridge.

import assert from "node:assert/strict";
import test from "node:test";

import { RecoveryWorker } from "../../player/debug/recovery-worker/recovery-client.js";
import { startRecoveryHost } from "../../player/debug/recovery-worker/recovery-host.js";
import type { ToRecovery } from "../../player/debug/recovery-worker/recovery-protocol.js";
import type { ArtifactSource } from "../../player/debug/replay-host.js";
import { openBridge } from "../../player/engine-bridge/client.js";
import type { RecordingSnapshot } from "../../player/persistence/debug-recording/recording-facts.js";
import { PlayerBridge } from "../../player/runtime/player-bridge.js";
import {
  altered,
  BUILD,
  observe,
  opOf,
  record,
  says,
  served,
} from "../helpers/bridge/debug-recordings.js";

// A promise of the code under test that never settles fails the test instead of holding the run.
const BOUNDED = { timeout: 30_000 };

const SCRIPT =
  'say "a", instant\nwait 10 s\nsay "b", instant\nwait 10 s\nsay "c", instant\nwait 10 s\nexit';

/** The page's client and the Worker's host on one channel, the host reading `snapshot` and loading through `artifacts`. */
function connected(snapshot: RecordingSnapshot, artifacts: ArtifactSource) {
  let toHost: ((data: unknown) => void) | null = null;
  let toPage: ((data: unknown) => void) | null = null;
  queueMicrotask(() => toPage?.({ kind: "alive" }));
  startRecoveryHost(
    {
      post: (message) => queueMicrotask(() => toPage?.(structuredClone(message))),
      listen: (listener) => (toHost = listener),
    },
    { read: async () => snapshot, build: BUILD, artifacts },
  );
  return new RecoveryWorker({
    post: (message: ToRecovery) => queueMicrotask(() => toHost?.(structuredClone(message))),
    listen: (listener) => (toPage = listener),
    onFailure: () => {},
    gone: () => new Promise<void>(() => {}),
    terminate: () => {},
  });
}

/** The session a found point serves, opened on its channel as the page opens it (`rewindSeeks.ts`). */
async function opened(worker: RecoveryWorker, witness: number) {
  const answer = await worker.seek(witness);
  assert.equal(answer.kind, "found");
  if (answer.kind !== "found") throw new Error("unreachable");
  const { client, ready } = openBridge(answer.port, BUILD);
  await ready;
  return new PlayerBridge(client).open(answer.session, answer.introduction);
}

test(
  "each point sought from one read is its exact witness; a failed later seek leaves the earlier point's channel serving",
  BOUNDED,
  async () => {
    const build = served(SCRIPT);
    const recorded = await record(
      SCRIPT,
      async ({ live, started, shown }) => {
        for (const atMs of [10_000, 20_000]) {
          await observe(live, started, atMs);
          shown();
        }
      },
      { everySave: true, loader: build.loader, release: build.release },
    );
    const [first, second, third] = recorded.witnesses;
    assert.ok(
      first !== undefined &&
        second !== undefined &&
        third !== undefined &&
        recorded.witnesses.length === 3,
    );
    const start = recorded.rows.find((row) => opOf(row) === "start");
    assert.ok(start?.kind === "request");
    const snapshot = altered(recorded.snapshot, (rows) => {
      rows[third - 1]!.publication = "0".repeat(64);
    });
    const worker = connected(snapshot, build.loader);
    worker.lease("recording", recorded.rows.length, { connection: "c1", id: start.id }, true);
    assert.equal(await worker.returned, true, "the read closed, its lease returned");
    // Each point is the witness asked for, not the newest reachable one.
    const earlier = await opened(worker, first);
    assert.deepEqual(says(earlier.events), ["a"]);
    const later = await opened(worker, second);
    assert.deepEqual(says(later.events), ["a", "b"]);
    // A point no save of the read proves is refused; the earlier point's host still answers.
    assert.equal((await worker.seek(recorded.rows.length + 5)).kind, "gone");
    const failed = await worker.seek(third);
    assert.equal(failed.kind, "failed", JSON.stringify(failed));
    const answered = await earlier.connection.debugView(
      earlier,
      { messages: null, selected: null, variables: null, image: false, trees: {} },
      null,
    );
    assert.equal(answered.revision, earlier.revision);
    worker.terminate();
  },
);
