import type { HistoryMarks } from "../debug/debug-history-marks.js";
import type { RandomHistorySnapshot, RandomNext } from "../debug/random-decisions.js";
import type { ArtifactOrigin } from "./artifact-reference.js";
import type { HostSession } from "./worker-host.js";

/** The version of `SaveContext`; a changed meaning or field takes the next number. */
export const SAVE_CONTEXT_VERSION = 1;

/**
 * What a save needs besides itself to go on as the session went on (#3040 plan row 3, design round 10), field by
 * field below. Data only: it crosses the Worker's port, and replay makes the control's callbacks again from its history
 * and settings.
 */
export interface SaveContext {
  /** The context's own version, which a reader checks before any field. */
  readonly version: typeof SAVE_CONTEXT_VERSION;
  readonly owner: number | null;
  readonly planToken: string;
  readonly marks: HistoryMarks;
  readonly viewingCalls: boolean;
  readonly random: {
    readonly intent: number;
    readonly owner: number;
    /** Whether Choose outcomes is on for the connection, and whether the session's runner runs under its control. */
    readonly control: boolean;
    readonly bound: boolean;
    readonly settings: readonly (readonly [string, RandomNext])[];
    readonly history: RandomHistorySnapshot;
    readonly forgotAt: number;
  };
  readonly trace: { readonly on: boolean; readonly intent: number; readonly armed: boolean };
  /**
   * Whether the runner runs in its plan's debug form, and where that form's load stands (`DebugFormCell`, never
   * loading): its reference and whether a sidecar came with it, once loaded.
   */
  readonly form: {
    readonly debug: boolean;
    readonly cell:
      | { readonly kind: "empty" }
      | { readonly kind: "unavailable"; readonly reason: string }
      | { readonly kind: "available"; readonly reference: string; readonly sidecar: boolean };
  };
  /** The load that gave the plan's release build (`ArtifactReference`); `null` for a build held without one. */
  readonly release: { readonly origin: ArtifactOrigin; readonly reference: string } | null;
  /** Whether Step is armed on the runner: its next command stops at the first statement it reaches. */
  readonly stepping: boolean;
  /** The earliest revision an op may still be made from, inclusive (`PlayerRuntimeEngine.lowest`). */
  readonly lowest: number;
}

/** A session's save as Debug's recording takes it (`HostSession.capture`), at the revision its last reply published. */
export interface SaveCapture {
  readonly json: string;
  readonly revision: number;
  /** How many of the session's events the host had handed out: the events the save goes with. */
  readonly delivered: number;
  readonly context: SaveContext;
}

/** What a session's saves have cost since its last save. */
interface Spacing {
  workMs: number;
  requests: number;
  lastSaveMs: number;
  // The work its last save closed.
  closedMs: number;
  // The work of the request its last save followed, a part of `closedMs`.
  closingMs: number;
  // A save is due: the spacing reached its bound, or the session gave none when it was due.
  due: boolean;
}

/**
 * When Debug's recording takes a session's save (#3040, plan row 3): after a success reply was posted and its delivery
 * committed, at Start, and then once the work of the session's requests since its last save reaches four times that
 * save's time, at least 16 ms, or 128 requests. A request's work runs from its dispatch to its reply's commit. A session
 * that gives no save when one is due (`HostSession.capture`) keeps it due.
 */
export class SaveSpacing {
  readonly #sessions = new Map<string, Spacing>();
  /** The clock a request's work is measured on, from its dispatch (`settled`'s `dispatchedMs`). */
  readonly now: () => number;

  constructor(now = () => performance.now()) {
    this.now = now;
  }

  /**
   * The success reply of a request of session `id`, dispatched at `dispatchedMs`, committed; `introduced` when the
   * request made the session. Returns the session's save where one was due and the session gave it, else `null`.
   */
  settled(
    id: string,
    session: HostSession,
    dispatchedMs: number,
    introduced: boolean,
  ): SaveCapture | null {
    let spacing = this.#sessions.get(id);
    let sample = 0;
    if (spacing === undefined || introduced)
      this.#sessions.set(
        id,
        (spacing = { workMs: 0, requests: 0, lastSaveMs: 0, closedMs: 0, closingMs: 0, due: true }),
      );
    else {
      sample = this.now() - dispatchedMs;
      spacing.workMs += sample;
      spacing.requests += 1;
      spacing.due ||=
        spacing.workMs >= Math.max(16, 4 * spacing.lastSaveMs) || spacing.requests >= 128;
    }
    if (!spacing.due) return null;
    const started = this.now();
    const capture = session.capture?.() ?? null;
    if (capture === null) return null;
    spacing.lastSaveMs = this.now() - started;
    spacing.closedMs = spacing.workMs;
    spacing.closingMs = sample;
    spacing.workMs = 0;
    spacing.requests = 0;
    spacing.due = false;
    return capture;
  }

  /** Session `id` left the host. */
  retired(id: string): void {
    this.#sessions.delete(id);
  }

  /**
   * The work of session `id`'s requests between its save before the last one and the last one, in ms, and of the last
   * of them, which that save followed (#3040 comment 94112, clause 4).
   */
  work(id: string): { readonly work: number; readonly closing: number } {
    const spacing = this.#sessions.get(id);
    return { work: spacing?.closedMs ?? 0, closing: spacing?.closingMs ?? 0 };
  }
}
