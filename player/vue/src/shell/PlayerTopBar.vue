<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from "vue";
import { useResizeObserver } from "@vueuse/core";
import { Maximize, Minimize, Moon, Sun } from "@lucide/vue";
import { Button } from "@/components/ui/button";
import Tooltip from "@/components/ui/tooltip/Tooltip.vue";
import TooltipTrigger from "@/components/ui/tooltip/TooltipTrigger.vue";
import TooltipContent from "@/components/ui/tooltip/TooltipContent.vue";
import DebugRoomMark from "../debug/DebugRoomMark.vue";

defineEmits<{ toggleFullscreen: []; toggleThemeMode: [] }>();

const topBar = ref<HTMLElement | null>(null);
const revealed = ref(false);
const props = defineProps<{
  title: string;
  /** The script's author, shown after its title in quieter text; empty when unknown. */
  author: string;
  /** Whether the debug room is shown (DEBUGGER.md "Debug room"), which a bug before the title marks in its pill. */
  debugRoom?: boolean;
  /** Whether Debug is on, which fills the debug room's bug. */
  debugOn?: boolean;
  fullscreen: boolean;
  fullscreenSupported: boolean;
  fullscreenError: string;
  themeMode: "light" | "dark";
  option: "left" | "overlap";
}>();
let pointerInside = false;
let hideTimer: ReturnType<typeof setTimeout> | undefined;

function autoHideActive() {
  const shell = topBar.value?.closest("[data-player-vertical]");
  return (
    props.option === "overlap" &&
    shell?.getAttribute("data-player-vertical") === "constrained" &&
    shell.getAttribute("data-player-fullscreen") === "inactive"
  );
}

function cancelHide() {
  if (hideTimer) clearTimeout(hideTimer);
  hideTimer = undefined;
}

// A title cut off by the bar's width shows in full in the bar's tooltip, also on a tap; otherwise the pill is plain text.
const titleText = ref<HTMLElement | null>(null);
const truncated = ref(false);
const fullTitleOpen = ref(false);
const fullTitle = computed(() =>
  props.title && props.author
    ? `${props.title} by ${props.author}`
    : props.title || `by ${props.author}`,
);
// Below the bar width that hides the title visually, it stays plain text for assistive technology, never a control.
function measureTitle() {
  const text = titleText.value;
  const heading = text?.closest("h1");
  truncated.value =
    text !== null &&
    heading !== null &&
    heading !== undefined &&
    heading.getBoundingClientRect().width > 1 &&
    text.scrollWidth > text.clientWidth;
}
useResizeObserver(titleText, measureTitle);
watch(
  () => [props.title, props.author],
  () => void nextTick(measureTitle),
);
watch(truncated, (cut) => {
  if (!cut) fullTitleOpen.value = false;
});
function changeFullTitle(open: boolean) {
  fullTitleOpen.value = open;
  if (!open) hideLater();
}
// Touch has no hover, and the trigger's own press closes the tooltip: a tap toggles it from how it was before the press.
let tapOpens: boolean | null = null;
function pressFullTitle(event: PointerEvent) {
  tapOpens = event.pointerType === "touch" ? !fullTitleOpen.value : null;
}
function tapFullTitle() {
  if (tapOpens !== null) changeFullTitle(tapOpens);
  tapOpens = null;
}

function hideLater() {
  cancelHide();
  if (pointerInside || fullTitleOpen.value || topBar.value?.contains(document.activeElement))
    return;
  hideTimer = setTimeout(() => {
    revealed.value = false;
  }, 3000);
}

function show() {
  if (!autoHideActive()) return;
  revealed.value = true;
  hideLater();
}

function enter(event: PointerEvent) {
  if (event.pointerType !== "mouse") return;
  pointerInside = true;
  show();
}

function leave(event: PointerEvent) {
  if (event.pointerType !== "mouse") return;
  pointerInside = false;
  hideLater();
}

function tap(event: MouseEvent) {
  if (event.target instanceof Element && event.target.closest("button, input, select, textarea, a"))
    return;
  show();
}

onBeforeUnmount(cancelHide);
</script>

<template>
  <header
    ref="topBar"
    data-player-top-bar
    :data-placement="option"
    :data-revealed="revealed || undefined"
    class="player-top-bar"
    @pointerenter="enter"
    @pointerleave="leave"
    @click="tap"
    @focusin="show"
    @focusout="hideLater"
  >
    <div v-if="$slots.tools" class="player-top-bar-tools"><slot name="tools" /></div>
    <h1 class="player-top-bar-title">
      <Tooltip v-if="truncated" :open="fullTitleOpen" @update:open="changeFullTitle">
        <TooltipTrigger as-child>
          <button
            type="button"
            data-player-title-full
            @pointerdown.capture="pressFullTitle"
            @click="tapFullTitle"
          >
            <DebugRoomMark v-if="debugRoom" :on="debugOn" /><span
              ref="titleText"
              class="player-top-bar-title-text"
              >{{ title
              }}<span v-if="author" class="player-top-bar-author"
                >{{ title ? " by " : "by " }}{{ author }}</span
              ></span
            >
          </button>
        </TooltipTrigger>
        <!-- A long title wraps within the screen, also one without spaces. -->
        <TooltipContent
          :collision-padding="8"
          class="max-w-(--reka-tooltip-content-available-width) wrap-anywhere"
          data-player-title-tooltip
          >{{ fullTitle }}</TooltipContent
        >
      </Tooltip>
      <span v-else-if="title || author || debugRoom"
        ><DebugRoomMark v-if="debugRoom" :on="debugOn" /><span
          ref="titleText"
          class="player-top-bar-title-text"
          >{{ title
          }}<span v-if="author" class="player-top-bar-author"
            >{{ title ? " by " : "by " }}{{ author }}</span
          ></span
        ></span
      >
    </h1>
    <div class="player-top-bar-actions" role="group" aria-label="Playroom display controls">
      <slot name="notifications" />
      <Tooltip>
        <TooltipTrigger as-child>
          <Button
            data-theme-mode-control
            variant="ghost"
            size="icon"
            class="player-top-bar-theme"
            :aria-label="themeMode === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'"
            @click="$emit('toggleThemeMode')"
          >
            <Sun v-if="themeMode === 'dark'" class="size-4" />
            <Moon v-else class="size-4" />
          </Button>
        </TooltipTrigger>
        <TooltipContent>{{ themeMode === "dark" ? "Light theme" : "Dark theme" }}</TooltipContent>
      </Tooltip>
      <Tooltip>
        <TooltipTrigger as-child>
          <Button
            data-fullscreen-control
            variant="ghost"
            size="icon"
            class="player-top-bar-fullscreen"
            :disabled="!fullscreenSupported"
            :aria-label="fullscreen ? 'Exit fullscreen' : 'Enter fullscreen'"
            @click="$emit('toggleFullscreen')"
          >
            <Minimize v-if="fullscreen" class="size-4" />
            <Maximize v-else class="size-4" />
          </Button>
        </TooltipTrigger>
        <TooltipContent>{{
          fullscreenSupported
            ? fullscreen
              ? "Exit fullscreen"
              : "Enter fullscreen"
            : "Fullscreen unavailable in this browser"
        }}</TooltipContent>
      </Tooltip>
    </div>
    <p v-if="fullscreenError" role="alert" class="player-top-bar-error">{{ fullscreenError }}</p>
  </header>
</template>

<style scoped>
/* Overlay only: the composition's Stage and conversation tracks retain all space. */
.player-top-bar {
  container: player-titlebar / inline-size;
  position: absolute;
  z-index: 20;
  inset: 0 0 auto;
  display: flex;
  align-items: center;
  gap: 0.5rem;
  min-width: 0;
  padding: var(--player-edge-space);
  pointer-events: none;
}
.player-top-bar-tools {
  display: contents;
}
.player-top-bar-tools :deep(button),
.player-top-bar-actions {
  flex-shrink: 0;
  pointer-events: auto;
}
.player-top-bar-tools :deep(button) {
  inline-size: var(--player-top-control-size);
  block-size: var(--player-top-control-size);
}
.player-top-bar-actions {
  --action-group-radius: var(--player-top-control-radius);
  display: flex;
  align-items: center;
  gap: 0.125rem;
  box-sizing: border-box;
  block-size: var(--player-top-control-size);
  border: 1px solid var(--media-border);
  border-radius: var(--action-group-radius);
  background: var(--media-surface);
  box-shadow: 0 1px 3px var(--media-shadow);
  backdrop-filter: blur(3px);
}
/* Every segment uses the shell's inner radius on all corners, so its hover fill and focus outline frame the whole
   control. */
.player-top-bar-actions :deep(button) {
  inline-size: var(--player-top-control-size);
  block-size: calc(var(--player-top-control-size) - 2px);
  border-radius: calc(var(--action-group-radius) - 1px);
}
.player-top-bar-title {
  flex: 1;
  min-width: 0;
  block-size: var(--player-top-control-size);
  display: flex;
  align-items: center;
  font-size: var(--player-title-font-size);
  line-height: calc(1em + 8px);
  font-weight: 500;
}
.player-top-bar-title > :is(span, button) {
  display: inline-flex;
  align-items: center;
  box-sizing: border-box;
  min-inline-size: 0;
  max-inline-size: 100%;
  block-size: var(--player-top-control-size);
  padding-inline: 12px;
  border-radius: var(--player-top-control-radius);
}
.player-top-bar-title-text {
  min-inline-size: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.player-top-bar-author {
  font-weight: 400;
}
@container player-titlebar (max-width: 200px) {
  .player-top-bar-title {
    position: absolute;
    flex: none;
    inline-size: 1px;
    block-size: 1px;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
  }
}
.player-top-bar-error {
  position: absolute;
  top: calc(100% + 0.5rem);
  inset-inline: 0;
  padding: 0.5rem;
  font-size: 0.75rem;
  color: var(--foreground);
  background: var(--surface-component);
}

@media (prefers-reduced-motion: reduce) {
  .player-top-bar {
    transition: none;
  }
}
</style>

<!-- Selectors are rooted at this component; slotted controls keep the same material. -->
<style>
/* Title and all top-media controls share the media material (style.css).
   The surrounding top bar stays transparent so Stage content remains visible. */
[data-player-top-bar] button {
  --button-rest: transparent;
  --button-hover: var(--theme-media-hover, oklch(86% 0.01 70 / 68%));
  --button-pressed: var(--theme-media-pressed, oklch(78% 0.01 70 / 78%));
  --button-text: var(--media-text);
}
[data-player-top-bar] :is(.player-top-bar-tools button, .player-top-bar-title > :is(span, button)) {
  border: 1px solid var(--media-border);
  box-shadow: 0 1px 3px var(--media-shadow);
  backdrop-filter: blur(3px);
}
[data-player-top-bar] .player-top-bar-tools button {
  --button-rest: var(--media-surface);
}
/* Hover and press also draw a ring in the media ink inside the control: on the translucent material straight over the
   photo, the fill's change can cancel against what lies behind it, the ring cannot (final review on #7124). */
@media (any-hover: hover) {
  [data-player-top-bar] button:enabled:hover {
    box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--media-text) 60%, transparent);
  }
  [data-player-top-bar]
    :is(.player-top-bar-tools button, .player-top-bar-title > button):enabled:hover {
    box-shadow:
      inset 0 0 0 1px color-mix(in srgb, var(--media-text) 60%, transparent),
      0 1px 3px var(--media-shadow);
  }
}
[data-player-top-bar] button:enabled:active {
  box-shadow: inset 0 0 0 2px color-mix(in srgb, var(--media-text) 65%, transparent);
}
[data-player-top-bar]
  :is(.player-top-bar-tools button, .player-top-bar-title > button):enabled:active {
  box-shadow:
    inset 0 0 0 2px color-mix(in srgb, var(--media-text) 65%, transparent),
    0 1px 3px var(--media-shadow);
}
[data-player-top-bar] .player-top-bar-title > :is(span, button) {
  background: var(--media-surface);
  color: var(--media-text);
}
/* Plain title text lets clicks through to the Stage; a cut-off title takes them to open in full. */
[data-player-top-bar] .player-top-bar-title > button {
  font: inherit;
  cursor: pointer;
  pointer-events: auto;
}
:root[data-player-theme] [data-player-top-bar] button:disabled {
  background: transparent;
  color: var(--theme-media-text-disabled);
}

/* A keeps the bar visible and moves its controls left of the timer rail, only while there is a rail. */
.player-sidebar[data-player-vertical="constrained"][data-player-fullscreen="inactive"]:has(
    .stage-right-rail
  )
  .player-top-bar[data-placement="left"] {
  right: calc(var(--player-timer-rail-width) + var(--player-edge-space));
}

/* B keeps the controls right-aligned and hides the bar until revealed. */
.player-sidebar[data-player-vertical="constrained"][data-player-fullscreen="inactive"]
  .player-top-bar[data-placement="overlap"] {
  opacity: 0;
  pointer-events: auto;
  transition: opacity 150ms ease;
}
.player-sidebar[data-player-vertical="constrained"][data-player-fullscreen="inactive"]
  .player-top-bar[data-placement="overlap"]:is([data-revealed], :focus-within) {
  opacity: 1;
}
.player-sidebar[data-player-vertical="constrained"][data-player-fullscreen="inactive"]
  .player-top-bar[data-placement="overlap"]:not([data-revealed]):not(:focus-within)
  button {
  pointer-events: none;
}

/* While a script's popup waits, its overlay covers the composition but this bar, whose theme and fullscreen buttons
   stay usable (owner, 2026-12-01, #1129); the popup keeps the focus, and the bar's other controls wait. */
.player-composition:has(> [data-slot="dialog-overlay"]) .player-top-bar {
  z-index: 51;
}
.player-composition:has(> [data-slot="dialog-overlay"])
  .player-top-bar
  button:not([data-theme-mode-control], [data-fullscreen-control]) {
  pointer-events: none;
  opacity: 0.5;
}
@media (prefers-reduced-motion: reduce) {
  .player-sidebar[data-player-vertical="constrained"][data-player-fullscreen="inactive"]
    .player-top-bar[data-placement="overlap"] {
    transition: none;
  }
}
</style>
