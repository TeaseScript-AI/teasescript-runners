<script setup lang="ts">
import { computed } from "vue";
import DialogActions from "@/components/DialogActions.vue";
import { Bug, Download } from "@lucide/vue";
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
import type { WorkerLoss } from "../session/activation/workerLoss.js";
import { technicalCallPath, technicalDuration } from "./technical-details.js";
import type { RuntimeFailureSnapshot } from "../../../../src/index.js";
import { isOwnFault } from "../../../../src/published-view.js";

// The stop dialog (docs/ui/playroom-ui/START-RESUME-AND-END-A-SESSION.md "Session end and failure"): that a script error, a fault of the
// engine's own, the Playroom's own error or a lost connection stopped the session, in the player's words, with the technical details collapsed. Download
// debug export, Open in Debug and the loss's recovery close it and hand over; otherwise only Close (Exit over a lost
// session) and Escape close it, not a click beside it.
const props = defineProps<{
  failure: RuntimeFailureSnapshot | null;
  /** The error name of an exception of the Playroom itself. */
  hostError: string | null;
  /** The source text of the failing file, or `null` when the host did not supply it. */
  source: string | null;
  /** The calls the error happened in, innermost first. */
  calls: readonly PlayerDebugCall[];
  /** Whether the Debug panel can show the failure: Debug is on and the run failed. */
  debugAvailable: boolean;
  /** Whether the dialog offers the debug export: the page offers it (`debugExportOffered`). */
  exportOffered: boolean;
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
const emit = defineEmits<{ export: []; debug: []; recover: []; closed: [] }>();

// A loss while Debug inspects a failed state is the loss's stop, not the failure's.
const runFailure = computed(() => (props.loss ? null : props.failure));
const lossFacts = computed(() => (runFailure.value === null ? props.workerLoss : null));
const stop = computed(() => {
  if (props.loss) return "loss";
  if (runFailure.value === null) return "playroom";
  return isOwnFault(runFailure.value) ? "engine" : "script";
});
const TITLES = {
  loss: "The session stopped unexpectedly",
  playroom: "The Playroom ran into an error",
  engine: "This Tease stopped",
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
  if (stop.value !== "playroom") return "The creator needs to fix an error in this Tease.";
  return `${props.sessionShown ? "The session stopped. " : ""}This Tease did not cause this. You can reload the page to try again.`;
});

const line = computed(() =>
  runFailure.value === null ? null : runFailure.value.span.start.line + 1,
);
// The failing line without its indentation, split around the failing expression: the span's columns on its first line,
// at least one character.
const sourceLine = computed(() => {
  const { source } = props;
  if (runFailure.value === null || source === null) return null;
  const { start, end } = runFailure.value.span;
  const lineStart = start.offset - start.column;
  if (lineStart < 0 || start.offset > source.length) return null;
  const newline = source.indexOf("\n", lineStart);
  let lineEnd = newline < 0 ? source.length : newline;
  if (source[lineEnd - 1] === "\r") lineEnd -= 1;
  const text = source.slice(lineStart, lineEnd);
  const indent = text.length - text.trimStart().length;
  const from = Math.min(Math.max(start.column, indent), text.length);
  let to = end.line === start.line ? Math.min(end.column, text.length) : text.length;
  if (to <= from) to = Math.min(from + 1, text.length);
  return { before: text.slice(indent, from), failing: text.slice(from, to), after: text.slice(to) };
});
// The calls the error happened in, or for a loss those of the last publication, innermost first; the error's own
// location is the dialog's.
const callPath = computed(() => {
  if (runFailure.value !== null) return technicalCallPath(props.calls);
  return lossFacts.value?.calls ? technicalCallPath(lossFacts.value.calls) : null;
});
let handedOver = false;
function handOver(next: "export" | "debug" | "recover") {
  handedOver = true;
  open.value = false;
  if (next === "export") emit("export");
  else if (next === "debug") emit("debug");
  else emit("recover");
}
// Continue takes focus where the loss offers it; otherwise Close does, as in the end dialog. The start page behind it
// can offer a control of the same kind: only the dialog's own is looked up.
function focusClose(event: Event) {
  event.preventDefault();
  document
    .querySelector<HTMLElement>(
      props.loss?.offer === "continue"
        ? "[data-session-error-dialog] [data-connection-recover]"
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
      :show-close-button="false"
      data-session-error-dialog
      :data-stop="stop"
      @interact-outside.prevent
      @open-auto-focus="focusClose"
      @close-auto-focus="returnFocus"
      @escape-key-down="exitOnEscape"
    >
      <DialogHeader>
        <DialogTitle>{{ title }}</DialogTitle>
        <DialogDescription class="text-foreground" data-session-error-summary>
          {{ summary }}
        </DialogDescription>
      </DialogHeader>

      <Collapsible class="grid gap-2">
        <CollapsibleDisclosure data-session-error-technical-toggle
          >Technical details</CollapsibleDisclosure
        >
        <CollapsibleContent>
          <div class="grid gap-2 text-xs" data-session-error-technical>
            <p
              v-if="runFailure"
              class="font-mono wrap-anywhere text-muted-foreground"
              data-session-error-location
            >
              {{ runFailure.path }}, line {{ line }}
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
            <pre v-if="sourceLine" class="rounded-md border bg-muted p-2 font-mono break-all whitespace-pre-wrap" data-session-error-source><code>{{ sourceLine.before }}<mark class="rounded-xs bg-(--theme-accent-tint) text-destructive underline decoration-wavy" data-session-error-failing>{{ sourceLine.failing }}</mark>{{ sourceLine.after }}</code></pre>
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

      <DialogActions>
        <Button
          v-if="!loss && exportOffered"
          variant="outline"
          class="min-h-11"
          data-session-error-export
          @click="handOver('export')"
        >
          <Download />
          Download debug export
        </Button>
        <Button
          :variant="loss ? 'outline' : 'default'"
          class="min-h-11"
          data-session-error-close
          @click="exit ? exit.leave() : (open = false)"
          >{{ exit || (loss && sessionShown) ? "Exit" : "Close" }}</Button
        >
        <Button
          v-if="debugAvailable && runFailure"
          variant="outline"
          class="min-h-11"
          data-session-error-debug
          @click="handOver('debug')"
        >
          <Bug />
          Open in Debug
        </Button>
        <Button v-if="loss" class="min-h-11" data-connection-recover @click="handOver('recover')">
          {{ loss.offer === "continue" ? "Continue" : "Start again" }}
        </Button>
      </DialogActions>
    </DialogContent>
  </Dialog>
</template>
