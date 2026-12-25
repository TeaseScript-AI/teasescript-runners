import { useEventListener } from "@vueuse/core";
import { watch } from "vue";

/**
 * A phone's Chrome hit-tests a tap's click when it sends it, so a tap would press a button that appeared under the
 * finger (#7702): a click on a button in `controls` is stopped when the last down of any pointer came before the first
 * frame that shows them for the interaction of `presentedAt`, since nobody means a button they cannot see yet (#8027).
 * Any pointer, as WebKit names its mouse in a tap's click; a later down only makes a press later.
 */
export function useFreshPress(controls: () => Element | null, presentedAt: () => number) {
  // When the last down of any pointer began, until a click or a cancel ends it; a down of an earlier interaction stays,
  // being older than this one's controls.
  let downAt: number | null = null;
  // When a frame's callback first found the controls showing, null until then: their entrance starts transparent.
  let shownAt: number | null = null;
  const noteShown = (presented: number) => {
    requestAnimationFrame(() => {
      if (presentedAt() !== presented) return;
      const button = controls()?.querySelector("button");
      if (button && !button.checkVisibility({ opacityProperty: true })) noteShown(presented);
      else shownAt = performance.now();
    });
  };
  watch(
    presentedAt,
    (presented) => {
      shownAt = null;
      noteShown(presented);
    },
    { flush: "post", immediate: true },
  );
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
      if (began === null || (shownAt !== null && began >= shownAt)) return;
      const button = event.target instanceof Element ? event.target.closest("button") : null;
      if (!button || !controls()?.contains(button)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
    },
    { capture: true },
  );
}
