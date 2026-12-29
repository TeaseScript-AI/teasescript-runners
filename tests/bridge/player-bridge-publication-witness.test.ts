import assert from "node:assert/strict";
import test, { before } from "node:test";

import { connectionJournal } from "../../player/persistence/debug-recording/page-recorder.js";
import { PublicationWitnesses } from "../../player/persistence/debug-recording/publication-witness.js";
import {
  RecordingJournal,
  type WireRow,
} from "../../player/persistence/debug-recording/recording-journal.js";
import { textSha256 } from "../../src/runtime/values/sha256.js";
import { DEFAULT_TEMPORAL_CONTEXT } from "../../src/temporal.js";
import { createInProcessBackend } from "../helpers/bridge/in-process.js";
import { preparedBuild, servedBuilds } from "../helpers/player/generated-builds.js";

// The page's witness of each publication the Playroom accepts for display (#3040, design report comment 64190): in the
// recording its reply's receipt went to, after its lineage's new events, with the journal's rolling digest before it.
const BUILD = { commit: null, dirty: null, mode: null, appVersion: null };
const START = { wallClockMs: 0, temporalContext: DEFAULT_TEMPORAL_CONTEXT };
const SCRIPT = 'say "a", instant\nwait 10 s\nsay "b", instant\nexit';
let SERVED: ReturnType<typeof servedBuilds>;
before(() => {
  SERVED = servedBuilds(SCRIPT);
});

test("each accepted publication is witnessed after its lineage's new events, and names its receipt and prefix", async () => {
  const journal = new RecordingJournal(Infinity, () => {}, { build: BUILD });
  const written: WireRow[] = [];
  journal.bind({ add: (rows) => Promise.resolve(void written.push(...rows)) });
  const bridge = createInProcessBackend(BUILD, {
    packageBuild: SERVED.loader,
    journal: connectionJournal("c1", () => journal),
  });
  const witnesses = new PublicationWitnesses(() => "l1");
  const started = await bridge.start(await preparedBuild(bridge, SERVED.of(SCRIPT)), START, false);
  witnesses.witness(started);
  // The Playroom may accept the publication it shows again: it is witnessed once.
  witnesses.witness(started);
  // A call view merged into it, as Debug's Now tab asks, shows the same engine publication: no witness of its own.
  witnesses.witness((await bridge.viewCalls(started, true))!);
  // A store's sessions share its events, which grow with each publication: the witness reads them when it is made.
  const startEvents = started.events.length;
  await bridge.request(started, "observeTime", { atMs: 5_000, media: [] });
  // First shown with a call view merged into it: the witness is of the publication beneath, by its own reply.
  const waiting = (await bridge.viewCalls(started, false))!;
  witnesses.witness(waiting);
  await bridge.request(started, "observeTime", { atMs: 10_500, media: [] });
  const ended = bridge.latest(started)!;
  witnesses.witness(ended);
  await journal.settled();

  const page = written.flatMap((row) =>
    row.kind === "events"
      ? [`events ${row.lineage} ${row.from}..${row.through}`]
      : row.kind === "witness"
        ? [`witness ${row.lineage} r${row.revision} e${row.events} ${"presentation" in row}`]
        : [],
  );
  assert.deepEqual(page, [
    `events l1 0..${startEvents}`,
    `witness l1 r${started.revision} e${startEvents} true`,
    // No new events, and neither first nor terminal: the witness alone, without its presentation.
    `witness l1 r${waiting.revision} e${startEvents} false`,
    `events l1 ${startEvents}..${ended.events.length}`,
    `witness l1 r${ended.revision} e${ended.events.length} true`,
  ]);
  // Each witness names the reply row that brought its publication, and the digest of every row before it.
  const ops: string[] = [];
  let prefix = textSha256(JSON.stringify({ build: BUILD }));
  for (const row of written) {
    if (row.kind === "witness") {
      const reply = written.find((other) => other.ordinal === row.receipt.ordinal);
      const request = written.find(
        (other) => other.kind === "request" && other.id === row.receipt.id,
      );
      assert.ok(reply?.kind === "reply" && reply.reply.ok);
      assert.deepEqual([reply.id, reply.connection], [row.receipt.id, row.receipt.connection]);
      const op = JSON.stringify(request)?.match(/"op":"(\w+)"/u)?.[1] ?? "none";
      ops.push(op);
      // An observation's reply names the revision and event cursor of the view it published.
      if (op === "observeTime")
        assert.deepEqual(
          [reply.reply.revision, reply.reply.eventsThrough],
          [row.revision, row.events],
        );
      assert.equal(row.prefix, prefix);
    }
    prefix = textSha256(`${prefix}\n${JSON.stringify(row)}`);
  }
  assert.deepEqual(ops, ["start", "observeTime", "observeTime"]);
  assert.equal(journal.prefix, prefix);
});

test("a publication whose reply went to no recording is not witnessed", async () => {
  const journal = new RecordingJournal(Infinity, () => {}, { build: BUILD });
  const written: WireRow[] = [];
  journal.bind({ add: (rows) => Promise.resolve(void written.push(...rows)) });
  let current: RecordingJournal | null = null;
  const bridge = createInProcessBackend(BUILD, {
    packageBuild: SERVED.loader,
    journal: connectionJournal("c1", () => current),
  });
  const started = await bridge.start(await preparedBuild(bridge, SERVED.of(SCRIPT)), START, false);
  current = journal;
  new PublicationWitnesses(() => "l1").witness(started);
  await journal.settled();
  assert.deepEqual(written, []);
});

test("a publication's digest leaves out what is local to its connection: two connections' runs give the same", async () => {
  const digests: string[] = [];
  for (const [connection, earlier] of [
    ["c1", 0],
    ["c2", 1],
  ] as const) {
    const journal = new RecordingJournal(Infinity, () => {}, { build: BUILD });
    const written: WireRow[] = [];
    journal.bind({ add: (rows) => Promise.resolve(void written.push(...rows)) });
    const bridge = createInProcessBackend(BUILD, {
      packageBuild: SERVED.loader,
      journal: connectionJournal(connection, () => journal),
    });
    const witnesses = new PublicationWitnesses(() => "l1");
    // A session started before on the second connection gives its plan token and session ID other values.
    for (let before = 0; before < earlier; before += 1)
      await bridge.start(await preparedBuild(bridge, SERVED.of(SCRIPT)), START, false);
    const started = await bridge.start(
      await preparedBuild(bridge, SERVED.of(SCRIPT)),
      START,
      false,
    );
    witnesses.witness(started);
    await journal.settled();
    digests.push(...written.flatMap((row) => (row.kind === "witness" ? [row.publication] : [])));
  }
  assert.deepEqual([digests.length, digests[1]], [2, digests[0]]);
});
