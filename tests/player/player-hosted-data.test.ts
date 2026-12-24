import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { type Backend, memoryBackend } from "../../player/persistence/player-data/backend.js";
import { buildAuthority } from "../../player/persistence/player-data/build-authority.js";
import {
  type BuildAuthority,
  digestOf,
  keepCandidate,
  Refused,
  type SaveAdmission,
  stageCandidate,
  valueCandidate,
} from "../../player/persistence/player-data/candidate.js";
import {
  decodeGrant,
  decodeGranted,
  decodeReply,
  decodeRequest,
  type Entry,
  FRAME_GRANTED,
  type Operation,
  PARENT_GRANT,
  type Payload,
  type Result,
} from "../../player/persistence/player-data/contract.js";
import {
  PlayerData,
  type Room,
  type Rows,
  type Scope,
  STORES,
} from "../../player/persistence/player-data/database.js";
import { connectParentPort } from "../../player/persistence/player-data/frame-port.js";
import { hostedStores } from "../../player/persistence/player-data/frame-stores.js";
import {
  admitFrame,
  type FrameLifetime,
  type ParentPage,
  type TransferAsked,
} from "../../player/persistence/player-data/parent-port.js";
import {
  capturedMediaReferencesIn,
  capturedMediaReferencesInData,
} from "../../player/persistence/kept-sessions.js";
import {
  generatedBuildOf,
  generatedRunner,
  heldBuildOf,
  saveOf,
} from "../helpers/player/generated-builds.js";

/*
 * The hosted Playroom's port to its parent (docs/DATA-AND-API.md "The parent's port"): each operation's exact decoders,
 * the parent's admission of a keep against the host's build, and the one transaction shape of its player data.
 */

const SCRIPT = 'say "One."\nsay "Two."\nlet next = askChoice "Next"\nsay "Three."\nexit\n';
const OTHER = 'say "Other."\nlet next = askChoice "Next"\nexit\n';
const NO_MARKS = { editedWhileDebugging: null, rewoundWhileDebugging: null };
const REFERENCE = "captured-media:12345678-1234-4234-8234-123456789abc:1";
const OTHER_REFERENCE = "captured-media:12345678-1234-4234-8234-123456789abd:1";
const RECORDING = {
  uuid: "12345678-1234-4234-8234-123456789abc",
  ordinal: 3,
  prefix: "0".repeat(64),
  units: 2,
};
const blob = (text: string) => new Blob([text], { type: "image/png" });
const RECORD = {
  reference: REFERENCE,
  kind: "image" as const,
  mimeType: "image/png",
  size: 3,
  data: blob("png"),
};
const RECEIPT = { operationId: "op", kind: "keep" as const, keptRevision: 1, savedRevision: 0 };

/** A payload of each operation, as the frame sends it. */
const PAYLOAD_SAMPLES: { readonly [O in Operation]: Payload<O> } = {
  "session.read": {},
  keep: {
    operationId: "op",
    kind: "append",
    from: 2,
    base: 4,
    changed: ["k"],
    identity: null,
    save: "{}",
    events: [],
    marks: NO_MARKS,
    recording: RECORDING,
    files: [],
  },
  "session.discard": { operationId: "op" },
  "values.read": {},
  "values.edit": { operationId: "op", key: "k", value: null, expected: null, files: [] },
  "media.read": { reference: REFERENCE },
  "media.stage": { operationId: "op", record: RECORD },
  "media.release": { operationId: "op", reference: REFERENCE },
  "operation.status": { operationId: "op" },
  "saved.clear": {
    operationId: "op",
    keptRevision: 1,
    savedRevision: 0,
    endsSession: true,
    recordings: 1,
    listDigest: "a".repeat(64),
  },
  "transfer.open": {
    kind: "import",
    view: { title: null, sessionInProgress: false, sessionExport: "notRunning", debugRoom: false },
  },
  "page.theme": { dark: true },
  "saved.revision": { clearId: "clear" },
  "saved.clearDropped": { clearId: "clear" },
  "deletion.owed": {},
  "deletion.done": { operationId: "op", clearId: "clear", revision: 2 },
};

/** A result of each operation, as the parent sends it. */
const RESULT_SAMPLES: { readonly [O in Operation]: Result<O> } = {
  "session.read": {
    selection: { identity: "i", save: "s", events: ["e"], marks: NO_MARKS, recording: RECORDING },
    keptRevision: 2,
  },
  keep: RECEIPT,
  "session.discard": { ...RECEIPT, kind: "session.discard" },
  "values.read": { entries: [["k", "v"]], savedRevision: 3, files: [REFERENCE] },
  "values.edit": { ...RECEIPT, kind: "values.edit" },
  "media.read": { record: RECORD },
  "media.stage": { ...RECEIPT, kind: "media.stage" },
  "media.release": { ...RECEIPT, kind: "media.release" },
  "operation.status": { status: "committed", receipt: RECEIPT },
  "saved.clear": { ...RECEIPT, kind: "saved.clear" },
  "transfer.open": { opened: true },
  "page.theme": {},
  "saved.revision": { keptRevision: 2, savedRevision: 3 },
  "saved.clearDropped": {},
  "deletion.owed": { owed: [{ clearId: "clear", revision: 2 }] },
  "deletion.done": { ...RECEIPT, kind: "deletion.done" },
};

test("each operation's payload and result decode exactly: an extra field, a missing one or an unknown operation is malformed", () => {
  // EVIDENCE: validation: `PAYLOAD_SAMPLES` is typed with a sample of every operation and nothing else.
  for (const op of Object.keys(PAYLOAD_SAMPLES) as Operation[]) {
    const payload = PAYLOAD_SAMPLES[op];
    const request = { requestId: 1, op, payload };
    assert.deepEqual(decodeRequest(request), request, op);
    assert.equal(decodeRequest({ ...request, payload: { ...payload, extra: 1 } }), null, op);
    for (const key of Object.keys(payload)) {
      const without = Object.fromEntries(Object.entries(payload).filter(([name]) => name !== key));
      assert.equal(decodeRequest({ ...request, payload: without }), null, `${op} without ${key}`);
    }
    const result = RESULT_SAMPLES[op];
    assert.notEqual(decodeReply(op, { requestId: 1, ok: true, result }), null, op);
    assert.equal(
      decodeReply(op, { requestId: 1, ok: true, result: { ...result, extra: 1 } }),
      null,
      op,
    );
  }
  assert.equal(decodeRequest({ requestId: 1, op: "values.replace", payload: {} }), null);
  assert.equal(decodeRequest({ requestId: 1, op: "toString", payload: {} }), null);
  assert.equal(decodeReply("keep", { requestId: 1, ok: false, refusal: "other" }), null);
  // A list with a hole, a reference outside the captured-media grammar, marks of another form, an append without a
  // base and a start with one are malformed too.
  const keep = PAYLOAD_SAMPLES.keep;
  const sparse: string[] = [];
  sparse[1] = "{}";
  for (const payload of [
    { ...keep, events: sparse },
    { ...keep, marks: { editedWhileDebugging: 1, rewoundWhileDebugging: null } },
    { ...keep, recording: { ...RECORDING, prefix: "p" } },
    { ...keep, base: null },
    { ...keep, changed: null },
    { ...keep, kind: "start", from: 0, identity: "i" },
  ])
    assert.equal(decodeRequest({ requestId: 1, op: "keep", payload }), null);
  // The view the frame gives a transfer dialog decodes exactly too: its reason is one of the Playroom's.
  const open = PAYLOAD_SAMPLES["transfer.open"];
  for (const view of [
    { ...open.view, extra: 1 },
    { ...open.view, sessionExport: "Available while a session runs or waits for Continue." },
    { ...open.view, title: 1 },
  ])
    assert.equal(
      decodeRequest({ requestId: 1, op: "transfer.open", payload: { ...open, view } }),
      null,
    );
  const media = { requestId: 1, op: "media.read", payload: { reference: "captured-media:x" } };
  assert.equal(decodeRequest(media), null);
  // A grant and its acknowledgment decode exactly.
  for (const grant of [
    { kind: PARENT_GRANT, after: -1, focus: true, handoff: 1 },
    { kind: PARENT_GRANT, after: 1, focus: "yes", handoff: 1 },
    { kind: PARENT_GRANT, after: 1, focus: true, handoff: 0.5 },
    { kind: PARENT_GRANT, after: 1, focus: true, handoff: 1, extra: 1 },
    { kind: FRAME_GRANTED, after: 1, focus: true, handoff: 1 },
  ])
    assert.equal(decodeGrant(grant), null, JSON.stringify(grant));
  assert.equal(decodeGranted({ kind: FRAME_GRANTED, handoff: 1.5, focused: true }), null);
});

/**
 * The build authority of `SCRIPT`, a save of its session before and after its first run, and that run's events as
 * text.
 */
async function played() {
  const build = generatedBuildOf(SCRIPT);
  const held = await heldBuildOf(build);
  const runner = held.fresh({ scriptStorage: [{ key: "note", value: "plain" }] });
  const early = saveOf(runner);
  const { events } = runner.run();
  const authority = buildAuthority(build.plan, build.table, async () => null);
  return {
    held,
    authority,
    early,
    save: saveOf(runner),
    events: events.map((event) => JSON.stringify(event)),
  };
}

const startOf = (
  save: string,
  events: readonly string[],
  identity: string,
  operationId = "start",
  changed: readonly string[] = ["note"],
) =>
  ({
    operationId,
    kind: "start",
    from: 0,
    base: null,
    changed,
    identity,
    save,
    events,
    marks: NO_MARKS,
    recording: null,
    files: NO_FILES,
  }) as const;

/** A keep's files where the frame carries none. */
const NO_FILES: readonly string[] = [];

/** `payload`'s keep candidate once its save's state is checked. */
async function checkedKeep(
  payload: Parameters<typeof keepCandidate>[0],
  authority: BuildAuthority,
) {
  const candidate = keepCandidate(payload, authority);
  await candidate.checked;
  return candidate;
}

/** `event` with a sequence no save of the run has reached. */
function pastNext(event: string): string {
  const parsed: unknown = JSON.parse(event);
  assert.ok(typeof parsed === "object" && parsed !== null);
  return JSON.stringify({ ...parsed, sequence: 1_000_000 });
}

async function refusal(work: Promise<unknown>): Promise<string> {
  try {
    await work;
  } catch (error) {
    if (error instanceof Refused) return error.refusal;
    throw error;
  }
  return "committed";
}

test("the parent's build authority is the Worker's identity, and refuses a keep that is not a checkpoint of that build", async () => {
  const { held, authority, save, events } = await played();
  assert.equal(authority.identity, held.identity);
  await checkedKeep(startOf(save, events, authority.identity), authority);
  const other = await generatedRunner(OTHER);
  // The saved string with a lone surrogate, which the save reader takes but the Playroom's writer escapes.
  const lone = save.replace('"plain"', '"plain\uD800"');
  assert.notEqual(lone, save);
  const cases: [string, ReturnType<typeof startOf>, string][] = [
    ["a save that is no checkpoint", startOf("{}", events, authority.identity), "malformed"],
    ["a save that is no JSON", startOf("x", events, authority.identity), "malformed"],
    ["a save text with a lone surrogate", startOf(lone, [], authority.identity), "malformed"],
    ["another build's save", startOf(saveOf(other.runner), [], authority.identity), "wrongBuild"],
    ["another build's identity", startOf(save, events, other.held.identity), "wrongBuild"],
    [
      "events out of sequence",
      startOf(save, [...events].reverse(), authority.identity),
      "malformed",
    ],
    [
      "an event at or past the save's next sequence",
      startOf(save, [...events.slice(0, -1), pastNext(events.at(-1)!)], authority.identity),
      "malformed",
    ],
    [
      "an event that is none",
      startOf(save, ['{"kind":"nothing","sequence":1}'], authority.identity),
      "malformed",
    ],
    [
      "a staged file the save does not name",
      { ...startOf(save, events, authority.identity), files: [REFERENCE] },
      "malformed",
    ],
  ];
  for (const [label, keep, expected] of cases)
    assert.equal(await refusal(checkedKeep(keep, authority)), expected, label);
});

const scope = (tease = "tease-a", room: Room = "normal"): Scope => ({
  player: "local",
  tease,
  room,
});
/** A lifetime of the first tab that claims a Tease. */
const life = (id = "life") => ({ id, epoch: 1 });

/** Player data whose Teases `teases` the first tab has claimed. */
async function claimed(...teases: string[]): Promise<PlayerData> {
  const data = new PlayerData(memoryBackend(STORES));
  for (const tease of teases) await data.claim(scope(tease));
  return data;
}

test("a keep is one transaction: an append replaces the retained events from its start, and a refusal leaves the earlier selection", async () => {
  const { held, authority, early, save, events } = await played();
  const data = await claimed("tease-a", "tease-b");
  const keep = async (payload: Parameters<typeof keepCandidate>[0], at = scope()) =>
    data.keep(
      at,
      life(),
      payload.operationId,
      authority.identity,
      await checkedKeep(payload, authority),
    );
  const first = await keep({
    ...startOf(save, events.slice(0, 1), authority.identity),
    recording: RECORDING,
  });
  assert.equal(first.keptRevision, 1);
  assert.deepEqual((await data.readSession(scope())).selection?.recording, RECORDING);
  const append = async (
    from: number,
    appended: readonly string[],
    operationId: string,
    at = save,
    base?: number,
  ) =>
    keep({
      operationId,
      kind: "append",
      from,
      base: base ?? (await data.readSession(scope())).keptRevision,
      changed: [],
      identity: null,
      save: at,
      events: appended,
      marks: NO_MARKS,
      recording: null,
      files: [],
    });
  assert.equal(await refusal(append(2, events.slice(1), "gap")), "stale");
  assert.equal(await refusal(append(1, events.slice(0, 1), "repeated")), "stale");
  // A save whose cursor lies behind the retained events, with no new event.
  assert.equal(await refusal(append(1, [], "older save", early)), "stale");
  assert.equal((await data.readSession(scope())).selection?.events.length, 1);
  // An append names the selected kept revision as its base.
  assert.equal(await refusal(append(1, events.slice(1), "behind", save, 0)), "stale");
  assert.equal(await refusal(append(1, events.slice(1), "ahead", save, 2)), "stale");
  const second = await append(1, events.slice(1), "next");
  assert.equal(second.keptRevision, 2);
  assert.deepEqual((await data.readSession(scope())).selection?.events, events);
  // An exact retry answers the first receipt; the same id with other contents writes nothing.
  assert.deepEqual(await append(1, events.slice(1), "next", save, 1), second);
  assert.equal(await refusal(append(2, [], "next")), "identityConflict");
  // So does one whose save alone differs: the digest takes the checksum the reader verified, which fixes the text.
  const other = held.fresh({ scriptStorage: [{ key: "note", value: "other" }] });
  other.run();
  assert.notEqual(saveOf(other), save);
  assert.equal(
    await refusal(append(1, events.slice(1), "next", saveOf(other), 1)),
    "identityConflict",
  );
  // An append from before the retained count replaces the events from there, as a direct Playroom's store does.
  assert.equal(await refusal(append(1, [], "older suffix", early)), "stale");
  await append(1, [], "truncate");
  assert.equal((await data.readSession(scope())).selection?.events.length, 1);
  await append(1, events.slice(1), "again");
  assert.deepEqual((await data.readSession(scope())).selection?.events, events);
  // Receipts are the scope's: another Tease's keep under the same id commits its own.
  assert.equal(
    (await keep(startOf(save, events, authority.identity, "next"), scope("tease-b"))).keptRevision,
    1,
  );
  await data.discard(
    scope(),
    life(),
    "drop",
    "digest",
    (await data.revisions(scope())).keptRevision,
  );
  assert.equal((await data.readSession(scope())).selection, null);
  assert.equal(await refusal(append(2, [], "after")), "stale");
  // A save that continues the retained events may not go back behind the selected save's cursor.
  await keep(startOf(save, [], authority.identity, "bare start"));
  assert.equal(await refusal(append(0, [], "behind the cursor", early)), "stale");
});

test("a keep stores the saved values its run changed, as its save holds them: one written from outside the run stands through its keeps, and the saved revision moves only with a value", async () => {
  const { held, authority } = await played();
  const data = await claimed("tease-a");
  const outside = async (value: number, expected: string | null) => {
    const edit = { operationId: `outside ${value}`, key: "score", files: [], expected };
    const candidate = valueCandidate({ ...edit, value: `{"v":1,"value":${value}}` });
    await data.editValue(scope(), life(), edit.operationId, candidate);
  };
  const keep = async (
    operationId: string,
    values: Readonly<Record<string, string | number>>,
    changed: readonly string[],
  ) => {
    const runner = held.fresh({
      scriptStorage: Object.entries(values).map(([key, value]) => ({ key, value })),
    });
    const start = startOf(saveOf(runner), [], authority.identity, operationId, changed);
    const { savedRevision } = await data.keep(
      scope(),
      life(),
      operationId,
      authority.identity,
      await checkedKeep(start, authority),
    );
    return [savedRevision, (await data.readValues(scope(), "life")).entries];
  };
  // The run begins with a score of 10, which another writer makes 15 before its first keep.
  await outside(10, null);
  await outside(15, '{"v":1,"value":10}');
  const score = ["score", '{"v":1,"value":15}'];
  const [plain, other] = [
    ["note", '{"v":1,"value":"plain"}'],
    ["note", '{"v":1,"value":"other"}'],
  ];
  assert.deepEqual(await keep("added", { note: "plain", score: 10 }, ["note"]), [
    3,
    [plain, score],
  ]);
  assert.deepEqual(await keep("changed", { note: "other", score: 10 }, ["note"]), [
    4,
    [other, score],
  ]);
  assert.deepEqual(await keep("same", { note: "other", score: 10 }, []), [4, [other, score]]);
  assert.deepEqual(await keep("deleted", { score: 10 }, ["note"]), [5, [score]]);
});

test("a keep selects the files its save knows as stored, each of which must be there, and those it names; the Playroom's writer escapes none", async () => {
  const { held, authority } = await played();
  // A session the host started with a stored photo, which its save then knows as stored.
  const runner = held.fresh({
    storedFiles: [REFERENCE],
    scriptStorage: [{ key: "photo", value: REFERENCE }],
  });
  const events = runner.run().events.map((event) => JSON.stringify(event));
  const save = saveOf(runner);
  const data = await claimed("tease-a");
  const candidate = await checkedKeep(startOf(save, events, authority.identity), authority);
  const keep = (operationId: string) =>
    data.keep(scope(), life(), operationId, authority.identity, candidate);
  assert.equal(await refusal(keep("missing")), "missingFile");
  await data.stage(
    scope(),
    life(),
    "stage",
    await stageCandidate({ operationId: "stage", record: RECORD }),
  );
  await keep("present");
  assert.deepEqual((await data.readValues(scope(), "other")).files, [REFERENCE]);
  // A saved value naming a reference with each character of its alphabet: the writer leaves it as written, so the
  // hosted keep adapter's scan of the text names what the parent decodes.
  const every = "captured-media:23456789-abcd-4ef0-8a12-3456789abcde:1234567890";
  const named = held.fresh({ scriptStorage: [{ key: "photo", value: every }] });
  const written = named.run().events.map((event) => JSON.stringify(event));
  const text = saveOf(named);
  assert.ok(text.includes(every));
  const decoded = capturedMediaReferencesInData(JSON.parse(`[${text},${written.join(",")}]`));
  assert.ok(decoded.has(every));
  assert.deepEqual(capturedMediaReferencesIn(text, written), decoded);
});

test("a saved value selects the stored files it names, which only their staging lifetime or a selection reaches", async () => {
  const data = await claimed("tease-a");
  const NAMED = `{"v":1,"value":"${REFERENCE}"}`;
  const write = async (
    lifetime: string,
    operationId: string,
    files: readonly string[] = [],
    expected: string | null = NAMED,
  ) =>
    data.editValue(
      scope(),
      life(lifetime),
      operationId,
      valueCandidate({ operationId, key: "photo", value: NAMED, expected, files }),
    );
  const stage = async (lifetime: string, operationId: string, record = RECORD) =>
    data.stage(scope(), life(lifetime), operationId, await stageCandidate({ operationId, record }));
  // A reference with no file stored is the script's text, unless the frame staged it for the value.
  await write("life", "text", [], null);
  assert.equal(await refusal(write("life", "staged, then released", [REFERENCE])), "missingFile");
  await stage("life", "stage");
  assert.equal(await refusal(write("other", "foreign")), "missingFile");
  assert.equal(await data.readFile(scope(), "other", REFERENCE), null);
  assert.deepEqual((await data.readValues(scope(), "other")).files, []);
  assert.equal((await write("life", "write")).savedRevision, 2);
  assert.deepEqual((await data.readValues(scope(), "other")).files, [REFERENCE]);
  assert.notEqual(await data.readFile(scope(), "other", REFERENCE), null);
  assert.equal(await refusal(data.release(scope(), life(), "release", REFERENCE, "d")), "stale");
  const changed = { ...RECORD, data: blob("PNG") };
  assert.equal(await refusal(stage("life", "again", changed)), "identityConflict");
  // The same contents staged by a later lifetime become that lifetime's file.
  const other = { ...RECORD, reference: OTHER_REFERENCE };
  await stage("life", "stage-other", other);
  await stage("later", "stage-other-later", other);
  assert.equal(await refusal(data.release(scope(), life(), "old", OTHER_REFERENCE, "d")), "stale");
  await data.release(scope(), life("later"), "new", OTHER_REFERENCE, "d");
  assert.equal(await data.readFile(scope(), "later", OTHER_REFERENCE), null);
  for (const [value, files] of [
    ['{"v":1,"value":1,"x":2}', []],
    // A staged file the value does not name.
    [NAMED, [OTHER_REFERENCE]],
  ] as const)
    assert.throws(
      () => valueCandidate({ operationId: "x", key: "k", value, expected: null, files }),
      { name: "Refused", refusal: "malformed" },
    );
  const expecting = { operationId: "x", key: "k", value: NAMED, expected: "{}", files: [] };
  assert.throws(() => valueCandidate(expecting), { name: "Refused", refusal: "malformed" });
});

test("an edit of a saved value changes nothing while a session that may still play is kept, one that cannot be read too; after its end it stands on the value it read", async () => {
  const { held, authority, save, events } = await played();
  const backend = memoryBackend(STORES);
  const data = new PlayerData(backend);
  await data.claim(scope());
  const edit = (operationId: string, value: string | null, expected: string | null) =>
    data.editValue(
      scope(),
      life(),
      operationId,
      valueCandidate({ operationId, key: "note", value, expected, files: [] }),
    );
  const [plain, other] = ['{"v":1,"value":"plain"}', '{"v":1,"value":"other"}'];
  const refused = async (word: string) => {
    const before = await data.exportCut(scope());
    assert.equal(await refusal(edit(`edit ${word}`, other, plain)), "unfinished", word);
    assert.deepEqual(await data.exportCut(scope()), before);
  };
  const start = await checkedKeep(startOf(save, events, authority.identity), authority);
  await data.keep(scope(), life(), "start", authority.identity, start);
  await refused("waiting");
  const last = ["local", "tease-a", "normal", events.length - 1];
  await backend.run(["events"], "readwrite", (tx) => tx.put("events", last, "{"));
  await refused("unreadable");
  // EVIDENCE: test: an event the runner made, as JSON.
  const { span } = JSON.parse(events.at(-1)!) as { span: unknown };
  await backend.run(["events"], "readwrite", (tx) =>
    tx.put("events", last, JSON.stringify({ kind: "exit", sequence: 900, span })),
  );
  assert.equal(held.identity, authority.identity);
  assert.equal(await refusal(edit("behind", other, null)), "stale");
  assert.equal((await edit("edit", other, plain)).savedRevision, 2);
  const cut = await data.exportCut(scope());
  assert.deepEqual([cut.values, cut.session === null], [[["note", other]], false]);
});

/**
 * A parent page and its frame sharing one window, the parent's port to the frame retired with the test, and a Start
 * keep whose save check waits until `open`, as for the debug table. The data is kept in `backend`.
 */
async function framed(
  context: TestContext,
  granted: (focused: boolean) => void = () => {},
  {
    retired = () => {},
    backend = memoryBackend(STORES),
    page: parentPage,
  }: { retired?: () => void; backend?: Backend<Rows>; page?: ParentPage } = {},
  {
    entry = "start",
    kept = 0,
    begun = true,
    at = "normal",
    ...room
  }: { entry?: Entry; kept?: number; begun?: boolean; at?: Room } & Pick<
    FrameLifetime,
    "prepared" | "exit" | "toDebugRoom"
  > = {},
) {
  const FRAME = "http://frame.test";
  const PARENT = "http://parent.test";
  // One window for both pages: a message to the frame's origin comes from the parent's, and the other way round.
  interface WindowMessage {
    readonly source: unknown;
    readonly origin: string;
    readonly data: unknown;
    readonly ports: readonly unknown[];
  }
  const listeners: ((event: WindowMessage) => void)[] = [];
  // The frame's end of the port the parent's welcome hands over, to post a request the frame's own client would not.
  let framePort: MessagePort | undefined;
  const page = {
    addEventListener: (_: string, listen: (event: WindowMessage) => void) => listeners.push(listen),
    removeEventListener: (_: string, listen: (event: WindowMessage) => void) =>
      listeners.splice(listeners.indexOf(listen), 1),
    postMessage: (data: unknown, target: string, ports: readonly unknown[] = []) => {
      const [handed] = ports;
      if (target === FRAME && handed instanceof MessagePort) framePort = handed;
      queueMicrotask(() => {
        const origin = target === FRAME ? PARENT : FRAME;
        for (const listen of listeners.slice()) listen({ source: page, origin, data, ports });
      });
    },
    get parent() {
      return page;
    },
  };
  const previous = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", { configurable: true, value: page });
  const { authority, save, events } = await played();
  let open = () => {};
  const gate = new Promise<void>((resolve) => (open = resolve));
  const held: BuildAuthority & SaveAdmission = {
    identity: authority.identity,
    openSave: () => assert.fail("A keep is read as a live capture."),
    openKeep: (text) => {
      const opened = authority.openKeep(text);
      return "refusal" in opened
        ? opened
        : { ...opened, check: async () => (await gate, opened.check()) };
    },
    admitSave: (text) => authority.admitSave(text),
  };
  const data = new PlayerData(backend);
  await data.claim(scope("tease-a"));
  const frame = { contentWindow: page, addEventListener: () => {} };
  const parent = admitFrame(
    frame,
    FRAME,
    scope("tease-a", at),
    1,
    held,
    data,
    { admits: () => true, entry, kept, granted, retired, ...room },
    ...(parentPage === undefined ? [] : [parentPage]),
  );
  // Retired, which closes the port, before the window goes.
  context.after(() => {
    open();
    parent.retire();
    if (previous) Object.defineProperty(globalThis, "window", previous);
    else Reflect.deleteProperty(globalThis, "window");
  });
  const port = await connectParentPort(PARENT, "tease-a");
  assert.ok(framePort !== undefined);
  // The room's writes count from the parent's begin, as after its `ready`.
  if (begun) parent.begin();
  return { port, parent, data, open, start: startOf(save, events, held.identity), framePort, held };
}

test("a hosted frame's writes go out at once: a photo commits past a held keep and its lost answer settles by its status, never a second write; an edit and a discard asked after the keep follow it", async (context) => {
  const { port, data, open, start } = await framed(context);
  // The parent's replies, of which the test drops those `dropped` names, and the frame's photo requests.
  const dropped = new Set<string>();
  let stages = 0;
  const post = MessagePort.prototype.postMessage;
  context.after(() => (MessagePort.prototype.postMessage = post));
  MessagePort.prototype.postMessage = function (this: MessagePort, message: unknown) {
    if (typeof message === "object" && message !== null && "op" in message)
      stages += message.op === "media.stage" ? 1 : 0;
    const result =
      typeof message === "object" && message !== null && "result" in message
        ? message.result
        : null;
    const kind =
      typeof result === "object" && result !== null && "kind" in result ? result.kind : null;
    if (typeof kind === "string" && dropped.delete(kind)) return;
    post.call(this, message);
  };
  dropped.add("media.stage");
  const keep = port.mutate("keep", start);
  const value = { key: "note", value: null, expected: '{"v":1,"value":"plain"}', files: [] };
  const editing = outcomeOf(port.mutate("values.edit", value));
  const discard = port.mutate("session.discard", {});
  const photo = port.mutate("media.stage", { record: RECORD });
  // The photo's receipt, from its status, while the keep is held: no wait of 30 s or for the keep.
  const answered = await Promise.race([photo, delay(2_000, null, { ref: false })]);
  assert.equal(answered?.kind, "media.stage");
  assert.equal(stages, 1);
  open();
  assert.equal((await keep).keptRevision, 1);
  // The edit met the session the keep before it stored.
  assert.equal(await editing, "unfinished");
  assert.equal((await discard).keptRevision, 2);
  // The discard, asked after the keep, ended after it.
  assert.equal((await data.readSession(scope())).selection, null);
});

test("a photo the parent holds is not sent again: one sent before, or one of an earlier lifetime that its stores read; one released or cleared is (#8150)", async (context) => {
  const page: ParentPage = {
    reserve: async () => ({
      current: () => true,
      confirm: async () => true,
      openTransfer: async () => false,
      release: () => {},
    }),
    declined: () => {},
  };
  const { port } = await framed(context, undefined, { page });
  const sent: string[] = [];
  const opened = () =>
    hostedStores(
      {
        ...port,
        mutate: (op, payload, id) => {
          sent.push(op);
          return port.mutate(op, payload, id);
        },
      },
      "tease-a",
    );
  const photo = { ...RECORD, namespace: "tease-a" };
  const first = opened();
  await first.keptSessions.media.add(photo);
  await first.keptSessions.media.add(photo);
  assert.deepEqual(sent.splice(0), ["media.stage"]);
  const later = opened();
  await later.scriptStorage.load();
  await later.keptSessions.media.add(photo);
  assert.deepEqual(sent.splice(0), []);
  await later.keptSessions.media.delete("tease-a", REFERENCE);
  await later.keptSessions.media.add(photo);
  assert.deepEqual(sent, ["media.release", "media.stage"]);
  await later.keptSessions.clear("tease-a", true);
  await later.keptSessions.media.add(photo);
  assert.deepEqual(sent.splice(2), ["saved.clear", "media.stage"]);
  assert.notEqual(await later.keptSessions.media.get("tease-a", REFERENCE), null);
});

test("a frame's lifetime closes its port and settles once the write in its transaction committed; a write or an Exit after it retired is refused (92797 on #6099)", async (context) => {
  // The next write transaction is held once it began, until `commit`.
  const memory = memoryBackend(STORES);
  let hold = false;
  let began = () => {};
  let commit = () => {};
  const inside = new Promise<void>((resolve) => (began = resolve));
  const committed = new Promise<void>((resolve) => (commit = resolve));
  // A failed assertion still lets the held write commit, and the port close.
  context.after(() => commit());
  const backend: typeof memory = {
    durable: memory.durable,
    run: (stores, mode, work) =>
      memory.run(stores, mode, async (tx) => {
        if (hold && mode === "readwrite") {
          hold = false;
          began();
          await committed;
        }
        return work(tx);
      }),
  };
  let closed = false;
  let exits = 0;
  const { port, parent } = await framed(
    context,
    undefined,
    { retired: () => (closed = true), backend },
    { exit: () => (exits += 1) },
  );
  const write = (value: number) =>
    port.mutate("values.edit", {
      key: "n",
      value: `{"v":1,"value":${value}}`,
      expected: null,
      files: [],
    });
  hold = true;
  const first = write(1);
  await inside;
  parent.retire();
  // The write's refusal comes after the Exit posted before it reached the retired port.
  port.exit();
  await assert.rejects(write(2), { name: "ParentRefused", refusal: "aborted" });
  assert.equal(exits, 0);
  assert.equal(closed, false);
  let settled = false;
  void parent.settled.then(() => (settled = true));
  await delay(0);
  assert.equal(settled, false);
  commit();
  assert.equal((await first).kind, "values.edit");
  await delay(0);
  assert.deepEqual([closed, settled], [true, true]);
});

test("the parent grants the welcomed frame input naming the last request it received, a grant before the frame listens kept for it", async (context) => {
  const { port, parent } = await framed(context);
  const grants: [number, boolean][] = [];
  // The parent answers a read after what it sent before on the port: the frame has that by then.
  const delivered = () => port.read("deletion.owed", {});
  assert.equal(parent.grant(true), true);
  await delivered();
  port.onGrant((after, focus) => grants.push([after, focus]));
  assert.equal(parent.grant(false), true);
  await delivered();
  assert.deepEqual(grants, [
    [0, true],
    [1, false],
  ]);
  assert.equal(port.nextRequestId(), 3);
});

test("the parent's word on a pinch of its page reaches the room, the last one also before it listens; one that is no boolean says nothing", async (context) => {
  const { port, parent, framePort } = await framed(context);
  const told: boolean[] = [];
  const delivered = () => port.read("deletion.owed", {});
  parent.magnified(false);
  parent.magnified(true);
  await delivered();
  port.onMagnified((magnified) => told.push(magnified));
  assert.deepEqual(told, [true]);
  const malformed = { kind: "teasescript-parent-magnified", magnified: "false" };
  framePort.dispatchEvent(new MessageEvent("message", { data: malformed }));
  assert.deepEqual(told, [true]);
  parent.magnified(false);
  await delivered();
  assert.deepEqual(told, [true, false]);
});

test("a malformed saved, transfer, theme or deletion request leaves the next grant naming the last request that decoded before it", async (context) => {
  const { port, parent, framePort } = await framed(context);
  const grants: number[] = [];
  port.onGrant((after) => grants.push(after));
  // The frame's replies to the requests it posts itself, by id.
  const replies = new Map<number, (refusal: unknown) => void>();
  framePort.addEventListener("message", (event) => {
    const { requestId, refusal } = { requestId: null, refusal: null, ...Object(event.data) };
    if (typeof requestId === "number") replies.get(requestId)?.(refusal);
  });
  const malformed = [
    ["saved.clear", {}],
    ["transfer.open", { kind: "neither" }],
    ["page.theme", { dark: "invalid" }],
    ["saved.revision", { clearId: 7 }],
    ["saved.clearDropped", { clearId: 7 }],
    ["deletion.owed", { extra: 1 }],
    ["deletion.done", {}],
  ] as const;
  for (const [index, [op, payload]] of malformed.entries()) {
    // The last request that decodes, then a malformed one with a higher id, answered before the grant: no valid request
    // comes between them. The read after the grant only delivers it.
    await port.read("deletion.owed", {});
    const last = port.nextRequestId() - 1;
    const refused = new Promise((settle) => replies.set(1_000 + index, settle));
    framePort.postMessage({ requestId: 1_000 + index, op, payload });
    assert.equal(await refused, "malformed", op);
    assert.equal(parent.grant(true), true, op);
    await port.read("deletion.owed", {});
    assert.equal(grants.at(-1), last, op);
  }
});

test("the frame's acknowledgment counts only for the hand-over of the parent's last grant; a launch without Debug welcomes a room that offers none", async (context) => {
  const acknowledged: boolean[] = [];
  const { port, parent } = await framed(context, (focused) => acknowledged.push(focused));
  assert.equal(port.debug, false);
  port.onGrant(() => {});
  // Each side reads the other's messages in order: by a read's answer both have what was sent before.
  const delivered = () => port.read("deletion.owed", {});
  parent.grant(true);
  await delivered();
  // The first hand-over's acknowledgment arrives after a second grant, with no request between them.
  port.granted(true);
  parent.grant(false);
  await delivered();
  port.granted(false);
  await delivered();
  assert.deepEqual(acknowledged, [false]);
});

/*
 * #5853: the hallway's entry and return on the port. The welcome names the player's choice; the room's first answer to
 * it alone counts; the parent's begin reaches the room whenever it listens. #6097: it says the launch offers Debug.
 */
test("the welcome names the player's choice and that the launch offers Debug; the room's first answer to it alone counts; the parent's begin reaches the room also before it listens; an Exit and a Debug on reach the parent", async (context) => {
  const prepared: string[] = [];
  let exits = 0;
  const pressed: boolean[] = [];
  const { port, parent } = await framed(
    context,
    () => {},
    {},
    {
      entry: "restart",
      prepared: (outcome) => prepared.push(outcome),
      exit: () => (exits += 1),
      toDebugRoom: (dark) => pressed.push(dark),
    },
  );
  assert.deepEqual([port.entry, port.debug], ["restart", true]);
  port.prepared("ready");
  port.prepared("failed");
  parent.begin();
  await port.read("deletion.owed", {});
  assert.deepEqual(prepared, ["ready"]);
  let begun = 0;
  port.onBegin(() => (begun += 1));
  assert.equal(begun, 1);
  port.exit();
  port.toDebugRoom();
  await port.read("deletion.owed", {});
  assert.deepEqual([exits, pressed], [1, [false]]);
  let kept = () => {};
  port.onLeave(() => new Promise<void>((resolve) => (kept = resolve)));
  let left = false;
  const leaving = parent.leave().then(() => (left = true));
  await port.read("deletion.owed", {});
  assert.equal(left, false);
  kept();
  await leaving;
  // One the room does not answer ends with its lifetime.
  const unanswered = parent.leave();
  parent.retire();
  await unanswered;
});

/** How a port write of the frame ended: `committed`, or the parent's refusal. */
const outcomeOf = (work: Promise<unknown>) =>
  work.then(
    () => "committed",
    (error: { readonly name: string; readonly refusal?: string }) =>
      error.name === "ParentRefused" ? error.refusal : String(error),
  );

test("a Restart's first keep after another tab kept a session is stale: the other tab's selection stays (90632 on #6099)", async (context) => {
  const { port, data, open, start, held } = await framed(
    context,
    undefined,
    {},
    { entry: "restart" },
  );
  open();
  await data.keep(
    scope(),
    life("other tab"),
    "other",
    held.identity,
    await checkedKeep({ ...start, operationId: "other", events: [] }, held),
  );
  const before = (await data.readSession(scope())).selection;
  assert.equal(await outcomeOf(port.mutate("keep", start)), "stale");
  assert.deepEqual((await data.readSession(scope())).selection, before);
});

test("a Restart protects the selection it replaces until its first keep: a capture's discard and an append before it are refused and change nothing, and the first keep then replaces it (91262 on #6099)", async (context) => {
  const { port, data, open, start, held } = await framed(
    context,
    undefined,
    {},
    { entry: "restart", kept: 1 },
  );
  open();
  // The session Restart replaces, kept before at revision 1.
  await data.keep(
    scope(),
    life("before"),
    "before",
    held.identity,
    await checkedKeep({ ...start, operationId: "before" }, held),
  );
  const before = await data.readSession(scope());
  assert.equal(await outcomeOf(port.mutate("session.discard", {})), "stale");
  const append = {
    ...start,
    kind: "append" as const,
    from: start.events.length,
    base: 1,
    events: [],
  };
  assert.equal(await outcomeOf(port.mutate("keep", append)), "stale");
  assert.deepEqual(await data.readSession(scope()), before);
  assert.equal((await port.mutate("keep", start)).keptRevision, 2);
});

test("a room reads only the selection its choice was offered at: once another tab moved it, the read is refused as stale (91262 on #6099)", async (context) => {
  const { port, data, open, start, held } = await framed(
    context,
    undefined,
    {},
    { entry: "continue" },
  );
  open();
  assert.equal((await port.read("session.read", {})).keptRevision, 0);
  await data.keep(
    scope(),
    life("other tab"),
    "other",
    held.identity,
    await checkedKeep({ ...start, operationId: "other" }, held),
  );
  assert.equal(await outcomeOf(port.read("session.read", {})), "stale");
});

test("before the parent's begin the room writes nothing of its session and opens no Clear or transfer (91351 on #5853, clause 2)", async (context) => {
  const { port, parent, open, start } = await framed(context, undefined, {}, { begun: false });
  open();
  assert.equal(await outcomeOf(port.mutate("keep", start)), "declined");
  assert.equal(await outcomeOf(port.mutate("session.discard", {})), "declined");
  assert.equal(await outcomeOf(port.read("saved.revision", { clearId: "early" })), "declined");
  assert.equal(
    await outcomeOf(port.read("transfer.open", PAYLOAD_SAMPLES["transfer.open"])),
    "declined",
  );
  parent.begin();
  assert.equal((await port.mutate("keep", start)).keptRevision, 1);
});

/*
 * #6097: the Debug room's session and saved data in the parent's database, each replaced only by the
 * commit that writes its replacement (deciding cases 1 to 4 and 6 of the plan, answers written before the run).
 */

const DEBUG = scope("tease-a", "debug");

/** Every row of `at` a room keeps: session, events, values and selected files with their bytes, and its revisions. */
async function roomOf(data: PlayerData, at: Scope) {
  const cut = await data.exportCut(at);
  const files = await Promise.all(
    cut.files.map(async ({ data: bytes, ...file }) => ({ ...file, bytes: await bytes.text() })),
  );
  return { ...cut, files };
}

/** Debug on's copy at both rooms' cuts now (`PlayerData.copyInto`), current unless `current` says otherwise. */
async function attempt(data: PlayerData, current = () => true) {
  const [from, to] = [await data.revisions(scope()), await data.revisions(DEBUG)];
  return {
    source: { kept: from.keptRevision, saved: from.savedRevision },
    destination: { kept: to.keptRevision, saved: to.savedRevision },
    current,
  };
}

/**
 * A room of `data` keeping at `at` a session of the build `run` played, with its first `count` events, whose saved value
 * `key` names `record`, stored with it.
 */
async function keeping(
  data: PlayerData,
  at: Scope,
  { held, authority }: Pick<Awaited<ReturnType<typeof played>>, "held" | "authority">,
  key: string,
  record: typeof RECORD,
  count = Infinity,
) {
  const id = `${at.room}-${key}`;
  await data.stage(
    at,
    life(id),
    `${id}-stage`,
    await stageCandidate({ operationId: `${id}-stage`, record }),
  );
  const runner = held.fresh({
    storedFiles: [record.reference],
    scriptStorage: [
      { key: "note", value: "plain" },
      { key, value: record.reference },
    ],
  });
  const events = runner.run().events.slice(0, count);
  const start = startOf(
    saveOf(runner),
    events.map((event) => JSON.stringify(event)),
    authority.identity,
    "start",
    ["note", key],
  );
  const keep = await checkedKeep(start, authority);
  await data.keep(at, life(id), `${id}-keep`, authority.identity, keep);
}

test("Debug on copies the Playroom into the Debug room in one commit: the Debug room's session, values and photos replaced by the copy's, the Playroom as it was (deciding case 1)", async () => {
  const run = await played();
  const data = await claimed("tease-a");
  await keeping(data, scope(), run, "a", RECORD);
  const other = { ...RECORD, reference: OTHER_REFERENCE, data: blob("dbg") };
  await keeping(data, DEBUG, run, "b", other, 1);
  const playroom = await roomOf(data, scope());
  const debugBefore = await roomOf(data, DEBUG);
  const receipt = await data.copyInto(DEBUG, scope(), life(), "copy", await attempt(data));
  const copied = await roomOf(data, DEBUG);
  assert.deepEqual(copied.session, playroom.session);
  assert.deepEqual(copied.values, playroom.values);
  assert.deepEqual(copied.files, playroom.files);
  assert.deepEqual(
    [copied.keptRevision, copied.savedRevision],
    [debugBefore.keptRevision + 1, debugBefore.savedRevision + 1],
  );
  assert.deepEqual(
    [receipt.keptRevision, receipt.savedRevision],
    [copied.keptRevision, copied.savedRevision],
  );
  assert.deepEqual(await roomOf(data, scope()), playroom);
  assert.equal(await data.readFile(DEBUG, "any", OTHER_REFERENCE), null);
});

test("the first Start of a Debug room never made copies the Playroom's saved values and photos, not its session", async () => {
  const run = await played();
  const data = await claimed("tease-a");
  await keeping(data, scope(), run, "a", RECORD);
  const playroom = await roomOf(data, scope());
  const receipt = await data.copyInto(DEBUG, scope(), life(), "first", null);
  const copied = await roomOf(data, DEBUG);
  assert.equal(copied.session, null);
  assert.deepEqual([copied.values, copied.files], [playroom.values, playroom.files]);
  assert.deepEqual(
    [copied.keptRevision, copied.savedRevision, receipt.keptRevision, receipt.savedRevision],
    [0, 1, 0, 1],
  );
  assert.deepEqual(await roomOf(data, scope()), playroom);
});

test("Debug on's copy touches no Debug row unless current, both rooms at their cuts and a session kept at the source; else refused, the whole Debug cut as it was", async () => {
  const run = await played();
  const data = await claimed("tease-a");
  await keeping(data, scope(), run, "a", RECORD);
  const other = { ...RECORD, reference: OTHER_REFERENCE, data: blob("dbg") };
  await keeping(data, DEBUG, run, "b", other, 1);
  const debugBefore = await roomOf(data, DEBUG);
  const at = await attempt(data);
  const moved = (cut: typeof at.source, by: Partial<typeof at.source>) => ({ ...cut, ...by });
  const refusals = [
    await refusal(
      data.copyInto(DEBUG, scope(), life(), "not-current", await attempt(data, () => false)),
    ),
    // The source or the destination moved: kept, or saved alone.
    await refusal(
      data.copyInto(DEBUG, scope(), life(), "s-kept", {
        ...at,
        source: moved(at.source, { kept: at.source.kept - 1 }),
      }),
    ),
    await refusal(
      data.copyInto(DEBUG, scope(), life(), "s-saved", {
        ...at,
        source: moved(at.source, { saved: at.source.saved - 1 }),
      }),
    ),
    await refusal(
      data.copyInto(DEBUG, scope(), life(), "d-kept", {
        ...at,
        destination: moved(at.destination, { kept: at.destination.kept - 1 }),
      }),
    ),
    await refusal(
      data.copyInto(DEBUG, scope(), life(), "d-saved", {
        ...at,
        destination: moved(at.destination, { saved: at.destination.saved - 1 }),
      }),
    ),
  ];
  assert.deepEqual(refusals, ["aborted", "stale", "stale", "stale", "stale"]);
  assert.deepEqual(await roomOf(data, DEBUG), debugBefore);
  // A Debug room made already takes no second copy of the saved data alone: nothing changes.
  await data.copyInto(DEBUG, scope(), life(), "made", null);
  assert.deepEqual(await roomOf(data, DEBUG), debugBefore);
  // Another tenure claims the Tease (epoch 2): the first one's writes to either room are fenced.
  assert.equal(await data.claim(scope()), 2);
  assert.equal(await refusal(data.copyInto(DEBUG, scope(), life(), "ended", at)), "superseded");
  const write = (at: Scope, operationId: string) =>
    data.editValue(
      at,
      life(),
      operationId,
      valueCandidate({
        operationId,
        key: "z",
        value: '{"v":1,"value":1}',
        expected: null,
        files: [],
      }),
    );
  assert.equal(await refusal(write(DEBUG, "old-debug")), "superseded");
  assert.deepEqual(await roomOf(data, DEBUG), debugBefore);
  // A Playroom with saved data and no session kept, at its own cut: nothing to copy.
  const later = { id: "later", epoch: 2 };
  const { keptRevision } = await data.revisions(scope());
  await data.discard(scope(), later, "drop", "digest", keptRevision);
  assert.equal(
    await refusal(data.copyInto(DEBUG, scope(), later, "absent", await attempt(data))),
    "stale",
  );
  assert.deepEqual(await roomOf(data, DEBUG), debugBefore);
});

test("the Playroom's cut read as its lifetime retires comes after a keep already in its transaction: committed, the read holds it; refused, the keep before", async () => {
  const { authority, save, events } = await played();
  const data = await claimed("tease-a");
  const first = await checkedKeep(startOf(save, events.slice(0, 1), authority.identity), authority);
  const before = await data.keep(scope(), life("first"), "first", authority.identity, first);
  const whole = startOf(save, events, authority.identity);
  const next = await checkedKeep(whole, authority);
  // Begun in this order, as the retiring port's last write and the read Debug on starts.
  const kept = data.keep(scope(), life("last"), "last", authority.identity, next);
  const read = data.selected(scope());
  const [receipt, seen] = await Promise.all([kept, read]);
  assert.deepEqual(
    [seen.reviewed.keptRevision, seen.reviewed.savedRevision],
    [receipt.keptRevision, receipt.savedRevision],
  );
  assert.notEqual(receipt.keptRevision, before.keptRevision);
  // Under the epoch that owns the Tease, refused inside its transaction: it replaces a revision no longer selected.
  const stale = { ...next, base: before.keptRevision };
  const refused = data.keep(scope(), life("refused"), "refused", authority.identity, stale);
  const after = data.selected(scope());
  assert.equal(await refusal(refused), "stale");
  assert.equal((await after).reviewed.keptRevision, receipt.keptRevision);
});

test("Restart session keeps the Debug room's session and saved data until its first keep, which stores both anew, an edit before it refused; the Playroom is untouched", async (context) => {
  const backend = memoryBackend(STORES);
  const { port, data, open, start } = await framed(
    context,
    undefined,
    { backend },
    { entry: "restart", kept: 1, at: "debug" },
  );
  open();
  const run = await played();
  await keeping(data, DEBUG, run, "b", RECORD, 1);
  const playroom = await roomOf(data, scope());
  const edit = { key: "c", value: '{"v":1,"value":3}', expected: null, files: [] };
  assert.equal(await outcomeOf(port.mutate("values.edit", edit)), "unfinished");
  assert.deepEqual(
    (await port.read("values.read", {})).entries.map(([key]) => key),
    ["b", "note"],
  );
  // A run that began with both values and deleted one.
  const deleting = { ...start, changed: ["b", "note"] };
  assert.equal((await port.mutate("keep", deleting)).keptRevision, 2);
  assert.deepEqual((await data.readSession(DEBUG)).selection?.events, start.events);
  assert.deepEqual(
    (await data.readValues(DEBUG, "any")).entries.map(([key]) => key),
    ["note"],
  );
  assert.deepEqual(await roomOf(data, scope()), playroom);
});

test("the Debug room's Clear deletes its session, events, values and photos in one commit at both revisions its offer read, Continue offered or not; a moved room refuses it whole; the Playroom is untouched", async () => {
  const run = await played();
  const { authority, save, events } = run;
  const data = await claimed("tease-a");
  await keeping(data, scope(), run, "a", RECORD);
  await keeping(data, DEBUG, run, "b", { ...RECORD, reference: OTHER_REFERENCE });
  const playroom = await roomOf(data, scope());
  const reviewed = { ...(await data.revisions(DEBUG)) };
  const clear = (id: string) =>
    data.clear(DEBUG, life(), id, digestOf(["saved.clear", id]), reviewed, true);
  // Another tab kept in the Debug room after the offer was read: the press made on it deletes nothing.
  const kept = startOf(save, events, authority.identity);
  const other = await checkedKeep(kept, authority);
  await data.keep(DEBUG, life("other"), "other", authority.identity, other);
  const moved = await roomOf(data, DEBUG);
  await assert.rejects(
    clear("stale"),
    (error) => error instanceof Refused && error.refusal === "stale",
  );
  assert.deepEqual(await roomOf(data, DEBUG), moved);
  Object.assign(reviewed, await data.revisions(DEBUG));
  const receipt = await clear("clear");
  const cleared = await roomOf(data, DEBUG);
  assert.deepEqual([cleared.session, cleared.values, cleared.files], [null, [], []]);
  const revision = cleared.savedRevision;
  assert.deepEqual(await data.owedDeletions(DEBUG), [{ clearId: "clear", revision }]);
  assert.deepEqual(
    [cleared.keptRevision, cleared.savedRevision, receipt.keptRevision, receipt.savedRevision],
    [
      moved.keptRevision + 1,
      moved.savedRevision + 1,
      moved.keptRevision + 1,
      moved.savedRevision + 1,
    ],
  );
  assert.deepEqual(await roomOf(data, scope()), playroom);
});

test("photos alone are something the Debug room keeps: after its session was discarded they count, and its Clear deletes them", async () => {
  const { held, authority } = await played();
  const data = await claimed("tease-a");
  await data.stage(
    DEBUG,
    life(),
    "photo",
    await stageCandidate({ operationId: "photo", record: RECORD }),
  );
  // A value names the photo, which selects it, and goes again: the photo stays.
  const named = `{"v":1,"value":"${REFERENCE}"}`;
  for (const edit of [
    { operationId: "p", key: "p", value: named, expected: null, files: [REFERENCE] },
    { operationId: "p-gone", key: "p", value: null, expected: named, files: [] },
  ])
    await data.editValue(DEBUG, life(), edit.operationId, valueCandidate(edit));
  const start = startOf(saveOf(held.fresh({})), [], authority.identity);
  await data.keep(DEBUG, life(), "keep", authority.identity, await checkedKeep(start, authority));
  await data.discard(DEBUG, life(), "discard", digestOf(["session.discard"]), 1);
  const kept = await data.reviewOf(DEBUG);
  assert.deepEqual([kept.values, kept.files], [0, 1]);
  await data.clear(DEBUG, life(), "clear", digestOf(["saved.clear"]), kept.reviewed, false);
  assert.deepEqual((await data.reviewOf(DEBUG)).files, 0);
});

test("a hosted Debug room's Export and Import are the Playroom's: the parent hands its dialog the Playroom's scope and the Debug room's own view, whatever the frame says", async (context) => {
  const asked: TransferAsked[] = [];
  const page: ParentPage = {
    reserve: async () => ({
      current: () => true,
      confirm: async () => false,
      openTransfer: async (transfer) => (asked.push(transfer), true),
      release: () => {},
    }),
    declined: () => {},
  };
  const { port } = await framed(context, undefined, { page }, { entry: "continue", at: "debug" });
  // A frame that says it is not in its Debug room changes nothing: the room is the parent's binding.
  const view = { title: null, sessionInProgress: true, sessionExport: null, debugRoom: false };
  assert.equal((await port.read("transfer.open", { kind: "import", view })).opened, true);
  assert.deepEqual(
    asked.map(({ scope: at, view: shown }) => [at.room, shown.debugRoom]),
    [["normal", true]],
  );
});
