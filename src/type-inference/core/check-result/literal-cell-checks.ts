import type { Expression } from "../../../ast.js";
import { expressionParts } from "../../../expression-children.js";
import type { AddCheckPlan, TypeCheckPlan, TypePlan } from "../../../plan/model.js";
import type { KnownValue } from "../../../static-evaluation.js";
import type { RuntimeCheckSite } from "../../backend.js";
import type { Answers } from "../answers.js";
import {
  ContractDescriptors,
  type ContractResult,
  type LevelProof,
} from "../contract-descriptors.js";
import { joinSteps } from "../budget.js";
import { REASON } from "../items.js";
import { propertyStep } from "../program.js";
import { provesAtLeastAsStrict } from "./kept-checks.js";
import { outsideItem } from "./insertions.js";
import {
  declarations,
  nodeOf,
  OutsideContract,
  type SliceIndex,
  storedValue,
  unwrap,
} from "./slice-index.js";
import { Contracts } from "./store-contracts.js";

const TYPE_REFUSAL = "a literal cell whose complete type is not established";
const ORDER_REFUSAL = "an expression whose order leaves a literal cell's check no place";
const LITERALS = new Set(["listLiteral", "setLiteral", "dictLiteral", "objectLiteral"]);
/** The value forms a cell's check is carried on (`cellCheck`, lowered with the expression). */
export const CARRIED: ReadonlySet<string> = new Set([
  "identifier",
  "propertyAccessExpression",
  "indexExpression",
  "callExpression",
  "loadExpression",
  "binaryExpression",
  "unaryExpression",
  "unitExpression",
  "angleExpression",
  "stringLiteral",
  "numberLiteral",
  "booleanLiteral",
  "nullLiteral",
  "durationLiteral",
  "regexLiteral",
  "rangeExpression",
  "typeTestExpression",
]);
/** The forms whose evaluation runs a cell's check where V30 §12 puts it on both engines (the region's closed list). */
export const ORDERED: ReadonlySet<string> = new Set([
  "identifier",
  "numberLiteral",
  "booleanLiteral",
  "nullLiteral",
  "durationLiteral",
  "regexLiteral",
  "parenthesizedExpression",
  "listLiteral",
  "setLiteral",
  "dictLiteral",
  "objectLiteral",
  "propertyAccessExpression",
  "indexExpression",
  "binaryExpression",
  "unaryExpression",
  "unitExpression",
  "angleExpression",
  "rangeExpression",
  "typeTestExpression",
]);
/** The reads whose place a cell may be read from (`Answers.at`). */
const CARRIED_READS = new Set(["identifier", "propertyAccessExpression", "indexExpression"]);
/** The operators and forms that read a literal's value without passing a cell on (`lost`'s last case). */
const LOSING = new Set([
  "binaryExpression",
  "unaryExpression",
  "typeTestExpression",
  "rangeExpression",
  "unitExpression",
  "angleExpression",
  "stringLiteral",
]);
/** The scalar constants: a literal of no other values owes no cell's check. */
const CONSTANTS = new Set([
  "numberLiteral",
  "booleanLiteral",
  "nullLiteral",
  "durationLiteral",
  "regexLiteral",
]);
/** The methods a call on a collection literal may make in such a region (`ORDERED`'s list for a call). */
export const ORDERED_METHODS: ReadonlySet<string> = new Set([
  "contains",
  "get",
  "union",
  "intersection",
  "difference",
]);

/**
 * A cell's place in its parent: a step of the parent's value, `""` for a parent that passes the value on whole, `null`
 * for one that reads it otherwise (a member, an operand, an argument, a key).
 */
interface Parent {
  readonly parent: Expression;
  readonly step: string | null;
}

/** What the plan carries for the collection literals' cells (V30 §12, ADR 0021 rules 1.3 and 1.7). */
export interface LiteralCells {
  /** Each unproved cell's check against its complete type, on the cell's own expression. */
  readonly checks: Map<Expression, TypeCheckPlan>;
  /** The regions declined, in source order: each holds a cell, owed or unsettled, that a form loses. */
  readonly refused: OutsideContract[];
}

/** A level the analysis left unsettled: the literal's complete type is not established. */
class Unsettled extends Error {}

/**
 * The one decision for every collection literal: in a region (a source expression and its parts) whose forms are all
 * `ORDERED` and whose owed cells have complete types, each owed cell a form loses (`lost`) gets its check; a region
 * where either fails is declined (at such a cell, or at its form off the list), and a cell no form loses is left as the
 * base plans it.
 */
export function literalCellChecks(
  answers: Answers,
  index: SliceIndex,
  base: ReadonlyMap<RuntimeCheckSite, TypeCheckPlan>,
  fallbacks: ReadonlyMap<Expression, TypeCheckPlan>,
  known: (expression: Expression) => KnownValue | undefined,
  compared: ReadonlyMap<Expression, AddCheckPlan>,
): LiteralCells {
  const literals = index.expressions.filter((expression) => LITERALS.has(expression.kind));
  const nodes = literals.map((expression) => nodeOf(answers, index, expression));
  const contracts = new Contracts(answers, index, declarations(answers, index));
  const unsettledLevel = (): never => {
    throw new Unsettled();
  };
  const fields = new Map<TypePlan, Map<string, TypePlan>>();
  const members = (type: TypePlan): readonly TypePlan[] =>
    type.kind === "union" ? type.members : [type];
  /** The type a check of `type` takes at one step below it, `null` where it checks nothing there. */
  const projected = (type: TypePlan, step: string): TypePlan | null => {
    const parts: TypePlan[] = [];
    for (const member of members(type)) {
      if (
        step === "element" &&
        (member.kind === "list" || member.kind === "set" || member.kind === "dict")
      ) {
        if (member.element !== null) parts.push(member.element);
      } else if (member.kind === "object") {
        let held = fields.get(member);
        if (held === undefined)
          fields.set(
            member,
            (held = new Map(member.properties.map((property) => [property.name, property.type]))),
          );
        const value = held.get(step.startsWith("'") ? step.slice(1) : step);
        if (value !== undefined) parts.push(value);
      }
    }
    return parts.length === 0
      ? null
      : parts.length === 1
        ? parts[0]!
        : { kind: "union", members: parts };
  };
  /**
   * Whether a cell holds no value of outside data where the check of `type` would look: a value of the program's own
   * kinds is the literal's (V30 §12); a read of a written place holds its written type, which every store into it
   * checks (V30 §13), at each level that type writes and its kinds fit (its `null` the owed type keeps or narrows
   * away); a value from outside data, an untyped parameter's or a kind only outside data gives is unproved.
   */
  const proved = (expression: Expression, type: TypePlan): boolean => {
    const node = nodeOf(answers, index, expression);
    const read = CARRIED_READS.has(expression.kind) ? (answers.at(node)?.place ?? null) : null;
    const fits = (tag: string, expected: readonly TypePlan[]): boolean =>
      expected.some(
        (member) => member.kind === tag || (member.kind === "number" && tag === "integer"),
      );
    const pending: { type: TypePlan; path: readonly string[] }[] = [{ type, path: [] }];
    for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
      answers.messageWork(1);
      const expected = members(next.type);
      const admitted =
        read === null ? null : answers.place(read.id, joinSteps(read.path, next.path)).admitted;
      if (admitted?.by === "written") {
        if (!admitted.kinds.every((kind) => kind === "null" || fits(kind, expected))) return false;
      } else {
        const value = answers.valueAt(node, next.path);
        // (below the cell, no value is a part the value lacks, as a record without the property)
        if (value.items.length === 0 && next.path.length === 0) return false;
        // (an `unknown` only for a property a record lacks holds nothing: `REASON.missing`)
        for (const item of value.items)
          if (
            (item.tag === "unknown" && (item.reasons & ~REASON.missing) !== 0) ||
            item.untypedParameter ||
            item.extOnly
          )
            return false;
      }
      for (const member of expected) {
        if (member.kind === "list" || member.kind === "set" || member.kind === "dict") {
          if (member.element !== null)
            pending.push({ type: member.element, path: [...next.path, "element"] });
        } else if (member.kind === "object") {
          for (const property of member.properties)
            pending.push({
              type: property.type,
              path: [...next.path, propertyStep(property.name)],
            });
        }
      }
    }
    return true;
  };
  // (each expression's source parent, with the cell's step where the parent is a literal: SliceIndex makes author
  // arguments separate store roots, the source walk does not)
  const parents = new Map<Expression, Parent>();
  const seen = new Set<Expression>();
  // (an element or property store's target is a place, not one of the index's expressions: its keys are its parts)
  const sources = [...index.expressions];
  for (const statement of index.statements)
    if (
      statement.kind === "assignmentStatement" &&
      (statement.target.kind === "indexExpression" ||
        statement.target.kind === "propertyAccessExpression")
    )
      sources.push(statement.target);
  const toVisit = [...sources];
  for (let expression = toVisit.pop(); expression !== undefined; expression = toVisit.pop()) {
    if (seen.has(expression)) continue;
    seen.add(expression);
    answers.messageWork(1);
    const steps = new Map<Expression, string>();
    if (expression.kind === "listLiteral" || expression.kind === "setLiteral")
      for (const element of expression.elements) steps.set(element, "element");
    else if (expression.kind === "dictLiteral")
      for (const entry of expression.entries) steps.set(entry.value, "element");
    else if (expression.kind === "objectLiteral")
      for (const property of expression.properties)
        steps.set(property.value, propertyStep(property.name.name));
    const whole =
      expression.kind === "parenthesizedExpression" ||
      (expression.kind === "binaryExpression" && expression.operator === "otherwise");
    for (const child of expressionParts(expression)) {
      parents.set(child, { parent: expression, step: steps.get(child) ?? (whole ? "" : null) });
      toVisit.push(child);
    }
  }
  // (a list's `+` keeps every element of both sides, a `union` every value up to `==`: what they store holds the cell's
  // value whole)
  for (const expression of seen)
    if (expression.kind === "binaryExpression" && expression.operator === "+") {
      parents.set(expression.left, { parent: expression, step: "" });
      parents.set(expression.right, { parent: expression, step: "" });
    } else if (expression.kind === "callExpression") {
      const callee = expression.callee;
      if (callee.kind !== "propertyAccessExpression" || callee.property.name !== "union") continue;
      parents.set(callee, { parent: expression, step: "" });
      parents.set(callee.object, { parent: callee, step: "" });
      for (const child of expressionParts(expression))
        if (child !== callee) parents.set(child, { parent: expression, step: "" });
    }
  /** The list position a known key is (V30 §13's known-value fold), or `null`. */
  const position = (key: Expression): number | null => {
    const value = known(key);
    return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : null;
  };
  /**
   * Whether `parent`, reading `top`, whose value is `literal`, reads the very cell `child` is: a known index, a known key
   * no later entry's key may equal only at runtime (V30 §40), a property, or a list `get` at a known index (its
   * `default:` passed on whole, `lost`).
   */
  const selects = (
    parent: Expression,
    top: Expression,
    literal: Expression,
    child: Expression,
  ): boolean => {
    if (parent.kind === "indexExpression" && unwrap(parent.object) === unwrap(top)) {
      if (literal.kind === "listLiteral") {
        const at = position(parent.index);
        return at !== null && unwrap(literal.elements[at] ?? literal) === unwrap(child);
      }
      if (literal.kind === "dictLiteral") {
        const key = known(parent.index);
        const at =
          typeof key === "string"
            ? literal.entries.findLastIndex((each) => known(each.key) === key)
            : -1;
        return (
          at !== -1 &&
          literal.entries.slice(at + 1).every((each) => typeof known(each.key) === "string") &&
          unwrap(literal.entries[at]!.value) === unwrap(child)
        );
      }
    }
    if (parent.kind === "propertyAccessExpression" && unwrap(parent.object) === unwrap(top)) {
      if (literal.kind === "objectLiteral") {
        const property = literal.properties.findLast(
          (each) => each.name.name === parent.property.name,
        );
        return property !== undefined && unwrap(property.value) === unwrap(child);
      }
      const call = parents.get(parent)?.parent;
      const first = call?.kind === "callExpression" ? call.arguments[0] : undefined;
      const at = first?.kind === "positionalArgument" ? position(first.value) : null;
      return (
        literal.kind === "listLiteral" &&
        parent.property.name === "get" &&
        at !== null &&
        unwrap(literal.elements[at] ?? literal) === unwrap(child)
      );
    }
    return false;
  };
  /**
   * Whether a form loses a cell's value: walked up through the forms that pass it on whole (literal cells,
   * parentheses, `otherwise`, a literal's `+`, `union`, a `get`'s `default:`, `selects`), it meets a losing one (another
   * cell's selection, a member, a method, an operator, `${…}`); any other form and an `otherwise` the base checks are
   * left as the base plans them.
   */
  const joined = new Set<Expression>();
  const lost = (cell: Expression): boolean => {
    // (the cells passed up, innermost first; `holder`, the expression the value at `top` is)
    const below: Expression[] = [];
    let top = cell;
    let holder = cell;
    for (let up = parents.get(top); up !== undefined; up = parents.get(top)) {
      answers.messageWork(1);
      let parent = up.parent;
      // (an `otherwise` the base checks ends the walk as the base plans it, though its check covers only the right
      // operand: a cell on the left stays unchecked, #4633; any other joins the cell's type with its other side's)
      if (parent.kind === "binaryExpression" && parent.operator === "otherwise") {
        if (fallbacks.has(parent)) return false;
        joined.add(cell);
      }
      const last = below.at(-1);
      if (up.step === null && last !== undefined && selects(parent, top, unwrap(holder), last)) {
        // (a list `get`'s value is its call's)
        if (parent.kind === "propertyAccessExpression" && unwrap(holder).kind === "listLiteral")
          parent = parents.get(parent)!.parent;
        below.pop();
        holder = last;
      } else if (up.step === null) {
        if (parent.kind === "indexExpression" || parent.kind === "propertyAccessExpression")
          return unwrap(parent.object) === unwrap(top);
        if (parent.kind === "callExpression") {
          // (an add comparing its items with its list's, #3706: only a cell holding outside data is lost, so its peers'
          // check runs at the cell; the batch's comparison is the fold's; an add whose own type does not carry it is
          // refused, but for a value a type test proved of a kind the script fixes, which the fold checks)
          if (compared.has(parent)) {
            if (compared.get(parent)!.type === undefined) return false;
            const items = answers.valueAt(nodeOf(answers, index, cell), []).items;
            return items.some(outsideItem);
          }
          const callee = unwrap(parent.callee);
          const isDefault = parent.arguments.some(
            (argument) =>
              argument.kind === "namedArgument" &&
              argument.name.name === "default" &&
              unwrap(argument.value) === unwrap(top),
          );
          if (!(
            isDefault &&
            callee.kind === "propertyAccessExpression" &&
            callee.property.name === "get"
          ))
            return callee.kind === "propertyAccessExpression";
          holder = parent;
        } else return LOSING.has(parent.kind);
      } else {
        // (a `+` keeps the cell whole only as a literal's concatenation; over the cell's own value it computes)
        if (parent.kind === "binaryExpression" && parent.operator === "+" && below.length === 0)
          return true;
        if (up.step !== "") below.push(top);
        holder = parent;
      }
      top = parent;
    }
    return false;
  };
  const losing = new Map<Expression, boolean>();
  const isLost = (cell: Expression): boolean => {
    let answer = losing.get(cell);
    if (answer === undefined) losing.set(cell, (answer = lost(cell)));
    return answer;
  };
  /** Whether an expression is a literal's cell: no literal, under a literal's step through any parentheses. */
  const isCell = (expression: Expression): boolean => {
    if (expression.kind === "parenthesizedExpression" || LITERALS.has(expression.kind))
      return false;
    let up = parents.get(expression);
    while (up !== undefined && up.parent.kind === "parenthesizedExpression") {
      answers.messageWork(1);
      up = parents.get(up.parent);
    }
    return up !== undefined && up.step !== null && up.step !== "" && LITERALS.has(up.parent.kind);
  };
  // (a region where no form loses a cell keeps the base's plan whatever its cells owe, so only the literals of a region
  // where one is lost are proved: the proofs, each cell's levels, are spent only where a check or a refusal may follow)
  const live = new Set<Expression>();
  const proving = new Set<Expression>();
  for (const root of sources) {
    if (parents.has(root)) continue;
    const region = [root];
    let lives = false;
    for (let at = 0; at < region.length; at += 1) {
      const expression = region[at]!;
      answers.messageWork(1);
      if (!lives && isCell(expression) && isLost(expression)) lives = true;
      for (const child of expressionParts(expression)) region.push(child);
    }
    if (!lives) continue;
    live.add(root);
    for (const expression of region) if (LITERALS.has(expression.kind)) proving.add(expression);
  }
  // (each cell's owed type by two answers, which must agree: the literal's own cell, its kinds where it is built
  // (`Answers.literalCell`), and the place a store's check reads the outermost literal's value as (`Contracts.literal`),
  // which types the place as V30 §12 does, a later store's widening included; a cell they disagree on is unsettled)
  const cellDescriptors = new ContractDescriptors<null>(
    {
      level: (id, path): LevelProof => {
        answers.messageWork(1);
        if (path.length === 0)
          return {
            by: "decided",
            tags: answers.valueAt(nodes[id]!, []).items.map((item) => item.tag),
            inherited: false,
            unfinished: false,
          };
        const answer = answers.literalCell(nodes[id]!, path);
        if (answer.kind === "stopped" || answer.kind === "conflict") throw new Unsettled();
        if (answer.kind === "none")
          return { by: "undecided", tags: ["unknown"], inherited: false, unfinished: false };
        return {
          by: "decided",
          tags: answer.nullable ? [...answer.tags, "null"] : answer.tags,
          inherited: false,
          unfinished: false,
        };
      },
      properties: (id, path) => answers.valueAt(nodes[id]!, path).properties,
    },
    () => ({ elements: null, field: () => null, order: (names) => [...names] }),
    answers.epoch,
  );
  interface Owing {
    readonly owed: Map<Expression, TypePlan>;
    readonly unsettled: Set<Expression>;
    readonly uncarried: Set<Expression>;
  }
  const unsettledLiterals = new Set<Expression>();
  const walk = (literal: Expression, contract: ContractResult | null, into: Owing): void => {
    if (contract === null || contract.state === "lost") {
      unsettledLiterals.add(literal);
      return;
    }
    if (contract.state === "open") return;
    // (a receiving type that differs from the literal's own: which type a cell owes is not settled here)
    const store = index.storeOf(literal);
    const receiving =
      store !== undefined && unwrap(storedValue(store)) === literal ? base.get(store) : undefined;
    const differs =
      receiving !== undefined &&
      (!provesAtLeastAsStrict(receiving.type, contract.ref) ||
        !provesAtLeastAsStrict(contract.ref, receiving.type));
    const pending: { expression: Expression; type: TypePlan }[] = [
      { expression: literal, type: contract.ref },
    ];
    for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
      answers.messageWork(1);
      const expression = unwrap(next.expression);
      switch (expression.kind) {
        case "listLiteral":
        case "setLiteral": {
          const type = projected(next.type, "element");
          if (type !== null)
            for (const child of expression.elements) pending.push({ expression: child, type });
          break;
        }
        case "dictLiteral": {
          const type = projected(next.type, "element");
          if (type !== null)
            for (const entry of expression.entries) pending.push({ expression: entry.value, type });
          break;
        }
        case "objectLiteral":
          for (const property of expression.properties) {
            const type = projected(next.type, propertyStep(property.name.name));
            if (type !== null) pending.push({ expression: property.value, type });
          }
          break;
        default: {
          if (proved(expression, next.type)) break;
          if (differs) into.unsettled.add(expression);
          else if (!CARRIED.has(expression.kind)) into.uncarried.add(expression);
          const old = into.owed.get(expression);
          if (old === undefined || !provesAtLeastAsStrict(old, next.type))
            into.owed.set(expression, next.type);
        }
      }
    }
  };
  /** Whether every value of a literal, in it and its literals, is a scalar constant: no cell of it can be owed. */
  const constantsOnly = (literal: Expression): boolean => {
    const pending = [literal];
    for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
      answers.messageWork(1);
      const expression = unwrap(next);
      if (expression.kind === "listLiteral" || expression.kind === "setLiteral")
        for (const element of expression.elements) pending.push(element);
      else if (expression.kind === "dictLiteral")
        for (const entry of expression.entries) pending.push(entry.value);
      else if (expression.kind === "objectLiteral")
        for (const property of expression.properties) pending.push(property.value);
      else if (
        !CONSTANTS.has(expression.kind) &&
        !(
          expression.kind === "stringLiteral" &&
          expression.parts.every((part) => part.kind === "stringText")
        )
      )
        return false;
    }
    return true;
  };
  const own: Owing = { owed: new Map(), unsettled: new Set(), uncarried: new Set() };
  const placed: Owing = { owed: new Map(), unsettled: new Set(), uncarried: new Set() };
  // (a literal, or one in its cells, that an add compares with its list's items (`compared`, #3706): its list's place
  // is settled per run, so its cells owe the literal's own type alone, its peers', V30 §12 and r4-480)
  const peers: Owing = { owed: new Map(), unsettled: new Set(), uncarried: new Set() };
  // (the expressions in source order, a literal before those inside it: the innermost first, so that a deep literal's
  // cell reads the answers below it the admission already holds, and no read recurses through every level)
  for (let id = literals.length - 1; id >= 0; id -= 1) {
    const literal = literals[id]!;
    if (!proving.has(literal) || constantsOnly(literal)) continue;
    const settled = <T>(answer: () => T): T | null => {
      try {
        return answer();
      } catch (error) {
        if (!(error instanceof Unsettled)) throw error;
        return null;
      }
    };
    // (a literal inside another's cell takes its place's type from the outermost one: one element type, rule 1.3)
    let up = parents.get(literal);
    while (up !== undefined && up.parent.kind === "parenthesizedExpression")
      up = parents.get(up.parent);
    let above = up;
    while (
      above !== undefined &&
      (above.parent.kind === "parenthesizedExpression" ||
        (above.step !== null && above.step !== "" && LITERALS.has(above.parent.kind)))
    ) {
      answers.messageWork(1);
      above = parents.get(above.parent);
    }
    const alone = above !== undefined && compared.has(above.parent);
    walk(
      literal,
      settled(() => cellDescriptors.result(id, [], null, unsettledLevel)),
      alone ? peers : own,
    );
    if (up !== undefined && up.step !== null && up.step !== "" && LITERALS.has(up.parent.kind))
      continue;
    if (alone) continue;
    walk(
      literal,
      settled(() => contracts.literal(literal, unsettledLevel)),
      placed,
    );
  }
  const owed = new Map<Expression, TypePlan>(peers.owed);
  const unsettledCells = new Set<Expression>([
    ...own.unsettled,
    ...placed.unsettled,
    ...peers.unsettled,
  ]);
  const uncarried = new Set<Expression>([
    ...own.uncarried,
    ...placed.uncarried,
    ...peers.uncarried,
  ]);
  for (const expression of new Set([...own.owed.keys(), ...placed.owed.keys()])) {
    const [a, b] = [own.owed.get(expression), placed.owed.get(expression)];
    if (
      a !== undefined &&
      b !== undefined &&
      provesAtLeastAsStrict(a, b) &&
      provesAtLeastAsStrict(b, a)
    )
      owed.set(expression, b);
    else unsettledCells.add(expression);
  }
  for (const expression of uncarried) unsettledCells.delete(expression);
  // (ruling 45601 on #4461: the two answers read one analysis of the peers, so a cell's type is trusted only where every
  // other value of its outermost literal states its type in the source, `stated`; any other cell is unsettled, #4551)
  const results = new Map<string, boolean>();
  for (const statement of index.statements)
    if (statement.kind === "functionDeclaration")
      results.set(
        statement.name.name,
        !results.has(statement.name.name) && statement.returnTypeAnnotation !== null,
      );
  const stated = (value: Expression): boolean => {
    answers.messageWork(1);
    const expression = unwrap(value);
    switch (expression.kind) {
      case "numberLiteral":
      case "booleanLiteral":
      case "nullLiteral":
      case "durationLiteral":
      case "regexLiteral":
        return true;
      case "stringLiteral":
        return expression.parts.every((part) => part.kind !== "stringInterpolation");
      case "unaryExpression":
        return expression.operator !== "not" && unwrap(expression.operand).kind === "numberLiteral";
      case "identifier":
      case "propertyAccessExpression":
      case "indexExpression": {
        const place = answers.at(nodeOf(answers, index, expression))?.place;
        return (
          place !== null &&
          place !== undefined &&
          answers.place(place.id, place.path).admitted.by === "written"
        );
      }
      case "callExpression": {
        const callee = unwrap(expression.callee);
        return callee.kind === "identifier" && results.get(callee.name) === true;
      }
      default:
        return false;
    }
  };
  const outermost = (cell: Expression): Expression => {
    let top = cell;
    for (let up = parents.get(top); up !== undefined; up = parents.get(top)) {
      answers.messageWork(1);
      if (
        up.parent.kind === "parenthesizedExpression" ||
        (up.step !== null && up.step !== "" && LITERALS.has(up.parent.kind))
      )
        top = up.parent;
      else break;
    }
    return top;
  };
  const unstated = new Map<Expression, Set<Expression>>();
  const unstatedOf = (literal: Expression): Set<Expression> => {
    let found = unstated.get(literal);
    if (found !== undefined) return found;
    unstated.set(literal, (found = new Set()));
    const pending = [literal];
    for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
      const expression = unwrap(next);
      // (no argument spread: a literal's width is the source's)
      if (expression.kind === "listLiteral" || expression.kind === "setLiteral")
        for (const element of expression.elements) pending.push(element);
      else if (expression.kind === "dictLiteral")
        for (const entry of expression.entries) pending.push(entry.value);
      else if (expression.kind === "objectLiteral")
        for (const property of expression.properties) pending.push(property.value);
      else if (!stated(expression)) found.add(expression);
    }
    return found;
  };
  for (const cell of owed.keys()) {
    const others = unstatedOf(outermost(cell));
    if (others.size > (others.has(cell) ? 1 : 0)) {
      owed.delete(cell);
      unsettledCells.add(cell);
    }
  }
  const checks = new Map<Expression, TypeCheckPlan>();
  const refused: OutsideContract[] = [];
  for (const root of sources) {
    if (!live.has(root)) continue;
    const region = [root];
    let outside: Expression | undefined;
    const below = new Map<Expression, Expression>();
    const cells: Expression[] = [];
    let unsettled = false;
    for (let at = 0; at < region.length; at += 1) {
      const expression = region[at]!;
      answers.messageWork(1);
      const parent = parents.get(expression)?.parent;
      const key =
        parent === undefined
          ? undefined
          : (below.get(parent) ??
            (parent.kind === "indexExpression" && parent.index === expression
              ? parent
              : undefined));
      if (key !== undefined) below.set(expression, key);
      if (unsettledLiterals.has(expression)) unsettled = true;
      if (unsettledCells.has(expression)) {
        unsettled = true;
        cells.push(expression);
      }
      if (owed.has(expression)) {
        cells.push(expression);
        if (key !== undefined) outside ??= key;
      }
      if (uncarried.has(expression)) {
        cells.push(expression);
        outside ??= expression;
      }
      let ordered = ORDERED.has(expression.kind);
      if (expression.kind === "stringLiteral")
        ordered = expression.parts.every((part) => part.kind !== "stringInterpolation");
      if (expression.kind === "callExpression") {
        const callee = unwrap(expression.callee);
        ordered =
          // (an add that compares its batch with its list's items (#3706): its receiver a `let`'s name, its one argument
          // evaluated whole before it adds)
          compared.has(expression) ||
          (callee.kind === "propertyAccessExpression" &&
            ORDERED_METHODS.has(callee.property.name) &&
            LITERALS.has(unwrap(callee.object).kind));
      }
      if (!ordered) outside ??= expression;
      for (const child of expressionParts(expression)) region.push(child);
    }
    if (cells.length === 0 && !unsettled) continue;
    // (a cell no form loses keeps what the base plans for it; one lost past an `otherwise` has the type it joins with
    // the other side, which neither answer gives)
    const lostCells = cells.filter((cell) => isLost(cell));
    const settled = !unsettled && lostCells.every((cell) => !joined.has(cell));
    if (outside === undefined && settled) {
      for (const cell of lostCells)
        checks.set(cell, { type: owed.get(cell)!, place: "this literal cell" });
      continue;
    }
    const open = lostCells.sort((a, b) => a.span.start.offset - b.span.start.offset)[0];
    if (open === undefined) continue;
    refused.push(
      !settled || outside === undefined
        ? new OutsideContract(open, TYPE_REFUSAL)
        : new OutsideContract(outside, ORDER_REFUSAL),
    );
  }
  refused.sort(
    (a, b) =>
      index.fileOf(a.expression) - index.fileOf(b.expression) ||
      a.expression.span.start.offset - b.expression.span.start.offset,
  );
  return { checks, refused };
}
