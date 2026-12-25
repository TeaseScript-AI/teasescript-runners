<script setup lang="ts">
import ForegroundControls, {
  type ImageControl,
  type ImageControls,
} from "./ForegroundControls.vue";
import FormControls from "./FormControls.vue";
import PopupDialog from "./PopupDialog.vue";
import ExportTextDialog from "./ExportTextDialog.vue";
import ImportTextDialog from "./ImportTextDialog.vue";
import LockDialog from "./LockDialog.vue";
import { foregroundAt, shownNowhere } from "./foregroundPlaces";
import type {
  LockDialog as LockDialogState,
  LockDialogInput,
} from "../../../encryption/lock-service.js";
import { computed, nextTick, onUnmounted, ref, watch, type Ref } from "vue";
import { useEventListener } from "@vueuse/core";
import {
  activePlayerRuntimeInteraction,
  playerShownInteraction,
  playerRuntimeForm,
  playerRuntimeUrlRequest,
  playerRuntimeForeground,
  playerRuntimePacingGate,
  type PlayerSession,
} from "../../../runtime/runtime-view.js";
import Composer from "./Composer.vue";
import ConversationSurface from "./ConversationSurface.vue";
import Transcript from "../transcript/Transcript.vue";
import { usePlayerConditions } from "./usePlayerConditions";
import type {
  PlayerTranscriptEntryPresentation,
  PlayerSpeakerPresentation,
} from "../../../presentation/model.js";
import { imagePickerAccept, type ImageFileFilters } from "../../../media/image-file.js";
import { openUrlTab } from "../../../url-tab.js";
import type { InputSectionHost } from "../session/runtime-input";
import type { LockDraft } from "../session/lockDraft";
import {
  playerNoticeKeys,
  playerNotices,
  type PlayerNotice,
} from "../../../presentation/notices.js";
import { composerDescriptor, descriptorKey, useComposerState } from "./useComposerState";
import {
  useAnswerSubmission,
  type PendingAnswer,
  type SessionTerminal,
} from "./useAnswerSubmission";
import { invalidAnswerMessage } from "../../../../src/interaction-answers.js";
import { useFormUpdates } from "./useFormUpdates";
import { useImportDraft } from "./useImportDraft";
import { focusMark, releasedFocusMark } from "./scheduledFocus";
import { answerSpace } from "./answerSpace";
import { LATE_CLICK_MS, useFreshPress } from "./useFreshPress";
import { useStandingButton } from "./useStandingButton";
import type { ImageCapture } from "../stage/useImageCapture";

/** How the host stores an image file the player chose for `askImage`. */
export interface PlayerImageInput {
  store(
    file: File,
    filters: ImageFileFilters,
  ): Promise<{ readonly reference: string } | { readonly message: string }>;
  discard(reference: string): void;
  /** Whether a photo from the camera can answer here. */
  readonly camera: boolean;
}

const props = defineProps<{
  session: PlayerSession | null;
  reset: number;
  /** The chat the session belongs to (`usePlayerSession`'s `chat`): another chat starts with an empty composer. */
  chat?: number;
  /** Where the shown session stands at its end: stopping, stopped, or its connection lost (`usePlayerSession`). */
  terminal?: SessionTerminal;
  /** The session's activation token (`usePlayerSession`'s `epoch`), a reader, not a value: an answer reads it when posted. */
  epoch?: () => number;
  /** The `epoch` the shown session was shown under (`usePlayerSession`'s `inputEpoch`): input asked while it differs is refused. */
  inputEpoch?: () => number;
  /** Registers work run as `epoch` moves (`usePlayerSession`'s `onEpoch`); the returned function removes it. */
  onEpoch?: (work: () => void) => () => void;
  /** The stopped session while it shows for the error dialog, whose final publication settles a posted answer. */
  stoppedSession?: PlayerSession | null;
  entries: readonly PlayerTranscriptEntryPresentation[];
  speakers: Readonly<Record<string, PlayerSpeakerPresentation>>;
  revision?: number;
  /** The revision through which the transcript shows directly, like history (`PlayerSessionHost.jumpedRevision`). */
  jumpedRevision?: number;
  /** The indexes of the removed messages among `entries`, in ascending order. */
  removedRows?: readonly number[];
  /** Where the later messages of a point Debug's rewind shows begin among `entries`, or `null` (`Transcript`'s). */
  laterFrom?: number | null;
  transcriptKey: string;
  /**
   * The section of the shown session that input runs in (`runtime-input.ts`): it observes elapsed time first, and posts
   * only while the session owns the UI. Without it, the controls answer nothing.
   */
  inputSection?: InputSectionHost;
  /**
   * Readies the session before input is evaluated; input goes ahead when it returns or resolves to `true`, never while
   * Debug's rewind holds the session.
   */
  prepareInput?: () => true | Promise<boolean>;
  /**
   * While true, text typed for a form field stays in the composer instead of reaching the form, as while Debug's rewind
   * holds the session; the live session's form takes it once the hold ends.
   */
  holdFormDrafts?: boolean;
  /**
   * Whether Debug's rewind holds the session (DEBUGGER.md "Rewind"): the Tease's controls stay readable but show
   * unavailable, out of the tab order, until Back to live.
   */
  held?: boolean;
  /** Stores an image file chosen for `askImage`; without it an image request offers no file input. */
  images?: PlayerImageInput;
  /** The steps of a presented `askImage` request, whose "Use image" answers it with the preview. */
  capture?: ImageCapture;
  /** The Debug countdown line, shown under the foreground controls while Debug runs (DEBUGGER.md "Playroom Debug"). */
  debugCountdown?: string | null;
  /**
   * Whether a popup or an exportText or importText dialog is modal; while Debug runs it is not, so the Debug panel
   * stays usable.
   */
  popupModal?: boolean;
  /** The dialog of a lock step, while one shows, and how it is answered (`usePlayerSession`'s `lock`). */
  lock?: {
    readonly dialog: Readonly<
      Ref<{ readonly dialog: LockDialogState; readonly busy: boolean } | null>
    >;
    readonly draft?: Readonly<Ref<LockDraft | null>>;
    readonly submit: (input: LockDialogInput) => void;
    readonly cancel: () => void;
  };
  /** The Playroom's notices (`usePlayerSession`'s), which tell what an `importText` dialog refused. */
  notices?: {
    readonly publish: (notice: PlayerNotice) => void;
    readonly withdraw: (key: string) => void;
  };
}>();
// A lock step waits for the Playroom or its dialog; the composer takes no answer meanwhile, except to a question that
// stays in view and in the password field of `password: askPassword(...)`, which the composer itself shows.
const locking = computed(
  () =>
    props.session?.state.status === "waiting" &&
    props.session.state.foregroundAction?.kind === "lock" &&
    actionId.value === undefined,
);
const lockField = computed(() => {
  const shown = props.lock?.dialog.value;
  return shown?.dialog.kind === "password" ? { ...shown.dialog, busy: shown.busy } : null;
});
const lockDialog = computed(() => {
  const shown = props.lock?.dialog.value;
  return shown && shown.dialog.kind !== "password" ? { ...shown, dialog: shown.dialog } : null;
});
const emit = defineEmits<{ "update:session": [session: PlayerSession] }>();
// The question in view, also while the block that interrupted it only waits unseen.
const shownInteraction = computed(() =>
  props.session ? playerShownInteraction(props.session.state) : null,
);
const actionId = computed(() => shownInteraction.value?.actionId);
/** Whether that question can be answered now. */
const answerable = computed(
  () => !!props.session && activePlayerRuntimeInteraction(props.session.state) !== null,
);
// A password field that a block interrupted is presented anew, without what was typed, also after a block that returned
// at once.
const passwordResumes = computed(() =>
  props.session ? (activePlayerRuntimeInteraction(props.session.state)?.resumes ?? 0) : 0,
);
// An interaction's presentation is fixed for its lifetime, but for an import's text, which its stored draft replaces.
// Keep one object until then, so frequent time and media observations do not re-render, and re-measure, the controls.
// Action IDs restart per session; the plan instance and the host's reset count identify which session an ID belongs to.
let presented: {
  readonly plan: string;
  readonly reset: number;
  readonly actionId: number;
  readonly importDraft: string | null | undefined;
  readonly value: ReturnType<typeof playerRuntimeForeground>;
} | null = null;
/** The last interaction shown, which a button that stands between two beats still shows (`useStandingButton`). */
let lastShown: ReturnType<typeof playerRuntimeForeground> = null;
const foreground = computed(() => {
  const session = props.session;
  if (!session) return null;
  const id = actionId.value;
  const importDraft = shownInteraction.value?.importDraft;
  if (
    presented?.plan === session.planToken &&
    presented.reset === props.reset &&
    presented.actionId === id &&
    presented.importDraft === importDraft
  )
    return presented.value;
  const value = playerRuntimeForeground(session);
  if (value !== null) lastShown = value;
  presented =
    id === undefined
      ? null
      : { plan: session.planToken, reset: props.reset, actionId: id, importDraft, value };
  return value;
});
// A form's answers change with each edit, unlike the rest of its presentation.
const form = computed(() => (props.session ? playerRuntimeForm(props.session) : null));
const controls = computed(() =>
  foregroundAt(standingButton.between.value ? lastShown : foreground.value, "controls"),
);
const dialog = computed(() => foregroundAt(foreground.value, "dialog"));
const pacing = computed(() => {
  const gate = props.session ? playerRuntimePacingGate(props.session) : null;
  return gate?.skippable ? gate : null;
});
/**
 * The button that Space in the empty composer activates: a `showButton` (`null`), or the button that `prefill:`
 * preselects; `undefined` without one.
 */
const preselected = computed((): string | null | undefined => {
  const presented = fieldForeground.value;
  if (presented?.kind === "show-button" || standingButton.between.value) return null;
  if (presented?.kind !== "choose") return undefined;
  return presented.options.find((option) => option.preselected)?.id;
});
// `presentedAt`: when the presented interaction appeared: a key pressed earlier, or held down, does not answer it.
const standingButton = useStandingButton({
  session: () => props.session,
  reset: () => props.reset,
  held: () => props.held,
  epoch: () => props.epoch?.() ?? 0,
  resumes: () => passwordResumes.value,
  press: (input) => submission.choose(null, input),
});
const { presentedAt, controlsKey } = standingButton;
let pacedAt = 0;
function press(optionId: string | null, input: "button" | "preselectedKey" = "button") {
  if (optionId === null) standingButton.press(input);
  else submission.choose(optionId, input);
}
// The interaction's controls in the conversation, a form's included, stand in this fieldset: a pointer presses one only
// from a fresh press. Dialogs stand apart.
const answerControls = ref<HTMLFieldSetElement | null>(null);
useFreshPress(
  () => answerControls.value,
  () => presentedAt.value,
);
function activatePreselected() {
  const target = preselected.value;
  if (target === undefined) return;
  press(target, "preselectedKey");
}
// An image request accepts a file through the paperclip or a drop only while it allows files.
const imageRequest = computed(() =>
  foreground.value?.kind === "ask-image" ? foreground.value : null,
);
// A request is one action of one session; its identity is fixed while frequent observations publish new sessions.
const plan = computed(() => props.session?.planToken);
// The paperclip and the drop target are the composer's: they follow the question its field stands for, so an image request
// whose answer is under way offers neither.
const attach = computed(() =>
  fieldForeground.value?.kind === "ask-image" &&
  imageRequest.value?.allowFile === true &&
  props.images &&
  props.capture &&
  plan.value !== undefined &&
  actionId.value !== undefined
    ? {
        accept: imagePickerAccept(imageRequest.value),
        label: "Attach an image",
        request: { plan: plan.value, reset: props.reset, actionId: actionId.value },
      }
    : null,
);
// "Open camera" shows the viewfinder for a request that allows the camera, on the Stage or in the camera window.
const camera = computed(
  () => imageRequest.value?.allowCamera === true && props.images?.camera === true,
);
// The image request's controls stand at the first step until its capture is open, as while Debug inspects a state.
const imageControls = computed((): ImageControls | null => {
  if (!imageRequest.value) return null;
  const view = props.capture?.view.value ?? null;
  return {
    phase: view?.phase ?? "choose",
    camera: camera.value,
    file: attach.value !== null,
    ready: view?.ready ?? false,
  };
});
// Typed text answers an image request only as the exact text of its skip; the notice names the routes it offers.
const imageTextFeedback = computed(() => {
  const skip = imageRequest.value?.skip ?? null;
  const routes =
    attach.value && camera.value
      ? ["Take a photo with the camera", "attach or drop an image"]
      : attach.value
        ? ["Attach an image with the paperclip", "drop it onto the message field"]
        : camera.value
          ? ["Take a photo with the camera"]
          : [];
  if (skip !== null)
    return routes.length === 0
      ? `Choose ${skip} to answer without an image.`
      : `${routes.join(", ")}, or choose ${skip}.`;
  return routes.length === 0 ? "" : `${routes.join(", or ")}.`;
});
type ImageRequestIdentity = NonNullable<typeof attach.value>["request"];
/** Whether the image request the files are for is the one presented now. */
function presents(request: ImageRequestIdentity): boolean {
  return (
    imageRequest.value !== null &&
    props.session?.planToken === request.plan &&
    props.reset === request.reset &&
    actionId.value === request.actionId
  );
}
const readingImage = ref(false);
const root = ref<HTMLElement | null>(null);
// The session's area, which a popup that is not modal centres on, beside the Debug panel.
const composition = computed(() => root.value?.closest<HTMLElement>(".player-composition") ?? null);
// Composer is generic over the image request it reports, so its instance type is named by what is used.
const composer = ref<{
  focusInput(): void;
  selectInput(): void;
  openPicker(): void;
  finishComposition(): void;
} | null>(null);
const formEditor = computed(() => form.value?.editor ?? null);

/** The notice for typed text that answers nothing here. */
function unansweredMessage() {
  return foreground.value?.kind === "show-button"
    ? "Type the exact button text or activate it above."
    : foreground.value?.kind === "form"
      ? invalidAnswerMessage("choice")
      : imageTextFeedback.value;
}
// The composer's slots and the answers given, each with its own controller: the composer's text changes only by the
// player's edits and these controllers (useComposerState), and an answer is checked at once and settled by the runtime
// (useAnswerSubmission). The composer's state comes first because the other two take it at setup; the rest of their
// references to each other are callbacks, called only once all three exist.
/** Whether text typed for a form field or an import stays in the page: its question could not take it now. */
const draftsHeld = computed(
  () => !!props.holdFormDrafts || !props.inputSection || !answerable.value,
);
const composerState = useComposerState({
  draft: (draft) => formUpdates.draft(draft),
  holdDrafts: () => draftsHeld.value,
  fieldChanged: () => submission.clearNotice(),
});
const submission = useAnswerSubmission({
  composer: composerState,
  forms: {
    unacknowledged: (id) => formUpdates.unacknowledged(id),
    commitField: (action, input) => formUpdates.commitField(action, input),
    stepField: (fieldId, typed) => formUpdates.stepField(fieldId, typed),
  },
  session: () => props.session,
  stoppedSession: () => props.stoppedSession ?? null,
  chat: () => props.chat ?? 0,
  epoch: () => props.epoch?.() ?? 0,
  held: () => !!props.held,
  inputEpoch: () => props.inputEpoch?.() ?? 0,
  onEpoch: (work) => props.onEpoch?.(work) ?? (() => {}),
  terminal: () => props.terminal ?? null,
  inputSection: () => props.inputSection,
  prepareInput: () => props.prepareInput?.() ?? true,
  publish: (session) => emit("update:session", session),
  unansweredMessage: () => unansweredMessage(),
  submitLock: (password) => props.lock?.submit({ password, timeLockMs: null }),
  // The question of an answer that was put back takes the focus that nothing has, unless Send gave the answer.
  undone: (record, late) => {
    if (record !== sentBySend && record.origin !== "url") void focusShownAgain(record);
    standingButton.refused(late && record.origin === "button");
  },
});
const formUpdates = useFormUpdates({
  composer: composerState,
  session: () => props.session,
  chat: () => props.chat ?? 0,
  epoch: () => props.epoch?.() ?? 0,
  closed: () => submission.closed(),
  inputSection: () => props.inputSection,
  run: (id, intent) => submission.run(id, intent),
  publish: (session) => emit("update:session", session),
  showNotice: (message) => submission.showNotice(message),
  clearNotice: () => submission.clearNotice(),
  unansweredMessage: () => unansweredMessage(),
});
const { displayed, token: composerToken, lockPhase } = composerState;
const consumed = submission.consumed;
const importDraft = useImportDraft({
  session: () => props.session,
  reset: () => props.reset,
  actionId: () => actionId.value,
  stored: () => (foreground.value?.kind === "import-text" ? foreground.value.text : null),
  answering: () => consumed.value !== null && consumed.value === actionId.value,
  epoch: () => props.epoch?.() ?? 0,
  inputSection: () => props.inputSection,
  holdDrafts: () => draftsHeld.value,
  publish: (session) => emit("update:session", session),
});
/**
 * The session and action of the question in view. It keys an `importText` dialog, so another session's action of the
 * same number is another dialog, whose predecessor's pending reads end with it before they could write a draft.
 */
const questionKey = computed(() =>
  props.session ? `${props.session.planToken}:${props.reset}:${actionId.value}` : "",
);
const importText = importDraft.text;
/**
 * The question whose field the composer shows, from the slot it shows (`useComposerState`'s tenant): while the chat
 * stands in for an answered question, as while a date's or a form's answer is under way, the field is the chat's text
 * field, with its hint and name, not the answered question's control.
 */
const fieldForeground = computed(() =>
  composerState.tenant.value.kind === "chat" &&
  consumed.value !== null &&
  consumed.value === actionId.value
    ? null
    : foreground.value,
);
/** The form field the composer edits, only while its slot shows. */
const fieldEditor = computed(() =>
  composerState.tenant.value.kind === "form" ? formEditor.value : null,
);
const inertSpace = computed(
  () =>
    !lockField.value &&
    (fieldForeground.value?.kind === "choose" ||
      fieldForeground.value?.kind === "show-button" ||
      (fieldForeground.value?.kind === "form" && !formEditor.value) ||
      !fieldForeground.value ||
      submission.pending.value !== null),
);
const feedback = computed(() => submission.notice.value);
onUnmounted(composerState.attach(() => composer.value?.finishComposition()));
onUnmounted(composerState.dispose);
watch(draftsHeld, (held) => {
  if (!held) composerState.resumeDrafts();
});

/** What the shown session presents to the composer, which decides the slot its field shows. */
const descriptor = computed(() =>
  composerDescriptor({
    session: props.session,
    reset: props.reset,
    chat: props.chat ?? 0,
    foreground: foreground.value,
    form: form.value,
    lock: lockField.value,
    consumed: consumed.value,
  }),
);
const composerKey = computed(() => descriptorKey(descriptor.value));
// Before the field renders the new slot, so an edit still under way reaches the slot it was typed in.
watch(composerKey, () => composerState.select(descriptor.value), { immediate: true, flush: "pre" });
/** The field takes no typing for now: a password just sent, a form field's commit, an image read, the lock at work. */
const composerReadonly = computed(() => {
  const tenant = composerState.tenant.value;
  const window = formUpdates.commitWindow.value;
  return (
    readingImage.value ||
    !!lockField.value?.busy ||
    (tenant.kind === "password" && submission.pending.value?.origin === "password") ||
    (tenant.kind === "form" &&
      window !== null &&
      window.actionId === tenant.actionId &&
      window.fieldId === tenant.fieldId)
  );
});
let restoreChoiceFocus = false;
let suppressComposerRefocus = false;
/**
 * Whether the player was typing in the composer when the last interaction gave way to none, so a lock's password field
 * that shows next takes the focus back, also on a touch device, whose keyboard would otherwise close.
 */
let typingBeforeField = false;

function clearFeedback() {
  submission.clearNotice();
}

// The composer edits one form field at a time: it opens with the field's text selected, so typing replaces it and
// Enter keeps it; after the field closes, focus returns to the field's button.
watch(
  () =>
    form.value?.editor
      ? { actionId: form.value.actionId, fieldId: form.value.editor.fieldId }
      : null,
  async (key, closed) => {
    if (key?.actionId === closed?.actionId && key?.fieldId === closed?.fieldId) return;
    // A field that opens, also in a form that resumes, shows its text selected in the composer.
    if (key !== null) {
      composer.value?.selectInput();
      return;
    }
    if (closed === null) return;
    const descriptorAtClose = composerKey.value;
    const chatAtClose = composerState.chatText.value;
    const free = focusMark();
    await nextTick();
    // Focus returns to the closed field's button only when the field showed it as it closed and the chat took the
    // field, not a lock's password or another question's field; and only if nothing changed since (the composer's
    // selection has run by now).
    const shown = composerState.closedField();
    if (
      shown?.actionId !== closed.actionId ||
      shown.fieldId !== closed.fieldId ||
      composerState.tenant.value.kind !== "chat" ||
      composerKey.value !== descriptorAtClose ||
      composerState.chatText.value !== chatAtClose
    )
      return;
    if (!free()) return;
    root.value
      ?.querySelector<HTMLElement>(`[data-form-field="${CSS.escape(closed.fieldId)}"]`)
      ?.focus({ preventScroll: true });
  },
);
// The player's next press dismisses the notice, which takes no room: a press on a control it covers reaches the control.
// A finger's press is its tap, told by the tap's click: a finger that lands may scroll or pinch the page (#7930).
let fingerLanded = false;
useEventListener(
  document,
  "pointerdown",
  (event: PointerEvent) => {
    fingerLanded = event.pointerType === "touch";
    if (feedback.value && !fingerLanded) clearFeedback();
  },
  { capture: true },
);
useEventListener(
  document,
  "click",
  (event: PointerEvent) => {
    // Not a key's click, which names pointer -1; WebKit names its mouse in a tap's.
    if (feedback.value && fingerLanded && event.pointerId !== -1) clearFeedback();
  },
  { capture: true },
);

/**
 * `openUrl` (V30 §33): when this session's own run requested it and the player's recent click lets the browser open a
 * tab, the Playroom opens the address at once and settles the request, so its button never shows. It is admitted like
 * every answer (`useAnswerSubmission`), after the answer still pending settles, and tried once, counted at its
 * admission: one that a block interrupted after that, or that Debug's Return or turning Debug off reinstates with its
 * session, is not tried again. A request a restore, rewind, or reload brought back is
 * never opened by itself, and neither is one written with `alwaysButton: true` or one whose tab the browser did not
 * open: its button opens it.
 */
submission.urlOpener(openRequestedUrl);
// Also once a block that interrupted the request returns: until then it could not be tried.
watch(
  [actionId, answerable, () => props.reset],
  () => {
    const session = props.session;
    if (!session || actionId.value === undefined || foreground.value?.kind !== "open-url") return;
    // Typically an answer the player just gave presents it, within the activation of that answer's click. Host input
    // happens at the observed time; the tab opens only for the request still presented there, and the request is
    // settled only once its tab opened. The submission admits only a request the session's own run asked to open at
    // once, and one that comes while an answer is pending waits for it to settle.
    submission.openUrl(openRequestedUrl, true);
  },
  { immediate: true },
);
/** Opens the address of the `openUrl` request `session` presents in a new tab; whether one opened. */
function openRequestedUrl(session: PlayerSession) {
  const request = playerRuntimeUrlRequest(session);
  return request !== null && openUrlTab(request.url);
}
function focusInput() {
  composer.value?.focusInput();
}

const { defaultFocus } = usePlayerConditions();
function focusByDefault() {
  // Default focus is not keyboard navigation, so it must not reveal a navigation outline.
  document.documentElement.dataset.playerKeyboardFocus = "false";
  focusInput();
}
/** Called before controls outside the interaction go: the question that stays takes the focus that goes with one. */
async function takeReleasedFocus() {
  const released = releasedFocusMark();
  await nextTick();
  if (released() && foreground.value && !dialog.value && defaultFocus()) focusByDefault();
}
defineExpose({ takeReleasedFocus });
// The default focus an `openUrl`'s button is owed, with its focus mark, for when the Playroom's own attempt hides it.
let urlButtonOwed: (() => boolean) | null = null;
watch(
  [actionId, () => props.reset, passwordResumes],
  async () => {
    urlButtonOwed = null;
    const active = document.activeElement;
    const ownedFocus = !!active && !!root.value?.contains(active);
    // Default composer focus when nothing else owns it, where it raises no software keyboard.
    const unownedFocus = (!active || active === document.body) && defaultFocus();
    const composerFocused =
      active instanceof HTMLElement && active.matches("[data-composer-input]");
    const wasEditing =
      (active instanceof HTMLTextAreaElement || composerFocused) && !suppressComposerRefocus;
    typingBeforeField = wasEditing && actionId.value === undefined;
    suppressComposerRefocus = false;
    const returnToChoice = restoreChoiceFocus;
    restoreChoiceFocus = false;
    const keyboardNavigation = document.documentElement.dataset.playerKeyboardFocus === "true";
    const free = focusMark();
    const released = releasedFocusMark();
    clearFeedback();
    await nextTick();
    // The answer's publication goes first.
    await nextTick();
    // A control that took the focus meanwhile, such as a form field's button after its commit, keeps it.
    if (!free()) return;
    // A control that this update removed, such as Start or a button whose time ran out, leaves focus unowned as well.
    const releasedFocus = released() && defaultFocus();
    // Keyboard navigation goes on from one question's controls to the next one's.
    const nextControl =
      keyboardNavigation && !unownedFocus && (ownedFocus || returnToChoice)
        ? root.value?.querySelector<HTMLButtonElement>("[data-foreground-controls] button")
        : null;
    // Progression may restore composer focus, but must not steal it from Tools/dialogs. A popup and an exportText
    // dialog focus their own button, an importText dialog its field.
    if (
      (ownedFocus || returnToChoice || unownedFocus || releasedFocus) &&
      (foreground.value || pacing.value) &&
      !dialog.value
    ) {
      // An `openUrl`'s button stands in for the composer, which takes no answer meanwhile. Where the composer has default
      // focus, the focus is owed again where the Playroom's own attempt hides it, even just after this (`urlButtonOwed`).
      if (foreground.value?.kind === "open-url") {
        if (!keyboardNavigation) document.documentElement.dataset.playerKeyboardFocus = "false";
        if (defaultFocus()) urlButtonOwed = free;
        root.value?.querySelector<HTMLElement>("[data-open-url]")?.focus({ preventScroll: true });
      } else if (wasEditing) focusInput();
      // A date or time control and the text field replace each other; the editing focus Send kept moves to the new one.
      else if (composerFocused && !root.value?.contains(document.activeElement)) focusInput();
      else if (nextControl) nextControl.focus({ preventScroll: true });
      else if (unownedFocus || releasedFocus) focusByDefault();
    }
  },
  { immediate: true },
);
// The focus leaves an answered interaction's controls before they are removed: Chrome works out the page's styles and
// layout inside the removal of a focused element, and then again for the frame (#7130).
watch(
  () => consumed.value !== null && consumed.value === actionId.value,
  (answered) => {
    const active = document.activeElement;
    if (answered && active instanceof HTMLElement && answerControls.value?.contains(active))
      active.blur();
  },
);
// The button shown again takes the focus owed, unless another control or a dialog took the focus meanwhile. The mark
// does not protect a move into the composer while the button is hidden: the button then takes the focus from it.
watch(
  () => consumed.value !== actionId.value && foreground.value?.kind === "open-url",
  async (shown) => {
    const owed = urlButtonOwed;
    if (!shown || owed === null) return;
    urlButtonOwed = null;
    await nextTick();
    if (owed() && !dialog.value)
      root.value?.querySelector<HTMLElement>("[data-open-url]")?.focus({ preventScroll: true });
  },
);

/** The last answer given with one of a question's controls by key, that question, and the control's place in it. */
let pressed: {
  readonly record: PendingAnswer | null;
  readonly question: string;
  readonly control: number;
} | null = null;
/**
 * Records where focus belongs once an answer from a control is settled: a choice pressed from the keyboard keeps its
 * place in the next controls.
 */
function fromControls(answer: () => void) {
  const control =
    document.documentElement.dataset.playerKeyboardFocus === "true"
      ? questionButtons().findIndex((button) => button === document.activeElement)
      : -1;
  restoreChoiceFocus = control !== -1;
  const question = questionKey.value;
  answer();
  pressed = { record: submission.pending.value, question, control };
  if (pressed.record === null) restoreChoiceFocus = false;
}
const questionButtons = () => [
  ...(root.value?.querySelectorAll<HTMLElement>("[data-foreground-controls] button") ?? []),
];
/** `record` was put back: focus on nothing goes to the control it was given with by key, while its question shows. */
async function focusShownAgain(record: PendingAnswer) {
  await nextTick();
  if (document.activeElement !== null && document.activeElement !== document.body) return;
  if (!foreground.value || dialog.value) return;
  const control =
    pressed?.record === record && pressed.question === questionKey.value
      ? questionButtons()[pressed.control]
      : undefined;
  if (control) control.focus({ preventScroll: true });
  else if (defaultFocus()) focusByDefault();
}
/** The link's button: the player's own open, after which no focus the Playroom's attempt owed is given back. */
function openFromButton() {
  urlButtonOwed = null;
  fromControls(() => submission.openUrl(openRequestedUrl, false));
}
watch(submission.pending, (record) => record && standingButton.answering(), { flush: "sync" });
// The focus watch of the next action reads the flags first; a settled answer clears them after it.
watch(submission.pending, (record) => {
  if (record === null)
    void nextTick(() => {
      restoreChoiceFocus = false;
      suppressComposerRefocus = false;
      sentBySend = null;
    });
});
/** The answer Send gave, while it is pending. */
let sentBySend: PendingAnswer | null = null;
/**
 * Enter or Send in the composer. Send keeps the editing focus and the
 * software keyboard as they are (docs/ui/playroom-ui/ANSWER-AND-USE-DIALOGS.md "Input
 * growth, focus, and keyboard behavior"): neither the next interaction's focus watch nor a refusal of its answer gives
 * the field the focus again.
 */
function sendFromComposer(source: "input" | "button") {
  const before = submission.pending.value;
  submission.send(source);
  const record = submission.pending.value;
  if (source !== "button" || record === null || record === before) return;
  sentBySend = record;
  suppressComposerRefocus = true;
}
// The Playroom's controls and fields, which keep their own clicks and keys.
const playerControls = [
  "button, a, input, textarea, select, label, summary, [contenteditable]",
  "[role=button], [role=link], [role=menuitem], [role=separator], [role=slider], [role=tab]",
].join(", ");
// The skippable pacing gate settles from Space in the empty composer or on the conversation, or a stationary primary
// click/tap on Playroom space that is no control, such as a message, its avatar or unused space. Controls, the composer,
// the scrollbar and selections keep their own behavior.
const pacingSkipExclusions = `${playerControls}, .composer-container, [data-slot=scroll-area-scrollbar]`;
function textSelected() {
  const selection = document.getSelection();
  return !!selection && !selection.isCollapsed;
}
function skipPacing(refocusInput: boolean, actionId?: number) {
  if (!pacing.value || textSelected()) return;
  suppressComposerRefocus = !refocusInput;
  void submission.skipPacing(actionId).finally(() =>
    nextTick(() => {
      suppressComposerRefocus = false;
    }),
  );
}
// A press skips the message whose pacing was presented when it began; a gate that elapses while the button is held
// is not replaced by the next message's gate.
let pacingGesture: {
  pointerId: number;
  x: number;
  y: number;
  target: Element;
  actionId: number;
} | null = null;
// The pointers of skipping presses, null while held, else the cleanup timer: a phone's Chrome can send such a press's
// click late, once the gate's end has put a control there (#3089). Until that pointer's next down, its cancel, its click
// or the cleanup, a click identifying it presses no control; only that pointer's events change its entry.
const pacingPresses = new Map<number, number | null>();
function forgetPacingPress(pointerId: number) {
  const timer = pacingPresses.get(pointerId);
  if (timer != null) window.clearTimeout(timer);
  return pacingPresses.delete(pointerId);
}
// In capture, so that a down a control stops before it bubbles still ends its pointer's earlier press.
for (const type of ["pointerdown", "pointercancel"] as const)
  useEventListener(document, type, (event: PointerEvent) => forgetPacingPress(event.pointerId), {
    capture: true,
  });
useEventListener(
  document,
  "pointerup",
  (event: PointerEvent) => {
    const pointerId = event.pointerId;
    if (pacingPresses.get(pointerId) === null)
      pacingPresses.set(
        pointerId,
        window.setTimeout(() => forgetPacingPress(pointerId), LATE_CLICK_MS),
      );
  },
  { capture: true },
);
onUnmounted(() => {
  for (const pointerId of pacingPresses.keys()) forgetPacingPress(pointerId);
});
useEventListener(document, "pointerdown", (event: PointerEvent) => {
  const composition = root.value?.closest(".player-composition");
  pacingGesture =
    pacing.value &&
    event.button === 0 &&
    event.isPrimary &&
    event.target instanceof Element &&
    composition?.contains(event.target) &&
    !event.target.closest(pacingSkipExclusions)
      ? {
          pointerId: event.pointerId,
          x: event.clientX,
          y: event.clientY,
          target: event.target,
          actionId: pacing.value.actionId,
        }
      : null;
  if (pacingGesture !== null) pacingPresses.set(event.pointerId, null);
});
useEventListener(
  document,
  "click",
  (event: MouseEvent) => {
    // A key's click names pointer -1; 0 can be a mouse's.
    if (!(event instanceof PointerEvent) || event.pointerId === -1) return;
    if (!forgetPacingPress(event.pointerId)) return;
    if (!(event.target instanceof Element) || event.target.closest(playerControls) === null) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  },
  { capture: true },
);
useEventListener(document, "pointermove", (event: PointerEvent) => {
  if (
    pacingGesture?.pointerId === event.pointerId &&
    Math.hypot(event.clientX - pacingGesture.x, event.clientY - pacingGesture.y) > 4
  )
    pacingGesture = null;
});
// The player's scrolling while the button is held is reading, not a skip: a pan cancels the pointer, a wheel or a
// conversation key moves the view (`playerMoved`). The conversation's own scrolling, as it follows a message, is not
// the player's (#7641).
for (const type of ["pointercancel", "wheel"] as const)
  useEventListener(document, type, () => (pacingGesture = null), { capture: true, passive: true });
function playerMoved() {
  pacingGesture = null;
}
useEventListener(document, "pointerup", (event: PointerEvent) => {
  const gesture = pacingGesture;
  pacingGesture = null;
  if (gesture?.pointerId === event.pointerId && gesture.target.isConnected)
    skipPacing(false, gesture.actionId);
});
function conversationSpace(event: KeyboardEvent) {
  const space = answerSpace(
    {
      pacing: !fieldForeground.value && !!pacing.value,
      preselected: preselected.value !== undefined,
      inertSpace: inertSpace.value,
      presentedAt: presentedAt.value,
      pacedAt,
    },
    event,
    true,
  );
  if (space === "skip") skipPacing(false, pacing.value?.actionId);
  else if (space === "activate") activatePreselected();
}
const transcript = ref<InstanceType<typeof Transcript> | null>(null);
function returnedToLatest() {
  if (defaultFocus()) focusInput();
  else transcript.value?.focusConversation();
}
// Back to live: Debug's rewind bar goes. Focus a live control took stays; focus it left on nothing goes to the live
// interaction's first control, such as its first choice, else where Return to latest gives it, and to the conversation
// where the composer takes none.
watch(
  () => props.held,
  async (held, before) => {
    if (held || !before) return;
    const lost = () => document.activeElement === null || document.activeElement === document.body;
    await nextTick();
    if (!lost()) return;
    const control = root.value?.querySelector<HTMLElement>(
      "[data-foreground-controls] button:not(:disabled)",
    );
    if (control) control.focus({ preventScroll: true });
    else returnedToLatest();
    await nextTick();
    if (lost()) transcript.value?.focusConversation();
  },
);

// Typing focus stays in the composer (docs/ui/playroom-ui/ANSWER-AND-USE-DIALOGS.md "Input growth, focus, and keyboard
// behavior") where it has default focus: a click on Playroom content that is no control, which moves focus to the
// conversation or the page, gives it back. A click that selected text keeps it, as focusing the composer would clear the
// selection.
useEventListener(document, "click", (event: MouseEvent) => {
  const target = event.target;
  if (
    event.button === 0 &&
    defaultFocus() &&
    !textSelected() &&
    target instanceof Element &&
    composition.value?.contains(target) &&
    !target.closest(playerControls)
  )
    focusInput();
});
// So does a click on a control that stays in place and would keep it: a permanent button, the theme and fullscreen
// controls, or a button of the camera view, also in its floating window outside the composition. One pressed from the
// keyboard, whose click has no click count, keeps it. Its focus goes before the press runs, which may remove a
// permanent button or let focus move to the next one. While the composer has nothing to answer, such as while a
// permanent button's block runs, it takes no focus; focus that belongs to nothing returns to it with the next
// interaction or message pacing.
const inPlaceControls =
  "[data-permanent-button], [data-theme-mode-control], [data-fullscreen-control], [data-viewfinder-controls] button";
useEventListener(
  document,
  "click",
  (event: MouseEvent) => {
    const button =
      event.target instanceof Element ? event.target.closest<HTMLElement>(inPlaceControls) : null;
    if (
      button &&
      event.detail > 0 &&
      event.button === 0 &&
      defaultFocus() &&
      !textSelected() &&
      (composition.value?.contains(button) || button.closest("[data-floating-viewfinder]") !== null)
    ) {
      button.blur();
      focusInput();
    }
  },
  { capture: true },
);
// A message's pacing gives the composer its default focus when focus belongs to nothing, as an interaction does, such
// as after a button pressed with the mouse left with its interaction.
watch(
  () => pacing.value?.actionId,
  async (gate) => {
    if (gate === undefined) return;
    pacedAt = performance.now();
    await nextTick();
    const active = document.activeElement;
    if ((!active || active === document.body) && defaultFocus()) focusByDefault();
  },
);

/**
 * Makes one chosen or dropped file the preview of the image request the files are for, which "Use image" then answers
 * with. Files for a request that is no longer presented, such as one a timer's request replaced while the picker was
 * open, change nothing. The file is checked and stored first; when the request ended or the session was replaced
 * meanwhile, or the session is not ready for input (`prepareInput`), the stored image is dropped.
 */
async function submitImage(files: readonly File[], target: ImageRequestIdentity) {
  const request = imageRequest.value;
  const { images, capture } = props;
  if (
    !request ||
    !images ||
    !capture ||
    submission.pending.value ||
    readingImage.value ||
    !presents(target)
  )
    return;
  if (files.length !== 1) {
    submission.showNotice("Choose one image.");
    return;
  }
  readingImage.value = true;
  try {
    const stored = await images.store(files[0]!, request);
    if ("message" in stored) {
      if (presents(target)) submission.showNotice(stored.message);
      return;
    }
    // Behind a block the request's steps are closed, so the file is its preview once it can be answered.
    const ready =
      presents(target) &&
      (await submission.answerable()) &&
      (await (props.prepareInput?.() ?? true));
    if (!ready || !presents(target) || !capture.choose(stored.reference))
      images.discard(stored.reference);
  } finally {
    readingImage.value = false;
  }
}

/**
 * Moves the image request's steps at the player's control. "Upload file" opens the picker at once, within the press;
 * the other controls first ready the session for input (`prepareInput`), as an answer does.
 */
async function imageControl(control: ImageControl) {
  const capture = props.capture;
  if (!capture || !props.session || submission.pending.value || readingImage.value) return;
  if (control === "file") return composer.value?.openPicker();
  if (control === "use") return fromControls(() => submission.useImage(capture.answer("button")));
  const answerable = submission.answerable();
  if (answerable !== true && !(await answerable)) return;
  // Another control may have answered the request meanwhile, as Skip.
  if (submission.pending.value || readingImage.value) return;
  const ready = props.prepareInput?.() ?? true;
  if (ready !== true && !(await ready)) return;
  if (control === "camera") capture.openCamera();
  else if (control === "photo") void capture.takePhoto();
  else if (control === "timer") void capture.selfTimer();
  else if (control === "back") capture.back();
  else capture.retry();
}

// The password field of `password: askPassword(...)` starts empty each time it shows, also after a block interrupted it,
// and takes focus as an ask's field does.
watch(
  () => lockField.value?.key,
  async (key) => {
    if (key === undefined) return;
    clearFeedback();
    presentedAt.value = performance.now();
    const active = document.activeElement;
    const unowned = (!active || active === document.body) && defaultFocus();
    const owned = !!active && !!root.value?.contains(active);
    const typing = typingBeforeField;
    typingBeforeField = false;
    const free = focusMark();
    await nextTick();
    if (free() && (unowned || owned || typing)) focusInput();
  },
);

/** Back, or Escape, in the lock's repeated password: both entries go, and the password is asked again. */
function askPasswordAgain() {
  composerState.restartLock();
  clearFeedback();
  focusInput();
}
/** Escape: in the lock's repeated password it asks the password again; in a form field it closes the field. */
function escape() {
  if (lockPhase.value === "repeat") askPasswordAgain();
  else if (formEditor.value) formUpdates.dismissField();
}
</script>

<template>
  <div ref="root" data-runtime-interaction class="contents">
    <ConversationSurface>
      <template #default="{ bottomInset }">
        <Transcript
          ref="transcript"
          :key="transcriptKey"
          :entries="entries"
          :speakers="speakers"
          :revision="revision ?? 0"
          :jumped-revision="jumpedRevision ?? -1"
          :removed-rows="removedRows ?? []"
          :later-from="laterFrom ?? null"
          :pending="submission.predicted.value"
          :bottom-inset="bottomInset"
          :held="held"
          @space="conversationSpace"
          @returned="returnedToLatest"
          @moved="playerMoved"
        >
          <template #foreground>
            <!-- An answered interaction's controls go at once; a refusal shows them again. -->
            <!-- While held they show unavailable: the fieldset disables every control in it. -->
            <fieldset
              v-if="consumed !== actionId"
              ref="answerControls"
              :disabled="held"
              class="contents"
            >
              <FormControls
                v-if="form && foreground?.kind === 'form'"
                :key="actionId ?? 0"
                :form="form"
                :accessible-name="foreground.accessibleName"
                @step="(fieldId) => formUpdates.stepField(fieldId)"
                @submit="fromControls(() => submission.submitForm())"
                @cancel="fromControls(() => submission.cancelForm())"
                @dismiss="formUpdates.dismissField()"
                @clear="formUpdates.clearField()"
              />
              <ForegroundControls
                v-else
                :key="controlsKey"
                :foreground="controls"
                :disabled="readingImage"
                :image="imageControls"
                @activate="(optionId) => fromControls(() => press(optionId))"
                @skip="fromControls(() => submission.skipImage())"
                @open="openFromButton"
                @image="imageControl"
              />
            </fieldset>
            <!-- Status text only: it is not announced each second and takes no input. -->
            <p
              v-if="debugCountdown"
              class="flex justify-center pt-2 text-xs text-muted-foreground"
              data-debug-countdown
            >
              {{ debugCountdown }}
            </p>
          </template>
        </Transcript>
      </template>
      <template #interaction>
        <!-- Above the composer, so the transcript's inset makes room for it. -->
        <slot name="end" />
        <!-- Outside the chat; while it waits, the composer takes no answer. -->
        <template v-if="dialog && consumed !== actionId">
          <PopupDialog
            v-if="dialog.kind === 'popup'"
            :key="actionId ?? 0"
            :message="dialog.message"
            :button-text="dialog.buttonText"
            :modal="popupModal ?? true"
            :area="composition"
            :disabled="held"
            @close="submission.closePopup()"
          />
          <ExportTextDialog
            v-else-if="dialog.kind === 'export-text'"
            :key="actionId ?? 0"
            :title="dialog.title"
            :text="dialog.text"
            :file-name="dialog.fileName"
            :modal="popupModal ?? true"
            :area="composition"
            :close-disabled="held"
            @close="submission.closeExport()"
          />
          <ImportTextDialog
            v-else-if="dialog.kind === 'import-text'"
            :key="questionKey"
            v-model:text="importText"
            :title="dialog.title"
            :modal="popupModal ?? true"
            :area="composition"
            :disabled="held"
            @refused="
              (refused) =>
                refused === null
                  ? notices?.withdraw(playerNoticeKeys.importTextRefused)
                  : notices?.publish(playerNotices.importTextRefused(refused))
            "
            @import="(text) => (importDraft.settle(), submission.importText(text))"
            @cancel="(importDraft.settle(), submission.cancelImport())"
          />
          <template v-else>{{ shownNowhere(dialog) }}</template>
        </template>
        <LockDialog
          v-if="session && lock && lockDialog"
          :key="lockDialog.dialog.key"
          :dialog="lockDialog.dialog"
          :busy="lockDialog.busy"
          :draft="lock.draft?.value ?? null"
          :modal="popupModal ?? true"
          :area="composition"
          @submit="lock.submit"
          @cancel="lock.cancel"
        />
        <Composer
          ref="composer"
          :disabled="
            !session ||
            held ||
            session.state.status === 'halted' ||
            session.state.status === 'failed' ||
            (locking && !lockField) ||
            fieldForeground?.kind === 'popup' ||
            fieldForeground?.kind === 'export-text' ||
            fieldForeground?.kind === 'import-text' ||
            fieldForeground?.kind === 'open-url'
          "
          :pacing="!fieldForeground && !!pacing"
          :preselected="preselected !== undefined"
          :inert-space="inertSpace"
          :fresh-after="presentedAt"
          :value="displayed"
          :token="composerToken"
          :readonly="composerReadonly"
          :placeholder="
            lockField
              ? lockPhase === 'repeat'
                ? 'Repeat it'
                : (lockField.hint ?? 'Password')
              : locking ||
                  fieldForeground?.kind === 'popup' ||
                  fieldForeground?.kind === 'export-text' ||
                  fieldForeground?.kind === 'import-text' ||
                  fieldForeground?.kind === 'open-url'
                ? ''
                : fieldEditor
                  ? fieldEditor.hint
                  : fieldForeground && 'hint' in fieldForeground
                    ? fieldForeground.hint
                    : 'Type your response…'
          "
          :attach="attach"
          :password="composerState.tenant.value.kind === 'password' || lockField !== null"
          :repeated="lockPhase === 'repeat'"
          :accessible-name="
            lockField
              ? lockPhase === 'repeat'
                ? 'Repeat password'
                : 'Password'
              : (fieldEditor?.label ?? fieldForeground?.accessibleName ?? 'Response')
          "
          :input-mode="
            fieldEditor
              ? fieldEditor.inputMode
              : fieldForeground?.kind !== 'ask-number'
                ? 'text'
                : fieldForeground.integer
                  ? 'numeric'
                  : 'decimal'
          "
          :input-type="
            fieldEditor
              ? fieldEditor.inputType
              : fieldForeground && 'isoText' in fieldForeground && fieldForeground.isoText
                ? 'text'
                : fieldForeground?.kind === 'ask-date'
                  ? 'date'
                  : fieldForeground?.kind === 'ask-time'
                    ? 'time'
                    : fieldForeground?.kind === 'ask-datetime'
                      ? 'datetime-local'
                      : 'text'
          "
          :feedback="feedback"
          @edit="composerState.edit"
          @submit="sendFromComposer"
          @skip="skipPacing(true)"
          @activate="activatePreselected"
          @escape="escape"
          @back="askPasswordAgain"
          @files="submitImage"
        />
      </template>
    </ConversationSurface>
  </div>
</template>
