import type { TracingIntent } from "../../../../../engine-bridge/player-ops.js";
import type { TemporalCapture } from "../useSessionActivation.js";
import type { RunOrigin } from "../useActivationRun.js";
import type { SessionTarget } from "./target.js";

/*
 * Continue's work: the begin of a restored session's activation, acting only through its target and the scheduler's
 * checks. Its order: the capture; with Choose outcomes on, the restored plan's form and a control issued for that plan,
 * else the release; the run's binding, the trace's epoch, with a control the adoption, the kept draw, Debug mode,
 * without one the adoption, and the continue. Run past a statement stop with Debug off is the activation's handoff's.
 */

/** What Continue's work needs from its scheduler, each call-time. */
export interface ContinueWork {
  /** Whether this Playroom's random control was issued, so the restored session gives it up first. */
  readonly randomIssued: () => boolean;
  /** Throws once the Continue was replaced, re-prepared or unmounted, or its activation retired: it goes no further. */
  readonly owned: () => void;
  /** The click's capture, or what sampling it threw. */
  readonly capture: () => TemporalCapture;
  /** This Playroom's newest tracing intent, or `undefined`. */
  readonly tracing: () => TracingIntent | undefined;
  /** Whether Debug is on now. */
  readonly debugModeOn: () => boolean;
  /** Called just before Continue is sent: Debug settings from then on go to the activation's handoff. */
  readonly sent: () => void;
  /**
   * With Choose outcomes on, asks for the restored plan's debug form and awaits it: whether the restored session gets
   * this Playroom's random control (`prepareControl`).
   */
  readonly prepareControl: (target: SessionTarget) => boolean | Promise<boolean>;
  /** Gives the continued session this Playroom's random control, for `origin`. */
  readonly adopt: (target: SessionTarget, origin: RunOrigin) => void;
  /** Owes the session its Debug mode, which its host refused at a draw: sent again once the draw is resolved. */
  readonly oweDebugMode: (target: SessionTarget) => void;
  /** Owes the session its Continue with `capture`, which its host refused at a draw: sent again once it is resolved. */
  readonly oweContinue: (target: SessionTarget, capture: TemporalCapture) => void;
  /** Whether a failure of the trace's epoch is no error stop any more (the Playroom stopped or was unmounted). */
  readonly quiet: (error: unknown) => boolean;
  /** The activation error-stop sink. */
  readonly report: (origin: RunOrigin, error: unknown) => void;
}

/** Continues `restored` for `origin`: its target once the host continued it. */
export async function continueRestored(
  restored: SessionTarget,
  origin: RunOrigin,
  work: ContinueWork,
): Promise<SessionTarget> {
  // Continue records the zone, presentation and clock of the click (#1886), before any reply or wait. A capture that
  // throws fails the Continue where it failed before: after its run's binding, so the failure is the restored session's,
  // not the previous one's.
  let taken: { readonly capture: TemporalCapture } | { readonly error: unknown };
  try {
    taken = { capture: work.capture() };
  } catch (error) {
    taken = { error };
  }
  // With Choose outcomes on, the restored session takes the control before any request that runs it, once its plan's
  // debug form is loaded and the control was issued for that plan and Worker: its kept draw then goes on naturally and
  // the draws after it ask. Without one, it runs without the control: one a Start or an adoption gave this Playroom's
  // control first gives it up.
  let controlled = work.prepareControl(restored);
  if (typeof controlled !== "boolean") {
    controlled = await controlled;
    work.owned();
  }
  if (!controlled && work.randomIssued()) restored.releaseRandom();
  // The restored session joins the Continue's run; with Debug's tracing on, it then asks for a new epoch of the value
  // trace from the state it continues, which the engine's host refuses by name. The request is not awaited: the host
  // answers it before what follows (a draw's resume, Debug mode, Continue).
  await restored.beginRecording();
  work.owned();
  const tracing = work.tracing();
  if (tracing?.on)
    void restored.restartTrace(tracing).catch((error: unknown) => {
      if (!work.quiet(error)) work.report(origin, error);
    });
  let continued = restored.latest();
  if (controlled) work.adopt(continued, origin);
  // A session kept while paused at a random draw goes on with its natural outcome first: until then, the engine takes
  // no other input.
  const draw = continued.snapshot().randomDrawId;
  if (draw !== null) {
    await continued.resolveDrawNaturally(draw);
    work.owned();
    continued = continued.latest();
  }
  // The script reads whether Debug is on now, also after a change while the setting was being acknowledged; at a
  // statement stop with Debug off, the activation's handoff runs it on.
  let on = work.debugModeOn();
  while (continued.snapshot().debugMode !== on) {
    const outcome = await continued.setDebugMode(on);
    work.owned();
    continued = continued.latest();
    // Paused at the next draw, the session takes Debug mode once that draw is resolved.
    if (outcome.kind === "randomDrawPending") {
      work.oweDebugMode(continued);
      break;
    }
    const now = work.debugModeOn();
    if (now === on) break;
    on = now;
  }
  if (!controlled) work.adopt(continued, origin);
  if (!("capture" in taken)) throw taken.error;
  work.sent();
  // Paused at the next draw, the session takes the click's capture once that draw is resolved.
  if ((await continued.continueWith(taken.capture)).kind === "randomDrawPending")
    work.oweContinue(continued, taken.capture);
  work.owned();
  return continued.latest();
}
