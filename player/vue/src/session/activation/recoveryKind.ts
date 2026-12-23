/*
 * What a lost engine connection leaves the player to recover (docs/ui/playroom-ui/START-RESUME-AND-END-A-SESSION.md "Session end and failure"):
 * the one function that decides it from the Playroom's state at the loss.
 */

/** A shown session's status, as the Playroom's state names it, or `null` while none shows. */
export type ShownStatus = "ready" | "running" | "waiting" | "halted" | "failed";

/** The Playroom's state at the loss, as `recoveryKind` reads it. */
export interface LossState {
  /** Whether the Playroom was unmounted. */
  readonly disposed: boolean;
  /** Whether a replacement can prepare the script again in a fresh connection. */
  readonly replaceable: boolean;
  /** The status of the session shown, or `null`. */
  readonly shown: ShownStatus | null;
  /**
   * Whether an error stop of the Playroom itself holds the page: its dialog is not closed, or it still waits for the
   * engine's answer.
   */
  readonly errorStopped: boolean;
  /** Whether the session shown is a state Debug's rewind restored for inspection, whose live session it left. */
  readonly inspecting: boolean;
  /** The kind of the player's Start or Continue click still under way, or `null`. */
  readonly clicking: "start" | "continue" | null;
  /** The kind of the Start or Continue the start page offers, or `null`. */
  readonly prepared: "start" | "continue" | null;
}

/**
 * What the player can recover after the loss; `null`: nothing from the page (the Playroom's error stop), as without a
 * replacement, on an unmounted page, or before the start page was prepared.
 */
export type Recovery =
  /**
   * A session that ran or waited stopped; Continue is offered when the browser keeps an unended point of it, else Start
   * again (the offer reads the store).
   */
  | { readonly kind: "kept" }
  /**
   * `shown`: a click lost before its session showed, which the start page offers again; else the start page offered it
   * and stays as it is, and its click recovers.
   */
  | { readonly kind: "start" | "continue"; readonly shown: boolean }
  /** The session ended before the loss; its end shows as it is, and the next Start recovers. */
  | { readonly kind: "ended" }
  /** `kept`, once the dialog of the error stop that came first closes: a later stop replaces no open dialog (#3143). */
  | { readonly kind: "held" };

export function recoveryKind(state: LossState): Recovery | null {
  if (state.disposed || !state.replaceable) return null;
  if (state.clicking !== null) return { kind: state.clicking, shown: true };
  // An inspected state, also an ended one, stands for the live session it left, which a keep never left behind.
  const kept = { kind: state.errorStopped ? "held" : "kept" } as const;
  if (state.inspecting) return kept;
  switch (state.shown) {
    case "ready":
    case "running":
    case "waiting":
      return kept;
    case "halted":
    case "failed":
      return { kind: "ended" };
    case null:
      return state.prepared === null ? null : { kind: state.prepared, shown: false };
    default:
      // A status this Playroom does not know: the error stop.
      return null;
  }
}
