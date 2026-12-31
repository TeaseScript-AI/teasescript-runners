import "../helpers/player/animation-frames.js";
import assert from "node:assert/strict";
import test, { before, type TestContext } from "node:test";
import { effectScope, onScopeDispose, watch, type ComputedRef, type Ref } from "vue";
import type { PlayerBridge } from "../../player/runtime/player-bridge.js";
import { playerRuntimeForeground, type PlayerSession } from "../../player/runtime/runtime-view.js";
import {
  playerRuntimeKeptStateJson,
  selectPlayerRuntimeChoice,
} from "../../player/runtime/runtime-adapter.js";
import type { RewindOwner } from "../../player/vue/src/session/rewindOwner.js";
import type { RewindSeeks, SeekResult } from "../../player/vue/src/session/rewindSeeks.js";
import type { LockDraft } from "../../player/vue/src/session/lockDraft.js";
import { PARKED_OPS } from "../../player/engine-bridge/parked-ops.js";
import { decodeMessage } from "../../player/engine-bridge/transport.js";
import type * as ClientModule from "../../player/engine-bridge/client.js";
import type { ScriptStorageProvider } from "../../player/persistence/script-storage.js";
import { memoryKeptRoomStore, type KeptRoomStore } from "../../player/persistence/kept-sessions.js";
import type { StorageBundle } from "../../player/persistence/storage-transfer.js";
import type { PlanStart } from "../helpers/prepared-plan.js";
import { preparedByPage, sourceStart } from "../helpers/prepared-plan.js";
import { loadPlayerModule } from "../helpers/player-modules.js";
import { hostRestoredBuild, loadHostFacade, onHost } from "../helpers/player/host-sessions.js";
import { memoryStorage } from "../helpers/player/rewind-host.js";
import { holdClocks } from "../helpers/player/page-clocks.js";
import { untypedClient } from "../helpers/bridge/untyped.js";
import { clockTicket } from "../helpers/clock-ticket.js";
import type { PublishedBuild } from "../../player/publication/manifest.js";
import { generatedBuildOf } from "../helpers/player/generated-builds.js";
import {
  inProcessBackend,
  inProcessLoss,
  loadTopology,
  until,
} from "../helpers/player/worker-topology.js";

/*
 * Debug's rewind's admission, hold and release (#3040 design round 5, comment 64190, ruling 83880 and decision 84435)
 * through the real session composable and in-process host, a reply held at the port; each title states its expected
 * answer. The seeks are a stand-in that gives a state of the same script from a host of its own; the seek Worker is
 * `tests/bridge/player-bridge-seek-worker.test.ts`'s.
 */

const SCRIPT = [
  'showPermanentButton "Later" { say "pressed", instant }',
  'say "one", instant',
  'let first = askChoice "One", "Two"',
  'say "first ${first}", instant',
  'let second = askChoice "Red", "Blue"',
  'say "second ${second}", instant',
  "wait 60 s",
  "exit",
].join("\n");

/** A saved-data import's review (`SavedDataImportReview`), its scripts by scope. */
interface ImportReview {
  readonly scripts: readonly { readonly scope: string }[];
}

interface Host {
  readonly session: Readonly<Ref<PlayerSession | null>>;
  readonly stopped: Readonly<Ref<boolean>>;
  readonly permanentButtons: Readonly<Ref<readonly { readonly buttonId: number }[]>>;
  readonly notices: ComputedRef<readonly { readonly key: string; readonly message: string }[]>;
  readonly rewind: { readonly owner: RewindOwner; readonly inspecting: Readonly<Ref<boolean>> };
  readonly lock: {
    readonly dialog: Readonly<
      Ref<{ readonly dialog: { readonly kind: string; readonly key: string } } | null>
    >;
    readonly draft: Readonly<Ref<LockDraft | null>>;
  };
  demandCallView(): { release(): void };
  readonly bridge: Promise<PlayerBridge>;
  loadScriptStorage(): Promise<void>;
  scriptStorageOptions(): object;
  prepare(create: PlanStart): void;
  prepareRestore(given: PlayerSession): void;
  prepareGeneratedPackage(
    id: string,
    named: PublishedBuild,
  ): Promise<{ result: { plan?: string } }>;
  activate(): Promise<void>;
  observe(): Promise<PlayerSession | null>;
  pressPermanentButton(buttonId: number): Promise<void>;
  prepareInput(): true | Promise<boolean>;
  update(session: PlayerSession): void;
  setDebugTracing(on: boolean): void;
  setDebugMode(on: boolean): void;
  clearScriptStorage(): Promise<boolean>;
  editSavedData(edit: {
    readonly key: string;
    readonly value: number;
    readonly expected: undefined;
  }): Promise<{ readonly kind: string }>;
  readonly rooms: { readonly current: Readonly<Ref<"normal" | "debug">> };
  setRandomControl(control: { readonly sites: readonly [] } | null): void;
  readonly statementSteps: {
    readonly plan: Readonly<Ref<{ readonly plan: string; readonly issuer: PlayerBridge } | null>>;
    form(plan: {
      readonly plan: string;
      readonly issuer: PlayerBridge;
    }): Promise<{ readonly kind: string } | null>;
  };
  /** Its review, as much of it as the test reads, handed back to `importSavedData` as it is. */
  reviewSavedDataImport(bundle: StorageBundle): Promise<ImportReview>;
  importSavedData(review: ImportReview, chosen: ReadonlySet<string>): Promise<void>;
  reportHostError(error: unknown): void;
  stopUnanswered(): void;
  /** The session camera's live track while the script shows a camera view, else `null`. */
  readonly viewfinder: Readonly<Ref<{ readonly id: string } | null>>;
  /** The camera view's switch to the next camera (`PlayerSessionHost.cameraChoice`). */
  readonly cameraChoice: {
    readonly switchLabel: Readonly<Ref<string | null>>;
    switchCamera(): Promise<void>;
  };
  /** The image input of `askImage` (`PlayerSessionHost.images`), as far as a pick uses it. */
  readonly images: {
    store(
      file: File,
      filters: { readonly types: null; readonly mime: null },
    ): Promise<{ readonly reference: string } | { readonly message: string }>;
  };
  prepareScript(plan: string, start: PlanStart): Promise<void>;
  /** The page's input section (`InputSectionHost`), as an answer the Playroom sends uses it. */
  inputSection(
    work: "inputAnswer",
    body: (section: {
      send(op: "selectChoice", args: Readonly<Record<string, number | string>>): Promise<object>;
    }) => Promise<void>,
  ): Promise<void>;
}
let usePlayerSession: (options: {
  readonly bridge: Promise<PlayerBridge>;
  readonly nextConnection?: () => Promise<PlayerBridge>;
  readonly scriptStorage: ScriptStorageProvider;
  readonly rewindSeeks?: RewindSeeks;
  readonly room?: "debug";
  readonly debugRooms?: KeptRoomStore;
  readonly resolveAsset?: (path: string) => string | null;
  readonly capabilities?: { readonly camera?: boolean };
}) => Host;
/** The Playroom's Debug feature over the page (`usePlayerDebug`), as far as these tests read and write it. */
let usePlayerDebug: (
  player: Host,
  initial: { readonly menu: boolean; readonly autoSkip: boolean },
) => {
  readonly active: Ref<boolean>;
  readonly rewind: Readonly<Ref<object | null>>;
  readonly time: Readonly<
    Ref<{
      readonly canSkip: Readonly<Ref<boolean>>;
      readonly canAdvance: Readonly<Ref<boolean>>;
    } | null>
  >;
};
let Lost: typeof ClientModule.BridgeLostError;
// The adapter's choice, also on the sessions the composable's host holds (`helpers/player/host-sessions.ts`).
const select = onHost(selectPlayerRuntimeChoice);

before(async () => {
  await loadTopology();
  await loadHostFacade();
  const session = await loadPlayerModule("player/vue/src/session/usePlayerSession.ts");
  // EVIDENCE: validation: the bundle's composable, whose surface `Host` names in part.
  usePlayerSession = session.usePlayerSession as typeof usePlayerSession;
  const debug = await loadPlayerModule("player/vue/src/debug/usePlayerDebug.ts");
  // EVIDENCE: validation: the bundle's Debug feature, whose surface these tests name in part.
  usePlayerDebug = debug.usePlayerDebug as typeof usePlayerDebug;
  const client = await loadPlayerModule("player/engine-bridge/client.ts");
  // EVIDENCE: validation: the bundle's loss class, which the composable's bridge reports.
  Lost = client.BridgeLostError as typeof Lost;
});

/** The shown session with option `label` of its ask chosen. */
function choose(shown: PlayerSession, label: string): PlayerSession {
  const foreground = playerRuntimeForeground(shown);
  assert.ok(foreground?.kind === "choose");
  const option = foreground.options.find((each) => each.label === label)!;
  return select(shown, option.id)!.session;
}

/** A port gate: it logs each op the page posts, and `hold(op)` withholds the next `op`'s reply until released. */
function gate() {
  const posts: { readonly id: number; readonly op: string }[] = [];
  const holds = new Map<string, { id: number | null; held: (release: () => void) => void }>();
  type Port = NonNullable<NonNullable<Parameters<typeof inProcessBackend>[0]>["wrapPort"]>;
  const wrapPort: Port = (port) => ({
    ...port,
    post(message) {
      // EVIDENCE: fixture: the client posts requests, which carry an id and an op.
      const { id, op } = decodeMessage(structuredClone(message)) as {
        readonly id: number;
        readonly op: string;
      };
      posts.push({ id, op });
      const hold = holds.get(op);
      if (hold !== undefined && hold.id === null) hold.id = id;
      port.post(message);
    },
    listen(listener) {
      port.listen((message) => {
        // EVIDENCE: fixture: a reply carries its request's id.
        const { id } = decodeMessage(structuredClone(message)) as { readonly id?: number };
        const op = posts.find((post) => post.id === id)?.op;
        const hold = op === undefined ? undefined : holds.get(op);
        if (hold === undefined || hold.id !== id) return listener(message);
        holds.delete(op!);
        hold.held(() => listener(message));
      });
    },
  });
  return {
    wrapPort,
    hold: (op: string) => new Promise<() => void>((held) => holds.set(op, { id: null, held })),
    ops: (from = 0) => posts.slice(from).map((post) => post.op),
    get length() {
      return posts.length;
    },
  };
}
type Gate = ReturnType<typeof gate>;

/** The browser surface the composable uses; the audio elements it made. */
function browser(context: TestContext) {
  const audio: { src: string; dispatchEvent(event: Event): boolean }[] = [];
  const surface = {
    document: Object.assign(new EventTarget(), { visibilityState: "visible" }),
    window: new EventTarget(),
    Audio: class extends EventTarget {
      src = "";
      duration = 30;
      currentTime = 0;
      paused = false;
      constructor() {
        super();
        audio.push(this);
      }
      play = async () => {};
      pause() {}
      load() {}
      removeAttribute() {}
    },
  };
  for (const [name, value] of Object.entries(surface)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    context.after(() => {
      if (previous) Object.defineProperty(globalThis, name, previous);
      else Reflect.deleteProperty(globalThis, name);
    });
  }
  return audio;
}

/** Seeks that wait until the test settles each, each publication witnessed at once; what they gave, released and ended is logged. */
function standInSeeks() {
  const asks: { readonly row: number; settle(result: SeekResult): void }[] = [];
  const released: PlayerSession[] = [];
  const rows = new Map<PlayerSession, number>();
  const rowOf = (shown: PlayerSession) => {
    if (!rows.has(shown)) rows.set(shown, rows.size + 1);
    return rows.get(shown)!;
  };
  let ended = 0;
  let endHeld: Promise<void> | null = null;
  const seeks: RewindSeeks = {
    available: () => true,
    witnessRow: rowOf,
    seek: (row) => new Promise<SeekResult>((settle) => asks.push({ row, settle })),
    end: () => {
      ended += 1;
      return endHeld ?? Promise.resolve();
    },
  };
  return {
    seeks,
    asks,
    rowOf,
    released,
    /** Holds the lease's return until the returned function is called. */
    holdEnd() {
      let release!: () => void;
      endHeld = new Promise((resolve) => (release = resolve));
      return () => release();
    },
    /** Settles the latest seek with `session` as its state. */
    give(session: PlayerSession) {
      asks.at(-1)!.settle({ session, release: () => void released.push(session) });
    },
    fail(reason: "gone" | "failed" = "failed") {
      asks.at(-1)!.settle(reason);
    },
    get ended() {
      return ended;
    },
  };
}
type Seeks = ReturnType<typeof standInSeeks>;

/** A page on an in-process host of its own, its session started and shown at its first ask. */
async function mount(
  context: TestContext,
  seeks: Seeks,
  wire?: Gate,
  script = SCRIPT,
  room: "debug" | "normal" = "debug",
  // Whether it keeps its session, as a script the Playroom prepares with its storage does.
  keeps = false,
  // Its host's generated builds of `script`, both forms, which Debug's random control needs; and where the debug
  // rooms are kept, the page then opening in its debug room.
  // `resolveAsset`: its package's files, which media need.
  options: {
    readonly debugForms?: boolean;
    readonly nextConnection?: () => Promise<PlayerBridge>;
    readonly debugRooms?: KeptRoomStore;
    readonly resolveAsset?: (path: string) => string | null;
    readonly capabilities?: { readonly camera?: boolean };
    // A clock at Start, which a lock's suggested time lock needs.
    readonly wallClock?: boolean;
  } = {},
) {
  const storage = memoryStorage();
  const bridge = await inProcessBackend({
    ...(wire === undefined ? {} : { wrapPort: wire.wrapPort }),
    ...(options.debugForms === true
      ? { packageBuild: async (_id, form) => generatedBuildOf(script, form) }
      : {}),
  });
  const lose = inProcessLoss(bridge, Lost);
  context.after(() => bridge.client.terminate());
  const scope = effectScope();
  context.after(() => scope.stop());
  const host = scope.run(() =>
    usePlayerSession({
      bridge: Promise.resolve(bridge),
      ...(options.nextConnection && { nextConnection: options.nextConnection }),
      scriptStorage: storage.provider,
      rewindSeeks: seeks.seeks,
      ...(options.debugForms === true || options.debugRooms !== undefined
        ? { room: "debug" as const }
        : {}),
      ...(options.debugRooms === undefined ? {} : { debugRooms: options.debugRooms }),
      ...(options.resolveAsset === undefined ? {} : { resolveAsset: options.resolveAsset }),
      ...(options.capabilities === undefined ? {} : { capabilities: options.capabilities }),
    }),
  )!;
  await host.loadScriptStorage();
  const startOptions = () => ({
    ...host.scriptStorageOptions(),
    ...(options.wallClock === true ? { wallClockMs: 0 } : {}),
  });
  let start: PlanStart;
  if (options.nextConnection) {
    // A restart needs the package the page remembers when it prepares the plan.
    const { plan } = (await preparedByPage(host, script)).result;
    assert.ok(plan);
    start = { plan, issuer: bridge, options: startOptions };
  } else start = await sourceStart(host.bridge, script, startOptions);
  if (keeps) await host.prepareScript(start.plan, start);
  else host.prepare(start);
  await host.activate();
  await until(() => says(host).includes("one"), "the session shows its ask", "host");
  // Debug on, as `usePlayerDebug` turns it on: the script's setting, which goes on in the debug room, then the
  // rewind's. In the normal room, the rewind's alone.
  if (room === "debug") host.setDebugMode(true);
  host.rewind.owner.debugOn();
  for (let turn = 0; turn < 5; turn++) await pause(0);
  return { host, lose, start, scope, storage, bridge };
}

const says = (host: Host) =>
  host.session.value?.transcriptEntries.map((entry) => ("text" in entry ? entry.text : "")) ?? [];

/** Whether the page says a Back was refused as busy: said at once, where a quiet Back first observes. */
const refusedAsBusy = (host: Host) =>
  host.notices.value.some(
    (notice) =>
      notice.message === "Can't go back while the session is busy. Try again in a moment.",
  );

/** Answers the shown ask with `label` as the Playroom does, and waits for what follows to show. */
async function answer(host: Host, label: string, shows: string) {
  assert.equal(await host.prepareInput(), true);
  host.update(choose(host.session.value!, label));
  await until(() => says(host).includes(shows), `"${shows}" shows`, "host");
}

/**
 * A page past its two asks, its port gated, and a state of the same script from another host for the seeks to give: the
 * other page's session at its first ask.
 */
async function started(context: TestContext) {
  browser(context);
  const wire = gate();
  const seeks = standInSeeks();
  const page = await mount(context, seeks, wire, SCRIPT, "debug");
  await answer(page.host, "One", "first One");
  const other = await mount(context, standInSeeks());
  return { ...page, wire, seeks, earlier: other.host.session.value! };
}

/** The ops posted since `from` that the live connection refuses while parked (`PARKED_OPS`). */
const refused = (wire: Gate, from: number) =>
  wire.ops(from).filter((op) => {
    // EVIDENCE: fixture: the page posts only ops of the catalogue, which `PARKED_OPS` covers whole.
    const kind: string | undefined = PARKED_OPS[op as keyof typeof PARKED_OPS];
    return op !== "halt" && kind !== "posts";
  });

/** The sessions the page shows from now on, until `stop`. */
function shows(host: Host) {
  const seen: PlayerSession[] = [];
  const stop = watch(host.session, (next) => void (next !== null && seen.push(next)), {
    flush: "sync",
  });
  return { seen, stop };
}

const pause = (milliseconds: number) => new Promise((resolve) => setTimeout(resolve, milliseconds));
const button = (host: Host) => host.permanentButtons.value[0]!.buttonId;

/** Goes back to the first point and shows `earlier` for it. */
async function reviewing(host: Host, seeks: Seeks, earlier: PlayerSession) {
  void host.rewind.owner.back(0);
  await until(() => seeks.asks.length > 0, "the seek begins", "host");
  seeks.give(earlier);
  await until(() => host.rewind.owner.phase.value === "reviewing", "the point shows", "host");
  // Its lineage: a call view merged into it publishes it anew.
  assert.equal(host.session.value?.lineage, earlier.lineage);
}

/** Back to the first point, Return, and the release's end. */
async function backToLive(host: Host) {
  assert.equal(host.rewind.owner.returnToLive(), true);
  await host.rewind.owner.ended();
}

test("what was typed in a lock dialog comes back with it after Back and Back to live (#5997)", async (context) => {
  browser(context);
  const seeks = standInSeeks();
  const script = [
    'say "one", instant',
    'let first = askChoice "One", "Two"',
    'let locked = encryptText("x")',
    "exit",
  ].join("\n");
  const { host } = await mount(context, seeks, undefined, script, "debug", false, {
    wallClock: true,
  });
  assert.equal(await host.prepareInput(), true);
  host.update(choose(host.session.value!, "One"));
  const dialog = () => host.lock.dialog.value?.dialog.kind;
  await until(() => dialog() === "lock", "the lock dialog", "host");
  host.lock.draft.value!.password = "typed so far";
  const other = await mount(context, standInSeeks());
  await reviewing(host, seeks, other.host.session.value!);
  assert.equal(host.lock.dialog.value, null, "the hold closes the dialog");
  await backToLive(host);
  await until(() => dialog() === "lock", "the lock dialog again", "host");
  assert.equal(host.lock.draft.value?.password, "typed so far");
});

test("a lock dialog a timer's block interrupted comes back as a new one, without what was typed (#5997)", async (context) => {
  browser(context);
  const script = [
    'say "one", instant',
    "timer async 300 ms {",
    "  wait 300 ms",
    "}",
    'let locked = encryptText("x")',
    "exit",
  ].join("\n");
  const { host } = await mount(context, standInSeeks(), undefined, script, "debug", false, {
    wallClock: true,
  });
  const dialog = () => host.lock.dialog.value?.dialog.key ?? null;
  await until(() => dialog() !== null, "the lock dialog", "host");
  const first = dialog();
  host.lock.draft.value!.password = "typed so far";
  await until(
    () => (void host.observe(), dialog() !== null && dialog() !== first),
    "the lock dialog after the block",
    "host",
  );
  assert.equal(host.lock.draft.value?.password, "");
});

test("a Back at a quiet session observes it, then holds it and seeks; its producers post nothing; Return waits for its release, then shows the pinned publication once", async (context) => {
  const { host, wire, seeks, earlier } = await started(context);
  const { owner } = host.rewind;
  const observed = wire.length;
  const back = owner.back(0);
  assert.equal(owner.holds.value, false, "not held while its observation runs");
  await back;
  assert.ok(wire.ops(observed).includes("observeTime"), "the live session is observed first");
  const live = host.session.value!;
  const from = wire.length;
  assert.equal(owner.holds.value, true, "held once observed");
  assert.equal(owner.pinned.value, live, "the pin is the publication shown");
  assert.equal(seeks.asks.length, 1, "the seek begins at once");
  // Producers that would post: input, the clock, Debug's tracing.
  void host.pressPermanentButton(button(host));
  void host.observe();
  void host.setDebugTracing(true);
  assert.equal(await host.prepareInput(), false, "no input while held");
  seeks.give(earlier);
  await until(() => owner.phase.value === "reviewing", "the point shows", "host");
  assert.equal(host.session.value, earlier);
  assert.deepEqual(owner.position.value, { point: 1, of: 2 });
  assert.equal(await host.prepareInput(), false, "no input to the inspected state");
  assert.deepEqual(refused(wire, from), [], "nothing the parked connection refuses was posted");
  const lease = seeks.holdEnd();
  const counted = shows(host);
  assert.equal(owner.returnToLive(), true);
  // The release waits for the lease: the hold and its bar stand, input stays refused.
  await pause(20);
  assert.deepEqual([owner.holds.value, owner.phase.value], [true, "reviewing"]);
  assert.equal(await host.prepareInput(), false, "no input while the release waits");
  assert.deepEqual(counted.seen, [], "nothing shows before the release");
  lease();
  await owner.ended();
  counted.stop();
  assert.deepEqual(counted.seen, [live], "Return shows the pinned publication, once");
  assert.deepEqual(seeks.released, [earlier], "the state shown is let go");
  assert.equal(seeks.ended, 1, "the seeks' Worker and lease end");
  assert.equal(owner.returnToLive(), false, "Return once");
  const after = wire.length;
  await host.pressPermanentButton(button(host));
  assert.ok(wire.ops(after).includes("pressPermanentButton"), "the page posts again");
});

test("a read posted before Return holds the release until its answer; reads after it are refused", async (context) => {
  const { host, wire, seeks, earlier, bridge } = await started(context);
  const { owner } = host.rewind;
  await reviewing(host, seeks, earlier);
  const held = wire.hold("planMetadata");
  void untypedClient(bridge.client).request("planMetadata", {
    plan: owner.pinned.value!.planToken,
  });
  const deliver = await held;
  owner.returnToLive();
  const from = wire.length;
  let refusal: unknown = null;
  await untypedClient(bridge.client)
    .request("planMetadata", { plan: owner.pinned.value!.planToken })
    .catch((error: unknown) => (refusal = error));
  const code = refusal instanceof Error && "code" in refusal ? refusal.code : null;
  assert.equal(code, "parked", "a read once the release began");
  assert.deepEqual(wire.ops(from), [], "unsent");
  await pause(20);
  assert.equal(owner.holds.value, true, "the release waits for the read posted before");
  deliver();
  await owner.ended();
  assert.equal(owner.holds.value, false);
});

/**
 * The closed list of a quiet session (84435 point 1): each condition, the work that makes it, and the work's end. Back
 * there is refused as busy before any hold, and admitted once the work ended by itself.
 */
const BUSY: Readonly<
  Record<string, (page: Awaited<ReturnType<typeof started>>) => Promise<() => Promise<void> | void>>
> = {
  "an answer's reply unanswered": async ({ host, wire }) => {
    const held = wire.hold("pressPermanentButton");
    void host.pressPermanentButton(button(host));
    const deliver = await held;
    return () => deliver();
  },
  "an observation of the clock unanswered": async ({ host, wire }) => {
    const held = wire.hold("observeTime");
    void host.observe();
    const deliver = await held;
    return () => deliver();
  },
  "a read of the connection unanswered": async ({ host, wire, bridge }) => {
    const held = wire.hold("planMetadata");
    void untypedClient(bridge.client).request("planMetadata", {
      plan: host.session.value!.planToken,
    });
    const deliver = await held;
    return () => deliver();
  },
  "a prepared Start": async ({ host, start }) => {
    host.prepare(start);
    return () => {};
  },
};

/** A stand-in for a quiet session at an ask, as far as the owner's admission reads one. */
interface StandIn {
  readonly id: number;
  readonly lineage: object;
  readonly connection: object;
  readonly state: object;
}
/** The part of the owner's host a first Back reaches, over stand-ins. */
interface BackHost {
  shown(): StandIn;
  epoch(): number;
  disposed(): boolean;
  ready(): boolean;
  records(): boolean;
  witnessRow(shown: StandIn): number;
  observe(): Promise<StandIn | null>;
  quiesce(): void;
  seek(row: number): Promise<never>;
  refused(reason: string): void;
}
/** The owner, as far as these Backs drive it. */
interface BackOwner {
  debugOn(): void;
  follow(shown: StandIn): void;
  back(index: number): Promise<void>;
  revoked(by: "activation"): void;
}

test("a first Back holds only once its observation published the session it observed; with none it is refused as busy, overtaken by a new activation it is dropped, and a second click meanwhile does nothing (#6744)", async () => {
  const module = await loadPlayerModule("player/vue/src/session/rewindOwner.ts");
  assert.equal(typeof module.createRewindOwner, "function");
  // The stand-ins carry every field the owner's admission reads (`quietAt`, `follow`).
  // EVIDENCE: validation: the bundle's owner factory, checked callable above, narrowed to what a Back reaches.
  const create = module.createRewindOwner as (host: BackHost) => BackOwner;
  const cases = {
    published: ["observe", "park", "seek 1"],
    "no observation": ["observe", "refused busy"],
    "a failed observation": ["observe", "refused busy"],
    "a new activation": ["observe"],
    "a second click": ["observe", "park", "seek 1"],
  };
  for (const [answer, expected] of Object.entries(cases)) {
    const log: string[] = [];
    let epoch = 1;
    const connection = {
      latest: (shown: StandIn) => shown,
      client: { idle: () => true, park: () => (log.push("park"), {}) },
    };
    const ask = (id: number): StandIn => ({
      id,
      connection,
      lineage: {},
      state: {
        status: "waiting",
        foregroundAction: { kind: "interaction", actionId: id },
        backgroundActions: [],
        randomDraw: null,
        currentSessionTimeMs: 0,
        observedSessionTimeMs: 0,
      },
    });
    let shown = ask(1);
    const observation = Promise.withResolvers<StandIn | null>();
    const owner = create({
      shown: () => shown,
      epoch: () => epoch,
      disposed: () => false,
      ready: () => true,
      records: () => true,
      witnessRow: (at) => at.id,
      observe: () => (log.push("observe"), observation.promise),
      quiesce: () => {},
      seek: (row) => (log.push(`seek ${row}`), new Promise(() => {})),
      refused: (reason) => void log.push(`refused ${reason}`),
    });
    owner.debugOn();
    owner.follow(shown);
    const back = owner.back(0);
    if (answer === "a second click") await owner.back(0);
    if (answer === "a new activation") {
      epoch += 1;
      owner.revoked("activation");
      shown = ask(2);
      owner.follow(shown);
    }
    if (answer === "a failed observation") observation.reject(new Error("No observation."));
    else observation.resolve(answer === "published" || answer === "a second click" ? shown : null);
    await back;
    assert.deepEqual(log, expected, answer);
  }
});

test("a Back whose session turned busy while its observation ran is refused as busy, not held (#6744)", async (context) => {
  const { host, wire, seeks, bridge } = await started(context);
  const { owner } = host.rewind;
  const from = wire.length;
  const observed = wire.hold("observeTime");
  const back = owner.back(0);
  await until(() => wire.ops(from).includes("observeTime"), "the Back observes first", "host");
  const deliverObservation = await observed;
  const read = wire.hold("planMetadata");
  void untypedClient(bridge.client).request("planMetadata", {
    plan: host.session.value!.planToken,
  });
  deliverObservation();
  await back;
  assert.deepEqual([owner.holds.value, seeks.asks.length], [false, 0]);
  assert.ok(refusedAsBusy(host));
  (await read)();
});

for (const [name, busy] of Object.entries(BUSY))
  test(`Back with ${name} is refused as busy before any hold`, async (context) => {
    const page = await started(context);
    const { host, seeks } = page;
    const { owner } = host.rewind;
    const end = await busy(page);
    void owner.back(0);
    assert.equal(owner.holds.value, false);
    assert.equal(seeks.asks.length, 0);
    assert.ok(refusedAsBusy(host));
    if (name === "a prepared Start") return;
    await end();
    await until(
      () => (owner.back(0), owner.holds.value),
      "Back is admitted once the work ended",
      "host",
    );
  });

test("Back while an answer's save is between the provider and its answer is refused as busy", async (context) => {
  browser(context);
  const seeks = standInSeeks();
  const script = SCRIPT.replace(
    "wait 60 s",
    'save "written" as "saved"\nsay "past save", instant\nwait 60 s',
  );
  // The normal room, whose saves reach the provider the test holds.
  const page = await mount(context, seeks, gate(), script, "normal");
  const { host, storage } = page;
  await answer(host, "One", "first One");
  const release = storage.holdWrites();
  assert.equal(await host.prepareInput(), true);
  host.update(choose(host.session.value!, "Red"));
  await until(() => storage.calls.includes("write saved"), "the provider write starts", "host");
  void host.rewind.owner.back(0);
  assert.ok(refusedAsBusy(host), "refused as busy at once");
  assert.equal(host.rewind.owner.holds.value, false, "refused while the write is unanswered");
  release();
  await until(() => says(host).includes("past save"), "the save is answered", "host");
  await until(
    () => (host.rewind.owner.back(0), host.rewind.owner.holds.value),
    "Back is admitted once the save was answered",
    "host",
  );
});

test("Back while a takePhoto() capture awaits the host is refused as busy, and admitted once it was answered", async (context) => {
  browser(context);
  const seeks = standInSeeks();
  const wire = gate();
  const script = SCRIPT.replace(
    "wait 60 s",
    'let photo = takePhoto() otherwise ""\nsay "past photo", instant\nwait 60 s',
  );
  const { host } = await mount(context, seeks, wire, script);
  const { owner } = host.rewind;
  await answer(host, "One", "first One");
  const held = wire.hold("answerCapture");
  assert.equal(await host.prepareInput(), true);
  host.update(choose(host.session.value!, "Red"));
  const deliver = await held;
  assert.equal(host.session.value?.state.foregroundAction?.kind, "capture");
  void owner.back(0);
  assert.ok(refusedAsBusy(host), "refused as busy at once");
  assert.equal(owner.holds.value, false);
  assert.equal(seeks.asks.length, 0);
  deliver();
  await until(() => says(host).includes("past photo"), "the capture is answered", "host");
  await until(() => (owner.back(0), owner.holds.value), "Back is admitted after it", "host");
});

test("Back while a section of the connection's queue runs with nothing posted yet is refused as busy", async (context) => {
  const { host, bridge, seeks, wire } = await started(context);
  const { owner } = host.rewind;
  await until(() => bridge.client.idle(), "the connection is quiet", "host");
  const before = wire.length;
  let end!: () => void;
  const ended = new Promise<void>((resolve) => (end = resolve));
  const section = bridge.client.section(host.session.value!.id, clockTicket(), () => ended);
  void owner.back(0);
  assert.ok(refusedAsBusy(host), "refused as busy at once");
  assert.equal(wire.length, before, "nothing posted");
  assert.equal(owner.holds.value, false);
  assert.equal(seeks.asks.length, 0);
  end();
  await section;
  await until(() => (owner.back(0), owner.holds.value), "Back is admitted once it ended", "host");
});

test("Back while a catch-up runs is refused as busy", async (context) => {
  browser(context);
  let now = 1_000;
  holdClocks(context, () => now);
  const wire = gate();
  const seeks = standInSeeks();
  const script = SCRIPT.replace("wait 60 s", 'wait 30 ms\nsay "past wait", instant\nwait 60 s');
  const { host } = await mount(context, seeks, wire, script);
  await answer(host, "One", "first One");
  const begin = wire.hold("beginCatchUp");
  await answer(host, "Red", "second Red");
  now += 1_000;
  const deliver = await begin;
  void host.rewind.owner.back(0);
  assert.ok(refusedAsBusy(host), "refused as busy at once");
  assert.equal(host.rewind.owner.holds.value, false);
  deliver();
  await until(() => says(host).includes("past wait"), "the catch-up ends", "host");
});

test("Back while a keep of the session writes is refused as busy: no keep writes while held", async (context) => {
  browser(context);
  const wire = gate();
  const seeks = standInSeeks();
  const store = memoryKeptRoomStore();
  const writes: boolean[] = [];
  let holds = (): boolean | null => null;
  const debugRooms: KeptRoomStore = {
    ...store,
    publish: (...args) => {
      const held = holds();
      if (held !== null) writes.push(held);
      return store.publish(...args);
    },
  };
  const bridge = await inProcessBackend({ wrapPort: wire.wrapPort });
  context.after(() => bridge.client.terminate());
  const scope = effectScope();
  context.after(() => scope.stop());
  const host = scope.run(() =>
    usePlayerSession({
      bridge: Promise.resolve(bridge),
      scriptStorage: memoryStorage().provider,
      rewindSeeks: seeks.seeks,
      room: "debug",
      debugRooms,
    }),
  )!;
  await host.loadScriptStorage();
  const start = await sourceStart(host.bridge, SCRIPT, () => ({ ...host.scriptStorageOptions() }));
  await host.prepareScript(start.plan, start);
  await host.activate();
  host.setDebugMode(true);
  host.rewind.owner.debugOn();
  await pause(40);
  const held = wire.hold("captureKeep");
  await answer(host, "One", "first One");
  const deliver = await held;
  void host.rewind.owner.back(0);
  assert.ok(refusedAsBusy(host), "refused as busy at once");
  holds = () => host.rewind.owner.holds.value;
  deliver();
  await pause(50);
  assert.ok(writes.length > 0, "the keep wrote");
  assert.deepEqual(writes, [false], "never while held");
  assert.ok(
    host.notices.value.some((notice) => notice.message.startsWith("Can't go back")),
    "the Back was refused as busy",
  );
});

test("a failed first seek gives the live session back once its release waited, says why, and nothing shows again", async (context) => {
  for (const reason of ["failed", "gone"] as const) {
    const { host, wire, seeks } = await started(context);
    const { owner } = host.rewind;
    // A Return before it: "Back to live." is that Return's alone.
    await until(() => (owner.back(0), owner.holds.value), "Back is admitted", "host");
    await backToLive(host);
    assert.equal(owner.returned.value, true);
    await until(() => (owner.back(0), owner.holds.value), "Back is admitted again", "host");
    const live = host.session.value!;
    const counted = shows(host);
    seeks.fail(reason);
    await owner.ended();
    counted.stop();
    assert.deepEqual(counted.seen, [], "nothing shows again");
    assert.equal(host.session.value, live);
    assert.equal(seeks.ended, 2);
    assert.equal(owner.returned.value, false, 'no "Back to live." after it');
    const said = host.notices.value.map((notice) => notice.message);
    assert.deepEqual(
      said.filter((message) => message.startsWith("That point") || message.startsWith("Couldn't")),
      [reason === "gone" ? "That point is no longer available." : "Couldn't show this point."],
    );
    const after = wire.length;
    await host.pressPermanentButton(button(host));
    assert.ok(wire.ops(after).includes("pressPermanentButton"));
  }
});

for (const first of ["loads", "failed"] as const)
  test(`Debug off while the first seek ${first}, through the Playroom's Debug: the bar and its point stay until the release committed, then the script reads Debug off`, async (context) => {
    const { host, seeks, bridge, scope } = await started(context);
    const debug = scope.run(() => usePlayerDebug(host, { menu: true, autoSkip: false }))!;
    const { owner } = host.rewind;
    await until(
      () => bridge.client.idle() && host.session.value?.state.debugMode === true,
      "Debug is on and the session quiet",
      "host",
    );
    await until(() => (owner.back(0), owner.holds.value), "Back is admitted", "host");
    const lease = seeks.holdEnd();
    const time = debug.time.value!;
    assert.deepEqual(
      [time.canSkip.value, time.canAdvance.value],
      [false, false],
      "no Skip or Advance",
    );
    if (first === "failed") {
      seeks.fail();
      await until(() => owner.releasing.value, "the failed seek's release waits", "host");
    }
    debug.active.value = false;
    await pause(20);
    assert.equal(owner.releasing.value, true);
    assert.ok(debug.rewind.value !== null && owner.holds.value, "the bar stays");
    assert.deepEqual(owner.position.value, { point: 1, of: owner.points.value.length });
    assert.equal(await host.prepareInput(), false, "no input while it waits");
    lease();
    await owner.ended();
    await until(
      () => debug.rewind.value === null,
      "the bar goes once the release committed",
      "host",
    );
    await until(
      () => host.session.value?.state.debugMode === false,
      "the script reads Debug off",
      "host",
    );
    assert.equal(owner.returned.value, true);
    if (first === "failed")
      assert.ok(
        host.notices.value.some((notice) => notice.message === "Couldn't show this point."),
      );
  });

test("Back with a media report queued, before it is posted, is refused as busy", async (context) => {
  const { host, bridge, bell, seeks } = await crossed(context, "debug");
  const { owner } = host.rewind;
  await until(() => bridge.client.idle(), "the session is quiet", "host");
  bell()!.dispatchEvent(new Event("error"));
  assert.equal(bridge.client.idle(), true, "nothing posted yet");
  void owner.back(0);
  assert.ok(refusedAsBusy(host), "refused as busy at once");
  assert.equal(owner.holds.value, false);
  assert.equal(seeks.asks.length, 0);
});

// The session waits for the browser while media it plays has not loaded: at a media wait, or as an async start waits for
// the source before the script goes on.
for (const [where, script] of [
  [
    "at a media wait",
    'say "one", instant\nlet first = askChoice "One", "Two"\nsay "first ${first}", instant\nplayAudio "bell.mp3"\nwait 60 s\nexit',
  ],
  [
    "at an async media start",
    'say "one", instant\nlet first = askChoice "One", "Two"\nsay "first ${first}", instant\nplayAudio async "bell.mp3"\nlet second = askChoice "Red", "Blue"\nexit',
  ],
] as const)
  test(`Back ${where} whose source the browser has yet to report is refused as busy, and admitted once it loaded`, async (context) => {
    const audio = browser(context);
    const bell = () => audio.find((element) => element.src.endsWith("bell.mp3"));
    const seeks = standInSeeks();
    const { host, bridge } = await mount(context, seeks, gate(), script, "debug", false, {
      resolveAsset: (path) => path,
    });
    await answer(host, "One", "first One");
    await until(() => bell() !== undefined && bridge.client.idle(), "the audio opens", "host");
    const { owner } = host.rewind;
    void owner.back(0);
    assert.ok(refusedAsBusy(host), "refused as busy at once");
    assert.equal(owner.holds.value, false);
    assert.equal(seeks.asks.length, 0);
    bell()!.dispatchEvent(new Event("loadedmetadata"));
    await until(
      () => (owner.back(0), owner.holds.value),
      "Back is admitted once it loaded",
      "host",
    );
  });

async function errorDuringBack({ host, bridge, wire, bell }: Crossed) {
  const { owner } = host.rewind;
  await until(() => bridge.client.idle(), "the session is quiet", "host");
  await until(() => (owner.back(0), owner.holds.value), "Back is admitted", "host");
  const from = wire.length;
  bell()!.dispatchEvent(new Event("error"));
  await pause(20);
  assert.ok(!wire.ops(from).includes("reportMediaLoad"), "nothing reaches the held session");
  return from;
}

/** The point's second medium has an id live never used, so its report cannot be overwritten by the live error. */
async function pointWithAudio(context: TestContext, audio: ReturnType<typeof browser>) {
  const page = mount(
    context,
    standInSeeks(),
    undefined,
    `playAudio async "intro.mp3"\nplayAudio async "gong.mp3"\n${SCRIPT}`,
    "normal",
    false,
    { resolveAsset: (path) => path },
  );
  for (const name of ["intro.mp3", "gong.mp3"]) {
    const element = () => audio.find((entry) => entry.src.endsWith(name));
    await until(() => element() !== undefined, `the point's ${name} opens`, "host");
    element()!.dispatchEvent(new Event("loadedmetadata"));
  }
  return (await page).host.session.value!;
}

for (const [ending, expected] of [
  ["loading", "reaches live once after Return before a point shows"],
  ["again", "reaches live once after Return from a second seek"],
  ["pointError", "reaches live alone after the point's own audio fails"],
  ["replacement", "never reaches a new Start from a point"],
] as const)
  test(`a live playback error while held ${expected}`, async (context) => {
    const page = await crossed(context, "normal");
    const { host, wire, seeks, earlier, audio, live } = page;
    const point = ending === "pointError" ? await pointWithAudio(context, audio) : earlier;
    const replacement =
      ending === "replacement"
        ? await sourceStart(host.bridge, SCRIPT, () => host.scriptStorageOptions())
        : null;
    const { owner } = host.rewind;
    const from = await errorDuringBack(page);
    if (ending !== "loading") {
      seeks.give(point);
      await until(() => owner.phase.value === "reviewing", "the point shows", "host");
    }
    if (ending === "again") {
      const second = (await mount(context, standInSeeks())).host.session.value!;
      void owner.back(0);
      await until(() => seeks.asks.length === 2, "the second seek begins", "host");
      seeks.give(second);
      await until(
        () => host.session.value?.lineage === second.lineage,
        "the second point shows",
        "host",
      );
    }
    if (ending === "pointError") {
      for (const element of audio)
        if (element.src.endsWith("gong.mp3")) element.dispatchEvent(new Event("error"));
      await until(
        () => host.notices.value.some((notice) => notice.key === "unusable-media:gong.mp3"),
        "the shown point's medium failed",
        "host",
      );
    }
    if (replacement !== null) {
      const pending = wire.hold("start");
      host.prepare(replacement);
      const starting = host.activate();
      const complete = await pending;
      assert.equal(host.session.value, null, "the old view cleared before Start answered");
      complete();
      await starting;
      await until(
        () => host.session.value?.lineage !== earlier.lineage && says(host).includes("one"),
        "the new session shows",
        "host",
      );
      await host.observe();
      assert.ok(!wire.ops(from).includes("reportMediaLoad"), "no replay into the new session");
      return;
    }
    let atRelease: { live: boolean; posted: boolean } | undefined;
    const stop = watch(
      owner.holds,
      () => {
        atRelease = {
          live: host.session.value?.lineage === live.lineage,
          posted: wire.ops(from).includes("reportMediaLoad"),
        };
      },
      { flush: "sync" },
    );
    await backToLive(host);
    stop();
    assert.deepEqual(
      atRelease,
      { live: true, posted: false },
      "live shows before delivery resumes",
    );
    await until(
      () => wire.ops(from).includes("reportMediaLoad"),
      "the error reaches the live session",
      "host",
    );
    await pause(100);
    assert.equal(wire.ops(from).filter((op) => op === "reportMediaLoad").length, 1);
  });

test("a pending playback error at a loss never reaches the fresh connection after the Playroom's automatic restart from a save", async (context) => {
  const fresh = gate();
  const page = await crossed(context, "debug", async () => {
    const bridge = await inProcessBackend({ wrapPort: fresh.wrapPort });
    context.after(() => bridge.client.terminate());
    return bridge;
  });
  const { host, earlier, seeks, live } = page;
  await errorDuringBack(page);
  seeks.give(earlier);
  await until(() => host.rewind.owner.phase.value === "reviewing", "the point shows", "host");
  page.lose();
  await until(
    () =>
      !host.stopped.value &&
      host.session.value !== null &&
      host.session.value.connection !== live.connection,
    "the replacement shows on a fresh connection",
    "host",
  );
  assert.ok(fresh.ops().includes("continue"));
  await host.observe();
  assert.ok(!fresh.ops().includes("reportMediaLoad"), "no old report on the fresh connection");
});

test("a failed later seek keeps the earlier point shown and says why", async (context) => {
  const { host, seeks, earlier } = await started(context);
  const { owner } = host.rewind;
  await reviewing(host, seeks, earlier);
  owner.forward();
  assert.equal(owner.phase.value, "loading");
  await until(() => seeks.asks.length === 2, "the second seek begins", "host");
  seeks.fail();
  await until(() => owner.phase.value === "reviewing", "the hold reviews again", "host");
  assert.equal(host.session.value, earlier);
  assert.deepEqual(owner.position.value, { point: 1, of: 2 });
  assert.equal(owner.problem.value, "Couldn't show this point.");
  assert.deepEqual(seeks.released, []);
});

test("a point keeps the row of its witness, and its publication only until the recording witnessed it (#5947)", async (context) => {
  const { host } = await started(context);
  const points = host.rewind.owner.points.value;
  assert.equal(points.length, 2);
  assert.ok(points.every((point) => point.row !== null && point.publication === null));
});

test("where nothing is witnessed, as after its recording stopped, a point keeps its publication only until a newer point follows (#5947)", async (context) => {
  browser(context);
  const stood = standInSeeks();
  const unwitnessed = { ...stood, seeks: { ...stood.seeks, witnessRow: () => null } };
  const { host } = await mount(context, unwitnessed, undefined, SCRIPT, "debug");
  await answer(host, "One", "first One");
  assert.deepEqual(
    host.rewind.owner.points.value.map((point) => [point.row, point.publication === null]),
    [
      [null, true],
      [null, false],
    ],
  );
});

test("Forward reaches the last point, the live ask's row", async (context) => {
  const { host, seeks, earlier } = await started(context);
  const { owner } = host.rewind;
  const ask = host.session.value!;
  await reviewing(host, seeks, earlier);
  owner.forward();
  await until(() => seeks.asks.length === 2, "Forward seeks", "host");
  assert.equal(seeks.asks[1]?.row, seeks.rowOf(ask));
});

test("after a script error, a Back shows its point, and Return the failed session again", async (context) => {
  browser(context);
  const failing = [
    'say "one", instant',
    'let first = askChoice "One", "Two"',
    'say "first ${first}", instant',
    "let items = [1]",
    'say "${items[randomInteger(5..=9)]}", instant',
    "exit",
  ].join("\n");
  const seeks = standInSeeks();
  const { host } = await mount(context, seeks, undefined, failing);
  const { owner } = host.rewind;
  await answer(host, "One", "first One");
  await until(() => host.session.value?.state.status === "failed", "the script fails", "host");
  const earlier = (await mount(context, standInSeeks())).host.session.value!;
  await reviewing(host, seeks, earlier);
  const pinned = owner.pinned.value!;
  assert.equal(pinned.state.status, "failed");
  const counted = shows(host);
  await backToLive(host);
  counted.stop();
  assert.deepEqual(counted.seen, [pinned], "Return shows the failed session, once");
  assert.deepEqual([owner.holds.value, seeks.ended], [false, 1]);
});

test("the held session's call view stays as it was: Return shows the pinned publication alone and asks for nothing", async (context) => {
  const { host, wire, seeks, earlier } = await started(context);
  const demand = host.demandCallView();
  context.after(() => demand.release());
  await until(() => host.session.value!.callView !== null, "the live calls are viewed", "host");
  const from = wire.length;
  await reviewing(host, seeks, earlier);
  const pinned = host.rewind.owner.pinned.value!;
  assert.notEqual(pinned.callView, null);
  assert.deepEqual(
    wire.ops(from).filter((op) => op === "viewCalls"),
    [],
    "nothing asked of the held connection",
  );
  const counted = shows(host);
  const returned = wire.length;
  await backToLive(host);
  await pause(40);
  counted.stop();
  assert.deepEqual(counted.seen, [pinned], "the pinned publication, once");
  assert.deepEqual(
    wire.ops(returned).filter((op) => op === "viewCalls"),
    [],
    "no call view asked at Return",
  );
});

test("a call view asked for while the first point loads is asked for once the release committed", async (context) => {
  const { host, wire, seeks } = await started(context);
  const { owner } = host.rewind;
  assert.equal(host.session.value!.callView, null);
  await owner.back(0);
  assert.equal(seeks.asks.length, 1);
  const from = wire.length;
  const demand = host.demandCallView();
  context.after(() => demand.release());
  await pause(20);
  assert.deepEqual(refused(wire, from), [], "nothing while held");
  await backToLive(host);
  await until(() => host.session.value!.callView !== null, "the call view comes", "host");
});

test("Clear while held is refused at its admission: the hold stands", async (context) => {
  const { host, seeks, earlier } = await started(context);
  await reviewing(host, seeks, earlier);
  assert.equal(await host.clearScriptStorage(), false);
  assert.equal(host.rewind.owner.phase.value, "reviewing");
  assert.equal(host.session.value, earlier);
});

test("Back while Clear writes, at a session the script's error stopped, is refused as busy", async (context) => {
  browser(context);
  const failing = SCRIPT.replace(
    "wait 60 s",
    'let items = [1]\nsay "${items[randomInteger(5..=9)]}", instant',
  );
  const seeks = standInSeeks();
  const { host, storage, bridge } = await mount(context, seeks, undefined, failing, "normal");
  await answer(host, "One", "first One");
  await answer(host, "Red", "second Red");
  await until(
    () => host.session.value?.state.status === "failed" && bridge.client.idle(),
    "the script failed, and the connection is quiet",
    "host",
  );
  const { provider } = storage;
  const clear = provider.clear.bind(provider);
  let enter!: () => void;
  let release!: () => void;
  const entered = new Promise<void>((resolve) => (enter = resolve));
  const blocked = new Promise<void>((resolve) => (release = resolve));
  provider.clear = async () => {
    enter();
    await blocked;
    await clear();
  };
  const clearing = host.clearScriptStorage();
  await entered;
  void host.rewind.owner.back(0);
  assert.ok(refusedAsBusy(host), "refused as busy at once");
  assert.equal(host.rewind.owner.holds.value, false);
  release();
  await clearing;
});

test("an import of the script's saved data while held leaves the hold standing: the debug room's session does not use them", async (context) => {
  const { host, seeks, earlier, storage } = await started(context);
  await reviewing(host, seeks, earlier);
  const { scope } = storage.provider;
  const review = await host.reviewSavedDataImport({
    scripts: [{ scope, name: null, photos: [], entries: [{ key: "imported", value: 1 }] }],
    images: [],
  });
  await host.importSavedData(review, new Set([scope]));
  assert.deepEqual(await storage.provider.load(), [{ key: "imported", value: 1 }]);
  assert.equal(host.rewind.owner.phase.value, "reviewing");
  assert.equal(host.session.value, earlier);
});

test("a Playroom error while a point shows stops the live session, shown again", async (context) => {
  const { host, wire, seeks, earlier } = await started(context);
  await reviewing(host, seeks, earlier);
  const pinned = host.rewind.owner.pinned.value!;
  const from = wire.length;
  // The Playroom logs the error, which the test does not show.
  context.mock.method(console, "error", () => {});
  host.reportHostError(new Error("A component failed."));
  await until(() => host.stopped.value, "the error stops the Playroom", "host");
  assert.equal(host.session.value?.lineage, pinned.lineage);
  assert.ok(wire.ops(from).includes("halt"), "the live session is halted");
  assert.ok(says(host).includes("first One"));
  assert.deepEqual(
    [host.rewind.owner.holds.value, seeks.released, seeks.ended],
    [false, [earlier], 1],
  );
});

// The cases of how a hold ends (84435 point 5), each with its expected answer: part-6/restart/cases.md.

/** The ends of a hold that keep the live session, each through the release sequence. */
const RELEASES = {
  Return: ({ host }: Awaited<ReturnType<typeof started>>) => void host.rewind.owner.returnToLive(),
  "Debug off": ({ host }: Awaited<ReturnType<typeof started>>) => {
    host.setDebugMode(false);
    host.rewind.owner.debugOff();
  },
  "failed first seek": ({ seeks }: Awaited<ReturnType<typeof started>>) => seeks.fail(),
} as const;

for (const [ending, end] of Object.entries(RELEASES))
  for (const phase of ["loading", "reviewing"] as const)
    for (const wait of ["nothing", "the lease", "a read posted before"] as const) {
      if (ending === "failed first seek" && phase === "reviewing") continue;
      test(`release: ${ending} while ${phase} · waiting for ${wait}`, async (context) => {
        let now = 1_000;
        holdClocks(context, () => now);
        const page = await started(context);
        const { host, seeks, earlier, wire, bridge } = page;
        const { owner } = host.rewind;
        // Scene time before the Back, so that a clock rebased from another publication shows; a keep it starts ends.
        now += 2_000;
        await host.observe();
        await pause(100);
        const points = owner.points.value.length;
        await owner.back(0);
        const live = host.session.value!;
        if (phase === "reviewing") {
          seeks.give(earlier);
          await until(() => owner.phase.value === "reviewing", "the point shows", "host");
        }
        let deliver = (): void => {};
        if (wait === "the lease") deliver = seeks.holdEnd();
        if (wait === "a read posted before") {
          const held = wire.hold("planMetadata");
          void untypedClient(bridge.client).request("planMetadata", { plan: live.planToken });
          deliver = await held;
        }
        const counted = shows(host);
        const ended = end(page);
        now += 5_000;
        if (wait !== "nothing") {
          await pause(20);
          assert.equal(owner.holds.value, true, "(a) the release waits");
          assert.equal(await host.prepareInput(), false, "(a) no input while it waits");
          assert.notEqual(owner.phase.value, null, "(a) the bar stays");
          assert.notEqual(owner.position.value, null, "(a) its status names the point");
          deliver();
        }
        await owner.ended();
        counted.stop();
        await ended;
        // Debug off reaches the script once the release committed (f), and its answer publishes after the release's.
        const released =
          ending === "Debug off"
            ? counted.seen.filter((session) => session.state.debugMode)
            : counted.seen;
        const last = ending === "Debug off" ? (released.at(-1) ?? live) : host.session.value;
        assert.equal(last?.revision, live.revision, "(b) the live publication shows");
        assert.ok(released.length <= 1, "(b) at most one publication");
        if (phase === "reviewing") assert.deepEqual(released, [live], "(b) shown once");
        assert.equal(owner.points.value.length, points, "(c) the points stay");
        assert.equal(seeks.ended, 1, "(d) the seeks end once");
        if (ending === "Return" || ending === "Debug off" || ending === "failed first seek")
          assert.equal(owner.returned.value, ending !== "failed first seek", '(f) "Back to live."');
        if (ending === "Debug off")
          await until(
            () => host.session.value?.state.debugMode === false,
            "(f) the script reads Debug off",
            "host",
          );
        now += 100;
        await host.observe();
        assert.equal(
          host.session.value!.state.observedSessionTimeMs,
          live.state.observedSessionTimeMs + 100,
          "(e) the next observation counts from the release",
        );
      });
    }

/** The ends of a hold whose lineage no longer owns the page, each as the page makes it. */
const REVOKERS = {
  Start: async ({ host, start }: Awaited<ReturnType<typeof started>>) => {
    host.prepare(start);
    await host.activate();
  },
  Continue: async ({ host, bridge }: Awaited<ReturnType<typeof started>>, live: PlayerSession) => {
    assert.ok("planToken" in live && typeof live.planToken === "string");
    host.prepareRestore(
      hostRestoredBuild(
        bridge,
        live.planToken,
        onHost(playerRuntimeKeptStateJson)(live),
        live.events,
      ),
    );
    await host.activate();
  },
  loss: async ({ host, lose }: Awaited<ReturnType<typeof started>>) => {
    lose();
    await until(() => host.stopped.value, "the loss stops the session", "host");
  },
  disposal: async ({ scope }: Awaited<ReturnType<typeof started>>) => scope.stop(),
} as const;

for (const [ending, revoke] of Object.entries(REVOKERS))
  for (const when of ["while a point shows", "while the release waits"] as const)
    test(`revocation: ${ending} ${when}`, async (context) => {
      const page = await started(context);
      const { host, seeks, earlier } = page;
      const { owner } = host.rewind;
      const live = host.session.value!;
      await reviewing(host, seeks, earlier);
      let lease = (): void => {};
      if (when === "while the release waits") {
        lease = seeks.holdEnd();
        owner.returnToLive();
      }
      await revoke(page, live);
      assert.equal(owner.holds.value, false, "(a) the hold ends");
      assert.deepEqual(seeks.released, [earlier], "(b) the state is let go");
      assert.equal(seeks.ended, 1, "(b) the seeks end once, the lease with them");
      const counted = shows(host);
      lease();
      await pause(40);
      counted.stop();
      assert.deepEqual(counted.seen, [], "(c) nothing of the hold shows after it ended");
      if (ending !== "disposal") assert.notEqual(host.session.value, earlier);
    });

test("a late seek's state never shows once a Start, a loss, Return or the Playroom's end came", async (context) => {
  for (const ending of ["Start", "loss", "Return", "disposal"] as const) {
    const page = await started(context);
    const { host, seeks, earlier } = page;
    const { owner } = host.rewind;
    await owner.back(0);
    if (ending === "Return") await backToLive(host);
    else {
      const revoke: (
        page: Awaited<ReturnType<typeof started>>,
        live: PlayerSession,
      ) => Promise<void> = REVOKERS[ending];
      await revoke(page, host.session.value!);
    }
    assert.equal(owner.holds.value, false, `${ending} ends the hold`);
    seeks.give(earlier);
    await until(() => seeks.released.length === 1, "the late state is let go", "host");
    assert.notEqual(host.session.value, earlier, `${ending}: the late state never shows`);
  }
});

test("revocation: a normal-room import that replaces the shown script's saved data, while a point shows", async (context) => {
  browser(context);
  const seeks = standInSeeks();
  // The normal room, whose session uses the script's own saved data.
  const page = await mount(context, seeks, gate(), SCRIPT, "normal");
  const { host, storage } = page;
  const { owner } = host.rewind;
  await answer(host, "One", "first One");
  const earlier = (await mount(context, standInSeeks())).host.session.value!;
  await reviewing(host, seeks, earlier);
  const { scope } = storage.provider;
  const review = await host.reviewSavedDataImport({
    scripts: [{ scope, name: null, photos: [], entries: [{ key: "imported", value: 1 }] }],
    images: [],
  });
  await host.importSavedData(review, new Set([scope]));
  assert.equal(owner.holds.value, false, "(a) the hold ends");
  assert.deepEqual(seeks.released, [earlier], "(b) the state is let go");
  assert.equal(seeks.ended, 1, "(b) the seeks end once");
  assert.notEqual(host.session.value, earlier, "(c) nothing of the hold shows");
});

test("Back after the live Worker was lost is refused as busy", async (context) => {
  const page = await started(context);
  const { host, seeks, lose } = page;
  lose();
  await until(() => host.stopped.value, "the loss stops the session", "host");
  void host.rewind.owner.back(0);
  assert.ok(refusedAsBusy(host), "refused as busy at once");
  assert.equal(host.rewind.owner.holds.value, false);
  assert.equal(seeks.asks.length, 0);
});

test("Back while a keep's store write is under way is refused as busy, and admitted once it ended", async (context) => {
  browser(context);
  const store = memoryKeptRoomStore();
  let release: () => void = () => {};
  let held: Promise<void> | null = null;
  const debugRooms: KeptRoomStore = {
    ...store,
    publish: async (...args) => {
      await held;
      return store.publish(...args);
    },
  };
  const seeks = standInSeeks();
  const { host } = await mount(context, seeks, gate(), SCRIPT, "debug", true, { debugRooms });
  await pause(100);
  held = new Promise((resolve) => (release = resolve));
  await answer(host, "One", "first One");
  await pause(40);
  void host.rewind.owner.back(0);
  assert.ok(refusedAsBusy(host), "refused as busy at once");
  assert.equal(host.rewind.owner.holds.value, false, "refused while the keep writes");
  release();
  await until(
    () => (host.rewind.owner.back(0), host.rewind.owner.holds.value),
    "Back is admitted once the keep ended",
    "host",
  );
});

test("Back while a Storage edit is under way is refused as busy", async (context) => {
  browser(context);
  const seeks = standInSeeks();
  // The normal room, whose saves reach the provider the test holds.
  const { host, storage } = await mount(context, seeks, gate(), SCRIPT, "normal");
  const release = storage.holdWrites();
  const edit = host.editSavedData({ key: "edited", value: 1, expected: undefined });
  await until(() => storage.calls.includes("write edited"), "the edit writes", "host");
  void host.rewind.owner.back(0);
  assert.ok(refusedAsBusy(host), "refused as busy at once");
  assert.equal(host.rewind.owner.holds.value, false);
  release();
  assert.equal((await edit).kind, "saved");
});

test("Back while an import replaces the saved data is refused as busy", async (context) => {
  const { host, seeks, storage } = await started(context);
  const { provider } = storage;
  const replace = provider.replace.bind(provider);
  let release: () => void = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  // EVIDENCE: fixture: the test's own provider, whose replacement it holds.
  (provider as { replace: typeof replace }).replace = async (entries) => {
    await held;
    return replace(entries);
  };
  const review = await host.reviewSavedDataImport({
    scripts: [
      { scope: provider.scope, name: null, photos: [], entries: [{ key: "imported", value: 1 }] },
    ],
    images: [],
  });
  const importing = host.importSavedData(review, new Set([provider.scope]));
  await pause(20);
  void host.rewind.owner.back(0);
  assert.ok(refusedAsBusy(host), "refused as busy at once");
  assert.equal(host.rewind.owner.holds.value, false);
  assert.equal(seeks.asks.length, 0);
  release();
  await importing;
});

test("Back while a draw waits for its chosen outcome is refused as busy", async (context) => {
  browser(context);
  const seeks = standInSeeks();
  const script = SCRIPT.replace(
    "wait 60 s",
    'let roll = randomInteger(1..=6)\nsay "roll ${roll}", instant\nwait 60 s',
  );
  const { host } = await mount(context, seeks, gate(), script, "debug", false, {
    debugForms: true,
  });
  assert.equal(
    (await host.statementSteps.form(host.statementSteps.plan.value!))?.kind,
    "available",
  );
  host.setRandomControl({ sites: [] });
  await answer(host, "One", "first One");
  assert.equal(await host.prepareInput(), true);
  host.update(choose(host.session.value!, "Red"));
  await until(() => host.session.value!.state.randomDraw !== null, "the draw waits", "host");
  void host.rewind.owner.back(0);
  assert.ok(refusedAsBusy(host), "refused as busy at once");
  assert.equal(host.rewind.owner.holds.value, false);
  assert.equal(seeks.asks.length, 0);
});

test("Skip and Advance are unavailable while held at a timed wait, and offered again once released", async (context) => {
  const { host, bridge, scope } = await started(context);
  const debug = scope.run(() => usePlayerDebug(host, { menu: true, autoSkip: false }))!;
  const { owner } = host.rewind;
  await answer(host, "Red", "second Red");
  const time = debug.time.value!;
  const offered = () => [time.canSkip.value, time.canAdvance.value];
  await until(() => bridge.client.idle() && offered().every(Boolean), "Skip and Advance", "host");
  await until(() => (owner.back(0), owner.holds.value), "Back is admitted", "host");
  assert.deepEqual(offered(), [false, false]);
  await backToLive(host);
  assert.deepEqual(offered(), [true, true]);
});

test("input stays refused while the live session shows again and the clock rebases, until the release committed", async (context) => {
  const { host, seeks, earlier } = await started(context);
  const { owner } = host.rewind;
  await reviewing(host, seeks, earlier);
  const lease = seeks.holdEnd();
  owner.returnToLive();
  const atShow: (boolean | Promise<boolean>)[] = [];
  const stop = watch(host.session, () => atShow.push(host.prepareInput()), { flush: "sync" });
  context.after(stop);
  lease();
  await owner.ended();
  stop();
  assert.ok(atShow.length > 0, "the live session showed again");
  assert.ok(!atShow.includes(true), "no input at the restored publication");
  assert.equal(await host.prepareInput(), true, "input once the release committed");
});

test("a keep asked while held keeps nothing then, and keeps the released live session after Return", async (context) => {
  browser(context);
  const store = memoryKeptRoomStore();
  const writes: boolean[] = [];
  let holds = (): boolean | null => null;
  const debugRooms: KeptRoomStore = {
    ...store,
    publish: (...args) => {
      const held = holds();
      if (held !== null) writes.push(held);
      return store.publish(...args);
    },
  };
  const seeks = standInSeeks();
  const { host } = await mount(context, seeks, gate(), SCRIPT, "debug", true, { debugRooms });
  const { owner } = host.rewind;
  await answer(host, "One", "first One");
  await until(() => (owner.back(0), owner.holds.value), "Back is admitted", "host");
  holds = () => owner.holds.value;
  // The page is hidden while held: its keep is asked.
  Object.assign(document, { visibilityState: "hidden" });
  document.dispatchEvent(new Event("visibilitychange"));
  await pause(40);
  assert.deepEqual(writes, [], "nothing kept while held");
  Object.assign(document, { visibilityState: "visible" });
  await backToLive(host);
  await until(() => writes.length > 0, "the keep asked while held is kept", "host");
  assert.deepEqual(writes, [false], "kept once released");
});

// Each arrival while held, crossed with each end and the phase it arrives in (84435 point 5, ruling 85004), its expected
// answer first: part-6/restart/cases.md "Arrivals while held".

/** The debug case keeps a save for automatic recovery. The normal case runs without a save. */
async function crossed(
  context: TestContext,
  room: "debug" | "normal",
  nextConnection?: () => Promise<PlayerBridge>,
) {
  const audio = browser(context);
  const wire = gate();
  const seeks = standInSeeks();
  const script = `playAudio async "bell.mp3"\n${SCRIPT}`;
  const mounting = mount(context, seeks, wire, script, room, room === "debug", {
    resolveAsset: (path) => path,
    ...(nextConnection && { nextConnection }),
  });
  const bell = () => audio.find((element) => element.src.endsWith("bell.mp3"));
  await until(() => bell() !== undefined, "the live audio opens", "host");
  bell()!.dispatchEvent(new Event("loadedmetadata"));
  const page = await mounting;
  await answer(page.host, "One", "first One");
  const other = await mount(context, standInSeeks());
  const live = page.host.session.value!;
  return { ...page, context, wire, seeks, bell, audio, live, earlier: other.host.session.value! };
}
type Crossed = Awaited<ReturnType<typeof crossed>>;

/** How each end comes: whether the live session stays the page's (a release), and the room its page needs. */
const ENDS: Readonly<
  Record<
    string,
    {
      readonly release: boolean;
      readonly room?: "normal";
      readonly end: (page: Crossed) => Promise<void> | void;
    }
  >
> = {
  Return: { release: true, end: ({ host }) => void host.rewind.owner.returnToLive() },
  "Debug off": {
    release: true,
    end: ({ host }) => {
      host.setDebugMode(false);
      host.rewind.owner.debugOff();
    },
  },
  "a failed first seek": { release: true, end: ({ seeks }) => seeks.fail() },
  Start: {
    release: false,
    end: async ({ host, start }) => {
      host.prepare(start);
      await host.activate();
    },
  },
  Continue: {
    release: false,
    end: async ({ host, bridge, live }) => {
      assert.ok("planToken" in live && typeof live.planToken === "string");
      host.prepareRestore(
        hostRestoredBuild(
          bridge,
          live.planToken,
          onHost(playerRuntimeKeptStateJson)(live),
          live.events,
        ),
      );
      await host.activate();
    },
  },
  Stop: { release: false, end: ({ host }) => host.stopUnanswered() },
  "a Playroom error": {
    release: false,
    end: ({ host, context }) => {
      // The Playroom logs the error, which the test does not show.
      context.mock.method(console, "error", () => {});
      host.reportHostError(new Error("A component failed."));
    },
  },
  "an import that replaces the saved data": {
    release: false,
    room: "normal",
    end: async ({ host, storage }) => {
      const { scope } = storage.provider;
      const review = await host.reviewSavedDataImport({
        scripts: [{ scope, name: null, photos: [], entries: [{ key: "imported", value: 1 }] }],
        images: [],
      });
      await host.importSavedData(review, new Set([scope]));
    },
  },
  loss: { release: false, end: ({ lose }) => lose() },
  disposal: { release: false, end: ({ scope }) => scope.stop() },
};

/**
 * What arrives while held: `arrive` makes it come; `held` checks its answer while the hold stands, from the ops posted
 * since its arrival; `after` checks its answer once the hold ended, kept (`released`) or not.
 */
const ARRIVALS: Readonly<
  Record<
    string,
    {
      readonly arrive: (page: Crossed) => Promise<void>;
      readonly held?: (page: Crossed, ops: readonly string[], releasing: boolean) => void;
      readonly after?: (page: Crossed, from: number, released: boolean) => Promise<void>;
    }
  >
> = {
  // Refused before it acts, and nothing of it kept.
  "an answer": { arrive: async ({ host }) => assert.equal(await host.prepareInput(), false) },
  "a permanent button": {
    arrive: async ({ host }) => host.pressPermanentButton(button(host)),
    after: async ({ wire }, from) => {
      await pause(40);
      assert.ok(!wire.ops(from).includes("pressPermanentButton"), "the press is not kept");
    },
  },
  "an image picked": {
    arrive: async ({ host }) => {
      const file = new File([new Uint8Array([137, 80, 78, 71])], "pick.png", { type: "image/png" });
      const stored = await host.images.store(file, { types: null, mime: null });
      assert.deepEqual(stored, { message: "" }, "the file is not read");
    },
  },
  "an observation of the clock": { arrive: async ({ host }) => void (await host.observe()) },
  "the page left and shown again": {
    arrive: async () => {
      window.dispatchEvent(new Event("pagehide"));
      await pause(20);
      window.dispatchEvent(new Event("pageshow"));
    },
  },
  // Set going again from the released state.
  "the page hidden and shown again": {
    arrive: async () => {
      Object.assign(document, { visibilityState: "hidden" });
      document.dispatchEvent(new Event("visibilitychange"));
      await pause(20);
      Object.assign(document, { visibilityState: "visible" });
      document.dispatchEvent(new Event("visibilitychange"));
    },
    // The keep it asked is kept.
    after: async ({ wire, host }, from, released) => {
      if (released && host.rooms.current.value === "debug")
        await until(() => wire.ops(from).includes("captureKeep"), "the keep asked is kept", "host");
    },
  },
  "a live playback error": {
    arrive: async ({ bell }) => void bell()!.dispatchEvent(new Event("error")),
    // Delivered once, to the live session alone.
    after: async ({ wire }, from, released) => {
      if (released)
        await until(
          () => wire.ops(from).includes("reportMediaLoad"),
          "the error reaches the live session",
          "host",
        );
      await pause(60);
      const ops = wire.ops(from);
      assert.equal(ops.filter((op) => op === "reportMediaLoad").length, released ? 1 : 0);
    },
  },
  "a call view asked for": {
    arrive: async ({ host, scope }) => {
      const demand = host.demandCallView();
      scope.run(() => onScopeDispose(() => demand.release()));
    },
    after: async ({ host }, _from, released) => {
      if (released)
        await until(() => host.session.value?.callView != null, "the call view comes", "host");
    },
  },
  // Posted while a point loads or shows, which the parked connection admits; refused once the release began.
  "a read of the connection": {
    arrive: async ({ host, bridge }) => {
      const read = untypedClient(bridge.client).request("planMetadata", {
        plan: host.session.value!.planToken,
      });
      void read.catch(() => {});
    },
    held: (_page, ops, releasing) =>
      assert.equal(ops.includes("planMetadata"), !releasing, "posted only before the release"),
  },
};

const PHASES = ["loading", "shown", "releasing while loading", "releasing while shown"] as const;

for (const [ending, { release, room = "debug", end }] of Object.entries(ENDS))
  for (const phase of PHASES)
    for (const [arriving, { arrive, held, after }] of Object.entries(ARRIVALS)) {
      const shows = phase === "shown" || phase === "releasing while shown";
      const releasing = phase.startsWith("releasing");
      // A failed later seek keeps the point shown: it ends no hold.
      if (ending === "a failed first seek" && shows) continue;
      // While a point shows, the page plays its media: the live session's elements are gone, and no error of theirs
      // comes.
      if (arriving === "a live playback error" && shows) continue;
      test(`arrival: ${arriving} while ${phase} · ${ending}`, async (context) => {
        const page = await crossed(context, room);
        const { host, seeks, wire, earlier, bridge } = page;
        const { owner } = host.rewind;
        await until(() => bridge.client.idle(), "the session is quiet", "host");
        await until(() => (owner.back(0), owner.holds.value), "Back is admitted", "host");
        if (shows) {
          seeks.give(earlier);
          await until(() => owner.phase.value === "reviewing", "the point shows", "host");
        }
        const lease = seeks.holdEnd();
        let ended: Promise<void> | void = undefined;
        // While releasing: the end began, or, for a revocation, a Return.
        if (releasing) {
          ended = release ? end(page) : void owner.returnToLive();
          await until(
            () => owner.releasing.value || !owner.holds.value,
            "the release begins",
            "host",
          );
          assert.equal(owner.releasing.value, true, "the release waits for the lease");
        }
        const from = wire.length;
        await arrive(page);
        await pause(20);
        assert.equal(owner.holds.value, true, "(a) the hold stands");
        assert.deepEqual(
          refused(wire, from).filter((op) => op !== "planMetadata"),
          [],
          "(a) nothing it asks for reaches the held session",
        );
        held?.(page, wire.ops(from), releasing);
        assert.equal(await host.prepareInput(), false, "(a) no input while held");
        if (!releasing || !release) ended = end(page);
        lease();
        await ended;
        await owner.ended();
        assert.equal(owner.holds.value, false, "(b) the hold ended");
        assert.equal(seeks.ended, 1, "(b) the seeks end once");
        await after?.(page, from, release);
      });
    }

// The person's device, not the session (ruling 85531): a camera switched, or reopened by the page, while held stays as
// chosen after Back to live, with one stream open.

/** A camera's video track as the session camera uses it. */
class CameraTrack extends EventTarget {
  readonly kind = "video";
  readonly label = "camera";
  readyState = "live";
  constructor(readonly id: string) {
    super();
  }
  stop() {
    this.readyState = "ended";
  }
  getSettings() {
    return { deviceId: this.id };
  }
}

/** A browser with two cameras whose streams the test sees, and the Playroom's stored preferences. */
function cameras(context: TestContext) {
  browser(context);
  const tracks: CameraTrack[] = [];
  const saved = new Map<string, string>();
  const replace = (name: string, value: unknown) => {
    const previous = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    context.after(() => {
      if (previous) Object.defineProperty(globalThis, name, previous);
      else Reflect.deleteProperty(globalThis, name);
    });
  };
  const devices = ["front", "back"].map((deviceId) => ({
    kind: "videoinput",
    deviceId,
    label: deviceId,
  }));
  replace("navigator", {
    mediaDevices: Object.assign(new EventTarget(), {
      getUserMedia: async ({
        video,
      }: {
        readonly video: { readonly deviceId?: { readonly exact?: string } };
      }) => {
        const track = new CameraTrack(video.deviceId?.exact ?? "front");
        tracks.push(track);
        return { getTracks: () => [track] };
      },
      enumerateDevices: async () => devices,
    }),
  });
  const storage = {
    getItem: (key: string) => saved.get(key) ?? null,
    setItem: (key: string, value: string) => void saved.set(key, value),
    removeItem: (key: string) => void saved.delete(key),
  };
  Object.assign(window, { localStorage: storage });
  replace("localStorage", storage);
  const live = () => tracks.filter((track) => track.readyState === "live").map((track) => track.id);
  return { tracks, saved, live };
}

/** A page whose script shows the camera on the Stage, past its first ask, with the camera granted. */
async function cameraPage(context: TestContext) {
  const seeks = standInSeeks();
  const page = await mount(
    context,
    seeks,
    undefined,
    `showCamera stage\n${SCRIPT}`,
    "debug",
    false,
    { capabilities: { camera: true } },
  );
  await answer(page.host, "One", "first One");
  return page;
}

test("a camera switched while held is the chosen one after Back to live, its stream the only one open", async (context) => {
  const { saved, live } = cameras(context);
  const { host, bridge } = await cameraPage(context);
  const { owner } = host.rewind;
  await until(
    () => bridge.client.idle() && host.cameraChoice.switchLabel.value !== null,
    "the camera switch",
    "host",
  );
  await until(() => (owner.back(0), owner.holds.value), "Back is admitted", "host");
  await host.cameraChoice.switchCamera();
  await backToLive(host);
  assert.equal(host.viewfinder.value?.id, "back");
  assert.deepEqual(live(), ["back"], "one stream open, the chosen camera's");
  assert.ok([...saved.values()].includes("back"), "the chosen camera is the preference");
});

test("a camera that ended while the page was hidden and held opens again once, and is the one open after Back to live", async (context) => {
  const { tracks, live } = cameras(context);
  const { host, bridge } = await cameraPage(context);
  const { owner } = host.rewind;
  await until(() => bridge.client.idle() && tracks.length === 1, "the camera", "host");
  await until(() => (owner.back(0), owner.holds.value), "Back is admitted", "host");
  Object.assign(document, { visibilityState: "hidden" });
  tracks[0]!.stop();
  tracks[0]!.dispatchEvent(new Event("ended"));
  Object.assign(document, { visibilityState: "visible" });
  window.dispatchEvent(new Event("pageshow"));
  await until(() => tracks.length === 2, "the camera opens again", "host");
  await backToLive(host);
  assert.deepEqual(live(), ["front"], "one stream open");
  assert.equal(host.viewfinder.value?.id, "front");
});
