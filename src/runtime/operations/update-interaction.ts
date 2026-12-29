import { hasExactKeys } from "../../values/records.js";
import type { RandomDrawPendingOutcome } from "../random/random-control.js";
import { captureExternalData } from "../../external-data-capture.js";
import { applyFormUpdate } from "../actions/form/editing.js";
import { formStatesEqual } from "../actions/form/ui-state.js";
import type { RuntimeSnapshot } from "../snapshot/state.js";
import { positiveSafeInteger } from "../../plan/validation-support.js";
import { isPlainRecord } from "../values/plain-data.js";
import { randomDrawPending } from "./model.js";
import type { CatchUpState } from "./catch-up-state.js";
import type { InteractionActionOf } from "../actions/model.js";
import type { CompletionPositions } from "./complete-action.js";

export type InteractionUpdateOutcome =
  | RandomDrawPendingOutcome
  /** The edit changed the pending form's answers or editor, or the import's draft. */
  | { readonly kind: "updated"; readonly actionId: number }
  /** The edit was valid but left everything as it was, such as a repeated one. */
  | { readonly kind: "unchanged"; readonly actionId: number }
  | { readonly kind: "staleAction"; readonly actionId: number }
  | { readonly kind: "unknownAction"; readonly actionId: number }
  /** The interaction belongs to a path that a running block interrupted; it takes no edits until it resumes. */
  | { readonly kind: "suspendedAction"; readonly actionId: number }
  /** The action is not a form or an import, the only interactions with edits, or not of the kind the edit names. */
  | { readonly kind: "wrongActionKind"; readonly actionId: number }
  /**
   * The edit is malformed or refused, such as text that is not a number for a number field; `message` says why, and
   * nothing changed.
   */
  | { readonly kind: "invalidPayload"; readonly message: string }
  /** As for `completeAction`: execution must run first, then the host retries. */
  | { readonly kind: "executionPending"; readonly actionId: number };

/**
 * An edit of a form or an import on any session's state: its outcome, and the foreground action given the form's new
 * answers or the import's new draft when it is `updated`. `positions` finds the actions the running blocks parked and
 * whether a queued block may start, which the edit then waits for.
 */
export function updatePendingInteraction<Owner extends object>(
  current: CatchUpState<Owner> & Pick<RuntimeSnapshot, "nextActionId">,
  request: unknown,
  positions: Pick<CompletionPositions<Owner>, "parkedActions" | "blockMayStart">,
): InteractionUpdateOutcome {
  const external = captureExternalData(request);
  if (!external.ok || !isPlainRecord(external.value))
    return {
      kind: "invalidPayload" as const,
      message: "An interaction update must be bounded JSON-safe object data.",
    };
  const value = external.value;
  const paused = randomDrawPending(current);
  if (paused !== null) return paused;
  if (!positiveSafeInteger(value.actionId))
    return {
      kind: "invalidPayload",
      message: "An interaction update needs the actionId of the pending interaction.",
    };
  const actionId = value.actionId;
  const action = current.foregroundAction;
  if (action === null || action.actionId !== actionId) {
    if (positions.parkedActions().some((parked) => parked.actionId === actionId))
      return { kind: "suspendedAction", actionId };
    const known =
      actionId < current.nextActionId ||
      current.backgroundActions.some((background) => background.actionId === actionId);
    return { kind: known ? "staleAction" : "unknownAction", actionId };
  }
  const edited: InteractionActionOf<Owner> | null = action.kind === "interaction" ? action : null;
  const kind = edited?.ui.kind;
  if (
    edited === null ||
    (kind === "form" ? edited.form === undefined : kind !== "import") ||
    value.actionKind !== "interaction" ||
    value.interactionKind !== kind
  )
    return { kind: "wrongActionKind", actionId };
  if (current.status === "failed")
    return {
      kind: "invalidPayload",
      message: "The session has failed and accepts no further input.",
    };
  if (
    !hasExactKeys(value, ["actionId", "actionKind", "interactionKind", "update"]) ||
    !isPlainRecord(value.update)
  )
    return {
      kind: "invalidPayload",
      message: `${kind === "import" ? "An import" : "A form"} update is { actionId, actionKind, interactionKind, update }.`,
    };
  // An import's draft is the field's whole text, its line breaks made LF as Import makes them.
  const draft =
    kind === "import" &&
    value.update.kind === "draft" &&
    hasExactKeys(value.update, ["kind", "text"]) &&
    typeof value.update.text === "string"
      ? value.update.text.replace(/\r\n?/gu, "\n")
      : undefined;
  if (kind === "import" && draft === undefined)
    return { kind: "invalidPayload", message: "An import update is { kind: 'draft', text }." };
  // Like other host input, an edit happens at the observed time, after a due block has run.
  if (current.currentSessionTimeMs < current.observedSessionTimeMs || positions.blockMayStart())
    return { kind: "executionPending", actionId };
  if (draft !== undefined) {
    if (draft === edited.importDraft) return { kind: "unchanged", actionId };
    // EVIDENCE: invariant: a copy of the import with only its draft replaced is one, its owner's fields included.
    current.foregroundAction = Object.freeze({
      ...edited,
      importDraft: draft,
    }) as InteractionActionOf<Owner>;
    return { kind: "updated", actionId };
  }
  if (edited.ui.kind !== "form" || edited.form === undefined)
    return { kind: "wrongActionKind", actionId };
  const step = applyFormUpdate(edited.ui, edited.form, value.update);
  if (!step.ok) return { kind: "invalidPayload", message: step.message };
  if (formStatesEqual(step.state, edited.form)) return { kind: "unchanged", actionId };
  // EVIDENCE: invariant: a copy of the interaction with only its answers replaced is one, its owner's fields included.
  current.foregroundAction = Object.freeze({
    ...edited,
    form: step.state,
  }) as InteractionActionOf<Owner>;
  return { kind: "updated", actionId };
}
