import type { Expression, PropertyAccessExpression, Statement } from "./ast.js";
import { unwrap } from "./expression-children.js";

/**
 * The properties that the key of a `save`, a `delete` or a `load` reads because it has no quotes, as `player.score.week`
 * reads `week` and `score` (V30 §25). None where the key is built from a property, as `"slot." + player.slot`.
 */
export function storageKeyReads(node: Statement | Expression): readonly PropertyAccessExpression[] {
  if (
    node.kind !== "saveStatement" &&
    node.kind !== "deleteStatement" &&
    node.kind !== "loadExpression"
  )
    return [];
  const reads: PropertyAccessExpression[] = [];
  for (let at = unwrap(node.key); at.kind === "propertyAccessExpression"; at = unwrap(at.object))
    reads.push(at);
  return reads;
}
