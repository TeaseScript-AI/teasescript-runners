import type { EntryTrace } from "./trace-hooks.js";
import {
  beforePlace,
  byFrame,
  completedCallPlace,
  instructionOfPlace,
  type ResumePlace,
} from "../../plan/instruction-places.js";
import { copySpan } from "../../plan/source-location.js";
import type { PlanDestination } from "../../plan/model.js";
import { CALL, type CallRequest, type ChainCalls, VOID } from "../entries/await.js";
import { YIELD } from "../entries/yield.js";
import { EXIT, type SessionState } from "../entries/library.js";
import { GOTO } from "../entries/transfers.js";
import { RuntimeFault } from "../errors.js";
import type { PendingReference } from "../native/operations/prepared-references.js";
import type { NativeSpeaker } from "../native/operations/speakers.js";
import { copyNativeValue } from "../native/values/copy.js";
import { failSession } from "../operations/session-end.js";
import { NativeSet } from "../native/values/native-set.js";
import {
  NativeDict,
  type NativeLeaf,
  NativeObject,
  type NativeValue,
} from "../native/values/native-value.js";
import { entryMediaHooks } from "../entries/media.js";
import {
  type CatchUpExecution,
  catchUpThrough,
  settleDueMedia,
  timedSettlement,
} from "../operations/observe-time.js";
import {
  type AwaitPlace,
  frameRegion,
  type GeneratedBuild,
  type Region,
  regionFacts,
  regionRecordSlot,
} from "./build.js";
import type { OtherDueWork } from "../operations/timed-work.js";
import type { CompletionSink } from "../operations/catch-up-state.js";
import {
  type ChainFrame,
  callKindOf,
  type GeneratedState,
  type PlaceOwner,
  heldReferences,
  innermostBlock,
  parkedActions,
  rootFrame,
  runningBlocks,
  type SlotValue,
} from "./chain.js";
import { tablePlace } from "./places.js";
import {
  blockStartsAt,
  nextBlock,
  noteBlockGone,
  releaseParkedMedia,
  returnFromChainBlock,
  startChainBlock,
} from "./blocks.js";
import { type Creators, pruneCreators } from "./creators.js";
import { coreClick, shownPermanentButton } from "../background/permanent-buttons.js";
import { type ActivationRecord, createScopeRecord } from "../snapshot/save-records.js";
import type { SessionStops } from "./stepping.js";
import { timeOutWaiting } from "./waiting-kinds.js";

// The driver: it owns the chain and runs one region function at a time, so between frames no generated code is on the
// JavaScript stack.

/** A session of generated code's catch-up answers, with its media waits' owner and release. */
export type GeneratedExecution = CatchUpExecution<GeneratedState> & {
  readonly mediaWaits: SessionState<GeneratedState>["mediaWaits"];
};

/**
 * The delay family's answers and dispatch in a session of generated code whose frames are `chain`: a settlement moves
 * no position, a record's span is its await's instruction's, the owner is the await's place, and a block runs while its
 * frame is on the chain. Of other due work, it times out an interaction with the session's `speakers`, settles a
 * timer's due round by `settleTimer` and settles media's events.
 */
export function generatedExecution(
  build: Pick<GeneratedBuild<unknown>, "awaits" | "plan" | "higherBlocks">,
  speakers: readonly NativeSpeaker[],
  chain: readonly ChainFrame[],
  trace: () => EntryTrace | null,
  settleTimer: (
    due: Extract<OtherDueWork<PlaceOwner>, { readonly kind: "timer" }>,
    current: GeneratedState,
    events: CompletionSink<PlaceOwner>,
  ) => void,
): GeneratedExecution {
  const { awaits } = build;
  const awaitAt = (place: ResumePlace): AwaitPlace => {
    const known = awaits.get(place);
    if (known === undefined) throw new Error(`The place ${place} is no await of the plan.`);
    return known;
  };
  const execution: GeneratedExecution = {
    mediaWaits: {
      waitOwner: (action) => ({ place: action.place }),
      releaseParked: releaseParkedMedia(chain),
    },
    continueAfter: () => undefined,
    spanOf: (record) => copySpan(awaitAt(record.place).span),
    cloneSettlement: (settlement) =>
      timedSettlement(
        settlement,
        settlement.actionKind,
        { place: settlement.place },
        settlement.completionEventSequence,
        settlement.completedAtMs,
      ),
    settlementOwner: (action) => ({ place: action.place }),
    nextBlock: (state) => nextBlock(state, chain, build),
    parkedActions: () => parkedActions(chain),
    requestOwner: (_state, resume) => {
      awaitAt(resume);
      return { place: resume };
    },
    settleOtherWork: (due, current, events) => {
      if (due.kind === "interaction")
        timeOutWaiting(due, current, events, {
          awaits,
          parked: parkedActions(chain),
          speakers,
          trace: trace(),
        });
      else if (due.kind === "timer") settleTimer(due, current, events);
      else settleDueMedia(build.plan, current, due, events, media);
    },
    queueClick: (current, buttonId, dueAtMs) =>
      current.pendingTimerHandlers.push(
        coreClick(shownPermanentButton(current, buttonId)!.button, dueAtMs),
      ),
  };
  const media = entryMediaHooks({ execution, mediaWaits: execution.mediaWaits });
  return execution;
}

/**
 * What the driver runs: the session's state, its chain and the call `rt.call` hands it, the build's regions and calls,
 * its program's region functions, its catch-up, whose answers are the state's `execution`, and who started its timers.
 */
export interface DrivenSession {
  readonly state: SessionState<GeneratedState>;
  readonly flow: FlowBreaks;
  readonly execution: CatchUpExecution<GeneratedState>;
  readonly chain: ChainFrame[];
  readonly calls: ChainCalls;
  readonly build: Pick<
    GeneratedBuild<unknown>,
    | "plan"
    | "main"
    | "roots"
    | "functions"
    | "blocks"
    | "calls"
    | "paths"
    | "rows"
    | "awaits"
    | "reentries"
    | "unstoredHandles"
  >;
  readonly files: readonly Region[];
  readonly functions: Readonly<Record<number, Region>>;
  readonly blocks: Readonly<Record<number, Region>>;
  readonly creators: Creators;
  readonly stops: SessionStops | null;
  /** The author units of a debug build while the operation's control may pause (#3027, step 6); else `null`. */
  readonly units: DriverUnits | null;
}

/**
 * How often the session's flow broke: at a `goto`, at an `end` that abandoned a block, at the return of a block that
 * asked, and at a question of another statement than the last one's, each call of a function being one of its own. Two
 * breaks count twice, also with no event between them. No save holds it: a restored session counts from 0 again, and a
 * block already running at the restore counts as having asked.
 */
export interface FlowBreaks {
  count: number;
  /** Per running block, outermost first, whether it asked a question; of a restored one it is not known, so it did. */
  asked: boolean[];
  /** The last question, or `null` before the first and where a restore does not know it. */
  question: LastQuestion | null;
}

/** A question and the place each frame of the chain had at it, which tell its statement. */
interface LastQuestion {
  readonly actionId: number;
  readonly places: readonly ChainFrame["place"][];
}

/** The question that a session with `foregroundAction` waits at on `chain`, or `null`. */
export function waitingQuestion(
  { foregroundAction }: Pick<GeneratedState, "foregroundAction">,
  chain: readonly ChainFrame[],
): LastQuestion | null {
  return foregroundAction?.kind === "interaction"
    ? { actionId: foregroundAction.actionId, places: chain.map(({ place }) => place) }
    : null;
}

/** Counts the question the session waits at, if any, unless it is the last one still or its statement asks again. */
function countQuestion({ flow, state, chain }: DrivenSession): void {
  const next = waitingQuestion(state.snapshot, chain);
  const last = flow.question;
  if (next === null || next.actionId === last?.actionId) return;
  if (
    last !== null &&
    (last.places.length !== next.places.length ||
      last.places.some((place, index) => place !== next.places[index]))
  )
    flow.count += 1;
  flow.question = next;
  const blocks = runningBlocks(chain).length;
  if (blocks > 0) flow.asked[blocks - 1] = true;
}

/** What the driver does for a session's author units around each region entry. */
export interface DriverUnits {
  /** Before the region runs `frame`: the unit of the stop or unit row it stands at begins, if its instruction starts one. */
  enter(frame: ChainFrame): void;
  /** After the region handed over: the unit that runs ends. */
  leave(): void;
  /** The region threw `error`: whether it was a draw that paused in a unit, which is then undone and pending. */
  pause(error: unknown): boolean;
}

/**
 * Drives the session to its next stop, a turn at a time: what a turn takes and what each region result does to the
 * chain is the chain README's "The driver" (`./README.md`). No region runs inside another.
 */
export function drive(session: DrivenSession): void {
  const { state, chain } = session;
  const references = state.references;
  // The handles the frames below the top hold: the registry's first ones, each frame's in chain order.
  let below = chain.length === 0 ? 0 : references.length - heldCount(session, chain.at(-1)!);
  for (;;) {
    const snapshot = state.snapshot;
    if (snapshot.status === "halted" || snapshot.status === "failed") return;
    if (chain.length === 0) {
      const main = session.build.roots[0]!;
      chain.push(rootFrame(0, main.entry, main.slots, session.build.main.start));
      snapshot.status = "running";
      continue;
    }
    // A round that pauses here leaves the session waiting with no block to start, so the command ends below.
    if (snapshot.status === "waiting")
      catchUpThrough(
        snapshot,
        state.events,
        null,
        session.execution,
        session.stops?.pausedCommand() ?? "run",
        () => session.stops?.committedBefore === true || state.events.length > 0,
      );
    // Step to event's command ends here once it committed an event, before a block may start (#4388).
    if (session.stops?.endsTurn(chain.at(-1)!) === true) return;
    // Every turn is an instruction boundary where a queued block may start: after catch-up, at a
    // callee's entry, at a completed call, after a goto, a block's return or `rt.due`'s or a release's yield.
    const queued = session.execution.nextBlock(snapshot);
    if (queued !== null && blockStartsAt(session.build, queued, chain.at(-1)!)) {
      // The frame below keeps its handles, as a caller does.
      below += heldCount(session, chain.at(-1)!);
      startChainBlock(
        snapshot,
        queued,
        chain,
        session.build,
        session.creators,
        session.state.trace,
      );
      session.stops?.bind([chain.at(-1)!]);
      continue;
    }
    if (snapshot.status === "waiting") return;
    const frame = chain.at(-1)!;
    let result: ReturnType<Region>;
    try {
      const region =
        frame.kind === "root"
          ? session.files[frame.activation.file]
          : frame.kind === "function"
            ? session.functions[frame.functionId]
            : session.blocks[frame.functionId];
      if (region === undefined) throw new Error("The program gives no region for a frame.");
      // The places the region's entries name are held to its own (`here`), while it runs and only then.
      session.calls.region = frameRegion(frame);
      session.units?.enter(frame);
      result = region(frame);
      session.calls.region = 0;
      session.units?.leave();
    } catch (error) {
      session.calls.region = 0;
      session.calls.request = null;
      if (session.stops !== null) {
        session.stops.asked = null;
        session.stops.askedRow = null;
        session.stops.askedUnit = null;
        session.stops.taken = null;
        session.stops.passing = false;
      }
      // A draw that paused in an author's unit stops the command at the unit's stop or row; resuming finishes it.
      if (session.units?.pause(error) === true) return;
      if (!(error instanceof RuntimeFault)) throw error;
      if (error.place === null)
        throw new Error(
          `A fault (${error.code}) without a place of the build is an internal error.`,
          { cause: error },
        );
      const path = tablePlace(session.build.paths, error.place);
      failSession(
        snapshot,
        error.toInfo(),
        path,
        state.events,
        state.execution.parkedActions(snapshot),
      );
      snapshot.contextualSpeaker = null;
      // A failed session runs nothing: its frames keep their handles as data, and the session holds none.
      references.length = 0;
      continue;
    }
    // A call `rt.call` handed over belongs to this turn's `rt.CALL`, a transfer `rt.gotoFile` recorded to its `rt.GOTO`,
    // and to nothing else.
    const request = session.calls.request;
    session.calls.request = null;
    // A statement stop and an event hold are the session's own tokens, returned by the region `stop` or `hold` took
    // it for, after its `ask` or `event` said so.
    const stops = session.stops;
    const stopped = stops !== null && result === stops.token;
    const held = stops !== null && result === stops.holdToken;
    if (stops !== null) {
      if (stops.asked !== null)
        throw new Error(
          `A region at place ${frame.place} was asked to stop at mark ${stops.asked} and did not.`,
        );
      if (stops.askedRow !== null)
        throw new Error(
          `A region at place ${frame.place} was asked to hold at event row ${stops.askedRow} and did not.`,
        );
      if (stops.askedUnit !== null)
        throw new Error(
          `A region at place ${frame.place} was asked to stand at unit row ${stops.askedUnit} and did not.`,
        );
      if ((stopped || held) && (stops.taken?.frame !== frame || stops.taken.token !== result))
        throw new Error(
          `A region at place ${frame.place} returned a statement stop or an event hold it did not take.`,
        );
      if (!stopped && !held && stops.taken !== null)
        throw new Error(
          `A region at place ${frame.place} took a statement stop or an event hold and returned another result.`,
        );
    }
    // Before any frame changes, the registry checks of the chain README's table in "The driver" (`./README.md`).
    const returning =
      !stopped && !held && frame.kind === "function" && (result === VOID || isValue(result));
    const blockReturning = frame.kind === "block" && result === VOID;
    const own =
      result === YIELD || result === CALL || stopped || held
        ? handedOver(session, frame, below)
        : 0;
    if (
      result !== EXIT &&
      result !== GOTO &&
      !returning &&
      !blockReturning &&
      references.length !== below + own
    )
      throw new Error(
        `A region handed over to the driver at place ${frame.place} with the registry holding ${references.length} handles, expected ${below + own}.`,
      );
    if ((result === GOTO || returning || blockReturning) && references.length < below)
      throw new Error(
        `A region left the driver at place ${frame.place} with the registry holding fewer handles than the frames below hold.`,
      );
    const call = request !== null && "args" in request ? request : null;
    const fileCall = request !== null && "callFile" in request ? request : null;
    const transfer =
      request !== null && ("goto" in request || "end" in request || "label" in request)
        ? request
        : null;
    if ((call !== null || fileCall !== null) && result !== CALL)
      throw new Error(`A region at place ${frame.place} called without returning rt.CALL.`);
    if (transfer !== null && result !== GOTO)
      throw new Error(`A region at place ${frame.place} transferred without returning rt.GOTO.`);
    if (stopped) {
      // Nothing can start a block between a boundary's `rt.due` and the mark after it, so a stop is taken running.
      if (
        state.snapshot.status !== "running" ||
        session.execution.nextBlock(state.snapshot) !== null
      )
        throw new Error(
          `A region stopped at place ${frame.place} with the session ${state.snapshot.status}, or where a block may start.`,
        );
      stops.taken = null;
      // A stop only for an author unit: the frame stands at its mark or unit row, and the command goes on from there.
      if (stops.passing) {
        stops.passing = false;
        continue;
      }
      return;
    } else if (held) {
      // A block may start at a hold: the release starts it before the frame goes on.
      if (state.snapshot.status !== "running")
        throw new Error(
          `A region held at place ${frame.place} with the session ${state.snapshot.status}.`,
        );
      stops.taken = null;
      return;
    } else if (result === YIELD) {
      // `rt.due` or `rt.releaseHandoff` answered that a block may start, and nothing ran since.
      if (
        state.snapshot.status !== "waiting" &&
        session.execution.nextBlock(state.snapshot) === null
      )
        throw new Error(`A region yielded at place ${frame.place} with nothing to wait on.`);
      countQuestion(session);
    } else if (result === CALL) {
      if (fileCall !== null) pushFile(session, frame, fileCall.callFile);
      else push(session, frame, call);
      below += own;
    } else if (result === GOTO) {
      if (transfer === null)
        throw new Error(
          `A region returned rt.GOTO at place ${frame.place} with no transfer recorded.`,
        );
      // The registry's last handles go: those the frames from the continued label root, if any, else the innermost root,
      // through the frame below the top hold, plus everything the top holds. A label's goto from a root below the
      // innermost one also removes the called files above it.
      const continued = "label" in transfer ? continuedRoot(chain, frame.activation) : -1;
      const root =
        continued >= 0 ? continued : chain.findLastIndex((candidate) => candidate.kind === "root");
      let removed = 0;
      for (let index = root; index < chain.length - 1; index += 1)
        removed += heldCount(session, chain[index]!);
      const block = innermostBlock(chain);
      const staying = runningBlocks(chain.slice(0, root)).length;
      const abandons = staying < runningBlocks(chain).length;
      session.flow.asked.splice(staying);
      if (abandons || !("end" in transfer)) session.flow.count += 1;
      if ("goto" in transfer) replaceInnermostRoot(session, transfer.goto);
      else if ("label" in transfer) resetToLabel(session, frame.activation, transfer.label);
      else endActivation(session);
      if (block !== undefined && !chain.includes(block))
        noteBlockGone(chain, block, state.snapshot.currentSessionTimeMs);
      pruneCreators(session.creators, state.snapshot, chain);
      references.length = below - removed;
      // A goto's fresh root and a label's reset one hold none; at an end the caller holds its own, saved at its call.
      below = references.length - ("end" in transfer ? heldCount(session, chain.at(-1)!) : 0);
      // Step to event holds at the installed destination where the transfer's own cleanup committed an event (#4476).
      if (stops?.transferHold(chain.at(-1)!, transfer) === true) return;
    } else if (result === EXIT && state.snapshot.status === "halted") {
      // The bottom root keeps its activation record and the place it last saved; its slots, every other frame and every
      // handle go.
      chain.splice(1);
      chain[0]!.slots.fill(undefined);
      // A block that ran `exit` went with its frame: nothing needs its timer's creator any more.
      pruneCreators(session.creators, state.snapshot, chain);
      references.length = 0;
      below = 0;
      // After `exit`, the scene time continues to the observed time.
      catchUpThrough(state.snapshot, state.events, null, session.execution);
    } else if (returning) {
      // The registry's handles above the frames below go with the returning frame, held in a slot or not.
      references.splice(below);
      complete(session, isValue(result) ? copyNativeValue(result) : null);
      below -= heldCount(session, chain.at(-1)!);
    } else if (blockReturning) {
      // As at a function's return, the block's handles go with it.
      references.splice(below);
      const [asked = false] = session.flow.asked.splice(runningBlocks(chain).length - 1);
      if (asked) session.flow.count += 1;
      if (!returnFromChainBlock(state, chain, session.build, session.creators)) {
        references.length = 0;
        continue;
      }
      countQuestion(session);
      below -= heldCount(session, chain.at(-1)!);
    } else
      throw new Error(
        `A ${frame.kind} region returned at place ${frame.place} what the waiting form does not return.`,
      );
  }
}

/**
 * How many handles `frame`, which saved itself at its place, holds in its set reference slots: S of the chain README's
 * table in "The driver", which throws; the caller checks E.
 */
function handedOver(session: DrivenSession, frame: ChainFrame, below: number): number {
  const references = session.state.references;
  const registered = new Set(references.slice(below));
  let own = 0;
  for (const index of regionFacts(session.build, frame).references.keys()) {
    const slot = frame.slots[index];
    if (slot === undefined) continue;
    // EVIDENCE: invariant: the region's slot list makes this slot a prepared reference's.
    const reference = slot as PendingReference;
    if (!registered.delete(reference) || reference.preparing !== null)
      throw new Error(
        `A region saved at place ${frame.place} slot ${index} holding no handle of the registry's after the first as many as the frames below hold whose path has ended, or one an earlier reference slot holds.`,
      );
    own += 1;
  }
  return own;
}

/** How many handles `frame` holds in its slots. */
function heldCount(session: DrivenSession, frame: ChainFrame): number {
  let count = 0;
  for (const _ of heldReferences(frame, regionFacts(session.build, frame))) count += 1;
  return count;
}

/** The kinds of a native value's frozen canonical record (`NativeLeaf`), each once. */
const LEAF_KINDS: Readonly<Record<NativeLeaf["kind"], true>> = {
  range: true,
  duration: true,
  calendarDuration: true,
  angle: true,
  date: true,
  time: true,
  datetime: true,
  absoluteDateTime: true,
  timerHandle: true,
  mediaHandle: true,
  permanentButtonHandle: true,
  messageHandle: true,
  cameraView: true,
  speakerReference: true,
  script: true,
  regex: true,
};

/**
 * Whether a region's result is a returned value, by the native value kinds at its top (`NativeValue`): text, a number,
 * `true`, `false`, `null`, a list, an object, a dict, a set, or a frozen record of a leaf kind. Its contents are not
 * walked. A sentinel, `undefined` and anything else are not values.
 */
function isValue(result: ReturnType<Region>): result is NativeValue {
  if (result === null) return true;
  switch (typeof result) {
    case "string":
    case "number":
    case "boolean":
      return true;
    case "object":
      if (
        Array.isArray(result) ||
        result instanceof NativeObject ||
        result instanceof NativeDict ||
        result instanceof NativeSet
      )
        return true;
      return (
        Object.isFrozen(result) &&
        "kind" in result &&
        typeof result.kind === "string" &&
        Object.hasOwn(LEAF_KINDS, result.kind)
      );
    default:
      return false;
  }
}

/**
 * A `goto` of a file from the top frame: the highest root frame and every frame above it go, their slots, loops and
 * calls with them, a block with its parked action unsettled, and a fresh root frame of the destination
 * stands in its position at the file's entry place, with a record of its own; a file call below it still returns.
 */
function replaceInnermostRoot(session: DrivenSession, destination: PlanDestination): void {
  const { chain } = session;
  const root = chain.findLastIndex((candidate) => candidate.kind === "root");
  const region = session.build.roots[destination.file];
  if (region === undefined || region.entry !== beforePlace(destination.target))
    throw new Error(
      `A goto names no file's entry: file ${destination.file}, instruction ${destination.target}.`,
    );
  chain.splice(root);
  chain.push(rootFrame(destination.file, region.entry, region.slots));
}

/**
 * A `goto` of the label at instruction `label` that continues `activation`, the top frame's: its root frame,
 * its record kept, has every slot unset and stands at the label's place `2i`, every frame above it gone; a block's
 * creator the chain left comes back in a root frame so placed in place of the innermost root frame and every frame
 * above it. No label of the activation's file is a defect.
 */
function resetToLabel(session: DrivenSession, activation: ActivationRecord, label: number): void {
  const { chain } = session;
  const { file } = activation;
  const place = beforePlace(label);
  const row = session.build.rows.places
    .get(place)
    ?.find((candidate) => candidate.role === "label" && candidate.region.kind === "root");
  if (row?.region.kind !== "root" || row.region.file !== file)
    throw new Error(`A goto names no label of its file: file ${file}, instruction ${label}.`);
  const root = continuedRoot(chain, activation);
  if (root >= 0) {
    chain.splice(root + 1);
    chain[root]!.slots.fill(undefined);
    chain[root]!.place = place;
  } else {
    chain.splice(chain.findLastIndex((candidate) => candidate.kind === "root"));
    const { slots } = session.build.roots[file]!;
    chain.push({
      kind: "root",
      place,
      slots: new Array<SlotValue>(slots.size).fill(undefined),
      activation,
    });
  }
}

/** The index of the root frame of `activation` on `chain`, or `-1` where the chain left it. */
function continuedRoot(chain: readonly ChainFrame[], activation: ActivationRecord): number {
  return chain.findIndex((frame) => frame.kind === "root" && frame.activation === activation);
}

/**
 * The end of the innermost activation, a called file's, from the top frame: its root frame and every frame
 * above it go, their slots, loops and calls with them, and its caller, standing at the file call's place `2i`, moves
 * to the completed-call place `2(i + 1)`. A block above it goes too, its parked action unsettled, as at a goto; an
 * activation no file call waits for is a defect.
 */
function endActivation(session: DrivenSession): void {
  const { chain } = session;
  const root = chain.findLastIndex((candidate) => candidate.kind === "root");
  if (root === 0) throw new Error("An end ran in the activation at the chain's bottom.");
  chain.splice(root);
  const caller = chain.at(-1)!;
  // Nothing is written to a slot: a file call has no result.
  caller.place = completedCallPlace(fileCallAt(session, caller.place));
}

/**
 * Puts a fresh root frame of `destination`, the file `rt.callFile` named, above `caller`, which stands at the file
 * call's place `2i`: at the file's entry place, with a record of its own, every slot unset.
 */
function pushFile(session: DrivenSession, caller: ChainFrame, destination: PlanDestination): void {
  fileCallAt(session, caller.place);
  const region = session.build.roots[destination.file];
  if (region === undefined || region.entry !== beforePlace(destination.target))
    throw new Error(
      `A call names no file's entry: file ${destination.file}, instruction ${destination.target}.`,
    );
  session.chain.push(rootFrame(destination.file, region.entry, region.slots));
}

/** `place` as the file `call`'s place `2i` it is, else throws. */
function fileCallAt(session: DrivenSession, place: ChainFrame["place"]): ResumePlace {
  const index = instructionOfPlace(place);
  const instruction = session.build.plan.instructions[index];
  if (place % 2 !== 0 || instruction?.kind !== "transfer" || instruction.mode !== "call")
    throw new Error(`The frame below a called file stands at place ${place}, no file call's.`);
  return beforePlace(index);
}

/**
 * Pushes the callee of `rt.call`'s call, `caller` at its call place, whose row (`callSlots`) gives the callee and the
 * parameters it supplies: the driver's defects no request or no such row, and an argument count not theirs. A fresh
 * call's function frame at its `FunctionRegion` entry, with the caller's activation record, its region record opened,
 * its supplied arguments, as given, in their parameters' slots or fields.
 */
function push(session: DrivenSession, caller: ChainFrame, request: CallRequest | null): void {
  const call = byFrame(session.build.calls).get(caller.place);
  if (request === null || call === undefined)
    throw new Error(`A region returned rt.CALL at place ${caller.place}, no call of the plan.`);
  if (call.supplied.length !== request.args.length)
    throw new Error(
      `The call at place ${caller.place} gives ${request.args.length} arguments for ${call.supplied.length} supplied parameters.`,
    );
  const callee = session.build.functions.get(call.functionId)!;
  // Every slot but a supplied parameter's, the region record's and the call's kind's is unset, an omitted parameter's
  // too: the callee's own code binds its default.
  const slots = new Array<SlotValue>(callee.slots.size).fill(undefined);
  if (callee.slots.callKind !== null) {
    const { callKind } = call;
    const own = callKindOf(caller, regionFacts(session.build, caller));
    slots[callee.slots.callKind] =
      typeof callKind === "number" ? callKind : own === undefined ? undefined : callKind?.[own];
  }
  const recordSlot = regionRecordSlot(callee.slots);
  const record = recordSlot === null ? null : createScopeRecord();
  if (recordSlot !== null) slots[recordSlot] = record!;
  const { parameters } = session.build.plan.functions[call.functionId - 1]!;
  for (let index = 0; index < call.supplied.length; index += 1) {
    const slot = callee.parameters[call.supplied[index]!];
    if (slot === undefined || (slot === null && record === null))
      throw new Error(
        `The call at place ${caller.place} supplies a parameter its callee has no place for.`,
      );
    if (slot === null)
      record!.bindings.set(parameters[call.supplied[index]!]!.name, request.args[index]!);
    else slots[slot] = request.args[index];
  }
  session.chain.push({
    kind: "function",
    functionId: call.functionId,
    place: callee.entry,
    slots,
    // For a file-local function, which only its own file can call, that is its file's record, where it reads and
    // writes its file's top-level variables.
    activation: caller.activation,
  });
  session.stops?.bind([session.chain.at(-1)!]);
  // The arguments' records, once the callee's frame stands (#3027 step 7).
  session.state.trace?.called(instructionOfPlace(caller.place), request.args);
}

/**
 * Completes the call of the top frame with `value`: the frame is popped, `value` written to its caller's destination
 * slot, and the caller moved from its call place `2i` to the completed-call place `2(i + 1)`.
 */
function complete(session: DrivenSession, value: NativeValue): void {
  const { chain } = session;
  chain.pop();
  const caller = chain.at(-1)!;
  const call = byFrame(session.build.calls).get(caller.place);
  if (call === undefined)
    throw new Error(`The caller stands at place ${caller.place}, no call of the plan.`);
  if (caller.slots[call.destination] !== undefined)
    throw new Error(`The destination of the call at place ${caller.place} holds a value already.`);
  // The return's record, in the caller's call (#3027 step 7).
  session.state.trace?.returned(instructionOfPlace(caller.place), value);
  caller.slots[call.destination] = value;
  caller.place = completedCallPlace(call.place);
}
