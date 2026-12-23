import { computed, ref, shallowRef, triggerRef, type ShallowRef } from "vue";
import {
  INITIAL_LIFECYCLE,
  advanceLifecycle,
  type LifecycleAction,
  type LifecycleEvent,
  type LifecycleState,
  type RewindRefusal,
  type RewindRevocation,
} from "../../../debug/rewind-lifecycle.js";
import type { Parking, UnansweredRequest } from "../../../engine-bridge/client.js";
import { REWIND_REFUSALS } from "../../../presentation/notices.js";
import { bridgeOf } from "../../../runtime/player-bridge.js";
import {
  activePlayerRuntimeInteraction,
  hasEnded,
  playerRuntimeWaitsForPlayerOrTime,
  type PlayerSession,
} from "../../../runtime/runtime-view.js";
import type { InspectedState, SeekResult } from "./rewindSeeks.js";

/**
 * A rewind point: an interaction the live session newly presented, and the recording's row of the witness of the
 * publication that first showed it; that publication only until its witness is known (#5947).
 */
export interface RewindPoint {
  readonly actionId: number;
  row: number | null;
  publication: PlayerSession | null;
}

/**
 * How long a first Back waits for its keep, as the hallway does for its read: past it the Back is refused as busy, and
 * so is a later one while that keep still runs. A proposal (156738 on #8059).
 */
const KEEP_WAIT_MS = 10_000;

/** What the owner needs of the Playroom. */
export interface RewindOwnerHost {
  /** The session the page shows, or `null`. */
  readonly shown: () => PlayerSession | null;
  /** The activation token now (`nextEpoch`). */
  readonly epoch: () => number;
  readonly disposed: () => boolean;
  /**
   * Whether none of the page's producers has work in flight (84435 point 1), its connection answering; the owner adds
   * that nothing is posted or queued and the session awaits no host. A session a script error stopped may be held.
   */
  readonly ready: () => boolean;
  /** Drops the scene clock's catch-up under way. */
  readonly quiesce: () => void;
  /**
   * Observes the live session's time and media now and settles once its publication shows (`clock.observe`); a hold
   * pins what it published, so the time and sound played up to a Back stay the session's.
   */
  readonly observe: () => Promise<PlayerSession | null>;
  /** Keeps the live session now, once; settles also where the browser refuses it. */
  readonly keep: () => Promise<boolean>;
  /** Whether the page records on disk, which a seek reads; else nothing is a point. */
  readonly records: () => boolean;
  /** The row of the witness of the publication `shown` shows in the recording on disk, or `null` while it has none. */
  readonly witnessRow: (shown: PlayerSession) => number | null;
  readonly seek: (row: number, pinned: PlayerSession) => Promise<SeekResult>;
  /** Ends the seeks' Worker, its lease asked back first: settles once that read closed or the Worker is gone. */
  readonly endSeeks: () => Promise<void>;
  readonly showInspected: (session: PlayerSession) => void;
  /** Shows `pinned`, a publication of the live session, where a seek's state showed, as its own session's show. */
  readonly showPinned: (pinned: PlayerSession) => void;
  /**
   * At a release, publishes `latest`, the live session's publication newer than the one shown, which a reply applied
   * during the hold, as its own work's publications show.
   */
  readonly showLatest: (latest: PlayerSession) => void;
  /** Rebases the scene clock from the session shown. */
  readonly rebase: () => void;
  /** Applies to the live session what the hold kept from it, and announces the return. */
  readonly resume: () => void;
  /** Says a refusal that comes with no hold standing, whose bar would show it (`problem`). */
  readonly refused: (reason: RewindRefusal) => void;
}

/**
 * Debug's rewind over the Playroom's lifetime (DEBUGGER.md "Rewind"): its state, decided by `advanceLifecycle` alone, and
 * the actions it returns, applied here. A Back admitted at a quiet live session holds it: its connection is parked
 * (`BridgeClient.park`) and its latest publication pinned. A seek's state shows paused. Return waits for the seeks'
 * lease and the connection's answers (`retire`), then runs the release sequence (`release`).
 */
export function createRewindOwner(host: RewindOwnerHost) {
  let state: LifecycleState = INITIAL_LIFECYCLE;
  // The view changes in place; this counts its changes for what presents it.
  const revision = ref(0);
  const changed = () => revision.value++;
  const problem = ref<string | null>(null);
  // The live lineage's points, while it is the one shown, and their interactions; the array grows in place.
  let lineage: object | null = null;
  const points = shallowRef<RewindPoint[]>([]);
  let pointed = new Set<number>();
  // The points whose witness row is not known yet.
  let unwitnessed: RewindPoint[] = [];
  // The hold: its identity, the activation and live session it holds, the parking, and the publication pinned.
  let live: {
    readonly id: number;
    readonly epoch: number;
    readonly session: PlayerSession;
    readonly parking: Parking;
    readonly pinned: PlayerSession;
    // The seeks' end, once asked: its lease's return.
    ending: Promise<void> | null;
  } | null = null;
  // What waits for the hold's end (`ended`).
  let endWaits: (() => void)[] = [];
  // While a release waits for the seeks' lease to return: the wait dialog's cue (`releaseWait`).
  const leaseWait = shallowRef<UnansweredRequest | null>(null);
  // Each seek's point and, once settled, its state; the state shown, with its point.
  const seeks = new Map<number, { readonly point: number; result: InspectedState | null }>();
  let inspected: { readonly point: number; readonly state: InspectedState } | null = null;
  // The point the hold's last seek went to, which the bar still names while the release waits.
  let sought: number | null = null;
  // Whether the last hold ended by Return or Debug off (`resume`), which "Back to live." announces.
  const returned = ref(false);
  // While a first Back waits for its observation: another Back meanwhile does nothing, busy or not.
  let observing = false;

  /**
   * Whether the hold still owns the page: its activation, which any stop moves, and its live session or the state a
   * seek shows, by lineage, so that a publication of the same revision keeps it.
   */
  function owns(): boolean {
    if (live === null || host.disposed() || host.epoch() !== live.epoch) return false;
    const shown = host.shown();
    return shown?.lineage === (inspected?.state ?? live).session.lineage;
  }

  function dispatch(event: LifecycleEvent): void {
    const outcome = advanceLifecycle(state, event);
    state = outcome.state;
    // The hold reads as standing until the release committed (input stays refused while the live session shows again
    // and the clock rebases); a resume, after it, sees the hold ended.
    for (const action of outcome.actions) {
      if (action.kind === "resume") changed();
      apply(action);
    }
    changed();
    if (state.hold === null && endWaits.length > 0) {
      const waits = endWaits;
      endWaits = [];
      for (const wake of waits) wake();
    }
  }

  function apply(action: LifecycleAction): void {
    switch (action.kind) {
      case "hold": {
        const shown = host.shown()!;
        returned.value = false;
        // Quiet: nothing posted, so the store's latest is the one shown, and nothing changes it while held.
        const pinned = bridgeOf(shown).latest(shown) ?? shown;
        live = {
          id: action.hold,
          epoch: host.epoch(),
          session: shown,
          parking: bridgeOf(shown).client.park(),
          pinned,
          ending: null,
        };
        host.quiesce();
        // An ask the pin presents, which no publication of the page showed yet, is a point for the seeks to come.
        follow(pinned);
        return;
      }
      case "seek": {
        const own = live!;
        witnessed();
        const row = points.value[action.point]?.row ?? null;
        sought = action.point;
        seeks.set(action.seek, { point: action.point, result: null });
        const settled = (outcome: "shown" | "gone" | "failed") =>
          dispatch({ kind: "sought", seek: action.seek, outcome, owns: live === own && owns() });
        void (row === null ? Promise.resolve("gone" as const) : host.seek(row, own.pinned)).then(
          (result) => {
            if (typeof result === "string") return settled(result);
            // A hold's end lets go of its seeks' entries: a state that comes later is let go as it comes.
            const entry = seeks.get(action.seek);
            if (entry === undefined) return result.release();
            entry.result = result;
            settled("shown");
          },
          () => settled("failed"),
        );
        return;
      }
      case "cancel":
        // Its result, when it comes, is disposed (`sought`).
        return;
      case "dispose": {
        seeks.get(action.seek)?.result?.release();
        seeks.delete(action.seek);
        return;
      }
      case "inspect": {
        const entry = seeks.get(action.seek)!;
        seeks.delete(action.seek);
        const before = inspected;
        inspected = { point: entry.point, state: entry.result! };
        host.showInspected(inspected.state.session);
        before?.state.release();
        return;
      }
      case "showPinned":
        if (live !== null) {
          host.showPinned(live.pinned);
          follow(live.pinned);
        }
        return;
      case "retire": {
        // The connection's reads are refused from now; its posted requests and the seeks' lease settle before the
        // release, which the wait dialog follows meanwhile (`releaseWait`).
        const own = live!;
        const request: UnansweredRequest = { op: "return", session: null };
        leaseWait.value = request;
        own.ending = host.endSeeks();
        const leased = own.ending.then(() => {
          if (leaseWait.value === request) leaseWait.value = null;
        });
        void Promise.all([leased, own.parking.close()]).then(() =>
          dispatch({ kind: "retired", hold: own.id, owns: live === own && owns() }),
        );
        return;
      }
      case "release": {
        const own = live;
        live = null;
        problem.value = null;
        leaseWait.value = null;
        // The release sequence (`release`'s `live`): the latest live publication into the timeline and shown once, the
        // clock rebased from it, then admission reopened.
        if (own !== null && action.live) {
          const latest = bridgeOf(own.session).latest(own.session) ?? own.pinned;
          follow(latest);
          const shown = host.shown();
          if (inspected !== null) host.showPinned(latest);
          else if (shown !== null && latest.revision > shown.revision) host.showLatest(latest);
        }
        inspected?.state.release();
        inspected = null;
        for (const entry of seeks.values()) entry.result?.release();
        seeks.clear();
        if (own !== null) own.ending ??= host.endSeeks();
        host.rebase();
        own?.parking.release();
        return;
      }
      case "resume":
        returned.value = true;
        host.resume();
        return;
      case "refuse":
        if (state.hold === null) host.refused(action.reason);
        else problem.value = REWIND_REFUSALS[action.reason];
        return;
    }
  }

  /**
   * Follows each publication shown, and the live one a hold pins or releases unshown: a new lineage's points begin
   * anew. While a hold stands, the live lineage's publications still add theirs, and a state a seek shows adds none.
   */
  function follow(shown: PlayerSession | null) {
    if (shown === null || !host.records()) return;
    if (shown.lineage !== lineage) {
      if (state.hold !== null) return;
      lineage = shown.lineage;
      points.value = [];
      pointed = new Set();
      unwitnessed = [];
    }
    witnessed();
    const ask = activePlayerRuntimeInteraction(shown.state);
    if (ask === null || pointed.has(ask.actionId)) return;
    pointed.add(ask.actionId);
    const point: RewindPoint = { actionId: ask.actionId, row: null, publication: shown };
    points.value.push(point);
    unwitnessed.push(point);
    witnessed();
    triggerRef(points);
  }

  // Takes the witness row of each point whose publication the recording has witnessed since, and lets that go; a point
  // a newer one follows had its witness's turn, so it lets its publication go with no row, as after a stop (#5947).
  function witnessed(): void {
    unwitnessed = unwitnessed.filter((point, index, all) => {
      point.row = host.witnessRow(point.publication!);
      if (point.row === null && index === all.length - 1) return true;
      point.publication = null;
      return false;
    });
  }

  /** Goes back, or forward, to the point at `index`; settles once the step is taken or refused. */
  async function back(index: number): Promise<void> {
    if (observing) return;
    problem.value = null;
    // A first Back at a quiet live session observes it first: the clock rebases from the pin at the release, so only
    // the inspection drops out (#6744). It is admitted only where that observation published and the session it
    // observed still shows, quiet; one a new activation or lineage overtook is dropped. An ended or failed session,
    // whose publication would start a keep that refuses the Back as busy, is held unobserved.
    const shown = host.shown();
    const ended = shown !== null && hasEnded(shown);
    if (state.hold !== null || ended || !quietAt(shown)) return dispatchBack(index);
    observing = true;
    const epoch = host.epoch();
    const observedLineage = lineage;
    const overtaken = () =>
      host.disposed() || host.epoch() !== epoch || lineage !== observedLineage;
    let observed: PlayerSession | null = null;
    try {
      observed = await host.observe();
      // Nothing is kept while the hold stands, so what was played up to it is kept first: a room left during the rewind
      // then loses nothing (156362 on #8059). A browser that refuses the keep does not stop the Back. The game went on
      // during that keep, so it is observed again.
      if (observed !== null) {
        const kept = await keptInTime();
        if (overtaken()) return;
        observed = kept ? await host.observe() : null;
      }
    } catch {
      // No observation: refused below as busy.
    } finally {
      observing = false;
    }
    if (overtaken()) return;
    const now = host.shown();
    const ready =
      observed?.lineage === observedLineage && now?.lineage === observedLineage && quietAt(now);
    dispatch({ kind: "back", point: index, ready });
  }

  /** Keeps the live session, stored or refused; `false` where that took longer than `KEEP_WAIT_MS`. */
  async function keptInTime(): Promise<boolean> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<false>((resolve) => {
      timer = setTimeout(resolve, KEEP_WAIT_MS, false);
    });
    try {
      return await Promise.race([host.keep().then(() => true), late]);
    } finally {
      clearTimeout(timer);
    }
  }

  function dispatchBack(index: number): void {
    const shown = host.shown();
    dispatch({ kind: "back", point: index, ready: quietAt(shown) });
  }

  /** Whether `shown`, of the points' lineage, is quiet: a Back admitted now holds it. */
  function quietAt(shown: PlayerSession | null): boolean {
    return (
      shown !== null &&
      shown.lineage === lineage &&
      host.ready() &&
      // Nothing posted without its reply, nor held back for the session's turn.
      bridgeOf(shown).client.idle() &&
      playerRuntimeWaitsForPlayerOrTime(shown.state)
    );
  }

  /** The index of the point shown or being sought, while the hold stands. */
  const position = computed(() => {
    void revision.value;
    const hold = state.hold;
    const point =
      hold?.seek?.point ?? inspected?.point ?? (hold?.releasing != null ? sought : null);
    return point === null ? null : { point: point + 1, of: points.value.length };
  });

  return {
    /** The state the function decides from, for tests. */
    get state(): LifecycleState {
      return state;
    },
    revision: computed(() => revision.value),
    /** Whether the live session is held: from a Back's admission, after its observation, until Return or a revocation. */
    holds: computed(() => {
      void revision.value;
      return state.hold !== null;
    }),
    /** While held: loading a point, or reviewing one; else `null`. */
    phase: computed((): "loading" | "reviewing" | null => {
      void revision.value;
      const hold = state.hold;
      // The bar stays until the release commits.
      if (hold === null) return null;
      return hold.seek !== null || hold.inspected === null ? "loading" : "reviewing";
    }),
    /** The point shown or sought, 1-based, and how many there are. */
    position,
    /** The points, which grow in place: read `value` again at each change. */
    points: readOnly(points),
    /** The live session the hold pinned, for the later messages shown grey; else `null`. */
    pinned: computed(() => {
      void revision.value;
      return live?.pinned ?? null;
    }),
    problem: computed(() => problem.value),
    /** The lineage of the live session held, or `null`; reactive. */
    heldLineage: () => {
      void revision.value;
      return live?.session.lineage ?? null;
    },
    /** Whether a seek runs now, or the release waits. */
    busy: computed(() => {
      void revision.value;
      return state.hold !== null && (state.hold.seek !== null || state.hold.releasing !== null);
    }),
    /** Whether the hold's release began and waits (`retire`). */
    releasing: computed(() => {
      void revision.value;
      return state.hold?.releasing != null;
    }),
    /** While a release waits for the seeks' lease to return: that wait, for the wait dialog; else `null`. */
    releaseWait: computed(() => leaseWait.value),
    /** Whether the last hold ended by Return or Debug off, the live session resumed. */
    returned: computed(() => returned.value),
    /** Facts the Playroom reports. */
    debugOn: () => dispatch({ kind: "debugOn" }),
    debugOff: () => dispatch({ kind: "debugOff" }),
    disposal: () => dispatch({ kind: "disposal" }),
    revoked: (by: RewindRevocation) => dispatch({ kind: "revoked", by }),
    lost: () => dispatch({ kind: "lost" }),
    follow,
    back,
    /** Goes to the point after the one shown. */
    forward(): void {
      const at = position.value;
      if (at !== null && at.point < at.of) void back(at.point);
    },
    /** Returns to the live session; `false` without a hold. */
    returnToLive(): boolean {
      if (state.hold === null) return false;
      dispatch({ kind: "return" });
      return true;
    },
    /** Settles once no hold stands: at once without one, else at its end. */
    ended(): Promise<void> {
      if (state.hold === null) return Promise.resolve();
      return new Promise((wake) => endWaits.push(wake));
    },
  };
}

export type RewindOwner = ReturnType<typeof createRewindOwner>;

/** `ref` as its readers see it: they read its array, and never change it. */
function readOnly<T>(ref: ShallowRef<T[]>): Readonly<ShallowRef<readonly T[]>> {
  return ref;
}
