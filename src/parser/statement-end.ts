import { DURATION_UNIT_NAMES } from "../language-facts.js";
import { TokenKind, type Token } from "../token.js";
import { TIMER_DISPLAYS } from "./timers.js";
import { isAssignmentOperator, isWord } from "./tokens.js";

/** A place where a statement, or what stands before its block, was complete although the line goes on. */
interface StatementPlace {
  readonly tokens: readonly Token[];
  /** The index of the token that cannot follow. */
  readonly at: number;
  /** The index of the statement's first token, or `null` where the `{` of a block is missing. */
  readonly start: number | null;
  /** Whether recovery suggests a second statement at `at`. */
  readonly startsStatement: boolean;
}

/** A list in a text shows one element at random, so this speaks of a number alone. */
const SHOW_A_NUMBER = `To show a number from a variable in it, write it as in 'say "Score: \${score}"'.`;

/**
 * All that the table can say. A sentence says how the language writes a thing and leaves open what the author meant,
 * since the parser cannot tell a word from a name of another file. So a row returns only a key: no code of the author's
 * reaches a message (#8212, design round 1).
 */
const SENTENCES = {
  text: `Text stands between double quotes, as in 'say "Good girl"'. ${SHOW_A_NUMBER}`,
  textThenPause: `Text stands between double quotes, as in 'say "Good girl"'. A pause or 'instant' after it stands outside them, as in 'say "Good girl", 2 s'.`,
  textThenOption: `Text stands between double quotes. An option after it stands outside them, as in 'showButton "Go on", timeout: 2 s'.`,
  textOrStatement: `If this word starts a second statement, start a new line before it. If it belongs to the text, the text stands between double quotes, as in 'say "Good girl"'.`,
  quoteInText: `The text ends at the '"' before this word. For a quote inside a text, write '\\"', as in 'say "She said \\"Hi\\""'. ${SHOW_A_NUMBER}`,
  numberWithComma: `A number has no comma in it: a decimal has a dot, as in '1.5', and a large number has no separators, as in '1000'. Separate values stand in a list, as in '[2, 3]'.`,
  lengthWithComma: `A number has no comma in it: a decimal has a dot, as in '1.5 s', and a large number has no separators, as in '1000 ms'.`,
  largeOrList: `A large number is written without spaces, as in '1000'. Separate values stand in a list, as in '[2, 3]'.`,
  loopOver: `A loop goes through a range of numbers, as in 'for i in 1..=10 { say i }', or through a list, as in 'for i in [1, 3] { say i }'.`,
  joinedDigits: `A number has no '_' in it. Write its digits together, as in '1000'.`,
  decimalDigits: `Numbers are written in decimal digits. '0xFF', for example, is 255.`,
  colour: `For a colour, write a text, as in '"#00FF00"'. For a number, write decimal digits.`,
  rangeMethod: `To make a list of a range, put the whole range in parentheses, as in '(2..=4).toList()'.`,
  popupNames: `A popup takes named arguments only in parentheses, and its text is called 'message', as in 'showPopup(message: "Ready?", buttonText: "Go")'.`,
  buttonText: `The text of a button comes first and has no name, as in 'showButton "Go", timeout: 2 s'.`,
  inList: `'in' stands only in a 'for'. To ask whether a list holds a value, write it as in 'bag.contains("key")'.`,
  notInList: `'in' stands only in a 'for'. To ask whether a list lacks a value, write it as in 'not bag.contains("key")'.`,
  choice: `TeaseScript has no choice with '?' and ':'. Use 'if' and 'else', as in 'if score > 3 { say "big" } else { say "small" }'.`,
  choiceForVariable: `TeaseScript has no choice with '?' and ':'. Give the variable a plain first value, and choose on the next line, as in 'if score > 3 { size = "big" } else { size = "small" }'.`,
  repeatingTimer: `Only the form with parentheses can repeat a timer, as in 'timer(duration: 5 s, async: true, repeat: true) { say "Tick" }'. The script goes on while the timer runs.`,
  repeatingTimerWithLabel: `Only the form with parentheses can repeat a timer, as in 'timer(duration: 5 s, async: true, display: "hidden", label: "Rest", repeat: true) { say "Tick" }'. The script goes on while the timer runs.`,
  secondStatement: `Each statement stands on a line of its own. If this word starts a second one, start a new line before it.`,
} as const;

type Sentence = keyof typeof SENTENCES;

/** One row for each slip, tried in this order. Each knows its slip by the tokens around the place. */
const ROWS: readonly ((place: StatementPlace) => Sentence | null)[] = [
  commandNames,
  rangeMethod,
  number,
  bareText,
  quoteInText,
  membership,
  choice,
  repeatingTimer,
  secondStatement,
];

/** How the line of `place` is written, or `null` where no row knows the slip. */
export function statementEndMessage(place: StatementPlace): string | null {
  for (const row of ROWS) {
    const sentence = row(place);
    if (sentence !== null) return SENTENCES[sentence];
  }
  return null;
}

/** The words where no row speaks: what stands wrongly after the statement. */
export function afterStatementMessage(
  source: string | null,
  tokens: readonly Token[],
  at: number,
): string {
  const named = quoted(source, tokens, at);
  return `The statement is already complete before ${named}. Either something is missing there, or ${named} does not belong on this line.`;
}

/** Longer code is described in words instead of quoted. */
const QUOTED_LENGTH = 60;

/** The token at `at`, or the whole string that starts there, in quotes as `source` has it. */
function quoted(source: string | null, tokens: readonly Token[], at: number): string {
  const { start } = tokens[at]!.span;
  let depth = 0;
  for (let index = at; index < tokens.length; index += 1) {
    const { kind, lexeme, span } = tokens[index]!;
    if (span.end.offset - start.offset > QUOTED_LENGTH) break;
    if (kind === TokenKind.StringStart) depth += 1;
    else if (kind === TokenKind.StringEnd) depth -= 1;
    if (depth > 0) continue;
    // Only the source tells what a string holds between its tokens, or where the lexer read another sign than it has.
    const code = index === at ? lexeme : source?.slice(start.offset, span.end.offset);
    return code === undefined || code.includes("\n") ? "the text" : `'${code}'`;
  }
  return "the text";
}

/** `1..=5.toList()` (V30 §6), where the lexer reads `5.` as a number. */
function rangeMethod({ tokens, at }: StatementPlace): Sentence | null {
  const operator = tokens[at - 2]?.kind;
  return tokens[at - 1]!.lexeme.endsWith(".") &&
    (operator === TokenKind.RangeExclusive || operator === TokenKind.RangeInclusive) &&
    isWord(tokens[at]!) &&
    touches(tokens, at)
    ? "rangeMethod"
    : null;
}

/** `1,5`, `1,000`, `1 000`, `1_000` and `0xFF` (V30 §3). */
function number({ tokens, at }: StatementPlace): Sentence | null {
  const first = tokens[at - 1]!;
  const here = tokens[at]!;
  if (first.kind !== TokenKind.NumberLiteral) return null;
  if (touches(tokens, at) && here.kind === TokenKind.Identifier) {
    if (/^(?:_\d+)+$/.test(here.lexeme)) return "joinedDigits";
    if (first.lexeme !== "0") return null;
    if (/^x[\da-f]{6}$/i.test(here.lexeme)) return "colour";
    return /^(?:x[\da-f]+|b[01]+|o[0-7]+)$/i.test(here.lexeme) ? "decimalDigits" : null;
  }
  if (here.kind === TokenKind.NumberLiteral) return touches(tokens, at) ? null : "largeOrList";
  const second = tokens[at + 1]!;
  if (here.kind !== TokenKind.Comma || second.kind !== TokenKind.NumberLiteral) return null;
  if (tokens[at - 2]?.kind === TokenKind.KeywordIn) return "loopOver";
  return DURATION_UNIT_NAMES.has(tokens[at + 2]!.lexeme) ? "lengthWithComma" : "numberWithComma";
}

/** `showPopup message: "Done"` (V30 §31) and `showButton text: "Go"`. */
function commandNames({ tokens, at }: StatementPlace): Sentence | null {
  if (tokens[at]!.kind !== TokenKind.Colon) return null;
  if (isNamed(tokens[at - 2], "showPopup")) return "popupNames";
  return isNamed(tokens[at - 2], "showButton") ? "buttonText" : null;
}

/** `"She said "kneel" to you"` and `"Hello "name", kneel"`. */
function quoteInText({ tokens, at }: StatementPlace): Sentence | null {
  return tokens[at - 1]!.lexeme === '"' && touches(tokens, at) && isWord(tokens[at]!)
    ? "quoteInText"
    : null;
}

/** The commands that take a text first. */
const TEXT_COMMANDS: ReadonlySet<string> = new Set(["say", "showButton", "showPopup"]);
/** Words that say something about the value before them, as in `say line as vera`, `say line instant`. */
const AFTER_A_VALUE: ReadonlySet<string> = new Set(["as", "if", "instant"]);
/** Signs of ordinary text that no value goes on with. */
const TEXT_SIGNS: ReadonlySet<TokenKind> = new Set([
  TokenKind.Bang,
  TokenKind.Question,
  TokenKind.Colon,
]);

/** `say Good girl`: only words, numbers and dots from the command to here, and no text before the options. */
function bareText({ tokens, start, at, startsStatement }: StatementPlace): Sentence | null {
  if (start === null || !TEXT_COMMANDS.has(tokens[start]!.lexeme)) return null;
  if (start + 1 >= at || !tokens.slice(start + 1, at).every(isTextPart)) return null;
  const here = tokens[at]!;
  if (TEXT_SIGNS.has(here.kind) ? !touches(tokens, at) : !isTextPart(here)) return null;
  if (AFTER_A_VALUE.has(here.lexeme)) return null;
  const second =
    startsStatement ||
    assigns(tokens, at) ||
    (isWord(here) && tokens[at + 1]!.kind === TokenKind.LeftParenthesis && touches(tokens, at + 1));
  for (let index = at; !endsLine(tokens[index]!); index += 1) {
    if (tokens[index]!.kind === TokenKind.StringStart) return null;
    if (second || tokens[index]!.kind !== TokenKind.Comma) continue;
    const next = tokens[index + 1]!;
    if (isWord(next) && tokens[index + 2]!.kind === TokenKind.Colon)
      return isNamed(tokens[start], "showPopup") ? "popupNames" : "textThenOption";
    if (tokens[start]!.kind !== TokenKind.KeywordSay) continue;
    if (next.kind !== TokenKind.NumberLiteral && !isNamed(next, "instant")) continue;
    const after = tokens[index + 2]!;
    if (endsLine(after) || DURATION_UNIT_NAMES.has(after.lexeme)) return "textThenPause";
  }
  return second ? "textOrStatement" : "text";
}

function isTextPart(token: Token): boolean {
  return isWord(token) || token.kind === TokenKind.NumberLiteral || token.kind === TokenKind.Dot;
}

/** `"key" in bag` and `"key" not in bag`, where `in` belongs to `for` alone. */
function membership({ tokens, at }: StatementPlace): Sentence | null {
  const negated = tokens[at]!.kind === TokenKind.KeywordNot;
  const word = negated ? at + 1 : at;
  if (tokens[word]!.kind !== TokenKind.KeywordIn) return null;
  if (endsHead(tokens[word + 1]!)) return null;
  return negated ? "notInList" : "inList";
}

/** `a ? b : c`. */
function choice({ tokens, at, start }: StatementPlace): Sentence | null {
  if (tokens[at]!.kind !== TokenKind.Question) return null;
  let index = at;
  while (!endsLine(tokens[index]!) && tokens[index]!.kind !== TokenKind.Colon) index += 1;
  if (tokens[index]!.kind !== TokenKind.Colon) return null;
  if (start !== null && tokens[start]!.kind === TokenKind.KeywordLet) return "choiceForVariable";
  return "choice";
}

/** `timer 5 s, repeat { … }` (V30 §27), where no count after `repeat` makes it a loop. */
function repeatingTimer({ tokens, at, start }: StatementPlace): Sentence | null {
  const word = tokens[at]!.kind === TokenKind.Comma ? at + 1 : at;
  const next = tokens[word + 1];
  if (tokens[word]!.kind !== TokenKind.KeywordRepeat || next === undefined) return null;
  if (!endsLine(next) && next.kind !== TokenKind.LeftBrace && next.kind !== TokenKind.Colon)
    return null;
  const command = start === null ? [] : tokens.slice(start, at);
  if (!command.some((token) => isNamed(token, "timer"))) return null;
  return command.some(
    (token) =>
      token.kind === TokenKind.StringStart || TIMER_DISPLAYS.some((name) => isNamed(token, name)),
  )
    ? "repeatingTimerWithLabel"
    : "repeatingTimer";
}

/** `let a = 1 let b = 2` (V30 §1). A `speaker` after a `say` and an `end` after a `}` are other slips. */
function secondStatement({ tokens, at, start, startsStatement }: StatementPlace): Sentence | null {
  if (start === null || tokens[at]!.kind === TokenKind.KeywordSpeaker) return null;
  if (isNamed(tokens[at], "end") && tokens[at - 1]!.kind === TokenKind.RightBrace) return null;
  return startsStatement || assigns(tokens, at) ? "secondStatement" : null;
}

function assigns(tokens: readonly Token[], at: number): boolean {
  return tokens[at]!.kind === TokenKind.Identifier && isAssignmentOperator(tokens[at + 1]!);
}

function endsLine({ kind }: Token): boolean {
  return (
    kind === TokenKind.Newline || kind === TokenKind.EndOfFile || kind === TokenKind.RightBrace
  );
}

function endsHead(token: Token): boolean {
  return endsLine(token) || token.kind === TokenKind.LeftBrace;
}

/** Whether nothing stands between the token at `at` and the one before it. */
function touches(tokens: readonly Token[], at: number): boolean {
  return tokens[at - 1]!.span.end.offset === tokens[at]!.span.start.offset;
}

function isNamed(token: Token | undefined, name: string): boolean {
  return token?.kind === TokenKind.Identifier && token.lexeme === name;
}
