import type {
  AssignmentTargetPlan,
  ExpressionPlan,
  IdentifierExpressionPlan,
  IndexExpressionPlan,
  Instruction,
  PartCheckPlan,
  PropertyExpressionPlan,
  TypeCheckPlan,
  PlanMissing,
} from "./model.js";

/**
 * The expression plans whose values the instruction reads when it runs, in no particular order: the runtime decides
 * it, and a lazy operand among them runs only on some ways (see `conditionalExpressionPlanChildren`). An assignment
 * target counts by what it reads: the object of a property, or the object and index of an element. An instruction that
 * reads only prepared temporaries gives none. A new instruction kind needs its expressions here alone.
 */
export function instructionExpressions(instruction: Instruction): readonly ExpressionPlan[] {
  switch (instruction.kind) {
    case "declareSpeaker":
      return instruction.properties.map((property) => property.value);
    case "declareGlobal":
    case "declareBinding":
    case "storeTemporary":
    case "bindDefaultParameter":
    case "prepareSayText":
    case "returnValue":
      return [instruction.value];
    case "prepareReference":
      return [instruction.expression];
    case "evaluate":
      return [instruction.expression];
    case "validateAssignmentTarget":
      return targetReads(instruction.target);
    case "assign":
      return [instruction.value, ...targetReads(instruction.target)];
    case "validateCallReceiver":
      return [instruction.receiver];
    case "jumpIfFalse":
      return [instruction.condition];
    case "loopStart":
      return [instruction.expression];
    case "callFunction":
      return instruction.arguments.map((argument) => argument.value);
    case "transfer":
      return "value" in instruction.destination ? [instruction.destination.value] : [];
    case "say":
      return [
        ...(typeof instruction.textTemporary === "number" ? [] : [instruction.value]),
        ...(typeof instruction.pacing === "object" ? [instruction.pacing] : []),
        ...(instruction.presentation === null ? [] : [instruction.presentation]),
      ];
    case "wait":
    case "startTimer":
      return [
        instruction.duration,
        ...(typeof instruction.display === "object" ? [instruction.display] : []),
        ...(instruction.label === null ? [] : [instruction.label]),
      ];
    case "showPermanentButton":
      return instruction.background === null
        ? [instruction.text]
        : [instruction.text, instruction.background];
    case "showImage":
      return instruction.image === null ? [] : [instruction.image];
    case "capture":
      return instruction.tags === null ? [] : [instruction.tags];
    case "fileStore":
      return [instruction.value, ...(instruction.files === null ? [] : [instruction.files])];
    case "lock":
      return [
        instruction.value,
        instruction.password,
        instruction.passwordField?.hint ?? null,
        instruction.publicKey,
        instruction.key,
        instruction.timeLock,
      ].filter((operand): operand is ExpressionPlan => operand !== null);
    case "storageWrite":
      return [...(instruction.value === null ? [] : [instruction.value]), instruction.key];
    case "playMedia":
      return [
        instruction.file,
        ...(instruction.repeat.kind === "value"
          ? [instruction.repeat.value]
          : instruction.repeat.kind === "times"
            ? [instruction.repeat.count]
            : []),
        ...[instruction.startAt, instruction.endAt, instruction.volume].filter(
          (operand): operand is ExpressionPlan => operand !== null,
        ),
        ...instruction.cues.map((cue) => cue.offset),
      ];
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
    case "returnVoid":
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

function targetReads(target: AssignmentTargetPlan): readonly ExpressionPlan[] {
  switch (target.kind) {
    case "identifier":
      return [];
    case "property":
      return [target.object];
    case "index":
      return [target.object, target.index];
  }
}

/** What a store writes, one of the three: a variable by its name, or a property or an element of its object. */
interface StoreTarget {
  readonly variable: IdentifierExpressionPlan | null;
  readonly property: PropertyExpressionPlan | null;
  readonly element: IndexExpressionPlan | null;
}

export function storeTarget(target: AssignmentTargetPlan): StoreTarget {
  switch (target.kind) {
    case "identifier":
      return { variable: target, property: null, element: null };
    case "property":
      return { variable: null, property: target, element: null };
    case "index":
      return { variable: null, property: null, element: target };
  }
}

/** What an instruction gives a variable, and its checks. */
export interface ValueStore {
  readonly value: ExpressionPlan;
  readonly typeCheck?: TypeCheckPlan;
  readonly partChecks?: readonly PartCheckPlan[];
}

/** `instruction` where it gives a variable its `value`, else `null`: every kind is named. */
export function valueStore(instruction: Instruction | undefined): ValueStore | null {
  switch (instruction?.kind) {
    case "declareGlobal":
    case "declareBinding":
    case "assign":
      return instruction;
    case undefined:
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
    case "storeTemporary":
    case "prepareSaySpeaker":
    case "prepareSayContextualSpeaker":
    case "prepareSayText":
    case "prepareInteractionSpeaker":
    case "clearTemporary":
    case "clearTemporaries":
    case "callFunction":
    case "bindSuppliedParameter":
    case "beginFunctionDefaults":
    case "prepareParameterDefault":
    case "bindDefaultParameter":
    case "enterFunctionBody":
    case "returnValue":
    case "returnVoid":
    case "say":
    case "wait":
    case "startTimer":
    case "showImage":
    case "showCamera":
    case "hideCamera":
    case "showPermanentButton":
    case "storageWrite":
    case "playMedia":
    case "stopAudio":
    case "interaction":
    case "capture":
    case "fileStore":
    case "lock":
    case "goto":
    case "transfer":
    case "end":
    case "exit":
      return null;
  }
  instruction satisfies never;
  return null;
}

/** Where a `goto` or `call` of another file leads. */
export type TransferDestination =
  | { readonly kind: "file"; readonly file: number }
  /** One of these, drawn. */
  | { readonly kind: "pick"; readonly files: readonly number[] }
  | ({ readonly kind: "missing" } & PlanMissing)
  | { readonly kind: "computed" };

export function transferDestination({
  destination,
}: Extract<Instruction, { readonly kind: "transfer" }>): TransferDestination {
  if ("value" in destination) return { kind: "computed" };
  if ("missing" in destination) return { kind: "missing", ...destination.missing };
  return "pick" in destination
    ? { kind: "pick", files: destination.pick.map(({ file }) => file) }
    : { kind: "file", file: destination.file };
}
