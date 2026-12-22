<script setup lang="ts">
import DialogActions from "@/components/DialogActions.vue";
import { computed, ref } from "vue";
import { useElementBounding } from "@vueuse/core";
import { Button } from "@/components/ui/button";
import Dialog from "@/components/ui/dialog/Dialog.vue";
import DialogContent from "@/components/ui/dialog/DialogContent.vue";
import DialogHeader from "@/components/ui/dialog/DialogHeader.vue";
import DialogTitle from "@/components/ui/dialog/DialogTitle.vue";

// A script's popup (`showPopup`, docs/ui/playroom-ui/ANSWER-AND-USE-DIALOGS.md
// "Foreground interaction presentation"): its message, which names the
// dialog, and one button outside the chat. Like the end dialog, only the button, which takes focus, and Escape close it,
// not a click beside it; closing it continues the script. While Debug runs it is not modal, so the Debug panel and its
// rewind stay usable beside it: it stands in the middle of the session's `area`, below the drawer of a narrow layout,
// and Escape closes it only from inside. A key held down since before it opened, such as
// the Enter that answered the question before it, does not close it.
const props = defineProps<{
  message: string;
  buttonText: string;
  modal: boolean;
  /** The session's area, which a dialog that is not modal centres on instead of the window. */
  area?: HTMLElement | null;
  /** Whether its button is unavailable, while Debug's rewind holds the session. */
  disabled?: boolean;
}>();
const emit = defineEmits<{ close: [] }>();

const button = ref<InstanceType<typeof Button> | null>(null);
const bounds = useElementBounding(() => (props.modal ? null : (props.area ?? null)));
const placement = computed(() =>
  props.modal || !props.area
    ? undefined
    : {
        left: `${bounds.left.value + bounds.width.value / 2}px`,
        top: `${bounds.top.value + bounds.height.value / 2}px`,
        maxWidth: `min(32rem, ${Math.max(0, bounds.width.value - 32)}px)`,
      },
);
function focusButton(event: Event) {
  event.preventDefault();
  // EVIDENCE: invariant: `Button` without `as-child` renders one root `<button>`, which Vue exposes as `$el`.
  (button.value?.$el as HTMLElement | undefined)?.focus();
}
// Opened by the script, the dialog has no trigger to return focus to; the next interaction takes it.
function keepFocus(event: Event) {
  event.preventDefault();
}
function escape(event: KeyboardEvent) {
  if (
    event.repeat ||
    props.disabled ||
    (!props.modal && !document.activeElement?.closest("[data-popup-dialog]"))
  )
    event.preventDefault();
}
// A repeated Enter would click the button, and a repeated Space would arm it for the key's release.
function heldKey(event: KeyboardEvent) {
  if (event.repeat) event.preventDefault();
}
function close() {
  emit("close");
}
</script>

<template>
  <Dialog :open="true" :modal="modal" @update:open="(open) => !open && close()">
    <DialogContent
      class="max-h-[calc(100dvh-2*var(--player-top-band))] overflow-y-auto"
      :class="{ 'z-[38]': !modal }"
      :style="placement"
      :overlay-target="area"
      :show-close-button="false"
      :aria-describedby="undefined"
      data-popup-dialog
      @interact-outside.prevent
      @escape-key-down="escape"
      @open-auto-focus="focusButton"
      @close-auto-focus="keepFocus"
    >
      <DialogHeader>
        <DialogTitle class="leading-snug break-words whitespace-pre-line" data-popup-message>{{
          message
        }}</DialogTitle>
      </DialogHeader>
      <DialogActions>
        <Button
          ref="button"
          class="min-h-11 whitespace-normal break-words"
          :disabled="disabled"
          data-popup-button
          @keydown="heldKey"
          @click="close"
          >{{ buttonText }}</Button
        >
      </DialogActions>
    </DialogContent>
  </Dialog>
</template>
