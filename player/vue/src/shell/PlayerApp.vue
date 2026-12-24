<script setup lang="ts">
import {
  computed,
  nextTick,
  onBeforeUnmount,
  onErrorCaptured,
  onScopeDispose,
  provide,
  ref,
  shallowRef,
  watch,
} from "vue";
import { useEventListener, useResizeObserver } from "@vueuse/core";
import { Bug, SquareSplitHorizontal } from "@lucide/vue";
import SidebarTrigger from "@/components/ui/sidebar/SidebarTrigger.vue";
import Tooltip from "@/components/ui/tooltip/Tooltip.vue";
import TooltipContent from "@/components/ui/tooltip/TooltipContent.vue";
import TooltipTrigger from "@/components/ui/tooltip/TooltipTrigger.vue";
import type {
  PlayerSpeakerPresentation,
  PlayerTimerPresentation,
} from "../../../presentation/model.js";
import type { PlayerThemeIntent } from "../../../theme/palette.js";
import { PHOTO_FAMILIES } from "../../../theme/photo-theme.js";
import AbTestsPanel from "./AbTestsPanel.vue";
import DebugPanel from "../debug/DebugPanel.vue";
import DebugStorage from "../debug/DebugStorage.vue";
import DebugStatus from "../debug/DebugStatus.vue";
import FloatingViewfinder, { type FloatingPlace } from "../stage/FloatingViewfinder.vue";
import ImageCapture from "../stage/ImageCapture.vue";
import PlayerComposition from "./PlayerComposition.vue";
import UpdateBoundary from "./UpdateBoundary.vue";
import PlayerNotificationCenter from "../notifications/PlayerNotificationCenter.vue";
import PlayerToasts from "../notifications/PlayerToasts.vue";
import PlayerToolsShell, { type PlayerTool } from "./PlayerToolsShell.vue";
import PlayerTopBar from "./PlayerTopBar.vue";
import PermanentButtons from "../interaction/PermanentButtons.vue";
import RuntimeInteraction from "../interaction/RuntimeInteraction.vue";
import ScriptProblems, { type ScriptFailure } from "../start-and-end/ScriptProblems.vue";
import ConfirmDialog from "./ConfirmDialog.vue";
import SessionActivation from "../start-and-end/SessionActivation.vue";
import type { RoomExit } from "./hostedRoom";
import Stage from "../stage/Stage.vue";
import StageRightRail from "../stage/StageRightRail.vue";
import TimerRegion from "../interaction/TimerRegion.vue";
import { speakerAvatarFailure, speakerAvatarSource } from "../transcript/speakerAvatar";
import { sceneTimeRefresh } from "../session/useRuntimeSceneClock";
import { enhancedTranscriptContrast } from "../transcript/transcriptContrast";
import { isRemovedEntry } from "../transcript/transcriptPresentation";
import { explainValues } from "../transcript/explainValues";
import { usePlayerDebug } from "../debug/usePlayerDebug";
import { debugStageImage } from "../debug/debugStageImage";
import { playerLastKnownPlace, playerRuntimeCalls } from "../../../runtime/runtime-view.js";
import DebugExportDialog from "../debug/history/DebugExportDialog.vue";
import SessionEndDialog from "../start-and-end/SessionEndDialog.vue";
import SessionErrorDialog from "../start-and-end/SessionErrorDialog.vue";
import RestartDetailsDialog from "../notifications/RestartDetailsDialog.vue";
import SessionWaitDialog from "../start-and-end/SessionWaitDialog.vue";
import { useUnansweredWait } from "../start-and-end/useUnansweredWait";
import RandomDrawPicker from "../debug/random/RandomDrawPicker.vue";
import { useRandomDrawGuard } from "../debug/random/useRandomDrawGuard";
import RewindInspection from "../debug/history/RewindInspection.vue";
import { rewindRows } from "../debug/history/rewindPresentation";
import { useDebugExport } from "../debug/history/useDebugExport";
import { playerNoticeKeys, playerNotices } from "../../../presentation/notices.js";
import { usePlayerKeyboardFocus } from "./usePlayerKeyboardFocus";
import { useHeldKeyGuard } from "./heldKeys";
import { usePlayerNotifications } from "../notifications/usePlayerNotifications";
import { useMessageUpdateAnnouncements } from "../transcript/useMessageUpdateAnnouncements";
import {
  browserStorage,
  migratePhotoTransition,
  usePlayerNumberPreference,
  usePlayerPreference,
} from "./usePlayerPreference";
import type { PlayerSessionHost } from "../session/usePlayerSession";
import { SESSION_EXPORT_UNAVAILABLE } from "../session/persistence/useSessionTransfer";
import type { UnansweredRequest } from "../../../engine-bridge/client.js";
import {
  CONTROLS_TINT_OPTIONS,
  CONTROLS_TINT_STRENGTHS,
  defaultPlayerThemeIntents,
  usePlayerTheme,
} from "./usePlayerTheme";
import { PHOTO_FADE_TIME_OPTIONS, PHOTO_FADE_TIMES, usePhotoColour } from "../stage/usePhotoColour";
import { useCanvasFade } from "../stage/useCanvasFade";
import {
  preloadStagePhotos,
  prepareStagePhoto,
  stagePhotoCacheReadsOnly,
  usePlanPhotoPreload,
} from "../stage/stagePhotos";
import { useStagePhoto } from "../stage/useStagePhoto";

// Product Playroom composition. The development preview supplies tools, a Stage media override, the right rail and an
// overlay only through these props and slots; production builds do not import it.
const props = withDefaults(
  defineProps<{
    player: PlayerSessionHost;
    /** The script's title and author for the title bar, each empty when unknown. */
    title?: string;
    author?: string;
    /** The package's name from its host, empty when unknown. */
    packageName?: string;
    media?: { src: string; alt: string } | undefined;
    tools?: readonly PlayerTool[];
    /** Why the script cannot start; shown instead of Start. */
    failure?: ScriptFailure | null;
    /** A hosted room's way back to its parent's hallway: the end and stop dialogs' Exit. */
    exit?: RoomExit | null;
  }>(),
  { title: "", author: "", packageName: "", tools: () => [], failure: null, exit: null },
);
// The hallway's Exit, in either room: a hosted Playroom's parent keeps both (#6097).
const roomExit = computed(() => props.exit);
// The camera view's window keeps the place the user gave it while the Playroom is mounted.
const floatingPlace = ref<FloatingPlace | null>(null);
// An image request's camera step shows its viewfinder in the camera window the script shows, otherwise on the Stage,
// where it shows the camera instead of any camera view the script shows there. Its first step shows the preview on the
// Stage, over the Stage image and any camera view there.
const imageSteps = computed(() => props.player.imageCapture.view.value);
const capture = computed(() =>
  imageSteps.value !== null && imageSteps.value.phase !== "choose" ? imageSteps.value : null,
);
const imagePreview = computed(() =>
  imageSteps.value?.phase === "choose" && imageSteps.value.preview !== null
    ? { src: imageSteps.value.preview, alt: "Preview of your image" }
    : null,
);
const captureInWindow = computed(
  () => capture.value !== null && props.player.viewfinderPlacement.value === "window",
);
const stageCamera = computed(() =>
  capture.value && !captureInWindow.value
    ? capture.value.track
    : props.player.viewfinderPlacement.value === "stage"
      ? props.player.viewfinder.value
      : null,
);
const themeIntent = defineModel<PlayerThemeIntent>("themeIntent", {
  default: () => defaultPlayerThemeIntents.light,
});

usePlayerKeyboardFocus();
useHeldKeyGuard();
const messageUpdateAnnouncement = useMessageUpdateAnnouncements(props.player);
// "Back to live." once the hold whose release resumed the live session ended (Return or Debug off).
const rewindReturned = computed(
  () => props.player.rewind.owner.returned.value && !props.player.rewind.inspecting.value,
);
provide(
  enhancedTranscriptContrast,
  computed(() => themeIntent.value.contrast === "high"),
);
provide(speakerAvatarSource, props.player.resolveAsset);
provide(sceneTimeRefresh, props.player.refreshSceneTimeWhile);
provide(speakerAvatarFailure, props.player.avatarFailed);
// Each mode starts from its own default palette; the contrast choice carries over.
// Playroom Settings and the A/B tests panel persist in this browser. Contrast is part of the theme intent.
const storedContrast = usePlayerPreference("player-contrast", ["standard", "high"], "standard");
// The light/dark choice persists like contrast; a player who never chose gets the default mode.
const storedMode = usePlayerPreference(
  "player-theme-mode",
  ["light", "dark"],
  themeIntent.value.mode,
);
const contrast = computed({
  get: () => themeIntent.value.contrast,
  set: (value) => (themeIntent.value = { ...themeIntent.value, contrast: value }),
});
// One assignment: a bound model (the development preview) gives back its own intent until the next render.
themeIntent.value = {
  ...(storedMode.value === themeIntent.value.mode
    ? themeIntent.value
    : defaultPlayerThemeIntents[storedMode.value]),
  contrast: storedContrast.value,
};
// Sync both ways: Settings, the mode control and Theme Lab edit the intent; another tab edits storage.
watch(contrast, (value) => (storedContrast.value = value));
watch(storedContrast, (value) => {
  if (contrast.value !== value) contrast.value = value;
});
// The A/B tests (owner decisions 2026-10-14): the title bar defaults to A, the photo accent to B, the theme's, the
// photo colour family to Vibrant when its swatch covers at least 3 % of the photo, else Muted, the photo colour fade
// time to B, 0.3 s, and the controls tint to A, off.
const titlebarOption = usePlayerPreference("player-titlebar-variant", ["left", "overlap"], "left");
// A new key: until B became the default, every browser stored the default A on its first load.
const photoAccentOption = usePlayerPreference(
  "player-photo-accent-v2",
  ["photo", "theme"],
  "theme",
);
const photoFamily = usePlayerPreference("player-photo-family", PHOTO_FAMILIES, "large-vibrant");
const photoFamilyShare = usePlayerNumberPreference(
  "player-photo-family-share",
  { min: 0, max: 100 },
  3,
);
migratePhotoTransition(browserStorage());
const photoFadeTime = usePlayerPreference(
  "player-photo-fade-time",
  PHOTO_FADE_TIME_OPTIONS,
  "0.3s",
);
const controlsTint = usePlayerPreference("player-controls-tint", CONTROLS_TINT_OPTIONS, "off");
// Settings' switch for the A/B tests panel, on unless turned off.
const storedAbTestsMenu = usePlayerPreference("player-ab-tests-menu", ["on", "off"], "on");
const abTestsMenu = computed({
  get: () => storedAbTestsMenu.value === "on",
  set: (on) => (storedAbTestsMenu.value = on ? "on" : "off"),
});
function showThemeMode(mode: PlayerThemeIntent["mode"]) {
  if (themeIntent.value.mode !== mode)
    themeIntent.value = {
      ...defaultPlayerThemeIntents[mode],
      contrast: themeIntent.value.contrast,
    };
}
function toggleThemeMode() {
  showThemeMode(themeIntent.value.mode === "dark" ? "light" : "dark");
}
watch(
  () => themeIntent.value.mode,
  (mode) => (storedMode.value = mode),
);
watch(storedMode, showThemeMode);
// A hosted Playroom's parent shows its dialogs in this theme's mode.
watch(
  () => themeIntent.value.mode,
  (mode) => void props.player.showParentTheme?.(mode === "dark").catch(() => {}),
  { immediate: true },
);

const session = computed(() => props.player.session.value);
// The overlay reads the failure, not the session, so that a publication that leaves it alone updates no dialog.
const sessionFailure = computed(() => session.value?.state.failure ?? null);
// Whether the rail shows timers, apart from what they show, so that a timer's tick updates its display alone.
const timersShown = computed(() => props.player.timers.value.length > 0);
// The rail's timers as a set, the same array while only their times move, and each one's latest entry, which its display
// reads itself: a tick then updates the display alone, not the region's transition group (#7145).
const timerSet = shallowRef<readonly PlayerTimerPresentation[]>(props.player.timers.value);
watch(
  () => props.player.timers.value,
  () => {
    const timers = props.player.timers.value;
    const shown = timerSet.value;
    const same =
      shown.length === timers.length &&
      timers.every(
        (timer, index) =>
          timer.id === shown[index]!.id &&
          timer.kind === shown[index]!.kind &&
          timer.name === shown[index]!.name,
      );
    if (!same) timerSet.value = props.player.timers.value;
  },
);
const liveTimer = (id: string) => props.player.timers.value.find((timer) => timer.id === id);
// The Debug menu adds the Debug panel first in the tools menu.
// Debug starts with the menu and auto-skip off; the debug room starts with the menu on (`usePlayerDebug`).
const debug = usePlayerDebug(props.player, { menu: false, autoSkip: false });
// A notice for Debug shows only in the debug room (owner, #3040 comment 68089).
const notifications = usePlayerNotifications(
  props.player.notices,
  computed(() => props.player.rooms.current.value === "debug"),
);
// The draw the session is paused at while Debug chooses random outcomes, with its site and source for the picker.
const randomPicker = computed(() => {
  const random = debug.random.value;
  const draw = random?.draw.value ?? null;
  if (random === null || draw === null || inputRetired.value) return null;
  const site = random.sites.value.get(draw.site) ?? null;
  return {
    random,
    draw,
    site,
    // The draw's path starts at the package, by its name, else by the script's title.
    root: props.packageName || props.title || null,
  };
});
useRandomDrawGuard(() => randomPicker.value !== null);
// A debug export for a developer, from the error dialog, Settings or the Debug panel where the page offers it
// (`debugExportOffered`, DEBUGGER.md "Debug export").
const debugExport = useDebugExport(
  props.player,
  () => props.title,
  // Read as the export's capture is delivered: what derives from a session reads `shown`, the store's matching view.
  (shown) => ({
    player: {
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
      devicePixelRatio: window.devicePixelRatio,
      coarsePointer: window.matchMedia("(any-pointer: coarse)").matches,
      hover: window.matchMedia("(any-hover: hover)").matches,
      theme: themeIntent.value.mode,
      contrast: themeIntent.value.contrast,
      activation: props.player.activation.value,
      userAgent: navigator.userAgent,
      language: navigator.language,
    },
    // What the Playroom observed, as Debug's Now view and the notices show it, also with the Debug panel closed.
    host: {
      stage: (({ status, path }) => ({ status, path }))(
        debugStageImage(props.player, {
          covered: stageCamera.value !== null,
          overridden: props.media !== undefined,
          session: shown,
        }),
      ),
      // The active media, as Debug's Now view lists them, from the critical view.
      media: (shown === null ||
      (shown.state.status !== "running" && shown.state.status !== "waiting")
        ? []
        : shown.state.media
      ).map(({ mediaId, media, loaded, state, source }) => ({
        mediaId,
        media,
        loaded,
        state,
        source,
      })),
      notices: props.player.notices.value.map(({ key, level, message }) => ({
        key,
        level,
        message,
      })),
      debugLog: debug.log.value?.lines.value.map((line) => line.text) ?? null,
    },
  }),
);
// Each opening mounts the dialog anew: a dialog stacks by when it was mounted, so it then stays above one mounted since
// the page loaded, such as Settings in the narrow tools drawer, which it opens from.
const debugExportOpening = ref(0);
function openDebugExport() {
  if (!debugExport.open.value) debugExportOpening.value += 1;
  debugExport.open.value = true;
}
// An exception in the Playroom's own interface is a Playroom error: it is reported and logged, and can be exported where
// the page offers the debug export.
onErrorCaptured((error) => {
  props.player.reportHostError(error);
});
const debugTool: PlayerTool = { name: "Debug", icon: Bug };
const abTestsTool: PlayerTool = { name: "A/B tests", icon: SquareSplitHorizontal };
const toolsShell = ref<InstanceType<typeof PlayerToolsShell> | null>(null);
// Session end and failure (docs/ui/playroom-ui/START-RESUME-AND-END-A-SESSION.md "Session end and failure"). An ordinary end opens the end
// dialog by itself, and each stop the stop dialog. Like the debug export, each opening of either dialog mounts it anew,
// so it stays above Settings or the notification panel.
const endDialogOpen = ref(false);
const endDialogOpening = ref(0);
// Building the end dialog takes a phone about 100 ms, so it waits for the frame that shows the last message (#7822): the
// timeout runs once that frame is drawn. A session started or stopped meanwhile gets no end dialog.
watch(props.player.endings, () => {
  if (props.player.hostError.value !== null) return;
  const ended = props.player.generation.value;
  requestAnimationFrame(() =>
    setTimeout(() => {
      if (props.player.generation.value !== ended || props.player.hostError.value !== null) return;
      if (!endDialogOpen.value) endDialogOpening.value += 1;
      endDialogOpen.value = true;
    }),
  );
});
// The start page (docs/ui/playroom-ui/START-RESUME-AND-END-A-SESSION.md "Session start and user
// activation") shows while no session is shown, or one waits for its
// Start or Continue. After `exit` the session stays behind the end dialog, so its last messages stay visible; closing
// the dialog returns to the start page, whose Start then takes focus.
const onStartPage = computed(
  () => props.player.session.value === null || props.player.activation.value !== null,
);
// Once its session stopped, or a prepared Start or Continue owns the page, the shown session takes no input
// (`inputEpoch`), and nothing of it that could keep the player from the page stays presented: the interaction gets no
// session, so its dialogs close, and the random draw picker goes with its guard.
const inputRetired = computed(() => props.player.stopped.value || onStartPage.value);
const interaction = ref<InstanceType<typeof RuntimeInteraction> | null>(null);
const startPage = ref<InstanceType<typeof SessionActivation> | null>(null);
// For a script with storage, turning Debug on in the normal room (DEBUGGER.md "Debug room") goes on in the debug room,
// with a copy of the normal session that runs. Overwriting a debug session with it is confirmed first, the only
// confirmation; it stacks above Settings, which it opens from, as the debug export dialog does.
const overwritingDebugSession = ref(false);
const overwriteOpening = ref(0);
function setDebugMenu(on = false) {
  const rooms = props.player.rooms;
  // A hosted Playroom's live session goes on in the Debug room at its parent, which asks the same question there.
  if (on && rooms.copies.value && rooms.toDebugRoom !== null) rooms.toDebugRoom();
  else if (on && rooms.copies.value && rooms.debugSessionExists.value) {
    overwriteOpening.value += 1;
    overwritingDebugSession.value = true;
  } else debug.menu.value = on;
}
function overwriteDebugSession() {
  overwritingDebugSession.value = false;
  debug.menu.value = true;
}
// A reload stays in the room shown: once play goes on in the debug room, the address says so.
watch(
  () => props.player.rooms.current.value,
  (room) => {
    if (room !== "debug" || typeof window === "undefined") return;
    const url = new URL(window.location.href);
    if (url.searchParams.get("room") === "debug") return;
    url.searchParams.set("room", "debug");
    window.history.replaceState(window.history.state, "", url);
  },
  { immediate: true },
);
watch(endDialogOpen, (open, wasOpen) => {
  if (!wasOpen || open) return;
  // A hosted room's end dialog closes only as the room goes (its Exit).
  if (roomExit.value !== null) return;
  void props.player.toStartPage().then(async () => {
    await nextTick();
    startPage.value?.focusIfIdle();
  });
});
const errorDialogOpen = ref(false);
const errorDialogOpening = ref(0);
// At once, so that the session never takes a closed dialog for an open one.
watch(errorDialogOpen, (open) => props.player.stopDialogOpened(open), { flush: "sync" });
function showErrorDetails() {
  if (!errorDialogOpen.value) errorDialogOpening.value += 1;
  errorDialogOpen.value = true;
}
// The stop dialog opens by itself when a session fails as it plays (not when Debug's rewind restores a failure), at the
// Playroom's error stop, and once a lost connection's recovery is offered, also again after a recovery click failed.
watch(props.player.failures, showErrorDetails);
watch(
  () => props.player.hostError.value !== null,
  (stopped) => stopped && showErrorDetails(),
);
watch(
  () => props.player.recovery.value !== null,
  (offered) => offered && showErrorDetails(),
);
const stopLoss = computed(() => {
  const recovery = props.player.recovery.value;
  const error = props.player.lossError.value;
  return recovery === null || error === null
    ? null
    : { offer: recovery.offer, error, after: props.player.lossAfter.value };
});
watch(
  () => [session.value?.state.failure ?? null, props.player.hostError.value] as const,
  ([failure, hostError]) => {
    if (failure === null && hostError === null) {
      props.player.withdrawNotice(playerNoticeKeys.sessionError);
    } else
      props.player.publishNotice(
        playerNotices.sessionError(failure === null ? "player" : "script", showErrorDetails),
      );
  },
);
// With nothing left to say, as once a recovery click is under way or a new session starts, the dialog closes.
watch(
  () =>
    stopLoss.value === null &&
    !session.value?.state.failure &&
    props.player.hostError.value === null,
  (none) => none && (errorDialogOpen.value = false),
);
// Close or Escape moves recovery to the start page in Start's place. If focus is idle, it goes to the start
// page's button or to the bell, where the error can be reopened. An open dialog or drawer keeps focus,
// as does a control the player focused while the dialog closed.
async function stopDialogClosed() {
  // A loss held behind the closed dialog opened its own meanwhile (`stopDialogOpened`).
  if (errorDialogOpen.value) return;
  // A hosted room's stop dialog closes only as the room goes (its Exit), except after a lost engine connection.
  if (roomExit.value !== null && stopLoss.value === null) return;
  if (props.player.recovery.value?.where === "session") props.player.recoveryToStartPage();
  await nextTick();
  if (document.querySelector('[role="dialog"][data-state="open"]') !== null) return;
  if (onStartPage.value) startPage.value?.focusIfIdle();
  if (document.activeElement === null || document.activeElement === document.body)
    document.querySelector<HTMLElement>("[data-notification-bell]")?.focus();
}
// The wait dialog (docs/ui/playroom-ui/START-RESUME-AND-END-A-SESSION.md "Session end and failure") opens once the engine's Worker has not
// answered a request that runs the Tease for the waiting time, or what Debug's rewind's release waits for, unless a stop
// or the end shows; it closes by itself once that request is answered or the Worker ends. Not in the development
// preview, which cannot open a fresh Worker.
const wait = useUnansweredWait(
  () => (props.player.stoppable ? props.player.engineClient.value : null),
  undefined,
  {
    releasing: () => props.player.stoppable && props.player.rewind.owner.releasing.value,
    lease: () => props.player.rewind.owner.releaseWait.value,
  },
);
const waitDialogOpen = ref(false);
const waitDialogOpening = ref(0);
const waitFor = shallowRef<UnansweredRequest | null>(null);
const stopShows = computed(
  () =>
    errorDialogOpen.value ||
    endDialogOpen.value ||
    props.player.hostError.value !== null ||
    // A failed session the error dialog no longer shows still waits for Debug's rewind's release, if one waits.
    (!!session.value?.state.failure && !props.player.rewind.owner.releasing.value),
);
watch(
  () => wait.due.value && !stopShows.value,
  (due) => {
    if (!due || waitDialogOpen.value) return;
    waitFor.value = wait.request.value;
    waitDialogOpening.value += 1;
    waitDialogOpen.value = true;
  },
);
watch(
  () => wait.request.value !== waitFor.value || stopShows.value,
  (gone) => gone && (waitDialogOpen.value = false),
);
// Keep waiting and Escape: the dialog is due again after the time more.
watch(waitDialogOpen, (open, wasOpen) => {
  if (wasOpen && !open && wait.request.value === waitFor.value) wait.keepWaiting();
});
async function stopWaiting(stopped: UnansweredRequest | null) {
  if (!wait.stopIfUnanswered(stopped, props.player.stopUnanswered)) return;
  await nextTick();
  startPage.value?.focusIfIdle();
}
// The calls a script error happened in, for the error dialog while it is open with a failure: its session's call view,
// which the stop froze with it, or the shown session's from the first publication with it on.
const failureShown = computed(() => errorDialogOpen.value && !!session.value?.state.failure);
let failureCallView: { release(): void } | null = null;
watch(
  failureShown,
  (shown) => {
    if (shown) failureCallView ??= props.player.demandCallView();
    else {
      failureCallView?.release();
      failureCallView = null;
    }
  },
  { immediate: true },
);
onBeforeUnmount(() => failureCallView?.release());
const failureCalls = computed(() =>
  failureShown.value && session.value ? (playerRuntimeCalls(session.value) ?? []) : [],
);
// Open in Debug shows the Debug panel's Now tab, which names the error and its statement, and focuses the tab.
async function openFailureInDebug() {
  debug.tab.value = "now";
  await toolsShell.value?.showTool(debugTool.name);
  document.querySelector<HTMLElement>('[data-debug-tab="now"]')?.focus({ preventScroll: true });
}
// An arrival at a statement stop opens a closed Debug panel on Now (#3027); an open one keeps its tab.
watch(props.player.statementSteps.arrivals, () => {
  if (debug.time.value === null || toolsShell.value?.isToolOpen(debugTool.name)) return;
  debug.tab.value = "now";
  void toolsShell.value?.showTool(debugTool.name);
});
// Explain values on a chat message opens the Debug panel on its Variables tab.
provide(explainValues, {
  offers: debug.offers,
  explain(entryId) {
    if (debug.explain(entryId)) void toolsShell.value?.showTool(debugTool.name);
  },
});
// Debug's rewind (DEBUGGER.md "Rewind"): where rewind runs, each answer to a point before the state shown offers Back to
// here.
const rewindPoints = computed(() => {
  const state = debug.rewind.value?.state.value;
  const leading = state?.inspection?.points ?? state?.points.length ?? 0;
  const rows = new Map<string, number>();
  for (const point of state?.points.slice(0, leading) ?? [])
    if (point.response?.rowId) rows.set(point.response.rowId, point.id);
  return rows;
});
provide(rewindRows, {
  offers: (entryId) =>
    rewindPoints.value.has(entryId) &&
    props.player.rewind.canRewind.value &&
    debug.rewind.value?.busy.value === false,
  back(entryId) {
    const point = rewindPoints.value.get(entryId);
    if (point !== undefined) void debug.rewind.value?.back(point);
  },
});
// While Debug's rewind shows a point, the live session's messages after it follow, grey, under "Later".
const rewindFuture = computed(() =>
  props.player.rewind.inspecting.value ? (debug.rewind.value?.future.value ?? null) : null,
);
const tools = computed(() => [
  ...(debug.menu.value ? [debugTool] : []),
  ...(abTestsMenu.value ? [abTestsTool] : []),
  ...props.tools,
]);
const savedData = computed(() =>
  props.player.hasSavedData
    ? {
        export: props.player.savedScripts,
        session: {
          unavailable:
            props.player.sessionExportUnavailable.value === null
              ? null
              : SESSION_EXPORT_UNAVAILABLE[props.player.sessionExportUnavailable.value],
          read: props.player.exportSession,
        },
        import: {
          available: props.player.canImportSavedData.value,
          sessionInProgress: props.player.sessionInProgress.value,
          read: props.player.readTransfer,
          review: props.player.reviewSavedDataImport,
          commit: props.player.importSavedData,
          reviewSession: props.player.reviewSessionImport,
          discardSession: props.player.discardSessionReview,
          commitSession: props.player.importSession,
          losses: props.player.connectionLosses.value,
        },
        clear: props.player.hasScriptStorage
          ? {
              available: props.player.canClearScriptStorage.value,
              unread: props.player.savedDataUnread.value,
              // A hosted Playroom's parent keeps both rooms' saved data, and asks Clear itself.
              askedByParent: props.player.openParentTransfer !== null,
              room: props.player.rooms.current.value,
              endsSession: props.player.clearEndsSession,
              run: clearSavedData,
            }
          : null,
        parent:
          props.player.openParentTransfer === null
            ? null
            : { open: (kind: "export" | "import") => props.player.openParentTransfer!(kind) },
      }
    : null,
);
const noSpeakers: Readonly<Record<string, PlayerSpeakerPresentation>> = Object.freeze({});
/** Settings' Clear; a hosted room whose session it ended goes to its hallway, which offers Start. */
async function clearSavedData() {
  const outcome = await props.player.clearScriptStorage();
  if (outcome === "cleared" && session.value === null) roomExit.value?.exit();
  return outcome;
}
const transcript = computed(() => {
  if (!session.value)
    return {
      key: "empty",
      entries: [],
      speakers: noSpeakers,
      revision: 0,
      jumpedRevision: -1,
      removedRows: [],
      laterFrom: null,
    };
  const future = rewindFuture.value;
  const reached = session.value.transcriptEntries.length;
  return {
    key: `runtime-${props.player.generation.value}`,
    // Where Debug's rewind's later messages begin, after what the point shown reached.
    laterFrom: future === null || future.entries.length === 0 ? null : reached,
    entries:
      future === null
        ? session.value.transcriptEntries
        : [...session.value.transcriptEntries, ...future.entries],
    removedRows:
      future === null
        ? session.value.transcriptRemovedRows
        : [
            ...session.value.transcriptRemovedRows,
            ...future.entries.flatMap((entry, index) =>
              isRemovedEntry(entry) ? [reached + index] : [],
            ),
          ],
    speakers:
      future === null ? session.value.speakers : { ...future.speakers, ...session.value.speakers },
    revision: session.value.transcriptRevision,
    jumpedRevision: props.player.jumpedRevision.value,
  };
});

// The Stage shows the runtime's Stage image; an authored image has no alternative text yet. A development
// override replaces it for layout comparison only.
const stageSource = computed(() => {
  const image = props.player.stageImage.value;
  return image === null ? null : props.player.resolveAsset(image);
});
// Derived from the source string, so frequent observations keep the same object and the Stage does not reset its
// measured media aspect.
const runtimeStageMedia = computed(() =>
  stageSource.value === null ? undefined : { src: stageSource.value, alt: "" },
);
const stageMedia = computed(() => props.media ?? runtimeStageMedia.value);

const stage = ref<InstanceType<typeof Stage> | null>(null);
const stageElement = computed(
  () =>
    // EVIDENCE: invariant: `Stage`'s one root element is its `<section>`, which Vue exposes as `$el`.
    stage.value?.$el as HTMLElement | undefined,
);
const stageHeight = ref(0);
// PlayerComposition owns Stage height. Its measurement determines the contained image
// width; it does not feed back into the Stage track.
useResizeObserver(stageElement, ([entry]) => {
  if (entry) stageHeight.value = entry.contentRect.height;
});

// While Debug's rewind holds the session, the Stage photo cache only reads.
onScopeDispose(stagePhotoCacheReadsOnly(() => props.player.rewind.inspecting.value));

// Photo colours (docs/ui/playroom-ui/STAGE-MEDIA-AND-TIMERS.md "Stage and media presentation"): the photo the Stage shows
// colours the Playroom. A new photo and its colour arrive together; while the photo is prepared, the previous photo
// and its colour stay. Without a photo, also after an image failed, the theme's colours apply. Which
// swatch family colours it, and whether the accent follows the photo, are A/B tests.
const stagePhoto = useStagePhoto(stageMedia, prepareStagePhoto);
// Every Stage image the script names is downloaded and measured in the background once its session runs. While Debug's
// rewind shows a point, the preload stays on the live session it pinned: an inspection never rewrites the Stage cache.
usePlanPhotoPreload(
  () => props.player.rewind.owner.pinned.value ?? props.player.session.value,
  props.player.resolveAsset,
  preloadStagePhotos,
);
const shownMedia = computed(() => {
  const photo = stagePhoto.shown.value;
  return photo === null ? undefined : { ...photo.media, src: photo.url, source: photo.media.src };
});
const failedPhoto = ref<string | null>(null);
function stageImageLoaded(src: string | null) {
  props.player.stageImageLoad(src);
}
function stageImageFailed(src: string | null) {
  props.player.stageImageFailure(src);
  failedPhoto.value = src;
}
const canvas = computed(
  () =>
    // EVIDENCE: invariant: `PlayerToolsShell`'s one root element is its canvas `<div>`, which Vue exposes as `$el`.
    toolsShell.value?.$el as HTMLElement | undefined,
);
const photoColours = usePhotoColour(
  stagePhoto.shown,
  computed(() =>
    stagePhoto.shown.value === null || stagePhoto.shown.value.media.src === failedPhoto.value
      ? null
      : stagePhoto.swatches.value,
  ),
  computed(() => themeIntent.value.mode),
  computed(() => ({ family: photoFamily.value, minShare: photoFamilyShare.value / 100 })),
  photoFadeTime,
  { vignette: computed(() => toolsShell.value?.vignette ?? undefined), stage: stageElement },
);
const canvasColour = usePlayerTheme(
  computed(() => {
    const accent = photoAccentOption.value === "photo" ? photoColours.value?.accent : null;
    return accent ? { ...themeIntent.value, accentSeed: accent } : themeIntent.value;
  }),
  computed(() => photoColours.value?.surfaces ?? null),
  // The tint stays with the theme's accent, also where the Photo accent's A switches the accent.
  computed(() =>
    controlsTint.value === "off"
      ? null
      : {
          accent: themeIntent.value.accentSeed,
          strength: CONTROLS_TINT_STRENGTHS[controlsTint.value],
        },
  ),
);
useCanvasFade(
  canvas,
  canvasColour,
  computed(() => PHOTO_FADE_TIMES[photoFadeTime.value]),
);
const fullscreen = ref(document.fullscreenElement === document.documentElement);
const fullscreenSupported = document.fullscreenEnabled;
const fullscreenError = ref("");
useEventListener(document, "fullscreenchange", () => {
  fullscreen.value = document.fullscreenElement === document.documentElement;
});
async function toggleFullscreen() {
  // Not while the parent's page asks, which shows its dialog outside the fullscreen frame.
  if (props.player.parentHeld.value) return;
  fullscreenError.value = "";
  // Focus that the change leaves on nothing returns to where it was: the control pressed from the keyboard, or the
  // composer that a mouse press gave it to (RuntimeInteraction.vue).
  const focused = document.activeElement;
  try {
    // Full-document preview keeps body-portaled Reka surfaces in fullscreen too.
    // The production iframe must separately be granted fullscreen by its host.
    if (document.fullscreenElement) await document.exitFullscreen();
    else await document.documentElement.requestFullscreen();
    if (
      (document.activeElement === null || document.activeElement === document.body) &&
      focused instanceof HTMLElement
    )
      focused.focus({ preventScroll: true });
  } catch {
    fullscreenError.value = "Fullscreen could not be changed. Please try again.";
  }
}
</script>

<template>
  <PlayerToolsShell
    ref="toolsShell"
    :tools="tools"
    :stage-height="stageHeight"
    :fullscreen="fullscreen"
    :saved-data="savedData"
    :debug-export="
      player.debugExportOffered
        ? { available: debugExport.available.value, open: openDebugExport }
        : null
    "
    v-model:contrast="contrast"
    v-model:ab-tests-menu="abTestsMenu"
    :debug-menu="player.debugOffered ? debug.menu.value : undefined"
    :exit="roomExit === null ? null : { leave: () => roomExit?.exit() }"
    @update:debug-menu="setDebugMenu"
  >
    <template #tool="scope">
      <DebugPanel
        v-if="scope.tool === debugTool.name && debug.log.value"
        v-model:active="debug.active.value"
        v-model:tab="debug.tab.value"
        :explained="debug.explained.value"
        :time="debug.time.value"
        :steps="debug.steps.value"
        :random="debug.random.value"
        :log="debug.log.value"
        :player="player"
        :stage-covered="stageCamera !== null"
        :stage-overridden="media !== undefined"
        :export-offered="player.debugExportOffered"
        :export-available="debugExport.available.value"
        @export="openDebugExport"
      >
        <template v-if="player.hasScriptStorage" #storage>
          <DebugStorage :player="player" />
        </template>
      </DebugPanel>
      <AbTestsPanel
        v-else-if="scope.tool === abTestsTool.name"
        v-model:titlebar="titlebarOption"
        v-model:photo-accent="photoAccentOption"
        v-model:photo-family="photoFamily"
        v-model:photo-family-share="photoFamilyShare"
        v-model:photo-fade-time="photoFadeTime"
        v-model:controls-tint="controlsTint"
      />
      <slot v-else name="tool" v-bind="scope" />
    </template>
    <template #default="{ sidebarVisible }">
      <PlayerComposition :start-page="onStartPage">
        <template #topbar>
          <PlayerTopBar
            :title="title"
            :author="author"
            :debug-room="player.rooms.current.value === 'debug'"
            :debug-on="debug.on.value"
            :fullscreen="fullscreen"
            :fullscreen-supported="fullscreenSupported"
            :fullscreen-error="fullscreenError"
            :theme-mode="themeIntent.mode"
            :option="titlebarOption"
            @toggle-fullscreen="toggleFullscreen"
            @toggle-theme-mode="toggleThemeMode"
          >
            <template #notifications>
              <PlayerNotificationCenter
                :notifications="notifications.notifications.value"
                :attention-level="notifications.attentionLevel.value"
                :attention-count="notifications.attentionCount.value"
                @dismiss="player.dismissNotice"
                @open="notifications.markSeen"
              />
            </template>
            <template v-if="!sidebarVisible" #tools>
              <Tooltip>
                <TooltipTrigger as-child>
                  <SidebarTrigger class="size-8" aria-label="Show sidebar" />
                </TooltipTrigger>
                <TooltipContent side="bottom">Show sidebar</TooltipContent>
              </Tooltip>
            </template>
          </PlayerTopBar>
        </template>
        <template #stage>
          <Stage
            ref="stage"
            v-model:camera-mirrored="player.cameraChoice.mirrored.value"
            :media="shownMedia"
            :camera="stageCamera"
            :preview="imagePreview"
            :camera-switch-label="player.cameraChoice.switchLabel.value"
            @switch-camera="player.cameraChoice.switchCamera"
            @camera-stalled="player.cameraChoice.stalled"
            @media-load="stageImageLoaded"
            @media-failure="stageImageFailed"
          >
            <template v-if="capture && !captureInWindow" #camera>
              <ImageCapture :view="capture" />
            </template>
          </Stage>
        </template>
        <template #overlay>
          <FloatingViewfinder
            v-if="
              player.viewfinderPlacement.value === 'window' &&
              (captureInWindow || player.viewfinder.value)
            "
            v-model:place="floatingPlace"
            v-model:mirrored="player.cameraChoice.mirrored.value"
            :track="captureInWindow ? capture!.track : player.viewfinder.value"
            :switch-label="player.cameraChoice.switchLabel.value"
            @switch-camera="player.cameraChoice.switchCamera"
            @stalled="player.cameraChoice.stalled"
          >
            <ImageCapture v-if="captureInWindow" :view="capture!" />
          </FloatingViewfinder>
          <ScriptProblems v-if="failure" :failure="failure" />
          <SessionActivation
            v-else-if="
              onStartPage && (roomExit === null || player.recovery.value?.where === 'page')
            "
            ref="startPage"
            :activation="player.activation.value"
            :outdated="player.outdatedSession.value"
            :title="title"
            :author="author"
            :debug-room="player.rooms.current.value === 'debug'"
            :start-anew="player.rooms.debugHasData.value"
            :recovery="player.recovery.value?.where === 'page' ? player.recovery.value.offer : null"
            @activate="player.activate"
            @reload="void player.rooms.reloadDebug()"
            @reset="void player.rooms.resetDebug()"
          />
          <!-- A dialog whose openings are counted mounts at its first one: a start mounts none of them (#7694). -->
          <ConfirmDialog
            v-if="overwriteOpening > 0"
            :key="overwriteOpening"
            :open="overwritingDebugSession"
            name="debug-session-overwrite"
            title="Overwrite the debug session?"
            description="A copy of your normal session replaces the debug session and what it saved. Your normal session stays as it is."
            action="Overwrite"
            destructive
            @confirm="overwriteDebugSession"
            @cancel="overwritingDebugSession = false"
          />
          <DebugExportDialog
            v-if="debugExportOpening > 0"
            :key="debugExportOpening"
            :exporter="debugExport"
            :photo-url="player.resolveAsset"
          />
          <SessionEndDialog
            v-if="endDialogOpening > 0"
            :key="endDialogOpening"
            v-model:open="endDialogOpen"
            :exit="roomExit === null ? null : { leave: () => roomExit?.exit() }"
          />
          <RestartDetailsDialog
            v-model:open="player.restartDetailsOpen.value"
            :log="player.restartLog.value"
          />
          <SessionErrorDialog
            v-if="errorDialogOpening > 0"
            :key="errorDialogOpening"
            v-model:open="errorDialogOpen"
            :failure="sessionFailure"
            :host-error="player.hostError.value"
            :source="sessionFailure ? player.scriptSource(sessionFailure.path) : null"
            :calls="failureCalls"
            :debug-available="debug.time.value !== null && !!sessionFailure"
            :export-offered="player.debugExportOffered"
            :loss="stopLoss"
            :worker-loss="player.workerLoss.value"
            :session-shown="!onStartPage"
            :exit="roomExit === null ? null : { leave: () => roomExit?.exit() }"
            @export="openDebugExport"
            @debug="void openFailureInDebug()"
            @recover="player.activate"
            @closed="void stopDialogClosed()"
          />
          <SessionWaitDialog
            v-if="waitFor"
            :key="waitDialogOpening"
            v-model:open="waitDialogOpen"
            :op="waitFor.op"
            :waited-ms="wait.waited.value"
            :place="session ? playerLastKnownPlace(session) : null"
            :calls="session ? playerRuntimeCalls(session) : null"
            @stop="void stopWaiting(waitFor)"
          />
          <RandomDrawPicker
            v-if="randomPicker"
            :key="randomPicker.random.drawKey.value ?? ''"
            :draw-key="randomPicker.random.drawKey.value ?? ''"
            :draw="randomPicker.draw"
            :site="randomPicker.site"
            :code="randomPicker.random.code.value"
            :history="randomPicker.random.historyLines.value"
            :known="randomPicker.random.triedKnown.value"
            :root="randomPicker.root"
            :next="randomPicker.random.next(randomPicker.draw.site)"
            :tried="randomPicker.random.tried(randomPicker.draw.site)"
            @update:next="randomPicker.random.setNext(randomPicker.draw.site, $event)"
            @resolve="randomPicker.random.resolve($event)"
            @untried="randomPicker.random.resolveLeastTried()"
          />
          <PlayerToasts
            :notifications="notifications.notifications.value"
            :seen-sequence="notifications.seenSequence.value"
            :theme-mode="themeIntent.mode"
          />
          <DebugStatus v-if="debug.log.value" :time="debug.time.value" :log="debug.log.value" />
          <!-- In the body, as the toasts: a modal dialog hides from a screen reader what is beside it but a region with
          `aria-live`. Inside the page such a region would also keep open the controls that come later beside it. -->
          <Teleport to="body">
            <UpdateBoundary>
              <span
                role="status"
                aria-live="polite"
                class="sr-only select-none"
                data-message-update-announcement
                >{{ messageUpdateAnnouncement }}</span
              >
            </UpdateBoundary>
            <!-- After Debug's rewind held the live session, that it shows again; also once Debug is off. -->
            <span role="status" aria-live="polite" class="sr-only" data-rewind-announcement>
              <template v-if="rewindReturned">Back to live.</template>
            </span>
          </Teleport>
          <slot name="overlay" />
        </template>
        <template #right-rail>
          <!-- Runtime timers and buttons are runtime-owned content; the preview may add fixtures around them. -->
          <slot
            v-if="$slots['right-rail']"
            name="right-rail"
            :timers="player.timers.value"
            :buttons="player.permanentButtons.value"
            :press="player.pressPermanentButton"
          />
          <StageRightRail v-else-if="timersShown || player.permanentButtons.value.length">
            <template v-if="timersShown" #timers>
              <UpdateBoundary><TimerRegion :timers="timerSet" :live="liveTimer" /></UpdateBoundary>
            </template>
            <template v-if="player.permanentButtons.value.length" #controls>
              <!-- While Debug's rewind holds the session they show unavailable, as the Tease's other controls. -->
              <fieldset :disabled="player.rewind.inspecting.value" class="contents">
                <!-- The last button takes the group with it, and the focus where it has it. -->
                <PermanentButtons
                  :buttons="player.permanentButtons.value"
                  @press="player.pressPermanentButton"
                  @vue:before-unmount="interaction?.takeReleasedFocus()"
                />
              </fieldset>
            </template>
          </StageRightRail>
        </template>

        <!-- A session a Playroom error stopped takes no input; its transcript stays. -->
        <RuntimeInteraction
          ref="interaction"
          :session="inputRetired ? null : session"
          :reset="player.interactionReset.value"
          :chat="player.chat.value"
          :terminal="player.terminal.value"
          :epoch="player.epoch"
          :input-epoch="player.inputEpoch"
          :on-epoch="player.onEpoch"
          :stopped-session="player.stopped.value ? session : null"
          :transcript-key="transcript.key"
          :entries="transcript.entries"
          :speakers="transcript.speakers"
          :revision="transcript.revision"
          :jumped-revision="transcript.jumpedRevision"
          :removed-rows="transcript.removedRows"
          :later-from="transcript.laterFrom"
          :input-section="player.inputSection"
          :prepare-input="player.prepareInput"
          :hold-form-drafts="player.rewind.inspecting.value"
          :held="player.rewind.inspecting.value"
          :images="player.images"
          :capture="player.imageCapture"
          :debug-countdown="debug.countdownText.value"
          :popup-modal="debug.time.value === null"
          :lock="player.lock"
          :notices="{ publish: player.publishNotice, withdraw: player.withdrawNotice }"
          @update:session="player.update"
        >
          <template #end>
            <RewindInspection
              v-if="debug.rewind.value && player.rewind.inspecting.value"
              :rewind="debug.rewind.value"
              :working="player.rewind.working.value"
            />
          </template>
        </RuntimeInteraction>
      </PlayerComposition>
    </template>
  </PlayerToolsShell>
</template>
