import { nearestEngineName, nearestName } from "./nearest-name.js";
import { BUILT_IN_SPEAKER_PROPERTIES, PERSON_FIELDS, PLAYER } from "./speaker-terms.js";

/**
 * The message for a name that a literal gives twice (TSV007): a property of a speaker declaration or an object
 * literal, or a key whose text a dict literal writes twice (V30 §40); a key from a variable is not compared.
 */
export function duplicateEntryMessage(
  literal: "speaker" | "object" | "dict",
  name: string,
): string {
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
  const found =
    speaker !== null
      ? withoutProperty(speaker, name, properties)
      : properties.length === 0
        ? `Speakers have no custom properties, so none has '${name}'.`
        : `No speaker has a property '${name}'. The custom ${one ? "property of speakers is" : "properties of speakers are"} ${nameList(properties)}.`;
  return found + (misspelledPropertyHint(name, names) || fix);
}

/** That `speaker`, which has these custom `properties`, has no `name`. */
function withoutProperty(speaker: string, name: string, properties: readonly string[]): string {
  return properties.length === 0
    ? `Speaker '${speaker}' has no custom properties, so it has no '${name}'.`
    : `Speaker '${speaker}' has no property '${name}'. Its ${properties.length === 1 ? "only custom property is" : "custom properties are"} ${nameList(properties)}.`;
}

/** A speaker and the custom properties that its block declares. */
export interface DeclaredSpeaker {
  readonly speaker: string;
  readonly properties: readonly string[];
}

/**
 * The message (TSV043) for a store into a property that `first` and `others` do not declare: a declaration alone gives
 * a speaker other than `player` a property (V30 §37). `receiver` is how the source spells the speaker, or `null`, and
 * `all` says that it can be no speaker that has the property.
 */
export function undeclaredPropertyMessage(
  receiver: string | null,
  name: string,
  [first, ...others]: readonly [DeclaredSpeaker, ...DeclaredSpeaker[]],
  all: boolean,
): string {
  const fix = `Give '${name}' a start value in the 'global speaker ${first.speaker}' block.`;
  if (all && others.length === 0) {
    const names = [...first.properties, ...BUILT_IN_SPEAKER_PROPERTIES];
    return (
      withoutProperty(first.speaker, name, first.properties) +
      (misspelledPropertyHint(name, names) || ` ${fix}`)
    );
  }
  const whom = receiver === null ? "The speaker" : `'${receiver}'`;
  const may = `${whom} may be ${alternatives([first, ...others].map(({ speaker }) => speaker))} here`;
  if (all)
    return `${may}, and ${others.length === 1 ? "neither" : "none of them"} has a property '${name}'. ${fix}`;
  return `${may}, which has no property '${name}'. If it is, the Tease stops with an error at this line. ${fix}`;
}

/** A property that the script gives the speaker first, then a built-in one, as `title` for `titel`. */
function nearestSpeakerProperty(name: string, given: readonly string[]): string | null {
  const own = nearestProperty(name, given);
  return own === undefined
    ? (nearestEngineName(name, [...BUILT_IN_SPEAKER_PROPERTIES, ...PERSON_FIELDS]) ?? null)
    : own;
}

/**
 * The message (TSV043) for a storage key such as `player.score`, written without the quotes of a fixed name (V30 §25),
 * where `speaker` has no property `name`.
 */
export function unquotedStorageKeyMessage(speaker: string, name: string): string {
  return `This storage key has no quotes, so it reads the property '${name}' of speaker '${speaker}', which has no value here. A key is text. A fixed name stands in quotes, as in 'save points as "score"'. For a key that changes, use a value that holds text before this line.`;
}

/** How to give the speaker of `read` the property before the read. */
function speakerPropertyFix({ speaker, name, sources, example }: SpeakerPropertyRead): string {
  if (speaker === PLAYER)
    return sources.length === 0 || !PERSON_FIELDS.has(name)
      ? `Assign 'player.${name}' before this line.`
      : `Copy the player profile before this line, as in 'player.copyFrom(playerProfile)' at the start of the script, or assign ${sources.includes("gender") ? `'player.gender' or 'player.${name}'` : `'player.${name}'`} first.`;
  const whom = speaker === null ? "a speaker" : "it";
  return sources.includes("gender")
    ? `Give ${whom} a gender, as in 'global speaker ${example} { gender: "female" }', or assign '${speaker === null ? "" : `${speaker}.`}${name}' before this line.`
    : `Give '${name}' a start value in ${speaker === null ? "a 'global speaker' block" : `the 'global speaker ${speaker}' block`}, or assign it before this line.`;
}

/** Names in quotes as alternatives, as in `'a' or 'b'` and `'a', 'b', or 'c'`. */
function alternatives(names: readonly string[]): string {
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
  return quoted.length <= 2
    ? quoted.join(" and ")
    : `${quoted.slice(0, -1).join(", ")}, and ${quoted.at(-1)}`;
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
