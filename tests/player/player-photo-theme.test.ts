import assert from "node:assert/strict";
import test, { before } from "node:test";
import Color from "colorjs.io";

import {
  pickSwatches,
  quantize,
  type PhotoSwatches,
  type Rgb,
  type SwatchName,
} from "../../player/theme/node-vibrant/swatches.js";
import { bytesToOklch, srgbBytes, type OklchColor } from "../../player/theme/color.js";
import { storyChoiceVariables } from "../../player/theme/story-choice.js";
import type {
  ContrastDiagnostic,
  ControlsTint,
  PhotoSurfaces,
  PlayerThemeIntent,
} from "../../player/theme/palette.js";
import { loadPlayerModule } from "../helpers/player-modules.js";
import { referencePhotos } from "../helpers/player/media/photo-swatches-fixture.js";

interface PhotoColours {
  readonly surfaces: PhotoSurfaces;
  readonly accent: OklchColor | null;
}
type Mode = "light" | "dark";
interface PhotoColourChoice {
  readonly family: "vibrant" | "muted" | "large-vibrant";
  readonly minShare: number;
}
let photoColours: (
  swatches: PhotoSwatches,
  mode: Mode,
  choice: PhotoColourChoice,
) => PhotoColours | null;
let generatePlayerTheme: (
  intent: PlayerThemeIntent,
  photo?: PhotoSurfaces | null,
) => { roles: Record<string, OklchColor>; diagnostics: readonly ContrastDiagnostic[] };
let defaults: Readonly<Record<Mode, PlayerThemeIntent>>;
let migratePhotoTransition: (storage: Storage | undefined) => void;
let surfaceChroma: Readonly<Record<Mode, number>>;
let hctTone: (color: OklchColor) => number;
let withHctTone: (colour: OklchColor, tone: number) => OklchColor;
type ThemeColours = Omit<ReturnType<typeof generatePlayerTheme>, "diagnostics">;
let themeCssVariables: (theme: ThemeColours) => Record<string, string>;
type Tint = ControlsTint | null;
// The colours the tint alone gives: the composer's bar and the top bar's media material.
const tintRoles = [
  "control-raised",
  "control-media",
  "control-media-hover",
  "control-media-pressed",
];
let playerThemeColours: (
  intent: PlayerThemeIntent,
  photo?: PhotoSurfaces | null,
  controls?: Tint,
) => ThemeColours;
let themeVariables: (
  intent: PlayerThemeIntent,
  photo: PhotoSurfaces | null,
  tint?: Tint,
) => Readonly<Record<string, string>>;

// The theme modules use MCU, which loads through the Playroom test bundle.
before(async () => {
  const theme = await loadPlayerModule("player/theme/photo-theme.ts");
  const palette = await loadPlayerModule("player/theme/palette.ts");
  const material = await loadPlayerModule("player/theme/material.ts");
  const player = await loadPlayerModule("player/vue/src/shell/usePlayerTheme.ts");
  const preference = await loadPlayerModule("player/vue/src/shell/usePlayerPreference.ts");
  assert.equal(typeof theme.photoColours, "function");
  assert.equal(typeof palette.generatePlayerTheme, "function");
  assert.equal(typeof palette.playerThemeColours, "function");
  assert.equal(typeof player.defaultPlayerThemeIntents, "object");
  assert.equal(typeof preference.migratePhotoTransition, "function");
  assert.equal(typeof palette.MODE_SURFACES, "object");
  assert.equal(typeof material.hctTone, "function");
  assert.equal(typeof material.withHctTone, "function");
  assert.equal(typeof palette.themeCssVariables, "function");
  assert.equal(typeof player.themeVariables, "function");
  // EVIDENCE: validation: Vite loaded the real source modules and the exports were checked just above.
  photoColours = theme.photoColours as typeof photoColours;
  // EVIDENCE: validation: the generator export was checked callable just above, from the same real source build.
  generatePlayerTheme = palette.generatePlayerTheme as typeof generatePlayerTheme;
  // EVIDENCE: validation: the colours export was checked callable just above, from the same real source build.
  playerThemeColours = palette.playerThemeColours as typeof playerThemeColours;
  // EVIDENCE: validation: the default intents are the Playroom's own, checked present just above.
  defaults = player.defaultPlayerThemeIntents as typeof defaults;
  // EVIDENCE: validation: the migration export was checked callable just above, from the same real source build.
  migratePhotoTransition = preference.migratePhotoTransition as typeof migratePhotoTransition;
  // EVIDENCE: validation: the mode surfaces are the palette's own, checked present just above.
  const modes = palette.MODE_SURFACES as Readonly<Record<Mode, { readonly chroma: number }>>;
  surfaceChroma = { light: modes.light.chroma, dark: modes.dark.chroma };
  // EVIDENCE: validation: both tone exports were checked callable just above, from the same real source build.
  hctTone = material.hctTone as typeof hctTone;
  // EVIDENCE: validation: both tone exports were checked callable just above, from the same real source build.
  withHctTone = material.withHctTone as typeof withHctTone;
  // EVIDENCE: validation: the variables export was checked callable just above, from the same real source build.
  themeCssVariables = palette.themeCssVariables as typeof themeCssVariables;
  // EVIDENCE: validation: the variables export was checked callable just above, from the same real source build.
  themeVariables = player.themeVariables as typeof themeVariables;
});

// Swatches of the given colours, each covering the given share of the photo, 10 % unless given.
function swatches(
  colours: Partial<Record<SwatchName, Rgb>>,
  shares: Partial<Record<SwatchName, number>> = {},
): PhotoSwatches {
  const swatch = (name: SwatchName) => {
    const rgb = colours[name];
    return rgb ? { rgb, population: 1, share: shares[name] ?? 0.1 } : null;
  };
  return {
    Vibrant: swatch("Vibrant"),
    LightVibrant: swatch("LightVibrant"),
    DarkVibrant: swatch("DarkVibrant"),
    Muted: swatch("Muted"),
    LightMuted: swatch("LightMuted"),
    DarkMuted: swatch("DarkMuted"),
  };
}
const VIBRANT: PhotoColourChoice = { family: "vibrant", minShare: 0.02 };
const MUTED: PhotoColourChoice = { family: "muted", minShare: 0.02 };
const LARGE_VIBRANT: PhotoColourChoice = { family: "large-vibrant", minShare: 0.02 };
// The surface hue the Playroom takes from a photo.
function hue(photo: PhotoSwatches, mode: Mode, choice: PhotoColourChoice): number {
  const result = photoColours(photo, mode, choice);
  assert.ok(result, "the photo has colours");
  return result.surfaces.hue;
}

const RED: Rgb = [244, 40, 51];
const LIGHT_BLUE: Rgb = [168, 205, 251];
const BROWN: Rgb = [126, 60, 17];
const GREEN: Rgb = [50, 72, 61];
const PINK_GREY: Rgb = [205, 170, 180];
const YELLOW: Rgb = [245, 195, 82];

// Each colour's HCT hue and chroma, by `Hct.fromInt(argbFromRgb(...rgb))` of @material/material-color-utilities 0.4.0,
// worked out apart from `photoColours`: the surfaces a photo takes from that swatch, its chroma at most the mode's.
const HCT = new Map<Rgb, { readonly hue: number; readonly chroma: number }>([
  [RED, { hue: 22.608096673755124, chroma: 97.63145422872752 }],
  [BROWN, { hue: 47.19259500972073, chroma: 41.597782693462314 }],
  [GREEN, { hue: 166.79865883373938, chroma: 15.973223120849442 }],
  [PINK_GREY, { hue: 357.9656861975715, chroma: 15.655490760159172 }],
  [YELLOW, { hue: 85.56184505169246, chroma: 45.870518346229154 }],
]);
function isSwatchOf(photo: PhotoSwatches, mode: Mode, choice: PhotoColourChoice, rgb: Rgb) {
  const surfaces = photoColours(photo, mode, choice)?.surfaces;
  const { hue: wantHue, chroma } = HCT.get(rgb)!;
  const wantChroma = Math.min(chroma, surfaceChroma[mode]);
  assert.ok(
    surfaces !== undefined &&
      Math.abs(surfaces.hue - wantHue) < 1e-9 &&
      Math.abs(surfaces.chroma - wantChroma) < 1e-9,
    `${JSON.stringify(surfaces)} are the surfaces of ${rgb.join(" ")}`,
  );
}

// The WCAG 2.1 contrast of two theme colours, which `player/theme/color.ts` selects, measured by Color.js directly.
function measuredContrast(first: OklchColor, second: OklchColor): number {
  const color = ({ l, c, h }: OklchColor) => new Color("oklch", [l, c, h]);
  return Color.contrast(color(first), color(second), "WCAG21");
}

test("the Muted family takes the photo's Muted swatch for the mode", () => {
  const photo = swatches({
    DarkVibrant: RED,
    LightVibrant: LIGHT_BLUE,
    DarkMuted: GREEN,
    LightMuted: PINK_GREY,
  });
  assert.equal(hue(photo, "dark", MUTED), hue(swatches({ DarkMuted: GREEN }), "dark", VIBRANT));
  isSwatchOf(photo, "dark", MUTED, GREEN);
  assert.equal(
    hue(photo, "light", MUTED),
    hue(swatches({ LightMuted: PINK_GREY }), "light", VIBRANT),
  );
  isSwatchOf(photo, "light", MUTED, PINK_GREY);
  // Without it, Muted stands in, then the mode's Vibrant family.
  assert.equal(
    hue(swatches({ Muted: GREEN, DarkVibrant: RED }), "dark", MUTED),
    hue(swatches({ DarkMuted: GREEN }), "dark", VIBRANT),
  );
  isSwatchOf(swatches({ Muted: GREEN, DarkVibrant: RED }), "dark", MUTED, GREEN);
  assert.equal(
    hue(swatches({ DarkVibrant: RED, LightMuted: PINK_GREY }), "dark", MUTED),
    hue(swatches({ DarkVibrant: RED }), "dark", VIBRANT),
  );
  isSwatchOf(swatches({ DarkVibrant: RED, LightMuted: PINK_GREY }), "dark", MUTED, RED);
});

test("Vibrant when large enough takes a Vibrant swatch that covers the share, else a Muted one that does, else the largest", () => {
  // A green landscape whose DarkVibrant is a small brown hut (owner's photo, 2026-10-14).
  const landscape = (hut: number) =>
    swatches(
      { DarkVibrant: BROWN, Vibrant: BROWN, DarkMuted: GREEN },
      { DarkVibrant: hut, Vibrant: hut / 2, DarkMuted: 0.08 },
    );
  const brown = hue(swatches({ DarkVibrant: BROWN }), "dark", VIBRANT);
  const green = hue(swatches({ DarkMuted: GREEN }), "dark", VIBRANT);
  isSwatchOf(swatches({ DarkVibrant: BROWN }), "dark", VIBRANT, BROWN);
  isSwatchOf(swatches({ DarkMuted: GREEN }), "dark", VIBRANT, GREEN);
  assert.equal(hue(landscape(0.0006), "dark", VIBRANT), brown, "Vibrant takes the hut");
  isSwatchOf(landscape(0.0006), "dark", VIBRANT, BROWN);
  assert.equal(hue(landscape(0.0006), "dark", LARGE_VIBRANT), green, "the hut is too small");
  isSwatchOf(landscape(0.0006), "dark", LARGE_VIBRANT, GREEN);
  assert.equal(hue(landscape(0.02), "dark", LARGE_VIBRANT), brown, "exactly the share counts");
  isSwatchOf(landscape(0.02), "dark", LARGE_VIBRANT, BROWN);
  assert.equal(
    hue(landscape(0.0006), "dark", { family: "large-vibrant", minShare: 0.0005 }),
    brown,
    "the share is adjustable",
  );
  isSwatchOf(landscape(0.0006), "dark", { family: "large-vibrant", minShare: 0.0005 }, BROWN);
  // The mode's Vibrant swatch is too small, the mid one covers enough.
  assert.equal(
    hue(
      swatches({ DarkVibrant: BROWN, Vibrant: RED, DarkMuted: GREEN }, { DarkVibrant: 0.001 }),
      "dark",
      LARGE_VIBRANT,
    ),
    hue(swatches({ Vibrant: RED }), "dark", VIBRANT),
  );
  isSwatchOf(swatches({ Vibrant: RED }), "dark", VIBRANT, RED);
  isSwatchOf(
    swatches({ DarkVibrant: BROWN, Vibrant: RED, DarkMuted: GREEN }, { DarkVibrant: 0.001 }),
    "dark",
    LARGE_VIBRANT,
    RED,
  );
  // Light and dark stay tied to the mode: a large LightVibrant does not count in dark mode.
  assert.equal(
    hue(swatches({ LightVibrant: RED, DarkMuted: GREEN }), "dark", LARGE_VIBRANT),
    green,
  );
  isSwatchOf(swatches({ LightVibrant: RED, DarkMuted: GREEN }), "dark", LARGE_VIBRANT, GREEN);
  // A Muted swatch that covers too little gives way to the other Muted one, and without a large enough swatch the
  // largest one colours the Playroom (a street with a small red figure, 2026-10-14).
  const street = (muted: number) =>
    swatches(
      { Vibrant: RED, LightMuted: PINK_GREY, Muted: GREEN },
      { Vibrant: 0.019, LightMuted: 0.0001, Muted: muted },
    );
  assert.equal(
    hue(street(0.079), "light", LARGE_VIBRANT),
    hue(swatches({ Muted: GREEN }), "light", VIBRANT),
  );
  isSwatchOf(street(0.079), "light", LARGE_VIBRANT, GREEN);
  assert.equal(
    hue(street(0.001), "light", LARGE_VIBRANT),
    hue(swatches({ Vibrant: RED }), "light", VIBRANT),
  );
  isSwatchOf(street(0.001), "light", LARGE_VIBRANT, RED);
  // Below the share, the largest swatch whatever its family: the Muted green just above the Vibrant red.
  isSwatchOf(street(0.0195), "light", LARGE_VIBRANT, GREEN);
  // A photo without a Muted swatch keeps its small Vibrant one.
  assert.equal(
    hue(swatches({ DarkVibrant: BROWN }, { DarkVibrant: 0.0006 }), "dark", LARGE_VIBRANT),
    brown,
  );
  isSwatchOf(
    swatches({ DarkVibrant: BROWN }, { DarkVibrant: 0.0006 }),
    "dark",
    LARGE_VIBRANT,
    BROWN,
  );
});

test("a Vibrant swatch standing in for a missing Muted one is the larger one", () => {
  // A red neon sign: no Muted colour, a tiny yellow highlight as LightVibrant, red as Vibrant.
  const neon = swatches(
    { LightVibrant: YELLOW, Vibrant: RED },
    { LightVibrant: 0.002, Vibrant: 0.046 },
  );
  const red = hue(swatches({ Vibrant: RED }), "light", VIBRANT);
  isSwatchOf(neon, "light", MUTED, RED);
  assert.equal(hue(neon, "light", MUTED), red);
  assert.equal(hue(neon, "light", { family: "large-vibrant", minShare: 0.05 }), red);
  isSwatchOf(neon, "light", { family: "large-vibrant", minShare: 0.05 }, RED);
  // With the shares the other way round, the yellow highlight is the larger one.
  const sign = swatches(
    { LightVibrant: YELLOW, Vibrant: RED },
    { LightVibrant: 0.046, Vibrant: 0.002 },
  );
  isSwatchOf(sign, "light", MUTED, YELLOW);
});

test("the Playroom's theme is the theme lab's without the contrast checks only the lab shows", () => {
  const photo = { hue: 150, chroma: 20 };
  const { diagnostics, ...colours } = generatePlayerTheme(defaults.dark, photo);
  assert.ok(diagnostics.length > 0);
  assert.deepEqual(playerThemeColours(defaults.dark, photo), colours);
});

test("the root's theme variables are those of their own inputs, after themes of inputs that differ in any one", () => {
  // The theme generated whole each time, with no reuse.
  const fresh = (intent: PlayerThemeIntent, photo: PhotoSurfaces | null, tint: Tint = null) => {
    const theme = playerThemeColours(intent, photo, tint);
    // Without a tint the root carries none of the tint's own colours.
    const colours = Object.fromEntries(
      Object.entries(themeCssVariables(theme)).filter(
        ([name]) => tint || !tintRoles.includes(name.slice("--theme-".length)),
      ),
    );
    const variables = {
      ...colours,
      ...storyChoiceVariables(theme.roles["surface-control"]!),
      ...storyChoiceVariables(theme.roles["accent-solid"]!, "story-accent"),
    };
    return variables;
  };
  const light = defaults.light;
  const seed = light.accentSeed;
  const photo = { hue: 150, chroma: 20 };
  // Each row changes one input the theme reads, of the first row or, below them, of the photo row or the tint row,
  // which adds a tint to the mode row.
  const tint = { accent: seed, strength: 0.75 };
  const rows: [string, PlayerThemeIntent, PhotoSurfaces | null, Tint?][] = [
    ["first", light, null],
    ["mode", { ...light, mode: "dark" }, null],
    ["contrast", { ...light, contrast: "high" }, null],
    ["surface hue", { ...light, surfaceHue: 200 }, null],
    ["surface tint", { ...light, surfaceTint: 0.3 }, null],
    ["monochrome", { ...light, monochrome: true }, null],
    ["accent lightness", { ...light, accentSeed: { ...seed, l: 0.7 } }, null],
    ["accent chroma", { ...light, accentSeed: { ...seed, c: 0.1 } }, null],
    ["accent hue", { ...light, accentSeed: { ...seed, h: 120 } }, null],
    ["photo", light, photo],
    ["photo hue", light, { ...photo, hue: 30 }],
    ["photo chroma", light, { ...photo, chroma: 5 }],
    // In dark mode, where the controls' tones leave room for each strength's colour.
    ["tint", { ...light, mode: "dark" }, null, tint],
    ["tint strength", { ...light, mode: "dark" }, null, { ...tint, strength: 1 }],
    ["tint accent", { ...light, mode: "dark" }, null, { ...tint, accent: { ...seed, h: 120 } }],
  ];
  const expected = rows.map(([, intent, surfaces, controls]) => fresh(intent, surfaces, controls));
  assert.equal(new Set(expected.map((each) => JSON.stringify(each))).size, rows.length);
  // Forwards, each row after the one above it; then back, through the kept rows and those evicted.
  for (const order of [rows.keys(), [...rows.keys()].reverse()])
    for (const index of order) {
      const [name, intent, surfaces, controls] = rows[index]!;
      assert.deepEqual(themeVariables(intent, surfaces, controls), expected[index], name);
    }
});

test("a photo on the canvas alone changes the theme's canvas, to the photo's canvas, and no other colour (#6860)", () => {
  const canvas = "--theme-surface-canvas";
  for (const mode of ["light", "dark"] as const)
    for (const contrast of ["standard", "high"] as const) {
      const intent: PlayerThemeIntent = { ...defaults[mode], contrast };
      const own = themeVariables(intent, null);
      for (const photo of [
        { hue: 0, chroma: 0 },
        { hue: 120, chroma: 22 },
      ]) {
        const shown = themeVariables(intent, photo);
        const name = `${mode}, ${contrast}, hue ${photo.hue}, chroma ${photo.chroma}`;
        assert.deepEqual(
          Object.keys(own).filter((variable) => own[variable] !== shown[variable]),
          [canvas],
          name,
        );
      }
    }
});

// A browser's local storage, held in memory.
class MemoryStorage implements Storage {
  readonly items: Map<string, string>;
  constructor(items: Record<string, string>) {
    this.items = new Map(Object.entries(items));
  }
  get length(): number {
    return this.items.size;
  }
  clear(): void {
    this.items.clear();
  }
  getItem(key: string): string | null {
    return this.items.get(key) ?? null;
  }
  key(index: number): string | null {
    return [...this.items.keys()][index] ?? null;
  }
  removeItem(key: string): void {
    this.items.delete(key);
  }
  setItem(key: string, value: string): void {
    this.items.set(key, value);
  }
}

test("a controls tint colours the enabled controls alone, in the accent's hue, each strength apart on the buttons and the composer and the strongest on the top bar, whatever the photo (#6860)", () => {
  // The buttons', composer's and top bar's colours; no other, as a disabled control's or the camera's media material.
  const controls = ["surface-control", "control-hover", "control-pressed", ...tintRoles];
  const black = [0, 0, 0];
  for (const mode of ["light", "dark"] as const)
    for (const contrast of ["standard", "high"] as const) {
      const intent: PlayerThemeIntent = { ...defaults[mode], contrast };
      const own = themeCssVariables(playerThemeColours(intent));
      const photo = { hue: 120, chroma: 22 };
      const views = [
        [null, own],
        [photo, themeCssVariables(playerThemeColours(intent, photo))],
      ] as const;
      // Each strength paints the buttons and the composer at rest apart from the others and from no tint, in light mode
      // too. The top bar's translucent material is asserted apart from no tint at the strongest alone: over a light
      // backdrop light mode's fainter steps converge there (ruling on #7124).
      const resting = [
        ["surface-control", "surface-control"],
        ["control-raised", "surface-raised"],
      ] as const;
      const painted = resting.map(
        ([, untinted]) => new Set([cssBytes(own[`--theme-${untinted}`]!).join()]),
      );
      for (const strength of [0.5, 0.75, 1]) {
        const tint = { accent: intent.accentSeed, strength };
        const first = themeCssVariables(playerThemeColours(intent, null, tint));
        resting.forEach(([role], index) =>
          painted[index]!.add(cssBytes(first[`--theme-${role}`]!).join()),
        );
        if (strength === 1)
          assert.notEqual(
            cssBytes(first["--theme-control-media"]!).join(),
            cssBytes(own["--theme-media-surface"]!).join(),
            `${mode}, ${contrast}: control-media`,
          );
        for (const [shownPhoto, without] of views) {
          const name = `${mode}, ${contrast}, ${strength}, ${shownPhoto ? "photo" : "no photo"}`;
          const shown = shownPhoto
            ? themeCssVariables(playerThemeColours(intent, shownPhoto, tint))
            : first;
          assert.deepEqual(
            Object.keys(shown)
              .filter((variable) => shown[variable] !== without[variable])
              .sort(),
            controls.map((role) => `--theme-${role}`).sort(),
            name,
          );
          for (const role of controls)
            assert.equal(
              shown[`--theme-${role}`],
              first[`--theme-${role}`],
              `${name}: ${role} is fixed`,
            );
        }
        for (const [role, theme] of [
          ["surface-control", "surface-control"],
          ["control-raised", "surface-raised"],
        ]) {
          const colour = new Color(first[`--theme-${role}`]!).to("oklch");
          const hue = colour.coords[2] ?? 0;
          const apart = Math.min(
            Math.abs(hue - intent.accentSeed.h),
            360 - Math.abs(hue - intent.accentSeed.h),
          );
          assert.ok(
            apart <= 3,
            `${mode}, ${contrast}, ${strength}: ${role} hue ${hue} against ${intent.accentSeed.h}`,
          );
          // At the theme's own luminance where sRGB holds the tint there (dark mode), else darker.
          const ratio = wcag(cssBytes(first[`--theme-${role}`]!), black);
          const theirs = wcag(cssBytes(own[`--theme-${theme}`]!), black);
          assert.ok(
            mode === "dark" ? Math.abs(ratio - theirs) <= 0.05 : ratio < theirs,
            `${mode}, ${contrast}, ${strength}: ${role} ${ratio} against ${theirs}`,
          );
          const target = contrast === "high" ? 7 : 4.5;
          for (const text of ["text-primary", "text-secondary"])
            assert.ok(
              wcag(cssBytes(first[`--theme-${text}`]!), cssBytes(first[`--theme-${role}`]!)) >=
                target,
              `${mode}, ${contrast}, ${strength}: ${text} on ${role}`,
            );
        }
      }
      resting.forEach(([role], index) =>
        assert.equal(
          painted[index]!.size,
          4,
          `${mode}, ${contrast}: ${role} ${[...painted[index]!].join(" / ")}`,
        ),
      );
    }
});

test("a yellow's tone 99 lies halfway between its tone 98 and white, as the palette library mixes it", () => {
  const yellow = bytesToOklch([255, 255, 0]);
  assert.deepEqual(
    srgbBytes(withHctTone(yellow, 99)),
    srgbBytes(withHctTone(yellow, 98)).map((byte) => Math.round((byte + 255) / 2)),
  );
});

test("a choice stored for the former Photo colour transition test moves to the fade time test", () => {
  // Its A, 0.6 s, chooses A, even where A is no longer the default; its B, 0.3 s, chooses B. Unknown stored text
  // chooses neither.
  for (const [stored, moved] of [
    ["oklab", { "player-photo-fade-time": "0.6s" }],
    ["srgb", { "player-photo-fade-time": "0.3s" }],
    ["sepia", {}],
  ] as const) {
    const storage = new MemoryStorage({ "player-photo-transition": stored });
    migratePhotoTransition(storage);
    assert.deepEqual(Object.fromEntries(storage.items), moved, stored);
  }
  // Every load moves it: once it has moved, later choices stay.
  const chosen = { "player-photo-fade-time": "0.6s" };
  const storage = new MemoryStorage(chosen);
  migratePhotoTransition(storage);
  assert.deepEqual(Object.fromEntries(storage.items), chosen);
});

// The six photos of the node-vibrant fixture, and a sweep of photo colours around the hue circle.
function photos(): { readonly name: string; readonly swatches: PhotoSwatches }[] {
  const measured = referencePhotos().map(({ photo, histogram }) => ({
    name: photo,
    swatches: pickSwatches(quantize(histogram)),
  }));
  const swept = [];
  for (let hue = 0; hue < 360; hue += 10)
    for (const [saturation, lightness] of [
      [1, 0.25],
      [1, 0.5],
      [0.45, 0.5],
      [1, 0.75],
    ] as const) {
      const rgb = hslRgb(hue, saturation, lightness);
      swept.push({
        name: `hsl(${hue} ${saturation} ${lightness})`,
        swatches: swatches({ Vibrant: rgb, LightVibrant: rgb, DarkVibrant: rgb }),
      });
    }
  return [...measured, ...swept];
}
function hslRgb(hue: number, saturation: number, lightness: number): Rgb {
  const chroma = saturation * Math.min(lightness, 1 - lightness);
  const channel = (n: number) => {
    const k = (n + hue / 30) % 12;
    return Math.round(255 * (lightness - chroma * Math.max(-1, Math.min(k - 3, 9 - k, 1))));
  };
  return [channel(0), channel(8), channel(4)];
}

test("the default themes keep text readable on their resting surfaces, in either mode and contrast", () => {
  const foregrounds = ["text-primary", "text-secondary"];
  const surfaces = [
    "surface-canvas",
    "surface-chrome",
    "surface-raised",
    "surface-floating",
    "surface-control",
  ];
  for (const mode of ["light", "dark"] as const)
    for (const contrast of ["standard", "high"] as const) {
      const { roles, diagnostics } = generatePlayerTheme({ ...defaults[mode], contrast });
      const failures = diagnostics
        .filter(
          (item) =>
            item.passes === false &&
            foregrounds.includes(item.foreground) &&
            surfaces.includes(item.background),
        )
        .map((item) => `${item.foreground} on ${item.background} ${item.ratio.toFixed(3)}`);
      assert.deepEqual(failures, [], `${mode}, ${contrast}`);
      // Primary and secondary text on each of the five resting surfaces has a passing check, and the theme's own
      // colours meet that check's target.
      const passing = diagnostics
        .filter(
          (item) =>
            item.passes === true &&
            foregrounds.includes(item.foreground) &&
            surfaces.includes(item.background),
        )
        .map((item) => `${item.foreground} on ${item.background}`);
      assert.deepEqual(
        [...new Set(passing)].sort(),
        foregrounds.flatMap((text) => surfaces.map((surface) => `${text} on ${surface}`)).sort(),
        `${mode}, ${contrast}`,
      );
      for (const text of foregrounds)
        for (const surface of surfaces) {
          const target = diagnostics.find(
            (item) => item.foreground === text && item.background === surface,
          )?.target;
          assert.ok(
            target != null && measuredContrast(roles[text]!, roles[surface]!) >= target,
            `${mode}, ${contrast}: ${text} on ${surface}`,
          );
        }
    }
});

test("photo colours fail no contrast check that the theme passes, in either mode and contrast", () => {
  const all = photos();
  // A theme depends only on its intent and surfaces, and the swept photos give all three choices the same colours:
  // each distinct theme is generated once, keyed by its whole input, and every cell is still checked against it.
  const themes = new Map<string, ReturnType<typeof generatePlayerTheme>>();
  for (const mode of ["light", "dark"] as const)
    for (const contrast of ["standard", "high"] as const) {
      const intent = { ...defaults[mode], contrast };
      const key = (item: ContrastDiagnostic) => `${item.foreground} on ${item.background}`;
      const baseline = generatePlayerTheme(intent).diagnostics.filter((item) => item.passes);
      const passing = new Set(baseline.map(key));
      for (const photo of all)
        for (const choice of [VIBRANT, MUTED, LARGE_VIBRANT]) {
          const result = photoColours(photo.swatches, mode, choice);
          // A photo with a measured swatch has colours.
          if (Object.values(photo.swatches).some((swatch) => swatch !== null))
            assert.ok(result, `${photo.name}, ${mode}, ${choice.family}: colours`);
          if (!result) continue;
          const input = result.accent ? { ...intent, accentSeed: result.accent } : intent;
          const inputKey = JSON.stringify([input, result.surfaces]);
          let theme = themes.get(inputKey);
          if (theme === undefined) {
            theme = generatePlayerTheme(input, result.surfaces);
            themes.set(inputKey, theme);
            // Once per theme: each check the default theme passes is made for the photo's theme and passes, and the
            // photo theme's own colours meet the default check's target.
            const made = new Set(theme.diagnostics.filter((item) => item.passes).map(key));
            assert.deepEqual(
              [...passing].filter((each) => !made.has(each)),
              [],
              `${photo.name}, ${mode}, ${contrast}, ${choice.family}: checks made`,
            );
            for (const item of baseline)
              assert.ok(
                item.target === null ||
                  measuredContrast(theme.roles[item.foreground]!, theme.roles[item.background]!) >=
                    item.target,
                `${photo.name}, ${mode}, ${contrast}, ${choice.family}: ${key(item)}`,
              );
          }
          const failures = theme.diagnostics
            .filter((item) => item.passes === false && passing.has(key(item)))
            .map((item) => `${key(item)} ${item.ratio.toFixed(3)} < ${item.target}`);
          assert.deepEqual(failures, [], `${photo.name}, ${mode}, ${contrast}, ${choice.family}`);
        }
    }
});

// WCAG 2.1's contrast of two opaque sRGB byte triples, written from the specification
// (https://www.w3.org/TR/WCAG21/#dfn-relative-luminance), apart from the palette's own calculation.
function wcag(first: readonly number[], second: readonly number[]): number {
  const luminance = (bytes: readonly number[]) =>
    bytes
      .map((byte) => byte / 255)
      .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
      .reduce((sum, c, index) => sum + c * [0.2126, 0.7152, 0.0722][index]!, 0);
  const [lighter, darker] = [luminance(first), luminance(second)].sort((a, b) => b - a);
  return (lighter! + 0.05) / (darker! + 0.05);
}
// The bytes a CSS colour asks a screen to paint, read by Color.js's conversion: an `oklch()` value mapped into sRGB, or
// the palette's `color(srgb …)` (bytes over 255) and `rgb()` (bytes) forms.
function cssBytes(css: string): number[] {
  return new Color(css)
    .to("srgb")
    .toGamut({ method: "css" })
    .coords.map((channel) => Math.round(Math.min(1, Math.max(0, channel ?? 0)) * 255));
}
const oklchBytes = ({ l, c, h }: OklchColor) => cssBytes(`oklch(${l} ${c} ${h})`);

test("error text is written as bytes that read by WCAG 2.1 on each surface it sits on, at the first whole tone that does", () => {
  const sweep: PhotoColourChoice = { family: "vibrant", minShare: 0.03 };
  // Each case: its mode and contrast, and its surfaces: the default's, Visual Lab's surface controls, or a photo's. Beside
  // the light defaults, Lab and photo cases within 0.07 of the light targets; in dark, where the error colour reads on
  // every source, the closest of #5326's sweep at the high target.
  const cases: {
    name: string;
    mode: Mode;
    contrast: "standard" | "high";
    lab?: { surfaceHue: number; surfaceTint: number };
    photo?: Rgb;
  }[] = [
    ...(["standard", "high"] as const).map((contrast) => ({
      name: "default",
      mode: "light" as const,
      contrast,
    })),
    {
      name: "Lab 110°",
      mode: "light",
      contrast: "standard",
      lab: { surfaceHue: 110, surfaceTint: 0.26 },
    },
    {
      name: "Lab 150°",
      mode: "light",
      contrast: "high",
      lab: { surfaceHue: 150, surfaceTint: 0.68 },
    },
    { name: "#602060 photo", mode: "light", contrast: "standard", photo: [96, 32, 96] },
    { name: "#40E0C0 photo", mode: "light", contrast: "high", photo: [64, 224, 192] },
    {
      name: "Lab 146°",
      mode: "dark",
      contrast: "high",
      lab: { surfaceHue: 146, surfaceTint: 0.28 },
    },
  ];
  const backgrounds = [
    "surface-canvas",
    "surface-chrome",
    "surface-raised",
    "surface-floating",
    "accent-tint",
  ];
  for (const each of cases) {
    const intent = { ...defaults[each.mode], ...each.lab, contrast: each.contrast };
    const colours = each.photo
      ? photoColours(pickSwatches([{ rgb: each.photo, population: 256 }]), each.mode, sweep)
      : null;
    const theme = generatePlayerTheme(intent, colours?.surfaces ?? null);
    const css = themeCssVariables(theme);
    const where = `${each.name}, ${each.mode}, ${each.contrast}`;
    const target = each.contrast === "high" ? 7 : 4.5;
    const written = (role: string) => cssBytes(css[`--theme-${role}`]!);
    // Written as bytes, so that no conversion of the browser's stands between the check and the screen.
    for (const role of ["status-error-text", ...backgrounds]) {
      const components = /^color\(srgb ([\d.]+) ([\d.]+) ([\d.]+)\)$/u.exec(
        css[`--theme-${role}`]!,
      );
      assert.deepEqual(
        components?.slice(1).map((component) => Math.round(Number(component) * 255 * 1e6) / 1e6),
        written(role),
        `${where}: ${role} is written as bytes`,
      );
    }
    // The mark's tint: 3 of 20 of the accent over chrome, as written.
    const chrome = written("surface-chrome");
    const accent = oklchBytes(theme.roles["accent-solid"]!);
    assert.deepEqual(
      written("accent-tint"),
      chrome.map((byte, index) => Math.round((17 * byte + 3 * accent[index]!) / 20)),
      `${where}: the mark's tint`,
    );
    const reads = (text: readonly number[]) =>
      backgrounds.every((background) => wcag(text, written(background)) >= target);
    const text = written("status-error-text");
    assert.ok(reads(text), `${where}: error text reads`);
    for (const background of backgrounds) {
      const row = theme.diagnostics.find(
        (item) => item.foreground === "status-error-text" && item.background === background,
      );
      assert.equal(
        row?.ratio,
        wcag(text, written(background)),
        `${where}: the diagnostic on ${background}`,
      );
    }
    // No further than needed: the error colour where it reads (in dark, on every source), else the first whole tone
    // past it toward the text pole that reads.
    const seedColour = theme.roles["status-error"]!;
    const seedBytes = oklchBytes(seedColour);
    const kept = each.mode === "dark";
    assert.equal(reads(seedBytes), kept, `${where}: the error colour reads`);
    let expected = seedBytes;
    for (let tone = Math.ceil(hctTone(seedColour)) - 1; !kept; tone--) {
      expected = oklchBytes(withHctTone(seedColour, tone));
      if (reads(expected) || tone === 0) break;
    }
    assert.deepEqual(text, expected, `${where}: the first that reads`);
  }
});
