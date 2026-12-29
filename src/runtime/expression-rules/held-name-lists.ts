import { nameListAddedMismatch, SPEAKER_NAME_LISTS } from "../../speaker-terms.js";
import type { PlanSourceLocation } from "../../plan/model.js";
import type { SourceSpan as RichSourceSpan } from "../../source.js";
import type { SerializableRuntimeValue } from "../../values/value-shapes.js";
import { assertPartType, assertValueType } from "../values/value-types.js";

type SourceSpan = RichSourceSpan | PlanSourceLocation;

/** The speaker whose own name list a live list was when a read resolved it, and the list's name. */
interface NameListOwner {
  readonly speakerId: number;
  readonly speaker: string;
  readonly name: string;
}

/**
 * The live lists that a read resolved as a speaker's own name list, by identity, so that a change of one in place is
 * checked whatever the receiver was (#4771). Derived data beside a session's state, never saved: a restore, a fork or
 * a stage holds other lists, which the next read of the field remembers.
 */
export type HeldNameLists<L extends WeakKey> = WeakMap<L, NameListOwner>;

/** Remembers `list`, the own property `name` of `speaker`, where `name` is a name list. */
export function holdNameList<L extends WeakKey>(
  held: HeldNameLists<L>,
  list: L,
  speaker: { readonly id: number; readonly identifier: string },
  name: string,
): void {
  if (SPEAKER_NAME_LISTS.has(name))
    held.set(list, { speakerId: speaker.id, speaker: speaker.identifier, name });
}

/**
 * Checks the elements `added` that a change puts into `list` in place, before any enters it: where a read remembered
 * `list` and that speaker's field still holds it (`holds`), an element that is no text fails with `TSR058` naming
 * the speaker and the list (V30 §37), without a fix hint where `elements` (an added list's elements). Work: one map
 * lookup; for a held list, its owner found by speaker ID, its property looked up, and only the added elements walked.
 */
export function checkAddedToHeldList<L extends WeakKey, V>(
  held: HeldNameLists<L>,
  list: L,
  holds: (speakerId: number, name: string) => boolean,
  added: readonly V[],
  canonical: (value: V) => SerializableRuntimeValue,
  span: SourceSpan,
  elements: boolean,
): void {
  if (added.length === 0) return;
  const owner = held.get(list);
  if (owner === undefined || !holds(owner.speakerId, owner.name)) return;
  const at = nameListAddedMismatch(owner.name, added);
  if (at < 0) return;
  (elements ? assertPartType : assertValueType)(
    canonical(added[at]!),
    { type: { kind: "string" }, place: `an element of '${owner.speaker}.${owner.name}'` },
    span,
  );
}
