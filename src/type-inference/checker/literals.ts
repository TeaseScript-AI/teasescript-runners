/** What literals and switch names alone give, which decides what can run (ADR 0021 rule 1.11). */
import { knownVisibleText } from "../../static-evaluation.js";
import type { Step, Variable } from "./graph.js";
import { calculated } from "./operators.js";

type Known = string | number | boolean | null;

/** Is asked only once the whole text is read: a switch name is one that no other line stores into. */
export class Literals {
  /** Whether only a fixed value counts that is written there: no switch name, and no two values that are compared. */
  readonly #isFixed: boolean;
  readonly #known = new Map<Step, Known | undefined>();

  constructor(of: "literals and switch names" | "fixed values") {
    this.#isFixed = of === "fixed values";
  }
  /** The value of a step, or undefined where anything else has a part in it. */
  of(step: Step): Known | undefined {
    // (in the order of the body, where what a step takes stands before it)
    if (!this.#known.has(step))
      for (const each of step.body.steps) this.#known.set(each, this.#worked(each));
    return this.#known.get(step);
  }
  #worked(step: Step): Known | undefined {
    const of = (operand: Step): Known | undefined => this.#known.get(operand);
    switch (step.kind) {
      case "literal":
        return step.value;
      case "text": {
        const parts = step.parts.map((part) =>
          typeof part === "string" ? part : knownVisibleText(of(part)),
        );
        return parts.includes(undefined) ? undefined : parts.join("");
      }
      case "read":
        return this.#isFixed ? undefined : switchOf(step.variable);
      case "nullTest": {
        const value = of(step.of);
        return value === undefined ? undefined : (value === null) === (step.operator === "==");
      }
      case "sum":
        return calculated(step.operator, of(step.left), of(step.right));
      case "compare":
        return this.#isFixed ? undefined : calculated(step.operator, of(step.left), of(step.right));
      default:
        return undefined;
    }
  }
}

/** The value of a switch name: a variable that is `true` or `false` from its declaration on. */
function switchOf({ parameter, stores }: Variable): boolean | undefined {
  const [store] = stores;
  if (parameter !== null || stores.length !== 1 || store?.kind !== "store" || !store.isDeclaration)
    return undefined;
  const { value } = store;
  return value.kind === "literal" && typeof value.value === "boolean" ? value.value : undefined;
}
