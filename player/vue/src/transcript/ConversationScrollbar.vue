<script setup lang="ts">
import { useEventListener } from "@vueuse/core";
import { onBeforeUnmount, ref } from "vue";
import { offsetFromPointer, thumbLength, thumbOffset, type ThumbSizes } from "./scrollThumb";

// The conversation's overlay thumb, in the look and timing of the Reka scroll area it replaces (owner, 2026-12-16):
// shown while the reader scrolls and for 700 ms after, or while a mouse is over its track or it is pressed.
// The conversation hands it its sizes in its size report, where it also reads where its track is; a press and a drag
// read no layout.
defineProps<{
  /** The track's height: the view's above the composer. */
  height: number;
}>();
const emit = defineEmits<{ seek: [top: number]; held: [held: boolean] }>();

/** Reka's end of scrolling and its hide delay after it. */
const SCROLL_END_MS = 100;
const HIDE_MS = 600;
const PADDING = 2;

const track = ref<HTMLElement | null>(null);
const state = ref<"hidden" | "scrolling" | "idle">("hidden");
const trackHovered = ref(false);
let sizes: ThumbSizes = { content: 0, view: 0, track: 0, padding: PADDING };
let top = 0;
let trackTop = 0;
let ending: number | undefined;
let hiding: number | undefined;

function draw() {
  const element = track.value;
  if (element === null) return;
  element.style.setProperty("--thumb-length", `${thumbLength(sizes)}px`);
  element.style.setProperty("--thumb-offset", `${thumbOffset(top, sizes)}px`);
}

/**
 * The view now shows content `content` px high from `offset`, through a view `view` px high; called in the
 * conversation's size report, which reads layout the browser has made.
 */
function show(offset: number, content: number, view: number, trackHeight: number) {
  top = offset;
  sizes = { content, view, track: trackHeight, padding: PADDING };
  trackTop = track.value?.getBoundingClientRect().top ?? 0;
  draw();
}

/** The reader moved the view. */
function scrolled() {
  window.clearTimeout(hiding);
  window.clearTimeout(ending);
  state.value = "scrolling";
  ending = window.setTimeout(() => {
    state.value = "idle";
    hiding = window.setTimeout(() => (state.value = "hidden"), HIDE_MS);
  }, SCROLL_END_MS);
}

// A drag under way, with the pointer it follows: where that pointer holds the thumb, or 0 for a press on the track. The
// conversation holds its placements while it lasts (`held`), so the scale stays the one it was pressed at.
let grip = 0;
let dragging: number | null = null;
let selection = "";
function press(event: PointerEvent) {
  if (event.button !== 0 || dragging !== null || !(event.target instanceof Element)) return;
  event.target.setPointerCapture(event.pointerId);
  dragging = event.pointerId;
  emit("held", true);
  grip = event.target.matches('[data-slot="scroll-area-thumb"]')
    ? event.clientY - (trackTop + PADDING + thumbOffset(top, sizes))
    : 0;
  selection = document.body.style.webkitUserSelect;
  document.body.style.webkitUserSelect = "none";
  drag(event);
}
function drag(event: PointerEvent) {
  if (event.pointerId === dragging)
    emit("seek", offsetFromPointer(event.clientY - trackTop, grip, sizes));
}
/** Ends the drag: its pointer released or cancelled, its capture lost, or the thumb unmounted. */
function release(event?: PointerEvent) {
  if (dragging === null || (event !== undefined && event.pointerId !== dragging)) return;
  const target = event?.target;
  if (target instanceof Element && target.hasPointerCapture(dragging))
    target.releasePointerCapture(dragging);
  document.body.style.webkitUserSelect = selection;
  dragging = null;
  grip = 0;
  emit("held", false);
}
// A page hidden or left while the button is down ends the drag, as its release would.
useEventListener(window, "blur", () => release());
useEventListener(document, "visibilitychange", () => {
  if (document.hidden) release();
});
onBeforeUnmount(() => {
  window.clearTimeout(ending);
  window.clearTimeout(hiding);
  release();
});
defineExpose({ show, scrolled });
</script>

<template>
  <div
    ref="track"
    data-slot="scroll-area-scrollbar"
    data-orientation="vertical"
    data-reveal-on-hover
    class="scroll-bar"
    :data-state="state === 'hidden' ? 'hidden' : 'visible'"
    :data-track-hovered="trackHovered ? '' : undefined"
    :style="{ height: `${Math.max(0, height)}px` }"
    @pointerenter="trackHovered = $event.pointerType === 'mouse'"
    @pointerleave="trackHovered = false"
    @pointerdown="press"
    @pointermove="drag"
    @pointerup="release"
    @pointercancel="release"
    @lostpointercapture="release"
  >
    <div data-slot="scroll-area-thumb" class="scroll-thumb" />
  </div>
</template>

<style scoped>
/* Within the 8px reading gutter, with a 5px thumb. */
.scroll-bar {
  position: absolute;
  top: 0;
  right: 0;
  display: flex;
  width: 8px;
  padding: 2px 1.5px;
  touch-action: none;
  user-select: none;
}
.scroll-thumb {
  position: relative;
  flex: 1;
  height: var(--thumb-length, 0px);
  transform: translate3d(0, var(--thumb-offset, 0px), 0);
  border-radius: 999px;
  background: var(--border-strong);
}
.scroll-bar:hover .scroll-thumb {
  background: var(--text-muted);
}
/* While hidden only the narrow track stays hit-testable: a mouse over it or a press shows it. */
.scroll-bar[data-state="hidden"] {
  opacity: 0;
}
.scroll-bar[data-state="hidden"][data-track-hovered],
.scroll-bar[data-state="hidden"]:active {
  opacity: 1;
}
</style>
