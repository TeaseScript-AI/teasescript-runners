import type { PlanDestination, PlanMissing, PlanSourceLocation } from "../../plan/model.js";
import type { ProgramFacts } from "../../plan/program-facts.js";
import { runsNothing } from "../scopes/activation-validation.js";
import { RuntimeFault } from "../errors.js";
import { messageText } from "../values/text-length.js";
import type { SourceSpan } from "../../source.js";
import { sampleIndex } from "../random/random-draws.js";
import { type DrawRecorder, sampleDraw } from "../debug/debug-trace.js";
import { nextXorShift32, type XorShift32State } from "../random/random.js";
import { ForcedMark, type RandomControl } from "../random/random-control.js";
import { isScriptReference } from "../../values/value-predicates.js";
import { scriptFiles } from "../values/script-files.js";
import type { SerializableRuntimeValue } from "../../values/value-shapes.js";
import { assertEventSequenceCapacity } from "./support.js";
import {
  stopTimerAction,
  type TimerActionIn,
  type TimerEvents,
  type TimerHooks,
  type TimerState,
} from "./timer-lifecycle.js";
import {
  type ButtonActionIn,
  type ButtonHooks,
  type ButtonRemovalState,
  type ButtonRemovedEvent,
  removePermanentButtons,
} from "../background/permanent-buttons.js";
import { describeValue } from "../../values/value-kinds.js";
import { copySpan } from "../../plan/source-location.js";

/** `TSR069` at `span`: a call would start the file at `path`, which runs already (V30 §29). */
export function fileAlreadyRunning(path: string, span: PlanSourceLocation): RuntimeFault {
  return new RuntimeFault(
    "TSR069",
    `This call cannot start '${messageText(path)}', because that file is already running. To run a part of a file and come back, put that part in a function and write the function's name with '()' instead.`,
    copySpan(span),
  );
}

/**
 * `TSR072` at the start of `below`, the place an ending belongs: the file at `path` ran past it with none (V30 §30), no
 * `end` where a file call waits for it (`called`), else no `exit`. A player reads it too, so it asks the player for
 * nothing.
 */
export function missingEnding(
  path: string,
  called: boolean,
  below: PlanSourceLocation,
): RuntimeFault {
  const file = `'${messageText(path)}'`;
  const { so, sl, sc } = below;
  return new RuntimeFault(
    "TSR072",
    called
      ? `${file} ended without 'end'. The creator can add 'end' there to return to the file that called it.`
      : `${file} ended without 'exit'. The creator can finish the story by adding 'exit' there.`,
    copySpan({ so, sl, sc, eo: so, el: sl, ec: sc }),
  );
}

/** `TSR066` at `span`: an `end` reached while no file call waits for the running file. */
export function noFileCaller(span: PlanSourceLocation): RuntimeFault {
  return new RuntimeFault(
    "TSR066",
    "This 'end' has no call to return to, because no file called this one. Start this file with 'call' where it should come back, or use 'exit' where the session should finish.",
    copySpan(span),
  );
}

/**
 * `TSR073` at `span`: a `goto` or `call` of a scene that is not there yet (ADR 0022 §4.5). A player reads it too, so it
 * asks the player for nothing.
 */
export function missingScene({ what, name }: PlanMissing, span: PlanSourceLocation): RuntimeFault {
  const shown = `'${messageText(name)}'`;
  const message = {
    file: `Here comes ${shown}. It is not written yet.`,
    empty: `Here comes ${shown}. It has nothing to play yet.`,
    label: `Here comes the label ${shown}. It is not written yet.`,
    pattern: `Here comes a scene that fits ${shown}. None is written yet.`,
  }[what];
  return new RuntimeFault("TSR073", message, copySpan(span));
}

/**
 * `TSR073` at `span`: a reference that was kept with a lasting ID no file of this release has (ADR 0040), whose last
 * name was `path`. Another file may have that path by now, and an older release may have the file without the ID.
 */
function goneScene(path: string, span: PlanSourceLocation): RuntimeFault {
  return new RuntimeFault(
    "TSR073",
    `Here comes the file that was called '${messageText(path)}'. This version of the Tease does not have it.`,
    copySpan(span),
  );
}

/**
 * The destination of a computed target, checked against the plan's files each time it runs (ADR 0022 §2.4): the entry
 * of the file of the script reference `value` (`ScriptFiles.indexOf`), `TSR058` when `value` is no script reference;
 * `TSR073` when the project lacks that file or, for a `goto`, it runs nothing; a `call` of a file that runs nothing is
 * accepted and returns at its closing `end`.
 */
export function resolveDestination(
  catalog: Pick<ProgramFacts, "files">,
  value: SerializableRuntimeValue,
  keyword: "goto" | "call",
  span: PlanSourceLocation,
): PlanDestination {
  if (!isScriptReference(value)) {
    throw new RuntimeFault(
      "TSR058",
      `${keyword} needs a script reference here, made with script(...), but this is ${describeValue(value)}.`,
      copySpan(span),
    );
  }
  const { path, lastingId } = value;
  const file = scriptFiles(catalog.files).indexOf(value);
  if (file === undefined)
    throw lastingId === undefined
      ? missingScene({ what: "file", name: path }, span)
      : goneScene(path, span);
  if (keyword === "goto" && runsNothing(catalog, file))
    throw missingScene({ what: "empty", name: path }, span);
  return { file, target: catalog.files[file]!.entryInstruction };
}

/**
 * The index of the file a glob picks among `count` files, with one draw from `rng`; under random control resolved at
 * its site's instruction. Its sampler's record (#3027 step 7), with no span, previews the picked file's path
 * (`pathOf`). Only a control's support lists every path.
 */
export function pickedIndex(
  rng: XorShift32State,
  controlled: {
    readonly control: RandomControl;
    readonly instruction: number;
    readonly span: SourceSpan | PlanSourceLocation;
  } | null,
  count: number,
  pathOf: (index: number) => string,
  trace: DrawRecorder | null,
): number {
  const drawId = rng.state;
  let draws = 0;
  const index = sampleIndex(() => {
    draws += 1;
    return nextXorShift32(rng);
  }, count);
  const facts = {
    operation: "glob" as const,
    span: null,
    choices: count,
    range: null,
    stateBefore: drawId,
    stateAfter: rng.state,
    draws,
  };
  return sampleDraw(trace, facts, () => {
    if (controlled === null) return { result: index, forced: false, shown: () => pathOf(index) };
    const mark = new ForcedMark();
    const resolved = controlled.control.resolve(
      controlled.instruction,
      controlled.span,
      "glob",
      drawId,
      { kind: "index", index },
      () => ({
        kind: "candidates",
        candidates: Array.from({ length: count }, (_, each) => pathOf(each)),
      }),
      mark,
    );
    if (resolved.kind !== "index") throw new Error("A glob resolved to another kind of outcome.");
    return { result: resolved.index, forced: mark.forced, shown: () => pathOf(resolved.index) };
  });
}

/** Which timers, queued timer blocks and buttons of a state of type `S` belong to an activation a transfer leaves. */
export interface LeftWork<S extends TimerState & ButtonRemovalState> {
  timer(timer: TimerActionIn<S>["timer"]): boolean;
  queued(
    invocation: Extract<S["pendingTimerHandlers"][number], { readonly timerId: number }>,
  ): boolean;
  button(button: ButtonActionIn<S>["button"]): boolean;
}

/**
 * A transfer's cleanup of the activations it leaves, in any session (`left` says what belongs to them): every
 * settlement's room checked before any happens, the non-persistent timers stopped, a finished non-persistent timer's
 * queued blocks dropped, then the non-persistent buttons removed with their queued clicks.
 */
export function leaveActivationWork<S extends TimerState & ButtonRemovalState>(
  snapshot: S,
  left: LeftWork<S>,
  span: PlanSourceLocation,
  events: TimerEvents & { push(event: ButtonRemovedEvent): void },
  timers: TimerHooks<S, TimerActionIn<S>>,
  buttons: ButtonHooks<S>,
): void {
  const stopping: TimerActionIn<S>[] = [];
  const removing: ButtonActionIn<S>[] = [];
  for (const action of snapshot.backgroundActions)
    if (action.kind === "timer") {
      // EVIDENCE: invariant: a background action of kind `timer` is one of the state's timer actions.
      const timer = action as TimerActionIn<S>;
      if (!timer.timer.persist && left.timer(timer.timer)) stopping.push(timer);
    } else if (action.kind === "permanentButton") {
      // EVIDENCE: invariant: a background action of kind `permanentButton` is one of the state's button actions.
      const button = action as ButtonActionIn<S>;
      if (!button.button.persist && left.button(button.button)) removing.push(button);
    }
  // Every settlement must fit before any of them happens.
  assertEventSequenceCapacity(snapshot, stopping.length + removing.length, span);
  for (const action of stopping) stopTimerAction(snapshot, action, span, events, timers);
  // A finished timer may still have queued blocks, which run in the activation that started it: they go with it unless
  // the timer persists.
  const fleeting = new Set(
    snapshot.settledTimers.filter((timer) => !timer.persist).map((timer) => timer.timerId),
  );
  const queue = snapshot.pendingTimerHandlers;
  for (let index = queue.length - 1; index >= 0; index -= 1) {
    const invocation = queue[index]!;
    // EVIDENCE: invariant: a queued entry naming a timer is one of the state's timers' queued blocks.
    if (
      "timerId" in invocation &&
      fleeting.has(invocation.timerId) &&
      left.queued(invocation as Parameters<LeftWork<S>["queued"]>[0])
    )
      queue.splice(index, 1);
  }
  removePermanentButtons(
    snapshot,
    (action) => !action.button.persist && left.button(action.button),
    span,
    events,
    buttons,
  );
}
