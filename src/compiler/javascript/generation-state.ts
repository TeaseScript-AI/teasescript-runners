import type { ResumePlace } from "../../plan/instruction-places.js";
import type { CompiledFunctionDefinition, InstructionPlan } from "../../plan/model.js";
import type { RegionSlot } from "../../plan/slot-order.js";
import type { SlotLifetimes } from "../../plan/variable-initialization.js";
import type { ConstantPool } from "./entries.js";
import type { OperandLabels } from "./expressions.js";
import type { Look } from "./model.js";
import type { PlanNames } from "../../plan/names.js";
import type { ProgramTable } from "./places.js";
import type { Positions } from "./resume-dispatch.js";
import type { EventEdges } from "./event-edges.js";
import type { PlanRegion } from "../../plan/resume-rows.js";
import type { PlanWaits } from "../../plan/waits.js";
import type { SharedRow } from "../../plan/plan-analyses.js";

/** What generating one plan's code reads and adds to, in the root region being written. */
export interface Generation {
  readonly plan: InstructionPlan;
  /** The region being written: a file's root, or an author function's. */
  readonly region: PlanRegion;
  /**
   * Each author function by its ID, with its region's frame slots (`regionSlots`) and each parameter's frame slot, `null`
   * for one a block shares.
   */
  readonly callees: ReadonlyMap<
    number,
    {
      readonly definition: CompiledFunctionDefinition;
      readonly slots: readonly RegionSlot[];
      readonly parameterSlots: readonly (number | null)[];
    }
  >;
  /** Each author call's arguments by its instruction (`callArguments`). */
  readonly calls: ReadonlyMap<number, CallArguments>;
  readonly names: PlanNames;
  readonly table: ProgramTable;
  /**
   * The region's frame slots (`regionSlots`), and each one's name by what it holds: `variable:<id>`,
   * `temporary:<id>` (`ExpressionContext`), or `loop:<loopId>:<part>`, a loop's state.
   */
  readonly slots: readonly RegionSlot[];
  readonly frameSlots: ReadonlyMap<string, string>;
  /** Each variable's index in `slots`, a prepared reference's `K.slot`. */
  readonly variableSlots: ReadonlyMap<number, number>;
  /** Each loop's state slots, by its ID, which its exit unsets. */
  readonly loopSlots: ReadonlyMap<number, readonly string[]>;
  /**
   * Each variable a block shares, which has no frame slot, by ID: the code of the record whose field it is (its frame's
   * record slot, or in a block `fr.captures[k]`, resolved when first asked), and the slot to unset where its scope
   * ends, if this frame's.
   */
  readonly records: ReadonlyMap<number, SharedField>;
  /** The record slot each scope block's `enterScope` and each loop's `loopStart` of the region opens, by its index. */
  readonly openers: ReadonlyMap<number, string>;
  /** Each block, by its ID, with the variables it shares (one row for all blocks of a play). */
  readonly shares: ReadonlyMap<number, SharedRow>;
  readonly waits: PlanWaits;
  /** Where each slot's lifetime ends (`slotLifetimes`), the plan's fact by which generated code unsets slots. */
  readonly lifetimes: SlotLifetimes;
  readonly labels: OperandLabels;
  /**
   * The most expression slots an instruction of the region uses, which its function declares once
   * (`fileExpression`).
   */
  expressionSlots: number;
  /** How many expression blocks have a label so far, which numbers the next. */
  blockLabels: number;
  /** Each consumer of a handed-off result, by its instruction, and the place `Q` of its release after it (`handOff`). */
  readonly boundaries: Map<number, ResumePlace>;
  /**
   * The boundaries met so far that end a construct holding no entered place, so no switch of its own: the walk writes
   * their case where the sequence around the construct goes on, as a destination's.
   */
  readonly ending: Set<ResumePlace>;
  /** The await's resume place `R` of each handed-off temporary whose consumer `handOff` accepted, by the temporary. */
  readonly handoffs: Map<number, ResumePlace>;
  readonly dispatches: boolean;
  /** The scale of the region's `case` labels and dispatch: the places, or the debug form's positions. */
  readonly positions: Positions;
  /** Whether the code is the counted form's, which tells its host's meter what runs (`meter.ts`). */
  readonly counted: boolean;
  /** The counted form's expressions whose values it tells its meter, in the order written; `null` in another form. */
  readonly looks: Look[] | null;
  /** In the debug form, each mark's number among the stops (`StatementStops`) by its position; else `null`. */
  readonly marks: ReadonlyMap<number, number> | null;
  /** In the debug form, each unit row's index in `debug.units` by its position, a mark's (`drawUnits`); else `null`. */
  readonly units: ReadonlyMap<number, number> | null;
  /** In the debug form, its event rows and the holds the regions write (`eventEdges`); else `null`. */
  readonly events: EventEdges | null;
  /** The event rows whose hold a region has written (`holdCode`), which every boundary and await row needs once. */
  readonly holdsWritten: Set<number>;
  /**
   * The resume places a block may start at whose case the construct walk writes where it reaches them, not their
   * instruction: both ways of a `"way"` head (`wayPlaces`) and the place after a default's bind.
   */
  readonly destinations: ReadonlySet<ResumePlace>;
  /** `destinations` on the scale of `positions`. */
  readonly destinationPositions: ReadonlySet<number>;
  /** What adds a constant to the plan's pool, `K` in the module (`constantCode`). */
  readonly pool: ConstantPool;
  /** Whether a form not built yet becomes `rt.unadmitted(K, P)` (`GenerationOptions`). */
  readonly stop: boolean;
  /** The temporaries that hold a prepared message's speaker. */
  readonly contextualTemporaries: ReadonlySet<number>;
  /** The temporaries that hold a prepared reference, each as `referenceHandles` describes it. */
  readonly handles: ReadonlyMap<number, Handle>;
  /** The instructions that write a variable a prepared reference still to be read is rooted at (`heldRootWrites`). */
  readonly held: ReadonlySet<number>;
  /** The prepared references whose variable no author call and no block changes (`callFixedReferences`). */
  readonly fixed: ReadonlySet<number>;
}

/**
 * A shared variable's field: its record's code, its name, the record slot its scope's end unsets, if any, and whether
 * a block shares it with its creator, which bound it before the block was created.
 */
export interface SharedField {
  readonly record: string;
  readonly name: string;
  readonly ends: string | null;
  readonly inherited: boolean;
}

/** A prepared reference's handle: whether its root keeps a copy (`continuationAnalysis`) and is a speaker's name alone. */
export interface Handle {
  readonly keepsRoot: boolean;
  readonly speaker: boolean;
  /** Whether it holds a compound assignment's current value (`currentValueTemporaries`). */
  readonly currentValue: boolean;
  /** Its `prepareReference`'s instruction. */
  readonly at: number;
  /** The name where its path is a name alone, else `null`. */
  readonly name: string | null;
}

/** An author call's arguments by the number of their parameter among the callee's. */
export interface CallArguments {
  /** In the order the call writes and evaluates them. */
  readonly written: readonly number[];
  /**
   * Each argument by its number in `written`, in the parameters' order, in which `rt.call` takes them; `null` where that
   * is the order they are written in.
   */
  readonly order: readonly number[] | null;
  /** The parameters in their own order. */
  readonly supplied: readonly number[];
}
