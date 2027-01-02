import type { Expression, RangeExpression } from "../ast.js";

/**
 * What `is` and `is not` say where a range or the word `empty` stands in the place of a type (#8114). No type of a value
 * is known here, so each sentence says what a way of writing is for, with a fixed example.
 */
type TypeTest = "is" | "is not";

/** What a value hears after `is`, where a fallback needs its parentheses beside a comparison (V30 §5). */
export function valueAfterIs(test: TypeTest, fallback: boolean): string {
  const equals = test === "is" ? "==" : "!=";
  return fallback
    ? `'${test}' checks a type. To compare values, use '${equals}' and write the fallback in parentheses, as in 'score ${equals} (saved otherwise 0)'.`
    : `'${test}' checks a type. Use '${equals}' to compare values.`;
}

/** Whether a number lies in the example range. The parentheses keep the two comparisons whole beside any operator. */
const comparisons = (inclusive: boolean): string =>
  `(score >= 2 and score ${inclusive ? "<=" : "<"} 4)`;

const range = (inclusive: boolean): string => (inclusive ? "2..=4" : "2..4");

/** A variable's name or a written number, also with a sign: reading it again does nothing else and gives the same. */
function isPlain(value: Expression | null): boolean {
  let read = value;
  while (read?.kind === "parenthesizedExpression" || read?.kind === "unaryExpression")
    read = read.kind === "unaryExpression" ? read.operand : read.expression;
  return read?.kind === "identifier" || read?.kind === "numberLiteral";
}

/**
 * Two comparisons read the number twice and may skip the second end, where a range reads each once (V30 §5). So `null`
 * unless the number and both ends are plain.
 */
export function rangeAfterIs(
  test: TypeTest,
  value: Expression,
  { start, end, inclusive }: RangeExpression,
): string | null {
  if (![value, start, end].every(isPlain)) return null;
  const [where, example, equals] =
    test === "is"
      ? ["in", comparisons(inclusive), "=="]
      : ["outside", `not ${comparisons(inclusive)}`, "!="];
  return `'${test}' checks a type. To test whether a number lies ${where} a range, compare it with both ends, as in '${example}' for '${range(inclusive)}'. To compare two ranges, use '${equals}'.`;
}

/** V30 §32: a case takes a range with a written number on each side. `null` as for `rangeAfterIs`, of `subject`. */
export function rangeAfterCaseIs(
  test: TypeTest,
  subject: Expression | null,
  { start, end, inclusive }: RangeExpression,
): string | null {
  if (![subject, start, end].every(isPlain)) return null;
  const compared = `compare with both ends, as in`;
  return test === "is"
    ? `'case is' checks a type. To match the numbers in a range, leave out 'is', as in 'case ${range(inclusive)}'. A range in a case has a written number on each side. With a variable there, use 'if' and ${compared} 'if ${comparisons(inclusive)}'. To compare two ranges, use 'if' and '=='.`
    : `'case is not' checks a type. To match the numbers outside a range, use 'if' in place of the 'switch' and ${compared} 'if not ${comparisons(inclusive)}' for '${range(inclusive)}'. To compare two ranges, use 'if' and '!='.`;
}

/** Whether `word` is the English word, with or without a capital, which may also be a name of the script. */
export function isEmptyWord(word: string): boolean {
  return word.toLowerCase() === "empty";
}

export function emptyAfterIs(test: TypeTest, word: string): string {
  const start = `'${test}' checks a type, and '${word}' is not one. A text, a list, a set or a dict is`;
  return test === "is"
    ? `${start} empty when its length is 0, as in 'names.length == 0' or '(first + last).length == 0'. A missing value equals null, as in 'names == null'. To compare with a variable, use '==', as in 'names == others'.`
    : `${start} not empty when its length is above 0, as in 'names.length > 0' or '(first + last).length > 0'. A value that is there does not equal null, as in 'names != null'. To compare with a variable, use '!=', as in 'names != others'.`;
}

/** V30 §32: a case takes a written text or `null`, and no computed value, such as a length. */
export function emptyAfterCaseIs(test: TypeTest, word: string): string {
  const start = `'case ${test}' checks a type, and '${word}' is not one.`;
  return test === "is"
    ? `${start} An empty text has the case 'case ""', and a missing value 'case null'. A list, a set or a dict is empty when its length is 0, which 'if' tests, as in 'if names.length == 0' or 'if (first + last).length == 0'. To compare with a variable, use 'if' and '==', as in 'if names == others'.`
    : `${start} A text, a list, a set or a dict is not empty when its length is above 0, which an 'if' in place of the 'switch' tests, as in 'if names.length > 0' or 'if (first + last).length > 0'. A value that is there has the case 'case is not null'. To compare with a variable, use 'if' and '!=', as in 'if names != others'.`;
}
