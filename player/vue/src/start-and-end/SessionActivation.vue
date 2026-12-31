<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { Button } from "@/components/ui/button";
import PlayerActionButton from "@/components/PlayerActionButton.vue";
import ScrollArea from "@/components/ui/scroll-area/ScrollArea.vue";
import ProblemCard, { type Problem } from "./ProblemCard.vue";
import { useKeptTop } from "./keptTop";

// The start page (docs/ui/playroom-ui/START-RESUME-AND-END-A-SESSION.md "Session start and user activation"): the script's title and author from
// its header above the explicit Start, or Continue for the session the script keeps, whose click is the user activation
// audible playback relies on; before Start, the `outdated` card where it is given. The debug room's (DEBUGGER.md "Debug
// room") names its session and, once it has something to delete, offers to start it anew.
const props = defineProps<{
  activation: "start" | "continue" | null;
  /** Why Start shows instead of Continue, where the page has a reason (`useKeptSession`). */
  outdated: Problem | null;
  title: string;
  author: string;
  debugRoom: boolean;
  /** Whether the debug room has a session or saved values to delete. */
  startAnew: boolean;
  /**
   * After a lost connection, what the click recovers, shown where Start would be (docs/ui/playroom-ui/START-RESUME-AND-END-A-SESSION.md "Session
   * end and failure"); the stop dialog says why.
   */
  recovery?: "start" | "continue" | null;
}>();
defineEmits<{ activate: []; reload: []; reset: [] }>();
const label = computed(() =>
  props.activation === "continue"
    ? props.debugRoom
      ? "Continue debug session"
      : "Continue"
    : props.debugRoom
      ? "Start debug session"
      : "Start",
);
const page = ref<HTMLElement | null>(null);
const kept = useKeptTop(page);
// Focus inside a closing dialog counts as idle. Keep focus on any control the player chose outside it.
function focusIfIdle() {
  const active = document.activeElement;
  if (
    active &&
    active !== document.body &&
    !active.closest('[data-slot="dialog-content"][data-state="closed"]')
  )
    return;
  page.value?.querySelector<HTMLElement>("[data-session-start]")?.focus();
}
onMounted(focusIfIdle);
// The control appears once the kept session is known, after the page mounts.
watch(
  () => props.activation !== null || !!props.recovery,
  (shown) => shown && focusIfIdle(),
  { flush: "post" },
);
defineExpose({ focusIfIdle });
</script>

<template>
  <div class="session-activation" data-session-activation>
    <ScrollArea class="size-full" label="Start page">
      <div ref="page" class="session-activation-page" :style="kept.style.value">
        <div v-if="title || author" class="mb-12 grid justify-items-center gap-2 text-center">
          <p v-if="title" class="text-3xl font-semibold text-balance" data-start-title>
            {{ title }}
          </p>
          <p v-if="author" class="text-lg text-muted-foreground" data-start-author>
            {{ "by " + author }}
          </p>
        </div>
        <template v-if="activation">
          <ProblemCard
            v-if="outdated"
            class="mb-4"
            title="This session can't continue"
            :summary="
              outdated.summary?.replaceAll('{start}', label) ??
              `The Playroom has been updated and can no longer resume this session. Choose ${label} to begin this Tease again.`
            "
            :problems="outdated.message === '' ? [] : [outdated]"
            data-outdated-session
            @toggle="kept.keep"
          />
          <PlayerActionButton data-session-start @click="$emit('activate')">{{
            label
          }}</PlayerActionButton>
          <template v-if="debugRoom && startAnew">
            <p class="mt-4 text-center text-sm text-balance text-muted-foreground">
              Reload replaces the debug session and keeps what it saved. Reset deletes both.
            </p>
            <div class="flex flex-col gap-2 sm:flex-row">
              <Button
                type="button"
                variant="ghost"
                class="min-h-11"
                data-debug-reload
                @click="$emit('reload')"
              >
                Reload session
              </Button>
              <Button
                type="button"
                variant="ghost"
                class="min-h-11"
                data-debug-reset
                @click="$emit('reset')"
              >
                Reset session
              </Button>
            </div>
          </template>
        </template>
        <PlayerActionButton
          v-else-if="recovery"
          data-session-start
          data-connection-recover
          @click="$emit('activate')"
          >{{ recovery === "continue" ? "Continue" : "Start again" }}</PlayerActionButton
        >
      </div>
    </ScrollArea>
  </div>
</template>

<style scoped>
/* Below the top bar, as the page of a Tease that cannot start, and centred in the window as the bottom padding keeps
   it; a page taller than the space, such as one with the card on a phone held sideways, scrolls there with the overlay
   scroll bar, which takes no width from it (#6992), also from the empty room around its content (#7007). Its least
   height is its region's, as on that page. */
.session-activation {
  position: absolute;
  z-index: 30;
  inset: var(--player-header-size) 0 0;
  container-type: size;
  /* Its own value: a closing modal dialog leaves the body without presses for a moment (#6502). */
  pointer-events: auto;
}
.session-activation-page {
  display: grid;
  min-height: 100cqh;
  place-content: safe center;
  gap: 8px;
  justify-items: center;
  padding: var(--player-edge-space) var(--player-edge-space)
    calc(var(--player-header-size) + var(--player-edge-space));
}
</style>
