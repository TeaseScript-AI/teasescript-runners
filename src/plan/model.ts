import type { StoredAngle } from "../angle.js";
import type { ConstantWrite } from "../constant-rules.js";
import type { FileConversion } from "../conversions.js";
import type { StoredCalendarDuration, StoredDuration, WholeMilliseconds } from "../duration.js";
import type { LazyDefaultOperation } from "../lazy-defaults.js";
import type { DateFields, DateTimeFields, TimeFields } from "../temporal.js";
import type { PlainKind, ScalarKind } from "../values/value-kinds.js";

export const INSTRUCTION_PLAN_FORMAT = "teasescript-instruction-plan";
export const INSTRUCTION_PLAN_VERSION = 125; // #7927

/** Compact serialized instruction-plan representation of a source range. */
export interface PlanSourceLocation {
  /** Inclusive start offset in UTF-16 code units. */
  readonly so: number;
  /** Zero-based line containing the inclusive start position. */
  readonly sl: number;
  /** Zero-based column of the inclusive start position. */
  readonly sc: number;
  /** Exclusive end offset in UTF-16 code units. */
  readonly eo: number;
  /** Zero-based line containing the exclusive end position. */
  readonly el: number;
  /** Zero-based column of the exclusive end position. */
  readonly ec: number;
}

export interface InstructionPlan {
  readonly format: typeof INSTRUCTION_PLAN_FORMAT;
  readonly version: typeof INSTRUCTION_PLAN_VERSION;
  /** `main.tease` first, then the other files in path order; their blocks follow each other in the same order. */
  readonly files: readonly PlanFile[];
  /** The package images that tag queries search, by path (ADR 0023). */
  readonly images: readonly PlanImage[];
  /** The Tease's own release (V30 §41), or `null` where `main.tease`'s header gives none. */
  readonly release: PlanRelease | null;
  readonly temporaryCount: number;
  readonly functions: readonly CompiledFunctionDefinition[];
  readonly instructions: readonly Instruction[];
  /**
   * For each storage key written as a string literal that a load gives a type, unique and in key order, the type every
   * load of the key accepts, which each value saved under the key has to fit (ADR 0021 §6, V30 §25).
   */
  readonly storageTypes: readonly StorageTypePlan[];
  /** Values that read nothing, each written once, before what refers to it: the data of enums that the script uses. */
  readonly fixed: readonly FixedValuePlan[];
}

/** A value a `FixedExpressionPlan` makes, whose places stand in file `file`. */
export interface FixedValuePlan {
  readonly file: number;
  readonly value: ExpressionPlan;
}

/** The Tease's version and how a script signals an update (#9524). */
export interface PlanRelease {
  /** The header's `version:`, as it is written (`isOwnRelease`). */
  readonly version: string;
  /** Whether the script says itself, with a save, that a player's saved values are up to date. */
  readonly updatedBySave: boolean;
}

/** A storage key and the type its stored value has to fit. */
export interface StorageTypePlan {
  readonly key: string;
  readonly type: TypePlan;
}

/**
 * One `.tease` file of the project: a contiguous block of instructions holding its root region, then its functions
 * and handlers. Locations inside the block are offsets in this file's source.
 */
export interface PlanFile {
  /** Path relative to the package root, with `/` between folders, as scripts write it: without lasting IDs. */
  readonly path: string;
  readonly lastingId?: string;
  readonly sourceSpan: PlanSourceLocation;
  readonly startInstruction: number;
  /** Where a `goto` or `call` that names the file without a label starts it. */
  readonly entryInstruction: number;
  /**
   * End of the root region, whose last instruction is the `end` that the compiler adds after the file's statements;
   * the file's functions and handlers follow up to {@link endInstruction}.
   */
  readonly rootEndInstruction: number;
  readonly endInstruction: number;
  /** The labels of the file's outer scope, in source order, each at the root instruction where it stands. */
  readonly labels: readonly PlanLabel[];
  /**
   * The tags of the file's header, each name once, in name order, which script tag queries match (ADR 0023); `null`
   * for a file of declarations only, which runs nothing on its own, so no script tag query picks or lists it, as no
   * glob does (ADR 0022 §4.3).
   */
  readonly tags: readonly PlanTag[] | null;
}

export interface PlanLabel {
  readonly name: string;
  readonly instruction: number;
}

/** A package image and its tags, generated from the image's XMP keywords. */
export interface PlanImage {
  /** As {@link PlanFile.path}. */
  readonly path: string;
  readonly lastingId?: string;
  /** Each tag name once, in name order. */
  readonly tags: readonly PlanTag[];
}

export interface PlanTag {
  readonly name: string;
  readonly lastingId?: string;
  readonly value: number | null;
}

export interface CompiledFunctionParameter {
  readonly name: string;
  readonly index: number;
  readonly hasDefault: boolean;
  readonly declarationSpan: PlanSourceLocation;
  readonly defaultSpan: PlanSourceLocation | null;
  /** As {@link DeclareGlobalInstruction}'s. */
  readonly placeType?: TypePlan;
}

export interface CompiledFunctionDefinition {
  readonly id: number;
  /**
   * A parameterless timer expiry block, media cue block, or permanent button block; it is entered only by the runtime
   * as an interrupt, never by `callFunction`. `null` for a user function.
   */
  readonly handler: "timer" | "media" | "button" | null;
  /**
   * On a handler: a block of the higher level, which may also start while a block without it runs. Blocks of one level
   * wait for each other (#8508).
   */
  readonly higherLevel?: true;
  /**
   * A `global function`, which every file may call, or a block inside one. It sees the project's globals but not its
   * file's top-level variables (ADR 0022 §3).
   */
  readonly global: boolean;
  /** For a media block of `let NAME = play... async`, the local name bound to its own handle on entry. */
  readonly selfHandle: string | null;
  readonly name: string;
  /**
   * The number of this body, from 2, of a function that has several: each is made for other kinds of call and follows
   * the one before it, with the function's name and place in the source (ADR 0033, decision 11).
   */
  readonly body?: number;
  /** Of a user function, as {@link DeclareGlobalInstruction}'s. */
  readonly lastingId?: string;
  readonly declarationSpan: PlanSourceLocation;
  readonly parameters: readonly CompiledFunctionParameter[];
  readonly entryInstruction: number;
  readonly bodyEntryInstruction: number;
  readonly implicitReturnInstruction: number;
  readonly endInstruction: number;
  readonly bodySpan: PlanSourceLocation;
}

export type Instruction =
  | DeclareGlobalInstruction
  | DeclareSpeakerInstruction
  | SetDefaultSpeakerInstruction
  | CopyPlayerProfileInstruction
  | EnterScopeInstruction
  | LeaveScopeInstruction
  | DeclareBindingInstruction
  | PrepareReferenceInstruction
  | ValidateAssignmentTargetInstruction
  | AssignInstruction
  | ValidateCallReceiverInstruction
  | EvaluateInstruction
  | JumpIfFalseInstruction
  | JumpInstruction
  | LoopStartInstruction
  | LoopControlInstruction
  | StoreTemporaryInstruction
  | PrepareSaySpeakerInstruction
  | PrepareSayContextualSpeakerInstruction
  | PrepareSayTextInstruction
  | PrepareInteractionSpeakerInstruction
  | ClearTemporaryInstruction
  | ClearTemporariesInstruction
  | CallFunctionInstruction
  | BindSuppliedParameterInstruction
  | BeginFunctionDefaultsInstruction
  | PrepareParameterDefaultInstruction
  | BindDefaultParameterInstruction
  | EnterFunctionBodyInstruction
  | ReturnValueInstruction
  | ReturnVoidInstruction
  | SayInstruction
  | WaitInstruction
  | StartTimerInstruction
  | ShowImageInstruction
  | ShowCameraInstruction
  | HideCameraInstruction
  | ShowPermanentButtonInstruction
  | StorageWriteInstruction
  | PlayMediaInstruction
  | StopAudioInstruction
  | InteractionInstruction
  | CaptureInstruction
  | FileStoreInstruction
  | LockInstruction
  | GotoInstruction
  | TransferInstruction
  | EndInstruction
  | ExitInstruction;

interface InstructionBase {
  readonly span: PlanSourceLocation;
}

/**
 * Sets up a global with its start value before the story runs (ADR 0022 §6). The start values of all files lead the
 * root region of `main.tease`; `file` is the index of the file whose source the locations refer to.
 */
export interface DeclareGlobalInstruction extends InstructionBase {
  readonly kind: "declareGlobal";
  readonly name: string;
  /** The ID its source gives it beside the name (`isLastingId`), which stays where a creator renames it (V30 §14). */
  readonly lastingId?: string;
  readonly value: ExpressionPlan;
  readonly typeCheck?: TypeCheckPlan;
  /** The written type of the place, which a restore may check a saved value against. */
  readonly placeType?: TypePlan;
  readonly file: number;
}

/** Sets up a speaker before the story runs, like {@link DeclareGlobalInstruction}. */
export interface DeclareSpeakerInstruction extends InstructionBase {
  readonly kind: "declareSpeaker";
  readonly name: string;
  /** As {@link DeclareGlobalInstruction}'s. */
  readonly lastingId?: string;
  readonly properties: readonly PlannedProperty[];
  readonly file: number;
}

export interface SetDefaultSpeakerInstruction extends InstructionBase {
  readonly kind: "setDefaultSpeaker";
  readonly name: string;
}

/**
 * `player.copyFrom(playerProfile)`: gives the player each person field of the player profile, and takes away each one
 * the player profile lacks (V30 §37).
 */
export interface CopyPlayerProfileInstruction extends InstructionBase {
  readonly kind: "copyPlayerProfile";
}

export interface EnterScopeInstruction extends InstructionBase {
  readonly kind: "enterScope";
}

export interface LeaveScopeInstruction extends InstructionBase {
  readonly kind: "leaveScope";
}

export interface DeclareBindingInstruction extends InstructionBase {
  readonly kind: "declareBinding";
  readonly name: string;
  /** Of a file's top-level variable, as {@link DeclareGlobalInstruction}'s. */
  readonly lastingId?: string;
  readonly value: ExpressionPlan;
  readonly typeCheck?: TypeCheckPlan;
  readonly partChecks?: readonly PartCheckPlan[];
  /** As {@link DeclareGlobalInstruction}'s. */
  readonly placeType?: TypePlan;
}

export interface AssignInstruction extends InstructionBase {
  readonly kind: "assign";
  readonly target: AssignmentTargetPlan;
  /** For `+=` and `-=`, the computed result, which is also what {@link typeCheck} checks. */
  readonly value: ExpressionPlan;
  readonly typeCheck?: TypeCheckPlan;
  /**
   * For a property store into an object that may lack the property (ADR 0021 rule 1.4): the store fails with `TSR017`
   * before it changes anything when the object has no such property, instead of adding it. Only the coarse core emits
   * it.
   */
  readonly requireExisting?: true;
  /**
   * For a store through a constant into what may be its ordinary data or a speaker's or a handle's (V30 §12): the store
   * fails with `TSV004` before it changes anything, and before `requireExisting`'s check, unless its path reaches one.
   */
  readonly constantWrite?: ConstantWrite;
  readonly partChecks?: readonly PartCheckPlan[];
}

export interface ValidateAssignmentTargetInstruction extends InstructionBase {
  readonly kind: "validateAssignmentTarget";
  readonly target: AssignmentTargetPlan;
}

export interface PrepareReferenceInstruction extends InstructionBase {
  readonly kind: "prepareReference";
  readonly expression: ExpressionPlan;
  readonly destinationTemporary: number;
  /**
   * For the steps of a tested path before a key that runs instructions (`tested-paths.ts`): the temporary of the path's
   * value, which receives `null` where these steps lead to nothing, and `true` where they lead somewhere. In the first
   * case `destinationTemporary` stays empty, and the next instruction, a `jumpIfFalse`, skips the rest of the path.
   */
  readonly reached?: number;
}

export interface ValidateCallReceiverInstruction extends InstructionBase {
  readonly kind: "validateCallReceiver";
  readonly receiver: ExpressionPlan;
  readonly method: string;
}

export interface EvaluateInstruction extends InstructionBase {
  readonly kind: "evaluate";
  readonly expression: ExpressionPlan;
}

export interface JumpIfFalseInstruction extends InstructionBase {
  readonly kind: "jumpIfFalse";
  readonly condition: ExpressionPlan;
  readonly target: number;
}

export interface JumpInstruction extends InstructionBase {
  readonly kind: "jump";
  readonly target: number;
}

export type LoopStartInstruction = InstructionBase & {
  readonly kind: "loopStart";
  readonly loopId: number;
  readonly expression: ExpressionPlan;
  readonly continueTarget: number;
  readonly target: number;
} & (
    | { readonly loopKind: "repeat" }
    | {
        readonly loopKind: "for";
        readonly variable: string;
        /** `for key, value in dict`: the value variable; `variable` then receives each key. */
        readonly valueVariable?: string;
      }
    | { readonly loopKind: "while" }
  );

export interface LoopControlInstruction extends InstructionBase {
  readonly kind: "loopControl";
  readonly action: "break" | "continue";
  readonly loopId: number;
  readonly target: number;
}

/**
 * A `default:` that runs instructions runs only when it is used (owner decision, 2026-10-16), in three steps: a
 * `storeTemporary` with `defaultTemporary` runs the call or `load` without it, then a `jumpIfFalse` on that temporary
 * skips the default's instructions and a last `storeTemporary`, which puts the default in the result's place, checked
 * as the call checks a default (`defaultOf`) or as the load's result (`typeCheck`).
 */
export interface StoreTemporaryInstruction extends InstructionBase {
  readonly kind: "storeTemporary";
  readonly temporaryId: number;
  readonly value: ExpressionPlan;
  readonly expectBoolean: boolean;
  /**
   * For a call with a `default:` (see `lazyDefaultArgumentIndex`) or a `load` whose default runs as the instructions
   * after this one: `value` is the call without its `default:`, or the load with none, and this temporary receives
   * whether it needs the default, when `temporaryId` receives `null`.
   */
  readonly defaultTemporary?: number;
  /** For the `default:` of a call that runs instructions: the call, which checks the default as its own. */
  readonly defaultOf?: LazyDefaultOperation;
  /**
   * For the default of a `load` that runs instructions: the type the default must fit, as the load's result; for the
   * default of a `get`, the check of a default that decided the element or value type.
   */
  readonly typeCheck?: TypeCheckPlan;
  /**
   * For the fallback of an `otherwise` or the `default:` of a call that runs instructions: its check, as
   * `BinaryExpressionPlan.fallbackCheck` describes it.
   */
  readonly fallbackCheck?: TypeCheckPlan;
  /**
   * For the default of a typed `load` or `fromJson` (see `StorageLoadExpressionPlan.repair` and
   * `CallExpressionPlan.expected`): the type the value in `temporaryId`, which the call or load left there, is
   * repaired against by field, each part it lacks taken from the default; without a value there, the default itself.
   */
  readonly repair?: TypePlan;
}

/** Captures the resolved output speaker before later say operands run. */
export interface PrepareSaySpeakerInstruction extends InstructionBase {
  readonly kind: "prepareSaySpeaker";
  readonly speaker: string | null;
  readonly destinationTemporary: number;
}

/** Derives a contextual speaker reference from the captured say output speaker. */
export interface PrepareSayContextualSpeakerInstruction extends InstructionBase {
  readonly kind: "prepareSayContextualSpeaker";
  readonly speakerTemporary: number;
  readonly destinationTemporary: number;
}

/** Captures final visible text, including deterministic list selection. */
export interface PrepareSayTextInstruction extends InstructionBase {
  readonly kind: "prepareSayText";
  readonly value: ExpressionPlan;
  readonly destinationTemporary: number;
  /** The question of an ask: text as an input field shows it, so a list is an error instead of shown notation. */
  readonly field?: true;
}

export interface PrepareInteractionSpeakerInstruction extends InstructionBase {
  readonly kind: "prepareInteractionSpeaker";
  readonly speaker: string | null;
  readonly destinationTemporary: number;
}

export interface ClearTemporaryInstruction extends InstructionBase {
  readonly kind: "clearTemporary";
  readonly temporaryId: number;
}

export interface ClearTemporariesInstruction extends InstructionBase {
  readonly kind: "clearTemporaries";
  readonly temporaryIds: readonly number[];
}

export interface CallArgumentPlan {
  readonly parameterName: string;
  readonly value: ExpressionPlan;
  readonly span: PlanSourceLocation;
  /** Checked after every argument of the call is evaluated, before the function is entered. */
  readonly typeCheck?: TypeCheckPlan;
}

export interface CallFunctionInstruction extends InstructionBase {
  readonly kind: "callFunction";
  readonly functionId: number;
  readonly arguments: readonly CallArgumentPlan[];
  readonly destinationTemporary: number;
  readonly returnInstruction: number;
}

interface FunctionParameterInstructionBase extends InstructionBase {
  readonly functionId: number;
  readonly parameterIndex: number;
}

export interface BindSuppliedParameterInstruction extends FunctionParameterInstructionBase {
  readonly kind: "bindSuppliedParameter";
}

export interface BeginFunctionDefaultsInstruction extends InstructionBase {
  readonly kind: "beginFunctionDefaults";
  readonly functionId: number;
}

export interface PrepareParameterDefaultInstruction extends FunctionParameterInstructionBase {
  readonly kind: "prepareParameterDefault";
  readonly target: number;
}

export interface BindDefaultParameterInstruction extends FunctionParameterInstructionBase {
  readonly kind: "bindDefaultParameter";
  readonly value: ExpressionPlan;
  readonly typeCheck?: TypeCheckPlan;
}

export interface EnterFunctionBodyInstruction extends InstructionBase {
  readonly kind: "enterFunctionBody";
  readonly functionId: number;
}

export interface ReturnValueInstruction extends InstructionBase {
  readonly kind: "returnValue";
  readonly value: ExpressionPlan;
  readonly typeCheck?: TypeCheckPlan;
}

export interface ReturnVoidInstruction extends InstructionBase {
  readonly kind: "returnVoid";
}

export interface SayInstruction extends InstructionBase {
  readonly presentation: ExpressionPlan | null;
  readonly kind: "say";
  readonly speaker: string | null;
  readonly value: ExpressionPlan;
  readonly speakerTemporary?: number;
  readonly contextualSpeakerTemporary?: number;
  readonly textTemporary?: number;
  /**
   * Where a `say` used as a value puts the handle of its message, once the message is shown; such a `say` keeps the
   * markup source of its text for the handle while its output waits behind pacing.
   */
  readonly destinationTemporary?: number;
  readonly skipPolicy: "skippable" | "unskippable" | null;
  readonly pacing: ExpressionPlan | "smart" | "instant";
}

export type DurationUnitPlan = "ms" | "s" | "min" | "h" | "d" | "w";

/** One foreground delay: `wait` or a blocking `timer`. */
export interface WaitInstruction extends InstructionBase {
  readonly kind: "wait";
  readonly command: "wait" | "timer";
  readonly duration: ExpressionPlan;
  /**
   * The unit after the duration, which is then a number, or a range of whole units drawn once after the operands are
   * evaluated, as in `wait (5..10) s`. `null` when the duration is a duration.
   */
  readonly unit: DurationUnitPlan | null;
  /** Evaluated after the duration when it is an expression; always `"hidden"` for `wait`. */
  readonly display: DelayDisplay | ExpressionPlan;
  /** Evaluated after the duration and display; always `null` for `wait`. */
  readonly label: ExpressionPlan | null;
}

export type DelayDisplay = "hidden" | "visible" | "mystery";

/**
 * The names of the function, loop, and block variables that the blocks of a timer, media, or permanent button use
 * from the code that creates it, directly or in blocks they create, in the order of first use. Creating the resource
 * resolves each name where that code runs, and the blocks then share those variables with it (V30 §14). Empty without
 * blocks.
 */
export type HandlerCaptures = readonly string[];

/**
 * Starts one asynchronous timer. Operands are evaluated as duration, display, then label; the compiler
 * materializes them first when source order differs. A range is drawn after every operand is evaluated.
 */
export interface StartTimerInstruction extends InstructionBase {
  readonly kind: "startTimer";
  readonly duration: ExpressionPlan;
  /** As for {@link WaitInstruction.unit}. */
  readonly unit: DurationUnitPlan | null;
  readonly display: DelayDisplay | ExpressionPlan;
  readonly label: ExpressionPlan | null;
  readonly repeat: boolean;
  readonly persist: boolean;
  /** A compiled timer-handler region, or `null` when the timer has no expiry block. */
  readonly handlerFunctionId: number | null;
  /** The locals the expiry block shares with the code that starts the timer (see {@link HandlerCaptures}). */
  readonly captures: HandlerCaptures;
  /** Receives the handle when the timer is used as a value. */
  readonly destinationTemporary: number | null;
}

/** `showImage <image>`, or `hideImage` when `image` is `null`. */
export interface ShowImageInstruction extends InstructionBase {
  readonly kind: "showImage";
  readonly image: ExpressionPlan | null;
}

/**
 * `showCamera [stage]`: shows the default camera's view at `placement`, or moves the view already shown there. Its
 * handle goes to `destinationTemporary` when the command is used as a value.
 */
export interface ShowCameraInstruction extends InstructionBase {
  readonly kind: "showCamera";
  readonly placement: "window" | "stage";
  readonly destinationTemporary: number | null;
}

/** `hideCamera`: hides every camera view. */
export interface HideCameraInstruction extends InstructionBase {
  readonly kind: "hideCamera";
}

/**
 * `showPermanentButton <text>[, background: colour] { ... }`: evaluates `text`, then `background`, and shows a button
 * whose click runs the parameterless `button` handler region `handlerFunctionId`. Its identifier goes to
 * `destinationTemporary` when the command is used as a value.
 */
export interface ShowPermanentButtonInstruction extends InstructionBase {
  readonly kind: "showPermanentButton";
  readonly text: ExpressionPlan;
  readonly background: ExpressionPlan | null;
  readonly persist: boolean;
  readonly handlerFunctionId: number;
  /** The locals the block shares with the code that shows the button (see {@link HandlerCaptures}). */
  readonly captures: HandlerCaptures;
  readonly destinationTemporary: number | null;
}

/** `save <value> as <key>`, or `delete <key>` when `value` is `null`; evaluates the value, then the key. */
export interface StorageWriteInstruction extends InstructionBase {
  readonly kind: "storageWrite";
  readonly value: ExpressionPlan | null;
  readonly key: ExpressionPlan;
}

export type MediaRepeatPlan =
  | { readonly kind: "once" }
  | { readonly kind: "indefinite" }
  /** `repeat: <value>`: `true`, `false`, or a duration budget. */
  | { readonly kind: "value"; readonly value: ExpressionPlan }
  | { readonly kind: "times"; readonly count: ExpressionPlan };

/** A timeline cue; a compact block is a `beforeEnd` cue at offset zero. */
export interface MediaCuePlan {
  readonly kind: "at" | "beforeEnd";
  readonly offset: ExpressionPlan;
  readonly functionId: number;
}

/**
 * Starts audio or video playback. Operands are evaluated as file, repeat, startAt, endAt, volume, then cue offsets;
 * the compiler materializes them first when source order differs.
 */
export interface PlayMediaInstruction extends InstructionBase {
  readonly kind: "playMedia";
  readonly media: "audio" | "video";
  readonly async: boolean;
  readonly file: ExpressionPlan;
  readonly repeat: MediaRepeatPlan;
  readonly startAt: ExpressionPlan | null;
  readonly endAt: ExpressionPlan | null;
  readonly volume: ExpressionPlan | null;
  readonly cues: readonly MediaCuePlan[];
  readonly finishFunctionId: number | null;
  /** The locals all blocks of the media share with the code that plays it (see {@link HandlerCaptures}). */
  readonly captures: HandlerCaptures;
  /** Receives the handle when async playback is used as a value. */
  readonly destinationTemporary: number | null;
}

/** `stopAudio`: stops every running or paused audio in start order, as `stop()` on each handle does. */
export interface StopAudioInstruction extends InstructionBase {
  readonly kind: "stopAudio";
}

/** The text of a popup's button when `showPopup` gives no `buttonText:` (V30 §31). */
export const DEFAULT_POPUP_BUTTON_TEXT = "OK";
/** The title of the dialog of `exportText` when it gives no `title:` (V30 §31). */
export const DEFAULT_EXPORT_TITLE = "Copy or download";
/** The name of the file that `exportText` downloads when it gives no `fileName:` (V30 §31). */
export const DEFAULT_EXPORT_FILE_NAME = "text.txt";
/** The title of the dialog of `importText` when it gives no `title:` (V30 §31). */
export const DEFAULT_IMPORT_TITLE = "Paste or load";

/** Every interaction kind: plan, state, and completion validation check a kind against this one list. */
export const INTERACTION_KINDS = [
  "button",
  "text",
  "number",
  "choice",
  "temporal",
  "password",
  "image",
  "form",
  "popup",
  "export",
  "import",
] as const;
export type InteractionKind = (typeof INTERACTION_KINDS)[number];
/**
 * `choice` is the value of the selected choice option; a button or popup used as a value yields a `duration`;
 * `temporal` is the date, time, or date and time the UI asks for; `form` is the object, dict, or list of a form's answers.
 */
export type InteractionResultDomain =
  "none" | "string" | "number" | "choice" | "duration" | "temporal" | "form";
/** What `askDate`, `askTime`, and `askDateTime` ask for (V30 §20). */
export type InteractionTemporalKind = "date" | "time" | "datetime";
export type InteractionAccessibleName =
  | { readonly kind: "text"; readonly text: string }
  | {
      readonly kind: "localizedDefault";
      readonly key: "answer" | "number" | "chooseOption" | "continue" | "password";
    };
/** A value a choice option can show and return: a scalar, a duration, an angle, or a date or time value. */
export type InteractionChoiceValue =
  | string
  | number
  | boolean
  | null
  | StoredDuration
  | StoredCalendarDuration
  | StoredAngle
  | ({ readonly kind: "date" } & DateFields)
  | ({ readonly kind: "time" } & TimeFields)
  | ({ readonly kind: "datetime" } & DateTimeFields)
  | { readonly kind: "absoluteDateTime"; readonly epochMilliseconds: number };
/** What a button of any command shows (V30 §19 to §21, §28): its text, and its opaque colour where the script gives one. */
export interface ButtonFace {
  readonly text: string;
  readonly background?: string;
}
/** A choice's button. `value` is what `askChoice` returns for it. */
export interface InteractionChoiceOption extends ButtonFace {
  readonly value: InteractionChoiceValue;
}
/** Every interaction names itself for assistive technology (`accessibleName`), beside its kind's fields. */
export type InteractionUiPayload = { readonly accessibleName: InteractionAccessibleName } & (
  | ({ readonly kind: "button" } & ButtonFace)
  | {
      readonly kind: "text";
      readonly hint: string | null;
      /** Answer text that prefills the field; submitting it unchanged answers with the prefill. */
      readonly prefill?: string;
    }
  | {
      readonly kind: "number";
      readonly hint: string | null;
      /** Answer text that prefills the field; submitting it unchanged answers with the prefill. */
      readonly prefill?: string;
      /** `askInteger`: only a whole number is an answer. */
      readonly integer?: true;
    }
  | {
      readonly kind: "temporal";
      readonly temporalKind: InteractionTemporalKind;
      readonly hint: string | null;
      /** The prefill as ISO text; submitting it unchanged answers with the prefill. */
      readonly prefill?: string;
    }
  | {
      /**
       * `askPassword` (V30 §20): a masked field. The Playroom answers with the SHA-256 of the typed text, as `hashText`
       * gives it, never the text, and adds nothing to the transcript.
       */
      readonly kind: "password";
      readonly hint: string | null;
    }
  | {
      readonly kind: "choice";
      readonly options: readonly InteractionChoiceOption[];
      /**
       * The position of the preselected button, the first whose value is the `prefill:` of `askChoice`: it is marked and
       * Space activates it, but it is never chosen by itself (V30 §19, §20). Absent without one.
       */
      readonly preselected?: number;
    }
  | {
      /**
       * `showPopup` (V30 §31): a dialog outside the chat with the message and one button, which closes it. Neither
       * enters the transcript.
       */
      readonly kind: "popup";
      readonly message: string;
      readonly buttonText: string;
    }
  | {
      /**
       * `exportText` (V30 §31): a dialog outside the chat with the title and the text, which the player may copy or
       * download as a file named `fileName`, until they close it. None of it enters the transcript. The text may be as
       * long as any text; it does not count toward the interaction's text limit.
       */
      readonly kind: "export";
      readonly text: string;
      readonly title: string;
      readonly fileName: string;
    }
  | {
      /**
       * `importText` (V30 §31): a dialog outside the chat with the title and an editable field, which the player fills
       * by pasting, loading a file or typing, until they import its text or cancel. None of it enters the transcript.
       */
      readonly kind: "import";
      readonly title: string;
      /** The text the field starts with; absent without one, as for `askText` (V30 §20 "Prefilled answers"). */
      readonly prefill?: string;
    }
  | ({
      readonly kind: "image";
      /** The question, which the asking speaker said. */
      readonly question: string | null;
      readonly hint: string | null;
    } & ImageRequest)
  | FormUi
);

/**
 * What a form returns: an object with one property per field (`askForm` with an object of fields), a dict with one
 * entry per field (`askForm` with a dict of fields), or the list of the values its checked toggles give (`askChoices`).
 */
export type FormShape = "object" | "dict" | "choices";
/** A field with a finite set of states: a toggle (`boolean`) or a `cycle` through options. */
export type FormChoiceFieldKind = "boolean" | "cycle";
/** A field whose value is typed in the composer. */
export type FormScalarFieldKind = "integer" | "number" | "text" | InteractionTemporalKind;
export type FormFieldKind = FormChoiceFieldKind | FormScalarFieldKind;

/** The button a field stands on, which shows its label. */
interface FormFieldBase extends ButtonFace {
  /** The property name or dict key that identifies the field; `askChoices` numbers its buttons `0`, `1`, ... */
  readonly id: string;
}

/**
 * A toggle. Without custom `options` its button shows the label with a check mark; with them, it shows the option of its
 * state: exactly one option is `false` and one `true`, in authored order.
 */
export interface FormBooleanField extends FormFieldBase {
  readonly kind: "boolean";
  readonly options: readonly InteractionChoiceOption[] | null;
  /** What `askChoices` gives for this button while it is checked; on each toggle of its form, and on no other. */
  readonly value?: InteractionChoiceValue;
}

/** A button that advances through its options and wraps around; the field's value is the selected option's value. */
export interface FormCycleField extends FormFieldBase {
  readonly kind: "cycle";
  readonly options: readonly InteractionChoiceOption[];
}

/**
 * A field the composer edits. A required field must have a value before the form is submitted; an `optional` field
 * without one returns `null`. `min` and `max` bound an `integer` or `number` field inclusively, and `hint` is the
 * composer's help while the field is edited.
 */
export interface FormScalarField extends FormFieldBase {
  readonly kind: FormScalarFieldKind;
  readonly optional: boolean;
  readonly min: number | null;
  readonly max: number | null;
  readonly hint: string | null;
}

export type FormField = FormBooleanField | FormCycleField | FormScalarField;

/**
 * The definition of a form, materialized once when it opens: its fields in order, with unique IDs, the form's `hint`,
 * and the submit button. The answers the player has given so far live in the action's form state.
 */
export interface FormUi {
  readonly kind: "form";
  readonly shape: FormShape;
  readonly fields: readonly FormField[];
  readonly hint: string | null;
  readonly submit: ButtonFace;
  /** The button that cancels the whole form, which then returns `null`; `null` when the form must be submitted. */
  readonly cancel: ButtonFace | null;
  /**
   * The time limit: after `milliseconds` the form settles by itself, with its answers as they stand (`submit`) or with
   * `null` (`cancel`); `null` without a limit.
   */
  readonly timeout: {
    readonly milliseconds: number;
    readonly onTimeout: "submit" | "cancel";
  } | null;
  readonly accessibleName: InteractionAccessibleName;
}

/**
 * How the player may answer `askImage` (V30 §20): from the camera, from a file, or both, whether the player may skip it,
 * which answers `null`, and which file extensions and image MIME types a file needs; `null` accepts any image.
 */
export interface ImageRequest {
  readonly allowCamera: boolean;
  readonly allowFile: boolean;
  readonly allowSkip: boolean;
  readonly types: readonly string[] | null;
  readonly mime: readonly string[] | null;
}

/** An authored choice value before `:`: an identifier is a string, a literal its number, `true` or `false`. */
export type PreparedInteractionChoiceValue = string | number | boolean;
export type PreparedInteractionUiPayload = {
  readonly accessibleName: InteractionAccessibleName;
} & (
  | {
      readonly kind: "button";
      /** Holds the evaluated text or button object until the button appears, then its text. */
      readonly textTemporary: number;
      readonly backgroundTemporary?: number;
      /** Holds the evaluated timeout until the button appears; the action keeps it as `timeoutMs`. */
      readonly timeoutTemporary?: number;
    }
  | {
      readonly kind: "text";
      readonly hintTemporary: number | null;
      /** Holds the evaluated prefill until the field opens, then its prefill text, or `null` for none. */
      readonly prefillTemporary?: number;
    }
  | {
      readonly kind: "number";
      readonly hintTemporary: number | null;
      /** Holds the evaluated prefill until the field opens, then its prefill text, or `null` for none. */
      readonly prefillTemporary?: number;
      /** `askInteger`: only a whole number is an answer. */
      readonly integer?: true;
    }
  | {
      readonly kind: "temporal";
      readonly temporalKind: InteractionTemporalKind;
      readonly hintTemporary: number | null;
      /** Holds the evaluated prefill until the field opens, then its ISO prefill text, or `null` for none. */
      readonly prefillTemporary?: number;
    }
  | { readonly kind: "password"; readonly hintTemporary: number | null }
  | {
      readonly kind: "choice";
      /** A list holding the value of each authored option, in source order. */
      readonly optionsTemporary: number;
      /** The authored value of each option, or `null`. Its length is the authored option count. */
      readonly values: readonly (PreparedInteractionChoiceValue | null)[];
      /** Holds the evaluated `prefill:`, whose first button with that value is preselected when the choice opens. */
      readonly prefillTemporary?: number;
      /**
       * The default yes/no buttons: the prefill must be `true` or `false`, and `null` or blank text preselects none, as
       * for an ask; any other value fails as the choice would open. Without it, a value no button has warns.
       */
      readonly booleanPrefill?: true;
    }
  | {
      /** `askChoices`: it opens a form of toggles, one for each button, whose answer is the checked ones' values. */
      readonly kind: "choices";
      /** As `choice`'s. */
      readonly optionsTemporary: number;
      /** As `choice`'s. */
      readonly values: readonly (PreparedInteractionChoiceValue | null)[];
      /** Holds the evaluated `prefill:`, the list of values whose buttons are checked when the form opens, or `null`. */
      readonly prefillTemporary?: number;
    }
  | {
      readonly kind: "popup";
      /** Hold the evaluated message and button text until the popup opens, then their text. */
      readonly messageTemporary: number;
      /** Absent when the button keeps its default text. */
      readonly buttonTextTemporary?: number;
    }
  | {
      readonly kind: "export";
      /** Hold the evaluated text, title, and file name until the dialog opens, then their text. */
      readonly textTemporary: number;
      /** Absent when the dialog keeps its default title. */
      readonly titleTemporary?: number;
      /** Absent when the file keeps its default name. */
      readonly fileNameTemporary?: number;
    }
  | {
      readonly kind: "import";
      /**
       * Hold the title converted to shown text and the prefill as `askText`'s does (`null` for none), and are cleared
       * once the dialog completes; each is absent without its option.
       */
      readonly titleTemporary?: number;
      readonly prefillTemporary?: number;
    }
  | {
      readonly kind: "image";
      /**
       * An object holding the written arguments of `askImage`, by name and in source order, with the question as
       * `message`. When the request opens, it holds the arguments as they apply, with the question and hint as text.
       */
      readonly requestTemporary: number;
    }
  | {
      readonly kind: "form";
      /**
       * An object holding the written arguments of the form by name: `fields`, an object or dict, and optionally `hint`,
       * `submit`, `cancel`, `outro`, `timeout`, and `onTimeout`. When the form opens, it holds the form's canonical
       * definition instead.
       */
      readonly requestTemporary: number;
      readonly shape: PreparedFormShape;
    }
);

/**
 * The result shape of a prepared form, with what only the compiler knows: whether a number written as a field's start
 * (or as its descriptor's `value:`, `min:`, or `max:`) is an `integer` or a `number`, which decides the field's kind
 * when the field has no `type:`. A runtime number does not record it. An object form lists it by field name; a dict
 * form has one for all its fields, or `null` when its fields must say `type:` for numbers. When the compiler does not
 * know whether `fields:` is an object or a dict, the form is `unknown` and takes the shape of the value it reads, whose
 * numbers must say `type:`.
 */
export type PreparedFormShape =
  | {
      readonly kind: "object";
      readonly numericKinds: readonly {
        readonly name: string;
        readonly numericKind: FormNumericKind;
      }[];
      /** The answer type the compiler gave each named field, which the form checks when it opens. */
      readonly answers: readonly { readonly name: string; readonly type: TypePlan }[];
    }
  | {
      readonly kind: "dict";
      readonly numericKind: FormNumericKind | null;
      /** The answer type the compiler gave every field, which the form checks when it opens; `null` for any. */
      readonly answer: TypePlan | null;
    }
  | { readonly kind: "unknown" };
export type FormNumericKind = "integer" | "number";

/** The kind of interaction that a prepared UI of `kind` opens. */
export function openedInteractionKind<Kind extends string>(
  kind: Kind,
): Kind extends "choices" ? "form" : Kind;
export function openedInteractionKind(kind: string): string {
  return kind === "choices" ? "form" : kind;
}

/** Static compiler/Standard-Library foreground interaction. */
export interface StaticInteractionInstruction extends InstructionBase {
  readonly kind: "interaction";
  readonly interactionKind: InteractionKind;
  readonly target: "standardChat";
  readonly speaker: string | null;
  readonly destinationTemporary: number | null;
  readonly expectedResult: InteractionResultDomain;
  readonly ui: InteractionUiPayload;
}

/** Compact-source interaction whose speaker/UI values were prepared before suspension. */
export interface PreparedInteractionInstruction extends InstructionBase {
  readonly kind: "interaction";
  readonly interactionKind: InteractionKind;
  readonly target: "standardChat";
  readonly speakerTemporary: number;
  readonly destinationTemporary: number | null;
  readonly expectedResult: InteractionResultDomain;
  readonly preparedUi: PreparedInteractionUiPayload;
}

export type InteractionInstruction = StaticInteractionInstruction | PreparedInteractionInstruction;

/**
 * `takePhoto()`: waits until the Playroom answers with a still from the session camera or reports it unavailable. The
 * result is the captured image reference, or `null`; it is always handed off through `destinationTemporary`.
 */
export interface CaptureInstruction extends InstructionBase {
  readonly kind: "capture";
  readonly capture: "photo";
  /**
   * `takePhoto(tags: …)`: the tags, evaluated and validated before the capture is requested; a captured photo joins
   * the image catalog with them (ADR 0023). `null` without `tags:`.
   */
  readonly tags: ExpressionPlan | null;
  readonly destinationTemporary: number;
}

/** The calls that may use the Playroom's file store, which `fileStore` instructions run. */
export type FileStoreCall = "fileFromBase64" | "fileToBase64" | "hashFile" | FileConversion;

/**
 * `fileFromBase64(text, default:)`, `fileToBase64(file)`, `hashFile(file)`, or a conversion that takes `files:`,
 * `toJson` or `fromJson`, without a written `files: false` (V30 §13 and §33). It runs twice when files are involved: first it asks the Playroom to store,
 * read, or hash them and waits, with the instruction itself as the continuation, and once the answer is handed off it
 * runs again and gives the result. Without files it gives the result at once. Its operands are temporaries or literals,
 * so both runs read the same values.
 */
export interface FileStoreInstruction extends InstructionBase {
  readonly kind: "fileStore";
  readonly call: FileStoreCall;
  /** The text, file, or value. */
  readonly value: ExpressionPlan;
  /**
   * For `fileFromBase64` and a conversion that takes a `default:`, which runs as the instructions after this one, as for
   * a `storeTemporary` with `defaultTemporary`: the temporary that receives whether the call needs it; `null` for the
   * others.
   */
  readonly defaultTemporary: number | null;
  /** The written `files:` of a conversion that takes it; `null` without one, which means `true`. */
  readonly files: ExpressionPlan | null;
  readonly destinationTemporary: number;
  /** For `fromJson`: the type it reads the JSON as (see `CallExpressionPlan.expected`). */
  readonly expected?: TypePlan;
}

/** The calls that lock and open text and stored files, which `lock` instructions run (V30 §13). */
export type LockCall = "encryptText" | "encryptFile" | "decryptText" | "decryptFile";

/**
 * `encryptText(text, ...)`, `encryptFile(file, ...)`, `decryptText(text, ..., default:)`, or
 * `decryptFile(file, ..., default:)` (V30 §13). It asks the Playroom to lock or open and waits, with the instruction
 * itself as the continuation; each answer is handed off and the instruction runs again with it, either to give the
 * result or to wait again, as while the Playroom's dialog asks the player. Its operands are temporaries or literals, so
 * every run reads the same values.
 */
export interface LockInstruction extends InstructionBase {
  readonly kind: "lock";
  readonly call: LockCall;
  /** The text, Base64 lock, or stored file. */
  readonly value: ExpressionPlan;
  /**
   * The written `password:`: text, or for an encrypt call also `true` or `false`; `null` without one, also when it is a
   * password field.
   */
  readonly password: ExpressionPlan | null;
  /**
   * `password: askPassword(...)` written directly: the Playroom's password field asks for the password, with this
   * `hint:` or none, after the question was said in the evaluation order of the arguments. `null` otherwise.
   */
  readonly passwordField: { readonly hint: ExpressionPlan | null } | null;
  /** The written `publicKey:` of an encrypt call, a public key, a list of them, `true`, or `false`; `null` without one. */
  readonly publicKey: ExpressionPlan | null;
  /** The written `key:` of a decrypt call, the unlock key sent back for a public key opener, or `null`. */
  readonly key: ExpressionPlan | null;
  /**
   * The written `timeLock:` of an encrypt call, a moment, `true`, or `false`; `null` without one. An encrypt call writes
   * every opener or none, and none means that the player chooses each.
   */
  readonly timeLock: ExpressionPlan | null;
  /**
   * For a decrypt call, whose `default:` runs as the instructions after this one, as for a `storeTemporary` with
   * `defaultTemporary`: the temporary that receives whether the call needs it; `null` for an encrypt call.
   */
  readonly defaultTemporary: number | null;
  readonly destinationTemporary: number;
}

export interface ExitInstruction extends InstructionBase {
  readonly kind: "exit";
}

/**
 * `goto label`: leaves the current function, handler, loop, and block, abandons an interrupted action, and continues at
 * `target`, a label of the same file's root region.
 */
export interface GotoInstruction extends InstructionBase {
  readonly kind: "goto";
  readonly target: number;
}

/** A file and where it starts: its entry. */
export interface PlanDestination {
  readonly file: number;
  readonly target: number;
}

/** A glob target: each time it runs, one draw from the session random generator picks one of `pick`. */
export interface PlanPick {
  readonly pick: readonly PlanDestination[];
}

export type PlanTransferDestination = PlanDestination | PlanPick;

/** What a target names that is not there yet; `empty` is a file that runs nothing. */
export const MISSING_KINDS = ["file", "pattern", "label", "empty"] as const;

/** A scene that the project does not have yet, by the name the source gives it (ADR 0022 §4.5). */
export interface PlanMissing {
  readonly what: (typeof MISSING_KINDS)[number];
  readonly name: string;
}

/** A target that is not there yet: a play that gets here stops. */
export interface PlanMissingDestination {
  readonly missing: PlanMissing;
}

/**
 * A computed target, such as `goto (next)`: each time it runs, `value` evaluates to a script reference, which names the
 * destination by its path.
 */
export interface PlanComputedDestination {
  readonly value: ExpressionPlan;
}

/**
 * `goto` or `call` naming a file: starts `destination` at its entry with fresh top-level variables. A `goto` leaves the
 * current file like a `goto label`; a `call` continues after it once that file reaches `end`. At a missing destination
 * the play stops before anything is left or entered.
 */
export interface TransferInstruction extends InstructionBase {
  readonly kind: "transfer";
  readonly mode: "goto" | "call";
  readonly destination: PlanTransferDestination | PlanComputedDestination | PlanMissingDestination;
}

/** `end`, and the end the compiler adds after the last statement of a file's root region. */
export interface EndInstruction extends InstructionBase {
  readonly kind: "end";
}

export interface PlannedProperty {
  readonly name: string;
  readonly value: ExpressionPlan;
  readonly span: PlanSourceLocation;
}

export type AssignmentTargetPlan =
  IdentifierExpressionPlan | PropertyExpressionPlan | IndexExpressionPlan;

export type ExpressionPlan =
  | LiteralExpressionPlan
  | RegexExpressionPlan
  | DurationExpressionPlan
  | CalendarDurationExpressionPlan
  | IdentifierExpressionPlan
  | DebugModeExpressionPlan
  | PlayerProfileFieldExpressionPlan
  | ListExpressionPlan
  | ObjectExpressionPlan
  | SetExpressionPlan
  | DictExpressionPlan
  | GroupExpressionPlan
  | TemplateExpressionPlan
  | PropertyExpressionPlan
  | IndexExpressionPlan
  | CallExpressionPlan
  | UnaryExpressionPlan
  | UnitExpressionPlan
  | AngleUnitExpressionPlan
  | BinaryExpressionPlan
  | RangeExpressionPlan
  | TemporaryExpressionPlan
  | PreparedReferenceExpressionPlan
  | StorageLoadExpressionPlan
  | TagQueryExpressionPlan
  | TypeTestExpressionPlan
  | TestedPathExpressionPlan
  | FixedExpressionPlan;

interface ExpressionPlanBase {
  readonly cellCheck?: TypeCheckPlan;
  readonly span: PlanSourceLocation;
}

export interface LiteralExpressionPlan extends ExpressionPlanBase {
  readonly kind: "literal";
  readonly value: string | number | boolean | null;
}

/** The value at `index` of the plan's `fixed`, as if worked out where this stands: no use sees another's. */
export interface FixedExpressionPlan extends ExpressionPlanBase {
  readonly kind: "fixed";
  readonly index: number;
}

/** A regex literal (V30 §8): its pattern and its flags, valid and in canonical order, as a regex value holds them. */
export interface RegexExpressionPlan extends ExpressionPlanBase {
  readonly kind: "regex";
  readonly source: string;
  readonly flags: string;
}

/** An exact duration literal, in milliseconds. */
export interface DurationExpressionPlan extends ExpressionPlanBase {
  readonly kind: "duration";
  readonly milliseconds: WholeMilliseconds;
}

/** A calendar duration literal, already normalized: whole calendar months and days, and whole exact milliseconds. */
export interface CalendarDurationExpressionPlan extends ExpressionPlanBase {
  readonly kind: "calendarDuration";
  readonly months: number;
  readonly days: number;
  readonly milliseconds: WholeMilliseconds;
}

export interface IdentifierExpressionPlan extends ExpressionPlanBase {
  readonly kind: "identifier";
  readonly name: string;
}

/** A read of the protected `debugMode`: the session's current Debug state, which the host sets (`setDebugMode`). */
export interface DebugModeExpressionPlan extends ExpressionPlanBase {
  readonly kind: "debugMode";
}

/** A read of a person field of the player profile, which the host gives at the start (V30 §37). */
export interface PlayerProfileFieldExpressionPlan extends ExpressionPlanBase {
  readonly kind: "playerProfileField";
  readonly name: string;
}

export interface TemporaryExpressionPlan extends ExpressionPlanBase {
  readonly kind: "temporary";
  readonly temporaryId: number;
}

/**
 * `load <key>, default: <value>`: the default is evaluated only when the key is absent, or holds a value that does not
 * fit `type`, the load's type (V30 §25). `null` default: a default that runs instructions follows the load; `null`
 * type: a load that checks nothing.
 */
export interface StorageLoadExpressionPlan extends ExpressionPlanBase {
  readonly kind: "storageLoad";
  readonly key: ExpressionPlan;
  readonly default: ExpressionPlan | null;
  readonly type: TypePlan | null;
  /**
   * With a `type`: a stored value is read by field, and one the runtime's reader can repair is repaired instead of
   * replaced (ADR 0021 rule 6.5): each missing or wrong field, and each element of another kind, takes the default's,
   * with `TSW016` naming it, and the stored value stays as it is. Only the coarse core emits it.
   */
  readonly repair?: true;
}

/**
 * `showImage tagged …` (one random match) or `findImages(…)` (every match, in catalog order) over the plan's images.
 * The operands are evaluated once, in order, before any image is matched; each `tagCompare` and `tagList` step reads
 * the next one. A random pick draws once from the session random generator.
 */
export interface TagQueryExpressionPlan extends ExpressionPlanBase {
  readonly kind: "tagQuery";
  /** Images give their paths; scripts give script references to the files, entered at their top. */
  readonly catalog: "images" | "scripts";
  /** A script query's `from:` path or glob, which limits the candidate files; `null` for all of them. */
  readonly from: string | null;
  readonly select: "random" | "list";
  readonly operands: readonly ExpressionPlan[];
  /** The query in postfix order; without steps every image matches. */
  readonly steps: readonly TagQueryStepPlan[];
}

export type TagQueryStepPlan =
  | { readonly kind: "tag"; readonly name: string; readonly lastingId?: string }
  | {
      readonly kind: "tagCompare";
      readonly name: string;
      readonly lastingId?: string;
      readonly operator: "==" | "!=" | "<" | "<=" | ">" | ">=";
    }
  | { readonly kind: "tagList"; readonly option: "all" | "none" | "any" }
  | { readonly kind: "and" | "or" | "not" };

/**
 * A check that a value the compiler cannot know fits the type of the place that receives it (ADR 0021 rule 1.7). It
 * runs after the value is evaluated and before it is stored, and fails with `TSR058`.
 */
export interface TypeCheckPlan {
  readonly type: TypePlan;
  /** The receiving place as the message names it, such as `'count'` or `an element of 'items'`. */
  readonly place: string;
}

/**
 * A list `add`'s or `addAll`'s check on a receiver whose items settle its element type when the script runs (#3706,
 * V30 §§11, 12): each added item also fits the kinds the list's earlier items and the batch's earlier items settled, a
 * `null` settling nothing and fitting anywhere, a whole and a non-whole number alike. `type`, where present, is a check
 * the item owes besides, made first. Fails with `TSR058`.
 */
export interface AddCheckPlan {
  readonly place: string;
  readonly first: true;
  readonly type?: TypePlan;
}

/**
 * A check of a part of a stored value whose whole the compiler leaves unchecked (#1224): where a variable holds data from
 * outside the script, a property or an element below it may still have a type, such as one a store into it gave. After
 * the store's own check, the runtime follows `path` through the stored value, a property where an object has it and
 * every element of a list or set or value of a dict, and checks each value it reaches against `type` as
 * {@link TypeCheckPlan} does; a value without the part passes. A store's part checks are executed in order, and none
 * repeats another's path and type. Only the coarse core emits it.
 */
export interface PartCheckPlan {
  readonly path: readonly PartStep[];
  readonly type: TypePlan;
  /** The part as the message names it, such as `'copy.open'`. */
  readonly place: string;
}

/** A step of {@link PartCheckPlan.path}: an object's property, or the elements of a list or set or values of a dict. */
export type PartStep = { readonly property: string } | { readonly element: true };

/**
 * The checked part of a type. A list, set, or dict with a `null` element accepts any elements or values, and an object
 * checks only the listed properties that the value has; the parts the compiler does not know are left out.
 */
export type TypePlan =
  | { readonly kind: TypePlanName }
  | { readonly kind: "list" | "set" | "dict"; readonly element: TypePlan | null }
  | {
      readonly kind: "object";
      readonly properties: readonly TypePropertyPlan[];
      /**
       * In the type a typed `fromJson` or `load` reads its value as, at each level of a written `object` (#1223): a JSON
       * object keeps its other keys, as a stored object always does, instead of leaving them out. Only the coarse core
       * emits it; a type check, which checks only the listed properties a value has, ignores it.
       */
      readonly keepExtra?: true;
    }
  | { readonly kind: "union"; readonly members: readonly TypePlan[] };

/** The types a plan names without parts: every kind of value but collections and objects, and `never`. */
export type TypePlanName = ScalarKind | PlainKind | "never";

export interface TypePropertyPlan {
  readonly name: string;
  readonly type: TypePlan;
  /**
   * In the type a typed `fromJson` or `load` reads its value as, what the core proved of the records that reach this
   * place (ADR 0021 rule 1.4): one may lack the property (`maybeAbsent`), or it did not prove whether every one has it
   * (`unproved`); absent, every one has it. A type check ignores it, as it ignores `keepExtra`.
   */
  readonly presence?: "maybeAbsent" | "unproved";
}

/**
 * The object type by which a reading as `type` repairs a record per field (ADR 0021 rules 2.6 and 6.5): the type itself,
 * or a union's object member, as an `object?`'s (#1223); `undefined` for any other type.
 */
export function repairedObject(type: TypePlan): Extract<TypePlan, { kind: "object" }> | undefined {
  if (type.kind === "object") return type;
  if (type.kind !== "union") return undefined;
  const member = type.members.find((candidate) => candidate.kind === "object");
  return member?.kind === "object" ? member : undefined;
}

export interface PreparedReferenceExpressionPlan extends ExpressionPlanBase {
  readonly kind: "preparedReference";
  readonly temporaryId: number;
}

export interface ListExpressionPlan extends ExpressionPlanBase {
  readonly kind: "list";
  readonly elements: readonly ExpressionPlan[];
}

export interface ObjectExpressionPlan extends ExpressionPlanBase {
  readonly kind: "object";
  readonly properties: readonly PlannedProperty[];
}

export interface SetExpressionPlan extends ExpressionPlanBase {
  readonly kind: "set";
  readonly elements: readonly ExpressionPlan[];
}

/** `dict{ ... }`: each entry's key, which must be text, is evaluated before its value, in source order. */
export interface DictExpressionPlan extends ExpressionPlanBase {
  readonly kind: "dict";
  readonly entries: readonly DictEntryPlan[];
}

export interface DictEntryPlan {
  readonly key: ExpressionPlan;
  readonly value: ExpressionPlan;
  readonly span: PlanSourceLocation;
}

export interface GroupExpressionPlan extends ExpressionPlanBase {
  readonly kind: "group";
  readonly expression: ExpressionPlan;
}

export type TemplatePartPlan =
  | { readonly kind: "text"; readonly value: string; readonly span: PlanSourceLocation }
  | {
      readonly kind: "expression";
      readonly expression: ExpressionPlan;
      readonly span: PlanSourceLocation;
    };

export interface TemplateExpressionPlan extends ExpressionPlanBase {
  readonly kind: "template";
  readonly parts: readonly TemplatePartPlan[];
}

export interface PropertyExpressionPlan extends ExpressionPlanBase {
  readonly kind: "property";
  readonly object: ExpressionPlan;
  readonly name: string;
}

export interface IndexExpressionPlan extends ExpressionPlanBase {
  readonly kind: "index";
  readonly object: ExpressionPlan;
  readonly index: ExpressionPlan;
}

export type ArgumentPlan =
  | {
      readonly kind: "positional";
      readonly value: ExpressionPlan;
      readonly span: PlanSourceLocation;
    }
  | {
      readonly kind: "named";
      readonly name: string;
      readonly value: ExpressionPlan;
      readonly span: PlanSourceLocation;
    };

export interface CallExpressionPlan extends ExpressionPlanBase {
  readonly kind: "call";
  readonly callee: ExpressionPlan;
  /**
   * The arguments, which run in written order before the call, except a `default:` that runs only when the call needs
   * it (see `lazyDefaultArgumentIndex`).
   */
  readonly arguments: readonly ArgumentPlan[];
  /**
   * For a list or set `add` and a list `addAll`, the check of each added element, a list's an ordinary check or an
   * `AddCheckPlan`; for a list or dict `get`, the check of its `default:` when it is used.
   */
  readonly typeCheck?: TypeCheckPlan | AddCheckPlan;
  /**
   * For a `get`: on a list, an index that is not a whole number fails with `TSR024` instead of selecting the default; a
   * whole number the list does not have still selects it. Only the coarse core emits it.
   */
  readonly indexCheck?: true;
  /** For a call with a `default:`: its check, as `BinaryExpressionPlan.fallbackCheck` describes it. */
  readonly fallbackCheck?: TypeCheckPlan;
  /** For a method that changes its receiver, as `AssignInstruction.constantWrite`, once its arguments have run. */
  readonly constantWrite?: ConstantWrite;
  /**
   * For `fromJson`: the type it reads the JSON as (ADR 0021 rule 2.6). JSON of another kind gives the default, with
   * `TSW020`; an object type, also a union's object member, reads a JSON object as an object of its properties, each
   * missing or wrong one taken from the default, with `TSW020` naming it, and the JSON's other keys left out unless the
   * type keeps them (`keepExtra`). Only the coarse core emits it.
   */
  readonly expected?: TypePlan;
}

/** `value is T` or `value is not T`: whether the value fits the type, by the matcher of the runtime type checks. */
export interface TypeTestExpressionPlan extends ExpressionPlanBase {
  readonly kind: "typeTest";
  readonly value: ExpressionPlan;
  readonly type: TypePlan;
  readonly negated: boolean;
}

/** The value a tested path leads to, or `null` where a step of it finds nothing (`tested-paths.ts`). */
export interface TestedPathExpressionPlan extends ExpressionPlanBase {
  readonly kind: "testedPath";
  readonly value: ExpressionPlan;
}

export interface UnaryExpressionPlan extends ExpressionPlanBase {
  readonly kind: "unary";
  readonly operator: "+" | "-" | "not";
  readonly operand: ExpressionPlan;
}

/**
 * A unit after a name, a member, a call, or parentheses: the number its operand gives, as a duration of that unit, or
 * a calendar duration after `calendar`.
 */
export type UnitExpressionPlan = ExpressionPlanBase & {
  readonly kind: "unit";
  readonly operand: ExpressionPlan;
} & UnitPlan;

export type UnitPlan =
  | { readonly calendar: false; readonly unit: DurationUnitPlan }
  | { readonly calendar: true; readonly unit: "d" | "w" | "mo" | "y" };

/** An angle unit after a number, `pi`, a name, a member, a call, or parentheses: the number its operand gives as an angle. */
export interface AngleUnitExpressionPlan extends ExpressionPlanBase {
  readonly kind: "angleUnit";
  readonly operand: ExpressionPlan;
  readonly unit: "deg" | "rad";
}

/**
 * `in` tests whether the left value is a number within the right range; only `switch` range cases compile to it.
 * `otherwise` gives the left value, or the right one when the left is `null`, and evaluates the right one only then.
 */
export interface BinaryExpressionPlan extends ExpressionPlanBase {
  readonly kind: "binary";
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
    | "in"
    | "otherwise";
  readonly left: ExpressionPlan;
  readonly right: ExpressionPlan;
  /**
   * For `otherwise`, the fallback's check where it is selected (ADR 0021 rule 7.1): a value other than `null` that does
   * not fit fails with `TSR058` at the fallback. On a call it checks the selected `default:` instead, in place of the
   * call's own check of a default. Only the coarse core emits it.
   */
  readonly fallbackCheck?: TypeCheckPlan;
}

export interface RangeExpressionPlan extends ExpressionPlanBase {
  readonly kind: "range";
  readonly start: ExpressionPlan;
  readonly end: ExpressionPlan;
  readonly inclusive: boolean;
}

/** The span of `main.tease`: the location of a plan-level fact that belongs to no single instruction. */
export function mainSourceSpan(plan: Pick<InstructionPlan, "files">): PlanSourceLocation {
  return plan.files[0]!.sourceSpan;
}

export type DeclarationKind = "declareGlobal" | "declareSpeaker";

/**
 * Whether an instruction, where there is one, declares something for the whole script before the story runs: a plan's, or
 * what a play's facts say of one.
 */
export function isDeclaration<Step extends { readonly kind: Instruction["kind"] } = Instruction>(
  step: Step | undefined,
): step is Extract<Step, { readonly kind: DeclarationKind }> {
  if (step === undefined) return false;
  const kind: Instruction["kind"] = step.kind;
  switch (kind) {
    case "declareGlobal":
    case "declareSpeaker":
      kind satisfies DeclarationKind;
      return true;
    case "setDefaultSpeaker":
    case "copyPlayerProfile":
    case "enterScope":
    case "leaveScope":
    case "declareBinding":
    case "prepareReference":
    case "validateAssignmentTarget":
    case "assign":
    case "validateCallReceiver":
    case "evaluate":
    case "jumpIfFalse":
    case "jump":
    case "loopStart":
    case "loopControl":
    case "storeTemporary":
    case "prepareSaySpeaker":
    case "prepareSayContextualSpeaker":
    case "prepareSayText":
    case "prepareInteractionSpeaker":
    case "clearTemporary":
    case "clearTemporaries":
    case "callFunction":
    case "bindSuppliedParameter":
    case "beginFunctionDefaults":
    case "prepareParameterDefault":
    case "bindDefaultParameter":
    case "enterFunctionBody":
    case "returnValue":
    case "returnVoid":
    case "say":
    case "wait":
    case "startTimer":
    case "showImage":
    case "showCamera":
    case "hideCamera":
    case "showPermanentButton":
    case "storageWrite":
    case "playMedia":
    case "stopAudio":
    case "interaction":
    case "capture":
    case "fileStore":
    case "lock":
    case "goto":
    case "transfer":
    case "end":
    case "exit":
      return false;
  }
  kind satisfies never;
  return false;
}

/**
 * The globals and speakers that the start of `main.tease` sets up, in order (ADR 0022 §6): the declarations its
 * instructions, `steps` from the first, begin with. Its entry is the instruction after them.
 */
export function startupDeclarations<
  Step extends { readonly kind: Instruction["kind"] } = Instruction,
>(
  steps: readonly (Step | undefined)[],
): readonly Extract<Step, { readonly kind: DeclarationKind }>[] {
  const declarations: Extract<Step, { readonly kind: DeclarationKind }>[] = [];
  for (const step of steps) {
    if (!isDeclaration(step)) break;
    declarations.push(step);
  }
  return declarations;
}

/**
 * The project file whose source the location of an instruction is in: the file whose block holds it, or for a start
 * value the file it comes from.
 */
export function instructionSourcePath(
  plan: Pick<InstructionPlan, "files"> & {
    readonly instructions: readonly (Instruction | undefined)[];
  },
  index: number,
): string {
  const instruction = plan.instructions[index];
  if (isDeclaration(instruction)) return plan.files[instruction.file]!.path;
  return (
    plan.files.find((file) => index >= file.startInstruction && index < file.endInstruction) ??
    plan.files[0]!
  ).path;
}
