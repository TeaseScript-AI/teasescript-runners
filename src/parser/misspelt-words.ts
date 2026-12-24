import {
  type CommandName,
  COMMANDS,
  commandFacts,
  STATEMENT_WORDS,
  TEASESCRIPT_PROTECTED_NAMES,
  type ReservedWord,
} from "../language-facts.js";
import { NameIndex } from "../nearest-name.js";
import { TokenKind, type Token } from "../token.js";
import type { Sentence } from "./statement-end.js";
import { isWord, OPERAND_STARTS } from "./tokens.js";

/** What a script declares under a name, as a question calls it. */
export type DeclaredKind = "function" | "variable" | "speaker";

/** A first word that starts no statement, which is asked about once every declaration of the script is read. */
export interface UnknownWord {
  readonly word: string;
  /**
   * What the line shows of it: a name `alone`, one before a value (`valued`), any `other` first word, a call before the
   * `{` of a block (`block`), as `wihle (ready) {`, or a word behind the block of an `if` (`clause`), as `} esle {`.
   */
  readonly form: "alone" | "valued" | "other" | "block" | "clause";
  /** Whether the `if` above it can still take an `else` here. */
  readonly takesElse: boolean;
}

/**
 * `aloneOtherwise` and `valuedOtherwise` are for a word near one of the language, `alone` and `valued` for one near a
 * name of the script: `valued` tells of functions and variables both, as a name of another file may be meant.
 */
const ADVICE = {
  alone: `A function runs only with parentheses after its name, as in 'openDoor()'.`,
  valued: `A function takes its values in parentheses, as in 'openDoor("main")', and a variable gets a value with '=', as in 'score = 20'.`,
  aloneOtherwise: `If not, a function runs only with parentheses after its name, as in 'openDoor()'.`,
  valuedOtherwise: `If not, a function takes its values in parentheses, as in 'openDoor("main")', and a variable gets a value with '=', as in 'score = 20'.`,
} as const;

const ELSE = "else" satisfies ReservedWord;

/**
 * The words that a line may start with, and the commands that give a value, such as `askText` and `load`, whose place
 * the next message explains. They are few enough that a slip in the first letter counts as any other.
 */
const FIRST_WORDS: ReadonlySet<string> = new Set([
  ...STATEMENT_WORDS,
  ...Object.keys(COMMANDS),
  ELSE,
]);

const PROTECTED_NAMES: ReadonlySet<string> = new Set(TEASESCRIPT_PROTECTED_NAMES);

/** The words of `FIRST_WORDS` that may stand before a value in parentheses and a block. */
const BEFORE_A_BLOCK: ReadonlySet<string> = new Set([
  "while",
  "repeat",
  "switch",
  "timer",
  "playAudio",
  "playVideo",
  "showPermanentButton",
] satisfies (ReservedWord | CommandName)[]);

/**
 * The first word at `at`, where a statement that starts with it was refused with the sentence `row`, or `null` where it
 * is no slip in a word.
 */
export function unknownFirstWord(
  tokens: readonly Token[],
  at: number,
  row: Sentence | null,
  elsePlaces: ReadonlySet<number>,
): UnknownWord | null {
  const { kind, lexeme: word } = tokens[at]!;
  if (kind !== TokenKind.Identifier) return null;
  const takesElse = elsePlaces.has(at);
  if (row === "nameAlone") return { word, form: "alone", takesElse };
  if (row === "nameThenValue") return { word, form: "valued", takesElse };
  const next = tokens[at + 1]!;
  return row === null &&
    (isWord(next) ||
      OPERAND_STARTS.has(next.kind) ||
      next.kind === TokenKind.LeftParenthesis ||
      next.kind === TokenKind.LeftBracket ||
      next.kind === TokenKind.Plus ||
      next.kind === TokenKind.Minus)
    ? { word, form: "other", takesElse }
    : null;
}

/**
 * The word that may stand for one of a block where the statement from token `start` ends at `at`: its first word, where
 * a `{` follows what reads as its call, whose `)` is at `closer`, or the word at `at` for an `else`. Otherwise `null`.
 */
export function unknownBlockWord(
  tokens: readonly Token[],
  start: number,
  at: number,
  closer: number | undefined,
  elsePlaces: ReadonlySet<number>,
): UnknownWord | null {
  const first = tokens[start]!;
  const here = tokens[at]!;
  if (here.kind === TokenKind.LeftBrace)
    return first.kind === TokenKind.Identifier &&
      tokens[start + 1]!.kind === TokenKind.LeftParenthesis &&
      closer === at - 1
      ? { word: first.lexeme, form: "block", takesElse: false }
      : null;
  return here.kind === TokenKind.Identifier && elsePlaces.has(at)
    ? { word: here.lexeme, form: "clause", takesElse: true }
    : null;
}

/** What a word may have been meant as, and the advice beside it, or `null` where the error keeps its own words there. */
interface WordQuestion {
  readonly question: string;
  readonly advice: string | null;
}

/**
 * Asks about each unknown word of a script with the names `declared` where one name, of the script or of the language, is
 * nearest and can stand there. The advice is true whichever was meant. A word that the script declares, or that is a
 * name of the engine, is spelt right.
 */
export function wordQuestions(
  declared: ReadonlyMap<string, DeclaredKind>,
): (unknown: UnknownWord) => WordQuestion | null {
  const names = new NameIndex([...FIRST_WORDS, ...declared.keys()]);
  return ({ word, form, takesElse }) => {
    if (declared.has(word) || PROTECTED_NAMES.has(word)) return null;
    // A nearest name that cannot stand there asks nothing: the next nearest is a stranger. A name of three letters is
    // near too many words.
    const nearest = names.nearest(word, () => true);
    if (nearest === null || nearest === undefined || nearest.length < 4) return null;
    if (nearest === ELSE && !takesElse) return null;
    const question = `Did you mean '${nearest}'?`;
    if (form === "clause") return nearest === ELSE ? { question, advice: null } : null;
    if (form === "block")
      return BEFORE_A_BLOCK.has(nearest)
        ? { question: `Did you mean '${nearest}' before the parentheses?`, advice: null }
        : null;
    if (commandFacts(nearest)?.renamed !== undefined) return null;
    if (FIRST_WORDS.has(nearest)) {
      const advice = { alone: ADVICE.aloneOtherwise, valued: ADVICE.valuedOtherwise, other: null };
      return { question, advice: advice[form] };
    }
    const kind = declared.get(nearest);
    if (kind === "function") {
      const advice = { alone: ADVICE.alone, valued: ADVICE.valued, other: null };
      return { question: `Did you mean the function '${nearest}'?`, advice: advice[form] };
    }
    return kind === "variable" && form === "valued"
      ? { question: `Did you mean the variable '${nearest}'?`, advice: ADVICE.valued }
      : null;
  };
}
