/** How a message names kinds. */
import type { Allowed } from "../allowed.js";
import {
  type Kinds,
  type KindTable,
  PLAIN_SIDES,
  type PlainSide,
  SHAPES,
  type Shape,
} from "../kinds.js";

const WORDS: Readonly<Record<PlainSide, string>> = {
  null: "null",
  boolean: "true or false (boolean)",
  integer: "a whole number (integer)",
  fraction: "a number with decimals (number)",
  calculated: "a number that may have decimals (number)",
  string: "text (string)",
  duration: "a duration",
  calendarDuration: "a duration in months or years",
  angle: "an angle",
  date: "a date",
  time: "a time",
  datetime: "a date with a time",
  absoluteDateTime: "a date with a time and a time zone",
  script: "a script",
  regex: "a regex",
  range: "a range",
  object: "an object",
  speaker: "a speaker",
  timer: "a timer",
  media: "a sound or a video",
  camera: "a camera",
  permanentButton: "a permanent button",
  messageHandle: "a message on the screen",
  unknown: "a value that nobody knows",
  outside: "a value from outside the script",
};
const SHAPE_WORDS: Readonly<Record<Shape, string>> = {
  list: "a list",
  set: "a set",
  dict: "a dict",
};

/** `a, b or c`. */
export const either = (all: readonly string[]): string => {
  const last = all.at(-1) ?? "";
  return all.length < 2 ? last : `${all.slice(0, -1).join(", ")} or ${last}`;
};
/** A number is told once, as wide as it is. */
const plainWords = (sides: readonly PlainSide[]): readonly string[] => {
  const isNumber =
    sides.includes("integer") && sides.some((side) => side === "fraction" || side === "calculated");
  const left = isNumber
    ? sides.filter((side) => side !== "fraction" && side !== "calculated")
    : sides;
  return left.map((side) => (isNumber && side === "integer" ? "a number" : WORDS[side]));
};
// DEPTH: the nesting of a kind, which `DEEPEST` bounds.
export function words(kinds: Kinds): string {
  const collections = kinds.collections.map(({ shape, items }) =>
    items.isEmpty ? `an empty ${shape}` : `${SHAPE_WORDS[shape]} of ${words(items)}`,
  );
  return either([...plainWords(kinds.plain), ...collections]);
}
/** What a place takes. */
export function wordsOf(allowed: Allowed, table: KindTable): string {
  const shapes = SHAPES.filter((shape) =>
    table
      .of("unknown")
      .in(shape)
      .collections.every((each) => allowed.takes(each)),
  );
  const plain = PLAIN_SIDES.filter(
    (side) => allowed.takes(side) && WORDS[side] !== WORDS.unknown && side !== "outside",
  );
  return either([...plainWords(plain), ...shapes.map((shape) => SHAPE_WORDS[shape])]);
}
