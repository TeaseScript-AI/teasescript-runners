import type { Expression, InteractionChoiceOption } from "../ast.js";
import { CHOICE_OPTIONS, type ChoiceCommand } from "../ask-options.js";
import { staticText, unwrap } from "../expression-children.js";
import { KEYWORD_TOKENS, isIdentifierPart, isIdentifierStart } from "../language-facts.js";
import { parseChild, type ParseTask } from "../parse-continuation.js";
import type { SourceSpan } from "../source.js";
import { TokenKind, type Token } from "../token.js";
import { askOptionAt, mayNameEnclosingPart } from "./ask-surroundings.js";
import { parserDiagnosticCode } from "./diagnostic-codes.js";
import { numberLiteral } from "./literals.js";
import { choiceOtherValue, choiceValueFirst } from "./name-and-value.js";
import { adviseBoundedSay } from "./say.js";
import type { Parser } from "./statement-parser.js";
import { copySpan, isExpressionStart, isWord, spanFrom } from "./tokens.js";

// What `askChoice` and `askChoices` read after their speaker and mode (V30 §19, §20): the buttons, and around them the
// question and the `prefill:`.

const prefillLast = (command: ChoiceCommand): string =>
  `${command} takes one 'prefill:', after its options, as in '${command} 5, 10, prefill: ${command === "askChoice" ? "10" : "[10]"}'.`;
const oneMessage = (command: ChoiceCommand): string =>
  `${command} takes one 'message:', before or after all its options, as in '${command} "Soft", "Hard", message: "How?"'.`;

type ChoiceName = (typeof CHOICE_OPTIONS)[number];
/** What a choice ask is made of: its buttons, next to each other, and its two settings. */
type ChoicePart = "options" | ChoiceName;

/**
 * What may follow the parts `written` so far, which are in their order, the buttons as one part. The default yes/no
 * buttons are not written, so `prefill:` may stand without options. It is in the order of the command's parameters.
 */
function nextChoiceParts(written: readonly ChoicePart[]): readonly ChoicePart[] {
  const hasPrefill = written.includes("prefill");
  const next: ChoicePart[] = [];
  if (written.at(-1) === "options" || (!written.includes("options") && !hasPrefill))
    next.push("options");
  if (!written.includes("message")) next.push("message");
  if (!hasPrefill) next.push("prefill");
  return next;
}

interface ChoiceParts {
  readonly options: readonly InteractionChoiceOption[];
  readonly question: Expression | null;
  readonly prefill: Expression | null;
  /** Whether the choice writes no button of its own: `askChoice` then shows the default yes/no buttons. */
  readonly yesNo: boolean;
  /** Where the last part read ends, or the `)`; `null` where nothing was read. */
  readonly end: SourceSpan | null;
  /** Whether an error already says that a part is missing or in a wrong place. */
  readonly failed: boolean;
}

/** The choice ask that is read, its command the token at `commandIndex`. */
interface ChoiceHead {
  readonly command: ChoiceCommand;
  readonly commandIndex: number;
  /** With a mode, which shows the question. */
  readonly needsQuestion: boolean;
}

/** The parts in the parentheses that open here: those of the compact form, which `)` ends. */
export function* parseBoundedChoiceParts(parser: Parser, head: ChoiceHead): ParseTask<ChoiceParts> {
  const opener = parser.current;
  parser.advance();
  parser.shared.partGroups.set(opener, "call");
  parser.skipNewlines();
  const parts = yield* parseChild(readChoiceParts(parser, head, true));
  parser.skipNewlines();
  if (parser.match(TokenKind.RightParenthesis))
    return { ...parts, end: copySpan(parser.previous().span) };
  parser.reportMissingCloser(
    parserDiagnosticCode.expectedDelimiter,
    `Expected ')' after the options of ${head.command}.`,
    opener,
  );
  return parts;
}

/** The parts of a compact choice ask. */
export function parseChoiceParts(parser: Parser, head: ChoiceHead): ParseTask<ChoiceParts> {
  return readChoiceParts(parser, head, false);
}

/** How the choice that is read is written, for what an error says about it. */
interface ChoiceForm extends ChoiceHead {
  /** In parentheses, which hold only parts of the choice. */
  readonly bounded: boolean;
  /** Whether a name after the first button may belong to what surrounds the ask. */
  readonly mayNameOther: () => boolean;
}

function* readChoiceParts(
  parser: Parser,
  head: ChoiceHead,
  bounded: boolean,
): ParseTask<ChoiceParts> {
  const options: InteractionChoiceOption[] = [];
  const form: ChoiceForm = {
    ...head,
    bounded,
    mayNameOther: () =>
      options.length > 0 && !bounded && mayNameEnclosingPart(parser, head.commandIndex),
  };
  const written: ChoicePart[] = [];
  const errors = parser.diagnostics.length;
  let question: Expression | null = null;
  let prefill: Expression | null = null;
  let end: SourceSpan | null = null;
  let failed = false;
  while (!isInteractionChoiceTerminator(parser) && (written.length > 0 || atFirstPart(parser))) {
    // The settings' names stand for no button, wherever they are written.
    const name = askOptionAt(parser, 0, CHOICE_OPTIONS);
    const start = parser.peek().span;
    const button =
      name === null ? yield* parseChild(readButton(parser, form, written.length > 0)) : null;
    const value =
      name === null ? (button?.expression ?? null) : yield* parseChild(readSetting(parser, name));
    if (value === null) {
      failed = true;
      if (parser.check(TokenKind.Comma)) {
        parser.recordUnreadComma(parser.current);
        // (a `,` after a missing button may be that of a choice around this one)
        if (name === null) parser.loseChoice();
        else parser.skipInteractionRest();
      }
      break;
    }
    end = value.span;
    const part = name ?? "options";
    if (name !== null && !nextChoiceParts(written).includes(name)) {
      failed = true;
      parser.reportSpan(
        parserDiagnosticCode.unsupportedInteractionForm,
        NAME_RULES[name](head.command),
        start,
      );
      parser.skipInteractionRest();
      break;
    }
    if (name === "message") question = value;
    else if (name === "prefill") prefill = value;
    if (written.at(-1) !== part) written.push(part);
    const faulty = parser.diagnostics.length > errors;
    const separator = readChoiceSeparator(parser, form, written, button, faulty);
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
  const lone =
    head.command === "askChoice" && question === null && !failed ? loneText(options) : null;
  if (failed || (options.length > 0 && lone === null))
    return { options, question, prefill, yesNo: false, end, failed };
  return { options: [], question: question ?? lone, prefill, yesNo: true, end, failed };
}

/** The text that is the only option, literal or with `${…}`, which is the question of the default yes/no buttons. */
function loneText(options: readonly InteractionChoiceOption[]): Expression | null {
  const [option, second] = options;
  if (option === undefined || second !== undefined || option.value !== null) return null;
  return unwrap(option.expression).kind === "stringLiteral" ? option.expression : null;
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

/** The button here, `afterComma` or as the first part, or `null` once its absence is reported. */
function* readButton(
  parser: Parser,
  { mayNameOther }: ChoiceForm,
  afterComma: boolean,
): ParseTask<Button | null> {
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
  reportMissingButton(
    parser,
    mark,
    afterComma ? OPTION_AFTER_COMMA : "Expected at least one choice option.",
  );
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
 * stands after the `,`. Where one of the parts is `faulty`, nobody knows what the `,` belongs to.
 */
function readChoiceSeparator(
  parser: Parser,
  form: ChoiceForm,
  written: readonly ChoicePart[],
  button: Button | null,
  faulty: boolean,
): { readonly span: SourceSpan | null; readonly failed: boolean } {
  const { command, commandIndex, bounded } = form;
  const next = nextChoiceParts(written);
  // Inside delimiters the `,` may also start the next line.
  const offset = parser.offsetAfterComma();
  if (offset === null) {
    if (atChoiceEnd(parser) || parser.recoveredAtStatementBoundary)
      return { span: null, failed: false };
    if (parser.check(TokenKind.KeywordAs))
      parser.reportSpan(
        parserDiagnosticCode.unsupportedInteractionForm,
        lateSpeaker(command),
        parser.peek().span,
      );
    else
      parser.reportSpan(
        parserDiagnosticCode.expectedChoiceSeparator,
        button !== null
          ? choiceSeparatorMessage(parser, form, button)
          : `Expected ${next.length === 0 ? "" : "',' or "}the end of the statement after the ${written.at(-1) === "prefill" ? "prefill value" : "question"}.`,
        parser.peek().span,
      );
    parser.skipInteractionRest();
    return { span: null, failed: true };
  }
  const comma = parser.commaIndex();
  if (faulty) parser.recordUnreadComma(comma);
  else {
    const value = next.includes("options") ? "options" : null;
    parser.recordComma(commandIndex, { command, next, value });
  }
  if (next.includes("options") || askOptionAt(parser, offset, CHOICE_OPTIONS) !== null) {
    if (!bounded && atChoiceValue(parser, offset))
      adviseBoundedSay(parser, parser.shared.openers[commandIndex]);
    const span = takeComma(parser);
    return { span, failed: atMissingOption(parser) };
  }
  const part = partAfter(parser, comma);
  const late = part !== null && parser.tokens[part]!.kind === TokenKind.KeywordAs;
  const { told, offer } = late
    ? { told: lateSpeaker(command), offer: null }
    : faulty
      ? { told: UNFINISHED_PART, offer: null }
      : refusedPart(parser, form, comma, part, written, next);
  const report = parser.reportSpan(
    parserDiagnosticCode.unsupportedInteractionForm,
    told,
    parser.tokens[late ? part : comma]!.span,
  );
  if (offer !== null) {
    const choice = parser.tokens[commandIndex]!.span.start.offset;
    parser.shared.choiceAdvice.set(report, { ...offer, choice });
  }
  parser.loseChoice();
  parser.skipTo(part ?? comma);
  parser.skipInteractionRest();
  return { span: null, failed: true };
}

const lateSpeaker = (command: ChoiceCommand): string =>
  `The 'as speaker' clause must appear immediately after '${command}'.`;
const OPTION_AFTER_COMMA = "Expected a choice option after ','.";
/** What the errors at a `,` say where nobody knows what it belongs to. */
export const UNFINISHED_PART = "Finish the part before this ',' first.";

/**
 * The index of the part after the `,` at `comma`, or `null` where none stands there. A line below it holds one only
 * inside closed brackets: elsewhere a statement may start there.
 */
function partAfter(parser: Parser, comma: number): number | null {
  const { tokens } = parser;
  const next = comma + 1;
  const at = parser.shared.newlineRuns.ends[next]!;
  const { kind } = tokens[at]!;
  if (kind === TokenKind.Comma || CHOICE_ENDS.has(kind)) return null;
  return at === next || (parser.insideDelimiters && parser.groupCloses()) ? at : null;
}

/**
 * The setting `name` that an error at a `,` may offer the choice at the source offset `choice`, with the message that does.
 * A command before the `,` may take that name instead, which only `Parser.ranges` knows.
 */
export interface ChoiceAdvice {
  readonly choice: number;
  readonly name: string;
  readonly message: string;
}

/**
 * What to say of the `part` that may not follow the `,` at `comma`, or of that `,` where it is `null`: words that hold
 * whatever stands before the `,`, and what to offer where nothing there takes the next setting (see `ChoiceAdvice`).
 */
function refusedPart(
  parser: Parser,
  { command, bounded, commandIndex, needsQuestion }: ChoiceForm,
  comma: number,
  part: number | null,
  written: readonly ChoicePart[],
  [name]: readonly ChoicePart[],
): { readonly told: string; readonly offer: Omit<ChoiceAdvice, "choice"> | null } {
  if (part === null) {
    // The buttons are one part, so another one stands right before the setting that follows them. One alone would take
    // the place of `askChoice`'s default yes/no buttons.
    const place = `before '${written[written.indexOf("options") + 1]}:'.`;
    const button = written.includes("options")
      ? `To add a button, write it ${place}`
      : command === "askChoice"
        ? `For buttons of your own, write them ${place}`
        : `Write its buttons ${place}`;
    if (name === undefined)
      return {
        told: `Remove this ',': ${command} takes nothing more here. ${button}`,
        offer: null,
      };
    if (needsQuestion && name === "message")
      return {
        told: `This mode needs a question. Put parentheses around the inner command before adding the question to the choice. ${button}`,
        offer: {
          name,
          message: `This mode needs a question. Write it after 'message:' here. ${button}`,
        },
      };
    return {
      told: `Remove this ','. For another choice setting, put parentheses around the inner command first. ${button}`,
      offer: { name, message: `Remove this ',', or write '${name}:' after it. ${button}` },
    };
  }
  if (atChoiceValue(parser, part - parser.current)) {
    const { lexeme } = parser.tokens[part]!;
    const around =
      !bounded && mayNameEnclosingPart(parser, commandIndex)
        ? ` If '${lexeme}:' belongs to what stands around the ${command}, end the ${command} with parentheses, as in '${command}("Soft", "Hard")'.`
        : "";
    const button = `A button with the value '${lexeme}' stands beside the other buttons.`;
    if (name === undefined)
      return { told: `Nothing may follow here. ${button}${around}`, offer: null };
    return {
      told: `${button} For another choice setting, put parentheses around the inner command first.${around}`,
      offer: { name, message: `Only '${name}:' may follow here. ${button}${around}` },
    };
  }
  const told =
    written.at(-1) === "prefill"
      ? (parser.numberWithComma(comma + 1, prefillLast(command)) ?? prefillLast(command))
      : oneMessage(command);
  return { told, offer: null };
}

const NAME_RULES: Readonly<Record<ChoiceName, (command: ChoiceCommand) => string>> = {
  message: oneMessage,
  prefill: prefillLast,
};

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
  parser.reportInsertion(parserDiagnosticCode.expectedChoiceOption, OPTION_AFTER_COMMA);
  return true;
}

/** Whether the choice ends here, also before the `{` of the block in whose head it stands. */
function atChoiceEnd(parser: Parser): boolean {
  return (
    isInteractionChoiceTerminator(parser) ||
    (parser.blockEndsCompactInteraction && parser.check(TokenKind.LeftBrace))
  );
}

/**
 * Whether a first part starts here, a value or a name and its `:`. Without one the choice ends here, and what follows
 * belongs to the text around it, as in `if askChoice {`, `[askChoice, 5]` and `askChoice and ready`.
 */
function atFirstPart(parser: Parser): boolean {
  return (
    (isExpressionStart(parser.peek()) && !parser.atHeadBlock()) || isRefusedChoiceValue(parser)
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
 * What to say where no `,` follows the button just read.
 */
function choiceSeparatorMessage(
  parser: Parser,
  { command, mayNameOther }: ChoiceForm,
  { value, expression }: Button,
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
    ? quotedChoiceValueMessage(parser, command, expression)
    : choiceOtherValue(command);
}

/** The error for a button's value in quotes: the name without them, or a button object where the text is no name. */
function quotedChoiceValueMessage(
  parser: Parser,
  command: ChoiceCommand,
  value: Expression,
): string {
  const text = staticText(value);
  const named = text !== undefined && isChoiceValueName(text);
  // Before a number, the text in quotes may be the button's, as in `askChoice "Slow": 1`. Before a variable it may be,
  // too, but that one in front of the `:` would give its name.
  if (parser.peek(parser.peek(1).kind === TokenKind.Minus ? 2 : 1).kind === TokenKind.NumberLiteral)
    return `${choiceValueFirst(command)} If the text in quotes is the value, ${named ? `write '${text}:' without the quotes.` : "it stands after 'value:' in an object, with the button's text after 'text:'."}`;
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
    !CHOICE_OPTIONS.some((name) => name === text)
  );
}

/** What ends a choice wherever it stands, beside a line break. */
const CHOICE_ENDS: ReadonlySet<TokenKind> = new Set([
  TokenKind.EndOfFile,
  TokenKind.RightBrace,
  TokenKind.RightParenthesis,
  TokenKind.RightBracket,
  TokenKind.InterpolationEnd,
  // (of the text around a `${` that lacks its `}`)
  TokenKind.StringEnd,
]);

function isInteractionChoiceTerminator(parser: Parser): boolean {
  return (
    parser.check(TokenKind.Newline) ||
    CHOICE_ENDS.has(parser.peek().kind) ||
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
