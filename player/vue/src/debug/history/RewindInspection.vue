<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from "vue";
import { Loader2 } from "@lucide/vue";
import { Button } from "@/components/ui/button";
import type { DebugRewind } from "./useDebugRewind";

// Debug's rewind while it holds the live session (DEBUGGER.md "Rewind"): its status, which a screen reader hears, Forward
// to the next point, and Back to live. Back is each answer's Back to here. `working` is the Playroom's.
const props = defineProps<{ rewind: DebugRewind; working: boolean }>();

const status = computed(() => {
  const phase = props.rewind.phase.value;
  const at = props.rewind.position.value;
  // Once Back to live is pressed, a point still loading is no longer awaited: its Loading goes.
  if (phase === null || at === null || (phase === "loading" && props.rewind.releasing.value))
    return "";
  return `${phase === "loading" ? "Loading" : "Reviewing"} · Point ${at.point} of ${at.of}`;
});
// The last point: Forward has nowhere to go.
const last = computed(() => !props.working && !props.rewind.state.value.inspection?.canForward);

const forwardButton = ref<InstanceType<typeof Button> | null>(null);
const returnButton = ref<InstanceType<typeof Button> | null>(null);
function element(button: InstanceType<typeof Button> | null): HTMLElement | null {
  const rendered: unknown = button?.$el;
  return rendered instanceof HTMLElement ? rendered : null;
}
// Focus stays on the bar's commands: Back to here goes as the hold begins, and focus it left on nothing comes to Back to
// live, the one command while the point loads. Forward keeps it while its point loads (`aria-disabled`), and gives it
// to Back to live at the last point, before it becomes unavailable.
onMounted(async () => {
  await nextTick();
  const active = document.activeElement;
  if (active === null || active === document.body) element(returnButton.value)?.focus();
});
watch(
  last,
  (now) => {
    const forward = element(forwardButton.value);
    if (now && forward !== null && document.activeElement === forward)
      element(returnButton.value)?.focus();
  },
  { flush: "pre" },
);
function forward() {
  if (!props.working) props.rewind.forward();
}
</script>

<template>
  <!-- Above the composer, where the transcript draws nothing while held (Transcript `held`). -->
  <div class="rewind-inspection">
    <!-- The commands keep their place: the status takes a row of its own where it cannot share theirs, and a refusal -->
    <!-- takes a row above them while it shows, as the bar grows up from the composer. -->
    <section
      class="grid w-full gap-2 rounded-lg border bg-background p-2 text-sm shadow-lg"
      aria-label="Debug rewind"
      data-rewind-inspection
    >
      <p v-if="rewind.problem.value" class="text-destructive" role="alert" data-rewind-problem>
        {{ rewind.problem.value }}
      </p>
      <div class="flex flex-wrap items-center gap-2">
        <p class="min-w-0 flex-[1_1_12rem] font-medium" role="status" data-rewind-status>
          {{ status }}
        </p>
        <div class="ms-auto flex gap-2">
          <!-- While its point loads, Forward looks unavailable but keeps focus, as `aria-disabled` says. -->
          <span class="flex" :class="{ 'opacity-50': working }">
            <Button
              ref="forwardButton"
              variant="outline"
              class="min-h-11"
              :disabled="last"
              :aria-disabled="working ? 'true' : undefined"
              data-rewind-forward
              @click="forward"
            >
              Forward
            </Button>
          </span>
          <Button
            ref="returnButton"
            class="min-h-11"
            :aria-busy="rewind.releasing.value"
            data-rewind-return
            @click="rewind.returnToLive()"
          >
            <!-- The progress icon's place is kept: it shows once the release begins. -->
            <Loader2
              :class="rewind.releasing.value ? 'motion-safe:animate-spin' : 'invisible'"
              aria-hidden="true"
            />
            Back to live
          </Button>
        </div>
      </div>
    </section>
  </div>
</template>

<style scoped>
.rewind-inspection {
  display: grid;
  justify-items: center;
  padding-bottom: 8px;
}
.rewind-inspection > * {
  max-width: 36rem;
  pointer-events: auto;
}
</style>
