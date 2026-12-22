/**
 * The last `limit` results added of a pure computation, each found by the inputs it was computed from, every one equal
 * by `Object.is`: inputs that hold all the computation reads, compared exactly, can only miss, never find another's.
 */
export class RecentResults<T> {
  readonly #entries: { readonly inputs: readonly unknown[]; readonly result: T }[] = [];
  readonly #limit: number;

  constructor(limit: number) {
    this.#limit = limit;
  }

  find(inputs: readonly unknown[]): T | undefined {
    return this.#entries.find(
      (entry) =>
        entry.inputs.length === inputs.length &&
        entry.inputs.every((input, at) => Object.is(input, inputs[at])),
    )?.result;
  }

  add(inputs: readonly unknown[], result: T): void {
    this.#entries.push({ inputs: [...inputs], result });
    if (this.#entries.length > this.#limit) this.#entries.shift();
  }
}
