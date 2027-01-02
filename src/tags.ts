import { isLastingId, lastingIdOf, TAG_ID_FORM_MESSAGE } from "./lasting-id.js";
import type { SourceSpan } from "./source.js";

/** A tag as a script or a picture names it: by its canonical name, and by its lasting ID where it is written. */
export interface NamedTag {
  readonly name: string;
  /** The ID that says which tag it is, also after a rename (ADR 0040 §3). */
  readonly lastingId?: string;
}

/** A tag of a script or an image (ADR 0023), with an optional number. */
export interface Tag extends NamedTag {
  /** The tag's number, as in `punishment: 4`; `null` for a plain tag. */
  readonly value: number | null;
}

/** A tag where a file writes it, its ID as it stands there, right or not (`writtenTagName`). */
export interface WrittenTag extends NamedTag {
  readonly span: SourceSpan;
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

/**
 * The name written in `text`, as in `Bedroom` or `bedroom~q4r8s`, with what stands behind the `~` as its ID, right or
 * not (`isLastingId`): for what reports a wrong one. `null` where the name itself is none.
 */
export function writtenTagName(text: string): NamedTag | null {
  const written = text.trim();
  const mark = written.indexOf("~");
  if (mark === -1) {
    const name = normalizeTagName(written);
    return name === null ? null : { name };
  }
  const before = written.slice(0, mark);
  const name = before.trimEnd() === before ? normalizeTagName(before) : null;
  return name === null ? null : { name, lastingId: written.slice(mark + 1) };
}

/** The name written in `text`, with its lasting ID where it has one; `null` where either is wrong. */
export function readTagName(text: string): NamedTag | null {
  const tag = writtenTagName(text);
  return tag?.lastingId === undefined || isLastingId(tag.lastingId) ? tag : null;
}

/** A tag's name as a script writes it, with its ID. */
export function tagNameText({ name, lastingId }: NamedTag): string {
  return lastingId === undefined ? name : `${name}~${lastingId}`;
}

/** A finite number in a V30 decimal or scientific form with an optional sign, such as `4`, `-1.5`, or `2e3`. */
const TAG_NUMBER = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/u;

/**
 * Reads a tag written as text, as in an image keyword or a captured photo's tags: `"bedroom"` or `"punishment: 4"`,
 * with any spaces around the `:`. Returns `null` when the name or its ID is wrong or the number is not a finite number.
 */
export function readTagText(text: string): Tag | null {
  const colon = text.indexOf(":");
  const named = readTagName(colon === -1 ? text : text.slice(0, colon));
  if (named === null) return null;
  if (colon === -1) return { ...named, value: null };
  const written = text.slice(colon + 1).trim();
  const value = Number(written);
  return TAG_NUMBER.test(written) && Number.isFinite(value) ? { ...named, value } : null;
}

/** Whether a value is a tag in canonical form: a canonical name, a lasting ID or none, and a finite number or `null`. */
export function isCanonicalTag(tag: unknown): tag is Tag {
  return (
    typeof tag === "object" &&
    tag !== null &&
    "name" in tag &&
    "value" in tag &&
    Object.keys(tag).length === ("lastingId" in tag ? 3 : 2) &&
    typeof tag.name === "string" &&
    normalizeTagName(tag.name) === tag.name &&
    (!("lastingId" in tag) || isLastingId(tag.lastingId)) &&
    (tag.value === null || (typeof tag.value === "number" && Number.isFinite(tag.value)))
  );
}

/** Whether a value is a list of tags in canonical form, each name once, in name order. */
export function isCanonicalTagList(value: unknown): value is readonly Tag[] {
  if (!Array.isArray(value)) return false;
  let previous: string | null = null;
  const tags: readonly unknown[] = value;
  for (const tag of tags) {
    if (!isCanonicalTag(tag) || (previous !== null && !(previous < tag.name))) return false;
    previous = tag.name;
  }
  return true;
}

/** The code of a tag given two different numbers: in a file header, an image's keywords, or `takePhoto(tags: [...])`. */
export const CONFLICTING_TAG_CODE = "TST004";

/**
 * The message for `tag`, which `TagSet.add` found with a number other than that of `kept`, the tag it keeps. An image's
 * keywords name the image, which has no source line to point at.
 */
export function conflictingTagMessage(kept: Tag, tag: Tag, image?: string): string {
  const of = image === undefined ? "" : ` of the image '${image}'`;
  return `The tag '${tag.name}'${of} has two different numbers, ${kept.value} and ${tag.value}. Keep one, such as '${tag.name}: ${kept.value}'.`;
}

/** What is wrong with the ID in a text that is not a tag, else `message`, which judges its name and number. */
export function notATagReason(text: string, message: string): string {
  const colon = text.indexOf(":");
  const tag = writtenTagName(colon === -1 ? text : text.slice(0, colon));
  return tag?.lastingId === undefined || isLastingId(tag.lastingId)
    ? message
    : `'${text}' is not a tag. ${TAG_ID_FORM_MESSAGE}`;
}

/** The message for a text of `takePhoto(tags: [...])` that is not a tag (`TST005`, and `TSR083` at runtime). */
export function notATagMessage(text: string): string {
  return notATagReason(
    text,
    `'${text}' is not a tag: use lowercase letters a–z, digits, and hyphens, with an optional number, such as "punishment: 4".`,
  );
}

/**
 * The tags of one script or picture, each once. Here alone it is decided when two tags are the same (ADR 0040): by
 * their IDs where both have one, else by their names.
 */
export class TagSet {
  readonly #byName = new Map<string, Tag>();
  readonly #byId = new Map<string, Tag>();

  /** The tag here that is the same as `asked`. */
  public find({ name, lastingId }: NamedTag): Tag | undefined {
    const own = lastingId === undefined ? undefined : this.#byId.get(lastingId);
    if (own !== undefined) return own;
    const named = this.#byName.get(name);
    return lastingId === undefined || named?.lastingId === undefined ? named : undefined;
  }

  /**
   * Adds `tag`. One that is here already is merged with it: an ID and a number win over none. Two different numbers
   * conflict and leave the first, and so does a tag of the same name with another ID (`"otherId"`).
   */
  public add(tag: Tag): "added" | "repeated" | "conflict" | "otherId" {
    const kept = this.find(tag);
    if (kept === undefined) {
      if (this.#byName.has(tag.name)) return "otherId";
      this.#keep(tag);
      return "added";
    }
    if (kept.value !== null && tag.value !== null && kept.value !== tag.value) return "conflict";
    const lastingId = lastingIdOf(kept.lastingId === undefined ? tag : kept);
    this.#keep({ name: kept.name, ...lastingId, value: kept.value ?? tag.value });
    return "repeated";
  }

  /** The tags, in the order in which they came. */
  public list(): readonly Tag[] {
    return [...this.#byName.values()];
  }

  #keep(tag: Tag): void {
    this.#byName.set(tag.name, tag);
    if (tag.lastingId !== undefined) this.#byId.set(tag.lastingId, tag);
  }
}

/** A problem of the text at `position` of a tag list. */
interface TagProblem {
  readonly position: number;
  readonly code: "TST004" | "TST005";
  readonly message: string;
}

/**
 * The problems of the texts of `takePhoto(tags: ...)` (V30 §41 "Image tags"), `undefined` one that is not known: one
 * that is no tag (`TST005`), and one that gives a tag a second number (`TST004`), in the list's order.
 */
export function tagProblems(texts: readonly (string | undefined)[]): readonly TagProblem[] {
  const seen = new TagSet();
  return texts.flatMap((text, position): TagProblem[] => {
    if (text === undefined) return [];
    const tag = readTagText(text);
    if (tag === null) return [{ position, code: "TST005", message: notATagMessage(text) }];
    if (seen.add(tag) === "conflict")
      return [
        {
          position,
          code: CONFLICTING_TAG_CODE,
          message: conflictingTagMessage(seen.find(tag)!, tag),
        },
      ];
    return [];
  });
}
