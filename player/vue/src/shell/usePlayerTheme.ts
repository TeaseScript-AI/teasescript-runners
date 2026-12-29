import { storyChoiceVariables } from "../../../theme/story-choice.js";
import { computed, getCurrentInstance, onScopeDispose, provide, watchEffect, type Ref } from "vue";
import {
  conversationColours,
  inkPalette,
  transcriptColours,
} from "../transcript/transcriptContrast";
import {
  CONTROLS_TINT_ROLES,
  type ControlsTint,
  playerThemeColours,
  themeCssVariables,
  type PhotoSurfaces,
  type PlayerThemeIntent,
} from "../../../theme/palette.js";
import { RecentResults } from "../../../theme/recent-results.js";
import { setStyleProperty } from "../lib/utils";

// Default palette per mode: warm rose light and cool blue dark.
export const defaultPlayerThemeIntents: Readonly<Record<"light" | "dark", PlayerThemeIntent>> =
  Object.freeze({
    light: Object.freeze({
      mode: "light",
      contrast: "standard",
      surfaceHue: 70,
      surfaceTint: 0.75,
      monochrome: false,
      accentSeed: Object.freeze({ l: 0.59208, c: 0.19138, h: 11.08 }),
    }),
    dark: Object.freeze({
      mode: "dark",
      contrast: "standard",
      surfaceHue: 240,
      surfaceTint: 0.75,
      monochrome: false,
      accentSeed: Object.freeze({ l: 0.52227, c: 0.23546, h: 264.72 }),
    }),
  });

// A few themes, so that a photo shown again or a setting set back takes its colours without generating them again.
const recentThemes = new RecentResults<Readonly<Record<string, string>>>(8);
const CANVAS = "--theme-surface-canvas";
const TINT_VARIABLES = CONTROLS_TINT_ROLES.map((role) => `--theme-${role}`);

/**
 * The Controls tint A/B test: A, off, the theme's own colours; B, the subtle tint at the mode's chroma cap, the owner's
 * pick of four strengths (#6860); C and D fainter, to compare (`ControlsTint`).
 */
export const CONTROLS_TINT_OPTIONS = ["off", "subtle", "faint", "fainter"] as const;
export type ControlsTintOption = (typeof CONTROLS_TINT_OPTIONS)[number];
export const CONTROLS_TINT_STRENGTHS: Readonly<Record<ControlsTintOption, number>> = {
  off: 0,
  subtle: 1,
  faint: 0.75,
  fainter: 0.5,
};

// In the Playroom the root's colours change at once, and every control steps with them: a control's own colour
// transition (a button's 150 ms `transition-colors`) is finished in the next frame (owner, #6860). Its other
// transitions, and the canvas's own fade (`--photo-edge`, opacity), run on.
const OWN_COLOUR = /(^|-)color$|^(fill|stroke|box-shadow)$/u;
let steppingFrame = 0;
function stepControls() {
  cancelAnimationFrame(steppingFrame);
  steppingFrame = requestAnimationFrame(() => {
    steppingFrame = 0;
    // `getAnimations` first applies the root's new colours, so it finds the transitions they start.
    for (const animation of document.getAnimations())
      if (animation instanceof CSSTransition && OWN_COLOUR.test(animation.transitionProperty))
        animation.finish();
  });
}

/**
 * A theme's variables, with the photo's colour on the canvas alone and the controls' `tint`; the same inputs give one
 * object while kept.
 */
export function themeVariables(
  intent: PlayerThemeIntent,
  photo: PhotoSurfaces | null | undefined,
  tint: ControlsTint | null = null,
): Readonly<Record<string, string>> {
  // Everything the theme reads (`playerThemeColours`).
  const { mode, contrast, surfaceHue, surfaceTint, monochrome, accentSeed } = intent;
  const { l, c, h } = accentSeed;
  const { hue, chroma } = photo ?? {};
  const inputs = [
    mode,
    contrast,
    surfaceHue,
    surfaceTint,
    monochrome,
    l,
    c,
    h,
    hue,
    chroma,
    tint?.accent.l,
    tint?.accent.c,
    tint?.accent.h,
    tint?.strength,
  ];
  const kept = recentThemes.find(inputs);
  if (kept !== undefined) return kept;
  const theme = playerThemeColours(intent, photo, tint);
  // Without a tint the root carries none of the tint's own colours (`style.css`).
  const colours = Object.fromEntries(
    Object.entries(themeCssVariables(theme)).filter(
      ([name]) => tint || !TINT_VARIABLES.includes(name),
    ),
  );
  const variables = {
    ...colours,
    ...storyChoiceVariables(theme.roles["surface-control"]),
    ...storyChoiceVariables(theme.roles["accent-solid"], "story-accent"),
  };
  const written = Object.freeze(variables);
  recentThemes.add(inputs, written);
  return written;
}

/** Inline properties of one element, each restored to what the element held before this wrote it. */
function inlineProperties() {
  let element: HTMLElement | undefined;
  const previous = new Map<string, { value: string; priority: string }>();
  function restore(target: HTMLElement, property: string) {
    const kept = previous.get(property);
    if (kept?.value) target.style.setProperty(property, kept.value, kept.priority);
    else target.style.removeProperty(property);
    previous.delete(property);
  }
  function clear() {
    if (element) for (const property of previous.keys()) restore(element, property);
    element = undefined;
  }
  return {
    /** Writes `properties` on `target` and restores what an earlier write set and this one does not; whether a colour
     * changed. */
    write(target: HTMLElement, properties: Readonly<Record<string, string>>): boolean {
      if (element !== target) clear();
      element = target;
      for (const property of previous.keys())
        if (!(property in properties)) restore(target, property);
      let changed = false;
      for (const [property, value] of Object.entries(properties)) {
        if (!previous.has(property))
          previous.set(property, {
            value: target.style.getPropertyValue(property),
            priority: target.style.getPropertyPriority(property),
          });
        changed ||= target.style.getPropertyValue(property) !== value;
        setStyleProperty(target.style, property, value);
      }
      return changed;
    },
    clear,
  };
}

/**
 * Applies `intent`'s theme with the controls' `tint` on the root as on a page without a photo, and returns the canvas
 * colour with `photo`'s, which `useCanvasFade.ts` gives the canvas alone (docs/ui/playroom-ui/STAGE-MEDIA-AND-TIMERS.md
 * "Stage and media presentation"). The rows' palette (`transcriptContrast.ts`) has the photo's. With `photo`, as in the
 * Playroom, the controls step with a change of the root's colours (`stepControls`).
 */
export function usePlayerTheme(
  intent: Readonly<Ref<PlayerThemeIntent>>,
  photo?: Readonly<Ref<PhotoSurfaces | null>>,
  tint?: Readonly<Ref<ControlsTint | null>>,
): Readonly<Ref<string>> {
  // What this and the photo's colour write on the root, and what removes it: `player/vue/src/README.md`.
  // The standalone Playroom owns root tokens so body-portaled Reka surfaces share the theme.
  const root = inlineProperties();
  let previousThemeMode: string | null = null;
  let themeApplied = false;
  function clearGeneratedTheme() {
    if (!themeApplied) return;
    const element = document.documentElement;
    root.clear();
    element.removeAttribute("data-controls-tint");
    if (previousThemeMode === null) element.removeAttribute("data-player-theme");
    else element.setAttribute("data-player-theme", previousThemeMode);
    themeApplied = false;
  }
  const own = computed(() => themeVariables(intent.value, null, tint?.value));
  const shown = computed(() => ({
    mode: intent.value.mode,
    variables: themeVariables(intent.value, photo?.value, tint?.value),
  }));
  // The rows below a component read its palette; a bare effect scope (`tools/player-smoke/colour-answers.mjs`) has none.
  if (getCurrentInstance() !== null) provide(transcriptColours, inkPalette(shown));
  watchEffect(() => {
    const element = document.documentElement;
    if (!themeApplied) {
      previousThemeMode = element.getAttribute("data-player-theme");
      themeApplied = true;
    }
    const { mode } = intent.value;
    const variables = own.value;
    const changed = root.write(element, { ...variables, ...conversationColours(mode) });
    element.dataset.playerTheme = mode;
    // `style.css` reads the tint's own colours only while the tint is on.
    element.toggleAttribute("data-controls-tint", TINT_VARIABLES[0]! in variables);
    if (changed && photo) stepControls();
  });
  onScopeDispose(clearGeneratedTheme);
  return computed(() => shown.value.variables[CANVAS]!);
}
