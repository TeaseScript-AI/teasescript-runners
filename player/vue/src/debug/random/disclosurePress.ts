// The browser's :active and synthetic hover can outlive a touch. A fold should
// travel in its resting colour, even when the pointer is still over its origin.
function release(event: Event) {
  if (event.currentTarget instanceof HTMLElement)
    event.currentTarget.removeAttribute("data-contact");
}

export const disclosurePress = {
  pointerenter(event: PointerEvent) {
    if (event.currentTarget instanceof HTMLElement)
      event.currentTarget.toggleAttribute("data-mouse", event.pointerType === "mouse");
  },
  pointerdown(event: PointerEvent) {
    const button = event.currentTarget;
    if (!event.isPrimary || event.button !== 0 || !(button instanceof HTMLElement)) return;
    button.toggleAttribute("data-mouse", event.pointerType === "mouse");
    button.dataset.contact = event.pointerType;
  },
  pointermove(event: PointerEvent) {
    // Touch can retain implicit pointer capture outside the hit area.
    const button = event.currentTarget;
    if (!(button instanceof HTMLElement) || button.dataset.contact !== "touch") return;
    const hit = document.elementFromPoint(event.clientX, event.clientY);
    if (!button.contains(hit)) release(event);
  },
  pointerleave(event: PointerEvent) {
    if (event.currentTarget instanceof HTMLElement)
      event.currentTarget.removeAttribute("data-mouse");
    release(event);
  },
  pointerup: release,
  pointercancel: release,
  lostpointercapture: release,
  blur: release,
  keydown(event: KeyboardEvent) {
    if (event.key === " " && event.currentTarget instanceof HTMLElement)
      event.currentTarget.dataset.contact = "keyboard";
  },
  keyup(event: KeyboardEvent) {
    if (event.key === " ") release(event);
  },
};
