/** Where the bodies hand their versions to each other: at a call, at the end of a body, and while the script waits. */
import type { Allowed } from "../allowed.js";
import type { Body, Step, Variable } from "../graph.js";
import type { Facts, Key } from "./facts.js";
import { NONE, Version } from "./versions.js";

/** One version for each body and key, to which others are linked as they are found. */
class Meetings {
  readonly #all = new Map<Body, Map<Key, Version>>();
  constructor(private readonly links: Links) {}
  of(body: Body): Iterable<readonly [Key, Version]> {
    return this.#all.get(body) ?? [];
  }
  has(body: Body, key: Key): boolean {
    return this.#all.get(body)?.has(key) === true;
  }
  at(body: Body, key: Key): Version {
    let own = this.#all.get(body);
    if (own === undefined) this.#all.set(body, (own = new Map()));
    let version = own.get(key);
    if (version === undefined) own.set(key, (version = this.links.make()));
    return version;
  }
}
/** What a body did by the time that it ends, as far as the blocks have to know. */
export interface Ended {
  readonly body: Body;
  readonly touched: ReadonlySet<Key>;
  /** What it found and had not changed yet at a wait. */
  readonly passed: ReadonlySet<Key>;
  /** Whether the script can have waited in it, and whether once more after that. */
  readonly waited: boolean;
  readonly waitedTwice: boolean;
}

export class Links {
  readonly all: Version[] = [];
  /** What stands in a variable at the start of a body, and what the body leaves there. */
  readonly entries = new Meetings(this);
  readonly exits = new Meetings(this);
  /** The keys that some block leaves changed. */
  readonly #changedByBlocks: ReadonlySet<Key>;
  readonly #fromBlocks = new Map<Key, Version>();
  /** What stood in a variable while the script waited, apart for each block that waits itself. */
  readonly #shared = new Map<Key, Version>();
  readonly #ofBlocks = new Meetings(this);
  readonly #waitingBlocks: Ended[] = [];
  /** The keys of which the pool does not have yet what the blocks put there. */
  readonly #untold: Set<Key>;
  readonly #leaves = new Map<Step, Version>();
  /** What a call brings to a parameter, and the start of a variable whose own line has not run. */
  readonly #given = new Map<Variable, Version>();
  readonly #unset: Version;

  constructor(
    private readonly facts: Facts,
    private readonly started: ReadonlySet<Body>,
  ) {
    this.#changedByBlocks = new Set(
      [...facts.leaves].flatMap(([{ kind }, leaves]) =>
        kind === "block" ? [...(leaves?.keys() ?? [])] : [],
      ),
    );
    this.#untold = new Set([...facts.readByBlocks].filter((key) => this.#changedByBlocks.has(key)));
    this.#unset = this.make();
    this.#unset.isUnset = true;
  }

  make(
    step: Step | null = null,
    from: readonly Version[] = [],
    cut: Allowed | null = null,
  ): Version {
    const own = new Version(step, cut);
    own.from.push(...from);
    this.all.push(own);
    return own;
  }
  /** What a test leaves of it. */
  cut(version: Version, leaves: Allowed): Version {
    return version === NONE || leaves.isAll ? version : this.make(null, [version], leaves);
  }
  both(a: Version, b: Version): Version {
    if (a === b || b === NONE) return a;
    return a === NONE ? b : this.make(null, [a, b]);
  }
  leafOf(step: Step): Version {
    let own = this.#leaves.get(step);
    if (own === undefined) this.#leaves.set(step, (own = this.make(step)));
    return own;
  }
  isChangedByBlocks(key: Key): boolean {
    return this.#changedByBlocks.has(key);
  }
  givenTo(parameter: Variable): Version {
    let own = this.#given.get(parameter);
    if (own === undefined) this.#given.set(parameter, (own = this.make()));
    return own;
  }
  /** What stood there before this body: what each call brings, and for a block what stands there at any wait. */
  entryOf(body: Body, key: Key): Version {
    if (key.variable.owner === body) return this.facts.early.has(key.variable) ? this.#unset : NONE;
    const isAsked =
      this.facts.reads.get(body)!.has(key.variable) ||
      (this.started.has(body) && this.facts.readByBlocks.has(key));
    return isAsked ? this.entries.at(body, key) : NONE;
  }
  /** What the blocks put there. */
  blocksPut(key: Key): Version {
    let own = this.#fromBlocks.get(key);
    if (own === undefined) this.#fromBlocks.set(key, (own = this.make()));
    return own;
  }
  /** The blocks can find this, for it stood there while the script waited in `body`. */
  brings(body: Body, key: Key, version: Version): void {
    if (version === NONE) return;
    let own: Version | undefined;
    if (this.started.has(body)) own = this.#ofBlocks.at(body, key);
    else {
      own = this.#shared.get(key);
      if (own === undefined) this.#shared.set(key, (own = this.make()));
    }
    if (own.from.at(-1) !== version) own.from.push(version);
  }
  /** A body is gone through. */
  ends(ended: Ended): void {
    const { body, touched, waited, waitedTwice } = ended;
    if (this.started.has(body)) {
      if (waited) this.#waitingBlocks.push(ended);
      return;
    }
    if (!waitedTwice) return;
    for (const key of this.#untold)
      if (!touched.has(key)) {
        this.brings(body, key, this.blocksPut(key));
        this.#untold.delete(key);
      }
  }
  /** Links what the blocks find and leave, once every body is gone through. */
  finish(bodies: readonly Body[]): void {
    new Finds(this, this.facts, this.#waitingBlocks, this.#shared, this.#ofBlocks).link(
      this.started,
      this.#untold,
    );
    for (const body of bodies)
      if (body.kind === "block")
        for (const [key, version] of this.exits.of(body))
          this.#fromBlocks.get(key)?.from.push(version);
  }
}

/** What others bring, in a row, so that one of them can be left out: `first[i]` has all before it, `last[i]` the last `i`. */
interface Row {
  readonly first: readonly Version[];
  readonly last: readonly Version[];
  readonly place: ReadonlyMap<Body, number>;
}
/**
 * A block finds what stood in a variable at any wait, but not what only it left there itself. Two blocks that wait and
 * leave the variable alone hand each other all that they find, so then every block finds the same. Else each finds what
 * the others bring.
 */
class Finds {
  readonly #whole = new Map<Key, Version>();
  readonly #rows = new Map<Key, Row>();
  readonly #todo: [Body, Key, Version][] = [];
  /** The blocks that wait and never hand on what they found there. */
  readonly #stops = new Map<Key, Set<Body>>();

  constructor(
    private readonly links: Links,
    private readonly facts: Facts,
    private readonly waiting: readonly Ended[],
    private readonly shared: ReadonlyMap<Key, Version>,
    private readonly ofBlocks: Meetings,
  ) {
    for (const { body, touched, passed } of waiting)
      for (const key of touched) {
        if (passed.has(key)) continue;
        const all = this.#stops.get(key);
        if (all === undefined) this.#stops.set(key, new Set([body]));
        else all.add(body);
      }
  }
  link(started: ReadonlySet<Body>, untold: Set<Key>): void {
    for (const { body, touched, waitedTwice } of this.waiting)
      for (const key of waitedTwice ? [...untold] : []) {
        if (touched.has(key)) continue;
        this.links.brings(body, key, this.links.blocksPut(key));
        if (this.#passing(key) > 1) untold.delete(key);
      }
    for (const body of started)
      for (const [key, version] of this.links.entries.of(body))
        if (this.facts.readByBlocks.has(key)) this.#todo.push([body, key, version]);
    // (a row may ask for what one more block finds)
    for (const [body, key, version] of this.#todo) {
      const found = this.#foundBy(body, key);
      if (found !== NONE) version.from.push(found);
    }
  }
  /** How many blocks hand on what they find there. */
  #passing(key: Key): number {
    return this.waiting.length - (this.#stops.get(key)?.size ?? 0);
  }
  #foundBy(body: Body, key: Key): Version {
    if (this.#passing(key) > 1) {
      let own = this.#whole.get(key);
      if (own === undefined) {
        const brought = this.waiting.flatMap((each) =>
          this.ofBlocks.has(each.body, key) ? [this.ofBlocks.at(each.body, key)] : [],
        );
        own = this.links.make(null, [this.shared.get(key) ?? NONE, ...brought]);
        this.#whole.set(key, own);
      }
      return own;
    }
    let row = this.#rows.get(key);
    if (row === undefined) this.#rows.set(key, (row = this.#rowOf(key)));
    const { first, last, place } = row;
    const i = place.get(body);
    return i === undefined ? first.at(-1)! : this.links.both(first[i]!, last[place.size - 1 - i]!);
  }
  #rowOf(key: Key): Row {
    const all = new Map<Body, Version>();
    for (const { body } of this.waiting)
      if (this.ofBlocks.has(body, key)) all.set(body, this.ofBlocks.at(body, key));
    const passing = this.waiting.find(({ body }) => this.#stops.get(key)?.has(body) !== true)?.body;
    if (passing !== undefined) {
      const { entries } = this.links;
      const isNew = !entries.has(passing, key);
      const found = entries.at(passing, key);
      if (isNew) this.#todo.push([passing, key, found]);
      all.set(passing, this.links.make(null, [all.get(passing) ?? NONE, found]));
    }
    const first = [this.shared.get(key) ?? NONE];
    const last = [NONE];
    for (const each of all.values()) first.push(this.links.both(first.at(-1)!, each));
    for (const each of [...all.values()].reverse()) last.push(this.links.both(last.at(-1)!, each));
    return { first, last, place: new Map([...all.keys()].map((body, i) => [body, i])) };
  }
}
