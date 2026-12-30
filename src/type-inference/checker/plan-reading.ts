/**
 * What the lines of a finished plan do, read from the plan alone: which value each takes, which check it makes there and
 * which body it runs. `plan-check.ts` holds it against what the script was checked to ask.
 */
import { expressionPlanChildren } from "../../plan/expression-children.js";
import { instructionExpressions } from "../../plan/instruction-expressions.js";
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

/** A name, an operator or a literal in words, or the place in the source whose value is taken. */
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
  return (from, to) => new BodyReading(plan, plan.instructions.slice(from, to), writtenAt).found();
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

  constructor(plan: InstructionPlan, instructions: readonly Instruction[], writtenAt: WrittenAt) {
    this.#plan = plan;
    this.#writtenAt = writtenAt;
    this.#questions = new Set(
      instructions.flatMap(({ kind, span }) =>
        kind === "interaction" ? [place(span.so, span.eo)] : [],
      ),
    );
    for (const instruction of instructions) {
      if (instruction.kind === "storeTemporary" && isNullWritten(instruction.value))
        this.#nulls.set(instruction.temporaryId, instruction.value);
      else for (const each of instructionExpressions(instruction)) this.#ofExpression(each);
      this.#ofInstruction(instruction);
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
  // DEPTH: a question's words stand in one object, which one property reads.
  #from(expression: ExpressionPlan): number {
    switch (expression.kind) {
      case "temporary":
      case "preparedReference": {
        const held = this.#heldBy.get(expression.temporaryId);
        if (held === undefined)
          throw new Error(`Nothing fills temporary ${expression.temporaryId} of the plan.`);
        return held;
      }
      // (the words of a question that are worked out go through an object with nothing else in it)
      case "property":
        return this.#from(expression.object);
      case "object":
        return this.#from(expression.properties[0]!.value);
      default:
        return place(expression.span.so, expression.span.eo);
    }
  }
  #fill(instruction: Instruction): void {
    const { span } = instruction;
    if (instruction.kind === "storeTemporary")
      this.#heldBy.set(instruction.temporaryId, this.#from(instruction.value));
    else if (instruction.kind === "prepareReference")
      this.#heldBy.set(instruction.destinationTemporary, this.#from(instruction.expression));
    else if (instruction.kind === "callFunction" || instruction.kind === "interaction") {
      if (instruction.destinationTemporary !== null)
        this.#heldBy.set(instruction.destinationTemporary, place(span.so, span.eo));
    }
  }
  #ofInstruction(instruction: Instruction): void {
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
        const written = this.#writtenAt(target.name, span.so);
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
      case "prepareSayText":
      case "say":
        this.#add(this.#questions.has(place(span.so, span.eo)) ? "question" : "say", span, line, [
          this.#from(instruction.value),
        ]);
        break;
      case "jumpIfFalse":
        this.#add("condition", this.#from(instruction.condition), line, []);
        break;
      case "loopStart": {
        const taken = this.#from(instruction.expression);
        if (instruction.loopKind === "for") this.#add("round", taken, line, [instruction.variable]);
        else this.#add(instruction.loopKind === "while" ? "condition" : "count", taken, line, []);
        break;
      }
      case "wait":
        if (instruction.duration.kind !== "duration")
          this.#add("length", this.#from(instruction.duration), line, []);
        break;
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
          // (the compiler writes the answers of a question as a list of objects)
          if (expression.elements.some(({ kind }) => kind === "object")) continue;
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
            const [other, against] = isTurned ? [right, left] : [left, right];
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
        case "duration":
        case "object":
        case "property":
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

/** The lines of a plan that take no value of the script themselves. What stands in their expressions counts. */
const TAKE_NOTHING: ReadonlySet<Instruction["kind"]> = new Set([
  "evaluate",
  "prepareSaySpeaker",
  "prepareSayContextualSpeaker",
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

/** The type that the creator wrote for what a name stands for at an offset of the source, or null for none. */
type WrittenAt = (name: string, at: number) => TypePlan | null;
/** A name stands for what was declared last before it, and before each declaration only for a global. */
function writtenTypes(plan: InstructionPlan): WrittenAt {
  const all = new Map<string, { readonly from: number; readonly type: TypePlan | null }[]>();
  const declare = (
    name: string,
    { so }: PlanSourceLocation,
    type: TypePlan | null = null,
  ): void => {
    const own = all.get(name) ?? [];
    all.set(name, own);
    own.push({ from: so, type });
  };
  for (const { parameters } of plan.functions)
    for (const { name, declarationSpan, placeType } of parameters)
      declare(name, declarationSpan, placeType);
  for (const each of plan.instructions)
    if (each.kind === "declareGlobal" || each.kind === "declareBinding")
      declare(each.name, each.span, each.placeType);
  for (const own of all.values()) own.sort((a, b) => a.from - b.from);
  return (name, at) => {
    const own = all.get(name);
    return (own?.findLast(({ from }) => from <= at) ?? own?.[0])?.type ?? null;
  };
}
