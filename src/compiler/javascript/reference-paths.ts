import { loweredOperand } from "../../operand-labels.js";
import { mayChangeValue } from "../../plan/effect-facts.js";
import {
  heldRoot,
  pathStep,
  type PathStepPlan,
  preparedReference,
} from "../../plan/expression-children.js";
import type {
  ExpressionPlan,
  IndexExpressionPlan,
  InstructionPlan,
  PlanSourceLocation,
} from "../../plan/model.js";
import type { NameTarget } from "../../plan/names.js";
import { referenceRead, slotRootCode, tracedReference } from "./trace-hooks.js";
import type { TraceSite } from "./trace-declarations.js";
import { entryCode, type ConstantPool } from "./entries.js";
import type { OperandLabels } from "./expressions.js";
import type { PlaceId } from "./model.js";

/** What a reference's path reads where it stands: the instruction's names, the region's slots, the pool and places. */
export interface PathContext {
  readonly plan: InstructionPlan;
  readonly reads: ReadonlyMap<string, NameTarget>;
  readonly frameSlots: ReadonlyMap<string, string>;
  readonly variableSlots: ReadonlyMap<number, number>;
  readonly labels: OperandLabels;
  readonly pool: ConstantPool;
  /** Whether the code is the debug form's, whose slot roots tell the value trace. */
  readonly traced?: boolean;
  place(span: PlanSourceLocation): PlaceId;
  /** The slot of the handle in temporary `id`, or `null` where no path extends one. */
  earlier(id: number): { readonly slot: string } | null;
}

/**
 * One part of a prepared reference's path: an operand to evaluate, or the statements that take the path on in `handle`,
 * given the code of the operand just before them (`""` where another part, or none, is before them).
 */
type PathPart =
  | { readonly kind: "operand"; readonly expression: ExpressionPlan }
  | { readonly kind: "code"; statements(handle: string, operand: string): readonly string[] };

/**
 * A prepared reference's path as the Stores' entries take it: its parts in the order V30 §5 evaluates them, which this
 * list alone decides. The instruction (`referenceCode`) and the method step (`selectReceiver`) write each part in turn,
 * an operand each its own way.
 */
export type ReferencePath = readonly PathPart[];

/** On a tested path, how the path's code leaves its test, and that its handle holds a reference from here on. */
export interface PathExit {
  leave(nothing: string): string;
  rooted(): void;
}

/** The mark in the constant of a read on a tested path (`TestedRead`). */
export const TESTED = { tested: true } as const;

/** Where a path starts: the operand that gives its root's value, if one does, and the root's statements. */
interface PathRoot {
  readonly value: ExpressionPlan | null;
  statements(handle: string, value: string): readonly string[];
  /** The debug form's read of an earlier reference whose own statements wait for the first key. */
  readonly before?: () => readonly string[];
}

/**
 * Whether a key of `path` that may change a value in place stands anywhere but at the first step from a variable: the
 * steps before it are walked again after it (`referencePath`), so a read or a receiver of such a path is selected as a
 * prepared path, whatever its root. Each node's answer is kept, so the index steps of one path ask in linear time.
 */
export function keyChangeAfterStep(path: ExpressionPlan): boolean {
  const open: PathStepPlan[] = [];
  let found = false;
  for (let node = pathStep(path); node !== null; node = pathStep(node.object)) {
    const known = KEY_CHANGE_AFTER_STEP.get(node);
    if (known !== undefined) {
      found = known;
      break;
    }
    open.push(node);
  }
  for (const step of open.reverse()) {
    found ||=
      step.kind !== "property" &&
      mayChangeValue((step satisfies IndexExpressionPlan).index) &&
      step.object.kind !== "identifier";
    KEY_CHANGE_AFTER_STEP.set(step, found);
  }
  return found;
}

const KEY_CHANGE_AFTER_STEP = new WeakMap<ExpressionPlan, boolean>();

/** Whether `expression` is a literal or a value already evaluated (a temporary), whose writing changes nothing. */
export function settled(expression: ExpressionPlan): boolean {
  return expression.kind === "literal" || expression.kind === "temporary";
}

/**
 * The path of `expression`, or `refused`'s refusal: one from a reference `earlier` gives none for (`:extension`), a
 * variable without a slot here (`:<kind>`). An index step stands at its access, `K.index.place` at its key.
 * `exit` for a tested path, whose steps leave its test where nothing is there.
 */
export function referencePath(
  context: PathContext,
  expression: ExpressionPlan,
  keepsRoot: boolean,
  refused: (detail: string) => Error,
  site: (variant: string) => TraceSite,
  exit?: PathExit,
): ReferencePath {
  const nodes: PathStepPlan[] = [];
  let root = expression;
  for (let step = pathStep(root); step !== null; step = pathStep(root)) {
    nodes.push(step);
    root = step.object;
  }
  nodes.reverse();
  const extended = preparedReference(root);
  const earlier = extended === null ? null : context.earlier(extended.temporaryId);
  if (extended !== null && earlier === null) throw refused(":extension");
  const { pool } = context;
  const prepare = { keepsRoot, last: nodes.length === 0 };
  const place = context.place(root.span);
  const first = nodes[0];
  // An earlier reference whose first key is more than a value already evaluated is walked again once that key is
  // complete, as V30 §5 resolves the step then (#3620).
  const deferred =
    earlier !== null && first !== undefined && first.kind !== "property" && !settled(first.index);
  const parts: PathPart[] = [];
  const operand = (expression: ExpressionPlan): void => {
    parts.push({ kind: "operand", expression });
  };
  const code = (statements: (handle: string, operand: string) => readonly string[]): void => {
    parts.push({ kind: "code", statements });
  };
  const mark = exit === undefined ? {} : TESTED;
  /** A step's `call`, and the way out where it finds nothing. */
  const taken = (call: string): string =>
    exit === undefined ? `${call};` : exit.leave(`!${call}`);
  const start = pathRoot(context, root, earlier, prepare, place, deferred, refused, site, exit);
  if (!deferred) {
    if (start.value !== null) operand(start.value);
    code(start.statements);
  }
  for (const [at, node] of nodes.entries()) {
    const last = at === nodes.length - 1;
    // A step on from the earlier handle names it as it stands.
    const object =
      preparedReference(node.object) !== null
        ? ("reference" as const)
        : { label: context.labels.name(node.object) };
    if (node.kind === "property") {
      const called = node.called === true ? { called: true as const } : {};
      const constant = { ...mark, name: node.name, ...called, object, last };
      const stepPlace = context.place(node.span);
      code((handle) => [taken(entryCode(pool, "prepareProperty", constant, stepPlace, handle))]);
      continue;
    }
    node satisfies IndexExpressionPlan;
    const constant = { ...mark, object, index: indexFacts(context, node.index), last };
    const indexPlace = context.place(node.span);
    const step = (handle: string, key: string): string =>
      taken(entryCode(pool, "prepareIndex", constant, indexPlace, handle, key));
    if (deferred && at === 0) {
      // (the trace reads the earlier reference where it stands, before the key)
      if (start.before !== undefined) code(start.before);
      operand(node.index);
      code((handle, key) => [...start.statements(handle, ""), step(handle, key)]);
      continue;
    }
    // The step's place is kept before its key and checks nothing. After a key that may change a value the steps before
    // it are walked again, so that the step goes on in the values as they are then (V30 §5).
    code((handle) => [`${entryCode(pool, "prepareReceiver", constant, indexPlace, handle)};`]);
    operand(node.index);
    const again = mayChangeValue(node.index);
    code((handle, key) => [
      ...(again ? [taken(entryCode(pool, "prepareAgain", mark, indexPlace, handle))] : []),
      step(handle, key),
    ]);
  }
  return parts;
}

/**
 * The root of `referencePath`'s path; `deferred` where the first step's key stands before the root's statements. On a
 * tested path only an earlier reference can lead to nothing.
 */
function pathRoot(
  context: PathContext,
  root: ExpressionPlan,
  earlier: { readonly slot: string } | null,
  prepare: { readonly keepsRoot: boolean; readonly last: boolean },
  place: PlaceId,
  deferred: boolean,
  refused: (detail: string) => Error,
  site: (variant: string) => TraceSite,
  exit: PathExit | undefined,
): PathRoot {
  if (exit === undefined)
    return heldPathRoot(context, root, earlier, prepare, place, deferred, refused, site);
  const constant = earlier === null ? prepare : { ...prepare, ...TESTED };
  const start = heldPathRoot(context, root, earlier, constant, place, deferred, refused, site);
  return {
    ...start,
    statements: (handle, value) => {
      const statements = [...start.statements(handle, value)];
      if (earlier !== null) statements.push(exit.leave(`${handle} === undefined`));
      exit.rooted();
      return statements;
    },
  };
}

function heldPathRoot(
  context: PathContext,
  root: ExpressionPlan,
  earlier: { readonly slot: string } | null,
  prepare: { readonly keepsRoot: boolean; readonly last: boolean },
  place: PlaceId,
  deferred: boolean,
  refused: (detail: string) => Error,
  site: (variant: string) => TraceSite,
): PathRoot {
  const { pool } = context;
  const extended = preparedReference(root);
  if (earlier !== null && extended !== null) {
    const traced = context.traced === true;
    const { slot } = earlier;
    const { temporaryId } = extended;
    const from =
      traced && !deferred ? tracedReference(site("extension"), temporaryId, place, slot) : slot;
    return {
      value: null,
      statements: (handle) => [
        `${handle} = ${entryCode(pool, "prepareFrom", prepare, place, from)};`,
      ],
      ...(traced && deferred
        ? { before: () => [referenceRead(site("extension"), temporaryId, place, slot)] }
        : {}),
    };
  }
  // `speaker`, which no declaration takes, is the contextual speaker: a value read where it is evaluated, as the walk
  // reads the name (`contextualSpeaker`), from which the path goes on.
  const start = heldRoot(root);
  if (start === null || start.kind === "preparedReference" || start.name === "speaker")
    return {
      value: root,
      statements: (handle, value) => [
        `${handle} = ${entryCode(pool, "prepareValue", prepare, place, value)};`,
      ],
    };
  const read = context.reads.get(start.name);
  if (read === undefined) throw new Error(`planNames lists no read of '${start.name}'.`);
  const constant = { ...prepare, name: start.name };
  if (read.kind === "global")
    return {
      value: null,
      statements: (handle) => [`${handle} = ${entryCode(pool, "prepareGlobal", constant, place)};`],
    };
  const { variable } = read;
  const record = variable.kind === "root" ? "a" : context.frameSlots.get(`record:${variable.id}`);
  if (record !== undefined)
    return {
      value: null,
      statements: (handle) => [
        `${handle} = ${entryCode(pool, "prepareField", constant, place, record)};`,
      ],
    };
  const slot = context.variableSlots.get(variable.id);
  if (slot === undefined) throw refused(`:${variable.kind}`);
  const held = context.frameSlots.get(`variable:${variable.id}`)!;
  // A slot root's variable, handed to the trace with the reference.
  const owner = { owner: "slot" as const, opener: `${variable.scope.kind}:${variable.scope.at}` };
  return {
    value: null,
    statements: (handle) => [
      `${handle} = ${entryCode(pool, "prepareSlot", { ...constant, slot }, place, held)};`,
      ...(context.traced === true
        ? [slotRootCode(site("slot root"), pool, place, start.name, owner, handle)]
        : []),
    ],
  };
}

/** An index's facts as a store's messages name it: as written for a list, by `planLabel` for a dict's key. */
export function indexFacts(context: PathContext, expression: ExpressionPlan) {
  return {
    place: context.place(expression.span),
    label: context.labels.writtenIndex(expression),
    name: context.labels.name(expression),
    literal: loweredOperand(context.plan, expression).kind === "literal",
  };
}
