import type { Expression } from "../../../ast.js";
import type { PlaceId, TypeTerm } from "../../graph.js";
import type { WorkLedger } from "../budget.js";
import { each, holds, mapped, some, steps } from "../charged-iteration.js";
import { COMPARISONS, type Operator, operatorRow } from "../operator-table.js";
import { type FactKind, isKind } from "./producers.js";

/** The counter the region's walks charge. */
const STEPS = "regionSteps";

/**
 * What the source-type proof reads of one analysis (`backend.ts`, `sourceGraph`), each place by the analysis's own
 * indexes: no answer's items, so a type test's narrowing supplies no kind (#2768, design round 2's report, ruling 52099).
 */
export interface SourceGraph {
  /** The binding or formal an identifier reads whole, `null` for another node, a host value or a part. */
  readonly readOf: (node: Expression) => PlaceId | null;
  /** How a binding or formal is declared and its written type, `null` for another place. */
  readonly declaration: (id: PlaceId) => Declared | null;
  /** Each definition of a place's whole value; a source whose value is no expression of the view has `value: null`. */
  readonly sources: (id: PlaceId) => readonly Source[];
  /** A place's contract: how many kinds it holds and its first, `null` where the analysis gives it none. */
  readonly contract: (id: PlaceId) => Contract | null;
  /** The analysis's ledger: each step of the proof, and each call of the four above, charged to it as it is taken. */
  readonly work: WorkLedger;
}

interface Declared {
  readonly declared: "let" | "global" | "parameter" | "loop" | "host";
  readonly written: TypeTerm | null;
}

interface Source {
  /** The store's kind: `initializer`, `assignment`, `argument`, `parameter default`, or another, which proves nothing. */
  readonly how: string;
  readonly value: Expression | null;
}

interface Contract {
  readonly size: number;
  readonly first: string | null;
}

const SIGNS: readonly string[] = ["neg"];
const ARITHMETIC: readonly string[] = ["+", "-", "*", "/", "%"];

/**
 * The forms that prove a source type (ruling 52099, point 1), by name; nothing else does. `expression` and `binding`
 * decide each; the table owns only the operator admission: a sign (unary `-`), arithmetic or ordered comparison takes
 * `operatorRow`'s result for its operands' kinds where `operators` admits the row, not by value, a scalar's (`rowKind`).
 * @public (the member command of design round 2's report lists it from a built tree)
 */
export const SOURCE_TYPE_RULES = {
  literal: {},
  interpolation: {},
  group: {},
  sign: { operators: SIGNS },
  arithmetic: { operators: ARITHMETIC },
  comparison: { operators: COMPARISONS },
  "written binding": {},
  "unwritten binding": {},
} as const satisfies Record<string, { readonly operators?: readonly string[] }>;

/** The sources whose stored value decides an unwritten binding or formal; every other one proves nothing. */
const DECIDING: ReadonlySet<string> = new Set([
  "initializer",
  "assignment",
  "argument",
  "parameter default",
]);

type Kind = FactKind | null;
type Task = Expression | PlaceId;

/**
 * How a task's kind follows from its dependencies' kinds, in their order (`combined`): a kind known without them; a
 * text whose every part has one; the one dependency's; an operator row's; a binding's sources joined, under its
 * contract.
 */
type Combine =
  | { readonly kind: "known"; readonly value: Kind }
  | { readonly kind: "text" }
  | { readonly kind: "same" }
  | {
      readonly kind: "row";
      readonly rule: { readonly operators: readonly string[] };
      readonly operator: Operator;
    }
  | { readonly kind: "joined"; readonly contract: Contract | null };

interface Step {
  readonly needs: readonly Task[];
  readonly combine: Combine;
}

const NOTHING: Step = { needs: [], combine: { kind: "known", value: null } };
const SAME: Combine = { kind: "same" };

/**
 * The source types of one analysis (#2768, design round 2's report): an expression's by its form (`expression`, an
 * operator's as `SOURCE_TYPE_RULES` admits it, `rowKind`), a binding's from its written type or from every source
 * that decides it, each proved and agreeing (an integer beside a number widens to a number, V30 §12), where it has a
 * contract only its one kind. A cycle proves nothing. Each expression and place once an analysis, by an explicit stack.
 */
export function sourceTypes(graph: SourceGraph): (expression: Expression) => Kind {
  graph.work.charge(STEPS);
  const { work } = graph;
  const known = new Map<Task, Kind>();
  const open = new Set<Task>();

  const done = (value: Kind): Step => {
    work.charge(STEPS);
    return { needs: [], combine: { kind: "known", value } };
  };

  function expression(node: Expression): Step {
    work.charge(STEPS);
    switch (node.kind) {
      case "numberLiteral":
        return done(node.numericType);
      case "booleanLiteral":
        return done("boolean");
      case "nullLiteral":
        return done("null");
      case "stringLiteral": {
        const parts: Expression[] = [];
        for (const part of each(work, STEPS, node.parts))
          if (part.kind === "stringInterpolation") parts.push(part.expression);
        return { needs: parts, combine: { kind: "text" } };
      }
      case "parenthesizedExpression":
        return { needs: [node.expression], combine: SAME };
      case "unaryExpression":
        return node.operator === "-"
          ? {
              needs: [node.operand],
              combine: { kind: "row", rule: SOURCE_TYPE_RULES.sign, operator: "neg" },
            }
          : NOTHING;
      case "binaryExpression": {
        const { operator } = node;
        const rule = holds<string>(work, STEPS, ARITHMETIC, operator)
          ? SOURCE_TYPE_RULES.arithmetic
          : holds<string>(work, STEPS, COMPARISONS, operator)
            ? SOURCE_TYPE_RULES.comparison
            : null;
        return rule === null || !isOperator(work, operator)
          ? NOTHING
          : { needs: [node.left, node.right], combine: { kind: "row", rule, operator } };
      }
      case "identifier": {
        const id = graph.readOf(node);
        return id === null ? NOTHING : { needs: [id], combine: SAME };
      }
      default:
        return NOTHING;
    }
  }

  function binding(id: PlaceId): Step {
    work.charge(STEPS);
    const declared = graph.declaration(id);
    if (declared === null || declared.declared === "loop" || declared.declared === "host")
      return NOTHING;
    if (declared.written !== null) return done(writtenKind(work, declared.written));
    const values: Expression[] = [];
    for (const source of each(work, STEPS, graph.sources(id))) {
      if (!DECIDING.has(source.how) || source.value === null) return NOTHING;
      values.push(source.value);
    }
    return { needs: values, combine: { kind: "joined", contract: graph.contract(id) } };
  }

  return (root) => {
    work.charge(STEPS);
    const frames: { readonly task: Task; step: Step | null }[] = [{ task: root, step: null }];
    for (const _ of steps(work, STEPS, () => frames.length > 0)) {
      const frame = frames[frames.length - 1]!;
      if (known.has(frame.task)) {
        frames.pop();
        continue;
      }
      if (frame.step === null) {
        frame.step = typeof frame.task === "number" ? binding(frame.task) : expression(frame.task);
        open.add(frame.task);
        // (a dependency still open is a cycle: the task proves nothing)
        if (some(work, STEPS, frame.step.needs, (need) => open.has(need))) frame.step = NOTHING;
        for (const need of each(work, STEPS, frame.step.needs))
          if (!known.has(need)) frames.push({ task: need, step: null });
        continue;
      }
      const { needs, combine } = frame.step;
      const kinds = mapped(work, STEPS, needs, (need) => known.get(need) ?? null);
      known.set(frame.task, combined(work, combine, kinds));
      open.delete(frame.task);
      frames.pop();
    }
    return known.get(root) ?? null;
  };
}

/** Whether a binary operator is one an arithmetic or ordering rule names. */
function isOperator(work: WorkLedger, operator: string): operator is Operator {
  work.charge(STEPS);
  return (
    holds<string>(work, STEPS, ARITHMETIC, operator) ||
    holds<string>(work, STEPS, COMPARISONS, operator)
  );
}

/** A task's kind from its dependencies' (`Combine`). */
function combined(work: WorkLedger, combine: Combine, kinds: readonly Kind[]): Kind {
  work.charge(STEPS);
  switch (combine.kind) {
    case "known":
      return combine.value;
    case "text":
      return some(work, STEPS, kinds, (kind) => kind === null) ? null : "string";
    case "same":
      return kinds[0] ?? null;
    case "row":
      return rowKind(work, combine.rule, combine.operator, kinds);
    case "joined": {
      const joined = joinKinds(work, kinds);
      const { contract } = combine;
      return joined !== null &&
        (contract === null || (contract.size === 1 && contract.first === joined))
        ? joined
        : null;
    }
  }
}

/** The result of the operator row a rule names for proved operand kinds; `null` where none is a scalar's. */
function rowKind(
  work: WorkLedger,
  rule: { readonly operators: readonly string[] },
  operator: Operator,
  kinds: readonly Kind[],
): Kind {
  work.charge(STEPS);
  const operands: FactKind[] = [];
  for (const kind of each(work, STEPS, kinds)) {
    if (kind === null) return null;
    operands.push(kind);
  }
  const row = operatorRow(operator, operands);
  return row === undefined ||
    row.byValue ||
    !holds<string>(work, STEPS, rule.operators, row.operator) ||
    !isKind(work, row.result)
    ? null
    : row.result;
}

/** A written type's kind where it is one scalar atom; `null` for any other, a union or a restricted scalar. */
function writtenKind(work: WorkLedger, written: TypeTerm): Kind {
  work.charge(STEPS);
  return written.kind === "atom" && isKind(work, written.name) ? written.name : null;
}

/** The kinds of a binding's sources joined: one kind, an integer beside a number a number; else `null`. */
function joinKinds(work: WorkLedger, kinds: readonly Kind[]): Kind {
  work.charge(STEPS);
  const distinct = new Set<Kind>();
  for (const kind of each(work, STEPS, kinds)) {
    if (kind === null) return null;
    distinct.add(kind);
  }
  if (distinct.size === 0) return null;
  if (distinct.size === 1) return kinds[0]!;
  return distinct.size === 2 && distinct.has("integer") && distinct.has("number") ? "number" : null;
}
