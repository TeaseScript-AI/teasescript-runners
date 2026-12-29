import { each, steps, some, concatenated, sliced, joined } from "../charged-iteration.js";
import type { PlaceId } from "../../graph.js";
import { joinParts, keptArray } from "../budget.js";
import type { Contract } from "../contract.js";
import { keyOf, SELECTED_TEXT, SELECTED_VALUE } from "../definitions.js";
import type { FlowNode } from "../flow-graph.js";
import type { Proven, Work } from "../solver.js";
import { keptKeyBelowIn } from "./key-ids.js";
import { lackingAt, pathAt } from "./literal-index.js";
import type { Presence, PresenceProof } from "./model.js";
import { othersAt, readGroupsAt } from "./class-groups.js";
import { typedDefaultPlace, valueRoute } from "./value-kinds.js";

// #5087: whether the records a contract read holds at a path may lack a property.

/**
 * #5087: whether `value`'s records at `rest`, read at the flow node numbered `node` (`-1`: none), may lack the property
 * `step` (ADR 0021 rule 1.4), as a proof once per value, node, path and property (`presenceMade`); a query of its own
 * component still running, or one after a stop, is `unresolved`.
 */
export function* presenceOf(
  contract: Contract,
  value: PlaceId,
  node: number,
  rest: readonly string[],
  step: string,
): Work<Presence> {
  contract.work.charge("objectSteps");
  return yield* presenceIn(
    contract,
    value,
    contract.pass.program.flow.nodes[node] ?? null,
    rest,
    step,
  );
}

/** `presenceOf` from a flow node. */
function* presenceIn(
  contract: Contract,
  value: PlaceId,
  node: FlowNode | null,
  rest: readonly string[],
  step: string,
): Work<Presence> {
  contract.work.charge("objectSteps");
  const site = contract.pass.program.ownPlaces[value]?.site ?? null;
  // #1668: a presence query's proof names whether an object lacks a property, none of the read's items
  const { proof } = yield* contract.pass.solver.proven({
    key: joinParts(
      "pr",
      value,
      node?.id ?? "-",
      joined(contract.work, "objectSteps", rest, "."),
      step,
    ),
    kind: "contract",
    file: site?.file ?? -1,
    offset: site?.start ?? -1,
    proves: true,
    make: () => {
      contract.work.charge("objectSteps");
      // #1668: the presence query's own run names whether an object lacks a property, never the read's items
      return presenceMade(contract, value, node, rest, step);
    },
  });
  return proof === null ? "unresolved" : proof.presence;
}

function* presenceMade(
  contract: Contract,
  value: PlaceId,
  node: FlowNode | null,
  rest: readonly string[],
  step: string,
): Work<Proven<PresenceProof>> {
  contract.work.charge("objectSteps");
  const presence = yield* presenceRun(contract, value, node, rest, step);
  return {
    items: [],
    proof: {
      presence,
      signature: () => {
        contract.work.charge("objectSteps");
        return presence;
      },
    },
  };
}

/**
 * `presenceOf`'s run, by the value's route (`valueRoute`) as the read takes it: a literal's objects at the path
 * (`literalPresence`); a variable's by the read's own source (`Values.keySource`), its definition's stored value where
 * the exact path takes a whole store; a property's by its owner; a typed parse's or load's by its default. Any other
 * route, or a source the read does not take exactly, is `unresolved`.
 */
function* presenceRun(
  contract: Contract,
  value: PlaceId,
  node: FlowNode | null,
  rest: readonly string[],
  step: string,
): Work<Presence> {
  contract.work.charge("objectSteps");
  const { program, values, guards } = contract.pass;
  if (selecting(contract, rest)) return "unresolved";
  switch (valueRoute(program, value)) {
    case "binding": {
      const at = program.occNode.get(value) ?? node;
      const key = keptKeyBelowIn(
        contract,
        keyOf(program.occurrenceOf.get(value)!, []),
        concatenated<string>(contract.work, "objectSteps", [rest, [step]]),
      );
      // (a read under a test of its variable takes what the test leaves, which the source does not say)
      if (at === null || guards.narrowed(key, at)) return "unresolved";
      const source = yield* values.keySource(key, at, false);
      if (source.kind !== "exact") return "unresolved";
      const { def } = source;
      if (def.kind !== "whole" || def.value === undefined) return "unresolved";
      // (the property's own whole store: it has it)
      if (source.rest.length === 0) return "present";
      // (the definition's stored value, read where it was stored, at the path above the property: the rest of the
      // read's path past the definition's key)
      const above = sliced(
        contract.work,
        "objectSteps",
        rest,
        rest.length + 1 - source.rest.length,
      );
      return yield* presenceIn(contract, def.value, def.node, above, step);
    }
    case "projection": {
      const projection = program.projOf.get(value)!;
      if (projection.step.op !== "property") return "unresolved";
      return yield* presenceIn(
        contract,
        projection.owner,
        projection.node ?? node,
        keptArray(
          contract.work,
          concatenated<string>(contract.work, "objectSteps", [[projection.step.key], rest]),
        ),
        step,
      );
    }
    case "literal":
      return yield* literalPresence(contract, value, node, rest, step);
    case "operation": {
      const fallback = typedDefaultPlace(contract, value);
      if (fallback === undefined || fallback === null) return "unresolved";
      // (a typed parse's or load's value: its default, or what its reader reads by the default's type, which gives
      // each object the properties its default's objects all have; under a dict place none is supplied, ruling 88022)
      return yield* presenceIn(contract, fallback, node, rest, step);
    }
    default:
      return "unresolved";
  }
}

/**
 * A literal's presence at `rest`, a walk of its index: `absent` where one of its objects there lacks the property
 * (`lackingAt`) or a value at a prefix gives `absent`; `unresolved` where such a value is or a group the walk does not
 * follow is; else `present`.
 */
function* literalPresence(
  contract: Contract,
  literal: PlaceId,
  at: FlowNode | null,
  rest: readonly string[],
  step: string,
): Work<Presence> {
  contract.work.charge("objectSteps");
  const { program, definitions } = contract.pass;
  if (!program.hasOf.has(literal) && (definitions.cellDefs.get(literal) ?? []).length === 0)
    return "unresolved";
  const index = contract.literalIndex(literal);
  let node = index.root;
  let id = 0;
  let length = 0;
  let unresolved = false;
  for (const _ of steps(program.work, "objectSteps", () => true)) {
    // (a mixed class whose answer leaves members out is not followed: whether they lack the property is not read)
    for (const group of each(
      program.work,
      "objectSteps",
      readGroupsAt(contract, node.reads, false),
    )) {
      if (group.rest.length > 0 && group.mixed !== 0) {
        unresolved = true;
        continue;
      }
      for (const entry of each(program.work, "objectSteps", group.read)) {
        // (skip the suffix copy when no value is followed at this prefix)
        const below = sliced(program.work, "objectSteps", rest, length);
        const found = yield* presenceIn(contract, entry.value, at, below, step);
        if (found === "absent") return "absent";
        if (found === "unresolved") unresolved = true;
      }
    }
    const groups = othersAt(contract, node.others, false);
    for (const group of each(
      program.work,
      "objectSteps",
      contract.othersBelowOf.get(groups) ?? groups,
    )) {
      if (group === null || (group.rest.length > 0 && group.mixed !== 0)) {
        unresolved = true;
        continue;
      }
      for (const entry of each(program.work, "objectSteps", group.read)) {
        const below = sliced(program.work, "objectSteps", rest, length);
        const found = yield* presenceIn(contract, entry.value, at, below, step);
        if (found === "absent") return "absent";
        if (found === "unresolved") unresolved = true;
      }
    }
    if (node.reference) unresolved = true;
    if (length === rest.length) {
      if (lackingAt(contract, index, id, step) !== null) return "absent";
      break;
    }
    const next = node.children.get(rest[length]!);
    if (next === undefined) break;
    id = pathAt(contract, id, rest[length]!);
    node = next;
    length += 1;
  }
  return unresolved ? "unresolved" : "present";
}

/**
 * Whether a path holds a choice's selection step, which the query does not follow: its entry and each step `some`
 * reads charged once, to the first selection.
 */
function selecting(contract: Contract, rest: readonly string[]): boolean {
  contract.work.charge("objectSteps");
  return some(
    contract.work,
    "objectSteps",
    rest,
    (step) => step === SELECTED_VALUE || step === SELECTED_TEXT,
  );
}
