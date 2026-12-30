import type { DictLiteral, Expression, Statement } from "../../../ast.js";
import { dictMethod } from "../../../dict-operations.js";
import { unwrap } from "../../../expression-children.js";
import type { KnownValue } from "../../../static-evaluation.js";
import type { HeldNames } from "../../backend.js";
import type { PlaceId } from "../../graph.js";
import type { Answers } from "../answers.js";
import { flowNodeAt, siteKey, type SliceIndex } from "./slice-index.js";

/**
 * Which names the dict or the object of a variable can ever hold (#9434), at each read of it (`siteKey`), by every store
 * into it (`CoreProgram.writes`): a copy of it is another value, so no other line adds one. No entry where it starts as
 * anything but a dict literal, or a value from outside with a dict or an object literal as its `default:`. The new
 * checker's table of what a place may ever hold replaces this (#7927).
 */
export function heldNames(
  answers: Answers,
  index: SliceIndex,
  known: (expression: Expression) => KnownValue | undefined,
): ReadonlyMap<string, HeldNames> {
  const held = new Map<PlaceId, HeldNames>();
  for (const statement of index.statements) {
    if (statement.kind !== "letStatement" && statement.kind !== "globalStatement") continue;
    const start = statement.kind === "letStatement" ? statement.initializer : statement.initial;
    if (addNames(new Set(), start, known) === null) continue;
    const at = flowNodeAt(answers, index, statement);
    const place = at === undefined ? undefined : answers.at(at)?.place;
    if (place === undefined || place === null) continue;
    const stores = (answers.program().writes.get(place.id) ?? []).map(
      (site) => index.findExpressionAt(site) ?? index.findStatementAt(site),
    );
    const names = namesOf(start, stores, known);
    if (names !== null) held.set(place.id, names);
  }
  const reads = new Map<string, HeldNames>();
  if (held.size === 0) return reads;
  for (const read of index.reads) {
    const at = flowNodeAt(answers, index, read);
    const id = at === undefined ? null : answers.bindingAt(at);
    const names = id === null ? undefined : held.get(id);
    if (names !== undefined) reads.set(siteKey(index.fileOf(read), read.span), names);
  }
  return reads;
}

/** The names `start` and `stores` give: a store that is none of the forms here may add any. */
function namesOf(
  start: Expression,
  stores: readonly (Expression | Statement | undefined)[],
  known: (expression: Expression) => KnownValue | undefined,
): HeldNames | null {
  const names = new Set<string>();
  const own = addNames(names, start, known);
  if (own === null) return null;
  let closed = own.closed;
  for (const store of stores) if (!addStore(names, store, known)) closed = false;
  return { of: own.of, names, closed };
}

/** Adds the names that `store` gives the variable's dict or object, and whether these are all it can give. */
function addStore(
  names: Set<string>,
  store: Expression | Statement | undefined,
  known: (expression: Expression) => KnownValue | undefined,
): boolean {
  const changed = store?.kind === "expressionStatement" ? unwrap(store.expression) : store;
  if (changed?.kind === "callExpression") {
    const callee = unwrap(changed.callee);
    if (callee.kind !== "propertyAccessExpression") return false;
    // (a change inside one of its values adds no name to the dict itself)
    if (unwrap(callee.object).kind !== "identifier") return true;
    const changes = dictMethod(callee.property.name)?.changes;
    return changes === "removes" || changes === "clears";
  }
  if (changed?.kind === "globalStatement" && changed.assignment !== null)
    return addNames(names, changed.assignment.value, known)?.closed === true;
  if (changed?.kind !== "assignmentStatement") return false;
  const { target } = changed;
  if (target.kind === "identifier") return addNames(names, changed.value, known)?.closed === true;
  if (unwrap(target.object).kind !== "identifier") return true;
  if (target.kind === "propertyAccessExpression") {
    names.add(target.property.name);
    return true;
  }
  // (`+=` and `-=` read the key first, so they add none, V30 §40)
  if (changed.operator !== "=") return true;
  const key = known(target.index);
  if (typeof key !== "string") return false;
  names.add(key);
  return true;
}

/** Adds the names that `value` writes, or gives `null` where it is no literal with names and no value with one as default. */
function addNames(
  names: Set<string>,
  value: Expression,
  known: (expression: Expression) => KnownValue | undefined,
): Pick<HeldNames, "of" | "closed"> | null {
  const written = unwrap(value);
  if (written.kind === "dictLiteral") return { of: "dict", closed: addKeys(names, written, known) };
  const fallback = defaultOf(written);
  if (fallback === null) return null;
  const literal = unwrap(fallback);
  if (literal.kind === "dictLiteral") {
    addKeys(names, literal, known);
    return { of: "dict", closed: false };
  }
  if (literal.kind !== "objectLiteral") return null;
  for (const property of literal.properties) names.add(property.name.name);
  return { of: "object", closed: false };
}

/** Adds the keys of a dict literal, and whether each of them is known. */
function addKeys(
  names: Set<string>,
  literal: DictLiteral,
  known: (expression: Expression) => KnownValue | undefined,
): boolean {
  let closed = true;
  for (const entry of literal.entries) {
    const key = known(entry.key);
    if (typeof key === "string") names.add(key);
    else closed = false;
  }
  return closed;
}

/** The `default:` of a value from outside the script: a `load`, or JSON that `fromJson` reads. */
function defaultOf(value: Expression): Expression | null {
  if (value.kind === "loadExpression") return value.defaultValue;
  if (value.kind !== "callExpression") return null;
  const callee = unwrap(value.callee);
  if (callee.kind !== "identifier" || callee.name !== "fromJson") return null;
  for (const argument of value.arguments)
    if (argument.kind === "namedArgument" && argument.name.name === "default")
      return argument.value;
  return null;
}
