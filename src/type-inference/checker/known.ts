import { covers, NONE, type Value } from "./values.js";

export type Read = (id: number) => Value;

export interface Line {
  readonly inputs: readonly number[];
  readonly evaluate: (read: Read) => Value;
}

interface Slot {
  line: Line;
  readonly users: Set<number>;
  value: Value;
  queued: boolean;
  allowed?: Set<number> | undefined;
}

/**
 * One dependency table for the project, including the lines at joins and calls.
 * New lines start empty. A changed input can make an old answer smaller only
 * between rounds, when the entire dependent region starts empty together.
 */
export class Known {
  readonly #rows: Slot[] = [];
  readonly #queue: number[] = [];
  worked = 0;

  constructor(
    lines: readonly Line[] = [],
    readonly charge?: (id: number, cost: number) => void,
  ) {
    this.append(lines);
    this.solve();
  }

  get size(): number {
    return this.#rows.length;
  }
  get(id: number): Value {
    return this.#rows[id]!.value;
  }
  inputs(id: number): readonly number[] {
    return this.#rows[id]!.line.inputs;
  }

  append(lines: readonly Line[]): number {
    const base = this.size;
    for (const line of lines)
      this.#rows.push({ line, users: new Set(), value: NONE, queued: false });
    for (let id = base; id < this.size; id++) {
      this.#connect(id);
      this.#enqueue(id);
    }
    return base;
  }

  #connect(id: number): void {
    const inputs = this.inputs(id);
    this.#rows[id]!.allowed = inputs.length > 4 ? new Set(inputs) : undefined;
    for (const input of inputs) this.#rows[input]!.users.add(id);
  }

  #enqueue(id: number): void {
    const row = this.#rows[id]!;
    if (!row.queued) {
      row.queued = true;
      this.#queue.push(id);
    }
  }

  replace(id: number, line: Line): void {
    const row = this.#rows[id]!;
    for (const input of row.line.inputs) this.#rows[input]!.users.delete(id);
    row.line = line;
    this.#connect(id);
    if (row.value.length) this.restart([id]);
    else this.#enqueue(id);
  }

  restart(changed: readonly number[]): void {
    const todo = new Set(changed);
    for (const id of todo) {
      const row = this.#rows[id]!;
      this.#enqueue(id);
      if (!row.value.length) continue;
      row.value = NONE;
      for (const user of row.users) todo.add(user);
    }
  }

  refresh(changed: readonly number[]): void {
    this.restart(changed);
    this.solve();
  }

  solve(changed?: (id: number) => void): void {
    for (let i = 0; i < this.#queue.length; i++) {
      const id = this.#queue[i]!;
      const row = this.#rows[id]!;
      row.queued = false;
      this.charge?.(id, 1 + row.line.inputs.length);
      this.worked++;
      const next = row.line.evaluate((input) => {
        if (!(row.allowed?.has(input) ?? row.line.inputs.includes(input)))
          throw new Error("Unlisted input " + input + " of line " + id);
        return this.get(input);
      });
      if (next === row.value) continue;
      if (!covers(next, row.value)) throw new Error("Line " + id + " shrank within a round");
      if (covers(row.value, next)) continue;
      row.value = next;
      changed?.(id);
      for (const user of row.users) this.#enqueue(user);
    }
    this.#queue.length = 0;
  }
}
