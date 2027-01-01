/**
 * What the lines of a finished plan do, read from the plan alone: which value each takes, which check it makes there and
 * which body it runs. `plan-check.ts` holds it against what the script was checked to ask.
 */
import { expressionPlanChildren } from "../../plan/expression-children.js";
import { instructionExpressions } from "../../plan/instruction-expressions.js";
import { planNames, type Variable } from "../../plan/names.js";
import type {
  ExpressionPlan,
  Instruction,
  InstructionPlan,
  PlanSourceLocation,
  TypeCheckPlan,
  TypePlan,
} from "../../plan/model.js";
import type { SourceSpan } from "../../source.js";

/** What a place of the plan does: it gives a value, takes one, needs a kind of it, or runs a body. */
export type What =
  | "read"
  | "literal"
  | "text"
  | "list"
  | "part"
  | "pair"
  | "null test"
  | "question"
  | "say"
  | "store"
  | "argument"
  | "default"
  | "return"
  | "cell"
  | "round"
  | "condition"
  | "count"
  | "length"
  | "call"
  | "show";

/** A name, an operator, a literal or a side in words, or the place in the source whose value is taken. */
export type Taken = string | number;

/** One thing that a place of the plan does. */
export interface Found {
  readonly what: What;
  readonly place: number;
  readonly line: number;
  readonly takes: readonly Taken[];
  readonly check: TypeCheckPlan | null;
  /** The number of the function that it runs. */
  readonly runs: number | null;
  /** The type that the creator wrote for the place it goes into, as the plan itself says it. */
  readonly written: TypePlan | null;
}

/** A place in the source as one number: no source is as long as this leaves room for. */
export const placeOf = ({ start, end }: SourceSpan): number => place(start.offset, end.offset);
const place = (start: number, end: number): number => start * 2 ** 26 + end;

/** Reads the plan of a script: what the lines of one body do, by the instructions where it begins and ends. */
export function readingOf(plan: InstructionPlan): (from: number, to: number) => readonly Found[] {
  const writtenAt = writtenTypes(plan);
  return (from, to) => new BodyReading(plan, from, to, writtenAt).found();
}

class BodyReading {
  readonly #plan: InstructionPlan;
  readonly #writtenAt: WrittenAt;
  readonly #found: Found[] = [];
  readonly #cells = new Map<number, Found>();
  /** Which expression of the source each temporary holds, by the line that filled it last. */
  readonly #heldBy = new Map<number, number>();
  /** The temporaries that hold a written `null`: in `null != f(1)` it is part of the test, and else a literal. */
  readonly #nulls = new Map<number, ExpressionPlan>();
  /** The places of the questions: each says its words first, by a line that has its place. */
  readonly #questions: ReadonlySet<number>;

  constructor(plan: InstructionPlan, from: number, to: number, writtenAt: WrittenAt) {
    const instructions = plan.instructions.slice(from, to);
    this.#plan = plan;
    this.#writtenAt = writtenAt;
    this.#questions = new Set(
      instructions.flatMap(({ kind, span }) =>
        kind === "interaction" ? [place(span.so, span.eo)] : [],
      ),
    );
    for (const [i, instruction] of instructions.entries()) {
      // (the one belongs to the condition before it, see `#closedSides`, and the other to a tested path)
      if (isSideCheck(instruction) || endsAtNothing(instructions[i - 1])) continue;
      if (instruction.kind === "storeTemporary" && isNullWritten(instruction.value))
        this.#nulls.set(instruction.temporaryId, instruction.value);
      else if (!isWrittenLength(instruction))
        for (const each of instructionExpressions(instruction)) this.#ofExpression(each);
      this.#ofInstruction(instruction, from + i);
      this.#fill(instruction);
    }
  }
  found(): readonly Found[] {
    return [...this.#found, ...this.#cells.values()];
  }

  #add(
    what: What,
    at: PlanSourceLocation | number,
    line: number,
    takes: readonly Taken[],
    check?: TypeCheckPlan,
    runs: number | null = null,
    written: TypePlan | null = null,
  ): void {
    const own = typeof at === "number" ? at : place(at.so, at.eo);
    const each: Found = { what, place: own, line, takes, check: check ?? null, runs, written };
    if (what !== "cell") this.#found.push(each);
    // (a cell is there twice where its value is worked out, and checked, before the list is made: the check counts)
    else if (each.check !== null || !this.#cells.has(own)) this.#cells.set(own, each);
  }
  /** The expression of the source that gives a value. */
  #from(expression: ExpressionPlan): number {
    return expression.kind === "temporary" || expression.kind === "preparedReference"
      ? this.#heldIn(expression.temporaryId)
      : place(expression.span.so, expression.span.eo);
  }
  #heldIn(temporary: number): number {
    const held = this.#heldBy.get(temporary);
    if (held === undefined) throw new Error(`Nothing fills temporary ${temporary} of the plan.`);
    return held;
  }
  #fill(instruction: Instruction): void {
    const { span } = instruction;
    if (instruction.kind === "storeTemporary")
      this.#heldBy.set(instruction.temporaryId, this.#from(instruction.value));
    else if (instruction.kind === "prepareSayText")
      this.#heldBy.set(instruction.destinationTemporary, this.#from(instruction.value));
    else if (instruction.kind === "prepareReference")
      this.#heldBy.set(instruction.destinationTemporary, this.#from(instruction.expression));
    else if (instruction.kind === "callFunction" || instruction.kind === "interaction") {
      if (instruction.destinationTemporary !== null)
        this.#heldBy.set(instruction.destinationTemporary, place(span.so, span.eo));
    }
  }
  /** The sides of a condition or a loop at whose start the plan stops the Tease. */
  #closedSides(at: number, target: number): readonly Taken[] {
    const isClosed = (start: number): boolean => {
      const { instructions } = this.#plan;
      let first = start;
      while (CLEARING.has(instructions[first]?.kind ?? "end")) first += 1;
      const found = instructions[first];
      return (
        found !== undefined && isSideCheck(found) && found.span.so === instructions[at]!.span.so
      );
    };
    return [...(isClosed(at + 1) ? ["first"] : []), ...(isClosed(target) ? ["second"] : [])];
  }
  #ofInstruction(instruction: Instruction, at: number): void {
    const { span } = instruction;
    const line = span.sl;
    switch (instruction.kind) {
      case "declareGlobal":
      case "declareBinding":
        this.#add(
          "store",
          span,
          line,
          [instruction.name, this.#from(instruction.value)],
          instruction.typeCheck,
          null,
          instruction.placeType,
        );
        break;
      case "assign": {
        const { target, value, typeCheck } = instruction;
        if (target.kind !== "identifier")
          throw new Error("The look at the plan does not know a store into a part.");
        const written = this.#writtenAt(target.name, at);
        this.#add("store", span, line, [target.name, this.#from(value)], typeCheck, null, written);
        break;
      }
      case "bindDefaultParameter": {
        const { functionId, parameterIndex } = instruction;
        this.#add(
          "default",
          span,
          line,
          [`${parameterIndex}`, this.#from(instruction.value)],
          instruction.typeCheck,
          null,
          this.#plan.functions[functionId - 1]!.parameters[parameterIndex]!.placeType,
        );
        break;
      }
      case "returnValue":
        this.#add("return", span, line, [this.#from(instruction.value)], instruction.typeCheck);
        break;
      case "callFunction": {
        const { functionId } = instruction;
        const takes = instruction.arguments.flatMap(({ parameterName, value }) => [
          parameterName,
          this.#from(value),
        ]);
        this.#add("call", span, line, takes, undefined, functionId);
        const { parameters } = this.#plan.functions[functionId - 1]!;
        for (const { parameterName, value, typeCheck } of instruction.arguments) {
          const own = parameters.find(({ name }) => name === parameterName)!;
          this.#add("argument", this.#from(value), line, [], typeCheck, null, own.placeType);
        }
        break;
      }
      case "showPermanentButton": {
        const { text, handlerFunctionId } = instruction;
        this.#add(
          "show",
          this.#plan.functions[handlerFunctionId - 1]!.bodySpan,
          line,
          [this.#from(text)],
          undefined,
          handlerFunctionId,
        );
        break;
      }
      case "say": {
        const { value, textTemporary } = instruction;
        const words = textTemporary === undefined ? this.#from(value) : this.#heldIn(textTemporary);
        // (the plan still names the value whose words it worked out before)
        if (textTemporary !== undefined) this.#ofExpression(value);
        const isQuestion = this.#questions.has(place(span.so, span.eo));
        this.#add(isQuestion ? "question" : "say", span, line, [words]);
        break;
      }
      case "jumpIfFalse":
        this.#add(
          "condition",
          this.#from(instruction.condition),
          line,
          this.#closedSides(at, instruction.target),
        );
        break;
      case "loopStart": {
        const taken = this.#from(instruction.expression);
        const closed = this.#closedSides(at, instruction.target);
        if (instruction.loopKind === "for")
          this.#add("round", taken, line, [instruction.variable, ...closed]);
        else
          this.#add(instruction.loopKind === "while" ? "condition" : "count", taken, line, closed);
        break;
      }
      case "wait": {
        const { duration } = instruction;
        if (duration.kind === "duration" || isWrittenLength(instruction)) break;
        const taken = duration.kind === "unit" ? duration.operand : duration;
        this.#add("length", this.#from(taken), line, []);
        break;
      }
      default:
        if (!TAKE_NOTHING.has(instruction.kind))
          throw new Error(`The look at the plan does not know what '${instruction.kind}' takes.`);
    }
  }
  #ofExpression(top: ExpressionPlan): void {
    const all: ExpressionPlan[] = [top];
    const tested = new Set<ExpressionPlan>();
    for (const expression of all) {
      const { span } = expression;
      const line = span.sl;
      if (expression.cellCheck !== undefined && !tested.has(expression))
        this.#add("cell", this.#from(expression), line, [], expression.cellCheck);
      switch (expression.kind) {
        case "identifier":
          this.#add("read", span, line, [expression.name]);
          break;
        case "literal":
          if (typeof expression.value === "string")
            this.#add("text", span, line, [JSON.stringify(expression.value)]);
          else this.#add("literal", span, line, [JSON.stringify(expression.value)]);
          break;
        case "template":
          this.#add(
            "text",
            span,
            line,
            expression.parts.map((part) =>
              part.kind === "text" ? JSON.stringify(part.value) : this.#from(part.expression),
            ),
          );
          break;
        case "list":
          // (the compiler writes the answers of a question as a list with the question's own place)
          if (this.#questions.has(place(span.so, span.eo))) continue;
          this.#add(
            "list",
            span,
            line,
            expression.elements.map((each) => this.#from(each)),
          );
          for (const cell of expression.elements)
            this.#add("cell", this.#from(cell), line, [], cell.cellCheck);
          break;
        case "index":
          this.#add("part", span, line, [
            this.#from(expression.object),
            this.#from(expression.index),
          ]);
          break;
        case "binary": {
          const { operator, left, right } = expression;
          if (operator !== "==" && operator !== "!=")
            this.#add("pair", span, line, [operator, this.#from(left), this.#from(right)]);
          else {
            const isNull = (side: ExpressionPlan): boolean =>
              isNullWritten(side) ||
              (side.kind === "temporary" && this.#nulls.has(side.temporaryId));
            // (one side of a test is a written `null`, and where both are, the left one is tested)
            const isTurned = isNull(left) && !isNull(right);
            const [other, against] = isTurned
              ? [pathIn(right), left]
              : [pathIn(left), pathIn(right)];
            const compared = isNull(against) ? "null" : this.#from(against);
            tested.add(other);
            const sides = isTurned ? [compared, this.#from(other)] : [this.#from(other), compared];
            this.#add("null test", span, line, [operator, ...sides], other.cellCheck);
            all.push(other);
            continue;
          }
          break;
        }
        case "temporary":
          if (this.#nulls.has(expression.temporaryId))
            all.push(this.#nulls.get(expression.temporaryId)!);
          break;
        case "preparedReference":
        case "testedPath":
        case "duration":
        case "unit":
          break;
        default:
          throw new Error(`The look at the plan does not know what '${expression.kind}' takes.`);
      }
      all.push(...expressionPlanChildren(expression));
    }
  }
}
const isNullWritten = (expression: ExpressionPlan): boolean =>
  expression.kind === "literal" && expression.value === null;
/** Behind the steps of a tested path that may find nothing stands a jump past the rest of the path. */
const endsAtNothing = (before: Instruction | undefined): boolean =>
  before?.kind === "prepareReference" && before.reached !== undefined;
const pathIn = (tested: ExpressionPlan): ExpressionPlan =>
  tested.kind === "testedPath" ? tested.value : tested;
/** The stop at the start of a side that the compiler left out: a check that no value passes. */
const isSideCheck = (instruction: Instruction): boolean =>
  instruction.kind === "evaluate" && instruction.expression.cellCheck?.type.kind === "never";
const CLEARING: ReadonlySet<Instruction["kind"]> = new Set(["clearTemporary", "clearTemporaries"]);
/** `wait 5 s` with a length that no wait can have: only code that cannot run holds it (ADR 0021 rule 1.11). */
const isWrittenLength = (instruction: Instruction): boolean =>
  instruction.kind === "wait" &&
  instruction.duration.kind === "unit" &&
  instruction.duration.operand.kind === "literal" &&
  instruction.duration.operand.span.so === instruction.duration.span.so;

/** The lines of a plan that take no value of the script themselves. What stands in their expressions counts. */
const TAKE_NOTHING: ReadonlySet<Instruction["kind"]> = new Set([
  "evaluate",
  "prepareSaySpeaker",
  "prepareSayContextualSpeaker",
  "prepareSayText",
  "interaction",
  "prepareInteractionSpeaker",
  "storeTemporary",
  "prepareReference",
  "clearTemporary",
  "clearTemporaries",
  "enterScope",
  "leaveScope",
  "jump",
  "loopControl",
  "bindSuppliedParameter",
  "beginFunctionDefaults",
  "prepareParameterDefault",
  "enterFunctionBody",
  "returnVoid",
  "exit",
  "end",
]);

/** The type that the creator wrote for what a name stands for in an instruction, or null for none. */
type WrittenAt = (name: string, at: number) => TypePlan | null;
function writtenTypes(plan: InstructionPlan): WrittenAt {
  const names = planNames(plan);
  const ofVariable = new Map<Variable, TypePlan>();
  const ofGlobal = new Map<string, TypePlan>();
  const declares = (at: number, type: TypePlan | undefined): void => {
    if (type !== undefined)
      for (const variable of names.declaredAt(at)) ofVariable.set(variable, type);
  };
  for (const [at, each] of plan.instructions.entries()) {
    if (each.kind === "declareGlobal") {
      if (each.placeType !== undefined) ofGlobal.set(each.name, each.placeType);
    } else if (each.kind === "declareBinding") declares(at, each.placeType);
    else if (each.kind === "bindSuppliedParameter" || each.kind === "bindDefaultParameter")
      declares(at, plan.functions[each.functionId - 1]!.parameters[each.parameterIndex]!.placeType);
  }
  return (name, at) => {
    const target = names.readsAt(at).get(name);
    if (target === undefined)
      throw new Error(`Nothing in the plan says what '${name}' stands for.`);
    const found =
      target.kind === "variable" ? ofVariable.get(target.variable) : ofGlobal.get(target.name);
    return found ?? null;
  };
}
