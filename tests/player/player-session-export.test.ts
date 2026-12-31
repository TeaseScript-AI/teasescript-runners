import assert from "node:assert/strict";
import baseTest, { before, type TestContext } from "node:test";
import { effectScope, type EffectScope, type Ref } from "vue";

import {
  memoryKeptSessionStore,
  keptSession,
  type KeptImportStore,
  type KeptSessionStore,
  type SessionImports,
} from "../../player/persistence/kept-sessions.js";
import {
  activatePlayerRuntimeButton as rawActivatePlayerRuntimeButton,
  submitPlayerRuntimeComposer as rawSubmitPlayerRuntimeComposer,
  type PlayerRuntimeSession,
  type PlayerRuntimeSessionOptions,
} from "../../player/runtime/runtime-adapter.js";
import { compilePlayerProject } from "../../player/runtime/compile-project.js";
import { preparedPlan, type PlanStart } from "../helpers/prepared-plan.js";
import type { PlayerBridge } from "../../player/runtime/player-bridge.js";
import type { ReadCall, ReadOp } from "../../player/engine-bridge/session-protocol.js";
import { playerRuntimeForeground } from "../../player/runtime/runtime-view.js";
import type { ScriptStorageProvider } from "../../player/persistence/script-storage.js";
import {
  sessionTransferText,
  type SessionTransfer,
} from "../../player/persistence/session-transfer.js";
import type { InstructionPlan } from "../../src/index.js";
import { FakeMediaRepository } from "../helpers/player/media/fake-media-repository.js";
import { importStorage } from "../helpers/player/import-storage.js";
import { readForImport, type SessionRead } from "../helpers/player/transfer-read.js";
import { loadPlayerModule } from "../helpers/player-modules.js";
import { answerWith, type Intent } from "../helpers/player/player-input.js";
import { loadHostFacade, onHost } from "../helpers/player/host-sessions.js";
import { inProcessBackend, withinHostTime } from "../helpers/player/worker-topology.js";
import { SAVE_FORMAT, SAVE_VERSION } from "../../src/runtime/snapshot/snapshot-format.js";
import { skipping } from "../helpers/core-refusals.js";
import type { SerializableRuntimeValue } from "../../src/values/value-shapes.js";

const test = skipping(baseTest, import.meta.url);

// The adapter's functions, also on the sessions the composables' host holds (`helpers/player/host-sessions.ts`).
const activatePlayerRuntimeButton = onHost(rawActivatePlayerRuntimeButton);
const submitPlayerRuntimeComposer = onHost(rawSubmitPlayerRuntimeComposer);

interface SessionExport {
  readonly transfer: SessionTransfer;
  readonly missing: number;
}
interface SessionImportReview {
  readonly currentValues: number;
}
interface TransferHost {
  readonly session: Readonly<Ref<PlayerRuntimeSession | null>>;
  readonly activation: Readonly<Ref<"start" | "continue" | null>>;
  readonly outdatedSession: Readonly<
    Ref<{ readonly code?: string; readonly path?: string; readonly message: string } | null>
  >;
  readonly sessionExportUnavailable: Readonly<Ref<string | null>>;
  readonly notices: Readonly<Ref<readonly { readonly key: string; readonly message: string }[]>>;
  readonly hostError: Readonly<Ref<string | null>>;
  exportSession(): Promise<SessionExport>;
  readTransfer(
    input: { readonly bytes: Uint8Array<ArrayBuffer> } | { readonly text: string },
  ): Promise<{ readonly kind: string }>;
  reviewSessionImport(transfer: SessionRead): Promise<SessionImportReview>;
  discardSessionReview(transfer: SessionRead): void;
  importSession(review: SessionImportReview): Promise<void>;
  resolveAsset(path: string): string | null;
  readonly images: {
    store(
      file: File,
      filters: { types: readonly string[] | null; mime: readonly string[] | null },
    ): Promise<{ readonly reference: string } | { readonly message: string }>;
  };
  readonly imageCapture: { choose(reference: string): boolean; answer(input: "button"): Intent };
  loadScriptStorage(): Promise<void>;
  scriptStorageOptions(): PlayerRuntimeSessionOptions;
  readonly bridge: Promise<PlayerBridge>;
  prepareScript(plan: string, create: PlanStart): Promise<void>;
  activate(): Promise<void>;
  update(session: PlayerRuntimeSession): void;
  readonly inputSection: unknown;
}
let usePlayerSession: (options: {
  readonly bridge: Promise<PlayerBridge>;
  scriptStorage: ScriptStorageProvider;
  capturedMedia: { repository: FakeMediaRepository };
  keptSessions: KeptSessionStore;
  sessionImports: SessionImports;
  decodeImage: (data: Blob) => Promise<{ width: number; height: number }>;
}) => TransferHost;

// Sessions play their plan's generated build.

// Load the real Vue composable through the existing build tool: its browser-source imports use Vite resolution.
before(async () => {
  await loadHostFacade();
  const module: Record<string, unknown> = await loadPlayerModule(
    "player/vue/src/session/usePlayerSession.ts",
  );
  assert.equal(typeof module.usePlayerSession, "function");
  // EVIDENCE: validation: Vite loaded the real source module and the export is callable; this is its tested host API.
  usePlayerSession = module.usePlayerSession as typeof usePlayerSession;
  const client: Record<string, unknown> = await loadPlayerModule("player/engine-bridge/client.ts");
  assert.equal(typeof client.BridgeRequestError, "function");
  // EVIDENCE: validation: the bundle's export of the client's op error class is a function, as checked above.
  const Refused = client.BridgeRequestError as new (error: Record<string, unknown>) => Error;
  engineRefusal = (name, code) =>
    new Refused({ kind: "engine", class: name, code, message: "refused", ended: false });
});
/** An op's error as the composable's bridge client gives it, the engine having thrown `name` with `code`. */
let engineRefusal: (name: string, code: string | null) => Error;

// The browser surface the Playroom host touches without a camera; no Web Locks, so durable writes are not coordinated.
function stubBrowser(context: TestContext) {
  const values = {
    document: new EventTarget(),
    window: new EventTarget(),
    navigator: {},
    Audio: class extends EventTarget {
      src = "";
      play = async () => {};
      pause() {}
      load() {}
      removeAttribute() {}
    },
  };
  for (const [name, value] of Object.entries(values)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    context.after(() => {
      if (previous) Object.defineProperty(globalThis, name, previous);
      else Reflect.deleteProperty(globalThis, name);
    });
  }
}

const SCOPE = "development-package:saved-photo";
// A refusal outside the session reader's closed list (`playerRefusal`).
const UNREADABLE =
  "This session could not be read. Export it again, then try importing the new file or text.";
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);

/** One browser: its saved values of the script, its stored photos, and its kept sessions. */
function browser(kept: KeptSessionStore & KeptImportStore = memoryKeptSessionStore()) {
  return { ...importStorage(SCOPE, kept), repository: new FakeMediaRepository() };
}
/** The browser's saved values of the script, by key. */
const savedEntries = async (at: ReturnType<typeof browser>) =>
  new Map((await at.values()).map(({ key, value }) => [key, value]));

/** Each page's scope, which `close` stops before the test ends; teardown stops the rest. */
const pageScopes = new WeakMap<TransferHost, EffectScope>();
/** Closes the page of `host`, as a closed or reloaded tab goes, once a test no longer uses it. */
const close = (host: TransferHost) => pageScopes.get(host)!.stop();

/**
 * A page of the Playroom in `at`, showing the script of `plan`, prepared once `prepared` has changed its connection, if
 * given; a reload is a new page of the same browser.
 */
async function page(
  context: TestContext,
  at: ReturnType<typeof browser>,
  plan: InstructionPlan,
  prepared?: (bridge: PlayerBridge) => void,
) {
  const scope = effectScope();
  context.after(() => scope.stop());
  const host = scope.run(() =>
    usePlayerSession({
      bridge: inProcessBackend(),
      scriptStorage: at.provider,
      capturedMedia: { repository: at.repository },
      keptSessions: at.kept,
      sessionImports: at.sessionImports,
      decodeImage: async () => ({ width: 2, height: 2 }),
    }),
  );
  assert.ok(host);
  pageScopes.set(host, scope);
  await host.loadScriptStorage();
  const held = await preparedPlan(host.bridge, plan);
  prepared?.(await host.bridge);
  await host.prepareScript(held, {
    plan: held,
    issuer: await host.bridge,
    options: () => host.scriptStorageOptions(),
  });
  return host;
}

async function until(condition: () => boolean | Promise<boolean>, message: string) {
  const within = withinHostTime();
  while (!(await condition())) {
    assert.ok(within(), message);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

/** Chooses an image file and answers the image request with it, as "Use image" does. */
async function answerImage(host: TransferHost, name: string): Promise<string> {
  const stored = await host.images.store(new File([PNG], name), { types: null, mime: null });
  assert.ok("reference" in stored, name);
  assert.equal(host.imageCapture.choose(stored.reference), true);
  const result = await answerWith(host, host.imageCapture.answer("button"));
  assert.equal(result.outcome?.kind, "completed");
  return stored.reference;
}

const said = (session: PlayerRuntimeSession | null) =>
  session?.transcriptEntries.map((entry) => entry.text) ?? [];

const SAVED_PHOTO = compilePlayerProject(
  'let picture: string = askImage(hint: "Add an image to save")\nsave picture as "photo"\nsay "Saved.", instant\nlet unsaved: string = askImage(hint: "Add an image that stays unsaved")\nshowImage unsaved\nlet done = askText(hint: "Anything else?")\nsay "Thanks, ${done}.", instant\nexit',
).plan!;

/**
 * The session of `SAVED_PHOTO` exported in a browser of its own at its last question, read back from the exported file:
 * one photo saved, one only the session shows.
 */
async function exported(context: TestContext) {
  const first = browser();
  const exporting = await page(context, first, SAVED_PHOTO);
  assert.equal(exporting.sessionExportUnavailable.value, "notRunning");
  await exporting.activate();
  const saved = await answerImage(exporting, "saved.png");
  await until(
    () => playerRuntimeForeground(exporting.session.value!)?.kind === "ask-image",
    "the save was not serviced",
  );
  const unsaved = await answerImage(exporting, "unsaved.png");
  assert.equal(playerRuntimeForeground(exporting.session.value!)?.kind, "ask-text");
  assert.equal(exporting.sessionExportUnavailable.value, null);
  const { transfer, missing } = await exporting.exportSession();
  assert.equal(missing, 0);
  assert.deepEqual(transfer.entries, [{ key: "photo", value: saved }]);
  assert.deepEqual(
    new Set(transfer.media.map((medium) => medium.reference)),
    new Set([saved, unsaved]),
  );
  close(exporting);
  return { session: transfer, saved, unsaved };
}

test("a session exported in one browser continues in another after the import, as Continue does after a reload", async (context) => {
  stubBrowser(context);
  const read = await exported(context);
  const { saved, unsaved } = read;

  // Another browser, which plays a session of its own until the import ends it.
  const second = browser();
  const importing = await page(context, second, SAVED_PHOTO);
  await importing.activate();
  const review = await importing.reviewSessionImport(await readForImport(importing, read.session));
  assert.equal(review.currentValues, 0);
  assert.equal(playerRuntimeForeground(importing.session.value!)?.kind, "ask-image");
  await importing.importSession(review);
  assert.equal(importing.session.value, null);
  assert.equal(importing.activation.value, "continue");
  assert.deepEqual([...(await savedEntries(second))], [["photo", saved]]);
  assert.deepEqual(await second.repository.listReferences(SCOPE), [saved]);
  // The photo only the session uses is kept with it, as a kept session's.
  assert.deepEqual(await second.kept.media.listReferences(SCOPE), [unsaved]);
  // The same session is the same media again, but another photo under one of its references is refused.
  await importing.reviewSessionImport(await readForImport(importing, read.session));
  const altered: SessionTransfer = {
    ...read.session,
    media: read.session.media.map((medium) =>
      medium.reference === unsaved ? { ...medium, bytes: medium.bytes.slice().reverse() } : medium,
    ),
  };
  await assert.rejects(
    importing.reviewSessionImport(await readForImport(importing, altered)),
    (error: unknown) =>
      error instanceof Error &&
      /has a photo or file that doesn't match what's saved here/.test(error.message),
  );

  // A reload of the importing browser finds the session too; Continue goes on at the question.
  close(importing);
  const reloaded = await page(context, second, SAVED_PHOTO);
  assert.equal(reloaded.activation.value, "continue");
  assert.equal(reloaded.sessionExportUnavailable.value, null);
  await reloaded.activate();
  assert.equal(playerRuntimeForeground(reloaded.session.value!)?.kind, "ask-text");
  assert.notEqual(reloaded.resolveAsset(unsaved), null, "the unsaved photo is session media");
  const answered = submitPlayerRuntimeComposer(reloaded.session.value!, "nothing");
  reloaded.update(answered!.session);
  assert.equal(reloaded.session.value?.state.status, "halted");
  assert.ok(
    said(reloaded.session.value).includes("Saved."),
    "the transcript before the export stays",
  );
  assert.equal(said(reloaded.session.value).at(-1), "Thanks, nothing.");
});

test("a session whose saved value holds a list nested 2,048 deep from stored data is kept, exported, imported, and continued", async (context) => {
  stubBrowser(context);
  // Native JSON runs out of stack on the event of the save and the kept session; the engine's writer does not. The
  // value is stored data: a list saved from the script nests no deeper than `compiler.core-value-depth`.
  const plan = compilePlayerProject(
    `let id = "source"\nlet deep = load "k\${id}", default: null\nsave deep as "deep"\nlet name = askText "Your name?"\nsay "Hi \${name}", instant\nexit`,
  ).plan!;
  const first = browser();
  let stored: SerializableRuntimeValue = 1;
  for (let level = 0; level < 2048; level += 1) stored = { kind: "list", items: [stored] };
  await first.provider.write("ksource", stored, []);
  const exporting = await page(context, first, plan);
  await exporting.activate();
  await until(async () => (await first.kept.session(SCOPE)) !== null, "the session was not kept");
  const { transfer } = await exporting.exportSession();
  close(exporting);

  const second = browser();
  const importing = await page(context, second, plan);
  await importing.importSession(
    await importing.reviewSessionImport(await readForImport(importing, transfer)),
  );
  assert.ok((await savedEntries(second)).has("deep"));
  close(importing);
  const reloaded = await page(context, second, plan);
  assert.equal(reloaded.activation.value, "continue");
  await reloaded.activate();
  // The session may be kept, and so exported, before its save was serviced: Continue then resolves at that save.
  await until(
    () => playerRuntimeForeground(reloaded.session.value!)?.kind === "ask-text",
    "the save was not serviced",
  );
});

/** A store of kept sessions whose stage, or whose finish, is refused while `failing` says so. */
function failingKept(failing: {
  stage: boolean;
  finish: boolean;
}): KeptSessionStore & KeptImportStore {
  const kept = memoryKeptSessionStore();
  return {
    ...kept,
    stage: async (scope, update, photos) => {
      if (failing.stage) throw new DOMException("Storage is full.", "QuotaExceededError");
      return kept.stage(scope, update, photos);
    },
    finish: async (scope, generation, selected, finished) => {
      if (failing.finish) throw new DOMException("Aborted.", "AbortError");
      return kept.finish(scope, generation, selected, finished);
    },
  };
}

test("an import whose session cannot be staged imports nothing, and one whose finish is refused is the session a reload continues, with its photo", async (context) => {
  stubBrowser(context);
  const { session, saved, unsaved } = await exported(context);
  const failing = { stage: false, finish: false };
  const second = browser(failingKept(failing));
  // This browser keeps a session of its own, at its first image request.
  const own = await page(context, second, SAVED_PHOTO);
  await own.activate();
  await until(
    async () => (await second.kept.session(SCOPE)) !== null,
    "the own session was not kept",
  );
  close(own);
  const before = [...(await savedEntries(second))];
  const imported = async () => {
    const host = await page(context, second, SAVED_PHOTO);
    const done = host.importSession(
      await host.reviewSessionImport(await readForImport(host, session)),
    );
    return done.finally(() => close(host));
  };

  // The session cannot be staged: nothing is imported, and a reload continues the session kept before.
  failing.stage = true;
  await assert.rejects(imported(), /^StorageTransferError: Nothing was imported: /);
  assert.deepEqual([...(await savedEntries(second))], before);
  const earlier = await page(context, second, SAVED_PHOTO);
  assert.equal(earlier.activation.value, "continue");
  await earlier.activate();
  assert.equal(playerRuntimeForeground(earlier.session.value!)?.kind, "ask-image");
  close(earlier);

  // Its finish is refused: the import committed with its values, and a reload continues it, its stage still owed.
  failing.stage = false;
  failing.finish = true;
  await imported();
  assert.deepEqual([...(await savedEntries(second))], [["photo", saved]]);
  assert.notEqual(await second.kept.staged(SCOPE), null);
  const committed = await page(context, second, SAVED_PHOTO);
  assert.equal(committed.activation.value, "continue");
  await committed.activate();
  assert.equal(playerRuntimeForeground(committed.session.value!)?.kind, "ask-text");
  close(committed);

  // Once a read can finish it, it is the session kept, with the photo only it uses.
  failing.finish = false;
  const finished = await page(context, second, SAVED_PHOTO);
  assert.equal(await second.kept.staged(SCOPE), null);
  assert.equal(finished.activation.value, "continue");
  await finished.activate();
  assert.equal(playerRuntimeForeground(finished.session.value!)?.kind, "ask-text");
  assert.notEqual(finished.resolveAsset(unsaved), null, "the unsaved photo is session media");
});

test("a Playroom whose kept sessions are in page memory leaves a script's photos stored while an import marker names its scope", async (context) => {
  stubBrowser(context);
  // Every lock is granted at once, the idle lock the mount's sweep asks for too; `swept` holds each sweep's run.
  const swept: Promise<unknown>[] = [];
  Object.assign(navigator, {
    locks: {
      request(
        name: string,
        options: { readonly mode: string },
        granted: (lock: { readonly name: string }) => PromiseLike<void> | void,
      ) {
        const run = Promise.resolve().then(() => granted({ name }));
        if (options.mode === "exclusive") swept.push(run);
        return run;
      },
    },
  });
  const at = browser();
  const reference = "captured-media:12345678-1234-1234-1234-123456789abc:1";
  const data = new Blob([PNG], { type: "image/png" });
  await at.repository.add({
    reference,
    data,
    namespace: SCOPE,
    kind: "image",
    mimeType: "image/png",
    size: data.size,
  });
  // A durable import of this generation may have committed, in a store this page cannot open.
  const generation = "0123456789abcdef0123456789abcdef";
  at.storage.setItem(
    "player-storage-head:" + JSON.stringify(SCOPE),
    JSON.stringify({ v: 1, generation }),
  );
  at.storage.setItem("player-storage-import:" + JSON.stringify([SCOPE, generation]), "1");
  const host = await page(context, at, SAVED_PHOTO);
  assert.equal(host.activation.value, "start");
  assert.ok(host.notices.value.some((notice) => notice.key === "import-unreadable"));
  await until(() => swept.length > 0, "the mount's sweep");
  await Promise.allSettled(swept);
  assert.ok(await at.repository.get(SCOPE, reference), "the sweep deleted the photo");
});

test("a session whose state this browser cannot write is no longer kept for a reload, and its export fails with the capture's own error", async (context) => {
  stubBrowser(context);
  const plan = compilePlayerProject(
    'say "Short", instant\nshowButton "Count"\nlet xs = (1..=5000).toList()\nsay "Long", instant\nshowButton "Shrink"\nxs = [1]\nsay "Short again", instant\nshowButton "Done"\nexit',
  ).plan!;
  const at = browser();
  const host = await page(context, at, plan);
  await host.activate();
  const keptState = async () => {
    const stored = await at.kept.session(SCOPE);
    return stored === null ? null : keptSession(stored);
  };
  const press = () => {
    const pressed = activatePlayerRuntimeButton(host.session.value!);
    assert.ok(pressed);
    host.update(pressed.session);
  };
  await until(async () => (await keptState()) !== null, "the session was not kept");

  // V8 cannot enumerate the keys of a list of about 134 million elements, nor write a state as JSON longer than a text
  // can be; a list of 5,000 stands for such a list.
  const ownKeys = Reflect.ownKeys;
  context.mock.method(Reflect, "ownKeys", (target: Parameters<typeof Reflect.ownKeys>[0]) => {
    if (Array.isArray(target) && target.length > 1_000)
      throw new RangeError("Too many properties to enumerate");
    return ownKeys(target);
  });
  const stringify = JSON.stringify;
  context.mock.method(JSON, "stringify", (...args: Parameters<typeof JSON.stringify>) => {
    const json = stringify(...args);
    if (
      typeof args[0] === "object" &&
      args[0] !== null &&
      "format" in args[0] &&
      args[0].format === SAVE_FORMAT &&
      json.length > 20_000
    )
      throw new RangeError("Invalid string length");
    return json;
  });
  press();
  assert.equal(said(host.session.value).at(-1), "Long");
  const bridge = await host.bridge;
  const read = bridge.read.bind(bridge);
  const lost = Object.assign(new Error("The engine Worker failed."), { name: "BridgeLostError" });
  for (const refusal of [
    engineRefusal("SaveNotAdmitted", null),
    engineRefusal("SessionGoneError", null),
    lost,
  ]) {
    const refused = context.mock.method(
      bridge,
      "read",
      <O extends Exclude<ReadOp, "debugView">>(
        session: Parameters<typeof read>[0],
        ...call: ReadCall<O>
      ) => (call[0] === "captureCheckpoint" ? Promise.reject(refusal) : read(session, ...call)),
    ).mock;
    await assert.rejects(host.exportSession(), (error: unknown) => error === refusal, refusal.name);
    refused.restore();
  }
  // The point kept before would go on from before the list as if it were now, so it goes, and a notice says so.
  await until(async () => (await keptState()) === null, "the earlier kept point still stands in");
  await until(
    () => host.notices.value.some((notice) => notice.key === "session-not-kept"),
    "no notice says that a reload would lose the session",
  );

  // Once the state can be written again, it is kept anew and the notice goes.
  press();
  assert.equal(said(host.session.value).at(-1), "Short again");
  await until(async () => (await keptState()) !== null, "the session was not kept again");
  assert.ok(!host.notices.value.some((notice) => notice.key === "session-not-kept"));
  context.mock.restoreAll();
  const stored = (await keptState())!;
  assert.equal(stored.events.length, host.session.value!.events.length);
  // Without the injected refusals, the export of the same session succeeds.
  assert.equal((await host.exportSession()).missing, 0);
});

/**
 * A session of `plan` kept in a browser, and what a reload of `shown` in `into` offers once its kept session `from` is
 * changed as `change` does.
 */
async function keptReloads(context: TestContext, plan: InstructionPlan) {
  const at = browser();
  const first = await page(context, at, plan);
  assert.deepEqual([first.activation.value, first.outdatedSession.value], ["start", null]);
  await first.activate();
  await until(async () => (await at.kept.session(SCOPE)) !== null, "the session was not kept");
  const kept = keptSession((await at.kept.session(SCOPE))!)!;
  close(first);
  const reload = async (
    change: (plan: Record<string, unknown>, state: Record<string, unknown>) => void,
    {
      into = at,
      from = kept,
      shown = plan,
      store = into.kept,
      prepared,
    }: {
      into?: ReturnType<typeof browser>;
      from?: typeof kept;
      shown?: InstructionPlan;
      store?: KeptSessionStore & KeptImportStore;
      prepared?: (bridge: PlayerBridge) => void;
    } = {},
  ) => {
    const [planJson, stateJson] = [JSON.parse(from.planJson), JSON.parse(from.snapshotJson)];
    change(planJson, stateJson);
    await into.kept.discard(SCOPE);
    await into.kept.publish(SCOPE, {
      ...from,
      planJson: JSON.stringify(planJson),
      snapshotJson: JSON.stringify(stateJson),
      eventsFrom: 0,
      eventsJson: from.events.map((event) => JSON.stringify(event)),
    });
    // Another store reads through session imports of its own, over the same browser's values.
    const reading =
      store === into.kept ? into : { ...into, ...importStorage(SCOPE, store, into.storage) };
    const host = await page(context, reading, shown, prepared);
    const offered = [host.activation.value, host.outdatedSession.value];
    close(host);
    return offered;
  };
  return { at, reload };
}

const revisions = (supported: number) =>
  `Saved revision: ${supported - 1}. Supported revision: ${supported}.`;
const older = (format: Record<string, unknown>) =>
  (format["version"] = Number(format["version"]) - 1);

test("Start says why a kept session cannot continue only when its kept save names another revision of its format", async (context) => {
  stubBrowser(context);
  const plan = compilePlayerProject('showButton "Next"\nexit').plan!;
  const { at, reload } = await keptReloads(context, plan);
  // The save's revision is the runtime's, read before its fields, so also for a save whose fields changed with it.
  assert.deepEqual(await reload((_, save) => older(save)), [
    "start",
    {
      code: "TSK001",
      path: "$.version",
      message: `The save's version is not ${SAVE_VERSION}, the one this runtime reads. ${revisions(SAVE_VERSION)}`,
    },
  ]);
  assert.deepEqual(
    await reload((_, save) => {
      older(save);
      save["retired"] = null;
    }),
    [
      "start",
      {
        code: "TSK001",
        path: "$.version",
        message: `The save's version is not ${SAVE_VERSION}, the one this runtime reads. ${revisions(SAVE_VERSION)}`,
      },
    ],
  );

  // Another script and storage that cannot be read name no other revision.
  const changed = compilePlayerProject('showButton "Later"\nexit').plan!;
  assert.deepEqual(await reload(() => {}, { shown: changed }), ["start", null]);
  const unreadable: KeptSessionStore & KeptImportStore = {
    ...at.kept,
    // The normal room's reader observes the record in one transaction, refused here.
    observe: async () => ({ record: "refused", stage: "refused", session: "refused" }),
  };
  assert.deepEqual(await reload((_, save) => older(save), { store: unreadable }), ["start", null]);

  // Nor is a session that ended, by `exit` or by an error, also when its save is of an older revision.
  for (const source of [
    "exit",
    'let zero = load("zero", default: 0)\nsay "${1 / zero}", instant\nexit',
  ]) {
    const ending = compilePlayerProject(source).plan!;
    const into = browser();
    const ended = await page(context, into, ending);
    await ended.activate();
    await until(async () => (await into.kept.session(SCOPE)) !== null, "the end was not kept");
    const from = keptSession((await into.kept.session(SCOPE))!)!;
    close(ended);
    for (const change of [() => {}, (_: unknown, save: Record<string, unknown>) => older(save)])
      assert.deepEqual(
        await reload(change, { into, from, shown: ending }),
        ["start", null],
        source,
      );
  }
});

test("a file the host refuses is refused with the Playroom's own StorageTransferError and its words", async (context) => {
  stubBrowser(context);
  const host = await page(context, browser(), SAVED_PHOTO);
  const error = await host.readTransfer({ text: "not json" }).then(
    () => null,
    (caught: unknown) => caught,
  );
  assert.ok(error instanceof Error);
  assert.equal(error.name, "StorageTransferError");
  // Rebuilt by the Playroom, as its import dialog tests the class: no bridge request's error.
  assert.equal("kind" in error, false);
  assert.match(error.message, /saved data or a session|not JSON|could not be read/i);
});

test("an import's refusal outside the reader's closed list reaches the composable as the session's export-again sentence, and a save of another revision as another version, with no notice and no host error", async (context) => {
  stubBrowser(context);
  const { session } = await exported(context);
  const host = await page(context, browser(), SAVED_PHOTO);
  const notices = host.notices.value.length;
  /** Neither stage adds a notice or sets `hostError`. */
  const unchanged = (stage: string) => {
    assert.equal(host.notices.value.length, notices, stage);
    assert.equal(host.hostError.value, null, stage);
  };
  const exportedText = await sessionTransferText(session, false);
  // EVIDENCE: fixture: an export's text is a session transfer's JSON object, its checkpoint an object.
  const document = JSON.parse(exportedText) as { readonly checkpoint: Record<string, unknown> };
  /** `text` read for an import, which must read a session. */
  const readSession = async (text: string): Promise<SessionRead> => {
    const read = await host.readTransfer({ text });
    assert.equal(read.kind, "session");
    // EVIDENCE: validation: `readTransfer` read a session, checked above.
    return read as SessionRead;
  };
  // The export as written reads and is reviewed.
  const plain = await readSession(exportedText);
  await host.reviewSessionImport(plain);
  host.discardSessionReview(plain);
  unchanged("the export as written");
  // An event today's check refuses (docs/DATA-AND-API.md#refusals-of-an-import-or-a-kept-session).
  const damagedEvents = JSON.stringify({ ...document, events: [{ kind: "say" }] });
  const read = await host.readTransfer({ text: damagedEvents }).then(
    () => null,
    (caught: unknown) => caught,
  );
  assert.ok(read instanceof Error);
  assert.deepEqual([read.name, read.message], ["StorageTransferError", UNREADABLE]);
  unchanged("reading");
  // A save revision the build's reader does not read: another version, on the closed list.
  const older = await readSession(
    JSON.stringify({ ...document, checkpoint: { ...document.checkpoint, version: 1 } }),
  );
  const review = await host.reviewSessionImport(older).then(
    () => null,
    (caught: unknown) => caught,
  );
  assert.ok(review instanceof Error);
  assert.deepEqual(
    [review.name, review.message],
    [
      "StorageTransferError",
      "This session comes from another version of this Tease or of the Playroom, so it can't continue here. Continue it where it was exported.",
    ],
  );
  unchanged("review");
});

test("a session read for an import is let go of in the host when its review is refused or discarded", async (context) => {
  stubBrowser(context);
  const { session } = await exported(context);
  const host = await page(context, browser(), SAVED_PHOTO);
  const bridge = await host.bridge;
  const committed = (read: SessionRead) =>
    bridge.client.request("transferCommit", { ticket: read.ticket });
  // Refused: a session of another script.
  const elsewhere = await readForImport(host, { ...session, scope: "development-package:other" });
  await assert.rejects(host.reviewSessionImport(elsewhere), /belongs to another Tease/);
  await assert.rejects(committed(elsewhere), /No session read for an import/);
  // Discarded, as the import dialog does when the player cancels.
  const read = await readForImport(host, session);
  await host.reviewSessionImport(read);
  host.discardSessionReview(read);
  await assert.rejects(committed(read), /No session read for an import/);
});

test("a review being imported cannot be discarded: the composable refuses, and the import keeps its session", async (context) => {
  stubBrowser(context);
  const { session } = await exported(context);
  const at = browser();
  const host = await page(context, at, SAVED_PHOTO);
  const read = await readForImport(host, session);
  const review = await host.reviewSessionImport(read);
  // The import holds at its stage, before its commit checks the session read for it at the switch.
  let finish!: () => void;
  let reached!: () => void;
  const gate = new Promise<void>((resolve) => (finish = resolve));
  const arrived = new Promise<void>((resolve) => (reached = resolve));
  const stage = at.kept.stage.bind(at.kept);
  context.mock.method(at.kept, "stage", async (...args: Parameters<typeof stage>) => {
    reached();
    await gate;
    await stage(...args);
  });
  const done = host.importSession(review).catch((error: unknown) => error);
  await arrived;
  assert.throws(
    () => host.discardSessionReview(read),
    /A review being imported cannot be discarded/,
  );
  finish();
  assert.equal(await done, undefined, "the import failed");
  assert.ok((await at.kept.session(SCOPE)) !== null, "the imported session is kept");
  // Settled, the review is the dialog's to let go of.
  host.discardSessionReview(read);
  const bridge = await host.bridge;
  await assert.rejects(
    bridge.client.request("transferCommit", { ticket: read.ticket }),
    /No session read for an import/,
  );
});
