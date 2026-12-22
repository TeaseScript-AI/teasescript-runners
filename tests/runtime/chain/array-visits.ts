// Counts how often a run visits array elements, for a growth test without a wall clock: each call of a callback given
// to one of the iteration methods below through `Array.prototype`, and each pull of an iterator its `[Symbol.iterator]`
// gives, the last included. Blind to an index loop, to any method not wrapped here, and to an array of another
// prototype: a parsed save's arrays have `createCapturedArrayPrototype`'s (`src/external-data-capture.ts`).

type Visit<T, R> = (this: unknown, value: T, index: number, array: T[]) => R;

interface Iterating {
  every<T>(this: T[], visit: Visit<T, boolean>, thisArg?: unknown): boolean;
  some<T>(this: T[], visit: Visit<T, boolean>, thisArg?: unknown): boolean;
  filter<T>(this: T[], visit: Visit<T, boolean>, thisArg?: unknown): T[];
  find<T>(this: T[], visit: Visit<T, boolean>, thisArg?: unknown): T | undefined;
  findLast<T>(this: T[], visit: Visit<T, boolean>, thisArg?: unknown): T | undefined;
  findIndex<T>(this: T[], visit: Visit<T, boolean>, thisArg?: unknown): number;
  findLastIndex<T>(this: T[], visit: Visit<T, boolean>, thisArg?: unknown): number;
  forEach<T>(this: T[], visit: Visit<T, void>, thisArg?: unknown): void;
  map<T, U>(this: T[], visit: Visit<T, U>, thisArg?: unknown): U[];
  flatMap<T, U>(this: T[], visit: Visit<T, U | readonly U[]>, thisArg?: unknown): U[];
  reduce<T, U>(
    this: T[],
    visit: (accumulated: U, value: T, index: number, array: T[]) => U,
    ...initial: [U] | []
  ): U;
  [Symbol.iterator]<T>(this: T[]): IterableIterator<T>;
}

/** The visits the header names that `run` makes; each wrapped method is restored as it was, also when it throws. */
export function arrayVisits(run: () => void): number {
  let visits = 0;
  // Through `Function.prototype.apply` itself, whatever `apply` a callback has of its own.
  const apply: <Self, Args extends unknown[], R>(
    visit: (this: Self, ...args: Args) => R,
    self: Self,
    args: Args,
  ) => R = Function.prototype.call.bind(Function.prototype.apply);
  const counted = <Args extends unknown[], R>(
    visit: (this: unknown, ...args: Args) => R,
  ): ((this: unknown, ...args: Args) => R) =>
    // A callback that is no function goes to the method as it is, which refuses it.
    typeof visit !== "function"
      ? visit
      : function (this: unknown, ...args: Args): R {
          visits += 1;
          return apply(visit, this, args);
        };
  const prototype: Iterating = Object.getPrototypeOf([]);
  // The methods as they are; `Array.prototype`'s own are not enumerable, so each is read by name.
  const native: Iterating = {
    every: prototype.every,
    some: prototype.some,
    filter: prototype.filter,
    find: prototype.find,
    findLast: prototype.findLast,
    findIndex: prototype.findIndex,
    findLastIndex: prototype.findLastIndex,
    forEach: prototype.forEach,
    map: prototype.map,
    flatMap: prototype.flatMap,
    reduce: prototype.reduce,
    [Symbol.iterator]: prototype[Symbol.iterator],
  };
  const wrapped: Iterating = {
    every(visit, thisArg) {
      return apply(native.every, this, [counted(visit), thisArg]);
    },
    some(visit, thisArg) {
      return apply(native.some, this, [counted(visit), thisArg]);
    },
    filter(visit, thisArg) {
      return apply(native.filter, this, [counted(visit), thisArg]);
    },
    find(visit, thisArg) {
      return apply(native.find, this, [counted(visit), thisArg]);
    },
    findLast(visit, thisArg) {
      return apply(native.findLast, this, [counted(visit), thisArg]);
    },
    findIndex(visit, thisArg) {
      return apply(native.findIndex, this, [counted(visit), thisArg]);
    },
    findLastIndex(visit, thisArg) {
      return apply(native.findLastIndex, this, [counted(visit), thisArg]);
    },
    forEach(visit, thisArg) {
      apply(native.forEach, this, [counted(visit), thisArg]);
    },
    map<T, U>(this: T[], visit: Visit<T, U>, thisArg?: unknown) {
      return apply<T[], [Visit<T, U>, unknown], U[]>(native.map, this, [counted(visit), thisArg]);
    },
    flatMap<T, U>(this: T[], visit: Visit<T, U | readonly U[]>, thisArg?: unknown) {
      return apply<T[], [Visit<T, U | readonly U[]>, unknown], U[]>(native.flatMap, this, [
        counted(visit),
        thisArg,
      ]);
    },
    reduce(visit, ...initial) {
      // The initial value passed on, or none, without a spread, which would pull an array iterator.
      return apply(
        native.reduce,
        this,
        initial.length === 0 ? [counted(visit)] : [counted(visit), initial[0]],
      );
    },
    [Symbol.iterator]() {
      // The array's own iterator, its `next` counted.
      const iterator = apply(native[Symbol.iterator], this, []);
      const next = iterator.next;
      iterator.next = function (this: unknown, ...value: [] | [unknown]) {
        visits += 1;
        return apply(next, this, value);
      };
      return iterator;
    },
  };
  const keys: readonly (keyof Iterating)[] = [
    "every",
    "some",
    "filter",
    "find",
    "findLast",
    "findIndex",
    "findLastIndex",
    "forEach",
    "map",
    "flatMap",
    "reduce",
    Symbol.iterator,
  ];
  // Each key's descriptor as it was, once its wrap is in place.
  const replaced = new Map<keyof Iterating, PropertyDescriptor>();
  try {
    for (let index = 0; index < keys.length; index += 1) {
      const key = keys[index]!;
      const descriptor = Object.getOwnPropertyDescriptor(prototype, key);
      if (descriptor === undefined)
        throw new Error(`Array.prototype has no ${String(key)} of its own.`);
      Object.defineProperty(prototype, key, { ...descriptor, value: wrapped[key] });
      replaced.set(key, descriptor);
    }
    run();
    // Read before the restoring below, which must not count.
    return visits;
  } finally {
    replaced.forEach((descriptor, key) => Object.defineProperty(prototype, key, descriptor));
  }
}
