// What the plan says before any play: the values each variable can hold and the code a run can reach with them. Both
// grow together from nothing. A value this file does not know can be anything, so it errs only toward reachable; a
// report's `contradictions` must stay 0.
import type { PlanControlFlow } from "../src/plan/control-flow.js";
import type { BinaryExpressionPlan, ExpressionPlan, InstructionPlan } from "../src/plan/model.js";
import { type PlanNames, planNames } from "../src/plan/names.js";

type Scalar = string | number | boolean | null;
/** The values something can hold; `null` for any. */
type Values = ReadonlySet<Scalar> | null;

/** What an instruction writes: an expression, one of some values, what a function returns, or `null` for unknown. */
type Source =
  | ExpressionPlan
  | { readonly kind: "oneOf"; readonly values: readonly Scalar[] }
  | { readonly kind: "result"; readonly functionId: number }
  | null;

interface Write {
  readonly at: number;
  readonly value: Source;
}

const MOST = 24;
const NONE: Values = new Set();
const JUST_NULL: Source = { kind: "oneOf", values: [null] };

/** What `operator` gives for two known values, or `undefined` where this file does not work it out. */
function outcome(operator: string, a: Scalar, b: Scalar): Scalar | undefined {
  if (operator === "==") return a === b;
  if (operator === "!=") return a !== b;
  if (typeof a !== "number" || typeof b !== "number") return undefined;
  switch (operator) {
    case "<":
      return a < b;
    case "<=":
      return a <= b;
    case ">":
      return a > b;
    case ">=":
      return a >= b;
    case "+":
      return a + b;
    case "-":
      return a - b;
    case "*":
      return a * b;
    default:
      return undefined;
  }
}

const scalar = (value: unknown): value is Scalar =>
  value === null || ["string", "number", "boolean"].includes(typeof value);

function union(left: Values, right: Values): Values {
  if (left === null || right === null) return null;
  const all = new Set([...left, ...right]);
  return all.size > MOST ? null : all;
}

export class Knowledge {
  readonly #plan: InstructionPlan;
  readonly #flow: PlanControlFlow;
  readonly #names: PlanNames;
  readonly #writes = new Map<string, Write[]>();
  readonly #values = new Map<string, Values>();
  /** Whether a save or a delete names its key only when it runs, so that any key may hold anything. */
  readonly #anyKey: boolean;
  readonly reachable: Uint8Array;

  constructor(plan: InstructionPlan, flow: PlanControlFlow) {
    this.#plan = plan;
    this.#flow = flow;
    this.#names = planNames(plan, flow);
    this.#anyKey = this.#collect();
    this.reachable = new Uint8Array(plan.instructions.length);
    this.#solve();
  }

  // ---- Who writes what.

  #slotOf(name: string, at: number): string | null {
    const target = this.#names.readsAt(at).get(name);
    if (target === undefined) return null;
    return target.kind === "global" ? `global ${target.name}` : `variable ${target.variable.id}`;
  }

  #add(slot: string | null, at: number, value: Source): void {
    if (slot === null) return;
    const known = this.#writes.get(slot);
    if (known === undefined) this.#writes.set(slot, [{ at, value }]);
    else known.push({ at, value });
  }

  #collect(): boolean {
    const { instructions } = this.#plan;
    const parameters = new Map<string, string>();
    const owner = new Map<number, number>();
    instructions.forEach((instruction, at) => {
      if (
        instruction.kind === "bindSuppliedParameter" ||
        instruction.kind === "bindDefaultParameter"
      ) {
        const { functionId, parameterIndex } = instruction;
        const { name } = this.#flow.functionById(functionId)!.parameters[parameterIndex]!;
        for (const variable of this.#names.declaredAt(at))
          if (variable.name === name)
            parameters.set(`${functionId} ${name}`, `variable ${variable.id}`);
      }
      const inside = this.#flow.functionOf(at);
      if (inside !== null) owner.set(at, inside.id);
    });
    let anyKey = false;
    instructions.forEach((instruction, at) => {
      const declared = (name: string) => {
        const variable = this.#names.declaredAt(at).find((each) => each.name === name);
        return variable === undefined ? null : `variable ${variable.id}`;
      };
      switch (instruction.kind) {
        case "declareGlobal":
          this.#add(`global ${instruction.name}`, at, instruction.value);
          return;
        case "declareBinding":
          this.#add(declared(instruction.name), at, instruction.value);
          return;
        case "assign":
          if (instruction.target.kind === "identifier")
            this.#add(this.#slotOf(instruction.target.name, at), at, instruction.value);
          return;
        case "prepareReference": {
          let root: ExpressionPlan = instruction.expression;
          while ("object" in root) root = root.object;
          if (root.kind === "identifier") this.#add(this.#slotOf(root.name, at), at, null);
          break;
        }
        case "storeTemporary":
          this.#add(`temporary ${instruction.temporaryId}`, at, instruction.value);
          if (instruction.defaultTemporary !== undefined)
            this.#add(`temporary ${instruction.defaultTemporary}`, at, null);
          return;
        case "bindDefaultParameter": {
          const { name } = this.#flow.functionById(instruction.functionId)!.parameters[
            instruction.parameterIndex
          ]!;
          this.#add(
            parameters.get(`${instruction.functionId} ${name}`) ?? null,
            at,
            instruction.value,
          );
          return;
        }
        case "loopStart":
          if (instruction.loopKind === "for")
            for (const name of [instruction.variable, instruction.valueVariable])
              if (name !== undefined) this.#add(declared(name), at, null);
          return;
        case "callFunction":
          for (const { parameterName, value } of instruction.arguments)
            this.#add(
              parameters.get(`${instruction.functionId} ${parameterName}`) ?? null,
              at,
              value,
            );
          this.#add(`temporary ${instruction.destinationTemporary}`, at, {
            kind: "result",
            functionId: instruction.functionId,
          });
          return;
        case "returnValue":
          this.#add(`result ${owner.get(at)}`, at, instruction.value);
          return;
        case "returnVoid":
          this.#add(`result ${owner.get(at)}`, at, JUST_NULL);
          return;
        case "storageWrite":
          if (instruction.key.kind !== "literal") anyKey = true;
          else if (instruction.value !== null)
            this.#add(`stored ${instruction.key.value}`, at, instruction.value);
          return;
        case "interaction": {
          const options: unknown[] | null =
            "ui" in instruction && instruction.ui.kind === "choice"
              ? instruction.ui.options.map(({ value }) => value)
              : null;
          const { destinationTemporary } = instruction;
          if (destinationTemporary !== null)
            this.#add(
              `temporary ${destinationTemporary}`,
              at,
              options?.every(scalar) ? { kind: "oneOf", values: [...options, null] } : null,
            );
          return;
        }
        default:
      }
      // Any other instruction that leaves a value leaves one this file does not know.
      for (const [field, value] of Object.entries(instruction))
        if (field.endsWith("Temporary") && typeof value === "number")
          this.#add(`temporary ${value}`, at, null);
    });
    return anyKey;
  }

  // ---- The values and the reach, together.

  /** What `slot` can hold by what is reached so far. */
  #held(slot: string | null): Values {
    if (slot === null || !this.#writes.has(slot)) return null;
    const known = this.#values.get(slot);
    return known === undefined ? NONE : known;
  }

  /** The values `expression`, read at `at`, can give; no value yet where code that gives it one is not reached yet. */
  #valuesOf(expression: Source, at: number): Values {
    switch (expression?.kind) {
      case "literal":
        return new Set([expression.value]);
      case "oneOf":
        return expression.values.length > MOST ? null : new Set(expression.values);
      case "group":
        return this.#valuesOf(expression.expression, at);
      case "result":
        return this.#held(`result ${expression.functionId}`);
      case "identifier":
        return this.#held(this.#slotOf(expression.name, at));
      case "temporary":
        return this.#held(`temporary ${expression.temporaryId}`);
      case "storageLoad": {
        if (this.#anyKey || expression.key.kind !== "literal") return null;
        const slot = `stored ${expression.key.value}`;
        // A default that runs instructions stands in a temporary of its own, which this file reads as anything.
        const otherwise =
          expression.default === null ? null : this.#valuesOf(expression.default, at);
        if (expression.default === null) return null;
        return union(this.#writes.has(slot) ? this.#held(slot) : NONE, otherwise);
      }
      case "unary": {
        const values = this.#valuesOf(expression.operand, at);
        if (values === null) return null;
        const { operator } = expression;
        if (operator === "not") return new Set([...values].map((value) => value === false));
        const numbers = [...values].filter((value) => typeof value === "number");
        return operator === "-" && numbers.length === values.size
          ? new Set(numbers.map((value) => -value))
          : null;
      }
      case "binary":
        return this.#binary(expression, at);
      default:
        return null;
    }
  }

  #binary({ operator, left, right }: BinaryExpressionPlan, at: number): Values {
    const a = this.#valuesOf(left, at);
    if (operator === "and" || operator === "or") {
      const stops = operator === "or";
      if (a !== null && a.size === 0) return NONE;
      if (a !== null && a.size === 1 && a.has(stops)) return a;
      const b = this.#valuesOf(right, at);
      if (b === null) return a !== null && !a.has(stops) ? null : new Set([true, false]);
      return a === null || a.has(stops) ? union(b, new Set([stops])) : b;
    }
    const b = this.#valuesOf(right, at);
    if (a === null || b === null) return null;
    const found = new Set<Scalar>();
    for (const x of a)
      for (const y of b) {
        const value = outcome(operator, x, y);
        if (value === undefined || found.size >= MOST) return null;
        found.add(value);
      }
    return found;
  }

  #solve(): void {
    const { instructions, files } = this.#plan;
    const open: number[] = [files[0]!.startInstruction, files[0]!.entryInstruction];
    const add = (index: number | null): void => {
      if (index !== null && index < instructions.length && this.reachable[index] === 0)
        open.push(index);
    };
    const waiting = new Set<number>();
    const leave = (index: number): void => {
      const instruction = instructions[index]!;
      const condition =
        instruction.kind === "jumpIfFalse"
          ? instruction.condition
          : instruction.kind === "loopStart" && instruction.loopKind === "while"
            ? instruction.expression
            : null;
      const values = condition === null ? null : this.#valuesOf(condition, index);
      if (values !== null && !(values.has(true) && values.has(false))) waiting.add(index);
      else waiting.delete(index);
      for (const { edge, target } of this.#flow.successors(index)) {
        const way =
          edge.kind === "true" || edge.kind === "iterate"
            ? true
            : edge.kind === "false" || edge.kind === "exhausted"
              ? false
              : undefined;
        if (values !== null && way !== undefined && !values.has(way)) continue;
        if (edge.kind === "computed") for (const file of files) add(file.entryInstruction);
        add(target);
      }
    };
    for (let changed = true; changed;) {
      while (open.length > 0) {
        const index = open.pop()!;
        if (this.reachable[index] === 1) continue;
        this.reachable[index] = 1;
        leave(index);
        for (const handler of this.#flow.handlersOf(index))
          add(this.#flow.functionById(handler)!.entryInstruction);
      }
      changed = false;
      for (const [slot, writes] of this.#writes) {
        const before = this.#values.get(slot);
        if (before === null) continue;
        let values: Values = before ?? NONE;
        for (const { at, value } of writes) {
          if (this.reachable[at] === 0 || values === null) continue;
          values = value === null ? null : union(values, this.#valuesOf(value, at));
        }
        if (values === null || values.size > (before?.size ?? 0)) {
          this.#values.set(slot, values);
          changed = true;
        }
      }
      for (const index of waiting) leave(index);
      if (open.length > 0) changed = true;
    }
  }
}
