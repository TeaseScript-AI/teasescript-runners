import { createDiagnostic, type Diagnostic } from "../../diagnostics.js";
import { INTERPOLATED_LIST_MESSAGE } from "../../shown-text-rules.js";
import type { TypeCheckPlan } from "../../plan/model.js";
import type { PlannedCheck } from "../backend.js";
import {
  cells,
  contract,
  describe,
  destinations,
  interpolated,
  operands,
  needsItems,
  parameter,
  receiving,
  stored,
} from "./contracts.js";
import { NotTaken } from "./forms.js";
import type { Frame } from "./frame.js";
import type { CheckSite } from "./plan-check.js";
import { compatible, type Place } from "./places.js";
import { supplied } from "./runs.js";
import type { Step } from "./reach.js";
import type { Walk } from "./walk.js";
import {
  fits,
  anyArm,
  operation,
  has,
  join,
  part,
  NULL,
  uncertain,
  verdict,
  type Verdict,
  type Value,
} from "./values.js";

export interface Judgment {
  readonly diagnostics: Diagnostic[];
  readonly checks: ReadonlyMap<Frame, readonly PlannedCheck[]>;
  readonly open: ReadonlyMap<Frame, ReadonlySet<object>>;
}

const stop: TypeCheckPlan = { type: { kind: "never" }, proved: true, place: "unreachable code" };

function knownNumber(frame: Frame, source: Step | undefined, value: Value, target: Value) {
  if (!source?.expression || !has(value, "number") || !has(target, "integer")) return;
  const number = frame.walk.graph.switches.known(source.expression);
  return typeof number === "number" ? number : undefined;
}

// DEPTH: compiler.core-value-depth. Every cell must fit the same whole-list arm.
function literalFit(frame: Frame, step: Step, target: Value): Verdict {
  if (step.op.give !== "list") {
    const value = frame.value(step);
    return verdict(value, target, knownNumber(frame, step, value, target));
  }
  return anyArm(
    target.map((t) => {
      if (t.kind !== "list") return "never";
      if (!t.item.length) return "always";
      const cells = step.inputs.map((s) => literalFit(frame, s, t.item));
      return cells.includes("never") ? "never" : cells.includes("perhaps") ? "perhaps" : "always";
    }),
  );
}

function callLines(frame: Frame) {
  const calls = new Set<number>();
  for (const { step } of frame.incoming) calls.add(step.node.span.start.line + 1);
  return calls.size
    ? " Called on " +
        (calls.size === 1 ? "line " : "lines ") +
        [...calls].sort((a, b) => a - b).join(", ") +
        "."
    : "";
}

class Judge {
  readonly checks: PlannedCheck[] = [];
  readonly open = new Set<object>();
  readonly #expected: ReturnType<typeof destinations>;
  constructor(
    readonly frame: Frame,
    readonly messages: Map<object, Diagnostic>,
  ) {
    this.#expected = destinations(frame);
  }

  #report(
    step: Step,
    site: CheckSite["site"] | Step["node"],
    actual: Value,
    text: string,
    answer: Verdict = "never",
  ) {
    const run = this.frame.runs(step);
    if (run.kind === "pending") throw new Error("Unresolved path");
    if (supplied(run)) return;
    // A skipped side is checked on its own only if no live call takes it.
    if (run.kind === "nobody" && run.reason === "kind" && this.frame.walk.reached.has(step)) return;
    const dead = run.kind === "nobody";
    if (answer === "always") return;
    const severity = dead || answer === "perhaps" ? "warning" : "error";
    const key =
      (step.node.kind === "binaryExpression" || step.node.kind === "listLiteral") &&
      severity === "error"
        ? step.node
        : site;
    const previous = this.messages.get(key);
    if (previous && (previous.severity === "error" || severity === "warning")) return;
    const input = step.inputs.find((x) => x.node === site || x.expression === site);
    const param = input?.read?.parameter;
    if (
      run.kind === "nobody" &&
      run.reason === "unused" &&
      param !== undefined &&
      this.frame.incoming.size === 1
    ) {
      const caller = [...this.frame.incoming][0]!.step;
      const given = caller.inputs[param];
      if (given) {
        text += " See line " + (step.node.span.start.line + 1) + " in the function.";
        site = caller.node;
      }
    }
    let cause: number | undefined;
    for (const x of actual)
      if (x.cause !== undefined && x.cause !== step.node.span.start.line)
        cause = Math.min(cause ?? x.cause, x.cause);
    const origin = cause === undefined ? "" : " The value may come from line " + (cause + 1) + ".";
    const operation =
      step.node.kind === "binaryExpression" ||
      (step.node.kind === "assignmentStatement" && site === step.node.target);
    const suffix =
      operation && severity === "warning"
        ? " If the operands do not fit, the Tease stops with an error at this line."
        : dead
          ? " If this code runs, the value is checked when the script runs."
          : answer === "perhaps"
            ? " It is checked when the script runs."
            : "";
    this.messages.set(
      key,
      createDiagnostic(
        severity,
        "TSV041",
        text + origin + callLines(this.frame) + suffix,
        site.span,
      ),
    );
  }

  #check(
    step: Step,
    site: CheckSite,
    value: Value,
    target: Value,
    place: string,
    by?: Step,
    source?: Step,
    inferred = false,
  ) {
    // At a typed literal the cells have already met this exact demand.
    const arms = source?.op.give === "list" ? target.filter((x) => x.kind === "list").length : 0;
    const literal = arms === 1 && source && this.#expected.types.has(source);
    const carry = inferred && !uncertain(value) && needsItems(value, target);
    const answer =
      literal || value === target
        ? "always"
        : arms > 1 && source
          ? literalFit(this.frame, source, target)
          : verdict(value, target, knownNumber(this.frame, source, value, target), carry);
    const deep =
      site.on !== "entry" &&
      !carry &&
      !literal &&
      value !== target &&
      (needsItems(value, target) ||
        (answer !== "always" && has(value, "list") && has(target, "list")));
    const type = contract(target, deep, site.site.span);
    if (!type) {
      this.open.add(site.on === "operand" && source ? source.node : site.site);
      return;
    }
    const run = this.frame.runs(step);
    const skipped =
      run.kind === "nobody" && run.reason === "kind" && this.frame.walk.reached.has(step);
    const result = deep && answer === "always" ? "perhaps" : answer;
    // Supplied arguments leave only the declaration's compatibility check.
    // A possible mismatch warns only for an omission that can evaluate it.
    const unusedDefault = result === "perhaps" && source && supplied(this.frame.runs(source));
    const unproved = site.on !== "entry" && !skipped && !unusedDefault && result !== "always";
    const check: TypeCheckPlan = { type, place, ...(!unproved ? { proved: true } : {}) };
    this.checks.push({ ...site, check });
    if (!unproved) return;
    if (site.on === "operand" && source && this.#expected.grouped.has(source)) return;
    const where = by && by !== step ? " from line " + (by.node.span.start.line + 1) : "";
    const advice = result === "perhaps" ? " Test its type here first." : "";
    this.#report(
      step,
      site.site,
      value,
      place +
        " needs " +
        describe(target) +
        where +
        ", but this value may be " +
        describe(value) +
        "." +
        advice,
      result,
    );
  }

  #store(
    step: Step,
    site: Extract<CheckSite, { on: "store" }>["site"],
    place: Place,
    value: Value,
    source = step.op.give === "copy" ? step.inputs[0] : undefined,
  ) {
    if (
      step.node.kind === "assignmentStatement" &&
      !place.written &&
      has(value, "outside") &&
      place.value.some((x) => x.kind !== "null" && !uncertain([x]))
    )
      throw new NotTaken(step.node.span, "outside data assigned to an inferred type");
    const name = place.binding ? "'" + place.binding.name + "'" : "The result";
    let target = receiving(place, value);
    const run = this.frame.runs(step);
    if (!place.written && run.kind === "nobody") {
      if (!place.binding && run.reason === "kind") {
        this.open.add(site);
        return;
      }
      if (target.length) target = compatible(target, value);
    }
    if (!place.binding && !place.written && uncertain(place.value)) {
      const known = place.value.filter((x) => !uncertain([x]));
      if (!fits(value, known) && known.length)
        this.#report(
          step,
          site,
          value,
          "This return must agree with the return on line " +
            ((place.by?.node.span.start.line ?? 0) + 1) +
            ".",
          verdict(value, known),
        );
      this.open.add(site);
      return;
    }
    if (!target.length) {
      this.open.add(site);
      return;
    }
    this.#check(step, { on: "store", site }, value, target, name, place.by, source, !place.written);
  }

  #assignments(step: Step) {
    const { frame } = this;
    const node = step.node;
    if (step.write && step.stage !== "branch") {
      const place = frame.place(step.write);
      if (node.kind === "functionParameter") {
        const value = frame.value(step);
        this.#check(
          step,
          { on: "entry", site: node },
          place.value,
          receiving(place, value),
          "'" + place.binding!.name + "'",
        );
        if (node.defaultValue && step.inputs[0]) {
          if (!supplied(frame.runs(step.inputs[0]))) this.#store(step, node, place, value);
          else if (place.written) this.#store(step, node, place, frame.value(step.inputs[0]));
          else this.open.add(node);
        }
      } else if (
        node.kind === "assignmentStatement" ||
        node.kind === "globalStatement" ||
        node.kind === "letStatement"
      )
        this.#store(step, node, place, stored(frame, step));
    }
    if (node.kind === "callExpression" && step.call) {
      const callee = frame.targets.get(step)!;
      for (const [i, input] of step.inputs.entries()) {
        const param = parameter(callee, i);
        if (param) this.#store(step, node.arguments[i]!, param, frame.value(input), input);
      }
    }
    if (frame.body.source.kind !== "functionDeclaration") return;
    const target = frame.resultAt(step);
    if (node.kind === "returnStatement" && step.statement && node.value)
      this.#store(step, node, target, stored(frame, step));
    if (
      (node.kind === "returnStatement" && step.statement && !node.value) ||
      step.stage === "end"
    ) {
      const run = frame.runs(step);
      if (step.stage === "end" && run.kind === "nobody" && run.reason === "path") return;
      if (target.written && !fits(NULL, target.written))
        this.#report(
          step,
          node.kind === "functionDeclaration" ? node.name : node,
          NULL,
          "This function must return " + describe(target.written) + ".",
        );
    }
  }

  #operands(step: Step) {
    const { frame } = this;
    const ask = step.op.ask;
    const inputs = step.inputs;
    const left = inputs[0];
    if (
      ask === "list" &&
      left &&
      frame.value(left).some((x) => x.kind !== "list" && x.kind !== "null" && !uncertain([x]))
    )
      throw new NotTaken(step.node.span, "for over a value other than a list");
    if (
      ask === "add" &&
      step.node.kind === "binaryExpression" &&
      inputs.some((x) => has(frame.value(x), "list") || (x.read?.type && has(x.read.type, "list")))
    )
      throw new NotTaken(step.node.span, "+ with a list");
    if (ask === "show" && step.node.kind === "stringLiteral") {
      for (const input of inputs) {
        const value = frame.value(input).filter((x) => !x.cleared);
        if (has(part(value), "list"))
          this.#report(
            step,
            input.node,
            value,
            INTERPOLATED_LIST_MESSAGE,
            input.op.give === "list"
              ? literalFit(frame, input, interpolated)
              : verdict(value, interpolated),
          );
      }
    }
    if (ask === "compare" || ask === "numbers" || ask === "add") {
      const first = inputs[0]!,
        second = inputs[1]!;
      const a = frame.value(first),
        b = frame.value(second);
      const op = ask === "numbers" ? "-" : ask === "add" ? "+" : "compare";
      const { answer } = operation(op, a, b, frame.identical(first, second));
      if (answer !== "always")
        this.#report(
          step,
          step.node.kind === "assignmentStatement" ? step.node.target : step.node,
          join(a, b),
          "This operation needs " +
            (op === "-" ? "two numbers" : "two numbers or two texts") +
            ". The left operand can be " +
            describe(a) +
            " and the right " +
            describe(b) +
            ".",
          answer,
        );
      return;
    }
    const { types } = this.#expected;
    const items = ask === "items" ? cells(frame, step, types.get(step)) : undefined;
    if (
      items &&
      !types.has(step) &&
      !uncertain(items) &&
      inputs.some((input) => has(frame.value(input), "outside"))
    )
      throw new NotTaken(step.node.span, "outside data mixed with typed items in an inferred list");
    const needs = operands(step);
    for (const [index, input] of inputs.entries()) {
      const type = items ?? needs[index];
      const value = frame.value(input);
      if (items) {
        if (!type?.length || (uncertain(value) && !types.has(input))) {
          this.open.add(input.node);
          continue;
        }
        this.#check(
          step,
          { on: "operand", site: input.expression! },
          value,
          type,
          "A list item",
          undefined,
          input,
        );
      } else if (type?.length) {
        const answer = verdict(value, type, knownNumber(frame, input, value, type));
        if (answer !== "always")
          this.#report(
            step,
            input.node,
            value,
            "This operand needs " + describe(type) + ", but it may be " + describe(value) + ".",
            answer,
          );
      }
    }
  }

  examine() {
    for (const step of this.frame.body.steps) {
      const run = this.frame.runs(step);
      if (run.kind === "nobody") {
        if (step.statement) this.checks.push({ on: "stop", site: step.statement, check: stop });
        if (run.reason === "kind" && step.side && step.node.kind === "ifStatement")
          this.checks.push({ on: "edge", site: step.node, side: step.side, check: stop });
      }
      this.#operands(step);
      this.#assignments(step);
    }
  }
}

export function judge(walk: Walk): Judgment {
  const messages = new Map<object, Diagnostic>();
  const checks = new Map<Frame, readonly PlannedCheck[]>();
  const open = new Map<Frame, ReadonlySet<object>>();
  for (const frame of walk.frames) {
    const judge = new Judge(frame, messages);
    judge.examine();
    checks.set(frame, judge.checks);
    open.set(frame, judge.open);
  }
  return {
    checks,
    open,
    diagnostics: [...messages.values()].sort((a, b) => a.span.start.offset - b.span.start.offset),
  };
}
