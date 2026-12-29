<script setup lang="ts">
import { computed, ref, useId, watch } from "vue";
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
import { useTextCopy, useTextDownload } from "@/lib/takeText";
import { playerBuildIdentity } from "../../../build-identity.js";
import type { BridgeClient } from "../../../engine-bridge/client.js";
import type { PlayerDebugCall } from "../../../runtime/runtime-view.js";
import type { WorkerLoss } from "../session/activation/workerLoss.js";
import { faultReport } from "./fault-report.js";
import { technicalCallPath, technicalDuration } from "./technical-details.js";
import { useStoppedLine } from "./useStoppedLine.js";
import type { RuntimeFailureSnapshot } from "../../../../src/index.js";
import { isOwnFault } from "../../../../src/published-view.js";

// The stop dialog (docs/ui/playroom-ui/START-RESUME-AND-END-A-SESSION.md "Session end and failure"): that a script error, a fault of the
// engine's own, the Playroom's own error or a lost connection stopped the session, in the player's words, with the
// technical details collapsed. A fault of ours offers a report to keep. Open in Debug and the loss's recovery close it
// and hand over; otherwise only Close (Exit over a session it leaves) and Escape close it, not a click beside it.
const props = defineProps<{
  /** What the report calls the Tease: its title, or its package's name. */
  tease: string;
  /** The engine that colours the failing line. */
  engine: BridgeClient | null;
  failure: RuntimeFailureSnapshot | null;
  /** The error name of an exception of the Playroom itself. */
  hostError: string | null;
  /** The source text of the failing file, or `null` when the host did not supply it. */
  source: string | null;
  /** The calls the error happened in, innermost first. */
  calls: readonly PlayerDebugCall[];
  /** Whether the Debug panel can show the failure: Debug is on and the run failed. */
  debugAvailable: boolean;
  /**
   * After a lost connection, what its click recovers, the error the loss reported and what the loss came after: a
   * restart that showed its session, or the Playroom's own restart that failed (#5955); `null` otherwise.
   */
  loss: {
    readonly offer: "start" | "continue";
    readonly error: { readonly name: string; readonly message: string };
    readonly after: "restart" | "failedRestart" | null;
  } | null;
  /** What the Playroom knew when the engine's Worker was lost, for that loss's stop; `null` otherwise. */
  workerLoss: WorkerLoss | null;
  /** Whether a session shows behind the dialog. */
  sessionShown: boolean;
  /**
   * In a hosted room, Close is Exit, back to the hallway (89198 on #5853), after a lost engine connection too (90528 on
   * #6099): Exit and Escape `leave`, and the dialog stays as it is until the room goes.
   */
  exit?: { readonly leave: () => void } | null;
}>();
const open = defineModel<boolean>("open", { required: true });
const emit = defineEmits<{ debug: []; recover: []; closed: [] }>();

// A loss while Debug inspects a failed state is the loss's stop, not the failure's.
const runFailure = computed(() => (props.loss ? null : props.failure));
const lossFacts = computed(() => (runFailure.value === null ? props.workerLoss : null));
const stop = computed(() => {
  if (props.loss) return "loss";
  if (runFailure.value === null) return "playroom";
  return isOwnFault(runFailure.value) ? "engine" : "script";
});
const ours = computed(() => stop.value === "engine");
const TITLES = {
  loss: "The session stopped unexpectedly",
  playroom: "The Playroom ran into an error",
  engine: "The Playroom ran into an error",
  script: "This Tease stopped",
} as const;
const title = computed(() => TITLES[stop.value]);
const summary = computed(() => {
  if (props.loss) {
    if (props.loss.offer === "start") return "You can start this Tease again.";
    if (props.loss.after === "failedRestart") return "The Playroom couldn't restart this session.";
    if (props.loss.after === "restart")
      return "The Playroom restarted after an error and stopped again.";
    return "Choose Continue to pick up from the last time the Playroom saved your session. You may lose anything you did after that.";
  }
  if (ours.value) return "The session stopped and can't continue.";
  if (stop.value !== "playroom") return "The creator needs to fix an error in this Tease.";
  return `${props.sessionShown ? "The session stopped. " : ""}This Tease did not cause this. You can reload the page to try again.`;
});

const line = computed(() =>
  runFailure.value === null ? null : runFailure.value.span.start.line + 1,
);
const detailsOpen = ref(false);
const sourceLine = useStoppedLine({
  failure: () => runFailure.value,
  source: () => props.source,
  marked: () => !ours.value,
  engine: () => props.engine,
  shown: () => detailsOpen.value,
});
// The calls the error happened in, or for a loss those of the last publication, innermost first; the error's own
// location is the dialog's.
const callPath = computed(() => {
  if (runFailure.value !== null) return technicalCallPath(props.calls);
  return lossFacts.value?.calls ? technicalCallPath(lossFacts.value.calls) : null;
});
const report = computed(() =>
  runFailure.value === null
    ? ""
    : faultReport({
        title: title.value,
        tease: props.tease,
        failure: runFailure.value,
        callPath: callPath.value,
        build: playerBuildIdentity,
      }),
);
const reportField = ref<InstanceType<typeof Textarea> | null>(null);
const { status: copyStatus, copy: copyReport } = useTextCopy(() => report.value, reportField);
const downloadReport = useTextDownload(
  () => report.value,
  () => "playroom-report.txt",
);
// Once a copy was refused the field stays in view, so that a second try moves nothing.
const reportShown = ref(false);
watch(copyStatus, (status) => status === "failed" && (reportShown.value = true), { flush: "sync" });
const sendNote = useId();
// The main action stands last, which is Exit at a fault of ours; at a script error Open in Debug follows Close.
const closing = computed(() =>
  ours.value ? (["debug", "close"] as const) : (["close", "debug"] as const),
);
let handedOver = false;
function handOver(next: "debug" | "recover") {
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
  document
    .querySelector<HTMLElement>(
      props.loss?.offer === "continue"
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
  if (!handedOver) emit("closed");
}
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
      :class="{ 'sm:max-w-xl': ours }"
      :show-close-button="false"
      data-session-error-dialog
      :data-stop="stop"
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
              {{ ours ? "Stopped at " : "" }}{{ runFailure.path }}, line {{ line }}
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
                ><code class="min-w-0 font-mono">{{ hostError }}</code></span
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

      <div v-if="ours" class="grid gap-2" :class="{ 'sr-only': !reportShown }">
        <p role="status" class="flex min-h-10 items-end text-sm" data-report-status>
          {{
            copyStatus === "copied"
              ? "Copied."
              : copyStatus === "failed"
                ? "Could not copy. The text is selected, so copy it by hand or use Download."
                : ""
          }}
        </p>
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
          <Button variant="outline" class="min-h-11" data-download-report @click="downloadReport">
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
            >{{ exit || ((loss || ours) && sessionShown) ? "Exit" : "Close" }}</Button
          >
          <Button
            v-else-if="debugAvailable && runFailure"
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
