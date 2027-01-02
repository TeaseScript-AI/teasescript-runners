import { isLastingId, LASTING_ID_LENGTH, tagIdFormMessage } from "./lasting-id.js";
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

/** Whether the signs behind the `~` of a written tag are no lasting ID. */
export function hasWrongId<Named extends NamedTag>(
  tag: Named,
): tag is Named & { readonly lastingId: string } {
  return tag.lastingId !== undefined && !isLastingId(tag.lastingId);
}

/** The name written in `text`, with its lasting ID where it has one; `null` where either is wrong. */
export function readTagName(text: string): NamedTag | null {
  const tag = writtenTagName(text);
  return tag === null || hasWrongId(tag) ? null : tag;
}

/**
 * The text that `parts` make with as few `0` as a tag name needs put in where a part is not known (`null`). It is a tag
 * name if any texts there make one: they can only help an empty name and an ID that is too short, and `0` fits in both.
 */
export function completedTagName(parts: readonly (string | null)[]): string {
  const gaps: number[] = [];
  let text = "";
  for (const part of parts)
    if (part === null) gaps.push(text.length);
    else text += part;
  const mark = text.indexOf("~");
  if (mark === -1) return text.trim() === "" && gaps.length > 0 ? "0" : text;
  const name = text.slice(0, mark);
  // (an ID begins behind the `~` at once, and a name ends before it at once)
  const start = name.trim() === "" && gaps.includes(mark) ? `${name}0` : name;
  const end = text.trimEnd().length;
  const gap = gaps.find((at) => at > mark && at <= end);
  if (gap === undefined) return start + text.slice(mark);
  const missing = Math.max(0, LASTING_ID_LENGTH - (end - mark - 1));
  return `${start}${text.slice(mark, gap)}${"0".repeat(missing)}${text.slice(gap)}`;
}

/** A tag's name as a script writes it, with its ID. */
export function tagNameText({ name, lastingId }: NamedTag): string {
  return lastingId === undefined ? name : `${name}~${lastingId}`;
}

/** A finite number in a V30 decimal or scientific form with an optional sign, such as `4`, `-1.5`, or `2e3`. */
const TAG_NUMBER = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/u;

/** What stands before the `:` of a tag written as text: its name, with its ID. */
function nameTextOf(text: string): string {
  const colon = text.indexOf(":");
  return colon === -1 ? text : text.slice(0, colon);
}

/** The finite number behind the `:` of a tag written as text, its name right or not; `null` without one. */
export function tagNumberIn(text: string): number | null {
  const colon = text.indexOf(":");
  const written = text.slice(colon + 1).trim();
  const value = Number(written);
  return colon !== -1 && TAG_NUMBER.test(written) && Number.isFinite(value) ? value : null;
}

/**
 * Reads a tag written as text, as in an image keyword or a captured photo's tags: `"bedroom"` or `"punishment: 4"`,
 * with any spaces around the `:`. Returns `null` when the name or its ID is wrong or the number is not a finite number.
 */
export function readTagText(text: string): Tag | null {
  const named = readTagName(nameTextOf(text));
  const value = tagNumberIn(text);
  return named === null || (value === null && text.includes(":")) ? null : { ...named, value };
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

/** The message for a conflict that `collectTags` found; an image's keywords name the image, which has no source line. */
export function conflictingTagMessage({ tag, kept }: TagConflict<Tag>, image?: string): string {
  const of = image === undefined ? "" : ` of the image '${image}'`;
  return `The tag '${tag.name}'${of} has two different numbers, ${kept.value} and ${tag.value}. Keep one, such as '${tagNameText(kept)}: ${kept.value}'.`;
}

/** The name alone of a tag written as text, without its ID and number, where it is no tag name; else `null`. */
export function wrongNameIn(text: string): string | null {
  const [name = ""] = text.split(/[~:]/u, 1);
  return name.trim() === "" || normalizeTagName(name) !== null ? null : name.trim();
}

/** The signs behind the `~` of a tag written as text, where its name is right and they are no lasting ID. */
export function wrongIdIn(text: string): string | undefined {
  const tag = writtenTagName(nameTextOf(text));
  return tag !== null && hasWrongId(tag) ? tag.lastingId : undefined;
}

/** What is wrong with the ID in a text that is not a tag, else `message`, which judges its name and number. */
export function notATagReason(text: string, message: string): string {
  const id = wrongIdIn(text);
  return id === undefined ? message : `'${text}' is not a tag. ${tagIdFormMessage([id])}`;
}

/** What one name with two lasting IDs says, `other` being the second tag in the words of a message (ADR 0040). */
export function twoIdsMessage(tag: NamedTag, other: string): string {
  return `'${tagNameText(tag)}' and ${other} are two tags with one name. If they are one tag, write the same ID at both. If not, give one of them another name.`;
}

/** The message for a text of `takePhoto(tags: [...])` that is not a tag (`TST005`, and `TSR083` at runtime). */
function notATagMessage(text: string): string {
  return notATagReason(
    text,
    `'${text}' is not a tag: use lowercase letters a–z, digits, and hyphens, with an optional number, such as "punishment: 4".`,
  );
}

/** A tag with another number than an earlier one of its list gives it: as it is written, and as it would be right. */
interface TagConflict<Written extends Tag> {
  readonly tag: Written;
  readonly kept: Tag;
}

/** What a list of tags gives. */
interface CollectedTags<Written extends Tag> {
  /**
   * Each written name once, so that a tag with two names is found by both, with the tag's number and lasting ID. A name
   * in `twoIds` has no ID here.
   */
  readonly tags: readonly Tag[];
  readonly conflicts: readonly TagConflict<Written>[];
  /** Each tag with another ID than `first`, the first one of its name that has an ID: an error wherever it stands. */
  readonly twoIds: readonly { readonly tag: Written; readonly first: Written }[];
}

/**
 * The tags of one script, picture or photo, from all that its list gives, in whatever order. An ID says which tag it
 * is. A name without one goes with the only ID that the list has for that name, and else stands for itself.
 */
export function collectTags<Written extends Tag>(
  written: readonly Written[],
): CollectedTags<Written> {
  const marked = new Map<string, Written>();
  const twoIds: { tag: Written; first: Written }[] = [];
  for (const tag of written) {
    if (tag.lastingId === undefined) continue;
    const first = marked.get(tag.name);
    if (first === undefined) marked.set(tag.name, tag);
    else if (first.lastingId !== tag.lastingId) twoIds.push({ tag, first });
  }
  // From here on it has the names with one ID alone.
  for (const { tag } of twoIds) marked.delete(tag.name);
  const identified = ({ name, lastingId = marked.get(name)?.lastingId }: NamedTag): NamedTag =>
    lastingId === undefined ? { name } : { name, lastingId };
  // (no name has a `~`)
  const key = (tag: NamedTag) => {
    const { name, lastingId } = identified(tag);
    return lastingId === undefined ? name : `~${lastingId}`;
  };
  const numbers = new Map<string, number>();
  const conflicts: TagConflict<Written>[] = [];
  for (const tag of written) {
    if (tag.value === null) continue;
    const value = numbers.get(key(tag));
    if (value === undefined) numbers.set(key(tag), tag.value);
    else if (value !== tag.value) conflicts.push({ tag, kept: { ...identified(tag), value } });
  }
  const tags = [...new Set(written.map(({ name }) => name))].map((name) => ({
    ...identified({ name }),
    value: numbers.get(key({ name })) ?? null,
  }));
  return { tags, conflicts, twoIds };
}

/** What a query finds a candidate's collected tags by. */
export class TagLookup {
  readonly #byName = new Map<string, Tag>();
  // (only where a tag has an ID: a package can have many thousands of pictures)
  #byId: Map<string, Tag> | undefined;

  public constructor(tags: readonly Tag[]) {
    for (const tag of tags) {
      this.#byName.set(tag.name, tag);
      if (tag.lastingId !== undefined) (this.#byId ??= new Map()).set(tag.lastingId, tag);
    }
  }

  /**
   * The tag that is the same as `asked` (ADR 0040): by their IDs where both have one, else by their names. Where one tag
   * has the ID and another only the name, the ID goes first.
   */
  public find({ name, lastingId }: NamedTag): Tag | undefined {
    const named = this.#byName.get(name);
    if (lastingId === undefined) return named;
    return this.#byId?.get(lastingId) ?? (named?.lastingId === undefined ? named : undefined);
  }
}

/** A problem of the text at `position` of a tag list; `twoIds` has the two tags where it is two IDs for one name. */
interface TagProblem {
  readonly position: number;
  readonly twoIds?: readonly NamedTag[];
  readonly code: "TST004" | "TST005";
  readonly message: string;
}

/**
 * The tags of `takePhoto(tags: ...)` (V30 §41 "Image tags") from its texts, and the problems of these: first, in the
 * list's order, each that is no tag (`TST005`) or gives a tag a second number (`TST004`), then each that gives a name a
 * second ID (`TST005`), as a photo keeps its tags by their names. Of a text that is not known stands the tag, where
 * only its number is not, or else `undefined`.
 */
export function readPhotoTags(texts: readonly (string | NamedTag | undefined)[]): {
  readonly tags: readonly Tag[];
  readonly problems: readonly TagProblem[];
} {
  const problems: TagProblem[] = [];
  const written = texts.flatMap((text, position) => {
    if (text === undefined) return [];
    if (typeof text !== "string") return [{ ...text, value: null, position }];
    const tag = readTagText(text);
    if (tag !== null) return [{ ...tag, position }];
    problems.push({ position, code: "TST005", message: notATagMessage(text) });
    return [];
  });
  const { tags, conflicts, twoIds } = collectTags(written);
  for (const conflict of conflicts)
    problems.push({
      position: conflict.tag.position,
      code: CONFLICTING_TAG_CODE,
      message: conflictingTagMessage(conflict),
    });
  problems.sort((left, right) => left.position - right.position);
  for (const { tag, first } of twoIds)
    problems.push({
      position: tag.position,
      twoIds: [tag, first],
      code: "TST005",
      message: twoIdsMessage(tag, `'${tagNameText(first)}'`),
    });
  return { tags, problems };
}
