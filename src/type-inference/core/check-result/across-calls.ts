import type { Expression } from "../../../ast.js";
import { compileChild, runCompileTask, type CompileTask } from "../../../compile-continuation.js";
import type { Answers } from "../answers.js";
import { joinSteps, keptText } from "../budget.js";
import type { Item } from "../items.js";
import { FRACTION, KINDS, kindBits, type Allowed } from "../narrowing/kind-bits.js";
import { flowNodeAt, type SliceIndex } from "./slice-index.js";
import { bucketsOfTag, type Bucket } from "./subject-domain.js";

type Kinds = ReadonlySet<Bucket>;

const ANY: Kinds = new Set(bucketsOfTag("unknown"));

const kindsOf = (items: readonly Item[]): Kinds =>
  new Set(items.flatMap((item) => bucketsOfTag(item.tag)));

const fromCall = (items: readonly Item[]): boolean =>
  items.some((item) => item.untypedParameter === true);

/** The parts of a value that a proof allows; an integer's bit is the whole numbers', a number's the fractions'. */
const allowedBy = (proved: Allowed): Kinds =>
  new Set(
    KINDS.filter(
      (kind) => (proved & (kind === "number" ? FRACTION : kindBits(kind))) !== 0,
    ).flatMap((kind) => (kind === "number" ? (["fraction"] as const) : bucketsOfTag(kind))),
  );

/**
 * What a value can be whatever the calls of its function pass, or `null` where no call decides it (ADR 0021 rule 1.11:
 * "code behind a parameter that every call passes as `false` … is checked as code that runs"): the kinds of the
 * parameter's written type, any where it has none, less those that the tests holding at the read take away.
 */
export function kindsAcrossCalls(
  answers: Answers,
  index: SliceIndex,
): (expression: Expression) => Kinds | null {
  const { work } = answers;
  const program = answers.program();
  // (by the expression and the path below it)
  const found = new Map<Expression, Map<string, Kinds | null>>();

  /** `across`, before the tests that hold at `node`, which has no parentheses. */
  const untested = function* (
    node: Expression,
    below: readonly string[],
  ): CompileTask<Kinds | null> {
    work.charge("indexSteps");
    const at = flowNodeAt(answers, index, node);
    const answer = at === undefined ? null : answers.at(at);
    if (at === undefined || answer === null) return null;
    if (node.kind === "binaryExpression" && node.operator === "otherwise" && below.length === 0) {
      const value = yield* compileChild(across(node.left, below));
      if (value !== null) {
        const right = flowNodeAt(answers, index, node.right);
        const fallback =
          (yield* compileChild(across(node.right, below))) ??
          kindsOf((right === undefined ? null : answers.at(right))?.items ?? []);
        return fallback.size === 0
          ? ANY
          : new Set([...[...value].filter((kind) => kind !== "null"), ...fallback]);
      }
    }
    const { place } = answer;
    if (place !== null) {
      const parameter = program.place(place.id).kind.kind === "parameter";
      const store = answers.exactSource(at, below);
      const stored =
        store?.def.kind === "whole" &&
        !store.def.weak &&
        (store.def.how === "initializer" || store.def.how === "assignment")
          ? index.findExpressionAt(store.def.site)
          : undefined;
      if (store !== null && stored !== undefined) {
        const kinds = yield* compileChild(across(stored, store.rest));
        if (kinds !== null || parameter) return kinds;
      }
      if (parameter) {
        const { kinds } = answers.place(place.id, joinSteps(place.path, below)).contract;
        return kinds.length === 0 || fromCall(kinds) ? ANY : kindsOf(kinds);
      }
    }
    return below.length > 0 || !fromCall(answer.items) || answers.givesOneKind(at) ? null : ANY;
  };

  /** What the value of `expression` can be, `below` it. */
  const across = function* (
    expression: Expression,
    below: readonly string[],
  ): CompileTask<Kinds | null> {
    let node = expression;
    for (; node.kind === "parenthesizedExpression"; node = node.expression)
      work.charge("indexSteps");
    let paths = found.get(node);
    if (paths === undefined) found.set(node, (paths = new Map()));
    const path = keptText(work, below);
    const known = paths.get(path);
    if (known !== undefined) return known;
    let kinds = yield* compileChild(untested(node, below));
    const at = kinds === null || below.length > 0 ? undefined : flowNodeAt(answers, index, node);
    const proved = at === undefined ? null : answers.provedAllowed(at);
    if (kinds !== null && proved !== null) kinds = kinds.intersection(allowedBy(proved));
    paths.set(path, kinds);
    return kinds;
  };
  return (expression) => runCompileTask(across(expression, []));
}
