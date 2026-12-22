import type { PlayerTranscriptEntryPresentation } from "../../../presentation/model.js";

type Entry = PlayerTranscriptEntryPresentation;

/** The key of an entry's row: an answer keeps the key its predicted row had, so its element stays. */
export function rowKey(entry: Entry): string {
  return (entry.kind === "message" ? entry.renderKey : undefined) ?? entry.id;
}

/** The rows the conversation shows: `entries`, then `tail`, the pending answer's row while it shows. */
export interface Displayed {
  readonly entries: readonly Entry[];
  readonly tail: Entry | null;
}

/**
 * The rows the conversation shows: `entries`, then `pending` until an entry takes its row key, anywhere in what is
 * appended. The entries' row keys are kept: an append adds its own, and a replaced or shortened list counts all again.
 * The result changes only with the entries, their length and pending row.
 */
export function displayedList(): (entries: readonly Entry[], pending: Entry | null) => Displayed {
  let listed: {
    readonly length: number;
    readonly pending: Entry | null;
    readonly value: Displayed;
  } | null = null;
  let keyed: { entries: readonly Entry[] | null; length: number; keys: Set<string> } = {
    entries: null,
    length: 0,
    keys: new Set(),
  };
  return (entries, pending) => {
    if (
      listed !== null &&
      listed.value.entries === entries &&
      listed.length === entries.length &&
      listed.pending === pending
    )
      return listed.value;
    if (keyed.entries !== entries || keyed.length > entries.length)
      keyed = { entries, length: 0, keys: new Set() };
    for (let index = keyed.length; index < entries.length; index += 1)
      keyed.keys.add(rowKey(entries[index]!));
    keyed.length = entries.length;
    const tail = pending === null || keyed.keys.has(rowKey(pending)) ? null : pending;
    listed = { length: entries.length, pending, value: { entries, tail } };
    return listed.value;
  };
}

/** The row at `index` of what `displayedList` shows. */
export function displayedAt(shown: Displayed, index: number): Entry | undefined {
  return index < shown.entries.length
    ? shown.entries[index]
    : index === shown.entries.length
      ? (shown.tail ?? undefined)
      : undefined;
}

/** How many rows `displayedList` shows. */
export function displayedLength(shown: Displayed): number {
  return shown.entries.length + (shown.tail === null ? 0 : 1);
}
