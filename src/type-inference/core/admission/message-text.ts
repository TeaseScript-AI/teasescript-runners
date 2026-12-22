// Which stores into a message's `text` are judged as stores into a place declared `string`
// (docs/specifications/type-inference-accepted-record/admission.md#r4-524).

import type { AssignmentStatement, Expression, PropertyAccessExpression } from "../../../ast.js";
import { unwrap } from "../../../expression-children.js";
import type { Admission } from "../admission.js";
import type { Definition } from "../definitions.js";
import { withoutEmpty } from "../exact-path.js";
import type { FlowNode } from "../flow-graph.js";
import type { ItemTag } from "../items.js";
import { siteKey } from "../program.js";
import { handlesAlone, messageStore, shownText } from "../slice-syntax/handle-positions.js";

/** A store with `=` or `+=` into a message's `text`, as its statement writes it. */
export type TextStore = AssignmentStatement & { readonly target: PropertyAccessExpression };

/** The kinds of an expression's value at its own node, as `Answers.at` gives them to the route's screen. */
function kindsAt(admission: Admission, file: number, expression: Expression): readonly ItemTag[] {
  const { program, values } = admission.pass;
  const inner = unwrap(expression);
  const site = { file, start: inner.span.start.offset, end: inner.span.end.offset };
  const node = program.exprAt(site);
  const value = program.placeBySite.get(siteKey(site));
  if (node === null || value === undefined) return [];
  return withoutEmpty(admission.run(values.valueItems(value, node, []))).map((item) => item.tag);
}

/**
 * The statement of `d` where r4-524 judges it, else `null`: its statement's own `=` or `+=` store into `text`, whose
 * receiver's kinds there are message handles and nothing else but `null`, and whose value's kinds there are not all
 * text. `asking` is called once the store qualifies by its form, before its kinds are asked.
 */
export function judgedTextStore(
  admission: Admission,
  d: Definition,
  asking?: (node: FlowNode) => void,
): TextStore | null {
  if (d.kind !== "whole" || d.path.at(-1) !== "text") return null;
  const statement = d.node.statement;
  if (statement === undefined || !messageStore(statement)) return null;
  asking?.(d.node);
  if (!handlesAlone(kindsAt(admission, d.node.file, statement.target.object))) return null;
  if (shownText(kindsAt(admission, d.node.file, statement.value))) return null;
  return statement;
}
