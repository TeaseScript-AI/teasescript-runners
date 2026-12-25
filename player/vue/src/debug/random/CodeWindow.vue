<script setup lang="ts">
import ScrollArea from "@/components/ui/scroll-area/ScrollArea.vue";

defineProps<{ label: string }>();
</script>

<template>
  <ScrollArea
    type="auto"
    both
    :label="label"
    class="grid grid-rows-[minmax(0,1fr)] rounded-[inherit]"
    viewport-class="min-h-0 h-auto! overscroll-contain [container-type:inline-size]"
    content-class="grid w-max min-w-full"
    data-code-window
  >
    <slot />
  </ScrollArea>
</template>

<style>
[data-code-window] {
  --inset: 0px;
}
[data-random-draw-picker] [data-code-window] {
  --inset: 1rem;
}
[data-code-window] [data-reka-scroll-area-viewport] > div {
  --window-width: calc(100cqi - 2 * var(--inset));
  padding: var(--inset);
  min-width: 100% !important;
  width: max-content;
}
[data-random-draw-picker] [data-reka-scroll-area-viewport] > div {
  gap: 1rem;
}
[data-random-draw-picker] [data-reka-scroll-area-viewport] > div > :not([data-random-draw-source]) {
  width: var(--window-width);
  position: sticky;
  left: var(--inset);
}
[data-random-draw-picker] [data-random-draw-next] {
  background: var(--theme-surface-raised);
}
[data-random-draw-picker] [data-random-draw-next-option][data-state="checked"] {
  background: var(--theme-surface-floating);
}
</style>
