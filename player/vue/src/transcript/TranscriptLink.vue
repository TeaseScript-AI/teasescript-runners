<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, useTemplateRef, watch } from "vue";
import { useIntersectionObserver } from "@vueuse/core";
import { injectTooltipProviderContext } from "reka-ui";
import type { PlayerMarkupPiece } from "../../../presentation/message-markup.js";
import Tooltip from "@/components/ui/tooltip/Tooltip.vue";
import TooltipContent from "@/components/ui/tooltip/TooltipContent.vue";
import TooltipTrigger from "@/components/ui/tooltip/TooltipTrigger.vue";
import { useLinkPreview, type PreviewLink } from "./linkPreview";

defineOptions({ inheritAttrs: false });
const props = defineProps<{ piece: PlayerMarkupPiece }>();

const link = useTemplateRef<HTMLAnchorElement>("link");
const address = useTemplateRef<HTMLElement>("address");
const preview = useLinkPreview();
const inView = ref(true);
const self: PreviewLink = {
  eligible: computed(() => props.piece.address !== null && inView.value),
  tooltips: injectTooltipProviderContext(),
};
// In view until the browser says otherwise, so that a screen reader has the address at the moment of the focus.
const considered = computed(() => preview.considers(self));
watch(considered, () => {
  inView.value = true;
});
useIntersectionObserver(
  () => (considered.value ? link.value : null),
  (entries) => {
    inView.value = entries.at(-1)!.isIntersecting;
  },
);
const open = computed(() => preview.shown.value === self);
// Another link's address takes this one's place at once, without the two crossing while this one fades.
const drawn = ref(false);
watch(preview.shown, (now) => {
  if (now !== null) drawn.value = now === self;
});

let anchor: HTMLAnchorElement | null = null;
onMounted(() => {
  anchor = link.value;
  if (anchor !== null) preview.add(anchor, self);
});
onBeforeUnmount(() => {
  if (anchor !== null) preview.remove(anchor, self);
});

const LINE_STEP = 40;
/** Arrow Up and Down scroll an address the window is too low for, and past its end the conversation again. */
function scrollAddress(event: KeyboardEvent) {
  const down = event.key === "ArrowDown";
  if (!open.value || address.value === null || !(down || event.key === "ArrowUp")) return;
  if (event.shiftKey || event.ctrlKey || event.altKey || event.metaKey) return;
  // Firefox measures an address that fits as a pixel taller than its box.
  if (address.value.scrollHeight - address.value.clientHeight <= 1) return;
  const before = address.value.scrollTop;
  address.value.scrollTop += down ? LINE_STEP : -LINE_STEP;
  if (address.value.scrollTop !== before) event.preventDefault();
}
</script>

<template>
  <Tooltip :open="open" @update:open="(next) => next || preview.closed()">
    <TooltipTrigger as-child>
      <a
        v-bind="$attrs"
        ref="link"
        @focus="preview.focus(self)"
        @blur="preview.blur(self)"
        @keydown="scrollAddress"
        >{{ piece.text }}</a
      >
    </TooltipTrigger>
    <TooltipContent
      v-if="drawn && piece.address !== null"
      :aria-label="piece.address"
      :collision-padding="8"
      hide-when-detached
      class="max-w-[min(40rem,var(--reka-tooltip-content-available-width))]"
      data-link-address
      @escape-key-down="preview.dismiss()"
      ><span
        ref="address"
        class="block max-h-[calc(var(--reka-tooltip-content-available-height)-1rem)] overflow-y-auto text-wrap break-all"
        >{{ piece.address }}</span
      ></TooltipContent
    >
  </Tooltip>
</template>
