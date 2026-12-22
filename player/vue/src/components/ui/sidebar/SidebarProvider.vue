<script setup lang="ts">
import type { HTMLAttributes, Ref } from "vue";
import { useEventListener, useMediaQuery, useVModel } from "@vueuse/core";
import { TooltipProvider } from "reka-ui";
import { computed, ref } from "vue";
import { cn, isTextEditingTarget } from "@/lib/utils";
import {
  provideSidebarContext,
  SIDEBAR_KEYBOARD_SHORTCUT,
  SIDEBAR_WIDTH,
  SIDEBAR_WIDTH_ICON,
} from "./utils";

const props = withDefaults(
  defineProps<{
    defaultOpen?: boolean;
    responsive?: boolean;
    open?: boolean | undefined;
    tooltipDelayDuration?: number;
    tooltipSkipDelayDuration?: number;
    tooltipIgnoreNonKeyboardFocus?: boolean;
    class?: HTMLAttributes["class"];
  }>(),
  {
    defaultOpen: true,
    open: undefined,
    responsive: true,
    tooltipDelayDuration: 0,
    tooltipSkipDelayDuration: 300,
    tooltipIgnoreNonKeyboardFocus: false,
  },
);

const emits = defineEmits<{ "update:open": [open: boolean] }>();

const mobileViewport = useMediaQuery("(max-width: 768px)");
const isMobile = computed(() => props.responsive && mobileViewport.value);
const openMobile = ref(false);

// EVIDENCE: invariant: a boolean: a bound `open`, else `defaultOpen ?? false`; the one caller never binds `open`.
const open = useVModel(props, "open", emits, {
  defaultValue: props.defaultOpen ?? false,
  // EVIDENCE: external contract: `useVModel` types `passive` as a literal only; both modes fit the result type above.
  passive: (props.open === undefined) as false,
}) as Ref<boolean>;

function setOpen(value: boolean) {
  open.value = value; // emits('update:open', value)

  // The development preview deliberately keeps state in memory only.
}

function setOpenMobile(value: boolean) {
  openMobile.value = value;
}

// Helper to toggle the sidebar.
function toggleSidebar() {
  return isMobile.value ? setOpenMobile(!openMobile.value) : setOpen(!open.value);
}

useEventListener("keydown", (event: KeyboardEvent) => {
  // Typing in the composer or another text field must not toggle the sidebar.
  if (
    event.key === SIDEBAR_KEYBOARD_SHORTCUT &&
    (event.metaKey || event.ctrlKey) &&
    !isTextEditingTarget(event.target)
  ) {
    event.preventDefault();
    toggleSidebar();
  }
});

// We add a state so that we can do data-state="expanded" or "collapsed".
// This makes it easier to style the sidebar with Tailwind classes.
const state = computed(() => (open.value ? "expanded" : "collapsed"));

provideSidebarContext({ state, open, setOpen, isMobile, openMobile, setOpenMobile, toggleSidebar });
</script>

<template>
  <TooltipProvider
    :delay-duration="props.tooltipDelayDuration"
    :skip-delay-duration="props.tooltipSkipDelayDuration"
    :ignore-non-keyboard-focus="props.tooltipIgnoreNonKeyboardFocus"
  >
    <div
      data-slot="sidebar-wrapper"
      :style="{ '--sidebar-width': SIDEBAR_WIDTH, '--sidebar-width-icon': SIDEBAR_WIDTH_ICON }"
      :class="
        cn(
          'group/sidebar-wrapper has-data-[variant=inset]:bg-sidebar flex min-h-svh w-full',
          props.class,
        )
      "
      v-bind="$attrs"
    >
      <slot />
    </div>
  </TooltipProvider>
</template>
