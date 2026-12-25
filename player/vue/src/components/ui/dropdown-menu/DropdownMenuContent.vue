<script setup lang="ts">
import ScrollArea from "@/components/ui/scroll-area/ScrollArea.vue";
import { definedProps } from "@/lib/definedProps";
import type {
  DropdownMenuContentEmits,
  DropdownMenuContentProps,
  PointerDownOutsideEvent,
} from "reka-ui";
import type { HTMLAttributes } from "vue";
import { reactiveOmit } from "@vueuse/core";
import {
  DropdownMenuContent,
  DropdownMenuPortal,
  injectDropdownMenuRootContext,
  useForwardPropsEmits,
} from "reka-ui";
import { keepNewFocus } from "@/components/ui/keepNewFocus";
import { cn } from "@/lib/utils";

defineOptions({ inheritAttrs: false });

const props = withDefaults(
  defineProps<DropdownMenuContentProps & { class?: HTMLAttributes["class"] }>(),
  { sideOffset: 4 },
);
const emits = defineEmits<DropdownMenuContentEmits>();

const delegatedProps = reactiveOmit(props, "class");

const forwarded = useForwardPropsEmits(delegatedProps, emits);

const menu = injectDropdownMenuRootContext();
let rightClicked = false;
function noteButton({ detail: { originalEvent } }: PointerDownOutsideEvent) {
  rightClicked =
    originalEvent.button === 2 || (originalEvent.button === 0 && originalEvent.ctrlKey);
}
// Reka's own return of the focus, which waits a turn and spares a right click, but looks first whether something has the
// focus by then: a menu without an exit animation is gone before the press that closed it moves the focus, too early
// for `keepNewFocus` (#7898).
function returnFocus(event: Event) {
  const spared = rightClicked;
  rightClicked = false;
  if (event.defaultPrevented) return;
  event.preventDefault();
  if (spared) return;
  setTimeout(() => {
    if (document.activeElement === document.body) menu.triggerElement.value?.focus();
  });
}
</script>

<template>
  <DropdownMenuPortal>
    <DropdownMenuContent
      data-slot="dropdown-menu-content"
      @close-auto-focus="keepNewFocus"
      v-bind="definedProps({ ...$attrs, ...forwarded })"
      v-on="{ pointerDownOutside: noteButton, closeAutoFocus: returnFocus }"
      :class="
        cn(
          'bg-popover text-popover-foreground data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95 data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 z-50 max-h-(--reka-dropdown-menu-content-available-height) min-w-[8rem] origin-(--reka-dropdown-menu-content-transform-origin) overflow-hidden rounded-md border p-1 shadow-md',
          props.class,
        )
      "
    >
      <ScrollArea
        viewport-class="max-h-[calc(var(--reka-dropdown-menu-content-available-height)-0.5rem-2px)]"
        :viewport-attrs="{ tabindex: -1 }"
      >
        <slot />
      </ScrollArea>
    </DropdownMenuContent>
  </DropdownMenuPortal>
</template>
