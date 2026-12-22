import { useEventListener } from "@vueuse/core";
import { CONVERSATION_ENTRANCE_MS } from "../../../presentation/conversation-entrance.js";

/**
 * Whether a press that began at `downAt` began once the controls of the interaction that appeared at `presentedAt` had
 * come in: an entrance's length later, also where nothing moves, so nobody presses what they cannot have read (#7703).
 */
export function cameIn(downAt: number, presentedAt: number): boolean {
  return downAt >= presentedAt + CONVERSATION_ENTRANCE_MS;
}

/**
 * A phone's Chrome hit-tests a tap's click when it sends it, so a quick second tap would press the button that came in
 * under the finger (#7702): a click on a button in `controls` is stopped when the last down of any pointer did not
 * `cameIn`. Any pointer, as WebKit names its mouse in a tap's click; a later down only makes a press later.
 */
export function useFreshPress(controls: () => Element | null, presentedAt: () => number) {
  // When the last down of any pointer began, until a click or a cancel ends it; a down of an earlier interaction stays,
  // being older than this one's controls.
  let downAt: number | null = null;
  useEventListener(
    document,
    "pointerdown",
    (event: PointerEvent) => {
      downAt = event.timeStamp;
    },
    { capture: true },
  );
  useEventListener(
    document,
    "pointercancel",
    () => {
      downAt = null;
    },
    { capture: true },
  );
  useEventListener(
    document,
    "click",
    (event: MouseEvent) => {
      // A key's click, like the one `click()` makes, names pointer -1.
      if (!(event instanceof PointerEvent) || event.pointerId === -1) return;
      const began = downAt;
      downAt = null;
      if (began === null || cameIn(began, presentedAt())) return;
      const button = event.target instanceof Element ? event.target.closest("button") : null;
      if (!button || !controls()?.contains(button)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
    },
    { capture: true },
  );
}
