import { computed, watch, type Ref } from "vue";
import { tryOnScopeDispose } from "@vueuse/core";
import type { DebugRewoundWhileDebugging } from "../../../debug/debug-history-marks.js";
import type { RewindRevocation } from "../../../debug/rewind-lifecycle.js";
import { type PlayerSession } from "../../../runtime/runtime-view.js";
import {
  playerNoticeKeys,
  playerNotices,
  type PlayerNotice,
} from "../../../presentation/notices.js";
import { createRewindOwner } from "./rewindOwner";
import type { RewindSeeks } from "./rewindSeeks";
import type { useRuntimeSceneClock } from "./useRuntimeSceneClock";

/*
 * Debug's rewind as the session composable shows it (docs/DEBUGGER.md "Rewind"): its owner (`rewindOwner.ts`), the hold
 * it reports to the Playroom's producers, and the states it shows.
 */

export type RewindView = "inspected" | "pinned";

/** What the rewind needs from the Playroom's session composable. */
interface SessionRewindHost {
  readonly session: Readonly<Ref<PlayerSession | null>>;
  readonly generation: Readonly<Ref<number>>;
  /** Whether the live connection answers: neither lost nor given up. */
  readonly connected: () => boolean;
  readonly isDisposed: () => boolean;
  readonly showSession: (next: PlayerSession, options: { readonly rewindView: RewindView }) => void;
  /** Publishes a newer publication of the shown session, as its own work's show (`publishOwned`). */
  readonly publishOwned: (next: PlayerSession) => void;
  /** The activation token now (`nextEpoch`). */
  readonly epoch: () => number;
  /** Gives the live session shown again what the hold kept from it: Debug's random control and setting. */
  readonly resumeLive: (live: PlayerSession) => void;
  readonly seeks: RewindSeeks;
  /** The scene clock, read when used. */
  readonly clock: () => ReturnType<typeof useRuntimeSceneClock>;
  /** The prepared Start or Continue, read when used. */
  readonly activation: () => Readonly<Ref<unknown>>;
  /** Whether saved data is being imported, cleared, or a session begins; read when used. */
  readonly importing: () => Readonly<Ref<boolean>>;
  readonly clearing: () => Readonly<Ref<boolean>>;
  readonly beginning: () => Readonly<Ref<boolean>>;
  /** Debug storage edits under way, read when used. */
  readonly editsInFlight: () => Readonly<Ref<number>>;
  /** Whether a keep of the session runs now, whose writes would go on through a hold; read when used. */
  readonly keeping: () => boolean;
  /** Asks for a keep of the session and waits for it, stored or not; read when used. */
  readonly keep: () => Promise<boolean>;
  /** Media load reports queued for the session, read when used. */
  readonly mediaReports: () => number;
  /** Whether the shown session is at a Debug statement stop, which Step or Run goes on from. */
  readonly atStop: () => boolean;
  readonly publishNotice: (notice: PlayerNotice) => void;
  /** Withdraws the Playroom's notice with `key`, if it shows. */
  readonly withdrawNotice: (key: string) => void;
}

export function useSessionRewind({
  session,
  generation,
  connected,
  isDisposed,
  showSession,
  publishOwned,
  epoch,
  resumeLive,
  seeks,
  clock,
  activation,
  importing,
  clearing,
  beginning,
  editsInFlight,
  keeping,
  keep,
  mediaReports,
  atStop,
  publishNotice,
  withdrawNotice,
}: SessionRewindHost) {
  let rewoundGeneration = -1;
  // Set while the rewind shows a session, which is no new session.
  let showing = false;
  function showRewound(next: PlayerSession, rewindView: RewindView) {
    // An unmounted Playroom publishes nothing.
    if (isDisposed()) return;
    showing = true;
    try {
      showSession(next, { rewindView });
    } finally {
      showing = false;
    }
    rewoundGeneration = generation.value;
  }
  // Debug's rewind over the Playroom's lifetime, which outlives each Debug scope: one deciding function
  // (`player/debug/rewind-lifecycle.ts`) and the owner that applies what it decides.
  const rewindOwner = createRewindOwner({
    shown: () => session.value,
    epoch,
    disposed: isDisposed,
    // The page's part of the closed list of a quiet session (84435 point 1); the owner adds the connection and the
    // shown session's state. A state the list does not name is not quiet. An armed timer before its deadline is quiet.
    ready: () =>
      connected() &&
      // No catch-up or observation of the clock, no Storage edit or keep between provider and answer, no media report
      // queued. That the session itself awaits no host is the owner's to read.
      clock().quiet() &&
      editsInFlight().value === 0 &&
      !keeping() &&
      mediaReports() === 0 &&
      // A statement stop waits for Step or Run, which the list does not name.
      !atStop() &&
      // No Start, Continue, preparation, import, Clear or room change.
      activation().value === null &&
      !importing().value &&
      !clearing().value &&
      !beginning().value,
    quiesce: () => clock().cancel(),
    observe: () => clock().observe(),
    keep,
    records: () => seeks.available(),
    witnessRow: (shown) => seeks.witnessRow(shown),
    seek: (row, pinned) => seeks.seek(row, pinned),
    endSeeks: () => seeks.end(),
    // A point shown answers an earlier refusal: its notice goes.
    showInspected: (inspected) => {
      withdrawNotice(playerNoticeKeys.rewindRefused);
      showRewound(inspected, "inspected");
    },
    // The hold still stands as the live session shows again: what it kept is applied in `resume`, once it ended.
    showPinned: (pinned) => showRewound(pinned, "pinned"),
    showLatest: (latest) => publishOwned(latest),
    rebase: () => clock().rebase(),
    resume: () => {
      if (session.value !== null) resumeLive(session.value);
    },
    refused: (reason) => publishNotice(playerNotices.rewindRefused(reason)),
  });
  // While the rewind holds the live session, nothing of it runs on its own and nothing takes input: the clock stands,
  // media hold their position, and services, saves and Debug's changes wait (`held`, and each producer's own check).
  const inspecting = rewindOwner.holds;
  /**
   * Debug's rewind ends what it holds when what it could show again is gone: a clear, an import, or the lost host, whose
   * live session shows again as it stood, stopped.
   */
  function retireRewind(by: "clear" | "import" | "loss") {
    if (by === "loss") rewindOwner.lost();
    else rewindOwner.revoked(by);
  }
  // Whether Debug's rewind restored an earlier state of the session, as the shown session's marks say; for its debug
  // export.
  const rewound = computed<DebugRewoundWhileDebugging | null>(
    () => session.value?.marks.rewoundWhileDebugging ?? null,
  );
  /** Readies the session for input: none while the rewind holds it, nor to a state it shows. */
  function prepareInput(): true | Promise<boolean> {
    return inspecting.value ? Promise.resolve(false) : true;
  }

  return {
    rewindOwner,
    inspecting,
    retireRewind,
    rewound,
    prepareInput,
    /** Ends what the rewind holds, showing nothing of it: the caller shows what comes next. */
    revoke: (by: RewindRevocation) => rewindOwner.revoked(by),
    /** The generation of the last session the rewind showed, which does not end anew. */
    rewoundGeneration: () => rewoundGeneration,
    /** Follows each shown publication, and ends with the Playroom; at their place in the setup. */
    followSessions() {
      watch(session, (next) => showing || rewindOwner.follow(next), { flush: "sync" });
      tryOnScopeDispose(() => rewindOwner.disposal());
    },
  };
}
