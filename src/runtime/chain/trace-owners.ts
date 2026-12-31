import type { GeneratedLibrary } from "../entries/library.js";
import type { GeneratedRuntimeSession } from "./session.js";
import type { EntryTrace, GeneratedTrace } from "./trace-hooks.js";

// Who records each effect of a session of generated code into its value trace (#3027 step 7, clause 1's runtime half):
// each `GeneratedLibrary` entry and its variants, each driver and session operation, typed over its closed set, so a
// new one without a row fails to compile. A hook's row names what generated code calls (`d.trace`), which the
// generator emits (`src/compiler/javascript/trace-hooks.ts`).

/** One effect path and its owner. */
export type TraceOwnerRow =
  /** An entry records it, through the adapters it names (`state.trace`). */
  | {
      readonly owner: "entry";
      readonly records: string;
      readonly adapters: readonly (keyof EntryTrace)[];
    }
  /** Generated code records it, by the hooks it names (`d.trace`), after the entry returns. */
  | {
      readonly owner: "hook";
      readonly records: string;
      readonly hooks: readonly (keyof GeneratedTrace)[];
    }
  /** The driver or the session records it, into the operation's store. */
  | { readonly owner: "driver" | "session"; readonly records: string; readonly where: string }
  /** No record of its own. */
  | { readonly owner: "none"; readonly because: string };

/** An entry's row, or its effect variants' rows by variant. */
export type EntryDeclaration =
  TraceOwnerRow | { readonly variants: Readonly<Record<string, TraceOwnerRow>> };

const none = (because: string): TraceOwnerRow => ({ owner: "none", because });
const entry = (records: string, ...adapters: (keyof EntryTrace)[]): TraceOwnerRow => ({
  owner: "entry",
  records,
  adapters,
});
const hook = (records: string, ...hooks: (keyof GeneratedTrace)[]): TraceOwnerRow => ({
  owner: "hook",
  records,
  hooks,
});
const VALUE = none(
  "it computes a value from its operands, whose causes the expression frame merges",
);
const CHECK = none("it checks a value or a name and records nothing; a fault ends the instruction");
const PREPARE = none(
  "a reference's step: the root read is `prepareField`'s, `prepareGlobal`'s or `t.slotRoot`'s",
);
const CONSTANT = none("a constant generated code compares with; it runs nothing");
const RESULT = hook("the result's temporary, after its store", "writeTemporary");
const TRANSPORT = none(
  "a transport slot: today's engine installs it silently, and a later speaker expression has its own read",
);
const APPEND = none(
  "traced, it gives `false` (`state.traced`), and generated code stores through the entry or the hook that records",
);
/** The reads of a use of a prepared reference (#4738). */
const WALK =
  "the handed reference's read (`takeReference`, after the walk, or before it for a method call's receiver) and of the speakers' and handles' properties the walk steps through";
const WALKED = ["handoffOf", "takeReference", "propertyRead"] as const;
const APPEND_THROUGH = entry(
  "traced, it only drops its handed reference and gives `false`, and generated code stores through the entry that records; the walk's adapters are its untraced arm's, which no trace reaches",
  "dropReference",
  ...WALKED,
);
const OPERATE =
  "`#run`, which opens and ends the operation's trace through `store.open`, `store.close`, `store.abandon` and `store.fail`";

/** Every entry of `GeneratedLibrary`, with its owner. */
export const ENTRY_OWNERS = {
  CALL: CONSTANT,
  EXIT: CONSTANT,
  GOTO: CONSTANT,
  VOID: CONSTANT,
  YIELD: CONSTANT,
  acceptDefault: none(
    "a call's needed `default:`, checked as the call checks it and repaired; its store is generated code's",
  ),
  angle: VALUE,
  appendField: APPEND,
  appendGlobal: APPEND,
  appendIndex: APPEND_THROUGH,
  appendProperty: APPEND_THROUGH,
  appendSlot: APPEND,
  assignGlobal: entry("the global's assignment, of the copy it holds", "globalWritten"),
  await: none("it decides whether to wait; the wait's settlement is the driver's"),
  beginCallFile: none("it checks a call of a file; the transfer is the driver's"),
  beginGlobal: none("it starts a global's start value; the declaration is `declareGlobal`'s"),
  binary: VALUE,
  builtin: {
    variants: {
      draw: entry("a draw and its result (`random…`), through the draws' recorder", "draws"),
      value: VALUE,
    },
  },
  calendarDuration: VALUE,
  call: none("it hands the call to the driver, which installs the frame and records its arguments"),
  callFile: {
    variants: {
      named: none("it hands the transfer to the driver"),
      picked: entry(
        "the destination's draw, its sampler previewing the picked file's path",
        "draws",
      ),
    },
  },
  capture: none("its answer's input and the tagged photos are `completeAction`'s"),
  contextualSpeaker: entry("the read of the contextual speaker's state, as a whole", "stateRead"),
  copy: VALUE,
  copyPlayerProfile: entry(
    "each copied field's change, caused by its profile field",
    "profileFieldCopied",
  ),
  debugMode: entry("the read of Debug mode's state, which the host set", "hostStateRead"),
  declare: CHECK,
  declareGlobal: entry("the global's declaration, of the copy it holds", "globalWritten"),
  declareParameter: CHECK,
  declareSpeaker: {
    variants: {
      declaration: entry(
        "the speaker's declaration, which its global names too",
        "speakerDeclared",
      ),
      stage: entry(
        "its records staged with its state, gone with a fault",
        "beginStage",
        "commitStage",
        "rollbackStage",
      ),
    },
  },
  dict: VALUE,
  dictKey: VALUE,
  due: none("it answers whether due work may start; it changes nothing"),
  duration: VALUE,
  end: none("it ends the file; the transfer is the driver's"),
  exit: none("it ends the session; no record follows"),
  fallbackCheck: CHECK,
  fault: none("it throws a fault; the trace keeps what came before"),
  fileStore: RESULT,
  fixed: none("Debug shows a use of a fixed value as one value: the walk's frame has it"),
  fixedValues: none("it gives the fixed values' functions their library, once a session"),
  forSource: entry("the `for` source's record", "loopSource"),
  global: none("a read of a global: its record is generated code's `t.read`"),
  gotoFile: {
    variants: {
      named: none("it hands the transfer to the driver"),
      picked: entry(
        "the destination's draw, its sampler previewing the picked file's path",
        "draws",
      ),
    },
  },
  gotoLabel: none("it hands the transfer to the driver"),
  hideCamera: entry("the camera's `shown`", "stateChanged"),
  hideImage: entry("the Stage image, none", "image"),
  host: VALUE,
  index: VALUE,
  interaction: none("its answer's input is `completeAction`'s, or its timeout's (`otherWork`)"),
  list: VALUE,
  load: none("it reloads the running frame's slots; no value is computed"),
  lock: RESULT,
  method: {
    variants: {
      changing: entry("a changing method's new version of the variable it changed", "methodCalled"),
      reading: entry("none; the receipt is consumed", "methodCalled"),
      shuffle: entry(
        "a list's `shuffle()`: its one draw, by its sampler, which previews nothing",
        "draws",
      ),
      timed: entry("a timer's or media's timed properties", "stateWritten"),
      pauseDueTimer: entry(
        "the repeat round's draw of a due round `t.pause()` ends, through its round recorder",
        "draws",
      ),
      removeButton: entry("the whole button's state", "stateWritten"),
      removeMessage: entry("the message's removal, by its event", "messageRemoved"),
      speakerPath: entry(
        "a changing method's new version of the speaker's property a path reaches",
        "methodCalled",
      ),
    },
  },
  notBoolean: CHECK,
  object: VALUE,
  partChecks: CHECK,
  pending: CONSTANT,
  playMedia: RESULT,
  playerProfileField: entry(
    "the read of a profile field's state, which the host gave",
    "hostStateRead",
  ),
  prepareAgain: none(
    "its walk again after the statement's own key records no read, as today's engine records none (#4836)",
  ),
  prepareField: entry("the read of the field", "referenceRoot", "referenceReached"),
  prepareFrom: entry(
    "a handed earlier reference's read (`takeReference`), then of the speakers' and handles' properties its walk steps through; a deferred one's walk after its key records none (#4836); the path's end where it has no step",
    "handoffOf",
    "takeReference",
    "propertyRead",
    "referenceReached",
  ),
  prepareGlobal: entry("the read of the global", "referenceRoot", "referenceReached"),
  prepareIndex: entry("none; the path's end", "referenceReached"),
  prepareInteractionSpeaker: TRANSPORT,
  prepareProperty: {
    variants: {
      step: entry(
        "the read of a speaker's or a handle's property it steps through; the path's end",
        "propertyRead",
        "referenceReached",
      ),
      random: entry(
        "a list's or set's `.random()` first step: its draw, its sampler previewing the member",
        "draws",
      ),
    },
  },
  prepareReceiver: PREPARE,
  prepareSayContextualSpeaker: TRANSPORT,
  prepareSaySpeaker: TRANSPORT,
  prepareSayText: {
    variants: {
      result: RESULT,
      handleText: entry("the read of a handle shown in its text, as a whole", "stateRead"),
    },
  },
  prepareSlot: entry("none; the root read is `t.slotRoot`'s", "referenceReached"),
  prepareValue: entry("none of its own; the path's end where it has no step", "referenceReached"),
  property: {
    variants: {
      value: VALUE,
      random: entry(
        "a list's or set's `.random()` draw, its sampler previewing the member",
        "draws",
      ),
      state: entry(
        "the read of a speaker's or a handle's property, before the property",
        "propertyRead",
      ),
    },
  },
  range: VALUE,
  rangeStart: VALUE,
  receiver: CHECK,
  referenceValue: entry(`a read through a prepared reference: ${WALK}`, ...WALKED),
  regex: VALUE,
  release: none("it drops a prepared reference; no value changes"),
  releaseHandoff: none("it drops a handed-off result; no value changes"),
  repeatCount: CHECK,
  save: none("it saves the running frame's slots at a stop; the trace's anchor is the session's"),
  say: {
    variants: {
      output: entry("the output, caused by its text's collector", "beginText", "endText", "output"),
      stage: entry(
        "its records staged with its state, gone with a fault or a pause",
        "beginStage",
        "commitStage",
        "rollbackStage",
      ),
      preparedText: entry("the prepared text's read, inside its text collector", "handed"),
      presentation: entry("the prepared presentation's read, at its staged step", "handed"),
      handle: RESULT,
      handleText: entry("the read of a handle shown in its text, as a whole", "stateRead"),
    },
  },
  scope: none("it makes a scope's record; `d.scope` numbers the opening"),
  set: VALUE,
  setDefaultSpeaker: none("today's engine records no default speaker"),
  showCamera: {
    variants: { result: RESULT, state: entry("the camera's whole state", "stateChanged") },
  },
  showImage: entry("the Stage image", "image"),
  showPermanentButton: RESULT,
  startTimer: {
    variants: {
      result: RESULT,
      draw: entry("a ranged duration's draw, through the draws' recorder", "draws"),
    },
  },
  stopAudio: entry("each stopped medium's timed state", "stateChanged"),
  storageDefault: entry("a load's record once its inline default gave its value", "loadDefault"),
  storageLoad: {
    variants: {
      found: entry(
        "the load, replacing its frame's causes, after the stored version's read",
        "load",
      ),
      missed: entry("the load, replacing its frame's causes", "load"),
      probe: entry(
        "a lowered default's probe that missed: the load, with the record the default repairs",
        "load",
      ),
      defaulted: entry(
        "a miss with an inline default: the load owed, recorded by `storageDefault`",
        "loadOwed",
      ),
    },
  },
  storageLoadedDefault: none(
    "a lowered default's repair; its two temporaries are generated code's",
  ),
  storageWrite: {
    variants: {
      immediate: entry("the save or delete", "storage"),
      persistent: entry(
        "the save or delete, parked until the host acknowledges it",
        "awaitStorage",
      ),
    },
  },
  storeIndex: entry(
    `${WALK}, the index's read on the accepted receiver, then the assignment of the variable, or of the speaker's property, the reference leads into`,
    "handed",
    "storedThrough",
    ...WALKED,
  ),
  storeProperty: {
    variants: {
      reference: entry(`before each other variant, ${WALK}`, ...WALKED),
      variable: entry("the assignment of the variable the reference leads into", "storedThrough"),
      timerExpiry: entry(
        "a timer's `remaining` stored as zero: its repeat round's draw, through its round recorder",
        "draws",
      ),
      state: entry("a speaker's, timer's, media's or the camera's property", "stateWritten"),
      messageText: entry("the message's new text, by its update event", "messageWritten"),
      speakerPath: entry(
        "the assignment of the speaker's property a path leads into",
        "storedThrough",
      ),
    },
  },
  tagQuery: entry("its draw and its photo query, through the draws' recorder", "draws"),
  take: entry(
    "the read of the await's destination version, in the consumer's frame; its delivery is `completeAction`'s",
    "taken",
  ),
  textPart: {
    variants: {
      value: entry(
        "the placeholder's interpolation, before its append, its abandoned frames closed first",
        "placeholder",
        "interpolation",
      ),
      shownList: entry("a shown list's draw, its sampler previewing the member", "draws"),
    },
  },
  timer: entry("a ranged duration's draw, through the draws' recorder", "draws"),
  timerDisplay: VALUE,
  timerLabel: VALUE,
  typeCheck: CHECK,
  typeTest: VALUE,
  unadmitted: none("it refuses a form the build does not admit"),
  unary: VALUE,
  unit: VALUE,
  unset: none("it reads nothing: a use before the `let` fails `TSR070`"),
  unsetStore: none("it stores nothing: a use before the `let` fails `TSR070`"),
  validateReceiver: CHECK,
  validateTarget: {
    variants: {
      reference: entry(`before each other variant, ${WALK}`, ...WALKED),
      property: CHECK,
      index: entry("the index's read on the accepted receiver, before its check", "handed"),
    },
  },
  wait: entry("a ranged wait's draw, through the draws' recorder", "draws"),
} as const satisfies { readonly [K in keyof GeneratedLibrary]-?: EntryDeclaration };

/** What the driver does for a session's code outside every entry. */
export type DriverOperation =
  | "frameInstallation"
  | "return"
  | "waitSettlement"
  | "dueRound"
  | "otherWork"
  | "blockStart"
  | "transfer"
  | "unitUndo";

export const DRIVER_OWNERS: Readonly<Record<DriverOperation, TraceOwnerRow>> = {
  frameInstallation: {
    owner: "driver",
    records: "each source argument's record with the causes it parked, in source order",
    where: "`push`, through `called`",
  },
  return: {
    owner: "driver",
    records: "the return's temporary in the caller, from the callee's causes",
    where: "`complete`, through `returned`",
  },
  waitSettlement: none(
    "a settled wait records nothing; the resume's read of its result is `t.temporary`",
  ),
  dueRound: {
    owner: "session",
    records: "a timer round's visit and its ranged draw, staged with the round's unit",
    where:
      "`settleDueTimer` and `dueRoundUnit`, given the operation's store: the visit through `store.at`, the draw through `draws`, its round recorder",
  },
  otherWork: {
    owner: "driver",
    records:
      "a timed-out interaction's visit and its input temporary; a media event records nothing",
    where: "`settleOtherWork`, through `answered`",
  },
  blockStart: {
    owner: "driver",
    records: "a media block's visit of its entry and its own handle's declaration",
    where: "`startChainBlock`, through `blockHandle`",
  },
  transfer: none(
    "a transfer records nothing of its own; its destination's draw is `gotoFile`'s or `callFile`'s",
  ),
  unitUndo: {
    owner: "session",
    records: "a unit's records, staged and undone with it",
    where:
      "the random control's units, given the operation's store, through `store.stage`, `store.commit` and `store.rollback`",
  },
};

/** The session's methods that read and change nothing, which record nothing. */
type Reader =
  | "answerPresentation"
  | "callStack"
  | "ended"
  | "eventStop"
  | "exportSave"
  | "inspectState"
  | "mediaPlaybackProjection"
  | "permanentButtonProjection"
  | "stageProjection"
  | "missingNames"
  | "standing"
  | "statementStop"
  | "stepping"
  | "temporalPresentation"
  | "variables"
  | "view";

/** Each session operation that runs or changes the session, and its trace. */
export const SESSION_OWNERS: Readonly<
  Record<Exclude<keyof GeneratedRuntimeSession, Reader>, TraceOwnerRow>
> = {
  run: { owner: "session", records: "the operation's trace", where: OPERATE },
  step: { owner: "session", records: "the operation's trace", where: OPERATE },
  stepToEvent: { owner: "session", records: "the operation's trace", where: OPERATE },
  runOn: { owner: "session", records: "the operation's trace", where: OPERATE },
  resumeRandomDraw: { owner: "session", records: "the operation's trace", where: OPERATE },
  observeTime: {
    owner: "session",
    records: "the operation's trace, its due rounds'",
    where: OPERATE,
  },
  reportMediaLoad: {
    owner: "session",
    records: "the operation's trace, its due rounds'",
    where: OPERATE,
  },
  completeAction: {
    owner: "session",
    records:
      "an answer's visit and input temporary, a capture's tagged photos, a persistent write once acknowledged",
    where: "`completeWaiting`, through `answered`, `photoCataloged` and `storageAcknowledged`",
  },
  pressPermanentButton: none(
    "a press records nothing of its own, as today's; its block's start is `blockStart`'s",
  ),
  applyExternalStorageEdit: {
    owner: "session",
    records: "the edit's storage record, which no statement caused",
    where: "`applyStorageEdit`, through `storageEdited`",
  },
  updateInteraction: none("it edits the pending form; no code runs and no value changes"),
  recordContinueCapture: none("it records the host's capture state; no code runs"),
  setDebugMode: none("the host sets the flag; its read is `debugMode`'s"),
  fork: none("a fork is a new session; its trace starts at its own operation"),
  forkInto: none("as `fork`"),
};
