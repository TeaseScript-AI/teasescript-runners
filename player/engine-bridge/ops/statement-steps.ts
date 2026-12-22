import { GeneratedSessionRefused } from "../../runtime/generated-session-refused.js";
import type { GeneratedPlayerRunner } from "../../runtime/generated-runner.js";
import {
  type PlayerRuntimeSession,
  runOnPlayerRuntimeSession,
  stepPlayerRuntimeSession,
  stepToEventPlayerRuntimeSession,
} from "../../runtime/runtime-adapter.js";
import { exactly, isRecord } from "../argument-checks.js";
import type { DebugFormUnavailable, PlayerOpsContext } from "../player-ops.js";
import type { BridgeOp, BridgeOps } from "../worker-host.js";
import { debugFormOf } from "./debug-form.js";
import { publishing, sessionOp } from "./session.js";

/*
 * Debug's statement steps of a session of generated code (#3027, `docs/DEBUGGER.md`): whether a held plan has a debug
 * form (`debug-form.ts`); Step and Step to event, each of which forks a session of the release build into that form
 * first; and Run.
 */

const isNull = (args: unknown): args is null => args === null;

/**
 * A step op: `step` of the session as it is at its turn, a release build's session forked into the plan's debug form
 * first, or refused with why it has none.
 */
function stepOp(
  context: PlayerOpsContext,
  step: (
    session: PlayerRuntimeSession,
    into: (runner: GeneratedPlayerRunner) => GeneratedPlayerRunner,
  ) => PlayerRuntimeSession,
) {
  return sessionOp(
    isNull,
    async (held) => {
      const form = await debugFormOf(context, held.planToken);
      if (form.kind === "unavailable") throw new GeneratedSessionRefused(form.reason);
      // A release session's catch-up copy goes with its first step; a debug build's session has none.
      held.endCatchUp();
      const next = step(held.sessionForOperation(), (runner) => form.build.forkFrom(runner));
      return publishing(held, next, null);
    },
    false,
  );
}

/** The reply of `loadDebugForm`: whether the plan has a debug form, which only the host holds. */
export type DebugFormReply = { readonly kind: "available" } | DebugFormUnavailable;

export function statementStepOps(context: PlayerOpsContext) {
  return {
    loadDebugForm: {
      session: "none",
      checkArguments: (args): args is { readonly plan: string } =>
        isRecord(args) && exactly(args, ["plan"]) && typeof args.plan === "string",
      run: async (args) => {
        const form = await debugFormOf(context, args.plan);
        const result: DebugFormReply =
          form.kind === "available"
            ? { kind: "available" }
            : { kind: "unavailable", reason: form.reason };
        return { result };
      },
    } satisfies BridgeOp<{ readonly plan: string }, DebugFormReply, "none">,
    // Step, Step to event and Run act on the session as it is at their turn, not as the caller saw it: one sent before
    // an earlier one's reply still applies after it.
    debugStep: stepOp(context, stepPlayerRuntimeSession),
    debugStepToEvent: stepOp(context, stepToEventPlayerRuntimeSession),
    debugRun: sessionOp(
      isNull,
      (held) => publishing(held, runOnPlayerRuntimeSession(held.sessionForOperation()), null),
      false,
    ),
  } satisfies BridgeOps;
}
