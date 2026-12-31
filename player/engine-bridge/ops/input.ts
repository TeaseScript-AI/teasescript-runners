import type { DebugAnswerInput } from "../../debug/generated-recording.js";
import type { ExternalStorageEditOutcome } from "../../../src/playback.js";
import {
  activatePlayerRuntimeButton,
  answerPlayerRuntimeImage,
  applyPlayerRuntimeStorageEdit,
  cancelPlayerRuntimeImport,
  cancelPlayerRuntimeForm,
  clearPlayerRuntimeFormField,
  closePlayerRuntimeExport,
  closePlayerRuntimePopup,
  completePlayerRuntimeStorageWrite,
  dismissPlayerRuntimeFormField,
  draftPlayerRuntimeForm,
  draftPlayerRuntimeImport,
  importPlayerRuntimeText,
  pressPlayerRuntimePermanentButton,
  playerRuntimeSavedValues,
  selectPlayerRuntimeChoice,
  skipPlayerRuntimeImage,
  stepPlayerRuntimeFormField,
  submitPlayerRuntimeComposer,
  submitPlayerRuntimeForm,
  type PlayerRuntimeSession,
} from "../../runtime/runtime-adapter.js";
import { activePlayerRuntimeInteraction } from "../../runtime/runtime-view.js";
import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import { findScriptStorageEntry, serializableEquals } from "../../../src/playback.js";
import { exactly, isRecord } from "../argument-checks.js";
import { admissionOf, isHeldMedia, type HeldMedia } from "../held-media.js";
import type { OpOutcome } from "../worker-host.js";
import {
  admitsObservation,
  observedForOperation,
  publishing,
  sessionOp,
  type HeldSession,
  type Observation,
} from "./session.js";

/*
 * The input ops (the engine's move into its Worker): the player's answers to the presented
 * interaction, the permanent buttons, and the script's storage writes and Debug's storage edits. None reads a basis: an
 * answer's staleness is its action ID, which the host checks against the presented action,
 * and the engine's own checks decide the rest at the state the op runs on.
 */

// How the player answered, which the page sends with each answer; a kind missing here fails to compile.
const INPUT_SET = { enter: true, send: true, button: true, preselectedKey: true } satisfies Record<
  DebugAnswerInput,
  true
>;
const isInput = (value: unknown): value is DebugAnswerInput | null =>
  value === null || (typeof value === "string" && Object.hasOwn(INPUT_SET, value));
const isDraft = (value: unknown): value is string | null =>
  value === null || typeof value === "string";
const isOption = (value: unknown): value is number | null =>
  value === null || (typeof value === "number" && Number.isSafeInteger(value) && value >= 0);

/** What an adapter op returns: a session and its outcome, or `null` when it answers nothing there. */
type Answer<T> = { readonly session: PlayerRuntimeSession; readonly outcome: T } | null;

/** An interaction op's result for another presented action than its own: it answered nothing. */
export interface StaleAction {
  readonly kind: "staleAction";
  readonly actionId: number;
}

/**
 * Applies an adapter op's result (`HeldSession.adoptResult`): no answer adopts nothing, and a new revision also ends a
 * late observation's catch-up, as input moves the session on.
 */
function answered<T>(held: HeldSession, result: NonNullable<Answer<T>>): OpOutcome<T>;
function answered<T>(held: HeldSession, result: Answer<T>): OpOutcome<T | null>;
function answered<T>(held: HeldSession, result: Answer<T>): OpOutcome<T | null> {
  if (result === null) return { result: null, view: null };
  const adoption = held.adoptResult(result.session);
  if (adoption.kind !== "published") return { result: result.outcome, view: null };
  held.endCatchUp();
  return {
    result: result.outcome,
    eventsThrough: adoption.view.eventsThrough,
    view: adoption.view,
  };
}

/**
 * An answer to the presented interaction `args.actionId`, with the further arguments `fields` checks. Another presented
 * action is refused as `staleAction` without effect; `input` is checked, changes no state, and a recording keeps it
 * with the answer. An answer may carry the page's time observation (`observe`): the op observes it first, checks the
 * action and answers on the observed session, and publishes the observation whatever the answer gives (#6970).
 */
function interactionOp<
  T,
  F extends Record<string, unknown> = Record<never, never>,
  Answers extends boolean = true,
>(
  fields: readonly string[],
  checkFields: ((args: Record<string, unknown>) => args is F) | (() => true),
  run: (session: PlayerRuntimeSession, args: InteractionArguments<Answers> & F) => Answer<T>,
  answers: Answers | true = true,
) {
  const keys = ["actionId", ...fields, ...(answers ? ["input"] : [])];
  return sessionOp(
    (args): args is InteractionArguments<Answers> & F & { readonly observe?: Observation } =>
      isRecord(args) &&
      admitsObservation(args, keys) &&
      typeof args.actionId === "number" &&
      (!answers || isInput(args.input)) &&
      checkFields(args),
    (held, args): OpOutcome<T | null | StaleAction> => {
      const { actionId } = args;
      const session = observedForOperation(held, args.observe);
      if (activePlayerRuntimeInteraction(session.state)?.actionId !== actionId)
        return publishing(held, session, { kind: "staleAction", actionId } as const);
      const input = isRecord(args) && isInput(args.input) ? args.input : null;
      const result = session.engine.answeredBy(input, () => run(session, args));
      return result === null ? publishing(held, session, null) : answered(held, result);
    },
    false,
  );
}

/**
 * What an interaction op's own check admits besides its fields: the action, and, for an op that answers, how the player
 * answered.
 */
type InteractionArguments<Answers extends boolean> = {
  readonly actionId: number;
} & (Answers extends true ? { readonly input: DebugAnswerInput | null } : unknown);

/** The field check of an interaction op without fields: a constant `true`, the one non-predicate a builder accepts. */
const none = (): true => true;

export function inputOps() {
  return {
    submitComposer: interactionOp(
      ["text"],
      (args): args is { readonly text: string } => typeof args.text === "string",
      (session, args) => {
        const { text } = args;
        return submitPlayerRuntimeComposer(session, text);
      },
    ),
    selectChoice: interactionOp(
      ["optionId"],
      (args): args is { readonly optionId: string } => typeof args.optionId === "string",
      (session, args) => {
        const { optionId } = args;
        return selectPlayerRuntimeChoice(session, optionId);
      },
    ),
    activateButton: interactionOp([], none, (session) => activatePlayerRuntimeButton(session)),
    stepFormField: interactionOp(
      ["fieldId", "draft", "option"],
      (
        args,
      ): args is {
        readonly fieldId: string;
        readonly draft: string | null;
        readonly option: number | null;
      } => typeof args.fieldId === "string" && isDraft(args.draft) && isOption(args.option),
      (session, args) => {
        const { fieldId, draft, option } = args;
        return stepPlayerRuntimeFormField(session, fieldId, draft ?? undefined, option);
      },
      false,
    ),
    dismissFormField: interactionOp([], none, dismissPlayerRuntimeFormField, false),
    clearFormField: interactionOp([], none, clearPlayerRuntimeFormField, false),
    draftForm: interactionOp(
      ["fieldId", "text"],
      (args): args is { readonly fieldId: string; readonly text: string } =>
        typeof args.fieldId === "string" && typeof args.text === "string",
      (session, args) => {
        const { actionId, fieldId, text } = args;
        return draftPlayerRuntimeForm(session, { actionId, fieldId }, text);
      },
      false,
    ),
    submitForm: interactionOp(
      ["draft"],
      (args): args is { readonly draft: string | null } => isDraft(args.draft),
      (session, args) => {
        const { draft } = args;
        return submitPlayerRuntimeForm(session, draft ?? undefined);
      },
    ),
    cancelForm: interactionOp([], none, cancelPlayerRuntimeForm),
    skipImage: interactionOp([], none, skipPlayerRuntimeImage),
    answerImage: interactionOp(
      ["reference", "held"],
      (args): args is { readonly reference: string; readonly held: HeldMedia } =>
        typeof args.reference === "string" && isHeldMedia(args.held),
      (session, args) => {
        const { reference, held } = args;
        return answerPlayerRuntimeImage(session, reference, admissionOf(held));
      },
    ),
    closePopup: interactionOp([], none, closePlayerRuntimePopup),
    closeExport: interactionOp([], none, closePlayerRuntimeExport),
    importText: interactionOp(
      ["text"],
      (args): args is { readonly text: string } => typeof args.text === "string",
      (session, args) => importPlayerRuntimeText(session, args.text),
    ),
    cancelImport: interactionOp([], none, cancelPlayerRuntimeImport),
    draftImport: interactionOp(
      ["text"],
      (args): args is { readonly text: string } => typeof args.text === "string",
      (session, args) => {
        const { actionId, text } = args;
        return draftPlayerRuntimeImport(session, actionId, text);
      },
      false,
    ),
    pressPermanentButton: sessionOp(
      (args): args is { readonly buttonId: number } =>
        isRecord(args) && exactly(args, ["buttonId"]) && typeof args.buttonId === "number",
      (held, args) => {
        const { buttonId } = args;
        return answered(
          held,
          pressPlayerRuntimePermanentButton(held.sessionForOperation(), buttonId),
        );
      },
      false,
    ),
    completeStorageWrite: sessionOp(
      (args): args is { readonly actionId: number; readonly stored: boolean } =>
        isRecord(args) &&
        exactly(args, ["actionId", "stored"]) &&
        typeof args.actionId === "number" &&
        typeof args.stored === "boolean",
      (held, args) => {
        const { actionId, stored } = args;
        return answered(
          held,
          completePlayerRuntimeStorageWrite(held.sessionForOperation(), actionId, stored),
        );
      },
      false,
    ),
    applyStorageEdit: sessionOp<
      { readonly key: string; readonly value: unknown; readonly expected: unknown },
      ExternalStorageEditOutcome | { readonly kind: "changed" },
      {
        readonly key: string;
        readonly value: SerializableRuntimeValue;
        /** The value the editor started from, which the session must still hold; `null` for none. */
        readonly expected: SerializableRuntimeValue;
      }
    >(
      // The engine validates the edit itself (`invalidEdit`), as it does today.
      (
        args,
      ): args is { readonly key: string; readonly value: unknown; readonly expected: unknown } =>
        isRecord(args) &&
        exactly(args, ["key", "value", "expected"]) &&
        typeof args.key === "string" &&
        "value" in args &&
        "expected" in args,
      (held, args) => {
        // EVIDENCE: validation: the engine validates the value, which the check admits as anything.
        const { key, value, expected } = args as {
          readonly key: string;
          readonly value: SerializableRuntimeValue;
          readonly expected: SerializableRuntimeValue;
        };
        const current = held.sessionForOperation();
        const saved = findScriptStorageEntry(
          { scriptStorage: playerRuntimeSavedValues(current) },
          key,
        );
        if (!serializableEquals(saved?.value ?? null, expected))
          return answered(held, { session: current, outcome: { kind: "changed" } });
        const result = applyPlayerRuntimeStorageEdit(current, { key, value });
        // The edit's mark, in the edit's own host step: the publication that shows the edit carries it.
        if (result.outcome.kind === "applied") held.marksEdited();
        return answered(held, result);
      },
      false,
    ),
  };
}
