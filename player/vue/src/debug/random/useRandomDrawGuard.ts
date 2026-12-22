import { useEventListener } from "@vueuse/core";
import { SIDEBAR_KEYBOARD_SHORTCUT } from "@/components/ui/sidebar/utils";

// While the random draw picker asks (DEBUGGER.md "Random draws"), the page stays readable, but only these controls take
// input: the picker with its code's large view, the wait dialog, the dimmed page behind a modal dialog or the narrow
// drawer, the title bar's theme, fullscreen and notification controls with a tap that reveals it, panel resizing, and the
// Debug panel's tabs. Everything else, such as the tools menu, Settings, the panel's switches and the chat, waits.
const USABLE = [
  "[data-random-draw-picker]",
  "[data-code-block-lightbox]",
  // A request the engine does not answer, a draw's outcome included, still offers Stop and Keep waiting.
  "[data-session-wait-dialog]",
  // A modal dialog's dimmed page: the large view, or the wait dialog when a request goes unanswered.
  '[data-slot="dialog-overlay"]',
  // The narrow drawer's scrim, over the title bar too: a press closes the drawer, as with no picker (#7384).
  '[data-slot="sheet-overlay"]',
  "[data-theme-mode-control]",
  "[data-fullscreen-control]",
  "[data-notification-bell]",
  "[data-player-notification-panel]",
  '[role="separator"]',
  '[data-debug-panel] [role="tablist"]',
  "[data-debug-now]",
  "[data-debug-variables]",
  "[data-debug-log]",
].join(",");
// Inside a usable area, what still acts on the session.
const UNUSABLE = "[data-notice-action]";
// The title bar's own space, whose tap reveals an auto-hidden bar (PlayerTopBar.vue); its controls stay as listed.
const BAR = "[data-player-top-bar]";
// Keys that only move focus or close a menu, which stay available everywhere.
const NAVIGATION_KEYS: ReadonlySet<string> = new Set(["Tab", "Escape", "Shift"]);
const CONTROLS =
  'button, input, textarea, select, [contenteditable="true"], [role="button"], [role="switch"], [role="tab"], [role="menuitem"], [role="radio"], [role="checkbox"], [role="option"], [role="slider"]';

/** Keeps only the usable controls working while `active` holds. */
export function useRandomDrawGuard(active: () => boolean) {
  const guard = (event: Event) => {
    if (!active() || !(event.target instanceof Element)) return;
    const target = event.target;
    // The page's own shortcut for the tools sidebar waits too, from wherever it is pressed.
    const shortcut =
      event instanceof KeyboardEvent &&
      event.key === SIDEBAR_KEYBOARD_SHORTCUT &&
      (event.metaKey || event.ctrlKey);
    if (!shortcut && target.closest(USABLE) !== null && target.closest(UNUSABLE) === null) return;
    if (!shortcut && target.closest(BAR) !== null && target.closest(CONTROLS) === null) return;
    // Keys go to the page for scrolling; only a control's keys act.
    if (
      !shortcut &&
      event instanceof KeyboardEvent &&
      (NAVIGATION_KEYS.has(event.key) || target.closest(CONTROLS) === null)
    )
      return;
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  // Releases stay free, so a resize that started on a usable handle ends wherever the pointer is let go.
  for (const type of ["pointerdown", "mousedown", "click", "dblclick", "keydown"] as const)
    useEventListener(window, type, guard, { capture: true });
}
