import { loweredOperand } from "../../operand-labels.js";
import { mayChangeValue } from "../../plan/effect-facts.js";
import type { ExpressionPlan, InstructionPlan, PlanSourceLocation } from "../../plan/model.js";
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

/** One step of a path: an index step's key to evaluate between its receiver's place and the step itself. */
export interface PathStep {
  readonly key: ExpressionPlan | null;
  /**
   * `rt.prepareReceiver`'s call, for an index step: a place kept before the key, which checks nothing; `null` for a
   * deferred first step (`ReferencePath.deferred`), whose key runs before the root's call.
   */
  readonly receiver: ((handle: string) => string) | null;
  /**
   * `rt.prepareAgain`'s call, after a key that may change a value: the steps before it are walked again, so the step
   * goes on in the values as they are then (V30 §5); `null` for any other step and a deferred first step, whose root's
   * call walks the earlier reference after its key.
   */
  readonly again: ((handle: string) => string) | null;
  /** `rt.prepareProperty`'s or `rt.prepareIndex`'s call, given the key's code for an index step. */
  call(handle: string, key: string): string;
}

/**
 * A prepared reference's path, as the Stores' entries take it: the root's call into `handle`, given the code of the
 * root's value where it is one (`value`, `rt.prepareValue`), then one call per step in source order, `last` on the
 * final one or the root's. It evaluates nothing: the instruction and the method step each evaluate `value` and the keys
 * their own way. With `deferred`, the root's call follows the first step's key, which is then written before it.
 */
export interface ReferencePath {
  readonly value: ExpressionPlan | null;
  root(handle: string, value: string): string;
  /** The statement after the root's call that hands a slot root's variable to the trace. */
  readonly rooted?: (handle: string) => string;
  /**
   * With `deferred`, the debug form's read of the earlier reference, written before the first step's key, where
   * the reference is read; the root's call after the key then takes the handle as it is.
   */
  readonly before?: readonly string[];
  readonly steps: readonly PathStep[];
  /**
   * Whether the root is an earlier reference whose first step's key is more than a value already evaluated (`settled`):
   * the earlier reference is walked again once that key is complete, as V30 §5 resolves the step then (#3620).
   */
  readonly deferred: boolean;
}

/**
 * Whether a key of `path` that may change a value in place stands anywhere but at the first step from a variable: the
 * steps before it are walked again after it (`PathStep.again`), so a read or a receiver of such a path is selected as a
 * prepared path, whatever its root. Each node's answer is kept, so the index steps of one path ask in linear time.
 */
export function keyChangeAfterStep(path: ExpressionPlan): boolean {
  const open: ExpressionPlan[] = [];
  let node = path;
  let found = false;
  for (; node.kind === "property" || node.kind === "index"; node = node.object) {
    const known = KEY_CHANGE_AFTER_STEP.get(node);
    if (known !== undefined) {
      found = known;
      break;
    }
    open.push(node);
  }
  for (const step of open.reverse()) {
    found ||=
      step.kind === "index" && mayChangeValue(step.index) && step.object.kind !== "identifier";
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
 */
export function referencePath(
  context: PathContext,
  expression: ExpressionPlan,
  keepsRoot: boolean,
  refused: (detail: string) => Error,
  site: (variant: string) => TraceSite,
): ReferencePath {
  const nodes: (ExpressionPlan & { readonly kind: "property" | "index" })[] = [];
  let root = expression;
  while (root.kind === "property" || root.kind === "index") {
    nodes.push(root);
    root = root.object;
  }
  nodes.reverse();
  const earlier = root.kind === "preparedReference" ? context.earlier(root.temporaryId) : null;
  if (root.kind === "preparedReference" && earlier === null) throw refused(":extension");
  const { pool } = context;
  const prepare = { keepsRoot, last: nodes.length === 0 };
  const place = context.place(root.span);
  const first = nodes[0];
  const deferred = earlier !== null && first?.kind === "index" && !settled(first.index);
  const steps = nodes.map((node, at): PathStep => {
    const last = at === nodes.length - 1;
    // A step on from the earlier handle names it as it stands.
    const object =
      node.object.kind === "preparedReference"
        ? ("reference" as const)
        : { label: context.labels.name(node.object) };
    if (node.kind === "property") {
      const constant = { name: node.name, object, last };
      const stepPlace = context.place(node.span);
      return {
        key: null,
        receiver: null,
        again: null,
        call: (handle) => entryCode(pool, "prepareProperty", constant, stepPlace, handle),
      };
    }
    const constant = { object, index: indexFacts(context, node.index), last };
    const indexPlace = context.place(node.span);
    const again = mayChangeValue(node.index) && !(deferred && at === 0);
    return {
      key: node.index,
      receiver:
        deferred && at === 0
          ? null
          : (handle) => entryCode(pool, "prepareReceiver", constant, indexPlace, handle),
      again: again ? (handle) => entryCode(pool, "prepareAgain", {}, indexPlace, handle) : null,
      call: (handle, key) => entryCode(pool, "prepareIndex", constant, indexPlace, handle, key),
    };
  });
  if (earlier !== null && root.kind === "preparedReference") {
    const traced = context.traced === true;
    const read = traced
      ? tracedReference(site("extension"), root.temporaryId, place, earlier.slot)
      : earlier.slot;
    return {
      value: null,
      root: (handle) =>
        `${handle} = ${entryCode(pool, "prepareFrom", prepare, place, deferred ? earlier.slot : read)}`,
      ...(traced && deferred
        ? { before: [referenceRead(site("extension"), root.temporaryId, place, earlier.slot)] }
        : {}),
      steps,
      deferred,
    };
  }
  // `speaker`, which no declaration takes, is the contextual speaker: a value read where it is evaluated, as the walk
  // reads the name (`contextualSpeaker`), from which the path goes on.
  if (root.kind !== "identifier" || root.name === "speaker")
    return {
      value: root,
      root: (handle, value) =>
        `${handle} = ${entryCode(pool, "prepareValue", prepare, place, value)}`,
      steps,
      deferred: false,
    };
  const read = context.reads.get(root.name);
  if (read === undefined) throw new Error(`planNames lists no read of '${root.name}'.`);
  const constant = { ...prepare, name: root.name };
  if (read.kind === "global") {
    return {
      value: null,
      root: (handle) => `${handle} = ${entryCode(pool, "prepareGlobal", constant, place)}`,
      steps,
      deferred: false,
    };
  }
  const { variable } = read;
  if (variable.kind === "root")
    return {
      value: null,
      root: (handle) => `${handle} = ${entryCode(pool, "prepareField", constant, place, "a")}`,
      steps,
      deferred: false,
    };
  const record = context.frameSlots.get(`record:${variable.id}`);
  if (record !== undefined)
    return {
      value: null,
      root: (handle) => `${handle} = ${entryCode(pool, "prepareField", constant, place, record)}`,
      steps,
      deferred: false,
    };
  const slot = context.variableSlots.get(variable.id);
  if (slot === undefined) throw refused(`:${variable.kind}`);
  const held = context.frameSlots.get(`variable:${variable.id}`)!;
  // A slot root's variable, handed to the trace with the reference.
  const owner = { owner: "slot" as const, opener: `${variable.scope.kind}:${variable.scope.at}` };
  return {
    value: null,
    root: (handle) =>
      `${handle} = ${entryCode(pool, "prepareSlot", { ...constant, slot }, place, held)}`,
    ...(context.traced === true
      ? {
          rooted: (handle: string) =>
            slotRootCode(site("slot root"), pool, place, root.name, owner, handle),
        }
      : {}),
    steps,
    deferred: false,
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
