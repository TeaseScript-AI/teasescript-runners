import { computed, onBeforeUnmount, onMounted, ref, type Ref } from "vue";

/**
 * A press of Technical details with any part of their toggle in view moves nothing at or above it on a centred page
 * (#6992): the page holds its content's top and keeps room for its scroll position, which scrolling up gives back. A
 * resize takes the move: closed, the page is centred again; open, it holds the closed content's centred top. A close
 * with the toggle wholly out of view centres the page again.
 */
export function useKeptTop(page: Ref<HTMLElement | null>) {
  const top = ref<number | null>(null);
  const room = ref(0);
  let open = false;
  /** The page's own top padding, which the held top replaces. */
  let padding = 0;
  let viewport: HTMLElement | null = null;
  let size = "";
  const pixels = (value: string) => Number.parseFloat(value) || 0;

  /** The block-axis extent of the page's content: its first child's top and its last child's bottom, margins included. */
  function extent(element: HTMLElement) {
    const first = element.firstElementChild;
    const last = element.lastElementChild;
    if (!first || !last) return null;
    const pageTop = element.getBoundingClientRect().top;
    return {
      top: first.getBoundingClientRect().top - pageTop - pixels(getComputedStyle(first).marginTop),
      bottom:
        last.getBoundingClientRect().bottom - pageTop + pixels(getComputedStyle(last).marginBottom),
    };
  }

  function keep(opening: boolean) {
    const element = page.value;
    const box = element && extent(element);
    if (!element || !box || !viewport) return;
    open = opening;
    const toggle = element
      .querySelector("[data-problem-technical-toggle]")
      ?.getBoundingClientRect();
    const view = viewport.getBoundingClientRect();
    if (!opening && toggle && (toggle.bottom <= view.top || toggle.top >= view.bottom)) {
      top.value = null;
      room.value = 0;
      return;
    }
    if (top.value === null) padding = pixels(getComputedStyle(element).paddingTop);
    top.value = box.top;
    room.value = viewport.scrollTop;
  }

  /** The top at which the content without its open details would be centred, as the page's own style centres it. */
  function closedTop(element: HTMLElement, height: number) {
    const box = extent(element);
    const details = element.querySelector('[data-slot="collapsible-content"]');
    if (!box || !details?.parentElement) return top.value;
    const closed =
      box.bottom -
      box.top -
      details.getBoundingClientRect().height -
      pixels(getComputedStyle(details.parentElement).rowGap);
    const space = height - padding - pixels(getComputedStyle(element).paddingBottom);
    return padding + Math.max(0, (space - closed) / 2);
  }

  function resized() {
    if (!viewport) return;
    const next = `${viewport.clientWidth}x${viewport.clientHeight}`;
    if (next === size) return;
    size = next;
    if (top.value === null || !page.value) return;
    if (open) top.value = closedTop(page.value, viewport.clientHeight);
    else {
      top.value = null;
      room.value = 0;
    }
  }

  function scrolled() {
    if (viewport && room.value > viewport.scrollTop) room.value = viewport.scrollTop;
  }

  let observer: ResizeObserver | null = null;
  onMounted(() => {
    viewport = page.value?.closest<HTMLElement>("[data-reka-scroll-area-viewport]") ?? null;
    if (!viewport) return;
    size = `${viewport.clientWidth}x${viewport.clientHeight}`;
    observer = new ResizeObserver(resized);
    observer.observe(viewport);
    viewport.addEventListener("scroll", scrolled, { passive: true });
  });
  onBeforeUnmount(() => {
    observer?.disconnect();
    viewport?.removeEventListener("scroll", scrolled);
  });

  const style = computed(() =>
    top.value === null
      ? undefined
      : {
          alignContent: "start",
          alignItems: "start",
          paddingTop: `${top.value}px`,
          minHeight: `calc(100cqh + ${room.value}px)`,
        },
  );
  return { keep, style };
}
