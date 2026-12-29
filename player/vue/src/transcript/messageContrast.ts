import { contrastAPCA, deltaEOK, OKLCH, sRGB, to, toGamut } from "colorjs.io/fn";
import { bytesColor, type SrgbBytes } from "../../../theme/color.js";
import { RecentResults } from "../../../theme/recent-results.js";

const ADAPTIVE_WCAG_TARGET = 3.5;
// Canvas readback and CSS alpha compositing can round a painted channel differently.
const SEARCH_MARGIN = 0.05;
const ENHANCED_WCAG_TARGET = 7;
// Standard is a visually tuned treatment, not an APCA or WCAG conformance claim.
const STANDARD_APCA_TARGET = 55;
const MINIMUM_APCA_WITH_WCAG = 40;
const SUBTLE_COVER_LIMIT = 0.08;
const MAX_IDENTITY_COVER = 0.35;

let context: CanvasRenderingContext2D | null = null;

function paint(...layers: readonly string[]) {
  context ??= document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  if (context === null) throw new Error("A 2D canvas context is required to resolve colours");
  context.clearRect(0, 0, 1, 1);
  for (const layer of layers) {
    context.fillStyle = layer;
    context.fillRect(0, 0, 1, 1);
  }
  const [red, green, blue] = context.getImageData(0, 0, 1, 1).data;
  return [red!, green!, blue!] as const;
}

/**
 * The background as its vignette paints it at full strength (`style.css` darkens the far edges in dark mode and pales
 * them in light mode, with or without a Stage photo), or `null` without a vignette. Text on the background can sit
 * anywhere between `canvas` and this.
 */
export function vignetteEdge(canvas: string, ink: string, strength: number) {
  if (!(strength > 0)) return null;
  const [red, green, blue] = paint(ink);
  return rgb(paint(canvas, `rgb(${red} ${green} ${blue} / ${strength})`));
}

function luminance(channels: readonly [number, number, number]) {
  const [red, green, blue] = channels.map((channel) => {
    const value = channel / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * red! + 0.7152 * green! + 0.0722 * blue!;
}

function ratio(first: number, second: number) {
  return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
}

function rgb(channels: readonly [number, number, number]) {
  return `rgb(${channels[0]} ${channels[1]} ${channels[2]})`;
}

function chromaOf(channels: readonly [number, number, number]) {
  return to(bytesColor(channels), OKLCH).coords[1]!;
}

const apcaOf = (background: SrgbBytes, ink: SrgbBytes) =>
  contrastAPCA(bytesColor(background), bytesColor(ink));

function byte(value: number | null | undefined) {
  if (value == null || !Number.isFinite(value))
    throw new Error("Cannot resolve adjusted text colour");
  return Math.max(0, Math.min(255, Math.round(value * 255)));
}

function minimalAmount(score: (amount: number) => number, target: number): number | null {
  if (score(1) < target) return null;
  let insufficient = 0;
  let sufficient = 1;
  for (let step = 0; step < 12; step += 1) {
    const candidate = (insufficient + sufficient) / 2;
    if (score(candidate) >= target) sufficient = candidate;
    else insufficient = candidate;
  }
  return Math.ceil(sufficient * 1000) / 1000;
}

type Readability = Readonly<{ ink: string; cover: string | null }>;

// Answers for the text and backgrounds read lately, so that text on a background shown again is not searched again. An
// answer depends on its inputs alone where the canvas reads each colour, as it reads `normalizeColor`'s and computed
// styles' (a colour it cannot read leaves the previous fill, so its answer follows what was painted before).
const recentAnswers = new RecentResults<Readability>(128);

/**
 * Authored ink, or a backing behind it, that keeps `colour` readable on `backdrop`. Text that can sit on any of several
 * backdrops must be readable on each: every check takes the least readable, which also bounds the backdrops between
 * them. The first one decides the direction. Without a backing, a Playroom fill of `tint` of the text's colour lies
 * under it; a backing replaces that fill.
 */
export function readabilityFor(
  colour: string,
  backdrop: string | readonly string[],
  enhanced = false,
  tint = 0,
): Readability {
  const backdrops = typeof backdrop === "string" ? [backdrop] : backdrop;
  const inputs = [colour, enhanced, tint, ...backdrops];
  const kept = recentAnswers.find(inputs);
  if (kept !== undefined) return kept;
  const answer = Object.freeze(searchReadability(colour, backdrops, enhanced, tint));
  recentAnswers.add(inputs, answer);
  return answer;
}

/** `readabilityFor`'s search, without its reuse. */
export function searchReadability(
  colour: string,
  backdrops: readonly string[],
  enhanced: boolean,
  tint: number,
): Readability {
  const ink = paint(colour);
  const backgrounds = backdrops.map((layer) => paint(layer));
  const background = backgrounds[0]!;
  const inkLuminance = luminance(ink);
  const backgroundLuminance = luminance(background);
  const originalApca = apcaOf(background, ink);
  const lighterInk = originalApca === 0 ? inkLuminance >= backgroundLuminance : originalApca < 0;
  const inkPole = lighterInk ? 255 : 0;
  const backgroundPole = lighterInk ? 0 : 255;
  const [lightness, chroma, hue] = to(bytesColor(ink), OKLCH).coords;
  const adjustInk = (amount: number): [number, number, number] => {
    const mapped = toGamut(
      {
        space: OKLCH,
        coords: [
          Math.max(0, Math.min(1, lightness!)) * (1 - amount) + (inkPole / 255) * amount,
          chroma!,
          Number.isFinite(hue) ? hue! : 0,
        ],
        alpha: 1,
      },
      { space: sRGB, method: "css" },
    );
    const adjusted = to(mapped, sRGB);
    return [byte(adjusted.coords[0]), byte(adjusted.coords[1]), byte(adjusted.coords[2])];
  };
  const scoreOn = (
    adjustedInk: readonly [number, number, number],
    adjustedBackground: readonly [number, number, number],
  ) => {
    const apca = Math.abs(apcaOf(adjustedBackground, adjustedInk));
    const wcag = ratio(luminance(adjustedInk), luminance(adjustedBackground));
    // A WCAG pass must not override very weak APCA on a chromatic pair.
    return enhanced
      ? Math.min(wcag / ENHANCED_WCAG_TARGET, apca / (STANDARD_APCA_TARGET + 0.5))
      : Math.max(
          apca / (STANDARD_APCA_TARGET + 0.5),
          Math.min(
            wcag / (ADAPTIVE_WCAG_TARGET + SEARCH_MARGIN),
            apca / (MINIMUM_APCA_WITH_WCAG + 0.5),
          ),
        );
  };
  const score = (
    adjustedInk: readonly [number, number, number],
    adjustedBackgrounds: readonly (readonly [number, number, number])[],
  ) => Math.min(...adjustedBackgrounds.map((layer) => scoreOn(adjustedInk, layer)));
  // Every backdrop with the text's own fill over it, where no backing replaces that fill.
  const filled = (adjustedInk: readonly [number, number, number]) =>
    tint === 0
      ? backgrounds
      : backgrounds.map((layer) => paint(rgb(layer), `rgb(${adjustedInk.join(" ")} / ${tint})`));
  // Every backdrop with a backing of `amount` over it.
  const covered = (amount: number) =>
    backdrops.map((layer) =>
      paint(layer, `rgb(${backgroundPole} ${backgroundPole} ${backgroundPole} / ${amount})`),
    );
  const readable = (layer: readonly [number, number, number]) => {
    const wcag = ratio(inkLuminance, luminance(layer));
    const apca = Math.abs(apcaOf(layer, ink));
    return enhanced
      ? wcag >= ENHANCED_WCAG_TARGET && apca >= STANDARD_APCA_TARGET
      : apca >= STANDARD_APCA_TARGET ||
          (wcag >= ADAPTIVE_WCAG_TARGET && apca >= MINIMUM_APCA_WITH_WCAG);
  };
  if (filled(ink).every(readable)) return { ink: colour, cover: null };
  const target = enhanced ? 1 + SEARCH_MARGIN / ENHANCED_WCAG_TARGET : 1;

  const cover = minimalAmount((amount) => score(ink, covered(amount)), target);
  const inkAmount = minimalAmount((amount) => {
    const adjusted = adjustInk(amount);
    return score(adjusted, filled(adjusted));
  }, target);
  if (cover !== null && cover <= SUBTLE_COVER_LIMIT) {
    const coveredBackground = covered(cover)[0]!;
    const backingChange = deltaEOK(bytesColor(background), bytesColor(coveredBackground));
    const inkChange =
      inkAmount === null ? Infinity : deltaEOK(bytesColor(ink), bytesColor(adjustInk(inkAmount)));
    if (backingChange < inkChange)
      return {
        ink: colour,
        cover: `rgb(${backgroundPole} ${backgroundPole} ${backgroundPole} / ${cover})`,
      };
  }
  if (inkAmount !== null) {
    const adjustedInk = adjustInk(inkAmount);
    const adjustedChroma = chromaOf(adjustedInk);
    if (chroma! > 0.15 && adjustedChroma < chroma! / 3) {
      // Gamut mapping can wash a saturated authored colour almost to grey.
      let preserved = 0;
      let faded = inkAmount;
      for (let step = 0; step < 12; step += 1) {
        const candidate = (preserved + faded) / 2;
        if (chromaOf(adjustInk(candidate)) >= chroma! / 2) preserved = candidate;
        else faded = candidate;
      }
      const protectedInk = adjustInk(preserved);
      const protectedCover = minimalAmount(
        (amount) => score(protectedInk, covered(amount)),
        target,
      );
      if (protectedCover !== null && protectedCover <= MAX_IDENTITY_COVER)
        return {
          ink: rgb(protectedInk),
          cover: `rgb(${backgroundPole} ${backgroundPole} ${backgroundPole} / ${protectedCover})`,
        };
    }
    return { ink: rgb(adjustedInk), cover: null };
  }

  const amount = minimalAmount((value) => score(adjustInk(value), covered(value)), target);
  if (amount === null) throw new Error("No readable treatment exists for this colour pair");
  return {
    ink: rgb(adjustInk(amount)),
    cover: `rgb(${backgroundPole} ${backgroundPole} ${backgroundPole} / ${amount})`,
  };
}
