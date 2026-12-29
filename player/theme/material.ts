import {
  argbFromRgb,
  blueFromArgb,
  greenFromArgb,
  Hct,
  redFromArgb,
  TonalPalette,
} from "@material/material-color-utilities";
import { bytesToOklch, srgbBytes, type OklchColor } from "./color.js";

/** Only plain inputs/colours cross the MCU boundary; role policy lives in palette.ts. */
export function tonalColor(hue: number, chroma: number, tone: number): OklchColor {
  // `TonalPalette.tone` is this one colour but for a yellow's tone 99, and a palette first searches its key colour.
  const argb =
    tone === 99 && Hct.isYellow(hue)
      ? TonalPalette.fromHueAndChroma(hue, chroma).tone(tone)
      : Hct.from(hue, chroma, tone).toInt();
  return bytesToOklch([redFromArgb(argb), greenFromArgb(argb), blueFromArgb(argb)]);
}

const hctOf = (color: OklchColor) => Hct.fromInt(argbFromRgb(...srgbBytes(color)));

export function withHctTone(colour: OklchColor, tone: number): OklchColor {
  const seed = hctOf(colour);
  return tonalColor(seed.hue, seed.chroma, tone);
}

export function hctTone(color: OklchColor): number {
  return hctOf(color).tone;
}

export function hctChroma(color: OklchColor): number {
  return hctOf(color).chroma;
}
