<script setup lang="ts">
import DialogActions from "@/components/DialogActions.vue";
import { ref } from "vue";
import { Button } from "@/components/ui/button";
import Dialog from "@/components/ui/dialog/Dialog.vue";
import DialogContent from "@/components/ui/dialog/DialogContent.vue";
import DialogDescription from "@/components/ui/dialog/DialogDescription.vue";
import DialogHeader from "@/components/ui/dialog/DialogHeader.vue";
import DialogTitle from "@/components/ui/dialog/DialogTitle.vue";

// Clear's question on a hosted Playroom's parent page, in the words of the Playroom's own Settings, or the Debug room's
// under its own title (a proposal, 97821 on #6097). Cancel has focus first, as it cannot be undone; Cancel, Escape and
// closing decline. Its buttons end the row, the way out before the action, stacked action on top where they do not fit
// (owner, 86793 on #5800).
const open = defineModel<boolean>("open", { default: false });
const { room = "normal" } = defineProps<{ room?: "normal" | "debug" }>();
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
      data-parent-confirm
      @open-auto-focus="focusCancel"
    >
      <template v-if="room === 'debug'">
        <DialogHeader class="text-left">
          <DialogTitle>Clear the Debug room?</DialogTitle>
          <DialogDescription>
            Your session and saved data will be deleted, and you'll start from zero. This can't be
            undone.
          </DialogDescription>
        </DialogHeader>
      </template>
      <template v-else>
        <DialogTitle class="sr-only">Saved data</DialogTitle>
        <DialogDescription class="text-sm text-foreground">
          Clear all saved data for this Tease? This can't be undone.
        </DialogDescription>
      </template>
      <DialogActions>
        <Button
          ref="cancel"
          variant="outline"
          class="min-h-11"
          data-parent-confirm-cancel
          @click="$emit('answer', false)"
        >
          Cancel
        </Button>
        <Button
          variant="destructive"
          class="min-h-11"
          data-parent-confirm-clear
          @click="$emit('answer', true)"
        >
          Clear
        </Button>
      </DialogActions>
    </DialogContent>
  </Dialog>
</template>
