import type { SpeakerFlowStore } from "../../../speaker-flow.js";
import {
  fieldSources,
  PERSON_FIELDS,
  PLAYER,
  SPEAKER_FIELD_DOMAINS,
} from "../../../speaker-terms.js";
import { copiesPlayerProfile } from "../../../project-globals.js";
import type { SliceIndex } from "./slice-index.js";

/**
 * Whether the script gives one of the speakers the property, or one that stands in for it, anywhere, also where no way
 * to a read runs it. A receiver that is no speaker's name may be any of them.
 */
export type GivesField = (speakers: readonly string[], property: string) => boolean;

/** Whose fields the speakers' blocks, `stores` and a copy of the player profile give. */
export function givenFields(index: SliceIndex, stores: Iterable<SpeakerFlowStore>): GivesField {
  const named = new Set([PLAYER]);
  const given = new Map<string, Set<string> | "any">();
  const give = (speaker: string, property: string): void => {
    const speakers = given.get(property);
    if (speakers === undefined) given.set(property, new Set([speaker]));
    else if (speakers !== "any") speakers.add(speaker);
  };
  for (const statement of index.statements)
    if (statement.kind === "speakerDeclaration") {
      named.add(statement.name.name);
      for (const { name } of statement.properties) give(statement.name.name, name.name);
    } else if (
      statement.kind === "expressionStatement" &&
      copiesPlayerProfile(statement.expression)
    )
      for (const field of PERSON_FIELDS) give(PLAYER, field);
  for (const { speakers, name } of stores)
    if (speakers.length === 0) given.set(name, "any");
    else for (const speaker of speakers) give(speaker, name);
  return (speakers, property) => {
    const sources = SPEAKER_FIELD_DOMAINS.has(property) ? fieldSources(property) : [property];
    // (a field that reads a default always has a value)
    if (sources.length === 0) return true;
    return sources.some((source) => {
      const by = given.get(source);
      if (by === undefined || by === "any") return by === "any";
      return speakers.some((speaker) => by.has(speaker) || !named.has(speaker));
    });
  };
}
