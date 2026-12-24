import { computed, inject, provide, shallowRef, watch, type InjectionKey, type Ref } from "vue";
import { useEventListener } from "@vueuse/core";
import { playerPointerModality } from "../shell/usePlayerKeyboardFocus";

/** A link of the conversation, for the choice of whose address shows. */
export interface PreviewLink {
  /** Whether it has an address to show and stands in the conversation's view. */
  readonly eligible: Readonly<Ref<boolean>>;
  /** Reka's state for the Playroom's tooltips: the delay before one opens. */
  readonly tooltips: {
    readonly isOpenDelayed: Readonly<Ref<boolean>>;
    readonly delayDuration: Readonly<Ref<number>>;
  };
}

type LinkPreview = ReturnType<typeof choosePreview>;
const linkPreview: InjectionKey<LinkPreview> = Symbol("link-preview");

/** Lets the conversation's links share one choice, which `useLinkPreview` gives each of them. */
export function provideLinkPreview() {
  provide(linkPreview, choosePreview());
}

export function useLinkPreview(): LinkPreview {
  const preview = inject(linkPreview);
  if (preview === undefined) throw new Error("A link stands outside the conversation.");
  return preview;
}

/** On a scaled display the browser gives a pointer that stood still up to a pixel away when the player comes back. */
const RETURN_SLACK = 2;

// Whose address shows (docs/ui/playroom-ui/READ-AND-SCROLL-THE-CONVERSATION.md, "A link's whole address") follows from
// where the pointer and the keyboard's focus are, never from the tooltip's own opening and closing: Reka closes a
// tooltip alike for a scroll and for a pointer that leaves, and can open one on a timer the player has moved on from.
function choosePreview() {
  const links = new Map<Element, PreviewLink>();
  const hover = shallowRef<{ readonly link: PreviewLink; readonly ready: boolean } | null>(null);
  const focused = shallowRef<PreviewLink | null>(null);
  const shown = computed(() => {
    if (hover.value?.ready) return hover.value.link;
    return focused.value?.eligible.value ? focused.value : null;
  });

  /** Where the mouse or a hovering pen last was: the browser sends that place again when the player comes back. */
  let pointer: { readonly x: number; readonly y: number } | null = null;
  let inPage = false;
  let under: PreviewLink | null = null;
  /** The link under the pointer whose address the player dismissed: it shows again once the pointer has left it. */
  let dismissed: PreviewLink | null = null;
  /** Whether the player last used the pointer or the wheel, not a key, whose scrolling starts no hover. */
  let pointerLeads = false;
  /** Whether the pointer may be on its way from the hovered link to its tooltip, or back: Reka's close ends the way. */
  let travelling = false;
  let delay: ReturnType<typeof setTimeout> | undefined;
  /** The link that kept the focus when the player left the page: the browser focuses it again on the way back. */
  let left: { readonly link: PreviewLink; readonly focused: boolean } | null = null;

  function endHover() {
    clearTimeout(delay);
    hover.value = null;
  }
  function startHover(link: PreviewLink) {
    endHover();
    const { isOpenDelayed, delayDuration } = link.tooltips;
    const request = { link, ready: !isOpenDelayed.value };
    hover.value = request;
    if (request.ready) return;
    delay = setTimeout(() => {
      recheck();
      if (hover.value === request) hover.value = { link, ready: true };
    }, delayDuration.value);
  }
  /** Whether the pointer is on the hovered link's tooltip, to scroll it by the wheel, or on its way there. */
  function onTooltip(hit: Element | null): boolean {
    if (hover.value?.ready !== true || !inPage) return false;
    return travelling || hit?.closest("[data-link-address]") != null;
  }
  /** Reads which link is under the pointer now. The same link keeps its hover, or its lack of one, unless `moved`. */
  function recheck(moved = false) {
    const hit = inPage && pointer !== null ? document.elementFromPoint(pointer.x, pointer.y) : null;
    const anchor = hit?.closest("a") ?? null;
    const link = (anchor !== null && links.get(anchor)) || null;
    const crossed = link !== under;
    under = link;
    if (crossed) dismissed = null;
    if (hover.value !== null && hover.value.link !== link && (link !== null || !onTooltip(hit)))
      endHover();
    if (link === null || link === dismissed || hover.value !== null) return;
    if (link.eligible.value && (moved || (crossed && pointerLeads))) startHover(link);
  }
  function dismiss() {
    endHover();
    focused.value = null;
    dismissed = under;
  }

  // A link that loses its address or leaves the view ends its hover, which its return does not bring back.
  watch(
    () => hover.value?.link.eligible.value === false,
    (lost) => {
      if (lost) endHover();
    },
  );
  // The browser also sends `pointerover`, at the old place, when the page moves under a pointer that stands still.
  useEventListener(
    document,
    ["pointermove", "pointerover"],
    ({ type, pointerType, clientX: x, clientY: y }: PointerEvent) => {
      if (pointerType === "touch") return;
      const slack = inPage ? 0 : RETURN_SLACK;
      const moved =
        pointer === null || Math.abs(pointer.x - x) > slack || Math.abs(pointer.y - y) > slack;
      pointer = { x, y };
      inPage = true;
      if (moved) pointerLeads = true;
      if (moved || type === "pointerover") travelling = moved;
      recheck(moved);
    },
    { capture: true, passive: true },
  );
  useEventListener(
    document,
    "pointerout",
    (event: PointerEvent) => {
      if (event.pointerType === "touch" || event.relatedTarget !== null) return;
      inPage = false;
      // Back at the same place, the pointer has a hover again only if it had one here.
      pointerLeads = hover.value !== null;
      recheck();
    },
    { capture: true, passive: true },
  );
  useEventListener(
    document,
    "wheel",
    ({ clientX: x, clientY: y }: WheelEvent) => {
      pointer ??= { x, y };
      inPage = true;
      pointerLeads = true;
    },
    { capture: true, passive: true },
  );
  useEventListener(document, "scroll", () => recheck(), { capture: true, passive: true });
  useEventListener(
    document,
    "pointerdown",
    (event: PointerEvent) => {
      if (event.target instanceof Element && event.target.closest("[data-link-address]")) return;
      dismiss();
      if (event.pointerType === "touch") inPage = false;
    },
    { capture: true, passive: true },
  );
  useEventListener(
    document,
    "keydown",
    (event: KeyboardEvent) => {
      pointerLeads = false;
      // The tooltip that shows hears Escape itself, in its turn among the open layers; a waiting hover has none.
      if (event.key !== "Escape" || hover.value === null || hover.value.ready) return;
      endHover();
      dismissed = under;
    },
    { capture: true },
  );

  return {
    /** The one link whose address shows, or `null`. */
    shown,
    /** Whether `link` is hovered or has the keyboard's focus, its address shown or not. */
    considers: (link: PreviewLink) => hover.value?.link === link || focused.value === link,
    add(anchor: Element, link: PreviewLink) {
      links.set(anchor, link);
    },
    remove(anchor: Element, link: PreviewLink) {
      links.delete(anchor);
      if (hover.value?.link === link) endHover();
      if (focused.value === link) focused.value = null;
      if (under === link) under = null;
    },
    focus(link: PreviewLink) {
      const back = left?.link === link ? left : null;
      left = null;
      if (back !== null) {
        if (back.focused) focused.value = link;
        return;
      }
      if (playerPointerModality()) return;
      pointerLeads = false;
      endHover();
      focused.value = link;
    },
    blur(link: PreviewLink) {
      const leaves = document.activeElement !== null && links.get(document.activeElement) === link;
      left = leaves ? { link, focused: focused.value === link } : null;
      if (focused.value === link) focused.value = null;
    },
    dismiss,
    /** Reka closes the tooltip, as when the pointer leaves the way between it and its link or the page moves. */
    closed() {
      travelling = false;
      recheck();
    },
  };
}
