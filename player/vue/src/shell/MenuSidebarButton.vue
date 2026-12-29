<script setup lang="ts">
import { ref } from "vue";
import { useResizeObserver } from "@vueuse/core";
import SidebarMenuButton from "@/components/ui/sidebar/SidebarMenuButton.vue";
import Tooltip from "@/components/ui/tooltip/Tooltip.vue";
import TooltipTrigger from "@/components/ui/tooltip/TooltipTrigger.vue";
import TooltipContent from "@/components/ui/tooltip/TooltipContent.vue";

defineOptions({ inheritAttrs: false });
// `iconOnly`: the name is the tooltip's and the accessible name alone, as for the Settings gear (owner, 2026-12-15).
const props = defineProps<{ label: string; iconOnly?: boolean }>();
const labelElement = ref<HTMLElement | null>(null);
const truncated = ref(false);
useResizeObserver(labelElement, () => {
  const element = labelElement.value;
  truncated.value = !!element && element.scrollWidth > element.clientWidth;
});
</script>

<template>
  <Tooltip :disabled="!props.iconOnly && !truncated">
    <TooltipTrigger as-child>
      <SidebarMenuButton
        v-bind="$attrs"
        :aria-label="label"
        :class="iconOnly ? 'player-control-square w-auto shrink-0 justify-center' : undefined"
      >
        <slot /><span v-if="!iconOnly" ref="labelElement" data-launcher-label>{{ label }}</span>
      </SidebarMenuButton>
    </TooltipTrigger>
    <!-- Above an icon-only button: to its right lies Exit in the same row. -->
    <TooltipContent :side="iconOnly ? 'top' : 'right'">{{ label }}</TooltipContent>
  </Tooltip>
</template>
