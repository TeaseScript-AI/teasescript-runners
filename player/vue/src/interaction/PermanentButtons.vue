<script setup lang="ts">
import { ref } from "vue";
import PlayerActionButton from "@/components/PlayerActionButton.vue";
import type { PlayerPermanentButtonPresentation } from "../../../presentation/model.js";
import { useFocusRecovery } from "../lib/useFocusRecovery.js";

// The script's permanent buttons in creation order. A button whose block runs stays in place, inactive, and keeps
// keyboard focus.
const props = defineProps<{ buttons: readonly PlayerPermanentButtonPresentation[] }>();
const emit = defineEmits<{ press: [buttonId: number] }>();
const group = ref<HTMLElement | null>(null);

useFocusRecovery(group, { preventScroll: true });

function press(button: PlayerPermanentButtonPresentation) {
  if (!button.busy) emit("press", button.buttonId);
}
</script>

<template>
  <div ref="group" class="permanent-buttons">
    <PlayerActionButton
      v-for="button in buttons"
      :key="button.buttonId"
      :label="button.label"
      :authored-fill="button.authoredFill"
      :inactive="button.busy"
      :data-permanent-button="button.buttonId"
      @click="press(button)"
    />
  </div>
</template>

<style scoped>
.permanent-buttons {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  padding: 6px;
}
</style>
