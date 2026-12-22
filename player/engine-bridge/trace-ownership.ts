import { RuntimeDebugContext } from "../../src/playback.js";
import type { TraceDelivery } from "../runtime/runtime-adapter.js";
import type { TracingIntent } from "./connection-state.js";
import type { DeliveryOwner } from "./delivery.js";

/*
 * Which held session Debug's value trace records on a connection (#3027 step 7, design report 51456): one active epoch,
 * which a session's commands reach only through its `SessionTrace` (`deliver`), and one-shot restores (`restart`). No
 * publication holds a recorder, so off and a session leaving release its history; a view reads the trace only for the
 * session that owns the active epoch.
 */

/** The epoch that records now: whose it is, its recorder, and the wire epochs before the recorder's first. */
interface ActiveTrace {
  readonly owner: SessionTrace;
  readonly recorder: RuntimeDebugContext;
  readonly offset: number;
}

/** What a view of a session reads of the trace: the active recorder, the wire epoch's offset and the trace's ID. */
export interface OwnedTrace {
  readonly recorder: RuntimeDebugContext;
  readonly offset: number;
  readonly id: number;
}

export class ConnectionTrace {
  /** The serial of the newest tracing intent applied (`align`); `0` before any. */
  #intent = 0;
  /** Counts the times tracing went on: the trace's ID while it is on (`traceId`). */
  #id = 0;
  #on = false;
  #active: ActiveTrace | null = null;
  /** The wire epoch of the last epoch no session owns any more, from which the next one counts on. */
  #released = 0;
  /** Each session a `restartTrace` armed, with the trace's ID it was armed under: valid while that ID is on. */
  readonly #restores = new WeakMap<SessionTrace, number>();
  readonly #delivery: DeliveryOwner;

  constructor(delivery: DeliveryOwner) {
    this.#delivery = delivery;
  }

  get intent(): number {
    return this.#intent;
  }

  /** Whether Debug traces now, which brings a session into its debug form (`HeldSession.sessionForOperation`). */
  get on(): boolean {
    return this.#on;
  }

  /** Whether a `restartTrace` armed `session` under the trace on now: its next anchored command restarts the trace. */
  armed(session: SessionTrace): boolean {
    return this.#on && this.#restores.get(session) === this.#id;
  }

  /**
   * Follows the Playroom's newest tracing intent; one older than the newest applied does nothing, so a change still queued
   * never undoes a newer one. Off drops the active epoch, and invalidates every armed restore, whose stamp names the
   * trace's ID; on again begins an empty trace under a new ID, and an intent that keeps it on keeps it. Returns the
   * trace's ID now, or `null` while off.
   */
  align({ on, intent }: TracingIntent): number | null {
    if (intent > this.#intent) {
      this.#intent = intent;
      if (on !== this.#on) {
        this.#on = on;
        this.#active = null;
        this.#released = 0;
        if (on) this.#id += 1;
      }
    }
    return this.#on ? this.#id : null;
  }

  /** A new session's identity on this connection, before its first command runs: what its runner is delivered. */
  session(): SessionTrace {
    return new SessionTrace(this);
  }

  /**
   * Continue's `restartTrace` for `session`: the intent aligns first, and an on intent that is the newest arms `session`'s
   * next anchored command to begin a `restore` epoch. An older intent arms nothing.
   */
  restart(session: SessionTrace, tracing: TracingIntent): void {
    this.align(tracing);
    if (tracing.on && tracing.intent === this.#intent) this.#restores.set(session, this.#id);
  }

  /** What a view of `session` reads: the active epoch where `session` owns it, else `null` (viewed untraced). */
  ownedBy(session: SessionTrace): OwnedTrace | null {
    const active = this.#active;
    return !this.#on || active?.owner !== session
      ? null
      : { recorder: active.recorder, offset: active.offset, id: this.#id };
  }

  /**
   * Runs one of `session`'s commands with its trace: the active recorder where `session` owns it and has no armed
   * restore, else a fresh one (a `restore` epoch where armed), which becomes the active epoch once the runtime anchored
   * it, and is dropped otherwise, the active epoch and the armed restore staying as they were. A promotion is its op's:
   * a delivery that fails undoes it (`delivery.ts`), so a Start whose reply is not posted leaves the epoch as it was.
   */
  deliver<R>(
    session: SessionTrace,
    command: (debugTrace: RuntimeDebugContext | undefined) => R,
  ): R {
    if (!this.#on) return command(undefined);
    const active = this.#active;
    const restoring = this.#restores.get(session) === this.#id;
    if (active?.owner === session && !restoring) return command(active.recorder);
    const candidate = new RuntimeDebugContext();
    if (restoring) candidate.reset("restore");
    try {
      return command(candidate);
    } finally {
      if (candidate.status().rngAnchorState !== null) this.#promote(session, candidate, restoring);
    }
  }

  /**
   * `session` leaves the connection (released, deleted or undone, `OwnedMap`'s retirement): its epoch's history goes with
   * it, the wire epoch counting on from it, and so does its armed restore.
   */
  retire(session: SessionTrace): void {
    if (this.#active?.owner === session) {
      this.#released = this.#epochNow();
      this.#active = null;
    }
    this.#restores.delete(session);
  }

  /** `session` was stopped (`halt`): an armed restore it can no longer take goes; its epoch stays readable. */
  stopped(session: SessionTrace): void {
    this.#restores.delete(session);
  }

  /** The wire epoch now: the active one's, or the last released one's. */
  #epochNow(): number {
    const active = this.#active;
    return active === null ? this.#released : active.offset + active.recorder.status().epoch;
  }

  #promote(session: SessionTrace, recorder: RuntimeDebugContext, restored: boolean): void {
    const previous = this.#active;
    const released = this.#released;
    const id = this.#id;
    const entry: ActiveTrace = { owner: session, recorder, offset: this.#epochNow() };
    // The undo is owned first: a delivery the owner refuses (a closed connection) installs nothing.
    this.#delivery.own(this.#delivery.scope(), () => {
      // Within the failed op only `session`'s own retirement (a Start's session undone) can have dropped `entry`.
      if (this.#active !== entry && this.#active !== null) return;
      this.#active = previous;
      this.#released = released;
      if (restored) this.#restores.set(session, id);
    });
    this.#active = entry;
    if (restored) this.#restores.delete(session);
  }
}

/** A held session's identity for the trace, carried through its fork into the debug form; its runner's delivery. */
export class SessionTrace implements TraceDelivery {
  readonly #connection: ConnectionTrace;

  constructor(connection: ConnectionTrace) {
    this.#connection = connection;
  }

  run<R>(command: (debugTrace: RuntimeDebugContext | undefined) => R): R {
    return this.#connection.deliver(this, command);
  }
}
