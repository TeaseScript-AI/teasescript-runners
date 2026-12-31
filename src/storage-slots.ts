import { isLastingId, LASTING_ID_LENGTH, MARKED_ID_LENGTH } from "./lasting-id.js";
import type { StorageKeyPlan } from "./plan/model.js";

// Where the value of a storage key stands (V30 §14): the row of a store that a release puts it in, and the rows in which
// other releases may have left it. A key with a lasting ID stands under the ID, so that it keeps its value under another
// name: `points`, written `"points~k3x9m"`, in the row `~k3x9m`, and `dish.Jo` of the family `"dish~m4q8t.${name}"` in
// `Jo~m4q8t`. Any other key stands under its own text (`plainRow`), which no row of an ID can be, whichever release wrote
// it.

/** A stored value to put in another row: `to` gets it, over what stands there, and `from` goes. */
export interface StorageMove {
  readonly from: string;
  readonly to: string;
}

/** The rows of one release's keys. */
export interface StorageSlots {
  /**
   * The rows that this release reads as the key `text`. The first is the key's slot, where the release writes it. The
   * others are older places, each written later than the ones before it where two stand: a write by a release that knew
   * an ID took away the rows after it. So the last one that stands has the value (`moves`), and a write takes them all.
   * After the slot come the other families that the key is of, the longest first, and the key without any ID.
   */
  rowsOf(text: string): readonly [slot: string, ...others: string[]];
  /** The key that `row` is of, by its name now; `undefined` for a row under an ID that this release does not know. */
  nameOf(row: string): string | undefined;
  /** The lasting ID of this release that `text` ends on, where it is no key's or family's name: no slot is told by it. */
  idInText(text: string): string | null;
  /**
   * What brings the values in the rows `stored` to the slots of their keys (`rowsOf`), in order. No `to` is a `from` and
   * no `from` stands twice, so any part of the list may be done twice.
   */
  moves(stored: Iterable<string>): readonly StorageMove[];
}

const known = new WeakMap<readonly StorageKeyPlan[], StorageSlots>();

/** The rows of `keys`, a release's (`InstructionPlan.keys`), worked out once. */
export function storageSlots(keys: readonly StorageKeyPlan[]): StorageSlots {
  let slots = known.get(keys);
  if (slots === undefined) known.set(keys, (slots = slotsOf(keys)));
  return slots;
}

/** The row of the key `text` without a lasting ID: `text`, with one more `~` where a row of an ID could read so. */
export function plainRow(text: string): string {
  return text.endsWith("~") || endsOnId(text) ? `${text}~` : text;
}

/** Whether `text` ends on a `~` and five signs that a lasting ID can have. */
const endsOnId = (text: string) =>
  text.at(-MARKED_ID_LENGTH) === "~" && isLastingId(text.slice(-LASTING_ID_LENGTH));

function slotsOf(keys: readonly StorageKeyPlan[]): StorageSlots {
  const whole = new Map(keys.flatMap((key) => (key.family ? [] : [[key.name, key]])));
  const families = keys
    .filter(({ family }) => family)
    .sort((left, right) => right.name.length - left.name.length);
  const byId = new Map(keys.map((key) => [key.lastingId, key]));
  const idAtEnd = (text: string): StorageKeyPlan | undefined =>
    endsOnId(text) ? byId.get(text.slice(-LASTING_ID_LENGTH)) : undefined;
  const rowsOf = (text: string): readonly [string, ...string[]] => {
    const own = whole.get(text);
    const familiesOfIt = families.filter(({ name }) => text.startsWith(name));
    const [slot = plainRow(text), ...others] = [
      ...(own === undefined ? [] : [`~${own.lastingId}`]),
      ...familiesOfIt.map(({ name, lastingId }) => `${text.slice(name.length)}~${lastingId}`),
      plainRow(text),
    ];
    return [slot, ...others];
  };
  const nameOf = (row: string): string | undefined => {
    if (endsOnId(row)) {
      const key = idAtEnd(row);
      const rest = row.slice(0, -MARKED_ID_LENGTH);
      return key === undefined || (rest !== "" && !key.family) ? undefined : `${key.name}${rest}`;
    }
    if (!row.endsWith("~")) return row;
    const text = row.slice(0, -1);
    return plainRow(text) === row ? text : undefined;
  };
  return {
    rowsOf,
    nameOf,
    idInText: (text) =>
      whole.has(text) || families.some(({ name }) => text.startsWith(name))
        ? null
        : (idAtEnd(text)?.lastingId ?? null),
    moves: (stored) => {
      const rows = new Set(stored);
      const names = new Set([...rows].flatMap((row) => nameOf(row) ?? []));
      return [...names].flatMap((name) => {
        const [to, ...others] = rowsOf(name);
        return others.filter((row) => rows.has(row)).map((from) => ({ from, to }));
      });
    },
  };
}

/** `entries` with `moves` done. */
export function movedEntries<Entry extends { readonly key: string }>(
  entries: readonly Entry[],
  moves: readonly StorageMove[],
): readonly Entry[] {
  if (moves.length === 0) return entries;
  const byKey = new Map(entries.map((entry) => [entry.key, entry]));
  for (const { from, to } of moves) {
    const entry = byKey.get(from);
    if (entry === undefined) continue;
    byKey.set(to, { ...entry, key: to });
    byKey.delete(from);
  }
  return [...byKey.values()];
}
