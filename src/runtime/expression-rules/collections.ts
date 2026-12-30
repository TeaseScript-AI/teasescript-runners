import { fault } from "../errors.js";
import { unknownNamedArgumentMessage } from "../../argument-rules.js";
import {
  hasListMethod,
  LIST_METHODS,
  listMethod,
  listMethodNames,
  missingListMethodMessage,
  type ListKind,
  type ListMethod,
  type MethodOf,
} from "../../list-methods.js";
import { rangeListLengthProblem } from "../values/collection-operations.js";
import { rangeLength } from "../../range-checks.js";
import { methodArgumentCountMessage, takesArgumentCount } from "../../text-operations.js";
import type {
  SerializableRuntimeList,
  SerializableRuntimeRange,
} from "../../values/value-shapes.js";
import { type SourceSpan, assertIntegerRange } from "./support.js";

/**
 * The checks of a call of the method `name` of a list or set (`kind`) that do not read the receiver, in this order:
 * a named argument it does not take (`TSR015`), a method the kind does not have (`TSR016`), then the count of
 * positional arguments (`TSR028`); `get` checks its own names and count. After it, `name` is a method of `kind`.
 */
export function checkCollectionMethod<Kind extends ListKind>(
  kind: Kind,
  name: string,
  positional: number,
  named: Readonly<Record<string, unknown>>,
  span: SourceSpan,
): asserts name is MethodOf<Kind> {
  const contract = listMethod(name);
  const taken = contract === undefined ? [] : listMethodNames(contract);
  const unknown = Object.keys(named).find((given) => !taken.includes(given));
  if (unknown !== undefined && contract?.named === undefined)
    throw fault("TSR015", unknownNamedArgumentMessage(name, unknown, taken), span);
  if (!hasListMethod(kind, name)) throw fault("TSR016", missingListMethodMessage(kind, name), span);
  const method: ListMethod = LIST_METHODS[name];
  if (method.named === undefined && !takesArgumentCount(method, positional))
    throw fault("TSR028", methodArgumentCountMessage(method, positional), span);
}

/**
 * `range.toList()` (V30 §6): the whole numbers of the range as a new list, in order, as `for` goes through them, and at
 * most `MAX_COLLECTION_LENGTH` of them, checked before any is added. The list is new and nothing else holds its
 * numbers, so it takes them without a copy.
 */
export function rangeList(
  range: SerializableRuntimeRange,
  span: SourceSpan,
): SerializableRuntimeList {
  assertIntegerRange(range, "toList()", span);
  const tooLong = rangeListLengthProblem(range.start, range.end, range.inclusive);
  if (tooLong !== null) throw fault("TSR045", tooLong, span);
  const items: number[] = [];
  for (let position = 0, length = rangeLength(range); position < length; position += 1)
    items.push(range.start + position);
  return { kind: "list", items };
}
