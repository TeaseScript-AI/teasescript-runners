import { computed, onBeforeUnmount, shallowRef, watch, watchEffect, type Ref } from "vue";
import { useEventListener, useMutationObserver, useResizeObserver } from "@vueuse/core";
import type { PhotoSwatches } from "../../../theme/node-vibrant/swatches.js";
import { MODE_SURFACES } from "../../../theme/palette.js";
import { photoColours, type PhotoColourChoice } from "../../../theme/photo-theme.js";
import { setStyleProperty } from "../lib/utils";

// Photo colours (docs/ui/playroom-ui/STAGE-MEDIA-AND-TIMERS.md "Stage
// and media presentation"): the Stage photo colours the Playroom.

/**
 * How long the Playroom's colours take to fade to a new photo's colour, in milliseconds, per the Photo colour fade time A/B
 * test: A, 0.6 s, B, 0.3 s like Milovana's player, or C, off, a step.
 */
export const PHOTO_FADE_TIME_OPTIONS = ["0.6s", "0.3s", "off"] as const;
export type PhotoFadeTime = (typeof PHOTO_FADE_TIME_OPTIONS)[number];
export const PHOTO_FADE_TIMES: Readonly<Record<PhotoFadeTime, number>> = {
  "0.6s": 600,
  "0.3s": 300,
  off: 0,
};

type Box = { left: number; top: number; width: number; height: number };

/**
 * The box an image draws in, as it keeps its aspect inside its element (`object-fit: contain`); `null` once it failed
 * to load (as `Stage.vue` tells a failure), and `"loading"` before it has a size.
 */
function containedBox(image: HTMLImageElement): Box | null | "loading" {
  const { complete, naturalWidth, naturalHeight } = image;
  if (complete && naturalWidth === 0) return null;
  const box = image.getBoundingClientRect();
  if (naturalWidth === 0 || box.width === 0 || box.height === 0) return "loading";
  const scale = Math.min(box.width / naturalWidth, box.height / naturalHeight);
  const width = naturalWidth * scale;
  const height = naturalHeight * scale;
  return {
    left: box.left + (box.width - width) / 2,
    top: box.top + (box.height - height) / 2,
    width,
    height,
  };
}

/**
 * What the Stage draws, the topmost first: an image request's preview, the camera view, or the photo, with the element
 * it is drawn by and its box. A failed preview or photo draws nothing; one still loading keeps the earlier place.
 */
function drawnVisual(
  stage: HTMLElement,
): { element: HTMLElement; box: Box | null | "loading" } | null {
  const preview = stage.querySelector<HTMLImageElement>("img[data-stage-preview]");
  if (preview) return { element: preview, box: containedBox(preview) };
  const camera = stage.querySelector<HTMLElement>("[data-stage-camera]");
  if (camera) {
    const box = camera.getBoundingClientRect();
    return { element: camera, box: box.width && box.height ? box : "loading" };
  }
  const photo = stage.querySelector<HTMLImageElement>("img.stage-media:not([data-stage-preview])");
  return photo ? { element: photo, box: containedBox(photo) } : null;
}

/**
 * The vignette's centre and size (`--vignette-*` on its own element, so a new box restyles it alone): the box
 * of what the Stage draws, or the Stage's when it draws nothing. A preview or the camera view keeps the photo's
 * colours. What is drawn changes without a resize (a preview, an image load), so the Stage's elements, their
 * loads and the drawn element's size are watched.
 */
function useVignetteGeometry(
  vignette: Readonly<Ref<HTMLElement | undefined>>,
  stage: Readonly<Ref<HTMLElement | undefined>>,
  photo: readonly Readonly<Ref<unknown>>[],
) {
  const drawn = shallowRef<HTMLElement>();
  let frame = 0;
  function set(element: HTMLElement, box: Box) {
    const origin = element.getBoundingClientRect();
    setStyleProperty(element.style, "--vignette-cx", `${box.left - origin.left + box.width / 2}px`);
    setStyleProperty(element.style, "--vignette-cy", `${box.top - origin.top + box.height / 2}px`);
    setStyleProperty(element.style, "--vignette-w", `${box.width}px`);
    setStyleProperty(element.style, "--vignette-h", `${box.height}px`);
  }
  function place() {
    frame = 0;
    if (!vignette.value || !stage.value) return;
    const visual = drawnVisual(stage.value);
    drawn.value = visual?.element;
    if (visual?.box === "loading") return;
    set(vignette.value, visual?.box ?? stage.value.getBoundingClientRect());
  }
  const schedule = () => {
    if (!frame) frame = requestAnimationFrame(place);
  };
  useResizeObserver([vignette, stage, drawn], schedule);
  useMutationObserver(stage, schedule, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["src", "style"],
  });
  // Loads and failures do not bubble; the Stage hears its images' in the capture phase.
  useEventListener(stage, "load", schedule, { capture: true });
  useEventListener(stage, "error", schedule, { capture: true });
  watch(photo, schedule, { flush: "post" });
  onBeforeUnmount(() => cancelAnimationFrame(frame));
}

/**
 * The Playroom's photo colours from the swatches of the photo the Stage shows (`photo`; `null` swatches keep the theme's
 * own colours). While they apply, the document root has `data-photo-colour`. The vignette's strength
 * (`--player-vignette`) is the mode's, with or without a photo; `--photo-fade-duration` is the fade time, which the
 * vignette's fade in `style.css` takes.
 */
export function usePhotoColour(
  photo: Readonly<Ref<unknown>>,
  swatches: Readonly<Ref<PhotoSwatches | null>>,
  mode: Readonly<Ref<"light" | "dark">>,
  /** The swatch family the colours come from; another choice maps the same swatches again, without measuring. */
  choice: Readonly<Ref<PhotoColourChoice>>,
  fadeTime: Readonly<Ref<PhotoFadeTime>>,
  elements: {
    readonly vignette: Readonly<Ref<HTMLElement | undefined>>;
    readonly stage: Readonly<Ref<HTMLElement | undefined>>;
  },
) {
  const colours = computed(() =>
    swatches.value ? photoColours(swatches.value, mode.value, choice.value) : null,
  );
  useVignetteGeometry(elements.vignette, elements.stage, [photo, swatches]);
  const root = document.documentElement;
  watchEffect(() => {
    root.toggleAttribute("data-photo-colour", colours.value !== null);
    setStyleProperty(root.style, "--player-vignette", String(MODE_SURFACES[mode.value].vignette));
    setStyleProperty(root.style, "--photo-fade-duration", `${PHOTO_FADE_TIMES[fadeTime.value]}ms`);
  });
  onBeforeUnmount(() => {
    root.removeAttribute("data-photo-colour");
    root.style.removeProperty("--player-vignette");
    root.style.removeProperty("--photo-fade-duration");
  });
  return colours;
}
