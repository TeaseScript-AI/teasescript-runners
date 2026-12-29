import { exactly, isRecord } from "../argument-checks.js";

/*
 * The run's lifecycle in the host (`advanceExportObservation`). One Playroom at a time owns the connection and its runs
 * are numbered upward, so a run begun retires every earlier one, also one whose begin the host never saw. A run's first
 * committed Playroom error stop is its incident.
 */

/** A Playroom error that stopped a session: its error name, its run and stop, and the session's observation then. */
export interface ExportIncident {
  readonly errorName: string;
  readonly run: number;
  readonly stop: number;
  /** The stopped session's revision and delivered event boundary; `null` for a run that failed before any session. */
  readonly revision: number | null;
  readonly eventsThrough: number | null;
}

/** The diagnostic identity a publication or a stop's acknowledgement carries: its run, and the stop it committed. */
export interface DiagnosticIdentity {
  readonly run: number | null;
  readonly stop: number | null;
}

/** The run's committed incident: what a publication carries beside its marks, `null` without one. */
export function runIncident(owner: ExportObservation, run: number | null): ExportIncident | null {
  return run === null ? null : (owner.runs.get(run)?.incident ?? null);
}

/** Whether `value` is a Playroom error stop's arguments: an error name, and whole run, stop and `retires` numbers. */
export function isStopArguments(value: unknown): value is StopArguments {
  return (
    isRecord(value) &&
    exactly(value, ["error", "run", "stop", "retires"]) &&
    typeof value.error === "string" &&
    Number.isSafeInteger(value.run) &&
    Number.isSafeInteger(value.stop) &&
    (value.retires === null || Number.isSafeInteger(value.retires))
  );
}

/**
 * Admits run `begin.run`: whether it is the live run, begun now or already. Every host message that names an
 * activation's run carries its begin (a Start's, an introduction's and Continue's handoff, a halt's and an incident's
 * stop arguments) and goes through here first, so whichever reaches the host first begins the run and a repeat of the
 * live run changes nothing. `false` for a run that ended (`retiredThrough`): its message has no effect.
 */
export function ensureRun(owner: ExportObservation, begin: RunBegin): boolean {
  const outcome = advanceExportObservation(owner, {
    kind: "beginRun",
    run: begin.run,
    retires: begin.retires,
  });
  return outcome.kind === "admitted";
}

/** What a host op of an ended run throws, before any effect: a late or retired activation's begin or incident. */
export class RetiredRunError extends Error {
  readonly code = "retired";
  constructor(run: number) {
    super(`Diagnostic run ${run} has ended.`);
    this.name = "RetiredRunError";
  }
}

/** An activation's run, which a Start, Continue's handoff or an introduction carries: its number, and the run it ends. */
export interface RunBegin {
  readonly run: number;
  readonly retires: number | null;
}

/** Whether `value` is a run's begin: whole numbers, `retires` `null` when no run ends. */
export function isRunBegin(value: unknown): value is RunBegin {
  return (
    isRecord(value) &&
    exactly(value, ["run", "retires"]) &&
    Number.isSafeInteger(value.run) &&
    (value.retires === null || Number.isSafeInteger(value.retires))
  );
}

/**
 * The arguments of a Playroom error stop (a halt, or `commitIncident` without a session): the validated error name, with
 * its run and stop identity, and the run its activation ends (`RunBegin`).
 */
export interface StopArguments extends RunBegin {
  readonly error: string;
  readonly stop: number;
}

/** What a session supplies as its latest observation: its run, revision and delivered event boundary. */
export interface SessionObservation {
  readonly run: number | null;
  readonly revision: number;
  readonly eventsThrough: number;
}

/** A held session as the owner observes it: its run, and its latest publication's observation. */
export interface ObservedSession {
  run: number | null;
  observation: SessionObservation | null;
}

interface Run {
  incident: ExportIncident | null;
}

/** The connection's export observation: its live runs, by their number, and how far runs ended. */
export class ExportObservation {
  readonly runs = new Map<number, Run>();
  /** The run the Playroom began last, while it lives: a session introduced now binds to it. */
  current: number | null = null;
  /** Every run through this number ended, begun or not; none of them begins again. */
  retiredThrough = 0;
}

export type Observation =
  /** A Start or a Continue began run `run`; `retires` is the Playroom's run before it, which ends. */
  | { readonly kind: "beginRun"; readonly run: number; readonly retires: number | null }
  /** A session was introduced in run `run` (a Start, a restore, Continue's handoff), before it publishes. */
  | { readonly kind: "bindSession"; readonly session: ObservedSession; readonly run: number | null }
  /** A session published `revision`, delivering its events through `eventsThrough`. */
  | {
      readonly kind: "publication";
      readonly session: ObservedSession;
      readonly revision: number;
      readonly eventsThrough: number;
    }
  /** A stop's halt arrived. */
  | { readonly kind: "stopRequested"; readonly stop: StopArguments }
  /** The work running at the stop settled: `session` is the stopped session's observation, or `null` without one. */
  | {
      readonly kind: "stopCommitted";
      readonly stop: StopArguments;
      readonly session: SessionObservation | null;
    }
  /** The Playroom retired run `run` (its disposal). */
  | { readonly kind: "retire"; readonly run: number };

export type ObservationOutcome =
  | { readonly kind: "recorded" }
  /** A begin or stop of a live run: what the adapter goes on with. */
  | { readonly kind: "admitted" }
  /** A begin, stop or commit of a run that ended: nothing changed. */
  | { readonly kind: "refused" }
  /** The run's incident after a commit: `null` when the run committed none. */
  | { readonly kind: "incident"; readonly incident: ExportIncident | null };

/**
 * Decides observation `observation` of `owner`. A stop of a run that ended is refused.
 */
export function advanceExportObservation(
  owner: ExportObservation,
  observation: Observation,
): ObservationOutcome {
  switch (observation.kind) {
    case "beginRun": {
      const { run } = observation;
      if (run <= owner.retiredThrough) return { kind: "refused" };
      if (run === owner.current) return { kind: "admitted" };
      // Runs are numbered upward and one Playroom owns the connection: a newer run ends every earlier one, the
      // activation's declared predecessor (`retires`) among them, begun or not.
      retireThrough(owner, run - 1);
      owner.runs.set(run, { incident: null });
      owner.current = run;
      return { kind: "admitted" };
    }
    case "bindSession": {
      observation.session.run = observation.run;
      return { kind: "recorded" };
    }
    case "publication": {
      const { session, revision, eventsThrough } = observation;
      session.observation = { run: session.run, revision, eventsThrough };
      return { kind: "recorded" };
    }
    case "stopRequested":
      return owner.runs.has(observation.stop.run) ? { kind: "admitted" } : { kind: "refused" };
    case "stopCommitted": {
      const { stop, session } = observation;
      // Rechecked at the commit: a run that ended while the stop's work settled commits nothing.
      const run = owner.runs.get(stop.run);
      if (run === undefined) return { kind: "refused" };
      run.incident ??= {
        errorName: stop.error,
        run: stop.run,
        stop: stop.stop,
        revision: session?.revision ?? null,
        eventsThrough: session?.eventsThrough ?? null,
      };
      return { kind: "incident", incident: run.incident };
    }
    case "retire": {
      retireThrough(owner, observation.run);
      return { kind: "recorded" };
    }
  }
}

/** Ends every run through `run`; a later, live run stays. */
function retireThrough(owner: ExportObservation, run: number): void {
  if (run <= owner.retiredThrough) return;
  owner.retiredThrough = run;
  for (const each of owner.runs.keys()) if (each <= run) owner.runs.delete(each);
  if (owner.current !== null && owner.current <= run) owner.current = null;
}
