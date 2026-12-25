<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, shallowRef, watch } from "vue";
import DialogActions from "@/components/DialogActions.vue";
import { Upload } from "@lucide/vue";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import ScrollArea from "@/components/ui/scroll-area/ScrollArea.vue";
import Dialog from "@/components/ui/dialog/Dialog.vue";
import DialogContent from "@/components/ui/dialog/DialogContent.vue";
import DialogDescription from "@/components/ui/dialog/DialogDescription.vue";
import DialogHeader from "@/components/ui/dialog/DialogHeader.vue";
import DialogTitle from "@/components/ui/dialog/DialogTitle.vue";
import DialogTrigger from "@/components/ui/dialog/DialogTrigger.vue";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import type { SessionTransferMedium } from "../../../persistence/session-transfer.js";
import {
  ImportedPartly,
  StorageTransferError,
  type StorageBundle,
} from "../../../persistence/storage-transfer.js";
import {
  ImportCommittedUnreadable,
  type PlayerTransferRead,
  type SessionImportReview,
  type SessionTransferRead,
} from "../session/persistence/useSessionTransfer";
import type { SavedDataImportReview } from "../session/persistence/useSavedDataTransfer";
import { succession } from "../../../succession.js";
import { useDialogInView } from "./useDialogInView";

// Imports saved data or a session exported from another Playroom, as a file or pasted text. Saved data goes into the
// scope of each script in it, or of the ones the player keeps ticked; a session continues the script this Playroom shows.
// Everything is read and checked before the player confirms; only the confirmation replaces saved data, and a session
// in progress of a script among them ends: first in this Playroom, after the import commits on a hosted parent's page.
const props = defineProps<{
  /** Whether an import can begin now. */
  available: boolean;
  /** Whether a session of the shown script is in progress, which importing that script ends. */
  sessionInProgress: boolean;
  /**
   * On a hosted parent's page, from an import's replacement of the shown script until the request holds the next
   * frame's epoch, at its mount (`slow` once that takes a while): an import of that script waits to be confirmed until
   * then. A replacement that ends without a frame closes the dialog.
   */
  shownOpening?: "now" | "slow" | null;
  /** Reads a file's bytes or a pasted text: in the engine host, or on a hosted Playroom's parent page. */
  read: (
    input: { readonly bytes: Uint8Array<ArrayBuffer> } | { readonly text: string },
  ) => Promise<PlayerTransferRead>;
  review: (bundle: StorageBundle) => Promise<SavedDataImportReview>;
  commit: (review: SavedDataImportReview, chosen: ReadonlySet<string>) => Promise<void>;
  reviewSession: (transfer: SessionTransferRead) => Promise<SessionImportReview>;
  /** Lets go of a session read for an import that is not imported now. */
  discardSession: (transfer: SessionTransferRead) => void;
  commitSession: (review: SessionImportReview) => Promise<void>;
  /** Changes whenever the engine's connection is lost: a session review read in the lost host closes, unimported. */
  losses?: number;
}>();

// Opened by its button, or by the parent's page of a hosted Playroom (`parent/dialogs.ts`).
const open = defineModel<boolean>("open", { default: false });
useDialogInView(open, "[data-saved-data-import]");
const tab = ref<"file" | "text">("file");
const pasted = ref("");
const dragging = ref(false);
type Step =
  | { readonly kind: "input"; readonly problem: string | null }
  | { readonly kind: "reading" }
  | {
      readonly kind: "review";
      readonly review: SavedDataImportReview;
      readonly problem: string | null;
    }
  | { readonly kind: "importing"; readonly review: SavedDataImportReview }
  | {
      readonly kind: "sessionReview";
      readonly review: SessionImportReview;
      readonly problem: string | null;
    }
  | { readonly kind: "sessionImporting"; readonly review: SessionImportReview }
  | {
      readonly kind: "done";
      readonly session: boolean;
      readonly unreadable: string | null;
      // The sentence of an import that took some Teases and not others, in place of the sentence of a whole import.
      readonly partly?: string;
    };
const step = shallowRef<Step>({ kind: "input", problem: null });
const fileInput = ref<HTMLInputElement | null>(null);
const heading = ref<HTMLElement | null>(null);
const inputProblem = ref<HTMLElement | null>(null);
// Each reading and each confirmation is a turn: a late result after a later one, Cancel or closing is discarded.
const attempts = succession();

/**
 * Leaves the session review shown, if any: the host's copy of its session is not needed any more. An import under way
 * still needs it; `confirmSession` lets go of it once the import settles.
 */
function leaveSessionReview() {
  const current = step.value;
  if (current.kind === "sessionReview") props.discardSession(current.review.transfer);
}
// A reading or review still pending belongs to no dialog any more: it lets go of its session when it arrives.
onBeforeUnmount(() => {
  attempts.current()?.end();
  leaveSessionReview();
});

// A lost engine connection takes a session read or reviewed for an import with it: the dialog closes without importing.
watch(
  () => props.losses,
  () => {
    if (step.value.kind === "reading" || step.value.kind === "sessionReview") open.value = false;
  },
);
watch(open, () => {
  attempts.current()?.end();
  leaveSessionReview();
  step.value = { kind: "input", problem: null };
  pasted.value = "";
  dragging.value = false;
});

const reviewed = computed(() =>
  step.value.kind === "review" || step.value.kind === "importing" ? step.value.review : null,
);
const reviewedSession = computed(() =>
  step.value.kind === "sessionReview" || step.value.kind === "sessionImporting"
    ? step.value.review
    : null,
);
// The scripts to import; all of them unless the player unticks some.
const chosen = shallowRef<ReadonlySet<string>>(new Set());
// A file of one Tease, whose review needs no count of ticked ones (owner, 94397 on #5853).
const oneTease = computed(() => reviewed.value?.scripts.length === 1);
const endsSession = computed(
  () =>
    props.sessionInProgress &&
    (reviewed.value?.scripts.some((script) => script.shown && chosen.value.has(script.scope)) ??
      false),
);
// Whether a ticked script has saved data the import replaces, which the player may want to export first.
const replacesSome = computed(
  () =>
    reviewed.value?.scripts.some(
      (script) => script.currentValues > 0 && chosen.value.has(script.scope),
    ) ?? false,
);
// A confirmed import cannot be dismissed: the dialog stays until its commit settles, or the frame goes.
const committing = computed(
  () => step.value.kind === "importing" || step.value.kind === "sessionImporting",
);
// An import of the shown script is confirmed only once the request holds its next frame's epoch (`shownOpening`).
const waitsForShown = computed(
  () =>
    (props.shownOpening ?? null) !== null &&
    (reviewedSession.value !== null ||
      (reviewed.value?.scripts.some((script) => script.shown && chosen.value.has(script.scope)) ??
        false)),
);
// What a screen reader hears of the confirmed import and of the wait, from a region that is always there.
const announced = computed(() =>
  committing.value
    ? "Importing…"
    : waitsForShown.value && props.shownOpening === "slow"
      ? "Opening…"
      : "",
);
// The confirm's label, and as pressed: its width holds through "Importing…", so Cancel stays where it was.
const confirmLabel = computed(() =>
  reviewedSession.value !== null
    ? props.sessionInProgress
      ? "End and import"
      : "Import session"
    : endsSession.value
      ? "End and replace"
      : replacesSome.value
        ? "Replace saved data"
        : "Import",
);
const pressedLabel = ref("");
// The confirm and Cancel are disabled while the import commits: focus on them goes to the dialog itself, which keeps
// it, rather than to the page.
function focusDialog() {
  if (typeof document === "undefined") return;
  document.activeElement?.closest<HTMLElement>('[role="dialog"]')?.focus();
}
// "Opening…" has its room beside a review's actions from the moment the review waits, until the next review: the
// actions do not move as it shows or clears. A commit the gate began during has no cue.
const openingShown = computed(() => waitsForShown.value && props.shownOpening === "slow");
const gatedReview = computed(
  () =>
    waitsForShown.value && (step.value.kind === "review" || step.value.kind === "sessionReview"),
);
const openingRoom = ref(false);
watch(gatedReview, (gated) => void (gated && (openingRoom.value = true)));
watch([reviewed, reviewedSession], () => (openingRoom.value = gatedReview.value));
function choose(scope: string, on: boolean) {
  const next = new Set(chosen.value);
  if (on) next.add(scope);
  else next.delete(scope);
  chosen.value = next;
}

async function read(load: () => Promise<PlayerTransferRead>) {
  const reading = attempts.begin();
  leaveSessionReview();
  step.value = { kind: "reading" };
  try {
    const transfer = await load();
    if (transfer.kind === "session") {
      if (!reading.current()) return props.discardSession(transfer);
      const review = await props.reviewSession(transfer);
      if (!reading.current()) return props.discardSession(transfer);
      step.value = { kind: "sessionReview", review, problem: null };
    } else {
      if (!reading.current()) return;
      const review = await props.review(transfer.bundle);
      if (!reading.current()) return;
      chosen.value = new Set(review.scripts.map((script) => script.scope));
      step.value = { kind: "review", review, problem: null };
    }
    await nextTick();
    if (reading.current()) heading.value?.focus();
  } catch (error) {
    if (!reading.current()) return;
    step.value = {
      kind: "input",
      problem:
        error instanceof StorageTransferError
          ? error.message
          : "This file or text could not be read.",
    };
    // Beside the draft, the reason comes into view, then the action that read with it, which keeps focus: where the
    // keyboard leaves little room, the draft's field is shorter so that the three fit.
    await nextTick();
    if (!reading.current()) return;
    inputProblem.value?.scrollIntoView({ block: "nearest" });
    if (typeof document !== "undefined")
      document.activeElement?.scrollIntoView({ block: "nearest" });
  }
}
function readFile(file: File) {
  void read(async () => props.read({ bytes: new Uint8Array(await file.arrayBuffer()) }));
}
function chooseFile(event: Event) {
  const input = event.target instanceof HTMLInputElement ? event.target : null;
  const file = input?.files?.[0];
  // Choosing the same file again must read it again.
  if (input) input.value = "";
  if (file) readFile(file);
}
function drop(event: DragEvent) {
  dragging.value = false;
  const files = event.dataTransfer?.files;
  if (!files || files.length === 0) return;
  if (files.length > 1) {
    // Refusing this drop invalidates a pending read, so it cannot become the review, and releases any shown session
    // review.
    attempts.current()?.end();
    leaveSessionReview();
    step.value = { kind: "input", problem: "Drop one exported file." };
    return;
  }
  readFile(files[0]!);
}
function reviewText() {
  void read(() => props.read({ text: pasted.value }));
}
function cancelReview() {
  attempts.current()?.end();
  leaveSessionReview();
  step.value = { kind: "input", problem: null };
}
async function confirm() {
  const current = step.value;
  if (current.kind !== "review") return;
  const confirmed = attempts.begin();
  pressedLabel.value = confirmLabel.value;
  focusDialog();
  step.value = { kind: "importing", review: current.review };
  try {
    await props.commit(current.review, chosen.value);
    if (confirmed.current()) step.value = { kind: "done", session: false, unreadable: null };
  } catch (error) {
    if (!confirmed.current()) return;
    // One that took some Teases and refused others ends with its sentence and Close (owner, 88496 on #5800).
    if (error instanceof ImportedPartly) {
      step.value = { kind: "done", session: false, unreadable: null, partly: error.message };
      return;
    }
    // A script an earlier part of the confirmation imported stays imported: no longer ticked.
    chosen.value = new Set(
      [...chosen.value].filter(
        (scope) =>
          current.review.scripts.find((script) => script.scope === scope)?.imported !== true,
      ),
    );
    step.value = {
      kind: "review",
      review: current.review,
      problem:
        error instanceof StorageTransferError
          ? error.message
          : "The import failed; Teases it did not reach keep their saved data.",
    };
    // The review to confirm again, from its top, where the button that was pressed may have moved.
    await nextTick();
    if (confirmed.current()) heading.value?.focus();
  }
}

async function confirmSession() {
  const current = step.value;
  if (current.kind !== "sessionReview") return;
  const confirmed = attempts.begin();
  pressedLabel.value = confirmLabel.value;
  focusDialog();
  step.value = { kind: "sessionImporting", review: current.review };
  try {
    await props.commitSession(current.review);
    props.discardSession(current.review.transfer);
    if (confirmed.current()) step.value = { kind: "done", session: true, unreadable: null };
  } catch (error) {
    // Committed, and not to be opened now: imported, so the dialog ends as after an import, with the owner's words.
    if (error instanceof ImportCommittedUnreadable) {
      props.discardSession(current.review.transfer);
      if (confirmed.current())
        step.value = { kind: "done", session: true, unreadable: error.message };
      return;
    }
    // The dialog moved on meanwhile: nothing offers the review again. Shown again, it keeps its session for a retry.
    if (!confirmed.current()) return props.discardSession(current.review.transfer);
    step.value = {
      kind: "sessionReview",
      review: current.review,
      problem:
        error instanceof StorageTransferError ? error.message : "The import of the session failed.",
    };
  }
}

const count = (amount: number, one: string, many: string) =>
  `${amount} ${amount === 1 ? one : many}`;
/** The session's values, photos, recordings, and files, as counts. */
function sessionContents(review: SessionImportReview): string {
  const media = review.transfer.media;
  const of = (kinds: readonly SessionTransferMedium["kind"][]) =>
    media.filter((medium) => kinds.includes(medium.kind)).length;
  const recordings = of(["audio", "video"]);
  const files = of(["file"]);
  return [
    count(review.transfer.entries.length, "value", "values"),
    count(of(["image"]), "photo", "photos"),
    ...(recordings > 0 ? [count(recordings, "recording", "recordings")] : []),
    ...(files > 0 ? [count(files, "file", "files")] : []),
  ].join(" · ");
}
</script>

<template>
  <Dialog v-model:open="open">
    <DialogTrigger as-child>
      <Button
        variant="outline"
        size="sm"
        class="min-h-11"
        :disabled="!available"
        data-import-saved-data
      >
        Import…
      </Button>
    </DialogTrigger>
    <!-- A file dropped anywhere on the dialog must not open in the browser; only the drop area imports. Once done, the
         footer's Close is the one exit (86793, 87299 on #5800). -->
    <DialogContent
      class="max-h-[calc(var(--visual-height,100dvh)-2rem)] overflow-y-auto transition-none"
      data-saved-data-import
      :show-close-button="!committing && step.kind !== 'done'"
      @dragover.prevent
      @drop.prevent
      @escape-key-down="(event) => committing && event.preventDefault()"
      @interact-outside="(event) => committing && event.preventDefault()"
    >
      <DialogHeader>
        <DialogTitle>Import</DialogTitle>
        <DialogDescription v-if="step.kind === 'input' || step.kind === 'reading'">
          Brings saved data or a session from another browser or device.
        </DialogDescription>
      </DialogHeader>
      <p role="status" class="sr-only" data-import-announced>{{ announced }}</p>

      <template v-if="step.kind === 'input' || step.kind === 'reading'">
        <p v-if="step.kind === 'reading'" role="status" class="text-sm">
          Checking what was exported…
        </p>
        <Tabs v-model="tab">
          <TabsList class="h-auto w-full">
            <TabsTrigger value="file" class="min-h-11" data-import-tab="file">File</TabsTrigger>
            <TabsTrigger value="text" class="min-h-11" data-import-tab="text">Text</TabsTrigger>
          </TabsList>
          <TabsContent value="file">
            <div
              class="grid justify-items-center gap-3 rounded-lg border border-dashed p-6 text-center text-sm"
              :class="dragging ? 'border-primary bg-accent' : ''"
              data-import-drop
              @dragenter.prevent="dragging = true"
              @dragover.prevent="dragging = true"
              @dragleave="dragging = false"
              @drop.prevent="drop"
            >
              <Upload aria-hidden="true" />
              <p>Drop an exported file here, or choose it.</p>
              <Button
                class="min-h-11"
                :disabled="step.kind === 'reading'"
                data-import-choose
                data-dialog-final
                @click="fileInput?.click()"
              >
                Choose file…
              </Button>
              <input
                ref="fileInput"
                type="file"
                class="sr-only"
                tabindex="-1"
                aria-hidden="true"
                data-import-file
                @change="chooseFile"
              />
            </div>
            <div v-if="step.kind === 'input' && step.problem" ref="inputProblem" class="mt-3">
              <Alert variant="destructive" data-import-problem>
                <AlertDescription>{{ step.problem }}</AlertDescription>
              </Alert>
            </div>
          </TabsContent>
          <TabsContent value="text">
            <!-- The reason stays beside the text it is about, which it describes while it applies: the draft and its
                 reason come into view together when focus returns to it for a correction. -->
            <div class="grid gap-3 text-sm">
              <Textarea
                v-model="pasted"
                rows="6"
                aria-label="Exported saved data or session as text"
                :aria-describedby="
                  step.kind === 'input' && step.problem ? 'import-problem' : undefined
                "
                placeholder="Paste the exported text here"
                class="max-h-[clamp(5rem,calc(var(--visual-height,100dvh)-20rem),12rem)] break-all"
                data-import-text
              />
              <div
                v-if="step.kind === 'input' && step.problem"
                id="import-problem"
                ref="inputProblem"
              >
                <Alert variant="destructive" data-import-problem>
                  <AlertDescription>{{ step.problem }}</AlertDescription>
                </Alert>
              </div>
              <DialogActions>
                <Button
                  class="min-h-11 scroll-my-1"
                  :disabled="pasted.trim() === '' || step.kind === 'reading'"
                  data-import-review
                  @click="reviewText"
                >
                  Review import
                </Button>
              </DialogActions>
            </div>
          </TabsContent>
        </Tabs>
      </template>

      <section v-else-if="reviewed" class="grid gap-3 text-sm" data-import-review-step>
        <h3 ref="heading" tabindex="-1" class="font-medium outline-none">
          {{
            replacesSome
              ? oneTease
                ? "Replace the saved data for this Tease? This can't be undone."
                : "Replace the saved data of the ticked Teases? This can't be undone."
              : "Import saved data for the ticked Teases?"
          }}
        </h3>
        <p v-if="!oneTease" data-import-summary>
          {{ chosen.size }} of {{ count(reviewed.scripts.length, "Tease", "Teases") }} ticked.
          Unticked Teases keep their saved data.
        </p>
        <ScrollArea class="max-h-64 rounded-md border" label="Teases to import">
          <ul class="grid p-1">
            <li v-for="script in reviewed.scripts" :key="script.scope">
              <label
                class="flex min-h-11 items-center gap-3 rounded-md px-2 py-1"
                :data-import-script="script.scope"
              >
                <Checkbox
                  :model-value="chosen.has(script.scope)"
                  :disabled="step.kind === 'importing' || script.imported === true"
                  @update:model-value="(on) => choose(script.scope, on === true)"
                />
                <span class="min-w-0 grow">
                  <span class="block font-medium wrap-anywhere">{{
                    script.name ?? script.scope
                  }}</span>
                  <span class="block text-muted-foreground">
                    {{ count(script.values, "value", "values") }} ·
                    {{ count(script.photos, "photo", "photos") }}
                  </span>
                  <!-- Under the lines, not beside them: the title and its lines keep the row's width. -->
                  <span class="mt-1 flex flex-wrap gap-1">
                    <Badge
                      :variant="script.currentValues > 0 ? 'secondary' : 'outline'"
                      class="whitespace-normal"
                      data-import-status
                    >
                      {{ script.currentValues > 0 ? "Replaces saved data" : "New" }}
                    </Badge>
                    <Badge v-if="script.shown" variant="outline" class="whitespace-normal"
                      >This Tease</Badge
                    >
                  </span>
                </span>
              </label>
            </li>
          </ul>
        </ScrollArea>
        <p v-if="replacesSome" class="text-muted-foreground">
          To keep what is saved now, export it first.
        </p>
        <p v-if="endsSession" data-import-ends-session>
          This ends your current session. You'll start again with the imported data.
        </p>
        <Alert
          v-if="step.kind === 'review' && step.problem"
          variant="destructive"
          data-import-problem
        >
          <AlertDescription>{{ step.problem }}</AlertDescription>
        </Alert>
        <DialogActions>
          <template v-if="openingRoom" #status>
            <p
              aria-hidden="true"
              class="text-muted-foreground"
              :class="{ invisible: !openingShown }"
            >
              Opening…
            </p>
          </template>
          <Button
            variant="outline"
            class="min-h-11"
            :disabled="step.kind === 'importing'"
            @click="cancelReview"
          >
            Cancel
          </Button>
          <!-- Red where it replaces or ends something, else the accent (86793, 86963 on #5800). -->
          <Button
            :variant="replacesSome || endsSession ? 'destructive' : 'default'"
            class="min-h-11"
            :disabled="step.kind === 'importing' || chosen.size === 0 || waitsForShown"
            data-import-confirm
            @click="confirm"
          >
            <span class="grid">
              <span class="col-start-1 row-start-1" :class="{ invisible: committing }">{{
                committing ? pressedLabel : confirmLabel
              }}</span>
              <span class="col-start-1 row-start-1" :class="{ invisible: !committing }"
                >Importing…</span
              >
            </span>
          </Button>
        </DialogActions>
      </section>

      <section v-else-if="reviewedSession" class="grid gap-3 text-sm" data-import-session-review>
        <h3 ref="heading" tabindex="-1" class="font-medium outline-none">
          Import this session? This can't be undone.
        </h3>
        <p>
          <span class="block break-all font-medium">{{
            reviewedSession.name ?? reviewedSession.transfer.scope
          }}</span>
          <span class="block text-muted-foreground">{{ sessionContents(reviewedSession) }}</span>
        </p>
        <p data-import-session-replaces>
          {{
            reviewedSession.currentValues > 0
              ? "It replaces this Tease's saved data and any session kept for it in this browser."
              : "It replaces any session kept for this Tease in this browser."
          }}
        </p>
        <p
          v-if="reviewedSession.currentValues > 0 || sessionInProgress"
          class="text-muted-foreground"
        >
          To keep what is saved now, export it first.
        </p>
        <p v-if="sessionInProgress" data-import-ends-session>
          This ends your current session. You'll continue with the imported one.
        </p>
        <Alert
          v-if="step.kind === 'sessionReview' && step.problem"
          variant="destructive"
          data-import-problem
        >
          <AlertDescription>{{ step.problem }}</AlertDescription>
        </Alert>
        <DialogActions>
          <template v-if="openingRoom" #status>
            <p
              aria-hidden="true"
              class="text-muted-foreground"
              :class="{ invisible: !openingShown }"
            >
              Opening…
            </p>
          </template>
          <Button
            variant="outline"
            class="min-h-11"
            :disabled="step.kind === 'sessionImporting'"
            @click="cancelReview"
          >
            Cancel
          </Button>
          <Button
            variant="destructive"
            class="min-h-11"
            :disabled="step.kind === 'sessionImporting' || waitsForShown"
            data-import-confirm
            @click="confirmSession"
          >
            <span class="grid">
              <span class="col-start-1 row-start-1" :class="{ invisible: committing }">{{
                committing ? pressedLabel : confirmLabel
              }}</span>
              <span class="col-start-1 row-start-1" :class="{ invisible: !committing }"
                >Importing…</span
              >
            </span>
          </Button>
        </DialogActions>
      </section>

      <section v-else-if="step.kind === 'done'" class="grid gap-3 text-sm" data-import-done>
        <Alert v-if="step.unreadable" variant="destructive" data-import-problem>
          <AlertDescription>{{ step.unreadable }}</AlertDescription>
        </Alert>
        <p v-else role="status">
          {{
            step.partly ??
            (step.session
              ? "Session imported. Continue goes on where it was exported."
              : "Saved data imported. Each Tease uses it from its next Start.")
          }}
        </p>
        <DialogActions>
          <Button class="min-h-11" @click="open = false">Close</Button>
        </DialogActions>
      </section>
    </DialogContent>
  </Dialog>
</template>
