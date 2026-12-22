import {
  computed,
  inject,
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
type PlayerConditions = {
  viewport: Ref<Viewport>;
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
  const viewport = ref<Viewport>({
    width: window.innerWidth,
    height: window.innerHeight,
    left: 0,
    top: 0,
  });
  const touchAvailable = useMediaQuery("(any-pointer: coarse)");
  const hoverAvailable = useMediaQuery("(any-hover: hover)");
  const touchFirst = useMediaQuery("(pointer: coarse) and (hover: none)");
  const keyboardRaised = ref(false);
  const reachesScreenEdge = ref(false);
  let expandedHeight = window.visualViewport?.height ?? window.innerHeight;
  let previousWidth = window.visualViewport?.width ?? window.innerWidth;
  let previousScale = window.visualViewport?.scale ?? 1;

  function update() {
    const visual = window.visualViewport;
    const width = visual?.width ?? window.innerWidth;
    const height = visual?.height ?? window.innerHeight;
    const scale = visual?.scale ?? 1;
    const editing = document.activeElement?.matches("[data-composer-input]") ?? false;
    if (!editing || Math.abs(width - previousWidth) > 1 || Math.abs(scale - previousScale) > 0.01)
      expandedHeight = height;
    else expandedHeight = Math.max(expandedHeight, height);
    previousWidth = width;
    previousScale = scale;
    const left = visual?.offsetLeft ?? 0;
    const top = visual?.offsetTop ?? 0;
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
    reachesScreenEdge.value = window.screen.width > 0 && width * scale >= window.screen.width - 24;
    keyboardRaised.value = editing && touchAvailable.value && expandedHeight - height > 120;
  }

  update();
  useEventListener(window, "resize", update);
  useEventListener(window.visualViewport, "resize", update);
  useEventListener(window.visualViewport, "scroll", update);
  useEventListener(document, "focusin", update);
  // After the task, not in a microtask: a field the composer replaces loses focus before its successor gets it, in a
  // later microtask of the same task, while the keyboard stays up (#2597).
  useEventListener(document, "focusout", () => setTimeout(update));
  watch([touchAvailable, touchFirst], update);

  // Only the composer also depends on the keyboard being closed.
  const touchAtScreenEdge = computed(() => touchFirst.value && reachesScreenEdge.value);

  const conditions: PlayerConditions = {
    viewport,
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
