import { ref, shallowRef } from "vue";
import {
  playerNoticeKeys,
  playerNotices,
  type PlayerNotices,
} from "../../../../presentation/notices.js";
import type { playerBuildIdentity } from "../../../../build-identity.js";
import type { WorkerLoss } from "./workerLoss.js";

/*
 * The restarts of a session after a lost engine (#5955; docs/ui/playroom-ui/START-RESUME-AND-END-A-SESSION.md "Session
 * end and failure"): one record per loss and per failed restart, made where it happens, from which the count, the
 * bell's two rows, the stop dialog and the rows' Details read (the stop record of #3143's design report, for losses).
 */

/** One loss of the engine, or one restart that failed, with its own facts. */
export interface LossRecord {
  readonly error: { readonly name: string; readonly message: string };
  /** The error's code where it has one, as a host's refusal does: what Details copies in place of its name. */
  readonly code: string | null;
  readonly facts: WorkerLoss | null;
  /** When it happened, by the wall clock. */
  readonly at: number;
  /**
   * `restarting` while the Playroom restarts by itself; then `restarted`, with the player's last answer kept or
   * `lostAction`; `stopped` where the loss stops at the dialog or the start page; `failed` for an attempt to restart
   * that failed, a record of its own.
   */
  outcome: "restarting" | "restarted" | "lostAction" | "failed" | "stopped";
}

/** `error`'s code, where it carries one as a string. */
export const errorCode = (error: unknown): string | null =>
  error instanceof Error && "code" in error && typeof error.code === "string" ? error.code : null;

/** Each outcome in the player's words, in what Details shows and copies. */
const restartOutcomes: Readonly<Record<LossRecord["outcome"], string>> = {
  restarting: "Restarting",
  restarted: "Restarted",
  lostAction: "Restarted, last action not saved",
  failed: "Could not restart",
  stopped: "Stopped",
};

const restartedRecord = (record: LossRecord) =>
  record.outcome === "restarted" || record.outcome === "lostAction";

/** When `record` happened, as Details shows and copies it: one zoned time. */
const restartTime = (record: LossRecord): string => new Date(record.at).toISOString();

/**
 * What Details shows and copies of `log` (owner, 92576 on #6078): how often the Playroom restarted, the build, and each
 * loss's time, outcome, error code or name, whole message and place in the Tease.
 */
export function restartReport(
  log: readonly LossRecord[],
  build: typeof playerBuildIdentity,
): string {
  const version = [
    build.appVersion,
    build.commit === null ? null : `${build.commit.slice(0, 12)}${build.dirty === true ? "+" : ""}`,
    build.mode === null ? null : `(${build.mode})`,
  ].filter((part) => part !== null);
  return [
    `Playroom restarts: ${log.filter(restartedRecord).length}`,
    `Build: ${version.length === 0 ? "unknown" : version.join(" ")}`,
    // Each loss is a paragraph of its own: a blank line before it.
    ...log.flatMap((record) => [
      "",
      `${restartTime(record)}  ${restartOutcomes[record.outcome]}  ${record.code ?? record.error.name}: ${record.error.message}${record.facts?.place ? ` (${record.facts.place.path}, line ${record.facts.place.line})` : ""}`,
    ]),
  ].join("\n");
}

/**
 * The restarts of the session that continues, the rows that tell of them in the Playroom's `notices`, and the log of
 * every loss while the page is open, which the rows' Details show.
 */
export function useRestarts(notices: () => PlayerNotices) {
  let records: LossRecord[] = [];
  // The latest loss of the session that continues, until a Continue shows it again: the Playroom's own or the player's.
  let pending: LossRecord | null = null;
  // Whether `pending`'s loss lost the player's last action, once its first restore decided it.
  let pendingLostAction: boolean | null = null;
  // How many events the lost runs had published, at most: the session moved on once it published more.
  let frontier: number | null = null;
  const log = shallowRef<readonly LossRecord[]>([]);
  const detailsOpen = ref(false);
  const showDetails = () => (detailsOpen.value = true);
  // A record's outcome changes in place: the log is given anew, so that what reads it follows.
  const changed = () => (log.value = [...log.value]);
  function add(record: LossRecord) {
    records.push(record);
    pending = record;
    pendingLostAction = null;
    log.value = [...log.value, record];
  }

  /**
   * The bell's rows after `record`'s restart (the owner's texts, 86819 on #5955): a restart that lost the last action
   * has its own row, which a later restart that kept it leaves (one that lost it too publishes the row anew); the
   * counting row counts every restart, but does not show while the only one it would count is the one the lost-action
   * row tells of.
   */
  function publish(record: LossRecord) {
    const counted = records.filter(restartedRecord).length;
    if (record.outcome === "lostAction")
      notices().publish(playerNotices.restartLostAction(showDetails));
    if (record.outcome === "restarted" || counted > 1)
      notices().publish(playerNotices.restarted(counted, showDetails));
  }

  return {
    log,
    detailsOpen,
    /**
     * Whether the loss of a run that published `events` events restarts by itself: the session's first loss, or one
     * after it published beyond what every earlier lost run had (#5955, 89239). Time alone is no such progress, nor a
     * line said again after a restart.
     */
    restartsBySelf: (events: number): boolean => frontier === null || events > frontier,
    /** Records `record`, a loss of a run that published `events` events, which restarts by itself or stops. */
    lost(record: LossRecord, events: number) {
      frontier = Math.max(frontier ?? 0, events);
      add(record);
    },
    /** `record`'s restart showed no session: it found no save to continue from, or gave way to the start page. */
    stopped(record: LossRecord) {
      record.outcome = "stopped";
      changed();
    },
    /**
     * An attempt to restart failed, `failure` saying why: a record of its own, which the session's latest loss stays
     * before; the Playroom's own attempt after `restart`'s loss leaves that loss stopped at the dialog.
     */
    attemptFailed(restart: LossRecord | null, failure: LossRecord) {
      if (restart !== null) restart.outcome = "stopped";
      log.value = [...log.value, failure];
    },
    /**
     * A Continue restores the session after its latest loss, from the lost run's record: whether the player's last
     * action was lost, decided at the first restore after that loss, before a failed attempt's restore went on from the
     * same record.
     */
    restoring(lostAction: boolean) {
      if (pending !== null) pendingLostAction ??= lostAction;
    },
    /**
     * A Continue showed the session again after its latest loss, the Playroom's own or the player's; nothing without a
     * loss before it.
     */
    restarted() {
      const record = pending;
      if (record === null) return;
      pending = null;
      record.outcome = pendingLostAction === true ? "lostAction" : "restarted";
      pendingLostAction = null;
      changed();
      publish(record);
    },
    /** Whether the session restarted after a loss before. */
    hasRestarted: (): boolean => records.some(restartedRecord),
    /** The session ended, or another began: its restarts and their rows go; the page's log stays. */
    end() {
      records = [];
      pending = null;
      pendingLostAction = null;
      frontier = null;
      notices().dismiss(playerNoticeKeys.restarted);
      notices().dismiss(playerNoticeKeys.restartLostAction);
    },
  };
}
