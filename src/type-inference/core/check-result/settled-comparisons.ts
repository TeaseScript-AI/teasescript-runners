// Which adds of a receiver whose items settle its element when the script runs may fail their comparison with its
// earlier items (`AddCheckPlan`) as far as the checker knows: only these owe V30 §13's warning (#6090, r4-559).
import { familyOf, type ValueKind } from "../../../values/value-kinds.js";
import type { Answers } from "../answers.js";
import { keptSteps } from "../budget.js";
import type { FlowNode } from "../flow-graph/model.js";
import { REASON, type Item } from "../items.js";
import { propertyName, propertyStep } from "../projection-steps.js";
import type { AddCall } from "../slice-syntax/operand-rules.js";
import { outsideItem } from "./insertions.js";
import { nodeOf, type SliceIndex } from "./slice-index.js";

/**
 * What an add's items may hold at a path, over all calls: the families of its values but `null`, which settles nothing
 * and fits anywhere, `open` where they may hold any other, and what its objects' properties hold.
 */
interface Shape {
  readonly families: Set<ValueKind>;
  open: boolean;
  readonly fields: Map<string, Shape>;
}

const emptyShape = (): Shape => ({ families: new Set(), open: false, fields: new Map() });

export class SettledComparisons {
  readonly #shapes = new Map<AddCall, Shape>();

  constructor(
    private readonly answers: Answers,
    private readonly index: SliceIndex,
  ) {}

  /**
   * The live ones of a receiver's adds that may fail: another add, itself again, or its own batch may give the list an
   * item before it whose value at a path both hold is of another kind. `start` is the node of the receiver's `let`.
   */
  failing(adds: readonly AddCall[], start: FlowNode | undefined): ReadonlySet<AddCall> {
    const graph = this.answers.graph;
    const live = adds.filter((add) => graph.expressionAt(this.index.site(add))?.dead !== true);
    const all = emptyShape();
    for (const add of live) this.#join(all, this.#shapeOf(add));
    const found = new Set<AddCall>();
    for (const add of live) {
      const shape = this.#shapeOf(add);
      if (!this.#differ(shape, all)) continue;
      const before = this.#before(add, start);
      if (live.some((other) => this.#differ(shape, this.#shapeOf(other)) && before(other)))
        found.add(add);
    }
    return found;
  }

  /**
   * Whether another add, or itself, may add an item to the same list before `add` does. Code of another function or
   * block than the `let`'s counts as run before: the analysis does not answer when a block or a call runs.
   */
  #before(add: AddCall, start: FlowNode | undefined): (other: AddCall) => boolean {
    const { graph, dominators } = this.answers;
    const nodeAt = (one: AddCall): FlowNode | undefined => graph.expressionAt(this.index.site(one));
    const at = nodeAt(add);
    if (at === undefined || start === undefined || at.region !== start.region) return () => true;
    let between: ReturnType<Answers["between"]> | undefined;
    return (other) => {
      this.answers.messageWork(1);
      if (other === add && add.callee.property.name === "addAll") return true;
      const from = nodeAt(other);
      if (from === undefined || from.region !== at.region) return true;
      if (from !== at && dominators.dominates(from, at)) return true;
      if (between === undefined) between = this.answers.between(start, at);
      return between === null || (from === at ? between.again : between.passes(from));
    };
  }

  /**
   * An add's items, or its batch's elements, at each path they may hold, read once. The walk ends: a receiver publishes
   * only where its element is settled at every level above the slice's depth.
   */
  #shapeOf(add: AddCall): Shape {
    const known = this.#shapes.get(add);
    if (known !== undefined) return known;
    const root = emptyShape();
    this.#shapes.set(add, root);
    const node = nodeOf(this.answers, this.index, add.arguments[0].value);
    const batch = add.callee.property.name === "addAll" ? ["element"] : [];
    const pending: [Shape, readonly string[]][] = [[root, batch]];
    for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
      const [shape, path] = next;
      this.answers.messageWork(1);
      const { items, properties } = this.answers.valueAt(node, path);
      for (const item of items) {
        if (item.tag === "null" || item.tag === "empty" || onlyItsCalls(item, items)) continue;
        if (item.tag === "unknown" || outsideItem(item)) {
          shape.open = true;
          continue;
        }
        shape.families.add(familyOf(item.tag));
        // (an object come through a call may hold names the analysis does not list here)
        if (item.tag === "object" && (item.called === true || item.untypedParameter === true))
          shape.open = true;
      }
      if (shape.open) continue;
      for (const property of properties) {
        const field = emptyShape();
        shape.fields.set(propertyName(propertyStep(property)), field);
        pending.push([field, keptSteps(this.answers.work, path, [propertyStep(property)])]);
      }
    }
    return root;
  }

  /** Adds what `from` may hold to `into`. */
  #join(into: Shape, from: Shape): void {
    const pending: [Shape, Shape][] = [[into, from]];
    for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
      const [to, one] = next;
      this.answers.messageWork(1);
      for (const family of one.families) to.families.add(family);
      if (one.open) to.open = true;
      for (const [name, field] of one.fields) {
        let held = to.fields.get(name);
        if (held === undefined) to.fields.set(name, (held = emptyShape()));
        pending.push([held, field]);
      }
    }
  }

  /** Whether at a path both may hold a value, the two may be of different families. */
  #differ(one: Shape, other: Shape): boolean {
    const holds = (shape: Shape): boolean => shape.open || shape.families.size > 0;
    const pending: [Shape, Shape][] = [[one, other]];
    for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
      const [left, right] = next;
      this.answers.messageWork(1);
      if (!holds(left) || !holds(right)) continue;
      if (left.open || right.open || left.families.size > 1 || right.families.size > 1) return true;
      for (const family of left.families) if (!right.families.has(family)) return true;
      const [few, many] = left.fields.size < right.fields.size ? [left, right] : [right, left];
      for (const [name, field] of few.fields) {
        const same = many.fields.get(name);
        if (same !== undefined) pending.push([field, same]);
      }
    }
    return false;
  }
}

/**
 * Whether an unknown stands only for an untyped parameter's value at each of its several calls (`deferred` alone),
 * beside the kinds those calls pass, which the analysis joins there.
 */
function onlyItsCalls(item: Item, beside: readonly Item[]): boolean {
  return (
    item.tag === "unknown" &&
    item.reasons === REASON.deferred &&
    item.untypedParameter === true &&
    beside.some((other) => other.tag !== "unknown" && other.tag !== "empty")
  );
}
