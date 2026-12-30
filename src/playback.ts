// The playback entry: loading, validating and inspecting a compiled plan, its snapshots, checkpoints and source view;
// `generated-route.ts` loads its generated build and runs it. It loads no compiler, parser, lexer or language-tooling
// module (`tests/player/playback-entry.test.ts`); `index.ts`, the authoring entry, adds those.
export {
  escapeMarkup,
  isMessageMarkup,
  messageMarkupVisibleText,
  parseMessageMarkup,
  type MessageMarkup,
  type MessageMarkupBlock,
  type MessageMarkupHeading,
  type MessageMarkupLine,
  type MessageMarkupLineEnding,
  type MessageMarkupList,
  type MessageMarkupListItem,
  type MessageMarkupParagraph,
  type MessageMarkupQuote,
  type MessageMarkupSpan,
} from "./message-markup.js";
export {
  MAX_INTERACTION_AGGREGATE_UTF8_BYTES,
  MAX_INTERACTION_OPTION_ENTRIES,
  MAX_INTERACTION_STRING_UTF8_BYTES,
  interactionUtf8ByteLength,
} from "./interaction-limits.js";
export { normalizeTagName, type Tag } from "./tags.js";
export {
  readImageXmpKeywords,
  readXmpPacketKeywords,
  type XmpKeywordsResult,
} from "./xmp-keywords.js";
export { MAIN_FILE_PATH, type UnreadablePackageFile } from "./project-paths.js";
export {
  INSTRUCTION_PLAN_FORMAT,
  INSTRUCTION_PLAN_VERSION,
  type ArgumentPlan,
  type AssignmentTargetPlan,
  type ExpressionPlan,
  type Instruction,
  type WaitInstruction,
  type InteractionInstruction,
  type PrepareInteractionSpeakerInstruction,
  type InteractionKind,
  type LockCall,
  type InteractionResultDomain,
  type InteractionUiPayload,
  type InteractionChoiceOption,
  type InteractionAccessibleName,
  type PreparedInteractionUiPayload,
  type PreparedInteractionChoiceValue,
  type InstructionPlan,
  type PlanFile,
  type PlanSourceLocation,
  type LoopControlInstruction,
  type LoopStartInstruction,
  type RangeExpressionPlan,
  type CompiledFunctionDefinition,
  type CompiledFunctionParameter,
  type CallFunctionInstruction,
  type CallArgumentPlan,
  type TemporaryExpressionPlan,
} from "./plan/model.js";
export {
  validateInstructionPlan,
  type PlanValidationError,
  type PlanValidationResult,
} from "./plan/validation.js";
export { loadInstructionPlan, type InstructionPlanLoad } from "./plan/load.js";
export {
  SOURCE_DEBUG_SIDECAR_FORMAT,
  SOURCE_DEBUG_SIDECAR_VERSION,
  loadSourceDebugSidecar,
  validatedPlanSha256,
  type SourceDebugFile,
  type SourceDebugSidecar,
  type SourceDebugSidecarLoad,
  type SourceDebugSpan,
  type SourceDebugToken,
} from "./runtime/debug/source-sidecar.js";
export type {
  EventStopView,
  GeneratedSessionView,
  StatementStopView,
} from "./runtime/chain/host-operations.js";
export { instructionOfPlace } from "./plan/instruction-places.js";
export { savedAtDebugStop } from "./runtime/chain/save.js";
export type { LanguageTokenClass } from "./token-classes.js";
export type { RuntimeErrorInfo } from "./runtime/errors.js";
export type {
  ActionCompletedEvent,
  ActionRequestedEvent,
  PlayerTranscriptEvent,
  ExitEvent,
  DeveloperWarningEvent,
  InterpreterEvent,
  OutputSpeaker,
  PermanentButtonPressedEvent,
  RuntimeFailureEvent,
  SayEvent,
  ScriptStorageEditedEvent,
} from "./runtime/events.js";
export { interpreterEventProblem } from "./runtime/event-validation.js";
export {
  admitScriptStorageEntries,
  validateScriptStorageEntries,
  type RuntimeScriptStorageEntrySnapshot,
} from "./runtime/host-data/script-storage.js";
export { RuntimeDataError } from "./runtime/operations/support.js";
export type {
  RuntimeBuiltinFunction,
  RuntimeCapabilityCall,
} from "./runtime/values/builtin-calls.js";
export type { RuntimeCapabilities } from "./runtime/host-data/capabilities.js";
export {
  randomDrawAlternatives,
  type RandomDrawAlternatives,
} from "./runtime/random/random-alternatives.js";
export {
  checkedOutcome,
  replayRandomChoices,
  type RandomChoiceReceipt,
  type RandomControlFilter,
  type RandomControlOptions,
  type RandomDecision,
  type RandomDecisionRefusal,
  type RandomDrawKind,
  type RandomDrawPendingOutcome,
  type RandomDrawRequest,
  type RandomDrawResolutionOutcome,
  type RandomDrawView,
  type RandomNatural,
  type RandomOutcome,
  type RandomSupport,
  type RuntimePendingRandomDrawSnapshot,
  type RuntimeRandomControlSnapshot,
} from "./runtime/random/random-control.js";
export { RANDOM_DRAW_KINDS } from "./language-facts.js";
export { listRandomSites, type RandomSite } from "./plan/random-sites.js";
export { RuntimeSessionError } from "./runtime/errors.js";
export type {
  RuntimeSessionCall,
  RuntimeSessionCallPath,
  RuntimeSessionScopePreview,
  RuntimeSessionVariablePreview,
  RuntimeSessionVariablePreviews,
} from "./runtime/debug/session-views.js";
export type { ActionCompletionOptions } from "./runtime/operations/complete-action.js";
export { capturedMediaAdmission, type CapturedMediaAdmission } from "./runtime/actions/capture.js";
export { isSha256Hex, textSha256 } from "./runtime/values/sha256.js";
export {
  fileType,
  OCTET_STREAM,
  storedFileKind,
  type StoredFileKind,
} from "./runtime/host-data/stored-files.js";
export type { InteractionUpdateOutcome } from "./runtime/operations/update-interaction.js";
export {
  runtimeTimedWork,
  validateObservation,
  type MediaProgressReport,
  type RuntimeTimedWork,
} from "./runtime/operations/observe-time.js";
export {
  RuntimeDebugContext,
  runtimeDebugPreview,
  type RuntimeDebugDependency,
  type RuntimeDebugLocation,
  type RuntimeDebugRandomOperation,
  type RuntimeDebugRecord,
  type RuntimeDebugRecordDetail,
  type RuntimeDebugRecordKind,
  type RuntimeDebugTraceOptions,
  type RuntimeDebugTraceOrigin,
  type RuntimeDebugTraceStatus,
  type RuntimeDebugUnrecordedReason,
} from "./runtime/debug/debug-trace.js";
export { RUNTIME_DEBUG_TRACE_LIMITS } from "./runtime/debug/debug-trace-limits.js";
export type { MissingName } from "./runtime/debug/missing-names.js";
export type { ContinueCaptureOutcome } from "./runtime/operations/continue-capture.js";
export type { ExternalStorageEditOutcome } from "./runtime/operations/external-storage-edit.js";
export type { DebugModeOutcome } from "./runtime/operations/debug-mode.js";
export type { RuntimeTemporalCapture } from "./runtime/host-data/temporal-captures.js";
export type { MediaLoadReport, MediaReportOutcome } from "./runtime/operations/media-reports.js";
export type { PermanentButtonPressOutcome } from "./runtime/operations/press-permanent-button.js";
export type {
  PermanentButtonProjection,
  RuntimePermanentButtonSnapshot,
} from "./runtime/background/permanent-buttons.js";
export {
  mediaPlaybackProjection,
  stageProjection,
  type MediaPlaybackProjection,
  type StageProjection,
} from "./runtime/background/media-projection.js";
export type {
  TimeObservationOutcome,
  ActionCompletionOutcome,
  ActionCompletionOutcomeOf,
} from "./runtime/operations/model.js";
export {
  CHECKPOINT_FORMAT,
  CHECKPOINT_VERSION,
  checkpointEnvelopeRefusal,
  CheckpointError,
  type CheckpointErrorInfo,
  type RuntimeCheckpoint,
} from "./runtime/snapshot/checkpoint.js";
export {
  hasSaveEnvelope,
  identifiesSave,
  saveEnvelopeRefusal,
} from "./runtime/snapshot/save-envelope.js";
export {
  DEFAULT_MAX_CALL_DEPTH,
  MAX_RUNTIME_SESSION_TIME_MS,
  MAX_SUPPORTED_CALL_DEPTH,
  RUNTIME_SNAPSHOT_FORMAT,
  RUNTIME_SNAPSHOT_VERSION,
  type FreshRuntimeOptions,
  type RuntimeBindingSnapshot,
  type RuntimeFailureSnapshot,
  type RuntimeCameraViewSnapshot,
  type RuntimeLiveMessageSnapshot,
  type RuntimeSnapshot,
  type RuntimeSpeakerSnapshot,
  type RuntimeStatus,
} from "./runtime/snapshot/state.js";
export type {
  RuntimePlayerProfileFieldSnapshot,
  RuntimePlayerProfileInput,
} from "./runtime/host-data/player-profile.js";
export type {
  CaptureUnavailableReason,
  RuntimeActionSettlementSnapshot,
  RuntimeCaptureActionSettlementSnapshot,
  RuntimeCaptureActionSnapshot,
  RuntimeDelayActionSnapshot,
  RuntimeFileStoreActionSettlementSnapshot,
  RuntimeFileStoreActionSnapshot,
  RuntimeFileToStore,
  RuntimeInteractionActionSnapshot,
  RuntimeLockActionSettlementSnapshot,
  RuntimeLockActionSnapshot,
  RuntimeLockChoice,
  RuntimeLockNotice,
  RuntimeMediaActionSnapshot,
  RuntimeMediaPlaybackActionSnapshot,
  RuntimeMediaPlaybackSettlementSnapshot,
  RuntimeMediaSettlementSnapshot,
  RuntimeDelayActionSettlementSnapshot,
  RuntimeInteractionActionSettlementSnapshot,
  RuntimePendingActionSnapshot,
  RuntimeStorageWriteActionSnapshot,
  RuntimeStorageWriteSettlementSnapshot,
} from "./runtime/actions/model.js";
export { interactionDeadlineMs } from "./runtime/actions/model.js";
export type {
  CaptureActionOf,
  FileStoreActionOf,
  ForegroundActionOf,
  LockActionOf,
  PendingActionOf,
  SettlementOf,
  StorageWriteActionOf,
} from "./runtime/actions/model.js";
export { actionAwaitsHost } from "./runtime/actions/interrupts.js";
export type { InterruptibleActionOf } from "./runtime/actions/interrupts.js";
export type { InterpreterEventOf } from "./runtime/events.js";
export {
  DEFAULT_PLAYGROUND_SEED,
  createXorShift32State,
  nextXorShift32,
  XORSHIFT32_ALGORITHM,
  type XorShift32State,
} from "./runtime/random/random.js";
export {
  cloneSerializableValue,
  createSerializableList,
  createSerializableObject,
  createSerializableSet,
} from "./runtime/values/serializable-values.js";
export type {
  SerializableRuntimeList,
  SerializableRuntimeObject,
  SerializableRuntimeRange,
  SerializableRuntimeProperty,
  SerializableRuntimeScalar,
  SerializableRuntimeSet,
  SerializableRuntimeDict,
  SerializableRuntimeDictEntry,
  SerializableRuntimeValue,
  SerializableSpeakerReference,
  SerializableMediaHandle,
  SerializableScriptReference,
  SerializableRuntimeDate,
  SerializableRuntimeDateTime,
  SerializableRuntimeTime,
  SerializableRuntimeAbsoluteDateTime,
} from "./values/value-shapes.js";
export {
  DEFAULT_TEMPORAL_CONTEXT,
  type PresentationSettings,
  type TemporalContext,
  type ZoneRules,
} from "./temporal.js";
export { captureTemporalContext } from "./temporal-capture.js";
export {
  createSourcePosition,
  createSourceSpan,
  type SourcePosition,
  type SourceSpan,
} from "./source.js";
export type { MessagePresentation } from "./message-presentation.js";
