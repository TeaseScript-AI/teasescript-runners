import type { Expression } from "../../../ast.js";
import type { WorkLedger } from "../budget.js";
import { each, steps } from "../charged-iteration.js";
import type { Item } from "../items.js";

/** The counter the region's walks charge. */
const STEPS = "regionSteps";

/** A proved actual's kind: the scalar type its literal, or its source type where its answer agrees, gives it. */
export type FactKind = "integer" | "number" | "string" | "boolean" | "null";

/** What a call proves of one formal: its scalar type and its value. */
export type Fact =
  | { readonly kind: "integer" | "number"; readonly value: number }
  | { readonly kind: "string"; readonly value: string }
  | { readonly kind: "boolean"; readonly value: boolean }
  | { readonly kind: "null"; readonly value: null };

/**
 * The fact an actual proves (#2768), by its own source occurrence: a number, a text without interpolation, a
 * boolean or `null` literal, inside any parentheses; `null` for every other expression, which keeps the base's answer.
 * The type is the literal's own (V30 §3: `2.0` and `2e0` are numbers), never the value's.
 */
export function factOf(work: WorkLedger, actual: Expression): Fact | null {
  work.charge(STEPS);
  const expression = bareOf(work, actual);
  switch (expression.kind) {
    case "numberLiteral":
      return { kind: expression.numericType, value: expression.value };
    case "stringLiteral": {
      let value = "";
      for (const part of each(work, STEPS, expression.parts)) {
        if (part.kind !== "stringText") return null;
        value += part.value;
      }
      return { kind: "string", value };
    }
    case "booleanLiteral":
      return { kind: "boolean", value: expression.value };
    case "nullLiteral":
      return { kind: "null", value: null };
    default:
      return null;
  }
}

/** An expression inside its parentheses, each charged as it is passed. */
export function bareOf(work: WorkLedger, expression: Expression): Expression {
  work.charge(STEPS);
  let bare = expression;
  for (const _ of steps(work, STEPS, () => bare.kind === "parenthesizedExpression"))
    if (bare.kind === "parenthesizedExpression") bare = bare.expression;
  return bare;
}

/**
 * The fact a request takes for a kind proved without its value (design report §2): a value of that kind. No rule of the
 * core reads a formal's value (`vectorKey`), so whichever value a vector carries, its request's answer is the same.
 */
export const REPRESENTATIVE: Readonly<Record<FactKind, Fact>> = {
  integer: { kind: "integer", value: 0 },
  number: { kind: "number", value: 0.5 },
  string: { kind: "string", value: "" },
  boolean: { kind: "boolean", value: false },
  null: { kind: "null", value: null },
};

const KINDS: ReadonlySet<string> = new Set(["integer", "number", "string", "boolean", "null"]);

/** Whether a tag is a kind a fact may have. */
export function isKind(work: WorkLedger, tag: string): tag is FactKind {
  work.charge(STEPS);
  return KINDS.has(tag);
}

/**
 * The kind an actual proves at its own occurrence (#2768, rulings 50673 and 52099): its source type (`source`,
 * `source-type.ts`) where its answer there (`read`) agrees, a bare read's integer answer within a number type too, and
 * each read inside it answers its own source type. Else `null`; `unreached` where the actual's own answer has no value,
 * though an inner read's empty answer proves nothing (#4777).
 */
export function provedKind(
  work: WorkLedger,
  actual: Expression,
  read: (node: Expression) => readonly Item[] | null,
  source: (node: Expression) => FactKind | null,
): FactKind | null | "unreached" {
  work.charge(STEPS);
  const top = bareOf(work, actual);
  const whole = read(top);
  if (whole === null) return null;
  if (whole.length === 0) return "unreached";
  const stack: Expression[] = [top];
  for (const _ of steps(work, STEPS, () => stack.length > 0)) {
    const node = stack.pop()!;
    switch (node.kind) {
      case "numberLiteral":
      case "booleanLiteral":
      case "nullLiteral":
        break;
      case "stringLiteral":
        for (const part of each(work, STEPS, node.parts))
          if (part.kind === "stringInterpolation") stack.push(part.expression);
        break;
      case "parenthesizedExpression":
        stack.push(node.expression);
        break;
      case "unaryExpression":
        stack.push(node.operand);
        break;
      case "binaryExpression":
        stack.push(node.left, node.right);
        break;
      case "identifier": {
        if (node === top) break;
        const one = read(node);
        const kind = one === null ? null : singleKind(work, one);
        if (kind === null || source(node) !== kind) return null;
        break;
      }
      default:
        return null;
    }
  }
  const own = singleKind(work, whole);
  const kind = source(top);
  if (own === null || kind === null) return null;
  return kind === own || (top.kind === "identifier" && kind === "number" && own === "integer")
    ? kind
    : null;
}

/** Items of one scalar kind, each definite, with no reason, outside data or failed test, each charged; else `null`. */
function singleKind(work: WorkLedger, items: readonly Item[]): FactKind | null {
  work.charge(STEPS);
  let kind: FactKind | null = null;
  for (const item of each(work, STEPS, items)) {
    const tag: string = item.tag;
    if (
      !isKind(work, tag) ||
      (kind !== null && tag !== kind) ||
      item.cert !== "def" ||
      item.reasons !== 0 ||
      item.ingress !== undefined ||
      item.loose === true ||
      item.fromExternal === true ||
      item.extOnly === true ||
      item.tested === true
    )
      return null;
    kind = tag;
  }
  return kind;
}
