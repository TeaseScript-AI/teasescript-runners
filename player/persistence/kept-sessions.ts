import type { RuntimeScriptStorageEntrySnapshot } from "../../src/index.js";
import type { PlayerEvent } from "../runtime/runtime-adapter.js";
import { interpreterEventProblem } from "../../src/runtime/event-validation.js";
import { validateScriptStorageEntries } from "../../src/runtime/host-data/script-storage.js";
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
  admittedStoredText,
  holdsValue,
  type EditOutcome,
  type ValueEdit,
  storedEntries,
  type ScriptStorageProvider,
  type StoredValues,
  storedTexts,
} from "./script-storage.js";
import { type BrowserDatabase, browserDatabase, rowsFromKeys } from "./browser-database.js";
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
   * Stores the scope's session at once: the stored events before `eventsFrom` stay, `events` replace the rest, and the
   * values its run changed become the scope's. Rejects without a plan (`planJson` `null` keeps the stored one), with a gap
   * in the events, where a photo `session.replaces` names is not stored, or with `DisplacedRun` where the scope's place
   * was replaced or cleared since the run began.
   */
  publish(scope: string, session: KeptSessionUpdate): Promise<void>;
  /**
   * How often this page saw the scope's place replaced or cleared by something other than a run's keep, which a run
   * beginning now is bound to. A saved value written from outside the run does not count (156274 on #8059).
   */
  placeSeen(scope: string): number;
  /** Makes Debug's `edit` of one saved value of the scope, at once; rejects where the store refuses it. */
  editValue(scope: string, edit: ValueEdit): Promise<EditOutcome>;
  /**
   * Clears the scope at once: its saved values, its session, Continue offered or not, and the photos kept with them; a
   * debug room stays, empty. `endsSession`, whether that ends one the player can go on with, is for the question a
   * hosted Playroom's parent asks first; refused there, it rejects with `ClearDeclined`.
   */
  clear(scope: string, endsSession: boolean): Promise<void>;
  /** The photos of every kept session, with the scope as namespace. */
  readonly media: CapturedMediaRepository;
  /** Deletes the scope's session and its photos, at once. */
  discard(scope: string): Promise<void>;
}

/** A session an import makes its scope's, with the photos it uses, which the kept sessions' `media` then hold. */
export interface ImportedSession {
  readonly planJson: string;
  readonly snapshotJson: string;
  readonly eventsJson: readonly string[];
  readonly marks: HistoryMarks;
  /** The release its review was made on (#6334), as a keep's. */
  readonly release?: string | null;
  readonly photos: readonly CapturedMediaRecord[];
}

/**
 * Kept sessions with each scope's saved values beside them in one database, so that one transaction replaces both
 * (docs/DATA-AND-API.md#script-storage-in-the-browser).
 */
export interface SavedDataStore extends KeptSessionStore {
  /** The scope's saved values, as script storage. */
  values(scope: string): ScriptStorageProvider;
  /** The scopes that hold saved values, in name order; rejects when the store cannot be read. */
  valueScopes(): Promise<readonly string[]>;
  /**
   * An import, in one transaction: `entries` replace the scope's saved values, and `session` the session it keeps with
   * the photos only that used; `null`: the scope then keeps no session. `admit` runs inside it before anything is
   * written, and throws to refuse it. Refused by it or by the store, everything stays as it was.
   */
  replaceScope(
    scope: string,
    entries: readonly RuntimeScriptStorageEntrySnapshot[],
    session: ImportedSession | null,
    admit: () => void,
  ): Promise<void>;
}

/** What an import of saved data or of a session writes through. */
export type SessionImports = Pick<SavedDataStore, "replaceScope">;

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
  /** The room's saved values; a read of them, as a change without a run, rejects once the room is gone. */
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
  /** The saved values the snapshot holds; `null` where its run could not read the scope's, as only a page's memory takes. */
  readonly values: RunValues | null;
  readonly eventsFrom: number;
  readonly events: readonly PlayerEvent[];
  /** The engine's JSON of each of `events` (`serializeValidatedRuntimeJson`), which a store keeping text writes. */
  readonly eventsJson: readonly string[];
  readonly marks: HistoryMarks;
  /** The keep's cut in Debug's recording, where it has one; written with the session, which an absent one clears. */
  readonly recording?: RecordingLink;
}

/**
 * The saved values a run's save holds, with the keys it `changed` since its last keep, or since it began, which alone
 * are written: a value it did not change stays as anything else wrote it. `at`: the place it began at (`placeSeen`).
 */
export interface RunValues {
  readonly rows: StoredValues;
  readonly changed: readonly string[];
  readonly at: number;
}

/** A run's write refused: the scope's place was replaced or cleared since the run began. */
export class DisplacedRun extends Error {
  override readonly name = "DisplacedRun";
  constructor() {
    super("The scope's place was replaced since the session began.");
  }
}

/**
 * A session's write. With `replaces`, a first save, from event 0: in the publish's own transaction, everything else the
 * scope's session holds goes, as `discard` deletes it, but the photos `replaces` names, and the stored plan where
 * `planJson` is `null`; `photos` is `null` for a room's store, whose `media` holds its saved photos too: all stay.
 */
export type KeptSessionUpdate = KeptSessionWrite &
  (
    | { readonly replaces?: undefined }
    | { readonly eventsFrom: 0; readonly replaces: { readonly photos: readonly string[] | null } }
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

/**
 * Whether `event`, the last a store holds of a session, proves that the session ended: the engine publishes an ending
 * event last (`src/runtime/operations/session-end.ts`). One that is no event proves nothing.
 */
export function provesEnd(event: unknown): boolean {
  const [read] = parsedEvents([event]);
  // EVIDENCE: validation: interpreterEventProblem accepts the event before it is read as one.
  return interpreterEventProblem(read) === null && endsSession(read as PlayerEvent);
}

/** A stored `text` parsed as a JSON object, or `text` itself where it is none: the reader that takes it refuses it. */
export function storedObject(text: string): object | string {
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === "object" && value !== null ? value : text;
  } catch (error) {
    if (error instanceof SyntaxError) return text;
    throw error;
  }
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
 * The photos the session a store keeps for a scope uses, which stay stored while it does; without a store, none. A read
 * that is refused rejects, so a sweep defers.
 */
export function keptPhotoReferences(store: KeptSessionStore | undefined): MediaInUse | undefined {
  return store && (async (scope) => capturedMediaReferencesIn(await store.session(scope)));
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
const missingPhoto = () => new Error("A photo of the session is no longer stored.");
const unreadValues = () => new Error("The session began without the scope's saved values.");

/** Each of `entries` as its key and stored text; a `TypeError` when they are not valid script storage. */
function storedRows(entries: readonly RuntimeScriptStorageEntrySnapshot[]): StoredValues {
  checkedEntries(entries);
  return storedTexts(entries);
}

function checkedEntries(entries: readonly RuntimeScriptStorageEntrySnapshot[]): void {
  const failure = validateScriptStorageEntries(entries, "entries");
  if (failure !== null) throw new TypeError(failure);
}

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

/**
 * A change of a scope's saved values with what becomes of the session the scope keeps. Every write of saved values is
 * one of these, which a store's one writer makes whole or not at all (155917 on #8059).
 */
type ScopeChange =
  /** A run's keep: its session and the values it holds, both new. */
  | { readonly kind: "keep"; readonly update: KeptSessionUpdate }
  /** An import or a Clear: every value replaced, and the session with it, or ended where it brings none. */
  | {
      readonly kind: "replace";
      readonly rows: StoredValues;
      readonly session: ImportedSession | null;
    }
  /** Debug's edit of one value without a run, made only where no unfinished session is kept. */
  | { readonly kind: "edit"; readonly edit: ValueEdit }
  /** A new debug room, refused where the scope has one. */
  | {
      readonly kind: "create";
      readonly rows: StoredValues;
      readonly photos: readonly CapturedMediaRecord[];
    }
  /** A debug room's end, with everything it holds. */
  | { readonly kind: "discard" };

/** A store's one writer of saved values: `admit` runs once every earlier write ended, and throws to refuse the change. */
type ScopeWriter = (scope: string, change: ScopeChange, admit: () => void) => Promise<EditOutcome>;

/**
 * The changes of a store that `write` makes, with how often each scope's place was replaced or cleared: a run that
 * began before one can no longer store its place and values over it.
 */
function scopeChanges(write: ScopeWriter) {
  const places = new Map<string, number>();
  const placeSeen = (scope: string) => places.get(scope) ?? 0;
  const displace = async (scope: string, change: ScopeChange, admit = () => {}) => {
    await write(scope, change, admit);
    places.set(scope, placeSeen(scope) + 1);
  };
  return {
    placeSeen,
    async publish(scope: string, update: KeptSessionUpdate): Promise<void> {
      const at = update.values?.at ?? placeSeen(scope);
      await write(scope, { kind: "keep", update }, () => {
        if (at !== placeSeen(scope)) throw new DisplacedRun();
      });
    },
    editValue: (scope: string, edit: ValueEdit) => write(scope, { kind: "edit", edit }, () => {}),
    clear: (scope: string) => displace(scope, { kind: "replace", rows: [], session: null }),
    replaceScope: async (
      scope: string,
      entries: readonly RuntimeScriptStorageEntrySnapshot[],
      session: ImportedSession | null,
      admit: () => void,
    ) => displace(scope, { kind: "replace", rows: storedRows(entries), session }, admit),
    create: async (
      scope: string,
      entries: readonly RuntimeScriptStorageEntrySnapshot[],
      photos: readonly CapturedMediaRecord[],
    ) => displace(scope, { kind: "create", rows: storedRows(entries), photos }),
    discardRoom: (scope: string) => displace(scope, { kind: "discard" }),
  };
}

/** The stored text an edit writes, or `null` to delete its key; a `TypeError` when it is not valid script storage. */
const editedText = ({ rows: [key], value }: ValueEdit) =>
  value === null ? null : admittedStoredText(key, value);

/** A store in this page's memory, for tests and a session without storage; it ends with the page. */
export function memoryKeptSessionStore(): SavedDataStore {
  const { changes, reads } = memoryStore(false);
  const { publish, placeSeen, editValue, clear, replaceScope } = changes;
  return { ...reads, publish, placeSeen, editValue, clear, replaceScope };
}

/**
 * The store of a page whose browser refuses IndexedDB: sessions last as long as the page, and saved values are refused
 * as unreadable, so that no value outlives the place it belongs to.
 */
export function pageOnlyKeptSessionStore(): SavedDataStore {
  const refused = () => Promise.reject(new Error("Browser storage is unavailable."));
  return {
    ...memoryKeptSessionStore(),
    values: (scope) => ({ scope, load: refused }),
    editValue: refused,
    clear: refused,
    valueScopes: refused,
    replaceScope: refused,
  };
}

/** A room store in this page's memory, for a browser without IndexedDB; a reload ends its rooms. */
export function memoryKeptRoomStore(): KeptRoomStore {
  const { changes, reads, inRoom, discardSession } = memoryStore(true);
  const { publish, placeSeen, editValue, clear, create, discardRoom } = changes;
  const { valueScopes: _valueScopes, values, ...store } = reads;
  return {
    ...store,
    publish,
    placeSeen,
    editValue,
    clear,
    create,
    discard: discardRoom,
    discardSession,
    read: async (scope) =>
      inRoom(scope) ? { session: (await store.session(scope)) !== null } : null,
    values: (scope) => ({
      scope,
      async load() {
        if (!inRoom(scope)) throw missingRoom();
        return values(scope).load();
      },
    }),
  };
}

function memoryStore(rooms: boolean) {
  interface Kept {
    session: {
      planJson: string;
      snapshotJson: string;
      marks: HistoryMarks;
      recording?: RecordingLink;
      release?: string;
    } | null;
    events: unknown[];
    readonly media: Map<string, CapturedMediaRecord>;
  }
  const kept = new Map<string, Kept>();
  // Each scope's saved values as their stored texts, in the order of their keys, as the database's rows.
  const saved = new Map<string, ReadonlyMap<string, string>>();
  const made = new Set<string>();
  const scopeOf = (scope: string): Kept => {
    let found = kept.get(scope);
    if (found === undefined)
      kept.set(scope, (found = { session: null, events: [], media: new Map() }));
    return found;
  };
  const retain = (media: Map<string, CapturedMediaRecord>, photos: readonly string[]) => {
    const retained = new Set(photos);
    for (const reference of media.keys()) if (!retained.has(reference)) media.delete(reference);
  };
  const write: ScopeWriter = async (scope, change, admit) => {
    const save = (rows: ReadonlyMap<string, string>) =>
      rows.size === 0
        ? void saved.delete(scope)
        : void saved.set(scope, new Map([...rows].sort(([a], [b]) => (a < b ? -1 : 1))));
    const rows = saved.get(scope) ?? new Map<string, string>();
    admit();
    switch (change.kind) {
      case "keep": {
        const { update } = change;
        const found = scopeOf(scope);
        const planJson = update.planJson ?? found.session?.planJson;
        if (planJson === undefined) throw noPlan();
        if (update.eventsFrom > found.events.length) throw eventGap();
        if (update.replaces?.photos?.some((photo) => !found.media.has(photo))) throw missingPhoto();
        const release = update.planJson === null ? found.session?.release : update.release;
        found.events = [...found.events.slice(0, update.eventsFrom), ...update.events];
        found.session = {
          planJson,
          snapshotJson: update.snapshotJson,
          marks: update.marks,
          ...(update.recording === undefined ? {} : { recording: update.recording }),
          ...(typeof release === "string" ? { release } : {}),
        };
        if (update.replaces?.photos) retain(found.media, update.replaces.photos);
        if (update.values === null) return "stored";
        const next = new Map(rows);
        changeRows(
          update.values,
          (key, text) => next.set(key, text),
          (key) => next.delete(key),
        );
        save(next);
        return "stored";
      }
      case "replace": {
        const { session } = change;
        save(new Map(change.rows));
        if (session === null) {
          kept.delete(scope);
          return "stored";
        }
        const found = scopeOf(scope);
        for (const photo of session.photos)
          found.media.set(photo.reference, { ...photo, namespace: scope });
        retain(
          found.media,
          session.photos.map((photo) => photo.reference),
        );
        found.events = [...parsedEvents(session.eventsJson)];
        found.session = {
          planJson: session.planJson,
          snapshotJson: session.snapshotJson,
          marks: session.marks,
          ...(typeof session.release === "string" ? { release: session.release } : {}),
        };
        return "stored";
      }
      case "edit": {
        if (rooms && !made.has(scope)) throw missingRoom();
        const found = kept.get(scope);
        if (found?.session && !provesEnd(found.events.at(-1))) return "unfinished";
        const { rows: edited, expected } = change.edit;
        const text = editedText(change.edit);
        const held = edited.map((row) => rows.get(row));
        if (!holdsValue(held, expected)) return "changed";
        const next = new Map(rows);
        for (const row of edited) next.delete(row);
        if (text !== null) next.set(edited[0], text);
        save(next);
        return "stored";
      }
      case "create": {
        if (made.has(scope)) throw new Error("This script has a debug room already.");
        kept.delete(scope);
        for (const photo of change.photos)
          scopeOf(scope).media.set(photo.reference, { ...photo, namespace: scope });
        save(new Map(change.rows));
        made.add(scope);
        return "stored";
      }
      case "discard":
        made.delete(scope);
        kept.delete(scope);
        save(new Map());
        return "stored";
    }
  };
  return {
    changes: scopeChanges(write),
    inRoom: (scope: string) => made.has(scope),
    async discardSession(scope: string): Promise<void> {
      const found = kept.get(scope);
      if (found === undefined) return;
      found.session = null;
      found.events = [];
    },
    reads: {
      session: async (scope: string) => {
        const found = kept.get(scope);
        return found?.session ? { ...found.session, events: [...found.events] } : null;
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
      } satisfies CapturedMediaRepository,
      discard: async (scope: string) => void kept.delete(scope),
      values: (scope: string): ScriptStorageProvider => ({
        scope,
        load: async () => storedEntries(saved.get(scope) ?? []),
      }),
      valueScopes: async () => [...saved.keys()].sort(),
    },
  };
}

// 4: a saved value stands in the row of its key (`src/storage-slots.ts`), 3: under the key's text, beside its session.
const DATABASE_VERSION = 4;
const ROOMS = "rooms";
const SESSIONS = "sessions";
const PLANS = "plans";
const EVENTS = "events";
const MEDIA = "media";
// A saved value's text (`storedText`) by [scope, key].
const VALUES = "values";
const ROOM_STORES = [ROOMS, SESSIONS, PLANS, EVENTS, MEDIA, VALUES] as const;
type Store = (typeof ROOM_STORES)[number];

/**
 * Opens the kept sessions of this browser in IndexedDB (`teasescript-kept-sessions`): sessions and their plans by
 * scope, events by scope and position, photos by scope and reference, and saved values by scope and key. Each operation
 * is one transaction. Rejects when IndexedDB is unavailable or refused.
 */
export async function openIndexedDbKeptSessionStore(
  name = "teasescript-kept-sessions",
): Promise<SavedDataStore> {
  const database = await browserDatabase(() => openDatabase(name, false));
  const { publish, placeSeen, editValue, clear, replaceScope } = scopeChanges(
    indexedDbWriter(database),
  );
  return { ...indexedDbReads(database), publish, placeSeen, editValue, clear, replaceScope };
}

/**
 * Opens the debug rooms of this browser in IndexedDB (`teasescript-debug-rooms`): as kept sessions, and each room's
 * saved values by scope. Each operation is one transaction. Rejects when IndexedDB is unavailable or refused.
 */
export async function openIndexedDbKeptRoomStore(
  name = "teasescript-debug-rooms",
): Promise<KeptRoomStore> {
  const database = await browserDatabase(() => openDatabase(name, true));
  const { publish, placeSeen, editValue, clear, create, discardRoom } = scopeChanges(
    indexedDbWriter(database, true),
  );
  const { valueScopes: _valueScopes, ...sessions } = indexedDbReads(database);
  return {
    ...sessions,
    publish,
    placeSeen,
    editValue,
    clear,
    create,
    discard: discardRoom,
    read: (scope) =>
      transact(database, [ROOMS, SESSIONS], "readonly", (transaction, done) =>
        got(transaction.objectStore(ROOMS).getKey(scope), (room) => {
          if (room === undefined) return done(null);
          got(transaction.objectStore(SESSIONS).getKey(scope), (session) =>
            done({ session: session !== undefined }),
          );
        }),
      ),
    values: (scope) => valuesOf(database, scope, true),
    discardSession: (scope) =>
      transact<void>(database, [SESSIONS, PLANS, EVENTS], "readwrite", (transaction) =>
        deleteSession(transaction, scope),
      ),
  };
}

function openDatabase(name: string, rooms: boolean): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new DOMException("IndexedDB is unavailable.", "NotSupportedError"));
      return;
    }
    const request = indexedDB.open(name, DATABASE_VERSION);
    request.onupgradeneeded = ({ oldVersion }) => {
      const database = request.result;
      if (oldVersion === 3) return rowsFromKeys(request.transaction!.objectStore(VALUES));
      // The data of a version before 3 is not carried over (README-FIRST.md "Project phase").
      // The list is live: each deletion shortens it.
      for (const store of Array.from(database.objectStoreNames)) database.deleteObjectStore(store);
      if (rooms) database.createObjectStore(ROOMS, { keyPath: "scope" });
      database.createObjectStore(SESSIONS, { keyPath: "scope" });
      database.createObjectStore(PLANS, { keyPath: "scope" });
      database.createObjectStore(EVENTS);
      database.createObjectStore(MEDIA, { keyPath: ["namespace", "reference"] });
      database.createObjectStore(VALUES);
    };
    request.onblocked = () =>
      reject(new DOMException("Kept session storage is blocked.", "InvalidStateError"));
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);
  });
}

// Every key [scope, …] sorts between [scope] and [scope, []]: arrays sort after numbers and strings.
const scopeRange = (scope: string) => IDBKeyRange.bound([scope], [scope, []]);
/** The scope and key of a `VALUES` row, or `null` for a row no writer here makes. */
const valueKey = (row: IDBValidKey): readonly [scope: string, key: string] | null =>
  Array.isArray(row) && row.length === 2 && typeof row[0] === "string" && typeof row[1] === "string"
    ? [row[0], row[1]]
    : null;
/** The key and text of a scope's `VALUES` rows, `texts[i]` stored under `keys[i]`, but those no writer here makes. */
const valueRows = <T>(keys: readonly IDBValidKey[], texts: readonly T[]) =>
  keys.flatMap((row, index) => {
    const key = valueKey(row);
    return key === null ? [] : [[key[1], texts[index]!] as const];
  });
const eventsFrom = (scope: string, from: number) =>
  IDBKeyRange.bound([scope, from], [scope, Infinity]);
/** Deletes the session the scope keeps: its record, plan and events. */
function deleteSession(transaction: IDBTransaction, scope: string): void {
  transaction.objectStore(SESSIONS).delete(scope);
  transaction.objectStore(PLANS).delete(scope);
  transaction.objectStore(EVENTS).delete(scopeRange(scope));
}

/** Makes `rows` the scope's saved values. */
function replaceValues(transaction: IDBTransaction, scope: string, rows: StoredValues): void {
  const values = transaction.objectStore(VALUES);
  values.delete(scopeRange(scope));
  for (const [key, text] of rows) values.put(text, [scope, key]);
}

/** Puts each value a run changed, or deletes the key it no longer holds. */
function changeRows(
  { rows, changed }: RunValues,
  put: (key: string, text: string) => void,
  remove: (key: string) => void,
): void {
  const held = new Map(rows);
  for (const key of changed) {
    const text = held.get(key);
    if (text === undefined) remove(key);
    else put(key, text);
  }
}

/** Deletes the scope's photos but those `retained` names; `missing` runs where one of those is not stored. */
function retainPhotos(
  transaction: IDBTransaction,
  scope: string,
  retained: readonly string[],
  missing: () => void,
): void {
  const media = transaction.objectStore(MEDIA);
  got(media.getAllKeys(scopeRange(scope)), (keys) => {
    const absent = new Set<unknown>(retained);
    for (const key of keys) if (Array.isArray(key) && !absent.delete(key[1])) media.delete(key);
    if (absent.size > 0) missing();
  });
}

/**
 * Runs `work` in one transaction of `database` over `stores` and resolves with its result once the transaction committed;
 * `work` receives a `fail` that aborts the transaction with an error, so nothing it wrote stays. A transaction that may
 * write never holds the saved values: only `indexedDbWriter` takes one that does.
 */
function transact<T>(
  database: BrowserDatabase,
  stores: readonly Store[],
  mode: "readonly",
  work: TransactionWork<T>,
): Promise<T>;
function transact<T>(
  database: BrowserDatabase,
  stores: readonly Exclude<Store, typeof VALUES>[],
  mode: "readwrite",
  work: TransactionWork<T>,
): Promise<T>;
function transact<T>(
  database: BrowserDatabase,
  stores: readonly Store[],
  mode: "readonly" | "readwrite",
  work: TransactionWork<T>,
): Promise<T> {
  return committed(database, stores, mode, work);
}

type TransactionWork<T> = (
  transaction: IDBTransaction,
  done: (result: T) => void,
  fail: (error: Error) => void,
) => void;

/** `transact` over any store. */
function committed<T>(
  database: BrowserDatabase,
  stores: readonly Store[],
  mode: "readonly" | "readwrite",
  work: TransactionWork<T>,
): Promise<T> {
  return new Promise((resolve, reject) =>
    database.begin(
      stores,
      mode,
      (transaction) => {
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
      },
      reject,
    ),
  );
}

const requestError = (event: Event) =>
  event.target instanceof IDBRequest ? event.target.error : null;

const got = <T>(request: IDBRequest<T>, then: (value: T) => void) => {
  request.onsuccess = () => then(request.result);
};

/**
 * The one writer of the browser's saved values: each change in one transaction over them and all it touches, which reads
 * the scope's session first. `rooms`: a debug rooms' database.
 */
function indexedDbWriter(database: BrowserDatabase, rooms = false): ScopeWriter {
  return async (scope, change, admit) => {
    if (change.kind === "keep" && change.update.values === null) throw unreadValues();
    // Bytes are read before the transaction starts, which commits once no request of it is pending.
    const photos =
      change.kind === "create"
        ? await Promise.all(change.photos.map(storableCapturedMedia))
        : change.kind === "replace" && change.session !== null
          ? await Promise.all(change.session.photos.map(storableCapturedMedia))
          : [];
    const edited = change.kind === "edit" ? editedText(change.edit) : null;
    return committed<EditOutcome>(
      database,
      writtenStores(change, rooms),
      "readwrite",
      (transaction, done, fail) => {
        const values = transaction.objectStore(VALUES);
        const sessions = transaction.objectStore(SESSIONS);
        // In its first request's answer the transaction follows those before it.
        got(sessions.get(scope), (kept: Record<string, unknown> | undefined) => {
          try {
            admit();
          } catch (error) {
            return fail(error instanceof Error ? error : new Error(String(error)));
          }
          switch (change.kind) {
            case "keep":
              return keepSession(transaction, scope, kept, change.update, done, fail);
            case "replace":
              replaceValues(transaction, scope, change.rows);
              deleteSession(transaction, scope);
              transaction.objectStore(MEDIA).delete(scopeRange(scope));
              if (change.session !== null) putImported(transaction, scope, change.session, photos);
              return done("stored");
            case "edit": {
              const { rows, expected } = change.edit;
              const make = () =>
                whetherUnfinished(transaction, scope, kept, (unfinished) => {
                  if (unfinished) return done("unfinished");
                  const held: unknown[] = [];
                  for (const row of rows)
                    got(values.get([scope, row]), (text) => {
                      if (held.push(text) < rows.length) return;
                      if (!holdsValue(held, expected)) return done("changed");
                      for (const each of rows) values.delete([scope, each]);
                      if (edited !== null) values.put(edited, [scope, rows[0]]);
                      done("stored");
                    });
                });
              if (!rooms) return make();
              return got(transaction.objectStore(ROOMS).getKey(scope), (room) =>
                room === undefined ? fail(missingRoom()) : make(),
              );
            }
            case "create":
              // Nothing of an earlier room may stay; `add` fails when the scope has a room.
              deleteSession(transaction, scope);
              transaction.objectStore(MEDIA).delete(scopeRange(scope));
              transaction.objectStore(ROOMS).add({ scope });
              replaceValues(transaction, scope, change.rows);
              for (const photo of photos)
                transaction.objectStore(MEDIA).add({ ...photo, namespace: scope });
              return done("stored");
            case "discard":
              transaction.objectStore(ROOMS).delete(scope);
              deleteSession(transaction, scope);
              transaction.objectStore(MEDIA).delete(scopeRange(scope));
              replaceValues(transaction, scope, []);
              return done("stored");
            default:
              change satisfies never;
          }
        });
      },
    );
  };
}

function writtenStores(change: ScopeChange, rooms: boolean): readonly Store[] {
  switch (change.kind) {
    case "keep":
      return [
        SESSIONS,
        PLANS,
        EVENTS,
        VALUES,
        ...(change.update.replaces?.photos == null ? [] : ([MEDIA] as const)),
      ];
    case "replace":
      return [SESSIONS, PLANS, EVENTS, MEDIA, VALUES];
    case "edit":
      return [SESSIONS, EVENTS, VALUES, ...(rooms ? ([ROOMS] as const) : [])];
    case "create":
    case "discard":
      return ROOM_STORES;
  }
}

/** Whether the session `kept` can still play: any that its last event does not prove ended, one that cannot be read too. */
function whetherUnfinished(
  transaction: IDBTransaction,
  scope: string,
  kept: Record<string, unknown> | undefined,
  then: (unfinished: boolean) => void,
): void {
  if (kept === undefined) return then(false);
  const count = kept["eventCount"];
  if (typeof count !== "number" || !Number.isSafeInteger(count) || count < 1) return then(true);
  got(transaction.objectStore(EVENTS).get([scope, count - 1]), (event) => then(!provesEnd(event)));
}

/**
 * A keep over `previous`, the scope's session. The plan never changes while the session runs, so it is written only
 * when it is given, which the session's first step does, and goes with the session: a later step reads and writes only
 * the snapshot, marks, event count, and new events, and its plan is there whenever its session is.
 */
function keepSession(
  transaction: IDBTransaction,
  scope: string,
  previous: Record<string, unknown> | undefined,
  update: KeptSessionUpdate,
  done: (outcome: EditOutcome) => void,
  fail: (error: Error) => void,
): void {
  if (update.planJson === null && previous === undefined) return fail(noPlan());
  const events = transaction.objectStore(EVENTS);
  const photos = update.replaces?.photos ?? null;
  if (update.replaces === undefined) {
    const eventCount = previous?.["eventCount"] ?? 0;
    if (typeof eventCount !== "number" || update.eventsFrom > eventCount) return fail(eventGap());
    events.delete(eventsFrom(scope, update.eventsFrom));
  } else {
    // The session kept before goes in this transaction, whatever its record holds, with every photo of the scope the new
    // one does not keep.
    events.delete(scopeRange(scope));
    if (photos !== null) retainPhotos(transaction, scope, photos, () => fail(missingPhoto()));
  }
  if (update.planJson !== null)
    transaction
      .objectStore(PLANS)
      .put({
        scope,
        planJson: update.planJson,
        ...(typeof update.release === "string" ? { release: update.release } : {}),
      });
  update.eventsJson.forEach((event, index) =>
    events.put(event, [scope, update.eventsFrom + index]),
  );
  transaction
    .objectStore(SESSIONS)
    .put({
      scope,
      snapshotJson: update.snapshotJson,
      marks: update.marks,
      eventCount: update.eventsFrom + update.events.length,
      ...(update.recording === undefined ? {} : { recording: update.recording }),
    });
  const values = transaction.objectStore(VALUES);
  changeRows(
    update.values!,
    (key, text) => values.put(text, [scope, key]),
    (key) => values.delete([scope, key]),
  );
  done("stored");
}

/** The session an import brings, with its `photos`, over a scope whose own just went. */
function putImported(
  transaction: IDBTransaction,
  scope: string,
  session: ImportedSession,
  photos: readonly Awaited<ReturnType<typeof storableCapturedMedia>>[],
): void {
  for (const photo of photos) transaction.objectStore(MEDIA).put({ ...photo, namespace: scope });
  const events = transaction.objectStore(EVENTS);
  session.eventsJson.forEach((event, index) => events.put(event, [scope, index]));
  transaction
    .objectStore(PLANS)
    .put({
      scope,
      planJson: session.planJson,
      ...(typeof session.release === "string" ? { release: session.release } : {}),
    });
  transaction
    .objectStore(SESSIONS)
    .put({
      scope,
      snapshotJson: session.snapshotJson,
      marks: session.marks,
      eventCount: session.eventsJson.length,
    });
}

/** What a browser's store reads, and the writes that leave the saved values as they are. */
function indexedDbReads(
  database: BrowserDatabase,
): Omit<SavedDataStore, "publish" | "placeSeen" | "editValue" | "clear" | "replaceScope"> {
  return {
    session: (scope) =>
      transact(database, [SESSIONS, PLANS, EVENTS], "readonly", (transaction, done) =>
        got(
          transaction.objectStore(SESSIONS).get(scope),
          (session: Record<string, unknown> | undefined) => {
            if (session === undefined) return done(null);
            got(
              transaction.objectStore(PLANS).get(scope),
              (plan: Record<string, unknown> | undefined) =>
                got(transaction.objectStore(EVENTS).getAll(eventsFrom(scope, 0)), (records) =>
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
      transact<void>(database, [SESSIONS, PLANS, EVENTS, MEDIA], "readwrite", (transaction) => {
        deleteSession(transaction, scope);
        transaction.objectStore(MEDIA).delete(scopeRange(scope));
      }),
    values: (scope) => valuesOf(database, scope, false),
    valueScopes: () =>
      transact(database, [VALUES], "readonly", (transaction, done) =>
        got(transaction.objectStore(VALUES).getAllKeys(), (keys) =>
          done([...new Set(keys.flatMap((key) => valueKey(key)?.[0] ?? []))].sort()),
        ),
      ),
  };
}

/** The scope's saved values as stored, each its key and text. */
function readValues(
  transaction: IDBTransaction,
  scope: string,
  then: (rows: (readonly [string, unknown])[]) => void,
): void {
  const values = transaction.objectStore(VALUES);
  got(values.getAllKeys(scopeRange(scope)), (keys) =>
    got(values.getAll(scopeRange(scope)), (texts) => then(valueRows<unknown>(keys, texts))),
  );
}

/** The saved values of `scope`; `inRoom`: a debug room's, whose read fails once the room is gone. */
function valuesOf(
  database: BrowserDatabase,
  scope: string,
  inRoom: boolean,
): ScriptStorageProvider {
  return {
    scope,
    load: async () =>
      storedEntries(
        await transact<(readonly [string, unknown])[]>(
          database,
          inRoom ? [VALUES, ROOMS] : [VALUES],
          "readonly",
          (transaction, done, fail) => {
            const read = () => readValues(transaction, scope, done);
            if (!inRoom) return read();
            got(transaction.objectStore(ROOMS).getKey(scope), (found) =>
              found === undefined ? fail(missingRoom()) : read(),
            );
          },
        ),
      ),
  };
}
