import { constantWriteMessage, type ConstantWrite } from "../../../constant-rules.js";
import { hasIdentity, valueKindOf } from "../../../values/value-kinds.js";
import { fault } from "../../errors.js";
import type { SourceSpan } from "../../expression-rules/support.js";
import { toCanonical } from "../values/codec.js";
import { isNativeComposite, type NativeValue } from "../values/native-value.js";
import type { PendingReference } from "./prepared-references.js";

/**
 * Stops a write through a constant whose value's kind the compiler could not tell (V30 §12), before it changes
 * `object`: it goes on only where `object` is a speaker or a handle, or its path, `reference`, reached a speaker, whose
 * own data any name for it may change. A handle's properties hold no value to change below it (`HandleProperty`).
 */
export function refuseConstantWrite(
  write: ConstantWrite,
  object: NativeValue,
  reference: PendingReference | undefined,
  span: SourceSpan,
): void {
  if (reference !== undefined && reference.speaker !== null) return;
  if (!isNativeComposite(object) && hasIdentity(valueKindOf(toCanonical(object)))) return;
  throw fault("TSV004", constantWriteMessage(write), span);
}
