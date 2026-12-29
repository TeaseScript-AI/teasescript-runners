// The kinds a list's items settle (#3706, V30 §12), which an add's `AddCheckPlan` compares each added item with: a
// `null` settles nothing and fits anywhere, a whole and a non-whole number are one kind, and a property settles on its
// first non-null value. Derived from the items, never saved: a list with no fold here (restored, copied, rebuilt by a
// seek, given back by `keepContents`) folds its items again at its next checked add.
import type { TypePlan } from "../../../plan/model.js";
import { familyOf, valueKindOf, type ValueKind } from "../../../values/value-kinds.js";
import { isObject } from "../../../values/value-predicates.js";
import type { SerializableRuntimeValue } from "../../../values/value-shapes.js";
import { toCanonical } from "../values/codec.js";
import type { NativeValue } from "../values/native-value.js";

/** A path of the items: the kind its first non-null value gave (`null`: none yet), and its properties' paths by name. */
interface Settled {
  kind: ValueKind | null;
  readonly fields: Map<string, Settled>;
}

/** A property step from the item to a path, for the message of a value that does not fit there. */
interface Step {
  readonly name: string;
  readonly parent: Step | null;
}

/** Each list's fold: its root path, and how many of its items, in order, it holds. */
const folds = new WeakMap<readonly NativeValue[], { readonly root: Settled; folded: number }>();

/** Drops `list`'s fold, as `keepContents` gives the list its earlier items back. */
export function forgetSettled(list: readonly NativeValue[]): void {
  folds.delete(list);
}

/**
 * An add's comparison of `items`, about to be added to `list` in order: each, after `own`, has at each path the kind
 * the list's and the batch's earlier items settled, else `mismatch`'s fault by the type of those kinds, settling nothing
 * of the batch. `commit` keeps the batch's kinds once the items are added; `undo` drops them. Work: the items' paths,
 * and the list's items once after a fold is lost.
 */
export function settleItems(
  list: readonly NativeValue[],
  items: readonly NativeValue[],
  own: (value: SerializableRuntimeValue) => void,
  mismatch: (value: SerializableRuntimeValue, kinds: TypePlan) => void,
): { commit(): void; undo(): void } {
  let fold = folds.get(list);
  if (fold === undefined || fold.folded > list.length) {
    fold = { root: { kind: null, fields: new Map() }, folded: 0 };
    folds.set(list, fold);
  }
  // (a list's own items were each compared when added: folded again in order, and compared again on the way)
  for (; fold.folded < list.length; fold.folded += 1)
    settle(fold.root, toCanonical(list[fold.folded]!), mismatch, null);
  const journal: (() => void)[] = [];
  const undo = (): void => {
    for (let at = journal.length - 1; at >= 0; at -= 1) journal[at]!();
  };
  try {
    for (const item of items) {
      const value = toCanonical(item);
      own(value);
      settle(fold.root, value, mismatch, journal);
    }
  } catch (error) {
    undo();
    throw error;
  }
  const settled = fold;
  return {
    commit: () => {
      settled.folded += items.length;
    },
    undo,
  };
}

/**
 * Settles `value`'s paths below `root`, each undone by an entry of `journal` (`null`: kept); at a path whose kind
 * differs, `mismatch`'s fault by the type of that kind at that path.
 */
function settle(
  root: Settled,
  value: SerializableRuntimeValue,
  mismatch: (value: SerializableRuntimeValue, kinds: TypePlan) => void,
  journal: (() => void)[] | null,
): void {
  const pending: [Settled, SerializableRuntimeValue, Step | null][] = [[root, value, null]];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    const [at, current, path] = next;
    if (current === null) continue;
    const kind = familyOf(valueKindOf(current));
    if (at.kind === null) {
      at.kind = kind;
      journal?.push(() => {
        at.kind = null;
      });
    } else if (at.kind !== kind) {
      let type = typeOfKind(at.kind);
      for (let step = path; step !== null; step = step.parent)
        type = { kind: "object", properties: [{ name: step.name, type }] };
      mismatch(value, type);
      throw new Error(`The matcher took a value of another kind than '${at.kind}'.`);
    }
    if (!isObject(current)) continue;
    for (const { name, value: part } of current.properties) {
      if (part === null) continue;
      let field = at.fields.get(name);
      if (field === undefined) {
        const made: Settled = { kind: null, fields: new Map() };
        at.fields.set(name, (field = made));
        journal?.push(() => {
          at.fields.delete(name);
        });
      }
      pending.push([field, part, { name, parent: path }]);
    }
  }
}

/** The type that takes every value of `kind` and no other: a collection's or an object's with no parts named. */
function typeOfKind(kind: ValueKind): TypePlan {
  if (kind === "list" || kind === "set" || kind === "dict") return { kind, element: null };
  if (kind === "object") return { kind, properties: [] };
  return { kind };
}
