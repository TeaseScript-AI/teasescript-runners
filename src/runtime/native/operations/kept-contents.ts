import { NativeSet } from "../values/native-set.js";
import { NativeDict, type NativeList } from "../values/native-value.js";
import { forgetSettled } from "./settled-items.js";

/**
 * The values `method` changes in place while a stage runs caller code, each with what gives it back its contents from
 * before its first change: a list's items, a set's members, a dict's entries in their order. It gives them back in
 * place, so every holder of a value (a global, a speaker, a variable of a frame, an element) sees them again.
 */
export type KeptContents = Map<NativeList | NativeSet | NativeDict, () => void>;

export function keepContents(
  kept: KeptContents | null,
  value: NativeList | NativeSet | NativeDict,
): void {
  if (kept === null || kept.has(value)) return;
  if (value instanceof NativeDict) {
    const entries = [...value.entries];
    kept.set(value, () => {
      value.entries.clear();
      for (const [key, entry] of entries) value.entries.set(key, entry);
    });
  } else if (value instanceof NativeSet) {
    const members = [...value];
    kept.set(value, () => {
      // A cleared set has no index, so its members go back as they were, without a check against each other.
      value.clear();
      for (const member of members) value.appendUnindexed(member);
    });
  } else {
    const items = [...value];
    kept.set(value, () => {
      value.length = 0;
      for (const item of items) value.push(item);
      forgetSettled(value);
    });
  }
}

export function putBackContents(kept: KeptContents): void {
  for (const putBack of kept.values()) putBack();
}
