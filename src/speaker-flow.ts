import { createDiagnostic, DiagnosticSeverity, type Diagnostic } from "./diagnostics.js";
import type { FlowEdge, PlanControlFlow } from "./plan/control-flow.js";
import { solveBackward, solveForward, type ForwardAnalysis } from "./plan/dataflow.js";
import {
  conditionalExpressionPlanChildren,
  expressionPlanChildren,
} from "./plan/expression-children.js";
import { instructionExpressions, storeTarget } from "./plan/instruction-expressions.js";
import { hasRole } from "./plan/instruction-roles.js";
import type {
  AssignInstruction,
  CompiledFunctionDefinition,
  DeclareSpeakerInstruction,
  ExpressionPlan,
  Instruction,
  InstructionPlan,
} from "./plan/model.js";
import { preparedPart } from "./plan/prepared-parts.js";
import type { SourceSpan } from "./source.js";
import {
  genderGivesNoTermMessage,
  missingSpeakerPropertyMessage,
  noSpeakerHasMessage,
  speakerFieldMayLackMessage,
  unquotedStorageKeyMessage,
} from "./object-properties.js";
import {
  fieldSources,
  GENDER_TERMS,
  gendersGiving,
  PERSON_FIELDS,
  PLAYER,
} from "./speaker-terms.js";
import { placeKey, type DeadWays } from "./way-facts.js";

/*
 * The flow check of speaker properties (V30 §37) over the compiled plan (`plan/control-flow.ts`, `plan/dataflow.ts`): a
 * read of speakers the type check names errs where it may run and no way to it may give it the property or a field's
 * source; else the runtime checks it (TSR017), with a warning where some way may not give a built-in field.
 * Code it cannot follow counts as storing for the error, and as not storing for the warning.
 */

/** A read of a speaker's property whose speakers the type check names. */
export interface SpeakerFlowRead {
  /** Every speaker it may reach: the one it names, or those the type check finds its receiver may hold. */
  readonly speakers: readonly string[];
  /** The receiver as written. */
  readonly receiver: string;
  readonly name: string;
  /** Whether the property is a built-in field, term, or name list rather than a custom property. */
  readonly field: boolean;
  /** The properties of which the speaker needs one for the read to find a value, the property first. */
  readonly sources: readonly string[];
  /** Whether a storage key without quotes reads it, and the script gives none of the speakers the property. */
  readonly unquotedKey: boolean;
  /** Where an error of the read points: the property's name. */
  readonly span: SourceSpan;
  /**
   * The whole read, where this check also warns of a way that may not give the property; `null` where the type check
   * does.
   */
  readonly access: SourceSpan | null;
}

/** A store `receiver.property = ...` that may reach a speaker. */
export interface SpeakerFlowStore {
  /** Every speaker it may reach; none for a receiver that may be any speaker, as a value from outside the script is. */
  readonly speakers: readonly string[];
  readonly name: string;
}

/**
 * What the flow check takes from the type check, by the place of the source it concerns (see `placeKey`), which the
 * plan's expressions and instructions carry as their spans.
 */
export interface SpeakerFlowInput {
  /** The reads to follow, by the place of the property access. */
  readonly reads: ReadonlyMap<string, SpeakerFlowRead>;
  /** The stores that may reach a speaker, by the place of the target. */
  readonly stores: ReadonlyMap<string, SpeakerFlowStore>;
  /** Where a message reads `speaker` as the default speaker, by the place of that `speaker`. */
  readonly defaults: ReadonlyMap<string, SourceSpan>;
}

/**
 * The TSV043 diagnostics of each file, in plan order: an error for a read that may run and no way prepares,
 * a warning for one of `access` that some way may not prepare, and one for a message that reads `speaker` where some way
 * to it sets no default speaker.
 */
export function speakerFlowDiagnostics(
  flow: PlanControlFlow,
  ways: DeadWays,
  parked: () => ReadonlySet<number>,
  input: SpeakerFlowInput,
): readonly Diagnostic[][] {
  const result = flow.plan.files.map((): Diagnostic[] => []);
  if (input.reads.size > 0 || input.defaults.size > 0)
    new SpeakerFlow(flow, ways, parked(), input).report(result);
  return result;
}

/** `sure`: what each way that `may` follows gives, whatever it is not certain of left out. */
type Mode = "must" | "may" | "sure";

/** The source of the default of the term `name`: a `gender` that gives it a word (`gendersGiving`, V30 §37). */
const termDefault = (name: string): string => `gender with ${name}`;

/** Whether a store may have given a gender that gives the term `name` no word, or one the compiler cannot know. */
const noTermDefault = (name: string): string => `gender without ${name}`;

/** Whether the player profile may have been copied, which clears a term that the profile does not set (V30 §37). */
const PROFILE_COPIED = "profile copied";

const MAY_HAVE_NO_SPEAKER =
  "This message may have no speaker here: it names none with 'as', and some way to it may set no default speaker. If it has none, the Tease stops with an error at this line. Give it one with 'as name', or set a default speaker with 'speaker name' before it.";

/** An edge of the check's graph: the plan's, or one through a hub of ways the plan cannot name. */
type Edge =
  | FlowEdge
  /** From the hub of computed destinations to every file entry. */
  | { readonly kind: "anywhere" }
  /** From an instruction to the block it creates, which runs at a later wait. */
  | { readonly kind: "created" };

interface Successor {
  readonly node: number;
  readonly edge: Edge;
}

/** A copy of a function's prologue for the calls that supply the same parameters, so that only their defaults run. */
interface Clone {
  readonly fn: CompiledFunctionDefinition;
  readonly mask: bigint;
  /** The node of the prologue's first instruction; the others follow in order. */
  readonly base: number;
}

/** A region with one entry whose effect calls or creations take over: a prologue, a function body, or a handler. */
interface Routine {
  readonly kind: "prologue" | "body" | "handler";
  readonly fn: CompiledFunctionDefinition;
  /** The nodes of the region: `start` up to `end`. */
  readonly start: number;
  readonly end: number;
  readonly clone: Clone | null;
  /** Whether some way through it reaches its exit: the body for a prologue, a `return` for the others. */
  returns: boolean;
  /** What some way to the exit may assign. */
  may: bigint;
  /** What each way to the exit assigns. */
  sure: bigint;
  /**
   * Whatever it may assign at any time, also on a way that never returns, in what it creates, and in what it calls; for a
   * block, also in the code it goes on to.
   */
  any: bigint;
}

interface Summary {
  readonly returns: boolean;
  readonly sure: bigint;
  readonly may: bigint;
}

/** A followed read in an instruction. */
interface Read {
  readonly info: SpeakerFlowRead;
  readonly key: string;
  /** Whether it stands in an operand that a run may skip, so that reaching its instruction does not run it. */
  readonly speculative: boolean;
}

interface NamedStore {
  readonly source: string | null;
  readonly index: number;
  readonly runs: boolean;
}

/** Whether `read` is of a term, whose default the speaker's `gender` gives. */
function readsTerm({ name, field }: SpeakerFlowRead): boolean {
  return field && GENDER_TERMS.has(name);
}

/** The properties that give `read` a value, a term's `gender` by whether it gives the term a word. */
function sourcesOf(read: SpeakerFlowRead): readonly string[] {
  const { name, field, sources } = read;
  if (!field) return [name];
  return readsTerm(read) ? [name, termDefault(name)] : sources;
}

class SpeakerFlow {
  readonly #plan: InstructionPlan;
  readonly #flow: PlanControlFlow;
  readonly #deadWays: DeadWays;
  /** The first instruction of each statement that cannot run (`Reachability.parkedStarts`). */
  readonly #parked: ReadonlySet<number>;
  readonly #input: SpeakerFlowInput;
  readonly #bits = new Map<string, bigint>();
  /** The speakers whose properties a read follows. */
  readonly #speakers = new Set<string>();
  /** Whether a read asks for this check's warning. */
  readonly #warns: boolean;
  #all = 0n;
  /** The store bits of each instruction that stores. */
  readonly #storeBits = new Map<number, bigint>();
  /** The bits each instruction certainly gives. */
  readonly #sureBits = new Map<number, bigint>();
  #allStores = 0n;
  /** The properties that speaker declarations give, which hold from the start of the session. */
  #declared = 0n;
  readonly #declarations: DeclareSpeakerInstruction[] = [];
  /** The bit of the default speaker, which only `exit` takes away (V30 §37); none where no message reads it. */
  readonly #defaultSpeaker: bigint;
  /** The instruction that takes the default speaker into each temporary: a message has the one set when it begins. */
  readonly #taken = new Map<number, number>();
  /** The instruction at which each message that reads `speaker` takes the default speaker, with its first read. */
  readonly #messages = new Map<number, SourceSpan>();
  /** The instructions that store each `speaker.property`, and the copies of the player profile, in order. */
  readonly #storesOf = new Map<string, number[]>();
  /** The place of each property store's target (`placeKey`), by its instruction: a compound store's read is there too. */
  readonly #storeTargets = new Map<number, string>();
  readonly #copies: number[] = [];
  /** The player's terms, which a copy of the profile may clear. */
  #cleared = 0n;
  readonly #reads = new Map<number, Read[]>();
  /** The parameters each call supplies, as a bit per parameter index. */
  readonly #masks = new Map<number, bigint>();
  readonly #clones = new Map<number, Map<bigint, Clone>>();
  readonly #cloneList: Clone[] = [];
  readonly #routines: Routine[] = [];
  readonly #prologues = new Map<string, Routine>();
  readonly #bodies = new Map<number, Routine>();
  readonly #handlers = new Map<number, Routine>();
  readonly #instructionCount: number;
  #nodeCount: number;
  readonly #anywhere: number;
  readonly #returnSink: number;
  readonly #anywhereTargets: number[] = [];
  #may: (bigint | null)[] = [];
  /** What the code from each node on may store (`#solveAhead`). */
  #ahead: readonly (bigint | null)[] = [];
  readonly #named = new Map<string, NamedStore | null>();

  public constructor(
    flow: PlanControlFlow,
    ways: DeadWays,
    parked: ReadonlySet<number>,
    input: SpeakerFlowInput,
  ) {
    const plan = flow.plan;
    this.#plan = plan;
    this.#flow = flow;
    this.#deadWays = ways;
    this.#parked = parked;
    this.#input = input;
    this.#warns =
      input.defaults.size > 0 || [...input.reads.values()].some((read) => read.access !== null);
    this.#instructionCount = plan.instructions.length;
    for (const read of input.reads.values())
      for (const speaker of read.speakers) {
        for (const source of sourcesOf(read)) this.#allocate(speaker, source);
        if (!readsTerm(read)) continue;
        // (the gender itself, whatever it gives, for the message of a term without a default)
        this.#allocate(speaker, "gender");
        this.#allocate(speaker, noTermDefault(read.name));
        if (speaker === PLAYER) this.#allocate(speaker, PROFILE_COPIED);
      }
    this.#defaultSpeaker = input.defaults.size > 0 ? 1n << BigInt(this.#bits.size) : 0n;
    this.#all |= this.#defaultSpeaker;
    this.#collectEvents();
    this.#nodeCount = this.#instructionCount;
    this.#allocateClones();
    this.#anywhere = this.#nodeCount;
    this.#returnSink = this.#nodeCount + 1;
    this.#nodeCount += 2;
    this.#collectHubs();
    this.#allocateRoutines();
  }

  // Setup ------------------------------------------------------------------------------------------------------------

  #allocate(speaker: string, name: string): void {
    const key = `${speaker}.${name}`;
    if (this.#bits.has(key)) return;
    this.#speakers.add(speaker);
    const bit = 1n << BigInt(this.#bits.size);
    this.#bits.set(key, bit);
    this.#all |= bit;
  }

  #bit(speaker: string, name: string): bigint {
    return this.#bits.get(`${speaker}.${name}`) ?? 0n;
  }

  /** What a store of `value` into `name` of `speaker` may give, noted as certain where it is. */
  #storeGives(speaker: string, name: string, value: ExpressionPlan, index: number): bigint {
    const bit = this.#bit(speaker, name);
    this.#certain(index, bit);
    if (name !== "gender") return bit;
    if (value.kind !== "literal") return bit | this.#anyGender(speaker);
    let gives = bit;
    for (const term of GENDER_TERMS.keys())
      if (gendersGiving(term).some((gender) => gender === value.value)) {
        const word = this.#bit(speaker, termDefault(term));
        this.#certain(index, word);
        gives |= word;
      } else gives |= this.#bit(speaker, noTermDefault(term));
    return gives;
  }

  /** What a gender that the compiler cannot know may give `speaker`: each term a word, or none. */
  #anyGender(speaker: string): bigint {
    let bits = this.#termDefaults(speaker);
    for (const term of GENDER_TERMS.keys()) bits |= this.#bit(speaker, noTermDefault(term));
    return bits;
  }

  /** The default of every term that a read of `speaker` follows. */
  #termDefaults(speaker: string): bigint {
    let bits = 0n;
    for (const term of GENDER_TERMS.keys()) bits |= this.#bit(speaker, termDefault(term));
    return bits;
  }

  #certain(index: number, bits: bigint): void {
    this.#sureBits.set(index, (this.#sureBits.get(index) ?? 0n) | bits);
  }

  /** The followed reads and the stores of each instruction. */
  #collectEvents(): void {
    const { instructions } = this.#plan;
    for (let index = 0; index < instructions.length; index += 1) {
      const instruction = instructions[index]!;
      const file = this.#flow.fileOf(index);
      this.#noteTaken(instruction, index);
      const stores = this.#storesAt(instruction, index, file);
      if (stores !== 0n) {
        this.#storeBits.set(index, stores);
        this.#allStores |= stores;
      }
      for (const expression of instructionExpressions(instruction))
        this.#collectReads(expression, file, index);
    }
  }

  /** Notes in `#taken` the speaker that the instruction prepares, where it is the default one. */
  #noteTaken(instruction: Instruction, index: number): void {
    const prepared = preparedPart(instruction);
    if (prepared === null) return;
    switch (prepared.part) {
      case "sayText":
        return;
      case "saySpeaker":
      case "questionSpeaker":
        if (prepared.name === null) this.#taken.set(prepared.temporary, index);
        return;
      case "textSpeaker": {
        const taken = this.#taken.get(prepared.shownBy);
        if (taken !== undefined) this.#taken.set(prepared.temporary, taken);
        return;
      }
    }
    prepared satisfies never;
  }

  /** What the instruction gives speakers, as bits, which it also notes where the reports read them. */
  #storesAt(instruction: Instruction, index: number, file: number): bigint {
    switch (instruction.kind) {
      case "assign":
        return this.#assigned(instruction, index, file);
      case "declareSpeaker":
        return this.#declare(instruction, index);
      case "copyPlayerProfile":
        return this.#copyProfile(index);
      case "setDefaultSpeaker":
        this.#certain(index, this.#defaultSpeaker);
        return this.#defaultSpeaker;
      case "declareGlobal":
      case "enterScope":
      case "leaveScope":
      case "declareBinding":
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
        return 0n;
    }
    instruction satisfies never;
    return 0n;
  }

  #assigned(instruction: AssignInstruction, index: number, file: number): bigint {
    if (storeTarget(instruction.target).property === null) return 0n;
    const target = placeKey(file, instruction.target.span);
    const store = this.#input.stores.get(target);
    if (store === undefined) return 0n;
    this.#storeTargets.set(index, target);
    if (store.speakers.length === 1) {
      const one = store.speakers[0]!;
      this.#noteStore(one, store.name, index);
      return this.#storeGives(one, store.name, instruction.value, index);
    }
    // (one that may reach several speakers may give each speaker the property, but is no speaker's own assignment
    // for the message to name)
    let stores = 0n;
    for (const speaker of this.#speakers) {
      stores |= this.#bit(speaker, store.name);
      if (store.name === "gender") stores |= this.#anyGender(speaker);
    }
    return stores;
  }

  #declare(instruction: DeclareSpeakerInstruction, index: number): bigint {
    this.#declarations.push(instruction);
    let stores = 0n;
    for (const property of instruction.properties)
      stores |= this.#storeGives(instruction.name, property.name, property.value, index);
    this.#declared |= stores;
    return stores;
  }

  #copyProfile(index: number): bigint {
    this.#copies.push(index);
    let stores = 0n;
    // (a field the profile lacks fails when the script runs, as a read of the profile itself does; a term it does
    // not set itself follows the gender, which a later store may change: V30 §37)
    for (const field of PERSON_FIELDS) {
      const bit = this.#noteStore(PLAYER, field, index);
      stores |= bit;
      if (field === "gender" || !fieldSources(field).includes("gender")) this.#certain(index, bit);
      else this.#cleared |= bit;
    }
    const terms = this.#termDefaults(PLAYER);
    this.#certain(index, terms);
    return stores | terms | this.#bit(PLAYER, PROFILE_COPIED);
  }

  #noteStore(speaker: string, name: string, index: number): bigint {
    const bit = this.#bit(speaker, name);
    if (bit === 0n) return 0n;
    const key = `${speaker}.${name}`;
    const known = this.#storesOf.get(key);
    if (known === undefined) this.#storesOf.set(key, [index]);
    else known.push(index);
    return bit;
  }

  /** The followed reads in an expression, leaving out a lazy operand that never runs, and marking one that may not. */
  #collectReads(root: ExpressionPlan, file: number, index: number): void {
    const work: {
      readonly expression: ExpressionPlan;
      readonly dead: boolean;
      readonly speculative: boolean;
    }[] = [{ expression: root, dead: false, speculative: false }];
    while (work.length > 0) {
      const { expression, dead, speculative } = work.pop()!;
      const conditional = conditionalExpressionPlanChildren(expression);
      let readsProperty = false;
      let prepared: number | undefined;
      let skipped = false;
      switch (expression.kind) {
        case "property":
          readsProperty = true;
          break;
        case "temporary":
          prepared = this.#taken.get(expression.temporaryId);
          break;
        case "binary":
          skipped = conditional.length > 0 && this.#deadWays.skipsRight(file, expression.span);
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
        case "index":
        case "call":
        case "unary":
        case "unit":
        case "angleUnit":
        case "typeTest":
        case "range":
        case "storageLoad":
        case "tagQuery":
          break;
        default:
          expression satisfies never;
      }
      if (readsProperty && !dead) {
        const key = placeKey(file, expression.span);
        const info = this.#input.reads.get(key);
        if (info !== undefined) {
          const reads = this.#reads.get(index);
          const read = { info, key, speculative };
          if (reads === undefined) this.#reads.set(index, [read]);
          else reads.push(read);
        }
      } else if (this.#defaultSpeaker !== 0n && !dead) {
        const read = this.#input.defaults.get(placeKey(file, expression.span));
        if (read !== undefined) this.#noteMessage(prepared ?? index, read);
      }
      for (const child of expressionPlanChildren(expression))
        work.push({
          expression: child,
          dead: dead || (skipped && conditional.includes(child)),
          speculative: speculative || conditional.includes(child),
        });
    }
  }

  #noteMessage(index: number, read: SourceSpan): void {
    const first = this.#messages.get(index);
    if (first === undefined || read.start.offset < first.start.offset)
      this.#messages.set(index, read);
  }

  /** One prologue per function and set of supplied parameters, for the functions with a default. */
  #allocateClones(): void {
    const { instructions } = this.#plan;
    for (let index = 0; index < instructions.length; index += 1) {
      const instruction = instructions[index]!;
      if (!hasRole(instruction, "call")) continue;
      const fn = this.#flow.functionById(instruction.functionId);
      if (fn === undefined) continue;
      let mask = 0n;
      for (const argument of instruction.arguments) {
        const parameter = fn.parameters.find((item) => item.name === argument.parameterName);
        if (parameter !== undefined) mask |= 1n << BigInt(parameter.index);
      }
      this.#masks.set(index, mask);
      if (!fn.parameters.some((parameter) => parameter.hasDefault)) continue;
      let clones = this.#clones.get(fn.id);
      if (clones === undefined) {
        clones = new Map();
        this.#clones.set(fn.id, clones);
      }
      if (clones.has(mask)) continue;
      const clone: Clone = { fn, mask, base: this.#nodeCount };
      this.#nodeCount += fn.bodyEntryInstruction - fn.entryInstruction;
      clones.set(mask, clone);
      this.#cloneList.push(clone);
    }
  }

  #collectHubs(): void {
    for (const file of this.#plan.files) this.#anywhereTargets.push(file.entryInstruction);
  }

  #allocateRoutines(): void {
    const add = (routine: Routine): Routine => {
      this.#routines.push(routine);
      return routine;
    };
    for (const fn of this.#plan.functions) {
      const fresh = { returns: true, may: this.#all, sure: 0n, any: this.#all };
      if (fn.handler !== null) {
        this.#handlers.set(
          fn.id,
          add({
            kind: "handler",
            fn,
            start: fn.entryInstruction,
            end: fn.endInstruction,
            clone: null,
            ...fresh,
          }),
        );
        continue;
      }
      this.#bodies.set(
        fn.id,
        add({
          kind: "body",
          fn,
          start: fn.bodyEntryInstruction,
          end: fn.endInstruction,
          clone: null,
          ...fresh,
        }),
      );
      const clones = this.#clones.get(fn.id);
      if (clones === undefined) {
        this.#prologues.set(
          `${fn.id}`,
          add({
            kind: "prologue",
            fn,
            start: fn.entryInstruction,
            end: fn.bodyEntryInstruction,
            clone: null,
            ...fresh,
          }),
        );
        continue;
      }
      for (const clone of clones.values())
        this.#prologues.set(
          `${fn.id}:${clone.mask}`,
          add({
            kind: "prologue",
            fn,
            start: clone.base,
            end: clone.base + (fn.bodyEntryInstruction - fn.entryInstruction),
            clone,
            ...fresh,
          }),
        );
    }
  }

  // The graph --------------------------------------------------------------------------------------------------------

  /** The instruction of a node, and the prologue copy it stands in. */
  #decode(node: number): { readonly index: number; readonly clone: Clone | null } {
    if (node < this.#instructionCount) return { index: node, clone: null };
    const clones = this.#cloneList;
    let low = 0;
    let high = clones.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (clones[middle]!.base <= node) low = middle + 1;
      else high = middle;
    }
    const clone = clones[low - 1]!;
    return { index: clone.fn.entryInstruction + (node - clone.base), clone };
  }

  /** The node of `index` as seen from `clone`: in the copy when the instruction is part of its prologue. */
  #nodeOf(index: number, clone: Clone | null): number {
    if (
      clone !== null &&
      index >= clone.fn.entryInstruction &&
      index < clone.fn.bodyEntryInstruction
    )
      return clone.base + (index - clone.fn.entryInstruction);
    return index;
  }

  /** The prologue copy that a call enters, or `null` for the function's one prologue. */
  #calleeClone(callIndex: number, fn: CompiledFunctionDefinition): Clone | null {
    return this.#clones.get(fn.id)?.get(this.#masks.get(callIndex) ?? 0n) ?? null;
  }

  #successors(node: number): readonly Successor[] {
    if (node >= this.#anywhere) {
      if (node === this.#anywhere)
        return this.#anywhereTargets.map((target) => ({
          node: target,
          edge: { kind: "anywhere" },
        }));
      return [];
    }
    const { index, clone } = this.#decode(node);
    const out: Successor[] = [];
    for (const { edge, target } of this.#flow.successors(index)) {
      if (target !== null && this.#parked.has(target)) continue;
      switch (edge.kind) {
        case "call": {
          const fn = this.#flow.functionById(edge.functionId);
          if (fn === undefined) break;
          const callee = this.#calleeClone(index, fn);
          out.push({ node: callee === null ? fn.entryInstruction : callee.base, edge });
          break;
        }
        case "computed":
          out.push({ node: this.#anywhere, edge });
          break;
        case "return":
          out.push({ node: this.#returnSink, edge });
          break;
        // An `end` returns after the file call, which the call's `resume` way continues.
        case "end":
        case "exit":
          break;
        case "goto":
        case "transfer":
          out.push({ node: target!, edge });
          break;
        default:
          if (target !== null) out.push({ node: this.#nodeOf(target, clone), edge });
      }
    }
    const end = this.#deadWays.roundEnd(index);
    if (end !== null) out.push({ node: this.#nodeOf(end.target, clone), edge: end.edge });
    return out;
  }

  /** The state after the instruction of `node` itself: what it stores, and what the blocks it creates may store. */
  #effect(mode: Mode, index: number, state: bigint): bigint {
    if (mode === "sure") return state | (this.#sureBits.get(index) ?? 0n);
    let out = state | (this.#storeBits.get(index) ?? 0n);
    for (const handler of this.#flow.handlersOf(index))
      out |= this.#handlers.get(handler)?.any ?? 0n;
    return out;
  }

  #summaryOfCall(callIndex: number): Summary | null {
    const instruction = this.#plan.instructions[callIndex];
    if (!hasRole(instruction, "call")) return null;
    const fn = this.#flow.functionById(instruction.functionId);
    if (fn === undefined) return null;
    const clone = this.#calleeClone(callIndex, fn);
    const prologue = this.#prologues.get(clone === null ? `${fn.id}` : `${fn.id}:${clone.mask}`);
    const body = this.#bodies.get(fn.id);
    if (prologue === undefined || body === undefined) return null;
    return {
      returns: prologue.returns && body.returns,
      may: prologue.may | body.may,
      // (the body runs after the defaults)
      sure: (this.#copied(body.may) ? prologue.sure & ~this.#cleared : prologue.sure) | body.sure,
    };
  }

  /**
   * Whether the way along `edge` from `node` is one the check follows in `mode`, apart from what it carries: not a
   * branch or loop way the type check rules out, not a default of a parameter the call supplies, not the continuation
   * of a call of a function that never returns, and for `must` not a computed target.
   */
  #possible(mode: Mode, node: number, edge: Edge): boolean {
    if (node >= this.#anywhere) return mode !== "must";
    const { index, clone } = this.#decode(node);
    switch (edge.kind) {
      case "true":
      case "false":
      case "iterate":
      case "exhausted":
        return this.#deadWays.possible(index, edge.kind);
      case "supplied":
      case "omitted": {
        if (clone === null) return true;
        const supplied = (clone.mask & (1n << BigInt(edge.parameterIndex))) !== 0n;
        return supplied === (edge.kind === "supplied");
      }
      case "resume": {
        if (!hasRole(this.#plan.instructions[index], "call")) return true;
        const summary = this.#summaryOfCall(index);
        return summary !== null && summary.returns;
      }
      case "computed":
        return mode !== "must";
      case "end":
      case "exit":
        return false;
      case "next":
      case "jump":
      case "continue":
      case "break":
      case "call":
      case "goto":
      case "transfer":
      case "return":
      case "anywhere":
      case "created":
        return true;
    }
  }

  /**
   * The state that `state`, entering `node`, passes along `edge`, or `null` for a way not followed (see
   * {@link #possible}). `may` takes from a call what some way through the function may assign, `sure` what each way does,
   * less a term that a copy of the profile may clear, and `must` nothing; a file `call` adds what the called file, or
   * one it went on to, may assign before it ends, and nothing certain (#7492).
   */
  #transfer(mode: Mode, node: number, edge: Edge, state: bigint): bigint | null {
    if (!this.#possible(mode, node, edge)) return null;
    if (node >= this.#anywhere) return state;
    const { index } = this.#decode(node);
    const stands = mode === "sure" && this.#mayCopy(node, edge) ? state & ~this.#cleared : state;
    const out = this.#effect(mode, index, stands);
    if (edge.kind !== "resume") return out;
    const instruction = this.#plan.instructions[index];
    if (hasRole(instruction, "call")) {
      if (mode === "must") return out;
      const { may, sure } = this.#summaryOfCall(index)!;
      return out | (mode === "sure" ? sure : may);
    }
    if (!hasRole(instruction, "transfer") || mode !== "may") return out;
    if ("value" in instruction.destination) return out | this.#allStores;
    const { destination } = instruction;
    let stores = out;
    for (const option of "pick" in destination ? destination.pick : [destination])
      stores |= this.#ahead[option.target] ?? 0n;
    return stores;
  }

  /** Whether the profile may be copied on the way along `edge` from `node`: for a block, at any time before it runs. */
  #mayCopy(node: number, edge: Edge): boolean {
    const some =
      edge.kind === "created" ? this.#all : (this.#transfer("may", node, edge, 0n) ?? 0n);
    return this.#copied(some);
  }

  /** Whether `may` holds a copy of the profile that the script makes: a state may start with everything. */
  #copied(may: bigint): boolean {
    return (may & this.#allStores & this.#bit(PLAYER, PROFILE_COPIED)) !== 0n;
  }

  /**
   * For each node, every store that the code from it on may make, in the functions, files, and blocks it reaches; `null`
   * for none. One solve back over the possible ways, once it is settled which calls return.
   */
  #solveAhead(): readonly (bigint | null)[] {
    return solveBackward<bigint, Edge>({
      nodeCount: this.#nodeCount,
      successors: (node) => {
        const ways: { node: number | null; edge: Edge }[] = [
          ...this.#successors(node).filter(({ edge }) => this.#possible("may", node, edge)),
          ...this.#createdBlocks(node),
        ];
        // (what the node stores itself counts through a way of its own, also where no other way leads on)
        if (this.#ownStores(node) !== 0n) ways.push({ node: null, edge: { kind: "next" } });
        return ways;
      },
      join: (left, right) => left | right,
      equals: (left, right) => left === right,
      transfer: (node, _, state) => {
        const stores = this.#ownStores(node) | (state ?? 0n);
        return stores === 0n ? null : stores;
      },
    });
  }

  #ownStores(node: number): bigint {
    return node >= this.#anywhere ? 0n : (this.#storeBits.get(this.#decode(node).index) ?? 0n);
  }

  // Solving ----------------------------------------------------------------------------------------------------------

  /**
   * The ways from `node` into the blocks it creates. A block runs at a wait that comes later, on any way, and may leave
   * it for any code: what stands where it is created still stands there, but for the player's terms, which a copy of the
   * profile in between may clear (V30 §37).
   */
  #createdBlocks(node: number): readonly Successor[] {
    if (node >= this.#anywhere) return [];
    return this.#flow.handlersOf(this.#decode(node).index).flatMap((handler) => {
      const routine = this.#handlers.get(handler);
      return routine === undefined ? [] : [{ node: routine.start, edge: { kind: "created" } }];
    });
  }

  #analysis(mode: Mode): ForwardAnalysis<bigint, Edge> {
    return {
      nodeCount: this.#nodeCount,
      successors: (node) =>
        mode === "sure"
          ? [...this.#successors(node), ...this.#createdBlocks(node)]
          : this.#successors(node),
      join: mode === "may" ? (left, right) => left | right : (left, right) => left & right,
      equals: (left, right) => left === right,
      transfer: (node, edge, state) => this.#transfer(mode, node, edge, state),
    };
  }

  /**
   * The states of a routine on its own, from an empty state at its start: what reaches its exit, and for a handler
   * what it may assign anywhere. Calls into other routines use their summaries; ways that leave the routine for good
   * (a `goto`, a transfer, an `exit`, an `end`) count for nothing at the exit.
   */
  #solveRoutine(routine: Routine, mode: Mode): { exit: bigint | null; any: bigint } {
    const { start, end } = routine;
    const length = end - start;
    const exitNode = length;
    const isExit = (successor: Successor): boolean =>
      routine.kind === "prologue"
        ? successor.node === routine.fn.bodyEntryInstruction
        : successor.edge.kind === "return";
    const analysis: ForwardAnalysis<bigint, Edge> = {
      nodeCount: length + 1,
      successors: (local) => {
        if (local === exitNode) return [];
        const out: { node: number; edge: Edge }[] = [];
        for (const successor of this.#successors(start + local)) {
          if (successor.edge.kind === "call") continue;
          if (isExit(successor)) out.push({ node: exitNode, edge: successor.edge });
          else if (successor.node >= start && successor.node < end)
            out.push({ node: successor.node - start, edge: successor.edge });
        }
        return out;
      },
      join: mode === "may" ? (left, right) => left | right : (left, right) => left & right,
      equals: (left, right) => left === right,
      transfer: (local, edge, state) => this.#transfer(mode, start + local, edge, state),
    };
    const states = solveForward(analysis, [[0, 0n]]);
    let any = 0n;
    if (mode === "may")
      for (let local = 0; local < length; local += 1) {
        const state = states[local] ?? null;
        if (state === null) continue;
        const { index } = this.#decode(start + local);
        any |= this.#effect(mode, index, state) | this.#calledAny(index);
      }
    return { exit: states[exitNode] ?? null, any };
  }

  /**
   * Whatever a call at `index` may assign at any time, also on a way that never returns: its prologue's, and its body's
   * when the prologue reaches it. For any other instruction, nothing.
   */
  #calledAny(index: number): bigint {
    const instruction = this.#plan.instructions[index];
    if (!hasRole(instruction, "call")) return 0n;
    const fn = this.#flow.functionById(instruction.functionId);
    if (fn === undefined) return 0n;
    const clone = this.#calleeClone(index, fn);
    const prologue = this.#prologues.get(clone === null ? `${fn.id}` : `${fn.id}:${clone.mask}`);
    const body = this.#bodies.get(fn.id);
    if (prologue === undefined || body === undefined) return 0n;
    return prologue.any | (prologue.returns ? body.any : 0n);
  }

  /**
   * The routines in the order their summaries are settled, those a routine uses (the prologue and body of each
   * function it calls, each block it creates) before it, and which of them are in a cycle of such uses: a recursion,
   * also through a default or a block. Tarjan's strongly connected components, with an explicit stack of frames.
   */
  #routineOrder(): { readonly sorted: readonly Routine[]; readonly cyclic: ReadonlySet<Routine> } {
    const uses = new Map<Routine, Routine[]>();
    for (const routine of this.#routines) {
      const used: Routine[] = [];
      for (let node = routine.start; node < routine.end; node += 1) {
        const { index } = this.#decode(node);
        const instruction = this.#plan.instructions[index];
        if (hasRole(instruction, "call")) {
          const fn = this.#flow.functionById(instruction.functionId);
          if (fn === undefined) continue;
          const clone = this.#calleeClone(index, fn);
          const prologue = this.#prologues.get(
            clone === null ? `${fn.id}` : `${fn.id}:${clone.mask}`,
          );
          const body = this.#bodies.get(fn.id);
          if (prologue !== undefined) used.push(prologue);
          if (body !== undefined) used.push(body);
        }
        for (const handler of this.#flow.handlersOf(index)) {
          const created = this.#handlers.get(handler);
          if (created !== undefined) used.push(created);
        }
      }
      uses.set(routine, used);
    }
    const indices = new Map<Routine, number>();
    const low = new Map<Routine, number>();
    const onStack = new Set<Routine>();
    const stack: Routine[] = [];
    const sorted: Routine[] = [];
    const cyclic = new Set<Routine>();
    let next = 0;
    for (const root of this.#routines) {
      if (indices.has(root)) continue;
      const frames: { readonly routine: Routine; edge: number }[] = [{ routine: root, edge: 0 }];
      indices.set(root, next);
      low.set(root, next);
      next += 1;
      stack.push(root);
      onStack.add(root);
      while (frames.length > 0) {
        const frame = frames[frames.length - 1]!;
        const used = uses.get(frame.routine)!;
        if (frame.edge < used.length) {
          const target = used[frame.edge]!;
          frame.edge += 1;
          if (!indices.has(target)) {
            indices.set(target, next);
            low.set(target, next);
            next += 1;
            stack.push(target);
            onStack.add(target);
            frames.push({ routine: target, edge: 0 });
          } else if (onStack.has(target))
            low.set(frame.routine, Math.min(low.get(frame.routine)!, indices.get(target)!));
          continue;
        }
        frames.pop();
        const parent = frames[frames.length - 1];
        if (parent !== undefined)
          low.set(parent.routine, Math.min(low.get(parent.routine)!, low.get(frame.routine)!));
        if (low.get(frame.routine) !== indices.get(frame.routine)) continue;
        // The component is complete: every routine it uses is sorted already.
        const members: Routine[] = [];
        for (let member = stack.pop()!; ; member = stack.pop()!) {
          onStack.delete(member);
          members.push(member);
          if (member === frame.routine) break;
        }
        if (members.length > 1 || uses.get(frame.routine)!.includes(frame.routine))
          for (const member of members) cyclic.add(member);
        for (const member of members) sorted.push(member);
      }
    }
    return { sorted, cyclic };
  }

  /**
   * Settles each routine's summary once, those it uses first: whether it returns, what
   * some way to its exit may assign, and what it may at any time. A routine in a cycle of calls, and one creating a
   * block, may assign everything, so a read after their call stays a runtime check.
   */
  #summarize(): void {
    const { sorted, cyclic } = this.#routineOrder();
    for (const routine of sorted)
      routine.returns = cyclic.has(routine) || this.#solveRoutine(routine, "must").exit !== null;
    this.#ahead = this.#solveAhead();
    for (const routine of sorted) {
      if (cyclic.has(routine) || (routine.kind !== "handler" && this.#createsBlocks(routine))) {
        routine.may = this.#all;
        routine.any = this.#all;
        continue;
      }
      const may = this.#solveRoutine(routine, "may");
      routine.may = may.exit ?? 0n;
      routine.any = may.any;
      // (a block may leave the code it interrupts for code that comes back after a call of a file: V30 §29, §37)
      if (routine.kind === "handler") routine.any |= this.#ahead[routine.start] ?? 0n;
    }
    // (what is certain after a call depends on what the function may do: `#mayCopy`)
    if (this.#warns)
      for (const routine of sorted)
        if (!cyclic.has(routine)) routine.sure = this.#solveRoutine(routine, "sure").exit ?? 0n;
  }

  /** Whether an instruction of the routine creates a timer, media, or button block. */
  #createsBlocks(routine: Routine): boolean {
    for (let node = routine.start; node < routine.end; node += 1)
      if (this.#flow.handlersOf(this.#decode(node).index).length > 0) return true;
    return false;
  }

  #solve(mode: Mode): (bigint | null)[] {
    // The session sets up the speakers before the story runs; a declared property also serves the start values that
    // the declaration's own block and the declarations before it read.
    const entries: [number, bigint][] = [[this.#plan.files[0]!.startInstruction, this.#declared]];
    // A block runs at a time the code around it cannot tell: it may start with everything.
    if (mode === "may")
      for (const routine of this.#handlers.values()) entries.push([routine.start, this.#all]);
    return solveForward(this.#analysis(mode), entries);
  }

  // Reporting --------------------------------------------------------------------------------------------------------

  /**
   * Reports each read that some way reaches where no way to any of its occurrences may have given the property or a
   * source of the field: it fails whenever it runs. A read that some way may prepare, or that stands in an operand a run
   * may skip, keeps the runtime's check (TSR017).
   */
  public report(result: Diagnostic[][]): void {
    this.#summarize();
    this.#may = this.#solve("may");
    const sure = this.#warns ? this.#solve("sure") : [];
    // (a block that copies the profile may interrupt any later code, also after a term is given again)
    const interrupts = [...this.#handlers.values()].some(({ any }) => this.#copied(any));
    const reads = new Map<
      string,
      {
        read: Read;
        file: number;
        /** What the ways to its occurrences may have given: a default has one for each set of parameters a call gives. */
        may: bigint;
        /** Whether some way comes to it where it does not stand in an operand that a run may skip. */
        runs: boolean;
        /** A speaker it may reach that some way to it does not give the property. */
        lacking: string | undefined;
      }
    >();
    for (const [index, held] of this.#reads) {
      const file = this.#flow.fileOf(index);
      for (const node of this.#nodesOf(index)) {
        const may = this.#may[node] ?? null;
        for (const read of held) {
          let entry = reads.get(read.key);
          if (entry === undefined) {
            entry = { read, file, may: 0n, runs: false, lacking: undefined };
            reads.set(read.key, entry);
          }
          if (may === null) continue;
          entry.may |= may;
          if (!read.speculative) entry.runs = true;
          // (`null`: a block that no way creates, as in a function nothing calls)
          const surely = sure[node] ?? null;
          if (read.info.access !== null && surely !== null) {
            // (what some way to it stored; a block may start with everything, also what no store gives)
            const stored = may & this.#allStores;
            entry.lacking ??= read.info.speakers.find((speaker) => {
              const { name } = read.info;
              const doubted = (stored & this.#bit(speaker, noTermDefault(name))) !== 0n;
              const lost =
                (doubted ? this.#bit(speaker, termDefault(name)) : 0n) |
                (interrupts && this.#copied(stored) ? this.#cleared : 0n);
              return (surely & ~lost & this.#sourceBits(read.info, [speaker])) === 0n;
            });
          }
        }
      }
    }
    for (const { read, file, may, runs, lacking } of reads.values()) {
      const { info } = read;
      if (runs && (may & this.#sourceBits(info)) === 0n)
        result[file]!.push(
          createDiagnostic(
            DiagnosticSeverity.Error,
            "TSV043",
            this.#tooEarly(read, may, file),
            info.span,
          ),
        );
      else if (lacking !== undefined && info.access !== null)
        result[file]!.push(
          createDiagnostic(
            DiagnosticSeverity.Warning,
            "TSV043",
            speakerFieldMayLackMessage(
              info.receiver,
              lacking,
              info.name,
              info.speakers,
              info.unquotedKey,
            ),
            info.access,
          ),
        );
    }
    for (const [index, read] of this.#messages)
      if (
        this.#nodesOf(index).some((node) => {
          const surely = sure[node] ?? null;
          return surely !== null && (surely & this.#defaultSpeaker) === 0n;
        })
      )
        result[this.#flow.fileOf(index)]!.push(
          createDiagnostic(DiagnosticSeverity.Warning, "TSV043", MAY_HAVE_NO_SPEAKER, read),
        );
    for (const diagnostics of result)
      diagnostics.sort((left, right) => left.span.start.offset - right.span.start.offset);
  }

  #sourceBits(read: SpeakerFlowRead, speakers = read.speakers): bigint {
    let bits = 0n;
    for (const speaker of speakers)
      for (const source of sourcesOf(read)) bits |= this.#bit(speaker, source);
    return bits;
  }

  /** The nodes of an instruction: its own, and one per prologue copy when it is part of a copied prologue. */
  #nodesOf(index: number): readonly number[] {
    const fn = this.#flow.functionOf(index);
    const clones = fn === null ? undefined : this.#clones.get(fn.id);
    if (clones === undefined || index >= fn!.bodyEntryInstruction) return [index];
    return [...clones.values()].map((clone) => clone.base + (index - fn!.entryInstruction));
  }

  /**
   * The message for a read that no way to it gives a source of the property first. It names a store that gives one
   * elsewhere: a copy of the player profile for a person field of the player, else an assignment, preferring one that
   * can run, then the first in the source. A compound store never names itself: it gives the read no value (#2819).
   */
  #tooEarly({ info, key: at }: Read, may: bigint, file: number): string {
    const { speakers, receiver, name, field, sources } = info;
    if (info.unquotedKey) return unquotedStorageKeyMessage(receiver, speakers, name);
    if (speakers.length > 1) return noSpeakerHasMessage(receiver, speakers, name);
    const speaker = speakers[0]!;
    if (readsTerm(info) && (may & this.#bit(speaker, "gender")) !== 0n)
      return genderGivesNoTermMessage(speaker, name);
    const copy = speaker === PLAYER && PERSON_FIELDS.has(name) && this.#copies.length > 0;
    const stores = (source: string) => this.#storesOf.get(`${speaker}.${source}`) ?? [];
    const own = (index: number) => this.#storeTargets.get(index) === at;
    const compound = !copy && sources.some((source) => stores(source).some(own));
    const key = JSON.stringify([speaker, copy, sources, compound ? at : null]);
    let store = this.#named.get(key);
    if (store === undefined) {
      const candidates = copy
        ? this.#copies.map((index) => ({ source: null, index }))
        : sources.flatMap((source) =>
            stores(source)
              .filter((index) => !own(index))
              .map((index) => ({ source, index })),
          );
      const runs = (index: number): boolean => (this.#may[index] ?? null) !== null;
      candidates.sort(
        (left, right) =>
          Number(runs(right.index)) - Number(runs(left.index)) ||
          this.#flow.fileOf(left.index) - this.#flow.fileOf(right.index) ||
          this.#plan.instructions[left.index]!.span.so -
            this.#plan.instructions[right.index]!.span.so,
      );
      const first = candidates[0];
      store = first === undefined ? null : { ...first, runs: runs(first.index) };
      this.#named.set(key, store);
    }
    let late = "";
    if (store !== null) {
      // (never before the read: `may` only ever gains, so the store would have reached it)
      const line = this.#line(store.index, file);
      late =
        store.source === null
          ? ` The copy on ${line} never runs${store.runs ? " before this line" : ""}.`
          : ` ${capitalize(line)} assigns ${sources.length === 1 ? "it" : `'${store.source}'`}, but ${store.runs ? "never before this line runs" : "that line never runs"}.`;
    }
    return missingSpeakerPropertyMessage(
      { speaker, name, sources: field ? sources : [], example: speaker },
      { kind: "notYet", late, given: [...(this.#givenProperties.get(speaker) ?? [])] },
    );
  }

  #given: ReadonlyMap<string, ReadonlySet<string>> | null = null;

  /** The properties that a declaration or an assignment anywhere gives each speaker. */
  get #givenProperties(): ReadonlyMap<string, ReadonlySet<string>> {
    if (this.#given !== null) return this.#given;
    const given = new Map<string, Set<string>>();
    const gives = (speaker: string, name: string): void => {
      const names = given.get(speaker);
      if (names === undefined) given.set(speaker, new Set([name]));
      else names.add(name);
    };
    for (const { name, properties } of this.#declarations)
      for (const property of properties) gives(name, property.name);
    for (const store of this.#input.stores.values())
      if (store.speakers.length === 1) gives(store.speakers[0]!, store.name);
    this.#given = given;
    return given;
  }

  /** `line N`, with the file when it is not `from`. */
  #line(index: number, from: number): string {
    return this.#lineAt(this.#plan.instructions[index]!.span.sl, this.#flow.fileOf(index), from);
  }

  #lineAt(line: number, file: number, from: number): string {
    const text = `line ${line + 1}`;
    return file === from ? text : `${text} of '${this.#plan.files[file]!.path}'`;
  }
}

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}
