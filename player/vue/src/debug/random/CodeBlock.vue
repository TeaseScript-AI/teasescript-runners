<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from "vue";
import { Check, Copy, Maximize2, TextWrap, X } from "@lucide/vue";
import { DialogClose } from "reka-ui";
import CodeWindow from "./CodeWindow.vue";
import { Button } from "@/components/ui/button";
import Dialog from "@/components/ui/dialog/Dialog.vue";
import DialogContent from "@/components/ui/dialog/DialogContent.vue";
import DialogTitle from "@/components/ui/dialog/DialogTitle.vue";
import { Toggle } from "@/components/ui/toggle";
import Tooltip from "@/components/ui/tooltip/Tooltip.vue";
import TooltipContent from "@/components/ui/tooltip/TooltipContent.vue";
import TooltipTrigger from "@/components/ui/tooltip/TooltipTrigger.vue";
import type { CodeLine, CodeTokenClass } from "./randomDrawPresentation";

const props = defineProps<{
  lines: readonly CodeLine[];
  /** The block's name, for assistive technology and as the title of its large view. */
  label: string;
  /** The line kept in view, centred; `null` keeps the bottom in view. */
  focus: { readonly line: number } | null;
  /** The highlighted line, whose marked segments are underlined, or `null`. */
  highlight: number | null;
  fill?: boolean;
  /** The rows the block keeps room for however few lines it has, and its grip can give it again. */
  room?: number;
}>();
const rows = defineModel<number>("rows", { default: 7 });

// The grip's range holds the rows a block starts with: a file shorter than its room, or one earlier outcome, keeps its
// rows until the grip is moved the other way.
const MIN_ROWS = 2;
const minRows = computed(() =>
  Math.min(MIN_ROWS, Math.max(1, props.lines.length, props.room ?? 0)),
);
const maxRows = computed(() =>
  Math.max(minRows.value, Math.min(Math.max(props.lines.length, props.room ?? 0), 40)),
);
const wrap = defineModel<boolean>("wrap", { default: true });
const expandButton = ref<InstanceType<typeof Button> | null>(null);
const expanded = ref(false);
function openOnCode(event: Event) {
  const panel = event.target;
  if (!(panel instanceof HTMLElement)) return;
  event.preventDefault();
  panel
    .querySelector<HTMLElement>("[data-reka-scroll-area-viewport]")
    ?.focus({ preventScroll: true });
}
function returnToTool(event: Event) {
  event.preventDefault();
  expandButton.value?.$el.focus({ preventScroll: true });
}

// The theme's few code colours: a command looks like the keyword `say`, a type like a name, a regex like text, and
// punctuation like an operator.
const tokenClasses: Record<CodeTokenClass, string> = {
  keyword: "code-block-keyword",
  command: "code-block-keyword",
  type: "code-block-name",
  name: "code-block-name",
  string: "code-block-string",
  interpolation: "code-block-operator",
  regex: "code-block-string",
  number: "code-block-number",
  comment: "code-block-comment",
  operator: "code-block-operator",
  punctuation: "code-block-operator",
};
// The gutter stays wide enough for the last number even when the excerpt changes.
const gutter = computed(() => `calc(${String(props.lines.at(-1)?.number ?? 1).length}ch + 20px)`);
function lineText(line: CodeLine) {
  return line.segments.map((segment) => segment.text).join("");
}
const pre = ref<HTMLElement | null>(null);
const shown = computed(() => {
  const lines = props.lines;
  if (props.fill) return lines;
  const focus = props.focus;
  const index = focus ? lines.findIndex((line) => line.number === focus.line) : lines.length;
  const start = index - Math.floor(rows.value / 2);
  const from = Math.max(0, Math.min(start, lines.length - rows.value));
  return lines.slice(from, from + rows.value);
});
function viewport() {
  return pre.value?.closest<HTMLElement>("[data-reka-scroll-area-viewport]");
}
async function locate() {
  await nextTick();
  const view = viewport();
  const body = pre.value;
  if (!view || !body) return;
  const target =
    body.querySelector<HTMLElement>("[data-code-mark]") ??
    body.querySelector<HTMLElement>("[data-code-highlight]") ??
    body.lastElementChild?.lastElementChild;
  if (!target) return;
  const bounds = view.getBoundingClientRect();
  const rect = target.getBoundingClientRect();
  // The dialog zooms on entry. Scroll offsets use layout pixels, unlike the text's screen coordinates.
  const scale = bounds.width / view.offsetWidth;
  const top = bounds.top + (body.previousElementSibling?.getBoundingClientRect().height ?? 0);
  if (props.fill || rect.top < top || rect.bottom > bounds.bottom)
    view.scrollTop += (rect.top + rect.bottom - top - bounds.bottom) / (2 * scale);
  if (rect.left < bounds.left || rect.right > bounds.right)
    view.scrollLeft += (rect.left - bounds.left - bounds.width / 2) / scale;
}
onMounted(locate);
watch([wrap, () => props.lines, () => props.focus], () => void locate());

// Resizing snaps to whole lines: the pointer's distance in line heights, rounded.
let drag: { readonly y: number; readonly rows: number; readonly line: number } | null = null;
const dragging = ref(false);
function setRows(next: number) {
  const clamped = Math.min(maxRows.value, Math.max(minRows.value, next));
  if (clamped === rows.value) return;
  rows.value = clamped;
}
function startResize(event: PointerEvent) {
  const line = parseFloat(getComputedStyle(pre.value!).lineHeight);
  drag = { y: event.clientY, rows: rows.value, line };
  dragging.value = true;
  // EVIDENCE: invariant: only the resize handle's `<div>` binds this `pointerdown` handler.
  (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
}
function moveResize(event: PointerEvent) {
  if (drag !== null) setRows(drag.rows + Math.round((event.clientY - drag.y) / drag.line));
}
function endResize() {
  drag = null;
  dragging.value = false;
}
function resizeKey(event: KeyboardEvent) {
  const step = { ArrowUp: -1, ArrowDown: 1 }[event.key];
  if (step === undefined) return;
  event.preventDefault();
  setRows(rows.value + step);
}

// The lines at least partly in view, with their elements: of the lines rendered, as only those can be.
function shownLines(): { line: CodeLine; element: HTMLElement }[] {
  const container = viewport();
  if (!container || !pre.value) return [];
  const bounds = container.getBoundingClientRect();
  const top = pre.value.previousElementSibling!.getBoundingClientRect().bottom;
  return [...pre.value.querySelectorAll<HTMLElement>("[data-code-line]")].flatMap(
    (element, index) => {
      const rect = element.getBoundingClientRect();
      return rect.bottom > top && rect.top < bounds.bottom
        ? [{ line: shown.value[index]!, element }]
        : [];
    },
  );
}
// Outside a secure context the clipboard API is missing; the selection route copies where the browser allows it, and
// focus returns to where it was. Its field sits in the block, so a dialog around the large view keeps focus on it.
function copyBySelection(text: string): boolean {
  const focused = document.activeElement;
  const area = document.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.style.position = "fixed";
  area.style.opacity = "0";
  (pre.value?.parentElement ?? document.body).append(area);
  area.select();
  const copied = document.execCommand("copy");
  area.remove();
  if (focused instanceof HTMLElement) focused.focus({ preventScroll: true });
  return copied;
}
// Where the browser refuses both routes, the lines in view are selected, so the player copies them with the browser.
function selectLines(elements: readonly HTMLElement[]) {
  const [first, last] = [elements[0], elements.at(-1)];
  const selection = document.getSelection();
  if (first === undefined || last === undefined || selection === null) return;
  const range = document.createRange();
  range.setStartBefore(first);
  range.setEndAfter(last);
  selection.removeAllRanges();
  selection.addRange(range);
}
const copyStatus = ref<"" | "copied" | "failed">("");
const copyLabel = computed(() =>
  copyStatus.value === "copied"
    ? "Copied"
    : copyStatus.value === "failed"
      ? "Copying is not available here. The lines are selected, so copy them with the browser."
      : "Copy visible lines",
);
const copyTooltipOpen = ref(false);
let copiedTimer: ReturnType<typeof setTimeout> | undefined;
async function copy() {
  const shown = shownLines();
  const text = shown.map(({ line }) => lineText(line)).join("\n");
  let copied = true;
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    copied = copyBySelection(text);
  }
  clearTimeout(copiedTimer);
  if (copied) {
    // A copy closes the tooltip, as a click on another button does; the check mark shows it worked.
    copyTooltipOpen.value = false;
    copyStatus.value = "copied";
    copiedTimer = setTimeout(() => (copyStatus.value = ""), 1500);
    return;
  }
  selectLines(shown.map(({ element }) => element));
  // A refused copy says why in the tooltip, open at once (the selection route's focus change closed it). The label
  // stays while the tooltip is open, and as long as a copy's does once it closed.
  copyStatus.value = "failed";
  copyTooltipOpen.value = true;
}
watch(copyTooltipOpen, (open) => {
  if (copyStatus.value !== "failed") return;
  clearTimeout(copiedTimer);
  if (!open) copiedTimer = setTimeout(() => (copyStatus.value = ""), 1500);
});
</script>

<template>
  <div class="code-block-frame" :class="{ 'code-block-fill': fill }" data-code-block-frame>
    <div class="code-block-header" data-code-block-header>
      <div class="code-block-heading"><slot name="heading" /></div>
      <!-- Without lines, as while the picker asks for them, the tools and the grip keep their room and act on nothing. -->
      <div
        class="code-block-tools"
        :class="{ invisible: lines.length === 0 }"
        data-code-block-tools
      >
        <Tooltip v-model:open="copyTooltipOpen" disable-closing-trigger>
          <TooltipTrigger as-child>
            <Button
              variant="ghost"
              size="icon-sm"
              :aria-label="copyLabel"
              data-code-block-copy
              @click="copy"
            >
              <component :is="copyStatus === 'copied' ? Check : Copy" />
            </Button>
          </TooltipTrigger>
          <!-- The failure text wraps within the screen. The label stays current for assistive technology while the
               tooltip stays open across a refused copy. -->
          <TooltipContent
            :collision-padding="8"
            :aria-label="copyLabel"
            class="max-w-(--reka-tooltip-content-available-width)"
            >{{ copyLabel }}</TooltipContent
          >
        </Tooltip>
        <Tooltip>
          <TooltipTrigger as-child>
            <span class="inline-flex">
              <Toggle v-model="wrap" size="sm" aria-label="Wrap long lines" data-code-block-wrap>
                <TextWrap />
              </Toggle>
            </span>
          </TooltipTrigger>
          <TooltipContent>Wrap long lines</TooltipContent>
        </Tooltip>
        <DialogClose v-if="fill" as-child>
          <Button variant="ghost" size="icon-sm" aria-label="Close" data-slot="dialog-close"
            ><X
          /></Button>
        </DialogClose>
        <Tooltip v-else>
          <TooltipTrigger as-child>
            <Button
              variant="ghost"
              size="icon-sm"
              :aria-label="`Expand ${label}`"
              ref="expandButton"
              data-code-block-expand
              @click="expanded = true"
            >
              <Maximize2 />
            </Button>
          </TooltipTrigger>
          <TooltipContent>Expand</TooltipContent>
        </Tooltip>
      </div>
    </div>
    <!-- prettier-ignore -->
    <pre
      ref="pre"
      class="code-block"
      :class="{ 'code-block-wrap': wrap }"
      :style="{ '--gutter': gutter, '--rows': rows }"
      role="region"
      :aria-label="label"
      data-code-block
    ><code><span
      v-for="line in shown"
      :key="line.number"
      class="code-block-line"
      :data-code-line="line.number"
      :data-code-highlight="line.number === highlight || undefined"
    ><span class="code-block-gutter" aria-hidden="true">{{ line.number }}</span><span class="code-block-text"><span
      v-for="(segment, segmentIndex) in line.segments"
      :key="segmentIndex"
      :class="[segment.kind && tokenClasses[segment.kind], { 'code-block-mark': segment.mark }]"
      :data-code-mark="segment.mark || undefined"
    >{{ segment.text }}</span>{{ line.segments.length ? "" : " " }}</span></span></code></pre>
    <div
      v-if="!fill"
      class="code-block-grip"
      :class="{ invisible: lines.length === 0 }"
      role="separator"
      aria-orientation="horizontal"
      tabindex="0"
      :aria-label="`Resize ${label}`"
      :aria-valuenow="rows"
      :aria-valuemin="minRows"
      :aria-valuemax="maxRows"
      :data-active="dragging ? '' : undefined"
      data-code-block-resize
      @pointerdown="startResize"
      @pointermove="moveResize"
      @pointerup="endResize"
      @pointercancel="endResize"
      @keydown="resizeKey"
    >
      <!-- The two strokes of a text field's resize corner. -->
      <svg viewBox="0 0 10 10" aria-hidden="true">
        <path d="M9 1 1 9M9 5.5 5.5 9" />
      </svg>
    </div>
    <!-- The large view, like a photo opened from its thumbnail; its X, Escape, and the dimmed page close it. -->
    <Dialog v-if="!fill" v-model:open="expanded">
      <DialogContent
        class="flex max-h-[80dvh] w-[min(64rem,calc(100%-2rem))] max-w-none flex-col gap-0 p-0 sm:max-w-none"
        :show-close-button="false"
        :aria-describedby="undefined"
        data-code-block-lightbox
        @open-auto-focus="openOnCode"
        @close-auto-focus="returnToTool"
      >
        <DialogTitle class="sr-only">{{ label }}</DialogTitle>
        <CodeWindow :label="label">
          <CodeBlock
            v-model:wrap="wrap"
            :lines="lines"
            :label="label"
            :focus="focus"
            :highlight="highlight"
            fill
          >
            <template #heading><slot name="heading" /></template>
          </CodeBlock>
        </CodeWindow>
      </DialogContent>
    </Dialog>
  </div>
</template>

<style scoped>
.code-block-frame {
  --code-tool: 28px;
  --code-header: calc(var(--code-tool) + 8px);
  --code-radius: var(--radius-lg);
  --code-width: calc(var(--window-width) - 2px);
  position: relative;
  min-width: var(--window-width);
  border: 1px solid var(--theme-border-subtle);
  border-radius: var(--code-radius);
  background: var(--theme-surface-floating);
  padding-bottom: 1.125rem;
}
@media (any-pointer: coarse), (width < 40rem) {
  .code-block-frame {
    --code-tool: 44px;
    padding-bottom: 2rem;
  }
}
.code-block-fill {
  border-color: transparent;
  padding-bottom: 10px;
}
.code-block-header {
  position: sticky;
  top: 0;
  left: var(--inset);
  z-index: 1;
  width: var(--code-width);
  background: var(--theme-surface-raised);
  border-radius: var(--code-radius) var(--code-radius) 0 0;
  border-bottom: 1px solid var(--theme-border-subtle);
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: var(--code-header);
  padding: 4px 4px 4px 8px;
  font-size: 0.875rem;
  color: var(--theme-text-secondary);
}
/* The heading gives way first: it shortens, the tools keep their room. */
.code-block-heading {
  flex: 1;
  min-width: 0;
}
.code-block {
  --line: 1.2rem;
  margin: 0;
  padding-top: 6px;
  min-width: var(--code-width);
  width: max-content;
  color: var(--theme-syntax-name);
  font-family: var(--font-mono);
  font-size: 0.75rem;
  line-height: var(--line);
}
/* Its rows' room below its top padding, with its lines or without, so that a draw in a shorter file than the last does
   not move the dialog. */
.code-block > code {
  display: block;
  min-height: calc(var(--rows) * var(--line));
}
.code-block-wrap {
  width: var(--code-width);
}
.code-block-line {
  display: grid;
  grid-template-columns: var(--gutter) minmax(0, 1fr);
  padding-inline-end: 12px;
}
.code-block:not(.code-block-wrap) .code-block-line {
  grid-template-columns: var(--gutter) max-content;
}
.code-block-gutter {
  position: sticky;
  inset-inline-start: 0;
  padding-inline: 8px 12px;
  background: var(--theme-surface-floating);
  color: var(--theme-text-secondary);
  text-align: end;
  user-select: none;
}
/* The drawn line: main's band, kept as the owner knows it until the code colours have their own home (#7099 133279). */
.code-block-line[data-code-highlight],
.code-block-line[data-code-highlight] .code-block-gutter {
  background: color-mix(in oklab, var(--theme-accent-solid) 10%, var(--theme-surface-canvas));
}
.code-block-text {
  white-space: pre;
  tab-size: 4;
}
.code-block-wrap .code-block-text {
  white-space: break-spaces;
  overflow-wrap: anywhere;
}
.code-block-name {
  color: var(--theme-syntax-name);
}
/* Keywords stand out by weight as well, as their colour is the text colour. */
.code-block-keyword {
  color: var(--theme-syntax-keyword);
  font-weight: 600;
}
.code-block-string {
  color: var(--theme-syntax-string);
}
.code-block-number {
  color: var(--theme-syntax-number);
}
.code-block-comment {
  color: var(--theme-syntax-comment);
  font-style: italic;
}
.code-block-operator {
  color: var(--theme-syntax-operator);
}
.code-block-mark {
  text-decoration: underline 2px var(--theme-accent-mark);
  text-underline-offset: 3px;
}
.code-block-tools {
  position: relative;
  display: flex;
  flex-shrink: 0;
  gap: 0.125rem;
}
.code-block-header:has([data-path-reveal]) {
  border-bottom-color: transparent;
  background: none;
}
.code-block-tools :deep(button) {
  inline-size: var(--code-tool);
  block-size: var(--code-tool);
  min-inline-size: var(--code-tool);
  padding: 0;
}
.code-block-grip {
  position: absolute;
  inset-block-end: 0;
  inset-inline-end: 0;
  display: grid;
  place-items: center;
  width: 16px;
  height: 16px;
  border-end-end-radius: calc(var(--code-radius) - 1px);
  background: var(--theme-surface-floating);
  color: var(--theme-text-secondary);
  cursor: ns-resize;
  touch-action: none;
}
.code-block-grip svg {
  width: 10px;
  height: 10px;
  fill: none;
  stroke: currentColor;
  stroke-linecap: round;
  stroke-width: 1.2;
}
/* A finger gets a larger corner; the strokes stay the same. */
@media (pointer: coarse) {
  .code-block-grip {
    width: 32px;
    height: 32px;
    place-items: end;
    padding: 3px;
  }
}
.code-block-grip:hover,
.code-block-grip[data-active] {
  color: var(--theme-text-primary);
}
.code-block-grip:focus-visible {
  outline: 2px solid var(--focus-ring);
  outline-offset: -2px;
}
</style>
