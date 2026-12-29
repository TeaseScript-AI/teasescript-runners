<script lang="ts">
import type { Problem } from "./ProblemCard.vue";

export interface ScriptFailure {
  readonly title: string;
  /** What the player reads. */
  readonly summary: string;
  /** For the creator, under Technical details: the diagnostics, or other problems, that keep the script from starting. */
  readonly problems: readonly Problem[];
}
</script>

<script setup lang="ts">
import { ref } from "vue";
import ScrollArea from "@/components/ui/scroll-area/ScrollArea.vue";
import ProblemCard from "./ProblemCard.vue";
import { useKeptTop } from "./keptTop";

// Shown instead of Start when the script cannot run (docs/ui/playroom-ui/START-RESUME-AND-END-A-SESSION.md "Session start and user activation"):
// a sentence for the player, and what the creator needs to fix collapsed below it, rather than an empty Playroom.
defineProps<{ failure: ScriptFailure }>();
const page = ref<HTMLElement | null>(null);
const kept = useKeptTop(page);
</script>

<template>
  <div class="script-failure" data-script-failure>
    <ScrollArea class="size-full" :label="failure.title">
      <div ref="page" class="script-failure-page" :style="kept.style.value">
        <ProblemCard
          :title="failure.title"
          :summary="failure.summary"
          :problems="failure.problems"
          @toggle="kept.keep"
        />
      </div>
    </ScrollArea>
  </div>
</template>

<style scoped>
/* Over the composition below the top bar, like Start, so that the bar stays reachable; the bottom padding as tall as the
   bar keeps the card centred in the window. A card taller than the space scrolls here with the overlay scroll bar, also
   from the empty room around it (#7007). The page's least height is its region's (`cqh`), not its parent's, which grows
   with it: the scroll bar shows once its parent has outgrown the region. */
.script-failure {
  position: absolute;
  z-index: 30;
  inset: var(--player-header-size) 0 0;
  container-type: size;
  /* Its own value: a closing modal dialog leaves the body without presses for a moment (#6502). */
  pointer-events: auto;
}
.script-failure-page {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  min-height: 100cqh;
  place-items: center;
  padding: 0 var(--player-edge-space) var(--player-header-size);
}
</style>
