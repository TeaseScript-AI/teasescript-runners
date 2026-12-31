import assert from "node:assert/strict";

import { writeJson } from "../../src/compiler/javascript/json.js";
import type { GeneratedProgram } from "../../src/compiler/javascript/model.js";
import { loweredOperand, operandLabel, planLabel } from "../../src/operand-labels.js";
import type { ExpressionPlan, InstructionPlan, PlanSourceLocation } from "../../src/plan/model.js";
import {
  ACTIVATION,
  recordedConstant,
  type RecordedConstant,
  type RecordedValue,
  Token,
} from "./recording-runtime.js";
import { sayStagesSelectively } from "../../src/plan/say-staging.js";
import { placesOf } from "../helpers/plan-facts.js";

type Kind = ExpressionPlan["kind"];

/** An operand as an entry's constant describes it (`expressions.ts`). */
type OperandFacts = {
  readonly place: number;
  readonly label: string | null;
  readonly name: string | null;
  readonly literal: boolean;
};

export interface ExpectedCall {
  readonly entry: string;
  readonly constant: RecordedConstant;
  readonly place: number;
  readonly values: readonly RecordedValue[];
}

/** What a kind's expectation reads and adds to: the calls so far, and the facts and values of its operands. */
class Expected {
  public readonly calls: ExpectedCall[] = [];
  /** The instruction whose calls are being stated. */
  public index = 0;
  /** The top-level variables whose `let` has run, which a name then reads from the activation record. */
  public readonly declared = new Set<string>();
  readonly #plan: InstructionPlan;
  readonly #program: GeneratedProgram;

  public constructor(plan: InstructionPlan, program: GeneratedProgram) {
    this.#plan = plan;
    this.#program = program;
  }

  /** The place the table registers for `span` in instruction `at`, or -1. */
  public placeOf(span: PlanSourceLocation, at = this.index): number {
    return placesOf(this.#program.table).findIndex(
      (place) => place.instruction === at && writeJson(place.span) === writeJson(span),
    );
  }

  /** The value generated code has for `expression`, after the calls its kind's row makes. */
  public value(expression: ExpressionPlan): RecordedValue {
    // EVIDENCE: `EXPECTATIONS` maps each kind to the expectation of that kind, so this one takes `expression`.
    const expect = EXPECTATIONS[expression.kind] as Expectation<Kind> | null;
    if (expect === null) throw new Error(`The family holds no ${expression.kind}.`);
    const value = expect(this, expression, this.placeOf(expression.span));
    // (a literal cell's check, on its value just made)
    if (expression.cellCheck !== undefined)
      this.call(
        "typeCheck",
        recordedConstant(expression.cellCheck),
        this.placeOf(expression.span),
        [value],
      );
    return value;
  }

  public call(
    entry: string,
    constant: RecordedConstant,
    place: number,
    values: readonly RecordedValue[],
  ): Token {
    this.calls.push({ entry, constant, place, values });
    return new Token(this.calls.length - 1);
  }

  // Each entry's message names an operand by its own rule (`operators.ts`, `access.ts`, `speakers.ts`).
  public facts(
    expression: ExpressionPlan,
    label: string | null = operandLabel(expression, this.#plan),
  ): OperandFacts {
    return {
      place: this.placeOf(expression.span),
      label,
      name: planLabel(expression, this.#plan),
      literal: this.lowered(expression).kind === "literal",
    };
  }

  /** An operand named by `planLabel`. */
  public path(expression: ExpressionPlan): OperandFacts {
    return this.facts(expression, planLabel(expression, this.#plan));
  }

  /** A list index named as written. */
  public writtenIndex(expression: ExpressionPlan): OperandFacts {
    const lowered = this.lowered(expression);
    return this.facts(
      expression,
      lowered.kind !== "literal"
        ? planLabel(lowered, this.#plan)
        : typeof lowered.value === "number"
          ? String(lowered.value)
          : null,
    );
  }

  /** A condition's operand (`not`): no label for a literal, else its `planLabel`. */
  public condition(expression: ExpressionPlan): OperandFacts {
    const label =
      this.lowered(expression).kind === "literal" ? null : planLabel(expression, this.#plan);
    return { ...this.facts(expression), label };
  }

  public lowered(expression: ExpressionPlan): ExpressionPlan {
    return loweredOperand(this.#plan, expression);
  }

  /** A collection's child, or a stored value, as today's copy rule takes it. */
  public adopted(element: ExpressionPlan, value: RecordedValue): RecordedValue {
    return value instanceof Token && !["list", "object", "set", "dict"].includes(element.kind)
      ? this.call("copy", null, -1, [value])
      : value;
  }
}

/** One kind's row: the calls generated code makes for `expression` at place `P`, and the value it then has. */
type Expectation<K extends Kind> = (
  expected: Expected,
  expression: Extract<ExpressionPlan, { readonly kind: K }>,
  P: number,
) => RecordedValue;

/** The calls of each kind the family holds, by its entry's contract; `null` for a kind it holds none of. */
const EXPECTATIONS: { readonly [K in Kind]: Expectation<K> | null } = {
  literal: (_x, expression) => expression.value,
  regex: (x, expression, P) =>
    x.call("regex", { source: expression.source, flags: expression.flags }, P, []),
  duration: (x, expression, P) =>
    x.call("duration", { milliseconds: expression.milliseconds }, P, []),
  calendarDuration: (x, { months, days, milliseconds }, P) =>
    x.call("calendarDuration", { months, days, milliseconds }, P, []),
  // A top-level variable whose `let` has run is read from the activation record; any other name is a global.
  identifier: (x, { name }, P) =>
    x.declared.has(name) ? x.call("get", name, -1, []) : x.call("global", { name }, P, []),
  debugMode: null,
  lastVersion: null,
  playerProfileField: (x, { name }, P) => x.call("playerProfileField", { name }, P, []),
  list: (x, expression, P) =>
    x.call(expression.kind, null, P, [
      expression.elements.map((element) => x.adopted(element, x.value(element))),
    ]),
  set: (x, expression, P) =>
    x.call(expression.kind, null, P, [
      expression.elements.map((element) => x.adopted(element, x.value(element))),
    ]),
  object: (x, expression, P) =>
    x.call("object", { names: expression.properties.map(({ name }) => name) }, P, [
      expression.properties.map((property) => x.adopted(property.value, x.value(property.value))),
    ]),
  dict: (x, expression, P) => {
    const parts: RecordedValue[] = [];
    for (const entry of expression.entries) {
      const key = x.value(entry.key);
      parts.push(x.call("dictKey", { key: x.path(entry.key) }, x.placeOf(entry.key.span), [key]));
      parts.push(x.adopted(entry.value, x.value(entry.value)));
    }
    return x.call("dict", null, P, [parts]);
  },
  group: null,
  template: (x, expression, P) => {
    let at = 0;
    const { parts } = expression;
    const following = (): string => {
      let written = "";
      while (at < parts.length && parts[at]!.kind === "text") {
        const part = parts[at++]!;
        if (part.kind === "text") written += part.value;
      }
      return written;
    };
    let text: RecordedValue = following();
    while (at < parts.length) {
      const part = parts[at++]!;
      if (part.kind !== "expression") continue;
      const shown = x.value(part.expression);
      const constant = { part: x.path(part.expression), next: following(), template: P };
      text = x.call("textPart", constant, x.placeOf(part.expression.span), [text, shown]);
    }
    return text;
  },
  property: (x, expression, P) => {
    const object = x.value(expression.object);
    const constant = { name: expression.name, object: x.path(expression.object) };
    return x.call("property", constant, P, [object]);
  },
  index: (x, expression, P) => {
    const constant = { object: x.path(expression.object), index: x.writtenIndex(expression.index) };
    const object = x.value(expression.object);
    x.call("receiver", constant, P, [object]);
    const at = x.value(expression.index);
    return x.call("index", constant, P, [object, at]);
  },
  call: null,
  unary: (x, expression, P) => {
    const operand = x.value(expression.operand);
    const named =
      expression.operator === "not" ? x.condition(expression.operand) : x.facts(expression.operand);
    return x.call("unary", { operator: expression.operator, operand: named }, P, [operand]);
  },
  unit: (x, expression, P) => {
    const amount = x.value(expression.operand);
    const constant = {
      calendar: expression.calendar,
      unit: expression.unit,
      amount: x.facts(expression.operand),
    };
    return x.call("unit", constant, P, [amount]);
  },
  angleUnit: (x, expression, P) => {
    const amount = x.value(expression.operand);
    return x.call("angle", { unit: expression.unit, amount: x.facts(expression.operand) }, P, [
      amount,
    ]);
  },
  binary: (x, expression, P) => {
    const left = x.value(expression.left);
    const right = x.value(expression.right);
    const constant = {
      operator: expression.operator,
      left: x.facts(expression.left),
      right: x.facts(expression.right),
    };
    return x.call("binary", constant, P, [left, right]);
  },
  range: (x, expression, P) => {
    const constant = {
      inclusive: expression.inclusive,
      start: x.facts(expression.start),
      end: x.facts(expression.end),
    };
    const start = x.call("rangeStart", constant, x.placeOf(expression.start.span), [
      x.value(expression.start),
    ]);
    const end = x.value(expression.end);
    return x.call("range", constant, P, [start, end]);
  },
  temporary: null,
  preparedReference: null,
  storageLoad: null,
  tagQuery: null,
  typeTest: (x, expression, P) => {
    const tested = x.value(expression.value);
    // A plan's type is JSON data, which the pool carries as it is.
    const type = recordedConstant(expression.type);
    return x.call("typeTest", { type, negated: expression.negated }, P, [tested]);
  },
  testedPath: null,
};

/**
 * The calls generated code should make for `main.tease`'s root region, instruction by instruction until its `exit`:
 * each entry's call as its contract states it (`src/runtime/entries/`), in today's evaluation order: a template's
 * running text, today's copy rule, a range's start checked first, a property's object place. A `let` is its declaration check, then as an
 * assignment: its value, its type check at the value's place, and the activation record's `set`, of a copy unless
 * nothing else holds the value. A read of a top-level variable is the record's `get`. Places are found in the program's
 * table by span, so a place the generator did not register for its span is a mismatch.
 */
export function expectedCalls(plan: InstructionPlan, program: GeneratedProgram): ExpectedCall[] {
  const expected = new Expected(plan, program);
  const { calls } = expected;
  for (let index = plan.files[0]!.startInstruction; ; index += 1) {
    const instruction = plan.instructions[index]!;
    expected.index = index;
    switch (instruction.kind) {
      case "say": {
        const at = calls.length;
        calls.push({
          entry: "say",
          constant: {
            selective: sayStagesSelectively(instruction),
            pacing: "instant",
            skipPolicy: instruction.skipPolicy,
            literal: instruction.value.kind === "literal",
            text: expected.placeOf(instruction.value.span),
            speaker: instruction.speaker,
            prepared: false,
            presentation: false,
            preparedText: false,
          },
          place: expected.placeOf(instruction.span),
          values: [],
        });
        const text = expected.value(instruction.value);
        calls[at] = { ...calls[at]!, values: [text] };
        break;
      }
      case "declareBinding":
      case "assign": {
        const name =
          instruction.kind === "declareBinding"
            ? instruction.name
            : instruction.target.kind === "identifier"
              ? instruction.target.name
              : assert.fail("an assignment to a property or an index");
        // A `let` first checks that no binding of its name is visible (today's `TSR001`), at the declaration.
        if (instruction.kind === "declareBinding")
          expected.call("declare", { name }, expected.placeOf(instruction.span), []);
        const { value: written, typeCheck } = instruction;
        // A `+=` of the variable's own name, unchecked or a list's, is offered to `appendField`; the recording runtime's
        // token reads as `true`, so no join, check or store follows.
        if (
          instruction.kind === "assign" &&
          written.kind === "binary" &&
          written.operator === "+" &&
          written.left.kind === "identifier" &&
          written.left.name === name &&
          (typeCheck === undefined || typeCheck.type.kind === "list")
        ) {
          const left = expected.value(written.left);
          const right = expected.value(written.right);
          expected.call(
            "appendField",
            { typeCheck: typeCheck === undefined ? null : recordedConstant(typeCheck), name },
            expected.placeOf(written.span),
            [ACTIVATION, left, right],
          );
          break;
        }
        const value = expected.value(written);
        if (instruction.typeCheck !== undefined)
          expected.call(
            "typeCheck",
            recordedConstant(instruction.typeCheck),
            expected.placeOf(instruction.value.span),
            [value],
          );
        expected.call("set", name, -1, [expected.adopted(instruction.value, value)]);
        expected.declared.add(name);
        break;
      }
      case "exit":
        calls.push({
          entry: "exit",
          constant: null,
          place: expected.placeOf(instruction.span),
          values: [],
        });
        return calls;
      default:
        assert.fail(`The family holds no ${instruction.kind} instruction.`);
    }
  }
}
