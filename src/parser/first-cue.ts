import type { MediaHandlers, Statement } from "../ast.js";
import { createDiagnostic, DiagnosticSeverity, type Diagnostic } from "../diagnostics.js";
import type { CommandRange } from "./source-ranges.js";
import type { Parser } from "./statement-parser.js";
import { createSourceSpan, type SourceSpan } from "../source.js";
import { createToken, TokenKind, type Token } from "../token.js";
import { parserDiagnosticCode } from "./diagnostic-codes.js";
import { nonFiniteDiagnostics } from "./finite-literals.js";
import { isMediaCueStart } from "./media.js";
import type { SlipReading } from "./slip-reading.js";
import { syntaxNodes } from "./syntax-nodes.js";
import { CUE_WORDS } from "./tokens.js";

/** A block of a play command that starts with the word of a cue, and that a cue follows, as indexes of tokens. */
interface CutBlock {
  readonly opener: number;
  readonly word: number;
}

const offsetOf = ({ span }: Diagnostic | Token) => span.start.offset;
const startsPlay = ({ lexeme }: Token) => lexeme === "playAudio" || lexeme === "playVideo";
const byOffset = (reports: readonly Diagnostic[]) =>
  reports.toSorted((left, right) => offsetOf(left) - offsetOf(right));

/**
 * `ordinary` with one error at the first cue of a play block that may lack its `{`, otherwise `null`: a `{` put in
 * there has to explain every parser error of the statement around it, and to change none elsewhere. It only proves
 * that a cue is possible: `at (1 s)` can be a call (V30 §38), and `at [0].stop()` can use a variable. It does not prove
 * where the `{` belongs, as the first command can read as a part of the position.
 */
export function withFirstCue(
  parser: Parser,
  commands: readonly CommandRange[],
  ordinary: SlipReading,
  readAgain: (tokens: Token[]) => Parser,
): SlipReading | null {
  const { diagnostics: shown } = ordinary;
  const { tokens, shared } = parser;
  // (reading again does not report a word with a capital that `parse` read with a small letter)
  if (shared.smallLetters !== null || !hasOneCloserTooMany(tokens)) return null;
  const block = firstCutBlock(parser, commands);
  if (block === null) return null;
  const word = tokens[block.word]!;
  const end = word.lexeme === "finish" ? block.word + 1 : parser.endOfBlockHead(block.word + 1);
  // (a `}` there may stand for the `{`, see #9054)
  if (end === null || tokens[end]!.kind === TokenKind.RightBrace) return null;
  const place = tokens[end - 1]!.span.end;
  const span = createSourceSpan(place, place);
  const brace = createToken({ kind: TokenKind.LeftBrace, lexeme: "{", span });
  const again = readAgain([...tokens.slice(0, end), brace, ...tokens.slice(end)]);
  const program = again.parseProgram();
  const around = program.statements.find((each) => each.span.end.offset > offsetOf(word));
  if (around === undefined || !opensFirstCue(brace, around, tokens[block.opener]!)) return null;
  const isInside = (report: Diagnostic) =>
    offsetOf(report) >= around.span.start.offset && offsetOf(report) < around.span.end.offset;
  const reports = [
    ...again.diagnostics.toArray(),
    ...nonFiniteDiagnostics(program, again.shared.nonFiniteLiterals),
  ];
  const explained = shown.filter(isInside);
  const others = shown.filter((report) => !isInside(report));
  // (all of `others` stand outside, so the statement has no error left)
  if (JSON.stringify(byOffset(others)) !== JSON.stringify(byOffset(reports))) return null;
  if (explained.length < 2 || explained.some((report) => offsetOf(report) < offsetOf(word)))
    return null;
  const missing = createDiagnostic(
    DiagnosticSeverity.Error,
    parserDiagnosticCode.expectedBlock,
    messageAt(word.lexeme),
    word.span,
  );
  const diagnostics = shown.flatMap((report) =>
    report === explained[0] ? [missing] : isInside(report) ? [] : [report],
  );
  return { ...ordinary, diagnostics, repair: null };
}

function messageAt(word: string): string {
  const example = `${word === "finish" ? word : `${word} 1 s`} { say "Hi" }`;
  return `If '${word}' starts a cue, it needs a '{' before the first command, as in '${example}'. If '${word}' is a name of your own, check which play command the next cue belongs to.`;
}

/** Whether the braces of `tokens` lack one `{` and no `}`. */
function hasOneCloserTooMany(tokens: readonly Token[]): boolean {
  let open = 0;
  let tooMany = 0;
  for (const { kind } of tokens) {
    if (kind === TokenKind.LeftBrace) open += 1;
    else if (kind === TokenKind.RightBrace && open > 0) open -= 1;
    else if (kind === TokenKind.RightBrace) tooMany += 1;
  }
  return tooMany === 1 && open === 0;
}

/** The first such block that closes. Where its first cue lost the `{`, each block around it seems to end early too. */
function firstCutBlock(parser: Parser, commands: readonly CommandRange[]): CutBlock | null {
  const { tokens, shared } = parser;
  const plays = new Set(tokens.filter(startsPlay).map(offsetOf));
  const blocks = new Set(commands.flatMap(({ start, block }) => (plays.has(start) ? block : [])));
  const ahead = parser.speculation(0);
  const work = { left: tokens.length };
  for (const [closer, { kind }] of tokens.entries()) {
    const opener = kind === TokenKind.RightBrace ? shared.openers[closer] : undefined;
    if (opener === undefined || !blocks.has(offsetOf(tokens[opener]!))) continue;
    ahead.current = opener + 1;
    ahead.skipNewlines();
    const word = ahead.current;
    if (!CUE_WORDS.has(tokens[word]!.lexeme)) continue;
    ahead.current = closer + 1;
    ahead.skipNewlines();
    if (isMediaCueStart(ahead, null, work)) return { opener, word };
  }
  return null;
}

/** Whether `brace` opens the first cue of the play block that starts at `opener`. */
function opensFirstCue(brace: Token, around: Statement, opener: Token): boolean {
  const startsAt = (span: SourceSpan, token: Token) => span.start.offset === offsetOf(token);
  for (const node of syntaxNodes(around)) {
    if (node.kind !== "cues") continue;
    // EVIDENCE: invariant: only the handlers of a play command have this kind.
    const { cues, span } = node as Extract<MediaHandlers, { kind: "cues" }>;
    const [first] = cues;
    if (startsAt(span, opener)) return first !== undefined && startsAt(first.body.span, brace);
  }
  return false;
}
