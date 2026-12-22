// The one check a list join into a parameter without a written type owes where its function has one call (accepted
// record r4-528): every execution owes that call's check, so the route uses that one whole-list check for the join's
// items instead of refusing the place (`untypedFunctionPlace`); the store's warning, where the analysis reports one,
// names the call.
import type {
  CallExpression,
  Expression,
  FunctionDeclaration,
  Identifier,
  LetStatement,
} from "../../../ast.js";
import type { TypeCheckPlan, TypePlan } from "../../../plan/model.js";
import type { PlaceId, SourceSite } from "../../graph.js";
import type { Answers } from "../answers.js";
import type { Obligation } from "../result.js";
import { type SourceCall, type SourceInventory, sourceInventory } from "../region/source-calls.js";
import {
  declarations,
  type SliceIndex,
  type Store,
  storedValue,
  storePlace,
  unwrap,
} from "./slice-index.js";
import type { Contracts } from "./store-contracts.js";

/** A join the proof holds for: its check, the items of its joined list, their kind, and its call for the warning. */
export interface ProvedJoin {
  readonly check: TypeCheckPlan;
  readonly items: ReadonlySet<Expression>;
  readonly kind: PrimitiveKind;
  readonly calls: readonly SourceSite[];
}

type PrimitiveKind = "integer" | "number" | "string" | "boolean";

interface Uses {
  readonly writers: ReadonlyMap<PlaceId, readonly (Store | CallExpression)[]>;
  readonly taken: ReadonlyMap<PlaceId, readonly Expression[]>;
}

/** Whether a join's check covers an obligation at `expression`: one of its items, against the list's kind alone. */
export function joinCovers(
  join: ProvedJoin,
  expression: Expression,
  obligation: Obligation,
): boolean {
  return (
    join.items.has(expression) &&
    obligation.against.length === 1 &&
    obligation.against[0] === join.kind
  );
}

/**
 * The proof, once per store: `p += [a, …]` in a function's body, `p` without a written type, no default; one top-level
 * call, by position, whose argument for `p` is a `let` seeded by one primitive kind's list literal, with no other store
 * or copy; items host values or literals of that kind; no other store into `p`; its contract exactly that list.
 */
export class SingleCallJoins {
  readonly #proved = new Map<Store, ProvedJoin | null>();
  #inventory: SourceInventory | null = null;
  #lets: ReadonlyMap<PlaceId, LetStatement> | null = null;
  #byPlace: Uses | null = null;

  public constructor(
    private readonly answers: Answers,
    private readonly index: SliceIndex,
    private readonly contracts: Contracts,
  ) {}

  public proved(store: Store): ProvedJoin | null {
    let known = this.#proved.get(store);
    if (known === undefined) this.#proved.set(store, (known = this.#prove(store)));
    return known;
  }

  #prove(store: Store): ProvedJoin | null {
    if (
      store.kind !== "assignmentStatement" ||
      store.operator !== "+=" ||
      store.target.kind !== "identifier"
    )
      return null;
    const fn = this.index.functionOf(store);
    if (fn === undefined || !fn.body.statements.includes(store)) return null;
    const parameter = this.index.parameterNamed(fn, store.target.name);
    if (
      parameter === undefined ||
      parameter.typeAnnotation !== null ||
      fn.parameters.some((each) => each.defaultValue !== null)
    )
      return null;
    const joined = unwrap(storedValue(store));
    const place = storePlace(this.answers, this.index, store);
    if (joined.kind !== "listLiteral" || place === null || place.path.length > 0) return null;
    const only = this.#onlyCall(fn);
    if (only === null) return null;
    const { call, file } = only;
    const argument = unwrap(call.arguments[fn.parameters.indexOf(parameter)]!.value);
    const seed = argument.kind === "identifier" ? this.#binding(argument) : null;
    const declaration = seed === null ? undefined : this.#letsOf().get(seed);
    const kind =
      declaration === undefined || declaration.typeAnnotation !== null
        ? null
        : seededKind(unwrap(declaration.initializer));
    if (kind === null || seed === null || declaration === undefined) return null;
    for (const item of joined.elements) {
      const at = unwrap(item);
      if (literalKind(at) === kind) continue;
      if (at.kind !== "identifier" || !this.#host(at)) return null;
    }
    if (
      !this.#onlyWriter(place.id, store) ||
      !this.#onlyWriter(seed, null) ||
      this.#copied(seed, argument)
    )
      return null;
    const check = this.contracts.stored(store);
    if (
      check === null ||
      check.place !== `'${parameter.name.name}'` ||
      !sameType(check.type, { kind: "list", element: { kind } })
    )
      return null;
    return {
      check,
      items: new Set(joined.elements.map(unwrap)),
      kind,
      calls: [{ file, start: call.span.start.offset, end: call.span.end.offset }],
    };
  }

  /**
   * The function's one call in the analysis's view (an identity call read as its argument, #3856), live, dead and after
   * `exit` alike, where it is a direct one with each argument.
   */
  #onlyCall(fn: FunctionDeclaration): SourceCall | null {
    this.#inventory ??= sourceInventory(
      this.answers.identity.request.files.map((file) => file.program),
      this.answers.program().work,
    );
    const calls = this.#inventory.callsOf(fn);
    if (calls.length !== 1) return null;
    const only = calls[0]!;
    return only.inside === null &&
      only.within === null &&
      only.call.argumentStyle === "positional" &&
      only.call.arguments.length === fn.parameters.length
      ? only
      : null;
  }

  #letsOf(): ReadonlyMap<PlaceId, LetStatement> {
    return (this.#lets ??= declarations(this.answers, this.index));
  }

  #binding(read: Identifier): PlaceId | null {
    if (!this.index.knows(read)) return null;
    const node = this.answers.graph.expressionAt(this.index.site(read));
    return node === undefined ? null : this.answers.bindingAt(node);
  }

  #host(read: Identifier): boolean {
    const binding = this.#binding(read);
    return binding !== null && this.answers.isHost(binding);
  }

  /** Whether `writer` is the only store of the slice into place `id`, `null` for none: no assignment and no add. */
  #onlyWriter(id: PlaceId, writer: Store | null): boolean {
    const writers = this.#uses().writers.get(id) ?? [];
    return writer === null ? writers.length === 0 : writers.length === 1 && writers[0] === writer;
  }

  /** Whether a store other than the call's argument takes a value that reads place `id`. */
  #copied(id: PlaceId, argument: Expression): boolean {
    return (this.#uses().taken.get(id) ?? []).some((read) => read !== argument);
  }

  /**
   * Once, by place: the slice's assignments and adds into it (an add's receiver by its read where the walk names no
   * place), and its reads that a store's value holds.
   */
  #uses(): Uses {
    if (this.#byPlace !== null) return this.#byPlace;
    const work = this.answers.program().work;
    const writers = new Map<PlaceId, (Store | CallExpression)[]>();
    const taken = new Map<PlaceId, Expression[]>();
    const add = <T>(map: Map<PlaceId, T[]>, id: PlaceId | null | undefined, value: T): void => {
      work.charge("applications");
      if (id === null || id === undefined) return;
      const list = map.get(id);
      if (list === undefined) map.set(id, [value]);
      else list.push(value);
    };
    for (const store of [...this.index.assignments, ...this.index.adds])
      add(writers, storePlace(this.answers, this.index, store)?.id, store);
    for (const call of this.index.otherAdds) {
      const receiver =
        call.callee.kind === "propertyAccessExpression" ? unwrap(call.callee.object) : null;
      if (receiver?.kind === "identifier") add(writers, this.#binding(receiver), call);
    }
    for (const read of this.index.reads)
      if (this.index.storeOf(read) !== undefined) add(taken, this.#binding(read), read);
    return (this.#byPlace = { writers, taken });
  }
}

/** The kind of a list literal whose items are all literals of one primitive kind, else `null`. */
function seededKind(value: Expression): PrimitiveKind | null {
  if (value.kind !== "listLiteral" || value.elements.length === 0) return null;
  const kind = literalKind(unwrap(value.elements[0]!));
  return kind !== null && value.elements.every((item) => literalKind(unwrap(item)) === kind)
    ? kind
    : null;
}

function literalKind(value: Expression): PrimitiveKind | null {
  switch (value.kind) {
    case "numberLiteral":
      return value.numericType;
    case "booleanLiteral":
      return "boolean";
    case "stringLiteral":
      return value.parts.every((part) => part.kind === "stringText") ? "string" : null;
    default:
      return null;
  }
}

function sameType(a: TypePlan, b: TypePlan): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}
