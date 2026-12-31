import { CheckpointError } from "../../../src/canonical-json.js";
import type { PlayerEvent } from "../../runtime/runtime-adapter.js";
import type { HeldBuild } from "../../runtime/generated-runner.js";
import { keptOf, sameBuildPlan } from "../../persistence/kept-build-identity.js";
import {
  createPlayerRuntimeRestorePoint,
  playerRuntimeKeptStateJson,
  restoreGeneratedPlayerSession,
} from "../../runtime/runtime-adapter.js";
import { exactly, isEventLog, isRecord } from "../argument-checks.js";
import type { HeldPlan, PlayerOpsContext } from "../player-ops.js";
import { ProgramFailure } from "../program-failure.js";
import type { BridgeOp, BridgeOps, HostSessions } from "../worker-host.js";
import { isHistoryMarks, parseHistoryMarks } from "../../debug/debug-history-marks.js";
import type { HistoryMarks } from "../../debug/debug-history-marks.js";
import { HeldSession, introduction } from "./session.js";
import { restoringBuild } from "./debug-form.js";

/*
 * The ops that keep, export and restore a session in the host. The two capture reads name the session in their
 * arguments and have no session envelope, so the stop fence leaves them able to read the halted state. The main side
 * queues them after the session's earlier requests (`after`). `restoreKept` introduces a new session. A held plan's
 * text is its build's identity, fixed when the build is held (`docs/runtime/HOST-INTEGRATION.md`).
 */

/** What a capture of a held session gives the Playroom: the publication it read, and its state as JSON. */
export type KeepCapture =
  | {
      readonly kind: "captured";
      readonly revision: number;
      /** How many of the session's events the capture covers: the store's events up to here go with it. */
      readonly eventsThrough: number;
      readonly snapshotJson: string;
      /** The held plan's text, its build's identity, when the capture was asked for it. */
      readonly planJson: string | null;
    }
  /** A state this browser cannot write, such as one with a list too long to save; the plan's text comes back if asked for. */
  | { readonly kind: "unkeepable"; readonly planJson: string | null }
  /** The host no longer holds the session. */
  | { readonly kind: "gone" };

/** What a capture of a held session's checkpoint gives the Playroom. */
export interface CheckpointCapture {
  readonly revision: number;
  readonly eventsThrough: number;
  readonly checkpointJson: string;
}

/**
 * A kept session's restore: introduced as a new session, or why it does not go on with the held plan: another plan, an
 * ended session, or a statement stop or an event hold whose plan has no debug form now, with why (#3027).
 */
export type KeptRestore =
  | { readonly kind: "restored" }
  | { readonly kind: "otherPlan" }
  | { readonly kind: "ended" }
  | { readonly kind: "unavailable"; readonly reason: string };

/** What `restoreKept`'s check admits: the kept state's shape, each event, and its marks. */
export interface RestoreKeptArguments {
  readonly plan: string;
  readonly planJson: string;
  readonly snapshotJson: string;
  readonly events: readonly PlayerEvent[];
  readonly marks: HistoryMarks;
}

const isSessionId = (value: unknown): value is string => typeof value === "string";

/**
 * What `read` makes of a kept session, or its refusal as a `CheckpointError`: the save's reader's own, or one for what
 * else a state gives that no writer wrote, which only its checksum vouches for (ADR 0028 point 5). The build's program
 * failing is no refusal of the session (`ProgramFailure`). A room says by a refusal that the session cannot continue
 * (`teasescript-frame-prepared`), so `read` waits for nothing and loads nothing.
 */
function keptRead<T>(read: () => T): T {
  try {
    return read();
  } catch (error) {
    if (error instanceof CheckpointError || error instanceof ProgramFailure) throw error;
    throw new CheckpointError({
      code: "TSK002",
      message: `The save's state could not be read: ${error instanceof Error ? error.message : String(error)}`,
      path: "$.state",
    });
  }
}

/** A read of a session the host no longer holds, such as one released meanwhile: there is nothing to read. */
class SessionGoneError extends Error {
  override readonly name = "SessionGoneError";
}

/** The session the host holds under `id`, for a read that names it. */
export function heldSession(sessions: HostSessions, id: string): HeldSession {
  const held = sessions.get(id);
  if (!(held instanceof HeldSession)) throw new SessionGoneError("The host holds no such session.");
  return held;
}

/** What the connection holds under the plan token `token`. */
function heldPlan(context: PlayerOpsContext, token: string): HeldPlan {
  const held = context.plans.get(token);
  if (held === undefined) throw new Error(`No plan '${token}' is held.`);
  return held;
}

/** The build the connection holds `token`'s plan with. */
export function heldBuild(context: PlayerOpsContext, token: string): HeldBuild {
  return heldPlan(context, token).build;
}

/** The held plan's text: its build's identity. */
const planTextOf = (context: PlayerOpsContext, token: string): string =>
  heldBuild(context, token).identity;

export function persistenceOps(context: PlayerOpsContext) {
  return { ...planTextOps(context), ...keptStateOps(context) } satisfies BridgeOps;
}

function planTextOps(context: PlayerOpsContext) {
  return {
    // The held plan's text, read: what an import's save stores and Continue compares.
    planText: {
      session: "none",
      checkArguments: (args): args is { readonly plan: string } =>
        isRecord(args) && exactly(args, ["plan"]) && typeof args.plan === "string",
      run: (args) => {
        const { plan } = args;
        return { result: planTextOf(context, plan) };
      },
    } satisfies BridgeOp<{ readonly plan: string }, string, "none">,
  } satisfies BridgeOps;
}

/** A session's kept state: its keep and checkpoint captured, and a kept session restored. */
function keptStateOps(context: PlayerOpsContext) {
  return {
    // The session's save, and with `plan` that plan's text, read.
    captureKeep: {
      session: "none",
      checkArguments: (args): args is { readonly session: string; readonly plan: string | null } =>
        isRecord(args) &&
        exactly(args, ["session", "plan"]) &&
        isSessionId(args.session) &&
        (args.plan === null || typeof args.plan === "string"),
      run: (args, sessions) => {
        const { session, plan } = args;
        const held = sessions.get(session);
        if (!(held instanceof HeldSession)) {
          const result: KeepCapture = { kind: "gone" };
          return { result };
        }
        const planJson = plan === null ? null : planTextOf(context, plan);
        const current = held.sessionForOperation();
        let snapshotJson: string;
        try {
          snapshotJson = playerRuntimeKeptStateJson(current);
        } catch {
          const result: KeepCapture = { kind: "unkeepable", planJson };
          return { result };
        }
        const result: KeepCapture = {
          kind: "captured",
          revision: current.revision,
          eventsThrough: held.delivered,
          snapshotJson,
          planJson,
        };
        return { result };
      },
    } satisfies BridgeOp<
      { readonly session: string; readonly plan: string | null },
      KeepCapture,
      "none"
    >,
    // The session's checkpoint, as an export of the session carries it.
    captureCheckpoint: {
      session: "none",
      checkArguments: (args): args is { readonly session: string } =>
        isRecord(args) && exactly(args, ["session"]) && isSessionId(args.session),
      run: (args, sessions) => {
        const held = heldSession(sessions, args.session);
        const current = held.sessionForOperation();
        const result: CheckpointCapture = {
          revision: current.revision,
          eventsThrough: held.delivered,
          checkpointJson: createPlayerRuntimeRestorePoint(current).checkpointJson,
        };
        return { result };
      },
    } satisfies BridgeOp<{ readonly session: string }, CheckpointCapture, "none">,
    // A kept session, restored against the build of the held plan `plan` at the point it was kept: its program is made
    // again, and the script does not go on. A keep of this build is read by the build its save names (`restoringBuild`);
    // the refusal of the kept session is a `CheckpointError`, and no other error of the op is one: a plan no longer held
    // is an `Error`, the build's program failing a `ProgramFailure`. An ended one is not introduced.
    restoreKept: {
      session: "none",
      checkArguments: (args): args is RestoreKeptArguments =>
        isRecord(args) &&
        exactly(args, ["plan", "planJson", "snapshotJson", "events", "marks"]) &&
        typeof args.plan === "string" &&
        typeof args.planJson === "string" &&
        typeof args.snapshotJson === "string" &&
        isEventLog(args.events) &&
        isHistoryMarks(args.marks),
      run: async (args, sessions) => {
        // The engine validates the kept state as it restores it.
        const { plan, planJson, snapshotJson, events, marks } = args;
        const kept = heldBuild(context, plan);
        const heldText = kept.identity;
        if (!keptOf(heldText, planJson)) {
          // Another identity of the build's plan: the save's reader refuses a save of another generator or engine
          // interface, which the start page names (#3875); a save of this build's code is no keep of it either. That
          // refusal is the envelope's, read before the state, so either form's reader gives it.
          if (sameBuildPlan(heldText, planJson)) kept.readSave(snapshotJson);
          const result: KeptRestore = { kind: "otherPlan" };
          return { result };
        }
        const build = await restoringBuild(context, plan, snapshotJson);
        if (!("restore" in build)) {
          const result: KeptRestore = { kind: "unavailable", reason: build.reason };
          return { result };
        }
        const found = keptRead(() => {
          const restored = restoreGeneratedPlayerSession(build.restore(snapshotJson), events);
          if (restored.state.status === "halted" || restored.state.status === "failed") return null;
          // The kept session's marks, as it was kept: validated above, read again into frozen data.
          const held = new HeldSession(restored, plan, context, parseHistoryMarks(marks));
          return { held, view: introduction(held, context, false) };
        });
        if (found === null) {
          const result: KeptRestore = { kind: "ended" };
          return { result };
        }
        const { held, view } = found;
        const id = sessions.add(held);
        const result: KeptRestore = { kind: "restored" };
        return { result, session: id, eventsThrough: view.eventsThrough, view };
      },
    } satisfies BridgeOp<RestoreKeptArguments, KeptRestore, "none">,
  } satisfies BridgeOps;
}
