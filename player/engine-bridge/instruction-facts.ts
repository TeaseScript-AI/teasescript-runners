import { instructionSourcePath, type InstructionPlan } from "../../src/plan/model.js";
import { instructionOfPlace, type StatementStopView } from "../../src/playback.js";
import type {
  PlayerRuntimeSession,
  PlayerRuntimeState,
  PlayerStatementSteps,
} from "../runtime/runtime-adapter.js";

/** A live action of a session's view: the foreground, a background or a suspended one. */
type LiveAction =
  | NonNullable<PlayerRuntimeState["foregroundAction"]>
  | PlayerRuntimeState["backgroundActions"][number]
  | NonNullable<PlayerRuntimeState["interruptions"][number]["suspendedAction"]>;

/** Where an instruction is in the script, and what it is, as the Playroom's readers name it. */
export interface InstructionFact {
  /** Its file's package path. */
  readonly path: string;
  /** Its 1-based line; `0` for an index past the plan's instructions. */
  readonly line: number;
  /** Its plan kind, except that a `wait` instruction gives its command: `"wait"` or `"timer"`; `"end"` past the end. */
  readonly kind: string;
}

/**
 * Where in the script the records of a publication's view are, keyed by what the page holds of them, not by the owner
 * fields an engine keeps.
 */
export interface PublicationFacts {
  /**
   * The owner of each live action the view names, by action ID: every medium's, the foreground and the suspended
   * actions', and with the call view every background timer's.
   */
  readonly owners: Readonly<Record<number, InstructionFact>>;
  /** With the call view, where execution continues; else, and once the session halted, `null`. */
  readonly next: InstructionFact | null;
  /** With the call view, where each active call returns to, in the call view's order; else none. */
  readonly calls: readonly InstructionFact[];
  /** A session of a debug build's statement steps and event holds; `null` for a release build's session (#3027). */
  readonly steps: StatementSteps | null;
}

export interface StatementSteps {
  /**
   * Where it is held, read from the held place alone: at a statement stop, the mark's phase (`statement`, `test` for a
   * condition, `entry` for a loop's header, `round` for a loop's next round) and where its span starts, 1-based; at an
   * event hold, the line the hold shows (after a file call, the call's; Now names where the frame resumes) and whether a
   * block due there runs first; `null` at neither.
   */
  readonly stop:
    | {
        readonly kind: "statement";
        readonly phase: StatementStopView["phase"];
        readonly path: string;
        readonly line: number;
        readonly column: number;
      }
    | {
        readonly kind: "event";
        readonly path: string;
        readonly line: number;
        readonly column: number;
        readonly blockDue: boolean;
      }
    | null;
  readonly stepping: boolean;
}

/** Each plan's instruction facts, made once per instruction: a plan never changes. */
const cache = new WeakMap<InstructionPlan, Map<number, InstructionFact>>();

function factOf(plan: InstructionPlan, index: number): InstructionFact {
  let facts = cache.get(plan);
  if (facts === undefined) cache.set(plan, (facts = new Map()));
  let fact = facts.get(index);
  if (fact === undefined) {
    const instruction = plan.instructions[index];
    fact = Object.freeze({
      path: instructionSourcePath(plan, index),
      line: instruction === undefined ? 0 : instruction.span.sl + 1,
      kind:
        instruction === undefined
          ? "end"
          : instruction.kind === "wait"
            ? instruction.command
            : instruction.kind,
    });
    facts.set(index, fact);
  }
  return fact;
}

/**
 * The facts of `session`'s view. Every view names the owner of each of its media, of its foreground action and of its
 * suspended ones: where a medium the Playroom cannot use comes from, and what Debug's countdown waits for. With the call
 * view (`calls`), it also names the next instruction, each background timer's owner and each call's return instruction,
 * which Debug's Now view and the error dialog's call chain show.
 */
export function publicationFacts(session: PlayerRuntimeSession, calls: boolean): PublicationFacts {
  const { plan, state } = session;
  const steps = session.statementSteps;
  const owners: Record<number, InstructionFact> = {};
  const own = (action: LiveAction) => {
    owners[action.actionId] = factOf(plan, ownerInstruction(action));
  };
  for (const action of state.backgroundActions)
    if (action.kind === "media" || (calls && action.kind === "timer")) own(action);
  if (state.foregroundAction !== null) own(state.foregroundAction);
  for (const { suspendedAction } of state.interruptions)
    if (suspendedAction !== null) own(suspendedAction);
  return Object.freeze({
    owners: Object.freeze(owners),
    next: calls && state.status !== "halted" ? nextFact(plan, state, steps) : null,
    calls: Object.freeze(
      calls ? state.calls.map((call) => factOf(plan, call.returnInstruction)) : [],
    ),
    steps:
      steps === null ? null : Object.freeze({ stop: stopFact(steps), stepping: steps.stepping }),
  });
}

/** The stop fact of `steps`: its statement stop's, its event hold's, or `null`. */
function stopFact(steps: PlayerStatementSteps): StatementSteps["stop"] {
  const { stop, event } = steps;
  if (stop !== null)
    return Object.freeze({
      kind: "statement",
      phase: stop.phase,
      path: stop.path,
      line: stop.span.sl + 1,
      column: stop.span.sc + 1,
    });
  if (event !== null)
    return Object.freeze({
      kind: "event",
      path: event.path,
      line: event.span.sl + 1,
      column: event.span.sc + 1,
      blockDue: event.blockDue,
    });
  return null;
}

/** The instruction that owns `action`: the one it names (`owningInstruction`), or else its place's. */
function ownerInstruction(action: LiveAction): number {
  if ("owningInstruction" in action && typeof action.owningInstruction === "number")
    return action.owningInstruction;
  if ("place" in action && typeof action.place === "number")
    return instructionOfPlace(action.place);
  throw new Error("An action names neither its owning instruction nor its place.");
}

/**
 * Where execution continues: at a statement stop, whose top place is the mark's address, the stop's statement where its
 * span starts; at an event hold, the instruction where the held frame resumes (a block due there runs first), whatever
 * line the hold shows (#4476 comment 44200); else the instruction `nextInstruction` names.
 */
function nextFact(
  plan: InstructionPlan,
  state: PlayerRuntimeState,
  steps: PlayerStatementSteps | null,
): InstructionFact {
  const stop = steps?.stop ?? null;
  if (stop !== null)
    return Object.freeze({
      path: stop.path,
      line: stop.span.sl + 1,
      kind: factOf(plan, stop.instruction).kind,
    });
  const event = steps?.event ?? null;
  return factOf(plan, event === null ? nextInstruction(plan, state) : event.instruction);
}

/**
 * Where execution continues: the instruction of the session's top place, its root's start before its first run.
 */
function nextInstruction(plan: InstructionPlan, state: { readonly place: number | null }): number {
  return state.place === null ? plan.files[0]!.startInstruction : instructionOfPlace(state.place);
}
