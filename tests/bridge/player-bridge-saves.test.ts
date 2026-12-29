import assert from "node:assert/strict";
import test, { before } from "node:test";

import { SaveSpacing } from "../../player/engine-bridge/save-spacing.js";
import { type PrepareResult, playerOpsContext } from "../../player/engine-bridge/player-ops.js";
import { type WireJournal } from "../../player/engine-bridge/client.js";
import {
  connectionJournal,
  PageRecorder,
} from "../../player/persistence/debug-recording/page-recorder.js";
import { PublicationWitnesses } from "../../player/persistence/debug-recording/publication-witness.js";
import {
  RecordingJournal,
  type WireRow,
} from "../../player/persistence/debug-recording/recording-journal.js";
import { textSha256 } from "../../src/text-hash.js";
import { DEFAULT_TEMPORAL_CONTEXT } from "../../src/temporal.js";
import {
  activePlayerRuntimeInteraction,
  playerRuntimeForeground,
} from "../../player/runtime/runtime-view.js";
import { createInProcessBackend } from "../helpers/bridge/in-process.js";
import {
  buildId,
  generatedBuildOf,
  preparedBuild,
  servedBuilds,
} from "../helpers/player/generated-builds.js";
import { answeringBridge } from "../helpers/bridge/untyped.js";

// The Worker's saves of a session in Debug's recording (#3040 pull request 3): each after the reply it saves, spaced by
// work, none while a catch-up is in flight; its descriptor apart from its payload.
const BUILD = { commit: null, dirty: null, mode: null, appVersion: null };
const START = { wallClockMs: 0, temporalContext: DEFAULT_TEMPORAL_CONTEXT };
const SCRIPT = 'say "a", instant\nwait 10 s\nsay "b", instant\nwait 10 s\nexit';
let SERVED: ReturnType<typeof servedBuilds>;
before(() => {
  SERVED = servedBuilds(SCRIPT);
});

/**
 * A journal that keeps what it writes, and the journals of connections into it (`c1`'s, and `wireOf` others'), whose
 * witnesses are `witnesses`'; `opOf` gives the op of a connection's request.
 */
function recording(witnesses = new PublicationWitnesses(() => "l1")) {
  const journal = new RecordingJournal(Infinity, () => {}, { build: BUILD });
  const written: WireRow[] = [];
  journal.bind({ add: (rows) => Promise.resolve(void written.push(...rows)) });
  const wireOf = (connection: string) =>
    connectionJournal(
      connection,
      () => journal,
      (at, from, session) => witnesses.latest(at, from, session),
    );
  const opOf = (id: number, connection = "c1") =>
    JSON.stringify(
      written.find(
        (row) => row.kind === "request" && row.connection === connection && row.id === id,
      ),
    )?.match(/"op":"(\w+)"/u)?.[1];
  return { journal, written, wire: wireOf("c1"), wireOf, opOf };
}

/** The journal's rolling digest through `rows` (`RecordingJournal`): a save's payload adds none. */
const prefixOf = (rows: readonly WireRow[]) =>
  rows.reduce(
    (prefix, row) =>
      row.kind === "savePayload" ? prefix : textSha256(`${prefix}\n${JSON.stringify(row)}`),
    textSha256(JSON.stringify({ build: BUILD })),
  );

test("a session's save follows the reply it saves: Start's, then once the work since reaches its bound, not while a catch-up is in flight nor once the script ended", async () => {
  const witnesses = new PublicationWitnesses(() => "l1");
  const { journal, written, wire, opOf } = recording(witnesses);
  // Each reading of the clock moves it on by 5 ms: a request's work is 5 ms, and a save takes 5 ms, which puts the
  // next one due at 20 ms of work.
  let clock = 0;
  const bridge = createInProcessBackend(BUILD, {
    packageBuild: SERVED.loader,
    journal: wire,
    saves: new SaveSpacing(() => (clock += 5)),
  });
  const started = await bridge.start(await preparedBuild(bridge, SERVED.of(SCRIPT)), START, false);
  // The Playroom shows Start's publication: the later saves name its witness.
  witnesses.witness(started);
  for (const atMs of [1_000, 2_000, 3_000])
    await bridge.request(started, "observeTime", { atMs, media: [] });
  // Due with this one, which begins a catch-up: no save until it is adopted.
  await bridge.request(started, "beginCatchUp", { targetMs: 10_500 });
  assert.equal(await bridge.request(started, "stepCatchUp", { budgetMs: 60_000 }), "done");
  await bridge.request(started, "adoptCatchUp", null);
  for (const atMs of [11_000, 12_000, 13_000])
    await bridge.request(started, "observeTime", { atMs, media: [] });
  // Due again with this one, which ends the script: no save.
  await bridge.request(started, "observeTime", { atMs: 21_000, media: [] });
  assert.equal(bridge.latest(started)!.state.status, "halted");
  await journal.settled();

  const saves = written.flatMap((row, index) => (row.kind === "save" ? [{ row, index }] : []));
  assert.deepEqual(
    saves.map(({ row }) => opOf(row.receipt.id)),
    ["start", "adoptCatchUp"],
  );
  // The work of the request each save follows: none at Start, and the adoption's 5 ms.
  assert.deepEqual(
    saves.map(({ row }) => row.closing),
    [0, 5],
  );
  const witness = written.find((row) => row.kind === "witness")!.ordinal;
  for (const { row, index } of saves) {
    const reply = written[index - 1];
    const payload = written[index + 1];
    assert.ok(reply?.kind === "reply" && reply.reply.ok);
    assert.ok(payload?.kind === "savePayload" && payload.descriptor === row.ordinal);
    const { receipt, session, revision, delivered, digest } = row;
    const { context, save } = payload;
    assert.deepEqual(
      [
        receipt,
        session,
        row.witness,
        row.prefix,
        revision,
        delivered,
        digest,
        context["planToken"],
      ],
      [
        { connection: "c1", id: reply.id, ordinal: reply.ordinal },
        started.id,
        opOf(reply.id) === "start" ? null : witness,
        prefixOf(written.slice(0, index)),
        reply.reply.revision,
        reply.reply.eventsThrough,
        // The stored digest's form, written out: the JSON of these fields, in this order.
        textSha256(
          JSON.stringify({ id: reply.id, session: started.id, revision, delivered, context, save }),
        ),
        started.planToken,
      ],
    );
  }
  // The catch-up's step records how far it went: its two steps, to each wait's end and to the target.
  const step = written.find((row) => row.kind === "reply" && opOf(row.id) === "stepCatchUp");
  assert.ok(step?.kind === "reply" && step.reply.ok);
  assert.equal(step.reply.progress, 2);
});

test("a later save of the same state at another cursor has another digest, and a save names only its connection's witness", async () => {
  const witnesses = new PublicationWitnesses(() => "l1");
  const first = recording(witnesses);
  let clock = 0;
  const bridge = createInProcessBackend(BUILD, {
    packageBuild: SERVED.loader,
    journal: first.wire,
    saves: new SaveSpacing(() => (clock += 5)),
  });
  const plan = await preparedBuild(bridge, SERVED.of(SCRIPT));
  const started = await bridge.start(plan, START, false);
  witnesses.witness(started);
  // Viewless replies that change nothing: the fourth's save holds Start's state.
  for (let turn = 0; turn < 4; turn += 1) await bridge.viewCalls(started, false);
  const other = createInProcessBackend(BUILD, {
    packageBuild: SERVED.loader,
    // A second connection into the same journal, whose session has the same ID and nothing witnessed.
    journal: first.wireOf("c2"),
    saves: new SaveSpacing(() => 0),
  });
  const again = await other.start(await preparedBuild(other, SERVED.of(SCRIPT)), START, false);
  assert.equal(again.id, started.id);
  await first.journal.settled();
  // And another recording, whose connection and session have the same names as the witnessed ones.
  const second = recording(witnesses);
  const elsewhere = createInProcessBackend(BUILD, {
    packageBuild: SERVED.loader,
    journal: second.wire,
    saves: new SaveSpacing(() => 0),
  });
  await elsewhere.start(await preparedBuild(elsewhere, SERVED.of(SCRIPT)), START, false);
  await second.journal.settled();
  const [secondStart] = second.written.filter((row) => row.kind === "save");
  assert.ok(secondStart?.kind === "save" && secondStart.session === started.id);
  assert.equal(secondStart.witness, null);

  const saves = first.written.flatMap((row, index) =>
    row.kind === "save" ? [{ row, payload: first.written[index + 1]! }] : [],
  );
  assert.deepEqual(
    saves.map(({ row }) => [
      row.receipt.connection,
      first.opOf(row.receipt.id, row.receipt.connection),
    ]),
    [
      ["c1", "start"],
      ["c1", "viewCalls"],
      ["c2", "start"],
    ],
  );
  const [start, later, otherStart] = saves.map(({ row, payload }) => ({ row, payload }));
  assert.ok(start!.payload.kind === "savePayload" && later!.payload.kind === "savePayload");
  assert.equal(later!.payload.save, start!.payload.save);
  assert.notEqual(later!.row.digest, start!.row.digest);
  assert.notEqual(later!.row.prefix, start!.row.prefix);
  assert.equal(otherStart!.row.witness, null);
});

test("a save crosses the Worker's port under Choose outcomes, and none follows a reply whose session a halt stopped meanwhile", async () => {
  const draws =
    'wait 1 s\nlet n = randomInteger(1..=3)\nsay "rolled ${n}", instant\nwait 10 s\nexit';
  const builds = { release: generatedBuildOf(draws), debug: generatedBuildOf(draws, "debug") };
  const chosen = recording();
  const choosing = createInProcessBackend(BUILD, {
    packageBuild: async (_id, form) => builds[form === "debug" ? "debug" : "release"],
    journal: chosen.wire,
    saves: new SaveSpacing(() => 0),
  });
  const plan = await preparedBuild(choosing, builds.release);
  await choosing.client.request("loadDebugForm", { plan });
  const owner = choosing.claim(Symbol("Playroom"));
  const intent = { owner, control: { sites: [] }, intent: choosing.nextRandomIntent(), resetAt: 0 };
  await choosing.start(plan, START, false, { owner, intent });
  await chosen.journal.settled();
  assert.deepEqual(
    chosen.written.flatMap((row) => (row.kind === "save" ? [chosen.opOf(row.receipt.id)] : [])),
    ["start"],
  );
  // Its context names the runner's form and its control.
  const payload = chosen.written.find((row) => row.kind === "savePayload");
  assert.ok(payload?.kind === "savePayload");
  assert.partialDeepStrictEqual(payload.context, {
    form: { debug: true, cell: { kind: "available", sidecar: false } },
    random: { control: true, bound: true },
  });

  // A halt that arrives while a due Step waits for the debug form takes effect before Step's reply: no save follows.
  const waits = { release: generatedBuildOf(SCRIPT), debug: generatedBuildOf(SCRIPT, "debug") };
  const loading = Promise.withResolvers<void>();
  const gate = Promise.withResolvers<void>();
  const halted = recording();
  let clock = 0;
  const halting = createInProcessBackend(BUILD, {
    packageBuild: async (_id, form) => {
      if (form !== "debug") return waits.release;
      loading.resolve();
      await gate.promise;
      return waits.debug;
    },
    journal: halted.wire,
    saves: new SaveSpacing(() => (clock += 5)),
    stopAsWorker: true,
  });
  const run = { run: 1, retires: null };
  const session = await halting.start(
    await preparedBuild(halting, waits.release),
    START,
    false,
    undefined,
    run,
  );
  for (const atMs of [1_000, 2_000, 3_000])
    await halting.request(session, "observeTime", { atMs, media: [] });
  const stepping = halting.request(session, "debugStep", null);
  await loading.promise;
  const stopped = halting.halt(session, { ...run, stop: 1, error: "stopped" });
  gate.resolve();
  await Promise.all([stepping, stopped]);
  await halted.journal.settled();
  assert.deepEqual(
    halted.written.flatMap((row) => (row.kind === "save" ? [halted.opOf(row.receipt.id)] : [])),
    ["start"],
  );
});

test("under Choose outcomes, a save's context does not grow with a site's distinct outcomes beyond those it keeps", async () => {
  // A site with a new outcome at each of 3,200 answers, on Random: Choose outcomes records each one.
  const turns =
    'let n = 0\nwhile n < 3200 {\n    n = n + 1\n    let x = randomInteger(1000000000..=1999999999)\n    let answer = askChoice "Next", "Again"\n}\nexit';
  const builds = { release: generatedBuildOf(turns), debug: generatedBuildOf(turns, "debug") };
  const { journal, written, wire, opOf } = recording();
  const bridge = createInProcessBackend(BUILD, {
    packageBuild: async (_id, form) => builds[form === "debug" ? "debug" : "release"],
    journal: wire,
    saves: new SaveSpacing(() => 0),
  });
  const id = buildId(builds.release);
  const prepared = await bridge.client.request("prepare", {
    source: { kind: "package", id, plan: id },
  });
  // EVIDENCE: validation: `prepare` replies from the same build with its result.
  const { plan, metadata } = prepared.result as Extract<PrepareResult, { kind: "prepared" }>;
  await bridge.client.request("loadDebugForm", { plan });
  const owner = bridge.claim(Symbol("Playroom"));
  const site = metadata.randomSites[0]!.id;
  const intent = {
    owner,
    control: { sites: [[site, "random"] as const] },
    intent: bridge.nextRandomIntent(),
    resetAt: 0,
  };
  const session = await bridge.start(plan, START, false, { owner, intent });
  for (;;) {
    const shown = bridge.latest(session)!;
    const foreground = playerRuntimeForeground(shown);
    if (foreground?.kind !== "choose") break;
    await answeringBridge(bridge).request(session, "selectChoice", {
      actionId: activePlayerRuntimeInteraction(shown.state)!.actionId,
      optionId: foreground.options[0]!.id,
      input: "button",
    });
  }
  await journal.settled();

  // Each save's context, by the answers before it: the last by 1,600 answers, and the last by 3,200. Its numbers count
  // as one unit each, as a count's digits grow with the session however the context is kept.
  let answers = 0;
  const contexts = written.flatMap((row) => {
    if (row.kind === "request" && opOf(row.id) === "selectChoice") answers += 1;
    return row.kind === "savePayload"
      ? [{ answers, units: JSON.stringify(row.context).replace(/\d+/gu, "0").length }]
      : [];
  });
  const at = (limit: number) => contexts.filter(({ answers }) => answers <= limit).at(-1)!;
  assert.ok(
    at(1_600).answers > 1_400 && at(3_200).answers > 3_000,
    JSON.stringify(contexts.slice(-3)),
  );
  assert.equal(at(3_200).units, at(1_600).units);
});

test("the Worker takes no save where the page keeps none: a recording in memory, or one that stopped", async () => {
  /** A Start, then 128 requests that reach the next save's request count, through `journal`; the saves that crossed. */
  const play = async (journal: WireJournal, after?: () => void) => {
    let sent = 0;
    const bridge = createInProcessBackend(BUILD, {
      packageBuild: SERVED.loader,
      journal: { ...journal, saved: (save) => void ((sent += 1), journal.saved?.(save)) },
      saves: new SaveSpacing(() => 0),
    });
    const started = await bridge.start(
      await preparedBuild(bridge, SERVED.of(SCRIPT)),
      START,
      false,
    );
    const atStart = sent;
    after?.();
    for (let turn = 0; turn < 128; turn += 1) await bridge.viewCalls(started, false);
    return [atStart, sent - atStart];
  };
  // A page with no disk recording records in memory: its requests ask for no save.
  const memory = new PageRecorder(null, "scope", BUILD);
  const inMemory = memory.connection();
  memory.begin();
  assert.deepEqual(await play(inMemory), [0, 0]);
  // A recording that stops after Start: the requests after it ask for none.
  const { journal, wire } = recording();
  assert.deepEqual(await play(wire, () => journal.fail()), [1, 0]);
  // And one that goes on takes them.
  assert.deepEqual(await play(recording().wire), [1, 1]);
  // An op not recorded notes none of its debug form loads, and none reaches the recorded reply after it.
  const { loads } = playerOpsContext();
  loads.dispatched(false);
  loads.noted({ rejected: new Error("not recorded") });
  assert.equal(loads.pending, 0);
  loads.dispatched(true);
  assert.deepEqual(loads.take(), []);
});
