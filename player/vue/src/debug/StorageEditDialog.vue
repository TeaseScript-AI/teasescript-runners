<script setup lang="ts">
import DialogActions from "@/components/DialogActions.vue";
import { computed, ref, useId, watch } from "vue";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import Dialog from "@/components/ui/dialog/Dialog.vue";
import DialogContent from "@/components/ui/dialog/DialogContent.vue";
import DialogDescription from "@/components/ui/dialog/DialogDescription.vue";
import DialogHeader from "@/components/ui/dialog/DialogHeader.vue";
import DialogTitle from "@/components/ui/dialog/DialogTitle.vue";
import { Input } from "@/components/ui/input";
import Switch from "@/components/ui/switch/Switch.vue";
import { Textarea } from "@/components/ui/textarea";
import type { SerializableRuntimeValue } from "../../../../src/index.js";
import { admitScriptStorageEntries } from "../../../../src/runtime/host-data/script-storage.js";
import { CheckpointError, serializeValidatedRuntimeJson } from "../../../../src/canonical-json.js";
import { plainRow } from "../../../../src/storage-slots.js";
import { storageNotation } from "../../../persistence/storage-preview.js";
import type { PlayerSessionHost } from "../session/usePlayerSession";
import type { SavedDataEditResult } from "../session/persistence/useSavedValues";

// Debug's editor for one saved value (DEBUGGER.md "Playroom Debug"): change it with its type, add a key, or delete one.
// A running session takes the change, and its next keep stores it; without one it is stored at once.
export type StorageEdit =
  | { readonly kind: "add" }
  | {
      readonly kind: "edit" | "delete";
      /** What the value is stored under, and what the script names it by. */
      readonly key: string;
      readonly name: string;
      readonly value: SerializableRuntimeValue;
    };

const props = defineProps<{ player: PlayerSessionHost; edit: StorageEdit | null }>();
const emit = defineEmits<{ close: []; saved: [result: { key: string; deleted: boolean }] }>();

type ValueType = "text" | "number" | "integer" | "boolean" | "advanced";
const typeLabels: Record<ValueType, string> = {
  text: "Text",
  number: "Number",
  integer: "Integer",
  boolean: "Yes/no",
  advanced: "Advanced (stored JSON)",
};
/** The key as the script names it. */
const name = ref("");
const type = ref<ValueType>("text");
const text = ref("");
const flag = ref(false);
const problem = ref<string | null>(null);
const saving = ref(false);
const KEY_HINT = "The full name used by load or save, with any ${…} values filled in.";
const KEY_REFUSED =
  "This key ends with a lasting ID. Enter the full name used by load or save now, without the ID. Fill in any ${…} values.";
const keyHintId = useId();
const keyField = ref<InstanceType<typeof Input> | null>(null);
const keyEndsOnId = computed(
  () => (props.player.storageSlots.value?.idInText(name.value) ?? null) !== null,
);
/** A new key is refused once it was left or saved, never while it is typed, and until it is right. */
const keyRefused = ref(false);
watch(keyEndsOnId, (wrong) => {
  if (!wrong) keyRefused.value = false;
});
const TOO_LARGE =
  "This value is too large to show as text. Enter a new value to replace it, or delete it.";

function typeOf(value: SerializableRuntimeValue): ValueType {
  if (typeof value === "string") return "text";
  if (typeof value === "number") return Number.isInteger(value) ? "integer" : "number";
  if (typeof value === "boolean") return "boolean";
  return "advanced";
}
function textFor(value: SerializableRuntimeValue, as: ValueType): string {
  if (as === "advanced") return serializeValidatedRuntimeJson(value);
  return typeof value === "string" || typeof value === "number" ? String(value) : "";
}
watch(
  () => props.edit,
  (edit) => {
    problem.value = null;
    saving.value = false;
    keyRefused.value = false;
    if (edit === null) return;
    name.value = edit.kind === "add" ? "" : edit.name;
    const value = edit.kind === "add" ? "" : edit.value;
    type.value = typeOf(value);
    shownType = type.value;
    flag.value = value === true;
    text.value = "";
    if (edit.kind === "delete") return;
    // A value whose stored form is longer than a text can be is not shown, but it can still be replaced or deleted.
    try {
      text.value = textFor(value, type.value);
    } catch (error) {
      if (!(error instanceof CheckpointError) || error.info.code !== "TSK004") throw error;
      problem.value = TOO_LARGE;
    }
  },
  { immediate: true },
);

// A change of type carries the draft over in the new type's form, so nothing typed is lost unseen: text and numbers
// keep their text, the stored JSON form becomes or gives up a plain value where it is one, and Yes/no takes "true".
let shownType: ValueType = type.value;
function convertDraft(event: Event) {
  const from = shownType;
  const to = type.value;
  shownType = to;
  if (to === "boolean") {
    flag.value = text.value.trim() === "true";
    return;
  }
  if (from === "boolean") {
    text.value = to === "advanced" ? JSON.stringify(flag.value) : String(flag.value);
    return;
  }
  if (to === "advanced" && from !== "advanced") {
    const number = Number(text.value.trim());
    try {
      text.value = serializeValidatedRuntimeJson(
        from !== "text" && NUMBER.test(text.value.trim()) && Number.isFinite(number)
          ? number
          : text.value,
      );
    } catch (error) {
      if (!(error instanceof CheckpointError) || error.info.code !== "TSK004") throw error;
      // A draft whose stored form would be longer than a text can be keeps its type and text and says so, as on open.
      type.value = shownType = from;
      // The type returns within the same update, so no render shows it: the select is set back here.
      if (event.target instanceof HTMLSelectElement) event.target.value = from;
      problem.value = TOO_LARGE;
    }
    return;
  }
  if (from === "advanced" && to !== "advanced") {
    let plain: unknown;
    try {
      plain = JSON.parse(text.value);
    } catch {
      return;
    }
    if (typeof plain === "string" || typeof plain === "number") text.value = String(plain);
  }
}

const NUMBER = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/u;
/** The value as typed, or why it is not one. */
function parsed(): { value: SerializableRuntimeValue } | { problem: string } {
  switch (type.value) {
    case "text":
      return { value: text.value };
    case "boolean":
      return { value: flag.value };
    case "number":
    case "integer": {
      const literal = text.value.trim();
      const number = Number(literal);
      if (!NUMBER.test(literal) || !Number.isFinite(number))
        return { problem: "Enter a number, such as 3 or 2.5." };
      if (type.value === "integer" && !Number.isInteger(number))
        return { problem: "Enter a whole number." };
      return { value: number };
    }
    case "advanced": {
      let value: unknown;
      try {
        value = JSON.parse(text.value);
      } catch {
        return { problem: "This is not JSON." };
      }
      if (value === null)
        return { problem: "A saved value can't be null; delete the key instead." };
      const failure = admitScriptStorageEntries([{ key: "", value }], "value");
      return failure === null
        ? {
            // EVIDENCE: validation: admitScriptStorageEntries accepted the parsed value and made it whole.
            value: value as SerializableRuntimeValue,
          }
        : { problem: failure };
    }
  }
}

const live = computed(() => props.player.savedDataEditing.value.live);
const title = computed(() =>
  props.edit?.kind === "add"
    ? "Add a saved value"
    : props.edit?.kind === "delete"
      ? `Delete ${storageNotation(props.edit.name)}?`
      : `Edit ${storageNotation(props.edit?.name ?? "")}`,
);

async function submit() {
  const edit = props.edit;
  if (edit === null || saving.value) return;
  problem.value = null;
  if (edit.kind === "add" && keyEndsOnId.value) {
    keyRefused.value = true;
    // EVIDENCE: invariant: `Input`'s one root element is its `<input>`, which Vue exposes as `$el`.
    (keyField.value?.$el as HTMLInputElement | undefined)?.focus();
    return;
  }
  const key =
    edit.kind === "add"
      ? (props.player.storageSlots.value?.rowsOf(name.value)[0] ?? plainRow(name.value))
      : edit.key;
  let value: SerializableRuntimeValue;
  let expected: SerializableRuntimeValue | undefined;
  if (edit.kind === "delete") {
    value = null;
    expected = edit.value;
  } else {
    const result = parsed();
    if ("problem" in result) {
      problem.value = result.problem;
      return;
    }
    value = result.value;
    expected = edit.kind === "edit" ? edit.value : undefined;
  }
  saving.value = true;
  let result: SavedDataEditResult;
  try {
    result = await props.player.editSavedData({ key, value, expected });
  } finally {
    saving.value = false;
  }
  if (result.kind === "saved") emit("saved", { key: name.value, deleted: value === null });
  else if (result.kind === "busy") problem.value = "The script is saving… try again in a moment.";
  else if (result.kind === "changed")
    problem.value =
      edit.kind === "add"
        ? "This key exists now. Close this and edit its value instead."
        : "This value changed meanwhile. Close this and open it again to edit the current value.";
  else problem.value = result.message;
}
</script>

<template>
  <Dialog :open="edit !== null" @update:open="(open) => !open && !saving && emit('close')">
    <!-- Within the viewport, scrolling, so the fields and Save stay reachable on a short screen. -->
    <DialogContent class="max-h-[calc(100dvh-2rem)] overflow-y-auto" data-storage-editor>
      <DialogHeader>
        <DialogTitle class="break-all">{{ title }}</DialogTitle>
        <DialogDescription>
          <template v-if="live">
            Applies from the running session's next load of this key.
          </template>
          <template v-else>Applies from the next Start.</template>
        </DialogDescription>
      </DialogHeader>
      <form class="grid gap-4 text-sm" novalidate @submit.prevent="submit">
        <template v-if="edit?.kind === 'delete'">
          <p>Loads use their own defaults. Saved photos stay until no saved value uses them.</p>
        </template>
        <template v-else>
          <div v-if="edit?.kind === 'add'" class="grid gap-2">
            <label class="grid gap-2">
              Key
              <Input
                ref="keyField"
                v-model="name"
                autocomplete="off"
                spellcheck="false"
                :aria-invalid="keyRefused ? 'true' : undefined"
                :aria-describedby="keyHintId"
                data-storage-editor-key
                @blur="keyRefused = keyEndsOnId"
              />
            </label>
            <!-- The hint's place keeps the refusal's room, so that a refusal moves nothing below it. -->
            <div class="grid">
              <p
                :id="keyHintId"
                class="col-start-1 row-start-1"
                :class="keyRefused ? 'text-destructive' : 'text-muted-foreground'"
                aria-live="polite"
                data-storage-editor-key-hint
              >
                {{ keyRefused ? KEY_REFUSED : KEY_HINT }}
              </p>
              <p class="invisible col-start-1 row-start-1" aria-hidden="true">{{ KEY_REFUSED }}</p>
            </div>
          </div>
          <label class="grid gap-2">
            Type
            <span data-field-pan>
              <select
                v-model="type"
                class="min-h-11 rounded-md border bg-background p-2"
                data-storage-editor-type
                @change="convertDraft"
              >
                <option v-for="(label, name) in typeLabels" :key="name" :value="name">
                  {{ label }}
                </option>
              </select>
            </span>
          </label>
          <label v-if="type === 'boolean'" class="flex min-h-11 items-center justify-between gap-4">
            Value
            <Switch v-model="flag" data-storage-editor-flag />
          </label>
          <label v-else-if="type === 'number' || type === 'integer'" class="grid gap-2">
            Value
            <Input
              v-model="text"
              :inputmode="type === 'integer' ? 'numeric' : 'decimal'"
              autocomplete="off"
              data-storage-editor-value
            />
          </label>
          <label v-else class="grid gap-2">
            Value
            <Textarea v-model="text" spellcheck="false" data-storage-editor-value />
            <span v-if="type === 'advanced'" class="text-muted-foreground">
              The stored form: a list is
              <code class="wrap-anywhere">{"kind":"list","items":[1,"two"]}</code>, an object
              <code class="wrap-anywhere"
                >{"kind":"object","properties":[{"name":"level","value":2}]}</code
              >.
            </span>
          </label>
          <p class="text-muted-foreground">The script checks the type when it loads the value.</p>
        </template>
        <Alert v-if="problem" variant="destructive" data-storage-editor-problem>
          <AlertDescription>{{ problem }}</AlertDescription>
        </Alert>
        <DialogActions>
          <Button
            type="button"
            variant="outline"
            class="min-h-11"
            :disabled="saving"
            @click="emit('close')"
          >
            Cancel
          </Button>
          <Button
            type="submit"
            :variant="edit?.kind === 'delete' ? 'destructive' : 'default'"
            class="min-h-11"
            :disabled="saving"
            data-storage-editor-save
          >
            {{ edit?.kind === "delete" ? "Delete" : "Save" }}
          </Button>
        </DialogActions>
      </form>
    </DialogContent>
  </Dialog>
</template>
