import type { PlanControlFlow } from "../../plan/control-flow.js";
import type { DebugRows } from "../../plan/generated-table.js";
import type { InstructionPlan } from "../../plan/model.js";
import { statementUnits } from "../../plan/statement-units.js";
import { POSITIONS } from "./resume-dispatch.js";
import { drawUnits, type StatementMark } from "./statement-marks.js";
import type { RegionRange } from "./structure-depth.js";

/**
 * The stops the debug form can make, on its scale (`POSITIONS`): its marks (`statementMarks`), and a unit row for each
 * instruction that can draw with no mark before it (`drawUnits`), at the position a mark would have.
 */
export interface DebugStops {
  readonly marks: readonly StatementMark[];
  /** A `while`'s test and a round stand inside their loop, every other mark before its instruction. */
  positionOf(mark: StatementMark): number;
  /** Each mark's index in `marks`, by its position. */
  readonly markIndex: ReadonlyMap<number, number>;
  /** The instructions with a unit row, in plan order. */
  readonly units: readonly number[];
  /** Each unit row's index in `units`, by its position. */
  readonly unitIndex: ReadonlyMap<number, number>;
  /** The positions of the marks and unit rows whose instruction lies in `range`, in instruction order. */
  positionsIn(range: RegionRange): number[];
}

export function debugStops(plan: InstructionPlan, marks: readonly StatementMark[]): DebugStops {
  const heads = new Set(
    plan.instructions.flatMap((instruction) =>
      instruction.kind === "loopStart" && instruction.loopKind === "while"
        ? [instruction.continueTarget]
        : [],
    ),
  );
  const positionOf = ({ phase, instruction }: StatementMark): number =>
    phase === "round" || (phase === "test" && heads.has(instruction))
      ? POSITIONS.inside(instruction)
      : POSITIONS.mark(instruction);
  // The instructions a mark stands before on every arrival: any mark but a round's, which its first round passes by.
  const stopsBefore = new Set(
    marks.flatMap(({ phase, instruction }) => (phase === "round" ? [] : [instruction])),
  );
  const units = drawUnits(plan, (index) => stopsBefore.has(index));
  // The instructions with a mark or a unit row and their positions, ascending, which a range finds by bisection.
  const stops = [
    ...marks.map((mark) => ({ instruction: mark.instruction, position: positionOf(mark) })),
    ...units.map((instruction) => ({ instruction, position: POSITIONS.mark(instruction) })),
  ].sort((left, right) => left.instruction - right.instruction);
  const marked = stops.map(({ instruction }) => instruction);
  const markedFrom = (bound: number): number => {
    let low = 0;
    let high = marked.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (marked[middle]! < bound) low = middle + 1;
      else high = middle;
    }
    return low;
  };
  return {
    marks,
    positionOf,
    markIndex: new Map(marks.map((mark, at) => [positionOf(mark), at])),
    units,
    unitIndex: new Map(units.map((instruction, at) => [POSITIONS.mark(instruction), at])),
    positionsIn(range) {
      const found: number[] = [];
      for (let at = markedFrom(range.start); at < marked.length && marked[at]! < range.end; at += 1)
        found.push(stops[at]!.position);
      return found;
    },
  };
}

/** The table's rows of `stops`, of `flow`'s plan, each with what the unit it starts may draw (`statementUnits`). */
export function debugPositions(
  flow: PlanControlFlow,
  { marks, positionOf, units: drawing }: Pick<DebugStops, "marks" | "positionOf" | "units">,
): Pick<DebugRows, "marks" | "units"> {
  const rows = drawing.map((instruction) => ({ instruction }));
  const units = statementUnits(flow, [...marks, ...rows]).map((unit) =>
    unit === null ? null : { rounds: unit.rounds, copy: unit.copy },
  );
  return {
    marks: marks.flatMap((mark, at): DebugRows["marks"] => {
      const { phase, instruction, span } = mark;
      const unit = units[at]!;
      switch (phase) {
        case "statement":
          return [{ kind: phase, instruction, span, unit }];
        case "test": {
          const inside = positionOf(mark) !== POSITIONS.mark(instruction);
          return [{ kind: phase, instruction, inside, span, unit }];
        }
        case "entry":
          return [
            { kind: "rounds", entry: instruction, round: marks[at + 1]!.instruction, span, unit },
          ];
        // (it follows its loop's entry, whose row has it)
        case "round":
          return [];
      }
    }),
    units: rows.map(({ instruction }, at) => ({ instruction, unit: units[marks.length + at]! })),
  };
}
