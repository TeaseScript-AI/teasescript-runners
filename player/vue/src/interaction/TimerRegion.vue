<script setup lang="ts">
import ScrollArea from "@/components/ui/scroll-area/ScrollArea.vue";
import type { PlayerTimerPresentation } from "../../../presentation/model.js";
import TimerDisplay from "./TimerDisplay.vue";

// Every entry is presented; hidden timers have no entry, and each timer carries its own kind. With `live`, each display
// reads its timer's latest entry itself, so `timers` need change only when the set does.
const props = defineProps<{
  timers: readonly PlayerTimerPresentation[];
  live?: (id: string) => PlayerTimerPresentation | undefined;
}>();

function timerLabel(timer: PlayerTimerPresentation, index: number): string | null {
  if (timer.name?.trim()) return timer.name;
  return props.timers.length > 1 ? `Timer ${index + 1}` : null;
}
</script>

<template>
  <ScrollArea
    v-if="timers.length"
    class="timer-pane"
    viewport-class="overscroll-y-contain"
    stop-only-while-scrolling
    :viewport-attrs="{ role: 'group', 'aria-label': 'Timers' }"
  >
    <TransitionGroup name="stage-timer" tag="div" class="timer-region">
      <TimerDisplay
        v-for="(timer, index) in timers"
        :key="timer.id"
        :timer="timer"
        :live="live"
        :kind="timer.kind"
        :label="timerLabel(timer, index)"
      />
    </TransitionGroup>
  </ScrollArea>
</template>

<style scoped>
.timer-pane {
  /* 3px of room on each side for the timer's feathered edge, with the timers where they were (#7278). */
  flex-shrink: 0;
  inline-size: calc(var(--player-timer-size) + 6px);
  margin: -3px auto;
}

.timer-region {
  display: flex;
  max-block-size: 100%;
  min-block-size: 0;
  flex-direction: column;
  align-items: center;
  gap: 1rem;
  padding: 3px;
}

.stage-timer-enter-active,
.stage-timer-leave-active {
  transition:
    opacity 260ms ease,
    scale 260ms ease;
}

.stage-timer-enter-from,
.stage-timer-leave-to {
  opacity: 0;
  scale: 0.96;
}

@media (prefers-reduced-motion: reduce) {
  .stage-timer-enter-active,
  .stage-timer-leave-active {
    transition: opacity 160ms linear;
  }
  .stage-timer-enter-from,
  .stage-timer-leave-to {
    scale: 1;
  }
}
</style>
