import type {
  BinaryExpression,
  Block,
  CallExpression,
  Expression,
  FileTarget,
  ForStatement,
  FunctionDeclaration,
  Program,
  RepeatStatement,
  Statement,
  SwitchCase,
  WhileStatement,
} from "../../../ast.js";
import type { SourceSpan } from "../../../source.js";
import type { SourceSite, SpeakerPath } from "../../graph.js";
import type { ConditionShape } from "../../narrowing-shapes.js";

export type FlowNodeKind =
  | "program-entry"
  | "program-end"
  | "startup-entry"
  | "startup-exit"
  | "file-entry"
  | "file-exit"
  | "function-entry"
  | "function-exit"
  /** Where a function's body ends without `return`, or a bare `return` leaves it: a result of `null`. */
  | "function-void"
  | "handler-entry"
  | "handler-exit"
  /** The binding of a parameter, after its default if it has one. */
  | "parameter"
  /** The value of an expression, after its parts. */
  | "expression"
  /** A call's arguments are evaluated: the callee is entered from here. */
  | "call-in"
  /** After a call whose `default:` runs only when it is used: the call's value, with or without the default. */
  | "default-accepted"
  /** A `load` with a default has read its key; the default may run. */
  | "default-probe"
  /** The receiver and index of an assignment through a member or element are evaluated, before its value. */
  | "target-prepared"
  /** A statement's effect, after its expressions. */
  | "statement"
  /** After a `call` of a file returns. */
  | "call-out"
  | "branch"
  | "join"
  | "loop-head"
  /** A loop body's entry; for a `for` loop also the binding of its variables. */
  | "loop-body"
  | "loop-exit";

export interface FlowNode {
  readonly id: number;
  readonly kind: FlowNodeKind;
  /** The index of its region in {@link FlowGraph.regions}. */
  readonly region: number;
  readonly file: number;
  readonly span: SourceSpan | null;
  /** The heads of the loops around it in its function, file or block, outermost first. */
  readonly loops: readonly FlowNode[];
  /**
   * No way over live edges leads to it from the session's start: the checker's own reach, which also ends at a call no
   * callee returns from and leaves out a default every call supplies. Whether code may run is `mayRun`.
   */
  readonly dead: boolean;
  /** Whether it may run by ADR 0021 rule 1.11's list (`decideMayRun`, `flow-graph/may-run.ts`). */
  readonly mayRun: boolean;
  /** The expression of an `expression` node. */
  readonly expression?: Expression;
  /** The statement of a `statement` node. */
  readonly statement?: Statement;
  /**
   * The statement node whose expressions include this node. The head of an `if`, a `switch` or a loop (a condition, a
   * `repeat`'s count, a `for`'s collection) has no enclosing statement node.
   */
  readonly enclosing?: FlowNode;
  /** For an assignment through a member or element: the node where its receiver and index are evaluated. */
  readonly prepared?: FlowNode;
  /** For a label: the node it follows in the text, or `null` after code that does not go on. */
  readonly fallthrough?: FlowNode | null;
}

declare const naming: unique symbol;
/**
 * A node a reader may look a path or its text up from, which can hold no expression, or none that is a path. When the
 * value is read is another question (`FlowGraph.usedAt`), whose answer is a plain `FlowNode`: the type check refuses
 * that moment here.
 */
export type NamingNode = FlowNode & { readonly [naming]: true };

interface RegionBase {
  readonly id: number;
  readonly file: number;
  readonly entry: FlowNode;
  readonly exit: FlowNode;
  /** The region it stands in: a function's file, a block's creator; `null` for a file and the startup region. */
  readonly parent: number | null;
}

/** The session-start values of the globals and speakers, in the order a session sets them up (ADR 0022 §6). */
export interface StartupRegion extends RegionBase {
  readonly kind: "startup";
}

export interface FileRegion extends RegionBase {
  readonly kind: "file";
  readonly path: string;
  /** The file's top-level statements. */
  readonly statements: readonly Statement[];
}

export interface FunctionRegion extends RegionBase {
  readonly kind: "function";
  readonly declaration: FunctionDeclaration;
  readonly void: FlowNode;
  /** The binding node of each parameter, by name. */
  readonly parameters: ReadonlyMap<string, FlowNode>;
}

/** A timer, media, or permanent button block, which runs later, at a wait or interaction. */
export interface HandlerRegion extends RegionBase {
  readonly kind: "handler";
  readonly block: Block;
  /** The node of the statement or expression that registers it. */
  readonly creation: FlowNode;
  readonly handler: "timer" | "media" | "button";
}

export type FlowRegion = StartupRegion | FileRegion | FunctionRegion | HandlerRegion;

/** A function or a file: what a call enters and an activation runs. */
export type Callable = FileRegion | FunctionRegion;

/**
 * A call: a call of a function, or a `call` of a file. A `call` of a glob or of a computed target is one site that
 * may enter every candidate file.
 */
export interface CallSite {
  readonly kind: "function" | "file";
  /** The node that enters the callees: the call's `call-in` node, or the `call` statement's node. */
  readonly callIn: FlowNode;
  /** Where the caller goes on once the callee returns: the end of the summary edge from {@link callIn}. */
  readonly callOut: FlowNode;
  readonly callees: readonly Callable[];
  /** The region the call stands in. */
  readonly caller: number;
  /** The call of a function site. */
  readonly call: CallExpression | null;
}

/** A `goto`: the label or the file entries it may continue at. */
export interface Jump {
  readonly kind: "label" | "file";
  readonly node: FlowNode;
  readonly targets: readonly FlowNode[];
  /** The files it continues in: the label's own file, or the files it may start. */
  readonly files: readonly FileRegion[];
}

/**
 * One resolved call or `goto` and the callables it can enter, its own included. For a `goto` to a label, `into` is the
 * label's file and `jump.targets` the nodes it goes on at. Whether it can run is its node's to say (`mayRun`, `dead`),
 * so each reader names its filter.
 */
export interface Entrance {
  readonly kind: "call" | "file" | "label";
  readonly node: FlowNode;
  /** The callable whose code, or whose block's code, the node stands in; `null` in the startup. */
  readonly from: Callable | null;
  readonly inBlock: boolean;
  readonly into: readonly Callable[];
  /** The `goto`, `null` for a call. */
  readonly jump: Jump | null;
}

/** A test of a value against `null` or a type, as the source writes it. */
export type ConditionTest = Extract<ConditionShape, { readonly kind: "null" | "type" }>;

/** An operand that needs a kind: a `repeat` or a play's count, a list index or a dict key, by where it stands. */
export interface OperandUse {
  readonly file: number;
  /** The `repeat` statement, a play's count, the index expression or assignment target, the dict key, a range's bound. */
  readonly span: SourceSpan;
  /** The operand without its parentheses. */
  readonly operand: Expression;
  /** A range bound's use where it is no `for` loop's, `randomInteger`'s; a count's that is no `repeat`'s, a play's. */
  readonly subject?: "randomInteger" | "play";
}

/** A condition or `switch` subject that chooses among branches, which it guards. */
export interface GuardUse extends OperandUse {
  /**
   * The condition or the subject whole, as the view writes it: its tests are read from its source
   * (`IdentityView.sourceOf`), where an identity call is a call, never from `operand` (r4-520).
   */
  readonly condition: Expression;
  /** The entries of the branches it chooses among, the way past them included. */
  readonly branches: readonly FlowNode[];
  /** A `switch`'s cases, whose walk (`switchForms`) gives the branches it guards. */
  readonly cases?: readonly SwitchCase[];
  /**
   * A `while`'s use: its second branch, the way out past a false condition, is no guarded region (`GuardIndex`), since
   * a compound condition's falsity may prove nothing of a key it tests; it marks no read guarded.
   */
  readonly falseExit?: true;
}

/** A `while`, `repeat` or `for` loop. */
export interface FlowLoop {
  readonly statement: WhileStatement | RepeatStatement | ForStatement;
  /** Where a round ends: the body runs again from it, or the loop is left. */
  readonly head: FlowNode;
  /** The body's entry, which binds a `for` loop's variables. */
  readonly body: FlowNode;
  readonly exit: FlowNode;
}

/** A file of the project, with the files that each of its glob targets may pick, as the name pass resolved them. */
export interface FlowGraphFile {
  readonly path: string;
  readonly program: Program;
  /** The name pass's picks (`semantic.ts`): the matching files that run something, for each glob target. */
  readonly picks: ReadonlyMap<FileTarget, readonly string[]>;
}

export interface FlowGraph {
  readonly files: readonly FlowGraphFile[];
  readonly nodes: readonly FlowNode[];
  /** The `join` nodes, in the order made. */
  readonly joins: readonly FlowNode[];
  readonly regions: readonly FlowRegion[];
  readonly sites: readonly CallSite[];
  readonly jumps: readonly Jump[];
  /** Who can enter whom: every call, then every `goto`, once. */
  readonly entrances: readonly Entrance[];
  readonly program: { readonly entry: FlowNode; readonly end: FlowNode };
  readonly startup: StartupRegion;
  readonly callables: readonly Callable[];
  readonly countUses: readonly OperandUse[];
  /** The bounds of each range a `for` loop goes through as written (V30 §6: whole numbers). */
  readonly rangeUses: readonly OperandUse[];
  readonly indexUses: readonly OperandUse[];
  readonly keyUses: readonly OperandUse[];
  readonly conditionUses: readonly GuardUse[];
  readonly switchUses: readonly GuardUse[];
  readonly loops: readonly FlowLoop[];
  /** The heads of the loops that a `break` (its own loop) or a `goto` (every loop around it) may leave. */
  readonly leftBy: ReadonlySet<FlowNode>;
  /** Each operand that literals skip, by the node of its value, which has no way on: the node it would have gone into. */
  readonly skippedInto: ReadonlyMap<FlowNode, FlowNode>;
  /** Every `and` and `or`, whose right operand runs after its left, in evaluation order of their left operands. */
  readonly logicals: readonly { readonly file: number; readonly expression: BinaryExpression }[];
  /** The callables in a cycle of calls. */
  readonly recursive: ReadonlySet<Callable>;
  /** The callables that a block may run, through calls, file transfers and jumps. */
  readonly blockCalled: ReadonlySet<Callable>;
  /** The nodes after a label that a `goto` in a block may reach. */
  readonly blockReached: ReadonlySet<FlowNode>;
  /** The files that hold a label. */
  readonly labelled: ReadonlySet<FileRegion>;
  /**
   * Where a region's own live code may end the running file, whose caller goes on from there (V30 §30): a file's exit,
   * an `end` in a function, or in a block, which ends whichever file runs when the block does.
   */
  endingsOf(region: FlowRegion): readonly FlowNode[];
  /**
   * The test an expression node decides, `null` where it is none. What it proves holds from this node on, of what the
   * node saw: never from the end of the condition it is a part of.
   */
  testAt(node: FlowNode): ConditionTest | null;
  /**
   * The value of the condition that ends at `from` on every run that goes on to `to`: at an `and`'s and `or`'s left
   * operand, an `if` and a `while`; `null` for any other edge. Of a dead edge it says nothing.
   */
  outcomeOf(from: FlowNode, to: FlowNode): boolean | null;
  isDeadEdge(from: FlowNode, to: FlowNode): boolean;
  /** The nodes an edge leads to from `node`. */
  successors(node: FlowNode): readonly FlowNode[];
  /** The nodes an edge leads from to `node`. */
  predecessors(node: FlowNode): readonly FlowNode[];
  /** The call sites that may enter a region. */
  sitesOf(region: FlowRegion): readonly CallSite[];
  /**
   * The node whose state a node reads: for a node of a typed parse's or load's default, the node
   * of its call before the default runs (the call-site snapshot); else the node itself.
   */
  snapshotOf(node: FlowNode): FlowNode;
  /** Whether a typed default contains a state read or computation needing the value-side snapshot reader. */
  snapshotNeedsValue(node: FlowNode): boolean;
  /**
   * Where the value an expression's `node` names is read (V30 §5): for a part of a path, at the path's last step, after
   * every key, or at the method call on it, after its arguments (`call-in`); for a store's receiver, where the target
   * is resolved (`target-prepared`); else, and in a typed call's default, the node itself. Where a value on the way is
   * a speaker, the path to it ends there and one starts at its field, once the program knows it (`withSpeakerPaths`).
   */
  usedAt(node: FlowNode): FlowNode;
  /**
   * Where the step on the value an expression's `node` names is taken, which fails there and then (V30 §5): after its
   * own key, before a later key, a right side or a method's arguments run; for a method, where the run looks for it;
   * for a store, where its target is resolved (`target-prepared`); without a step, and in a typed call's default, the
   * node itself.
   */
  steppedAt(node: FlowNode): FlowNode;
  /** What `usedAt` and `steppedAt` answer by, each node they move: data, which the program's walk sees. */
  readonly pathMoments: Readonly<Record<"used" | "stepped", ReadonlyMap<FlowNode, FlowNode>>>;
  /** This graph, its nodes and all, with the paths that start at a speaker's field too (`ConstraintGraph.speakerPaths`). */
  withSpeakerPaths(paths: readonly SpeakerPath[]): FlowGraph;
  /** The function or file whose activation runs the region's code: a block's creator's; `null` for the startup. */
  callableOf(region: number): Callable | null;
  /** The node of the expression at `site`. */
  expressionAt(site: SourceSite): FlowNode | undefined;
  /** The expression at `site` as the analysis's view writes it, whatever node stands for it there. */
  syntaxAt(site: SourceSite): Expression | undefined;
  /**
   * The node of the statement at `site` where it runs: for a `global` with `default:`, the assignment the declaration
   * performs where it stands; a `global` without one, a speaker, a function declaration, an `if`, a `switch` and a loop
   * have none.
   */
  statementAt(site: SourceSite): FlowNode | undefined;
  /** The session-start node of the `global` or speaker declared at `site`, in the startup region. */
  startupAt(site: SourceSite): FlowNode | undefined;
  /**
   * Where the statement at `site` of a statement list stands in its region's flow: the node control has reached just
   * before it, or `null` in code that does not go on there; `undefined` for a statement of no list (an `else if`).
   */
  placeOf(site: SourceSite): FlowNode | null | undefined;
  /** The binding node of the `for` loop whose statement or iterable is at `site`. */
  loopBindingAt(site: SourceSite): FlowNode | undefined;
  /** The value ADR 0021 rule 1.11's list gives a condition (`listedTruth`, `flow-graph/may-run.ts`), or `null`. */
  listedTruth(condition: Expression): boolean | null;
  /** Where the element or property target of a store at `site` is prepared, before the stored value runs. */
  targetAt(site: SourceSite): FlowNode | undefined;
  /** The first node of the message at `site`: a literal's or a name's, before anything in the message runs. */
  messageAt(site: SourceSite): FlowNode | undefined;
}
