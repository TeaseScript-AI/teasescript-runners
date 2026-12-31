// The places where a value can crash a script that the compiler accepts: a division, a list index, a wait. Each has
// tests that hold for the values that break it, which the search aims at as at the script's own comparisons.
import { isListMethod, LIST_METHODS, LIST_PROPERTIES } from "../src/list-methods.js";
import { LIST_FUNCTION_CONTRACTS } from "../src/list-function-rules.js";
import { NUMERIC_CONTRACTS, type NumberDomain } from "../src/numeric-functions.js";
import type { PlanControlFlow } from "../src/plan/control-flow.js";
import type {
  CallExpressionPlan,
  ExpressionPlan,
  InstructionPlan,
  PlanSourceLocation,
} from "../src/plan/model.js";
import { RANDOM_CONTRACTS } from "../src/random-functions.js";
import { isTextMethod, TEXT_METHODS, type TextMethod } from "../src/text-operations.js";
import type { Knowledge } from "./knowledge.js";
import type { ProgramPlace } from "../src/plan/program-facts.js";
import { mayFindNothing } from "../src/plan/tested-paths.js";

export type Operator = "==" | "<" | "<=" | ">" | ">=";

/** One comparison that holds where the instruction breaks, from the values the instruction got; `null` for none. */
type Test = (operands: readonly unknown[]) => readonly [number, Operator, number] | null;

export interface Risk {
  readonly id: number;
  readonly instruction: number;
  readonly span: PlanSourceLocation;
  /** What breaks it, for a reader. */
  readonly what: string;
  /** What to aim at: none where nothing says how far a value is from breaking it. */
  readonly tests: readonly Test[];
  /** Whether the plan shows that no value that reaches it breaks it. */
  readonly safe: boolean;
  /** Whether it can break for what it works on, as a list or a dict; `null` where it can for anything. */
  readonly applies: ((receiver: unknown) => boolean) | null;
  /** Whether it stands in a function, where each call can need its own value to break it. */
  readonly shared: boolean;
}

/** At most so many tests has one risk. */
const TESTS = 2;

const number = (value: unknown): number | null => (typeof value === "number" ? value : null);

/** How many elements a list, a set or a range of whole numbers has. */
export function sizeOf(value: unknown): number | null {
  if (Array.isArray(value)) return value.length;
  if (typeof value !== "object" || value === null) return null;
  if ("size" in value) return number(value.size);
  if (!("start" in value && "end" in value && "inclusive" in value)) return null;
  const [start, end] = [number(value.start), number(value.end)];
  return start === null || end === null ? null : end - start + (value.inclusive === true ? 1 : 0);
}

/** A duration in milliseconds, or a number of units, a range's least. */
function lengthOf(value: unknown): number | null {
  if (typeof value === "object" && value !== null) {
    if ("milliseconds" in value) return number(value.milliseconds);
    if ("start" in value) return number(value.start);
  }
  return number(value);
}

/** `read` of operand `at`, compared with `bound`. */
const test =
  (at: number, read: (value: unknown) => number | null, operator: Operator, bound: number): Test =>
  (operands) => {
    const value = read(operands[at]);
    return value === null ? null : [value, operator, bound];
  };

const EMPTY = [test(0, sizeOf, "<=", 0)];
const BELOW_ZERO = [test(0, lengthOf, "<", 0)];
const RANGE_EMPTY = test(0, (value) => (Array.isArray(value) ? null : sizeOf(value)), "<=", 0);
const OUTSIDE: readonly Test[] = [
  (operands) => {
    const [list, index] = operands;
    return Array.isArray(list) && typeof index === "number" ? [index, ">=", list.length] : null;
  },
  ([list, index]) => (Array.isArray(list) && typeof index === "number" ? [index, "<", 0] : null),
];
/** How far `text.substring(start, end)` keeps inside the text. */
const INSIDE: Test = ([text, start, end]) => {
  if (typeof text !== "string" || typeof start !== "number") return null;
  const { length } = [...text];
  const last = typeof end === "number" ? end : length;
  return [Math.min(start, length - start, last - start, length - last), "<", 0];
};
const isText = (value: unknown): boolean => typeof value === "string";
const isDict = (value: unknown): boolean =>
  typeof value === "object" && value !== null && "kind" in value && value.kind === "dict";
const isElements = (value: unknown): boolean => sizeOf(value) !== null;

/** Where the numbers a contract refuses may begin: a bound, with numbers it then refuses and numbers it then takes. */
const BOUNDS: readonly (readonly [Operator, number, readonly number[], readonly number[]])[] = [
  ["==", 0, [0], [-1, 1]],
  ["<", 0, [-1], [0]],
  ["<=", 0, [-1, 0], [1]],
  [">", 1, [2], [1]],
  [">", 100, [101], [100]],
];

/** The tests for one number of a function, found by asking its contract. */
function testsOf({ problem }: NumberDomain, at: number): Test[] {
  const refuses = (value: number): boolean => problem([value]) !== undefined;
  return BOUNDS.filter(
    ([, , refused, taken]) => refused.every(refuses) && !taken.some(refuses),
  ).map(([operator, bound]) => test(at, number, operator, bound));
}

interface Contract {
  readonly takes: string;
  readonly parameters?: readonly string[];
  readonly domains?: readonly NumberDomain[];
  readonly fewest?: number;
}

const CONTRACTS = new Map<string, Contract>([
  ...Object.entries(NUMERIC_CONTRACTS),
  ...Object.entries(RANDOM_CONTRACTS),
  ...Object.entries(LIST_FUNCTION_CONTRACTS),
]);

type Found = Pick<Risk, "what" | "tests" | "safe"> & Partial<Pick<Risk, "applies">>;

/** Whether a set of known values holds only ones that `fits`; `false` where any value can come. */
const all = (values: ReturnType<Knowledge["valuesOf"]>, fits: (value: unknown) => boolean) =>
  values !== null && [...values].every(fits);
const atLeastZero = (value: unknown): boolean => typeof value === "number" && value >= 0;

/** Every risky place of a script, and which of the generated program's places each is. */
export class Risks {
  readonly list: Risk[] = [];
  /** The risk at each place of the generated table. */
  readonly at: (Risk | undefined)[];
  /** The place that gathers the choices of a question, where they are counted before the question opens. */
  readonly choices: (Risk | undefined)[];
  /** The instruction of each place, the tests of the risks after those of the table. */
  readonly placeInstruction: readonly number[];
  /** The risks of each instruction. A place that two instructions share is one risk. */
  readonly #of = new Map<number, Risk[]>();
  readonly #knowledge: Knowledge;
  readonly #first: number;

  constructor(
    plan: InstructionPlan,
    places: readonly ProgramPlace[],
    knowledge: Knowledge,
    flow: PlanControlFlow,
  ) {
    this.#knowledge = knowledge;
    this.at = Array.from({ length: places.length });
    this.choices = Array.from({ length: places.length });
    this.#first = places.length;
    const keyOf = (instruction: number, { so, eo }: PlanSourceLocation): string =>
      `${instruction} ${so} ${eo}`;
    const placeOf = new Map(
      places.map(({ instruction, span }, place) => [keyOf(instruction, span), place]),
    );
    const known = new Map<string, Risk>();
    const add = (instruction: number, span: PlanSourceLocation, found: Found): Risk | null => {
      const place = placeOf.get(keyOf(instruction, span));
      if (place === undefined || this.at[place] !== undefined) return null;
      const key = `${flow.fileOf(instruction)} ${span.so} ${span.eo}`;
      let risk = known.get(key);
      if (risk === undefined) {
        const shared = flow.functionOf(instruction) !== null;
        risk = { id: this.list.length, instruction, span, shared, applies: null, ...found };
        known.set(key, risk);
        this.list.push(risk);
      }
      this.#of.set(instruction, [...(this.#of.get(instruction) ?? []), risk]);
      return (this.at[place] = risk);
    };
    /** The instructions that gather the choices of a question, by the temporary they fill. */
    const gathers = new Map<number, { at: number; value: ExpressionPlan }>();
    plan.instructions.forEach((instruction, at) => {
      if (instruction.kind === "storeTemporary")
        gathers.set(instruction.temporaryId, { at, value: instruction.value });
    });
    plan.instructions.forEach((instruction, at) => {
      if (knowledge.reachable[at] === 0) return;
      // `tested`: `node` stands right under a tested path, or under a step on one, which goes on where nothing is there.
      const visit = (node: unknown, tested: boolean): void => {
        if (typeof node !== "object" || node === null) return;
        let isPath = false;
        if ("kind" in node && "span" in node) {
          // EVIDENCE: a validated plan's node with a kind is an expression or has a kind `#expression` leaves alone.
          const expression = node as ExpressionPlan;
          const goesOn = tested && mayFindNothing(expression);
          isPath = goesOn || expression.kind === "testedPath";
          const found = goesOn ? null : this.#expression(expression, at);
          // A dict takes a new key.
          const stores = "target" in instruction && node === instruction.target;
          if (found !== null)
            add(at, expression.span, stores ? { ...found, applies: Array.isArray } : found);
        }
        // (the steps before a key that waits are an instruction of their own)
        if (node === instruction && instruction.kind === "prepareReference")
          isPath = instruction.reached !== undefined;
        for (const [key, value] of Object.entries(node)) if (key !== "span") visit(value, isPath);
      };
      visit(instruction, false);
      if (instruction.kind === "wait" || instruction.kind === "startTimer") {
        const safe = this.#isTime(instruction.duration, at);
        const what = "a time below zero or an empty range";
        add(at, instruction.span, { what, tests: [...BELOW_ZERO, RANGE_EMPTY], safe });
      } else if (instruction.kind === "loopStart" && instruction.loopKind === "repeat") {
        const whole = (value: unknown): boolean => atLeastZero(value) && Number.isInteger(value);
        const safe = all(knowledge.valuesOf(instruction.expression, at), whole);
        // The count is checked at its own place, which an expression that is a risk itself keeps.
        for (const span of [instruction.expression.span, instruction.span]) {
          const what = "a count that is below zero or not whole";
          if (add(at, span, { what, tests: BELOW_ZERO, safe }) !== null) break;
        }
      } else if ("preparedUi" in instruction && instruction.preparedUi?.kind === "choice") {
        const gathered = gathers.get(instruction.preparedUi.optionsTemporary);
        if (gathered?.value.kind !== "list") return;
        const { elements, span } = gathered.value;
        const safe = elements.some(({ kind }) => kind === "literal" || kind === "template");
        const risk = add(at, instruction.span, {
          what: "no choice left to offer",
          tests: [
            (options) => [options.reduce<number>((n, each) => n + (sizeOf(each) ?? 1), 0), "<=", 0],
          ],
          safe,
        });
        const place = placeOf.get(keyOf(gathered.at, span));
        if (risk !== null && place !== undefined) this.choices[place] = risk;
      }
    });
    this.placeInstruction = [
      ...places.map(({ instruction }) => instruction),
      ...this.list.flatMap(({ instruction }) => Array.from({ length: TESTS }, () => instruction)),
    ];
  }

  /** Which risk of `instruction` a failure from offset `start` to `end` is: the smallest that holds it. */
  brokenBy(instruction: number, start: number, end: number): Risk | undefined {
    return (this.#of.get(instruction) ?? [])
      .filter(({ span }) => span.so <= start && end <= span.eo)
      .sort((a, b) => a.span.eo - a.span.so - (b.span.eo - b.span.so))[0];
  }

  /** Whether a value can break `instruction` in the way `what` says. */
  canBe(instruction: number, what: string): boolean {
    return this.#of.get(instruction)?.some((risk) => risk.what === what) === true;
  }

  /** The place that test `n` of `risk` has among the script's comparisons. */
  placeOf({ id }: Risk, n: number): number {
    return this.#first + TESTS * id + n;
  }

  /** Whether `place` is a test of a risk and no comparison of the script. */
  isTest(place: number): boolean {
    return place >= this.#first;
  }

  /** What can break `expression`, if a value can. */
  #expression(expression: ExpressionPlan, at: number): Found | null {
    const known = this.#knowledge;
    switch (expression.kind) {
      case "binary": {
        if (expression.operator !== "/" && expression.operator !== "%") return null;
        const safe = all(known.valuesOf(expression.right, at), (value) => value !== 0);
        return { what: "a division by zero", tests: [test(1, number, "==", 0)], safe };
      }
      case "index": {
        const { object, index } = expression;
        const least = known.fewest(object, at);
        const safe = all(known.valuesOf(index, at), (value) =>
          typeof value === "string"
            ? known.hasKey(object, at, value)
            : atLeastZero(value) && Number.isInteger(value) && Number(value) < least,
        );
        return { what: "an index or a key that is not there", tests: OUTSIDE, safe };
      }
      case "property": {
        const { object, name } = expression;
        if (!Object.entries(LIST_PROPERTIES).some(([each, it]) => each === name && "empty" in it))
          return null;
        return { what: "an empty list", tests: EMPTY, safe: known.fewest(object, at) > 0 };
      }
      case "call":
        return this.#call(expression, at);
      default:
        return null;
    }
  }

  #call({ callee, arguments: given }: CallExpressionPlan, at: number): Found | null {
    const known = this.#knowledge;
    if (callee.kind === "property")
      return this.#method(
        callee.name,
        given.map(({ value }) => value),
        at,
      );
    if (callee.kind !== "identifier") return null;
    const { name } = callee;
    const [first] = given;
    if (first === undefined) return null;
    if (name === "toNumber" || name === "toInteger") {
      if (given.some((each) => each.kind === "named" && each.name === "default")) return null;
      const safe = all(known.valuesOf(first.value, at), (value) => typeof value === "number");
      return { what: "a text that is no number", tests: [], safe };
    }
    if (name === "randomInteger") {
      return { what: "an empty range", tests: EMPTY, safe: this.#isRange(first.value, at) };
    }
    if (name === "randomWeighted")
      return { what: "weights below zero or all zero", tests: [], safe: false };
    const contract = CONTRACTS.get(name);
    if (contract === undefined) return null;
    const { parameters = [], domains = [], fewest = 0 } = contract;
    const place = (parameter: string): number =>
      given.findIndex((each, index) =>
        each.kind === "named" ? each.name === parameter : parameters[index] === parameter,
      );
    const read = domains.filter(({ reads }) => reads.every((each) => place(each) >= 0));
    // `min` and `max` also take their values one by one.
    const counted =
      fewest > 0 && given.filter(({ kind }) => kind === "positional").length === parameters.length;
    if (read.length === 0 && !counted) return null;
    const tests = read.flatMap((domain) =>
      domain.reads.length === 1 ? testsOf(domain, place(domain.reads[0]!)) : [],
    );
    const safe =
      (!counted || known.fewest(first.value, at) >= fewest) &&
      read.every(({ reads, problem }) =>
        this.#fits(
          reads.map((each) => given[place(each)]!.value),
          at,
          (numbers) => problem(numbers) === undefined,
        ),
      );
    return {
      what: counted ? "too few values" : `a number that ${name}() does not take`,
      tests: [...(counted ? [test(0, sizeOf, "<", fewest)] : []), ...tests].slice(0, TESTS),
      safe,
    };
  }

  /** A method of a list, a dict or a text that refuses some values, by its contract. */
  #method(name: string, given: readonly ExpressionPlan[], at: number): Found | null {
    if (name === "substring") {
      const [start] = given;
      const safe = given.length === 1 && start?.kind === "literal" && start.value === 0;
      return { what: "a position outside the text", tests: [INSIDE], safe, applies: isText };
    }
    // A list without the value only warns.
    if (name === "remove")
      return { what: "a key that is not there", tests: [], safe: false, applies: isDict };
    if (isListMethod(name)) {
      const { result, parameters }: { result: string; parameters: readonly { kind: string }[] } =
        LIST_METHODS[name];
      const kind = parameters[0]?.kind;
      if (kind === undefined && result === "element")
        return { what: "an empty list", tests: EMPTY, safe: false, applies: isElements };
      if (name === "removeAt")
        return { what: "an index that is not there", tests: OUTSIDE, safe: false };
      if (kind === "count") {
        const safe = all(this.#knowledge.valuesOf(given[0]!, at), atLeastZero);
        const tests = [test(1, number, "<", 0)];
        return { what: "a count below zero", tests, safe, applies: isElements };
      }
    }
    if (!isTextMethod(name)) return null;
    const method: TextMethod = TEXT_METHODS[name];
    const domains = method.domains.flatMap(({ reads: [read, ...more], problem }) =>
      typeof read === "number" && more.length === 0 && given[read] !== undefined
        ? [{ read, problem }]
        : [],
    );
    if (domains.length === 0) return null;
    const safe = domains.every(({ read, problem }) =>
      all(
        this.#knowledge.valuesOf(given[read]!, at),
        (value) =>
          (typeof value === "string" || typeof value === "number") &&
          problem([value], method) === undefined,
      ),
    );
    const tests = domains
      .filter(({ read }) => method.parameters[read]!.kind === "count")
      .map(({ read }) => test(read + 1, number, "<", 0));
    return { what: `a value that ${name}() does not take`, tests, safe, applies: isText };
  }

  /** Whether every combination of numbers that `expressions` can give together `fits`; `false` where one is not known. */
  #fits(
    expressions: readonly ExpressionPlan[],
    at: number,
    fits: (numbers: readonly number[]) => boolean,
  ): boolean {
    let rows: number[][] = [[]];
    for (const expression of expressions) {
      const values = this.#knowledge.valuesOf(expression, at);
      if (values === null || values.size * rows.length > 1_000) return false;
      const numbers = [...values].filter((value) => typeof value === "number");
      if (numbers.length < values.size) return false;
      rows = rows.flatMap((row) => numbers.map((value) => [...row, value]));
    }
    return rows.every(fits);
  }

  /** Whether `expression` is a range of whole numbers from `least` on that holds one. */
  #isRange(expression: ExpressionPlan, at: number, least = -Infinity): boolean {
    if (expression.kind !== "range") return false;
    const { start, end, inclusive } = expression;
    return this.#fits(
      [start, end],
      at,
      ([from, to]) =>
        Number.isInteger(from) &&
        Number.isInteger(to) &&
        from! >= least &&
        to! - from! >= (inclusive ? 0 : 1),
    );
  }

  #isTime(duration: ExpressionPlan, at: number): boolean {
    switch (duration.kind) {
      case "duration":
      case "calendarDuration":
        return true;
      case "group":
        return this.#isTime(duration.expression, at);
      case "unit":
        return this.#isTime(duration.operand, at);
      case "range":
        return this.#isRange(duration, at, 0);
      default:
        return all(this.#knowledge.valuesOf(duration, at), atLeastZero);
    }
  }
}
