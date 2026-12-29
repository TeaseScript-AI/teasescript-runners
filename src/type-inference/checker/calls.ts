import type { Body, Step } from "./graph.js";
import { CallKinds, brought as argument, cut, depthOf, type Value } from "./values.js";

interface Choice<T> {
  readonly more: Map<Value, Choice<T>>;
  chosen?: T;
}

// The function and the values supplied identify a call. A shorter path means omitted arguments.
export class Calls<T> {
  readonly #roots = new Map<Body, Choice<T>>();
  readonly #values = new CallKinds();
  readonly #cycles = new Map<Step, number[]>();

  choose(site: Step, args: readonly Value[], create: (body: Body, args: Value[]) => T): T {
    const body = site.call;
    if (!body) throw new Error("The syntax did not allow this call.");
    let path = this.#roots.get(body);
    if (!path) this.#roots.set(body, (path = { more: new Map() }));
    const entering = this.#cycles.get(site);
    const brought: Value[] = [];
    for (const [index, arg] of args.entries()) {
      const depth = entering?.[index];
      const key = this.#values.key(
        argument(depth === undefined || depthOf(arg) <= depth ? arg : cut(arg, depth)),
      );
      brought.push(key);
      let next: Choice<T> | undefined = path.more.get(key);
      if (!next) path.more.set(key, (next = { more: new Map() }));
      path = next;
    }
    if (!path.chosen) path.chosen = create(body, brought);
    return path.chosen;
  }
  cycle(site: Step, initial: readonly Value[]): void {
    if (!this.#cycles.has(site))
      this.#cycles.set(
        site,
        initial.map((arg) => depthOf(arg) + 1),
      );
  }
}
