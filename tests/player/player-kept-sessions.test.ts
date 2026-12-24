import assert from "node:assert/strict";
import baseTest from "node:test";

import { CapturedMediaStore } from "../../player/media/captured-media.js";
import {
  sweepCapturedMedia,
  type CapturedMediaLocks,
} from "../../player/media/captured-media-persistence.js";
import {
  capturedMediaReferencesIn,
  keptPhotoReferences,
  keptSession,
  memoryKeptRoomStore,
  memoryKeptSessionStore,
  pageOnlyKeptSessionStore,
  DisplacedRun,
  type StoredKeptSession,
} from "../../player/persistence/kept-sessions.js";
import {
  activatePlayerRuntimeButton,
  applyPlayerRuntimeStorageEdit,
  playerRuntimeKeptStateJson,
  pressPlayerRuntimePermanentButton,
} from "../../player/runtime/runtime-adapter.js";
import {
  generatedBuildOf,
  generatedSessionOf,
  generatedStart,
} from "../helpers/player/generated-builds.js";
import type { ScriptStorageProvider } from "../../player/persistence/script-storage.js";
import { interpreterEventProblem, type InterpreterEvent } from "../../src/index.js";
import { FakeMediaRepository } from "../helpers/player/media/fake-media-repository.js";
import { skipping } from "../helpers/core-refusals.js";
import { setValues } from "../helpers/player/import-storage.js";

const test = skipping(baseTest, import.meta.url);

// The session the Playroom keeps for a script (docs/ui/playroom-ui/START-RESUME-AND-END-A-SESSION.md
// "Session start and user activation"): what is read back from
// browser storage is checked before a session is restored from it, the store keeps one session per scope with its
// photos, and the photos only a session holds go with it and come back as session media.
const urls = { create: (data: Blob) => `blob:${data.size}`, revoke: () => {} };
const events = (...kinds: string[]): InterpreterEvent[] =>
  JSON.parse(JSON.stringify(kinds.map((kind, index) => ({ kind, sequence: index + 1 }))));
const marks = { editedWhileDebugging: null, rewoundWhileDebugging: null };
/** No saved values, of a scope nothing but its run changed. */
const NONE = { rows: [], changed: [], at: 0 };
const stored = (overrides: Partial<StoredKeptSession> = {}): StoredKeptSession => ({
  planJson: "{}",
  snapshotJson: "{}",
  events: events("say", "actionRequested"),
  marks,
  ...overrides,
});

test("a kept session read back from storage is used only when its events have the fields the Playroom reads", async () => {
  // The events of a real session: a message, a button's answer with its settlement, and the end.
  let { session } = await generatedStart('say "Hello", instant\nshowButton "Next"\nexit');
  session = activatePlayerRuntimeButton(session)!.session;
  const real: Record<string, unknown>[] = JSON.parse(JSON.stringify(session.events));
  assert.deepEqual(
    real.map((event) => event["kind"]),
    ["say", "actionRequested", "playerTranscript", "actionCompleted", "exit"],
  );
  const kept = keptSession(stored({ events: real }));
  assert.equal(kept?.events.length, 5);

  const changed = (kind: string, change: (event: Record<string, unknown>) => void) => {
    const events: Record<string, unknown>[] = JSON.parse(JSON.stringify(real));
    change(events.find((event) => event["kind"] === kind)!);
    return stored({ events });
  };
  for (const malformed of [
    stored({ planJson: 1 }),
    stored({ snapshotJson: null }),
    stored({ marks: [] }),
    stored({ events: [null] }),
    stored({ events: [{ ...real[0], kind: "notAnEvent" }] }),
    stored({ events: [real[0], real[0]] }),
    changed("say", (event) => (event["content"] = { broken: true })),
    changed("say", (event) => (event["speaker"] = { identifier: "Mistress" })),
    changed("say", (event) => (event["presentation"] = null)),
    changed("say", (event) => delete event["span"]),
    changed(
      "actionCompleted",
      (event) =>
        (event["settlement"] = {
          ...JSON.parse(JSON.stringify(event["settlement"])),
          ui: { kind: "form" },
        }),
    ),
    changed("actionCompleted", (event) => (event["settlement"] = "settled")),
    changed("playerTranscript", (event) => (event["text"] = 1)),
  ])
    assert.equal(keptSession(malformed), null, JSON.stringify(malformed));

  // A message's removal names the message, which the transcript then leaves out (#836).
  const { session: removing } = await generatedStart(
    'let line = say "Hello", instant\nline.remove()\nshowButton "Next"\nexit',
  );
  const removal: Record<string, unknown>[] = JSON.parse(JSON.stringify(removing.events));
  assert.ok(removal.some((event) => event["kind"] === "messageRemoved"));
  assert.equal(keptSession(stored({ events: removal }))?.events.length, removal.length);
  for (const change of [
    (event: Record<string, unknown>) => delete event["messageId"],
    (event: Record<string, unknown>) => (event["span"] = null),
  ]) {
    const events: Record<string, unknown>[] = JSON.parse(JSON.stringify(removal));
    change(events.find((event) => event["kind"] === "messageRemoved")!);
    assert.equal(keptSession(stored({ events })), null);
  }
});

test("a kept session keeps every kind of event, and the engine says why it refuses a malformed one", async () => {
  // Every kind of event, so that a new kind does not compile here until a session below produces it.
  const everyKind: Record<InterpreterEvent["kind"], true> = {
    say: true,
    messageUpdated: true,
    messageRemoved: true,
    exit: true,
    actionRequested: true,
    actionCompleted: true,
    playerTranscript: true,
    permanentButtonPressed: true,
    developerWarning: true,
    runtimeFailure: true,
    scriptStorageEdited: true,
  };
  let { session: ended } = await generatedStart(
    [
      'let line = say "Hello", instant',
      'line.text = "Hello again"',
      'showPermanentButton "Add one" {\n    say "added", instant\n}',
      "let t = timer(duration: 1 s, async: true)",
      "t.stop()",
      "t.pause()",
      'showButton "Next"',
      "line.remove()",
      "exit",
    ].join("\n"),
  );
  ended = pressPlayerRuntimePermanentButton(ended, 1).session;
  ended = applyPlayerRuntimeStorageEdit(ended, { key: "edited", value: 1 }).session;
  ended = activatePlayerRuntimeButton(ended)!.session;
  const { session: failed } = await generatedStart(
    'let parts = "x,abc".split(",")\nsay "${toInteger(parts[1])}"\nexit',
  );
  assert.deepEqual(
    new Set([...ended.events, ...failed.events].map((event) => event.kind)),
    new Set(Object.keys(everyKind)),
  );
  for (const session of [ended, failed]) {
    const events: unknown[] = JSON.parse(JSON.stringify(session.events));
    assert.deepEqual(keptSession(stored({ events }))?.events, events);
  }

  const say = JSON.parse(JSON.stringify(ended.events[0]));
  for (const [event, problem] of [
    [null, "An event must be a record."],
    [{ ...say, kind: "notAnEvent" }, "'notAnEvent' is not a kind of event."],
    [{ ...say, sequence: -1 }, "The sequence of the 'say' event must be a whole number from 0."],
    [
      { ...say, content: { broken: true } },
      "The content of the 'say' event must be message markup.",
    ],
    [{ ...say, span: undefined }, "The span of the 'say' event must be a source span."],
  ] as const) {
    assert.equal(interpreterEventProblem(event), problem);
    assert.equal(keptSession(stored({ events: [event] })), null);
  }
});

test("the store keeps one session per scope, extends it from a position, and discards it with its photos", async () => {
  const store = memoryKeptSessionStore();
  assert.equal(await store.session("script"), null);
  await assert.rejects(
    store.publish("script", {
      planJson: null,
      snapshotJson: "1",
      eventsFrom: 0,
      events: [],
      eventsJson: [],
      values: NONE,
      marks,
    }),
    /no plan/,
  );
  const values = { rows: [["k", '{"v":1,"value":1}']], changed: ["k"], at: 0 } as const;
  await store.publish("script", {
    planJson: "plan",
    snapshotJson: "1",
    eventsFrom: 0,
    events: events("say", "actionRequested"),
    eventsJson: events("say", "actionRequested").map((event) => JSON.stringify(event)),
    values,
    marks,
  });
  // A later state keeps the plan and the events before its position.
  await store.publish("script", {
    planJson: null,
    snapshotJson: "2",
    eventsFrom: 1,
    events: events("say", "say"),
    eventsJson: events("say", "say").map((event) => JSON.stringify(event)),
    values: { ...values, changed: [] },
    marks,
  });
  assert.deepEqual(await store.values("script").load(), [{ key: "k", value: 1 }]);
  const kept = await store.session("script");
  assert.equal(kept?.planJson, "plan");
  assert.equal(kept?.snapshotJson, "2");
  assert.deepEqual(
    kept?.events.map((event) => JSON.stringify(event)),
    [...events("say"), ...events("say", "say")].map((event) => JSON.stringify(event)),
  );
  await assert.rejects(
    store.publish("script", {
      planJson: null,
      snapshotJson: "3",
      eventsFrom: 9,
      events: [],
      eventsJson: [],
      values: NONE,
      marks,
    }),
    /gap/,
  );

  const photo = new CapturedMediaStore(null, urls, "script").add(
    "image",
    new Blob(["png"], { type: "image/png" }),
  );
  await store.media.add({
    ...photo,
    namespace: "script",
    data: new Blob(["png"], { type: "image/png" }),
  });
  assert.deepEqual(await store.media.listReferences("script"), [photo.reference]);
  await store.discard("script");
  assert.equal(await store.session("script"), null);
  assert.deepEqual(await store.media.listReferences("script"), []);
});

test("a keep's cut in Debug's recording is written with its session, cleared by one without, and dropped alone where it is no cut", async () => {
  const store = memoryKeptSessionStore();
  const recording = {
    uuid: "0f1e2d3c-4b5a-4968-8778-695a4b3c2d1e",
    ordinal: 7,
    prefix: "b".repeat(64),
    units: 900,
  };
  const update = {
    snapshotJson: "1",
    eventsFrom: 0,
    events: [],
    eventsJson: [],
    values: NONE,
    marks,
  };
  await store.publish("script", { ...update, planJson: "plan", recording });
  const linked = await store.session("script");
  assert.deepEqual(keptSession(linked!)?.recording, recording);
  for (const malformed of [
    { ...recording, ordinal: 0 },
    { ...recording, uuid: "x" },
    { ...recording, prefix: "b" },
    "cut",
  ])
    assert.equal("recording" in keptSession({ ...linked!, recording: malformed })!, false);
  await store.publish("script", { ...update, planJson: null, snapshotJson: "2" });
  assert.equal("recording" in keptSession((await store.session("script"))!)!, false);
});

test("an import replaces the scope's values, session and photos at once, or, refused, nothing", async () => {
  const store = memoryKeptSessionStore();
  const media = new CapturedMediaStore(null, urls, "script");
  const photo = (name: string) => ({
    ...media.add("image", new Blob([name], { type: "image/png" })),
    namespace: "script",
    data: new Blob([name], { type: "image/png" }),
  });
  const [earlier, imported] = [photo("earlier"), photo("imported")];
  await store.publish("script", {
    planJson: "earlier plan",
    snapshotJson: JSON.stringify(earlier.reference),
    eventsFrom: 0,
    events: events("say", "say"),
    eventsJson: events("say", "say").map((event) => JSON.stringify(event)),
    values: { rows: [["a", '{"v":1,"value":1}']], changed: ["a"], at: 0 },
    marks,
  });
  await store.media.add(earlier);
  const state = async () => ({
    values: await store.values("script").load(),
    planJson: (await store.session("script"))?.planJson,
    events: (await store.session("script"))?.events.length,
    photos: await store.media.listReferences("script"),
  });
  const before = await state();
  const session = {
    planJson: "imported plan",
    snapshotJson: JSON.stringify(imported.reference),
    eventsJson: events("say").map((event) => JSON.stringify(event)),
    marks,
    photos: [imported],
  };
  const refuse = () => {
    throw new Error("refused inside");
  };
  await assert.rejects(store.replaceScope("script", [], session, refuse), /refused inside/);
  assert.deepEqual(await state(), before);
  await store.replaceScope("script", [{ key: "b", value: 2 }], session, () => {});
  assert.deepEqual(await state(), {
    values: [{ key: "b", value: 2 }],
    planJson: "imported plan",
    events: 1,
    photos: [imported.reference],
  });
  // Saved data alone: the scope then keeps no session.
  await store.replaceScope("script", [], null, () => {});
  assert.deepEqual(await state(), {
    values: [],
    planJson: undefined,
    events: undefined,
    photos: [],
  });
});

for (const kind of ["kept sessions", "debug rooms"] as const)
  test(`${kind}: Debug edits a value only where no session that may still play is kept, one that cannot be read included; an edit stands through the keeps of a run that began before it, and a Clear refuses them`, async () => {
    const rooms = memoryKeptRoomStore();
    await rooms.create("script", [], []);
    const store = kind === "debug rooms" ? rooms : memoryKeptSessionStore();
    // EVIDENCE: fixture: a session's own events are interpreter events.
    const exit = (await generatedStart("exit")).session.events.at(-1) as InterpreterEvent;
    // EVIDENCE: fixture: what a store may hold in place of an event.
    const unread = JSON.parse('{"kind":"exit"}') as InterpreterEvent;
    const at = store.placeSeen("script");
    // Each keep's run holds a score of 10 and changed `k`.
    const keep = (event: InterpreterEvent, value: number) =>
      store.publish("script", {
        planJson: "plan",
        snapshotJson: String(value),
        eventsFrom: 0,
        events: [event],
        eventsJson: [JSON.stringify(event)],
        values: {
          rows: [
            ["k", `{"v":1,"value":${value}}`],
            ["score", '{"v":1,"value":10}'],
          ],
          changed: ["k"],
          at,
        },
        marks,
      });
    const score = (value: number, expected: number | null) =>
      store.editValue("script", { key: "score", value, expected });
    const values = async () =>
      Object.fromEntries(
        (await store.values("script").load()).map(({ key, value }) => [key, value]),
      );
    assert.equal(await score(10, null), "stored");
    for (const [value, event] of [events("say")[0]!, unread].entries()) {
      await keep(event, value);
      assert.equal(await score(15, 10), "unfinished", event.kind);
    }
    assert.deepEqual(await values(), { k: 1, score: 10 });
    await keep(exit, 2);
    assert.equal(await score(15, 9), "changed");
    assert.equal(await score(15, 10), "stored");
    await keep(exit, 3);
    await keep(exit, 4);
    assert.deepEqual(await values(), { k: 4, score: 15 });
    await store.clear("script", true);
    await assert.rejects(keep(exit, 5), DisplacedRun);
    assert.deepEqual(await values(), {});
    assert.equal(await store.session("script"), null);
    if (kind === "debug rooms") assert.deepEqual(await rooms.read("script"), { session: false });
  });

test("without a database, sessions last as long as the page and every saved value is refused", async () => {
  const store = pageOnlyKeptSessionStore();
  await store.publish("script", {
    planJson: "plan",
    snapshotJson: "1",
    eventsFrom: 0,
    events: [],
    eventsJson: [],
    values: null,
    marks,
  });
  assert.equal((await store.session("script"))?.snapshotJson, "1");
  for (const refused of [
    store.values("script").load(),
    store.clear("script", false),
    setValues(store, "script", []),
  ])
    await assert.rejects(refused, /unavailable/);
});

test("a debug room keeps saved values of its own beside its session and photos, and goes as a whole", async () => {
  const rooms = memoryKeptRoomStore();
  assert.equal(await rooms.read("script"), null);
  await rooms.create("script", [{ key: "best", value: 3 }], []);
  await assert.rejects(rooms.create("script", [], []), /already/);
  const values = rooms.values("script");
  assert.deepEqual(await values.load(), [{ key: "best", value: 3 }]);
  assert.deepEqual(await rooms.read("script"), { session: false });
  await rooms.publish("script", {
    planJson: "plan",
    snapshotJson: "1",
    eventsFrom: 0,
    events: [],
    eventsJson: [],
    values: {
      rows: [["on", '{"v":1,"value":true}']],
      changed: ["best", "on"],
      at: rooms.placeSeen("script"),
    },
    marks,
  });
  assert.deepEqual(await rooms.read("script"), { session: true });
  assert.deepEqual(await values.load(), [{ key: "on", value: true }]);
  await rooms.discard("script");
  assert.equal(await rooms.read("script"), null);
  assert.equal(await rooms.session("script"), null);
  await assert.rejects(values.load(), /no debug room/);
});

test("a kept session's photos are found in its state and events one text at a time, as in its JSON", async () => {
  const reference = (n: number) => `captured-media:01234567-89ab-cdef-0123-456789abcdef:${n}`;
  const snapshotJson = JSON.stringify({ stage: reference(1), values: [`x${reference(2)}y`] });
  const kept = events("say", "actionRequested", "say");
  Object.assign(kept[0]!, { text: `${reference(3)} and ${reference(4)}` });
  Object.assign(kept[1]!, { action: { [reference(5)]: [[reference(6)]] } });
  const session = stored({ snapshotJson, events: kept });
  // The oracle: one search of the session's whole JSON, the text that is no longer built.
  const inJson = new Set(JSON.stringify(session).match(/captured-media:[0-9a-f-]+:[0-9]+/gu));
  assert.equal(inJson.size, 6);
  assert.deepEqual(capturedMediaReferencesIn(snapshotJson, kept), inJson);
  // The events as the engine writes them for the store, as a save searches them.
  assert.deepEqual(
    capturedMediaReferencesIn(
      snapshotJson,
      kept.map((event) => JSON.stringify(event)),
    ),
    inJson,
  );
  const store = memoryKeptSessionStore();
  await store.publish("script", {
    planJson: "{}",
    snapshotJson,
    eventsFrom: 0,
    events: kept,
    eventsJson: kept.map((event) => JSON.stringify(event)),
    values: NONE,
    marks,
  });
  assert.deepEqual(await keptPhotoReferences(store)!("script"), inJson);
});

test("the sweep keeps every photo a stored kept session shows, and defers when the session cannot be written as JSON", async () => {
  const reference = "captured-media:00000000-0000-4000-8000-000000000000:1";
  const live = await generatedSessionOf(
    generatedBuildOf(`showImage "${reference}"\nshowButton "Next"\nexit`),
  );
  // Stored data is structured-cloned: it may hold what JSON leaves out, a boxed text, or a cycle.
  const keptWith = async (extra: unknown) => {
    const kept = memoryKeptSessionStore();
    const storedEvents = structuredClone(live.events);
    Object.assign(storedEvents.at(-1)!, { extra: structuredClone(extra) });
    await kept.publish("script", {
      planJson: JSON.stringify(live.plan),
      snapshotJson: playerRuntimeKeptStateJson(live),
      eventsFrom: 0,
      events: storedEvents,
      // A memory store keeps the events themselves, which here JSON cannot write.
      eventsJson: [],
      values: NONE,
      marks,
    });
    return kept;
  };
  const sweep = async (kept: ReturnType<typeof memoryKeptSessionStore>) => {
    const repository = new FakeMediaRepository();
    await repository.add({
      namespace: "script",
      reference,
      kind: "image",
      mimeType: "image/png",
      size: 5,
      data: new Blob(["photo"], { type: "image/png" }),
    });
    const store = new CapturedMediaStore(repository, urls, "script");
    const provider: ScriptStorageProvider = { scope: "script", load: async () => [] };
    const idle: CapturedMediaLocks = {
      holdLive: () => ({ granted: Promise.resolve("held" as const), release: () => {} }),
      whenIdle: async (_scope, work) => (await work(), true),
    };
    const swept = sweepCapturedMedia(provider, store, idle, keptPhotoReferences(kept));
    return { swept, kept: async () => (await repository.get("script", reference)) !== null };
  };
  const cycle: Record<string, unknown> = {};
  cycle["self"] = cycle;
  for (const extra of [undefined, { optional: undefined }, new Array(1), new String("text")]) {
    const { swept, kept } = await sweep(await keptWith(extra));
    await swept;
    assert.equal(await kept(), true, String(extra));
  }
  // JSON cannot write a cycle, so the sweep defers, as it does for a session it cannot read.
  const { swept, kept } = await sweep(await keptWith(cycle));
  await assert.rejects(swept, TypeError);
  assert.equal(await kept(), true);
});

test("a photo a kept session holds comes back as session media, which a save stores again", async () => {
  const repository = new FakeMediaRepository();
  const media = new CapturedMediaStore(repository, urls, "script");
  const shown = media.add("image", new Blob(["shown"], { type: "image/png" }));
  const record = await media.read(shown.reference);
  assert.deepEqual(
    [...capturedMediaReferencesIn(JSON.stringify({ stage: shown.reference }))],
    [shown.reference],
  );

  const after = new CapturedMediaStore(repository, urls, "script");
  after.restoreSessionMedia(shown.reference, record);
  assert.equal((await after.read(shown.reference))?.size, 5);
  // Session media again: a save that references it stores it like a new capture.
  await after.promote([shown.reference]);
  assert.equal((await repository.get("script", shown.reference))?.size, 5);

  // Stored data that is not a valid record of this script's photo is ignored.
  const other = new CapturedMediaStore(null, urls, "script");
  other.restoreSessionMedia(shown.reference, { ...record!, namespace: "another" });
  other.restoreSessionMedia(shown.reference, { ...record!, size: "large" });
  assert.equal(await other.read(shown.reference), null);
});

test("a first save's replacement keeps only its own events and the photos it names, and is refused where one is gone", async () => {
  const store = memoryKeptSessionStore();
  const earlier = "captured-media:00000000-0000-4000-8000-00000000000e:1";
  const shared = "captured-media:00000000-0000-4000-8000-00000000000e:2";
  const added = "captured-media:00000000-0000-4000-8000-00000000000a:1";
  /** The scope's earlier session, its photo, one it shares with the new session, and the new session's own. */
  const keptBefore = async (scope: string) => {
    await store.publish(scope, {
      planJson: "earlier plan",
      snapshotJson: "earlier",
      eventsFrom: 0,
      events: events("say", "say"),
      eventsJson: events("say", "say").map((event) => JSON.stringify(event)),
      values: NONE,
      marks,
    });
    for (const reference of [earlier, shared, added])
      await store.media.add({
        namespace: scope,
        reference,
        kind: "image",
        mimeType: "image/png",
        size: 3,
        data: new Blob(["png"], { type: "image/png" }),
      });
  };
  const replacement = {
    planJson: "plan",
    snapshotJson: "new",
    eventsFrom: 0,
    events: events("actionRequested"),
    eventsJson: events("actionRequested").map((event) => JSON.stringify(event)),
    values: NONE,
    marks,
    replaces: { photos: [shared, added] },
  } as const;

  await keptBefore("script");
  await store.publish("script", replacement);
  const kept = await store.session("script");
  assert.equal(kept?.planJson, "plan");
  assert.equal(kept?.snapshotJson, "new");
  assert.deepEqual(
    kept?.events.map((event) => JSON.stringify(event)),
    events("actionRequested").map((event) => JSON.stringify(event)),
  );
  assert.deepEqual((await store.media.listReferences("script")).toSorted(), [added, shared]);

  await keptBefore("gone");
  await store.media.delete("gone", added);
  await assert.rejects(store.publish("gone", replacement), /no longer stored/);
  assert.equal(
    (await store.session("gone"))?.snapshotJson,
    "earlier",
    "the session a refusal left",
  );
  assert.deepEqual(
    (await store.media.listReferences("gone")).toSorted(),
    [earlier, shared],
    "the photos a refusal left",
  );
});
