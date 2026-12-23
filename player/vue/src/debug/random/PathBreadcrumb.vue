<script setup lang="ts">
import { ChevronRight, Folder } from "@lucide/vue";
import { useEventListener, useResizeObserver } from "@vueuse/core";
import { computed, nextTick, ref, useId, watch } from "vue";
import Collapsible from "@/components/ui/collapsible/Collapsible.vue";
import CollapsibleTrigger from "@/components/ui/collapsible/CollapsibleTrigger.vue";
import { disclosurePress } from "./disclosurePress";
import { pathLabel, pathParts } from "./randomDrawPresentation";

const props = defineProps<{ path: string; root?: string | null }>();
const parts = computed(() => pathParts(props.root, props.path));
const file = computed(() => parts.value.at(-1) ?? "");
const folders = computed(() => parts.value.slice(0, -1));
const trail = computed(() => folders.value.join("\u00a0/ "));
const full = computed(() => pathLabel(props.root, props.path));
const id = useId();
const label = ref<HTMLElement>();
const detail = ref<HTMLElement>();
const cut = ref(false);
const open = ref(false);
const probe = ref<HTMLElement>();
const room = ref(0);
// How much of the file name the closed reveal shows, in UTF-16 units of the name.
const shownLength = ref(0);
const prefix = computed(() => file.value.slice(0, shownLength.value));
const rest = computed(() => file.value.slice(prefix.value.length));
const words = computed(() => rest.value.split(/(?<=\p{Ll})(?=\p{Lu})/u));
const limit = ref<number>();
const overflowing = ref(false);
const scrolled = ref(false);

// Always measure the complete path without the disclosure cue. The tools own their space.
function measure() {
  const el = label.value;
  if (!el) return;
  room.value = el.clientWidth;
  cut.value = el.scrollWidth > el.clientWidth;
  if (!cut.value) {
    open.value = false;
    return;
  }
  // The same letters stay under the pointer. Only the ellipsis fades out.
  const text = probe.value;
  if (!text) return;
  const fits = (s: string) => {
    text.textContent = s;
    return text.offsetWidth <= room.value;
  };
  if (fits(file.value)) {
    shownLength.value = file.value.length;
    return;
  }
  const glyphs = Array.from(new Intl.Segmenter().segment(file.value), (g) => g.segment);
  let lo = 0,
    hi = glyphs.length;
  while (lo + 1 < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (fits(glyphs.slice(0, mid).join("") + "…")) lo = mid;
    else hi = mid;
  }
  const head = glyphs.slice(0, lo).join("");
  const camel = [...head.matchAll(/\p{Ll}(?=\p{Lu})/gu)].at(-1)?.index ?? -1;
  const boundary = Math.max(camel, ...["-", " ", ".", "_"].map((s) => head.lastIndexOf(s)));
  shownLength.value = boundary >= head.length / 2 ? boundary + 1 : head.length;
}
useResizeObserver(label, measure);
watch(full, () => {
  open.value = false;
  void nextTick(measure);
});

// End on a whole source line. Leave the draw visible whenever there is room above it.
function sizeFold() {
  const body = detail.value;
  if (!body || !open.value) return;
  const frame = body.closest("[data-code-block-frame]");
  const view = body.closest("[data-reka-scroll-area-viewport]");
  const top = body.parentElement!.getBoundingClientRect().top;
  const pre = frame?.querySelector("pre");
  const grip = frame?.querySelector("[data-code-block-resize]");
  const mark = pre?.querySelector("[data-code-highlight]")?.getBoundingClientRect().top;
  // EVIDENCE: The detail div always wraps the file and folders in one div.
  const content = body.firstElementChild as HTMLElement;
  const natural = content.offsetHeight;
  const edge = top + 5; // Bottom padding and border of the surface.
  let end = Math.min(
    grip?.getBoundingClientRect().top ?? Infinity,
    frame?.getBoundingClientRect().bottom ?? Infinity,
    view?.getBoundingClientRect().bottom ?? innerHeight,
  );
  if (pre) {
    const first = pre.firstElementChild?.firstElementChild?.getBoundingClientRect().top ?? edge;
    const line = parseFloat(getComputedStyle(pre).lineHeight);
    if (mark && mark - edge >= 2 * line) end = Math.min(end, mark);
    const rows = Math.min(
      Math.ceil((edge + natural - first) / line),
      Math.floor((end - first + 0.25) / line),
    );
    end = first + rows * line;
  } else end = Math.min(end, edge + natural);
  limit.value = Math.max(0, end - edge);
  overflowing.value = natural > limit.value + 0.5;
}
useResizeObserver(() => {
  // EVIDENCE: When mounted, the observed child is the same content div measured by sizeFold.
  return detail.value?.firstElementChild as HTMLElement | null;
}, sizeFold);
useEventListener(
  () => detail.value?.closest("[data-reka-scroll-area-viewport]"),
  "scroll",
  sizeFold,
);
useEventListener(window, "resize", sizeFold);
watch(open, (shown) => {
  if (shown) {
    sizeFold();
    if (detail.value) detail.value.scrollTop = 0;
  }
});
function dismiss() {
  if (detail.value?.contains(document.activeElement))
    label.value?.parentElement?.querySelector("button")?.focus({ preventScroll: true });
  open.value = false;
}
useEventListener(
  window,
  // The stage consumes pointerdown and click outside the dialog on desktop.
  ["pointerdown", "pointerup", "click"],
  (event) => {
    if (open.value && !event.composedPath().includes(label.value!.parentElement!)) dismiss();
  },
  { capture: true },
);
useEventListener(
  window,
  "keydown",
  (event) => {
    if (open.value && event.key === "Escape") {
      event.preventDefault();
      event.stopImmediatePropagation();
      dismiss();
    }
  },
  { capture: true },
);
</script>

<template>
  <div
    class="location"
    :style="{ '--room': room + 'px', '--limit': limit === undefined ? undefined : limit + 'px' }"
  >
    <span ref="label" class="location-label" :class="{ invisible: cut }" :aria-hidden="cut">
      <span>{{ file }}</span>
      <span v-if="folders.length" class="location-folders"
        ><Folder aria-hidden="true" />{{ trail }}</span
      >
    </span>
    <div class="location-measure" aria-hidden="true"><span ref="probe" /></div>
    <Collapsible v-if="cut" v-model:open="open" class="location-fold">
      <CollapsibleTrigger
        class="location-button"
        v-on="disclosurePress"
        data-path-reveal
        :aria-label="full"
        :aria-controls="id"
      >
        <ChevronRight aria-hidden="true" />
        <span>{{ prefix }}<span v-if="rest" class="location-ellipsis">…</span></span>
      </CollapsibleTrigger>
      <div class="location-track">
        <div class="location-clip">
          <div
            ref="detail"
            :id="id"
            class="location-text"
            :class="{ scrolled }"
            @scroll="scrolled = (detail?.scrollTop ?? 0) > 0"
            :inert="!open"
            :tabindex="open && overflowing ? 0 : undefined"
            :data-full-path="open || undefined"
          >
            <div>
              <div v-if="rest" class="location-file" :class="{ unbroken: words.length === 1 }">
                <span class="sr-only">{{ file }}</span>
                <span aria-hidden="true"
                  ><template v-for="(word, index) in words" :key="index"
                    ><wbr v-if="index" />{{ word }}</template
                  ></span
                >
              </div>
              <div v-if="folders.length" class="location-folders">
                <Folder aria-hidden="true" />
                <span>{{ trail }}</span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </Collapsible>
  </div>
</template>

<style scoped>
.location {
  --lead: 24px;
  min-width: 0;
  font-size: 0.875rem;
  color: var(--theme-text-primary);
}
.location-label {
  display: flex;
  gap: 12px;
  align-items: center;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.location-measure {
  position: absolute;
  visibility: hidden;
  width: 0;
  height: 0;
  overflow: hidden;
  white-space: nowrap;
}
.location-measure span {
  display: inline-block;
  padding-left: var(--lead);
}
.location-fold {
  --line-height: 1.125rem;
  --overlap: calc((var(--code-tool, 44px) - var(--line-height)) / 2);
  position: absolute;
  inset: 0 0 auto;
  padding: 4px 8px;
  border-radius: var(--code-radius, 6px) var(--code-radius, 6px) 0 0;
  background: var(--theme-surface-raised);
  border-bottom: 1px solid var(--theme-border-subtle);
  text-align: left;
}
.location-track {
  display: grid;
  grid-template-rows: 0fr;
  margin-top: calc(-1 * var(--overlap));
  margin-bottom: var(--overlap);
  transition:
    grid-template-rows 180ms ease,
    margin-bottom 180ms ease;
}
.location-fold[data-state="open"] .location-track {
  grid-template-rows: 1fr;
  margin-bottom: 0;
}
.location-clip {
  min-height: 0;
  overflow: clip;
}
.location-text {
  height: var(--limit, auto);
  overflow: hidden;
  overflow-wrap: anywhere;
  overscroll-behavior: contain;
  line-height: var(--line-height);
}
.location-text > div {
  display: flow-root;
}
.location-text[tabindex] {
  overflow-y: auto;
  scrollbar-width: thin;
  padding-bottom: var(--line-height);
  mask-image: linear-gradient(black calc(100% - var(--line-height)), transparent);
  clip-path: polygon(
    0 0,
    var(--room) 0,
    var(--room) var(--overlap),
    100% var(--overlap),
    100% 100%,
    0 100%
  );
}
.location-text[tabindex].scrolled {
  mask-image: linear-gradient(
    transparent var(--overlap),
    black calc(var(--overlap) + 0.75 * var(--line-height)),
    black calc(100% - var(--line-height)),
    transparent
  );
}
.location-file {
  margin-left: var(--lead);
}
.location-text[tabindex] .location-file.unbroken {
  line-break: anywhere;
}
.location-file::before {
  content: "";
  float: right;
  width: max(0px, calc(100% + var(--lead) - var(--room)));
  height: var(--overlap);
}
.location-folders {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  padding: 4px 0 0 2px;
  font-size: 0.8125rem;
  color: var(--theme-text-secondary);
}
.location-label .location-folders {
  padding: 0;
  align-items: center;
}
.location-text .location-folders:first-child {
  padding-top: calc(4px + var(--overlap));
}
.location-folders svg {
  flex: none;
  width: 15px;
  height: 15px;
  margin: 1px 1px 0 0;
}
.location-button {
  -webkit-tap-highlight-color: transparent;
  line-height: var(--line-height);
  width: min(100%, var(--room));
  height: var(--code-tool, 44px);
  display: flex;
  align-items: center;
  gap: 6px;
  padding-left: 2px;
  border-radius: 5px;
  cursor: pointer;
  white-space: nowrap;
}
.location-button svg {
  flex: none;
  width: 16px;
  height: 16px;
  transition: rotate 180ms ease;
}
.location-button[data-mouse]:hover {
  background-color: var(--component-hover);
}
.location-button[data-contact] {
  background-color: var(--component-pressed);
}
.location-button[data-contact="touch"] {
  transition: background-color 70ms ease 80ms;
}
.location-button[data-state="open"] svg {
  rotate: 90deg;
}
.location-ellipsis {
  transition: opacity 120ms ease;
}
.location-button[data-state="open"] .location-ellipsis {
  opacity: 0;
}
.location-button:focus-visible,
.location-text:focus-visible {
  outline: 2px solid var(--focus-ring);
  outline-offset: -2px;
}
@media (prefers-reduced-motion: reduce) {
  .location-track,
  .location-button svg,
  .location-ellipsis {
    transition: none;
  }
}
</style>
