import type { Expression } from "../../ast.js";
import { createDiagnostic, type Diagnostic } from "../../diagnostics.js";
import type { PlannedCheck, RuntimeCheckSite } from "../backend.js";
import { beforeRegistration, lostCheck, usesDefault } from "./changes.js";
import { NotTaken, type Step } from "./graph.js";
import type { Frame, Walk } from "./walk.js";
import {
  BOOLEAN,
  LIST,
  NONE,
  NUMBER,
  TEXT,
  WHOLE,
  checkType,
  describe,
  fits,
  has,
  join,
  knownKind,
  mixed,
  overlaps,
  part,
  uncertain,
  uncertainPart,
  written,
  type Value,
} from "./values.js";

export interface Judgment {
  readonly checks: Map<Frame, PlannedCheck[]>;
  readonly diagnostics: Diagnostic[];
}

type Need = { on: "store"; site: RuntimeCheckSite } | { on: "operand"; site: Expression };
type Answer =
  | { kind: "open"; because: "untyped" | "separate body" | "no destination" | "invalid list" }
  | { kind: "fits" | "checked at store"; check: PlannedCheck["check"] }
  | { kind: "wrong" | "checked"; check: PlannedCheck["check"]; why: string; at: Step };

type Report = (step: Step, why: string, warning: boolean, at?: Step) => boolean;
type Emit = (step: Step, site: Need, result: Answer) => void;

function requirements(frame: Frame, answer: Emit, contextual: Map<Expression, Value>) {
  const need = (step: Step, raw: Value, type: Value, place: string, site: Need, from: Step) => {
    const plan = checkType(type);
    if (!plan) return answer(step, site, { kind: "open", because: "untyped" });
    const use = site.on === "operand";
    const outside = has(raw, "outside");
    const unknown = uncertainPart(raw, type) || !raw.length;
    const fitsAll = fits(raw, type);
    const lost = !fitsAll && overlaps(raw, type) && lostCheck(frame, from, type);
    const warning = unknown || (lost && !beforeRegistration(frame, from, type));
    const error = (use && outside) || (!fitsAll && !unknown && !lost);
    const check = { type: plan, place };
    if (error || (warning && raw.length)) {
      const why =
        use && outside
          ? "Check the value from outside with 'is' before using it here."
          : place + " needs " + describe(type) + ", but this value may be " + describe(raw) + ".";
      return answer(step, site, {
        kind: error ? "wrong" : "checked",
        check,
        why,
        at: use || site.site.kind === "positionalArgument" ? from : step,
      });
    }
    answer(step, site, { kind: "fits", check });
  };
  const requireOperand = (step: Step, index: number, type: Value, place: string) => {
    const from = step.operands[index]!;
    if (!from.expression) throw new Error("Missing expression for " + place);
    need(step, frame.value(from), type, place, { on: "operand", site: from.expression }, from);
  };
  const store = (
    step: Step,
    site: RuntimeCheckSite,
    from: Step,
    type: Value,
    place: string,
    explicit = false,
  ) => {
    if (explicit && from.expression) contextual.set(from.expression, type);
    need(step, frame.value(from), type, place, { on: "store", site }, from);
  };
  const binary = (step: Step, operator: string) => {
    if (operator === "==" || operator === "!=") return;
    const left = frame.value(step.operands[0]!),
      right = frame.value(step.operands[1]!);
    if (
      operator === "+" &&
      step.node.kind === "binaryExpression" &&
      step.operands.some((operand) => {
        const value = frame.value(operand);
        // An earlier invalid operation can give no result. A list's
        // declared kind still rules out taking this form of addition.
        return has(!value.length && operand.read ? frame.place(operand.read).type : value, "list");
      })
    )
      throw new NotTaken(step.node.span, "+ with a list");
    const text = operator !== "-" && (has(left, "string") || has(right, "string"));
    // Two reads of the same name with no intervening evaluation agree, even
    // when it is only at run time that we learn which member of a union it is.
    const sameName = step.operands[0]!.read && step.operands[0]!.read === step.operands[1]!.read;
    const type = text ? (sameName && operator === "+" ? join(TEXT, NUMBER) : TEXT) : NUMBER;
    requireOperand(step, 0, type, "Left side of " + operator);
    requireOperand(step, 1, type, "Right side of " + operator);
  };
  return { need, requireOperand, store, binary };
}

// Written destinations are known only after the stores have been seen.
function listItems(frame: Frame, contextual: Map<Expression, Value>, answer: Emit, report: Report) {
  // Parents follow their operands in the walk. Visit parents first here,
  // so only written types flow into nested literals.
  const steps = frame.body.steps;
  for (let i = steps.length - 1; i >= 0; i--) {
    const step = steps[i]!;
    if (step.node.kind !== "listLiteral") continue;
    const declared = contextual.get(step.node);
    const items = step.operands.map((o) => frame.value(o));
    const type = declared ? part(declared) : NONE;
    if (
      !type.length &&
      items.some((v) => has(v, "outside")) &&
      items.some((v) => knownKind(v).length)
    )
      throw new NotTaken(step.node.span, "outside data mixed with known items in an untyped list");
    if (!type.length && mixed(items))
      report(
        step,
        "List items must have one type. Write a union to hold these different kinds.",
        false,
      );
    const expected = type.length ? type : items.reduce(join, NONE);
    for (const [index, input] of step.operands.entries()) {
      const site = { on: "operand" as const, site: input.expression! };
      if (type.length && site.site.kind === "listLiteral") contextual.set(site.site, type);
      if (!fits(items[index]!, expected))
        answer(step, site, { kind: "open", because: "invalid list" });
      else {
        const plan = checkType(expected);
        if (!plan) answer(step, site, { kind: "open", because: "untyped" });
        else
          answer(step, site, {
            kind: uncertainPart(items[index]!, expected) ? "checked at store" : "fits",
            check: { place: "A list item", type: plan },
          });
      }
    }
  }
}

function decisions(frame: Frame, checks: PlannedCheck[], report: Report): void {
  const { body } = frame;
  const source = body.source;
  const resultType = frame.inferred;
  const contextual = new Map<Expression, Value>();
  const left = new Set(body.demands);
  const answer = (step: Step, site: Need, result: Answer) => {
    if (!left.delete(site.site))
      throw new Error("Unexpected judgment at " + site.site.span.start.offset);
    if (result.kind === "open") return;
    const dead = "why" in result && report(step, result.why, result.kind === "checked", result.at);
    const check =
      dead || result.kind === "fits" ? { ...result.check, proved: true as const } : result.check;
    checks.push({ ...site, check });
  };
  const { need, requireOperand, store, binary } = requirements(frame, answer, contextual);
  for (const step of body.steps) {
    if (step.statement && frame.walk.graph.unreachable.has(step.statement))
      checks.push({
        on: "stop",
        site: step.statement,
        check: { type: { kind: "never" }, place: "Unreachable statement", proved: true },
      });
    if (step.action !== "statement" && step.action !== "parameter" && step.action !== "value")
      continue;
    const { node, operands } = step;
    const first = operands[0];
    switch (node.kind) {
      case "letStatement":
      case "globalStatement":
      case "assignmentStatement": {
        const place = frame.place(step.write!);
        const type = place.type;
        const raw = frame.value(step);
        if (frame.separate && step.write!.body !== body && body.live) {
          if (node.kind === "assignmentStatement" && node.operator !== "=")
            binary(step, node.operator === "+=" ? "+" : "-");
          answer(step, { on: "store", site: node }, { kind: "open", because: "separate body" });
          break;
        }
        if (
          !place.explicit &&
          has(raw, "outside") &&
          type.length &&
          node.kind === "assignmentStatement"
        )
          throw new NotTaken(node.span, "outside data in a variable whose type the script decides");
        if (node.kind === "assignmentStatement" && node.operator !== "=") {
          binary(step, node.operator === "+=" ? "+" : "-");
          need(step, raw, type, "'" + place.binding.name + "'", { on: "store", site: node }, step);
        } else if (place.explicit || !has(raw, "outside"))
          store(step, node, first!, type, "'" + place.binding.name + "'", place.explicit);
        else answer(step, { on: "store", site: node }, { kind: "open", because: "untyped" });
        break;
      }
      case "functionParameter":
        if (first && node.defaultValue && node.typeAnnotation)
          store(
            step,
            node,
            first,
            frame.place(step.write!).type,
            "Default for '" + node.name.name + "'",
            true,
          );
        break;
      case "returnStatement":
        if (first && (frame.resultType.length || !uncertain(frame.value(first))))
          store(step, node, first, resultType, "The return value", !!frame.resultType.length);
        else if (first)
          answer(step, { on: "store", site: node }, { kind: "open", because: "untyped" });
        break;
      case "callExpression": {
        const target = frame.calls.get(step);
        if (
          !target ||
          target.body !== step.call ||
          target.body.source.kind !== "functionDeclaration"
        )
          throw new Error("The syntax did not allow this body.");
        for (const [index, arg] of node.arguments.entries()) {
          const parameter = target.body.source.parameters[index];
          if (!parameter) {
            answer(step, { on: "store", site: arg }, { kind: "open", because: "no destination" });
            continue;
          }
          const type = parameter.typeAnnotation
            ? written(parameter.typeAnnotation)
            : frame.value(operands[index]!);
          if (!parameter.typeAnnotation && uncertain(type)) {
            answer(step, { on: "store", site: arg }, { kind: "open", because: "untyped" });
            continue;
          }
          store(
            step,
            arg,
            operands[index]!,
            type,
            "Argument '" + parameter.name.name + "'",
            !!parameter.typeAnnotation,
          );
        }
        break;
      }
      case "binaryExpression":
        binary(step, node.operator);
        break;
      case "indexExpression":
        requireOperand(step, 0, LIST, "The indexed value");
        requireOperand(step, 1, WHOLE, "The list index");
        break;
      case "waitStatement":
        if (step.duration)
          answer(
            step,
            { on: "operand", site: step.duration },
            { kind: "fits", check: { place: "The wait length", type: { kind: "duration" } } },
          );
        else requireOperand(step, 0, NUMBER, "The wait length");
        break;
      case "repeatStatement":
        requireOperand(step, 0, WHOLE, "The repeat count");
        break;
      case "ifStatement":
      case "whileStatement":
        requireOperand(step, 0, BOOLEAN, "The condition");
        break;
      case "forStatement":
        if (first && knownKind(frame.value(first)).length && !has(frame.value(first), "list"))
          throw new NotTaken(node.span, "for over a value other than a list");
        requireOperand(step, 0, LIST, "The loop source");
        break;
    }
  }
  listItems(frame, contextual, answer, report);
  for (const site of left) throw new Error("Missing judgment at " + site.span.start.offset);
  if (
    source.kind === "functionDeclaration" &&
    frame.resultType.length &&
    body.returns.includes(body.end) &&
    !has(frame.resultType, "null")
  )
    report(body.end, "This function can end without returning its written type.", false);
}

export function judge(walk: Walk): Judgment {
  const checks = new Map<Frame, PlannedCheck[]>();
  const messages = new Map<Step, Diagnostic>();
  const mentioned = new Map<Step, Set<number>>();
  const frames = new Set([
    walk.main,
    ...walk.frames.filter((frame) => frame.separate && !frame.callers.size),
  ]);
  for (const frame of frames) {
    for (const child of frame.calls.values()) frames.add(child);
    for (const child of frame.handlers.values()) frames.add(child);
    const own: PlannedCheck[] = [];
    checks.set(frame, own);
    decisions(frame, own, (step, why, warning, at) => {
      const sites = [...new Set([...frame.callers.values()].flatMap((links) => [...links]))].sort(
        (a, b) => a.node.span.start.offset - b.node.span.start.offset,
      );
      const defaults = frame.separate && usesDefault(frame, step);
      const here = frame.runs(step);
      const dead =
        !here ||
        (frame.separate &&
          !defaults &&
          ![...frame.callers.keys()].some(
            (c) =>
              c.body.source.kind === "functionDeclaration" &&
              c.body.source.parameters.some((p) => p.defaultValue) &&
              [...c.calls].some(([site, target]) => target === frame && site.omitted === undefined),
          ));
      const blame = dead && here && frame.body.live && sites.length ? sites[0]! : step;
      if (messages.get(blame)?.severity === "error") return dead;
      let called = mentioned.get(blame);
      if (!called) mentioned.set(blame, (called = new Set()));
      for (const site of sites) called.add(site.node.span.start.line + 1);
      const lines = [...called].sort((a, b) => a - b);
      const note = lines.length
        ? " Called on " + (lines.length === 1 ? "line " : "lines ") + lines.join(", ") + "."
        : "";
      const explanation = dead
        ? " This code cannot run yet."
        : warning
          ? " The value is checked when the script runs."
          : "";
      messages.set(
        blame,
        createDiagnostic(
          warning || dead ? "warning" : "error",
          "TSV041",
          why + explanation + note,
          (blame === step && at && warning ? at : blame).node.span,
        ),
      );
      return dead;
    });
  }
  if (![...messages.values()].some((d) => d.severity === "error"))
    for (const frame of frames) {
      if (frame.separate) continue;
      for (const place of frame.locals.values()) place.verify();
      frame.returned?.verify();
    }
  return {
    checks,
    diagnostics: [...messages.values()].sort((a, b) => a.span.start.offset - b.span.start.offset),
  };
}
