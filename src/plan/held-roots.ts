import { PlanControlFlow } from "./control-flow.js";
import { sameSet, setUnion, solveBackward } from "./dataflow.js";
import { mayChangeHeld, mayChangeValue } from "./effect-facts.js";
import { heldRoot, pathStep, preparedReference } from "./expression-children.js";
import { instructionExpressions, storeTarget } from "./instruction-expressions.js";
import { callsFunction, hasRole } from "./instruction-roles.js";
import type { InstructionPlan } from "./model.js";
import { planNames, type PlanNames } from "./names.js";
import { temporaryRuns } from "./temporary-runs.js";
import { instructionKilledTemporaries, temporariesLiveBefore } from "./temporary-uses.js";

const NONE: ReadonlySet<number> = new Set();

/**
 * The bindings (`declaredAt`) and assignments by name that write a variable while a reference prepared from it is
 * still to be read on some path, in plan order; the instruction that reads it last may write it, after the read. A
 * call is no such write: a reference to a record's field or a global walks the binding by name, and a call cannot
 * rebind a variable in a slot of the frame that holds the reference. Liveness stays in its region.
 */
export function heldRootWrites(
  plan: InstructionPlan,
  flow: PlanControlFlow = new PlanControlFlow(plan),
  names: PlanNames = planNames(plan, flow),
): readonly number[] {
  // A reference's root is the variable its path starts at, or the root of the reference it extends.
  const rootOf = new Map<number, number>();
  plan.instructions.forEach((instruction, index) => {
    if (!hasRole(instruction, "reference")) return;
    let root = instruction.expression;
    for (let step = pathStep(root); step !== null; step = pathStep(root)) root = step.object;
    const start = heldRoot(root);
    if (start === null) return;
    if (start.kind !== "identifier") {
      // An extended reference: the earlier one is prepared before it in plan order. A calculated root has no variable.
      const earlier = rootOf.get(start.temporaryId);
      if (earlier !== undefined) rootOf.set(instruction.destinationTemporary, earlier);
      return;
    }
    const read = names.readsAt(index).get(start.name);
    if (read?.kind === "variable") rootOf.set(instruction.destinationTemporary, read.variable.id);
  });
  if (rootOf.size === 0) return [];
  const rooted = (temporaries: ReadonlySet<number>): ReadonlySet<number> => {
    let found: Set<number> | null = null;
    for (const id of temporaries) if (rootOf.has(id)) (found ??= new Set()).add(id);
    return found ?? NONE;
  };
  const { instructionOf, readsOf, ways } = temporaryRuns(plan, flow);
  // `null` where the node's temporaries end; a node with no way on still reads its own.
  const waysOn = (
    node: number,
  ): readonly { readonly node: number | null; readonly edge: null }[] =>
    ways[node]!.length === 0
      ? [{ node: null, edge: null }]
      : ways[node]!.map((way) => ({ node: way.carries ? way.node : null, edge: null }));
  const live = solveBackward<ReadonlySet<number>, null>({
    nodeCount: ways.length,
    successors: waysOn,
    join: setUnion,
    equals: sameSet,
    transfer: (node, _edge, after) => {
      const before = temporariesLiveBefore(
        rooted(readsOf(node)),
        instructionKilledTemporaries(plan.instructions[instructionOf(node)]!),
        after ?? NONE,
      );
      return before.size === 0 ? null : before;
    },
  });
  const writes: number[] = [];
  plan.instructions.forEach((instruction, index) => {
    const held = new Set<number>();
    for (const { node } of waysOn(index))
      for (const id of node === null ? NONE : (live[node] ?? NONE)) held.add(rootOf.get(id)!);
    if (held.size === 0) return;
    const written = names.declaredAt(index).map(({ id }) => id);
    if (hasRole(instruction, "assignment")) {
      const { variable } = storeTarget(instruction.target);
      const read = variable === null ? undefined : names.readsAt(index).get(variable.name);
      if (read?.kind === "variable") written.push(read.variable.id);
    }
    if (written.some((id) => held.has(id))) writes.push(index);
  });
  return writes;
}

/**
 * References prepared from a name alone that no author call or block can write or change while held: a local,
 * parameter or loop variable no block shares, whose slot only its activation writes and whose list is an independent
 * copy (ADR 0014); or a top-level variable that no block, and no function a block or the join's calls reach, writes,
 * prepares a reference reading, or may change in place.
 */
export function callFixedReferences(
  plan: InstructionPlan,
  flow: PlanControlFlow = new PlanControlFlow(plan),
  names: PlanNames = planNames(plan, flow),
): ReadonlySet<number> {
  const shared = new Set<number>();
  for (const definition of plan.functions)
    if (definition.handler !== null)
      for (const variable of names.sharedBy(definition.id).values()) shared.add(variable.id);
  // Per top-level variable the functions and blocks whose own instructions touch it, and the reverse; the call edges.
  const touchedBy = new Map<number, Set<number>>();
  const touches = new Map<number, Set<number>>();
  const callees = new Map<number, Set<number>>();
  const callers = new Map<number, Set<number>>();
  plan.instructions.forEach((instruction, index) => {
    const region = flow.functionOf(index);
    if (region === null) return;
    if (callsFunction(instruction)) {
      setIn(callers, instruction.functionId).add(region.id);
      setIn(callees, region.id).add(instruction.functionId);
    }
    // `mayChangeHeld` holds for no name of an expression that changes no value.
    const changing = instructionExpressions(instruction).filter((expression) =>
      mayChangeValue(expression),
    );
    for (const [name, target] of names.readsAt(index)) {
      if (target.kind !== "variable" || target.variable.kind !== "root") continue;
      if (
        hasRole(instruction, "reference") ||
        (hasRole(instruction, "assignment") &&
          storeTarget(instruction.target).variable?.name === name) ||
        changing.some((expression) => mayChangeHeld(name, expression))
      ) {
        setIn(touchedBy, target.variable.id).add(region.id);
        setIn(touches, region.id).add(target.variable.id);
      }
    }
  });
  const byBlocks = touchedByBlocks(plan, touches, callees);
  const changers = changersOf(touchedBy, callers);
  // A `+=`'s current value: the join that reads it, whose author calls stand between it and the reference.
  const joinOf = new Map<number, number>();
  plan.instructions.forEach((instruction, index) => {
    if (!hasRole(instruction, "assignment") || instruction.value.kind !== "binary") return;
    const left = preparedReference(instruction.value.left);
    if (left !== null) joinOf.set(left.temporaryId, index);
  });
  const fixed = new Set<number>();
  plan.instructions.forEach((instruction, index) => {
    if (!hasRole(instruction, "reference") || instruction.expression.kind !== "identifier") return;
    const read = names.readsAt(index).get(instruction.expression.name);
    if (read?.kind !== "variable") return;
    const { variable } = read;
    const { destinationTemporary } = instruction;
    if (variable.kind === "local" || variable.kind === "parameter" || variable.kind === "loop") {
      if (!shared.has(variable.id)) fixed.add(destinationTemporary);
      return;
    }
    if (variable.kind !== "root" || byBlocks.has(variable.id)) return;
    const join = joinOf.get(destinationTemporary);
    if (join === undefined || join < index) return;
    for (let at = index + 1; at < join; at += 1) {
      const between = plan.instructions[at]!;
      if (callsFunction(between) && changers(variable.id).has(between.functionId)) return;
    }
    fixed.add(destinationTemporary);
  });
  return fixed;
}

function setIn(map: Map<number, Set<number>>, key: number): Set<number> {
  let set = map.get(key);
  if (set === undefined) map.set(key, (set = new Set()));
  return set;
}

/**
 * The top-level variables that a block, or a function a block calls at any depth, touches: one walk over the call
 * edges from every block at once.
 */
function touchedByBlocks(
  plan: InstructionPlan,
  touches: ReadonlyMap<number, ReadonlySet<number>>,
  callees: ReadonlyMap<number, ReadonlySet<number>>,
): ReadonlySet<number> {
  const seen = new Set<number>();
  for (const definition of plan.functions) if (definition.handler !== null) seen.add(definition.id);
  const pending = [...seen];
  const touched = new Set<number>();
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    for (const variable of touches.get(next) ?? NONE) touched.add(variable);
    for (const callee of callees.get(next) ?? NONE)
      if (!seen.has(callee)) {
        seen.add(callee);
        pending.push(callee);
      }
  }
  return touched;
}

/**
 * Per top-level variable, the functions that touch it or call one that does at any depth. One walk back over the call
 * edges per variable a join's author call asks for, none for a variable nothing touches: work (functions + calls) ×
 * the variables joined through a call that a function touches, a product #4589 declares.
 */
function changersOf(
  touchedBy: ReadonlyMap<number, ReadonlySet<number>>,
  callers: ReadonlyMap<number, ReadonlySet<number>>,
): (variable: number) => ReadonlySet<number> {
  const decided = new Map<number, ReadonlySet<number>>();
  return (variable) => {
    const known = decided.get(variable);
    if (known !== undefined) return known;
    const found = new Set<number>(touchedBy.get(variable) ?? NONE);
    const pending = [...found];
    for (let next = pending.pop(); next !== undefined; next = pending.pop())
      for (const caller of callers.get(next) ?? NONE)
        if (!found.has(caller)) {
          found.add(caller);
          pending.push(caller);
        }
    decided.set(variable, found);
    return found;
  };
}
