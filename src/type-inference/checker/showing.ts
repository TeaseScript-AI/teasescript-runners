/** A value in the words that a creator reads, and a type in those of the plan, both ways. */
import type { TypePlan } from "../../plan/model.js";
import type { Fact } from "./facts.js";
import { takesAll } from "./fitting.js";
import { type Arm, isNull, ITEM, orderOf, type Value, type Values } from "./values.js";

export class Showing {
  readonly #values: Values;
  readonly #plans = new Map<Value, TypePlan | null>();
  readonly #types = new Map<TypePlan, Value>();
  readonly #spellings = new Map<Value, string>();

  constructor(values: Values) {
    this.#values = values;
  }

  /** The kinds of a value or a type, in an order that hangs on nothing but the words. */
  words(value: Value): string {
    return this.#wordsOf(value).join(" or ") || "nothing";
  }
  // DEPTH: a value is at most DEEPEST lists deep.
  #wordsOf(value: Value): readonly string[] {
    this.#values.opens(value.arms.length);
    const isNumber = this.#values.has(value, "fraction");
    const isWhole = this.#values.has(value, "whole");
    const kinds = value.arms.flatMap((arm): string[] => {
      switch (arm.kind) {
        case "whole":
          return isNumber ? [] : ["a whole number (integer)"];
        case "fraction":
          return [isWhole ? "a number" : "a number with decimals"];
        case "string":
          return ["text (string)"];
        case "boolean":
          return ["true or false (boolean)"];
        case "null":
          return ["null"];
        case "list": {
          const inside = this.#wordsOf(arm.parts.get(ITEM)!.value);
          if (inside.length === 0) return ["a list"];
          return [`a list of ${inside.length > 1 ? `(${inside.join(" or ")})` : inside[0]!}`];
        }
        default:
          return ["a value of another type"];
      }
    });
    const isLast = (word: string): number => Number(word === "null");
    return [...new Set(kinds)].sort((a, b) => isLast(a) - isLast(b) || (a < b ? -1 : 1));
  }

  /** A type as the run checks it, or null where it asks nothing. */
  planOf(type: Value): TypePlan | null {
    let plan = this.#plans.get(type);
    if (plan === undefined) this.#plans.set(type, (plan = this.#planned(type)));
    return plan;
  }
  #planned(type: Value): TypePlan | null {
    if (takesAll(type)) return null;
    const isNumber = this.#values.has(type, "fraction");
    const members = type.arms
      .filter(({ kind }) => kind !== "whole" || !isNumber)
      .map((arm) => ({ arm, spelled: this.#spelledArm(arm) }))
      .sort(
        ({ arm: a, spelled: x }, { arm: b, spelled: y }) =>
          Number(isNull(a)) - Number(isNull(b)) || orderOf(a) - orderOf(b) || (x < y ? -1 : 1),
      )
      .map(({ arm }) => this.#plannedArm(arm));
    return members.length === 1 ? members[0]! : { kind: "union", members };
  }
  #plannedArm(arm: Arm): TypePlan {
    if (arm.kind === "whole") return { kind: "integer" };
    if (arm.kind === "fraction") return { kind: "number" };
    if (arm.kind === "null" || arm.kind === "boolean" || arm.kind === "string")
      return { kind: arm.kind };
    if (arm.kind === "list")
      return { kind: "list", element: this.planOf(arm.parts.get(ITEM)!.value) };
    throw new Error(`The plan has no type for ${arm.kind}.`);
  }

  /** A value letter by letter: two that differ are spelled in two ways, whichever of them was met first. */
  spelled({ now, may }: Fact): string {
    return `${this.#spelled(now)} ${this.#spelled(may)}`;
  }
  #spelled(value: Value): string {
    let own = this.#spellings.get(value);
    if (own === undefined)
      this.#spellings.set(
        value,
        (own = `<${value.arms
          .map((arm) => this.#spelledArm(arm))
          .sort()
          .join("|")}>`),
      );
    return own;
  }
  #spelledArm({ kind, size, parts }: Arm): string {
    const inside = [...parts].map(
      ([step, { value, surely }]) => `${step}${surely ? "" : "?"}${this.#spelled(value)}`,
    );
    return `${kind}${size}${inside.sort().join()}`;
  }

  /** A type that the plan names, as a value: any of its kinds. */
  ofPlan(plan: TypePlan): Value {
    let type = this.#types.get(plan);
    if (type === undefined) this.#types.set(plan, (type = this.#read(plan)));
    return type;
  }
  #read(plan: TypePlan): Value {
    const values = this.#values;
    switch (plan.kind) {
      case "integer":
        return values.whole;
      case "number":
      case "string":
      case "boolean":
      case "null":
        return values[plan.kind];
      case "list":
        return values.list(plan.element === null ? values.unknown : this.ofPlan(plan.element));
      case "union":
        return values.sum(plan.members.map((member) => this.ofPlan(member)));
      default:
        throw new Error(`The checker does not read '${plan.kind}' as a type yet.`);
    }
  }
}
