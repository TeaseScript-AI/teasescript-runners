import type { Expression } from "../../../ast.js";
import type { Constraint, FunctionSignature, PlaceId } from "../../graph.js";
import type { FlowNode } from "../flow-graph.js";

type CallConstraint = Extract<Constraint, { readonly kind: "call" }>;

/** One argument of a call: the parameter it binds (`formalOf`), its value, and its expression as written. */
export interface CallBinding {
  readonly formal: PlaceId;
  readonly value: PlaceId;
  /** Its parentheses included, where the call's transfer stands; `undefined` where the call has no syntax. */
  readonly written: Expression | undefined;
}

/**
 * A call as the program indexes it, before any pass. `node` is where its result is read, after the callee ran; the node
 * that enters the callee is `callIn` of the flow graph's own `CallSite` (`flow-graph/model.ts`). The
 * readers that run before a pass reach the callee's result and parameters through it.
 */
export class CallSite {
  public constructor(
    readonly call: CallConstraint,
    readonly node: FlowNode | null,
    readonly signature: FunctionSignature | undefined,
    readonly named: (name: string) => PlaceId | undefined,
  ) {}

  /** The callee's signature: refused where the program has none. */
  public callee(): FunctionSignature {
    if (this.signature === undefined)
      throw new RangeError(`The analysis has no function ${this.call.fn}.`);
    return this.signature;
  }

  public result(): PlaceId {
    return this.callee().result;
  }

  /** The callee's result place, or `undefined` where the program has no such function. */
  public knownResult(): PlaceId | undefined {
    return this.signature?.result;
  }

  /** The parameter an argument binds: by position, or by its parameter's name. */
  public formalOf(parameter: number | string): PlaceId | undefined {
    const callee = this.callee();
    return typeof parameter === "number" ? callee.parameters[parameter] : this.named(parameter);
  }

  /**
   * The call's actuals by the parameter each binds (`formalOf`): a supplied `null` is an actual, and a parameter the
   * call omits has no entry, so it takes its default.
   */
  public actuals(): ReadonlyMap<PlaceId, PlaceId> {
    const bound = new Map<PlaceId, PlaceId>();
    this.#eachBound((_, formal, value) => {
      if (formal !== undefined) bound.set(formal, value);
    });
    return bound;
  }

  /**
   * Each argument with the parameter it binds and its expression as written, the positional ones in order, then the
   * named; `null` where an argument binds no parameter or a parameter twice.
   */
  public bindings(): readonly CallBinding[] | null {
    const found: CallBinding[] = [];
    const formals = new Set<PlaceId>();
    let valid = true;
    this.eachArgument((_, formal, value, written) => {
      if (formal === undefined || formals.has(formal)) valid = false;
      else {
        formals.add(formal);
        found.push({ formal, value, written });
      }
    });
    return valid ? found : null;
  }

  /** The one walk of the call's arguments, the positional ones in order, then the named: `key` its index or its name. */
  #eachBound(
    visit: (key: number | string, formal: PlaceId | undefined, value: PlaceId) => void,
  ): void {
    this.call.arguments.forEach((value, index) => visit(index, this.formalOf(index), value));
    for (const { name, value } of this.call.named) visit(name, this.formalOf(name), value);
  }

  /**
   * Each argument's kind, parameter, value and expression as written, in the walk's order. `step` runs once per
   * argument the call writes, all before the first visit.
   */
  public eachArgument(
    visit: (
      kind: "positional" | "named",
      formal: PlaceId | undefined,
      value: PlaceId,
      written: Expression | undefined,
    ) => void,
    step?: () => void,
  ): void {
    const call =
      this.node?.expression?.kind === "callExpression" ? this.node.expression : undefined;
    const positional: Expression[] = [];
    const byName = new Map<string, Expression>();
    for (const argument of call?.arguments ?? []) {
      step?.();
      if (argument.kind === "positionalArgument") positional.push(argument.value);
      else if (!byName.has(argument.name.name)) byName.set(argument.name.name, argument.value);
    }
    this.#eachBound((key, formal, value) => {
      if (typeof key === "number") visit("positional", formal, value, positional[key]);
      else visit("named", formal, value, byName.get(key));
    });
  }
}
