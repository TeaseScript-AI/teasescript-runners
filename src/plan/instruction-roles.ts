import type { Instruction } from "./model.js";

/**
 * The questions that several readers of a plan ask of an instruction and no field of the model answers: a kind says yes
 * by the question's name, else `false`. A question that one place asks, or whose answer is code over a kind's own
 * fields, is a complete `switch` there; one that a field answers reads the field, as `callsFunction` does.
 */
type Decisions = readonly [
  /** Stores a value into a target that is there already. */
  assignment: "assignment" | false,
  /** Prepares a reference, a path walked once, in `destinationTemporary`. */
  reference: "reference" | false,
  /** Keeps a value in a temporary. */
  temporary: "temporary" | false,
  /** Ends the use of one temporary. */
  clear: "clear" | false,
  /** Goes on at `target` where its `condition` is false. */
  branch: "branch" | false,
  /** Goes on at its `target`, whatever the values. */
  jump: "jump" | false,
  /** Starts a timer, whose handle goes to `destinationTemporary` where it is used. */
  timer: "timer" | false,
  /** Stops a play of audio or a stage's video, whose playback it first commits, which can finish it. */
  stopsMedia: "stopsMedia" | false,
];
type InstructionRole = Exclude<Decisions[number], false>;

/** Each kind's answers, in the questions' order: a new kind or a new question needs every one. */
const ROLES = {
  declareGlobal: [false, false, false, false, false, false, false, false],
  declareSpeaker: [false, false, false, false, false, false, false, false],
  setDefaultSpeaker: [false, false, false, false, false, false, false, false],
  copyPlayerProfile: [false, false, false, false, false, false, false, false],
  enterScope: [false, false, false, false, false, false, false, false],
  leaveScope: [false, false, false, false, false, false, false, false],
  declareBinding: [false, false, false, false, false, false, false, false],
  prepareReference: [false, "reference", false, false, false, false, false, false],
  validateAssignmentTarget: [false, false, false, false, false, false, false, false],
  assign: ["assignment", false, false, false, false, false, false, false],
  validateCallReceiver: [false, false, false, false, false, false, false, false],
  evaluate: [false, false, false, false, false, false, false, false],
  jumpIfFalse: [false, false, false, false, "branch", false, false, false],
  jump: [false, false, false, false, false, "jump", false, false],
  loopStart: [false, false, false, false, false, false, false, false],
  loopControl: [false, false, false, false, false, false, false, false],
  storeTemporary: [false, false, "temporary", false, false, false, false, false],
  prepareSaySpeaker: [false, false, false, false, false, false, false, false],
  prepareSayContextualSpeaker: [false, false, false, false, false, false, false, false],
  prepareSayText: [false, false, false, false, false, false, false, false],
  prepareInteractionSpeaker: [false, false, false, false, false, false, false, false],
  clearTemporary: [false, false, false, "clear", false, false, false, false],
  clearTemporaries: [false, false, false, false, false, false, false, false],
  callFunction: [false, false, false, false, false, false, false, false],
  bindSuppliedParameter: [false, false, false, false, false, false, false, false],
  beginFunctionDefaults: [false, false, false, false, false, false, false, false],
  prepareParameterDefault: [false, false, false, false, false, false, false, false],
  bindDefaultParameter: [false, false, false, false, false, false, false, false],
  enterFunctionBody: [false, false, false, false, false, false, false, false],
  returnValue: [false, false, false, false, false, false, false, false],
  returnVoid: [false, false, false, false, false, false, false, false],
  say: [false, false, false, false, false, false, false, false],
  wait: [false, false, false, false, false, false, false, false],
  startTimer: [false, false, false, false, false, false, "timer", false],
  showImage: [false, false, false, false, false, false, false, "stopsMedia"],
  showCamera: [false, false, false, false, false, false, false, false],
  hideCamera: [false, false, false, false, false, false, false, false],
  showPermanentButton: [false, false, false, false, false, false, false, false],
  storageWrite: [false, false, false, false, false, false, false, false],
  playMedia: [false, false, false, false, false, false, false, false],
  stopAudio: [false, false, false, false, false, false, false, "stopsMedia"],
  interaction: [false, false, false, false, false, false, false, false],
  capture: [false, false, false, false, false, false, false, false],
  fileStore: [false, false, false, false, false, false, false, false],
  lock: [false, false, false, false, false, false, false, false],
  goto: [false, false, false, false, false, false, false, false],
  transfer: [false, false, false, false, false, false, false, false],
  end: [false, false, false, false, false, false, false, false],
  exit: [false, false, false, false, false, false, false, false],
} as const satisfies { readonly [K in Instruction["kind"]]: Decisions };

type KindsOf<R extends InstructionRole> = {
  [K in keyof typeof ROLES]: R extends (typeof ROLES)[K][number] ? K : never;
}[keyof typeof ROLES];

/** `instruction` is a plan's, or what a play's facts say of one (`ProgramSite`). */
export function hasRole<
  R extends InstructionRole,
  I extends { readonly kind: Instruction["kind"] } = Instruction,
>(instruction: I | undefined, role: R): instruction is Extract<I, { readonly kind: KindsOf<R> }> {
  return instruction !== undefined && kindHasRole(instruction.kind, role);
}

export function kindHasRole(kind: Instruction["kind"], role: InstructionRole): boolean {
  // (a plan from outside the model can still hold another kind at run time)
  const roles: readonly (InstructionRole | false)[] | undefined = ROLES[kind];
  if (roles === undefined) throw new Error(`No roles for instruction kind ${String(kind)}.`);
  return roles.includes(role);
}

/** Whether the instruction, a plan's or what a play's facts say of one, calls a function of the script. */
export function callsFunction<I extends object = Instruction>(
  instruction: I | undefined,
): instruction is Extract<I, { readonly arguments: unknown }> {
  return instruction !== undefined && "arguments" in instruction;
}

/** Whether the instruction, a plan's or what a play's facts say of one, starts a play of media. */
export function playsMedia<I extends object = Instruction>(
  instruction: I | undefined,
): instruction is Extract<I, { readonly media: unknown }> {
  return instruction !== undefined && "media" in instruction;
}
