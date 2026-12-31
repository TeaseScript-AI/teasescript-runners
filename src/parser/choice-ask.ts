import type { Expression, Identifier, InteractionChoiceOption, NumberLiteral } from "../ast.js";
import { askOptionNames } from "../ask-options.js";
import { staticText } from "../expression-children.js";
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

type ChoiceName = "message" | "prefill";
/** What an `askChoice` is made of: its buttons, next to each other, and its two settings. */
export type ChoicePart = "options" | ChoiceName;

/** What may follow the parts `written` so far, which are in their order, the buttons as one part. */
function nextChoiceParts(written: readonly ChoicePart[]): readonly ChoicePart[] {
  const hasOptions = written.includes("options");
  const next: ChoicePart[] = [];
  if (!hasOptions || written.at(-1) === "options") next.push("options");
  if (!written.includes("message")) next.push("message");
  if (hasOptions && !written.includes("prefill")) next.push("prefill");
  return next;
}

export interface ChoiceParts {
  readonly options: readonly InteractionChoiceOption[];
  readonly question: Expression | null;
  readonly prefill: Expression | null;
  /** Where the last part read ends, or the `)`; `null` where nothing was read. */
  readonly end: SourceSpan | null;
  /** Whether an error already says that a part is missing or in a wrong place. */
  readonly failed: boolean;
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

/** How the choice that is read is written, for what an error says about it. */
interface ChoiceForm {
  readonly commandIndex: number;
  /** In parentheses, which hold only parts of the choice. */
  readonly bounded: boolean;
  /** Whether a name after the first button may belong to what surrounds the ask. */
  readonly mayNameOther: () => boolean;
}

function* readChoiceParts(
  parser: Parser,
  commandIndex: number,
  bounded: boolean,
): ParseTask<ChoiceParts> {
  const options: InteractionChoiceOption[] = [];
  const form: ChoiceForm = {
    commandIndex,
    bounded,
    mayNameOther: () =>
      options.length > 0 && !bounded && mayNameEnclosingPart(parser, commandIndex),
  };
  const written: ChoicePart[] = [];
  let question: Expression | null = null;
  let prefill: Expression | null = null;
  let end: SourceSpan | null = null;
  let failed = false;
  while (!isInteractionChoiceTerminator(parser)) {
    // The settings' names stand for no button, wherever they are written.
    const name = choiceNameAt(parser, 0);
    const start = parser.peek().span;
    const button = name === null ? yield* parseChild(readButton(parser, form)) : null;
    const value =
      name === null ? (button?.expression ?? null) : yield* parseChild(readSetting(parser, name));
    if (value === null) {
      failed = true;
      break;
    }
    end = value.span;
    const part = name ?? "options";
    if (name !== null && !nextChoiceParts(written).includes(name)) {
      failed = true;
      parser.reportSpan(
        name === "prefill" && options.length === 0
          ? parserDiagnosticCode.expectedChoiceOption
          : parserDiagnosticCode.unsupportedInteractionForm,
        NAME_RULES[name],
        start,
      );
      parser.skipInteractionRest();
      break;
    }
    if (name === "message") question = value;
    else if (name === "prefill") prefill = value;
    if (written.at(-1) !== part) written.push(part);
    const separator = readChoiceSeparator(parser, form, written, button);
    failed = separator.failed;
    if (button !== null)
      options.push(
        Object.freeze({
          kind: "interactionChoiceOption",
          ...button,
          separatorSpan: separator.span,
          span: spanFrom(button.value?.span ?? value.span, value.span),
        }),
      );
    if (failed || separator.span === null) break;
  }
  if (options.length === 0 && !failed) {
    failed = true;
    parser.reportInsertion(
      parserDiagnosticCode.expectedChoiceOption,
      "Expected at least one choice option.",
    );
  }
  return { options, question, prefill, end, failed };
}

/** The value of the setting `name` here, or `null` once its absence is reported. */
function* readSetting(parser: Parser, name: ChoiceName): ParseTask<Expression | null> {
  parser.advance();
  parser.advance();
  const mark = parser.mark();
  const value = yield* parseChild(parser.parseColonValueTask(false));
  if (value !== null) return value;
  parser.reportMissing(
    mark,
    parserDiagnosticCode.expectedInteractionText,
    name === "prefill"
      ? "Expected a prefill value after 'prefill:'."
      : "Expected the question after 'message:'.",
  );
  if (parser.previous().kind === TokenKind.Newline && parser.atStatementStart())
    parser.recoveredAtStatementBoundary = true;
  return null;
}

type Button = Pick<InteractionChoiceOption, "value" | "colonSpan" | "expression">;

/** The button here, or `null` once its absence is reported. */
function* readButton(parser: Parser, { mayNameOther }: ChoiceForm): ParseTask<Button | null> {
  if (isRefusedChoiceValue(parser) && !mayNameOther()) {
    const word = parser.peek();
    parser.reportSpan(
      parserDiagnosticCode.expectedChoiceOption,
      `'${word.lexeme}' is a word of the language, so it cannot be a button's value before ':'. Use another name, or ${buttonObjectAdvice(parser, 2, word.lexeme)}`,
      word.span,
    );
    return yield* parseChild(readLabelledButton(parser));
  }
  if (atChoiceValue(parser, 0)) return yield* parseChild(readLabelledButton(parser));
  const mark = parser.mark();
  const expression = yield* parseChild(parser.parseOr());
  if (expression !== null) return { value: null, colonSpan: null, expression };
  reportMissingButton(parser, mark, "Expected at least one choice option.");
  return null;
}

function* readLabelledButton(parser: Parser): ParseTask<Button | null> {
  const value = interactionChoiceValue(parser, parser.advance());
  const colonSpan = copySpan(parser.advance().span);
  const mark = parser.mark();
  const expression = yield* parseChild(parser.parseColonValueTask(false));
  if (expression !== null) return { value, colonSpan, expression };
  reportMissingButton(parser, mark, "Expected a choice option expression after ':'.");
  return null;
}

function reportMissingButton(
  parser: Parser,
  mark: ReturnType<Parser["mark"]>,
  message: string,
): void {
  parser.reportMissing(mark, parserDiagnosticCode.expectedChoiceOption, message);
  if (parser.atStatementStart()) parser.recoveredAtStatementBoundary = true;
}

/**
 * Takes the `,` after `button`, or after a setting where that is `null`, the last of the parts `written`. Without a `,`
 * the choice ends here (`span` is `null`); `failed` says that an error tells what else stands here, or that nothing
 * stands after the `,`.
 */
function readChoiceSeparator(
  parser: Parser,
  { commandIndex, bounded, mayNameOther }: ChoiceForm,
  written: readonly ChoicePart[],
  button: Button | null,
): { readonly span: SourceSpan | null; readonly failed: boolean } {
  const next = nextChoiceParts(written);
  // Inside delimiters the `,` may also start the next line.
  const offset = parser.offsetAfterComma();
  if (offset === null) {
    if (atChoiceEnd(parser) || parser.recoveredAtStatementBoundary)
      return { span: null, failed: false };
    if (parser.check(TokenKind.KeywordAs))
      parser.reportSpan(
        parserDiagnosticCode.unsupportedInteractionForm,
        "The 'as speaker' clause must appear immediately after 'askChoice'.",
        parser.peek().span,
      );
    else
      parser.reportSpan(
        parserDiagnosticCode.expectedChoiceSeparator,
        button !== null
          ? choiceSeparatorMessage(parser, button, mayNameOther)
          : `Expected ${next.length === 0 ? "" : "',' or "}the end of the statement after the ${written.at(-1) === "prefill" ? "prefill value" : "question"}.`,
        parser.peek().span,
      );
    if (bounded || button === null) parser.skipInteractionRest();
    else parser.synchronizeStatement();
    return { span: null, failed: true };
  }
  const comma = parser.check(TokenKind.Newline)
    ? parser.shared.newlineRuns.ends[parser.current]!
    : parser.current;
  parser.recordChoiceComma(parser.tokens[comma]!, next);
  if (next.includes("options") || choiceNameAt(parser, offset) !== null) {
    if (!bounded && atChoiceValue(parser, offset))
      adviseBoundedSay(parser, parser.shared.openers[commandIndex]);
    const span = takeComma(parser);
    return { span, failed: atMissingOption(parser) };
  }
  const last = written.at(-1) === "prefill" ? "prefill" : "message";
  const nothingAfter =
    CHOICE_ENDS.has(parser.peek(offset).kind) ||
    (!parser.insideDelimiters && parser.tokens[comma + 1]!.kind === TokenKind.Newline);
  parser.reportSpan(
    parserDiagnosticCode.unsupportedInteractionForm,
    nothingAfter
      ? next.length === 0
        ? "Remove this ',': askChoice takes nothing more."
        : `Remove this ',', or write '${next[0]}:' after it.`
      : ((last === "prefill" ? parser.numberWithComma(comma + 1, PREFILL_LAST) : null) ??
          NAME_RULES[last]),
    parser.tokens[comma]!.span,
  );
  parser.skipInteractionRest();
  return { span: null, failed: true };
}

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

/** Whether a button's value and its `:` stand at `offset`: a name, also that of a setting, or a number. */
function atChoiceValue(parser: Parser, offset: number): boolean {
  const { kind } = parser.peek(offset);
  return (
    (kind === TokenKind.Identifier || kind === TokenKind.NumberLiteral) &&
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
 * What to say where no `,` follows the button just read.
 */
function choiceSeparatorMessage(
  parser: Parser,
  { value, expression }: Button,
  mayNameOther: () => boolean,
): string {
  const afterNext = parser.peek(1).kind;
  if (
    value !== null ||
    !parser.check(TokenKind.Colon) ||
    // (in a block's head, a `:` at the end of the line has no text after it to be the button's)
    (parser.blockEndsCompactInteraction &&
      (afterNext === TokenKind.Newline || afterNext === TokenKind.EndOfFile)) ||
    mayNameOther()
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

/** What ends a choice wherever it stands, beside a line break. */
const CHOICE_ENDS: ReadonlySet<TokenKind> = new Set([
  TokenKind.EndOfFile,
  TokenKind.RightBrace,
  TokenKind.RightParenthesis,
  TokenKind.RightBracket,
  TokenKind.InterpolationEnd,
]);

function isInteractionChoiceTerminator(parser: Parser): boolean {
  return (
    parser.check(TokenKind.Newline) ||
    CHOICE_ENDS.has(parser.peek().kind) ||
    parser.atStorageDelimiter()
  );
}

function interactionChoiceValue(parser: Parser, token: Token): Identifier | NumberLiteral {
  return token.kind === TokenKind.NumberLiteral
    ? numberLiteral(parser, token)
    : parser.identifier(token);
}
