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
      open.push({ of: current, keys: null, next: 0 });
    } else {
      if (
        typeof current !== "object" ||
        (Object.getPrototypeOf(current) !== Object.prototype &&
          Object.getPrototypeOf(current) !== null)
      )
        throw new TypeError("Only JSON data can be written as JSON.");
      // EVIDENCE: an object whose prototype was just checked; only its own string keys are read.
      const of = current as Readonly<Record<string, unknown>>;
      text += "{";
      open.push({ of, keys: Object.keys(of).filter((key) => of[key] !== undefined), next: 0 });
    }
    let inner = open.at(-1);
    while (inner !== undefined && inner.next === (inner.keys ?? inner.of).length) {
      text += inner.keys === null ? "]" : "}";
      open.pop();
      inner = open.at(-1);
    }
    if (inner === undefined) return text;
    if (inner.next > 0) text += ",";
    if (inner.keys === null) current = inner.of[inner.next];
    else {
      const key = inner.keys[inner.next]!;
      text += `${JSON.stringify(key)}:`;
      current = inner.of[key];
    }
    inner.next += 1;
  }
}

/** An array, or an object with its written keys, and the index of the next member to write. */
type Open = { next: number } & (
  | { readonly of: readonly unknown[]; readonly keys: null }
  | { readonly of: Readonly<Record<string, unknown>>; readonly keys: readonly string[] }
);
