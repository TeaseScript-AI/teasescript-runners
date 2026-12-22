import { Hct, TonalPalette, argbFromHex, hexFromArgb } from "@material/material-color-utilities";
import { oklchToPickerHex, pickerHexToOklch, type OklchColor } from "./color.js";

/** Only plain inputs/colours cross the MCU boundary; role policy lives in palette.ts. */
export function tonalColor(hue: number, chroma: number, tone: number): OklchColor {
  return pickerHexToOklch(hexFromArgb(TonalPalette.fromHueAndChroma(hue, chroma).tone(tone)));
}

export function withHctTone(colour: OklchColor, tone: number): OklchColor {
  const seed = Hct.fromInt(argbFromHex(oklchToPickerHex(colour)));
  return tonalColor(seed.hue, seed.chroma, tone);
}

export function hctTone(color: OklchColor): number {
  return Hct.fromInt(argbFromHex(oklchToPickerHex(color))).tone;
}

export function hctChroma(color: OklchColor): number {
  return Hct.fromInt(argbFromHex(oklchToPickerHex(color))).chroma;
}
