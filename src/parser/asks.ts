import { parseChild, type ParseTask } from "../parse-continuation.js";
import type {
  CallExpression,
  Expression,
  Identifier,
  ObjectLiteral,
  FormArgument,
  InteractionExpression,
  InteractionChoiceOption,
  NamedArgument,
  NumberLiteral,
} from "../ast.js";
import type { SourceSpan } from "../source.js";
import { TokenKind, type Token } from "../token.js";
import type { Parser } from "./statement-parser.js";
import { staticText } from "../expression-children.js";
import { KEYWORD_TOKENS, isIdentifierPart, isIdentifierStart } from "../language-facts.js";
import {
  mayGiveGlobalStart,
  mayNameEnclosingPart,
  mayTakeDefault,
  ownsNamesAfter,
} from "./ask-surroundings.js";
import { parserDiagnosticCode } from "./diagnostic-codes.js";
import {
  askEquals,
  askEqualsOrCompared,
  askOtherEquals,
  CHOICE_OTHER_VALUE,
  CHOICE_VALUE_FIRST,
} from "./name-and-value.js";
import { numberLiteral } from "./literals.js";
import {
  copySpan,
  isAssignmentOperator,
  isExpressionStart,
  isWord,
  PRESENTATION_MODES,
  spanFrom,
} from "./tokens.js";
import { requireExactDuration } from "./units.js";
import { IMAGE_REQUEST_OPTIONS } from "../image-input.js";
import {
  NAMED_ASK_OPTIONS,
  PASSWORD_OPTIONS,
  askOptionNames,
  requiredAskOptionNames,
} from "../ask-options.js";
import {
  adviseBoundedSay,
  atSayModeBeforeBoundedText,
  parseSayPresentation,
  peekAfterSayMode,
  staticModeName,
} from "./say.js";

/** Tokens that may start an expression but also continue the one before them, as `(` calls and `-` subtracts. */
const EXPRESSION_CONTINUATIONS: ReadonlySet<TokenKind> = new Set([
  TokenKind.LeftParenthesis,
  TokenKind.LeftBracket,
  TokenKind.Plus,
  TokenKind.Minus,
]);
/** The named arguments the parser reads for an ask: its own, and for `askPassword` a `prefill:` the type check refuses. */
function readAskOptionNames(kind: InteractionExpression["interactionKind"]): readonly string[] {
  return kind === "password" ? READ_PASSWORD_OPTIONS : askOptionNames(kind);
}
const READ_PASSWORD_OPTIONS: readonly string[] = [...PASSWORD_OPTIONS, "prefill"];
const PREFILL_LAST =
  "askChoice takes one 'prefill:', after its options, as in 'askChoice 5, 10, prefill: 10'.";
/**
 * The earlier name of an ask's `prefill:`, which is a compile error that names the fix (owner decision on #512,
 * 2026-10-08): `default:`, or `defaults:` for `askBooleans`.
 */
function removedPrefillName(kind: InteractionExpression["interactionKind"]): string | null {
  if (kind === "booleans") return "defaults";
  // askPassword came after the rename and never had one.
  return kind === "choice" || kind === "form" || kind === "password" ? null : "default";
}

export function* parseInteractionExpression(
  parser: Parser,
  interactionKind: InteractionExpression["interactionKind"],
): ParseTask<InteractionExpression | null> {
  const commandIndex = parser.current;
  const command = parser.advance();
  let asSpan: SourceSpan | null = null;
  let speaker: Identifier | null = null;
  // An askChoice's `as:` is a button's value, which the options refuse with every other word of the language.
  const labelled = interactionKind === "choice" && parser.peek(1).kind === TokenKind.Colon;
  if (!labelled && !parser.atStorageDelimiter() && parser.match(TokenKind.KeywordAs)) {
    asSpan = copySpan(parser.previous().span);
    if (!parser.check(TokenKind.Identifier)) {
      parser.reportMissingSpeakerAfterAs();
      return null;
    }
    speaker = parser.identifier(parser.advance());
  }
  // The question's mode, as `say` writes it after its speaker (#832); `askChoice` has no question to show.
  let presentation: ObjectLiteral | null = null;
  if (atQuestionPresentation(parser)) {
    const mode = parser.peek();
    presentation = yield* parseChild(parseSayPresentation(parser));
    if (interactionKind === "choice") {
      parser.reportSpan(
        parserDiagnosticCode.unsupportedInteractionForm,
        `askChoice has no question, so it takes no '${mode.lexeme}'. Say the question before it, as in 'say ${mode.lexeme} "Which one?"'.`,
        presentation.span,
      );
      presentation = null;
    }
  }
  if (parser.check(TokenKind.LeftParenthesis) && interactionKind !== "choice")
    return yield* parseChild(
      parseBoundedAsk(parser, commandIndex, interactionKind, asSpan, speaker, presentation),
    );
  if (parser.check(TokenKind.LeftParenthesis)) {
    parser.reportSpan(
      parserDiagnosticCode.unsupportedInteractionForm,
      "Parenthesized askChoice arguments are not supported in the compact interaction syntax.",
      parser.peek().span,
    );
    parser.synchronizeStatement();
    return null;
  }

  if (interactionKind !== "choice") {
    const names = readAskOptionNames(interactionKind);
    // The earlier name of the prefill is read as an option too, so its error names the fix wherever it is written.
    const removed = removedPrefillName(interactionKind);
    const recognized = removed === null ? names : [...names, removed];
    const ownsNames = ownsNamesAfter(parser, commandIndex);
    const unknownOptionAt = (offset: number): boolean =>
      ownsNames &&
      isWord(parser.peek(offset)) &&
      parser.peek(offset + 1).kind === TokenKind.Colon &&
      !(parser.peek(offset).lexeme === "default" && mayGiveGlobalStart(parser, commandIndex));
    // Before a `/`, a mode word is the question only where the question parses from it without errors, as for `say`
    // (`Parser.canParseCompleteSayValue`); otherwise a regex may start at the `/`, as in `askText prose /[/*]/`. A
    // word whose question parses divides, as in `askNumber prose / 2`, also where a regex the question holds is found
    // first and the parse with it decides again (`askNumber prose / (say prose /x/).text.length`).
    const slash =
      presentation === null &&
      parser.check(TokenKind.Identifier) &&
      PRESENTATION_MODES.has(parser.peek().lexeme)
        ? peekAfterSayMode(parser)
        : null;
    const mark = parser.mark();
    const regexStartCount = parser.regexStarts.length;
    const question =
      isExpressionStart(parser.peek()) &&
      !(parser.blockEndsCompactInteraction && parser.check(TokenKind.LeftBrace)) &&
      !parser.atStorageDelimiter() &&
      askOptionAt(parser, 0, recognized) === null &&
      !unknownOptionAt(0)
        ? yield* parseChild(parser.parseOr())
        : null;
    // What a part with an error of its own leaves unread may look like an option, so no name after it is unknown.
    let partFailed = parser.failedSince(mark);
    if (
      slash?.kind === TokenKind.Slash &&
      (parser.diagnostics.length > mark.diagnostics || parser.newDivisionEndsOpen(slash, mark)) &&
      parser.regexStarts.length === regexStartCount
    )
      parser.regexStarts.push(slash.span.start.offset);
    // The named options follow in any order, each after a comma, or first without a question.
    const named: FormArgument[] = [];
    let end = question?.span ?? speaker?.span ?? command.span;
    let offset = question === null ? 0 : parser.offsetAfterComma();
    for (;;) {
      if (offset === null && askOptionAt(parser, 0, recognized) !== null) {
        parser.reportInsertion(
          parserDiagnosticCode.expectedDelimiter,
          `Expected ',' before '${parser.peek().lexeme}:'.`,
        );
        offset = 0;
      }
      if (offset === null || askOptionAt(parser, offset, recognized) === null) {
        const unknown = !partFailed && unknownOptionAt(offset ?? 0);
        // A form names every argument, as do askBoolean and askBooleans, so another `name:` after a comma is read as
        // theirs wherever the ask stands, although it may belong to what surrounds the ask.
        const misspelled =
          offset !== null &&
          NAMED_ASK_OPTIONS.has(interactionKind) &&
          parser.peek(offset).kind === TokenKind.Identifier &&
          parser.peek(offset + 1).kind === TokenKind.Colon;
        if (unknown || misspelled) {
          reportUnknownAskOption(
            parser,
            command,
            interactionKind,
            parser.identifier(parser.peek(offset ?? 0)),
            !unknown ||
              question !== null ||
              named.some((argument) => argument.name.name === "message"),
          );
          parser.synchronizeStatement();
        }
        break;
      }
      adviseBoundedSay(parser, parser.shared.openers[commandIndex]);
      for (let skipped = 0; skipped < offset; skipped += 1) parser.advance();
      const name = renamedAskOption(
        parser,
        commandIndex,
        interactionKind,
        parser.identifier(parser.advance()),
      );
      parser.advance();
      if (!askOptionNames(interactionKind).includes(name.name))
        parser.shared.refusedOptions.add(name.span.start.offset);
      const mark = parser.mark();
      const value = yield* parseChild(parser.parseColonValueTask(false));
      if (value === null) {
        parser.reportMissing(
          mark,
          parserDiagnosticCode.expectedInteractionText,
          name.name === "prefill"
            ? "Expected a prefill value after 'prefill:'."
            : name.name === "hint"
              ? "Expected hint text after 'hint:'."
              : `Expected a value after '${name.name}:'.`,
        );
        if (parser.previous().kind === TokenKind.Newline && parser.atStatementStart())
          parser.recoveredAtStatementBoundary = true;
        break;
      }
      partFailed ||= parser.failedSince(mark);
      if (named.some((argument) => argument.name.name === name.name)) {
        parser.reportSpan(
          parserDiagnosticCode.unsupportedInteractionForm,
          `Duplicate ${command.lexeme} option '${name.name}'.`,
          name.span,
        );
      } else named.push(Object.freeze({ name, value }));
      end = value.span;
      offset = parser.offsetAfterComma();
    }
    if (parser.check(TokenKind.KeywordAs) && !parser.atStorageDelimiter()) {
      parser.reportSpan(
        parserDiagnosticCode.unsupportedInteractionForm,
        `The 'as speaker' clause must appear immediately after '${command.lexeme}'.`,
        parser.peek().span,
      );
      parser.synchronizeStatement();
    }
    noteOptionWithEquals(parser, command, interactionKind, question);
    return askExpression(
      parser,
      command,
      interactionKind,
      asSpan,
      speaker,
      presentation,
      question,
      named,
      spanFrom(command.span, end),
    );
  }

  const options: InteractionChoiceOption[] = [];
  let prefill: Expression | null = null;
  let missingChoiceOptionWasReported = false;
  while (!isInteractionChoiceTerminator(parser)) {
    // `prefill:` names the preselected button's value once, after the options, so no option is labelled `prefill`.
    if (askOptionAt(parser, 0, askOptionNames("choice")) !== null) {
      const name = parser.advance();
      parser.advance();
      const mark = parser.mark();
      prefill = yield* parseChild(parser.parseColonValueTask(false));
      if (prefill === null) {
        parser.reportMissing(
          mark,
          parserDiagnosticCode.expectedInteractionText,
          "Expected a prefill value after 'prefill:'.",
        );
        if (parser.previous().kind === TokenKind.Newline && parser.atStatementStart())
          parser.recoveredAtStatementBoundary = true;
        break;
      }
      if (options.length === 0) {
        missingChoiceOptionWasReported = true;
        parser.reportSpan(parserDiagnosticCode.expectedChoiceOption, PREFILL_LAST, name.span);
        parser.skipInteractionRest();
      } else if (
        !isInteractionChoiceTerminator(parser) &&
        !(parser.blockEndsCompactInteraction && parser.check(TokenKind.LeftBrace))
      ) {
        parser.reportSpan(
          parserDiagnosticCode.unsupportedInteractionForm,
          parser.numberWithComma(parser.current + 1, PREFILL_LAST) ?? PREFILL_LAST,
          parser.peek().span,
        );
        parser.skipInteractionRest();
      }
      break;
    }
    const refusedWord =
      isRefusedChoiceValue(parser) &&
      !(options.length > 0 && mayNameEnclosingPart(parser, commandIndex));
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
      missingChoiceOptionWasReported = true;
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
      if (atChoiceValue(parser, commaOffset))
        adviseBoundedSay(parser, parser.shared.openers[commandIndex]);
      while (parser.check(TokenKind.Newline)) parser.advance();
      parser.advance();
      separatorSpan = copySpan(parser.previous().span);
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
    if (separatorSpan === null) {
      if (
        !isInteractionChoiceTerminator(parser) &&
        !parser.recoveredAtStatementBoundary &&
        !(parser.blockEndsCompactInteraction && parser.check(TokenKind.LeftBrace))
      ) {
        if (parser.check(TokenKind.KeywordAs)) {
          parser.reportSpan(
            parserDiagnosticCode.unsupportedInteractionForm,
            "The 'as speaker' clause must appear immediately after 'askChoice'.",
            parser.peek().span,
          );
        } else {
          parser.reportSpan(
            parserDiagnosticCode.expectedChoiceSeparator,
            choiceSeparatorMessage(parser, options, commandIndex),
            parser.peek().span,
          );
        }
        parser.synchronizeStatement();
      }
      break;
    }
    parser.skipContinuationNewlines();
    if (isInteractionChoiceTerminator(parser)) {
      missingChoiceOptionWasReported = true;
      parser.reportInsertion(
        parserDiagnosticCode.expectedChoiceOption,
        "Expected a choice option after ','.",
      );
      break;
    }
  }
  if (options.length === 0 && !missingChoiceOptionWasReported) {
    parser.reportInsertion(
      parserDiagnosticCode.expectedChoiceOption,
      "Expected at least one choice option.",
    );
  }
  const end = prefill?.span ?? options.at(-1)?.expression.span ?? speaker?.span ?? command.span;
  return Object.freeze({
    kind: "interactionExpression",
    interactionKind,
    commandSpan: copySpan(command.span),
    asSpan,
    speaker,
    presentation: null,
    question: null,
    hint: null,
    prefill,
    options: Object.freeze(options),
    formArguments: Object.freeze([]),
    span: spanFrom(command.span, end),
  });
}

/**
 * `askText [as speaker] [mode] ([question][, hint: text][, prefill: value])` and the other basic asks: the parentheses
 * hold the arguments of the compact form, so `)` ends the ask and both forms give the same interaction.
 */
function* parseBoundedAsk(
  parser: Parser,
  commandIndex: number,
  interactionKind: Exclude<InteractionExpression["interactionKind"], "choice">,
  asSpan: SourceSpan | null,
  speaker: Identifier | null,
  presentation: ObjectLiteral | null,
): ParseTask<InteractionExpression | null> {
  const command = parser.tokens[commandIndex]!;
  const written = yield* parseChild(
    parser.withinDelimiters(parser.finishCall(parser.identifier(command), parser.advance())),
  );
  const call: CallExpression = Object.freeze({
    ...written,
    arguments: Object.freeze(
      written.arguments.map((argument) =>
        argument.kind === "namedArgument"
          ? Object.freeze({
              ...argument,
              name: renamedAskOption(parser, commandIndex, interactionKind, argument.name),
            })
          : argument,
      ),
    ),
  });
  // Only an askPassword that writes a `prefill:` is read with that name, which the type check refuses.
  const prefill = call.arguments.find(
    (argument) => argument.kind === "namedArgument" && argument.name.name === "prefill",
  );
  if (prefill !== undefined && interactionKind === "password")
    parser.shared.refusedOptions.add(prefill.span.start.offset);
  const parts = parser.boundedArguments(
    command,
    call,
    prefill === undefined ? askOptionNames(interactionKind) : readAskOptionNames(interactionKind),
    parserDiagnosticCode.unsupportedInteractionForm,
  );
  if (parser.check(TokenKind.KeywordAs) && !parser.atStorageDelimiter()) {
    parser.reportSpan(
      parserDiagnosticCode.unsupportedInteractionForm,
      `The 'as speaker' clause must appear immediately after '${command.lexeme}'.`,
      parser.peek().span,
    );
    parser.synchronizeStatement();
  }
  if (parts === null) return null;
  // The arguments were checked to be known and unique, so the named ones are the options in written order.
  const named = call.arguments.flatMap((argument) =>
    argument.kind === "namedArgument"
      ? [Object.freeze({ name: argument.name, value: argument.value })]
      : [],
  );
  return askExpression(
    parser,
    command,
    interactionKind,
    asSpan,
    speaker,
    presentation,
    parts.value,
    named,
    spanFrom(command.span, call.span),
  );
}

/** The names under which authors look for the question of an ask, which stands first, without a name. */
const QUESTION_NAMES: ReadonlySet<string> = new Set([
  "message",
  "question",
  "text",
  "prompt",
  "title",
  "label",
]);

/** An option the ask does not have, in the words of the form with parentheses, or its question written with a name. */
function reportUnknownAskOption(
  parser: Parser,
  command: Token,
  interactionKind: InteractionExpression["interactionKind"],
  name: Identifier,
  hasQuestion: boolean,
): void {
  if (!hasQuestion && QUESTION_NAMES.has(name.name)) {
    parser.reportSpan(
      parserDiagnosticCode.unsupportedInteractionForm,
      `${command.lexeme} has no '${name.name}:'. Write the question first, without '${name.name}:'. Keep the other options and any parentheses.`,
      name.span,
    );
    return;
  }
  // Only the name of an unknown option is read, so the name stands for its value, too.
  const argument: NamedArgument = Object.freeze({
    kind: "namedArgument",
    name,
    value: name,
    span: name.span,
  });
  parser.boundedArguments(
    command,
    Object.freeze({
      kind: "callExpression",
      callee: parser.identifier(command),
      arguments: Object.freeze([argument]),
      argumentStyle: "named",
      span: name.span,
    }),
    askOptionNames(interactionKind),
    parserDiagnosticCode.unsupportedInteractionForm,
  );
}

/** Whether a button's value and its `:` stand at `offset`: a name, also the `prefill` after the options, or a number. */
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
 * What to say where no `,` follows the last of the `options` of an `askChoice`. After the first option a name may belong
 * to what surrounds the ask.
 */
function choiceSeparatorMessage(
  parser: Parser,
  options: readonly InteractionChoiceOption[],
  command: number,
): string {
  const { value, expression } = options.at(-1)!;
  const afterNext = parser.peek(1).kind;
  if (
    value !== null ||
    !parser.check(TokenKind.Colon) ||
    // (in a block's head, a `:` at the end of the line has no text after it to be the button's)
    (parser.blockEndsCompactInteraction &&
      (afterNext === TokenKind.Newline || afterNext === TokenKind.EndOfFile)) ||
    (options.length > 1 && mayNameEnclosingPart(parser, command))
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

/** A `default:` goes to the nearest part before it that takes one (V30 §25), so what stands in between is closed too. */
const DEFAULT_AROUND_ASK = `If the default is for what stands around the question, such as a conversion, a 'load' or a 'global', write it after the question's own parentheses, as in 'toInteger(askText("Age?"), default: 18)'. A 'load' or another question in between needs parentheses of its own too.`;
/**
 * `name`, or for the earlier name of the ask's prefill, such as `default:`, the error that names the fix and `prefill`
 * at its place, so that the ask is checked as the author meant it. A `default:` may be meant for what stands around the
 * ask whose command is the token at `command`, and then `prefill:` would lose it.
 */
function renamedAskOption(
  parser: Parser,
  command: number,
  interactionKind: InteractionExpression["interactionKind"],
  name: Identifier,
): Identifier {
  if (name.name !== removedPrefillName(interactionKind)) return name;
  const message = `${parser.tokens[command]!.lexeme} has no '${name.name}:'. Use 'prefill:'.`;
  parser.reportSpan(
    parserDiagnosticCode.unsupportedInteractionForm,
    name.name === "default" && mayTakeDefault(parser, command)
      ? `${message} ${DEFAULT_AROUND_ASK}`
      : message,
    name.span,
  );
  return Object.freeze({ ...name, name: "prefill" });
}

function askOptionAt(parser: Parser, offset: number, names: readonly string[]): string | null {
  const token = parser.peek(offset);
  if (token.kind !== TokenKind.Identifier || parser.peek(offset + 1).kind !== TokenKind.Colon)
    return null;
  return names.includes(token.lexeme) ? token.lexeme : null;
}

/** Keeps what to say about a `=` after the name of an option, or after another word, where the compact ask ends. */
function noteOptionWithEquals(
  parser: Parser,
  command: Token,
  interactionKind: InteractionExpression["interactionKind"],
  question: Expression | null,
): void {
  const names = askOptionNames(interactionKind);
  if (parser.isNameWithEquals(question) && names.includes(question.name)) {
    parser.noteAtEnd(askEqualsOrCompared(interactionKind));
    return;
  }
  // On the next line the name may be a variable that gets a value, so that only the comma is wrong.
  if (!parser.insideDelimiters && parser.peek(1).kind === TokenKind.Newline) return;
  parser.noteOptionWithEquals(
    names,
    askEquals(interactionKind),
    // A `default` may belong to the `load`, the `global` or the call around the ask.
    parser.peek(1).lexeme === "default"
      ? undefined
      : askOtherEquals(command.lexeme, interactionKind),
  );
}

/**
 * A basic ask, `askForm`, `askBoolean`, or `askBooleans` from its question and named options in written order. A basic
 * ask keeps `hint:` and `prefill:`; the others keep every option, and a form needs `fields:`, or `texts:` and
 * `prefill:` for `askBooleans`.
 */
function askExpression(
  parser: Parser,
  command: Token,
  interactionKind: Exclude<InteractionExpression["interactionKind"], "choice">,
  asSpan: SourceSpan | null,
  speaker: Identifier | null,
  presentation: ObjectLiteral | null,
  question: Expression | null,
  named: readonly FormArgument[],
  span: SourceSpan,
): InteractionExpression {
  const keepsArguments = NAMED_ASK_OPTIONS.has(interactionKind);
  const has = (name: string) => named.some((argument) => argument.name.name === name);
  const timeout = named.find((argument) => argument.name.name === "timeout");
  if (interactionKind === "form" && timeout !== undefined)
    requireExactDuration(parser, timeout.value, "An askForm timeout");
  if (presentation !== null && question === null && !(keepsArguments && has("message")))
    reportQuestionlessPresentation(parser, command, presentation);
  for (const required of requiredAskOptionNames(interactionKind))
    if (!has(required))
      parser.reportSpan(
        parserDiagnosticCode.unsupportedInteractionForm,
        interactionKind === "form"
          ? "askForm needs its fields, as in 'fields: { enabled: false }'."
          : `askBooleans needs ${required}:, as in 'askBooleans "Choose", texts: ["A", "B"], prefill: [true, false]'.`,
        command.span,
      );
  if (question !== null && has("message"))
    parser.reportSpan(
      parserDiagnosticCode.unsupportedInteractionForm,
      `${command.lexeme} has a question and 'message:'. Keep one.`,
      named.find((argument) => argument.name.name === "message")!.name.span,
    );
  const option = (name: string) =>
    keepsArguments ? null : (named.find((argument) => argument.name.name === name)?.value ?? null);
  return Object.freeze({
    kind: "interactionExpression",
    interactionKind,
    commandSpan: copySpan(command.span),
    asSpan,
    speaker,
    presentation,
    question,
    hint: option("hint"),
    prefill: option("prefill"),
    options: Object.freeze([]),
    formArguments: Object.freeze(keepsArguments ? [...named] : []),
    span,
  });
}

/** A mode written for a question that the ask does not have, which would say nothing. */
function reportQuestionlessPresentation(
  parser: Parser,
  command: Token,
  presentation: ObjectLiteral,
): void {
  const mode = staticModeName(presentation);
  parser.reportSpan(
    parserDiagnosticCode.unsupportedInteractionForm,
    `'${mode}' shows the question, but this ${command.lexeme} has none. Write the question after '${mode}', or leave '${mode}' out.`,
    presentation.span,
  );
}

/**
 * Whether `bubble` or `prose` here is the mode of an ask's question rather than the question itself, read as for
 * `say`: the mode is followed by the question, as in `askText prose "Name?"`, or by the ask's parentheses after its
 * options, as in `askText prose() ("Name?")`. Parentheses right after the word that a value follows are its options,
 * as in `prose(align: "center") "Name?"`; otherwise the word starts the question, as `prose` in `askText prose + "?"`
 * or the call in `askText prose("Name?")`. Only tokens are read, so nested asks are not parsed again: before a `/`, the
 * word is the question, and a regex there is found by parsing it (see `#parseInteractionExpression`).
 */
function atQuestionPresentation(parser: Parser): boolean {
  if (!parser.check(TokenKind.Identifier) || !PRESENTATION_MODES.has(parser.peek().lexeme))
    return false;
  if (atSayModeBeforeBoundedText(parser)) return true;
  const next = peekAfterSayMode(parser);
  return (
    next !== null &&
    isExpressionStart(next) &&
    !EXPRESSION_CONTINUATIONS.has(next.kind) &&
    !(parser.blockEndsCompactInteraction && next.kind === TokenKind.LeftBrace)
  );
}

/** Whether the line after the line break here assigns, as in `title = "x"`, `row.title = "x"` and `tags[0] += "x"`. */
function assignsOnNextLine(parser: Parser): boolean {
  let index: number | undefined = parser.shared.newlineRuns.ends[parser.current]!;
  while (index !== undefined) {
    const token: Token = parser.tokens[index]!;
    if (token.kind === TokenKind.LeftBracket || token.kind === TokenKind.LeftParenthesis)
      index = parser.closerOf(index);
    else if (!isWord(token) && token.kind !== TokenKind.Dot) return isAssignmentOperator(token);
    if (index !== undefined) index += 1;
  }
  return false;
}

/**
 * `askImage as speaker (arguments)`, `askImage bubble(options) (arguments)` or `askImage prose (arguments)`: the asking
 * speaker, then the question's mode, as for a basic ask (#832). Parentheses after the mode hold its options only when
 * the arguments follow them.
 */
export function* parseAskImageForm(parser: Parser): ParseTask<CallExpression | null> {
  const command = parser.advance();
  let asked: Pick<CallExpression, "asSpan" | "speaker"> = {};
  if (parser.match(TokenKind.KeywordAs)) {
    const asSpan = copySpan(parser.previous().span);
    if (!parser.check(TokenKind.Identifier)) {
      parser.reportMissingSpeakerAfterAs();
      return null;
    }
    asked = { asSpan, speaker: parser.identifier(parser.advance()) };
  }
  let presentation: ObjectLiteral | null = null;
  if (parser.check(TokenKind.Identifier) && PRESENTATION_MODES.has(parser.peek().lexeme)) {
    const closer = parser.closerOf(parser.current + 1);
    const withOptions =
      parser.peek(1).kind === TokenKind.LeftParenthesis &&
      closer !== undefined &&
      parser.tokens[closer + 1]?.kind === TokenKind.LeftParenthesis;
    presentation = yield* parseChild(parseSayPresentation(parser, withOptions));
  }
  if (!parser.check(TokenKind.LeftParenthesis)) {
    const after = (speaker: string | undefined) =>
      [
        ...(speaker === undefined ? [] : [`as ${speaker}`]),
        ...(presentation === null ? [] : [staticModeName(presentation)]),
      ].join(" ");
    const { speaker } = asked;
    parser.reportInsertion(
      parserDiagnosticCode.expectedDelimiter,
      `askImage takes its question in parentheses after '${after(speaker?.name)}', as in 'askImage ${after(speaker && "vera")} ("Show me")'.`,
    );
    // The question and its options are read, so that the block, list or call around them goes on after them.
    if (isExpressionStart(parser.peek())) yield* parseChild(parser.parseOr());
    for (
      let offset = parser.offsetAfterComma();
      offset !== null && askOptionAt(parser, offset, [...IMAGE_REQUEST_OPTIONS]) !== null;
      offset = parser.offsetAfterComma()
    ) {
      for (let skipped = 0; skipped < offset + 2; skipped += 1) parser.advance();
      if (parser.check(TokenKind.Newline) && assignsOnNextLine(parser)) break;
      const value = yield* parseChild(parser.parseColonValueTask(false));
      if (value !== null) continue;
      // The line break is given back, so that the statement on the next line is read.
      if (parser.previous().kind === TokenKind.Newline)
        parser.current = parser.shared.newlineRuns.starts[parser.current - 1]!;
      break;
    }
    if (!parser.insideDelimiters && !parser.check(TokenKind.LeftBrace))
      parser.synchronizeStatement();
    return null;
  }
  const call = yield* parseChild(
    parser.withinDelimiters(parser.finishCall(parser.identifier(command), parser.advance())),
  );
  if (presentation === null) return Object.freeze({ ...call, ...asked });
  if (
    !call.arguments.some(
      (argument) => argument.kind === "positionalArgument" || argument.name.name === "message",
    )
  )
    reportQuestionlessPresentation(parser, command, presentation);
  return Object.freeze({ ...call, ...asked, presentation });
}

function interactionChoiceValue(parser: Parser, token: Token): Identifier | NumberLiteral {
  return token.kind === TokenKind.NumberLiteral
    ? numberLiteral(parser, token)
    : parser.identifier(token);
}
