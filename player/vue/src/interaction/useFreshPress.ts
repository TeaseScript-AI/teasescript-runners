import { useEventListener } from "@vueuse/core";
import { watch } from "vue";

/** A pointer's press, from its down until its click or a cancel ends it. */
interface Press {
  readonly down: PointerEvent;
  readonly button: HTMLButtonElement | null;
  /** Where each button of the controls stood at the down. */
  readonly places: ReadonlyMap<HTMLButtonElement, DOMRect>;
  /** Whether the pointer was still at the button's place when it was released. */
  readonly stayed: (up: MouseEvent) => boolean;
  /** The release: a click tells its place in whole pixels only. */
  up: PointerEvent | null;
}

const isIn = ({ left, right, top, bottom }: DOMRect, { clientX, clientY }: MouseEvent) =>
  clientX >= left && clientX <= right && clientY >= top && clientY <= bottom;

const isSame = (one: DOMRect | undefined, { x, y, width, height }: DOMRect) =>
  one?.x === x && one.y === y && one.width === width && one.height === height;

/**
 * How long after a release its click can still come: over eight times the longest late click recorded on the Pixel
 * (308 ms); this guard's choice, not a browser's bound.
 */
export const LATE_CLICK_MS = 2500;

/**
 * A press answers the button in `controls` it began on and no other, wherever that button has moved when the browser
 * places the click, unless the pointer left the place it had (#8027). One that began before the first frame that shows
 * them for the interaction of `presentedAt` answers nothing: nobody means a button they cannot see yet (#7702). A tap
 * beside every button answers one only where the browser itself gives it to a button that kept its place.
 */
export function useFreshPress(controls: () => Element | null, presentedAt: () => number) {
  // Each pointer's press: a finger held while the mouse clicks keeps its own. One of an earlier interaction stays, being
  // older than this one's controls.
  const presses = new Map<number, Press>();
  // The last press of any pointer, for a click that names a pointer without one: WebKit's tap clicks with its mouse.
  let last: Press | null = null;
  // When a frame's callback first found the controls showing, null until then: their entrance starts transparent.
  let shownAt: number | null = null;
  const noteShown = (presented: number) => {
    requestAnimationFrame(() => {
      if (presentedAt() !== presented) return;
      const button = controls()?.querySelector("button");
      if (button && !button.checkVisibility({ opacityProperty: true })) noteShown(presented);
      else shownAt = performance.now();
    });
  };
  watch(
    presentedAt,
    (presented) => {
      shownAt = null;
      noteShown(presented);
    },
    { flush: "post", immediate: true },
  );
  const buttonAt = (target: EventTarget | null) => {
    const button = target instanceof Element ? target.closest("button") : null;
    return button && controls()?.contains(button) ? button : null;
  };
  useEventListener(
    document,
    "pointerdown",
    (event: PointerEvent) => {
      const button = buttonAt(event.target);
      const buttons = controls()?.querySelectorAll("button") ?? [];
      const places = new Map(Array.from(buttons, (one) => [one, one.getBoundingClientRect()]));
      const place = button ? places.get(button) : undefined;
      const { clientX: x, clientY: y } = event;
      const stayed = (up: MouseEvent) =>
        (up.clientX === x && up.clientY === y) || (place !== undefined && isIn(place, up));
      // A mouse clicks at its release or not at all; without this, WebKit's next tap would end that press. A touch gets
      // no click where another finger was down too.
      for (const [id, { up }] of presses)
        if (up?.pointerType === "mouse" || (up && event.timeStamp - up.timeStamp > LATE_CLICK_MS))
          presses.delete(id);
      last = { down: event, button, places, stayed, up: null };
      presses.set(event.pointerId, last);
    },
    { capture: true },
  );
  useEventListener(
    document,
    "pointerup",
    (event: PointerEvent) => {
      const press = presses.get(event.pointerId);
      if (press) press.up = event;
    },
    { capture: true },
  );
  useEventListener(
    document,
    "pointercancel",
    (event: PointerEvent) => {
      if (presses.get(event.pointerId) === last) last = null;
      presses.delete(event.pointerId);
    },
    { capture: true },
  );
  useEventListener(
    document,
    "click",
    (event: MouseEvent) => {
      // A key's click, like the one `click()` makes, names pointer -1.
      if (!(event instanceof PointerEvent) || event.pointerId === -1) return;
      const began = presses.get(event.pointerId) ?? last;
      last = null;
      if (began === null) return;
      presses.delete(began.down.pointerId);
      const button = buttonAt(event.target);
      const showed = shownAt !== null && began.down.timeStamp >= shownAt;
      const own = showed ? buttonAt(began.button) : null;
      if (button === own) return;
      // WebKit sends a tap's click to a button some 10 px away, but its down to what lies under the finger. A button that
      // moved since may have come under it.
      const near = showed && began.button === null ? button : null;
      if (near && isSame(began.places.get(near), near.getBoundingClientRect())) return;
      const up = began.up ?? event;
      const moved = own !== null && began.stayed(up);
      if (button === null && !moved) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (moved) own.click();
    },
    { capture: true },
  );
}
