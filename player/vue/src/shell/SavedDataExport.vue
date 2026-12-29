<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, shallowRef, watch } from "vue";
import DialogActions from "@/components/DialogActions.vue";
import { Download } from "@lucide/vue";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import Dialog from "@/components/ui/dialog/Dialog.vue";
import DialogContent from "@/components/ui/dialog/DialogContent.vue";
import DialogDescription from "@/components/ui/dialog/DialogDescription.vue";
import DialogHeader from "@/components/ui/dialog/DialogHeader.vue";
import DialogTitle from "@/components/ui/dialog/DialogTitle.vue";
import DialogTrigger from "@/components/ui/dialog/DialogTrigger.vue";
import ScrollArea from "@/components/ui/scroll-area/ScrollArea.vue";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import {
  sessionTransferFile,
  sessionTransferFileName,
  sessionTransferText,
  type SessionTransferMedium,
} from "../../../persistence/session-transfer.js";
import {
  bundleSavedScripts,
  storageTransferFile,
  storageTransferFileName,
  storageTransferText,
  StorageTransferError,
  type SavedScript,
} from "../../../persistence/storage-transfer.js";
import { gzipSupported } from "../../../persistence/transfer-encoding.js";
import {
  copyCaptured,
  type CapturedText,
  type CopyPage,
} from "../../../persistence/transfer-copy.js";
import type {
  ExportView,
  SessionExport,
  SessionOffer,
} from "../../../persistence/transfer-reviews.js";
import { succession } from "../../../succession.js";
import { SESSION_EXPORT_UNAVAILABLE } from "../session/persistence/useSessionTransfer";
import { useDialogInView } from "./useDialogInView";

// Exports saved data of the ticked scripts, or the session played, as one file or text (docs/ui/playroom-ui/OPEN-TOOLS-AND-CHANGE-SETTINGS.md
// "Playroom Settings"). It leaves the browser only by the player's Download or Copy. One state (the view read, the
// choice, the tab and the operation) decides what shows and what a press does; each publication and hand-over goes
// through `handOver`, which a hosted parent checks against the whole catalogue (design round 2 on #5800).
const props = defineProps<{
  /** The list, and from a hosted parent the session's offer, from one read. */
  read: () => Promise<ExportView>;
  /** The direct Playroom's session offer, from its session host; a hosted parent's comes with `read`'s view. */
  session?: SessionOffer;
  /**
   * Where saved data can change while the dialog is open, as another tab of a hosted Playroom's parent: subscribes, while
   * it is open, to the news that it may have changed, which the dialog compares (`handOver`); returns the
   * unsubscription (75415 point 3).
   */
  changes?: (changed: () => void) => () => void;
  /**
   * Runs `work` (the list shown, the output's details, the text shown, a download, a copy, a selection) where the saved
   * data is still as `view` was read, in the same check; resolves whether it ran. Without it, each runs at once.
   */
  handOver?: (view: ExportView, work: () => void) => Promise<boolean>;
}>();

// Opened by its button, or by the parent's page of a hosted Playroom (`parent/dialogs.ts`).
const open = defineModel<boolean>("open", { default: false });
useDialogInView(open, "[data-saved-data-export]");
// What the export takes: saved data, as by default, or the session.
const kind = ref<"savedData" | "session">("savedData");
const tab = ref<"file" | "text">("file");
const gzip = gzipSupported();
// The view published last, `null` before the first; `stale` from a change seen until its replacement is published,
// shown but held; `readFailed` where the read that would show or replace it failed.
const view = shallowRef<ExportView | null>(null);
const stale = ref(false);
const readFailed = ref(false);
// Each row's slot, in the order first listed, while the dialog is open: one listed later comes last, and one whose
// Tease no longer has saved data stays as an empty slot of its height, so that no other row moves.
type Slot = { readonly scope: string; readonly height: number | null };
const order = shallowRef<readonly Slot[]>([]);
const listed = computed(() => {
  const at = (saved: SavedScript) =>
    order.value.findIndex((slot) => slot.scope === saved.script.scope);
  return [...(view.value?.scripts ?? [])].sort((a, b) => at(a) - at(b));
});
const slots = computed(() =>
  order.value.map((slot) => ({
    slot,
    saved: listed.value.find((saved) => saved.script.scope === slot.scope) ?? null,
  })),
);
const chosen = shallowRef<ReadonlySet<string>>(new Set());
const chosenScripts = computed(() =>
  listed.value.filter((saved) => chosen.value.has(saved.script.scope)),
);
const offer = computed(() => props.session ?? view.value?.session ?? null);
const sessionAvailable = computed(() => offer.value?.unavailable === null && !stale.value);
// The choice between Saved data and This session is hidden only while no session runs or waits for Continue and Saved
// data is chosen (86704 on #5800): another reason, as the debug room, stays shown with its note; a session that becomes
// exportable while the dialog is open brings it, and one chosen keeps it, with its note, if the session ends.
const kindShown = computed(
  () =>
    kind.value === "session" ||
    (offer.value !== null && offer.value.unavailable !== SESSION_EXPORT_UNAVAILABLE.notRunning),
);
const OFFERED =
  "Where you are in this Tease now, with its saved data and photos, to continue it in another browser.";
// Each sentence the session's note can say, laid over one another, so that the note keeps the height of its longest.
const SESSION_NOTES = [
  OFFERED,
  SESSION_EXPORT_UNAVAILABLE.noSessions,
  SESSION_EXPORT_UNAVAILABLE.debugRoom,
  SESSION_EXPORT_UNAVAILABLE.changing,
  SESSION_EXPORT_UNAVAILABLE.notRunning,
];
const sessionNote = computed(() => offer.value?.unavailable ?? OFFERED);
const PREPARE_FAILED = "Could not prepare the export of these Teases.";
type Prepared = {
  readonly file: Blob;
  readonly fileName: string;
  readonly text: () => Promise<string>;
  /** The session as the export took it, for a session's export. */
  readonly session: SessionExport | null;
};
const state = shallowRef<"none" | "failed" | Prepared>("none");
const prepared = computed(() => (typeof state.value === "object" ? state.value : null));
// Why the session could not be exported, when the Playroom said so.
const problem = ref<string | null>(null);
// The prepared text, and the text shown in the Text tab's field, once handed over (`reveal`).
const encoded = ref<string | null>(null);
const textFailed = ref(false);
const text = ref<string | null>(null);
const copyStatus = ref<"" | "copied" | "failed">("");
const copyStatusLine = ref<HTMLElement | null>(null);
const textArea = ref<InstanceType<typeof Textarea> | null>(null);
const copyButton = ref<InstanceType<typeof Button> | null>(null);
const allButton = ref<InstanceType<typeof Button> | null>(null);
const savedDataKind = ref<HTMLInputElement | null>(null);
// A hand-over being checked: nothing else goes out meanwhile.
const handing = ref(false);
// Each step whose result comes late is a turn of its succession, and acts only while it is current (round 10's second
// gap, 83149 on #5800): a read of the view; the view published; a preparation of the choice and view; an operation of
// a preparation and tab, which each Copy gesture begins anew and a hand-over still in its check must match.
const reads = succession();
const views = succession();
const preparations = succession();
const operations = succession();
/** Ends every step under way, as the dialog opens, closes or goes. */
function retire() {
  for (const steps of [reads, views, preparations, operations]) steps.current()?.end();
}

watch(open, (isOpen) => {
  retire();
  view.value = null;
  stale.value = false;
  readFailed.value = false;
  chosen.value = new Set();
  order.value = [];
  kind.value = "savedData";
  tab.value = "file";
  release();
  if (isOpen) void readView();
});
watch(open, (isOpen, _, onCleanup) => {
  if (isOpen && props.changes !== undefined) onCleanup(props.changes(() => void checkChanged()));
});
watch([kind, chosen, view, () => offer.value?.unavailable], () => void prepare());
// Leaving a tab ends what it showed and any hand-over of it still in its check.
watch(tab, () => {
  operations.begin();
  withdrawText();
  copyStatus.value = "";
});

// Reads the view and publishes it where nothing changed since it was read, else reads again. The first published list
// ticks every script; a later one keeps the ticks of those still listed, and a new one comes unticked. One read at a
// time.
async function readView() {
  if (reads.current() !== null) return;
  const reading = reads.begin();
  try {
    let shown = false;
    while (!shown) {
      const found = await props.read();
      if (!reading.current()) return;
      shown = await publish(found, () => {
        if (reading.current()) show(found);
      });
      if (!reading.current()) return;
    }
  } catch {
    if (reading.current()) readFailed.value = true;
  } finally {
    reading.end();
  }
}
function show(read: ExportView) {
  const scopes = read.scripts.map((saved) => saved.script.scope);
  // Focus on a row that goes moves first to a control that stays.
  const row = document.activeElement
    ?.closest("[data-export-script]")
    ?.getAttribute("data-export-script");
  if (row != null && !scopes.includes(row))
    focusOn(
      scopes.length > 0
        ? allButton.value
        : (savedDataKind.value ?? document.querySelector<HTMLElement>("[data-saved-data-export]")),
    );
  // A row that goes keeps its height as it was last shown; one listed again is measured anew when it next goes.
  const heightOf = (scope: string) =>
    document
      .querySelector(`[data-saved-data-export] [data-export-script="${CSS.escape(scope)}"]`)
      ?.getBoundingClientRect().height ?? null;
  order.value = [
    ...order.value.map((slot) =>
      scopes.includes(slot.scope)
        ? slot.height === null
          ? slot
          : { scope: slot.scope, height: null }
        : slot.height !== null
          ? slot
          : { scope: slot.scope, height: heightOf(slot.scope) },
    ),
    ...scopes
      .filter((scope) => !order.value.some((slot) => slot.scope === scope))
      .map((scope) => ({ scope, height: null })),
  ];
  chosen.value = new Set(
    view.value === null ? scopes : scopes.filter((scope) => chosen.value.has(scope)),
  );
  // Focus that stays where it was keeps the player's scroll; only a control focus moved to is brought into view.
  views.begin();
  view.value = read;
  stale.value = false;
  readFailed.value = false;
}
function publish(read: ExportView, work: () => void): Promise<boolean> {
  return props.handOver?.(read, work) ?? (work(), Promise.resolve(true));
}
// News that the saved data may have changed: the view shown is compared, one comparison at a time and once more where
// news came meanwhile, and read again where it changed. A read that failed, first or later, is tried again.
let checking = false;
let again = false;
async function checkChanged() {
  if (readFailed.value || view.value === null) return void (readFailed.value && readView());
  if (checking) return void (again = true);
  checking = true;
  try {
    do {
      again = false;
      const seen = views.current();
      const read = view.value;
      if (seen === null || read === null) return;
      const unchanged = await publish(read, () => {}).catch(() => true);
      if (!unchanged && seen.current()) changedSeen();
    } while (again);
  } finally {
    checking = false;
  }
}
// What was published changed: nothing prepared from it is shown or handed out any more, its rows stay held, and it is
// read again.
function changedSeen() {
  if (!open.value || view.value === null) return;
  for (const steps of [views, preparations, operations]) steps.current()?.end();
  stale.value = true;
  release();
  void readView();
}

async function prepare() {
  const preparing = preparations.begin();
  operations.begin();
  release();
  const read = view.value;
  if (!open.value || read === null || stale.value) return;
  try {
    let made: Prepared;
    // Encoded once, as the Text tab first needs it.
    let encoding: Promise<string> | undefined;
    if (kind.value === "session") {
      const offered = offer.value;
      if (offered === null || offered.unavailable !== null) return;
      const exported = await offered.read();
      if (!preparing.current()) return;
      made = {
        file: await sessionTransferFile(exported.transfer, gzip),
        fileName: sessionTransferFileName(exported.transfer.name ?? exported.transfer.scope, gzip),
        text: () => (encoding ??= sessionTransferText(exported.transfer, gzip)),
        session: exported,
      };
    } else {
      const saved = chosenScripts.value;
      if (saved.length === 0) return;
      const bundle = await bundleSavedScripts(saved);
      if (!preparing.current()) return;
      made = {
        file: await storageTransferFile(bundle, gzip),
        fileName: storageTransferFileName(
          saved.length === 1 ? label(saved[0]!) : "teasescript",
          gzip,
        ),
        text: () => (encoding ??= storageTransferText(bundle, gzip)),
        session: null,
      };
    }
    if (!preparing.current()) return;
    // Its details show, as the list did, only where the saved data is still as read.
    const shown = await publish(read, () => {
      if (preparing.current()) state.value = made;
    });
    if (!shown && preparing.current()) changedSeen();
  } catch (error) {
    if (!preparing.current()) return;
    problem.value = error instanceof StorageTransferError ? error.message : null;
    state.value = "failed";
  }
}
// The Text tab takes the prepared text, encoded once (`prepare`).
watch([tab, prepared], async ([selected, ready]) => {
  if (selected !== "text" || ready === null || encoded.value !== null) return;
  const preparing = preparations.current();
  const result = await ready.text().catch(() => null);
  if (!preparing?.current()) return;
  if (result !== null) encoded.value = result;
  else textFailed.value = true;
});
// The text shows in the Text tab's field once handed over: tried again once a hand-over in progress ended.
watch([tab, encoded, handing], ([selected, ready, busy]) => {
  if (selected === "text" && ready !== null && !busy && text.value === null) void reveal();
});
onBeforeUnmount(() => {
  retire();
  release();
});

// Lets the prepared file and text go, so private photos do not stay in memory longer than needed.
function release() {
  state.value = "none";
  problem.value = null;
  encoded.value = null;
  textFailed.value = false;
  withdrawText();
  copyStatus.value = "";
}
// The field's text goes; focus in it moves first to Copy, which stays.
function withdrawText() {
  const element = textElement();
  if (element !== null && document.activeElement === element) focusOn(copyButton.value);
  if (element !== null) element.value = "";
  text.value = null;
}
function focusOn(control: InstanceType<typeof Button> | HTMLElement | null) {
  const element: unknown = control instanceof HTMLElement ? control : control?.$el;
  if (element instanceof HTMLElement) element.focus();
}

/**
 * Runs `work` with the prepared output under the operation `expected`, by default the current one, where it is still
 * current and `handOver` finds the saved data as the view read it; resolves whether it ran. Where it changed, nothing
 * goes out and the export, still as shown, is read again. A held press does nothing.
 */
async function handedOver(
  work: (ready: Prepared) => void,
  expected = operations.current(),
): Promise<boolean> {
  const ready = prepared.value;
  const read = view.value;
  const seen = views.current();
  if (ready === null || read === null || held() || !expected?.current()) return false;
  let ran = false;
  handing.value = true;
  try {
    const unchanged = await publish(read, () => {
      if (!expected.current()) return;
      work(ready);
      ran = true;
    });
    // A check its operation outlived (a tab left, a later gesture) changes nothing; the next news compares again.
    if (!unchanged && expected.current() && seen?.current()) changedSeen();
  } catch {
    if (expected.current()) state.value = "failed";
  } finally {
    handing.value = false;
  }
  return ran;
}
/** Whether a press is held: nothing prepared or shown, the view stale, or a hand-over in its check. */
function held() {
  return prepared.value === null || view.value === null || stale.value || handing.value;
}
function download() {
  void handedOver((ready) => {
    // A link for this download alone: none stays on the page to download the file again later.
    const url = URL.createObjectURL(ready.file);
    const link = document.createElement("a");
    link.href = url;
    link.download = ready.fileName;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  });
}
function reveal() {
  return handedOver(() => {
    // Shown in the Text tab's own field inside the hand-over, not at a later render.
    const element = textElement();
    if (element === null || tab.value !== "text" || encoded.value === null) return;
    element.value = encoded.value;
    text.value = encoded.value;
  });
}
// Where a hosted parent checks each hand-over, the browser's own copy of the text (keys or menu) is one too: it is
// cancelled, and the selection it would copy is captured then and copied as Copy copies. Cutting and dragging the text
// are cancelled. In the direct Playroom the browser copies as it does elsewhere.
function guardCopy(event: ClipboardEvent) {
  if (props.handOver === undefined) return;
  event.preventDefault();
  const element = textElement();
  if (element === null || text.value === null) return;
  const selected = element.value.slice(element.selectionStart, element.selectionEnd);
  if (selected !== "") copy(selected);
}
function guardGesture(event: Event) {
  if (props.handOver !== undefined) event.preventDefault();
}
// The session's choice holds until the view offers it; one held keeps its focus.
function holdSession(event: Event) {
  if (!sessionAvailable.value) event.preventDefault();
}
// A view the player switches to brings its action into view, so that how to finish shows (87299 on #5800).
async function showAction() {
  await nextTick();
  const action = tab.value === "text" ? "data-export-copy" : "data-export-download";
  document
    .querySelector(`[data-saved-data-export] [${action}]`)
    ?.scrollIntoView({ block: "nearest" });
}

function choose(scope: string, on: boolean) {
  if (stale.value) return;
  const next = new Set(chosen.value);
  if (on) next.add(scope);
  else next.delete(scope);
  chosen.value = next;
}
function chooseAll(on: boolean) {
  if (!stale.value)
    chosen.value = new Set(on ? listed.value.map((saved) => saved.script.scope) : []);
}

function textElement(): HTMLTextAreaElement | null {
  const element: unknown = textArea.value?.$el;
  return element instanceof HTMLTextAreaElement ? element : null;
}
function selectNow() {
  const element = textElement();
  element?.focus();
  element?.select();
}
function selectText() {
  // Available, as its button says, only once the text is shown.
  if (text.value !== null) void handedOver(selectNow);
}
// The Clipboard API is unavailable outside secure contexts and refusable; the older copy command then writes the same
// text where the browser allows it.
const copyPage: CopyPage = {
  handOver: (gesture, work) => handedOver(work, gesture),
  writeText: (copied) => navigator.clipboard.writeText(copied),
  execCopy(write) {
    // The window's capturing listener runs first, so the event carries the captured text and nothing else.
    const listener = (event: ClipboardEvent) => {
      event.preventDefault();
      event.stopImmediatePropagation();
      write(event.clipboardData);
    };
    window.addEventListener("copy", listener, { capture: true });
    try {
      return document.execCommand("copy");
    } finally {
      window.removeEventListener("copy", listener, { capture: true });
    }
  },
};
function copyText() {
  if (text.value !== null) copy(text.value);
}
// Each Copy gesture not held begins its own operation: a later gesture, a change of the export or the tab's end ends
// its copy, which then writes and says nothing more.
function copy(captured: string) {
  if (!held()) void copied({ text: captured, gesture: operations.begin() });
}
async function copied(captured: CapturedText) {
  const result = await copyCaptured(copyPage, captured);
  if (result === "withheld" || !captured.gesture.current()) return;
  // In the direct Playroom the browser's own copy still works on the selected text.
  if (result === "failed" && props.handOver === undefined) selectNow();
  copyStatus.value = result;
  // What Copy did comes into view below it, so that a refusal does not look like nothing (88496 on #5800).
  await nextTick();
  if (captured.gesture.current()) copyStatusLine.value?.scrollIntoView({ block: "nearest" });
}

function label(saved: SavedScript): string {
  return saved.script.name ?? saved.script.scope;
}
const count = (amount: number, one: string, many: string) =>
  `${amount} ${amount === 1 ? one : many}`;
function formatSize(bytes: number): string {
  if (bytes < 1024) return count(bytes, "byte", "bytes");
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
const missingPhotos = computed(() =>
  chosenScripts.value.reduce((total, saved) => total + saved.missingPhotos, 0),
);
// The note keeps its room while any listed Tease has such a reference, so that ticking that Tease moves nothing.
const listedMissingPhotos = computed(() =>
  listed.value.reduce((total, saved) => total + saved.missingPhotos, 0),
);
/** The session's values, photos, recordings, and files, as counts. */
function sessionContents(read: SessionExport): string {
  const media = read.transfer.media;
  const of = (kinds: readonly SessionTransferMedium["kind"][]) =>
    media.filter((medium) => kinds.includes(medium.kind)).length;
  const recordings = of(["audio", "video"]);
  const files = of(["file"]);
  return [
    count(read.transfer.entries.length, "value", "values"),
    count(of(["image"]), "photo", "photos"),
    ...(recordings > 0 ? [count(recordings, "recording", "recordings")] : []),
    ...(files > 0 ? [count(files, "file", "files")] : []),
  ].join(" · ");
}
</script>

<template>
  <Dialog v-model:open="open">
    <DialogTrigger as-child>
      <Button variant="outline" size="sm" class="min-h-11" data-export-saved-data>Export…</Button>
    </DialogTrigger>
    <!-- One layout of fixed height: the list takes the room left and scrolls on its own, so that a changed count, row or
         status moves no control; the session, the notes and a reason take their own height, and the room left is below
         the actions, so that no empty area lies between the choice and the actions (88496 on #5800). Where the screen is
         shorter than the layout, the dialog scrolls. -->
    <DialogContent
      class="flex h-[min(56rem,calc(var(--visual-height,100dvh)-2rem))] flex-col overflow-y-auto transition-none sm:max-w-xl"
      data-saved-data-export
    >
      <DialogHeader class="shrink-0">
        <DialogTitle>Export</DialogTitle>
        <DialogDescription
          >Takes saved data, or the session you play, to another browser or
          device.</DialogDescription
        >
      </DialogHeader>
      <Tabs v-model="tab" class="flex-1" @update:model-value="showAction">
        <div class="flex flex-1 flex-col gap-4">
          <div class="flex min-w-0 flex-col gap-4" :class="{ grow: kind === 'savedData' }">
            <fieldset v-if="kindShown" class="grid min-w-0 shrink-0 gap-1 text-sm" data-export-kind>
              <legend class="sr-only">What to export</legend>
              <label class="flex min-h-11 items-start gap-3 rounded-md px-2 py-2">
                <input
                  ref="savedDataKind"
                  v-model="kind"
                  type="radio"
                  name="export-kind"
                  value="savedData"
                  class="mt-1 size-4"
                  @change="showAction"
                />
                <span class="min-w-0">
                  <span class="block font-medium">Saved data</span>
                  <span class="block text-muted-foreground">
                    What the Teases you play saved in this browser, with their photos.
                  </span>
                </span>
              </label>
              <label
                class="flex min-h-11 items-start gap-3 rounded-md px-2 py-2"
                :class="sessionAvailable ? '' : 'text-muted-foreground'"
              >
                <input
                  v-model="kind"
                  type="radio"
                  name="export-kind"
                  value="session"
                  class="mt-1 size-4"
                  :class="{ 'opacity-50': !sessionAvailable }"
                  :aria-disabled="!sessionAvailable || undefined"
                  data-export-kind-session
                  @click="holdSession"
                  @change="showAction"
                />
                <span class="min-w-0">
                  <span class="block font-medium">This session</span>
                  <span class="grid text-muted-foreground">
                    <span class="[grid-area:1/1]" data-export-session-note>{{ sessionNote }}</span>
                    <template v-for="note in SESSION_NOTES" :key="note">
                      <span
                        v-if="note !== sessionNote"
                        class="invisible [grid-area:1/1]"
                        aria-hidden="true"
                        >{{ note }}</span
                      >
                    </template>
                  </span>
                </span>
              </label>
            </fieldset>
            <!-- The list's area, bounded, and below it the notes in their own room: neither paints over the other, and
                 where the count, its buttons and the list's least height need more, the dialog scrolls; the list's own
                 rows never ask for room (`contain-size`), they scroll in its viewport, which fills the list's box. The
                 session's holds its two lines while it is prepared. -->
            <div
              class="flex min-w-0 shrink-0 flex-col gap-2 text-sm"
              :class="kind === 'savedData' ? 'grow basis-44' : 'min-h-10'"
            >
              <template v-if="kind === 'savedData'">
                <p v-if="view === null && !readFailed" role="status">Reading the saved data…</p>
                <p v-else-if="view !== null && listed.length === 0" data-export-empty>
                  No Tease has saved data in this browser yet.
                </p>
                <fieldset
                  v-else-if="view !== null"
                  class="flex min-w-0 flex-1 flex-col gap-2"
                  :class="{ 'opacity-50': stale }"
                  :aria-disabled="stale || undefined"
                >
                  <legend class="sr-only">Teases to export</legend>
                  <div class="flex shrink-0 flex-wrap items-center justify-between gap-2">
                    <p class="flex-1" data-export-summary>
                      {{ chosenScripts.length }} of {{ count(listed.length, "Tease", "Teases") }}
                    </p>
                    <div class="flex flex-wrap justify-end gap-2">
                      <Button
                        ref="allButton"
                        variant="outline"
                        size="sm"
                        class="min-h-11"
                        data-export-all
                        @click="chooseAll(true)"
                      >
                        Select all
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        class="min-h-11"
                        data-export-none
                        @click="chooseAll(false)"
                      >
                        Select none
                      </Button>
                    </div>
                  </div>
                  <ScrollArea
                    class="min-h-20 flex-1 rounded-md border contain-size"
                    label="Teases to export"
                    viewport-class="absolute inset-0"
                  >
                    <ul class="grid p-1">
                      <li
                        v-for="{ slot, saved } in slots"
                        :key="slot.scope"
                        :aria-hidden="saved === null || undefined"
                      >
                        <div v-if="saved === null" :style="{ height: `${slot.height ?? 0}px` }" />
                        <label
                          v-else
                          class="flex min-h-11 items-center gap-3 rounded-md px-2 py-1"
                          :data-export-script="saved.script.scope"
                        >
                          <Checkbox
                            class="scroll-my-4"
                            :model-value="chosen.has(saved.script.scope)"
                            @update:model-value="(on) => choose(saved.script.scope, on === true)"
                          />
                          <span class="min-w-0">
                            <span class="block break-all font-medium">{{ label(saved) }}</span>
                            <span class="block text-muted-foreground">
                              {{ count(saved.script.entries.length, "value", "values") }} ·
                              {{ count(saved.photos.length, "photo", "photos") }} ·
                              {{ formatSize(saved.size) }}
                            </span>
                          </span>
                        </label>
                      </li>
                    </ul>
                  </ScrollArea>
                </fieldset>
              </template>
              <div
                v-else-if="prepared?.session"
                class="grid min-h-0 flex-1 content-start gap-2 overflow-y-auto"
                data-export-session
              >
                <p>
                  <span class="block break-all font-medium">
                    {{ prepared.session.transfer.name ?? prepared.session.transfer.scope }}
                  </span>
                  <span class="block text-muted-foreground">{{
                    sessionContents(prepared.session)
                  }}</span>
                </p>
                <p v-if="prepared.session.missing > 0">
                  {{
                    prepared.session.missing === 1
                      ? "1 photo or file is missing from this browser, so the export can't include it."
                      : `${prepared.session.missing} photos or files are missing from this browser, so the export can't include them.`
                  }}
                </p>
              </div>
            </div>
            <div class="grid shrink-0 gap-2 text-sm">
              <Alert v-if="readFailed" variant="destructive">
                <AlertDescription>Could not read the saved data in this browser.</AlertDescription>
              </Alert>
              <!-- Kept, hidden, while no script is listed, so that the first row or the last one moves no control. -->
              <div
                v-if="kind === 'savedData'"
                class="grid gap-2"
                :class="{ invisible: listed.length === 0 }"
                :aria-hidden="listed.length === 0 || undefined"
              >
                <p
                  v-if="listedMissingPhotos > 0"
                  :class="{ invisible: missingPhotos === 0 }"
                  :aria-hidden="missingPhotos === 0 || undefined"
                >
                  {{
                    count(
                      missingPhotos || listedMissingPhotos,
                      "saved photo reference has",
                      "saved photo references have",
                    )
                  }}
                  no stored photo; the export keeps them as text.
                </p>
                <p class="text-muted-foreground">
                  The export can contain private photos; anyone who has it can see them.
                </p>
                <p v-if="chosenScripts.length === 0">Tick at least one Tease to export.</p>
                <p v-else-if="state === 'failed'" role="alert" class="text-destructive">
                  {{ problem ?? PREPARE_FAILED }}
                </p>
              </div>
              <template v-else-if="kind === 'session'">
                <p class="text-muted-foreground">
                  The export contains the session's messages and answers and can contain private
                  photos. Anyone who has it can see them.
                </p>
                <Alert v-if="state === 'failed'" variant="destructive" data-export-session-problem>
                  <AlertDescription>{{
                    problem ?? "Could not prepare the export of this session."
                  }}</AlertDescription>
                </Alert>
              </template>
            </div>
          </div>
          <TabsList class="h-auto w-full shrink-0">
            <TabsTrigger value="file" class="min-h-11 scroll-my-4" data-export-tab="file"
              >File</TabsTrigger
            >
            <TabsTrigger value="text" class="min-h-11 scroll-my-4" data-export-tab="text"
              >Text</TabsTrigger
            >
          </TabsList>
          <!-- Both panels stay mounted in one cell, the inactive one hidden and inert, so that switching moves nothing.
               Where the screen is short, the cell takes File's height alone, so File has no blank tail, and Text runs
               on below it into the dialog's scroll; hidden, Text keeps none of that scroll (88496 on #5800). -->
          <div class="relative grid shrink-0">
            <TabsContent
              value="file"
              force-mount
              class="scroll-my-4 [grid-area:1/1] data-[state=inactive]:invisible"
              :inert="tab !== 'file'"
            >
              <div class="grid gap-3 text-sm">
                <p v-if="kind === 'session'">
                  Open this Tease in the other browser, import this file, then press Continue.
                </p>
                <p v-else>Import it in the other browser.</p>
                <!-- While held, the actions look disabled but keep focus, as `aria-disabled` says. -->
                <DialogActions :class="{ 'opacity-50': handing || stale || prepared === null }">
                  <Button
                    class="min-h-11 scroll-my-4"
                    :aria-disabled="handing || stale || prepared === null || undefined"
                    data-export-download
                    @click="download"
                  >
                    <Download />
                    Download file
                  </Button>
                </DialogActions>
                <p class="min-h-5 text-muted-foreground">
                  <template v-if="prepared">
                    <span class="break-all" data-export-file-name>{{ prepared.fileName }}</span> ·
                    <span class="whitespace-nowrap">{{ formatSize(prepared.file.size) }}</span>
                  </template>
                </p>
              </div>
            </TabsContent>
            <!-- Its own room below Text, inside the dialog's scroll, keeps the panel's focus ring whole. -->
            <div
              class="[grid-area:1/1] [@media(max-height:760px)]:absolute [@media(max-height:760px)]:inset-x-0 [@media(max-height:760px)]:top-0 [@media(max-height:760px)]:pb-6"
              :class="{
                'invisible [@media(max-height:760px)]:h-0 [@media(max-height:760px)]:overflow-hidden':
                  tab !== 'text',
              }"
            >
              <TabsContent
                value="text"
                force-mount
                class="scroll-my-4 data-[state=inactive]:invisible"
                :inert="tab !== 'text'"
              >
                <div class="grid gap-3 text-sm">
                  <p v-if="kind === 'session'">
                    Open this Tease in the other browser, paste this text into Import, then press
                    Continue. With many photos, a file is easier to move.
                  </p>
                  <p v-else>
                    Copy this text and paste it into Import in the other browser. With many photos,
                    a file is easier to move.
                  </p>
                  <Textarea
                    ref="textArea"
                    :model-value="text ?? ''"
                    readonly
                    rows="4"
                    :aria-label="
                      kind === 'session'
                        ? 'Exported session as text'
                        : 'Exported saved data as text'
                    "
                    class="max-h-32 break-all [@media(max-height:760px)]:max-h-24"
                    :class="{ invisible: text === null }"
                    data-export-text
                    @focus="selectText"
                    @copy="guardCopy"
                    @cut="guardGesture"
                    @dragstart="guardGesture"
                  />
                  <DialogActions :class="{ 'opacity-50': handing || stale || text === null }">
                    <Button
                      variant="outline"
                      class="min-h-11 scroll-my-4"
                      :aria-disabled="handing || stale || text === null || undefined"
                      @click="selectText"
                      >Select text</Button
                    >
                    <Button
                      ref="copyButton"
                      class="min-h-11 scroll-my-4"
                      :aria-disabled="handing || stale || text === null || undefined"
                      data-export-copy
                      @click="copyText()"
                      >Copy</Button
                    >
                  </DialogActions>
                  <p ref="copyStatusLine" role="status" class="min-h-10" data-export-copy-status>
                    {{
                      textFailed
                        ? kind === "session"
                          ? "Could not prepare the export of this session."
                          : PREPARE_FAILED
                        : copyStatus === "copied"
                          ? "Copied."
                          : copyStatus === "failed" && handOver === undefined
                            ? "Copying is not available here. The text is selected, so copy it with the browser."
                            : copyStatus === "failed"
                              ? "Copying is not available here. Download the file instead."
                              : ""
                    }}
                  </p>
                </div>
              </TabsContent>
            </div>
          </div>
        </div>
      </Tabs>
    </DialogContent>
  </Dialog>
</template>
