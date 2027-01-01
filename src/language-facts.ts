/**
 * The finite facts of the language that the lexer, the parser, the checks, the plan validation, and the editor tooling
 * read: the keywords, the protected names (V30 §38), the words the parser reads by name, and the units.
 */
import type { InteractionExpression, TypeName } from "./ast.js";
import type { ListDrawKind } from "./list-methods.js";
import { TokenKind, type Token } from "./token.js";
import { VALUE_KIND_NAMES, VALUE_KINDS, type ValueKind } from "./values/value-kinds.js";

/** The kinds of the tokens the lexer reads a word as. */
type WordTokenKind = Extract<TokenKind, `keyword${string}`>;

/** How the lexer, the parser and the editor read a reserved word (`RESERVED_WORDS`). */
interface ReservedWordFacts {
  /** The word's lexer token, or `null` where the lexer reads it as an identifier. */
  readonly token: WordTokenKind | null;
  /**
   * How a statement starts with the word, as `CommandFacts.statement` says; recovery stops at a `line` word that starts a
   * line (`atStatementStart`). `null` where no statement starts with it.
   */
  readonly statement: "line" | "start" | null;
  /** What the editor's completion says of the word where a statement starts, or `null` where it does not offer it. */
  readonly completion: string | null;
  /** An engine name (V30 §38) that the lexer reads as a token, and no grammar keyword. */
  readonly engine?: true;
}

/**
 * The grammar keywords of V30 §38 that this implementation reserves, and `wait`: the one table from which the lexer's
 * tokens, the recovery's statement starters, the colouring and the completion derive.
 */
export const RESERVED_WORDS = Object.freeze({
  let: { token: TokenKind.KeywordLet, statement: "line", completion: null },
  const: { token: TokenKind.KeywordConst, statement: "line", completion: null },
  function: { token: TokenKind.KeywordFunction, statement: "line", completion: null },
  return: { token: TokenKind.KeywordReturn, statement: "line", completion: null },
  if: { token: TokenKind.KeywordIf, statement: "line", completion: null },
  else: { token: TokenKind.KeywordElse, statement: null, completion: null },
  switch: { token: null, statement: "line", completion: null },
  case: { token: null, statement: null, completion: null },
  default: { token: null, statement: null, completion: null },
  repeat: { token: TokenKind.KeywordRepeat, statement: "line", completion: null },
  for: { token: TokenKind.KeywordFor, statement: "line", completion: null },
  in: { token: TokenKind.KeywordIn, statement: null, completion: null },
  while: { token: TokenKind.KeywordWhile, statement: "line", completion: null },
  break: { token: TokenKind.KeywordBreak, statement: "line", completion: null },
  continue: { token: TokenKind.KeywordContinue, statement: "line", completion: null },
  noInterrupts: { token: null, statement: null, completion: null },
  and: { token: TokenKind.KeywordAnd, statement: null, completion: null },
  or: { token: TokenKind.KeywordOr, statement: null, completion: null },
  not: { token: TokenKind.KeywordNot, statement: null, completion: null },
  set: { token: TokenKind.KeywordSet, statement: null, completion: null },
  true: { token: TokenKind.KeywordTrue, statement: null, completion: null },
  false: { token: TokenKind.KeywordFalse, statement: null, completion: null },
  null: { token: TokenKind.KeywordNull, statement: null, completion: null },
  speaker: { token: TokenKind.KeywordSpeaker, statement: "line", completion: null },
  say: {
    token: TokenKind.KeywordSay,
    statement: "line",
    completion: "Emit chat text with optional speaker, skip policy, and pacing",
  },
  as: { token: TokenKind.KeywordAs, statement: null, completion: null },
  label: { token: null, statement: "line", completion: null },
  goto: { token: null, statement: "line", completion: null },
  call: { token: null, statement: "line", completion: null },
  end: { token: null, statement: "line", completion: null },
  exit: { token: TokenKind.KeywordExit, statement: "line", completion: null },
  global: { token: null, statement: "line", completion: null },
  enum: { token: null, statement: "line", completion: null },
  tagged: { token: null, statement: null, completion: null },
  save: { token: null, statement: "line", completion: null },
  load: { token: null, statement: null, completion: null },
  delete: { token: null, statement: "line", completion: null },
  is: { token: TokenKind.KeywordIs, statement: null, completion: null },
  otherwise: { token: TokenKind.KeywordOtherwise, statement: null, completion: null },
  wait: { token: TokenKind.KeywordWait, statement: "start", completion: null, engine: true },
} as const satisfies Readonly<Record<string, ReservedWordFacts>>);

export type ReservedWord = keyof typeof RESERVED_WORDS;

// Every token kind of a word has its row above: a new keyword token needs one, or the lexer never makes it.
type UnlistedToken = Exclude<WordTokenKind, (typeof RESERVED_WORDS)[ReservedWord]["token"]>;
const everyTokenHasAWord: [UnlistedToken] extends [never] ? true : UnlistedToken = true;
void everyTokenHasAWord;

/** The tokens whose reserved word has a statement role: the only ones the parser's statement dispatch takes. */
export type StatementTokenKind = {
  [Word in ReservedWord]: (typeof RESERVED_WORDS)[Word] extends { readonly statement: null }
    ? never
    : Exclude<(typeof RESERVED_WORDS)[Word]["token"], null>;
}[ReservedWord];

/** The reserved words the lexer reads as identifiers: what the `case`, `default` and `tagged` recognizers take. */
export type ReservedIdentifier = {
  [Word in ReservedWord]: (typeof RESERVED_WORDS)[Word]["token"] extends null ? Word : never;
}[ReservedWord];

/** The grammar keywords of V30 §38 that this implementation reserves. */
export type GrammarKeyword = {
  [Word in ReservedWord]: (typeof RESERVED_WORDS)[Word] extends { readonly engine: true }
    ? never
    : Word;
}[ReservedWord];

export const TEASESCRIPT_GRAMMAR_KEYWORDS: readonly GrammarKeyword[] = Object.freeze(
  Object.entries(RESERVED_WORDS).flatMap(([word, facts]) => {
    if ("engine" in facts) return [];
    // EVIDENCE: invariant: `word` is a key of `RESERVED_WORDS`, whose row without `engine` makes it a GrammarKeyword.
    return [word as GrammarKeyword];
  }),
);

/** The words that the lexer reads as a token of their own, by spelling; every other word is an identifier. */
export const KEYWORD_TOKENS: ReadonlyMap<string, WordTokenKind> = new Map(
  Object.entries(RESERVED_WORDS).flatMap(([word, facts]) =>
    facts.token === null ? [] : [[word, facts.token] as const],
  ),
);

/** The conversions (V30 §8, §13, §35), whose contracts are in `conversions.ts`. */
export const CONVERSION_FUNCTIONS = Object.freeze([
  "toString",
  "toNumber",
  "toInteger",
  "toBoolean",
  "toDate",
  "toTime",
  "toDateTime",
  "toAbsoluteDateTime",
  "toRegex",
  "toJson",
  "fromJson",
  "toBase64",
  "fromBase64",
] as const);

export type ConversionName = (typeof CONVERSION_FUNCTIONS)[number];

/** The random functions (V30 §4), whose contracts are in `random-functions.ts`. */
export const RANDOM_FUNCTIONS = Object.freeze([
  "random",
  "chance",
  "randomInteger",
  "randomWeighted",
  "randomNormal",
  "randomBeta",
  "randomPert",
] as const);

export type RandomFunctionName = (typeof RANDOM_FUNCTIONS)[number];

/**
 * The kind of a semantic random draw: a random function's, by its name, a list's or set's (`collectionRandom` for
 * `.random()`, and `shuffle`), or another operation's.
 */
export type SemanticRandomDrawKind =
  | RandomFunctionName
  | ListDrawKind
  | "interpolation"
  | "tagQuery"
  | "glob"
  | "timerRepeat"
  | "duration";

/** Every `SemanticRandomDrawKind`: the random functions' draws, and the draws of other operations. */
export const RANDOM_DRAW_KINDS: readonly SemanticRandomDrawKind[] = Object.freeze([
  ...RANDOM_FUNCTIONS,
  "collectionRandom",
  "interpolation",
  "shuffle",
  "tagQuery",
  "glob",
  "timerRepeat",
  "duration",
]);

/** The functions of numbers and angles (V30 §13), whose contracts are in `numeric-functions.ts`. */
export const NUMERIC_FUNCTIONS = Object.freeze([
  "round",
  "floor",
  "ceil",
  "abs",
  "sign",
  "sqrt",
  "pow",
  "mod",
  "clamp",
  "exp",
  "ln",
  "log10",
  "sin",
  "cos",
  "tan",
  "asin",
  "acos",
  "atan",
  "atan2",
  "toDeg",
  "toRad",
] as const);

export type NumericFunctionName = (typeof NUMERIC_FUNCTIONS)[number];

/** The clock reads (V30 §35), whose contracts are in `temporal-builtins.ts`. */
export const CLOCK_FUNCTIONS = Object.freeze([
  "getDate",
  "getTime",
  "getDateTime",
  "getAbsoluteDateTime",
] as const);

export type ClockFunctionName = (typeof CLOCK_FUNCTIONS)[number];

/** The list functions (V30 §16), with `min` and `max` (V30 §13), whose contracts are in `list-function-rules.ts`. */
export const LIST_FUNCTIONS = Object.freeze([
  "sum",
  "average",
  "median",
  "percentile",
  "stddev",
  "min",
  "max",
  "linearRegression",
  "predict",
] as const);

export type ListFunctionName = (typeof LIST_FUNCTIONS)[number];

const TEASESCRIPT_PROTECTED_ENGINE_NAMES = Object.freeze([
  "player",
  ...RANDOM_FUNCTIONS,
  ...NUMERIC_FUNCTIONS,
  ...LIST_FUNCTIONS,
  "pi",
  "debugMode",
  ...CONVERSION_FUNCTIONS,
  "fileFromBase64",
  "fileToBase64",
  "hashText",
  "hashFile",
  "encryptText",
  "encryptFile",
  "decryptText",
  "decryptFile",
  ...CLOCK_FUNCTIONS,
  // The earlier names stay reserved, so their calls are compile errors that name the fix (ADR 0026).
  "toTimestamp",
  "getTimestamp",
  "schedule",
  "cancelSchedule",
  "askText",
  "askNumber",
  "askChoice",
  // The earlier name of `askChoice` stays reserved, so its use is a compile error that names the fix (#830).
  "choose",
  "showButton",
  "takePhoto",
  "askImage",
  "askTyping",
  "askFile",
  "askFiles",
  "askFolder",
  "askVideo",
  "askAudio",
  "chooseFile",
  "chooseFolder",
  "showPopup",
  "exportText",
  "importText",
  "notify",
  "askInteger",
  "askBooleans",
  "askForm",
  "askDate",
  "askTime",
  "askDateTime",
  "askPassword",
  "wait",
  "timer",
  "showPermanentButton",
  // The earlier way to remove a permanent button stays reserved, so its call is a compile error that names
  // `button.remove()` (#836).
  "removePermanentButton",
  "playAudio",
  "playVideo",
  "stopAudio",
  "showBackgroundColor",
  "showBackgroundImage",
  "showOverlayImage",
  "showOverlayVideo",
  "showImage",
  "moveOverlay",
  "animateOverlay",
  "hideOverlay",
  "hideImage",
  "showCamera",
  "hideCamera",
  "showBlur",
  "hideBlur",
  "drawRectangle",
  "drawEllipse",
  "drawLine",
  "drawText",
  "removeDrawing",
  "playerProfile",
  "askProfileChange",
  "publishToPlayers",
  "loadFromPlayers",
  "countPlayers",
  "claimFromPlayers",
  "removeFromPlayers",
  "getTeaseMetadata",
  "getPlayerHistory",
  "findImages",
  "findScripts",
] as const);

/**
 * The protected type names (V30 §38): the name of every kind that an annotation writes (`VALUE_KINDS`) that is no grammar
 * keyword or engine name, as `null`, `set`, `speaker`, and `timer` are. The earlier name `timestamp` stays reserved, so
 * its use is a compile error that names the fix (ADR 0026).
 */
export const TEASESCRIPT_PROTECTED_TYPE_NAMES: readonly string[] = Object.freeze([
  ...VALUE_KIND_NAMES.filter(
    (kind) =>
      VALUE_KINDS[kind].written &&
      !TEASESCRIPT_GRAMMAR_KEYWORDS.some((keyword) => keyword === kind) &&
      !TEASESCRIPT_PROTECTED_ENGINE_NAMES.some((name) => name === kind),
  ),
  "timestamp",
]);

/**
 * The protected values whose read the collector types from this table by name, each with its kind (V30 §38):
 * `debugMode`, the session's Debug state, which only the host changes. (`pi` is a number literal, `player` a speaker.)
 */
export const BUILT_IN_VALUES: ReadonlyMap<string, ValueKind> = new Map([["debugMode", "boolean"]]);

export const CORE_RUNTIME_BUILTINS = Object.freeze([
  ...RANDOM_FUNCTIONS,
  ...CONVERSION_FUNCTIONS,
  ...NUMERIC_FUNCTIONS,
  ...LIST_FUNCTIONS,
  "fileFromBase64",
  "fileToBase64",
  "hashText",
  "hashFile",
  "encryptText",
  "encryptFile",
  "decryptText",
  "decryptFile",
  ...CLOCK_FUNCTIONS,
  "script",
] as const);

/**
 * The earlier names of core built-ins, whose calls are compile errors that name the fix (ADR 0026, and
 * `askAccountChange` by the owner's decision of 2026-10-23).
 */
export const RENAMED_BUILTINS: ReadonlyMap<string, string> = new Map([
  ["getTimestamp", "getAbsoluteDateTime"],
  ["toTimestamp", "toAbsoluteDateTime"],
  ["askAccountChange", "askProfileChange"],
]);

/** What other languages call `null`, as a value and after `is`. */
const NULL_WORDS = ["None", "nil", "undefined"] as const;

/**
 * The names of a type in earlier versions and other languages, which are compile errors that name ours (ADR 0026, V30
 * §39). Only `timestamp` is protected: a variable may take each other one.
 */
export const RENAMED_TYPES: ReadonlyMap<string, TypeName> = new Map([
  ["timestamp", "absoluteDateTime"],
  ["timeOfDay", "time"],
  ["str", "string"],
  ["text", "string"],
  ["int", "integer"],
  ["bool", "boolean"],
  ["array", "list"],
  ...NULL_WORDS.map((word) => [word, "null"] as const),
]);

/**
 * The earlier names of engine values, whose reads are compile errors that name the fix while no declaration takes the
 * name (owner decision, 2026-10-23).
 */
export const RENAMED_VALUES: ReadonlyMap<string, string> = new Map([["account", "playerProfile"]]);

/** The earlier names of methods, whose calls are compile errors that name the fix on any value (ADR 0026). */
export const RENAMED_METHODS: ReadonlyMap<string, string> = new Map([
  ["toTimestamp", "toAbsoluteDateTime"],
]);

/** Whether `character` can start a name. */
export function isIdentifierStart(character: string): boolean {
  return (
    (character >= "A" && character <= "Z") ||
    (character >= "a" && character <= "z") ||
    character === "_"
  );
}

/** Whether `character` can stand in a name, which a neighbouring one joins. */
export function isIdentifierPart(character: string): boolean {
  return isIdentifierStart(character) || (character >= "0" && character <= "9");
}

/** The code of a form of another language (`FOREIGN_FORMS`), which the lexer, the parser, and the name pass report. */
export const FOREIGN_FORM_CODE = "TSP037";

/**
 * A form of another language that TeaseScript writes another way, which a compile error names. Each pass reports one
 * only where the source fails without it, so that no script that compiles reads differently.
 */
export interface ForeignForm {
  readonly message: string;
  /** For a word that starts a statement, as `var` in `var count = 1`, the word that the parser reads in its place. */
  readonly statement?: "let" | "say" | "else if";
  /**
   * Whether the name pass reports the form where no declaration takes the name, as `None` or `print(...)`, or only where
   * it is called, as `range(5)`.
   */
  readonly name?: true | "call";
}

/**
 * The one rule for the code in a message about a form of another language (owner, #1268): the message shows code to
 * write only where it compiles when pasted in place of the form, in every spelling. A string `writes` replaces
 * `written` where it stands: shown as it is where each end is a word for a word or a symbol for a symbol, so that it
 * joins its neighbours as `written` did, as `'==' instead of '==='`, and otherwise with a space on each side, as `'and'`
 * for the `&&` of `a&&b`. Anything else is said in `words`, the whole sentence before the example.
 */
function foreignForm(
  written: string,
  writes: string | { readonly words: string },
  example: string | null,
  reads: Omit<ForeignForm, "message"> = {},
): readonly [string, ForeignForm] {
  let sentence: string;
  if (typeof writes !== "string") sentence = writes.words;
  else {
    const joinsLike = (end: number) =>
      isIdentifierPart(written.at(end)!) === isIdentifierPart(writes.at(end)!);
    sentence =
      joinsLike(0) && joinsLike(-1)
        ? `TeaseScript writes '${writes}' instead of '${written}'`
        : `TeaseScript writes '${writes}' with a space on each side instead of '${written}'`;
  }
  return [written, { message: example === null ? sentence : `${sentence}: ${example}`, ...reads }];
}

/**
 * The forms of other languages that TeaseScript writes another way, by how they are written. The parser reads a symbol
 * as its word and goes on (V30 §39), and a statement word as the TeaseScript word. The lexer reads `~=` as `!=`, a `#`
 * comment as a comment, and text in backticks as text.
 */
export const FOREIGN_FORMS: ReadonlyMap<string, ForeignForm> = new Map([
  ...["&&", "&"].map((symbol) => foreignForm(symbol, "and", 'if a and b { say "both" }')),
  ...["||", "|"].map((symbol) => foreignForm(symbol, "or", 'if a or b { say "one or both" }')),
  foreignForm("!", "not", 'if not a { say "not a" }'),
  // A `!` right after an operator that `not` cannot follow, as in `a == !b`, where `not` in its place fails too.
  foreignForm(
    "! after an operator",
    {
      words:
        "TeaseScript uses 'not' instead of '!', but 'not' cannot follow the operator before the '!' directly.",
    },
    null,
  ),
  foreignForm("??", "otherwise", 'say nickname otherwise "pet"'),
  foreignForm("===", "==", 'if a == b { say "same" }'),
  foreignForm("!==", "!=", 'if a != b { say "different" }'),
  foreignForm("~=", "!=", 'if a != b { say "different" }'),
  // An assignment stands on its own line, not inside a value, as in `let value = count++`.
  foreignForm(
    "++",
    { words: "TeaseScript writes '+= 1' on a line of its own instead of '++'" },
    "count += 1",
  ),
  foreignForm(
    "--",
    { words: "TeaseScript writes '-= 1' on a line of its own instead of '--'" },
    "count -= 1",
  ),
  foreignForm(
    ";",
    { words: "TeaseScript ends a statement with a line break instead of ';'." },
    null,
  ),
  foreignForm("#", "//", "// a comment"),
  foreignForm(
    "`",
    {
      words:
        "TeaseScript writes text between double quotes instead of backticks, and a backslash before each double " +
        "quote in the text",
    },
    'say "She said \\"Hi ${name}\\""',
  ),
  foreignForm(
    "for (...)",
    { words: "TeaseScript writes a loop with 'in' instead of 'for (...)'" },
    'for i in 0..3 { say "${i}" }',
  ),
  foreignForm(
    "range",
    { words: "TeaseScript writes a range with '..' instead of 'range(...)'" },
    'for i in 0..5 { say "${i}" }',
    { name: "call" },
  ),
  foreignForm("var", { words: "TeaseScript writes 'let' instead of 'var'." }, null, {
    statement: "let",
  }),
  ...["elif", "elsif", "elseif"].map((word) =>
    foreignForm(word, "else if", 'if a { say "a" } else if b { say "b" }', {
      statement: "else if",
    }),
  ),
  // A `say` shows one value, so `say` in place of the `print` of `print()` or `print(a, b)` fails. Only a call, as
  // `let f = print` cannot read `say`.
  foreignForm(
    "print",
    { words: "TeaseScript writes 'say' with one value instead of 'print'" },
    'say "Hello"',
    { statement: "say", name: "call" },
  ),
  // Without an example: an assignment to show the word in would take the place of a name with its lasting ID.
  ...[
    ...NULL_WORDS.map((word) => [word, "null"] as const),
    ["True", "true"] as const,
    ["False", "false"] as const,
  ].map(([word, own]) =>
    foreignForm(word, { words: `TeaseScript writes '${own}' instead of '${word}'.` }, null, {
      name: true,
    }),
  ),
]);

/** The invisible characters that a creator most often pastes along, by the name that a message gives them. */
const INVISIBLE_CHARACTER_NAMES: ReadonlyMap<string, string> = new Map([
  ["\r", "carriage return"],
  ["\u00a0", "no-break space"],
  ["\u00ad", "soft hyphen"],
  ["\u200b", "zero-width space"],
  ["\u2028", "line separator"],
  ["\u2029", "paragraph separator"],
  ["\u202f", "narrow no-break space"],
  ["\ufeff", "byte order mark"],
]);

/**
 * What an error says about `character` where it cannot be seen: its name, and what the creator may write instead. Only
 * the creator knows whether something belongs there: `not`, U+200B, `ice` can mean `not ice` and `notice`. `undefined`
 * for a character that shows, and for a space, a tab, and a newline.
 */
export function invisibleCharacter(character: string): string | undefined {
  if (/[ \t\n]/u.test(character)) return undefined;
  const code = `U+${character.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}`;
  const name = INVISIBLE_CHARACTER_NAMES.get(character);
  if (/\p{Zs}/u.test(character))
    return `The space here is a ${name ?? "special space"} (${code}), not a normal space. Delete it, and type a normal space if one belongs there.`;
  if (/[\r\v\f\u0085\u2028\u2029]/u.test(character))
    return `The line break here is a ${name ?? "special line break"} (${code}), not a normal line break. Delete it, and press Enter if a new line belongs there.`;
  if (/[\p{Cc}\p{Default_Ignorable_Code_Point}]/u.test(character))
    return `An invisible character stands here, a ${name ?? "special character"} (${code}). Delete it, and type a normal space if one belongs there.`;
  return undefined;
}

/** Temporary direct-call bridge for implemented Platform Standard Library helpers. */
export const PLATFORM_STANDARD_LIBRARY_PRELUDE = Object.freeze(["escapeMarkup"] as const);

export const TEASESCRIPT_PROTECTED_NAMES = Object.freeze([
  ...TEASESCRIPT_GRAMMAR_KEYWORDS,
  ...TEASESCRIPT_PROTECTED_TYPE_NAMES,
  ...TEASESCRIPT_PROTECTED_ENGINE_NAMES,
  ...PLATFORM_STANDARD_LIBRARY_PRELUDE,
] as const);

/** The code of a declaration that takes a protected name. */
export const PROTECTED_NAME_CODE = "TSV001";

/**
 * Why a declaration may not take a protected name, with the fix (TSV001): another name, such as `waitLabel` for a label
 * and `waitValue` for any other declaration; a speaker `player` needs none.
 */
export function protectedNameMessage(
  name: string,
  declaration: "label" | "speaker" | "other",
): string {
  if (declaration === "speaker" && name === "player")
    return "'player' is the built-in speaker for the person playing, so it needs no declaration. Assign its fields instead, as in 'player.color = ...'.";
  return declaration === "label"
    ? `Label '${name}' conflicts with a protected TeaseScript name. Choose another name, such as '${name}Label'.`
    : `Declaration '${name}' conflicts with a protected TeaseScript name. Choose another name, such as '${name}Value'.`;
}

/** How the parser reads a word of `COMMANDS`. */
export interface CommandFacts {
  /**
   * Whether a statement starts with the word. A `line` statement starts wherever a line starts with it, so a value
   * broken over lines never goes on with it (see the parser's `#atStatementStart`); a line may go on with the value form
   * of a `start` word, as after `key:`.
   */
  readonly statement?: "line" | "start";
  /** Whether the word gives a value where an expression starts. */
  readonly value?: true;
  /**
   * The compact interactions, written `command [as speaker] [mode] question or label, name: option`: `button` for
   * `showButton`, and for an ask the kind of answer it waits for.
   */
  readonly interaction?: InteractionExpression["interactionKind"] | "button";
  /** The current name of an earlier one, which the parser reads as that one and reports with the fix. */
  readonly renamed?: string;
  /** The words that may stand between a play command and its file, as in `playAudio async repeat "a.mp3"`. */
  readonly fileModifiers?: readonly string[];
  /**
   * Where a `(` after the word starts its call form: `adjacent` only right after it, as in `timer(duration: 10 s)`, so
   * `timer (5..10) s` has a value in parentheses, and `any` also after a space, as in `showPopup ("Done")`.
   */
  readonly callForm?: "adjacent" | "any";
}

/** Each ask's name as a script writes it; `boolean` is an `askChoice` with the default yes/no buttons (V30 §20). */
export const ASK_NAMES = {
  text: "askText",
  number: "askNumber",
  integer: "askInteger",
  date: "askDate",
  time: "askTime",
  datetime: "askDateTime",
  password: "askPassword",
  boolean: "askChoice",
  choice: "askChoice",
  form: "askForm",
  booleans: "askBooleans",
} as const satisfies Readonly<Record<InteractionExpression["interactionKind"], string>>;

/**
 * Every word that the parser reads by its name as a statement or a value: the grammar keywords that the lexer reads as
 * identifiers, the commands of the engine (V30 §9), and the asks. The lexer's `KEYWORD_TOKENS`, such as `say` and
 * `wait`, are read by their kind; a call, such as `takePhoto()`, `askImage(...)`, or `round(x)`, the constant `pi`, and
 * a `dict { ... }` literal are read as values of their own form.
 */
export const COMMANDS = Object.freeze({
  save: { statement: RESERVED_WORDS.save.statement },
  delete: { statement: RESERVED_WORDS.delete.statement },
  switch: { statement: RESERVED_WORDS.switch.statement },
  label: { statement: RESERVED_WORDS.label.statement },
  goto: { statement: RESERVED_WORDS.goto.statement },
  call: { statement: RESERVED_WORDS.call.statement },
  end: { statement: RESERVED_WORDS.end.statement },
  global: { statement: RESERVED_WORDS.global.statement },
  enum: { statement: RESERVED_WORDS.enum.statement },
  load: { value: true, callForm: "any" },
  showButton: { statement: "line", value: true, interaction: "button" },
  showPopup: { statement: "line", value: true, callForm: "any" },
  showImage: { statement: "line" },
  hideImage: { statement: "line" },
  hideCamera: { statement: "line" },
  exportText: { statement: "line", callForm: "any" },
  importText: { value: true, callForm: "any" },
  stopAudio: { statement: "line" },
  timer: { statement: "start", value: true, callForm: "adjacent" },
  showCamera: { statement: "start", value: true },
  showPermanentButton: { statement: "start", value: true },
  playAudio: {
    statement: "start",
    value: true,
    fileModifiers: ["async", "repeat"],
    callForm: "adjacent",
  },
  playVideo: {
    statement: "start",
    value: true,
    fileModifiers: ["async", "repeat"],
    callForm: "adjacent",
  },
  [ASK_NAMES.text]: { value: true, interaction: "text" },
  [ASK_NAMES.number]: { value: true, interaction: "number" },
  [ASK_NAMES.integer]: { value: true, interaction: "integer" },
  [ASK_NAMES.date]: { value: true, interaction: "date" },
  [ASK_NAMES.time]: { value: true, interaction: "time" },
  [ASK_NAMES.datetime]: { value: true, interaction: "datetime" },
  [ASK_NAMES.password]: { value: true, interaction: "password" },
  [ASK_NAMES.form]: { value: true, interaction: "form" },
  [ASK_NAMES.booleans]: { value: true, interaction: "booleans" },
  [ASK_NAMES.choice]: { value: true, interaction: "choice" },
  // #830
  choose: { value: true, interaction: "choice", renamed: ASK_NAMES.choice },
} as const satisfies Readonly<Record<string, CommandFacts>>);

export type CommandName = keyof typeof COMMANDS;
type CommandsWith<Facts> = {
  [Name in CommandName]: (typeof COMMANDS)[Name] extends Facts ? Name : never;
}[CommandName];
/** The words that start a statement. */
export type StatementCommand = CommandsWith<{ readonly statement: string }>;
/** The words that give a value. */
export type ValueCommand = CommandsWith<{ readonly value: true }>;
/** The asks, also an earlier name of one. */
export type AskCommand = CommandsWith<{
  readonly interaction: InteractionExpression["interactionKind"];
}>;

/** The earlier names, which the parser reads as their current ones. */
export type RenamedCommand = CommandsWith<{ readonly renamed: string }>;

/** The statement role `COMMANDS` gives a word, `null` where it gives none. */
type CommandRole<Word> = Word extends CommandName
  ? (typeof COMMANDS)[Word] extends { readonly statement: infer Role }
    ? Role
    : null
  : null;
// A reserved identifier starts a statement as its row says: the parser's `COMMANDS` gives it that role and no other.
type MisreadIdentifier = {
  [Word in ReservedWord]: (typeof RESERVED_WORDS)[Word] extends {
    readonly token: null;
    readonly statement: infer Role;
  }
    ? [Role] extends [CommandRole<Word>]
      ? [CommandRole<Word>] extends [Role]
        ? never
        : Word
      : Word
    : never;
}[ReservedWord];
const everyIdentifierReadAsItsRow: [MisreadIdentifier] extends [never] ? true : MisreadIdentifier =
  true;
void everyIdentifierReadAsItsRow;

/** Whether the parser reads `word` by its name (see `COMMANDS`). */
export function isCommand(word: string): word is CommandName {
  return Object.hasOwn(COMMANDS, word);
}

/** Whether `word` is an ask (see `COMMANDS`). */
export function isAsk(word: string): word is AskCommand {
  const interaction = commandFacts(word)?.interaction;
  return interaction !== undefined && interaction !== "button";
}

/** How the parser reads `word`, or `undefined` for a word it does not read by name (see `COMMANDS`). */
export function commandFacts(word: string): CommandFacts | undefined {
  return isCommand(word) ? COMMANDS[word] : undefined;
}

/** Every word that starts a statement, as `RESERVED_WORDS` or `COMMANDS` says. */
export const STATEMENT_WORDS: ReadonlySet<string> = new Set([
  ...Object.entries(RESERVED_WORDS).flatMap(([word, { statement }]) =>
    statement === null ? [] : [word],
  ),
  ...Object.keys(COMMANDS).filter((word) => commandFacts(word)?.statement !== undefined),
]);

/** Whether `next`, the token after the word `command`, starts the word's call form (see `CommandFacts.callForm`). */
export function startsCallForm(command: Token, next: Token | undefined): boolean {
  const form = commandFacts(command.lexeme)?.callForm;
  return (
    next?.kind === TokenKind.LeftParenthesis &&
    (form === "any" || (form === "adjacent" && next.span.start.offset === command.span.end.offset))
  );
}

/** The exact units of a duration, from milliseconds to weeks (ADR 0026). */
export const DURATION_UNITS = Object.freeze(["ms", "s", "min", "h", "d", "w"] as const);
/** The units after `calendar`: calendar days and weeks, months, and years (ADR 0026). */
export const CALENDAR_DURATION_UNITS = Object.freeze(["d", "w", "mo", "y"] as const);
/** The units of an angle: degrees and radians. */
export const ANGLE_UNITS = Object.freeze(["deg", "rad"] as const);

/** Each name of an exact unit, short or long, and the unit it names. */
export const DURATION_UNIT_NAMES: ReadonlyMap<string, (typeof DURATION_UNITS)[number]> = new Map([
  ["ms", "ms"],
  ["millisecond", "ms"],
  ["milliseconds", "ms"],
  ["s", "s"],
  ["second", "s"],
  ["seconds", "s"],
  ["min", "min"],
  ["minute", "min"],
  ["minutes", "min"],
  ["h", "h"],
  ["hour", "h"],
  ["hours", "h"],
  ["d", "d"],
  ["day", "d"],
  ["days", "d"],
  ["w", "w"],
  ["week", "w"],
  ["weeks", "w"],
]);

/**
 * Words taken for a unit of time that are none, each with the exact unit meant: `m`, which could mean minutes or months
 * (V30 §35), and common short forms.
 */
const MISTAKEN_DURATION_UNIT_NAMES: ReadonlyMap<string, (typeof DURATION_UNITS)[number]> = new Map([
  ["m", "min"],
  ["msec", "ms"],
  ["msecs", "ms"],
  ["sec", "s"],
  ["secs", "s"],
  ["mins", "min"],
  ["hr", "h"],
  ["hrs", "h"],
]);

/**
 * The exact unit meant by `word` after an amount where `word` is no unit: one of `MISTAKEN_DURATION_UNIT_NAMES`, or an
 * exact unit or such a word with capitals, as `S` or `Min`, or `undefined`.
 */
export function mistakenDurationUnit(word: string): (typeof DURATION_UNITS)[number] | undefined {
  return (
    MISTAKEN_DURATION_UNIT_NAMES.get(word) ??
    capitalizedUnit(word, DURATION_UNIT_NAMES) ??
    capitalizedUnit(word, MISTAKEN_DURATION_UNIT_NAMES)
  );
}

/** The unit of `names` that `word` names with capitals, as `S` or `Months`, which no unit is written with. */
export function capitalizedUnit<Unit>(
  word: string,
  names: ReadonlyMap<string, Unit>,
): Unit | undefined {
  const lower = word.toLowerCase();
  return lower === word ? undefined : names.get(lower);
}

/** Each name of a unit after `calendar`, short or long, and the unit it names. */
export const CALENDAR_DURATION_UNIT_NAMES: ReadonlyMap<
  string,
  (typeof CALENDAR_DURATION_UNITS)[number]
> = new Map([
  ["d", "d"],
  ["day", "d"],
  ["days", "d"],
  ["w", "w"],
  ["week", "w"],
  ["weeks", "w"],
  ["mo", "mo"],
  ["month", "mo"],
  ["months", "mo"],
  ["y", "y"],
  ["year", "y"],
  ["years", "y"],
]);

/** Each name of an angle unit, short or long, and the unit it names. */
export const ANGLE_UNIT_NAMES: ReadonlyMap<string, (typeof ANGLE_UNITS)[number]> = new Map([
  ["deg", "deg"],
  ["degree", "deg"],
  ["degrees", "deg"],
  ["rad", "rad"],
  ["radian", "rad"],
  ["radians", "rad"],
]);
