import type { PlaceId } from "../../graph.js";
import type { Definition } from "../definitions.js";
import type { FlowNode } from "../flow-graph.js";
import { NULL } from "../narrowing/kind-bits.js";
import type { Level } from "./levels.js";
import type { Takes, Trail } from "./takes.js";
import type { Pass } from "./ways.js";
import { EACH, OUTSIDE, SUMMED, UNKNOWN, UNMET, type Value } from "./values.js";
import type { Found } from "./walk.js";

/*
 * TRIAL (`pj-switch`). Why a store may go without a word.
 *
 * A read counts on the type of a place because every store into that place, in every call that may come, brings what
 * fits, is checked, or is an error (by induction over the run, so places may read each other). It counts on the very type
 * that the stores were held to: a place has one in each kind of call, whoever asks (`OneCall`), and where that is open a
 * read takes nothing for known. So each store ends, in each kind of call, with a word or with one account, and nothing
 * else ends it: only this file makes one, and whoever asks for it hands over what shows it (`Shows`).
 *
 * The compiler of this source sees that there is an account; that it is true, a play has to show. For that the ghost
 * build (`CHECKS_PROVED` in `verdict.ts`) lays behind every account what `Shows` says there, and any stop of it is a
 * false account. Whoever adds one says there what the ghost build has to see of it, and lays it.
 */
export interface Shows {
  /**
   * The value, and what the place takes: each kind of the one, and of each part of it, is among those of the other. Or the
   * store itself decided in this very call what the place takes.
   *
   * Ghost: the check of the place's type stands behind the store, and lets every value through.
   */
  readonly fits: { readonly value: Value | Level; readonly takes: Level | Value | null } | Decided;
  /**
   * The first copy fits. On later laps no read, including through an alias, observes any conflicting path (V30 §12).
   * Ghost: the obligation is at the first use of such a path, not at the copy.
   */
  readonly "later copies are unread": {
    readonly store: Definition;
    readonly view: Takes;
    readonly first: Account;
    readonly paths: readonly (readonly string[])[];
  };
  /**
   * The literal that is stored decided the path alone, in this very call. Its cells are held to each other by rows of
   * their own.
   *
   * Ghost: as for `fits`: the check of the literal is that of the whole place, with this path in it.
   */
  readonly "its cells decide": Decided;
  /**
   * The conditions that what this call brings surely fails, one on each way there; or what surely stands there, so that
   * this call does not ask for what stands in for it. That a parameter has no value yet, or that the call leaves it out,
   * shows nothing.
   *
   * Ghost: the number of such a call has no check there, not even an empty one, and a play that comes there with it stops.
   */
  readonly "the call does not come": FailedTest | Unasked;
  /**
   * The node, to which no way leads.
   *
   * Ghost: nothing can be laid: what is never worked out has no type to check it by. The gate sees it (`judge/`): it tells
   * each store that a play came to and that got no answer there.
   */
  readonly "nobody comes": Unreached;
  /**
   * The value, which holds nothing at all: an element of a collection that is empty, a call that never gives one.
   *
   * Ghost: as for "nobody comes".
   */
  readonly "brings nothing": Nothing;
  /**
   * Why the place has no type there in the end, so that a read of it gives what the store brought and is held to its own
   * place by that.
   *
   * Ghost: the check at the place that takes what is read.
   */
  readonly open: Openness;
  /**
   * The place of that row, settled by the ledger in the end: a store into it has an end, and where the place refused what
   * comes, one that touches the path was told.
   *
   * Ghost: what the account of that row says.
   */
  readonly "another row says it": Elsewhere;
  /**
   * Who checks it whenever the script runs.
   *
   * Ghost: nothing to lay: that check is never left out.
   */
  readonly "the run checks it": "a host variable" | "a built-in speaker field" | "a handle's own property";
}

export type Openness =
  /** Its written type takes any value: a read of it is data from outside. */
  | "takes anything"
  /** No store decides it, nor a named part of it. */
  | "nothing decides it"
  /** What stands around it only data from outside brings. */
  | "nothing decides what stands around it"
  /** This store is the first, and of what it brings nobody knows the kind. */
  | "its first value is not known"
  /** A parameter without a written type: each call types it. */
  | "each call types it"
  /** A result without a written type, which is in each call what the `return` gives there. */
  | "each call's result is its own"
  /** It stands in for a value of an unknown kind, or for one that no place takes yet: the result holds it. */
  | "the result holds it";

export type AccountOf = keyof Shows;

export class Account {
  public readonly word = "proved";
  public readonly misfits = [];
  public readonly path = [];
  readonly #shows: Shows[AccountOf];

  private constructor(
    public readonly why: AccountOf,
    shows: Shows[AccountOf],
  ) {
    this.#shows = shows;
  }

  public static of<K extends AccountOf>(why: K, shows: Shows[K]): Account {
    return new Account(why, shows);
  }

  /** The row that says it instead, where this account leaves it to one. */
  public get elsewhere(): Elsewhere | null {
    return this.#shows instanceof Elsewhere ? this.#shows : null;
  }
}

/** What shows an account: made here alone, so that no other file can say it without handing over what it rests on. */
abstract class Shown {
  protected readonly isShown = true;
}

/** That a store alone decided what is taken at a path and below, in the calls that a view stands for. */
export class Decided extends Shown {
  private constructor(public readonly path: readonly string[]) {
    super();
  }

  public static by({ trail, site, view }: Storing, path: readonly string[]): Decided | null {
    return trail.decidesAll(path, site, view) ? new Decided(path) : null;
  }
}

/** A store, with what its place takes in the calls that a view stands for. */
export interface Storing {
  readonly trail: Trail;
  readonly site: Definition["site"];
  readonly view: Takes;
}

/** That no way leads one call to a node, by the conditions that surely have one outcome in it (`Ways`). */
export class FailedTest extends Shown {
  private constructor(
    public readonly node: FlowNode,
    /** The one outcome of each. */
    public readonly only: ReadonlyMap<FlowNode, boolean>,
  ) {
    super();
  }

  public static before(node: FlowNode, pass: Pass): FailedTest | null {
    return pass.comes(node) ? null : new FailedTest(node, pass.only);
  }
}

/** That a value surely stands there, so nothing stands in for it. */
export class Unasked extends Shown {
  private constructor(public readonly stands: Value) {
    super();
  }

  public static by(value: Value): Unasked | null {
    const mayLack = !value.known || (value.kinds & NULL) !== 0 || (value.marks & SUMMED) !== 0;
    return mayLack ? null : new Unasked(value);
  }
}

/** That no way leads to a node: the walk found none, or nothing runs the code. */
export class Unreached extends Shown {
  private constructor(public readonly node: FlowNode) {
    super();
  }

  public static at(node: FlowNode, found: Found): Unreached | null {
    return node.mayRun && found.came(node) ? null : new Unreached(node);
  }

  /** The same, of a node to which `ways` lead, as far as the walk came along them. */
  public static by(ways: readonly FlowNode[], node: FlowNode): Unreached | null {
    return ways.length > 0 ? null : new Unreached(node);
  }

  /** The same, of a node that only a value comes to which passes no test before it (`UNMET`). */
  public static unmet({ marks }: Value, node: FlowNode): Unreached | null {
    return (marks & UNMET) === 0 ? null : new Unreached(node);
  }
}

/** That a value holds nothing. */
export class Nothing extends Shown {
  private constructor(public readonly value: Value | "no element") {
    super();
  }

  public static in(value: Value): Nothing | null {
    return holdsNothing(value) ? new Nothing(value) : null;
  }

  /** Of a collection that is given element by element. */
  public static elementsOf({ element, marks }: Value): Nothing | null {
    return element === null && (marks & (UNKNOWN | OUTSIDE)) === 0 ? new Nothing("no element") : null;
  }
}

const holdsNothing = (value: Value): boolean =>
  value.known && value.kinds === 0 && (value.marks & SUMMED) === 0;

/** Where what a store brings is judged instead. */
export class Elsewhere extends Shown {
  private constructor(
    public readonly places: readonly PlaceId[],
    /** The path at which the place refused what comes, so that a row there has to say so; else it is enough that it ends. */
    public readonly refusedAt: readonly string[] | null,
  ) {
    super();
  }

  /** The place takes what it brings as a part or as the whole of its own. */
  public static into(places: readonly PlaceId[]): Elsewhere | null {
    return places.length === 0 ? null : new Elsewhere(places, null);
  }

  /** The part of a place that it is read from refused all of it. */
  public static refusedBy({ root, path }: { readonly root: PlaceId; readonly path: readonly string[] }): Elsewhere {
    return new Elsewhere([root], path);
  }

  /** A row that is there says that the store of it is an error. */
  public static in({ place }: { readonly place: PlaceId | null; readonly word: "wrong" }): Elsewhere {
    return new Elsewhere(place === null ? [] : [place], []);
  }
}

/** How a store ends: told, or with an account for each kind of call. */
export type End = "owed" | "wrong" | readonly [Account, ...Account[]];

/** The ends of all stores. */
export class Ledger {
  readonly #ends = new Map<Definition, End>();
  readonly #into = new Map<PlaceId, { readonly path: readonly string[]; readonly end: End }[]>();

  /** `path` is where in its place the store lands. */
  public enter(d: Definition, path: readonly string[], end: End): void {
    this.#ends.set(d, end);
    const own = this.#into.get(d.place);
    if (own === undefined) this.#into.set(d.place, [{ path, end }]);
    else own.push({ path, end });
  }

  /** Whether a store into the part of a place that refused what comes was told. */
  public hasTold({ places, refusedAt }: Elsewhere): boolean {
    // (a loop reads each element)
    const at = refusedAt?.map((step) => (step === EACH ? "element" : step)) ?? [];
    const touches = (path: readonly string[]): boolean => path.every((step, i) => i >= at.length || at[i] === step);
    return places.some((place) =>
      this.#into.get(place)?.some(({ path, end }) => typeof end === "string" && touches(path)),
    );
  }

  /** Stops the compiler where a store that may run has no end, or was left to a row that there is not. */
  public settle(stores: Iterable<Definition>): void {
    for (const d of stores) {
      const end = this.#ends.get(d);
      if (end === undefined && d.node.mayRun) throw new Error(`${at(d)} has no verdict and no account.`);
      if (end === undefined || typeof end === "string") continue;
      for (const { elsewhere } of end)
        if (elsewhere !== null && !elsewhere.places.some((place) => this.#into.has(place)))
          throw new Error(`${at(d)} was left to a row that there is not.`);
    }
  }
}

const at = ({ how, site }: Definition): string => `A store (${how}) at ${site.file}:${site.start}`;
