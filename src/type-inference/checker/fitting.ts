/**
 * Whether a kind goes into a place. A place with a written type takes what the type names; one without takes what goes
 * together with what settled it (ADR 0044, rules 1, 1a, 1b and 7). Each answer about two kinds is worked out once:
 * of lists in lists the work would double with each level.
 */
import { type Collection, type Kinds, NUMBERS, OPEN } from "./kinds.js";

export interface Type {
  readonly kinds: Kinds;
  readonly isWritten: boolean;
}

/** The sides of `kinds` that go into the type. */
export function fitting(kinds: Kinds, type: Type): Kinds {
  const { table } = kinds;
  return kinds.each.reduce(
    (all, side) => ((type.isWritten ? goesInto : goesWith)(side, type.kinds) ? all.or(side) : all),
    table.none,
  );
}
/** Whether two stores cannot both stand in a place without a written type. */
export const clash = (first: Kinds, later: Kinds): boolean =>
  first.speaks && later.speaks && fitting(later, { kinds: first, isWritten: false }) !== later;

/** Whether they hold two kinds that do not go together, so that somebody wrote them as a choice. */
export const isChoice = (kinds: Kinds): boolean => {
  const saying = kinds.each.filter((side) => side.says);
  return saying.some((side) => !saying.every((other) => goesWith(side, other)));
};

type Answers = WeakMap<Kinds, WeakMap<Kinds, boolean>>;
const together: Answers = new WeakMap();
const into: Answers = new WeakMap();
function once(answers: Answers, side: Kinds, type: Kinds, work: () => boolean): boolean {
  let own = answers.get(type);
  if (own === undefined) answers.set(type, (own = new WeakMap()));
  let answer = own.get(side);
  if (answer === undefined) own.set(side, (answer = work()));
  return answer;
}

const goesWith = (side: Kinds, type: Kinds): boolean =>
  once(together, side, type, () => goesWithNow(side, type));
// DEPTH: the nesting of a kind, which `DEEPEST` bounds.
function goesWithNow(side: Kinds, type: Kinds): boolean {
  const [collection] = side.collections;
  if (collection === undefined && !side.says) return true;
  const places = type.drop("null").each;
  const settled = places.filter((place) => place.collections.length === 0 || place.says);
  // (an empty list, or one of `null`, says only that here stands a list; one with such a list in it, that its items
  // are lists)
  const members =
    settled.length > 0
      ? settled
      : places.filter(
          (place) =>
            collection === undefined ||
            place.collections.some(({ items }) => items.collections.length > 0),
        );
  if (members.length === 0 || type.isOpen) return true;
  return members.some((member) =>
    collection === undefined
      ? isOneFamily(side, member)
      : member.collections.some((other) => holds(other, collection, goesWith)),
  );
}
/** A whole number and one with decimals go together (rule 1b); every other plain kind only with itself. */
const isOneFamily = (side: Kinds, member: Kinds): boolean =>
  (side.hasNumber && member.hasNumber) || !side.and(member).isEmpty;

const goesInto = (side: Kinds, type: Kinds): boolean =>
  once(into, side, type, () => goesIntoNow(side, type));
// DEPTH: the nesting of a kind, which `DEEPEST` bounds.
function goesIntoNow(side: Kinds, type: Kinds): boolean {
  if (type.has("unknown") || side.isOpen || !side.and(type).isEmpty) return true;
  if (side.has(...NUMBERS) && type.has("fraction")) return true;
  const [collection] = side.collections;
  return (
    collection !== undefined && type.collections.some((other) => holds(other, collection, goesInto))
  );
}
const holds = (
  place: Collection,
  collection: Collection,
  goes: (side: Kinds, type: Kinds) => boolean,
): boolean =>
  place.shape === collection.shape &&
  collection.items.each.every((item) => goes(item, place.items));
export const isOpenSide = (side: Kinds): boolean => side.has(...OPEN);
