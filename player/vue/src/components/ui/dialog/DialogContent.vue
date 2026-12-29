<script setup lang="ts">
import { definedProps } from "@/lib/definedProps";
import type { DialogContentEmits, DialogContentProps } from "reka-ui";
import type { HTMLAttributes } from "vue";
import { X } from "@lucide/vue";
import { reactiveOmit } from "@vueuse/core";
import { DialogClose, DialogContent, DialogPortal, useForwardPropsEmits } from "reka-ui";
import { keepNewFocus } from "@/components/ui/keepNewFocus";
import { cn } from "@/lib/utils";
import DialogOverlay from "./DialogOverlay.vue";

defineOptions({ inheritAttrs: false });

const props = withDefaults(
  defineProps<
    DialogContentProps & {
      class?: HTMLAttributes["class"];
      showCloseButton?: boolean;
      /** Where the overlay goes instead of beside the content, under what must stay above it. */
      overlayTarget?: HTMLElement | null | undefined;
    }
  >(),
  { showCloseButton: true },
);
const emits = defineEmits<DialogContentEmits>();

const delegatedProps = reactiveOmit(props, "class", "overlayTarget");

const forwarded = useForwardPropsEmits(delegatedProps, emits);
</script>

<template>
  <DialogPortal v-if="overlayTarget" :to="overlayTarget">
    <DialogOverlay />
  </DialogPortal>
  <DialogPortal>
    <DialogOverlay v-if="!overlayTarget" />
    <!-- The box's margin, padding and Close in px, so a larger browser font gives its room to the content; one column
         no wider than the box, so a control too wide for it cannot widen the title and text around it (#7268). -->
    <DialogContent
      data-slot="dialog-content"
      @close-auto-focus="keepNewFocus"
      v-bind="definedProps({ ...$attrs, ...forwarded })"
      :class="
        cn(
          'bg-background data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95 fixed top-[50%] left-[50%] z-50 grid w-full max-w-[calc(100%-32px)] grid-cols-[minmax(0,1fr)] translate-x-[-50%] translate-y-[-50%] gap-4 rounded-lg border p-(--dialog-padding) [--dialog-padding:24px] text-pretty shadow-lg duration-200 sm:max-w-lg',
          props.class,
        )
      "
    >
      <slot />

      <!-- A 32px button, centred where the 16px icon alone was, whose target reaches 4px further on every side. -->
      <DialogClose
        v-if="showCloseButton"
        data-slot="dialog-close"
        class="ring-offset-background focus:ring-ring data-[state=open]:bg-accent data-[state=open]:text-muted-foreground absolute top-[8px] right-[8px] grid size-[32px] place-items-center rounded-md opacity-70 before:absolute before:-inset-[4px] transition-opacity hover:opacity-100 focus:ring-2 focus:ring-offset-2 focus:outline-hidden disabled:pointer-events-none [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-[20px]"
      >
        <X />
        <span class="sr-only">Close</span>
      </DialogClose>
    </DialogContent>
  </DialogPortal>
</template>
