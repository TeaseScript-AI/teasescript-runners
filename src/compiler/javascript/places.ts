import {
  type DebugRows,
  GENERATED_TABLE_FORMAT,
  GENERATED_TABLE_VERSION,
  type GeneratedTable,
  openingInstructions,
} from "../../plan/generated-table.js";
import type { InstructionPlan, PlanSourceLocation } from "../../plan/model.js";
import type { PlanAnalyses } from "../../plan/plan-analyses.js";
import type { TableFacts } from "../../plan/program-facts.js";
import { spanLines, tableSpan } from "../../plan/table-spans.js";
import { tableFacts } from "../../plan/write-program-facts.js";
// The interface level of the entries the module calls, read without loading them.
import { RUNTIME_ABI } from "../../runtime/entries/abi.js";
import { GENERATOR_VERSION, type PlaceId } from "./model.js";

/** A source place the module names: an instruction of the plan, and its span or an operand's. */
export interface GeneratedPlace {
  readonly instruction: number;
  readonly span: PlanSourceLocation;
}

/**
 * The places of one plan that its programs' modules name, by their ID: the order in which `place` first got each. Nothing
 * it gives out leads back to what it holds, so a place stays what it was given for, whatever a writer of the table does.
 */
export class PlaceRegistry {
  readonly #given: (GeneratedPlace & { readonly id: PlaceId })[] = [];
  /** The same, by instruction, then by a span's `so`, then by its `eo`: one place per span of an instruction. */
  readonly #bySpan: Map<number, Map<number, GeneratedPlace & { readonly id: PlaceId }>>[] = [];

  /** The ID of `span` in `instruction`, the next one where it has none yet; `span` is the frozen plan's own. */
  public place(instruction: number, span: PlanSourceLocation): PlaceId {
    const starts = (this.#bySpan[instruction] ??= new Map());
    let ends = starts.get(span.so);
    if (ends === undefined) starts.set(span.so, (ends = new Map()));
    let given = ends.get(span.eo);
    if (given === undefined) {
      given = { id: this.#given.length, instruction, span };
      this.#given.push(given);
      ends.set(span.eo, given);
    }
    return given.id;
  }

  /** How many places have an ID, from 0. */
  public get count(): number {
    return this.#given.length;
  }

  /** The ID that `instruction` and exactly `span` have, if any. */
  public idOf(instruction: number, span: PlanSourceLocation): PlaceId | undefined {
    const given = this.#bySpan[instruction]?.get(span.so)?.get(span.eo);
    return given !== undefined && sameSpan(given.span, span) ? given.id : undefined;
  }

  /** Whether `id` is that of `instruction` and exactly `span`. */
  public holds(id: PlaceId, { instruction, span }: GeneratedPlace): boolean {
    const given = this.#given[id];
    return given?.instruction === instruction && sameSpan(given.span, span);
  }

  /** A list of its own of the places, by their ID. */
  public list(): GeneratedPlace[] {
    return this.#given.map(({ instruction, span }) => ({ instruction, span }));
  }
}

/**
 * The table of one generated program. The places of `openingInstructions`' `first` are registered first, since a file's
 * code may name none; places the code names follow as it registers them, and then those only the facts name. Equal
 * plans and equal registrations give equal tables.
 */
export class ProgramTable {
  readonly #plan: InstructionPlan;
  readonly #planSha256: string;
  readonly #facts: TableFacts | null;
  /** The places registered so far. */
  public readonly places: PlaceRegistry;
  /** Those of the plan's fixed values, by the value's index in place of an instruction. */
  public readonly fixedPlaces = new PlaceRegistry();

  /**
   * `plan` is a validated plan; `planSha256` is its digest as `validatedPlanSha256` gives it. `first` is what another
   * table of the plan was written from: this one goes on with its places, and its facts are this table's.
   */
  public constructor(
    plan: InstructionPlan,
    planSha256: string,
    first: { readonly places: PlaceRegistry; readonly facts: TableFacts } | null = null,
  ) {
    this.#plan = plan;
    this.#planSha256 = planSha256;
    this.#facts = first?.facts ?? null;
    this.places = first?.places ?? new PlaceRegistry();
    for (const instruction of openingInstructions(plan.files, plan.instructions).first)
      this.place(instruction);
  }

  /** The place of `span` in instruction `index`, by default the instruction's own span; registered once. */
  public readonly place = (
    index: number,
    span: PlanSourceLocation = this.#plan.instructions[index]!.span,
  ): PlaceId => this.places.place(index, span);

  /** The place of `span` in fixed value `index`, in a list of their own; registered once. */
  public readonly fixedPlace = (index: number, span: PlanSourceLocation): PlaceId =>
    this.fixedPlaces.place(index, span);

  /**
   * The table with the places registered so far and the facts of `analyses`, the plan's; `unadmitted`, the generation's
   * option, which only `"stop"` writes, and `debug`, the debug form's part.
   */
  public table(
    analyses: PlanAnalyses,
    { unadmitted, debug }: Pick<GeneratedTable, "unadmitted"> & { readonly debug?: DebugRows } = {},
  ): GeneratedTable {
    const facts = this.#facts ?? tableFacts(analyses, this.place);
    const { instructions, files } = this.#plan;
    const places = this.places.list();
    const spans: PlanSourceLocation[][] = files.map(() => []);
    const add = (instruction: number, span: PlanSourceLocation) =>
      spans[analyses.flow.fileOf(instruction)]!.push(span);
    instructions.forEach(({ span }, at) => add(at, span));
    for (const { instruction, span } of places) add(instruction, span);
    const fixed = this.fixedPlaces.list().map(({ instruction: value, span }) => {
      const { file } = this.#plan.fixed[value]!;
      spans[file]!.push(span);
      return { file, span: tableSpan(span) };
    });
    return {
      format: GENERATED_TABLE_FORMAT,
      version: GENERATED_TABLE_VERSION,
      generator: GENERATOR_VERSION,
      runtimeAbi: RUNTIME_ABI,
      planSha256: this.#planSha256,
      planVersion: this.#plan.version,
      facts,
      places: places.map(({ instruction, span }) => {
        const own = instructions[instruction]!.span;
        return span.so === own.so && span.eo === own.eo
          ? instruction
          : { instruction, span: tableSpan(span) };
      }),
      fixed,
      // (Debug's marks start and end where instructions do, so they name no further line)
      spanLines: spans.map((each) => spanLines(each)),
      ...(unadmitted === undefined ? {} : { unadmitted }),
      ...(debug === undefined
        ? {}
        : {
            debug: {
              ...debug,
              marks: debug.marks.map((mark) => ({ ...mark, span: tableSpan(mark.span) })),
            },
          }),
    };
  }
}

/** Whether two spans are one, by the names every span has: most of what a table's facts hold is spans. */
export function sameSpan(left: PlanSourceLocation, right: PlanSourceLocation): boolean {
  return (
    left.so === right.so &&
    left.eo === right.eo &&
    left.sl === right.sl &&
    left.sc === right.sc &&
    left.el === right.el &&
    left.ec === right.ec
  );
}
