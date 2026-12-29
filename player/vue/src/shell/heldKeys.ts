import { useEventListener } from "@vueuse/core";

/**
 * A button ignores Enter and Space held down since before focus reached it (docs/ui/playroom-ui/ANSWER-AND-USE-DIALOGS.md, "Input
 * growth, focus, and keyboard behavior"): the held key's repeat would click it with Enter, or arm it with Space for the
 * key's release, as when focus moves to a new choice while the Space that skipped a message is still down. Other keys
 * pass.
 */
export function useHeldKeyGuard() {
  const down = new Map<string, number>();
  let focusedAt = 0;
  useEventListener(document, "focusin", () => (focusedAt = performance.now()), { capture: true });
  useEventListener(
    document,
    "keydown",
    (event: KeyboardEvent) => {
      if (!event.repeat) down.set(event.code, performance.now());
      if (
        (event.key !== "Enter" && event.key !== " ") ||
        !(event.target instanceof HTMLButtonElement)
      )
        return;
      // A repeat of a press this page did not see counts as older than the focus.
      const since = down.get(event.code);
      if (since !== undefined && since >= focusedAt) return;
      event.preventDefault();
      // Before the button's own key handlers, such as a menu trigger's.
      event.stopPropagation();
    },
    { capture: true },
  );
  useEventListener(document, "keyup", (event: KeyboardEvent) => down.delete(event.code), {
    capture: true,
  });
  useEventListener(window, "blur", () => down.clear());
}
