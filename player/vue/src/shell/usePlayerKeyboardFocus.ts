import { onScopeDispose } from "vue";
import { useEventListener } from "@vueuse/core";
import { isTextEditingTarget } from "@/lib/utils";

const attribute = "data-player-keyboard-focus";
type PlayerInput = "touch" | "other pointer" | "keyboard";
let lastInput: PlayerInput | null = null;

// App owns one navigation modality for the Playroom and its body-portaled tools.
// Like React Aria's text-input policy, editing keys do not reveal focus rings:
// https://github.com/adobe/react-spectrum/blob/main/packages/react-aria/src/interactions/useFocusVisible.ts
export function usePlayerKeyboardFocus() {
  const root = document.documentElement;
  const previous = root.getAttribute(attribute);
  root.setAttribute(attribute, "true");

  useEventListener(
    document,
    "pointerdown",
    (event: PointerEvent) => {
      root.setAttribute(attribute, "false");
      lastInput = event.pointerType === "touch" ? "touch" : "other pointer";
    },
    { capture: true },
  );
  useEventListener(
    document,
    "keydown",
    (event) => {
      if (
        event.isComposing ||
        event.keyCode === 229 ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey
      )
        return;
      if (!isTextEditingTarget(event.target) || event.key === "Tab" || event.key === "Escape") {
        root.setAttribute(attribute, "true");
        lastInput = "keyboard";
      }
    },
    { capture: true },
  );

  onScopeDispose(() => {
    if (previous === null) root.removeAttribute(attribute);
    else root.setAttribute(attribute, previous);
  });
}

/** Whether the Playroom's current input modality is a pointer (mouse, touch or pen) rather than the keyboard. */
export function playerPointerModality(): boolean {
  return document.documentElement.getAttribute(attribute) === "false";
}

/** The input the player last pressed with in this document: a touch, another pointer or a key; null before the first. */
export function playerLastInput(): PlayerInput | null {
  return lastInput;
}
