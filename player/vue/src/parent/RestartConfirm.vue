<script setup lang="ts">
import DialogActions from "@/components/DialogActions.vue";
import { ref } from "vue";
import { Button } from "@/components/ui/button";
import Dialog from "@/components/ui/dialog/Dialog.vue";
import DialogContent from "@/components/ui/dialog/DialogContent.vue";
import DialogDescription from "@/components/ui/dialog/DialogDescription.vue";
import DialogHeader from "@/components/ui/dialog/DialogHeader.vue";
import DialogTitle from "@/components/ui/dialog/DialogTitle.vue";

// The hallway's Restart asks once (owner, 89087 on #5853): Cancel has focus first, as the session it replaces does not
// come back; Cancel, Escape and closing decline. Its buttons end the row, the way out before the action, stacked action
// on top where they do not fit (owner, 86793 on #5800).
// Its title names `room` where the hallway shows both rooms (114401 on #6151); without `room`, the Tease.
const open = defineModel<boolean>("open", { default: false });
const { room } = defineProps<{ room?: "normal" | "debug" }>();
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
      data-restart-confirm
      @open-auto-focus="focusCancel"
    >
      <DialogHeader class="text-left">
        <DialogTitle v-if="room === 'normal'">Restart the Playroom's session?</DialogTitle>
        <DialogTitle v-else-if="room === 'debug'">Restart the Debug room's session?</DialogTitle>
        <DialogTitle v-else>Restart this Tease?</DialogTitle>
        <DialogDescription>
          This ends your current session. Your saved data won't be lost.
        </DialogDescription>
      </DialogHeader>
      <DialogActions>
        <Button
          ref="cancel"
          variant="outline"
          class="min-h-11"
          data-restart-confirm-cancel
          @click="$emit('answer', false)"
        >
          Cancel
        </Button>
        <Button class="min-h-11" data-restart-confirm-restart @click="$emit('answer', true)">
          Restart session
        </Button>
      </DialogActions>
    </DialogContent>
  </Dialog>
</template>
