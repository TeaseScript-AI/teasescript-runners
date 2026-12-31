<script setup lang="ts">
import { computed, nextTick, ref, useId, watch } from "vue";
import DialogActions from "@/components/DialogActions.vue";
import { Bug, Check, Copy, Download } from "@lucide/vue";
import { Button } from "@/components/ui/button";
import Collapsible from "@/components/ui/collapsible/Collapsible.vue";
import CollapsibleContent from "@/components/ui/collapsible/CollapsibleContent.vue";
import CollapsibleDisclosure from "@/components/ui/collapsible/CollapsibleDisclosure.vue";
import Dialog from "@/components/ui/dialog/Dialog.vue";
import DialogContent from "@/components/ui/dialog/DialogContent.vue";
import DialogDescription from "@/components/ui/dialog/DialogDescription.vue";
import DialogHeader from "@/components/ui/dialog/DialogHeader.vue";
import DialogTitle from "@/components/ui/dialog/DialogTitle.vue";
import ScriptLine from "@/components/ScriptLine.vue";
import { Textarea } from "@/components/ui/textarea";
import { saveText, useTextCopy } from "@/lib/takeText";
import { playerBuildIdentity } from "../../../build-identity.js";
import type { BridgeClient } from "../../../engine-bridge/client.js";
import { faultReport } from "./fault-report.js";
import { failurePlace, technicalCallPath, technicalDuration } from "./technical-details.js";
import type { StopOpening } from "./useStopDialog.js";
import { useFailingSource, useStoppedLine } from "./useStoppedLine.js";
import { isOwnFault } from "../../../../src/published-view.js";

// The stop dialog (docs/ui/playroom-ui/START-RESUME-AND-END-A-SESSION.md "Session end and failure"): that a script error, a fault of the
// engine's own, the Playroom's own error or a lost connection stopped the session, in the player's words, with the
// technical details collapsed. A fault of ours offers a report to keep. Open in Debug and the loss's recovery close it
// and hand over; otherwise only Close (Exit over a session it leaves) and Escape close it, not a click beside it.
const props = defineProps<{
  opening: StopOpening;
  /** The engine that colours the failing line. */
  engine: BridgeClient | null;
  /**
   * In a hosted room, Close is Exit, back to the hallway (89198 on #5853), after a lost engine connection too (90528 on
   * #6099): Exit and Escape `leave`, and the dialog stays as it is until the room goes.
   */
  exit?: { readonly leave: () => void } | null;
}>();
const open = defineModel<boolean>("open", { required: true });
const emit = defineEmits<{
  debug: [];
  recover: [];
  /** The dialog of `key` is gone; `handedOver` after Open in Debug or a recovery. */
  closed: [key: number, handedOver: boolean];
}>();

const stop = computed(() => props.opening.stop);
const loss = computed(() => (stop.value.kind === "loss" ? stop.value : null));
const exception = computed(() => (stop.value.kind === "playroom" ? stop.value.exception : null));
const runFacts = computed(() =>
  stop.value.kind === "failure" || stop.value.kind === "left" ? stop.value.facts : null,
);
const runFailure = computed(() => runFacts.value?.failure ?? null);
const lossFacts = computed(() =>
  stop.value.kind === "loss" || stop.value.kind === "playroom" ? stop.value.workerLoss : null,
);
const ours = computed(() => runFailure.value !== null && isOwnFault(runFailure.value));
const debugAvailable = computed(() => stop.value.kind === "failure" && stop.value.debugAvailable);
/** Whether closing it leaves the session behind it. */
const leaves = computed(
  () => loss.value?.sessionShown || (ours.value && stop.value.kind === "failure"),
);
const title = computed((): string => {
  switch (stop.value.kind) {
    case "loss":
      return "The session stopped unexpectedly";
    case "playroom":
      return "The Playroom ran into an error";
    case "failure":
    case "left":
      return ours.value ? "The Playroom ran into an error" : "This Tease stopped";
  }
});
const summary = computed((): string => {
  switch (stop.value.kind) {
    case "loss":
      if (stop.value.offer === "start") return "You can start this Tease again.";
      if (stop.value.after === "failedRestart")
        return "The Playroom couldn't restart this session.";
      if (stop.value.after === "restart")
        return "The Playroom restarted after an error and stopped again.";
      return "Choose Continue to pick up from the last time the Playroom saved your session. You may lose anything you did after that.";
    case "playroom":
      return `${stop.value.sessionShown ? "The session stopped. " : ""}This Tease did not cause this. You can reload the page to try again.`;
    case "failure":
    case "left":
      return ours.value
        ? "The session stopped and can't continue."
        : "The creator needs to fix an error in this Tease.";
  }
});

const detailsOpen = ref(false);
const source = useFailingSource(() => (open.value ? runFacts.value : null), detailsOpen);
const sourceLine = useStoppedLine({
  failure: () => runFailure.value,
  source: () => source.value,
  marked: () => !ours.value,
  engine: () => props.engine,
  shown: () => open.value && detailsOpen.value,
});
// The calls the error happened in, or for a loss those of the last publication, innermost first; the error's own
// location is the dialog's.
const callPath = computed(() => {
  if (runFacts.value !== null) return technicalCallPath(runFacts.value.calls);
  return lossFacts.value?.calls ? technicalCallPath(lossFacts.value.calls) : null;
});
const report = computed(() =>
  runFacts.value === null ? "" : faultReport(title.value, runFacts.value, playerBuildIdentity),
);
const reportField = ref<InstanceType<typeof Textarea> | null>(null);
const { status: copyStatus, copy } = useTextCopy(() => report.value, reportField);
const COPY_REFUSED = "Could not copy. The text is selected, so copy it by hand or use Download.";
// A refused copy brings its status and the selected report into view. The field stays from then on, and the status keeps
// the room the refusal takes, so that a second try moves nothing.
const reportShown = ref(false);
const reportBlock = ref<HTMLElement | null>(null);
async function copyReport() {
  await copy();
  if (copyStatus.value !== "failed") return;
  reportShown.value = true;
  await nextTick();
  reportBlock.value?.scrollIntoView({ block: "nearest" });
}
const sendNote = useId();
// The main action stands last, which is Exit at a fault of ours; at a script error Open in Debug follows Close.
const closing = computed(() =>
  ours.value ? (["debug", "close"] as const) : (["close", "debug"] as const),
);
let handedOver = false;
function handOver(next: "debug" | "recover") {
  if (!open.value) return;
  handedOver = true;
  open.value = false;
  if (next === "debug") emit("debug");
  else emit("recover");
}
// Continue takes focus where the loss offers it; at a fault of ours the title does, so that an Enter pressed on from the
// Tease does not leave the message unread; otherwise Close, as in the end dialog. The start page behind it can offer a control of
// the same kind: only the dialog's own is looked up.
function focusFirst(event: Event) {
  event.preventDefault();
  entered = true;
  document
    .querySelector<HTMLElement>(
      loss.value?.offer === "continue"
        ? "[data-session-error-dialog] [data-connection-recover]"
        : ours.value
          ? "[data-session-error-dialog] [data-session-error-title]"
          : "[data-session-error-dialog] [data-session-error-close]",
    )
    ?.focus();
}
// Opened without a trigger, the dialog has no focus to return: its host places it after Close or Escape (`closed`); a
// dialog, panel or session it handed over to keeps it. A dialog still open below, such as Settings, gets back the
// control it had focused, as the primitive restores it.
function returnFocus(event: Event) {
  if (handedOver || document.querySelector('[role="dialog"][data-state="open"]') === null)
    event.preventDefault();
  emit("closed", props.opening.key, handedOver);
}
// Closed before its content was there, which then never comes and says that it left.
let entered = false;
watch(open, async (isOpen) => {
  if (isOpen || entered) return;
  await nextTick();
  if (!entered) emit("closed", props.opening.key, handedOver);
});
// In a hosted room Escape is Exit too, which leaves the room before anything closes.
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
      :class="ours && ['sm:max-w-xl', debugAvailable && 'md:max-w-2xl']"
      :show-close-button="false"
      data-session-error-dialog
      :data-stop="runFailure === null ? stop.kind : ours ? 'engine' : 'script'"
      @interact-outside.prevent
      @open-auto-focus="focusFirst"
      @close-auto-focus="returnFocus"
      @escape-key-down="exitOnEscape"
    >
      <DialogHeader>
        <DialogTitle :tabindex="ours ? -1 : undefined" data-session-error-title>{{
          title
        }}</DialogTitle>
        <DialogDescription class="text-foreground" data-session-error-summary>
          {{ summary }}
        </DialogDescription>
      </DialogHeader>

      <Collapsible v-model:open="detailsOpen" class="grid min-w-0 gap-2">
        <CollapsibleDisclosure data-session-error-technical-toggle
          >Technical details</CollapsibleDisclosure
        >
        <CollapsibleContent>
          <div class="grid min-w-0 gap-2 text-xs" data-session-error-technical>
            <p
              v-if="runFailure"
              class="font-mono wrap-anywhere text-muted-foreground"
              data-session-error-location
            >
              {{ ours ? "Stopped at " : "" }}{{ failurePlace(runFailure) }}
            </p>
            <p class="wrap-anywhere" data-session-error-code>
              <template v-if="loss"
                ><code class="font-mono">{{ loss.error.name }}</code
                >: {{ loss.error.message }}</template
              >
              <template v-else-if="runFailure"
                ><code class="font-mono">{{ runFailure.code }}</code
                >: {{ runFailure.message }}</template
              >
              <span v-else class="flex min-w-0 gap-2"
                ><span class="text-muted-foreground">Error</span
                ><code class="min-w-0 font-mono">{{ exception }}</code></span
              >
            </p>
            <p v-if="lossFacts?.place" class="flex min-w-0 gap-2">
              <span class="shrink-0 text-muted-foreground">Last known line</span>
              <span class="min-w-0 break-words" data-session-error-place
                ><span class="font-mono"
                  >{{ lossFacts.place.path }}, line {{ lossFacts.place.line }}</span
                ><template v-if="lossFacts.placeAgeMs !== null"
                  >{{ " "
                  }}<span class="inline-block"
                    >({{ technicalDuration(lossFacts.placeAgeMs) }} before the loss)</span
                  ></template
                ></span
              >
            </p>
            <!-- prettier-ignore -->
            <pre v-if="sourceLine" class="min-w-0 rounded-md border bg-(--theme-surface-floating) p-2 font-mono leading-5 whitespace-break-spaces wrap-anywhere text-(--theme-syntax-name)" data-session-error-source><code><ScriptLine :line="sourceLine" mark="error" /></code></pre>
            <p v-if="callPath" class="flex min-w-0 gap-2">
              <span class="shrink-0 text-muted-foreground">Call path</span>
              <span class="min-w-0 break-words font-mono" data-session-error-calls>{{
                callPath
              }}</span>
            </p>
            <template v-if="lossFacts?.unanswered">
              <p class="flex min-w-0 gap-2">
                <span class="shrink-0 text-muted-foreground">Operation</span>
                <code class="min-w-0 font-mono break-words" data-session-error-op>{{
                  lossFacts.unanswered.op
                }}</code>
              </p>
              <p class="flex min-w-0 gap-2">
                <span class="shrink-0 text-muted-foreground">Waited</span>
                <span class="min-w-0 break-words" data-session-error-waited>{{
                  technicalDuration(lossFacts.unanswered.waitedMs)
                }}</span>
              </p>
            </template>
            <p v-else-if="lossFacts && lossFacts.lastAnswerMs !== null" class="flex min-w-0 gap-2">
              <span class="shrink-0 text-muted-foreground">Last answer</span>
              <span class="min-w-0 break-words" data-session-error-last-answer
                >{{ technicalDuration(lossFacts.lastAnswerMs) }} before the loss</span
              >
            </p>
          </div>
        </CollapsibleContent>
      </Collapsible>

      <div v-if="ours" ref="reportBlock" class="grid gap-2" :class="{ 'sr-only': !reportShown }">
        <div class="grid items-end text-sm *:col-start-1 *:row-start-1">
          <p class="invisible" aria-hidden="true">{{ COPY_REFUSED }}</p>
          <p role="status" data-report-status>
            {{ copyStatus === "copied" ? "Copied." : copyStatus === "failed" ? COPY_REFUSED : "" }}
          </p>
        </div>
        <Textarea
          ref="reportField"
          :model-value="report"
          readonly
          rows="5"
          spellcheck="false"
          aria-label="Error report"
          variant="code"
          class="resize-none"
          :tabindex="reportShown ? undefined : -1"
          :aria-hidden="reportShown ? undefined : true"
          data-report-field
        />
      </div>

      <DialogActions class="group">
        <template v-if="ours" #status>
          <p
            :id="sendNote"
            class="w-full text-sm text-muted-foreground group-data-stacked:order-last group-data-stacked:text-center"
          >
            You can't send reports from the Playroom yet.
          </p>
        </template>
        <template v-if="ours">
          <Button
            variant="outline"
            class="min-h-11"
            disabled
            :aria-describedby="sendNote"
            data-send-report
          >
            Send report
          </Button>
          <Button
            variant="outline"
            class="min-h-11"
            data-download-report
            @click="saveText(report, 'playroom-report.txt')"
          >
            <Download />
            Download
          </Button>
          <Button variant="outline" class="min-h-11" data-copy-report @click="copyReport">
            <Check v-if="copyStatus === 'copied'" />
            <Copy v-else />
            Copy report
          </Button>
        </template>
        <template v-for="button in closing" :key="button">
          <Button
            v-if="button === 'close'"
            :variant="loss ? 'outline' : 'default'"
            class="min-h-11"
            data-session-error-close
            @click="exit ? exit.leave() : (open = false)"
            >{{ exit || leaves ? "Exit" : "Close" }}</Button
          >
          <Button
            v-else-if="debugAvailable"
            variant="outline"
            class="min-h-11"
            data-session-error-debug
            @click="handOver('debug')"
          >
            <Bug />
            Open in Debug
          </Button>
        </template>
        <Button v-if="loss" class="min-h-11" data-connection-recover @click="handOver('recover')">
          {{ loss.offer === "continue" ? "Continue" : "Start again" }}
        </Button>
      </DialogActions>
    </DialogContent>
  </Dialog>
</template>
