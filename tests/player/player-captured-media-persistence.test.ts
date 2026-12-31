import assert from "node:assert/strict";
import baseTest from "node:test";

import {
  CapturedMediaNotStoredError,
  CapturedMediaStore,
  storableCapturedMedia,
  type CapturedMediaRepository,
} from "../../player/media/captured-media.js";
import {
  capturedMediaReferences,
  capturedMediaStorage,
  sweepCapturedMedia,
  withCapturedMedia,
  type CapturedMediaLocks,
} from "../../player/media/captured-media-persistence.js";
import type { ScriptStorageProvider } from "../../player/persistence/script-storage.js";
import {
  answerPlayerRuntimeCapture,
  completePlayerRuntimeStorageWrite,
  type PlayerRuntimeSession,
} from "../../player/runtime/runtime-adapter.js";
import { playerRuntimeMedia } from "../../player/runtime/runtime-view.js";
import type {
  RuntimeScriptStorageEntrySnapshot,
  SerializableRuntimeValue,
} from "../../src/index.js";
import { generatedStart } from "../helpers/player/generated-builds.js";
import { FakeMediaRepository } from "../helpers/player/media/fake-media-repository.js";
import { skipping } from "../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

const urls = { create: (data: Blob) => `blob:${data.size}`, revoke: () => {} };
const png = (text: string) => new Blob([text], { type: "image/png" });

// The storage track's provider stand-in: an in-memory durable view with an operation log.
class FakeProvider implements ScriptStorageProvider {
  readonly scope = "package";
  readonly entries = new Map<string, SerializableRuntimeValue>();
  readonly log: string[] = [];
  failLoad = false;
  async load(): Promise<readonly RuntimeScriptStorageEntrySnapshot[]> {
    this.log.push("load");
    if (this.failLoad) throw new Error("unreadable");
    return [...this.entries].map(([key, value]) => ({ key, value }));
  }
  async write(key: string, value: SerializableRuntimeValue) {
    this.log.push(`write ${key}`);
    if (value === null) this.entries.delete(key);
    else this.entries.set(key, value);
  }
  async replace(entries: readonly RuntimeScriptStorageEntrySnapshot[]) {
    this.log.push(`replace ${entries.map((entry) => entry.key).join(" ")}`);
    this.entries.clear();
    for (const { key, value } of entries) this.entries.set(key, value);
  }
  async move() {}
  async clear() {
    this.log.push("clear");
    this.entries.clear();
  }
}

const lease = { granted: Promise.resolve("held" as const), release: () => {} };
const idle: CapturedMediaLocks = {
  holdLive: () => lease,
  whenIdle: async (_scope, work) => (await work(), true),
};
const busy: CapturedMediaLocks = { holdLive: () => lease, whenIdle: async () => false };

test("references are found in every stored value shape, and nothing else counts", () => {
  const value: SerializableRuntimeValue = {
    kind: "object",
    properties: [
      { name: "captured-media:k:1", value: 1 },
      { name: "shot", value: "captured-media:v:1" },
      {
        name: "nested",
        value: {
          kind: "list",
          items: ["captured-media:l:1", { kind: "set", items: ["captured-media:s:1", "plain"] }],
        },
      },
      { name: "range", value: { kind: "range", start: 1, end: 2, inclusive: true } },
      {
        name: "album",
        value: {
          kind: "dict",
          entries: [
            { key: "captured-media:dk:1", value: "plain" },
            { key: "shot", value: "captured-media:dv:1" },
          ],
        },
      },
    ],
  };
  assert.deepEqual([...capturedMediaReferences(value)].sort(), [
    "captured-media:dk:1",
    "captured-media:dv:1",
    "captured-media:k:1",
    "captured-media:l:1",
    "captured-media:s:1",
    "captured-media:v:1",
  ]);
  assert.equal(capturedMediaReferences("images/coast.svg").size, 0);
  assert.equal(capturedMediaReferences(null).size, 0);
});

test("a save stores its photo durably before the value is persisted", async () => {
  const repository = new FakeMediaRepository();
  const media = new CapturedMediaStore(repository, urls, "package");
  const provider = new FakeProvider();
  const photo = media.add("image", png("photo")).reference;
  const storage = withCapturedMedia(provider, media);
  const persistedBefore: number[] = [];
  const write = provider.write.bind(provider);
  provider.write = async (key, value) => {
    persistedBefore.push(repository.size);
    await write(key, value);
  };
  await storage.write("album", { kind: "list", items: [photo] }, []);
  assert.deepEqual(persistedBefore, [1]);
  assert.deepEqual(provider.entries.get("album"), { kind: "list", items: [photo] });

  // A photo saved as a dict value is stored durably too.
  const inDict = media.add("image", png("in a dict")).reference;
  await storage.write("named", { kind: "dict", entries: [{ key: "shot", value: inDict }] }, []);
  assert.deepEqual(persistedBefore, [1, 2]);
});

test("a store works without crypto.randomUUID, which plain-HTTP pages lack", async () => {
  // Browsers offer crypto.randomUUID only in secure contexts; a Playroom served over plain HTTP on a local network must
  // still start and keep its photos.
  const original = Object.getOwnPropertyDescriptor(crypto, "randomUUID");
  Object.defineProperty(crypto, "randomUUID", { value: undefined, configurable: true });
  try {
    const repository = new FakeMediaRepository();
    const media = new CapturedMediaStore(repository, urls, "package");
    const photo = media.add("image", png("photo")).reference;
    assert.match(
      photo,
      /^captured-media:[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}:1$/u,
    );
    await withCapturedMedia(new FakeProvider(), media).write("photo", photo, []);
    assert.equal(repository.size, 1);
  } finally {
    if (original) Object.defineProperty(crypto, "randomUUID", original);
    else Reflect.deleteProperty(crypto, "randomUUID");
  }
});

test("a save whose photo cannot be stored is not persisted and keeps the previous value", async () => {
  const repository = new FakeMediaRepository();
  const media = new CapturedMediaStore(repository, urls, "package");
  const provider = new FakeProvider();
  provider.entries.set("photo", "previous");
  const storage = withCapturedMedia(provider, media);
  const photo = media.add("image", png("photo")).reference;
  repository.failWrites = true;
  await assert.rejects(storage.write("photo", photo, []), CapturedMediaNotStoredError);
  assert.equal(provider.entries.get("photo"), "previous");
  // The photo stays usable this session, and a later save can try again.
  assert.equal(media.resolve(photo, "image").state, "ready");
  repository.failWrites = false;
  await storage.write("photo", photo, []);
  assert.equal(provider.entries.get("photo"), photo);
  // Values without captured media never need durable media storage.
  const unstored = withCapturedMedia(provider, new CapturedMediaStore(null, urls, "package"));
  await unstored.write("score", 3, []);
  assert.equal(provider.entries.get("score"), 3);
});

test("storage operations run in issue order, so a clear is never refilled by an earlier save", async () => {
  const repository = new FakeMediaRepository();
  const media = new CapturedMediaStore(repository, urls, "package");
  const provider = new FakeProvider();
  const storage = withCapturedMedia(provider, media);
  const photo = media.add("image", png("photo")).reference;
  const saving = storage.write("photo", photo, []);
  const clearing = storage.clear();
  await Promise.all([saving, clearing]);
  assert.deepEqual(provider.log, ["write photo", "clear"]);
  assert.equal(provider.entries.size, 0);
});

test("a sweep runs only when no Playroom is live, against a fresh read of the saved values", async () => {
  const repository = new FakeMediaRepository();
  const earlier = new CapturedMediaStore(repository, urls, "package");
  const provider = new FakeProvider();
  const storage = withCapturedMedia(provider, earlier);
  const kept = earlier.add("image", png("kept")).reference;
  const dropped = earlier.add("image", png("dropped")).reference;
  await storage.write("a", kept, []);
  await storage.write("b", { kind: "object", properties: [{ name: "shot", value: dropped }] }, []);
  // Overwriting one of two references keeps the photo; removing the last one makes it unreachable.
  await storage.write("c", kept, []);
  await storage.write("a", null, []);
  await storage.write("b", null, []);
  earlier.close();
  const later = new CapturedMediaStore(repository, urls, "package");
  assert.equal(await sweepCapturedMedia(provider, later, busy), false);
  assert.equal(repository.size, 2);
  provider.failLoad = true;
  await assert.rejects(sweepCapturedMedia(provider, later, idle));
  assert.equal(repository.size, 2);
  provider.failLoad = false;
  assert.equal(await sweepCapturedMedia(provider, later, idle), true);
  assert.deepEqual(await repository.listReferences("package"), [kept]);
  // Clearing saved data releases the rest at the next sweep.
  await withCapturedMedia(provider, later).clear();
  await sweepCapturedMedia(provider, later, idle);
  assert.equal(repository.size, 0);
});

test("a sweep keeps the stored photos a session kept for a reload uses, and defers when they cannot be read", async () => {
  const repository = new FakeMediaRepository();
  const earlier = new CapturedMediaStore(repository, urls, "package");
  const provider = new FakeProvider();
  const storage = withCapturedMedia(provider, earlier);
  // Saved, then no longer referenced by any saved value, while the kept session still shows it.
  const shown = earlier.add("image", png("shown")).reference;
  await storage.write("photo", shown, []);
  await storage.write("photo", null, []);
  earlier.close();
  const later = new CapturedMediaStore(repository, urls, "package");
  await assert.rejects(
    sweepCapturedMedia(provider, later, idle, async () => {
      throw new Error("unreadable");
    }),
  );
  assert.equal(await sweepCapturedMedia(provider, later, idle, async () => [shown]), true);
  assert.deepEqual(await repository.listReferences("package"), [shown]);
  // Once the kept session no longer uses it, the next sweep reclaims it.
  await sweepCapturedMedia(provider, later, idle, async () => []);
  assert.equal(repository.size, 0);
});

/**
 * Runs a script like the Playroom, on a session of its generated build: answers each `takePhoto()` from `media`, and
 * acknowledges each persistent `save` once `storage` persisted it, or as failed when it rejected; the session where it
 * stopped.
 */
async function runWithCamera(
  source: string,
  media: CapturedMediaStore,
  storage: ScriptStorageProvider,
): Promise<PlayerRuntimeSession> {
  let { session } = await generatedStart(source, {
    scriptStorage: await storage.load(),
    persistentScriptStorage: true,
  });
  for (;;) {
    const action = session.state.foregroundAction;
    if (action?.kind === "storageWrite") {
      const stored = await storage.write(action.key, action.value, []).then(
        () => true,
        () => false,
      );
      session = completePlayerRuntimeStorageWrite(session, action.actionId, stored).session;
      continue;
    }
    if (action?.kind !== "capture") return session;
    const reference = media.add("image", png("the photo")).reference;
    session = answerPlayerRuntimeCapture(
      session,
      action.actionId,
      { kind: "captured", reference },
      media,
    ).session;
  }
}

test("a photo saved in one run is loaded and shown in a later run; a forged reference is not", async () => {
  const repository = new FakeMediaRepository();
  const provider = new FakeProvider();
  const firstRun = new CapturedMediaStore(repository, urls, "package");
  const first = await runWithCamera(
    'let photo: string? = takePhoto()\nif photo != null {\n  save { label: "first", shot: photo } as "album"\n}\nexit',
    firstRun,
    withCapturedMedia(provider, firstRun),
  );
  assert.equal(first.state.foregroundAction, null);
  firstRun.close();

  const secondRun = new CapturedMediaStore(repository, urls, "package");
  const second = await runWithCamera(
    'let album = load "al" + "bum", default: null\nshowImage album.shot\nexit',
    secondRun,
    withCapturedMedia(provider, secondRun),
  );
  const shown = playerRuntimeMedia(second.state).stage.image;
  assert.ok(shown !== null);
  assert.equal(secondRun.resolve(shown, "image").state, "loading");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(secondRun.resolve(shown, "image").state, "ready");
  assert.equal(await (await secondRun.read(shown))?.data.text(), "the photo");

  // A string of the right shape that the store never created grants nothing, also after `save` and `load`.
  const forged = shown.replace(/:\d+$/u, ":99");
  const third = await runWithCamera(
    `save "${forged}" as "fake"\nshowImage load "fa" + "ke", default: null\nexit`,
    secondRun,
    withCapturedMedia(provider, secondRun),
  );
  assert.equal(playerRuntimeMedia(third.state).stage.image, forged);
  secondRun.resolve(forged, "image");
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(secondRun.resolve(forged, "image"), { state: "missing" });
  assert.equal(repository.size, 1);
});

test("a Playroom prepares persistence by sweeping, then holding the live lock, before any read", async () => {
  const repository = new FakeMediaRepository();
  const provider = new FakeProvider();
  const order: string[] = [];
  let releaseWrite = () => {};
  const write = provider.write.bind(provider);
  provider.write = async (key, value) => {
    await new Promise<void>((resolve) => (releaseWrite = resolve));
    order.push("persisted");
    await write(key, value);
  };
  let grant = () => {};
  const locks: CapturedMediaLocks = {
    holdLive: () => {
      order.push("live lock");
      const granted = new Promise<"held">((resolve) => (grant = () => resolve("held")));
      return { granted, release: () => order.push("released") };
    },
    whenIdle: async (_scope, work) => {
      order.push("sweep");
      await work();
      return true;
    },
  };
  const media = new CapturedMediaStore(repository, urls, "package");
  const storage = capturedMediaStorage(provider, media, locks);
  const firstStart = storage.load();
  await new Promise((resolve) => setImmediate(resolve));
  // A Start's saved values are read only once the live lock is held.
  assert.deepEqual(order, ["sweep", "live lock"]);
  assert.deepEqual(provider.log, ["load"]);
  grant();
  assert.deepEqual(await firstStart, []);
  // Every later Start reads fresh, so it sees the saves of an earlier run of the same Playroom.
  provider.entries.set("visits", 1);
  assert.deepEqual(await storage.load(), [{ key: "visits", value: 1 }]);
  // Unmounting finishes an issued save before the live lock is released.
  const saving = storage.write("photo", media.add("image", png("photo")).reference, []);
  const closing = storage.close();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(order, ["sweep", "live lock"]);
  releaseWrite();
  await Promise.all([saving, closing]);
  assert.deepEqual(order, ["sweep", "live lock", "persisted", "released"]);
  await assert.rejects(storage.write("late", 1, []));
});

test("without the live lock where locks exist, saved photos are not made durable", async () => {
  const repository = new FakeMediaRepository();
  const provider = new FakeProvider();
  const media = new CapturedMediaStore(repository, urls, "package");
  const failing: CapturedMediaLocks = {
    holdLive: () => ({ granted: Promise.resolve("failed"), release: () => {} }),
    whenIdle: async () => false,
  };
  const storage = capturedMediaStorage(provider, media, failing);
  const photo = media.add("image", png("photo")).reference;
  await assert.rejects(storage.write("photo", photo, []), CapturedMediaNotStoredError);
  assert.equal(repository.size, 0);
  assert.equal(provider.entries.size, 0);
});

test("without durable storage a stored reference is missing at once, so presentation does not retry", async () => {
  let changes = 0;
  const media = new CapturedMediaStore(null, urls, "package", () => changes++);
  const reference = "captured-media:00000000-0000-4000-8000-000000000000:1";
  assert.deepEqual(media.resolve(reference, "image"), { state: "missing" });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(changes, 0);
});

test("a photo stored with its bytes as an ArrayBuffer, as IndexedDB keeps it, reads back as the same image", async () => {
  const earlier = new CapturedMediaStore(null, urls, "package");
  const photo = earlier.add("image", png("the photo"), { width: 4, height: 3 });
  const record = await earlier.read(photo.reference);
  assert.ok(record !== null);
  const repository = new FakeMediaRepository();
  repository.records.set(`package ${photo.reference}`, await storableCapturedMedia(record));
  const read = await new CapturedMediaStore(repository, urls, "package").read(photo.reference);
  assert.ok(read?.data instanceof Blob);
  assert.equal(read.data.type, "image/png");
  assert.equal(await read.data.text(), "the photo");
  assert.deepEqual({ ...read, data: null }, { ...record, data: null });
});

test("without the live lease even an already stored photo cannot be saved again", async () => {
  const repository = new FakeMediaRepository();
  const earlier = new CapturedMediaStore(repository, urls, "package");
  const photo = earlier.add("image", png("photo")).reference;
  await earlier.promote([photo]);
  const later = new CapturedMediaStore(repository, urls, "package");
  assert.ok((await later.read(photo)) !== null);
  later.disableDurable();
  // Another Playroom may sweep it meanwhile, so saving it would persist a reference that dangles.
  await assert.rejects(later.promote([photo]), CapturedMediaNotStoredError);
});

test("references are found in a stored value too wide for a spread", () => {
  const items: SerializableRuntimeValue[] = Array.from({ length: 150_000 }, () => null);
  items[149_999] = "captured-media:wide:1";
  assert.deepEqual(
    [...capturedMediaReferences({ kind: "list", items })],
    ["captured-media:wide:1"],
  );
});

test("a save whose photo cannot be stored fails atomically and the script keeps the previous value", async () => {
  const repository = new FakeMediaRepository();
  const provider = new FakeProvider();
  provider.entries.set("photo", "previous");
  const media = new CapturedMediaStore(repository, urls, "package");
  repository.failWrites = true;
  const finished = await runWithCamera(
    'let photo = takePhoto()\nsave photo as "photo"\nlet seen: string? = load "photo", default: null\nsay "${seen}", instant\nexit',
    media,
    withCapturedMedia(provider, media),
  );
  assert.equal(provider.entries.get("photo"), "previous");
  assert.deepEqual(
    finished.events.flatMap((event) => (event.kind === "say" ? [event.text] : [])),
    ["previous"],
  );
});

test("a replacement stores every photo its values reference before any value is replaced", async () => {
  const repository = new FakeMediaRepository();
  const media = new CapturedMediaStore(repository, urls, "package");
  const provider = new FakeProvider();
  provider.entries.set("previous", "kept until replaced");
  const storage = withCapturedMedia(provider, media);
  const first = media.add("image", png("first")).reference;
  const second = media.add("image", png("second")).reference;
  const unsaved = media.add("image", png("not saved")).reference;
  const entries = [
    { key: "album", value: { kind: "list", items: [first, first] } },
    { key: "named", value: { kind: "dict", entries: [{ key: second, value: "a photo" }] } },
  ] satisfies RuntimeScriptStorageEntrySnapshot[];
  const storedBefore: number[] = [];
  const replace = provider.replace.bind(provider);
  provider.replace = async (next) => {
    storedBefore.push(repository.size);
    await replace(next);
  };
  await storage.replace(entries);
  assert.deepEqual(storedBefore, [2], "both referenced photos, and only those, before the values");
  assert.deepEqual(provider.log, ["replace album named"]);
  assert.equal(provider.entries.has("previous"), false);
  assert.ok((await repository.get("package", unsaved)) === null);

  // When a photo cannot be stored, the replacement is not persisted at all.
  const failing = media.add("image", png("failing")).reference;
  repository.failWrites = true;
  await assert.rejects(
    storage.replace([{ key: "other", value: failing }]),
    CapturedMediaNotStoredError,
  );
  assert.deepEqual(provider.log, ["replace album named"]);
  assert.deepEqual([...provider.entries.keys()], ["album", "named"]);
});

test("without the live lease a replacement with photos is refused, and the sweep stays deferred", async () => {
  const repository = new FakeMediaRepository();
  const provider = new FakeProvider();
  provider.entries.set("answer", 41);
  const media = new CapturedMediaStore(repository, urls, "package");
  let sweeps = 0;
  const locks: CapturedMediaLocks = {
    holdLive: () => ({ granted: Promise.resolve("failed"), release: () => {} }),
    whenIdle: async () => (sweeps++, false),
  };
  const storage = capturedMediaStorage(provider, media, locks);
  const photo = media.add("image", png("photo")).reference;
  await assert.rejects(
    storage.replace([{ key: "photo", value: photo }]),
    CapturedMediaNotStoredError,
  );
  assert.equal(repository.size, 0);
  assert.deepEqual(provider.entries, new Map([["answer", 41]]));
  // Values without photos need no durable media.
  await storage.replace([{ key: "answer", value: 42 }]);
  assert.deepEqual(provider.entries, new Map([["answer", 42]]));
  // The only sweep attempt is the one before the live lock; replacing never sweeps.
  assert.equal(sweeps, 1);
});

test("flushing waits for issued storage work and keeps storage open", async () => {
  const provider = new FakeProvider();
  const media = new CapturedMediaStore(new FakeMediaRepository(), urls, "package");
  const storage = capturedMediaStorage(provider, media, idle);
  let releaseWrite = () => {};
  const write = provider.write.bind(provider);
  provider.write = async (key, value) => {
    await new Promise<void>((resolve) => (releaseWrite = resolve));
    await write(key, value);
  };
  const saving = storage.write("answer", 42, []);
  let flushed = false;
  const flushing = storage.flush().then(() => (flushed = true));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(flushed, false);
  releaseWrite();
  await Promise.all([saving, flushing]);
  assert.deepEqual(provider.entries, new Map([["answer", 42]]));
  await storage.replace([{ key: "after", value: 1 }]);
  assert.deepEqual(provider.log.slice(-2), ["write answer", "replace after"]);
});

/** `repository`, whose reads can be held one by one after they read, as storage answering after later writes. */
function heldReads(repository: FakeMediaRepository) {
  const held: (() => void)[] = [];
  const state = { reads: 0, hold: 0 };
  const reader: CapturedMediaRepository = {
    add: (record) => repository.add(record),
    delete: (namespace, reference) => repository.delete(namespace, reference),
    listReferences: (namespace) => repository.listReferences(namespace),
    async get(namespace, reference) {
      state.reads++;
      const stored = await repository.get(namespace, reference);
      if (state.hold > 0) {
        state.hold--;
        await new Promise<void>((resolve) => held.push(resolve));
      }
      return stored;
    },
  };
  const release = () => held.shift()?.();
  return { reader, state, release, waiting: () => held.length };
}
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
/** Waits until `count` reads are held, at most a few hundred ticks. */
async function held(waiting: () => number, count: number) {
  for (let round = 0; waiting() < count; round++) {
    assert.ok(round < 200, `${count} reads were not issued`);
    await tick();
  }
}

test("a read that settles after the durable storage changed keeps its bytes as session media, not as stored there", async () => {
  const repository = new FakeMediaRepository();
  const writer = new CapturedMediaStore(repository, urls, "package");
  const reference = writer.add("image", png("photo")).reference;
  await writer.promote([reference]);
  const { reader, state, release, waiting } = heldReads(repository);
  const media = new CapturedMediaStore(reader, urls, "package");
  state.hold = 1;
  const reading = media.read(reference);
  await held(waiting, 1);
  // The same repository object and namespace stand for a new, empty destination, as a debug room's Reset makes it.
  await repository.delete("package", reference);
  media.useRepository(reader, new Set());
  release();
  assert.equal((await reading)?.reference, reference);
  assert.equal(media.resolve(reference, "image").state, "ready");
  assert.equal(await media.readDurable(reference), null);
  await media.promote([reference]);
  assert.notEqual(await repository.get("package", reference), null, "a save stores it there");
});

test("a read of the earlier storage that found nothing leaves the current storage's read of the reference deciding", async () => {
  const repository = new FakeMediaRepository();
  const writer = new CapturedMediaStore(repository, urls, "package");
  const reference = writer.add("image", png("photo")).reference;
  const { reader, state, release, waiting } = heldReads(repository);
  const media = new CapturedMediaStore(reader, urls, "package");
  state.hold = 2;
  assert.equal(media.resolve(reference, "image").state, "loading");
  await held(waiting, 1);
  // The current storage holds the photo; its read finds it.
  await writer.promote([reference]);
  media.useRepository(reader, new Set());
  assert.equal(media.resolve(reference, "image").state, "loading");
  await held(waiting, 2);
  // The earlier storage's answer, nothing, arrives first: it decides nothing, and starts no further read.
  release();
  await tick();
  assert.equal(media.resolve(reference, "image").state, "loading");
  assert.equal(state.reads, 2);
  release();
  await tick();
  assert.equal(media.resolve(reference, "image").state, "ready");
  assert.equal((await media.readDurable(reference))?.reference, reference);
});
