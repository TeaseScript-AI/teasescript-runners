import { PlanControlFlow } from "../../../plan/control-flow.js";
import {
  conditionalExpressionPlanChildren,
  expressionPlanChildren,
} from "../../../plan/expression-children.js";
import { instructionExpressions } from "../../../plan/instruction-expressions.js";
import type {
  ExpressionPlan,
  InstructionPlan,
  PreparedInteractionUiPayload,
  TypePlan,
} from "../../../plan/model.js";
import { planNames, type Variable } from "../../../plan/names.js";
import { instructionSetTemporaries } from "../../../plan/temporary-uses.js";

/** What the reading of a body asks of the whole plan. */
export interface PlanFacts {
  readonly flow: PlanControlFlow;
  /** The value of a temporary that one instruction alone fills, with a value of the source. */
  filledWith(temporary: number): ExpressionPlan | null;
  /** What a question does with a temporary, which the lowering fills with a list or an object of its own making. */
  askedWith(temporary: number): AskOperand | null;
}

/** What the look asks of a plan that it has read whole, so that it holds nothing that the look does not know. */
export interface PlanWays {
  /** Whether a check that no value passes always stops the Tease before `index` has run. */
  isStopped(index: number): boolean;
  /** The type that the creator wrote for the variable `name` at `index`, or null for none. */
  writtenFor(name: string, index: number): TypePlan | null;
}

export type AskOperand = "options" | "prefill" | "request";

export function planFacts(plan: InstructionPlan): PlanFacts {
  const flow = new PlanControlFlow(plan);
  const fills = temporaryFills(plan);
  const asked = askOperands(plan);
  return {
    flow,
    filledWith: (temporary) => fills.get(temporary) ?? null,
    askedWith: (temporary) => asked.get(temporary) ?? null,
  };
}
export function planWays(plan: InstructionPlan, flow: PlanControlFlow): PlanWays {
  const comesTo = withoutStops(plan, flow);
  return { isStopped: (index) => comesTo[index] !== PASSED, writtenFor: writtenTypes(plan, flow) };
}

function temporaryFills(plan: InstructionPlan): ReadonlyMap<number, ExpressionPlan | null> {
  const fills = new Map<number, ExpressionPlan | null>();
  for (const instruction of plan.instructions)
    for (const temporary of instructionSetTemporaries(instruction)) {
      const isFirst = !fills.has(temporary);
      const value =
        instruction.kind === "storeTemporary" && instruction.temporaryId === temporary
          ? instruction.value
          : instruction.kind === "prepareReference" &&
              instruction.destinationTemporary === temporary
            ? instruction.expression
            : null;
      fills.set(temporary, isFirst ? value : null);
    }
  return fills;
}

function askOperands(plan: InstructionPlan): ReadonlyMap<number, AskOperand> {
  const operands = new Map<number, AskOperand>();
  const add = (temporary: number | undefined, operand: AskOperand): void => {
    if (temporary !== undefined) operands.set(temporary, operand);
  };
  const addAll = (ui: PreparedInteractionUiPayload): void => {
    switch (ui.kind) {
      case "choice":
      case "choices":
        add(ui.optionsTemporary, "options");
        add(ui.prefillTemporary, "prefill");
        return;
      case "text":
      case "number":
      case "temporal":
      case "import":
        add(ui.prefillTemporary, "prefill");
        return;
      case "image":
      case "form":
        add(ui.requestTemporary, "request");
        return;
      case "button":
      case "password":
      case "popup":
      case "export":
        return;
    }
    ui satisfies never;
  };
  for (const instruction of plan.instructions)
    if (instruction.kind === "interaction" && "preparedUi" in instruction)
      addAll(instruction.preparedUi);
  return operands;
}

/** Whether `index` always makes a check that no value passes, whichever way its own expressions go. */
function stops(plan: InstructionPlan, index: number): boolean {
  const work = [...instructionExpressions(plan.instructions[index]!)];
  for (let next = work.pop(); next !== undefined; next = work.pop()) {
    if (isStop(next)) return true;
    const perhaps = conditionalExpressionPlanChildren(next);
    for (const child of expressionPlanChildren(next))
      if (!perhaps.includes(child)) work.push(child);
  }
  return false;
}
export const isStop = ({ cellCheck }: ExpressionPlan): boolean => cellCheck?.type.kind === "never";

const PASSED = 1;
const STOPPED = 2;
/**
 * For each instruction that a play can come to, from any start of a region and past no check that no value passes:
 * whether it can pass the instruction too, or stops in it. 0 for any other.
 */
function withoutStops(plan: InstructionPlan, flow: PlanControlFlow): Uint8Array {
  const reached = new Uint8Array(plan.instructions.length);
  const work = [
    ...plan.files.flatMap(({ startInstruction, entryInstruction }) => [
      startInstruction,
      entryInstruction,
    ]),
    ...plan.functions.map(({ entryInstruction }) => entryInstruction),
  ];
  for (let index = work.pop(); index !== undefined; index = work.pop()) {
    if (index >= reached.length || reached[index] !== 0) continue;
    reached[index] = stops(plan, index) ? STOPPED : PASSED;
    if (reached[index] === STOPPED) continue;
    for (const { target } of flow.successors(index)) if (target !== null) work.push(target);
  }
  return reached;
}

function writtenTypes(plan: InstructionPlan, flow: PlanControlFlow): PlanWays["writtenFor"] {
  const names = planNames(plan, flow);
  const ofVariable = new Map<Variable, TypePlan>();
  const ofGlobal = new Map<string, TypePlan>();
  const declares = (index: number, type: TypePlan | undefined): void => {
    if (type !== undefined)
      for (const variable of names.declaredAt(index)) ofVariable.set(variable, type);
  };
  for (const [index, each] of plan.instructions.entries())
    if (each.kind === "declareGlobal") {
      if (each.placeType !== undefined) ofGlobal.set(each.name, each.placeType);
    } else if (each.kind === "declareBinding") declares(index, each.placeType);
    else if (each.kind === "bindSuppliedParameter" || each.kind === "bindDefaultParameter")
      declares(
        index,
        flow.functionById(each.functionId)?.parameters[each.parameterIndex]?.placeType,
      );
  return (name, index) => {
    const target = names.readsAt(index).get(name);
    if (target === undefined)
      throw new Error(`The look at the finished plan: nothing says what '${name}' stands for.`);
    return (
      (target.kind === "variable" ? ofVariable.get(target.variable) : ofGlobal.get(target.name)) ??
      null
    );
  };
}
