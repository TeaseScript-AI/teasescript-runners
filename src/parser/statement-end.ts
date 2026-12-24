import type { TimerParts } from "../ast.js";
import {
  CORE_RUNTIME_BUILTINS,
  DURATION_UNIT_NAMES,
  TEASESCRIPT_PROTECTED_NAMES,
} from "../language-facts.js";
import { TokenKind, type Token } from "../token.js";
import { isTimerWord, TIMER_ARGUMENTS } from "./timers.js";
import { isAssignmentOperator, isBinaryOperatorKind, isWord, OPERAND_STARTS } from "./tokens.js";

/** A place where a statement cannot start, or where one, or what stands before its block, was complete too early. */
interface StatementPlace {
  readonly tokens: readonly Token[];
  /** The index of the token that cannot start a statement, or cannot follow. */
  readonly at: number;
  /** The index of the statement's first token, or `null` where the `{` of a block is missing. */
  readonly start: number | null;
  /** Whether recovery suggests a second statement at `at`. */
  readonly startsStatement: boolean;
  /** The timer that ends directly before `at`. */
  readonly timer?: TimerParts | undefined;
}

/** A list in a text shows one element at random, so this speaks of a number alone. */
const SHOW_A_NUMBER = `To show a number from a variable in it, write it as in 'say "Score: \${score}"'.`;

const HANDLE = `A sound, a video or a timer is controlled through the variable that holds it, as in 'let music = playAudio async "song.mp3"' and later 'music.pause()', 'music.resume()' or 'music.stop()'. A function of the script runs with parentheses after its name, as in 'openDoor()'.`;
const PARENTHESES_OR_END = "or put the whole value in parentheses";
/** A line that starts with a symbol of other languages for `word`. */
const symbolFirst = (word: string, symbol: string) =>
  `Replace '${symbol}' with '${word}'. No statement starts with '${word}', so to go on with the value above, move it directly after that value, before any comment, ${PARENTHESES_OR_END}.`;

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
  choiceForVariable: `TeaseScript has no choice with '?' and ':'. Give the variable a plain first value. After that, choose on a new line outside any comment, as in 'if score > 3 { size = "big" } else { size = "small" }'.`,
  repeatingTimer: `Only the form with parentheses can repeat a timer, as in 'timer(duration: 5 s, async: true, repeat: true) { say "Tick" }'. The script goes on while the timer runs.`,
  repeatingTimerWithLabel: `Only the form with parentheses can repeat a timer, as in 'timer(duration: 5 s, async: true, display: "hidden", label: "Rest", repeat: true) { say "Tick" }'. The script goes on while the timer runs.`,
  timerWords: `As settings of a timer, 'async', 'visible', 'mystery' and 'hidden' stand directly after 'timer', before the duration, and 'async' comes first, as in 'timer hidden 5 s' or 'timer async hidden 5 s'. A label is a text between double quotes after the duration, as in 'timer 5 s "Tea"'.`,
  timerEnd: `After its duration, a timer without parentheses takes only a label and then a block, with no comma. The label is one text between double quotes and can hold a number or a text from a variable, as in 'timer 5 s "Score: \${score}"'. The script waits for this timer and then goes on with the next line. A block needs 'async' after 'timer', as in 'timer async 5 s { say "Done" }', and then the script goes on while the timer runs.`,
  timerLabelFirst: `The label of a timer stands directly after the duration, as in 'timer 5 s "Tea"'.`,
  timerNames: `A timer takes names such as 'label:' and 'persist:' only in the form with parentheses, where every part has its name, as in 'timer(duration: 5 s, async: true, display: "hidden", label: "Tea", persist: true) { say "Done" }'. Without parentheses, the label is a text after the duration, as in 'timer 5 s "Tea"'.`,
  twoNumbers: `No value is written as two numbers with ':' between them. A length of time has one unit, as in '90 s' for a minute and a half. A time of day is made from text, as in 'toTime("18:30")'. A ratio is a division, as in '16 / 9'.`,
  clock: `A length of time has no ':' in it. Write it in one unit, as in '90 s' for a minute and a half, or '90 min' for an hour and a half.`,
  chance: `'chance' takes a percentage as a plain number, without '%', as in 'chance(50)'.`,
  speakerLate: `In a 'say', 'as' and the speaker stand directly after 'say', as in 'say as vera "Good girl"'.`,
  speakerWithoutAs: `The name of a speaker takes 'as' before it, as in 'say as vera "Hello"'. To show a number from a variable in a text, write it as in 'say "Score: \${score}"'.`,
  filePath: `The path of a file stands between double quotes, as in 'goto "rooms/hall.tease"' or 'call "rooms/hall.tease"'.`,
  fileOrLabel: `The path of a file stands between double quotes, as in 'goto "rooms/hall.tease"' or 'call "rooms/hall.tease"'. The name of a label is one word, without a sign such as '/' in it, as in 'goto darkRoom'.`,
  labelQuotes: `The name of a label is one word without quotes, as in 'label darkRoom'. A 'goto' takes the same word, as in 'goto darkRoom'.`,
  labelColon: `A label is only 'label' and its name, without ':' after it, as in 'label darkRoom'. The next statement starts on a new line.`,
  labelName: `The name of a label is one word, without a space or a sign such as '-' or '.' in it, as in 'label darkRoom'. A 'goto' takes the same word, as in 'goto darkRoom'.`,
  nameAlone: `This word is no command. If it should be one, check its spelling, capital letters included. A function runs only with parentheses after its name, as in 'openDoor()'.`,
  nameThenValue: `This word is no command. If it should be one, check its spelling, capital letters included. A function takes its values in parentheses, as in 'openDoor("main")', and a variable gets a value with '=', as in 'score = 20'.`,
  handle: HANDLE,
  stopAlone: `'exit' ends the Tease, and 'break' leaves a loop. ${HANDLE}`,
  pause: `To wait, write how long, as in 'wait 5 s'. ${HANDLE}`,
  procedure: `A function starts with 'function' instead of 'procedure', as in 'function greet(name) { say "Hi \${name}" }'.`,
  record: `An object has no 'record' before it, as in 'let result = { points: 4 }'. Its fields need no declaration.`,
  setVariable: `To give a variable a new value, leave out 'set', as in 'score = 20'. A new variable takes 'let', as in 'let score = 20'. Only a set of values has 'set' before it, as in 'let tags = set["red", "blue"]'.`,
  otherAssignment: `Only '+=' and '-=' calculate and store at once. For another calculation, write the variable again after '=', as in 'score = score * (2 + 1)'.`,
  otherPropertyAssignment: `Only '+=' and '-=' calculate and store at once. For another calculation, write the property again after '=', as in 'box.size = box.size * (2 + 1)'.`,
  powerPropertyAssignment: `Only '+=' and '-=' calculate and store at once. For a power, write the property again after '=', as in 'box.size = pow(box.size, 2)'.`,
  powerAssignment: `Only '+=' and '-=' calculate and store at once. For a power, write the variable again after '=', as in 'score = pow(score, 2)'.`,
  operatorFirst: `No statement starts with an operator, such as '+', '..' or 'and'. To go on with the value above, move the operator directly after that value, before any comment, ${PARENTHESES_OR_END}.`,
  andFirst: symbolFirst("and", "&&"),
  orFirst: symbolFirst("or", "||"),
  otherwiseFirst: symbolFirst("otherwise", "??"),
  strayBrace: `This '}' closes nothing. If there is an error before it, correct that first. Otherwise a '}' above it closes its block too early, this one is too many, or the line that should open its block is missing.`,
  askImage: `'askImage' takes its question and its options in parentheses, as in 'askImage("Show me your shoes", hint: "In daylight")'.`,
  takePhoto: `'takePhoto' needs parentheses after it, as in 'takePhoto()'. Tags stand in them, as in 'takePhoto(tags: ["face"])'.`,
  showCamera: `'showCamera' shows the camera in a window of its own, and 'showCamera stage' shows it over the stage image. It takes nothing else.`,
  hideCamera: `'hideCamera' takes nothing after it. It hides every camera view.`,
  secondStatement: `Each statement stands on a line of its own. If this word starts a second one, start a new line before it.`,
} as const;

/** Which sentence of the table a row gives. */
export type Sentence = keyof typeof SENTENCES;

type Row = (place: StatementPlace) => Sentence | null;

/** One row for each slip, tried in this order. Each knows its slip by the tokens around the place. */
const END_ROWS: readonly Row[] = [
  commandNames,
  rangeMethod,
  number,
  bareText,
  quoteInText,
  membership,
  choice,
  repeatingTimer,
  secondStatement,
  timerPart,
  clock,
  speakerLate,
  speakerWithoutAs,
  filePath,
  labelName,
  operatorFirst,
  strayBrace,
  recordObject,
  cameraCommand,
];
/** The rows for a word or sign that no statement starts with. */
const START_ROWS: readonly Row[] = [
  operatorFirst,
  strayBrace,
  setVariable,
  otherWord,
  photoCommand,
  unknownName,
];

/** How the line of `place` is written, or `null` where no row knows the slip. */
export function statementEndMessage(place: StatementPlace): string | null {
  return sentenceOf(firstOf(END_ROWS, place));
}

/** What to write where no statement starts with the token at `at`, or `null` where no row knows the slip. */
export function statementStartMessage(tokens: readonly Token[], at: number): string | null {
  return sentenceOf(statementStartRow(tokens, at));
}

/** Which sentence `statementStartMessage` gives. */
export function statementStartRow(tokens: readonly Token[], at: number): Sentence | null {
  return firstOf(START_ROWS, { tokens, at, start: at, startsStatement: false });
}

export function sentenceOf(row: Sentence | null): string | null {
  return row === null ? null : SENTENCES[row];
}

/**
 * What to write for `*=`, `/=`, `%=` and `**=`, whose first sign stands before `at`, after a name or a path of names, as
 * `box.lid.size`, at the start of the file or after a line break or a `{`, also inside an open list, where the advice is
 * refused. Any other target may choose anew when it is written twice, as the element `random` of a list does: `null`.
 */
export function otherAssignmentMessage(tokens: readonly Token[], at: number): string | null {
  const property = isProperty(tokens, at - 2);
  let name = at - 2;
  while (isProperty(tokens, name)) {
    if (!isWord(tokens[name]!) || isNamed(tokens[name], "random")) return null;
    name -= 2;
  }
  const before = tokens[name - 1]?.kind;
  const starts =
    before === undefined || before === TokenKind.Newline || before === TokenKind.LeftBrace;
  if (!starts || tokens[name]?.kind !== TokenKind.Identifier) return null;
  if (tokens[at]!.kind === TokenKind.Equal)
    return property ? SENTENCES.otherPropertyAssignment : SENTENCES.otherAssignment;
  if (
    tokens[at - 1]!.kind !== TokenKind.Star ||
    tokens[at]!.kind !== TokenKind.Star ||
    tokens[at + 1]!.kind !== TokenKind.Equal
  )
    return null;
  return property ? SENTENCES.powerPropertyAssignment : SENTENCES.powerAssignment;
}

/** What to write for `timer(duration: 1:30)`, whose call opens at `opener` and stops at the `:` at `at`. */
export function timerClockMessage(
  tokens: readonly Token[],
  opener: number,
  at: number,
): string | null {
  return isClock(tokens, at) &&
    tokens[at - 2]!.kind === TokenKind.Colon &&
    isNamed(tokens[at - 3], "duration") &&
    isNamed(tokens[opener - 1], "timer")
    ? SENTENCES.clock
    : null;
}

/** What to write for `label "cellar"`, where `next` stands behind the `label`. */
export function quotedLabelMessage(next: Token): string | null {
  return next.kind === TokenKind.StringStart ? SENTENCES.labelQuotes : null;
}

/**
 * What to write for `chance(50%)` and `chance(base * 2%)`, where no value stands at `at` after the `%`, whose innermost
 * opener is `opener`.
 */
export function percentageMessage(
  tokens: readonly Token[],
  at: number,
  opener: TokenKind | undefined,
): string | null {
  if (tokens[at - 1]!.kind !== TokenKind.Percent || opener !== TokenKind.LeftParenthesis)
    return null;
  let depth = 0;
  for (let index = at - 2; index > 0; index -= 1) {
    const { kind } = tokens[index]!;
    // `chance` takes one value, mostly on one line, so no longer way back is walked.
    if (kind === TokenKind.Newline || (kind === TokenKind.Comma && depth === 0)) return null;
    if (kind === TokenKind.RightParenthesis) depth += 1;
    if (kind !== TokenKind.LeftParenthesis) continue;
    if (depth === 0)
      return isNamed(tokens[index - 1], "chance") && !isProperty(tokens, index - 1)
        ? SENTENCES.chance
        : null;
    depth -= 1;
  }
  return null;
}

function firstOf(rows: readonly Row[], place: StatementPlace): Sentence | null {
  for (const row of rows) {
    const sentence = row(place);
    if (sentence !== null) return sentence;
  }
  return null;
}

/** For the statement word `word` with a capital first letter: a fact, which holds also where the script has that name. */
export function capitalWordMessage(word: string): string {
  return `TeaseScript's own word '${word}' starts with a small letter, not a capital.`;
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
function repeatingTimer({ tokens, at, timer }: StatementPlace): Sentence | null {
  if (timer === undefined) return null;
  const word = tokens[at]!.kind === TokenKind.Comma ? at + 1 : at;
  const next = tokens[word + 1];
  if (tokens[word]!.kind !== TokenKind.KeywordRepeat || next === undefined) return null;
  if (!endsLine(next) && next.kind !== TokenKind.LeftBrace && next.kind !== TokenKind.Colon)
    return null;
  return timer.label === null && timer.display === null
    ? "repeatingTimer"
    : "repeatingTimerWithLabel";
}

/** `timer 5 s async`, `timer 5 s, "Tea"`, `timer 5 s title`, `timer 5 s label: "Tea"` and `timer "Tea" 5 s` (V30 §27). */
function timerPart({ tokens, at, timer }: StatementPlace): Sentence | null {
  if (timer === undefined || !isOpen(timer)) return null;
  const comma = tokens[at]!.kind === TokenKind.Comma;
  const part = comma ? at + 1 : at;
  const here = tokens[part]!;
  // Only a written duration is the same before the label and after it: `hidden s` is read anew, and a call may change
  // what the label shows.
  if (timer.duration.kind === "stringLiteral" && timer.unit === null)
    return timer.label === null &&
      here.kind === TokenKind.NumberLiteral &&
      DURATION_UNIT_NAMES.has(tokens[part + 1]!.lexeme) &&
      endsHead(tokens[part + 2]!)
      ? "timerLabelFirst"
      : null;
  if (here.kind === TokenKind.StringStart || here.kind === TokenKind.LeftBrace)
    return comma ? "timerEnd" : null;
  if (here.kind === TokenKind.Plus) return "timerEnd";
  if (here.kind !== TokenKind.Identifier) return null;
  const next = tokens[part + 1]!;
  if (next.kind === TokenKind.Colon)
    return TIMER_ARGUMENTS.some((name) => name === here.lexeme) ? "timerNames" : null;
  // It may start a second statement.
  if (next.kind === TokenKind.LeftParenthesis || next.kind === TokenKind.Dot) return null;
  if (isTimerWord(here.lexeme)) return "timerWords";
  if (here.lexeme === "persist") return "timerNames";
  // Without a unit before it the word may be one.
  return timer.label !== null || timer.unit !== null || timer.duration.kind === "durationLiteral"
    ? "timerEnd"
    : null;
}

/** Whether `timer` has the form without parentheses and no block yet. */
function isOpen(timer: TimerParts): boolean {
  return timer.form === "short" && timer.handler === null;
}

/** `timer 1:30`, `wait 1:30`, and `let rest = 1:30`. Without a number after it the `:` may start a block. */
function clock({ tokens, at, start, timer }: StatementPlace): Sentence | null {
  if (tokens[at]!.kind !== TokenKind.Colon) return null;
  if (tokens[at + 1]!.kind !== TokenKind.NumberLiteral) return null;
  if (start !== null && isClock(tokens, at) && tokens[at - 2]!.kind === TokenKind.Equal)
    return "twoNumbers";
  const waits = start !== null && tokens[start]!.kind === TokenKind.KeywordWait;
  return waits || (timer !== undefined && isOpen(timer) && timer.label === null) ? "clock" : null;
}

/** `say "Hi" as vera` (V30 §37). */
function speakerLate({ tokens, at, start }: StatementPlace): Sentence | null {
  return start !== null &&
    tokens[start]!.kind === TokenKind.KeywordSay &&
    tokens[at]!.kind === TokenKind.KeywordAs
    ? "speakerLate"
    : null;
}

/** `say vera "Hello"`, and `say score "points"`, which looks the same. */
function speakerWithoutAs({ tokens, at, start }: StatementPlace): Sentence | null {
  if (start === null || at !== start + 2) return null;
  const word = tokens[start + 1]!;
  return tokens[start]!.kind === TokenKind.KeywordSay &&
    word.kind === TokenKind.Identifier &&
    !AFTER_A_VALUE.has(word.lexeme) &&
    tokens[at]!.kind === TokenKind.StringStart
    ? "speakerWithoutAs"
    : null;
}

/** `goto dark hall.tease` and `call rooms/hall.tease` (V30 §29) up to the end of the line, and `goto rooms/hall`. */
function filePath({ tokens, at, start }: StatementPlace): Sentence | null {
  if (start === null || at !== start + 2) return null;
  if (!isNamed(tokens[start], "goto") && !isNamed(tokens[start], "call")) return null;
  let end = at;
  while (isPathPart(tokens[end]!)) end += 1;
  if (!endsLine(tokens[end]!)) return null;
  if (isNamed(tokens[end - 1], "tease") && isProperty(tokens, end - 1)) return "filePath";
  return tokens[at]!.kind === TokenKind.Slash ? "fileOrLabel" : null;
}

/** What a path without its quotes is read as. */
function isPathPart(token: Token): boolean {
  return isTextPart(token) || token.kind === TokenKind.Slash || token.kind === TokenKind.Minus;
}

/** `label my room`, `label my-room` and `label cellar:` (V30 §26). */
function labelName({ tokens, at, start }: StatementPlace): Sentence | null {
  if (start === null || at !== start + 2 || !isNamed(tokens[start], "label")) return null;
  const here = tokens[at]!;
  if (here.kind === TokenKind.Colon) return "labelColon";
  return isWord(here) || here.kind === TokenKind.NumberLiteral || here.kind === TokenKind.Minus
    ? "labelName"
    : null;
}

/** `let a = 1 let b = 2` (V30 §1). A `speaker` after a `say` and an `end` after a `}` are other slips. */
function secondStatement({ tokens, at, start, startsStatement }: StatementPlace): Sentence | null {
  if (start === null || tokens[at]!.kind === TokenKind.KeywordSpeaker) return null;
  if (isNamed(tokens[at], "end") && tokens[at - 1]!.kind === TokenKind.RightBrace) return null;
  return startsStatement || assigns(tokens, at) ? "secondStatement" : null;
}

/** `+ 2` or `&& ready` on a line of its own (V30 §1), and in the head of a block. */
function operatorFirst({ tokens, at }: StatementPlace): Sentence | null {
  if (at > 0 && tokens[at - 1]!.kind !== TokenKind.Newline) return null;
  const { kind } = tokens[at]!;
  const next = tokens[at + 1]!;
  if (!isBinaryOperatorKind(kind) && kind !== TokenKind.Question) return null;
  const doubled = next.kind === kind && touches(tokens, at + 1);
  if (kind === TokenKind.Ampersand) return doubled ? "andFirst" : null;
  if (kind === TokenKind.Pipe) return doubled ? "orFirst" : null;
  if (kind === TokenKind.Question) return doubled ? "otherwiseFirst" : null;
  if (!touches(tokens, at + 1) || endsLine(next)) return "operatorFirst";
  // A sign that touches anything but a value is another slip, such as `--`, `*/`, `->` and `<p>`.
  if (kind === TokenKind.Less && isWord(next)) return null;
  return OPERAND_STARTS.has(next.kind) ||
    next.kind === TokenKind.LeftParenthesis ||
    next.kind === TokenKind.LeftBracket
    ? "operatorFirst"
    : null;
}

/** A `}` where no block is open. In the head of a block it is a wrong `{`. */
function strayBrace({ tokens, at, start }: StatementPlace): Sentence | null {
  return start !== null && tokens[at]!.kind === TokenKind.RightBrace ? "strayBrace" : null;
}

/** `set score = 20` (V30 §39). A set literal has a `[` there. */
function setVariable({ tokens, at }: StatementPlace): Sentence | null {
  return tokens[at]!.kind === TokenKind.KeywordSet && isWord(tokens[at + 1]!)
    ? "setVariable"
    : null;
}

/** `procedure greet {`, `record { … }`, `record point = { … }` and `stop music` (V30 §39). */
function otherWord({ tokens, at }: StatementPlace): Sentence | null {
  const next = tokens[at + 1]!;
  if (isNamed(tokens[at], "procedure")) return isWord(next) ? "procedure" : null;
  if (isNamed(tokens[at], "record")) {
    const after = isWord(next) ? tokens[at + 2]!.kind : next.kind;
    return after === TokenKind.LeftBrace || (isWord(next) && after === TokenKind.Equal)
      ? "record"
      : null;
  }
  const name = ["stop", "pause", "resume"].find((word) => isNamed(tokens[at], word));
  if (name === undefined) return null;
  if (
    name === "pause" &&
    (endsLine(next) ||
      next.kind === TokenKind.NumberLiteral ||
      next.kind === TokenKind.LeftParenthesis)
  )
    return "pause";
  if (endsLine(next)) return name === "stop" ? "stopAlone" : "handle";
  return isWord(next) || next.kind === TokenKind.StringStart ? "handle" : null;
}

/** `let result = record { … }`. */
function recordObject({ tokens, at }: StatementPlace): Sentence | null {
  return tokens[at]!.kind === TokenKind.LeftBrace &&
    isNamed(tokens[at - 1], "record") &&
    !isProperty(tokens, at - 1)
    ? "record"
    : null;
}

/** `showCamera window`, `hideCamera view`, `let image = askImage "Show me"`. */
function cameraCommand({ tokens, at }: StatementPlace): Sentence | null {
  if (isProperty(tokens, at - 1)) return null;
  if (isNamed(tokens[at - 1], "showCamera")) return "showCamera";
  if (isNamed(tokens[at - 1], "hideCamera")) return "hideCamera";
  return photoCommand({ tokens, at: at - 1, start: null, startsStatement: false });
}

/** Whether the name at `at` is a property's, as in `data.record`. */
function isProperty(tokens: readonly Token[], at: number): boolean {
  return tokens[at - 1]?.kind === TokenKind.Dot;
}

function photoCommand({ tokens, at }: StatementPlace): Sentence | null {
  if (isNamed(tokens[at], "askImage")) return "askImage";
  return isNamed(tokens[at], "takePhoto") ? "takePhoto" : null;
}

/**
 * The words for which the general sentence about a name is not given: every protected name but the core built-in
 * functions. One that is not built yet, as `notify`, is spelt right (V30 §38).
 */
const WITHOUT_NAME_HINT: ReadonlySet<string> = new Set(
  TEASESCRIPT_PROTECTED_NAMES.filter(
    (name) => !CORE_RUNTIME_BUILTINS.some((builtin) => builtin === name),
  ),
);

/** `openDoor`, `openDoor "main"` and `sya "Hello"`: a function, a variable or a misspelt word, which look the same. */
function unknownName({ tokens, at }: StatementPlace): Sentence | null {
  const word = tokens[at]!;
  if (word.kind !== TokenKind.Identifier || WITHOUT_NAME_HINT.has(word.lexeme)) return null;
  const next = tokens[at + 1]!;
  if (endsLine(next)) return "nameAlone";
  return OPERAND_STARTS.has(next.kind) || next.kind === TokenKind.LeftBrace
    ? "nameThenValue"
    : null;
}

/** Whether the `:` at `at` stands between two numbers, as in `1:30`. */
function isClock(tokens: readonly Token[], at: number): boolean {
  return (
    tokens[at]!.kind === TokenKind.Colon &&
    tokens[at - 1]!.kind === TokenKind.NumberLiteral &&
    tokens[at + 1]!.kind === TokenKind.NumberLiteral
  );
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
