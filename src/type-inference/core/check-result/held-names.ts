import type { Expression, Statement } from "../../../ast.js";
import { dictMethod } from "../../../dict-operations.js";
import type { KnownValue } from "../../../static-evaluation.js";
import type { HeldNames } from "../../backend.js";
import type { PlaceId } from "../../graph.js";
import type { Answers } from "../answers.js";
import { flowNodeAt, siteKey, unwrapped, type SliceIndex } from "./slice-index.js";
import { typedDefault } from "./store-contracts.js";
import { partsOf } from "./tested-steps.js";
import type { AddedWays } from "./ways.js";

type Known = (expression: Expression) => KnownValue | undefined;

/**
 * Which names the dict or the object of a variable can ever hold (#9434), at each read of it (`siteKey`), by every store
 * into it (`CoreProgram.writes`): a copy of it is another value, so no other line adds one. Also at a `load` or a
 * `fromJson` itself, by its `default:`. The new checker's table of what a place may ever hold replaces this (#7927).
 */
export class HeldNamesIndex {
  readonly #answers: Answers;
  readonly #index: SliceIndex;
  readonly #known: Known;
  readonly #places = new Map<PlaceId, HeldNames>();

  public constructor(answers: Answers, index: SliceIndex, known: Known) {
    this.#answers = answers;
    this.#index = index;
    this.#known = known;
    for (const statement of index.statements) {
      this.#charge();
      if (statement.kind !== "letStatement" && statement.kind !== "globalStatement") continue;
      const start = this.#written(
        statement.kind === "letStatement" ? statement.initializer : statement.initial,
      );
      if (start === null) continue;
      const at = flowNodeAt(answers, index, statement);
      const place = at === undefined ? undefined : answers.at(at)?.place;
      if (place === undefined || place === null) continue;
      const held = this.#heldBy(place.id, start);
      if (held !== null) this.#places.set(place.id, held);
    }
  }

  /** What each read of a variable, and each value from outside with names in its default, can hold, by its place. */
  public bySite(): ReadonlyMap<string, HeldNames> {
    const found = new Map<string, HeldNames>();
    for (const expression of this.#index.expressions) {
      this.#charge();
      const held =
        expression.kind === "identifier"
          ? this.#heldAt(expression)
          : typedDefault(expression) === undefined
            ? undefined
            : this.#written(expression);
      if (held !== undefined && held !== null)
        found.set(siteKey(this.#index.fileOf(expression), expression.span), held);
    }
    return found;
  }

  /** The steps on a tested path of `is`, and the calls, that ask a dict for a key that no line adds. */
  public missingTests(): ReadonlySet<Expression> {
    const found = new Set<Expression>();
    if (this.#places.size === 0) return found;
    const program = this.#answers.program();
    for (const expression of this.#index.expressions) {
      this.#charge();
      if (expression.kind === "indexExpression") {
        if (
          program.onTestedPath(this.#index.site(expression)) &&
          this.#lacks(expression.object, expression.index)
        )
          found.add(expression);
      } else if (expression.kind === "callExpression") {
        const callee = unwrapped(this.#answers.work, expression.callee);
        const key = expression.arguments[0];
        if (callee.kind !== "propertyAccessExpression" || key?.kind !== "positionalArgument")
          continue;
        const missing = dictMethod(callee.property.name)?.missing;
        if ((missing === "false" || missing === "default") && this.#lacks(callee.object, key.value))
          found.add(expression);
      }
    }
    return found;
  }

  #lacks(object: Expression, key: Expression): boolean {
    const receiver = unwrapped(this.#answers.work, object);
    const held = receiver.kind === "identifier" ? this.#heldAt(receiver) : undefined;
    if (held === undefined || !held.closed) return false;
    const name = this.#known(key);
    return typeof name === "string" && !held.names.has(name);
  }

  #heldAt(read: Expression): HeldNames | undefined {
    if (this.#places.size === 0) return undefined;
    const at = flowNodeAt(this.#answers, this.#index, read);
    const id = at === undefined ? null : this.#answers.bindingAt(at);
    return id === null ? undefined : this.#places.get(id);
  }

  /** The names that `start` and each store into the variable `id` give it; `null` where one gives it another kind. */
  #heldBy(id: PlaceId, start: HeldNames): HeldNames | null {
    const names = new Set(start.names);
    let closed = start.closed;
    for (const site of this.#answers.program().writes.get(id) ?? []) {
      this.#charge();
      const store = this.#index.findExpressionAt(site) ?? this.#index.findStatementAt(site);
      if (store?.kind === "assignmentStatement" && store.target.kind === "identifier") {
        const value = this.#written(store.value);
        if (value === null || value.of !== start.of) return null;
        for (const name of value.names) names.add(name);
        closed &&= value.closed;
      } else {
        const added = this.#added(store);
        if (added === undefined) closed = false;
        else if (added !== null) names.add(added);
      }
    }
    return { of: start.of, names, closed };
  }

  /** The one name that a change to a part of a variable adds to it, or `null`; `undefined` for a form not read here. */
  #added(store: Expression | Statement | undefined): string | null | undefined {
    const { work } = this.#answers;
    const changed =
      store?.kind === "expressionStatement" ? unwrapped(work, store.expression) : store;
    if (changed?.kind === "callExpression") {
      const callee = unwrapped(work, changed.callee);
      if (callee.kind !== "propertyAccessExpression") return undefined;
      // (a change inside one of its values adds no name to the dict itself)
      if (unwrapped(work, callee.object).kind !== "identifier") return null;
      const changes = dictMethod(callee.property.name)?.changes;
      return changes === "removes" || changes === "clears" ? null : undefined;
    }
    if (changed?.kind !== "assignmentStatement" || changed.target.kind === "identifier")
      return undefined;
    const { target } = changed;
    if (unwrapped(work, target.object).kind !== "identifier") return null;
    if (target.kind === "propertyAccessExpression") return target.property.name;
    // (`+=` and `-=` read the key first, so they add none, V30 §40)
    if (changed.operator !== "=") return null;
    const key = this.#known(target.index);
    return typeof key === "string" ? key : undefined;
  }

  /** The names `value` writes: a dict literal's, all it holds, or those of a value from outside's `default:`. */
  #written(value: Expression): HeldNames | null {
    const node = unwrapped(this.#answers.work, value);
    const fallback = typedDefault(node);
    const literal =
      fallback === undefined || fallback === null ? node : unwrapped(this.#answers.work, fallback);
    if (literal.kind !== "dictLiteral" && (literal === node || literal.kind !== "objectLiteral"))
      return null;
    const { parts, open } = partsOf(literal, this.#known, () => this.#charge());
    return {
      of: literal.kind === "dictLiteral" ? "dict" : "object",
      names: new Set(parts.keys()),
      closed: literal === node && !open,
    };
  }

  #charge(): void {
    this.#answers.work.charge("indexSteps");
  }
}

/** What the ways take where each test in `missing` answers that its key is missing. */
export function toldWays(missing: ReadonlySet<Expression>): AddedWays {
  return {
    condition: (node) =>
      node.kind === "callExpression" && missing.has(node) && isContains(node)
        ? [false, true]
        : undefined,
    empty: () => false,
    found: (step) => (missing.has(step) ? "missing" : undefined),
  };
}

/** What the ways take where no test in `missing` has a known answer; their known values leave its calls out too. */
export function untoldWays(missing: ReadonlySet<Expression>): AddedWays {
  return {
    condition: () => undefined,
    empty: () => false,
    found: (step) => (missing.has(step) ? "either" : undefined),
  };
}

function isContains(call: Extract<Expression, { readonly kind: "callExpression" }>): boolean {
  return (
    call.callee.kind === "propertyAccessExpression" &&
    dictMethod(call.callee.property.name)?.missing === "false"
  );
}
