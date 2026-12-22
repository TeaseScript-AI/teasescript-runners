<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, useTemplateRef } from "vue";

// A dialog's action row, the button rule of docs/ui/DESIGN-AND-REVIEW-UI.md "Defaults and the control baseline": the
// buttons right-aligned side by side where they fit the row's own width, otherwise stacked at full width with the last,
// the main action, on top; never a staggered row. `status`, such as "Opening…", stands before them and takes its own
// line where it does not fit, so it never stacks them.
const row = useTemplateRef<HTMLElement>("row");
const buttons = useTemplateRef<HTMLElement>("buttons");
const stacked = ref(false);
let resizes: ResizeObserver | undefined;
let changes: MutationObserver | undefined;

/**
 * Whether the buttons, laid out on one line, need more than the row's width; read in one synchronous layout, as used
 * CSS widths, which a dialog's opening zoom does not scale and no rounding moves.
 */
function overflows(): boolean {
  const all = row.value;
  const group = buttons.value;
  if (!all || !group) return false;
  group.dataset["measuring"] = "";
  const needed = Number.parseFloat(getComputedStyle(group).width);
  delete group.dataset["measuring"];
  return needed > Number.parseFloat(getComputedStyle(all).width);
}
function decide() {
  stacked.value = overflows();
}

onMounted(() => {
  decide();
  // The buttons' box follows the row's width, a shown button and the text size; a label's own width does not move it
  // while stacked, so a changed label or button decides too.
  resizes = new ResizeObserver(decide);
  changes = new MutationObserver(decide);
  if (buttons.value) {
    resizes.observe(buttons.value);
    changes.observe(buttons.value, { childList: true, characterData: true, subtree: true });
  }
});
onBeforeUnmount(() => {
  resizes?.disconnect();
  changes?.disconnect();
});
</script>

<template>
  <div
    ref="row"
    class="dialog-actions"
    data-dialog-actions
    data-dialog-final
    :data-stacked="stacked || undefined"
  >
    <slot name="status" />
    <div ref="buttons" class="dialog-actions-buttons"><slot /></div>
  </div>
</template>

<style scoped>
.dialog-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: 0.5rem;
}
/* Wrapping, the buttons ask the dialog for no more width than the widest one: the dialog stays inside the window and
   the row learns it does not fit. The row never shows wrapped: the decision stacks it before the next paint. */
.dialog-actions-buttons {
  display: flex;
  flex-wrap: wrap;
  max-width: 100%;
  align-items: center;
  justify-content: flex-end;
  gap: 0.5rem;
}
.dialog-actions[data-stacked] > .dialog-actions-buttons {
  flex-basis: 100%;
  flex-direction: column-reverse;
  align-items: stretch;
}
/* The buttons' own width on one line, whatever the row gives them, stacked or not. */
.dialog-actions > .dialog-actions-buttons[data-measuring] {
  flex: 0 0 auto;
  flex-wrap: nowrap;
  width: max-content;
  max-width: none;
  flex-direction: row;
  align-items: center;
}
</style>
