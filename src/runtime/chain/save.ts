import { RUNTIME_ABI } from "../entries/library.js";
import { type LoopSource, loopItemsFrom } from "../entries/loops.js";
import type { PendingReference } from "../native/operations/prepared-references.js";
import {
  canonicalSpeaker,
  type NativeSpeaker,
  nativeSpeakers,
} from "../native/operations/speakers.js";
import type { NativeValue } from "../native/values/native-value.js";
import { RuntimeDataError } from "../operations/support.js";
import { readSaveText, writeSave } from "../snapshot/save-envelope.js";
import {
  SaveRecordLookup,
  SaveRecordNumbering,
  type ScopeRecord,
} from "../snapshot/save-records.js";
import {
  isRecord,
  malformed,
  readSaveValue,
  writeSaveSlot,
  writeSaveValue,
} from "../snapshot/save-values.js";
import {
  RUNTIME_SNAPSHOT_FORMAT,
  RUNTIME_SNAPSHOT_VERSION,
  type RuntimeSpeakerSnapshot,
} from "../snapshot/state.js";
import type { RegionSlotFacts } from "../../plan/table-slots.js";
import { type GeneratedBuild, regionFacts } from "./build.js";
import { type ChainFrame, frameRecords, type GeneratedState } from "./chain.js";
import {
  type Creators,
  emptyCreators,
  readCreators,
  savedButtonAction,
  savedMediaAction,
  savedQueue,
  savedTimerAction,
} from "./creators.js";
import { savedSettledMedia } from "./media-saves.js";
import { savedHandle } from "./save-handles.js";
import { TERMINAL, type WrittenFrame, readChain, writtenFrame } from "./save-chain.js";
import { admittedFamily, familyField, familyNames, listed } from "./waiting-kinds.js";

/** What a save's writer and reader read of a loaded build. */
export type SavedBuild = Pick<
  GeneratedBuild<unknown>,
  "facts" | "code" | "roots" | "functions" | "blocks" | "captured" | "debug" | "events"
>;

// A save of a session of generated code: its writer and reader, on the save's data layer (`../snapshot/save-*.ts`).
// The state's keys and order are the format's (`SAVE_STATE_KEYS`); frames name their activation records by number, and
// slots are as `README.md` ("A save") gives them. It saves a session waiting, running on after a settlement, at a stop,
// hold or unit row, ended, or not started: with no draw yet (#3040) or paused at its first instruction's draw (#4637).

/** The state's keys, in the order a save writes them. */
const SAVE_STATE_KEYS = [
  "status",
  "failure",
  "maxCallDepth",
  "debugMode",
  "currentSessionTimeMs",
  "observedSessionTimeMs",
  "nextEventSequence",
  "nextActionId",
  "nextTimerId",
  "nextMediaId",
  "nextPermanentButtonId",
  "nextSpeakerId",
  "rng",
  "randomControl",
  "chatPacingSettings",
  "temporalCaptures",
  "playerProfile",
  "lastVersion",
  "globals",
  "speakers",
  "defaultSpeaker",
  "warnedSpeakerIds",
  "chain",
  "activations",
  "scopes",
  "foregroundAction",
  "interactionResultHandoff",
  "lastSettlement",
  "backgroundActions",
  "settledTimers",
  "settledMedia",
  "pendingTimerHandlers",
  "admittedPresses",
  "liveMessages",
  "stageImage",
  "cameraView",
  "capturedImages",
  "storedFiles",
  "scriptStorage",
  "scriptStoragePersistent",
] as const;

/** The state's keys a session holds that a save does not: the format the envelope names, and a speaker no stop has. */
type Unsaved = "format" | "version" | "contextualSpeaker";

/**
 * A session of generated code's whole position: its state, its globals' and speakers' native owners, its chain, and who
 * started each of its timers.
 */
export interface GeneratedPosition {
  readonly state: GeneratedState;
  readonly globals: Map<string, NativeValue>;
  readonly speakers: NativeSpeaker[];
  readonly chain: ChainFrame[];
  readonly creators: Creators;
}

/** The statuses of a session at a stop that this part saves: waiting on an action, or running on after one settled. */
const RESUMABLE = new Set<unknown>(["waiting", "running"]);

/** Content of a family a save does not admit yet: the field holding it, the family by name, and why. */
interface UnadmittedContent {
  readonly field: string;
  readonly group: string;
  readonly message: string;
}

/**
 * The first field of `state` holding content of a family this runtime does not save yet, or `null`: captured images,
 * stored files and script storage unless an admitted family's records hold them, an action of a kind `WAITING_KINDS`
 * does not admit, and a handoff of a result no admitted family hands on.
 */
function unadmittedContent(state: GeneratedState): UnadmittedContent | null {
  const refuse = (field: string, group: string, need: string): UnadmittedContent => ({
    field,
    group,
    message: `A save's ${field} must be ${need}: ${group} are not admitted by this runtime yet.`,
  });
  if (
    state.backgroundActions.some(
      (action) =>
        action.kind !== "timer" && action.kind !== "media" && action.kind !== "permanentButton",
    )
  )
    return refuse(
      "backgroundActions",
      "background actions of other kinds",
      "timers, media and buttons alone",
    );
  for (const [field, group] of [
    ["capturedImages", "captured images"],
    ["storedFiles", "stored files"],
    ["scriptStorage", "script storage"],
  ] as const)
    if (!familyField(field) && state[field].length > 0) return refuse(field, group, "empty");
  const handoff = state.interactionResultHandoff;
  if (handoff !== null && admittedFamily(handoff.actionKind)?.handoff !== true) {
    const handing = familyNames(true);
    return refuse(
      "interactionResultHandoff",
      `results of actions other than ${handing.plural}`,
      listed(["null", ...handing.singular.map((name) => `${name}'s`)], "or"),
    );
  }
  for (const [field, kind] of [
    ["foregroundAction", state.foregroundAction?.kind],
    ["lastSettlement", state.lastSettlement?.actionKind],
  ] as const)
    if (kind !== undefined && admittedFamily(kind) === null) {
      const admitted = familyNames(false);
      const group = `actions other than ${admitted.plural}`;
      return {
        field,
        group,
        message: `A save's ${field} must be ${listed(admitted.singular, "or")}: ${group} are not admitted by this runtime yet.`,
      };
    }
  return null;
}

/**
 * The refusal of a save of a session holding content of a family this runtime does not save yet
 * (`unadmittedContent`), or at a status it does not: not a defect, and the session is unchanged and goes on. The
 * Playroom answers it as a session it cannot keep. `field` is the state's field holding it, `group` the family.
 */
class SaveNotAdmitted extends Error {
  readonly field: string;
  readonly group: string;

  public constructor({ field, group, message }: UnadmittedContent) {
    super(message);
    this.name = "SaveNotAdmitted";
    this.field = field;
    this.group = group;
  }
}

/**
 * The save of a session at a stop: its text, the build's code identity in its envelope. Content this runtime does not
 * save yet is refused first, as `SaveNotAdmitted`, before anything is converted.
 */
export function writeGeneratedSave(
  build: SavedBuild,
  { state, globals, speakers, chain, creators }: GeneratedPosition,
): string {
  // A session that has not started is written as `readSavedState` reads it: a recording's anchor at Start (#3040).
  if (!RESUMABLE.has(state.status) && !TERMINAL.has(state.status) && state.status !== "ready")
    throw new SaveNotAdmitted({
      field: "status",
      group: `sessions that are ${state.status}`,
      message: `A save of a session that is ${state.status} is not written by this runtime yet.`,
    });
  const unadmitted = unadmittedContent(state);
  if (unadmitted !== null) throw new SaveNotAdmitted(unadmitted);
  // Every instruction clears the contextual speaker when it ends, so no stop holds one; a save does not.
  if (state.contextualSpeaker !== null)
    throw new RuntimeDataError(
      "TSR101",
      "A session at a stop holds a contextual speaker, which every instruction clears when it ends.",
    );
  const records = new SaveRecordNumbering();
  const frames = chain.map((frame) =>
    writeFrame(frame, regionFacts(build, frame), records, globals),
  );
  // After the chain: the records a timer's, a button's, media's or a queued block's creator names come after the
  // chain's in the numbering.
  const background = state.backgroundActions.map((action) =>
    action.kind === "timer"
      ? savedTimerAction(action, creators, records)
      : action.kind === "permanentButton"
        ? savedButtonAction(action, creators, records)
        : action.kind === "media"
          ? savedMediaAction(action, creators, records, state.pendingTimerHandlers)
          : action,
  );
  const queue = savedQueue(state.pendingTimerHandlers, creators, records);
  const saved: Record<string, unknown> = {};
  for (const key of SAVE_STATE_KEYS)
    saved[key] =
      key === "globals"
        ? [...globals].map(([name, value]) => ({ name, value: writeSaveValue(value) }))
        : key === "chain"
          ? frames
          : key === "activations"
            ? records.writeActivations()
            : key === "scopes"
              ? records.writeScopes()
              : key === "backgroundActions"
                ? background
                : key === "speakers"
                  ? speakers.map(canonicalSpeaker)
                  : key === "pendingTimerHandlers"
                    ? queue
                    : key === "settledMedia"
                      ? savedSettledMedia(build.facts, state, chain)
                      : state[key];
  return writeSave(build.code, saved);
}

/**
 * `frame` as a save holds it: its activation record and its shared records numbered first, a block's captures before
 * its record slots (`frameRecords`), as the reader mentions them, then its slots.
 */
function writeFrame(
  frame: ChainFrame,
  facts: RegionSlotFacts,
  records: SaveRecordNumbering,
  globals: Map<string, NativeValue>,
): WrittenFrame {
  const activation = records.activation(frame.activation);
  const scopes = new Set(frameRecords(frame, facts));
  for (const record of scopes) records.scope(record);
  const slots = frame.slots.map((slot, index) => {
    if (slot === undefined) return { unset: true };
    if (facts.references.has(index))
      // EVIDENCE: invariant: the region's slot list makes this slot a prepared reference's.
      return writeSaveSlot(savedHandle(frame, slot as PendingReference, globals, scopes), records);
    if (facts.records.has(index)) {
      // EVIDENCE: invariant: the region's slot list makes this slot a record's, which holds a scope record when set.
      const record = slot as ScopeRecord;
      return { scope: records.scope(record) };
    }
    const source = facts.sources.get(index);
    if (source === undefined) {
      // EVIDENCE: invariant: a slot that is neither unset, a loop source nor a reference's holds a native value.
      return writeSaveValue(slot as NativeValue);
    }
    // EVIDENCE: invariant: the region's slot list makes this slot a `for` loop's source.
    const loop = slot as LoopSource;
    const { items, start, length } = loop;
    const from = loopItemsFrom(loop, frame.slots[source.position], source.pairs);
    return {
      loopSource: {
        items: items === null ? null : items.slice(from).map(writeSaveValue),
        start,
        length,
      },
    };
  });
  switch (frame.kind) {
    case "root":
      return writtenFrame({ kind: "root", activation, place: frame.place, slots });
    case "function":
      return writtenFrame({
        kind: "function",
        functionId: frame.functionId,
        activation,
        place: frame.place,
        slots,
      });
    case "block":
      return writtenFrame({
        kind: "block",
        functionId: frame.functionId,
        activation,
        captures: frame.captures.map((record) => records.scope(record)),
        place: frame.place,
        slots,
        interruption: frame.interruption,
      });
  }
}

/**
 * The position a save's text holds, for `build`: the envelope against the build's code and its checksum
 * (`TSK001`–`TSK007`), then its state (`readSavedState`), all before any of it runs. `save` is that text, or what
 * `readSaveOnce` read of it against `build`'s code, so that a reader that chose the build by it hashes the save once.
 */
export function readGeneratedSave(build: SavedBuild, save: string | SaveRead): GeneratedPosition {
  const { state } =
    typeof save === "string"
      ? readSaveText(save, { code: build.code, supportedRuntimeAbis: [RUNTIME_ABI] })
      : save;
  return readSavedState(build, state);
}

/** A save's text as `readSaveOnce` read it: its envelope, code identity and checksum verified. */
export interface SaveRead {
  readonly state: unknown;
  readonly checksum: string;
  readonly atDebugStop: boolean;
}

/**
 * A save's `text` read once for a build of `code`, its release and debug forms alike: its envelope against `code` and
 * its checksum (`TSK001`–`TSK007`), its state, the checksum it verified, and whether that is the debug form
 * (`stateAtDebugStop`).
 */
export function readSaveOnce(text: string, code: GeneratedBuild<unknown>["code"]): SaveRead {
  const { state, checksum } = readSaveText(text, { code, supportedRuntimeAbis: [RUNTIME_ABI] });
  return { state, checksum, atDebugStop: stateAtDebugStop(state) };
}

/**
 * Whether save `text`'s top frame stands at a statement stop's, an event hold's or a unit row's address, a negative place, or its
 * session is paused at a draw in Step or Step to event or in an author's unit, also with no frame (#4637), so that a
 * debug build is the one to read it (#3027). Reads nothing else and never throws: a text it cannot read so is `false`,
 * and the release build's reader then refuses it.
 */
export function savedAtDebugStop(text: string): boolean {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return false;
  }
  return isRecord(parsed) && stateAtDebugStop(parsed.state);
}

/** `savedAtDebugStop` of a save's state. */
function stateAtDebugStop(state: unknown): boolean {
  if (!isRecord(state)) return false;
  try {
    const top: unknown = Array.isArray(state.chain) ? state.chain.at(-1) : undefined;
    return (
      (isRecord(top) &&
        typeof top.place === "number" &&
        Number.isSafeInteger(top.place) &&
        top.place < 0) ||
      steppedPause(state) ||
      authorsPause(state)
    );
  } catch {
    return false;
  }
}

/** Whether a save's state is paused at a draw in Step or Step to event, which only a debug build finishes. */
function steppedPause(state: Record<string, unknown>): boolean {
  const control = state.randomControl;
  const root = isRecord(control) && isRecord(control.pending) ? control.pending.root : undefined;
  return root === "step" || root === "stepToEvent";
}

/** Whether a save's state is paused at a draw in an author's unit, which only a debug build has. */
function authorsPause(state: Record<string, unknown>): boolean {
  const control = state.randomControl;
  return isRecord(control) && isRecord(control.pending) && control.pending.unit === "instruction";
}

/**
 * The position a save's state holds, decoded as the writer wrote it. The envelope's checksum shows that the state is the
 * text written with it, not who wrote it (ADR 0028 point 5), so nothing it holds is checked here but the build that
 * reads it: a save at a debug stop, or paused at a draw only a debug build finishes, is read by a debug build.
 */
function readSavedState(build: SavedBuild, state: unknown): GeneratedPosition {
  // EVIDENCE: the checksum: the writer wrote this state, of the keys `SAVE_STATE_KEYS`.
  const saved = state as Record<string, unknown>;
  if (build.debug === null && stateAtDebugStop(saved))
    throw malformed(
      "A save at a statement stop, an event hold or a unit row, or paused at a draw in Step, Step to event or an author's unit, is read by a debug build.",
      "$.state",
    );
  // EVIDENCE: the checksum: the writer's globals, each `{name, value}`.
  const bindings = saved.globals as readonly { readonly name: string; readonly value: unknown }[];
  const globals = new Map(bindings.map(({ name, value }) => [name, readSaveValue(value)]));
  if (saved.status === "ready")
    return {
      state: sessionState(saved),
      globals,
      speakers: [],
      chain: [],
      creators: emptyCreators(),
    };
  const records = new SaveRecordLookup(saved.activations, saved.scopes);
  records.readValues();
  const creators = emptyCreators();
  // The state with its creators taken out of their records.
  const plain = { ...saved };
  readCreators(build.captured, plain, records, creators);
  const chain = readChain(build, saved, records, globals);
  // A running block's timer, button or media names the activation it runs in and the records it shares.
  for (const frame of chain) {
    if (frame.kind !== "block") continue;
    const variables = build.captured.get(frame.functionId) ?? [];
    const captures = frame.captures.map((record, at) => ({ variable: variables[at]!, record }));
    const creator = { activation: frame.activation, captures };
    const { interruption } = frame;
    if ("timerId" in interruption) creators.timers.set(interruption.timerId, creator);
    else if ("buttonId" in interruption) creators.buttons.set(interruption.buttonId, creator);
    else creators.media.set(interruption.mediaId, creator);
  }
  // EVIDENCE: the checksum: the writer wrote each speaker canonical.
  const speakers = nativeSpeakers(saved.speakers as RuntimeSpeakerSnapshot[]);
  return { state: sessionState(plain), globals, speakers, chain, creators };
}

/** The session's fields, in the order a session keeps them, from a save's state: the unsaved ones as at a stop. */
function sessionState(saved: Record<string, unknown>): GeneratedState {
  const state = Object.fromEntries([
    ["format", RUNTIME_SNAPSHOT_FORMAT],
    ["version", RUNTIME_SNAPSHOT_VERSION],
    // The globals are the map `readSavedState` reads; the state's own list stays empty, as `freshGeneratedState` keeps
    // it. The speakers are the session's owner, out of the state.
    ...SESSION_KEYS.map((key) => [
      key,
      key === "contextualSpeaker" ? null : key === "globals" ? [] : saved[key],
    ]),
  ]);
  // EVIDENCE: the checksum: these fields are the stopped session's state as written with it.
  return state as GeneratedState;
}

/** A session's fields after `format` and `version`, in their order, as `freshGeneratedState` keeps them. */
const SESSION_KEYS: readonly Exclude<
  keyof GeneratedState,
  Exclude<Unsaved, "contextualSpeaker">
>[] = [
  "globals",
  "defaultSpeaker",
  "contextualSpeaker",
  "rng",
  "warnedSpeakerIds",
  "nextEventSequence",
  "nextSpeakerId",
  "currentSessionTimeMs",
  "observedSessionTimeMs",
  "chatPacingSettings",
  "temporalCaptures",
  "foregroundAction",
  "backgroundActions",
  "nextActionId",
  "lastSettlement",
  "interactionResultHandoff",
  "settledTimers",
  "nextTimerId",
  "pendingTimerHandlers",
  "admittedPresses",
  "stageImage",
  "capturedImages",
  "storedFiles",
  "scriptStorage",
  "scriptStoragePersistent",
  "settledMedia",
  "nextMediaId",
  "cameraView",
  "nextPermanentButtonId",
  "liveMessages",
  "debugMode",
  "playerProfile",
  "lastVersion",
  "randomControl",
  "maxCallDepth",
  "status",
  "failure",
];
