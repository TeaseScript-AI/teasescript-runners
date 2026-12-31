import { nearestEngineName, nearestName } from "./nearest-name.js";
import {
  BUILT_IN_SPEAKER_PROPERTIES,
  gendersGiving,
  PERSON_FIELDS,
  PLAYER,
} from "./speaker-terms.js";

/**
 * The message for a name that is given twice (TSV007): a property of a speaker declaration or an object literal, a key
 * whose text a dict literal writes twice (V30 §40), or an entry of an enum; a key from a variable is not compared.
 */
export function duplicateEntryMessage(
  literal: "speaker" | "object" | "dict" | "enum",
  name: string,
): string {
  if (literal === "enum")
    return `Duplicate enum entry '${name}'. Each entry may appear only once. Remove one of them.`;
  const entry =
    literal === "dict" ? `dict key ${JSON.stringify(name)}` : `${literal} property '${name}'`;
  return `Duplicate ${entry}. Each ${literal === "dict" ? "key" : "property"} may appear only once. Remove one of the entries.`;
}

/**
 * The message for a read of a property that an object does not have, naming the properties it has: at runtime
 * (TSR017) those of the object read, at compile time all that its objects can have (#845). `label` is how the source
 * spells the object, or `null`.
 */
export function missingPropertyMessage(
  label: string | null,
  name: string,
  properties: readonly string[],
): string {
  const subject = label === null ? "This object" : `'${label}'`;
  if (properties.length === 0) return `${subject} has no properties, so it has no '${name}'.`;
  const listed =
    properties.length === 1
      ? `Its only property is ${nameList(properties)}`
      : `Its properties are ${nameList(properties)}`;
  return `${subject} has no property '${name}'. ${listed}.`;
}

/**
 * A read of a property of a speaker (V30 §37): of `speaker`, or of any declared speaker for `null`. `sources` are the
 * built-in fields of which the speaker needs one for a field, term, or name list, the field first, and none for a
 * custom property; `example` is a speaker to declare the property in.
 */
export interface SpeakerPropertyRead {
  readonly speaker: string | null;
  readonly name: string;
  readonly sources: readonly string[];
  readonly example: string;
}

/** Why a read of a speaker's property may find none. */
export type SpeakerPropertyGap =
  /**
   * No declaration or assignment gives it, as the type checker finds: `properties` are the custom properties the
   * speaker can have, and `names` every property a misspelled name may be meant as.
   */
  | {
      readonly kind: "never";
      readonly properties: readonly string[];
      readonly names: readonly string[];
    }
  /**
   * No way to the read gives it first, as the speaker flow finds; `late` names a store that does not, or is empty, and
   * `given` are the properties the speaker does get where none is this one, which may misspell one of them.
   */
  | { readonly kind: "notYet"; readonly late: string; readonly given: readonly string[] };

/**
 * The message for a read of a speaker's property that it may not have (TSV043): the type checker's when no
 * declaration or assignment gives it, and the speaker flow's when no way to the read gives it first.
 */
export function missingSpeakerPropertyMessage(
  read: SpeakerPropertyRead,
  gap: SpeakerPropertyGap,
): string {
  const { speaker, name, sources } = read;
  // (a copy of the player profile gives the player its person fields alone, V30 §37)
  const player = speaker === PLAYER && PERSON_FIELDS.has(name);
  const fix = ` ${speakerPropertyFix(read)}`;
  const quoted = alternatives(sources);
  if (gap.kind === "notYet") {
    const missing =
      sources.length === 0
        ? "nothing assigns it"
        : player
          ? `nothing copies the player profile or assigns ${quoted}`
          : `nothing assigns ${quoted}`;
    const near =
      gap.late === "" && sources.length === 0 ? nearestSpeakerProperty(name, gap.given) : null;
    const advice =
      near === null
        ? fix
        : ` Did you mean the property '${near}'? Make sure the intended property has a value before this line runs.`;
    return `Speaker '${speaker}' has no '${name}' yet here: ${missing} before this line runs.${gap.late}${advice}`;
  }
  if (sources.length > 0) {
    const subject =
      speaker === null ? `No speaker has '${name}'` : `Speaker '${speaker}' has no '${name}'`;
    const gives = player
      ? "no assignment or copy of the player profile"
      : speaker === PLAYER
        ? "no assignment"
        : "no declaration or assignment";
    const needed = sources.length === 1 ? "one" : alternatives(sources);
    return `${subject}: ${gives} gives ${speaker === null ? "a speaker" : "it"} ${needed}.${fix}`;
  }
  const { properties, names } = gap;
  const one = properties.length === 1;
  let found: string;
  if (speaker === null)
    found =
      properties.length === 0
        ? `Speakers have no custom properties, so none has '${name}'.`
        : `No speaker has a property '${name}'. The custom ${one ? "property of speakers is" : "properties of speakers are"} ${nameList(properties)}.`;
  else
    found =
      properties.length === 0
        ? `Speaker '${speaker}' has no custom properties, so it has no '${name}'.`
        : `Speaker '${speaker}' has no property '${name}'. Its ${one ? "only custom property is" : "custom properties are"} ${nameList(properties)}.`;
  return found + (misspelledPropertyHint(name, names) || fix);
}

/** A property that the script gives the speaker first, then a built-in one, as `title` for `titel`. */
function nearestSpeakerProperty(name: string, given: readonly string[]): string | null {
  const own = nearestProperty(name, given);
  return own === undefined
    ? (nearestEngineName(name, [...BUILT_IN_SPEAKER_PROPERTIES, ...PERSON_FIELDS]) ?? null)
    : own;
}

/** The message for a read of the term `name` of a speaker whose gender, `shown` in quotes, gives it no word (V30 §37). */
export function genderWithoutTermMessage(speaker: string, name: string, shown: string): string {
  const genders = joined(givingInQuotes(name), "and");
  const copy = speaker === PLAYER ? " 'player.copyFrom(playerProfile)' overwrites both." : "";
  return `Speaker '${speaker}' has no '${name}': its gender is ${shown}, and only the genders ${genders} give '${name}' a word. When this line reads '${name}', '${speaker}' needs one of these genders or a '${name}' of its own.${copy}`;
}

/**
 * The advice for a storage key such as `player.score`, written without the quotes of a fixed name (V30 §25), where the
 * script gives the speaker no such property.
 */
const QUOTE_STORAGE_KEY = `A key is text. A fixed name stands in quotes, as in 'save points as "score"'. For a key that changes, use a value that holds text before this line.`;

/** The warning's advice where a storage key without quotes reads a property that its speaker may not have. */
export const UNQUOTED_STORAGE_KEY_FIX = `This storage key has no quotes, so it reads that property. ${QUOTE_STORAGE_KEY}`;

/**
 * The error where a storage key without quotes reads the property `name`, which none of `speakers` has; `hint`: a
 * question about a name one of them has (`misspelledPropertyHint`).
 */
export function unquotedStorageKeyMessage(
  receiver: string,
  speakers: readonly string[],
  name: string,
  hint = "",
): string {
  const owner = speakers.length === 1 ? `speaker '${speakers[0]}'` : `'${receiver}'`;
  return `This storage key has no quotes, so it reads the property '${name}' of ${owner}, which has no value here.${hint} ${QUOTE_STORAGE_KEY}`;
}

/** The error for a read of the term `name` of `speaker`, whose gender on the ways to it gives this term no default. */
export function genderGivesNoTermMessage(speaker: string, name: string): string {
  const genders = givingInQuotes(name);
  return (
    `Speaker '${speaker}' has no '${name}' here: only a gender of ${joined(genders, "or")} gives one, and '${speaker}' has ` +
    `${genders.length === 2 ? "neither" : "none of them"} at this line. Assign '${speaker}.${name}' before this line.`
  );
}

/** The genders that give the term `name` a word, each as a script writes it. */
function givingInQuotes(name: string): string[] {
  return gendersGiving(name).map((gender) => `"${gender}"`);
}

/** The error for a read of the built-in field `name` of `receiver`, which no way to it gives any of `speakers`. */
export function noSpeakerHasMessage(
  receiver: string,
  speakers: readonly string[],
  name: string,
): string {
  const none = speakers.length === 2 ? "neither" : "none of them";
  return `'${receiver}' may be ${alternatives(speakers)} here, and ${none} has a '${name}' yet. ${speakerFieldFix(speakers[0]!, name)}`;
}

/**
 * The warning for a read of the built-in field `name` of `receiver`, which some way to it does not give `lacking`, one of
 * the `speakers` it may be. `unquotedKey`: a storage key without quotes, of a field the script gives none of them.
 */
export function speakerFieldMayLackMessage(
  receiver: string,
  lacking: string,
  name: string,
  speakers: readonly string[],
  unquotedKey: boolean,
): string {
  // (a store through a value that may be one of several is certain for none of them; `player` has no block)
  const player = speakers.includes(PLAYER)
    ? `; for player, which has no block, assign 'player.${name}' before this line`
    : "";
  const fix = unquotedKey
    ? UNQUOTED_STORAGE_KEY_FIX
    : speakers.length > 1
      ? `Give '${name}' a start value in the block of each speaker it may be${player}.`
      : speakerFieldFix(lacking, name);
  return (
    `'${receiver}' may not have property '${name}' here. If it does not, the Tease stops with an error at this line. ` +
    fix
  );
}

/** How to give `speaker` the built-in field `name` before a read of it. */
function speakerFieldFix(speaker: string, name: string): string {
  return speaker === PLAYER && PERSON_FIELDS.has(name)
    ? `Copy the player profile before this line, as in 'player.copyFrom(playerProfile)' at the start of the script, or assign 'player.${name}' first.`
    : `Assign '${speaker}.${name}' before this line.`;
}

/** How to give the speaker of `read` the property before the read. */
function speakerPropertyFix({ speaker, name, sources, example }: SpeakerPropertyRead): string {
  if (speaker === PLAYER)
    return sources.length === 0 || !PERSON_FIELDS.has(name)
      ? `Assign 'player.${name}' before this line.`
      : `Copy the player profile before this line, as in 'player.copyFrom(playerProfile)' at the start of the script, or assign ${sources.includes("gender") ? `'player.gender' or 'player.${name}'` : `'player.${name}'`} first.`;
  const whom = speaker === null ? "a speaker" : "it";
  if (sources.includes("gender"))
    return `Give ${whom} a gender, as in 'global speaker ${example} { gender: "female" }', or assign '${speaker === null ? "" : `${speaker}.`}${name}' before this line.`;
  // (only the block declares a custom property, V30 §37; a built-in field may be assigned anywhere)
  const start = speakerStartValue(speaker, name);
  return sources.length === 0 ? `${start}.` : `${start}, or assign it before this line.`;
}

/** Where a property `name` of `speaker`, or of any speaker for `null`, is given its start value. */
export function speakerStartValue(speaker: string | null, name: string): string {
  return `Give '${name}' a start value in ${speaker === null ? "a 'global speaker' block" : `the 'global speaker ${speaker}' block`}`;
}

/** Names in quotes as alternatives, as in `'a' or 'b'` and `'a', 'b', or 'c'`. */
export function alternatives(names: readonly string[]): string {
  const quoted = names.map((name) => `'${name}'`);
  return quoted.length <= 2
    ? quoted.join(" or ")
    : `${quoted.slice(0, -1).join(", ")}, or ${quoted.at(-1)}`;
}

/** Up to ten names in quotes, joined as in `'a', 'b', and 'c'`, with how many more there are. */
export function nameList(names: readonly string[]): string {
  const quoted = names.slice(0, 10).map((name) => `'${name}'`);
  const more = names.length - quoted.length;
  if (more > 0) return `${quoted.join(", ")}, and ${more} more`;
  return joined(quoted, "and");
}

/** Joined by `word`, as in `a`, `a and b`, and `a, b, and c`. */
function joined(parts: readonly string[], word: "and" | "or"): string {
  return parts.length <= 2
    ? parts.join(` ${word} `)
    : `${parts.slice(0, -1).join(", ")}, ${word} ${parts.at(-1)}`;
}

/** The property that `name` likely misspells, as `name` for `nmae`, as a hint after the message. */
export function misspelledPropertyHint(name: string, properties: readonly string[]): string {
  const nearest = nearestProperty(name, properties);
  return nearest === null || nearest === undefined ? "" : ` Did you mean '${nearest}'?`;
}

/**
 * An object has few properties, so `mod` for `mood` is asked about too, but not two letters: `xp` beside `hp` is another
 * property.
 */
function nearestProperty(name: string, properties: readonly string[]): string | null | undefined {
  return nearestName(name, properties, Math.max(0, Math.min(2, name.length - 2)));
}
