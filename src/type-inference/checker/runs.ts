import type { Statement } from "../../ast.js";
import { compareCodePoints } from "../../code-points.js";
import { unwrap } from "../../expression-children.js";
import type { KnownValues } from "../../static-evaluation.js";
import { has, uncertain, waits, type Value } from "./values.js";
import type { Body, Step } from "./reach.js";

export type Reason = "live" | "declaration" | "unused";
export type Run =
  | { kind: "somebody"; reason: "live" | "declaration" }
  | { kind: "nobody"; reason: "unused" | "supplied" | "path" | "kind" }
  | { kind: "pending"; on: readonly number[] };
export type Decision = (step: Step) => Run;
const path: Run = { kind: "nobody", reason: "path" };
const live: Run = { kind: "somebody", reason: "live" };

// Only literals and switch names rule a way out for every call (ADR 0021 rule 1.11).
export function alternatives(node: Statement, constants: KnownValues): readonly [boolean, boolean] {
  switch (node.kind) {
    case "forStatement": {
      const list = unwrap(node.iterable);
      if (list.kind === "listLiteral" && constants.known(list) !== undefined)
        return [list.elements.length > 0, list.elements.length === 0];
      break;
    }
    case "repeatStatement": {
      const n = constants.known(node.count);
      if (typeof n === "number") return [n !== 0, n <= 0];
      break;
    }
    case "whileStatement":
    case "ifStatement": {
      const condition = unwrap(node.condition);
      let value = constants.known(condition);
      if (condition.kind === "binaryExpression") {
        const a = constants.known(condition.left),
          b = constants.known(condition.right);
        if (a !== undefined && b !== undefined) {
          if (condition.operator === "==") value = a === b;
          if (condition.operator === "!=") value = a !== b;
          const order =
            typeof a === "string" && typeof b === "string"
              ? compareCodePoints(a, b)
              : typeof a === "number" && typeof b === "number"
                ? a - b
                : undefined;
          if (order !== undefined) {
            if (condition.operator === "<") value = order < 0;
            if (condition.operator === ">") value = order > 0;
            if (condition.operator === "<=") value = order <= 0;
            if (condition.operator === ">=") value = order >= 0;
          }
        }
      }
      return [value !== false, value !== true];
    }
  }
  return [true, true];
}

/** Decide each step once for a body. Back edges carry values but cannot open
 * the first trip through a loop. A call always has a continuation, even on exit. */
export function runs(body: Body, reason: Reason = "live", args: readonly Value[] = []): Decision {
  const answers: Run[] = [];
  for (const step of body.steps) {
    let answer: Run = live;
    if (step.omission !== undefined && step.omission < args.length)
      answer = { kind: "nobody", reason: "supplied" };
    else if (step.excluded) answer = path;
    else if (step.before.length) {
      const incoming = step.before.filter((x) => x.id < step.id).map((x) => answers[x.id]!);
      if (!incoming.some((x) => x.kind === "somebody")) {
        const on = incoming.flatMap((x) => (x.kind === "pending" ? x.on : []));
        answer = on.length
          ? { kind: "pending", on }
          : (incoming.find((x) => x.kind === "nobody" && x.reason === "kind") ?? path);
      }
    }
    const test = step.test;
    if (
      answer.kind === "somebody" &&
      test &&
      step.node.kind === "ifStatement" &&
      test.binding.parameter !== undefined &&
      test.binding.stores.length === 1 &&
      !test.keys.length
    ) {
      const value = args[test.binding.parameter];
      if (value) {
        const on = waits(value);
        if (on.length) answer = { kind: "pending", on };
        else if (
          value.length &&
          !uncertain(value) &&
          (test.keep === "only" ? !has(value, "null") : value.every((x) => x.kind === "null"))
        )
          answer = { kind: "nobody", reason: "kind" };
      }
    }
    answers.push(answer);
  }
  return (step) => {
    const answer = answers[step.id]!;
    if (answer.kind !== "somebody" || reason === "live") return answer;
    return reason === "unused" ? { kind: "nobody", reason } : { kind: "somebody", reason };
  };
}
