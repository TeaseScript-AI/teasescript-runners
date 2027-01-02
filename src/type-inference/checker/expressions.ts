/** Reads expressions into steps, in the order of evaluation. */
import type { CallExpression, Expression, InteractionExpression } from "../../ast.js";
import { compileChild, type CompileTask } from "../../compile-continuation.js";
import {
  askOperands,
  sayOperands,
  showButtonOptions,
  tagQueryOperands,
  unwrap,
} from "../../expression-children.js";
import type { SourceSpan } from "../../source.js";
import { functionRow, loaded, methodRow, propertyRow } from "./built-ins.js";
import { Allowed } from "./allowed.js";
import { logicOf, nothingTest } from "./conditions.js";
import { row, type Row } from "./forms.js";
import type { Body, Scalar, Step } from "./graph.js";
import { isInterrupt } from "./interrupts.js";
import { type Kinds, type KindTable, NUMBERS, OPEN, type Shape } from "./kinds.js";
import { lookUp, type Scope } from "./making.js";
import type { Reader } from "./reader.js";

const number = Allowed.only(...NUMBERS, ...OPEN);

export class Expressions {
  readonly #reader: Reader;
  /** The names of the speakers, which a line declares and no variable holds. */
  readonly speakers = new Set<string>();

  constructor(reader: Reader) {
    this.#reader = reader;
  }

  *all(expressions: readonly Expression[], scope: Scope): CompileTask<Step[]> {
    const steps: Step[] = [];
    for (const each of expressions) steps.push(yield* compileChild(this.give(each, scope)));
    return steps;
  }

  /** The step that gives the value of an expression. */
  *give(whole: Expression, scope: Scope): CompileTask<Step> {
    const { making, conditions, interrupts } = this.#reader;
    const node = unwrap(whole);
    const { span } = node;
    const logic = logicOf(node);
    if (logic !== null) return yield* compileChild(conditions.logic(logic, scope));
    if (isInterrupt(node)) return yield* compileChild(interrupts.give(node, scope));
    switch (node.kind) {
      case "booleanLiteral":
      case "nullLiteral":
      case "numberLiteral":
        return making.add("literal", span, { value: node.value });
      case "stringLiteral":
        return yield* compileChild(this.#text(node, scope));
      case "listLiteral":
      case "setLiteral": {
        const cells = yield* compileChild(this.all(node.elements, scope));
        const shape = node.kind === "listLiteral" ? "list" : "set";
        return this.#list(shape, cells, null, node.elements, span);
      }
      case "dictLiteral": {
        const [keys, cells]: [Step[], Step[]] = [[], []];
        for (const { key, value } of node.entries) {
          keys.push(yield* compileChild(this.give(key, scope)));
          cells.push(yield* compileChild(this.give(value, scope)));
        }
        const nodes = node.entries.map(({ value }) => value);
        return this.#list("dict", cells, keys, nodes, span);
      }
      case "objectLiteral": {
        const values = node.properties.map(({ value }) => value);
        return making.valueOf(span, "object", yield* compileChild(this.all(values, scope)));
      }
      case "durationLiteral":
        return making.valueOf(span, node.calendar ? "calendarDuration" : "duration");
      case "unitExpression": {
        const side = node.calendar ? "calendarDuration" : "duration";
        const own = row(side, { needs: [number], gives: (_, table) => table.of(side) });
        return making.known(span, own, [yield* compileChild(this.give(node.operand, scope))]);
      }
      case "angleExpression": {
        const own = row("angle", { needs: [number], gives: (_, table) => table.of("angle") });
        return making.known(span, own, [yield* compileChild(this.give(node.operand, scope))]);
      }
      case "regexLiteral":
        return making.valueOf(span, "regex");
      case "identifier":
        return this.#name(node.name, span, scope);
      case "indexExpression": {
        const of = yield* compileChild(this.give(node.object, scope));
        const index = yield* compileChild(this.give(node.index, scope));
        const by = { kind: "index", index } as const;
        return making.add("part", span, { of, by, other: null, isTested: false });
      }
      case "propertyAccessExpression": {
        const field = this.#reader.objects.fieldOf(node, scope);
        if (field === "absent")
          return yield* compileChild(this.#reader.objects.absent(node, scope));
        if (field !== null) return making.add("read", span, { variable: field });
        const of = yield* compileChild(this.give(node.object, scope));
        const { name } = node.property;
        if (name !== "first" && name !== "last") return making.known(span, propertyRow(name), [of]);
        const by = { kind: "place", name } as const;
        return making.add("part", span, { of, by, other: null, isTested: false });
      }
      case "callExpression":
        return yield* compileChild(this.#call(node, scope));
      case "unaryExpression": {
        const right = yield* compileChild(this.give(node.operand, scope));
        const left = making.add("literal", span, { value: 0 });
        const operator = node.operator === "-" ? "-" : "+";
        return making.add("sum", span, { operator, left, right });
      }
      case "binaryExpression":
        return yield* compileChild(this.#binary(node, scope));
      case "rangeExpression": {
        const left = yield* compileChild(this.give(node.start, scope));
        const right = yield* compileChild(this.give(node.end, scope));
        return making.add("range", span, { left, right });
      }
      case "typeTestExpression":
        return (yield* compileChild(conditions.plain(node, scope))).value;
      case "interactionExpression":
        return yield* compileChild(this.#ask(node, scope));
      case "sayExpression": {
        const given = yield* compileChild(this.all(sayOperands(node), scope));
        const value = given[sayOperands(node).indexOf(node.value)]!;
        making.out(node.value, value);
        making.add("say", span, { value, isInstant: node.pacing === "instant" });
        return making.valueOf(span, "messageHandle");
      }
      case "showButtonExpression": {
        const label = yield* compileChild(this.give(node.label, scope));
        making.out(node.label, label);
        const options = showButtonOptions(node).map(({ value }) => value);
        yield* compileChild(this.all(options, scope));
        this.pause(span);
        return making.valueOf(span, "duration");
      }
      case "showPopupExpression":
      case "importTextExpression": {
        const values = node.arguments.map(({ value }) => value);
        const inputs = yield* compileChild(this.all(values, scope));
        inputs.forEach((input, index) => making.out(values[index]!, input));
        this.pause(span);
        if (node.kind === "showPopupExpression") return making.valueOf(span, "duration");
        const gives: Row["gives"] = (_, table) => table.of("string", "null");
        return making.known(span, row("importText", { gives }), []);
      }
      case "loadExpression": {
        const key = yield* compileChild(this.give(node.key, scope));
        if (node.defaultValue === null) return making.known(span, loaded, [key]);
        const other = yield* compileChild(this.give(node.defaultValue, scope));
        return making.known(span, loaded, [key, other]);
      }
      case "tagQueryExpression": {
        const inputs = yield* compileChild(this.all(tagQueryOperands(node), scope));
        const side = node.catalog === "images" ? "string" : "script";
        const gives: Row["gives"] = (_, table) =>
          node.select === "list" ? table.of(side).in("list") : table.of("unknown");
        return making.known(span, row("a tag query", { gives }), inputs);
      }
      case "showCameraExpression":
        return making.valueOf(span, "camera");
      case "parenthesizedExpression":
        throw new TypeError("An unwrapped expression has no parentheses.");
    }
  }
  /** The script waits here for the player. */
  pause(span: SourceSpan): void {
    this.#reader.making.add("wait", span, { length: null, isNothing: false });
  }
  #name(name: string, span: SourceSpan, scope: Scope): Step {
    const { making } = this.#reader;
    const own = lookUp(name, scope) ?? this.#reader.projects.ofHost(name);
    if (own?.kind === "variable") return making.add("read", span, { variable: own });
    if (this.speakers.has(name)) return making.valueOf(span, "speaker");
    return making.valueOf(span, name === "pi" ? "fraction" : "unknown");
  }
  *#text(node: Extract<Expression, { kind: "stringLiteral" }>, scope: Scope): CompileTask<Step> {
    const { making } = this.#reader;
    const parts: (string | Step)[] = [];
    const shown: Step[] = [];
    for (const part of node.parts) {
      if (part.kind === "stringText") {
        parts.push(part.value);
        continue;
      }
      const own = yield* compileChild(this.give(part.expression, scope));
      making.out(part.expression, own);
      parts.push(own);
      shown.push(own);
    }
    const written = parts.filter((each) => typeof each === "string");
    return shown.length === 0
      ? making.add("literal", node.span, { value: written.join("") })
      : making.add("text", node.span, { parts, shown });
  }
  #list(
    shape: Shape,
    cells: readonly Step[],
    keys: readonly Step[] | null,
    nodes: readonly Expression[],
    span: SourceSpan,
  ): Step {
    const own = { shape, cells, keys, nodes: nodes.map(unwrap), goesInto: null };
    return this.#reader.making.add("list", span, own);
  }
  *#binary(
    node: Extract<Expression, { kind: "binaryExpression" }>,
    scope: Scope,
  ): CompileTask<Step> {
    const { making, conditions } = this.#reader;
    const { operator, span } = node;
    switch (operator) {
      case "==":
      case "!=":
        return (yield* compileChild(conditions.plain(node, scope))).value;
      case "otherwise": {
        const of = yield* compileChild(this.give(node.left, scope));
        const test = nothingTest(of, making.table);
        const found: { other: Step | null } = { other: null };
        const right = this.give(node.right, scope);
        const way = yield* making.wayOf(
          (function* () {
            found.other = yield* compileChild(right);
          })(),
        );
        const other = found.other ?? making.refuse("an `otherwise` that stands too deep", span);
        const step = making.add("either", span, { of, other });
        making.turn({ kind: "either", step, test, node: unwrap(node.right), way });
        return step;
      }
      case "+":
      case "-":
      case "*":
      case "/":
      case "%": {
        const left = yield* compileChild(this.give(node.left, scope));
        const right = yield* compileChild(this.give(node.right, scope));
        return making.add("sum", span, { operator, left, right });
      }
      case "<":
      case "<=":
      case ">":
      case ">=": {
        const left = yield* compileChild(this.give(node.left, scope));
        const right = yield* compileChild(this.give(node.right, scope));
        return making.add("compare", span, { operator, left, right });
      }
      case "and":
      case "or":
        throw new TypeError("An `and` or an `or` is read as a condition.");
    }
  }

  *#ask(node: InteractionExpression, scope: Scope): CompileTask<Step> {
    const { making } = this.#reader;
    const operands = askOperands(node);
    const given = new Map<Expression, Step>();
    for (const each of operands) given.set(each, yield* compileChild(this.give(each, scope)));
    const { question, options, interactionKind, span } = node;
    for (const each of [question, ...options.map(({ expression }) => expression)])
      if (each !== null) making.out(each, given.get(each)!);
    const inputs = options.map(({ expression }) => given.get(expression)!);
    return making.add("ask", span, {
      question: question === null ? null : given.get(question)!,
      inputs,
      row: askRow(node),
      values: interactionKind === "boolean" ? [true, false] : answersOf(node, inputs),
    });
  }

  *#call(node: CallExpression, scope: Scope): CompileTask<Step> {
    const { making } = this.#reader;
    const { span } = node;
    const callee = unwrap(node.callee);
    const values = node.arguments.map(({ value }) => value);
    if (callee.kind === "identifier") {
      const own = lookUp(callee.name, scope);
      const inputs = yield* compileChild(this.all(values, scope));
      if (own !== undefined && own.kind !== "variable") return this.#callOf(own, node, inputs);
      const known = own === undefined ? functionRow(callee.name, node.arguments) : null;
      // (what goes to the host, a library or JSON leaves the script)
      if (known === null || callee.name === "toJson")
        inputs.forEach((input, index) => making.out(values[index]!, input));
      if (known === null) return this.#unknownCall(callee.name, span, inputs);
      if (known.waits) this.pause(span);
      return making.known(span, known, inputs);
    }
    if (callee.kind !== "propertyAccessExpression")
      return making.refuse("a call of a value", span, yield* compileChild(this.all(values, scope)));
    const of = yield* compileChild(this.give(callee.object, scope));
    const { name } = callee.property;
    const isHandle = node.arguments.length === 0 && of.kind === "read";
    if (isHandle && (name === "stop" || name === "remove")) {
      this.#reader.interrupts.gone(of, [], span);
      return of;
    }
    const inputs = yield* compileChild(this.all(values, scope));
    const [first] = inputs;
    if (first !== undefined && ((name === "add" && inputs.length === 1) || name === "addAll"))
      return this.put(of, name, first, null, node);
    if (name === "random") {
      const by = { kind: "place", name } as const;
      return making.add("part", span, { of, by, other: null, isTested: false });
    }
    if (name === "get") return this.#get(of, node, inputs);
    const known = methodRow(name, node.arguments);
    if (known === null) return making.refuse(`\`.${name}()\``, span, [of, ...inputs]);
    return making.known(span, known, [of, ...inputs]);
  }
  #callOf(callee: Body, node: CallExpression, given: readonly Step[]): Step {
    const args: (Step | undefined)[] = [];
    const nodes: (typeof node.arguments)[number][] = [];
    for (const [index, each] of node.arguments.entries()) {
      const at =
        each.kind === "namedArgument"
          ? callee.parameters.findIndex((other) => other.node.name.name === each.name.name)
          : index;
      if (at < 0) continue;
      args[at] = given[index]!;
      nodes[at] = each;
    }
    return this.#reader.making.add("call", node.span, { callee, args, nodes, node });
  }
  /** A function of the host gives a value from outside; any other name is a built-in without a row. */
  #unknownCall(name: string, span: SourceSpan, inputs: readonly Step[]): Step {
    const { making, hostNames } = this.#reader;
    if (!hostNames.has(name)) return making.refuse(`\`${name}()\``, span, inputs);
    return making.valueOf(span, "outside", inputs);
  }
  #get(of: Step, node: CallExpression, inputs: readonly Step[]): Step {
    const { making } = this.#reader;
    const at = node.arguments.findIndex(({ kind }) => kind === "namedArgument");
    const index = inputs[at === 0 ? 1 : 0];
    if (index === undefined) return making.refuse("`.get()` without a key", node.span, [of]);
    const other = { value: inputs[at] ?? null };
    const by = { kind: "index", index } as const;
    return making.add("part", node.span, { of, by, other, isTested: false });
  }
  /** Something goes into a collection: which variable holds it, and how deep. */
  put(
    into: Step,
    how: "index" | "add" | "addAll",
    value: Step,
    index: Step | null,
    node: Extract<Step, { kind: "put" }>["node"],
  ): Step {
    let root = into;
    let depth = 1;
    for (; root.kind === "part"; root = root.of) depth += 1;
    const variable = root.kind === "read" ? root.variable : null;
    const own = { into, how, value, index, depth, node, variable };
    return this.#reader.making.add("put", node.span, own);
  }
}

/** The answers that a choice can give, where the text names each of them. */
function answersOf(
  { interactionKind, options }: InteractionExpression,
  inputs: readonly Step[],
): readonly Scalar[] | null {
  if (interactionKind !== "choice") return null;
  const all = options.map(({ value }, index) => {
    if (value !== null) return value.kind === "identifier" ? value.name : value.value;
    const input = inputs[index]!;
    return input.kind === "literal" && typeof input.value === "string" ? input.value : undefined;
  });
  const known = all.filter((each) => each !== undefined);
  return known.length < all.length ? null : [...new Set(known)];
}
function askRow(node: InteractionExpression): Row {
  const name = `ask${node.interactionKind[0]!.toUpperCase()}${node.interactionKind.slice(1)}`;
  const choice: Row["gives"] = (inputs, table) =>
    node.options.reduce(
      (all, { value }, index) => all.or(optionKind(value, inputs[index]!, table)),
      table.none,
    );
  const gives = ((): Row["gives"] => {
    switch (node.interactionKind) {
      case "text":
      case "password":
        return (_, table) => table.of("string");
      case "integer":
        return (_, table) => table.of("integer");
      case "number":
        return (_, table) => table.of("calculated");
      case "boolean":
        return (_, table) => table.of("boolean");
      case "date":
      case "time":
      case "datetime": {
        const side = node.interactionKind;
        return (_, table) => table.of(side);
      }
      case "choice":
        return choice;
      case "choices":
        return (inputs, table) => choice(inputs, table).in("list");
      case "form":
        return (_, table) => table.of("object");
    }
  })();
  return row(name, { gives });
}
/** What one option of a choice gives: its own value, or the text or the item that stands there. */
function optionKind(
  value: InteractionExpression["options"][number]["value"],
  input: Kinds,
  table: KindTable,
): Kinds {
  switch (value?.kind) {
    case "identifier":
      return table.of("string");
    case "numberLiteral":
      return table.of(Number.isInteger(value.value) ? "integer" : "fraction");
    case "booleanLiteral":
      return table.of("boolean");
    case undefined:
      break;
  }
  if (input.hasShape("dict")) return table.of("string");
  if (input.collections.length > 0)
    return input.items.isEmpty || input.items.has("object") ? table.of("unknown") : input.items;
  return table.of(input.isOpen ? "unknown" : "string");
}
