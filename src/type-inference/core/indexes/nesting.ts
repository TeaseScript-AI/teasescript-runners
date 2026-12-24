import type { PlaceId } from "../../graph.js";
import type { WorkLedger } from "../budget.js";
import type { Operand } from "../carriers.js";
import type { Definition, DefinitionIndex } from "../definitions.js";
import { makeItem, REASON, type Item } from "../items.js";
import type { AnalysisInput } from "../region/input.js";
import { Retained } from "../retained/retained.js";
import {
  closed,
  components,
  longestWithin,
  NOTHING,
  reach,
  zeroQuotient,
  type Edge,
} from "./nesting/components.js";
import { ownLevel, termLevel } from "./nesting/levels.js";
import { routesOf, writtenAt, type Route } from "./nesting/routes.js";

/**
 * The cut's answer (#2764): a value known only when the script runs (ADR 0021 rule 1.7), at every step below a
 * growing component's cut depth.
 */
export const CUT: readonly Item[] = Object.freeze([
  makeItem("unknown", null, { reasons: REASON.opaque, context: "unmodelled", cert: "pos" }),
]);

/** Whether a text key may hold two element steps or more: two `element`s in its text, read without making its path. */
export function twoElementSteps(key: string): boolean {
  const first = key.indexOf("element", key.indexOf("|"));
  return first >= 0 && key.indexOf("element", first + 1) >= 0;
}

/**
 * Where a key's path lies in the nesting graph: the property it passes (`""` for none) and its element steps; `null` for
 * a path through two properties or more, which the graph does not follow by name and so never cuts.
 */
export function pathPosition(
  path: readonly string[],
): { readonly label: string; readonly depth: number } | null {
  let label = "";
  let depth = 0;
  for (const step of path)
    if (step === "element") depth += 1;
    else if (label === "") label = step;
    else return null;
  return { label, depth };
}

/**
 * Each component of a graph in its order, producers first, with the deepest element level each member reaches:
 * `base`, what reaches it from earlier components, and its own edges; a component that holds a cycle of positive weight
 * has, for each member, the depth `growing` gives it from what enters it and the gains on its edges: the level it is
 * known to, which the components that read it take.
 */
function layered<N>(
  work: WorkLedger,
  into: ReadonlyMap<N, readonly Edge<N>[]>,
  base: (node: N) => number,
  growing: (
    component: readonly N[],
    entering: number,
    gain: number,
    depth: ReadonlyMap<N, number>,
  ) => (node: N) => number,
): Map<N, number> {
  const depth = new Map<N, number>();
  for (const component of components(work, into)) {
    const members = new Set(component);
    const entry = new Map<N, number>();
    let entering = NOTHING;
    // (every gain inside: a simple path gains at most their sum, the bound of the positive-cycle test)
    let gain = 0;
    for (const node of component) {
      let at = base(node);
      for (const edge of into.get(node) ?? []) {
        work.charge("indexSteps");
        if (members.has(edge.producer)) gain += Math.max(0, edge.weight);
        else at = Math.max(at, reach(depth.get(edge.producer) ?? NOTHING, edge.weight));
      }
      entry.set(node, at);
      entering = Math.max(entering, at);
    }
    const longest = closed(component, into)
      ? longestWithin(work, into, members, entry, Math.max(entering, 0) + gain)
      : entry;
    if (longest === null) {
      const at = growing(component, entering, gain, depth);
      for (const node of component) depth.set(node, at(node));
    } else for (const node of component) depth.set(node, longest.get(node)!);
  }
  return depth;
}

/**
 * The nesting graph of one pass and its cut depths (#2764). Its nodes are the program's places,
 * its edges the routes (`routesOf`) from a receiver to a producer, weighted by the element levels the producer's value
 * gains in the receiver.
 *
 * A strongly connected component that holds a cycle of positive weight grows without end under F20 and F21. It is
 * followed one level deeper than what enters it, `M + 1`: `M` the deepest element level that enters it from outside (a
 * literal's structure, a written type's levels, a kind's declared elements, an earlier component's known level,
 * a growing one's at its cut); deeper, a value is known only when the
 * script runs. A cycle that gains more than one level a turn (`a = [[a]]`) turns unknown within its first turn.
 * Components are taken producers first, so `M` is finite. The cut depends on the graph alone, never on the order
 * anything is asked in (r4-44).
 *
 * Property routes are followed by name: a component that grows with every property alike is solved again with one
 * position per place and property its routes name, and only a cycle that grows there is cut, so a value put under one
 * property and read from another closes none. A route through two properties or more has no position, so no cycle
 * through it is cut; an `M` taken over every route, names ignored, never puts a cut above a level known without it.
 */
/** Test-only: whether an index made now cuts nothing (`withoutNestingCut`). */
let uncut = false;

/**
 * Test-only: runs `callback` with every nesting index made inside it cutting nothing: the analysis the cut's levels are
 * checked against, asked only where it settles.
 */
export function withoutNestingCut<T>(callback: () => T): T {
  if (uncut) throw new Error("The nesting cut is already off.");
  uncut = true;
  try {
    return callback();
  } finally {
    uncut = false;
  }
}

/** The position of every property no position of a place names: what a route that brings every property carries. */
const WILDCARD = "*";

export class NestingIndex {
  /** Test-only: whether this index cuts nothing (`withoutNestingCut`). */
  readonly #uncut = uncut;
  /** Each place with a position in a growing component: the cut depth of each of its properties (`""` its root). */
  readonly #cut = Retained.map<PlaceId, Map<string, number>>("NestingIndex.#cut");
  /** Each place cut at `WILDCARD`: the properties that position stands for, its component's. */
  readonly #wildcard = Retained.map<PlaceId, ReadonlySet<string>>("NestingIndex.#wildcard");
  /** Whether `#cut` is built (#1072 1b: a record, the one thing it fills later). */
  readonly #state = Retained.record("NestingIndex.state", { built: false });

  /**
   * `kept` says which of the pass's definitions take effect (A6); `operands` is the carrier table, given so that this
   * index does not depend on the contract the table reads. Both are fixed for the pass, so the index is the same
   * whenever its first query builds it.
   */
  public constructor(
    readonly program: AnalysisInput,
    readonly definitions: DefinitionIndex,
    readonly kept: (d: Definition) => boolean,
    readonly operands: (value: PlaceId) => readonly Operand[],
  ) {
    Retained.owner(this, "NestingIndex", (index) => ({
      cut: index.#cut,
      wildcard: index.#wildcard,
      state: index.#state,
      uncut: index.#uncut,
    }));
  }

  /** The index, built by its first query as every later one's (`shared`); a build a stop ends is made again whole. */
  #build(): void {
    if (this.#state.built) return;
    const program = this.program;
    const work = program.work;
    work.shared(() => {
      this.#cut.clear();
      this.#wildcard.clear();
      const fixed = new Map<PlaceId, number>();
      const original = routesOf(program, this.definitions, this.kept, this.operands, fixed);
      const own = (place: PlaceId): number => {
        const written = writtenAt(program, place);
        return written !== null
          ? termLevel(written, work)
          : Math.max(ownLevel(program, place), fixed.get(place) ?? NOTHING);
      };
      // (the places that plain routes of weight zero join both ways stand as one, their representative: they hold one
      // level at every property, and lie in one component whatever else routes there. Every other route stays, the
      // zero ones between other places too, so each component's entering level and gains are the same)
      const zero = new Map<PlaceId, Edge<PlaceId>[]>();
      for (const [receiver, list] of original) {
        const edges: Edge<PlaceId>[] = [];
        for (const route of list) {
          work.charge("indexSteps");
          if (route.kind === "plain" && route.weight === 0)
            edges.push({ producer: route.producer, weight: 0 });
        }
        zero.set(receiver, edges);
      }
      const quotient = zeroQuotient(work, zero);
      const routes = new Map<PlaceId, Route[]>();
      for (const [receiver, list] of original) {
        const at = quotient.of(receiver);
        const into = routes.get(at) ?? [];
        routes.set(at, into);
        for (const route of list) {
          work.charge("indexSteps");
          const producer = quotient.of(route.producer);
          if (route.kind === "plain" && route.weight === 0 && producer === at) continue;
          into.push({ ...route, producer });
        }
      }
      const base = (place: PlaceId): number => {
        let level = own(place);
        for (const member of quotient.members.get(place) ?? [])
          level = Math.max(level, own(member));
        return level;
      };
      const graph = new Map<PlaceId, Edge<PlaceId>[]>();
      for (const [receiver, list] of routes)
        graph.set(
          receiver,
          list.map((route) => ({ producer: route.producer, weight: route.weight })),
        );
      layered(work, graph, base, (component, entering, gain, depth) => {
        // (a bound on every member's levels, names ignored, which a loose route brings inside; what reads a member
        // takes the level it is known to, its positions' deepest)
        const bound = Math.max(entering, 0) + gain;
        const known = this.#byName(
          program,
          base,
          routes,
          component,
          depth,
          Math.max(entering, 0),
          bound,
        );
        return (place) => known.get(place) ?? NOTHING;
      });
      // (a representative's cuts are each of its members')
      for (const [at, members] of quotient.members) {
        const cut = this.#cut.get(at);
        const wildcard = this.#wildcard.get(at);
        for (const member of members) {
          work.charge("indexSteps");
          if (cut !== undefined) this.#cut.set(member, cut);
          if (wildcard !== undefined) this.#wildcard.set(member, wildcard);
        }
      }
    });
    this.#state.built = true;
  }

  /**
   * A component that grows with every property alike (`members`, `entering` what enters it, names ignored), solved
   * again by name: each position of a cycle that grows there is cut one level below what enters it. `bound` is the
   * deepest level any member reaches, names ignored. Gives each member's known level: its positions' deepest, a cut
   * position's at its cut.
   *
   * A position is a place with a property (`""` for none). A plain route moves every property alike, so a position per
   * place and property would multiply the routes by the properties. This graph holds only the positions a cycle by name
   * can pass or a growing cycle can hold: a property where plain routes carry it from a route that stores it toward a
   * route that reads it out or toward a growing plain cycle, and what every property brings (from outside, or by a
   * loose route) where plain routes carry it toward any route that reads a property out or a growing plain cycle
   * (`WILDCARD`, standing for every property no position names there). Any other property's content lies on no cycle
   * that grows and flows into no position, so one pass over the plain routes carries all of it at once (`unplaced`):
   * what a producer's positions bring to a reader that holds no position for them, and what is stored or brought where
   * no position holds it. The work is the routes, the positions with their plain routes and that pass: linear in the
   * routes and in the positions the properties stored and read occupy. One-way copies and properties both stored and
   * read can still form the recorded product (`routes × both`).
   */
  #byName(
    program: AnalysisInput,
    base: (place: PlaceId) => number,
    routes: ReadonlyMap<PlaceId, readonly Route[]>,
    members: readonly PlaceId[],
    depth: ReadonlyMap<PlaceId, number>,
    entering: number,
    bound: number,
  ): Map<PlaceId, number> {
    const work = program.work;
    const inside = new Set(members);
    const plain = new Map<PlaceId, Edge<PlaceId>[]>();
    const readers = new Map<PlaceId, { readonly receiver: PlaceId; readonly weight: number }[]>();
    const named: {
      readonly receiver: PlaceId;
      readonly route: Extract<Route, { kind: "property" }>;
    }[] = [];
    const exits = new Map<string, PlaceId[]>();
    const stores = new Map<string, PlaceId[]>();
    // (what a plain route from outside and a loose route bring: every property alike)
    const everyLabel = new Map<PlaceId, number>();
    const labels = new Set<string>();
    const append = <K, V>(map: Map<K, V[]>, key: K, value: V): void => {
      const list = map.get(key);
      if (list === undefined) map.set(key, [value]);
      else list.push(value);
    };
    const bringEvery = (receiver: PlaceId, level: number): void => {
      everyLabel.set(receiver, Math.max(everyLabel.get(receiver) ?? NOTHING, level));
    };
    for (const receiver of members) {
      plain.set(receiver, plain.get(receiver) ?? []);
      for (const route of routes.get(receiver) ?? []) {
        work.charge("indexSteps");
        const from = inside.has(route.producer)
          ? null
          : reach(depth.get(route.producer) ?? NOTHING, route.weight);
        if (route.kind === "property") {
          named.push({ receiver, route });
          if (route.to !== "") append(stores, route.to, receiver);
          if (from !== null) continue;
          if (route.from !== "") append(exits, route.from, route.producer);
          for (const label of [route.from, route.to]) if (label !== "") labels.add(label);
        } else if (route.kind === "loose" || from !== null)
          // (a loose route has no position: what it brings may reach any of the receiver's, at most `bound` inside)
          bringEvery(receiver, from ?? bound);
        else {
          append(plain, receiver, { producer: route.producer, weight: route.weight });
          append(readers, route.producer, { receiver, weight: route.weight });
        }
      }
    }
    // (the plain routes' growing cycles, and the places that reach one)
    const growingPlain = new Set<PlaceId>();
    layered(
      work,
      plain,
      () => 0,
      (component) => {
        for (const place of component) {
          work.charge("indexSteps");
          growingPlain.add(place);
        }
        return () => 0;
      },
    );
    const towardGrowth = this.#closure(work, [...growingPlain], (place) =>
      (plain.get(place) ?? []).map((edge) => edge.producer),
    );
    const numbers = new Map<PlaceId, Map<string, number>>();
    const positions: { readonly place: PlaceId; readonly label: string }[] = [];
    const position = (place: PlaceId, label: string): number => {
      let byLabel = numbers.get(place);
      if (byLabel === undefined) {
        byLabel = new Map();
        numbers.set(place, byLabel);
      }
      let at = byLabel.get(label);
      if (at === undefined) {
        at = positions.length;
        positions.push({ place, label });
        byLabel.set(label, at);
      }
      return at;
    };
    const at = (place: PlaceId, label: string): number | undefined =>
      numbers.get(place)?.get(label);
    for (const place of members) position(place, "");
    // (the places plain routes lead from to `to`, each route followed recorded from its producer in `toward`: those are
    // a producer's readers among them, so a walk forward within them inspects no other reader)
    const back = (to: readonly PlaceId[], toward: Map<PlaceId, PlaceId[]>): Set<PlaceId> =>
      this.#closure(work, to, (receiver) =>
        (plain.get(receiver) ?? []).map((edge) => {
          append(toward, edge.producer, receiver);
          return edge.producer;
        }),
      );
    // (a producer's readers toward a growing plain cycle, each reader inspected once)
    const towardGrowthReaders = new Map<PlaceId, PlaceId[]>();
    for (const [producer, list] of readers)
      for (const { receiver } of list) {
        work.charge("indexSteps");
        if (towardGrowth.has(receiver)) append(towardGrowthReaders, producer, receiver);
      }
    // (the places within `within`, toward a read (`toward`) or a growing plain cycle, that plain routes lead to from
    // `from`: each place inspected is charged)
    const forward = (
      from: readonly PlaceId[],
      within: (place: PlaceId) => boolean,
      toward: ReadonlyMap<PlaceId, readonly PlaceId[]>,
    ): Set<PlaceId> =>
      this.#closure(
        work,
        from.filter((place) => {
          work.charge("indexSteps");
          return within(place);
        }),
        (producer) => [
          ...(toward.get(producer) ?? []),
          ...(towardGrowthReaders.get(producer) ?? []),
        ],
      );
    // (a property stored here is held from its stores toward a route that reads it out or a growing plain cycle)
    for (const [label, places] of stores) {
      if (!labels.has(label)) continue;
      const read = exits.get(label);
      const toward = new Map<PlaceId, PlaceId[]>();
      const towardRead = read === undefined ? null : back(read, toward);
      const within = (place: PlaceId): boolean =>
        towardGrowth.has(place) || towardRead?.has(place) === true;
      for (const place of forward(places, within, toward)) position(place, label);
    }
    // (what every property brings, held toward any route that reads a property out or a growing plain cycle)
    const towardAny = new Map<PlaceId, PlaceId[]>();
    const towardAnyRead = back([...exits.values()].flat(), towardAny);
    if (labels.size > 0)
      for (const place of forward(
        [...everyLabel.keys()],
        (place) => towardGrowth.has(place) || towardAnyRead.has(place),
        towardAny,
      ))
        position(place, WILDCARD);
    // (a property's position at a place, else the wildcard's, which stands there for every property not named)
    const holding = (place: PlaceId, label: string): number | undefined =>
      at(place, label) ?? (label === "" || label === WILDCARD ? undefined : at(place, WILDCARD));
    const graph = new Map<number, Edge<number>[]>();
    const entry = new Map<number, number>();
    const edge = (receiver: number, producer: number, weight: number): void => {
      append(graph, receiver, { producer, weight });
    };
    const enter = (position: number, level: number): void => {
      entry.set(position, Math.max(entry.get(position) ?? NOTHING, level));
    };
    // (what no position holds: a property stored where nothing reads it out or grows, met again by the plain pass)
    const unplaced = new Map<PlaceId, number>();
    const unplace = (place: PlaceId, level: number): void => {
      unplaced.set(place, Math.max(unplaced.get(place) ?? NOTHING, level));
    };
    // (a property no route inside names: held only where a route from outside stores it)
    const local = new Map<PlaceId, number>();
    for (const [place, byLabel] of numbers)
      for (const [label, receiver] of byLabel) {
        work.charge("indexSteps");
        if (label === "") enter(receiver, base(place));
        const every = everyLabel.get(place);
        if (every !== undefined && (label === "" || label === WILDCARD || labels.has(label)))
          enter(receiver, every);
        for (const route of plain.get(place) ?? []) {
          work.charge("indexSteps");
          // (a property no position holds at the producer carries only what every property carries there)
          const producer = holding(route.producer, label);
          if (producer !== undefined) edge(receiver, producer, route.weight);
        }
      }
    // (what every property brings where some property has no position: the wildcard's stands for the unnamed ones)
    for (const [place, every] of everyLabel) {
      const held = numbers.get(place)!;
      work.charge("indexSteps");
      if (!held.has(WILDCARD) && held.size - 1 < labels.size) unplace(place, every);
    }
    for (const { receiver, route } of named) {
      work.charge("indexSteps");
      const into = at(receiver, route.to);
      if (!inside.has(route.producer)) {
        const level = reach(depth.get(route.producer) ?? NOTHING, route.weight);
        if (into !== undefined) enter(into, level);
        else if (labels.has(route.to)) unplace(receiver, level);
        else local.set(receiver, Math.max(local.get(receiver) ?? NOTHING, level));
      } else if (into !== undefined) {
        const source = holding(route.producer, route.from);
        if (source !== undefined) edge(into, source, route.weight);
      }
    }
    for (const at of entry.keys()) if (!graph.has(at)) graph.set(at, []);
    for (let at = 0; at < positions.length; at += 1) if (!graph.has(at)) graph.set(at, []);
    const wildcards = Retained.set<string>("NestingIndex.#wildcard.labels", labels);
    const reached = layered(
      work,
      graph,
      (at) => entry.get(at) ?? NOTHING,
      (component, inner) => {
        const cut = Math.max(inner, entering, 0) + 1;
        for (const at of component) {
          const { place, label } = positions[at]!;
          let byLabel = this.#cut.get(place);
          if (byLabel === undefined) {
            byLabel = Retained.map<string, number>("NestingIndex.#cut.byLabel");
            this.#cut.set(place, byLabel);
          }
          byLabel.set(label, cut);
          if (label === WILDCARD) this.#wildcard.set(place, wildcards);
        }
        return () => cut;
      },
    );
    const known = new Map<PlaceId, number>();
    for (const [at, level] of reached) {
      work.charge("indexSteps");
      const { place } = positions[at]!;
      known.set(place, Math.max(known.get(place) ?? NOTHING, level));
    }
    // (a property stored where no position holds it: its store's level, carried along the plain routes)
    for (const { receiver, route } of named) {
      work.charge("indexSteps");
      if (!inside.has(route.producer) || at(receiver, route.to) !== undefined) continue;
      const source = holding(route.producer, route.from);
      unplace(
        receiver,
        reach(source === undefined ? NOTHING : (reached.get(source) ?? NOTHING), route.weight),
      );
    }
    // (a position's level along a plain route to a place that holds no position for its property: each producer's
    // positions deepest first, past those its reader holds)
    const deepest = new Map<PlaceId, { readonly label: string; readonly level: number }[]>();
    for (const [place, held] of numbers) {
      const list: { readonly label: string; readonly level: number }[] = [];
      for (const [label, position] of held) {
        work.charge("indexSteps");
        if (label !== "") list.push({ label, level: reached.get(position) ?? NOTHING });
      }
      // (the sort's comparisons, at most n ⌈log₂ n⌉, charged before it)
      work.charge("indexSteps", list.length * Math.ceil(Math.log2(list.length + 1)));
      deepest.set(
        place,
        list.sort((a, b) => b.level - a.level),
      );
    }
    for (const [receiver, edges] of plain) {
      const held = numbers.get(receiver)!;
      for (const { producer, weight } of edges)
        for (const { label, level } of deepest.get(producer) ?? []) {
          work.charge("indexSteps");
          if (held.has(label)) continue;
          unplace(receiver, reach(level, weight));
          break;
        }
    }
    // (only what no position holds: the positions carry their own levels along the plain routes already, and a
    // growing component holds its members at its cut; what no position holds never reaches a growing plain cycle)
    const spread = layered(
      work,
      plain,
      (place) => unplaced.get(place) ?? NOTHING,
      () => (place) => known.get(place) ?? NOTHING,
    );
    for (const [place, level] of [...spread, ...local])
      known.set(place, Math.max(known.get(place) ?? NOTHING, level));
    return known;
  }

  /** The places `from` reaches along `next`, `from` among them, each step charged. */
  #closure(
    work: WorkLedger,
    from: readonly PlaceId[],
    next: (place: PlaceId) => readonly PlaceId[],
  ): Set<PlaceId> {
    const seen = new Set<PlaceId>(from);
    const pending = [...from];
    for (let place = pending.pop(); place !== undefined; place = pending.pop())
      for (const neighbour of next(place)) {
        work.charge("indexSteps");
        if (seen.has(neighbour)) continue;
        seen.add(neighbour);
        pending.push(neighbour);
      }
    return seen;
  }

  /** Whether some position of `place` is cut: else none of its paths is. */
  public cuts(place: PlaceId): boolean {
    if (this.#uncut) return false;
    this.#build();
    return this.#cut.has(place);
  }

  /**
   * The cut depth of a place's position, at a property (`label`, `""` for none: `pathPosition`) in a growing component;
   * `null` for any other, which is never cut.
   */
  public cutDepth(place: PlaceId, label = ""): number | null {
    this.#build();
    const byLabel = this.#cut.get(place);
    const named = byLabel?.get(label);
    if (named !== undefined) return named;
    return label !== "" && this.#wildcard.get(place)?.has(label) === true
      ? (byLabel?.get(WILDCARD) ?? null)
      : null;
  }
}
