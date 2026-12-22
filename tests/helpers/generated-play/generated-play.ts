import { generateJavaScript } from "../../../src/compiler/javascript/generate.js";
import type { InstructionPlan } from "../../../src/plan/model.js";
import { createFreshGeneratedSession } from "../../../src/runtime/chain/session.js";
import type { InterpreterEvent } from "../../../src/runtime/events.js";
import type { RuntimeCapabilities } from "../../../src/runtime/host-data/capabilities.js";
import type { FreshRuntimeOptions } from "../../../src/runtime/snapshot/state.js";
import { apply, loadPlay } from "../expected-play/trace.js";
import { waitingSide } from "../generated-waiting/waiting-side.js";
import { PlayHost } from "./fixtures.js";
import { type ProjectedRecord, projectRecord } from "./record.js";
import {
  type HostOperation,
  outcomeKind,
  Play,
  type PlayClock,
  type PlayedSession,
  type PlayEnding,
  type PlayPolicy,
  type ScheduledPress,
} from "./play.js";
import type { ComparedSession } from "./generated-side.js";

// A play of generated code alone (#1695): `Play` decides each operation from the session it plays (`waitingSide`), and
// the test states what the play must give.

export interface GeneratedPlayInput {
  /** A validated plan. */
  readonly plan: InstructionPlan;
  readonly fresh?: FreshRuntimeOptions;
  /** The host's functions, given to the session and to each one it continues on. */
  readonly builtins?: RuntimeCapabilities["builtins"];
  readonly play?: PlayPolicy;
  readonly clock?: PlayClock;
  readonly presses?: readonly ScheduledPress[] | "shown";
  readonly end?: {
    readonly answers?: number;
    readonly sceneTimeMs?: number;
    readonly pressesPerBlock?: number;
  };
  /** At every stop and once it ended: save the session and continue from its save (`waitingSide`). */
  readonly restoreAtStops?: boolean;
  /** With `restoreAtStops`, continue on a fork of the restored session. */
  readonly forkRestored?: boolean;
  /** Fork the session at each stop; with `restoreAtStops`, the fork's save is restored. */
  readonly forkAtStops?: boolean;
  /** The stage's output for the plan; by default `generateJavaScript`'s. */
  readonly generate?: (plan: InstructionPlan) => {
    readonly module: string;
    readonly table: unknown;
  };
  /** Given, receives the play's events, each operation's in turn, in today's shape (`waitingSide`). */
  readonly events?: InterpreterEvent[];
  /**
   * Given, receives each operation's record, projected (`projectRecord`), with the call stack after it.
   */
  readonly records?: (ProjectedRecord & { readonly calls: readonly unknown[] })[];
  /** Given, receives what a play under the `"due"` clock observed before its answers (`Play`). */
  readonly due?: { observations: number; unresolved: number; readonly samples?: number[] };
  /** Given, receives the buttons the play showed and pressed and those it left unpressed. */
  readonly buttons?: ButtonTally;
  /** The side the play runs on, given the generated side (`waitingSide`): a test's watch on its operations. */
  readonly wrap?: (side: ComparedSession & PlayedSession) => ComparedSession & PlayedSession;
}

/**
 * The permanent buttons a play showed (their `actionRequested` events) and its outcome of each press, by kind
 * (`pressed` taken, any other refused); and the buttons it left unpressed (`Play`): `again` by the own-block rule,
 * `limited` by its presses per block.
 */
export interface ButtonTally {
  shown: number;
  again: number;
  limited: number;
  readonly presses: Record<string, number>;
}

/** How the play ended (`PlayEnding`), how many foreground actions it answered and how many operations it made. */
export interface GeneratedPlay {
  readonly ended: PlayEnding;
  readonly answers: number;
  readonly operations: number;
}

const FRESH: FreshRuntimeOptions = { seed: 20260713 };
const ANSWERS = 2_000;
const PRESSES_PER_BLOCK = 10;
const SCENE_TIME_MS = 6 * 60 * 60 * 1000;

/** What a play gave its player, in order: each line said, and `[input]` where it asked the player for an answer. */
export function heard(events: readonly InterpreterEvent[]): string[] {
  return events.flatMap((event) =>
    event.kind === "say"
      ? [event.text]
      : event.kind === "actionRequested" && event.action.kind === "interaction"
        ? ["[input]"]
        : [],
  );
}

/**
 * `input.plan`'s generated code played to its end or a bound, each operation decided by `Play` from the session it
 * plays. A run that reaches `rt.unadmitted` throws, naming the form; the stage's refusal propagates.
 */
export async function playGenerated(input: GeneratedPlayInput): Promise<GeneratedPlay> {
  const build = await loadPlay(input.plan, (input.generate ?? generateJavaScript)(input.plan));
  const builtins = input.builtins;
  const generated = waitingSide(
    createFreshGeneratedSession(build, input.fresh ?? FRESH, builtins),
    build,
    {
      builtins,
      restoreAtStops: input.restoreAtStops ?? false,
      forkRestored: input.forkRestored ?? false,
      forkAtStops: input.forkAtStops ?? false,
    },
  );
  const side = input.wrap?.(generated) ?? generated;
  const host = new PlayHost();
  const play = new Play(
    side,
    host,
    input.play ?? "first",
    {
      answers: input.end?.answers ?? ANSWERS,
      sceneTimeMs: input.end?.sceneTimeMs ?? SCENE_TIME_MS,
      pressesPerBlock: input.end?.pressesPerBlock ?? PRESSES_PER_BLOCK,
    },
    input.clock,
    input.presses,
  );
  let operation: HostOperation | PlayEnding = play.first();
  let operations = 0;
  while (typeof operation !== "string") {
    const done = apply(side, operation, host);
    operations += 1;
    if (done.unadmitted !== undefined)
      throw new Error(
        `Generated code reached rt.unadmitted for ${done.unadmitted.form} in operation ${operations}.`,
      );
    // EVIDENCE: invariant: `waitingSide` gives each event in today's shape (`InstructionOwners.event`).
    const events = done.events as readonly InterpreterEvent[];
    // (one at a time: a run's events can outnumber the arguments one call takes)
    for (const event of events) input.events?.push(event);
    if (input.buttons !== undefined) {
      const { buttons } = input;
      for (const event of events)
        if (event.kind === "actionRequested" && event.action.kind === "permanentButton")
          buttons.shown += 1;
      if (operation.kind === "pressPermanentButton") {
        const kind = outcomeKind(done.outcome) ?? "none";
        buttons.presses[kind] = (buttons.presses[kind] ?? 0) + 1;
      }
    }
    input.records?.push({
      ...projectRecord({ events, outcome: done.outcome, ...side.state() }),
      calls: side.calls?.() ?? [],
    });
    operation = play.next(operation, done.outcome, events);
    if (input.due !== undefined) {
      input.due.observations = play.dueObservations;
      input.due.unresolved = play.dueUnresolved;
      input.due.samples?.splice(0, Infinity, ...play.dueSamples);
    }
    if (input.buttons !== undefined) {
      input.buttons.again = play.again;
      input.buttons.limited = play.limited;
    }
  }
  return { ended: operation, answers: play.answers, operations };
}
