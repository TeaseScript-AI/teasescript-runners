/*
 * Debug's rewind as one deciding function (docs/DEBUGGER.md "Rewind"; #3040 design round 5, "Reservation and Return",
 * comment 64190, as design round 13's decision 84435 cuts it): every event, a seek's or a release's settlement included,
 * re-enters it with the state as it is then, and it returns the actions the Playroom applies, in order. Nothing else
 * decides when the live session is held, what a seek's state may show, or when the live session shows again.
 */

/** Why a Back was refused, or a seek gave no state: the Playroom says it (`refuse`). */
export type RewindRefusal = "busy" | "gone" | "failed";

/**
 * What ends a hold without showing anything of it: a moved activation token (a Start, a Continue, a preparation or a
 * stop), Clear, or an import. The Playroom shows what it shows next itself.
 */
export type RewindRevocation = "activation" | "clear" | "import";

export interface LifecycleState {
  /** Terminal: the Playroom was disposed. */
  readonly sealed: boolean;
  /** Whether the Debug features run, which rewind needs. */
  readonly debug: boolean;
  /** The identity the next hold or seek takes. */
  readonly serial: number;
  /**
   * The hold of the live session, from an admitted Back until its release or a revocation: its identity, the seek in
   * flight and its point, the seek whose state shows, and, once its release began, what follows it (`releasing`): the
   * failed first seek's refusal it says, and whether the live session resumes, which Return and Debug off ask for.
   */
  readonly hold: {
    readonly id: number;
    readonly seek: { readonly id: number; readonly point: number } | null;
    readonly inspected: number | null;
    readonly releasing: { readonly refusal: RewindRefusal | null; readonly resume: boolean } | null;
  } | null;
}

export const INITIAL_LIFECYCLE: LifecycleState = Object.freeze({
  sealed: false,
  debug: false,
  serial: 0,
  hold: null,
});

/** What happens: the creator's actions, the Playroom's lifecycle, and the settlement of what the hold waits for. */
export type LifecycleEvent =
  | { readonly kind: "debugOn" }
  | { readonly kind: "debugOff" }
  | { readonly kind: "disposal" }
  /** Back to point `point`; `ready`: the live session is quiet, the Playroom's closed list (`useSessionRewind`). */
  | { readonly kind: "back"; readonly point: number; readonly ready: boolean }
  /** Seek `seek` settled: its state is ready to show, or why none is; `owns`, the hold still owns the page. */
  | {
      readonly kind: "sought";
      readonly seek: number;
      readonly outcome: "shown" | "gone" | "failed";
      readonly owns: boolean;
    }
  | { readonly kind: "return" }
  /**
   * Hold `hold`'s release waited for what it needs: the seeks' lease returned, the live connection's posted requests
   * answered. `owns`, the live session is still the page's, in the activation held.
   */
  | { readonly kind: "retired"; readonly hold: number; readonly owns: boolean }
  | { readonly kind: "revoked"; readonly by: RewindRevocation }
  /** The live session stops: its engine Worker was lost, or a Playroom error stops it. */
  | { readonly kind: "lost" };

/** What the Playroom does, in order. */
export type LifecycleAction =
  /**
   * Holds the quiet live session: its page producers and its connection's admission (`BridgeClient.park`), and pins its
   * latest publication, which nothing then changes.
   */
  | { readonly kind: "hold"; readonly hold: number }
  /** Starts seek `seek` to point `point`; then `sought`. */
  | { readonly kind: "seek"; readonly hold: number; readonly seek: number; readonly point: number }
  /** Cancels seek `seek`: its result, when it comes, is disposed. */
  | { readonly kind: "cancel"; readonly seek: number }
  /** Lets go of seek `seek`'s state, which nothing shows. */
  | { readonly kind: "dispose"; readonly seek: number }
  /** Shows seek `seek`'s state, paused, for inspection, and lets go of the one shown before. */
  | { readonly kind: "inspect"; readonly seek: number }
  /** Shows the pinned live publication again, as the one a stop stops. */
  | { readonly kind: "showPinned" }
  /**
   * Begins the release of a hold that keeps the live session: the seeks' lease asked back, the live connection's reads
   * refused from now; then `retired` once that lease returned and what the connection posted has its reply.
   */
  | { readonly kind: "retire"; readonly hold: number }
  /**
   * Ends the hold. `live`, only once `retired`: in order, the latest live publication joins the timeline, shows once
   * (over a seek's state, or where newer than the one shown), the clock rebases from it, input reopens. Else nothing of
   * the hold's lineage shows, and the seeks' lease is asked back; the recording's writes wait until its read closed.
   */
  | { readonly kind: "release"; readonly hold: number; readonly live: boolean }
  /** Gives the live session Debug's random control and setting as they are now, and says "Back to live.". */
  | { readonly kind: "resume" }
  | { readonly kind: "refuse"; readonly reason: RewindRefusal };

export interface LifecycleOutcome {
  readonly state: LifecycleState;
  readonly actions: readonly LifecycleAction[];
}

const done = (state: LifecycleState, ...actions: LifecycleAction[]): LifecycleOutcome => ({
  state: Object.freeze(state),
  actions,
});

/**
 * Ends the hold in `state` at once, its lineage no longer the page's: a seek in flight is cancelled, and nothing of the
 * hold shows.
 */
function endHold(state: LifecycleState, ...after: LifecycleAction[]): LifecycleOutcome {
  const { hold } = state;
  if (hold === null) return done(state, ...after);
  const cancel: LifecycleAction[] =
    hold.seek === null ? [] : [{ kind: "cancel", seek: hold.seek.id }];
  return done(
    { ...state, hold: null },
    ...cancel,
    { kind: "release", hold: hold.id, live: false },
    ...after,
  );
}

/**
 * Begins the release of a hold that keeps the live session, which then resumes, or says the failed first seek's
 * `refusal`: a seek in flight is cancelled, and the hold stands until `retired`. Return or Debug off during a release
 * begun by that refusal still resumes the live session after it.
 */
function beginRelease(state: LifecycleState, refusal: RewindRefusal | null): LifecycleOutcome {
  const { hold } = state;
  if (hold === null) return done(state);
  if (hold.releasing !== null)
    return refusal === null
      ? done({ ...state, hold: { ...hold, releasing: { ...hold.releasing, resume: true } } })
      : done(state);
  const cancel: LifecycleAction[] =
    hold.seek === null ? [] : [{ kind: "cancel", seek: hold.seek.id }];
  const releasing = { refusal, resume: refusal === null };
  return done({ ...state, hold: { ...hold, seek: null, releasing } }, ...cancel, {
    kind: "retire",
    hold: hold.id,
  });
}

export function advanceLifecycle(state: LifecycleState, event: LifecycleEvent): LifecycleOutcome {
  if (state.sealed) return done(state);
  const { hold } = state;
  switch (event.kind) {
    case "debugOn":
      return done({ ...state, debug: true });
    case "debugOff": {
      const returned = beginRelease(state, null);
      return done({ ...returned.state, debug: false }, ...returned.actions);
    }
    case "disposal": {
      const ended = endHold(state);
      return done({ ...ended.state, sealed: true }, ...ended.actions);
    }
    case "back": {
      if (!state.debug) return done(state);
      // One seek at a time, and none once the release began.
      if (hold?.seek != null || hold?.releasing != null) return done(state);
      const seek = { id: state.serial + (hold === null ? 2 : 1), point: event.point };
      if (hold !== null)
        return done(
          { ...state, serial: seek.id, hold: { ...hold, seek } },
          { kind: "seek", hold: hold.id, seek: seek.id, point: seek.point },
        );
      if (!event.ready) return done(state, { kind: "refuse", reason: "busy" });
      const id = state.serial + 1;
      return done(
        { ...state, serial: seek.id, hold: { id, seek, inspected: null, releasing: null } },
        { kind: "hold", hold: id },
        { kind: "seek", hold: id, seek: seek.id, point: seek.point },
      );
    }
    case "sought": {
      // A result no longer its hold's, a cancelled seek's included, disposes only itself.
      if (hold?.seek?.id !== event.seek) return done(state, { kind: "dispose", seek: event.seek });
      if (!event.owns) return endHold(state, { kind: "dispose", seek: event.seek });
      if (event.outcome === "shown")
        return done(
          { ...state, hold: { ...hold, seek: null, inspected: event.seek } },
          { kind: "inspect", seek: event.seek },
        );
      // A failed later seek keeps the state shown; a failed first one gives the live session back.
      if (hold.inspected !== null)
        return done(
          { ...state, hold: { ...hold, seek: null } },
          { kind: "refuse", reason: event.outcome },
        );
      return beginRelease({ ...state, hold: { ...hold, seek: null } }, event.outcome);
    }
    case "return":
      return beginRelease(state, null);
    case "retired": {
      if (hold?.id !== event.hold || hold.releasing === null) return done(state);
      if (!event.owns) return endHold(state);
      const { refusal, resume } = hold.releasing;
      const after: LifecycleAction[] = [];
      if (refusal !== null) after.push({ kind: "refuse", reason: refusal });
      if (resume) after.push({ kind: "resume" });
      return done(
        { ...state, hold: null },
        { kind: "release", hold: hold.id, live: true },
        ...after,
      );
    }
    case "revoked":
      return endHold(state);
    case "lost": {
      // Where a seek's state shows, the live session's last publication shows again first, as the one the stop stops.
      if (hold?.inspected == null) return endHold(state);
      const cancel: LifecycleAction[] =
        hold.seek === null ? [] : [{ kind: "cancel", seek: hold.seek.id }];
      return done(
        { ...state, hold: null },
        ...cancel,
        { kind: "showPinned" },
        { kind: "release", hold: hold.id, live: false },
      );
    }
  }
}
