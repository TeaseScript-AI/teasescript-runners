import { isLastingId } from "./lasting-id.js";
import type { StorageKeyPlan } from "./plan/model.js";

// Where a session of a release keeps the value of a storage key (V30 §14). A key with a lasting ID stands under the ID,
// so that it keeps its value under another name: `points`, written `"points~k3x9m"`, in the slot `~k3x9m`, and
// `dish.Jo` of the family `"dish~m4q8t.${name}"` in `Jo~m4q8t`. Any other key is its own slot.

/** A stored value to put under another key: `to` gets it, over what stands there, and `from` goes. */
export interface StorageMove {
  readonly from: string;
  readonly to: string;
}

/** The slots of one release's keys. */
export interface StorageSlots {
  /** The slot of the key `text`: its own ID's, else that of the longest family it is of, else `text`. */
  slotOf(text: string): string;
  /** The lasting ID of this release that `text` ends on, where it is no key's or family's name: no slot is told by it. */
  idInText(text: string): string | null;
  /** The key whose slot `slot` is, by its name now, or `undefined` where it is not that of an ID of this release. */
  nameOf(slot: string): string | undefined;
  /**
   * What brings the values under `stored` to the slots of this release, each under the key it is of now. A row under a
   * plain name comes last, over what an ID holds: a release that knew the ID left none, so one without it wrote it later.
   * No `to` is a `from`, so any part of the list may be done twice.
   */
  moves(stored: Iterable<string>): readonly StorageMove[];
}

/** The `~` and the five signs that a slot ends on. */
const ID_LENGTH = 6;

const known = new WeakMap<readonly StorageKeyPlan[], StorageSlots>();

/** The slots of `keys`, a release's (`InstructionPlan.keys`), worked out once. */
export function storageSlots(keys: readonly StorageKeyPlan[]): StorageSlots {
  let slots = known.get(keys);
  if (slots === undefined) known.set(keys, (slots = slotsOf(keys)));
  return slots;
}

function slotsOf(keys: readonly StorageKeyPlan[]): StorageSlots {
  const whole = new Map(keys.flatMap((key) => (key.family ? [] : [[key.name, key]])));
  const families = keys
    .filter(({ family }) => family)
    .sort((left, right) => right.name.length - left.name.length);
  const byId = new Map(keys.map((key) => [key.lastingId, key]));
  const find = (text: string) =>
    whole.get(text) ?? families.find(({ name }) => text.startsWith(name));
  const idAtEnd = (text: string): StorageKeyPlan | undefined =>
    text.at(-ID_LENGTH) === "~" ? byId.get(text.slice(1 - ID_LENGTH)) : undefined;
  const slotOf = (text: string): string => {
    const key = find(text);
    return key === undefined ? text : `${text.slice(key.name.length)}~${key.lastingId}`;
  };
  const nameOf = (slot: string): string | undefined => {
    const key = idAtEnd(slot);
    const rest = slot.slice(0, -ID_LENGTH);
    return key === undefined || (rest !== "" && !key.family) ? undefined : `${key.name}${rest}`;
  };
  return {
    slotOf,
    nameOf,
    idInText: (text) => (find(text) === undefined ? (idAtEnd(text)?.lastingId ?? null) : null),
    moves: (stored) => {
      const slots: StorageMove[] = [];
      const plain: StorageMove[] = [];
      if (keys.length === 0) return plain;
      for (const from of stored) {
        const name = nameOf(from);
        const to = slotOf(name ?? from);
        if (to !== from) (name === undefined ? plain : slots).push({ from, to });
      }
      return [...slots, ...plain];
    },
  };
}

/** Whether `key`, a stored one, has the form of a slot of some lasting ID, whichever release gave it. */
export function hasSlotForm(key: string): boolean {
  return key.at(-ID_LENGTH) === "~" && isLastingId(key.slice(1 - ID_LENGTH));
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
