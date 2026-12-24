import { computed, readonly, ref, shallowRef, watch } from "vue";
import { tryOnScopeDispose } from "@vueuse/core";
import type { ReleaseName } from "../../../../playground/package-catalog.js";
import type { PlayerPermanentButtonPresentation } from "../../../presentation/model.js";
import { browserMediaUrls } from "../../../media/browser-capture.js";
import type { TransferView } from "../../../persistence/player-data/contract.js";
import type { ParentInput } from "../parentInput";
import {
  CapturedMediaStore,
  isCapturedMediaReference,
  type CapturedMediaRepository,
} from "../../../media/captured-media.js";
import {
  browserCapturedMediaLocks,
  capturedMediaStorage,
} from "../../../media/captured-media-persistence.js";
import { browserImageDecoder, type ImageDecoder } from "../../../media/image-file.js";
import { type LockDialogInput } from "../../../encryption/lock-service.js";
import type { LockServices } from "../../../encryption/content-lock.js";
import {
  hasEnded,
  playerTemporalContext,
  playerRuntimePermanentButtons,
  type PlayerSession,
} from "../../../runtime/runtime-view.js";
import {
  bridgeOf,
  endsQuietly,
  type PlayerBridge,
  type RequestOrigin,
  type ServiceSection,
  type SessionSection,
  type AnsweringSection,
  type SessionRequestOptions,
} from "../../../runtime/player-bridge.js";
import type { SessionOp } from "../../../engine-bridge/op-catalogue.js";
import type { DebugFormReply } from "../../../engine-bridge/ops/statement-steps.js";
import type { BridgeClient } from "../../../engine-bridge/client.js";
import { RETIRED, type InputSection, type InputSectionHost } from "./runtime-input";
import {
  keptPhotoReferences,
  type KeptRoomStore,
  type KeptSessionStore,
  type SessionImports,
} from "../../../persistence/kept-sessions.js";
import type { SavedDataHost } from "../../../persistence/saved-data.js";
import { playerBuildIdentity } from "../../../build-identity.js";
import {
  admittedStorageEntries,
  type ScriptStorageProvider,
} from "../../../persistence/script-storage.js";
import { type PlayerDiagnostic } from "../../../media/session-camera.js";
import {
  PlayerNotices,
  playerNoticeKeys,
  playerNotices,
  type PlayerNotice,
} from "../../../presentation/notices.js";
import type { TemporalContext } from "../../../../src/index.js";
import type { PageRecorder } from "../../../persistence/debug-recording/page-recorder.js";
import type { RecordingLink } from "../../../persistence/debug-recording/recording-link.js";
import type { WireReceipt } from "../../../engine-bridge/client.js";

import { useRuntimeSceneClock, type SectionWork } from "./useRuntimeSceneClock";
import { useEngineConnection, type IssuedPlan } from "./useEngineConnection.js";
import { useScreenWakeLock } from "./useScreenWakeLock";
import { useCallView } from "./useCallView.js";
import { usePlayerCameraLifecycle, useSessionCamera } from "./usePlayerCameras.js";
import { usePlayerSessionServices } from "./usePlayerSessionServices.js";
import { useExportCandidate } from "./activation/useExportCandidate.js";
import type { Origin } from "./activation/useActivationRun.js";
import { useRandomControl } from "./useRandomControl.js";
import { useDebugModeAndTrace } from "./useDebugModeAndTrace.js";
import { useSessionMedia } from "./useSessionMedia.js";
import { useSessionRewind, type RewindView } from "./useSessionRewind.js";
import { createRewindSeeks, type RewindSeeks } from "./rewindSeeks.js";
import { useStorageRoute, type StorageRouteOptions } from "./persistence/useStorageRoute.js";
import { useKeptSession, type KeptSessionOptions } from "./persistence/useKeptSession.js";
import {
  useSavedDataTransfer,
  type SavedDataTransferOptions,
} from "./persistence/useSavedDataTransfer.js";
import {
  useSessionTransfer,
  type SessionTransferOptions,
} from "./persistence/useSessionTransfer.js";
import {
  useSessionActivation,
  type SessionActivationOptions,
} from "./activation/useSessionActivation.js";
import { debugModeTransition, runPastStop } from "./debugModeTransition.js";
import { useSavedValues } from "./persistence/useSavedValues.js";
import { useLossRecovery } from "./activation/useLossRecovery.js";
import type { RecoveryWorker } from "../../../debug/recovery-worker/recovery-client.js";

export interface PlayerSessionOptions {
  /**
   * The engine's host: in a page, the engine's module Worker (`openEngineWorker`); in tests, a backend they build. One
   * live Playroom per bridge, which a later Playroom may reuse after the previous Playroom scope is disposed; while another
   * holds it, this Playroom never becomes ready.
   */
  bridge: Promise<PlayerBridge>;
  /**
   * Opens a fresh connection to the engine's host, ready, when the player chooses to go on after the connection was lost
   * (docs/ui/playroom-ui/START-RESUME-AND-END-A-SESSION.md "Session end and failure"); called
   * only from that click, never to revive the lost one. The hosted Playroom
   * (`main.ts`) opens a fresh engine Worker (`openEngineWorker`); without it, as in the development preview, a lost
   * connection stays the Playroom's error stop.
   */
  nextConnection?: () => Promise<PlayerBridge>;
  /**
   * Trusted host resolution of authored, package-relative media references (for example `sounds/bell.mp3`) to
   * playable URLs. Returning `null` makes the runtime treat the source as not loadable; there is no default access to
   * arbitrary URLs.
   */
  resolveAsset?: (path: string) => string | null;
  /**
   * The release of the package the host opened (#6334), which a normal-room kept session names and its Continue must be
   * of; `null` or absent for a package without releases.
   */
  release?: () => ReleaseName | null;
  /**
   * Persistent script storage for `save`/`load`/`delete` in the host's stable, opaque scope for this script and player.
   * Without it, saves last only for the session.
   */
  scriptStorage?: ScriptStorageProvider;
  /**
   * Trusted session capabilities. This is a temporary host bridge until package capability metadata exists; it is
   * neither author syntax nor a manifest format.
   */
  capabilities?: { readonly camera?: boolean };
  /** The time lock's code, the drand relays, and the device clock that locks use; the browser's by default. */
  lockServices?: LockServices;
  /**
   * Durable storage for captured photos and chosen images that a saved value references, in the script storage's scope.
   * Without a repository, they stay session media, and a keep whose saved values reference one is refused. A host with
   * persistent script storage passes it, also without a repository, so that no saved reference outlives its media.
   */
  capturedMedia?: { readonly repository: CapturedMediaRepository | null };
  /**
   * The saved data of every script this browser keeps, which export and import of saved data read and write as the
   * player's own; without it they cover only the script this Playroom shows.
   */
  savedData?: SavedDataHost;
  /** What the trusted host knows of the script, for debug exports; unknown fields are `null`. */
  debugPackage?: { readonly id: string | null; readonly version: string | null };
  /** Decodes a chosen image file before it is stored; the browser's decoder by default. */
  decodeImage?: ImageDecoder;
  /**
   * The player's time zone and date and time presentation as they are now: the account settings, else the browser's,
   * which is the default. Start and Continue resolve it again, so a changed setting applies from that point on.
   */
  temporalContext?: () => TemporalContext;
  /**
   * Where the script's session is kept, so that a reload or a later
   * visit in this browser continues it (docs/ui/playroom-ui/START-RESUME-AND-END-A-SESSION.md
   * "Session start and user activation"); in this page's memory by default. Only a script with storage that the host
   * prepares with `prepareScript` keeps one. Its store holds `scriptStorage`'s values too: a keep writes both.
   */
  keptSessions?: KeptSessionStore;
  /**
   * The imports of the store that holds both `keptSessions` and `scriptStorage`'s values
   * (docs/DATA-AND-API.md#session-transfer); without it, an import into the shown script is refused.
   */
  sessionImports?: SessionImports;
  /**
   * Whether Settings offers the saved data's export, import and Clear (default `true`); a hosted Playroom's parent owns
   * them (docs/DATA-AND-API.md "The parent's port").
   */
  savedDataSettings?: boolean | "parent";
  /**
   * A hosted Playroom's parent page, which opens its export or import dialog over the frame and resolves whether it
   * opened (docs/DATA-AND-API.md "The parent's port").
   */
  openParentTransfer?: (kind: "export" | "import", view: TransferView) => Promise<boolean>;
  /** Tells a hosted Playroom's parent page this one's theme, which the parent's dialogs take. */
  showParentTheme?: (dark: boolean) => Promise<void>;
  /** A hosted Playroom's own hold of its input, which its requests to the parent's page take (`parentInput.ts`). */
  parentInput?: ParentInput;
  /**
   * Where the debug rooms of this browser's scripts are kept (DEBUGGER.md "Debug room"): each with its own session,
   * saved values, and photos; in this page's memory by default.
   */
  debugRooms?: KeptRoomStore;
  /** The room the page opens (DEBUGGER.md "Debug room"): the script's own, `normal` by default, or its debug room. */
  room?: "normal" | "debug";
  /**
   * A hosted Playroom's request that its parent go on in the Debug room with a copy of the session (`FRAME_DEBUG`), which
   * Debug on makes there: the parent keeps both rooms (#6097).
   */
  toDebugRoom?: () => void;
  /**
   * Whether the page offers Debug (DEBUGGER.md "Playroom Debug"), `true` by default: an entry opts out with `false`, and
   * then opens the normal room whatever `room` asks.
   */
  debug?: boolean;
  /** Debug's recording of every session (docs/DEBUGGER.md "Recording"); without it, sessions are not recorded. */
  recorder?: PageRecorder;
  /**
   * Starts a recovery Worker after a lost engine Worker (docs/DEBUGGER.md "Recovery"), or gives `null`; without it,
   * Debug recovers nothing.
   */
  recoveryWorker?: () => RecoveryWorker | null;
  /** How Debug's rewind seeks; by default in a recovery Worker on the page's recording (`rewindSeeks.ts`). */
  rewindSeeks?: RewindSeeks;
}

/**
 * The options the session's owners read, by the names they have here: an owner's options type that names one this
 * interface lacks, after a rename or a removal, fails to compile on this line, where passing `options` to it would not
 * (exported so that `noUnusedLocals` keeps it).
 */
export type OwnersReadOptions = Pick<
  PlayerSessionOptions,
  keyof (KeptSessionOptions &
    StorageRouteOptions &
    SessionTransferOptions &
    SavedDataTransferOptions &
    SessionActivationOptions)
>;

/**
 * One op a section of the Playroom's sent to the session, with the section's work and, for an input's or a service's
 * op, the origin it was sent under (`onSessionWrite`).
 */
export interface SessionWrite {
  readonly work: SectionWork;
  readonly op: SessionOp;
  readonly origin: RequestOrigin | null;
}

// Presentation lifecycle around the shown session. It holds the shown `PlayerSession` publication; the engine's host
// owns the canonical runtime state. This host records which session is shown, when presentation must reset, maps
// browser time onto the session's scene time, and plays the session's media on browser elements.
export function usePlayerSession(options: PlayerSessionOptions) {
  const resolvePackageAsset = options.resolveAsset ?? (() => null);
  const diagnostics = shallowRef<readonly PlayerDiagnostic[]>([]);
  const reportDiagnostic = (diagnostic: PlayerDiagnostic) => {
    console.warn(`[playroom] ${diagnostic.code}: ${diagnostic.message}`);
    diagnostics.value = [...diagnostics.value, diagnostic];
  };
  // The session composable's shared state, which its owners read: the shown session, and what holds or stops it.
  const session = shallowRef<PlayerSession | null>(null);
  /** Whether the shown session runs or waits. */
  const sessionLive = computed(
    () =>
      session.value !== null &&
      (session.value.state.status === "running" || session.value.state.status === "waiting"),
  );
  // While the session is paused at a random draw (DEBUGGER.md "Random draws"), it holds like an inspected state until
  // the draw is resolved.
  const drawPending = computed(() => session.value?.state.randomDraw != null);
  // A session of generated code at a Debug statement stop (#3027) holds as a draw does, until Step or Run goes on.
  const atStatementStop = computed(() => session.value?.facts.steps?.stop?.kind === "statement");
  // An exception of the Playroom itself stops the session where it stands (docs/ui/playroom-ui/START-RESUME-AND-END-A-SESSION.md "Session end
  // and failure"): nothing of it runs, observes time, or takes input any more. Its transcript and Stage stay for the
  // error dialog, until the next Start. A lost engine connection stops it the same way, until a restart, the
  // Playroom's own or the player's click, replaced the connection (`lost`).
  const stopped = computed(() => hostError.value !== null || halting.value || lost.value);
  const held = computed(
    () => inspecting.value || drawPending.value || atStatementStop.value || stopped.value,
  );
  // The clock also holds while a development-time jump steps, by that jump's token (`holdClockForJump`).
  const jumpHold = shallowRef<symbol | null>(null);
  const clockHeld = computed(() => held.value || jumpHold.value !== null);
  // The session as other parts of the Playroom service it: none while a restored state is inspected or a draw is paused.
  const servicedSession = computed(() => (held.value ? null : session.value));
  // A new session remounts the transcript and resets interaction-local state.
  const generation = ref(0);
  const interactionReset = ref(0);
  // Changes when another chat shows: a session the player did not have on screen before (`showSession`).
  const chat = ref(0);
  // The epoch the shown session was shown under (`inputEpoch`).
  let shownEpoch = 0;
  // The engine's host and this Playroom's hold on it (`session/useEngineConnection.ts`). Once it is ready, the Playroom's
  // random control takes its claim, its loss is observed (`bridgeLost`), and the tracing setting is sent before any
  // Start that waits for it.
  const connection = useEngineConnection({
    bridge: options.bridge,
    nextConnection: options.nextConnection ?? null,
    isDisposed: () => disposed,
    replaced() {
      debug.reconnected();
      random.reconnected();
    },
    claimed: (generation) => random.claimed(generation),
    lost: (error) => bridgeLost(error),
    ready(ready) {
      engineClient.value = ready.client;
      flushTracing(ready);
      flushRandom(ready, null);
    },
    unreachable() {
      debug.dropPending();
      random.dropPending();
    },
  });
  const {
    now: bridgeNow,
    currentConnection,
    prepareGeneratedPackage,
    prepareDevelopmentScenario,
  } = connection;
  // The activation under way: its preparation, begin, completions and error stop (`session/activation/`).
  const {
    activationRun,
    beginningPlan,
    hostError,
    lost,
    lossError,
    workerLoss,
    recoveryOffer,
    lossAfter,
    restartLog,
    restartDetailsOpen,
    endRestarts,
    stopByPlayer,
    recoveryToStartPage,
    stopDialogOpened,
    halting,
    reportActivationError,
    reportPageError,
    lose,
    activation,
    beginning,
    startStepping,
    recordBeginningDebugMode,
    lastStart,
    adoptChoice,
    supersede,
    epoch,
    onEpoch,
    prepare,
    prepareStart,
    prepareRestore,
    activate,
    temporalCapture,
    remember,
    scriptSource,
  } = useSessionActivation({
    options,
    session,
    stopped,
    notices: () => notices,
    restartStopped: () => lossRecovery.lost(session.value),
    bridgeNow,
    currentConnection,
    requireBridge: connection.require,
    connection,
    inspecting: () => inspecting.value,
    endRewind: () => rewindOwner.lost(),
    isDisposed: () => disposed,
    reportDiagnostic,
    showSession,
    camera: { open: (capability) => camera.open(capability), release: () => camera.release() },
    captures: { reset: () => captures.reset() },
    device: { reset: () => device.reset() },
    primeAudio: () => primeAudio(),
    hasScriptStorage: () => scriptStorage !== undefined,
    loadScriptStorage: () => loadScriptStorage(),
    clearing: () => clearing,
    importing: () => importing,
    keptOwner: () => keptOwner,
    nextPreparation: () => nextPreparation(),
    debugModeOn: () => debugModeOn(),
    settleBeginningDebugMode: (next, on, owned) =>
      clock.section("statementTransition", next, owned, (section) =>
        debugModeTransition(section, on, owned, undefined, () => oweDebugMode(next.id)),
      ),
    tracingIntent: () => tracingIntent(),
    adoptRandom: (next, origin) => adoptRandom(next, origin),
    startRandom: () => startRandom(),
    random: {
      issuedRandom: () => random.issuedRandom(),
      prepareControl: (held) => random.prepareControl(held),
      oweDebugMode: (id) => oweDebugMode(id),
      oweContinue: (id, capture) =>
        random.oweAfterDraw(
          id,
          async (section) => (await section.send("continue", { capture })).kind === "recorded",
        ),
    },
    resolveTemporalContext: () => resolveTemporalContext(),
  });
  /**
   * The engine Worker was lost: the session stops as at a Playroom error. With a replacement (`nextConnection`), the
   * Playroom's own restart, or the player's next Start or Continue, first opens a fresh connection
   * (`useSessionActivation`); without one, as in the development preview, the error stop stays. An intentional
   * `terminate()` is no loss and never reaches it.
   */
  function bridgeLost(error: Error) {
    if (disposed) return;
    const lost = bridgeNow();
    if (lost !== null) retiredHosts.add(lost);
    connectionLosses.value += 1;
    // What this Playroom asked the lost host for went with it.
    debug.dropPending();
    random.dropPending();
    traceId.value = null;
    // Debug's rewind ends its hold: the live session it held shows again, stopped.
    retireRewind("loss");
    // Debug's view of the stopped session from its recording, for a loss that stops at the dialog; the Playroom's own
    // restart starts it once it gives way to the dialog (`restartStopped`).
    if (!lose(error)) lossRecovery.lost(session.value);
  }
  // Counts the engine connections this Playroom lost or ended: what was read in such a host, such as a session import's
  // review, goes.
  const connectionLosses = ref(0);
  // The hosts this Playroom lost or ended. A lost one stays the connection until its replacement, and answers nothing.
  const retiredHosts = new WeakSet<PlayerBridge>();
  /** The current host while it can answer this Playroom: neither lost, nor ended, nor outliving the Playroom. */
  function liveHost(): PlayerBridge | null {
    const host = bridgeNow();
    return host === null || disposed || retiredHosts.has(host) ? null : host;
  }
  // The client of the engine connection this Playroom last took, which the wait dialog watches.
  const engineClient = shallowRef<BridgeClient | null>(null);
  /**
   * The player's Stop of a Tease whose engine Worker did not answer (docs/ui/playroom-ui/START-RESUME-AND-END-A-SESSION.md "Session end and
   * failure"): the Worker ends, as no loss; the session ends without a stop dialog; the room's kept session is
   * discarded, so no Continue runs the same computation again; the start page offers Start, whose click opens a fresh
   * Worker.
   */
  function stopUnanswered() {
    const host = bridgeNow();
    if (disposed || host === null) return;
    connection.giveUp(host);
    retiredHosts.add(host);
    connectionLosses.value += 1;
    debug.dropPending();
    random.dropPending();
    traceId.value = null;
    retireRewind("loss");
    const start = lastStart.value;
    keptOwner.discardAtStop();
    // Where the Playroom's error stop stands instead, its dialog says so over the stopped session.
    if (!stopByPlayer()) return;
    endSession();
    if (start !== null) prepareStart(start);
  }
  // Debug's value trace and Debug mode (`session/useDebugModeAndTrace.ts`).
  const debug = useDebugModeAndTrace({
    bridgeNow,
    isDisposed: () => disposed,
    reportActivationError,
    reportPageError,
    session,
    stopped,
    activationRun,
    publishOwned,
    keepSessionLater: () => keepSessionLater(),
    copyToDebugRoom,
    clock: () => clock,
    room: () => shownRoom,
    hasNormalStorage: () => normalStorage !== undefined,
    inspecting: () => inspecting,
    activation: () => activation,
    epoch,
    shownEpoch: () => shownEpoch,
    recordBeginningDebugMode,
    disarmStart: () => {
      startStepping.value = false;
    },
    oweDebugMode: (id) => oweDebugMode(id),
    leaveRewind: () => void rewindOwner.returnToLive(),
    recoveredView: (shown, request) => lossRecovery.view(shown, request),
  });
  const {
    debugTracing,
    traceId,
    tracingIntent,
    flushTracing,
    debugView,
    setDebugTracing,
    setDebugMode,
    applyDebugMode,
    debugModeOn,
  } = debug;
  // Bumped when a stored photo finished loading, so presentation resolves its reference again.
  const mediaRevision = ref(0);
  const capturedMedia = new CapturedMediaStore(
    options.capturedMedia?.repository ?? null,
    browserMediaUrls,
    options.scriptStorage?.scope ?? "player",
    () => mediaRevision.value++,
  );
  // A Playroom with the session-camera grant, or whose host keeps captured and chosen media, saves a value only after storing the
  // media it references, and only while it holds the scope's live lock, so no other Playroom reclaims media it might still
  // use. Otherwise storage is used directly.
  const capturedMediaPersistence =
    options.scriptStorage &&
    (options.capabilities?.camera === true || options.capturedMedia !== undefined)
      ? capturedMediaStorage(
          options.scriptStorage,
          capturedMedia,
          browserCapturedMediaLocks(),
          keptPhotoReferences(options.keptSessions),
        )
      : undefined;
  // Where saved values and photos go: the room shown and its route (`session/persistence/useStorageRoute.ts`).
  // A hosted Debug room's saved data and session are the parent's, bound to that room as the Playroom's are to its own:
  // its storage takes the normal route, and only what it shows is the Debug room's (#6097).
  const hostedDebugRoom =
    options.savedDataSettings === "parent" && options.room === "debug" && options.debug !== false;
  const route = useStorageRoute({
    options: hostedDebugRoom ? { ...options, room: "normal" } : options,
    capturedMedia,
    capturedMediaPersistence,
    retireStaleOperations: () => retireStaleOperations(),
  });
  const { normalStorage, room, debugRoom, switchStorage, enterDebugRoom, createDebugRoom } = route;
  /** The room shown: the storage route's, or a hosted Debug room, whose storage is the parent's. */
  const shownRoom = computed(() => (hostedDebugRoom ? "debug" : room.value));
  // A hosted room asks Clear on the parent's page, in either room.
  const askedByParent = () => options.savedDataSettings === "parent";
  // A request to the parent's page (Clear's question, export, import) holds this frame's input from the press until the
  // parent's grant after it, one at a time, so that its room, Start, Continue and fullscreen stay as they were at the
  // press (`parentInput.ts`).
  const parentHeld = options.parentInput?.held ?? ref(false);
  function heldForParent<T>(work: () => Promise<T>, refused: T): Promise<T> {
    const input = options.parentInput;
    if (input === undefined) return work();
    if (input.held.value) return Promise.resolve(refused);
    return input.request(work);
  }
  // Debug after a lost engine Worker: a new activation or preparation, an error stop, another room and the unmount end
  // its recovery, as Clear, quota relief and a Start or Continue do.
  const lossRecovery = useLossRecovery({
    recorder: options.recorder,
    openWorker: options.recoveryWorker ?? (() => null),
    session,
    epoch,
    room: () => shownRoom.value,
  });
  onEpoch(() => void lossRecovery.revoke());
  watch(room, () => void lossRecovery.revoke());
  // The saved values' entry points, and the note of a change that landed on the route shown (`handOverValues`).
  const { storageProvider, operationStorage, operationReplacement, whenLanded } =
    route.handOverValues();
  // The script's saved values: read, written, edited and cleared (`session/persistence/useSavedValues.ts`).
  const savedValues = useSavedValues({
    values: { storageProvider, whenLanded },
    capturedMedia,
    session,
    generation,
    stopped,
    isDisposed: () => disposed,
    inputSection: (work, body) => inputSection(work, body),
    retireRewind: (by) => retireRewind(by),
    endSession,
    sessionInProgress: () => sessionInProgress,
    askedByParent,
    // A hosted room's Clear deletes the recordings it marked after its commit (`resumeDeletion`); the direct one waits
    // for it.
    clearRecordings: () =>
      askedByParent()
        ? () => Promise.resolve()
        : () => options.recorder?.clear() ?? Promise.resolve(),
    revokeLoss: () => void lossRecovery.revoke(),
    notices: () => notices,
    inspecting: () => inspecting,
    activation: () => activation,
    beginning: () => beginning,
    keeps: () => keptOwner,
  });
  const {
    scriptStorage,
    storedEntries,
    savedDataRevision,
    loadScriptStorage,
    readScriptStorage,
    applyScriptStorage,
    scriptStorageOptions,
    clearing,
    importing,
    debugEdits,
    liveSession,
    editSavedData,
    canClearScriptStorage,
    savedDataUnread,
    clearScriptStorage,
    clearEndsSession,
    holdImporting,
    rejectedUnlessStale,
    editsInFlight,
  } = savedValues;
  const { cameraRevision, chosenCamera, camera } = useSessionCamera({
    capturedMedia,
    reportDiagnostic,
  });
  /** Captured media resolves only through the trusted store, never as a package asset. */
  const resolveAsset = (path: string): string | null => {
    if (!isCapturedMediaReference(path)) return resolvePackageAsset(path);
    void mediaRevision.value;
    // Only an image is shown, never a stored file of another type (V30 §33).
    const resolved = capturedMedia.resolve(path, "image");
    return resolved.state === "ready" ? resolved.url : null;
  };
  const resolveTemporalContext = options.temporalContext ?? (() => playerTemporalContext());
  // Debug's rewind over the Playroom's lifetime (`session/useSessionRewind.ts`).
  const rewind = useSessionRewind({
    session,
    generation,
    connected: () => liveHost() !== null,
    isDisposed: () => disposed,
    // The rewind's show and its descendants act for the activation live at its synchronous entry.
    showSession: (next, options) => showSession(next, activationRun.current(), options),
    publishOwned: (next) => void publishOwned(next),
    epoch,
    resumeLive: (live) => {
      const origin = activationRun.current();
      adoptRandom(live, origin);
      applyDebugMode(origin);
    },
    seeks:
      options.rewindSeeks ??
      createRewindSeeks({
        recorder: options.recorder,
        openWorker: options.recoveryWorker ?? (() => null),
        build: playerBuildIdentity,
      }),
    clock: () => clock,
    activation: () => activation,
    importing: () => importing,
    clearing: () => clearing,
    beginning: () => beginning,
    editsInFlight: () => editsInFlight,
    keeping: () => keptOwner.keepingNow() !== null,
    keep: () => keptOwner.settleKeepAttempt(),
    mediaReports: () => media.pendingLoadCount,
    atStop: () => atStatementStop.value,
    publishNotice: (notice) => notices.publish(notice),
    withdrawNotice: (key) => notices.dismiss(key),
  });
  const { rewindOwner, inspecting, retireRewind, rewound, prepareInput } = rewind;
  // A Start, a Continue, a preparation or a stop take the page from Debug's rewind, as from a loss's recovery. The move
  // into the debug room goes on with the same session: it returns to it first (`copyToDebugRoom`).
  onEpoch(() => rewind.revoke("activation"));
  // Each host's last answer about each plan's debug form (`loadDebugForm`), the one fact Steps, the Random draws section
  // and Debug's random control read: a host keeps a loaded form for as long as it holds the plan, and a later answer,
  // such as a load that succeeds after one that failed, replaces an earlier one.
  const forms = new WeakMap<PlayerBridge, Map<string, DebugFormReply>>();
  const formReplies = ref(0);
  /**
   * Whether `held` has a debug form, asked of the host that gave its token while it is the live one (`liveHost`), else
   * `null`; `null` too when the connection's end cuts the request short, and any other failure is unavailable with its
   * reason.
   */
  async function debugForm(held: IssuedPlan): Promise<DebugFormReply | null> {
    // The check and the request's post have no await between them.
    if (held.issuer !== liveHost()) return null;
    let reply: DebugFormReply;
    try {
      reply = (await held.issuer.client.request("loadDebugForm", { plan: held.plan })).result;
    } catch (error) {
      if (endsQuietly(error)) return null;
      reply = {
        kind: "unavailable",
        reason: error instanceof Error ? error.message : String(error),
      };
    }
    let answers = forms.get(held.issuer);
    if (answers === undefined) forms.set(held.issuer, (answers = new Map()));
    answers.set(held.plan, reply);
    formReplies.value += 1;
    return reply;
  }
  /** The last answer about `held`'s debug form while its host is the live one; else, or before one, `null`. */
  function debugFormOf(held: IssuedPlan): DebugFormReply | null {
    void formReplies.value;
    // A connection that becomes ready, is lost or is ended by the player's Stop changes which host is current.
    void engineClient.value;
    void connectionLosses.value;
    return held.issuer === liveHost() ? (forms.get(held.issuer)?.get(held.plan) ?? null) : null;
  }
  /** Whether `held`'s host, the live one, answered that it loaded its debug form. */
  function debugFormLoaded(held: IssuedPlan): boolean {
    return debugFormOf(held)?.kind === "available";
  }
  /**
   * Owes session `id` its Debug mode, which its host refused while it was paused at a draw: once the draw is resolved,
   * Debug as it is then, taken once the session has it; turned off, the session then runs past a statement stop, after
   * the other owed requests.
   */
  function oweDebugMode(id: string) {
    random.oweAfterDraw(
      id,
      async (section, owned) => {
        const on = debugModeOn();
        if (owned() && section.session.state.debugMode !== on)
          await section.send("setDebugMode", { on });
        return section.session.state.debugMode === on;
      },
      async (section, owned) => debugModeOn() || (await runPastStop(section, owned)) || true,
    );
  }
  // The plan the Playroom's session runs now: the one the click's Start or Continue runs while it begins, else the shown
  // session's, else the prepared activation's.
  function randomPlanNow(): IssuedPlan | null {
    const begun = beginningPlan();
    if (begun !== null) return begun;
    const shown = session.value;
    if (shown !== null) return { plan: shown.planToken, issuer: shown.connection };
    const pending = activation.value;
    if (pending?.kind === "continue" && pending.restored !== undefined)
      return { plan: pending.restored.planToken, issuer: pending.restored.connection };
    return statementSteps.plan.value;
  }
  // Debug's random control (`session/useRandomControl.ts`).
  const random = useRandomControl({
    bridgeNow,
    claim: connection.claim,
    isDisposed: () => disposed,
    activationRun,
    reportActivationError,
    reportPageError,
    clock: () => clock,
    session,
    inspecting,
    ownedSection,
    publishOwned,
    planNow: () => randomPlanNow(),
    formLoaded: (held) => debugFormLoaded(held),
    loadForm: (held) => debugForm(held).then((reply) => reply?.kind === "available"),
  });
  const {
    flushRandom,
    adoptRandom,
    startRandom,
    setRandomControl,
    forgetRandomHistory,
    settleUncontrolledDraw,
    resolveRandomDraw,
    randomTried,
    randomRevision,
  } = random;
  // The transcript revision through which the session's transcript shows directly, as history: what development time
  // jumps published. -1 for none in this generation.
  const jumpedRevision = ref(-1);
  const notices = new PlayerNotices();
  // "Recording stopped" names the current recording: a new one withdraws it.
  options.recorder?.listen({
    stopped: () => notices.publish(playerNotices.recordingStopped()),
    replaced: () => notices.dismiss(playerNoticeKeys.recordingStopped),
  });
  // A session the Playroom shows: Debug's recording witnesses its engine publication (docs/DEBUGGER.md "Recording").
  const witness = (shown: PlayerSession): void => options.recorder?.witness(shown);
  // A keep's cut in Debug's recording, from its capture's receipt (`PageRecorder.link`).
  const recordingLink = (receipt: WireReceipt | null): RecordingLink | null =>
    options.recorder?.link(receipt) ?? null;
  const noticeList = shallowRef<readonly PlayerNotice[]>([]);
  notices.subscribe((current) => (noticeList.value = current));
  // The shown session's media on browser elements (`session/useSessionMedia.ts`).
  const media = useSessionMedia({
    session,
    generation,
    held,
    stopped,
    notices,
    capturedMedia,
    resolvePackageAsset,
    resolveAsset,
    isDisposed: () => disposed,
    currentOrigin: () => activationRun.current(),
    reportActivationError,
    ownedSection,
    publishOwned,
    clock: () => clock,
    decodeImage: () => decodeImage,
  });
  const {
    audioElements,
    device,
    stageImage,
    failedStageSource,
    loadedStageSource,
    reportUnusableMedia,
    storeImageFile,
    primeAudio,
  } = media;
  /**
   * The publication boundary of work completing after a bridge reply: `next` shows only while its session owns the UI
   * (the shown store's, no Playroom error stopped it, mounted), as that store's latest publication;
   * what follows takes the returned one. Start, Continue, Return and the error stop show under `activationToken`.
   * Leaving a statement stop rebases the scene clock, so the time the stop was shown is no new sample.
   */
  function publishOwned(next: PlayerSession): PlayerSession | null {
    const shown = session.value;
    if (disposed || stopped.value || shown === null || shown.lineage !== next.lineage) return null;
    const published = bridgeOf(next).latest(next) ?? next;
    if (
      shown.facts.steps?.stop?.kind === "statement" &&
      published.facts.steps?.stop?.kind !== "statement"
    )
      clock.rebase(published);
    session.value = published;
    witness(published);
    return session.value;
  }
  // Counts arrivals at a statement stop: a session first shown at one, a move from no stop to one, and a Step's own
  // publication at one (`stepping`), the same mark again in a loop too; a publication at the stop it stands at is none.
  const stopArrivals = ref(0);
  let stepping = false;
  watch(
    session,
    (next, previous) => {
      if (next?.facts.steps?.stop?.kind !== "statement") return;
      if (
        stepping ||
        previous === null ||
        previous.lineage !== next.lineage ||
        previous.facts.steps?.stop?.kind !== "statement"
      )
        stopArrivals.value++;
    },
    { flush: "sync" },
  );
  // A late observation catches up on a copy of the session, except while Debug asks for a value trace or random
  // control: each observation then runs as it happens.
  const sceneClock = useRuntimeSceneClock(
    session,
    () => device.sample(),
    clockHeld,
    () => !debugTracing.value && random.randomControlOff(),
    publishOwned,
    // The clock's own engine errors stop the run current when it asked (#2263).
    () => {
      const origin = activationRun.current();
      return (error) => reportActivationError(origin, error);
    },
  );
  // Who hears each op a section of the Playroom's sends, with its section's work (`onSessionWrite`).
  const writeListeners = new Set<(write: SessionWrite) => void>();
  // The origin of the op an input or service section is sending, which its `heardSend`, called next, takes.
  let sending: RequestOrigin | null = null;
  /** `section`, each of whose sends `writeListeners` hear first, with `work`. */
  function heardSection(work: SectionWork, section: SessionSection): SessionSection {
    const heardSend = (op: SessionOp, args: unknown, options: SessionRequestOptions = {}) => {
      const origin = sending;
      sending = null;
      for (const listener of writeListeners) listener({ work, op, origin });
      // EVIDENCE: invariant: forwards each call as its caller paired op and arguments; input sections send answers too.
      return (section as AnsweringSection).send<SessionOp>(op as never, args as never, options);
    };
    // EVIDENCE: invariant: `heardSend` takes every call `SessionSection` and `AnsweringSection` pair, forwarded as it is.
    return {
      send: heardSend,
      get session() {
        return section.session;
      },
    } as SessionSection;
  }
  // The clock, whose sections tell `writeListeners` what they send: every section the Playroom opens but the clock's own
  // observations and catch-up opens here.
  const clock: typeof sceneClock = {
    ...sceneClock,
    section: (work, current, owned, body) =>
      sceneClock.section(work, current, owned, (section, observed) =>
        body(heardSection(work, section), observed),
      ),
  };
  // Input and the work that continues it take their session from here when they run: a session a Playroom error stopped
  // gives none, so what was admitted before the stop and runs only now does nothing. The observation's own publish can
  // cause the error, so the stop is checked again after it. `null` is no observation: stopped, no longer shown, or
  // refused twice at its turn (`clock.observe`).
  const observeForInput = async (): Promise<PlayerSession | null> => {
    if (stopped.value) return null;
    const current = await clock.observe();
    return stopped.value ? null : current;
  };
  /**
   * A section of `current` that the clock opens for `work` (`clock.section`), with that row's observation: `null` once
   * `current` no longer owns the UI; a row that observes nothing gives the section's session. The body rechecks `owned`
   * after each await: what it sends shows only while `current` owns the UI. `null` without `current` or once stopped.
   */
  function ownedSection<T>(
    current: PlayerSession | null,
    work: SectionWork,
    body: (
      section: SessionSection,
      owned: () => boolean,
      observed: PlayerSession | null,
    ) => Promise<T>,
  ): Promise<T | null> {
    if (current === null || stopped.value) return Promise.resolve(null);
    const owned = () => !disposed && !stopped.value && session.value?.lineage === current.lineage;
    return clock.section(work, current, owned, (section, observed) =>
      body(section, owned, observed),
    );
  }
  /** A service's section of the serviced session (`ownedSection`); `null` without one, or once stopped. */
  function serviceSection<T>(
    body: (section: ServiceSection, observed: PlayerSession | null) => Promise<T>,
  ): Promise<T | null> {
    return ownedSection(servicedSession.value, "service", (section, _owned, observed) =>
      body(
        // EVIDENCE: invariant: `ServiceSection` pairs each op with its arguments, which this forwards as they are.
        {
          // What the services send shows as any work completing after a reply does.
          send: (op: SessionOp, args: unknown, basis: number, origin: RequestOrigin) => {
            return keptOwner.trackAnswer(op, origin, () => {
              sending = origin;
              // EVIDENCE: invariant: the pairs `ServiceSection` made, sent on as they are; the ledger counts an answer.
              return (section as AnsweringSection).send<SessionOp>(op as never, args as never, {
                basis,
                publish: (next) => void publishOwned(next),
              });
            });
          },
        } as ServiceSection,
        observed,
      ),
    );
  }
  // The run that opened each failed input section, by its failure, for the page's reporter (`reportHostError`).
  const sectionFailures = new WeakMap<object, Origin>();
  /**
   * An input section of the shown session (`ownedSection`): its observation and ops read no basis, and an op is posted
   * only while the session owns the UI. A refusal of the stopped session (`halted`) changed nothing, as one never posted.
   * A failure rejects to the caller as it is, kept with the run current when the section opened: the page's reporter
   * stops that run, never one a same-lineage Continue began since (#2104).
   */
  const inputSection: InputSectionHost = (work, body) => {
    const origin = activationRun.current();
    return ownedSection(session.value, work, (section, owned, observed) =>
      body(
        // EVIDENCE: invariant: `InputSection` pairs each op with its arguments, which this forwards as they are.
        {
          owned,
          send: async (op: SessionOp, args: unknown, origin: RequestOrigin) => {
            if (!owned()) return RETIRED;
            try {
              return await keptOwner.trackAnswer(op, origin, () => {
                sending = origin;
                // EVIDENCE: invariant: the pairs `InputSection` made, sent on as they are; the ledger counts an answer.
                return (section as AnsweringSection).send<SessionOp>(op as never, args as never, {
                  publish: (next) => void publishOwned(next),
                });
              });
            } catch (error) {
              if (endsQuietly(error)) return RETIRED;
              throw error;
            }
          },
          get session() {
            return section.session;
          },
        } as InputSection,
        observed,
      ),
    ).catch((error: unknown) => {
      if (typeof error === "object" && error !== null) sectionFailures.set(error, origin);
      throw error;
    });
  };

  /**
   * Reports an exception of the Playroom's interface or host: an input section's failure to the run that opened the
   * section (`inputSection`), any other to the page's error reporter (`reportPageError`).
   */
  function reportHostError(error: unknown) {
    const origin =
      typeof error === "object" && error !== null ? sectionFailures.get(error) : undefined;
    if (origin === undefined) reportPageError(error);
    else reportActivationError(origin, error);
  }
  /**
   * The input sections of the composer's answers, drafts and form updates (`RuntimeInteraction`), whose callers hand a
   * failure to no reporter: the section reports it as the page's reporter does, so it stops the run that opened the
   * section, and settles with nothing (#2052). A loss or a refusal of the stopped session stays quiet.
   */
  const composerInputSection: InputSectionHost = (work, body) =>
    inputSection(work, body).catch((error: unknown) => {
      if (!endsQuietly(error)) reportHostError(error);
      return null;
    });

  const { demandCallView } = useCallView({
    session,
    stopped,
    isDisposed: () => disposed,
    publishOwned,
    currentOrigin: () => activationRun.current(),
    reportActivationError,
    held: () => rewindOwner.heldLineage(),
  });

  media.watchMedia();
  const { captures, fileStores, lockDialog, lockDraft, dropDraft, locks } =
    usePlayerSessionServices({
      camera,
      capturedMedia,
      reportDiagnostic,
      servicedSession,
      generation,
      serviceSection,
      lockServices: options.lockServices,
    });
  const {
    cameraOffered,
    captureCamera,
    cameraChoice,
    imageCapture,
    viewfinderPlacement,
    viewfinder,
  } = usePlayerCameraLifecycle({
    session,
    servicedSession,
    stopped,
    generation,
    notices,
    capturedMedia,
    camera,
    cameraRevision,
    chosenCamera,
  });
  // A stopped session's captures and cameras end; its media goes with the media watcher above.
  watch(
    stopped,
    (stop) => {
      if (!stop) return;
      captures.reset();
      fileStores.reset();
      locks.reset();
      dropDraft();
      camera.release();
      captureCamera.release();
      media.endReports();
    },
    { flush: "sync" },
  );
  const decodeImage = options.decodeImage ?? browserImageDecoder;

  // The script's kept session and its persistence operations (`session/persistence/useKeptSession.ts`).
  const keptOwner = useKeptSession({
    options,
    recordingLink,
    currentConnection,
    isDisposed: () => disposed,
    session,
    capturedMedia,
    notices,
    route,
    room,
    debugRoom,
    inspecting,
    live: sessionLive,
    held,
    errorStopped: computed(() => hostError.value !== null && !halting.value && !lost.value),
    activation,
    endSession,
    prepareStart,
    prepareRestore,
    lastStart: () => lastStart,
    remember,
    clock: () => clock,
    rejectedUnlessStale,
    savedValues: () => savedValues,
  });
  const {
    retireStaleOperations,
    nextPreparation,
    persistenceOwnership,
    owned,
    keepSessionLater,
    settleKeepAttempt,
    prepareScript,
    prepareKept,
    toStartPage,
  } = keptOwner;
  let disposed = false;
  tryOnScopeDispose(() => {
    // The trace was this Playroom's: it ends with it.
    debug.dispose(bridgeNow());
    // Its random control ends with it too, with its history.
    random.dispose(bridgeNow());
    // The activation's run ends before the Playroom gives the connection up.
    activationRun.retire();
    connection.release();
    disposed = true;
    supersede();
    media.endReports();
    device.reset();
    for (const element of audioElements.splice(0)) {
      element.pause();
      element.removeAttribute("src");
      element.load();
    }
    captures.stop();
    fileStores.stop();
    locks.stop();
    dropDraft();
    camera.release();
    captureCamera.release();
    // Issued replacements of saved values still finish and store their photos before the live lock and the session media
    // are released; a keep under way is not waited for.
    void Promise.all([
      capturedMediaPersistence?.close(),
      route.debugRoomStorageNow()?.drain(),
    ]).finally(() => capturedMedia.close());
  });

  // Export and import of saved data (`session/persistence/useSavedDataTransfer.ts`).
  const { savedScripts, reviewSavedDataImport, importSavedData } = useSavedDataTransfer({
    options,
    scriptStorage,
    normalStorage,
    room,
    capturedMedia,
    capturedMediaPersistence,
    decodeImage,
    importing,
    clearing,
    holdImporting,
    readScriptStorage,
    applyScriptStorage,
    operationStorage,
    operationReplacement,
    keptOwner,
    nextPreparation,
    persistenceOwnership,
    owned,
    inspecting,
    endSession,
    retireRewind,
    sessionInProgress: () => sessionInProgress,
  });
  // The shown script's title, once its host read it (`rememberScriptName`).
  let scriptName: string | null = null;
  /** Whether a session runs, waits for Continue, or is starting; its own view of the saved values is in use. */
  const sessionInProgress = computed(
    () =>
      beginning.value ||
      activation.value?.kind === "continue" ||
      (session.value !== null && !hasEnded(session.value)),
  );
  /**
   * Ends the session without running any more of it: its clock, captures, cameras, and media stop, a pending Start or
   * Continue is discarded, its restarts end, and any late answer belongs to an older session generation and is ignored.
   */
  function endSession() {
    supersede();
    endRestarts();
    beginning.value = false;
    activation.value = null;
    // A Continue it discards lets its keep's recording go (`PageRecorder.prepare`).
    void options.recorder?.unprepare();
    captures.reset();
    fileStores.reset();
    locks.reset();
    dropDraft();
    camera.release();
    captureCamera.release();
    device.reset();
    media.endReports();
    generation.value++;
    interactionReset.value++;
    jumpedRevision.value = -1;
    session.value = null;
  }

  /**
   * Asks one last keep of the session as the player leaves its hosted room and ends it at once, so that nothing plays
   * on; settles once that keep ended, stored or not (150999 on #7789). The keep takes the state from the host.
   */
  async function leaveRoom(): Promise<void> {
    if (session.value !== null && !inspecting.value) clock.before("keepCapture");
    const kept = settleKeepAttempt();
    endSession();
    await kept;
  }

  // Both rewind views stay paused until release. A new session continues from the persisted observation,
  // excluding time while no Playroom ran. Its adoption, Debug and draws act for the activation captured at entry.
  function showSession(
    next: PlayerSession,
    origin: Origin,
    {
      rewindView,
      sameChat = false,
    }: { readonly rewindView?: RewindView; readonly sameChat?: boolean } = {},
  ) {
    const previous = session.value;
    const paused = rewindView !== undefined;
    media.forgetReportedMedia();
    device.reset();
    media.switchReports(previous, next, rewindView ?? "replacement");
    generation.value++;
    interactionReset.value++;
    if (!sameChat) chat.value++;
    shownEpoch = epoch();
    jumpedRevision.value = -1;
    // A state the rewind shows takes no random control: the live one gets it again as the hold ends (`resumeLive`).
    if (!paused) adoptRandom(next, origin);
    session.value = next;
    // A state shown for inspection is not the session that runs: it has no witness.
    if (!paused) witness(next);
    clock.rebase();
    if (!paused) {
      applyDebugMode(origin);
      settleUncontrolledDraw(origin);
    }
    // The session that runs is the one a reload continues in its room.
    if (!paused) keepSessionLater();
  }
  // Publishes the result of a completed runtime action. While Debug's rewind holds the session, input is refused
  // (`prepareInput`), so no result is published.
  function update(next: PlayerSession) {
    if (!inspecting.value) publishOwned(next);
  }
  // Count the sessions that ended or failed as they played, also within their Start; a state Debug's rewind restored has
  // ended or failed before and does not anew.
  const endings = ref(0);
  const failures = ref(0);

  watch([session, generation], ([next, current], [previous, before]) => {
    const status = next?.state.status;
    if (status !== "halted" && status !== "failed") return;
    if (
      current === before
        ? previous?.state.status !== status
        : current !== rewind.rewoundGeneration()
    )
      (status === "halted" ? endings : failures).value++;
  });

  keptOwner.startKeeping();

  // Export and import of a session (`session/persistence/useSessionTransfer.ts`).
  const {
    exportableSession,
    exportSession,
    readTransfer,
    reviewSessionImport,
    discardSessionReview,
    importSession,
  } = useSessionTransfer({
    options,
    lastStart,
    adoptChoice,
    bridgeNow,
    currentConnection,
    losses: () => connectionLosses.value,
    session,
    observeBeforeExport: () => clock.before("sessionExport"),
    room: shownRoom,
    scriptStorage,
    capturedMedia,
    capturedMediaPersistence,
    clearing,
    importing,
    activation,
    liveSession,
    inspecting,
    sessionInProgress,
    holdImporting,
    endSession,
    retireRewind,
    keptOwner,
    nextPreparation,
    persistenceOwnership,
    owned,
    operationStorage,
    operationReplacement,
    readScriptStorage,
    applyScriptStorage,
    prepareKept,
  });

  // The screen stays on from the Start or Continue click, while the session begins, until it ends or stops; also, where
  // rewind and random draws run, while Debug holds it at an inspected state or a random draw, where a draw in its first
  // statement leaves it `ready`.
  useScreenWakeLock(
    () => beginning.value || (session.value !== null && !stopped.value && !hasEnded(session.value)),
  );
  // A room change runs to its end before another starts; like an import, it replaces the saved data in use.
  let roomChange: Promise<void> = Promise.resolve();
  /**
   * Goes on in the debug room: a normal session that runs or waits as a copy, with the script's saved values and photos
   * as they are now, replacing any earlier debug room (a hosted Playroom's parent copies its last kept session instead);
   * the normal session stays and keeps counting. Without one, the debug room is made from that copy unless there is one,
   * and shows its Start or Continue.
   */
  function copyToDebugRoom(): Promise<void> {
    // A hosted Playroom's Debug room is the parent's: its live session goes there at the parent (`rooms.toDebugRoom`).
    if (options.savedDataSettings === "parent") return Promise.resolve();
    // The switch excludes Start and Continue: a prepared one, also one waiting for the camera, is retired at once, none
    // runs meanwhile, and the debug room's own is prepared once its saved data are in use.
    if (!sessionLive.value) endSession();
    const releaseImporting = holdImporting();
    roomChange = roomChange.then(async () => {
      try {
        // An end of Debug's rewind: its release first, then the move of the live session it gives back.
        rewindOwner.returnToLive();
        await rewindOwner.ended();
        if (normalStorage === undefined || room.value !== "normal" || !debugModeOn() || disposed)
          return;
        const scope = normalStorage.scope;
        const live = sessionLive.value;
        // The normal room keeps its session as it is now, which a later visit continues; one that ended is kept as it
        // ended, by the keep still under way.
        if (live) await settleKeepAttempt();
        else while (keptOwner.keepingNow() !== null) await keptOwner.keepingNow();
        const making = live || debugRoom.value === null;
        const replacing = live && debugRoom.value !== null;
        // A Continue or Start still being prepared is the normal room's.
        nextPreparation();
        room.value = "debug";
        keptOwner.forgetKeptPoint();
        keptOwner.forgetPresentation();
        // A live copy is a session of its own, which counts its own restarts.
        endRestarts();
        await switchStorage(async () => {
          if (replacing)
            await route
              .debugRoomsNow()
              .discard(scope)
              .catch(() => {});
          const durable = making ? await createDebugRoom(scope, false) : new Set<string>();
          if (live) keptOwner.goOnInRoom();
          return enterDebugRoom(scope, making ? { session: live } : debugRoom.value!, durable);
        });
        await loadScriptStorage();
        if (live) applyDebugMode(activationRun.current());
        else {
          // A normal session that ended meanwhile stays in the normal room.
          endSession();
          await prepareKept();
        }
      } finally {
        releaseImporting();
      }
    });
    return roomChange;
  }

  /**
   * From the debug room's start page and the player's click, starts a new debug session: with the debug room's saved
   * data as they are, its first keep replacing the room's session (`reload`), or with all of it deleted (`reset`).
   */
  function startDebugSessionAnew(clear: "reload" | "reset"): Promise<void> {
    primeAudio();
    // Its Start plays the release latest at the press (#6334): the choice begins at the button, before the room's work.
    const chosen = lastStart.value?.fresh?.();
    roomChange = roomChange.then(async () => {
      if (room.value !== "debug" || normalStorage === undefined || disposed) return;
      const scope = normalStorage.scope;
      const releaseImporting = holdImporting();
      try {
        while (keptOwner.keepingNow() !== null) await keptOwner.keepingNow();
        endSession();
        keptOwner.forgetKeptPoint();
        keptOwner.forgetPresentation();
        if (clear === "reset")
          await switchStorage(async () => {
            await route
              .debugRoomsNow()
              .discard(scope)
              .catch(() => {});
            return enterDebugRoom(scope, { session: false }, await createDebugRoom(scope, true));
          });
        await loadScriptStorage();
      } finally {
        releaseImporting();
      }
      if (lastStart.value !== null && !disposed) {
        prepare(lastStart.value);
        await activate(chosen);
      }
    });
    return roomChange;
  }

  const exportCandidate = useExportCandidate({
    session,
    bridge: bridgeNow,
    activation: activationRun,
    halting,
    build: playerBuildIdentity,
    package: options.debugPackage ?? { id: null, version: null },
    readPhoto: (reference) => capturedMedia.read(reference),
  });

  rewind.followSessions();

  /**
   * Publishes a session that development time jumps (#615) advanced from the current one: playing media seek to the
   * progress the jumps reported, and the scene clock continues from the new observed time.
   */
  function publishJump(next: PlayerSession) {
    const published = inspecting.value ? null : publishOwned(next);
    if (published === null) return;
    jumpedRevision.value = published.transcriptRevision;
    // A jump that ends at a statement stop seeks its media there without playing them, as the hold shows them.
    device.jumped(media.projection(published, held.value));
    clock.rebase();
  }
  /**
   * Holds the clock for the jump `token` while it steps (`on`), or releases that jump's hold, resetting nothing: the clock
   * goes on from the jump's last publication, so real time a host wait takes counts (#6573).
   */
  function holdClockForJump(token: symbol, on: boolean) {
    if (on || jumpHold.value === token) jumpHold.value = on ? token : null;
  }
  // The button of each click on its way to the runtime, by the click's own token, which shows it inactive from the click
  // (V30 §28) until the runtime's own busy state takes over; a new session starts with none.
  const pressing = shallowRef<ReadonlyMap<number, object>>(new Map());
  watch(generation, () => (pressing.value = new Map()), { flush: "sync" });
  // The same list while every field of every button is the same, so that a publication that leaves them alone updates
  // no reader; comparing each field, whatever the type holds, keeps a field added later from going stale.
  let kept: readonly PlayerPermanentButtonPresentation[] = [];
  const permanentButtons = computed(() => {
    const buttons =
      session.value === null ? [] : playerRuntimePermanentButtons(session.value.state);
    // At a statement stop no block runs: each button shows inactive until Step or Run goes on.
    const shown = buttons.map((button) =>
      atStatementStop.value || (!button.busy && pressing.value.has(button.buttonId))
        ? { ...button, busy: true }
        : button,
    );
    const same =
      kept.length === shown.length &&
      shown.every((button, index) => {
        const before = new Map(Object.entries(kept[index]!));
        const fields = Object.entries(button);
        return (
          fields.length === before.size &&
          fields.every(([field, value]) => before.has(field) && Object.is(before.get(field), value))
        );
      });
    if (!same) kept = shown;
    return kept;
  });
  /**
   * Clicks a permanent button at the observed time, like other input, once: the runtime queues its block; a click it
   * does not take is dropped, though its observation stays. A click of the session shown when it was made, whose button
   * shows inactive until its reply.
   */
  async function pressPermanentButton(buttonId: number) {
    if (atStatementStop.value || pressing.value.has(buttonId)) return;
    const token = {};
    const shownGeneration = generation.value;
    pressing.value = new Map([...pressing.value, [buttonId, token]]);
    try {
      if (!(await prepareInput())) return;
      await inputSection("permanentPress", async (section, observed) => {
        if (observed === null || generation.value !== shownGeneration) return;
        // Its publication shows as the op's reply applies (`publishOwned`), whatever the press's outcome.
        await section.send("pressPermanentButton", { buttonId }, "player");
      });
    } finally {
      if (pressing.value.get(buttonId) === token) {
        const rest = new Map(pressing.value);
        rest.delete(buttonId);
        pressing.value = rest;
      }
    }
  }
  /**
   * Debug's Step or Run (`op`) of the shown session of generated code (#3027), in a section of its queue: it acts on the
   * session as the host has it at its turn, and shows its publication while its activation, epoch and lineage own the UI.
   */
  async function sendStatementStep(op: "debugStep" | "debugRun"): Promise<void> {
    const current = session.value;
    if (current === null) return;
    const origin = activationRun.current();
    const token = epoch();
    const owned = () =>
      !disposed &&
      !stopped.value &&
      !inspecting.value &&
      token === epoch() &&
      token === shownEpoch &&
      activationRun.admits(origin) &&
      session.value?.lineage === current.lineage;
    if (!owned()) return;
    try {
      await clock.section("statementTransition", current, owned, async (section) => {
        if (!owned()) return;
        await section.send(op, null, {
          publish: (next) => {
            if (!owned()) return;
            stepping = op === "debugStep";
            try {
              publishOwned(next);
            } finally {
              stepping = false;
            }
          },
        });
      });
    } catch (error) {
      if (!endsQuietly(error) && owned()) reportActivationError(origin, error);
    }
  }
  const statementSteps = {
    atStop: atStatementStop,
    /** How many times a shown session arrived at a statement stop (`stopArrivals`). */
    arrivals: computed(() => stopArrivals.value),
    /** Whether the prepared Start stops before its first statement (`useSessionActivation`'s `startStepping`). */
    startStepping,
    /**
     * The held plan Step would step, with the host that gave its token: the prepared Start's, else the shown session's;
     * `null` for none. The same pair stays the same object.
     */
    plan: computed((previous?: IssuedPlan | null): IssuedPlan | null => {
      const start = lastStart.value;
      const shown = session.value;
      const next =
        activation.value?.kind === "start"
          ? start === null
            ? null
            : { plan: start.plan, issuer: start.issuer }
          : activation.value === null && shown !== null
            ? { plan: shown.planToken, issuer: shown.connection }
            : null;
      return next !== null && previous?.plan === next.plan && previous.issuer === next.issuer
        ? previous
        : next;
    }),
    /**
     * Whether `held` has a debug form, which its host keeps once loaded: asked of the host that gave its token while it
     * is the current one, else `null`; `null` too when the connection's end cuts the request short, and any other failure
     * is unavailable with its reason.
     */
    form: (held: IssuedPlan): Promise<DebugFormReply | null> => debugForm(held),
    /** The last answer about `held`'s debug form while its host is the current one (`debugFormOf`). */
    formOf: (held: IssuedPlan): DebugFormReply | null => debugFormOf(held),
    step: () => sendStatementStep("debugStep"),
    run: () => sendStatementStep("debugRun"),
  };
  // The control Debug gives follows the plan the session runs and its debug form's reply.
  watch(
    [
      () => randomPlanNow()?.plan ?? null,
      () => randomPlanNow()?.issuer ?? null,
      () => {
        const held = randomPlanNow();
        return held !== null && debugFormLoaded(held);
      },
    ],
    () => random.followPlan(),
  );
  const rewindApi = {
    /** Whether Debug's rewind holds the live session: from a Back's click until Return or a revocation. */
    inspecting: computed(() => inspecting.value),
    /** Whether a seek runs now, or the hold's release waits. */
    working: rewindOwner.busy,
    /** Whether the session is a restored state: when, and how many rewinds led to it; for its debug export. */
    rewound: computed(() => rewound.value),
    /** Whether this browser keeps the session's history, which Debug's rewind needs. */
    canRewind: computed(() => options.recorder?.keepsHistory === true),
    /** Debug's rewind over the Playroom's lifetime: its points, its hold and its lifecycle (`rewindOwner.ts`). */
    owner: rewindOwner,
  };

  /** Shows a session whose keeps' saved values to compare with are set; Debug's rewind shows its own states itself. */
  function showGivenSession(next: PlayerSession) {
    showSession(next, activationRun.current());
  }

  return {
    session: computed(() => session.value),
    /**
     * Prepares Start in place of the kept session's Continue, for the hallway's Restart: the kept session stays until the
     * new session's first keep replaces it (`useKeptSession`, #4506).
     */
    startAnew() {
      const start = lastStart.value;
      if (start !== null && activation.value?.kind === "continue") prepareStart(start);
    },
    demandCallView,
    /** The engine's host, once it is ready: the current connection's. */
    get bridge() {
      return currentConnection();
    },
    /** Has the engine's host load a package's generated build, by the package's id, for its package address. */
    prepareGeneratedPackage,
    /** A Start or import prepares a release for a replacement to use only once adopted (#6334). */
    prepareCandidatePackage: connection.prepareCandidatePackage,
    /** Has the engine's host build a development scenario's generated code, by its name (`useEngineConnection`). */
    prepareDevelopmentScenario,
    generation: computed(() => generation.value),
    interactionReset: computed(() => interactionReset.value),
    /**
     * Changes when another chat shows: every shown session but the one the recovery from a lost connection continues,
     * which is the chat shown before. The composer's text belongs to its chat.
     */
    chat: computed(() => chat.value),
    /**
     * The transcript revision through which the transcript shows directly, like history, rather than entering as live
     * play: what development time jumps published (#615). -1 for none since the session started.
     */
    jumpedRevision: computed(() => jumpedRevision.value),
    setDebugMode,
    setRandomControl,
    statementSteps,
    forgetRandomHistory,
    randomTried,
    randomRevision: computed(() => randomRevision.value),
    /**
     * The random draw the session is paused at, or `null`; none while Debug's rewind holds the session.
     */
    randomDraw: computed(() =>
      inspecting.value ? null : (session.value?.state.randomDraw ?? null),
    ),
    resolveRandomDraw,
    /** Whether the page offers Debug: the host's `debug` option. */
    debugOffered: options.debug !== false,
    /** Whether the page offers the debug export (DEBUGGER.md "Playroom Debug"). */
    debugExportOffered: false,
    /**
     * The normal room and the debug room (DEBUGGER.md "Debug room"). `reloadDebug` and `resetDebug` start a new debug
     * session from the debug room's start page on the player's click.
     */
    rooms: {
      /** The room shown. */
      current: shownRoom,
      /**
       * Whether the debug room keeps a session, which Debug on during a normal session would overwrite; a hosted one's
       * parent asks that itself.
       */
      debugSessionExists: computed(() => !hostedDebugRoom && debugRoom.value?.session === true),
      /** Whether the debug room is shown and has something to delete: a kept session or saved values. */
      debugHasData: computed(
        () =>
          room.value === "debug" &&
          (debugRoom.value?.session === true || savedValues.hasStored.value),
      ),
      /**
       * Whether Debug on may try to copy the normal session shown, which runs or waits, over the debug room's session; a
       * hosted Playroom's parent decides whether it copies.
       */
      copies: computed(() => shownRoom.value === "normal" && sessionLive.value),
      /** A hosted Playroom's Debug on, which its parent carries out (`toDebugRoom`); else `null`. */
      toDebugRoom: options.toDebugRoom ?? null,
      reloadDebug: () => startDebugSessionAnew("reload"),
      resetDebug: () => startDebugSessionAnew("reset"),
    },
    /** A hosted room's read of the selection its parent bound, where the parent refused it (`useKeptSession`). */
    boundRead: keptOwner.boundRead,
    /** The prepared Start or Continue, or `null` once the session runs or while saved data is cleared or imported. */
    activation: computed(() =>
      clearing.value || importing.value ? null : (activation.value?.kind ?? null),
    ),
    /** Why the prepared Start shows instead of Continue, where `useKeptSession` gives a reason; or `null`. */
    outdatedSession: computed(() =>
      clearing.value || importing.value ? null : (activation.value?.outdated ?? null),
    ),
    /** Current Playroom notices, such as blocked audio; a notice's action runs from the player's click. */
    notices: computed(() => noticeList.value),
    /** Reports a host condition to the player; publishing the same key again replaces that notice. */
    publishNotice: (notice: PlayerNotice) => notices.publish(notice),
    /** Withdraws a notice once its producer's condition resolves, including one the player cannot dismiss. */
    withdrawNotice: (key: string) => notices.dismiss(key),
    /** Dismisses a notice for the player; a notice that is the only way to recover stays until it resolves. */
    dismissNotice: (key: string) => {
      if (notices.list.some((notice) => notice.key === key && notice.dismissible !== false))
        notices.dismiss(key);
    },
    /** Whether the host persists script storage, so the Playroom offers to clear it. */
    hasScriptStorage: scriptStorage !== undefined,
    canClearScriptStorage,
    /** Whether the browser's saved data could not be read, so Clear is not offered. */
    savedDataUnread: readonly(savedDataUnread),
    // Asked on the parent's page, held from the press to its answer.
    clearScriptStorage: () =>
      askedByParent() ? heldForParent(clearScriptStorage, "failed") : clearScriptStorage(),
    clearEndsSession,
    /**
     * The saved values as stored, read freshly and made whole as a session reads them (#4130), for Debug's Storage tab;
     * with `asNow`, a running session's keep is tried first, which stores those it changed unless the browser refuses.
     * Rejects when storage cannot be read. `savedDataRevision` changes when this Playroom changed them.
     */
    readSavedData: async ({ asNow = false } = {}) => {
      if (!scriptStorage) throw new Error("This script keeps no saved data.");
      if (asNow && liveSession()) await settleKeepAttempt();
      return admittedStorageEntries(await scriptStorage.load());
    },
    savedDataRevision: computed(() => savedDataRevision.value),
    editSavedData,
    /** Whether Debug can change saved values now, and whether a running session takes the change too. */
    savedDataEditing: computed(() => ({
      available:
        scriptStorage !== undefined &&
        storedEntries.value !== null &&
        !importing.value &&
        !clearing.value &&
        !beginning.value &&
        !inspecting.value &&
        activation.value?.kind !== "continue",
      live: liveSession(),
    })),
    /** Whether Debug changed this session's saved values: from which scene time and how often; for its debug export. */
    debugEdits: computed(() => debugEdits.value),
    /** A saved photo, loaded on first use: its URL once ready, or whether it still loads or is missing. */
    savedPhoto(reference: string) {
      void mediaRevision.value;
      return capturedMedia.resolve(reference, "image");
    },
    /**
     * Whether Settings offers saved data: of every script this browser keeps, or at least of the shown one; none where
     * `savedDataSettings` is off.
     */
    hasSavedData:
      options.savedDataSettings !== false &&
      (options.savedData !== undefined || scriptStorage !== undefined),
    /** Opens the parent page's export or import dialog of a hosted Playroom; `null` without a parent. */
    openParentTransfer:
      options.openParentTransfer === undefined
        ? null
        : (kind: "export" | "import") => {
            const found = exportableSession.value;
            // Not while saved data changes, a room switch among them: that request ends this one.
            if (clearing.value || importing.value) return Promise.resolve(false);
            return heldForParent(async () => {
              // The parent's export reads what is stored: the session's keep comes first, as in `savedScripts`.
              if (kind === "export") await settleKeepAttempt();
              return options.openParentTransfer!(kind, {
                title: scriptName,
                sessionInProgress: sessionInProgress.value,
                sessionExport: "unavailable" in found ? found.unavailable : null,
                debugRoom: shownRoom.value === "debug",
              });
            }, false);
          },
    /** Whether a hosted Playroom holds its input until the parent's grant (`parentInput.ts`). */
    parentHeld: readonly(parentHeld),
    /** Tells a hosted Playroom's parent page this one's theme; `null` without a parent. */
    showParentTheme: options.showParentTheme ?? null,
    savedScripts,
    /** Remembers the shown script's title for listing its saved data among other scripts'. */
    rememberScriptName(name: string) {
      scriptName = name;
      if (scriptStorage) options.savedData?.rememberName(scriptStorage.scope, name);
    },
    /** Whether saved data can be imported now: no import or clear runs. */
    canImportSavedData: computed(() => !clearing.value && !importing.value),
    /** Whether a session of this script is in progress, which an import that includes this script ends. */
    sessionInProgress,
    /** The storage scope of the script this Playroom shows, or `null`. */
    scriptScope: scriptStorage?.scope ?? null,
    reviewSavedDataImport,
    importSavedData,
    /** Why the session cannot be exported now (`SESSION_EXPORT_UNAVAILABLE`), or `null` when it can. */
    sessionExportUnavailable: computed(() => {
      const found = exportableSession.value;
      return "unavailable" in found ? found.unavailable : null;
    }),
    exportSession,
    readTransfer,
    reviewSessionImport,
    discardSessionReview,
    importSession,
    /** The error name of an exception of the Playroom itself, or `null`. */
    hostError: computed(() => hostError.value),
    /** Whether an exception of the Playroom itself stopped the session where it stands; until the next Start. */
    stopped,
    /**
     * How the shown session ended, for an answer still under way: `freezing` from an error stop until its final
     * publication shows, `stopped` after it, `lost` with the engine's connection; `null` while it runs.
     */
    terminal: computed((): "freezing" | "stopped" | "lost" | null =>
      lost.value
        ? "lost"
        : halting.value
          ? "freezing"
          : hostError.value !== null
            ? "stopped"
            : null,
    ),
    /**
     * Moves before every change of `terminal` but the stop's own `freezing` → `stopped`, and with every preparation,
     * activation or end: an answer accepted under another value belongs to a session that stopped or was replaced. A
     * plain reader, read when an answer is admitted, so no render batching can hide a change that went back.
     */
    epoch,
    /**
     * Registers synchronous work for every move of `epoch`, run inside the move (useSessionActivation's `onEpoch`); the
     * returned function removes it.
     */
    onEpoch,
    /**
     * The `epoch` the shown session was shown under. Input asked while it differs from `epoch` belongs to a session that
     * stopped or was replaced, also once its level went back, and is refused.
     */
    inputEpoch: (): number => shownEpoch,
    /**
     * What the stop after a lost engine connection offers
     * (docs/ui/playroom-ui/START-RESUME-AND-END-A-SESSION.md "Session end and failure"): Continue from the last
     * kept point or Start again, over the stopped session (`session`) or on the start page (`page`); `null` without one.
     * Its click is `activate`.
     */
    recovery: computed(() => recoveryOffer.value),
    /**
     * What the stop dialog's loss came after: a restart that showed its session (`restart`) or the Playroom's own
     * restart that failed (`failedRestart`); `null` for a loss with no restart before it (#5955).
     */
    lossAfter: computed(() => lossAfter.value),
    /**
     * Every loss of the engine while the page is open, a held one once it took its turn, which the restart rows' Details
     * list (#5955).
     */
    restartLog: computed(() => restartLog.value),
    /** Whether the restart rows' Details show: their action opens them, the dialog closes them. */
    restartDetailsOpen,
    /** The error the lost connection reported, while its recovery is offered. */
    lossError: computed(() => lossError.value),
    /** What the Playroom knew when the engine's Worker was lost, while the stop dialog that loss opened stands. */
    workerLoss: computed(() => workerLoss.value),
    recoveryToStartPage,
    stopDialogOpened,
    /** Changes whenever the engine's connection is lost or the player's Stop ends it. */
    connectionLosses: computed(() => connectionLosses.value),
    /** The client of the engine connection this Playroom last took, or `null` before one was ready. */
    engineClient: computed(() => engineClient.value),
    /** Whether a Stop can open a fresh connection for the next Start: not in the development preview. */
    stoppable: options.nextConnection !== undefined,
    stopUnanswered,
    reportHostError,
    /** What a debug export can contain, frozen (`useExportCandidate`). */
    debugExportCandidate: exportCandidate.debugExportCandidate,
    /** Whether Debug's value trace is asked for (`setDebugTracing`). */
    debugTracing: computed(() => debugTracing.value),
    /** The trace the host named in its answer to `setDebugTracing`; `null` without one. */
    traceId: computed(() => traceId.value),
    /**
     * Asks the host to turn Debug's value trace on or off. Sent at once when the host is reachable, else once it is,
     * before a Start that waits for it; an unmounted Playroom changes nothing.
     */
    setDebugTracing,
    debugView,
    /** Where Debug's recovery after a lost Worker stands (`useLossRecovery`'s `stage`): a view asks again as it moves. */
    debugRecovery: lossRecovery.stage,
    loadScriptStorage,
    scriptStorageOptions,
    resolveAsset,
    /** Reports a speaker's avatar image that the browser could not load or decode, as a Stage image is reported. */
    avatarFailed(path: string) {
      if (resolvePackageAsset(path) !== null)
        reportUnusableMedia(path, playerNotices.unusableMedia("image", path, "failed"));
    },
    /** The authored Stage image of the session, or `null` for an empty Stage. */
    stageImage,
    /** What the Stage reports about the source it shows: loaded and decoded, or failed; for Debug's Now view. */
    stageImageObservation: computed(() => ({
      loaded: loadedStageSource.value,
      failed: failedStageSource.value,
    })),
    /** The Stage source the browser has loaded and decoded, or `null` while it loads, failed, or shows none. */
    stageImageLoad(src: string | null) {
      loadedStageSource.value = src;
    },
    /**
     * The Stage source the browser could not load or decode, or `null` once the Stage shows another source. A failure is
     * reported only while `src` is still the session's Stage image.
     */
    stageImageFailure(src: string | null) {
      failedStageSource.value = src;
      const image = stageImage.value;
      if (src === null || image === null || resolveAsset(image) !== src) return;
      reportUnusableMedia(image, playerNotices.unusableMedia("image", image, "failed"));
    },
    /** The session camera's live track while the script shows a camera view and the camera is available, else `null`. */
    viewfinder,
    /** Where the script shows the camera view, `"window"` or `"stage"`, or `null` while it shows none. */
    viewfinderPlacement,
    /**
     * The camera view's controls, also on an image request's viewfinder: its mirroring, and the switch to the next
     * camera where the browser reports two or more.
     */
    cameraChoice,
    /**
     * The image input of `askImage`: `store` checks and stores a chosen file, and `discard` drops a stored image that
     * never became the request's preview, for example after the request ended while the file was read.
     */
    images: {
      /** Whether a camera can be used here for a request that allows it: the session camera, or one the browser opens. */
      camera: cameraOffered,
      store: storeImageFile,
      discard: (reference: string) => capturedMedia.discard(reference),
    },
    /**
     * The steps of a presented `askImage` request: its controls in the chat, the preview on the Stage, and the camera
     * step's viewfinder on the Stage or in the script's camera window; its `view` is `null` without such a request.
     */
    imageCapture,
    /**
     * The dialog of the lock step the session waits for, while it shows, and whether the Playroom is busy with what the
     * player gave in it; `submit` answers it, and `cancel` cancels an unlock dialog, which gives the call's default.
     */
    lock: {
      dialog: lockDialog,
      /** What was typed in the dialog shown, kept across its closing during a rewind's hold (`LockDraft`). */
      draft: lockDraft,
      // A lock answer is input, which the rewind's hold refuses (`prepareInput`).
      submit: (input: LockDialogInput) => {
        if (inspecting.value) return;
        dropDraft();
        locks.submit(input);
      },
      cancel: () => {
        if (inspecting.value) return;
        dropDraft();
        locks.cancel();
      },
    },
    /** Bounded developer diagnostics, for example an unavailable session camera. */
    diagnostics: computed(() => diagnostics.value),
    /** Presented runtime timers; hidden timers have no entry. */
    timers: clock.timers,
    /** The display estimate of scene time, for presentation only; see `refreshSceneTimeWhile`. */
    sceneTimeMs: clock.displayTimeMs,
    /** Keeps `sceneTimeMs` refreshing while `demand` holds, until the calling scope ends. */
    refreshSceneTimeWhile: clock.refreshWhile,
    /** The permanent buttons the script shows, in creation order; a busy one is inactive until its block ends. */
    permanentButtons,
    pressPermanentButton,
    /**
     * Observes elapsed time and media progress, runs the session, and resolves with the published session; `null` when
     * there was no observation, as once a Playroom error stopped it, so input and its continuations take none.
     */
    observe: observeForInput,
    /** A section of the shown session for the composer's input (`runtime-input.ts`; `composerInputSection`). */
    inputSection: composerInputSection,
    publishJump,
    holdClockForJump,
    /**
     * Runs `body` in a section of the shown session behind the work queued before it, observing nothing: a jump's steps,
     * sent from the session's latest publication at its turn (#6573). `null` without a shown session, or once stopped.
     */
    jumpSection: <T>(body: (section: SessionSection, owned: () => boolean) => Promise<T>) =>
      ownedSection(session.value, "developmentJump", (section, owned) => body(section, owned)),
    /** Tells `listener` each op a section sends from now on, with its work, until the returned function is called. */
    onSessionWrite(listener: (write: SessionWrite) => void): () => void {
      writeListeners.add(listener);
      return () => void writeListeners.delete(listener);
    },
    showSession: showGivenSession,
    update,
    prepareInput,
    /** Debug's rewind (DEBUGGER.md "Rewind"): how the session host shows the states it restores. */
    rewind: rewindApi,
    prepare,
    prepareScript,
    prepareRestore,
    activate,
    toStartPage,
    leaveRoom,
    /** The source text of a file of the script, or `null` when its host did not supply it. */
    scriptSource,
    /** Changes whenever a session ends as it plays, including at its Start; not when Debug's rewind restores an end. */
    endings: computed(() => endings.value),
    /** Changes whenever a session fails as it plays; not when Debug's rewind restores a failure. */
    failures: computed(() => failures.value),
    /** The capture a new session records at Start; Continue records its own. */
    temporalCapture,
  };
}

export type PlayerSessionHost = ReturnType<typeof usePlayerSession>;
