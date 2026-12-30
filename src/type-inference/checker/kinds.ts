import { same, type Value } from "./values.js";

// Addition is order independent for unions. Collisions have no bearing on the identity of a kind.
// DEPTH: compiler.core-value-depth. Descend one list at a time.
function hash(v: Value): number {
  let n = 0;
  for (const x of v) {
    const inner = "item" in x ? hash(x.item) : 0;
    n = (n + Math.imul(x.kind.charCodeAt(0) * 31 + x.kind.length + inner, 16777619)) | 0;
  }
  return n;
}

/** One interner per analysis. A call key is a sequence of these integers. */
export class CallKinds {
  readonly #buckets = new Map<number, { value: Value; id: number }[]>();
  #next = 0;
  key(value: Value): number {
    const code = hash(value);
    let entries = this.#buckets.get(code);
    if (!entries) this.#buckets.set(code, (entries = []));
    for (const entry of entries) if (same(entry.value, value)) return entry.id;
    const id = this.#next++;
    entries.push({ value, id });
    return id;
  }
}
