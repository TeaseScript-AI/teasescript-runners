<script setup lang="ts">
import DialogActions from "@/components/DialogActions.vue";
import { computed } from "vue";
import { Button } from "@/components/ui/button";
import Collapsible from "@/components/ui/collapsible/Collapsible.vue";
import CollapsibleContent from "@/components/ui/collapsible/CollapsibleContent.vue";
import CollapsibleDisclosure from "@/components/ui/collapsible/CollapsibleDisclosure.vue";
import Dialog from "@/components/ui/dialog/Dialog.vue";
import DialogContent from "@/components/ui/dialog/DialogContent.vue";
import DialogDescription from "@/components/ui/dialog/DialogDescription.vue";
import DialogHeader from "@/components/ui/dialog/DialogHeader.vue";
import DialogTitle from "@/components/ui/dialog/DialogTitle.vue";
import type { PlayerDebugCall } from "../../../runtime/runtime-view.js";
import { technicalCallPath, technicalDuration } from "./technical-details.js";

// The wait dialog (docs/ui/playroom-ui/START-RESUME-AND-END-A-SESSION.md "Session end and failure"): that this Tease does not answer, honest that
// it may be working or stuck, with the stop dialog's frame and collapsed Technical details. Keep waiting takes focus;
// it and Escape close it, not a click beside it. Its host closes it once the answer arrives.
const props = defineProps<{
  /** The op the Worker has not answered. */
  op: string;
  /** How long the page was shown while it waited. */
  waitedMs: number;
  /** Where the session last waited (`playerLastKnownPlace`), or `null`. */
  place: { readonly path: string; readonly line: number } | null;
  /** The calls of the session's publication, when it has a call view (`playerRuntimeCalls`), or `null`. */
  calls: readonly PlayerDebugCall[] | null;
}>();
const open = defineModel<boolean>("open", { required: true });
const emit = defineEmits<{ stop: [] }>();

const waited = computed(() => `${technicalDuration(props.waitedMs)} while the page was shown`);
const callPath = computed(() => (props.calls === null ? null : technicalCallPath(props.calls)));
let stopped = false;
function stop() {
  stopped = true;
  open.value = false;
  emit("stop");
}
function focusKeepWaiting(event: Event) {
  event.preventDefault();
  document.querySelector<HTMLElement>("[data-session-wait-keep]")?.focus();
}
// After Stop the start page takes focus; otherwise the primitive gives it back to what had it before.
function returnFocus(event: Event) {
  if (stopped) event.preventDefault();
}
</script>

<template>
  <Dialog v-model:open="open">
    <DialogContent
      class="max-h-[calc(100dvh-2rem)] overflow-y-auto"
      :show-close-button="false"
      data-session-wait-dialog
      @interact-outside.prevent
      @open-auto-focus="focusKeepWaiting"
      @close-auto-focus="returnFocus"
    >
      <DialogHeader>
        <DialogTitle>This Tease is taking a long time</DialogTitle>
        <DialogDescription class="text-foreground" data-session-wait-summary>
          It may still be working. Stopping ends this session and you can't continue it.
        </DialogDescription>
      </DialogHeader>

      <Collapsible class="grid gap-2">
        <CollapsibleDisclosure data-session-wait-technical-toggle
          >Technical details</CollapsibleDisclosure
        >
        <CollapsibleContent>
          <div class="grid gap-2 text-xs" data-session-wait-technical>
            <p class="flex min-w-0 gap-2">
              <span class="shrink-0 text-muted-foreground">Operation</span>
              <code class="min-w-0 font-mono break-words" data-session-wait-op>{{ op }}</code>
            </p>
            <p class="flex min-w-0 gap-2">
              <span class="shrink-0 text-muted-foreground">Waited</span>
              <span class="min-w-0 break-words" data-session-wait-waited>{{ waited }}</span>
            </p>
            <p v-if="place" class="flex min-w-0 gap-2">
              <span class="shrink-0 text-muted-foreground">Last known line</span>
              <span class="min-w-0 font-mono break-words" data-session-wait-place
                >{{ place.path }}, line {{ place.line }}</span
              >
            </p>
            <p v-if="callPath" class="flex min-w-0 gap-2">
              <span class="shrink-0 text-muted-foreground">Call path</span>
              <span class="min-w-0 break-words font-mono" data-session-wait-calls>{{
                callPath
              }}</span>
            </p>
          </div>
        </CollapsibleContent>
      </Collapsible>

      <DialogActions>
        <Button variant="outline" class="min-h-11" data-session-wait-stop @click="stop">
          Stop this Tease
        </Button>
        <Button class="min-h-11" data-session-wait-keep @click="open = false">Keep waiting</Button>
      </DialogActions>
    </DialogContent>
  </Dialog>
</template>
