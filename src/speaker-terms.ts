/*
 * A speaker's built-in fields, terms, and name lists, and what a store through its name may put into them. Governing
 * text: V30 §37 ("Speaker references", "Names, titles, and presentation", "Gender defaults and overrides", "Name
 * lists", "Extensible character state", "Reading the player profile"), V30 §16 on text fields ("Other text fields ...
 * a speaker's name or title"), ADR 0018 for `defaultSaySkippable`, and ADR 0021 rules 1.1, 1.4, 1.7 and 1.10 for the
 * types of the stores.
 */

import { MESSAGE_PRESENTATION_OPTIONS } from "./message-presentation.js";
import {
  VALUE_KIND_NAMES,
  VALUE_KINDS,
  type ValueKind,
  valueKindOf,
} from "./values/value-kinds.js";
import { isList } from "./values/value-predicates.js";
import type { SerializableRuntimeValue } from "./values/value-shapes.js";

/** The genders that give a speaker's terms their words (V30 §37), in the order of {@link GENDER_TERMS}' defaults. */
const TERM_GENDERS = ["male", "female", "nonbinary"] as const;

/**
 * The terms whose defaults a speaker's `gender` gives (V30 §37, "Gender defaults and overrides", "Anatomical and arousal
 * terms", and "Dynamic action terms"): for each, its default by {@link TERM_GENDERS}, `"nonbinary"` giving only the
 * four pronouns one (ADR 0035). Another gender gives none.
 */
export const GENDER_TERMS: ReadonlyMap<
  string,
  readonly [male: string, female: string, nonbinary?: string]
> = new Map([
  ["maleFemale", ["male", "female"]],
  ["manWoman", ["man", "woman"]],
  ["boyGirl", ["boy", "girl"]],
  ["heShe", ["he", "she", "they"]],
  ["himHer", ["him", "her", "them"]],
  ["hisHer", ["his", "her", "their"]],
  ["himselfHerself", ["himself", "herself", "themself"]],
  ["penisVagina", ["penis", "vagina"]],
  ["cockPussy", ["cock", "pussy"]],
  ["penisClitoris", ["penis", "clitoris"]],
  ["cockClit", ["cock", "clit"]],
  ["glansClitoris", ["glans", "clitoris"]],
  ["ballsLabia", ["balls", "labia"]],
  ["scrotumVulva", ["scrotum", "vulva"]],
  ["foreskinClitoralHood", ["foreskin", "clitoral hood"]],
  ["chestBreasts", ["chest", "breasts"]],
  ["nippleBreast", ["nipple", "breast"]],
  ["hardWet", ["hard", "wet"]],
  ["strokeRub", ["stroke", "rub"]],
  ["strokingRubbing", ["stroking", "rubbing"]],
  ["wankRub", ["wank", "rub"]],
  ["wankingRubbing", ["wanking", "rubbing"]],
  ["strokedRubbed", ["stroked", "rubbed"]],
  ["wankedRubbed", ["wanked", "rubbed"]],
  ["strokerMasturbator", ["stroker", "masturbator"]],
]);

/** The genders that give the term `name` a word. */
export function gendersGiving(name: string): readonly string[] {
  const words = GENDER_TERMS.get(name);
  return TERM_GENDERS.filter((_, column) => words?.[column] !== undefined);
}

/** The random name lists of a speaker (V30 §37, "Name lists"). */
export const SPEAKER_NAME_LISTS: ReadonlySet<string> = new Set([
  "petNames",
  "degradingNames",
  "lovingNames",
]);

/** Speaker properties shown as text: the display name and the parts it is derived from. */
export const SPEAKER_TEXT_PROPERTIES: ReadonlySet<string> = new Set([
  "displayName",
  "title",
  "shortTitle",
  "firstName",
  "lastName",
]);

/**
 * A speaker's built-in properties (V30 §37), which the runtime checks where they are set
 * ({@link SPEAKER_FIELD_TAKES}), except `color`, which it drops where it cannot read it; any other property is a custom
 * one, which keeps its type unless a store reaches it unchecked.
 */
export const BUILT_IN_SPEAKER_PROPERTIES: ReadonlySet<string> = new Set([
  ...SPEAKER_TEXT_PROPERTIES,
  "alias",
  "gender",
  "color",
  "font",
  "avatar",
  "presentation",
  "bubble",
  "prose",
  "defaultSaySkippable",
]);

/** The name of the built-in speaker for the person playing the tease (V30 §37). */
export const PLAYER = "player";

/**
 * What a built-in field takes (#2819), which the runtime checks where it is set ({@link SPEAKER_FIELD_TAKES}): a name
 * or title, no typed place (V30 §16); listed kinds; a term's or `gender`'s text, or a name list's `list[string]` (V30
 * §37, #7690); or any value, a colour, which falls back where the runtime cannot read it ("Authored colours").
 */
export type SpeakerFieldDomain =
  | { readonly kind: "text field" }
  | { readonly kind: "takes"; readonly kinds: readonly ValueKind[] }
  | { readonly kind: "fixed"; readonly list: boolean }
  | { readonly kind: "falls back" };

const TEXT_FIELD: SpeakerFieldDomain = { kind: "text field" };
const TEXT_OR_NULL: SpeakerFieldDomain = { kind: "takes", kinds: ["string", "null"] };
const OPTIONS: SpeakerFieldDomain = { kind: "takes", kinds: ["object", "null"] };

/** The domain of each built-in field, term, and name list (see `SpeakerFieldDomain`). */
export const SPEAKER_FIELD_DOMAINS: ReadonlyMap<string, SpeakerFieldDomain> = new Map<
  string,
  SpeakerFieldDomain
>([
  ...[...SPEAKER_TEXT_PROPERTIES].map((name): [string, SpeakerFieldDomain] => [name, TEXT_FIELD]),
  // (V30 §37 and #4299: `alias` is always text)
  ["alias", { kind: "takes", kinds: ["string"] }],
  ["color", { kind: "falls back" }],
  ["font", TEXT_OR_NULL],
  ["avatar", TEXT_OR_NULL],
  ["presentation", TEXT_OR_NULL],
  // (ADR 0018: a boolean)
  ["defaultSaySkippable", { kind: "takes", kinds: ["boolean"] }],
  ["gender", { kind: "fixed", list: false }],
  ...[...GENDER_TERMS.keys()].map((name): [string, SpeakerFieldDomain] => [
    name,
    { kind: "fixed", list: false },
  ]),
  ...[...SPEAKER_NAME_LISTS].map((name): [string, SpeakerFieldDomain] => [
    name,
    { kind: "fixed", list: true },
  ]),
  // (V30 §37: their options are checked at each message that uses them, `resolveMessagePresentation`)
  ["bubble", OPTIONS],
  ["prose", OPTIONS],
]);

/** The kinds a name or title takes: every kind text shows (V30 §16, "Other text fields"). */
const TEXT_FIELD_KINDS: readonly ValueKind[] = VALUE_KIND_NAMES.filter(
  (kind) => VALUE_KINDS[kind].shown !== null,
);

/**
 * The kinds each built-in field, term and name list takes at run time, checked as {@link speakerFieldMismatch} says
 * (V30 §37, §12), by its domain: a name or title every kind text shows, a field that `takes` its kinds, a term text, a
 * `gender` text, a name list a list. `color`, which falls back, has none.
 */
export const SPEAKER_FIELD_TAKES: ReadonlyMap<string, readonly ValueKind[]> = new Map<
  string,
  readonly ValueKind[]
>(
  [...SPEAKER_FIELD_DOMAINS].flatMap(([name, domain]): [string, readonly ValueKind[]][] => {
    switch (domain.kind) {
      case "text field":
        return [[name, TEXT_FIELD_KINDS]];
      case "takes":
        return [[name, domain.kinds]];
      case "fixed":
        return [[name, [domain.list ? "list" : "string"]]];
      case "falls back":
        return [];
      default:
        return domain satisfies never;
    }
  }),
);

/**
 * How `value` fails the field `name` where the runtime sets it or reads a save (V30 §37): `kind`, a kind the field does
 * not take ({@link SPEAKER_FIELD_TAKES}); `mode`, unrecognized `presentation` text (neither "bubble" nor "prose");
 * `element`, an element of a name list that is no text (a `list[string]`); else `null`, also for a property without a
 * row.
 */
export function speakerFieldMismatch(
  name: string,
  value: SerializableRuntimeValue,
): "kind" | "mode" | "element" | null {
  const kinds = SPEAKER_FIELD_TAKES.get(name);
  if (kinds === undefined) return null;
  if (!kinds.includes(valueKindOf(value))) return "kind";
  if (
    name === "presentation" &&
    typeof value === "string" &&
    !Object.hasOwn(MESSAGE_PRESENTATION_OPTIONS, value)
  )
    return "mode";
  if (isList(value) && nameListAddedMismatch(name, value.items) >= 0) return "element";
  return null;
}

/**
 * The position in `added` of the first element that the name list `name` does not take (a `list[string]`, V30 §37), as
 * a store of the whole list and a change that adds elements to a held one check them; `-1` when each is text or `name`
 * is no name list. Native and canonical text are both strings.
 */
export function nameListAddedMismatch(name: string, added: readonly unknown[]): number {
  return SPEAKER_NAME_LISTS.has(name) ? added.findIndex((item) => typeof item !== "string") : -1;
}

/** What `defaultSaySkippable` takes, as a message about a store of another value names it (ADR 0018). */
export const SKIP_DEFAULT_RULE = "defaultSaySkippable is true or false (boolean)";

/**
 * What a store of a value of `kinds` into a built-in field with `domain` is: it `fits`; it is `unknown`, a value the
 * domain may not take, which the runtime checks where the field is set; it is `outside`, no value of it fits. A kind
 * that is no value kind (`unknown`, a stop's) is a value the compiler cannot know.
 * `elements`: a list's element kinds, which a name list judges.
 */
export function speakerFieldVerdict(
  domain: SpeakerFieldDomain,
  kinds: readonly string[],
  elements: readonly string[] = [],
): "fits" | "unknown" | "outside" {
  const known = kinds.filter((kind): kind is ValueKind => Object.hasOwn(VALUE_KINDS, kind));
  const unknown = known.length < kinds.length;
  // (a store of no value, as in code no run reaches, decides nothing)
  if (kinds.length === 0) return "fits";
  switch (domain.kind) {
    case "text field": {
      const shown = known.filter((kind) => TEXT_FIELD_KINDS.includes(kind));
      return unknown || shown.length > 0
        ? shown.length === known.length && !unknown
          ? "fits"
          : "unknown"
        : "outside";
    }
    case "takes": {
      const taken = known.filter((kind) => domain.kinds.includes(kind));
      if (!unknown && taken.length === known.length) return "fits";
      return unknown || taken.length > 0 ? "unknown" : "outside";
    }
    // A fixed field's store fits where it is known text, or a list of known text, and is `outside` where every kind (a
    // list's: every element's) is known and none fits, `null` alone included (V30 §37: `null` is no text).
    case "fixed": {
      const values =
        domain.list && !unknown && known.every((kind) => kind === "list") ? elements : kinds;
      const fitting = domain.list && values === kinds ? "list" : "string";
      const open = values.some((kind) => !Object.hasOwn(VALUE_KINDS, kind));
      if (!open && values.every((kind) => kind === fitting)) return "fits";
      return open || values.includes(fitting) ? "unknown" : "outside";
    }
    case "falls back":
      return "fits";
    default:
      return domain satisfies never;
  }
}

/**
 * The person fields of a speaker and of the player profile: the name fields, `alias`, `gender`, the terms of
 * {@link GENDER_TERMS}, and the name lists. `player.copyFrom(playerProfile)` copies them; the profile has no others.
 */
export const PERSON_FIELDS: ReadonlySet<string> = new Set([
  "title",
  "shortTitle",
  "firstName",
  "lastName",
  "displayName",
  "alias",
  "gender",
  ...GENDER_TERMS.keys(),
  ...SPEAKER_NAME_LISTS,
]);

/**
 * The built-in fields that always hold text, each with what a speaker or the player profile without one reads (V30 §37,
 * #4299: "no alias" is `""`). A store into one is a store into a text place; a read of one never fails.
 */
const TEXT_FIELD_DEFAULTS: ReadonlyMap<string, string> = new Map([["alias", ""]]);

/** Whether a read of the built-in field `name` always finds a value: a text (`TEXT_FIELD_DEFAULTS`), or its own. */
export function readsDefault(name: string): boolean {
  return TEXT_FIELD_DEFAULTS.has(name);
}

/**
 * What a speaker whose own properties `own` gives reads as its property `name`: its own value; else for `title` its
 * `shortTitle` and for `shortTitle` its `title`; else for `displayName` the name that `displayName` gives (see
 * {@link displayNameParts}); else for a term the default of its gender (see {@link GENDER_TERMS}); else the default of
 * {@link TEXT_FIELD_DEFAULTS}; else `undefined`.
 */
export function speakerPropertyValue<T>(
  own: (name: string) => T | undefined,
  name: string,
  displayName: () => string | undefined,
): T | string | undefined {
  const value = own(name);
  if (value !== undefined) return value;
  if (name === "title") return own("shortTitle");
  if (name === "shortTitle") return own("title");
  if (name === "displayName") return displayName();
  const term = GENDER_TERMS.get(name);
  if (term === undefined) return TEXT_FIELD_DEFAULTS.get(name);
  const gender = own("gender");
  return term[TERM_GENDERS.findIndex((known) => known === gender)];
}

/** The fields that give a speaker without a `displayName` of its own the one it reads (V30 §37). */
const DISPLAY_NAME_FIELDS: readonly string[] = ["title", "shortTitle", "firstName", "lastName"];

/**
 * The properties of which a speaker needs one for a read of its built-in field, term or name list `name` to find a
 * value, the field first, as {@link speakerPropertyValue} falls back: `title` and `shortTitle` for each other, the name
 * fields for `displayName`, `gender` for a term; none for a field that reads a default (`alias`).
 */
export function fieldSources(name: string): readonly string[] {
  if (readsDefault(name)) return [];
  if (name === "title") return ["title", "shortTitle"];
  if (name === "shortTitle") return ["shortTitle", "title"];
  if (name === "displayName") return ["displayName", ...DISPLAY_NAME_FIELDS];
  return GENDER_TERMS.has(name) ? [name, "gender"] : [name];
}

/**
 * The parts of the `displayName` that a speaker without one of its own reads and shows (V30 §37), when `has` tells which
 * properties it has of its own: the non-empty texts of its `title`, else its `shortTitle`, its `firstName`, and its
 * `lastName`, in that order, each as `text` shows the field it names, or `null` for one it lacks or that shows nothing.
 * Joined by spaces they are the name. `undefined` when it has none of these fields.
 */
export function displayNameParts(
  has: (name: string) => boolean,
  text: (name: string) => string | null,
): string[] | undefined {
  if (!DISPLAY_NAME_FIELDS.some(has)) return undefined;
  return [text("title") ?? text("shortTitle"), text("firstName"), text("lastName")].filter(
    (part): part is string => part !== null && part.length > 0,
  );
}

/**
 * The properties that a speaker whose own properties `own` gives reads its property `name` from: `name` itself, or the
 * ones {@link speakerPropertyValue} falls back to.
 */
export function speakerPropertySources<T>(
  own: (name: string) => T | undefined,
  name: string,
): string[] {
  const has = (field: string) => own(field) !== undefined;
  if (has(name)) return [name];
  if (name === "title" && has("shortTitle")) return ["shortTitle"];
  if (name === "shortTitle" && has("title")) return ["title"];
  if (name === "displayName" && DISPLAY_NAME_FIELDS.some(has)) {
    // The fields that `displayNameParts` reads: `shortTitle` only when `title` shows nothing.
    const read: string[] = [];
    displayNameParts(has, (field) => {
      const value = own(field);
      if (value === undefined) return null;
      read.push(field);
      return value === null ? null : field;
    });
    return read;
  }
  return [GENDER_TERMS.has(name) ? "gender" : name];
}
