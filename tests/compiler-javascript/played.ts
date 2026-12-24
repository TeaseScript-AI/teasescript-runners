import { isDeepStrictEqual } from "node:util";
import type {
  OperationTrace,
  PlayOperation,
  PlayStep,
  PlayTrace,
} from "../helpers/expected-play/trace.js";
import {
  type State,
  type Stores,
  wrongState,
  wrongStores,
} from "../helpers/expected-play/expected-state.js";
import type { PlainData } from "../helpers/generated-play/record.js";
import { canonicalText } from "../helpers/runtime-state-comparison.js";
import { spanIn } from "../helpers/type-core-answer-pairs.js";

export type { Stores } from "../helpers/expected-play/expected-state.js";

// A play of generated code through layer one (`../helpers/expected-play/trace.ts`), read as one line per event and per
// host step (#3778). Each record the reader enters is closed by the tables below: a field they do not place throws, as
// does a value of a kind they do not give it and a field a record lacks. A value placed `expire`, `store`, `event` or
// `value` is not entered (#4037 lists what that leaves unchecked); `expected-state.ts` compares the stores whole.

/**
 * How the reader takes a field: in its line as JSON, so no text passes for what follows; as JSON whole, a plain value
 * (`value`) or a record keyed in order, none of its fields chosen (`whole`); as it is (`WORD`); as a store's; as its
 * event's (`linesOf`); expired whole, or while it has this value; by its own fields (`orNull`: or `null`), or a list's.
 */
type Use =
  | "line"
  | "word"
  | "value"
  | "whole"
  | "store"
  | "event"
  | "expire"
  | null
  | false
  | Fields
  | { readonly orNull: Fields }
  | readonly [Fields];
interface Fields {
  readonly [field: string]: Use;
}

/** What a `"word"` field may hold, so that it ends where the line's next part starts. */
const WORD = /^[\w./-]+$/u;

/** A span the line shows by its offsets; its line and column are checked against them in the row's source. */
const POSITION: Fields = { offset: "word", line: "word", column: "word" };
const SPAN: Fields = { start: POSITION, end: POSITION };

const PRESENTATION: Fields = {
  kind: "word",
  position: "line",
  align: "line",
  font: "line",
  color: "line",
  background: "line",
};

/** A timer as written (V30 §27); its running state is the session's. */
const TIMER: Fields = {
  repeat: "line",
  persist: "line",
  label: "line",
  roundDurationMs: "line",
  repeatDurationMs: "line",
  range: "line",
  display: "line",
  deadlineMs: "expire",
  elapsedMs: "expire",
  remainingMs: "expire",
  runningSinceMs: "expire",
  state: "expire",
  overrunReported: "expire",
  anchoredRounds: "expire",
  timerId: "expire",
  handlerFunctionId: "expire",
};

/**
 * A medium as played (V30 §22): its kind, source, range, volume, repeat and cues, and where its playhead stands; the
 * session's numbering, its finish block's id and its segment's bookkeeping expire: elapsed playback is in its `media`
 * line.
 */
const MEDIA: Fields = {
  media: "word",
  source: "line",
  state: "word",
  loaded: "line",
  durationMs: "line",
  startAtMs: "line",
  endAtMs: "line",
  volume: "line",
  repeat: "value",
  cues: "value",
  positionMs: "line",
  elapsedMs: "line",
  mediaId: "expire",
  finishFunctionId: "expire",
  segment: "expire",
  committedProgressMs: "expire",
  passesCompleted: "expire",
  segmentPositionMs: "expire",
  segmentPasses: "expire",
  segmentElapsedMs: "expire",
  startCuesPending: "expire",
  points: "expire",
};

/** A request: its kind, and each field the line shows when it is neither `null` nor `false`. */
const ACTION: Fields = {
  kind: "word",
  deadlineMs: "line",
  display: "line",
  interactionKind: "line",
  expectedResult: "line",
  target: "line",
  label: "line",
  speakerId: "line",
  skippable: "line",
  timeoutMs: "line",
  timer: TIMER,
  // A storage write's key, and its value as plain data with its kind, `null` for a delete (`docs/runtime/VALUES-AND-STORAGE.md`).
  key: "line",
  value: "value",
  // A permanent button as written; a press names it by its text.
  button: { text: "line", persist: "line", buttonId: "expire", handlerFunctionId: "expire" },
  // A capture's kind, and the tags it stores its image with (V30 §22).
  capture: "word",
  tags: "value",
  // A file store's operation, the files it stores and the stored files it reads or hashes (V30 §13, §33).
  operation: "word",
  files: "value",
  references: "value",
  // A lock's call and step, its text or file (`value`), its written password, time lock, public keys and `key:`, the
  // openers its dialog offers, its password field's hint, why its dialog asks again and how often a block made it ask
  // anew (V30 §13); the dialog it follows is an id the session numbers.
  call: "word",
  phase: "word",
  password: "line",
  timeLockMs: "line",
  choices: "value",
  publicKeys: "value",
  passwordField: { orNull: { hint: "line" } },
  notice: "line",
  resumes: "line",
  // A medium played in the background, and what a wait on it waits for (V30 §22); a form's values as the player has
  // them so far, a line where they change (`SHOWN_MOVING`).
  media: MEDIA,
  until: "line",
  form: "value",
  mediaId: "expire",
  dialogActionId: "expire",
  // An ask's control as the player is shown it: its question, hint, prefill, options, fields and texts (V30 §20).
  ui: "whole",
  actionId: "expire",
  owningInstruction: "expire",
  createdAtMs: "expire",
  expectedCompletion: "expire",
  requestEventSequence: "expire",
};

/**
 * The fields each kind of request holds beyond those that no kind lists, as the projection gives them (#4017's plan,
 * `plan/presence.tsv`); a button's request has no `owningInstruction`.
 */
const ACTION_KINDS: Readonly<Record<string, string>> = {
  capture: "owningInstruction capture tags",
  chatPacingGate: "owningInstruction deadlineMs skippable",
  delay: "owningInstruction deadlineMs display expectedCompletion label",
  fileStore: "owningInstruction operation files references",
  interaction:
    "owningInstruction expectedResult interactionKind speakerId target timeoutMs ui form",
  lock: "owningInstruction call phase value password timeLockMs choices dialogActionId notice passwordField publicKeys key resumes",
  media: "owningInstruction media",
  mediaPlayback: "owningInstruction mediaId until",
  permanentButton: "button",
  storageWrite: "owningInstruction key value",
  timer: "owningInstruction timer",
};

/** A completion: its action's kind and how it settled, and each field the line shows as a request's. */
const SETTLEMENT: Fields = {
  actionKind: "word",
  settlementKind: "word",
  deadlineMs: "line",
  interactionKind: "line",
  // An answer's value with its kind (a date's fields too), `null` for a control that gives none.
  result: "value",
  transcriptText: "line",
  // The options a form's fields showed when it was submitted; the date and time presentation every submitted form
  // records, which `tests/runtime/chain/prepared-forms.test.ts` keeps: a field of no date or time shows none of it.
  shownOptions: "value",
  temporalPresentation: "expire",
  // A storage write's key and whether it was stored; how a file store or a lock step ended, the files a store stored
  // and the file a file lock gave; a capture's kind, and why it had no image.
  key: "line",
  outcome: "line",
  references: "value",
  file: "line",
  capture: "word",
  unavailableReason: "line",
  mediaId: "expire",
  actionId: "expire",
  owningInstruction: "expire",
  requestEventSequence: "expire",
  completionEventSequence: "expire",
  transcriptEventSequence: "expire",
  warningEventSequence: "expire",
  // An ask's control, which its request's line shows: `linesOf` stops a play where it is another.
  ui: "expire",
  completedAtMs: "expire",
  timerId: "expire",
  buttonId: "expire",
};

/**
 * The fields each kind of action's completion holds beyond those that no kind lists, as `ACTION_KINDS`; a removed
 * button's has no `owningInstruction`.
 */
const SETTLEMENT_KINDS: Readonly<Record<string, string>> = {
  capture: "owningInstruction capture completedAtMs result unavailableReason warningEventSequence",
  chatPacingGate: "owningInstruction completedAtMs deadlineMs",
  delay: "owningInstruction completedAtMs deadlineMs",
  fileStore: "owningInstruction completedAtMs outcome references",
  interaction:
    "owningInstruction interactionKind result transcriptEventSequence transcriptText ui shownOptions temporalPresentation",
  lock: "owningInstruction completedAtMs outcome file",
  media: "owningInstruction completedAtMs mediaId",
  mediaPlayback: "owningInstruction completedAtMs mediaId outcome",
  permanentButton: "buttonId completedAtMs",
  storageWrite: "owningInstruction completedAtMs key outcome",
  timer: "owningInstruction completedAtMs timerId",
};

/**
 * Where the records a table places do not each hold all its fields: by the value of their field `by`, of its kind; or
 * all but those they may lack.
 */
type Holds =
  | {
      readonly by: string;
      readonly kinds: Readonly<Record<string, string>>;
      readonly optional?: readonly string[];
    }
  | { readonly optional: readonly string[] };
const HOLDS = new Map<Fields, Holds>([
  // Only a form's request holds its values, and only a form's completion the options it showed and its presentation.
  [ACTION, { by: "kind", kinds: ACTION_KINDS, optional: ["form"] }],
  [
    SETTLEMENT,
    {
      by: "actionKind",
      kinds: SETTLEMENT_KINDS,
      optional: ["shownOptions", "temporalPresentation"],
    },
  ],
]);

const EVENTS: Readonly<Record<string, Fields>> = {
  say: {
    kind: "word",
    sequence: "expire",
    text: "line",
    // A speaker as the say shows it: its identifier and display name, and its avatar, color and font where set.
    speaker: {
      orNull: {
        identifier: "word",
        displayName: "line",
        avatar: "line",
        color: "line",
        font: "line",
      },
    },
    presentation: PRESENTATION,
    content: "expire",
    span: "expire",
  },
  permanentButtonPressed: {
    kind: "word",
    sequence: "expire",
    text: "line",
    buttonId: "expire",
    span: "expire",
  },
  messageUpdated: {
    kind: "word",
    sequence: "expire",
    messageId: "word",
    text: "line",
    content: "expire",
    span: "expire",
  },
  messageRemoved: { kind: "word", sequence: "expire", messageId: "word", span: "expire" },
  exit: { kind: "word", sequence: "expire", span: SPAN },
  // A warning's message is the runtime's wording, as a fault's.
  developerWarning: {
    kind: "word",
    sequence: "expire",
    code: "word",
    severity: "word",
    message: "expire",
    span: SPAN,
  },
  playerTranscript: {
    kind: "word",
    sequence: "expire",
    target: "word",
    text: "line",
    requestingSpeakerId: "word",
    presentation: PRESENTATION,
    span: "expire",
  },
  // A row's `message` checks the part of the message it names; the rest of the wording is the runtime's.
  runtimeFailure: {
    kind: "word",
    sequence: "expire",
    code: "word",
    message: "expire",
    path: "word",
    span: SPAN,
  },
  actionRequested: { kind: "word", sequence: "expire", action: ACTION, span: "expire" },
  actionCompleted: { kind: "word", sequence: "expire", settlement: SETTLEMENT, span: "expire" },
};

/**
 * The production session's reply to each kind of operation: none to a run; else its kind and its fields, which expire
 * but a completion's settlement, its `actionCompleted` event's; a press's other kinds refuse it, each shown as a line.
 * A repeated completion's `alreadySettled` reply, which has no event, is not placed yet: it fails, as an operation of
 * another kind does.
 */
const OUTCOMES: Readonly<
  Record<string, readonly [kinds: readonly string[], fields: Fields] | null>
> = {
  run: null,
  observeTime: [["observed"], { kind: "word", currentSessionTimeMs: "expire" }],
  completeAction: [["completed"], { kind: "word", settlement: "event" }],
  // A form's edit, shown as a line after its step: whether it changed the form's values.
  updateInteraction: [["updated", "unchanged"], { kind: "word", actionId: "expire" }],
  reportMediaLoad: [["accepted"], { kind: "word" }],
  // A button removed, never shown or still busy from its last press (`press-permanent-button.ts`).
  pressPermanentButton: [
    ["pressed", "removedButton", "unknownButton", "busy"],
    { kind: "word", buttonId: "expire" },
  ],
};
// The foreground action a block's run suspended, and when it was suspended: shown as a line where either changes.
const INTERRUPT: Fields = { action: { orNull: ACTION }, atMs: "word" };
const CALLS: readonly [Fields] = [
  {
    kind: "word",
    // A function's name as written, a block's as the plan names it (`timer expiry`).
    functionName: "line",
    callSiteSpan: SPAN,
    functionId: "expire",
    returnInstruction: "expire",
    // The kind of block whose frame this is, which interrupted the path (`timer` for an expiry block): shown after its
    // call site.
    interruption: "word",
  },
];

/** The root activation's bindings, a plain play's at its end. */
const VARIABLES: readonly [Fields] = [{ name: "store", value: "store" }];

/** A settled medium: what its `media` line shows (`mediaOf`), and its id, the session's numbering. */
const SETTLED_MEDIA: Fields = {
  mediaId: "expire",
  source: "line",
  state: "word",
  durationMs: "line",
  volume: "line",
  positionMs: "line",
  elapsedMs: "line",
};

/** A live message: its id and source, and `removed: true` once removed, which a message not removed lacks. */
const MESSAGE: Fields = { messageId: "store", sourceText: "store", removed: "store" };

/**
 * The projected state after an operation: its failure and last settlement, checked against the events so far, and its
 * status, against its foreground action and the play's runs and endings; the author-visible stores; and the session's
 * machinery, which expires.
 */
const STATE: Fields = {
  status: "word",
  failure: { orNull: { code: "word", message: "event", path: "word", span: SPAN } },
  globals: [{ name: "store", value: "store" }],
  speakers: [
    { identifier: "store", properties: [{ name: "store", value: "store" }], id: "expire" },
  ],
  defaultSpeaker: null,
  liveMessages: [MESSAGE],
  scriptStorage: [{ key: "store", value: "store" }],
  scriptStoragePersistent: "store",
  playerProfile: [{ name: "store", value: "store" }],
  // The stored files' references, the tagged photos' catalog (`takePhoto(tags:)`, V30 "Image tags") and the Stage
  // image, each shown as a line where it changes (`linesOf`).
  storedFiles: "value",
  capturedImages: [{ reference: "line", tags: "value" }],
  stageImage: "line",
  // The camera view, shown as a line where it changes (`linesOf`).
  cameraView: { orNull: { shown: "line", placement: "word" } },
  // The media that finished or stopped and a handle still reads, shown as `media` lines where they change (`mediaOf`).
  settledMedia: [SETTLED_MEDIA],
  contextualSpeaker: null,
  randomControl: null,
  debugMode: false,
  warnedSpeakerIds: "expire",
  // A kind this reader places and a request with no completion, that request but for what moves (`heldAs`).
  foregroundAction: "expire",
  // Its live permanent buttons, each its request but for its label, shown as a line where one is shown, relabeled or
  // removed (`linesOf`).
  backgroundActions: "expire",
  pendingTimerHandlers: "expire",
  admittedPresses: "expire",
  settledTimers: "expire",
  // The last completion's settlement, a timer's lifecycle's aside (`docs/runtime/INTERACTIONS.md`).
  lastSettlement: "event",
  interactionResultHandoff: "expire",
  temporalCaptures: "expire",
  currentSessionTimeMs: "expire",
  observedSessionTimeMs: "expire",
  rng: "expire",
  chatPacingSettings: "expire",
  maxCallDepth: "expire",
  format: "expire",
  version: "expire",
  nextActionId: "expire",
  nextEventSequence: "expire",
  nextMediaId: "expire",
  nextPermanentButtonId: "expire",
  nextSpeakerId: "expire",
  nextTimerId: "expire",
};
HOLDS.set(MESSAGE, { optional: ["removed"] });

/**
 * `value` checked against `use` at `path`, through each record `use` places: a field the table does not place throws,
 * as does a value of a kind it does not give the field, and a field it places that the record lacks (`HOLDS`: those
 * that need not hold every one). A value placed `expire`, `store`, `event` or `value` is not entered. With `complete`
 * false, a lacking field and a record's kind are not checked (`linesHolding`'s samples).
 */
function check(value: unknown, use: Use, path: string, complete = true): void {
  if (use === "expire" || use === "store" || use === "event") return;
  if (use === "word") {
    if (
      value !== null &&
      typeof value !== "number" &&
      !(typeof value === "string" && WORD.test(value))
    )
      throw new Error(
        `${path} is ${JSON.stringify(value)}, where the table shows a number or a name as it is`,
      );
    return;
  }
  if (use === "line") {
    if (value !== null && typeof value === "object")
      throw new Error(
        `${path} holds ${JSON.stringify(value)}, where the table shows one value: place its fields`,
      );
    return;
  }
  if (use === "value" || use === "whole") return;
  if (use === null || use === false) {
    if (value !== use)
      throw new Error(
        `${path} is ${JSON.stringify(value)}, which the table places only as ${use}: place it`,
      );
    return;
  }
  if (!Array.isArray(use) && Object.hasOwn(use, "orNull")) {
    // EVIDENCE: invariant: a `Use` object with `orNull` is `{ orNull: Fields }`, no field being named `orNull`.
    const { orNull } = use as { readonly orNull: Fields };
    if (value !== null) check(value, orNull, path, complete);
    return;
  }
  if (value === null) throw new Error(`${path} is null, where the table places fields: place it`);
  if (Array.isArray(use)) {
    if (!Array.isArray(value)) throw new Error(`${path} is no list`);
    for (const item of value) check(item, use[0], `${path}[]`, complete);
    return;
  }
  if (typeof value !== "object" || Array.isArray(value)) throw new Error(`${path} is no object`);
  // EVIDENCE: invariant: `use` is `Fields` here, every other `Use` having returned above.
  const fields = use as Fields;
  for (const [field, child] of Object.entries(value)) {
    if (!Object.hasOwn(fields, field))
      throw new Error(`${path}.${field} is not in the table: place it`);
    check(child, fields[field]!, `${path}.${field}`, complete);
  }
  if (complete) {
    // EVIDENCE: invariant: `value` is an object here, every other value having returned or thrown above.
    holdsItsFields(value as Record_, fields, path);
  }
}

/** The fields of `fields` a record of `kind` holds, where `HOLDS` gives its table by kind; else every one. */
function fieldsOf(fields: Fields, kind: string, path: string): string[] {
  const holds = HOLDS.get(fields);
  if (holds === undefined || !("by" in holds)) return Object.keys(fields);
  const own = holds.kinds[kind]?.split(" ");
  if (own === undefined)
    throw new Error(`${path} is a ${kind}, which the table does not place: place it`);
  const listed = new Set(Object.values(holds.kinds).flatMap((each) => each.split(" ")));
  return [...Object.keys(fields).filter((field) => !listed.has(field)), ...own];
}

/** That `record`, which `fields` places, holds each field its kind holds and no other (`HOLDS`). */
function holdsItsFields(record: Record_, fields: Fields, path: string): void {
  const holds = HOLDS.get(fields);
  const kind = holds !== undefined && "by" in holds ? String(record[holds.by]) : "";
  const wanted = fieldsOf(fields, kind, path);
  // A field the table does not place has thrown already (`check`); one of another kind throws here.
  for (const field of Object.keys(record))
    if (!wanted.includes(field))
      throw new Error(`${path}.${field} is no field of a ${kind}: place it`);
  const optional = holds?.optional ?? [];
  for (const field of wanted)
    if (!Object.hasOwn(record, field) && !optional.includes(field))
      throw new Error(`${path} lacks ${field}, which the table requires`);
}

type Record_ = { readonly [field: string]: unknown };
interface Offsets {
  readonly start: { readonly offset: number };
  readonly end: { readonly offset: number };
}
const offsets = (span: unknown): string => {
  // EVIDENCE: invariant: a span the table shows is a projected source span, with `start` and `end` offsets.
  const { start, end } = span as Offsets;
  return `${start.offset}-${end.offset}`;
};

/**
 * ` <field>=<JSON>` for each field of `value` that `fields` shows and is neither `null` nor `false`, but `skipped`; a
 * `value` field whenever it is there, so that `null` and `false` stay apart; a field shown by its own fields as
 * ` <field>(…)`.
 */
function shown(value: Record_, fields: Fields, skipped: readonly string[] = []): string {
  return Object.entries(fields)
    .filter(
      ([field, use]) =>
        use !== "expire" &&
        use !== "event" &&
        use !== null &&
        use !== false &&
        !skipped.includes(field),
    )
    .filter(
      ([field, use]) =>
        value[field] !== undefined &&
        (use === "value" || use === "whole" || (value[field] !== null && value[field] !== false)),
    )
    .map(([field, use]) => {
      if (use === "line" || use === "word" || use === "value")
        return ` ${field}=${JSON.stringify(value[field])}`;
      if (use === "whole") return ` ${field}=${canonicalText(value[field], { sortKeys: true })}`;
      // EVIDENCE: invariant: a shown field's `Use` here is `Fields` or `{ orNull: Fields }`; no list is shown.
      const own = (
        typeof use === "object" && use !== null && Object.hasOwn(use, "orNull")
          ? // EVIDENCE: invariant: a `Use` object with `orNull` is `{ orNull: Fields }`.
            (use as { readonly orNull: Fields }).orNull
          : use
      ) as Fields;
      // EVIDENCE: invariant: `check` placed the field as `own`, an object, and it is not `null` here.
      const inner = value[field] as Record_;
      return ` ${field}(${shown(inner, own).trim()})`;
    })
    .join("");
}

/** A say's speaker's fields its line shows as ` <field>=<value>` where set, after its identifier and display name. */
const SPEAKER_SHOWN: Fields = { avatar: "line", color: "line", font: "line" };

/**
 * ` [<kind> <field>=<value>…]` of `event`'s presentation, each field that is set, where it is not the plain `bubble`
 * with none set.
 */
function kindOf(event: Record_): string {
  // EVIDENCE: invariant: `check` placed `presentation` as `PRESENTATION`, an object with a `kind`.
  const presentation = event.presentation as Record_;
  const fields = shown(presentation, PRESENTATION, ["kind"]);
  return presentation.kind === "bubble" && fields === ""
    ? ""
    : ` [${String(presentation.kind)}${fields}]`;
}

function lineOf(event: Record_): string {
  switch (event.kind) {
    case "say": {
      // EVIDENCE: invariant: `check` placed `speaker` as `null` or an object with an `identifier`.
      const speaker = event.speaker as Record_ | null;
      return `say ${JSON.stringify(event.text)}${speaker === null ? "" : ` as ${String(speaker.identifier)} ${JSON.stringify(speaker.displayName)}${shown(speaker, SPEAKER_SHOWN)}`}${kindOf(event)}`;
    }
    case "permanentButtonPressed":
      return `pressed ${JSON.stringify(event.text)}`;
    case "playerTranscript":
      return `transcript ${String(event.target)} ${JSON.stringify(event.text)}${event.requestingSpeakerId === null ? "" : ` by ${String(event.requestingSpeakerId)}`}${kindOf(event)}`;
    case "messageUpdated":
      return `updated ${String(event.messageId)} ${JSON.stringify(event.text)}`;
    case "messageRemoved":
      return `removed ${String(event.messageId)}`;
    case "exit":
      return `exit ${offsets(event.span)}`;
    case "developerWarning":
      return `warning ${String(event.code)}${event.severity === "warning" ? "" : ` ${String(event.severity)}`} ${offsets(event.span)}`;
    case "runtimeFailure":
      return `fault ${String(event.code)} ${String(event.path)}:${offsets(event.span)}`;
    case "actionRequested": {
      // EVIDENCE: invariant: `check` placed `action` as `ACTION`, an object.
      const action = event.action as Record_;
      // A storage write's value is its whole effect: `null` deletes the key (`docs/runtime/VALUES-AND-STORAGE.md`).
      if (action.kind === "storageWrite" && !Object.hasOwn(action, "value"))
        throw new Error("a storage write's request holds no value: place it");
      return `request ${String(action.kind)}${shown(action, ACTION, ["kind"])}`;
    }
    case "actionCompleted": {
      // EVIDENCE: invariant: `check` placed `settlement` as `SETTLEMENT`, an object.
      const settled = event.settlement as Record_;
      return `completed ${String(settled.actionKind)} ${String(settled.settlementKind)}${shown(settled, SETTLEMENT, ["actionKind", "settlementKind"])}`;
    }
    default:
      throw new Error(`event ${String(event.kind)} has no line: give it one`);
  }
}

/**
 * A host step's line, before its events, so that a line moved across a host input moves across it; `null` for a `run`.
 * No id the runtime assigns is shown: the step's events name what it settled or pressed, a progress report its medium
 * by its request's source in `requested`, an unrequested one throwing. A step or a part no row plays yet throws, so the
 * row that first plays one places it.
 */
function stepLine(
  operation: PlayOperation,
  requested: ReadonlyMap<unknown, Record_> = new Map(),
): string | null {
  const unplaced = (what: string) => new Error(`${what}: place it in its step line`);
  const fields = STEP[operation.kind];
  if (fields === undefined) throw unplaced(operation.kind);
  closed(operation, operation.kind, ...fields);
  switch (operation.kind) {
    case "run":
      return null;
    case "observeTime": {
      // How far each medium's current segment has played, across its passes, by its source (the host's report,
      // `docs/runtime/TIME-AND-MEDIA.md`, "Progress observations"); its segment is the session's numbering.
      const progress = operation.reports.map((report) => {
        closed({ ...report }, "observeTime.reports[]", REPORT);
        const request = requested.get(report.mediaId);
        if (request === undefined)
          throw new Error("a progress report for a medium the play never requested");
        // EVIDENCE: invariant: a medium's request holds its `media`, placed as `MEDIA`, with its `source`.
        return [(request.media as Record_).source, report.progressMs];
      });
      return `observe ${operation.nowMs}${progress.length === 0 ? "" : ` progress=${JSON.stringify(progress)}`}`;
    }
    case "completeAction": {
      closed(operation.request, "completeAction.request", ...REQUEST);
      if (operation.admission !== undefined) throw unplaced("completeAction admission");
      const { actionKind, interactionKind, payload } = operation.request;
      return `complete ${String(actionKind)}${interactionKind === undefined ? "" : ` ${String(interactionKind)}`}${payload === undefined ? "" : ` ${JSON.stringify(payload)}`}`;
    }
    case "updateInteraction": {
      closed(operation.request, "updateInteraction.request", ...UPDATE);
      return `update ${String(operation.request.interactionKind)} ${JSON.stringify(operation.request.update)}`;
    }
    case "reportMediaLoad":
      return `load ${JSON.stringify(operation.report)}`;
    default:
      return "press";
  }
}

/** The fields each kind of step holds, and those it may hold (`closed`); a completion's request's. */
const STEP: Readonly<Record<string, readonly [readonly string[], readonly string[]]>> = {
  run: [["kind"], []],
  observeTime: [["kind", "nowMs", "reports"], []],
  completeAction: [["kind", "request"], ["admission"]],
  updateInteraction: [["kind", "request"], []],
  reportMediaLoad: [["kind", "mediaId", "report"], []],
  pressPermanentButton: [["kind", "buttonId"], []],
};
const REQUEST = [
  ["actionId", "actionKind"],
  ["interactionKind", "payload"],
] as const;
const UPDATE = [["actionId", "actionKind", "interactionKind", "update"], []] as const;
const REPORT = ["mediaId", "segment", "progressMs"];

/** A line of the play, with the event it is of, if any. */
interface Line {
  readonly line: string;
  readonly event?: Record_;
  /** A stack line's frames, at each operation after which the stack stands so, until it changes. */
  readonly frames?: Record_[][];
}

/** The fields a trace holds, and each of its operations. */
const TRACE = ["start", "operations", "ending", "variables", "failure", "fresh"];
const OPERATION = ["operation", "events", "outcome", "interrupt", "calls", "state"];

/** A record whose fields `closed` checks: a trace, an operation's, a step, or another record. */
type Closed = PlayTrace | OperationTrace | PlayOperation | Record_;

/** That `record` at `path` holds `fields`, and of `optional` those it holds, and no other field. */
function closed(
  record: Closed,
  path: string,
  fields: readonly string[],
  optional: readonly string[] = [],
): void {
  for (const field of Object.keys(record))
    if (!fields.includes(field) && !optional.includes(field))
      throw new Error(`${path}.${field} is not placed: place it`);
  for (const field of fields)
    if (!Object.hasOwn(record, field)) throw new Error(`${path} lacks ${field}`);
}

/**
 * Each operation of `trace` in lines: its step's (`stepLine`; a `run`'s too after the first where `sliced`), its events',
 * `refused <kind>` or an edit's outcome, then `stack`, `suspended` or `resumed`, `files`, `images`, `stage`, `camera`,
 * `media`, `button`, `resumes` and `form` where each changed. Throws on a
 * part, kind or field the tables do not place in a record `check` enters, or a trace, operation or binding's own.
 */
function linesOf(trace: PlayTrace, files?: Files, sliced = false): Line[] {
  closed(trace, "trace", TRACE);
  check(trace.start, STATE, "start");
  // EVIDENCE: invariant: `check` placed `start` as `STATE`, an object with `status`, `failure` and `lastSettlement`.
  settled(trace.start as Record_, null, false, null, null);
  if (trace.variables !== null) check(trace.variables, VARIABLES, "variables");
  const lines: Line[] = [];
  let stack = "";
  let suspended = "";
  // EVIDENCE: invariant: `check` placed `start` as `STATE`, an object with its `storedFiles`, shown as JSON.
  let stored = JSON.stringify((trace.start as Record_).storedFiles);
  // EVIDENCE: invariant: `check` placed `start` as `STATE`, an object with its `capturedImages` and `stageImage`.
  let images = JSON.stringify((trace.start as Record_).capturedImages);
  // EVIDENCE: invariant: as above.
  let stage = JSON.stringify((trace.start as Record_).stageImage);
  // EVIDENCE: invariant: `check` placed `start` as `STATE`, an object with its `cameraView`.
  let camera = cameraLine((trace.start as Record_).cameraView);
  // EVIDENCE: invariant: `check` placed `start` as `STATE`, an object with its `backgroundActions`.
  let buttons = liveButtons(trace.start as Record_);
  // The media played by their requests' ids, each with its request; their lines by id (`mediaOf`).
  const requested = new Map<unknown, Record_>();
  // The media requests with no completion, by action id.
  const playing = new Map<unknown, Record_>();
  // EVIDENCE: invariant: `check` placed `start` as `STATE`, an object with its media.
  let media = mediaOf(trace.start as Record_, requested);
  let seen: Record_[][] = [];
  let fault: Record_ | null = null;
  let exited = false;
  // The foreground requests with no completion by id, suspended or dropped by a `goto` ones too; the buttons' requests by
  // id; whether a run began; the last completion that replaces `lastSettlement`.
  const pending = new Map<unknown, Record_>();
  const asked = new Map<unknown, Record_>();
  let ran = false;
  let last: Record_ | null = null;
  for (const [at, operation] of trace.operations.entries()) {
    closed(operation, `operations[${at}]`, OPERATION);
    const step = stepLine(operation.operation, requested);
    if (step !== null) lines.push({ line: step });
    else if (sliced && at > 0) lines.push({ line: "run" });
    const outcome = OUTCOMES[operation.operation.kind];
    if (outcome === undefined) throw new Error(`a ${operation.operation.kind}'s outcome: place it`);
    if (outcome === null) check(operation.outcome, null, "outcome");
    else {
      check(operation.outcome, outcome[1], "outcome");
      // EVIDENCE: invariant: `check` placed the outcome as an object with its `kind`.
      if (!outcome[0].includes(String((operation.outcome as Record_).kind)))
        throw new Error(
          `a ${operation.operation.kind}'s outcome is no ${outcome[0].join(" or ")} one`,
        );
    }
    const taken = operation.operation;
    if (taken.kind === "run") ran = true;
    check(operation.interrupt, INTERRUPT, "interrupt");
    check(operation.calls, CALLS, "calls");
    check(operation.state, STATE, "state");
    // The settlement of each action this operation completed, by id.
    const completed = new Map<unknown, Record_>();
    // EVIDENCE: invariant: `projectRecord` projects an operation's events as a list of plain event objects.
    for (const event of operation.events as readonly Record_[]) {
      const fields = EVENTS[String(event.kind)];
      if (fields === undefined)
        throw new Error(`event ${String(event.kind)} is not in the table: place it`);
      check(event, fields, `event ${String(event.kind)}`);
      // A span with a path stands in its file; an exit's, and a call site's at each operation, in the row's (`wrongLines`).
      if (fields.span === SPAN && files !== undefined && typeof event.path === "string")
        positioned(event.span, files[event.path], `event ${String(event.kind)}`);
      if (event.kind === "runtimeFailure") fault = event;
      if (event.kind === "exit") exited = true;
      // EVIDENCE: invariant: `check` placed a request's `action` as `ACTION` and a completion's `settlement` as `SETTLEMENT`.
      const { action, settlement } = event as { action?: Record_; settlement?: Record_ };
      if (action !== undefined && FOREGROUND.has(String(action.kind)))
        pending.set(action.actionId, action);
      if (action?.kind === "permanentButton") asked.set(action.actionId, action);
      if (action?.kind === "media") {
        // EVIDENCE: invariant: `check` placed a medium's request's `media` as `MEDIA`, with its `mediaId`.
        const { mediaId } = action.media as Record_;
        requested.set(mediaId, action);
        playing.set(action.actionId, action);
      }
      if (settlement?.actionKind === "media" || settlement?.actionKind === "mediaPlayback") {
        // A medium's and a wait on it's completion names a request of its kind with no completion, and its medium.
        const opened = (settlement.actionKind === "media" ? playing : pending).get(
          settlement.actionId,
        );
        // EVIDENCE: invariant: `check` placed a medium's request's `media` as `MEDIA`, with its `mediaId`.
        const medium =
          opened?.kind === "media" ? (opened.media as Record_).mediaId : opened?.mediaId;
        if (opened?.kind !== settlement.actionKind || medium !== settlement.mediaId)
          throw new Error(
            `a ${String(settlement.actionKind)} completion of a medium the play has no open request for`,
          );
        playing.delete(settlement.actionId);
      }
      if (settlement !== undefined) {
        // An ask's settlement repeats its control, which its request's line showed: any other stops the play.
        const opened = pending.get(settlement.actionId);
        if (
          settlement.actionKind === "interaction" &&
          !isDeepStrictEqual(settlement.ui, opened?.ui)
        )
          throw new Error(
            `an ask's completion shows the control ${JSON.stringify(settlement.ui)}, not its request's`,
          );
        completed.set(settlement.actionId, settlement);
        pending.delete(settlement.actionId);
        // A timer's, a medium's and a button's settlement is not retained (`docs/runtime/TIME-AND-MEDIA.md`).
        if (!["timer", "media", "permanentButton"].includes(String(settlement.actionKind)))
          last = settlement;
      }
      lines.push({ line: lineOf(event), event });
    }
    // EVIDENCE: invariant: `check` placed a press's outcome as an object with its `kind`.
    const pressed = taken.kind === "pressPermanentButton" ? (operation.outcome as Record_) : null;
    if (pressed !== null && pressed.kind !== "pressed")
      lines.push({ line: `refused ${String(pressed.kind)}` });
    if (taken.kind === "updateInteraction") {
      // EVIDENCE: invariant: `check` placed an edit's outcome as an object with its `kind` and `actionId`.
      const { kind, actionId } = operation.outcome as Record_;
      // The reply names the form it edited (`docs/runtime/INTERACTIONS.md`, "Forms").
      if (actionId !== taken.request.actionId)
        throw new Error(
          `a form's edit is answered for action ${String(actionId)}, not the one it edited`,
        );
      lines.push({ line: String(kind) });
    }
    // EVIDENCE: invariant: `check` placed `calls` as `CALLS`, a list of frames.
    const called = operation.calls as readonly Record_[];
    const frames = called
      .map(
        (frame) =>
          `${JSON.stringify(frame.functionName)}@${offsets(frame.callSiteSpan)}${frame.kind === "function" ? "" : ` ${String(frame.kind)}`}${frame.interruption === null || frame.interruption === undefined ? "" : ` ${String(frame.interruption)}`}`,
      )
      .join(" ");
    if (frames !== stack) {
      seen = [];
      lines.push({ line: frames === "" ? "stack" : `stack ${frames}`, frames: seen });
    }
    seen.push([...called]);
    stack = frames;
    // EVIDENCE: invariant: `check` placed `interrupt` as `INTERRUPT`, an object whose `action` is `ACTION` or `null`.
    const { action, atMs } = operation.interrupt as { action: Record_ | null; atMs: unknown };
    const now =
      action === null
        ? ""
        : `suspended ${String(action.kind)}${shown(action, ACTION, ["kind"])} at ${String(atMs)}`;
    if (now !== suspended) lines.push({ line: now === "" ? "resumed" : now });
    suspended = now;
    // EVIDENCE: invariant: `check` placed `state` as `STATE`, an object with its `storedFiles`, shown as JSON.
    const references = JSON.stringify((operation.state as Record_).storedFiles);
    if (references !== stored) lines.push({ line: `files ${references}` });
    stored = references;
    // EVIDENCE: invariant: `check` placed `state` as `STATE`, an object with its `capturedImages` and `stageImage`.
    const { capturedImages, stageImage } = operation.state as Record_;
    const cataloged = JSON.stringify(capturedImages);
    if (cataloged !== images) lines.push({ line: `images ${cataloged}` });
    images = cataloged;
    const shownImage = JSON.stringify(stageImage);
    if (shownImage !== stage) lines.push({ line: `stage ${shownImage}` });
    stage = shownImage;
    // EVIDENCE: invariant: `check` placed `state` as `STATE`, an object with its `cameraView`.
    const view = cameraLine((operation.state as Record_).cameraView);
    if (view !== camera) lines.push({ line: view });
    camera = view;
    // A medium by id, read again at each operation: a line where one is played, changes what its line shows, settles or
    // goes, and a throw where a field its line does not show changes from its request.
    // EVIDENCE: invariant: `check` placed `state` as `STATE`, an object with its media.
    const played = mediaOf(operation.state as Record_, requested);
    for (const id of media.keys()) {
      if (played.has(id)) continue;
      // EVIDENCE: invariant: a medium in `media` was requested (`mediaOf`), its request's `media` placed as `MEDIA`.
      const { source } = requested.get(id)!.media as Record_;
      lines.push({ line: `media ${JSON.stringify(source)} gone` });
    }
    for (const [id, line] of played) if (media.get(id) !== line) lines.push({ line });
    media = played;
    // EVIDENCE: invariant: `check` placed `state` as `STATE`, an object with its `backgroundActions`.
    const live = liveButtons(operation.state as Record_);
    for (const [id, button] of buttons)
      if (!live.has(id)) lines.push({ line: `button ${label(button)} removed` });
    for (const [id, button] of live) {
      const known = buttons.get(id) ?? asked.get(id);
      if (known === undefined)
        throw new Error(`a live button, ${label(button)}, that the play never requested`);
      if (!buttons.has(id)) lines.push({ line: `button ${label(button)} shown` });
      else if (label(button) !== label(known))
        lines.push({ line: `button ${label(known)} relabeled ${label(button)}` });
      if (!isDeepStrictEqual(unlabeled(button), unlabeled(known)))
        throw new Error(`the live button ${label(button)} is not its request but for its label`);
    }
    buttons = live;
    // A completion the reader takes has its own event, whose settlement its outcome holds (`alreadySettled`: OUTCOMES).
    if (taken.kind === "completeAction") {
      // EVIDENCE: invariant: `check` placed a completion's outcome as an object with its `settlement`.
      const { settlement } = operation.outcome as Record_;
      if (!isDeepStrictEqual(settlement, completed.get(taken.request.actionId)))
        throw new Error("a completion's outcome settlement is not its actionCompleted event's");
    }
    // EVIDENCE: invariant: `check` placed `state` as `STATE`, an object with `status`, `failure` and `lastSettlement`.
    const state = operation.state as Record_;
    // A non-null foreground action has a kind this reader places and the id of a request with no completion, and is that
    // request but for what moves (`heldAs`).
    // EVIDENCE: invariant: the projected `foregroundAction` is `null` or an action record with its `kind` and `actionId`.
    const foreground = state.foregroundAction as Record_ | null;
    const opened = foreground === null ? undefined : pending.get(foreground.actionId);
    if (
      foreground !== null &&
      !(
        FOREGROUND.has(String(foreground.kind)) &&
        opened !== undefined &&
        heldAs(foreground, opened)
      )
    )
      throw new Error(
        `state.foregroundAction is ${JSON.stringify(foreground)}, where the play gives no such open request`,
      );
    // A lock's `resumes` (VALUES-AND-STORAGE.md) and a form's values are shown where they change (`SHOWN_MOVING`).
    const field = SHOWN_MOVING[String(foreground?.kind)];
    if (
      foreground !== null &&
      field !== undefined &&
      opened !== undefined &&
      !isDeepStrictEqual(foreground[field], opened[field])
    ) {
      lines.push({ line: `${field} ${JSON.stringify(foreground[field])}` });
      pending.set(foreground.actionId, { ...opened, [field]: foreground[field] });
    }
    settled(state, fault, exited, ran ? foreground !== null : null, last);
  }
  return lines;
}

/** The camera view's line: `camera <shown> <placement>`, or `camera null` before any is set. */
function cameraLine(view: unknown): string {
  // EVIDENCE: invariant: `check` placed the camera view as `null` or its `shown` and `placement`.
  const camera = view as Record_ | null;
  return camera === null
    ? "camera null"
    : `camera ${JSON.stringify(camera.shown)} ${String(camera.placement)}`;
}

/**
 * A medium's fields that move while it plays (`mediaOf`): those its line shows, its load by its duration and not by
 * `loaded`, and its segment's bookkeeping.
 */
const PLAYING = [
  "state",
  "loaded",
  "durationMs",
  "volume",
  "positionMs",
  "elapsedMs",
  "segment",
  "committedProgressMs",
  "passesCompleted",
  "segmentPositionMs",
  "segmentPasses",
  "segmentElapsedMs",
  "startCuesPending",
  "points",
];

/**
 * The media of `state`, live (`backgroundActions`) and settled (`settledMedia`), each its id with its line `media
 * <source> <state> <volume> <position> <duration> <elapsed>`. A live medium is its request in `requested` but
 * for what moves while it plays (`PLAYING`); a medium no request played throws.
 */
function mediaOf(state: Record_, requested: ReadonlyMap<unknown, Record_>): Map<unknown, string> {
  const lineOf = (medium: Record_) =>
    `media ${JSON.stringify(medium.source)} ${String(medium.state)} ${String(medium.volume)} ${String(medium.positionMs)} ${String(medium.durationMs)} ${String(medium.elapsedMs)}`;
  const still = (action: Record_) => {
    // EVIDENCE: invariant: a medium's action record holds its `media`, placed as `MEDIA`.
    const medium = action.media as Record_;
    return {
      ...action,
      media: Object.fromEntries(
        Object.entries(medium).filter(([field]) => !PLAYING.includes(field)),
      ),
    };
  };
  const lines = new Map<unknown, string>();
  // EVIDENCE: invariant: the projected `backgroundActions` is a list of action records, a medium's with its `media`.
  for (const action of state.backgroundActions as readonly Record_[]) {
    if (action.kind !== "media") continue;
    // EVIDENCE: invariant: a medium's action record holds its `media`, with its `mediaId`.
    const medium = action.media as Record_;
    const request = requested.get(medium.mediaId);
    if (request === undefined || !isDeepStrictEqual(still(action), still(request)))
      throw new Error(
        `the live medium ${JSON.stringify(medium.source)} is not a request of the play but for where it plays`,
      );
    lines.set(medium.mediaId, lineOf(medium));
  }
  // EVIDENCE: invariant: `check` placed `settledMedia` as a list of `SETTLED_MEDIA` records.
  for (const medium of state.settledMedia as readonly Record_[]) {
    if (!requested.has(medium.mediaId))
      throw new Error(
        `a settled medium, ${JSON.stringify(medium.source)}, that the play never requested`,
      );
    lines.set(medium.mediaId, lineOf(medium));
  }
  return lines;
}

/** The live permanent buttons of `state`, each request's id with its record, in their order. */
function liveButtons(state: Record_): Map<unknown, Record_> {
  // EVIDENCE: invariant: the projected `backgroundActions` is a list of action records, a button's with its `button`.
  const actions = state.backgroundActions as readonly Record_[];
  return new Map(
    actions.flatMap((action) =>
      action.kind === "permanentButton" ? [[action.actionId, action] as const] : [],
    ),
  );
}

/** A button record's label, as JSON. */
function label(action: Record_): string {
  // EVIDENCE: invariant: a button's action record holds its `button`, with its `text`.
  return JSON.stringify((action.button as Record_).text);
}

/** A button record without its label. */
function unlabeled(action: Record_) {
  // EVIDENCE: invariant: a button's action record holds its `button`, with its `text`.
  const { button, ...rest } = action as { button: Record_ };
  const { text: _text, ...kept } = button;
  return { ...rest, button: kept };
}

/**
 * Whether `foreground` is the action `requested` placed, but for what moves: a lock's `resumes` and a form's values,
 * each a line where it changes, and a delay's `createdAtMs` and `deadlineMs`, which a block's run moves on ("While a
 * block runs, what the main path waits on stands still", V30 §27): its deadline is its observation's and completion's
 * line (`waited`), and its creation time expires as in its request.
 */
function heldAs(foreground: Record_, requested: Record_): boolean {
  const moving = MOVING[String(foreground.kind)] ?? [];
  const kept = (action: Record_): Record_ =>
    Object.fromEntries(Object.entries(action).filter(([field]) => !moving.includes(field)));
  return isDeepStrictEqual(kept(foreground), kept(requested));
}

/** The fields of a foreground action that move while it is held (`heldAs`). */
const MOVING: Readonly<Record<string, readonly string[]>> = {
  delay: ["createdAtMs", "deadlineMs"],
  interaction: ["form"],
  lock: ["resumes"],
};

/** The field of a foreground action that moves while it is held and is shown as a line where it changes. */
const SHOWN_MOVING: Readonly<Record<string, string>> = { interaction: "form", lock: "resumes" };

/**
 * This reader's foreground kinds of action (`docs/runtime/INTERACTIONS.md`); a timer's, a medium's and a button's run
 * beside them.
 */
const FOREGROUND = new Set([
  "capture",
  "chatPacingGate",
  "delay",
  "fileStore",
  "interaction",
  "lock",
  "mediaPlayback",
  "storageWrite",
]);

/**
 * `state` against the play so far: its failure the last fault's code, message, file and whole span (its lines and
 * columns checked in its file); its status, from its foreground action and the runs and endings, `failed` after a fault,
 * else `halted` after an `exit`, else `ready` before the first run (`waiting` `null`), else `waiting` while a foreground
 * action is set, else `running`; its `lastSettlement` the `last` completion's.
 */
function settled(
  state: Record_,
  fault: Record_ | null,
  exited: boolean,
  waiting: boolean | null,
  last: Record_ | null,
): void {
  // EVIDENCE: invariant: `check` placed `failure` as `null` or its fields.
  const failure = state.failure as Record_ | null;
  const same =
    fault === null
      ? failure === null
      : failure !== null &&
        failure.code === fault.code &&
        failure.message === fault.message &&
        failure.path === fault.path &&
        isDeepStrictEqual(failure.span, fault.span);
  if (!same)
    throw new Error(`state.failure is ${JSON.stringify(failure)}, not the play's last fault`);
  const status =
    fault !== null
      ? "failed"
      : exited
        ? "halted"
        : waiting === null
          ? "ready"
          : waiting
            ? "waiting"
            : "running";
  if (state.status !== status)
    throw new Error(
      `state.status is ${JSON.stringify(state.status)}, where the play gives ${status}`,
    );
  if (!isDeepStrictEqual(state.lastSettlement, last))
    throw new Error(
      `state.lastSettlement is ${JSON.stringify(state.lastSettlement)}, not the last completion's`,
    );
}

/** `span`'s lines and columns against its offsets in `source`, the file it stands in. */
function positioned(span: unknown, source: string | undefined, at: string): void {
  if (source === undefined) throw new Error(`${at}.span: no file of the row holds it`);
  // EVIDENCE: invariant: `check` placed the span as `SPAN`, its positions with offset, line and column.
  const { start, end } = span as { readonly start: Record_; readonly end: Record_ };
  for (const [name, position] of [
    ["start", start],
    ["end", end],
  ] as const) {
    const offset = Number(position.offset);
    const before = source.slice(0, offset);
    const line = before.split("\n").length - 1;
    const column = offset - (before.lastIndexOf("\n") + 1);
    if (position.line !== line || position.column !== column)
      throw new Error(
        `${at}.span.${name} is line ${String(position.line)}, column ${String(position.column)}, not ${line}:${column} at its offset`,
      );
  }
}

/** The lines of `trace` (`linesOf`). */
export function eventLines(trace: PlayTrace): string[] {
  return linesOf(trace).map(({ line }) => line);
}

/** A record in a sample: its path, by field and list position, and the fields it may lack. */
type Node = readonly [path: readonly (string | number)[], optional: readonly string[]];

/**
 * A value of what `use` places, for `linesHolding` and `placedSamples`: `1` where a line shows it, a list of one item.
 * With `kinds`, a record of a table `HOLDS` gives by kind holds the fields of the kind `kinds` gives it, else of its
 * first, and that kind. Each record it makes is added to `nodes`, at `path`.
 */
function sample(
  use: Use,
  kinds?: ReadonlyMap<Fields, string>,
  nodes: Node[] = [],
  path: readonly (string | number)[] = [],
): PlainData {
  if (use === "line" || use === "word" || use === "value" || use === "whole") return 1;
  if (use === "expire" || use === "store" || use === "event") return 0;
  if (use === null || use === false) return use;
  if (Array.isArray(use)) return [sample(use[0], kinds, nodes, [...path, 0])];
  // EVIDENCE: invariant: a `Use` object with `orNull` is `{ orNull: Fields }`, any other one `Fields`.
  const fields = (
    Object.hasOwn(use, "orNull") ? (use as { readonly orNull: Fields }).orNull : use
  ) as Fields;
  const holds = HOLDS.get(fields);
  nodes.push([path, holds?.optional ?? []]);
  const of = (names: readonly string[]) =>
    Object.fromEntries(
      names.map((field) => [field, sample(fields[field]!, kinds, nodes, [...path, field])]),
    );
  if (kinds === undefined || holds === undefined || !("by" in holds))
    return of(Object.keys(fields));
  const kind = kinds.get(fields) ?? Object.keys(holds.kinds)[0]!;
  return { ...of(fieldsOf(fields, kind, "")), [holds.by]: kind };
}

/**
 * A record the reader places: its name, a sample that holds all its fields, each record in it with the fields it may
 * lack (`Node`), and its check.
 */
type Sample = readonly [
  name: string,
  record: PlainData,
  nodes: readonly Node[],
  checked: (record: PlainData) => void,
];

/**
 * For `played.test.ts`: each record the reader places, with each record it holds (`Sample`): each table, each kind of a
 * table `HOLDS` gives by kind, the trace, an operation and each kind of step.
 */
export function placedSamples(): Sample[] {
  const tables: (readonly [string, Use])[] = [
    ["state", STATE],
    ["variables", VARIABLES],
    ["calls", CALLS],
    ["interrupt", INTERRUPT],
    ...Object.entries(EVENTS).map(([kind, fields]) => [`event ${kind}`, fields] as const),
    ...Object.entries(OUTCOMES).flatMap(([kind, outcome]) =>
      outcome === null ? [] : [[`a ${kind}'s outcome`, outcome[1]] as const],
    ),
  ];
  const sampled = (name: string, use: Use, kinds: ReadonlyMap<Fields, string>): Sample => {
    const nodes: Node[] = [];
    return [name, sample(use, kinds, nodes), nodes, (record) => check(record, use, name)];
  };
  const read = (record: PlainData): Record_ => {
    // EVIDENCE: invariant: a record the reader reads is an object of its fields.
    return record as Record_;
  };
  const steps: PlainData[] = [
    { kind: "run" },
    { kind: "observeTime", nowMs: 1, reports: [{ mediaId: 1, segment: 1, progressMs: 1 }] },
    {
      kind: "completeAction",
      request: { actionId: 1, actionKind: "interaction", interactionKind: "text", payload: 1 },
    },
    {
      kind: "updateInteraction",
      request: { actionId: 1, actionKind: "interaction", interactionKind: "form", update: 1 },
    },
    { kind: "reportMediaLoad", mediaId: 1, report: 1 },
    { kind: "pressPermanentButton", buttonId: 1 },
  ];
  return [
    ...tables.map(([name, use]) => sampled(name, use, new Map())),
    ...[...HOLDS].flatMap(([fields, holds]) =>
      "by" in holds
        ? Object.keys(holds.kinds).map((kind) =>
            sampled(`${holds.by} ${kind}`, fields, new Map([[fields, kind]])),
          )
        : [],
    ),
    ...(
      [
        ["trace", TRACE],
        ["operation", OPERATION],
      ] as const
    ).map(([name, fields]): Sample => [
      name,
      Object.fromEntries(fields.map((field) => [field, 0])),
      [[[], []]],
      (record) => closed(read(record), name, fields),
    ]),
    ...steps.map((step): Sample => {
      const kind = String(read(step).kind);
      return [
        `step ${kind}`,
        step,
        [
          [[], STEP[kind]![1]],
          ...(kind === "completeAction" ? [[["request"], REQUEST[1]] as const] : []),
          ...(kind === "updateInteraction" ? [[["request"], UPDATE[1]] as const] : []),
          ...(kind === "observeTime" ? [[["reports", 0], []] as const] : []),
        ],
        (record) => {
          // EVIDENCE: test fixture: a step's sample, of the fields its kind holds.
          stepLine(read(record) as PlayOperation, new Map([[1, { media: { source: "a.mp3" } }]]));
        },
      ];
    }),
  ];
}

/** `data` with `held` at `path`, through objects `sample` made. */
function holding(data: PlainData, path: readonly string[], held: string): PlainData {
  const [field, ...rest] = path;
  if (field === undefined) return held;
  // EVIDENCE: invariant: each part on a shown path but the last is an object `sample` made.
  const object = data as Readonly<Record<string, PlainData>>;
  return { ...object, [field]: holding(object[field]!, rest, held) };
}

/** A part a line shows: its path through its own fields, and whether it is shown as JSON or as it is. */
interface Shown {
  readonly path: readonly string[];
  readonly use: "line" | "word";
}

/** The parts of `fields` a line shows (`Shown`). */
function shownPaths(fields: Fields): Shown[] {
  return Object.entries(fields).flatMap(([field, use]): Shown[] => {
    if (use === "line" || use === "word") return [{ path: [field], use }];
    if (use === "value" || use === "whole") return [{ path: [field], use: "line" }];
    if (use === null || use === false || typeof use === "string" || Array.isArray(use)) return [];
    // EVIDENCE: invariant: a `Use` object with `orNull` is `{ orNull: Fields }`, any other one `Fields`.
    const own = (
      Object.hasOwn(use, "orNull") ? (use as { readonly orNull: Fields }).orNull : use
    ) as Fields;
    return shownPaths(own).map((shown) => ({ ...shown, path: [field, ...shown.path] }));
  });
}

/**
 * For `played.test.ts`: each part the table shows in an event's line, by kind and path, with its mark and the line of an
 * event of that kind whose part holds `value`, the rest samples; `null` where the table refuses `value` there.
 */
export function linesHolding(
  value: string,
): (readonly [path: string, use: "line" | "word", line: string | null])[] {
  return Object.entries(EVENTS).flatMap(([kind, fields]) =>
    shownPaths(fields)
      .filter(({ path }) => path.join(".") !== "kind")
      .map(({ path, use }): readonly [string, "line" | "word", string | null] => {
        // EVIDENCE: invariant: `sample` of an event's `Fields` is an object of its fields.
        const sampled = sample(fields) as Readonly<Record<string, PlainData>>;
        // EVIDENCE: invariant: `holding` keeps the event an object, `value` set on a path through its objects.
        const event = holding({ ...sampled, kind }, path, value) as Record_;
        try {
          check(event, fields, `event ${kind}`, false);
        } catch {
          return [`${kind}.${path.join(".")}`, use, null];
        }
        return [`${kind}.${path.join(".")}`, use, lineOf(event)];
      }),
  );
}

/**
 * The step a fault stands at, as its author reads the source, each with the kind of text a fault at it names. The word
 * is the row author's statement of where the fault stands; the reader compares the fault's code, file and source text,
 * not the word. That one code at one step names one kind of text is held by review.
 */
const STEPS = {
  read: "a name or path is read, or resolved: the text is the path up to the step that fails",
  use: "a resolved path is used after its statement's right side or arguments ran, or read after its last key was evaluated: the text is the path up to the step that fails; for a method, the call with its arguments",
  key: "an index or key is checked against its receiver, or a storage key to be text: the text is the index or key",
  store: "a value is checked against the type of its place: the text is the value",
  target:
    "a store's place is checked to be one that holds values: the text is the path to the place",
  join: "a `+=` is checked, its operands and its result against its target's type: the text is the statement",
  call: "a method is looked up on its receiver: the text is the method's path, without its arguments",
  conversion: "a conversion is given a value it cannot convert: the text is the call",
  condition:
    "a condition, or an `and` or `or` operand, is checked to be true or false: the text is the condition or operand",
  declare: "a `let` binds a name its scope already holds: the text is the `let`",
  count: "a `repeat`'s count is checked to be a whole number of at least 0: the text is the count",
  source: "a `for`'s source is checked to be one it can go through: the text is the source",
  range:
    "a range's bounds are checked to be safe whole numbers: the text is the range, without its parentheses",
  operation:
    "an arithmetic operation is checked to have a finite result: the text is the operation, its operands included",
  unit: "a unit is given an amount it cannot take: the text is the amount with its unit",
  default:
    "a `default:` that gives its call's value is checked against the call's result type: the text is the default",
  function: "a built-in or host function runs on its arguments: the text is the call",
  fallback:
    "an `otherwise`'s fallback that gives its value is checked against what its left holds: the text is the fallback",
  setting:
    "a speaker's declaration gives a property a start value it cannot hold: the text is the declaration's entry",
  property:
    "a store gives a speaker's property a value it cannot hold: the text is the store's path to the property",
  end: "an `end` is reached with no pending `call` (V30 §30): the text is the `end`",
  command: "a Stage command is given a value it cannot show: the text is the command",
  bound: "a tag query's bound is checked to be a number: the text is the bound",
  tags: "a `takePhoto`'s tags are read as tags, before the photo is taken: the text is its tags' operand",
  pick: "a tagged pick finds no candidate: the text is the pick, from `tagged` on",
  argument: "a command's argument is given a value it cannot use: the text is the argument",
} as const;
export type Step = keyof typeof STEPS;

/** A program's files, each path with its source as compiled. */
export type Files = Readonly<Record<string, string>>;

/** An expected line: written out, or found in the row's own source, with a part its fault's message must hold. */
export type Expected =
  | string
  | {
      readonly kind: "fault" | "exit" | "stack" | "warning";
      readonly at: (files: Files) => string;
      readonly message?: string;
      /** What a warning's message names: each part as it is (a key's text literal, a field as quoted source). */
      readonly names?: readonly string[];
      /** A warning's types, each a whole word in the clause its label opens (`warning`). */
      readonly types?: readonly (readonly [label: string, type: string])[];
      /**
       * The file an exit, a warning or a call site stands in, whose lines and columns its span's must be. Such a span has
       * no path, so one at the same place in another file of the row is not told from it.
       */
      readonly file?: string;
    };

/** The offsets of `text` in `file`, or of its part marked `«…»` where the text repeats (`spanIn`). */
const placeOf = (files: Files, file: string, text: string): string => {
  const { start, end } = spanIn(files[file]!, text);
  return `${start}-${end}`;
};

/** A fault of `code` at `step`, at `text` in `file`; with `message`, a part its message must hold. */
export function fault(
  code: string,
  step: Step,
  text: string,
  options: { readonly message?: string; readonly file?: string } = {},
): Expected {
  if (!Object.hasOwn(STEPS, step)) throw new Error(`${step} is no step of STEPS`);
  const file = options.file ?? "main.tease";
  const at = (files: Files) => `fault ${code} ${file}:${placeOf(files, file, text)}`;
  return options.message === undefined
    ? { kind: "fault", at }
    : { kind: "fault", at, message: options.message };
}

/** The `exit` at `text`. */
export const exit = (text: string, file = "main.tease"): Expected => ({
  kind: "exit",
  file,
  at: (files: Files) => `exit ${placeOf(files, file, text)}`,
});

/**
 * A developer warning of `code` at `text` in `file` (`placeOf`). Its span has no path: only its lines and columns are
 * checked in `file`, so a row whose files hold the same text at the same place needs another witness of the file. Each
 * of `names` stands whole in its message as it is (a key's text literal `"n"`, a field's quoted source `'b'`), each of
 * `types` in the clause its label opens; that does not prove their roles: a word named only to deny it passes.
 */
export const warning = (
  code: string,
  text: string,
  file = "main.tease",
  named: {
    readonly names?: readonly string[];
    readonly types?: readonly (readonly [label: string, type: string])[];
  } = {},
): Expected => ({
  kind: "warning",
  file,
  at: (files: Files) => `warning ${code} ${placeOf(files, file, text)}`,
  ...named,
});

/**
 * The stack of `frames`, each a function (`null`, a file call), the text of its call and its block's kind, if a
 * block's, or `file`; innermost last.
 */
export const stack = (
  ...frames: readonly (readonly [name: string | null, call: string, interrupted?: string])[]
): Expected => ({
  kind: "stack",
  file: "main.tease",
  at: (files: Files) =>
    `stack ${frames.map(([name, call, interrupted]) => `${JSON.stringify(name)}@${placeOf(files, "main.tease", call)}${interrupted === undefined ? "" : ` ${interrupted}`}`).join(" ")}`,
});

/** A `wait` until `deadlineMs`, observed at it: its request, the observation's step, and its completion. */
export const waited = (deadlineMs: number): readonly [string, string, string] => [
  `request delay deadlineMs=${deadlineMs} display="hidden"`,
  `observe ${deadlineMs}`,
  `completed delay completed deadlineMs=${deadlineMs}`,
];

/**
 * `lines`, then the step line of each observation of `steps` beyond those `lines` states, in order, one line per
 * observation: a row states the observations its lines stand around, and those a play takes after its last line have
 * nothing after them. A step made from the trace throws: its row states it.
 */
export function observedAfter(lines: readonly Expected[], steps: readonly PlayStep[]): Expected[] {
  const after = steps.flatMap((step) => {
    if (typeof step === "function")
      throw new Error(
        "a step made from the trace: state its observation in the row, not through observedAfter",
      );
    return step.kind === "observeTime" ? [stepLine(step)!] : [];
  });
  // Each observation `lines` states stands for one of them, in order; two observations of one time are two lines.
  const stated = new Map<string, number>();
  for (const line of lines)
    if (typeof line === "string") stated.set(line, (stated.get(line) ?? 0) + 1);
  return [
    ...lines,
    ...after.filter((line) => {
      const left = stated.get(line) ?? 0;
      stated.set(line, left - 1);
      return left <= 0;
    }),
  ];
}

/**
 * A plant: `trace` with the events of the operations `from` given by the operation `to`, after its own where it comes
 * before them and before its own where it comes after; the operations between show the state, the stack and the
 * suspended action they would then show, each outcome its own.
 */
export function moved(trace: PlayTrace, from: readonly number[], to: number): PlayTrace {
  // EVIDENCE: test fixture: a trace's operations are plain data (`projectRecord`), each operation's events a list.
  const operations = JSON.parse(JSON.stringify(trace.operations)) as {
    readonly operation: OperationTrace["operation"];
    readonly outcome: PlainData;
    events: PlainData[];
    state: PlainData;
    interrupt: PlainData;
    calls: PlainData;
  }[];
  const events = from.flatMap((at) => operations[at]!.events);
  for (const at of from) operations[at]!.events = [];
  const first = Math.min(...from);
  const last = Math.max(...from);
  const after = to < first;
  operations[to]!.events = after
    ? [...operations[to]!.events, ...events]
    : [...events, ...operations[to]!.events];
  // Earlier: `to` and the operations up to the last of `from` show the state the last gave; later: the operations from
  // the first of `from` up to `to` show the state the one before them gave.
  const shown = operations[after ? last : first - 1]!;
  const span = after ? [to, last - 1] : [first, to - 1];
  for (let at = span[0]!; at <= span[1]!; at += 1) {
    const each = operations[at]!;
    each.state = shown.state;
    each.interrupt = shown.interrupt;
    each.calls = shown.calls;
  }
  return { ...trace, operations };
}

/**
 * Where `trace` of `files` does not give `expected` whole, or a store `stores` states, a message saying so; else `null`.
 * A span whose lines and columns are not its offsets' in its file throws, as does a part the table does not place.
 */
export function wrongLines(
  trace: PlayTrace,
  files: Files,
  expected: readonly Expected[],
  stores: Stores = {},
): string | null {
  return wrongRead(trace, files, expected, false) ?? wrongStores(trace, stores);
}

/**
 * Where `trace` of `files` does not give `expected` whole, each operation of several in its own slice (`linesOf`), or
 * the state `state` states (`wrongState`), a message saying so; else `null`. Throws as `wrongLines`.
 */
export function wrongTrace(
  trace: PlayTrace,
  files: Files,
  expected: readonly Expected[],
  state: State,
): string | null {
  return wrongRead(trace, files, expected, trace.operations.length > 1) ?? wrongState(trace, state);
}

/** Where `trace`'s lines are not `expected`, a message saying so; else `null`. */
function wrongRead(
  trace: PlayTrace,
  files: Files,
  expected: readonly Expected[],
  sliced: boolean,
): string | null {
  const lines = linesOf(trace, files, sliced);
  const got = lines.map(({ line }) => line);
  const wanted = expected.map((line) => (typeof line === "string" ? line : line.at(files)));
  if (JSON.stringify(got) !== JSON.stringify(wanted))
    return `${JSON.stringify(got)}, not ${JSON.stringify(wanted)}`;
  for (const [index, line] of expected.entries()) {
    if (typeof line === "string") continue;
    const { event, frames } = lines[index]!;
    if (line.file !== undefined && (line.kind === "exit" || line.kind === "warning"))
      positioned(event?.span, files[line.file], `event ${String(event?.kind)}`);
    if (line.file !== undefined && line.kind === "stack")
      for (const frame of (frames ?? []).flat())
        positioned(frame.callSiteSpan, files[line.file], "calls[]");
    const message = String(lines[index]!.event?.message);
    for (const name of line.names ?? [])
      if (!message.includes(name))
        return `${got[index]}: message ${JSON.stringify(message)} lacks ${name}`;
    // A part stands whole: no name character or `.` just before it, nor after it a name character or a `.` that one
    // follows, so `xd.contains(h)` is no `d.contains(h)` and a sentence's period ends a type.
    const whole = (part: string) =>
      new RegExp(
        `(?<![\\w.$])${part.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")}(?![\\w$]|\\.[\\w$])`,
        "u",
      );
    if (line.message !== undefined && !whole(line.message).test(message))
      return `${got[index]}: message ${JSON.stringify(message)} lacks ${line.message}`;
    // A type stands in the clause its label opens, up to a `,`, a `;` or a sentence's end, and no other type stated does.
    for (const [label, type] of line.types ?? []) {
      const at = message.indexOf(label);
      const clause =
        at === -1 ? "" : message.slice(at + label.length).split(/[,;]|\.(?![\w$])/u)[0]!;
      const others = (line.types ?? []).filter(([, other]) => other !== type);
      if (!whole(type).test(clause) || others.some(([, other]) => whole(other).test(clause)))
        return `${got[index]}: message ${JSON.stringify(message)} lacks ${type} after ${JSON.stringify(label)}`;
    }
  }
  return null;
}

/** The lines of a `say` of each of `texts`, quoted as a line shows them. */
export const says = (...texts: readonly string[]): string[] =>
  texts.map((text) => `say ${JSON.stringify(text)}`);

/** The `exit` a test appends to `file`'s source, its last four characters. */
export const closing = (file = "main.tease"): Expected => ({
  kind: "exit",
  file,
  at: (files: Files) => `exit ${files[file]!.length - 4}-${files[file]!.length}`,
});

/**
 * The rows a test compares, each once in each of `ways`. `declared` gives each row's key with its name, taken from the
 * table as declared, before any `map` or `slice`: the row itself, or its stated name. Each comparison `add`s its key.
 */
export class Compared<Key> {
  readonly #names: ReadonlyMap<Key, string>;
  readonly #ways: readonly string[];
  readonly #times = new Map<Key, Map<string, number>>();

  constructor(
    declared: readonly (readonly [key: Key, name: string])[],
    ways: readonly string[] = [""],
  ) {
    this.#names = new Map(declared);
    this.#ways = ways;
    if (this.#names.size !== declared.length) throw new Error("a declared row repeats");
  }

  add(key: Key, way = ""): void {
    const times = this.#times.get(key) ?? new Map<string, number>();
    times.set(way, (times.get(way) ?? 0) + 1);
    this.#times.set(key, times);
  }

  /** Each declared row not compared once in each way, and each row compared that is not declared; else `null`. */
  wrong(): string | null {
    const wrong: string[] = [];
    for (const [key, name] of this.#names)
      for (const way of this.#ways) {
        const times = this.#times.get(key)?.get(way) ?? 0;
        if (times !== 1)
          wrong.push(`${name}${way === "" ? "" : ` (${way})`}: compared ${times} times`);
      }
    for (const [key, times] of this.#times) {
      if (!this.#names.has(key))
        wrong.push(`a row the table does not declare: ${JSON.stringify(key)}`);
      for (const way of times.keys())
        if (!this.#ways.includes(way))
          wrong.push(`${this.#names.get(key)}: a way not declared, ${way}`);
    }
    return wrong.length === 0 ? null : wrong.join("; ");
  }
}

/** Each case of `table`, whose rows hold `lead` fields before their cases, named by the row's last lead and its `h`. */
export function declaredCases<Case extends readonly unknown[]>(
  table: readonly (readonly unknown[])[],
  lead: number,
): (readonly [Case, string])[] {
  return table.flatMap((row) => {
    // EVIDENCE: invariant: each caller's table types each row's fields after its `lead` as its `Case`.
    const cases = row.slice(lead) as Case[];
    return cases.map(
      (each) => [each, `${String(row[lead - 1])} (${JSON.stringify(each[0])})`] as const,
    );
  });
}
