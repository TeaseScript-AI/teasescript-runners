import type { SerializableRuntimeValue } from "../../../src/index.js";
import { textSha256 } from "../../../src/text-hash.js";
import type { SaveRead } from "../../../src/generated-route.js";
import type { HistoryMarks } from "../../debug/debug-history-marks.js";
import { capturedMediaReferences } from "../../media/captured-media-persistence.js";
import {
  isWellFormedCapturedMediaReference,
  validCapturedMediaRecord,
} from "../../media/captured-media.js";
import type { RecordingLink } from "../debug-recording/recording-link.js";
import { capturedMediaReferencesInData, sessionEvents } from "../kept-sessions.js";
import {
  admittedStorageEntries,
  savedValuesOf,
  storedEntries,
  storedText,
} from "../script-storage.js";
import type { MediaRecord, Payload, Refusal } from "./contract.js";
import type { Room } from "./database.js";

/** An operation the parent refuses, with its refusal code; nothing of it was written. */
export class Refused extends Error {
  override readonly name = "Refused";
  /**
   * `cause`: the save reader's own error, from which the parent's import chooses what a player reads
   * (`restoreRefusal`); it never crosses the port.
   */
  constructor(
    readonly refusal: Refusal,
    cause?: unknown,
  ) {
    super(`Refused: ${refusal}`, cause === undefined ? undefined : { cause });
  }
}

/**
 * The build the parent page binds and reads keeps against, by the code its host's manifest names
 * (`build-authority.ts`).
 */
export interface BuildAuthority {
  /** The build's kept identity text. */
  readonly identity: string;
  /** Verifies a save's text: envelope, identity and checksum. `wrongBuild` refuses one of other code, else `malformed`. */
  openSave(save: string): OpenedSave | SaveRefused;
  /**
   * The kept revision at which each room refused its session while this build was bound (`teasescript-frame-prepared`):
   * `keptOffer` offers no Continue for that room at that revision. It says nothing of the same save anywhere else.
   */
  readonly refusedAt: Map<Room, number>;
}

/** A save the reader refused, with the reader's error where it raised one. */
type SaveRefused = { readonly refusal: "wrongBuild" | "malformed"; readonly error?: unknown };

/**
 * Whether `keptOffer` offers Continue for `session` on `build`: the export's session offer takes it.
 */
export const continuable = (...of: Parameters<typeof keptOffer>): boolean =>
  keptOffer(...of).entry === "continue";

/**
 * What the hallway offers for `session`, kept in `room` at `keptRevision`, on `build` (#5853): Continue for a session of
 * this build, not ended by its events, that its room did not refuse, whose save `build` opens and whose session did not
 * end there; else Start, with why a session that has not ended cannot continue (`outdated`), as the Playroom's own start
 * page said it.
 */
export function keptOffer(
  build: BuildAuthority,
  room: Room,
  keptRevision: number,
  session: { readonly identity: string; readonly save: string; readonly ended: boolean } | null,
): { readonly entry: "continue" } | { readonly entry: "start"; readonly outdated: string | null } {
  if (session === null || session.ended) return { entry: "start", outdated: null };
  if (session.identity !== build.identity)
    return { entry: "start", outdated: "The session was kept with another build of this Tease." };
  const opened =
    build.refusedAt.get(room) === keptRevision
      ? ({ refusal: "malformed" } as const)
      : build.openSave(session.save);
  if ("refusal" in opened)
    return {
      entry: "start",
      outdated: `This Playroom can't read this session (${opened.refusal}).`,
    };
  return opened.ended ? { entry: "start", outdated: null } : { entry: "continue" };
}

/**
 * A save's text read once against the build's code, its state parsed and not decoded: that state's next event sequence,
 * the files it knows as stored, and whether its session ended (halted or failed), which no Continue goes on with.
 */
export interface OpenedSave extends SaveRead {
  readonly nextEventSequence: number;
  readonly storedFiles: readonly string[];
  readonly ended: boolean;
}

/**
 * A keep checked before its transaction, which compares it with what is retained.
 */
export interface KeepCandidate {
  readonly kind: "start" | "append";
  readonly from: number;
  /**
   * An append's base kept revision, which must be the selected one; on a start, the one it replaces, which must still be
   * selected, or `null` where nothing binds it. A hosted keep's is the one its lifetime may write at (`selection-gate.ts`).
   */
  readonly base: number | null;
  /** The keys of `values` its run changed, which alone are written; an import's session replaces them all. */
  readonly changed: readonly string[];
  readonly identity: string | null;
  readonly save: string;
  readonly events: readonly string[];
  /** The first and last of the new events' sequences; `null` with no new events. */
  readonly sequences: { readonly first: number; readonly last: number } | null;
  /** The save's next event sequence: every retained and new event must lie below it. */
  readonly next: number;
  readonly marks: HistoryMarks;
  readonly recording: RecordingLink | null;
  /** The files the save's state knows as stored and those the frame staged for it: each must be stored, and becomes selected. */
  readonly required: readonly string[];
  /** The file references the save and its new events name besides: each stored file among them becomes selected. */
  readonly named: readonly string[];
  /** The saved values the save holds, by key, as the store keeps each one's text. */
  readonly values: ReadonlyMap<string, string>;
  readonly digest: string;
  /** The save as `build` opened it, which an import's review decodes without parsing it again. */
  readonly opened: OpenedSave;
}

/**
 * The keep `payload` admitted against `build`: an identity that is the build's, a save whose text its reader verifies,
 * new events that are interpreter events in increasing sequence below the save's next one, files the save or its events
 * name. Throws `Refused` otherwise.
 */
export function keepCandidate(payload: Payload<"keep">, build: BuildAuthority): KeepCandidate {
  const { kind, from, base, changed, identity, save, events, marks, recording, files } = payload;
  if ((kind === "start" && identity === null) || (identity !== null && identity !== build.identity))
    throw new Refused("wrongBuild");
  // The Playroom's saves escape a lone surrogate (`JSON.stringify`); one left in the text would hash as U+FFFD does
  // (`textSha256`), so that two saves shared a digest.
  if (!save.isWellFormed()) throw new Refused("malformed");
  const read = build.openSave(save);
  if ("refusal" in read) throw new Refused(read.refusal, read.error);
  const next = read.nextEventSequence;
  const parsed: unknown[] = [];
  for (const event of events) {
    try {
      parsed.push(JSON.parse(event));
    } catch {
      throw new Refused("malformed");
    }
  }
  const checked = sessionEvents(parsed);
  if (checked === null) throw new Refused("malformed");
  const sequences =
    checked.length === 0
      ? null
      : { first: checked[0]!.sequence, last: checked[checked.length - 1]!.sequence };
  if (sequences !== null && sequences.last >= next) throw new Refused("malformed");
  // Read from the parsed save and events, so that a reference their text escapes is named too.
  const named = capturedMediaReferencesInData(read.state, parsed);
  const required = new Set(read.storedFiles);
  for (const reference of files) {
    if (!named.has(reference)) throw new Refused("malformed");
    required.add(reference);
  }
  for (const reference of required) named.delete(reference);
  const values = savedValuesOf(read.state);
  if (values === null) throw new Refused("malformed");
  return {
    kind,
    from,
    base,
    changed,
    identity,
    save,
    events,
    sequences,
    next,
    marks,
    recording,
    required: [...required],
    named: [...named],
    values,
    // The save's checksum, which the reader verified and which fixes its whole text, so that the digest's text holds no
    // escaped copy of it and the save is hashed once.
    digest: digestOf([
      "keep",
      kind,
      from,
      base,
      changed,
      identity,
      read.checksum,
      events,
      marks,
      recording,
      files,
    ]),
    opened: read,
  };
}

/**
 * A saved value's edit checked before its transaction: valid script storage, with the files the frame staged for it,
 * which must be stored, and the other file references it names.
 */
export interface ValueCandidate {
  readonly rows: readonly [string, ...string[]];
  readonly value: string | null;
  /** The value the edit started from, which must still be the stored one; `null` for none. */
  readonly expected: SerializableRuntimeValue;
  readonly required: readonly string[];
  readonly named: readonly string[];
  readonly digest: string;
}

export function valueCandidate(payload: Payload<"values.edit">): ValueCandidate {
  const { rows, value, expected, files } = payload;
  const [key] = rows;
  const shown = expected === null ? null : storedEntries([[key, expected]])[0];
  if (shown === undefined) throw new Refused("malformed");
  const named = new Set<string>();
  if (value !== null) {
    let stored: unknown;
    try {
      stored = JSON.parse(value);
    } catch {
      throw new Refused("malformed");
    }
    if (
      typeof stored !== "object" ||
      stored === null ||
      !("v" in stored) ||
      stored.v !== 1 ||
      !("value" in stored)
    )
      throw new Refused("malformed");
    let entries;
    try {
      entries = admittedStorageEntries([{ key, value: stored.value }]);
    } catch {
      throw new Refused("malformed");
    }
    // The stored text is the canonical one the browser's local provider writes, so that equal values compare equal;
    // a field beside `v` and `value` makes it another text.
    if (storedText(entries[0]!.value) !== value) throw new Refused("malformed");
    for (const reference of capturedMediaReferences(entries[0]!.value)) named.add(reference);
  }
  for (const reference of files) if (!named.delete(reference)) throw new Refused("malformed");
  return {
    rows,
    value,
    expected: shown === null ? null : shown.value,
    required: files,
    named: [...named],
    digest: digestOf(["values.edit", rows, value, expected, files]),
  };
}

/** A file to stage: its record without the bytes, its bytes, and their digest, which identifies its contents. */
export interface StageCandidate {
  readonly record: Omit<MediaRecord, "data">;
  readonly bytes: ArrayBuffer;
  readonly contentDigest: string;
  readonly digest: string;
}

export async function stageCandidate(payload: Payload<"media.stage">): Promise<StageCandidate> {
  const { record } = payload;
  // The captured-media reader's checks, under a namespace of its own: the record's namespace is the port's scope.
  if (
    !isWellFormedCapturedMediaReference(record.reference) ||
    validCapturedMediaRecord({ ...record, namespace: "" }, "", record.reference) === null
  )
    throw new Refused("malformed");
  const bytes = await record.data.arrayBuffer();
  const contentDigest = bytesDigest(new Uint8Array(bytes));
  const { data: _data, ...fields } = record;
  return {
    record: fields,
    bytes,
    contentDigest,
    digest: digestOf(["media.stage", fields, contentDigest]),
  };
}

/** The digest of what an operation asks, which a reused operation id must repeat exactly. */
export function digestOf(asked: unknown): string {
  return textSha256(JSON.stringify(asked));
}

/**
 * A digest that tells two files' bytes apart: the SHA-256 of their text read one byte to a character (`textSha256`,
 * which a plain-HTTP page has where `crypto.subtle` is not).
 */
function bytesDigest(bytes: Uint8Array): string {
  let text = "";
  // A part at a time: a whole photo spread into one call would pass the native argument limit.
  for (let start = 0; start < bytes.length; start += 8192)
    text += String.fromCharCode(...bytes.subarray(start, start + 8192));
  return textSha256(text);
}
