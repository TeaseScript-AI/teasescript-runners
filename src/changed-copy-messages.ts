import type { Expression } from "./ast.js";
import { enumCopyAdvice } from "./constant-rules.js";
import { dictProperty } from "./dict-operations.js";
import { unwrap } from "./expression-children.js";
import { expressionLabel } from "./operation-check-support.js";
import { enumUseOf } from "./operation-checks.js";
import type { StaticType } from "./static-types.js";

// TSV067's sentences (V30 §16, copies): a change of a value no variable holds is lost with it.

/**
 * The message for a change of `changed` that lands in `copy`, a value no variable holds. For a call, such as `obj()`,
 * it shows how to keep the value in a variable named by the call's first letter and change it there, as in `o.n`.
 */
export function changedCopyMessage(changed: Expression, copy: Expression): string {
  const callee = copy.kind === "callExpression" ? expressionLabel(copy.callee) : null;
  if (copy.kind !== "callExpression" || callee === null)
    return "This changes a copy that no variable holds, so the change is lost. Store the value in a variable first, then change the variable.";
  const call = `${callee}(${copy.arguments.length > 0 ? "..." : ""})`;
  const initial = callee
    .slice(callee.lastIndexOf(".") + 1)
    .charAt(0)
    .toLowerCase();
  const name = /^[a-z]$/.test(initial) && initial !== callee ? initial : "value";
  const steps: string[] = [];
  for (let node = changed; node !== copy;) {
    if (node.kind === "parenthesizedExpression") node = node.expression;
    else if (node.kind === "propertyAccessExpression") {
      steps.push(`.${node.property.name}`);
      node = node.object;
    } else if (node.kind === "indexExpression") {
      const index = unwrap(node.index);
      steps.push(
        `[${index.kind === "numberLiteral" ? index.raw : index.kind === "identifier" ? index.name : "..."}]`,
      );
      node = node.object;
    } else break;
  }
  return `This changes a copy that no variable holds: '${call}' gives a new value each time, so the change is lost. Store it in a variable first, as in 'let ${name} = ${call}', then change '${name}${steps.reverse().join("")}'.`;
}

/**
 * The message for a change of the value that `read`, a property of a value of kind `owner`, computes when it is read,
 * such as `d.values`: it names where to make the change instead.
 */
export function computedCopyMessage(
  read: Extract<Expression, { kind: "propertyAccessExpression" }>,
  owner: StaticType["kind"],
): string {
  const name = read.property.name;
  const receiver =
    expressionLabel(read.object) ?? (owner === "dict" || owner === "set" ? owner : "value");
  const property = `'${receiver}.${name}'`;
  const lost = `This changes a copy that no variable holds: ${property}`;
  const used = enumUseOf(read);
  if (used !== undefined)
    return `${lost} gives a new value each time, so the change is lost. ${enumCopyAdvice(used.name)}`;
  if (owner === "set")
    return `${lost} gives a copy of the member, so the change is lost. To change the set, replace the member: 'let member = ${receiver}.${name}', '${receiver}.remove(member)', then change 'member' and '${receiver}.add(member)'.`;
  const contract = owner === "dict" ? dictProperty(name) : undefined;
  if (contract !== undefined && contract.gives !== "length")
    return `${lost} gives a new list each time, so the change is lost. ${contract.instead(receiver)}`;
  return `${lost} gives a new value each time, so the change is lost. Store it in a variable first, as in 'let value = ${receiver}.${name}', then change the variable.`;
}
