import { exactly, isRecord } from "../argument-checks.js";
import type { PlayerOpsContext } from "../player-ops.js";
import { refusedOp } from "../refused-op.js";
import { heldSession } from "./persistence.js";
import type { GeneratedRecording } from "../../debug/generated-recording.js";
import { replayGeneratedRecording } from "../../debug/generated-replay.js";
import type {
  ExportCaptureReply,
  PreparedExport,
  RecordingCaptureReply,
} from "../session-protocol.js";
import type { BridgeOp, BridgeOps } from "../worker-host.js";
import {
  advanceExportObservation,
  ensureRun,
  RetiredRunError,
  isStopArguments,
  type ExportIncident,
  type StopArguments,
} from "../recording/export-observation.js";

/*
 * The run's lifecycle (`retireRun`, `commitIncident`); the recording of a session of generated code (#3040): the
 * connection's (`PlayerOpsContext.recorded`), captured under a ticket for a session it follows (`captureRecording`),
 * read and released; and the export's ops, which the host refuses by name (`refusedOp`).
 */

/** What `captureExport`'s check admits: the session, or none, and the recording it selects. */
export interface ExportCaptureArguments {
  readonly session: string | null;
  readonly recording: "current" | "none" | { readonly ticket: string };
}

const isRun = (value: unknown): value is number => Number.isSafeInteger(value);

const isTicketArgs = (args: unknown): args is { readonly ticket: string } =>
  isRecord(args) && exactly(args, ["ticket"]) && typeof args.ticket === "string";

export function recordingOps(context: PlayerOpsContext) {
  return { ...recordingRunOps(context), ...exportCaptureOps() } satisfies BridgeOps;
}

/** The run and its recordings: the run retired, an incident committed, a recording captured, read and released. */
function recordingRunOps(context: PlayerOpsContext) {
  const owner = context.exportObservation;
  let tickets = 0;
  return {
    // The Playroom's disposal ends its run.
    retireRun: {
      session: "none",
      checkArguments: (args): args is { readonly run: number } =>
        isRecord(args) && exactly(args, ["run"]) && isRun(args.run),
      run: (args) => {
        const { run } = args;
        advanceExportObservation(owner, { kind: "retire", run });
        return { result: null };
      },
    } satisfies BridgeOp<{ readonly run: number }, null, "none">,
    // A Playroom error with no session to stop: its run begins here when the host has not seen it, as when its
    // activation failed before its first host request, ending the run before it. An incident of a run that ended is
    // refused before any effect.
    commitIncident: {
      session: "none",
      checkArguments: isStopArguments,
      run: (args) => {
        const stop = args;
        if (!ensureRun(owner, stop)) throw new RetiredRunError(stop.run);
        advanceExportObservation(owner, { kind: "stopRequested", stop });
        const committed = advanceExportObservation(owner, {
          kind: "stopCommitted",
          stop,
          session: null,
        });
        return { result: committed.kind === "incident" ? committed.incident : null };
      },
    } satisfies BridgeOp<StopArguments, ExportIncident | null, "none">,
    // The named session's recording, kept as it is now under a new ticket when the connection's recording follows that
    // session; `stale` when it follows another, or a Start that made none; `none` before any began. A session the host
    // no longer holds is gone (`SessionGoneError`).
    captureRecording: {
      session: "none",
      checkArguments: (args): args is { readonly session: string } =>
        isRecord(args) && exactly(args, ["session"]) && typeof args.session === "string",
      run: (args, sessions) => {
        const held = heldSession(sessions, args.session);
        const selected = context.recorded.value;
        if (selected === null) return { result: { kind: "none" } satisfies RecordingCaptureReply };
        const recording = selected.session === held ? selected.recording() : null;
        if (recording === null)
          return { result: { kind: "stale" } satisfies RecordingCaptureReply };
        const captured = withEnd(context, selected.planToken, recording);
        const ticket = `r${++tickets}`;
        context.recordings.set(ticket, captured);
        const result: RecordingCaptureReply = {
          kind: "captured",
          ticket,
          epoch: captured.epoch,
          end: captured.endsBy,
          complete: captured.complete,
        };
        return { result };
      },
    } satisfies BridgeOp<{ readonly session: string }, RecordingCaptureReply, "none">,
    // Lets go of a ticket; releasing one already released, or unknown, changes nothing.
    releaseRecording: {
      session: "none",
      checkArguments: isTicketArgs,
      run: (args) => {
        context.recordings.delete(args.ticket);
        return { result: null };
      },
    } satisfies BridgeOp<{ readonly ticket: string }, null, "none">,
    // The recording held under a ticket, as it was captured, or with `null` the connection's as it stands now; `null`
    // for an unknown or released ticket, and before any recording. It changes nothing.
    readRecording: {
      session: "none",
      checkArguments: (args): args is { readonly ticket: string | null } =>
        isRecord(args) &&
        exactly(args, ["ticket"]) &&
        (args.ticket === null || typeof args.ticket === "string"),
      run: (args) => {
        if (args.ticket !== null) return { result: context.recordings.get(args.ticket) ?? null };
        const selected = context.recorded.value;
        const recording = selected?.recording() ?? null;
        return {
          result:
            selected === null || recording === null
              ? null
              : withEnd(context, selected.planToken, recording),
        };
      },
    } satisfies BridgeOp<{ readonly ticket: string | null }, GeneratedRecording | null, "none">,
  } satisfies BridgeOps;
}

/** `recording`, whose end after a call that threw is rebuilt by replaying the calls before it. */
function withEnd(
  context: PlayerOpsContext,
  token: string,
  recording: GeneratedRecording,
): GeneratedRecording {
  if (recording.endsBy !== "thrown" || !recording.complete) return recording;
  const plan = context.plans.get(token);
  if (plan === undefined)
    return { ...recording, complete: false, reason: "The recording's plan is no longer held." };
  const verdict = replayGeneratedRecording(
    { release: plan.build, debug: plan.debugForm.loaded },
    recording,
  );
  return verdict.kind === "reproduced"
    ? { ...recording, end: verdict.end }
    : {
        ...recording,
        complete: false,
        reason: `The state before the error cannot be rebuilt: ${verdict.reason}`,
      };
}

/** A debug export's capture and preparation, refused. */
function exportCaptureOps() {
  return {
    captureExport: refusedOp<ExportCaptureArguments, ExportCaptureReply, "none">("captureExport", {
      session: "none",
      checkArguments: (args): args is ExportCaptureArguments =>
        isRecord(args) &&
        exactly(args, ["session", "recording"]) &&
        (args.session === null || typeof args.session === "string") &&
        (args.recording === "current" ||
          args.recording === "none" ||
          (isRecord(args.recording) &&
            exactly(args.recording, ["ticket"]) &&
            typeof args.recording.ticket === "string")),
    }),
    exportPrepare: refusedOp<
      { readonly ticket: string; readonly replay: boolean },
      PreparedExport,
      "none"
    >("exportPrepare", {
      session: "none",
      checkArguments: (args): args is { readonly ticket: string; readonly replay: boolean } =>
        isRecord(args) &&
        exactly(args, ["ticket", "replay"]) &&
        typeof args.ticket === "string" &&
        typeof args.replay === "boolean",
    }),
  } satisfies BridgeOps;
}
