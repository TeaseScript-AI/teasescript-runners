import { MemberIndex, serializableEquals } from "../../values/serializable-values.js";
import {
  isListView,
  isNativeComposite,
  type NativeSetView,
  type NativeView,
} from "./native-value.js";
import { nativeValueKey } from "./value-key.js";

type ReadIndexes = Map<NativeSetView, MemberIndex<NativeView>>;

/**
 * Searches and equality operators check immediate pairs before descending, as `serializableEquals` does.
 * A search can reach the same needle set in many rows. Only this read owns the indexes it builds.
 */
export function nativeReadEquality(): (left: NativeView, right: NativeView) => boolean {
  const indexes: ReadIndexes = new Map();
  return (left, right) => compare(left, right, indexes);
}

function membership(set: NativeSetView, indexes: ReadIndexes): MemberIndex<NativeView> {
  let index = indexes.get(set);
  if (index === undefined) {
    index = new MemberIndex(nativeValueKey, true, false);
    for (const item of set) index.add(item);
    indexes.set(set, index);
  }
  return index;
}

/**
 * List removal uses the right set's own index and defers every named child and a list's non-scalar elements.
 * The order can decide whether a key is too long (#6038).
 */
export function equalForRemoval(left: NativeView, right: NativeView): boolean {
  return compare(left, right, "remove");
}

function compare(left: NativeView, right: NativeView, schedule: ReadIndexes | "remove"): boolean {
  const pending: Array<readonly [NativeView, NativeView]> = [];
  // Only an immediate child calls back into pair, with defer set so it cannot descend another level.
  function pair(a: NativeView, b: NativeView, defer: boolean): boolean {
    if (schedule === "remove" && a === b) return true;
    if (a === null || b === null || typeof a !== "object" || typeof b !== "object") return a === b;
    if (isListView(a)) {
      if (!isListView(b) || a.length !== b.length) return false;
      if (defer) pending.push([a, b]);
      else
        for (let index = 0; index < a.length; index += 1) {
          const item = a[index]!;
          const other = b[index]!;
          if (schedule === "remove") {
            if (item === other) continue;
            if (typeof item !== "object" || item === null) return false;
            pending.push([item, other]);
          } else if (!pair(item, other, true)) return false;
        }
    } else if (isListView(b)) {
      return false;
    } else if (a.kind === "object" || a.kind === "dict") {
      if (b.kind !== a.kind) return false;
      const mine = a.kind === "object" ? a.properties : a.entries;
      const theirs = b.kind === "object" ? b.properties : b.entries;
      if (mine.size !== theirs.size) return false;
      if (defer) pending.push([a, b]);
      else
        for (const [name, item] of mine) {
          const other = theirs.get(name);
          if (other === undefined) return false;
          if (schedule === "remove") pending.push([item, other]);
          else if (!pair(item, other, true)) return false;
        }
    } else if (a.kind === "set") {
      if (b.kind !== "set" || a.size !== b.size) return false;
      if (defer) pending.push([a, b]);
      else if (schedule === "remove") {
        for (const item of a) if (!b.has(item)) return false;
      } else {
        const index = membership(b, schedule);
        for (const item of a) if (index.find(item) === undefined) return false;
      }
    } else {
      if (isNativeComposite(b) || !serializableEquals(a, b)) return false;
    }
    return true;
  }
  if (!pair(left, right, false)) return false;
  while (pending.length > 0) {
    const [a, b] = pending.pop()!;
    if (!pair(a, b, false)) return false;
  }
  return true;
}
