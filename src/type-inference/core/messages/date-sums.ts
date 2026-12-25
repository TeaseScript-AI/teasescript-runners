import { VALUE_KINDS } from "../../../values/value-kinds.js";
import type { ItemTag } from "../items.js";
import type { DiagnosticRule } from "../result.js";

// A sum of a date or a moment that lacks its unit, or that starts with the amount (V30 §35). The examples are fixed: no
// fact here proves the creator's own operands in the operation's place.

type OperatorRule = Extract<DiagnosticRule, { rule: "operator" }>;
type Moment = "date" | "datetime" | "absoluteDateTime";
type Amount = "number" | "duration" | "calendarDuration";

const AMOUNTS: Partial<Record<ItemTag, Amount>> = {
  integer: "number",
  number: "number",
  duration: "duration",
  calendarDuration: "calendarDuration",
};

const calendarUnits = (operator: string, order: string): string =>
  `${order}A date moves only by calendar units, as in 'getDate() ${operator} 3 calendar days'.`;

/**
 * How each date or moment moves by an amount. `order`: the sentence that puts the date or moment first, for an amount
 * written before it; a duration or a calendar duration is asked for only there.
 */
const ROUTES: Record<Moment, Record<Amount, (operator: string, order: string) => string>> = {
  date: {
    number: calendarUnits,
    duration: calendarUnits,
    calendarDuration: () => "Write the date first, as in 'getDate() + 1 calendar day'.",
  },
  datetime: {
    number: (operator, order) =>
      `${order}A date and time moves by calendar units, as in 'getDateTime() ${operator} 3 calendar days'. To move a ` +
      "date and time by hours, convert the date and time for the sum, as in " +
      `'(getDateTime().toAbsoluteDateTime() ${operator} 3 h).toDateTime()'.`,
    duration: () =>
      "A date and time has no time zone, so it cannot move by elapsed time. Write the date and time first and convert " +
      "it, as in '(getDateTime().toAbsoluteDateTime() + 2 h).toDateTime()', or use calendar units to keep the clock " +
      "time, as in 'getDateTime() + 1 calendar day'.",
    calendarDuration: () =>
      "Write the date and time first, as in 'getDateTime() + 1 calendar day'.",
  },
  absoluteDateTime: {
    number: (operator, order) =>
      `${order}Give the number a unit, as in 'getAbsoluteDateTime() ${operator} 3 h'.`,
    duration: () =>
      "Write the absolute date and time first, as in 'getAbsoluteDateTime() + 90 min'.",
    calendarDuration: () =>
      "An absolute date and time has no calendar. Write the absolute date and time first and convert it, as in " +
      "'(getAbsoluteDateTime().toDateTime() + 1 calendar day).toAbsoluteDateTime()'.",
  },
};

const isMoment = (kind: ItemTag | undefined): kind is Moment =>
  kind !== undefined && Object.hasOwn(ROUTES, kind);

/** What `read` gives for every one of the kinds, where that is one answer. */
function only<T>(kinds: readonly ItemTag[], read: (kind: ItemTag) => T | undefined): T | undefined {
  const [first, ...others] = new Set(kinds.map(read));
  return others.length === 0 ? first : undefined;
}

/**
 * The fix of a number added to or taken from a date or a moment, and of an amount written before the `+` of one
 * (`beside`), from a space; "" for any other operation, such as `2 h - start`, which no order makes valid.
 */
export function dateSumFix(rule: OperatorRule, kinds: readonly ItemTag[]): string {
  const { operator, pair, beside } = rule;
  if (operator !== "+" && operator !== "-") return "";
  if (!rule.operand) {
    const [moment, other] = pair;
    return isMoment(moment) && other !== undefined && AMOUNTS[other] === "number"
      ? ` ${ROUTES[moment].number(operator, "")}`
      : "";
  }
  if (operator !== "+" || beside === undefined) return "";
  const moment = only(kinds, (kind) => (isMoment(kind) ? kind : undefined));
  const amount = only(beside, (kind) => AMOUNTS[kind]);
  if (moment === undefined || amount === undefined) return "";
  const named = VALUE_KINDS[moment].description.replace(/^an? /u, "");
  return ` ${ROUTES[moment][amount](operator, `Write the ${named} first. `)}`;
}
