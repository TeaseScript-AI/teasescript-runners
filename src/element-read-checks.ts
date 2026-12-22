// The element reads the compiler knows fail (V30 §16, §40), decided once for both type checkers: `.first`, `.last` or
// `.random` of a list or set whose known value is empty, and a key a dict literal certainly lacks. Every other read keeps
// the runtime's check (TSR018, TSR019, TSR061).

import type { Expression, PropertyAccessExpression } from "./ast.js";
import { missingKeyMessage } from "./dict-operations.js";
import { unwrap } from "./expression-children.js";
import { emptyListPropertyFailure, listProperty, type ElementProperty } from "./list-methods.js";
import { expressionLabel, type Known } from "./operation-check-support.js";
import { messageText } from "./runtime/values/text-length.js";
import { quotedText } from "./runtime/values/value-text.js";
import { staticChoiceValue } from "./static-evaluation.js";

/** The error of `read`, an element's selection, where its receiver's known value is an empty list or set. */
export function emptySelectionMessage(
  read: PropertyAccessExpression,
  known: Known,
): string | undefined {
  const name = read.property.name;
  if (listProperty(name)?.gives !== "element") return undefined;
  const value = known(read.object);
  if (
    typeof value !== "object" ||
    value === null ||
    (value.kind !== "list" && value.kind !== "set") ||
    value.items.length > 0
  )
    return undefined;
  return emptyListPropertyFailure(
    // EVIDENCE: invariant: the properties that give an element are the names of `ElementProperty`.
    name as ElementProperty,
    value.kind,
    expressionLabel(read.object),
  ).message;
}

/** The error of `key`, read from `dict`, where `dict` is a dict literal that certainly lacks it (see `MissingKey`). */
export function missingLiteralKeyMessage(dict: Expression, key: Expression): string | undefined {
  const literal = unwrap(dict);
  const text = staticChoiceValue(key)?.value;
  if (literal.kind !== "dictLiteral" || typeof text !== "string") return undefined;
  const keys = literal.entries.map((entry) => staticChoiceValue(entry.key)?.value);
  if (!keys.every((written) => typeof written === "string" && written !== text)) return undefined;
  return missingKeyMessage(
    quotedText(messageText(text)),
    expressionLabel(dict),
    expressionLabel(key),
  );
}
