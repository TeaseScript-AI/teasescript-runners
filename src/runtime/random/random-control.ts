import type {
  ExpressionPlan,
  Instruction,
  InstructionPlan,
  PlanSourceLocation,
} from "../../plan/model.js";
import { instructionExpressions, storeTarget } from "../../plan/instruction-expressions.js";
import { captureExternalData } from "../../external-data-capture.js";
import {
  drawsByEffect,
  drawsTimerDuration,
  instructionDraws,
} from "../../plan/instruction-draws.js";
import { type NumericFailure } from "../../numeric-functions.js";
import {
  canonicalOutcome,
  checkedOutcome,
  isRecord,
  RANDOM_DRAW_KINDS,
  readOnce,
  type RandomDrawKind,
  type RandomOutcome,
  type RandomSupport,
} from "./random-kinds.js";

export {
  checkedOutcome,
  RANDOM_DRAW_KINDS,
  type RandomDrawKind,
  type RandomOutcome,
  type RandomSupport,
} from "./random-kinds.js";
import type { SourceSpan } from "../../source.js";
import { type DrawRecorder, sampleDraw, type TraceStore } from "../debug/debug-trace.js";
import {
  changesAnything,
  evaluatedChildren,
  expressionEffects,
  writeDraws,
} from "../../plan/effect-facts.js";
import { nextXorShift32, type XorShift32State } from "./random.js";
import { sampleIndex } from "./random-draws.js";
import { cloneCapturedSerializableValue } from "../values/serializable-values.js";
import type { SerializableRuntimeValue } from "../../values/value-shapes.js";
import type { RuntimeSnapshot, RuntimeStatus } from "../snapshot/state.js";

/** The natural result of a draw: an outcome, or the failure a natural result has, such as `TSR036`. */
export type RandomNatural =
  RandomOutcome | { readonly kind: "failure"; readonly code: string; readonly message: string };

/** A draw as a host sees it. */
export interface RandomDrawView {
  /**
   * The generator state before the draw, which an answer to the pending draw must match. It is no identity of a draw:
   * a restored or forked session meets the same draw with the same ID, sessions from the same seed meet the same IDs,
   * and one path long enough to cycle the generator meets an ID again. A host telling draws apart adds the session and
   * the site.
   */
  readonly drawId: number;
  /** The site, `path:line:column` of the draw in its file, counted from 1. */
  readonly site: string;
  readonly kind: RandomDrawKind;
  readonly support: RandomSupport;
  readonly natural: RandomNatural;
}

export type RandomDecision =
  | { readonly kind: "natural" }
  | { readonly kind: "choose"; readonly outcome: RandomOutcome }
  | { readonly kind: "suspend" };

export interface RandomControlFilter {
  /** Site IDs from `listRandomSites`; absent matches every site. */
  readonly sites?: readonly string[];
  /** Absent matches every kind. */
  readonly kinds?: readonly RandomDrawKind[];
}

export interface RandomControlOptions {
  /** Which draws the host decides; every other draw is natural. Absent matches every draw. */
  readonly filter?: RandomControlFilter;
  /**
   * Decides a matched draw at once, inside the operation. Absent pauses at every matched draw. It must not call the
   * session; an exception it throws ends the operation as any thrown host error does.
   */
  readonly decide?: (draw: RandomDrawView) => RandomDecision;
}

/**
 * A session of generated code's control: with `mayPause: true`, a ranged timer's round in catch-up may pause, and in
 * the Debug form an author's draw a statement stop or a unit row stands right before (`statement-units.ts`).
 */
export interface PausableRandomControlOptions extends RandomControlOptions {
  readonly mayPause?: boolean;
}

/** An outcome the engine accepted for a draw: a host input, which replaying the same operations needs. */
export interface RandomChoiceReceipt {
  readonly drawId: number;
  readonly site: string;
  readonly kind: RandomDrawKind;
  readonly outcome: RandomOutcome;
}

/** A draw the host's decision callback answered with an outcome the draw cannot produce; the draw pauses instead. */
export interface RandomDecisionRefusal {
  readonly drawId: number;
  readonly message: string;
}

/** A place in the plan where a random draw can happen. */
export interface RandomSite {
  /** `path:line:column`, counted from 1. */
  readonly id: string;
  readonly path: string;
  readonly line: number;
  readonly column: number;
  /**
   * Where the draw's source ends, exclusive, counted from 1; a site with several kinds ends where its first one does.
   */
  readonly endLine: number;
  readonly endColumn: number;
  /** The kinds of draw that can happen there, in `RANDOM_DRAW_KINDS` order. */
  readonly kinds: readonly RandomDrawKind[];
}

export type RandomDrawRequest = {
  readonly drawId: number;
  readonly outcome: "natural" | RandomOutcome;
};

export type RandomDrawResolutionOutcome =
  | { readonly kind: "resolved"; readonly forced: boolean }
  | { readonly kind: "noPendingDraw" }
  | { readonly kind: "staleDraw"; readonly drawId: number }
  | { readonly kind: "invalidOutcome"; readonly message: string };

/** Where an operation that found a paused draw stopped: nothing runs until the host resolves it. */
export interface RandomDrawPendingOutcome {
  readonly kind: "randomDrawPending";
  readonly drawId: number;
}

/** What the snapshot keeps about controlled randomness once a host chose an outcome or paused at a draw. */
export interface RuntimeRandomControlSnapshot {
  /** How many chosen outcomes this state's history accepted. */
  readonly forcedChoices: number;
  readonly pending: RuntimePendingRandomDrawSnapshot | null;
}

/**
 * The operation a paused draw interrupted, which resuming finishes; `step` only in a session of generated code, which
 * stops at the next statement.
 */
export type RandomRootOperation = "run" | "step" | "stepToEvent" | "executeInstruction" | "dueWork";

export interface RuntimePendingRandomDrawSnapshot {
  readonly draw: RandomDrawView;
  /** The unit that resuming executes again: the next instruction, or the due work at the current scene time. */
  readonly unit: "instruction" | "dueWork";
  readonly root: RandomRootOperation;
  /** For `run` and `stepToEvent`, the operation's instruction budget and how much of it is used; otherwise `null`. */
  readonly instructionBudget: number | null;
  readonly instructionsUsed: number | null;
  /** For `stepToEvent`, whether it had emitted an event before the unit, so it stops once the unit is done. */
  readonly eventsBefore: boolean;
  /** The outcomes chosen for earlier draws of the unit. */
  readonly forced: readonly { readonly drawId: number; readonly outcome: RandomOutcome }[];
  /** What the builtins the unit called before the draw returned, in call order. */
  readonly builtinResults: readonly SerializableRuntimeValue[];
}

/** What controlled randomness throws through evaluation; no catch on the way may treat it as a script failure. */
export class RandomControlSignal extends Error {}

/** Thrown from a draw that pauses, out to the operation that started the unit. */
export class RandomSuspension extends RandomControlSignal {
  public journal: {
    readonly forced: { readonly drawId: number; readonly outcome: RandomOutcome }[];
    readonly builtinResults: SerializableRuntimeValue[];
  } = { forced: [], builtinResults: [] };

  public constructor(public readonly draw: RandomDrawView) {
    super("A random draw paused.");
    this.name = "RandomSuspension";
  }
}

interface PlanRandomSites {
  readonly sites: readonly RandomSite[];
  readonly ids: ReadonlySet<string>;
  readonly files: Int32Array;
  /** Each instruction's draws, as `site kind` keys: what a draw under immediate control must have been registered as. */
  readonly registered: ReadonlyMap<number, ReadonlySet<string>>;
}

const planSites = new WeakMap<InstructionPlan, PlanRandomSites>();

/** Where a random draw can happen in `plan`, a compiled or loaded plan it trusts, in file and source order. */
export function listRandomSites(plan: InstructionPlan): readonly RandomSite[] {
  return randomSitesOf(plan).sites;
}

function randomSitesOf(plan: InstructionPlan): PlanRandomSites {
  let known = planSites.get(plan);
  if (known !== undefined) return known;
  const files = new Int32Array(plan.instructions.length);
  plan.files.forEach((file, index) =>
    files.fill(index, file.startInstruction, file.endInstruction),
  );
  const found = new Map<
    string,
    {
      file: number;
      path: string;
      line: number;
      column: number;
      endLine: number;
      endColumn: number;
      kinds: Set<string>;
    }
  >();
  const registered = new Map<number, Set<string>>();
  const add = (
    instruction: number,
    file: number,
    span: PlanSourceLocation,
    kind: RandomDrawKind,
  ): void => {
    const path = plan.files[file]!.path;
    const id = siteId(path, span.sl, span.sc);
    let own = registered.get(instruction);
    if (own === undefined) registered.set(instruction, (own = new Set()));
    own.add(`${id} ${kind}`);
    let site = found.get(id);
    if (site === undefined) {
      site = {
        file,
        path,
        line: span.sl + 1,
        column: span.sc + 1,
        endLine: span.el + 1,
        endColumn: span.ec + 1,
        kinds: new Set(),
      };
      found.set(id, site);
    }
    site.kinds.add(kind);
  };
  plan.instructions.forEach((instruction, index) => {
    const file =
      instruction.kind === "declareGlobal" || instruction.kind === "declareSpeaker"
        ? instruction.file
        : files[index]!;
    for (const { kind, span } of instructionDraws(instruction)) add(index, file, span, kind);
  });
  const sites = [...found.entries()]
    .sort(
      ([, left], [, right]) =>
        left.file - right.file || left.line - right.line || left.column - right.column,
    )
    .map(([id, site]) =>
      Object.freeze({
        id,
        path: site.path,
        line: site.line,
        column: site.column,
        endLine: site.endLine,
        endColumn: site.endColumn,
        kinds: Object.freeze(RANDOM_DRAW_KINDS.filter((kind) => site.kinds.has(kind))),
      }),
    );
  known = { sites: Object.freeze(sites), ids: new Set(found.keys()), files, registered };
  planSites.set(plan, known);
  return known;
}

function siteId(path: string, line: number, column: number): string {
  return `${path}:${line + 1}:${column + 1}`;
}

/** The site of a draw at `span`, made while instruction `instruction` runs or owns the timer that draws. */
function randomSiteAt(
  plan: InstructionPlan,
  instruction: number,
  span: SourceSpan | PlanSourceLocation,
): string {
  const file = randomSitesOf(plan).files[instruction]!;
  return "sl" in span
    ? siteId(plan.files[file]!.path, span.sl, span.sc)
    : siteId(plan.files[file]!.path, span.start.line, span.start.column);
}

const changesBeforeDraw = new WeakMap<Instruction, boolean>();

/** Whether a policy selects a timer's next round at some site of a plan, by policy and plan (`mayPauseIn`). */
const roundsSelected = new WeakMap<RandomPolicy, WeakMap<InstructionPlan, boolean>>();

/**
 * Whether an instruction may change runtime state before a later draw of the same instruction. Such an instruction
 * keeps a copy of the state while control is on, because undoing it takes more than the counters a unit restores. An
 * instruction that evaluates several expressions counts a change in one before a draw in any other, whatever their
 * order; within one expression the evaluation order decides.
 */
function mayChangeBeforeDraw(instruction: Instruction): boolean {
  let known = changesBeforeDraw.get(instruction);
  if (known !== undefined) return known;
  known = analyseChangesBeforeDraw(instruction);
  changesBeforeDraw.set(instruction, known);
  return known;
}

/**
 * What an instruction does itself, besides evaluating its operands (`instructionExpressions`), that a pause must undo.
 * Every kind has its case, so a new kind must decide how its own work comes before or after a draw.
 */
function analyseChangesBeforeDraw(instruction: Instruction): boolean {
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
    default:
      return unknownInstruction(instruction);
  }
}

/**
 * A kind without its case keeps a state copy, which undoes anything. Its parameter has type `never`, so a kind added
 * without its case fails to compile.
 */
function unknownInstruction(_instruction: never): boolean {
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
 * What instruction `index` of `plan` may do for an author's unit (`statement-units.ts`): draw, draw by what its effects
 * say whatever the draw's site (`drawsByEffect`), which a timer's round drawn there is among, and change state before a
 * draw of its own (`mayChangeBeforeDraw`).
 */
export function instructionDrawFacts(
  plan: InstructionPlan,
  index: number,
): { readonly draws: boolean; readonly rounds: boolean; readonly changesBeforeDraw: boolean } {
  const instruction = plan.instructions[index]!;
  const rounds = drawsByEffect(instruction);
  return {
    draws: rounds || randomSitesOf(plan).registered.has(index),
    rounds,
    changesBeforeDraw: mayChangeBeforeDraw(instruction),
  };
}

export function naturalOf(sample: number | boolean | NumericFailure): RandomNatural {
  if (typeof sample === "number") return { kind: "number", value: sample };
  if (typeof sample === "boolean") return { kind: "boolean", value: sample };
  return { kind: "failure", code: sample.code, message: sample.failure };
}

function isDrawKind(value: unknown): value is RandomDrawKind {
  return RANDOM_DRAW_KINDS.some((kind) => kind === value);
}

function sameNatural(left: RandomNatural, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function cloneDrawView(draw: RandomDrawView): RandomDrawView {
  return {
    drawId: draw.drawId,
    site: draw.site,
    kind: draw.kind,
    support: cloneSupport(draw.support),
    natural: draw.natural.kind === "failure" ? { ...draw.natural } : canonicalOutcome(draw.natural),
  };
}

function cloneSupport(support: RandomSupport): RandomSupport {
  switch (support.kind) {
    case "candidates":
      return {
        kind: "candidates",
        candidates: support.candidates.map(cloneCapturedSerializableValue),
      };
    case "weighted":
      return {
        kind: "weighted",
        candidates: support.candidates.map(cloneCapturedSerializableValue),
        weights: [...support.weights],
      };
    case "order":
      return { kind: "order", items: support.items.map(cloneCapturedSerializableValue) };
    default:
      return { ...support };
  }
}

/** A host's control options, checked against one plan. */
export interface RandomPolicy {
  readonly sites: ReadonlySet<string> | null;
  readonly kinds: ReadonlySet<RandomDrawKind> | null;
  readonly decide: ((draw: RandomDrawView) => RandomDecision) | null;
  /** Whether any draw can match: an empty site or kind list matches none. */
  readonly matchesAny: boolean;
  /**
   * Whether a draw inside an undoable unit may pause (`mayPause`); every other selected draw is answered at once, as a
   * session of generated code needs.
   */
  readonly pauses: boolean;
}

/**
 * Checks and reads a host's control options once, for a session of generated code. Unknown sites and kinds are host
 * errors, thrown before anything runs. Without `decide` it is refused as `RandomDecideRequired`, unless `mayPause` is
 * `true`, which lets a draw of an undoable unit pause, with or without `decide`.
 */
export function compileRandomPolicy(
  plan: InstructionPlan,
  options: PausableRandomControlOptions,
): RandomPolicy {
  if (typeof options !== "object" || options === null)
    throw new TypeError("randomControl must be an object.");
  // Each option is read once: the policy holds what these reads gave.
  const { filter, decide, mayPause } = options;
  if (mayPause !== undefined && typeof mayPause !== "boolean")
    throw new TypeError("randomControl.mayPause must be a boolean.");
  if (mayPause !== true && typeof decide !== "function") throw new RandomDecideRequired();
  if (decide !== undefined && typeof decide !== "function")
    throw new TypeError("randomControl.decide must be a function.");
  let sites: Set<string> | null = null;
  let kinds: Set<RandomDrawKind> | null = null;
  if (filter !== undefined) {
    if (typeof filter !== "object" || filter === null)
      throw new TypeError("randomControl.filter must be an object.");
    const { sites: siteList, kinds: kindList } = filter;
    if (siteList !== undefined) {
      if (!Array.isArray(siteList))
        throw new TypeError("randomControl.filter.sites must be a list of site IDs.");
      const known = randomSitesOf(plan).ids;
      sites = new Set();
      for (const site of siteList) {
        if (typeof site !== "string" || !known.has(site))
          throw new TypeError(
            `randomControl.filter.sites names ${typeof site === "string" ? `'${site}'` : "a value"}, which is not a random site of the plan.`,
          );
        sites.add(site);
      }
    }
    if (kindList !== undefined) {
      if (!Array.isArray(kindList))
        throw new TypeError("randomControl.filter.kinds must be a list of draw kinds.");
      kinds = new Set();
      for (const kind of kindList) {
        if (!isDrawKind(kind))
          throw new TypeError("randomControl.filter.kinds names an unknown draw kind.");
        kinds.add(kind);
      }
    }
  }
  return Object.freeze({
    sites,
    kinds,
    decide: decide ?? null,
    matchesAny: (sites === null || sites.size > 0) && (kinds === null || kinds.size > 0),
    pauses: mayPause === true,
  });
}

/** How resuming answers the draws of the unit it executes again. */
interface Replay extends UnitReplay {
  /** The recorded outcomes by draw ID. */
  readonly byId: ReadonlyMap<number, RandomOutcome>;
  builtinIndex: number;
  reached: boolean;
}

/** What a resume gives `RandomControl` to answer the unit's draws again (`resumeRequest`). */
export interface UnitReplay {
  /** The outcomes chosen for the unit's earlier draws, in the order the unit met them. */
  readonly forced: readonly { readonly drawId: number; readonly outcome: RandomOutcome }[];
  readonly builtinResults: readonly SerializableRuntimeValue[];
  readonly pending: RandomDrawView;
  readonly resolution: "natural" | RandomOutcome;
  /**
   * Whether the unit, reaching the paused draw, must have taken every recorded outcome in its order and used every
   * builtin result: only a session that has not started (FORMATS, stage 2d); #4840.
   */
  readonly whole?: boolean;
}

/** What undoing a unit restores. */
interface Unit {
  readonly rngState: number;
  readonly nextEventSequence: number;
  readonly eventsLength: number;
  readonly currentSessionTimeMs: number;
  readonly status: RuntimeStatus;
  readonly trace: ReturnType<TraceStore["stage"]>;
  readonly forced: { readonly drawId: number; readonly outcome: RandomOutcome }[];
  readonly builtinResults: SerializableRuntimeValue[];
  /** For an author's unit, which of its draws may pause (`statement-units.ts`); else every one. */
  readonly admits: ((instruction: number, kind: RandomDrawKind) => boolean) | null;
}

/** The fields of a session's state a unit's undo restores. */
export type UnitState = Pick<
  RuntimeSnapshot,
  "rng" | "nextEventSequence" | "currentSessionTimeMs" | "status" | "contextualSpeaker"
>;

/**
 * The controlled randomness of one operation: the host's policy, a replay of the unit being resumed, and the units
 * that a pause undoes. Evaluators of the operation, also staged ones, share it.
 */
export class RandomControl {
  readonly receipts: RandomChoiceReceipt[] = [];
  refusal: RandomDecisionRefusal | null = null;
  /** The chosen outcomes the state counted before this operation, which its receipts add to. */
  forcedBefore = 0;
  /** How many of its receipts the state's count holds already. */
  counted = 0;
  #unit: Unit | null = null;
  #replay: Replay | null;

  public constructor(
    readonly plan: InstructionPlan,
    readonly policy: RandomPolicy | null,
    replay: UnitReplay | null = null,
  ) {
    this.#replay =
      replay === null
        ? null
        : {
            ...replay,
            byId: new Map(replay.forced.map((entry) => [entry.drawId, entry.outcome])),
            builtinIndex: 0,
            reached: false,
          };
  }

  /**
   * Whether a draw of instruction `instruction`, or a round it draws where `rounds`, may pause under this control:
   * while a unit runs again, whose end checks its replay, or where the policy may pause and selects one of its draws.
   * A control selecting timers' rounds begins one at a drawing instruction even where it draws no round
   * (`drawsByEffect`).
   */
  mayPauseIn(instruction: number, rounds: boolean): boolean {
    if (this.#replay !== null) return true;
    const policy = this.policy;
    if (!this.tracking || policy === null) return false;
    const { sites, kinds } = policy;
    const known = randomSitesOf(this.plan);
    // A round's site is its timer's, which a site of the plan with a later round names: decided once per policy and
    // plan, as a session keeps its policy across operations and a fork onto another build keeps it with another plan.
    let byPlan = roundsSelected.get(policy);
    if (byPlan === undefined) roundsSelected.set(policy, (byPlan = new WeakMap()));
    let selects = byPlan.get(this.plan);
    if (selects === undefined) {
      selects =
        (kinds === null || kinds.has("timerRepeat")) &&
        (sites === null ||
          known.sites.some((site) => sites.has(site.id) && site.kinds.includes("timerRepeat")));
      byPlan.set(this.plan, selects);
    }
    if (rounds && selects) return true;
    for (const key of known.registered.get(instruction) ?? []) {
      const at = key.lastIndexOf(" ");
      // EVIDENCE: invariant: `randomSitesOf` writes each key as a site ID, a space, and a draw kind.
      const kind = key.slice(at + 1) as RandomDrawKind;
      if ((kinds === null || kinds.has(kind)) && (sites === null || sites.has(key.slice(0, at))))
        return true;
    }
    return false;
  }

  /** Whether a replay runs or a draw can pause: only then are units tracked. */
  get tracking(): boolean {
    const policy = this.policy;
    return this.#replay !== null || (policy !== null && policy.matchesAny && policy.pauses);
  }

  get inUnit(): boolean {
    return this.#unit !== null;
  }

  /**
   * Starts a unit, unless one runs: the restore point of its counters and a trace stage. Returns whether it started one.
   */
  beginUnit(
    snapshot: UnitState,
    events: readonly unknown[],
    trace: TraceStore | null,
    admits: ((instruction: number, kind: RandomDrawKind) => boolean) | null = null,
  ): boolean {
    if (this.#unit !== null || !this.tracking) return false;
    this.#unit = {
      rngState: snapshot.rng.state,
      nextEventSequence: snapshot.nextEventSequence,
      eventsLength: events.length,
      currentSessionTimeMs: snapshot.currentSessionTimeMs,
      status: snapshot.status,
      trace: trace?.stage() ?? null,
      forced: [],
      builtinResults: [],
      admits,
    };
    return true;
  }

  /** A unit that ended, also by a runtime failure: its trace records stay, and a replay is over. */
  endUnit(trace: TraceStore | null): void {
    const unit = this.#unit;
    if (unit === null) return;
    this.#unit = null;
    trace?.commit(unit.trace);
    this.assertReplayDone();
  }

  /** A unit left by a thrown error, which ends the operation anyway. */
  discardUnit(trace: TraceStore | null): void {
    const unit = this.#unit;
    if (unit === null) return;
    this.#unit = null;
    trace?.commit(unit.trace);
    this.#replay = null;
  }

  /** Undoes the unit a draw paused: the state, the events it emitted, and its trace records. */
  abortUnit(
    suspension: RandomSuspension,
    snapshot: UnitState,
    events: unknown[],
    trace: TraceStore | null,
  ): void {
    const unit = this.#unit!;
    this.#unit = null;
    trace?.rollback(unit.trace);
    snapshot.rng.state = unit.rngState;
    snapshot.nextEventSequence = unit.nextEventSequence;
    snapshot.currentSessionTimeMs = unit.currentSessionTimeMs;
    snapshot.status = unit.status;
    snapshot.contextualSpeaker = null;
    events.length = unit.eventsLength;
    suspension.journal = { forced: unit.forced, builtinResults: unit.builtinResults };
    this.#replay = null;
  }

  /** The unit being resumed reached the paused draw and used every recorded builtin result. */
  assertReplayDone(): void {
    const replay = this.#replay;
    if (replay === null) return;
    this.#replay = null;
    if (!replay.reached || replay.builtinIndex !== replay.builtinResults.length)
      throw new RandomReplayDivergence();
  }

  /**
   * While the unit before the paused draw is executed again, the result a host builtin gave there, which the host is
   * not asked for again; otherwise `undefined`.
   */
  replayedBuiltin(): SerializableRuntimeValue | undefined {
    const replay = this.#replay;
    if (replay === null || replay.reached) return undefined;
    if (replay.builtinIndex >= replay.builtinResults.length) throw new RandomReplayDivergence();
    return cloneCapturedSerializableValue(replay.builtinResults[replay.builtinIndex++]!);
  }

  /** A host builtin's checked result, which a pause in the same unit keeps for executing the unit again. */
  recordBuiltin(result: SerializableRuntimeValue): void {
    this.#unit?.builtinResults.push(cloneCapturedSerializableValue(result));
  }

  /** Resolves one draw after its natural sampling: the recorded or chosen outcome, the natural one, or a pause. */
  resolve(
    instruction: number,
    span: SourceSpan | PlanSourceLocation,
    kind: RandomDrawKind,
    drawId: number,
    natural: RandomNatural,
    support: () => RandomSupport,
    // The draw's own mark, which a chosen or replayed outcome sets (#3027 step 7); its caller marks the record.
    mark: ForcedMark,
  ): RandomNatural {
    const replay = this.#replay;
    if (replay !== null && !replay.reached) {
      if (drawId === replay.pending.drawId) {
        replay.reached = true;
        const site = randomSiteAt(this.plan, instruction, span);
        if (site !== replay.pending.site || kind !== replay.pending.kind)
          throw new RandomReplayDivergence();
        if (!sameNatural(natural, replay.pending.natural)) throw new RandomReplayDivergence();
        if (replay.whole === true && !this.#usedWhole(replay)) throw new RandomReplayDivergence();
        if (replay.resolution === "natural") return natural;
        if (typeof checkedOutcome(support(), replay.resolution) === "string")
          throw new RandomReplayDivergence();
        return this.#force(drawId, site, kind, replay.resolution, mark);
      }
      const recorded = replay.byId.get(drawId);
      if (recorded === undefined) return natural;
      // A restored outcome is checked against the draw it now meets, so it never selects outside the support.
      const forced = checkedOutcome(support(), recorded);
      if (typeof forced === "string") throw new RandomReplayDivergence();
      mark.forced = true;
      this.#unit?.forced.push({ drawId, outcome: forced });
      return forced;
    }
    const policy = this.policy;
    if (policy === null || !policy.matchesAny) return natural;
    if (policy.kinds !== null && !policy.kinds.has(kind)) return natural;
    const site = randomSiteAt(this.plan, instruction, span);
    if (policy.sites !== null && !policy.sites.has(site)) return natural;
    const view: RandomDrawView = Object.freeze({ drawId, site, kind, support: support(), natural });
    // A draw pauses only where `mayPause` let it and a unit can undo it, one that admits it.
    const unit = this.#unit;
    const pausable =
      policy.pauses && unit !== null && (unit.admits === null || unit.admits(instruction, kind));
    if (policy.decide === null) {
      if (!pausable) throw new RandomSuspendUnsupported(publishedView(view));
      throw this.#suspension(view);
    }
    // The decision is read completely inside the guard, so whatever the host's code throws, also from reading what
    // `decide` returned, ends the operation alike.
    let answer:
      | "natural"
      | "suspend"
      | RandomOutcome
      | { readonly refusal: string; readonly malformed?: true };
    try {
      const decision: unknown = policy.decide(publishedView(view));
      const decided = isRecord(decision) ? decision.kind : undefined;
      if (decided === "natural" || decided === "suspend") answer = decided;
      else if (isRecord(decision) && decided === "choose") {
        const chosen = decision.outcome;
        const outcome = checkedOutcome(
          view.support,
          isRecord(chosen) ? readOnce(chosen, view.support) : chosen,
          chosen,
        );
        answer = typeof outcome === "string" ? { refusal: outcome } : outcome;
      } else
        answer = {
          malformed: true,
          refusal:
            'A decision is { kind: "natural" }, { kind: "choose", outcome }, or { kind: "suspend" }.',
        };
    } catch (error) {
      throw new RandomDecisionError(error);
    }
    if (answer === "natural") return natural;
    if (answer !== "suspend" && !("refusal" in answer)) {
      if (this.forcedBefore + this.receipts.length >= Number.MAX_SAFE_INTEGER)
        throw new RandomChoiceLimit(publishedView(view));
      return this.#force(drawId, site, kind, answer, mark);
    }
    if (!pausable) {
      if (answer === "suspend") throw new RandomSuspendUnsupported(publishedView(view));
      if ("malformed" in answer) throw new RandomInvalidDecision(publishedView(view));
      throw new RandomInvalidOutcome(publishedView(view), answer.refusal);
    }
    if (answer !== "suspend") this.refusal = Object.freeze({ drawId, message: answer.refusal });
    throw this.#suspension(view);
  }

  /** A pause at `view`, which keeps its own copy of the draw's candidates. */
  #suspension(view: RandomDrawView): RandomSuspension {
    if (this.#unit === null) throw new Error("A random draw paused outside an undoable unit.");
    return new RandomSuspension(cloneDrawView(view));
  }

  /** At the paused draw: every recorded outcome taken, in its order, and every builtin result used. */
  #usedWhole(replay: Replay): boolean {
    const taken = this.#unit?.forced ?? [];
    return (
      replay.builtinIndex === replay.builtinResults.length &&
      taken.length === replay.forced.length &&
      taken.every((entry, index) => entry.drawId === replay.forced[index]!.drawId)
    );
  }

  #force(
    drawId: number,
    site: string,
    kind: RandomDrawKind,
    outcome: RandomOutcome,
    mark: ForcedMark,
  ): RandomOutcome {
    const chosen = canonicalOutcome(outcome);
    mark.forced = true;
    this.#unit?.forced.push({ drawId, outcome: chosen });
    this.receipts.push(Object.freeze({ drawId, site, kind, outcome: chosen }));
    return chosen;
  }

  /**
   * Under a policy, before the generator advances: a draw must be one its plan instruction registers, also
   * one the filter leaves natural; any other is a defect of the runtime.
   */
  checkOrigin(
    instruction: number,
    span: SourceSpan | PlanSourceLocation,
    kind: RandomDrawKind,
  ): void {
    if (this.policy === null) return;
    const origin = randomSiteAt(this.plan, instruction, span);
    if (!randomSitesOf(this.plan).registered.get(instruction)?.has(`${origin} ${kind}`))
      throw new Error(
        `A ${kind} draw at ${origin} is no draw that instruction ${instruction} of the plan registers.`,
      );
  }
}

/** Executing a paused unit again did not reach its draw as the snapshot recorded it: the state was not engine-made. */
export class RandomReplayDivergence extends RandomControlSignal {
  public constructor() {
    super("Resuming did not reach the paused random draw as the snapshot records it.");
    this.name = "RandomReplayDivergence";
  }
}

/**
 * One due timer round, `settle`, as a unit of `control` when the round is `ranged`: its draw comes first in its expiry,
 * so a pause undoes the round with the counters a unit restores, and no state copy.
 */
export function dueRoundUnit(
  control: RandomControl | null,
  current: UnitState,
  events: unknown[],
  trace: TraceStore | null,
  ranged: boolean,
  settle: () => void,
): void {
  const unit = control !== null && ranged && control.beginUnit(current, events, trace);
  try {
    settle();
  } catch (error) {
    if (unit && error instanceof RandomSuspension) control.abortUnit(error, current, events, trace);
    else if (unit) control.discardUnit(trace);
    throw error;
  }
  if (unit) control.endUnit(trace);
}

/** What the host's decision callback threw, carried out of the operation as its cause. */
export class RandomDecisionError extends RandomControlSignal {
  public constructor(cause: unknown) {
    super("randomControl.decide threw.", { cause });
    this.name = "RandomDecisionError";
  }
}

/** An immediate control without `decide`: refused before anything runs. */
export class RandomDecideRequired extends TypeError {
  public constructor() {
    super(
      "randomControl.decide must be a function: this session answers every selected draw at once.",
    );
    this.name = "RandomDecideRequired";
  }
}

/** A pause under immediate control where it cannot pause, `suspend` or no `decide`: it ends the operation. */
export class RandomSuspendUnsupported extends RandomControlSignal {
  public constructor(public readonly draw: RandomDrawView) {
    super(`randomControl asked for a pause at ${draw.site}, where this session cannot pause.`);
    this.name = "RandomSuspendUnsupported";
  }
}

/** A decision of no known shape under immediate control: it ends the operation. */
export class RandomInvalidDecision extends RandomControlSignal {
  public constructor(public readonly draw: RandomDrawView) {
    super(
      `randomControl.decide answered the draw at ${draw.site} with no decision: a decision is { kind: "natural" }, { kind: "choose", outcome }, or { kind: "suspend" }.`,
    );
    this.name = "RandomInvalidDecision";
  }
}

/**
 * A chosen outcome under immediate control that the state's count of chosen outcomes cannot take, being the largest
 * safe integer already: it ends the operation, leaving no receipt.
 */
class RandomChoiceLimit extends RandomControlSignal {
  public constructor(public readonly draw: RandomDrawView) {
    super(
      `The session cannot count another chosen outcome: it has counted ${Number.MAX_SAFE_INTEGER}. The draw at ${draw.site} is not decided.`,
    );
    this.name = "RandomChoiceLimit";
  }
}

/** A chosen outcome the draw does not take, under immediate control: it ends the operation, leaving no receipt. */
export class RandomInvalidOutcome extends RandomControlSignal {
  public constructor(
    public readonly draw: RandomDrawView,
    public readonly reason: string,
  ) {
    super(
      `The ${draw.kind} draw ${draw.drawId} at ${draw.site} does not take the chosen outcome: ${reason}`,
    );
    this.name = "RandomInvalidOutcome";
  }
}

/**
 * One of `count` equally likely indexes under `control`, at the draw of `kind` that plan instruction `instruction`
 * registers at `span`: its origin checked, one step of `rng` sampled as the natural draw takes it, then the index of
 * `candidates` the host chose, or the natural one. A draw without control samples `sampleIndex` itself.
 */
export function controlledIndex(
  rng: XorShift32State,
  control: RandomControl,
  instruction: number,
  span: SourceSpan | PlanSourceLocation,
  kind: RandomDrawKind,
  count: number,
  candidates: () => readonly SerializableRuntimeValue[],
  // A debug trace's sampler (#3027 step 7): the natural draw recorded before the control resolves it
  // (`sampleDraw`), then marked and previewed with what `shown` gives of the index it settled on.
  trace: DrawRecorder | null,
  shown: ((index: number) => SerializableRuntimeValue) | null,
): number {
  control.checkOrigin(instruction, span, kind);
  const drawId = rng.state;
  let draws = 0;
  const index = sampleIndex(() => {
    draws += 1;
    return nextXorShift32(rng);
  }, count);
  const facts =
    trace === null || draws === 0
      ? null
      : {
          operation: kind,
          span,
          choices: count,
          range: null,
          stateBefore: drawId,
          stateAfter: rng.state,
          draws,
        };
  return sampleDraw(trace, facts, () => {
    const mark = new ForcedMark();
    const resolved = control.resolve(
      instruction,
      span,
      kind,
      drawId,
      { kind: "index", index },
      () => ({ kind: "candidates", candidates: candidates() }),
      mark,
    );
    if (resolved.kind !== "index")
      throw new Error("A random draw resolved to another kind of outcome.");
    const chosen = resolved.index;
    return {
      result: chosen,
      forced: mark.forced,
      shown: shown === null ? null : () => shown(chosen),
    };
  });
}

/**
 * A draw's mark: the resolver sets it for a chosen or replayed outcome, and the draw's caller marks its own record from
 * it (a sampler, `sampleDraw`).
 */
export class ForcedMark {
  public forced = false;
}

/**
 * The control that repeats recorded decisions: each chosen outcome at the draw its receipt names, a pause at `pauseAt`,
 * and the natural outcome everywhere else. Running the recorded operations with it reaches the recorded state; its
 * own receipts then equal `choices`.
 */
export function replayRandomChoices(
  choices: readonly RandomChoiceReceipt[],
  pauseAt: number | null = null,
): RandomControlOptions {
  const chosen = new Map(choices.map((receipt) => [receipt.drawId, receipt.outcome]));
  return {
    decide: (draw) => {
      const outcome = chosen.get(draw.drawId);
      if (outcome !== undefined) return { kind: "choose", outcome };
      return draw.drawId === pauseAt ? { kind: "suspend" } : { kind: "natural" };
    },
  };
}

/** A request to resume a paused draw: the outcome that refuses it, changing nothing, or what replaying its unit takes. */
export type ResumeRequest =
  | { readonly refused: RandomDrawResolutionOutcome }
  | {
      readonly pending: RuntimePendingRandomDrawSnapshot;
      readonly resolution: "natural" | RandomOutcome;
      readonly replay: UnitReplay;
    };

/** Takes `request` against a state's `control`: `noPendingDraw`, `invalidOutcome` or `staleDraw`, or its replay. */
export function resumeRequest(
  control: RuntimeRandomControlSnapshot | null,
  request: unknown,
): ResumeRequest {
  const pending = control?.pending ?? null;
  if (pending === null) return { refused: { kind: "noPendingDraw" } };
  const malformed =
    'A random draw request is { drawId, outcome }, with outcome "natural" or a chosen outcome.';
  const captured = captureExternalData(request);
  if (!captured.ok || !isRecord(captured.value))
    return { refused: { kind: "invalidOutcome", message: malformed } };
  const { drawId, outcome } = captured.value;
  if (typeof drawId !== "number")
    return { refused: { kind: "invalidOutcome", message: malformed } };
  let resolution: "natural" | RandomOutcome = "natural";
  if (outcome !== "natural") {
    const checked = checkedOutcome(pending.draw.support, outcome);
    if (typeof checked === "string")
      return { refused: { kind: "invalidOutcome", message: checked } };
    resolution = checked;
  }
  if (drawId !== pending.draw.drawId)
    return { refused: { kind: "staleDraw", drawId: pending.draw.drawId } };
  return {
    pending,
    resolution,
    replay: {
      forced: pending.forced,
      builtinResults: pending.builtinResults,
      pending: pending.draw,
      resolution,
    },
  };
}

/**
 * The control a state keeps once its paused draw is taken up again: `null` when its history chose nothing, the state
 * natural draws give. A chosen resolution the count cannot take, being the largest safe integer already, is
 * `RandomChoiceLimit` before the unit runs again.
 */
export function withoutPending(
  control: RuntimeRandomControlSnapshot,
  resolution: "natural" | RandomOutcome,
): RuntimeRandomControlSnapshot | null {
  if (resolution !== "natural" && control.forcedChoices >= Number.MAX_SAFE_INTEGER)
    throw new RandomChoiceLimit(publishedView(control.pending!.draw));
  return control.forcedChoices === 0
    ? null
    : { forcedChoices: control.forcedChoices, pending: null };
}

/** A deeply frozen copy of a draw for a host, sharing nothing with the state. */
function publishedView(view: RandomDrawView): RandomDrawView {
  return deepFreeze(cloneDrawView(view));
}

function deepFreeze<T>(value: T): T {
  const pending: unknown[] = [value];
  while (pending.length > 0) {
    const item = pending.pop();
    if (typeof item !== "object" || item === null || Object.isFrozen(item)) continue;
    Object.freeze(item);
    for (const nested of Object.values(item)) pending.push(nested);
  }
  return value;
}
