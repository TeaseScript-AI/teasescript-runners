<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, useId } from "vue";
import { useElementBounding } from "@vueuse/core";
import { ClipboardPaste, FileUp } from "@lucide/vue";
import { isBlankTextAnswer } from "../../../../src/interaction-answers.js";
import { Button } from "@/components/ui/button";
import Dialog from "@/components/ui/dialog/Dialog.vue";
import DialogContent from "@/components/ui/dialog/DialogContent.vue";
import DialogHeader from "@/components/ui/dialog/DialogHeader.vue";
import DialogTitle from "@/components/ui/dialog/DialogTitle.vue";
import { Textarea } from "@/components/ui/textarea";

// A script's `importText` (docs/ui/playroom-ui/ANSWER-AND-USE-DIALOGS.md "Foreground interaction presentation"), the mirror of
// `ExportTextDialog.vue`. Import, only while the field holds text that is not blank, gives the field's text; Cancel
// gives `null`. What Paste or Load file could not do goes to `refused`, which the Playroom's notices show, so the
// dialog never moves. Its keys, modality and placement while Debug runs are `exportText`'s.
const props = defineProps<{
  title: string;
  modal: boolean;
  /** The session's area, which a dialog that is not modal centres on instead of the window. */
  area?: HTMLElement | null;
  /** Whether its field and buttons are unavailable, while Debug's rewind holds the session. */
  disabled?: boolean;
}>();
const emit = defineEmits<{
  import: [text: string];
  cancel: [];
  /** What the latest choice could not do, or `null` once a choice or the dialog leaves it behind. */
  refused: [refused: "paste" | "file" | null];
}>();
/** The field's text, which its owner keeps while the import can be answered, so a refused one shows it again. */
const text = defineModel<string>("text", { required: true });

const titleId = useId();
const textArea = ref<InstanceType<typeof Textarea> | null>(null);
const fileInput = ref<HTMLInputElement | null>(null);
const importable = computed(() => !isBlankTextAnswer(text.value));
const bounds = useElementBounding(() => (props.modal ? null : (props.area ?? null)));
const placement = computed(() =>
  props.modal || !props.area
    ? undefined
    : {
        left: `${bounds.left.value + bounds.width.value / 2}px`,
        top: `${bounds.top.value + bounds.height.value / 2}px`,
        maxWidth: `min(42rem, ${Math.max(0, bounds.width.value - 32)}px)`,
      },
);
// Paste and each confirmed file share one choice order. A read can update the field, report a refusal or move focus
// only while its choice and presentation still own them.
let current = 0;
let live = true;
onBeforeUnmount(() => {
  live = false;
  emit("refused", null);
});
function choose(): number {
  emit("refused", null);
  return ++current;
}
function owns(choice: number): boolean {
  return live && choice === current;
}
/** Makes every read stale, at once, before the dialog's answer or dismissal leaves it. */
function invalidate() {
  current += 1;
}

function textElement(): HTMLTextAreaElement | null {
  const element: unknown = textArea.value?.$el;
  return element instanceof HTMLTextAreaElement ? element : null;
}
/** Puts `pasted` in place of the field's selection, with the caret after it. */
async function insert(choice: number, pasted: string) {
  const element = textElement();
  const start = element?.selectionStart ?? text.value.length;
  const end = element?.selectionEnd ?? text.value.length;
  text.value = text.value.slice(0, start) + pasted + text.value.slice(end);
  await nextTick();
  if (owns(choice)) textElement()?.setSelectionRange(start + pasted.length, start + pasted.length);
}
async function paste() {
  const choice = choose();
  let pasted: string | null;
  try {
    // Unavailable outside secure contexts and refusable; the player then pastes into the field by hand.
    pasted = await navigator.clipboard.readText();
  } catch {
    pasted = null;
  }
  if (!owns(choice)) return;
  textElement()?.focus();
  if (pasted === null) emit("refused", "paste");
  else await insert(choice, pasted.replace(/\r\n?/gu, "\n"));
}
function openPicker() {
  fileInput.value?.click();
}
/**
 * The picker's `change`: only a file it gives is a choice. The chosen file is taken and the input emptied at once, so
 * the same file chosen again is a change again, also while its first read is pending.
 */
function chooseFile(event: Event) {
  const input = event.target instanceof HTMLInputElement ? event.target : null;
  const file = input?.files?.[0];
  if (input !== null) input.value = "";
  if (file !== undefined) void load(choose(), file);
}
async function load(choice: number, file: File) {
  let bytes: ArrayBuffer | null;
  try {
    bytes = await file.arrayBuffer();
  } catch {
    bytes = null;
  }
  // A read a newer choice took over is not decoded.
  if (!owns(choice)) return;
  let loaded: string | null = null;
  if (bytes !== null)
    try {
      // UTF-8, as exportText's Download writes it, with no byte-order mark of its own: a leading U+FEFF is the
      // text's, so it is kept. A file that is not valid UTF-8 is not taken.
      loaded = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    } catch {
      loaded = null;
    }
  if (loaded === null) emit("refused", "file");
  else text.value = loaded.replace(/\r\n?/gu, "\n");
  textElement()?.focus();
}

function focusField(event: Event) {
  event.preventDefault();
  // Opened over a point Debug's rewind holds, focus stays with the rewind's commands.
  if (props.disabled) return;
  textElement()?.focus();
}
// Opened by the script, the dialog has no trigger to return focus to; the next interaction takes it.
function keepFocus(event: Event) {
  event.preventDefault();
}
function escape(event: KeyboardEvent) {
  if (
    event.repeat ||
    props.disabled ||
    (!props.modal && !document.activeElement?.closest("[data-import-text-dialog]"))
  )
    event.preventDefault();
}
// A repeated Enter would click a button, and a repeated Space would arm it for the key's release.
function heldKey(event: KeyboardEvent) {
  if (event.repeat) event.preventDefault();
}
function importField() {
  if (!importable.value) return;
  invalidate();
  emit("refused", null);
  emit("import", text.value);
}
function cancel() {
  invalidate();
  emit("refused", null);
  emit("cancel");
}
</script>

<template>
  <Dialog :open="true" :modal="modal" @update:open="(open) => !open && cancel()">
    <DialogContent
      class="flex flex-col overflow-y-auto sm:max-w-2xl"
      :class="
        modal
          ? 'top-(--import-text-top) max-h-(--import-text-max-height) translate-y-(--import-text-shift)'
          : 'z-[38] max-h-[calc(100dvh-2*var(--player-top-band))]'
      "
      :style="placement"
      :overlay-target="area"
      :show-close-button="false"
      :aria-describedby="undefined"
      data-import-text-dialog
      @interact-outside.prevent
      @escape-key-down="escape"
      @open-auto-focus="focusField"
      @close-auto-focus="keepFocus"
    >
      <DialogHeader>
        <!-- The title names the dialog by the title's own id, and the field by its text's. -->
        <DialogTitle class="leading-snug break-words whitespace-pre-line" data-import-text-title
          ><span :id="titleId">{{ title }}</span></DialogTitle
        >
      </DialogHeader>
      <!-- The field gives up height for the notice room (`--import-text-max-height`), down to 5rem. -->
      <Textarea
        ref="textArea"
        v-model="text"
        rows="12"
        spellcheck="false"
        :readonly="disabled"
        :tabindex="disabled ? -1 : undefined"
        :aria-labelledby="titleId"
        variant="code"
        class="max-h-[50dvh] min-h-20"
        data-import-text-field
      />
      <input
        ref="fileInput"
        type="file"
        class="hidden"
        tabindex="-1"
        aria-hidden="true"
        data-import-text-file
        @change="chooseFile"
      />
      <!-- The ways to fill the field, then the answer: a row on a wide screen, and two rows of equal buttons on a phone. -->
      <div
        class="grid grid-cols-2 gap-2 sm:flex sm:items-center"
        data-dialog-final
        @keydown="heldKey"
      >
        <Button
          variant="outline"
          class="min-h-11"
          :disabled="disabled"
          data-import-text-paste
          @click="paste"
        >
          <ClipboardPaste />
          Paste
        </Button>
        <Button
          variant="outline"
          class="min-h-11"
          :disabled="disabled"
          data-import-text-load
          @click="openPicker"
        >
          <FileUp />
          Load file
        </Button>
        <Button
          variant="outline"
          class="min-h-11 sm:ms-auto"
          :disabled="disabled"
          data-import-text-cancel
          @click="cancel"
        >
          Cancel
        </Button>
        <Button
          class="min-h-11"
          :disabled="disabled || !importable"
          data-import-text-import
          @click="importField"
        >
          Import
        </Button>
      </div>
    </DialogContent>
  </Dialog>
</template>
