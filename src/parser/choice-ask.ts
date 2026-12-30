import type { Expression, InteractionChoiceOption } from "../ast.js";
import { askOptionNames } from "../ask-options.js";
import { staticText, unwrap } from "../expression-children.js";
import { KEYWORD_TOKENS, isIdentifierPart, isIdentifierStart } from "../language-facts.js";
import { parseChild, type ParseTask } from "../parse-continuation.js";
import type { SourceSpan } from "../source.js";
import { TokenKind, type Token } from "../token.js";
import { askOptionAt, mayNameEnclosingPart } from "./ask-surroundings.js";
import { parserDiagnosticCode } from "./diagnostic-codes.js";
import { numberLiteral } from "./literals.js";
import { CHOICE_OTHER_VALUE, CHOICE_VALUE_FIRST } from "./name-and-value.js";
import { adviseBoundedSay } from "./say.js";
import type { Parser } from "./statement-parser.js";
import { copySpan, isWord, spanFrom } from "./tokens.js";

// What an `askChoice` reads after its speaker and its mode (V30 §19, §20): its buttons, and around them its question
// and its `prefill:`.

const PREFILL_LAST =
  "askChoice takes one 'prefill:', after its options, as in 'askChoice 5, 10, prefill: 10'.";
const ONE_MESSAGE = `askChoice takes one 'message:', before or after all its options, as in 'askChoice "Soft", "Hard", message: "How?"'.`;

export interface ChoiceParts {
  readonly options: readonly InteractionChoiceOption[];
  readonly question: Expression | null;
  readonly prefill: Expression | null;
  /** Whether the choice shows the default yes/no buttons, as it writes no option of its own. */
  readonly yesNo: boolean;
  /** Where the last part read ends, or the `)`; `null` where nothing was read. */
  readonly end: SourceSpan | null;
}

/** The parts in the parentheses that open here: those of the compact form, which `)` ends. */
export function* parseBoundedChoiceParts(
  parser: Parser,
  commandIndex: number,
): ParseTask<ChoiceParts> {
  const opener = parser.current;
  parser.advance();
  parser.shared.partGroups.set(opener, "call");
  parser.skipNewlines();
  const parts = yield* parseChild(readChoiceParts(parser, commandIndex, true));
  parser.skipNewlines();
  if (parser.match(TokenKind.RightParenthesis))
    return { ...parts, end: copySpan(parser.previous().span) };
  parser.reportMissingCloser(
    parserDiagnosticCode.expectedDelimiter,
    "Expected ')' after the options of askChoice.",
    opener,
  );
  return parts;
}

/** The parts of a compact `askChoice`, whose command is the token at `commandIndex`. */
export function parseChoiceParts(parser: Parser, commandIndex: number): ParseTask<ChoiceParts> {
  return readChoiceParts(parser, commandIndex, false);
}

function* readChoiceParts(
  parser: Parser,
  commandIndex: number,
  bounded: boolean,
): ParseTask<ChoiceParts> {
  const options: InteractionChoiceOption[] = [];
  const named: Record<ChoiceName, Expression | null> = { message: null, prefill: null };
  let end: SourceSpan | null = null;
  let missingOptionWasReported = false;
  let prefillSpan: SourceSpan | null = null;
  // In parentheses every name is the choice's, not one of what surrounds it.
  const mayNameOther = () => !bounded && mayNameEnclosingPart(parser, commandIndex);
  // Before anything else the `{` of a block ends the ask, as in `if askChoice {`; later one may start an option.
  while (end === null ? !atChoiceEnd(parser) : !isInteractionChoiceTerminator(parser)) {
    // The settings' names stand for no button, wherever they are written.
    const name = choiceNameAt(parser, 0);
    if (name !== null) {
      const nameSpan = parser.advance().span;
      parser.advance();
      const mark = parser.mark();
      const value = yield* parseChild(parser.parseColonValueTask(false));
      if (value === null) {
        parser.reportMissing(
          mark,
          parserDiagnosticCode.expectedInteractionText,
          name === "prefill"
            ? "Expected a prefill value after 'prefill:'."
            : "Expected the question after 'message:'.",
        );
        if (parser.previous().kind === TokenKind.Newline && parser.atStatementStart())
          parser.recoveredAtStatementBoundary = true;
        break;
      }
      end = value.span;
      if (named[name] !== null) {
        parser.reportSpan(
          parserDiagnosticCode.unsupportedInteractionForm,
          NAME_RULES[name],
          nameSpan,
        );
        parser.skipInteractionRest();
        break;
      }
      named[name] = value;
      if (name === "prefill") prefillSpan = nameSpan;
      if (atChoiceEnd(parser)) break;
      const next = parser.offsetAfterComma();
      // Before the buttons anything may follow the question; after them, only the other setting.
      if (next === null || (options.length > 0 && choiceNameAt(parser, next) === null)) {
        parser.reportSpan(
          parserDiagnosticCode.unsupportedInteractionForm,
          (name === "prefill" ? parser.numberWithComma(parser.current + 1, PREFILL_LAST) : null) ??
            NAME_RULES[name],
          parser.peek().span,
        );
        parser.skipInteractionRest();
        break;
      }
      takeComma(parser);
      if (!atMissingOption(parser)) continue;
      missingOptionWasReported = true;
      break;
    }
    if (prefillSpan !== null) {
      missingOptionWasReported = true;
      parser.reportSpan(parserDiagnosticCode.expectedChoiceOption, PREFILL_LAST, prefillSpan);
      parser.skipInteractionRest();
      break;
    }
    const refusedWord = isRefusedChoiceValue(parser) && !(options.length > 0 && mayNameOther());
    if (refusedWord) {
      const word = parser.peek();
      parser.reportSpan(
        parserDiagnosticCode.expectedChoiceOption,
        `'${word.lexeme}' is a word of the language, so it cannot be a button's value before ':'. Use another name, or ${buttonObjectAdvice(parser, 2, word.lexeme)}`,
        word.span,
      );
    }
    const optionValue =
      refusedWord || atChoiceValue(parser, 0)
        ? interactionChoiceValue(parser, parser.advance())
        : null;
    let colonSpan: SourceSpan | null = null;
    if (optionValue !== null) {
      parser.advance();
      colonSpan = copySpan(parser.previous().span);
    }
    const mark = parser.mark();
    const expression = yield* parseChild(
      optionValue === null ? parser.parseOr() : parser.parseColonValueTask(false),
    );
    if (expression === null) {
      missingOptionWasReported = true;
      parser.reportMissing(
        mark,
        parserDiagnosticCode.expectedChoiceOption,
        optionValue === null
          ? "Expected at least one choice option."
          : "Expected a choice option expression after ':'.",
      );
      if (parser.atStatementStart()) {
        parser.recoveredAtStatementBoundary = true;
      }
      break;
    }
    let separatorSpan: SourceSpan | null = null;
    // As for a prefill, inside delimiters a comma on the next line continues the options.
    const commaOffset = parser.offsetAfterComma();
    if (commaOffset !== null) {
      if (!bounded && atChoiceValue(parser, commaOffset))
        adviseBoundedSay(parser, parser.shared.openers[commandIndex]);
      separatorSpan = takeComma(parser);
    }
    options.push(
      Object.freeze({
        kind: "interactionChoiceOption",
        value: optionValue,
        colonSpan,
        expression,
        separatorSpan,
        span: spanFrom(optionValue?.span ?? expression.span, expression.span),
      }),
    );
    end = expression.span;
    if (separatorSpan === null) {
      if (!atChoiceEnd(parser) && !parser.recoveredAtStatementBoundary) {
        if (parser.check(TokenKind.KeywordAs)) {
          parser.reportSpan(
            parserDiagnosticCode.unsupportedInteractionForm,
            "The 'as speaker' clause must appear immediately after 'askChoice'.",
            parser.peek().span,
          );
        } else {
          parser.reportSpan(
            parserDiagnosticCode.expectedChoiceSeparator,
            choiceSeparatorMessage(parser, options, mayNameOther),
            parser.peek().span,
          );
        }
        if (bounded) parser.skipInteractionRest();
        else parser.synchronizeStatement();
      }
      break;
    }
    if (atMissingOption(parser)) {
      missingOptionWasReported = true;
      break;
    }
  }
  const { message, prefill } = named;
  const written = message === null ? loneText(options) : null;
  if (missingOptionWasReported || (options.length > 0 && written === null))
    return { options, question: message, prefill, yesNo: false, end };
  return { options: [], question: message ?? written, prefill, yesNo: true, end };
}

/** The text that is the only option, literal or with `${…}`, which is the question of the default yes/no buttons. */
function loneText(options: readonly InteractionChoiceOption[]): Expression | null {
  const [option, second] = options;
  if (option === undefined || second !== undefined || option.value !== null) return null;
  return unwrap(option.expression).kind === "stringLiteral" ? option.expression : null;
}

type ChoiceName = "message" | "prefill";
const NAME_RULES: Readonly<Record<ChoiceName, string>> = {
  message: ONE_MESSAGE,
  prefill: PREFILL_LAST,
};

function choiceNameAt(parser: Parser, offset: number): ChoiceName | null {
  const name = askOptionAt(parser, offset, askOptionNames("choice"));
  return name === "message" || name === "prefill" ? name : null;
}

/** Takes the `,` here, which inside delimiters may start the next line, and the line breaks after it. */
function takeComma(parser: Parser): SourceSpan {
  while (parser.check(TokenKind.Newline)) parser.advance();
  const comma = copySpan(parser.advance().span);
  parser.skipContinuationNewlines();
  return comma;
}

/** Whether nothing stands after the comma just taken, which is reported. */
function atMissingOption(parser: Parser): boolean {
  if (!isInteractionChoiceTerminator(parser)) return false;
  parser.reportInsertion(
    parserDiagnosticCode.expectedChoiceOption,
    "Expected a choice option after ','.",
  );
  return true;
}

/** Whether the choice ends here, also before the `{` of the block in whose head it stands. */
function atChoiceEnd(parser: Parser): boolean {
  return (
    isInteractionChoiceTerminator(parser) ||
    (parser.blockEndsCompactInteraction && parser.check(TokenKind.LeftBrace))
  );
}

/** Whether a button's value and its `:` stand at `offset`: a name, also that of a setting, a number, true or false. */
function atChoiceValue(parser: Parser, offset: number): boolean {
  const { kind } = parser.peek(offset);
  return (
    (kind === TokenKind.Identifier ||
      kind === TokenKind.NumberLiteral ||
      kind === TokenKind.KeywordTrue ||
      kind === TokenKind.KeywordFalse) &&
    parser.peek(offset + 1).kind === TokenKind.Colon
  );
}

/**
 * Whether a word of the language stands here before a `:`, where a button's value may not be one. V30 §20 takes
 * `true:` and `false:` as boolean buttons, and `wait` is no reserved word (V30 §38).
 */
function isRefusedChoiceValue(parser: Parser): boolean {
  const token = parser.peek();
  return (
    isWord(token) &&
    token.kind !== TokenKind.Identifier &&
    token.kind !== TokenKind.KeywordTrue &&
    token.kind !== TokenKind.KeywordFalse &&
    token.kind !== TokenKind.KeywordWait &&
    parser.peek(1).kind === TokenKind.Colon
  );
}

/**
 * What to say where no `,` follows the last of the `options` of an `askChoice`. After the first option a name may belong
 * to what surrounds the ask.
 */
function choiceSeparatorMessage(
  parser: Parser,
  options: readonly InteractionChoiceOption[],
  mayNameOther: () => boolean,
): string {
  const { value, expression } = options.at(-1)!;
  const afterNext = parser.peek(1).kind;
  if (
    value !== null ||
    !parser.check(TokenKind.Colon) ||
    // (in a block's head, a `:` at the end of the line has no text after it to be the button's)
    (parser.blockEndsCompactInteraction &&
      (afterNext === TokenKind.Newline || afterNext === TokenKind.EndOfFile)) ||
    (options.length > 1 && mayNameOther())
  )
    return "Expected ',' or the end of the statement after a choice option.";
  // Before a `:` the option read as a button's text may be its value.
  return expression.kind === "stringLiteral"
    ? quotedChoiceValueMessage(parser, expression)
    : CHOICE_OTHER_VALUE;
}

/** The error for a button's value in quotes: the name without them, or a button object where the text is no name. */
function quotedChoiceValueMessage(parser: Parser, value: Expression): string {
  const text = staticText(value);
  const named = text !== undefined && isChoiceValueName(text);
  // Before a number, the text in quotes may be the button's, as in `askChoice "Slow": 1`. Before a variable it may be,
  // too, but that one in front of the `:` would give its name.
  if (parser.peek(parser.peek(1).kind === TokenKind.Minus ? 2 : 1).kind === TokenKind.NumberLiteral)
    return `${CHOICE_VALUE_FIRST} If the text in quotes is the value, ${named ? `write '${text}:' without the quotes.` : "it stands after 'value:' in an object, with the button's text after 'text:'."}`;
  if (named)
    return `A button's value stands before ':' without quotes. Write '${text}:' instead of '"${text}":'.`;
  const advice = buttonObjectAdvice(parser, 1, text);
  return `Text in quotes cannot be a button's value before ':'. ${advice[0]!.toUpperCase()}${advice.slice(1)}`;
}

/**
 * How to write a button whose value cannot stand before `:` as an object: as code only where its text stands at
 * `offset`, since a list or a variable there may give several buttons, and where the value reads the same in quotes.
 */
function buttonObjectAdvice(parser: Parser, offset: number, value: string | undefined): string {
  if (parser.peek(offset).kind !== TokenKind.StringStart)
    return "write each button that has this value as an object with its own 'value:' and 'text:'.";
  return value === undefined || /["\\\r\n]|\$\{/u.test(value)
    ? "write this button as an object, with this value after 'value:' and the button's text after 'text:'."
    : `write this button as an object, as in '{ value: "${value}", text: "Button text" }'.`;
}

/** Whether `text` written before a `:` gives that text as a button's value. */
function isChoiceValueName(text: string): boolean {
  return (
    text !== "" &&
    isIdentifierStart(text[0]!) &&
    [...text].every(isIdentifierPart) &&
    !KEYWORD_TOKENS.has(text) &&
    !askOptionNames("choice").includes(text)
  );
}

function isInteractionChoiceTerminator(parser: Parser): boolean {
  return (
    parser.check(TokenKind.Newline) ||
    parser.check(TokenKind.EndOfFile) ||
    parser.check(TokenKind.RightBrace) ||
    parser.check(TokenKind.RightParenthesis) ||
    parser.check(TokenKind.RightBracket) ||
    parser.check(TokenKind.InterpolationEnd) ||
    parser.atStorageDelimiter()
  );
}

function interactionChoiceValue(
  parser: Parser,
  token: Token,
): NonNullable<InteractionChoiceOption["value"]> {
  if (token.kind === TokenKind.NumberLiteral) return numberLiteral(parser, token);
  if (token.kind === TokenKind.KeywordTrue || token.kind === TokenKind.KeywordFalse)
    return Object.freeze({
      kind: "booleanLiteral",
      value: token.kind === TokenKind.KeywordTrue,
      span: copySpan(token.span),
    });
  return parser.identifier(token);
}
