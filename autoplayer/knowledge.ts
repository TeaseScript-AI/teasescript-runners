// What the plan says before any play: the values each variable can hold, the code a run can reach with them, and which
// instructions give a condition the value it waits for. Values and reach grow together from nothing. A value this file
// does not know can be anything, so it errs only toward reachable; a report's `contradictions` must stay 0.
import type { PlanControlFlow } from "../src/plan/control-flow.js";
import { beforePlace } from "../src/plan/instruction-places.js";
import type { BinaryExpressionPlan, ExpressionPlan, InstructionPlan } from "../src/plan/model.js";
import { type PlanNames, planNames } from "../src/plan/names.js";
import type { ProgramFacts } from "../src/plan/program-facts.js";
import { listMethod, receiverChangingMethodNames } from "../src/list-methods.js";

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

const MOST = 128;
const NONE: Values = new Set();
const JUST_NULL: Source = { kind: "oneOf", values: [null] };

/** The start of a function, where defaults are worked out, as it runs for the calls that supply the same arguments. */
interface Prologue {
  readonly functionId: number;
  readonly supplied: readonly number[];
  /** Where the body starts, which all calls share. */
  readonly body: number;
  readonly ran: Set<number>;
  /** Where the calls go on that cannot come back yet. */
  readonly after: Step[];
  /** Whether a run can come to the body. */
  isOver: boolean;
}

/** An instruction that a run can come to, in `prologue` or outside each. */
interface Step {
  readonly at: number;
  readonly prologue: Prologue | null;
}

const COMPARES = new Set(["==", "!=", "<", "<=", ">", ">="]);

/** The methods that can leave a list, a set or a dict with less than it had. */
const SHRINKS = new Set(
  receiverChangingMethodNames().filter((name) => {
    const changes = listMethod(name)?.changes;
    return changes !== "adds" && changes !== "reorders";
  }),
);

/** Text in quotes or in bold, a word in capitals, or one with a digit in it. */
const WORDS =
  /["“]([^"”]{1,30})["”]|\*\*([^*]{1,30})\*\*|(?<![\p{L}\p{N}])([\p{Lu}\p{N}]*\p{N}[\p{L}\p{N}]*|\p{Lu}{2,20})(?![\p{L}\p{N}])/gu;

/** A stored value's key where its instruction reads or writes it. */
interface Key {
  readonly at: number;
  readonly expression: ExpressionPlan;
}

/** How the text of `expression` surely begins and ends. */
function edgesOf(expression: ExpressionPlan): { begins: string; ends: string } {
  const parts = expression.kind === "template" ? expression.parts : [];
  const first = parts[0];
  const last = parts.at(-1);
  return {
    begins: first?.kind === "text" ? first.value : "",
    ends: last?.kind === "text" ? last.value : "",
  };
}

type Edges = ReturnType<typeof edgesOf>;

/** Whether two keys can be the same text, by the values each can hold, or else by how it begins and ends. */
function mayMeet(a: Values, atA: Edges, b: Values, atB: Edges): boolean {
  if (a !== null && b !== null) return [...a].some((value) => b.has(value));
  const fits = (values: Values, { begins, ends }: Edges): boolean =>
    [...values!].some((value) => String(value).startsWith(begins) && String(value).endsWith(ends));
  if (a !== null) return fits(a, atB);
  if (b !== null) return fits(b, atA);
  return (
    (atA.begins.startsWith(atB.begins) || atB.begins.startsWith(atA.begins)) &&
    (atA.ends.endsWith(atB.ends) || atB.ends.endsWith(atA.ends))
  );
}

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
  readonly #calls: ProgramFacts["calls"];
  readonly #names: PlanNames;
  readonly #writes = new Map<string, Write[]>();
  readonly #values = new Map<string, Values>();
  /** The keys that saves work out, by the slot each writes. A save under a written key has its slot by that key. */
  readonly #keys = new Map<string, Key>();
  /** The variables whose list or dict can lose what it was written with. */
  readonly #shrunk = new Set<string>();
  /** Whether a list can lose elements through another name than the one it was written to. */
  #shrinksUnnamed = false;
  readonly reachable: Uint8Array;

  /**
   * `stops` are instructions no run gets past, such as one that crashes in each session: such an instruction leads on to
   * nothing, starts no block and writes nothing.
   */
  constructor(
    plan: InstructionPlan,
    flow: PlanControlFlow,
    calls: ProgramFacts["calls"],
    stops: ReadonlySet<number> = new Set(),
  ) {
    this.#plan = plan;
    this.#flow = flow;
    this.#calls = calls;
    this.#names = planNames(plan, flow);
    this.#collect();
    for (const slot of this.#shrunk)
      for (const { value } of this.#writes.get(slot) ?? [{ value: null }])
        if (value === null || !["list", "set", "dict"].includes(value.kind))
          this.#shrinksUnnamed = true;
    this.reachable = new Uint8Array(plan.instructions.length);
    this.#solve(stops);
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

  #collect(): void {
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
    instructions.forEach((instruction, at) => {
      this.#findShrunk(instruction, at);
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
          if (instruction.value !== null) {
            const { key } = instruction;
            const slot = key.kind === "literal" ? `stored ${key.value}` : `stored by ${at}`;
            this.#keys.set(slot, { at, expression: key });
            this.#add(slot, at, instruction.value);
          }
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
  }

  /** The slots that a load at `at` under `expression` may read, by what the keys can be so far. */
  #storedUnder(expression: ExpressionPlan, at: number): readonly string[] {
    const slots: string[] = [];
    const read = this.#valuesOf(expression, at);
    for (const [slot, key] of this.#keys) {
      const { expression: other } = key;
      if (expression.kind === "literal" && other.kind === "literal") {
        if (expression.value === other.value) slots.push(slot);
        continue;
      }
      const written = this.#valuesOf(other, key.at);
      if (mayMeet(read, edgesOf(expression), written, edgesOf(other))) slots.push(slot);
    }
    return slots;
  }

  // ---- The values and the reach, together.

  /** What `slot` can hold by what is reached so far. */
  #held(slot: string | null): Values {
    if (slot === null || !this.#writes.has(slot)) return null;
    const known = this.#values.get(slot);
    return known === undefined ? NONE : known;
  }

  /** The values `expression`, read at `at`, can give, once all is worked out; `null` for any. */
  valuesOf(expression: ExpressionPlan, at: number): Values {
    return this.#valuesOf(expression, at);
  }

  #findShrunk(node: unknown, at: number): void {
    if (typeof node !== "object" || node === null) return;
    if ("callee" in node && "kind" in node && node.kind === "call") {
      // EVIDENCE: in a validated plan a node of kind `call` with a callee is a `CallExpressionPlan`.
      const { callee } = node as Extract<ExpressionPlan, { kind: "call" }>;
      if (callee.kind === "property" && SHRINKS.has(callee.name)) {
        let root: ExpressionPlan = callee.object;
        while ("object" in root) root = root.object;
        const slot = root.kind === "identifier" ? this.#slotOf(root.name, at) : null;
        if (slot !== null) this.#shrunk.add(slot);
        else this.#shrinksUnnamed = true;
      }
    }
    for (const [key, value] of Object.entries(node))
      if (key !== "span") this.#findShrunk(value, at);
  }

  /** What each list, set or dict that `expression` can be was written as; `null` where that is not known. */
  #writtenAs(expression: Source, at: number, depth = 0): readonly ExpressionPlan[] | null {
    switch (expression?.kind) {
      case "list":
      case "set":
      case "dict":
        return [expression];
      case "group":
        return this.#writtenAs(expression.expression, at, depth);
      case "identifier":
      case "temporary": {
        if (this.#shrinksUnnamed) return null;
        const slot =
          expression.kind === "identifier"
            ? this.#slotOf(expression.name, at)
            : `temporary ${expression.temporaryId}`;
        const writes = slot === null || this.#shrunk.has(slot) ? undefined : this.#writes.get(slot);
        if (writes === undefined || depth > 4) return null;
        const found: ExpressionPlan[] = [];
        for (const write of writes) {
          const each = this.#writtenAs(write.value, write.at, depth + 1);
          if (each === null) return null;
          found.push(...each);
        }
        return found;
      }
      default:
        return null;
    }
  }

  /** The fewest elements that the list or set `expression` can have; 0 where that is not known. */
  fewest(expression: ExpressionPlan, at: number): number {
    const written = this.#writtenAs(expression, at) ?? [];
    const counts = written.map((each) => {
      if (each.kind === "list") return each.elements.length;
      // Elements of a set may be equal.
      return each.kind === "set" ? Math.min(1, each.elements.length) : 0;
    });
    return counts.length === 0 ? 0 : Math.min(...counts);
  }

  /** Whether the dict `expression` surely has `key`. */
  hasKey(expression: ExpressionPlan, at: number, key: string): boolean {
    const written = this.#writtenAs(expression, at) ?? [];
    return (
      written.length > 0 &&
      written.every(
        (each) =>
          each.kind === "dict" &&
          each.entries.some((entry) => entry.key.kind === "literal" && entry.key.value === key),
      )
    );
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
        // A default that runs instructions stands in a temporary of its own, which this file reads as anything.
        if (expression.default === null) return null;
        let values = this.#valuesOf(expression.default, at);
        for (const slot of this.#storedUnder(expression.key, at))
          values = union(values, this.#held(slot));
        return values;
      }
      case "template": {
        let texts: ReadonlySet<string> = new Set([""]);
        for (const part of expression.parts) {
          const values =
            part.kind === "text"
              ? new Set<Scalar>([part.value])
              : this.#valuesOf(part.expression, at);
          if (values === null || values.size * texts.size > MOST) return null;
          // How a fraction, a truth value or `null` is written out is the runtime's to say.
          const written = [...values].filter(
            (value) => typeof value === "string" || Number.isSafeInteger(value),
          );
          if (written.length < values.size) return null;
          texts = new Set([...texts].flatMap((text) => written.map((value) => `${text}${value}`)));
        }
        return texts;
      }
      case "call": {
        const { callee, arguments: given } = expression;
        const range = given[0]?.value;
        if (callee.kind !== "identifier" || callee.name !== "randomInteger") return null;
        if (given.length !== 1 || range?.kind !== "range") return null;
        const starts = this.#valuesOf(range.start, at);
        const stops = this.#valuesOf(range.end, at);
        if (starts?.size === 0 || stops?.size === 0) return NONE;
        if (starts?.size !== 1 || stops?.size !== 1) return null;
        const [from] = starts;
        const [to] = stops;
        if (typeof from !== "number" || typeof to !== "number") return null;
        const length = to - from + (range.inclusive ? 1 : 0);
        const whole = Number.isSafeInteger(from) && Number.isSafeInteger(length);
        return whole && length > 0 && length <= MOST
          ? new Set(Array.from({ length }, (_, step) => from + step))
          : null;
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
    if (a.size * b.size > 8 * MOST) return null;
    const found = new Set<Scalar>();
    for (const x of a)
      for (const y of b) {
        const value = outcome(operator, x, y);
        if (value === undefined || found.size >= MOST) return null;
        found.add(value);
      }
    return found;
  }

  #solve(stops: ReadonlySet<number>): void {
    const { instructions, files } = this.#plan;
    const open: Step[] = [];
    const waiting = new Set<Step>();
    const returns = new Set<number>();
    /** The prologues of each function, by the arguments that their calls supply. */
    const prologues = new Map<number, Map<string, Prologue>>();
    const add = (at: number, prologue: Prologue | null): void => {
      if (prologue !== null && at === prologue.body) {
        if (!prologue.isOver) {
          prologue.isOver = true;
          comeBack(prologue);
        }
        add(at, null);
      } else if (prologue === null ? this.reachable[at] === 0 : !prologue.ran.has(at))
        open.push({ at, prologue });
    };
    /** Goes on after the calls, once a run can both come to the body and return from it. */
    const comeBack = ({ functionId, isOver, after }: Prologue): void => {
      if (!isOver || !returns.has(functionId)) return;
      for (const { at, prologue } of after.splice(0)) add(at, prologue);
    };
    const call = (functionId: number, at: number, after: Step): void => {
      const { entryInstruction, bodyEntryInstruction } = this.#flow.functionById(functionId)!;
      const { supplied } = this.#calls.get(beforePlace(at))!;
      const known = prologues.get(functionId) ?? new Map<string, Prologue>();
      prologues.set(functionId, known);
      const key = supplied.join();
      const callee = known.get(key) ?? {
        functionId,
        supplied,
        body: bodyEntryInstruction,
        ran: new Set(),
        after: [],
        isOver: false,
      };
      known.set(key, callee);
      callee.after.push(after);
      add(entryInstruction, callee);
      comeBack(callee);
    };
    const leave = (step: Step): void => {
      const { at, prologue } = step;
      const instruction = instructions[at]!;
      if (instruction.kind === "returnValue" || instruction.kind === "returnVoid") {
        const inside = this.#flow.functionOf(at);
        if (inside === null || returns.has(inside.id)) return;
        returns.add(inside.id);
        for (const each of prologues.get(inside.id)?.values() ?? []) comeBack(each);
        return;
      }
      if (instruction.kind === "callFunction")
        return call(instruction.functionId, at, { at: instruction.returnInstruction, prologue });
      const condition =
        instruction.kind === "jumpIfFalse"
          ? instruction.condition
          : instruction.kind === "loopStart" && instruction.loopKind === "while"
            ? instruction.expression
            : null;
      const values = condition === null ? null : this.#valuesOf(condition, at);
      if (values !== null && !(values.has(true) && values.has(false))) waiting.add(step);
      else waiting.delete(step);
      for (const { edge, target } of this.#flow.successors(at)) {
        const way =
          edge.kind === "true" || edge.kind === "iterate"
            ? true
            : edge.kind === "false" || edge.kind === "exhausted"
              ? false
              : undefined;
        if (values !== null && way !== undefined && !values.has(way)) continue;
        if (prologue !== null && (edge.kind === "supplied" || edge.kind === "omitted")) {
          const isSupplied = prologue.supplied.includes(edge.parameterIndex);
          if (isSupplied !== (edge.kind === "supplied")) continue;
        }
        // The call of a file always goes on: whether the file can come back is not worked out (#9579).
        if (edge.kind === "computed") for (const file of files) add(file.entryInstruction, null);
        if (target !== null) add(target, prologue);
      }
    };
    // The start values run first and lead on to the entry.
    add(files[0]!.startInstruction, null);
    for (let changed = true; changed;) {
      while (open.length > 0) {
        const step = open.pop()!;
        const { at, prologue } = step;
        if (prologue === null ? this.reachable[at] === 1 : prologue.ran.has(at)) continue;
        prologue?.ran.add(at);
        this.reachable[at] = 1;
        if (stops.has(at)) continue;
        leave(step);
        for (const handler of this.#flow.handlersOf(at))
          add(this.#flow.functionById(handler)!.entryInstruction, null);
      }
      changed = false;
      for (const [slot, writes] of this.#writes) {
        const before = this.#values.get(slot);
        if (before === null) continue;
        let values: Values = before ?? NONE;
        for (const { at, value } of writes) {
          if (this.reachable[at] === 0 || stops.has(at) || values === null) continue;
          values = value === null ? null : union(values, this.#valuesOf(value, at));
        }
        if (values === null || values.size > (before?.size ?? 0)) {
          this.#values.set(slot, values);
          changed = true;
        }
      }
      for (const step of waiting) leave(step);
      if (open.length > 0) changed = true;
    }
  }

  // ---- What a condition waits for.

  /**
   * The instructions that give the condition of instruction `at` a value with which it is `want`: `sets`, those that
   * write such a value itself, and `moves`, those that work one out, as a counter does.
   */
  openers(at: number, want: boolean): { sets: Set<number>; moves: Set<number> } {
    const sets = new Set<number>();
    const moves = new Set<number>();
    const visit = (node: ExpressionPlan, wanted: boolean): void => {
      if (node.kind === "group") return visit(node.expression, wanted);
      if (node.kind === "unary" && node.operator === "not") return visit(node.operand, !wanted);
      if (node.kind === "binary" && (node.operator === "and" || node.operator === "or")) {
        visit(node.left, wanted);
        return visit(node.right, wanted);
      }
      if (node.kind === "binary" && COMPARES.has(node.operator)) {
        return this.#compared(node, at, wanted, sets, moves);
      }
      this.#chase(node, at, (value) => value === wanted, sets, moves);
    };
    const instruction = this.#plan.instructions[at]!;
    if (instruction.kind === "jumpIfFalse") visit(instruction.condition, want);
    else if (instruction.kind === "loopStart" && instruction.loopKind === "while")
      visit(instruction.expression, want);
    return { sets, moves };
  }

  #compared(
    node: BinaryExpressionPlan,
    at: number,
    want: boolean,
    sets: Set<number>,
    moves: Set<number>,
  ): void {
    const { operator } = node;
    if (!COMPARES.has(operator)) return;
    const others = (values: Values, test: (other: Scalar) => boolean): boolean =>
      values === null || [...values].some(test);
    const right = this.#valuesOf(node.right, at);
    const left = this.#valuesOf(node.left, at);
    const leftFits = (value: Scalar): boolean =>
      others(right, (other) => outcome(operator, value, other) === want);
    const rightFits = (value: Scalar): boolean =>
      others(left, (other) => outcome(operator, other, value) === want);
    this.#chase(node.left, at, leftFits, sets, moves);
    this.#chase(node.right, at, rightFits, sets, moves);
  }

  /** Whether instruction `id` adds to or takes from the variable it writes, as `count = count + 1` does. */
  isCounter(id: number): boolean {
    const instruction = this.#plan.instructions[id]!;
    if (instruction.kind !== "assign" || instruction.target.kind !== "identifier") return false;
    const { name } = instruction.target;
    const { value } = instruction;
    if (value.kind !== "binary" || (value.operator !== "+" && value.operator !== "-")) return false;
    return [value.left, value.right].some(
      (side) => side.kind === "identifier" && side.name === name,
    );
  }

  /** Adds the instructions that write what `expression` reads at `at`: a value that `fits`, or one worked out. */
  #chase(
    expression: ExpressionPlan,
    at: number,
    fits: (value: Scalar) => boolean,
    sets: Set<number>,
    moves: Set<number>,
  ): void {
    const seen = new Set<string>();
    const visit = (value: Source, writer: number, depth: number): void => {
      const slots: (string | null)[] = [];
      switch (value?.kind) {
        case "literal":
          if (writer !== at && fits(value.value)) sets.add(writer);
          return;
        case "oneOf":
          if (value.values.some(fits)) sets.add(writer);
          return;
        case "group":
          return visit(value.expression, writer, depth);
        case "identifier":
          slots.push(this.#slotOf(value.name, writer));
          break;
        case "temporary":
          slots.push(`temporary ${value.temporaryId}`);
          break;
        case "result":
          slots.push(`result ${value.functionId}`);
          break;
        case "storageLoad":
          slots.push(...this.#storedUnder(value.key, writer));
          if (value.default !== null) visit(value.default, writer, depth);
          break;
        default:
          if (writer !== at) moves.add(writer);
          return;
      }
      for (const slot of slots) {
        if (slot === null || seen.has(slot) || depth > 8) continue;
        seen.add(slot);
        for (const write of this.#writes.get(slot) ?? []) visit(write.value, write.at, depth + 1);
      }
    };
    visit(expression, at, 0);
  }

  /** The words of the texts around instruction `at` that look like answers: in quotes or bold, in capitals, numbers. */
  words(at: number): readonly string[] {
    const { instructions } = this.#plan;
    const found = new Set<string>();
    const read = (text: string): void => {
      for (const [, a, b, word] of text.matchAll(WORDS)) {
        const answer = a ?? b ?? word!;
        if (answer.length > 1 || /\d/.test(answer)) found.add(answer);
      }
    };
    const visit = (node: unknown): void => {
      if (typeof node !== "object" || node === null) return;
      if ("kind" in node && "value" in node && typeof node.value === "string") {
        if (node.kind === "literal" || node.kind === "text") read(node.value);
      } else if ("question" in node && typeof node.question === "string") read(node.question);
      for (const [key, value] of Object.entries(node)) if (key !== "span") visit(value);
    };
    for (let near = at; near >= 0 && near > at - 8 && found.size < 8; near -= 1)
      visit(instructions[near]);
    return [...found].slice(0, 8);
  }

  /** How much reachable code that has not run lies behind `start`, through code that has not run, `most` at most. */
  behind(start: number, ran: Uint8Array, most = 2_000): number {
    const seen = new Set<number>();
    const open = [start];
    while (open.length > 0 && seen.size < most) {
      const index = open.pop()!;
      if (seen.has(index) || this.reachable[index] !== 1 || ran[index] === 1) continue;
      seen.add(index);
      for (const { target } of this.#flow.successors(index)) if (target !== null) open.push(target);
      for (const handler of this.#flow.handlersOf(index))
        open.push(this.#flow.functionById(handler)!.entryInstruction);
    }
    return seen.size;
  }
}
