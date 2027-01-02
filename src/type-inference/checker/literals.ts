/** What the text fixes: the value that a step always gives. It decides which way of a fork or a loop can run at all. */
import type { Scalar, Step, Variable } from "./graph.js";

/** Is asked only once the whole text is read: a switch name is one that no other line stores into. */
export class Fixed {
  readonly #known = new Map<Step, Scalar | undefined>();

  /** The value of a step, or undefined where anything else has a part in it. */
  of(step: Step): Scalar | undefined {
    // (in the order of the body, where what a step takes stands before it)
    if (!this.#known.has(step))
      for (const each of step.body.steps) this.#known.set(each, this.#worked(each));
    return this.#known.get(step);
  }
  #worked(step: Step): Scalar | undefined {
    if (step.kind === "literal") return step.value;
    if (step.kind === "read") return this.#constant(step.variable);
    if (step.kind !== "sum" && step.kind !== "compare") return undefined;
    const left = this.#known.get(step.left);
    const right = this.#known.get(step.right);
    return typeof left === "number" && typeof right === "number"
      ? calculated(step.operator, left, right)
      : undefined;
  }
  /** A `const` has the value of its one line. */
  #constant({ isConstant, stores: [store, ...others] }: Variable): Scalar | undefined {
    if (!isConstant || store?.kind !== "store" || others.length > 0) return undefined;
    return store.value.kind === "literal" ? store.value.value : this.#known.get(store.value);
  }
}
function calculated(
  operator: "+" | "-" | "*" | "/" | "%" | "<" | "<=" | ">" | ">=",
  left: number,
  right: number,
): Scalar | undefined {
  switch (operator) {
    case "+":
      return left + right;
    case "-":
      return left - right;
    case "*":
      return left * right;
    case "/":
    case "%":
      return undefined;
    case "<":
      return left < right;
    case "<=":
      return left <= right;
    case ">":
      return left > right;
    case ">=":
      return left >= right;
  }
}
