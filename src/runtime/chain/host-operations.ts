import type { MessagePresentation } from "../../message-presentation.js";
import { mainSourceSpan, type InstructionPlan, type PlanSourceLocation } from "../../plan/model.js";
import {
  byFrame,
  callPlaceBefore,
  type DebugPlace,
  instructionOfPlace,
  type ResumePlace,
} from "../../plan/instruction-places.js";
import { copySpan } from "../../plan/source-location.js";
import type { PresentationSettings } from "../../temporal.js";
import {
  type PermanentButtonProjection,
  projectPermanentButtons,
} from "../background/permanent-buttons.js";
import { answerPresentation } from "../message-presentation.js";
import { type NativeSpeaker, playerView } from "../native/operations/speakers.js";
import {
  type ContinueCaptureOutcome,
  recordContinueCaptureIn,
} from "../operations/continue-capture.js";
import { type CatchUpExecution, runnable } from "../operations/observe-time.js";
import type { RandomDrawView } from "../random/random-control.js";
import type { DebugEventRow } from "../debug/event-holds.js";
import type { DebugMarkRow } from "../debug/statement-stops.js";
import { fileOfInstruction } from "../scopes/activation-validation.js";
import type { RuntimeSessionCallPath } from "../debug/session-views.js";
import {
  currentTemporalContext,
  type RuntimeCameraViewSnapshot,
  type RuntimeFailureSnapshot,
  type RuntimeStatus,
} from "../snapshot/state.js";
import { copyPlainData } from "../values/plain-data.js";
import {
  type BlockInterruption,
  type ChainFrame,
  type GeneratedState,
  runningBlocks,
  runningButtons,
} from "./chain.js";
import type { FlowBreaks } from "./driver.js";
import type { GeneratedBuild } from "./build.js";
import { blockStartsAt } from "./blocks.js";
import type { DebugMarks } from "./debug-marks.js";

// What a host reads of a session of generated code, over its state's fields and, where a read shows a position or a
// running block, its chain; and Continue's capture. The session (`session.ts`) gives each through its own operation.

/**
 * Where a session stands, detached and frozen: its `place`, the top frame's, `null` before the first run. A delay or
 * reading time names its await's place.
 */
export interface GeneratedSessionView {
  readonly status: RuntimeStatus;
  readonly failure: RuntimeFailureSnapshot | null;
  readonly currentSessionTimeMs: number;
  readonly observedSessionTimeMs: number;
  readonly nextEventSequence: number;
  readonly runnable: boolean;
  readonly foregroundAction: GeneratedState["foregroundAction"];
  readonly place: ResumePlace | DebugPlace | null;
  readonly backgroundActions: GeneratedState["backgroundActions"];
  /**
   * Per running block, outermost first: the foreground action it interrupted, `null` where none waited or it settled
   * since, and the scene time the block started at, from which that action stands still.
   */
  readonly interruptions: readonly Pick<BlockInterruption, "suspendedAction" | "startedAtMs">[];
  /** How often the flow broke since the session started or was restored (`FlowBreaks`). */
  readonly flowBreaks: number;
  readonly cameraView: RuntimeCameraViewSnapshot | null;
  readonly queuedBlocks: number;
  readonly debugMode: boolean;
  readonly randomDraw: RandomDrawView | null;
  readonly forcedRandomChoices: number;
}

export function generatedView(
  state: GeneratedState,
  chain: readonly ChainFrame[],
  execution: Pick<CatchUpExecution<GeneratedState>, "nextBlock">,
  flow: FlowBreaks,
): GeneratedSessionView {
  return copyPlainData(
    {
      status: state.status,
      failure: state.failure,
      currentSessionTimeMs: state.currentSessionTimeMs,
      observedSessionTimeMs: state.observedSessionTimeMs,
      nextEventSequence: state.nextEventSequence,
      runnable: runnable(state, execution) && state.randomControl?.pending == null,
      foregroundAction: state.foregroundAction,
      place: chain.at(-1)?.place ?? null,
      backgroundActions: state.backgroundActions,
      interruptions: runningBlocks(chain).map(
        ({ interruption: { suspendedAction, startedAtMs } }) => ({ suspendedAction, startedAtMs }),
      ),
      flowBreaks: flow.count,
      cameraView: state.cameraView,
      queuedBlocks: state.pendingTimerHandlers.length,
      debugMode: state.debugMode,
      randomDraw: state.randomControl?.pending?.draw ?? null,
      forcedRandomChoices: state.randomControl?.forcedChoices ?? 0,
    },
    "publish",
  );
}

export interface StatementStopView {
  readonly mark: number;
  readonly phase: DebugMarkRow["phase"];
  /** The instruction the mark stands before. */
  readonly instruction: number;
  readonly span: PlanSourceLocation;
  readonly path: string;
}

/** The statement stop a running session's top frame stands at, detached and frozen; else `null`. */
export function generatedStatementStop(
  state: GeneratedState,
  chain: readonly ChainFrame[],
  plan: InstructionPlan,
  debug: DebugMarks | null,
): StatementStopView | null {
  const place = chain.at(-1)?.place;
  const mark =
    state.status === "running" && place !== undefined && debug !== null
      ? byFrame(debug.byPlace).get(place)
      : undefined;
  if (mark === undefined) return null;
  const { phase, span, instruction } = debug!.marks[mark]!;
  return copyPlainData(
    {
      mark,
      phase,
      instruction,
      span: { ...span },
      path: plan.files[fileOfInstruction(plan, instruction)]!.path,
    },
    "publish",
  );
}

export interface EventStopView {
  /** The event row's index in the table's `debug.events`. */
  readonly row: number;
  readonly role: DebugEventRow["role"];
  /** The instruction that runs next where the frame goes on, `resume >> 1`. */
  readonly instruction: number;
  /** That instruction's span; after a file call, at a `completedCall` row, the call's own: it returned on its line. */
  readonly span: PlanSourceLocation;
  readonly path: string;
  /** Whether a block may start before that frame goes on. */
  readonly blockDue: boolean;
}

/** The event hold a running session's top frame stands at, read from the state alone, detached and frozen; else `null`. */
export function generatedEventStop(
  state: GeneratedState,
  chain: readonly ChainFrame[],
  build: Pick<
    GeneratedBuild<unknown>,
    "plan" | "events" | "rows" | "unstoredHandles" | "untakenUnits"
  >,
  execution: Pick<CatchUpExecution<GeneratedState>, "nextBlock">,
): EventStopView | null {
  const place = chain.at(-1)?.place;
  const row =
    state.status === "running" && place !== undefined && build.events !== null
      ? byFrame(build.events.byPlace).get(place)
      : undefined;
  if (row === undefined) return null;
  const { role, resume } = build.events!.rows[row]!;
  const instruction = instructionOfPlace(resume);
  const { plan } = build;
  const calledFile =
    role === "completedCall" &&
    build.rows.places.get(callPlaceBefore(resume))?.some((call) => call.role === "fileCall");
  const shown = plan.instructions[calledFile === true ? instruction - 1 : instruction]!;
  const queued = execution.nextBlock(state);
  return copyPlainData(
    {
      row,
      role,
      instruction,
      span: { ...shown.span },
      path: plan.files[fileOfInstruction(plan, instruction)]!.path,
      blockDue: queued !== null && blockStartsAt(build, queued, chain.at(-1)!, resume),
    },
    "publish",
  );
}

/**
 * The active calls, outermost first, the bottom root none, detached and frozen: each frame above it from its caller's
 * call instruction (`2i`) or a block's definition, without an `id` or a
 * `scopeBaseDepth`, which a chain does not hold. A failed session's are the calls it failed in.
 */
export function generatedCallStack(
  plan: InstructionPlan,
  chain: readonly ChainFrame[],
): readonly RuntimeSessionCallPath[] {
  const calls: RuntimeSessionCallPath[] = [];
  for (let index = 1; index < chain.length; index += 1) {
    const frame = chain[index]!;
    switch (frame.kind) {
      case "function": {
        const call = plan.instructions[instructionOfPlace(chain[index - 1]!.place)];
        const definition = plan.functions[frame.functionId - 1];
        if (
          call?.kind !== "callFunction" ||
          call.functionId !== frame.functionId ||
          definition?.id !== frame.functionId
        )
          throw new Error(`The caller of frame ${index} stands at no call of its function.`);
        calls.push({
          kind: "function",
          functionId: frame.functionId,
          functionName: definition.name,
          callSiteSpan: copySpan(call.span),
          returnInstruction: call.returnInstruction,
          interruption: null,
        });
        break;
      }
      case "root": {
        // A called file's root frame, or the one a goto in it put in its place, stays a file frame.
        const at = instructionOfPlace(chain[index - 1]!.place);
        const call = plan.instructions[at];
        if (call?.kind !== "transfer" || call.mode !== "call")
          throw new Error(`The caller of frame ${index} stands at no file call.`);
        calls.push({
          kind: "file",
          functionId: null,
          functionName: null,
          callSiteSpan: copySpan(call.span),
          returnInstruction: at + 1,
          interruption: null,
        });
        break;
      }
      case "block": {
        const definition = plan.functions[frame.functionId - 1];
        const source =
          "buttonId" in frame.interruption
            ? "button"
            : "mediaId" in frame.interruption
              ? "media"
              : "timer";
        if (definition?.id !== frame.functionId || definition.handler !== source)
          throw new Error(`Frame ${index} runs no ${source}'s block of the plan.`);
        calls.push({
          kind: "function",
          functionId: frame.functionId,
          functionName: definition.name,
          callSiteSpan: copySpan(definition.declarationSpan),
          returnInstruction: blockReturn(chain[index - 1]!.place, frame.interruption),
          interruption: source,
        });
        break;
      }
      default:
        return frame satisfies never;
    }
  }
  return copyPlainData(calls, "publish");
}

/**
 * The instruction a block's frame below goes on at: `i` where it stands before instruction `i`
 * (`2i`) or waits on it with its action parked in the block (`2i + 1`); its action settled, the await's continuation
 * `i + 1`. At a re-entry it stands only with its lock's ask parked (`PARKED_KINDS`).
 */
function blockReturn(place: ResumePlace | DebugPlace, interruption: BlockInterruption): number {
  const instruction = instructionOfPlace(place);
  return place % 2 === 0 || interruption.suspendedAction !== null ? instruction : instruction + 1;
}

/** The date and time presentation in force where the session stands. */
export function generatedTemporalPresentation(state: GeneratedState): PresentationSettings {
  return copyPlainData(currentTemporalContext(state).presentation, "publish");
}

/** How the player's answer shows if it completes now, at the plan's main span; a query, so it never warns. */
export function generatedAnswerPresentation(
  speakers: readonly NativeSpeaker[],
  plan: InstructionPlan,
): MessagePresentation {
  return copyPlainData(
    answerPresentation(playerView(speakers), copySpan(mainSourceSpan(plan)), null),
    "publish",
  );
}

/** The shown buttons, busy while a click of it is admitted or queued, or its block runs on `chain` (`busyButtons`). */
export function generatedButtonProjection(
  state: GeneratedState,
  chain: readonly ChainFrame[],
): readonly PermanentButtonProjection[] {
  return projectPermanentButtons(state, runningButtons(chain));
}

/**
 * Records a Continue capture, the suspended actions those the catch-up's `parkedActions` gives. Only
 * `temporalCaptures` changes.
 */
export function recordGeneratedContinueCapture(
  state: GeneratedState,
  execution: CatchUpExecution<GeneratedState>,
  capture: unknown,
): ContinueCaptureOutcome {
  return recordContinueCaptureIn(state, execution.parkedActions(state), capture);
}
