import { readonly, ref, type Ref } from "vue";
import type { HostedStores } from "../../persistence/player-data/frame-stores.js";

/**
 * A hosted Playroom's own hold of its input (docs/DATA-AND-API.md "The parent's port"): the parent's page decides when
 * the frame takes input, and the document enforces it where the input is. It holds from its start, from each request to
 * the parent's page, until the parent's grant. While held, its body is inert
 * (no pointer, no focus, its own programmatic focus included) and keys reach nothing. The direct Playroom has none.
 */
export interface ParentInput {
  /** Whether the document holds its input. */
  readonly held: Readonly<Ref<boolean>>;
  /** Runs a request to the parent's page under the hold, from before it is sent until the parent's grant after it. */
  request<T>(work: () => Promise<T>): Promise<T>;
}

/**
 * Holds the document's input at setup and for parent requests. A grant gives it back where the parent had received
 * the request that began the hold (its `after`). With the parent's focus, it focuses the control the document's own
 * code last focused while held (as a dialog opening does), else the one focused at the hold, else Start or Continue,
 * each only where no dialog hides it. Where none exists yet, the start page focuses its control as it shows.
 */
export function parentInput(port: HostedStores["input"]): ParentInput {
  const held = ref(false);
  let from = 0;
  let returnTo: Element | null = null;
  // The control the document's code last focused while held, which the inert body kept from it.
  let wanted: HTMLElement | null = null;
  const want = (element: HTMLElement) => {
    if (held.value) wanted = element;
  };
  const focusNow = HTMLElement.prototype.focus;
  HTMLElement.prototype.focus = function (this: HTMLElement, options?: FocusOptions) {
    want(this);
    focusNow.call(this, options);
  };
  const keys = (event: KeyboardEvent) => {
    if (!held.value) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  for (const type of ["keydown", "keyup", "keypress"] as const)
    window.addEventListener(type, keys, { capture: true });
  // The control a click acts on as it begins a hold: a tap or a scripted click can leave it unfocused.
  let pressed: Element | null = null;
  window.addEventListener(
    "click",
    (event) => {
      pressed = event.target instanceof Element ? event.target.closest("button, a") : null;
      setTimeout(() => (pressed = null));
    },
    { capture: true },
  );
  function hold(after: number) {
    if (!held.value) {
      returnTo = pressed ?? document.activeElement;
      wanted = null;
    }
    held.value = true;
    from = after;
    document.body.inert = true;
  }
  hold(0);
  // A control that can take focus now: not the body, and not hidden behind a dialog.
  const usable = (element: Element | null | undefined): element is HTMLElement =>
    element instanceof HTMLElement &&
    element !== document.body &&
    element.isConnected &&
    element.closest('[aria-hidden="true"], [inert]') === null;
  port.onGrant((after, focus) => {
    if (!held.value || after < from) return;
    held.value = false;
    document.body.inert = false;
    const target = [wanted, returnTo, document.querySelector("[data-session-start]")].find(usable);
    let focused = false;
    if (focus && document.hasFocus() && target !== undefined) {
      focusNow.call(target);
      focused = document.activeElement === target;
    }
    port.granted(focused);
  });
  // The control the player last had focused here. A dialog of the parent's page over the frame, as the room's Export or
  // Import, takes focus and gives it back to the frame with nothing focused in it: the control gets it back where it
  // still can take it; else focus starts from the document, as at the room's own entry.
  let last: HTMLElement | null = null;
  window.addEventListener("focusin", (event) => {
    if (event.target instanceof HTMLElement && event.target !== document.body) last = event.target;
  });
  window.addEventListener("focus", () => {
    if (held.value || document.activeElement !== document.body || !usable(last)) return;
    if (last.matches(":disabled") || last.getClientRects().length === 0) return;
    focusNow.call(last);
  });
  return {
    held: readonly(held),
    request(work) {
      hold(port.nextRequestId());
      return work();
    },
  };
}
