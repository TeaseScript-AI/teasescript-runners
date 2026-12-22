import {
  computed,
  inject,
  onScopeDispose,
  provide,
  ref,
  watch,
  type ComputedRef,
  type InjectionKey,
  type Ref,
} from "vue";
import { useEventListener, useMediaQuery } from "@vueuse/core";
import { playerLastInput } from "../shell/usePlayerKeyboardFocus";

// Playroom conditions describe independent constraints, not device classes. Keep
// feature-specific fit measurements with their owner and pass them in here.
type Viewport = { width: number; height: number; left: number; top: number };
type Edges = { left: number; top: number; right: number; bottom: number };
type PlayerConditions = {
  viewport: Ref<Viewport>;
  /** How far the room goes on beyond the part a magnified page shows, or `null` at the page's own size. */
  beyond: Ref<Edges | null>;
  horizontalConstrained: ComputedRef<boolean>;
  verticalConstrained: ComputedRef<boolean>;
  touchAvailable: Ref<boolean>;
  hoverAvailable: Ref<boolean>;
  defaultFocus: () => boolean;
  keyboardRaised: Ref<boolean>;
  touchAtScreenEdge: ComputedRef<boolean>;
  edgeClearance: ComputedRef<boolean>;
};
const key: InjectionKey<PlayerConditions> = Symbol("player-conditions");

export function providePlayerConditions(requiredDockWidth: ComputedRef<number>): PlayerConditions {
  const viewport = ref<Viewport>({ width: 0, height: 0, left: 0, top: 0 });
  const beyond = ref<Edges | null>(null);
  const touchAvailable = useMediaQuery("(any-pointer: coarse)");
  const hoverAvailable = useMediaQuery("(any-hover: hover)");
  const touchFirst = useMediaQuery("(pointer: coarse) and (hover: none)");
  const keyboardRaised = ref(false);
  const reachesScreenEdge = ref(false);
  let expandedHeight = window.visualViewport?.height ?? window.innerHeight;
  let previousWidth = window.visualViewport?.width ?? window.innerWidth;

  /**
   * The room the page has while nothing magnifies it. A pinch magnifies the page as it stands, as a photo is magnified
   * (owner, 65833 on #5137): the part the browser then shows is taken back to the size it has on the whole page, and its
   * place is not followed, so only a keyboard or a resized window still changes the room. A browser's own zoom resizes
   * the page itself, and lays it out again.
   */
  function room(): Viewport & { magnified?: boolean } {
    const visual = window.visualViewport;
    // A frame that does not show has a visual viewport without a size.
    if (!visual?.width)
      return { width: window.innerWidth, height: window.innerHeight, left: 0, top: 0 };
    const { width, height, offsetLeft: left, offsetTop: top } = visual;
    // The page's own width, whatever part of it shows: no scale enters it, nor whether the page fits its screen.
    const whole = document.documentElement.getBoundingClientRect().width;
    const shown = viewport.value;
    // Heights less than a tenth of a pixel apart are one height computed at two scales: a step of a pinch changes none.
    const settled = (size: number, before: number) =>
      Math.abs(size - before) < 0.1 ? before : Math.round(size * 1000) / 1000;
    const size = { width: whole, height: settled(height * (whole / width), shown.height) };
    return whole - width < 0.1 ? { ...size, left, top } : { ...shown, ...size, magnified: true };
  }

  function update() {
    const { width, height, left, top, magnified = false } = room();
    // For the scroll areas, which then let a finger move the page (`style.css`).
    document.documentElement.toggleAttribute("data-player-magnified", magnified);
    const part = window.visualViewport;
    beyond.value =
      magnified && part
        ? {
            left: part.offsetLeft - left,
            top: part.offsetTop - top,
            right: left + width - part.offsetLeft - part.width,
            bottom: top + height - part.offsetTop - part.height,
          }
        : null;
    const editing = document.activeElement?.matches("[data-composer-input]") ?? false;
    if (!editing || Math.abs(width - previousWidth) > 1) expandedHeight = height;
    else expandedHeight = Math.max(expandedHeight, height);
    previousWidth = width;
    const shown = viewport.value;
    // A focus change mostly leaves the viewport as it was; an equal one would update its readers for nothing (#6743).
    if (
      shown.width !== width ||
      shown.height !== height ||
      shown.left !== left ||
      shown.top !== top
    )
      viewport.value = { width, height, left, top };
    // A narrow touch laptop window does not reach the display edge. The scale converts desktop-mode zoom, while 24px
    // allows browser rounding and scrollbars. Read at each update: the display can change while the viewport stays.
    const scale = window.visualViewport?.scale ?? 1;
    const visible = Math.round((window.visualViewport?.width ?? window.innerWidth) * scale);
    reachesScreenEdge.value = window.screen.width > 0 && visible >= window.screen.width - 24;
    keyboardRaised.value = editing && touchAvailable.value && expandedHeight - height > 120;
  }

  update();
  useEventListener(window, "resize", update);
  useEventListener(window.visualViewport, "resize", update);
  useEventListener(window.visualViewport, "scroll", update);
  useEventListener(document, "focusin", update);
  // After the task, not in a microtask: a field the composer replaces loses focus before its successor gets it, in a
  // later microtask of the same task, while the keyboard stays up (#2597).
  let afterFocus: ReturnType<typeof setTimeout> | undefined;
  useEventListener(document, "focusout", () => {
    clearTimeout(afterFocus);
    afterFocus = setTimeout(update);
  });
  watch([touchAvailable, touchFirst], update);
  onScopeDispose(() => {
    clearTimeout(afterFocus);
    document.documentElement.removeAttribute("data-player-magnified");
  });

  // Only the composer also depends on the keyboard being closed.
  const touchAtScreenEdge = computed(() => touchFirst.value && reachesScreenEdge.value);

  const conditions: PlayerConditions = {
    viewport,
    beyond,
    horizontalConstrained: computed(() => viewport.value.width < requiredDockWidth.value),
    // Shared compact presentation threshold for limited usable height.
    verticalConstrained: computed(() => viewport.value.height <= 700),
    touchAvailable,
    hoverAvailable,
    // Whether the Playroom moves focus into the composer by itself, which on a touch device raises the software
    // keyboard: never after a touch, always after a key. After a mouse or a pen, which raise it on a phone too, and
    // before the page's first input (a hosted room's Start is pressed in its parent), the browser's pointers decide:
    // a hovering one, and not touch first.
    defaultFocus: () => {
      const input = playerLastInput();
      if (input === "touch") return false;
      return input === "keyboard" || (hoverAvailable.value && !touchFirst.value);
    },
    keyboardRaised,
    touchAtScreenEdge,
    edgeClearance: computed(() => touchAtScreenEdge.value && !keyboardRaised.value),
  };
  provide(key, conditions);
  return conditions;
}

export function usePlayerConditions(): PlayerConditions {
  const conditions = inject(key);
  if (!conditions) throw new Error("Playroom conditions require the Playroom shell");
  return conditions;
}

/**
 * The `collision-padding` that keeps a popup `space` from the room's edges. Reka measures it from the part of the page
 * that shows, so on a magnified page the popup would follow the finger, and its far side never come into view (#7930).
 */
export function useRoomPadding(space: number): ComputedRef<number | Edges> {
  const { beyond } = usePlayerConditions();
  return computed(() => {
    if (beyond.value === null) return space;
    const { left, top, right, bottom } = beyond.value;
    return { left: space - left, top: space - top, right: space - right, bottom: space - bottom };
  });
}
