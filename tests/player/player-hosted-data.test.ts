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
    identity: null,
    save: "{}",
    events: [],
    marks: NO_MARKS,
    recording: RECORDING,
    files: [],
  },
  "session.discard": { operationId: "op" },
  "values.read": {},
  "values.write": { operationId: "op", key: "k", value: null, others: [], files: [] },
  "values.move": { operationId: "op", moves: [{ from: "points", to: "~k3x9m" }] },
  "media.read": { reference: REFERENCE },
  "media.stage": { operationId: "op", record: RECORD },
  "media.release": { operationId: "op", reference: REFERENCE },
  "operation.status": { operationId: "op" },
  "saved.clear": { operationId: "op", savedRevision: 0, recordings: 1, listDigest: "a".repeat(64) },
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
  "values.write": { ...RECEIPT, kind: "values.write" },
  "values.move": { ...RECEIPT, kind: "values.move" },
  "media.read": { record: RECORD },
  "media.stage": { ...RECEIPT, kind: "media.stage" },
  "media.release": { ...RECEIPT, kind: "media.release" },
  "operation.status": { status: "committed", receipt: RECEIPT },
  "saved.clear": { ...RECEIPT, kind: "saved.clear" },
  "transfer.open": { opened: true },
  "page.theme": {},
  "saved.revision": { savedRevision: 3 },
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
  // A move onto a key that moves too has no order that both stores share.
  const moves = [
    { from: "a", to: "b" },
    { from: "b", to: "c" },
  ];
  const chain = { requestId: 1, op: "values.move", payload: { operationId: "op", moves } };
  assert.equal(decodeRequest(chain), null);
  // A write that takes its own value away is none.
  const own = { operationId: "op", key: "k", value: "1", files: [], others: ["k"] };
  assert.equal(decodeRequest({ requestId: 1, op: "values.write", payload: own }), null);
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
  const authority = buildAuthority(build, async () => null);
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
) =>
  ({
    operationId,
    kind: "start",
    from: 0,
    base: null,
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

test("a move of saved values, and a write with the other rows of its key, is one transaction and one revision", async () => {
  const data = await claimed("tease-a");
  const write = (key: string, value: number, others: readonly string[] = []) => {
    const operationId = `write ${key} ${value}`;
    const text = `{"v":1,"value":${value}}`;
    const candidate = valueCandidate({ operationId, key, value: text, files: [], others });
    return data.writeValue(scope(), life(), operationId, candidate);
  };
  await write("points", 7);
  await write("~k3x9m", 3);
  await write("dish.Jo", 4);
  const moves = [
    { from: "points", to: "~k3x9m" },
    { from: "gone", to: "~c6r2p" },
    { from: "dish.Jo", to: "Jo~m4q8t" },
  ];
  const move = () => data.moveValues(scope(), life(), "move", moves);
  assert.equal((await move()).savedRevision, 4);
  // Asked again after a lost answer, it is the same move.
  assert.equal((await move()).savedRevision, 4);
  assert.deepEqual((await data.readValues(scope(), "life")).entries, [
    ["Jo~m4q8t", '{"v":1,"value":4}'],
    ["~k3x9m", '{"v":1,"value":7}'],
  ]);
  assert.equal((await write("dish.Jo", 5)).savedRevision, 5);
  assert.equal((await write("~h2v7d", 6, ["Jo~m4q8t", "dish.Jo"])).savedRevision, 6);
  assert.deepEqual((await data.readValues(scope(), "life")).entries, [
    ["~h2v7d", '{"v":1,"value":6}'],
    ["~k3x9m", '{"v":1,"value":7}'],
  ]);
});

test("a saved value selects the stored files it names, which only their staging lifetime or a selection reaches", async () => {
  const data = await claimed("tease-a");
  const write = async (lifetime: string, operationId: string, files: readonly string[] = []) =>
    data.writeValue(
      scope(),
      life(lifetime),
      operationId,
      valueCandidate({
        operationId,
        key: "photo",
        value: `{"v":1,"value":"${REFERENCE}"}`,
        others: [],
        files,
      }),
    );
  const stage = async (lifetime: string, operationId: string, record = RECORD) =>
    data.stage(scope(), life(lifetime), operationId, await stageCandidate({ operationId, record }));
  // A reference with no file stored is the script's text, unless the frame staged it for the value.
  await write("life", "text");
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
    [`{"v":1,"value":"${REFERENCE}"}`, [OTHER_REFERENCE]],
  ] as const)
    assert.throws(() => valueCandidate({ operationId: "x", key: "k", value, others: [], files }), {
      name: "Refused",
      refusal: "malformed",
    });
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

test("a hosted frame's writes go out at once: a saved value commits past a held keep and its lost answer settles by its status, never a second write, and a discard follows the keep", async (context) => {
  const { port, data, open, start } = await framed(context);
  // The parent's replies, of which the test drops those `dropped` names, and the frame's saved-value requests.
  const dropped = new Set<string>();
  let valueWrites = 0;
  const post = MessagePort.prototype.postMessage;
  context.after(() => (MessagePort.prototype.postMessage = post));
  MessagePort.prototype.postMessage = function (this: MessagePort, message: unknown) {
    if (typeof message === "object" && message !== null && "op" in message)
      valueWrites += message.op === "values.write" ? 1 : 0;
    const result =
      typeof message === "object" && message !== null && "result" in message
        ? message.result
        : null;
    const kind =
      typeof result === "object" && result !== null && "kind" in result ? result.kind : null;
    if (typeof kind === "string" && dropped.delete(kind)) return;
    post.call(this, message);
  };
  dropped.add("values.write");
  const keep = port.mutate("keep", start);
  const discard = port.mutate("session.discard", {});
  const value = port.mutate("values.write", {
    key: "n",
    value: '{"v":1,"value":1}',
    others: [],
    files: [],
  });
  // The saved value's receipt, from its status, while the keep is held: no wait of 30 s or for the keep.
  const answered = await Promise.race([value, delay(2_000, null, { ref: false })]);
  assert.equal(answered?.kind, "values.write");
  assert.equal(valueWrites, 1);
  open();
  assert.equal((await keep).keptRevision, 1);
  assert.equal((await discard).keptRevision, 2);
  // The discard, asked after the keep, ended after it.
  assert.equal((await data.readSession(scope())).selection, null);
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
    port.mutate("values.write", {
      key: "n",
      value: `{"v":1,"value":${value}}`,
      others: [],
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
  assert.equal((await first).kind, "values.write");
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

/** A room of `data` keeping `start`'s session at `at`, the value `key`, and `record` selected by it. */
async function keeping(
  data: PlayerData,
  at: Scope,
  held: BuildAuthority & SaveAdmission,
  start: ReturnType<typeof startOf>,
  key: string,
  record: typeof RECORD,
) {
  const id = `${at.room}-${key}`;
  await data.keep(at, life(id), `${id}-keep`, held.identity, await checkedKeep(start, held));
  await data.stage(
    at,
    life(id),
    `${id}-stage`,
    await stageCandidate({ operationId: `${id}-stage`, record }),
  );
  await data.writeValue(
    at,
    life(id),
    `${id}-value`,
    valueCandidate({
      operationId: `${id}-value`,
      key,
      value: `{"v":1,"value":"${record.reference}"}`,
      others: [],
      files: [record.reference],
    }),
  );
}

test("Debug on copies the Playroom into the Debug room in one commit: the Debug room's session, values and photos replaced by the copy's, the Playroom as it was (deciding case 1)", async () => {
  const { authority, save, events } = await played();
  const data = await claimed("tease-a");
  await keeping(data, scope(), authority, startOf(save, events, authority.identity), "a", RECORD);
  const other = { ...RECORD, reference: OTHER_REFERENCE, data: blob("dbg") };
  await keeping(
    data,
    DEBUG,
    authority,
    startOf(save, events.slice(0, 1), authority.identity),
    "b",
    other,
  );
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
  const { authority, save, events } = await played();
  const data = await claimed("tease-a");
  await keeping(data, scope(), authority, startOf(save, events, authority.identity), "a", RECORD);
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
  const { authority, save, events } = await played();
  const data = await claimed("tease-a");
  await keeping(data, scope(), authority, startOf(save, events, authority.identity), "a", RECORD);
  const other = { ...RECORD, reference: OTHER_REFERENCE, data: blob("dbg") };
  await keeping(
    data,
    DEBUG,
    authority,
    startOf(save, events.slice(0, 1), authority.identity),
    "b",
    other,
  );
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
    data.writeValue(
      at,
      life(),
      operationId,
      valueCandidate({ operationId, key: "z", value: '{"v":1,"value":1}', others: [], files: [] }),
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
  const next = await checkedKeep(startOf(save, events, authority.identity), authority);
  // Begun in this order, as the retiring port's last write and the read Debug on starts.
  const kept = data.keep(scope(), life("last"), "last", authority.identity, next);
  const read = data.selectedForClear(scope());
  const [receipt, seen] = await Promise.all([kept, read]);
  assert.deepEqual(
    [seen.reviewed.keptRevision, seen.reviewed.savedRevision],
    [receipt.keptRevision, receipt.savedRevision],
  );
  assert.notEqual(receipt.keptRevision, before.keptRevision);
  // Under the epoch that owns the Tease, refused inside its transaction: it replaces a revision no longer selected.
  const stale = { ...next, base: before.keptRevision };
  const refused = data.keep(scope(), life("refused"), "refused", authority.identity, stale);
  const after = data.selectedForClear(scope());
  assert.equal(await refusal(refused), "stale");
  assert.equal((await after).reviewed.keptRevision, receipt.keptRevision);
});

test("Restart session keeps the Debug room's session until its first keep and its saved data throughout; the Playroom is untouched", async (context) => {
  const backend = memoryBackend(STORES);
  const { port, data, open, start, held } = await framed(
    context,
    undefined,
    { backend },
    { entry: "restart", kept: 1, at: "debug" },
  );
  open();
  const before = { ...start, operationId: "before", events: start.events.slice(0, 1) };
  await data.keep(DEBUG, life("before"), "before", held.identity, await checkedKeep(before, held));
  await data.writeValue(
    DEBUG,
    life("before"),
    "b",
    valueCandidate({
      operationId: "b",
      key: "b",
      value: '{"v":1,"value":2}',
      others: [],
      files: [],
    }),
  );
  const playroom = await roomOf(data, scope());
  await port.mutate("values.write", {
    key: "c",
    value: '{"v":1,"value":3}',
    others: [],
    files: [],
  });
  assert.deepEqual(
    (await port.read("values.read", {})).entries.map(([key]) => key),
    ["b", "c"],
  );
  assert.equal((await port.mutate("keep", start)).keptRevision, 2);
  assert.deepEqual((await data.readSession(DEBUG)).selection?.events, start.events);
  assert.deepEqual(
    (await data.readValues(DEBUG, "any")).entries.map(([key]) => key),
    ["b", "c"],
  );
  assert.deepEqual(await roomOf(data, scope()), playroom);
});

test("the Debug room's Clear deletes its session, events, values and photos in one commit at both revisions its offer read, Continue offered or not; a moved room refuses it whole; the Playroom is untouched", async () => {
  const { authority, save, events } = await played();
  const data = await claimed("tease-a");
  const start = startOf(save, events, authority.identity);
  await keeping(data, scope(), authority, start, "a", RECORD);
  await keeping(data, DEBUG, authority, start, "b", { ...RECORD, reference: OTHER_REFERENCE });
  const playroom = await roomOf(data, scope());
  const offer = await data.revisions(DEBUG);
  const reviewed = { ...offer, continueOffered: false };
  const clear = (id: string) =>
    data.clear(DEBUG, life(), id, digestOf(["saved.clear", id]), reviewed, false, true);
  // Another tab wrote in the Debug room after the offer was read: the press made on it deletes nothing.
  await data.writeValue(
    DEBUG,
    life("other"),
    "c",
    valueCandidate({
      operationId: "c",
      key: "c",
      value: '{"v":1,"value":3}',
      others: [],
      files: [],
    }),
  );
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
  const { authority, save, events } = await played();
  const data = await claimed("tease-a");
  await data.keep(
    DEBUG,
    life(),
    "keep",
    authority.identity,
    await checkedKeep(startOf(save, events, authority.identity), authority),
  );
  await data.stage(
    DEBUG,
    life(),
    "photo",
    await stageCandidate({ operationId: "photo", record: RECORD }),
  );
  // A value names the photo, which selects it, and goes again: the photo stays.
  const named = {
    key: "p",
    value: `{"v":1,"value":"${REFERENCE}"}`,
    others: [],
    files: [REFERENCE],
  };
  await data.writeValue(DEBUG, life(), "p", valueCandidate({ operationId: "p", ...named }));
  await data.writeValue(
    DEBUG,
    life(),
    "p-gone",
    valueCandidate({ operationId: "p-gone", key: "p", value: null, others: [], files: [] }),
  );
  await data.discard(DEBUG, life(), "discard", digestOf(["session.discard"]), 1);
  const kept = await data.reviewOf(DEBUG);
  assert.deepEqual([kept.values, kept.files], [0, 1]);
  await data.clear(
    DEBUG,
    life(),
    "clear",
    digestOf(["saved.clear"]),
    { ...kept.reviewed, continueOffered: false },
    false,
    true,
  );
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
