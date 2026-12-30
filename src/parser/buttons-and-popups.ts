import { parseChild, type ParseTask } from "../parse-continuation.js";
import type {
  Block,
  CallArgument,
  Expression,
  Identifier,
  PositionalArgument,
  ShowButtonParts,
  ShowButtonStatement,
  ShowPermanentButtonParts,
  ShowPopupParts,
  ShowPopupStatement,
  ExportTextStatement,
  ImportTextExpression,
} from "../ast.js";
import { absentButtonFeature, type ButtonOption, buttonOptions } from "../button-features.js";
import { startsCallForm } from "../language-facts.js";
import type { SourceSpan } from "../source.js";
import { TokenKind, type Token } from "../token.js";
import type { ParseMark, Parser } from "./statement-parser.js";
import { findBlock } from "./blocks.js";
import { parserDiagnosticCode } from "./diagnostic-codes.js";
import { EQUALS_FOR_COLON, type EqualsRule } from "./name-and-value.js";
import { afterStatementMessage } from "./statement-end.js";
import { copySpan, spanFrom } from "./tokens.js";
import { requireExactDuration } from "./units.js";
import { adviseBoundedSay } from "./say.js";

/** The named options of `showButton` after its label. */
export const SHOW_BUTTON_OPTIONS: readonly string[] = buttonOptions("showButton");
/** The named arguments of `showPopup` besides its message, which it takes first or as `message:` (V30 §31). */
export const SHOW_POPUP_OPTIONS: readonly string[] = ["buttonText"];
const SHOW_POPUP_ARGUMENTS: readonly string[] = ["message", ...SHOW_POPUP_OPTIONS];
/** The named arguments of `exportText` after its text (V30 §31). */
export const EXPORT_TEXT_OPTIONS: readonly string[] = ["title", "fileName"];
/** The named arguments of `importText` (V30 §31). */
export const IMPORT_TEXT_OPTIONS: readonly string[] = ["title", "prefill"];

/** The named options of `showPermanentButton` after its text (V30 §28). */
export const PERMANENT_BUTTON_OPTIONS: readonly string[] = buttonOptions("showPermanentButton");

/** What is missing after an option's `:`. */
const MISSING_OPTION_VALUE: Readonly<
  Record<ButtonOption<"showButton" | "showPermanentButton">, string>
> = {
  background: "Expected a button background colour.",
  timeout: "Expected a button timeout after 'timeout:', such as '30 s' or '500 ms'.",
  persist: "Expected true or false after 'persist:'.",
};

/** The option of `command` that `name` is, or `null`. */
function buttonOption<Command extends "showButton" | "showPermanentButton">(
  command: Command,
  name: string,
): ButtonOption<Command> | null {
  return buttonOptions(command).find((option) => option === name) ?? null;
}

/** Expressions that end at their own last token, so a following `, name:` cannot belong to them. */
const SELF_DELIMITED_EXPRESSIONS: ReadonlySet<Expression["kind"]> = new Set([
  "stringLiteral",
  "identifier",
  "parenthesizedExpression",
  "propertyAccessExpression",
  "indexExpression",
  "callExpression",
]);

export function* parseShowPopupStatement(parser: Parser): ParseTask<ShowPopupStatement | null> {
  const parts = yield* parseChild(parseShowPopupParts(parser));
  if (parts === null) return null;
  if (parser.check(TokenKind.Comma)) {
    reportShowPopupCommandComma(parser, parser.peek());
    return null;
  }
  return Object.freeze({ kind: "showPopupStatement", ...parts });
}

/**
 * `showPopup <message>`, or the call `showPopup(...)` when a parenthesis follows (V30 §31). The command form takes only
 * the message, as one positional argument. A comma after it that is not followed by `buttonText:` or `message:` is
 * left to the enclosing statement, list, call, or object.
 */
export function* parseShowPopupParts(parser: Parser): ParseTask<ShowPopupParts | null> {
  const command = parser.advance();
  if (startsCallForm(command, parser.peek())) {
    const call = yield* parseChild(
      parser.withinDelimiters(parser.finishCall(parser.identifier(command), parser.advance())),
    );
    parser.recordCommand(command, call.span.end.offset, false);
    return { arguments: call.arguments, span: copySpan(call.span) };
  }
  const mark = parser.mark();
  const message = yield* parseChild(parser.parseOr());
  if (message === null) {
    parser.reportMissing(
      mark,
      parserDiagnosticCode.expectedExpression,
      "Expected the popup's message after 'showPopup', as in 'showPopup \"Task completed\"'.",
    );
    parser.synchronizeStatement();
    return null;
  }
  parser.recordCommand(command, message.span.end.offset, false);
  const offset = parser.offsetAfterComma();
  const name = offset === null ? null : parser.peek(offset);
  if (
    offset !== null &&
    name?.kind === TokenKind.Identifier &&
    SHOW_POPUP_ARGUMENTS.includes(name.lexeme) &&
    parser.peek(offset + 1).kind === TokenKind.Colon
  ) {
    let comma = offset - 1;
    while (parser.peek(comma).kind !== TokenKind.Comma) comma -= 1;
    reportShowPopupCommandComma(parser, parser.peek(comma));
    return null;
  }
  parser.noteOptionWithEquals(SHOW_POPUP_ARGUMENTS, EQUALS_FOR_COLON.popupCommand);
  return {
    arguments: Object.freeze([
      Object.freeze({
        kind: "positionalArgument",
        value: message,
        span: copySpan(message.span),
      } satisfies PositionalArgument),
    ]),
    span: spanFrom(command.span, message.span),
  };
}

function reportShowPopupCommandComma(parser: Parser, comma: Token): void {
  parser.reportToken(
    parserDiagnosticCode.unsupportedInteractionForm,
    parser.atOptionWithEquals(SHOW_POPUP_ARGUMENTS)
      ? EQUALS_FOR_COLON.popupCommand
      : 'The command form of showPopup takes only the message. For other button text, write \'showPopup(message: "Task completed", buttonText: "Continue")\'.',
    comma,
  );
  parser.synchronizeStatement();
}

/** `exportText(<text>, title: ..., fileName: ...)` (V30 §31), which has only the call form. */
export function parseExportTextStatement(parser: Parser): ParseTask<ExportTextStatement | null> {
  return parseCallOnlyCommand(
    parser,
    "exportTextStatement",
    "exportText takes its text in parentheses, as in 'exportText(\"Day 1: done\")'.",
    true,
  );
}

/** `importText(...)` (V30 §31), which has only the call form, as `exportText` has. */
export function parseImportTextExpression(parser: Parser): ParseTask<ImportTextExpression | null> {
  return parseCallOnlyCommand(
    parser,
    "importTextExpression",
    "importText is called with parentheses, as in 'importText()' or 'importText(title: \"Paste your saved notes\")'.",
    false,
  );
}

/**
 * A command with only the call form; without its parentheses, `missing` is reported, and a statement, not an
 * expression, synchronized.
 */
function* parseCallOnlyCommand<Kind extends string>(
  parser: Parser,
  kind: Kind,
  missing: string,
  statement: boolean,
): ParseTask<{
  readonly kind: Kind;
  readonly arguments: readonly CallArgument[];
  readonly span: SourceSpan;
} | null> {
  const command = parser.advance();
  if (!startsCallForm(command, parser.peek())) {
    parser.reportInsertion(parserDiagnosticCode.expectedDelimiter, missing);
    if (statement) parser.synchronizeStatement();
    return null;
  }
  const call = yield* parseChild(
    parser.withinDelimiters(parser.finishCall(parser.identifier(command), parser.advance())),
  );
  parser.recordCommand(command, call.span.end.offset, false);
  return Object.freeze({ kind, arguments: call.arguments, span: copySpan(call.span) });
}

const BUTTON_OPTIONS =
  "A button written as in 'showButton \"Continue\"' takes only 'background:' and 'timeout:' after its text, as in 'showButton \"Continue\", timeout: 5 s'.";
const INSIDE_THE_PARENTHESES =
  "showButton(...) takes everything inside its parentheses, as in 'showButton(\"Continue\", timeout: 5 s)'.";
const BUTTON_THAT_STAYS =
  "A button that stays while the script goes on is written as in 'showPermanentButton \"Stop\" { exit }', with what a click does in its block.";
const OWN_LINE = "Another statement stands on a line of its own.";
const BUTTON_CHOICE = `To let the player choose between buttons, write it as in 'let answer = askChoice "Yes", "No"'. ${OWN_LINE}`;

/** What to write for a word after a button's comma that is no option. */
function afterButtonComma(next: Token, otherwise: string): string {
  if (next.lexeme === "showButton") return BUTTON_CHOICE;
  const absent = absentButtonFeature("showButton", next.lexeme);
  if (absent !== undefined) return `${otherwise} ${absent}`;
  return `${otherwise} ${next.lexeme === "permanent" ? BUTTON_THAT_STAYS : OWN_LINE}`;
}

export function* parseShowButtonStatement(parser: Parser): ParseTask<ShowButtonStatement | null> {
  const opener = parser.peek(1).kind === TokenKind.KeywordAs ? 3 : 1;
  const compact = parser.peek(opener).kind !== TokenKind.LeftParenthesis;
  const parts = yield* parseChild(parseShowButtonParts(parser, true));
  if (parts === null) return null;
  if (compact && parser.check(TokenKind.Comma)) {
    const options = afterButtonComma(parser.peek(1), BUTTON_OPTIONS);
    parser.reportSpan(
      parserDiagnosticCode.unsupportedInteractionForm,
      parser.atOptionWithEquals(SHOW_BUTTON_OPTIONS)
        ? EQUALS_FOR_COLON.button
        : (parser.numberWithComma(parser.current + 1, options) ?? options),
      parser.peek().span,
    );
    parser.synchronizeStatement();
  }
  return Object.freeze({ kind: "showButtonStatement", ...parts });
}

/**
 * `showButton [as speaker] label [, background: colour] [, timeout: duration]`, or the call form (see
 * `parseBoundedButton`). A comma that is not followed by one of the two options is left to the enclosing statement,
 * list, call, or object. `statement` says that the button is the whole statement.
 */
export function* parseShowButtonParts(
  parser: Parser,
  statement = false,
): ParseTask<ShowButtonParts | null> {
  const around = parser.shared.openers[parser.current];
  const command = parser.advance();
  let asSpan: SourceSpan | null = null;
  let speaker: Identifier | null = null;
  if (!parser.atStorageDelimiter() && parser.match(TokenKind.KeywordAs)) {
    asSpan = copySpan(parser.previous().span);
    if (!parser.check(TokenKind.Identifier)) {
      parser.reportMissingSpeakerAfterAs();
      parser.synchronizeStatement();
      return null;
    }
    speaker = parser.identifier(parser.advance());
  }
  if (parser.check(TokenKind.LeftParenthesis)) {
    const mark = parser.mark();
    const bounded = yield* parseChild(parseBoundedButton(parser, command, mark));
    const after = afterButtonCall(parser, statement);
    // An error inside the parentheses is enough for one button.
    if (after !== null)
      parser.noteAtEnd(parser.diagnostics.length === mark.diagnostics ? after : null);
    return bounded === null
      ? null
      : { commandSpan: copySpan(command.span), asSpan, speaker, ...bounded };
  }
  const mark = parser.mark();
  const label = yield* parseChild(parser.parseOr());
  if (label === null) {
    parser.reportMissing(
      mark,
      parserDiagnosticCode.expectedInteractionText,
      "Expected button text after 'showButton'.",
    );
    parser.synchronizeStatement();
    return null;
  }
  let background: Expression | null = null;
  let timeout: Expression | null = null;
  for (
    let offset = parser.offsetAfterComma();
    offset !== null;
    offset = parser.offsetAfterComma()
  ) {
    const name = parser.peek(offset);
    const option = buttonOptionAt(parser, offset);
    if (option === null) break;
    adviseBoundedSay(parser, around);
    for (let skipped = 0; skipped < offset + 2; skipped += 1) parser.advance();
    const mark = parser.mark();
    const value = yield* parseChild(parser.parseColonValueTask(false));
    if (value === null) {
      parser.reportMissing(
        mark,
        parserDiagnosticCode.expectedInteractionText,
        MISSING_OPTION_VALUE[option],
      );
      // A statement at the start of a continued line is kept, as for choice values.
      if (parser.previous().kind === TokenKind.Newline && parser.atStatementStart())
        parser.recoveredAtStatementBoundary = true;
      return null;
    }
    if ((option === "background" ? background : timeout) !== null) {
      parser.reportSpan(
        parserDiagnosticCode.unsupportedInteractionForm,
        `showButton accepts one ${option}: option.`,
        name.span,
      );
    }
    if (option === "background") background = value;
    else {
      timeout = value;
      requireExactDuration(parser, value, "A showButton timeout");
    }
  }
  if (parser.check(TokenKind.KeywordAs) && !parser.atStorageDelimiter()) {
    parser.reportSpan(
      parserDiagnosticCode.unsupportedInteractionForm,
      LATE_SPEAKER,
      parser.peek().span,
    );
    parser.synchronizeStatement();
  }
  parser.noteOptionWithEquals(SHOW_BUTTON_OPTIONS, EQUALS_FOR_COLON.button);
  const last = [background, timeout].reduce<Expression>(
    (latest, option) =>
      option !== null && option.span.end.offset > latest.span.end.offset ? option : latest,
    label,
  );
  return {
    commandSpan: copySpan(command.span),
    asSpan,
    speaker,
    label,
    background,
    timeout,
    span: spanFrom(command.span, last.span),
  };
}

/** The option of `showButton` that the token at `offset` names, before its `:`. */
function buttonOptionAt(parser: Parser, offset: number): ButtonOption<"showButton"> | null {
  const name = parser.peek(offset);
  return name.kind === TokenKind.Identifier && parser.peek(offset + 1).kind === TokenKind.Colon
    ? buttonOption("showButton", name.lexeme)
    : null;
}

const LATE_SPEAKER = "The 'as speaker' clause must appear immediately after 'showButton'.";

/**
 * What to say about the token after a button's `)` where the statement ends there, so where no list, call or command
 * around the button takes the comma as its own.
 */
function afterButtonCall(parser: Parser, statement: boolean): string | EqualsRule | null {
  // In a value the speaker may be meant for the `say` or the ask around the button.
  if (parser.check(TokenKind.KeywordAs))
    return statement
      ? LATE_SPEAKER
      : afterStatementMessage(parser.shared.source, parser.tokens, parser.current);
  if (parser.check(TokenKind.Plus))
    return "showButton(...) takes its whole text inside its parentheses, as in 'showButton(\"Hello \" + name)'.";
  const offset = parser.offsetAfterComma();
  if (offset === null) return null;
  if (parser.atOptionWithEquals(SHOW_BUTTON_OPTIONS)) return EQUALS_FOR_COLON.buttonCall;
  if (buttonOptionAt(parser, offset) !== null) return INSIDE_THE_PARENTHESES;
  // A second statement would compile inside the parentheses as the timeout, so only the options are sent there.
  return afterButtonComma(
    parser.peek(offset),
    "The options of a button, 'background:' and 'timeout:', stand inside its parentheses, as in 'showButton(\"Continue\", timeout: 5 s)'.",
  );
}

/**
 * The parentheses of `showButton("Continue", 5 s)` or `showButton(text: "Continue", timeout: 5 s)` (V30 §21), where a
 * second value without a name is the timeout. An option before `text:` is refused (#7574): the plan evaluates the text
 * first, and a call evaluates what is written first.
 */
function* parseBoundedButton(
  parser: Parser,
  command: Token,
  mark: ParseMark,
): ParseTask<Pick<ShowButtonParts, "label" | "background" | "timeout" | "span"> | null> {
  const call = yield* parseChild(
    parser.withinDelimiters(parser.finishCall(parser.identifier(command), parser.advance())),
  );
  const [text, second, third] = call.arguments;
  const isText = (argument: CallArgument) =>
    argument.kind === "namedArgument" && argument.name.name === "text";
  const refuse = (message: string, span: SourceSpan): null => {
    parser.reportSpan(parserDiagnosticCode.unsupportedInteractionForm, message, span);
    return null;
  };
  const firstNamed = call.arguments.findIndex(({ kind }) => kind === "namedArgument");
  // A value without a name after a named one is already reported.
  if (
    firstNamed !== -1 &&
    call.arguments.slice(firstNamed).some(({ kind }) => kind === "positionalArgument")
  )
    return null;
  const laterText = call.arguments.slice(1).find(isText);
  if (text === undefined || (text.kind === "namedArgument" && !isText(text))) {
    if (laterText !== undefined)
      return refuse(
        "showButton(...) does not support an option before 'text:' yet. Write the text first, as in 'showButton(text: \"Continue\", timeout: 5 s)'.",
        laterText.span,
      );
    parser.reportMissing(
      mark,
      parserDiagnosticCode.unsupportedInteractionForm,
      "showButton(...) needs its text, as in 'showButton(\"Continue\")'.",
      call.span,
    );
    return null;
  }
  if (laterText !== undefined)
    return refuse("showButton(...) takes one text. Remove one of the two.", laterText.span);
  if (third?.kind === "positionalArgument")
    return refuse(
      "showButton(...) takes only its text and its timeout without a name. Its colour has a name, as in 'background: \"gold\"'.",
      third.span,
    );
  const options = call.arguments.slice(1);
  if (second?.kind === "positionalArgument") {
    const again = options.find(
      (argument) => argument.kind === "namedArgument" && argument.name.name === "timeout",
    );
    if (again !== undefined)
      return refuse(
        "showButton(...) takes one timeout, and the value after the text is one already. Remove one of the two.",
        again.span,
      );
    options[0] = {
      ...second,
      kind: "namedArgument",
      name: { kind: "identifier", name: "timeout", span: second.span },
    };
  }
  const parts = parser.boundedArguments(
    command,
    { ...call, arguments: options },
    SHOW_BUTTON_OPTIONS,
    parserDiagnosticCode.unsupportedInteractionForm,
  );
  if (parts === null) return null;
  const timeout = parts.options.get("timeout") ?? null;
  if (timeout !== null) requireExactDuration(parser, timeout, "A showButton timeout");
  return {
    label: text.value,
    background: parts.options.get("background") ?? null,
    timeout,
    span: spanFrom(command.span, call.span),
  };
}

/**
 * `showPermanentButton <text>[, background: colour][, persist: true|false] { ... }`: the text and its options are
 * followed by the required block with the click action.
 */
export function* parseShowPermanentButtonParts(
  parser: Parser,
): ParseTask<ShowPermanentButtonParts | null> {
  const around = parser.shared.openers[parser.current];
  const command = parser.advance();
  if (
    parser.rejectAdjacentParenthesis(
      command,
      "showPermanentButton uses command syntax, such as 'showPermanentButton \"Stop\" { goto stopped }'.",
    )
  ) {
    // The block belongs to the rejected command.
    if (parser.check(TokenKind.LeftBrace)) parser.skipMalformedBlock();
    return null;
  }
  const enclosing = parser.blockEndsCompactInteraction;
  parser.blockEndsCompactInteraction = true;
  const textStart = parser.current;
  const mark = parser.mark();
  const text = yield* parseChild(parser.parseOr());
  const textEnd = parser.current;
  const options =
    text === null ? null : yield* parseChild(parsePermanentButtonOptions(parser, around));
  parser.blockEndsCompactInteraction = enclosing;
  if (text !== null) parser.recordCommand(command, parser.lastEnd(), true);
  if (text === null) {
    // Text that reported its own error, as `"Stop" + {`, needs no second one.
    parser.reportMissing(
      mark,
      parserDiagnosticCode.expectedInteractionText,
      "Expected button text after 'showPermanentButton'.",
    );
    // The block belongs to the button.
    if (parser.check(TokenKind.LeftBrace)) parser.skipMalformedBlock();
    else parser.synchronizeStatement();
    return null;
  }
  if (
    !findBlock(
      parser,
      parser.atOptionWithEquals(PERMANENT_BUTTON_OPTIONS)
        ? EQUALS_FOR_COLON.permanentButton
        : "Expected '{' with what the button does when clicked, such as 'showPermanentButton \"Stop\" { goto stopped }'.",
      true,
    )
  ) {
    parser.synchronizeStatement();
    return null;
  }
  const handler = yield* parseChild(
    parser.asStatements(
      parser.parseOnce(
        "permanentButtonBlock",
        parsePermanentButtonBlock(parser, text, textStart, textEnd),
      ),
    ),
  );
  if (handler === null || options === null) return null;
  return {
    text,
    ...options,
    handler,
    commandSpan: copySpan(command.span),
    span: spanFrom(command.span, handler.span),
  };
}

/** The options of a button in the brackets that `around` opens; `null` reports an already diagnosed failure. */
function* parsePermanentButtonOptions(
  parser: Parser,
  around: number | undefined,
): ParseTask<Pick<ShowPermanentButtonParts, "background" | "persist"> | null> {
  let background: Expression | null = null;
  let persist = false;
  let valid = true;
  const seen = new Set<string>();
  for (
    let offset = parser.offsetAfterComma();
    offset !== null &&
    parser.peek(offset).kind === TokenKind.Identifier &&
    parser.peek(offset + 1).kind === TokenKind.Colon;
    offset = parser.offsetAfterComma()
  ) {
    const option = buttonOption("showPermanentButton", parser.peek(offset).lexeme);
    if (option !== null) adviseBoundedSay(parser, around);
    for (let skipped = 0; skipped < offset; skipped += 1) parser.advance();
    const name = parser.advance();
    parser.advance();
    // A missing value leaves the block, also one on the next line, to the button.
    let blockOffset = 0;
    while (parser.peek(blockOffset).kind === TokenKind.Newline) blockOffset += 1;
    const atBlock = parser.peek(blockOffset).kind === TokenKind.LeftBrace;
    if (atBlock) parser.skipNewlines();
    const value = atBlock ? null : yield* parseChild(parser.parseColonValueTask(false));
    if (value === null) {
      parser.reportInsertion(
        parserDiagnosticCode.expectedExpression,
        option === null
          ? `Expected a value after '${name.lexeme}:'.`
          : MISSING_OPTION_VALUE[option],
      );
      valid = false;
    } else if (seen.has(name.lexeme)) {
      parser.reportSpan(
        parserDiagnosticCode.invalidMediaForm,
        `Duplicate showPermanentButton option '${name.lexeme}'.`,
        name.span,
      );
      valid = false;
    } else if (option === null) {
      parser.reportSpan(
        parserDiagnosticCode.invalidMediaForm,
        `Unknown showPermanentButton option '${name.lexeme}'. ${
          absentButtonFeature("showPermanentButton", name.lexeme) ??
          `Its options are ${PERMANENT_BUTTON_OPTIONS.map((known) => `'${known}:'`).join(" and ")}.`
        }`,
        name.span,
      );
      valid = false;
    } else if (option === "background") {
      background = value;
    } else if (value.kind !== "booleanLiteral") {
      parser.reportSpan(
        parserDiagnosticCode.invalidMediaForm,
        "showPermanentButton option 'persist' must be the literal true or false.",
        value.span,
      );
      valid = false;
    } else {
      persist = value.value;
    }
    seen.add(name.lexeme);
  }
  return valid ? { background, persist } : null;
}

/**
 * A first line `persist: ...` is reported with the command that replaces it; `text` is the button text, written by the
 * tokens from `textStart` to `textEnd`.
 */
function* parsePermanentButtonBlock(
  parser: Parser,
  text: Expression,
  textStart: number,
  textEnd: number,
): ParseTask<Block | null> {
  const leftBrace = parser.advance();
  parser.skipNewlines();
  if (parser.checkIdentifier("persist") && parser.peek(1).kind === TokenKind.Colon) {
    let written = parser.sourceText(textStart, textEnd);
    // Text such as a compact `askChoice` would take the option as its own, so it is grouped.
    if (!SELF_DELIMITED_EXPRESSIONS.has(text.kind)) written = `(${written})`;
    parser.reportToken(
      parserDiagnosticCode.invalidMediaForm,
      `Write 'persist:' on the command instead of in the block: 'showPermanentButton ${written}, persist: true {'.`,
      parser.peek(),
    );
    parser.synchronizeStatement(true);
    parser.skipNewlines();
  }
  return yield* parseChild(parser.finishBraceBlock(leftBrace));
}
