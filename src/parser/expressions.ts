import { parseChild, type ParseTask } from "../parse-continuation.js";
import type {
  BinaryExpression,
  CallArgument,
  CallExpression,
  Expression,
  NamedArgument,
  PositionalArgument,
  PropertyAccessExpression,
  RangeExpression,
  UnaryExpression,
} from "../ast.js";
import { createDiagnostic, DiagnosticSeverity } from "../diagnostics.js";
import { COMMANDS, commandFacts, FOREIGN_FORMS, isAsk } from "../language-facts.js";
import { isChoiceAsk } from "../ask-options.js";
import { unwrap } from "../expression-children.js";
import { isCalledProperty } from "../list-methods.js";
import { createSourceSpan, type SourceSpan } from "../source.js";
import { TokenKind, type Token } from "../token.js";
import { parserDiagnosticCode } from "./diagnostic-codes.js";
import {
  CLOSING_TOKENS,
  tokenValue,
  copySpan,
  isComparisonKind,
  isExpressionStart,
  isWord,
  PRESENTATION_MODES,
  spanFrom,
} from "./tokens.js";
import { adviseBoundedSay, parseSayValue } from "./say.js";
import { parseAskImageForm, parseInteractionExpression } from "./asks.js";
import {
  parseImportTextExpression,
  parseShowButtonParts,
  parseShowPermanentButtonParts,
  parseShowPopupParts,
} from "./buttons-and-popups.js";
import { parseTimerParts } from "./timers.js";
import { parseMediaParts, parseShowCameraParts } from "./media.js";
import { finishFindQuery } from "./tag-queries.js";
import { parseLoadExpression } from "./storage.js";
import {
  misnaming,
  notATypeAfter,
  readTypeTask,
  tellOldSpelling,
  type TypeContext,
  type TypeReading,
} from "./types.js";
import { EQUALS_FOR_COLON } from "./name-and-value.js";
import type { TestedValueForm } from "./shared-parse.js";
import { rangeAfterIs, valueAfterIs } from "./value-after-is.js";
import { otherAssignmentMessage, percentageMessage } from "./statement-end.js";
import {
  numberLiteral,
  parseCollectionLiteralElements,
  parseDictLiteral,
  parseObjectLiteral,
  parseParenthesized,
  parseStringLiteral,
} from "./literals.js";
import { parseDurationUnit, parseUnitSuffix } from "./units.js";
import type { ParseMark, Parser } from "./statement-parser.js";

/** TSP041, which `Parser.offerFix` follows with both readings where it proves them. */
const UNCLEAR_OTHERWISE =
  "It is unclear what 'otherwise' belongs to. Put parentheses around what to work out first.";

/** A fallback that a TSP041 message names without quotes: a number, `true`, `false`, `null`, or a text. */
const SIMPLE_FALLBACK = /^(?:-?\d+(?:\.\d+)?|true|false|null|"[^"\n]*")$/;

/**
 * Before what a word after `is` counts as its whole operand, beside the block of a head. A line's end is among them also
 * inside parentheses, where a type could go on (V30 §1).
 */
const AFTER_TYPE_TEST: ReadonlySet<TokenKind> = new Set([
  ...CLOSING_TOKENS,
  TokenKind.Newline,
  TokenKind.EndOfFile,
  TokenKind.Comma,
  TokenKind.KeywordAnd,
  TokenKind.KeywordOr,
]);

const ARITHMETIC_OPERATORS: ReadonlySet<string> = new Set(["+", "-", "*", "/", "%"]);

/** For each comparison operator, the one that holds exactly when it does not. */
const OPPOSITE_COMPARISONS: Readonly<Record<string, string>> = {
  "==": "!=",
  "!=": "==",
  "<": ">=",
  "<=": ">",
  ">": "<=",
  ">=": "<",
};

export function* parseOr(parser: Parser): ParseTask<Expression | null> {
  const diagnosticCount = parser.diagnostics.length;
  const inCondition = parser.current === parser.conditionPart;
  const expression = yield* parseChild(
    parseLogical(parser, "or", TokenKind.KeywordOr, TokenKind.Pipe, () =>
      parseLogical(parser, "and", TokenKind.KeywordAnd, TokenKind.Ampersand, () =>
        parseNot(parser),
      ),
    ),
  );
  // Nothing outside binds to the whole expression, so only now are the readings of an unclear `otherwise` in it whole.
  if (expression !== null && parser.diagnostics.length === diagnosticCount + 1)
    offerOtherwiseReadings(parser, expression, diagnosticCount);
  if (!inCondition && parser.check(TokenKind.Equal)) parser.equalOfInnerValue = parser.current;
  return expression;
}

/** `operand (and operand)*`, or with `or`: the word, or another language's `&&`, `&`, `||` or `|`, between. */
function* parseLogical(
  parser: Parser,
  operator: "and" | "or",
  word: TokenKind,
  symbol: TokenKind,
  parsePart: () => ParseTask<Expression | null>,
): ParseTask<Expression | null> {
  const inCondition = parser.current === parser.conditionPart;
  let expression = yield* parseChild(parsePart());
  while (expression !== null) {
    const token = matchOperator(parser, word) ?? matchSymbol(parser, symbol, "oneOrTwo");
    if (token === null) break;
    parser.skipContinuationNewlines();
    if (inCondition) parser.conditionPart = parser.current;
    const mark = parser.mark();
    const right = yield* parseChild(parsePart());
    if (right === null) {
      reportMissingOperand(parser, operator, `Expected an expression after '${operator}'.`, mark);
      return null;
    }
    const left = expression;
    expression = binary(left, right, operator, token);
    reportOtherwiseOperand(parser, expression, left);
    reportOtherwiseOperand(parser, expression, right);
  }
  return expression;
}

function* parseNot(parser: Parser): ParseTask<Expression | null> {
  const operators: Token[] = [];
  const inCondition = parser.current === parser.conditionPart;
  while (matchNot(parser)) {
    operators.push(parser.previous());
    parser.skipContinuationNewlines();
  }
  if (inCondition) parser.conditionPart = parser.current;
  const mark = parser.mark();
  let expression = yield* parseChild(parseComparison(parser));
  if (expression === null) {
    if (operators.length > 0)
      reportMissingOperand(parser, "not", "Expected an expression after 'not'.", mark);
    return null;
  }
  const operand = expression;
  for (let index = operators.length - 1; index >= 0; index -= 1) {
    expression = unary(operators[index]!, expression, "not");
  }
  if (operators.length > 0) reportOtherwiseOperand(parser, expression, operand);
  return expression;
}

function* parseComparison(parser: Parser): ParseTask<Expression | null> {
  const mark = parser.mark();
  // An assignment below an unfinished condition, as below `if ready and`, starts its line.
  const comparesWithEqual =
    parser.current === parser.conditionPart && parser.previous().kind !== TokenKind.Newline;
  const left = yield* parseChild(parseOtherwise(parser));
  if (left === null) return null;
  let expression: Expression;
  if (parser.check(TokenKind.KeywordIs)) {
    expression = yield* parseChild(parseTypeTestTask(parser, left));
    if (expression !== left) reportOtherwiseOperand(parser, expression, left);
  } else if (
    isComparisonKind(parser.peek().kind) ||
    (comparesWithEqual &&
      !parser.failedSince(mark) &&
      !isOtherwise(left) &&
      (yield* parseChild(atEqualForComparison(parser))))
  ) {
    const operator = comparisonOperator(parser);
    // `===` and `!==` of other languages, which are read as `==` and `!=`.
    if (
      (operator.kind === TokenKind.EqualEqual || operator.kind === TokenKind.BangEqual) &&
      parser.check(TokenKind.Equal) &&
      parser.peek().span.start.offset === operator.span.end.offset
    ) {
      const extra = parser.advance();
      parser.reportSpan(
        parserDiagnosticCode.foreignForm,
        FOREIGN_FORMS.get(operator.lexeme + extra.lexeme)!.message,
        spanFrom(operator.span, extra.span),
      );
    }
    parser.skipContinuationNewlines();
    const leftQuotable = parser.diagnostics.length === mark.diagnostics;
    const right = yield* parseChild(
      parseOperand(
        parser,
        operator.lexeme,
        () => parseOtherwise(parser),
        "Expected an expression after the comparison operator.",
        (operators, value, quotable) =>
          reportNotAfterComparison(
            parser,
            left,
            operator,
            operators,
            value,
            leftQuotable && quotable,
          ),
      ),
    );
    if (right === null) return null;
    expression = binary(left, right, binaryOperator(operator), operator.span);
    reportOtherwiseOperand(parser, expression, left);
    reportOtherwiseOperand(parser, expression, right);
  } else {
    return left;
  }
  if (isComparisonKind(parser.peek().kind) || parser.check(TokenKind.KeywordIs)) {
    parser.reportToken(
      parserDiagnosticCode.chainedComparison,
      "Comparisons may not be chained.",
      parser.peek(),
    );
    while (isComparisonKind(parser.peek().kind) || parser.check(TokenKind.KeywordIs)) {
      if (parser.check(TokenKind.KeywordIs)) {
        yield* parseChild(parseTypeTestTask(parser, expression));
        continue;
      }
      parser.advance();
      parser.skipContinuationNewlines();
      // The chain has its error already, so a `not` here, as in `a == b == not c`, is read without another one.
      for (let first = true; matchNot(parser, first); first = false)
        parser.skipContinuationNewlines();
      yield* parseChild(parseOtherwise(parser));
    }
  }
  return expression;
}

/**
 * Whether `==` would do for the `=` here, after a value that may be compared: another such value starts on the line,
 * without errors, and no second comparison follows. An `=` before an operator, as in `=>`, or before the block is
 * another mistake.
 */
function* atEqualForComparison(parser: Parser): ParseTask<boolean> {
  if (
    !parser.check(TokenKind.Equal) ||
    parser.current === parser.equalOfInnerValue ||
    !isExpressionStart(parser.peek(1))
  )
    return false;
  const speculative = parser.speculation(parser.current + 1);
  const mark = speculative.mark();
  const right = yield* parseChild(parseOtherwise(speculative));
  return (
    right !== null &&
    !isOtherwise(right) &&
    !speculative.failedSince(mark) &&
    !isComparisonKind(speculative.peek().kind) &&
    !speculative.check(TokenKind.KeywordIs) &&
    !speculative.check(TokenKind.Equal)
  );
}

/** Reads a comparison operator, or an `=` in its place, which is reported and read as `==`. */
function comparisonOperator(parser: Parser): Token {
  const operator = parser.advance();
  if (operator.kind !== TokenKind.Equal) return operator;
  parser.diagnostics.push(
    createDiagnostic(
      DiagnosticSeverity.Error,
      parser.insideDelimiters
        ? parserDiagnosticCode.expectedDelimiter
        : parserDiagnosticCode.expectedBlock,
      "'=' gives a variable a value. Write '==' to compare two values.",
      createSourceSpan(operator.span.start, operator.span.start),
    ),
  );
  return Object.freeze({ kind: TokenKind.EqualEqual, lexeme: "==", span: operator.span });
}

/**
 * The operand after `symbol`, which `parse` reads, or `missing` without one. `not` binds more loosely than each
 * operator here (V30 §5), so `x == not a` has no operand after the `==`: `report` gives the one error for the `not`,
 * and the rest is read as `x == (not a)`, so that nothing after it reports another error. `report` hears whether the
 * operand is free of errors of its own.
 */
function* parseOperand(
  parser: Parser,
  symbol: string,
  parse: () => ParseTask<Expression | null>,
  missing: string | ((mark: ParseMark) => void),
  report: (operators: readonly Token[], value: Expression, quotable: boolean) => void,
): ParseTask<Expression | null> {
  const operators: Token[] = [];
  while (matchNot(parser, operators.length === 0)) {
    operators.push(parser.previous());
    parser.skipContinuationNewlines();
  }
  const mark = parser.mark();
  let value = yield* parseChild(parse());
  if (value === null) {
    if (operators.length > 0)
      reportMissingOperand(parser, "not", "Expected an expression after 'not'.", mark);
    else if (typeof missing === "string") reportMissingOperand(parser, symbol, missing, mark);
    else missing(mark);
    return null;
  }
  if (operators.length === 0) return value;
  report(operators, value, parser.diagnostics.length === mark.diagnostics);
  for (let index = operators.length - 1; index >= 0; index -= 1) {
    value = unary(operators[index]!, value, "not");
  }
  return value;
}

/**
 * Reports the value missing after `symbol`, unless the operand reported its own error, as the `==` of `a and x ==`
 * does. Before the `{` that ends a block head, as in `if x == {`, the message says that the `{` starts the block.
 */
function reportMissingOperand(
  parser: Parser,
  symbol: string,
  message: string,
  mark: ParseMark,
): void {
  parser.reportMissing(
    mark,
    parserDiagnosticCode.expectedExpression,
    parser.atHeadBlock()
      ? `Expected a value after '${symbol}': the '{' that follows starts the block. Write the value before the '{'.`
      : message,
  );
}

/**
 * Reports `not` right after a comparison operator. The message quotes the code as written in two forms that compile:
 * the opposite comparison, and the `not` in parentheses after `==` or `!=`, or before the whole comparison after `<`,
 * `<=`, `>`, or `>=`, which do not compare true and false. Two `not`s cancel out. An operand with an error of its own,
 * as the `??` of `x ?? false == not a`, is not quoted, nor an `otherwise` without parentheses, which needs them here.
 */
function reportNotAfterComparison(
  parser: Parser,
  left: Expression,
  operator: Token,
  operators: readonly Token[],
  value: Expression,
  quotable: boolean,
): void {
  const symbol = operator.lexeme;
  reportNotReadings(
    parser,
    symbol,
    left,
    operators,
    value,
    quotable && !isOtherwise(left) && !isOtherwise(value),
    ["x", "a"],
    (compared, negated) => {
      if (operators.length % 2 === 0) return [`${compared} ${symbol} ${negated}`];
      const opposite = `${compared} ${OPPOSITE_COMPARISONS[symbol]!} ${negated}`;
      return symbol === "==" || symbol === "!="
        ? [opposite, `${compared} ${symbol} (not ${negated})`]
        : [opposite, `not (${compared} ${symbol} ${negated})`];
    },
  );
}

/**
 * Reports `not` right after `symbol`, quoting the code to write: `readings` of the source text of `left` and of the
 * operand after the `not`s. Only a short expression is quoted, as for `otherwise` (see `offerOtherwiseReadings`), and
 * one without errors of its own; the readings of `example` stand in for it.
 */
function reportNotReadings(
  parser: Parser,
  symbol: string,
  left: Expression,
  operators: readonly Token[],
  value: Expression,
  quotable: boolean,
  example: readonly [string, string],
  readings: (left: string, value: string) => string[],
): void {
  let written: string[] | undefined;
  if (quotable && value.span.end.offset - left.span.start.offset <= 240) {
    written = readings(parser.textOf(left.span, left.span), parser.textOf(value.span, value.span));
    if (!written.every((reading) => reading.length <= 60 && !reading.includes("\n")))
      written = undefined;
  }
  const quoted = (written ?? readings(...example)).map((reading) => `'${reading}'`).join(", or ");
  parser.reportSpan(
    parserDiagnosticCode.expectedExpression,
    `'not' cannot follow '${symbol}' directly. Write ${written === undefined ? "it as in " : ""}${quoted}.`,
    operators[0]!.span,
  );
}

/**
 * Reports `not` right after arithmetic, a sign, or a range operator, which cannot use the true or false it gives,
 * also in parentheses, so the message names no grouping.
 */
function reportNotAfterArithmetic(
  parser: Parser,
  symbol: string,
  operators: readonly Token[],
): void {
  const user = symbol === ".." || symbol === "..=" ? "a range" : `'${symbol}'`;
  parser.reportSpan(
    parserDiagnosticCode.expectedExpression,
    `'not' cannot follow '${symbol}': it gives true or false, which ${user} cannot use. Remove the 'not'.`,
    operators[0]!.span,
  );
}

/** `value is T` or `value is not T`; the right operand is a type, not a value (ADR 0021). */
function* parseTypeTestTask(parser: Parser, value: Expression): ParseTask<Expression> {
  parser.advance();
  parser.skipContinuationNewlines();
  const negated = matchNot(parser);
  parser.skipContinuationNewlines();
  const first = parser.peek();
  const faults = parser.diagnostics.length;
  const opener = parser.openerKind();
  const operand = yield* parseChild(
    readTestedOperand(
      parser,
      opener === TokenKind.LeftParenthesis || opener === TokenKind.LeftBracket
        ? "delimitedTypeTest"
        : "typeTest",
      "comparedValue",
      negated ? "!=" : "==",
      atTypeTestEnd,
    ),
  );
  if (operand.kind === "value") {
    const { value: compared, name } = operand;
    const test = negated ? "is not" : "is";
    const word = compared && unwrap(compared);
    // Before any other sign, as in `2..4 | 7`, a range may be a part of a value.
    const alone = parser.diagnostics.length === faults && atTypeTestEnd(parser);
    parser.reportSpan(
      parserDiagnosticCode.invalidType,
      (alone && word?.kind === "rangeExpression" ? rangeAfterIs(test, value, word) : null) ??
        (name === null
          ? valueAfterIs(test, compared !== null && isOtherwise(compared))
          : notATypeAfter(parser, test, name)),
      compared?.span ?? first.span,
    );
    return value;
  }
  const { type, span } = operand.reading;
  if (type === null) return value;
  // A type test ends its operand too (see `parseMultiplicative`).
  parser.current = parser.afterLineBreak(parser.current);
  return Object.freeze({
    kind: "typeTestExpression",
    value,
    type,
    negated,
    // (the type's own span leaves out the `)` of a group without a postfix)
    span: spanFrom(value.span, span),
  });
}

/** Whether the whole operand of `is` ends here, so that no value goes on. */
function atTypeTestEnd(parser: Parser): boolean {
  const { kind } = parser.tokens[parser.afterLineBreak(parser.current)]!;
  return parser.atHeadBlock() || AFTER_TYPE_TEST.has(kind);
}

/** What stands in the place of a type after `is`: a type, or a value, where `==` belongs. */
export type TestedOperand =
  | { readonly kind: "type"; readonly reading: TypeReading }
  | {
      readonly kind: "value";
      readonly value: Expression | null;
      /** The name that all of it may be meant as a type by, as the `int` of `set[int]`, or that it is, as `mood`. */
      readonly name: Token | null;
    };

/**
 * Reads what stands after `is` or `is not`, which each of the two readings tells whole: a type without a fault, also in
 * the old spelling, is one, unless a value without a fault goes on behind it, as `set[].length` does. Else such a value
 * is one. A word that only a type has makes it a type, and where both have a fault, a part that no type has makes it a
 * value. `form` reads the value, and `atEnd` tells where nothing can go on.
 */
export function* readTestedOperand(
  parser: Parser,
  context: TypeContext,
  form: TestedValueForm,
  equals: "==" | "!=",
  atEnd: (parser: Parser) => boolean,
): ParseTask<TestedOperand> {
  const start = parser.current;
  const readType = (each: Parser): ParseTask<TypeReading> =>
    each.parseOnce("testedType", readTypeTask(each, context));
  const readValue = (each: Parser): ParseTask<Expression | null> =>
    each.parseOnce(form, form === "caseValue" ? parseOr(each) : parseOtherwise(each));
  const typed = parser.speculation(start);
  const reading = yield* parseChild(readType(typed));
  const ends = atEnd(typed);
  let isValue = false;
  let guidance = "";
  let sameEnd = false;
  if (!reading.typeOnly && (reading.type === null || reading.old || !ends)) {
    const valued = parser.speculation(start);
    const value = yield* parseChild(readValue(valued));
    const whole = value !== null && valued.readsWhole();
    sameEnd = valued.lastEnd() === typed.lastEnd();
    if (reading.type !== null) isValue = whole && valued.lastEnd() > typed.lastEnd();
    else if (whole) isValue = !ends || !atTypeSuffix(valued);
    else isValue = (reading.strange || !ends) && (value !== null || valued.diagnostics.length > 0);
    if (!isValue && (whole || reading.type === null))
      guidance = ` To compare values instead, use '${equals}'.`;
  }
  if (isValue) {
    const value = yield* parseChild(readValue(parser));
    const { misnamed } = reading;
    if (
      misnamed === null ||
      value === null ||
      reading.broken ||
      reading.strange ||
      !sameEnd ||
      !ends
    )
      return { kind: "value", value, name: null };
    const { meant, known } = misnaming(parser, misnamed);
    const isName = unwrap(value).kind === "identifier" || meant !== undefined || known === true;
    return { kind: "value", value, name: isName ? misnamed : null };
  }
  const faults = parser.diagnostics.length;
  yield* parseChild(readType(parser));
  const fault = parser.diagnostics.length > faults ? parser.diagnostics.get(faults) : null;
  if (guidance !== "" && fault !== null) {
    parser.diagnostics.set(faults, Object.freeze({ ...fault, message: fault.message + guidance }));
    guidance = "";
  }
  tellOldSpelling(parser, reading, guidance);
  return { kind: "type", reading };
}

/** Whether what only a type has goes on here, behind words that would else be a whole value, as in `int?`. */
function atTypeSuffix(parser: Parser): boolean {
  return (
    parser.check(TokenKind.Question) ||
    parser.check(TokenKind.KeywordSet) ||
    parser.checkIdentifier("dict")
  );
}

/**
 * `a otherwise b`, left-associative, between the ranges and the comparisons. Next to any other operator it needs
 * parentheses, because the fallback could be meant for its nearest value or for all of that operator's operand (V30 §5,
 * §18): this reports arithmetic and ranges, and `reportOtherwiseOperand` the operators that bind more loosely.
 */
function* parseOtherwise(parser: Parser): ParseTask<Expression | null> {
  const diagnosticCount = parser.diagnostics.length;
  let expression = yield* parseChild(parseRange(parser));
  while (expression !== null) {
    const word = matchOperator(parser, TokenKind.KeywordOtherwise);
    const operator = word ?? matchSymbol(parser, TokenKind.Question, "two");
    if (operator === null) break;
    parser.skipContinuationNewlines();
    const left = expression;
    // Arithmetic before `otherwise` needs parentheses too, which only its own message names (see below).
    const leftQuotable =
      parser.diagnostics.length === diagnosticCount && !isArithmetic(left) && !isSign(left);
    const right = yield* parseChild(
      parseOperand(
        parser,
        "otherwise",
        () => parseRange(parser),
        "Expected a fallback value after 'otherwise'.",
        (operators, value, quotable) => {
          // A `??` has its one error already (V30 §39).
          if (word === null) return;
          reportNotReadings(
            parser,
            "otherwise",
            left,
            operators,
            value,
            leftQuotable && quotable,
            ["a", "b"],
            (fallen, fallback) => [
              operators.length % 2 === 0
                ? `${fallen} otherwise ${fallback}`
                : `${fallen} otherwise (not ${fallback})`,
            ],
          );
        },
      ),
    );
    if (right === null) return null;
    const otherwise = binary(expression, right, "otherwise", operator);
    // A `??` has its one error already (V30 §39), and so has a `not` that starts the fallback, which only
    // `parseOperand` reads there: the parentheses follow once both are written as they should be.
    if (
      word === null ||
      (right.kind === "unaryExpression" && right.operator === "not") ||
      reportMixedOtherwise(parser, expression, right, operator)
    )
      parser.shared.faultyOtherwise.add(otherwise);
    expression = otherwise;
  }
  return expression;
}

/**
 * Reports an operand of `otherwise` that is arithmetic or a range without parentheses (owner decision on #850), and
 * tells whether it did. A sign before the fallback, as in `otherwise -1`, can be read only one way.
 */
function reportMixedOtherwise(
  parser: Parser,
  left: Expression,
  right: Expression,
  operator: SourceSpan,
): boolean {
  if (!isArithmetic(left) && !isSign(left) && !isArithmetic(right)) return false;
  parser.reportSpan(parserDiagnosticCode.mixedOtherwise, UNCLEAR_OTHERWISE, operator);
  return true;
}

/**
 * Reports an `otherwise` without parentheses as an operand of `whole`: a comparison, a type test, `not`, `and`, or `or`
 * (owner decision on #1243). In a chain, the error is at the `otherwise` next to the operator: the last one before it,
 * and the first one after it.
 */
function reportOtherwiseOperand(parser: Parser, whole: Expression, operand: Expression): void {
  if (!isOtherwise(operand)) return;
  let next = operand;
  if (operand.span.start.offset !== whole.span.start.offset)
    while (isOtherwise(next.left)) next = next.left;
  if (parser.shared.faultyOtherwise.has(next)) return;
  parser.reportSpan(parserDiagnosticCode.mixedOtherwise, UNCLEAR_OTHERWISE, next.operatorSpan);
}

/**
 * Offers both readings of the `otherwise` with the error at `index`, when that is the only error in `expression`,
 * which nothing outside binds to (see `parseOr`): the fallback for the values next to it, and for all of each side of
 * it. `offerFix` names them once it has proved them. Only a short expression is quoted, which also keeps
 * a long chain from being written out.
 */
function offerOtherwiseReadings(parser: Parser, expression: Expression, index: number): void {
  if (
    parser.shared.source === null ||
    expression.span.end.offset - expression.span.start.offset > 240
  )
    return;
  // Looked up after the length: the error may lie deep in a part taken over (see `parseOnce`), and every expression
  // around it asks again.
  const error = parser.diagnostics.get(index);
  if (error.code !== parserDiagnosticCode.mixedOtherwise) return;
  // The chain of `otherwise` with the error's operator, an operand of the operators that bind more loosely.
  const at = error.span.start.offset;
  let chain = expression;
  for (;;) {
    if (chain.kind === "binaryExpression") {
      if (chain.operator === "otherwise") break;
      chain = at < chain.right.span.start.offset ? chain.left : chain.right;
    } else if (chain.kind === "unaryExpression" && chain.operator === "not") chain = chain.operand;
    else if (chain.kind === "typeTestExpression") chain = chain.value;
    else return;
  }
  // Its values in order.
  const values: Expression[] = [];
  let found = false;
  let link: Expression = chain;
  for (; isOtherwise(link); link = link.left) {
    found ||= link.operatorSpan.start.offset === at;
    values.push(link.right);
  }
  values.push(link);
  values.reverse();
  if (!found) return;
  const first = values[0]!;
  const last = values.at(-1)!;
  const beforeLast = values.at(-2)!;
  // The values next to the chain's ends: the last one of its first value and the first one of its last value.
  let near = first;
  while (isArithmetic(near) || isSign(near))
    near = isSign(near) ? near.operand : near.kind === "binaryExpression" ? near.right : near.end;
  let nearFallback = last;
  while (isArithmetic(nearFallback))
    nearFallback =
      nearFallback.kind === "binaryExpression" ? nearFallback.left : nearFallback.start;
  // The source text of a part from one value to another starts with that of the first value and ends with that of the
  // last one.
  const text = (from: Expression, to: Expression = from) => parser.textOf(from.span, to.span);
  const whole = text(expression);
  const start = text(expression, near).length - text(near).length;
  const end = whole.length - (text(nearFallback, expression).length - text(nearFallback).length);
  const subject = text(expression, first);
  const fallback = text(last, expression);
  const grouped = (part: string, alone: boolean) => (alone ? part : `(${part})`);
  const left = grouped(
    subject,
    expression.span.start.offset === first.span.start.offset &&
      !isArithmetic(first) &&
      !isSign(first),
  );
  const right = grouped(
    fallback,
    expression.span.end.offset === last.span.end.offset && !isArithmetic(last),
  );
  const middle = text(first, last).slice(text(first).length, -text(last).length);
  const readings = [
    {
      code: `${whole.slice(0, start)}(${whole.slice(start, end)})${whole.slice(end)}`,
      subject: text(near, beforeLast),
      fallback: text(nearFallback),
    },
    {
      code: `${left}${middle}${right}`,
      subject:
        values.length === 2
          ? subject
          : `${left}${text(first, beforeLast).slice(text(first).length)}`,
      fallback,
    },
  ];
  if (!readings.every(({ code }) => code.length <= 60 && !code.includes("\n"))) return;
  const named = readings.map(
    ({ code, subject, fallback }) =>
      ` '${code}' uses ${SIMPLE_FALLBACK.test(fallback) ? fallback : `'${fallback}'`} when '${subject}' is null.`,
  );
  parser.offerFix(
    index,
    `${UNCLEAR_OTHERWISE}${named.join("")}`,
    readings.map(({ code }) => ({
      start: expression.span.start.offset,
      end: expression.span.end.offset,
      code,
      expression: true,
    })),
  );
}

function* parseRange(parser: Parser): ParseTask<Expression | null> {
  const left = yield* parseChild(parseAdditive(parser));
  if (
    left === null ||
    (!parser.check(TokenKind.RangeExclusive) && !parser.check(TokenKind.RangeInclusive))
  ) {
    return left;
  }
  const operator = parser.advance();
  parser.skipContinuationNewlines();
  const right = yield* parseChild(
    parseOperand(
      parser,
      operator.lexeme,
      () => parseAdditive(parser),
      "Expected an expression after the range operator.",
      (operators) => reportNotAfterArithmetic(parser, operator.lexeme, operators),
    ),
  );
  if (right === null) return null;
  const expression: Expression = Object.freeze({
    kind: "rangeExpression",
    start: left,
    end: right,
    inclusive: operator.kind === TokenKind.RangeInclusive,
    span: spanFrom(left.span, right.span),
  });
  if (parser.check(TokenKind.RangeExclusive) || parser.check(TokenKind.RangeInclusive)) {
    parser.reportToken(
      parserDiagnosticCode.chainedRange,
      "Ranges may not be chained.",
      parser.peek(),
    );
    while (parser.check(TokenKind.RangeExclusive) || parser.check(TokenKind.RangeInclusive)) {
      parser.advance();
      parser.skipContinuationNewlines();
      yield* parseChild(parseAdditive(parser));
    }
  }
  return expression;
}

function* parseAdditive(parser: Parser): ParseTask<Expression | null> {
  let expression = yield* parseChild(parseMultiplicative(parser));
  while (expression !== null && (parser.check(TokenKind.Plus) || parser.check(TokenKind.Minus))) {
    const operator = parser.advance();
    parser.skipContinuationNewlines();
    const right = yield* parseChild(
      parseOperand(
        parser,
        operator.lexeme,
        () => parseMultiplicative(parser),
        "Expected an expression after the arithmetic operator.",
        (operators) => reportNotAfterArithmetic(parser, operator.lexeme, operators),
      ),
    );
    if (right === null) return null;
    expression = binary(expression, right, binaryOperator(operator), operator.span);
  }
  return expression;
}

function* parseMultiplicative(parser: Parser): ParseTask<Expression | null> {
  let expression = yield* parseChild(parseUnaryArithmetic(parser));
  while (expression !== null) {
    // Every operand but a type test ends here, also one with a unit, so each level above finds what goes on.
    parser.current = parser.afterLineBreak(parser.current);
    if (
      !parser.check(TokenKind.Star) &&
      !parser.check(TokenKind.Slash) &&
      !parser.check(TokenKind.Percent)
    )
      break;
    const operator = parser.advance();
    parser.skipContinuationNewlines();
    const operandAt = parser.current;
    const right = yield* parseChild(
      parseOperand(
        parser,
        operator.lexeme,
        () => parseUnaryArithmetic(parser),
        (mark) =>
          reportMissingOperand(
            parser,
            operator.lexeme,
            otherAssignmentMessage(parser.tokens, operandAt) ??
              percentageMessage(parser.tokens, operandAt) ??
              "Expected an expression after the arithmetic operator.",
            mark,
          ),
        (operators) => reportNotAfterArithmetic(parser, operator.lexeme, operators),
      ),
    );
    if (right === null) return null;
    expression = binary(expression, right, binaryOperator(operator), operator.span);
  }
  return expression;
}

function* parseUnaryArithmetic(parser: Parser): ParseTask<Expression | null> {
  const before = parser.tokens[parser.current - 1];
  // `count++` and `count--` of other languages: one sign that touches the same sign between values, with no value
  // after it. A line goes on after a binary operator but not after a sign (V30 §1), so this sign ends its line.
  const touching =
    before !== undefined &&
    parser.peek().kind === before.kind &&
    before.span.end.offset === parser.peek().span.start.offset;
  const operators: Token[] = [];
  while (parser.check(TokenKind.Plus) || parser.check(TokenKind.Minus)) {
    operators.push(parser.advance());
    if (!touching || operators.length > 1) parser.skipContinuationNewlines();
  }
  const sign = operators.at(-1);
  if (sign === undefined) return yield* parseChild(parsePostfix(parser));
  const increment =
    touching && operators.length === 1
      ? FOREIGN_FORMS.get(before!.lexeme + sign.lexeme)
      : undefined;
  let expression = yield* parseChild(
    parseOperand(
      parser,
      sign.lexeme,
      () => parseUnaryArithmetic(parser),
      increment === undefined
        ? "Expected an expression after the unary operator."
        : (mark) =>
            parser.reportMissing(
              mark,
              parserDiagnosticCode.foreignForm,
              increment.message,
              spanFrom(before!.span, sign.span),
            ),
      (nots) => reportNotAfterArithmetic(parser, sign.lexeme, nots),
    ),
  );
  if (expression === null) return null;
  for (let index = operators.length - 1; index >= 0; index -= 1) {
    const operator = operators[index]!;
    // EVIDENCE: invariant: operators contains only the plus/minus tokens collected by the loop above.
    expression = unary(operator, expression, operator.lexeme as "+" | "-");
  }
  return expression;
}

function* parsePostfix(parser: Parser): ParseTask<Expression | null> {
  const start = parser.current;
  let expression = yield* parseChild(parsePrimary(parser));
  while (expression !== null) {
    parser.current = parser.afterLineBreak(parser.current);
    if (
      (parser.check(TokenKind.LeftBracket) || parser.check(TokenKind.LeftParenthesis)) &&
      parser.previous().span.end.offset < parser.peek().span.start.offset
    )
      parser.shared.bracketsApart.add(parser.current);
    if (parser.match(TokenKind.Dot)) {
      if (!isWord(parser.peek())) {
        parser.reportInsertion(
          parserDiagnosticCode.expectedPropertyAfterDot,
          "Expected a property name after '.'.",
        );
        return expression;
      }
      const property = parser.identifier(parser.advance());
      expression = Object.freeze({
        kind: "propertyAccessExpression",
        object: expression,
        property,
        span: spanFrom(expression.span, property.span),
      } satisfies PropertyAccessExpression);
      continue;
    }
    if (parser.match(TokenKind.LeftBracket)) {
      const start = expression;
      const opener = parser.current - 1;
      parser.skipNewlines();
      if (parser.atGroupEnd(true)) {
        parser.reportMissingCloser(
          parserDiagnosticCode.expectedExpression,
          "Expected an expression.",
        );
        return expression;
      }
      const index = yield* parseChild(
        parser.withinDelimiters(parser.parseRequiredExpressionTask()),
      );
      parser.skipNewlines();
      if (index === null || !parser.match(TokenKind.RightBracket)) {
        if (index !== null) {
          parser.reportPartEnd(
            parserDiagnosticCode.expectedDelimiter,
            "Expected ']' after the index expression.",
            opener,
          );
        }
        return expression;
      }
      expression = Object.freeze({
        kind: "indexExpression",
        object: start,
        index,
        span: spanFrom(start.span, parser.previous().span),
      });
      continue;
    }
    if (parser.match(TokenKind.LeftParenthesis)) {
      if (
        expression.kind === "identifier" &&
        (expression.name === "findImages" || expression.name === "findScripts")
      ) {
        expression = yield* parseChild(
          parser.withinDelimiters(
            finishFindQuery(
              parser,
              expression,
              parser.previous(),
              expression.name === "findImages" ? "images" : "scripts",
            ),
          ),
        );
        continue;
      }
      const call: CallExpression = yield* parseChild(
        parser.withinDelimiters(finishCall(parser, expression, parser.previous())),
      );
      expression = calledProperty(call) ?? call;
      continue;
    }
    break;
  }
  return expression === null ? null : parseUnitSuffix(parser, expression, start);
}

/** The property that `call` reads where it is one written as a call, `toys.random()`, also `(toys.random)()` (V30 §5). */
function calledProperty(call: CallExpression): PropertyAccessExpression | null {
  const callee = unwrap(call.callee);
  if (callee.kind !== "propertyAccessExpression" || call.arguments.length > 0) return null;
  const name = `${callee.property.name}()`;
  if (!isCalledProperty(name)) return null;
  return Object.freeze({
    ...callee,
    property: Object.freeze({ ...callee.property, name }),
    span: call.span,
  });
}

export function* finishCall(
  parser: Parser,
  callee: Expression,
  left: Token,
): ParseTask<CallExpression> {
  const opener = parser.current - 1;
  parser.shared.partGroups.set(opener, "call");
  let nameWithEquals = false;
  const argumentsList: CallArgument[] = [];
  let sawPositional = false;
  let sawNamed = false;
  parser.skipNewlines();
  while (!parser.check(TokenKind.RightParenthesis) && !parser.check(TokenKind.EndOfFile)) {
    if (parser.atGroupEnd(true)) break;
    let argument: CallArgument | null = null;
    nameWithEquals = parser.atNameWithEquals();
    if (isWord(parser.peek()) && parser.peek(1).kind === TokenKind.Colon) {
      const name = parser.identifier(parser.advance());
      parser.advance();
      const value = yield* parseChild(parser.parseColonValueTask(true));
      if (value !== null) {
        argument = Object.freeze({
          kind: "namedArgument",
          name,
          value,
          span: spanFrom(name.span, value.span),
        } satisfies NamedArgument);
      }
      sawNamed = true;
    } else {
      const start = parser.current;
      const value = yield* parseChild(
        parser.parseRequiredExpressionTask(nameWithEquals ? EQUALS_FOR_COLON.call : undefined),
      );
      if (value !== null) {
        argument = Object.freeze({
          kind: "positionalArgument",
          value,
          span: copySpan(value.span),
        } satisfies PositionalArgument);
      }
      if (sawNamed && value !== null) reportPositionalAfterNamed(parser, value.span, start);
      sawPositional = true;
    }
    if (argument !== null) argumentsList.push(argument);
    parser.skipNewlines();
    if (parser.atNamedPartAfterComma("words")) adviseBoundedSay(parser, opener);
    if (!parser.match(TokenKind.Comma)) break;
    parser.skipNewlines();
    if (parser.check(TokenKind.RightParenthesis)) {
      parser.reportInsertion(
        parserDiagnosticCode.expectedExpression,
        "Expected an argument after ','.",
      );
      break;
    }
  }

  let end = left.span;
  if (parser.match(TokenKind.RightParenthesis)) end = parser.previous().span;
  else {
    // Without any `)`, a `=` on the next line may be an assignment, as in `let next = random(` before `log = "x"`.
    const equals =
      nameWithEquals &&
      parser.check(TokenKind.Equal) &&
      parser.tokens[parser.closerOf(opener) ?? opener]!.kind === TokenKind.RightParenthesis;
    if (equals) parser.equalsInCall = parser.current;
    parser.reportMissingCloser(
      parserDiagnosticCode.expectedDelimiter,
      equals ? EQUALS_FOR_COLON.call : "Expected ')' after the function arguments.",
      opener,
    );
    if (argumentsList.length > 0) end = argumentsList.at(-1)!.span;
  }
  return Object.freeze({
    kind: "callExpression",
    callee,
    arguments: Object.freeze(argumentsList),
    argumentStyle: sawNamed
      ? sawPositional
        ? "mixed"
        : "named"
      : sawPositional
        ? "positional"
        : "none",
    span: spanFrom(callee.span, end),
  });
}

function* parsePrimary(parser: Parser): ParseTask<Expression | null> {
  const token = parser.peek();
  const command = parser.commandAt("value");
  if (command !== null && isAsk(command)) {
    // An earlier name, such as `choose`, is an error that names the fix, and the ask is read as written (#830).
    const renamed = commandFacts(command)?.renamed;
    if (renamed !== undefined)
      parser.reportToken(
        parserDiagnosticCode.unsupportedInteractionForm,
        `'${command}' is now called '${renamed}', like the other asks that wait for the player's answer. Write '${renamed}' instead.`,
        token,
      );
    const { interaction } = COMMANDS[command];
    const ask = parseInteractionExpression(parser, interaction);
    // A mode before a list of buttons is found by reading ahead, so a choice in that list is read once.
    return yield* parseChild(isChoiceAsk(interaction) ? parser.parseOnce("choice", ask) : ask);
  }
  if (
    parser.checkIdentifier("askImage") &&
    ((parser.peek(1).kind === TokenKind.KeywordAs && !parser.storageDelimiters.has("as")) ||
      (parser.peek(1).kind === TokenKind.Identifier &&
        PRESENTATION_MODES.has(parser.peek(1).lexeme)))
  )
    return yield* parseChild(parseAskImageForm(parser));
  switch (command) {
    case null:
      break;
    case "showButton": {
      const parts = yield* parseChild(parseShowButtonParts(parser));
      return parts === null ? null : Object.freeze({ kind: "showButtonExpression", ...parts });
    }
    case "showPopup": {
      const parts = yield* parseChild(parseShowPopupParts(parser));
      return parts === null ? null : Object.freeze({ kind: "showPopupExpression", ...parts });
    }
    case "timer": {
      const parts = yield* parseChild(parseTimerParts(parser));
      return parts === null ? null : Object.freeze({ kind: "timerExpression", ...parts });
    }
    case "showCamera": {
      const parts = parseShowCameraParts(parser);
      return parts === null ? null : Object.freeze({ kind: "showCameraExpression", ...parts });
    }
    case "showPermanentButton": {
      const parts = yield* parseChild(parseShowPermanentButtonParts(parser));
      return parts === null
        ? null
        : Object.freeze({ kind: "showPermanentButtonExpression", ...parts });
    }
    case "playAudio":
    case "playVideo": {
      const parts = yield* parseChild(parseMediaParts(parser));
      return parts === null ? null : Object.freeze({ kind: "playMediaExpression", ...parts });
    }
    case "load":
      return yield* parseChild(parseLoadExpression(parser));
    case "importText":
      return yield* parseChild(parseImportTextExpression(parser));
    default:
      return command satisfies never;
  }
  // At the start of a line outside brackets, `say` begins a statement, so a value continued onto it ends before it.
  if (
    parser.check(TokenKind.KeywordSay) &&
    (parser.insideDelimiters || parser.previous()?.kind !== TokenKind.Newline)
  ) {
    const parts = yield* parseChild(parseSayValue(parser));
    return parts === null ? null : Object.freeze({ kind: "sayExpression", ...parts });
  }
  if (parser.match(TokenKind.NumberLiteral)) {
    return parseDurationUnit(parser, numberLiteral(parser, token), parser.current - 1);
  }
  if (parser.match(TokenKind.KeywordTrue)) {
    return Object.freeze({ kind: "booleanLiteral", value: true, span: copySpan(token.span) });
  }
  if (parser.match(TokenKind.KeywordFalse)) {
    return Object.freeze({ kind: "booleanLiteral", value: false, span: copySpan(token.span) });
  }
  if (parser.match(TokenKind.KeywordNull)) {
    return Object.freeze({ kind: "nullLiteral", value: null, span: copySpan(token.span) });
  }
  if (parser.checkIdentifier("dict") && parser.peek(1).kind === TokenKind.LeftBrace) {
    parser.advance();
    parser.advance();
    return yield* parseChild(parser.withinDelimiters(parseDictLiteral(parser, token)));
  }
  // The protected constant `pi` (V30 §13) is the number it names, and like a number it may take a unit: `pi rad`.
  if (parser.checkIdentifier("pi")) {
    parser.advance();
    return parseDurationUnit(
      parser,
      Object.freeze({
        kind: "numberLiteral",
        raw: "pi",
        value: 3.141592653589793,
        numericType: "number",
        span: copySpan(token.span),
      }),
      parser.current - 1,
    );
  }
  if (
    parser.match(TokenKind.Identifier) ||
    parser.match(TokenKind.KeywordSpeaker) ||
    parser.match(TokenKind.KeywordWait)
  ) {
    return parser.identifier(token);
  }
  if (parser.match(TokenKind.StringStart)) {
    return yield* parseChild(parser.withoutEnclosingDelimiters(parseStringLiteral(parser, token)));
  }
  if (parser.match(TokenKind.RegexLiteral)) {
    const source = tokenValue(token);
    // The lexer reported a literal without its closing slash.
    if (token.lexeme.length < source.length + 2) {
      parser.unclosedLiterals += 1;
      return null;
    }
    return Object.freeze({
      kind: "regexLiteral",
      source,
      flags: token.lexeme.slice(source.length + 2),
      span: copySpan(token.span),
    });
  }
  if (parser.match(TokenKind.LeftParenthesis)) {
    if (parser.current - 1 === parser.conditionPart) parser.conditionPart = parser.current;
    return yield* parseChild(parser.withinDelimiters(parseParenthesized(parser, token)));
  }
  if (parser.match(TokenKind.LeftBracket)) {
    return yield* parseChild(
      parser.withinDelimiters(parseCollectionLiteralElements(parser, token, "listLiteral")),
    );
  }
  // The `{` of a block head's block is no value (see `Parser.atHeadBlock`).
  if (parser.check(TokenKind.LeftBrace) && !parser.atHeadBlock()) {
    parser.advance();
    return yield* parseChild(parser.withinDelimiters(parseObjectLiteral(parser, token)));
  }
  if (parser.match(TokenKind.KeywordSet)) {
    if (!parser.match(TokenKind.LeftBracket)) {
      parser.reportInsertion(parserDiagnosticCode.expectedDelimiter, "Expected '[' after 'set'.");
      return null;
    }
    return yield* parseChild(
      parser.withinDelimiters(parseCollectionLiteralElements(parser, token, "setLiteral")),
    );
  }
  // The lexer took this `/` for division, but a value starts here (see `parse`).
  if (token.kind === TokenKind.Slash) parser.regexStarts.push(token.span.start.offset);
  return null;
}

function binary(
  left: Expression,
  right: Expression,
  operator: BinaryExpression["operator"],
  operatorSpan: SourceSpan,
): BinaryExpression {
  return Object.freeze({
    kind: "binaryExpression",
    operator,
    left,
    right,
    operatorSpan: copySpan(operatorSpan),
    span: spanFrom(left.span, right.span),
  });
}

function unary(
  operatorToken: Token,
  operand: Expression,
  operator: UnaryExpression["operator"],
): UnaryExpression {
  return Object.freeze({
    kind: "unaryExpression",
    operator,
    operand,
    span: spanFrom(operatorToken.span, operand.span),
  });
}

/** Reports the argument at `span`, which starts at token `start`. */
function reportPositionalAfterNamed(parser: Parser, span: SourceSpan, start: number): void {
  const message =
    "A positional argument may not follow a named argument. Move it before the named arguments, or name it too.";
  parser.reportSpan(
    parserDiagnosticCode.mixedArguments,
    parser.numberWithComma(start, message) ?? message,
    span,
  );
}

/** The span of the word operator `kind` when it comes next, which it consumes, or `null`. */
function matchOperator(parser: Parser, kind: TokenKind): SourceSpan | null {
  return parser.match(kind) ? parser.previous().span : null;
}

/**
 * `not`, or `!`, which is reported and read as `not` (V30 §39). Right after an operator that `not` cannot follow, as
 * the `==` of `a == !b` (`afterOperator`), the message for a `!` names no code to paste in its place.
 */
export function matchNot(parser: Parser, afterOperator = false): boolean {
  return (
    parser.match(TokenKind.KeywordNot) ||
    matchSymbol(
      parser,
      TokenKind.Bang,
      "one",
      afterOperator ? "! after an operator" : undefined,
    ) !== null
  );
}

/**
 * A symbol that other languages use for a word operator, such as `&&` for `and`: reports the word once
 * (`FOREIGN_FORMS`) and returns the symbol's span, so that parsing continues as with the word (V30 §5, §39), or returns
 * `null` when it does not come next. The symbol is one token of `kind`, as `!`, one or two, as `|` or `||`, or two
 * that touch, as `??`, which is not the `?` of a type. The message is that of `written`, or else of the symbol.
 */
function matchSymbol(
  parser: Parser,
  kind: TokenKind,
  form: "one" | "oneOrTwo" | "two",
  written?: string,
): SourceSpan | null {
  const first = parser.peek();
  const second = parser.peek(1);
  if (first.kind !== kind) return null;
  const touching = second.kind === kind && second.span.start.offset === first.span.end.offset;
  if (form === "two" && !touching) return null;
  parser.advance();
  const last = form !== "one" && second.kind === kind ? parser.advance() : first;
  const symbol = last === first ? first.lexeme : first.lexeme + last.lexeme;
  const span = spanFrom(first.span, last.span);
  parser.reportSpan(
    parserDiagnosticCode.foreignForm,
    FOREIGN_FORMS.get(written ?? symbol)!.message,
    span,
  );
  return span;
}

/** Arithmetic or a range, which `otherwise` takes as an operand only in parentheses (owner decision on #850). */
function isArithmetic(expression: Expression): expression is BinaryExpression | RangeExpression {
  return (
    expression.kind === "rangeExpression" ||
    (expression.kind === "binaryExpression" && ARITHMETIC_OPERATORS.has(expression.operator))
  );
}

/** An `otherwise` without parentheses, which a comparison, a type test, `not`, `and`, or `or` takes only in them. */
function isOtherwise(expression: Expression): expression is BinaryExpression {
  return expression.kind === "binaryExpression" && expression.operator === "otherwise";
}

/** A sign before a value, as in `-x`, which `otherwise` takes as its left operand only in parentheses. */
function isSign(expression: Expression): expression is UnaryExpression {
  return expression.kind === "unaryExpression" && expression.operator !== "not";
}

function binaryOperator(token: Token): BinaryExpression["operator"] {
  // EVIDENCE: invariant: precedence parsers call this only after matching a binary-operator token kind.
  return token.lexeme as BinaryExpression["operator"];
}
