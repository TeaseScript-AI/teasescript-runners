<script setup lang="ts">
import DialogActions from "@/components/DialogActions.vue";
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { Copy } from "@lucide/vue";
import { Button } from "@/components/ui/button";
import Dialog from "@/components/ui/dialog/Dialog.vue";
import DialogContent from "@/components/ui/dialog/DialogContent.vue";
import DialogDescription from "@/components/ui/dialog/DialogDescription.vue";
import DialogHeader from "@/components/ui/dialog/DialogHeader.vue";
import DialogTitle from "@/components/ui/dialog/DialogTitle.vue";
import { Textarea } from "@/components/ui/textarea";
import { playerBuildIdentity } from "../../../build-identity.js";
import { restartReport, type LossRecord } from "../session/activation/restarts.js";

// The restart rows' Details (#5955, owner 92576; docs/ui/playroom-ui/START-RESUME-AND-END-A-SESSION.md "Session end
// and failure"): one read-only field with everything Copy copies. Copy leaves the dialog open; where the browser
// refuses, the text is selected for copying by hand, as `ExportTextDialog` does.
const props = defineProps<{ log: readonly LossRecord[] }>();
const open = defineModel<boolean>("open", { required: true });

const report = computed(() => restartReport(props.log, playerBuildIdentity));
const textArea = ref<InstanceType<typeof Textarea> | null>(null);
const copyStatus = ref<"" | "copied" | "failed">("");
// Opened from a row's Details, without a trigger of its own: focus goes back to the Details clicked, by pointer or key,
// when it closes, also where the browser does not focus a clicked button (Safari), else to the focused notice action,
// else to the bell. Each opening shows its report as not yet copied.
let opener: HTMLElement | null = null;
let clicked: HTMLElement | null = null;
const rememberClick = (event: MouseEvent) => {
  const action =
    event.target instanceof Element ? event.target.closest("[data-notice-action]") : null;
  if (action instanceof HTMLElement) clicked = action;
};
onMounted(() => document.addEventListener("click", rememberClick, true));
onBeforeUnmount(() => document.removeEventListener("click", rememberClick, true));
watch(open, (shown) => {
  if (!shown) return;
  const focused = document.activeElement;
  opener =
    clicked ??
    (focused instanceof HTMLElement && focused.matches("[data-notice-action]") ? focused : null);
  clicked = null;
  copyStatus.value = "";
});
function returnFocus(event: Event) {
  if (event.defaultPrevented) return;
  event.preventDefault();
  const target = opener?.isConnected
    ? opener
    : document.querySelector<HTMLElement>("[data-notification-bell]");
  target?.focus();
}
let mounted = true;
onBeforeUnmount(() => (mounted = false));

async function copyReport() {
  copyStatus.value = "";
  let copied: boolean;
  try {
    await navigator.clipboard.writeText(report.value);
    copied = true;
  } catch {
    copied = false;
  }
  if (!mounted) return;
  if (!copied) {
    const element: unknown = textArea.value?.$el;
    if (element instanceof HTMLTextAreaElement) {
      element.focus();
      element.select();
      copied = document.execCommand("copy");
    }
  }
  copyStatus.value = copied ? "copied" : "failed";
}
</script>

<template>
  <Dialog v-model:open="open">
    <DialogContent
      class="flex max-h-[calc(100dvh-2rem)] flex-col sm:max-w-2xl"
      :show-close-button="false"
      data-restart-details
      @close-auto-focus="returnFocus"
    >
      <DialogHeader>
        <DialogTitle>Error details</DialogTitle>
        <DialogDescription class="text-foreground">
          Copy these details if you report this problem.
        </DialogDescription>
      </DialogHeader>
      <!-- The field scrolls, so Copy, Close and the status stay in view however long the history. -->
      <div class="-mx-1 grid min-h-0 flex-1 overflow-y-auto px-1" data-restart-details-body>
        <Textarea
          ref="textArea"
          :model-value="report"
          readonly
          rows="12"
          spellcheck="false"
          aria-label="Text to copy"
          variant="code"
          data-restart-details-report
          class="field-sizing-content resize-none"
        />
      </div>
      <DialogActions>
        <Button variant="outline" class="min-h-11" @click="open = false">Close</Button>
        <Button class="min-h-11" data-restart-details-copy @click="copyReport">
          <Copy />
          Copy
        </Button>
      </DialogActions>
      <!-- One line stays reserved, so the dialog does not move when a short status appears. -->
      <p role="status" class="min-h-5 text-sm" data-restart-details-status>
        {{
          copyStatus === "copied"
            ? "Copied."
            : copyStatus === "failed"
              ? "Could not copy. The text is selected, so copy it by hand."
              : ""
        }}
      </p>
    </DialogContent>
  </Dialog>
</template>
