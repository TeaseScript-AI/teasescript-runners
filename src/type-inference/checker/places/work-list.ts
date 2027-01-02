/** The lines that are still to be read, each at most once. */
import type { Line } from "./place.js";

export class WorkList {
  #all: Line[] = [];
  #next = 0;
  readonly #waiting = new Set<Line>();
  /** `order` gives a number from 0 up to 1, and then any line may come next: the answer has to be the same. */
  constructor(private readonly order: (() => number) | null) {}

  add(line: Line): void {
    if (this.#waiting.has(line)) return;
    this.#waiting.add(line);
    this.#all.push(line);
  }
  next(): Line | undefined {
    if (this.#next === this.#all.length) {
      this.#all = [];
      this.#next = 0;
      return undefined;
    }
    if (this.order !== null) {
      const chosen = this.#next + Math.floor(this.order() * (this.#all.length - this.#next));
      const first = this.#all[this.#next]!;
      this.#all[this.#next] = this.#all[chosen]!;
      this.#all[chosen] = first;
    }
    const line = this.#all[this.#next]!;
    this.#next += 1;
    this.#waiting.delete(line);
    return line;
  }
}
