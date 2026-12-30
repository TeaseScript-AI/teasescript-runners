/**
 * The JSON text of JSON data, as `JSON.stringify` writes it, without recursion: a valid plan nests deeper than the
 * native writer's stack reaches (`docs/RESOURCE-LIMITS.md`). An object's prototype is `Object.prototype` or `null`, and
 * its property that is `undefined` is left out; any other value that is no JSON data throws a `TypeError`.
 */
export function writeJson(value: unknown): string {
  let text = "";
  /** The arrays and objects begun and not ended, the innermost last. */
  const open: Open[] = [];
  let current = value;
  for (;;) {
    if (current === null || typeof current === "boolean") text += String(current);
    else if (typeof current === "string") text += JSON.stringify(current);
    else if (typeof current === "number") {
      if (!Number.isFinite(current)) throw new TypeError(`${current} is no JSON number.`);
      text += String(current);
    } else if (Array.isArray(current)) {
      text += "[";
      open.push({ of: current, keys: null, next: 0, before: "" });
    } else {
      const prototype: unknown =
        typeof current === "object" ? Object.getPrototypeOf(current) : undefined;
      if (prototype !== Object.prototype && prototype !== null)
        throw new TypeError("Only JSON data can be written as JSON.");
      // EVIDENCE: an object whose prototype was just checked; only its own string keys are read.
      const of = current as Readonly<Record<string, unknown>>;
      text += "{";
      const keys = Object.keys(of).filter((key) => of[key] !== undefined);
      open.push({ of, keys, next: 0, before: "" });
    }
    let inner = open.at(-1);
    while (inner !== undefined && inner.next === (inner.keys ?? inner.of).length) {
      text += inner.keys === null ? "]" : "}";
      open.pop();
      inner = open.at(-1);
    }
    if (inner === undefined) return text;
    text += inner.before;
    inner.before = ",";
    if (inner.keys === null) current = inner.of[inner.next];
    else {
      const key = inner.keys[inner.next]!;
      text += `${JSON.stringify(key)}:`;
      current = inner.of[key];
    }
    inner.next += 1;
  }
}

/** An array, or an object with its written keys, whose member `next` is the next to write, after the text `before`. */
type Open = { next: number; before: "" | "," } & (
  | { readonly of: readonly unknown[]; readonly keys: null }
  | { readonly of: Readonly<Record<string, unknown>>; readonly keys: readonly string[] }
);
