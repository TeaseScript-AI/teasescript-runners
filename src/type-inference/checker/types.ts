/**
 * Of which type each place is: the one that the creator wrote, or the one that is settled for it. While the script is gone
 * through a place takes what fits the levels that are settled. The type that the run checks is known at the end, once all
 * stores are (`settling.ts`).
 */
import type { TypePlan } from "../../plan/model.js";
import type { When } from "./choices.js";
import type { Fact } from "./facts.js";
import { doubtIn, fits } from "./fitting.js";
import type { PlaceNode } from "./givers.js";
import type { List, Parameter, Variable } from "./graph.js";
import { type Kind, ownerOf } from "./kinds.js";
import type { Tools } from "./tools.js";
import { isOpen, type Value } from "./values.js";

/** What has a type of its own, in one kind of call. */
export interface Place {
  readonly node: PlaceNode;
  readonly owner: Kind;
  /** The choices that set some returns of a function apart from others (`returns.ts`). */
  readonly apart: When;
}
/** What a place takes while the script is gone through, and the level at which it holds back what it takes. */
export interface Takes {
  readonly type: Value;
  /** What stands there behind a store at which the script stops: what is settled, and nothing where nothing is. */
  readonly meant: Value;
  readonly open: number | null;
}

/** What was chosen of each place so far (`choosing.ts`). */
interface ChosenOfPlaces {
  openOf(place: Place): { readonly level: number; readonly above: Value } | null;
  settledOf(place: Place): Value;
}

export class Types {
  readonly #tools: Tools;
  readonly #choosing: ChosenOfPlaces;
  readonly #file: () => Kind;
  readonly #all = new Map<Kind, Map<PlaceNode, Map<When, Place>>>();
  readonly #taken = new Map<Value, Pick<Takes, "type" | "meant">>();

  constructor(tools: Tools, choosing: ChosenOfPlaces, file: () => Kind) {
    this.#tools = tools;
    this.#choosing = choosing;
    this.#file = file;
  }

  // The places.
  of(node: PlaceNode, owner: Kind, apart: When = this.#tools.choices.nothing): Place {
    const nodes = made(this.#all, owner, () => new Map<PlaceNode, Map<When, Place>>());
    const places = made(nodes, node, () => new Map<When, Place>());
    return made(places, apart, () => ({ node, owner, apart }));
  }
  ofVariableIn(variable: Variable, kind: Kind): Place {
    return this.of(variable, ownerOf(variable, kind, this.#file()));
  }

  // What they take while the script is gone through.
  intoVariable(variable: Variable, kind: Kind): Takes {
    const { written } = variable;
    if (written !== null) return this.#takesWritten(written);
    return this.#takes(this.ofVariableIn(variable, kind));
  }
  intoList(list: List, kind: Kind): Takes {
    return this.#takes(this.of(list, kind));
  }
  intoResult(kind: Kind, apart: When, now: Value): Takes {
    const { writtenResult } = kind.body;
    if (writtenResult !== null) return this.#takesWritten(writtenResult);
    const takes = this.#takes(this.of(kind.body, kind, apart));
    return { ...takes, type: this.takenBy(now, takes.type) };
  }
  #takesWritten(plan: TypePlan): Takes {
    const { showing, values } = this.#tools;
    const type = showing.ofPlan(plan);
    return { type, meant: values.withoutNull(type), open: null };
  }
  #takes(place: Place): Takes {
    const open = this.#choosing.openOf(place);
    const settled = this.#kindsOf(place);
    let own = this.#taken.get(settled);
    if (own === undefined) {
      own = { type: this.#letsIn(settled), meant: this.#standsIn(settled) };
      this.#taken.set(settled, own);
    }
    return { ...own, open: open?.level ?? null };
  }
  /** The kinds that a place has for good while the script is gone through: of an open one those above the level that is open. */
  #kindsOf(place: Place): Value {
    return this.#choosing.openOf(place)?.above ?? this.#choosing.settledOf(place);
  }
  kindsOfVariable(variable: Variable, kind: Kind): Value {
    return this.#kindsOf(this.ofVariableIn(variable, kind));
  }
  // DEPTH: a value is at most DEEPEST lists deep.
  #standsIn(settled: Value): Value {
    const { values } = this.#tools;
    const kinds = values.known(settled);
    if (kinds === values.none) return values.failed;
    return values.withParts(kinds, (part) => this.#standsIn(part));
  }
  /** What a level lets in that is settled: a `null` and any number beside a number. One that is not lets anything in. */
  // DEPTH: a value is at most DEEPEST lists deep.
  #letsIn(settled: Value): Value {
    const { values } = this.#tools;
    if (values.known(settled) === values.none) return values.unknown;
    const inside = values.withParts(settled, (part) => this.#letsIn(part));
    const isNumber = values.has(settled, "whole") || values.has(settled, "fraction");
    return values.sum([inside, values.null, isNumber ? values.number : values.none]);
  }
  /**
   * The type that a `return` is held against where none is written. One that may be anything leaves the result not known, and
   * holds up no other (V30 §17).
   */
  takenBy(now: Value, type: Value): Value {
    const { values } = this.#tools;
    const isLeftOpen = doubtIn(values, now, type) !== null && fits(now, type) !== "never";
    return isLeftOpen ? values.unknown : type;
  }

  // What is known of them.
  /** What is settled of a place: nothing at a level that is not decided yet. At the end it is the type that all stores give it. */
  typeOf(place: Place): Value {
    return this.#choosing.settledOf(place);
  }
  ofVariable(variable: Variable, kind: Kind): Value {
    if (variable.written !== null) return this.#tools.showing.ofPlan(variable.written);
    return this.typeOf(this.ofVariableIn(variable, kind));
  }
  /** What stands in a place with a written type, of which nothing else is known. */
  ofWrittenType(plan: TypePlan): Fact {
    const type = this.#tools.showing.ofPlan(plan);
    return this.#tools.facts.of(type, this.named(type, type));
  }
  /** What a copy may hold of a value in a place with this written type: any kind of a union, with the items it names. */
  named(type: Value, now: Value): Value {
    const { values } = this.#tools;
    const kinds = values.known(type);
    const isUnion =
      new Set(kinds.arms.map(({ kind }) => (kind === "fraction" ? "whole" : kind))).size > 1;
    const own = values.only(
      kinds,
      ({ kind }) =>
        isUnion ||
        values.has(now, kind) ||
        (kind === "fraction" && values.has(now, "whole")) ||
        (kind === "whole" && values.has(now, "fraction")),
    );
    return values.join(values.onlyNull(now), this.#knownIn(own));
  }
  /** A type as far as it says a kind: a list of which nobody knows the items says only that it is a list. */
  // DEPTH: a value is at most DEEPEST lists deep.
  #knownIn(type: Value): Value {
    const { values } = this.#tools;
    return values.withParts(type, (part) =>
      values.known(part) === values.none
        ? values.none
        : this.#knownIn(values.only(part, (arm) => !isOpen(arm))),
    );
  }
  /** What a parameter of which no call says anything gets: what is written for it, or what nobody knows. */
  unsaid({ variable }: Parameter): Fact {
    const { facts, values } = this.#tools;
    return variable.written === null
      ? facts.plain(values.unknown)
      : this.ofWrittenType(variable.written);
  }
}
/** What stands under a key, made where nothing does yet. */
function made<K, V>(all: Map<K, V>, key: K, make: () => V): V {
  let own = all.get(key);
  if (own === undefined) all.set(key, (own = make()));
  return own;
}
