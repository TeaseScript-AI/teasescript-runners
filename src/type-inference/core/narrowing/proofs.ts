import type { WorkLedger } from "../budget.js";
import type { Key } from "../definitions.js";
import type { FlowNode } from "../flow-graph.js";
import { copied, each, passing, some, steps } from "../charged-iteration.js";
import { EVERY, FRACTION, KINDS, kindBits, NULL, WHOLE, type Allowed } from "./kind-bits.js";
import {
  locationOf,
  type Narrowing,
  type NarrowingForm,
  type NarrowingIndex,
  type NarrowingMeet,
  type StablePath,
} from "./narrowings.js";

/*
 * #4440, V30 §13: the proof of a demanded value at a read. On a way into a join what holds is conjoined, across its live
 * ways what any allows is kept, at the read conjoined again. A join's proof is a narrowing definition of its own
 * (`Narrowing.meets`); `NarrowingEvents.holds` judges each part on its way. No read's answer takes it: a use's discharge
 * does (`provedFits`), and a conversion's operand (`Answers.provedAllowed`).
 */

/** What a narrowing form allows (`narrowedItems`'s filter, as a set): each kind of its list charged. */
function formAllows(form: NarrowingForm, work: WorkLedger): Allowed {
  work.charge("mergeItems");
  switch (form.kind) {
    case "non-null":
      return EVERY & ~NULL;
    case "null":
      return NULL;
    case "is": {
      let allowed = 0;
      for (const kind of each(work, "mergeItems", form.kinds)) allowed |= kindBits(kind);
      for (const kind of each(work, "mergeItems", form.except ?? [])) allowed &= ~kindBits(kind);
      return allowed;
    }
    case "is-not": {
      let allowed = EVERY;
      for (const kind of each(work, "mergeItems", form.kinds)) allowed &= ~kindBits(kind);
      return allowed;
    }
  }
}

/**
 * The form that allows `allowed`: with `proof` (a type test on every way), the kinds it holds; else a null test's, or
 * the kinds it excludes (a whole number excluded alone is no kind of its own: kept).
 */
function allowedForm(allowed: Allowed, proof: boolean, work: WorkLedger): NarrowingForm {
  work.charge("mergeItems");
  if (proof) {
    const kinds = passing(work, "mergeItems", KINDS, (kind) =>
      kind === "integer"
        ? (allowed & (WHOLE | FRACTION)) === WHOLE
        : kind === "number"
          ? (allowed & FRACTION) !== 0
          : (allowed & kindBits(kind)) !== 0,
    );
    return { kind: "is", kinds };
  }
  if (allowed === (EVERY & ~NULL)) return { kind: "non-null" };
  if (allowed === NULL) return { kind: "null" };
  return {
    kind: "is-not",
    kinds: passing(work, "mergeItems", KINDS, (kind) => (allowed & kindBits(kind)) === 0),
  };
}

/** A demanded value: its path, its refined location, the scopes a read of it finds, its dependency keys. */
interface Demand {
  readonly location: string;
  readonly path: StablePath;
  readonly scopes: readonly string[];
  readonly key: Key;
  readonly variables: readonly Key[];
  readonly collections: readonly Key[];
  /** Per join, the proof of the value there (`#meetFrom`), `null` for none. */
  readonly meets: Map<FlowNode, Narrowing | null>;
}

/** Each index's proofs, made on its first ask. */
const PROOFS = new WeakMap<NarrowingIndex, NarrowingProofs>();

/**
 * The proofs of a program's demanded values, made from its narrowing index alone, so every pass shares them: per
 * demand and join, the join's proof; per node, the join around it.
 */
export class NarrowingProofs {
  /** The index's proofs, made on its first ask. */
  public static of(index: NarrowingIndex): NarrowingProofs {
    index.program.work.charge("eventSteps");
    let proofs = PROOFS.get(index);
    if (proofs === undefined) PROOFS.set(index, (proofs = new NarrowingProofs(index)));
    return proofs;
  }

  /** Per demanded value's location, the demand (`#demandOf`). */
  readonly #demands = new Map<string, Demand>();
  /** Per join's proof, what it allows and whether a type test proves it on every way. */
  readonly #allowed = new Map<Narrowing, { readonly allowed: Allowed; readonly proof: boolean }>();
  readonly #work: WorkLedger;

  private constructor(readonly index: NarrowingIndex) {
    index.program.work.charge("eventSteps");
    this.#work = index.program.work;
  }

  /** What a narrowing allows: a test's form's, a join's proof's own. */
  public allows(g: Narrowing): Allowed {
    this.#work.charge("eventSteps");
    return this.#allowed.get(g)?.allowed ?? formAllows(g.form, this.#work);
  }

  /** Whether a narrowing's kinds are a type test's proof: an `is`, or a join's proof of one on every way. */
  public proves(g: Narrowing): boolean {
    this.#work.charge("eventSteps");
    return this.#allowed.get(g)?.proof ?? g.form.kind === "is";
  }

  /**
   * The parts of the proof of a read's value at `node` (with a consumer's demand `below` it): of each scope of its path,
   * its nearest definition, the innermost branch's definitions holding the node (`innermostAt`) and
   * those holding that branch's tested operand (one step back); and the proof of the join around it.
   */
  public partsAt(
    node: FlowNode,
    below?: { readonly length: number; at(index: number): string | undefined },
  ): readonly Narrowing[] {
    this.#work.charge("eventSteps");
    const index = this.index;
    const work = this.#work;
    const path = index.pathAt(node, below);
    if (path === null) return [];
    const scopes = index.scopesOf(path);
    const parts = new Set<Narrowing>();
    for (const g of each(work, "eventSteps", index.nearestEach(scopes, node).each)) parts.add(g);
    for (const scope of each(work, "eventSteps", scopes)) {
      const here = index.innermostAt(scope, node);
      for (const g of each(work, "eventSteps", here)) parts.add(g);
      const before = here.length === 0 ? [] : index.innermostAt(scope, here[0]!.input);
      for (const g of each(work, "eventSteps", before)) parts.add(g);
    }
    // (a demand, and its location's text, only where a join's branches test one of its scopes)
    const join = index.joinAt(scopes, node);
    const meet = join === null ? null : this.#meetFrom(this.#demandOf(path, scopes), join);
    if (meet !== null) parts.add(meet);
    return copied(work, "eventSteps", parts);
  }

  /** A demanded value by its path and its scopes (`NarrowingIndex.scopesOf`), once per location. */
  #demandOf(path: StablePath, scopes: readonly string[]): Demand {
    this.#work.charge("eventSteps");
    const location = locationOf(path, this.#work);
    const known = this.#demands.get(location);
    if (known !== undefined) return known;
    const made: Demand = {
      location,
      path,
      scopes,
      ...this.index.dependenciesOf(path),
      meets: new Map(),
    };
    this.#demands.set(location, made);
    return made;
  }

  /**
   * The proof of the demand from the joins around a node, from the innermost join it asks (`NarrowingIndex.joinAt`):
   * the innermost join's that has one, each join's made once (`#prove`), on an explicit stack: a join needs the proof
   * around it and each inner join's on its ways.
   */
  #meetFrom(demand: Demand, first: FlowNode): Narrowing | null {
    this.#work.charge("eventSteps");
    const index = this.index;
    const program = index.program;
    const work = this.#work;
    const memo = demand.meets;
    const pending: FlowNode[] = [first];
    // (the joins waiting on others: a join needs only joins that dominate it or come before it on a way, so none
    // waits on itself; one asked again while it waits proves nothing, the conservative answer)
    const open = new Set<FlowNode>();
    for (const _ of steps(work, "eventSteps", () => pending.length > 0)) {
      const join = pending.at(-1)!;
      if (memo.has(join)) {
        pending.pop();
        continue;
      }
      const dominator = program.dom.idom(join);
      const up = dominator === null ? null : index.joinAt(demand.scopes, dominator);
      const ways = this.#waysOf(demand, join);
      const needed: FlowNode[] = up !== null && !memo.has(up) ? [up] : [];
      if (ways !== null)
        for (const way of each(work, "eventSteps", ways))
          if (way.inner !== null && !memo.has(way.inner)) needed.push(way.inner);
      if (needed.length > 0) {
        if (open.has(join) || some(work, "eventSteps", needed, (other) => open.has(other))) {
          memo.set(join, null);
          pending.pop();
          continue;
        }
        open.add(join);
        for (const other of each(work, "eventSteps", needed)) pending.push(other);
        continue;
      }
      open.delete(join);
      pending.pop();
      const above = up === null ? null : memo.get(up)!;
      memo.set(join, ways === null ? above : this.#prove(demand, join, ways, above));
    }
    return memo.get(first) ?? null;
  }

  /**
   * A join's live ways in (dead edges and dead ways aside, `isDeadEdge`) with the definitions of the demand's scopes
   * that hold each way's last node and have their entries in the join's branches, and the inner join on the way; `null`
   * where a way has neither (it proves nothing: the join's proof is the one around it).
   */
  #waysOf(
    demand: Demand,
    join: FlowNode,
  ):
    | {
        readonly at: FlowNode;
        readonly found: readonly Narrowing[];
        readonly inner: FlowNode | null;
      }[]
    | null {
    this.#work.charge("eventSteps");
    const program = this.index.program;
    const work = this.#work;
    const above = program.dom.idom(join)!;
    const after = program.position(above);
    const boundary = program.dom.edom(join);
    const ways: {
      readonly at: FlowNode;
      readonly found: readonly Narrowing[];
      readonly inner: FlowNode | null;
    }[] = [];
    for (const at of each(work, "eventSteps", program.flow.predecessors(join))) {
      if (!program.live(at) || program.flow.isDeadEdge(at, join)) continue;
      const found: Narrowing[] = [];
      for (const location of each(work, "eventSteps", demand.scopes))
        for (const g of each(work, "eventSteps", this.index.enclosing(location, at, after)))
          // (a test in another callable holds at no join of this one, `NarrowingEvents.holds`'s `call`)
          if (program.dom.edom(g.node) === boundary) found.push(g);
      // (the innermost join on the way, in the join's branches, whose own branches test a scope)
      const inner = this.index.joinAt(demand.scopes, at);
      const within =
        inner !== null && program.position(inner) > after && program.dom.edom(inner) === boundary
          ? inner
          : null;
      if (found.length === 0 && within === null) return null;
      ways.push({ at, found, inner: within });
    }
    return ways.length === 0 ? null : ways;
  }

  /**
   * A join's proof from its ways (`#waysOf`, the inner joins' proofs made): on each way what its definitions and its
   * inner join's proof allow together, across the ways what any allows, with the proof around the join; that proof
   * where this one adds nothing to it. A join's proof is a definition of the demanded value at the join (its input:
   * the value there), holding where each part holds on its way (`NarrowingEvents.holds`).
   */
  #prove(
    demand: Demand,
    join: FlowNode,
    ways: readonly {
      readonly at: FlowNode;
      readonly found: readonly Narrowing[];
      readonly inner: FlowNode | null;
    }[],
    above: Narrowing | null,
  ): Narrowing | null {
    this.#work.charge("eventSteps");
    const program = this.index.program;
    const work = this.#work;
    const after = program.position(program.dom.idom(join)!);
    const meets: NarrowingMeet[] = [];
    let allowed = 0;
    let proof = true;
    for (const way of each(work, "eventSteps", ways)) {
      let here = EVERY;
      let proved = false;
      const parts: Narrowing[] = copied(work, "eventSteps", way.found);
      const inner = way.inner === null ? null : (this.#demandMeet(demand, way.inner) ?? null);
      // (an inner join's proof that is the one around this join adds nothing on the way: it holds at the join)
      if (inner !== null && program.position(inner.node) > after) parts.push(inner);
      if (parts.length === 0) return above;
      for (const g of each(work, "eventSteps", parts)) {
        here &= this.allows(g);
        if (this.proves(g)) proved = true;
        meets.push({ g, at: way.at, above: false });
      }
      allowed |= here;
      if (!proved) proof = false;
    }
    if (above !== null) {
      const around = this.allows(above);
      if ((allowed & around) === around) return above;
      allowed &= around;
      if (this.proves(above)) proof = true;
      meets.push({ g: above, at: join, above: true });
    }
    if (allowed === EVERY) return above;
    const made: Narrowing = {
      location: demand.location,
      path: demand.path,
      elements: 0,
      key: demand.key,
      variables: demand.variables,
      collections: demand.collections,
      node: join,
      region: null,
      window: null,
      input: join,
      form: allowedForm(allowed, proof, work),
      meets,
    };
    this.#allowed.set(made, { allowed, proof });
    return made;
  }

  /** The demand's proof made at `join` (`#meetFrom`'s memo). */
  #demandMeet(demand: Demand, join: FlowNode): Narrowing | null | undefined {
    this.#work.charge("eventSteps");
    return demand.meets.get(join);
  }
}
