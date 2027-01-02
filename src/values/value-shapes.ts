// The shapes of the language's values as a snapshot holds them (V30 §13). The runtime's machinery for them (capture,
// validation, equality, copies) is `src/runtime/values/serializable-values.ts`.

import type { StoredAngle } from "../angle.js";
import type { StoredCalendarDuration, StoredDuration } from "../duration.js";
import type { DateFields, DateTimeFields, TimeFields } from "../temporal.js";

export type SerializableRuntimeScalar = string | number | boolean | null;

export interface SerializableRuntimeList {
  readonly kind: "list";
  readonly items: SerializableRuntimeValue[];
}

export interface SerializableRuntimeObject {
  readonly kind: "object";
  readonly properties: SerializableRuntimeProperty[];
}

/** Unique members by `==`, in insertion order; a set may hold any value a list may hold. */
export interface SerializableRuntimeSet {
  readonly kind: "set";
  readonly items: SerializableRuntimeValue[];
}

/** A lookup table from text keys to values, in insertion order; a replaced entry keeps its position. */
export interface SerializableRuntimeDict {
  readonly kind: "dict";
  readonly entries: SerializableRuntimeDictEntry[];
}

export interface SerializableRuntimeDictEntry {
  readonly key: string;
  value: SerializableRuntimeValue;
}

export interface SerializableSpeakerReference {
  readonly kind: "speakerReference";
  readonly speakerId: number;
  readonly identifier: string;
}

export interface SerializableRuntimeRange {
  readonly kind: "range";
  readonly start: number;
  readonly end: number;
  readonly inclusive: boolean;
}

/** An exact duration in milliseconds (ADR 0026). */
export type SerializableRuntimeDuration = StoredDuration;

/** A calendar duration: whole calendar months and days, and an exact offset in milliseconds (ADR 0026). */
export type SerializableRuntimeCalendarDuration = StoredCalendarDuration;

/** An angle, as its size in degrees (V30 §13). */
export type SerializableRuntimeAngle = StoredAngle;

/** A local calendar date without a zone (V30 §35). */
export interface SerializableRuntimeDate extends DateFields {
  readonly kind: "date";
}

/** A local clock time without a zone. */
export interface SerializableRuntimeTime extends TimeFields {
  readonly kind: "time";
}

/** A local date and clock time without a zone; it follows the player's zone. */
export interface SerializableRuntimeDateTime extends DateTimeFields {
  readonly kind: "datetime";
}

/** A fixed moment, in whole milliseconds since 1970-01-01T00:00:00Z. */
export interface SerializableRuntimeAbsoluteDateTime {
  readonly kind: "absoluteDateTime";
  readonly epochMilliseconds: number;
}

export type SerializableRuntimeTemporal =
  | SerializableRuntimeDate
  | SerializableRuntimeTime
  | SerializableRuntimeDateTime
  | SerializableRuntimeAbsoluteDateTime;

/** An opaque script handle for one asynchronous timer record. */
export interface SerializableTimerHandle {
  readonly kind: "timerHandle";
  readonly timerId: number;
}

/** An opaque script handle for one audio or video playback record. */
export interface SerializableMediaHandle {
  readonly kind: "mediaHandle";
  readonly mediaId: number;
}

/** The opaque identifier of one permanent button, as `showPermanentButton` gives it. */
export interface SerializablePermanentButtonHandle {
  readonly kind: "permanentButtonHandle";
  readonly buttonId: number;
}

/**
 * An opaque script handle for one shown message, as a result-bearing `say` gives it: its ID is the sequence of that
 * `say` event. The message's current text is the snapshot's live record for it, which every copy of the handle reads.
 */
export interface SerializableMessageHandle {
  readonly kind: "messageHandle";
  readonly messageId: number;
}

/** An opaque script handle for the default camera's view, the snapshot's `cameraView`. */
export interface SerializableCameraViewHandle {
  readonly kind: "cameraView";
}

/**
 * A reference to a file of the project, which a transfer starts at its top, as `script(path)` makes it. It is that of the
 * file with its lasting ID, whatever the path, which is the name the file had last; without an ID, of the file at the
 * path (ADR 0040). Whether that file exists is checked where a transfer uses it.
 */
export interface SerializableScriptReference {
  readonly kind: "script";
  readonly path: string;
  readonly lastingId?: string;
}

/**
 * A regex (V30 §8): its RE2 pattern and its flags, any of `i`, `m`, and `s` in that order. It is immutable plain data,
 * valid within the regex limits; a search compiles it, and the compiled program is only a cache.
 */
export interface SerializableRegex {
  readonly kind: "regex";
  readonly source: string;
  readonly flags: string;
}

export interface SerializableRuntimeProperty {
  readonly name: string;
  value: SerializableRuntimeValue;
}

export type SerializableRuntimeValue =
  | SerializableRuntimeScalar
  | SerializableRuntimeList
  | SerializableRuntimeObject
  | SerializableRuntimeSet
  | SerializableRuntimeDict
  | SerializableRuntimeRange
  | SerializableRuntimeDuration
  | SerializableRuntimeCalendarDuration
  | SerializableRuntimeAngle
  | SerializableRuntimeTemporal
  | SerializableTimerHandle
  | SerializableMediaHandle
  | SerializablePermanentButtonHandle
  | SerializableMessageHandle
  | SerializableCameraViewHandle
  | SerializableSpeakerReference
  | SerializableScriptReference
  | SerializableRegex;
