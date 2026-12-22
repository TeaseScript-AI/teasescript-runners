import { isDictMethod, missingDictMethodMessage } from "../../dict-operations.js";
import { hasListMethod, missingListMethodMessage } from "../../list-methods.js";
import { hasTemporalMethod } from "../../temporal-builtins.js";
import { missingTemporalMember } from "../values/temporal-operations.js";
import { fault, internalFault, RuntimeFault } from "../errors.js";
import { handleMemberMessage, isHandleMethod, handleKindOf } from "../../handle-members.js";
import { missingMemberMessage } from "../values/string-operations.js";
import { isTextMethod, unknownTextMemberMessage } from "../../text-operations.js";
import type { SerializableRuntimeValue } from "../../values/value-shapes.js";
import { isDict, isList, isRange, isSet, isTemporal } from "../../values/value-predicates.js";
import { type SourceSpan } from "./support.js";

/** `TSR002`: an assignment to a name the plan does not declare. */
export function assignedUndeclared(name: string, span: SourceSpan): RuntimeFault {
  return fault(
    "TSR002",
    internalFault(`The plan assigns to '${name}' but does not declare it.`),
    span,
  );
}

/**
 * `TSR034`: an assignment to a speaker's own global, which names it for the whole session; the compiler rejects it
 * (TSV004).
 */
export function assignedSpeaker(name: string, span: SourceSpan): RuntimeFault {
  return fault(
    "TSR034",
    internalFault(
      `The plan assigns to speaker '${name}', whose name always refers to that speaker.`,
    ),
    span,
  );
}

export function validateCallReceiver(
  receiver: SerializableRuntimeValue,
  method: string,
  span: SourceSpan,
): void {
  const handle = handleKindOf(receiver);
  if (handle !== null) {
    if (!isHandleMethod(handle, method))
      throw fault("TSR016", handleMemberMessage(handle, method, "call"), span);
    return;
  }
  if (typeof receiver === "string") {
    if (!isTextMethod(method))
      throw fault("TSR016", unknownTextMemberMessage(method, "method"), span);
    return;
  }
  if (isTemporal(receiver)) {
    if (!hasTemporalMethod(receiver.kind, method))
      throw fault("TSR016", missingTemporalMember(receiver, method, "method", null), span);
    return;
  }
  // The method's name is compared first: both tests are pure, and most names are not `toList`.
  if (method === "toList" && isRange(receiver)) return;
  const kind = isDict(receiver)
    ? "dict"
    : isList(receiver)
      ? "list"
      : isSet(receiver)
        ? "set"
        : null;
  if (kind === null) throw fault("TSR016", missingMemberMessage(receiver, method, "method"), span);
  validateCollectionReceiver(kind, method, span);
}

/** `validateCallReceiver`'s check of a list, set or dict receiver (`kind`): `TSR016` unless it has the method. */
export function validateCollectionReceiver(
  kind: "list" | "set" | "dict",
  method: string,
  span: SourceSpan,
): void {
  if (kind === "dict") {
    if (!isDictMethod(method)) throw fault("TSR016", missingDictMethodMessage(method), span);
    return;
  }
  if (!hasListMethod(kind, method))
    throw fault("TSR016", missingListMethodMessage(kind, method), span);
}
