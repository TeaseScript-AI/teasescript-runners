import { type TypePlan } from "../../../plan/model.js";
import { onStack } from "../explicit-stack.js";
import { ANY_VALUE } from "./store-contracts.js";

/**
 * Whether it is proved that `wide` takes every value `narrow` does, as a check (which checks only the listed properties
 * an object has) and as a load (which repairs a value without a property that has no `presence`), but for a property
 * `narrow` lists, taken as there whatever its `presence` (r4-576). `false` proves nothing: an object whose property is a
 * union is not split across the members of a union of objects.
 */
export function provesAtLeastAsStrict(narrow: TypePlan, wide: TypePlan): boolean {
  const first = provenAt(narrow, wide);
  if (typeof first === "boolean") return first;
  const frames: Proving[] = [first];
  return onStack(frames, (frame, proved: boolean | undefined) => {
    if (proved !== undefined && proved !== frame.all) return proved;
    while (frame.next < frame.count) {
      const pair = frame.pair(frame.next++);
      const found = pair === false ? false : provenAt(pair[0], pair[1]);
      if (typeof found !== "boolean") {
        frames.push(found);
        return null;
      }
      if (found !== frame.all) return found;
    }
    return frame.all;
  });
}

/**
 * Pairs of plans (`pair(index)` gives the asked one, of `count`), of which every one (`all`) or one must be proved, in
 * order; `false` a pair that cannot be.
 */
interface Proving {
  readonly all: boolean;
  readonly count: number;
  readonly pair: (index: number) => readonly [narrow: TypePlan, wide: TypePlan] | false;
  next: number;
}

function provenAt(narrow: TypePlan, wide: TypePlan): boolean | Proving {
  if (narrow.kind === "union") {
    const { members } = narrow;
    return { all: true, count: members.length, pair: (index) => [members[index]!, wide], next: 0 };
  }
  if (wide.kind === "union") {
    const { members } = wide;
    return {
      all: false,
      count: members.length,
      pair: (index) => [narrow, members[index]!],
      next: 0,
    };
  }
  if (wide.kind === "object") {
    if (narrow.kind !== "object") return false;
    const own = new Map(narrow.properties.map((each) => [each.name, each.type]));
    const { properties } = wide;
    return {
      all: true,
      count: properties.length,
      pair: (index) => {
        const property = properties[index]!;
        const type = own.get(property.name);
        if (type === undefined && property.presence === undefined) return false;
        return [type ?? ANY_VALUE, property.type];
      },
      next: 0,
    };
  }
  if (wide.kind === "list" || wide.kind === "set" || wide.kind === "dict") {
    if (narrow.kind !== "list" && narrow.kind !== "set" && narrow.kind !== "dict") return false;
    if (narrow.kind !== wide.kind) return false;
    if (wide.element === null) return true;
    if (narrow.element === null) return false;
    const pair = [narrow.element, wide.element] as const;
    return { all: true, count: 1, pair: () => pair, next: 0 };
  }
  // (a whole number is a number)
  return narrow.kind === wide.kind || (narrow.kind === "integer" && wide.kind === "number");
}
