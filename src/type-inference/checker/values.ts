// A value is a set of alternatives. One list of A or B and two alternative
// lists have different representations, including inside another collection.
interface Field {
  readonly presence: "surely" | "maybe";
  readonly value: Value;
}

export interface Origin {
  readonly source?: number;
  readonly via?: ReadonlyMap<number, number>;
  readonly fallback?: number;
  readonly captured?: number;
  readonly lost?: number;
  readonly domain?: Value;
}

type Fact = Origin &
  (
    | { kind: "integer" | "number" | "boolean" | "string" | "null" | "unknown" | "outside" }
    | { kind: "waiting"; place: number; level: number }
    | { kind: "list" | "dict"; item: Value; empty: boolean }
    | { kind: "object"; fields: ReadonlyMap<string, Field> }
  );
export type Value = readonly Fact[];
export type Selector = { step: "item" | "key" } | { step: "property"; name: string };
export const ITEM: Selector = { step: "item" };
export const KEY: Selector = { step: "key" };
export const NONE: Value = [];
export const NULL: Value = [{ kind: "null" }];
export const TEXT: Value = [{ kind: "string" }];
export const WHOLE: Value = [{ kind: "integer" }];
export const NUMBER: Value = [{ kind: "number" }];
export const BOOLEAN: Value = [{ kind: "boolean" }];
export const UNKNOWN: Value = [{ kind: "unknown" }];
export const OUTSIDE: Value = [{ kind: "outside" }];

export const waiting = (place: number, level = 0): Value => [{ kind: "waiting", place, level }];
export const listOf = (item: Value, empty = false): Value => [{ kind: "list", item, empty }];
export const dictOf = (item: Value, empty = false): Value => [{ kind: "dict", item, empty }];
export const objectOf = (fields: ReadonlyMap<string, Field>): Value => [{ kind: "object", fields }];
export const LIST = listOf(NONE, true);
export const has = (v: Value, kind: Fact["kind"]): boolean => v.some((x) => x.kind === kind);
export const uncertain = (v: Value): boolean =>
  v.some((x) => x.kind === "outside" || x.kind === "unknown" || x.kind === "waiting");

export function trace(v: Value, reason: Origin): Value {
  return v.map((x) => ({ ...x, ...reason }));
}

// Compare children at the next lower level only.
function includes(x: Fact, y: Fact): boolean {
  if (x === y) return true;
  if (
    !coversRoute(x.via, y.via) ||
    x.source !== y.source ||
    x.fallback !== y.fallback ||
    x.captured !== y.captured ||
    x.lost !== y.lost ||
    x.domain !== y.domain
  )
    return false;
  if (x.kind !== y.kind) return x.kind === "number" && y.kind === "integer";
  if (x.kind === "waiting")
    return y.kind === "waiting" && x.place === y.place && x.level === y.level;
  if ("item" in x) return "item" in y && (x.empty || !y.empty) && covers(x.item, y.item);
  if (x.kind === "object") {
    if (y.kind !== "object" || x.fields.size !== y.fields.size) return false;
    for (const [k, b] of y.fields) {
      const a = x.fields.get(k);
      if (!a || a.presence !== b.presence || !covers(a.value, b.value)) return false;
    }
  }
  return true;
}

// Each indirect call descends one level.
export function covers(a: Value, b: Value): boolean {
  return a === b || b.every((y) => a.some((x) => includes(x, y)));
}

export const same = (a: Value, b: Value): boolean => covers(a, b) && covers(b, a);

/** Retain maximal alternatives. Growing the contents of one list replaces
 * its old approximation without conflating disjoint lists. */
export function join(a: Value, b: Value): Value {
  if (!a.length || a === b) return b;
  let all = a;
  for (const candidate of b) {
    if (!all.some((x) => includes(x, candidate)))
      all = [...all.filter((x) => !includes(candidate, x)), candidate];
  }
  return all;
}

export function presence(v: Value, name: string) {
  let found = false,
    missing = false;
  for (const x of v) {
    const status = x.kind === "object" ? x.fields.get(name)?.presence : undefined;
    found ||= !!status;
    missing ||= status !== "surely";
  }
  return found ? (missing ? "maybe" : "surely") : "not";
}

export function part(v: Value, step: Selector = ITEM): Value {
  let result = NONE;
  for (const x of v) {
    let child = NONE;
    if (x.kind === "outside" || x.kind === "unknown" || x.kind === "waiting") child = [x];
    if (step.step === "property" && x.kind === "object")
      child = x.fields.get(step.name)?.value ?? NONE;
    if ("item" in x && step.step === (x.kind === "list" ? "item" : "key")) child = x.item;
    if (x.via) child = child.map((y) => ({ ...y, via: new Map([...x.via!, ...(y.via ?? [])]) }));
    if (x.fallback !== undefined || x.captured !== undefined || x.lost !== undefined)
      child = child.map((y) => ({ ...y, ...reasons(x) }));
    result = join(result, child);
  }
  return result;
}

function reasons(x: Origin): Origin {
  const { fallback, captured, lost } = x;
  return {
    ...(fallback === undefined ? {} : { fallback }),
    ...(captured === undefined ? {} : { captured }),
    ...(lost === undefined ? {} : { lost }),
  };
}

export function tested(v: Value, keep: "with" | "without" | "only"): Value {
  if (keep === "with") return v;
  return v.filter((x) => x.kind === "waiting" || (keep === "only") === (x.kind === "null"));
}

export const waits = (v: Value) => v.flatMap((x) => (x.kind === "waiting" ? [x.place] : []));

function pendingParts(v: Value): Value {
  let pending = NONE;
  const todo = [v];
  while (todo.length) {
    for (const x of todo.pop()!) {
      if (x.kind === "waiting") pending = join(pending, [x]);
      if ("item" in x) todo.push(x.item);
      if (x.kind === "object") for (const f of x.fields.values()) todo.push(f.value);
    }
  }
  return pending;
}
export function waitsIn(v: Value): Set<number> {
  return new Set(waits(pendingParts(v)));
}

/** Transform the immediate children without interpreting a collection as a union. */
function children(x: Fact, map: (v: Value) => Value): Fact {
  if ("item" in x) return { ...x, item: map(x.item) };
  if (x.kind !== "object") return x;
  const fields = new Map<string, Field>();
  for (const [k, f] of x.fields) fields.set(k, { ...f, value: map(f.value) });
  return { ...x, fields };
}

// At the boundary the contents are unknown, never a proof of wholeness. Outstanding dependencies still have to settle.
// DEPTH: compiler.core-value-depth. Recurse only into a child.
export function cut(v: Value, levels: number): Value {
  if (!v.length) return NONE;
  if (!levels) return join(UNKNOWN, pendingParts(v));
  return v.reduce<Value>((all, x) => join(all, [children(x, (y) => cut(y, levels - 1))]), NONE);
}

// Apply the rule to one pair at a time. Adding an alternative to an input
// can only add results, never revise a decision made on a smaller input.
export function arithmetic(op: "+" | "-", a: Value, b: Value): Value {
  let value = NONE;
  for (const x of a)
    for (const y of b) {
      let result = NONE;
      if (op === "+" && (x.kind === "string" || y.kind === "string")) result = TEXT;
      else if (x.kind === "waiting" || y.kind === "waiting")
        result = [x, y].filter((item) => item.kind === "waiting");
      else if (uncertain([x, y])) result = UNKNOWN;
      else if (fits([x, y], NUMBER))
        result = x.kind === "integer" && y.kind === "integer" ? WHOLE : NUMBER;
      value = join(value, trace(result, { ...reasons(x), ...reasons(y) }));
    }
  return value;
}

// DEPTH: compiler.core-value-depth. A whole collection must fit one member.
export function fits(v: Value, target: Value): boolean {
  return (
    uncertain(target) ||
    v.every(
      (x) =>
        uncertain([x]) ||
        target.some((t) => {
          if (t.kind === "number" && x.kind === "integer") return true;
          if (t.kind !== x.kind) return false;
          return !("item" in t) || !t.item.length || ("item" in x && fits(x.item, t.item));
        }),
    )
  );
}

/** A written destination supplies its item type even for an empty list.
 * Keep dependencies at that level until the source's items settle. */
export function into(v: Value, target: Value): Value {
  let result = NONE;
  for (const x of v) {
    if (x.kind === "waiting") {
      result = join(result, [x]);
      continue;
    }
    if (uncertain([x])) {
      result = join(result, trace(target, reasons(x)));
      continue;
    }
    for (const t of target) {
      if (x.kind !== t.kind && !(fits([x], NUMBER) && fits([t], NUMBER))) continue;
      let y = t;
      if ("item" in t && "item" in x) {
        let item = t.item.length ? t.item : x.item;
        item = join(item, pendingParts(x.item));
        y = { ...t, ...(!t.item.length && x.via ? { via: x.via } : {}), item, empty: x.empty };
      }
      result = join(result, trace([y], reasons(x)));
    }
  }
  return result;
}

// Arguments are identified by their kinds, never the source line or caller's private place number.
// DEPTH: compiler.core-value-depth. Recurse only into a child.
export function brought(v: Value): Value {
  let answer = NONE;
  for (const x of v) {
    const { via: _via, source: _s, captured: _c, lost: _l, fallback: _f, domain: _d, ...kind } = x;
    if (kind.kind === "waiting") answer = join(answer, waiting(-1));
    else if ("item" in kind)
      answer = join(answer, [{ ...kind, empty: true, item: brought(kind.item) }]);
    else answer = join(answer, [children(kind, brought)]);
  }
  return answer;
}

// DEPTH: compiler.core-value-depth. Only nested collections add depth.
export function depthOf(v: Value): number {
  let d = 0;
  for (const x of v) if ("item" in x) d = Math.max(d, 1 + depthOf(x.item));
  return d;
}

function coversRoute(a: Origin["via"], b: Origin["via"]) {
  if (a === b) return true;
  if (!a || !b || a.size !== b.size) return false;
  for (const [id, level] of a) if ((b.get(id) ?? Infinity) > level) return false;
  return true;
}

// Items from outside a ring keep their precision even if a sibling has already crossed the same place.
// DEPTH: compiler.core-value-depth. Recurse only into a child.
function fresh(value: Value, point: number): Value {
  let kept = NONE;
  for (const x of value) {
    if (x.via?.has(point)) continue;
    if (x.kind !== "list" || !x.item.length) kept = join(kept, [x]);
    else {
      const item = fresh(x.item, point);
      if (item.length) kept = join(kept, [{ ...x, item }]);
    }
  }
  return kept;
}

/** One rule at every feedback point (argument, result or mutable place).
 * Remember the depth on entry. Returning under a list proves growth. A plain
 * copy, or an index that undoes a wrap, spends no extra level (rule 1.1). */
export function passing(value: Value, point: number, entry?: number): Value {
  let result = NONE;
  for (const x of value) {
    if (x.kind !== "list") {
      const via = point < 0 ? new Map(x.via).set(point, x.via?.get(point) ?? 1) : undefined;
      result = join(result, via ? [{ ...x, via }] : [x]);
      continue;
    }
    const prior = x.via?.get(point);
    let level = prior;
    const pending = [x.item];
    while (pending.length) {
      for (const y of pending.pop()!) {
        const seen = y.via?.get(point);
        if (seen !== undefined) level = level === undefined ? seen : Math.min(level, seen);
        if ("item" in y) pending.push(y.item);
      }
    }
    if (level !== undefined) {
      const via = new Map(x.via).set(point, level);
      result = join(result, [{ ...x, item: cut(x.item, level - 1), via }]);
      if (prior !== undefined) continue;
    }
    const item = level === undefined ? x.item : fresh(x.item, point);
    if (!item.length && x.item.length) continue;
    const via = new Map(x.via).set(point, entry ?? depthOf(item) + 2);
    result = join(result, [{ ...x, item, via }]);
  }
  return result;
}
