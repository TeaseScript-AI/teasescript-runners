import type { Instruction } from "./model.js";

/**
 * What several readers of a plan ask of an instruction, yes or no. A question that one place asks, or whose answer is
 * code over a kind's own fields, is a complete `switch` there; one that a field answers reads the field.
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
  /** Starts a timer, or a play of media, whose handle goes to `destinationTemporary` where it is used. */
  | "timer"
  | "media"
  /** Stops a play of audio or a stage's video, whose playback it first commits, which can finish it. */
  | "stopsMedia";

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
  jumpIfFalse: [],
  jump: [],
  loopStart: [],
  loopControl: [],
  storeTemporary: ["temporary"],
  prepareSaySpeaker: [],
  prepareSayContextualSpeaker: [],
  prepareSayText: [],
  prepareInteractionSpeaker: [],
  clearTemporary: ["clear"],
  clearTemporaries: [],
  callFunction: ["call"],
  bindSuppliedParameter: [],
  beginFunctionDefaults: [],
  prepareParameterDefault: [],
  bindDefaultParameter: [],
  enterFunctionBody: [],
  returnValue: [],
  returnVoid: [],
  say: [],
  wait: [],
  startTimer: ["timer"],
  showImage: ["stopsMedia"],
  showCamera: [],
  hideCamera: [],
  showPermanentButton: [],
  storageWrite: [],
  playMedia: ["media"],
  stopAudio: ["stopsMedia"],
  interaction: [],
  capture: [],
  fileStore: [],
  lock: [],
  goto: [],
  transfer: [],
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
