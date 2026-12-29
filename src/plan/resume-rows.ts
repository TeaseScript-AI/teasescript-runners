import {
  beforePlace,
  instructionOfPlace,
  type ResumePlace,
  startedPlace,
} from "./instruction-places.js";
import { hostResult } from "./held-results.js";
import { hasRole } from "./instruction-roles.js";
import type { ExpressionPlan, Instruction, InstructionPlan } from "./model.js";
import type { PlanWaits } from "./waits.js";

/**
 * The resume places a frame of generated code is saved at, read from the plan alone; fault handling and debug stops
 * decide their saved places separately. A place is a number of the plan (`instruction-places.ts`). One place may have
 * several roles: in `outer(f(b))` the place after the inner call is where its result waits and where the outer call
 * stands.
 */

/** A region of the plan: a file's root region, or an author function's or a block's. */
export type PlanRegion =
  | { readonly kind: "root"; readonly file: number }
  | { readonly kind: "function"; readonly functionId: number };

export type ResumeRole =
  /**
   * An author function's entry, or a file's entry from a `goto` or `call` of the file: the frame was entered and has
   * not run yet, and a block that became due may stand above it.
   */
  | "entry"
  /** A label of a file's root region, where a `goto` of the label enters it, as `entry`. */
  | "label"
  /**
   * `2i + 1` of an instruction that may wait (a `wait`, a `say` that is not instant, media, an interaction, a capture,
   * a storage write): the frame waits on its action, or the action has settled and the frame has not run on.
   */
  | "await"
  /** `2i + 1` of a file store or a lock, which waits and then runs instruction `i` again. */
  | "reentry"
  /** `2i` of an author call; the callee's frame stands above. */
  | "call"
  /** `2i` of a file `call`; the called file's root frame, or the one it went on to, stands above. */
  | "fileCall"
  /** `2(i + 1)` after a call or a file call, an author call's result in its destination; a block may stand above. */
  | "completedCall"
  /**
   * `2(i + 1)` after an instruction a block may start after there (`blockStartAfter`), either place a head may lead to
   * (`wayPlaces`), or `2(i + 1)` after the instruction that releases a result's handoff, where no later one takes that
   * result (`PlanWaits.takerOfHeldResult`); a block may stand above.
   */
  | "boundary"
  /** `2i` of an `exit` in a root region, where a halted session's base root frame stays (its bindings only). */
  | "exit";

declare const awaitResumePlaceBrand: unique symbol;

/**
 * The resume place `2i + 1` an action's owner names: an `await`'s or a `reentry`'s, of an instruction `i` that may
 * wait. Only `awaitResumePlace` makes one, so a plain number or a diagnostic place is refused where an owner takes it.
 */
export type AwaitResumePlace = ResumePlace & { readonly [awaitResumePlaceBrand]: true };

/**
 * `place` as an await's resume place: a positive safe odd integer, else an error. That the place has an `await` row is
 * checked where a table of places is built or loaded, since a `reentry` place is odd too.
 */
export function awaitResumePlace(place: ResumePlace): AwaitResumePlace {
  if (!Number.isSafeInteger(place) || place <= 0 || place % 2 !== 1)
    throw new Error(
      `An await's resume place is a positive odd whole number, but this is ${place}.`,
    );
  // EVIDENCE: invariant: the check above admits only a positive safe odd integer, which is all the brand records.
  return place as AwaitResumePlace;
}

/** An author call's row at its call place: the callee, the parameters it supplies, and where its result goes. */
export interface CallRow {
  readonly functionId: number;
  /** The indexes of the parameters the call supplies, ascending; the others are omitted. */
  readonly supplied: readonly number[];
  readonly destination: number;
}

export interface ResumeRow {
  readonly place: ResumePlace;
  readonly role: ResumeRole;
  readonly region: PlanRegion;
  /** For `call`: the call's row. */
  readonly call?: CallRow;
}

export interface ResumeRows {
  /** Every resume place of the plan with its rows, one per role, places ascending. */
  readonly places: ReadonlyMap<ResumePlace, readonly ResumeRow[]>;
  /**
   * The resume places from a play's await up to its statement's store of its handle (`storeOfPlay`), each with the
   * temporary that holds the handle until then: no block of that play starts there (V30, Cues; #8388).
   */
  readonly unstored: ReadonlyMap<ResumePlace, number>;
  /**
   * The instructions after a step that held due blocks back, up to the one that takes its result
   * (`PlanWaits.takerOfHeldResult`): at a Debug stop before one of them no such block starts. One may start before it,
   * over a question or at a call of the script's own function on the way.
   */
  readonly untaken: ReadonlySet<number>;
}

/** The resume places of a plan with their roles, places ascending: the one enumeration of where a frame is saved. */
export function resumePlaces(
  plan: InstructionPlan,
  waits: PlanWaits,
): ReadonlyMap<ResumePlace, readonly ResumeRole[]> {
  const roles = new Map<ResumePlace, ResumeRole[]>();
  const add = (place: ResumePlace, role: ResumeRole): void => {
    const list = roles.get(place);
    if (list === undefined) roles.set(place, [role]);
    else if (!list.includes(role)) list.push(role);
  };
  for (const file of plan.files) {
    add(beforePlace(file.entryInstruction), "entry");
    for (const label of file.labels) add(beforePlace(label.instruction), "label");
  }
  for (const definition of plan.functions) {
    if (definition.handler === null) add(beforePlace(definition.entryInstruction), "entry");
  }
  const rootRegion = rootRegionMembership(plan);
  plan.instructions.forEach((instruction, index) => {
    const own = resumeFacts(instruction);
    if (own.waits !== null) add(startedPlace(index), own.waits);
    const calls = hasRole(instruction, "call");
    if (calls || own.callsFile) {
      add(beforePlace(index), calls ? "call" : "fileCall");
      add(beforePlace(index + 1), "completedCall");
    }
    if (waits.takerOfHeldResult(index) === null) {
      const result = hostResult(instruction);
      if (result?.slot === "set") add(beforePlace(index + 1), "boundary");
      else if (result !== null && consumerReleases(plan.instructions[index + 1]))
        add(beforePlace(index + 2), "boundary");
    }
    if (own.leaves === "exit" && rootRegion[index] === true) add(beforePlace(index), "exit");
    const start = blockStartAfter(plan.instructions, index, waits);
    if (start === "boundary") add(beforePlace(index + 1), "boundary");
    else if (start === "way")
      for (const place of wayPlaces(instruction, index)) add(place, "boundary");
  });
  return new Map(
    [...roles].sort(([left], [right]) => left - right).map(([place, list]) => [place, list]),
  );
}

export function resumeRows(plan: InstructionPlan, waits: PlanWaits): ResumeRows {
  const regionOf = regionLookup(plan);
  const places = new Map<ResumePlace, readonly ResumeRow[]>();
  for (const [place, roles] of resumePlaces(plan, waits)) {
    places.set(
      place,
      roles.map((role) => resumeRow(plan, regionOf, place, role)),
    );
  }
  const unstored = new Map<ResumePlace, number>();
  const untaken = new Set<number>();
  // Up to where `untaken` is filled: the steps of one choice end at one instruction.
  let filled = 0;
  plan.instructions.forEach((instruction, index) => {
    const taker = waits.takerOfHeldResult(index);
    if (taker !== null)
      for (filled = Math.max(filled, index + 1); filled <= taker; filled += 1) untaken.add(filled);
    if (!hasRole(instruction, "media") || instruction.destinationTemporary === null) return;
    const store = storeOfPlay(plan.instructions, index);
    if (store === null) return;
    for (let at = index; at < store; at += 1)
      for (const place of [startedPlace(at), beforePlace(at + 1)])
        if (places.has(place)) unstored.set(place, instruction.destinationTemporary);
  });
  return { places, unstored, untaken };
}

/**
 * Whether a frame is entered at a place of each role: at a `call`, `fileCall` or `exit` place a frame is saved and stays
 * (a caller is entered at the call's `completedCall` place); at every other role its code runs on.
 */
const ENTERED: Readonly<Record<ResumeRole, boolean>> = {
  entry: true,
  label: true,
  await: true,
  reentry: true,
  call: false,
  fileCall: false,
  completedCall: true,
  boundary: true,
  exit: false,
};

/**
 * The places a frame of each region is entered at, ascending: each resume place in a role a frame is entered at, in the
 * region of the place's instruction, and, for `main.tease`'s root region, its start place `2 · startInstruction`, where
 * a fresh session enters it. One pass over the places, for every region at once.
 */
export function enteredPlaces(
  plan: InstructionPlan,
  waits: PlanWaits,
): (region: PlanRegion) => readonly ResumePlace[] {
  const key = (region: PlanRegion): string =>
    region.kind === "root" ? `root:${region.file}` : `function:${region.functionId}`;
  const places = new Map<string, ResumePlace[]>();
  const add = (region: PlanRegion, place: ResumePlace): void => {
    const list = places.get(key(region));
    if (list === undefined) places.set(key(region), [place]);
    // The places ascend, and every place of `main.tease`'s root region is at or after its start.
    else if (list.at(-1) !== place) list.push(place);
  };
  add({ kind: "root", file: 0 }, beforePlace(plan.files[0]!.startInstruction));
  const regionOf = regionLookup(plan);
  for (const [place, roles] of resumePlaces(plan, waits))
    for (const role of roles) if (ENTERED[role]) add(regionOf(instructionOfPlace(place)), place);
  return (region) => places.get(key(region)) ?? [];
}

function resumeRow(
  plan: InstructionPlan,
  regionOf: (index: number) => PlanRegion,
  place: ResumePlace,
  role: ResumeRole,
): ResumeRow {
  const index = instructionOfPlace(place);
  const region = regionOf(index);
  const instruction = plan.instructions[index];
  return role === "call" && hasRole(instruction, "call")
    ? { place, role, region, call: callRow(plan, instruction) }
    : { place, role, region };
}

/**
 * Where a block due at instruction `index` may start (#3718), `null` for nowhere: `"destination"` above the frame its
 * transition installs; `"way"` where an `if`'s or a loop's head leads (`wayPlaces`); `"boundary"` at `2(i + 1)`. The
 * store of a new timer's or play's handle has the boundary of that timer's or play's blocks, which so read the new
 * handle (V30, Expiry blocks and Cues; #7873, #8388); a video keeps its own too, for the video it replaced.
 */
export function blockStartAfter(
  instructions: readonly Instruction[],
  index: number,
  waits: PlanWaits,
): "boundary" | "destination" | "way" | null {
  if (startsBlocksOfStoredHandle(instructions, index, waits)) return "boundary";
  if (!waits.mayStartBlockWithoutWaitingAt(index)) return null;
  const instruction = instructions[index]!;
  switch (instruction.kind) {
    case "startTimer":
      return storeOfHandle(instructions, index) === null ? "boundary" : null;
    case "callFunction":
    case "returnValue":
    case "transfer":
      return "destination";
    case "jumpIfFalse":
    case "loopStart":
      return "way";
    case "declareGlobal":
    case "declareSpeaker":
    case "setDefaultSpeaker":
    case "copyPlayerProfile":
    case "enterScope":
    case "leaveScope":
    case "declareBinding":
    case "prepareReference":
    case "validateAssignmentTarget":
    case "assign":
    case "validateCallReceiver":
    case "evaluate":
    case "jump":
    case "loopControl":
    case "storeTemporary":
    case "prepareSaySpeaker":
    case "prepareSayContextualSpeaker":
    case "prepareSayText":
    case "prepareInteractionSpeaker":
    case "clearTemporary":
    case "clearTemporaries":
    case "bindSuppliedParameter":
    case "beginFunctionDefaults":
    case "prepareParameterDefault":
    case "bindDefaultParameter":
    case "enterFunctionBody":
    case "returnVoid":
    case "say":
    case "wait":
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
    case "end":
    case "exit":
      return "boundary";
  }
  instruction satisfies never;
  return "boundary";
}

/** Whether instruction `index` stores the handle of a timer or a play whose blocks may then start. */
function startsBlocksOfStoredHandle(
  instructions: readonly Instruction[],
  index: number,
  waits: PlanWaits,
): boolean {
  const start = startOfStoredHandle(instructions, index);
  if (start === null) return false;
  return hasRole(instructions[start], "timer")
    ? waits.mayStartBlockWithoutWaitingAt(start)
    : storeOfPlay(instructions, start) === index;
}

/** The instruction that binds or assigns the handle of the play with blocks at `index` as it is, else `null`. */
function storeOfPlay(instructions: readonly Instruction[], index: number): number | null {
  const play = instructions[index];
  return hasRole(play, "media") && (play.cues.length > 0 || play.finishFunctionId !== null)
    ? storeOfHandle(instructions, index)
    : null;
}

/** The instruction that binds or assigns the handle of the timer or media started at `index` as it is, else `null`. */
function storeOfHandle(instructions: readonly Instruction[], index: number): number | null {
  let next = index + 1;
  while (hasRole(instructions[next], "clear")) next += 1;
  return startOfStoredHandle(instructions, next) === index ? next : null;
}

/**
 * The `startTimer` or `playMedia` whose handle instruction `index` binds or assigns as it is, else `null`. Between the
 * two the lowering puts only the clears of its operands (`lowerTimerTask`, `lowerMediaTask`).
 */
export function startOfStoredHandle(
  instructions: readonly Instruction[],
  index: number,
): number | null {
  const store = instructions[index];
  const value = store === undefined ? null : storedValue(store);
  if (value === null) return null;
  switch (value.kind) {
    case "temporary":
      break;
    case "literal":
    case "regex":
    case "duration":
    case "calendarDuration":
    case "identifier":
    case "debugMode":
    case "playerProfileField":
    case "preparedReference":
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
      return null;
    default:
      value satisfies never;
      return null;
  }
  let at = index - 1;
  while (hasRole(instructions[at], "clear")) at -= 1;
  const start = instructions[at];
  return (hasRole(start, "timer") || hasRole(start, "media")) &&
    start.destinationTemporary === value.temporaryId
    ? at
    : null;
}

/** The value a binding or an assignment stores, `null` for any other instruction: every kind is named. */
function storedValue(instruction: Instruction): ExpressionPlan | null {
  switch (instruction.kind) {
    case "declareBinding":
    case "assign":
      return instruction.value;
    case "declareGlobal":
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

/**
 * The places a `"way"` head at `index` leads to (`blockStartAfter`): its true way's `2(i + 1)`, a loop's round taken,
 * and its false way's `2 · target`, past a loop it leaves, where the block starts after the head has chosen; another
 * kind throws.
 */
export function wayPlaces(
  instruction: Instruction,
  index: number,
): readonly [ResumePlace, ResumePlace] {
  if (instruction.kind !== "jumpIfFalse" && instruction.kind !== "loopStart")
    throw new Error(`Instruction ${index} is no head with two ways.`);
  return [beforePlace(index + 1), beforePlace(instruction.target)];
}

/** Whether the driver runs the instruction again with each host answer, at `case R:`. */
export const reenters = (instruction: Instruction): boolean =>
  resumeFacts(instruction).waits === "reentry";

/** What an instruction's kind gives its resume places: every kind is named, so a new kind is decided here. */
function resumeFacts(instruction: Instruction): {
  /** The role of `2i + 1`, where the instruction may wait. */
  readonly waits: "await" | "reentry" | null;
  /** Whether it calls a file, at `2i`; a function's call is the role `call`. */
  readonly callsFile: boolean;
  /** Whether it leaves its frame as the consumer of a result, which it then does not release; `"exit"` for the end. */
  readonly leaves: boolean | "exit";
} {
  const none = { waits: null, callsFile: false, leaves: false } as const;
  switch (instruction.kind) {
    case "say":
      return instruction.pacing === "instant" ? none : { ...none, waits: "await" };
    case "wait":
    case "storageWrite":
    case "playMedia":
    case "interaction":
    case "capture":
      return { ...none, waits: "await" };
    case "fileStore":
    case "lock":
      return { ...none, waits: "reentry" };
    case "transfer":
      return { ...none, callsFile: instruction.mode === "call" };
    case "returnValue":
    case "returnVoid":
    case "goto":
    case "end":
      return { ...none, leaves: true };
    case "exit":
      return { ...none, leaves: "exit" };
    case "declareGlobal":
    case "declareSpeaker":
    case "setDefaultSpeaker":
    case "copyPlayerProfile":
    case "enterScope":
    case "leaveScope":
    case "declareBinding":
    case "prepareReference":
    case "validateAssignmentTarget":
    case "assign":
    case "validateCallReceiver":
    case "evaluate":
    case "storeTemporary":
    case "jumpIfFalse":
    case "jump":
    case "loopStart":
    case "loopControl":
    case "prepareSaySpeaker":
    case "prepareSayContextualSpeaker":
    case "prepareSayText":
    case "prepareInteractionSpeaker":
    case "clearTemporary":
    case "clearTemporaries":
    case "bindSuppliedParameter":
    case "prepareParameterDefault":
    case "beginFunctionDefaults":
    case "callFunction":
    case "bindDefaultParameter":
    case "enterFunctionBody":
    case "startTimer":
    case "showImage":
    case "showCamera":
    case "hideCamera":
    case "showPermanentButton":
    case "stopAudio":
      return none;
  }
  instruction satisfies never;
  // EVIDENCE: every kind of the model returns above; a plan from outside it can still hold another at run time.
  throw new Error(
    `No resume roles for instruction kind ${String((instruction as Instruction).kind)}.`,
  );
}

/**
 * Whether the consumer of an interaction's or capture's result goes on in its frame, which then releases the handoff
 * after it: a store, or the destination's bare `clearTemporary`. A `returnValue`, `exit`, `end`, `goto` or `returnVoid`
 * leaves the frame.
 */
function consumerReleases(consumer: Instruction | undefined): boolean {
  return consumer !== undefined && resumeFacts(consumer).leaves === false;
}

function callRow(
  plan: InstructionPlan,
  instruction: Extract<Instruction, { kind: "callFunction" }>,
): CallRow {
  const definition = plan.functions[instruction.functionId - 1];
  const names = new Set(instruction.arguments.map((argument) => argument.parameterName));
  return {
    functionId: instruction.functionId,
    supplied: (definition?.parameters ?? [])
      .filter((parameter) => names.has(parameter.name))
      .map((parameter) => parameter.index),
    destination: instruction.destinationTemporary,
  };
}

/** Whether each instruction is in a file's root region. */
function rootRegionMembership(plan: InstructionPlan): readonly boolean[] {
  const membership = new Array<boolean>(plan.instructions.length).fill(false);
  for (const file of plan.files)
    membership.fill(true, file.startInstruction, file.rootEndInstruction);
  return membership;
}

/** The region of each instruction of a plan; an instruction in none throws. */
function regionLookup(plan: InstructionPlan): (index: number) => PlanRegion {
  const owners = new Array<PlanRegion>(plan.instructions.length);
  plan.files.forEach((file, fileIndex) => {
    const region: PlanRegion = { kind: "root", file: fileIndex };
    for (let index = file.startInstruction; index < file.rootEndInstruction; index += 1)
      owners[index] = region;
  });
  for (const definition of plan.functions) {
    const region: PlanRegion = { kind: "function", functionId: definition.id };
    for (let index = definition.entryInstruction; index < definition.endInstruction; index += 1)
      owners[index] = region;
  }
  return (index) => {
    const region = owners[index];
    if (region === undefined) throw new Error(`Instruction ${index} is in no region of the plan.`);
    return region;
  };
}
