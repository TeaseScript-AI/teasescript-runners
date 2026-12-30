import { computed, effectScope, ref, shallowRef, watch, type EffectScope } from "vue";
import { tryOnScopeDispose } from "@vueuse/core";
import { debugCountdownText } from "../../../presentation/presentation.js";
import {
  playerRuntimeDebugCountdown,
  playerRuntimeTranscriptEventSequence,
} from "../../../runtime/runtime-view.js";
import { useDebugLog, type DebugLog } from "./useDebugLog";
import { logMissingNames } from "./missingNames";
import { useDebugRandom, type DebugRandom } from "./random/useDebugRandom";
import { useDebugRewind, type DebugRewind } from "./history/useDebugRewind";
import { useDevelopmentTime, type DevelopmentTime } from "./useDevelopmentTime";
import { useDebugSteps, type DebugSteps } from "./useDebugSteps";
import type { PlayerSessionHost } from "../session/usePlayerSession";

/**
 * The Playroom's Debug feature (DEBUGGER.md "Playroom Debug"). Settings' **Debug menu** switch offers the Debug panel,
 * on at the start with `initial.menu` or in the debug room, where the page offers Debug (`debugOffered`). The Debug log
 * lives while the menu is on; time controls and countdowns only while the panel's **Debug** switch is on too.
 */
export function usePlayerDebug(
  player: PlayerSessionHost,
  initial: { readonly menu: boolean; readonly autoSkip: boolean },
) {
  // On a page that offers no Debug (`debugOffered`), the menu stays off whatever turns it on.
  const shown = ref(
    player.debugOffered && (initial.menu || player.rooms.current.value === "debug"),
  );
  const menu = computed({
    get: () => shown.value,
    set: (on: boolean) => {
      if (player.debugOffered) shown.value = on;
    },
  });
  const active = ref(true);
  watch(
    menu,
    (on) => {
      if (on) active.value = true;
    },
    { flush: "sync" },
  );

  const log = shallowRef<DebugLog | null>(null);
  const time = shallowRef<DevelopmentTime | null>(null);
  const steps = shallowRef<DebugSteps | null>(null);
  const random = shallowRef<DebugRandom | null>(null);
  const rewind = shallowRef<DebugRewind | null>(null);
  let logScope: EffectScope | null = null;
  let timeScope: EffectScope | null = null;
  let rewindScope: EffectScope | null = null;
  // Only the first enablement takes the host's initial auto-skip.
  let autoSkip = initial.autoSkip;

  watch(
    menu,
    (on) => {
      logScope?.stop();
      logScope = on ? effectScope(true) : null;
      log.value =
        logScope?.run(() => {
          const lines = useDebugLog();
          logMissingNames(player.session, lines.add);
          return lines;
        }) ?? null;
    },
    { immediate: true, flush: "sync" },
  );
  watch(
    () => menu.value && active.value,
    (enabled) => {
      timeScope?.stop();
      timeScope = enabled ? effectScope(true) : null;
      time.value =
        timeScope?.run(() =>
          useDevelopmentTime(player, { autoSkip }, (text) => log.value?.add(text)),
        ) ?? null;
      steps.value = timeScope?.run(() => useDebugSteps(player)) ?? null;
      const shownSteps = steps.value;
      random.value =
        timeScope?.run(() => useDebugRandom(player, () => shownSteps?.formLoaded.value === true)) ??
        null;
      // Its end, Debug off, returns to the live session before the script reads `debugMode` again. A hold's bar stays
      // until its release committed (DEBUGGER.md "Rewind").
      const ending = rewindScope;
      const held = rewind.value;
      rewindScope = enabled ? effectScope(true) : null;
      const releasing =
        !enabled && ending !== null && held !== null && player.rewind.inspecting.value;
      if (releasing) {
        held.endWithDebugOff();
        void player.rewind.owner.ended().then(() => {
          ending.stop();
          if (rewind.value === held) rewind.value = null;
        });
      } else {
        ending?.stop();
        rewind.value = rewindScope?.run(() => useDebugRewind(player)) ?? null;
      }
      if (enabled) autoSkip = false;
      // The script reads it as `debugMode`; for a script with storage, on in the normal room goes on in the debug room
      // (DEBUGGER.md "Debug room").
      player.setDebugMode(enabled);
    },
    { immediate: true, flush: "sync" },
  );
  tryOnScopeDispose(() => {
    rewind.value?.endWithPlayer();
    rewindScope?.stop();
    timeScope?.stop();
    logScope?.stop();
  });

  /** The panel's tab, kept while the panel is closed. */
  const tab = ref("now");
  const explained = shallowRef<PlayerDebugExplained | null>(null);
  let requests = 0;
  /** Whether a message offers Explain values: Debug traces and the entry came from a runtime event. */
  function offers(entryId: string): boolean {
    return player.debugTracing.value && playerRuntimeTranscriptEventSequence(entryId) !== null;
  }
  /**
   * Selects a message for the Variables tab and shows that tab; `false` if the message does not offer it. The selection
   * holds the host's trace and epoch now, which it asks for: it shows once the host answered.
   */
  function explain(entryId: string): boolean {
    const sequence = playerRuntimeTranscriptEventSequence(entryId);
    if (!player.debugTracing.value || sequence === null) return false;
    const request = ++requests;
    tab.value = "variables";
    void player
      .debugView({ messages: null, selected: null, variables: null, image: false, trees: {} })
      .then((view) => {
        if (request !== requests || view === null || view.traceId === null || view.status === null)
          return;
        explained.value = Object.freeze({
          traceId: view.traceId,
          epoch: view.status.epoch,
          sequence,
          entryId,
          request,
        });
      });
    return true;
  }

  const countdown = computed(() => {
    const session = player.session.value;
    if (time.value === null || session === null || player.activation.value !== null) return null;
    return playerRuntimeDebugCountdown(session);
  });
  player.refreshSceneTimeWhile(() => countdown.value !== null);
  // The estimate may lag a just-published session until its next refresh; scene time never runs backwards.
  const countdownText = computed(() => {
    const session = player.session.value;
    return countdown.value === null || session === null
      ? null
      : debugCountdownText(
          countdown.value,
          Math.max(session.state.observedSessionTimeMs, player.sceneTimeMs.value),
        );
  });

  return {
    /** Settings' Debug menu switch: whether the Debug panel is offered. */
    menu,
    /** The panel's Debug switch: whether the Debug features run while the menu is on. */
    active,
    /** Whether Debug is on: the menu and the panel's Debug switch, which the script reads as `debugMode`. */
    on: computed(() => menu.value && active.value),
    /** The Debug log while the menu is on, else `null`. */
    log: computed(() => log.value),
    /** Time controls while the Debug features run, else `null`. */
    time: computed(() => time.value),
    steps: computed(() => steps.value),
    /** Debug's rewind while the Debug features run, else `null`. */
    rewind: computed(() => rewind.value),
    /** Random draws while the Debug features run, else `null`. */
    random: computed(() => random.value),
    /** The Debug countdown line for the current foreground wait while the Debug features run, else `null`. */
    countdownText,
    tab,
    /** The message Explain values selected last, or `null`; see `PlayerDebugExplained`. */
    explained,
    offers,
    explain,
  };
}

/** A message Explain values selected, valid only while the host's trace is `traceId` and still in `epoch`. */
export interface PlayerDebugExplained {
  readonly traceId: number;
  readonly epoch: number;
  /** The event sequence of the `say` event that created it. */
  readonly sequence: number;
  /** Its transcript entry ID. */
  readonly entryId: string;
  /** Counts selections, so that selecting the same message again shows it again. */
  readonly request: number;
}
