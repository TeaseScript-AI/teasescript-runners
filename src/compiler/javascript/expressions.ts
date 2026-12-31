import type { ResumePlace } from "../../plan/instruction-places.js";
import { loweredOperand, planLabel } from "../../operand-labels.js";
import { pathStep } from "../../plan/expression-children.js";
import type { ExpressionPlan, InstructionPlan, PlanSourceLocation } from "../../plan/model.js";
import type { NameTarget } from "../../plan/names.js";
import { mayFindNothing } from "../../plan/tested-paths.js";
import { type ConstantPool, copyCode, entryCode, releaseCode } from "./entries.js";
import { type Step, STEPS } from "./expression-steps.js";
import type { PlaceId } from "./model.js";
import type { PathContext, ReferencePath } from "./reference-paths.js";
import { checkWithinBound } from "./structure-depth.js";
import { frameClose, frameOpen } from "./trace-hooks.js";

/**
 * How many of a function's expression slots may be JavaScript locals (`e0` …); the slots above them are the elements of
 * one local array `s`. The bound keeps the default `maxCallDepth` of 1,024 reachable by native recursion of generated
 * functions, since the stack a call takes grows with its locals.
 */
export const LOCAL_SLOTS = 64;

/**
 * What expression code reads from the instruction it stands in: the plan, its names, the constant pool and its places.
 */
export interface ExpressionContext {
  readonly plan: InstructionPlan;
  readonly instruction: number;
  /** What each name the instruction reads refers to (`planNames`). */
  readonly reads: ReadonlyMap<string, NameTarget>;
  /** Whether the region is an author function's, which a call can run before a top-level variable's `let`. */
  readonly inFunction: boolean;
  /**
   * The region's frame slots by what they hold, `variable:<id>`, `temporary:<id>` or `loop:<loopId>:<part>`: the
   * native local `r<j>`, or `f[j]` at or above `FRAME_LOCALS`, `j` the slot's index in `regionSlots`' list.
   */
  readonly frameSlots: ReadonlyMap<string, string>;
  /** The temporaries that hold a prepared message's speaker (`speakerTemporaries`), read as the contextual speaker. */
  readonly contextualTemporaries: ReadonlySet<number>;
  /** Each variable's index in `regionSlots`' list (`referencePath`). */
  readonly variableSlots: ReadonlyMap<number, number>;
  /** The await's resume place `R` of each handed-off temporary, which has no slot named, by the temporary (`handOff`). */
  readonly handoffs: ReadonlyMap<number, ResumePlace>;
  /** The temporaries that hold a prepared reference (`referencePath`'s `earlier`). */
  readonly handles: ReadonlyMap<number, unknown>;
  /** How many constructs the instruction stands in, which an expression's own blocks add to (`STRUCTURE_DEPTH`). */
  readonly depth: number;
  /** The expression's first slot; the slots below it hold an earlier operand of the instruction. */
  readonly from?: number;
  /**
   * Whether the root, a `+` whose right side the caller has decided changes no value its left holds, leaves its
   * `rt.binary` call to the caller (`ExpressionCode.join`), its left the value read, never a copy.
   */
  readonly join?: boolean;
  /** Whether the root is a default's probe, a `load` or call whose entry gives `[value, owed]` (`DefaultPair`). */
  readonly probe?: boolean;
  /** The tested path the root stands on, for a prepared path's key (`referenceCode`). */
  readonly tested?: TestExit;
  /** A label for one block of the function, new at each call. */
  label(): string;
  /** `K[n]` for a JSON-safe constant. */
  readonly constant: ConstantPool;
  /** The place of `span` in the instruction. */
  place(span: PlanSourceLocation): PlaceId;
  /** Whether the code is the debug form's, whose reads tell the value trace. */
  readonly traced?: boolean;
  /** The counted form's: the statement that tells its meter the value `code` that `expression` left. */
  readonly told?: (expression: ExpressionPlan, code: string) => string;
}

/**
 * The code of an expression: `statements` evaluate it in the plan's evaluation order (`README.md`), and
 * `value` holds its value afterwards, a literal or a slot; under `join`, the caller writes `value` with the join's call
 * where its entry returns `false`. `slots` is how many slots the statements use.
 */
export interface ExpressionCode {
  readonly statements: readonly string[];
  readonly value: string;
  /** Whether `value` is a literal written inline, not a slot. */
  readonly literal: boolean;
  readonly slots: number;
  /** Under `join`, the root's operands and its `rt.binary` call, which `statements` do not write into `value`. */
  readonly join?: BinaryJoin;
}

/**
 * A root `+`'s operands, as written, the call that joins them, and the debug form's close of its frame, which the
 * caller writes after the call: an append entry declines a traced join, so the frame holds the real `rt.binary`.
 */
interface BinaryJoin {
  readonly left: string;
  readonly right: string;
  readonly call: string;
  readonly close: readonly string[];
}

/** How the code of a tested path (`src/plan/tested-paths.ts`) leaves it: its block, and what is ended first. */
export interface TestExit {
  readonly label: string;
  readonly ending: readonly string[];
}

/** An expression being written: the slot its value goes to, how far its code is, and the slots it holds. */
export interface Frame {
  readonly expression: ExpressionPlan;
  readonly at: number;
  stage: number;
  /** The slots from `at` on that hold operands this expression still reads. */
  held: number;
  /** Operands already written: the object of an index read, the left side of a binary operation. */
  operand: string;
  /** The next child to write: an element, a property, a dict entry, a template part. */
  next: number;
  /** A list's, set's or object's element values, or a call's arguments evaluated before it, once read. */
  elements?: readonly ExpressionPlan[];
  /** For a call: which of `elements` go through `rt.copy` (the copy rule, `callStep`). */
  copies?: readonly boolean[];
  /**
   * For `and`, `or` and `otherwise`: the block that ends when the chain's value is decided. A chain of one operator
   * shares its outermost operation's block, so a long chain is one block, not one per operation. A checked `otherwise`
   * has its own, and a fallback of it that is an operation of the same operator opens another, so no way out of the
   * fallback passes its check.
   */
  block?: string;
  /** Whether this operation opened `block`, and so closes it. */
  opens?: boolean;
  /** The counted form's statement that tells this expression's value, once written. */
  told?: string | undefined;
  /**
   * For a call, the path of a receiver generated code selects; for an index read as a path, its path; and the slot of
   * its handle (`selectReceiver`).
   */
  path?: ReferencePath;
  handle?: string;
  /** The tested path this expression stands on, or that it is. */
  tested?: TestExit;
  /** Whether `handle` holds a reference now, which leaving the path releases. */
  holdsReference?: boolean;
  /** For a call: whether its receiver is read after its arguments (`callStep`). */
  late?: boolean;
  /** A template's placeholder, whose frame `rt.textPart` settles, not the walk. */
  settled?: boolean;
}

/**
 * How many of a region's frame slots are native locals (`r<j>`, `j` below it); slot `j` at or above it is `f[j]`, an
 * element of the region function's array `f` (the fault-frame ruling's place of a promoted slot), at its own index. The
 * compiler coordinator's development bound of 2026-11-16, not a language limit: no plan is refused by it and no run
 * differs. Every native local is part of the function's frame on every call, and Node 26 overflows its stack entering a
 * function of 140,000 locals whatever its body, while 70,000 run; 1,024 is about 8 KB of frame, far below that.
 */
export const FRAME_LOCALS = 1024;

/**
 * The most native bindings any function the stage emits declares (the README's "Native bindings"): a region's function
 * has `fr`, `a`, `f`, `V`, its catch's `e`, `p` where it dispatches, at most `FRAME_LOCALS` frame slots `r<j>`, and at
 * most `LOCAL_SLOTS` expression slots `e<n>` and `s`; a `say`'s callback has fewer; `program(rt)` has `rt`.
 */
export const NATIVE_BINDINGS = FRAME_LOCALS + LOCAL_SLOTS + 7;

/**
 * long-comment -- how the walk keeps the generator and a JavaScript parser from recursing on an expression's depth is this function's own
 * The closed set of expressions the stage admits: literals, regexes, durations, unary and binary operators
 * (`in` only with a range on its right; an `otherwise` with or without a fallback check), templates, lists, objects,
 * sets, dicts, property and index reads, units, angle units, ranges, type tests, temporaries, names of the region's
 * file's top-level variables, of locals and of globals, calls of built-in and host functions (`callStep`) and of
 * methods, reads of the player's profile, storage loads without a default or with an expression default, and tag
 * queries. Any other kind or form is refused by its name.
 *
 * The plan is walked with an explicit stack: each operation is one statement that assigns a slot from a call whose
 * arguments are literals and slots, so the generator does not recurse on the expression's depth. A chain of one of
 * `and`, `or` and `otherwise` is one labelled block, left when decided; each change of operator inside it opens one
 * more nested block, and so do a checked `otherwise` and a fallback of it that is itself an `and`, `or` or `otherwise`;
 * each counts toward `STRUCTURE_DEPTH`, so a JavaScript parser recurses only that far. Each operand is written
 * to the next free slot, which its parent then reads. What each kind writes is its step (`expression-steps.ts`).
 */
export function expressionCode(root: ExpressionPlan, context: ExpressionContext): ExpressionCode {
  return new ExpressionWalk(root, context).run();
}

/** The walk of one expression: its stack of frames, and what a kind's step reads and writes at the current frame. */
export class ExpressionWalk {
  public readonly statements: string[] = [];
  public readonly labels: OperandLabels;
  public readonly instruction: number;
  public readonly reads: ReadonlyMap<string, NameTarget>;
  public readonly inFunction: boolean;
  public readonly frameSlots: ReadonlyMap<string, string>;
  public readonly contextualTemporaries: ReadonlySet<number>;
  public readonly handoffs: ReadonlyMap<number, ResumePlace>;
  public readonly traced: boolean;
  /** The place of the method call whose receiver the next name read reads, which hands its receipt there. */
  public receiverOf: PlaceId | null = null;
  /** The current frame's slot. */
  public target = "";
  /** The value of the expression written last, which its parent reads next, and whether it is in a slot. */
  public written = "";
  public inSlot = false;
  /** The root `+`'s operands and call, where the context leaves it to the caller. */
  public join: BinaryJoin | undefined;
  readonly #context: ExpressionContext;
  readonly #stack: Frame[];
  /** The expressions whose next occurrence the walk writes is copied there unless a literal (`capture`), once each. */
  readonly #captured = new Set<ExpressionPlan>();
  #frame: Frame;
  #slots = 0;
  /** The expression's blocks open now. */
  #blocks = 0;

  public constructor(root: ExpressionPlan, context: ExpressionContext) {
    this.#context = context;
    this.instruction = context.instruction;
    this.reads = context.reads;
    this.inFunction = context.inFunction;
    this.frameSlots = context.frameSlots;
    this.contextualTemporaries = context.contextualTemporaries;
    this.handoffs = context.handoffs;
    this.traced = context.traced === true;
    this.labels = new OperandLabels(context.plan);
    this.#frame = frameOf(root, context.from ?? 0);
    if (context.tested !== undefined && mayFindNothing(root)) this.#frame.tested = context.tested;
    this.#stack = [this.#frame];
  }

  public run(): ExpressionCode {
    while (this.#stack.length > 0) {
      const frame = this.#stack.at(-1)!;
      this.#frame = frame;
      this.target = slotName(frame.at);
      const stage = frame.stage++;
      const { expression } = frame;
      // The debug form opens each evaluated frame before its first child (#3027), but a literal's,
      // which holds nothing, unless it is a placeholder, which `rt.textPart` names.
      if (stage === 0 && this.traced && (expression.kind !== "literal" || frame.settled === true))
        this.statements.push(
          frameOpen(
            { of: "expression", kind: expression.kind, variant: "frame" },
            this.#stack.length,
            this.P(),
          ),
        );
      // EVIDENCE: `STEPS` maps each kind to the step of that kind, so this step takes `expression`.
      const step = STEPS[expression.kind] as Step<ExpressionPlan["kind"]>;
      step(this, expression, frame, stage);
    }
    // A deferred join's call reads both its operands after the statements.
    checkSlotWrites(
      this.statements,
      this.join?.call ?? (this.inSlot ? this.written : null),
      this.instruction,
      this.#context.tested?.label ?? null,
    );
    return {
      statements: this.statements,
      value: this.written,
      literal: !this.inSlot,
      slots: this.#slots,
      ...(this.join === undefined ? {} : { join: this.join }),
    };
  }

  /** Whether the current frame is the root's and the context leaves a root `+`'s call to the caller. */
  public get joinsAtRoot(): boolean {
    return (
      this.#context.join === true &&
      this.#stack.length === 1 &&
      this.#frame.expression.cellCheck === undefined
    );
  }

  public get probesAtRoot(): boolean {
    return this.#context.probe === true && this.#stack.length === 1;
  }

  /** The constant pool, `K[n]` for a JSON-safe constant. */
  public get pool(): ConstantPool {
    return this.#context.constant;
  }

  /** The place of `span`, by default the current expression's. */
  public P(span: PlanSourceLocation = this.#frame.expression.span): PlaceId {
    return this.#context.place(span);
  }

  /** Slot `index`, counted as used. */
  public slot(index: number): string {
    this.#slots = Math.max(this.#slots, index + 1);
    return slotName(index);
  }

  /** What a receiver's path reads here (`referencePath`). */
  public pathContext(): PathContext {
    const context = this.#context;
    return {
      plan: context.plan,
      reads: context.reads,
      frameSlots: context.frameSlots,
      variableSlots: context.variableSlots,
      labels: this.labels,
      pool: context.constant,
      traced: this.traced,
      place: (span) => context.place(span),
      earlier: (id) => {
        const handle = context.handles.get(id);
        const slot = context.frameSlots.get(`temporary:${id}`);
        return handle === undefined || slot === undefined ? null : { slot };
      },
    };
  }

  /** An operand's facts, `label` as the entry's message names it: by `operandLabel` unless the entry says otherwise. */
  public operand(
    expression: ExpressionPlan,
    label: string | null = this.labels.label(expression),
  ): OperandFacts {
    return {
      place: this.#context.place(expression.span),
      label,
      name: this.labels.name(expression),
      literal: loweredOperand(this.#context.plan, expression).kind === "literal",
    };
  }

  /**
   * Writes `next` into the first slot the current expression does not hold; `block`, for an operation of a chain that
   * shares its parent's block.
   */
  public child(next: ExpressionPlan, block?: string): void {
    const frame = frameOf(next, this.#frame.at + this.#frame.held);
    if (block !== undefined) frame.block = block;
    if (this.#frame.tested !== undefined && mayFindNothing(next)) frame.tested = this.#frame.tested;
    this.#stack.push(frame);
  }

  /** Opens the block of the current expression, a tested path, and gives its label; the caller closes it. */
  public openTest(): string {
    const label = this.#context.label();
    this.#frame.tested = { label, ending: [] };
    return label;
  }

  /** After a read into `slot` whose constant is `TESTED` on a tested path: the way out of the path where nothing is. */
  public leavesWhereNothing(slot: string): void {
    const leave = this.leaveTest(`${slot} === undefined`);
    if (leave !== null) this.statements.push(leave);
  }

  /**
   * The statement that, where `nothing` holds, leaves the tested path the current expression stands on, the references
   * it holds released; `null` off a tested path.
   */
  public leaveTest(nothing: string): string | null {
    const { tested } = this.#frame;
    if (tested === undefined) return null;
    const ending = this.#stack.flatMap((frame) =>
      frame.tested === tested && frame.holdsReference === true
        ? [`${releaseCode(frame.handle!)};`]
        : [],
    );
    return leaveCode(nothing, { label: tested.label, ending: [...ending, ...tested.ending] });
  }

  /** Opens a block of the expression, a new label, at a level the compile keeps within `STRUCTURE_DEPTH`. */
  public openBlock(): string {
    this.#blocks += 1;
    checkWithinBound(this.#context.depth + this.#blocks, this.instruction);
    return this.#context.label();
  }

  /** Closes the block `openBlock` opened last. */
  public closeBlock(): void {
    this.#blocks -= 1;
  }

  /** The current expression's value is `value`, a literal, or its slot, which is then counted as used. */
  public finish(value: string | null): void {
    this.inSlot = value === null;
    this.written = value ?? this.slot(this.#frame.at);
    this.#captureWritten();
    // Not told are a literal, written inline; a deferred join, whose value its caller's entry makes; and a default's
    // probe, which is a pair.
    const deferred = this.join !== undefined && this.#stack.length === 1;
    if (this.inSlot && !deferred && !this.probesAtRoot) this.#tell(this.written);
    this.#close();
    this.#stack.pop();
  }

  /**
   * Leaves the block of the current `and`, `or` or `otherwise` where its left operand `decided`, whose value it then has.
   * The operation that opened the block is told at its end. One within it that shares the block is told here, and not
   * those between: they have the same value, and may have every kind that this one may but `null`, which leaves no
   * `otherwise` early. `decided` is a test of the operand's slot without an effect, since the counted form runs it twice.
   */
  public leave(decided: string): void {
    const { block, opens } = this.#frame;
    if (opens !== true) this.#tell(this.target, `if (${decided}) `);
    this.statements.push(`if (${decided}) break ${block!};`);
  }

  /** The counted form tells its meter that the current expression's value is `value`, `when` that holds. */
  #tell(value: string, when = ""): void {
    const frame = this.#frame;
    frame.told ??= this.#context.told?.(frame.expression, value);
    if (frame.told !== undefined) this.statements.push(`${when}${frame.told}`);
  }

  /** Writes a template's placeholder `next`, whose frame `rt.textPart` settles. */
  public placeholder(next: ExpressionPlan): void {
    this.child(next);
    this.#stack.at(-1)!.settled = true;
  }

  /**
   * The debug form closes a finished frame into its parent, unless an entry settles it; a deferred join's root frame
   * closes after the caller's call (`BinaryJoin.close`).
   */
  #close(): void {
    if (!this.traced || this.#frame.settled === true || this.#frame.expression.kind === "literal")
      return;
    const site = { of: "expression", kind: this.#frame.expression.kind, variant: "frame" } as const;
    const close = frameClose(site, this.#stack.length);
    if (this.join !== undefined && this.#stack.length === 1)
      this.join = { ...this.join, close: [close] };
    else this.statements.push(close);
  }

  /** The next occurrence of `expression` the walk writes goes through `rt.copy` in its slot, unless it is a literal. */
  public capture(expression: ExpressionPlan): void {
    this.#captured.add(expression);
  }

  /** The last of the property and index reads that lead on from the current expression, or `null` without any. */
  public partRead(): ExpressionPlan | null {
    let last: ExpressionPlan | null = null;
    for (let at = this.#stack.length - 2; at >= 0; at -= 1) {
      const { expression } = this.#stack[at]!;
      if (pathStep(expression)?.object !== (last ?? this.#frame.expression)) break;
      last = expression;
    }
    return last;
  }

  #captureWritten(): void {
    const check = this.#frame.expression.cellCheck;
    if (check !== undefined)
      this.statements.push(`${entryCode(this.pool, "typeCheck", check, this.P(), this.written)};`);
    // A plan may hold one expression object at more than one place: the mark is the occurrence written next only.
    if (!this.#captured.delete(this.#frame.expression) || !this.inSlot) return;
    this.statements.push(`${this.written} = ${copyCode(this.written)};`);
  }

  /** Holds the value just written while the next operand is written, unless it is a literal. */
  public hold(): string {
    if (this.inSlot) this.#frame.held += 1;
    return this.written;
  }
}

/** The statement that leaves a test by `exit` where `nothing` holds. */
export function leaveCode(nothing: string, { label, ending }: TestExit): string {
  return ending.length === 0
    ? `if (${nothing}) break ${label};`
    : `if (${nothing}) { ${ending.join(" ")} break ${label}; }`;
}

/**
 * The declarations of a function's `slots` expression slots, once at its top: the locals, then the array of the
 * others.
 */
export function slotDeclarations(slots: number): string[] {
  const locals = Math.min(slots, LOCAL_SLOTS);
  const declarations: string[] = [];
  if (locals > 0)
    declarations.push(
      `let ${Array.from({ length: locals }, (_, index) => `e${index}`).join(", ")};`,
    );
  if (slots > LOCAL_SLOTS) declarations.push("const s = [];");
  return declarations;
}

/** An expression slot in code: `e<n>`, or an element of `s`. */
const SLOT = /\b(?:e\d+|s\[\d+\])/gu;
/** A JSON string literal, whose text is no code. */
const STRING = /"(?:[^"\\]|\\.)*"/gu;

/**
 * Throws unless every slot `statements` read, and `value` at their end, is written before on every way there. A block is
 * left at its end or by `if (…) break B<n>;` out of the innermost one; its slots written after its first way out are
 * dropped at its end. A form this does not know is refused. `outer` is the block that a tested path's key leaves whole
 * (`TestExit`): nothing after such a way out reads a slot of the statements.
 */
export function checkSlotWrites(
  statements: readonly string[],
  value: string | null,
  instruction: number,
  outer: string | null = null,
): void {
  // The slots written on every way here, and the order they were written in.
  const written = new Set<string>();
  const order: string[] = [];
  // Each open block's label, and how many slots of `order` were written before its first way out, if it has one.
  const blocks: { readonly label: string; exit: number | null }[] = [];
  const read = (code: string): void => {
    for (const [slot] of code.matchAll(SLOT))
      if (!written.has(slot))
        throw new Error(
          `Instruction ${instruction}'s code reads expression slot ${slot} before it writes it.`,
        );
  };
  for (const statement of statements) {
    const line = statement.replace(STRING, '""').trim();
    const opened = /^(B\d+): \{$/u.exec(line);
    if (opened !== null) {
      blocks.push({ label: opened[1]!, exit: null });
      continue;
    }
    if (line === "}") {
      const block = blocks.pop();
      if (block === undefined)
        throw new Error(`Instruction ${instruction}'s code closes a block it never opened.`);
      const kept = block.exit ?? order.length;
      while (order.length > kept) written.delete(order.pop()!);
      continue;
    }
    const broken = /^if \((.*)\) (?:\{ (.*) )?break (B\d+);(?: \})?$/u.exec(line);
    if (broken !== null) {
      read(`${broken[1]!} ${broken[2] ?? ""}`);
      const block = blocks.at(-1);
      if (block === undefined && broken[3] === outer) continue;
      if (block?.label !== broken[3])
        throw new Error(
          `Instruction ${instruction}'s code leaves a block that is not its innermost.`,
        );
      block!.exit ??= order.length;
      continue;
    }
    const assigned = /^(e\d+|s\[\d+\]) = (.*);$/u.exec(line);
    if (assigned !== null) {
      read(assigned[2]!);
      const slot = assigned[1]!;
      if (!written.has(slot)) {
        written.add(slot);
        order.push(slot);
      }
      continue;
    }
    read(line);
  }
  if (blocks.length > 0) throw new Error(`Instruction ${instruction}'s code leaves a block open.`);
  if (value !== null) read(value.replace(STRING, '""'));
}

function frameOf(expression: ExpressionPlan, at: number): Frame {
  return { expression, at, stage: 0, held: 0, operand: "", next: 0 };
}

/**
 * What the runtime's messages say about an operand, from the plan: its place; `label`, as the entry's message names the
 * operand (`operandLabel` for arithmetic, comparisons, signs, ranges and units; the condition rule for `not`; `planLabel`
 * for receivers, dict keys and template parts; the written-index rule for an index, whose `name` names a dict's key);
 * `name` as `planLabel` gives it; and whether the operand as the lowering wrote it is a literal (`loweredOperand`).
 */
interface OperandFacts {
  readonly place: PlaceId;
  readonly label: string | null;
  readonly name: string | null;
  readonly literal: boolean;
}

/**
 * `operandLabel` and `planLabel` (`src/operand-labels.ts`) of a plan's operands, without walking a property chain once
 * for each property in it, which made a deep chain's labels quadratic: a property's path is its object's,
 * extended, kept once per node. The test of the family holds both to the shared rules.
 */
export class OperandLabels {
  readonly #plan: InstructionPlan;
  /** For each property node met: the variable path it spells, or `null`. */
  readonly #paths = new Map<ExpressionPlan, string | null>();

  public constructor(plan: InstructionPlan) {
    this.#plan = plan;
  }

  /** `operandLabel(expression, plan)`. */
  public label(expression: ExpressionPlan): string | null {
    const current = loweredOperand(this.#plan, expression);
    if (current.kind === "literal")
      return typeof current.value === "number" ? String(current.value) : null;
    return this.name(current);
  }

  /** How a condition or a logical operand names `expression` (`notBoolean`): a lowered literal has no label. */
  public condition(expression: ExpressionPlan): string | null {
    return loweredOperand(this.#plan, expression).kind === "literal" ? null : this.name(expression);
  }

  /** How a message names a list index: a number literal as written, another literal by none. */
  public writtenIndex(expression: ExpressionPlan): string | null {
    const index = loweredOperand(this.#plan, expression);
    if (index.kind === "literal")
      return typeof index.value === "number" ? String(index.value) : null;
    return this.name(index);
  }

  /** `planLabel(expression, plan)`. */
  public name(expression: ExpressionPlan): string | null {
    const lowered = loweredOperand(this.#plan, expression);
    // A text literal: its quoted text.
    if (lowered.kind === "literal") return planLabel(lowered, this.#plan);
    return this.#path(lowered);
  }

  /** The variable path `expression` spells through properties, as `planLabel` reads it, or `null`. */
  #path(expression: ExpressionPlan): string | null {
    const above: Extract<ExpressionPlan, { kind: "property" }>[] = [];
    let current = expression;
    while (current.kind === "property" && !this.#paths.has(current)) {
      above.push(current);
      current = current.object;
    }
    let path = this.#paths.has(current)
      ? this.#paths.get(current)!
      : current.kind === "identifier"
        ? current.name
        : null;
    for (let index = above.length - 1; index >= 0; index -= 1) {
      const node = above[index]!;
      path = path === null ? null : `${path}.${node.name}`;
      this.#paths.set(node, path);
    }
    return path;
  }
}

/** Expression slot `index` in code: `e<n>`, or an element of `s` from `LOCAL_SLOTS` on. */
export function slotName(index: number): string {
  return index < LOCAL_SLOTS ? `e${index}` : `s[${index - LOCAL_SLOTS}]`;
}
