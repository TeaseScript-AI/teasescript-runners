import type { DeveloperWarningCode } from "../../diagnostic-codes.js";
import { exactDurationMilliseconds } from "../values/temporal-operations.js";
import { rejectedColorTagWarnings, resolveMessagePresentation } from "../message-presentation.js";
import type { TemporalContext } from "../../temporal.js";
import {
  type InteractionAccessibleName,
  type InteractionChoiceOption,
  type InteractionTemporalKind,
  type InteractionUiPayload,
  type PreparedInteractionUiPayload,
  DEFAULT_EXPORT_FILE_NAME,
  DEFAULT_EXPORT_TITLE,
  DEFAULT_IMPORT_TITLE,
  DEFAULT_POPUP_BUTTON_TEXT,
} from "../../plan/model.js";
import { parseMessageMarkupWithRejections } from "../../message-markup.js";
import {
  isBlankTextAnswer,
  numberAnswerText,
  temporalAnswerText,
} from "../../interaction-answers.js";
import {
  boundedInteractionUtf8ByteLength,
  MAX_INTERACTION_AGGREGATE_UTF8_BYTES,
  MAX_INTERACTION_STRING_UTF8_BYTES,
} from "../../interaction-limits.js";
import { timeoutLengthMessage, timeoutSceneTimeMessage } from "../../delay-rules.js";
import { fault, ownFault } from "../errors.js";
import {
  type ParkedActions,
  assertEventSequenceCapacity,
  owedCompletionEvents,
  type OwingState,
  takeSequenceOwing,
} from "../operations/support.js";
import type { DeveloperWarningEvent, OutputSpeaker, SayEvent } from "../events.js";
import { cloneCapturedSerializableValue } from "../values/serializable-values.js";
import type { SerializableRuntimeValue } from "../../values/value-shapes.js";
import {
  type RuntimeSnapshot,
  type RuntimeSpeakerSnapshot,
  currentTemporalContext,
  MAX_RUNTIME_SESSION_TIME_MS,
  validSessionTime,
} from "../snapshot/state.js";
import {
  ACTION_COMPLETION_EVENTS,
  type InteractionActionCore,
  type RuntimeInteractionActionSnapshot,
  type RuntimeFormStateSnapshot,
} from "../actions/model.js";
import { choicesForm, materializeForm } from "../actions/form/materialize.js";
import { neverSent } from "../actions/form/submission.js";
import {
  cloneFormState,
  cloneFormUi,
  formRequestValue,
  formUiTexts,
} from "../actions/form/ui-state.js";
import {
  buttonTimeoutMilliseconds,
  cloneImageUi,
  imageRequestValue,
} from "../actions/interaction.js";
import {
  emptyImageFilterMessage,
  IMAGE_NO_SOURCE_MESSAGE,
  imageFilterTextProblem,
} from "../../image-input.js";
import { describeShownValue, wholeNumberFix, wholeNumberRule } from "../values/value-types.js";
import { conversionTo } from "../../conversions.js";
import { CHOICE_COMMANDS } from "../../ask-options.js";
import { ARGUMENT_KIND_RULES, argumentKindMessage } from "../../argument-kind-rules.js";
import {
  isDate,
  isDateTime,
  isAnyDuration,
  isList,
  isObject,
  isSpeakerReference,
  isTime,
} from "../../values/value-predicates.js";
import { fieldText } from "../values/value-text.js";
import {
  checkedChoices,
  expandChoiceOptions,
  preselectedChoice,
} from "../actions/choice-options.js";
import { buttonFace, buttonValues } from "../actions/buttons.js";
import { cloneInteractionChoiceValue } from "../../choice-values.js";
import { describeValue, valueKindOf } from "../../values/value-kinds.js";
import { durationFix } from "./support.js";
import { type SourceSpan } from "../expression-rules/support.js";
import { emitSay } from "./say.js";
import { copySpan } from "../../plan/source-location.js";

// Interactions: the speaker of an ask or button, and the request that opens it with its UI and time limit.

/** The presentation a form's prose takes: prose, with the asking speaker's prose defaults. */
const PROSE_PRESENTATION: SerializableRuntimeValue = Object.freeze({
  kind: "object",
  properties: [{ name: "kind", value: "prose" }],
});

/**
 * A form's descriptions and outro, `prose`, said by its asking `speaker` as one prose message as it opens, after its
 * question, as the `interaction` instruction says them; `output` prepares the speaker's output. Each colour that
 * falls back warns before it (`TSW021`): the presentation's, then the markup's (#5294). Without room for its events and
 * the request's beside what is owed it fails (`TSR051`), after at most a speaker's `TSW001` has taken one (#5357).
 */
export function sayFormProse(
  state: OwingState & Pick<RuntimeSnapshot, "nextEventSequence">,
  parked: ParkedActions,
  events: { push(event: SayEvent | DeveloperWarningEvent): number },
  span: SourceSpan,
  speaker: RuntimeSpeakerSnapshot | null,
  prose: string,
  output: (speaker: RuntimeSpeakerSnapshot) => OutputSpeaker,
): void {
  const owed = owedCompletionEvents(state, parked);
  assertEventSequenceCapacity(state, owed + INTERACTION_EVENTS + 1, span);
  const shownSpeaker = speaker === null ? null : output(speaker);
  const warnings: string[] = [];
  const presentation = resolveMessagePresentation(
    PROSE_PRESENTATION,
    speaker,
    copySpan(span),
    (message) => warnings.push(message),
  );
  const { markup: content, rejected } = parseMessageMarkupWithRejections(prose);
  for (const message of rejectedColorTagWarnings(rejected)) warnings.push(message);
  assertEventSequenceCapacity(state, owed + INTERACTION_EVENTS + 1 + warnings.length, span);
  for (const message of warnings)
    events.push(
      Object.freeze({
        kind: "developerWarning",
        sequence: takeSequenceOwing(state, owed),
        severity: "warning",
        code: "TSW021",
        message,
        span: copySpan(span),
      } satisfies DeveloperWarningEvent),
    );
  emitSay(state, parked, events, span, shownSpeaker, content, content.visibleText, presentation);
}

/**
 * The speaker of a prepared interaction, as `prepareInteractionSpeaker` finds it: the one the plan names (`named`), else
 * the contextual speaker, else the default one (`withId`), else none.
 */
export function interactionSpeakerOf(
  name: string | null,
  state: Pick<RuntimeSnapshot, "contextualSpeaker" | "defaultSpeaker">,
  named: (name: string) => RuntimeSpeakerSnapshot,
  withId: (id: number) => RuntimeSpeakerSnapshot,
): RuntimeSpeakerSnapshot | null {
  return name !== null
    ? named(name)
    : state.contextualSpeaker !== null
      ? withId(state.contextualSpeaker)
      : state.defaultSpeaker !== null
        ? withId(state.defaultSpeaker)
        : null;
}

/** The events an interaction's request needs room for: the request and its completion events. */
const INTERACTION_EVENTS = 1 + ACTION_COMPLETION_EVENTS.interaction;

/** What an interaction opens with, found once its action number and its events' room are checked. */
export interface OpenedInteraction {
  readonly speakerId: number | null;
  readonly ui: InteractionUiPayload;
  readonly timeoutMs: number | null;
  /** A form's starting answers. */
  readonly form?: RuntimeFormStateSnapshot;
  /** Writes what opening it staged, once its action is built and before its request's sequence is taken. */
  readonly commit?: () => void;
}

/** The fields an interaction's request reads and writes of a session's state, whose actions keep their events' room. */
export type InteractionRequestState = OwingState &
  Pick<RuntimeSnapshot, "nextActionId" | "nextEventSequence" | "currentSessionTimeMs">;

/**
 * An interaction's request on any session's state, as the `interaction` instruction makes it: an action number left
 * and room for the request and its completion events (`TSR051` at `span`); then `open()`, which finds its speaker, UI
 * and time limit and may fail or append events; then the action, frozen, `owner`'s fields after its number, and the
 * request's sequence, leaving room for the completions of the state's actions and of `parked`.
 */
export function requestInteraction<Owner extends object>(
  state: InteractionRequestState,
  instruction: Pick<InteractionActionCore, "interactionKind" | "expectedResult" | "target">,
  owner: Owner,
  parked: ParkedActions,
  span: SourceSpan,
  open: () => OpenedInteraction,
): InteractionActionCore & Owner {
  if (!Number.isSafeInteger(state.nextActionId) || state.nextActionId >= Number.MAX_SAFE_INTEGER) {
    throw ownFault("TSR051", "The session has used up its action numbers.", span);
  }
  assertEventSequenceCapacity(state, INTERACTION_EVENTS, span);
  const opened = open();
  const sequence = state.nextEventSequence;
  const head: Pick<InteractionActionCore, "kind" | "interactionKind" | "actionId"> = {
    kind: "interaction",
    interactionKind: instruction.interactionKind,
    actionId: state.nextActionId,
  };
  // The action owns its copies of the UI opened, and of a form's answers and raw editor text.
  const tail: Omit<InteractionActionCore, "kind" | "interactionKind" | "actionId"> = {
    expectedResult: instruction.expectedResult,
    target: instruction.target,
    speakerId: opened.speakerId,
    ui: cloneInteractionUi(opened.ui),
    createdAtMs: state.currentSessionTimeMs,
    timeoutMs: opened.timeoutMs,
    requestEventSequence: sequence,
    ...(opened.form === undefined ? {} : { form: cloneFormState(opened.form) }),
    ...(instruction.interactionKind === "import" ? { importDraft: null } : {}),
  };
  // The owner's fields stand after the action number, as a snapshot's record orders them.
  const action: InteractionActionCore & Owner = Object.assign({}, head, owner, tail);
  Object.freeze(action);
  opened.commit?.();
  const committedSequence = takeSequenceOwing(state, owedCompletionEvents(state, parked));
  if (committedSequence !== sequence) {
    throw new Error("Interaction event-sequence staging drifted unexpectedly.");
  }
  state.nextActionId += 1;
  return action;
}

/** A copy of an interaction's record, which its `actionRequested` event holds so that it is not the state's own. */
export function copiedInteraction<A extends InteractionActionCore>(action: A): A {
  return {
    ...action,
    ui: cloneInteractionUi(action.ui),
    ...(action.form === undefined ? {} : { form: cloneFormState(action.form) }),
  };
}

/** The speaker a prepared interaction's speaker value names (`withId`), or none for `null`; any other value is `TSR053`. */
export function interactionSpeakerFrom(
  prepared: SerializableRuntimeValue,
  withId: (id: number) => RuntimeSpeakerSnapshot,
  span: SourceSpan,
): RuntimeSpeakerSnapshot | null {
  if (prepared === null) return null;
  if (!isSpeakerReference(prepared)) {
    throw ownFault("TSR053", "The prepared speaker of an interaction is invalid.", span);
  }
  return withId(prepared.speakerId);
}

/** What a prepared interaction opens with: its UI, what opening it stages, and its time limit. */
export interface OpenedPreparedInteraction extends MaterializedInteractionUi {
  readonly timeoutMs: number | null;
}

/**
 * A prepared interaction's opening after its speaker, as the `interaction` instruction opens one: its UI from its
 * operands, each read by `read` from the temporary ID the plan's descriptor gives, then a button's time limit from its
 * operand or a form's from its UI, then a developer warning where opening its UI gives one, its sequence
 * `warnings.sequence()`'s. A fault leaves the state as it was, apart from the read operands.
 */
export function openPreparedInteraction(
  state: Pick<RuntimeSnapshot, "temporalCaptures" | "currentSessionTimeMs" | "nextEventSequence">,
  prepared: PreparedInteractionUiPayload,
  read: (temporaryId: number) => SerializableRuntimeValue,
  span: SourceSpan,
  warnings: { push(event: DeveloperWarningEvent): void; sequence(): number },
): OpenedPreparedInteraction {
  const materialized = materializeInteractionUi(
    prepared,
    read,
    currentTemporalContext(state),
    span,
  );
  const timeoutMs =
    prepared.kind === "button" && prepared.timeoutTemporary !== undefined
      ? buttonTimeoutMs(read(prepared.timeoutTemporary), state, span)
      : materialized.ui.kind === "form" && materialized.ui.timeout !== null
        ? reachableTimeoutMs("askForm", materialized.ui.timeout.milliseconds, state, span)
        : null;
  if (materialized.warning !== undefined) {
    assertEventSequenceCapacity(state, INTERACTION_EVENTS + 1, span);
    warnings.push(
      Object.freeze({
        kind: "developerWarning",
        sequence: warnings.sequence(),
        severity: "warning",
        code: materialized.warning.code,
        message: materialized.warning.message,
        span: copySpan(span),
      } satisfies DeveloperWarningEvent),
    );
  }
  return { ...materialized, timeoutMs };
}

interface MaterializedInteractionUi {
  readonly ui: InteractionUiPayload;
  /** A form's starting answers. */
  readonly form?: RuntimeFormStateSnapshot;
  /** The prose a form's speaker says as it opens. */
  readonly prose?: string;
  /** A developer warning about how it opens, such as a `prefill:` that no button's value matches. */
  readonly warning?: { readonly code: DeveloperWarningCode; readonly message: string };
  readonly stagedWrites: readonly {
    readonly temporaryId: number;
    readonly value: SerializableRuntimeValue;
  }[];
}

function materializeInteractionUi(
  prepared: PreparedInteractionUiPayload,
  readValue: (temporaryId: number) => SerializableRuntimeValue,
  temporalContext: TemporalContext,
  span: SourceSpan,
): MaterializedInteractionUi {
  const stagedWrites: Array<{
    readonly temporaryId: number;
    readonly value: SerializableRuntimeValue;
  }> = [];
  const read = (temporaryId: number) => ({ id: temporaryId, value: readValue(temporaryId) });
  const readText = (temporaryId: number): string => {
    const temporary = read(temporaryId);
    const text = fieldText(temporary.value, span, temporalContext);
    stagedWrites.push({ temporaryId: temporary.id, value: text });
    return text;
  };

  let ui: InteractionUiPayload;
  let form: RuntimeFormStateSnapshot | undefined;
  let prose: string | undefined;
  let warning: MaterializedInteractionUi["warning"];
  if (prepared.kind === "button") {
    const beside = prepared.backgroundTemporary;
    const face = buttonFace(
      buttonValues(
        "showButton",
        readValue(prepared.textTemporary),
        beside === undefined ? undefined : readValue(beside),
        span,
      ),
      span,
      temporalContext,
    );
    stagedWrites.push({ temporaryId: prepared.textTemporary, value: face.text });
    ui = { kind: "button", ...face, accessibleName: prepared.accessibleName };
  } else if (prepared.kind === "popup") {
    ui = {
      kind: "popup",
      message: readText(prepared.messageTemporary),
      buttonText:
        prepared.buttonTextTemporary === undefined
          ? DEFAULT_POPUP_BUTTON_TEXT
          : readText(prepared.buttonTextTemporary),
      accessibleName: prepared.accessibleName,
    };
  } else if (prepared.kind === "export") {
    // The text and the file name are taken as they are, so only text is either.
    const text = read(prepared.textTemporary).value;
    if (typeof text !== "string")
      throw fault(
        "TSR050",
        `exportText needs its text as text (string), but this is ${describeShownValue(text)}.`,
        span,
      );
    const fileName =
      prepared.fileNameTemporary === undefined
        ? DEFAULT_EXPORT_FILE_NAME
        : read(prepared.fileNameTemporary).value;
    if (typeof fileName !== "string")
      throw fault(
        "TSR050",
        `'fileName:' of exportText takes text (string), but this is ${describeShownValue(fileName)}.`,
        span,
      );
    ui = {
      kind: "export",
      text,
      title:
        prepared.titleTemporary === undefined
          ? DEFAULT_EXPORT_TITLE
          : readText(prepared.titleTemporary),
      fileName,
      accessibleName: prepared.accessibleName,
    };
  } else if (prepared.kind === "import") {
    const title =
      prepared.titleTemporary === undefined
        ? DEFAULT_IMPORT_TITLE
        : readText(prepared.titleTemporary);
    let prefill: string | undefined;
    if (prepared.prefillTemporary !== undefined) {
      const temporary = read(prepared.prefillTemporary);
      if (!isEmptyPrefill(temporary.value))
        prefill = interactionPrefill("import", temporary.value, span);
      stagedWrites.push({ temporaryId: temporary.id, value: prefill ?? null });
    }
    ui = {
      kind: "import",
      title,
      ...(prefill === undefined ? {} : { prefill }),
      accessibleName: prepared.accessibleName,
    };
  } else if (prepared.kind === "text" || prepared.kind === "number") {
    const hint = prepared.hintTemporary === null ? null : readText(prepared.hintTemporary);
    let prefill: string | undefined;
    const integer = prepared.kind === "number" && prepared.integer === true;
    if (prepared.prefillTemporary !== undefined) {
      const temporary = read(prepared.prefillTemporary);
      if (!isEmptyPrefill(temporary.value))
        prefill = interactionPrefill(integer ? "integer" : prepared.kind, temporary.value, span);
      stagedWrites.push({ temporaryId: temporary.id, value: prefill ?? null });
    }
    ui = {
      kind: prepared.kind,
      hint,
      ...(prefill === undefined ? {} : { prefill }),
      ...(integer ? { integer: true as const } : {}),
      accessibleName: prepared.accessibleName,
    };
  } else if (prepared.kind === "password") {
    ui = {
      kind: "password",
      hint: prepared.hintTemporary === null ? null : readText(prepared.hintTemporary),
      accessibleName: prepared.accessibleName,
    };
  } else if (prepared.kind === "temporal") {
    const hint = prepared.hintTemporary === null ? null : readText(prepared.hintTemporary);
    let prefill: string | undefined;
    if (prepared.prefillTemporary !== undefined) {
      const temporary = read(prepared.prefillTemporary);
      if (!isEmptyPrefill(temporary.value))
        prefill = temporalPrefill(prepared.temporalKind, temporary.value, span);
      stagedWrites.push({ temporaryId: temporary.id, value: prefill ?? null });
    }
    ui = {
      kind: "temporal",
      temporalKind: prepared.temporalKind,
      hint,
      ...(prefill === undefined ? {} : { prefill }),
      accessibleName: prepared.accessibleName,
    };
  } else if (prepared.kind === "image") {
    const request = read(prepared.requestTemporary);
    const image = imageInteractionUi(request.value, prepared.accessibleName, temporalContext, span);
    // The request keeps what it shows, so a restore can check the open request against it.
    stagedWrites.push({ temporaryId: request.id, value: imageRequestValue(image) });
    ui = image;
  } else if (prepared.kind === "form") {
    const request = read(prepared.requestTemporary);
    const materialized = materializeForm(
      request.value,
      prepared.shape,
      prepared.accessibleName,
      temporalContext,
      span,
    );
    // Like an image request, the request keeps the definition, so a restore can check the open form against it.
    stagedWrites.push({ temporaryId: request.id, value: formRequestValue(materialized.ui) });
    ui = materialized.ui;
    form = materialized.state;
    prose = materialized.prose ?? undefined;
  } else {
    const source = read(prepared.optionsTemporary);
    if (!isList(source.value) || source.value.items.length !== prepared.values.length) {
      throw ownFault(
        "TSR053",
        "The prepared options of a choice do not match the options written in the script.",
        span,
      );
    }
    const options = expandChoiceOptions(
      CHOICE_COMMANDS[prepared.kind],
      source.value.items,
      prepared.values,
      temporalContext,
      span,
    );
    if (prepared.kind === "choices") {
      const { prefillTemporary } = prepared;
      const prefill = prefillTemporary === undefined ? null : read(prefillTemporary).value;
      const { checked, unknown } = checkedChoices(options, checkedValues(prefill, span));
      ({ ui, form } = choicesForm(options, checked, prepared.accessibleName));
      if (unknown.length > 0)
        warning = { code: "TSW017", message: uncheckedMessage(options, unknown) };
    } else {
      let preselected: number | null | undefined = null;
      if (prepared.prefillTemporary !== undefined && prepared.booleanPrefill === true) {
        // Yes/no buttons: true or false preselects its button, and null or blank text none, as for an ask's prefill.
        const prefill = read(prepared.prefillTemporary).value;
        if (typeof prefill === "boolean") preselected = preselectedChoice(options, prefill);
        else if (prefill !== null && !(typeof prefill === "string" && isBlankTextAnswer(prefill)))
          throw fault(
            "TSR052",
            `The prefill of the default yes/no buttons must be true or false, not ${describeValue(prefill)}.`,
            span,
          );
      } else if (prepared.prefillTemporary !== undefined) {
        const prefill = read(prepared.prefillTemporary).value;
        preselected = preselectedChoice(options, prefill);
        // A value no button has preselects none; the script goes on, and Debug shows why (owner decision, 2026-10-08).
        if (preselected === undefined)
          warning = {
            code: "TSW017",
            message: `No button has the prefill value (${prefillNotation(prefill)}), so none is preselected.${textAsValueHint(options, [prefill])}`,
          };
      }
      ui = {
        kind: "choice",
        options,
        ...(typeof preselected === "number" ? { preselected } : {}),
        accessibleName: prepared.accessibleName,
      };
    }
  }

  assertInteractionUiLimits(ui, span);
  return Object.freeze({
    ui,
    ...(form === undefined ? {} : { form }),
    ...(prose === undefined ? {} : { prose }),
    ...(warning === undefined ? {} : { warning }),
    stagedWrites: Object.freeze(
      stagedWrites.map((staged) =>
        Object.freeze({
          temporaryId: staged.temporaryId,
          value: cloneCapturedSerializableValue(staged.value),
        }),
      ),
    ),
  });
}

/** The values that the `prefill:` of `askChoices` lists; `null` lists none, as a `load` of a first play gives it. */
function checkedValues(
  prefill: SerializableRuntimeValue,
  span: SourceSpan,
): readonly SerializableRuntimeValue[] {
  if (prefill === null) return [];
  if (isList(prefill)) return prefill.items;
  throw fault(
    "TSR052",
    argumentKindMessage(ARGUMENT_KIND_RULES["askChoices.prefill"], [valueKindOf(prefill)]),
    span,
  );
}

/** How many prefill values a warning names. */
const NAMED_PREFILLS = 3;

/** The warning (`TSW017`) about the `prefill:` values of `askChoices` that no button has, `unknown`. */
function uncheckedMessage(
  options: readonly InteractionChoiceOption[],
  unknown: readonly SerializableRuntimeValue[],
): string {
  const named = unknown.slice(0, NAMED_PREFILLS).map(prefillNotation).join(", ");
  const more = unknown.length - NAMED_PREFILLS;
  const which =
    unknown.length === 1
      ? `the prefill value (${named}), so it checks`
      : `these prefill values (${named}${more > 0 ? ` and ${more} more` : ""}), so they check`;
  return `No button has ${which} nothing.${textAsValueHint(options, unknown)}`;
}

/** The likely mistake in a prefill that no button has: the text of a button whose value differs. */
function textAsValueHint(
  options: readonly InteractionChoiceOption[],
  unknown: readonly SerializableRuntimeValue[],
): string {
  const texts = new Set(options.map((option) => option.text));
  return unknown.some((value) => typeof value === "string" && texts.has(value))
    ? " 'prefill:' gives a button's value, not its text."
    : "";
}

/** A `prefill:` value as a warning shows it: a text in quotes, a number or boolean as written, or else its kind. */
function prefillNotation(value: SerializableRuntimeValue): string {
  if (typeof value === "string") return JSON.stringify(value);
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return describeValue(value);
}

/**
 * A prefill that is `null` or blank text when the field opens prefills nothing (V30 §20), such as a `load` of a key a
 * first play has not saved yet. Its temporary then holds `null`, which checkpoint validation reads as no prefill.
 */
function isEmptyPrefill(value: SerializableRuntimeValue): boolean {
  return value === null || (typeof value === "string" && isBlankTextAnswer(value));
}

/**
 * The request of `askImage`, from its written arguments in source order: the message as text, sources that default to
 * true and are not both off, `allowSkip:`, which defaults to false, and `types:` and `mime:` lists of valid texts.
 */
function imageInteractionUi(
  value: SerializableRuntimeValue,
  accessibleName: InteractionAccessibleName,
  temporalContext: TemporalContext,
  span: SourceSpan,
): Extract<InteractionUiPayload, { kind: "image" }> {
  if (!isObject(value))
    throw ownFault("TSR053", "The prepared askImage request is malformed.", span);
  let question: string | null = null;
  let hint: string | null = null;
  let allowCamera = true;
  let allowFile = true;
  let allowSkip = false;
  let types: readonly string[] | null = null;
  let mime: readonly string[] | null = null;
  for (const { name, value: argument } of value.properties) {
    if (name === "message") question = fieldText(argument, span, temporalContext);
    else if (name === "hint") hint = fieldText(argument, span, temporalContext);
    else if (name === "allowCamera" || name === "allowFile" || name === "allowSkip") {
      if (typeof argument !== "boolean")
        throw fault(
          "TSR052",
          `askImage(${name}:) takes true or false, not ${describeValue(argument)}.`,
          span,
        );
      if (name === "allowCamera") allowCamera = argument;
      else if (name === "allowFile") allowFile = argument;
      else allowSkip = argument;
    } else if (name === "types" || name === "mime") {
      const texts = imageFilterTexts(name, argument, span);
      if (name === "types") types = texts;
      else mime = texts;
    } else throw ownFault("TSR053", "The prepared askImage request is malformed.", span);
  }
  if (!allowCamera && !allowFile) throw fault("TSR052", IMAGE_NO_SOURCE_MESSAGE, span);
  return {
    kind: "image",
    question,
    hint,
    allowCamera,
    allowFile,
    allowSkip,
    types,
    mime,
    accessibleName,
  };
}

function imageFilterTexts(
  option: "types" | "mime",
  value: SerializableRuntimeValue,
  span: SourceSpan,
): readonly string[] {
  if (!isList(value))
    throw fault(
      "TSR052",
      option === "types"
        ? `askImage(types:) takes a list of file extensions, such as [".png"], not ${describeValue(value)}.`
        : `askImage(mime:) takes a list of image MIME types, such as ["image/png"], not ${describeValue(value)}.`,
      span,
    );
  if (value.items.length === 0) throw fault("TSR052", emptyImageFilterMessage(option), span);
  return value.items.map((item) => {
    if (typeof item !== "string")
      throw fault(
        "TSR052",
        `askImage(${option}:) takes texts such as ${option === "types" ? '".png"' : '"image/png"'}, but it holds ${describeValue(item)}.`,
        span,
      );
    const problem = imageFilterTextProblem(option, item);
    if (problem !== null) throw fault("TSR052", problem, span);
    return item;
  });
}

/** The prefill text of a `prefill:` value, which must be an answer the field accepts. */
function interactionPrefill(
  kind: "text" | "import" | "number" | "integer",
  value: SerializableRuntimeValue,
  span: SourceSpan,
): string {
  if (kind === "integer") {
    // A non-whole prefill is an error, never rounded.
    if (typeof value !== "number" || !Number.isSafeInteger(value))
      throw fault(
        "TSR052",
        `The prefill of askInteger must be ${wholeNumberRule(value)}, not ${describeShownValue(value)}. ${wholeNumberFix(value) ?? "Give a whole number, such as 10"}, or ask without 'prefill:'.`,
        span,
      );
    return numberAnswerText(value);
  }
  if (kind === "number") {
    if (typeof value !== "number" || !Number.isFinite(value))
      throw fault(
        "TSR052",
        "The prefill of askNumber must be a finite number. Ask without 'prefill:' when there is no number to offer.",
        span,
      );
    return numberAnswerText(value);
  }
  if (typeof value !== "string")
    throw fault(
      "TSR052",
      kind === "import"
        ? "The prefill of importText must be text. Give a text as the prefill, or import without 'prefill:'."
        : "The prefill of askText must be text. Give a text as the prefill, or ask without 'prefill:'.",
      span,
    );
  return value;
}

/** The ISO prefill text of a date or time `prefill:` value, which must be of the kind the field asks for. */
function temporalPrefill(
  kind: InteractionTemporalKind,
  value: SerializableRuntimeValue,
  span: SourceSpan,
): string {
  const answer =
    kind === "date"
      ? isDate(value) && value
      : kind === "time"
        ? isTime(value) && value
        : isDateTime(value) && value;
  if (answer !== false) return temporalAnswerText(answer);
  const [command, noun] =
    kind === "date"
      ? ["askDate", "a date"]
      : kind === "time"
        ? ["askTime", "a time"]
        : ["askDateTime", "a date and time"];
  throw fault(
    "TSR052",
    `The prefill of ${command} must be ${noun}, not ${describeValue(value)}.${typeof value === "string" ? ` Convert the text with the ${conversionTo(kind)} function.` : ""}`,
    span,
  );
}

function assertInteractionUiLimits(ui: InteractionUiPayload, span: SourceSpan): void {
  const strings: string[] = [];
  if (ui.accessibleName.kind === "text") strings.push(ui.accessibleName.text);
  if (ui.kind === "button") strings.push(ui.text);
  else if (ui.kind === "popup") strings.push(ui.message, ui.buttonText);
  // The exported text, and the text an import starts with, may be as long as any text.
  else if (ui.kind === "export") strings.push(ui.title, ui.fileName);
  else if (ui.kind === "import") strings.push(ui.title);
  else if (ui.kind === "form") {
    // Item by item, as for an image filter: a large form must reach the limit below, not a native argument limit.
    for (const text of formUiTexts(ui)) strings.push(text);
  } else if (ui.kind === "image") {
    if (ui.question !== null) strings.push(ui.question);
    if (ui.hint !== null) strings.push(ui.hint);
    // Item by item: a long computed filter must reach the limit below, not the native argument limit of a spread.
    for (const text of ui.types ?? []) strings.push(text);
    for (const text of ui.mime ?? []) strings.push(text);
  } else if (ui.kind === "password") {
    if (ui.hint !== null) strings.push(ui.hint);
  } else if (ui.kind !== "choice") {
    if (ui.hint !== null) strings.push(ui.hint);
    if (ui.prefill !== undefined) strings.push(ui.prefill);
  } else {
    for (const option of ui.options) {
      strings.push(option.text);
      if (typeof option.value === "string" && option.value !== option.text)
        strings.push(option.value);
    }
  }
  let aggregate = 0;
  for (const value of strings) {
    const bytes = boundedInteractionUtf8ByteLength(
      value,
      MAX_INTERACTION_AGGREGATE_UTF8_BYTES - aggregate,
    );
    if (bytes === null)
      throw fault(
        "TSR052",
        `The text in this interaction adds up to more than ${MAX_INTERACTION_AGGREGATE_UTF8_BYTES.toLocaleString("en-US")} bytes of UTF-8. Shorten its message, title, labels, hints, prefill or choice values, file filters, or file name.`,
        span,
      );
    aggregate += bytes;
  }
  if (ui.kind === "form" && neverSent(ui))
    throw fault(
      "TSR052",
      `The answer to this question would show every label in one line of more than ${MAX_INTERACTION_STRING_UTF8_BYTES.toLocaleString("en-US")} bytes of UTF-8, which cannot be sent. Shorten the labels, or split the question.`,
      span,
    );
}

function cloneInteractionUi(
  ui: RuntimeInteractionActionSnapshot["ui"],
): RuntimeInteractionActionSnapshot["ui"] {
  const accessibleName =
    ui.accessibleName.kind === "text"
      ? { kind: "text" as const, text: ui.accessibleName.text }
      : { kind: "localizedDefault" as const, key: ui.accessibleName.key };
  if (ui.kind === "choice") {
    const options = ui.options.map((option) => ({
      text: option.text,
      value: cloneInteractionChoiceValue(option.value),
      ...(option.background === undefined ? {} : { background: option.background }),
    }));
    return {
      kind: "choice",
      options,
      ...(ui.preselected === undefined ? {} : { preselected: ui.preselected }),
      accessibleName,
    };
  }
  if (ui.kind === "popup")
    return { kind: "popup", message: ui.message, buttonText: ui.buttonText, accessibleName };
  if (ui.kind === "export")
    return {
      kind: "export",
      text: ui.text,
      title: ui.title,
      fileName: ui.fileName,
      accessibleName,
    };
  if (ui.kind === "import")
    return {
      kind: "import",
      title: ui.title,
      ...(ui.prefill === undefined ? {} : { prefill: ui.prefill }),
      accessibleName,
    };
  if (ui.kind === "button")
    return {
      kind: "button",
      text: ui.text,
      ...(ui.background === undefined ? {} : { background: ui.background }),
      accessibleName,
    };
  if (ui.kind === "temporal")
    return {
      kind: "temporal",
      temporalKind: ui.temporalKind,
      hint: ui.hint,
      ...(ui.prefill === undefined ? {} : { prefill: ui.prefill }),
      accessibleName,
    };
  if (ui.kind === "image") return cloneImageUi(ui, accessibleName);
  if (ui.kind === "form") return cloneFormUi(ui, accessibleName);
  if (ui.kind === "password") return { kind: "password", hint: ui.hint, accessibleName };
  return {
    kind: ui.kind,
    hint: ui.hint,
    ...(ui.prefill === undefined ? {} : { prefill: ui.prefill }),
    ...(ui.kind === "number" && ui.integer === true ? { integer: true as const } : {}),
    accessibleName,
  };
}

/**
 * The time limit of `command`, an `askForm` or a `showButton`, whose deadline, `timeoutMs` after the scene time unless a
 * resumed one gives its own (#3449), must be a representable later scene time; else `TSR052` for a form, `TSR050`.
 */
export function reachableTimeoutMs(
  command: "askForm" | "showButton",
  timeoutMs: number,
  snapshot: Pick<RuntimeSnapshot, "currentSessionTimeMs">,
  span: SourceSpan,
  deadlineMs = snapshot.currentSessionTimeMs + timeoutMs,
): number {
  const code = command === "askForm" ? "TSR052" : "TSR050";
  if (snapshot.currentSessionTimeMs === MAX_RUNTIME_SESSION_TIME_MS)
    throw fault(
      code,
      `Scene time has reached its limit, so this ${command} timeout cannot run. Remove ${command === "askForm" ? "'timeout:' and 'onTimeout:'" : "the timeout"} to wait without a time limit.`,
      span,
    );
  // A timeout is whole milliseconds and above zero, and a resumed deadline is later than its scene time, so its
  // deadline is later (#4130).
  if (!validSessionTime(deadlineMs)) throw fault(code, timeoutSceneTimeMessage(command), span);
  return timeoutMs;
}

/**
 * A `showButton` timeout in milliseconds: a duration greater than zero whose deadline is a representable later scene
 * time.
 */
function buttonTimeoutMs(
  value: SerializableRuntimeValue,
  snapshot: Pick<RuntimeSnapshot, "currentSessionTimeMs">,
  span: SourceSpan,
): number {
  // A calendar duration has no fixed length (ADR 0026).
  if (isAnyDuration(value)) exactDurationMilliseconds(value, "A showButton timeout", span);
  const timeoutMs = buttonTimeoutMilliseconds(value);
  if (timeoutMs === null) {
    throw fault(
      "TSR050",
      typeof value === "number"
        ? `A showButton timeout is a duration, but this is ${describeShownValue(value)}. ${durationFix(value, "30 s")}`
        : timeoutLengthMessage("showButton", describeShownValue(value)),
      span,
    );
  }
  return reachableTimeoutMs("showButton", timeoutMs, snapshot, span);
}
