import { parseChild, type ParseTask } from "../parse-continuation.js";
import type {
  Expression,
  HideImageStatement,
  HideCameraStatement,
  CameraPlacement,
  MediaCue,
  MediaHandlers,
  MediaKind,
  MediaParts,
  MediaRepeat,
  StopAudioStatement,
  ShowImageStatement,
  Statement,
} from "../ast.js";
import { startsCallForm, type ReservedIdentifier } from "../language-facts.js";
import type { SourceSpan } from "../source.js";
import { TokenKind, type Token } from "../token.js";
import type { Parser } from "./statement-parser.js";
import { blockAhead, findBlock, type AtFollower } from "./blocks.js";
import { parserDiagnosticCode } from "./diagnostic-codes.js";
import { EQUALS_FOR_COLON } from "./name-and-value.js";
import { adviseBoundedSay } from "./say.js";
import {
  copySpan,
  CUE_WORDS,
  isExpressionStart,
  isWord,
  OPENING_TOKENS,
  spanFrom,
} from "./tokens.js";
import { requireExactDuration } from "./units.js";
import { parseTaggedQuery } from "./tag-queries.js";

/** The named arguments of the named form of `playAudio` and `playVideo`, which needs `file:` (V30 §22). */
export const MEDIA_ARGUMENTS = [
  "file",
  "async",
  "repeat",
  "startAt",
  "endAt",
  "volume",
  "priorityInterrupt",
] as const;

const EXAMPLE_FILE = { audio: "sounds/bell.mp3", video: "videos/intro.mp4" } as const;

/** The tokens of a plain option value: `0`, `-1`, `1 s`, `3 times`, `true`, a name. */
const OPTION_VALUE_PARTS: ReadonlySet<TokenKind> = new Set([
  TokenKind.NumberLiteral,
  TokenKind.Minus,
  TokenKind.Identifier,
  TokenKind.KeywordTrue,
  TokenKind.KeywordFalse,
]);

/** `showImage <file>` uses command syntax; the V30 parenthesized layered-image form is not supported. */
export function parseShowImageStatement(parser: Parser): ShowImageStatement | null {
  const command = parser.advance();
  if (
    parser.rejectAdjacentParenthesis(
      command,
      "showImage uses command syntax, such as 'showImage \"room.jpg\"'.",
    )
  )
    return null;
  const tagged = parser.checkIdentifier("tagged" satisfies ReservedIdentifier);
  const mark = parser.mark();
  const image = tagged ? parseTaggedQuery(parser, "images") : parser.parseExpression();
  if (image === null) {
    if (!tagged) {
      parser.reportMissing(
        mark,
        parserDiagnosticCode.expectedExpression,
        "Expected an image file or null after 'showImage'.",
      );
    }
    // A statement at the start of a continued line, after a trailing comma or option name, is kept.
    if (tagged && parser.previous().kind === TokenKind.Newline && parser.atStatementStart()) {
      parser.recoveredAtStatementBoundary = true;
    } else {
      parser.synchronizeStatement(true);
    }
    return null;
  }
  parser.recordCommand(command, image.span.end.offset, false);
  return Object.freeze({
    kind: "showImageStatement",
    image,
    span: spanFrom(command.span, image.span),
  });
}

/** `showCamera [stage]`: the contextual word `stage` directly after the command places the view over the Stage. */
export function parseShowCameraParts(
  parser: Parser,
): { placement: CameraPlacement; span: SourceSpan } | null {
  const command = parser.advance();
  if (
    parser.rejectAdjacentParenthesis(
      command,
      "showCamera uses command syntax. Write 'showCamera' or 'showCamera stage'.",
    )
  )
    return null;
  if (!parser.checkIdentifier("stage")) {
    parser.recordCommand(command, command.span.end.offset, false);
    return { placement: "window", span: copySpan(command.span) };
  }
  const word = parser.advance();
  parser.recordCommand(command, word.span.end.offset, false);
  return { placement: "stage", span: spanFrom(command.span, word.span) };
}

export function parseHideCameraStatement(parser: Parser): HideCameraStatement | null {
  const command = parser.advance();
  if (
    parser.rejectAdjacentParenthesis(command, "hideCamera takes no arguments. Write 'hideCamera'.")
  )
    return null;
  parser.recordCommand(command, command.span.end.offset, false);
  return Object.freeze({ kind: "hideCameraStatement", span: copySpan(command.span) });
}

export function parseHideImageStatement(parser: Parser): HideImageStatement | null {
  const command = parser.advance();
  if (parser.rejectAdjacentParenthesis(command, "hideImage takes no arguments. Write 'hideImage'."))
    return null;
  parser.recordCommand(command, command.span.end.offset, false);
  return Object.freeze({ kind: "hideImageStatement", span: copySpan(command.span) });
}

/**
 * `stopAudio` stops every sound and takes no arguments. Anything after it on the line is reported and skipped; an
 * enclosing block keeps its closing brace.
 */
export function parseStopAudioStatement(parser: Parser): StopAudioStatement | null {
  const command = parser.advance();
  let braces = 0;
  const atEnd = () =>
    parser.check(TokenKind.Newline) ||
    parser.check(TokenKind.EndOfFile) ||
    (braces === 0 && parser.check(TokenKind.RightBrace));
  if (atEnd()) {
    parser.recordCommand(command, command.span.end.offset, false);
    return Object.freeze({ kind: "stopAudioStatement", span: copySpan(command.span) });
  }
  const first = parser.peek();
  let last = first;
  while (!atEnd()) {
    last = parser.advance();
    if (last.kind === TokenKind.LeftBrace) braces += 1;
    else if (last.kind === TokenKind.RightBrace) braces -= 1;
  }
  parser.reportSpan(
    parserDiagnosticCode.invalidMediaForm,
    "stopAudio takes no arguments. To stop one sound, keep its handle and call stop() on it.",
    spanFrom(first.span, last.span),
  );
  return null;
}

/** `async` and `repeat` are recognized only directly after the command; `playAudio (async)` uses a variable. */
export function* parseMediaParts(parser: Parser): ParseTask<MediaParts | null> {
  const command = parser.advance();
  const media: MediaKind = command.lexeme === "playAudio" ? "audio" : "video";
  if (startsCallForm(command, parser.peek())) {
    return yield* parseChild(parser.withinDelimiters(parseNamedMedia(parser, command, media)));
  }
  const async = parser.checkIdentifier("async");
  if (async) parser.advance();
  let repeat: MediaRepeat | null = null;
  if (parser.check(TokenKind.KeywordRepeat)) {
    repeat = Object.freeze({ kind: "indefinite", span: copySpan(parser.advance().span) });
  }
  const mark = parser.mark();
  const file = yield* parseChild(parser.parseOr());
  if (file === null) {
    parser.reportMissing(
      mark,
      parserDiagnosticCode.expectedExpression,
      `Expected a media file such as "sounds/bell.mp3" after '${command.lexeme}'.`,
    );
    parser.synchronizeStatement(true);
    return null;
  }
  parser.recordCommand(command, file.span.end.offset, true);
  const handlers = yield* parseChild(parseMediaHandlers(parser));
  if (handlers === false) return null;
  parser.noteOptionWithEquals(MEDIA_ARGUMENTS, EQUALS_FOR_COLON[`${media}Command`]);
  if (parser.isNameWithEquals(file) && MEDIA_ARGUMENTS.some((name) => name === file.name))
    parser.noteAtEnd(EQUALS_FOR_COLON[`${media}Command`]);
  // `repeat: true` without `async: true` is refused (V30 §22), so no example shows it.
  if (
    (async || repeat === null) &&
    optionValueAfter(parser, 0) !== null &&
    parser.keptNote() === undefined
  ) {
    const words = `${async ? "async: true, " : ""}${repeat === null ? "" : "repeat: true, "}`;
    parser.noteAtEnd(() =>
      optionHasDecimalComma(parser)
        ? `'${command.lexeme}' takes named options only in parentheses, where the file has a name too, as in '${command.lexeme}(file: "${EXAMPLE_FILE[media]}", ${words}volume: 0.5)'. A number has no comma in it: a decimal has a dot, as in '0.5'.`
        : undefined,
    );
  }
  return {
    media,
    form: "short",
    async,
    file,
    repeat,
    startAt: null,
    endAt: null,
    volume: null,
    priorityInterrupt: false,
    handlers,
    commandSpan: copySpan(command.span),
    span: spanFrom(command.span, handlers === null ? file.span : mediaHandlersSpan(handlers)),
  };
}

/** Where the value of a named option stands after the `,` at `offset`, as in `playAudio "a.mp3", volume: 1`. */
function optionValueAfter(parser: Parser, offset: number): number | null {
  if (parser.peek(offset).kind !== TokenKind.Comma) return null;
  let name = offset + 1;
  while (parser.peek(name).kind === TokenKind.Newline) name += 1;
  const { lexeme } = parser.peek(name);
  return MEDIA_ARGUMENTS.some((argument) => argument === lexeme) &&
    parser.peek(name + 1).kind === TokenKind.Colon
    ? name + 2
    : null;
}

/** Whether one of the named options from here on has a value as in `volume: 0,5`, after options with plain values. */
function optionHasDecimalComma(parser: Parser): boolean {
  let value = optionValueAfter(parser, 0);
  while (value !== null) {
    let end = value;
    while (OPTION_VALUE_PARTS.has(parser.peek(end).kind)) end += 1;
    if (parser.numberWithComma(parser.current + end + 1) !== null) return true;
    value = optionValueAfter(parser, end);
  }
  return false;
}

/** `repeat:` also accepts `<count> times`. */
function* parseNamedMedia(
  parser: Parser,
  command: Token,
  media: MediaKind,
): ParseTask<MediaParts | null> {
  const left = parser.advance();
  const opener = parser.current - 1;
  parser.shared.partGroups.set(opener, "media");
  const values: Partial<Record<(typeof MEDIA_ARGUMENTS)[number], Expression>> = {};
  let repeat: MediaRepeat | null = null;
  const flags = { async: false, priorityInterrupt: false };
  let valid = true;
  parser.skipNewlines();
  while (!parser.check(TokenKind.RightParenthesis) && !parser.check(TokenKind.EndOfFile)) {
    if (!isWord(parser.peek()) || parser.peek(1).kind !== TokenKind.Colon) {
      const equals = parser.atNameWithEquals() ? EQUALS_FOR_COLON[media] : undefined;
      const named = `The parenthesized ${command.lexeme} form uses named arguments, such as '${command.lexeme}(file: "${EXAMPLE_FILE[media]}")'.`;
      const decimal = parser.numberWithComma(parser.current, named);
      const value = yield* parseChild(parser.parseRequiredExpressionTask(equals));
      parser.reportSpan(
        parserDiagnosticCode.invalidMediaForm,
        (value === null ? undefined : equals) ?? decimal ?? named,
        value?.span ?? parser.peek().span,
      );
      valid = false;
      if (value === null) break;
    } else {
      const name = parser.identifier(parser.advance());
      parser.advance();
      const value = yield* parseChild(parser.parseColonValueTask(true));
      if (value === null) {
        valid = false;
        break;
      }
      const argument = MEDIA_ARGUMENTS.find((candidate) => candidate === name.name);
      if (argument === undefined) {
        parser.shared.unknownNames.add(name.span.start.offset);
        parser.reportSpan(
          parserDiagnosticCode.invalidMediaForm,
          `Unknown ${command.lexeme} argument '${name.name}'. Use ${MEDIA_ARGUMENTS.join(", ")}.`,
          name.span,
        );
        valid = false;
      } else if (Object.hasOwn(values, name.name)) {
        parser.reportSpan(
          parserDiagnosticCode.invalidMediaForm,
          `Duplicate ${command.lexeme} argument '${name.name}'.`,
          name.span,
        );
        valid = false;
      } else {
        values[argument] = value;
        if (argument === "startAt" || argument === "endAt")
          requireExactDuration(parser, value, "A media position");
      }
      if (argument === "async" || argument === "priorityInterrupt") {
        if (value.kind !== "booleanLiteral") {
          parser.reportSpan(
            parserDiagnosticCode.invalidMediaForm,
            `${command.lexeme} argument '${argument}' must be the literal true or false.`,
            value.span,
          );
          valid = false;
        } else {
          flags[argument] = value.value;
        }
      }
      if (name.name === "repeat") {
        if (parser.atMediaTimes()) {
          const times = parser.advance();
          repeat = Object.freeze({
            kind: "times",
            count: value,
            span: spanFrom(value.span, times.span),
          });
        } else {
          repeat = Object.freeze({ kind: "value", value, span: copySpan(value.span) });
          requireExactDuration(parser, value, "A repeat budget");
        }
      }
    }
    parser.skipNewlines();
    if (optionValueAfter(parser, 0) !== null) adviseBoundedSay(parser, opener);
    if (!parser.match(TokenKind.Comma)) break;
    parser.skipNewlines();
    if (parser.check(TokenKind.RightParenthesis)) {
      parser.reportInsertion(
        parserDiagnosticCode.expectedExpression,
        "Expected an argument after ','.",
      );
      valid = false;
      break;
    }
  }
  if (!parser.match(TokenKind.RightParenthesis)) {
    parser.reportMissingCloser(
      parserDiagnosticCode.expectedDelimiter,
      `Expected ')' after the ${command.lexeme} arguments.`,
      opener,
    );
    parser.synchronizeStatement(true);
    return null;
  }
  const right = parser.previous();
  parser.recordCommand(command, right.span.end.offset, true);
  const file = values.file ?? null;
  if (file === null && valid) {
    parser.reportSpan(
      parserDiagnosticCode.invalidMediaForm,
      `The parenthesized ${command.lexeme} form requires a 'file' argument.`,
      spanFrom(left.span, right.span),
    );
  }
  const handlers = yield* parseChild(parseMediaHandlers(parser));
  if (handlers === false || file === null || !valid) return null;
  return {
    media,
    form: "named",
    async: flags.async,
    file,
    repeat,
    startAt: values.startAt ?? null,
    endAt: values.endAt ?? null,
    volume: values.volume ?? null,
    priorityInterrupt: flags.priorityInterrupt,
    handlers,
    commandSpan: copySpan(command.span),
    span: spanFrom(command.span, handlers === null ? right.span : mediaHandlersSpan(handlers)),
  };
}

/**
 * An optional block on the same line. Its top level holds either ordinary statements (a compact block) or cue
 * declarations; `false` reports an already diagnosed failure.
 */
function* parseMediaHandlers(parser: Parser): ParseTask<MediaHandlers | null | false> {
  if (!parser.check(TokenKind.LeftBrace)) return null;
  return yield* parseChild(
    parser.asStatements(parser.parseOnce("mediaBlock", parseMediaHandlerBlock(parser))),
  );
}

function* parseMediaHandlerBlock(parser: Parser): ParseTask<MediaHandlers | false> {
  const leftBrace = parser.advance();
  parser.skipNewlines();
  const cueMode = isMediaCueStart(parser);
  const statements: Statement[] = [];
  const cues: MediaCue[] = [];
  while (!parser.check(TokenKind.RightBrace) && !parser.check(TokenKind.EndOfFile)) {
    const startIndex = parser.current;
    const diagnosticCount = parser.diagnostics.length;
    const cueStart = isMediaCueStart(parser, cueMode);
    if (cueStart !== cueMode) {
      parser.reportToken(
        parserDiagnosticCode.invalidMediaForm,
        "A media block holds either cue declarations (at, beforeEnd, finish) or ordinary statements, not both.",
        parser.peek(),
      );
    }
    let statement: Statement | null = null;
    if (cueStart) {
      const cue = yield* parseChild(parseMediaCue(parser));
      if (cue !== null) cues.push(cue);
    } else {
      statement = yield* parseChild(parser.parseStatement());
      if (statement !== null) statements.push(statement);
    }
    parser.endStatement(statement, startIndex, diagnosticCount, true);
  }
  if (!parser.closeBlock(leftBrace)) return false;
  const span = spanFrom(leftBrace.span, parser.previous().span);
  return cueMode
    ? Object.freeze({ kind: "cues", cues: Object.freeze(cues), span })
    : Object.freeze({
        kind: "compact",
        body: Object.freeze({ kind: "block", statements: Object.freeze(statements), span }),
      });
}

/**
 * `at` or `beforeEnd` with a position and `{`, or `finish {`, starts a cue. A `}` there starts one `amongCues`, never among
 * commands (`false`), and where neither is known (`null`) unless the position starts with a bracket, as `at (1) }`. A `{`
 * right behind the word starts an object. A call or index touching the word, and other lines, stay statements. The scan
 * is linear in the line; scans that share a `work` read at most that many tokens together, and then answer `false`.
 */
export function isMediaCueStart(
  parser: Parser,
  amongCues: boolean | null = null,
  work = { left: Infinity },
): boolean {
  const token = parser.peek();
  if (token.kind !== TokenKind.Identifier) return false;
  const next = parser.peek(1);
  if (!CUE_WORDS.has(token.lexeme)) return false;
  if (token.lexeme === "finish")
    return (
      next.kind === TokenKind.LeftBrace ||
      (next.kind === TokenKind.RightBrace && amongCues !== false) ||
      levelAt(parser, parser.current + 1) !== null
    );
  if (!isExpressionStart(next)) return false;
  if (
    next.span.start.offset === token.span.end.offset &&
    (next.kind === TokenKind.LeftParenthesis || next.kind === TokenKind.LeftBracket)
  )
    return false;
  let depth = 0;
  let previous = parser.current;
  for (let index = parser.current + 1; index < parser.tokens.length; index += 1) {
    work.left -= 1;
    if (work.left < 0) return false;
    const kind = parser.tokens[index]!.kind;
    if (kind === TokenKind.EndOfFile) return false;
    if (kind === TokenKind.Newline && parser.continuesAfter(previous)) continue;
    previous = index;
    if (depth === 0) {
      if (kind === TokenKind.LeftBrace && index > parser.current + 1) return true;
      if (kind === TokenKind.Comma && levelAt(parser, index) !== null) return true;
      if (kind === TokenKind.RightBrace) return amongCues ?? !OPENING_TOKENS.has(next.kind);
      if (
        kind === TokenKind.Newline ||
        kind === TokenKind.Equal ||
        kind === TokenKind.PlusEqual ||
        kind === TokenKind.MinusEqual
      )
        return false;
    }
    if (
      kind === TokenKind.LeftParenthesis ||
      kind === TokenKind.LeftBracket ||
      kind === TokenKind.LeftBrace ||
      kind === TokenKind.InterpolationStart
    ) {
      depth += 1;
    } else if (
      kind === TokenKind.RightParenthesis ||
      kind === TokenKind.RightBracket ||
      kind === TokenKind.RightBrace ||
      kind === TokenKind.InterpolationEnd
    ) {
      depth = Math.max(0, depth - 1);
    }
  }
  return false;
}

/** Whether the next cue starts here, inside the block of the one before it. */
function atNextCue(parser: Parser): ReturnType<AtFollower> {
  if (!isMediaCueStart(parser)) return null;
  return parser.peek(1).kind === TokenKind.LeftParenthesis ? "certain" : "word";
}

/** The token of the `priorityInterrupt` that has its `:` and stands at token `index`, or behind the `,` there. */
function levelAt(parser: Parser, index: number): number | null {
  const { tokens } = parser;
  const setting: (typeof MEDIA_ARGUMENTS)[number] = "priorityInterrupt";
  let name = index;
  if (tokens[index]!.kind === TokenKind.Comma) name = parser.shared.newlineRuns.ends[index + 1]!;
  return tokens[name]!.lexeme === setting && tokens[name + 1]!.kind === TokenKind.Colon
    ? name
    : null;
}

/** Reports the level of a single cue, its name at token `level`, and goes on to the cue's `{` where there is one. */
function rejectCueLevel(parser: Parser, level: number): boolean {
  parser.reportToken(
    parserDiagnosticCode.invalidMediaForm,
    `'priorityInterrupt' holds for every moment of a sound or video, not for one. Write it in the parentheses of the command, as in 'playAudio(file: "${EXAMPLE_FILE.audio}", async: true, priorityInterrupt: true) { ... }'.`,
    parser.tokens[level]!,
  );
  parser.current = level + 2;
  parser.skipNewlines();
  const brace = blockAhead(parser);
  if (brace !== undefined) parser.current = brace;
  return brace !== undefined;
}

function* parseMediaCue(parser: Parser): ParseTask<MediaCue | null> {
  const keyword = parser.advance();
  // EVIDENCE: invariant: a cue starts only at one of these words (`isMediaCueStart`).
  const kind = keyword.lexeme as MediaCue["kind"];
  let offset: Expression | null = null;
  if (kind !== "finish") {
    const enclosing = parser.blockEndsCompactInteraction;
    parser.blockEndsCompactInteraction = true;
    const mark = parser.mark();
    offset = yield* parseChild(parser.parseOr());
    parser.blockEndsCompactInteraction = enclosing;
    if (offset !== null) requireExactDuration(parser, offset, "A cue position");
    if (offset === null) {
      // A position that reported its own error, as `2 s + {`, needs no second one, and its block still parses.
      parser.reportMissing(
        mark,
        parserDiagnosticCode.expectedExpression,
        `Expected a cue position such as '30 s' after '${keyword.lexeme}'.`,
      );
      if (parser.check(TokenKind.LeftBrace)) yield* parseChild(parser.parseBlock());
      else parser.synchronizeStatement(true);
      return null;
    }
  }
  const level = levelAt(parser, parser.current);
  const atBlock =
    level === null
      ? findBlock(parser, `Expected '{' to start the ${keyword.lexeme} cue block.`, true)
      : rejectCueLevel(parser, level);
  if (!atBlock) {
    parser.synchronizeStatement(true);
    return null;
  }
  const body = yield* parseChild(parser.parseBlock(atNextCue));
  if (body === null) return null;
  return Object.freeze({
    kind,
    offset,
    body,
    keywordSpan: copySpan(keyword.span),
    span: spanFrom(keyword.span, body.span),
  });
}

function mediaHandlersSpan(handlers: MediaHandlers): SourceSpan {
  return handlers.kind === "compact" ? handlers.body.span : handlers.span;
}
