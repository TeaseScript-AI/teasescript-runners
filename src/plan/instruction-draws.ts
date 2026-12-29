import type { SemanticRandomDrawKind } from "../language-facts.js";
import { drawKind, evaluatedChildren, expressionEffects, writeDraws } from "./effect-facts.js";
import { instructionExpressions, storeTarget } from "./instruction-expressions.js";
import { hasRole } from "./instruction-roles.js";
import type { ExpressionPlan, Instruction, PlanSourceLocation } from "./model.js";

/** A draw an instruction can take, by its kind, at the span its site names. */
export interface InstructionDraw {
  readonly kind: SemanticRandomDrawKind;
  readonly span: PlanSourceLocation;
}

/**
 * The draws `instruction` can take: each node of its expressions that draws itself (`drawKind`) and each placeholder
 * of a text, at its own span, then what its runtime entry draws after its operands (`entryDraws`). An author's call
 * draws nothing here: its callee's instructions take their own draws.
 */
export function instructionDraws(instruction: Instruction): readonly InstructionDraw[] {
  const draws: InstructionDraw[] = [];
  for (const expression of instructionExpressions(instruction)) {
    const pending: ExpressionPlan[] = [expression];
    while (pending.length > 0) {
      const node = pending.pop()!;
      const kind = drawKind(node);
      if (kind !== null) draws.push({ kind, span: node.span });
      switch (node.kind) {
        case "template":
          for (const part of node.parts)
            if (part.kind === "expression")
              draws.push({ kind: "interpolation", span: part.expression.span });
          break;
        case "literal":
        case "regex":
        case "duration":
        case "calendarDuration":
        case "identifier":
        case "debugMode":
        case "playerProfileField":
        case "temporary":
        case "preparedReference":
        case "list":
        case "set":
        case "object":
        case "dict":
        case "group":
        case "property":
        case "index":
        case "call":
        case "unary":
        case "unit":
        case "angleUnit":
        case "typeTest":
        case "binary":
        case "range":
        case "storageLoad":
        case "tagQuery":
          break;
        default:
          node satisfies never;
      }
      for (const child of evaluatedChildren(node)) pending.push(child);
    }
  }
  for (const draw of entryDraws(instruction)) draws.push(draw);
  return draws;
}

/**
 * Whether the work of `instruction` can draw by what its effects say, whatever site the draw has: an assignment to a
 * property whose write may end a timer's round (`writeDraws`), or an operand node that may draw
 * (`expressionEffects`), such as a timer's `pause()`, which may end a round that is due and draw the next one (its
 * site is the timer's own), or a call whose effects the engine does not know. Over-offers by name.
 */
export function drawsByEffect(instruction: Instruction): boolean {
  if (hasRole(instruction, "assignment")) {
    const { property } = storeTarget(instruction.target);
    if (property !== null && writeDraws(property.name)) return true;
  }
  for (const expression of instructionExpressions(instruction)) {
    const pending: ExpressionPlan[] = [expression];
    while (pending.length > 0) {
      const node = pending.pop()!;
      if (expressionEffects(node).draws) return true;
      for (const child of evaluatedChildren(node)) pending.push(child);
    }
  }
  return false;
}

/**
 * The sites the runtime entry of `instruction` draws at besides its operands: a `wait`'s or a timer's ranged
 * duration, and a repeating ranged timer's later rounds (`timerRepeat`), which its lifecycle draws where the duration
 * stands; a transfer's glob destination. A round that an assignment's store entry or a method ends draws at its
 * timer's site, not here (`drawsByEffect`). Every kind has its case, so a kind added without one fails to compile.
 */
function entryDraws(instruction: Instruction): readonly InstructionDraw[] {
  switch (instruction.kind) {
    case "wait":
    case "startTimer": {
      if (!drawsTimerDuration(instruction)) return [];
      const first: InstructionDraw = { kind: "duration", span: instruction.duration.span };
      // Each round of a repeating ranged timer draws where its duration stands. Restore refuses a range on a timer whose
      // duration has no duration unit after it or is written as a number, so other repeating timers never draw a
      // round.
      return "repeat" in instruction && instruction.repeat
        ? [first, { kind: "timerRepeat", span: instruction.duration.span }]
        : [first];
    }
    case "transfer":
      return "pick" in instruction.destination ? [{ kind: "glob", span: instruction.span }] : [];
    case "say":
    case "declareSpeaker":
    case "assign":
    case "returnVoid":
    case "returnValue":
    case "declareGlobal":
    case "declareBinding":
    case "storeTemporary":
    case "bindDefaultParameter":
    case "prepareSayText":
    case "prepareReference":
    case "evaluate":
    case "validateAssignmentTarget":
    case "validateCallReceiver":
    case "jumpIfFalse":
    case "loopStart":
    case "callFunction":
    case "showPermanentButton":
    case "showImage":
    case "capture":
    case "fileStore":
    case "lock":
    case "storageWrite":
    case "playMedia":
    case "interaction":
    case "setDefaultSpeaker":
    case "copyPlayerProfile":
    case "enterScope":
    case "leaveScope":
    case "jump":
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
    case "showCamera":
    case "hideCamera":
    case "stopAudio":
    case "goto":
    case "end":
    case "exit":
      return [];
  }
  instruction satisfies never;
  return [];
}

/**
 * Whether an instruction may draw a duration from a range, after evaluating all its operands: a wait or a timer,
 * blocking or not, whose duration has a unit after it and is not a number written in the source.
 */
export function drawsTimerDuration(
  instruction: Instruction,
): instruction is Extract<Instruction, { readonly duration: unknown }> {
  return (
    "duration" in instruction &&
    instruction.unit !== null &&
    instruction.duration.kind !== "literal" &&
    instruction.duration.kind !== "duration" &&
    instruction.duration.kind !== "calendarDuration"
  );
}
