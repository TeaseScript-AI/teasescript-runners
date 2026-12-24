<script lang="ts">
import type { Component } from "vue";

export interface PlayerTool {
  readonly name: string;
  readonly icon: Component;
}
</script>

<script setup lang="ts">
import ScrollArea from "@/components/ui/scroll-area/ScrollArea.vue";
import Switch from "@/components/ui/switch/Switch.vue";
import Sortable from "sortablejs";
import ToolPanelHeader from "./ToolPanelHeader.vue";
import ToolPanelBody from "./ToolPanelBody.vue";
import ResizeHandle from "./ResizeHandle.vue";
import { toolPanelSizes } from "./toolPanelSizes";
import { providePlayerConditions } from "../interaction/usePlayerConditions";
import { Button } from "@/components/ui/button";
import DialogActions from "@/components/DialogActions.vue";
import Tooltip from "@/components/ui/tooltip/Tooltip.vue";
import TooltipContent from "@/components/ui/tooltip/TooltipContent.vue";
import TooltipTrigger from "@/components/ui/tooltip/TooltipTrigger.vue";
import SidebarMenu from "@/components/ui/sidebar/SidebarMenu.vue";
import SidebarMenuItem from "@/components/ui/sidebar/SidebarMenuItem.vue";
import MenuSidebarButton from "./MenuSidebarButton.vue";
import Sheet from "@/components/ui/sheet/Sheet.vue";
import SheetContent from "@/components/ui/sheet/SheetContent.vue";
import SheetTitle from "@/components/ui/sheet/SheetTitle.vue";
import SheetDescription from "@/components/ui/sheet/SheetDescription.vue";
import Sidebar from "@/components/ui/sidebar/Sidebar.vue";
import SidebarHeader from "@/components/ui/sidebar/SidebarHeader.vue";
import SidebarInset from "@/components/ui/sidebar/SidebarInset.vue";
import SidebarProvider from "@/components/ui/sidebar/SidebarProvider.vue";
import SidebarTrigger from "@/components/ui/sidebar/SidebarTrigger.vue";
import Dialog from "@/components/ui/dialog/Dialog.vue";
import DialogTrigger from "@/components/ui/dialog/DialogTrigger.vue";
import DialogContent from "@/components/ui/dialog/DialogContent.vue";
import DialogHeader from "@/components/ui/dialog/DialogHeader.vue";
import DialogTitle from "@/components/ui/dialog/DialogTitle.vue";
import DialogDescription from "@/components/ui/dialog/DialogDescription.vue";
import SavedDataExport from "./SavedDataExport.vue";
import SavedDataImport from "./SavedDataImport.vue";
import type {
  PlayerTransferRead,
  SessionExport,
  SessionImportReview,
  SessionTransferRead,
} from "../session/persistence/useSessionTransfer";
import type { SavedDataImportReview } from "../session/persistence/useSavedDataTransfer";
import type { SavedScript, StorageBundle } from "../../../persistence/storage-transfer.js";
import type { ExportView } from "../../../persistence/transfer-reviews.js";
import { succession } from "../../../succession.js";
import {
  computed,
  nextTick,
  onBeforeUnmount,
  ref,
  shallowReactive,
  watch,
  watchEffect,
  type ComponentPublicInstance,
} from "vue";
import { useMutationObserver, useResizeObserver } from "@vueuse/core";
import { DoorOpen, Settings, PanelLeftOpen, PanelRightOpen } from "@lucide/vue";

// Own tool interaction, panel lifetime and dock/drawer composition together.
// Callers supply the tool list, tool contents and the Playroom composition through props/slots.
const props = defineProps<{
  tools: readonly PlayerTool[];
  stageHeight: number;
  fullscreen: boolean;
  /**
   * The script's saved data when the host persists it: exporting is always possible, importing ends a session in
   * progress after confirmation, and clearing is possible only while no session runs. Export and import also take the
   * session, to continue it in another browser.
   */
  savedData?: {
    readonly export: () => Promise<readonly SavedScript[]>;
    /** The session's export, with why it is unavailable now, or `null` when it is available. */
    readonly session: {
      readonly unavailable: string | null;
      readonly read: () => Promise<SessionExport>;
    };
    readonly import: {
      readonly available: boolean;
      readonly sessionInProgress: boolean;
      readonly review: (bundle: StorageBundle) => Promise<SavedDataImportReview>;
      readonly commit: (
        review: SavedDataImportReview,
        chosen: ReadonlySet<string>,
      ) => Promise<void>;
      readonly read: (
        input: { readonly bytes: Uint8Array<ArrayBuffer> } | { readonly text: string },
      ) => Promise<PlayerTransferRead>;
      readonly reviewSession: (transfer: SessionTransferRead) => Promise<SessionImportReview>;
      readonly discardSession: (transfer: SessionTransferRead) => void;
      readonly commitSession: (review: SessionImportReview) => Promise<void>;
      /** Changes whenever the engine's connection is lost. */
      readonly losses: number;
    };
    /** Clearing the shown script's saved data, when the host keeps it; possible only while no session runs. */
    readonly clear: {
      readonly available: boolean;
      /** Whether the parent's page of a hosted Playroom asks, as for its normal room; else the question is asked here. */
      readonly askedByParent: boolean;
      /** Whether it cleared; `null` where the player declined on the parent's page. */
      readonly run: () => Promise<boolean | null>;
    } | null;
    /**
     * A hosted Playroom's parent page: `open` opens its export or import dialog over the frame, resolving whether it
     * opened (docs/DATA-AND-API.md "The parent's port").
     */
    readonly parent?: { readonly open: (kind: "export" | "import") => Promise<boolean> } | null;
  } | null;
  /** Whether a session or a Playroom error can be exported for a developer; the action opens the export dialog. */
  debugExport?: { readonly available: boolean; readonly open: () => void } | null;
  /** A hosted room's way back to its hallway, at once and asking nothing (#6159); absent where there is none. */
  exit?: { readonly leave: () => void } | null;
}>();
// User-facing Playroom Settings: owned by PlayerApp and available in every build.
const contrast = defineModel<"standard" | "high">("contrast", { required: true });
// Testing: whether the tools menu offers the Debug panel, absent on a page that offers no Debug. PlayerApp owns it; it
// is not a stored preference.
const debugMenu = defineModel<boolean | undefined>("debugMenu");
// Testing: whether the tools menu offers the A/B tests panel, a stored preference PlayerApp owns.
const abTestsMenu = defineModel<boolean>("abTestsMenu", { required: true });
// The open sidebar shows each item's icon and name (owner, 2026-12-15); a stored label mode of an earlier visit is
// ignored.
const menuSidebar = ref<HTMLElement | null>(null);
const shellElement = computed(() => menuRuler.value?.parentElement);
const toolsSurface = ref<HTMLElement | null>(null);
// The background's vignette, an element of its own over the canvas, so that the place `usePhotoColour.ts` writes on it
// as the photo's box changes restyles it alone.
const vignette = ref<HTMLElement | null>(null);
type Tool = string;
const toolSizes = ref<Record<Tool, keyof typeof toolPanelSizes>>({});
const toolSize = (tool: Tool) => toolSizes.value[tool] ?? "Medium";
// The session keeps the chosen width in rem across window resizes. The ruler, `1rem` wide, tells when the browser's font
// size changes.
const menuRuler = ref<HTMLElement | null>(null);
const menuWidths = { min: 13, default: 16, max: 24 };
const menuWidthRem = ref(menuWidths.default);
const remSize = ref(parseFloat(getComputedStyle(document.documentElement).fontSize));
useResizeObserver(menuRuler, () => {
  remSize.value = parseFloat(getComputedStyle(document.documentElement).fontSize);
});
// Existing provisional conversation width plus fixture margins/borders.
const protectedPlayerWidth = computed(() => 380 + 6 * remSize.value + 4);
/**
 * The widest menu, in rem, that still leaves the dock the player's reserve and a Small panel, within `menuWidths`: the
 * handle's limit, so widening never turns the dock into the drawer, which has no handle.
 */
const menuMaximum = computed(() => {
  const room =
    viewport.value.width - protectedPlayerWidth.value - toolPanelSizes.Small * remSize.value - 1;
  return Math.max(menuWidths.min, Math.min(menuWidths.max, Math.floor(room) / remSize.value));
});
// The width shown: the chosen one, capped at the greater of the default and `menuMaximum`, so a chosen width never keeps
// the tools in the drawer where the default width docks.
const shownMenuRem = computed(() =>
  Math.min(menuWidthRem.value, Math.max(menuWidths.default, menuMaximum.value)),
);
const permanentMenuWidth = computed(() => shownMenuRem.value * remSize.value);
const requiredDockWidth = computed(() =>
  Math.max(
    900,
    protectedPlayerWidth.value +
      permanentMenuWidth.value +
      toolPanelSizes.Small * remSize.value +
      1,
  ),
);
const conditions = providePlayerConditions(requiredDockWidth);
const { viewport, horizontalConstrained: narrow } = conditions;
// All compact presentation follows the same space constraints. The broad
// comfortable state may use the larger timer without another compact switch.
const timerSize = computed(() => {
  if (narrow.value || conditions.verticalConstrained.value) return 96;
  return viewport.value.width >= 2240 ? 192 : 128;
});
const timerRailWidth = computed(() => (timerSize.value === 192 ? 192 : 156));
watch(viewport, () => {
  remSize.value = parseFloat(getComputedStyle(document.documentElement).fontSize);
});
const sidebarVisible = ref(!narrow.value);
const sidebarContentsPresent = ref(sidebarVisible.value);
const playerSettingsOpen = ref(false);
// Clearing saved script data asks for confirmation first and then reports its result.
const clearSavedData = ref<"idle" | "confirm" | "clearing" | "cleared" | "failed">("idle");
// Each Clear asked is a turn; one Settings closed or reopened since says nothing here when it ends.
const clears = succession();
watch(playerSettingsOpen, () => {
  clears.current()?.end();
  clearSavedData.value = "idle";
});
const clearConfirmation = ref<HTMLElement | null>(null);
async function askToClearSavedData() {
  if (props.savedData?.clear?.askedByParent) return confirmClearSavedData();
  clearSavedData.value = "confirm";
  // The control that replaced Clear takes focus, so keyboard users keep their place.
  await nextTick();
  clearConfirmation.value?.querySelector<HTMLElement>("[data-clear-saved-data-confirm]")?.focus();
}
async function confirmClearSavedData() {
  const asked = clears.begin();
  clearSavedData.value = "clearing";
  const cleared = await props.savedData?.clear?.run();
  if (!asked.current()) return;
  clearSavedData.value = cleared === null ? "idle" : cleared ? "cleared" : "failed";
}
// The direct Playroom's export lists its saved scripts; its session's offer comes from `savedData.session`.
async function exportView(): Promise<ExportView> {
  return { scripts: (await props.savedData?.export()) ?? [] };
}
// The parent's export or import dialog. Back from it, or from Clear's question, the parent's grant gives the button
// pressed focus again (`parentInput.ts`), so keyboard users keep their place.
function openOnParent(kind: "export" | "import") {
  void props.savedData?.parent?.open(kind);
}
// Whether focus inside the tools goes to the toggle once the sidebar's change is rendered.
let restoreToggleFocus = false;
watch(
  [sidebarVisible, narrow],
  async ([open, isNarrow], _, onCleanup) => {
    let cancelled = false;
    onCleanup(() => {
      cancelled = true;
    });
    if (open) {
      sidebarContentsPresent.value = true;
      return;
    }
    restoreToggleFocus = !!document.activeElement?.closest(
      "[data-tools-surface], [data-tools-context]",
    );
    playerSettingsOpen.value = false;
    if (isNarrow) sidebarContentsPresent.value = false;
    await nextTick();
    if (cancelled) return;
    if (isNarrow) return;
    // Let the browser commit the new transition, including when reversing an
    // opening transition in the same frame.
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    if (cancelled) return;
    // Keep the visible surface intact until its own motion ends. Cancelling or
    // disabling a transition also settles finished; reopening cancels this cleanup.
    const dock = toolsSurface.value
      ?.closest('[data-slot="sidebar"]')
      ?.querySelector<HTMLElement>(":scope > .fixed");
    await Promise.allSettled(dock?.getAnimations().map((animation) => animation.finished) ?? []);
    if (!cancelled) sidebarContentsPresent.value = false;
  },
  { flush: "sync" },
);
// After the render: a sync watcher's nextTick can resolve before it, while "Show sidebar" is not there yet (#6853).
watch(
  [sidebarVisible, narrow],
  ([open]) => {
    if (!open && restoreToggleFocus) focusToolsToggle();
    restoreToggleFocus = false;
  },
  { flush: "post" },
);
let transitionFocusKey: string | null = null;
watch(
  narrow,
  (isNarrow) => {
    const active = document.activeElement;
    const inside =
      !!active?.closest("[data-tools-surface], [data-slot=sheet-content], [data-tools-context]") ||
      toolStrip.value?.dataset.reordering === "true" ||
      resizing.value !== null;
    transitionFocusKey = inside ? (active?.getAttribute("data-tools-focus") ?? null) : null;
    stopResize?.();
    // Do not cover the Playroom on a layout change unless tools own the active interaction.
    if (isNarrow) narrowMenuVisible.value = true;
    if (isNarrow && !inside) sidebarVisible.value = false;
    if (!isNarrow && inside && sidebarVisible.value) void nextTick(focusToolsToggle);
  },
  { flush: "pre" },
);
function focusToolsToggle() {
  shellElement.value
    ?.querySelector<HTMLButtonElement>(
      sidebarVisible.value
        ? "[data-tools-surface] [data-sidebar=trigger]"
        : "[data-player-top-bar] [data-sidebar=trigger]",
    )
    ?.focus({ preventScroll: true });
}
// Reka's focus trap wraps with preventScroll; keep the wrapped control visible on short screens. A control the pointer
// presses takes the focus too, and a scroll then would move it away under the press (#8038).
function revealFocusedSetting(event: FocusEvent) {
  if (event.target instanceof HTMLElement && event.target.matches(":focus-visible"))
    event.target.scrollIntoView({ block: "nearest" });
}
function closeSettingsFocus(event: Event) {
  if (event.defaultPrevented || sidebarVisible.value) return;
  event.preventDefault();
  focusToolsToggle();
}
function openDrawerFocus(event: Event) {
  event.preventDefault();
  const surface = toolsSurface.value;
  const target = transitionFocusKey
    ? Array.from(surface?.querySelectorAll<HTMLElement>("[data-tools-focus]") ?? []).find(
        (element) => element.getAttribute("data-tools-focus") === transitionFocusKey,
      )
    : null;
  // Focus the existing toggle, not a tool or input that could raise a tooltip or the keyboard.
  (target ?? surface?.querySelector<HTMLElement>("[data-sidebar=trigger]"))?.focus({
    preventScroll: true,
  });
  transitionFocusKey = null;
}
async function closeDrawerFocus(event: Event) {
  if (event.defaultPrevented) return;
  event.preventDefault();
  await nextTick();
  focusToolsToggle();
}
function setSidebarVisible(open: boolean) {
  sidebarVisible.value = open;
  if (open && narrow.value) narrowMenuVisible.value = true;
}
function closeDrawerFromTooltip(event: KeyboardEvent) {
  if (
    !narrow.value ||
    !sidebarVisible.value ||
    !document.querySelector('[data-slot="tooltip-content"]')
  )
    return;
  event.preventDefault();
  event.stopPropagation();
  setSidebarVisible(false);
}
type PanelSize = keyof typeof toolPanelSizes;
// EVIDENCE: invariant: `toolPanelSizes` is a constant literal whose own keys are exactly `PanelSize`.
const panelSizeNames = Object.keys(toolPanelSizes) as PanelSize[];
const resizing = ref<"menu" | Tool | null>(null);
let stopResize: (() => void) | undefined;
function startResize(event: PointerEvent, tool?: Tool) {
  if (event.button !== 0 || !event.isPrimary) return;
  event.preventDefault();
  stopResize?.();
  // EVIDENCE: invariant: only `ResizeHandle`s bind this `pointerdown` handler, which each passes to its `<div>`.
  const edge = event.currentTarget as HTMLElement;
  const startX = event.clientX;
  const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
  const initialSize = tool ? toolSize(tool) : null;
  const initialMenuWidth = menuWidthRem.value;
  // A capped preset must shrink from its visible edge, not the stored preset width.
  const initialWidth = tool
    ? edge.parentElement!.getBoundingClientRect().width
    : permanentMenuWidth.value;
  resizing.value = tool ?? "menu";
  edge.setPointerCapture(event.pointerId);
  const move = (moveEvent: PointerEvent) => {
    if (moveEvent.pointerId !== event.pointerId) return;
    const width = initialWidth + moveEvent.clientX - startX;
    if (tool) {
      toolSizes.value[tool] = panelSizeNames.reduce((nearest, size) =>
        Math.abs(toolPanelSizes[size] * rem - width) <
        Math.abs(toolPanelSizes[nearest] * rem - width)
          ? size
          : nearest,
      );
    } else {
      menuWidthRem.value = Math.max(menuWidths.min, Math.min(menuMaximum.value, width / rem));
    }
  };
  const cancel = () => {
    if (tool && initialSize) toolSizes.value[tool] = initialSize;
    else menuWidthRem.value = initialMenuWidth;
    finish();
  };
  const key = (keyEvent: KeyboardEvent) => {
    if (keyEvent.key === "Escape") cancel();
  };
  const finish = () => {
    edge.removeEventListener("pointermove", move);
    edge.removeEventListener("pointerup", finish);
    edge.removeEventListener("pointercancel", cancel);
    edge.removeEventListener("lostpointercapture", finish);
    document.removeEventListener("keydown", key);
    if (edge.hasPointerCapture(event.pointerId)) edge.releasePointerCapture(event.pointerId);
    resizing.value = null;
    stopResize = undefined;
  };
  edge.addEventListener("pointermove", move);
  edge.addEventListener("pointerup", finish);
  edge.addEventListener("pointercancel", cancel);
  edge.addEventListener("lostpointercapture", finish);
  document.addEventListener("keydown", key);
  stopResize = finish;
}
onBeforeUnmount(() => stopResize?.());
// Marks on the root for `style.css` while a drag's copy is on `body` or the menu or a panel is resized: a `:has()` on
// `body` would restyle the whole page at each insertion under it (#1801).
const root = document.documentElement;
watchEffect(() => root.toggleAttribute("data-player-resizing", resizing.value !== null));
useMutationObserver(
  document.body,
  () =>
    root.toggleAttribute(
      "data-reorder-dragging",
      !!document.querySelector("body > .reorder-dragging"),
    ),
  { childList: true },
);
onBeforeUnmount(() => {
  root.removeAttribute("data-player-resizing");
  root.removeAttribute("data-reorder-dragging");
});
function resizeMenuKey(event: KeyboardEvent) {
  if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
  event.preventDefault();
  menuWidthRem.value =
    event.key === "Home"
      ? menuWidths.min
      : event.key === "End"
        ? menuMaximum.value
        : Math.max(
            menuWidths.min,
            Math.min(menuMaximum.value, shownMenuRem.value + (event.key === "ArrowRight" ? 1 : -1)),
          );
}
function resizePanelKey(event: KeyboardEvent, tool: Tool) {
  if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
  event.preventDefault();
  const index =
    event.key === "Home"
      ? 0
      : event.key === "End"
        ? panelSizeNames.length - 1
        : panelSizeNames.indexOf(toolSize(tool)) + (event.key === "ArrowRight" ? 1 : -1);
  const size = panelSizeNames[index];
  if (size) toolSizes.value[tool] = size;
}
const pinnedTools = ref<Tool[]>([]);
const temporaryTool = ref<Tool | null>(null);
// Visual order is independent of which tools are pinned.
const openTools = ref<Tool[]>([]);
// Visible order is separate from content lifetime. Mount lazily, then retain each
// visited tool until this Playroom unmounts; hiding/replacing a panel never resets it.
const visitedTools = ref<Tool[]>([]);
watch(
  () => [...openTools.value],
  (tools) => {
    for (const tool of tools) if (!visitedTools.value.includes(tool)) visitedTools.value.push(tool);
  },
);
const toolContentParking = ref<HTMLElement | null>(null);
const toolContentTargets = shallowReactive<Partial<Record<Tool, HTMLElement>>>({});
function setToolContentTarget(tool: Tool, element: Element | ComponentPublicInstance | null) {
  if (element instanceof HTMLElement) toolContentTargets[tool] = element;
  else delete toolContentTargets[tool];
}
// Narrow presentation selects from the same open tools; it does not own their lifetime.
const narrowTool = ref<Tool | null>(null);
const narrowMenuVisible = ref(true);
async function showToolMenu(event: MouseEvent) {
  narrowMenuVisible.value = true;
  await nextTick();
  // Touch must not synthesize a focused tool's tooltip on menu return.
  if (event.detail === 0) {
    const menu = menuSidebar.value;
    (
      menu?.querySelector<HTMLButtonElement>('[aria-current="true"]') ??
      menu?.querySelector<HTMLButtonElement>("[data-sidebar=menu-button]")
    )?.focus({ preventScroll: true });
  } else focusToolsToggle();
}
let pendingToolClose: { tool: Tool; timer: ReturnType<typeof setTimeout> } | null = null;
let lastClosedTool: { tool: Tool; index: number; pinned: boolean } | null = null;
// A tool the caller no longer supplies, such as Debug after the Debug menu is turned off, leaves every panel state and
// unmounts its content. Focus inside its panel moves to the tools toggle.
watch(
  () => props.tools.map((tool) => tool.name),
  async (names) => {
    const removed = (tool: Tool) => !names.includes(tool);
    const removedFocus = visitedTools.value.some(
      (tool) =>
        removed(tool) &&
        !!toolContentTargets[tool]?.closest("[data-tool]")?.contains(document.activeElement),
    );
    if (pendingToolClose && removed(pendingToolClose.tool)) cancelPendingClose();
    if (lastClosedTool && removed(lastClosedTool.tool)) lastClosedTool = null;
    if (narrowTool.value !== null && removed(narrowTool.value)) {
      narrowTool.value = null;
      narrowMenuVisible.value = true;
    }
    if (temporaryTool.value !== null && removed(temporaryTool.value)) temporaryTool.value = null;
    openTools.value = openTools.value.filter((tool) => !removed(tool));
    pinnedTools.value = pinnedTools.value.filter((tool) => !removed(tool));
    visitedTools.value = visitedTools.value.filter((tool) => !removed(tool));
    if (!removedFocus) return;
    await nextTick();
    focusToolsToggle();
  },
);
const toolStrip = ref<HTMLElement | null>(null);
let revealRequest = 0;

async function revealTool(tool: Tool) {
  const request = ++revealRequest;
  if (narrow.value) {
    const focusFromMenu = narrowMenuVisible.value;
    narrowTool.value = tool;
    narrowMenuVisible.value = false;
    await nextTick();
    if (focusFromMenu)
      toolsSurface.value
        ?.querySelector<HTMLButtonElement>("[data-show-tools]")
        ?.focus({ preventScroll: true });
    return;
  }
  await nextTick();
  const strip = toolStrip.value;
  if (!strip) return;
  if (request !== revealRequest || strip !== toolStrip.value) return;
  const panel = strip?.querySelector<HTMLElement>(`[data-tool="${tool}"]`);
  if (!strip || !panel) return;
  const viewport = strip.getBoundingClientRect();
  const bounds = panel.getBoundingClientRect();
  // Like native nearest scrolling: leave an already visible (or viewport-spanning) panel alone.
  if (
    (bounds.left >= viewport.left && bounds.right <= viewport.right) ||
    (bounds.left <= viewport.left && bounds.right >= viewport.right)
  )
    return;
  const offset =
    bounds.width > strip.clientWidth || bounds.left < viewport.left
      ? bounds.left - viewport.left
      : bounds.right - viewport.right;
  strip.scrollBy({ left: offset, behavior: "instant" });
}

const toolColumnsWidth = computed(() =>
  openTools.value.reduce((width, tool) => width + toolPanelSizes[toolSize(tool)], 0),
);

function cancelPendingClose() {
  if (pendingToolClose) clearTimeout(pendingToolClose.timer);
  pendingToolClose = null;
}

onBeforeUnmount(cancelPendingClose);

function closeTool(tool: Tool) {
  if (narrowTool.value === tool) {
    narrowTool.value = null;
    narrowMenuVisible.value = true;
  }
  lastClosedTool = {
    tool,
    index: openTools.value.indexOf(tool),
    pinned: pinnedTools.value.includes(tool),
  };
  openTools.value = openTools.value.filter((item) => item !== tool);
  pinnedTools.value = pinnedTools.value.filter((item) => item !== tool);
  if (temporaryTool.value === tool) temporaryTool.value = null;
}

function clickTool(tool: Tool, event: MouseEvent) {
  if (event.detail > 1) return;
  lastClosedTool = null;
  if (pendingToolClose) {
    const previous = pendingToolClose.tool;
    cancelPendingClose();
    closeTool(previous);
  }
  if (narrow.value && openTools.value.includes(tool) && narrowTool.value !== tool) {
    void revealTool(tool);
    return;
  }
  if (openTools.value.includes(tool)) {
    if (event.detail === 0) closeTool(tool);
    else {
      // Defer pointer closing so a double-click can toggle pin without unmounting the panel.
      pendingToolClose = {
        tool,
        timer: setTimeout(() => {
          pendingToolClose = null;
          closeTool(tool);
        }, 200),
      };
    }
    return;
  }
  const index = temporaryTool.value ? openTools.value.indexOf(temporaryTool.value) : -1;
  if (index >= 0) openTools.value.splice(index, 1, tool);
  else openTools.value.push(tool);
  temporaryTool.value = tool;
  void revealTool(tool);
}

/** Opens a tool's panel, or keeps it open, and shows it: the tools surface, the drawer in a narrow layout, the panel. */
async function showTool(tool: Tool) {
  cancelPendingClose();
  lastClosedTool = null;
  if (!openTools.value.includes(tool)) {
    const index = temporaryTool.value ? openTools.value.indexOf(temporaryTool.value) : -1;
    if (index >= 0) openTools.value.splice(index, 1, tool);
    else openTools.value.push(tool);
    temporaryTool.value = tool;
  }
  if (!sidebarVisible.value) setSidebarVisible(true);
  await revealTool(tool);
}
function isToolOpen(tool: Tool) {
  return (
    sidebarVisible.value &&
    openTools.value.includes(tool) &&
    (!narrow.value || (!narrowMenuVisible.value && narrowTool.value === tool))
  );
}
defineExpose({ showTool, isToolOpen, vignette });

function setPinned(tool: Tool, pinned: boolean) {
  if (pendingToolClose?.tool === tool) cancelPendingClose();
  if (pinned) {
    if (!pinnedTools.value.includes(tool)) pinnedTools.value.push(tool);
    if (!openTools.value.includes(tool)) openTools.value.push(tool);
    if (temporaryTool.value === tool) temporaryTool.value = null;
  } else {
    if (temporaryTool.value && temporaryTool.value !== tool) {
      openTools.value = openTools.value.filter((item) => item !== temporaryTool.value);
    }
    pinnedTools.value = pinnedTools.value.filter((item) => item !== tool);
    temporaryTool.value = tool;
  }
  void revealTool(tool);
}

function toggleToolPin(tool: Tool) {
  cancelPendingClose();
  // Respect a browser-recognized double-click even when its interval exceeds our close delay.
  if (!openTools.value.includes(tool) && lastClosedTool?.tool === tool) {
    openTools.value.splice(lastClosedTool.index, 0, tool);
    setPinned(tool, !lastClosedTool.pinned);
    lastClosedTool = null;
    return;
  }
  setPinned(tool, !pinnedTools.value.includes(tool));
}

function moveTool(tool: Tool, direction: -1 | 1) {
  const index = openTools.value.indexOf(tool);
  const destination = index + direction;
  if (index < 0 || destination < 0 || destination >= openTools.value.length) return;
  const reordered = [...openTools.value];
  reordered.splice(index, 1);
  reordered.splice(destination, 0, tool);
  openTools.value = reordered;
  void revealTool(tool);
}

watch(
  toolStrip,
  (strip, _, onCleanup) => {
    if (!strip || narrow.value) return;
    let originalNextSibling: ChildNode | null = null;
    // EVIDENCE: invariant: the strip is `ScrollArea`'s viewport, whose one child is `ScrollArea`'s content `<div>`.
    const content = strip.firstElementChild as HTMLElement;
    const sortable = new Sortable(content, {
      draggable: "[data-tool]",
      handle: "[data-panel-drag]",
      direction: "horizontal",
      animation: 150,
      forceFallback: true,
      fallbackOnBody: true,
      fallbackTolerance: 5,
      ghostClass: "reorder-drag-placeholder",
      fallbackClass: "reorder-dragging",
      scroll: strip,
      bubbleScroll: false,
      forceAutoScrollFallback: true,
      onStart(event) {
        originalNextSibling = event.item.nextSibling;
        strip.dataset.reordering = "true";
      },
      onEnd(event) {
        delete strip.dataset.reordering;
        // Undo Sortable's DOM move before Vue applies the authoritative keyed-list update.
        content.insertBefore(event.item, originalNextSibling);
        if (event.oldIndex === undefined || event.newIndex === undefined) return;
        const reordered = [...openTools.value];
        const [tool] = reordered.splice(event.oldIndex, 1);
        if (!tool) return;
        reordered.splice(event.newIndex, 0, tool);
        openTools.value = reordered;
        void revealTool(tool);
      },
    });
    onCleanup(() => sortable.destroy());
  },
  { flush: "post" },
);

async function updateSidebarVisibility(open: boolean) {
  const keepTriggerFocus =
    shellElement.value?.contains(document.activeElement) &&
    document.activeElement?.matches("[data-sidebar=trigger]");
  setSidebarVisible(open);
  if (keepTriggerFocus) {
    await nextTick();
    focusToolsToggle();
  }
}
</script>

<template>
  <div
    class="player-viewport-canvas"
    :style="{
      '--stage-height': `${stageHeight}px`,
      '--usable-width': `${viewport.width}px`,
      '--usable-height': `${viewport.height}px`,
      '--viewport-left': `${viewport.left}px`,
      '--viewport-top': `${viewport.top}px`,
      '--player-timer-size': `${timerSize}px`,
      '--player-timer-rail-width': `${timerRailWidth}px`,
    }"
  >
    <div ref="vignette" class="player-viewport-vignette" aria-hidden="true" />
    <SidebarProvider
      id="player-shell"
      :tooltip-delay-duration="700"
      :tooltip-skip-delay-duration="0"
      :tooltip-ignore-non-keyboard-focus="true"
      :data-player-horizontal="narrow ? 'constrained' : 'comfortable'"
      :data-player-vertical="conditions.verticalConstrained.value ? 'constrained' : 'comfortable'"
      :data-player-touch="conditions.touchAvailable.value ? 'available' : 'unavailable'"
      :data-player-hover="conditions.hoverAvailable.value ? 'available' : 'unavailable'"
      :data-player-fullscreen="fullscreen ? 'active' : 'inactive'"
      :data-player-touch-edge="conditions.touchAtScreenEdge.value ? 'protected' : 'normal'"
      :data-player-keyboard="conditions.keyboardRaised.value ? 'raised' : 'closed'"
      :data-player-edge="conditions.edgeClearance.value ? 'protected' : 'normal'"
      :data-sidebar-visible="sidebarVisible"
      :data-menu-visible="narrowMenuVisible"
      :style="{
        '--active-tool-width': `${toolPanelSizes[narrowTool ? toolSize(narrowTool) : 'Medium']}rem`,
        '--player-reserve': `${protectedPlayerWidth}px`,
        '--tool-columns-width': `${toolColumnsWidth}rem`,
        '--permanent-menu-width': `${shownMenuRem}rem`,
      }"
      :data-resizing="resizing !== null"
      :data-tools-open="openTools.length > 0"
      class="player-sidebar fixed inset-x-0 min-h-0 overflow-hidden"
      :open="sidebarVisible"
      :responsive="false"
      @update:open="updateSidebarVisibility"
    >
      <div ref="menuRuler" class="menu-width-ruler" aria-hidden="true" />
      <div ref="toolContentParking" hidden inert />
      <template v-if="toolContentParking">
        <ToolPanelBody
          v-for="tool in visitedTools"
          :key="tool"
          :target="toolContentTargets[tool] ?? toolContentParking"
          :visible="isToolOpen(tool)"
        >
          <slot name="tool" :tool="tool" :player="shellElement" />
        </ToolPanelBody>
      </template>
      <!-- The local Sheet owns responsiveness; disable the provider’s independent mobile state. -->
      <Sheet :open="narrow && sidebarVisible" @update:open="setSidebarVisible">
        <component
          :is="narrow ? SheetContent : Sidebar"
          side="left"
          variant="sidebar"
          collapsible="offcanvas"
          :portal-target="narrow ? '#player-shell' : undefined"
          :class="narrow ? 'tools-drawer' : undefined"
          @open-auto-focus="openDrawerFocus"
          @close-auto-focus="closeDrawerFocus"
          @keydown.esc.capture="closeDrawerFromTooltip"
        >
          <template v-if="narrow">
            <SheetTitle class="sr-only">Tools Sidebar</SheetTitle>
            <SheetDescription class="sr-only"
              >Open, arrange and resize Playroom tools.</SheetDescription
            >
          </template>
          <div
            ref="toolsSurface"
            data-tools-surface
            :inert="!sidebarVisible"
            class="relative flex h-full min-h-0"
            :class="{ 'flex-col': narrow }"
          >
            <div
              v-if="narrow"
              class="player-drawer-header flex shrink-0 items-center gap-2 border-b"
            >
              <Tooltip>
                <TooltipTrigger as-child>
                  <SidebarTrigger
                    data-tools-focus="toggle"
                    class="player-control-square"
                    aria-label="Hide sidebar"
                  />
                </TooltipTrigger>
                <TooltipContent side="right">Hide sidebar</TooltipContent>
              </Tooltip>
              <Button
                v-if="!narrowMenuVisible"
                data-show-tools
                data-tools-focus="show-menu"
                variant="ghost"
                size="sm"
                @click="showToolMenu"
              >
                <PanelLeftOpen class="size-4" /> Tools
              </Button>
            </div>
            <div
              v-if="sidebarContentsPresent"
              v-show="!narrow || narrowMenuVisible"
              data-launcher-space
              class="relative flex shrink-0 bg-sidebar"
            >
              <div
                ref="menuSidebar"
                data-launcher
                class="relative flex h-full min-w-0 flex-1 flex-col bg-sidebar"
              >
                <SidebarHeader v-if="!narrow" class="player-edge-padding">
                  <Tooltip>
                    <TooltipTrigger as-child>
                      <SidebarTrigger
                        class="player-control-square"
                        data-tools-focus="toggle"
                        aria-label="Hide sidebar"
                      />
                    </TooltipTrigger>
                    <TooltipContent side="right">Hide sidebar</TooltipContent>
                  </Tooltip>
                </SidebarHeader>
                <div
                  v-if="narrow && narrowTool && openTools.includes(narrowTool)"
                  class="player-edge-padding"
                >
                  <Tooltip>
                    <TooltipTrigger as-child>
                      <Button
                        variant="ghost"
                        size="icon"
                        class="player-control-square"
                        data-tools-focus="back-to-tool"
                        aria-label="Back to active tool"
                        @click="revealTool(narrowTool)"
                      >
                        <PanelRightOpen class="size-4" />
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent side="right">Back to active tool</TooltipContent>
                  </Tooltip>
                </div>
                <ScrollArea class="min-h-0" :viewport-attrs="{ 'aria-label': 'Tools' }">
                  <nav aria-label="Tools" class="player-edge-padding player-tool-menu">
                    <SidebarMenu>
                      <SidebarMenuItem v-for="tool in tools" :key="tool.name">
                        <MenuSidebarButton
                          :label="tool.name"
                          :data-tools-focus="`launcher:${tool.name}`"
                          :is-active="
                            narrow ? narrowTool === tool.name : openTools.includes(tool.name)
                          "
                          :aria-current="narrow && narrowTool === tool.name ? 'true' : undefined"
                          @click="clickTool(tool.name, $event)"
                          @dblclick="toggleToolPin(tool.name)"
                        >
                          <component :is="tool.icon" />
                        </MenuSidebarButton>
                      </SidebarMenuItem>
                    </SidebarMenu>
                  </nav>
                </ScrollArea>
                <!-- One row: Settings as the gear alone, named by its tooltip and to a screen reader, and Exit with its
                     name (owner, 2026-12-15). -->
                <div
                  class="mt-auto player-edge-padding flex items-center gap-1"
                  data-sidebar-footer
                >
                  <Dialog v-model:open="playerSettingsOpen">
                    <DialogTrigger as-child>
                      <MenuSidebarButton
                        label="Settings"
                        icon-only
                        data-tools-focus="player-settings"
                        data-settings-trigger
                      >
                        <Settings />
                      </MenuSidebarButton>
                    </DialogTrigger>
                    <DialogContent
                      data-tools-context
                      data-player-settings
                      @close-auto-focus="closeSettingsFocus"
                      @focusin="revealFocusedSetting"
                    >
                      <DialogHeader>
                        <DialogTitle>Playroom Settings</DialogTitle>
                        <DialogDescription>
                          Preferences for the Playroom interface{{
                            savedData ? " and the saved data of the Teases you play" : ""
                          }}.
                        </DialogDescription>
                      </DialogHeader>
                      <label class="flex flex-col gap-2 text-sm">
                        Contrast
                        <select
                          v-model="contrast"
                          data-player-setting="contrast"
                          class="rounded-md border bg-background p-2"
                        >
                          <option value="standard">Standard</option>
                          <option value="high">High</option>
                        </select>
                      </label>
                      <section
                        class="grid gap-2 border-t pt-4 text-sm"
                        data-player-setting="testing"
                      >
                        <h3 class="font-medium">Testing</h3>
                        <template v-if="debugMenu !== undefined">
                          <label class="flex min-h-11 items-center justify-between gap-4">
                            Debug menu
                            <Switch v-model="debugMenu" data-player-setting="debug-menu" />
                          </label>
                          <p class="text-muted-foreground">
                            Adds the Debug panel to the tools menu. It shows how the script runs and
                            may reveal what comes next.
                          </p>
                        </template>
                        <label class="flex min-h-11 items-center justify-between gap-4">
                          A/B tests
                          <Switch v-model="abTestsMenu" data-player-setting="ab-tests-menu" />
                        </label>
                        <p class="text-muted-foreground">
                          Adds the A/B tests panel to the tools menu: variants of the Playroom's
                          look that are being compared.
                        </p>
                        <template v-if="debugExport">
                          <Button
                            variant="outline"
                            size="sm"
                            class="min-h-11 justify-self-start"
                            :disabled="!debugExport.available"
                            data-player-setting="debug-export"
                            @click="debugExport.open"
                          >
                            Download debug export…
                          </Button>
                          <p class="text-muted-foreground">
                            {{
                              debugExport.available
                                ? "A file that helps a developer find what went wrong; you choose what it includes."
                                : "Available once a session has started."
                            }}
                          </p>
                        </template>
                      </section>
                      <section
                        v-if="savedData"
                        class="grid gap-2 border-t pt-4 text-sm"
                        data-player-setting="saved-data"
                      >
                        <h3 class="font-medium">Saved data</h3>
                        <p>
                          What the Teases you play saved in this browser. Export and import also
                          move a session to another browser.
                        </p>
                        <!-- The dialog's final group where no Clear follows (data-dialog-final, style.css). -->
                        <div
                          v-if="savedData.parent"
                          class="flex flex-wrap gap-2"
                          :data-dialog-final="savedData.clear ? undefined : ''"
                        >
                          <Button
                            variant="outline"
                            size="sm"
                            class="min-h-11"
                            data-export-saved-data
                            @click="openOnParent('export')"
                          >
                            Export…
                          </Button>
                          <Button
                            variant="outline"
                            size="sm"
                            class="min-h-11"
                            :disabled="!savedData.import.available"
                            data-import-saved-data
                            @click="openOnParent('import')"
                          >
                            Import…
                          </Button>
                        </div>
                        <div
                          v-else
                          class="flex flex-wrap gap-2"
                          :data-dialog-final="savedData.clear ? undefined : ''"
                        >
                          <SavedDataExport :read="exportView" :session="savedData.session" />
                          <SavedDataImport
                            :available="savedData.import.available"
                            :session-in-progress="savedData.import.sessionInProgress"
                            :read="savedData.import.read"
                            :review="savedData.import.review"
                            :commit="savedData.import.commit"
                            :review-session="savedData.import.reviewSession"
                            :discard-session="savedData.import.discardSession"
                            :commit-session="savedData.import.commitSession"
                            :losses="savedData.import.losses"
                          />
                        </div>
                        <template v-if="savedData.clear">
                          <template
                            v-if="
                              !savedData.clear.askedByParent &&
                              (clearSavedData === 'confirm' || clearSavedData === 'clearing')
                            "
                          >
                            <p>Clear all saved data for this Tease? This can't be undone.</p>
                            <div ref="clearConfirmation">
                              <DialogActions>
                                <Button
                                  variant="outline"
                                  size="sm"
                                  class="min-h-11"
                                  :disabled="clearSavedData === 'clearing'"
                                  @click="clearSavedData = 'idle'"
                                >
                                  Cancel
                                </Button>
                                <Button
                                  variant="destructive"
                                  size="sm"
                                  class="min-h-11"
                                  :disabled="clearSavedData === 'clearing'"
                                  data-clear-saved-data-confirm
                                  @click="confirmClearSavedData"
                                >
                                  {{ clearSavedData === "clearing" ? "Clearing…" : "Clear" }}
                                </Button>
                              </DialogActions>
                            </div>
                          </template>
                          <template v-else>
                            <Button
                              class="min-h-11 justify-self-start"
                              variant="outline"
                              size="sm"
                              :disabled="
                                !savedData.clear.available || clearSavedData === 'clearing'
                              "
                              data-clear-saved-data
                              data-dialog-final
                              @click="askToClearSavedData"
                            >
                              Clear
                            </Button>
                            <p v-if="!savedData.clear.available">
                              Clears only this Tease's data, before the session starts or after it
                              ends.
                            </p>
                            <p v-if="clearSavedData === 'cleared'" role="status">
                              This Tease's saved data was cleared.
                            </p>
                            <p v-if="clearSavedData === 'failed'" role="status">
                              Could not clear this Tease's saved data.
                            </p>
                          </template>
                        </template>
                      </section>
                    </DialogContent>
                  </Dialog>
                  <MenuSidebarButton
                    v-if="exit"
                    label="Exit"
                    class="min-w-0 flex-1"
                    data-room-exit
                    @click="exit.leave()"
                  >
                    <DoorOpen />
                  </MenuSidebarButton>
                </div>
              </div>
              <ResizeHandle
                v-if="!narrow"
                class="menu-resize-edge"
                role="separator"
                tabindex="0"
                aria-orientation="vertical"
                :data-active="resizing === 'menu' ? '' : undefined"
                :aria-valuemin="Math.round(menuWidths.min * remSize)"
                :aria-valuemax="Math.round(menuMaximum * remSize)"
                :aria-valuenow="Math.round(permanentMenuWidth)"
                :aria-valuetext="`${Math.round(shownMenuRem * 10) / 10}rem`"
                aria-label="Menu Sidebar width"
                aria-description="Drag, or use the arrow keys, to resize."
                @pointerdown="startResize($event)"
                @keydown="resizeMenuKey"
              />
            </div>
            <ScrollArea
              v-if="sidebarContentsPresent"
              v-show="!narrow || !narrowMenuVisible"
              orientation="horizontal"
              class="flex-1"
              content-class="tool-panel-content flex h-full min-w-0"
              @viewport="toolStrip = $event"
              :viewport-attrs="{
                role: 'region',
                'aria-label': 'Tool Panels',
                tabindex: openTools.length ? 0 : -1,
              }"
              viewport-class="tool-panel-strip min-w-0 overscroll-x-contain focus-visible:outline-2 focus-visible:-outline-offset-2"
            >
              <section
                v-for="tool in openTools"
                :key="tool"
                v-show="!narrow || tool === narrowTool"
                :data-tool="tool"
                :aria-label="`${tool} panel`"
                :style="{ width: `${toolPanelSizes[toolSize(tool)]}rem` }"
                class="relative flex min-h-0 shrink-0 bg-card"
              >
                <div class="flex min-h-0 min-w-0 flex-1 flex-col">
                  <ToolPanelHeader
                    :active="sidebarVisible"
                    :tool="tool"
                    :size="toolSize(tool)"
                    :pinned="pinnedTools.includes(tool)"
                    :can-move-left="openTools.indexOf(tool) > 0"
                    :can-move-right="openTools.indexOf(tool) < openTools.length - 1"
                    @restore-focus="focusToolsToggle"
                    @resize="toolSizes[tool] = $event"
                    @pin="setPinned(tool, $event)"
                    @move="moveTool(tool, $event)"
                  />
                  <div :ref="(element) => setToolContentTarget(tool, element)" class="contents" />
                </div>
                <ResizeHandle
                  :data-panel-resize="tool"
                  role="separator"
                  tabindex="0"
                  aria-orientation="vertical"
                  :aria-label="`${tool} width`"
                  :data-active="resizing === tool ? '' : undefined"
                  :aria-valuemin="toolPanelSizes.Small"
                  :aria-valuemax="toolPanelSizes['Extra Large']"
                  :aria-valuenow="toolPanelSizes[toolSize(tool)]"
                  :aria-valuetext="toolSize(tool)"
                  @pointerdown="startResize($event, tool)"
                  @keydown="resizePanelKey($event, tool)"
                >
                  <span v-if="resizing === tool" class="resize-size-label">{{
                    toolSize(tool)
                  }}</span>
                </ResizeHandle>
              </section>
            </ScrollArea>
          </div>
        </component>
      </Sheet>
      <SidebarInset class="min-h-0 min-w-0 bg-transparent">
        <slot :sidebar-visible="sidebarVisible" />
      </SidebarInset>
    </SidebarProvider>
  </div>
</template>
