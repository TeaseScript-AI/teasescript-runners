<script setup lang="ts">
import { computed, inject, shallowRef, useTemplateRef, watch } from "vue";
import { useElementSize, usePreferredReducedMotion } from "@vueuse/core";
import type { PlayerTimerKind, PlayerTimerPresentation } from "../../../presentation/model.js";
import { formatTimer, timerProgressRatio } from "../../../presentation/presentation.js";
import { sceneTimeRefresh } from "../session/useRuntimeSceneClock.js";

const props = defineProps<{
  timer: PlayerTimerPresentation;
  kind: Exclude<PlayerTimerKind, "hidden">;
  label: string | null;
  /** The timer's latest entry by its id, read here so that a tick re-renders this display alone. */
  live?: ((id: string) => PlayerTimerPresentation | undefined) | undefined;
}>();
const timer = computed(() => props.live?.(props.timer.id) ?? props.timer);

const RING_RADIUS = 45;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;
const STEPS_PER_SECOND = 30;
// The ring's box, not its SVG: an SVG is measured with its transforms, such as the scale a timer enters with.
const ring = useTemplateRef<HTMLSpanElement>("ring");
const { width: ringWidth } = useElementSize(ring);
// A step of the ring: the time its travel takes per CSS pixel at its drawn size, within 30 a second, which looks as
// smooth as more, and one a second (#7145, #7278); before its first layout, 30 a second, so that its first frame of its
// own draws that frame's place and not the place it arrived with.
const stepMs = computed(() => {
  const travelPx = (RING_CIRCUMFERENCE / 100) * ringWidth.value;
  const perPixelMs = travelPx > 0 ? (timer.value.totalSeconds * 1000) / travelPx : 0;
  return Math.min(1000, Math.max(1000 / STEPS_PER_SECOND, perPixelMs));
});
const reducedMotion = usePreferredReducedMotion();
const stepsOnFrames = () => props.kind === "visible" && reducedMotion.value !== "reduce";
// What the display asks the clock for, while its timer runs (#7512): each step of its ring; for a once-a-second ring,
// the scene instant its second changes, from its deadline; with reduced motion, the clock's own cadence. A mystery
// timer shows no time, and a runtime entry with no deadline stands still: neither asks. A fixture's entry, which may
// carry no deadline, moves by its prop.
const refresh = inject(sceneTimeRefresh, null);
let ownFrame: ReturnType<NonNullable<typeof refresh>> | null = null;
const runs = () =>
  props.kind === "visible" &&
  typeof timer.value.deadlineMs === "number" &&
  timer.value.remainingSeconds > 0;
const sampleCadence = () => {
  const { deadlineMs, remainingSeconds } = timer.value;
  if (!stepsOnFrames() || typeof deadlineMs !== "number") return null;
  if (stepMs.value < 1000) return stepMs.value;
  return { atSceneMs: deadlineMs - (Math.ceil(remainingSeconds) - 1) * 1000 };
};
ownFrame = refresh?.(runs, sampleCadence) ?? null;
// The ring and the digits show one place (#7278): it moves at the frames the clock samples for the ring, to that frame's
// place, never back; for a once-a-second ring, when the second changes. A change a step off the time between the
// estimates (a jump) shows at once. Without the clock (the preview's fixtures), with reduced motion, or while the clock
// samples nothing for it (its time stands still), each update shows, the one it stopped at included.
const shown = shallowRef<{ remainingSeconds: number; frameMs: number | null; atMs: number } | null>(
  null,
);
watch(
  [timer, () => ownFrame?.value ?? null, () => ownFrame?.asks.value ?? false],
  ([{ remainingSeconds }, frameMs]) => {
    const last = shown.value;
    const step = stepMs.value / 1000;
    const atMs = ownFrame?.estimateAtMs() ?? 0;
    let moves: boolean;
    let place = remainingSeconds;
    if (
      ownFrame === null ||
      !ownFrame.asks.value ||
      !stepsOnFrames() ||
      last === null ||
      remainingSeconds <= 0
    )
      moves = true;
    else if (step >= 1) moves = Math.ceil(remainingSeconds) !== Math.ceil(last.remainingSeconds);
    else {
      const change = last.remainingSeconds - remainingSeconds;
      const jumped = Math.abs(change - (atMs - last.atMs) / 1000) >= step;
      moves =
        (frameMs !== null && frameMs !== last.frameMs) || (jumped && Math.abs(change) >= step);
      if (!jumped) place = Math.min(remainingSeconds, last.remainingSeconds);
    }
    if (moves) shown.value = { remainingSeconds: place, frameMs, atMs };
  },
  { immediate: true },
);
const shownRemaining = computed(() => shown.value?.remainingSeconds ?? timer.value.totalSeconds);
// A countdown shows the started second, so it reads 0:00 only once the timer has run out.
const shownSecond = computed(() => Math.ceil(shownRemaining.value));
const elapsed = computed(() => {
  if (props.kind === "mystery") return 0.22;
  return timerProgressRatio(shownRemaining.value, timer.value.totalSeconds);
});
const dasharray = computed(() => `${RING_CIRCUMFERENCE * elapsed.value} ${RING_CIRCUMFERENCE}`);
const displayedTime = computed(() =>
  props.kind === "mystery" ? "?" : formatTimer(shownSecond.value),
);
const longTime = computed(() => {
  const { length } = displayedTime.value;
  if (length <= "9:59".length) return undefined;
  return length <= "59:59".length ? "minutes" : "hours";
});
const accessibleName = computed(() => {
  const subject = props.label ?? "Timer";
  return props.kind === "mystery"
    ? `${subject}, remaining time hidden`
    : `${subject}, ${displayedTime.value} remaining`;
});
</script>

<template>
  <div
    class="timer-display"
    :data-kind="kind"
    :data-long-time="longTime"
    :style="{ '--timer-characters': displayedTime.length }"
    role="timer"
    :aria-label="accessibleName"
  >
    <span ref="ring" class="timer-ring" aria-hidden="true">
      <svg class="timer-ring-svg" viewBox="0 0 100 100">
        <circle class="timer-track" cx="50" cy="50" :r="RING_RADIUS" />
        <g class="timer-rotor">
          <circle
            class="timer-arc"
            cx="50"
            cy="50"
            :r="RING_RADIUS"
            :stroke-dasharray="dasharray"
          />
        </g>
      </svg>
    </span>
    <span class="timer-copy">
      <span class="timer-time">{{ displayedTime }}</span>
      <span v-if="label" class="timer-label">{{ label }}</span>
    </span>
  </div>
</template>

<style scoped>
.timer-display {
  --timer-size: var(--player-timer-size);
  --timer-foreground: var(--theme-overlay-text, oklch(100% 0 0));
  --timer-surface: var(--theme-overlay-surface, oklch(16.52% 0 0));
  --timer-accent: var(--theme-accent-solid, var(--package-accent));
  position: relative;
  display: grid;
  flex: 0 0 auto;
  inline-size: var(--timer-size);
  block-size: var(--timer-size);
  place-items: center;
  color: var(--timer-foreground);
  font-variant-numeric: tabular-nums;
  font-feature-settings: "tnum" 1;
}

.timer-display::before {
  position: absolute;
  /* One filter: the backdrop's blur. A feathered mask, reaching 3px past the timer's box, softens its edge, as the
     owner's prototype (B2, soft) does; the timer's pane leaves it that room (#7145, #7278). */
  inset: -3px;
  border-radius: 50%;
  background: radial-gradient(
    closest-side,
    color-mix(in oklab, var(--timer-surface) 44%, transparent) 0%,
    color-mix(in oklab, var(--timer-surface) 28%, transparent) 55%,
    color-mix(in oklab, var(--timer-surface) 14%, transparent) 88%,
    color-mix(in oklab, var(--timer-surface) 0%, transparent) 100%
  );
  backdrop-filter: blur(6px);
  mask-image: radial-gradient(closest-side, #000 86%, transparent 100%);
  content: "";
}

.timer-ring {
  position: absolute;
  inset: 3px;
}

.timer-ring-svg {
  display: block;
  inline-size: 100%;
  block-size: 100%;
  rotate: -90deg;
  overflow: visible;
}

.timer-track,
.timer-arc {
  fill: none;
  stroke-width: 2.4;
}

.timer-track {
  stroke: var(--theme-overlay-track, color-mix(in oklab, var(--timer-foreground) 56%, transparent));
}

.timer-arc {
  stroke: var(--timer-accent);
}

.timer-rotor {
  transform-origin: 50px 50px;
}

.timer-display[data-kind="mystery"] .timer-rotor {
  animation: timer-mystery-drift 14s linear infinite;
}

.timer-copy {
  position: relative;
  display: flex;
  min-inline-size: 0;
  flex-direction: column;
  align-items: center;
  gap: calc(var(--timer-size) * 0.045);
  padding-inline: calc(var(--timer-size) * 0.14);
}

.timer-time {
  color: var(
    --theme-overlay-text,
    color-mix(in oklab, var(--timer-foreground) 72%, var(--timer-accent))
  );
  font-size: calc(var(--timer-size) * 0.32);
  font-weight: 350;
  line-height: 1;
  letter-spacing: -0.025em;
  text-shadow: 0 1px 2px var(--theme-overlay-shadow, oklch(0% 0 0 / 48%));
}

/* From ten minutes up, the longer the time the smaller its digits are drawn, so that they stay inside the ring's track.
   A scale, which layout ignores: the time's box, which gives the name its lines and its place, keeps its size (#7253). */
.timer-display[data-long-time] .timer-time {
  scale: calc(3.6 / var(--timer-characters));
}

.timer-display[data-long-time="hours"] .timer-time {
  font-size: calc(var(--timer-size) * 0.23);
  scale: calc(5.2 / var(--timer-characters));
}

/* Towards the name, where the ring is wider: each line of it lifts the time. */
.timer-time:not(:last-child) {
  transform-origin: bottom;
}

.timer-label {
  max-inline-size: calc(var(--timer-size) * 0.74);
  color: var(--timer-foreground);
  overflow-wrap: anywhere;
  font-size: calc(var(--timer-size) * 0.1);
  font-weight: 500;
  line-height: 1.2;
  letter-spacing: 0.02em;
  text-align: center;
  text-shadow: 0 1px 2px var(--theme-overlay-shadow, oklch(0% 0 0 / 48%));
}

@keyframes timer-mystery-drift {
  to {
    transform: rotate(360deg);
  }
}

@media (prefers-reduced-motion: reduce) {
  .timer-display[data-kind="mystery"] .timer-rotor {
    animation: none;
  }
}
</style>
