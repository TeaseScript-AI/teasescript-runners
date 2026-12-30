import type { AddCheckPlan, PlanSourceLocation, TypeCheckPlan } from "../../../plan/model.js";
import { copySpan } from "../../../plan/source-location.js";
import { describeValue } from "../../../values/value-kinds.js";
import { booleanOptionMessage } from "../../../argument-rules.js";
import {
  missingPropertyMessage,
  objectsNeededMessage,
  propertyNameMessage,
} from "../../../list-function-rules.js";
import { listArgumentMessage } from "../../../list-methods.js";
import { RuntimeFault } from "../../errors.js";
import { shuffleOrder, type LibraryDraws } from "../../expression-rules/draws.js";
import { listPositionValue, STOPS } from "../../values/access-rules.js";
import { sortOrder } from "../../values/collection-operations.js";
import {
  checkCollectionLength,
  collectionTooLong,
  MAX_COLLECTION_LENGTH,
} from "../../values/collection-size.js";
import { isRange, isSet } from "../../../values/value-predicates.js";
import { assertPartType, assertValueType } from "../../values/value-types.js";
import { toCanonical } from "../values/codec.js";
import { copyNativeValue } from "../values/copy.js";
import { equalForRemoval } from "../values/equality.js";
import { NativeSet } from "../values/native-set.js";
import {
  isNativeComposite,
  type NativeDict,
  NativeObject,
  type NativeValue,
} from "../values/native-value.js";
import { VIEW_TYPES } from "../values/type-checks.js";
import type { SerializableRuntimeValue } from "../../../values/value-shapes.js";
import { settleItems } from "./settled-items.js";

// Native/canonical mutation parity and current-value copies: src/runtime/native/README.md, duplication table.

/** What a change reads besides its receiver and arguments. */
export interface ChangeFacts {
  readonly span: PlanSourceLocation;
  /**
   * `add`'s and `addAll`'s element check, from the plan, at the argument's span; `null` without one. A list's
   * `AddCheckPlan` compares the items with the list's (`settleItems`).
   */
  readonly added: {
    readonly check: TypeCheckPlan | AddCheckPlan;
    readonly span: PlanSourceLocation;
  } | null;
  /** How a failure names the receiver, read only for one. */
  receiverLabel(): string | null;
  /** `TSW002` at the call. */
  warnUnchanged(message: string): void;
  readonly draws: LibraryDraws;
  /**
   * Checks what a change adds to the list before it changes anything (`checkAddedToNativeList`), `elements` where
   * `added` are the elements of an added list.
   */
  adds(added: readonly NativeValue[], elements?: true): void;
}

/** `name`, a method that changes a list, on `list` with its evaluated arguments: its result. */
export function changeList(
  facts: ChangeFacts,
  list: NativeValue[],
  name: string,
  positional: readonly NativeValue[],
  named: Readonly<Record<string, NativeValue>>,
): NativeValue {
  const { span } = facts;
  switch (name) {
    case "add": {
      const value = positional[0]!;
      const settled = settling(facts, list, [value], false);
      try {
        checkCollectionLength("list", list.length + 1, list.length, "add(...)", span);
        facts.adds([value]);
      } catch (error) {
        settled?.undo();
        throw error;
      }
      // The list takes a value of its own, a copy of the argument.
      list.push(copyNativeValue(value));
      settled?.commit();
      return null;
    }
    case "addAll": {
      const other = positional[0]!;
      if (!Array.isArray(other)) {
        const canonical = toCanonical(other);
        throw new RuntimeFault(
          "TSV043",
          listArgumentMessage(
            name,
            "list",
            describeValue(canonical),
            isSet(canonical) ? "set" : isRange(canonical) ? "range" : "other",
          ),
          copySpan(span),
        );
      }
      // Every element is checked before any is added.
      const settled = settling(facts, list, other, true);
      try {
        checkCollectionLength(
          "list",
          list.length + other.length,
          Math.max(list.length, other.length),
          "addAll(...)",
          span,
        );
        facts.adds(other, true);
      } catch (error) {
        settled?.undo();
        throw error;
      }
      // Copies are taken first, so a list can add itself.
      const added = other.map(copyNativeValue);
      for (const item of added) list.push(item);
      settled?.commit();
      return null;
    }
    case "remove": {
      const value = positional[0]!;
      const index = list.findIndex((item) => equalForRemoval(item, value));
      if (index >= 0) removeListItem(list, index);
      else facts.warnUnchanged("remove(...) found no matching value, so the list is unchanged.");
      return null;
    }
    case "removeAt": {
      const index = listPositionValue(
        list.length,
        toCanonical(positional[0]!),
        "remove",
        {
          get owner() {
            return facts.receiverLabel();
          },
          index: null,
        },
        span,
        STOPS,
      );
      return removeListItem(list, index);
    }
    case "removeFirst":
    case "removeLast":
      if (list.length === 0)
        throw new RuntimeFault(
          "TSR018",
          `Cannot call ${name}() on an empty list. Check that the list's length is above 0 first.`,
          copySpan(span),
        );
      return removeListItem(list, name === "removeFirst" ? 0 : list.length - 1);
    case "clear":
      list.length = 0;
      return null;
    case "sort":
      reorderList(list, sortedOrder(list, named, span));
      return null;
    case "shuffle":
      reorderList(
        list,
        shuffleOrder(facts.draws, list.length, () => list.map(toCanonical), span),
      );
      return null;
    // The last element first: the old indexes from the end.
    case "reverse":
      reorderList(
        list,
        list.map((_, index) => list.length - 1 - index),
      );
      return null;
    default:
      throw new Error(`'${name}' is no method that changes a list.`);
  }
}

/** `name`, a method that changes a set, on `set` with its evaluated arguments: its result. */
export function changeSet(
  facts: ChangeFacts,
  set: NativeSet,
  name: string,
  positional: readonly NativeValue[],
): NativeValue {
  switch (name) {
    case "add": {
      const value = positional[0]!;
      if (facts.added !== null) {
        const { check } = facts.added;
        // (an add checked against its list's items takes a list alone: a malformed save can hold a set there, #3706)
        if ("first" in check) {
          const name = facts.receiverLabel();
          const place = name === null ? "the list" : `'${name}'`;
          VIEW_TYPES.assertValueType(
            set,
            { type: { kind: "list", element: null }, place },
            facts.span,
          );
          throw new Error("The matcher took a set for a list.");
        }
        VIEW_TYPES.assertValueType(value, check, facts.added.span);
      }
      const member = set.has(value);
      if (set.size >= MAX_COLLECTION_LENGTH && !member)
        throw collectionTooLong("set", "add(...)", facts.span, set.size + 1);
      // The set takes a member of its own, a copy of the argument.
      if (!member) set.add(copyNativeValue(value));
      return null;
    }
    case "remove":
      set.remove(positional[0]!);
      return null;
    case "clear":
      set.clear();
      return null;
    default:
      throw new Error(`'${name}' is no method that changes a set.`);
  }
}

/**
 * An add's check of `items` before `list` takes them, in order, by `assertPartType` where they are an added list's
 * `elements`, else by `assertValueType`: an ordinary check of each item's view; an `AddCheckPlan`'s own type and its
 * comparison with the list's items, its fault by that check too, on the canonical copies `settleItems` reads, whose
 * settlements the add commits or undoes.
 */
function settling(
  facts: ChangeFacts,
  list: readonly NativeValue[],
  items: readonly NativeValue[],
  elements: boolean,
): { commit(): void; undo(): void } | null {
  if (facts.added === null) return null;
  const { check, span } = facts.added;
  if (!("first" in check)) {
    const own = elements ? VIEW_TYPES.assertPartType : VIEW_TYPES.assertValueType;
    for (const item of items) own(item, check, span);
    return null;
  }
  const { type, place } = check;
  const own = elements ? assertPartType : assertValueType;
  return settleItems(
    list,
    items,
    (value) => {
      if (type !== undefined) own(value, { type, place }, span);
    },
    (value, kinds) => own(value, { type: kinds, place }, span),
  );
}

/** A dict's `remove` of `key`, which it has: its value. */
export function removeDictEntry(dict: NativeDict, key: string): NativeValue {
  const value = dict.entries.get(key)!;
  dict.entries.delete(key);
  return value;
}

/** A dict's `clear`. */
export function clearDict(dict: NativeDict): NativeValue {
  dict.entries.clear();
  return null;
}

/** The order `sort` puts `list` in, by its elements or by the property its `by:` names of each (V30 §16). */
function sortedOrder(
  list: readonly NativeValue[],
  { by, descending = false }: Readonly<Record<string, NativeValue>>,
  span: PlanSourceLocation,
): number[] {
  if (typeof descending !== "boolean")
    throw new RuntimeFault(
      "TSV043",
      booleanOptionMessage("sort", "descending", describeValue(toCanonical(descending))),
      copySpan(span),
    );
  if (by !== undefined && typeof by !== "string")
    throw new RuntimeFault(
      "TSV043",
      propertyNameMessage("sort", "by", describeValue(toCanonical(by))),
      copySpan(span),
    );
  const values = by === undefined ? list : list.map((item) => sortedProperty(item, by, span));
  // A sortable value is a scalar or a leaf record, one value in both forms; any other fails, on a copy.
  // EVIDENCE: invariant: a native leaf is its canonical record, frozen.
  const items = values.some((value) => isNativeComposite(value))
    ? values.map(toCanonical)
    : (values as readonly SerializableRuntimeValue[]);
  return sortOrder(items, span, by, descending);
}

/** The property `by` of an element of a list that `sort` orders by it. */
function sortedProperty(item: NativeValue, by: string, span: PlanSourceLocation): NativeValue {
  if (!(item instanceof NativeObject))
    throw new RuntimeFault(
      "TSV043",
      objectsNeededMessage("sort", "by", describeValue(toCanonical(item))),
      copySpan(span),
    );
  const value = item.properties.get(by);
  if (value === undefined)
    throw new RuntimeFault("TSV043", missingPropertyMessage("sort", by), copySpan(span));
  return value;
}

/** Puts the items in `order` (old indexes). */
function reorderList(list: NativeValue[], order: readonly number[]): void {
  const items = order.map((old) => list[old]!);
  for (const [index, item] of items.entries()) list[index] = item;
}

function removeListItem(list: NativeValue[], index: number): NativeValue {
  return list.splice(index, 1)[0]!;
}
