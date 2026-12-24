// Which stores into a handle's own property are judged as stores into a place declared with its type: a message's
// `text` (docs/specifications/type-inference-accepted-record/admission.md#r4-524), and every other property a handle
// can be assigned (docs/specifications/type-inference-accepted-record/admission.md#r4-549).

import type { Expression } from "../../../ast.js";
import { unwrap } from "../../../expression-children.js";
import {
  type HandleKind,
  type HandleValueType,
  handleProperty,
  isAssignableHandleProperty,
  isHandleKind,
  propertyTypeOn,
} from "../../../handle-members.js";
import type { Admission } from "../admission.js";
import type { Definition } from "../definitions.js";
import { withoutEmpty } from "../exact-path.js";
import type { SourceSite } from "../../graph.js";
import type { FlowNode } from "../flow-graph.js";
import { marked } from "../indexes/guards.js";
import { type Item, makeItem, onlyHandles } from "../items.js";
import { locationOf, removes, stablePath } from "../narrowing/narrowings.js";
import { operatorRow } from "../operator-table.js";
import { siteKey } from "../program.js";
import {
  handleStore,
  type PropertyStore,
  shownAs,
  storedHandle,
} from "../slice-syntax/handle-positions.js";
import { concrete, fits } from "./kinds.js";

/** A statement's own store into a property of handles, a handle kind it reaches, and its receiver's kinds. */
interface HandleStore {
  readonly statement: PropertyStore;
  readonly kind: HandleKind;
  readonly receiver: readonly Item[];
}

/** A judged store: the type `HANDLE_MEMBERS` gives the property, and what is judged of a `+=` or `-=` (`combined`). */
export interface JudgedStore extends HandleStore {
  readonly type: HandleValueType;
  readonly value?: readonly Item[];
}

/** The value of the expression at `site` at its own node, as `Answers.at` gives it to the route's screen. */
function itemsAtSite(admission: Admission, site: SourceSite): readonly Item[] {
  const { program, values } = admission.pass;
  const node = program.exprAt(site);
  const value = program.placeBySite.get(siteKey(site));
  if (node === null || value === undefined) return [];
  return withoutEmpty(admission.run(values.valueItems(value, node, [])));
}

function itemsAt(admission: Admission, file: number, expression: Expression): readonly Item[] {
  const { start, end } = unwrap(expression).span;
  return itemsAtSite(admission, { file, start: start.offset, end: end.offset });
}

/**
 * A store's receiver at `node` by its key, where no type test counts: guarded under an `if`'s test, and past a `while` a
 * handle's kind alone that the test removes, so that a kind the loop leaves keeps its error.
 */
function keyed(admission: Admission, d: Definition, node: FlowNode): readonly Item[] {
  const { guards, program, values } = admission.pass;
  const items = withoutEmpty(admission.run(values.keyItems(d.recv!, node, false, false)));
  if (d.into === undefined || guards.testless || !items.some((item) => isHandleKind(item.tag)))
    return items;
  const owner = program.projOf.get(d.into)?.owner;
  const site = owner === undefined ? null : program.place(owner).site;
  const expression = site === null ? undefined : program.exprAt(site)?.expression;
  const path = expression === undefined ? null : stablePath(program, site!.file, expression);
  if (path === null || !guards.narrowing.typeTests(path.root)) return items;
  const around = guards.narrowing.enclosing(locationOf(path, program.work), node, -1);
  return items.flatMap((item) =>
    isHandleKind(item.tag) && around.some(({ form }) => removes(form, item.tag, program.work))
      ? marked([item])
      : [item],
  );
}

/**
 * A store's receiver as its path is resolved, by its key (`keyed`). No variable's key tells a call's result, a value
 * written in place or a play's own handle in its blocks: its expression does, where it gives one kind of handle and
 * nothing else but `null`.
 */
export function storeReceiver(admission: Admission, d: Definition): readonly Item[] {
  const { program } = admission.pass;
  const items = keyed(admission, d, d.prep ?? d.node);
  if (d.kind !== "whole" || d.into === undefined) return items;
  if (program.place(d.place).kind.kind !== "value" && !program.hasOf.has(d.place)) return items;
  const owner = program.projOf.get(d.into)?.owner;
  const site = owner === undefined ? null : program.place(owner).site;
  const given = site === null ? [] : itemsAtSite(admission, site);
  return new Set(onlyHandles(given)).size === 1 ? given : items;
}

/**
 * A store's receiver (`resolved`, its `storeReceiver`) with, where it is handles alone, the kinds its path leads to
 * after the right side has run too (V30 §5).
 */
export function pathKinds(
  admission: Admission,
  d: Definition,
  resolved = storeReceiver(admission, d),
): readonly Item[] {
  if (d.kind !== "whole" || d.prep === null || onlyHandles(resolved) === null) return resolved;
  const tags = new Set(resolved.map((item) => item.tag));
  return [...resolved, ...keyed(admission, d, d.node).filter((item) => !tags.has(item.tag))];
}

/**
 * The store of `d` where it is its statement's own and its receiver's kinds are handles that can be assigned the
 * property and nothing else but `null`; else `null`. They are `pathKinds`, but a message's store reads its expression.
 * `asking` is called once the store qualifies by its form, before its kinds are asked.
 */
export function handleStoreOf(
  admission: Admission,
  d: Definition,
  asking?: (node: FlowNode) => void,
): HandleStore | null {
  if (d.kind !== "whole") return null;
  const statement = d.node.statement;
  if (statement === undefined || !handleStore(statement)) return null;
  const name = statement.target.property.name;
  if (d.path.at(-1) !== name) return null;
  asking?.(d.node);
  const receiver =
    d.recv === null || isAssignableHandleProperty("messageHandle", name)
      ? itemsAt(admission, d.node.file, statement.target.object)
      : pathKinds(admission, d);
  const kind = storedHandle(receiver, name);
  return kind === null ? null : { statement, kind, receiver };
}

/**
 * What `+=` or `-=` stores for each kind of its value, as the property's type `type` judges it: the value's own kind
 * where the result does not fit, `type` where it does. A kind without a result is the operator's error, but where the
 * property's own read tells it no type (`read`), and a `null` or an unknown value always is the operator's to report.
 */
function combined(
  operator: "+" | "-",
  type: HandleValueType,
  read: HandleValueType | undefined,
  value: readonly Item[],
): readonly Item[] {
  return value.map((item) => {
    if (!concrete(item)) return makeItem(type);
    const row = operatorRow(operator, [type, item.tag]);
    const wrong = row === undefined ? read === undefined : !fits(row.result, type, true);
    return wrong ? item : makeItem(type);
  });
}

/** A `handleStoreOf` as r4-524 or r4-549 judges it: `null` where its value is all of the property's type. */
export function judgeHandleStore(
  admission: Admission,
  d: Definition,
  store: HandleStore,
): JudgedStore | null {
  const { statement, kind } = store;
  const { name } = statement.target.property;
  const { operator } = statement;
  const { type } = handleProperty(kind, name)!.assign!;
  // (text takes no `-=`: the operator's own error)
  if (type === "string" && operator === "-=") return null;
  const value = itemsAt(admission, d.node.file, statement.value);
  const isType = (items: readonly Item[]): boolean =>
    shownAs(
      items.map((item) => item.tag),
      type,
    );
  if (kind === "messageHandle" || operator === "=")
    return isType(value) ? null : { ...store, type };
  // (the old value is read before the right side runs, by the expression)
  const old = onlyHandles(itemsAt(admission, d.node.file, statement.target.object)) ?? [];
  const stored = combined(operator === "+=" ? "+" : "-", type, propertyTypeOn(old, name), value);
  return isType(stored) ? null : { ...store, type, value: stored };
}

/** Whether the store of `d` is one `judgeHandleStore` judges. */
export function judgedHandleStore(admission: Admission, d: Definition): boolean {
  const store = handleStoreOf(admission, d);
  return store !== null && judgeHandleStore(admission, d, store) !== null;
}
