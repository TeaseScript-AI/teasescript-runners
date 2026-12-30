// A value is a set of alternatives. One list of A or B and two alternative
// lists have different representations, including inside another collection.
interface Field {
  readonly presence: "surely" | "maybe";
  readonly value: Value;
}

export interface Origin {
  /** Type-check a continuation after an endless loop, without a fallthrough. */
  readonly pastLoop?: true;
  /** A cleared list still carries the kind of its earlier items. */
  readonly cleared?: true;
  /** A body can return without touching an outside variable. */
  readonly unchanged?: true;
  /** Where this possibility first entered the computation. */
  readonly cause?: number;
  readonly fallback?: number;
  readonly captured?: number;
  /** A call or handler may have undone a test. Different sites have
   * the same consequence for the next use. */
  readonly lost?: true;
  readonly domain?: Value;
  /** Item type last held in this place before null emptied it. */
  readonly remembered?: Value;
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
function includes(x: Fact, y: Fact, written: boolean): boolean {
  if (x === y) return true;
  if (
    x.pastLoop !== y.pastLoop ||
    x.cleared !== y.cleared ||
    x.unchanged !== y.unchanged ||
    x.fallback !== y.fallback ||
    x.captured !== y.captured ||
    x.lost !== y.lost ||
    x.domain !== y.domain ||
    !covers(x.remembered ?? NONE, y.remembered ?? NONE)
  )
    return false;
  if (x.kind !== y.kind) return x.kind === "number" && y.kind === "integer";
  if (x.kind === "waiting")
    return y.kind === "waiting" && x.place === y.place && x.level === y.level;
  if ("item" in x) {
    if (!("item" in y) || (!x.empty && y.empty)) return false;
    // At every depth an omitted written item accepts any contents.
    // An observed empty list instead contributes no items to a join.
    if (written && (!x.item.length || !y.item.length)) return !x.item.length;
    return covers(x.item, y.item, written);
  }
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
export function covers(a: Value, b: Value, written = false): boolean {
  return a === b || b.every((y) => a.some((x) => includes(x, y, written)));
}

export const same = (a: Value, b: Value): boolean => covers(a, b) && covers(b, a);

/** Retain maximal alternatives. Growing the contents of one list replaces
 * its old approximation without conflating disjoint lists. */
export function join(a: Value, b: Value, written = false): Value {
  if (!a.length || a === b) return b;
  let all = a;
  for (const candidate of b) {
    if (!all.some((x) => includes(x, candidate, written)))
      all = [...all.filter((x) => !includes(candidate, x, written)), candidate];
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
    if (x.fallback !== undefined || x.captured !== undefined || x.lost || x.cause !== undefined)
      child = trace(child, reasons(x));
    result = join(result, child);
  }
  return result;
}

function reasons(x: Origin): Origin {
  const { fallback, captured, lost, cause } = x;
  return {
    ...(cause === undefined ? {} : { cause }),
    ...(fallback === undefined ? {} : { fallback }),
    ...(captured === undefined ? {} : { captured }),
    ...(lost === undefined ? {} : { lost }),
  };
}

export function tested(v: Value, keep: "with" | "without" | "only"): Value {
  if (keep === "with") return v;
  let answer = NONE;
  for (const x of v) {
    if (x.kind === "waiting" || (keep === "only") === (x.kind === "null"))
      answer = join(answer, [x]);
    else if (uncertain([x])) answer = join(answer, keep === "only" ? trace(NULL, reasons(x)) : [x]);
  }
  return answer;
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

export type Verdict = "always" | "perhaps" | "never";
function alternatives(answers: readonly Verdict[]): Verdict {
  if (answers.every((a) => a === "always")) return "always";
  return answers.every((a) => a === "never") ? "never" : "perhaps";
}

export function anyArm(answers: readonly Verdict[]): Verdict {
  if (answers.includes("always")) return "always";
  return answers.includes("perhaps") ? "perhaps" : "never";
}

// A union of possible items can overlap that arm without proving inclusion.
// DEPTH: compiler.core-value-depth. A whole collection must fit one arm.
export function verdict(value: Value, target: Value, literal?: number, carried = false): Verdict {
  if (uncertain(target)) return "always";
  return alternatives(
    value.map((x) => {
      if (uncertain([x])) return carried ? "always" : "perhaps";
      return anyArm(
        target.map((t): Verdict => {
          if (x.kind === "integer" && t.kind === "number") return "always";
          if (x.kind === "number" && t.kind === "integer")
            return literal === undefined
              ? "perhaps"
              : Number.isInteger(literal)
                ? "always"
                : "never";
          if (t.kind !== x.kind) return "never";
          if ("item" in t && "item" in x && t.item.length)
            return verdict(x.item, t.item, undefined, carried);
          return "always";
        }),
      );
    }),
  );
}

export function fits(v: Value, target: Value): boolean {
  return verdict(v, target, undefined, true) === "always";
}

type Operator = "+" | "-" | "compare";
function pair(op: Operator, x: Fact, y: Fact): { answer: Verdict; result: Value } {
  const numeric = (v: Fact) => v.kind === "integer" || v.kind === "number";
  const open = uncertain([x, y]);
  const numbers = (numeric(x) || uncertain([x])) && (numeric(y) || uncertain([y]));
  const text =
    op !== "-" &&
    (x.kind === "string" || uncertain([x])) &&
    (y.kind === "string" || uncertain([y]));
  const answer = !numbers && !text ? "never" : open ? "perhaps" : "always";
  if (answer === "never") return { answer, result: NONE };
  if (op === "compare") return { answer, result: BOOLEAN };
  if (!numbers) return { answer, result: TEXT };
  const pending = [x, y].filter((z) => z.kind === "waiting");
  if (pending.length) return { answer, result: pending };
  const result = text ? UNKNOWN : x.kind === "integer" && y.kind === "integer" ? WHOLE : NUMBER;
  return { answer, result };
}

export function operation(op: Operator, a: Value, b: Value, identical = false) {
  let value = NONE;
  const answers: Verdict[] = [];
  for (const x of a)
    for (const y of identical ? [x] : b) {
      const { result, answer } = pair(op, x, y);
      answers.push(answer);
      value = join(value, trace(result, { ...reasons(x), ...reasons(y) }));
    }
  return { value, answer: alternatives(answers) };
}

export function arithmetic(op: "+" | "-", a: Value, b: Value) {
  return operation(op, a, b).value;
}

// DEPTH: compiler.core-value-depth. Descend through the written levels only.
export function contents(written: Value, observed: Value): Value {
  if (!written.length) return observed;
  return written.map((x) =>
    "item" in x
      ? { ...x, item: contents(x.item, part(observed, x.kind === "list" ? ITEM : KEY)) }
      : x,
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
      result = join(result, trace(contents(target, [x]), reasons(x)));
      continue;
    }
    for (const t of target) {
      if (x.kind !== t.kind && !(fits([x], NUMBER) && fits([t], NUMBER))) continue;
      let y = t;
      if ("item" in t && "item" in x) {
        if (!x.empty && verdict([x], [t]) === "never") continue;
        let item = contents(t.item, x.item);
        item = join(item, pendingParts(x.item));
        y = { ...t, item, empty: x.empty };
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
    const {
      unchanged: _u,
      cleared: _empty,
      cause: _line,
      captured: _c,
      lost: _l,
      fallback: _f,
      domain: _d,
      remembered: _m,
      ...kind
    } = x;
    if (kind.kind === "waiting") answer = join(answer, waiting(-1));
    else if ("item" in kind)
      answer = join(answer, [{ ...kind, empty: true, item: brought(kind.item) }]);
    else answer = join(answer, [children(kind, brought)]);
  }
  return answer;
}

// DEPTH: compiler.core-value-depth. Only nested collections add depth.
export function depthOf(v: Value, measured?: WeakMap<Value, number>): number {
  const known = measured?.get(v);
  if (known !== undefined) return known;
  let d = 0;
  for (const x of v) if ("item" in x) d = Math.max(d, 1 + depthOf(x.item, measured));
  measured?.set(v, d);
  return d;
}

/** Only the value travels. A new place has its own tests and clear history. */
export function copied(value: Value): Value {
  return value.map(({ domain: _d, unchanged: _u, remembered: _r, ...x }) => x);
}
