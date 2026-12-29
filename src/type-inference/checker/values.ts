import type { TypeAnnotation } from "../../ast.js";
import type { TypePlan } from "../../plan/model.js";
import { TypeAnalysisRefused } from "../backend.js";
import { NotTaken } from "./graph.js";

// A value is a union of alternatives. A collection is one alternative, including all its items.
type Field = { readonly value: Value; readonly presence: "surely" | "maybe" };
type Arm =
  | {
      readonly kind:
        "null" | "boolean" | "string" | "integer" | "number" | "outside" | "unknown" | "invalid";
    }
  | { readonly kind: "waiting"; readonly place: number }
  | { readonly kind: "list" | "dict"; readonly item: Value; readonly empty: boolean }
  | { readonly kind: "object"; readonly fields: ReadonlyMap<string, Field> };

export type Value = readonly Arm[];
export type Step =
  { readonly step: "item" | "key" } | { readonly step: "property"; readonly name: string };
export const NONE: Value = [];
export const NULL: Value = [{ kind: "null" }];
export const BOOLEAN: Value = [{ kind: "boolean" }];
export const TEXT: Value = [{ kind: "string" }];
export const WHOLE: Value = [{ kind: "integer" }];
export const NUMBER: Value = [{ kind: "number" }];
export const OUTSIDE: Value = [{ kind: "outside" }];
export const UNKNOWN: Value = [{ kind: "unknown" }];

export const ITEM: Step = { step: "item" };
export const LIST = listOf(NONE, true);
export const KEY: Step = { step: "key" };

export function waiting(place: number): Value {
  return [{ kind: "waiting", place }];
}

export function listOf(item: Value, empty = false): Value {
  return [{ kind: "list", item, empty }];
}

export function dictOf(item: Value, empty: boolean): Value {
  return [{ kind: "dict", item, empty }];
}

export function objectOf(fields: ReadonlyMap<string, Field>): Value {
  return [{ kind: "object", fields }];
}

export function has(value: Value, kind: Arm["kind"]): boolean {
  return value.some((arm) => arm.kind === kind);
}

// Each mutual call with covers descends into a child of a depth-limited value.
function contains(a: Arm, b: Arm): boolean {
  if (a === b || (a.kind === "number" && b.kind === "integer")) return true;
  if (a.kind !== b.kind) return false;
  switch (a.kind) {
    case "waiting":
      return b.kind === "waiting" && a.place === b.place;
    case "dict":
    case "list":
      return "item" in b && (a.empty || !b.empty) && covers(a.item, b.item);
    case "object":
      if (b.kind !== "object" || a.fields.size !== b.fields.size) return false;
      for (const [name, field] of b.fields) {
        const parent = a.fields.get(name);
        if (
          !parent ||
          (parent.presence === "surely" && field.presence !== "surely") ||
          !covers(parent.value, field.value)
        )
          return false;
      }
      return true;
    default:
      return true;
  }
}

export function covers(large: Value, small: Value): boolean {
  return large === small || small.every((b) => large.some((a) => contains(a, b)));
}

export function join(left: Value, right: Value): Value {
  if (left === NONE || left.length === 0) return right;
  if (right.length === 0 || covers(left, right)) return left;
  if (covers(right, left)) return right;
  const additions = right.filter((b) => !left.some((a) => contains(a, b)));
  const kept = left.filter((a) => !additions.some((b) => contains(b, a)));
  for (const b of additions) kept.push(b);
  return kept;
}

export function part(value: Value, step: Step = ITEM): Value {
  let result = NONE;
  for (const arm of value) {
    switch (arm.kind) {
      case "unknown":
      case "outside":
      case "waiting":
        result = join(result, [arm]);
        break;
      case "object":
        if (step.step === "property")
          result = join(result, arm.fields.get(step.name)?.value ?? NONE);
        break;
      case "list":
      case "dict":
        if (step.step === (arm.kind === "list" ? "item" : "key")) result = join(result, arm.item);
    }
  }
  return result;
}

// Unlike an empty list, indexing a scalar is an error. When stored, its
// result leaves the destination's decided kind in place (V30 §12).
export function indexed(value: Value): Value {
  const item = part(value);
  return value.some((arm) => arm.kind !== "list" && arm.kind !== "null" && !uncertain([arm]))
    ? join(item, [{ kind: "invalid" }])
    : item;
}

export function presence(value: Value, name: string): "surely" | "maybe" | "not" {
  let seen = false;
  let missing = false;
  for (const arm of value) {
    if (arm.kind !== "object") continue;
    const field = arm.fields.get(name);
    if (field) seen = true;
    if (field?.presence !== "surely") missing = true;
  }
  return !seen ? "not" : missing ? "maybe" : "surely";
}

export function tested(value: Value, keep: "with" | "without" | "only"): Value {
  if (keep === "with") return value;
  return value.filter((arm) => (arm.kind === "null") === (keep === "only"));
}

export function waits(value: Value): number[] {
  return value.flatMap((arm) => (arm.kind === "waiting" ? [arm.place] : []));
}

export function waitsIn(value: Value): Set<number> {
  const found = new Set<number>();
  const pending = [value];
  while (pending.length) {
    for (const arm of pending.pop()!) {
      if (arm.kind === "waiting") found.add(arm.place);
      if ("item" in arm) pending.push(arm.item);
      if (arm.kind === "object") for (const field of arm.fields.values()) pending.push(field.value);
    }
  }
  return found;
}

// DEPTH: compiler.core-value-depth. Only a cycle needs to forget what is below its next turn (ADR 0021 rule 1.1).
export function cut(value: Value, depth: number, grew = false): Value {
  if (depth === 0) {
    if (!grew && value.length === 0) return NONE;
    let open = UNKNOWN;
    for (const place of waitsIn(value)) open = join(open, waiting(place));
    return open;
  }
  let result = NONE;
  for (const arm of value) {
    if ("item" in arm) {
      result = join(result, [{ ...arm, item: cut(arm.item, depth - 1, grew) }]);
    } else if (arm.kind === "object") {
      const fields = new Map<string, Field>();
      for (const [name, field] of arm.fields)
        fields.set(name, { ...field, value: cut(field.value, depth - 1, grew) });
      result = join(result, objectOf(fields));
    } else result = join(result, [arm]);
  }
  return result;
}

// A shorter alternative must survive a longer one.
// DEPTH: compiler.core-value-depth. Only a collection crossing the boundary loses its items.
export function limited(value: Value, depth: number): Value {
  let answer = NONE;
  for (const arm of value) {
    if (!("item" in arm)) answer = join(answer, [arm]);
    else
      answer = join(
        answer,
        depth === 0 ? cut([arm], 0) : [{ ...arm, item: limited(arm.item, depth - 1) }],
      );
  }
  return answer;
}

export function arithmetic(operator: "+" | "-", left: Value, right: Value): Value {
  let result = NONE;
  for (const a of left)
    for (const b of right) {
      if (operator === "+" && (a.kind === "string" || b.kind === "string")) {
        result = join(result, TEXT);
      } else if (a.kind === "waiting" || b.kind === "waiting") {
        if (a.kind === "waiting") result = join(result, [a]);
        if (b.kind === "waiting") result = join(result, [b]);
      } else if (
        a.kind === "outside" ||
        b.kind === "outside" ||
        a.kind === "unknown" ||
        b.kind === "unknown"
      ) {
        result = join(result, UNKNOWN);
      } else if (
        (a.kind === "integer" || a.kind === "number") &&
        (b.kind === "integer" || b.kind === "number")
      ) {
        result = join(result, a.kind === "integer" && b.kind === "integer" ? WHOLE : NUMBER);
      }
    }
  return result;
}

// DEPTH: compiler.core-value-depth, one level per collection.
export function fits(value: Value, type: Value): boolean {
  if (uncertain(type)) return true;
  return value.every((arm) => {
    if (
      arm.kind === "invalid" ||
      arm.kind === "waiting" ||
      arm.kind === "unknown" ||
      arm.kind === "outside"
    )
      return true;
    return type.some((target) => {
      if ("item" in target && arm.kind === target.kind) {
        return !target.item.length || fits(arm.item, target.item);
      }
      return contains(target, arm);
    });
  });
}

// ADR 0021 rule 1.3. A list carries its written item type even on the way out of an empty literal.
export function into(value: Value, type: Value): Value {
  let result = NONE;
  for (const arm of value) {
    if (arm.kind === "waiting") result = join(result, [arm]);
    else if (arm.kind === "unknown" || arm.kind === "outside") result = join(result, type);
    else
      for (const target of type) {
        if ("item" in target && arm.kind === target.kind) {
          let item = target.item.length ? target.item : arm.item;
          for (const place of waitsIn(arm.item)) item = join(item, waiting(place));
          result = join(result, [{ ...target, item, empty: arm.empty }]);
        } else if (contains(target, arm) || (arm.kind === "number" && target.kind === "integer"))
          result = join(result, [target]);
      }
  }
  return result;
}

// Keys belong to one compile. Only a cycle that nests its argument changes the depth of a call's input.
export class CallKinds {
  readonly #rows = new Map<number, Value[]>();

  key(value: Value): Value {
    const hash = valueHash(value);
    let rows = this.#rows.get(hash);
    if (!rows) this.#rows.set(hash, (rows = []));
    for (const known of rows) if (covers(known, value) && covers(value, known)) return known;
    rows.push(value);
    return value;
  }
}

// DEPTH: compiler.core-value-depth. Addition makes the bucket independent of union and field order.
function valueHash(value: Value): number {
  let hash = 0;
  for (const arm of value) {
    let bits = arm.kind.charCodeAt(0) * 31 + arm.kind.length;
    if ("item" in arm) bits ^= Math.imul(valueHash(arm.item), 73) + Number(arm.empty);
    if (arm.kind === "waiting") bits ^= arm.place;
    if (arm.kind === "object")
      for (const [name, field] of arm.fields)
        bits += Math.imul(valueHash(field.value), 37) ^ (name.length + field.presence.length);
    hash = (hash + bits) | 0;
  }
  return hash;
}

export function same(a: Value, b: Value): boolean {
  return covers(a, b) && covers(b, a);
}

// Distinct local place numbers in a pending argument must not create new calls.
// DEPTH: compiler.core-value-depth. Only collection items recurse.
export function brought(value: Value): Value {
  let answer = NONE;
  for (const arm of value) {
    if (arm.kind === "waiting") answer = join(answer, waiting(-1));
    // Known items survive an empty copy. A call has the same demands whether
    // the list is currently empty or not (ADR 0021 rule 1.3).
    else if ("item" in arm)
      answer = join(answer, [{ ...arm, item: brought(arm.item), empty: true }]);
    else answer = join(answer, [arm]);
  }
  return answer;
}

// DEPTH: compiler.core-value-depth. Written unions share the level of their members.
export function written(type: TypeAnnotation, depth = 0): Value {
  if (depth > 255) throw new TypeAnalysisRefused("value-depth", 0, type.span, "file");
  switch (type.kind) {
    case "listType":
      return listOf(written(type.element, depth + 1), true);
    case "optionalType":
      return join(written(type.value, depth + 1), NULL);
    case "unionType":
      return type.members.reduce((value, member) => join(value, written(member, depth + 1)), NONE);
    case "namedType":
      switch (type.name) {
        case "integer":
          return WHOLE;
        case "number":
          return NUMBER;
        case "boolean":
          return BOOLEAN;
        case "string":
          return TEXT;
        case "list":
          return LIST;
        case "null":
          return NULL;
        default:
          throw new NotTaken(type.span, "the written type " + type.name);
      }
    default:
      throw new NotTaken(type.span, type.kind);
  }
}

export function uncertain(value: Value): boolean {
  return has(value, "unknown") || has(value, "outside") || has(value, "waiting");
}

export function uncertainPart(value: Value, type: Value): boolean {
  while (type.length) {
    if (uncertain(value)) return true;
    value = part(value);
    type = part(type);
    if (uncertain(type)) break;
  }
  return false;
}

// DEPTH: compiler.core-value-depth. An item copied into a list can itself have alternatives.
export function overlaps(value: Value, type: Value): boolean {
  return value.some(
    (arm) =>
      fits([arm], type) ||
      (arm.kind === "number" && has(type, "integer")) ||
      (arm.kind === "list" &&
        type.some((target) => target.kind === "list" && overlaps(arm.item, target.item))),
  );
}

export function mixed(items: readonly Value[]): boolean {
  const named = items.map(knownKind).filter((value) => value.length);
  const all = named.reduce(join, NONE);
  return !named.some((value) => fits(all, widen(value, all))) && named.length > 1;
}

// DEPTH: compiler.core-value-depth. Only enter the items of the collection.
export function checkType(value: Value): TypePlan | null {
  const members: TypePlan[] = [];
  // A shared call may first see the same union in either order.
  const ordered =
    value.length < 2
      ? value
      : value.toSorted((a, b) => {
          const left = describe([a]),
            right = describe([b]);
          return left < right ? -1 : left > right ? 1 : 0;
        });
  for (const arm of ordered) {
    switch (arm.kind) {
      case "list":
      case "dict":
        members.push({ kind: arm.kind, element: checkType(arm.item) });
        break;
      case "integer":
      case "number":
      case "null":
      case "string":
      case "boolean":
        members.push({ kind: arm.kind });
        break;
      case "outside":
      case "unknown":
      case "waiting":
      case "invalid":
      case "object":
        return null;
      default:
        throw new Error("Missing check for " + (arm satisfies never));
    }
  }
  if (!members.length) return null;
  return members.length === 1 ? members[0]! : { kind: "union", members };
}

// DEPTH: compiler.core-value-depth. The deepest known item in a union sets the depth.
export function depthOf(value: Value): number {
  let depth = 0;
  for (const arm of value) if ("item" in arm) depth = Math.max(depth, 1 + depthOf(arm.item));
  return depth;
}

// DEPTH: compiler.core-value-depth. Unlike a written destination, an inferred element can widen.
function widen(type: Value, offer: Value): Value {
  let result = has(offer, "null") ? NULL : NONE;
  for (const arm of type) {
    if (arm.kind === "integer" && has(offer, "number")) result = join(result, NUMBER);
    else if (arm.kind === "list") {
      const offered = part(offer);
      result = join(result, listOf(widen(arm.item, offered), true));
    } else result = join(result, [arm]);
  }
  return result;
}

// A pending or rejected store does not give a list any items from the future.
// A read adds the items already acquired on the ways to it (remember below).
function shell(type: Value): Value {
  return type.map((arm) => ("item" in arm ? { ...arm, item: NONE, empty: true } : arm));
}

// A type with just null at its item level can still gain an item kind.
// No deeper levels may be taken from a later store.
function awaited(type: Value, place: number, destination: number | undefined): Value {
  const basis = tested(type, "without");
  if (!basis.length) return type;
  const item = part(basis);
  if (place < 0 || item.length !== 1 || !has(item, "null")) return shell(basis);
  return listOf(place === destination ? NULL : join(NULL, waiting(place)), true);
}

// A half can widen a place before its store, but an empty list cannot borrow items from the future.
// DEPTH: compiler.core-value-depth. Each comparison goes down one list level.
export function landed(raw: Value, type: Value, explicit: boolean, destination?: number): Value {
  if (!type.length) return raw;
  let answer = NONE;
  for (const arm of raw) {
    if (arm.kind === "waiting" && (!explicit || type.length === 1)) {
      answer = join(answer, explicit ? type : awaited(type, arm.place, destination));
    } else if (!explicit && (arm.kind === "outside" || arm.kind === "unknown")) {
      // A level cut on a cycle cannot acquire further levels from a later store.
      answer = join(answer, [arm]);
    } else if (!explicit && arm.kind === "list" && has(type, "list")) {
      // Here and at calls the item kind is observable, the list's current
      // emptiness is not. A pending item adds nothing to a still empty type.
      const item = part(type);
      answer = join(
        answer,
        listOf(
          item.length
            ? landed(arm.item, item, false, destination)
            : arm.item.filter((a) => a.kind !== "waiting"),
          true,
        ),
      );
    } else {
      const value = into([arm], type);
      // A rejected store leaves the decided kind. It does not introduce null.
      const kept = tested(type, "without");
      answer = join(answer, value.length ? value : explicit ? kept : shell(kept));
    }
  }
  return answer;
}

export function pendingStore(value: Value, place: number): Value {
  let answer = NONE;
  for (const arm of value) {
    if (arm.kind === "null" || arm.kind === "unknown" || arm.kind === "outside")
      answer = join(answer, [arm]);
    else if ("item" in arm)
      answer = join(answer, [{ ...arm, item: arm.item.length ? waiting(place) : NONE }]);
    else answer = join(answer, waiting(place));
  }
  return answer;
}

export function knownKind(value: Value): Value {
  if (uncertain(value)) return NONE;
  return value.filter((arm) => arm.kind !== "null" && arm.kind !== "invalid");
}

export function knownKindWithoutWait(value: Value): Value {
  return value.filter((arm) => arm.kind !== "waiting" && arm.kind !== "null");
}

// DEPTH: compiler.core-value-depth. The first nonempty item source is considered at the next level.
export function decide(offers: readonly Value[], level = 0): Value {
  let basis = NONE,
    all = NONE;
  for (const offer of offers) {
    all = join(all, offer);
    if (!basis.length) basis = knownKind(offer);
  }
  if (basis.length === 1 && has(basis, "list") && level < 255)
    basis = listOf(
      decide(
        offers.map((value) => part(value)),
        level + 1,
      ),
      true,
    );
  // Null alone makes a place optional. It cannot turn a cut-off level
  // into a promise that null is the only possible value.
  return widen(!basis.length && has(all, "unknown") ? UNKNOWN : basis, all);
}

// An empty list still has the item kind acquired on the way here. At an entry to a
// different body all that may ever have been acquired counts, but not on its way out.
export function remember(value: Value, history: Value): Value {
  if (!has(history, "list")) return value;
  let answer = NONE;
  for (const arm of value) {
    if (arm.kind !== "list") answer = join(answer, [arm]);
    else {
      const prior = part(history);
      const item = join(arm.item, prior);
      answer = join(answer, listOf(item, arm.empty));
    }
  }
  return answer;
}

// DEPTH: compiler.core-value-depth. Each call prints just one child of the value.
export function describe(value: Value): string {
  return (
    value
      .map((arm) => {
        if (arm.kind === "list") return "list<" + describe(arm.item) + ">";
        return arm.kind === "waiting" ? "?" : arm.kind;
      })
      .sort()
      .join("|") || "?"
  );
}
