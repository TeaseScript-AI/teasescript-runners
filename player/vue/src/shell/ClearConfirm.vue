<script setup lang="ts">
import DialogActions from "@/components/DialogActions.vue";
import { ref } from "vue";
import { Button } from "@/components/ui/button";
import Dialog from "@/components/ui/dialog/Dialog.vue";
import DialogContent from "@/components/ui/dialog/DialogContent.vue";
import DialogDescription from "@/components/ui/dialog/DialogDescription.vue";
import DialogHeader from "@/components/ui/dialog/DialogHeader.vue";
import DialogTitle from "@/components/ui/dialog/DialogTitle.vue";

// Clear's one question, of the hallway and of Settings in either room (156207 on #8059): it names the session where one
// the player can go on with goes too, as the Debug room's always does (97821 on #6097). Cancel has focus first, as it
// cannot be undone; Cancel, Escape and closing decline.
const open = defineModel<boolean>("open", { default: false });
defineProps<{ room: "normal" | "debug"; endsSession: boolean }>();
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
      data-clear-saved-data-question
      @open-auto-focus="focusCancel"
    >
      <template v-if="room === 'debug' || endsSession">
        <DialogHeader class="text-left">
          <DialogTitle v-if="room === 'debug'">Clear the Debug room?</DialogTitle>
          <DialogTitle v-else>Clear all saved data for this Tease?</DialogTitle>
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
          data-clear-saved-data-cancel
          @click="$emit('answer', false)"
        >
          Cancel
        </Button>
        <Button
          variant="destructive"
          class="min-h-11"
          data-clear-saved-data-confirm
          @click="$emit('answer', true)"
        >
          Clear
        </Button>
      </DialogActions>
    </DialogContent>
  </Dialog>
</template>
