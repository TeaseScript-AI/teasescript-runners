import type { SerializableRuntimeValue } from "../../../src/index.js";
import { textSha256 } from "../../../src/text-hash.js";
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
 * The build the parent reads keeps against, from the host's plan and table alone (`build-authority.ts`): its kept
 * identity text, and its readers of a save's text, each of which opens it at once (`OpenedSave`) or gives the refusal
 * of a save the Playroom's own reader refuses: `wrongBuild` for one of other code, else `malformed`.
 */
export interface BuildAuthority {
  readonly identity: string;
  /** Verifies a save's text (envelope, identity, checksum) and selects its form; `admit` decodes it. */
  openSave(save: string): OpenedSave | SaveRefused;
  /** As `openSave`, for a keep, a capture of the frame's live session. */
  openKeep(save: string): OpenedSave | SaveRefused;
}

type SaveRefusal = "wrongBuild" | "malformed";
/** A save the reader refused, with the reader's error where it raised one. */
export type SaveRefused = { readonly refusal: SaveRefusal; readonly error?: unknown };

/**
 * The reader's admission of a save to a runner, as a restore checks it: whether the session it holds ended (halted or
 * failed), which no Continue goes on with, or the refusal; it rejects where it could not decide (its form did not load).
 * Not a live keep's check (`OpenedSave.check`), which takes the capture of the session that plays; an import's review
 * and Clear's take this one (#5792, 78816 on #5800).
 */
export interface SaveAdmission {
  /** Admits `save`, its text or the read a keep opened (`KeepCandidate.opened`). */
  admitSave(save: string | OpenedSave): Promise<SaveRefused | { readonly ended: boolean }>;
}

/**
 * Whether `keptOffer` offers Continue for `session` on `build`, an admission that rejects counting as none: Clear's review
 * and the export's session offer take it.
 */
export async function continuable(
  build: Pick<BuildAuthority, "identity"> & SaveAdmission,
  session: { readonly identity: string; readonly save: string; readonly ended: boolean } | null,
): Promise<boolean> {
  const offer = await keptOffer(build, session).catch(() => null);
  return offer?.entry === "continue";
}

/**
 * What the hallway offers for `session` on `build` (#5853): Continue for a session of this build, not ended by its
 * events, whose save `build` admits as a restore and whose session did not end there; else Start, with why a
 * session that has not ended cannot continue (`outdated`), as the Playroom's own start page said it. Rejects with
 * the admission's rejection where it could not decide: no offer.
 */
export async function keptOffer(
  build: Pick<BuildAuthority, "identity"> & SaveAdmission,
  session: { readonly identity: string; readonly save: string; readonly ended: boolean } | null,
): Promise<
  { readonly entry: "continue" } | { readonly entry: "start"; readonly outdated: string | null }
> {
  if (session === null || session.ended) return { entry: "start", outdated: null };
  if (session.identity !== build.identity)
    return { entry: "start", outdated: "The session was kept with another build of this Tease." };
  const admitted = await build.admitSave(session.save);
  if ("refusal" in admitted)
    return {
      entry: "start",
      outdated: `This Playroom can't read this session (${admitted.refusal}).`,
    };
  return admitted.ended ? { entry: "start", outdated: null } : { entry: "continue" };
}

/**
 * A save's text parsed once against the build's code: its state's next event sequence and the files it knows as
 * stored, as the state holds them, and the check of that state by the form that reads it, which may wait for the debug
 * table: `null`, or the refusal.
 */
export interface OpenedSave {
  readonly nextEventSequence: number;
  readonly storedFiles: readonly string[];
  /** The save's state as parsed, not yet decoded. */
  readonly state: unknown;
  /** The save's checksum, which the reader verified: `"sha256:"` and the SHA-256 of the text before it. */
  readonly checksum: string;
  check(): Promise<SaveRefused | null>;
  /** Its admission as a restore checks it (`SaveAdmission`), from this read. */
  admit(): Promise<SaveRefused | { readonly ended: boolean }>;
}

/**
 * A keep checked as far as it can be at once, `checked` the rest of its save's check: the transaction compares it with
 * what is retained.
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
  /** The save as `build` opened it, which an import's review admits without reading it again. */
  readonly opened: OpenedSave;
  /** Rejects with `Refused` where the form of the build that reads the save is unavailable. */
  readonly checked: Promise<void>;
}

/**
 * The keep `payload` admitted against `build`: an identity that is the build's, a save whose text its reader verifies,
 * new events that are interpreter events in increasing sequence below the save's next one, files the save or its events
 * name. Throws `Refused` otherwise; the form that reads its save is asked in `checked`.
 */
export function keepCandidate(payload: Payload<"keep">, build: BuildAuthority): KeepCandidate {
  const { kind, from, base, changed, identity, save, events, marks, recording, files } = payload;
  if ((kind === "start" && identity === null) || (identity !== null && identity !== build.identity))
    throw new Refused("wrongBuild");
  // The Playroom's saves escape a lone surrogate (`JSON.stringify`); one left in the text would hash as U+FFFD does
  // (`textSha256`), so that two saves shared a digest.
  if (!save.isWellFormed()) throw new Refused("malformed");
  const read = build.openKeep(save);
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
  // Read from the decoded save and events, so that a reference their text escapes is named too.
  const named = capturedMediaReferencesInData(read.state, parsed);
  const required = new Set(read.storedFiles);
  for (const reference of files) {
    if (!named.has(reference)) throw new Refused("malformed");
    required.add(reference);
  }
  for (const reference of required) named.delete(reference);
  const values = savedValuesOf(read.state);
  if (values === null) throw new Refused("malformed");
  const stateChecked = read.check().then((refused) => {
    if (refused !== null) throw new Refused(refused.refusal, refused.error);
  });
  // Awaited by the transaction's caller; one refused before it is not.
  stateChecked.catch(() => {});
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
    checked: stateChecked,
  };
}

/**
 * A saved value's edit checked before its transaction: valid script storage, with the files the frame staged for it,
 * which must be stored, and the other file references it names.
 */
export interface ValueCandidate {
  readonly key: string;
  readonly value: string | null;
  /** The value the edit started from, which must still be the stored one; `null` for none. */
  readonly expected: SerializableRuntimeValue;
  readonly required: readonly string[];
  readonly named: readonly string[];
  readonly digest: string;
}

export function valueCandidate(payload: Payload<"values.edit">): ValueCandidate {
  const { key, value, expected, files } = payload;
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
    key,
    value,
    expected: shown === null ? null : shown.value,
    required: files,
    named: [...named],
    digest: digestOf(["values.edit", key, value, expected, files]),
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
