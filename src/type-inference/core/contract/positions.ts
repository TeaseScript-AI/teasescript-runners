import type { PlaceId } from "../../graph.js";
import { joinParts } from "../budget.js";
import type { Contract } from "../contract.js";
import { keyOf, keyPath, keyPlace, type Key } from "../definitions.js";
import { withWriter } from "../exact-path.js";
import { mergeItems, type Item } from "../items.js";
import { Position, positions, UNPOSITIONED } from "../positions.js";
import type { ResolvedStep } from "../projection-steps.js";
import type { Proof, ProofDemand, Proven, Work } from "../solver.js";
import type { FlowSink } from "./contributions.js";
import {
  canonicalKey,
  isKeyId,
  keyDepthIn,
  keyIdFirst,
  keyIdPath,
  keyLastIn,
  keyParentIn,
} from "./key-ids.js";
import { heldReference, holdsBelow, positionStep, propertyOnly } from "./kinds.js";
import { pathAt, stepsOf } from "./literal-index.js";
import { marksNothing } from "./marks.js";
import type { ChainRoot, LoneRead, Owner } from "./model.js";
import { Retained, retainedModule } from "../retained/retained.js";

interface PositionMemos {
  /** Per literal and step its read (`literalHop`). */
  readonly literalHops: Map<string, LoneRead | null>;
}

/** Each contract's position memos, kept as long as the contract (a pass's). */
const POSITION_MEMOS = retainedModule<Contract, PositionMemos>(
  "positions.POSITION_MEMOS",
  "weakMap",
);

function positionMemosOf(contract: Contract): PositionMemos {
  let memos = POSITION_MEMOS().get(contract);
  if (memos === undefined)
    POSITION_MEMOS().set(
      contract,
      (memos = { literalHops: Retained.map("positions.literalHops") }),
    );
  return memos;
}

// Positions on the contract side: a read's position one step below its parent's, past wrappers.

/** A position's or an occurrence answer's demand, made since the last stop, which the next stop forgets (`stop`). */
export function remember(contract: Contract, demand: string): void {
  contract.occurrences.push(demand);
}

/**
 * A property or index read's contract (`contractOfValue`), a demand at its occurrence that proves its position
 * (`advance`); any other read its owner's one step down.
 */
export function projected(
  contract: Contract,
  value: PlaceId,
  projection: { readonly owner: PlaceId; readonly step: ResolvedStep },
): ProofDemand<Proof> {
  const at = contract.pass.program.ownPlaces[value]?.site ?? null;
  const step = projection.step.key;
  return {
    key: joinParts("cpv", value),
    kind: "contract",
    file: at?.file ?? -1,
    offset: at?.start ?? -1,
    proves: true,
    make: () => {
      contract.remember(joinParts("cpv", value));
      // #1668: the read takes the run's flow (`own`)
      return advance(
        contract,
        { value: projection.owner },
        step,
        projection.step.op === "property",
        (flow) => contract.contractOfValueAt(projection.owner, [step], flow),
      );
    },
  };
}

/**
 * A key's contract as a demand that proves its position (`advance`): a key of a binding by property steps
 * whose first step passes a wrapper (`wrapperHop`), so a key `k·s` stands one step below `k`'s; its own computation
 * (`keyThrough`) where it does not. `path`: a text key's steps; a cursor's parent, depth and step are the arena's.
 */
export function positioned(
  contract: Contract,
  asked: Key,
  path: readonly string[] | null,
): ProofDemand<Proof> {
  // (a key in its identity: a wrapper family's text read as its cursor, whose arena then gives its steps)
  const key = canonicalKey(contract, asked);
  const site = contract.pass.program.ownPlaces[keyPlace(key)]?.site ?? null;
  return {
    key: joinParts("cp", key),
    kind: "contract",
    file: site?.file ?? -1,
    offset: site?.start ?? -1,
    proves: true,
    make: () => {
      contract.remember(joinParts("cp", key));
      const owner: Owner =
        path === null || isKeyId(key)
          ? { key: keyParentIn(contract, key)!, length: keyDepthIn(contract, key) - 1 }
          : { key: keyOf(keyPlace(key), path.slice(0, -1)), length: path.length - 1 };
      const step = path === null || isKeyId(key) ? keyLastIn(contract, key)! : path.at(-1)!;
      // #1668: the read takes the run's flow (`own`)
      return advance(contract, owner, step, propertyOnly(step), (flow) =>
        contract.keyThrough(key, 0, flow),
      );
    },
  };
}

/**
 * Whether a key's contract stands at a position (`positioned`): a binding's key whose steps are all property steps, or
 * a cursor's (a wrapper family's key, whose lane decision found the wrapper) whose steps are all steps a position
 * advances by (`positionStep`: a property's or an element's, #1605), the first passing a wrapper (`wrapperHop`),
 * outside `withoutPositions`. A text key's element levels keep their own computation, so no wrapper shape is asked for
 * them that its family's lane did not ask. `path`: a text key's steps; a cursor's depth, first step and steps are the
 * arena's (`Contract.pathPositions`).
 */
export function positionable(
  contract: Contract,
  key: Key,
  path: readonly string[] | null,
): boolean {
  const place = keyPlace(key);
  if (path === null) {
    if (!isKeyId(key)) return false;
    const id = key;
    return (
      positions() &&
      keyIdPath(id) !== 0 &&
      contract.pass.program.ownPlaces[place]?.kind.kind === "binding" &&
      contract.pathPositions[keyIdPath(id)]! &&
      contract.wrapperHop(place, keyIdFirst(contract, id)!) !== null
    );
  }
  return (
    positions() &&
    path.length > 0 &&
    contract.pass.program.ownPlaces[place]?.kind.kind === "binding" &&
    path.every(propertyOnly) &&
    contract.wrapperHop(place, path[0]!) !== null
  );
}

/**
 * A read one `step` below `owner`'s known position (#1605): where each receiver holds a structure
 * and no reference, past a wrapper its frontier's read below with the outermost wrapper's writer
 * (`wrapperHop`), and its own computation (`own`) elsewhere and at a step no position advances by
 * (no `property` step nor a key's `positionStep`).
 */
function* advance(
  contract: Contract,
  owner: Owner,
  step: string,
  property: boolean,
  own: (flow: FlowSink | null) => Work<readonly Item[]>,
): Work<Proven<Proof>> {
  // (#1668: this run's flow: its own computation's reads, or its frontier's read below the wrapper; the positions and
  // receivers it reads to choose between them included in neither)
  const flow = contract.pass.solver.sink();
  // (a key's element step below its parent's position, a cursor's alone (`positionable`); a value read at an index
  // keeps its own computation)
  const advances = property || ("key" in owner && positionStep(step));
  const from = advances ? yield* positionOf(contract, owner) : null;
  // (a read whose frontier passes no wrapper now, and passed none above, is its own read: no position below it; a
  // wrapper is passed at a property step alone, an element step stays below the frontier)
  const hop =
    from !== null && from.rest === 0 && property ? contract.wrapperHop(from.read, step) : null;
  if (from === null || (!from.hopped && hop === null))
    return { items: yield* own(flow), proof: UNPOSITIONED };
  const receiver =
    "key" in owner
      ? // #1668: a receiver decision
        yield* contract.receiverKinds(owner.key)
      : // #1668: a value receiver decision
        yield* contract.valueReceiver(owner.value);
  const noRef = from.noRef && !heldReference(receiver);
  const clean = from.clean && noRef && receiver.some(holdsBelow);
  if (!clean) return { items: yield* own(flow), proof: UNPOSITIONED };
  let items: readonly Item[];
  if (from.hopped) {
    const frontier = flow?.child() ?? null;
    items = mergeItems(
      withWriter(
        yield* contract.contractOfValueAt(
          from.read,
          stepsBelow(contract, from.rest, step),
          frontier,
        ),
        from.writer,
      ),
      contract.pass.program.scope,
    );
    if (frontier !== null) flow!.attach(frontier, "positioned", "writer");
  } else items = yield* own(flow);
  return {
    items,
    proof:
      hop === null
        ? new Position(
            from.read,
            pathAt(contract, from.rest, step),
            null,
            true,
            from.writer,
            true,
            true,
          )
        : new Position(hop.read, 0, null, true, from.writer ?? hop.writer, true, true),
  };
}

/**
 * The contract position of a read (`advance`): a read occurrence's own, at no path; a property read's, its proof; a
 * key's (`length` steps), its own at a binding's root, else its proof; `null` for any other value or key, and outside
 * positions (`withoutPositions`).
 */
export function* positionOf(contract: Contract, owner: Owner): Work<Position | null> {
  const { program, solver } = contract.pass;
  if (!positions()) return null;
  if ("key" in owner) {
    const { key, length } = owner;
    if (length === 0) return new Position(keyPlace(key), 0, null, false, null, true, true);
    const path = isKeyId(key) ? null : keyPath(key);
    if (!positionable(contract, key, path)) return null;
    // #1668: the position chooses the route: its includer records what the route reads
    const { proof } = yield* solver.proven(positioned(contract, key, path));
    return proof instanceof Position ? proof : null;
  }
  const { value } = owner;
  if (program.occurrenceOf.has(value)) return new Position(value, 0, null, false, null, true, true);
  const projection = program.projOf.get(value);
  const chain = contract.chainOf(value);
  // (a chain whose first step passes no wrapper never does below: its reads are their own)
  if (
    projection === undefined ||
    chain === null ||
    contract.wrapperHop(chain.root, chain.first) === null
  )
    return null;
  // #1668: the position chooses the route: its includer records what the route reads
  const { proof } = yield* solver.proven(projected(contract, value, projection));
  return proof instanceof Position ? proof : null;
}

/**
 * A chain of property reads of a read (`a.q.r`: a projection by property steps down to a read occurrence), by its read
 * and its first step; `null` for any other value and a read itself. Once per value and pass, down from the nearest
 * value already known.
 */
export function chainOf(contract: Contract, value: PlaceId): ChainRoot | null {
  const { program } = contract.pass;
  const known = contract.chains.get(value);
  if (known !== undefined) return known;
  const pending: PlaceId[] = [];
  let below: ChainRoot | null = null;
  for (let at = value; ;) {
    const projection = program.projOf.get(at);
    if (projection === undefined || projection.step.op !== "property") {
      below = null;
      break;
    }
    const step = projection.step.key;
    pending.push(at);
    if (program.occurrenceOf.has(projection.owner)) {
      below = { root: projection.owner, first: step };
      pending.pop();
      contract.chains.set(at, below);
      contract.keep(1);
      break;
    }
    const owner = contract.chains.get(projection.owner);
    if (owner !== undefined) {
      below = owner;
      break;
    }
    at = projection.owner;
  }
  contract.keep(pending.length);
  for (const at of pending) contract.chains.set(at, below);
  return contract.chains.get(value) ?? below;
}

/** The steps of the path `rest` (a path id) and one `step` below it, made fresh. */
function stepsBelow(contract: Contract, rest: number, step: string): string[] {
  const steps = stepsOf(contract, rest);
  contract.keep(steps.length + 1);
  steps.push(step);
  return steps;
}

/**
 * A literal's step to the one read it holds there (`wrapperHop`), or `null`: its root holds objects that all
 * have `step` and nothing else; at `step` it holds one read of a binding, unguarded, marking nothing whatever the path
 * and naming no ingress, and nothing else there or below. So its value and contract at a path through `step` are that
 * read's at the rest (its value read at the read's own node, `node`, where it has one). Once per literal and step.
 */
export function literalHop(contract: Contract, literal: PlaceId, step: string): LoneRead | null {
  const memos = positionMemosOf(contract);
  const { program } = contract.pass;
  const memoKey = joinParts(literal, step);
  const known = memos.literalHops.get(memoKey);
  if (known !== undefined) return known;
  contract.keepText(memoKey.length);
  program.work.charge("invSteps");
  let found: LoneRead | null = null;
  const top = contract.literalIndex(literal).root;
  const objects = top.objects;
  const at = top.children.get(step);
  if (
    top.reads.length === 0 &&
    top.exact.length === 0 &&
    top.others.length === 0 &&
    !top.reference &&
    !top.empty &&
    objects !== null &&
    (objects.count.get(step) ?? 0) >= objects.list.length &&
    at !== undefined &&
    at.reads.length === 1 &&
    at.exact.length === 1 &&
    at.others.length === 0 &&
    at.objects === null &&
    !at.reference &&
    !at.empty &&
    at.terms.size === 0 &&
    at.children.size === 0
  ) {
    const own = at.reads[0]!;
    const exact = at.exact[0]!;
    if (
      own.value === exact.value &&
      !own.guarded &&
      marksNothing(contract, own.holder) &&
      own.ingress === undefined &&
      program.occurrenceOf.has(own.value) &&
      !program.projOf.has(own.value)
    ) {
      contract.keep(2);
      found = { read: own.value, node: exact.g?.node ?? null };
    }
  }
  memos.literalHops.set(memoKey, found);
  return found;
}
