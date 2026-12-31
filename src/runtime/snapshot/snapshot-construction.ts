import { captureExternalData, type ExternalDataFailureKind } from "../../external-data-capture.js";
import { isPlainRecord } from "../values/plain-data.js";
import type { ProgramFacts } from "../../plan/program-facts.js";
import {
  DEFAULT_TEMPORAL_CONTEXT,
  temporalContextProblem,
  frozenTemporalContext,
  isValidEpochMilliseconds,
  type TemporalContext,
} from "../../temporal.js";
import {
  validSessionTime,
  MAX_RUNTIME_SESSION_TIME_MS,
  DEFAULT_MAX_CALL_DEPTH,
  MAX_SUPPORTED_CALL_DEPTH,
  isStoredFileReference,
  RUNTIME_SNAPSHOT_FORMAT,
  RUNTIME_SNAPSHOT_VERSION,
  type FreshRuntimeOptions,
  type RuntimeBindingSnapshot,
} from "./state.js";
import {
  admitScriptStorageEntries,
  sortScriptStorage,
  type RuntimeScriptStorageEntrySnapshot,
} from "../host-data/script-storage.js";
import { playerProfileFromInput } from "../host-data/player-profile.js";
import { lastVersionAtStart } from "../host-data/last-version.js";
import { addStoredFiles } from "../host-data/stored-files.js";
import { frozenTemporalCaptures } from "../host-data/temporal-captures.js";
import { admitCapturedValue, containsRuntimeIdentity } from "../values/serializable-values.js";
import type { SerializableRuntimeValue } from "../../values/value-shapes.js";
import { createXorShift32State, DEFAULT_PLAYGROUND_SEED } from "../random/random.js";
import { DEFAULT_CHAT_PACING_SETTINGS, type ChatPacingSettings } from "../../chat-pacing.js";
import type { GeneratedState } from "../chain/chain.js";

/**
 * The fresh state of a session of a loaded build, whose facts the load checked, from the host's `options`:
 * its `globals` are the host's, which the session moves to its native owner.
 */
export function createFreshGeneratedState(
  facts: ProgramFacts,
  options: FreshRuntimeOptions = {},
): GeneratedState {
  const optionsCapture = captureExternalData(options);
  if (!optionsCapture.ok) {
    throw new TypeError(
      runtimeInputDataFailureMessage(optionsCapture.failure.kind, optionsCapture.failure.path),
    );
  }
  if (!isPlainRecord(optionsCapture.value)) {
    throw new TypeError("Fresh runtime options must be an object.");
  }
  const capturedOptions = optionsCapture.value;
  const globals = capturedOptions.globals ?? {};
  if (!isPlainRecord(globals)) {
    throw new TypeError("Fresh runtime globals must be an object.");
  }
  const hostGlobals: RuntimeBindingSnapshot[] = [];
  const scriptGlobals = new Set(facts.startup);
  const maxCallDepthValue = capturedOptions.maxCallDepth;
  const initialSessionTimeMs = capturedOptions.initialSessionTimeMs ?? 0;
  const chatPacingSettings = captureChatPacingSettings(capturedOptions);
  let temporalContext = DEFAULT_TEMPORAL_CONTEXT;
  if (capturedOptions.temporalContext !== undefined) {
    const problem = temporalContextProblem(capturedOptions.temporalContext);
    if (problem !== null) throw new RangeError(`temporalContext is malformed: ${problem}`);
    // EVIDENCE: validation: temporalContextProblem accepted the captured option.
    temporalContext = frozenTemporalContext(capturedOptions.temporalContext as TemporalContext);
  }
  const wallClockMs = capturedOptions.wallClockMs ?? null;
  if (
    wallClockMs !== null &&
    (typeof wallClockMs !== "number" || !isValidEpochMilliseconds(wallClockMs))
  )
    throw new RangeError("wallClockMs must be whole epoch milliseconds in the years 0000 to 9999.");
  if (!validSessionTime(initialSessionTimeMs)) {
    throw new RangeError(
      `initialSessionTimeMs must be a finite number from 0 through ${MAX_RUNTIME_SESSION_TIME_MS}.`,
    );
  }
  const maxCallDepth = maxCallDepthValue === undefined ? DEFAULT_MAX_CALL_DEPTH : maxCallDepthValue;
  if (
    typeof maxCallDepth !== "number" ||
    !Number.isInteger(maxCallDepth) ||
    maxCallDepth < 1 ||
    maxCallDepth > MAX_SUPPORTED_CALL_DEPTH
  ) {
    throw new RangeError(
      `maxCallDepth must be an integer from 1 through ${MAX_SUPPORTED_CALL_DEPTH}.`,
    );
  }
  const scriptStorage =
    capturedOptions.scriptStorage === undefined ? [] : capturedOptions.scriptStorage;
  const scriptStorageFailure = admitScriptStorageEntries(scriptStorage, "scriptStorage");
  if (scriptStorageFailure !== null) throw new TypeError(scriptStorageFailure);
  const persistentScriptStorage =
    capturedOptions.persistentScriptStorage === undefined
      ? false
      : capturedOptions.persistentScriptStorage;
  if (typeof persistentScriptStorage !== "boolean") {
    throw new TypeError("persistentScriptStorage must be a boolean.");
  }
  const debugMode = capturedOptions.debugMode === undefined ? false : capturedOptions.debugMode;
  if (typeof debugMode !== "boolean") throw new TypeError("debugMode must be a boolean.");
  const playerProfile = playerProfileFromInput(capturedOptions.playerProfile);
  // EVIDENCE: validation: admitScriptStorageEntries accepted these captured entries above.
  const saved = (scriptStorage as readonly unknown[]).length > 0;
  const lastVersion = lastVersionAtStart(
    capturedOptions.lastVersion,
    saved,
    facts.release?.version ?? null,
  );
  const storedFiles = capturedOptions.storedFiles === undefined ? [] : capturedOptions.storedFiles;
  if (!Array.isArray(storedFiles) || !storedFiles.every(isStoredFileReference))
    throw new TypeError("storedFiles must be a list of stored file references.");
  const knownFiles: string[] = [];
  // EVIDENCE: validation: every entry passed isStoredFileReference above.
  addStoredFiles(knownFiles, storedFiles as string[]);
  for (const [name, value] of Object.entries(globals)) {
    if (name.length === 0) throw new TypeError("Global binding names must not be empty.");
    if (scriptGlobals.has(name))
      throw new TypeError(`globals.${name} has the name of a global or speaker of the script.`);
    const failure = admitCapturedValue(value, `globals.${name}`).failure;
    if (failure !== null) throw new TypeError(failure);
    // EVIDENCE: validation: admitCapturedValue accepted this captured global value above and made it whole in place.
    const valid = value as SerializableRuntimeValue;
    if (containsRuntimeIdentity(valid)) {
      throw new TypeError(
        `globals.${name} contains a timer, media, or message handle or a speaker reference, which only the runtime creates.`,
      );
    }
    hostGlobals.push({ name, value: valid });
  }
  return {
    format: RUNTIME_SNAPSHOT_FORMAT,
    version: RUNTIME_SNAPSHOT_VERSION,
    globals: hostGlobals,
    defaultSpeaker: null,
    contextualSpeaker: null,
    rng: createXorShift32State(
      typeof capturedOptions.seed === "number"
        ? capturedOptions.seed
        : capturedOptions.seed === undefined
          ? DEFAULT_PLAYGROUND_SEED
          : Number.NaN,
    ),
    warnedSpeakerIds: [],
    nextEventSequence: 1,
    nextSpeakerId: 1,
    currentSessionTimeMs: initialSessionTimeMs,
    observedSessionTimeMs: initialSessionTimeMs,
    chatPacingSettings,
    temporalCaptures: frozenTemporalCaptures([
      {
        boundaryMs: initialSessionTimeMs,
        sinceEventSequence: 0,
        epochMs: wallClockMs,
        context: temporalContext,
      },
    ]),
    foregroundAction: null,
    backgroundActions: [],
    nextActionId: 1,
    lastSettlement: null,
    interactionResultHandoff: null,
    settledTimers: [],
    nextTimerId: 1,
    pendingTimerHandlers: [],
    admittedPresses: [],
    stageImage: null,
    capturedImages: [],
    storedFiles: knownFiles,
    // EVIDENCE: validation: admitScriptStorageEntries accepted these captured entries above and made them whole in place.
    scriptStorage: sortScriptStorage(scriptStorage as RuntimeScriptStorageEntrySnapshot[]),
    scriptStoragePersistent: persistentScriptStorage,
    settledMedia: [],
    nextMediaId: 1,
    cameraView: null,
    nextPermanentButtonId: 1,
    liveMessages: [],
    debugMode,
    playerProfile,
    lastVersion,
    randomControl: null,
    maxCallDepth,
    status: "ready",
    failure: null,
  };
}

function captureChatPacingSettings(options: Record<string, unknown>): ChatPacingSettings {
  return Object.freeze({
    baseDelayMs: capturePacingSetting(
      options.baseDelayMs,
      "baseDelayMs",
      DEFAULT_CHAT_PACING_SETTINGS.baseDelayMs,
    ),
    delayPerWordMs: capturePacingSetting(
      options.delayPerWordMs,
      "delayPerWordMs",
      DEFAULT_CHAT_PACING_SETTINGS.delayPerWordMs,
    ),
    delayPerCharacterMs: capturePacingSetting(
      options.delayPerCharacterMs,
      "delayPerCharacterMs",
      DEFAULT_CHAT_PACING_SETTINGS.delayPerCharacterMs,
    ),
  });
}

function capturePacingSetting(value: unknown, name: string, defaultValue: number): number {
  if (value === undefined) return defaultValue;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`${name} must be a non-negative safe integer number of milliseconds.`);
  }
  return value;
}

function runtimeInputDataFailureMessage(kind: ExternalDataFailureKind, path: string): string {
  switch (kind) {
    case "nonFiniteNumber":
      return `${path} must be a finite number.`;
    case "nonJsonSafeValue":
    case "nonPlainObject":
      return `${path} is not a JSON-safe runtime value.`;
    case "cycle":
      return `${path} contains a cyclic runtime value.`;
  }
}
