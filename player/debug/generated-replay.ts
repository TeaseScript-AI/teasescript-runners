import {
  type CapturedMediaAdmission,
  type RandomControlOptions,
  type RandomDecision,
} from "../../src/playback.js";
import { serializeValidatedRuntimeJson } from "../../src/canonical-json.js";
import type { GeneratedPlayerRunner, HeldBuild } from "../runtime/generated-runner.js";
import type { PlayerEvent } from "../runtime/runtime-adapter.js";
import type { GeneratedRecording, RecordedInvocation } from "./generated-recording.js";

/*
 * A recording of a session of generated code played again from its anchor (#3040; its design, #3040 comment 54365),
 * each invocation as recorded: its arguments, its media store's answers, its control's decisions. The replay records
 * itself, and the two recordings are compared whole: each invocation, how they end, and a given end. A recording read
 * from outside is the export reader's to check first. docs/DEBUGGER.md, "Debug export".
 */

/** The builds a recording's invocations run on: its plan's release build and, where it has one, its debug form. */
export interface ReplayBuilds {
  readonly release: HeldBuild;
  readonly debug: HeldBuild | null;
}

export type ReplayVerdict =
  | {
      readonly kind: "reproduced";
      /** The save the invocations reach: before the invocation that threw, when one did. */
      readonly end: string;
      /** The events the invocations emitted, in order. */
      readonly events: readonly PlayerEvent[];
    }
  | { readonly kind: "diverged"; readonly invocation: number | null; readonly reason: string }
  | { readonly kind: "incomplete"; readonly reason: string };

export function replayGeneratedRecording(
  builds: ReplayBuilds,
  recording: GeneratedRecording,
): ReplayVerdict {
  const { anchor } = recording;
  if (!recording.complete || recording.reason !== null || anchor === null)
    return { kind: "incomplete", reason: recording.reason ?? "The recording is incomplete." };
  const anchorBuild = anchor.form === "debug" ? builds.debug : builds.release;
  if (anchorBuild === null)
    return { kind: "incomplete", reason: "The recording begins in a debug form it was not given." };
  let runner: GeneratedPlayerRunner;
  try {
    runner = anchorBuild.restore(anchor.save, { stepping: anchor.stepping });
    runner.beginRecording();
  } catch (error) {
    return {
      kind: "incomplete",
      reason: `The recording's anchor cannot be restored: ${messageOf(error)}`,
    };
  }
  // A thrown ending's end, which the recording may give: the save before its last invocation, which ends the session.
  let beforeThrow: { readonly save: string } | { readonly failed: string } | null = null;
  let stopped: { readonly at: number; readonly why: string } | null = null;
  const events: PlayerEvent[] = [];
  const last = recording.invocations.length - 1;
  for (const [index, invocation] of recording.invocations.entries()) {
    if (index === last && recording.endsBy === "thrown") beforeThrow = saveOf(runner);
    const into = invocation.kind === "intoDebugForm" ? builds.debug : undefined;
    if (into === null)
      return { kind: "incomplete", reason: "The recording enters a debug form it was not given." };
    try {
      if (into !== undefined) runner = into.forkFrom(runner);
      else for (const event of play(runner, invocation)) events.push(event);
    } catch (error) {
      // A throw ends the replay: the session it ended, or one refused before it ran, is no further command's.
      stopped = { at: index, why: `${errorName(error)}: ${messageOf(error)}` };
      break;
    }
  }
  const replayed = runner.recording();
  if (replayed === null) return { kind: "incomplete", reason: "The replay was not recorded." };
  const difference = differenceOf(recording, replayed, stopped);
  // A replay that could not record itself whole diverges only within what it recorded.
  if (replayed.reason !== null && difference?.inReplay !== true)
    return { kind: "incomplete", reason: `The replay is not recorded whole: ${replayed.reason}` };
  if (difference !== null)
    return { kind: "diverged", invocation: difference.invocation, reason: difference.reason };
  const end =
    recording.endsBy === "thrown"
      ? beforeThrow
      : replayed.end === null
        ? null
        : { save: replayed.end };
  if (end === null || "failed" in end)
    return {
      kind: "incomplete",
      reason: `The state the replay reaches cannot be saved${end === null ? "." : `: ${end.failed}`}`,
    };
  if (recording.end !== null && end.save !== recording.end)
    return {
      kind: "diverged",
      invocation: null,
      reason: "every invocation matched, but the state they reach differs from the recorded end",
    };
  return { kind: "reproduced", end: end.save, events };
}

/**
 * Where the replay's recording first differs from `recording`: an invocation, compared field by field, one only one has,
 * or the calls they make or how they end, and whether the replay recorded it; `null` for none. `stopped` is where and
 * why the replay stopped early.
 */
function differenceOf(
  recording: GeneratedRecording,
  replayed: GeneratedRecording,
  stopped: { readonly at: number; readonly why: string } | null,
): {
  readonly invocation: number | null;
  readonly reason: string;
  readonly inReplay: boolean;
} | null {
  const count = Math.max(recording.invocations.length, replayed.invocations.length);
  for (let index = 0; index < count; index++) {
    const given = recording.invocations[index];
    const made = replayed.invocations[index];
    const at = given ?? made!;
    const named = `invocation ${at.seq} (${at.kind})`;
    const why = stopped?.at === index ? `, where the replay stopped: ${stopped.why}` : "";
    const fields =
      given === undefined
        ? "is the replay's only"
        : made === undefined
          ? "is not the replay's"
          : differingFields(given, made);
    if (fields !== null)
      return {
        invocation: at.seq,
        reason: `${named} ${fields}${why}`,
        inReplay: made !== undefined,
      };
  }
  for (const field of ["calls", "endsBy"] as const)
    if (recording[field] !== replayed[field])
      return {
        invocation: null,
        reason: `the recording's ${field} is ${recording[field]}, its replay's ${replayed[field]}`,
        inReplay: false,
      };
  return null;
}

/** The fields in which `given` and `made` differ as JSON, named, or `null` for none. */
function differingFields(given: RecordedInvocation, made: RecordedInvocation): string | null {
  const json = (invocation: RecordedInvocation) =>
    new Map(
      Object.entries(invocation).map(([key, value]) => [key, serializeValidatedRuntimeJson(value)]),
    );
  const recorded = json(given);
  const replayed = json(made);
  const fields = [...new Set([...recorded.keys(), ...replayed.keys()])].filter(
    (key) => recorded.get(key) !== replayed.get(key),
  );
  return fields.length === 0 ? null : `differs in ${fields.join(", ")}`;
}

function saveOf(
  runner: GeneratedPlayerRunner,
): { readonly save: string } | { readonly failed: string } {
  try {
    return { save: runner.exportSave() };
  } catch (error) {
    return { failed: messageOf(error) };
  }
}

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);
const errorName = (error: unknown): string => (error instanceof Error ? error.name : "Error");

/**
 * Plays `invocation` on `runner`, given as recorded; its events. A media question or a draw other than recorded is
 * answered `false` or natural, which the replay's own recording keeps and the comparison names.
 */
function play(
  runner: GeneratedPlayerRunner,
  invocation: RecordedInvocation,
): readonly PlayerEvent[] {
  const admission = invocation.admission;
  const queries = admission?.kind === "present" ? admission.queries : [];
  let asked = 0;
  const capturedMedia: CapturedMediaAdmission | undefined =
    admission?.kind === "present"
      ? {
          holds(reference, kind) {
            const query = queries[asked++];
            return query?.reference === reference && query.kind === kind ? query.result : false;
          },
        }
      : undefined;
  const control = invocation.control;
  let decided = 0;
  runner.setRandomControl(control === null ? null : replayControl(control, () => decided++));
  return runner.answeredBy(
    invocation.input,
    () => dispatch(runner, invocation, capturedMedia).events,
  );
}

/** The control a recorded invocation ran under, deciding each draw as recorded, in order; `next` counts them. */
function replayControl(
  control: NonNullable<RecordedInvocation["control"]>,
  next: () => number,
): RandomControlOptions {
  // EVIDENCE: invariant: the filter was captured from the control the engine was given.
  const filter = control.filter as NonNullable<RandomControlOptions["filter"]> | null;
  return {
    ...(filter === null ? {} : { filter }),
    ...(control.decides
      ? {
          decide: (draw): RandomDecision => {
            const recorded = control.decisions[next()];
            if (recorded?.drawId !== draw.drawId || recorded.site !== draw.site)
              return { kind: "natural" };
            // EVIDENCE: invariant: a recorded decision is one the engine took from the control.
            return recorded.decision as RandomDecision;
          },
        }
      : {}),
  };
}

/** Runs `invocation` on `runner` with its recorded arguments; the engine checks them, as it checked the Playroom's. */
function dispatch(
  runner: GeneratedPlayerRunner,
  invocation: RecordedInvocation,
  capturedMedia: CapturedMediaAdmission | undefined,
): { readonly events: readonly PlayerEvent[] } {
  const [first, second] = invocation.args;
  switch (invocation.kind) {
    case "run":
      return runner.run();
    case "step":
      return runner.step();
    case "stepToEvent":
      return runner.stepToEvent();
    case "runOn":
      return runner.runOn();
    case "observeTime":
      // EVIDENCE: validation: the engine checks the recorded time and reports as it checks the Playroom's.
      return runner.observeTime(first as number, second as never);
    case "completeAction":
      return runner.completeAction(first, capturedMedia === undefined ? {} : { capturedMedia });
    case "updateInteraction":
      return runner.updateInteraction(first);
    case "reportMediaLoad":
      return runner.reportMediaLoad(first, second);
    case "pressPermanentButton":
      return runner.pressPermanentButton(first);
    case "applyExternalStorageEdit":
      return runner.applyExternalStorageEdit(first);
    case "recordContinueCapture":
      return runner.recordContinueCapture(first);
    case "setDebugMode":
      return runner.setDebugMode(first);
    case "resumeRandomDraw":
      return runner.resumeRandomDraw(first);
    case "intoDebugForm":
      throw new Error("The debug form's switch is no command to dispatch.");
  }
}
