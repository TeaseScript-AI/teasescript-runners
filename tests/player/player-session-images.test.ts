import "../helpers/player/animation-frames.js";
import assert from "node:assert/strict";
import baseTest, { before, type TestContext } from "node:test";
import { effectScope, nextTick, type Ref } from "vue";

import {
  submitPlayerRuntimeComposer as rawSubmitPlayerRuntimeComposer,
  observePlayerRuntimeTime as rawObservePlayerRuntimeTime,
  type PlayerRuntimeSession,
  type PlayerRuntimeSessionOptions,
} from "../../player/runtime/runtime-adapter.js";
import { sourceStart, type PlanStart } from "../helpers/prepared-plan.js";
import type { SectionSend } from "../../player/engine-bridge/client.js";
import type { PlayerBridge } from "../../player/runtime/player-bridge.js";
import {
  playerRuntimeForeground,
  playerRuntimeMedia,
  type PlayerSession,
} from "../../player/runtime/runtime-view.js";
import type { KeptSessionStore } from "../../player/persistence/kept-sessions.js";
import type { ScriptStorageProvider } from "../../player/persistence/script-storage.js";
import type { SerializableRuntimeValue } from "../../src/index.js";
import { type HeldValues, keptBeside } from "../helpers/player/kept-beside.js";
import { FakeMediaRepository } from "../helpers/player/media/fake-media-repository.js";
import { loadPlayerModule } from "../helpers/player-modules.js";
import { answerWith, type Intent } from "../helpers/player/player-input.js";
import { loadHostFacade, onHost } from "../helpers/player/host-sessions.js";
import { inProcessBackend } from "../helpers/player/worker-topology.js";
import { keptState } from "../helpers/player/state-values.js";
import { skipping } from "../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// The adapter's functions, also on the sessions the composables' host holds (`helpers/player/host-sessions.ts`).
const submitPlayerRuntimeComposer = onHost(rawSubmitPlayerRuntimeComposer);
const observePlayerRuntimeTime = onHost(rawObservePlayerRuntimeTime);

// Sessions play their script's generated build.

interface ImageHost {
  readonly session: Readonly<Ref<PlayerRuntimeSession | null>>;
  readonly notices: Readonly<
    Ref<
      readonly {
        readonly key: string;
        readonly message: string;
        readonly details?: string;
        readonly action?: { run(): void };
      }[]
    >
  >;
  dismissNotice(key: string): void;
  resolveAsset(path: string): string | null;
  readonly stageImage: Readonly<Ref<string | null>>;
  stageImageFailure(src: string | null): void;
  readonly images: {
    readonly camera: boolean;
    store(
      file: File,
      filters: { types: readonly string[] | null; mime: readonly string[] | null },
    ): Promise<{ readonly reference: string } | { readonly message: string }>;
    discard(reference: string): void;
  };
  /** The presented `askImage` request's steps: a chosen image becomes the preview, which "Use image" answers with. */
  readonly imageCapture: { choose(reference: string): boolean; answer(input: "button"): Intent };
  loadScriptStorage(): Promise<void>;
  scriptStorageOptions(): PlayerRuntimeSessionOptions;
  prepare(create: PlanStart): void;
  readonly bridge: Promise<PlayerBridge>;
  prepareScript(plan: string, create: PlanStart): Promise<void>;
  readonly activation: Readonly<Ref<"start" | "continue" | null>>;
  activate(): Promise<void>;
  update(session: PlayerRuntimeSession): void;
  readonly inputSection: unknown;
  readonly hostError: Readonly<Ref<string | null>>;
  prepareRestore(given: PlayerSession): void;
  setDebugMode(on: boolean): void;
  readonly stopped: Readonly<Ref<boolean>>;
}
let usePlayerSession: (options: {
  readonly bridge: Promise<PlayerBridge>;
  resolveAsset?: (path: string) => string | null;
  scriptStorage?: ScriptStorageProvider;
  capturedMedia?: { repository: FakeMediaRepository };
  keptSessions?: KeptSessionStore;
  decodeImage?: (data: Blob) => Promise<{ width: number; height: number }>;
  capabilities?: { readonly camera?: boolean };
}) => ImageHost;

// Load the real Vue composable through the existing build tool: its browser-source imports use Vite resolution.

/**
 * The session the composable shows, as the host's session it is: this file declares it as an adapter session for its
 * adapter calls, which reach the host through `onHost`.
 */
const shown = (host: { readonly session: Readonly<Ref<unknown>> }) => {
  // EVIDENCE: invariant: the composable's `session` holds the host's sessions (`PlayerSession`), whatever this file declares.
  return host.session.value as PlayerSession;
};
before(async () => {
  await loadHostFacade();
  const module: Record<string, unknown> = await loadPlayerModule(
    "player/vue/src/session/usePlayerSession.ts",
  );
  assert.equal(typeof module.usePlayerSession, "function");
  // EVIDENCE: validation: Vite loaded the real source module and the export is callable; this is its tested host API.
  usePlayerSession = module.usePlayerSession as typeof usePlayerSession;
});

// Audio elements the Playroom host created since the row's browser was set up (`stubBrowser`), so a test can make one
// fail to load or refuse to play.
interface FakeAudio extends EventTarget {
  src: string;
  duration: number;
  /** The source of each `play()` call, in order. */
  readonly plays: string[];
}
const audioElements: FakeAudio[] = [];
/** Whether `play()` is refused, as a browser that grants no audio refuses it. */
let refusingAudio = false;

// The browser surface the Playroom host touches without a camera; no Web Locks, so durable writes are not coordinated.
function stubBrowser(context: TestContext) {
  audioElements.length = 0;
  const values = {
    document: new EventTarget(),
    window: new EventTarget(),
    navigator: {},
    Audio: class extends EventTarget implements FakeAudio {
      constructor() {
        super();
        audioElements.push(this);
      }
      src = "";
      duration = Number.NaN;
      paused = true;
      ended = false;
      currentTime = 0;
      volume = 1;
      readonly plays: string[] = [];
      play = async () => {
        this.plays.push(this.src);
        if (refusingAudio) throw new DOMException("Refused", "NotAllowedError");
        this.paused = false;
      };
      pause() {
        this.paused = true;
      }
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

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
const anyImage = { types: null, mime: null };

async function until(condition: () => boolean, message: string) {
  const deadline = Date.now() + 2_000;
  while (!condition()) {
    assert.ok(Date.now() < deadline, message);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

async function chosen(host: ImageHost, name: string) {
  const stored = await host.images.store(new File([PNG], name), anyImage);
  assert.ok("reference" in stored, name);
  return stored.reference;
}

/** Makes a chosen image the request's preview and answers with it, as "Use image" does. */
async function answer(host: ImageHost, reference: string) {
  assert.ok(host.session.value);
  assert.equal(host.imageCapture.choose(reference), true);
  const result = await answerWith(host, host.imageCapture.answer("button"));
  assert.equal(result.outcome?.kind, "completed");
}

test("a chosen image is session media: kept durably only when saved, and released when the Playroom unmounts", async (context) => {
  stubBrowser(context);
  const entries = new Map<string, SerializableRuntimeValue>();
  const provider: HeldValues = {
    scope: "images",
    load: async () => [...entries].map(([key, value]) => ({ key, value })),
    write: async (key, value) =>
      void (value === null ? entries.delete(key) : entries.set(key, value)),
    replace: async (next) => {
      entries.clear();
      for (const { key, value } of next) entries.set(key, value);
    },
    clear: async () => entries.clear(),
  };
  const repository = new FakeMediaRepository();
  const scope = effectScope();
  const host = scope.run(() =>
    usePlayerSession({
      bridge: inProcessBackend(),
      scriptStorage: provider,
      keptSessions: keptBeside(provider),
      capturedMedia: { repository },
      decodeImage: async () => ({ width: 2, height: 2 }),
    }),
  );
  assert.ok(host);
  context.after(() => scope.stop());
  await host.loadScriptStorage();
  const create = await sourceStart(
    host.bridge,
    'let first = askImage("First")\nlet second = askImage("Second")\nsave second as "kept"\nexit',
    () => host.scriptStorageOptions(),
  );
  await host.prepareScript(create.plan, create);
  await host.activate();
  assert.equal(playerRuntimeForeground(host.session.value!)?.kind, "ask-image");

  // A file that is not an image is refused, and nothing is stored.
  const refused = await host.images.store(new File(["hello"], "notes.png"), anyImage);
  assert.ok("message" in refused);

  const first = await chosen(host, "first.png");
  assert.notEqual(host.resolveAsset(first), null, "the chosen image is session media");
  await answer(host, first);
  const second = await chosen(host, "second.png");
  await answer(host, second);
  await until(() => entries.has("kept"), "the ended session was not kept");

  // Only the saved image became durable, under the script's storage scope.
  assert.deepEqual([...entries], [["kept", second]]);
  assert.deepEqual(await repository.listReferences("images"), [second]);
  // Unmounting releases the session media; the saved image stays in durable storage.
  scope.stop();
  await until(() => host.resolveAsset(first) === null, "the session media was not released");
  assert.equal(host.resolveAsset(second), null);
  assert.deepEqual(await repository.listReferences("images"), [second]);
});

test("an image that never became the preview can be dropped, and Use image answers only with a stored image", async (context) => {
  stubBrowser(context);
  const scope = effectScope();
  const host = scope.run(() =>
    usePlayerSession({
      bridge: inProcessBackend(),
      decodeImage: async () => ({ width: 1, height: 1 }),
    }),
  );
  assert.ok(host);
  context.after(() => scope.stop());
  host.prepare(await sourceStart(host.bridge, "let pick = askImage()\nshowImage pick\nexit"));
  await host.activate();
  const reference = await chosen(host, "late.png");
  host.images.discard(reference);
  assert.equal(host.resolveAsset(reference), null);
  // The runtime admits only an image the store holds, also when a dropped one is offered as the preview.
  assert.equal(host.imageCapture.choose(reference), true);
  const result = await answerWith(host, host.imageCapture.answer("button"));
  assert.equal(result.outcome?.kind, "invalidPayload");
  assert.equal(playerRuntimeForeground(host.session.value!)?.kind, "ask-image");
});

test("each image request that allows only the camera is reported as a Playroom notice while it waits", async (context) => {
  stubBrowser(context);
  const scope = effectScope();
  const host = scope.run(() => usePlayerSession({ bridge: inProcessBackend() }));
  assert.ok(host);
  context.after(() => scope.stop());
  const keys = () => host.notices.value.map((notice) => notice.key);
  const cameraOnly =
    'timer async 2 s {\n  let late = askImage("Timer", allowFile: false)\n}\nlet pick = askImage(allowFile: false)\nexit';
  host.prepare(await sourceStart(host.bridge, cameraOnly));
  await host.activate();
  await until(() => keys().includes("image-needs-camera"), "the notice was not published");
  // A dismissal holds for its request, while the session goes on.
  host.dismissNotice("image-needs-camera");
  host.update({ ...host.session.value! });
  await nextTick();
  assert.equal(keys().includes("image-needs-camera"), false);
  // The timer's request that replaces it is another request, reported again.
  host.update(observePlayerRuntimeTime(host.session.value!, 2_000).session);
  await until(() => keys().includes("image-needs-camera"), "the timer's request was not reported");
  // So is the same request in a new run of the same story.
  host.dismissNotice("image-needs-camera");
  host.prepare(await sourceStart(host.bridge, cameraOnly));
  await host.activate();
  await until(
    () => keys().includes("image-needs-camera"),
    "the new run's request was not reported",
  );
  const message = () =>
    host.notices.value.find((notice) => notice.key === "image-needs-camera")?.message;
  assert.equal(message(), "This image request needs a camera, which can't be used here.");
  // A request the player may skip can still be answered, which the notice says.
  host.prepare(
    await sourceStart(host.bridge, "let pick = askImage(allowFile: false, allowSkip: true)\nexit"),
  );
  await host.activate();
  await until(
    () => message() === "The camera can't be used here. Choose Skip to answer without an image.",
    "the skippable request's notice does not name Skip",
  );
  // A new session without such a request withdraws it.
  host.prepare(await sourceStart(host.bridge, 'let pick = askImage("Add an image")\nexit'));
  await host.activate();
  await until(() => !keys().includes("image-needs-camera"), "the notice was not withdrawn");
});

test("a host's camera grant offers no camera to an image request where the browser cannot open one, and the request is reported", async (context) => {
  // As on a page served over plain HTTP outside this device: no `navigator.mediaDevices`.
  stubBrowser(context);
  const scope = effectScope();
  const host = scope.run(() =>
    usePlayerSession({ bridge: inProcessBackend(), capabilities: { camera: true } }),
  );
  assert.ok(host);
  context.after(() => scope.stop());
  assert.equal(host.images.camera, false);
  host.prepare(
    await sourceStart(host.bridge, "let pick = askImage(allowFile: false, allowSkip: true)\nexit"),
  );
  await host.activate();
  await until(
    () => host.notices.value.some((notice) => notice.key === "image-needs-camera"),
    "the camera-only request was not reported",
  );
});

test("audio that loaded and then fails while it plays is a 'could not be played' warning, and the script goes on", async (context) => {
  stubBrowser(context);
  const scope = effectScope();
  const host = scope.run(() =>
    usePlayerSession({
      bridge: inProcessBackend(),
      resolveAsset: (path) => (path === "sounds/chime.wav" ? `/files/${path}` : null),
      decodeImage: async () => ({ width: 1, height: 1 }),
    }),
  );
  assert.ok(host);
  context.after(() => scope.stop());
  host.prepare(await sourceStart(host.bridge, 'playAudio "sounds/chime.wav"\nsay "after"\nexit'));
  await host.activate();
  const chime = () => audioElements.find((element) => element.src.endsWith("sounds/chime.wav"));
  await until(() => chime() !== undefined, "the chime did not play");
  // The source loads, then its output fails during playback, as headless Firefox's audio sink does (#2113).
  Object.assign(chime()!, { duration: 10, currentTime: 0 });
  chime()!.dispatchEvent(new Event("loadedmetadata"));
  chime()!.dispatchEvent(new Event("error"));
  await until(
    () =>
      host.session.value?.transcriptEntries.some(
        (entry) => entry.kind === "message" && entry.text === "after",
      ) === true,
    "the blocking play did not end",
  );
  assert.deepEqual(
    host.notices.value.map((notice) => [notice.message, notice.details]),
    [
      [
        "A sound could not be played.",
        "sounds/chime.wav: could not be played (main.tease, line 1)",
      ],
    ],
  );
});

test("audio a Continue restores as loaded that then fails while it plays is also 'could not be played'", async (context) => {
  stubBrowser(context);
  const scope = effectScope();
  const host = scope.run(() =>
    usePlayerSession({
      bridge: inProcessBackend(),
      resolveAsset: (path) => (path === "sounds/chime.wav" ? `/files/${path}` : null),
      decodeImage: async () => ({ width: 1, height: 1 }),
    }),
  );
  assert.ok(host);
  context.after(() => scope.stop());
  host.prepare(await sourceStart(host.bridge, 'playAudio "sounds/chime.wav"\nsay "after"\nexit'));
  await host.activate();
  const chime = () => audioElements.findLast((element) => element.src.endsWith("sounds/chime.wav"));
  await until(() => chime() !== undefined, "the chime did not play");
  Object.assign(chime()!, { duration: 10, currentTime: 0 });
  chime()!.dispatchEvent(new Event("loadedmetadata"));
  const loaded = () => playerRuntimeMedia(host.session.value!.state).media[0]?.loaded === true;
  await until(loaded, "the chime's load did not show");
  // A Continue restores the session with the chime already loaded: its new element reports no load of its own.
  host.prepareRestore(shown(host));
  await host.activate();
  await until(
    () => chime()?.src.endsWith("sounds/chime.wav") === true && loaded(),
    "the restored chime did not play",
  );
  Object.assign(chime()!, { duration: 10, currentTime: 0 });
  chime()!.dispatchEvent(new Event("loadedmetadata"));
  chime()!.dispatchEvent(new Event("error"));
  await until(
    () =>
      host.session.value?.transcriptEntries.some(
        (entry) => entry.kind === "message" && entry.text === "after",
      ) === true,
    "the restored blocking play did not end",
  );
  assert.deepEqual(
    host.notices.value.map((notice) => [notice.message, notice.details]),
    [
      [
        "A sound could not be played.",
        "sounds/chime.wav: could not be played (main.tease, line 1)",
      ],
    ],
  );
});

test("media the script refers to but the Playroom cannot use is a warning, once per session and path", async (context) => {
  stubBrowser(context);
  const packageFiles = new Set(["sounds/broken.wav", "videos/intro.mp4"]);
  const scope = effectScope();
  const host = scope.run(() =>
    usePlayerSession({
      bridge: inProcessBackend(),
      resolveAsset: (path) => (packageFiles.has(path) ? `/files/${path}` : null),
      decodeImage: async () => ({ width: 1, height: 1 }),
    }),
  );
  assert.ok(host);
  context.after(() => scope.stop());
  const messages = () =>
    host.notices.value.map((notice) => `${notice.message} ${notice.details}`).sort();
  const script = [
    'showImage "images/missing.png"',
    'playAudio async "sounds/missing.wav"',
    'playAudio async "sounds/broken.wav"',
    'playVideo async "videos/intro.mp4"',
    'playVideo async "videos/missing.mp4"',
    "let first = askImage()",
    "showImage first",
    "let second = askImage()",
    'showImage "images/missing.png"',
    "let third = askImage()",
    "exit",
  ].join("\n");
  host.prepare(await sourceStart(host.bridge, script));
  await host.activate();
  // An async play waits for its load: the missing sound is reported while the run waits for the next one.
  await until(() => messages().length === 2, "the missing image and sound were not reported");
  // The missing sound's load report goes over the bridge (the media ops) before the script plays the next one.
  const broken = () => audioElements.find((element) => element.src.endsWith("sounds/broken.wav"));
  await until(() => broken() !== undefined, "the broken sound did not play");
  broken()!.dispatchEvent(new Event("error"));
  // The video that exists is not reported: the Playroom cannot play video yet.
  await until(
    () => messages().length === 4,
    "the failed sound and missing video were not reported",
  );
  assert.deepEqual(messages(), [
    "A sound could not be played. sounds/broken.wav: could not be loaded (main.tease, line 3)",
    "A sound could not be played. sounds/missing.wav: not found (main.tease, line 2)",
    "A video could not be played. videos/missing.mp4: not found (main.tease, line 5)",
    "An image could not be shown. images/missing.png: not found",
  ]);
  assert.equal(playerRuntimeForeground(host.session.value!)?.kind, "ask-image");
  for (const notice of host.notices.value) host.dismissNotice(notice.key);

  // A captured image is no package file, so neither showing it nor a failure to load it is reported.
  const photo = await chosen(host, "photo.png");
  await answer(host, photo);
  await nextTick();
  assert.equal(keptState(host.session.value!).state.stageImage, photo);
  assert.equal(host.stageImage.value, photo);
  const shownPhoto = host.resolveAsset(photo);
  assert.ok(shownPhoto !== null, "the photo has no URL");
  host.stageImageFailure(shownPhoto);
  // The same missing image shown again in this session is not reported again.
  await answer(host, await chosen(host, "other.png"));
  await nextTick();
  assert.equal(keptState(host.session.value!).state.stageImage, "images/missing.png");
  assert.deepEqual(messages(), []);

  // A new session reports it again.
  host.prepare(await sourceStart(host.bridge, script));
  await host.activate();
  await until(() => messages().length === 2, "the new session did not report the missing media");
});

test("a speaker's avatar that is no package file is a warning when a message first shows it, also after input", async (context) => {
  stubBrowser(context);
  const scope = effectScope();
  const host = scope.run(() =>
    usePlayerSession({
      bridge: inProcessBackend(),
      resolveAsset: (path) => (path === "avatars/guide.png" ? `/files/${path}` : null),
    }),
  );
  assert.ok(host);
  context.after(() => scope.stop());
  const messages = () => host.notices.value.map((notice) => [notice.message, notice.details]);
  const answer = () => {
    host.update(submitPlayerRuntimeComposer(host.session.value!, "go")!.session);
    return nextTick();
  };
  const script = [
    'speaker guide {\n  displayName: "Guide"\n  avatar: "avatars/guide.png"\n}',
    'speaker helper {\n  displayName: "Helper"\n  avatar: "avatars/missing.png"\n}',
    'say as guide "Hello", instant',
    'let first = askText "Next?"',
    // The speaker the session adds after input, and an avatar changed after input.
    'say as helper "After", instant',
    'say as helper "Again", instant',
    'let second = askText "Next?"',
    'guide.avatar = "avatars/changed.png"',
    'say as guide "Changed", instant',
    'let third = askText "Done?"',
    "exit",
  ].join("\n");
  host.prepare(await sourceStart(host.bridge, script));
  await host.activate();
  await nextTick();
  assert.deepEqual(messages(), []);
  await answer();
  assert.deepEqual(messages(), [
    ["An image could not be shown.", "avatars/missing.png: not found"],
  ]);
  await answer();
  assert.deepEqual(messages(), [
    ["An image could not be shown.", "avatars/missing.png: not found"],
    ["An image could not be shown.", "avatars/changed.png: not found"],
  ]);
});

test("a package image the Stage cannot load is reported while the Stage shows it", async (context) => {
  stubBrowser(context);
  const scope = effectScope();
  const host = scope.run(() =>
    usePlayerSession({ bridge: inProcessBackend(), resolveAsset: (path) => `/files/${path}` }),
  );
  assert.ok(host);
  context.after(() => scope.stop());
  const script = 'showImage "images/corrupt.png"\nlet pick = askImage()\nexit';
  host.prepare(await sourceStart(host.bridge, script));
  await host.activate();
  // A late failure of an image the Stage no longer shows is not reported.
  host.stageImageFailure("/files/images/replaced.png");
  assert.equal(host.notices.value.length, 0);
  host.stageImageFailure("/files/images/corrupt.png");
  host.stageImageFailure("/files/images/corrupt.png");
  assert.deepEqual(
    host.notices.value.map((notice) => [notice.key, notice.message, notice.details]),
    [
      [
        "unusable-media:images/corrupt.png",
        "An image could not be shown.",
        "images/corrupt.png: could not be loaded",
      ],
    ],
  );
  // A new session showing it on the same Stage gets no new browser error, but is reported again.
  host.dismissNotice("unusable-media:images/corrupt.png");
  host.prepare(await sourceStart(host.bridge, script));
  await host.activate();
  await nextTick();
  assert.deepEqual(
    host.notices.value.map((notice) => [notice.message, notice.details]),
    [["An image could not be shown.", "images/corrupt.png: could not be loaded"]],
  );
  // Once the Stage shows another source, such as a development override, the failure no longer describes it.
  host.dismissNotice("unusable-media:images/corrupt.png");
  host.stageImageFailure(null);
  host.prepare(await sourceStart(host.bridge, script));
  await host.activate();
  await nextTick();
  assert.equal(host.notices.value.length, 0);
});

// Activation ownership: Debug mode's change acts for the activation that showed its session. A Continue keeps
// the session's lineage, so a change whose failure arrives after a Continue began must not stop that Continue.
test("a Debug mode change whose failure arrives after a Continue of the same lineage began stops nothing of it", async (context) => {
  stubBrowser(context);
  const scope = effectScope();
  const host = scope.run(() => usePlayerSession({ bridge: inProcessBackend() }))!;
  context.after(() => scope.stop());
  const bridge = await host.bridge;
  const facade: Record<string, unknown> = await loadPlayerModule(
    "tests/helpers/bridge/in-process.ts",
  );
  // EVIDENCE: validation: the bundle's facades, which the assertions below call.
  const { heldRuns } = facade as { heldRuns: (bridge: PlayerBridge) => number[] };
  host.prepare(await sourceStart(host.bridge, 'let old = askText "Old"\nexit'));
  await host.activate();
  const request = bridge.client.request.bind(bridge.client);
  let open!: () => void;
  const gate = new Promise<void>((resolve) => (open = resolve));
  const held = { completed: false };
  const posted: string[] = [];
  context.mock.method(bridge.client, "request", (...args: Parameters<typeof request>) => {
    posted.push(args[0]);
    return request(...args);
  });
  // Debug mode goes in a section of the session's queue (`debugModeTransition`).
  const section = bridge.client.section.bind(bridge.client);
  context.mock.method(
    bridge.client,
    "section",
    (...[session, ticket, body]: Parameters<typeof section>) =>
      section(session, ticket, (send) => {
        // EVIDENCE: fixture: the wrapper forwards each call to the section's own `send` unchanged.
        const sends = ((...call: Parameters<SectionSend>) => {
          posted.push(call[0]);
          const answered = send(...call);
          if (call[0] !== "setDebugMode" || held.completed) return answered;
          // The host ran the change; its failure reaches the page only once the Continue began.
          return answered.then(async () => {
            held.completed = true;
            await gate;
            throw new TypeError("The Debug mode change failed.");
          });
        }) as SectionSend;
        return body(sends);
      }),
  );
  const identityOf = (session: unknown) => {
    // EVIDENCE: fixture: a host session's publication carries its diagnostic identity and lineage.
    return session as {
      readonly diagnostic: { readonly run: number };
      readonly lineage: string;
    } | null;
  };
  const predecessor = identityOf(host.session.value);
  host.setDebugMode(true);
  await until(() => held.completed, "the host ran the Debug mode change");
  host.prepareRestore(shown(host));
  // The Continue begins at the click and takes its turn in the session's queue after the change: the failure arrives
  // while it waits.
  const continuing = host.activate();
  await new Promise((resolve) => setTimeout(resolve, 0));
  const from = posted.length;
  open();
  await continuing;
  const successor = identityOf(host.session.value);
  const state = JSON.stringify(host.session.value?.state);
  await new Promise((resolve) => setTimeout(resolve, 10));
  const observed = {
    runs: [predecessor?.diagnostic.run, successor?.diagnostic.run],
    sameLineage: predecessor?.lineage === successor?.lineage,
    error: host.hostError.value,
    stopped: host.stopped.value,
    captures: posted.slice(from).filter((op) => op === "captureRecording").length,
    sameState: JSON.stringify(host.session.value?.state) === state,
  };
  scope.stop();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(
    { observed, runs: heldRuns(bridge) },
    {
      observed: {
        runs: [1, 2],
        sameLineage: true,
        error: null,
        stopped: false,
        captures: 0,
        sameState: true,
      },
      runs: [],
    },
  );
});

test("the blocked-audio notice's action retries the refused audio, with the source it was refused with, before it returns", async (context) => {
  stubBrowser(context);
  refusingAudio = true;
  context.after(() => (refusingAudio = false));
  const scope = effectScope();
  const host = scope.run(() =>
    usePlayerSession({
      bridge: inProcessBackend(),
      resolveAsset: (path) => `/files/${path}`,
      decodeImage: async () => ({ width: 1, height: 1 }),
    }),
  );
  assert.ok(host);
  context.after(() => scope.stop());
  host.prepare(await sourceStart(host.bridge, 'playAudio "sounds/bell.wav"\nexit'));
  await host.activate();
  const bell = () => audioElements.find((element) => element.src === "/files/sounds/bell.wav");
  await until(() => bell() !== undefined, "the audio was not given its source");
  const element = bell()!;
  element.duration = 10;
  element.dispatchEvent(new Event("loadedmetadata"));
  const blocked = () => host.notices.value.find((notice) => notice.key === "audio-blocked");
  await until(() => blocked() !== undefined, "the refused audio was not reported");
  const refusedWith = element.plays.at(-1);
  const plays = element.plays.length;
  refusingAudio = false;
  // The notice's own action, as the player's click on "Enable audio" runs it; its retry must not wait for later work.
  blocked()!.action!.run();
  assert.equal(
    element.plays.length,
    plays + 1,
    "the action retried the refused audio before it returned",
  );
  assert.equal(element.plays.at(-1), refusedWith, "with the source it was refused with");
  await until(() => blocked() === undefined, "the notice stayed after the retry played");
});
