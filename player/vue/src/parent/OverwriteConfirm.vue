<script setup lang="ts">
import DialogActions from "@/components/DialogActions.vue";
import { ref } from "vue";
import { Button } from "@/components/ui/button";
import Dialog from "@/components/ui/dialog/Dialog.vue";
import DialogContent from "@/components/ui/dialog/DialogContent.vue";
import DialogDescription from "@/components/ui/dialog/DialogDescription.vue";
import DialogHeader from "@/components/ui/dialog/DialogHeader.vue";
import DialogTitle from "@/components/ui/dialog/DialogTitle.vue";

// Debug on in a hosted Playroom over a Debug room that keeps a session asks first, on the parent page above the frame,
// in the words of the Playroom's own warning (DEBUGGER.md "Debug room"). Cancel has focus first, as the debug session
// does not come back; Cancel, Escape and closing decline. Its buttons end the row, the way out before the action,
// stacked action on top where they do not fit (owner, 86793 on #5800).
const open = defineModel<boolean>("open", { default: false });
defineEmits<{ answer: [confirmed: boolean] }>();
const cancel = ref<InstanceType<typeof Button> | null>(null);
function focusCancel(event: Event) {
  event.preventDefault();
  const element: unknown = cancel.value?.$el;
  if (element instanceof HTMLElement) element.focus();
}
</script>

<template>
  <Dialog v-model:open="open">
    <DialogContent
      :show-close-button="false"
      class="sm:max-w-sm"
      data-overwrite-confirm
      @open-auto-focus="focusCancel"
    >
      <DialogHeader class="text-left">
        <DialogTitle>Overwrite the debug session?</DialogTitle>
        <DialogDescription>
          A copy of your normal session replaces the debug session and what it saved. Your normal
          session stays as it is.
        </DialogDescription>
      </DialogHeader>
      <DialogActions>
        <Button
          ref="cancel"
          variant="outline"
          class="min-h-11"
          data-overwrite-confirm-cancel
          @click="$emit('answer', false)"
        >
          Cancel
        </Button>
        <Button
          variant="destructive"
          class="min-h-11"
          data-overwrite-confirm-overwrite
          @click="$emit('answer', true)"
        >
          Overwrite
        </Button>
      </DialogActions>
    </DialogContent>
  </Dialog>
</template>
