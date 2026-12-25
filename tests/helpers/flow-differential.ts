import {
  compileProject,
  type ProjectDiagnostic,
  type ProjectSourceFile,
} from "../../src/compiler.js";
import type { InstructionPlan } from "../../src/plan/model.js";
import type { RuntimePlayerProfileInput } from "../../src/runtime/host-data/player-profile.js";
import type { LockActionOf } from "../../src/runtime/actions/model.js";
import type { PlaceOwner } from "../../src/runtime/chain/chain.js";
import type { GeneratedSessionView } from "../../src/runtime/chain/host-operations.js";
import {
  createFreshGeneratedSession,
  type GeneratedEvent,
} from "../../src/runtime/chain/session.js";
import {
  type RuntimeTimedWork,
  runtimeTimedWork,
} from "../../src/runtime/operations/timed-work.js";
import type { PlayerLockAnswer } from "../../player/runtime/runtime-adapter.js";
import type { RuntimeStatus } from "../../src/runtime/snapshot/state.js";
import type { SerializableRuntimeValue } from "../../src/values/value-shapes.js";
import { emittedBuild } from "./type-core/emitted-build.js";

/*
 * Runs a script every way its knobs allow, so that an analysis which predicts what the runtime does can be checked
 * against the runtime itself (docs/review-and-audit/IMPLEMENTATION-AND-REVIEW.md, "One home for each language rule").
 * A knob is a stored value the script loads, as in `load "k1", default: false`: it is present in half of the runs and
 * absent in the others, so a script that branches on it takes every way.
 */

/** The answer a simulated Playroom gives a lock step (docs/runtime/VALUES-AND-STORAGE.md, "Locks"). */
export type FlowLockAnswer = (action: LockActionOf<PlaceOwner>) => PlayerLockAnswer;

export interface FlowKnob {
  readonly key: string;
  /**
   * The value the runs with the knob store before the session starts; `true` by default, and for `null`, which storage
   * holds only inside a value. A list or an object: `stored` (`type-core/type-core-discharge-runtime-setup.ts`) makes it
   * of plain ones, `stored({ n: [2.5, 4] })`.
   */
  readonly value?: SerializableRuntimeValue;
}

export interface FlowRun {
  /** The keys of the knobs this run stored. */
  readonly present: readonly string[];
  readonly status: RuntimeStatus;
  /** How the run failed, with the 1-based line of the failure in its file. */
  readonly failure: { readonly code: string; readonly path: string; readonly line: number } | null;
  /** The texts the run said, in order. */
  readonly says: readonly string[];
  /**
   * The plan indices of the instructions the run's debug build stopped before: statement entries, branch and loop
   * tests, and loop rounds.
   */
  readonly executed: ReadonlySet<number>;
}

export interface FlowVariants {
  readonly diagnostics: readonly ProjectDiagnostic[];
  /** The compiled plan, or `null` when the project has an error. */
  readonly plan: InstructionPlan | null;
  /** One run per subset of the knobs, in binary order, the last with every knob; none when the project has an error. */
  readonly runs: readonly FlowRun[];
}

const MAX_CLOCK_MOVES = 100;

/**
 * Plays the project's generated debug build once per knob subset, through each statement stop, moving the clock to the
 * next due moment until the script ends, fails or waits for the player or host. `answer` goes into each ask and `lock`
 * answers each lock step (`null`: it stops there), a lock's ask first letting due blocks run; `pressButtons` presses
 * each permanent button once, as soon as it takes a press, before the clock moves.
 */
export function compileAndPlayVariants(
  files: readonly ProjectSourceFile[],
  knobs: readonly FlowKnob[],
  playerProfile: RuntimePlayerProfileInput = {},
  answer: string | null = null,
  lock: FlowLockAnswer | null = null,
  pressButtons = false,
): FlowVariants {
  const compiled = compileProject(files);
  const runs: FlowRun[] = [];
  if (compiled.plan !== null && !compiled.diagnostics.some((d) => d.severity === "error")) {
    const build = emittedBuild(compiled.plan, "debug");
    for (let subset = 0; subset < 1 << knobs.length; subset += 1) {
      const stored = knobs.filter((_, index) => (subset & (1 << index)) !== 0);
      const session = createFreshGeneratedSession(build, {
        playerProfile,
        scriptStorage: stored.map((knob) => ({ key: knob.key, value: knob.value ?? true })),
        baseDelayMs: 0,
        delayPerWordMs: 0,
        delayPerCharacterMs: 0,
      });
      session.step();
      const says: string[] = [];
      const pressed = new Set<number>();
      const executed = new Set<number>();
      const said = (events: readonly GeneratedEvent[]) => {
        for (const event of events) if (event.kind === "say") says.push(event.text);
      };
      let view = session.view();
      for (let moves = 0; ; moves += 1) {
        // `run` drives code to its next statement stop, wait or end; `step` from each statement stop to the next one.
        said(session.run().events);
        for (let stop = session.statementStop(); stop !== null; stop = session.statementStop()) {
          executed.add(stop.instruction);
          said(session.step().events);
        }
        view = session.view();
        const waiting = view.status === "waiting" && moves < MAX_CLOCK_MOVES;
        const button = pressButtons
          ? session
              .permanentButtonProjection()
              .find((shown) => !shown.busy && !pressed.has(shown.buttonId))
          : undefined;
        if (waiting && button !== undefined) {
          pressed.add(button.buttonId);
          said(session.pressPermanentButton(button.buttonId).events);
          continue;
        }
        const action = view.foregroundAction;
        if (waiting && action?.kind === "interaction" && answer !== null) {
          const request = {
            actionId: action.actionId,
            actionKind: "interaction",
            interactionKind: action.interactionKind,
            payload: { kind: "submittedText", submittedText: answer },
          };
          said(session.completeAction(request).events);
          continue;
        }
        if (waiting && action?.kind === "lock" && lock !== null) {
          const due = action.phase === "ask" ? earliestDueMs(view, runtimeTimedWork(view)) : null;
          if (due !== null) {
            said(session.observeTime(due).events);
            continue;
          }
          const request = { actionId: action.actionId, actionKind: "lock", payload: lock(action) };
          said(session.completeAction(request).events);
          continue;
        }
        const next = waiting ? nextDueMs(view, runtimeTimedWork(view)) : null;
        if (next === null) break;
        said(session.observeTime(next).events);
      }
      const { failure } = view;
      runs.push({
        present: stored.map((knob) => knob.key),
        status: view.status,
        failure:
          failure === null
            ? null
            : { code: failure.code, path: failure.path, line: failure.span.start.line + 1 },
        says,
        executed,
      });
    }
  }
  return {
    diagnostics: compiled.diagnostics,
    plan: runs.length === 0 ? null : compiled.plan,
    runs,
  };
}

/**
 * The next moment the script waits for by time alone, or `null` when it waits for the player or the host: at an
 * interaction, or at a foreground wait that nothing timed settles.
 */
function nextDueMs(view: GeneratedSessionView, due: readonly RuntimeTimedWork[]): number | null {
  const foreground = view.foregroundAction;
  if (
    foreground !== null &&
    (foreground.kind === "interaction" ||
      !due.some((work) => work.actionId === foreground.actionId))
  )
    return null;
  return earliestDueMs(view, due);
}

/** The first moment any timed work of the script comes due, or `null` without any. */
function earliestDueMs(
  view: GeneratedSessionView,
  due: readonly RuntimeTimedWork[],
): number | null {
  let earliest = Infinity;
  for (const work of due) if (work.deadlineMs < earliest) earliest = work.deadlineMs;
  return Number.isFinite(earliest) ? Math.max(earliest, view.currentSessionTimeMs) : null;
}
