import type { ANGLE_UNITS, CALENDAR_DURATION_UNITS, DURATION_UNITS } from "./language-facts.js";
import type { SourceSpan } from "./source.js";
import type { WrittenLastingId } from "./token.js";
import type { ScalarKind, WrittenKind } from "./values/value-kinds.js";

export interface Program {
  readonly kind: "program";
  readonly statements: readonly Statement[];
  /**
   * What its text has behind a word and a `~`, right or not and in the header too, but for the header's tags, in the
   * order of the text. Empty in a program that no text was parsed for.
   */
  readonly lastingIds: readonly WrittenLastingId[];
  /** The enums of the file, absent where it has none. They run nothing and hold in the whole file, so no `Statement`. */
  readonly enums?: readonly EnumDeclaration[];
  readonly span: SourceSpan;
}

export interface EnumDeclaration {
  readonly kind: "enumDeclaration";
  readonly name: Identifier;
  readonly entries: readonly EnumEntry[];
  readonly span: SourceSpan;
}

export interface EnumEntry {
  readonly kind: "enumEntry";
  readonly name: Identifier;
  readonly data: ObjectLiteral | null;
  readonly span: SourceSpan;
}

/** The enum that a node stands for, where no script wrote the node so (`bindEnums`, `src/semantic/enum-data.ts`). */
export interface EnumUse {
  readonly name: string;
  /** Whether an entry of it has data. */
  readonly hasData: boolean;
  /** The method that made a copy of that data where the node stands (`toObject`): a new value, which no variable holds. */
  readonly method?: string;
}

export type Statement =
  | SpeakerDeclaration
  | SpeakerSetterStatement
  | SayStatement
  | ShowButtonStatement
  | WaitStatement
  | TimerStatement
  | ShowImageStatement
  | HideImageStatement
  | ShowCameraStatement
  | HideCameraStatement
  | ShowPopupStatement
  | ExportTextStatement
  | ShowPermanentButtonStatement
  | PlayMediaStatement
  | StopAudioStatement
  | SaveStatement
  | DeleteStatement
  | ExitStatement
  | EndStatement
  | LabelStatement
  | GotoStatement
  | CallFileStatement
  | LetStatement
  | GlobalStatement
  | AssignmentStatement
  | IfStatement
  | SwitchStatement
  | RepeatStatement
  | ForStatement
  | WhileStatement
  | BreakStatement
  | ContinueStatement
  | FunctionDeclaration
  | ReturnStatement
  | ExpressionStatement;

export interface Block {
  readonly kind: "block";
  readonly statements: readonly Statement[];
  readonly span: SourceSpan;
}

export interface SpeakerDeclaration {
  readonly kind: "speakerDeclaration";
  readonly name: DeclaredName;
  readonly properties: readonly SpeakerProperty[];
  readonly span: SourceSpan;
}

export interface SpeakerProperty {
  readonly kind: "speakerProperty";
  readonly name: Identifier;
  readonly value: Expression;
  readonly span: SourceSpan;
}

export interface SpeakerSetterStatement {
  readonly kind: "speakerSetterStatement";
  readonly speaker: Identifier;
  readonly span: SourceSpan;
}

/**
 * Shared data of `say [as speaker] [bubble(options) | prose(options)] [skippable | unskippable] text [, pacing]`, also
 * in its bounded form, whose parentheses hold the text and pacing.
 */
export interface SayParts {
  readonly presentation: ObjectLiteral | null;
  readonly speaker: Identifier | null;
  readonly skipPolicy: "skippable" | "unskippable" | null;
  /** The skip word, when there is one. */
  readonly skipPolicySpan: SourceSpan | null;
  readonly value: Expression;
  readonly pacing: Expression | "instant" | null;
  /** The word `instant`, when it is the pacing. */
  readonly instantSpan: SourceSpan | null;
  readonly span: SourceSpan;
}

/** A message whose handle is not used. */
export interface SayStatement extends SayParts {
  readonly kind: "sayStatement";
}

/** A message used as a value; it evaluates to the `messageHandle` of the message once it is shown. */
export interface SayExpression extends SayParts {
  readonly kind: "sayExpression";
}

/**
 * Shared data of `showButton [as speaker] label [, background: colour] [, timeout: duration]`. The options may appear
 * in either order and evaluate in source order.
 */
export interface ShowButtonParts {
  readonly commandSpan: SourceSpan;
  readonly asSpan: SourceSpan | null;
  readonly speaker: Identifier | null;
  readonly label: Expression;
  readonly background: Expression | null;
  /** The duration after which the button disappears. */
  readonly timeout: Expression | null;
  readonly span: SourceSpan;
}

/** A button whose elapsed-time result is ignored. */
export interface ShowButtonStatement extends ShowButtonParts {
  readonly kind: "showButtonStatement";
}

/** A button used as a value; it evaluates to the elapsed waiting time as a `duration`. */
export interface ShowButtonExpression extends ShowButtonParts {
  readonly kind: "showButtonExpression";
}

/** A compiler-owned blocking delay. A missing unit means seconds. */
export interface WaitStatement {
  readonly kind: "waitStatement";
  readonly duration: Expression;
  /** The unit after the duration, kept apart because a wait, like a timer, may take a range with a unit. */
  readonly unit: DurationUnit | null;
  /** The length as written, with its unit, such as `(1..3) min`. */
  readonly lengthSpan: SourceSpan;
  readonly span: SourceSpan;
}

export type TimerDisplay = "visible" | "mystery" | "hidden";

/**
 * Shared data of the short form `timer [async] [display] <duration> [unit] ["label"] [{ ... }]` and the named form
 * `timer(duration:, async:, display:, label:, repeat:, persist:, priorityInterrupt:) [{ ... }]`.
 */
export interface TimerParts {
  readonly form: "short" | "named";
  readonly async: boolean;
  /** A short-form modifier is a static display; the named form may use any expression. */
  readonly display: TimerDisplay | Expression | null;
  readonly duration: Expression;
  readonly unit: DurationUnit | null;
  /** The length as written, with its unit, such as `(1..3) min`. */
  readonly lengthSpan: SourceSpan;
  readonly label: Expression | null;
  readonly repeat: boolean;
  readonly persist: boolean;
  /** Whether its block is of the higher level (`CompiledFunctionDefinition.higherLevel`). */
  readonly priorityInterrupt: boolean;
  readonly handler: Block | null;
  readonly commandSpan: SourceSpan;
  readonly span: SourceSpan;
}

/** A blocking timer, or an asynchronous timer whose handle is ignored. */
export interface TimerStatement extends TimerParts {
  readonly kind: "timerStatement";
}

/** An asynchronous timer used as a value; it evaluates to its handle. */
export interface TimerExpression extends TimerParts {
  readonly kind: "timerExpression";
}

/** `showImage <file>`: sets the persistent Stage image; a `null` value clears it with a developer warning. */
export interface ShowImageStatement {
  readonly kind: "showImageStatement";
  readonly image: Expression;
  readonly span: SourceSpan;
}

/** `hideImage`: clears the persistent Stage image. */
export interface HideImageStatement {
  readonly kind: "hideImageStatement";
  readonly span: SourceSpan;
}

/** Where a camera view is shown: the Playroom's floating window, or over the Stage image, which stays underneath. */
export type CameraPlacement = "window" | "stage";

/** `showCamera [stage]` whose camera view handle is ignored. */
export interface ShowCameraStatement {
  readonly kind: "showCameraStatement";
  readonly placement: CameraPlacement;
  readonly span: SourceSpan;
}

/** `showCamera [stage]` used as a value; it evaluates to the camera view's handle. */
export interface ShowCameraExpression {
  readonly kind: "showCameraExpression";
  readonly placement: CameraPlacement;
  readonly span: SourceSpan;
}

/** `hideCamera`: hides every camera view. */
export interface HideCameraStatement {
  readonly kind: "hideCameraStatement";
  readonly span: SourceSpan;
}

/**
 * Shared data of `showPopup <message>`, or the call `showPopup(message: ..., buttonText: ...)` (V30 §31), whose message
 * may also be written without its name, first. The command form is one positional argument. It waits until the player
 * closes the popup.
 */
export interface ShowPopupParts {
  readonly arguments: readonly CallArgument[];
  readonly span: SourceSpan;
}

/** A popup whose elapsed-time result is ignored. */
export interface ShowPopupStatement extends ShowPopupParts {
  readonly kind: "showPopupStatement";
}

/** A popup used as a value; like `showButton`, it evaluates to the elapsed waiting time as a `duration`. */
export interface ShowPopupExpression extends ShowPopupParts {
  readonly kind: "showPopupExpression";
}

/**
 * `exportText(<text>, title: ..., fileName: ...)` (V30 §31): shows the text for the player to copy or download, and
 * waits until the player closes it; it gives no value.
 */
export interface ExportTextStatement {
  readonly kind: "exportTextStatement";
  readonly arguments: readonly CallArgument[];
  readonly span: SourceSpan;
}

/**
 * `importText(title: ...)` (V30 §31): opens a dialog with an editable field for the player to paste, load or type text
 * into; it gives the imported text, or `null` when the player cancels (`string?`).
 */
export interface ImportTextExpression {
  readonly kind: "importTextExpression";
  readonly arguments: readonly CallArgument[];
  readonly span: SourceSpan;
}

/**
 * Shared data of `showPermanentButton <text>[, background: colour][, persist: true][, priorityInterrupt: true] { ... }`.
 * The block is the click action; `persist: true` keeps the button when the file entry that showed it is left.
 */
export interface ShowPermanentButtonParts {
  readonly text: Expression;
  readonly background: Expression | null;
  readonly persist: boolean;
  /** Whether its block is of the higher level (`CompiledFunctionDefinition.higherLevel`). */
  readonly priorityInterrupt: boolean;
  readonly handler: Block;
  readonly commandSpan: SourceSpan;
  readonly span: SourceSpan;
}

/** A permanent button whose identifier is ignored. */
export interface ShowPermanentButtonStatement extends ShowPermanentButtonParts {
  readonly kind: "showPermanentButtonStatement";
}

/** A permanent button used as a value; it evaluates to the button's identifier. */
export interface ShowPermanentButtonExpression extends ShowPermanentButtonParts {
  readonly kind: "showPermanentButtonExpression";
}

export type MediaKind = "audio" | "video";

/**
 * The compact `repeat` modifier (`indefinite`), a named `repeat: <value>` (`true`, `false`, or a duration budget), or a
 * named `repeat: <count> times`.
 */
export type MediaRepeat =
  | { readonly kind: "indefinite"; readonly span: SourceSpan }
  | { readonly kind: "value"; readonly value: Expression; readonly span: SourceSpan }
  | { readonly kind: "times"; readonly count: Expression; readonly span: SourceSpan };

/** One structured timeline cue: `at <position> { ... }`, `beforeEnd <offset> { ... }`, or `finish { ... }`. */
export interface MediaCue {
  readonly kind: "at" | "beforeEnd" | "finish";
  /** The cue point; `null` for `finish`. */
  readonly offset: Expression | null;
  readonly body: Block;
  readonly keywordSpan: SourceSpan;
  readonly span: SourceSpan;
}

/**
 * A block after a play command. Ordinary statements form a compact block that runs at the end of every pass, like
 * `beforeEnd 0 s`; a block of cue declarations lists structured cues.
 */
export type MediaHandlers =
  | { readonly kind: "compact"; readonly body: Block }
  | { readonly kind: "cues"; readonly cues: readonly MediaCue[]; readonly span: SourceSpan };

/**
 * Shared data of the short form `playAudio|playVideo [async] [repeat] <file> [{ ... }]` and the named form
 * `playAudio|playVideo(file:, async:, repeat:, startAt:, endAt:, volume:, priorityInterrupt:) [{ ... }]`.
 */
export interface MediaParts {
  readonly media: MediaKind;
  readonly form: "short" | "named";
  readonly async: boolean;
  readonly file: Expression;
  readonly repeat: MediaRepeat | null;
  readonly startAt: Expression | null;
  readonly endAt: Expression | null;
  readonly volume: Expression | null;
  /** Whether its blocks are of the higher level (`CompiledFunctionDefinition.higherLevel`). */
  readonly priorityInterrupt: boolean;
  readonly handlers: MediaHandlers | null;
  readonly commandSpan: SourceSpan;
  readonly span: SourceSpan;
}

/** Blocking playback, or asynchronous playback whose handle is ignored. */
export interface PlayMediaStatement extends MediaParts {
  readonly kind: "playMediaStatement";
}

/** Asynchronous playback used as a value; it evaluates to its handle. */
export interface PlayMediaExpression extends MediaParts {
  readonly kind: "playMediaExpression";
}

/** `stopAudio`: stops every running or paused sound of the session, like `stop()` on each handle. */
export interface StopAudioStatement {
  readonly kind: "stopAudioStatement";
  readonly span: SourceSpan;
}

/** `save <value> as <key>`: stores a copy of the value in script storage; saving `null` removes the key. */
export interface SaveStatement {
  readonly kind: "saveStatement";
  readonly value: Expression;
  readonly key: Expression;
  readonly span: SourceSpan;
}

/** `delete <key>`: removes the key from script storage. */
export interface DeleteStatement {
  readonly kind: "deleteStatement";
  readonly key: Expression;
  readonly span: SourceSpan;
}

/** `load <key>[, default: <value>]`: the stored value, else the default (evaluated only then), else `null`. */
export interface LoadExpression {
  readonly kind: "loadExpression";
  readonly key: Expression;
  readonly defaultValue: Expression | null;
  readonly span: SourceSpan;
}

/**
 * A tag query (ADR 0023): `showImage tagged …` picks one matching image and `findImages(…)` lists the matches;
 * `goto tagged …` and `call tagged …` pick one matching file and `findScripts(…)` lists them. The
 * steps are in postfix order; every bound and tag list appears in written order, which is also its evaluation order.
 * A candidate matches when the steps yield true; without steps, every candidate matches.
 */
export interface TagQueryExpression {
  readonly kind: "tagQueryExpression";
  readonly catalog: "images" | "scripts";
  readonly select: "random" | "list";
  readonly steps: readonly TagQueryStep[];
  /** A script query's `from:`, a literal path or glob that limits the candidate files; `null` for all of them. */
  readonly from: { readonly pattern: string; readonly span: SourceSpan } | null;
  readonly span: SourceSpan;
}

export type TagQueryStep =
  /** `"bedroom"`: whether the candidate has the tag. `lastingId` is what stands behind its `~`, right or not. */
  | {
      readonly kind: "tag";
      readonly name: string;
      readonly lastingId?: string;
      readonly span: SourceSpan;
    }
  /** `"punishment" > minimum`: compares the tag's number; false when the candidate has no number for it. */
  | {
      readonly kind: "tagCompare";
      readonly name: string;
      readonly lastingId?: string;
      readonly nameSpan: SourceSpan;
      readonly operator: TagComparisonOperator;
      readonly bound: Expression;
      readonly span: SourceSpan;
    }
  /** `all:`, `none:`, or `any:` with a list of tag names. */
  | {
      readonly kind: "tagList";
      readonly option: TagListOption;
      readonly value: Expression;
      readonly span: SourceSpan;
    }
  | { readonly kind: "and" | "or" | "not" };

export type TagComparisonOperator = "==" | "!=" | "<" | "<=" | ">" | ">=";
export type TagListOption = "all" | "none" | "any";

export interface ExitStatement {
  readonly kind: "exitStatement";
  readonly span: SourceSpan;
}

/** `end`: ends the current file and returns to the file that called it (ADR 0022). */
export interface EndStatement {
  readonly kind: "endStatement";
  readonly span: SourceSpan;
}

/** `label name`, a `goto` destination in its file's outer scope. */
export interface LabelStatement {
  readonly kind: "labelStatement";
  readonly name: Identifier;
  readonly span: SourceSpan;
}

/** `goto target`: continues at a label of this file, or starts a file at its top (ADR 0022). */
export interface GotoStatement {
  readonly kind: "gotoStatement";
  readonly target: TransferTarget;
  readonly span: SourceSpan;
}

/** `call target`: starts another file at its top and continues after the call when that file reaches `end`. */
export interface CallFileStatement {
  readonly kind: "callFileStatement";
  readonly target: TransferTarget;
  readonly span: SourceSpan;
}

/** Where a `goto` or `call` continues: a label of this file, or a file from its top. */
export type TransferTarget = LabelTarget | FileTarget | ScriptTarget;

/** A target computed at runtime: a `script(...)` call or a grouped expression of type `script`, as in `goto (next)`. */
export interface ScriptTarget {
  readonly kind: "scriptTarget";
  readonly expression: Expression;
  readonly span: SourceSpan;
}

export interface LabelTarget {
  readonly kind: "labelTarget";
  readonly label: Identifier;
  readonly span: SourceSpan;
}

export interface FileTarget {
  readonly kind: "fileTarget";
  /** The quoted path, relative to the package root. */
  readonly path: string;
  readonly pathSpan: SourceSpan;
  /** A label written after the path. A file starts at its top, so the name pass reports it (V30 §29). */
  readonly label: Identifier | null;
  readonly span: SourceSpan;
}

export interface LetStatement {
  readonly kind: "letStatement";
  /** Declared by `const` instead of `let` (V30 §12, Constants). */
  readonly constant: boolean;
  readonly name: DeclaredName;
  readonly typeAnnotation: TypeAnnotation | null;
  readonly initializer: Expression;
  /** The enum whose data this constant holds for the type checker. */
  readonly ofEnum?: EnumUse;
  readonly span: SourceSpan;
}

/**
 * `global name[: Type] = value[, default: start]`, a variable of the whole project (ADR 0022 §6). It gets its
 * session-start value before the story runs, whether or not the declaration ever runs.
 */
export interface GlobalStatement {
  readonly kind: "globalStatement";
  /** `global const` (V30 §12, Constants). */
  readonly constant: boolean;
  readonly name: DeclaredName;
  readonly typeAnnotation: TypeAnnotation | null;
  /** The session-start value: `start` with `default:`, otherwise `value`. */
  readonly initial: Expression;
  /** With `default:`, the assignment `name = value` that the declaration performs each time it runs. */
  readonly assignment: AssignmentStatement | null;
  /** The enum whose data this constant holds for the type checker. */
  readonly ofEnum?: EnumUse;
  readonly span: SourceSpan;
}

/** A scalar type name (`ScalarKind` in `value-kinds.ts`). */
export type ScalarTypeName = ScalarKind;

/**
 * A type name: a scalar type, `null`, any `list`, `set`, `dict`, or `object`, or a program-control type (ADR 0021): every
 * kind that an annotation writes by name (`WrittenKind` in `value-kinds.ts`).
 */
export type TypeName = WrittenKind;

/** A written type: a name, `list[T]`, `set[T]`, `dict[string, T]`, `T?`, or a union `A | B`. Parentheses only group. */
export type TypeAnnotation = NamedType | CollectionType | OptionalType | UnionType;

export interface NamedType {
  readonly kind: "namedType";
  readonly name: TypeName;
  readonly span: SourceSpan;
}

/** `list[T]`, `set[T]`, or `dict[string, T]`, whose values are of type `T`. */
export interface CollectionType {
  readonly kind: "listType" | "setType" | "dictType";
  readonly element: TypeAnnotation;
  readonly span: SourceSpan;
}

/** `T?`, which means `T | null`. */
export interface OptionalType {
  readonly kind: "optionalType";
  readonly value: TypeAnnotation;
  readonly span: SourceSpan;
}

export interface UnionType {
  readonly kind: "unionType";
  readonly members: readonly TypeAnnotation[];
  readonly span: SourceSpan;
}

export type AssignmentTarget = Identifier | PropertyAccessExpression | IndexExpression;

export interface AssignmentStatement {
  readonly kind: "assignmentStatement";
  /** `+=` and `-=` read the target once, then assign `target + value` or `target - value`. */
  readonly operator: "=" | "+=" | "-=";
  readonly target: AssignmentTarget;
  readonly value: Expression;
  readonly span: SourceSpan;
}

export interface IfStatement {
  readonly kind: "ifStatement";
  readonly condition: Expression;
  readonly thenBlock: Block;
  readonly elseBlock: Block | IfStatement | null;
  readonly span: SourceSpan;
}

export interface SwitchStatement {
  readonly kind: "switchStatement";
  readonly subject: Expression;
  readonly cases: readonly SwitchCase[];
  readonly defaultBlock: Block | null;
  readonly span: SourceSpan;
}

/**
 * One `case`: either its literal values and number ranges, any of which selects the block, or one type test, as in
 * `case is integer`, with no values.
 */
export interface SwitchCase {
  readonly kind: "switchCase";
  readonly values: readonly Expression[];
  readonly typeTest: SwitchTypeTest | null;
  readonly body: Block;
  readonly span: SourceSpan;
}

/** `is T` or `is not T` after `case`, testing the switched value like `value is T`. */
export interface SwitchTypeTest {
  readonly kind: "switchTypeTest";
  readonly type: TypeAnnotation;
  readonly negated: boolean;
  readonly span: SourceSpan;
}

export interface RepeatStatement {
  readonly kind: "repeatStatement";
  readonly count: Expression;
  readonly body: Block;
  readonly span: SourceSpan;
}

export interface ForStatement {
  readonly kind: "forStatement";
  /** The element, or with {@link valueVariable} the key of each dict entry. */
  readonly variable: Identifier;
  /** `for key, value in dict`: each entry's value, a copy taken when the loop starts. */
  readonly valueVariable: Identifier | null;
  readonly iterable: Expression;
  readonly body: Block;
  readonly span: SourceSpan;
}

export interface WhileStatement {
  readonly kind: "whileStatement";
  readonly condition: Expression;
  readonly body: Block;
  readonly span: SourceSpan;
}

export interface BreakStatement {
  readonly kind: "breakStatement";
  readonly span: SourceSpan;
}

export interface ContinueStatement {
  readonly kind: "continueStatement";
  readonly span: SourceSpan;
}

export interface FunctionDeclaration {
  readonly kind: "functionDeclaration";
  /** A `global function`, callable from every file of the project (ADR 0022 §3). */
  readonly global: boolean;
  readonly name: DeclaredName;
  readonly parameters: readonly FunctionParameter[];
  readonly returnTypeAnnotation: TypeAnnotation | null;
  readonly body: Block;
  readonly span: SourceSpan;
}

export interface FunctionParameter {
  readonly kind: "functionParameter";
  readonly name: Identifier;
  readonly typeAnnotation: TypeAnnotation | null;
  readonly defaultValue: Expression | null;
  readonly span: SourceSpan;
}

export interface ReturnStatement {
  readonly kind: "returnStatement";
  readonly value: Expression | null;
  readonly span: SourceSpan;
}

export interface ExpressionStatement {
  readonly kind: "expressionStatement";
  /** A call, or `findImages(…)`, which reads like one. */
  readonly expression: CallExpression | PropertyAccessExpression | TagQueryExpression;
  readonly span: SourceSpan;
}

export type Expression =
  | Identifier
  | BooleanLiteral
  | NullLiteral
  | NumberLiteral
  | DurationLiteral
  | UnitExpression
  | AngleExpression
  | StringLiteral
  | RegexLiteral
  | ListLiteral
  | ObjectLiteral
  | SetLiteral
  | DictLiteral
  | ParenthesizedExpression
  | PropertyAccessExpression
  | IndexExpression
  | CallExpression
  | UnaryExpression
  | BinaryExpression
  | RangeExpression
  | InteractionExpression
  | SayExpression
  | ShowButtonExpression
  | ShowPopupExpression
  | TimerExpression
  | PlayMediaExpression
  | ShowCameraExpression
  | ShowPermanentButtonExpression
  | LoadExpression
  | ImportTextExpression
  | TagQueryExpression
  | TypeTestExpression;

/** `value is T` or `value is not T`: whether the value may be stored in a place of type `T` (ADR 0021). */
export interface TypeTestExpression {
  readonly kind: "typeTestExpression";
  readonly value: Expression;
  readonly type: TypeAnnotation;
  readonly negated: boolean;
  readonly span: SourceSpan;
}

export interface InteractionExpression {
  readonly kind: "interactionExpression";
  /** `boolean` is an `askChoice` without options, which shows the default yes/no buttons; `choices` is `askChoices`. */
  readonly interactionKind:
    | "text"
    | "number"
    | "integer"
    | "date"
    | "time"
    | "datetime"
    | "password"
    | "boolean"
    | "choice"
    | "choices"
    | "form";
  readonly commandSpan: SourceSpan;
  readonly asSpan: SourceSpan | null;
  readonly speaker: Identifier | null;
  /**
   * How the question is shown: `bubble(...)` or `prose(...)` written before it, as for `say`, or `null` for the
   * speaker's default. Only an ask with a question has one.
   */
  readonly presentation: ObjectLiteral | null;
  /**
   * The question, said in the chat by its speaker before the field or the buttons open: a choice ask's from `message:`,
   * another ask's written first, without a name.
   */
  readonly question: Expression | null;
  /** The `hint:` text shown in the field only; its position against `prefill:` gives their evaluation order. */
  readonly hint: Expression | null;
  /**
   * The `prefill:` answer that a basic ask's field starts with, the value of `askChoice`'s preselected button, or the
   * list of values whose buttons `askChoices` checks at the start.
   */
  readonly prefill: Expression | null;
  readonly options: readonly InteractionChoiceOption[];
  /** The named arguments of `askForm`, such as `fields:`, in written order; empty for other asks. */
  readonly formArguments: readonly FormArgument[];
  readonly span: SourceSpan;
}

/** One named argument of `askForm`, such as `fields: { ... }`. */
export interface FormArgument {
  readonly name: Identifier;
  readonly value: Expression;
}

/** One option of a choice ask: an optional authored value before `:`, then its expression. */
export interface InteractionChoiceOption {
  readonly kind: "interactionChoiceOption";
  readonly value: Identifier | NumberLiteral | BooleanLiteral | null;
  readonly colonSpan: SourceSpan | null;
  readonly expression: Expression;
  readonly separatorSpan: SourceSpan | null;
  readonly span: SourceSpan;
}

export interface Identifier {
  readonly kind: "identifier";
  /** The name as written; a property access's may be `random()`, a list's or set's draw, its `()` part of the name. */
  readonly name: string;
  /** The enum whose constant this names. */
  readonly ofEnum?: EnumUse;
  readonly span: SourceSpan;
}

/** A name where it is made. */
export interface DeclaredName extends Identifier {
  /** What stands behind it and its `~` (V30 §14), which the name pass has checked in a program without errors. */
  readonly lastingId?: WrittenLastingId;
}

export interface BooleanLiteral {
  readonly kind: "booleanLiteral";
  readonly value: boolean;
  readonly span: SourceSpan;
}

export interface NullLiteral {
  readonly kind: "nullLiteral";
  readonly value: null;
  readonly span: SourceSpan;
}

export interface NumberLiteral {
  readonly kind: "numberLiteral";
  readonly raw: string;
  readonly value: number;
  readonly numericType: "integer" | "number";
  readonly span: SourceSpan;
}

/** Exact units (ADR 0026): a day is 24 hours and a week 168 hours. */
export type DurationUnit = (typeof DURATION_UNITS)[number];

/** Calendar units after `calendar`: days, weeks, months, and years (ADR 0026). They only appear in duration literals. */
export type CalendarDurationUnit = (typeof CALENDAR_DURATION_UNITS)[number];

/**
 * A duration literal: an exact one such as `30 s` or `2 days`, or with `calendar` a calendar one such as
 * `1 calendar month`, whose unit is then a calendar unit.
 */
export type DurationLiteral = {
  readonly kind: "durationLiteral";
  readonly amount: NumberLiteral;
  readonly unitSpan: SourceSpan;
  readonly span: SourceSpan;
} & (
  | { readonly calendar: false; readonly unit: DurationUnit }
  | { readonly calendar: true; readonly unit: CalendarDurationUnit }
);

/**
 * A unit after a name, a member, a call, or parentheses: the number before it as a duration, such as `count s` or
 * `(count / 2) min` (ADR 0026 §8). A number literal with a unit is a {@link DurationLiteral}.
 */
export type UnitExpression = {
  readonly kind: "unitExpression";
  readonly operand: Expression;
  readonly unitSpan: SourceSpan;
  readonly span: SourceSpan;
} & (
  | { readonly calendar: false; readonly unit: DurationUnit }
  | { readonly calendar: true; readonly unit: CalendarDurationUnit }
);

/** Angle units (V30 §13): degrees and radians. */
export type AngleUnit = (typeof ANGLE_UNITS)[number];

/**
 * A unit of angle after a number literal, `pi`, a name, a member, a call, or parentheses: the number before it as an
 * angle, such as `90 deg`, `pi rad`, or `(a + b) deg`.
 */
export interface AngleExpression {
  readonly kind: "angleExpression";
  readonly operand: Expression;
  readonly unit: AngleUnit;
  readonly unitSpan: SourceSpan;
  readonly span: SourceSpan;
}

/**
 * A regex literal `/source/flags` (V30 §8): the pattern exactly as written between the slashes, and the flags as written
 * after them, which the compiler checks.
 */
export interface RegexLiteral {
  readonly kind: "regexLiteral";
  readonly source: string;
  readonly flags: string;
  readonly span: SourceSpan;
}

export interface StringLiteral {
  readonly kind: "stringLiteral";
  readonly form: "singleLine" | "block";
  readonly parts: readonly StringPart[];
  readonly span: SourceSpan;
}

export type StringPart = StringText | StringInterpolation;

export interface StringText {
  readonly kind: "stringText";
  readonly raw: string;
  readonly value: string;
  readonly span: SourceSpan;
}

export interface StringInterpolation {
  readonly kind: "stringInterpolation";
  readonly expression: Expression;
  readonly span: SourceSpan;
}

export interface ListLiteral {
  readonly kind: "listLiteral";
  readonly elements: readonly Expression[];
  readonly span: SourceSpan;
}

export interface ObjectLiteral {
  readonly kind: "objectLiteral";
  readonly properties: readonly ObjectProperty[];
  readonly span: SourceSpan;
}

export interface ObjectProperty {
  readonly kind: "objectProperty";
  readonly name: Identifier;
  readonly value: Expression;
  readonly span: SourceSpan;
}

export interface SetLiteral {
  readonly kind: "setLiteral";
  readonly elements: readonly Expression[];
  readonly span: SourceSpan;
}

/** `dict{ name: value, "any text": value, [key]: value }`; every key is an expression that gives text. */
export interface DictLiteral {
  readonly kind: "dictLiteral";
  readonly entries: readonly DictEntry[];
  readonly span: SourceSpan;
}

/** One entry of a dict literal. A written name such as `collar:` is its text, as if quoted. */
export interface DictEntry {
  readonly kind: "dictEntry";
  readonly key: Expression;
  readonly value: Expression;
  readonly span: SourceSpan;
}

export interface ParenthesizedExpression {
  readonly kind: "parenthesizedExpression";
  readonly expression: Expression;
  readonly span: SourceSpan;
}

export interface PropertyAccessExpression {
  readonly kind: "propertyAccessExpression";
  readonly object: Expression;
  readonly property: Identifier;
  readonly span: SourceSpan;
}

export interface IndexExpression {
  readonly kind: "indexExpression";
  readonly object: Expression;
  readonly index: Expression;
  readonly span: SourceSpan;
}

export interface CallExpression {
  readonly kind: "callExpression";
  readonly callee: Expression;
  /** For `askImage bubble(...) (...)` or `askImage prose(...) (...)`, how its question is shown, as for `say`. */
  readonly presentation?: ObjectLiteral;
  /** For `askImage as vera (...)`, the `as` and the speaker who asks. */
  readonly asSpan?: SourceSpan;
  readonly speaker?: Identifier;
  readonly arguments: readonly CallArgument[];
  /** `mixed`: positional arguments followed by named ones. */
  readonly argumentStyle: "none" | "positional" | "named" | "mixed";
  readonly span: SourceSpan;
}

export type CallArgument = PositionalArgument | NamedArgument;

export interface PositionalArgument {
  readonly kind: "positionalArgument";
  readonly value: Expression;
  readonly span: SourceSpan;
}

export interface NamedArgument {
  readonly kind: "namedArgument";
  readonly name: Identifier;
  readonly value: Expression;
  readonly span: SourceSpan;
}

export interface UnaryExpression {
  readonly kind: "unaryExpression";
  readonly operator: "+" | "-" | "not";
  readonly operand: Expression;
  readonly span: SourceSpan;
}

/** `a otherwise b` gives `a`, or `b` when `a` is `null`, and evaluates `b` only then (V30 §18). */
export interface BinaryExpression {
  readonly kind: "binaryExpression";
  readonly operator:
    | "*"
    | "/"
    | "%"
    | "+"
    | "-"
    | "=="
    | "!="
    | "<"
    | "<="
    | ">"
    | ">="
    | "and"
    | "or"
    | "otherwise";
  readonly left: Expression;
  readonly right: Expression;
  /** The operator as written, such as `otherwise`, or a symbol that the parser reported, such as `??`. */
  readonly operatorSpan: SourceSpan;
  readonly span: SourceSpan;
}

export interface RangeExpression {
  readonly kind: "rangeExpression";
  readonly start: Expression;
  readonly end: Expression;
  readonly inclusive: boolean;
  readonly span: SourceSpan;
}
