import { readonly, ref, watch, type Ref } from "vue";
import { useEventListener } from "@vueuse/core";
import { useKeepMoments } from "./keepMoments.js";
import { createAnswerLedger } from "./answerLedger.js";
import {
  insertOrAcceptExisting,
  type CapturedMediaStore,
  type StoredCapturedMedia,
} from "../../../../media/captured-media.js";
import {
  capturedMediaReferencesIn,
  endsSession,
  keptSession,
  memoryKeptSessionStore,
  refusedGeneration,
  selection,
  settlingWrite,
  stagedDiscard,
  stagedGeneration,
  stagedSession,
  unknownDurable,
  type KeptSession,
  type KeptSessionStore,
  type Observation,
  type SessionImports,
} from "../../../../persistence/kept-sessions.js";
import type { ScriptStorageProvider } from "../../../../persistence/script-storage.js";
import type { ReleaseName } from "../../../../../playground/package-catalog.js";
import type { RecordingLink } from "../../../../persistence/debug-recording/recording-link.js";
import type { WireReceipt } from "../../../../engine-bridge/client.js";
import type {
  ContinuedKeep,
  PageRecorder,
} from "../../../../persistence/debug-recording/page-recorder.js";
import {
  activePlayerRuntimeInteraction,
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
import type {
  DebugRewoundWhileDebugging,
  DebugEditedWhileDebugging,
} from "../../../../debug/debug-history-marks.js";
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
  readonly sessionImports?: SessionImports;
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
  readonly debugEdits: Readonly<Ref<DebugEditedWhileDebugging | null>>;
  readonly inspecting: Readonly<Ref<boolean>>;
  /** Whether the scene clock holds (`held` in `usePlayerSession`): no time runs then. */
  readonly held: Readonly<Ref<boolean>>;
  readonly rewound: Readonly<Ref<DebugRewoundWhileDebugging | null>>;
  readonly activation: Readonly<Ref<unknown>>;
  readonly endSession: () => void;
  /** Shows Start; a click on it with `recheck` runs it first and starts only where it gives `true`. */
  readonly prepareStart: (
    create: PlayerSessionStart,
    outdated?: Problem,
    recheck?: (owns: () => boolean) => Promise<boolean>,
  ) => void;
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
  debugEdits,
  inspecting,
  held,
  rewound,
  activation,
  endSession,
  prepareStart,
  prepareRestore,
  lastStart,
  remember,
  clock,
  rejectedUnlessStale,
  recordingLink,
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
  watch(
    room,
    () => {
      retireStaleOperations();
      retireRunFacts();
    },
    { flush: "sync" },
  );
  // The script's kept session, which a reload or a later visit continues (docs/ui/playroom-ui/START-RESUME-AND-END-A-SESSION.md "Session start
  // and user activation"); only a script with storage keeps one, under its storage scope. The debug room keeps its own.
  let keptSessions: KeptSessionStore;
  let keptScope: string | null;
  // The session imports of the normal room's kept sessions (docs/DATA-AND-API.md#session-transfer), if the host gives them.
  let sessionImports: SessionImports | undefined;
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
  // The player's answers in the shown run (#5955, 89765): a Start, a Continue and a restore each begin anew, so a lost
  // run's late reply changes only its own. An admitted answer is kept after it, in the keep its publication asked for
  // where one did, as for the next question it presents.
  const answers = createAnswerLedger(() => moments?.answered());
  // The record this page last published of the shown run, or the one the run went on from, with how many of the run's
  // admitted answers it holds; `null` until a Start's first save commits.
  let runRecord: { readonly snapshotJson: string; readonly admitted: number } | null = null;
  // The `keepWork` under way, which `keeping` also holds while it runs; else `null`.
  let importWork: Promise<void> | null = null;
  // A Start the player chose over an unknown import where a stage stood (docs/DATA-AND-API.md#session-transfer): while
  // its discard did not settle, its first keep retries the discard of the stage of `generation` (`null`: the one its
  // transaction finds) before anything else; once it settled (`emptied`), the run's keeps publish over the empty record
  // it left until one is accepted. A new preparation or a room change retires it; else `null`.
  let superseding: { readonly generation: string | null } | { readonly emptied: true } | null =
    null;
  // The import the shown Continue went on with: its checkpoint, and whether its finish settled. Its keep finishes it
  // first, then publishes a successor that the scope still keeps that checkpoint; retired as `superseding` is.
  let importBase: ImportBase | null = null;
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
    askedFor = session.value;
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
          await keepOnce();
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
  /**
   * Discards the session the room keeps, as keep work after the keep under way, at the player's Stop of a Tease that did
   * not answer (docs/ui/playroom-ui/START-RESUME-AND-END-A-SESSION.md "Session end and failure"), so that no Continue runs it again.
   */
  function discardAtStop(): void {
    discardAsked = true;
    keepSessionLater();
  }
  async function keepOnce() {
    if (discardAsked) {
      discardAsked = false;
      if (keptScope === null || isDisposed()) return;
      const ctx = persistenceOwnership();
      // No session shows after Stop: the case of a state that cannot be kept while nothing runs.
      await owned(ctx, () => forgetKeptSession(null, ctx));
      return;
    }
    const current = session.value;
    // Only a script a host prepared with `prepareScript` keeps its session.
    if (keptScope === null || scriptPlan === null || current === null || isDisposed()) return;
    if (inspecting.value) return void (keepAfterHold = true);
    if (activation.value !== null) return;
    // The session is kept in the room and store it plays in now, of the plan tenure now.
    const ctx = persistenceOwnership();
    await owned(ctx, () => keepIn(ctx, current, keptScope!));
  }
  async function keepIn(ctx: PersistenceOwnership, current: PlayerSession, scope: string) {
    // The session's events: its store's, which a capture's events end in.
    const events = current.events;
    const from =
      kept.count <= events.length && (kept.count === 0 || events[kept.count - 1] === kept.last)
        ? kept.count
        : 0;
    const withPlan = !(kept.plan && from > 0);
    const inDebugRoom = room.value === "debug";
    const store = ctx.kept(keptStore());
    // The state the host holds now, after the session's earlier requests, and for a first save the plan's text, its
    // build's identity; later operations change the session. Its reply's receipt in Debug's recording gives the keep's
    // cut there, fixed at the reply's admission.
    let capture: KeepCapture;
    let recording: RecordingLink | null;
    // The run whose answers the capture holds: those the host admitted before it, as it follows them in its queue.
    const ledger = answers.run();
    let position: number;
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
      if (endsQuietly(error)) return;
      ctx.check();
      await forgetKeptSession(current, ctx);
      return;
    }
    ctx.check();
    // The host no longer holds the session: the point kept before stays.
    if (capture.kind === "gone") return;
    if (capture.kind === "unkeepable") {
      // A state this browser cannot write, such as one holding a list too long to save, cannot be kept, and the point kept
      // before must not stand in for it: a reload would go on from an earlier state as if it were this one.
      await forgetKeptSession(current, ctx);
      return;
    }
    const { snapshotJson, planJson } = capture;
    const count = capture.eventsThrough;
    if (count > events.length || (withPlan && planJson === null)) return;
    const added = events.slice(from, count);
    const last = events[count - 1] ?? null;
    const marks = { editedWhileDebugging: debugEdits.value, rewoundWhileDebugging: rewound.value };
    // Written once, for the photos they show and for the store.
    const eventsJson = added.map(serializeValidatedRuntimeJson);
    const references = capturedMediaReferencesIn(snapshotJson, eventsJson);
    // The room's saved data are in use once storage reached it.
    await route.storageRouteNow();
    ctx.check();
    const imports = !inDebugRoom && sessionImports !== undefined;
    // The snapshot a successor's publish checks the scope still keeps: an import's checkpoint's, or none once a Start's
    // discard gave an import up (`undefined`: no check).
    let base: { readonly snapshotJson: string | null } | undefined;
    let replacing = false;
    try {
      if (imports && importBase !== null) {
        // The import's finish is owed first, whatever the session's history; then the successor replaces nothing.
        const owed = importBase;
        if (!owed.finished) {
          const result = await ctx
            .imports(sessionImports!)
            .finish(scope, owed.generation, owed.snapshotJson);
          // Another import stands in its place: this keep stops.
          if (result === "changed") return;
          ctx.commit(() => {
            if (importBase === owed) importBase = { ...owed, finished: true };
          });
        }
        base = { snapshotJson: owed.snapshotJson };
      } else if (from === 0) {
        // In the normal room, an ordinary first save replaces the session kept before once its own session is stored
        // (#4506).
        if (imports) {
          const held = ctx.imports(sessionImports!);
          if (superseding !== null && "emptied" in superseding) base = { snapshotJson: null };
          else if (superseding !== null) {
            // The Start's refused discard, retried for its target before anything else; another stage stops the keep.
            const retry = superseding;
            const result = await held
              .discardTarget(scope, retry.generation)
              .catch((error: unknown) => {
                const read = refusedGeneration(error);
                if (retry.generation === null && typeof read === "string")
                  ctx.commit(() => {
                    if (superseding === retry) superseding = { generation: read };
                  });
                throw error;
              });
            if (result === "changed") return;
            // Discarded: the keep publishes over the empty record it left. With no stage left to discard, this is the
            // ordinary first save, which replaces the session kept before.
            const emptied = result === "discarded";
            ctx.commit(() => {
              if (superseding === retry) superseding = emptied ? { emptied } : null;
            });
            if (emptied) base = { snapshotJson: null };
          }
        }
        if (base === undefined && inDebugRoom) {
          // The debug room's session goes first, which its Reload relies on (#4565).
          await discardKeptSession(ctx, true);
          ctx.commit(() => (debugRoom.value = { session: false }));
        } else if (base === undefined) {
          // The normal room's ordinary first save: its publish replaces the session kept before in one transaction,
          // so a publish the store refuses leaves that session kept.
          replacing = true;
        }
      }
      ctx.check();
      const write = async () => {
        // The session is kept only with every photo it uses: one that cannot be stored keeps the session kept before, or
        // none where this keep or its Start discarded it (the debug room, a Start over a stage).
        let photos: string[] = [];
        if (inDebugRoom) {
          // The debug room stores the session's photos like its saved ones.
          await capturedMedia.promote(references, ctx);
          ctx.check();
        } else {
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
          events: added,
          eventsJson,
          marks,
          ...(recording === null ? {} : { recording }),
        };
        // A replacement is a first save, from event 0.
        await store.publish(
          scope,
          replacing
            ? { ...update, eventsFrom: 0, replaces: { photos } }
            : { ...update, eventsFrom: from },
          base,
        );
      };
      // A replacement that finds an import staged settles it first, and stores the photos and publishes again.
      if (replacing && imports) await settlingWrite(ctx.imports(sessionImports!), scope, write);
      else await write();
    } catch (error) {
      if (error instanceof StaleOperation) throw error;
      // The session kept before stays; a reload continues from there.
      return;
    }
    // A publish already under way finishes in its store; a later operation's bookkeeping is its own.
    ctx.commit(() => {
      kept = { plan: true, count, last };
      // A late keep of a run the page no longer shows is not the shown run's record.
      if (ledger === answers.run()) runRecord = { snapshotJson, admitted: position };
      if (base !== undefined) {
        importBase = null;
        superseding = null;
      }
      if (inDebugRoom) debugRoom.value = { session: true };
      notices.dismiss(playerNoticeKeys.sessionNotKept);
    });
  }
  /**
   * Discards the session kept for a reload when its state `current` cannot be kept, or `null` when none shows, so the next
   * state that can be is kept anew; while the session runs or waits, a notice says that a reload would lose it.
   */
  async function forgetKeptSession(current: PlayerSession | null, ctx: PersistenceOwnership) {
    const inDebugRoom = room.value === "debug";
    ctx.commit(() => {
      kept = { plan: false, count: 0, last: null };
      runRecord = null;
    });
    // This discard takes a staged import with it, the import's values staying (docs/DATA-AND-API.md#session-transfer).
    const imports = !inDebugRoom && sessionImports !== undefined;
    const discard = !imports
      ? discardKeptSession(ctx, inDebugRoom)
      : ctx.imports(sessionImports!).discard(keptScope!);
    const discarded = await discard.then(
      () => true,
      () => false,
    );
    const live = current?.state.status === "running" || current?.state.status === "waiting";
    ctx.commit(() => {
      if (discarded && inDebugRoom) debugRoom.value = { session: false };
      if (!live) notices.dismiss(playerNoticeKeys.sessionNotKept);
      else if (!notices.list.some((notice) => notice.key === playerNoticeKeys.sessionNotKept))
        notices.publish(playerNotices.sessionNotKept());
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
   * Asks to keep the shown session as it is now and waits until the keep work under way settles. Keeping is best effort:
   * it settles also when the session is not kept, as when it cannot be written, the store refuses it, or the page
   * moved on; nothing here proves that the session was kept.
   */
  async function settleKeepAttempt(): Promise<void> {
    keepSessionLater();
    while (keeping !== null) await keeping;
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
   * preparation `owner` is current; gives what it offered, or `null` when the preparation went stale. `commit` is the
   * import this page just committed, if any, which a read that cannot tell then counts as unknown.
   */
  async function prepareKept(
    owner = nextPreparation(),
    ctx = persistenceOwnership(owner),
    commit?: ImportCommit,
  ): Promise<"continue" | "start" | null> {
    // The preparation `owner`, in the room and plan tenure it began in, installs what it found; a stale one, nothing.
    let offered: "continue" | "start" = "start";
    const ran = await owned(ctx, async () => {
      ctx.check();
      // A new preparation ends the run a retry or an owed finish belonged to.
      ctx.commit(retireRunFacts);
      const plan = scriptPlan;
      const found = plan === null ? {} : await restoreKept(plan, ctx, commit);
      if ("session" in found && !ctx.current()) bridgeOf(found.session).release(found.session);
      ctx.check();
      offered = "session" in found ? "continue" : "start";
      ctx.commit(() => {
        // Over an import whose result is unknown, Start stays offered with the owner's words, and its click checks again.
        if ("unknown" in found) notices.publish(playerNotices.importUnreadable());
        else notices.dismiss(playerNoticeKeys.importUnreadable);
        if ("session" in found) {
          installRestored(found);
          prepareRestore(found.session, found.keep);
        } else if (lastStart().value !== null)
          prepareStart(
            lastStart().value!,
            found.outdated,
            "unknown" in found ? (owns) => recheckImport(found.unknown, owns) : undefined,
          );
      });
    });
    return ran ? offered : null;
  }
  /** Retires what a run carried for its keep: a Start's discard retry and an import's owed finish. */
  function retireRunFacts() {
    superseding = null;
    importBase = null;
  }
  /** The import the shown run went on with, which its later reads take as this page's commit; else `undefined`. */
  function runCommit(): ImportCommit | undefined {
    return importBase === null
      ? undefined
      : { generation: importBase.generation, snapshotJson: importBase.snapshotJson };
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
    runRecord =
      found.keep === undefined ? null : { snapshotJson: found.keep.snapshotJson, admitted: 0 };
    importBase = found.imported ?? null;
  }
  /**
   * A Start's click over the import whose result `earlier` was: the page reads again, and offers what it finds instead,
   * starting nothing. Over a result still unknown, a Start discards before it begins only where a stage stands, bound to
   * the generation a read named, else the stage its transaction finds; where that is refused, its first keep retries it
   * (docs/DATA-AND-API.md#session-transfer). Whether the Start goes on.
   */
  async function recheckImport(earlier: ImportUnknown, owns: () => boolean): Promise<boolean> {
    const plan = scriptPlan;
    if (plan === null || keptScope === null || sessionImports === undefined) return true;
    const scope = keptScope;
    // Every store call and page effect of the check is admitted only while its click owns the page (`owns`), so one the
    // host's loss interrupted issues none after it; a write already admitted completes (#4524).
    const ctx = persistenceOwnership(nextPreparation(), owns);
    let goesOn = false;
    const ran = await owned(ctx, async () => {
      const found = await restoreKept(plan, ctx, earlier.commit);
      if ("session" in found && !ctx.current()) bridgeOf(found.session).release(found.session);
      ctx.check();
      if ("session" in found) {
        ctx.commit(() => {
          notices.dismiss(playerNoticeKeys.importUnreadable);
          installRestored(found);
          prepareRestore(found.session, found.keep);
        });
        return;
      }
      if (!("unknown" in found)) {
        ctx.commit(() => notices.dismiss(playerNoticeKeys.importUnreadable));
        goesOn = true;
        return;
      }
      // A stage named by this read, else by an earlier one; `false`: no stage stands, so nothing is discarded.
      const { stage } = found.unknown;
      const target = stage === null && typeof earlier.stage === "string" ? earlier.stage : stage;
      let retry: typeof superseding = null;
      if (target !== false) {
        const result = await ctx
          .imports(sessionImports!)
          .discardTarget(scope, target)
          .catch((error: unknown) => {
            if (error instanceof StaleOperation) throw error;
            // A bound target stays; only a scope-wide discard learns the stage its transaction read.
            return { refused: target ?? refusedGeneration(error) ?? null };
          });
        ctx.check();
        // Refused, or another stage in its place: the first keep retries it for the same target, and stops on another;
        // discarded: the run's keeps publish over the empty record it left.
        if (typeof result !== "string") retry = { generation: result.refused };
        else if (result === "changed") retry = { generation: target };
        else if (result === "discarded") retry = { emptied: true };
      }
      ctx.commit(() => {
        superseding = retry;
        notices.dismiss(playerNoticeKeys.importUnreadable);
      });
      goesOn = true;
    });
    return ran && goesOn;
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
   * The reader of that selection's record, or of its save (`restoreKept`'s `CheckpointError`), refused it: this room
   * never goes on with it. Only these say so, as the player's Start then replaces the session.
   */
  function boundSessionRefused() {
    if (parentBinds) boundRead.value = "refused";
  }
  /**
   * The kept session, restored in the host, when it runs the held plan `plan` and has not ended; else, for Start, the
   * reason (docs/DATA-AND-API.md#refusals-of-an-import-or-a-kept-session) or an unknown import result, as `offerOf`
   * decides from one observation, `commit` the import this page committed. A session not continued is released in the
   * host. `planKept`: whether the store holds the plan's text as the host writes it now; else the next save rewrites it.
   */
  async function restoreKept(
    plan: string,
    ctx: PersistenceOwnership,
    commit?: ImportCommit,
    again = true,
  ): Promise<KeptRestore> {
    if (keptScope === null) return {};
    const scope = keptScope;
    await route.storageRouteNow();
    ctx.check();
    // The normal room's photos come back as session media; the debug room reads its own like its saved ones.
    const normalRoom = keptStore() === keptSessions;
    const bound = ctx.kept(keptStore());
    // An import's stage, commit and first finish, a saved-data import's included, settle before the normal room's read;
    // an ordinary keep under way does not hold it.
    if (normalRoom) {
      while (importWork !== null) await importWork;
      ctx.check();
    }
    if (!normalRoom || sessionImports === undefined) {
      const stored = await bound
        .session(scope)
        .catch(normalRoom && parentBinds ? boundReadRefused : rejectedUnlessStale(null));
      ctx.check();
      const found = stored === null ? null : keptSession(stored);
      if (stored !== null && found === null) boundSessionRefused();
      return found === null ? {} : restoreFound(plan, ctx, bound, normalRoom, found, () => {});
    }
    const held = ctx.imports(sessionImports);
    const seen = await held.observe(scope, "offer");
    ctx.check();
    const offer = offerOf(seen, commit);
    // Unknown: nothing is written, and neither session is taken for the other.
    const unknown = (stage: string | null | false): KeptRestore => ({
      unknown: commit === undefined ? { stage } : { stage, commit },
    });
    if ("unknown" in offer) return unknown(offer.unknown);
    /**
     * The writes a resolved offer makes: the unselected stage's drop, then the markers the observation shows stale.
     * Whether the observation still stands: not where the drop found the stage selected meanwhile, or another in its place.
     */
    const resolve = async (unselected: string | null) => {
      ctx.check();
      if (unselected !== null) {
        const result = await held.drop(scope, unselected).catch(rejectedUnlessStale(undefined));
        ctx.check();
        if (result === "kept" || result === "changed") return false;
      }
      held.retire(seen);
      return true;
    };
    /** The scope read again once, where a write found the observation obsolete; else the result is unknown. */
    const reread = (stage: string | null) =>
      again ? restoreKept(plan, ctx, commit, false) : unknown(stage);
    if ("none" in offer) {
      if (offer.none === "resolved" && !(await resolve(offer.unselected)))
        return reread(offer.unselected);
      return {};
    }
    const { found, unselected, standing } = offer;
    let { imported } = offer;
    let answered = true;
    const restored = await restoreFound(plan, ctx, bound, normalRoom, found, () => {
      answered = false;
    });
    // No answer of the host decides nothing: of an import, its result is unknown; of an ordinary session, as before.
    if (!answered) return imported === null ? restored : unknown(standing);
    // A definitive answer keeps the stage and its marker; Start explains it where it can.
    if (!("session" in restored)) return restored;
    /** Releases the restored session in the host where the offer does not go on with it. */
    const releasing = (error: unknown) => {
      bridgeOf(restored.session).release(restored.session);
      throw error;
    };
    if (imported !== null && !imported.finished) {
      const owed = imported;
      const result = await held
        .finish(scope, owed.generation, owed.snapshotJson)
        .catch(rejectedUnlessStale("refused" as const))
        .catch(releasing);
      if (result === "finished") imported = { ...owed, finished: true };
      // Another page changed the stage meanwhile: the restore is obsolete, and the scope is read again once.
      else if (result === "changed") {
        bridgeOf(restored.session).release(restored.session);
        return reread(owed.generation);
      }
    }
    if (!(await resolve(unselected).catch(releasing))) {
      bridgeOf(restored.session).release(restored.session);
      return reread(unselected);
    }
    return imported === null ? restored : { ...restored, imported };
  }
  async function restoreFound(
    plan: string,
    ctx: PersistenceOwnership,
    bound: KeptSessionStore,
    normalRoom: boolean,
    found: KeptSession,
    unanswered: () => void,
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
      if (error instanceof BridgeRequestError && error.name === "CheckpointError")
        boundSessionRefused();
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
      // No answer of the host, such as one a lost connection took, decides nothing about the kept session.
      if (!(error instanceof BridgeRequestError)) unanswered();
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
   * Runs `work` as keep work once the keep work under way settled, such as an import's stage, commit and first finish:
   * a keep or the Stop's discard asked meanwhile runs after it, and a room change waits for it.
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
   * Whether the room keeps the lost run's own record (`ownRecord`) for a Continue, as far as the page tells: a kept
   * session that has not ended, read once keep work settled; the host decides at the click. An earlier run's record
   * stays for a reload (#4506). Over an unknown import result: Start, with the owner's words and its click's check.
   */
  async function keptPointFound(): Promise<
    boolean | { readonly recheck: (owns: () => boolean) => Promise<boolean> }
  > {
    await settleKeepWork();
    if (keptScope === null || isDisposed()) return false;
    // In the normal room, the observation's offer (`offerOf`).
    const imports = keptStore() === keptSessions ? sessionImports : undefined;
    let found: KeptSession | null;
    if (imports === undefined) {
      const stored = await keptStore()
        .session(keptScope)
        .catch(() => null);
      found = stored === null ? null : keptSession(stored);
    } else {
      const commit = runCommit();
      const offer = offerOf(await imports.observe(keptScope, "offer"), commit);
      if ("unknown" in offer) {
        if (isDisposed()) return false;
        notices.publish(playerNotices.importUnreadable());
        const earlier =
          commit === undefined ? { stage: offer.unknown } : { stage: offer.unknown, commit };
        return { recheck: (owns) => recheckImport(earlier, owns) };
      }
      found = "found" in offer ? offer.found : null;
    }
    return found !== null && !found.events.some(endsSession) && ownRecord(found.snapshotJson);
  }
  /** Whether `snapshotJson` is the shown run's record (`runRecord`), as the store compares a write's base. */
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
   * go on, if the start page explains it, the check its click runs first (`recheckImport`), or that the kept session is
   * no longer the lost run's own (`replaced`); `null` when the page moved on meanwhile.
   */
  async function restoreForRecovery(): Promise<
    | {
        readonly session: PlayerSession;
        readonly keep?: ContinuedKeep;
        readonly lostAction: boolean;
      }
    | {
        readonly outdated?: Problem;
        readonly recheck?: (owns: () => boolean) => Promise<boolean>;
        readonly replaced?: true;
      }
    | null
  > {
    const plan = scriptPlan;
    if (plan === null) return {};
    // A preparation of its own: one under way, such as the start page's, goes.
    const ctx = persistenceOwnership(nextPreparation());
    let found: Awaited<ReturnType<typeof restoreKept>> | null = null;
    let lostAction = false;
    let replaced = false;
    // The run's import, if any, is the commit context its recovery reads with.
    const commit = runCommit();
    const ran = await owned(ctx, async () => {
      found = await restoreKept(plan, ctx, commit);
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
        // Over an import whose result is unknown, the recovery's Start checks again at its click, as the start page's
        // does.
        else if ("unknown" in restored) notices.publish(playerNotices.importUnreadable());
      });
    });
    if (!ran || found === null) return null;
    // EVIDENCE: invariant: the closure above assigned it, which the check before narrowed away.
    const result = found as KeptRestore;
    return "unknown" in result
      ? { recheck: (owns) => recheckImport(result.unknown, owns) }
      : "session" in result
        ? { ...result, lostAction }
        : replaced
          ? { replaced }
          : result;
  }
  /**
   * Returns to the start page from a session that ended by `exit` or failed, as the player leaves the end dialog or a
   * fault of ours. It asks to keep the ended session first (`settleKeepAttempt`), so that a reload starts anew.
   */
  async function toStartPage(): Promise<void> {
    if (!hasEnded(session.value)) return;
    await settleKeepAttempt();
    if (isDisposed() || !hasEnded(session.value)) return;
    endSession();
    await prepareKept();
  }

  let moments: ReturnType<typeof useKeepMoments> | null = null;
  return {
    retireStaleOperations,
    /**
     * How a hosted room's read of its bound selection, or that session itself, was refused (`boundReadRefused`,
     * `boundSessionRefused`); `null` while neither was.
     */
    boundRead: readonly(boundRead),
    nextPreparation,
    persistenceOwnership,
    owned,
    keepSessionLater,
    settleKeepAttempt,
    settleKeepWork,
    keepWork,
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
    /** Forgets what is kept of the shown session: a new session is kept anew. */
    forgetKeptPoint() {
      kept = { plan: false, count: 0, last: null };
      answers.begin();
      runRecord = null;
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
      sessionImports = options.sessionImports;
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
        held,
        keep: (moment) => {
          // A publication a keep was asked for is in that keep; an interval keeps the time passed since.
          if (moment !== "interval" && session.value === askedFor) return;
          // Time passed and sound played up to now are observed before the capture, as at hiding.
          if (moment !== "answer") clock().before("keepCapture");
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

/**
 * What `restoreKept` found: the session restored for Continue, with its photos and whether the plan's text is kept;
 * else, for Start, why it cannot go on, if the start page explains it, or that an import's result is unknown.
 */
type KeptRestore =
  | {
      readonly session: PlayerSession;
      readonly media: readonly (readonly [string, StoredCapturedMedia | null])[];
      readonly planKept: boolean;
      readonly imported?: ImportBase;
      /** What Debug's recording goes on from at its Continue. */
      readonly keep?: ContinuedKeep;
    }
  | { readonly outdated?: Problem }
  | { readonly unknown: ImportUnknown; readonly outdated?: undefined };

/** The import a page committed: its generation and the checkpoint it committed. */
interface ImportCommit {
  readonly generation: string;
  readonly snapshotJson: string;
}

/** The import a Continue goes on with: its checkpoint, and whether its finish settled. */
interface ImportBase extends ImportCommit {
  readonly finished: boolean;
}

/**
 * An import whose result cannot be told: a read refused, or the host left the restore unanswered. `stage` is the
 * generation of a stage a read showed standing, `null` where the record could not be read, `false` where no stage stands;
 * `commit`, the import this page committed, which the Start's recheck reads with again.
 */
interface ImportUnknown {
  readonly stage: string | null | false;
  readonly commit?: ImportCommit;
}

/** Whether the session ended, by `exit` or a failure: it runs no more. */
function hasEnded(session: PlayerSession | null): boolean {
  const status = session?.state.status;
  return status === "halted" || status === "failed";
}

/**
 * What an observation of the normal room's kept sessions offers, the one rule of every reader
 * (docs/DATA-AND-API.md#session-transfer): an unknown result, with the stage a Start discards (`ImportUnknown`); no
 * candidate (`none`), `"resolved"` with the writes that settles, or `"unresolved"` with none; or the candidate a Continue
 * restores, with its import if any, the unselected stage it drops and the stage standing. `commit`: this page's import.
 */
function offerOf(seen: Observation, commit: ImportCommit | undefined): Offer {
  // Evidence of an import beyond a stage: this page's own commit, or a marker the head names.
  const context =
    commit !== undefined ||
    (typeof seen.head === "string" &&
      seen.markers !== "refused" &&
      seen.markers.includes(seen.head));
  if (unknownDurable(seen)) return { unknown: false };
  if (seen.record === "refused")
    return context || seen.markers === "refused" || seen.markers.length > 0
      ? { unknown: null }
      : { none: "unresolved" };
  const generation = stagedGeneration(seen);
  // A stage without a usable generation is damaged data: nothing is offered, and it holds back every ordinary write.
  if (generation === null) return { none: "unresolved" };
  const standing = generation ?? false;
  if (generation !== undefined) {
    const selected = selection(seen);
    if (selected === "unknown") return { unknown: generation };
    if (selected) {
      if (seen.stage === "refused" || seen.stage === "unread" || seen.stage === null)
        return { unknown: generation };
      // A saved-data import's selected result: no session, whatever the store still holds until its finish.
      if (stagedDiscard(seen.stage) !== null) return { none: "resolved", unselected: null };
      const found = stagedSession(seen.stage);
      // A selected import whose stored data fails its checks is damaged data: no earlier session is offered with the
      // values it selected (IndexedDB settlement refuses a stage of neither form, not yet a damaged session's, #4959).
      if (found === null) return { none: "unresolved" };
      const imported = { generation, snapshotJson: found.snapshotJson, finished: false };
      return { found, imported, unselected: null, standing };
    }
  }
  // An unselected stage, which only a resolved offer drops: an unknown or definitive result writes nothing.
  const unselected = generation ?? null;
  if (seen.session === "refused" || seen.session === "unread")
    return context ? { unknown: standing } : { none: "unresolved" };
  const found = seen.session === null ? null : keptSession(seen.session);
  if (found === null) return { none: "resolved", unselected };
  const imported = context
    ? {
        // EVIDENCE: invariant: `context` without a commit holds only where the head is a string.
        generation: commit?.generation ?? (seen.head as string),
        snapshotJson: found.snapshotJson,
        finished: true,
      }
    : null;
  return { found, imported, unselected, standing };
}

/**
 * The release of the session a Continue restores (#6334), from the same observation as `offerOf`: the installed session,
 * or the stage the saved values selected while its finish is owed; `null` where none would go on, as one that ended or
 * one whose import's result is unknown.
 */
export function offeredRelease(seen: Observation): { readonly release: string | null } | null {
  const offer = offerOf(seen, undefined);
  if (!("found" in offer) || offer.found.events.some(endsSession)) return null;
  return { release: offer.found.release ?? null };
}

/** What `offerOf` gives. */
type Offer =
  | { readonly unknown: ImportUnknown["stage"] }
  | { readonly none: "resolved"; readonly unselected: string | null }
  | { readonly none: "unresolved" }
  | {
      readonly found: KeptSession;
      readonly imported: ImportBase | null;
      readonly unselected: string | null;
      readonly standing: string | false;
    };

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
