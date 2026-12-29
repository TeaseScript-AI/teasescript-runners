import {
  ColorSpace,
  contrastAPCA,
  contrastWCAG21,
  mix,
  OKLab,
  OKLCH,
  type PlainColorObject,
  serialize,
  sRGB,
  to,
  toGamut,
} from "colorjs.io/fn";
import { normalizeColor } from "../../src/color.js";

// `contrastAPCA` looks its colour space up by name, and the function build registers none.
ColorSpace.register(sRGB);

/** Our plain, opaque OKLCH colour. */
export interface OklchColor {
  readonly l: number;
  readonly c: number;
  readonly h: number;
}

/** Each call makes its own object, as the library changes the one it maps. */
function colorValue(color: OklchColor): PlainColorObject {
  if (
    !color ||
    !Number.isFinite(color.l) ||
    color.l < 0 ||
    color.l > 1 ||
    !Number.isFinite(color.c) ||
    color.c < 0 ||
    !Number.isFinite(color.h)
  ) {
    throw new RangeError("Expected finite OKLCH with lightness 0..1 and nonnegative chroma");
  }
  return { space: OKLCH, coords: [color.l, color.c, color.h], alpha: 1 };
}

/** An opaque sRGB colour of bytes as the library's own object. */
export function bytesColor([red, green, blue]: SrgbBytes): PlainColorObject {
  return { space: sRGB, coords: [red / 255, green / 255, blue / 255], alpha: 1 };
}

function plain(color: PlainColorObject): OklchColor {
  const [l, c, h] = to(color, OKLCH).coords;
  if (l === null || c === null || !Number.isFinite(l) || !Number.isFinite(c)) {
    throw new RangeError("Color conversion did not produce finite lightness/chroma");
  }
  // Powerless hue has no meaning in a realized literal white/black/gray.
  const neutral = c < 1e-7 || l <= 0 || l >= 1;
  return {
    l: Math.max(0, Math.min(1, l)),
    c: neutral ? 0 : c,
    h: neutral || h === null || !Number.isFinite(h) ? 0 : ((h % 360) + 360) % 360,
  };
}

export function mapToSrgb(color: OklchColor): OklchColor {
  return plain(toGamut(colorValue(color), { space: sRGB, method: "css" }));
}

export function contrastRatio(first: OklchColor, second: OklchColor): number {
  return contrastWCAG21(colorValue(first), colorValue(second));
}

export type InkContrastMethod = "WCAG21" | "APCA";

/** Choose against the realized opaque fill, not OKLCH lightness alone. */
export function blackOrWhiteInk(
  background: OklchColor,
  method: InkContrastMethod = "WCAG21",
): "#000000" | "#ffffff" {
  const fill = mapToSrgb(background);
  const black = { l: 0, c: 0, h: 0 };
  const white = { l: 1, c: 0, h: 0 };
  // APCA is directional: background first; the sign indicates text polarity, not quality.
  const contrast = method === "APCA" ? contrastAPCA : contrastWCAG21;
  const score = (ink: OklchColor) => Math.abs(contrast(colorValue(fill), colorValue(ink)));
  return score(black) >= score(white) ? "#000000" : "#ffffff";
}

export function mixColors(
  background: OklchColor,
  foreground: OklchColor,
  amount: number,
): OklchColor {
  return plain(
    toGamut(mix(colorValue(background), colorValue(foreground), amount, { space: OKLab }), {
      space: sRGB,
      method: "css",
    }),
  );
}

/** An opaque sRGB colour as the bytes a screen paints for it: red, green and blue, each an integer 0..255. */
export type SrgbBytes = readonly [red: number, green: number, blue: number];

/** `color`'s bytes: mapped into sRGB, each channel rounded. */
export function srgbBytes(color: OklchColor): SrgbBytes {
  const [red, green, blue] = toGamut(to(colorValue(color), sRGB), { method: "css" }).coords.map(
    (channel) => Math.round(Math.min(1, Math.max(0, channel ?? 0)) * 255),
  );
  return [red!, green!, blue!];
}

export function bytesToOklch(bytes: SrgbBytes): OklchColor {
  return plain(bytesColor(bytes));
}

/** CSS that paints exactly `bytes`: each component the byte over 255, in `color(srgb …)`. */
export function srgbBytesCss(bytes: SrgbBytes): string {
  return `color(srgb ${bytes.map((byte) => byte / 255).join(" ")})`;
}

/**
 * WCAG 2.1's contrast ratio of two opaque colours given as bytes, by its definition of relative luminance
 * (https://www.w3.org/TR/WCAG21/#dfn-relative-luminance): its 0.04045 threshold and its 0.2126, 0.7152, 0.0722 weights,
 * which Color.js's sRGB matrix does not use (#4674).
 */
export function wcagContrast(first: SrgbBytes, second: SrgbBytes): number {
  const luminance = (bytes: SrgbBytes) =>
    bytes
      .map((byte) => {
        const channel = byte / 255;
        return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
      })
      .reduce((sum, channel, index) => sum + channel * [0.2126, 0.7152, 0.0722][index]!, 0);
  const [lighter, darker] = [luminance(first), luminance(second)].sort((a, b) => b - a);
  return (lighter! + 0.05) / (darker! + 0.05);
}

/** One opaque colour: `part` of `whole` of `foreground` over the rest of `background`, each byte rounded. */
export function blendBytes(
  background: SrgbBytes,
  foreground: SrgbBytes,
  part: number,
  whole: number,
): SrgbBytes {
  const [red, green, blue] = background.map((byte, index) =>
    Math.round(((whole - part) * byte + part * foreground[index]!) / whole),
  );
  return [red!, green!, blue!];
}

export function oklchCss(color: OklchColor, alpha = 1): string {
  if (!Number.isFinite(alpha) || alpha < 0 || alpha > 1) throw new RangeError("Invalid alpha");
  return serialize({ ...colorValue(color), alpha }, { precision: 8 });
}

/** Native picker acquisition is a realized literal color, never surface tint intent. */
export function pickerHexToOklch(hex: string): OklchColor {
  if (!/^#[0-9a-f]{6}$/i.test(hex)) throw new RangeError("Expected a six-digit picker color");
  const channel = (at: number) => Number.parseInt(hex.slice(at, at + 2), 16);
  return bytesToOklch([channel(1), channel(3), channel(5)]);
}

export function oklchToPickerHex(color: OklchColor): string {
  return `#${srgbBytes(color)
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("")}`;
}

export function authoredColorToOklch(value: string): OklchColor {
  const normalized = normalizeColor(value);
  if (normalized === null) throw new RangeError("Expected an opaque authored CSS colour");
  // `oklch(l c h)`, three finite numbers.
  const [l, c, h] = normalized.slice("oklch(".length, -1).split(" ").map(Number);
  return plain({ space: OKLCH, coords: [l!, c!, h!], alpha: 1 });
}
