<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import { useMutationObserver } from "@vueuse/core";
import { Check, ChevronDown, RotateCw } from "@lucide/vue";
import { PopoverAnchor, PopoverContent, PopoverPortal, PopoverRoot } from "reka-ui";
import PlayerActionButton from "../components/PlayerActionButton.vue";
import type { PlayerFormFieldPresentation } from "../../../presentation/model.js";
import { authoredColorToOklch } from "../../../theme/color.js";
import { storyChoiceVariables } from "../../../theme/story-choice.js";
import { playerPointerModality } from "../shell/usePlayerKeyboardFocus.js";

// A cycle's button. A press shows the next option; with more than two, the first press opens the list of them out of the
// button, which the list leaves free for the next one (Owner decision, 2026-12-30; #9554).
const props = defineProps<{
  field: PlayerFormFieldPresentation;
  /** Whether a press may open the list now (`useFormUpdates`' `openList`). */
  openList: () => boolean;
}>();
/** The next option, or with an index that one. */
const emit = defineEmits<{ step: [option?: number] }>();

const listed = computed(() => props.field.states.length > 2);
const open = ref(false);
const button = ref<HTMLButtonElement>();
const list = ref<HTMLElement>();
const material = computed(() =>
  props.field.authoredFill === undefined
    ? undefined
    : storyChoiceVariables(authoredColorToOklch(props.field.authoredFill)),
);
const digits = computed(() => props.field.states.length < 10);
const digitsShown = ref(false);
/** The side of the button with more room beside it, where the list may be wider than the button. */
const align = ref<"start" | "end">("start");

// The list's side can still change while it is open, as when a phone's keyboard goes; the button's corners follow it.
const side = ref<string>();
const content = computed(() => list.value?.parentElement ?? null);
function readSide() {
  side.value = content.value?.dataset.side;
}
useMutationObserver(content, readSide, { attributes: true, attributeFilter: ["data-side"] });

const optionButtons = () => [...(list.value?.querySelectorAll("button") ?? [])];
function showOption() {
  optionButtons()[props.field.shown ?? 0]?.scrollIntoView({ block: "nearest" });
}
function placed() {
  readSide();
  showOption();
}
watch(
  () => props.field.shown,
  () => void nextTick(showOption),
);

function press(event: MouseEvent) {
  if (open.value || !listed.value) return emit("step");
  if (!(event.currentTarget instanceof HTMLButtonElement)) return;
  button.value = event.currentTarget;
  if (!props.openList()) return;
  // WebKit gives a pressed button no focus, and the list closes when the focus goes elsewhere.
  button.value.focus({ preventScroll: true });
  const { left, right } = button.value.getBoundingClientRect();
  align.value = left < innerWidth - right ? "start" : "end";
  digitsShown.value = !playerPointerModality();
  open.value = true;
}
function close() {
  open.value = false;
  button.value?.focus({ preventScroll: true });
}
function choose(option: number) {
  emit("step", option);
  close();
}
/** A press on the field's own button, or the focus there, is not outside its list. */
function outside(event: Event) {
  if (event.target instanceof Node && button.value?.contains(event.target)) event.preventDefault();
}

/** The option a key moves the focus to. From the button, either arrow starts on the option shown. */
function optionAt(key: string, focused: number): number | null {
  const count = props.field.states.length;
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  if (key !== "ArrowDown" && key !== "ArrowUp") return null;
  if (focused === -1) return props.field.shown ?? 0;
  return (focused + (key === "ArrowDown" ? 1 : -1) + count) % count;
}
function pressKey(event: KeyboardEvent) {
  if (!open.value || event.altKey || event.ctrlKey || event.metaKey || event.isComposing) return;
  // From the button, Tab goes on to the next field.
  if (event.key === "Tab") return close();
  const buttons = optionButtons();
  const target = optionAt(
    event.key,
    buttons.findIndex((option) => option === event.target),
  );
  const digit = digits.value && /^[1-9]$/u.test(event.key) ? Number(event.key) : 0;
  if (event.key === "Escape") close();
  else if (digit > 0 && digit <= props.field.states.length) choose(digit - 1);
  else if (target !== null) {
    digitsShown.value = true;
    buttons[target]?.focus();
  } else return;
  event.preventDefault();
  event.stopPropagation();
}
</script>

<template>
  <PopoverRoot v-model:open="open">
    <PopoverAnchor as-child>
      <PlayerActionButton
        :data-form-field="field.id"
        :authored-fill="field.authoredFill"
        :aria-expanded="listed ? open : undefined"
        :data-joined="open ? side : undefined"
        @click="press"
        @keydown="pressKey"
      >
        <slot />
        <component
          :is="open ? RotateCw : ChevronDown"
          v-if="listed"
          aria-hidden="true"
          class="size-4"
        />
        <span v-else aria-hidden="true">↻</span>
      </PlayerActionButton>
    </PopoverAnchor>
    <PopoverPortal>
      <PopoverContent
        class="z-50 outline-hidden"
        :aria-label="field.label"
        side="top"
        :align="align"
        :collision-padding="8"
        hide-when-detached
        @placed="placed"
        @interact-outside="outside"
        @open-auto-focus.prevent
        @close-auto-focus.prevent
        @keydown="pressKey"
      >
        <div
          ref="list"
          class="choice-list"
          :data-columns="field.states.length > 5 ? 2 : 1"
          :data-authored="material ? '' : undefined"
          :style="{ ...material, '--rows': Math.ceil(field.states.length / 2) }"
        >
          <button
            v-for="(option, index) in field.states"
            :key="index"
            type="button"
            :aria-pressed="index === field.shown"
            :aria-keyshortcuts="digits ? String(index + 1) : undefined"
            @click="choose(index)"
          >
            <Check
              aria-hidden="true"
              class="size-4 shrink-0"
              :class="{ invisible: index !== field.shown }"
            />
            {{ option }}
            <kbd v-if="digits && digitsShown" aria-hidden="true">{{ index + 1 }}</kbd>
          </button>
        </div>
      </PopoverContent>
    </PopoverPortal>
  </PopoverRoot>
</template>

<style scoped>
/* One surface with the button: its material, its edges, and no corner between them on the side where they meet. */
[data-joined="top"] {
  border-top-left-radius: 0;
  border-top-right-radius: 0;
}
[data-joined="bottom"] {
  border-bottom-left-radius: 0;
  border-bottom-right-radius: 0;
}
/* The conversation's fade at its top would fade the button's edge, where the list meets it. */
:global(.transcript-scroll[data-scrolled="true"]:has([data-form-field][data-joined])) {
  --transcript-top-fade: 0px;
}
.choice-list {
  display: grid;
  width: max-content;
  min-width: var(--reka-popover-trigger-width);
  max-width: var(--reka-popover-content-available-width);
  max-height: var(--reka-popover-content-available-height);
  padding: 4px;
  overflow: auto;
  overscroll-behavior: contain;
  /* A shadow, behind the text, at each edge with more rows beyond it: the first two layers scroll along and cover it
     where the rows end. */
  background:
    linear-gradient(var(--at-top) 20px, transparent) top / 100% 24px no-repeat local,
    linear-gradient(to top, var(--at-bottom) 20px, transparent) bottom / 100% 24px no-repeat local,
    linear-gradient(rgb(0 0 0 / 0.5), transparent) top / 100% 16px no-repeat,
    linear-gradient(to top, rgb(0 0 0 / 0.5), transparent) bottom / 100% 16px no-repeat,
    linear-gradient(var(--at-top), var(--at-bottom));
  border: 1px solid var(--story-choice-rim);
  border-radius: 9px;
  color: var(--story-choice-ink);
  font-size: 0.875rem;
  font-weight: 600;
  line-height: 1.3;
}
.choice-list[data-columns="2"] {
  grid-template-columns: repeat(2, minmax(0, 1fr));
  grid-template-rows: repeat(var(--rows), auto);
  grid-auto-flow: column;
}
[data-side="top"] > .choice-list {
  --at-top: var(--story-choice-bottom);
  --at-bottom: var(--story-choice-top);
  border-bottom: 0;
}
[data-side="bottom"] > .choice-list {
  --at-top: var(--story-choice-top);
  --at-bottom: var(--story-choice-bottom);
  border-top: 0;
}
/* A list of one column is as wide as its button or a little wider; both its lower corners meet the button's row. */
[data-side="top"][data-align="start"] > .choice-list,
[data-side="top"] > .choice-list[data-columns="1"] {
  border-bottom-left-radius: 0;
}
[data-side="top"][data-align="end"] > .choice-list,
[data-side="top"] > .choice-list[data-columns="1"] {
  border-bottom-right-radius: 0;
}
[data-side="bottom"][data-align="start"] > .choice-list,
[data-side="bottom"] > .choice-list[data-columns="1"] {
  border-top-left-radius: 0;
}
[data-side="bottom"][data-align="end"] > .choice-list,
[data-side="bottom"] > .choice-list[data-columns="1"] {
  border-top-right-radius: 0;
}
.choice-list button {
  display: flex;
  min-width: 0;
  min-height: 44px;
  align-items: center;
  gap: 7px;
  padding: 6px 12px 6px 8px;
  border-radius: 6px;
  overflow-wrap: anywhere;
  text-align: left;
  cursor: pointer;
}
/* In an authored colour the tick alone marks it: a tint towards the lettering would make it harder to read. */
.choice-list:where(:not([data-authored])) button[aria-pressed="true"] {
  background: color-mix(in srgb, currentColor 17%, transparent);
}
@media (any-hover: hover) {
  .choice-list button:hover {
    background: var(--story-choice-hover-bottom);
  }
}
.choice-list button:active {
  background: var(--story-choice-pressed);
}
.choice-list button:focus-visible {
  outline: 2px solid currentColor;
  outline-offset: -3px;
}
.choice-list kbd {
  margin-left: auto;
  font-size: 0.8rem;
}
@media (prefers-reduced-motion: no-preference) {
  [data-side="top"] > .choice-list {
    animation: open-upwards 180ms ease;
  }
  [data-side="bottom"] > .choice-list {
    animation: open-downwards 180ms ease;
  }
}
@keyframes open-upwards {
  from {
    clip-path: inset(100% 0 0);
  }
  to {
    clip-path: inset(0);
  }
}
@keyframes open-downwards {
  from {
    clip-path: inset(0 0 100%);
  }
  to {
    clip-path: inset(0);
  }
}
</style>
