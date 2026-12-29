import type { Instruction } from "./model.js";

/**
 * What readers of a plan ask of an instruction, yes or no. A question whose answer is code over a kind's own fields is
 * a complete `switch`; one that a field answers reads the field.
 */
type InstructionRole =
  /** Calls a function of the script, whose result goes to `destinationTemporary`. */
  | "call"
  /** Stores a value into a target that is there already. */
  | "assignment"
  /** Prepares a reference, a path walked once, in `destinationTemporary`. */
  | "reference"
  /** Keeps a value in a temporary. */
  | "temporary"
  /** Ends the use of one temporary. */
  | "clear"
  /** Ends the use of temporaries, one or several, and sets none. */
  | "unset"
  /** Goes on at `target` where its `condition` is false. */
  | "branch"
  /** Opens the state of a loop (`loopId`), which a frame keeps until the loop is left. */
  | "loop"
  /** Goes on in another file, by a `goto` or by a `call`, which comes back (`mode`). */
  | "transfer"
  /** Starts a timer, or a play of media, whose handle goes to `destinationTemporary` where it is used. */
  | "timer"
  | "media"
  /** Creates blocks that run later (`PlanControlFlow.handlersOf`). */
  | "blocks"
  /** Stops a play of audio or a stage's video, whose playback it first commits, which can finish it. */
  | "stopsMedia"
  /** Counts as a wait where the compiler checks when a block may start; `instructionWaits` counts fewer. */
  | "mayWait";

/** Each kind's roles: a new kind is decided here once, and its fields are checked where a role is asked. */
const ROLES = {
  declareGlobal: [],
  declareSpeaker: [],
  setDefaultSpeaker: [],
  copyPlayerProfile: [],
  enterScope: [],
  leaveScope: [],
  declareBinding: [],
  prepareReference: ["reference"],
  validateAssignmentTarget: [],
  assign: ["assignment"],
  validateCallReceiver: [],
  evaluate: [],
  jumpIfFalse: ["branch"],
  jump: [],
  loopStart: ["loop"],
  loopControl: [],
  storeTemporary: ["temporary"],
  prepareSaySpeaker: [],
  prepareSayContextualSpeaker: [],
  prepareSayText: [],
  prepareInteractionSpeaker: [],
  clearTemporary: ["clear", "unset"],
  clearTemporaries: ["unset"],
  callFunction: ["call"],
  bindSuppliedParameter: [],
  beginFunctionDefaults: [],
  prepareParameterDefault: [],
  bindDefaultParameter: [],
  enterFunctionBody: [],
  returnValue: [],
  returnVoid: [],
  say: ["mayWait"],
  wait: ["mayWait"],
  startTimer: ["timer", "blocks"],
  showImage: ["stopsMedia", "mayWait"],
  showCamera: ["mayWait"],
  hideCamera: ["mayWait"],
  showPermanentButton: ["blocks"],
  storageWrite: ["mayWait"],
  playMedia: ["media", "blocks", "mayWait"],
  stopAudio: ["stopsMedia", "mayWait"],
  interaction: ["mayWait"],
  capture: ["mayWait"],
  fileStore: ["mayWait"],
  lock: ["mayWait"],
  goto: [],
  transfer: ["transfer"],
  end: [],
  exit: [],
} as const satisfies { readonly [K in Instruction["kind"]]: readonly InstructionRole[] };

type KindsOf<R extends InstructionRole> = {
  [K in keyof typeof ROLES]: R extends (typeof ROLES)[K][number] ? K : never;
}[keyof typeof ROLES];

export function hasRole<R extends InstructionRole>(
  instruction: Instruction | undefined,
  role: R,
): instruction is Extract<Instruction, { readonly kind: KindsOf<R> }> {
  return instruction !== undefined && kindHasRole(instruction.kind, role);
}

export function kindHasRole(kind: Instruction["kind"], role: InstructionRole): boolean {
  const roles: readonly InstructionRole[] = ROLES[kind];
  return roles.includes(role);
}
