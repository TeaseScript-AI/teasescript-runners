import type { Expression, InteractionExpression } from "../../../ast.js";
import { conversionTo } from "../../../conversions.js";
import { VALUE_KINDS } from "../../../values/value-kinds.js";
import type { ItemTag } from "../items.js";
import type { DiagnosticRule } from "../result.js";
import type { SourceSite } from "../../graph.js";
import type { AskPlace } from "./asks.js";
import type { MessageSource } from "./site.js";
import { textLiteral } from "./stores.js";
import { expressionKind, isLiteral, parsedExpression } from "./words.js";

// Text, a number, or a date or time value beside a value of another type (V30 §13, §20, §35): the way to compare or add
// them. Every sentence is true of each value the types admit: a conversion of text whose value is not known is shown with
// its `default:`, and another ask is named alone only where the operand is an ask itself. An operand in an ask's question
// is not its answer: there only the parentheses are named, and only where the ask took the operation (`AskPlace`).

type OperatorRule = Extract<DiagnosticRule, { rule: "operator" }>;

const NUMBERS: readonly ItemTag[] = ["integer", "number"];
const COMPARISONS: readonly string[] = ["<", "<=", ">", ">="];

/** The expressions that read or make a text whose origin the operand's own code does not show. */
const READS: ReadonlySet<Expression["kind"]> = new Set([
  "identifier",
  "propertyAccessExpression",
  "indexExpression",
  "callExpression",
]);

/** A type text converts to: the asks whose answer has it, and the conversion into a variable of its own. */
interface FromText {
  readonly kind: "number" | "date" | "time" | "datetime" | "absoluteDateTime";
  readonly asks: string | null;
  readonly example: string;
}

const NUMBER: FromText = {
  kind: "number",
  asks: "askInteger or askNumber",
  example: "'let amount = toNumber(text, default: 0)', or with toInteger for a whole number",
};

function temporal(
  kind: Exclude<FromText["kind"], "number">,
  asks: string | null,
  text: string,
): FromText & { readonly written: string } {
  const written = `${conversionTo(kind)!}("${text}")`;
  const example = `'let moment = ${conversionTo(kind)!}(text, default: ${written})'`;
  return { kind, asks, example, written };
}

/** With how a value of it is written. */
const TEMPORAL: Partial<Record<ItemTag, FromText & { readonly written: string }>> = {
  date: temporal("date", "askDate", "2026-12-31"),
  time: temporal("time", "askTime", "18:30"),
  datetime: temporal("datetime", "askDateTime", "2026-12-31T18:30"),
  absoluteDateTime: temporal("absoluteDateTime", null, "2026-12-31T18:30:00Z"),
};

/** The units a number beside a value of the type lacks, as `unitFix` says it for a duration. */
const UNITS: Partial<Record<ItemTag, string>> = {
  calendarDuration:
    " A whole number counts as calendar time only with a unit after it, as in '3 calendar days' or " +
    "'(3 + 4) calendar days'. Compare days with days, and months with months.",
  angle:
    " A number counts as an angle only with a unit after it, as in '90 deg' or '(45 + 45) deg'.",
};

/** The literals a number is written as, `-5` included. */
const WRITTEN_NUMBERS: ReadonlySet<Expression["kind"]> = new Set([
  "numberLiteral",
  "unaryExpression",
]);

/** The asks whose answer is always text; a password's is a hash, which no conversion reads (V30 §20). */
const TEXT_ASKS: Partial<Record<InteractionExpression["interactionKind"], string>> = {
  text: "askText",
  password: "askPassword",
};

/** How the text `code` becomes a value of the type `to` names, to `use` it; empty for a text to add written in place. */
function fromText(code: string, to: FromText, use: "add" | "compare"): string {
  let expression = parsedExpression(code)?.expression;
  while (expression?.kind === "parenthesizedExpression") expression = expression.expression;
  const asked = expression?.kind === "interactionExpression" ? expression : null;
  const ask = asked === null ? undefined : TEXT_ASKS[asked.interactionKind];
  const { description, plural } = VALUE_KINDS[to.kind];
  if (ask !== undefined && to.asks !== null) {
    const prefill =
      asked!.prefill === null ? "" : ", with a prefill that the new ask accepts as an answer";
    return `The answer of ${ask} is text. To ${use} ${plural}, ask with ${to.asks} instead${prefill}.`;
  }
  const read = expression !== undefined && READS.has(expression.kind);
  if (use === "add" && asked === null && !read) return "";
  const other =
    to.asks === null || !read ? "" : `ask with ${to.asks} if the text is an answer, or `;
  return (
    `To ${use} ${plural}, ${other}convert the text, with a default for text that is not ${description}, as in ` +
    `${to.example}.`
  );
}

/** How to end an ask before the operation it `took` into its question, to `use` its answer. */
const askEnds = (took: string, use: "add to" | "compare", example: string): string =>
  `An ask without parentheses takes the '${took}' into its question. To ${use} the answer, put the ask in ` +
  `parentheses, as in '${example}'.`;

/** The way to add the text beside a number that `+` cannot add; empty for a text written or joined in place. */
export function addedNumber(text: string | null, place: AskPlace | null): string {
  if (place === "taken") return askEnds("+", "add to", '(askInteger "How many?") + 1');
  return place === "inside" || text === null ? "" : fromText(text, NUMBER, "add");
}

/** The fix of the comparison at `at` of two values that no operand's type alone rules out, from a space. */
export function comparisonFix(rule: OperatorRule, source: MessageSource, at: SourceSite): string {
  if (rule.operand || rule.pair.length !== 2 || !COMPARISONS.includes(rule.operator)) return "";
  const place = source.inAsk(at);
  if (place === "inside") return "";
  if (place === "taken")
    return ` ${askEnds(rule.operator, "compare", `(askInteger "Age?") ${rule.operator} 18`)}`;
  const beside = (kind: ItemTag | undefined): ItemTag | undefined =>
    rule.pair[0] === kind ? rule.pair[1] : rule.pair[0];
  const textAt = rule.pair.indexOf("string");
  if (textAt !== -1) {
    const other = beside("string");
    const site = rule.operands[textAt];
    if (other === undefined || site === undefined) return "";
    const text = source.text(site);
    const literal = textLiteral(text);
    if (NUMBERS.includes(other)) {
      if (literal !== null)
        return isLiteral(literal) && WRITTEN_NUMBERS.has(expressionKind(literal)!)
          ? " To compare numbers, write the number without quotes, as in 'count > 18'."
          : "";
      return ` ${fromText(text, NUMBER, "compare")}`;
    }
    const to = TEMPORAL[other];
    if (to === undefined) return "";
    if (literal !== null)
      return ` Write ${VALUE_KINDS[to.kind].description} with the ${conversionTo(to.kind)!} function, as in '${to.written}'.`;
    return ` ${fromText(text, to, "compare")}`;
  }
  const numberAt = rule.pair.findIndex((kind) => NUMBERS.includes(kind));
  if (numberAt === -1) return "";
  const other = beside(rule.pair[numberAt]);
  if (other === undefined) return "";
  const to = TEMPORAL[other];
  if (to === undefined) return UNITS[other] ?? "";
  const { description } = VALUE_KINDS[to.kind];
  const parts = to.kind === "date" || to.kind === "datetime";
  return (
    ` Write ${description} with the ${conversionTo(to.kind)!} function, as in '${to.written}'` +
    `${parts ? `, or compare the 'year', 'month' or 'day' property of ${description}` : ""}.`
  );
}
