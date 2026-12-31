import { readonly, ref, watch, type Ref } from "vue";
import { useEventListener } from "@vueuse/core";
import { useKeepMoments } from "./keepMoments.js";
import { createAnswerLedger } from "./answerLedger.js";
import {
  CapturedMediaNotStoredError,
  insertOrAcceptExisting,
  type CapturedMediaStore,
  type StoredCapturedMedia,
} from "../../../../media/captured-media.js";
import {
  capturedMediaReferencesIn,
  endsSession,
  keptSession,
  memoryKeptSessionStore,
  DisplacedRun,
  provesEnd,
  type KeptSession,
  type KeptSessionStore,
} from "../../../../persistence/kept-sessions.js";
import {
  changedKeys,
  savedValuesOf,
  type RoomEditOutcome,
  type ScriptStorageProvider,
  type StoredValues,
  type ValueEdit,
} from "../../../../persistence/script-storage.js";
import { capturedMediaReferences } from "../../../../media/captured-media-persistence.js";
import type { ReleaseName } from "../../../../../playground/package-catalog.js";
import type { RecordingLink } from "../../../../persistence/debug-recording/recording-link.js";
import type { WireReceipt } from "../../../../engine-bridge/client.js";
import { isRecord } from "../../../../../src/values/records.js";
import type {
  ContinuedKeep,
  PageRecorder,
} from "../../../../persistence/debug-recording/page-recorder.js";
import {
  activePlayerRuntimeInteraction,
  hasEnded,
  type PlayerSession,
} from "../../../../runtime/runtime-view.js";
import {
  bridgeOf,
  DebugFormUnavailableError,
  endsQuietly,
  type PlayerBridge,
} from "../../../../runtime/player-bridge.js";
import { BridgeRequestError } from "../../../../engine-bridge/client.js";
import type { KeepCapture } from "../../../../engine-bridge/ops/persistence.js";
import {
  StaleOperation,
  persistenceOwnership as ownershipOf,
  type PersistenceOwnership,
} from "../../../../persistence/persistence-ownership.js";
import { refusalOf } from "../../../../persistence/player-data/frame-port.js";
import {
  playerNoticeKeys,
  playerNotices,
  type PlayerNotices,
} from "../../../../presentation/notices.js";
import type { CheckpointErrorInfo } from "../../../../../src/playback.js";
import { serializeValidatedRuntimeJson } from "../../../../../src/canonical-json.js";
import { INSTRUCTION_PLAN_FORMAT } from "../../../../../src/plan/model.js";
import { RUNTIME_SNAPSHOT_FORMAT, SAVE_FORMAT } from "../../../../../src/session-formats.js";
import {
  formatIn,
  otherRevisionIn,
  type OtherRevision,
} from "../../../../persistence/session-revision.js";
import { keptBuildIdentity, keptBuildPair } from "../../../../persistence/kept-build-identity.js";
import type { PlayerEvent } from "../../../../runtime/runtime-adapter.js";
import type { Problem } from "../../start-and-end/ProblemCard.vue";
import type { PlayerSessionStart, ScriptSource } from "../sessionStart.js";
import type { useRuntimeSceneClock } from "../useRuntimeSceneClock";
import type { useStorageRoute } from "./useStorageRoute.js";

/*
 * The script's kept session, which a reload or a later visit continues: the persistence operations' ownership, the
 * keep, the kept session's restore for Continue, and the preparations that show Start or Continue.
 */

/** The Playroom's options the kept session reads, as `PlayerSessionOptions` documents them. */
export interface KeptSessionOptions {
  readonly release?: () => ReleaseName | null;
  readonly recorder?: PageRecorder;
  readonly keptSessions?: KeptSessionStore;
  readonly savedDataSettings?: boolean | "parent";
  readonly scriptStorage?: ScriptStorageProvider;
}

/** What the kept session needs from the Playroom's session composable. */
interface KeptSessionHost {
  readonly options: KeptSessionOptions;
  /** The current connection once it is ready. */
  readonly currentConnection: () => Promise<PlayerBridge>;
  readonly isDisposed: () => boolean;
  readonly session: Readonly<Ref<PlayerSession | null>>;
  readonly capturedMedia: CapturedMediaStore;
  readonly notices: PlayerNotices;
  readonly route: ReturnType<typeof useStorageRoute>;
  readonly room: Readonly<Ref<"normal" | "debug">>;
  readonly debugRoom: Ref<{ readonly session: boolean } | null>;
  readonly inspecting: Readonly<Ref<boolean>>;
  /** Whether the shown session runs or waits. */
  readonly live: Readonly<Ref<boolean>>;
  /** Whether the scene clock holds (`held` in `usePlayerSession`): no time runs then. */
  readonly held: Readonly<Ref<boolean>>;
  /** Whether an error of the Playroom stopped the session, whose last publication shows. */
  readonly errorStopped: Readonly<Ref<boolean>>;
  readonly activation: Readonly<Ref<unknown>>;
  readonly endSession: () => void;
  readonly prepareStart: (create: PlayerSessionStart, outdated?: Problem) => void;
  readonly prepareRestore: (given: PlayerSession, keep?: ContinuedKeep) => void;
  /** The latest Start, read when used. */
  readonly lastStart: () => Readonly<Ref<PlayerSessionStart | null>>;
  /** Remembers the Start a preparation of the script offers, and who gives the source text of its files. */
  readonly remember: (create: PlayerSessionStart, source?: ScriptSource) => void;
  /** The scene clock, read when used. */
  readonly clock: () => ReturnType<typeof useRuntimeSceneClock>;
  /** A failed store call's fallback, unless the call was refused as stale (`useSavedValues`). */
  readonly rejectedUnlessStale: <T>(fallback: T) => (error: unknown) => T;
  /** A keep's cut in Debug's recording, from its capture's receipt; `null` where it has none. */
  readonly recordingLink: (receipt: WireReceipt | null) => RecordingLink | null;
  readonly savedValues: () => {
    /** The saved values the page read last, with the place beside them then; `null` where it could not read them. */
    readonly readLast: () => HeldValues | null;
    /** A keep of a session that holds `count` values was stored, and whether it wrote any. */
    readonly noteKept: (count: number, changed: boolean) => void;
  };
}

export function useKeptSession({
  options,
  currentConnection,
  isDisposed,
  session,
  capturedMedia,
  notices,
  route,
  room,
  debugRoom,
  inspecting,
  live,
  held,
  errorStopped,
  activation,
  endSession,
  prepareStart,
  prepareRestore,
  lastStart,
  remember,
  clock,
  rejectedUnlessStale,
  recordingLink,
  savedValues,
}: KeptSessionHost) {
  // The kept-session preparation under way (`prepareScript`, `prepareKept`). A later preparation, and every transition
  // that replaces what it would show, retires it: Start, Continue, a session's end (`supersede`), an import of the shown
  // script, a room change, unmount. Only the current one shows its Continue or Start and puts its photos back.
  let preparation = 0;
  // The persistence operations under way (`persistenceOwnership`), each revoked for good where it retires.
  const pendingOwnerships = new Set<PersistenceOwnership>();
  /** Ends every persistence operation the page's change of room, store, plan tenure, preparation or life retired. */
  function retireStaleOperations() {
    for (const ownership of pendingOwnerships) ownership.retireIfStale();
  }
  /** A new preparation, which retires the ones before it. */
  function nextPreparation(): number {
    preparation += 1;
    retireStaleOperations();
    return preparation;
  }
  watch(room, retireStaleOperations, { flush: "sync" });
  // The script's kept session, which a reload or a later visit continues (docs/ui/playroom-ui/START-RESUME-AND-END-A-SESSION.md "Session start
  // and user activation"); only a script with storage keeps one, under its storage scope. The debug room keeps its own.
  let keptSessions: KeptSessionStore;
  let keptScope: string | null;
  const keptStore = (): KeptSessionStore =>
    room.value === "debug" ? route.debugRoomsNow() : keptSessions;
  // The release the host opened, which a normal-room keep names and its restore must be of (#6334).
  const heldRelease = () => options.release?.() ?? null;
  // A kept release this Playroom refused for good, which the host replaced with the latest, and why (`prepareScript`).
  let refusedRelease: { readonly release: string | null; readonly problem: Problem } | null = null;
  // The host's token of the script's plan, which a kept session runs.
  let scriptPlan: string | null = null;
  // What is kept of the shown session, so that keeping it again adds only the events after it: whether the plan is kept,
  // and how many events, the last of which is `last`. A new session starts with none.
  let kept: { readonly plan: boolean; readonly count: number; readonly last: PlayerEvent | null } =
    { plan: false, count: 0, last: null };
  let keeping: Promise<void> | null = null;
  // The shown session's publication when a keep was last asked for: a keep holds it, as it captures the host's latest.
  let askedFor: PlayerSession | null = null;
  // The newest publication the keeps hold or were asked to hold, by its run.
  let covered: { readonly run: PlayerSession["lineage"]; readonly revision: number } | null = null;
  // The player's answers in the shown run (#5955, 89765): a Start, a Continue and a restore each begin anew, so a lost
  // run's late reply changes only its own. An admitted answer is kept after it, in the keep its publication asked for
  // where one did, as for the next question it presents.
  const answers = createAnswerLedger(() => moments?.answered());
  // The record this page last published of the shown run, or the one the run went on from, with how many of the run's
  // admitted answers it holds; `null` until a Start's first save commits.
  let runRecord: { readonly snapshotJson: string; readonly admitted: number } | null = null;
  // The `keepWork` under way, which `keeping` also holds while it runs; else `null`.
  let importWork: Promise<void> | null = null;
  let keepAgain = false;
  // The plan token whose tenure runs, or `null` before the first preparation and during a rebind (`planPrepared`).
  let currentPlan: string | null = null;
  // Each different plan the page prepares begins a tenure: what an operation of an earlier one finds no longer goes on.
  let planTenure = 0;
  /**
   * One persistence operation's ownership (keep, restore, import): room, store, plan tenure, its preparation if any, and
   * `click`, the activating click it runs for. Once one changes or the page closes, it is stale for good and issues
   * nothing more: it reaches stores and host only through handles that admit no stale call, and page effects through
   * `commit`. A write refused for quota is retried as `ownershipOf` (persistence-ownership.ts) says.
   */
  function persistenceOwnership(
    owner: number | null = null,
    click: () => boolean = () => true,
  ): PersistenceOwnership {
    const inRoom = room.value;
    const store = keptStore();
    const tenure = planTenure;
    const ownership = ownershipOf(
      () =>
        !isDisposed() &&
        room.value === inRoom &&
        keptStore() === store &&
        planTenure === tenure &&
        (owner === null || owner === preparation) &&
        click(),
      () => options.recorder?.relieve() ?? Promise.resolve(false),
    );
    pendingOwnerships.add(ownership);
    return ownership;
  }
  /**
   * Runs `operation` of `ownership`, which ends without effect where its ownership went stale; resolves to whether it ran
   * to its end.
   */
  async function owned(
    ownership: PersistenceOwnership,
    operation: () => Promise<void>,
  ): Promise<boolean> {
    try {
      await operation();
      return true;
    } catch (error) {
      if (!(error instanceof StaleOperation)) throw error;
      return false;
    } finally {
      pendingOwnerships.delete(ownership);
    }
  }
  /**
   * The page prepared `plan`: a token other than the current one begins a tenure, which retires an earlier one's
   * operations.
   */
  function planPrepared(plan: string): void {
    if (plan !== currentPlan) planTenure += 1;
    currentPlan = plan;
    retireStaleOperations();
  }
  /**
   * Keeps the shown session, where a reload continues it, together with the photos only it uses. One write runs at a
   * time; a request meanwhile keeps the session as it is once that is done. A state Debug's rewind shows for inspection
   * is never kept: the session it left is.
   */
  function keepSessionLater() {
    askedFor = inspecting.value ? null : session.value;
    covered = askedFor === null ? null : { run: askedFor.lineage, revision: newestOf(askedFor) };
    if (keeping !== null) {
      keepAgain = true;
      return;
    }
    keeping = (async () => {
      // The caller finishes first, such as a Continue that shows the session it keeps.
      await Promise.resolve();
      try {
        do {
          keepAgain = false;
          const began = ++keepsBegun;
          const stored = await keepOnce().catch((error: unknown) => {
            // A defect of the keep itself: what waits for `keeping` goes on, and so does the next keep.
            console.error("[playroom] the session could not be kept", error);
            if (session.value !== null) sayNotKept(session.value);
            return null;
          });
          if (stored !== null) lastStored = { keep: began, run: stored };
        } while (keepAgain && !isDisposed());
      } finally {
        // In the same step as the last check, so a request after it starts a new write instead of being lost.
        keeping = null;
      }
    })();
  }
  // Set by the player's Stop of a Tease that did not answer (`discardAtStop`): the next keep discards instead.
  let discardAsked = false;
  // A keep asked while Debug's rewind held the session, which keeps nothing then: it is asked again at the release.
  let keepAfterHold = false;
  // The keeps begun, and the last of them that stored its session, with the run it stored.
  let keepsBegun = 0;
  let lastStored: { readonly keep: number; readonly run: PlayerSession["lineage"] } | null = null;
  // Whether the player was told that this browser refuses the keeps: once, until one is stored.
  let refusalSaid = false;
  // The saved values the shown run held at its last keep, or began with, `null` where its Start could not read them: a
  // keep writes what the run changed since, and only while the place it began at still stands.
  let heldValues: HeldValues | null = null;
  // The runs whose end was stored: a later keep of one changes no value, so that one edited since stands.
  const storedEnds = new WeakSet<PlayerSession["lineage"]>();
  // Whether the last keep failed because the browser's storage refused it, which free space may help.
  let storageRefusedLast = false;
  /**
   * Discards the session the room keeps, as keep work after the keep under way, at the player's Stop of a Tease that did
   * not answer (docs/ui/playroom-ui/START-RESUME-AND-END-A-SESSION.md "Session end and failure"), so that no Continue runs it again.
   */
  function discardAtStop(): void {
    discardAsked = true;
    keepSessionLater();
  }
  /** The revision the page last received of `shown`, which may not show yet. */
  function newestOf(shown: PlayerSession): number {
    return (bridgeOf(shown).latest(shown) ?? shown).revision;
  }
  /** Whether the shown session published since what the keeps hold or were asked to hold. */
  function changedSince(): boolean {
    const shown = session.value;
    if (shown === null) return false;
    return covered?.run !== shown.lineage || covered.revision < newestOf(shown);
  }
  /** One keep; resolves with the run it stored, or `null`. */
  async function keepOnce(): Promise<PlayerSession["lineage"] | null> {
    if (discardAsked) {
      discardAsked = false;
      if (keptScope === null || isDisposed()) return null;
      const ctx = persistenceOwnership();
      await owned(ctx, () => forgetKeptSession(ctx));
      return null;
    }
    // A session that left the page while its keep waited, as an ended one at Start, is still kept as it was asked.
    const current = session.value ?? askedFor;
    // Only a script a host prepared with `prepareScript` keeps its session.
    if (keptScope === null || scriptPlan === null || current === null || isDisposed()) return null;
    if (inspecting.value) {
      keepAfterHold = true;
      return null;
    }
    if (activation.value !== null) return null;
    // The session is kept in the room and store it plays in now, of the plan tenure now.
    const ctx = persistenceOwnership();
    let stored = false;
    await owned(ctx, async () => {
      stored = await keepIn(ctx, current, keptScope!);
    });
    return stored ? current.lineage : null;
  }
  /**
   * Stores the session `current` with the saved values it holds, in one write, for the persistence operation `ctx`;
   * resolves with whether it did. Refused, the session and values stored before both stay.
   */
  async function keepIn(
    ctx: PersistenceOwnership,
    current: PlayerSession,
    scope: string,
  ): Promise<boolean> {
    // The session's events: its store's, which a capture's events end in.
    const events = current.events;
    const from =
      kept.count <= events.length && (kept.count === 0 || events[kept.count - 1] === kept.last)
        ? kept.count
        : 0;
    const withPlan = !(kept.plan && from > 0);
    const inDebugRoom = room.value === "debug";
    const store = ctx.kept(keptStore());
    const began = heldValues;
    // An ended session whose place was cleared since has nothing more to store: not a photo either.
    if (began !== null && hasEnded(current) && began.at !== store.placeSeen(scope)) return false;
    // The state the host holds now, after the session's earlier requests, and for a first save the plan's text, its
    // build's identity; later operations change the session. Its reply's receipt in Debug's recording gives the keep's
    // cut there, fixed at the reply's admission.
    let capture: KeepCapture;
    let recording: RecordingLink | null;
    // The run whose answers the capture holds: those the host admitted before it, as it follows them in its queue.
    const ledger = answers.run();
    let position: number;
    storageRefusedLast = false;
    try {
      const read = await ctx.admit(() =>
        bridgeOf(current).readRecorded(current, "captureKeep", {
          plan: withPlan ? current.planToken : null,
        }),
      );
      capture = read.result;
      position = ledger.admitted;
      recording = recordingLink(read.receipt);
    } catch (error) {
      // A request the Worker's loss ended keeps the point kept before.
      if (endsQuietly(error)) return false;
      ctx.check();
      ctx.commit(() => sayNotKept(current));
      return false;
    }
    ctx.check();
    // The host no longer holds the session: the point kept before stays.
    if (capture.kind === "gone") return false;
    if (capture.kind === "unkeepable") {
      // A state this browser cannot write, such as one holding a list too long to save: the session and values kept
      // before are of one earlier moment, which a reload goes back to (#7789).
      ctx.commit(() => sayNotKept(current));
      return false;
    }
    // The capture follows the requests before it, so it may hold more than was asked for.
    if (covered?.run === current.lineage && covered.revision < capture.revision)
      covered = { run: current.lineage, revision: capture.revision };
    const { snapshotJson, planJson, values, marks } = capture;
    const count = capture.eventsThrough;
    if (count > events.length || (withPlan && planJson === null)) return false;
    const added = events.slice(from, count);
    const last = events[count - 1] ?? null;
    // Written once, for the photos they show and for the store.
    const eventsJson = added.map(serializeValidatedRuntimeJson);
    const references = capturedMediaReferencesIn(snapshotJson, eventsJson);
    // The room's saved data are in use once storage reached it.
    await route.storageRouteNow();
    ctx.check();
    // A first save replaces the session kept before in one transaction, so a publish the store refuses leaves that
    // session kept (#4506).
    const replacing = from === 0;
    const changed = began === null ? [] : changedKeys(began.rows, values);
    try {
      // The session is kept only with every photo it uses: one that cannot be stored keeps the session kept before.
      let photos: string[] | null = null;
      if (inDebugRoom) {
        // The debug room stores the session's photos like its saved ones.
        await capturedMedia.promote(references, ctx);
        ctx.check();
      } else {
        // The saved values' photos are stored with the saved data, before the values that name them.
        if (began !== null)
          await capturedMedia.promote(
            capturedMediaReferencesIn(values.map(([, text]) => text)),
            ctx,
          );
        ctx.check();
        // The photos no save stored go with the session, a photo already kept as it is; a stored one stays stored
        // while the session uses it (`capturedMediaStorage`).
        const records = capturedMedia.sessionRecords(references);
        for (const photo of records) {
          await insertOrAcceptExisting(store.media, photo);
          ctx.check();
        }
        photos = records.map((photo) => photo.reference);
      }
      const update = {
        planJson: withPlan ? planJson : null,
        // A Debug room's keep names no release (#6334): it restores by the code's identity.
        ...(withPlan && !inDebugRoom ? { release: heldRelease() } : {}),
        snapshotJson,
        values: began === null ? null : { rows: values, changed, at: began.at },
        events: added,
        eventsJson,
        marks,
        ...(recording === null ? {} : { recording }),
      };
      await store.publish(
        scope,
        replacing
          ? { ...update, eventsFrom: 0, replaces: { photos } }
          : { ...update, eventsFrom: from },
      );
    } catch (error) {
      if (error instanceof StaleOperation) throw error;
      // The session and values kept before stay; a reload continues from there. A session without the saved values,
      // which its notice tells already, is kept by a page's memory alone. An ended one whose place was replaced since has
      // nothing more to store.
      const displaced = error instanceof DisplacedRun || refusalOf(error) === "stale";
      storageRefusedLast = !displaced && storageRefused(error);
      if (began !== null && !refusalSaid && !(displaced && hasEnded(current)))
        ctx.commit(() => {
          refusalSaid = true;
          notices.publish(
            storageRefused(error) ? playerNotices.keepRefused() : playerNotices.sessionNotKept(),
          );
        });
      return false;
    }
    // The room shown keeps the values this keep wrote, whatever script its page moved on to.
    if (!isDisposed() && (room.value === "debug") === inDebugRoom)
      savedValues().noteKept(values.length, changed.length > 0);
    // A publish already under way finishes in its store; a later operation's bookkeeping is its own.
    ctx.commit(() => {
      kept = { plan: true, count, last };
      if (hasEnded(current)) storedEnds.add(current.lineage);
      // A late keep of a run the page no longer shows is not the shown run's record.
      if (ledger === answers.run()) {
        runRecord = { snapshotJson, admitted: position };
        if (began !== null) heldValues = { rows: values, at: began.at };
      }
      if (inDebugRoom) debugRoom.value = { session: true };
      refusalSaid = false;
      notices.dismiss(playerNoticeKeys.keepRefused);
      notices.dismiss(playerNoticeKeys.sessionNotKept);
    });
    return true;
  }
  /** Says, while the session `current` plays, that a reload goes back to an earlier moment. */
  function sayNotKept(current: PlayerSession): void {
    if (hasEnded(current)) notices.dismiss(playerNoticeKeys.sessionNotKept);
    else if (!notices.list.some((notice) => notice.key === playerNoticeKeys.sessionNotKept))
      notices.publish(playerNotices.sessionNotKept());
  }
  /** Discards the session the room keeps, for the player's Stop; its saved values stay. */
  async function forgetKeptSession(ctx: PersistenceOwnership) {
    const inDebugRoom = room.value === "debug";
    ctx.commit(() => {
      kept = { plan: false, count: 0, last: null };
      runRecord = null;
    });
    const discarded = await discardKeptSession(ctx, inDebugRoom).then(
      () => true,
      () => false,
    );
    ctx.commit(() => {
      if (discarded && inDebugRoom) debugRoom.value = { session: false };
      notices.dismiss(playerNoticeKeys.sessionNotKept);
    });
  }
  /**
   * Discards the session the room keeps: the normal room's with the photos only it uses, the debug room's alone, since
   * the room's saved data and photos stay, for the persistence operation `ctx`. The caller shows that the debug room
   * keeps no session.
   */
  function discardKeptSession(ctx: PersistenceOwnership, inDebugRoom: boolean): Promise<void> {
    return inDebugRoom
      ? ctx.rooms(route.debugRoomsNow()).discardSession(keptScope!)
      : ctx.kept(keptSessions).discard(keptScope!);
  }
  /**
   * Asks to keep the shown session as it is now and waits until the keep work under way settles; resolves with whether a
   * keep begun since stored that session, which one that cannot be written, a refusing store or a page that moved on does
   * not.
   */
  async function settleKeepAttempt(): Promise<boolean> {
    const before = keepsBegun;
    const run = session.value?.lineage;
    keepSessionLater();
    while (keeping !== null) await keeping;
    return lastStored !== null && lastStored.keep > before && lastStored.run === run;
  }
  // The session is kept at each interaction it newly presents, a lock's dialog or password field too, also when one
  // asks again after a block, at each draft an `importText` dialog stores, and when it ends, and when the page is hidden;
  // a reload before such a keep finishes finds the one before.
  let keptPresentation: string | null = null;
  let keptImportDraft: string | null = null;
  /**
   * Prepares a session of `plan`, which `create` starts: Continue when the script keeps a session that can go on, else
   * Start. Call it instead of `prepare` once the stored values are loaded. `refused` names a kept release this
   * Playroom refused for good, whose keep the Start then explains.
   */
  async function prepareScript(
    plan: string,
    create: PlayerSessionStart,
    source?: ScriptSource,
    refused?: { readonly release: string | null; readonly problem: Problem },
  ): Promise<void> {
    // The host holds the plan, under the token `prepare` gave it.
    // Owned from the call: a later preparation, or a transition that replaces it, while the host gets ready retires it.
    const owner = nextPreparation();
    await currentConnection();
    if (isDisposed() || owner !== preparation) return;
    planPrepared(plan);
    scriptPlan = plan;
    refusedRelease = refused ?? null;
    remember(create, source);
    await prepareKept(owner);
  }
  /**
   * Shows Continue for the session `restoreKept` restores, else Start with the reason it gives, if any, only while the
   * preparation `owner` is current; gives what it offered, or `null` when the preparation went stale.
   */
  async function prepareKept(
    owner = nextPreparation(),
    ctx = persistenceOwnership(owner),
  ): Promise<"continue" | "start" | null> {
    // The preparation `owner`, in the room and plan tenure it began in, installs what it found; a stale one, nothing.
    let offered: "continue" | "start" = "start";
    const ran = await owned(ctx, async () => {
      ctx.check();
      const plan = scriptPlan;
      const found = plan === null ? {} : await restoreKept(plan, ctx);
      if ("session" in found && !ctx.current()) bridgeOf(found.session).release(found.session);
      ctx.check();
      offered = "session" in found ? "continue" : "start";
      ctx.commit(() => {
        if ("session" in found) {
          installRestored(found);
          prepareRestore(found.session, found.keep);
        } else if (lastStart().value !== null) prepareStart(lastStart().value!, found.outdated);
      });
    });
    return ran ? offered : null;
  }
  /** Puts a restored session's photos back and records what is kept of it, as its Continue goes on with it. */
  function installRestored(found: Extract<KeptRestore, { readonly session: PlayerSession }>) {
    for (const [reference, stored] of found.media)
      capturedMedia.restoreSessionMedia(reference, stored);
    kept = {
      plan: found.planKept,
      count: found.session.events.length,
      last: found.session.events.at(-1) ?? null,
    };
    answers.begin();
    // Its own values, not the stored ones: a value changed since from outside stands until the run changes it.
    heldValues = found.values;
    runRecord =
      found.keep === undefined ? null : { snapshotJson: found.keep.snapshotJson, admitted: 0 };
  }
  const boundRead = ref<"changed" | "refused" | "failed" | null>(null);
  // A hosted room's parent binds its selection to the player's choice (`boundReadRefused`).
  let parentBinds = false;
  /**
   * A hosted room's read of the selection its parent bound to the player's choice (91351 on #5853, clause 2),
   * refused: it is no absence. The room prepares nothing and says the selection moved, or that it could not read it. The
   * unhosted rooms read a refusal as no session (`rejectedUnlessStale`).
   */
  function boundReadRefused(error: unknown): never {
    if (error instanceof StaleOperation) throw error;
    boundRead.value = refusalOf(error) === "stale" ? "changed" : "failed";
    throw new StaleOperation();
  }
  /**
   * The kept session, restored in the host, when it runs the held plan `plan` and has not ended; else, for Start, the
   * reason, if the start page explains it (docs/DATA-AND-API.md#refusals-of-an-import-or-a-kept-session). A session not
   * continued is released in the host. `planKept`: whether the store holds the plan's text as the host writes it now;
   * else the next save rewrites it.
   */
  async function restoreKept(plan: string, ctx: PersistenceOwnership): Promise<KeptRestore> {
    if (keptScope === null) return {};
    const scope = keptScope;
    await route.storageRouteNow();
    ctx.check();
    // The normal room's photos come back as session media; the debug room reads its own like its saved ones.
    const normalRoom = keptStore() === keptSessions;
    const bound = ctx.kept(keptStore());
    // An import under way, a saved-data import's included, settles before the normal room's read; an ordinary keep does
    // not hold it.
    if (normalRoom) {
      while (importWork !== null) await importWork;
      ctx.check();
    }
    const stored = await bound
      .session(scope)
      .catch(normalRoom && parentBinds ? boundReadRefused : rejectedUnlessStale(null));
    const at = bound.placeSeen(scope);
    ctx.check();
    const found = stored === null ? null : keptSession(stored);
    // The record is there and its reader refuses it: a bound room never goes on with it. Nothing else says so, as the
    // Start it is answered with replaces the session, and what a restore throws can be the build's failure or the
    // host's (202025 on #9592).
    if (stored !== null && found === null && parentBinds) boundRead.value = "refused";
    return found === null ? {} : restoreFound(plan, ctx, bound, normalRoom, found, at);
  }
  async function restoreFound(
    plan: string,
    ctx: PersistenceOwnership,
    bound: KeptSessionStore,
    normalRoom: boolean,
    found: KeptSession,
    at: number,
  ): Promise<KeptRestore> {
    const scope = keptScope!;
    // Not for a session that ended, which only its events can show when its state is of another revision.
    const explain = !found.events.some(endsSession);
    // A session of another release than the one the host opened, as one the server answered as gone: Start alone; one
    // this Playroom refused, Start with the outdated notice.
    if (normalRoom && (found.release ?? null) !== heldRelease())
      return refusedRelease !== null && refusedRelease.release === (found.release ?? null)
        ? { outdated: refusedRelease.problem }
        : {};
    let restored: PlayerSession | "otherPlan" | "ended";
    let host: PlayerBridge | undefined;
    /** The held plan's text (`planText`): its build's identity; `null` if not read. */
    const heldText = async (bridge: PlayerBridge): Promise<string | null> => {
      let shown: unknown;
      try {
        shown = (await ctx.admit(() => bridge.client.request("planText", { plan }))).result;
      } catch (error) {
        if (error instanceof StaleOperation) throw error;
        ctx.check();
        return null;
      }
      ctx.check();
      return typeof shown === "string" ? shown : null;
    };
    try {
      const bridge = await currentConnection();
      host = bridge;
      ctx.check();
      restored = await ctx.admit(() =>
        bridge.restoreKept(plan, found.planJson, found.snapshotJson, found.events, found.marks),
      );
    } catch (error) {
      if (error instanceof StaleOperation) throw error;
      ctx.check();
      // Kept at a Debug statement stop or an author's draw while the required debug form is unavailable or fails to load
      // (#3027, #4740): Start, with why, on both Start paths (preparation and recovery); the keep stays, and Continue
      // comes back once the form loads.
      if (error instanceof DebugFormUnavailableError)
        return {
          outdated: {
            message: error.reason,
            summary:
              "Debug isn't available for this Tease right now, so this session can't continue yet. Try again later, or choose {start} to start over (this replaces the kept session).",
          },
        };
      if (
        !explain ||
        host === undefined ||
        !(error instanceof BridgeRequestError) ||
        error.name !== "CheckpointError" ||
        !isCheckpointErrorInfo(error.info)
      )
        return {};
      const { code, path, message } = error.info;
      const keptPlan = formatIn(found.planJson) === INSTRUCTION_PLAN_FORMAT;
      // A save of another engine interface or generator names an update only as a pair with its identity, of the held
      // build (`keptBuildPair`), whose generator is the supported one.
      let heldGenerator: number | null = null;
      if (!keptPlan && (code === "TSK005" || code === "TSK006")) {
        const pair = keptBuildPair(
          found.planJson,
          found.snapshotJson,
          (await heldText(host)) ?? "",
        );
        if (pair === null) return {};
        heldGenerator = pair.held.generator;
      }
      const format = keptPlan ? RUNTIME_SNAPSHOT_FORMAT : SAVE_FORMAT;
      const other = otherRevisionIn(found.snapshotJson, format, error.info, heldGenerator);
      if (other === null) return {};
      return { outdated: { code, path, message: `${message} ${revisionsText(other)}` } };
    }
    if (typeof restored === "object" && !ctx.current()) {
      // A session a stale preparation restored is released; nothing of it is shown.
      bridgeOf(restored).release(restored);
      throw new StaleOperation();
    }
    ctx.check();
    if (restored === "otherPlan") {
      // The kept plan text's revision first, then the held plan's text, which must be of the same kind: an instruction
      // plan's, or a build's identity naming its plan's revision. A keep of the removed interpreter (an instruction
      // plan's text and a snapshot) met by a generated build (its identity) is refused as well.
      if (!explain) return {};
      const revisions = otherRevisionIn(found.planJson, INSTRUCTION_PLAN_FORMAT);
      const keptByInterpreter =
        formatIn(found.planJson) === INSTRUCTION_PLAN_FORMAT &&
        formatIn(found.snapshotJson) === RUNTIME_SNAPSHOT_FORMAT;
      const keptBuild = keptBuildIdentity(found.planJson);
      const saved = keptBuild?.planVersion ?? null;
      if (revisions === null && !keptByInterpreter && saved === null) return {};
      const shown = await heldText(host);
      if (shown === null) return {};
      if (formatIn(shown) !== INSTRUCTION_PLAN_FORMAT) {
        // The notice without Technical details, whose words are the owner's (#3041).
        if (keptByInterpreter) return { outdated: { message: "" } };
        // Only a pair whose identity is its save's code names its plan's revision; at the held plan, the pair names the
        // held revision (`keptBuildPair`), so another revision is another plan's.
        const pair = keptBuildPair(found.planJson, found.snapshotJson, shown);
        const supported = pair?.held.planVersion ?? null;
        if (
          pair === null ||
          pair.kept.planVersion === null ||
          supported === null ||
          pair.kept.planVersion === supported
        )
          return {};
        return planRevision({ saved: pair.kept.planVersion, supported });
      }
      return revisions === null ? {} : planRevision(revisions);
    }
    if (restored === "ended") return {};
    // A session a stale preparation restored is released; nothing of it is shown.
    const session = restored;
    const owns = () => {
      if (ctx.current()) return;
      bridgeOf(session).release(session);
      throw new StaleOperation();
    };
    const media: (readonly [string, StoredCapturedMedia | null])[] = [];
    if (normalRoom)
      for (const reference of capturedMediaReferencesIn(found.snapshotJson, found.events)) {
        media.push([
          reference,
          await bound.media.get(scope, reference).catch(rejectedUnlessStale(null)),
        ]);
        owns();
      }
    owns();
    const identity = keptBuildIdentity(found.planJson);
    return {
      session,
      media,
      values: { rows: heldIn(found.snapshotJson), at },
      planKept: identity === null || identity.planVersion !== null,
      keep: {
        snapshotJson: found.snapshotJson,
        events: found.events,
        ...(found.recording === undefined ? {} : { link: found.recording }),
      },
    };
  }
  /** Waits until the keep work under way settled: a publish already issued finishes in its store first. */
  async function settleKeepWork(): Promise<void> {
    while (keeping !== null) await keeping;
  }
  /**
   * Runs `work` as keep work once the keep work under way settled, such as an import: a keep or the Stop's discard asked
   * meanwhile runs after it, and a room change waits for it.
   */
  async function keepWork<T>(work: () => Promise<T>): Promise<T> {
    // Checked in the step that takes the slot, so no keep starts between.
    while (keeping !== null) await keeping;
    const run = work();
    const settled = run.then(
      () => {},
      () => {},
    );
    keeping = settled;
    importWork = settled;
    try {
      return await run;
    } finally {
      if (importWork === settled) importWork = null;
      if (keeping === settled) {
        keeping = null;
        if (keepAgain) {
          keepAgain = false;
          keepSessionLater();
        }
      }
    }
  }
  /**
   * Makes Debug's edit of one saved value of the room without a run, as keep work, with the photos it names stored
   * first; a shown session that ended is kept once more before, where its end is not stored yet, and refuses the edit
   * where that fails: its next keep would undo it. Resolves with what the store did, or `null` where the caller no
   * longer `owns` the edit at its turn.
   */
  async function editValue(edit: ValueEdit, owns: () => boolean): Promise<RoomEditOutcome | null> {
    if (session.value !== null && hasEnded(session.value)) await settleKeepAttempt();
    return keepWork(async () => {
      if (!owns()) return null;
      const shown = session.value;
      if (
        shown !== null &&
        hasEnded(shown) &&
        !storedEnds.has(shown.lineage) &&
        heldValues?.at === keptStore().placeSeen(keptScope!)
      )
        return storageRefusedLast ? "endHasNoRoom" : "endNotStored";
      const ctx = persistenceOwnership();
      try {
        await capturedMedia.promote(capturedMediaReferences(edit.value), ctx);
        return await ctx.kept(keptStore()).editValue(keptScope!, edit);
      } finally {
        pendingOwnerships.delete(ctx);
      }
    });
  }
  /**
   * Clears all the room keeps, as keep work (`KeptSessionStore.clear`); `cleared` runs in the step the store answered,
   * before a keep asked meanwhile, so that what it ends is not kept again.
   */
  async function clearRoom(endsSession: boolean, cleared: () => void): Promise<void> {
    await keepWork(async () => {
      const ctx = persistenceOwnership();
      const inDebugRoom = room.value === "debug";
      try {
        await ctx.kept(keptStore()).clear(keptScope!, endsSession);
        if (inDebugRoom) debugRoom.value = { session: false };
        forgetKeptPoint();
        cleared();
      } finally {
        pendingOwnerships.delete(ctx);
      }
    });
  }
  /**
   * Whether the store keeps a session that its events do not prove ended, which a Clear would take from the player: also
   * one that cannot continue here now, and as far as the page knows one that could not be read.
   */
  async function keepsUnfinished(): Promise<boolean> {
    if (keptScope === null) return false;
    try {
      const stored = await keptStore().session(keptScope);
      return stored !== null && !provesEnd(stored.events.at(-1));
    } catch {
      return true;
    }
  }
  /**
   * Whether the room keeps the lost run's own record (`ownRecord`) for a Continue, as far as the page tells: a kept
   * session that has not ended, read once keep work settled; the host decides at the click. An earlier run's record
   * stays for a reload (#4506).
   */
  async function keptPointFound(): Promise<boolean> {
    await settleKeepWork();
    if (keptScope === null || isDisposed()) return false;
    const stored = await keptStore()
      .session(keptScope)
      .catch(() => null);
    const found = stored === null ? null : keptSession(stored);
    return found !== null && !found.events.some(endsSession) && ownRecord(found.snapshotJson);
  }
  /** Whether `snapshotJson` is the shown run's record (`runRecord`). */
  function ownRecord(snapshotJson: string): boolean {
    return runRecord !== null && runRecord.snapshotJson === snapshotJson;
  }
  /**
   * A host prepared the script the page now plays as `plan`, a fresh connection's or a Start's chosen release on the
   * same one (#6334): a tenure begins, also where that host issues the earlier token, so every persistence operation of
   * the earlier plan retires; and where a kept-session plan was bound, `plan` replaces it.
   */
  function rebindScript(plan: string) {
    // The new plan begins a tenure even under the earlier token.
    currentPlan = null;
    planPrepared(plan);
    if (scriptPlan === null) return;
    scriptPlan = plan;
  }
  /**
   * The kept session restored in the host for a Continue after a loss, the player's or the Playroom's own, installed as
   * `prepareKept` installs it but without preparing an activation: its photos and what is kept of it. Else why it cannot
   * go on, if the start page explains it, or that the kept session is no longer the lost run's own (`replaced`); `null`
   * when the page moved on meanwhile.
   */
  async function restoreForRecovery(): Promise<
    | {
        readonly session: PlayerSession;
        readonly keep?: ContinuedKeep;
        readonly lostAction: boolean;
      }
    | { readonly outdated?: Problem; readonly replaced?: true }
    | null
  > {
    const plan = scriptPlan;
    if (plan === null) return {};
    // A preparation of its own: one under way, such as the start page's, goes.
    const ctx = persistenceOwnership(nextPreparation());
    let found: Awaited<ReturnType<typeof restoreKept>> | null = null;
    let lostAction = false;
    let replaced = false;
    const ran = await owned(ctx, async () => {
      found = await restoreKept(plan, ctx);
      // Only the lost run's own record goes on; another, such as an earlier run's, stays for a reload (#4506).
      if ("session" in found && (found.keep === undefined || !ownRecord(found.keep.snapshotJson))) {
        bridgeOf(found.session).release(found.session);
        found = {};
        replaced = true;
      }
      if ("session" in found && !ctx.current()) bridgeOf(found.session).release(found.session);
      ctx.check();
      const restored: KeptRestore = found;
      ctx.commit(() => {
        if ("session" in restored) {
          // What the lost run lost: an admitted answer its record does not hold, or one the host never answered.
          const lost = answers.run();
          lostAction = lost.outstanding > 0 || lost.admitted > (runRecord?.admitted ?? 0);
          installRestored(restored);
        }
      });
    });
    if (!ran || found === null) return null;
    // EVIDENCE: invariant: the closure above assigned it, which the check before narrowed away.
    const result = found as KeptRestore;
    return "session" in result ? { ...result, lostAction } : replaced ? { replaced } : result;
  }
  /** Forgets what is kept of the shown session: a new session is kept anew. */
  function forgetKeptPoint() {
    kept = { plan: false, count: 0, last: null };
    answers.begin();
    runRecord = null;
  }
  /**
   * Returns to the start page from a session that ended by `exit` or failed, as the player leaves the end dialog or a
   * fault of ours. It asks to keep the ended session first (`settleKeepAttempt`), so that a reload starts anew.
   */
  async function toStartPage(): Promise<void> {
    if (session.value === null || !hasEnded(session.value)) return;
    await settleKeepAttempt();
    if (isDisposed() || session.value === null || !hasEnded(session.value)) return;
    endSession();
    await prepareKept();
  }

  let moments: ReturnType<typeof useKeepMoments> | null = null;
  return {
    retireStaleOperations,
    /**
     * How a hosted room's read of its bound selection was refused (`boundReadRefused`), or `refused` for that session
     * itself (`restoreKept`); `null` while neither was.
     */
    boundRead: readonly(boundRead),
    nextPreparation,
    persistenceOwnership,
    owned,
    keepSessionLater,
    settleKeepAttempt,
    settleKeepWork,
    keepWork,
    editValue,
    clearRoom,
    keepsUnfinished,
    /** The place of the room shown, as this page last saw it (`KeptSessionStore.placeSeen`). */
    placeSeen: () => (keptScope === null ? null : keptStore().placeSeen(keptScope)),
    discardAtStop,
    keptPointFound,
    rebindScript,
    restoreForRecovery,
    prepareScript,
    prepareKept,
    toStartPage,
    /** The kept sessions' store of the normal room. */
    keptSessionsNow: () => keptSessions,
    /** The storage scope a session is kept under, or `null` for a script that keeps none. */
    keptScopeNow: () => keptScope,
    /** The host's token of the script's plan, or `null` before a script was prepared. */
    scriptPlanNow: () => scriptPlan,
    /** The keep under way, or `null`. */
    keepingNow: () => keeping,
    forgetKeptPoint,
    /** A Start's session shows, after the read of the saved values it began with: it is kept anew. */
    startAnew() {
      forgetKeptPoint();
      keptPresentation = null;
      heldValues = savedValues().readLast();
    },
    /** The shown session goes on in the room shown now, whose saved values were just made from those it left. */
    goOnInRoom() {
      if (heldValues !== null)
        heldValues = { ...heldValues, at: keptStore().placeSeen(keptScope!) };
    },
    /** Forgets the interaction the session was last kept at. */
    forgetPresentation() {
      keptPresentation = null;
    },
    /** Sends a request, counting it in the shown run where it is the player's answer (`AnswerLedger.track`). */
    trackAnswer: answers.track,
    /** Ends `ownership`'s registration, once its operation ran. */
    endOwnership(ownership: PersistenceOwnership) {
      pendingOwnerships.delete(ownership);
    },
    /**
     * Makes the kept sessions' stores, and watches the shown session for keeping, at their place in the composable's
     * setup.
     */
    startKeeping() {
      keptSessions = options.keptSessions ?? memoryKeptSessionStore();
      parentBinds = options.savedDataSettings === "parent";
      keptScope = options.scriptStorage?.scope ?? null;
      watch(inspecting, (held) => {
        if (held || !keepAfterHold) return;
        keepAfterHold = false;
        keepSessionLater();
      });
      watch(session, (current) => {
        if (current === null || inspecting.value) return;
        const foreground = current.state.foregroundAction;
        const presented = activePlayerRuntimeInteraction(current.state);
        const presentation =
          foreground?.kind === "lock" && foreground.phase === "ask"
            ? `lock ${foreground.actionId} ${foreground.resumes}`
            : (presented?.actionId.toString() ?? null);
        const importDraft = presented?.importDraft ?? null;
        if (
          (presentation === null ||
            (presentation === keptPresentation && importDraft === keptImportDraft)) &&
          !hasEnded(current)
        )
          return;
        keptPresentation = presentation;
        keptImportDraft = importDraft;
        keepSessionLater();
      });
      moments = useKeepMoments({
        session,
        inspecting,
        live,
        held,
        errorStopped,
        keep: (moment) => {
          // What the keeps hold is not kept again; an interval while time runs keeps the time passed since.
          if (moment !== "interval" && !changedSince()) return;
          // Time passed and sound played up to now are observed before the capture, as at hiding, where any runs.
          if (moment !== "answer" && moment !== "change" && moment !== "stop")
            clock().before("keepCapture");
          keepSessionLater();
        },
      });
      useEventListener(
        () => (typeof document === "undefined" ? undefined : document),
        "visibilitychange",
        () => {
          if (document.visibilityState !== "hidden") return;
          // Time passed while the page was visible is observed before the keep's capture, which follows it in the session's
          // queue: the session kept is current.
          clock().before("keepCapture");
          keepSessionLater();
        },
      );
    },
  };
}

/** Saved values a run holds, as a store keeps them, and the place it began at (`KeptSessionStore.placeSeen`). */
export interface HeldValues {
  readonly rows: StoredValues;
  readonly at: number;
}

/** The saved values the restored save `snapshotJson` holds: its session's own, whatever the store holds since. */
function heldIn(snapshotJson: string): StoredValues {
  const save: unknown = JSON.parse(snapshotJson);
  const values = isRecord(save) ? savedValuesOf(save["state"]) : null;
  if (values === null) throw new Error("The restored save holds no saved values.");
  return [...values];
}

/**
 * What `restoreKept` found: the session restored for Continue, with its photos and whether the plan's text is kept;
 * else, for Start, why it cannot go on, if the start page explains it.
 */
type KeptRestore =
  | {
      readonly session: PlayerSession;
      readonly media: readonly (readonly [string, StoredCapturedMedia | null])[];
      readonly values: HeldValues;
      readonly planKept: boolean;
      /** What Debug's recording goes on from at its Continue. */
      readonly keep?: ContinuedKeep;
    }
  | { readonly outdated?: Problem };

/**
 * The release of the session `store` keeps for `scope` that a Continue restores (#6334); `null` where none would go on,
 * as one that ended, or where the store cannot be read.
 */
export async function offeredRelease(
  store: KeptSessionStore,
  scope: string,
): Promise<{ readonly release: string | null } | null> {
  const stored = await store.session(scope).catch(() => null);
  const found = stored === null ? null : keptSession(stored);
  if (found === null || found.events.some(endsSession)) return null;
  return { release: found.release ?? null };
}

/** Whether the browser's storage refused the write that `error` ended, a photo's too, of this page or of its parent. */
function storageRefused(error: unknown): boolean {
  const reason = error instanceof CapturedMediaNotStoredError ? error.cause : error;
  const refusal = refusalOf(reason);
  return refusal === "unavailable" || refusal === "aborted" || reason instanceof DOMException;
}

/** Whether `info`, an engine error's details from the host, is a `CheckpointError`'s. */
function isCheckpointErrorInfo(info: unknown): info is CheckpointErrorInfo {
  return (
    typeof info === "object" &&
    info !== null &&
    "code" in info &&
    typeof info.code === "string" &&
    "path" in info &&
    typeof info.path === "string" &&
    "message" in info &&
    typeof info.message === "string"
  );
}

/** The saved and supported revisions of `other` (`otherRevision`), as the start page's Technical details say them. */
function revisionsText(other: OtherRevision): string {
  return `Saved revision: ${other.saved}. Supported revision: ${other.supported}.`;
}

/** The notice of a kept plan of another instruction-plan revision. */
function planRevision(other: OtherRevision): { readonly outdated: Problem } {
  return {
    outdated: { message: `Unsupported instruction-plan revision. ${revisionsText(other)}` },
  };
}
