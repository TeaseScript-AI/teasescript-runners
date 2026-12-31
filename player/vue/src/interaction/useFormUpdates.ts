import { computed, shallowRef } from "vue";
import { applyFormUpdate } from "../../../../src/published-view.js";
import {
  activePlayerRuntimeInteraction,
  type PlayerInteraction,
  type PlayerSession,
} from "../../../runtime/runtime-view.js";
import {
  draftInput,
  intents,
  type InputIntent,
  type InputResult,
  type InputSectionHost,
} from "../session/runtime-input.js";
import { refusalMessage } from "./answerNotices.js";
import type { ComposerState, FormDraft } from "./useComposerState.js";

/*
 * A form's updates (docs/ui/playroom-ui/ANSWER-AND-USE-DIALOGS.md "Forms") are no answers: no pending record, nothing
 * consumed, nothing greyed. Each goes in click order through the session's input sections; a refusal undoes nothing but
 * a field's label typed in the chat, whose text comes back; a gone question settles silently.
 */

/** The form `session` presents, with its answers so far; `null` for any other interaction or none. */
export function presentedForm(session: PlayerSession | null): PlayerInteraction | null {
  const action = session ? activePlayerRuntimeInteraction(session.state) : null;
  return action?.ui.kind === "form" && action.form !== undefined ? action : null;
}

/** The typed field open in the form `session` presents, or `null`. */
function openField(session: PlayerSession): string | null {
  return presentedForm(session)?.form?.editor?.fieldId ?? null;
}

/**
 * `draft`'s text while its field is the open one, for a press that sends it along: the runtime gives a text to whichever
 * field is open, and until the reply to a step the page still shows the field that step left (#8157).
 */
export function openFieldText(session: PlayerSession, draft: FormDraft | null): string | undefined {
  return draft !== null && openField(session) === draft.fieldId ? draft.text : undefined;
}

export function useFormUpdates(host: {
  readonly composer: ComposerState;
  /** The shown session; `null` once stopped or without one. */
  readonly session: () => PlayerSession | null;
  readonly chat: () => number;
  /** The session's activation token (`usePlayerSession`'s `epoch`): an outcome after it moved belongs to no shown session. */
  readonly epoch: () => number;
  /** Whether input is closed (`useAnswerSubmission`'s `closed`): an update then sends nothing. */
  readonly closed: () => boolean;
  readonly inputSection: () => InputSectionHost | undefined;
  /** The input section's run for the presented action (`useAnswerSubmission`'s `run`). */
  readonly run: (actionId: number, intent: InputIntent) => Promise<InputResult>;
  readonly publish: (session: PlayerSession) => void;
  /** The composer's notice (`useAnswerSubmission`'s). */
  readonly showNotice: (message: string) => void;
  readonly clearNotice: () => void;
  readonly unansweredMessage: () => string;
}) {
  const showNotice = host.showNotice;
  const clearNotice = host.clearNotice;
  const run = host.run;
  const closed = host.closed;
  /** Form updates sent and not yet answered, per form action: its Submit then gets no local check. */
  const unacknowledged = new Map<number, number>();
  /** A typed field's commit under way: its field stays read-only until the form answered it or input closed. */
  const commitWindow = shallowRef<{
    readonly actionId: number;
    readonly fieldId: string;
    readonly opening: number;
    readonly revision: number;
  } | null>(null);

  /**
   * A form update, in order with the others; never greyed, no answer, counted in `unacknowledged`. One of the field
   * `fieldId` is unavailable when another field, or none, is open at its turn: it does nothing and says nothing.
   */
  async function update(
    actionId: number,
    intent: InputIntent,
    after?: (result: InputResult) => void,
    fieldId?: string,
  ): Promise<void> {
    if (closed()) return;
    const epoch = host.epoch();
    unacknowledged.set(actionId, (unacknowledged.get(actionId) ?? 0) + 1);
    try {
      let left = false;
      const ran = await run(actionId, (current) => {
        left = fieldId !== undefined && openField(current) !== fieldId;
        return left ? null : intent(current);
      });
      const sent: InputResult = left ? { kind: "unavailable" } : ran;
      // An outcome after a stop or a replacement belongs to no shown session: this controller publishes nothing more and
      // shows no notice; for `after`, nothing took it. What the section published on its own before stays.
      const moved = host.epoch() !== epoch;
      const result: InputResult = moved ? { kind: "retired" } : sent;
      after?.(result);
      if (moved) return;
      if (result.kind === "answered") {
        host.publish(result.session);
        const outcome = result.outcome;
        if (outcome.kind !== "updated" && outcome.kind !== "unchanged")
          showNotice(refusalMessage(outcome));
      } else if (result.kind === "unanswered") showNotice(host.unansweredMessage());
    } finally {
      release(actionId);
    }
  }

  /**
   * Enter in a typed form field, or the press that opens another field's list: checked at once; its field is read-only
   * until the form answered the commit. `false` where the text is refused at once, with its notice.
   */
  function commitField(action: PlayerInteraction, input: "enter" | "send" | "button"): boolean {
    const draft = host.composer.formDraft();
    if (draft === null || action.ui.kind !== "form" || action.form === undefined) return true;
    if (commitWindow.value !== null || closed()) return true;
    let state = action.form;
    if (state.editor?.text !== draft.text) {
      const drafted = applyFormUpdate(action.ui, state, {
        kind: "draft",
        fieldId: draft.fieldId,
        text: draft.text,
      });
      if (!drafted.ok) {
        showNotice(drafted.message);
        return false;
      }
      state = drafted.state;
    }
    const committed = applyFormUpdate(action.ui, state, { kind: "commit", fieldId: draft.fieldId });
    if (!committed.ok) {
      showNotice(committed.message);
      return false;
    }
    clearNotice();
    const window = {
      actionId: draft.actionId,
      fieldId: draft.fieldId,
      opening: draft.opening,
      revision: draft.revision,
    };
    commitWindow.value = window;
    void update(
      action.actionId,
      intents.composer(draft.text, input),
      (result) => {
        if (
          result.kind === "answered" &&
          (result.outcome.kind === "updated" || result.outcome.kind === "unchanged")
        )
          host.composer.acknowledge(window);
      },
      draft.fieldId,
    ).finally(() => {
      if (commitWindow.value === window) commitWindow.value = null;
    });
    return true;
  }

  /**
   * Whether a press may open a field's list: not while input is closed, as a step then does nothing either, nor while
   * the text being edited, which it commits as any field's button does, is refused.
   */
  function openList(): boolean {
    const action = presentedForm(host.session());
    return action !== null && !closed() && commitField(action, "button");
  }

  /**
   * A form field's button, or the option at the index `option` of its list; typed as its label, the chat's text is the
   * command and comes back on a refusal.
   */
  function stepField(fieldId: string, typed = false, option: number | null = null): void {
    const action = presentedForm(host.session());
    if (action === null || closed()) return;
    const chat = host.chat();
    const draft = host.composer.formDraft();
    const sent = typed ? host.composer.takeChat() : null;
    void update(
      action.actionId,
      (current) => intents.formStep(fieldId, openFieldText(current, draft), option)(current),
      (result) => {
        const taken =
          result.kind === "answered" &&
          (result.outcome.kind === "updated" || result.outcome.kind === "unchanged");
        if (!taken && sent !== null) host.composer.restoreChat(chat, sent);
      },
    );
  }

  /** Stores the field's draft (`useComposerState`'s timer), counted as an update of its form; whether it took it. */
  async function draft(draft: FormDraft): Promise<boolean> {
    const section = host.inputSection();
    if (!section || closed()) return false;
    const epoch = host.epoch();
    unacknowledged.set(draft.actionId, (unacknowledged.get(draft.actionId) ?? 0) + 1);
    try {
      const drafted = await draftInput(
        section,
        { actionId: draft.actionId, fieldId: draft.fieldId },
        draft.text,
      );
      if (host.epoch() !== epoch) return false;
      if (drafted.session !== null) host.publish(drafted.session);
      return drafted.taken;
    } finally {
      release(draft.actionId);
    }
  }

  function release(actionId: number) {
    const left = (unacknowledged.get(actionId) ?? 1) - 1;
    if (left > 0) unacknowledged.set(actionId, left);
    else unacknowledged.delete(actionId);
  }

  function dismissField(): void {
    const action = presentedForm(host.session());
    if (action === null) return;
    void update(
      action.actionId,
      intents.formDismiss,
      undefined,
      host.composer.formDraft()?.fieldId,
    );
  }
  function clearField(): void {
    const action = presentedForm(host.session());
    if (action === null) return;
    void update(action.actionId, intents.formClear, undefined, host.composer.formDraft()?.fieldId);
  }

  return {
    /** The updates of form `actionId` sent and not yet answered. */
    unacknowledged: (actionId: number) => unacknowledged.get(actionId) ?? 0,
    /** The typed field whose commit is under way, read-only until the form answered it or input closed. */
    commitWindow: computed(() => commitWindow.value),
    commitField,
    stepField,
    openList,
    dismissField,
    clearField,
    draft,
  };
}

export type FormUpdates = ReturnType<typeof useFormUpdates>;
