import { GLOBAL_SCOPE_ID, type PreparedReferenceStep } from "../scopes/prepared-references.js";
import {
  isSpeakerReference,
  type PendingReference,
  SlotRoot,
} from "../native/operations/prepared-references.js";
import {
  type DebugDependencies,
  type DrawRecorder,
  emptyDependencies,
  type TraceStore,
} from "../debug/debug-trace.js";
import { NativeDict, NativeObject, type NativeValue } from "../native/values/native-value.js";
import { NativeSet } from "../native/values/native-set.js";
import type { NativeSpeaker } from "../native/operations/speakers.js";
import { fromCanonical } from "../native/values/codec.js";
import { speakerPropertySources, speakerPropertyValue } from "../../speaker-terms.js";
import {
  bindingKey,
  loopKey,
  type RuntimeDebugRecordDetail,
  type StatePart,
  stateKey,
} from "../debug/debug-trace.js";
import { type LoopSource, loopItemsFrom } from "../entries/loops.js";
import {
  type ActivationRecord,
  isScopeRecord,
  type ScopeRecord,
} from "../snapshot/save-records.js";
import type { PlaceId } from "../entries/library.js";
import type { SerializableRuntimeValue } from "../../values/value-shapes.js";
import type { VALUE_KINDS } from "../../values/value-kinds.js";
import type { HandleKind } from "../../handle-members.js";
import { type GeneratedBuild, regionOf } from "./build.js";
import type { ChainFrame } from "./chain.js";
import { tablePlace } from "./places.js";
import type {
  ExpressionPlan,
  Instruction,
  PlanSourceLocation,
  PreparedReferenceExpressionPlan,
} from "../../plan/model.js";
import {
  callTarget,
  expressionPlanChildren,
  preparedReference,
  temporaryRead,
} from "../../plan/expression-children.js";
import { instructionExpressions, storeTarget } from "../../plan/instruction-expressions.js";
import { instructionOfPlace, type ResumePlace } from "../../plan/instruction-places.js";
import {
  frameScopeNumber,
  ownerScopeNumber,
  previewCanonical,
  recordScopeNumber,
  slotScopeNumber,
  traceCallNumber,
} from "./variable-previews.js";

// A debug build's value trace on a session of generated code (#3027 step 7; `docs/runtime/DEBUGGING.md`, "Debug
// trace"): the hooks its regions call through `d.trace` (`t`), and the adapters its entries call through
// `state.trace`. Both record into the operation's `TraceStore`, which neither exposes: generated code and the entries
// reach the store only through the methods below. A handoff that does not match fails the trace, never the play.

/** Whose variable a hook names: a global, the region's file's top-level one, a block-shared record's field, a slot's. */
export type TraceOwner = "global" | "root" | "record" | "slot";

/**
 * A read's or write's constant: the variable's name and owner; for a slot's, the opener of its scope (`kind:at`, as
 * `Variable["scope"]`), which `d.scope` numbers per opening; for a write, the record's kind.
 */
export interface TraceVariable {
  readonly name: string;
  readonly owner: TraceOwner;
  readonly opener?: string;
  readonly kind?: "declaration" | "assignment" | "parameter";
}

/**
 * A temporary generated code hands an entry raw, which the entry reads where it uses it (#3027 step 7):
 * a say's prepared text, inside its text collector; its presentation, at its staged presentation step; an
 * index target's index, on the accepted receiver arm, before its validation.
 */
export type HandedOperand = "text" | "presentation" | "index";

/** What the entries may tell the trace: each effect it records, never the store. */
export interface EntryTrace {
  handed(place: PlaceId, operand: HandedOperand, value: NativeValue): void;
  taken(resume: ResumePlace, value: NativeValue): void;
  placeholder(place: PlaceId): void;
  interpolation(place: PlaceId, text: string): void;
  load(
    place: PlaceId,
    key: string,
    found: boolean,
    defaultEvaluated: boolean,
    value: SerializableRuntimeValue,
  ): void;
  loadOwed(place: PlaceId, key: string): void;
  loadDefault(key: string, value: SerializableRuntimeValue): void;
  methodCalled(place: PlaceId, changed: boolean, receiver: NativeValue): void;
  referenceReached(target: PendingReference, value: NativeValue): void;
  referenceRoot(target: PendingReference): void;
  takeReference(handle: PendingReference): void;
  dropReference(handle: PendingReference): void;
  handoffOf(handle: PendingReference): "receiver" | "operand" | null;
  storedThrough(place: PlaceId, target: PendingReference): void;
  loopSource(place: PlaceId, source: NativeValue): void;
  storage(key: string, value: SerializableRuntimeValue): void;
  globalWritten(kind: "declaration" | "assignment", name: string, value: NativeValue): void;
  image(value: SerializableRuntimeValue): void;
  awaitStorage(actionId: number, key: string, value: SerializableRuntimeValue): void;
  called(callInstruction: number, values: readonly NativeValue[]): void;
  returned(callInstruction: number, value: NativeValue): void;
  beginText(): TextOpening;
  endText(opening: TextOpening): TextCauses;
  output(sequence: number, text: string, causes: TextCauses): void;
  beginStage(): TraceStage;
  commitStage(stage: TraceStage): void;
  rollbackStage(stage: TraceStage): void;
  speakerDeclared(name: string, speakerId: number): void;
  blockHandle(
    handle: NativeValue,
    self: { readonly slot: number } | { readonly record: number; readonly name: string },
  ): void;
  stateRead(value: NativeValue, property: string | null): void;
  propertyRead(value: NativeValue, name: string, speakers: readonly NativeSpeaker[]): void;
  stateWritten(
    value: NativeValue,
    property: string,
    assigned: NativeValue | null,
    span: PlanSourceLocation,
    part: StatePart,
  ): void;
  stateChanged(
    kind: "assignment" | "mutation",
    base: string,
    part: StatePart,
    target: string,
    value: SerializableRuntimeValue,
    span?: PlanSourceLocation,
  ): void;
  hostStateRead(base: string, target: string, value: NativeValue): void;
  profileFieldCopied(
    player: NativeValue,
    name: string,
    value: SerializableRuntimeValue,
    span: PlanSourceLocation,
  ): void;
  messageWritten(messageId: number, text: string, span: PlanSourceLocation, sequence: number): void;
  messageRemoved(messageId: number, text: string, span: PlanSourceLocation, sequence: number): void;
  answered(
    place: ResumePlace,
    result: SerializableRuntimeValue,
    detail: InputDetail,
  ): number | null;
  photoCataloged(input: number | null, reference: string): void;
  storageAcknowledged(place: ResumePlace, actionId: number, stored: boolean): void;
  storageEdited(key: string, value: SerializableRuntimeValue): void;
  /** The store as a shared draw records into it (`DrawRecorder`), and as nothing else; an entry's draw is a sampler's. */
  draws(): DrawRecorder;
}

/** What an answer's input record says of it (its `input` detail). */
export type InputDetail = Extract<RuntimeDebugRecordDetail, { readonly kind: "input" }>;

// The handles below hold what only this module reads, through the readers their static blocks set.
let openedText: (opening: TextOpening) => DebugDependencies = () => emptyDependencies();
let causesOf: (causes: TextCauses) => DebugDependencies = () => emptyDependencies();
let stageOf: (stage: TraceStage) => ReturnType<TraceStore["stage"]> = () => null;
let settleHandoff: (trace: GeneratedTrace) => void = () => {};

/**
 * What leaves a handoff pending: the entry that holds it, with its walk's reads and the take (before the walk for a
 * method call's receiver, after it otherwise) or the drop; and a visit (`at`, `round`), which drops one its instruction
 * left untaken, after a fault or before a draw's replay. Any other hook first settles it, its read recorded there, as
 * a deferred extension's read stands before its key.
 */
const KEEPS_HANDOFF: ReadonlySet<string> = new Set([
  "at",
  "round",
  "propertyRead",
  "stateRead",
  "handoffOf",
  "takeReference",
  "dropReference",
]);

/** A `say`'s open text collector (`beginText`), which only `endText` reads. */
export class TextOpening {
  readonly #outer: DebugDependencies;
  constructor(outer: DebugDependencies) {
    this.#outer = outer;
  }
  static {
    openedText = (opening) => opening.#outer;
  }
}

/** A `say`'s text causes, frozen (`endText`), which only `output` reads. */
export class TextCauses {
  readonly #causes: DebugDependencies;
  constructor(causes: DebugDependencies) {
    this.#causes = causes;
  }
  static {
    causesOf = (causes) => causes.#causes;
  }
}

/** The trace's stage of a staged entry (`beginStage`), which `commitStage` or `rollbackStage` ends. */
export class TraceStage {
  readonly #stage: ReturnType<TraceStore["stage"]>;
  constructor(stage: ReturnType<TraceStore["stage"]>) {
    this.#stage = stage;
  }
  static {
    stageOf = (stage) => stage.#stage;
  }
}

/** The temporary `instruction` hands its entry raw as `operand`, or `undefined` where it hands none. */
function handedTemporary(instruction: Instruction, operand: HandedOperand): number | undefined {
  switch (operand) {
    case "text":
      return instruction.kind === "say" ? instruction.textTemporary : undefined;
    case "presentation":
      return instruction.kind === "say" && instruction.presentation !== null
        ? (temporaryRead(instruction.presentation) ?? undefined)
        : undefined;
    case "index": {
      if (instruction.kind !== "assign" && instruction.kind !== "validateAssignmentTarget")
        return undefined;
      const { element } = storeTarget(instruction.target);
      return element === null ? undefined : (temporaryRead(element.index) ?? undefined);
    }
  }
}

/**
 * The prepared reference that `expression` calls a method on, or `null`. Every kind has its case, so a second kind of
 * call must decide here.
 */
function methodReceiver(expression: ExpressionPlan): PreparedReferenceExpressionPlan | null {
  switch (expression.kind) {
    case "call": {
      const { method } = callTarget(expression.callee);
      return method === null ? null : preparedReference(method.object);
    }
    case "literal":
    case "regex":
    case "duration":
    case "calendarDuration":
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
    case "template":
    case "property":
    case "index":
    case "unary":
    case "unit":
    case "angleUnit":
    case "typeTest":
    case "binary":
    case "range":
    case "storageLoad":
    case "tagQuery":
      return null;
  }
  expression satisfies never;
  return null;
}

/**
 * A `for` loop's source as the session still holds it at round `position`, before the round clears its cells: a range's
 * numbers from the round's on; a list's items, a set's members or a dict's keys from the round's on, as a list; a key
 * and value pair's entries from the round's on, as a dict (ADR 0027 decision 7).
 */
function loopSourcePreview(
  source: LoopSource,
  position: number,
  pairs: boolean,
): SerializableRuntimeValue {
  if (source.items === null)
    return {
      kind: "range",
      start: source.start + position,
      end: source.start + source.length,
      inclusive: false,
    };
  const rest = source.items.slice(loopItemsFrom(source, position, pairs));
  if (!pairs) return previewCanonical(rest);
  const entries = new Map<string, NativeValue>();
  for (let index = 0; index + 1 < rest.length; index += 2)
    // EVIDENCE: invariant: a pair source's even cells hold its dict's keys, text (`forSource`).
    entries.set(rest[index] as string, rest[index + 1]!);
  return previewCanonical(new NativeDict(entries));
}

/** The stored tags of the values that name runtime state: a speaker reference's and each handle's. */
type StateTag = (typeof VALUE_KINDS)[HandleKind | "speaker"]["stored"];

/** The runtime state a value names (`stateKey`), and whose state a change names in its target. */
interface StateName {
  readonly key: string;
  readonly owner: string;
}

/**
 * The state each tag's value names: its key by the speaker's or handle's ID, the camera's without one; its owner by the
 * speaker's identifier, a handle's by what it is.
 */
const STATE_NAMES: {
  readonly [Tag in StateTag]: (value: Extract<NativeValue, { readonly kind: Tag }>) => StateName;
} = {
  speakerReference: (speaker) => ({
    key: stateKey("speaker", speaker.speakerId),
    owner: speaker.identifier,
  }),
  timerHandle: (timer) => ({ key: stateKey("timer", timer.timerId), owner: "timer" }),
  mediaHandle: (media) => ({ key: stateKey("media", media.mediaId), owner: "media" }),
  permanentButtonHandle: (button) => ({
    key: stateKey("button", button.buttonId),
    owner: "permanent button",
  }),
  messageHandle: (message) => ({ key: stateKey("message", message.messageId), owner: "message" }),
  cameraView: () => ({ key: stateKey("camera"), owner: "camera" }),
};

/** The runtime state a speaker reference or a handle names, or `null` for any other value. */
function stateNameOf(value: NativeValue): StateName | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  if (value instanceof NativeObject || value instanceof NativeDict || value instanceof NativeSet)
    return null;
  if (!Object.hasOwn(STATE_NAMES, value.kind)) return null;
  // EVIDENCE: invariant: the row of the value's own tag reads a value of that tag.
  const name = STATE_NAMES[value.kind as StateTag] as (value: NativeValue) => StateName;
  return name(value);
}

/** A speaker reference's identifier, the name a read of its state names; `null` for another value. */
function speakerIdentifier(value: NativeValue): string | null {
  return typeof value === "object" && value !== null && "speakerId" in value
    ? value.identifier
    : null;
}

/** A method's receiver as its call's handoff names it. */
type Receipt =
  | {
      readonly kind: "variable";
      readonly constant: TraceVariable;
      readonly record: ScopeRecord | undefined;
    }
  | { readonly kind: "reference"; readonly handle: PendingReference }
  | { readonly kind: "value" };

/**
 * The scope number of each slot root's variable, kept with the root from its first use (`slotRoot`, or a reference a
 * restore or a copy rooted), so that a reference that outlasts its scope's opening keeps naming it.
 */
const slotScopes = new WeakMap<SlotRoot, number>();

/** The trace of one operation of a session of generated code, while it runs. */
export class GeneratedTrace implements EntryTrace {
  /** The collectors of the open expression frames' parents, outermost first; frame `D` (from 1) is `#parents[D - 1]`'s child. */
  readonly #parents: { readonly outer: DebugDependencies; readonly place: PlaceId }[] = [];
  /** Each method call's receiver handoff, by the call's place, which `rt.method` there consumes. */
  readonly #receipts = new Map<PlaceId, Receipt>();
  /** The reference whose path just ended, and the value it reached (`referenceReached`). */
  #reached: { readonly target: PendingReference; readonly value: NativeValue } | null = null;
  /**
   * The prepared reference read from its temporary (`reference`) for the entry that uses it next, which takes its read
   * once where it uses it (`takeReference`); whether it is a method call's receiver. A visit clears it.
   */
  #handoff: {
    readonly id: number;
    readonly handle: PendingReference;
    readonly receiver: boolean;
  } | null = null;
  /** Per instruction, the method calls' receivers that read a prepared reference, as `temporary@start:end`. */
  readonly #receivers = new Map<number, ReadonlySet<string>>();

  readonly #store: TraceStore;
  /**
   * The loads whose inline defaults run now (`loadOwed`), innermost last: a default may hold a load that owes its own,
   * whose `loadDefault` comes first.
   */
  readonly #owedLoads: { readonly place: PlaceId; readonly key: string }[] = [];
  /** The open argument's outer collector, and the causes each argument of the visited call took, in source order. */
  #argumentOuter: DebugDependencies | null = null;
  readonly #parked: { readonly causes: DebugDependencies; readonly parameter: number }[] = [];
  /** The instruction the last visit visited, until a round asks (`round`). */
  #visited: number | null = null;

  public constructor(
    store: TraceStore,
    private readonly build: Pick<
      GeneratedBuild<unknown>,
      "awaits" | "places" | "plan" | "regionSlots"
    >,
    private readonly chain: readonly ChainFrame[],
    private readonly sceneTimeMs: () => number,
    private readonly session: () => {
      readonly globals: ReadonlyMap<string, NativeValue>;
      readonly speakers: readonly NativeSpeaker[];
    },
  ) {
    this.#store = store;
  }

  // ---- region hooks (`d.trace`)

  /**
   * A visit of the instruction of `place`: each execution starts a fresh instruction collector, and drops what an
   * earlier instruction left (a fault's or an undone unit's frames, receipts and parked arguments).
   */
  public at(place: PlaceId): void {
    const instruction = this.build.places[place]?.instruction;
    if (instruction === undefined)
      return this.#store.fail(`A visit named place ${place}, which the table does not have.`);
    this.#visit(instruction);
  }

  /** A visit of plan instruction `instruction`, or of none (`null`: the host's own change). */
  #visit(instruction: number | null): void {
    this.#handoff = null;
    this.#parents.length = 0;
    this.#receipts.clear();
    this.#reached = null;
    this.#owedLoads.length = 0;
    this.#argumentOuter = null;
    this.#parked.length = 0;
    this.#visited = instruction;
    const frame = instruction !== null && this.chain.length > 0;
    this.#store.at(instruction, this.sceneTimeMs(), frame ? traceCallNumber(this.chain) : null);
  }

  /**
   * A `repeat`'s or `for`'s round at `place`: a visit of its `loopStart`, except the first round's, which its entry
   * visited (`#visited` still that instruction's).
   */
  public round(place: PlaceId): void {
    if (this.#visited !== this.build.places[place]?.instruction) this.at(place);
    this.#visited = null;
  }

  /**
   * A `for` round `position` bound `value` from its loop's source (`source`, the loop's slot, previewed only where
   * unrecorded), before the round cleared its cells.
   */
  public loopValue(
    constant: TraceVariable,
    place: PlaceId,
    value: NativeValue,
    source: LoopSource,
    position: number,
    record?: ScopeRecord,
  ): void {
    const loop = this.#loopStart(place);
    if (loop === null)
      return this.#store.fail(`A loop value named place ${place}, which starts no for loop.`);
    const pairs = loop.valueVariable !== undefined;
    this.#store.loopValue(
      loopKey(traceCallNumber(this.chain), loop.loopId),
      () => loopSourcePreview(source, position, pairs),
      this.#scope(constant, record),
      constant.name,
      previewCanonical(value),
    );
  }

  /** A call's next source argument is evaluated from here, under a collector of its own. */
  public openArgument(place: PlaceId): void {
    if (!this.#atVisit(place))
      return this.#store.fail(`An argument opened at place ${place}, not its call's.`);
    if (this.#argumentOuter !== null) return this.#store.fail("An argument opened inside another.");
    this.#argumentOuter = this.#store.push();
  }

  /**
   * Source argument `ordinal` of the call, bound to the callee's parameter `parameter` (its declaration index), is
   * evaluated and copied: its causes are parked for the call (`called`), and join the visit's.
   */
  public parkArgument(place: PlaceId, ordinal: number, parameter: number): void {
    const outer = this.#argumentOuter;
    this.#argumentOuter = null;
    if (outer === null) return this.#store.fail("An argument was parked that was not open.");
    if (!this.#atVisit(place))
      return this.#store.fail(`An argument was parked at place ${place}, not its call's.`);
    if (ordinal !== this.#parked.length)
      return this.#store.fail(`Argument ${ordinal} was parked out of order.`);
    this.#parked.push({ causes: this.#store.pop(outer), parameter });
  }

  /** Whether `place` is a place of the instruction the last visit visited. */
  #atVisit(place: PlaceId): boolean {
    const instruction = this.build.places[place]?.instruction;
    return instruction !== undefined && instruction === this.#visited;
  }

  /**
   * A read of temporary `id` of the running call; the preview is made only where no record names it. `taken` gives no
   * place: an answer is read at its await, no place of the table.
   */
  public temporary(id: number, _place: PlaceId | undefined, value: NativeValue): NativeValue {
    const call = traceCallNumber(this.chain);
    if (!this.#store.readKnownTemporary(call, id))
      this.#store.readTemporary(call, id, previewCanonical(value));
    return value;
  }

  /** A store of temporary `id`: a copy of one value takes that value's record (`copyTemporary`). */
  public writeTemporary(id: number, _place: PlaceId, value: NativeValue, copy: boolean): void {
    const call = traceCallNumber(this.chain);
    if (copy) this.#store.copyTemporary(call, id, previewCanonical(value));
    else this.#store.writeTemporary(call, id, previewCanonical(value));
  }

  /**
   * The entry at `place` reads the temporary `operand` that generated code handed it raw (`HandedOperand`):
   * the read of that temporary of the place's instruction.
   */
  public handed(place: PlaceId, operand: HandedOperand, value: NativeValue): void {
    const index = this.build.places[place]?.instruction;
    const instruction = index === undefined ? undefined : this.build.plan.instructions[index];
    const id = instruction === undefined ? undefined : handedTemporary(instruction, operand);
    if (id === undefined)
      return this.#store.fail(
        `A handed ${operand} was read at place ${place}, whose instruction hands none.`,
      );
    this.temporary(id, place, value);
  }

  /**
   * `rt.take`'s checked read of the answer the await at `resume` (`2i + 1`) was given (#3027 step 7):
   * the read of the ask's or capture's destination temporary, in the consumer's frame of the running call.
   */
  public taken(resume: ResumePlace, value: NativeValue): void {
    const instruction = this.build.plan.instructions[instructionOfPlace(resume)];
    const id =
      instruction?.kind === "interaction" || instruction?.kind === "capture"
        ? instruction.destinationTemporary
        : null;
    if (id === null)
      return this.#store.fail(`An answer was taken at ${resume}, where no ask or capture awaits.`);
    this.temporary(id, undefined, value);
  }

  /** A supplied parameter's binding at `place`, which depends only on its argument (`suppliedParameter`). */
  public suppliedParameter(
    constant: TraceVariable,
    place: PlaceId,
    value: NativeValue,
    record?: ScopeRecord,
  ): void {
    const bind = this.#parameterAt(place);
    if (bind === null)
      return this.#store.fail(`A parameter named place ${place}, which binds none.`);
    this.#store.suppliedParameter(
      traceCallNumber(this.chain),
      this.#scope(constant, record),
      bind.functionName,
      constant.name,
      previewCanonical(value),
    );
  }

  #parameterAt(place: PlaceId): { readonly functionName: string } | null {
    const index = this.build.places[place]?.instruction;
    const instruction = index === undefined ? undefined : this.build.plan.instructions[index];
    if (
      instruction?.kind !== "bindSuppliedParameter" &&
      instruction?.kind !== "bindDefaultParameter"
    )
      return null;
    return { functionName: this.build.plan.functions[instruction.functionId - 1]!.name };
  }

  /** Opens expression frame `depth` (its walk depth, from 1) at `place`: its parent's collector is set aside. */
  public open(depth: number, place: PlaceId): void {
    if (this.#parents.length !== depth - 1)
      return this.#store.fail(`Expression frame ${depth} opened inside no frame ${depth - 1}.`);
    this.#parents.push({ outer: this.#store.push(), place });
  }

  /**
   * Closes expression frame `depth`: its causes join its parent's in completion order
   * (`focus`). A frame a shared short-circuit exit left open is closed into its parent first.
   */
  public close(depth: number): void {
    while (this.#parents.length > depth) this.#closeTop();
    if (this.#parents.length !== depth)
      return this.#store.fail(`Expression frame ${depth} closed, not open.`);
    this.#closeTop();
  }

  #closeTop(): void {
    const parent = this.#parents.pop()!;
    this.#store.focus(parent.outer, this.#store.acc, true);
  }

  /** A read of a variable: its current version is a cause of the value being evaluated. Gives `value`. */
  public read(
    constant: TraceVariable,
    _place: PlaceId,
    value: NativeValue,
    record?: ScopeRecord,
  ): NativeValue {
    const scope = this.#scope(constant, record);
    // The preview is made only where the read records the value: a variable no recorded version names yet.
    if (!this.#store.readKnownBinding(scope, constant.name))
      this.#store.readBinding(scope, constant.name, previewCanonical(value));
    return value;
  }

  /** A write of a variable, `value` its new value, caused by what the instruction read so far. */
  public write(
    constant: TraceVariable,
    place: PlaceId,
    value: NativeValue,
    record?: ScopeRecord,
  ): void {
    // A defaulted parameter's record names its call.
    const parameter = constant.kind === "parameter" ? this.#parameterAt(place) : null;
    this.#store.writeBinding(
      constant.kind ?? "assignment",
      this.#scope(constant, record),
      constant.name,
      previewCanonical(value),
      parameter === null
        ? null
        : Object.freeze({
            kind: "call",
            functionName: parameter.functionName,
            parameter: constant.name,
            defaulted: true,
          }),
    );
  }

  /**
   * The lowered test at `place` decided `value`: a `jumpIfFalse`'s decision (`TraceStore.branch`), or a `while` round's
   * (`loopRound`), which only a true test makes. Gives `value`.
   */
  public branch(place: PlaceId, value: boolean): boolean {
    const index = this.build.places[place]?.instruction;
    const instruction = index === undefined ? undefined : this.build.plan.instructions[index];
    if (instruction?.kind === "jumpIfFalse")
      this.#store.branch(value, instruction.target, instruction.span);
    else if (instruction?.kind === "loopStart" && instruction.loopKind === "while") {
      if (value) this.#store.loopRound(instruction.target);
    } else this.#store.fail(`A branch named place ${place}, which decides nothing.`);
    return value;
  }

  /**
   * The receiver `value` of the method call at `place`, handed over on the path that produced it: a variable
   * (`constant`, `record` a block-shared one's) or, with `null`, a value no variable holds. Gives `value`.
   */
  public methodReceiver(
    place: PlaceId,
    constant: TraceVariable | null,
    value: NativeValue,
    record?: ScopeRecord,
  ): NativeValue {
    this.#receive(
      place,
      constant === null ? { kind: "value" } : { kind: "variable", constant, record },
    );
    return value;
  }

  /** The receiver of the method call at `place` is what the prepared reference `handle` leads to. */
  public methodReference(place: PlaceId, handle: PendingReference): void {
    this.#receive(place, { kind: "reference", handle });
  }

  #receive(place: PlaceId, receipt: Receipt): void {
    if (this.#receipts.has(place))
      return this.#store.fail("A method's receiver was handed over twice.");
    this.#receipts.set(place, receipt);
  }

  /**
   * A reference rooted at the slot variable `constant` (`rt.prepareSlot`): its read, and the variable a change through
   * the reference reaches.
   */
  public slotRoot(constant: TraceVariable, place: PlaceId, handle: PendingReference): void {
    if (!(handle.owner instanceof SlotRoot))
      return this.#store.fail("A slot root named a reference no slot roots.");
    slotScopes.set(handle.owner, this.#scope(constant, undefined));
    this.read(constant, place, handle.owner.value);
  }

  /**
   * The prepared reference in temporary `id`, read at `place`, handed to the entry that uses it next, which takes the
   * read where it uses it (`takeReference`, #4738); any other hook first reads it here. Gives `handle`.
   */
  public reference(id: number, place: PlaceId, handle: PendingReference): PendingReference {
    this.#handoff = { id, handle, receiver: this.#isReceiver(id, place) };
    return handle;
  }

  /** A reference still handed over, read where it was handed. */
  #settle(): void {
    const handoff = this.#handoff;
    if (handoff === null) return;
    this.#handoff = null;
    this.#readReference(handoff.id, handoff.handle);
  }

  static {
    settleHandoff = (trace) => trace.#settle();
  }

  /**
   * Whether the read of temporary `id` at `place` is a method call's receiver (`call.callee.object`) in its
   * instruction's expressions, found once per instruction for the current operation.
   */
  #isReceiver(id: number, place: PlaceId): boolean {
    const at = this.build.places[place];
    if (at === undefined) return false;
    let receivers = this.#receivers.get(at.instruction);
    if (receivers === undefined) {
      const found = new Set<string>();
      const instruction = this.build.plan.instructions[at.instruction];
      const pending = instruction === undefined ? [] : [...instructionExpressions(instruction)];
      for (let expression = pending.pop(); expression !== undefined; expression = pending.pop()) {
        const receiver = methodReceiver(expression);
        if (receiver !== null)
          found.add(`${receiver.temporaryId}@${receiver.span.so}:${receiver.span.eo}`);
        // One by one: a wide list's children exceed the native argument limit as spread arguments.
        for (const child of expressionPlanChildren(expression)) pending.push(child);
      }
      this.#receivers.set(at.instruction, (receivers = found));
    }
    return receivers.has(`${id}@${at.span.so}:${at.span.eo}`);
  }

  /**
   * Whether `handle` is handed over: as a method call's receiver, whose read comes before its walk, or as another
   * use, whose read comes after it; `null` for a handle used where its path was prepared.
   */
  public handoffOf(handle: PendingReference): "receiver" | "operand" | null {
    if (this.#handoff?.handle !== handle) return null;
    return this.#handoff.receiver ? "receiver" : "operand";
  }

  /** The handed reference's own read, once: the variable it leads into, or, once detached, its temporary. */
  public takeReference(handle: PendingReference): void {
    const handoff = this.#handoff;
    if (handoff?.handle !== handle) return;
    this.#handoff = null;
    this.#readReference(handoff.id, handle);
  }

  /** The read of the prepared reference in temporary `id`: the variable it leads into, or, once detached, the temporary. */
  #readReference(id: number, handle: PendingReference): void {
    const root = this.#root(handle);
    if (root === undefined) return;
    if (root === null) {
      // The temporary's own record, which its store made; a reference no record names previews its copy.
      const call = traceCallNumber(this.chain);
      if (!this.#store.readKnownTemporary(call, id))
        this.#store.readTemporary(call, id, previewCanonical(handle.capturedRoot ?? null));
      return;
    }
    if (!this.#store.readKnownBinding(root.scope, root.name))
      this.#store.readBinding(root.scope, root.name, previewCanonical(root.value));
  }

  /** The handed reference dropped unread: an entry declined it, and the fallback is handed it again. */
  public dropReference(handle: PendingReference): void {
    if (this.#handoff?.handle === handle) this.#handoff = null;
  }

  /**
   * The prepared reference `handle`, whose path just ended, is stored in temporary `id`: its record holds the value
   * the path reached, a reference from a variable or a temporary alone taking that read's (`copy`).
   */
  public writeReference(id: number, place: PlaceId, handle: PendingReference, copy: boolean): void {
    const reached = this.#reached;
    this.#reached = null;
    if (reached === null || reached.target !== handle)
      return this.#store.fail("A prepared reference was stored whose path did not just end.");
    this.writeTemporary(id, place, reached.value, copy);
  }

  #scope(constant: TraceVariable, record: ScopeRecord | undefined): number {
    switch (constant.owner) {
      case "global":
        return GLOBAL_SCOPE_ID;
      case "root":
        return ownerScopeNumber(this.chain[this.chain.length - 1]!.activation);
      case "record":
        return recordScopeNumber(this.build, this.chain, record!);
      case "slot":
        return frameScopeNumber(this.chain[this.chain.length - 1]!, constant.opener!);
    }
  }

  // ---- entry adapters (`state.trace`)

  /**
   * The placeholder at `place` begins its conversion: every frame a shared short-circuit exit left open above its frame
   * is closed into it first, as `close` does, so the conversion's own draw or read is the placeholder's.
   */
  public placeholder(place: PlaceId): void {
    const at = this.#parents.findLastIndex((parent) => parent.place === place);
    if (at < 0) return this.#store.fail("A placeholder converted that its frame did not open.");
    while (this.#parents.length > at + 1) this.#closeTop();
  }

  /**
   * A template's placeholder frame, open through its conversion and its draw, ends as an interpolation of `text`,
   * before the append that may fail; the template's collector takes the interpolation, not its causes.
   */
  public interpolation(place: PlaceId, text: string): void {
    const placeholder = this.#store.acc;
    const parent = this.#parents.pop();
    if (parent === undefined || parent.place !== place)
      return this.#store.fail("A placeholder settled that its frame did not open.");
    this.#store.focus(parent.outer, null, false);
    this.#store.interpolation(placeholder, text, this.#span(place));
  }

  /** A load's record, which replaces its frame's causes: found (its stored version read), missed, or its default's. */
  public load(
    place: PlaceId,
    key: string,
    found: boolean,
    defaultEvaluated: boolean,
    value: SerializableRuntimeValue,
  ): void {
    if (found) this.#store.readStorage(key);
    this.#store.load(key, found, defaultEvaluated, value, this.#span(place));
  }

  /** A load at `place` missed `key` and owes its default, whose `loadDefault` records the load there. */
  public loadOwed(place: PlaceId, key: string): void {
    this.#owedLoads.push({ place, key });
  }

  /**
   * The innermost owed load's default gave `value`: the load's record, its frame having held the key's and the default's
   * causes.
   */
  public loadDefault(key: string, value: SerializableRuntimeValue): void {
    const owed = this.#owedLoads.pop();
    if (owed === undefined || owed.key !== key)
      return this.#store.fail("A load's default found no load that owed it.");
    this.#store.load(key, false, true, value, this.#span(owed.place));
  }

  /**
   * `rt.method` at `place` consumes its receiver's handoff; a changing method's change of a variable is its new
   * version, which the call's value then comes from.
   */
  public methodCalled(place: PlaceId, changed: boolean, receiver: NativeValue): void {
    const receipt = this.#receipts.get(place);
    if (receipt === undefined)
      return this.#store.fail("A method call found no receiver handoff of its own.");
    this.#receipts.delete(place);
    if (!changed || receipt.kind === "value") return;
    if (receipt.kind === "reference") {
      this.#changedThrough("mutation", receipt.handle, place, true);
      return;
    }
    this.#store.replace(
      this.#store.writeBinding(
        "mutation",
        this.#scope(receipt.constant, receipt.record),
        receipt.constant.name,
        previewCanonical(receiver),
        null,
        this.#store.acc,
        this.#span(place),
      ),
    );
  }

  /** The path of `target` ended at `value` (a `prepare` entry whose step is its last). */
  public referenceReached(target: PendingReference, value: NativeValue): void {
    this.#reached = { target, value };
  }

  /** A reference rooted at a record's field or a global (`prepareField`, `prepareGlobal`): the read of its variable. */
  public referenceRoot(target: PendingReference): void {
    const root = this.#root(target);
    if (root === undefined || root === null) return;
    if (!this.#store.readKnownBinding(root.scope, root.name))
      this.#store.readBinding(root.scope, root.name, previewCanonical(root.value));
  }

  /** A store through `target` at `place` changed what it leads into: the assignment of a speaker's property or a variable. */
  public storedThrough(place: PlaceId, target: PendingReference): void {
    this.#changedThrough("assignment", target, place, false);
  }

  /**
   * The new version of the speaker's property or the variable a change through `target` reached, with the causes
   * collected so far; none where the change reached a copy. A method's change replaces its frame's causes.
   */
  #changedThrough(
    kind: "mutation" | "assignment",
    target: PendingReference,
    place: PlaceId,
    replace: boolean,
  ): void {
    const root = target.speaker === null ? this.#root(target) : null;
    if (root === undefined) return;
    const start = this.#start(target, root);
    if (start === undefined) return void this.#store.fail("A change's path starts at no value.");
    const changed = this.#changeTarget(
      start,
      target.path.slice(target.speaker?.depth ?? 0),
      target.speaker !== null || root !== null,
    );
    if (changed === null) return;
    if (changed !== "variable") {
      const { speaker, property } = changed;
      const id = this.#store.writeState(
        kind,
        stateKey("speaker", speaker.id),
        { property },
        `${speaker.identifier}.${property}`,
        previewCanonical(speaker.properties.get(property) ?? null),
        this.#span(place),
        true,
      );
      if (replace) this.#store.replace(id);
      return;
    }
    const variable = root ?? this.#root(target);
    if (variable === undefined || variable === null) return;
    const id = this.#store.writeBinding(
      kind,
      variable.scope,
      variable.name,
      previewCanonical(variable.value),
      null,
      this.#store.acc,
      this.#span(place),
    );
    if (replace) this.#store.replace(id);
  }

  /**
   * Where `reference`'s path is walked from: the last speaker it reached, by that speaker's global, never rebound; else
   * its variable's value (`root`); else its copy.
   */
  #start(
    reference: PendingReference,
    root: { readonly value: NativeValue } | null,
  ): NativeValue | undefined {
    if (reference.speaker !== null) return this.session().globals.get(reference.speaker.name);
    return root === null ? reference.capturedRoot : root.value;
  }

  /**
   * What a change along `steps` from `start` changes: the property the step after the last speaker it crosses names,
   * while each later step selects a value the session stores; else, where the path starts at a variable (`attached`),
   * that variable; else nothing.
   */
  #changeTarget(
    start: NativeValue,
    steps: readonly PreparedReferenceStep[],
    attached: boolean,
  ): { readonly speaker: NativeSpeaker; readonly property: string } | "variable" | null {
    let target: { speaker: NativeSpeaker; property: string } | "variable" | null = attached
      ? "variable"
      : null;
    const { speakers } = this.session();
    const walked = walkPath(start, steps, speakers, (current, step) => {
      if (isSpeakerReference(current)) {
        const speaker = speakers.find((each) => each.id === current.speakerId);
        target =
          speaker !== undefined && step.kind === "property"
            ? { speaker, property: step.name }
            : null;
      } else if (step.kind === "property" && !(current instanceof NativeObject)) target = null;
    });
    return walked || target === "variable" ? target : null;
  }

  /**
   * The variable `target` starts from, which a read reads and a change through it reaches: its scope, name and value
   * now; `null` for a detached reference, which no variable holds; `undefined` where the trace failed (a slot root it
   * was not handed).
   */
  #root(
    target: PendingReference,
  ): { scope: number; name: string; value: NativeValue } | null | undefined {
    const { owner, key, name } = target;
    if (target.detached || owner === null || name === null) return null;
    if (owner instanceof SlotRoot) {
      let scope = slotScopes.get(owner);
      if (scope === undefined) {
        // A root the traced prepare did not hand over (an untraced one, a restore's, a copy's): the running frame's
        // slot `key`, whose reference only its own region uses.
        const found = slotScopeNumber(this.build, this.chain[this.chain.length - 1]!, Number(key));
        if (found === null) return void this.#store.fail("A slot root names no variable's slot.");
        slotScopes.set(owner, (scope = found));
      }
      return { scope, name, value: owner.value };
    }
    if (owner instanceof Map)
      return { scope: GLOBAL_SCOPE_ID, name, value: owner.get(String(key)) ?? null };
    // EVIDENCE: invariant: a reference's record is an activation's or a scope's (`prepareField`).
    const activation = owner as ActivationRecord;
    return {
      scope: isScopeRecord(owner)
        ? recordScopeNumber(this.build, this.chain, owner)
        : ownerScopeNumber(activation),
      name,
      value: owner.bindings.get(String(key)) ?? null,
    };
  }

  /** A `say`'s text collector: its causes kept apart from the instruction's. */
  public beginText(): TextOpening {
    return new TextOpening(this.#store.push());
  }

  /** Ends the text collector `beginText` opened: its causes join the instruction's and are given for the output. */
  public endText(opening: TextOpening): TextCauses {
    return new TextCauses(this.#store.pop(openedText(opening)));
  }

  /** The output of event `sequence`, `text` its visible text, caused by its text's collector. */
  public output(sequence: number, text: string, causes: TextCauses): void {
    this.#store.output(sequence, text, causesOf(causes));
  }

  /**
   * A stage of the trace for an entry that stages its state (`say`, `declareSpeaker`), atomic as a say and a
   * speaker declaration are: what it records until `commitStage` goes with `rollbackStage`.
   */
  public beginStage(): TraceStage {
    return new TraceStage(this.#store.stage());
  }

  public commitStage(stage: TraceStage): void {
    this.#store.commit(stageOf(stage));
  }

  public rollbackStage(stage: TraceStage): void {
    this.#store.rollback(stageOf(stage));
  }

  /**
   * A read of one `property` of the state `value` names (a speaker's, a timer's, media's, a button's, a message's or
   * the camera's), or of all of it with `null`; nothing for another value.
   */
  public stateRead(value: NativeValue, property: string | null): void {
    const name = stateNameOf(value);
    if (name === null) return;
    const speaker = speakerIdentifier(value);
    this.#store.readState(name.key, property, speaker, previewCanonical(value), speaker !== null);
  }

  /**
   * A read of property `name` of `value`, before it is read: of a speaker, each property the
   * value comes from (`speakerPropertySources`); of a handle, the property; of another value, none.
   */
  public propertyRead(value: NativeValue, name: string, speakers: readonly NativeSpeaker[]): void {
    if (stateNameOf(value) === null) return;
    const speaker =
      typeof value === "object" && value !== null && "speakerId" in value
        ? speakers.find((each) => each.id === value.speakerId)
        : undefined;
    if (speaker === undefined) return this.stateRead(value, name);
    for (const source of speakerPropertySources((own) => speaker.properties.get(own), name))
      this.stateRead(value, source);
  }

  /**
   * A change at `span` of the state `value` names, with the causes collected so far: an assignment sets one property, a
   * timer's or media's method its timed properties, a button's removal all of it.
   */
  public stateWritten(
    value: NativeValue,
    property: string,
    assigned: NativeValue | null,
    span: PlanSourceLocation,
    part: StatePart,
  ): void {
    const name = stateNameOf(value);
    if (name === null) return;
    this.#store.writeState(
      part === "whole" || part === "timed" ? "mutation" : "assignment",
      name.key,
      part,
      `${name.owner}.${property}`,
      assigned === null ? null : previewCanonical(assigned),
      span,
    );
  }

  /**
   * A change of the state whose key `base` the caller resolved, where the statement holds no handle value (the camera
   * shown or hidden, audio stopped).
   */
  public stateChanged(
    kind: "assignment" | "mutation",
    base: string,
    part: StatePart,
    target: string,
    value: SerializableRuntimeValue,
    span?: PlanSourceLocation,
  ): void {
    this.#store.writeState(kind, base, part, target, value, span);
  }

  /** A read of state the host set (Debug mode, a player profile's field), which has no recorded origin. */
  public hostStateRead(base: string, target: string, value: NativeValue): void {
    this.#store.readState(base, null, target, previewCanonical(value), true);
  }

  /**
   * The player profile's field `name`, copied into the speaker `player` at `span`: the field's change, which depends
   * only on the profile's field (`copyPlayerProfile`, `entries/player-profile.ts`).
   */
  public profileFieldCopied(
    player: NativeValue,
    name: string,
    value: SerializableRuntimeValue,
    span: PlanSourceLocation,
  ): void {
    const previous = this.#store.push();
    this.#store.readState(
      stateKey("playerProfile", name),
      null,
      `playerProfile.${name}`,
      value,
      true,
    );
    this.stateWritten(player, name, fromCanonical(value), span, { property: name });
    this.#store.pop(previous);
  }

  /** The text of message `messageId` became `text` at `span`, by the update event `sequence`. */
  public messageWritten(
    messageId: number,
    text: string,
    span: PlanSourceLocation,
    sequence: number,
  ): void {
    this.#store.messageText(stateKey("message", messageId), messageId, text, span, sequence);
  }

  /** Message `messageId`, whose text was `text`, was removed at `span` by the event `sequence`. */
  public messageRemoved(
    messageId: number,
    text: string,
    span: PlanSourceLocation,
    sequence: number,
  ): void {
    this.#store.messageRemoved(stateKey("message", messageId), messageId, text, span, sequence);
  }

  /**
   * The media block whose frame was just installed sees its own `handle` as a local: its declaration, visited at the
   * block's entry instruction.
   */
  public blockHandle(
    handle: NativeValue,
    self: { readonly slot: number } | { readonly record: number; readonly name: string },
  ): void {
    const frame = this.chain[this.chain.length - 1]!;
    if (frame.kind !== "block") return this.#store.fail("A block's own handle reached no block.");
    this.#visit(this.build.plan.functions[frame.functionId - 1]!.entryInstruction);
    if ("slot" in self) {
      const kind = this.build.regionSlots(regionOf(frame))[self.slot];
      const scope = slotScopeNumber(this.build, frame, self.slot);
      if (kind?.kind !== "variable" || scope === null)
        return this.#store.fail("A block's own handle names no variable's slot.");
      this.#store.writeBinding("declaration", scope, kind.variable.name, previewCanonical(handle));
      return;
    }
    const record = frame.slots[self.record];
    if (!isScopeRecord(record)) return this.#store.fail("A block's own handle names no record.");
    this.#store.writeBinding(
      "declaration",
      recordScopeNumber(this.build, this.chain, record),
      self.name,
      previewCanonical(handle),
    );
  }

  /**
   * The speaker `name` was declared, its id `speakerId`: its state's declaration record, caused by its properties'
   * start values, which its global names too.
   */
  public speakerDeclared(name: string, speakerId: number): void {
    this.#store.alias(
      bindingKey(GLOBAL_SCOPE_ID, name),
      this.#store.write("declaration", stateKey("speaker", speakerId), name, {
        kind: "speakerReference",
        speakerId,
        identifier: name,
      }),
    );
  }

  /**
   * The callee of the call at `callInstruction` is installed, `values` its supplied arguments in parameter order: each
   * source argument's record, in source order, with the causes it parked.
   */
  public called(callInstruction: number, values: readonly NativeValue[]): void {
    const call = this.build.plan.instructions[callInstruction];
    if (call?.kind !== "callFunction")
      return this.#store.fail("A call was installed at no call of the plan.");
    if (this.#visited !== callInstruction)
      return this.#store.fail("A call was installed that its instruction's visit did not start.");
    if (this.#parked.length !== call.arguments.length)
      return this.#store.fail("A call was installed with another number of parked arguments.");
    const definition = this.build.plan.functions[call.functionId - 1]!;
    const parked = this.#parked.map((each) => each.parameter);
    // `values` holds the supplied arguments in parameter order: each parked parameter's position among them.
    const position = new Map(
      parked.toSorted((left, right) => left - right).map((parameter, at) => [parameter, at]),
    );
    // Each argument's parameter, as the plan binds it, is the one it was parked with.
    for (const [ordinal, argument] of call.arguments.entries())
      if (definition.parameters[parked[ordinal]!]?.name !== argument.parameterName)
        return this.#store.fail(`Argument ${ordinal} was parked for another parameter.`);
    const callee = traceCallNumber(this.chain);
    call.arguments.forEach((argument, ordinal) => {
      const { causes, parameter } = this.#parked[ordinal]!;
      this.#store.argument(
        callee,
        definition.name,
        argument.parameterName,
        previewCanonical(values[position.get(parameter)!]!),
        causes,
      );
    });
    this.#parked.length = 0;
  }

  /**
   * The callee returned `value` to the call at `callInstruction`, the caller running again: the call's destination
   * temporary takes it, caused by what the return read.
   */
  public returned(callInstruction: number, value: NativeValue): void {
    const call = this.build.plan.instructions[callInstruction];
    if (call?.kind !== "callFunction")
      return this.#store.fail("A return reached no call of the plan.");
    this.#store.writeTemporary(
      traceCallNumber(this.chain),
      call.destinationTemporary,
      previewCanonical(value),
      "return",
      Object.freeze({
        kind: "call",
        functionName: this.build.plan.functions[call.functionId - 1]!.name,
        parameter: null,
        defaulted: false,
      }),
    );
  }

  /** A `for` loop's source, as the trace records it: a dict's keys, or the value itself. */
  public loopSource(place: PlaceId, source: NativeValue): void {
    const loop = this.#loopStart(place);
    if (loop === null)
      return this.#store.fail(`A loop source named place ${place}, which starts no for loop.`);
    const recorded =
      source instanceof NativeDict && loop.valueVariable === undefined
        ? previewCanonical([...source.entries.keys()])
        : previewCanonical(source);
    this.#store.write(
      "loopSource",
      loopKey(traceCallNumber(this.chain), loop.loopId),
      loop.variable,
      recorded,
    );
  }

  #loopStart(place: PlaceId) {
    const index = this.build.places[place]?.instruction;
    const instruction = index === undefined ? undefined : this.build.plan.instructions[index];
    return instruction?.kind === "loopStart" && instruction.loopKind === "for" ? instruction : null;
  }

  /** The Stage image `value` shows now, `null` for none, caused by what the instruction read. */
  public image(value: SerializableRuntimeValue): void {
    this.#store.image(value);
  }

  /** The global `name` was declared or assigned `value`, the copy it holds, caused by what the instruction read. */
  public globalWritten(kind: "declaration" | "assignment", name: string, value: NativeValue): void {
    this.#store.writeBinding(kind, GLOBAL_SCOPE_ID, name, previewCanonical(value));
  }

  /** A save or delete of `key` that changed storage at once. */
  public storage(key: string, value: SerializableRuntimeValue): void {
    this.#store.storage(key, value);
  }

  /** A persistent write of `key`, recorded with its causes when the host acknowledges it (`storageSettled`). */
  public awaitStorage(actionId: number, key: string, value: SerializableRuntimeValue): void {
    this.#store.awaitStorage(actionId, key, value);
  }

  /**
   * The answer to the action awaited at `place`, settled with `result`, visited there: the trace records it as an input
   * of its await's destination temporary (`writeTemporary`); the settlement keeps the result for `rt.take`, and this
   * hook writes no frame. Returns the record's number, for a capture's catalog.
   */
  public answered(
    place: ResumePlace,
    result: SerializableRuntimeValue,
    detail: InputDetail,
  ): number | null {
    const owner = this.build.awaits.get(place);
    const destination = this.#awaitDestination(place);
    const frame = this.chain.findLastIndex((each) => each.place === place);
    if (owner === undefined || destination === null || frame === -1) {
      this.#store.fail(`An answer reached place ${place}, where no frame awaits a result.`);
      return null;
    }
    this.#visit(owner.instruction);
    return this.#store.writeTemporary(
      traceCallNumber(this.chain.slice(0, frame + 1)),
      destination,
      result,
      "input",
      detail,
    );
  }

  /** The destination temporary of the instruction awaited at `place`; `null` where it has none. */
  #awaitDestination(place: ResumePlace): number | null {
    const owner = this.build.awaits.get(place);
    const instruction =
      owner === undefined ? undefined : this.build.plan.instructions[owner.instruction];
    const destination =
      instruction !== undefined && "destinationTemporary" in instruction
        ? instruction.destinationTemporary
        : null;
    return typeof destination === "number" ? destination : null;
  }

  /** A captured photo `reference`, its input record `input`, added to the tagged photos (`cataloged`). */
  public photoCataloged(input: number | null, reference: string): void {
    this.#store.replace(input);
    // The catalog accumulates: a tag query may pick any photo taken so far.
    this.#store.writeState(
      "mutation",
      stateKey("photos"),
      "whole",
      "tagged photos",
      reference,
      null,
      true,
    );
  }

  /** The host's acknowledgement of the persistent write awaited at `place`: the write's record, once stored. */
  public storageAcknowledged(place: ResumePlace, actionId: number, stored: boolean): void {
    const owner = this.build.awaits.get(place);
    if (owner === undefined)
      return this.#store.fail(
        `A storage write was acknowledged at place ${place}, which is no await.`,
      );
    this.#visit(owner.instruction);
    this.#store.storageSettled(actionId, stored);
  }

  /** The host's edit of storage `key` to `value` (`null`: deleted), which no statement caused. */
  public storageEdited(key: string, value: SerializableRuntimeValue): void {
    this.#visit(null);
    this.#store.storage(key, value, true);
  }
  public draws(): DrawRecorder {
    return this.#store;
  }

  /** A handoff no hook takes (a scope opening's record that is none) fails the trace, never the play. */
  public fail(reason: string): void {
    this.#store.fail(reason);
  }

  #span(place: PlaceId): PlanSourceLocation {
    return tablePlace(this.build.places, place).span;
  }
}

/** The argument a value hook gives back, by its position: what generated code reads where it called the hook. */
const VALUE_ARGUMENT: Readonly<Record<string, number>> = {
  read: 2,
  branch: 1,
  methodReceiver: 2,
  temporary: 2,
  reference: 2,
};

/** What a hook or an adapter takes, and what it gives. */
type HookArgument = Parameters<GeneratedTrace[keyof GeneratedTrace]>[number];
type HookResult = ReturnType<GeneratedTrace[keyof GeneratedTrace]>;

/**
 * `trace` with each public method guarded, as generated code and the entries call it: a fault inside any hook or
 * adapter (a handoff no check names, a depth not open) fails the trace (`fail`), never the play, and a value hook then
 * gives its value back. Each method's guard is set on the instance once per operation.
 */
export function guardedTrace(
  trace: GeneratedTrace,
  fail: (reason: string) => void,
): GeneratedTrace {
  for (const name of Object.getOwnPropertyNames(GeneratedTrace.prototype)) {
    const method: unknown = Object.getOwnPropertyDescriptor(GeneratedTrace.prototype, name)?.value;
    if (name === "constructor" || typeof method !== "function") continue;
    const value = VALUE_ARGUMENT[name];
    // A fixed arity, the longest hook's (`loopValue`): an omitted optional argument stays `undefined`.
    const guarded = (
      a?: HookArgument,
      b?: HookArgument,
      c?: HookArgument,
      d?: HookArgument,
      e?: HookArgument,
      f?: HookArgument,
    ): HookResult => {
      try {
        if (!KEEPS_HANDOFF.has(name)) settleHandoff(trace);
        return method.call(trace, a, b, c, d, e, f);
      } catch (error) {
        fail(
          `The trace's ${name} failed: ${error instanceof Error ? error.message : String(error)}`,
        );
        // EVIDENCE: invariant: `VALUE_ARGUMENT` names the argument a value hook gives back, of the type it gives.
        return (value === undefined ? undefined : [a, b, c, d, e, f][value]) as HookResult;
      }
    };
    Object.defineProperty(trace, name, { value: guarded });
  }
  return trace;
}

/**
 * Walks `steps` from `start` over the session's own values, calling `visit` with each value and the step taken from
 * it: whether every step found a value. A speaker's step reads its own property (a
 * value it reads through others is text, which no step goes on from); the walk stops at a property of any other value
 * than an object or a speaker, which a path ends at or detaches from.
 */
function walkPath(
  start: NativeValue,
  steps: readonly PreparedReferenceStep[],
  speakers: readonly NativeSpeaker[],
  visit: (value: NativeValue, step: PreparedReferenceStep) => void,
): boolean {
  let current = start;
  for (const step of steps) {
    visit(current, step);
    let next: NativeValue | undefined;
    if (step.kind === "index") next = Array.isArray(current) ? current[step.index] : undefined;
    else if (step.kind === "key")
      next = current instanceof NativeDict ? current.entries.get(step.key) : undefined;
    else if (current instanceof NativeObject) next = current.properties.get(step.name);
    else if (isSpeakerReference(current)) {
      const id = current.speakerId;
      const speaker = speakers.find((each) => each.id === id);
      next =
        speaker === undefined
          ? undefined
          : speakerPropertyValue(
              (own) => speaker.properties.get(own),
              step.name,
              () => undefined,
            );
    }
    if (next === undefined) return false;
    current = next;
  }
  return true;
}
