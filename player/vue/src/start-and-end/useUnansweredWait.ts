import { computed, onScopeDispose, ref, shallowRef, watch } from "vue";
import type { BridgeClient, UnansweredRequest } from "../../../engine-bridge/client.js";

/*
 * How long the engine's Worker has not answered (docs/ui/playroom-ui/START-RESUME-AND-END-A-SESSION.md "Session end and failure"): the time
 * since it last answered, while the oldest request it has not answered runs a Tease's code. The wait dialog
 * (`SessionWaitDialog.vue`) opens once that time reaches its threshold.
 */

/** The page's clock as the wait reads it; the tests give a fake one. */
export interface WaitClock {
  now(): number;
  /** Calls `tick` every `ms` until the returned function is called. */
  every(ms: number, tick: () => void): () => void;
  /** Whether the page is shown. */
  shown(): boolean;
  /** How many times the page's visibility changed so far. */
  visibilityChanges(): number;
}

let visibilityChanges = 0;
let countingVisibility = false;

const browserClock: WaitClock = {
  now: () => performance.now(),
  every(ms, tick) {
    const id = setInterval(tick, ms);
    return () => clearInterval(id);
  },
  shown: () => document.visibilityState === "visible",
  visibilityChanges() {
    if (!countingVisibility) {
      countingVisibility = true;
      document.addEventListener("visibilitychange", () => (visibilityChanges += 1));
    }
    return visibilityChanges;
  },
};

/** The waiting time before the dialog first opens, and the time more after each Keep waiting. */
const FIRST_WAIT_MS = 5_000;
const MORE_WAIT_MS = 15_000;
const TICK_MS = 250;
// A tick adds at most this much, so a page the browser froze or a phone that slept adds no more when it wakes.
const MOST_PER_TICK_MS = 500;

/**
 * Whether `request` runs a Tease's code up to its next wait: a request of a session, or a Start. Requests of no session
 * (the Playroom preparing a Tease, a restore, Debug's rewind, reads and exports) run none.
 */
const runsTease = (request: UnansweredRequest) =>
  request.session !== null || request.op === "start";

/**
 * Debug's rewind's release, which waits for the live Worker's answers and the seeks' Worker's lease (DEBUGGER.md
 * "Rewind"): while it waits, every unanswered request of the live Worker counts, and else the lease's wait.
 */
export interface ReleaseWait {
  releasing(): boolean;
  lease(): UnansweredRequest | null;
}

/**
 * The wait of the Worker of `client()`, followed again whenever it returns another client, or of a rewind's `release`:
 * the request it waits for, how long it has waited, and whether the dialog is due.
 */
export function useUnansweredWait(
  client: () => BridgeClient | null,
  clock: WaitClock = browserClock,
  release: ReleaseWait | null = null,
) {
  /** The oldest unanswered request while it runs a Tease's code; `null` otherwise. */
  const request = shallowRef<UnansweredRequest | null>(null);
  /** How long the page was shown while `request` waited. */
  const waited = ref(0);
  const threshold = ref(FIRST_WAIT_MS);
  let stopTicks: (() => void) | null = null;
  // The Worker's oldest unanswered request.
  const posted = shallowRef<UnansweredRequest | null>(null);

  // A new oldest request starts the wait again: an answer to the one before it was the Worker answering.
  function follow(oldest: UnansweredRequest | null) {
    stopTicks?.();
    stopTicks = null;
    waited.value = 0;
    threshold.value = FIRST_WAIT_MS;
    request.value = oldest;
    if (request.value === null) return;
    let last = clock.now();
    let changes = clock.visibilityChanges();
    stopTicks = clock.every(TICK_MS, () => {
      const now = clock.now();
      const elapsed = Math.min(Math.max(now - last, 0), MOST_PER_TICK_MS);
      const seen = clock.visibilityChanges();
      // An interval the page's visibility changed in adds nothing: part of it may have been hidden.
      if (clock.shown() && seen === changes) waited.value += elapsed;
      last = now;
      changes = seen;
    });
  }
  watch(
    client,
    (current, _before, onCleanup) => {
      if (current === null) return void (posted.value = null);
      onCleanup(current.watchUnanswered((oldest) => (posted.value = oldest)));
    },
    { immediate: true },
  );
  watch(
    () => {
      const oldest = posted.value;
      const releasing = release?.releasing() === true;
      if (oldest !== null && (runsTease(oldest) || releasing)) return oldest;
      return releasing ? release!.lease() : null;
    },
    follow,
    { immediate: true, flush: "sync" },
  );
  onScopeDispose(() => stopTicks?.());

  return {
    request,
    waited,
    /** Whether the wait reached its threshold. */
    due: computed(() => request.value !== null && waited.value >= threshold.value),
    /** The player chose to keep waiting: the dialog is due again once this wait lasts `MORE_WAIT_MS` more. */
    keepWaiting() {
      threshold.value = waited.value + MORE_WAIT_MS;
    },
    /**
     * Runs `stop` only while `shown`, the request the dialog named, is still unanswered: an answer handled first already
     * ended the wait, and the Tease plays on. Returns whether it ran.
     */
    stopIfUnanswered(shown: UnansweredRequest | null, stop: () => void): boolean {
      if (shown === null || request.value !== shown) return false;
      stop();
      return true;
    },
  };
}
