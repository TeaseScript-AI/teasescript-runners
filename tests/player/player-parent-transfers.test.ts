import assert from "node:assert/strict";
import test from "node:test";
import type { DebugFormUnavailable, PackageBuild } from "../../player/engine-bridge/player-ops.js";
import { memoryBackend } from "../../player/persistence/player-data/backend.js";
import { buildAuthority } from "../../player/persistence/player-data/build-authority.js";
import {
  keepCandidate,
  valueCandidate,
  keptOffer,
} from "../../player/persistence/player-data/candidate.js";
import { PlayerData, type Scope, STORES } from "../../player/persistence/player-data/database.js";
import {
  parentTransfers,
  REVIEW_CHANGED,
  type TransferHost,
} from "../../player/persistence/player-data/parent-transfers.js";
import {
  sessionTransferText,
  type SessionTransfer,
} from "../../player/persistence/session-transfer.js";
import {
  bundleSavedScripts,
  ImportedPartly,
  type StorageBundle,
  storageTransferText,
} from "../../player/persistence/storage-transfer.js";
import { inProcessBridge } from "../helpers/bridge/in-process.js";
import { OLDER_LEVELS, OTHER_LEVELS } from "../helpers/interface-levels.js";
import { otherInterface } from "../../src/runtime/entries/abi.js";
import {
  generatedBuildOf,
  heldBuildOf,
  preparedBuild,
  saveOf,
} from "../helpers/player/generated-builds.js";
import {
  generatedTransferCases,
  SCOPE as CASES_SCOPE,
} from "../helpers/player/generated-transfer-cases.js";

// The parent page's export and import over its database (#5456, 78050): the owner's points 1 and 3 (75415) and the
// look's two import cases (74540), through the functions the Playroom's own dialogs call on the parent's page.

const SCRIPT = 'say "One."\nlet next = askChoice "Next"\nexit\n';
const PHOTO = "captured-media:12345678-1234-4234-8234-123456789abc:1";
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
const BUILD = generatedBuildOf(SCRIPT);

const scope = (tease = "tease-a"): Scope => ({ player: "local", tease, room: "normal" });
const newData = () => new PlayerData(memoryBackend(STORES));
/** What the parent's import reads of `release` as its host serves it, and of its debug form, where `debug` has one. */
const served = (
  release: PackageBuild,
  debug: () => Promise<PackageBuild | null> = async () => null,
): Pick<TransferHost, "build" | "tableOf"> => ({
  build: buildAuthority(release.named.code),
  tableOf: async (form) => {
    const build = form === "debug" ? await debug() : release;
    return build === null ? null : { code: build.named.code, table: build.table };
  },
});
/** A lifetime of the tab that plays `tease` now, at its epoch. */
const life = async (data: PlayerData, tease = "tease-a") => ({
  id: "life",
  epoch: await data.epoch(scope(tease)),
});

/** A session of `SCRIPT` waiting at its choice, with a saved value naming its photo, as another browser exported it. */
async function exported(photo = PNG) {
  const runner = (await heldBuildOf(BUILD)).fresh({
    scriptStorage: [{ key: "photo", value: PHOTO }],
  });
  const events = runner.run().events;
  const transfer: SessionTransfer = {
    scope: "tease-a",
    release: null,
    name: "Tease A",
    // The save after the events: its next event sequence lies above them.
    session: { checkpointJson: saveOf(runner), events },
    entries: [{ key: "photo", value: PHOTO }],
    media: [
      {
        reference: PHOTO,
        kind: "image",
        type: "image/png",
        width: 4,
        height: 3,
        durationMs: null,
        bytes: photo,
      },
    ],
  };
  return { transfer, text: await sessionTransferText(transfer, false) };
}

/**
 * The parent page's transfers of `tease` over `data`, played in this tab at the epoch `data` has, and the Teases whose
 * frame an import opened anew, at the epoch the import left; `elsewhere` names the Teases another tab plays,
 * `request.current` whether the dialog's request still holds the page, and `build` the bound build.
 */
function parentOf(
  data: PlayerData,
  tease = "tease-a",
  elsewhere = (_at: Scope): boolean | Promise<boolean> => false,
  epoch = 0,
  build = BUILD,
) {
  const replaced: string[] = [];
  const tab = { epoch };
  const request = { current: true };
  const bound = served(build);
  const transfers = parentTransfers({
    scope: scope(tease),
    title: "Tease A",
    ...bound,
    data,
    decodeImage: async () => ({ width: 4, height: 3 }),
    replacedShown() {
      replaced.push(tease);
      tab.epoch += 1;
    },
    epoch: () => tab.epoch,
    endsShown: true,
    playingElsewhere: async (at) => elsewhere(at),
    current: () => request.current,
  });
  return { transfers, replaced, request, build: bound.build };
}

/** Makes each import commit of `data` withdraw `request` as it begins. Returns the undoing. */
function withdrawnDuringCommit(data: PlayerData, request: { current: boolean }): () => void {
  const cut = data.importCut.bind(data);
  data.importCut = (...args: Parameters<PlayerData["importCut"]>) => {
    request.current = false;
    return cut(...args);
  };
  return () => {
    data.importCut = cut;
  };
}

/** Writes `value` under `n` for `tease` from the tab that plays it now. */
async function write(data: PlayerData, tease: string, value: number) {
  const operationId = `write-${tease}-${value}`;
  const { entries } = await data.readValues(scope(tease), "x");
  const expected = entries.find(([key]) => key === "n")?.[1] ?? null;
  return data.editValue(
    scope(tease),
    await life(data, tease),
    operationId,
    valueCandidate({
      operationId,
      rows: ["n"],
      value: JSON.stringify({ v: 1, value }),
      expected,
      files: [],
    }),
  );
}

async function rejection(work: Promise<unknown>): Promise<string> {
  try {
    await work;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  return "committed";
}

/** Reads and reviews the session of `text` through the parent's dialog functions, for its import. */
async function reviewedSession(transfers: ReturnType<typeof parentOf>["transfers"], text: string) {
  const read = await transfers.read({ text });
  if (read.kind !== "session") throw new Error("Not a session.");
  return transfers.reviewSession(read);
}

test("a session imported on the parent's page installs its save, events, values and photo in one commit; the export's one read offers it back, published and handed out only while the whole catalogue is as read", async () => {
  const { transfer, text } = await exported();
  const data = newData();
  const { transfers, replaced, request } = parentOf(data);
  const review = await reviewedSession(transfers, text);
  assert.equal(review.currentValues, 0);
  withdrawnDuringCommit(data, request);
  await transfers.commitSession(review);
  assert.deepEqual(
    replaced,
    ["tease-a"],
    "the frame opens again on the imported session, also where a move withdrew the request during the commit",
  );
  assert.equal((await data.readSession(scope())).selection?.save, transfer.session.checkpointJson);
  const view = await transfers.exportView(null, "none");
  assert.ok(view.session);
  assert.equal(view.session.unavailable, null);
  // Bound to another build, the parent does not offer it: Continue would not go on with it there.
  const other = parentOf(data, "tease-a", undefined, 0, generatedBuildOf('say "Other."\nexit\n'));
  assert.equal((await other.transfers.exportView(null, "none")).session?.unavailable, "none");
  const back = await view.session.read();
  assert.equal(back.missing, 0);
  assert.equal(back.transfer.session.checkpointJson, transfer.session.checkpointJson);
  assert.deepEqual(back.transfer.session.events, transfer.session.events);
  assert.deepEqual(back.transfer.entries, transfer.entries);
  assert.deepEqual(
    back.transfer.media.map((medium) => [medium.reference, [...medium.bytes]]),
    [[PHOTO, [...PNG]]],
  );
  // A view goes out only where the catalogue is as it was read, compared in the hand-over's own transaction.
  const handed: string[] = [];
  const handOver = (read: typeof view, what: string) =>
    transfers.handOver(read, () => void handed.push(what));
  assert.equal(await handOver(view, "view"), true);
  // Another Tease's first write: no Tease the view lists changed, but the catalogue did.
  await write(data, "tease-b", 1);
  assert.equal(await handOver(view, "after a new Tease"), false);
  const again = await transfers.exportView(null, "none");
  assert.equal(await handOver(again, "read again"), true);
  // A discard moves the shown Tease's kept revision, and leaves no session to offer.
  await data.discard(
    scope(),
    await life(data),
    "discard",
    "d",
    (await data.revisions(scope())).keptRevision,
  );
  assert.equal(await handOver(again, "after a discard"), false);
  assert.equal((await transfers.exportView(null, "none")).session?.unavailable, "none");
  assert.equal(await handOver({ scripts: [] }, "unread"), false);
  assert.deepEqual(handed, ["view", "read again"]);
});

test("a session's file whose saved values are not those its save holds is refused as damaged; the export takes the save's, also where the stored ones differ", async () => {
  const { transfer, text } = await exported();
  const backend = memoryBackend(STORES);
  const data = new PlayerData(backend);
  const { transfers } = parentOf(data);
  const other = { ...transfer, entries: [{ key: "photo", value: "another" }] };
  const before = await data.exportCut(scope());
  assert.match(
    await rejection(reviewedSession(transfers, await sessionTransferText(other, false))),
    /This session is damaged/u,
  );
  assert.deepEqual(await data.exportCut(scope()), before);
  await transfers.commitSession(await reviewedSession(transfers, text));
  const { player, tease, room } = scope();
  await backend.run(["values"], "readwrite", (tx) =>
    tx.put("values", [player, tease, room, "photo"], '{"v":1,"value":"another"}'),
  );
  const back = await (await transfers.exportView(null, "none")).session!.read();
  // With its photo, which no stored value names.
  assert.deepEqual(back.transfer.entries, transfer.entries);
  assert.deepEqual(
    [back.transfer.media.map(({ reference }) => reference), back.missing],
    [[PHOTO], 0],
  );
});

test("an import reviewed before a Clear is refused and changes nothing; reviewed again, it imports; a refused one keeps what is kept", async () => {
  const { text } = await exported();
  const data = newData();
  const { transfers } = parentOf(data);
  // A Tease with a value of its own and no Continue (its session discarded), then an import reviewed, then Clear.
  await transfers.commitSession(await reviewedSession(transfers, text));
  await data.discard(
    scope(),
    await life(data),
    "discard",
    "d",
    (await data.revisions(scope())).keptRevision,
  );
  const review = await reviewedSession(transfers, text);
  assert.equal(review.currentValues, 1);
  // Its session discarded, no Continue is offered.
  await data.clear(scope(), await life(data), "clear", "d", await data.revisions(scope()), false);
  const cleared = await data.exportCut(scope());
  assert.equal(await rejection(transfers.commitSession(review)), REVIEW_CHANGED);
  assert.deepEqual(await data.exportCut(scope()), cleared, "the refused import wrote nothing");
  assert.equal(review.currentValues, 0, "the review shows what the import replaces now");
  assert.equal(await rejection(transfers.commitSession(review)), "committed");
  // Another session's photo under the same reference refuses its review: nothing is replaced.
  const kept = await data.exportCut(scope());
  const other = await exported(new Uint8Array([...PNG, 1]));
  assert.match(
    await rejection(reviewedSession(transfers, other.text)),
    /has a photo or file that doesn't match what's saved here\./u,
  );
  assert.deepEqual(await data.exportCut(scope()), kept);
});

test("saved data exported from one Tease imports into the parent's Teases, each its own commit: its photo under a new reference, its session ended", async () => {
  const { text } = await exported();
  const source = newData();
  const from = parentOf(source);
  await from.transfers.commitSession(await reviewedSession(from.transfers, text));
  const saved = (await from.transfers.exportView(null, "none")).scripts;
  assert.deepEqual(
    saved.map(({ script, photos }) => [script.scope, script.name, photos.length]),
    [["tease-a", "Tease A", 1]],
  );
  const bundleText = await storageTransferText(await bundleSavedScripts(saved), false);
  // Into another browser that plays Tease B; Tease A is another script there.
  const data = newData();
  const { transfers, replaced } = parentOf(data, "tease-b");
  const read = await transfers.read({ text: bundleText });
  if (read.kind !== "savedData") throw new Error("Not saved data.");
  const review = await transfers.review(read.bundle);
  assert.deepEqual(
    review.scripts.map(({ scope: tease, shown, currentValues }) => [tease, shown, currentValues]),
    [["tease-a", false, 0]],
  );
  await transfers.commit(review, new Set(["tease-a"]));
  assert.deepEqual(replaced, [], "the shown Tease is not among the imported");
  const { entries } = await data.readValues(scope("tease-a"), "x");
  assert.equal(entries.length, 1);
  const [key, stored] = entries[0]!;
  assert.equal(key, "photo");
  const reference: unknown = JSON.parse(stored).value;
  assert.notEqual(reference, PHOTO, "the photo is stored under a new reference");
  assert.deepEqual(
    (await data.exportCut(scope("tease-a"))).files.map((file) => file.reference),
    [reference],
  );
  assert.equal((await data.readSession(scope("tease-a"))).selection, null);
  // A second confirmation of the same review imports nothing again.
  const revisions = await data.revisions(scope("tease-a"));
  await transfers.commit(review, new Set(["tease-a"]));
  assert.deepEqual(await data.revisions(scope("tease-a")), revisions);
});

test("a refused session reads on the parent's page what the direct Playroom gives, a sentence of the closed list or the default, never the reader's words", async () => {
  const { source, text, cases } = await generatedTransferCases();
  const transfersOf = (host: Partial<TransferHost> = {}) =>
    parentTransfers({
      scope: scope(CASES_SCOPE),
      title: "Story",
      ...served(source),
      data: newData(),
      decodeImage: async () => ({ width: 4, height: 3 }),
      replacedShown: () => assert.fail("nothing was imported"),
      epoch: () => 0,
      endsShown: true,
      playingElsewhere: async () => false,
      current: () => true,
      ...host,
    });
  /** What the parent's dialog functions answer for `from`: the stage that refused it and its words, or `reviewed`. */
  const answer = async (from: string, transfers = transfersOf()) => {
    let stage = "read";
    try {
      const read = await transfers.read({ text: from });
      if (read.kind !== "session") return "not a session";
      stage = "review";
      await transfers.reviewSession(read);
      return "reviewed";
    } catch (error) {
      assert.ok(error instanceof Error);
      return { stage, name: error.name, message: error.message };
    }
  };
  // The direct Playroom's answers (`player-bridge-transfer.test.ts`), each class of the closed list and the default.
  for (const { name, stage, text: from, expected } of cases)
    assert.deepEqual(
      await answer(from),
      { stage, name: expected.name, message: expected.message },
      name,
    );
  // A reader failure no class names, raised or given as a refusal: a sentence, never its words.
  const planted = new TypeError("A planted reader failure.");
  const { build } = served(source);
  for (const openSave of [
    () => {
      throw planted;
    },
    () => ({ refusal: "malformed" as const, error: planted }),
  ]) {
    const refused = await answer(text, transfersOf({ build: { ...build, openSave } }));
    assert.ok(typeof refused === "object" && refused.stage === "review");
    assert.match(
      refused.message,
      /^This session (could not be read|is damaged, so it can't continue)\. Export it again/u,
    );
    assert.doesNotMatch(refused.message, /planted/u);
  }
  // The build's table not loaded, absent or of another build: nothing is known of the file, so nothing is imported now.
  const otherBuild = served(BUILD);
  for (const tableOf of [() => Promise.reject(planted), async () => null, otherBuild.tableOf])
    assert.deepEqual(await answer(text, transfersOf({ tableOf })), {
      stage: "review",
      name: "StorageTransferError",
      message: "A session can't be imported right now. Try again in a moment.",
    });
});

test("a session saved at a debug stop reads Debug's sentence on both mounts while the debug form is unavailable or its load fails, and reviews once a failed load succeeds; the hallway offers its Continue, whose room has that form", async () => {
  const script = 'say "start", instant\nwait 1 s\nsay "a", instant\nexit\n';
  const release = generatedBuildOf(script);
  const debug = generatedBuildOf(script, "debug");
  /** The direct Playroom's connection, with `form` as its debug form's load. */
  const directOf = async (form: () => Promise<PackageBuild | DebugFormUnavailable>) => {
    const bridge = await inProcessBridge(undefined, async (_id, asked) =>
      asked === "debug" ? form() : release,
    );
    return { bridge, plan: await preparedBuild(bridge, release) };
  };
  // The session at the statement stop before `say "a"`, as the direct Playroom exports it.
  const writer = await directOf(async () => debug);
  const started = await writer.bridge.start(
    writer.plan,
    { debugMode: true, wallClockMs: 0 },
    false,
    undefined,
    undefined,
    { step: true },
  );
  for (let index = 0; index < 2; index += 1)
    await writer.bridge.request(started, "debugStep", null);
  await writer.bridge.request(started, "observeTime", { atMs: 1000, media: [] });
  const shown = writer.bridge.latest(started) ?? started;
  const capture = await writer.bridge.read(shown, "captureCheckpoint");
  const text = await sessionTransferText(
    {
      scope: "tease-a",
      release: null,
      name: null,
      session: {
        checkpointJson: capture.checkpointJson,
        events: shown.events.slice(0, capture.eventsThrough),
      },
      entries: [],
      media: [],
    },
    false,
  );
  /** Each mount's answer to the import of `text`: `reviewed`, or the review's refusal. */
  const direct = async ({ bridge, plan }: Awaited<ReturnType<typeof directOf>>) => {
    const { result: read } = await bridge.client.request("readTransfer", { text });
    assert.ok(read.kind === "session");
    return bridge.client
      .request("reviewTransfer", { ticket: read.ticket, scope: "tease-a", plan })
      .then(
        () => "reviewed",
        (error: unknown) => (error instanceof Error ? error.message : String(error)),
      );
  };
  const hostedOf = (form: () => Promise<PackageBuild | null>) => {
    const transfers = parentTransfers({
      scope: scope(),
      title: "Tease A",
      ...served(release, form),
      data: newData(),
      decodeImage: async () => ({ width: 4, height: 3 }),
      replacedShown: () => assert.fail("nothing was imported"),
      epoch: () => 0,
      endsShown: true,
      playingElsewhere: async () => false,
      current: () => true,
    });
    return () =>
      reviewedSession(transfers, text).then(
        () => "reviewed",
        (error: unknown) => (error instanceof Error ? error.message : String(error)),
      );
  };
  assert.equal(await direct(writer), "reviewed");
  assert.equal(await hostedOf(async () => debug)(), "reviewed");
  const DEBUG = "This session needs Debug, which isn't available right now. Try again later.";
  // None, then a load that fails until it succeeds: the failure is not kept.
  const none = await directOf(async () => ({ kind: "unavailable", reason: "No debug form here." }));
  let down = true;
  const failing = () => (down ? Promise.reject(new Error("HTTP 503")) : Promise.resolve());
  const failed = await directOf(async () => failing().then(() => debug));
  const hostedNone = hostedOf(async () => null);
  const hostedFailed = hostedOf(async () => failing().then(() => debug));
  assert.deepEqual(
    [await direct(none), await hostedNone(), await direct(failed), await hostedFailed()],
    [DEBUG, DEBUG, DEBUG, DEBUG],
  );
  down = false;
  assert.deepEqual([await direct(failed), await hostedFailed()], ["reviewed", "reviewed"]);
  // Nor does the debug form of files that changed since read it.
  const changed = generatedBuildOf('say "Other files.", instant\nexit\n', "debug");
  assert.equal(await hostedOf(async () => changed)(), DEBUG);
  const { build } = served(release);
  assert.deepEqual(
    keptOffer(build, "normal", 1, {
      identity: build.identity,
      save: capture.checkpointJson,
      ended: false,
    }),
    { entry: "continue" },
  );
});

test("a room's refusal takes Continue from that room's session at that kept revision alone, for the hallway and the export; the export withholds a session with an unreadable event or an early ending, and gives the saved values; the same save imported again is offered", async () => {
  const { transfer, text } = await exported();
  const save = transfer.session.checkpointJson;
  const stores = memoryBackend(STORES);
  const data = new PlayerData(stores);
  const { transfers, build } = parentOf(data);
  const imported = async () => transfers.commitSession(await reviewedSession(transfers, text));
  await imported();
  const { keptRevision: kept } = await data.revisions(scope());
  /** What is offered of the Playroom's session: the hallway's choice, and what withholds its export. */
  const offered = async () => {
    const { reviewed, session } = await data.selected(scope());
    const view = await transfers.exportView(null, "none");
    return {
      hallway: keptOffer(build, "normal", reviewed.keptRevision, session),
      withheld: view.session?.unavailable,
      values: view.scripts.map(({ script, photos }) => [script.entries.length, photos.length]),
    };
  };
  const values = [[1, 1]];
  const continues = { hallway: { entry: "continue" }, withheld: null, values };
  build.refusedAt.set("debug", kept);
  assert.deepEqual(await offered(), continues, "refused in the other room");
  const put = (index: number, event: string) =>
    stores.run(["events"], "readwrite", (tx) =>
      tx.put("events", ["local", "tease-a", "normal", index], event),
    );
  const { events } = transfer.session;
  const last = events.length - 1;
  const ending = JSON.stringify({ ...events[0], kind: "exit" });
  for (const [index, event] of [
    [0, "null"],
    [0, ending],
    [last, "{"],
  ] as const) {
    await put(index, event);
    assert.deepEqual(await offered(), { ...continues, withheld: "none" }, `${event} at ${index}`);
    await put(index, JSON.stringify(events[index]));
  }
  build.refusedAt.set("normal", kept);
  assert.deepEqual(await offered(), {
    hallway: { entry: "start", outdated: "This Playroom can't read this session (malformed)." },
    withheld: "none",
    values,
  });
  await imported();
  assert.equal((await data.readSession(scope())).selection?.save, save);
  assert.deepEqual(await offered(), continues, "the same save at the next revision");
});

test("the build authority refuses the code of an engine interface the engine does not run in the table loader's words, and takes each it runs", () => {
  const { code } = BUILD.named;
  for (const runtimeAbi of OTHER_LEVELS)
    assert.throws(() => buildAuthority({ ...code, runtimeAbi }), {
      message: otherInterface("The generated table", runtimeAbi),
    });
  for (const runtimeAbi of OLDER_LEVELS) assert.ok(buildAuthority({ ...code, runtimeAbi }));
});

test("a session whose save ended is refused at its import's review, also with its exit event left out, and nothing changes; kept, its export is not offered", async () => {
  const build = generatedBuildOf('say "One.", instant\nexit\n');
  const runner = (await heldBuildOf(build)).fresh({});
  const played = runner.run().events;
  const events = played.filter((event) => event.kind !== "exit");
  const text = await sessionTransferText(
    {
      scope: "tease-a",
      release: null,
      name: "Tease A",
      session: { checkpointJson: saveOf(runner), events },
      entries: [],
      media: [],
    },
    false,
  );
  const data = newData();
  const transfers = parentTransfers({
    scope: scope(),
    title: "Tease A",
    ...served(build),
    data,
    decodeImage: async () => ({ width: 4, height: 3 }),
    replacedShown: () => assert.fail("nothing was imported"),
    epoch: () => 0,
    endsShown: true,
    playingElsewhere: async () => false,
    current: () => true,
  });
  const before = await data.exportCut(scope());
  assert.match(await rejection(reviewedSession(transfers, text)), /This session has ended/u);
  assert.deepEqual(await data.exportCut(scope()), before);
  const authority = buildAuthority(build.named.code);
  // The hallway offers Start alone for it by its save, where no event kept says so.
  assert.deepEqual(
    keptOffer(authority, "normal", 1, {
      identity: authority.identity,
      save: saveOf(runner),
      ended: false,
    }),
    { entry: "start", outdated: null },
  );
  const keep = keepCandidate(
    {
      operationId: "keep",
      kind: "start",
      from: 0,
      base: null,
      changed: [],
      identity: authority.identity,
      save: saveOf(runner),
      events: played.map((event) => JSON.stringify(event)),
      marks: { editedWhileDebugging: null, rewoundWhileDebugging: null },
      recording: null,
      files: [],
    },
    authority,
  );
  await data.keep(scope(), await life(data), "keep", authority.identity, keep);
  assert.notEqual((await data.readSession(scope())).selection, null);
  assert.equal((await transfers.exportView(null, "none")).session?.unavailable, "none");
  assert.equal((await transfers.exportView("refused", "none")).session?.unavailable, "refused");
});

test("an import of several scripts names those it committed where another changed since its review, and imports the rest when confirmed again", async () => {
  const source = newData();
  await write(source, "tease-a", 1);
  await write(source, "tease-b", 1);
  const saved = (await parentOf(source).transfers.exportView(null, "none")).scripts;
  const bundleText = await storageTransferText(await bundleSavedScripts(saved), false);
  const data = newData();
  const { transfers, replaced } = parentOf(data);
  const read = await transfers.read({ text: bundleText });
  if (read.kind !== "savedData") throw new Error("Not saved data.");
  const review = await transfers.review(read.bundle);
  // Tease B's saved data changes after the review; Tease A, shown, commits.
  await write(data, "tease-b", 2);
  const both = new Set(["tease-a", "tease-b"]);
  // Tease B is to be confirmed again, so the import does not end.
  const changed: unknown = await transfers.commit(review, both).catch((error: unknown) => error);
  assert.ok(changed instanceof Error && !(changed instanceof ImportedPartly));
  assert.equal(changed.message, `Imported: Tease A. ${REVIEW_CHANGED}`);
  assert.deepEqual(replaced, ["tease-a"]);
  assert.deepEqual(
    review.scripts.map(({ scope: tease, imported }) => [tease, imported === true]),
    [
      ["tease-a", true],
      ["tease-b", false],
    ],
  );
  assert.equal(await rejection(transfers.commit(review, new Set(["tease-b"]))), "committed");
});

test("from the hallway, where no frame shows the Tease, its import commits under its epoch now, and is refused while another tab plays it (92775 on #5853)", async () => {
  const bundle: StorageBundle = {
    scripts: [{ scope: "tease-a", name: null, photos: [], entries: [{ key: "n", value: 1 }] }],
    images: [],
  };
  const data = newData();
  await data.claim(scope());
  const hallwayOf = (playing: boolean) =>
    parentTransfers({
      scope: scope(),
      title: "Tease A",
      ...served(BUILD),
      data,
      decodeImage: async () => ({ width: 4, height: 3 }),
      replacedShown() {},
      epoch: () => null,
      endsShown: false,
      playingElsewhere: async () => playing,
      current: () => true,
    });
  const refused = hallwayOf(true);
  assert.equal(
    await rejection(refused.commit(await refused.review(bundle), new Set(["tease-a"]))),
    "This Tease is playing in another tab, so its saved data was not replaced.",
  );
  assert.deepEqual((await data.readValues(scope(), "x")).entries, []);
  const { text } = await exported();
  assert.equal(
    await rejection(refused.commitSession(await reviewedSession(refused, text))),
    "This Tease is playing in another tab, so its saved data was not replaced.",
  );
  assert.equal((await data.readSession(scope())).selection, null);
  const free = hallwayOf(false);
  await free.commit(await free.review(bundle), new Set(["tease-a"]));
  assert.deepEqual((await data.readValues(scope(), "x")).entries, [["n", '{"v":1,"value":1}']]);
});

test("an import commits under each target's tenure: the shown Tease's ends its frame's epoch, and one another tab plays, or takes before the commit, is not replaced", async () => {
  const bundle: StorageBundle = {
    scripts: ["tease-a", "tease-b"].map((tease) => ({
      scope: tease,
      name: null,
      photos: [],
      entries: [{ key: "n", value: 1 }],
    })),
    images: [],
  };
  const data = newData();
  const epoch = await data.claim(scope());
  await write(data, "tease-b", 2);
  const values = async (tease: string) => (await data.readValues(scope(tease), "x")).entries;
  const kept = await values("tease-b");
  // Tease B plays in another tab: alone, its import is refused with the sentence, and it keeps its value.
  const playing = parentOf(data, "tease-a", (at) => at.tease === "tease-b", epoch);
  const review = await playing.transfers.review(bundle);
  assert.equal(
    await rejection(playing.transfers.commit(review, new Set(["tease-b"]))),
    "This Tease is playing in another tab, so its saved data was not replaced.",
  );
  assert.deepEqual(await values("tease-b"), kept);
  // Withdrawal while the import reads Tease B's tenure leaves nothing committed.
  const withdrawn = parentOf(
    data,
    "tease-a",
    () => {
      withdrawn.request.current = false;
      return false;
    },
    epoch,
  );
  await withdrawn.transfers.commit(await withdrawn.transfers.review(bundle), new Set(["tease-b"]));
  assert.deepEqual(await values("tease-b"), kept);
  // Another tab takes Tease B after the import read its epoch: the commit refuses it; the shown Tease imports, and its
  // frame's lifetime writes no more. Nothing is left to confirm again, so the import ends (88496 on #5800).
  const taken = parentOf(data, "tease-a", (at) => data.claim(at).then(() => false), epoch);
  const again = await taken.transfers.review(bundle);
  const partly: unknown = await taken.transfers
    .commit(again, new Set(["tease-a", "tease-b"]))
    .catch((error: unknown) => error);
  assert.ok(partly instanceof ImportedPartly);
  assert.equal(
    partly.message,
    "Imported: Tease A. Not imported, and their saved data is unchanged: tease-b (it is playing in another tab).",
  );
  assert.deepEqual(taken.replaced, ["tease-a"]);
  assert.deepEqual(await values("tease-b"), kept);
  // Withdrawal during the shown Tease's commit still opens its frame anew before the next target's work.
  let openedFirst = false;
  const after = parentOf(
    data,
    "tease-a",
    () => {
      openedFirst = after.replaced.length === 1;
      return false;
    },
    await data.epoch(scope()),
  );
  const restore = withdrawnDuringCommit(data, after.request);
  await after.transfers.commit(
    await after.transfers.review(bundle),
    new Set(["tease-a", "tease-b"]),
  );
  restore();
  assert.deepEqual(after.replaced, ["tease-a"]);
  assert.ok(openedFirst);
  assert.deepEqual(await values("tease-b"), kept);
  assert.equal(
    await rejection(
      data.editValue(
        scope(),
        { id: "life", epoch },
        "late",
        valueCandidate({
          operationId: "late",
          rows: ["n"],
          value: '{"v":1,"value":3}',
          expected: '{"v":1,"value":1}',
          files: [],
        }),
      ),
    ),
    "Refused: superseded",
  );
});
