import type { Expression } from "../../../ast.js";
import type { PlaceId } from "../../graph.js";
import type { CorePass } from "../answers.js";
import { joinParts, keepText, keptParts } from "../budget.js";
import {
  concatenated,
  each,
  joined,
  mapped,
  passing,
  sliced,
  some,
  steps,
} from "../charged-iteration.js";
import { keyOf, type Definition } from "../definitions.js";
import type { FlowNode, NamingNode } from "../flow-graph.js";
import { projectionKind, siteKey } from "../program.js";
import type { Work } from "../solver.js";
import type { NarrowingEvents } from "./events.js";
import { lowerBound } from "./statement-tree.js";
import {
  literalOf,
  locationOf,
  type NarrowingIndex,
  type PathStep,
  type StablePath,
} from "./narrowings.js";

/**
 * A held selector (`[@i]`) of a carried path and the node its value is read at, once per binding and node: it keeps
 * that point until a cell takes it, and crosses a store of its binding only as the one literal it holds there; a join's
 * way reads an open one at its own node (`onWay`; design round 1 of #4006, comment 53163, clause 1).
 */
interface Held {
  readonly place: PlaceId;
  readonly at: FlowNode;
}

export interface Carried {
  readonly root: PlaceId;
  readonly steps: readonly PathStep[];
  readonly held: readonly Held[];
}

/**
 * Where a carried path's value at a node comes from (`ProofTransport.supply`): a read and the path continuing there, or
 * the nodes a join's ways are asked at, with the path they are asked.
 */
export type Supply =
  | {
      readonly kind: "read";
      readonly value: PlaceId;
      readonly read: FlowNode;
      readonly carried: Carried;
      /** Where an index selected one of the literal cells the walk descended, the steps left below them all. */
      readonly indexedCellRest?: number;
    }
  | { readonly kind: "ways"; readonly ways: readonly FlowNode[]; readonly carried: Carried };

/** An object or dict literal's cells (`ProofTransport.#cellsOf`): each name's or key's last entry, the last computed key. */
interface Cells {
  readonly last: ReadonlyMap<string, { readonly value: Expression; readonly at: number }>;
  readonly computed: number;
}

/** A stretch of whole copies (`ProofTransport.#origin`): the read it begins at and the steps its sources add. */
interface Origin {
  readonly value: PlaceId;
  readonly read: FlowNode;
  readonly root: PlaceId;
  readonly steps: Steps | null;
}

/** Steps kept as a shared prefix and its last step, so a stretch's origins share their tails (clause 5). */
interface Steps {
  readonly before: Steps | null;
  readonly step: PathStep;
  readonly length: number;
}

/** No steps: a stretch's link whose source is its binding itself. */
const NO_STEPS: Steps | null = null;

/** A binding's literal asked at a node (`ProofTransport.#heldLiteral`), waiting on the ways of its join. */
interface AskedLiteral {
  readonly key: string;
  readonly node: FlowNode;
  readonly before: boolean;
  /** The ways not yet agreed with, `null` until looked up. */
  ways: AskedLiteral[] | null;
  /** The literal the other ways hold, `null` before the first. */
  agreed: string | null;
}

/**
 * #4006: the edges a type test's proof travels to a read (design round 1, comment 53163, clauses 1, 2 and 5): an
 * untouched stretch of copies once for every path below it, the dominating store of the path or a prefix, a literal's
 * cell at a fixed or known held selector, else the ways of the join a store on one way meets; a store on a way that
 * exits meets none, so nothing is carried past it (#4904). It proves nothing itself: `Values.proofAlong` asks.
 */
export class ProofTransport {
  /** Per node, binding and first step's label, the stretch of whole copies it reads through (`#origin`), `null` for none. */
  readonly #origins = new Map<string, Origin | null>();
  /** Per object or dict literal, its cells (`#cellsOf`). */
  readonly #cells = new Map<PlaceId, Cells>();
  /** Per binding and node, the literal it holds there on every live way (`#heldLiteral`), `null` for none. */
  readonly #literals = new Map<string, string | null>();
  readonly #joins = new Map<FlowNode, FlowNode | null>();
  readonly #jumps = new Map<FlowNode, (FlowNode | null)[]>();

  public constructor(
    readonly pass: CorePass,
    readonly index: NarrowingIndex,
    readonly events: NarrowingEvents,
  ) {}

  /**
   * The node naming a read, `null` where the place is no read of a stable path at its own expression: only a binding's
   * occurrence, an index's (`a[0]`, `a[i]`) or a property's or a selection's (`.last`) read is one; a loop's visit, a
   * dict's value, an element or a length borrows its owner's node and answers by itself (clause 1).
   */
  public readNode(value: PlaceId): NamingNode | null {
    const { program } = this.pass;
    program.work.charge("eventSteps");
    const projection = program.projOf.get(value);
    if (projection !== undefined) {
      const kind = projection.step.op === "index" ? "index" : projectionKind(projection.step);
      if (kind !== "index" && kind !== "property" && kind !== "selection") return null;
    }
    const read = program.nameNode(value);
    const site = program.ownPlaces[value]?.site ?? null;
    const span = read?.expression?.span;
    if (read === null || read.span === null || site === null || span === undefined) return null;
    return span.start.offset === site.start && span.end.offset === site.end ? read : null;
  }

  /** The path a read and a consumer's steps below it name (`NarrowingIndex.pathAt`), its held selectors read there. */
  public carry(
    read: NamingNode,
    below: { readonly length: number; at(index: number): string | undefined },
  ): Carried | null {
    const { work } = this.pass.program;
    work.charge("eventSteps");
    const path = this.index.pathAt(read, below);
    if (path === null || some(work, "eventSteps", path.steps, (step) => step.kind === "element"))
      return null;
    return { root: path.root, steps: path.steps, held: this.#heldAt(path.steps, read, []) };
  }

  public text(carried: Carried): string {
    const { work } = this.pass.program;
    work.charge("eventSteps");
    const location = locationOf({ root: carried.root, steps: carried.steps }, work);
    if (carried.held.length === 0) return location;
    const points = mapped(
      work,
      "eventSteps",
      carried.held,
      (held) => `${held.place}@${held.at.id}`,
    );
    const text = joined(work, "eventSteps", points, ",");
    keepText(work, text.length);
    return joinParts(location, text);
  }

  /** `carried` asked at a join's way: each held selector read at `way`, which `supply` found it keeps its value to. */
  public onWay(carried: Carried, way: FlowNode): Carried {
    const { work } = this.pass.program;
    work.charge("eventSteps");
    if (carried.held.length === 0) return carried;
    return { ...carried, held: this.#heldAt(carried.steps, way, []) };
  }

  /**
   * Where the value at `carried` at `node` comes from, `null` for none: a stretch of untouched whole copies, else the
   * deepest store of the path or a prefix dominating the node (`before`: not at the node) with no event of the path
   * between, its held selectors as the literals they hold where none of it holds (`#resolved`), else a join's ways
   * (`#ways`).
   */
  public *supply(carried: Carried, node: FlowNode, before: boolean): Work<Supply | null> {
    const { program } = this.pass;
    program.work.charge("eventSteps");
    if (before) {
      const first = carried.steps[0];
      const origin = yield* this.#origin(
        node,
        carried.root,
        first === undefined ? null : this.index.filterLabel(first),
      );
      if (origin !== null) {
        // (held selectors are asked once over the whole stretch, from its first read to their points)
        const settled = yield* this.#settled(carried.steps, carried.held, origin.read);
        if (settled === null) return null;
        return {
          kind: "read",
          value: origin.value,
          read: origin.read,
          carried: {
            root: origin.root,
            steps: this.#joined(origin.steps, settled.steps),
            held: settled.held,
          },
        };
      }
    }
    const store = yield* this.events.reachingStore(carried, node, true, before);
    if (store !== null && store.word === null)
      return yield* this.#edge(store.def, carried, store.rest);
    // (a held selector's value is the one at its point, so a store to its binding before that point decides nothing:
    // the path asked again with each one as the literal it holds there, the edge carrying them as read, `#settled`)
    const resolved = yield* this.#resolved(carried);
    const again =
      resolved === null ? store : yield* this.events.reachingStore(resolved, node, true, before);
    if (resolved !== null && again !== null && again.word === null)
      return yield* this.#edge(again.def, carried, again.rest);
    // (the ways asked with the held selectors as read first, so their reads' tests of them answer)
    const ways = store === null ? null : yield* this.#ways(carried, store, node);
    return (
      ways ??
      (resolved === null || again === null
        ? null
        : yield* this.#ways(resolved, again, node, carried))
    );
  }

  /**
   * `supply`'s join: where `store` fails on a way (`branch`), the live ways of the highest join after the path's last
   * store, untouched from the join on, each asked at the branch point where its region leaves the path untouched, else
   * at its end, with `asRead`'s held selectors as read where unchanged from the join (`#settled`); `null` for any other
   * failing condition (a call, a loop, a handler, a boundary holds on every way).
   */
  *#ways(
    carried: Carried,
    store: { readonly def: Definition; readonly word: string | null },
    node: FlowNode,
    asRead = carried,
  ): Work<Supply | null> {
    const { program } = this.pass;
    program.work.charge("eventSteps");
    if (store.word !== "branch") return null;
    const path: StablePath = { root: carried.root, steps: carried.steps };
    const last = this.#lastStore(path, store.def.node, node);
    const join = last === null ? null : this.#joinAfter(node, last);
    if (join === null || !(yield* this.events.untouchedAfter(path, join, node))) return null;
    // (a way whose own region holds no event of the path is asked at the branch point, which it leaves the path as;
    // any other way at its end)
    const branch = program.dom.idom(join);
    if (branch === null) return null;
    const ways: FlowNode[] = [];
    const asked = new Set<FlowNode>();
    for (const at of each(program.work, "eventSteps", program.flow.predecessors(join))) {
      if (!program.liveWay(at, join)) continue;
      // (a way the join dominates comes back round a loop: no proof waits on its own loop)
      if (program.dom.dominates(join, at)) return null;
      const entry = this.#wayEntry(branch, at);
      const way = entry === null || (yield* this.events.untouchedUnder(path, entry)) ? branch : at;
      if (asked.has(way)) continue;
      asked.add(way);
      ways.push(way);
    }
    if (ways.length === 0) return null;
    const settled =
      asRead === carried ? null : yield* this.#settled(asRead.steps, asRead.held, join);
    return {
      kind: "ways",
      ways,
      carried: settled === null ? carried : { ...settled, root: carried.root },
    };
  }

  /** Where `at`'s way begins: the child of `branch` on `at`'s dominator chain, `null` where `at` is the branch. */
  #wayEntry(branch: FlowNode, at: FlowNode): FlowNode | null {
    const { program } = this.pass;
    program.work.charge("eventSteps");
    for (let node = at; node !== branch;) {
      program.work.charge("eventSteps");
      const up = program.dom.idom(node);
      if (up === null || up === node) return null;
      if (up === branch) return node;
      node = up;
    }
    return null;
  }

  /**
   * The position of the last store of `path`'s key or a prefix's after `from` and before `node`, a binary search per
   * list; `null` for none (the failing event a selector's write).
   */
  #lastStore(path: StablePath, from: FlowNode, node: FlowNode): number | null {
    const { program, lists, definitions } = this.pass;
    const work = program.work;
    work.charge("eventSteps");
    const { key } = this.index.dependenciesOf(path);
    const low = program.position(from);
    const high = program.position(node);
    let last: number | null = null;
    const sources: (readonly number[])[] = [lists.eventList(key)];
    for (const prefix of each(work, "eventSteps", definitions.stored.above(key, false)))
      sources.push(lists.definitionsOf(prefix).eventPositions);
    for (const positions of each(work, "eventSteps", sources)) {
      const index = lowerBound(work, positions, high) - 1;
      const at = index < 0 ? undefined : positions[index];
      if (at !== undefined && at > low && (last === null || at > last)) last = at;
    }
    return last;
  }

  /**
   * The highest join on `node`'s dominator chain (a node two live ways enter) after `position`: where the way of a
   * store there meets the others. The joins above each join are kept as jumps of 2^i joins, so a chain of n joins is
   * searched in log n jumps, each kept once per pass (clause 2's cost).
   */
  #joinAfter(node: FlowNode, position: number): FlowNode | null {
    const { program } = this.pass;
    program.work.charge("eventSteps");
    let join = this.#nearestJoin(node);
    if (join === null || program.position(join) <= position) return null;
    for (let level = this.#levels(join) - 1; level >= 0; level -= 1) {
      program.work.charge("eventSteps");
      const up = this.#jump(join, level);
      if (up !== null && program.position(up) > position) join = up;
    }
    return join;
  }

  /** The number of jump levels kept above `join`: its jumps of 2^i joins for each `i` below it. */
  #levels(join: FlowNode): number {
    this.pass.program.work.charge("eventSteps");
    let level = 0;
    while (this.#jump(join, level) !== null) level += 1;
    return level;
  }

  /** The join 2^`level` joins above `join` on its dominator chain, else `null`; each made once. */
  // DEPTH: one frame per level below `level`, and a level is below the binary logarithm of the chain's joins
  #jump(join: FlowNode, level: number): FlowNode | null {
    const { program } = this.pass;
    program.work.charge("eventSteps");
    let jumps = this.#jumps.get(join);
    if (jumps === undefined) this.#jumps.set(join, (jumps = []));
    if (level < jumps.length) return jumps[level]!;
    for (let at = jumps.length; at <= level; at += 1) {
      program.work.charge("eventSteps");
      const below = at === 0 ? null : jumps[at - 1]!;
      if (at > 0 && below === null) {
        jumps.push(null);
        continue;
      }
      const idom = at === 0 ? program.dom.idom(join) : null;
      jumps.push(
        at === 0
          ? idom === null || idom === join
            ? null
            : this.#nearestJoin(idom)
          : this.#jump(below!, at - 1),
      );
    }
    return jumps[level]!;
  }

  /** The nearest join at or above `node` on its dominator chain, kept for each node the walk passes. */
  #nearestJoin(node: FlowNode): FlowNode | null {
    const { program } = this.pass;
    program.work.charge("eventSteps");
    const passed: FlowNode[] = [];
    let found: FlowNode | null = null;
    for (let at: FlowNode | null = node; at !== null;) {
      program.work.charge("eventSteps");
      const known = this.#joins.get(at);
      if (known !== undefined) {
        found = known;
        break;
      }
      passed.push(at);
      let live = 0;
      for (const way of each(program.work, "eventSteps", program.flow.predecessors(at)))
        if (program.liveWay(way, at)) live += 1;
      if (live > 1) {
        found = at;
        break;
      }
      const up: FlowNode | null = program.dom.idom(at);
      at = up === at ? null : up;
    }
    for (const at of each(program.work, "eventSteps", passed)) this.#joins.set(at, found);
    return found;
  }

  /**
   * The read a store's value hands the rest of the path to: a stable read, the rest below its own path; a list,
   * dict or object literal's cell, nested, at a fixed or known held selector, the rest below the cell's value where
   * that is a stable read; `null` for anything else, code it runs or an open selector included (clause 2). A held
   * selector of the rest crosses a store of its binding between that read and its point as its literal (`#settled`).
   */
  *#edge(d: Definition, carried: Carried, rest: number): Work<Supply | null> {
    const { work } = this.pass.program;
    work.charge("eventSteps");
    let value = d.value!;
    let steps = sliced(work, "eventSteps", carried.steps, carried.steps.length - rest);
    let indexedCell = false;
    for (let step = steps[0]; step !== undefined; step = steps[0]) {
      work.charge("eventSteps");
      if (!this.#literal(value)) break;
      const cell = this.#cell(value, yield* this.#selector(step, carried.held));
      if (cell === null) return null;
      indexedCell ||= step.kind === "fixed" || step.kind === "variable";
      value = cell;
      steps = sliced(work, "eventSteps", steps, 1);
    }
    const read = this.readNode(value);
    const own = read === null ? null : this.index.pathAt(read);
    if (
      read === null ||
      own === null ||
      some(work, "eventSteps", own.steps, (step) => step.kind === "element")
    )
      return null;
    const settled = yield* this.#settled(steps, this.#heldOf(carried.held, steps), read);
    if (settled === null) return null;
    return {
      kind: "read",
      value,
      read,
      ...(indexedCell ? { indexedCellRest: settled.steps.length } : {}),
      carried: {
        root: own.root,
        steps: concatenated(work, "eventSteps", [own.steps, settled.steps]),
        held: this.#heldAt(own.steps, read, settled.held),
      },
    };
  }

  /** `carried` with each held selector that holds a fixed index or key as that step (`#selector`), `null` where none does. */
  *#resolved(carried: Carried): Work<Carried | null> {
    const { work } = this.pass.program;
    work.charge("eventSteps");
    if (carried.held.length === 0) return null;
    const places = new Set<PlaceId>();
    for (const one of each(work, "eventSteps", carried.held)) places.add(one.place);
    return yield* this.#fixed(carried, places);
  }

  /**
   * `steps` and their held selectors carried up to `from`: one whose binding a store changes between `from` and a
   * point of it is taken as the literal it holds there (`#selector`); `null` where it holds none.
   */
  *#settled(
    steps: readonly PathStep[],
    held: readonly Held[],
    from: FlowNode,
  ): Work<Carried | null> {
    const { work } = this.pass.program;
    work.charge("eventSteps");
    const moved = new Set<PlaceId>();
    for (const one of each(work, "eventSteps", held))
      if (!(yield* this.#unchanged([one], from))) moved.add(one.place);
    const carried: Carried = { root: -1, steps, held };
    if (moved.size === 0) return carried;
    const fixed = yield* this.#fixed(carried, moved);
    return fixed === null || some(work, "eventSteps", fixed.held, (one) => moved.has(one.place))
      ? null
      : fixed;
  }

  /** `carried` with each held selector of `places` that holds a literal (`#selector`) as that fixed step, `null` for none. */
  *#fixed(carried: Carried, places: ReadonlySet<PlaceId>): Work<Carried | null> {
    const { work } = this.pass.program;
    work.charge("eventSteps");
    const texts = new Map<PlaceId, string>();
    for (const place of each(work, "eventSteps", [...places])) {
      const text = yield* this.#selector({ kind: "variable", place }, carried.held);
      if (text !== null) texts.set(place, text);
    }
    if (texts.size === 0) return null;
    return {
      root: carried.root,
      steps: mapped(work, "eventSteps", carried.steps, (step) =>
        step.kind === "variable" && texts.has(step.place)
          ? { kind: "fixed", text: texts.get(step.place)! }
          : step,
      ),
      held: passing(work, "eventSteps", carried.held, (one) => !texts.has(one.place)),
    };
  }

  /**
   * What selects a literal's cell at `step`: a property's name, a fixed index's or key's text, a held selector's
   * where its binding holds one common literal at all its points, on every live way (`#heldLiteral`), else `null` (an
   * open selector).
   */
  *#selector(step: PathStep, held: readonly Held[]): Work<string | null> {
    const { program } = this.pass;
    program.work.charge("eventSteps");
    if (step.kind === "property") return `name:${step.name}`;
    if (step.kind === "fixed") return step.text;
    if (step.kind !== "variable") return null;
    let text: string | null = null;
    for (const { place, at } of each(program.work, "eventSteps", held)) {
      if (place !== step.place) continue;
      const key = yield* this.#heldLiteral(place, at, true);
      if (key === null || (text !== null && text !== key)) return null;
      text = key;
    }
    return text;
  }

  /** The key (`literalOf`) of the one literal the binding `place` holds as it is read at `read`, `null` for none. */
  public heldAt(place: PlaceId, read: FlowNode): Work<string | null> {
    this.pass.program.work.charge("eventSteps");
    return this.#heldLiteral(place, read, true);
  }

  /**
   * The literal `place` holds at `at` on every live way into it, `null` for none: its dominating store's (`before`: not
   * at `at`) where no event of the binding comes between, else the one each of a join's ways holds (`#ways`). Once per
   * binding and node, on an explicit stack: the way a sibling condition leaves untouched reaches the join before it, so
   * as many wait as the script has conditions in a row or nested. Each way ends before its join: none waits on itself.
   */
  *#heldLiteral(place: PlaceId, at: FlowNode, before: boolean): Work<string | null> {
    const { work } = this.pass.program;
    const asked = (node: FlowNode, early: boolean): AskedLiteral => ({
      key: keptParts(work, place, node.id, early ? "before" : "at"),
      node,
      before: early,
      ways: null,
      agreed: null,
    });
    const first = asked(at, before);
    const pending = [first];
    for (const _ of steps(work, "eventSteps", () => pending.length > 0)) {
      const top = pending.at(-1)!;
      if (this.#literals.has(top.key)) {
        pending.pop();
        continue;
      }
      if (top.ways === null) {
        const held = yield* this.#storedOrWays(place, top.node, top.before);
        if (held === null || typeof held === "string") {
          this.#literals.set(top.key, held);
          continue;
        }
        top.ways = mapped(work, "eventSteps", held, (way) => asked(way, false));
      }
      const way = top.ways.at(-1);
      if (way === undefined) {
        this.#literals.set(top.key, top.agreed);
        continue;
      }
      const one = this.#literals.get(way.key);
      if (one === undefined) pending.push(way);
      else if (one === null || (top.agreed !== null && top.agreed !== one))
        this.#literals.set(top.key, null);
      else {
        top.agreed = one;
        top.ways.pop();
      }
    }
    return this.#literals.get(first.key) ?? null;
  }

  /**
   * What `#heldLiteral` rests on at `at`: the literal of the binding's dominating store, the ways of the join that a
   * store on one way meets, else `null`.
   */
  *#storedOrWays(
    place: PlaceId,
    at: FlowNode,
    before: boolean,
  ): Work<string | readonly FlowNode[] | null> {
    const path: StablePath = { root: place, steps: [] };
    const store = yield* this.events.reachingStore(path, at, false, before);
    if (store === null) return null;
    if (store.word === null) return this.#literalText(store.def.value!);
    const supply = yield* this.#ways({ ...path, held: [] }, store, at);
    return supply?.kind === "ways" ? supply.ways : null;
  }

  /** A store's value as a selector's text: an index or key literal's, else `null`. */
  #literalText(value: PlaceId): string | null {
    const { program } = this.pass;
    program.work.charge("eventSteps");
    const site = program.ownPlaces[value]?.site;
    const expression =
      site === null || site === undefined ? undefined : program.exprAt(site)?.expression;
    return expression === undefined ? null : (literalOf(expression, program.work)?.key ?? null);
  }

  #literal(value: PlaceId): boolean {
    const { program } = this.pass;
    program.work.charge("eventSteps");
    const place = program.ownPlaces[value];
    return (
      place?.kind.kind === "value" &&
      place.site !== null &&
      (place.kind.node === "listLiteral" ||
        place.kind.node === "dictLiteral" ||
        place.kind.node === "objectLiteral")
    );
  }

  /**
   * A literal's value (`#literal`) at a selector (`#selector`): a list literal's element at a fixed number, a dict
   * literal's last entry of the key where no computed key comes after it (V30's dictionaries: a later entry replaces an
   * earlier one), an object literal's last property of the name; `null` where it has no such cell or the selector is
   * open.
   */
  #cell(value: PlaceId, selector: string | null): PlaceId | null {
    const { program } = this.pass;
    program.work.charge("eventSteps");
    const site = program.ownPlaces[value]!.site!;
    const expression = program.exprAt(site)?.expression;
    let cell: Expression | undefined;
    if (selector === null) return null;
    if (expression?.kind === "listLiteral" && selector.startsWith("number:"))
      cell = expression.elements[Number(selector.slice("number:".length))];
    else {
      const cells =
        expression?.kind === "dictLiteral" && selector.startsWith("string:")
          ? this.#cellsOf(value, expression.entries, (entry) => this.#keyOf(entry.key))
          : expression?.kind === "objectLiteral" && selector.startsWith("name:")
            ? this.#cellsOf(
                value,
                expression.properties,
                (property) => `name:${property.name.name}`,
              )
            : null;
      const last = cells?.last.get(selector);
      if (last !== undefined && last.at > cells!.computed) cell = last.value;
    }
    if (cell === undefined) return null;
    return (
      program.placeBySite.get(
        siteKey({ file: site.file, start: cell.span.start.offset, end: cell.span.end.offset }),
      ) ?? null
    );
  }

  /** A dict entry's key as a selector's text, `null` for a computed key no literal gives. */
  #keyOf(key: Expression): string | null {
    return literalOf(key, this.pass.program.work)?.key ?? null;
  }

  /**
   * An object or dict literal's last value of each property name or key (`selector`) and the position of its last
   * computed key, which any key may equal (`-1` for none); made once per literal, a charged step per cell.
   */
  #cellsOf<T extends { readonly value: Expression }>(
    literal: PlaceId,
    cells: readonly T[],
    selector: (cell: T) => string | null,
  ): Cells {
    this.pass.program.work.charge("eventSteps");
    const known = this.#cells.get(literal);
    if (known !== undefined) return known;
    const last = new Map<string, { readonly value: Expression; readonly at: number }>();
    let computed = -1;
    let at = 0;
    for (const cell of each(this.pass.program.work, "eventSteps", cells)) {
      const text = selector(cell);
      if (text === null) computed = at;
      else last.set(text, { value: cell.value, at });
      at += 1;
    }
    const made: Cells = { last, computed };
    this.#cells.set(literal, made);
    return made;
  }

  /** The held selectors of `steps`, read at `read`, after those kept from a consumer's path; each binding and point once. */
  #heldAt(steps: readonly PathStep[], read: FlowNode, kept: readonly Held[]): readonly Held[] {
    const { work } = this.pass.program;
    work.charge("eventSteps");
    const held = [...each(work, "eventSteps", kept)];
    const known = new Set(mapped(work, "eventSteps", kept, (one) => `${one.place}@${one.at.id}`));
    for (const step of each(work, "eventSteps", steps))
      if (step.kind === "variable" && !known.has(`${step.place}@${read.id}`)) {
        known.add(`${step.place}@${read.id}`);
        held.push({ place: step.place, at: read });
      }
    return held;
  }

  /** The held selectors whose bindings `steps` hold, a consumer's rest below a store's target, each once. */
  #heldOf(held: readonly Held[], steps: readonly PathStep[]): readonly Held[] {
    const { work } = this.pass.program;
    work.charge("eventSteps");
    const places = new Set<PlaceId>();
    for (const step of each(work, "eventSteps", steps))
      if (step.kind === "variable") places.add(step.place);
    return places.size === 0
      ? []
      : passing(work, "eventSteps", held, (one) => places.has(one.place));
  }

  /** Whether `from` dominates each held selector's point and no store of its binding comes between. */
  *#unchanged(held: readonly Held[], from: FlowNode): Work<boolean> {
    const { lists, program } = this.pass;
    program.work.charge("eventSteps");
    for (const { place, at } of each(program.work, "eventSteps", held)) {
      if (at === from) continue;
      if (!program.dom.dominates(from, at)) return false;
      if (lists.eventBetween(keyOf(place, []), from, at) !== null) return false;
    }
    return true;
  }

  /**
   * Where `root` at `node` reads from through a stretch of whole copies: the read the stretch begins at and the steps
   * its sources add, followed while no test may name each copy's source at the path read there (`label`: the first
   * step's, `filterLabel`); `null` where the first copy is no link. Once per node, binding and label, the stretch's
   * suffixes shared (clause 5).
   */
  *#origin(node: FlowNode, root: PlaceId, label: string | null): Work<Origin | null> {
    const { program } = this.pass;
    program.work.charge("eventSteps");
    const pending: { readonly key: string; readonly hop: Origin }[] = [];
    let at = node;
    let place = root;
    let lead = label;
    let after: Origin | null = null;
    for (;;) {
      program.work.charge("eventSteps");
      const key = keptParts(program.work, at.id, place, lead ?? "-");
      const known = this.#origins.get(key);
      if (known !== undefined) {
        after = known;
        break;
      }
      const hop = yield* this.#link(at, place);
      if (hop === null) {
        this.#origins.set(key, null);
        break;
      }
      pending.push({ key, hop });
      // (the path at the source begins with the first step the link adds, else the one read at the copy)
      let start = hop.steps;
      while (start?.before !== null && start?.before !== undefined) {
        program.work.charge("eventSteps");
        start = start.before;
      }
      if (start !== null) lead = this.index.filterLabel(start.step);
      // (a tested source is a read of its own: its type test proves there, a null or negative test of the path filters)
      if (this.index.typeTests(hop.root) || this.index.testsUnder(hop.root, lead)) break;
      at = hop.read;
      place = hop.root;
    }
    for (let index = pending.length - 1; index >= 0; index -= 1) {
      program.work.charge("eventSteps");
      const { key, hop } = pending[index]!;
      const composed: Origin =
        after === null ? hop : { ...after, steps: this.#appended(after.steps, hop.steps) };
      this.#origins.set(key, composed);
      after = composed;
    }
    return after;
  }

  /**
   * One link of a stretch: `root`'s whole store dominating `node` with no event at or below `root` between (`holds`
   * for the binding: no store at or below it, no call that may write it, no loop's or handler's), no collection at or
   * below `root` holding an invalidation, its value a stable read of properties and fixed selections; `null` for
   * anything else, which the per-path rule then judges.
   */
  *#link(node: FlowNode, root: PlaceId): Work<Origin | null> {
    const { work } = this.pass.program;
    work.charge("eventSteps");
    if (this.index.invalidatedUnder(root)) return null;
    const store = yield* this.events.reachingStore({ root, steps: [] }, node);
    if (store === null || store.word !== null) return null;
    const value = store.def.value!;
    const read = this.readNode(value);
    const own = read === null ? null : this.index.pathAt(read);
    if (
      read === null ||
      own === null ||
      some(
        work,
        "eventSteps",
        own.steps,
        (step) => step.kind !== "property" && step.kind !== "fixed",
      )
    )
      return null;
    let steps = NO_STEPS;
    for (const step of each(work, "eventSteps", own.steps))
      steps = { before: steps, step, length: (steps?.length ?? 0) + 1 };
    return { value, read, root: own.root, steps };
  }

  /** `first`'s steps followed by `then`'s, sharing `first`: one cell per step of `then`. */
  #appended(first: Steps | null, then: Steps | null): Steps | null {
    const { work } = this.pass.program;
    work.charge("eventSteps");
    const added: PathStep[] = [];
    for (let at: Steps | null = then; at !== null; at = at.before) {
      work.charge("eventSteps");
      added.push(at.step);
    }
    let steps = first;
    for (let index = added.length - 1; index >= 0; index -= 1) {
      work.charge("eventSteps");
      steps = { before: steps, step: added[index]!, length: (steps?.length ?? 0) + 1 };
    }
    return steps;
  }

  /** Shared steps followed by a carried path's own: one flat path, made where a stretch ends, a charged step each. */
  #joined(first: Steps | null, then: readonly PathStep[]): readonly PathStep[] {
    const { work } = this.pass.program;
    work.charge("eventSteps");
    const made: PathStep[] = [];
    for (let at: Steps | null = first; at !== null; at = at.before) {
      work.charge("eventSteps");
      made[at.length - 1] = at.step;
    }
    for (const step of each(work, "eventSteps", then)) made.push(step);
    return made;
  }
}
