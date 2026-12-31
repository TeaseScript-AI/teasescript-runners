// What a start value uses that it may not, by the kinds its answers give (`startValueUses`, TSV055), and a global's start
// value refused by name past the analysis by the type its startup check enforces (`startValueRefusal`).
import type { Expression, GlobalStatement, Statement } from "../../../ast.js";
import { expressionChildren } from "../../../expression-children.js";
import { listDraw } from "../../../list-methods.js";
import type { TypePlan, TypePlanName } from "../../../plan/model.js";
import { startValueOwner, type StartValueUse } from "../../../start-value-rules.js";
import { writtenConstant } from "../../../written-constant.js";
import type { Answers } from "../answers.js";
import type { ItemTag } from "../items.js";
import type { SourceSite } from "../../graph.js";
import type { StaticDiagnostic } from "../result.js";
import { parkedOperandError } from "./parked-faults.js";
import {
  nodeOf,
  OutsideContract,
  PART_CHECK_AT_START,
  type SliceIndex,
  unwrap,
} from "./slice-index.js";

/**
 * V30 §12's `TSV055` at each random selection of a start value, a global's or a speaker property's: `.random` of a value
 * the answers prove a list or set, a literal included, and a value they prove a list shown in `${…}` (#5939). A value
 * they do not prove so compiles under this rule: it keeps V30's warning where it is outside data, and the runtime's
 * `TSR067` check where it selects at random when the script runs.
 */
export function startValueUses(answers: Answers, index: SliceIndex): StaticDiagnostic[] {
  // (asked only of a shown value and a property's receiver, which the slice indexes, never of a callee)
  const proved = (expression: Expression, ...tags: readonly ItemTag[]): boolean => {
    const items = answers.at(nodeOf(answers, index, expression))?.items;
    return items !== undefined && items.length > 0 && items.every(({ tag }) => tags.includes(tag));
  };
  const found: StaticDiagnostic[] = [];
  const use = (statement: Statement, at: Expression, used: StartValueUse): void => {
    if (statement.kind !== "globalStatement" && statement.kind !== "speakerDeclaration") return;
    found.push({
      class: "compile-error",
      kind: "static",
      code: "TSV055",
      site: index.site(at),
      at,
      rule: { rule: "start-value", owner: startValueOwner(statement), use: used },
    });
  };
  for (const statement of index.statements) {
    const pending: Expression[] =
      statement.kind === "globalStatement"
        ? [statement.initial]
        : statement.kind === "speakerDeclaration"
          ? statement.properties.map((property) => property.value).reverse()
          : [];
    for (let node = pending.pop(); node !== undefined; node = pending.pop()) {
      answers.messageWork(1);
      if (node.kind === "stringLiteral")
        for (const part of node.parts)
          if (part.kind === "stringInterpolation" && proved(part.expression, "list"))
            use(statement, part.expression, { kind: "shownList" });
      if (
        node.kind === "propertyAccessExpression" &&
        listDraw(node.property.name, "property") !== undefined &&
        proved(node.object, "list", "set")
      )
        use(statement, node, { kind: "random" });
      const children = expressionChildren(node);
      for (let at = children.length - 1; at >= 0; at -= 1) pending.push(children[at]!);
    }
  }
  return found;
}

/**
 * The first global's start value the slice refuses by name, else `null`: one of more than literals with no `enforced`
 * type, or one that leaves a part open (#4156 step 4 checks parts): the startup check's, or where the plan has none, the
 * type the analysis proved the value fits. Not one with an operand's error (`errors`) inside that leaves the script no
 * plan, which is told instead; one that rule 1.11 parks leaves the plan, and with it the refusal.
 */
export function startValueRefusal(
  answers: Answers,
  index: SliceIndex,
  errors: ReadonlyMap<Expression, readonly { readonly site: SourceSite }[]>,
  enforced: (global: GlobalStatement) => TypePlan | null,
): OutsideContract | null {
  const erred = new Set(
    [...errors].flatMap(([operand, found]) =>
      found.some(({ site }) => !parkedOperandError(answers, index, operand, site))
        ? [index.storeOf(operand)]
        : [],
    ),
  );
  for (const statement of index.statements) {
    // (nothing sets the constant of an enum: the plan has its data where it is read, `bindEnums`)
    if (statement.kind !== "globalStatement" || statement.ofEnum !== undefined) continue;
    if (erred.has(statement) || ofLiterals(answers, statement.initial)) continue;
    const type = enforced(statement);
    if (type === null || leavesPartOpen(answers, type))
      return new OutsideContract(statement.initial, PART_CHECK_AT_START);
  }
  return null;
}

/** Whether `node` is the data of an enum or a property below it. */
function isEnumData(answers: Answers, node: Expression): boolean {
  for (let at = node; ; at = unwrap(at.object)) {
    answers.messageWork(1);
    if (at.kind === "identifier") return at.ofEnum !== undefined;
    if (at.kind !== "propertyAccessExpression") return false;
    if (at.ofEnum !== undefined) return true;
  }
}

/**
 * Whether a start value is written of constants alone (`writtenConstant`): one, `script("…")`, or a list, set, dict or
 * object literal of such, with parentheses anywhere. An enum's data is, as is a property of it.
 */
function ofLiterals(answers: Answers, value: Expression): boolean {
  const pending: Expression[] = [value];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    if (writtenConstant(next, () => answers.messageWork(1)) !== null) continue;
    // (the parentheses opened here are among the expressions charged above)
    const node = unwrap(next);
    if (isEnumData(answers, node)) continue;
    switch (node.kind) {
      case "callExpression": {
        const path = node.arguments[0];
        if (
          node.callee.kind !== "identifier" ||
          node.callee.name !== "script" ||
          node.arguments.length !== 1 ||
          path?.kind !== "positionalArgument" ||
          unwrap(path.value).kind !== "stringLiteral"
        )
          return false;
        pending.push(path.value);
        continue;
      }
      case "listLiteral":
      case "setLiteral":
        // (one at a time: a literal's elements are never spread into arguments, whose count the engine bounds)
        for (const element of node.elements) pending.push(element);
        continue;
      case "dictLiteral":
        for (const entry of node.entries) pending.push(entry.key, entry.value);
        continue;
      case "objectLiteral":
        for (const property of node.properties) pending.push(property.value);
        continue;
      default:
        return false;
    }
  }
  return true;
}

/**
 * Whether a check's type leaves a part open at some level: an object, which checks only the properties a value has, or a
 * list, set or dict whose element it does not check.
 */
function leavesPartOpen(answers: Answers, type: TypePlan): boolean {
  const pending: TypePlan[] = [type];
  for (let at = pending.pop(); at !== undefined; at = pending.pop()) {
    answers.messageWork(1);
    switch (at.kind) {
      case "object":
        return true;
      case "list":
      case "set":
      case "dict":
        if (at.element === null) return true;
        pending.push(at.element);
        break;
      case "union":
        for (const member of at.members) pending.push(member);
        break;
      default: {
        // (a name is a type without parts; a new shape of `TypePlan` fails here)
        const named: TypePlanName = at.kind;
        void named;
      }
    }
  }
  return false;
}
