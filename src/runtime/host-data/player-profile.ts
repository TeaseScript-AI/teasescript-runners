import { PERSON_FIELDS, SPEAKER_NAME_LISTS, speakerPropertyValue } from "../../speaker-terms.js";
import type { PlanSourceLocation } from "../../plan/model.js";
import type { SourceSpan as RichSourceSpan } from "../../source.js";
import type { TemporalContext } from "../../temporal.js";
import type { SerializableRuntimeList } from "../../values/value-shapes.js";
import { isPlainRecord } from "../values/plain-data.js";
import { derivedDisplayName } from "../values/speaker-text.js";

type SourceSpan = RichSourceSpan | PlanSourceLocation;

/**
 * A person field of the player profile (V30 §37): text, or for a name list a list of at least one text. The player
 * profile holds only the fields the host gave, in the order of `PERSON_FIELDS`.
 */
export interface RuntimePlayerProfileFieldSnapshot {
  readonly name: string;
  readonly value: string | SerializableRuntimeList;
}

/**
 * The person fields that the host gives a session at its start, as `FreshRuntimeOptions.playerProfile` takes them: each
 * field by its name, as text, or for a name list as a list of texts.
 */
export type RuntimePlayerProfileInput = Readonly<Record<string, string | readonly string[]>>;

/**
 * The player profile fields of `input`, checked: `undefined` gives a player profile without fields. Throws a
 * `TypeError` that names the first field the host gave wrongly.
 */
export function playerProfileFromInput(input: unknown): RuntimePlayerProfileFieldSnapshot[] {
  if (input === undefined) return [];
  if (!isPlainRecord(input))
    throw new TypeError("playerProfile must be an object of person fields.");
  for (const name of Object.keys(input))
    if (!PERSON_FIELDS.has(name))
      throw new TypeError(`playerProfile.${name} is not a person field.`);
  const fields: RuntimePlayerProfileFieldSnapshot[] = [];
  for (const name of PERSON_FIELDS) {
    const value = input[name];
    if (value === undefined) continue;
    if (SPEAKER_NAME_LISTS.has(name)) {
      const names = Array.isArray(value) ? value.filter(isText) : [];
      if (names.length === 0 || names.length !== (Array.isArray(value) ? value.length : 0))
        throw new TypeError(`playerProfile.${name} must be a list of at least one text.`);
      fields.push({ name, value: { kind: "list", items: names } });
    } else if (typeof value === "string") fields.push({ name, value });
    else throw new TypeError(`playerProfile.${name} must be text.`);
  }
  return fields;
}

/**
 * What the player profile reads as its field `name`, as a speaker reads its own (see `speakerPropertyValue`; `""` for
 * an `alias` it lacks), or `undefined` when it lacks another field.
 */
export function playerProfileFieldValue(
  playerProfile: readonly RuntimePlayerProfileFieldSnapshot[],
  name: string,
  span: SourceSpan,
  context: TemporalContext,
): string | SerializableRuntimeList | undefined {
  return speakerPropertyValue(
    (own) => playerProfile.find((field) => field.name === own)?.value,
    name,
    () => derivedDisplayName(playerProfile, span, context, "displayName"),
  );
}

function isText(value: unknown): value is string {
  return typeof value === "string";
}
