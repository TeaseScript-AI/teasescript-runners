<script setup lang="ts">
import DialogActions from "@/components/DialogActions.vue";
import { computed, ref, useId, watch } from "vue";
import { useEventListener } from "@vueuse/core";
import { ArrowDown, ArrowUp, GripVertical } from "@lucide/vue";
import { RadioGroupItem, RadioGroupRoot } from "reka-ui";
import Sortable from "sortablejs";
import { Button, buttonVariants } from "@/components/ui/button";
import Dialog from "@/components/ui/dialog/Dialog.vue";
import DialogContent from "@/components/ui/dialog/DialogContent.vue";
import DialogDescription from "@/components/ui/dialog/DialogDescription.vue";
import DialogHeader from "@/components/ui/dialog/DialogHeader.vue";
import DialogTitle from "@/components/ui/dialog/DialogTitle.vue";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import type { RandomDrawView, RandomOutcome, RandomSite } from "../../../../../src/index.js";
import CodeBlock from "./CodeBlock.vue";
import CodeWindow from "./CodeWindow.vue";
import PathBreadcrumb from "./PathBreadcrumb.vue";
import { CONTEXT_ROWS, pathLabel, type CodeLine, type DrawCode } from "./randomDrawPresentation";
import { useRandomDrawPickerState } from "./useRandomDrawPickerState";
import { outcomeKey } from "../../../../debug/random-outcomes.js";
import type { DebugRandomNext, DebugRandomTried } from "./useDebugRandom";

// The random draw picker (DEBUGGER.md "Random draws"): the session is paused at a draw, shown in its file's code. A
// click on an outcome resumes with it, a typed value or a new order with its Use button, Least tried with the outcome
// the site has taken least, and Random with the natural outcome. Counts on the outcomes and the list of earlier
// outcomes show what the site took before. Next time sets what the draw's site does when it draws again. Only those
// close it: the session waits. It is not modal: the Playroom keeps the controls `useRandomDrawGuard` allows usable
// meanwhile.
const props = defineProps<{
  draw: RandomDrawView;
  /** The draw's identity (`useDebugRandom`'s `drawKey`): the picker's state of one draw starts anew when it changes. */
  drawKey: string;
  /** The draw's site in the plan, or `null` when the plan does not list it. */
  site: RandomSite | null;
  /**
   * The code of the draw's file with the draw marked; `"waiting"` until the file is known to have its source, the picker
   * closed meanwhile; `"asking"` until the code comes; or `null` without its source.
   */
  code: DrawCode | "waiting" | "asking" | null;
  /** The site's earlier outcomes as code, numbered as `tried` gives them. */
  history: readonly CodeLine[];
  /** The package's name, the path's first part, or `null`. */
  root: string | null;
  /** What the site took before; see `DebugRandomTried`. */
  tried: DebugRandomTried;
  /**
   * Whether what the site took before is in, its earlier outcomes as code included: the picker opens only then, so that
   * its counts and earlier outcomes move nothing when they come.
   */
  known: boolean;
}>();
const next = defineModel<DebugRandomNext>("next", { required: true });
const emit = defineEmits<{ resolve: [outcome: RandomOutcome | "natural"]; untried: [] }>();

// Once open, the picker stays open for its draw: a read of what the site took again, as a newer revision brings, closes
// nothing.
const opens = ref(props.known);
watch(
  () => props.known,
  (known) => {
    if (known) opens.value = true;
  },
);

// The site's earlier outcomes, numbered from its first draw, the newest at the bottom, in view when it opens: up to four
// rows, set when they arrive, before the picker opens.
const history = computed(() => props.history);
const shownRows = (count: number) => Math.min(4, Math.max(1, count));
const historyRows = ref(shownRows(props.history.length));
watch(
  () => props.history.length,
  (count, before) => {
    if (before === 0) historyRows.value = shownRows(count);
  },
);

// The typed value and the shuffle's order, which start anew for each draw (`drawKey`).
const { choices, typed, order, move } = useRandomDrawPickerState(props);
// Each outcome is an outline Button as a plain element: thousands of components take seconds to mount and update.
const outcomeClass = cn(
  buttonVariants({ variant: "outline" }),
  "h-auto min-h-11 min-w-11 max-w-full whitespace-normal wrap-anywhere text-start",
);
const code = computed(() => (props.site === null ? null : props.code));
// The draw's path, folders and file, which describes the dialog and names its code, whether its reveal is folded or not.
const location = computed(() => pathLabel(props.root, props.site?.path ?? props.draw.site));
// While the code is asked for, its block keeps its room, so that the code's coming moves nothing unless its lines wrap.
const drawCode = computed(() => (typeof code.value === "string" ? null : code.value));
// The whole file, showing the draw's line in the middle of 7 lines.
const sourceRows = ref(CONTEXT_ROWS);
const sourceFocus = computed(() => ({ line: props.site?.line ?? 1 }));
const source = ref<HTMLElement>();
const scrollView = () => source.value?.closest<HTMLElement>("[data-reka-scroll-area-viewport]");
// The code's header row casts a shade on what scrolls under it.
function signalMoreCode() {
  const view = scrollView();
  if (view) source.value?.toggleAttribute("data-more-above", view.scrollTop > 1);
}
useEventListener(scrollView, "scroll", signalMoreCode);

const typedNumber = computed(() =>
  choices.value.kind !== "number" || typed.value.trim() === "" ? null : Number(typed.value),
);
// Why the draw does not take the typed number, in the engine's words.
const typedRefusal = computed(() => {
  const current = choices.value;
  return current.kind === "number" && typedNumber.value !== null
    ? current.refusal(typedNumber.value)
    : null;
});
const typedValue = computed(() => (typedRefusal.value === null ? typedNumber.value : null));
// The hint's place keeps the room of the longer of the hint and the refusal, so that a refusal moves nothing below it
// (#5613). A field's draw refuses every value with one text (`checkedOutcome`), the one a number it never takes gets.
const hintRoom = computed(() => {
  const current = choices.value;
  return current.kind === "number" ? [current.hint, current.refusal(Number.NaN) ?? ""] : [];
});
const list = ref<HTMLElement | null>(null);
watch(
  list,
  (element, _, onCleanup) => {
    if (element === null) return;
    let originalNextSibling: ChildNode | null = null;
    const sortable = new Sortable(element, {
      // The tool panels' drag: a copy on the page follows the pointer, outside the dialog, so it never makes it scroll,
      // and the other items make room.
      handle: "[data-random-order-handle]",
      direction: "vertical",
      animation: 150,
      forceFallback: true,
      fallbackOnBody: true,
      fallbackTolerance: 5,
      ghostClass: "reorder-drag-placeholder",
      fallbackClass: "reorder-dragging",
      onStart(event) {
        originalNextSibling = event.item.nextSibling;
      },
      onEnd(event) {
        // Undo Sortable's DOM move before Vue applies the authoritative keyed-list update.
        element.insertBefore(event.item, originalNextSibling);
        if (event.oldIndex === undefined || event.newIndex === undefined) return;
        const moved = [...order.value];
        const [item] = moved.splice(event.oldIndex, 1);
        if (item === undefined) return;
        moved.splice(event.newIndex, 0, item);
        order.value = moved;
      },
    });
    onCleanup(() => sortable.destroy());
  },
  { flush: "post" },
);

function use() {
  const current = choices.value;
  if (current.kind === "order") emit("resolve", { kind: "order", order: [...order.value] });
  else if (current.kind === "number" && typedValue.value !== null)
    emit("resolve", { kind: "number", value: typedValue.value });
}

const nextOptions: readonly { readonly value: DebugRandomNext; readonly label: string }[] = [
  { value: "ask", label: "Ask" },
  { value: "random", label: "Random" },
  { value: "untried", label: "Prefer untried" },
];
const fieldId = useId();
const hintId = useId();
const nextId = useId();
// The natural outcome is the safe default: focus starts on Random, so Enter never picks an outcome by accident.
const randomButton = ref<InstanceType<typeof Button> | null>(null);
function focusRandom(event: Event) {
  event.preventDefault();
  // EVIDENCE: invariant: `Button` without `as-child` renders one root `<button>`, which Vue exposes as `$el`.
  (randomButton.value?.$el as HTMLElement | undefined)?.focus();
}
</script>

<template>
  <!-- It opens once the draw's file is known to have its source or not, so the choices stand where they stay. -->
  <Dialog :open="code !== 'waiting' && opens" :modal="false">
    <DialogContent
      class="top-[10dvh] max-h-[calc(90dvh-1rem)] translate-y-0 flex flex-col gap-0 p-0"
      :show-close-button="false"
      data-random-draw-picker
      :data-random-draw-kind="draw.kind"
      :data-random-draw-site="draw.site"
      @interact-outside.prevent
      @escape-key-down.prevent
      @open-auto-focus="focusRandom"
    >
      <DialogHeader class="relative z-10 min-w-0 shrink-0 p-4">
        <DialogTitle>Random draw</DialogTitle>
        <DialogDescription class="sr-only">{{ location }}</DialogDescription>
        <!-- The draw's file shows once: in the code block's header row, or here where there is no code. -->
        <PathBreadcrumb
          v-if="!code"
          :path="site?.path ?? draw.site"
          :root="root"
          class="relative min-h-11"
          data-random-draw-location
        />
      </DialogHeader>
      <CodeWindow class="draw-body" label="Random draw">
        <div v-if="code" ref="source" class="grid min-w-0 gap-1" data-random-draw-source>
          <CodeBlock
            v-model:rows="sourceRows"
            :room="CONTEXT_ROWS"
            :lines="drawCode?.lines ?? []"
            :label="location"
            :focus="sourceFocus"
            :highlight="site?.line ?? null"
          >
            <template #heading>
              <PathBreadcrumb
                :path="site?.path ?? draw.site"
                :root="root"
                data-random-draw-location
              />
            </template>
          </CodeBlock>
        </div>

        <div
          v-if="choices.kind === 'buttons'"
          role="group"
          aria-label="Outcomes"
          class="flex flex-wrap gap-2 overflow-y-auto"
          data-random-draw-outcomes
        >
          <button
            v-for="(choice, index) in choices.outcomes"
            :key="index"
            data-slot="button"
            data-button
            data-variant="outline"
            :class="outcomeClass"
            data-random-draw-outcome
            @click="emit('resolve', choice.outcome)"
          >
            {{ choice.label }}
            <template v-if="tried.counts.get(outcomeKey(choice.outcome))">
              <span class="text-xs text-muted-foreground tabular-nums" aria-hidden="true"
                >×{{ tried.counts.get(outcomeKey(choice.outcome)) }}</span
              >
              <span class="sr-only"
                >, {{ tried.counts.get(outcomeKey(choice.outcome)) }}
                {{ tried.counts.get(outcomeKey(choice.outcome)) === 1 ? "time" : "times" }}
                before</span
              >
            </template>
          </button>
        </div>
        <form
          v-else-if="choices.kind === 'number'"
          class="grid gap-2 text-sm wrap-anywhere"
          novalidate
          @submit.prevent="use"
        >
          <label :for="fieldId">Outcome</label>
          <Input
            :id="fieldId"
            v-model="typed"
            :inputmode="choices.integer ? 'numeric' : 'decimal'"
            autocomplete="off"
            :aria-invalid="typedRefusal !== null"
            :aria-describedby="hintId"
            data-random-draw-value
          />
          <div class="grid">
            <p
              :id="hintId"
              class="col-start-1 row-start-1"
              :class="typedRefusal === null ? 'text-muted-foreground' : 'text-destructive'"
              aria-live="polite"
              data-random-draw-hint
            >
              {{ typedRefusal ?? choices.hint }}
            </p>
            <p
              v-for="(text, index) in hintRoom"
              :key="index"
              class="invisible col-start-1 row-start-1"
              aria-hidden="true"
            >
              {{ text }}
            </p>
          </div>
        </form>
        <ol
          v-else
          ref="list"
          aria-label="Order"
          class="grid grid-cols-[minmax(0,1fr)] gap-1 text-sm"
          data-random-draw-order
        >
          <!-- One column no wider than the list, and the handle and arrows in px, so that at a larger text size an
               item's words, a long one too, wrap beside them rather than push the arrows out of the window (#7268). -->
          <li
            v-for="(item, position) in order"
            :key="item"
            class="flex min-h-11 items-center gap-1 rounded-md border bg-background ps-1"
            data-random-draw-item
          >
            <span
              class="grid size-[32px] shrink-0 cursor-grab place-items-center text-muted-foreground"
              aria-hidden="true"
              data-random-order-handle
              ><GripVertical class="size-4"
            /></span>
            <span class="min-w-0 flex-1 break-words">{{ choices.items[item] }}</span>
            <Button
              variant="ghost"
              size="icon"
              class="size-[44px]"
              :class="{ invisible: position === 0 }"
              aria-label="Move up"
              @click="move(position, -1)"
            >
              <ArrowUp />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              class="size-[44px]"
              :class="{ invisible: position === order.length - 1 }"
              aria-label="Move down"
              @click="move(position, 1)"
            >
              <ArrowDown />
            </Button>
          </li>
        </ol>

        <div v-if="history.length" class="grid min-w-0" data-random-draw-history>
          <CodeBlock
            v-model:rows="historyRows"
            :lines="history"
            label="Earlier outcomes"
            :focus="null"
            :highlight="null"
          >
            <template #heading><span>Earlier outcomes</span></template>
          </CodeBlock>
        </div>

        <div class="flex flex-wrap items-center justify-between gap-2 text-sm">
          <span :id="nextId">Next time</span>
          <RadioGroupRoot
            v-model="next"
            orientation="horizontal"
            :aria-labelledby="nextId"
            class="inline-flex min-h-11 flex-wrap items-center rounded-lg bg-muted p-0.75 text-muted-foreground"
            data-random-draw-next
          >
            <RadioGroupItem
              v-for="option in nextOptions"
              :key="option.value"
              :value="option.value"
              class="inline-flex h-full min-h-10 grow items-center justify-center rounded-md border border-transparent px-2 text-sm font-medium whitespace-nowrap text-foreground outline-none focus-visible:ring-3 focus-visible:ring-ring/50 data-[state=checked]:bg-background data-[state=checked]:shadow-sm dark:text-muted-foreground dark:data-[state=checked]:border-input dark:data-[state=checked]:bg-input/30 dark:data-[state=checked]:text-foreground"
              :data-random-draw-next-option="option.value"
            >
              {{ option.label }}
            </RadioGroupItem>
          </RadioGroupRoot>
        </div>

        <DialogActions>
          <Button
            v-if="choices.kind !== 'buttons'"
            variant="outline"
            class="min-h-11"
            :disabled="choices.kind === 'number' && typedValue === null"
            data-random-draw-use
            @click="use"
          >
            {{ choices.kind === "order" ? "Use this order" : "Use this value" }}
          </Button>
          <Button
            variant="outline"
            class="min-h-11"
            data-random-draw-untried
            @click="emit('untried')"
          >
            Least tried
          </Button>
          <Button
            ref="randomButton"
            class="min-h-11"
            data-random-draw-natural
            @click="emit('resolve', 'natural')"
          >
            Random
          </Button>
        </DialogActions>
      </CodeWindow>
    </DialogContent>
  </Dialog>
</template>

<style scoped>
.draw-body {
  overflow-anchor: none;
  border-start-start-radius: 0;
  border-start-end-radius: 0;
}
.draw-body :deep([data-reka-scroll-area-viewport] > div) {
  padding-top: 0;
}
/* The header can stick after resizing the excerpt as well as in the whole file. */
[data-random-draw-source] :deep([data-code-block-frame]) {
  border-top-color: transparent;
  border-radius: 0 0 var(--code-radius) var(--code-radius);
}
[data-random-draw-source] :deep([data-code-block-header]) {
  top: 1px;
}
[data-random-draw-source] :deep([data-code-block-header]::before) {
  content: "";
  position: absolute;
  z-index: -1;
  inset: -1px -1px 0;
  border: 1px solid var(--theme-border-subtle);
  border-bottom: 0;
  border-radius: var(--code-radius) var(--code-radius) 0 0;
  /* Paint the fill with the rim so fractional scaling cannot expose scrolling text. */
  background: var(--theme-surface-raised);
  box-shadow: 0 -8px var(--theme-surface-floating);
  pointer-events: none;
}
[data-more-above] :deep([data-code-block-header]::after) {
  content: "";
  position: absolute;
  inset: 100% 0 auto;
  height: 13px;
  background: linear-gradient(var(--theme-surface-floating), transparent);
  pointer-events: none;
  z-index: -1;
}
</style>
