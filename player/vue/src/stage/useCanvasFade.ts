import { onScopeDispose, watch, type Ref } from "vue";

// The Photo colour fade (docs/ui/playroom-ui/STAGE-MEDIA-AND-TIMERS.md "Stage and media presentation"): the canvas
// alone takes the photo's colour, and its old colour fades out over the new one.

const FIELD = "--player-field";

/**
 * Gives the canvas the colour `colour` holds, written on the canvas element alone. A change fades out over `duration`
 * milliseconds on the canvas's `::after`, from the colour on screen, so a change during a fade goes on from where that
 * fade is; the first colour, a duration of 0 and reduced motion change it at once, and either ends a fade running.
 */
export function useCanvasFade(
  canvas: Readonly<Ref<HTMLElement | undefined>>,
  colour: Readonly<Ref<string>>,
  duration: Readonly<Ref<number>>,
) {
  let fade: Animation | undefined;
  function stop() {
    fade?.cancel();
    fade = undefined;
  }
  function clear(element: HTMLElement) {
    stop();
    element.style.removeProperty(FIELD);
    delete element.dataset.canvasFade;
  }
  /**
   * The colour the canvas shows: its own, under the layer's at the layer's opacity, as one solid over another
   * composites; from resolved colours, so that changes in a row do not nest their mixes.
   */
  function shown(element: HTMLElement): string {
    const own = getComputedStyle(element).backgroundColor;
    const layer = getComputedStyle(element, "::after");
    const opacity = Number(layer.opacity);
    return opacity > 0
      ? `color-mix(in srgb, ${layer.backgroundColor} ${opacity * 100}%, ${own})`
      : own;
  }
  const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
  const still = () => duration.value === 0 || reducedMotion.matches;
  // Off and reduced motion: the layer's fade ends, and `style.css` ends the vignette's running transitions with it.
  const settle = () => {
    const element = canvas.value;
    if (element?.dataset.canvasFade !== undefined)
      element.dataset.canvasFade = still() ? "still" : "";
    if (still()) stop();
  };
  reducedMotion.addEventListener("change", settle);
  watch(duration, settle);
  watch(
    [canvas, colour],
    ([element, target], [previous]) => {
      if (previous && previous !== element) clear(previous);
      if (!element) return;
      element.dataset.canvasFade = still() ? "still" : "";
      const written = element.style.getPropertyValue(FIELD);
      if (written === target) return;
      // The colour on screen is the field at rest: the page's style is read only while a fade shows.
      const showing = fade !== undefined && fade.playState !== "finished";
      const from = still() || written === "" ? undefined : showing ? shown(element) : written;
      stop();
      element.style.setProperty(FIELD, target);
      if (from === undefined) return;
      fade = element.animate(
        { backgroundColor: [from, from], opacity: [1, 0] },
        { duration: duration.value, easing: "ease", pseudoElement: "::after" },
      );
    },
    { immediate: true },
  );
  onScopeDispose(() => {
    reducedMotion.removeEventListener("change", settle);
    if (canvas.value) clear(canvas.value);
  });
}
