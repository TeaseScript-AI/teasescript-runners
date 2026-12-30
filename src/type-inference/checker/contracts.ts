import type { TypePlan } from "../../plan/model.js";
import type { SourceSpan } from "../../source.js";
import { NotTaken } from "./forms.js";
import type { Place } from "./places.js";
import type { Frame } from "./frame.js";
import type { Step } from "./reach.js";
import {
  NONE,
  NULL,
  NUMBER,
  TEXT,
  WHOLE,
  BOOLEAN,
  LIST,
  listOf,
  join,
  part,
  has,
  brought,
  uncertain,
  type Value,
} from "./values.js";

export function describe(value: Value): string {
  return words(brought(value));
}

// DEPTH: compiler.core-value-depth. Only a list adds a level.
function words(value: Value): string {
  return (
    value
      .map((x) => {
        if (x.kind === "list") return x.item.length ? "list of (" + words(x.item) + ")" : "list";
        if (x.kind === "integer") return "whole number";
        if (x.kind === "string") return "text";
        if (x.kind === "boolean") return "true or false";
        if (x.kind === "outside") return "data from outside the script";
        return x.kind;
      })
      .sort()
      .join(" or ") || "unknown"
  );
}

function anyPart(value: Value, test: (item: Value) => boolean): boolean {
  const todo = [value];
  while (todo.length) {
    const v = todo.pop()!;
    if (test(v)) return true;
    for (const x of v) if (x.kind === "list") todo.push(x.item);
  }
  return false;
}

// A copy of a checked list needs its outer kind. Check its contents where
// they enter, or when a use depends on a fact that is no longer certain.
// DEPTH: compiler.core-value-depth. Each recursive call names an item type.
export function contract(value: Value, deep = false, span?: SourceSpan): TypePlan | null {
  if (span)
    anyPart(value, (v) => {
      for (const x of v)
        if (x.kind === "object" || x.kind === "dict" || x.kind === "waiting")
          throw new NotTaken(span, "a runtime check of " + x.kind);
      return false;
    });
  if (uncertain(value)) return null;
  const members: TypePlan[] = [];
  // A shallow check never inspects the cells, even to erase their origins.
  const kinds = brought(
    deep ? value : value.map((x) => (x.kind === "list" ? { ...x, item: NONE } : x)),
  );
  for (const x of kinds) {
    switch (x.kind) {
      case "integer":
      case "number":
      case "boolean":
      case "string":
      case "null":
        members.push({ kind: x.kind });
        break;
      case "list":
        if (deep || !members.some((m) => m.kind === "list"))
          members.push({ kind: "list", element: deep ? contract(x.item, true) : null });
        break;
      default:
        return null;
    }
  }
  if (members.length < 2) return members[0] ?? null;
  members.sort((a, b) => (a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0));
  return { kind: "union", members };
}

// A list with unknown contents can still be known to be a list.
export function needsItems(value: Value, target: Value) {
  while (has(target, "list")) {
    if (uncertain(value)) return true;
    value = part(value);
    target = part(target);
    if (!target.length || uncertain(target)) break;
    if (uncertain(value)) return true;
  }
  return false;
}

export function receiving(place: Place, actual: Value): Value {
  if (place.written) return place.written;
  // An untyped result with an open arm leaves checking to its caller.
  if (!place.binding && uncertain(place.value)) return NONE;
  if (has(actual, "outside") || uncertain(place.value)) return NONE;
  return place.value;
}

export function parameter(frame: Frame, index: number) {
  return frame.place(frame.body.names[index]!);
}

export function operands(step: Step): readonly Value[] {
  switch (step.op.ask) {
    case "none":
    case "items":
    case "arguments":
    case "show":
      return [];
    case "button":
    case "message":
    case "text":
      return [TEXT];
    case "list":
      return [LIST];
    case "index":
      return [LIST, WHOLE];
    case "duration":
      return [NUMBER];
    case "count":
      return [WHOLE];
    case "boolean":
      return [BOOLEAN];
    case "numbers":
    case "compare":
    case "add":
      return [];
    default:
      throw new Error(step.op.ask satisfies never);
  }
}

// A written destination guides the literal's cells, through nested rows.
// Without one, the cells must have a common kind of their own (V30 §12).
export function destinations(frame: Frame) {
  const types = new Map<Step, Value>();
  for (const step of frame.body.steps.toReversed()) {
    const source = step.inputs[0];
    if (step.write && source && step.op.give === "copy") {
      const expected = frame.place(step.write).value;
      if (
        step.write.type ||
        (source.op.give === "list" &&
          has(expected, "list") &&
          !uncertain(expected) &&
          anyPart(frame.value(source), (v) =>
            v.some((x) => x.captured !== undefined || x.lost !== undefined),
          ))
      )
        types.set(source, expected);
    }
    if (step.statement?.kind === "returnStatement" && frame.result.written && source)
      types.set(source, frame.result.written);
    if (step.call)
      for (const [i, input] of step.inputs.entries()) {
        const type = step.call.names[i]?.type;
        if (type) types.set(input, type);
      }
    if (step.op.ask !== "items") continue;
    const items = part(types.get(step) ?? NONE);
    if (items.length) for (const input of step.inputs) types.set(input, items);
  }
  return types;
}

export function cells(frame: Frame, step: Step, typed: Value | undefined) {
  const given = typed && part(typed);
  if (given?.length) return given;
  const values = step.inputs.map((input) => frame.value(input));
  return values.length === 1 ? values[0]! : common(values);
}

// The first concrete item sets the kind. Null and numeric widening apply
// at each level, including rows that have no other items.
// DEPTH: compiler.core-value-depth. Descend together through the rows.
function common(values: readonly Value[]): Value {
  let selected = NONE;
  let all = NONE;
  for (const value of values) {
    all = join(all, value);
    const v = brought(value.filter((x) => x.kind !== "null"));
    if (!uncertain(v) && (!selected.length || v.length > selected.length)) selected = v;
  }
  if (has(selected, "integer") && has(all, "number")) selected = join(selected, NUMBER);
  if (has(selected, "list"))
    selected = join(
      selected.filter((x) => x.kind !== "list"),
      listOf(common(values.map((v) => part(v.filter((x) => x.kind === "list")))), true),
    );
  if (has(all, "null")) selected = join(selected, NULL);
  return selected;
}
