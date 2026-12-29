import { onBeforeUpdate, onUpdated, type Ref } from "vue";

/**
 * Keeps keyboard focus when an update removes the focused button from `container`, such as a dismissed notice or a
 * permanent button: focus moves to the button now at the same position, or the last one; with none left, `noneLeft`
 * decides. Call it in the component that renders the buttons, whose updates it follows.
 */
export function useFocusRecovery(
  container: Readonly<Ref<HTMLElement | null>>,
  {
    noneLeft,
    preventScroll = false,
  }: { readonly noneLeft?: () => void; readonly preventScroll?: boolean },
) {
  let focusedIndex: number | null = null;
  let focused: HTMLElement | undefined;
  const controls = () => [...(container.value?.querySelectorAll<HTMLElement>("button") ?? [])];
  onBeforeUpdate(() => {
    const before = controls();
    const index = before.findIndex((control) => control === document.activeElement);
    focusedIndex = index < 0 ? null : index;
    focused = before[index];
  });
  onUpdated(() => {
    const index = focusedIndex;
    focusedIndex = null;
    // Only a removed control loses focus; one that remains was blurred on purpose.
    if (index === null || focused?.isConnected || container.value?.contains(document.activeElement))
      return;
    // Focus moved on purpose stays where it went; only focus dropped to the document or to a surrounding element, such
    // as a popover's own content box, is recovered.
    const active = document.activeElement;
    if (
      active &&
      active !== document.body &&
      !(container.value && active.contains(container.value))
    )
      return;
    const remaining = controls();
    const next = remaining[Math.min(index, remaining.length - 1)];
    if (next) next.focus({ preventScroll });
    else noneLeft?.();
  });
}
