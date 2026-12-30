import type { PlanSourceLocation } from "../../../plan/model.js";
import type { SourceSpan as RichSourceSpan } from "../../../source.js";
import {
  BUILT_IN_SPEAKER_PROPERTIES,
  displayNameParts,
  PERSON_FIELDS,
  PLAYER,
  speakerPropertyValue,
} from "../../../speaker-terms.js";
import { noSpeakerProperty } from "../../expression-rules/access.js";
import { checkSpeakerProperty, speakerWithId } from "../../expression-rules/speakers.js";
import {
  checkAddedToHeldList,
  holdNameList,
  type HeldNameLists,
} from "../../expression-rules/held-name-lists.js";
import { speakerPropertyTwice, type SpeakerIdentity } from "../../statement-rules/say.js";
import {
  currentTemporalContext,
  type RuntimeSnapshot,
  type RuntimeSpeakerSnapshot,
} from "../../snapshot/state.js";
import { derivedDisplayName } from "../../values/speaker-text.js";
import type { Missing } from "../../values/access-rules.js";
import { fromCanonical, toCanonical } from "../values/codec.js";
import { copyNativeValue } from "../values/copy.js";
import type { NativeValue } from "../values/native-value.js";

type SourceSpan = RichSourceSpan | PlanSourceLocation;

// The speakers of a session of generated code: their properties' one owner, native values read and changed in place,
// as the globals' map owns theirs. A speaker reference is a frozen leaf naming one by its ID.

/** A speaker and its own properties, in the order they were first set. */
export interface NativeSpeaker extends SpeakerIdentity {
  readonly properties: Map<string, NativeValue>;
}

type SpeakerReference = Extract<NativeValue, { readonly kind: "speakerReference" }>;

/**
 * What a read of a speaker's property reads: the session's speakers, and the clock a derived `displayName` shows; and
 * where it remembers the name lists it resolves (`holdNameList`).
 */
export interface SpeakerReads {
  readonly speakers: readonly NativeSpeaker[];
  readonly snapshot: Pick<RuntimeSnapshot, "temporalCaptures" | "currentSessionTimeMs">;
  readonly heldNameLists: HeldNameLists<NativeValue[]>;
}

/** A new speaker with no properties, for `setUpSpeaker`. */
export function newSpeaker(identity: SpeakerIdentity): NativeSpeaker {
  return { id: identity.id, identifier: identity.identifier, properties: new Map() };
}

/** The speakers of canonical `speakers`, each property a native value of its own. */
export function nativeSpeakers(speakers: readonly RuntimeSpeakerSnapshot[]): NativeSpeaker[] {
  return speakers.map(({ id, identifier, properties }) => ({
    id,
    identifier,
    properties: new Map(properties.map(({ name, value }) => [name, fromCanonical(value)])),
  }));
}

/** `speaker` with every property canonical, as a state and a save hold it, and as `toJson` reads it when it runs. */
export function canonicalSpeaker(speaker: NativeSpeaker): RuntimeSpeakerSnapshot {
  return {
    id: speaker.id,
    identifier: speaker.identifier,
    properties: [...speaker.properties].map(([name, value]) => ({
      name,
      value: toCanonical(value),
    })),
  };
}

/**
 * `speaker` as the rules that show and present one read it when they run (`outputSpeakerOf`,
 * `resolveMessagePresentation`, `effectiveSaySkippable`, a derived `displayName`): its built-in properties canonical,
 * in their order. Those rules read no other property.
 */
export function speakerView(speaker: NativeSpeaker): RuntimeSpeakerSnapshot {
  const properties: RuntimeSpeakerSnapshot["properties"] = [];
  for (const [name, value] of speaker.properties)
    if (BUILT_IN_SPEAKER_PROPERTIES.has(name)) properties.push({ name, value: toCanonical(value) });
  return { id: speaker.id, identifier: speaker.identifier, properties };
}

/** The `player` speaker of `speakers` as `speakerView` gives it, whose presentation an answer takes; `null` without one. */
export function playerView(speakers: readonly NativeSpeaker[]): RuntimeSpeakerSnapshot | null {
  const player = speakers.find((speaker) => speaker.identifier === PLAYER);
  return player === undefined ? null : speakerView(player);
}

/** An independent copy of `speakers`, for a fork or a stage to fall back to. */
export function copySpeakers(speakers: readonly NativeSpeaker[]): NativeSpeaker[] {
  return speakers.map(({ id, identifier, properties }) => {
    const copied = new Map<string, NativeValue>();
    for (const [name, value] of properties) copied.set(name, copyNativeValue(value));
    return { id, identifier, properties: copied };
  });
}

/** Makes `owner` hold `kept` again, a copy `copySpeakers` took: the owner stays the same list. */
export function putBackSpeakers(owner: NativeSpeaker[], kept: readonly NativeSpeaker[]): void {
  owner.length = 0;
  for (const speaker of kept) owner.push(speaker);
}

/** The speaker `reference` names, `TSR023` at `span` when the session has none. */
export function referencedSpeaker(
  reads: SpeakerReads,
  reference: SpeakerReference,
  span: SourceSpan,
): NativeSpeaker {
  return speakerWithId(reads.speakers, reference.speakerId, span);
}

/**
 * Property `name` of `speaker`: its own value itself, not a copy; a title through the other; its derived
 * `displayName`; a term its `gender` gives; `""` for an `alias` it lacks; else `undefined`.
 */
function speakerProperty(
  reads: SpeakerReads,
  speaker: NativeSpeaker,
  name: string,
  span: SourceSpan,
): NativeValue | undefined {
  return speakerPropertyValue<NativeValue>(
    (own) => speaker.properties.get(own),
    name,
    () =>
      derivedDisplayName(
        speakerView(speaker).properties,
        span,
        currentTemporalContext(reads.snapshot),
        "displayName",
      ),
  );
}

/** The names a read of `speaker` finds a value for (`speakerProperty`): its own, and the built-in ones with a default. */
function readableNames({ properties }: NativeSpeaker): Iterable<string> {
  const own = (name: string): NativeValue | undefined => properties.get(name);
  const has = (name: string): boolean => properties.has(name);
  const displayName = (): string | undefined => displayNameParts(has, () => null)?.join(" ");
  const built = [...PERSON_FIELDS].filter(
    (name) => speakerPropertyValue(own, name, displayName) !== undefined,
  );
  return new Set([...properties.keys(), ...built]);
}

/**
 * Property `name` of the speaker `reference` names, at `span`: `TSR023` without one, `missing` with `TSR017` where the
 * read has no value after the defaults (`speakerProperty`), given `steps`.
 */
export function readSpeakerProperty<M extends undefined>(
  reads: SpeakerReads,
  reference: SpeakerReference,
  name: string,
  span: SourceSpan,
  missing: Missing<M>,
  steps?: number,
): NativeValue | M {
  const speaker = referencedSpeaker(reads, reference, span);
  const value = speakerProperty(reads, speaker, name, span);
  if (value === undefined)
    return missing(
      () => noSpeakerProperty(speaker.identifier, name, speaker.properties.get("gender"), span),
      name,
      { keys: () => readableNames(speaker) },
      steps,
    );
  if (Array.isArray(value)) holdNameList(reads.heldNameLists, value, speaker, name);
  return value;
}

/** `checkAddedToHeldList` for generated code, whose speakers `reads` holds and whose values are native. */
export function checkAddedToNativeList(
  reads: Pick<SpeakerReads, "speakers" | "heldNameLists">,
  list: NativeValue[],
  added: readonly NativeValue[],
  span: SourceSpan,
  elements: boolean,
): void {
  checkAddedToHeldList(
    reads.heldNameLists,
    list,
    (speakerId, name) =>
      reads.speakers.find((speaker) => speaker.id === speakerId)?.properties.get(name) === list,
    added,
    toCanonical,
    span,
    elements,
  );
}

/** A speaker property's store: the value checked (`checkSpeakerProperty`), then a copy of `value`. */
export function setSpeakerProperty(
  speaker: NativeSpeaker,
  name: string,
  value: NativeValue,
  span: SourceSpan,
): void {
  checkSpeakerProperty(speaker.identifier, name, value, span, toCanonical, null);
  speaker.properties.set(name, copyNativeValue(value));
}

/**
 * A speaker property's declaration: `TSR007` when `speaker` has the property already, then its start value, which
 * `evaluate` gives, copied, checked as a store checks it.
 */
export function setUpSpeakerProperty(
  speaker: NativeSpeaker,
  property: { readonly name: string; readonly span: SourceSpan },
  evaluate: () => NativeValue,
): void {
  if (speaker.properties.has(property.name))
    throw speakerPropertyTwice(speaker.identifier, property.name, property.span);
  const value = copyNativeValue(evaluate());
  checkSpeakerProperty(speaker.identifier, property.name, value, property.span, toCanonical, {
    kind: "speaker",
    name: speaker.identifier,
  });
  speaker.properties.set(property.name, value);
}

/** Every value the speakers' properties hold. */
export function* speakerRoots(speakers: readonly NativeSpeaker[]): Generator<NativeValue> {
  for (const speaker of speakers) yield* speaker.properties.values();
}
