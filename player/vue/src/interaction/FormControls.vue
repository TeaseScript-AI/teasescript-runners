<script setup lang="ts">
import { Toggle } from "reka-ui";
import PlayerActionButton from "../components/PlayerActionButton.vue";
import type { PlayerFormPresentation } from "../../../presentation/model.js";
import ChoiceField from "./ChoiceField.vue";

// One form stays in place while the player edits it: its fields wrap, its buttons follow, and the conversation alone
// scrolls them (#6991). Each toggle and cycle stacks all it can show in one cell, so it keeps the width of the widest
// and a press never resizes it (Owner decision, 2026-10-07; #6991). No control is greyed while the form's edits are
// under way: each press is its own edit, applied in order.
defineProps<{ form: PlayerFormPresentation; accessibleName: string; openList: () => boolean }>();
const emit = defineEmits<{
  step: [fieldId: string, option?: number];
  submit: [];
  cancel: [];
  dismiss: [];
  clear: [];
}>();
</script>

<template>
  <div
    data-foreground-controls
    data-form-controls
    role="group"
    :aria-label="accessibleName"
    class="flex min-w-0 flex-col items-center"
  >
    <div class="flex w-full min-w-0 flex-wrap justify-center gap-2">
      <template v-for="field in form.fields" :key="field.id">
        <!-- A toggle button (aria-pressed): its mark and announced state, not its fill, show whether it is on. -->
        <Toggle
          v-if="field.kind === 'toggle'"
          as-child
          :model-value="field.pressed"
          @update:model-value="emit('step', field.id)"
        >
          <PlayerActionButton :data-form-field="field.id" :authored-fill="field.authoredFill">
            <template v-if="field.state === null"
              ><span aria-hidden="true" class="state-stack"
                ><span :class="{ invisible: !field.pressed }">✓</span
                ><span :class="{ invisible: field.pressed }">✗</span></span
              >{{ field.label }}</template
            >
            <span v-else class="state-stack">
              <span>{{ field.label }}: {{ field.state }}</span>
              <span v-for="(shown, index) in field.states" :key="index" class="invisible"
                >{{ field.label }}: {{ shown }}</span
              >
            </span>
          </PlayerActionButton>
        </Toggle>
        <!-- A typed field opens in the composer; the edited one is marked current. -->
        <PlayerActionButton
          v-else-if="field.kind === 'value'"
          :data-form-field="field.id"
          :data-editing="field.editing ? '' : undefined"
          :aria-current="field.editing ? 'true' : undefined"
          :authored-fill="field.authoredFill"
          @click="emit('step', field.id)"
        >
          {{ field.label }}: {{ field.state ?? (field.optional ? "Not set" : "Set…") }}
        </PlayerActionButton>
        <ChoiceField
          v-else
          :field="field"
          :open-list="openList"
          @step="(option) => emit('step', field.id, option)"
        >
          <span class="state-stack">
            <span>{{ field.label }}: {{ field.state }}</span>
            <span v-for="(shown, index) in field.states" :key="index" class="invisible"
              >{{ field.label }}: {{ shown }}</span
            >
          </span>
        </ChoiceField>
      </template>
    </div>
    <div class="flex w-full min-w-0 flex-wrap items-center justify-center gap-2" data-form-actions>
      <template v-if="form.editor">
        <PlayerActionButton label="Back" @click="emit('dismiss')" />
        <PlayerActionButton v-if="form.editor.optional" label="Clear" @click="emit('clear')" />
      </template>
      <PlayerActionButton
        :authored-fill="form.submit.authoredFill"
        :label="form.submit.label"
        @click="emit('submit')"
      />
      <PlayerActionButton
        v-if="form.cancel"
        :authored-fill="form.cancel.authoredFill"
        :label="form.cancel.label"
        @click="emit('cancel')"
      />
    </div>
  </div>
</template>

<style scoped>
[data-form-controls] {
  gap: 8px;
  padding-block-start: var(--player-entry-gap);
}
/* The edited field stays pressed in, besides its text and announced state. A toggle does not: like any action button,
   it looks pressed in only while held (Owner decision on #512, 2026-10-09). */
[data-form-controls] [data-editing] {
  background: var(--story-choice-pressed);
  box-shadow: inset 0 1px 3px #00000030;
}
.state-stack {
  display: inline-grid;
}
.state-stack > * {
  grid-area: 1 / 1;
}
</style>
