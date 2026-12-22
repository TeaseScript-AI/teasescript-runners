import type { DebugPlace, ResumePlace } from "../../plan/instruction-places.js";
import type { PlanSourceLocation, StorageTypePlan } from "../../plan/model.js";
import type { DebugEventRow } from "../../runtime/debug/event-holds.js";
import type { DebugMarkRow, DebugUnitRow } from "../../runtime/debug/statement-stops.js";

export const GENERATED_TABLE_FORMAT = "teasescript-generated-table";
export const GENERATED_TABLE_VERSION = 1;
/** The generator's version: it moves when a form's output changes for a plan that form generated before (#4485). */
export const GENERATOR_VERSION = 90;

/**
 * What the stage gives for a compilation's plan: for one form and generator version, byte-equal for two with the same
 * JSON text, the debug form's when their compilations also recorded equal statements (`generateJavaScript`).
 */
export interface GeneratedProgram {
  /**
   * One ES module, whose default export is `program(rt)`, `rt` being one session's runtime library; the counted form's
   * is `program(rt, m)` and needs its host's `Meter`.
   */
  readonly module: string;
  readonly table: GeneratedTable;
}

/** An index into `GeneratedTable.places`. */
export type PlaceId = number;

/** A source place the module names: `instruction` is the plan's index, `file` the index of the file it stands in. */
export interface GeneratedPlace {
  readonly instruction: number;
  readonly file: number;
  readonly span: PlanSourceLocation;
}

/** JSON-safe; a reader validates it as outside data, since it travels beside the module. */
export interface GeneratedTable {
  readonly format: typeof GENERATED_TABLE_FORMAT;
  readonly version: typeof GENERATED_TABLE_VERSION;
  readonly generator: number;
  /** The interface level of the entries the module calls (`RUNTIME_ABI`), which a build load requires to be its own. */
  readonly runtimeAbi: number;
  /** The plan it was generated from, as Debug's source sidecar binds to it (`validatedPlanSha256`). */
  readonly planSha256: string;
  readonly places: readonly GeneratedPlace[];
  /** In plan order. `start`: the session's first instruction of the file; `entry`: where a goto or call enters it. */
  readonly files: readonly {
    readonly path: string;
    readonly start: PlaceId;
    readonly entry: PlaceId;
    readonly labels: readonly { readonly name: string; readonly place: PlaceId }[];
  }[];
  /** Author functions, by plan function ID. */
  readonly functions: readonly {
    readonly id: number;
    readonly name: string;
    readonly file: number;
    readonly entry: PlaceId;
    readonly global: boolean;
    readonly mayWait: boolean;
  }[];
  /** Timer, media and button blocks, by plan function ID; `createdBy` are the instructions that register them. */
  readonly blocks: readonly {
    readonly id: number;
    readonly handler: "timer" | "media" | "button";
    readonly file: number;
    readonly entry: PlaceId;
    readonly createdBy: readonly PlaceId[];
    readonly mayWait: boolean;
  }[];
  readonly speakers: readonly {
    readonly name: string;
    readonly file: number;
    readonly place: PlaceId;
  }[];
  readonly globals: readonly {
    readonly name: string;
    readonly file: number;
    readonly place: PlaceId;
  }[];
  /** The plan's, which a load of saved values is checked against. */
  readonly storageTypes: readonly StorageTypePlan[];
  /**
   * Present only when the module was generated under `unadmitted: "stop"` (`GenerationOptions`), a test instrument: a
   * reader refuses such a table unless a test asks for it. How the module was generated, no part of the save's
   * identity.
   */
  readonly unadmitted?: "stop";
  /**
   * Present only in the debug form (`GenerationOptions.form`): its marks, by mark ID (`statementMarks`), each with the
   * address a stop there saves, its event rows (`eventEdges`), always present, empty without one, the capability the
   * driver-only rows need (`TransferCleanupRow`), in every debug table, and its unit rows (`drawUnits`), always present,
   * empty without one.
   */
  readonly debug?: {
    readonly marks: readonly DebugMarkRow[];
    readonly events: readonly (DebugEventRow | TransferCleanupRow)[];
    readonly transferCleanup: true;
    readonly units: readonly DebugUnitRow[];
    readonly trace: true;
  };
}

/**
 * A row only the driver holds at (#4387): the destination of a file `goto`, a label `goto` or a file `end`, where it
 * holds only when that transfer's own cleanup committed an event. Its `resume` is the ordinary place of its role.
 */
export interface TransferCleanupRow {
  readonly role: "entry" | "label" | "completedCall";
  readonly resume: ResumePlace;
  readonly place: DebugPlace;
  readonly trigger: "transferCleanup";
}
