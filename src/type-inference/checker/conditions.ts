/** Reads conditions: the tests in them, and which side of an `and` or an `or` may not run. */
import type {
  BinaryExpression,
  Expression,
  SwitchTypeTest,
  TypeTestExpression,
} from "../../ast.js";
import { compileChild, type CompileTask } from "../../compile-continuation.js";
import { unwrap } from "../../expression-children.js";
import type { SourceSpan } from "../../source.js";
import { Allowed } from "./allowed.js";
import type { Logic, Says, Sides, Step, Test } from "./graph.js";
import type { KindTable } from "./kinds.js";
import type { Scope } from "./making.js";
import type { Reader } from "./reader.js";

export interface Condition {
  readonly value: Step;
  readonly test: Test | null;
}
const OPEN_SIDES = Allowed.only("unknown", "outside");
const SOMETHING = Allowed.not("null");
/** The forms that give `true` or `false` and nothing else. */
const GIVES_BOOLEAN: ReadonlySet<Step["kind"]> = new Set([
  "nullTest",
  "kindTest",
  "same",
  "compare",
  "logic",
  "anyOf",
]);
type LogicExpression = Extract<Expression, { kind: "unaryExpression" | "binaryExpression" }>;
/** The expression where it is an `and`, an `or` or a `not`, whose parts have ways of their own. */
export function logicOf(node: Expression): LogicExpression | null {
  if (node.kind === "unaryExpression") return node.operator === "not" ? node : null;
  if (node.kind !== "binaryExpression") return null;
  return node.operator === "and" || node.operator === "or" ? node : null;
}

export class Conditions {
  readonly #reader: Reader;
  constructor(reader: Reader) {
    this.#reader = reader;
  }

  /** A condition of a line: its value has to be `true` or `false`. */
  *condition(whole: Expression, scope: Scope): CompileTask<Condition> {
    const node = unwrap(whole);
    const logic = logicOf(node);
    if (logic !== null) return { value: yield* compileChild(this.logic(logic, scope)), test: null };
    const own = yield* compileChild(this.plain(node, scope));
    this.#asBoolean(own.value, whole.span);
    return own;
  }
  #asBoolean(value: Step, span: SourceSpan): void {
    if (!GIVES_BOOLEAN.has(value.kind)) this.#reader.making.add("condition", span, { value });
  }
  /** One test by itself. */
  *plain(node: Expression, scope: Scope): CompileTask<Condition> {
    if (node.kind === "typeTestExpression") {
      const of = yield* compileChild(this.#reader.give(node.value, scope));
      return this.kindTest(of, node, node.span);
    }
    if (isSameTest(node)) {
      const left = yield* compileChild(this.#reader.give(node.left, scope));
      const right = yield* compileChild(this.#reader.give(node.right, scope));
      return this.same(left, right, node.operator, node.span);
    }
    return { value: yield* compileChild(this.#reader.give(node, scope)), test: null };
  }
  *logic(node: LogicExpression, scope: Scope): CompileTask<Logic> {
    const { making } = this.#reader;
    const sides = yield* compileChild(this.#sides(node, scope));
    const step = making.add("logic", node.span, { sides });
    making.turn({ kind: "logic", step });
    return step;
  }
  *#sides(whole: Expression, scope: Scope): CompileTask<Sides> {
    const plain = unwrap(whole);
    const node = logicOf(plain);
    if (node === null) return yield* compileChild(this.#plainSide(plain, scope));
    if (node.kind === "unaryExpression")
      return { kind: "not", of: yield* compileChild(this.#sides(node.operand, scope)) };
    const kind = node.operator === "and" ? "and" : "or";
    const parts: Sides[] = [];
    for (const each of chainOf(node)) parts.push(yield* compileChild(this.#sides(each, scope)));
    return { kind, parts };
  }
  *#plainSide(node: Expression, scope: Scope): CompileTask<Sides> {
    const found: { own: Condition | null } = { own: null };
    const plain = this.plain(node, scope);
    const asBoolean = (value: Step): void => this.#asBoolean(value, node.span);
    const way = yield* this.#reader.making.wayOf(
      (function* () {
        found.own = yield* compileChild(plain);
        asBoolean(found.own.value);
      })(),
    );
    // (nothing is read of what stands too deep)
    found.own ??= {
      value: this.#reader.making.refuse("a condition that stands too deep", node.span),
      test: null,
    };
    return { kind: "plain", way, ...found.own };
  }

  kindTest(
    of: Step,
    { type, negated }: TypeTestExpression | SwitchTypeTest,
    span: SourceSpan,
  ): Condition {
    const { making } = this.#reader;
    const { kinds } = making.typeOf(type)!;
    const [collection] = kinds.collections;
    const isAnyOfShape = type.kind === "namedType" && collection !== undefined;
    const asks = isAnyOfShape ? Allowed.only(collection.shape) : Allowed.ofKinds(kinds);
    // (a number out of a sum may be a whole one, and what nobody knows may be anything)
    const may = kinds.hasNumber ? OPEN_SIDES.or(Allowed.only("calculated")) : OPEN_SIDES;
    const on = asks.or(may).telling(kinds);
    const off = (kinds.has("calculated") ? asks : asks.and(Allowed.not("calculated"))).opposite;
    const says = negated ? { onTrue: off, onFalse: on } : { onTrue: on, onFalse: off };
    const value = making.add("kindTest", span, { of, asks, isNegated: negated, says });
    return { value, test: testOf(of, says) };
  }
  same(left: Step, right: Step, operator: "==" | "!=", span: SourceSpan): Condition {
    const { making } = this.#reader;
    const isEqual = operator === "==";
    const other = isNull(left) ? right : isNull(right) ? left : null;
    if (other !== null) {
      const nothing = nothingIn(making.table);
      const says = isEqual
        ? { onTrue: nothing, onFalse: SOMETHING }
        : { onTrue: SOMETHING, onFalse: nothing };
      const value = making.add("nullTest", span, { operator, of: other, says });
      return { value, test: testOf(other, says) };
    }
    const value = making.add("same", span, { operator, left, right });
    const tested = isWritten(left) ? right : isWritten(right) ? left : null;
    if (tested?.kind !== "read") return { value, test: null };
    // (what is the same as a text or a number that is written out is not `null`)
    const [onTrue, onFalse] = isEqual ? [SOMETHING, Allowed.all] : [Allowed.all, SOMETHING];
    return { value, test: { tested, onTrue, onFalse } };
  }
}
const isSameTest = (
  node: Expression,
): node is BinaryExpression & { readonly operator: "==" | "!=" } =>
  node.kind === "binaryExpression" && (node.operator === "==" || node.operator === "!=");
const isNull = (step: Step): boolean => step.kind === "literal" && step.value === null;
const isWritten = (step: Step): boolean => step.kind === "literal" && step.value !== null;

/** What the value of `otherwise`, or a test of it, says; an item that is not there counts as `null` there. */
function testOf(of: Step, says: Says): Test | null {
  for (let at = of; at.kind === "part" && at.other === null; at = at.of) at.isTested = true;
  return of.kind === "read" || of.kind === "part" ? { tested: of, ...says } : null;
}
const nothingIn = (table: KindTable): Allowed =>
  OPEN_SIDES.or(Allowed.only("null")).telling(table.of("null"));
export const nothingTest = (of: Step, table: KindTable): Test | null =>
  testOf(of, { onTrue: nothingIn(table), onFalse: SOMETHING });

/** `a and b and c` as its parts: such a chain may be as long as a list, and nests in the syntax. */
function chainOf(node: BinaryExpression): readonly Expression[] {
  const { operator } = node;
  const parts: Expression[] = [];
  let at: Expression = node;
  while (at.kind === "binaryExpression" && at.operator === operator) {
    parts.push(at.right);
    at = unwrap(at.left);
  }
  return [at, ...parts.reverse()];
}
