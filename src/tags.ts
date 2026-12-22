import type { Expression } from "./ast.js";
import { staticText } from "./expression-children.js";

/** A tag of a script or an image (ADR 0023): a canonical name and an optional number. */
export interface Tag {
  readonly name: string;
  /** The tag's number, as in `punishment: 4`; `null` for a plain tag. */
  readonly value: number | null;
}

const TAG_NAME = /^[a-z0-9-]+$/u;

/**
 * The canonical form of a written tag name: surrounding whitespace removed and ASCII letters lowercased, as in
 * `" Punishment"` → `punishment`. Returns `null` when the result is empty or has a character other than a lowercase
 * ASCII letter, a digit, or a hyphen.
 */
export function normalizeTagName(text: string): string | null {
  const name = text.trim().replace(/[A-Z]/gu, (letter) => letter.toLowerCase());
  return TAG_NAME.test(name) ? name : null;
}

/** A finite number in a V30 decimal or scientific form with an optional sign, such as `4`, `-1.5`, or `2e3`. */
const TAG_NUMBER = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/u;

/**
 * Reads a tag written as text, as in an image keyword or a captured photo's tags: `"bedroom"` or `"punishment: 4"`,
 * with any spaces around the `:`. Returns `null` when the name is not a tag name or the number is not a finite number.
 */
export function readTagText(text: string): Tag | null {
  const colon = text.indexOf(":");
  const name = normalizeTagName(colon === -1 ? text : text.slice(0, colon));
  if (name === null) return null;
  if (colon === -1) return { name, value: null };
  const written = text.slice(colon + 1).trim();
  const value = Number(written);
  return TAG_NUMBER.test(written) && Number.isFinite(value) ? { name, value } : null;
}

/** Whether a value is a list of tags in canonical form: each name canonical, once, in name order, with a finite number or `null`. */
export function isCanonicalTagList(value: unknown): value is readonly Tag[] {
  if (!Array.isArray(value)) return false;
  let previous: string | null = null;
  const tags: readonly unknown[] = value;
  for (const tag of tags) {
    if (
      typeof tag !== "object" ||
      tag === null ||
      Object.keys(tag).length !== 2 ||
      !("name" in tag) ||
      !("value" in tag) ||
      typeof tag.name !== "string" ||
      normalizeTagName(tag.name) !== tag.name ||
      (previous !== null && !(previous < tag.name)) ||
      !(tag.value === null || (typeof tag.value === "number" && Number.isFinite(tag.value)))
    )
      return false;
    previous = tag.name;
  }
  return true;
}

/** The code of a tag given two different numbers: in a file header, an image's keywords, or `takePhoto(tags: [...])`. */
export const CONFLICTING_TAG_CODE = "TST004";

/**
 * The message for `tag`, which `addTag` found with a number other than that of `kept`, the tag it keeps. An image's
 * keywords name the image, which has no source line to point at.
 */
export function conflictingTagMessage(kept: Tag, tag: Tag, image?: string): string {
  const of = image === undefined ? "" : ` of the image '${image}'`;
  return `The tag '${tag.name}'${of} has two different numbers, ${kept.value} and ${tag.value}. Keep one, such as '${tag.name}: ${kept.value}'.`;
}

/** The message for a text of `takePhoto(tags: [...])` that is not a tag (`TST005`, and `TSR083` at runtime). */
export function notATagMessage(text: string): string {
  return `'${text}' is not a tag: use lowercase letters a–z, digits, and hyphens, with an optional number, such as "punishment: 4".`;
}

/**
 * Adds `tag` to `tags`, keyed by name. A repeated name is merged: a number wins over its absence. Two different numbers
 * for one name conflict and leave the first.
 */
export function addTag(tags: Map<string, Tag>, tag: Tag): "added" | "repeated" | "conflict" {
  const existing = tags.get(tag.name);
  if (existing === undefined) {
    tags.set(tag.name, tag);
    return "added";
  }
  if (existing.value !== null && tag.value !== null && existing.value !== tag.value) {
    return "conflict";
  }
  if (existing.value === null && tag.value !== null) tags.set(tag.name, tag);
  return "repeated";
}

/**
 * The problems of the texts of a list written in place for `takePhoto(tags: [...])` (V30 §41 "Image tags"), each element
 * written as text without interpolation: one that is no tag (`TST005`), and one that gives a tag a second number
 * (`TST004`), in the list's order.
 */
export function writtenTagProblems(
  elements: readonly Expression[],
): {
  readonly element: Expression;
  readonly code: "TST004" | "TST005";
  readonly message: string;
}[] {
  const seen = new Map<string, Tag>();
  const problems: { element: Expression; code: "TST004" | "TST005"; message: string }[] = [];
  for (const element of elements) {
    // A written tag is a string literal, not one in parentheses.
    const text = element.kind === "stringLiteral" ? staticText(element) : undefined;
    if (text === undefined) continue;
    const tag = readTagText(text);
    if (tag === null) problems.push({ element, code: "TST005", message: notATagMessage(text) });
    else if (addTag(seen, tag) === "conflict")
      problems.push({
        element,
        code: CONFLICTING_TAG_CODE,
        message: conflictingTagMessage(seen.get(tag.name)!, tag),
      });
  }
  return problems;
}
