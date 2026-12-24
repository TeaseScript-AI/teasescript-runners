import assert from "node:assert/strict";
import baseTest, { before, type TestContext } from "node:test";
import { effectScope, nextTick, watch, type Ref } from "vue";

import type * as InProcess from "../helpers/bridge/in-process.js";
import { servedBuild } from "../helpers/player/build-registry.js";
import type * as RuntimeView from "../../player/runtime/runtime-view.js";
import type {
  PlayerRuntimeSession,
  PlayerRuntimeSessionOptions,
} from "../../player/runtime/runtime-adapter.js";
import type { ScriptStorageProvider } from "../../player/persistence/script-storage.js";
import type { SerializableRuntimeValue } from "../../src/index.js";
import { FakeMediaRepository } from "../helpers/player/media/fake-media-repository.js";
import { published } from "../helpers/debug-readers.js";
import { loadPlayerModule } from "../helpers/player-modules.js";
import { answerWith, type Intent } from "../helpers/player/player-input.js";
import { loadHostFacade } from "../helpers/player/host-sessions.js";
import { sourceStart, type PlanStart } from "../helpers/prepared-plan.js";
import type { PlayerBridge } from "../../player/runtime/player-bridge.js";
import { inProcessBackend } from "../helpers/player/worker-topology.js";
import { skipping } from "../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// A Playroom error stops the session where it stands (docs/ui/playroom-ui/START-RESUME-AND-END-A-SESSION.md
// "Session end and failure"). Input and the work that
// continues it take their session from `observe()`, which gives none once stopped; these include continuations that
// were under way when the error came.
interface StopHost {
  readonly bridge: Promise<PlayerBridge>;
  readonly session: Readonly<Ref<PlayerRuntimeSession | null>>;
  readonly hostError: Readonly<Ref<string | null>>;
  readonly stopped: Readonly<Ref<boolean>>;
  readonly permanentButtons: Readonly<Ref<readonly { readonly buttonId: number }[]>>;
  readonly imageCapture: {
    readonly view: Readonly<Ref<{ readonly phase: string; readonly ready: boolean } | null>>;
    openCamera(): void;
    takePhoto(): Promise<void>;
    answer(input: "button"): Intent;
  };
  reportHostError(error: unknown): void;
  observe(): Promise<PlayerRuntimeSession | null>;
  demandCallView(): { release(): void };
  pressPermanentButton(buttonId: number): Promise<void>;
  editSavedData(edit: {
    readonly key: string;
    readonly value: SerializableRuntimeValue;
    readonly expected: SerializableRuntimeValue | undefined;
  }): Promise<{ readonly kind: string; readonly live?: boolean }>;
  loadScriptStorage(): Promise<void>;
  scriptStorageOptions(): PlayerRuntimeSessionOptions;
  prepare(create: PlanStart): void;
  activate(): Promise<void>;
  update(session: PlayerRuntimeSession): void;
  resolveAsset(path: string): string | null;
  readonly inputSection: unknown;
}
let usePlayerSession: (options: {
  readonly bridge: Promise<PlayerBridge>;
  scriptStorage?: ScriptStorageProvider;
  capturedMedia?: { repository: FakeMediaRepository };
  capabilities: { camera: boolean };
}) => StopHost;
let useDevelopmentTime: (
  player: StopHost,
  initial: { readonly autoSkip: boolean },
  log: (text: string) => void,
) => { advanceBy(milliseconds: number): Promise<void> };
let view: typeof RuntimeView;

// Load the real Vue composables through the existing build tool: their browser-source imports use Vite resolution.
before(async () => {
  await loadHostFacade();
  const session: Record<string, unknown> = await loadPlayerModule(
    "player/vue/src/session/usePlayerSession.ts",
  );
  const time: Record<string, unknown> = await loadPlayerModule(
    "player/vue/src/debug/useDevelopmentTime.ts",
  );
  const viewModule: Record<string, unknown> = await loadPlayerModule(
    "player/runtime/runtime-view.ts",
  );
  assert.equal(typeof session.usePlayerSession, "function");
  assert.equal(typeof time.useDevelopmentTime, "function");
  // EVIDENCE: validation: Vite loaded the real source modules and each export is callable; these are their host APIs.
  usePlayerSession = session.usePlayerSession as typeof usePlayerSession;
  // EVIDENCE: validation: checked as a function above.
  useDevelopmentTime = time.useDevelopmentTime as typeof useDevelopmentTime;
  assert.equal(typeof viewModule.playerRuntimeForeground, "function");
  // EVIDENCE: validation: the source module the compiled one is built from; checked by one export above.
  view = viewModule as typeof view;
});

class FakeTrack extends EventTarget {
  readonly kind = "video";
  readonly label = "fake camera";
  readyState: "live" | "ended" = "live";
  stop() {
    this.readyState = "ended";
  }
  getSettings() {
    return { deviceId: "fake camera" };
  }
}
class FakeCanvas {
  constructor(
    readonly width = 1,
    readonly height = 1,
  ) {}
  getContext() {
    return {
      drawImage() {},
      getImageData: () => ({ data: new Uint8ClampedArray(this.width * this.height * 4) }),
      putImageData() {},
    };
  }
  async convertToBlob() {
    return new Blob([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])], { type: "image/png" });
  }
}

// The browser surface the session, its camera, and a photo capture use; the camera opens at once. The error each test
// reports is logged as the Playroom logs it, which the test does not show.
function stubBrowser(context: TestContext) {
  const document = Object.assign(new EventTarget(), {
    createElement: (kind: string) =>
      kind === "video"
        ? { readyState: 2, videoWidth: 2, videoHeight: 2, play: async () => {}, pause() {} }
        : new FakeCanvas(),
  });
  const values = {
    document,
    window: new EventTarget(),
    navigator: {
      mediaDevices: Object.assign(new EventTarget(), {
        getUserMedia: async () => {
          const track = new FakeTrack();
          return { getTracks: () => [track] };
        },
      }),
    },
    MediaStream: class {
      constructor(readonly tracks: unknown) {}
    },
    HTMLMediaElement: { HAVE_CURRENT_DATA: 2 },
    ImageData: class {
      constructor(
        readonly data: Uint8ClampedArray,
        readonly width: number,
        readonly height: number,
      ) {}
    },
    OffscreenCanvas: FakeCanvas,
    Audio: class {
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
  context.mock.method(console, "error", () => {});
}

function mount<T>(context: TestContext, create: () => T): T {
  const scope = effectScope();
  const made = scope.run(create);
  assert.ok(made);
  context.after(() => scope.stop());
  return made;
}

const settle = (milliseconds = 50) => new Promise((resolve) => setTimeout(resolve, milliseconds));
const said = (host: StopHost) => host.session.value?.transcriptEntries.map((entry) => entry.text);

test("a Playroom error stops the session where it stands, and late writes do not continue it", async (context) => {
  stubBrowser(context);
  let finishWrite!: () => void;
  const provider: ScriptStorageProvider = {
    scope: "test",
    load: async () => [],
    write: () => new Promise<void>((resolve) => (finishWrite = resolve)),
    replace: async () => {},
    clear: async () => {},
  };
  const host = mount(context, () =>
    usePlayerSession({
      bridge: inProcessBackend(),
      scriptStorage: provider,
      capabilities: { camera: false },
    }),
  );
  await host.loadScriptStorage();
  host.prepare(
    await sourceStart(
      host.bridge,
      'say "first", instant\nwait 0.1 s\nsave 1 as "count"\nsay "second", instant\nexit',
      () => ({ persistentScriptStorage: true }),
    ),
  );
  await host.activate();
  assert.deepEqual(said(host), ["first"]);
  host.reportHostError(new TypeError("A component failed."));
  assert.equal(host.hostError.value, "TypeError");
  assert.equal(host.stopped.value, true);
  // The wait ends and its save would be written, but nothing of the stopped session runs, and input takes none.
  await settle(250);
  assert.deepEqual(said(host), ["first"]);
  assert.equal(host.session.value?.state.status, "waiting");
  assert.equal(await host.observe(), null);

  // A save written before the stop does not continue the session when it settles.
  host.prepare(
    await sourceStart(host.bridge, 'save 1 as "count"\nsay "saved", instant\nexit', () => ({
      persistentScriptStorage: true,
    })),
  );
  await host.activate();
  assert.equal(host.stopped.value, false, "a new Start runs again");
  assert.ok(host.session.value && view.pendingPlayerRuntimeStorageWrite(host.session.value.state));
  host.reportHostError(new TypeError("A component failed."));
  finishWrite();
  await settle();
  assert.deepEqual(said(host), []);
  assert.ok(host.session.value && view.pendingPlayerRuntimeStorageWrite(host.session.value.state));
});

// A failure capture the host refuses (`useFailureRecording.ts`, `captureRecording`), as it refuses one of a session it
// no longer holds: the page settles the refusal, so the stop shows the stopped session and the original error, and the
// refusal adds no report.
test("a Playroom error stop whose failure capture the host refuses shows the stopped session and its error, and reports only that error", async (context) => {
  stubBrowser(context);
  const reported: unknown[] = [];
  const write = console.error.bind(console);
  context.mock.method(console, "error", (...args: unknown[]) => {
    if (args[0] === "[playroom] host error") reported.push(args[1]);
    else write(...args);
  });
  const failed = new TypeError("A component failed.");
  const host = mount(context, () =>
    usePlayerSession({ bridge: inProcessBackend(), capabilities: { camera: false } }),
  );
  const bridge = await host.bridge;
  const request = bridge.client.request.bind(bridge.client);
  const captures: string[] = [];
  const refusal = new Error("The host holds no such session.");
  refusal.name = "SessionGoneError";
  context.mock.method(bridge.client, "request", (...args: Parameters<typeof request>) => {
    if (args[0] !== "captureRecording") return request(...args);
    captures.push(args[0]);
    return Promise.reject(refusal);
  });
  host.prepare(
    await sourceStart(host.bridge, 'say "first", instant\nlet name = askText "Name?"\nexit'),
  );
  await host.activate();
  host.reportHostError(failed);
  await settle();
  assert.deepEqual(
    {
      error: host.hostError.value,
      stopped: host.stopped.value,
      said: said(host),
      status: host.session.value?.state.status,
      reported,
      captures,
    },
    {
      error: "TypeError",
      stopped: true,
      said: ["first", "Name?"],
      status: "waiting",
      reported: [failed],
      captures: ["captureRecording"],
    },
  );
});

test("the shown session's calls are asked for once while demands stand, ended at the last release and at the Playroom's disposal", async (context) => {
  stubBrowser(context);
  const scope = effectScope();
  context.after(() => scope.stop());
  const host = scope.run(() =>
    usePlayerSession({
      bridge: inProcessBackend(),
      scriptStorage: {
        scope: "test",
        load: async () => [],
        write: async () => {},
        replace: async () => {},
        clear: async () => {},
      },
      capabilities: { camera: false },
    }),
  )!;
  await host.loadScriptStorage();
  host.prepare(
    await sourceStart(
      host.bridge,
      'function inner {\n  wait 5 s\n}\ninner()\nsay "after", instant\nexit',
    ),
  );
  await host.activate();
  const shown = () => published(host.session.value);
  const tip = shown();
  const bridge = tip.connection;
  const sent: boolean[] = [];
  const viewCalls = bridge.viewCalls.bind(bridge);
  bridge.viewCalls = (session, on) => {
    assert.equal(session.lineage, tip.lineage);
    sent.push(on);
    return viewCalls(session, on);
  };
  // A demand released while its request is in flight: the end follows the start, and no call view stays.
  host.demandCallView().release();
  await settle();
  assert.deepEqual(sent.splice(0), [true, false]);
  assert.equal(shown().callView, null);
  // A second demand asks for nothing more; the calls show until the last one is released, once.
  const demand = host.demandCallView();
  const second = host.demandCallView();
  await settle();
  assert.deepEqual(sent.splice(0), [true]);
  assert.notEqual(shown().callView, null);
  second.release();
  await settle();
  assert.deepEqual(sent, [], "a demand still stands");
  demand.release();
  demand.release();
  await settle();
  assert.deepEqual(sent.splice(0), [false]);
  assert.equal(shown().callView, null);
  // The Playroom's disposal ends a demand still standing.
  host.demandCallView();
  await settle();
  assert.deepEqual(sent.splice(0), [true]);
  scope.stop();
  assert.deepEqual(sent, [false]);
});

test("a session a Playroom error stopped shows its calls without a demand, which asks the stopped session nothing", async (context) => {
  stubBrowser(context);
  const host = mount(context, () =>
    usePlayerSession({
      bridge: inProcessBackend(),
      scriptStorage: {
        scope: "test",
        load: async () => [],
        write: async () => {},
        replace: async () => {},
        clear: async () => {},
      },
      capabilities: { camera: false },
    }),
  );
  await host.loadScriptStorage();
  host.prepare(
    await sourceStart(
      host.bridge,
      'function inner {\n  wait 5 s\n}\ninner()\nsay "after", instant\nexit',
    ),
  );
  await host.activate();
  const shown = () => published(host.session.value);
  assert.equal(shown().callView, null, "nothing asked for the calls");
  const bridge = shown().connection;
  let asked = 0;
  const viewCalls = bridge.viewCalls.bind(bridge);
  bridge.viewCalls = (session, on) => {
    asked += 1;
    return viewCalls(session, on);
  };
  const before = shown();
  host.reportHostError(new TypeError("A component failed."));
  await settle();
  // The stop's acknowledgement froze the session with its calls; what it shows is unchanged.
  const stopped = shown();
  assert.equal(stopped.revision, before.revision);
  assert.deepEqual(stopped.state, before.state);
  assert.deepEqual(
    view.playerRuntimeCalls(stopped)?.map((call) => call.name),
    ["inner"],
  );
  // Debug's Now view, opened only now, asks the stopped session for nothing.
  const demand = host.demandCallView();
  await settle();
  demand.release();
  await settle();
  assert.equal(asked, 0);
});

test("a save that settles while the stop waits for its acknowledgement is not issued again when the stop shows", async (context) => {
  stubBrowser(context);
  const module = await loadPlayerModule("tests/helpers/bridge/in-process.ts");
  // EVIDENCE: validation: Vite loaded the real source module; this is its backend factory.
  const make = module["createInProcessBackend"] as typeof InProcess.createInProcessBackend;
  const bridge = make(
    { commit: null, dirty: null, mode: null, appVersion: null },
    // The stop's acknowledgement arrives late, as from a Worker.
    { delayMs: 200, stopAsWorker: true, packageBuild: servedBuild },
  );
  context.after(() => bridge.client.terminate());
  let finishWrite!: () => void;
  let writes = 0;
  const options = {
    bridge: Promise.resolve(bridge),
    capabilities: { camera: false },
    scriptStorage: {
      scope: "review",
      load: async () => [],
      replace: async () => {},
      clear: async () => {},
      write: () => {
        writes += 1;
        return new Promise<void>((resolve) => {
          finishWrite = resolve;
        });
      },
    },
  };
  const host = mount(context, () => usePlayerSession(options));
  await host.loadScriptStorage();
  host.prepare(
    await sourceStart(host.bridge, 'save 1 as "count"\nsay "after", instant\nexit', () => ({
      persistentScriptStorage: true,
    })),
  );
  await host.activate();
  assert.equal(writes, 1);
  const before = published(host.session.value);
  host.reportHostError(new TypeError("A component failed."));
  assert.equal(host.stopped.value, true);
  assert.equal(bridge.frozen(before), false);
  finishWrite();
  await settle(40);
  assert.equal(writes, 1);
  await settle(250);
  assert.equal(bridge.frozen(before), true);
  const after = published(host.session.value);
  assert.equal(after.revision, before.revision);
  assert.deepEqual(after.state, before.state);
  assert.equal(writes, 1, "the stop's final publication repeats no provider write");
});

test("input admitted just before a Playroom error does not run after it", async (context) => {
  stubBrowser(context);
  const host = mount(context, () =>
    usePlayerSession({ bridge: inProcessBackend(), capabilities: { camera: false } }),
  );
  host.prepare(
    await sourceStart(
      host.bridge,
      'showPermanentButton "Help" {\n  say "pressed", instant\n}\nshowButton "Done"\nexit',
    ),
  );
  await host.activate();
  const [button] = host.permanentButtons.value;
  assert.ok(button);
  // The press waits for its input to go ahead, and the error comes meanwhile.
  const pressing = host.pressPermanentButton(button.buttonId);
  host.reportHostError(new TypeError("A component failed."));
  await pressing;
  await settle();
  assert.deepEqual(said(host), []);
});

test("an observation whose publish causes a Playroom error admits neither the input nor a jump", async (context) => {
  stubBrowser(context);
  const { host, time } = mount(context, () => {
    const host = usePlayerSession({ bridge: inProcessBackend(), capabilities: { camera: false } });
    return { host, time: useDevelopmentTime(host, { autoSkip: false }, () => {}) };
  });
  // A component that fails while it renders the observed session, as Vue reports it to the Playroom at once.
  let failing = false;
  mount(context, () =>
    watch(
      host.session,
      () => {
        if (!failing) return;
        failing = false;
        host.reportHostError(new TypeError("A component failed."));
      },
      { flush: "sync" },
    ),
  );
  host.prepare(
    await sourceStart(
      host.bridge,
      'showPermanentButton "Help" {\n  say "pressed", instant\n}\nwait 5 s\nsay "waited", instant\nshowButton "Done"\nexit',
    ),
  );
  await host.activate();
  const [button] = host.permanentButtons.value;
  assert.ok(button);
  // Time passes, so the press's observation publishes a session.
  await settle(5);
  failing = true;
  await host.pressPermanentButton(button.buttonId);
  assert.equal(host.stopped.value, true);
  await settle();
  assert.deepEqual(said(host), []);

  host.prepare(
    await sourceStart(host.bridge, 'wait 5 s\nsay "waited", instant\nshowButton "Done"\nexit'),
  );
  await host.activate();
  await settle(5);
  failing = true;
  await time.advanceBy(10_000);
  assert.equal(host.stopped.value, true);
  assert.deepEqual(said(host), []);
  assert.ok(host.session.value!.state.observedSessionTimeMs < 5000);
});

test("a photo used in the same task as a Playroom error does not answer", async (context) => {
  stubBrowser(context);
  const host = mount(context, () =>
    usePlayerSession({ bridge: inProcessBackend(), capabilities: { camera: false } }),
  );
  host.prepare(
    await sourceStart(
      host.bridge,
      'let photo = askImage("Photo")\nsay "after photo", instant\nshowButton "Done"\nexit',
    ),
  );
  await host.activate();
  host.imageCapture.openCamera();
  await settle();
  assert.equal(host.imageCapture.view.value?.phase, "live");
  await host.imageCapture.takePhoto();
  assert.equal(host.imageCapture.view.value?.ready, true);
  host.reportHostError(new TypeError("A component failed."));
  const stopped = host.session.value;
  assert.equal((await answerWith(host, host.imageCapture.answer("button"))).kind, "retired");
  await nextTick();
  assert.equal(host.session.value, stopped);
  assert.equal(host.imageCapture.view.value, null, "the stopped request's steps close");
  assert.deepEqual(said(host), ["Photo"]);
});

test("a jump waiting for a save ends when a Playroom error stops the session", async (context) => {
  stubBrowser(context);
  let finishSave!: () => void;
  const provider: ScriptStorageProvider = {
    scope: "test",
    load: async () => [],
    write: () => new Promise<void>((resolve) => (finishSave = resolve)),
    replace: async () => {},
    clear: async () => {},
  };
  const host = mount(context, () =>
    usePlayerSession({
      bridge: inProcessBackend(),
      scriptStorage: provider,
      capabilities: { camera: false },
    }),
  );
  const time = mount(context, () => useDevelopmentTime(host, { autoSkip: false }, () => {}));
  await host.loadScriptStorage();
  host.prepare(
    await sourceStart(
      host.bridge,
      'wait 5 s\nsave 1 as "count"\nsay "after save", instant\nshowButton "Done"\nexit',
      () => ({ persistentScriptStorage: true }),
    ),
  );
  await host.activate();
  let ended = false;
  const jumping = time.advanceBy(10_000).then(() => (ended = true));
  await settle();
  assert.equal(typeof finishSave, "function");
  assert.equal(ended, false, "the jump waits for the save");
  host.reportHostError(new TypeError("A component failed."));
  await settle();
  assert.equal(ended, true);
  await jumping;
  finishSave();
  await settle();
  assert.deepEqual(said(host), []);
  assert.equal(host.session.value?.state.observedSessionTimeMs, 5000);
});

test("after a Playroom error, a Debug edit does not wait for the dropped save, which is not issued again", async (context) => {
  stubBrowser(context);
  const stored = new Map<string, SerializableRuntimeValue>();
  const writes: [string, SerializableRuntimeValue][] = [];
  let finishScriptSave!: () => void;
  const provider: ScriptStorageProvider = {
    scope: "test",
    load: async () => [...stored].map(([key, value]) => ({ key, value })),
    write: (key, value) => {
      writes.push([key, value]);
      const store = () => void stored.set(key, value);
      // The script's own save settles only when the test says so; the edit's at once.
      if (writes.length > 1) return Promise.resolve(store());
      return new Promise<void>((resolve) => (finishScriptSave = () => resolve(store())));
    },
    replace: async () => {},
    clear: async () => {},
  };
  const host = mount(context, () =>
    usePlayerSession({
      bridge: inProcessBackend(),
      scriptStorage: provider,
      capabilities: { camera: false },
    }),
  );
  await host.loadScriptStorage();
  host.prepare(
    await sourceStart(host.bridge, 'save 1 as "count"\nsay "after save", instant\nexit', () => ({
      persistentScriptStorage: true,
    })),
  );
  await host.activate();
  assert.deepEqual(writes, [["count", 1]]);
  host.reportHostError(new TypeError("A component failed."));
  finishScriptSave();
  await settle();
  assert.deepEqual(await host.editSavedData({ key: "count", value: 42, expected: 1 }), {
    kind: "saved",
    live: false,
  });
  assert.deepEqual(writes, [
    ["count", 1],
    ["count", 42],
  ]);
  assert.equal(stored.get("count"), 42);
});

test("a failed state the session cannot export still names its failure, as the error dialog reads it", async (context) => {
  stubBrowser(context);
  const host = mount(context, () =>
    usePlayerSession({ bridge: inProcessBackend(), capabilities: { camera: false } }),
  );
  // V8 cannot enumerate the keys of a list of about 134 million elements, so a state that holds one cannot be exported;
  // a list of 1,500 stands for it.
  const ownKeys = Reflect.ownKeys;
  context.mock.method(Reflect, "ownKeys", (target: Parameters<typeof Reflect.ownKeys>[0]) => {
    if (Array.isArray(target) && target.length > 1_000)
      throw new RangeError("Too many properties to enumerate");
    return ownKeys(target);
  });
  host.prepare(
    await sourceStart(
      host.bridge,
      'say "Counting", instant\nlet xs = (1..=1500).toList()\nlet zero = dynamic(0)\nlet result = 1 / zero\nexit\nfunction dynamic(value) {\n    return value\n}',
    ),
  );
  await host.activate();
  assert.equal(host.session.value?.state.status, "failed");
  context.mock.restoreAll();
  // The division by zero in the fourth line, as the error dialog names it, and what the player saw.
  const { failure } = host.session.value!.state;
  assert.deepEqual(
    [failure?.code, failure?.path, failure?.span.start.line],
    ["TSR036", "main.tease", 3],
  );
  assert.deepEqual(
    host.session.value!.transcriptEntries.map((entry) => entry.text),
    ["Counting"],
  );
  assert.deepEqual(
    host.session.value!.events.map((event) => event.kind),
    ["say", "runtimeFailure"],
  );
});
