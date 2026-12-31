// What a play met where it ended: which fault, on which line and through which call.
import { instructionOfPlace } from "../src/plan/instruction-places.js";
import { isOwnFault } from "../src/runtime/errors.js";
import { exact } from "./acts.js";
import { type Changed, type Fault, faultOf, NOT_THERE, said } from "./earlier.js";
import { lineOf, placeIn, type Script } from "./engine.js";
import type { Change } from "./kinds-watch.js";
import type { Lost } from "./save-watch.js";
import type { World } from "./world.js";

export interface Met extends Fault {
  /** The same for each way to it in one version of a script, but of a freeze for that way alone. */
  readonly key: string;
  readonly instruction: number | null;
}

/** What `world` ended at, or `null` where play goes on or came to a good end. */
export function metIn(world: World): Met | null {
  const { script, stop } = world;
  const at = instructionOfPlace(Math.max(0, world.place));
  switch (stop.kind) {
    case "ask":
    case "pause":
    case "ended":
      return null;
    case "failed":
      return failureAt(world, stop.failure, at);
    case "frozen":
      return {
        ...standing(script, stop.instruction),
        kind: "frozen",
        // A long count and a loop without end can stand at one place, so each input that leads there is kept apart.
        key: `frozen after ${exact(world.way)}`,
        code: "FROZEN",
        message: "The script ran on without ever waiting for the player or the clock.",
      };
    case "stuck":
      return {
        ...standing(script, at),
        kind: "stuck",
        key: `stuck@${world.place}`,
        code: "STUCK",
        message: "Nothing can happen any more: no question, no button, no timer.",
      };
    case "broken":
      return {
        ...standing(script, null),
        kind: "broken",
        key: `broken ${stop.error.slice(0, 120)}`,
        code: "RUNTIME",
        message: stop.error,
      };
  }
}

/** A crash is known by its code, its expression and what its message says, since one line can fail in two ways. */
function failureAt(
  world: World,
  failure: Extract<World["stop"], { readonly kind: "failed" }>["failure"],
  at: number,
): Met {
  const { script } = world;
  const { code, message, path, span } = failure;
  if (code === NOT_THERE)
    return { ...standing(script, at), kind: "scene", key: `scene ${message}`, code, message };
  const [start, end] = [span.start.offset, span.end.offset];
  const caller = callerOf(world);
  return {
    ...standing(script, at),
    kind: isOwnFault(failure) ? "ours" : "crash",
    key: `${code}@${at}:${start} ${said(message)} by ${caller}`,
    code,
    message,
    within: start - script.plan.instructions[at]!.span.so,
    part: script.wording.part(path, start, end).slice(0, 80),
    does: script.risks.brokenBy(at, start, end)?.what ?? null,
    ...(caller === null
      ? {}
      : { calledAt: lineOf(script, caller), caller: script.wording.site(placeIn(script, caller)) }),
  };
}

/** What a look of a watch found, in a play with `change` if there was one. */
export function metAt(
  script: Script,
  { kind, what, message, instruction, place, look }: Lost,
  change: Change | null = null,
): Met {
  const at = standing(script, instruction, place);
  const fault = { ...at, kind, code: kind.toUpperCase(), message, part: what, look };
  const all = change === null ? fault : { ...fault, changed: changedAt(script, change) };
  return { ...all, key: faultOf(all) };
}

export const changedAt = (script: Script, { at, ...change }: Change): Changed => ({
  at: lineOf(script, at),
  ...change,
});

/** Where `instruction` stands, or the `place` in it. */
function standing(
  script: Script,
  instruction: number | null,
  place = instruction === null ? null : placeIn(script, instruction),
): Pick<Met, "at" | "line" | "column" | "twin" | "instruction"> {
  if (place === null) return { at: null, line: null, instruction };
  return { at: place.replace(/:\d+$/u, ""), ...script.wording.site(place), instruction };
}

/**
 * The instruction that called the function or the file in which a failed world stands; `null` in none. A function that
 * calls itself, straight or through others, was called where play first came into it.
 */
function callerOf(world: World): number | null {
  const { calledFiles, flow } = world.script;
  // Most crashes come through no call, and the stack takes time.
  const stands = instructionOfPlace(Math.max(0, world.place));
  if (calledFiles.size === 0 && flow.functionOf(stands) === null) return null;
  const calls = world.session.callStack();
  const last = calls.at(-1);
  if (last === undefined || last.interruption !== null) return null;
  if (last.functionId === null) return last.returnInstruction - 1;
  const { returnInstruction } = calls.find(({ functionId }) => functionId === last.functionId)!;
  const { instructions } = world.script.plan;
  const calling = (at: number): boolean => {
    const each = instructions[at];
    return each?.kind === "callFunction" && each.returnInstruction === returnInstruction;
  };
  if (calling(returnInstruction - 1)) return returnInstruction - 1;
  const at = instructions.findIndex((_, index) => calling(index));
  return at < 0 ? null : at;
}
