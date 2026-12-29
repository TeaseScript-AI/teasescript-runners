<script setup lang="ts">
import { toRef } from "vue";
import { toast } from "vue-sonner";
import { Toaster } from "@/components/ui/sonner";
import type { PlayerNoticeLevel } from "../../../presentation/notices.js";
import type { PlayerNotification } from "./usePlayerNotifications.js";
import { usePlayerToasts } from "./usePlayerToasts.js";

// Temporary toasts for new Playroom notices (docs/ui/playroom-ui/START-RESUME-AND-END-A-SESSION.md
// "Playroom notices"); the notification panel keeps every notice.
const props = defineProps<{
  notifications: readonly PlayerNotification[];
  /** Notifications up to this sequence were seen in the panel, which replaces their toasts. */
  seenSequence: number;
  themeMode: "light" | "dark";
}>();

const toasterId = "player-notices";
const durations: Record<PlayerNoticeLevel, number> = { info: 5000, warning: 8000, error: 10000 };
const offset = {
  top: "var(--player-top-band)",
  left: "var(--player-edge-space)",
  right: "var(--player-edge-space)",
};
// Sonner adds the browser's top inset to the offset on a phone; the band holds it already.
const mobileOffset = {
  ...offset,
  top: "calc(var(--player-top-band) - env(safe-area-inset-top, 0px))",
};

usePlayerToasts(toRef(props, "notifications"), toRef(props, "seenSequence"), {
  show: (id, notice) =>
    toast[notice.level](notice.message, {
      id,
      toasterId,
      duration: durations[notice.level],
      ...(notice.action && { action: { label: notice.action.label, onClick: notice.action.run } }),
    }),
  dismiss: (id) => toast.dismiss(id),
});
</script>

<template>
  <!-- In the body, after the dialogs it opens over: a notice stands above a script's popup. -->
  <Teleport to="body">
    <div class="player-toasts">
      <Toaster
        :id="toasterId"
        position="top-center"
        :theme="themeMode"
        rich-colors
        :visible-toasts="3"
        :offset="offset"
        :mobile-offset="mobileOffset"
      />
    </div>
  </Teleport>
</template>

<style>
/* The theme's status roles colour each level: its soft tint as the surface, its solid tone for the border and icon. */
.player-toasts [data-sonner-toaster][data-sonner-theme] {
  --info-bg: var(--theme-status-info-soft, Canvas);
  --info-border: var(--theme-status-info, CanvasText);
  --info-text: var(--foreground, CanvasText);
  --warning-bg: var(--theme-status-warning-soft, Canvas);
  --warning-border: var(--theme-status-warning, CanvasText);
  --warning-text: var(--foreground, CanvasText);
  --error-bg: var(--theme-status-error-soft, Canvas);
  --error-border: var(--theme-status-error, CanvasText);
  --error-text: var(--foreground, CanvasText);
}
/* The action matches the Playroom's outline buttons, light in the light theme and dark in the dark theme, instead of
   Sonner's inverted button. */
.player-toasts [data-sonner-toast][data-styled="true"] [data-button] {
  border: 1px solid var(--color-border);
  background: var(--color-background);
  color: var(--color-foreground);
}
.player-toasts [data-sonner-toast][data-styled="true"] [data-button]:hover {
  background: var(--color-accent);
  color: var(--color-accent-foreground);
}
/* Toasts beyond the visible three wait hidden behind the stack, out of reach of the keyboard too. */
.player-toasts [data-sonner-toast][data-visible="false"] {
  visibility: hidden;
}
.player-toasts [data-sonner-toast][data-type="info"] [data-icon] {
  color: var(--theme-status-info, CanvasText);
}
.player-toasts [data-sonner-toast][data-type="warning"] [data-icon] {
  color: var(--theme-status-warning, CanvasText);
}
.player-toasts [data-sonner-toast][data-type="error"] [data-icon] {
  color: var(--theme-status-error, CanvasText);
}
</style>
