import {
  beforePlace,
  instructionOfPlace,
  type ResumePlace,
  startedPlace,
} from "./instruction-places.js";
import { hostResult } from "./held-results.js";
import { callsFunction, hasRole, playsMedia } from "./instruction-roles.js";
import type { ExpressionPlan, Instruction, InstructionPlan } from "./model.js";
import type { ProgramSite } from "./program-facts.js";
import type { PlanWaits } from "./waits.js";

/**
 * The resume places a frame of generated code is saved at, read from the plan alone, or from a play's facts, which have
 * what a plan's analyses add (`ResumeLayout`); fault handling and debug stops decide their saved places separately. A
 * place is a number of the plan (`instruction-places.ts`). One place may have several roles: in `outer(f(b))` the place
 * after the inner call is where its result waits and where the outer call stands.
 */

/** A region of the plan: a file's root region, or an author function's or a block's. */
export type PlanRegion =
  | { readonly kind: "root"; readonly file: number }
  | { readonly kind: "function"; readonly functionId: number };

/** `region` as a number: `-1 - f` for file `f`'s root region, else the function's or block's ID, from 1. */
export function regionNumber(region: PlanRegion): number {
  return region.kind === "root" ? -1 - region.file : region.functionId;
}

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
   * result (`PlanWaits.takerOfHeldResult`); a block may stand above (`ResumeLayout.boundaries`).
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

export interface ResumeRow {
  readonly place: ResumePlace;
  readonly role: ResumeRole;
  readonly region: PlanRegion;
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

/** An instruction of a plan, or what a play's facts say of one. */
export type ResumeStep = Instruction | ProgramSite;

/**
 * What every resume place follows from, by the instructions' own kinds but for `waitsAt`, `boundaries`, `untaken` and
 * `handles`: a plan's (`planLayout`), whose analyses give those four, or a play's facts', which hold them.
 */
export interface ResumeLayout {
  readonly files: readonly {
    readonly startInstruction: number;
    readonly entryInstruction: number;
    readonly labels: readonly number[];
  }[];
  /** The author functions and the blocks. */
  readonly functions: readonly {
    readonly entryInstruction: number;
    readonly handler: string | null;
  }[];
  readonly steps: readonly ResumeStep[];
  /** Each instruction's region (`regionNumber`), 0 for none. */
  readonly regions: ArrayLike<number>;
  /** Whether instruction `index` can leave the session waiting by itself. */
  waitsAt(index: number): boolean;
  /** The instructions a due block may start before, in the role `boundary`, ascending. */
  readonly boundaries: readonly number[];
  /** `ResumeRows.untaken`, ascending. */
  readonly untaken: readonly number[];
  /** Each play whose blocks wait for its handle: the temporary that holds it, up to the instruction that stores it. */
  readonly handles: readonly {
    readonly play: number;
    readonly temporary: number;
    readonly store: number;
  }[];
}

/** The layout of `plan`, whose `waits` these are. */
export function planLayout(plan: InstructionPlan, waits: PlanWaits): ResumeLayout {
  const untaken: number[] = [];
  const handles: { play: number; temporary: number; store: number }[] = [];
  // Up to where `untaken` is filled: the steps of one choice end at one instruction.
  let filled = 0;
  plan.instructions.forEach((instruction, index) => {
    const taker = waits.takerOfHeldResult(index);
    if (taker !== null)
      for (filled = Math.max(filled, index + 1); filled <= taker; filled += 1) untaken.push(filled);
    if (!playsMedia(instruction) || instruction.destinationTemporary === null) return;
    const store = storeOfPlay(plan.instructions, index);
    if (store !== null)
      handles.push({ play: index, temporary: instruction.destinationTemporary, store });
  });
  return {
    files: plan.files.map((file) => ({
      startInstruction: file.startInstruction,
      entryInstruction: file.entryInstruction,
      labels: file.labels.map(({ instruction }) => instruction),
    })),
    functions: plan.functions,
    steps: plan.instructions,
    regions: planRegions(plan),
    waitsAt: (index) => waits.waitsAt(index),
    boundaries: blockBoundaries(plan, waits),
    untaken,
    handles,
  };
}

function planRegions({ instructions, files, functions }: InstructionPlan): Int32Array {
  const regions = new Int32Array(instructions.length);
  files.forEach((file, at) =>
    regions.fill(
      regionNumber({ kind: "root", file: at }),
      file.startInstruction,
      file.rootEndInstruction,
    ),
  );
  for (const { id, entryInstruction, endInstruction } of functions)
    regions.fill(
      regionNumber({ kind: "function", functionId: id }),
      entryInstruction,
      endInstruction,
    );
  return regions;
}

/** The instructions of `plan` a due block may start before (`ResumeLayout.boundaries`). */
function blockBoundaries(plan: InstructionPlan, waits: PlanWaits): readonly number[] {
  const places = new Set<ResumePlace>();
  plan.instructions.forEach((instruction, index) => {
    if (waits.takerOfHeldResult(index) === null) {
      const result = hostResult(instruction);
      if (result?.slot === "set") places.add(beforePlace(index + 1));
      else if (result !== null && consumerReleases(plan.instructions[index + 1]))
        places.add(beforePlace(index + 2));
    }
    const start = blockStartAfter(plan.instructions, index, waits);
    if (start === "boundary") places.add(beforePlace(index + 1));
    else if (start === "way") for (const place of wayPlaces(instruction, index)) places.add(place);
  });
  return [...places].map(instructionOfPlace).sort((left, right) => left - right);
}

/** The resume places of `plan` with their roles, places ascending. */
export function resumePlaces(
  plan: InstructionPlan,
  waits: PlanWaits,
): ReadonlyMap<ResumePlace, readonly ResumeRole[]> {
  return placesOf(planLayout(plan, waits));
}

export function resumeRows(plan: InstructionPlan, waits: PlanWaits): ResumeRows {
  return rowsOf(planLayout(plan, waits));
}

/** The resume places of a layout with their roles, places ascending: the one enumeration of where a frame is saved. */
function placesOf(layout: ResumeLayout): ReadonlyMap<ResumePlace, readonly ResumeRole[]> {
  const roles = new Map<ResumePlace, ResumeRole[]>();
  const add = (place: ResumePlace, role: ResumeRole): void => {
    const list = roles.get(place);
    if (list === undefined) roles.set(place, [role]);
    else if (!list.includes(role)) list.push(role);
  };
  for (const file of layout.files) {
    add(beforePlace(file.entryInstruction), "entry");
    for (const label of file.labels) add(beforePlace(label), "label");
  }
  for (const definition of layout.functions) {
    if (definition.handler === null) add(beforePlace(definition.entryInstruction), "entry");
  }
  const boundaries = new Set(layout.boundaries);
  layout.steps.forEach((step, index) => {
    if (boundaries.has(index)) add(beforePlace(index), "boundary");
    const own = resumeFacts(step);
    if (layout.waitsAt(index)) add(startedPlace(index), own.reenters ? "reentry" : "await");
    const calls = callsFunction(step);
    if (calls || own.callsFile) {
      add(beforePlace(index), calls ? "call" : "fileCall");
      add(beforePlace(index + 1), "completedCall");
    }
    if (own.leaves === "exit" && layout.regions[index]! < 0) add(beforePlace(index), "exit");
  });
  return new Map(
    [...roles].sort(([left], [right]) => left - right).map(([place, list]) => [place, list]),
  );
}

/** The rows of a layout's resume places. */
export function rowsOf(layout: ResumeLayout): ResumeRows {
  const regionOf = regionLookup(layout);
  const places = new Map<ResumePlace, readonly ResumeRow[]>();
  for (const [place, roles] of placesOf(layout)) {
    const index = instructionOfPlace(place);
    const region = regionOf(index);
    places.set(
      place,
      roles.map((role) => ({ place, role, region })),
    );
  }
  const unstored = new Map<ResumePlace, number>();
  for (const { play, temporary, store } of layout.handles)
    for (let at = play; at < store; at += 1)
      for (const place of [startedPlace(at), beforePlace(at + 1)])
        if (places.has(place)) unstored.set(place, temporary);
  return { places, unstored, untaken: new Set(layout.untaken) };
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
  layout: ResumeLayout,
): (region: PlanRegion) => readonly ResumePlace[] {
  const places = new Map<number, ResumePlace[]>();
  const add = (region: PlanRegion, place: ResumePlace): void => {
    const list = places.get(regionNumber(region));
    if (list === undefined) places.set(regionNumber(region), [place]);
    // The places ascend, and every place of `main.tease`'s root region is at or after its start.
    else if (list.at(-1) !== place) list.push(place);
  };
  add({ kind: "root", file: 0 }, beforePlace(layout.files[0]!.startInstruction));
  const regionOf = regionLookup(layout);
  for (const [place, roles] of placesOf(layout))
    for (const role of roles) if (ENTERED[role]) add(regionOf(instructionOfPlace(place)), place);
  return (region) => places.get(regionNumber(region)) ?? [];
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
  return playsMedia(play) && (play.cues.length > 0 || play.finishFunctionId !== null)
    ? storeOfHandle(instructions, index)
    : null;
}

/** The instruction that binds or assigns the handle of the timer or media started at `index` as it is, else `null`. */
function storeOfHandle(instructions: readonly Instruction[], index: number): number | null {
  const next = stepAfterClears(instructions, index);
  return startOfStoredHandle(instructions, next) === index ? next : null;
}

/** The step after `index` past those that end a temporary's use, where a handle kept at `index` is stored at once. */
export function stepAfterClears(steps: readonly ResumeStep[], index: number): number {
  let next = index + 1;
  while (hasRole(steps[next], "clear")) next += 1;
  return next;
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
    case "testedPath":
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
  return (hasRole(start, "timer") || playsMedia(start)) &&
    start.destinationTemporary === value.temporaryId
    ? at
    : null;
}

/** The value a binding or an assignment stores, `null` for any other instruction: every kind is named. */
function storedValue(instruction: Instruction): ExpressionPlan | null {
  if (hasRole(instruction, "assignment")) return instruction.value;
  switch (instruction.kind) {
    case "declareBinding":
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

export const reenters = (instruction: Instruction): boolean => resumeFacts(instruction).reenters;

/** What an instruction's kind gives its resume places: every kind is named, so a new kind is decided here. */
function resumeFacts(instruction: ResumeStep): {
  /** Whether the driver runs the instruction again with each host answer, at `2i + 1`. */
  readonly reenters: boolean;
  /** Whether it calls a file, at `2i`; a function's call is the role `call`. */
  readonly callsFile: boolean;
  /** Whether it leaves its frame as the consumer of a result, which it then does not release; `"exit"` for the end. */
  readonly leaves: boolean | "exit";
} {
  const none = { reenters: false, callsFile: false, leaves: false } as const;
  switch (instruction.kind) {
    case "fileStore":
    case "lock":
      return { ...none, reenters: true };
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
    case "say":
    case "wait":
    case "storageWrite":
    case "playMedia":
    case "interaction":
    case "capture":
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
    `No resume roles for instruction kind ${String((instruction as ResumeStep).kind)}.`,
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

/** The region of each instruction of a layout, one object for each region; an instruction in none throws. */
function regionLookup({ regions }: ResumeLayout): (index: number) => PlanRegion {
  const known = new Map<number, PlanRegion>();
  return (index) => {
    const number = regions[index] ?? 0;
    if (number === 0) throw new Error(`Instruction ${index} is in no region of the plan.`);
    let region = known.get(number);
    if (region === undefined) {
      region =
        number < 0 ? { kind: "root", file: -1 - number } : { kind: "function", functionId: number };
      known.set(number, region);
    }
    return region;
  };
}
