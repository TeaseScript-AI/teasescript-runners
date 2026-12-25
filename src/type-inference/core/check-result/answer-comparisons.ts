import type { Expression, InteractionExpression } from "../../../ast.js";
import { messageText } from "../../../runtime/values/text-length.js";
import { quotedText } from "../../../runtime/values/value-text.js";
import { describeShownValue } from "../../../runtime/values/value-types.js";
import { literalScalar, staticVisibleText, type StaticScalar } from "../../../static-evaluation.js";
import { choiceButtons, scalarKey, type ButtonFold } from "../../../switch-cases.js";
import type { PlaceId } from "../../graph.js";
import type { Answers } from "../answers.js";
import { either } from "../messages/words.js";
import type { StaticDiagnostic } from "../result.js";
import { flowNodeAt, type SliceIndex, unwrap } from "./slice-index.js";
import { storedAsks } from "./stored-asks.js";

/** The most items a message lists; the last of them counts the values past it. */
const SHOWN_VALUES = 6;

const WRITTEN: ButtonFold = { scalar: literalScalar, empty: () => false, step: () => {} };

/** What a value holds that is the answer of some asks and nothing else. */
interface Answered {
  /** The `==` keys of every value their buttons return, and those values as a message lists them. */
  readonly returned: ReadonlySet<string>;
  readonly shown: string;
  /** By each button's text, what it returns as code; `null` where a message cannot show it so, or two buttons differ. */
  readonly texts: ReadonlyMap<string, string | null>;
}

/**
 * V30 §19: TSV046 at each `==` and `!=` of an answer with a value that no button returns, both as written
 * (`literalScalar`). The answer is an `askChoice` whose button values are all written in it, or a variable that only
 * ever holds such answers (`storedAsks`). It reads no type, and leaves out `null` (#5711) and a `case` (#6416).
 */
export function answerComparisons(answers: Answers, index: SliceIndex): StaticDiagnostic[] {
  const byPlace = new Map<PlaceId, Answered | null>();
  /** What `expression` holds where it is an `askChoice`, or a variable of such answers alone, else `null`. */
  const answeredAt = (expression: Expression): Answered | null => {
    if (expression.kind === "interactionExpression")
      return expression.interactionKind === "choice" ? answeredBy([expression]) : null;
    if (expression.kind !== "identifier") return null;
    const node = flowNodeAt(answers, index, expression);
    const place = node === undefined ? null : answers.bindingAt(node);
    if (place === null) return null;
    let answered = byPlace.get(place);
    if (answered === undefined)
      byPlace.set(place, (answered = answeredBy(storedAsks(answers, index, place))));
    return answered;
  };
  const found: StaticDiagnostic[] = [];
  for (const comparison of index.expressions) {
    if (
      comparison.kind !== "binaryExpression" ||
      (comparison.operator !== "==" && comparison.operator !== "!=")
    )
      continue;
    const left = unwrap(comparison.left);
    const right = unwrap(comparison.right);
    for (const [answer, other] of [
      [left, right],
      [right, left],
    ] as const) {
      const answered = answeredAt(answer);
      const value = answered === null ? undefined : literalScalar(other);
      if (answered === null || value === undefined || value === null) continue;
      if (answered.returned.has(scalarKey(value).key)) continue;
      const message = `${answer.kind === "identifier" ? `'${answer.name}'` : "This answer"} is always ${answered.shown}, so this comparison is always ${comparison.operator === "!="}.`;
      const text = staticVisibleText(other);
      const meant = text === undefined ? undefined : answered.texts.get(text);
      found.push({
        class: "warning",
        kind: "static",
        code: "TSV046",
        site: index.site(comparison),
        rule: {
          rule: "answer-comparison",
          message:
            text === undefined || meant === undefined || meant === null
              ? `${message} Compare with a value that a button returns.`
              : `${message} The button ${asCode(text)} returns ${meant}: compare with ${meant}.`,
        },
      });
      break;
    }
  }
  return found;
}

/** What `asks` can answer; `null` where a button's value is not written in its ask, or there is no button. */
function answeredBy(asks: readonly InteractionExpression[] | null): Answered | null {
  const returned = new Map<string, StaticScalar>();
  const texts = new Map<string, string | null>();
  for (const ask of asks ?? []) {
    const buttons = choiceButtons(ask, WRITTEN);
    if (buttons === undefined) return null;
    for (const button of buttons) {
      returned.set(scalarKey(button.value).key, button.value);
      const text = button.text === undefined ? undefined : staticVisibleText(button.text);
      if (text === undefined) continue;
      const code = isCode(button.value) ? asCode(button.value) : null;
      texts.set(text, !texts.has(text) || texts.get(text) === code ? code : null);
    }
  }
  if (returned.size === 0) return null;
  return { returned: new Set(returned.keys()), shown: valueList([...returned.values()]), texts };
}

/** Whether `asCode` gives a value whole and as the author writes it: no duration, angle, or text a message cuts. */
function isCode(value: StaticScalar): boolean {
  return typeof value === "string"
    ? messageText(value) === value
    : value === null || typeof value !== "object";
}

/** A value as a message shows it: a text in quotes, cut where it is long, `90°`, `5 seconds`. */
function asCode(value: StaticScalar): string {
  if (typeof value === "string") return quotedText(messageText(value));
  return typeof value === "boolean" || value === null ? String(value) : describeShownValue(value);
}

/** The values in a list (`either`), past `SHOWN_VALUES` with how many more there are. */
function valueList(values: readonly StaticScalar[]): string {
  const cut = values.length > SHOWN_VALUES;
  const items = values.slice(0, cut ? SHOWN_VALUES - 1 : SHOWN_VALUES).map(asCode);
  if (cut) items.push(`one of ${values.length - items.length} more`);
  return either(items);
}
