// The known values a handle's own property cannot hold, by `HANDLE_MEMBERS`: compile errors with the sentence the
// handle's own check gives when the script runs (V30 §22, §27); a value not known keeps that check alone.

import type { Expression } from "../../../ast.js";
import { staticText } from "../../../expression-children.js";
import { HANDLE_MEMBERS, type HandleDomain, type HandleKind } from "../../../handle-members.js";
import { describeShownValue, shownChoice } from "../../../runtime/values/value-types.js";
import type { KnownValue } from "../../../static-evaluation.js";
import type { StaticErrorRule } from "../result.js";
import type { PropertyStore } from "../slice-syntax/handle-positions.js";

/**
 * The error of a store's known value outside the property's domain, or `null`: a text as written, a number as folded.
 * None for text added to a timer's in a script that holds a type test, which may keep the timer out (r4-577).
 */
export function handleValueRule(
  { operator, value }: PropertyStore,
  kind: HandleKind,
  domain: HandleDomain,
  known: (expression: Expression) => KnownValue | undefined,
  holdsTypeTest: boolean,
): StaticErrorRule | null {
  const { code } = HANDLE_MEMBERS[kind];
  const rule = (message: string): StaticErrorRule => ({ rule: "operand", code, message });
  if (operator !== "=") {
    const appended = kind === "timer" && holdsTypeTest ? undefined : domain.appended;
    return operator === "+=" && appended !== undefined && Boolean(staticText(value))
      ? rule(appended)
      : null;
  }
  const given = domain.known === "text" ? staticText(value) : known(value);
  // (a value of another type is the type's error)
  if (typeof given !== "string" && typeof given !== "number") return null;
  if ((typeof given === "string") !== (domain.known === "text") || domain.accepts(given))
    return null;
  return rule(
    domain.message(domain.shows === "choice" ? shownChoice(given) : describeShownValue(given)),
  );
}
