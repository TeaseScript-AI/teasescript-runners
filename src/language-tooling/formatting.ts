// Formatting a document: the whitespace edits that `formatLanguageDocument` gives a source that parses without an
// error, and applying text edits.

import type { InteractionExpression, SayParts, ShowButtonParts } from "../ast.js";
import { isChoiceAsk } from "../ask-options.js";
import type { Diagnostic } from "../diagnostics.js";
import { lex } from "../lexer.js";
import { createSourceSpan } from "../source.js";
import { TokenKind, type Token } from "../token.js";
import {
  type LanguageDocument,
  type LanguageRange,
  parseDocument,
  lineStarts,
  positionAtOffset,
  visitProgram,
  regexStartsWithin,
} from "../language-tooling.js";

export interface LanguageTextEdit {
  readonly range: LanguageRange;
  readonly newText: string;
}

export interface LanguageFormatResult {
  readonly edits: readonly LanguageTextEdit[];
  readonly text: string;
}

/**
 * A text whose parse has an error stays as it is, since its statements are not known. No other error counts: a file of a
 * project names what other files declare, and this document is all that a format is given.
 */
export function formatLanguageDocument(document: LanguageDocument): LanguageFormatResult {
  const { program, diagnostics, regexStarts } = parseDocument(document.text);
  const isError = ({ severity }: Diagnostic) => severity === "error";
  if (diagnostics.some(isError)) {
    return Object.freeze({ edits: Object.freeze([]), text: document.text });
  }

  const rawEdits: OffsetEdit[] = [];
  visitProgram(program, {
    showButton(node) {
      formatShowButton(document.text, node, rawEdits);
    },
    interaction(node) {
      formatInteraction(document.text, node, rawEdits);
    },
    say(node) {
      // (`regexStarts`: the regex literals that lexing a `say` alone could take for division)
      formatSay(document.text, node, regexStarts, rawEdits);
    },
  });
  const normalized = normalizeOffsetEdits(rawEdits);
  const starts = lineStarts(document.text);
  const edits = Object.freeze(
    normalized.map((edit) =>
      Object.freeze({
        range: createSourceSpan(
          positionAtOffset(edit.start, starts, document.text),
          positionAtOffset(edit.end, starts, document.text),
        ),
        newText: edit.newText,
      }),
    ),
  );
  return Object.freeze({ edits, text: applyLanguageTextEdits(document, edits) });
}

export function applyLanguageTextEdits(
  document: LanguageDocument,
  edits: readonly LanguageTextEdit[],
): string {
  const ordered = [...edits].sort(
    (left, right) => right.range.start.offset - left.range.start.offset,
  );
  // (from the end, and joined once: an edit does not copy the text)
  const pieces: string[] = [];
  let previousStart = Number.POSITIVE_INFINITY;
  for (const edit of ordered) {
    if (edit.range.end.offset > previousStart) throw new RangeError("Language text edits overlap.");
    pieces.push(document.text.slice(edit.range.end.offset, previousStart), edit.newText);
    previousStart = edit.range.start.offset;
  }
  pieces.push(document.text.slice(0, previousStart));
  return pieces.reverse().join("");
}

interface OffsetEdit {
  readonly start: number;
  readonly end: number;
  readonly newText: string;
}

function whitespaceEdit(
  source: string,
  start: number,
  end: number,
  desired: string,
  edits: OffsetEdit[],
): void {
  if (end < start) return;
  const current = source.slice(start, end);
  if (!/^\s*$/u.test(current) || current === desired) return;
  edits.push({ start, end, newText: desired });
}

function formatShowButton(source: string, node: ShowButtonParts, edits: OffsetEdit[]): void {
  let cursor = node.commandSpan.end.offset;
  if (node.asSpan !== null && node.speaker !== null) {
    whitespaceEdit(source, cursor, node.asSpan.start.offset, " ", edits);
    whitespaceEdit(source, node.asSpan.end.offset, node.speaker.span.start.offset, " ", edits);
    cursor = node.speaker.span.end.offset;
  }
  whitespaceEdit(source, cursor, node.label.span.start.offset, " ", edits);
}

function formatInteraction(source: string, node: InteractionExpression, edits: OffsetEdit[]): void {
  let cursor = node.commandSpan.end.offset;
  if (node.asSpan !== null && node.speaker !== null) {
    whitespaceEdit(source, cursor, node.asSpan.start.offset, " ", edits);
    whitespaceEdit(source, node.asSpan.end.offset, node.speaker.span.start.offset, " ", edits);
    cursor = node.speaker.span.end.offset;
  }
  if (node.presentation !== null) {
    whitespaceEdit(source, cursor, node.presentation.span.start.offset, " ", edits);
    cursor = node.presentation.span.end.offset;
  }
  if (!isChoiceAsk(node.interactionKind)) {
    if (node.question !== null)
      whitespaceEdit(source, cursor, node.question.span.start.offset, " ", edits);
    return;
  }
  const first = node.options[0];
  if (first !== undefined) whitespaceEdit(source, cursor, first.span.start.offset, " ", edits);
  for (let index = 0; index < node.options.length; index += 1) {
    const option = node.options[index]!;
    if (option.value !== null && option.colonSpan !== null) {
      whitespaceEdit(
        source,
        option.value.span.end.offset,
        option.colonSpan.start.offset,
        "",
        edits,
      );
      whitespaceEdit(
        source,
        option.colonSpan.end.offset,
        option.expression.span.start.offset,
        " ",
        edits,
      );
    }
    if (option.separatorSpan !== null) {
      whitespaceEdit(
        source,
        option.expression.span.end.offset,
        option.separatorSpan.start.offset,
        "",
        edits,
      );
      const next = node.options[index + 1];
      if (next !== undefined)
        whitespaceEdit(source, option.separatorSpan.end.offset, next.span.start.offset, " ", edits);
    }
  }
}

function formatSay(
  source: string,
  node: SayParts,
  regexStarts: ReadonlySet<number>,
  edits: OffsetEdit[],
): void {
  const tokens = lex(
    source.slice(node.span.start.offset, node.span.end.offset),
    regexStartsWithin(regexStarts, node.span.start.offset, node.span.end.offset),
  ).tokens.filter(
    (token) => token.kind !== TokenKind.EndOfFile && token.kind !== TokenKind.Newline,
  );
  const absolute = (token: Token) => ({
    start: token.span.start.offset + node.span.start.offset,
    end: token.span.end.offset + node.span.start.offset,
  });
  for (let index = 0; index + 1 < tokens.length; index += 1) {
    const left = tokens[index]!;
    const right = tokens[index + 1]!;
    const l = absolute(left);
    const r = absolute(right);
    if (left.kind === TokenKind.Comma) whitespaceEdit(source, l.end, r.start, " ", edits);
    else if (right.kind === TokenKind.Comma) whitespaceEdit(source, l.end, r.start, "", edits);
    // Only this `say`'s own words, by their place: in its text `line.say` is no command, and a line break after it can
    // end a statement. `say(` keeps its spelling, which reads the same with or without a space.
    else if (
      index === 0
        ? right.kind !== TokenKind.LeftParenthesis || l.end !== r.start
        : (index === 1 && node.speaker !== null) || l.start === node.skipPolicySpan?.start.offset
    )
      whitespaceEdit(source, l.end, r.start, " ", edits);
  }
}

function normalizeOffsetEdits(edits: readonly OffsetEdit[]): readonly OffsetEdit[] {
  const sorted = [...edits].sort((a, b) => a.start - b.start || a.end - b.end);
  const result: OffsetEdit[] = [];
  for (const edit of sorted) {
    const previous = result.at(-1);
    if (previous !== undefined && edit.start < previous.end) continue;
    if (previous !== undefined && edit.start === previous.start && edit.end === previous.end)
      continue;
    result.push(edit);
  }
  return Object.freeze(result);
}
