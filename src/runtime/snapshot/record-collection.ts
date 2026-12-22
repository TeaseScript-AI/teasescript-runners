import { NativeSet } from "../native/values/native-set.js";
import { NativeDict, NativeObject } from "../native/values/native-value.js";
import { isPlainRecord } from "../values/plain-data.js";
import type { RuntimeSnapshot } from "./state.js";
import { recordValidationTestWork } from "../../validation-testing.js";

// Dropping the records of a snapshot that nothing reaches any more.
/** The records that collection drops when nothing reaches them. */
export type CollectedRecords = Pick<
  RuntimeSnapshot,
  "liveMessages" | "settledMedia" | "settledTimers"
>;

/**
 * Drops the records no root a session gives reaches: every value of its state that a script can reach, as
 * canonical values or as native ones (`src/runtime/native/values/`), which can hold one another only as their own form
 * does. A session whose state is not a snapshot gives its own roots; the records stay those of `records`.
 */
export function dropUnreachableRecordsFrom(
  records: CollectedRecords,
  roots: Iterable<unknown>,
): void {
  if (
    records.liveMessages.length === 0 &&
    records.settledMedia.length === 0 &&
    records.settledTimers.length === 0
  )
    return;
  // The records not reached yet. Once every record is reached nothing is dropped, so the search stops there.
  const unreached: UnreachedRecords = {
    messages: new Set(records.liveMessages.map((message) => message.messageId)),
    media: new Set(records.settledMedia.map((record) => record.mediaId)),
    timers: new Set(records.settledTimers.map((record) => record.timerId)),
  };
  reachRecords(roots[Symbol.iterator](), unreached);
  if (unreached.messages.size > 0) {
    let kept = 0;
    for (const message of records.liveMessages) {
      if (!unreached.messages.has(message.messageId)) records.liveMessages[kept++] = message;
    }
    records.liveMessages.length = kept;
  }
  if (unreached.media.size > 0) {
    let kept = 0;
    for (const record of records.settledMedia) {
      if (!unreached.media.has(record.mediaId)) records.settledMedia[kept++] = record;
    }
    records.settledMedia.length = kept;
  }
  if (unreached.timers.size > 0) {
    let kept = 0;
    for (const record of records.settledTimers) {
      if (!unreached.timers.has(record.timerId)) records.settledTimers[kept++] = record;
    }
    records.settledTimers.length = kept;
  }
}

/** The IDs of the records that the search for unreachable records has not reached yet, by kind. */
interface UnreachedRecords {
  readonly messages: Set<number>;
  readonly media: Set<number>;
  readonly timers: Set<number>;
}

/**
 * Removes from `unreached` the IDs that handles in `roots` name, looking into lists, sets, objects, and dicts, canonical
 * or native, and stops as soon as nothing is left. Each round takes the next root and moves every walk taken so far on
 * by one value, so the work done is bounded by how far the walk must go to reach the last record, not by values after
 * it. A native value's handles are the frozen canonical handle records it holds.
 */
function reachRecords(roots: Iterator<unknown>, unreached: UnreachedRecords): void {
  /**
   * A container's values, from `next` on; `field` reads each value from a canonical property or entry record. A native
   * object's, dict's or set's values come from `rest`, `ahead` being the next one.
   */
  type Cursor =
    | { readonly values: readonly unknown[]; readonly field: boolean; next: number }
    | { readonly rest: Iterator<unknown>; ahead: IteratorResult<unknown> };
  /** A cursor over a native container's values, or `null` when it holds none. */
  const nativeCursor = (values: Iterable<unknown>): Cursor | null => {
    const rest = values[Symbol.iterator]();
    const ahead = rest.next();
    return ahead.done === true ? null : { rest, ahead };
  };
  const { messages, media, timers } = unreached;
  const searching = (): boolean => messages.size > 0 || media.size > 0 || timers.size > 0;
  let walks: Cursor[][] = [];
  let taking = true;
  while (searching()) {
    if (taking) {
      const root = roots.next();
      if (root.done === true) taking = false;
      else {
        recordValidationTestWork("recordReachVisits");
        walks.push([{ values: [root.value], field: false, next: 0 }]);
      }
    }
    if (walks.length === 0 && !taking) return;
    const continuing: Cursor[][] = [];
    for (const walk of walks) {
      if (!searching()) return;
      recordValidationTestWork("recordReachVisits");
      const cursor = walk.at(-1)!;
      let value: unknown;
      if ("rest" in cursor) {
        value = cursor.ahead.value;
        cursor.ahead = cursor.rest.next();
        if (cursor.ahead.done === true) walk.pop();
      } else {
        const item = cursor.values[cursor.next];
        cursor.next += 1;
        if (cursor.next >= cursor.values.length) walk.pop();
        value = cursor.field ? (isPlainRecord(item) ? item.value : undefined) : item;
      }
      if (Array.isArray(value)) {
        // A native list; a canonical value is never an array.
        if (value.length > 0) walk.push({ values: value, field: false, next: 0 });
      } else if (value instanceof NativeObject || value instanceof NativeDict) {
        const inner = nativeCursor(
          value instanceof NativeObject ? value.properties.values() : value.entries.values(),
        );
        if (inner !== null) walk.push(inner);
      } else if (value instanceof NativeSet) {
        const inner = nativeCursor(value);
        if (inner !== null) walk.push(inner);
      } else if (isPlainRecord(value)) {
        if (value.kind === "mediaHandle" && typeof value.mediaId === "number") {
          media.delete(value.mediaId);
        } else if (value.kind === "timerHandle" && typeof value.timerId === "number") {
          timers.delete(value.timerId);
        } else if (value.kind === "messageHandle" && typeof value.messageId === "number") {
          messages.delete(value.messageId);
        } else if (
          (value.kind === "list" || value.kind === "set") &&
          Array.isArray(value.items) &&
          value.items.length > 0
        ) {
          walk.push({ values: value.items, field: false, next: 0 });
        } else if (
          value.kind === "object" &&
          Array.isArray(value.properties) &&
          value.properties.length > 0
        ) {
          walk.push({ values: value.properties, field: true, next: 0 });
        } else if (
          value.kind === "dict" &&
          Array.isArray(value.entries) &&
          value.entries.length > 0
        ) {
          walk.push({ values: value.entries, field: true, next: 0 });
        }
      }
      if (walk.length > 0) continuing.push(walk);
    }
    walks = continuing;
  }
}
