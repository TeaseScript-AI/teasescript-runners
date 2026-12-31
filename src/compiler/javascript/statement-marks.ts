import type { SemanticRandomDrawKind } from "../../language-facts.js";
import { drawsByEffect, instructionDraws } from "../../plan/instruction-draws.js";
import type { InstructionPlan, PlanSourceLocation } from "../../plan/model.js";
import { startOfStoredHandle } from "../../plan/resume-rows.js";
import type { DebugMarkRow } from "../../runtime/debug/statement-stops.js";
import type { StatementFact } from "../statement-facts.js";
import { GenerationRefused } from "./refusal.js";

/** Where a mark stands (`DebugMarkRow`). */
export type MarkPhase = DebugMarkRow["phase"];

/**
 * A mark without its address: the instruction it stands before, found from the compilation's facts, and its span,
 * read from the plan's instruction spans.
 */
export type StatementMark = Omit<DebugMarkRow, "place">;

/**
 * The marks of `plan`, from its compilation's `facts`, in their order: each fact's marks at its place, a loop's
 * `round` after its `entry`. Refused by name: no facts (`debug:facts`); an instruction outside every fact and outside
 * the parts no statement owns (`debug:instruction:<kind>`); facts that do not nest in one region, share a start, or
 * lack the instruction their class decides at (`debug:statements`); a class it does not place.
 */
export function statementMarks(
  plan: InstructionPlan,
  facts: readonly StatementFact[] | undefined,
): StatementMark[] {
  if (facts === undefined) throw new GenerationRefused("debug:facts", 0);
  const { instructions } = plan;
  const owned = statementlessParts(plan);
  const regionEnd = regionEnds(plan);
  const marks: StatementMark[] = [];
  /** The facts that contain the walk's position, innermost last. */
  const open: StatementFact[] = [];
  let covered = 0;
  const uncovered = (to: number): void => {
    for (; covered < to; covered += 1)
      if (owned[covered] !== 1)
        throw new GenerationRefused(`debug:instruction:${instructions[covered]!.kind}`, covered);
  };
  let previous = -1;
  for (const fact of facts) {
    const { start, end } = fact;
    if (start <= previous || end > instructions.length || start >= end || end > regionEnd[start]!)
      throw new GenerationRefused("debug:statements", Math.min(start, instructions.length - 1));
    while (open.length > 0 && open.at(-1)!.end <= start) open.pop();
    if (open.length > 0 && end > open.at(-1)!.end)
      throw new GenerationRefused("debug:statements", start);
    open.push(fact);
    previous = start;
    uncovered(start);
    covered = Math.max(covered, end);
    // Frozen: the table's rows are written from them and then held against them (`holdStops`).
    for (const mark of factMarks(plan, fact)) {
      Object.freeze(mark.span);
      marks.push(Object.freeze(mark));
    }
  }
  uncovered(instructions.length);
  return marks;
}

/** A `repeat` or `for` fact gives an `entry` and a `round` mark; any other class, one. */
function factMarks(plan: InstructionPlan, fact: StatementFact): StatementMark[] {
  const { instructions } = plan;
  const { start, end, decides } = fact;
  const deciding =
    decides !== null && decides >= start && decides < end ? instructions[decides]! : null;
  switch (fact.class) {
    case "statement":
      return [{ phase: "statement", instruction: start, span: covering(plan, start, end) }];
    case "switch": {
      let subject = null;
      for (let index = start; index < end && instructions[index]!.kind !== "enterScope"; index += 1)
        if (instructions[index]!.kind === "storeTemporary") subject = instructions[index]!;
      if (subject === null) throw new GenerationRefused("debug:statements", start);
      return [{ phase: "statement", instruction: start, span: subject.span }];
    }
    case "if":
      if (deciding?.kind !== "jumpIfFalse") throw new GenerationRefused("debug:statements", start);
      return [{ phase: "test", instruction: start, span: deciding.span }];
    case "while":
    case "rounds": {
      if (
        deciding?.kind !== "loopStart" ||
        (deciding.loopKind === "while") !== (fact.class === "while")
      )
        throw new GenerationRefused("debug:statements", start);
      // The head's start is the loop's `continueTarget`: a `while`'s is the statement's start, a round's its loopStart.
      if (deciding.continueTarget !== (fact.class === "while" ? start : decides))
        throw new GenerationRefused("debug:statements", start);
      const closing = instructions[deciding.target - 1];
      if (
        closing?.kind !== "loopControl" ||
        closing.action !== "continue" ||
        closing.loopId !== deciding.loopId
      )
        throw new GenerationRefused("debug:statements", start);
      const span = between(deciding.span, closing.span);
      if (fact.class === "while") return [{ phase: "test", instruction: start, span }];
      return [
        { phase: "entry", instruction: start, span },
        { phase: "round", instruction: decides!, span },
      ];
    }
  }
  throw new GenerationRefused(`debug:statement:${String(fact.class)}`, start);
}

/** From the earliest start to the latest end of the spans of instructions `start` up to `end`. */
function covering(plan: InstructionPlan, start: number, end: number): PlanSourceLocation {
  let first = plan.instructions[start]!.span;
  let last = first;
  for (let index = start + 1; index < end; index += 1) {
    const { span } = plan.instructions[index]!;
    if (span.so < first.so) first = span;
    if (span.eo > last.eo) last = span;
  }
  return { so: first.so, sl: first.sl, sc: first.sc, eo: last.eo, el: last.el, ec: last.ec };
}

/** From the start of `from` up to the start of `to`: a loop's header, up to its body block. */
function between(from: PlanSourceLocation, to: PlanSourceLocation): PlanSourceLocation {
  return { so: from.so, sl: from.sl, sc: from.sc, eo: to.so, el: to.sl, ec: to.sc };
}

/**
 * Per instruction, 1 where no statement owns it: `main.tease`'s startup, each function's and block's prologue and
 * implicit return, and each root region's added `end`.
 */
function statementlessParts(plan: InstructionPlan): Uint8Array {
  const parts = new Uint8Array(plan.instructions.length);
  const main = plan.files[0];
  if (main !== undefined) parts.fill(1, main.startInstruction, main.entryInstruction);
  for (const file of plan.files) parts[file.rootEndInstruction - 1] = 1;
  for (const definition of plan.functions) {
    parts.fill(1, definition.entryInstruction, definition.bodyEntryInstruction);
    parts.fill(1, definition.implicitReturnInstruction, definition.endInstruction);
  }
  return parts;
}

/** Per instruction, the end of its region: a file's root region, or a function's or block's. */
function regionEnds(plan: InstructionPlan): Int32Array {
  const ends = new Int32Array(plan.instructions.length);
  for (const file of plan.files)
    ends.fill(file.rootEndInstruction, file.startInstruction, file.rootEndInstruction);
  for (const definition of plan.functions)
    ends.fill(definition.endInstruction, definition.entryInstruction, definition.endInstruction);
  return ends;
}

/**
 * Whether a draw of each kind an instruction's site names is taken while that instruction runs, so that a unit row
 * stands before it: every kind but `timerRepeat`, whose site a repeating timer's start names for the rounds its
 * lifecycle draws later, in catch-up or after a block's return (a round an author's instruction draws is that
 * instruction's, `drawsByEffect`). A kind added without its entry fails to compile.
 */
const UNIT_DRAWS: Readonly<Record<SemanticRandomDrawKind, boolean>> = {
  random: true,
  chance: true,
  randomInteger: true,
  randomWeighted: true,
  randomNormal: true,
  randomBeta: true,
  randomPert: true,
  collectionRandom: true,
  shuffle: true,
  interpolation: true,
  tagQuery: true,
  glob: true,
  duration: true,
  timerRepeat: false,
};

/**
 * The instructions of `plan` that get a unit row (`debug.units`), ascending: each that can draw while it runs, by a
 * draw of its own (`instructionDraws`, `UNIT_DRAWS`) or by what its work's effects say (`drawsByEffect`, a timer's
 * round among them), and has no mark before it (`marked`), outside `main.tease`'s startup, whose start values cannot
 * draw (TSV055, or TSR067 where it runs).
 */
export function drawUnits(plan: InstructionPlan, marked: (index: number) => boolean): number[] {
  const main = plan.files[0];
  const units: number[] = [];
  for (const [index, instruction] of plan.instructions.entries()) {
    if (main !== undefined && index >= main.startInstruction && index < main.entryInstruction)
      continue;
    if (marked(index)) continue;
    // The store of a handle just started ends no round, and a stop before it could stand where a block is due (#8388).
    if (
      instructionDraws(instruction).some(({ kind }) => UNIT_DRAWS[kind]) ||
      (drawsByEffect(instruction) && startOfStoredHandle(plan.instructions, index) === null)
    )
      units.push(index);
  }
  return units;
}
