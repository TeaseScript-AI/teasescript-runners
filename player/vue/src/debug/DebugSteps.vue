<script setup lang="ts">
import { nextTick, ref, watch } from "vue";
import { Button } from "@/components/ui/button";
import type { DebugSteps } from "./useDebugSteps";

// The Debug panel's Steps section (DEBUGGER.md "Execution modes"): where the session stands among its statements, and
// Step and Run where they apply. A pressed button that goes away hands keyboard focus to the one that stays.
const props = defineProps<{ steps: DebugSteps }>();
const section = ref<HTMLElement | null>(null);
watch(
  () => [props.steps.view.value?.step ?? null, props.steps.view.value?.run ?? false] as const,
  async ([step, run]) => {
    const active = document.activeElement;
    const focused = active instanceof HTMLElement ? active.dataset.debugStepsAction : undefined;
    const gone = (focused === "step" && step === null) || (focused === "run" && !run);
    if (!gone) return;
    await nextTick();
    section.value?.querySelector<HTMLElement>("[data-debug-steps-action]")?.focus();
  },
  // Before the update, while the pressed button is still in the document and focused.
  { flush: "pre" },
);
</script>

<template>
  <section
    v-if="steps.view.value"
    ref="section"
    aria-labelledby="debug-steps"
    class="grid gap-2"
    data-debug-steps
  >
    <h3 id="debug-steps" class="font-semibold">Steps</h3>
    <!-- A live region, so a Step to another place with the same words is announced too. -->
    <p class="break-words" aria-live="polite">
      <span data-debug-steps-line>{{ steps.view.value.line }}</span>
      <template v-if="steps.view.value.place">
        <!-- A no-break space keeps the separator with the place where the line wraps. -->
        ·&nbsp;<span class="break-words font-mono" data-debug-steps-place>{{
          steps.view.value.place
        }}</span>
      </template>
    </p>
    <p v-if="steps.view.value.reason" class="text-muted-foreground" data-debug-steps-reason>
      {{ steps.view.value.reason }}
    </p>
    <div v-if="steps.view.value.step || steps.view.value.run" class="grid grid-cols-2 gap-2">
      <Button
        v-if="steps.view.value.step"
        class="min-w-0"
        variant="outline"
        size="sm"
        data-debug-steps-action="step"
        :disabled="steps.view.value.step === 'waiting'"
        @click="steps.step()"
      >
        Step
      </Button>
      <Button
        v-if="steps.view.value.run"
        class="min-w-0"
        variant="outline"
        size="sm"
        data-debug-steps-action="run"
        @click="steps.run()"
      >
        Run
      </Button>
    </div>
  </section>
</template>
