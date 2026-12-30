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
 * The table of one generated program. The places of `openingInstructions`' `first` are registered first, since a file's
 * code may name none; places the code names follow as it registers them, and then those only the facts name. Equal
 * plans and equal registrations give equal tables.
 */
export class ProgramTable {
  readonly #plan: InstructionPlan;
  readonly #planSha256: string;
  readonly #facts: TableFacts | null;
  readonly #places: GeneratedPlace[] = [];
  /** Place IDs by instruction, then by a span's `so`, then by its `eo`: one place per span of an instruction. */
  readonly #placeIds: Map<number, Map<number, PlaceId>>[] = [];

  /**
   * `plan` is a validated plan; `planSha256` is its digest as `validatedPlanSha256` gives it. The places of `first`, an
   * equal plan's table, keep their IDs, and every other place follows them; its facts are this table's.
   */
  public constructor(
    plan: InstructionPlan,
    planSha256: string,
    first: { readonly places: readonly GeneratedPlace[]; readonly facts: TableFacts } | null = null,
  ) {
    this.#plan = plan;
    this.#planSha256 = planSha256;
    this.#facts = first?.facts ?? null;
    for (const { instruction, span } of first?.places ?? []) this.place(instruction, span);
    for (const instruction of openingInstructions(plan.files, plan.instructions).first)
      this.place(instruction);
  }

  /** The places registered so far, by their ID. */
  public get places(): readonly GeneratedPlace[] {
    return [...this.#places];
  }

  /** The place of `span` in instruction `index`, by default the instruction's own span; registered once. */
  public readonly place = (
    index: number,
    span: PlanSourceLocation = this.#plan.instructions[index]!.span,
  ): PlaceId => {
    const starts = (this.#placeIds[index] ??= new Map());
    let ends = starts.get(span.so);
    if (ends === undefined) starts.set(span.so, (ends = new Map()));
    let id = ends.get(span.eo);
    if (id === undefined) {
      id = this.#places.length;
      this.#places.push({ instruction: index, span });
      ends.set(span.eo, id);
    }
    return id;
  };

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
    const spans: PlanSourceLocation[][] = files.map(() => []);
    const add = (instruction: number, span: PlanSourceLocation) =>
      spans[analyses.flow.fileOf(instruction)]!.push(span);
    instructions.forEach(({ span }, at) => add(at, span));
    for (const { instruction, span } of this.#places) add(instruction, span);
    return {
      format: GENERATED_TABLE_FORMAT,
      version: GENERATED_TABLE_VERSION,
      generator: GENERATOR_VERSION,
      runtimeAbi: RUNTIME_ABI,
      planSha256: this.#planSha256,
      planVersion: this.#plan.version,
      facts,
      places: this.#places.map(({ instruction, span }) => {
        const own = instructions[instruction]!.span;
        return span.so === own.so && span.eo === own.eo
          ? instruction
          : { instruction, span: tableSpan(span) };
      }),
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
