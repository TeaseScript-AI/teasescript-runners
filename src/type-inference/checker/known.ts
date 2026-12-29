import { NONE, covers, cut, depthOf, describe, join, type Value } from "./values.js";

export interface Line {
  readonly inputs: readonly number[];
  readonly nests?: boolean;
  evaluate(read: (id: number) => Value): Value;
}

// Kosaraju's two passes, with the consumer edges first so a component follows its inputs.
export function components(
  forward: readonly (readonly number[])[],
  backward: readonly (readonly number[])[],
): number[][] {
  const finish: number[] = [];
  const seen = new Set<number>();
  for (const id of forward.keys()) {
    if (seen.has(id)) continue;
    const stack = [{ id, next: 0 }];
    seen.add(id);
    while (stack.length) {
      const cursor = stack[stack.length - 1]!;
      const child = forward[cursor.id]![cursor.next++];
      if (child === undefined) {
        finish.push(cursor.id);
        stack.pop();
      } else if (!seen.has(child)) {
        seen.add(child);
        stack.push({ id: child, next: 0 });
      }
    }
  }
  const groups: number[][] = [];
  while (finish.length) {
    const id = finish.pop()!;
    if (!seen.delete(id)) continue;
    const group = [id];
    for (const member of group) {
      for (const other of backward[member]!) if (seen.delete(other)) group.push(other);
    }
    groups.push(group);
  }
  return groups;
}

export class Known {
  readonly #answers: Value[];
  readonly #groups: number[][];
  readonly #groupOf: number[] = [];
  readonly #inputs: Set<number>[];
  readonly #readers: Set<number>[];
  worked = 0;

  constructor(
    readonly lines: readonly Line[],
    readonly charge?: (units: number) => void,
  ) {
    this.#answers = lines.map(() => NONE);
    const consumers: number[][] = lines.map(() => []);
    this.#inputs = lines.map((line) => new Set(line.inputs));
    this.#readers = lines.map(() => new Set());
    for (const [id, line] of lines.entries()) {
      for (const input of line.inputs) consumers[input]!.push(id);
    }
    this.#groups = components(
      consumers,
      lines.map((line) => line.inputs),
    );
    for (const [index, group] of this.#groups.entries()) {
      for (const id of group) this.#groupOf[id] = index;
      this.#solve(index);
    }
  }

  get(id: number): Value {
    return this.#answers[id]!;
  }

  // Reset the whole ring before anyone in it reads. Across rings a change stops at an equal answer.
  refresh(ids: Iterable<number>): Set<number> {
    const changed = new Set<number>();
    const pending = new Set<number>();
    for (const id of ids) pending.add(this.#groupOf[id]!);
    while (pending.size) {
      const batch = [...pending].sort((a, b) => a - b);
      for (const index of batch) {
        pending.delete(index);
        const members = this.#groups[index]!;
        const before = members.map((id) => this.get(id));
        this.#solve(index);
        for (const [i, id] of members.entries()) {
          if (covers(before[i]!, this.get(id)) && covers(this.get(id), before[i]!)) continue;
          changed.add(id);
          for (const user of this.#readers[id]!) {
            const next = this.#groupOf[user]!;
            if (next !== index) pending.add(next);
          }
        }
      }
    }
    return changed;
  }

  #solve(index: number): void {
    const members = this.#groups[index]!;
    const bounds = new Map<number, number>();
    for (const id of members) this.#answers[id] = NONE;
    const queue = new Set(members);
    for (const id of queue) {
      queue.delete(id);
      const line = this.lines[id]!;
      for (const input of line.inputs) this.#readers[input]!.delete(id);
      this.charge?.(1 + line.inputs.length);
      this.worked++;
      let next = line.evaluate((input) => {
        if (!this.#inputs[id]!.has(input))
          throw new Error("Read outside the dependencies of this line.");
        this.#readers[input]!.add(id);
        return this.get(input);
      });
      const old = this.get(id);
      if (line.nests && (members.length > 1 || this.#inputs[id]!.has(id))) {
        const depth = depthOf(next);
        const bound = bounds.get(id);
        if (bound === undefined && depth) bounds.set(id, depth + 1);
        if (bound !== undefined && depth > bound) next = join(old, cut(next, bound));
      }
      if (!covers(next, old))
        throw new Error(
          "A value shrank within a round at " +
            id +
            " from " +
            describe(old) +
            " to " +
            describe(next) +
            ".",
        );
      if (covers(old, next)) continue;
      this.#answers[id] = next;
      for (const reader of this.#readers[id]!)
        if (this.#groupOf[reader] === index) queue.add(reader);
    }
  }
}
