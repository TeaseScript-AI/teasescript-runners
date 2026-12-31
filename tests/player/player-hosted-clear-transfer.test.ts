import assert from "node:assert/strict";
import test from "node:test";
import { memoryBackend } from "../../player/persistence/player-data/backend.js";
import { buildAuthority } from "../../player/persistence/player-data/build-authority.js";
import {
  digestOf,
  keepCandidate,
  Refused,
  stageCandidate,
} from "../../player/persistence/player-data/candidate.js";
import {
  type ImportCandidate,
  PlayerData,
  type Scope,
  STORES,
} from "../../player/persistence/player-data/database.js";
import { connectParentPort } from "../../player/persistence/player-data/frame-port.js";
import { hostedStores } from "../../player/persistence/player-data/frame-stores.js";
import {
  admitFrame,
  clearConfirmed,
  clearReview,
  type ParentPage,
} from "../../player/persistence/player-data/parent-port.js";
import { textSha256 } from "../../src/text-hash.js";
import { generatedBuildOf, heldBuildOf, saveOf } from "../helpers/player/generated-builds.js";

/*
 * Clear and transfers through the parent page (#5456): Clear confirmed on the parent's page, the deletion it owes
 * surviving a closed page and a recording that is not gone, and an import's transaction; the import as the parent's
 * page reviews and confirms it: `player-parent-transfers.test.ts`.
 */

const SCRIPT = 'say "One."\nlet next = askChoice "Next"\nexit\n';
// A session that ended: Clear is offered after it, as no Continue is.
const ENDED = 'say "One.", instant\nexit\n';
const PHOTO = "captured-media:12345678-1234-4234-8234-123456789abc:1";
const NO_MARKS = { editedWhileDebugging: null, rewoundWhileDebugging: null };
const record = (bytes = "png") => ({
  reference: PHOTO,
  kind: "image" as const,
  mimeType: "image/png",
  size: bytes.length,
  data: new Blob([bytes], { type: "image/png" }),
});
const scope = (player = "a"): Scope => ({ player, tease: "tease-a", room: "normal" });
const valueOf = (value: unknown) => JSON.stringify({ v: 1, value });
/** The lifetime of the first tab that claims player "a"'s Tease, over a database where that tab claimed it. */
const LIFE = { id: "life", epoch: 1 };
async function claimed(backend = memoryBackend(STORES)) {
  const data = new PlayerData(backend);
  await data.claim(scope("a"));
  return data;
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

/** Keeps a session of `script`, started anew, that names the photo; resolves with the build authority it was kept by. */
async function keepSession(data: PlayerData, at: Scope, script: string, operationId = "keep") {
  const build = generatedBuildOf(script);
  const held = await heldBuildOf(build);
  const authority = buildAuthority(build, async () => null);
  const runner = held.fresh({ scriptStorage: [{ key: "photo", value: PHOTO }] });
  const events = runner.run().events.map((event) => JSON.stringify(event));
  const keep = keepCandidate(
    {
      operationId,
      kind: "start",
      from: 0,
      base: null,
      identity: authority.identity,
      save: saveOf(runner),
      events,
      marks: NO_MARKS,
      recording: null,
      files: [PHOTO],
    },
    authority,
  );
  await keep.checked;
  await data.keep(at, LIFE, operationId, authority.identity, keep);
  return authority;
}

/** A database with a session of `script` kept that names the photo, the photo stored and the value naming it. */
async function keptWithPhoto(data: PlayerData, at: Scope, script = SCRIPT) {
  await data.stage(
    at,
    LIFE,
    "stage",
    await stageCandidate({ operationId: "stage", record: record() }),
  );
  const authority = await keepSession(data, at, script);
  await data.writeValue(at, LIFE, "value", {
    key: "photo",
    value: valueOf(PHOTO),
    others: [],
    required: [PHOTO],
    named: [],
    digest: digestOf(["values.write", "photo", PHOTO]),
  });
  return { authority };
}

/** An import candidate of `data`'s cut of `from` (the look's moved session), built directly for `importCut`. */
async function importOf(
  data: PlayerData,
  from: Scope,
  authority: ReturnType<typeof buildAuthority>,
): Promise<ImportCandidate> {
  const cut = await data.exportCut(from);
  const session = cut.session!;
  const keep = keepCandidate(
    {
      operationId: "import-keep",
      kind: "start",
      from: 0,
      base: null,
      identity: session.identity,
      save: session.save,
      events: session.events,
      marks: session.marks,
      recording: session.recording,
      files: cut.files.map((file) => file.reference),
    },
    authority,
  );
  await keep.checked;
  const files = await Promise.all(
    cut.files.map((file) => stageCandidate({ operationId: "import-file", record: file })),
  );
  return { keep, values: cut.values, files, digest: digestOf(["import", cut]) };
}

test("Clear leaves the photo its values named; an import with other bytes under a stored reference changes nothing", async () => {
  const source = await claimed();
  const { authority } = await keptWithPhoto(source, scope("a"));
  const candidate = await importOf(source, scope("a"), authority);
  const data = await claimed();
  const { authority: ended } = await keptWithPhoto(data, scope("a"), ENDED);
  await data.clear(
    scope("a"),
    LIFE,
    "clear",
    digestOf(["saved.clear"]),
    await clearReview(data, scope("a"), ended),
    false,
  );
  assert.deepEqual((await data.readValues(scope("a"), "x")).entries, []);
  // The cleared value named the photo; the photo stays.
  assert.equal(await (await data.readFile(scope("a"), "x", PHOTO))?.data.text(), "png");
  // Other bytes under the photo's reference refuse the whole import.
  const other = {
    ...candidate,
    files: [await stageCandidate({ operationId: "f", record: record("gif") })],
  };
  const before = await data.exportCut(scope("a"));
  const now = await data.revisions(scope("a"));
  assert.equal(
    await refusal(data.importCut(scope("a"), { epoch: 1, ends: false }, "import-2", other, now)),
    "identityConflict",
  );
  assert.deepEqual(await data.exportCut(scope("a")), before);
});

test("Clear's eligibility is judged as Continue is, again at its commit: refused while it is offered, also newly; not stopped by a newer keep of another build, ended or waiting", async () => {
  const data = await claimed();
  const { authority } = await keptWithPhoto(data, scope("a"));
  const clear = (
    id: string,
    reviewed: Awaited<ReturnType<typeof clearReview>>,
    build: ReturnType<typeof buildAuthority> = authority,
  ) =>
    refusal(
      clearConfirmed(
        data,
        scope("a"),
        LIFE,
        build,
        id,
        digestOf(["saved.clear", id]),
        reviewed,
        true,
        () => true,
      ),
    );
  const review = (build = authority) => clearReview(data, scope("a"), build);
  // Continue is offered: nothing changes and no deletion is owed.
  assert.equal(await clear("c1", await review()), "unavailable");
  assert.equal((await data.readValues(scope("a"), "x")).entries.length, 1);
  assert.deepEqual(await data.owedDeletions(scope("a")), []);
  // Reviewed now, then an ended session of another build is kept: the selection is judged again, and Clear commits.
  const reviewed = await review();
  await keepSession(data, scope("a"), ENDED, "keep-ended");
  assert.notEqual((await data.revisions(scope("a"))).keptRevision, reviewed.keptRevision);
  assert.equal(await clear("c2", reviewed), "committed");
  // Reviewed with no Continue, then a session that Continue takes is kept: judged again at the commit, refused.
  const before = await review();
  await keepSession(data, scope("a"), SCRIPT, "keep-live");
  assert.equal(await clear("c3", before), "unavailable");
  // A session waiting at its choice, kept by another build: the Playroom of this one offers Start, and Clear commits,
  // also where this build's reader would take the save.
  const otherBuild = generatedBuildOf('say "Two."\nlet next = askChoice "Next"\nexit\n');
  const other = buildAuthority(otherBuild, async () => null);
  const readsIt = { ...other, admitSave: (save: string) => authority.admitSave(save) };
  assert.equal(await clear("c4", await review(readsIt), readsIt), "committed");
  // A saved value written after the review makes it stale.
  const later = await review(other);
  await data.writeValue(scope("a"), LIFE, "v2", {
    key: "n",
    value: valueOf(1),
    others: [],
    required: [],
    named: [],
    digest: digestOf(["values.write", "n", 1]),
  });
  assert.equal(await clear("c5", later, other), "stale");
});

test("Clear confirmed on the parent's page marks the deletion it owes until the frame's deletion succeeds, also after a closed page; declined or refused, it changes nothing", async (context) => {
  const FRAME = "http://frame.test";
  const PARENT = "http://parent.test";
  interface WindowMessage {
    readonly source: unknown;
    readonly origin: string;
    readonly data: unknown;
    readonly ports: readonly unknown[];
  }
  const listeners: ((event: WindowMessage) => void)[] = [];
  const page = {
    addEventListener: (_: string, listen: (event: WindowMessage) => void) => listeners.push(listen),
    removeEventListener: (_: string, listen: (event: WindowMessage) => void) =>
      listeners.splice(listeners.indexOf(listen), 1),
    postMessage: (data: unknown, target: string, ports: readonly unknown[] = []) =>
      queueMicrotask(() => {
        const origin = target === FRAME ? PARENT : FRAME;
        for (const listen of listeners.slice()) listen({ source: page, origin, data, ports });
      }),
    get parent() {
      return page;
    },
  };
  const previous = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", { configurable: true, value: page });
  // The parent's storage outlasts the page, as IndexedDB does: a later database over it is the next open.
  const backend = { ...memoryBackend(STORES), durable: true };
  const data = await claimed(backend);
  // One saved value and no session, so that no Continue is offered.
  const withValue = (over: PlayerData) =>
    over.writeValue(scope("a"), LIFE, "value", {
      key: "n",
      value: valueOf(1),
      others: [],
      required: [],
      named: [],
      digest: digestOf(["values.write", "n", 1]),
    });
  await withValue(data);
  let answer = false;
  // What the page's reservations were asked, in order.
  const pageCalls: string[] = [];
  let current = true;
  const shown: ParentPage = {
    reserve: async () => (
      pageCalls.push("reserve"),
      {
        current: () => current,
        confirm: async () => (pageCalls.push("confirm"), answer),
        openTransfer: async () => false,
        release: () => void pageCalls.push("release"),
      }
    ),
    declined: () => {},
  };
  const lifetimes: { retire(): void }[] = [];
  context.after(() => {
    for (const lifetime of lifetimes) lifetime.retire();
    if (previous) Object.defineProperty(globalThis, "window", previous);
    else Reflect.deleteProperty(globalThis, "window");
  });
  // A frame lifetime over `over` with one recording, whose deletion answers as `deleting` does; the Clears that marked
  // it, and those whose marks came down.
  const marked: string[] = [];
  const withdrawn: string[] = [];
  let census: Error | null = null;
  const open = async (
    over: PlayerData,
    deleting: (
      clearIds: readonly string[],
      pending: ReadonlySet<string>,
    ) => Promise<ReadonlySet<string>>,
  ) => {
    const lifetime = admitFrame(
      { contentWindow: page, addEventListener: () => {} },
      FRAME,
      scope("a"),
      1,
      {
        identity: "",
        openSave: () => ({ refusal: "wrongBuild" }),
        openKeep: () => ({ refusal: "wrongBuild" }),
        admitSave: async () => ({ refusal: "wrongBuild" }),
      },
      over,
      { admits: () => true, entry: "start", kept: 0 },
      shown,
    );
    lifetimes.push(lifetime);
    const connected = await connectParentPort(PARENT, "tease-a");
    // A Clear is the begun room's.
    lifetime.begin();
    return hostedStores(connected, "tease-a", {
      mark: async (clearId) => {
        if (census !== null) throw census;
        marked.push(clearId);
        return {
          recordings: 1,
          listDigest: textSha256("[]"),
          withdraw: async () => void withdrawn.push(clearId),
        };
      },
      settle: deleting,
    });
  };
  const all = async (clearIds: readonly string[]) => new Set(clearIds);
  // Declined, nothing changes and its marks come down.
  const first = await open(data, all);
  await assert.rejects(first.scriptStorage.clear(), { name: "ClearDeclined" });
  assert.equal((await data.readValues(scope("a"), "x")).entries.length, 1);
  assert.deepEqual(await data.owedDeletions(scope("a")), []);
  assert.deepEqual(withdrawn, marked);
  // A preparation that fails ends the page's reservation, made at the Clear's first request, without its question; a
  // reservation the page withdrew while the frame prepared is declined at that request, also without it.
  pageCalls.length = 0;
  census = new Error("The census failed.");
  await assert.rejects(first.scriptStorage.clear(), /The census failed/u);
  // A later request on the port answers after the drop it sent.
  await first.resumeDeletion();
  census = null;
  assert.deepEqual(pageCalls, ["reserve", "release"]);
  pageCalls.length = 0;
  current = false;
  await assert.rejects(first.scriptStorage.clear(), { name: "ClearDeclined" });
  current = true;
  assert.deepEqual(pageCalls, ["reserve", "release"]);
  assert.equal((await data.readValues(scope("a"), "x")).entries.length, 1);
  assert.deepEqual(await data.owedDeletions(scope("a")), []);
  // A parent in page memory would lose the mark on close: a Clear that owes a recording is refused there.
  answer = true;
  lifetimes.pop()!.retire();
  const memory = await claimed();
  await withValue(memory);
  const inMemory = await open(memory, all);
  await assert.rejects(inMemory.scriptStorage.clear(), { refusal: "unavailable" });
  assert.equal((await memory.readValues(scope("a"), "x")).entries.length, 1);
  assert.deepEqual(withdrawn, marked);
  // Confirmed; the frame's deletion throws, as when the page closes before it ends, then answers that a
  // recording is not gone (held by another page, blocked, or failed: 78048). Answered, the Clear stays among those a
  // deletion that read the owed list before its commit keeps the marks of.
  lifetimes.pop()!.retire();
  const protecting: ReadonlySet<string>[] = [];
  const failing = await open(data, async (_clearIds, pending) => {
    protecting.push(pending);
    throw new Error("The page closed.");
  });
  await failing.scriptStorage.clear();
  assert.deepEqual((await data.readValues(scope("a"), "x")).entries, []);
  const owed = [
    { clearId: marked.at(-1)!, revision: (await data.revisions(scope("a"))).savedRevision },
  ];
  assert.deepEqual(await data.owedDeletions(scope("a")), owed, "marked under the Clear's own id");
  await assert.rejects(failing.resumeDeletion(), /The page closed/u);
  assert.equal(protecting.at(-1)?.has(marked.at(-1)!), true);
  assert.deepEqual(
    await data.owedDeletions(scope("a")),
    owed,
    "the failed deletion leaves the mark",
  );
  lifetimes.pop()!.retire();
  let tries = 0;
  const held = await open(data, async () => ((tries += 1), new Set()));
  await held.resumeDeletion();
  assert.equal(tries, 1);
  assert.deepEqual(
    await data.owedDeletions(scope("a")),
    owed,
    "a recording not gone leaves the mark",
  );
  // The next open: a fresh database over the same storage, and a frame whose deletion succeeds.
  lifetimes.pop()!.retire();
  const reopened = new PlayerData(backend);
  assert.deepEqual(await reopened.owedDeletions(scope("a")), owed);
  const asked: (readonly string[])[] = [];
  const next = await open(reopened, async (clearIds) => (asked.push(clearIds), new Set(clearIds)));
  await next.resumeDeletion();
  assert.deepEqual(asked, [[owed[0]!.clearId]]);
  assert.deepEqual(await reopened.owedDeletions(scope("a")), []);
  // Two Clears owed at once each keep their mark; the report of one takes down its own alone. The session ended, so
  // Continue is not offered.
  const clearNow = async (id: string) => {
    const at = { ...(await reopened.revisions(scope("a"))), continueOffered: false };
    await reopened.clear(scope("a"), LIFE, id, digestOf(["saved.clear", id]), at, true);
    return { clearId: id, revision: at.savedRevision + 1 };
  };
  const older = await clearNow("clear-3");
  const newer = await clearNow("clear-4");
  assert.deepEqual(await reopened.owedDeletions(scope("a")), [older, newer]);
  const done = digestOf(["deletion.done", older.clearId, older.revision]);
  await reopened.deletionDone(scope("a"), LIFE, "done-3", done, older.clearId, older.revision);
  assert.deepEqual(await reopened.owedDeletions(scope("a")), [newer]);
});
