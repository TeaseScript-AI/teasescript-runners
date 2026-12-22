import { computed, ref, watch } from "vue";
import { tryOnScopeDispose } from "@vueuse/core";
import type { PlayerCriticalState } from "../../../engine-bridge/session-protocol.js";
import type { SessionOp } from "../../../engine-bridge/op-catalogue.js";
import { bridgeOf, type RequestOrigin } from "../../../runtime/player-bridge.js";
import {
  activePlayerRuntimeInteraction,
  nextPlayerRuntimeEventMs,
  playerRuntimeAwaitsHost,
  playerRuntimeMedia,
  playerRuntimeUrlRequest,
  type PlayerSession,
} from "../../../runtime/runtime-view.js";
import type { PlayerSessionHost, SessionWrite } from "../session/usePlayerSession";
import { linkSettled } from "../session/runtime-input";
import type { SectionWork } from "../session/useRuntimeSceneClock";

// How long one task may observe events of a jump before it yields to input and rendering.
const JUMP_TASK_MS = 10;

/**
 * By section work, the ops another section may send on a jump's session while the jump goes on, with the origin an
 * input's or a service's op is sent under (#6573): the host's own answers it waits for, a draw settled by itself or
 * picked, load reports, and its own steps. Every other op or origin ends it: the creator's input, a lock answer the
 * creator gave, Step and Run, and what a resolved draw sends again for the creator (`sendOwed`).
 */
const GOES_ON: Readonly<
  Record<SectionWork, readonly (SessionOp | `${SessionOp} ${RequestOrigin}`)[]>
> = {
  inputAnswer: [],
  permanentPress: [],
  drawResolve: ["resolveDraw"],
  drawSettle: ["resolveDraw"],
  storageWriteDone: ["completeStorageWrite automatic"],
  service: ["answerCapture automatic", "answerFileStore automatic", "answerLock automatic"],
  mediaLoad: ["reportMediaLoad"],
  mediaLoadObserved: ["reportMediaLoad"],
  developmentJump: ["stepTime"],
  inputDraft: [],
  storageEdit: [],
  statementTransition: [],
};
const goesOnAfter = ({ work, op, origin }: SessionWrite) =>
  GOES_ON[work].includes(origin === null ? op : `${op} ${origin}`);

/**
 * One step of an Auto-skip task toward `targetMs` (the `stepTime` op): the session after it, or `current` itself when
 * time did not move, as at the target or while the session waits for the host. Nothing is shown until the task
 * publishes.
 */
async function stepTo(current: PlayerSession, targetMs: number): Promise<PlayerSession> {
  const bridge = bridgeOf(current);
  const { moved } = await bridge.request(current, "stepTime", { targetMs });
  return moved ? (bridge.latest(current) ?? current) : current;
}

/** Steps to `targetMs` until time stops moving there: `advancePlayerRuntimeTime` over the bridge. */
async function advanceTo(current: PlayerSession, targetMs: number): Promise<PlayerSession> {
  for (
    let next = await stepTo(current, targetMs);
    next !== current;
    next = await stepTo(next, targetMs)
  )
    current = next;
  return current;
}

/**
 * Development time controls (#615). Skip advances scene time to the next timed event, and +10 s or +1 min advance it by
 * that amount while the session runs, also during waits and pacing. Auto-skip skips event after event while no input is
 * pending; the player's think time stays real time. Every jump is made of ordinary observations of the session (the
 * `stepTime` op), and `log` receives a line for it ("⏩ 30 s skipped").
 */
export function useDevelopmentTime(
  player: PlayerSessionHost,
  initial: { readonly autoSkip: boolean },
  log: (text: string) => void,
) {
  const autoSkip = ref(initial.autoSkip);
  const jumping = ref(false);

  const state = computed(() => player.session.value?.state ?? null);
  // A session that a Playroom error stopped takes no time any more, one at a statement stop none until Step or Run, and
  // one Debug's rewind holds none until it is released.
  const atStop = player.statementSteps.atStop;
  // The last Auto-skip task, which a jump lets finish before its first batch.
  let skipping: Promise<void> | null = null;
  const canSkip = computed(
    () =>
      !jumping.value &&
      !player.stopped.value &&
      !atStop.value &&
      !player.rewind.inspecting.value &&
      state.value !== null &&
      skippable(state.value),
  );
  // A session that ended has no scene time left to advance.
  const canAdvance = computed(
    () =>
      !jumping.value &&
      !player.stopped.value &&
      !atStop.value &&
      !player.rewind.inspecting.value &&
      state.value !== null &&
      state.value.status !== "halted" &&
      state.value.status !== "failed",
  );
  // A state Debug's rewind restored is inspected until input adopts it; auto-skip waits for that.
  const autoSkipDue = computed(
    () =>
      canSkip.value &&
      autoSkip.value &&
      !player.rewind.inspecting.value &&
      autoSkippable(state.value!),
  );

  function record(skippedMs: number) {
    if (skippedMs > 0) log(`⏩ ${durationText(skippedMs)} skipped`);
  }

  // Each publication, and the session stopping, wakes a jump that waits for the host to check again (`answered`).
  let wake: (() => void) | null = null;
  let disposed = false;
  watch([player.session, player.stopped], () => {
    wake?.();
    wake = null;
  });

  async function jump(target: (session: PlayerSession) => number | null) {
    jumping.value = true;
    const generation = player.generation.value;
    // This jump's hold on the clock, which only it releases.
    const token = Symbol("jump");
    // Set once another section wrote what ends the jump (`goesOnAfter`), which wakes a wait too.
    let interrupted = false;
    const stopListening = player.onSessionWrite((write) => {
      if (goesOnAfter(write)) return;
      interrupted = true;
      wake?.();
    });
    const live = () =>
      !disposed && !interrupted && !player.stopped.value && player.generation.value === generation;
    /**
     * Waits, outside the session's queue and with the clock running, until the latest publication waits for no host
     * answer (a save, delete, photo or draw); `false` once the jump cannot go on. Any other publication is no answer.
     */
    const answered = async () => {
      for (;;) {
        const woken = new Promise<void>((resolve) => (wake = resolve));
        const shown = player.session.value;
        if (!live() || shown === null) return false;
        const { state } = bridgeOf(shown).latest(shown) ?? shown;
        if (state.randomDraw === null && !playerRuntimeAwaitsHost(state)) return true;
        await woken;
      }
    };
    try {
      // Skipping is input to a state Debug's rewind restored: it adopts the state first.
      if (!(await player.prepareInput()) || !live()) return;
      await skipping;
      // Time that really elapsed is observed first, with the media progress actually played; a stopped session gives
      // nothing to jump. The jump's own observation, not the clock's policy (`before`): it needs the observed session.
      if ((await player.observe()) === null || !live()) return;
      // Taken once, at the first batch's turn: what the queue held before it, as the keep's observation, is in it.
      let targetMs: number | null | undefined;
      // What the jump's own batches advanced; real time no observation took while it waited for the host is in the next
      // batch's (#6609).
      let skippedMs = 0;
      for (;;) {
        // One batch of steps in a section of its own, behind the work queued before it, each sent from the session's
        // latest publication at its turn after one decision on it: no other work comes between two of its steps (#6573).
        // `wait` for a host answer, `yield` once its task's time is up, else `end`, also at a refused or failed step.
        const outcome = await player.jumpSection(async (section, owned) => {
          let current = section.session;
          targetMs ??= target(current);
          const published = current;
          const until = performance.now() + JUMP_TASK_MS;
          // Steps toward `toMs` from the latest publication, each after one decision on it.
          const stepsTo = async (toMs: number): Promise<"yield" | "wait" | "end"> => {
            for (; ; current = section.session) {
              const { state } = current;
              if (!live() || !owned() || state.observedSessionTimeMs >= toMs) return "end";
              // A draw waits for its outcome, also where it carries a statement mark; a true Step pause ends the jump.
              if (state.randomDraw !== null) return "wait";
              if (current.facts.steps?.stop?.kind === "statement") return "end";
              if (playerRuntimeAwaitsHost(state)) return "wait";
              // A link the Playroom opens by itself ends the jump at its request until its one attempt's dispatch
              // ended, so what follows keeps its order (#6600); after that, the Playroom never opens it again. That
              // mark follows the input section's release: a jump queued right behind a blocked attempt still ends
              // at the link (#6635).
              const url = playerRuntimeUrlRequest(current);
              if (url !== null && url.atOnce && !linkSettled(current, url.actionId)) return "end";
              if (performance.now() >= until) return "yield";
              player.holdClockForJump(token, true);
              try {
                // A step that moved nothing, with nothing to wait for, ends the jump.
                if (!(await section.send("stepTime", { targetMs: toMs })).moved) return "end";
              } catch {
                return "end";
              }
            }
          };
          // No target, as Skip at a draw: the batch ends, showing what it holds.
          const result = targetMs === null ? "end" : await stepsTo(targetMs);
          skippedMs += current.state.observedSessionTimeMs - published.state.observedSessionTimeMs;
          // What the batch reached shows, and so does a draw it waits for that the shown session lacks (#6574).
          if (current !== player.session.value) player.publishJump(current);
          return result;
        });
        if (outcome !== "yield" && outcome !== "wait") break;
        if (outcome === "wait") {
          player.holdClockForJump(token, false);
          if (!(await answered())) break;
        } else await new Promise((resolve) => setTimeout(resolve, 0));
        if (!live()) break;
      }
      if (player.generation.value === generation) record(skippedMs);
    } finally {
      stopListening();
      player.holdClockForJump(token, false);
      jumping.value = false;
    }
  }

  async function skip() {
    if (canSkip.value)
      await jump((session) =>
        playerRuntimeAwaitsHost(session.state) ? null : nextPlayerRuntimeEventMs(session.state),
      );
  }
  // A jump that starts while the host answers a save, delete, or photo waits for that answer first.
  async function advanceBy(milliseconds: number) {
    if (canAdvance.value)
      await jump((session) => session.state.observedSessionTimeMs + milliseconds);
  }

  /** Skips events for one task, then publishes them as one jump. */
  async function autoSkipTask() {
    const generation = player.generation.value;
    // Its own observation, as a jump's.
    const start = await player.observe();
    if (start === null || disposed || player.generation.value !== generation) return;
    if (!autoSkippable(start.state)) return;
    let current = start;
    const until = performance.now() + JUMP_TASK_MS;
    try {
      do {
        current = await advanceTo(current, nextPlayerRuntimeEventMs(current.state)!);
      } while (
        performance.now() < until &&
        current.facts.steps?.stop?.kind !== "statement" &&
        autoSkippable(current.state)
      );
    } catch {
      // Refused or failed: the task publishes what it reached.
    }
    if (disposed || player.generation.value !== generation || player.stopped.value) return;
    player.publishJump(current);
    record(current.state.observedSessionTimeMs - start.state.observedSessionTimeMs);
  }
  let scheduled: ReturnType<typeof setTimeout> | undefined;
  watch(
    [player.session, autoSkipDue],
    () => {
      if (scheduled !== undefined || !autoSkipDue.value) return;
      scheduled = setTimeout(() => {
        scheduled = undefined;
        if (autoSkipDue.value) skipping = autoSkipTask();
      }, 0);
    },
    { immediate: true },
  );
  tryOnScopeDispose(() => {
    disposed = true;
    clearTimeout(scheduled);
    wake?.();
  });

  return { autoSkip, canSkip, canAdvance, skip, advanceBy };
}

export type DevelopmentTime = ReturnType<typeof useDevelopmentTime>;

function skippable(state: PlayerCriticalState): boolean {
  return !playerRuntimeAwaitsHost(state) && nextPlayerRuntimeEventMs(state) !== null;
}

/** Auto-skip leaves input to the player and does not run ahead of a load result, which decides what happens next. */
function autoSkippable(state: PlayerCriticalState): boolean {
  return (
    skippable(state) &&
    activePlayerRuntimeInteraction(state) === null &&
    playerRuntimeMedia(state).media.every((media) => media.loaded)
  );
}

/** A skipped duration as the panel shows it: `250 ms`, `2.5 s`, `30 s`, `1 min 30 s`. */
function durationText(milliseconds: number): string {
  if (milliseconds < 1000) return `${Math.round(milliseconds)} ms`;
  if (milliseconds < 10_000) return `${Math.round(milliseconds / 100) / 10} s`;
  const seconds = Math.round(milliseconds / 1000);
  const parts: Array<readonly [number, string]> = [
    [Math.floor(seconds / 3600), "h"],
    [Math.floor(seconds / 60) % 60, "min"],
    [seconds % 60, "s"],
  ];
  return parts
    .filter(([value]) => value > 0)
    .map(([value, unit]) => `${value} ${unit}`)
    .join(" ");
}
