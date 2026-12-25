import type { ExpressionPlan, Instruction, PreparedInteractionUiPayload } from "./model.js";
import { expressionPlanChildren } from "./expression-children.js";

/** The temporaries an instruction reads, given the loop whose frame is innermost when it runs. */
export function requiredInstructionTemporaries(
  instruction: Instruction,
  activeLoopId: number | null,
): ReadonlySet<number> {
  const output = new Set<number>();
  const collect = (expression: ExpressionPlan): void => {
    collectExpressionTemporaries(expression, output);
  };
  switch (instruction.kind) {
    case "declareSpeaker":
      instruction.properties.forEach((property) => collect(property.value));
      break;
    case "declareGlobal":
    case "declareBinding":
      collect(instruction.value);
      break;
    case "prepareReference":
      collect(instruction.expression);
      break;
    case "validateAssignmentTarget":
      collect(instruction.target);
      break;
    case "assign":
      collect(instruction.value);
      collect(instruction.target);
      break;
    case "validateCallReceiver":
      collect(instruction.receiver);
      break;
    case "evaluate":
      collect(instruction.expression);
      break;
    case "jumpIfFalse":
      collect(instruction.condition);
      break;
    case "loopStart":
      // A repeat or for loop evaluates its expression only when it starts, not when it continues.
      if (instruction.loopKind === "while" || activeLoopId !== instruction.loopId) {
        collect(instruction.expression);
      }
      break;
    case "storeTemporary":
      collect(instruction.value);
      // a default that repairs a record reads it from its own temporary
      if (instruction.repair !== undefined) output.add(instruction.temporaryId);
      break;
    case "bindDefaultParameter":
    case "prepareSayText":
    case "returnValue":
      collect(instruction.value);
      break;
    case "prepareSayContextualSpeaker":
      output.add(instruction.speakerTemporary);
      break;
    case "callFunction":
      instruction.arguments.forEach((argument) =>
        collectExpressionTemporaries(argument.value, output),
      );
      break;
    case "transfer":
      if ("value" in instruction.destination) collect(instruction.destination.value);
      break;
    case "setDefaultSpeaker":
    case "copyPlayerProfile":
    case "prepareInteractionSpeaker":
    case "enterScope":
    case "leaveScope":
    case "jump":
    case "loopControl":
    case "clearTemporary":
    case "clearTemporaries":
    case "bindSuppliedParameter":
    case "beginFunctionDefaults":
    case "prepareParameterDefault":
    case "enterFunctionBody":
    case "returnVoid":
    case "exit":
    case "prepareSaySpeaker":
    case "showCamera":
    case "hideCamera":
    case "stopAudio":
    case "goto":
    case "end":
      break;
    case "say":
      if (typeof instruction.textTemporary === "number") output.add(instruction.textTemporary);
      else collect(instruction.value);
      if (typeof instruction.speakerTemporary === "number")
        output.add(instruction.speakerTemporary);
      if (typeof instruction.pacing === "object") collect(instruction.pacing);
      if (instruction.presentation !== null) collect(instruction.presentation);
      break;
    case "wait":
      collect(instruction.duration);
      if (typeof instruction.display === "object") collect(instruction.display);
      if (instruction.label !== null) collect(instruction.label);
      break;
    case "startTimer":
      collect(instruction.duration);
      if (typeof instruction.display === "object") collect(instruction.display);
      if (instruction.label !== null) collect(instruction.label);
      break;
    case "showPermanentButton":
      collect(instruction.text);
      break;
    case "showImage":
      if (instruction.image !== null) collect(instruction.image);
      break;
    case "capture":
      if (instruction.tags !== null) collect(instruction.tags);
      break;
    case "fileStore":
      collect(instruction.value);
      if (instruction.files !== null) collect(instruction.files);
      break;
    case "lock":
      collect(instruction.value);
      if (instruction.password !== null) collect(instruction.password);
      if (instruction.passwordField?.hint) collect(instruction.passwordField.hint);
      if (instruction.publicKey !== null) collect(instruction.publicKey);
      if (instruction.key !== null) collect(instruction.key);
      if (instruction.timeLock !== null) collect(instruction.timeLock);
      break;
    case "storageWrite":
      if (instruction.value !== null) collect(instruction.value);
      collect(instruction.key);
      break;
    case "playMedia":
      collect(instruction.file);
      if (instruction.repeat.kind === "value") collect(instruction.repeat.value);
      if (instruction.repeat.kind === "times") collect(instruction.repeat.count);
      for (const operand of [instruction.startAt, instruction.endAt, instruction.volume]) {
        if (operand !== null) collect(operand);
      }
      for (const cue of instruction.cues) collect(cue.offset);
      break;
    case "interaction":
      if ("preparedUi" in instruction) {
        output.add(instruction.speakerTemporary);
        for (const operand of preparedInteractionOperands(instruction.preparedUi))
          output.add(operand);
      }
      break;
    default:
      instruction satisfies never;
  }
  return output;
}

type PreparedKind = PreparedInteractionUiPayload["kind"];
type PreparedOf<K extends PreparedKind> = Extract<
  PreparedInteractionUiPayload,
  { readonly kind: K }
>;
/** The fields of kind `K` that hold a number or nothing: in a plan's prepared UI, a temporary, or `null` for none. */
type NumberFieldOf<K extends PreparedKind> = {
  [F in keyof PreparedOf<K>]-?: PreparedOf<K>[F] extends number | null | undefined ? F : never;
}[keyof PreparedOf<K>];

/**
 * Each kind's operand fields in position order, which both lists a prepared interaction's operands and numbers its
 * descriptor's fields: generated code passes the operands in this order, and the runtime reads them by it.
 */
const OPERAND_FIELDS = {
  button: ["buttonLabelTemporary", "backgroundTemporary", "timeoutTemporary"],
  text: ["hintTemporary", "prefillTemporary"],
  number: ["hintTemporary", "prefillTemporary"],
  temporal: ["hintTemporary", "prefillTemporary"],
  password: ["hintTemporary"],
  choice: ["optionsTemporary", "prefillTemporary"],
  popup: ["messageTemporary", "buttonTextTemporary"],
  url: ["urlTemporary", "buttonTextTemporary", "alwaysButtonTemporary"],
  export: ["textTemporary", "titleTemporary", "fileNameTemporary"],
  import: ["titleTemporary", "prefillTemporary"],
  image: ["requestTemporary"],
  form: ["requestTemporary"],
} as const satisfies { readonly [K in PreparedKind]: readonly NumberFieldOf<K>[] };

// Every number field of a kind is in its row: a new temporary of a prepared UI is listed and numbered, or this fails.
type UnlistedOperand = {
  [K in PreparedKind]: Exclude<NumberFieldOf<K>, (typeof OPERAND_FIELDS)[K][number]>;
}[PreparedKind];
const everyOperandListed: [UnlistedOperand] extends [never] ? true : UnlistedOperand = true;
void everyOperandListed;

type OperandField = (typeof OPERAND_FIELDS)[PreparedKind][number];
/** A prepared UI read by its operand fields alone, each a number, `null` or absent. */
type OperandValues = Readonly<Partial<Record<OperandField, number | null>>>;

/** The operand fields of `prepared`'s kind; none for a kind the table lacks, any value in a plan not yet validated. */
function operandFields(prepared: PreparedInteractionUiPayload): readonly OperandField[] {
  const kind: unknown = prepared.kind;
  return typeof kind === "string" && Object.hasOwn(OPERAND_FIELDS, kind)
    ? OPERAND_FIELDS[prepared.kind]
    : [];
}

/** `prepared`'s operands in position order, and, into `positions` where given, each operand field's position. */
function operandsOf(
  prepared: PreparedInteractionUiPayload,
  positions: Partial<Record<OperandField, number>> | null,
): readonly number[] {
  const fields: OperandValues = prepared;
  const operands: number[] = [];
  for (const field of operandFields(prepared)) {
    const temporary = fields[field];
    if (typeof temporary !== "number") continue;
    let position = operands.indexOf(temporary);
    if (position === -1) position = operands.push(temporary) - 1;
    if (positions !== null) positions[field] = position;
  }
  return operands;
}

/**
 * The operands of a prepared interaction's UI, its temporaries in position order (`OPERAND_FIELDS`), a field the plan
 * leaves out or holds as `null` taking no position, a temporary named twice its first one.
 */
export function preparedInteractionOperands(
  prepared: PreparedInteractionUiPayload,
): readonly number[] {
  return operandsOf(prepared, null);
}

/**
 * `prepared`'s operands, and its descriptor: `prepared` with each operand field holding its temporary's position in
 * the operands instead, every other field and the fields' order as they are.
 */
export function numberedPreparedInteraction(prepared: PreparedInteractionUiPayload): {
  readonly descriptor: PreparedInteractionUiPayload;
  readonly operands: readonly number[];
} {
  const positions: Partial<Record<OperandField, number>> = {};
  const operands = operandsOf(prepared, positions);
  return { descriptor: { ...prepared, ...positions }, operands };
}

/** The temporaries an instruction sets or clears, so that nothing earlier on the path holds them for later. */
export function instructionKilledTemporaries(instruction: Instruction): ReadonlySet<number> {
  switch (instruction.kind) {
    case "storeTemporary":
      return instruction.defaultTemporary === undefined
        ? new Set([instruction.temporaryId])
        : new Set([instruction.temporaryId, instruction.defaultTemporary]);
    case "prepareSayText":
    case "prepareSaySpeaker":
    case "prepareSayContextualSpeaker":
      return new Set([instruction.destinationTemporary]);
    case "prepareInteractionSpeaker":
      return new Set([instruction.destinationTemporary]);
    case "prepareReference":
      return new Set([instruction.destinationTemporary]);
    case "clearTemporary":
      return new Set([instruction.temporaryId]);
    case "clearTemporaries":
      return new Set(instruction.temporaryIds);
    case "callFunction":
      return new Set([instruction.destinationTemporary]);
    case "capture":
      return new Set([instruction.destinationTemporary]);
    case "fileStore":
    case "lock":
      return instruction.defaultTemporary === null
        ? new Set([instruction.destinationTemporary])
        : new Set([instruction.destinationTemporary, instruction.defaultTemporary]);
    case "say":
      return instruction.destinationTemporary === undefined
        ? new Set<number>()
        : new Set([instruction.destinationTemporary]);
    case "interaction":
    case "startTimer":
    case "playMedia":
    case "showCamera":
    case "showPermanentButton":
      return instruction.destinationTemporary === null
        ? new Set<number>()
        : new Set([instruction.destinationTemporary]);
    case "declareGlobal":
    case "declareSpeaker":
    case "setDefaultSpeaker":
    case "copyPlayerProfile":
    case "enterScope":
    case "leaveScope":
    case "declareBinding":
    case "validateAssignmentTarget":
    case "assign":
    case "validateCallReceiver":
    case "evaluate":
    case "jumpIfFalse":
    case "jump":
    case "loopStart":
    case "loopControl":
    case "bindSuppliedParameter":
    case "beginFunctionDefaults":
    case "prepareParameterDefault":
    case "bindDefaultParameter":
    case "enterFunctionBody":
    case "returnValue":
    case "returnVoid":
    case "wait":
    case "showImage":
    case "hideCamera":
    case "storageWrite":
    case "stopAudio":
    case "goto":
    case "transfer":
    case "end":
    case "exit":
      return new Set<number>();
  }
  instruction satisfies never;
  return new Set<number>();
}

/**
 * The temporaries live before an instruction that reads `read` and sets or clears `killed`, given those live after it.
 * Where one of the sets it is given is the answer it returns that set, so the many instructions that touch no live
 * temporary copy nothing.
 */
export function temporariesLiveBefore(
  read: ReadonlySet<number>,
  killed: ReadonlySet<number>,
  after: ReadonlySet<number>,
): ReadonlySet<number> {
  if (after.size === 0) return read;
  let live: Set<number> | null = null;
  for (const temporaryId of killed) {
    if (!after.has(temporaryId)) continue;
    live ??= new Set(after);
    live.delete(temporaryId);
  }
  for (const temporaryId of read) {
    if ((live ?? after).has(temporaryId)) continue;
    live ??= new Set(after);
    live.add(temporaryId);
  }
  return live ?? after;
}

function collectExpressionTemporaries(expression: ExpressionPlan, output: Set<number>): void {
  const pending = [expression];
  while (pending.length) {
    const current = pending.pop()!;
    switch (current.kind) {
      case "temporary":
      case "preparedReference":
        output.add(current.temporaryId);
        break;
      case "literal":
      case "regex":
      case "duration":
      case "calendarDuration":
      case "identifier":
      case "debugMode":
      case "playerProfileField":
      case "list":
      case "set":
      case "object":
      case "dict":
      case "group":
      case "template":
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
        current satisfies never;
    }
    const children = expressionPlanChildren(current);
    for (let i = children.length - 1; i >= 0; i--) pending.push(children[i]!);
  }
}
