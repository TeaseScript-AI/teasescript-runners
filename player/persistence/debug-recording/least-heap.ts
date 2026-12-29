/** A heap of the least item by `less`. */
export class Heap<T> {
  readonly #items: T[] = [];

  constructor(readonly less: (left: T, right: T) => boolean) {}

  get top(): T | undefined {
    return this.#items[0];
  }

  push(item: T): void {
    const items = this.#items;
    items.push(item);
    for (let index = items.length - 1; index > 0;) {
      const parent = (index - 1) >>> 1;
      if (!this.less(items[index]!, items[parent]!)) break;
      [items[index], items[parent]] = [items[parent]!, items[index]!];
      index = parent;
    }
  }

  pop(): void {
    const items = this.#items;
    const last = items.pop()!;
    if (items.length === 0) return;
    items[0] = last;
    for (let index = 0; ;) {
      const left = 2 * index + 1;
      const least =
        left + 1 < items.length && this.less(items[left + 1]!, items[left]!) ? left + 1 : left;
      if (least >= items.length || !this.less(items[least]!, items[index]!)) break;
      [items[index], items[least]] = [items[least]!, items[index]!];
      index = least;
    }
  }
}
