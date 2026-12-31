import { parseChild, type ParseTask } from "../parse-continuation.js";
import { isCalledProperty } from "../list-methods.js";
import type {
  AssignmentStatement,
  AssignmentTarget,
  Expression,
  ExpressionStatement,
  PlayMediaStatement,
  Statement,
} from "../ast.js";
import type { ForeignForm, StatementTokenKind } from "../language-facts.js";
import { HEADER_LINE_MESSAGE, readMisplacedHeader } from "../script-header.js";
import { TokenKind } from "../token.js";
import { parserDiagnosticCode } from "./diagnostic-codes.js";
import { copySpan, isAssignmentOperator, isExpressionStart, spanFrom } from "./tokens.js";
import { parseSayParts, parseSpeakerStatement } from "./say.js";
import {
  parseExportTextStatement,
  parseShowButtonStatement,
  parseShowPermanentButtonParts,
  parseShowPopupStatement,
} from "./buttons-and-popups.js";
import { parseTimerStatement, parseWaitStatement } from "./timers.js";
import {
  parseHideCameraStatement,
  parseHideImageStatement,
  parseMediaParts,
  parseShowCameraParts,
  parseShowImageStatement,
  parseStopAudioStatement,
} from "./media.js";
import { parseDeleteStatement, parseSaveStatement } from "./storage.js";
import {
  parseExitStatement,
  parseForStatement,
  parseIfStatement,
  parseLabelStatement,
  parseLoopControl,
  parseRepeatStatement,
  parseSwitchStatement,
  parseTransferStatement,
  parseWhileStatement,
} from "./control-flow.js";
import {
  parseFunctionDeclaration,
  parseGlobalStatement,
  parseLetStatement,
  parseReturnStatement,
} from "./declarations.js";
import { parseEnum } from "./enums.js";
import { EQUALS_FOR_COLON } from "./name-and-value.js";
import { statementStartMessage, typeFirstMessage } from "./statement-end.js";
import type { Parser } from "./statement-parser.js";

export function* parseStatement(parser: Parser): ParseTask<Statement | null> {
  const misplacedHeader = readMisplacedHeader(parser.tokens, parser.current);
  if (misplacedHeader !== null) {
    parser.diagnostics.push(misplacedHeader.diagnostic);
    parser.current = misplacedHeader.next;
    return null;
  }
  yield* parseChild(parser.readCapitalStatement());
  const command = parser.commandAt("statement");
  switch (command) {
    case null:
      break;
    case "showButton":
      return yield* parseChild(parseShowButtonStatement(parser));
    case "timer":
      return yield* parseChild(parseTimerStatement(parser));
    case "showPermanentButton": {
      const parts = yield* parseChild(parseShowPermanentButtonParts(parser));
      return parts === null
        ? null
        : Object.freeze({ kind: "showPermanentButtonStatement", ...parts });
    }
    case "showImage":
      return parseShowImageStatement(parser);
    case "hideImage":
      return parseHideImageStatement(parser);
    case "showCamera": {
      const parts = parseShowCameraParts(parser);
      return parts === null ? null : Object.freeze({ kind: "showCameraStatement", ...parts });
    }
    case "hideCamera":
      return parseHideCameraStatement(parser);
    case "showPopup":
      return yield* parseChild(parseShowPopupStatement(parser));
    case "exportText":
      return yield* parseChild(parseExportTextStatement(parser));
    case "stopAudio":
      return parseStopAudioStatement(parser);
    case "save":
      return parseSaveStatement(parser);
    case "delete":
      return parseDeleteStatement(parser);
    case "switch":
      return yield* parseChild(parseSwitchStatement(parser));
    case "label":
      return parseLabelStatement(parser);
    case "goto":
    case "call":
      return yield* parseChild(parseTransferStatement(parser));
    case "end":
      return Object.freeze({ kind: "endStatement", span: copySpan(parser.advance().span) });
    case "global":
      return yield* parseChild(parseGlobalStatement(parser));
    case "enum": {
      const declaration = yield* parseChild(parseEnum(parser));
      if (declaration !== null) parser.enums.push(declaration);
      return null;
    }
    case "playAudio":
    case "playVideo": {
      const parts = yield* parseChild(parseMediaParts(parser));
      return parts === null
        ? null
        : Object.freeze({ kind: "playMediaStatement", ...parts } satisfies PlayMediaStatement);
    }
    default:
      return command satisfies never;
  }
  if (
    parser.check(TokenKind.KeywordWait) &&
    parser.peek(1).kind === TokenKind.LeftParenthesis &&
    parser.peek(2).kind === TokenKind.RightParenthesis
  ) {
    return parseAssignmentOrExpressionStatement(parser);
  }
  // A case takes only a token whose reserved word has a statement role (`StatementTokenKind`).
  switch (parser.peek().kind) {
    case TokenKind.KeywordSpeaker satisfies StatementTokenKind:
      return parseSpeakerStatement(parser);
    case TokenKind.KeywordSay satisfies StatementTokenKind: {
      const parts = yield* parseChild(parseSayParts(parser, true));
      return parts === null ? null : Object.freeze({ kind: "sayStatement", ...parts });
    }
    case TokenKind.KeywordWait satisfies StatementTokenKind:
      return parseWaitStatement(parser);
    case TokenKind.KeywordExit satisfies StatementTokenKind:
      return parseExitStatement(parser);
    case TokenKind.KeywordLet satisfies StatementTokenKind:
    case TokenKind.KeywordConst satisfies StatementTokenKind:
      return parseLetStatement(parser);
    case TokenKind.KeywordIf satisfies StatementTokenKind:
      return yield* parseChild(parseIfStatement(parser));
    case TokenKind.KeywordRepeat satisfies StatementTokenKind:
      return yield* parseChild(parseRepeatStatement(parser));
    case TokenKind.KeywordFor satisfies StatementTokenKind:
      return yield* parseChild(parseForStatement(parser));
    case TokenKind.KeywordWhile satisfies StatementTokenKind:
      return yield* parseChild(parseWhileStatement(parser));
    case TokenKind.KeywordBreak satisfies StatementTokenKind:
      return parseLoopControl(parser, "breakStatement");
    case TokenKind.KeywordContinue satisfies StatementTokenKind:
      return parseLoopControl(parser, "continueStatement");
    case TokenKind.KeywordFunction satisfies StatementTokenKind:
      return yield* parseChild(parseFunctionDeclaration(parser, null));
    case TokenKind.KeywordReturn satisfies StatementTokenKind:
      return parseReturnStatement(parser);
    default: {
      const foreign = parser.foreignStatementWord();
      if (foreign !== undefined) return yield* parseChild(parseForeignStatement(parser, foreign));
      if (isExpressionStart(parser.peek())) {
        return parseAssignmentOrExpressionStatement(parser);
      }
      parser.reportToken(
        parserDiagnosticCode.expectedStatement,
        statementStartMessage(parser.tokens, parser.current) ?? UNKNOWN_STATEMENT,
        parser.peek(),
      );
      parser.synchronizeStatement();
      return null;
    }
  }
}

/**
 * A statement that starts with a word of another language (`foreignStatementWord`): reports the word, which the parse
 * of the TeaseScript word then reads in its place.
 */
function* parseForeignStatement(
  parser: Parser,
  word: NonNullable<ForeignForm["statement"]>,
): ParseTask<Statement | null> {
  parser.reportForeignWord();
  switch (word) {
    case "let":
      return parseLetStatement(parser);
    case "say": {
      const parts = yield* parseChild(parseSayParts(parser, true));
      return parts === null ? null : Object.freeze({ kind: "sayStatement", ...parts });
    }
    case "else if":
      return yield* parseChild(parseIfStatement(parser));
    default:
      return word satisfies never;
  }
}

export function parseAssignmentOrExpressionStatement(
  parser: Parser,
): AssignmentStatement | ExpressionStatement | null {
  const start = parser.current;
  // `set score = 20`: no set starts here, so the `[` that a value needs after `set` is not what is missing.
  const setMessage = parser.check(TokenKind.KeywordSet)
    ? statementStartMessage(parser.tokens, start)
    : null;
  if (setMessage !== null) {
    parser.advance();
    parser.reportInsertion(parserDiagnosticCode.expectedDelimiter, setMessage);
    parser.synchronizeStatement();
    return null;
  }
  const typeFirst = typeFirstMessage(parser.tokens, start);
  const reported = parser.diagnostics.length;
  const expression = parser.parseExpression();
  // In `integer y = 5` the name was read as a unit.
  const unitError = typeFirst === null ? undefined : parser.diagnostics.at(reported);
  if (unitError !== undefined)
    parser.diagnostics.set(reported, Object.freeze({ ...unitError, message: typeFirst! }));
  if (expression === null) {
    parser.synchronizeStatement();
    return null;
  }
  if (isAssignmentOperator(parser.peek())) {
    const equalsInCall = parser.current === parser.equalsInCall;
    const operatorKind = parser.advance().kind;
    const operator: AssignmentStatement["operator"] =
      operatorKind === TokenKind.PlusEqual
        ? "+="
        : operatorKind === TokenKind.MinusEqual
          ? "-="
          : "=";
    parser.skipContinuationNewlines();
    const value = parser.parseRequiredExpression();
    if (value === null) {
      parser.synchronizeStatement();
      return null;
    }
    if (!isAssignmentTarget(expression)) {
      if (unitError !== undefined) return null;
      parser.reportSpan(
        parserDiagnosticCode.invalidAssignmentTarget,
        equalsInCall
          ? EQUALS_FOR_COLON.call
          : (typeFirst ?? "The left side of an assignment must be a variable, property, or index."),
        expression.span,
      );
      return null;
    }
    return Object.freeze({
      kind: "assignmentStatement",
      operator,
      target: expression,
      value,
      span: spanFrom(expression.span, value.span),
    });
  }
  if (
    expression.kind !== "callExpression" &&
    !(
      expression.kind === "propertyAccessExpression" && isCalledProperty(expression.property.name)
    ) &&
    !(expression.kind === "tagQueryExpression" && expression.select === "list") &&
    // A statement may discard the answer of `askBooleans(...)`, as that of a call.
    !(expression.kind === "interactionExpression" && expression.interactionKind === "booleans")
  ) {
    if (expression.kind === "identifier") {
      // The word alone, without a unit after it, is no statement: it is given back as the start of what follows.
      if (parser.current - 1 === parser.followerWord) {
        parser.current = parser.followerWord;
        return null;
      }
      parser.reportSpan(
        parserDiagnosticCode.expectedStatement,
        expression.name === "fallback"
          ? "TeaseScript has no 'fallback': an 'end' returns to the file that called parser one. Use 'call' to start a file that should come back here, and 'goto' or 'exit' where no call waits."
          : (statementStartMessage(parser.tokens, start) ?? UNKNOWN_STATEMENT),
        expression.span,
      );
      // `yes` in `[askBoolean "Ready?",` with `yes:` below it, whose name the line above has reported.
      if (parser.shared.unknownNames.has(expression.span.start.offset))
        parser.shared.followUps.add(parser.diagnostics.at(-1)!);
      parser.synchronizeStatement();
      return null;
    }
    parser.reportSpan(
      parserDiagnosticCode.invalidExpressionStatement,
      parser.tokens[start] === parser.shared.wrongHeaderOpening
        ? HEADER_LINE_MESSAGE
        : (statementStartMessage(parser.tokens, start) ??
            "Only function or method calls may be used as expression statements."),
      expression.span,
    );
    return null;
  }
  return Object.freeze({
    kind: "expressionStatement",
    expression,
    span: copySpan(expression.span),
  });
}

const UNKNOWN_STATEMENT = "Expected a supported TeaseScript statement.";

function isAssignmentTarget(expression: Expression): expression is AssignmentTarget {
  return (
    expression.kind === "identifier" ||
    (expression.kind === "propertyAccessExpression" &&
      !isCalledProperty(expression.property.name)) ||
    expression.kind === "indexExpression"
  );
}
