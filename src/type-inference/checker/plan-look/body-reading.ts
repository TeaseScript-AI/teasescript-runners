import { instructionExpressions } from "../../../plan/instruction-expressions.js";
import type {
  EvaluateInstruction,
  ExpressionPlan,
  FileStoreCall,
  Instruction,
  InstructionPlan,
  PlanSourceLocation,
  TypeCheckPlan,
  TypePlan,
} from "../../../plan/model.js";
import type { ByValueCheck } from "../../backend.js";
import { type At, type Found, type FoundInBody, type FoundRun, isSameSpan } from "./places.js";
import type { PlanFacts } from "./plan-facts.js";
import { type Fail, kindOf, ValueReading } from "./value-reading.js";

/** One body of the plan: the instructions from `from` up to `to`, and what stands apart from them. */
export interface BodyRange {
  readonly from: number;
  readonly to: number;
  /** Of a file: the instructions that set up its globals and its speakers, which stand in the first file. */
  readonly starts: readonly number[];
  /** Of a file: the values of its enums. */
  readonly fixed: readonly ExpressionPlan[];
  /** Of a function: the place of its body. */
  readonly bodySpan: PlanSourceLocation | null;
}

/** What the instructions of one body take, check and run, read from the plan alone. */
export function readBody(
  plan: InstructionPlan,
  facts: PlanFacts,
  range: BodyRange,
  fail: Fail,
): FoundInBody {
  return new BodyReading(plan, facts, range, fail).read();
}

/** Where the instructions that choose a check by a value end, and what they hold (`ByValueCheck`). */
interface ByValue {
  readonly check: ByValueCheck;
  readonly value: ExpressionPlan;
  readonly end: number;
}

class BodyReading {
  readonly #instructions: InstructionPlan["instructions"];
  readonly #facts: PlanFacts;
  readonly #range: BodyRange;
  readonly #fail: Fail;
  readonly #places: Found[] = [];
  readonly #runs: FoundRun[] = [];
  readonly #values: ValueReading;
  /** The choice by a value that the next instruction's store belongs to. */
  #chosen: ByValue | null = null;

  public constructor(plan: InstructionPlan, facts: PlanFacts, range: BodyRange, fail: Fail) {
    this.#instructions = plan.instructions;
    this.#facts = facts;
    this.#range = range;
    this.#fail = fail;
    this.#values = new ValueReading(facts, fail);
  }

  public read(): FoundInBody {
    for (const index of this.#range.starts) {
      this.#readInstruction(this.#instructions[index]!, index);
      this.#readExpressions(this.#instructions[index]!, index);
    }
    for (const value of this.#range.fixed)
      this.#values.read(value, { index: null, isInStop: false });
    let index = this.#range.from;
    while (index < this.#range.to) {
      const chosen = this.#byValueAt(index);
      if (chosen !== null) {
        this.#chosen = chosen;
        index = chosen.end;
      }
      const instruction = this.#instructions[index]!;
      if (!this.#readStop(instruction, index)) {
        this.#readInstruction(instruction, index);
        this.#readExpressions(instruction, index);
      }
      if (this.#chosen !== null)
        this.#fail(instruction.span, "a check that a value chooses stands before no store");
      index += 1;
    }
    return { places: [...this.#places, ...this.#values.found()], runs: this.#runs };
  }

  #place(
    kind: Found["kind"],
    span: PlanSourceLocation,
    index: number,
    check: Found["check"] | undefined,
    written: Found["written"] = null,
    name: string | null = null,
  ): void {
    this.#places.push({ kind, span, name, check: check ?? null, written, at: atIndex(index) });
  }

  #readExpressions(instruction: Instruction, index: number): void {
    const operand =
      instruction.kind === "storeTemporary" ? this.#facts.askedWith(instruction.temporaryId) : null;
    const at = atIndex(index);
    for (const expression of instructionExpressions(instruction)) {
      if (instruction.kind === "declareSpeaker") this.#values.takes(expression, at);
      this.#values.read(expression, at, operand);
    }
  }

  /** The checks that the lowering writes as an instruction of their own, at the place of a whole statement. */
  #readStop(instruction: Instruction, index: number): boolean {
    if (instruction.kind !== "evaluate") return false;
    const { expression, span } = instruction;
    const { cellCheck } = expression;
    if (cellCheck === undefined || !isSameSpan(expression.span, span)) return false;
    if (expression.kind === "identifier") {
      this.#place("after", span, index, cellCheck, null, expression.name);
      return true;
    }
    if (expression.kind !== "literal" || expression.value !== null) return false;
    this.#place(this.#kindOfStop(cellCheck, span, index), span, index, cellCheck);
    return true;
  }
  #kindOfStop(check: TypeCheckPlan, span: PlanSourceLocation, index: number): Found["kind"] {
    if (this.#range.bodySpan !== null && isSameSpan(span, this.#range.bodySpan)) return "end";
    const next = this.#instructions[index + 1];
    const isOfReturn = next?.kind === "returnVoid" && isSameSpan(next.span, span);
    return isOfReturn && check.type.kind !== "never" ? "return" : "closed";
  }

  #readInstruction(instruction: Instruction, index: number): void {
    const { span } = instruction;
    switch (instruction.kind) {
      case "declareGlobal":
        this.#place("store", span, index, instruction.typeCheck, instruction.placeType);
        return;
      case "declareBinding":
        this.#values.refuse(span, { partChecks: instruction.partChecks });
        this.#place("store", span, index, instruction.typeCheck, instruction.placeType);
        return;
      case "assign": {
        const { target, value, typeCheck, partChecks, requireExisting, constantWrite } =
          instruction;
        this.#values.refuse(span, { partChecks, requireExisting, constantWrite });
        const written = target.kind === "identifier" ? { variable: target.name, index } : null;
        const chosen = this.#chosen;
        this.#chosen = null;
        if (chosen !== null) {
          if (!isSameTemporary(chosen.value, value))
            this.#fail(span, "the plan checks another value than it stores");
          this.#place("standing", span, index, chosen.check, written);
        }
        if (chosen === null || typeCheck !== undefined)
          this.#place("store", span, index, typeCheck, written);
        return;
      }
      case "returnValue":
        this.#place("return", span, index, instruction.typeCheck);
        return;
      case "bindDefaultParameter": {
        const { functionId, parameterIndex, typeCheck } = instruction;
        const parameter = this.#facts.flow.functionById(functionId)?.parameters[parameterIndex];
        this.#place("default", span, index, typeCheck, parameter?.placeType);
        return;
      }
      case "callFunction": {
        const { functionId } = instruction;
        const parameters = this.#facts.flow.functionById(functionId)?.parameters ?? [];
        for (const argument of instruction.arguments) {
          const own = parameters.find(({ name }) => name === argument.parameterName);
          this.#place("argument", argument.span, index, argument.typeCheck, own?.placeType);
        }
        this.#runs.push({ what: "call", span, functionId });
        return;
      }
      case "startTimer":
      case "showPermanentButton":
      case "playMedia":
        for (const functionId of this.#facts.flow.handlersOf(index)) {
          const block = this.#facts.flow.functionById(functionId);
          if (block === undefined) this.#fail(span, `the plan has no block ${functionId}`);
          this.#runs.push({ what: "block", span: block!.bodySpan, functionId });
        }
        return;
      case "say":
        if (instruction.textTemporary === undefined)
          this.#values.leaves(instruction.value, atIndex(index));
        return;
      case "prepareSayText":
        // (a question's own words take no list: the play stops there with a message)
        if (instruction.field === undefined) this.#values.leaves(instruction.value, atIndex(index));
        return;
      case "storageWrite":
        if (instruction.value !== null) this.#values.leaves(instruction.value, atIndex(index));
        return;
      case "fileStore":
        this.#values.refuse(span, { expected: instruction.expected });
        if (TAKES_LISTS[instruction.call]) this.#values.leaves(instruction.value, atIndex(index));
        return;
      case "storeTemporary": {
        const { typeCheck, fallbackCheck, repair } = instruction;
        this.#values.refuse(span, { typeCheck, fallbackCheck, repair });
        return;
      }
      case "declareSpeaker":
      case "setDefaultSpeaker":
      case "copyPlayerProfile":
      case "enterScope":
      case "leaveScope":
      case "prepareReference":
      case "validateAssignmentTarget":
      case "validateCallReceiver":
      case "evaluate":
      case "jumpIfFalse":
      case "jump":
      case "loopStart":
      case "loopControl":
      case "prepareSaySpeaker":
      case "prepareSayContextualSpeaker":
      case "prepareInteractionSpeaker":
      case "clearTemporary":
      case "clearTemporaries":
      case "bindSuppliedParameter":
      case "beginFunctionDefaults":
      case "prepareParameterDefault":
      case "enterFunctionBody":
      case "returnVoid":
      case "wait":
      case "showImage":
      case "showCamera":
      case "hideCamera":
      case "stopAudio":
      case "interaction":
      case "capture":
      case "lock":
      case "goto":
      case "transfer":
      case "end":
      case "exit":
        return;
    }
    instruction satisfies never;
    this.#fail(span, `the plan has '${kindOf(instruction)}', which the look does not know`);
  }

  /**
   * The instructions that the lowering writes for a `ByValueCheck`, from `index` on: for each way a test of the variable
   * that chooses, at the place of the whole statement, with the check behind it. Null where none begin there.
   */
  #byValueAt(index: number): ByValue | null {
    const first = this.#instructions[index]!;
    if (testIn(first) === null) return null;
    const { span } = first;
    const broken = (): never =>
      this.#fail(span, "the plan chooses a check in a way that the look does not know");
    const by: { readonly when: TypePlan; readonly type: TypePlan }[] = [];
    const held: TypeCheckPlan[] = [];
    const ends: number[] = [];
    let value: ExpressionPlan | null = null;
    let name = "";
    const hold = (instruction: Instruction | undefined): TypePlan => {
      if (instruction?.kind !== "evaluate" || !isSameSpan(instruction.span, span)) return broken();
      const { expression }: EvaluateInstruction = instruction;
      if (expression.cellCheck === undefined || expression.kind !== "temporary") return broken();
      if (value !== null && !isSameTemporary(value, expression)) return broken();
      value = expression;
      held.push(expression.cellCheck);
      return expression.cellCheck.type;
    };
    let next = index;
    for (;;) {
      const instruction = this.#instructions[next];
      const test = instruction === undefined ? null : testIn(instruction);
      if (test === null || !isSameSpan(instruction!.span, span)) break;
      const jump = this.#instructions[next + 2];
      if (jump?.kind !== "jump" || test.target !== next + 3) return broken();
      if (by.length > 0 && test.name !== name) return broken();
      name = test.name;
      by.push({ when: test.type, type: hold(this.#instructions[next + 1]) });
      ends.push(jump.target);
      next += 3;
    }
    const end = ends[0]!;
    const otherwise = end === next ? null : hold(this.#instructions[next]);
    if (otherwise !== null) next += 1;
    const place = held[0]!.place;
    if (next >= this.#range.to || ends.some((each) => each !== next)) return broken();
    if (held.some((each) => each.place !== place)) return broken();
    return { check: { by, otherwise, name, place }, value: value!, end };
  }
}

const atIndex = (index: number): At => ({ index, isInStop: false });

/** The test of a `ByValueCheck`: no test of the source has the place of the variable that it reads. */
function testIn(
  instruction: Instruction,
): { readonly name: string; readonly type: TypePlan; readonly target: number } | null {
  if (instruction.kind !== "jumpIfFalse") return null;
  const { condition, span, target } = instruction;
  if (condition.kind !== "typeTest" || condition.negated) return null;
  const { value, type } = condition;
  return value.kind === "identifier" && isSameSpan(value.span, span)
    ? { name: value.name, type, target }
    : null;
}

const isSameTemporary = (left: ExpressionPlan, right: ExpressionPlan): boolean =>
  left.kind === "temporary" && right.kind === "temporary" && left.temporaryId === right.temporaryId;

/** Whether a list can go in: the others take a text or a file. */
const TAKES_LISTS: Readonly<Record<FileStoreCall, boolean>> = {
  toJson: true,
  fromJson: false,
  fileFromBase64: false,
  fileToBase64: false,
  hashFile: false,
};
