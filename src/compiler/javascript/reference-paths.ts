import { loweredOperand } from "../../operand-labels.js";
import { mayChangeValue } from "../../plan/effect-facts.js";
import type { ExpressionPlan, InstructionPlan } from "../../plan/model.js";
import type { NameTarget } from "../../plan/names.js";
import { referenceRead, slotRootCode, tracedReference } from "./trace-hooks.js";
import type { TraceSite } from "./trace-declarations.js";
import { callKindSlot, type CheckContext, countCheck, entryCode } from "./entries.js";
import type { OperandLabels } from "./expressions.js";
import type { PlaceId } from "./model.js";

/** What a reference's path reads where it stands: the instruction's names, the region's slots, the pool and places. */
export interface PathContext extends CheckContext {
  readonly plan: InstructionPlan;
  readonly reads: ReadonlyMap<string, NameTarget>;
  readonly variableSlots: ReadonlyMap<number, number>;
  readonly labels: OperandLabels;
  /** Whether the code is the debug form's, whose slot roots tell the value trace. */
  readonly traced?: boolean;
  /** The slot of the handle in temporary `id` and the path it was prepared from, or `null` where no path extends one. */
  earlier(id: number): { readonly slot: string; readonly path: ExpressionPlan } | null;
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

/** Where a path starts: the operand that gives its root's value, if one does, and the root's statements. */
interface PathRoot {
  readonly value: ExpressionPlan | null;
  statements(handle: string, value: string): readonly string[];
  /** The debug form's read of an earlier reference whose own statements wait for the first key. */
  readonly before?: () => readonly string[];
}

/** Whether `expression` is a step of a path, a property or an index, not a value of its own. */
export function isStep(
  expression: ExpressionPlan,
): expression is ExpressionPlan & { readonly kind: "property" | "index" } {
  return expression.kind === "property" || expression.kind === "index";
}

/**
 * Whether a key of `path` that may change a value in place stands anywhere but at the first step from a variable: the
 * steps before it are walked again after it (`referencePath`), so a read or a receiver of such a path is selected as a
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
 * The check of what a step goes on from runs just before the step, on the value it is taken in, and again where the
 * path is walked again; `expression`'s own is its reader's, which reads the value the whole path leads to.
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
  // An earlier reference whose first key is more than a value already evaluated is walked again once that key is
  // complete, as V30 §5 resolves the step then (#3620).
  const deferred = earlier !== null && first?.kind === "index" && !settled(first.index);
  const parts: PathPart[] = [];
  const operand = (expression: ExpressionPlan): void => {
    parts.push({ kind: "operand", expression });
  };
  const code = (statements: (handle: string, operand: string) => readonly string[]): void => {
    parts.push({ kind: "code", statements });
  };
  const start = pathRoot(context, root, earlier, prepare, place, deferred, refused, site);
  // (a calculated root is an operand, whose check runs where it is evaluated)
  const checked = (object: ExpressionPlan, handle: string, again: boolean) => [
    ...(again ? passedChecks(context, object, handle) : []),
    ...(object === start.value ? [] : reachedCheck(context, object, handle)),
  ];
  if (!deferred) {
    if (start.value !== null) operand(start.value);
    code(start.statements);
  }
  for (const [at, node] of nodes.entries()) {
    const last = at === nodes.length - 1;
    // A step on from the earlier handle names it as it stands, and goes on once its path was walked again.
    const onward = node.object.kind === "preparedReference";
    const object = onward ? ("reference" as const) : { label: context.labels.name(node.object) };
    if (node.kind === "property") {
      const constant = { name: node.name, object, last };
      const stepPlace = context.place(node.span);
      code((handle) => [
        ...checked(node.object, handle, onward),
        `${entryCode(pool, "prepareProperty", constant, stepPlace, handle)};`,
      ]);
      continue;
    }
    const constant = { object, index: indexFacts(context, node.index), last };
    const indexPlace = context.place(node.span);
    const again = mayChangeValue(node.index);
    const step = (handle: string, key: string): readonly string[] => [
      ...checked(node.object, handle, again || onward),
      `${entryCode(pool, "prepareIndex", constant, indexPlace, handle, key)};`,
    ];
    if (deferred && at === 0) {
      // (the trace reads the earlier reference where it stands, before the key)
      if (start.before !== undefined) code(start.before);
      operand(node.index);
      code((handle, key) => [...start.statements(handle, ""), ...step(handle, key)]);
      continue;
    }
    // The step's place is kept before its key and checks nothing. After a key that may change a value the steps before
    // it are walked again, so that the step goes on in the values as they are then (V30 §5).
    code((handle) => [`${entryCode(pool, "prepareReceiver", constant, indexPlace, handle)};`]);
    operand(node.index);
    code((handle, key) => [
      ...(again ? [`${entryCode(pool, "prepareAgain", {}, indexPlace, handle)};`] : []),
      ...step(handle, key),
    ]);
  }
  return parts;
}

/** The check of `expression`, the value that the reference in `handle` leads to. */
export function reachedCheck(
  context: CheckContext,
  expression: ExpressionPlan,
  handle: string,
): readonly string[] {
  if (expression.cellCheck !== undefined) countCheck(context, expression);
  return pathCheck(context, expression, handle, 0);
}

/**
 * The checks of the values that `expression`'s path passes before it ends, the first one first, for a use of the
 * reference in `handle` that walks the path again: what ran since its steps were taken may have replaced any of them.
 */
export function passedChecks(
  context: PathContext,
  expression: ExpressionPlan,
  handle: string,
): readonly string[] {
  const checks: (readonly string[])[] = [];
  let back = 0;
  let node: ExpressionPlan | null = expression;
  while (node !== null)
    if (isStep(node)) {
      node = node.object;
      back += 1;
      checks.push(pathCheck(context, node, handle, back));
    } else
      node =
        node.kind === "preparedReference"
          ? (context.earlier(node.temporaryId)?.path ?? null)
          : null;
  return checks.reverse().flat();
}

/** The check of `expression`, the value `back` steps before the end of the path in `handle`. */
function pathCheck(
  { pool, frameSlots, place }: CheckContext,
  { cellCheck: check, span }: ExpressionPlan,
  handle: string,
  back: number,
): readonly string[] {
  if (check === undefined) return [];
  const kind = "byCall" in check ? [callKindSlot(frameSlots)] : [];
  return [`${entryCode(pool, "checkPath", { back, check }, place(span), handle, ...kind)};`];
}

/** The root of `referencePath`'s path; `deferred` where the first step's key stands before the root's statements. */
function pathRoot(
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
  if (earlier !== null && root.kind === "preparedReference") {
    const traced = context.traced === true;
    const { slot } = earlier;
    const from =
      traced && !deferred
        ? tracedReference(site("extension"), root.temporaryId, place, slot)
        : slot;
    return {
      value: null,
      statements: (handle) => [
        `${handle} = ${entryCode(pool, "prepareFrom", prepare, place, from)};`,
      ],
      ...(traced && deferred
        ? { before: () => [referenceRead(site("extension"), root.temporaryId, place, slot)] }
        : {}),
    };
  }
  // `speaker`, which no declaration takes, is the contextual speaker: a value read where it is evaluated, as the walk
  // reads the name (`contextualSpeaker`), from which the path goes on.
  if (root.kind !== "identifier" || root.name === "speaker")
    return {
      value: root,
      statements: (handle, value) => [
        `${handle} = ${entryCode(pool, "prepareValue", prepare, place, value)};`,
      ],
    };
  const read = context.reads.get(root.name);
  if (read === undefined) throw new Error(`planNames lists no read of '${root.name}'.`);
  const constant = { ...prepare, name: root.name };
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
        ? [slotRootCode(site("slot root"), pool, place, root.name, owner, handle)]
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
