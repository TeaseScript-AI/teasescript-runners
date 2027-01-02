/**
 * What has to hold for the script to come to a step, as far as tests on a value say it: a tree for each body. Whether a
 * step is reached in one kind of call is then known from what its tests leave there.
 */
import type { Allowed } from "../allowed.js";
import type { Part, Read, Step } from "../graph.js";

export class Guard {
  /** The steps that hang on this one and on no other below it. */
  readonly steps: Step[] = [];
  readonly inner: Guard[] = [];
  readonly depth: number;

  private constructor(
    readonly outer: Guard | null,
    /** The value that is tested, with the sides that lead here; null for a line that no way of the text comes to. */
    readonly test: { readonly of: Read | Part; readonly leaves: Allowed } | null,
  ) {
    this.depth = outer === null ? 0 : outer.depth + 1;
  }
  /** What hangs on no test: the start of a body. */
  static start(): Guard {
    return new Guard(null, null);
  }
  behind(of: Read | Part, leaves: Allowed): Guard {
    return this.#inside({ of, leaves });
  }
  /** Where no way of the text comes. */
  closed(): Guard {
    return this.test === null && this.outer !== null ? this : this.#inside(null);
  }
  get isClosed(): boolean {
    return this.test === null && this.outer !== null;
  }
  #inside(test: Guard["test"]): Guard {
    const own = new Guard(this, test);
    this.inner.push(own);
    return own;
  }
}
/** What the steps of a body hang on. */
export interface Guards {
  readonly start: Guard;
  readonly end: Guard;
  /** The guards that go by the value of a step. */
  readonly by: ReadonlyMap<Step, readonly Guard[]>;
}
export function guardsOf(start: Guard, end: Guard): Guards {
  const by = new Map<Step, Guard[]>();
  const todo = [start];
  for (let own = todo.pop(); own !== undefined; own = todo.pop()) {
    todo.push(...own.inner);
    if (own.test === null) continue;
    const others = by.get(own.test.of);
    if (others === undefined) by.set(own.test.of, [own]);
    else others.push(own);
  }
  return { start, end, by };
}
/** Where ways meet: what every one of them hangs on. */
export function commonOf(all: readonly Guard[]): Guard {
  return all.reduce((common, each) => {
    let [a, b] = [common, each];
    while (a !== b) {
      if (a.depth >= b.depth) a = a.outer!;
      else b = b.outer!;
    }
    return a;
  });
}
