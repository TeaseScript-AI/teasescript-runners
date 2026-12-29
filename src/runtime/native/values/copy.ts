import {
  isListView,
  isNativeComposite,
  NativeDict,
  NativeObject,
  type NativeComposite,
  type NativeCompositeView,
  type NativeListView,
  type NativeValue,
  type NativeView,
} from "./native-value.js";
import { NativeSet } from "./native-set.js";

/**
 * An independent copy of a value: every list, object, dict and set in it is new, and primitives and leaf records, which
 * nothing changes in place, are shared. A copied set builds its index again at its first operation. Deep values are
 * copied without recursion on the JavaScript call stack. It is how a view becomes a value of its own.
 */
export function copyNativeValue(value: NativeView): NativeValue {
  if (!isNativeComposite(value)) return value;
  const work: CopyWork = [];
  const root = startedCopy(value, work);
  while (work.length > 0) {
    const [source, target] = work.pop()!;
    if (isListView(source)) {
      // EVIDENCE: invariant: `startedCopy` pairs each list with a new empty list.
      const items = target as NativeValue[];
      // Filled by `push`, so that the copy is a packed array, as fast to index as its source.
      for (let index = 0, length = source.length; index < length; index += 1)
        items.push(partCopy(source[index]!, work));
    } else if (source.kind === "set") {
      // EVIDENCE: invariant: `startedCopy` pairs each set with a new set; copies of unique members are unique.
      const set = target as NativeSet;
      for (const item of source) set.appendUnindexed(partCopy(item, work));
    } else {
      const from = source.kind === "object" ? source.properties : source.entries;
      // EVIDENCE: invariant: `startedCopy` pairs each object with a new object and each dict with a new dict.
      const into =
        target instanceof NativeObject ? target.properties : (target as NativeDict).entries;
      for (const [name, part] of from) into.set(name, partCopy(part, work));
    }
  }
  return root;
}

/** The copies that are still empty, each with the value it is filled from. */
type CopyWork = Array<readonly [NativeCompositeView, NativeComposite]>;

function partCopy(part: NativeView, work: CopyWork): NativeValue {
  return isNativeComposite(part) ? startedCopy(part, work) : part;
}

/**
 * The new list, object, dict or set that is the copy of `value`, the one place that makes it: whole for a list that
 * holds none of these, else empty and in `work`.
 */
function startedCopy(value: NativeCompositeView, work: CopyWork): NativeComposite {
  if (isListView(value) && !holdsComposite(value)) {
    // EVIDENCE: invariant: no item is a composite, so each is a native value and no view of one.
    return value.slice() as NativeValue[];
  }
  const copied = emptyCopy(value);
  work.push([value, copied]);
  return copied;
}

function holdsComposite(list: NativeListView): boolean {
  for (let index = 0, length = list.length; index < length; index += 1)
    if (isNativeComposite(list[index]!)) return true;
  return false;
}

function emptyCopy(value: NativeCompositeView): NativeComposite {
  if (isListView(value)) return [];
  if (value.kind === "object") return new NativeObject();
  if (value.kind === "dict") return new NativeDict();
  return new NativeSet();
}
