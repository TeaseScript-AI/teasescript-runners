import type { BodyChecks, CheckerPlan, PlannedCheck } from "../backend.js";
import type { InstructionPlan, PlanSourceLocation } from "../../plan/model.js";
import type { Expression } from "../../ast.js";
import { unwrap } from "../../expression-children.js";
import { isRecord } from "../../values/records.js";
import type { Body, Step } from "./graph.js";

function inputOf(site: PlannedCheck["site"]): Expression | undefined {
  switch (site.kind) {
    case "letStatement":
      return site.initializer;
    case "globalStatement":
      return site.initial;
    case "assignmentStatement":
      return site.operator === "=" ? site.value : undefined;
    case "functionParameter":
      return site.defaultValue ?? undefined;
    case "returnStatement":
      return site.value ?? undefined;
    case "positionalArgument":
      return site.value;
    default:
      return;
  }
}

interface Production {
  span: PlanSourceLocation;
  checked: boolean;
}

function input(
  site: Expression,
  value: unknown,
  produced: Map<number, Production>,
  demand = false,
): void {
  const expected = unwrap(site);
  if (!isRecord(value)) throw new Error("Missing expression input.");
  const temporary = value.kind === "temporary" || value.kind === "preparedReference";
  const made =
    temporary && typeof value.temporaryId === "number"
      ? produced.get(value.temporaryId)
      : undefined;
  const at = temporary ? made?.span : value.span;
  if (demand && !value.cellCheck && !made?.checked)
    throw new Error("Missing operand check at " + site.span.start.offset);
  if (
    !isRecord(at) ||
    ![site, expected].some((e) => e.span.start.offset === at.so && e.span.end.offset === at.eo)
  )
    throw new Error("Wrong input at " + site.span.start.offset);
  if (
    value.kind === "identifier" &&
    (expected.kind !== "identifier" || expected.name !== value.name)
  )
    throw new Error("Wrong binding at " + site.span.start.offset);
}

function operandsOf(bodies: readonly Body[]) {
  const operators = new Map<number, Map<number, Step>>();
  for (const body of bodies)
    for (const step of body.steps) {
      if (step.action !== "value" && step.action !== "statement") continue;
      const { node } = step;
      if (
        node.kind !== "binaryExpression" &&
        node.kind !== "interactionExpression" &&
        node.kind !== "indexExpression" &&
        node.kind !== "listLiteral" &&
        (node.kind !== "assignmentStatement" || node.operator === "=")
      )
        continue;
      let ends = operators.get(node.span.start.offset);
      if (!ends) operators.set(node.span.start.offset, (ends = new Map()));
      ends.set(node.span.end.offset, step);
    }

  return (node: Record<string, unknown>, produced: Map<number, Production>) => {
    if (node.kind !== "binary" && node.kind !== "index" && node.kind !== "list") return;
    if (
      !isRecord(node.span) ||
      typeof node.span.so !== "number" ||
      typeof node.span.eo !== "number"
    )
      throw new Error("Operation without a place.");
    const step = operators.get(node.span.so)?.get(node.span.eo);
    if (!step) throw new Error("Unexpected operation at " + node.span.so);
    const expected = step.node;
    // A dynamic yes/no question constructs its two buttons as a list at the question's span.
    if (expected.kind === "interactionExpression" && node.kind === "list") {
      if (!Array.isArray(node.elements) || node.elements.length !== 2)
        throw new Error("Missing choice at " + node.span.so);
      return;
    }
    if (expected.kind === "binaryExpression" || expected.kind === "assignmentStatement") {
      const op = expected.kind === "binaryExpression" ? expected.operator : expected.operator[0];
      if (node.kind !== "binary" || node.operator !== op)
        throw new Error("Wrong operation at " + node.span.so);
    }
    const inputs =
      node.kind === "binary"
        ? [node.left, node.right]
        : node.kind === "index"
          ? [node.object, node.index]
          : node.elements;
    if (!Array.isArray(inputs) || inputs.length !== step.operands.length)
      throw new Error("Wrong number of operands at " + node.span.so);
    const demand =
      node.kind === "index" ||
      (node.kind === "binary" && node.operator !== "==" && node.operator !== "!=");
    for (const [i, operand] of step.operands.entries())
      input(operand.expression!, inputs[i], produced, demand);
  };
}

// Confirm which instruction consumes the check and advance the parameter checks in order.
function checkDestination(
  plan: InstructionPlan,
  pc: number,
  found: PlannedCheck,
  produced: Map<number, Production>,
  nextEntry: number | undefined,
): number | undefined {
  const instruction = plan.instructions[pc]!;
  if (found.on === "entry") {
    if (
      pc !== nextEntry ||
      instruction.kind !== "evaluate" ||
      instruction.expression.kind !== "identifier" ||
      instruction.expression.name !== found.site.name.name
    )
      throw new Error("Wrong entry check at " + instruction.span.so);
    nextEntry++;
  } else if (found.on === "stop") {
    const previous = plan.instructions[pc - 1]?.span;
    if (previous && previous.so >= instruction.span.so && previous.eo <= instruction.span.eo)
      throw new Error("Late stop at " + instruction.span.so);
    if (
      instruction.kind !== "evaluate" ||
      instruction.expression.kind !== "literal" ||
      instruction.expression.cellCheck?.type.kind !== "never"
    )
      throw new Error("Missing stop at " + instruction.span.so);
  } else if (found.on === "store") {
    if (found.site.kind === "letStatement" || found.site.kind === "globalStatement") {
      if (
        (instruction.kind !== "declareBinding" && instruction.kind !== "declareGlobal") ||
        instruction.name !== found.site.name.name
      )
        throw new Error("Check on the wrong declaration.");
    }
    if (
      found.site.kind === "assignmentStatement" &&
      found.site.target.kind === "identifier" &&
      (instruction.kind !== "assign" ||
        instruction.target.kind !== "identifier" ||
        found.site.target.name !== instruction.target.name)
    )
      throw new Error("Check on the wrong assignment.");
    const source = inputOf(found.site);
    if (source && instruction.kind !== "callFunction") {
      if (
        instruction.kind !== "declareBinding" &&
        instruction.kind !== "declareGlobal" &&
        instruction.kind !== "returnValue" &&
        instruction.kind !== "bindDefaultParameter" &&
        instruction.kind !== "assign"
      )
        throw new Error("Check on the wrong instruction.");
      input(source, instruction.value, produced);
    }
  }
  return nextEntry;
}

// Walk the finished instructions independently, including each button in its registering body.
export function verify(
  plan: InstructionPlan,
  expected: CheckerPlan,
  bodies: readonly Body[],
): void {
  const operands = operandsOf(bodies);
  const statements = new Map<number, Step>();
  for (const body of bodies)
    for (const step of body.steps) {
      const node = step.statement;
      if (!node) continue;
      const start = node.kind === "ifStatement" ? node.condition.span.start : node.span.start;
      statements.set(start.offset, step);
    }
  const regions = plan.functions;
  const seen = new Set<number>();
  const check = (body: BodyChecks, id: number) => {
    const remaining = new Map<number, Set<(typeof body.checks)[number]>>();
    for (const entry of body.checks) {
      const offset = entry.site.span.start.offset;
      let group = remaining.get(offset);
      if (!group) remaining.set(offset, (group = new Set()));
      group.add(entry);
    }
    const calls = new Map(
      [...body.targets].map(([site, target]) => [site.span.start.offset, { site, target }]),
    );
    const work = [id];
    for (const index of work) {
      if (seen.has(index)) throw new Error("Repeated plan region.");
      seen.add(index);
      const region = index ? regions[index - 1] : undefined;
      if (index && region?.id !== index) throw new Error("Missing plan region.");
      const end = region?.endInstruction ?? plan.files[0]!.rootEndInstruction;
      const produced = new Map<number, Production>();
      let nextEntry = region?.bodyEntryInstruction;
      for (let pc = region?.entryInstruction ?? 0; pc < end; pc++) {
        const instruction = plan.instructions[pc]!;
        if (
          "destinationTemporary" in instruction &&
          typeof instruction.destinationTemporary === "number"
        )
          produced.set(instruction.destinationTemporary, {
            span: instruction.span,
            checked: instruction.kind === "prepareReference" && !!instruction.expression.cellCheck,
          });
        if (instruction.kind === "storeTemporary")
          produced.set(instruction.temporaryId, {
            span: instruction.value.span,
            checked: !!instruction.value.cellCheck,
          });
        if (instruction.kind === "loopStart" || instruction.kind === "jumpIfFalse") {
          const site = statements.get(instruction.span.so)?.operands[0]?.expression;
          if (!site) throw new Error("Unexpected condition or loop at " + instruction.span.so);
          input(
            site,
            instruction.kind === "loopStart" ? instruction.expression : instruction.condition,
            produced,
            true,
          );
        }
        if (instruction.kind === "callFunction") {
          const call = calls.get(instruction.span.so);
          if (
            !call ||
            call.target !== instruction.functionId ||
            call.site.span.end.offset !== instruction.span.eo ||
            instruction.arguments.length !== call.site.arguments.length
          )
            throw new Error("Wrong call body or arguments at " + instruction.span.so);
          const target = regions[call.target - 1]!;
          for (const [i, arg] of instruction.arguments.entries()) {
            if (arg.parameterName !== target.parameters[i]?.name)
              throw new Error("Wrong parameter at " + instruction.span.so);
            input(call.site.arguments[i]!.value, arg.value, produced);
          }
          calls.delete(instruction.span.so);
        }
        if (instruction.kind === "showPermanentButton") {
          const handler = regions[instruction.handlerFunctionId - 1];
          const button = statements.get(instruction.span.so)?.statement;
          if (
            handler?.handler !== "button" ||
            button?.kind !== "showPermanentButtonStatement" ||
            handler.declarationSpan.so !== button.handler.span.start.offset ||
            handler.declarationSpan.eo !== button.handler.span.end.offset
          )
            throw new Error("Missing or swapped button body.");
          input(button.text, instruction.text, produced);
          work.push(handler.id);
        }
        const pending: unknown[] = [instruction];
        while (pending.length) {
          const node = pending.pop();
          if (Array.isArray(node)) {
            for (const item of node) pending.push(item);
          } else if (isRecord(node)) {
            operands(node, produced);
            for (const [key, value] of Object.entries(node)) {
              if (key === "typeCheck" || key === "cellCheck") {
                if (!isRecord(node.span) || typeof node.span.so !== "number")
                  throw new Error("Check without a place.");
                const span = node.span;
                const group = remaining.get(node.span.so);
                const found =
                  group &&
                  [...group].find(
                    (entry) =>
                      entry.site.span.end.offset === span.eo &&
                      (entry.on === "store") === (key === "typeCheck") &&
                      entry.check === value,
                  );
                if (!found)
                  throw new Error("Unexpected type check at " + node.span.so + " in body " + id);
                nextEntry = checkDestination(plan, pc, found, produced, nextEntry);
                group!.delete(found);
                if (!group!.size) remaining.delete(node.span.so);
              } else if (key !== "span" && key !== "placeType" && typeof value === "object")
                pending.push(value);
            }
          }
        }
      }
    }
    if (remaining.size || calls.size)
      throw new Error(
        "Missing type check or call at " +
          (remaining.keys().next().value ?? calls.keys().next().value) +
          " in body " +
          id,
      );
  };
  check(expected.root, 0);
  for (const [index, body] of expected.functions.entries()) {
    if (regions[index]?.name !== body.declaration.name.name)
      throw new Error("Wrong function in the plan.");
    check(body, index + 1);
  }
  if (seen.size !== regions.length + 1) throw new Error("Unexpected plan region.");
}
