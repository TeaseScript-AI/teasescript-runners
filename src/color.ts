import { atan2Degrees, cosDegrees, cubeRoot, sinDegrees } from "./deterministic-math.js";
import { formatNumber } from "./color-text.js";
import { NAMED_COLORS } from "./named-colors.js";
import { positivePower } from "./numeric-functions.js";

const NORMALIZED_NUMBER = "(-?\\d+(?:\\.\\d+)?(?:e[+-]?\\d+)?)";
const NORMALIZED_COLOR = new RegExp(
  `^oklch\\(${NORMALIZED_NUMBER} ${NORMALIZED_NUMBER} ${NORMALIZED_NUMBER}\\)$`,
  "u",
);

const CSS_NUMBER = "[+-]?(?:\\d*\\.\\d+|\\d+)(?:e[+-]?\\d+)?";
const CSS_PERCENTAGE = `${CSS_NUMBER}%`;
const CSS_COMPONENT = `${CSS_NUMBER}%?`;
const DEGREES: ReadonlyMap<string, number> = new Map([
  ["deg", 1],
  ["grad", 0.9],
  ["rad", 180 / Math.PI],
  ["turn", 360],
]);
const CSS_HUE = `${CSS_NUMBER}(?:${[...DEGREES.keys()].join("|")})?`;

// CSS Color 4: any channel and the opacity of the modern form, never of the comma form, may be the word `none`.
function modern(first: string, second: string, third: string): string {
  const [one, two, three, opacity] = [first, second, third, CSS_COMPONENT].map(
    (part) => `(?:${part}|none)`,
  );
  return `${one}\\s+${two}\\s+${three}(?:\\s*/\\s*${opacity})?`;
}

function legacy(first: string, second: string, third: string): string {
  return `${first}\\s*,\\s*${second}\\s*,\\s*${third}(?:\\s*,\\s*${CSS_COMPONENT})?`;
}

const RGB_CHANNELS = new RegExp(
  `^\\s*(?:${modern(CSS_COMPONENT, CSS_COMPONENT, CSS_COMPONENT)}|${legacy(CSS_NUMBER, CSS_NUMBER, CSS_NUMBER)}|${legacy(CSS_PERCENTAGE, CSS_PERCENTAGE, CSS_PERCENTAGE)})\\s*$`,
  "u",
);
const HSL_CHANNELS = new RegExp(
  `^\\s*(?:${modern(CSS_HUE, CSS_COMPONENT, CSS_COMPONENT)}|${legacy(CSS_HUE, CSS_PERCENTAGE, CSS_PERCENTAGE)})\\s*$`,
  "u",
);
const HWB_CHANNELS = new RegExp(`^\\s*${modern(CSS_HUE, CSS_COMPONENT, CSS_COMPONENT)}\\s*$`, "u");
const LAB_CHANNELS = new RegExp(
  `^\\s*${modern(CSS_COMPONENT, CSS_COMPONENT, CSS_COMPONENT)}\\s*$`,
  "u",
);
const LCH_CHANNELS = new RegExp(`^\\s*${modern(CSS_COMPONENT, CSS_COMPONENT, CSS_HUE)}\\s*$`, "u");

/** A parsed authored colour as plain data, its channels not yet clamped. */
interface ParsedColor {
  readonly space: ColorSpace;
  readonly coords: [number, number, number];
  readonly alpha: number;
}
type ColorSpace = "srgb" | "hsl" | "hwb" | "lab" | "lch" | "oklab" | "oklch";

/** What a channel's percentages span: 0% to 100%, or, below 0, -100% to 100%. */
type Span = readonly [low: number, high: number];
const WHOLE: Span = [0, 1];
const HUNDRED: Span = [0, 100];
/** A hue takes no percentage. */
const HUE: Span = [0, 360];

interface ColorFunction {
  readonly space: ColorSpace;
  readonly grammar: RegExp;
  readonly spans: readonly [Span, Span, Span];
}
const RGB: ColorFunction = { space: "srgb", grammar: RGB_CHANNELS, spans: [WHOLE, WHOLE, WHOLE] };
const HSL: ColorFunction = { space: "hsl", grammar: HSL_CHANNELS, spans: [HUE, HUNDRED, HUNDRED] };
const FUNCTIONS: ReadonlyMap<string, ColorFunction> = new Map([
  ["rgb", RGB],
  ["rgba", RGB],
  ["hsl", HSL],
  ["hsla", HSL],
  ["hwb", { space: "hwb", grammar: HWB_CHANNELS, spans: [HUE, HUNDRED, HUNDRED] }],
  ["lab", { space: "lab", grammar: LAB_CHANNELS, spans: [HUNDRED, [-125, 125], [-125, 125]] }],
  ["lch", { space: "lch", grammar: LCH_CHANNELS, spans: [HUNDRED, [0, 150], HUE] }],
  ["oklab", { space: "oklab", grammar: LAB_CHANNELS, spans: [WHOLE, [-0.4, 0.4], [-0.4, 0.4]] }],
  ["oklch", { space: "oklch", grammar: LCH_CHANNELS, spans: [WHOLE, [0, 0.4], HUE] }],
]);
const COMPONENTS = /none|([+-]?[\d.]+(?:e[+-]?\d+)?)([%a-z]*)/gu;

/** The colour `name(channels)`, or null outside the CSS grammar. `none` is 0, as conversions take it. */
function functionColor(name: string, channels: string): ParsedColor | null {
  const read = FUNCTIONS.get(name);
  if (read === undefined || !read.grammar.test(channels)) return null;
  // The arithmetic is colorjs.io 0.7.1's, in its order: a percentage is its number times 0.01.
  const [first, second, third, alpha = 1] = Array.from(
    channels.matchAll(COMPONENTS),
    ([, digits, unit = ""], index) => {
      if (digits === undefined) return 0;
      const number = Number(digits);
      if (unit === "%") {
        const part = number * 0.01;
        const [low, high] = read.spans[index] ?? WHOLE;
        return low < 0 ? low + (high - low) * ((part + 1) / 2) : high * part;
      }
      if (unit !== "") return number * DEGREES.get(unit)!;
      return read.space === "srgb" && index < 3 ? number / 255 : number;
    },
  );
  return {
    space: read.space,
    coords: [first!, second!, third!],
    alpha: Math.max(0, Math.min(1, alpha)),
  };
}

/** The colour of a hex text with 3, 4, 6 or 8 digits, or null. */
function hexColor(text: string): ParsedColor | null {
  if (!/^#(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/u.test(text)) return null;
  const digits = text.length > 5 ? text.slice(1) : text.slice(1).replace(/./gu, "$&$&");
  const channel = (index: number) => Number.parseInt(digits.slice(index, index + 2), 16) / 255;
  return {
    space: "srgb",
    coords: [channel(0), channel(2), channel(4)],
    alpha: digits.length === 8 ? channel(6) : 1,
  };
}

function clampInputChannels(color: ParsedColor): void {
  const clamp = (index: 0 | 1 | 2, upper: number) => {
    color.coords[index] = Math.min(upper, Math.max(0, color.coords[index]));
  };
  switch (color.space) {
    case "srgb":
      clamp(0, 1);
      clamp(1, 1);
      clamp(2, 1);
      break;
    case "hsl":
    case "hwb":
      clamp(1, 100);
      clamp(2, 100);
      break;
    case "lab":
    case "lch":
      clamp(0, 100);
      if (color.space === "lch") clamp(1, Infinity);
      break;
    case "oklab":
    case "oklch":
      clamp(0, 1);
      if (color.space === "oklch") clamp(1, Infinity);
      break;
  }
}

/** A concrete CSS colour on one line, also one that is not opaque; no host variables, relative colours or executable CSS. */
function parseColor(value: unknown): ParsedColor | null {
  if (typeof value !== "string") return null;
  const source = value.trim().toLowerCase();
  const functional = /^([a-z]+)\(([^()\n\r\u2028\u2029]*)\)$/u.exec(source);
  const color =
    functional === null
      ? hexColor(NAMED_COLORS.get(source) ?? source)
      : functionColor(functional[1]!, functional[2]!);
  return color !== null && color.coords.every((coordinate) => Number.isFinite(coordinate))
    ? color
    : null;
}

/** Whether `value` is a CSS colour that `normalizeColor` rejects because it is not opaque, as `transparent` is. */
function isSeeThroughColor(value: unknown): boolean {
  const parsed = parseColor(value);
  return parsed !== null && parsed.alpha !== 1;
}

/**
 * Why a message's colour option `name` cannot take `value`, which `normalizeColor` rejects and `shown` names: the
 * compile check's sentence and the start of the run's warning (#423).
 */
export function messageColorProblem(name: string, value: unknown, shown: string): string {
  return isSeeThroughColor(value)
    ? `A message's ${name} must be opaque, not ${shown}, which is see-through. Use an opaque colour, such as "#336699".`
    : `A message's ${name} must be a CSS colour, such as "#336699", not ${shown}.`;
}

/** Why the markup colour tag `written` (quoted), `[name=color]`, names no colour `normalizeColor` takes (#423). */
export function markupColorProblem(written: string, name: string, color: string): string {
  const example = `'[${name}=#336699]'`;
  return isSeeThroughColor(color)
    ? `${written} names a see-through colour, but a colour in markup must be opaque. Use an opaque colour, as in ${example}.`
    : `${written} does not name a CSS colour. Use a CSS colour, as in ${example}.`;
}

/**
 * A concrete opaque CSS colour as its OKLCH text, else null. The text is the same in every JavaScript engine for numbers
 * of at most 20 significant digits (an engine may read a longer one either way): only operations ECMAScript specifies
 * exactly convert it, by colorjs.io 0.7.1's formulas in its order, and `formatNumber` prints it.
 */
export function normalizeColor(value: unknown): string | null {
  const coordinates = opaqueOklch(value);
  if (coordinates === null) return null;
  const [lightness, chroma, hue] = coordinates;
  return `oklch(${formatNumber(lightness)} ${formatNumber(chroma)} ${formatNumber(hue)})`;
}

type Coordinates = readonly [number, number, number];
type Matrix = readonly [Coordinates, Coordinates, Coordinates];

/**
 * The colours converted last, by their text, so that a speaker's or a tag's colour that comes back is not worked out
 * again. It is a cache of a pure function, not part of any state.
 */
const converted = new Map<string, Coordinates>();
const MAX_CONVERTED = 64;

/** The OKLCH coordinates of the opaque colour `value`, or null for anything else. */
function opaqueOklch(value: unknown): Coordinates | null {
  if (typeof value !== "string") return null;
  const kept = converted.get(value);
  if (kept !== undefined) return kept;
  const parsed = parseColor(value);
  if (parsed === null || parsed.alpha !== 1) return null;
  clampInputChannels(parsed);
  const coordinates = toOklch(parsed.space, parsed.coords);
  if (coordinates === null || !coordinates.every((coordinate) => Number.isFinite(coordinate)))
    return null;
  converted.set(value, coordinates);
  if (converted.size > MAX_CONVERTED) converted.delete(converted.keys().next().value!);
  return coordinates;
}

// colorjs.io 0.7.1's matrices (`spaces/srgb-linear.js`, `adapt.js`, `spaces/oklab.js`) and white point (`adapt.js`).
const LINEAR_SRGB_TO_XYZ: Matrix = [
  [0.41239079926595934, 0.357584339383878, 0.1804807884018343],
  [0.21263900587151027, 0.715168678767756, 0.07219231536073371],
  [0.01933081871559182, 0.11919477979462598, 0.9505321522496607],
];
const D50_TO_D65: Matrix = [
  [0.955473421488075, -0.02309845494876471, 0.06325924320057072],
  [-0.0283697093338637, 1.0099953980813041, 0.021041441191917323],
  [0.012314014864481998, -0.020507649298898964, 1.330365926242124],
];
const XYZ_TO_LMS: Matrix = [
  [0.819022437996703, 0.3619062600528904, -0.1288737815209879],
  [0.0329836539323885, 0.9292868615863434, 0.0361446663506424],
  [0.0481771893596242, 0.2642395317527308, 0.6335478284694309],
];
const LMS_TO_OKLAB: Matrix = [
  [0.210454268309314, 0.7936177747023054, -0.0040720430116193],
  [1.9779985324311684, -2.42859224204858, 0.450593709617411],
  [0.0259040424655478, 0.7827717124575296, -0.8086757549230774],
];
const D50_WHITE: Coordinates = [0.3457 / 0.3585, 1, (1 - 0.3457 - 0.3585) / 0.3585];
const LAB_EPSILON_CUBE_ROOT = 24 / 116;
const LAB_KAPPA = 24389 / 27;
/** colorjs.io's achromatic bound for OKLCH: a 100,000th of OKLab's `a` reference range. */
const ACHROMATIC = (0.4 - -0.4) / 100000;

// The colour path's only calls into `deterministic-math.ts`. Each passes on finite arguments alone, so no non-finite
// value reaches that module's float storage, where a NaN's bits are the engine's choice; a NaN result makes the colour
// not finite, which `normalizeColor` rejects, as an overflowing conversion always was.
function finiteCubeRoot(x: number): number {
  if (!Number.isFinite(x)) return Number.NaN;
  return cubeRoot(x);
}

function finiteAtan2(y: number, x: number): number {
  if (!Number.isFinite(y) || !Number.isFinite(x)) return Number.NaN;
  return atan2Degrees(y, x);
}

function finiteCos(degrees: number): number {
  if (!Number.isFinite(degrees)) return Number.NaN;
  return cosDegrees(degrees);
}

function finiteSin(degrees: number): number {
  if (!Number.isFinite(degrees)) return Number.NaN;
  return sinDegrees(degrees);
}

/** The OKLCH coordinates of a parsed colour, or null where its conversion overflows. */
function toOklch(space: ColorSpace, coords: Coordinates): Coordinates | null {
  switch (space) {
    case "oklch":
      return coords;
    case "oklab":
      return oklabToOklch(coords);
    case "srgb":
      return xyzToOklch(srgbToXyz(coords));
    case "hsl":
      return xyzToOklch(srgbToXyz(hslToSrgb(coords)));
    case "hwb":
      return xyzToOklch(srgbToXyz(hsvToSrgb(hwbToHsv(coords))));
    case "lab":
      return xyzToOklch(labToXyz(coords));
    case "lch": {
      const lab = lchToLab(coords);
      return lab === null ? null : xyzToOklch(labToXyz(lab));
    }
  }
}

function multiply(vector: Coordinates, matrix: Matrix): Coordinates {
  const dot = (row: Coordinates) => vector[0] * row[0] + vector[1] * row[1] + vector[2] * row[2];
  return [dot(matrix[0]), dot(matrix[1]), dot(matrix[2])];
}

/** `base` (positive) to the power `exponent` (not 0); infinite when too large, as Math.pow gives. */
function power(base: number, exponent: number): number {
  return base === 1 ? 1 : (positivePower(base, exponent) ?? Infinity);
}

function srgbToXyz(rgb: Coordinates): Coordinates {
  const linear = (value: number) => {
    const sign = value < 0 ? -1 : 1;
    const magnitude = value * sign;
    return magnitude <= 0.04045 ? value / 12.92 : sign * power((magnitude + 0.055) / 1.055, 2.4);
  };
  return multiply([linear(rgb[0]), linear(rgb[1]), linear(rgb[2])], LINEAR_SRGB_TO_XYZ);
}

function hslToSrgb([hue, saturation, lightness]: Coordinates): Coordinates {
  let h = hue % 360;
  if (h < 0) h += 360;
  const s = saturation / 100;
  const l = lightness / 100;
  const channel = (n: number) => {
    const k = (n + h / 30) % 12;
    const a = s * Math.min(l, 1 - l);
    return l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
  };
  return [channel(0), channel(8), channel(4)];
}

function hwbToHsv([hue, whiteness, blackness]: Coordinates): Coordinates {
  const w = whiteness / 100;
  const b = blackness / 100;
  const sum = w + b;
  if (sum >= 1) return [hue, 0, (w / sum) * 100];
  const v = 1 - b;
  const s = v === 0 ? 0 : 1 - w / v;
  return [hue, s * 100, v * 100];
}

function hsvToSrgb([hue, saturation, value]: Coordinates): Coordinates {
  let h = hue % 360;
  if (h < 0) h += 360;
  const s = saturation / 100;
  const v = value / 100;
  const channel = (n: number) => {
    const k = (n + h / 60) % 6;
    return v - v * s * Math.max(0, Math.min(k, 4 - k, 1));
  };
  return [channel(5), channel(3), channel(1)];
}

function labToXyz([lightness, a, b]: Coordinates): Coordinates {
  const f1 = (lightness + 16) / 116;
  const f0 = a / 500 + f1;
  const f2 = f1 - b / 200;
  const xyz: Coordinates = [
    f0 > LAB_EPSILON_CUBE_ROOT ? power(f0, 3) : (116 * f0 - 16) / LAB_KAPPA,
    lightness > 8 ? power((lightness + 16) / 116, 3) : lightness / LAB_KAPPA,
    f2 > LAB_EPSILON_CUBE_ROOT ? power(f2, 3) : (116 * f2 - 16) / LAB_KAPPA,
  ];
  return multiply(
    [xyz[0] * D50_WHITE[0], xyz[1] * D50_WHITE[1], xyz[2] * D50_WHITE[2]],
    D50_TO_D65,
  );
}

/**
 * LCH to Lab in degrees, or null where colorjs.io's conversion overflows: it turns the hue into radians first, and a
 * hue whose radians are not finite gave no colour, which stays so.
 */
function lchToLab([lightness, chroma, hue]: Coordinates): Coordinates | null {
  if (!Number.isFinite((hue * Math.PI) / 180)) return null;
  const c = chroma < 0 ? 0 : chroma;
  return [lightness, c * finiteCos(hue), c * finiteSin(hue)];
}

function xyzToOklch(xyz: Coordinates): Coordinates {
  const lms = multiply(xyz, XYZ_TO_LMS);
  return oklabToOklch(
    multiply(
      [finiteCubeRoot(lms[0]), finiteCubeRoot(lms[1]), finiteCubeRoot(lms[2])],
      LMS_TO_OKLAB,
    ),
  );
}

function oklabToOklch([lightness, a, b]: Coordinates): Coordinates {
  if (Math.abs(a) < ACHROMATIC && Math.abs(b) < ACHROMATIC) return [lightness, 0, 0];
  const degrees = finiteAtan2(b, a);
  return [lightness, Math.sqrt(a * a + b * b), ((degrees % 360) + 360) % 360];
}

/** A normalized colour is always opaque: its form has no opacity. */
export function isNormalizedColor(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const match = NORMALIZED_COLOR.exec(value);
  return match !== null && match.slice(1).every((text) => Number.isFinite(Number(text)));
}
