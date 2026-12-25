import { computed, onUnmounted, ref, watch } from "vue";
import {
  playerRuntimeInteractionActionIds,
  type PlayerSession,
} from "../../../runtime/runtime-view.js";
import { importDraftInput, type InputSectionHost } from "../session/runtime-input.js";

/*
 * An `importText` field's text by its action, kept while the session can answer it, also under a block's question
 * (docs/ui/playroom-ui/ANSWER-AND-USE-DIALOGS.md). Stored as the import's draft once typing pauses, so a reload after the keep that
 * follows shows it again; until edited, the field shows that draft, else the prefill. Another session (plan instance or
 * reset) starts with none.
 */
export function useImportDraft(host: {
  readonly session: () => PlayerSession | null;
  readonly reset: () => number;
  /** The presented action. */
  readonly actionId: () => number | undefined;
  /** The presented import's text as the session holds it, or `null` when no import is presented. */
  readonly stored: () => string | null;
  /** Whether the presented action's answer is under way (`useAnswerSubmission`'s `consumed`). */
  readonly answering: () => boolean;
  /** The session's activation token (`usePlayerSession`'s `epoch`): a draft stored after it moved is not published. */
  readonly epoch: () => number;
  readonly inputSection: () => InputSectionHost | undefined;
  /** While true, drafts stay local, as a form's do for a state Debug's rewind restored. */
  readonly holdDrafts: () => boolean;
  readonly publish: (session: PlayerSession) => void;
  /** The pause after typing before a draft is stored, in milliseconds. */
  readonly draftDelayMs?: number;
}) {
  const draftDelayMs = host.draftDelayMs ?? 400;
  const texts = ref(new Map<number, string>());
  let textsOf: string | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;

  watch(
    () => [host.session(), host.reset()] as const,
    ([session, reset]) => {
      const owner = session ? `${session.planToken}:${reset}` : null;
      if (owner !== textsOf) {
        texts.value = new Map();
        textsOf = owner;
        return;
      }
      // A halted or failed session answers nothing, also where it still holds a parked action.
      const answerable = new Set(
        session && session.state.status !== "halted" && session.state.status !== "failed"
          ? playerRuntimeInteractionActionIds(session.state)
          : [],
      );
      for (const id of texts.value.keys()) if (!answerable.has(id)) texts.value.delete(id);
    },
    { immediate: true },
  );

  /** The presented import's field text and whether the session holds something else, or `null` without an import. */
  function presented(): {
    readonly actionId: number;
    readonly text: string;
    dirty: boolean;
  } | null {
    const actionId = host.actionId();
    const stored = host.stored();
    if (actionId === undefined || stored === null) return null;
    const text = texts.value.get(actionId) ?? stored;
    return { actionId, text, dirty: text !== stored };
  }

  // A dirty draft is stored once the player paused, while its import is presented, unanswered, and drafts are not held.
  function arm() {
    clearTimeout(timer);
    if (!presented()?.dirty) return;
    timer = setTimeout(() => {
      const shown = presented();
      const section = host.inputSection();
      if (!shown?.dirty || host.answering() || host.holdDrafts() || !section) return;
      const epoch = host.epoch();
      void importDraftInput(section, shown.actionId, shown.text).then((drafted) => {
        if (drafted.session !== null && host.epoch() === epoch) host.publish(drafted.session);
      });
    }, draftDelayMs);
  }
  // Text kept while a block's question interrupted the import, or while drafts were held, is stored once it shows again.
  watch(() => [host.actionId(), host.stored() !== null, host.holdDrafts()] as const, arm);
  onUnmounted(() => clearTimeout(timer));

  return {
    text: computed({
      get: () => presented()?.text ?? "",
      set: (text: string) => {
        const actionId = host.actionId();
        if (actionId === undefined) return;
        texts.value.set(actionId, text);
        arm();
      },
    }),
    /** Drops a pending store, as the import's answer leaves: Import carries the text, and Cancel gives `null`. */
    settle() {
      clearTimeout(timer);
    },
  };
}
