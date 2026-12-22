import { byFrame } from "../../plan/instruction-places.js";
import { isScopeRecord } from "../snapshot/save-records.js";
import type { EventHold, EventHolds } from "../debug/event-holds.js";
import type { StatementStop, StatementStops } from "../debug/statement-stops.js";
import {
  type ChainCalls,
  type EndRequest,
  type GotoRequest,
  type LabelRequest,
  writeSlots,
} from "../entries/await.js";
import type { SessionState } from "../entries/library.js";
import { frameRegion, type GeneratedBuild, regionOf } from "./build.js";
import type { ChainFrame, GeneratedState, SlotValue } from "./chain.js";
import type { DebugEvents } from "./debug-events.js";
import type { DebugMarks } from "./debug-marks.js";
import type { RandomRootOperation } from "../random/random-control.js";
import type { GeneratedTrace } from "./trace-hooks.js";
import {
  bindOpenings,
  openScope,
  type RegionOpening,
  regionOpenings,
} from "./variable-previews.js";

// A session's statement stops and event holds in a debug build (ADR 0027 decisions 3 and 4; #3027): `d` in
// `program(rt, d)`, which its regions ask at each mark and event row (`../debug/statement-stops.ts`,
// `../debug/event-holds.ts`), the driver's own holds, and the handshake the driver checks a stop or a hold by.

/** `step` stops at every mark, `run` at none, `event` (Step to event, while it runs) once an event is committed. */
type StepIntent = "step" | "run" | "event";

/** The command a draw paused in a drive interrupted, by what Step was armed for, which resuming finishes. */
export type PausedCommand = Extract<RandomRootOperation, "run" | "step" | "stepToEvent">;
const PAUSED: Readonly<Record<StepIntent, PausedCommand>> = {
  run: "run",
  step: "step",
  event: "stepToEvent",
};
const RESUMED: Readonly<Record<PausedCommand, StepIntent>> = {
  run: "run",
  step: "step",
  stepToEvent: "event",
};

/**
 * A session's author units while a control may pause (#3027, step 6): `ask` and `unit` end the unit that runs at every
 * mark and unit row, and stop at one whose instruction starts a unit; where Step does not stop there, the driver goes on
 * at once (`passing`) and the unit begins.
 */
export interface StatementUnitHooks {
  /** Ends the unit that runs, if any; whether the statement at `mark` starts a unit. */
  ask(mark: number): boolean;
  /** Ends the unit that runs, if any; whether the instruction of unit row `unit` starts a unit. */
  unit(unit: number): boolean;
}

/**
 * The statement stops, event holds and unit rows of one session. `ask` and `event` answer by `intent` and, under
 * `event`, by whether the operation's event list holds an event, `unit` only for an author's unit; `stop`, `hold` or
 * `keep` takes only a `true` answer, in the same region entry, for the running frame, and returns `token` or
 * `holdToken`. Nothing here is saved; the host reads `intent` as whether Step is armed (`stepping`).
 */
export class SessionStops implements StatementStops, EventHolds {
  public intent: StepIntent = "run";
  /** The mark `ask` answered `true` for, which no `stop` has taken yet; else `null`. */
  public asked: number | null = null;
  /** The event row `event` answered `true` for, which no `hold` has taken yet; else `null`. */
  public askedRow: number | null = null;
  /** The unit row `unit` answered `true` for, which no `keep` has taken yet; else `null`. */
  public askedUnit: number | null = null;
  /** The frame `stop` stopped or `hold` held and the token it gave, which the driver has not received yet; else `null`. */
  public taken: { readonly frame: ChainFrame; readonly token: StatementStop | EventHold } | null =
    null;
  public readonly token: StatementStop;
  public readonly holdToken: EventHold;
  /** While a resumed Step to event finishes, whether its paused command had committed an event. */
  public committedBefore = false;
  /** The session's author units while the running operation's control may pause; else `null`. */
  public units: StatementUnitHooks | null = null;
  /** Whether the stop `ask` or `unit` last answered only puts the frame at its mark or row for a unit, the command going on. */
  public passing = false;
  /** The value trace of the running operation (#3027 step 7), `d.trace`, which a region reads once at its entry. */
  public trace: GeneratedTrace | null = null;
  /** The opener (`kind:at`, as `Variable["scope"]`) of each place `scope` was given, by place; `null` for none. */
  readonly #openers: (string | null)[] = [];
  /** Each region's scopes `bind` binds (`regionOpenings`), by region number (`frameRegion`), made at its first entry. */
  readonly #regionOpenings = new Map<number, readonly RegionOpening[]>();

  public constructor(
    private readonly marks: DebugMarks,
    private readonly events: DebugEvents,
    private readonly build: Pick<
      GeneratedBuild<unknown>,
      "instructionRegions" | "awaits" | "places" | "plan" | "regionSlots"
    >,
    private readonly calls: ChainCalls,
    private readonly state: Pick<SessionState<GeneratedState>, "snapshot" | "events">,
  ) {
    // EVIDENCE: `StatementStop` is an opaque brand; this frozen object is the one value this session returns as it.
    this.token = Object.freeze({}) as StatementStop;
    // EVIDENCE: `EventHold` is an opaque brand; this frozen object is the one value this session returns as it.
    this.holdToken = Object.freeze({}) as EventHold;
  }

  public ask(mark: number): boolean {
    if (this.calls.region === 0)
      throw new Error("A statement stop was asked for while no region runs.");
    if (!Number.isSafeInteger(mark) || this.marks.marks[mark] === undefined)
      throw new Error(
        `A region asked to stop at mark ${String(mark)}, which the table does not have.`,
      );
    const starts = this.units?.ask(mark) === true;
    if (this.intent === "run" || (this.intent === "event" && !this.committed())) {
      if (!starts) return false;
      this.passing = true;
    }
    // One stop per region entry: the driver receives it before the next entry asks.
    if (
      this.asked !== null ||
      this.askedRow !== null ||
      this.askedUnit !== null ||
      this.taken !== null
    )
      throw new Error(`A region asked to stop at mark ${mark} after asking for or taking a stop.`);
    this.asked = mark;
    return true;
  }

  public stop(frame: ChainFrame, mark: number, values: readonly SlotValue[]): StatementStop {
    if (this.asked !== mark)
      throw new Error(`A region stopped at mark ${mark}, which it was not asked to stop at.`);
    this.running(frame);
    const row = this.marks.marks[mark]!;
    if (this.build.instructionRegions[row.instruction] !== frameRegion(frame))
      throw new Error(`A region stopped at mark ${mark}, which is not of its region.`);
    writeSlots(frame, values);
    frame.place = row.place;
    this.asked = null;
    this.taken = { frame, token: this.token };
    return this.token;
  }

  /**
   * A scope opened at `place` (a scope block's `enterScope`, a loop round's `loopStart`) in the
   * running frame, also without a trace: that opening's variables get an identity of their own in the Variables view and
   * the trace (`openScope`). `record` is the opening's live shared record, created before the call, which takes the
   * same identity there (#3027 step 7). A place that opens no scope is a defect of the region.
   */
  public scope(place: number, record?: unknown): void {
    if (this.calls.region === 0) throw new Error("A scope was opened while no region runs.");
    let opener = this.#openers[place];
    if (opener === undefined) {
      const instruction = Number.isSafeInteger(place)
        ? this.build.places[place]?.instruction
        : undefined;
      const kind =
        instruction === undefined ? undefined : this.build.plan.instructions[instruction]?.kind;
      opener =
        kind === "enterScope"
          ? `scope:${instruction}`
          : kind === "loopStart"
            ? `loop:${instruction}`
            : null;
      this.#openers[place] = opener;
    }
    if (opener === null)
      throw new Error(`A region opened a scope at place ${String(place)}, which opens none.`);
    // A record that is none fails the trace, never the play: the opening still numbers the frame's opener.
    const shared = record === undefined || isScopeRecord(record) ? record : undefined;
    if (shared !== record)
      this.trace?.fail(`A region opened a scope at place ${String(place)} with no record.`);
    openScope(this.calls.chain[this.calls.chain.length - 1]!, opener, shared);
  }

  /**
   * Binds the scopes whose records `frames` hold to their openings (`bindOpenings`): a function's or block's frame at
   * its entry, before its region runs, and every frame of a restored or forked chain before its first read.
   */
  public bind(frames: readonly ChainFrame[]): void {
    for (const frame of frames) {
      const region = frameRegion(frame);
      let scopes = this.#regionOpenings.get(region);
      if (scopes === undefined)
        this.#regionOpenings.set(
          region,
          (scopes = regionOpenings(this.build.regionSlots(regionOf(frame)))),
        );
      bindOpenings(scopes, frame);
    }
  }

  /**
   * A unit row is no stop (#3027): it answers `true` only where its instruction starts an author's unit, and the region
   * then leaves through `keep` as for a passing stop, the driver going on at once. A row the table does not have is a
   * defect of the region.
   */
  public unit(unit: number): boolean {
    if (this.calls.region === 0) throw new Error("A unit row was asked for while no region runs.");
    if (!Number.isSafeInteger(unit) || this.marks.units[unit] === undefined)
      throw new Error(
        `A region asked to stand at unit row ${String(unit)}, which the table does not have.`,
      );
    if (this.units?.unit(unit) !== true) return false;
    if (
      this.asked !== null ||
      this.askedRow !== null ||
      this.askedUnit !== null ||
      this.taken !== null
    )
      throw new Error(
        `A region asked to stand at unit row ${unit} after asking for or taking a stop.`,
      );
    this.passing = true;
    this.askedUnit = unit;
    return true;
  }

  public keep(frame: ChainFrame, unit: number, values: readonly SlotValue[]): StatementStop {
    if (this.askedUnit !== unit)
      throw new Error(`A region stood at unit row ${unit}, which it was not asked to stand at.`);
    this.running(frame);
    const row = this.marks.units[unit]!;
    if (this.build.instructionRegions[row.instruction] !== frameRegion(frame))
      throw new Error(`A region stood at unit row ${unit}, which is not of its region.`);
    writeSlots(frame, values);
    frame.place = row.place;
    this.askedUnit = null;
    this.taken = { frame, token: this.token };
    return this.token;
  }

  public event(row: number): boolean {
    if (this.calls.region === 0)
      throw new Error("An event hold was asked for while no region runs.");
    const known = Number.isSafeInteger(row) ? this.events.rows[row] : undefined;
    if (known === undefined)
      throw new Error(
        `A region asked to hold at event row ${String(row)}, which the table does not have.`,
      );
    const { region } = known.ordinary;
    if ((region.kind === "root" ? -1 - region.file : region.functionId) !== this.calls.region)
      throw new Error(`A region asked to hold at event row ${row}, which is not of its region.`);
    if (known.trigger !== undefined)
      throw new Error(
        `A region asked to hold at event row ${row}, where only the driver holds after a transfer's cleanup.`,
      );
    if (this.intent !== "event" || !this.committed() || !this.holdable(row)) return false;
    if (
      this.asked !== null ||
      this.askedRow !== null ||
      this.askedUnit !== null ||
      this.taken !== null
    )
      throw new Error(
        `A region asked to hold at event row ${row} after asking for or taking a stop.`,
      );
    this.askedRow = row;
    return true;
  }

  public hold(frame: ChainFrame, row: number, values: readonly SlotValue[]): EventHold {
    if (this.askedRow !== row)
      throw new Error(`A region held at event row ${row}, which it was not asked to hold at.`);
    this.running(frame);
    writeSlots(frame, values);
    frame.place = this.events.rows[row]!.place;
    this.askedRow = null;
    this.taken = { frame, token: this.holdToken };
    return this.holdToken;
  }

  /**
   * Whether the command ends at the driver's turn, after a waiting session's catch-up and before a block may start
   * (#4388): once an event is committed, at a running top frame standing at one event row's `resume` where it is
   * holdable, held there; when the session waits; or at an await its last settlement settled.
   */
  public endsTurn(top: ChainFrame): boolean {
    if (this.intent !== "event" || !this.committed()) return false;
    const { status, lastSettlement } = this.state.snapshot;
    if (status === "waiting") return true;
    if (status !== "running" || top.place < 0) return false;
    const row = this.events.at(top.place);
    if (row !== null && this.holdable(row)) {
      top.place = this.events.rows[row]!.place;
      return true;
    }
    return byFrame(this.build.awaits).has(top.place) && lastSettlement?.place === top.place;
  }

  /**
   * Whether Step to event's command ends at the destination `top` a transfer just installed, in the driver's turn that
   * took it (#4476): only when the transfer's own cleanup committed an event, held at the row of the transfer's role at
   * `top`'s place, with `trigger` or without, where holdable. No row is no hold; the next turn's `endsTurn` goes on.
   */
  public transferHold(top: ChainFrame, transfer: GotoRequest | EndRequest | LabelRequest): boolean {
    if (this.intent !== "event" || !transfer.cleanupCommitted) return false;
    const role = "goto" in transfer ? "entry" : "label" in transfer ? "label" : "completedCall";
    const row = this.events.cleanupAt(role, top.place);
    if (row === null || !this.holdable(row)) return false;
    top.place = this.events.rows[row]!.place;
    return true;
  }

  /** The command a draw that pauses now interrupts. */
  public pausedCommand(): PausedCommand {
    return PAUSED[this.intent];
  }

  /**
   * Arms the session again as the paused `command` was, with whether it had committed an event, for `finish`, which
   * resuming runs; after a Step to event, Step stays armed.
   */
  public resume<T>(command: PausedCommand, eventsBefore: boolean, finish: () => T): T {
    this.intent = RESUMED[command];
    this.committedBefore = eventsBefore;
    try {
      return finish();
    } finally {
      this.committedBefore = false;
      if (command === "stepToEvent") this.intent = "step";
    }
  }

  /** The row of the event hold the top frame of a running session stands at; else `null`. */
  public heldRow(top: ChainFrame | undefined): number | null {
    if (this.state.snapshot.status !== "running" || top === undefined) return null;
    return byFrame(this.events.byPlace).get(top.place) ?? null;
  }

  /**
   * Takes the hold `top` stands at, if any: its frame goes on at the row's `resume`, where the driver's next turn starts
   * what is due before the region runs.
   */
  public release(top: ChainFrame | undefined): void {
    const row = this.heldRow(top);
    if (row !== null) top!.place = this.events.rows[row]!.resume;
  }

  /**
   * Whether a hold at `row` is one a save reads back (#4388): the session runs; at an `await` row its last settlement is
   * that await's own; at any other, no answer's handoff is held.
   */
  private holdable(row: number): boolean {
    const { status, lastSettlement, interactionResultHandoff } = this.state.snapshot;
    if (status !== "running") return false;
    const { role, resume } = this.events.rows[row]!;
    return role === "await" ? lastSettlement?.place === resume : interactionResultHandoff === null;
  }

  private committed(): boolean {
    return this.committedBefore || this.state.events.length > 0;
  }

  private running(frame: ChainFrame): void {
    if (this.calls.region === 0 || frame !== this.calls.chain.at(-1))
      throw new Error("A region stopped a frame other than the running one.");
  }
}
