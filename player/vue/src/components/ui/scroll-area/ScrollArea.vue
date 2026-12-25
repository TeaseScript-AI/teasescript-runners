<script setup lang="ts">
import {
  ScrollAreaCorner,
  ScrollAreaRoot,
  ScrollAreaViewport,
  type ScrollAreaRootProps,
} from "reka-ui";
import { onMounted, ref, watch, type HTMLAttributes } from "vue";
import { useEventListener } from "@vueuse/core";
import ScrollBar from "./ScrollBar.vue";

// shadcn-vue ScrollArea composition, with viewport access for virtualized and
// retained content. Reka owns dragging, wheel/touch input and thumb measurement.
const props = withDefaults(
  defineProps<{
    type?: ScrollAreaRootProps["type"];
    orientation?: "vertical" | "horizontal";
    both?: boolean;
    /** The viewport's name for a screen reader while it is a Tab stop; before that it would only be said in passing. */
    label?: string;
    viewportClass?: HTMLAttributes["class"];
    viewportAttrs?: Record<string, unknown>;
    contentClass?: HTMLAttributes["class"];
  }>(),
  { orientation: "vertical", type: "hover" },
);
const emit = defineEmits<{ viewport: [element: HTMLDivElement | null] }>();
const viewport = ref<InstanceType<typeof ScrollAreaViewport> | null>(null);
watch(
  () => viewport.value?.viewportElement,
  (element) => {
    emit("viewport", element instanceof HTMLDivElement ? element : null);
  },
  { flush: "post" },
);
// The viewport is a Tab stop only while its content scrolls (#8635, #8684); Reka makes it one always, and sets its
// `tabindex` over one in `viewportAttrs`, so the element gets it here. One that has the focus stays a stop until the
// next Tab, as Shift+Tab goes round in a dialog only from a stop. -1 and not none: code can still focus it.
const scrolls = ref(false);
function setStop() {
  const element = viewport.value?.viewportElement;
  if (!element) return;
  // Only the way its scroll bars go: across, a clock's soft edge overflows where nothing scrolls it.
  const across = props.both || props.orientation === "horizontal";
  scrolls.value =
    (props.orientation === "vertical" && element.scrollHeight > element.clientHeight) ||
    (across && element.scrollWidth > element.clientWidth);
  element.tabIndex = scrolls.value || element === document.activeElement ? 0 : -1;
}
// A first answer, for a Tab from outside the page, which hears no key of it; it can be an old one by then (#8682).
onMounted(setStop);
// As Tab goes down, before the browser moves the focus: what scrolls can change with no box resized, as where a
// clock's text leaves its ring, so no observer tells of it.
useEventListener(
  window,
  "keydown",
  (event) => {
    if (event.key === "Tab") setStop();
  },
  { capture: true },
);
</script>

<template>
  <ScrollAreaRoot
    class="relative min-h-0 min-w-0 overflow-hidden"
    :type="type"
    data-slot="scroll-area"
  >
    <ScrollAreaViewport
      ref="viewport"
      class="size-full rounded-[inherit] outline-none"
      :class="viewportClass"
      :role="scrolls && label ? 'group' : undefined"
      :aria-label="scrolls ? label : undefined"
      v-bind="viewportAttrs"
      as-child
    >
      <div :class="contentClass"><slot /></div>
    </ScrollAreaViewport>
    <ScrollBar :orientation="orientation" :reveal-on-hover="type === 'scroll'" />
    <ScrollBar v-if="both" orientation="horizontal" />
    <ScrollAreaCorner />
  </ScrollAreaRoot>
</template>

<style scoped>
:deep([data-reka-scroll-area-viewport]:focus-visible) {
  outline: 2px solid var(--focus-ring);
  outline-offset: -2px;
}
</style>
