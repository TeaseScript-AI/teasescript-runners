import { RANDOM_DRAW_KINDS, type SemanticRandomDrawKind } from "../language-facts.js";
import {
  changesAnything,
  drawKind,
  evaluatedChildren,
  expressionEffects,
  writeDraws,
} from "./effect-facts.js";
import {
  instructionExpressions,
  storeTarget,
  transferDestination,
  type TransferDestination,
} from "./instruction-expressions.js";
import { hasRole } from "./instruction-roles.js";
import type {
  ExpressionPlan,
  Instruction,
  PlanSourceLocation,
  StartTimerInstruction,
} from "./model.js";

/** A draw an instruction can take, by its kind, at the span its site names. */
export interface InstructionDraw {
  readonly kind: SemanticRandomDrawKind;
  readonly span: PlanSourceLocation;
}

/** The draws an instruction's runtime entry takes after its operands (`entryDraws`). */
type EntryDrawKind = "duration" | "timerRepeat" | "glob";
type OperandDrawKind = Exclude<SemanticRandomDrawKind, EntryDrawKind>;

const ENTRY_DRAWS: Readonly<Record<EntryDrawKind, true>> = {
  duration: true,
  timerRepeat: true,
  glob: true,
};
/** Whether an instruction takes a draw of `kind` in an operand (`operandDraws`), not at its entry. */
export function isOperandDraw(kind: SemanticRandomDrawKind): kind is OperandDrawKind {
  return !Object.hasOwn(ENTRY_DRAWS, kind);
}
export const OPERAND_DRAW_KINDS: readonly OperandDrawKind[] =
  RANDOM_DRAW_KINDS.filter(isOperandDraw);

/**
 * The draws `instruction` can take: those of its operands (`operandDraws`), then what its runtime entry draws after them
 * (`entryDraws`). An author's call draws nothing here: its callee's instructions take their own draws.
 */
export function instructionDraws(instruction: Instruction): readonly InstructionDraw[] {
  return [...operandDraws(instruction), ...entryDraws(entryStep(instruction), (span) => span)];
}

/**
 * The draws of `instruction`'s operands: each node of its expressions that draws itself (`drawKind`) and each
 * placeholder of a text, at its own span.
 */
function operandDraws(
  instruction: Instruction,
): readonly (InstructionDraw & { readonly kind: OperandDrawKind })[] {
  const draws: (InstructionDraw & { readonly kind: OperandDrawKind })[] = [];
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
        case "fixed":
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
        case "testedPath":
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

/** What an instruction's entry draws of a range: nothing, its duration, or that and the duration of each later round. */
export type RangeDraws = "none" | "first" | "rounds";

/**
 * What an entry's own draws follow from: a plan's instruction (`entryStep`), or what a play's facts say of one. `At` is
 * how it gives an operand's span.
 */
export type EntryStep<At> =
  | { readonly kind: Exclude<Instruction["kind"], "wait" | "startTimer" | "transfer"> }
  | { readonly kind: "wait"; readonly ranged: At | null }
  | { readonly kind: "startTimer"; readonly duration: At; readonly draws: RangeDraws }
  | {
      readonly kind: "transfer";
      readonly span: PlanSourceLocation;
      readonly destination: { readonly kind: TransferDestination["kind"] };
    };

function entryStep(instruction: Instruction): EntryStep<PlanSourceLocation> {
  switch (instruction.kind) {
    case "wait":
      return { kind: instruction.kind, ranged: rangedDuration(instruction) };
    case "startTimer":
      return {
        kind: instruction.kind,
        duration: instruction.duration.span,
        draws: timerDraws(instruction),
      };
    case "transfer":
      return {
        kind: instruction.kind,
        span: instruction.span,
        destination: transferDestination(instruction),
      };
    default:
      return { kind: instruction.kind };
  }
}

/** The span a blocking wait or timer draws its duration at, where it does. */
export function rangedDuration(
  instruction: Extract<Instruction, { readonly kind: "wait" }>,
): PlanSourceLocation | null {
  return drawsTimerDuration(instruction) ? instruction.duration.span : null;
}

/**
 * Each round of a repeating ranged timer draws where its duration stands. Restore refuses a range on a timer whose
 * duration has no duration unit after it or is written as a number, so other repeating timers never draw a round.
 */
export function timerDraws(instruction: StartTimerInstruction): RangeDraws {
  if (!drawsTimerDuration(instruction)) return "none";
  return instruction.repeat ? "rounds" : "first";
}

const NO_DRAWS: readonly InstructionDraw[] = Object.freeze([]);

/**
 * The draws the runtime entry of an instruction takes besides its operands: a `wait`'s or a timer's ranged duration, and
 * a repeating ranged timer's later rounds (`timerRepeat`), which its lifecycle draws where the duration stands; a
 * transfer's glob destination. A round that an assignment's store entry or a method ends draws at its timer's site, not
 * here (`drawsByEffect`). Every kind has its case, so a kind added without one fails to compile.
 */
export function entryDraws<At>(
  step: EntryStep<At>,
  spanOf: (at: At) => PlanSourceLocation,
): readonly InstructionDraw[] {
  switch (step.kind) {
    case "wait":
      return step.ranged === null ? NO_DRAWS : [{ kind: "duration", span: spanOf(step.ranged) }];
    case "startTimer": {
      if (step.draws === "none") return NO_DRAWS;
      const span = spanOf(step.duration);
      const first: InstructionDraw = { kind: "duration", span };
      return step.draws === "first" ? [first] : [first, { kind: "timerRepeat", span }];
    }
    case "transfer":
      return step.destination.kind === "pick" ? [{ kind: "glob", span: step.span }] : NO_DRAWS;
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
      return NO_DRAWS;
  }
  step satisfies never;
  return NO_DRAWS;
}

/**
 * Whether an instruction may draw a duration from a range, after evaluating all its operands: a wait or a timer,
 * blocking or not, whose duration has a unit after it and is not a number written in the source.
 */
function drawsTimerDuration(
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

/**
 * Whether an instruction may change runtime state before a later draw of the same instruction. Such an instruction
 * keeps a copy of the state while control is on, because undoing it takes more than the counters a unit restores. An
 * instruction that evaluates several expressions counts a change in one before a draw in any other, whatever their
 * order; within one expression the evaluation order decides.
 */
function mayChangeBeforeDraw(instruction: Instruction): boolean {
  switch (instruction.kind) {
    // A staged say or speaker changes only its stage, which a pause drops.
    case "say":
    case "declareSpeaker":
      return false;
    // A write such as `timer.remaining = …` changes the timer, then may end its round, which draws the next one.
    case "assign": {
      const { property } = storeTarget(instruction.target);
      return (
        (property !== null && writeDraws(property.name)) ||
        operandsChangeBeforeDraw(instruction, false)
      );
    }
    // A ranged duration is drawn after every operand.
    case "wait":
    case "startTimer":
      return operandsChangeBeforeDraw(instruction, drawsTimerDuration(instruction));
    // A glob destination is drawn before the transfer changes anything.
    case "transfer":
    // A return from a block draws after its own work, which the state decides.
    case "returnVoid":
    case "returnValue":
    // The others draw nothing after their own work, which follows their operands.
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
      return operandsChangeBeforeDraw(instruction, false);
  }
  instruction satisfies never;
  // A kind without its case keeps a state copy, which undoes anything.
  return true;
}

/**
 * Whether an operand of the instruction may change state before a draw of another operand, or before a draw of the
 * instruction's own after all its operands (`drawsLast`); within one operand the evaluation order decides, and across
 * operands any order counts.
 */
function operandsChangeBeforeDraw(instruction: Instruction, drawsLast: boolean): boolean {
  const facts = instructionExpressions(instruction).map(analyseExpression);
  return facts.some(
    (fact, index) =>
      fact.changeBeforeDraw ||
      (fact.changes &&
        (drawsLast || facts.some((other, position) => position !== index && other.draws))),
  );
}

/**
 * Post-order facts about an expression, from `expressionEffects` of each node: whether it changes state, draws, and
 * changes state before a later draw.
 */
function analyseExpression(root: ExpressionPlan): {
  readonly changes: boolean;
  readonly draws: boolean;
  readonly changeBeforeDraw: boolean;
} {
  let changes = false;
  let draws = false;
  let changeBeforeDraw = false;
  const draw = (): void => {
    draws = true;
    if (changes) changeBeforeDraw = true;
  };
  // Post-order, children in evaluation order: a node's own draw or change follows its children's.
  const work: { node: ExpressionPlan; entered: boolean }[] = [{ node: root, entered: false }];
  while (work.length > 0) {
    const item = work.pop()!;
    const node = item.node;
    if (!item.entered) {
      work.push({ node, entered: true });
      const children = evaluatedChildren(node);
      for (let index = children.length - 1; index >= 0; index -= 1)
        work.push({ node: children[index]!, entered: false });
      continue;
    }
    const effects = expressionEffects(node);
    if (effects.draws && !effects.drawsAfterChange) draw();
    if (changesAnything(effects)) changes = true;
    if (effects.draws && effects.drawsAfterChange) draw();
  }
  return { changes, draws, changeBeforeDraw };
}

/**
 * What `instruction` may do for an author's unit (`statement-units.ts`): draw, draw by what its effects say whatever the
 * draw's site (`drawsByEffect`), which a timer's round drawn there is among, and change state before a draw of its own
 * (`mayChangeBeforeDraw`).
 */
export function instructionDrawFacts(instruction: Instruction): {
  readonly draws: boolean;
  readonly rounds: boolean;
  readonly changesBeforeDraw: boolean;
} {
  const rounds = drawsByEffect(instruction);
  return {
    draws: rounds || instructionDraws(instruction).length > 0,
    rounds,
    changesBeforeDraw: mayChangeBeforeDraw(instruction),
  };
}
