<script setup lang="ts">
import DialogActions from "@/components/DialogActions.vue";
import { ref, useId } from "vue";
import { Star } from "@lucide/vue";
import { RadioGroupItem, RadioGroupRoot } from "reka-ui";
import { Button } from "@/components/ui/button";
import Dialog from "@/components/ui/dialog/Dialog.vue";
import DialogContent from "@/components/ui/dialog/DialogContent.vue";
import DialogDescription from "@/components/ui/dialog/DialogDescription.vue";
import DialogHeader from "@/components/ui/dialog/DialogHeader.vue";
import DialogTitle from "@/components/ui/dialog/DialogTitle.vue";
import { Textarea } from "@/components/ui/textarea";

// The pop-up an ordinary end of the session opens (START-RESUME-AND-END-A-SESSION.md "Session end and failure"). Only
// Close, which takes focus, and Escape close it; the start page then shows. In a hosted room Close is Exit, to the
// parent's hallway (`exit`). The review is a placeholder: a rating and a text, sent and stored nowhere.
const open = defineModel<boolean>("open", { required: true });
const props = defineProps<{
  /**
   * In a hosted room, Close is Exit, back to the hallway (89087 on #5853): Exit and Escape `leave`, and the dialog stays
   * as it is until the room goes.
   */
  exit?: { readonly leave: () => void } | null;
}>();

const rating = ref(0);
const review = ref("");
const reviewId = useId();
const closeButton = ref<InstanceType<typeof Button> | null>(null);
function focusClose(event: Event) {
  event.preventDefault();
  // EVIDENCE: invariant: `Button` without `as-child` renders one root `<button>`, which Vue exposes as `$el`.
  (closeButton.value?.$el as HTMLElement | undefined)?.focus();
}
// Opened without a trigger, the dialog has nowhere to return focus; the start page that follows takes it.
function keepFocus(event: Event) {
  event.preventDefault();
}
// In a hosted room, Escape is Exit too, which leaves the room before anything closes.
function exitOnEscape(event: KeyboardEvent) {
  if (!props.exit) return;
  event.preventDefault();
  props.exit.leave();
}
</script>

<template>
  <Dialog v-model:open="open">
    <DialogContent
      class="max-h-[calc(100dvh-2rem)] overflow-y-auto"
      :show-close-button="false"
      data-session-end-dialog
      @interact-outside.prevent
      @open-auto-focus="focusClose"
      @close-auto-focus="keepFocus"
      @escape-key-down="exitOnEscape"
    >
      <DialogHeader>
        <DialogTitle>The end</DialogTitle>
      </DialogHeader>

      <div class="grid gap-3" data-session-end-review>
        <!-- The stars in px: targets, not text, so a larger text size does not widen the row past the window. -->
        <RadioGroupRoot
          v-model="rating"
          orientation="horizontal"
          aria-label="Rating"
          class="flex gap-1"
          data-session-end-rating
        >
          <RadioGroupItem
            v-for="star in 5"
            :key="star"
            :value="star"
            :aria-label="star === 1 ? '1 star' : `${star} stars`"
            class="grid size-[44px] place-items-center rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring"
            data-session-end-star
          >
            <Star
              class="size-[28px]"
              :class="star <= rating ? 'fill-primary text-primary' : 'text-muted-foreground'"
              aria-hidden="true"
            />
          </RadioGroupItem>
        </RadioGroupRoot>
        <div class="grid gap-2">
          <label :for="reviewId" class="text-sm font-medium">Write a review (optional)</label>
          <Textarea :id="reviewId" v-model="review" data-session-end-review-text />
        </div>
        <div class="grid justify-items-start gap-1">
          <Button variant="outline" class="min-h-11" disabled data-session-end-send>
            Send review
          </Button>
          <DialogDescription data-session-end-review-note>
            Sending reviews will be possible once TeaseScript has its website.
          </DialogDescription>
        </div>
      </div>

      <DialogActions>
        <Button
          ref="closeButton"
          class="min-h-11"
          data-session-end-close
          @click="exit ? exit.leave() : (open = false)"
          >{{ exit ? "Exit" : "Close" }}</Button
        >
      </DialogActions>
    </DialogContent>
  </Dialog>
</template>
