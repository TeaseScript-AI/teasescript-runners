import type { RuntimeScriptStorageEntrySnapshot } from "../../src/index.js";
import type { PlayerEvent } from "../runtime/runtime-adapter.js";
import { interpreterEventProblem } from "../../src/runtime/event-validation.js";
import { movedEntries } from "../../src/storage-slots.js";
import {
  admitScriptStorageEntries,
  validateScriptStorageEntries,
} from "../../src/runtime/host-data/script-storage.js";
import { serializeValidatedRuntimeJson } from "../../src/canonical-json.js";

import {
  storableCapturedMedia,
  type CapturedMediaRecord,
  type CapturedMediaRepository,
} from "../media/captured-media.js";
import type { MediaInUse } from "../media/captured-media-persistence.js";
import {
  parseEditedWhileDebugging,
  parseRewoundWhileDebugging,
  type HistoryMarks,
} from "../debug/debug-history-marks.js";
import {
  createLocalScriptStorage,
  isGeneration,
  localScriptStorageGenerations,
  type ScriptStorageGenerations,
  type ScriptStorageProvider,
} from "./script-storage.js";
import { recordingLink, type RecordingLink } from "./debug-recording/recording-link.js";
import { isReleaseName } from "../../playground/package-catalog.js";

/**
 * Where the Playroom keeps each script's session (docs/ui/playroom-ui/START-RESUME-AND-END-A-SESSION.md "Session start and user activation"), by
 * storage scope, so that a reload or a later visit in this browser continues it: its plan, its snapshot, the events
 * that led to it, its marks, and the photos only it uses, which no save stored. A scope keeps at most one session.
 */
export interface KeptSessionStore {
  /** The scope's session as stored, not yet validated, or `null`. */
  session(scope: string): Promise<StoredKeptSession | null>;
  /**
   * Stores the scope's session at once. The stored events before `eventsFrom` stay, the rest are replaced by `events`;
   * `planJson` is `null` to keep the stored plan. Rejects without a plan, or with a gap in the events; with `base`, also
   * unless the stored session's snapshot is `base.snapshotJson` (`null`: no session). With `session.replaces`, it
   * replaces whatever the scope's session holds, and the photos it does not name go in the same transaction.
   */
  publish(
    scope: string,
    session: KeptSessionUpdate,
    base?: { readonly snapshotJson: string | null },
  ): Promise<void>;
  /** The photos of every kept session, with the scope as namespace. */
  readonly media: CapturedMediaRepository;
  /** Deletes the scope's session and its photos, at once; rejects with `StagedImportPending` while an import is staged. */
  discard(scope: string): Promise<void>;
}

/**
 * A session import staged beside the scope's kept session (docs/DATA-AND-API.md#script-storage-in-the-browser), which
 * the values' head selects once it publishes `generation`. Each operation is one transaction of the store; `publish`
 * and `discard` reject with `StagedImportPending` while a scope holds one.
 */
export interface KeptImportStore {
  /** Whether the store outlives the page: only then does an import write its marker. */
  readonly durable: boolean;
  /** The scope's staged import as stored, external data until `stagedSession` checked it, or `null`. */
  staged(scope: string): Promise<StoredStage | null>;
  /**
   * One read of the scope's record in one transaction: its header first, then `plan`, run synchronously within the
   * header's request, where it may read other synchronous state (the values' head), says which parts to read on. Never
   * rejects: the step that refused, and each one after it, is `"refused"`, and what was read before it stays.
   */
  observe(scope: string, plan: (header: RecordHeader) => ObservePlan): Promise<KeptRead>;
  /**
   * Stages `update` with the photos its state and events use, adding `photos` the store does not hold yet; rejects while
   * the scope holds a staged import, and then changes nothing.
   */
  stage(scope: string, update: StageUpdate, photos: readonly CapturedMediaRecord[]): Promise<void>;
  /**
   * Stages a saved-data import's result at `generation`, that the scope keeps no session, in one record write that leaves
   * the session, its events and photos as they are; rejects while the scope holds a staged import.
   */
  stageDiscard(scope: string, generation: string): Promise<void>;
  /**
   * Runs `apply`, which must be synchronous, within one transaction that finds the scope's staged import of
   * `generation`, or none for `null`; else rejects without running it. Once `apply` returned, it resolves.
   */
  gate(scope: string, generation: string | null, apply: () => void): Promise<void>;
  /**
   * Makes the staged import of `generation`, which `selected` (run in the transaction) must confirm the values select,
   * the scope's session, with its events and photos, and deletes the session kept before and the photos only it used.
   * A staged discard deletes the scope's session, its events and photos instead. `"changed"` where no such stage stands,
   * but for a session whose snapshot is `finished`, which a finish made: then `"finished"` and nothing is written.
   */
  finish(
    scope: string,
    generation: string,
    selected: () => boolean,
    finished?: string,
  ): Promise<"finished" | "changed">;
  /**
   * Deletes the staged import of `generation`, its events and the photos it added, unless `selected` says the values
   * select it (`"kept"`); another or none stays (`"changed"`).
   */
  drop(
    scope: string,
    generation: string,
    selected: () => boolean,
  ): Promise<"dropped" | "kept" | "changed">;
  /**
   * Deletes the scope's session, a staged import included, and its photos, at once; gives the removed stage's
   * generation, if it was one the provider writes.
   */
  discardAll(scope: string): Promise<string | null>;
  /**
   * A Start's discard: only where a stage stands, of `generation` or, for `null`, the one the transaction finds, the
   * scope's whole kept state goes, as in `discardAll`, giving the removed stage's generation if it was one the provider
   * writes (`discarded`); with no stage, nothing (`"none"`); with another stage, nothing (`"changed"`). A refusal
   * rejects with `DiscardRefused`, carrying the generation read before it.
   */
  discardTarget(
    scope: string,
    generation: string | null,
  ): Promise<{ readonly discarded: string | null } | "none" | "changed">;
}

/** A record's header: its staged import's generation, as stored, and its session's snapshot, each if present. */
export interface RecordHeader {
  readonly staged: { readonly generation: unknown } | null;
  readonly session: { readonly snapshotJson: unknown } | null;
}

/** Which parts an observation reads after the header. */
export interface ObservePlan {
  readonly stage: boolean;
  readonly session: boolean;
}

/** One observation's reads, in order: `"unread"` where the plan read no further, `null` where nothing is stored. */
export interface KeptRead {
  readonly record: RecordHeader | "refused";
  readonly stage: StoredStage | null | "refused" | "unread";
  readonly session: StoredKeptSession | null | "refused" | "unread";
}

/** A Start's discard the store refused, with the staged generation its transaction read before, if any. */
export class DiscardRefused extends Error {
  override readonly name = "DiscardRefused";
  constructor(readonly generation: string | null) {
    super("The kept session could not be discarded.");
  }
}

/**
 * The generation a refused `discardTarget` read before its refusal, `null` if none; `undefined` for another error. By
 * name, as for `importStateUnreadable`: a host's stores may come from another copy of this module.
 */
export function refusedGeneration(error: unknown): string | null | undefined {
  if (!(error instanceof Error) || error.name !== "DiscardRefused" || !("generation" in error))
    return undefined;
  return typeof error.generation === "string" ? error.generation : null;
}

/** A successor's publish refused: the scope's session snapshot is not the one `base` named. */
class BaseChanged extends Error {
  override readonly name = "BaseChanged";
  constructor() {
    super("The kept session changed since it was read.");
  }
}

/**
 * A staged import as both stores read it back (`storedStage`): external data until `stagedSession` or `stagedDiscard`
 * checked it.
 */
export interface StoredStage {
  readonly generation: unknown;
  /** `"discard"` for a saved-data import's (`stagedDiscard`); `undefined` for a session; `null` for neither form. */
  readonly kind: unknown;
  readonly planJson: unknown;
  readonly snapshotJson: unknown;
  readonly marks: unknown;
  readonly photos: unknown;
  readonly added: unknown;
  readonly events: readonly unknown[];
  /** The release the import was reviewed on (#6334), as a session's (`storedRelease`). */
  readonly release?: unknown;
}

/** A staged import as `stagedSession` admits it. */
export interface StagedSession extends KeptSession {
  readonly generation: string;
}

/**
 * What `stage` stores: an imported session's plan, state, events (as `eventsJson` text) and marks, at `generation`, and
 * the release its review was made on (#6334), which its finish writes with the plan.
 */
export interface StageUpdate {
  readonly generation: string;
  readonly planJson: string;
  readonly snapshotJson: string;
  readonly eventsJson: readonly string[];
  readonly marks: HistoryMarks;
  readonly release?: string | null;
}

/** A kept session's write refused while its scope holds a staged import that is not settled. */
class StagedImportPending extends Error {
  override readonly name = "StagedImportPending";
  constructor() {
    super("The script holds an imported session that is not settled yet.");
  }
}

/** A kept-store write that cannot run: its database's connection closed for another page's upgrade. */
class KeptStoreClosed extends Error {
  override readonly name = "KeptStoreClosed";
  constructor() {
    super("Kept session storage was closed by another page.");
  }
}

/**
 * Runs `write`, whose own transaction refuses where a stage stands (`StagedImportPending`): only that refusal settles
 * the scope's import through `imports` and runs `write` once more, so an ordinary write that finds no stage reads
 * nothing first. By name: a host's session imports may come from another module copy.
 */
export async function settlingWrite<T>(
  imports: SessionImports,
  scope: string,
  write: () => Promise<T>,
): Promise<T> {
  try {
    return await write();
  } catch (error) {
    if (!(error instanceof Error) || error.name !== "StagedImportPending") throw error;
    await imports.settle(scope);
    return write();
  }
}

/** Whether `store` keeps staged imports. */
export function keepsImports<T extends KeptSessionStore>(
  store: T | undefined,
): store is T & KeptImportStore {
  return store !== undefined && "stage" in store;
}

/** A staged result that the scope keeps no session: a saved-data import's (`KeptImportStore.stageDiscard`). */
const DISCARD = "discard";

/** The staged session when its fields have their types and its session is one `keptSession` admits, else `null`. */
export function stagedSession(stored: StoredStage): StagedSession | null {
  const { generation, kind, photos, added } = stored;
  if (kind !== undefined) return null;
  if (!isGeneration(generation) || !isReferenceList(photos) || !isReferenceList(added)) return null;
  const session = keptSession(stored);
  return session === null ? null : { ...session, generation };
}

/** A staged discard's generation, which both stores read back only in its exact form (`stagedForm`); else `null`. */
export function stagedDiscard(stored: StoredStage): string | null {
  return stored.kind === DISCARD && isGeneration(stored.generation) ? stored.generation : null;
}

/**
 * Which form a stored stage has: a discard is exactly `{ generation, kind: "discard" }`, a session has no `kind`; any
 * other tag is damaged data, which no reader takes for either and no settlement deletes or installs. Both stores write
 * a stage from its own fields, so no field a caller adds reaches it. A session's own fields are `stagedSession`'s to
 * check (#4959).
 */
function stagedForm(staged: Readonly<Record<string, unknown>>): "discard" | "session" | null {
  if (!("kind" in staged)) return "session";
  const { generation, kind, ...rest } = staged;
  return kind === DISCARD && isGeneration(generation) && Object.keys(rest).length === 0
    ? "discard"
    : null;
}

const isReferenceList = (value: unknown): value is readonly string[] =>
  Array.isArray(value) && value.every((item) => typeof item === "string");

/**
 * A kept session together with saved values of its own, by storage scope: the debug room of each script (DEBUGGER.md
 * "Debug room"), whose photos the store's `media` holds under the same references as the photos they were copied from.
 * A room is created and discarded as a whole; its session can also be discarded alone.
 */
export interface KeptRoomStore extends KeptSessionStore {
  /** The scope's room, with whether it keeps a session, or `null` without one; rejects when the store cannot be read. */
  read(scope: string): Promise<{ readonly session: boolean } | null>;
  /**
   * Creates the scope's room with `entries` as its saved values and `photos` stored under their references; rejects
   * when the scope already has a room, or with an invalid entry, and then changes nothing.
   */
  create(
    scope: string,
    entries: readonly RuntimeScriptStorageEntrySnapshot[],
    photos: readonly CapturedMediaRecord[],
  ): Promise<void>;
  /** The room's saved values, as script storage; every operation rejects once the room is gone. */
  values(scope: string): ScriptStorageProvider;
  /** Deletes the scope's session, at once; the room keeps its saved values and photos. */
  discardSession(scope: string): Promise<void>;
}

/**
 * The state a reload continues: the plan the session runs, its snapshot, the events that led to it, and its marks; with
 * `recording`, its cut in Debug's recording, which only a Continue reads.
 */
export interface KeptSession {
  readonly planJson: string;
  readonly snapshotJson: string;
  readonly events: readonly PlayerEvent[];
  readonly marks: HistoryMarks;
  readonly recording?: RecordingLink;
  /** The release of its package the session started on (#6334); absent for a package without releases. */
  readonly release?: string;
}

/** A session read back from storage: external data until `keptSession` validated it. */
export interface StoredKeptSession {
  readonly planJson: unknown;
  readonly snapshotJson: unknown;
  readonly events: readonly unknown[];
  readonly marks: unknown;
  readonly recording?: unknown;
  readonly release?: unknown;
}

interface KeptSessionWrite {
  readonly planJson: string | null;
  /** The session's release, written with its plan: where `planJson` is `null`, the stored one stays. */
  readonly release?: string | null;
  readonly snapshotJson: string;
  readonly eventsFrom: number;
  readonly events: readonly PlayerEvent[];
  /** The engine's JSON of each of `events` (`serializeValidatedRuntimeJson`), which a store keeping text writes. */
  readonly eventsJson: readonly string[];
  readonly marks: HistoryMarks;
  /** The keep's cut in Debug's recording, where it has one; written with the session, which an absent one clears. */
  readonly recording?: RecordingLink;
}

/**
 * A session's write. With `replaces`, a first save, from event 0: in the publish's own transaction, everything else the
 * scope keeps goes, as `discard` deletes it, but the photos `replaces` names, and the stored plan where `planJson` is
 * `null`. Not for a room's store, whose `media` holds its saved photos.
 */
export type KeptSessionUpdate = KeptSessionWrite &
  (
    | { readonly replaces?: undefined }
    | { readonly eventsFrom: 0; readonly replaces: { readonly photos: readonly string[] } }
  );

/**
 * The stored session when its fields have their types and its events are interpreter events in increasing sequence
 * (`interpreterEventProblem`), else `null`. Restoring validates the snapshot against the plan. A cut in Debug's
 * recording that is not one (`recordingLink`) leaves the session without it. A stored release is read as
 * `storedRelease` reads it.
 */
export function keptSession(stored: StoredKeptSession): KeptSession | null {
  const { planJson, snapshotJson, marks } = stored;
  if (typeof planJson !== "string" || typeof snapshotJson !== "string") return null;
  const release = storedRelease(stored.release);
  if (release === undefined) return null;
  const events = sessionEvents(stored.events);
  if (events === null || !isRecord(marks)) return null;
  const recording = recordingLink(stored.recording);
  try {
    return {
      planJson,
      snapshotJson,
      events,
      marks: {
        editedWhileDebugging: parseEditedWhileDebugging(marks["editedWhileDebugging"] ?? null),
        rewoundWhileDebugging: parseRewoundWhileDebugging(marks["rewoundWhileDebugging"] ?? null),
      },
      ...(recording === null ? {} : { recording }),
      ...(release === null ? {} : { release }),
    };
  } catch {
    return null;
  }
}

/**
 * The one reading of a kept session's stored release (#6334), for the session and its lookup alike: absent, a keep from
 * before releases or of a package without them (`null`); a name the host makes (`isReleaseName`); any other value is no
 * session (`undefined`).
 */
function storedRelease(value: unknown): string | null | undefined {
  if (value === undefined) return null;
  return typeof value === "string" && isReleaseName(value) ? value : undefined;
}

/**
 * The events that led to a session read back from outside, when each is an interpreter event (`interpreterEventProblem`)
 * and their sequence increases, else `null`.
 */
export function sessionEvents(events: readonly unknown[]): readonly PlayerEvent[] | null {
  let sequence = 0;
  for (const event of events) {
    if (interpreterEventProblem(event) !== null) return null;
    // EVIDENCE: validation: interpreterEventProblem accepted the event, with its sequence, above.
    const next = (event as PlayerEvent).sequence;
    if (next <= sequence) return null;
    sequence = next;
  }
  // EVIDENCE: validation: the loop above proved each event an interpreter event in increasing sequence.
  return events as readonly PlayerEvent[];
}

/** Whether `event` ends its session, so that nothing continues it: the engine ends one with `exit` or `runtimeFailure`. */
export function endsSession(event: PlayerEvent): boolean {
  return event.kind === "exit" || event.kind === "runtimeFailure";
}

// A reference as `CapturedMediaStore` hands it out (`captured-media.ts`), anywhere in JSON text.
const REFERENCES_IN_TEXT =
  /captured-media:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}:[1-9][0-9]{0,15}/gu;

/**
 * The references in `data`, decoded JSON values, as `capturedMediaReferencesIn` finds them in their text: in each
 * string and key, also one its text spelt with an escape.
 */
export function capturedMediaReferencesInData(...data: readonly unknown[]): Set<string> {
  const found = new Set<string>();
  const scan = (text: string) => {
    for (const [reference] of text.matchAll(REFERENCES_IN_TEXT)) found.add(reference);
  };
  const pending: unknown[] = [];
  for (const value of data) pending.push(value);
  while (pending.length > 0) {
    const value = pending.pop();
    if (typeof value === "string") scan(value);
    else if (Array.isArray(value)) for (const element of value) pending.push(element);
    else if (typeof value === "object" && value !== null)
      for (const [key, element] of Object.entries(value)) {
        scan(key);
        pending.push(element);
      }
  }
  return found;
}

/**
 * The photos the session a store keeps for a scope uses, a staged import's included, which stay stored while it does;
 * without a store, none. A read that refuses rejects, so a sweep defers; so does a page-memory store while a marker
 * names a durable stage of the scope, or the markers cannot be read (`imports`' observation).
 */
export function keptPhotoReferences(
  store: KeptSessionStore | undefined,
  imports?: SessionImports,
): MediaInUse | undefined {
  return (
    store &&
    (async (scope) => {
      if (imports === undefined)
        return capturedMediaReferencesIn(
          await store.session(scope),
          keepsImports(store) ? await store.staged(scope) : null,
        );
      const seen = await imports.observe(scope, "references");
      if (unknownDurable(seen) || seen.stage === "refused" || seen.session === "refused")
        throw new StagedImportPending();
      return capturedMediaReferencesIn(seen.session, seen.stage);
    })
  );
}

/**
 * One observation of a scope (docs/DATA-AND-API.md#session-transfer): the import marker names read first, then the
 * record in one transaction, with the values' head read inside it where a decision needs it. Each part is what was read,
 * `"refused"` where its read, or an earlier one of the transaction, refused, or `"unread"` where no decision needed it.
 */
export interface Observation {
  readonly scope: string;
  readonly durable: boolean;
  readonly markers: readonly string[] | "refused";
  readonly record: RecordHeader | "refused";
  /** The generation the head publishes, `null` for the original layout. */
  readonly head: string | null | "refused" | "unread";
  readonly stage: StoredStage | null | "refused" | "unread";
  readonly session: StoredKeptSession | null | "refused" | "unread";
}

/** What an observation is for: a reader's offer, a sweep's references, or a writer's settlement. */
export type ObservationNeeds = "offer" | "references" | "settle";

/** The staged generation the observation read, `null` for a stage without a usable one, `undefined` for no stage or none read. */
export function stagedGeneration(seen: Observation): string | null | undefined {
  if (seen.record === "refused" || seen.record.staged === null) return undefined;
  const { generation } = seen.record.staged;
  return isGeneration(generation) ? generation : null;
}

/** Whether the head the observation read selects its stage: `"unknown"` where the head could not be read. */
export function selection(seen: Observation): boolean | "unknown" {
  const generation = stagedGeneration(seen);
  if (generation === undefined || generation === null) return false;
  if (seen.head === "refused" || seen.head === "unread") return "unknown";
  return seen.head === generation;
}

/** Whether a page-memory store's observation cannot rule out a durable import: a marker is there, or none can be read. */
export function unknownDurable(seen: Observation): boolean {
  return !seen.durable && (seen.markers === "refused" || seen.markers.length > 0);
}

/** A whole-values replacement or a predecessor's settlement refused: the scope's import state cannot be read. */
class ImportStateUnreadable extends Error {
  override readonly name = "ImportStateUnreadable";
  constructor() {
    super("The script's import state cannot be read.");
  }
}

/** Whether `error` is an `ImportStateUnreadable`, by name: a host's session imports may come from another module copy. */
export function importStateUnreadable(error: unknown): boolean {
  return error instanceof Error && error.name === "ImportStateUnreadable";
}

/**
 * Session imports of a kept-session store whose scopes' values `generations` publish (docs/DATA-AND-API.md#session-transfer):
 * the observation every decision about an import takes, the stage, the commit that publishes its generation, and the
 * writes that settle it, each checking its target again in its own transaction.
 */
export interface SessionImports {
  /** Whether the store outlives the page. */
  readonly durable: boolean;
  /** A fresh generation for an import's values. */
  reserve(): string;
  /** One observation of the scope for `needs`; never rejects. */
  observe(scope: string, needs: ObservationNeeds): Promise<Observation>;
  /**
   * Removes each marker the observation read before its record whose generation has no stage in it; a page-memory store
   * proves nothing of durable data, so then nothing goes.
   */
  retire(seen: Observation): void;
  stage(scope: string, update: StageUpdate, photos: readonly CapturedMediaRecord[]): Promise<void>;
  /** A saved-data import's discard of the scope's session (`KeptImportStore.stageDiscard`). */
  stageDiscard(scope: string, generation: string): Promise<void>;
  /**
   * The commit: within the gate of the staged import of `generation`, runs `check`, which throws to refuse it, then
   * replaces the scope's values with `entries` at that generation, marked where the store is durable.
   */
  commit(
    scope: string,
    generation: string,
    entries: readonly RuntimeScriptStorageEntrySnapshot[],
    check: () => void,
  ): Promise<void>;
  /**
   * The store's `finish` of a selected `generation`, `finished` its checkpoint once finished; then its marker goes, where
   * its removal is not refused.
   */
  finish(scope: string, generation: string, finished?: string): Promise<"finished" | "changed">;
  /** Drops the staged import of `generation` unless the values select it; once dropped, its marker goes, as `finish`'s. */
  drop(scope: string, generation: string): Promise<"dropped" | "kept" | "changed">;
  /**
   * Finishes the import the values select, or drops one they do not, each checked in its transaction; rejects with
   * `ImportStateUnreadable` where the observation cannot decide, or with the write's refusal.
   */
  settle(scope: string): Promise<void>;
  /**
   * A Start's discard (`KeptImportStore.discardTarget`); once its stage is gone, the marker of the stage it removed
   * goes, and those the observation read before it. A marker whose removal is refused stays for a later observation to
   * retire, which `finish` and `drop` leave alike.
   */
  discardTarget(
    scope: string,
    generation: string | null,
  ): Promise<"discarded" | "none" | "changed">;
  /** The explicit discard of the Stop and of a state that cannot be kept: the scope's session, a staged import included. */
  discard(scope: string): Promise<void>;
  /** A whole-values replacement: settles the scope's import, then replaces the values where none is staged. */
  replaceValues(
    scope: string,
    entries: readonly RuntimeScriptStorageEntrySnapshot[],
  ): Promise<void>;
}

export function sessionImports(
  store: KeptSessionStore & KeptImportStore,
  generations: ScriptStorageGenerations,
): SessionImports {
  const published = (scope: string): string | null | "refused" => {
    try {
      return generations.published(scope);
    } catch {
      return "refused";
    }
  };
  // The original layout's head publishes `null`, which selects no stage.
  const selects = (scope: string, generation: string) => () =>
    generations.published(scope) === generation;
  const markers = (scope: string): readonly string[] | "refused" => {
    try {
      return generations.markers(scope);
    } catch {
      return "refused";
    }
  };
  const unmark = (scope: string, generation: string) => {
    if (!store.durable) return;
    try {
      generations.unmark(scope, generation);
    } catch {
      // A marker that stays is removed by a later observation that finds no stage of its generation.
    }
  };
  // In page memory, or where the kept store cannot be opened (`unseen`), a replacement admits no durable import it cannot
  // see: a committed import that owes its finish has its marker (ruling 45066).
  const admitsReplacement = (scope: string, unseen = !store.durable) => {
    const names = markers(scope);
    if (unseen && (names === "refused" || names.length > 0)) throw new StagedImportPending();
  };
  const imports: SessionImports = {
    durable: store.durable,
    reserve: () => generations.reserve(),
    async observe(scope, needs) {
      // Read before the record. `retire` removes only markers of these names: one written after the record read can
      // name a stage that read missed.
      const names = markers(scope);
      const reads: { head: Observation["head"] } = { head: "unread" };
      const read = await store.observe(scope, (header) => {
        const staged = header.staged !== null;
        const marked = names === "refused" || names.length > 0;
        // With no stage and no marker, the head decides nothing.
        if (needs !== "references" && (staged || (needs === "offer" && marked)))
          reads.head = published(scope);
        const { head } = reads;
        if (needs === "settle") return { stage: false, session: false };
        if (needs === "references") return { stage: true, session: true };
        const generation = header.staged?.generation;
        const selected = staged && typeof head === "string" && head === generation;
        const unknown = staged && (head === "refused" || head === "unread");
        return { stage: selected, session: !selected && !unknown };
      });
      return {
        scope,
        durable: store.durable,
        markers: names,
        record: read.record,
        head: read.record === "refused" ? "unread" : reads.head,
        stage: read.stage,
        session: read.session,
      };
    },
    retire(seen) {
      if (!seen.durable || seen.record === "refused" || seen.markers === "refused") return;
      const standing = stagedGeneration(seen);
      for (const marked of seen.markers) if (marked !== standing) unmark(seen.scope, marked);
    },
    stage: (scope, update, photos) => store.stage(scope, update, photos),
    stageDiscard: (scope, generation) => store.stageDiscard(scope, generation),
    commit: (scope, generation, entries, check) =>
      store.gate(scope, generation, () => {
        check();
        if (!store.durable) admitsReplacement(scope);
        generations.replaceAt(scope, generation, entries, store.durable);
      }),
    async finish(scope, generation, finished) {
      const result = await store.finish(scope, generation, selects(scope, generation), finished);
      if (result === "finished") unmark(scope, generation);
      return result;
    },
    async drop(scope, generation) {
      const result = await store.drop(scope, generation, selects(scope, generation));
      if (result === "dropped") unmark(scope, generation);
      return result;
    },
    async settle(scope) {
      const seen = await imports.observe(scope, "settle");
      if (seen.record === "refused" || unknownDurable(seen)) throw new ImportStateUnreadable();
      const generation = stagedGeneration(seen);
      if (generation === undefined) return imports.retire(seen);
      const selected = selection(seen);
      if (generation === null || selected === "unknown") throw new ImportStateUnreadable();
      const result = selected
        ? await imports.finish(scope, generation)
        : await imports.drop(scope, generation);
      // The stage changed meanwhile: another page settles it, or a later settlement does.
      if (result !== "finished" && result !== "dropped") throw new ImportStateUnreadable();
      imports.retire(seen);
    },
    async discardTarget(scope, generation) {
      const names = markers(scope);
      const result = await store.discardTarget(scope, generation);
      if (typeof result === "string") return result;
      // The record is gone: no stage of the one it removed, nor of a marker read before it, stands.
      if (result.discarded !== null) unmark(scope, result.discarded);
      if (names !== "refused") for (const marked of names) unmark(scope, marked);
      return "discarded";
    },
    async discard(scope) {
      const names = markers(scope);
      const removed = await store.discardAll(scope);
      // The record is gone: no stage of a marker read before it, nor of the one it removed, stands.
      if (removed !== null) unmark(scope, removed);
      if (names !== "refused") for (const marked of names) unmark(scope, marked);
    },
    async replaceValues(scope, entries) {
      const replace = () => {
        admitsReplacement(scope);
        generations.replaceAt(scope, generations.reserve(), entries, false);
      };
      try {
        await settlingWrite(imports, scope, () => store.gate(scope, null, replace));
      } catch (error) {
        if (!(error instanceof KeptStoreClosed)) throw error;
        admitsReplacement(scope, true);
        generations.replaceAt(scope, generations.reserve(), entries, false);
      }
    },
  };
  return imports;
}

/**
 * The browser-local values of `scope` in `storage`, whose whole-values replacements go through the session imports of
 * `store` over the same storage, with those imports: what a Playroom of the script takes as `scriptStorage` and
 * `sessionImports`.
 */
export function browserScriptStorage(
  storage: Storage | undefined,
  scope: string,
  store: KeptSessionStore & KeptImportStore,
): { readonly scriptStorage: ScriptStorageProvider; readonly sessionImports: SessionImports } {
  const imports = sessionImports(store, localScriptStorageGenerations(storage));
  return {
    scriptStorage: importGuardedStorage(createLocalScriptStorage(storage, scope), imports),
    sessionImports: imports,
  };
}

/** `provider`, whose whole-values replacements go through `imports` (`replaceValues`); its saves stay its own. */
function importGuardedStorage(
  provider: ScriptStorageProvider,
  imports: SessionImports,
): ScriptStorageProvider {
  return {
    scope: provider.scope,
    load: () => provider.load(),
    write: (key, value, others) => provider.write(key, value, others),
    move: (moves) => provider.move(moves),
    replace: (entries) => imports.replaceValues(provider.scope, entries),
    clear: () => imports.replaceValues(provider.scope, []),
  };
}

/**
 * The captured-media references in session data, written one field of a record and one element of a list at a time
 * rather than as one text, by the engine's writer, which also writes values nested deeper than native JSON can. JSON
 * decides everything else, as for the whole: a value it leaves out has none, and one it cannot write, such as a cycle,
 * throws. A text is searched as it is, since a reference has no character JSON escapes.
 */
export function capturedMediaReferencesIn(...data: readonly unknown[]): Set<string> {
  const found = new Set<string>();
  const search = (value: unknown): void => {
    // JSON leaves out a value it cannot write, which has none.
    if (value === undefined || typeof value === "function" || typeof value === "symbol") return;
    const json = typeof value === "string" ? value : serializeValidatedRuntimeJson(value);
    for (const [reference] of json.matchAll(REFERENCES_IN_TEXT)) found.add(reference);
  };
  const searchElements = (value: unknown): void => {
    if (!Array.isArray(value)) search(value);
    // JSON writes a hole or a value it leaves out of a list as null, which has none.
    else for (let index = 0; index < value.length; index += 1) search(value[index]);
  };
  for (const value of data) {
    if (!isPlainRecord(value)) searchElements(value);
    else
      for (const [key, field] of Object.entries(value)) {
        // JSON leaves out a field whose value it cannot write, and with it its key.
        if (field === undefined || typeof field === "function" || typeof field === "symbol")
          continue;
        search(key);
        searchElements(field);
      }
  }
  return found;
}

/** A record JSON writes field by field: a plain object, not a list or a boxed value such as `new String()`. */
function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return (
    isRecord(value) &&
    Object.getPrototypeOf(value) === Object.prototype &&
    typeof value["toJSON"] !== "function"
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const noPlan = () => new Error("The kept session has no plan.");
const eventGap = () => new RangeError("The kept session's events have a gap.");
const missingRoom = () => new Error("This script has no debug room.");

function checkedEntries(entries: readonly RuntimeScriptStorageEntrySnapshot[]): void {
  const failure = validateScriptStorageEntries(entries, "entries");
  if (failure !== null) throw new TypeError(failure);
}

function writtenEntries(
  entries: readonly RuntimeScriptStorageEntrySnapshot[],
  key: string,
  value: RuntimeScriptStorageEntrySnapshot["value"] | null,
  others: readonly string[],
): RuntimeScriptStorageEntrySnapshot[] {
  const gone = new Set([key, ...others]);
  const rest = entries.filter((entry) => !gone.has(entry.key));
  if (value === null) return rest;
  const entry = { key, value };
  checkedEntries([entry]);
  return [...rest, entry];
}

/** Stored values when they are valid script storage; they come from storage, so they are checked on every read. */
function loadedEntries(values: unknown): readonly RuntimeScriptStorageEntrySnapshot[] {
  let read = values;
  // IndexedDB keeps them as JSON text (`storedData`); a room kept before kept them as data.
  if (typeof values === "string")
    try {
      read = JSON.parse(values);
    } catch {
      read = undefined;
    }
  if (admitScriptStorageEntries(read, "values") !== null)
    throw new Error("The debug room's saved data is unreadable.");
  // EVIDENCE: validation: admitScriptStorageEntries accepted the stored values above.
  return read as readonly RuntimeScriptStorageEntrySnapshot[];
}

/**
 * Runtime data as IndexedDB keeps it: the engine's JSON text, since the browser's structured clone, like native JSON, runs
 * out of stack on a value nested a few thousand deep.
 */
const storedData = (value: unknown): string => serializeValidatedRuntimeJson(value);

/** Kept events as their JSON text holds them, external data still; text that is not JSON is no event. */
function parsedEvents(records: readonly unknown[]): StoredKeptSession["events"] {
  return records.map((record) => {
    if (typeof record !== "string") return record;
    try {
      return JSON.parse(record);
    } catch {
      return undefined;
    }
  });
}

/** A store in this page's memory, for a browser without IndexedDB; a reload ends its sessions. */
export function memoryKeptSessionStore(): KeptSessionStore & KeptImportStore {
  return memorySessions();
}

/** The sessions of a memory store, which `discardSession` deletes without their photos. */
function memorySessions(): KeptSessionStore &
  KeptImportStore &
  Pick<KeptRoomStore, "discardSession"> {
  type MemorySession = Omit<StageUpdate, "eventsJson"> & {
    readonly eventsJson: readonly string[];
    readonly photos: readonly string[];
    readonly added: readonly string[];
  };
  type MemoryDiscard = { readonly generation: string; readonly kind: typeof DISCARD };
  interface Kept {
    session: {
      planJson: string;
      snapshotJson: string;
      marks: HistoryMarks;
      recording?: RecordingLink;
      release?: string;
    } | null;
    events: PlayerEvent[];
    staged: MemorySession | MemoryDiscard | null;
    readonly media: Map<string, CapturedMediaRecord>;
  }
  /** A stage as IndexedDB's record holds one: its fields, and its events as their JSON texts. */
  const split = (staged: MemorySession | MemoryDiscard) => {
    const {
      eventsJson = [],
      ...fields
    }: Readonly<Record<string, unknown>> & { readonly eventsJson?: readonly string[] } = staged;
    return { fields, eventsJson };
  };
  // A stage read whole goes through IndexedDB's own `storedStage`; its form, as in `finish`, through `stagedForm`.
  const read = (staged: MemorySession | MemoryDiscard): StoredStage => {
    const { fields, eventsJson } = split(staged);
    return storedStage(fields, eventsJson);
  };
  const kept = new Map<string, Kept>();
  const scopeOf = (scope: string): Kept => {
    let found = kept.get(scope);
    if (found === undefined)
      kept.set(scope, (found = { session: null, events: [], staged: null, media: new Map() }));
    return found;
  };
  const unstaged = (scope: string) => {
    if (kept.get(scope)?.staged) throw new StagedImportPending();
  };
  return {
    durable: false,
    session: async (scope) => {
      const found = kept.get(scope);
      return found?.session ? { ...found.session, events: [...found.events] } : null;
    },
    async staged(scope) {
      const staged = kept.get(scope)?.staged;
      return staged ? read(staged) : null;
    },
    async observe(scope, plan) {
      const found = kept.get(scope);
      const staged = found?.staged ?? null;
      const session = found?.session ?? null;
      const record: RecordHeader = {
        staged: staged && { generation: staged.generation },
        session: session && { snapshotJson: session.snapshotJson },
      };
      const wants = plan(record);
      let stage: StoredStage | null | "unread" = null;
      if (staged !== null) stage = wants.stage ? read(staged) : "unread";
      return {
        record,
        stage,
        session:
          session === null
            ? null
            : wants.session
              ? { ...session, events: [...found!.events] }
              : "unread",
      };
    },
    async stage(scope, update, photos) {
      unstaged(scope);
      const found = scopeOf(scope);
      const references = capturedMediaReferencesIn(update.snapshotJson, update.eventsJson);
      const added = photos.filter(
        (photo) => references.has(photo.reference) && !found.media.has(photo.reference),
      );
      for (const photo of added) found.media.set(photo.reference, { ...photo, namespace: scope });
      found.staged = {
        generation: update.generation,
        planJson: update.planJson,
        snapshotJson: update.snapshotJson,
        eventsJson: [...update.eventsJson],
        marks: update.marks,
        photos: [...references],
        added: added.map((photo) => photo.reference),
        ...(typeof update.release === "string" ? { release: update.release } : {}),
      };
    },
    async stageDiscard(scope, generation) {
      unstaged(scope);
      scopeOf(scope).staged = { generation, kind: DISCARD };
    },
    async gate(scope, generation, apply) {
      const staged = kept.get(scope)?.staged ?? null;
      // With no generation, any stage refuses, a damaged one included.
      if (generation === null ? staged !== null : staged?.generation !== generation)
        throw new StagedImportPending();
      apply();
    },
    async finish(scope, generation, selected, finished) {
      const found = kept.get(scope);
      const staged = found?.staged;
      if (!found || !staged || staged.generation !== generation)
        return finished !== undefined && found?.session?.snapshotJson === finished && !staged
          ? "finished"
          : "changed";
      const { fields, eventsJson } = split(staged);
      const form = stagedForm(fields);
      const stage = storedStage(fields, eventsJson);
      const session = form === "session" ? stagedSession(stage) : null;
      // Neither form, or a session its checks refuse: damaged data, which no finish deletes or installs.
      if (form === null || (form === "session" && session === null))
        throw new StagedImportPending();
      if (!selected()) return "changed";
      if (session === null) {
        kept.delete(scope);
        return "finished";
      }
      found.session = {
        planJson: session.planJson,
        snapshotJson: session.snapshotJson,
        marks: session.marks,
        ...(session.release === undefined ? {} : { release: session.release }),
      };
      found.events = [...session.events];
      found.staged = null;
      const retained = new Set(isReferenceList(stage.photos) ? stage.photos : []);
      for (const reference of found.media.keys())
        if (!retained.has(reference)) found.media.delete(reference);
      return "finished";
    },
    async drop(scope, generation, selected) {
      const found = kept.get(scope);
      const staged = found?.staged;
      if (!found || !staged || staged.generation !== generation) return "changed";
      if (selected()) return "kept";
      found.staged = null;
      const { added } = split(staged).fields;
      if (isReferenceList(added)) for (const reference of added) found.media.delete(reference);
      return "dropped";
    },
    async discardAll(scope) {
      const generation = kept.get(scope)?.staged?.generation;
      kept.delete(scope);
      return isGeneration(generation) ? generation : null;
    },
    async discardTarget(scope, generation) {
      const staged = kept.get(scope)?.staged;
      if (!staged) return "none";
      if (generation !== null && staged.generation !== generation) return "changed";
      kept.delete(scope);
      return { discarded: isGeneration(staged.generation) ? staged.generation : null };
    },
    async publish(scope, update, base) {
      unstaged(scope);
      const found = scopeOf(scope);
      if (base !== undefined && (found.session?.snapshotJson ?? null) !== base.snapshotJson)
        throw new BaseChanged();
      const planJson = update.planJson ?? found.session?.planJson;
      if (planJson === undefined) throw noPlan();
      if (update.eventsFrom > found.events.length) throw eventGap();
      const release = update.planJson === null ? found.session?.release : update.release;
      found.events = [...found.events.slice(0, update.eventsFrom), ...update.events];
      found.session = {
        planJson,
        snapshotJson: update.snapshotJson,
        marks: update.marks,
        ...(update.recording === undefined ? {} : { recording: update.recording }),
        ...(typeof release === "string" ? { release } : {}),
      };
      if (update.replaces !== undefined) {
        const retained = new Set(update.replaces.photos);
        for (const reference of found.media.keys())
          if (!retained.has(reference)) found.media.delete(reference);
      }
    },
    media: {
      get: async (namespace, reference) => kept.get(namespace)?.media.get(reference) ?? null,
      async add(record) {
        const photos = scopeOf(record.namespace).media;
        if (photos.has(record.reference))
          throw new DOMException("The photo is stored already.", "ConstraintError");
        photos.set(record.reference, record);
      },
      delete: async (namespace, reference) => void kept.get(namespace)?.media.delete(reference),
      listReferences: async (namespace) => [...(kept.get(namespace)?.media.keys() ?? [])],
    },
    async discard(scope) {
      unstaged(scope);
      kept.delete(scope);
    },
    async discardSession(scope) {
      const found = kept.get(scope);
      if (found === undefined) return;
      found.session = null;
      found.events = [];
    },
  };
}

/** A room store in this page's memory, for a browser without IndexedDB; a reload ends its rooms. */
export function memoryKeptRoomStore(): KeptRoomStore {
  const sessions = memorySessions();
  const rooms = new Map<string, readonly RuntimeScriptStorageEntrySnapshot[]>();
  const room = (scope: string) => {
    const values = rooms.get(scope);
    if (values === undefined) throw missingRoom();
    return values;
  };
  return {
    ...sessions,
    read: async (scope) =>
      rooms.has(scope) ? { session: (await sessions.session(scope)) !== null } : null,
    async create(scope, entries, photos) {
      checkedEntries(entries);
      if (rooms.has(scope)) throw new Error("This script has a debug room already.");
      await sessions.discard(scope);
      rooms.set(scope, [...entries]);
      for (const photo of photos) await sessions.media.add({ ...photo, namespace: scope });
    },
    values: (scope) => ({
      scope,
      load: async () => room(scope),
      write: async (key, value, others) =>
        void rooms.set(scope, writtenEntries(room(scope), key, value, others)),
      move: async (moves) => void rooms.set(scope, [...movedEntries(room(scope), moves)]),
      replace: async (entries) => {
        checkedEntries(entries);
        room(scope);
        rooms.set(scope, [...entries]);
      },
      clear: async () => {
        room(scope);
        rooms.set(scope, []);
      },
    }),
    async discard(scope) {
      rooms.delete(scope);
      await sessions.discard(scope);
    },
  };
}

// 2: keeps each session's plan in a record of its own in `plans`, so keeping a step rewrites only what changed.
const DATABASE_VERSION = 2;
const ROOMS = "rooms";
const SESSIONS = "sessions";
const PLANS = "plans";
const EVENTS = "events";
const MEDIA = "media";

/**
 * Opens the kept sessions of this browser in IndexedDB (`teasescript-kept-sessions`): sessions and their plans by scope,
 * events by scope and position, and photos by scope and reference. Each operation is one transaction. Rejects when IndexedDB is unavailable
 * or refused.
 */
export async function openIndexedDbKeptSessionStore(
  name = "teasescript-kept-sessions",
): Promise<KeptSessionStore & KeptImportStore> {
  return indexedDbStore(await openDatabase(name, false));
}

/**
 * Opens the debug rooms of this browser in IndexedDB (`teasescript-debug-rooms`): as kept sessions, and each room's
 * saved values by scope. Each operation is one transaction. Rejects when IndexedDB is unavailable or refused.
 */
export async function openIndexedDbKeptRoomStore(
  name = "teasescript-debug-rooms",
): Promise<KeptRoomStore> {
  return indexedDbRoomStore(await openDatabase(name, true));
}

/** The connections closed after they opened, as for another page's upgrade: they run no transaction any more. */
const closedDatabases = new WeakSet<IDBDatabase>();

function openDatabase(name: string, rooms: boolean): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new DOMException("IndexedDB is unavailable.", "NotSupportedError"));
      return;
    }
    const request = indexedDB.open(name, DATABASE_VERSION);
    request.onupgradeneeded = (event) => {
      const database = request.result;
      if (event.oldVersion === 0) {
        if (rooms) database.createObjectStore(ROOMS, { keyPath: "scope" });
        database.createObjectStore(SESSIONS, { keyPath: "scope" });
        database.createObjectStore(EVENTS);
        database.createObjectStore(MEDIA, { keyPath: ["namespace", "reference"] });
      } else {
        // Sessions kept in version 1, each with its plan, are not carried over: their scripts show Start (owner
        // decision, 2026-10-09). A debug room keeps its saved values and photos; kept sessions' photos go with them.
        const upgrade = request.transaction!;
        upgrade.objectStore(SESSIONS).clear();
        upgrade.objectStore(EVENTS).clear();
        if (!rooms) upgrade.objectStore(MEDIA).clear();
      }
      database.createObjectStore(PLANS, { keyPath: "scope" });
    };
    request.onblocked = () =>
      reject(new DOMException("Kept session storage is blocked.", "InvalidStateError"));
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const database = request.result;
      // Another tab upgrading the database needs this connection closed; this page's writes then know it.
      database.onversionchange = () => {
        database.close();
        closedDatabases.add(database);
      };
      database.onclose = () => closedDatabases.add(database);
      resolve(database);
    };
  });
}

// Every key [scope, …] sorts between [scope] and [scope, []]: arrays sort after numbers and strings.
const scopeRange = (scope: string) => IDBKeyRange.bound([scope], [scope, []]);
const eventsFrom = (scope: string, from: number) =>
  IDBKeyRange.bound([scope, from], [scope, Infinity]);
// A staged import's events, by position: [scope, "staged", n].
const STAGED = "staged";
const stagedEvents = (scope: string) =>
  IDBKeyRange.bound([scope, STAGED, 0], [scope, STAGED, Infinity]);

/**
 * A record's staged member with its events, as read: external data until `stagedSession` or `stagedDiscard` checked
 * it. A stage of neither form reads with a `kind` neither takes.
 */
function storedStage(staged: unknown, records: readonly unknown[]): StoredStage {
  const fields = isRecord(staged) ? staged : {};
  const form = stagedForm(fields);
  return {
    generation: fields["generation"],
    kind: form === "discard" ? DISCARD : form === null ? null : undefined,
    planJson: fields["planJson"],
    snapshotJson: fields["snapshotJson"],
    marks: fields["marks"],
    photos: fields["photos"],
    added: fields["added"],
    events: parsedEvents(records),
    ...("release" in fields ? { release: fields["release"] } : {}),
  };
}

/** Deletes everything the scope keeps: its record, plan, events, staged ones included, and photos. */
function deleteScope(transaction: IDBTransaction, scope: string): void {
  transaction.objectStore(SESSIONS).delete(scope);
  transaction.objectStore(PLANS).delete(scope);
  transaction.objectStore(EVENTS).delete(scopeRange(scope));
  transaction.objectStore(MEDIA).delete(scopeRange(scope));
}

/**
 * Runs `work` in one transaction of `database` over `stores` and resolves with its result once the transaction committed;
 * `work` receives a `fail` that aborts the transaction with an error, so nothing it wrote stays.
 */
function transact<T>(
  database: IDBDatabase,
  stores: readonly string[],
  mode: IDBTransactionMode,
  work: (
    transaction: IDBTransaction,
    done: (result: T) => void,
    fail: (error: Error) => void,
  ) => void,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const transaction = database.transaction([...stores], mode);
    let result: T;
    let failure: Error | null = null;
    transaction.oncomplete = () => resolve(result);
    // A request's error reaches the transaction before the transaction has an error of its own, so it is the cause.
    transaction.onerror = (event) =>
      reject(failure ?? requestError(event) ?? new DOMException("Aborted.", "AbortError"));
    transaction.onabort = () =>
      reject(failure ?? transaction.error ?? new DOMException("Aborted.", "AbortError"));
    work(
      transaction,
      (value) => (result = value),
      (error) => {
        failure = error;
        transaction.abort();
      },
    );
  });
}

const requestError = (event: Event) =>
  event.target instanceof IDBRequest ? event.target.error : null;

const got = <T>(request: IDBRequest<T>, then: (value: T) => void) => {
  request.onsuccess = () => then(request.result);
};

function indexedDbStore(database: IDBDatabase): KeptSessionStore & KeptImportStore {
  /** The scope's record, unless it holds a staged import: then the transaction fails with `StagedImportPending`. */
  const unstaged = (
    transaction: IDBTransaction,
    scope: string,
    fail: (error: Error) => void,
    then: (record: Record<string, unknown> | undefined) => void,
  ) =>
    got(
      transaction.objectStore(SESSIONS).get(scope),
      (record: Record<string, unknown> | undefined) =>
        record?.[STAGED] === undefined ? then(record) : fail(new StagedImportPending()),
    );
  const stagedOf = (record: Record<string, unknown> | undefined) => {
    const staged = record?.[STAGED];
    return isRecord(staged) ? staged : null;
  };
  return {
    durable: true,
    session: (scope) =>
      transact(database, [SESSIONS, PLANS, EVENTS], "readonly", (transaction, done) =>
        got(
          transaction.objectStore(SESSIONS).get(scope),
          (session: Record<string, unknown> | undefined) => {
            // A record holding only a staged import keeps no session yet.
            if (session === undefined || !("snapshotJson" in session)) return done(null);
            got(
              transaction.objectStore(PLANS).get(scope),
              (plan: Record<string, unknown> | undefined) =>
                got(transaction.objectStore(EVENTS).getAll(eventsFrom(scope, 0)), (records) =>
                  // Each event is JSON text (`eventsJson`), or data in a session kept before.
                  done({
                    planJson: plan?.["planJson"],
                    release: plan?.["release"],
                    snapshotJson: session["snapshotJson"],
                    marks: session["marks"],
                    recording: session["recording"],
                    events: parsedEvents(records),
                  }),
                ),
            );
          },
        ),
      ),
    staged: (scope) =>
      transact(database, [SESSIONS, EVENTS], "readonly", (transaction, done) =>
        got(
          transaction.objectStore(SESSIONS).get(scope),
          (record: Record<string, unknown> | undefined) => {
            const staged = record?.[STAGED];
            if (staged === undefined) return done(null);
            got(transaction.objectStore(EVENTS).getAll(stagedEvents(scope)), (records) =>
              done(storedStage(staged, records)),
            );
          },
        ),
      ),
    async observe(scope, plan) {
      // A part still `"pending"` when the transaction fails was refused.
      const read: {
        record: KeptRead["record"];
        stage: KeptRead["stage"] | "pending";
        session: KeptRead["session"] | "pending";
      } = { record: "refused", stage: "pending", session: "pending" };
      try {
        await transact<void>(database, [SESSIONS, PLANS, EVENTS], "readonly", (transaction) =>
          got(
            transaction.objectStore(SESSIONS).get(scope),
            (value: Record<string, unknown> | undefined) => {
              const staged = value?.[STAGED];
              const fields = isRecord(staged) ? staged : {};
              const record: RecordHeader = {
                staged: staged === undefined ? null : { generation: fields["generation"] },
                session:
                  value !== undefined && "snapshotJson" in value
                    ? { snapshotJson: value["snapshotJson"] }
                    : null,
              };
              read.record = record;
              const wants = plan(record);
              if (staged === undefined) read.stage = null;
              else if (!wants.stage) read.stage = "unread";
              else
                got(transaction.objectStore(EVENTS).getAll(stagedEvents(scope)), (records) => {
                  read.stage = storedStage(staged, records);
                });
              if (record.session === null) read.session = null;
              else if (!wants.session) read.session = "unread";
              else
                got(
                  transaction.objectStore(PLANS).get(scope),
                  (kept: Record<string, unknown> | undefined) =>
                    got(transaction.objectStore(EVENTS).getAll(eventsFrom(scope, 0)), (records) => {
                      read.session = {
                        planJson: kept?.["planJson"],
                        release: kept?.["release"],
                        snapshotJson: value!["snapshotJson"],
                        marks: value!["marks"],
                        recording: value!["recording"],
                        events: parsedEvents(records),
                      };
                    }),
                );
            },
          ),
        );
      } catch {
        // What was read before the refusal stays; the rest is refused.
      }
      return {
        record: read.record,
        stage: read.stage === "pending" ? "refused" : read.stage,
        session: read.session === "pending" ? "refused" : read.session,
      };
    },
    async stage(scope, update, photos) {
      const references = capturedMediaReferencesIn(update.snapshotJson, update.eventsJson);
      // The photos' bytes are read before the transaction starts, which commits once no request of it is pending.
      const stored = await Promise.all(
        photos.filter((photo) => references.has(photo.reference)).map(storableCapturedMedia),
      );
      return transact<void>(
        database,
        [SESSIONS, EVENTS, MEDIA],
        "readwrite",
        (transaction, _done, fail) =>
          unstaged(transaction, scope, fail, (record) =>
            got(transaction.objectStore(MEDIA).getAllKeys(scopeRange(scope)), (keys) => {
              // A photo the scope keeps under the same reference is shared, as a keep accepts it.
              const held = new Set(keys.map((key) => (Array.isArray(key) ? key[1] : null)));
              const added = stored.filter((photo) => !held.has(photo.reference));
              for (const photo of added)
                transaction.objectStore(MEDIA).add({ ...photo, namespace: scope });
              const events = transaction.objectStore(EVENTS);
              events.delete(stagedEvents(scope));
              update.eventsJson.forEach((event, index) =>
                events.put(event, [scope, STAGED, index]),
              );
              transaction
                .objectStore(SESSIONS)
                .put({
                  ...(record ?? { scope }),
                  [STAGED]: {
                    generation: update.generation,
                    planJson: update.planJson,
                    snapshotJson: update.snapshotJson,
                    marks: update.marks,
                    eventCount: update.eventsJson.length,
                    photos: [...references],
                    added: added.map((photo) => photo.reference),
                    ...(typeof update.release === "string" ? { release: update.release } : {}),
                  },
                });
            }),
          ),
      );
    },
    stageDiscard: (scope, generation) =>
      transact<void>(database, [SESSIONS], "readwrite", (transaction, _done, fail) =>
        unstaged(transaction, scope, fail, (record) =>
          transaction
            .objectStore(SESSIONS)
            .put({ ...(record ?? { scope }), [STAGED]: { generation, kind: DISCARD } }),
        ),
      ),
    gate: (scope, generation, apply) => {
      let applied = false;
      if (closedDatabases.has(database)) return Promise.reject(new KeptStoreClosed());
      return transact<void>(database, [SESSIONS], "readwrite", (transaction, _done, fail) =>
        got(
          transaction.objectStore(SESSIONS).get(scope),
          (record: Record<string, unknown> | undefined) => {
            // With no generation, any stored stage refuses, one that is not an object included.
            if (
              generation === null
                ? record?.[STAGED] !== undefined
                : stagedOf(record)?.["generation"] !== generation
            )
              return fail(new StagedImportPending());
            try {
              apply();
              applied = true;
            } catch (error) {
              fail(error instanceof Error ? error : new Error(String(error)));
            }
          },
        ),
      ).catch((error: unknown) => {
        // Once `apply` ran, its writes stand whatever the transaction does after it.
        if (!applied) throw error;
      });
    },
    finish: (scope, generation, selected, finished) =>
      transact<"finished" | "changed">(
        database,
        [SESSIONS, PLANS, EVENTS, MEDIA],
        "readwrite",
        (transaction, done, fail) =>
          got(
            transaction.objectStore(SESSIONS).get(scope),
            (record: Record<string, unknown> | undefined) => {
              const staged = stagedOf(record);
              if (staged === null || staged["generation"] !== generation)
                return done(
                  finished !== undefined && staged === null && record?.["snapshotJson"] === finished
                    ? "finished"
                    : "changed",
                );
              const form = stagedForm(staged);
              if (form === null) return fail(new StagedImportPending());
              if (form === "discard") {
                try {
                  if (!selected()) return done("changed");
                } catch (error) {
                  return fail(error instanceof Error ? error : new Error(String(error)));
                }
                done("finished");
                return deleteScope(transaction, scope);
              }
              const photos = staged?.["photos"];
              if (!isReferenceList(photos)) return fail(new StagedImportPending());
              try {
                if (!selected()) return done("changed");
              } catch (error) {
                return fail(error instanceof Error ? error : new Error(String(error)));
              }
              done("finished");
              const events = transaction.objectStore(EVENTS);
              got(events.getAll(stagedEvents(scope)), (records) => {
                events.delete(eventsFrom(scope, 0));
                events.delete(stagedEvents(scope));
                records.forEach((event, index) => events.put(event, [scope, index]));
                // The plan with the release the import was reviewed on, as a keep writes them.
                const release = staged["release"];
                transaction
                  .objectStore(PLANS)
                  .put({
                    scope,
                    planJson: staged["planJson"],
                    ...(release === undefined ? {} : { release }),
                  });
                transaction
                  .objectStore(SESSIONS)
                  .put({
                    scope,
                    snapshotJson: staged["snapshotJson"],
                    marks: staged["marks"],
                    eventCount: records.length,
                  });
                const media = transaction.objectStore(MEDIA);
                const retained = new Set<unknown>(photos);
                got(media.getAllKeys(scopeRange(scope)), (keys) => {
                  for (const key of keys)
                    if (Array.isArray(key) && !retained.has(key[1])) media.delete(key);
                });
              });
            },
          ),
      ),
    drop: (scope, generation, selected) =>
      transact<"dropped" | "kept" | "changed">(
        database,
        [SESSIONS, EVENTS, MEDIA],
        "readwrite",
        (transaction, done, fail) =>
          got(
            transaction.objectStore(SESSIONS).get(scope),
            (record: Record<string, unknown> | undefined) => {
              const staged = stagedOf(record);
              if (staged === null || staged["generation"] !== generation) return done("changed");
              try {
                // A stage the values select stays; a head that cannot be read drops nothing.
                if (selected()) return done("kept");
              } catch (error) {
                return fail(error instanceof Error ? error : new Error(String(error)));
              }
              done("dropped");
              transaction.objectStore(EVENTS).delete(stagedEvents(scope));
              const added = staged["added"];
              if (isReferenceList(added))
                for (const reference of added)
                  transaction.objectStore(MEDIA).delete([scope, reference]);
              const { [STAGED]: _staged, ...kept } = record!;
              if ("snapshotJson" in kept) transaction.objectStore(SESSIONS).put(kept);
              else transaction.objectStore(SESSIONS).delete(scope);
            },
          ),
      ),
    discardAll: (scope) =>
      transact<string | null>(
        database,
        [SESSIONS, PLANS, EVENTS, MEDIA],
        "readwrite",
        (transaction, done) =>
          got(
            transaction.objectStore(SESSIONS).get(scope),
            (record: Record<string, unknown> | undefined) => {
              const generation = stagedOf(record)?.["generation"];
              done(isGeneration(generation) ? generation : null);
              deleteScope(transaction, scope);
            },
          ),
      ),
    async discardTarget(scope, generation) {
      let seen: string | null = null;
      try {
        return await transact<{ readonly discarded: string | null } | "none" | "changed">(
          database,
          [SESSIONS, PLANS, EVENTS, MEDIA],
          "readwrite",
          (transaction, done) =>
            got(
              transaction.objectStore(SESSIONS).get(scope),
              (record: Record<string, unknown> | undefined) => {
                const staged = record?.[STAGED];
                if (staged === undefined) return done("none");
                const found = stagedOf(record)?.["generation"];
                if (isGeneration(found)) seen = found;
                if (generation !== null && found !== generation) return done("changed");
                done({ discarded: seen });
                deleteScope(transaction, scope);
              },
            ),
        );
      } catch {
        throw new DiscardRefused(seen);
      }
    },
    // The plan never changes while the session runs, so it is written only when it is given, which the session's first
    // step does, and goes with the session: a later step reads and writes only the snapshot, marks, event count, and new
    // events, and its plan is there whenever its session is.
    publish: async (scope, update, base) => {
      const written = update.eventsJson;
      const { replaces } = update;
      return transact<void>(
        database,
        replaces === undefined ? [SESSIONS, PLANS, EVENTS] : [SESSIONS, PLANS, EVENTS, MEDIA],
        "readwrite",
        (transaction, _done, fail) => {
          const sessions = transaction.objectStore(SESSIONS);
          if (update.planJson !== null)
            transaction
              .objectStore(PLANS)
              .put({
                scope,
                planJson: update.planJson,
                ...(typeof update.release === "string" ? { release: update.release } : {}),
              });
          unstaged(transaction, scope, fail, (previous) => {
            if (update.planJson === null && previous === undefined) return fail(noPlan());
            if (base !== undefined && (previous?.["snapshotJson"] ?? null) !== base.snapshotJson)
              return fail(new BaseChanged());
            const events = transaction.objectStore(EVENTS);
            if (replaces === undefined) {
              const eventCount = previous?.["eventCount"] ?? 0;
              if (typeof eventCount !== "number" || update.eventsFrom > eventCount)
                return fail(eventGap());
              events.delete(eventsFrom(scope, update.eventsFrom));
            } else {
              // The session kept before goes in this transaction, whatever its record holds, with every photo of the
              // scope the new one does not keep.
              events.delete(scopeRange(scope));
              const media = transaction.objectStore(MEDIA);
              const retained = new Set<unknown>(replaces.photos);
              got(media.getAllKeys(scopeRange(scope)), (keys) => {
                for (const key of keys)
                  if (Array.isArray(key) && !retained.has(key[1])) media.delete(key);
              });
            }
            written.forEach((event, index) =>
              events.put(event, [scope, update.eventsFrom + index]),
            );
            sessions.put({
              scope,
              snapshotJson: update.snapshotJson,
              marks: update.marks,
              eventCount: update.eventsFrom + update.events.length,
              ...(update.recording === undefined ? {} : { recording: update.recording }),
            });
          });
        },
      );
    },
    media: {
      get: (namespace, reference) =>
        transact(database, [MEDIA], "readonly", (transaction, done) =>
          got(transaction.objectStore(MEDIA).get([namespace, reference]), (record) =>
            done(record ?? null),
          ),
        ),
      // `add`, unlike `put`, fails instead of overwriting an existing record. Each keep offers every photo of the
      // session, so one kept already fails before its bytes are read again.
      add: async (record) => {
        const key = [record.namespace, record.reference];
        const kept = await transact<boolean>(database, [MEDIA], "readonly", (transaction, done) =>
          got(transaction.objectStore(MEDIA).getKey(key), (found) => done(found !== undefined)),
        );
        if (kept) throw new DOMException("The photo is stored already.", "ConstraintError");
        const stored = await storableCapturedMedia(record);
        return transact<void>(database, [MEDIA], "readwrite", (transaction) => {
          transaction.objectStore(MEDIA).add(stored);
        });
      },
      delete: (namespace, reference) =>
        transact<void>(database, [MEDIA], "readwrite", (transaction) => {
          transaction.objectStore(MEDIA).delete([namespace, reference]);
        }),
      listReferences: (namespace) =>
        transact(database, [MEDIA], "readonly", (transaction, done) =>
          got(transaction.objectStore(MEDIA).getAllKeys(scopeRange(namespace)), (keys) =>
            done(
              keys.flatMap((key) =>
                Array.isArray(key) && typeof key[1] === "string" ? [key[1]] : [],
              ),
            ),
          ),
        ),
    },
    discard: (scope) =>
      transact<void>(
        database,
        [SESSIONS, PLANS, EVENTS, MEDIA],
        "readwrite",
        (transaction, _done, fail) =>
          unstaged(transaction, scope, fail, () => {
            transaction.objectStore(SESSIONS).delete(scope);
            transaction.objectStore(PLANS).delete(scope);
            transaction.objectStore(EVENTS).delete(scopeRange(scope));
            transaction.objectStore(MEDIA).delete(scopeRange(scope));
          }),
      ),
  };
}

function indexedDbRoomStore(database: IDBDatabase): KeptRoomStore {
  const sessions = indexedDbStore(database);
  /** Changes the scope's saved values within one transaction; fails without a room. */
  const changeValues = (
    scope: string,
    change: (
      values: readonly RuntimeScriptStorageEntrySnapshot[],
    ) => readonly RuntimeScriptStorageEntrySnapshot[],
  ) =>
    transact<void>(database, [ROOMS], "readwrite", (transaction, _done, fail) => {
      const rooms = transaction.objectStore(ROOMS);
      got(rooms.get(scope), (room: { values?: unknown } | undefined) => {
        if (room === undefined) return fail(missingRoom());
        try {
          rooms.put({ scope, values: storedData(change(loadedEntries(room.values))) });
        } catch (error) {
          fail(error instanceof Error ? error : new Error(String(error)));
        }
      });
    });
  return {
    ...sessions,
    read: (scope) =>
      transact(database, [ROOMS, SESSIONS], "readonly", (transaction, done) =>
        got(transaction.objectStore(ROOMS).getKey(scope), (room) => {
          if (room === undefined) return done(null);
          got(transaction.objectStore(SESSIONS).getKey(scope), (session) =>
            done({ session: session !== undefined }),
          );
        }),
      ),
    create(scope, entries, photos) {
      checkedEntries(entries);
      const values = storedData(entries);
      // The photos' bytes are read before the transaction starts, which commits once no request of it is pending.
      return Promise.all(photos.map(storableCapturedMedia)).then((stored) =>
        transact<void>(
          database,
          [ROOMS, SESSIONS, PLANS, EVENTS, MEDIA],
          "readwrite",
          (transaction) => {
            // Nothing of an earlier room may stay; `add` fails when the scope has a room.
            transaction.objectStore(SESSIONS).delete(scope);
            transaction.objectStore(PLANS).delete(scope);
            transaction.objectStore(EVENTS).delete(scopeRange(scope));
            transaction.objectStore(MEDIA).delete(scopeRange(scope));
            transaction.objectStore(ROOMS).add({ scope, values });
            for (const photo of stored)
              transaction.objectStore(MEDIA).add({ ...photo, namespace: scope });
          },
        ),
      );
    },
    values: (scope) => ({
      scope,
      load: () =>
        transact(database, [ROOMS], "readonly", (transaction, done, fail) =>
          got(
            transaction.objectStore(ROOMS).get(scope),
            (room: { values?: unknown } | undefined) => {
              if (room === undefined) return fail(missingRoom());
              try {
                done(loadedEntries(room.values));
              } catch (error) {
                fail(error instanceof Error ? error : new Error(String(error)));
              }
            },
          ),
        ),
      write: (key, value, others) =>
        changeValues(scope, (values) => writtenEntries(values, key, value, others)),
      move: (moves) => changeValues(scope, (values) => [...movedEntries(values, moves)]),
      replace: (entries) => {
        checkedEntries(entries);
        return changeValues(scope, () => [...entries]);
      },
      clear: () => changeValues(scope, () => []),
    }),
    discard: (scope) =>
      transact<void>(
        database,
        [ROOMS, SESSIONS, PLANS, EVENTS, MEDIA],
        "readwrite",
        (transaction) => {
          transaction.objectStore(ROOMS).delete(scope);
          transaction.objectStore(SESSIONS).delete(scope);
          transaction.objectStore(PLANS).delete(scope);
          transaction.objectStore(EVENTS).delete(scopeRange(scope));
          transaction.objectStore(MEDIA).delete(scopeRange(scope));
        },
      ),
    discardSession: (scope) =>
      transact<void>(database, [SESSIONS, PLANS, EVENTS], "readwrite", (transaction) => {
        transaction.objectStore(SESSIONS).delete(scope);
        transaction.objectStore(PLANS).delete(scope);
        transaction.objectStore(EVENTS).delete(scopeRange(scope));
      }),
  };
}
