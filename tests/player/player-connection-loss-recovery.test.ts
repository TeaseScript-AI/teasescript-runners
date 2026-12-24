import "../helpers/player/animation-frames.js";
import assert from "node:assert/strict";
import test, { before, type TestContext } from "node:test";
import { effectScope, watch, type Ref } from "vue";

import {
  memoryKeptRoomStore,
  memoryKeptSessionStore,
  type KeptRoomStore,
  type KeptSessionStore,
  type SessionImports,
} from "../../player/persistence/kept-sessions.js";
import type { StorageBundle } from "../../player/persistence/storage-transfer.js";
import type { ScriptStorageProvider } from "../../player/persistence/script-storage.js";
import type { PackageBuild, PrepareResult } from "../../player/engine-bridge/player-ops.js";
import type { PlayerBridge } from "../../player/runtime/player-bridge.js";
import { validatedPlanSha256 } from "../../src/runtime/debug/source-sidecar.js";
import { waitingPlan } from "../helpers/generated-waiting/waiting-side.js";
import { buildOfPlan } from "../helpers/player/generated-builds.js";
import type { PlayerRuntimeSessionOptions } from "../../player/runtime/runtime-adapter.js";
import type { PlayerSession } from "../../player/runtime/runtime-view.js";
import {
  recoveryKind,
  type LossState,
  type Recovery,
  type ShownStatus,
} from "../../player/vue/src/session/activation/recoveryKind.js";
import { workerLossOf } from "../../player/vue/src/session/activation/workerLoss.js";
import { restartReport } from "../../player/vue/src/session/activation/restarts.js";
import {
  BridgeLostError,
  type BridgeRequestError,
  type SectionSend,
} from "../../player/engine-bridge/client.js";
import type { SessionTransfer } from "../../player/persistence/session-transfer.js";
import type {
  ComposerDescriptor,
  ComposerState,
  FormDraft,
} from "../../player/vue/src/interaction/useComposerState.js";
import { coverageGaps, product, type Coordinates } from "../helpers/family-coverage.js";
import { readForImport, type SessionRead } from "../helpers/player/transfer-read.js";
import { presentedAction, runtimeInput } from "../helpers/player/player-input.js";
import { memoryStorage } from "../helpers/player/storage-host.js";
import { importStorage } from "../helpers/player/import-storage.js";
import { playerRuntimeCalls, playerRuntimeForeground } from "../../player/runtime/runtime-view.js";
import { loadPlayerModule } from "../helpers/player-modules.js";
import {
  preparedByPage,
  scriptSource,
  serveScripts,
  type PlanStart,
} from "../helpers/prepared-plan.js";
import { fixedStartSeeds } from "../helpers/player/start-seed.js";
import {
  loadTopology,
  rerunRegistry,
  TOPOLOGIES,
  topologyConnections,
  until,
  type Topology,
  type TopologyBridge,
  type TopologyConnections,
  checkpointStateText,
  withinHostTime,
} from "../helpers/player/worker-topology.js";

/*
 * What the player sees and can do after the engine's connection is lost (#1897): the Playroom restarts the session by
 * itself from its save (#5955); otherwise the stop offers Continue or Start again, and the click replaces the connection.
 * `recoveryKind`'s family decides what the loss leaves to recover; the rows run the real composable on a Worker
 * (`worker-topology.ts`), its replacements from a factory of Workers that counts its calls.
 */

// `recoveryKind`'s family: every feasible state at the loss, each with what it leaves to recover.

const AXES = {
  disposed: ["no", "yes"],
  replaceable: ["yes", "no"],
  shown: ["none", "ready", "running", "waiting", "halted", "failed"],
  errorStopped: ["no", "yes"],
  inspecting: ["no", "yes"],
  clicking: ["none", "start", "continue"],
  prepared: ["none", "start", "continue"],
} as const;

/** The feasible states: a click under way cleared the session shown and the prepared activation. */
const feasible = (state: Coordinates) =>
  state.clicking === "none" || (state.shown === "none" && state.prepared === "none");

function optional<T extends string>(value: string): T | null {
  if (value === "none") return null;
  // EVIDENCE: fixture: each axis value but "none" is a member of the field's type (`AXES`).
  return value as T;
}

function lossState(state: Coordinates): LossState {
  return {
    disposed: state.disposed === "yes",
    replaceable: state.replaceable === "yes",
    shown: optional<ShownStatus>(state.shown!),
    errorStopped: state.errorStopped === "yes",
    inspecting: state.inspecting === "yes",
    clicking: optional<"start" | "continue">(state.clicking!),
    prepared: optional<"start" | "continue">(state.prepared!),
  };
}

/** The oracle, from the specification's sentences. */
function expected(state: Coordinates): Recovery | null {
  const { clicking, prepared } = lossState(state);
  // Nothing recovers on an unmounted page, or where no fresh connection can prepare the script again.
  if (state.disposed === "yes" || state.replaceable === "no") return null;
  // A Start or Continue lost before its session showed: the start page offers it again.
  if (clicking !== null) return { kind: clicking, shown: true };
  // A session that runs or waits, or a state inspected in place of the live one, stops with the kept-point offer.
  // Behind the open dialog of an error of the Playroom, that offer waits until it closes (#3143).
  if (state.inspecting === "yes" || ["ready", "running", "waiting"].includes(state.shown!))
    return { kind: state.errorStopped === "yes" ? "held" : "kept" };
  // A session that ended keeps its end.
  if (state.shown === "halted" || state.shown === "failed") return { kind: "ended" };
  // A start page lost before its click stays as it is; one not yet prepared is no session's.
  return prepared === null ? null : { kind: prepared, shown: false };
}

test("a lost Worker's place carries its age only as the last publication, from that reply, and Last answer only without one", () => {
  const lost = new BridgeLostError("lost", {
    at: 9_000,
    unanswered: null,
    lastAnswer: 8_000,
    lastPublication: { session: "s1", revision: 4, at: 6_000 },
  });
  const shown = (revision: number) => ({
    id: "s1",
    revision,
    place: { path: "main.tease", line: 3 },
    calls: null,
  });
  const rows = (final: ReturnType<typeof shown> | null) => {
    const loss = workerLossOf(lost, final);
    return [loss?.place?.line ?? null, loss?.placeAgeMs ?? null, loss?.lastAnswerMs ?? null];
  };
  assert.deepEqual(rows(shown(4)), [3, 3_000, null]);
  assert.deepEqual(rows(shown(3)), [3, null, 1_000], "an earlier publication shows no age");
  assert.deepEqual(rows(null), [null, null, 1_000]);
});

test("recoveryKind gives each feasible state at the loss what it leaves to recover", () => {
  const states = product(AXES).filter(feasible);
  const observed: Coordinates[] = [];
  for (const state of states) {
    assert.deepEqual(recoveryKind(lossState(state)), expected(state), JSON.stringify(state));
    observed.push(state);
  }
  assert.deepEqual(coverageGaps(states, observed, { tuples: true }), []);
});

test("recoveryKind gives an undeclared status of the shown session nothing to recover: the error stop", () => {
  const state = {
    ...lossState({
      disposed: "no",
      replaceable: "yes",
      shown: "none",
      errorStopped: "no",
      inspecting: "no",
      clicking: "none",
      prepared: "start",
    }),
    // EVIDENCE: fixture: a status no runtime version gives, as a state the page cannot classify.
    shown: "paused" as ShownStatus,
  };
  assert.equal(recoveryKind(state), null);
});

// The composable, on a Worker.

interface RecoveryHost {
  readonly session: Readonly<Ref<PlayerSession | null>>;
  readonly stopped: Readonly<Ref<boolean>>;
  /** The chat the shown session belongs to: the composer's text stays within one. */
  readonly chat: Readonly<Ref<number>>;
  readonly hostError: Readonly<Ref<string | null>>;
  readonly activation: Readonly<Ref<"start" | "continue" | null>>;
  readonly recovery: Readonly<
    Ref<{ readonly offer: "start" | "continue"; readonly where: "session" | "page" } | null>
  >;
  readonly lossError: Readonly<Ref<{ readonly name: string; readonly message: string } | null>>;
  /** What the stop dialog's loss came after (#5955). */
  readonly lossAfter: Readonly<Ref<"restart" | "failedRestart" | null>>;
  /** Every loss while the page is open, a held one once it took its turn, which the restart rows' Details list. */
  readonly restartLog: Readonly<Ref<readonly { readonly outcome: string; readonly at: number }[]>>;
  readonly notices: Readonly<
    Ref<
      readonly {
        readonly key: string;
        readonly level: string;
        readonly message: string;
        readonly toast?: false;
        readonly action?: { readonly label: string };
      }[]
    >
  >;
  /** `WorkerLoss` (`useSessionActivation.ts`), the parts the rows read. */
  readonly workerLoss: Readonly<
    Ref<{
      readonly place: { readonly path: string; readonly line: number } | null;
      readonly placeAgeMs: number | null;
      readonly calls: readonly { readonly name: string }[] | null;
      readonly unanswered: { readonly op: string; readonly waitedMs: number } | null;
      readonly lastAnswerMs: number | null;
    } | null>
  >;
  demandCallView(): { release(): void };
  recoveryToStartPage(): void;
  reportHostError(error: unknown): void;
  stopDialogOpened(open: boolean): void;
  readonly connectionLosses: Readonly<Ref<number>>;
  readonly bridge: Promise<PlayerBridge>;
  loadScriptStorage(): Promise<void>;
  prepareGeneratedPackage(
    id: string,
    plan: string,
  ): Promise<{
    readonly result: {
      readonly kind: string;
      readonly plan?: string;
      readonly metadata?: { readonly camera: boolean };
    };
  }>;
  prepareScript(plan: string, create: PlanStart): Promise<void>;
  /** The host's Start of `create` (`PlayerSessionStart`), shown on the start page. */
  prepare(create: PlanStart): void;
  activate(): Promise<void>;
  /** Observes the time elapsed; `null` when there was no observation. */
  observe(): Promise<PlayerSession | null>;
  toStartPage(): Promise<void>;
  exportSession(): Promise<{ readonly transfer: SessionTransfer }>;
  readTransfer(input: {
    readonly bytes: Uint8Array<ArrayBuffer>;
  }): Promise<{ readonly kind: string }>;
  reviewSavedDataImport(
    bundle: StorageBundle,
  ): Promise<{ readonly scripts: readonly { readonly shown: boolean }[] }>;
  importSavedData(review: unknown, chosen: ReadonlySet<string>): Promise<void>;
  readonly canImportSavedData: Readonly<Ref<boolean>>;
  readonly rooms: { readonly current: Readonly<Ref<string>> };
  /** Debug on or off; on in the normal room moves a running session to the debug room as a copy. */
  setDebugMode(enabled: boolean): void;
  reviewSessionImport(transfer: SessionRead): Promise<ImportReview>;
  importSession(review: ImportReview): Promise<void>;
  discardSessionReview(transfer: SessionRead): void;
  readonly inputSection: unknown;
  readonly permanentButtons: Readonly<Ref<readonly { readonly buttonId: number }[]>>;
  pressPermanentButton(buttonId: number): Promise<void>;
  readonly lock: {
    readonly dialog: Readonly<Ref<{ readonly dialog: { readonly kind: string } } | null>>;
    submit(input: { readonly password: string; readonly timeLockMs: null }): void;
  };
  scriptStorageOptions(): PlayerRuntimeSessionOptions;
}
/** The composable's review of a session to import, which only `importSession` reads. */
interface ImportReview {
  readonly transfer: SessionRead;
}
let usePlayerSession: (options: {
  readonly bridge: Promise<PlayerBridge>;
  readonly nextConnection?: () => Promise<PlayerBridge>;
  readonly capabilities?: { readonly camera: boolean };
  readonly scriptStorage?: ScriptStorageProvider;
  readonly keptSessions?: KeptSessionStore;
  readonly debugRooms?: KeptRoomStore;
  readonly sessionImports?: SessionImports;
  readonly room?: "normal" | "debug";
}) => RecoveryHost;
let composerModule: {
  readonly useComposerState: (host: {
    readonly draft: (draft: FormDraft) => Promise<boolean>;
    readonly holdDrafts: () => boolean;
  }) => ComposerState;
  readonly composerDescriptor: (shown: {
    readonly session: PlayerSession | null;
    readonly reset: number;
    readonly chat: number;
    readonly foreground: ReturnType<typeof playerRuntimeForeground>;
    readonly form: null;
    readonly lock: null;
    readonly consumed: null;
  }) => ComposerDescriptor;
  readonly descriptorKey: (next: ComposerDescriptor) => string;
};
/** The composable's own refusal class, from the same modules it uses. */
let RequestError: typeof BridgeRequestError;

before(async () => {
  const module = await loadPlayerModule("player/vue/src/session/usePlayerSession.ts");
  // EVIDENCE: validation: Vite loaded the real source module; this is its host API.
  usePlayerSession = module.usePlayerSession as typeof usePlayerSession;
  const composer = await loadPlayerModule("player/vue/src/interaction/useComposerState.ts");
  // EVIDENCE: validation: Vite loaded the real source module; these are its exports.
  composerModule = composer as typeof composerModule;
  const client = await loadPlayerModule("player/engine-bridge/client.ts");
  // EVIDENCE: validation: Vite loaded the real source module; this is its export.
  RequestError = client.BridgeRequestError as typeof BridgeRequestError;
  await loadTopology();
});

/** Each audio element the composable made, in order: one loads once a row dispatches its `loadedmetadata`. */
const audios: EventTarget[] = [];

/** The browser surface the composable uses: a page, and audio elements that load only when a row says. */
function browser(context: TestContext) {
  audios.length = 0;
  const surface = {
    document: Object.assign(new EventTarget(), { visibilityState: "visible" }),
    window: new EventTarget(),
    Audio: class extends EventTarget {
      constructor() {
        super();
        audios.push(this);
      }
      src = "";
      preload = "";
      volume = 1;
      duration = 3;
      paused = true;
      ended = false;
      currentTime = 0;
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
}

/** The host errors the Playroom logs. */
function hostErrorLog(context: TestContext) {
  const errors: string[] = [];
  const log = console.error;
  console.error = (...args: unknown[]) => void errors.push(String(args[0]));
  context.after(() => void (console.error = log));
  return () => errors.filter((line) => line.includes("host error")).length;
}

const turns = async (count: number) => {
  for (let turn = 0; turn < count; turn++) await new Promise((resolve) => setTimeout(resolve, 5));
};

const SCOPE = "recovery";
/** A question the session is kept at, then a line after the answer. */
const KEEPS_AT_A_QUESTION =
  'say "Hello", instant\nlet pick = askChoice "Go"\nsay "after", instant\nexit';

/**
 * The real composable on `topology` with a factory of fresh connections, its page prepared as a hosted page's
 * (`preparedByPage`) and, with `kept`, keeping its session there. Without `replaceable`, it is given the bridge
 * without a factory, as a host that offers none.
 */
async function page(
  context: TestContext,
  topology: Topology,
  {
    kept = memoryKeptSessionStore(),
    debugRooms,
    script = KEEPS_AT_A_QUESTION,
    replaceable = true,
    storage,
    imports,
    camera = false,
    room = "normal",
    withoutCrypto = false,
    media = false,
  }: {
    kept?: KeptSessionStore;
    debugRooms?: KeptRoomStore;
    script?: string;
    replaceable?: boolean;
    storage?: ScriptStorageProvider;
    imports?: SessionImports;
    camera?: boolean;
    room?: "normal" | "debug";
    /** A browser without WebCrypto, whose lock steps answer by themselves. */
    withoutCrypto?: boolean;
    /** Whether the package's media files resolve, so that a sound's element loads its source. */
    media?: boolean;
  } = {},
) {
  browser(context);
  const hostErrors = hostErrorLog(context);
  // Every connection's Worker, the fresh ones included, is given the builds served when it is constructed.
  serveScripts(script, KEEPS_AT_A_QUESTION);
  const connections = await topologyConnections(context, topology);
  const scriptStorage: ScriptStorageProvider = storage ?? {
    scope: SCOPE,
    load: async () => [],
    write: async () => {},
    replace: async () => {},
    clear: async () => {},
  };
  const scope = effectScope();
  // The lock's host reads WebCrypto as the composable is set up.
  const subtle = Object.getOwnPropertyDescriptor(crypto, "subtle");
  if (withoutCrypto)
    Object.defineProperty(crypto, "subtle", { value: undefined, configurable: true });
  let player: ReturnType<typeof usePlayerSession>;
  try {
    player = scope.run(() =>
      usePlayerSession({
        bridge: Promise.resolve(connections.first.bridge),
        ...(replaceable && { nextConnection: () => connections.next() }),
        scriptStorage,
        keptSessions: kept,
        ...(debugRooms && { debugRooms }),
        ...(imports && { sessionImports: imports }),
        capabilities: { camera },
        ...(media && { resolveAsset: (path: string) => `asset:${path}` }),
        room,
      }),
    )!;
  } finally {
    if (withoutCrypto) {
      if (subtle) Object.defineProperty(crypto, "subtle", subtle);
      else Reflect.deleteProperty(crypto, "subtle");
    }
  }
  context.after(() => scope.stop());
  await player.loadScriptStorage();
  connections.first.assertTopology();
  const prepared = await preparedByPage(player, script);
  const plan = prepared.result.plan;
  assert.ok(plan !== undefined, "the script was prepared");
  // The session's saves go to the page's script storage, as the hosted page starts it.
  const start: PlanStart = {
    plan,
    issuer: await player.bridge,
    options: () => ({ ...player.scriptStorageOptions(), wallClockMs: 0 }),
  };
  await player.prepareScript(plan, start);
  return { connections, player, kept, hostErrors, scope, start };
}

// How long a fresh connection may take to open: a real Worker's start, which the host's load decides, so it is bounded
// in time rather than in `until`'s short turns. Measured: about 0.1 s on an idle desktop, up to about 1 s on a loaded
// queue host.
const OPENING_MS = 30_000;

/**
 * Arms `step` on the next fresh connection, as `armNext` does, and resolves with that connection once it opened and its
 * step began.
 */
function nextOpened(
  connections: TopologyConnections,
  step: (fresh: TopologyBridge) => void | Promise<void>,
): Promise<TopologyBridge> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("never: the fresh connection")), OPENING_MS);
    timer.unref();
    connections.armNext((fresh) => {
      clearTimeout(timer);
      resolve(fresh);
      return step(fresh);
    });
  });
}

/** Whether `connection` still answers a request, sent through its client as it was made. */
function answering(connection: TopologyBridge): () => Promise<boolean> {
  const client = connection.bridge.client;
  const request = client.request.bind(client);
  return () =>
    request("prepare", { source: scriptSource(KEEPS_AT_A_QUESTION) }).then(
      () => true,
      () => false,
    );
}

/** Waits until the session shows its question, and the store keeps it there. */
async function keptAtTheQuestion(player: RecoveryHost, kept: KeptSessionStore) {
  await until(
    () => player.session.value?.state.foregroundAction != null,
    "the question shows",
    "step",
  );
  // The keep follows the host's capture of the session, which a Worker gives in its own time.
  for (const within = withinHostTime(); ;) {
    const stored = await kept.session(SCOPE);
    if (stored !== null && stored.events.length > 0) return stored;
    assert.ok(within(), "the session was not kept");
    await turns(1);
  }
}

/** `store`, with a count of the saves it stored. */
function countingSaves<S extends KeptSessionStore>(store: S): S & { saves(): number } {
  let saves = 0;
  return {
    ...store,
    async publish(...call: Parameters<KeptSessionStore["publish"]>) {
      await store.publish(...call);
      saves += 1;
    },
    saves: () => saves,
  };
}

/** Waits until the session shows its question and `store` stored a save after its first `before`. */
async function savedAgain(player: RecoveryHost, store: { saves(): number }, before: number) {
  await until(
    () => !player.stopped.value && player.session.value?.state.foregroundAction != null,
    "the question shows",
    "host",
  );
  await until(() => store.saves() > before, "the question's save", "host");
}

/** Whether `player` shows a session that runs or waits on the connection `connections` opened last. */
async function onTheFreshConnection(player: RecoveryHost, connections: TopologyConnections) {
  assert.equal(await player.bridge, connections.current().bridge, "the current connection");
  assert.notEqual(connections.current(), connections.first);
  connections.current().assertTopology();
}

/**
 * Loses the session at its kept question, lets the Playroom's own restart show it again on a fresh connection, and loses
 * that one at the same place: a second loss before the session moved on opens the stop dialog, whose click recovers
 * (#5955).
 */
async function lostAgain(player: RecoveryHost, connections: TopologyConnections) {
  await connections.first.lose();
  await until(
    () =>
      connections.calls() === 1 &&
      !player.stopped.value &&
      player.session.value?.state.foregroundAction != null,
    "the restarted question",
    "host",
  );
  const before = mark(player, connections);
  await connections.current().lose();
  await offered(player, connections, before, "the offer", "step");
}

/** What a recovery had done when a loss or a click began: the losses' outcomes and the replacement Workers requested. */
interface RecoveryMark {
  readonly outcomes: readonly string[];
  readonly calls: number;
}

/** A mark taken just before a loss or a recovery click, from which `sinceMark` tells what that one led to. */
function mark(player: RecoveryHost, connections: TopologyConnections): RecoveryMark {
  return {
    outcomes: player.restartLog.value.map(({ outcome }) => outcome),
    calls: connections.calls(),
  };
}

/** What happened since `before`: the outcomes added or changed, and the replacement Workers requested. */
function sinceMark(
  player: RecoveryHost,
  connections: TopologyConnections,
  before: RecoveryMark,
): string {
  const outcomes = player.restartLog.value.flatMap(({ outcome }, at) => {
    const was = before.outcomes[at];
    if (was === undefined) return [outcome];
    return was === outcome ? [] : [`${outcome} (was ${was})`];
  });
  return `since the loss or click: outcomes ${outcomes.join(", ") || "none"}; replacement Workers requested: ${connections.calls() - before.calls}`;
}

/**
 * Waits for the recovery offer; one that never shows says what the loss or click marked by `before` led to instead
 * (`sinceMark`).
 */
function offered(
  player: RecoveryHost,
  connections: TopologyConnections,
  before: RecoveryMark,
  label: string,
  on: "step" | "host",
): Promise<void> {
  return until(
    () => player.recovery.value !== null,
    () => `${label} (${sinceMark(player, connections, before)})`,
    on,
  );
}

/** Loses the session at its kept question and waits until the Playroom's own restart shows it on a fresh connection. */
async function restarted(player: RecoveryHost, connections: TopologyConnections) {
  const calls = connections.calls();
  await connections.current().lose();
  await until(
    () =>
      connections.calls() === calls + 1 &&
      !player.stopped.value &&
      player.session.value?.state.foregroundAction != null,
    "the restarted question",
    "host",
  );
  assert.equal(player.recovery.value, null, "no dialog");
}

const RERUN = rerunRegistry({
  "running, nothing kept": TOPOLOGIES,
  "waiting at a kept point": TOPOLOGIES,
  "a deleted prefill after the recovery": TOPOLOGIES,
  "a Start lost before its session showed": TOPOLOGIES,
  "a start page lost before its click": TOPOLOGIES,
  "a fresh connection that cannot open": TOPOLOGIES,
  "a kept point gone before the click": TOPOLOGIES,
  "no fresh connection": TOPOLOGIES,
  "after exit": TOPOLOGIES,
  "after a Playroom error": TOPOLOGIES,
  "while a Playroom error stop waits": TOPOLOGIES,
  "after a closed Playroom error came again": TOPOLOGIES,
  "after a Playroom error during its own restart": TOPOLOGIES,
  "a second loss during the preparation": TOPOLOGIES,
  "unmounted during the replacement": TOPOLOGIES,
  "a session import read before the loss": TOPOLOGIES,
  "a keep's publish under way at the loss": TOPOLOGIES,
  "the reload witness": TOPOLOGIES,
  "a refused keep after a recovered Continue": TOPOLOGIES,
  "a session review finishing after the loss": TOPOLOGIES,
  "an old review beside a fresh ticket": TOPOLOGIES,
  "a live Debug copy after a restart": TOPOLOGIES,
  "Exit after a restart and the end": TOPOLOGIES,
  "a script error after a restart": TOPOLOGIES,
  "a second loss during restoreKept": TOPOLOGIES,
  "a second loss during beginRecording": TOPOLOGIES,
  "a second loss during continue": TOPOLOGIES,
  "the camera of a rejected replacement": TOPOLOGIES,
  "the camera of a second loss during the preparation": TOPOLOGIES,
  "the camera of a replaced generated build": TOPOLOGIES,
  "a package prepared again with another plan": TOPOLOGIES,
  "a refused begin of a recovery": TOPOLOGIES,
  "a prepared Continue lost before its click": TOPOLOGIES,
  "a Continue lost before its session showed": TOPOLOGIES,
  "running before the first keep": TOPOLOGIES,
  "an unreadable kept record": TOPOLOGIES,
  "a kept store that cannot be read": TOPOLOGIES,
  "a second loss during start": TOPOLOGIES,
  "a failed package prepare": TOPOLOGIES,
  "an ended record at the offer": TOPOLOGIES,
  "a record with refused events at the offer": TOPOLOGIES,
  "an unreadable record before the Continue click": TOPOLOGIES,
  "an ended record before the Continue click": TOPOLOGIES,
  "a kept point appearing before a Start again click": TOPOLOGIES,
  "a discarded review": TOPOLOGIES,
  "a rejected preparation": TOPOLOGIES,
  "unmounted while the fresh connection prepares": TOPOLOGIES,
  "the host's prepare and activate while a candidate opens": TOPOLOGIES,
  "the host's prepare and activate while a candidate prepares": TOPOLOGIES,
  "unmounted after a recovery": TOPOLOGIES,
  "an earlier click's exit beside a later click's connection": TOPOLOGIES,
  "a lost answer": TOPOLOGIES,
  "a line said again after the restart": TOPOLOGIES,
  "an observation unanswered at the loss": TOPOLOGIES,
  "a loss after the session moved on": TOPOLOGIES,
  "a restart that cannot open": TOPOLOGIES,
  "a restart lost after its restore": TOPOLOGIES,
  "an answer that presents the next question": TOPOLOGIES,
  "a long wait on a hidden page": TOPOLOGIES,
  "a wait shorter than the interval": TOPOLOGIES,
  "a permanent button's press": TOPOLOGIES,
  "a lock dialog's submission": TOPOLOGIES,
  "a new Start over an earlier run's save": TOPOLOGIES,
  "a save changed before the restore": TOPOLOGIES,
  "an automatic lock step": TOPOLOGIES,
  "an earlier save of the same run": TOPOLOGIES,
  "a tab opened at once or by the player": TOPOLOGIES,
  "an answer during the save's write": TOPOLOGIES,
  "a refused lock submission sent again": TOPOLOGIES,
  "a sound's first save": TOPOLOGIES,
});

RERUN.rows(
  "running, nothing kept",
  "a lost session with no kept point offers Start again, and only the click replaces the connection; the Start's session counts its own restarts",
  async (context, topology, end) => {
    const { connections, player, hostErrors, kept } = await page(context, topology, {
      // A question before any keep: the session is not kept until it shows one.
      kept: memoryKeptSessionStore(),
      script: 'let pick = askChoice "Go"\nexit',
    });
    // Its first keep is held: nothing is kept when the connection is lost.
    connections.first.hold("captureKeep");
    await player.activate();
    await connections.first.held();
    const chat = player.chat.value;
    const before = mark(player, connections);
    await connections.first.lose();
    connections.first.release();
    await offered(player, connections, before, "the offer", "step");
    assert.deepEqual(player.recovery.value, { offer: "start", where: "session" });
    assert.equal(player.hostError.value, null, "no error stop");
    // The stop dialog's Technical details name a request the Worker never answered.
    assert.ok(player.workerLoss.value?.unanswered != null);
    assert.equal(player.connectionLosses.value, 1);
    await turns(10);
    assert.equal(connections.calls(), 0, "nothing reconnects without a click");
    await player.activate();
    await until(
      () => player.session.value?.state.foregroundAction != null,
      "the new question",
      "step",
    );
    assert.equal(connections.calls(), 1);
    await onTheFreshConnection(player, connections);
    assert.notEqual(player.chat.value, chat, "Start begins another chat, with an empty composer");
    assert.equal(player.recovery.value, null);
    assert.equal(player.workerLoss.value, null, "the fresh connection ends the loss's facts");
    assert.equal(player.hostError.value, null);
    assert.equal(hostErrors(), 1, "the loss alone is logged, for the developer");
    // Its first loss, at the point where the earlier run was lost, restarts it by itself.
    await keptAtTheQuestion(player, kept);
    await restarted(player, connections);
    assert.deepEqual(restartRows(player), ["restarted: The Playroom restarted after an error."]);
    return end();
  },
);

RERUN.rows(
  "waiting at a kept point",
  "a session lost again at a kept point offers Continue from it, also on the start page after Exit, and the click continues it on a fresh connection",
  async (context, topology, end) => {
    // Its question inside a function, which Debug's Now view shows as a call.
    const { connections, player, kept } = await page(context, topology, {
      script:
        'function ask {\n  let pick = askChoice "Go"\n}\nsay "Hello", instant\nask()\nsay "after", instant\nexit',
    });
    await player.activate();
    const stored = await keptAtTheQuestion(player, kept);
    const demand = player.demandCallView();
    await until(() => playerRuntimeCalls(player.session.value!) !== null, "the calls", "step");
    const transcript = player.session.value!.transcriptEntries.length;
    const chat = player.chat.value;
    // The Playroom's own restart shows it again from its save, in the same chat, its calls viewed as before, and the
    // bell's quiet row says so; a second loss there opens the dialog.
    await restarted(player, connections);
    await onTheFreshConnection(player, connections);
    assert.equal(player.chat.value, chat);
    assert.deepEqual((await kept.session(SCOPE))?.events, stored.events, "the save continued");
    const row = player.notices.value.find((notice) => notice.key === "restarted");
    assert.deepEqual(
      { level: row?.level, toast: row?.toast, action: row?.action?.label },
      { level: "info", toast: false, action: "Details" },
    );
    assert.deepEqual(outcomes(player), ["restarted"]);
    await until(
      () => playerRuntimeCalls(player.session.value!) !== null,
      "the calls again",
      "step",
    );
    // Its keep as it shows has its reply: nothing is unanswered at the loss.
    await until(() => connections.current().unanswered() === 0, "the restart's keep", "host");
    const before = mark(player, connections);
    await connections.current().lose();
    await offered(player, connections, before, "the offer", "step");
    assert.deepEqual(player.recovery.value, { offer: "continue", where: "session" });
    // The stopped session stays shown under the stop dialog, whose Technical details name the loss.
    assert.ok(player.session.value !== null);
    assert.equal(player.lossError.value?.name, "BridgeLostError");
    // With nothing unanswered, they give where the session waited, as the engine's last word with its time, and its
    // calls.
    const loss = player.workerLoss.value;
    assert.ok(loss !== null);
    assert.deepEqual(loss.place, { path: "main.tease", line: 2 });
    assert.deepEqual(
      loss.calls?.map((call) => call.name),
      ["ask"],
    );
    assert.equal(loss.unanswered, null);
    assert.ok(loss.placeAgeMs !== null && loss.lastAnswerMs === null);
    demand.release();
    assert.deepEqual(restartRows(player), ["restarted: The Playroom restarted after an error."]);
    // Its Exit shows the start page with the same offer, and withdraws the restart's row; nothing restarts without the
    // click.
    player.recoveryToStartPage();
    assert.deepEqual(restartRows(player), []);
    // Not `assert.equal(…, null)`, which would narrow the session to `null` for the rest of the row.
    assert.equal(player.session.value === null, true);
    assert.deepEqual(player.recovery.value, { offer: "continue", where: "page" });
    assert.equal(connections.calls(), 1);
    const recovering = player.activate();
    assert.equal(player.recovery.value, null, "the offer goes while its click is under way");
    await recovering;
    await until(
      () => player.session.value?.state.foregroundAction != null,
      "the question again",
      "step",
    );
    assert.equal(connections.calls(), 2);
    await onTheFreshConnection(player, connections);
    assert.equal(player.session.value!.transcriptEntries.length, transcript);
    assert.equal(
      player.chat.value,
      chat,
      "Continue goes on in the same chat, the composer's text kept",
    );
    assert.equal(player.recovery.value, null);
    assert.equal(player.lossError.value, null);
    assert.deepEqual(
      (await kept.session(SCOPE))?.events,
      stored.events,
      "the kept point is the one continued",
    );
    return end();
  },
);

RERUN.rows(
  "a deleted prefill after the recovery",
  "a prefill the player deleted stays deleted after the restart in the same chat; typed text stays",
  async (context, topology, end) => {
    for (const edited of ["", "OWN"]) {
      const { player, kept, connections, scope } = await page(context, topology, {
        script: 'let name = askText "Name?", prefill: "Ada"\nexit',
      });
      await player.activate();
      await keptAtTheQuestion(player, kept);
      // The composer's controller as `RuntimeInteraction` wires it: a stopped session shows no question.
      const composer = scope.run(() => {
        const state = composerModule.useComposerState({
          draft: async () => false,
          holdDrafts: () => false,
        });
        const descriptor = () => {
          const session = player.stopped.value ? null : player.session.value;
          return composerModule.composerDescriptor({
            session,
            reset: 0,
            chat: player.chat.value,
            foreground: session ? playerRuntimeForeground(session) : null,
            form: null,
            lock: null,
            consumed: null,
          });
        };
        watch(
          () => composerModule.descriptorKey(descriptor()),
          () => state.select(descriptor()),
          { immediate: true },
        );
        return state;
      })!;
      context.after(() => composer.dispose());
      assert.equal(composer.displayed.value, "Ada", "the suggestion");
      composer.edit(composer.token.value, edited);
      const chat = player.chat.value;
      await restarted(player, connections);
      await turns(2);
      assert.equal(player.chat.value, chat, "the same chat");
      assert.equal(composer.displayed.value, edited, "deleted stays deleted; typed text stays");
    }
    return end();
  },
);

RERUN.rows(
  "a Start lost before its session showed",
  "a Start lost before its session showed offers Start again on the start page",
  async (context, topology, end) => {
    const { connections, player } = await page(context, topology);
    connections.first.hold("start");
    const starting = player.activate();
    await connections.first.held();
    const before = mark(player, connections);
    await connections.first.lose();
    connections.first.release();
    await starting;
    await offered(player, connections, before, "the offer", "step");
    assert.deepEqual(player.recovery.value, { offer: "start", where: "page" });
    assert.equal(player.session.value, null);
    assert.equal(player.activation.value, null);
    await player.activate();
    await until(() => player.session.value?.state.foregroundAction != null, "the question", "step");
    assert.equal(connections.calls(), 1);
    await onTheFreshConnection(player, connections);
    return end();
  },
);

RERUN.rows(
  "a start page lost before its click",
  "a start page lost before its click looks unchanged, and its Start recovers",
  async (context, topology, end) => {
    const { connections, player } = await page(context, topology);
    assert.equal(player.activation.value, "start");
    await connections.first.lose();
    await turns(5);
    assert.equal(player.activation.value, "start", "the start page is unchanged");
    assert.equal(player.recovery.value, null);
    assert.equal(player.hostError.value, null);
    await player.activate();
    await until(() => player.session.value?.state.foregroundAction != null, "the question", "step");
    assert.equal(connections.calls(), 1);
    await onTheFreshConnection(player, connections);
    return end();
  },
);

RERUN.rows(
  "a fresh connection that cannot open",
  "a fresh connection that cannot open shows the same offer again, and only the next click tries again",
  async (context, topology, end) => {
    const { connections, player, kept } = await page(context, topology);
    await player.activate();
    await keptAtTheQuestion(player, kept);
    await lostAgain(player, connections);
    connections.failNext();
    const before = mark(player, connections);
    await player.activate();
    await offered(player, connections, before, "the offer again", "step");
    assert.deepEqual(player.recovery.value, { offer: "continue", where: "page" });
    assert.equal(player.activation.value, null, "nothing prepared");
    assert.equal(player.hostError.value, null, "no error stop");
    await turns(10);
    assert.equal(connections.calls(), 2, "no attempt without a click");
    await player.activate();
    await until(
      () => player.session.value?.state.foregroundAction != null,
      "the question again",
      "step",
    );
    assert.equal(connections.calls(), 3);
    await onTheFreshConnection(player, connections);
    return end();
  },
);

RERUN.rows(
  "a kept point gone before the click",
  "a kept point gone between the offer and the click shows the start page with Start, and nothing begins",
  async (context, topology, end) => {
    const { connections, player, kept } = await page(context, topology);
    await player.activate();
    await keptAtTheQuestion(player, kept);
    await lostAgain(player, connections);
    assert.equal(player.recovery.value?.offer, "continue");
    await kept.discard(SCOPE);
    await player.activate();
    await until(() => player.activation.value !== null, "the start page", "step");
    assert.equal(player.activation.value, "start");
    assert.equal(player.session.value, null, "nothing begins");
    assert.equal(player.recovery.value, null);
    assert.equal(player.workerLoss.value, null, "the fresh connection ends the loss's facts");
    assert.equal(connections.calls(), 2);
    await player.activate();
    await until(() => player.session.value?.state.foregroundAction != null, "the question", "step");
    await onTheFreshConnection(player, connections);
    return end();
  },
);

RERUN.rows(
  "no fresh connection",
  "a Playroom given a bridge without a factory of fresh connections keeps the error stop",
  async (context, topology, end) => {
    const { connections, player, kept, hostErrors } = await page(context, topology, {
      replaceable: false,
    });
    await player.activate();
    await keptAtTheQuestion(player, kept);
    await connections.first.lose();
    await until(() => player.hostError.value !== null, "the error stop", "step");
    assert.equal(player.hostError.value, "BridgeLostError");
    assert.equal(player.recovery.value, null);
    assert.equal(hostErrors(), 1);
    return end();
  },
);

RERUN.rows(
  "after exit",
  "a session that ended by exit keeps its end, and the start page's Start recovers",
  async (context, topology, end) => {
    const { connections, player } = await page(context, topology, {
      script: 'say "Bye", instant\nexit',
    });
    await player.activate();
    await until(() => player.session.value?.state.status === "halted", "the end", "step");
    await connections.first.lose();
    await turns(5);
    assert.equal(player.recovery.value, null, "the end shows as it is");
    assert.equal(player.session.value?.state.status, "halted");
    assert.equal(player.hostError.value, null);
    // The end dialog closes: the start page offers Start.
    await player.toStartPage();
    await until(() => player.activation.value !== null, "the start page", "step");
    assert.equal(player.activation.value, "start");
    assert.equal(connections.calls(), 0);
    await player.activate();
    await until(
      () => player.session.value?.state.status === "halted",
      "the new session's end",
      "step",
    );
    assert.equal(connections.calls(), 1);
    await onTheFreshConnection(player, connections);
    return end();
  },
);

for (const [id, waits] of [
  ["after a Playroom error", false],
  ["while a Playroom error stop waits", true],
] as const)
  RERUN.rows(
    id,
    `an engine lost ${id} leaves that error until its dialog closes, and then restarts the session`,
    async (context, topology, end) => {
      const { connections, player, kept, hostErrors } = await page(context, topology);
      await player.activate();
      await keptAtTheQuestion(player, kept);
      if (waits) connections.first.hold("halt");
      player.reportHostError(new RangeError("A component failed."));
      if (waits) await connections.first.held();
      else await until(() => player.hostError.value !== null, "the error stop", "step");
      assert.equal(player.hostError.value, waits ? null : "RangeError");
      if (!waits) player.stopDialogOpened(true);
      const logged = hostErrors();
      fixedClocks(context);
      const lostAt = Date.now();
      await connections.first.lose();
      await turns(5);
      assert.equal(hostErrors(), logged + 1, "the held loss is logged as it comes");
      assert.equal(player.hostError.value, "RangeError");
      if (waits) player.stopDialogOpened(true);
      assert.equal(player.stopped.value, true);
      assert.equal(player.session.value?.state.status, "waiting", "the session stays shown");
      assert.equal(player.recovery.value, null);
      assert.equal(player.workerLoss.value, null, "the error's dialog gives no facts of the loss");
      assert.equal(connections.calls(), 0);
      player.reportHostError(new TypeError("Another component failed."));
      assert.equal(hostErrors(), logged + 2, "a page error after the loss is still logged");
      assert.equal(player.hostError.value, "RangeError");
      Date.now = () => lostAt + 3_000;
      player.stopDialogOpened(false);
      assert.equal(hostErrors(), logged + 2, "the held loss is not logged again");
      await until(
        () => !player.stopped.value && player.session.value?.state.foregroundAction != null,
        "the restarted question",
        "host",
      );
      assert.deepEqual(outcomes(player), ["restarted"]);
      assert.equal(player.restartLog.value[0]!.at, lostAt, "the loss's time, not the Close's");
      await onTheFreshConnection(player, connections);
      return end();
    },
  );

// The dialog stays closed at the repeated error, so nothing would give a loss held behind it its turn.
RERUN.rows(
  "after a closed Playroom error came again",
  "an engine lost after a closed Playroom error came again restarts the session at once",
  async (context, topology, end) => {
    const { connections, player, kept } = await page(context, topology);
    await player.activate();
    await keptAtTheQuestion(player, kept);
    player.reportHostError(new RangeError("A component failed."));
    await until(() => player.hostError.value !== null, "the error stop", "step");
    player.stopDialogOpened(true);
    player.stopDialogOpened(false);
    player.reportHostError(new RangeError("A component failed."));
    await connections.first.lose();
    await until(
      () => !player.stopped.value && player.session.value?.state.foregroundAction != null,
      "the restarted question",
      "host",
    );
    assert.deepEqual(outcomes(player), ["restarted"]);
    await onTheFreshConnection(player, connections);
    return end();
  },
);

RERUN.rows(
  "after a Playroom error during its own restart",
  "an engine lost after a Playroom error stopped the Playroom's own restart leaves that error until its dialog closes, and then offers Continue",
  async (context, topology, end) => {
    const { connections, player, kept } = await page(context, topology);
    await player.activate();
    await keptAtTheQuestion(player, kept);
    const opened = nextOpened(connections, (fresh) => fresh.hold("continue"));
    await connections.first.lose();
    const fresh = await opened;
    await fresh.held();
    player.reportHostError(new RangeError("A component failed."));
    await until(() => player.hostError.value !== null, "the error stop", "step");
    player.stopDialogOpened(true);
    const before = mark(player, connections);
    await fresh.lose();
    fresh.release();
    await turns(5);
    assert.equal(player.hostError.value, "RangeError");
    assert.equal(player.recovery.value, null);
    player.stopDialogOpened(false);
    await offered(player, connections, before, "the offer after Close", "step");
    assert.deepEqual(player.recovery.value, { offer: "continue", where: "session" });
    assert.deepEqual(outcomes(player), ["stopped", "failed"]);
    assert.equal(connections.calls(), 1);
    return end();
  },
);

RERUN.rows(
  "a second loss during the preparation",
  "a fresh connection lost while it prepares the script offers the same choice again, without another attempt",
  async (context, topology, end) => {
    const { connections, player, kept } = await page(context, topology);
    await player.activate();
    await keptAtTheQuestion(player, kept);
    await lostAgain(player, connections);
    const opened = nextOpened(connections, (fresh) => fresh.hold("prepare"));
    const recovering = player.activate();
    const fresh = await opened;
    await fresh.held();
    assert.equal(player.session.value, null, "the click took the lost session off the screen");
    const before = mark(player, connections);
    await fresh.lose();
    fresh.release();
    await recovering;
    await offered(player, connections, before, "the offer again", "step");
    assert.deepEqual(player.recovery.value, { offer: "continue", where: "page" });
    assert.equal(player.hostError.value, null, "no error stop");
    await turns(10);
    assert.equal(connections.calls(), 2, "no attempt without a click");
    await player.activate();
    await until(
      () => player.session.value?.state.foregroundAction != null,
      "the question again",
      "step",
    );
    assert.equal(connections.calls(), 3);
    assert.equal(connections.ends(fresh), 1, "the lost fresh connection is ended once");
    await onTheFreshConnection(player, connections);
    return end();
  },
);

RERUN.rows(
  "unmounted during the replacement",
  "a Playroom unmounted while its fresh connection opens shows and sends nothing more",
  async (context, topology, end) => {
    const { connections, player, kept, scope, hostErrors } = await page(context, topology);
    await player.activate();
    await keptAtTheQuestion(player, kept);
    await lostAgain(player, connections);
    connections.armNext(() => scope.stop());
    await player.activate();
    await turns(10);
    assert.equal(connections.calls(), 2);
    assert.deepEqual(connections.current().posts, [], "nothing is sent to the fresh connection");
    assert.equal(player.session.value, null);
    assert.equal(hostErrors(), 2, "the losses alone are logged");
    return end();
  },
);

RERUN.rows(
  "a session import read before the loss",
  "a session import read by the lost connection imports nothing on the fresh one",
  async (context, topology, end) => {
    const { connections, player, kept } = await page(
      context,
      topology,
      importing(importStorage(SCOPE)),
    );
    await player.activate();
    await keptAtTheQuestion(player, kept);
    const { transfer } = await player.exportSession();
    const review = await player.reviewSessionImport(await readForImport(player, transfer));
    await restarted(player, connections);
    await onTheFreshConnection(player, connections);
    const stored = await kept.session(SCOPE);
    await assert.rejects(player.importSession(review), /lost with the engine's connection/u);
    assert.deepEqual(await kept.session(SCOPE), stored, "the kept session stays");
    return end();
  },
);

RERUN.rows(
  "a keep's publish under way at the loss",
  "a keep's publish under way at the loss is waited for: the restart continues the point it stored",
  async (context, topology, end) => {
    // The store holds each publish after `holding` until `release`.
    const store = memoryKeptSessionStore();
    let holding = false;
    const gate: { held: (() => void) | null } = { held: null };
    const kept: KeptSessionStore = {
      session: (scope) => store.session(scope),
      media: store.media,
      discard: (scope) => store.discard(scope),
      publish: async (scope, update) => {
        if (holding) await new Promise<void>((resolve) => (gate.held = resolve));
        return store.publish(scope, update);
      },
    };
    // Nothing is kept before the question; its keep's publish is held.
    const { connections, player } = await page(context, topology, {
      kept,
      script: 'let pick = askChoice "Go"\nsay "after", instant\nexit',
    });
    holding = true;
    await player.activate();
    await until(() => gate.held !== null, "the publish held", "host");
    await connections.first.lose();
    await turns(10);
    assert.equal(connections.calls(), 0, "the restart waits for the publish");
    assert.equal(await store.session(SCOPE), null);
    holding = false;
    gate.held!();
    await until(
      () => !player.stopped.value && player.session.value?.state.foregroundAction != null,
      "the restarted question",
      "host",
    );
    assert.equal(connections.calls(), 1);
    assert.equal(player.recovery.value, null);
    return end();
  },
);

/** Answers the shown choice with its first option, as its button does. */
async function answerFirst(player: RecoveryHost): Promise<void> {
  const input = await runtimeInput();
  const shown = player.session.value!;
  const foreground = playerRuntimeForeground(shown);
  assert.ok(foreground?.kind === "choose");
  const result = await input.runInput(
    player.inputSection,
    presentedAction(shown),
    presentedAction,
    input.intents.choice(foreground.options[0]!.id, "button"),
  );
  assert.equal(result.kind, "answered");
}

/** A choice kept, its answer saved, the next keep's capture held: then the connection is lost. */
const WITNESS =
  'let pick = askChoice go: "Go"\nsave pick as "picked"\nsay "after", instant\nlet next = askChoice again: "Again"\nexit';

/** One run of the witness up to its loss, with stores of its own. */
async function witnessToLoss(context: TestContext, topology: Topology) {
  const kept = memoryKeptSessionStore();
  const storage = memoryStorage({});
  const provider: ScriptStorageProvider = { ...storage.provider, scope: SCOPE };
  const run = await page(context, topology, { kept, script: WITNESS, storage: provider });
  await run.player.activate();
  await keptAtTheQuestion(run.player, kept);
  run.connections.first.hold("captureKeep");
  await answerFirst(run.player);
  await run.connections.first.held();
  // The page writes the save in its own task, while the next keep's capture is held.
  await until(() => storage.writes.length > 0, "the save written", "step");
  assert.deepEqual(storage.writes, [["picked", "go"]], "the save was written before the loss");
  await run.connections.first.lose();
  run.connections.first.release();
  return { ...run, kept, storage, provider };
}

/** What the witness compares once the continued session answered again and shows its next choice. */
async function witnessAfter(
  player: RecoveryHost,
  connection: TopologyBridge,
  storage: ReturnType<typeof memoryStorage>,
) {
  await until(
    () => player.session.value?.state.foregroundAction != null,
    "the kept question",
    "step",
  );
  const transcriptAtContinue = player.session.value!.transcriptEntries.length;
  // The kept state as the restore gave it, as `captureKeep` exports it.
  const restoredState = await checkpointStateText(connection.bridge, player.session.value!);
  await answerFirst(player);
  await until(
    () =>
      (player.session.value?.transcriptEntries.length ?? 0) > transcriptAtContinue &&
      player.session.value?.state.foregroundAction != null,
    "the next question",
    "step",
  );
  const posts = connection.posts;
  const from = posts.findIndex((post) => post.op === "restoreKept");
  // The save after the kept point completes once its store write settled, and the session shows that and is kept again;
  // the next question waits for none of it.
  await until(
    () => {
      const begun = posts.slice(from).map((post) => post.op);
      const completed = begun.indexOf("completeStorageWrite");
      return (
        completed >= 0 &&
        begun.indexOf("captureKeep", completed) > completed &&
        (player.session.value?.events.some(
          (event) =>
            event.kind === "actionCompleted" && event.settlement.actionKind === "storageWrite",
        ) ??
          false)
      );
    },
    "the save completed, shown and kept",
    "host",
  );
  const shown = player.session.value!;
  // Ids that are this connection's own (sessions, plans) are named by their first appearance. Times are compared as
  // they are: the page's clocks are fixed for the witness (`fixedClocks`).
  const names = new Map<string, string>();
  const normalized = (value: unknown) =>
    JSON.stringify(value, (key, field: unknown) => {
      if (typeof field !== "string" || !CONNECTION_LOCAL.has(key)) return field;
      if (!names.has(field)) names.set(field, `${key}#${names.size}`);
      return names.get(field);
    });
  return {
    writes: storage.writes,
    entries: [...storage.entries],
    events: normalized(shown.events),
    transcriptAtContinue,
    transcript: normalized(shown.transcriptEntries),
    restoredState: normalized(JSON.parse(restoredState)),
    state: normalized(JSON.parse(await checkpointStateText(connection.bridge, shown))),
    // The begin's posts, from the kept session's restore on; the preparation's come before it on either path.
    begin: posts
      .slice(from)
      .map((post) => normalized({ op: post.op, session: post.session, args: post.args })),
  };
}

/**
 * Fixes the page's clocks for the rest of the test: the wall clock (`Date.now`, the click's capture) and the monotonic
 * one (`performance.now`, each observation), so two runs of one schedule sample the same times.
 */
function fixedClocks(context: TestContext) {
  const [now, monotonic] = [Date.now, performance.now];
  Date.now = () => 1_800_000_000_000;
  performance.now = () => 1_000;
  context.after(() => {
    Date.now = now;
    performance.now = monotonic;
  });
}
/** The fields of a post whose strings name something of one connection only. */
const CONNECTION_LOCAL = new Set(["session", "plan", "ticket", "id"]);

RERUN.rows(
  "the reload witness",
  "the restart after a loss repeats what a reload and Continue repeat: the save after the kept point runs again in both",
  async (context, topology, end) => {
    fixedClocks(context);
    // Both paths start a session of their own: with one seed their saves compare.
    fixedStartSeeds(context);
    // R: the recovery in the page.
    const recovered = await witnessToLoss(context, topology);
    await until(
      () => recovered.connections.calls() === 1 && !recovered.player.stopped.value,
      "the restart",
      "host",
    );
    const r = await witnessAfter(
      recovered.player,
      recovered.connections.current(),
      recovered.storage,
    );
    // B: a reload: a new Playroom on a new connection with the same stores, and its Continue.
    const lost = await witnessToLoss(context, topology);
    lost.scope.stop();
    const reloaded = await page(context, topology, {
      kept: lost.kept,
      script: WITNESS,
      storage: lost.provider,
    });
    assert.equal(reloaded.player.activation.value, "continue");
    await reloaded.player.activate();
    const b = await witnessAfter(reloaded.player, reloaded.connections.first, lost.storage);
    assert.deepEqual(
      r.writes,
      [
        ["picked", "go"],
        ["picked", "go"],
      ],
      "the save runs again",
    );
    assert.match(
      r.begin[0]!,
      /^\{"op":"restoreKept"/u,
      "the begin's posts are compared from the restore",
    );
    assert.deepEqual(r, b);
    return end();
  },
);

RERUN.rows(
  "a refused keep after a recovered Continue",
  "a restart whose next keep is refused restarts from the same kept point after another loss",
  async (context, topology, end) => {
    const store = memoryKeptSessionStore();
    const refusal = { on: false, refused: 0 };
    const kept: KeptSessionStore = {
      session: (scope) => store.session(scope),
      media: store.media,
      discard: (scope) => store.discard(scope),
      publish: async (scope, update) => {
        if (refusal.on) {
          refusal.refused += 1;
          throw new Error("The store refused the write.");
        }
        return store.publish(scope, update);
      },
    };
    const { connections, player } = await page(context, topology, { kept, script: WITNESS });
    await player.activate();
    await keptAtTheQuestion(player, kept);
    await restarted(player, connections);
    await turns(5);
    const stored = await store.session(SCOPE);
    assert.ok(stored !== null);
    refusal.on = true;
    await answerFirst(player);
    await until(() => refusal.refused > 0, "the next keep refused", "host");
    assert.deepEqual(await store.session(SCOPE), stored, "the kept point stays");
    // The answer moved the session on: the second loss restarts it by itself, from the kept point.
    await restarted(player, connections);
    assert.equal(
      player.session.value!.events.length,
      stored.events.length,
      "the kept point is the one continued",
    );
    return end();
  },
);

/** Script storage in memory that `replace` changes, as the browser provider's does. */
/** A page's storage options for session imports, over the saved values and kept sessions of `at`. */
const importing = (at: ReturnType<typeof importStorage>) => ({
  kept: at.kept,
  storage: at.provider,
  imports: at.sessionImports,
});
/** Saved values and kept sessions for session imports in `kept`, the values holding `local: "keep"`. */
async function keeping(kept?: Parameters<typeof importStorage>[1]) {
  const at = importStorage(SCOPE, kept);
  await at.provider.replace([{ key: "local", value: "keep" }]);
  return at;
}

function replacingStorage(initial: Record<string, string>) {
  const storage = memoryStorage(initial);
  const gate: { holdLoad: boolean; release: (() => void) | null } = {
    holdLoad: false,
    release: null,
  };
  const provider: ScriptStorageProvider = {
    ...storage.provider,
    scope: SCOPE,
    replace: async (entries) => {
      storage.entries.clear();
      for (const { key, value } of entries) storage.entries.set(key, value);
    },
    load: async () => {
      if (gate.holdLoad) {
        gate.holdLoad = false;
        await new Promise<void>((resolve) => (gate.release = resolve));
      }
      return storage.provider.load();
    },
  };
  return { storage, provider, gate };
}

RERUN.rows(
  "a session review finishing after the loss",
  "a session review that finishes after the loss is refused, and changes no saved value or kept point",
  async (context, topology, end) => {
    const { storage, provider, gate } = replacingStorage({ local: "keep" });
    const { connections, player, kept } = await page(context, topology, { storage: provider });
    await player.activate();
    await keptAtTheQuestion(player, kept);
    const { transfer } = await player.exportSession();
    const read = await readForImport(player, {
      ...transfer,
      entries: [{ key: "foreign", value: "imported" }],
    });
    // The review's last step, its read of the saved values, waits while the connection is lost.
    gate.holdLoad = true;
    const reviewing = player.reviewSessionImport(read);
    await until(() => gate.release !== null, "the review reading the saved values", "host");
    await connections.first.lose();
    const keptBefore = await kept.session(SCOPE);
    gate.release!();
    await assert.rejects(reviewing, /lost with the engine's connection/u);
    assert.deepEqual([...storage.entries], [["local", "keep"]]);
    assert.deepEqual(await kept.session(SCOPE), keptBefore);
    return end();
  },
);

RERUN.rows(
  "an old review beside a fresh ticket",
  "a review from before the loss imports nothing, also once the fresh host issued the same ticket; the fresh one imports a session whose restarts are its own: its first loss restarts it by itself, from the record the import put in place",
  async (context, topology, end) => {
    const store = memoryKeptSessionStore();
    const refusal = { on: false, refused: 0 };
    const at = await keeping({
      ...store,
      publish: (...call: Parameters<typeof store.publish>) => {
        if (refusal.on && refusal.refused === 0) {
          refusal.refused += 1;
          return Promise.reject(new Error("The store refused the write."));
        }
        return store.publish(...call);
      },
    });
    const { connections, player, kept } = await page(context, topology, importing(at));
    await player.activate();
    await keptAtTheQuestion(player, kept);
    const { transfer } = await player.exportSession();
    const oldRead = await readForImport(player, {
      ...transfer,
      entries: [{ key: "old", value: "old" }],
    });
    const oldReview = await player.reviewSessionImport(oldRead);
    await restarted(player, connections);
    const freshRead = await readForImport(player, {
      ...transfer,
      entries: [{ key: "new", value: "new" }],
    });
    const freshReview = await player.reviewSessionImport(freshRead);
    assert.equal(oldRead.ticket, freshRead.ticket, "each host numbers its tickets alike");
    await assert.rejects(player.importSession(oldReview), /lost with the engine's connection/u);
    assert.deepEqual(await at.values(), [{ key: "local", value: "keep" }]);
    await player.importSession(freshReview);
    assert.deepEqual(await at.values(), [{ key: "new", value: "new" }]);
    // The import ended the session that restarted, and its row.
    assert.deepEqual(restartRows(player), []);
    // The start page offers the imported session; its first save after the Continue is refused.
    await until(() => player.activation.value === "continue", "Continue", "step");
    refusal.on = true;
    await player.activate();
    await until(
      () => !player.stopped.value && player.session.value?.state.foregroundAction != null,
      "the imported session",
      "step",
    );
    await until(() => refusal.refused > 0, "the imported session's save refused", "host");
    // Its first loss restarts it by itself, from the record the import committed.
    await restarted(player, connections);
    assert.deepEqual(restartRows(player), ["restarted: The Playroom restarted after an error."]);
    return end();
  },
);

RERUN.rows(
  "a live Debug copy after a restart",
  "Debug on moves a session that restarted to the debug room as a copy, a session of its own: the restart's row goes, the page's log stays, and the copy's first loss restarts it by itself",
  async (context, topology, end) => {
    const debugRooms = countingSaves(memoryKeptRoomStore());
    const { connections, player, kept } = await page(context, topology, { debugRooms });
    await player.activate();
    await keptAtTheQuestion(player, kept);
    await restarted(player, connections);
    assert.deepEqual(restartRows(player), ["restarted: The Playroom restarted after an error."]);
    player.setDebugMode(true);
    await until(() => player.rooms.current.value === "debug", "the debug room", "step");
    assert.deepEqual(restartRows(player), []);
    // The copy's first loss, at the point where the normal session's run was lost, after its own save.
    await savedAgain(player, debugRooms, 0);
    await restarted(player, connections);
    assert.deepEqual(restartRows(player), ["restarted: The Playroom restarted after an error."]);
    assert.deepEqual(outcomes(player), ["restarted", "restarted"]);
    return end();
  },
);

RERUN.rows(
  "Exit after a restart and the end",
  "the end of a session that restarted withdraws its row; Exit then offers Start, whose session counts its own restarts: its first loss restarts it by itself",
  async (context, topology, end) => {
    const kept = countingSaves(memoryKeptSessionStore());
    const { connections, player } = await page(context, topology, { kept });
    await player.activate();
    await keptAtTheQuestion(player, kept);
    await restarted(player, connections);
    assert.deepEqual(restartRows(player), ["restarted: The Playroom restarted after an error."]);
    await answerFirst(player);
    await until(() => player.session.value?.state.status === "halted", "the end", "step");
    assert.deepEqual(restartRows(player), []);
    await player.toStartPage();
    await until(() => player.activation.value === "start", "Start", "host");
    const saves = kept.saves();
    await player.activate();
    await savedAgain(player, kept, saves);
    await restarted(player, connections);
    assert.deepEqual(restartRows(player), ["restarted: The Playroom restarted after an error."]);
    assert.deepEqual(outcomes(player), ["restarted", "restarted"]);
    return end();
  },
);

RERUN.rows(
  "a script error after a restart",
  "a script error ends the session that restarted, and its row; the page's log stays",
  async (context, topology, end) => {
    const { connections, player, kept } = await page(context, topology, {
      script:
        'let fruit = askChoice "Pear", "Plum"\nlet zero: number = load("divisor", default: 0)\nlet result = 1 / zero\nexit',
    });
    await player.activate();
    await keptAtTheQuestion(player, kept);
    await restarted(player, connections);
    assert.deepEqual(restartRows(player), ["restarted: The Playroom restarted after an error."]);
    await answerFirst(player);
    await until(() => player.session.value?.state.status === "failed", "the script error", "host");
    assert.equal(player.session.value!.state.failure?.code, "TSR036");
    assert.deepEqual(restartRows(player), []);
    assert.deepEqual(outcomes(player), ["restarted"]);
    return end();
  },
);

for (const op of ["restoreKept", "beginRecording", "continue"] as const)
  RERUN.rows(
    `a second loss during ${op}`,
    `a fresh connection lost during the recovery's ${op} offers the same choice again`,
    async (context, topology, end) => {
      const { connections, player, kept } = await page(context, topology);
      await player.activate();
      await keptAtTheQuestion(player, kept);
      await lostAgain(player, connections);
      const opened = nextOpened(connections, (fresh) => fresh.hold(op));
      const recovering = player.activate();
      const fresh = await opened;
      await fresh.held();
      const before = mark(player, connections);
      await fresh.lose();
      fresh.release();
      await recovering;
      await offered(player, connections, before, "the second offer", "step");
      assert.deepEqual(player.recovery.value, { offer: "continue", where: "page" });
      assert.equal(player.hostError.value, null);
      assert.equal(connections.calls(), 2);
      await player.activate();
      await until(
        () => player.session.value?.state.foregroundAction != null,
        "the question again",
        "step",
      );
      assert.equal(connections.calls(), 3);
      assert.equal(connections.ends(fresh), 1, "the lost fresh connection is ended once");
      await onTheFreshConnection(player, connections);
      return end();
    },
  );

/** A camera the composable opens: each `getUserMedia` gives one track, recorded with its state. */
function fakeCamera(context: TestContext) {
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
  const tracks: FakeTrack[] = [];
  const previous = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: {
      mediaDevices: Object.assign(new EventTarget(), {
        getUserMedia: async () => {
          const track = new FakeTrack();
          tracks.push(track);
          return { getTracks: () => [track] };
        },
        enumerateDevices: async () => [],
      }),
    },
  });
  context.after(() => {
    if (previous) Object.defineProperty(globalThis, "navigator", previous);
    else Reflect.deleteProperty(globalThis, "navigator");
  });
  return tracks;
}

for (const [id, phase] of [
  ["the camera of a rejected replacement", "rejected"],
  ["the camera of a second loss during the preparation", "lost"],
] as const)
  RERUN.rows(
    id,
    `${id} is released; a recovery that succeeds keeps its own`,
    async (context, topology, end) => {
      const tracks = fakeCamera(context);
      const { connections, player, kept } = await page(context, topology, { camera: true });
      await player.activate();
      await keptAtTheQuestion(player, kept);
      await lostAgain(player, connections);
      assert.deepEqual(
        tracks.map((track) => track.readyState),
        ["ended", "ended"],
        "each loss released the camera, the restart's own included",
      );
      if (phase === "rejected") connections.failNext();
      const opened =
        phase === "lost" ? nextOpened(connections, (fresh) => fresh.hold("prepare")) : null;
      // The rejected open's offer follows the click; the lost one's, the loss of the Worker the click opened.
      let before = mark(player, connections);
      const recovering = player.activate();
      if (opened !== null) {
        const fresh = await opened;
        await fresh.held();
        before = mark(player, connections);
        await fresh.lose();
        fresh.release();
      }
      await recovering;
      await offered(player, connections, before, "the second offer", "step");
      assert.deepEqual(
        tracks.map((track) => track.readyState),
        ["ended", "ended", "ended"],
      );
      await player.activate();
      await until(
        () => player.session.value?.state.foregroundAction != null,
        "the question again",
        "step",
      );
      assert.deepEqual(
        tracks.map((track) => track.readyState),
        ["ended", "ended", "ended", "live"],
      );
      return end();
    },
  );

/** Fixture `name`'s generated build, as the development server serves it for a package. */
const packageBuild = (name: string): PackageBuild => buildOfPlan(waitingPlan(name));

RERUN.rows(
  "the camera of a replaced generated build",
  "a recovery that meets a build of another plan, one that takes photos, begins no session and opens no camera, and its offer stays",
  async (context, topology, end) => {
    const tracks = fakeCamera(context);
    browser(context);
    const builds: Record<string, PackageBuild> = { generated: packageBuild("wait-say") };
    const connections = await topologyConnections(context, topology, { packageBuilds: builds });
    const scope = effectScope();
    const player = scope.run(() =>
      usePlayerSession({
        bridge: Promise.resolve(connections.first.bridge),
        nextConnection: () => connections.next(),
        capabilities: { camera: true },
      }),
    )!;
    context.after(() => scope.stop());
    const loaded = validatedPlanSha256(waitingPlan("wait-say"));
    const { result } = await player.prepareGeneratedPackage("generated", loaded);
    assert.ok(result.plan !== undefined && result.metadata !== undefined, result.kind);
    const { plan } = result;
    await player.prepareScript(plan, {
      plan,
      issuer: await player.bridge,
      camera: result.metadata.camera,
      options: () => ({ wallClockMs: 0 }),
    });
    await player.activate();
    await until(() => player.session.value !== null, "the session", "step");
    const before = mark(player, connections);
    await connections.first.lose();
    await offered(player, connections, before, "the offer", "step");
    // The server's build changed meanwhile: the fresh host fetches one of another plan, which takes photos, and refuses
    // it for the plan the page loaded (#3155); the click gives that connection up.
    builds.generated = packageBuild("capture");
    const click = mark(player, connections);
    await player.activate();
    const fresh = () => connections.made[1];
    await until(
      () =>
        fresh() !== undefined && connections.ends(fresh()!) > 0 && player.recovery.value !== null,
      () => `the refused recovery (${sinceMark(player, connections, click)})`,
      "step",
    );
    assert.deepEqual(
      { session: player.session.value, tracks, recovery: player.recovery.value },
      { session: null, tracks: [], recovery: { offer: "start", where: "page" } },
    );
    return end();
  },
);

RERUN.rows(
  "a package prepared again with another plan",
  "after a package is prepared again with another plan's hash, which its host refuses, a loss is the error stop: no recovery replays that request for the first plan's session",
  async (context, topology, end) => {
    browser(context);
    const builds: Record<string, PackageBuild> = { generated: packageBuild("wait-say") };
    const connections = await topologyConnections(context, topology, { packageBuilds: builds });
    const scope = effectScope();
    const player = scope.run(() =>
      usePlayerSession({
        bridge: Promise.resolve(connections.first.bridge),
        nextConnection: () => connections.next(),
      }),
    )!;
    context.after(() => scope.stop());
    const loaded = validatedPlanSha256(waitingPlan("wait-say"));
    const { result } = await player.prepareGeneratedPackage("generated", loaded);
    assert.ok(result.plan !== undefined, result.kind);
    const { plan } = result;
    await player.prepareScript(plan, {
      plan,
      issuer: await player.bridge,
      options: () => ({ wallClockMs: 0 }),
    });
    await player.activate();
    await until(() => player.session.value !== null, "the session", "step");
    // The same package asked for again with another plan's hash: the remembered request is that one, with no plan.
    const other = validatedPlanSha256(waitingPlan("wait"));
    await assert.rejects(player.prepareGeneratedPackage("generated", other));
    await connections.first.lose();
    await until(() => player.hostError.value !== null, "the error stop", "step");
    assert.deepEqual(
      { hostError: player.hostError.value, recovery: player.recovery.value },
      { hostError: "BridgeLostError", recovery: null },
    );
    return end();
  },
);

RERUN.rows(
  "a refused begin of a recovery",
  "a begin the fresh host refuses before its session shows offers the same choice again, without the error stop",
  async (context, topology, end) => {
    const { connections, player } = await page(context, topology);
    await connections.first.lose();
    connections.armNext((fresh) => {
      fresh.bridge.start = async () => {
        throw new Error("The fresh host could not begin the session.");
      };
    });
    const before = mark(player, connections);
    await player.activate();
    await offered(player, connections, before, "the offer again", "step");
    assert.deepEqual(player.recovery.value, { offer: "start", where: "page" });
    assert.equal(player.hostError.value, null);
    assert.equal(player.session.value, null);
    assert.equal(connections.calls(), 1);
    const refusing = connections.current();
    assert.equal(connections.ends(refusing), 1, "the refusing connection is ended");
    assert.equal(await answering(refusing)(), false);
    await player.activate();
    await until(() => player.session.value?.state.foregroundAction != null, "the question", "step");
    assert.equal(connections.calls(), 2);
    assert.equal(connections.ends(refusing), 1, "once");
    return end();
  },
);

/** A page whose store keeps a session at the question from an earlier page, so its start page offers Continue. */
async function continuePage(context: TestContext, topology: Topology) {
  const kept = memoryKeptSessionStore();
  const earlier = await page(context, topology, { kept });
  await earlier.player.activate();
  await keptAtTheQuestion(earlier.player, kept);
  earlier.scope.stop();
  const later = await page(context, topology, { kept });
  assert.equal(later.player.activation.value, "continue");
  return later;
}

RERUN.rows(
  "a prepared Continue lost before its click",
  "a start page offering Continue looks unchanged after the loss, and its Continue recovers",
  async (context, topology, end) => {
    const { connections, player } = await continuePage(context, topology);
    await connections.first.lose();
    await turns(5);
    assert.equal(player.activation.value, "continue");
    assert.equal(player.recovery.value, null);
    assert.equal(player.hostError.value, null);
    await player.activate();
    await until(
      () => player.session.value?.state.foregroundAction != null,
      "the kept question",
      "step",
    );
    assert.equal(connections.calls(), 1);
    await onTheFreshConnection(player, connections);
    return end();
  },
);

RERUN.rows(
  "a Continue lost before its session showed",
  "a Continue lost before its session showed offers Continue from last kept point on the start page",
  async (context, topology, end) => {
    const { connections, player } = await continuePage(context, topology);
    connections.first.hold("continue");
    const continuing = player.activate();
    await connections.first.held();
    const before = mark(player, connections);
    await connections.first.lose();
    connections.first.release();
    await continuing;
    await offered(player, connections, before, "the offer", "step");
    assert.deepEqual(player.recovery.value, { offer: "continue", where: "page" });
    await player.activate();
    await until(
      () => player.session.value?.state.foregroundAction != null,
      "the kept question",
      "step",
    );
    await onTheFreshConnection(player, connections);
    return end();
  },
);

RERUN.rows(
  "running before the first keep",
  "a session lost while it runs, before anything was kept, offers Start again over the stopped session",
  async (context, topology, end) => {
    const { connections, player, kept } = await page(context, topology, {
      script: 'say "Waiting", instant\nwait 60 s\nexit',
    });
    // Its first keep is held: nothing is kept when the connection is lost.
    connections.first.hold("captureKeep");
    await player.activate();
    await connections.first.held();
    assert.equal(
      player.session.value!.state.foregroundAction?.kind,
      "delay",
      "it waits on its timer",
    );
    assert.equal(await kept.session(SCOPE), null);
    const before = mark(player, connections);
    await connections.first.lose();
    connections.first.release();
    await offered(player, connections, before, "the offer", "step");
    assert.deepEqual(player.recovery.value, { offer: "start", where: "session" });
    return end();
  },
);

for (const [id, read] of [
  // A record no validation accepts, as a store of another version can hold (`JSON.parse` gives it untyped).
  [
    "an unreadable kept record",
    (): ReturnType<KeptSessionStore["session"]> =>
      Promise.resolve(JSON.parse('{"unreadable":true}')),
  ],
  [
    "a kept store that cannot be read",
    (): ReturnType<KeptSessionStore["session"]> =>
      Promise.reject(new Error("The store cannot be read.")),
  ],
] as const)
  RERUN.rows(id, `${id} at the loss offers Start again`, async (context, topology, end) => {
    const store = memoryKeptSessionStore();
    const reading = { broken: false };
    const kept: KeptSessionStore = {
      session: (scope) => (reading.broken ? read() : store.session(scope)),
      media: store.media,
      discard: (scope) => store.discard(scope),
      publish: (scope, update) => store.publish(scope, update),
    };
    const { connections, player } = await page(context, topology, { kept });
    await player.activate();
    await keptAtTheQuestion(player, kept);
    reading.broken = true;
    const before = mark(player, connections);
    await connections.first.lose();
    await offered(player, connections, before, "the offer", "step");
    assert.deepEqual(player.recovery.value, { offer: "start", where: "session" });
    return end();
  });

RERUN.rows(
  "a second loss during start",
  "a fresh connection lost during a recovered Start's begin offers Start again",
  async (context, topology, end) => {
    const { connections, player } = await page(context, topology);
    await connections.first.lose();
    const opened = nextOpened(connections, (fresh) => fresh.hold("start"));
    const recovering = player.activate();
    const fresh = await opened;
    await fresh.held();
    const before = mark(player, connections);
    await fresh.lose();
    fresh.release();
    await recovering;
    await offered(player, connections, before, "the offer", "step");
    assert.deepEqual(player.recovery.value, { offer: "start", where: "page" });
    assert.equal(player.hostError.value, null);
    await player.activate();
    await until(() => player.session.value?.state.foregroundAction != null, "the question", "step");
    assert.equal(connections.calls(), 2);
    assert.equal(connections.ends(fresh), 1, "the lost fresh connection is ended once");
    return end();
  },
);

RERUN.rows(
  "a failed package prepare",
  "a fresh connection that cannot prepare the page's package again offers the same choice again",
  async (context, topology, end) => {
    const { connections, player, kept } = await page(context, topology);
    await player.activate();
    await keptAtTheQuestion(player, kept);
    await lostAgain(player, connections);
    connections.armNext((fresh) => {
      const client = fresh.bridge.client;
      // EVIDENCE: fixture: the client's own request, called with the arguments the Playroom passes it.
      const original = client.request.bind(client) as (
        op: string,
        ...rest: unknown[]
      ) => ReturnType<typeof client.request>;
      // The host's reply to a package whose build's plan does not load.
      const result: PrepareResult = { kind: "unreadable", message: "The build's plan is no JSON." };
      // EVIDENCE: fixture: that reply, in place of the host's own.
      client.request = ((op: string, ...rest: unknown[]) =>
        op === "prepare"
          ? Promise.resolve({ result })
          : original(op, ...rest)) as typeof client.request;
    });
    const before = mark(player, connections);
    await player.activate();
    await offered(player, connections, before, "the offer again", "step");
    assert.deepEqual(player.recovery.value, { offer: "continue", where: "page" });
    assert.equal(player.hostError.value, null);
    assert.equal(connections.calls(), 2);
    await player.activate();
    await until(
      () => player.session.value?.state.foregroundAction != null,
      "the kept question",
      "step",
    );
    assert.equal(connections.calls(), 3);
    return end();
  },
);

/** A stored record of `kind`: a session that ended by `exit`, or one whose events the engine's checks refuse. */
async function storedRecord(context: TestContext, topology: Topology, kind: "ended" | "refused") {
  const kept = memoryKeptSessionStore();
  const earlier = await page(context, topology, { kept });
  await earlier.player.activate();
  const stored = await keptAtTheQuestion(earlier.player, kept);
  if (kind === "refused") {
    earlier.scope.stop();
    return {
      ...stored,
      events: [...stored.events, JSON.parse('{"kind":"notAnEvent","sequence":-1}')],
    };
  }
  await answerFirst(earlier.player);
  for (const within = withinHostTime(); ;) {
    const ended = await kept.session(SCOPE);
    if (
      ended !== null &&
      ended.events.length > stored.events.length &&
      earlier.player.session.value?.state.status === "halted"
    )
      return ended;
    assert.ok(within(), "the ended session was not kept");
    await turns(1);
  }
}

/** A store that gives `record` in place of its own once `swapped`. */
function swappingStore(record: () => ReturnType<KeptSessionStore["session"]>) {
  const store = memoryKeptSessionStore();
  const swap = { on: false };
  const kept: KeptSessionStore = {
    session: (scope) => (swap.on ? record() : store.session(scope)),
    media: store.media,
    discard: (scope) => store.discard(scope),
    publish: (scope, update) => store.publish(scope, update),
  };
  return { kept, swap };
}

for (const [id, kind] of [
  ["an ended record at the offer", "ended"],
  ["a record with refused events at the offer", "refused"],
] as const)
  RERUN.rows(id, `${id} offers Start again`, async (context, topology, end) => {
    const record = await storedRecord(context, topology, kind);
    const { kept, swap } = swappingStore(() => Promise.resolve(record));
    const { connections, player } = await page(context, topology, { kept });
    await player.activate();
    await keptAtTheQuestion(player, kept);
    swap.on = true;
    const before = mark(player, connections);
    await connections.first.lose();
    await offered(player, connections, before, "the offer", "step");
    assert.deepEqual(player.recovery.value, { offer: "start", where: "session" });
    return end();
  });

for (const [id, kind] of [
  ["an unreadable record before the Continue click", "unreadable"],
  ["an ended record before the Continue click", "ended"],
] as const)
  RERUN.rows(
    id,
    `${id} shows the start page with Start, and nothing begins`,
    async (context, topology, end) => {
      const record =
        kind === "ended"
          ? await storedRecord(context, topology, "ended")
          : JSON.parse('{"unreadable":true}');
      const { kept, swap } = swappingStore(() => Promise.resolve(record));
      const { connections, player } = await page(context, topology, { kept });
      await player.activate();
      await keptAtTheQuestion(player, kept);
      await lostAgain(player, connections);
      assert.equal(player.recovery.value?.offer, "continue");
      swap.on = true;
      await player.activate();
      await until(() => player.activation.value !== null, "the start page", "step");
      assert.equal(player.activation.value, "start");
      assert.equal(player.session.value, null, "nothing begins");
      return end();
    },
  );

RERUN.rows(
  "a kept point appearing before a Start again click",
  "Start again starts anew, without the Continue check, also when a kept point appeared after the offer",
  async (context, topology, end) => {
    const store = memoryKeptSessionStore();
    const hidden = { on: true };
    const kept: KeptSessionStore = {
      session: (scope) => (hidden.on ? Promise.resolve(null) : store.session(scope)),
      media: store.media,
      discard: (scope) => store.discard(scope),
      publish: (scope, update) => store.publish(scope, update),
    };
    const { connections, player } = await page(context, topology, { kept });
    await player.activate();
    await until(() => player.session.value?.state.foregroundAction != null, "the question", "step");
    for (const within = withinHostTime(); (await store.session(SCOPE)) === null;) {
      assert.ok(within(), "the session was not kept");
      await turns(1);
    }
    const before = mark(player, connections);
    await connections.first.lose();
    await offered(player, connections, before, "the offer", "step");
    assert.equal(player.recovery.value?.offer, "start");
    hidden.on = false;
    await player.activate();
    await until(() => player.session.value?.state.foregroundAction != null, "the question", "step");
    assert.equal(player.session.value!.liveEventSequence, 0, "a session started anew");
    return end();
  },
);

RERUN.rows(
  "a discarded review",
  "a review whose read was let go of imports nothing, and a review of that read asks its host, which refuses",
  async (context, topology, end) => {
    const at = await keeping();
    const { connections, player, kept } = await page(context, topology, importing(at));
    await player.activate();
    await keptAtTheQuestion(player, kept);
    const { transfer } = await player.exportSession();
    const read = await readForImport(player, {
      ...transfer,
      entries: [{ key: "foreign", value: "imported" }],
    });
    const review = await player.reviewSessionImport(read);
    player.discardSessionReview(read);
    const posted = connections.first.posts.length;
    await assert.rejects(player.reviewSessionImport(read));
    assert.ok(
      connections.first.posts.slice(posted).some((post) => post.op === "reviewTransfer"),
      "the review asked the host that read it",
    );
    const before = await kept.session(SCOPE);
    await assert.rejects(player.importSession(review), /let go of/u);
    assert.deepEqual(await at.values(), [{ key: "local", value: "keep" }]);
    assert.deepEqual(await kept.session(SCOPE), before);
    return end();
  },
);

RERUN.rows(
  "a rejected preparation",
  "a fresh connection whose preparation is rejected is ended once with the click's camera, and the choice shows again",
  async (context, topology, end) => {
    const tracks = fakeCamera(context);
    const { connections, player, kept } = await page(context, topology, { camera: true });
    await player.activate();
    await keptAtTheQuestion(player, kept);
    await lostAgain(player, connections);
    const probe: { answers?: () => Promise<boolean> } = {};
    connections.armNext((fresh) => {
      probe.answers = answering(fresh);
      const client = fresh.bridge.client;
      const request = client.request.bind(client);
      // EVIDENCE: invariant: every op but `prepare` is forwarded unchanged; a rejection is an answer any op may give.
      client.request = ((...args: Parameters<typeof client.request>) =>
        args[0] === "prepare"
          ? Promise.reject(new Error("The fresh host refused the preparation."))
          : request(...args)) as typeof client.request;
    });
    const before = mark(player, connections);
    await player.activate();
    await offered(player, connections, before, "the second offer", "step");
    assert.deepEqual(player.recovery.value, { offer: "continue", where: "page" });
    assert.equal(player.hostError.value, null);
    const rejecting = connections.current();
    assert.equal(connections.ends(rejecting), 1, "the fresh connection is ended once");
    assert.equal(await probe.answers!(), false, "and answers nothing more");
    assert.deepEqual(
      tracks.map((track) => track.readyState),
      ["ended", "ended", "ended"],
      "the click's camera is released",
    );
    await player.activate();
    await until(
      () => player.session.value?.state.foregroundAction != null,
      "the question again",
      "step",
    );
    assert.equal(connections.calls(), 3);
    assert.equal(connections.ends(rejecting), 1, "the next click does not end it again");
    await onTheFreshConnection(player, connections);
    return end();
  },
);

RERUN.rows(
  "unmounted while the fresh connection prepares",
  "a Playroom unmounted while its fresh connection prepares the script ends that connection once",
  async (context, topology, end) => {
    const { connections, player, kept, scope } = await page(context, topology);
    await player.activate();
    await keptAtTheQuestion(player, kept);
    await lostAgain(player, connections);
    const opened = nextOpened(connections, (fresh) => fresh.hold("prepare"));
    const recovering = player.activate();
    const fresh = await opened;
    const answers = answering(fresh);
    await fresh.held();
    scope.stop();
    // The unmount itself ends it: the held reply never reaches the recovery's own exit.
    assert.equal(connections.ends(fresh), 1, "the unmount ends the fresh connection");
    fresh.release();
    await recovering;
    await turns(5);
    assert.equal(connections.ends(fresh), 1, "once");
    assert.equal(await answers(), false, "and answers nothing more");
    assert.equal(player.session.value, null);
    return end();
  },
);

for (const [id, admitted] of [
  ["the host's prepare and activate while a candidate opens", false],
  ["the host's prepare and activate while a candidate prepares", true],
] as const)
  RERUN.rows(
    id,
    `a click's fresh connection is ended once when the host's own prepare and activate replace the click ${admitted ? "after it was taken" : "before it opened"}`,
    async (context, topology, end) => {
      const { connections, player, kept, start } = await page(context, topology);
      await player.activate();
      await keptAtTheQuestion(player, kept);
      await lostAgain(player, connections);
      const gate: { open?: () => void } = {};
      // Not admitted: its factory waits at `gate` once the connection opened.
      const opened = nextOpened(connections, (fresh) =>
        admitted
          ? fresh.hold("prepare")
          : new Promise<void>((resolve) => void (gate.open = resolve)),
      );
      const superseded = player.activate();
      const candidate = await opened;
      if (admitted) await candidate.held();
      // The trusted host's own calls, while the click's fresh connection opens or prepares.
      player.prepare(start);
      await player.activate();
      await until(
        () => player.session.value?.state.foregroundAction != null,
        "the host's session",
        "step",
      );
      if (admitted) candidate.release();
      else gate.open!();
      await superseded;
      await turns(5);
      assert.equal(connections.calls(), 3);
      assert.equal(connections.ends(candidate), 1, "the first fresh connection is ended once");
      if (!admitted) assert.deepEqual(candidate.posts, [], "one that opened late is never taken");
      const current = connections.current();
      assert.equal(await player.bridge, current.bridge);
      assert.equal(connections.ends(current), 0, "the host's session keeps its connection");
      assert.ok(player.session.value?.state.foregroundAction != null);
      return end();
    },
  );

RERUN.rows(
  "unmounted after a recovery",
  "a Playroom unmounted after a restart ends the connection its factory opened once; a bridge it was given stays",
  async (context, topology, end) => {
    const rejections: unknown[] = [];
    const unhandled = (reason: unknown) => void rejections.push(reason);
    process.on("unhandledRejection", unhandled);
    context.after(() => void process.off("unhandledRejection", unhandled));
    const { connections, player, kept, scope } = await page(context, topology);
    await player.activate();
    await keptAtTheQuestion(player, kept);
    await restarted(player, connections);
    const fresh = connections.current();
    const answers = answering(fresh);
    assert.equal(connections.ends(fresh), 0);
    scope.stop();
    await turns(5);
    assert.equal(connections.ends(fresh), 1, "the factory's connection is ended once");
    assert.equal(await answers(), false, "and answers nothing more");
    assert.equal(
      connections.ends(connections.first),
      1,
      "the lost given one was ended once, at the restart",
    );
    const given = await page(context, topology);
    given.scope.stop();
    await turns(5);
    assert.equal(given.connections.ends(given.connections.first), 0, "a given bridge is not ended");
    assert.equal(await answering(given.connections.first)(), true, "and still answers");
    assert.deepEqual(rejections, [], "nothing rejected unhandled");
    return end();
  },
);

RERUN.rows(
  "an earlier click's exit beside a later click's connection",
  "a recovery that ends after the host's own prepare and activate began another leaves the later fresh connection alone",
  async (context, topology, end) => {
    const store = memoryKeptSessionStore();
    // Once armed, the next read of the kept session waits until `gate.open`: the earlier click's restore.
    const gate: { armed: boolean; open?: () => void } = { armed: false };
    const held: KeptSessionStore = {
      ...store,
      session: (scope) => {
        const found = store.session(scope);
        if (!gate.armed) return found;
        gate.armed = false;
        return new Promise((resolve) => {
          gate.open = () => void found.then(resolve);
        });
      },
    };
    const { connections, player, kept, start } = await page(context, topology, { kept: held });
    await player.activate();
    await keptAtTheQuestion(player, kept);
    await lostAgain(player, connections);
    gate.armed = true;
    const earlierOpened = nextOpened(connections, () => {});
    const earlier = player.activate();
    const old = await earlierOpened;
    await until(
      () => gate.open !== undefined,
      "the earlier click's restore reads the store",
      "host",
    );
    // The trusted host's own calls begin another recovery while the Playroom is still lost.
    player.prepare(start);
    const laterOpened = nextOpened(connections, (fresh) => fresh.hold("prepare"));
    const later = player.activate();
    const current = await laterOpened;
    await current.held();
    gate.open!();
    await earlier;
    assert.equal(
      connections.ends(old),
      1,
      "the later click ended the earlier one's connection, once",
    );
    assert.equal(
      connections.ends(current),
      0,
      "the earlier click's exit leaves the later one's alone",
    );
    current.release();
    await later;
    await until(
      () => player.session.value?.state.foregroundAction != null,
      "the later session",
      "step",
    );
    assert.equal(await player.bridge, current.bridge);
    assert.equal(connections.ends(current), 0);
    return end();
  },
);

/** The bell's restart rows, each as its key and text. */
const restartRows = (player: RecoveryHost) =>
  player.notices.value
    .filter((notice) => notice.key === "restarted" || notice.key === "restart-lost-action")
    .map((notice) => `${notice.key}: ${notice.message}`);
const outcomes = (player: RecoveryHost) => player.restartLog.value.map((record) => record.outcome);

RERUN.rows(
  "a lost answer",
  "a restart from a save before the player's last answer says that it was not saved, on its own row",
  async (context, topology, end) => {
    const { connections, player } = await witnessToLoss(context, topology);
    await until(() => connections.calls() === 1 && !player.stopped.value, "the restart", "host");
    assert.deepEqual(restartRows(player), [
      "restart-lost-action: The Playroom restarted after an error. The last thing you did wasn't saved.",
    ]);
    assert.deepEqual(outcomes(player), ["lostAction"]);
    return end();
  },
);

RERUN.rows(
  "a line said again after the restart",
  "a line the saved timer says again after the restart is no moving on: a loss there opens the dialog",
  async (context, topology, end) => {
    const { connections, player, kept } = await page(context, topology, {
      script:
        'say "Hello", instant\ntimer async 600 ms { say "tick", instant }\nlet pick = askChoice "Go"\nexit',
    });
    const ticked = () => JSON.stringify(player.session.value?.transcriptEntries).includes("tick");
    await player.activate();
    const stored = await keptAtTheQuestion(player, kept);
    assert.ok(!JSON.stringify(stored.events).includes("tick"), "the save is from before the line");
    await until(ticked, "the line", "host");
    await restarted(player, connections);
    await until(ticked, "the line again", "host");
    const before = mark(player, connections);
    await connections.current().lose();
    await offered(player, connections, before, "the offer", "step");
    assert.deepEqual(player.recovery.value, { offer: "continue", where: "session" });
    assert.equal(player.lossAfter.value, "restart");
    assert.equal(connections.calls(), 1, "no second restart by itself");
    assert.deepEqual(restartRows(player), ["restarted: The Playroom restarted after an error."]);
    assert.deepEqual(outcomes(player), ["restarted", "stopped"]);
    // Continue in the dialog restarts it as the Playroom did, and the row counts it.
    await player.activate();
    await until(
      () => !player.stopped.value && player.session.value?.state.foregroundAction != null,
      "the question again",
      "step",
    );
    assert.deepEqual(restartRows(player), [
      "restarted: The Playroom restarted 2 times after an error.",
    ]);
    return end();
  },
);

RERUN.rows(
  "an observation unanswered at the loss",
  "a restart after a loss with the clock's observation unanswered lets the script's timer go on",
  async (context, topology, end) => {
    const { connections, player, kept } = await page(context, topology, {
      script:
        'say "Hello", instant\ntimer async 600 ms { say "tick", instant }\nlet pick = askChoice "Go"\nexit',
    });
    await player.activate();
    await keptAtTheQuestion(player, kept);
    connections.first.hold("observeTime");
    const observed = player.observe();
    await connections.first.held();
    await restarted(player, connections);
    connections.first.release();
    assert.equal(await observed, null, "the lost session's observation");
    await until(
      () => JSON.stringify(player.session.value?.transcriptEntries).includes("tick"),
      "the timer after the restart",
      "host",
    );
    return end();
  },
);

RERUN.rows(
  "a loss after the session moved on",
  "a loss after the session moved on past its earlier loss restarts it by itself again, and the row counts both",
  async (context, topology, end) => {
    const { connections, player, kept } = await page(context, topology, { script: WITNESS });
    await player.activate();
    const first = await keptAtTheQuestion(player, kept);
    await restarted(player, connections);
    await answerFirst(player);
    for (const within = withinHostTime(); ;) {
      const stored = await kept.session(SCOPE);
      if (stored !== null && stored.events.length > first.events.length) break;
      assert.ok(within(), "the next question was not kept");
      await turns(1);
    }
    await restarted(player, connections);
    assert.equal(connections.calls(), 2);
    assert.deepEqual(restartRows(player), [
      "restarted: The Playroom restarted 2 times after an error.",
    ]);
    assert.deepEqual(outcomes(player), ["restarted", "restarted"]);
    return end();
  },
);

RERUN.rows(
  "a restart that cannot open",
  "a restart whose fresh connection cannot open says so in the dialog over the session, and Continue there restarts it",
  async (context, topology, end) => {
    const { connections, player, kept } = await page(context, topology);
    await player.activate();
    await keptAtTheQuestion(player, kept);
    connections.failNext();
    const before = mark(player, connections);
    await connections.first.lose();
    await offered(player, connections, before, "the offer", "step");
    assert.deepEqual(player.recovery.value, { offer: "continue", where: "session" });
    assert.equal(player.lossAfter.value, "failedRestart");
    assert.deepEqual(restartRows(player), [], "a restart that failed advances no row");
    // The loss stopped at the dialog; the failed attempt has a record of its own.
    assert.deepEqual(outcomes(player), ["stopped", "failed"]);
    await player.activate();
    await until(
      () => !player.stopped.value && player.session.value?.state.foregroundAction != null,
      "the question again",
      "step",
    );
    assert.equal(connections.calls(), 2);
    await onTheFreshConnection(player, connections);
    assert.deepEqual(restartRows(player), ["restarted: The Playroom restarted after an error."]);
    assert.deepEqual(outcomes(player), ["restarted", "failed"], "the attempt's failure stays");
    return end();
  },
);

RERUN.rows(
  "a restart lost after its restore",
  "a restart lost after its restore leaves the lost answer, decided at that restore, to the Continue that shows the session",
  async (context, topology, end) => {
    const { connections, player, kept } = await page(context, topology, { script: WITNESS });
    await player.activate();
    await keptAtTheQuestion(player, kept);
    // The answer is admitted; the save after it is held, so the loss loses it.
    connections.first.hold("captureKeep");
    await answerFirst(player);
    await connections.first.held();
    // The restart's fresh connection restores the save, then is lost as it begins recording.
    const opened = nextOpened(connections, (fresh) => fresh.hold("beginRecording"));
    await connections.first.lose();
    connections.first.release();
    const fresh = await opened;
    await fresh.held();
    const before = mark(player, connections);
    await fresh.lose();
    fresh.release();
    // Each wait below may include a fresh Worker's start, which the host's load decides.
    await offered(player, connections, before, "the offer", "host");
    assert.equal(player.lossAfter.value, "failedRestart");
    await player.activate();
    await until(
      () => !player.stopped.value && player.session.value?.state.foregroundAction != null,
      "the question again",
      "host",
    );
    assert.deepEqual(restartRows(player), [
      "restart-lost-action: The Playroom restarted after an error. The last thing you did wasn't saved.",
    ]);
    assert.deepEqual(outcomes(player), ["lostAction", "failed"]);
    return end();
  },
);

/** How many saves `connection` was asked to capture. */
const captures = (connection: TopologyBridge) =>
  connection.posts.filter((post) => post.op === "captureKeep").length;

RERUN.rows(
  "an answer that presents the next question",
  "an admitted answer renews the save, once also where it presents the next question",
  async (context, topology, end) => {
    // An answer followed by a short wait: only the answer's save.
    const waiting = await page(context, topology, {
      script: 'let a = askChoice "A"\nwait 3 s\nexit',
    });
    await waiting.player.activate();
    await keptAtTheQuestion(waiting.player, waiting.kept);
    await until(() => waiting.connections.first.unanswered() === 0, "the question's save", "host");
    const asked = captures(waiting.connections.first);
    await answerFirst(waiting.player);
    await until(() => captures(waiting.connections.first) > asked, "the answer's save", "host");
    waiting.scope.stop();
    const { connections, player, kept } = await page(context, topology, {
      script: 'let a = askChoice "A"\nlet b = askChoice "B"\nexit',
    });
    await player.activate();
    const first = await keptAtTheQuestion(player, kept);
    await until(() => connections.first.unanswered() === 0, "the first save", "host");
    const before = captures(connections.first);
    await answerFirst(player);
    for (const within = withinHostTime(); ;) {
      const stored = await kept.session(SCOPE);
      if (stored !== null && stored.events.length > first.events.length) break;
      assert.ok(within(), "the next question was not kept");
      await turns(1);
    }
    await turns(10);
    assert.equal(captures(connections.first), before + 1);
    return end();
  },
);

RERUN.rows(
  "a long wait on a hidden page",
  "a wait of the interval's length renews the save as it begins, and again at the interval while the page is hidden",
  async (context, topology, end) => {
    const { connections, player } = await page(context, topology, {
      script: 'say "Hello", instant\nwait 200 ms\nwait 5800 ms\nexit',
    });
    Object.assign(globalThis.document, { visibilityState: "hidden" });
    await player.activate();
    await until(() => connections.first.unanswered() === 0, "the Start's save", "host");
    const atStart = captures(connections.first);
    await until(() => captures(connections.first) > atStart, "the wait's save", "host");
    const waitBegan = captures(connections.first);
    await until(() => captures(connections.first) > waitBegan, "the interval's save", "host");
    assert.notEqual(player.session.value?.state.status, "halted", "before the wait ends");
    return end();
  },
);

RERUN.rows(
  "a wait shorter than the interval",
  "a wait of exactly the interval renews the save as it begins, and one a millisecond shorter does not",
  async (context, topology, end) => {
    for (const [waitMs, saves] of [
      [5000, 1],
      [4999, 0],
    ] as const) {
      const { connections, player, scope } = await page(context, topology, {
        script: `say "Hello", instant\nwait 200 ms\nwait ${waitMs} ms\nexit`,
      });
      await player.activate();
      await until(() => connections.first.unanswered() === 0, "the Start's save", "host");
      const atStart = captures(connections.first);
      await new Promise((resolve) => setTimeout(resolve, 1_500));
      assert.equal(captures(connections.first), atStart + saves, `a wait of ${waitMs} ms`);
      scope.stop();
    }
    return end();
  },
);

/** Waits until the save `kept` holds says `text`, and gives it. */
async function keptSaying(kept: KeptSessionStore, text: string) {
  for (const within = withinHostTime(); ;) {
    const stored = await kept.session(SCOPE);
    if (stored !== null && JSON.stringify(stored.events).includes(text)) return stored;
    assert.ok(within(), `a save that says "${text}"`);
    await turns(1);
  }
}

RERUN.rows(
  "a permanent button's press",
  "a permanent button's admitted press renews the save, and one the session refuses neither renews it nor counts as lost",
  async (context, topology, end) => {
    const { connections, player, kept } = await page(context, topology, {
      script:
        'let a = showPermanentButton "a" {\n  say "pressed", instant\n}\nlet pick = askChoice "Go"\nexit',
    });
    await player.activate();
    await keptAtTheQuestion(player, kept);
    await until(() => connections.first.unanswered() === 0, "the question's save", "host");
    const asked = captures(connections.first);
    await player.pressPermanentButton(player.permanentButtons.value[0]!.buttonId);
    await until(() => captures(connections.first) > asked, "the press's save", "host");
    await keptSaying(kept, "pressed");
    await turns(5);
    // A button the session does not know: `unknownButton`.
    const pressed = captures(connections.first);
    await player.pressPermanentButton(999);
    await turns(10);
    assert.equal(captures(connections.first), pressed, "a refused press renews nothing");
    await restarted(player, connections);
    assert.deepEqual(restartRows(player), ["restarted: The Playroom restarted after an error."]);
    return end();
  },
);

RERUN.rows(
  "a lock dialog's submission",
  "the player's submission in a lock dialog that the lost engine never answered is the last thing the player did",
  async (context, topology, end) => {
    const { connections, player, kept } = await page(context, topology, {
      script: 'let locked = encryptText("chosen")\nwait 4 s\nexit',
    });
    await player.activate();
    await until(() => player.lock.dialog.value?.dialog.kind === "lock", "the lock dialog", "host");
    // The dialog's own save.
    for (const within = withinHostTime(); (await kept.session(SCOPE)) === null;) {
      assert.ok(within(), "the dialog was not kept");
      await turns(1);
    }
    await until(() => connections.first.unanswered() === 0, "the dialog's save", "host");
    connections.first.hold("answerLock");
    player.lock.submit({ password: "secret words", timeLockMs: null });
    await connections.first.held();
    await connections.first.lose();
    connections.first.release();
    await until(() => connections.calls() === 1 && !player.stopped.value, "the restart", "host");
    assert.deepEqual(restartRows(player), [
      "restart-lost-action: The Playroom restarted after an error. The last thing you did wasn't saved.",
    ]);
    return end();
  },
);

RERUN.rows(
  "a new Start over an earlier run's save",
  "a new Start whose first save is refused is not restarted from the earlier run's save, which stays for a reload (#4506)",
  async (context, topology, end) => {
    const store = memoryKeptSessionStore();
    const refusal = { on: false, refused: 0 };
    const kept: KeptSessionStore = {
      ...store,
      publish: (scope, update, base) => {
        if (!refusal.on) return store.publish(scope, update, base);
        refusal.refused += 1;
        return Promise.reject(new Error("The store refused the write."));
      },
    };
    const { connections, player, start } = await page(context, topology, {
      kept,
      script:
        'let a = askChoice "First"\nsay "earlier run", instant\nlet b = askChoice "Second"\nexit',
    });
    await player.activate();
    await keptAtTheQuestion(player, kept);
    await answerFirst(player);
    const earlier = await keptSaying(kept, "earlier run");
    refusal.on = true;
    player.prepare(start);
    await player.activate();
    await until(() => refusal.refused > 0, "the new run's save refused", "host");
    const before = mark(player, connections);
    await connections.first.lose();
    await offered(player, connections, before, "the offer", "step");
    assert.deepEqual(player.recovery.value, { offer: "start", where: "session" });
    assert.equal(connections.calls(), 0, "nothing restarts by itself");
    assert.ok(!JSON.stringify(player.session.value?.events).includes("earlier run"));
    assert.deepEqual(await kept.session(SCOPE), earlier, "the earlier run's save stays");
    return end();
  },
);

/**
 * A run kept at its first question and then at its second, in a store that gives the first save once `swap` is on, as
 * another page that wrote it back would.
 */
async function twoSavesOfOneRun(context: TestContext, topology: Topology) {
  let earlier: Awaited<ReturnType<KeptSessionStore["session"]>> = null;
  const { kept, swap } = swappingStore(async () => earlier);
  const run = await page(context, topology, {
    kept,
    script: 'let a = askChoice "A"\nsay "choice kept", instant\nlet b = askChoice "B"\nexit',
  });
  await run.player.activate();
  earlier = await keptAtTheQuestion(run.player, kept);
  await answerFirst(run.player);
  await keptSaying(kept, "choice kept");
  await turns(5);
  return { ...run, swap };
}

RERUN.rows(
  "a save changed before the restore",
  "a restart whose save another page replaced before its restore, here by the run's earlier one, opens the dialog over the stopped session with Start again",
  async (context, topology, end) => {
    const { connections, player, swap } = await twoSavesOfOneRun(context, topology);
    // The restart found the run's own save; another page replaces it while the fresh connection prepares.
    const opened = nextOpened(connections, (fresh) => fresh.hold("prepare"));
    await connections.first.lose();
    const fresh = await opened;
    await fresh.held();
    swap.on = true;
    fresh.release();
    await until(() => player.recovery.value !== null, "the dialog", "host");
    // Without the lost run's own save there is none to continue from (#6393).
    assert.deepEqual(player.recovery.value, { offer: "start", where: "session" });
    assert.notEqual(player.session.value, null, "the stopped session stays behind the dialog");
    assert.equal(player.activation.value, null, "no start page unasked");
    // The loss stopped at the dialog; the failed attempt has a record of its own.
    assert.deepEqual(outcomes(player), ["stopped", "failed"]);
    return end();
  },
);

RERUN.rows(
  "an automatic lock step",
  "a lock step the Playroom answers by itself, lost before its reply, is no lost action of the player's",
  async (context, topology, end) => {
    const { player, kept, connections } = await page(context, topology, {
      withoutCrypto: true,
      script:
        'let a = askChoice "A"\nsay "choice kept", instant\nwait 1800 ms\nlet locked = encryptText("chosen")\nwait 4 s\nexit',
    });
    await player.activate();
    await keptAtTheQuestion(player, kept);
    connections.first.hold("answerLock");
    await answerFirst(player);
    await keptSaying(kept, "choice kept");
    await connections.first.held();
    assert.equal(player.lock.dialog.value, null, "no dialog: the lock answers by itself");
    await connections.first.lose();
    await until(() => connections.calls() === 1 && !player.stopped.value, "the restart", "host");
    assert.deepEqual(restartRows(player), ["restarted: The Playroom restarted after an error."]);
    return end();
  },
);

RERUN.rows(
  "an earlier save of the same run",
  "a restart does not go on from an earlier save of the run than the one this page stored last",
  async (context, topology, end) => {
    const { connections, player, swap } = await twoSavesOfOneRun(context, topology);
    swap.on = true;
    const before = mark(player, connections);
    await connections.first.lose();
    await offered(player, connections, before, "the offer", "step");
    assert.deepEqual(player.recovery.value, { offer: "start", where: "session" });
    assert.equal(connections.calls(), 0, "nothing restarts by itself");
    return end();
  },
);

RERUN.rows(
  "a tab opened at once or by the player",
  "a tab the Playroom opens at once, lost before its reply, is no lost action; one the player opened is",
  async (context, topology, end) => {
    for (const [input, row] of [
      [null, "restarted: The Playroom restarted after an error."],
      [
        "button",
        "restart-lost-action: The Playroom restarted after an error. The last thing you did wasn't saved.",
      ],
    ] as const) {
      const { player, kept, connections, scope } = await page(context, topology, {
        script: 'openUrl("https://example.com")\nwait 4 s\nexit',
      });
      await player.activate();
      await keptAtTheQuestion(player, kept);
      connections.first.hold("openUrl");
      const input_ = await runtimeInput();
      const opening = input_.runInput(
        player.inputSection,
        presentedAction(player.session.value!),
        presentedAction,
        input_.intents.url(() => true, input),
      );
      await connections.first.held();
      await connections.first.lose();
      await opening.catch(() => {});
      await until(() => connections.calls() === 1 && !player.stopped.value, "the restart", "host");
      assert.deepEqual(restartRows(player), [row], `a tab opened by ${input ?? "the Playroom"}`);
      scope.stop();
    }
    return end();
  },
);

RERUN.rows(
  "an answer during the save's write",
  "a save holds the answers its capture followed: one admitted while its write was under way is the last thing lost",
  async (context, topology, end) => {
    const store = memoryKeptSessionStore();
    let release: (() => void) | null = null;
    const kept: KeptSessionStore = {
      ...store,
      publish: async (scope, update, base) => {
        // The first write waits until the test releases it.
        if (release === null) await new Promise<void>((resolve) => (release = resolve));
        return store.publish(scope, update, base);
      },
    };
    context.after(() => release?.());
    const { connections, player } = await page(context, topology, { kept, script: WITNESS });
    await player.activate();
    // The question's first save captured the session before the answer; its write is held.
    await until(() => release !== null, "the first save's write", "host");
    await answerFirst(player);
    await connections.first.lose();
    release!();
    await until(() => connections.calls() === 1 && !player.stopped.value, "the restart", "host");
    assert.deepEqual(restartRows(player), [
      "restart-lost-action: The Playroom restarted after an error. The last thing you did wasn't saved.",
    ]);
    return end();
  },
);

RERUN.rows(
  "a refused lock submission sent again",
  "a lock submission the bridge refused and the lock sent again, then admitted and saved, is no lost action",
  async (context, topology, end) => {
    const { connections, player } = await page(context, topology, {
      script: 'let locked = encryptText("chosen")\nwait 4 s\nexit',
    });
    // The first `answerLock` is refused as from a stale basis, which changed nothing; the lock sends it again.
    const client = connections.first.bridge.client;
    const section = client.section.bind(client);
    let refused = 0;
    const refusing = (send: SectionSend) => {
      // EVIDENCE: invariant: every send but the first `answerLock` goes on unchanged.
      return ((...call: Parameters<SectionSend>) => {
        if (call[0] !== "answerLock" || refused > 0) return send(...call);
        refused += 1;
        return Promise.reject(
          new RequestError({
            kind: "bridge",
            class: "BridgeRequestError",
            code: "basis",
            message: "Refused by the test.",
            ended: false,
          }),
        );
      }) as SectionSend;
    };
    // EVIDENCE: invariant: the client's own section, whose body gets the refusing send.
    client.section = ((session, ticket, body) =>
      section(session, ticket, (send) => body(refusing(send)))) as typeof client.section;
    await player.activate();
    await until(() => player.lock.dialog.value?.dialog.kind === "lock", "the lock dialog", "host");
    await until(() => connections.first.unanswered() === 0, "the dialog's save", "host");
    const asked = captures(connections.first);
    player.lock.submit({ password: "secret words", timeLockMs: null });
    await until(
      () => player.session.value?.state.foregroundAction?.kind === "delay",
      "the wait",
      "host",
    );
    assert.equal(refused, 1);
    // The save after the admitted submission.
    await until(
      () => captures(connections.first) > asked && connections.first.unanswered() === 0,
      "the submission's save",
      "host",
    );
    await turns(5);
    await connections.first.lose();
    await until(() => connections.calls() === 1 && !player.stopped.value, "the restart", "host");
    assert.deepEqual(restartRows(player), ["restarted: The Playroom restarted after an error."]);
    return end();
  },
);

test("Details copy how often and when the Playroom restarted, its build, and each outcome with its error's code or name, whole message and place", () => {
  const loss = (
    at: number,
    outcome: "restarted" | "lostAction" | "failed" | "stopped",
    code: string | null = null,
  ) => ({
    error: { name: "BridgeLostError", message: 'The engine stopped at say "secret".' },
    code,
    facts: {
      place: outcome === "restarted" ? { path: "main.tease", line: 12 } : null,
      placeAgeMs: null,
      calls: null,
      unanswered: null,
      lastAnswerMs: null,
    },
    at,
    outcome,
  });
  const build = {
    commit: "0123456789abcdef",
    dirty: true,
    mode: "production",
    appVersion: "1.2.0",
  };
  assert.equal(
    restartReport(
      [
        loss(0, "restarted"),
        loss(60_000, "lostAction"),
        loss(120_000, "failed", "halted"),
        loss(120_500, "stopped"),
      ],
      build,
    ),
    [
      "Playroom restarts: 2",
      "Build: 1.2.0 0123456789ab+ (production)",
      "",
      '1970-01-01T00:00:00.000Z  Restarted  BridgeLostError: The engine stopped at say "secret". (main.tease, line 12)',
      "",
      '1970-01-01T00:01:00.000Z  Restarted, last action not saved  BridgeLostError: The engine stopped at say "secret".',
      "",
      '1970-01-01T00:02:00.000Z  Could not restart  halted: The engine stopped at say "secret".',
      "",
      '1970-01-01T00:02:00.500Z  Stopped  BridgeLostError: The engine stopped at say "secret".',
    ].join("\n"),
  );
  assert.match(
    restartReport([], { commit: null, dirty: null, mode: null, appVersion: null }),
    /^Playroom restarts: 0\nBuild: unknown$/u,
  );
});

test("a Playroom whose bridge never becomes ready gives that bridge's failure", async (context) => {
  browser(context);
  const failure = new Error("No engine host.");
  const scope = effectScope();
  context.after(() => scope.stop());
  const player = scope.run(() => usePlayerSession({ bridge: Promise.reject(failure) }))!;
  await assert.rejects(player.bridge, (error) => error === failure);
});

// A Playroom that ended, before its bridge was ready or after, hears nothing of that bridge's loss.
test("a lost bridge is reported once, by its live Playroom, not by those that ended on it", async (context) => {
  browser(context);
  const hostErrors = hostErrorLog(context);
  serveScripts(KEEPS_AT_A_QUESTION);
  const connections = await topologyConnections(context, "worker");
  const { bridge } = connections.first;
  const mounted = (given: Promise<PlayerBridge>) => {
    const scope = effectScope();
    context.after(() => scope.stop());
    return {
      player: scope.run(() => usePlayerSession({ bridge: given }))!,
      end: () => scope.stop(),
    };
  };
  const gate = Promise.withResolvers<PlayerBridge>();
  const early = mounted(gate.promise);
  const ready = mounted(Promise.resolve(bridge));
  await ready.player.bridge;
  ready.end();
  const live = mounted(Promise.resolve(bridge));
  await live.player.bridge;
  early.end();
  gate.resolve(bridge);
  await early.player.bridge;
  await connections.first.lose();
  await until(() => hostErrors() > 0, "the live Playroom's report", "step");
  await turns(5);
  assert.equal(hostErrors(), 1, "only the live Playroom reports the loss");
});

test("a saved-data import confirmed in the Debug room while a recovery waits for a fresh host that issues the lost plan's token changes no saved value", async (context) => {
  // The import's commit, the switch of the values' head that selects its staged discard, held.
  let commitReached = false;
  let releaseCommit: () => void = () => {};
  const commitHeld = new Promise<void>((resolve) => (releaseCommit = resolve));
  context.after(releaseCommit);
  const inner = memoryKeptSessionStore();
  const kept: typeof inner = {
    ...inner,
    async gate(scope, generation, apply) {
      if (generation !== null) {
        commitReached = true;
        await commitHeld;
      }
      return inner.gate(scope, generation, apply);
    },
  };
  const own = importStorage(SCOPE, kept);
  await own.provider.replace([{ key: "local", value: "keep" }]);
  const { connections, player, start } = await page(context, "worker", {
    room: "debug",
    storage: own.provider,
    kept,
    imports: own.sessionImports,
  });
  assert.equal(player.rooms.current.value, "debug");
  // The question's first keep stays unanswered, so the loss finds no save of this run and offers Start again (#6248).
  connections.first.hold("captureKeep");
  await player.activate();
  await until(
    () => player.session.value?.state.foregroundAction != null,
    "the question shows",
    "step",
  );
  await connections.first.held();
  // A review of the script's normal saved data, which the Debug room leaves open, before the loss.
  const reviewed = await player.reviewSavedDataImport({
    scripts: [
      { scope: SCOPE, name: null, photos: [], entries: [{ key: "incoming", value: "new" }] },
    ],
    images: [],
  });
  // Not the shown script's own saved data in the Debug room: the import takes no preparation of its own.
  assert.equal(reviewed.scripts[0]?.shown, false);
  const before = mark(player, connections);
  await connections.first.lose();
  await offered(player, connections, before, "the offer", "step");
  // The click recovers onto a fresh host, whose preparation is held while the player confirms the import.
  const opened = nextOpened(connections, (fresh) => fresh.hold("prepare"));
  const recovering = player.activate();
  const fresh = await opened;
  context.after(() => fresh.release());
  await fresh.held();
  assert.equal(player.canImportSavedData.value, true);
  const importing = player.importSavedData(reviewed, new Set([SCOPE]));
  await until(() => commitReached, "the import's commit", "host");
  fresh.release();
  await recovering;
  assert.ok(
    fresh.posts.some(
      (post) =>
        (post.op === "start" || post.op === "restoreKept") &&
        typeof post.args === "object" &&
        post.args !== null &&
        "plan" in post.args &&
        post.args.plan === start.plan,
    ),
    "the fresh host issued the lost plan's token",
  );
  releaseCommit();
  await importing;
  assert.deepEqual(
    await own.values(),
    [{ key: "local", value: "keep" }],
    "the import retired with the lost host",
  );
});

RERUN.rows(
  "a sound's first save",
  "a sound is kept once it loaded, not when it was asked for: a save before then would hold it unloaded, at no position",
  async (context, topology, end) => {
    const { connections, player } = await page(context, topology, {
      // The sound begins after the session showed, with a wait too short to be kept for.
      script: 'wait 300 ms\nplayAudio async "music.mp3"\nwait 4 s\nexit',
      media: true,
    });
    await player.activate();
    await until(() => player.session.value?.state.foregroundAction != null, "the wait", "step");
    await turns(10);
    const shown = captures(connections.first);
    await until(() => (player.session.value?.state.media.length ?? 0) > 0, "the sound", "host");
    assert.equal(player.session.value!.state.media[0]!.loaded, false);
    await turns(10);
    assert.equal(captures(connections.first), shown, "no save of the unloaded sound");
    // Its element is one of the page's, primed ones included: each loads.
    for (const audio of audios) audio.dispatchEvent(new Event("loadedmetadata"));
    await until(
      () => player.session.value?.state.media[0]?.loaded === true,
      "the sound loaded",
      "step",
    );
    await until(() => captures(connections.first) > shown, "the loaded sound's save", "host");
    return end();
  },
);
