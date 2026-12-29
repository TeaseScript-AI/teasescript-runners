import type { RuntimeFailureSnapshot, RuntimeSnapshot } from "../../src/index.js";
import type { PlayerEvent } from "../runtime/runtime-adapter.js";
import { serializeValidatedRuntimeJson } from "../../src/canonical-json.js";
import { capturedMediaReferences } from "../media/captured-media-persistence.js";
import {
  DEBUG_EXPORT_VERSION,
  debugBuildRevisions,
  type DebugBuild,
  type DebugExport,
  type DebugIncident,
  type DebugPackage,
  type DebugPhoto,
  type DebugPhotoUse,
  type DebugSelection,
} from "./debug-export-file.js";
import {
  DebugExportError,
  type DebugEditedWhileDebugging,
  type DebugRewoundWhileDebugging,
} from "./debug-history-marks.js";
import type { DebugRecording, PreparedExport } from "../engine-bridge/session-protocol.js";
import { capturedMediaReferencesIn } from "../persistence/kept-sessions.js";
import type { PlayerTranscriptEntryPresentation } from "../presentation/model.js";

/**
 * What the Playroom knows when the player asks for a debug export, frozen then, so that the preview, its size, and the
 * download describe one export while play continues. Owner decision (DEBUGGER.md "Debug export"): noise is never
 * collected; personal content is chosen per export and off by default.
 */
export interface DebugExportCandidate {
  readonly build: Pick<DebugBuild, "commit" | "dirty" | "mode" | "appVersion">;
  readonly package: Pick<DebugPackage, "id" | "version">;
  readonly session: {
    /** The session's state, or `null` when it cannot be exported, such as one with a list too long to enumerate. */
    readonly snapshot: RuntimeSnapshot | null;
    /** How the session failed, as it shows it, also when its state cannot be exported; `null` when it did not. */
    readonly failure: RuntimeFailureSnapshot | null;
    readonly events: readonly PlayerEvent[];
    readonly transcriptEntries: readonly PlayerTranscriptEntryPresentation[];
  } | null;
  readonly recording: DebugRecording | null;
  /**
   * Prepares in the host what needs the engine (`exportPrepare`): the plan's hash, and when `replay` is chosen, the
   * replay data, of the recording's plan before the shown one.
   */
  readonly prepare: (replay: boolean) => Promise<PreparedExport>;
  /** Lets go of what the host holds for this candidate (its export ticket); the dialog calls it as it retires it. */
  readonly release: () => void;
  /** The error name of an exception of the Playroom itself that stopped the session. */
  readonly hostError: string | null;
  /** The session's "Edited while debugging" mark from Debug's storage editor; `null` when it was not edited. */
  readonly editedWhileDebugging: DebugEditedWhileDebugging | null;
  /** The session's "Rewound while debugging" mark from Debug's rewind; `null` when it was not rewound. */
  readonly rewoundWhileDebugging: DebugRewoundWhileDebugging | null;
  readonly photos: readonly DebugPhotoCandidate[];
  /** Playroom settings, geometry, and browser details, exported only when chosen. */
  readonly player: Readonly<Record<string, string | number | boolean | null>>;
  readonly host: DebugHostDiagnostics;
}

/**
 * The Playroom's own observations, as Debug's Now view and the notices show them. Its states and kinds are part of the
 * technical report; paths, sources, notice messages, and Debug log lines can repeat script text, so they come with
 * session text only. They describe this browser, which a replay of the engine calls does not reproduce.
 */
export interface DebugHostDiagnostics {
  readonly stage: {
    /** As Debug's Now view reports it, such as `unresolved` for a path the package lacks or `failed` to load. */
    readonly status: string;
    /** The authored path, or `null` for no image or a captured or chosen photo, whose reference stays private. */
    readonly path: string | null;
  };
  readonly media: readonly {
    readonly mediaId: number;
    readonly media: "audio" | "video";
    readonly loaded: boolean;
    readonly state: "running" | "paused";
    readonly source: string;
  }[];
  /** The current notices, such as blocked audio or a media file that could not be loaded. */
  readonly notices: readonly {
    readonly key: string;
    readonly level: string;
    readonly message: string;
  }[];
  /** The Debug log's lines, newest first, or `null` while the Debug menu is off. */
  readonly debugLog: readonly string[] | null;
}

/** A photo the session used, read only when the player includes it. */
export interface DebugPhotoCandidate {
  readonly reference: string;
  readonly mimeType: string;
  readonly byteLength: number;
  readonly width: number | null;
  readonly height: number | null;
  readonly usedBy: readonly DebugPhotoUse[];
  read(): Promise<Uint8Array<ArrayBuffer> | null>;
}

export interface DebugExportChoices extends DebugSelection {
  readonly photoReferences: ReadonlySet<string>;
}

/** Every personal category off: what each export starts with. */
export const NO_PERSONAL_CONTENT: DebugExportChoices = Object.freeze({
  savedValues: false,
  answers: false,
  replay: false,
  sessionText: false,
  photos: false,
  player: false,
  photoReferences: new Set<string>(),
});

export type DebugCategory = keyof DebugSelection;

/** The categories replay data discloses, because runtime state holds copies of them. */
export const REPLAY_PREREQUISITES = ["savedValues", "answers", "sessionText"] as const;

/**
 * The choices after the player turns `category` on or off. Replay data can be turned on only after its prerequisites,
 * and turning one of them off turns replay data off. Turning photos on selects the photos a recorded call used.
 */
export function chooseDebugCategory(
  choices: DebugExportChoices,
  candidate: DebugExportCandidate,
  category: DebugCategory,
  on: boolean,
): DebugExportChoices {
  if (
    category === "replay" &&
    on &&
    !REPLAY_PREREQUISITES.every((prerequisite) => choices[prerequisite])
  )
    return choices;
  const next = { ...choices, [category]: on };
  if (!on && REPLAY_PREREQUISITES.some((prerequisite) => prerequisite === category))
    next.replay = false;
  if (category === "photos")
    next.photoReferences = on
      ? new Set(
          candidate.photos
            .filter((photo) => photo.usedBy.some((use) => use.operation !== null))
            .map((photo) => photo.reference),
        )
      : new Set();
  return next;
}

export function chooseDebugPhoto(
  choices: DebugExportChoices,
  reference: string,
  on: boolean,
): DebugExportChoices {
  const photoReferences = new Set(choices.photoReferences);
  if (on) photoReferences.add(reference);
  else photoReferences.delete(reference);
  return { ...choices, photoReferences };
}

/** How many recent events and transcript entries an export keeps; diagnostic tuning, not a limit on scripts. */
const EVENT_TAIL = 256;
const TRANSCRIPT_TAIL = 50;

export interface DebugExportPart {
  readonly name: string;
  readonly detail: string;
}

/**
 * The export the choices give, with the parts the preview lists. Credentials and absolute file paths found in chosen
 * text are removed from readable sections; replay data that contains one is left out entirely, since removing it would
 * change what replays.
 */
export async function assembleDebugExport(
  candidate: DebugExportCandidate,
  choices: DebugExportChoices,
): Promise<{ readonly exported: DebugExport; readonly parts: readonly DebugExportPart[] }> {
  const { session, recording } = candidate;
  const parts: DebugExportPart[] = [];
  const omissions: string[] = [];
  const { snapshot, failure } = exportedStates(candidate);
  const incident = describeIncident(
    failure,
    candidate.hostError === null ? null : scrub(candidate.hostError),
  );
  parts.push({
    name: "Technical report",
    detail: `Build, versions, ${incident.code ?? incident.hostError ?? "no error"}${incident.path === null ? "" : ` at ${incident.path}:${incident.line}`}, the kinds of the last events, and the Stage, media, and notice states`,
  });

  const sections: Record<string, unknown> = {};
  const events = session?.events.slice(-EVENT_TAIL) ?? [];
  sections["eventsTail"] = choices.sessionText
    ? removeSecrets(events.map((event) => sessionTextEvent(event, choices)))
    : events.map((event) => ({ sequence: event.sequence, kind: event.kind }));
  if (choices.sessionText && session !== null) {
    const transcript = transcriptTail(session.transcriptEntries);
    sections["transcriptTail"] = removeSecrets(transcript);
    parts.push({
      name: "Session text",
      detail: `${transcript.length} recent message(s) and ${events.length} event(s) with their text`,
    });
  }
  const { host } = candidate;
  // The kind of a notice is its key up to any detail, such as the path in `unusable-media:<path>`.
  const noticeKind = (key: string) => key.split(":", 1)[0]!;
  sections["media"] = choices.sessionText
    ? removeSecrets({ stage: host.stage, media: host.media })
    : {
        stage: { status: host.stage.status },
        media: host.media.map(({ mediaId, media, loaded, state }) => ({
          mediaId,
          media,
          loaded,
          state,
        })),
      };
  sections["errors"] = choices.sessionText
    ? removeSecrets(host.notices)
    : host.notices.map((notice) => ({ kind: noticeKind(notice.key), level: notice.level }));
  if (choices.sessionText && host.debugLog !== null) {
    sections["debugLog"] = removeSecrets(host.debugLog);
    parts.push({ name: "Debug log", detail: `${host.debugLog.length} line(s)` });
  }
  if (choices.savedValues && snapshot !== null) {
    sections["storage"] = removeSecrets(snapshot.scriptStorage);
    parts.push({
      name: "Saved script values",
      detail: `${snapshot.scriptStorage.length} saved key(s)`,
    });
  } else if (choices.savedValues)
    omissions.push("Saved values were left out because the session's state could not be exported.");
  if (choices.answers) {
    const answers = recordedAnswers(recording);
    sections["answers"] = removeSecrets(answers);
    parts.push({ name: "Submitted answers", detail: `${answers.length} recorded answer(s)` });
    if (recording === null) omissions.push("No answers were recorded for this session.");
  }
  if (choices.player) {
    sections["player"] = removeSecrets(candidate.player);
    parts.push({
      name: "Playroom and browser details",
      detail: Object.keys(candidate.player).join(", "),
    });
  }

  const prepared = await candidate.prepare(choices.replay);
  let { checkpoint, checkpointRole, replay } = prepared;
  omissions.push(...prepared.omissions);
  if (choices.replay) {
    if (checkpoint !== null && containsSecretText({ checkpoint, replay })) {
      checkpoint = null;
      checkpointRole = null;
      replay = null;
      omissions.push(
        "Replay data was left out because it contains text that looks like a credential or a file path; removing it would change the replay.",
      );
    }
    // Replay data the export keeps needs an anchor the engine checkpointed; one left out above does not.
    if (
      prepared.anchorRefused &&
      checkpoint !== null &&
      replay !== null &&
      replay.anchorSnapshot !== null
    )
      throw new DebugExportError("invalid", "The replay anchor could not be checkpointed.");
    if (checkpoint !== null)
      parts.push({
        name: "Engine replay data",
        detail:
          replay === null
            ? "The current state, without recorded calls"
            : `The state, and ${replay.operations.length} recorded call(s) since ${replay.anchorSnapshot === null ? "the last good state" : "an earlier point"}${replay.complete ? "" : ` (incomplete: ${replay.reason})`}`,
      });
  }

  const photos: DebugPhoto[] = [];
  if (choices.photos)
    for (const candidatePhoto of candidate.photos) {
      if (!choices.photoReferences.has(candidatePhoto.reference)) continue;
      const data = await candidatePhoto.read().catch(() => null);
      if (data === null)
        omissions.push(`The bytes of ${candidatePhoto.reference} were not available.`);
      photos.push({
        reference: candidatePhoto.reference,
        mimeType: candidatePhoto.mimeType,
        byteLength: data?.length ?? candidatePhoto.byteLength,
        width: candidatePhoto.width,
        height: candidatePhoto.height,
        data,
        usedBy: candidatePhoto.usedBy,
      });
    }
  if (photos.length > 0)
    parts.push({ name: "Photos", detail: `${photos.length} original file(s)` });

  const exported: DebugExport = {
    format: "teasescript-debug-export",
    version: DEBUG_EXPORT_VERSION,
    build: { ...candidate.build, ...debugBuildRevisions() },
    package: { ...candidate.package, contentHash: prepared.contentHash },
    incident,
    editedWhileDebugging: candidate.editedWhileDebugging,
    rewoundWhileDebugging: candidate.rewoundWhileDebugging,
    selection: {
      savedValues: choices.savedValues,
      answers: choices.answers,
      replay: choices.replay,
      sessionText: choices.sessionText,
      photos: choices.photos,
      player: choices.player,
    },
    omissions,
    checkpoint,
    checkpointRole,
    replay,
    photos,
    sections,
  };
  return { exported, parts };
}

function exportedStates({
  session,
  recording,
}: Pick<DebugExportCandidate, "session" | "recording">) {
  // The session's actual state describes what happened, and without a session, the state its recording reaches; a
  // recording that stopped early ends at an earlier state. A state that cannot be exported is not shown, but how the
  // session failed there still is.
  const snapshot = session === null ? (recording?.endSnapshot ?? null) : session.snapshot;
  const failure = session === null ? (recording?.endFailure ?? null) : session.failure;
  // The state replay data checkpoints: where a complete recording's calls lead, which a failed session reached before
  // any later observation of time. An incomplete recording does not replay, so the actual state is the most useful.
  const replaySnapshot = recording?.complete === true ? recording.endSnapshot : snapshot;
  return { snapshot, failure, replaySnapshot };
}

/**
 * The last messages as the conversation shows them: a removed one has left it, and its say and removal stay in the
 * events.
 */
function transcriptTail(entries: readonly PlayerTranscriptEntryPresentation[]) {
  const shown: PlayerTranscriptEntryPresentation[] = [];
  for (let index = entries.length - 1; index >= 0 && shown.length < TRANSCRIPT_TAIL; index -= 1) {
    const entry = entries[index]!;
    if (entry.kind !== "message" || entry.removed !== true) shown.push(entry);
  }
  return shown
    .reverse()
    .map((entry) => ({
      ...(entry.kind === "message" ? { speaker: entry.speakerId } : {}),
      text: entry.text,
    }));
}

function describeIncident(
  failure: RuntimeFailureSnapshot | null,
  hostError: string | null,
): DebugIncident {
  if (failure !== null)
    return {
      kind: "runtimeFailure",
      code: failure.code,
      path: failure.path,
      line: failure.span.start.line + 1,
      column: failure.span.start.column + 1,
      hostError: null,
    };
  return {
    kind: hostError === null ? "requested" : "hostError",
    code: null,
    path: null,
    line: null,
    column: null,
    hostError,
  };
}

/** Stands in for a value whose category the player did not choose. */
const LEFT_OUT = "[left out: not chosen]";

/**
 * Stands in for a lock step's text, file, password, or key, which a readable section never shows (docs/ENCRYPTION.md).
 */
const LOCK_LEFT_OUT = "[left out: lock content]";

/**
 * An event as session text. What the player saw stays: messages, their own transcript text, and button labels. Any other
 * event can hold a saved value, an answer, or a storage key (a request's options and default, a settlement's result, a
 * warning about a key), so it keeps its structure only, unless saved values and answers are chosen too. A lock step's
 * request never shows its text, file, password, or key, only its call, phase, public keys, and time lock.
 */
function sessionTextEvent(event: PlayerEvent, choices: DebugExportChoices) {
  if (
    event.kind === "actionRequested" &&
    event.action.kind === "lock" &&
    choices.savedValues &&
    choices.answers
  )
    return {
      ...event,
      action: {
        ...event.action,
        value: LOCK_LEFT_OUT,
        password: event.action.password === null ? null : LOCK_LEFT_OUT,
        key: event.action.key === null ? null : LOCK_LEFT_OUT,
      },
    };
  if (choices.savedValues && choices.answers) return event;
  const { kind, sequence } = event;
  switch (event.kind) {
    case "say":
    case "messageUpdated":
    case "messageRemoved":
    case "playerTranscript":
    case "permanentButtonPressed":
    case "exit":
      return event;
    case "actionRequested":
      return {
        kind,
        sequence,
        span: event.span,
        action: { kind: event.action.kind, actionId: event.action.actionId },
        leftOut: LEFT_OUT,
      };
    case "actionCompleted":
      return {
        kind,
        sequence,
        span: event.span,
        settlement: Object.fromEntries(
          Object.entries(event.settlement).filter(([field]) => SETTLEMENT_STRUCTURE.has(field)),
        ),
        leftOut: LEFT_OUT,
      };
    case "developerWarning":
    case "runtimeFailure":
      return { kind, sequence, code: event.code, span: event.span, message: LEFT_OUT };
    case "scriptStorageEdited":
      return { kind, sequence, operation: event.operation, key: LEFT_OUT };
  }
  // A new event kind must say what of it session text keeps.
  event satisfies never;
}

/** The fields of a settlement that say how an action ended without what it carried. */
const SETTLEMENT_STRUCTURE: ReadonlySet<string> = new Set([
  "actionKind",
  "actionId",
  "settlementKind",
  "outcome",
]);

/** The answers the Playroom submitted, from the recorded completions of interactions. */
function recordedAnswers(recording: DebugRecording | null): unknown[] {
  if (recording === null) return [];
  return recording.operations.flatMap((operation) => {
    const request = operation.args[0];
    if (
      operation.kind !== "completeAction" ||
      !isRecord(request) ||
      request["actionKind"] !== "interaction"
    )
      return [];
    return [
      {
        operation: operation.seq,
        actionId: request["actionId"],
        interactionKind: request["interactionKind"],
        payload: request["payload"],
        input: operation.input,
        outcome: operation.outcome,
      },
    ];
  });
}

/**
 * The photos an export can refer to, each once, with where they were used: recorded image answers and captures, and
 * saved values of the state shown and of the replay's states. A photo the export holds only otherwise has no use, such
 * as one in a variable of a replay that begins after a reload or a rewind, in an event, or in another recorded call.
 * What the export leaves out does not count: the state shown beyond its saved values, and older events and messages.
 */
export function debugPhotoUses(
  candidate: Pick<DebugExportCandidate, "session" | "recording">,
): ReadonlyMap<string, readonly DebugPhotoUse[]> {
  const { session, recording } = candidate;
  const { snapshot, replaySnapshot } = exportedStates(candidate);
  const uses = new Map<string, DebugPhotoUse[]>();
  const add = (reference: string, use: DebugPhotoUse) => {
    const list = uses.get(reference) ?? [];
    list.push(use);
    uses.set(reference, list);
  };
  for (const operation of recording?.operations ?? []) {
    const request = operation.args[0];
    if (operation.kind !== "completeAction" || !isRecord(request) || !isRecord(request["payload"]))
      continue;
    const payload = request["payload"];
    const actionId = typeof request["actionId"] === "number" ? request["actionId"] : null;
    if (payload["kind"] === "image" && typeof payload["reference"] === "string")
      add(payload["reference"], { relation: "imageAnswer", operation: operation.seq, actionId });
    const media = payload["media"];
    if (payload["kind"] === "captured" && isRecord(media) && typeof media["reference"] === "string")
      add(media["reference"], { relation: "capture", operation: operation.seq, actionId });
  }
  const saved = new Set<string>();
  for (const state of [snapshot, recording?.anchorSnapshot, replaySnapshot])
    for (const entry of state?.scriptStorage ?? [])
      for (const reference of capturedMediaReferences(entry.value)) saved.add(reference);
  for (const reference of saved)
    add(reference, { relation: "savedValue", operation: null, actionId: null });
  // A state's `storedFiles` names every stored file the session knew, which the export does not use by naming it.
  const unnamed = (state: RuntimeSnapshot | null | undefined) =>
    state === null || state === undefined ? null : { ...state, storedFiles: [] };
  const carried = [
    unnamed(replaySnapshot),
    unnamed(recording?.anchorSnapshot),
    recording?.operations ?? [],
    session?.events.slice(-EVENT_TAIL) ?? [],
    session === null ? [] : transcriptTail(session.transcriptEntries),
  ];
  for (const reference of mediaReferencesIn(carried))
    if (!uses.has(reference)) uses.set(reference, []);
  return uses;
}

/**
 * The captured-media references in plain data, also within a text or a property name. It reads the data in place, so
 * neither deep data nor a state too long to write as one text is a problem; an object reached twice is read once.
 */
function mediaReferencesIn(data: readonly unknown[]): Set<string> {
  const texts: string[] = [];
  const seen = new Set<object>();
  const pending = [...data];
  while (pending.length > 0) {
    const current = pending.pop();
    if (typeof current === "string") texts.push(current);
    else if (typeof current === "object" && current !== null && !seen.has(current)) {
      seen.add(current);
      if (Array.isArray(current)) for (const item of current) pending.push(item);
      else for (const [key, item] of Object.entries(current)) pending.push(key, item);
    }
  }
  // Searched one text at a time, never joined.
  return capturedMediaReferencesIn(texts);
}

// Text that looks like a credential or an absolute file path. Detection cannot prove text free of secrets; the dialog
// says so, and the player reviews the preview. Credentials are found anywhere, also in a URL.
const CREDENTIAL_PATTERNS = [
  /\b(?:sk|pk|rk)[-_](?:live|test|proj)?[-_]?[A-Za-z0-9]{16,}/gu,
  /\b(?:ghp|gho|ghs|ghu|github_pat)_[A-Za-z0-9_]{16,}/gu,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/gu,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/gu,
  /\bBearer\s+[A-Za-z0-9._~+/-]{16,}/gu,
];
// A path outside a URL: a rooted one of at least two parts such as /srv/notes.txt, a drive path such as C:\notes or
// C:/notes, a network path such as \\server\share (also as \server\share, as message markup shows it) or
// //server/share, or a file URL.
const PATH_PATTERNS = [
  /(?:^|[\s"'(=])(?:\/{1,2}[^\s"'()/]+\/[^\s"')]+|[A-Za-z]:[\\/][^\s"')]+|\\{1,2}[^\s"'()\\]+\\[^\s"')]+)/gu,
  /\b[Ff][Ii][Ll][Ee]:\/\/[^\s"')]+/gu,
];
// A URL other than a file URL, whose path is part of an address, not of this computer.
const URL_PATTERN = /\b(?![Ff][Ii][Ll][Ee]:)[A-Za-z][A-Za-z0-9+.-]*:\/\/[^\s"'<>]*/gu;

type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

/** A copy of plain data with credential- and path-like text replaced; iterative, so deep data is no problem. */
function removeSecrets(value: unknown): JsonValue {
  const copy: JsonValue = JSON.parse(serializeValidatedRuntimeJson(value));
  if (typeof copy === "string") return scrub(copy);
  const pending: JsonValue[] = [copy];
  for (let current = pending.pop(); current !== undefined; current = pending.pop()) {
    if (Array.isArray(current))
      current.forEach((item, index) => {
        if (typeof item === "string") current[index] = scrub(item);
        else if (item !== null && typeof item === "object") pending.push(item);
      });
    else if (current !== null && typeof current === "object")
      for (const [key, item] of Object.entries(current)) {
        if (typeof item === "string") current[key] = scrub(item);
        else if (item !== null && typeof item === "object") pending.push(item);
      }
  }
  return copy;
}

/** Whether any text in plain data, a property name included, is something {@link scrub} removes. */
function containsSecretText(value: unknown): boolean {
  const pending: unknown[] = [JSON.parse(serializeValidatedRuntimeJson(value))];
  for (let current = pending.pop(); current !== undefined; current = pending.pop()) {
    if (typeof current === "string") {
      if (scrub(current) !== current) return true;
    } else if (Array.isArray(current)) for (const item of current) pending.push(item);
    else if (current !== null && typeof current === "object")
      for (const [key, item] of Object.entries(current)) pending.push(key, item);
  }
  return false;
}

function scrub(text: string): string {
  let result = "";
  let last = 0;
  for (const url of text.matchAll(URL_PATTERN)) {
    result += removePaths(text.slice(last, url.index)) + url[0];
    last = url.index + url[0].length;
  }
  result += removePaths(text.slice(last));
  for (const pattern of CREDENTIAL_PATTERNS) result = result.replace(pattern, " [removed]");
  return result;
}

function removePaths(text: string): string {
  let result = text;
  for (const pattern of PATH_PATTERNS) result = result.replace(pattern, " [removed]");
  return result;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
