import {
  contrastRatio,
  mapToSrgb,
  mixColors,
  oklchCss,
  blendBytes,
  bytesToOklch,
  srgbBytes,
  srgbBytesCss,
  wcagContrast,
  type SrgbBytes,
  type OklchColor,
} from "./color.js";
import { hctChroma, hctTone, tonalColor, withHctTone } from "./material.js";

/** Local experiment intent; no persistence or authored-theme registration schema. */
export interface PlayerThemeIntent {
  readonly mode: "light" | "dark";
  readonly surfaceHue: number;
  /** The surfaces' share of the mode's chroma cap (`MODE_SURFACES`), 0..1, without a Stage photo. */
  readonly surfaceTint: number;
  readonly monochrome: boolean;
  readonly accentSeed: OklchColor;
  readonly contrast: "standard" | "high";
}

/** The surface tones of one mode, as HCT tones. */
export interface SurfaceTones {
  readonly canvas: number;
  readonly chrome: number;
  readonly raised: number;
  readonly floating: number;
  readonly control: number;
}

/**
 * Each mode's surfaces, for both colour sources, the theme's colour and a Stage photo's (owner, 2026-11-08). Dark: a
 * coloured canvas with darker message bubbles on it. Light: a light canvas with lighter bubbles and paler edges, so the
 * centre reads deeper than the edges ("subtle", owner, 2026-10-13); the canvas tone stays where secondary text on it
 * keeps its contrast.
 */
export const MODE_SURFACES: Readonly<
  Record<
    "light" | "dark",
    {
      readonly tones: SurfaceTones;
      /** The most chroma they take, so a vivid photo still gives a calm Playroom. */
      readonly chroma: number;
      /** How strongly the background's far edges darken (dark mode) or pale (light mode), 0..1. */
      readonly vignette: number;
    }
  >
> = {
  dark: {
    tones: { canvas: 18, chrome: 13, raised: 11, floating: 26, control: 22 },
    chroma: 28,
    vignette: 0.6,
  },
  light: {
    tones: { canvas: 89, chrome: 94, raised: 98, floating: 99, control: 97 },
    chroma: 22,
    vignette: 0.7,
  },
};

/** Surfaces in a Stage photo's colour, in place of the intent's surface hue and tint. */
export interface PhotoSurfaces {
  readonly hue: number;
  /** Surface chroma before each role's tint factor, at most the mode's cap. */
  readonly chroma: number;
}

/**
 * The controls' tint, the Controls tint A/B test's B (docs/ui/playroom-ui/LAYOUT-INPUT-AND-THEMES.md "Default
 * themes"): the controls' surfaces (buttons, selects, the top bar, the composer) in the accent's hue, at `strength` of
 * the mode's chroma cap, whatever a photo colours: at the theme's own luminance where sRGB holds that chroma, else at
 * the nearest lower tone that does, as for light mode's controls.
 */
export interface ControlsTint {
  readonly accent: OklchColor;
  readonly strength: number;
}

// A disabled control as without the tint (0), or with this share of the tint's colour; the owner chooses from both
// (#6860).
const DISABLED_TINT = 0;

/** The colours the tint alone gives (`usePlayerTheme.ts`, `style.css`): the composer's bar and the top bar's material. */
export const CONTROLS_TINT_ROLES = [
  "control-raised",
  "control-media",
  "control-media-hover",
  "control-media-pressed",
] as const;

export interface ContrastDiagnostic {
  readonly foreground: string;
  readonly background: string;
  readonly ratio: number;
  readonly target: number | null;
  readonly passes: boolean | null;
}

/** The theme's colours with the contrast checks of each pair it uses, which only the theme lab shows. */
export function generatePlayerTheme(intent: PlayerThemeIntent, photo?: PhotoSurfaces | null) {
  const theme = playerThemeColours(intent, photo);
  return { ...theme, diagnostics: themeDiagnostics(theme, intent.contrast === "high") };
}

export function playerThemeColours(
  intent: PlayerThemeIntent,
  photo?: PhotoSurfaces | null,
  controls: ControlsTint | null = null,
) {
  if (
    !intent ||
    !["light", "dark"].includes(intent.mode) ||
    !["standard", "high"].includes(intent.contrast) ||
    typeof intent.monochrome !== "boolean" ||
    !Number.isFinite(intent.surfaceHue) ||
    !Number.isFinite(intent.surfaceTint) ||
    intent.surfaceTint < 0 ||
    intent.surfaceTint > 1
  ) {
    throw new RangeError("Invalid theme intent");
  }
  const dark = intent.mode === "dark";
  const high = intent.contrast === "high";
  const textTarget = high ? 7 : 4.5;
  // One route for both colour sources: the mode's tones, and the photo's colour or the theme's.
  const { tones, chroma: chromaCap } = MODE_SURFACES[intent.mode];
  const own: PhotoSurfaces = {
    hue: intent.surfaceHue,
    chroma: intent.monochrome ? 0 : intent.surfaceTint * chromaCap,
  };
  // A Stage photo colours the canvas alone (docs/ui/playroom-ui/STAGE-MEDIA-AND-TIMERS.md "Stage and media
  // presentation").
  const canvas = photo ?? own;
  // Tint lives principally in the canvas. Less chroma in nested surfaces keeps the
  // high end of light tint usable without turning every layer into the same wash.
  const tinted = (source: PhotoSurfaces, tone: number, tint = 1) =>
    tonalColor(
      source.chroma === 0 ? 0 : ((source.hue % 360) + 360) % 360,
      source.chroma * tint,
      tone,
    );
  const surface = (tone: number, tint = 1) => tinted(own, tone, tint);
  // A control's surface: the theme's own, under the tint at the tint's strength, turned to the accent's
  // hue at the theme's own luminance (text reads on it as on the theme's control) and mapped into sRGB. Its tone is the
  // highest from `tone` down, above the canvas's, at which sRGB holds the tint's chroma in the theme's hue: `tone` in
  // dark mode, lower for light resting fills (#6860). In the accent's hue the mapping can still clip it.
  const control = (tone: number, tint = 1) => {
    if (!controls) return surface(tone, tint);
    const chroma = controls.strength * chromaCap;
    let room = tone;
    while (
      room > tones.canvas + 1 &&
      hctChroma(tonalColor(own.hue, chroma * tint, room)) < chroma * tint - 0.5
    )
      room -= 1;
    const shade = tinted({ hue: own.hue, chroma }, room, tint);
    const luminance = contrastRatio(tinted(own, room, tint), black);
    let [low, high] = [Math.max(0, shade.l - 0.05), Math.min(1, shade.l + 0.05)];
    for (let step = 0; step < 24; step += 1) {
      const middle = (low + high) / 2;
      if (
        contrastRatio(mapToSrgb({ l: middle, c: shade.c, h: controls.accent.h }), black) < luminance
      )
        low = middle;
      else high = middle;
    }
    return mapToSrgb({ l: (low + high) / 2, c: shade.c, h: controls.accent.h });
  };
  const neutral = (tone: number) => tonalColor(0, 0, tone);
  const black = neutral(0);
  const white = neutral(100);
  const accent = mapToSrgb(intent.accentSeed);
  // Prefer the established white primary label when it meets the experimental
  // normal-text target; lighter literal accents use black instead.
  const onAccent = contrastRatio(white, accent) >= 4.5 ? white : black;
  // Move enabled accent states away from their label, preserving readable text.
  const accentStateTarget = onAccent === white ? black : white;
  // Ghost controls live on both chrome and raised panels. Their states must clear
  // both backdrops; floating menus have a separate, lighter dark-mode backdrop.
  const panelTone = dark
    ? Math.max(tones.chrome, tones.raised)
    : Math.min(tones.chrome, tones.raised);
  const stateTone = (rest: number, lightOffset: number, darkOffset: number) =>
    surface(rest + (dark ? darkOffset : -lightOffset), 0.6);
  const controlState = (rest: number, lightOffset: number, darkOffset: number) =>
    control(rest + (dark ? darkOffset : -lightOffset), 0.6);
  // Media chrome follows the Playroom polarity while retaining enough translucency
  // for the underlying image to remain part of the composition.
  const mediaSurface = surface(dark ? 24 : 94);
  const barOpacity = 0.2 * (controls?.strength ?? 0);
  const mediaText = neutral(dark ? 100 : 15);
  // Playroom notice levels use the conventional fixed hues (info blue, warning orange, error red), independent of the
  // accent: a solid tone for icons, borders, marks and short labels, and a soft tone for a level-tinted surface.
  const status = (hue: number, chroma: number) => ({
    solid: tonalColor(hue, chroma, dark ? (high ? 85 : 78) : high ? 30 : 45),
    soft: tonalColor(hue, chroma / 4, dark ? 22 : 95),
  });
  const info = status(260, 56);
  const warning = status(60, 64);
  const error = status(25, 72);
  // The debug room's bug while Debug runs: one red, the same in both modes, between the error reds (owner, #512).
  const debugMark = tonalColor(25, 72, 53);
  // Code syntax colours (`syntax-*`), for every view of a script's code. Strings and numbers take the warning and info
  // hues one step further from the background than the status marks, as code text is small and sits on a tinted line;
  // the others are the text colours.
  const syntax = (hue: number, chroma: number) =>
    tonalColor(hue, chroma, dark ? (high ? 88 : 80) : high ? 28 : 40);
  const base = {
    "surface-canvas": tinted(canvas, tones.canvas),
    "surface-chrome": surface(tones.chrome, dark ? 0.85 : 0.75),
    "surface-raised": surface(tones.raised, dark ? 0.75 : 0.45),
    "surface-floating": surface(tones.floating, dark ? 0.6 : 0.2),
    "surface-control": control(tones.control, dark ? 0.7 : 0.6),
    // The composer's bar at the raised surfaces' tone: a raised surface but for the tint (`usePlayerTheme.ts`).
    "control-raised": control(tones.raised, dark ? 0.75 : 0.45),
    "surface-selected": stateTone(panelTone, 11, 12),
    "border-subtle": neutral(dark ? (high ? 60 : 38) : high ? 50 : 80),
    "border-floating": neutral(dark ? (high ? 72 : 48) : high ? 45 : 72),
    "border-default": neutral(dark ? (high ? 75 : 52) : high ? 35 : 65),
    "border-strong": neutral(dark ? (high ? 90 : 70) : high ? 20 : 45),
    "text-primary": neutral(dark ? (high ? 100 : 96) : high ? 0 : 18),
    // One tone above its target in dark mode, so that tinted state surfaces of any hue keep it readable.
    "text-secondary": neutral(dark ? (high ? 97 : 81) : high ? 18 : 40),
    "text-on-accent": onAccent,
    "accent-solid": accent,
    "accent-soft": withHctTone(accent, dark ? 25 : 92),
    // An accent tone for marks on any surface, such as the code view's marked call.
    "accent-mark": withHctTone(accent, dark ? (high ? 90 : 80) : high ? 25 : 40),
    "overlay-surface": black,
    "overlay-text": white,
    "media-text": mediaText,
    "media-text-disabled": mixColors(mediaSurface, mediaText, 0.55),
    "status-info": info.solid,
    "status-info-soft": info.soft,
    "status-warning": warning.solid,
    "status-warning-soft": warning.soft,
    "status-error": error.solid,
    "status-error-soft": error.soft,
    "syntax-string": syntax(60, 64),
    "syntax-number": syntax(260, 56),
    "debug-mark": debugMark,
  };
  const disabled = mixColors(
    surface(tones.control, dark ? 0.7 : 0.6),
    surface(tones.raised, dark ? 0.75 : 0.45),
    0.5,
  );
  // Error text and the surfaces it is checked on, as the bytes they are written and painted as.
  const chrome = srgbBytes(base["surface-chrome"]);
  const surfaces: Readonly<Record<ErrorTextSurface, SrgbBytes>> = {
    "surface-canvas": srgbBytes(base["surface-canvas"]),
    "surface-chrome": chrome,
    "surface-raised": srgbBytes(base["surface-raised"]),
    "surface-floating": srgbBytes(base["surface-floating"]),
    "accent-tint": blendBytes(chrome, srgbBytes(accent), 3, 20),
  };
  const checked: Readonly<Record<ErrorTextRole, SrgbBytes>> = {
    ...surfaces,
    "status-error-text": readableText(
      error.solid,
      textTarget,
      dark,
      ERROR_TEXT_SURFACES.map((surface) => surfaces[surface]),
    ),
  };
  const roles = {
    ...base,
    // Keyboard focus is neutral, the primary text tone, so it looks alike in both modes and stays apart from the accent
    // of primary actions and preselected buttons (owner, #512).
    "focus-ring": base["text-primary"],
    "syntax-keyword": base["text-primary"],
    "syntax-name": base["text-primary"],
    "syntax-comment": base["text-secondary"],
    "syntax-operator": base["text-secondary"],
    "surface-hover": stateTone(panelTone, 7, 8),
    "surface-pressed": stateTone(panelTone, 15, 17),
    "control-hover": controlState(tones.control, 7, 7),
    "control-pressed": controlState(tones.control, 13, 13),
    "floating-hover": stateTone(tones.floating, 8, 9),
    "floating-pressed": stateTone(tones.floating, 14, 15),
    "surface-disabled":
      controls && DISABLED_TINT > 0
        ? mixColors(
            disabled,
            mixColors(base["surface-control"], base["control-raised"], 0.5),
            DISABLED_TINT,
          )
        : disabled,
    "border-disabled": mixColors(base["surface-raised"], base["border-default"], 0.38),
    "text-disabled": mixColors(base["surface-raised"], base["text-primary"], 0.38),
    "accent-hover": mixColors(accent, accentStateTarget, 0.08),
    "accent-pressed": mixColors(accent, accentStateTarget, 0.16),
    "accent-tint": bytesToOklch(checked["accent-tint"]),
    "status-error-text": bytesToOklch(checked["status-error-text"]),
  };
  const effects = {
    "overlay-shadow": { color: black, alpha: 0.65 },
    "overlay-track": { color: white, alpha: 0.82 },
    // Opposite-polarity media remains possible, so each material retains enough
    // coverage for its glyphs while leaving the image visibly present.
    "media-surface": { color: mediaSurface, alpha: dark ? 0.62 : 0.58 },
    "media-hover": { color: surface(dark ? 34 : 86), alpha: dark ? 0.72 : 0.68 },
    "media-pressed": { color: surface(dark ? 42 : 78), alpha: dark ? 0.82 : 0.78 },
    // The top bar's media material under the tint; the camera's and a code block's keep the one above. In light mode at
    // the buttons' share of the tint, which the canvas's tone leaves room for, and more opaque with the strength, so that
    // over a dark photo its steps and the title's backing survive compositing (UI design review on #7124).
    "control-media": {
      color: control(dark ? 24 : 94, dark ? 1 : 0.6),
      alpha: dark ? 0.62 : 0.58 + barOpacity,
    },
    "control-media-hover": {
      color: control(dark ? 34 : 86, dark ? 1 : 0.6),
      alpha: dark ? 0.72 : 0.68 + barOpacity,
    },
    "control-media-pressed": {
      color: control(dark ? 42 : 78, dark ? 1 : 0.6),
      alpha: dark ? 0.82 : 0.78 + barOpacity,
    },
    "media-border": { color: mediaText, alpha: dark ? 0.3 : 0.22 },
    "media-shadow": { color: black, alpha: 0.22 },
    "floating-shadow": { color: black, alpha: dark ? 0.55 : 0.18 },
    "structural-shadow": { color: black, alpha: dark ? 0.35 : 0.08 },
    "structural-scrim": { color: black, alpha: dark ? 0.55 : 0.18 },
  };
  return { roles, effects, checked };
}

export type PlayerThemeColours = ReturnType<typeof playerThemeColours>;

function themeDiagnostics({ roles, checked }: PlayerThemeColours, high: boolean) {
  const textTarget = high ? 7 : 4.5;
  const diagnostics: ContrastDiagnostic[] = [];
  const inspect = (
    foreground: keyof typeof roles,
    background: keyof typeof roles,
    target: number | null,
    ratio = contrastRatio(roles[foreground], roles[background]),
  ) => {
    diagnostics.push({
      foreground,
      background,
      ratio,
      target,
      passes: target === null ? null : ratio >= target,
    });
  };
  for (const background of [
    "surface-canvas",
    "surface-chrome",
    "surface-raised",
    "surface-floating",
    "surface-control",
    "surface-hover",
    "surface-pressed",
    "surface-selected",
    "control-hover",
    "control-pressed",
    "floating-hover",
    "floating-pressed",
    "accent-soft",
  ] as const) {
    inspect("text-primary", background, textTarget);
    inspect("text-secondary", background, textTarget);
    inspect("focus-ring", background, high ? 4.5 : 3);
    inspect("accent-mark", background, high ? 4.5 : 3);
    inspect("border-strong", background, high ? 4.5 : 3);
  }
  for (const background of ERROR_TEXT_SURFACES)
    inspect(
      "status-error-text",
      background,
      textTarget,
      wcagContrast(checked["status-error-text"], checked[background]),
    );
  for (const background of ["accent-solid", "accent-hover", "accent-pressed"] as const) {
    inspect("text-on-accent", background, textTarget);
    inspect(background, "surface-raised", 3);
  }
  for (const level of ["info", "warning", "error"] as const) {
    inspect(`status-${level}`, "surface-floating", high ? 4.5 : 3);
    // The solid tone also labels text on the tint, such as "Needs action".
    inspect(`status-${level}`, `status-${level}-soft`, textTarget);
    inspect("text-primary", `status-${level}-soft`, textTarget);
  }
  // The bug's fill, a mark in the title pill's chrome.
  inspect("debug-mark", "surface-chrome", 3);
  for (const role of [
    "syntax-keyword",
    "syntax-name",
    "syntax-string",
    "syntax-number",
    "syntax-comment",
    "syntax-operator",
  ] as const)
    inspect(role, "surface-canvas", textTarget);
  inspect("text-disabled", "surface-disabled", null);
  return diagnostics;
}

// The surfaces error text sits on: Debug's rewind bar (canvas), tool panels and alerts (raised), dialogs (floating),
// and the mark `SessionErrorDialog.vue` puts on a failing expression, the accent at 15% (3 of 20) over chrome as one
// opaque colour (the tint), with chrome itself.
const ERROR_TEXT_SURFACES = [
  "surface-canvas",
  "surface-chrome",
  "surface-raised",
  "surface-floating",
  "accent-tint",
] as const;
type ErrorTextSurface = (typeof ERROR_TEXT_SURFACES)[number];
type ErrorTextRole = ErrorTextSurface | "status-error-text";

// Text in `colour`, such as a refused value's reason in the error colour: `colour`'s bytes where they read at `target`
// by WCAG 2.1 on each surface, else those of the first whole HCT tone toward the text pole that does
// (playroom-ui/ANSWER-AND-USE-DIALOGS.md, near a text-contrast boundary), else the pole's, which the diagnostics report.
function readableText(
  colour: OklchColor,
  target: number,
  dark: boolean,
  surfaces: readonly SrgbBytes[],
): SrgbBytes {
  const reads = (bytes: SrgbBytes) =>
    surfaces.every((surface) => wcagContrast(bytes, surface) >= target);
  const own = srgbBytes(colour);
  if (reads(own)) return own;
  const seed = hctTone(colour);
  let tone = Math.min(100, Math.max(0, dark ? Math.floor(seed) + 1 : Math.ceil(seed) - 1));
  let bytes = srgbBytes(withHctTone(colour, tone));
  while (!reads(bytes) && tone > 0 && tone < 100) {
    tone += dark ? 1 : -1;
    bytes = srgbBytes(withHctTone(colour, tone));
  }
  return bytes;
}

/**
 * Variables belong on the consumer scope, never implicitly on document/root. Error text and the surfaces it is checked
 * on are written as the bytes the check measured, so that a browser paints those (#4674).
 */
export function themeCssVariables(theme: PlayerThemeColours): Record<string, string> {
  const checked: Readonly<Partial<Record<string, SrgbBytes>>> = theme.checked;
  return Object.fromEntries([
    ...Object.entries(theme.roles).map(([name, color]) => {
      const bytes = checked[name];
      return [`--theme-${name}`, bytes ? srgbBytesCss(bytes) : oklchCss(color)];
    }),
    ...Object.entries(theme.effects).map(([name, effect]) => [
      `--theme-${name}`,
      oklchCss(effect.color, effect.alpha),
    ]),
  ]);
}
