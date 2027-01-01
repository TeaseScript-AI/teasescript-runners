import { listMethod } from "../../../list-methods.js";
import type { PlaceId } from "../../graph.js";
import type { Contract } from "../contract.js";
import { keptKey, keyOf, type Definition } from "../definitions.js";
import type { Callable, FlowNode } from "../flow-graph.js";
import { Retained, retainedModule } from "../retained/retained.js";

// Which changes of a variable may run before a read of it, and how often its list was reversed by then.

/** A change of a variable: where it stands, and the path below the variable that it changes. */
type Change = Pick<Definition, "node" | "place" | "path">;

/** A list method that moves elements: each but one that only adds, whose element stands last. */
interface Move extends Change {
  readonly how: string;
}

/** A variable's stores by the nodes of its own code that run them. */
interface StoreNodes {
  /** Those that may run at any time: a block's, or a call's the program does not name. */
  readonly anywhere: readonly Definition[];
  readonly at: ReadonlyMap<FlowNode, readonly (readonly Definition[])[]>;
  /** The nodes that one of the others may run before. */
  readonly after: ReadonlySet<FlowNode>;
}

interface OrderMemos {
  moves: ReadonlyMap<PlaceId, readonly Move[]> | null;
  /** Per list, its moves in the order they run, where each is a reversal that runs once; else `null`. */
  readonly reversals: Map<string, readonly Move[] | null>;
  readonly stores: Map<PlaceId, StoreNodes | null>;
  /** The nodes a read may come from without its variable given anew (`before`), and where each variable is given. */
  readonly before: Map<string, ReadonlySet<FlowNode>>;
  readonly anew: Map<PlaceId, ReadonlySet<FlowNode>>;
}

const ORDER = retainedModule<Contract, OrderMemos>("edit-order.ORDER", "weakMap");

function orderOf(contract: Contract): OrderMemos {
  let memos = ORDER().get(contract);
  if (memos === undefined)
    ORDER().set(
      contract,
      (memos = Retained.record<OrderMemos>("edit-order.ORDER[]", {
        moves: null,
        reversals: Retained.map("edit-order.reversals"),
        stores: Retained.map("edit-order.stores"),
        before: Retained.map("edit-order.before"),
        anew: Retained.map("edit-order.anew"),
      })),
    );
  return memos;
}

/**
 * Those of `stores`, all of `place`, that may run before the read at `node` (`null`: a read at no known node) with the
 * variable not given anew between them, the nearest first. One in a function stands where the variable's own code calls
 * it, one that a block may run anywhere.
 */
export function* storesBefore(
  contract: Contract,
  place: PlaceId,
  stores: readonly Definition[],
  node: FlowNode | null,
): Generator<Definition, void> {
  const { program, definitions } = contract.pass;
  const own = definitions.declaringCallable(place);
  const nodes = storeNodes(contract, place, own, stores);
  const reads =
    node === null || own === null || program.blockReachable(node)
      ? null
      : nodesIn(contract, own, node);
  if (nodes === null || reads === null) return yield* stores;
  yield* nodes.anywhere;
  if (!reads.some((read) => nodes.after.has(read))) return;
  const told = new Set<readonly Definition[]>();
  for (const each of backFrom(contract, place, reads))
    for (const group of nodes.at.get(each) ?? [])
      if (!told.has(group)) {
        told.add(group);
        yield* group;
      }
}

function storeNodes(
  contract: Contract,
  place: PlaceId,
  own: Callable | null,
  stores: readonly Definition[],
): StoreNodes | null {
  if (own === null) return null;
  const memo = orderOf(contract).stores;
  const known = memo.get(place);
  if (known !== undefined) return known;
  const { program } = contract.pass;
  const anywhere = Retained.array<Definition>("edit-order.anywhere");
  const at = Retained.map<FlowNode, Definition[][]>("edit-order.at");
  const called = new Map<Callable, Definition[]>();
  for (const d of stores) {
    program.work.charge("invSteps");
    const callable = program.callableAt(d.node);
    if (callable === null || program.blockReachable(d.node)) anywhere.push(d);
    else if (callable === own) put(at, d.node, [d]);
    else put(called, callable, d);
  }
  for (const group of called.values()) {
    const nodes = nodesIn(contract, own, group[0]!.node);
    if (nodes === null) anywhere.push(...group);
    else for (const node of nodes) put(at, node, group);
  }
  const anew = givenAnew(contract, place);
  const after = Retained.set<FlowNode>("edit-order.after");
  const waiting: FlowNode[] = [];
  for (const node of at.keys()) waiting.push(...program.flow.successors(node));
  for (let each = waiting.pop(); each !== undefined; each = waiting.pop()) {
    program.work.charge("invSteps");
    if (after.has(each)) continue;
    after.add(each);
    if (!anew.has(each)) waiting.push(...program.flow.successors(each));
  }
  const made = Retained.record<StoreNodes>("edit-order.stores[]", { anywhere, at, after });
  memo.set(place, made);
  return made;
}

/** The nodes before `from` on the ways on which `place` is not given anew, the nearest first along each way. */
function* backFrom(
  contract: Contract,
  place: PlaceId,
  from: readonly FlowNode[],
): Generator<FlowNode, void> {
  const { program } = contract.pass;
  const anew = givenAnew(contract, place);
  const seen = new Set<FlowNode>();
  const waiting = from.flatMap((node) => program.flow.predecessors(node));
  for (let next = 0; next < waiting.length; next += 1) {
    const each = waiting[next]!;
    program.work.charge("invSteps");
    if (seen.has(each)) continue;
    seen.add(each);
    yield each;
    if (!anew.has(each)) waiting.push(...program.flow.predecessors(each));
  }
}

/** Whether a change may run before the read at `node`, as `storesBefore` says of a store. */
export function runsBefore(contract: Contract, change: Change, node: FlowNode | null): boolean {
  const { program, definitions } = contract.pass;
  if (node === null) return true;
  const own = definitions.declaringCallable(change.place);
  if (own === null || program.blockReachable(change.node) || program.blockReachable(node))
    return true;
  const changes = nodesIn(contract, own, change.node);
  const reads = nodesIn(contract, own, node);
  if (changes === null || reads === null) return true;
  return reads.some((read) =>
    changes.some((each) => comesBefore(contract, change.place, each, read)),
  );
}

/** Whether a way leads from `from` to `to` on which `place` is not given anew: from the nodes' order, else by walk. */
function comesBefore(contract: Contract, place: PlaceId, from: FlowNode, to: FlowNode): boolean {
  const { program } = contract.pass;
  program.work.charge("invSteps", 1 + to.loops.length);
  const ordered =
    program.flow.jumps.length === 0 && !to.loops.some((loop) => from.loops.includes(loop));
  if (ordered && program.dom.dominates(to, from)) return false;
  const anew = givenAnew(contract, place);
  if (ordered && program.dom.dominates(from, to) && anew.size === 1)
    if (program.dom.dominates([...anew][0]!, from)) return true;
  const memo = orderOf(contract).before;
  const key = `${place} ${to.id}`;
  let nodes = memo.get(key);
  if (nodes === undefined) {
    const made = Retained.set<FlowNode>("edit-order.before[]");
    for (const node of backFrom(contract, place, [to])) made.add(node);
    memo.set(key, (nodes = made));
  }
  return nodes.has(from);
}

/** Where `own`'s code runs the code at `node`: there, or at its calls that lead to it; `null` where that is not known. */
function nodesIn(contract: Contract, own: Callable, node: FlowNode): readonly FlowNode[] | null {
  const { program } = contract.pass;
  const found: FlowNode[] = [];
  const asked = new Set<Callable>();
  const waiting = [node];
  for (let each = waiting.pop(); each !== undefined; each = waiting.pop()) {
    program.work.charge("ownerSteps");
    const callable = program.callableAt(each);
    if (callable === own) found.push(each);
    else if (callable === null || callable.kind === "file") return null;
    else if (!asked.has(callable)) {
      asked.add(callable);
      for (const site of program.flow.sitesOf(callable)) waiting.push(site.callIn);
    }
  }
  return found;
}

/** The nodes where a variable is given a value whole. */
function givenAnew(contract: Contract, place: PlaceId): ReadonlySet<FlowNode> {
  const memo = orderOf(contract).anew;
  let nodes = memo.get(place);
  if (nodes === undefined) {
    const whole = (contract.pass.definitions.byKey.get(keyOf(place, [])) ?? []).filter(
      (d) => d.kind === "whole" && !d.weak,
    );
    contract.pass.program.work.charge("invSteps", whole.length);
    const made = Retained.set<FlowNode>("edit-order.anew[]");
    for (const d of whole) made.add(d.node);
    memo.set(place, (nodes = made));
  }
  return nodes;
}

/**
 * How many whole reversals surely ran on the list at `path` below `place` before the read at `node`; `null` where that
 * is not known, or where another change may have moved its elements.
 */
export function reversalsBefore(
  contract: Contract,
  place: PlaceId,
  path: readonly string[],
  node: FlowNode,
): number | null {
  const { program } = contract.pass;
  const moves = movesOf(contract).get(place) ?? [];
  if (moves.length === 0) return 0;
  const memo = orderOf(contract).reversals;
  const key = keptKey(program.work, place, path);
  let ordered = memo.get(key);
  if (ordered === undefined) memo.set(key, (ordered = onceInOrder(contract, place, moves, path)));
  if (ordered !== null && program.callableAt(node) === program.callableAt(ordered[0]!.node)) {
    let low = 0;
    for (let high = ordered.length; low < high;) {
      program.work.charge("invSteps");
      const middle = (low + high) >> 1;
      if (program.dom.dominates(ordered[middle]!.node, node)) low = middle + 1;
      else high = middle;
    }
    const next = ordered[low];
    if (next === undefined || program.dom.dominates(node, next.node)) return low;
  }
  const near = moves.some((move) => samePath(move.path, path) && runsBefore(contract, move, node));
  return near ? null : 0;
}

/**
 * The moves of the list at `path` in the order they run, where each is its reversal and runs once for each time that
 * the list, given at one node alone, is given; else `null`.
 */
function onceInOrder(
  contract: Contract,
  place: PlaceId,
  moves: readonly Move[],
  path: readonly string[],
): readonly Move[] | null {
  const { program, definitions } = contract.pass;
  const own = moves.filter((move) => samePath(move.path, path));
  program.work.charge("invSteps", 2 * moves.length);
  const nodes = new Set<FlowNode>();
  for (let length = 0; length <= path.length; length += 1)
    for (const d of definitions.byKey.get(keyOf(place, path.slice(0, length))) ?? []) {
      program.work.charge("invSteps");
      if (d.kind === "whole") nodes.add(d.node);
    }
  const [given] = nodes;
  if (own.length === 0 || given === undefined || nodes.size > 1) return null;
  if (program.flow.jumps.length > 0) return null;
  const callable = definitions.declaringCallable(place);
  const ordered = own.toSorted((a, b) => program.position(a.node) - program.position(b.node));
  return ordered.every(
    ({ how, node, path: { length } }, at) =>
      how === "reverse" &&
      length === path.length &&
      node.loops.length === given.loops.length &&
      callable !== null &&
      program.callableAt(node) === callable &&
      !program.blockReachable(node) &&
      (at === 0 || program.dom.dominates(ordered[at - 1]!.node, node)),
  )
    ? ordered
    : null;
}

/** Whether one of two paths begins with the other. */
function samePath(a: readonly string[], b: readonly string[]): boolean {
  for (let at = 0; at < a.length && at < b.length; at += 1) if (a[at] !== b[at]) return false;
  return true;
}

function movesOf(contract: Contract): ReadonlyMap<PlaceId, readonly Move[]> {
  const memos = orderOf(contract);
  if (memos.moves !== null) return memos.moves;
  const { program } = contract.pass;
  const moves = Retained.map<PlaceId, Move[]>("edit-order.moves");
  for (const c of program.constraints) {
    program.work.charge("invSteps");
    if (c.kind !== "operation" || c.receiver === null) continue;
    const { changes } = listMethod(c.contract.name) ?? {};
    if (changes === undefined || changes === "adds") continue;
    const { root, path } = program.targetRoot(program.occurrenceOf.get(c.receiver) ?? c.receiver);
    const node = program.effectNode(c.site);
    if (node !== null) put(moves, root, { place: root, node, path, how: c.contract.name });
  }
  memos.moves = moves;
  return moves;
}

export function put<K, T>(map: Map<K, T[]>, key: K, entry: T): void {
  const list = map.get(key);
  if (list === undefined) map.set(key, [entry]);
  else list.push(entry);
}
