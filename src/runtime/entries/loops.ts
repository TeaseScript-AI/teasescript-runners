import { isRepeatCount } from "../../loop-rules.js";
import { rangeLength } from "../../range-checks.js";
import { assertIntegerRange } from "../expression-rules/support.js";
import { toCanonical } from "../native/values/codec.js";
import { copyNativeValue } from "../native/values/copy.js";
import { NativeSet } from "../native/values/native-set.js";
import { NativeDict, type NativeValue } from "../native/values/native-value.js";
import {
  badLoopSource,
  badRepeatCount,
  FOR_LOOP_SUBJECT,
  isLoopSource,
  type LoopFacts,
} from "../values/loop-checks.js";
import type { EntryState } from "../operations/catch-up-state.js";
import type { PlaceId, SessionState } from "./library.js";
import { atPlace } from "./support.js";

/**
 * The entries that check what a loop counts or goes through, by the rules of `../values/loop-checks.ts`, their rules
 * failing at `P`'s span. None writes state or events. Each reads its operand natively, converting it only for a message.
 */
export interface LoopEntries {
  /**
   * A `repeat`'s count, `count` itself when `isRepeatCount` accepts it (a safe whole number of at least 0), else
   * `TSR043` naming the count by `label`. Accepted, it builds nothing but the closure every entry builds.
   */
  repeatCount(
    constant: { readonly label: string | null },
    place: PlaceId,
    count: NativeValue,
  ): number;
  /**
   * What a `for` loop goes through, `value` as it is at its start: with `K.valueVariable` only a dict, else a list, set,
   * dict or range (`isLoopSource`), else `TSR044` by `K` (`badLoopSource`), the pair's rule before the source's; then
   * a range it cannot count, `TSR045` (`assertIntegerRange`). Gives a new `LoopSource`, `base` 0: a list's items and a
   * set's members copied, a dict's keys taken and, with a value variable, its values copied, at the call; a range, none.
   */
  forSource(constant: LoopFacts, place: PlaceId, value: NativeValue): LoopSource;
}

/**
 * What a `for` loop goes through, in `length` rounds, the original count: round `i` binds `items[i - base]`, or
 * `start + i` where `items` is `null` (a range); with a value variable its key `items[2 * (i - base)]` and its value
 * the next item, each bound as it is. A cell below the position is never read as an item: generated code may null it.
 * `base`, round of index 0 (also with none left): 0 for a range and from `forSource`, else where a restore or fork cut.
 */
export interface LoopSource {
  readonly items: NativeValue[] | null;
  readonly start: number;
  readonly length: number;
  readonly base: number;
}

/** The index in `source.items` of the first item still ahead at `position`, 0 where no position is set. */
export function loopItemsFrom(source: LoopSource, position: unknown, pairs: boolean): number {
  return typeof position === "number" ? (pairs ? 2 : 1) * (position - source.base) : 0;
}

/** The loop entries for the session `state` is. */
export function loopEntries<S extends EntryState<S>>(state: SessionState<S>): LoopEntries {
  return {
    repeatCount: ({ label }, place, count) =>
      atPlace(state, place, () => {
        if (typeof count === "number" && isRepeatCount(count)) return count;
        throw badRepeatCount(toCanonical(count), label, state.span(place));
      }),
    forSource: (loop, place, value) =>
      atPlace(state, place, (): LoopSource => {
        const pair = loop.valueVariable !== null;
        const kind = Array.isArray(value)
          ? "list"
          : typeof value === "object" && value !== null
            ? value.kind
            : null;
        if (!isLoopSource(kind, pair) || typeof value !== "object" || value === null)
          throw badLoopSource(toCanonical(value), loop, state.span(place));
        // Its record (#3027 step 7).
        state.trace?.loopSource(place, value);
        if (value instanceof NativeDict) {
          if (!pair) {
            const keys: NativeValue[] = [...value.entries.keys()];
            return { items: keys, start: 0, length: keys.length, base: 0 };
          }
          const items: NativeValue[] = [];
          for (const [key, entry] of value.entries) items.push(key, copyNativeValue(entry));
          return { items, start: 0, length: value.entries.size, base: 0 };
        }
        if (Array.isArray(value) || value instanceof NativeSet) {
          const items: NativeValue[] = [];
          for (const item of value) items.push(copyNativeValue(item));
          return { items, start: 0, length: items.length, base: 0 };
        }
        if (value.kind !== "range")
          throw new Error("isLoopSource admitted no list, set, dict or range.");
        assertIntegerRange(value, FOR_LOOP_SUBJECT, state.span(place));
        return { items: null, start: value.start, length: rangeLength(value), base: 0 };
      }),
  };
}
