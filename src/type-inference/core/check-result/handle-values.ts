// The known values a handle's own property cannot hold, by `HANDLE_MEMBERS`, and a timer's `display:` as it starts:
// compile errors with the sentence of the run's check (V30 §22, §27); a value not known keeps that check alone.

import type { Expression } from "../../../ast.js";
import { HANDLE_MEMBERS, type HandleDomain, type HandleKind } from "../../../handle-members.js";
import { isTimerDisplay, timerDisplayMessage } from "../../../handle-rules.js";
import { describeShownValue, shownChoice } from "../../../runtime/values/value-types.js";
import type { KnownValue } from "../../../static-evaluation.js";
import type { StaticErrorRule } from "../result.js";
import type { PropertyStore } from "../slice-syntax/handle-positions.js";
import type { WrittenValue } from "./argument-values.js";

/** The text `value` itself shows; one through a variable may never reach its use (#7439). */
function shownText(written: WrittenValue, value: Expression): string | undefined {
  const text = written(value);
  return typeof text === "string" ? text : undefined;
}

/** The error of the text a timer's `display:` shows that is no display, or `null`. */
export function timerDisplayRule(
  display: Expression,
  written: WrittenValue,
): StaticErrorRule | null {
  const text = shownText(written, display);
  return text === undefined || isTimerDisplay(text)
    ? null
    : { rule: "operand", code: "TSV068", message: timerDisplayMessage(shownChoice(text)) };
}

/**
 * The error of a store's known value outside the property's domain, or `null`: a text the store shows, a known number.
 * None for text added to a timer's in a script that holds a type test, which may keep the timer out (r4-577).
 */
export function handleValueRule(
  { operator, value }: PropertyStore,
  kind: HandleKind,
  domain: HandleDomain,
  known: (expression: Expression) => KnownValue | undefined,
  written: WrittenValue,
  holdsTypeTest: boolean,
): StaticErrorRule | null {
  const { code } = HANDLE_MEMBERS[kind];
  const rule = (message: string): StaticErrorRule => ({ rule: "operand", code, message });
  if (operator !== "=") {
    const appended = kind === "timer" && holdsTypeTest ? undefined : domain.appended;
    return operator === "+=" && appended !== undefined && Boolean(shownText(written, value))
      ? rule(appended)
      : null;
  }
  const given = domain.known === "text" ? shownText(written, value) : known(value);
  // (a value of another type is the type's error)
  if (typeof given !== "string" && typeof given !== "number") return null;
  if ((typeof given === "string") !== (domain.known === "text") || domain.accepts(given))
    return null;
  return rule(
    domain.message(domain.shows === "choice" ? shownChoice(given) : describeShownValue(given)),
  );
}
