import type { InstructionPlan, PlanSourceLocation } from "../../plan/model.js";
import type { Variable } from "../../plan/names.js";
import type { SessionMediaAction } from "../actions/model.js";
import type { CatchUpExecution } from "../operations/observe-time.js";
import type { ButtonRemovedEvent, PermanentButtonAction } from "../background/permanent-buttons.js";
import { leaveActivationWork } from "../operations/transfers.js";
import {
  noteRoundEnd,
  queueTimerHandler,
  type TimerAction,
  type TimerEvents,
  type TimerHooks,
} from "../operations/timer-lifecycle.js";
import { timerBlockMayRun } from "../scopes/captures.js";
import type { NativeValue } from "../native/values/native-value.js";
import type {
  ActivationRecord,
  SaveRecordLookup,
  SaveRecordNumbering,
  ScopeRecord,
} from "../snapshot/save-records.js";
import {
  type ChainFrame,
  copyActivation,
  copyScope,
  type GeneratedState,
  type RegionSlotFacts,
  runningBlock,
} from "./chain.js";

// Who started each timer, showed each button and played each media with blocks in a session of generated code
// (`README.md`, "Timers", "Permanent buttons" and "Media blocks"). A runtime snapshot keeps it in the record as scope
// numbers; a session of generated code numbers no scopes and keeps the plain state free of records, so it keeps who
// started it here, by its ID, and a save writes it into the record in the snapshot's place.

/**
 * Who started a timer, showed a button or played media with blocks: the activation it belongs to, which a transfer that
 * leaves it stops a timer or removes a button with unless it persists, for a timer `null` once retired
 * (`pruneCreators`); and the records of the variables its blocks share, one per name of its `startTimer`'s,
 * `showPermanentButton`'s or `playMedia`'s `captures`, in that order, which each block of it gets as `fr.captures`.
 */
export interface Creator {
  activation: ActivationRecord | null;
  readonly captures: readonly SharedCapture[];
  readonly callNumber?: number;
}

/** A running block can restore its creator even after the action has left the queue. */
export function creatorOf(
  frame: ChainFrame,
  facts: RegionSlotFacts,
  captures: readonly SharedCapture[],
): Creator {
  const number = facts.callNumber === undefined ? undefined : frame.slots[facts.callNumber];
  return {
    activation: frame.activation,
    captures,
    ...(typeof number === "number" ? { callNumber: number } : {}),
  };
}

function savedCaptures(creator: Creator, records: SaveRecordNumbering) {
  return {
    captures: creator.captures.map(({ record }) => records.scope(record)),
    ...(creator.callNumber === undefined ? {} : { callNumber: creator.callNumber }),
  };
}

/** A variable a block shares and the record of the scope that holds it. */
export interface SharedCapture {
  readonly variable: Variable;
  readonly record: ScopeRecord;
}

/**
 * Who started each timer that is active, has a queued block or runs its block, by timer ID, and who showed each button
 * that is shown, has a queued click or runs its block, by button ID, and who played each media with blocks that is
 * active, has a queued block or runs one, by media ID.
 */
export interface Creators {
  readonly timers: Map<number, Creator>;
  readonly buttons: Map<number, Creator>;
  readonly media: Map<number, Creator>;
}

/** A session's table before it started a timer, showed a button or played media with blocks. */
export function emptyCreators(): Creators {
  return { timers: new Map(), buttons: new Map(), media: new Map() };
}

/**
 * What a play's record keeps in a save while a block of it is outstanding, as saved, by media ID: a settled play's
 * instruction, and what a play owes (`owedCues`), each where kept (`./media-saves.ts`).
 */
export type PlayFacts = Map<number, { instruction?: unknown; owed?: unknown }>;

/**
 * The crossings of each cue of `cues` that media `mediaId` still owes, its queued entries' counts, or `null` where no
 * cue of it is queued.
 */
export function owedCues(
  cues: readonly { readonly functionId: number }[],
  mediaId: number,
  queue: GeneratedState["pendingTimerHandlers"],
): number[] | null {
  const owed = cues.map(({ functionId }) =>
    queue.reduce(
      (sum, entry) =>
        "mediaId" in entry && entry.mediaId === mediaId && entry.handlerFunctionId === functionId
          ? sum + entry.count
          : sum,
      0,
    ),
  );
  return owed.some((count) => count > 0) ? owed : null;
}

/** A timer action of a session of generated code: its record names no creator. */
type GeneratedTimer = TimerAction;

/**
 * The timer hooks of a session of generated code whose frames are `chain` (`TimerHooks`): the action a running block
 * parked is its catch-up's, a block is queued without who started it (its timer's creator stays here), a round's end
 * is noted on the running block's interruption. A release drops nothing: a `say` may roll back the state it released
 * in, so creators go by `pruneCreators` on the state an operation kept (`README.md`, "Each operation").
 */
export function creatorHooks(
  execution: Pick<CatchUpExecution<GeneratedState>, "parkedAction">,
  chain: readonly ChainFrame[],
): TimerHooks<GeneratedState, GeneratedTimer> {
  return {
    parkedAction: (state) => execution.parkedAction(state),
    released: () => undefined,
    queue: (state, action, handlerFunctionId, dueAtMs) => {
      const { timerId } = action.timer;
      queueTimerHandler(state.pendingTimerHandlers, timerId, dueAtMs, () => ({
        timerId,
        handlerFunctionId,
        dueAtMs,
        count: 1,
      }));
    },
    roundEnded: (_state, timerId, ranOutMs) => {
      const block = runningBlock(chain);
      if (block !== undefined) noteRoundEnd(block.interruption, timerId, ranOutMs);
    },
  };
}

/**
 * Drops the creator of a timer or media not active and of a button not shown, none queued or running on `chain`, and
 * retires another timer's whose activation no block may run in (ADR 0027, decision 6): a
 * block may run in `chain`'s, a queued block's creator's, a shown button's, active media's and a timer's whose block
 * may run (`timerBlockMayRun`); a button's or media's creator, which has a block, is never retired.
 */
export function pruneCreators(
  creators: Creators,
  state: Pick<GeneratedState, "backgroundActions" | "pendingTimerHandlers">,
  chain: readonly ChainFrame[],
): void {
  const { timers, buttons, media } = creators;
  if (timers.size === 0 && buttons.size === 0 && media.size === 0) return;
  const neededTimers = new Set<number>();
  const neededButtons = new Set<number>();
  const neededMedia = new Set<number>();
  const used = new Set<ActivationRecord | null | undefined>(chain.map((frame) => frame.activation));
  for (const action of state.backgroundActions)
    if (action.kind === "timer") {
      neededTimers.add(action.timer.timerId);
      if (timerBlockMayRun(action.timer)) used.add(timers.get(action.timer.timerId)?.activation);
    } else if (action.kind === "permanentButton") {
      neededButtons.add(action.button.buttonId);
      used.add(buttons.get(action.button.buttonId)?.activation);
    } else if (action.kind === "media") {
      neededMedia.add(action.media.mediaId);
      used.add(media.get(action.media.mediaId)?.activation);
    }
  for (const invocation of state.pendingTimerHandlers)
    if ("timerId" in invocation) {
      neededTimers.add(invocation.timerId);
      used.add(timers.get(invocation.timerId)?.activation);
    } else if ("buttonId" in invocation) {
      neededButtons.add(invocation.buttonId);
      used.add(buttons.get(invocation.buttonId)?.activation);
    } else {
      neededMedia.add(invocation.mediaId);
      used.add(media.get(invocation.mediaId)?.activation);
    }
  const interruption = runningBlock(chain)?.interruption;
  if (interruption !== undefined && "timerId" in interruption)
    neededTimers.add(interruption.timerId);
  if (interruption !== undefined && "buttonId" in interruption)
    neededButtons.add(interruption.buttonId);
  if (interruption !== undefined && "mediaId" in interruption)
    neededMedia.add(interruption.mediaId);
  for (const [timerId, creator] of timers)
    if (!neededTimers.has(timerId)) timers.delete(timerId);
    else if (!used.has(creator.activation)) creator.activation = null;
  for (const buttonId of buttons.keys()) if (!neededButtons.has(buttonId)) buttons.delete(buttonId);
  for (const mediaId of media.keys()) if (!neededMedia.has(mediaId)) media.delete(mediaId);
}

/**
 * The values of the activations and the shared records `creators` name, each record once, `walked` holding those an
 * earlier walker took (`chainRoots`): a block reads its creator's, so they stay while it may run.
 */
export function* creatorRoots(
  creators: Creators,
  walked = new Set<object>(),
): Generator<NativeValue, void, undefined> {
  for (const { activation, captures } of [
    ...creators.timers.values(),
    ...creators.buttons.values(),
    ...creators.media.values(),
  ])
    for (const record of [
      ...(activation === null ? [] : [activation]),
      ...captures.map((capture) => capture.record),
    ])
      if (!walked.has(record)) {
        walked.add(record);
        yield* record.bindings.values();
      }
}

/**
 * A transfer leaves the activations `left`: by `leaveActivationWork`, at `span`, the non-persistent
 * timers they started stop and the non-persistent buttons they showed go, with their queued blocks, and persistent ones
 * stay.
 */
export function leaveActivations(
  state: GeneratedState,
  creators: Creators,
  left: ReadonlySet<ActivationRecord>,
  span: PlanSourceLocation,
  events: TimerEvents & { push(event: ButtonRemovedEvent): void },
  hooks: TimerHooks<GeneratedState, GeneratedTimer>,
  chain: readonly ChainFrame[],
): void {
  const leaves = (creator: Creator | undefined): boolean =>
    creator?.activation != null && left.has(creator.activation);
  leaveActivationWork(
    state,
    {
      timer: ({ timerId }) => leaves(creators.timers.get(timerId)),
      queued: ({ timerId }) => leaves(creators.timers.get(timerId)),
      button: ({ buttonId }) => leaves(creators.buttons.get(buttonId)),
    },
    span,
    events,
    hooks,
    hooks,
  );
  pruneCreators(creators, state, chain);
}

/** An independent copy of `creators` for a fork, each record by `records`, the fork's one copy of it. */
export function copyCreators(creators: Creators, records: Map<object, object>): Creators {
  const copy = (from: Map<number, Creator>): Map<number, Creator> =>
    new Map(
      [...from].map(([id, { activation, captures, callNumber }]) => [
        id,
        {
          ...(callNumber === undefined ? {} : { callNumber }),
          activation: activation === null ? null : copyActivation(activation, records),
          captures: captures.map(({ variable, record }) => ({
            variable,
            record: copyScope(record, records),
          })),
        },
      ]),
    );
  return {
    timers: copy(creators.timers),
    buttons: copy(creators.buttons),
    media: copy(creators.media),
  };
}

/**
 * `action` as a save holds it, its creator written into its timer's record: its activation by number in `records`, or
 * `null`, and `captures`, the records its block shares by number. A timer without a creator is a defect.
 */
export function savedTimerAction(
  action: GeneratedTimer,
  creators: Creators,
  records: SaveRecordNumbering,
) {
  const { timer } = action;
  const creator = creators.timers.get(timer.timerId);
  if (creator === undefined)
    throw new Error(`The session holds timer ${timer.timerId} without its creator.`);
  return {
    ...action,
    timer: {
      timerId: timer.timerId,
      state: timer.state,
      display: timer.display,
      label: timer.label,
      repeat: timer.repeat,
      persist: timer.persist,
      handlerFunctionId: timer.handlerFunctionId,
      activation: creator.activation === null ? null : records.activation(creator.activation),
      ...savedCaptures(creator, records),
      range: timer.range,
      repeatDurationMs: timer.repeatDurationMs,
      roundDurationMs: timer.roundDurationMs,
      deadlineMs: timer.deadlineMs,
      remainingMs: timer.remainingMs,
      elapsedMs: timer.elapsedMs,
      runningSinceMs: timer.runningSinceMs,
      anchoredRounds: timer.anchoredRounds,
      overrunReported: timer.overrunReported,
    },
  };
}

/**
 * `queue` as a save holds it: each queued block with its timer's creator, as a timer's record holds it (`activation`
 * by number in `records`, `captures` likewise), a click with its button's (`savedClick`). A queued block whose timer
 * has no creator, or none to run in, is a defect.
 */
export function savedQueue(
  queue: GeneratedState["pendingTimerHandlers"],
  creators: Creators,
  records: SaveRecordNumbering,
) {
  return queue.map((invocation) => {
    if ("buttonId" in invocation) return savedClick(invocation, creators, records);
    if ("mediaId" in invocation) return savedMediaBlock(invocation, creators, records);
    const { timerId, handlerFunctionId, dueAtMs, count } = invocation;
    const creator = creators.timers.get(timerId);
    if (creator?.activation == null)
      throw new Error(`The session holds a queued block of timer ${timerId} without its creator.`);
    return {
      timerId,
      handlerFunctionId,
      activation: records.activation(creator.activation),
      ...savedCaptures(creator, records),
      dueAtMs,
      count,
    };
  });
}

/**
 * `state`'s saved timers, buttons, media with blocks and queued blocks as the writer wrote them, each creator taken out
 * into `creators` from `records`; and its settled media without what a play keeps while a block of it is outstanding,
 * which the session derives again. A block may start a timer, show a button or play media in an activation the chain
 * left, so a creator need not be one of the chain's.
 */
export function readCreators(
  captured: ReadonlyMap<number, readonly Variable[]>,
  state: Record<string, unknown>,
  records: SaveRecordLookup,
  creators: Creators,
): void {
  // EVIDENCE: the checksum: the writer's lists of records and blocks.
  const background = state.backgroundActions as readonly Record<string, unknown>[];
  state.backgroundActions = background.map((action) => {
    const key =
      action.kind === "timer" ? "timer" : action.kind === "permanentButton" ? "button" : "media";
    // EVIDENCE: the checksum: an action's record under its kind's key, absent for a media action without blocks.
    const record = action[key] as Record<string, unknown> | undefined;
    if (record === undefined || !Object.hasOwn(record, "activation")) return action;
    const { activation, captures, callNumber, cuesOwed: _owed, ...core } = record;
    const handler = key === "media" ? mediaHandler(record) : record.handlerFunctionId;
    const creator = {
      ...(typeof callNumber === "number" ? { callNumber } : {}),
      activation: activation === null ? null : records.activation(activation),
      captures: readCaptures(captures, handlerVariables(captured, handler), records),
    };
    // EVIDENCE: the checksum: a timer's, a button's and a media's record holds its ID.
    tableOf(creators, key).set(record[`${key}Id`] as number, creator);
    return { ...action, [key]: core };
  });
  // EVIDENCE: the checksum: as above.
  state.settledMedia = (state.settledMedia as readonly Record<string, unknown>[]).map(
    ({ owningInstruction: _instruction, cuesOwed: _owed, ...core }) => core,
  );
  // EVIDENCE: the checksum: as above.
  const queue = state.pendingTimerHandlers as readonly Record<string, unknown>[];
  state.pendingTimerHandlers = queue.map((invocation) => {
    const { activation, captures, callNumber, ...core } = invocation;
    const key = Object.hasOwn(invocation, "buttonId")
      ? "button"
      : Object.hasOwn(invocation, "mediaId")
        ? "media"
        : "timer";
    // EVIDENCE: the checksum: a queued block names its timer's, button's or media's ID.
    tableOf(creators, key).set(invocation[`${key}Id`] as number, {
      ...(typeof callNumber === "number" ? { callNumber } : {}),
      activation: records.activation(activation),
      captures: readCaptures(
        captures,
        handlerVariables(captured, invocation.handlerFunctionId),
        records,
      ),
    });
    return core;
  });
}

/** The table of `creators` for a timer, a button or media. */
function tableOf(creators: Creators, key: "timer" | "button" | "media"): Map<number, Creator> {
  return key === "timer" ? creators.timers : key === "button" ? creators.buttons : creators.media;
}

/** The block a media record's shared records are of: its finish block's, else its first cue's. */
function mediaHandler(media: Record<string, unknown>): number {
  // EVIDENCE: the checksum: media with blocks has its finish block or a cue.
  return (
    (media.finishFunctionId as number | null) ??
    (media.cues as readonly { readonly functionId: number }[])[0]!.functionId
  );
}

/** The records a block's creator names for the variables it shares, one per variable, in the plan's order. */
export function readCaptures(
  value: unknown,
  variables: readonly Variable[],
  records: SaveRecordLookup,
): readonly SharedCapture[] {
  // EVIDENCE: the checksum: the writer's list of record numbers, one per variable.
  return (value as readonly number[]).map((number, index) => ({
    variable: variables[index]!,
    record: records.scope(number),
  }));
}

/** The variables the block of plan function `functionId` shares, none for no block. */
function handlerVariables(
  captured: ReadonlyMap<number, readonly Variable[]>,
  functionId: unknown,
): readonly Variable[] {
  return (typeof functionId === "number" ? captured.get(functionId) : undefined) ?? [];
}

// A shown button's and a queued click's record in a save: a snapshot's, who showed the button written in the place of
// its `rootScopeId` and `captures` (`README.md`, "A save").
/** A click in the queue of a session of generated code. */
type Click = { readonly buttonId: number; readonly handlerFunctionId: number } & {
  readonly dueAtMs: number;
  count: number;
};

/**
 * `action` as a save holds it, its creator written into its button's record: its activation by number in `records`,
 * and `captures`, the records its block shares by number. A button without a creator is a defect.
 */
export function savedButtonAction(
  action: PermanentButtonAction,
  creators: Creators,
  records: SaveRecordNumbering,
) {
  const { button } = action;
  const creator = creators.buttons.get(button.buttonId);
  if (creator?.activation == null)
    throw new Error(`The session holds button ${button.buttonId} without its creator.`);
  return {
    ...action,
    button: {
      buttonId: button.buttonId,
      text: button.text,
      persist: button.persist,
      handlerFunctionId: button.handlerFunctionId,
      activation: records.activation(creator.activation),
      ...savedCaptures(creator, records),
    },
  };
}

/** `click` as a save holds it, with its button's creator, as its button's record holds it. */
function savedClick(click: Click, creators: Creators, records: SaveRecordNumbering) {
  const creator = creators.buttons.get(click.buttonId);
  if (creator?.activation == null)
    throw new Error(`The session holds a click of button ${click.buttonId} without its creator.`);
  return {
    buttonId: click.buttonId,
    handlerFunctionId: click.handlerFunctionId,
    activation: records.activation(creator.activation),
    ...savedCaptures(creator, records),
    dueAtMs: click.dueAtMs,
    count: click.count,
  };
}

/** `buttonShows`' index of each plan, built at its first read. */
const BUTTON_SHOWS = new WeakMap<InstructionPlan, ReadonlyMap<number, number>>();

/** `blockStarts`' index of each plan, built at its first read. */
const BLOCK_STARTS = new WeakMap<InstructionPlan, ReadonlyMap<number, number>>();

/** Each timer block's `startTimer` instruction index by the block's plan function ID, which the plan makes the only one. */
export function blockStarts(plan: InstructionPlan): ReadonlyMap<number, number> {
  const known = BLOCK_STARTS.get(plan);
  if (known !== undefined) return known;
  const starts = new Map<number, number>();
  plan.instructions.forEach((instruction, index) => {
    if (instruction.kind === "startTimer" && instruction.handlerFunctionId !== null)
      starts.set(instruction.handlerFunctionId, index);
  });
  BLOCK_STARTS.set(plan, starts);
  return starts;
}

/** Each button block's `showPermanentButton` instruction index by the block's plan function ID. */
export function buttonShows(plan: InstructionPlan): ReadonlyMap<number, number> {
  const known = BUTTON_SHOWS.get(plan);
  if (known !== undefined) return known;
  const shows = new Map<number, number>();
  plan.instructions.forEach((instruction, index) => {
    if (instruction.kind === "showPermanentButton") shows.set(instruction.handlerFunctionId, index);
  });
  BUTTON_SHOWS.set(plan, shows);
  return shows;
}

// Background media with blocks and its queued blocks in a save: a snapshot's, who played it written in the place of
// its `handlerRootScopeId` and `captures`, right after its ID (`README.md`, "A save").

/**
 * `action` as a save holds it: media with blocks with its creator after its ID, its activation and the records its
 * blocks share by number in `records`, then what it owes (`owedCues`) where a cue of it is queued in `queue`; media
 * without blocks as it is. Media with blocks without a creator is a defect.
 */
export function savedMediaAction(
  action: SessionMediaAction,
  creators: Creators,
  records: SaveRecordNumbering,
  queue: GeneratedState["pendingTimerHandlers"],
) {
  const { media } = action;
  if (media.cues.length === 0 && media.finishFunctionId === null) return action;
  const creator = creators.media.get(media.mediaId);
  if (creator?.activation == null)
    throw new Error(`The session holds media ${media.mediaId} with blocks without its creator.`);
  const { mediaId, ...rest } = media;
  const owed = owedCues(media.cues, mediaId, queue);
  return {
    ...action,
    media: {
      mediaId,
      activation: records.activation(creator.activation),
      ...savedCaptures(creator, records),
      ...(owed === null ? {} : { cuesOwed: owed }),
      ...rest,
    },
  };
}

/** A queued block of media in the queue of a session of generated code. */
type MediaBlock = { readonly mediaId: number; readonly handlerFunctionId: number } & {
  readonly dueAtMs: number;
  count: number;
};

/** `block` as a save holds it, with its media's creator, as the media's record holds it. */
function savedMediaBlock(block: MediaBlock, creators: Creators, records: SaveRecordNumbering) {
  const creator = creators.media.get(block.mediaId);
  if (creator?.activation == null)
    throw new Error(
      `The session holds a queued block of media ${block.mediaId} without its creator.`,
    );
  return {
    mediaId: block.mediaId,
    handlerFunctionId: block.handlerFunctionId,
    activation: records.activation(creator.activation),
    ...savedCaptures(creator, records),
    dueAtMs: block.dueAtMs,
    count: block.count,
  };
}

/** `mediaPlays`' index of each plan, built at its first read. */
const MEDIA_PLAYS = new WeakMap<InstructionPlan, ReadonlyMap<number, number>>();

/** Each media cue's and finish block's `playMedia` instruction index by the block's plan function ID. */
export function mediaPlays(plan: InstructionPlan): ReadonlyMap<number, number> {
  const known = MEDIA_PLAYS.get(plan);
  if (known !== undefined) return known;
  const plays = new Map<number, number>();
  plan.instructions.forEach((instruction, index) => {
    if (instruction.kind !== "playMedia") return;
    for (const cue of instruction.cues) plays.set(cue.functionId, index);
    if (instruction.finishFunctionId !== null) plays.set(instruction.finishFunctionId, index);
  });
  MEDIA_PLAYS.set(plan, plays);
  return plays;
}
