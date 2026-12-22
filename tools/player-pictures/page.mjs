// What `pictures.mjs` runs inside the page or the room's frame (each function is passed to Playwright's `evaluate`, so
// it uses nothing from this module's scope, and the browser's globals through `globalThis`).

/** Tells every scroll area the pointer left, so that a hover scroll bar hides (reka: 600 ms after; Q-525). */
export function leaveScrollAreas() {
  const { document, PointerEvent } = globalThis;
  for (const area of document.querySelectorAll('[data-slot="scroll-area"]'))
    area.dispatchEvent(new PointerEvent("pointerleave"));
}

/**
 * Each shown dialog's last action row, else its lowest shown button, scrolled into view whole, so its footer shows; the
 * text of each, for the record.
 */
export function footers() {
  const { document } = globalThis;
  const shown = (element) => element.checkVisibility({ visibilityProperty: true });
  const scrolled = [];
  for (const dialog of document.querySelectorAll('[role="dialog"], [role="alertdialog"]')) {
    if (!shown(dialog)) continue;
    const rows = [...dialog.querySelectorAll("[data-dialog-actions]")].filter(shown);
    const lowest = [...dialog.querySelectorAll('button, [role="button"], a[href]')]
      .filter(shown)
      .sort((a, b) => b.getBoundingClientRect().bottom - a.getBoundingClientRect().bottom)[0];
    const footer = rows.at(-1) ?? lowest;
    if (!footer) continue;
    footer.scrollIntoView({ block: "end" });
    scrolled.push(footer.textContent.replace(/\s+/gu, " ").trim().slice(0, 60));
  }
  return scrolled;
}

/**
 * Each shown dialog and the page outside them: buttons shown, lone last words of texts shown whole; for a dialog also its
 * width past its box, covered words, texts left no width and cut native fields, those `pans` matches counting only their
 * own box where the player can scroll to all of one; the root's font size. `holding` keeps the dialog holding its match.
 * Shown: rendered, visible and not clipped away by the window or an ancestor.
 */
export function geometry({ pans = null, holding = null } = {}) {
  const { document, getComputedStyle, innerHeight, innerWidth, location, Node } = globalThis;
  // The part of the window `element`'s clipping ancestors leave in view: those up to a fixed box, which its own
  // ancestors do not clip, and short of the page's root, which the window stands for; or, `within` given, of the plane
  // only its ancestors inside `within` leave, so what scrolls out of `within`'s view counts as in view.
  const above = (element, within = null) => {
    const seen = within
      ? { left: -Infinity, top: -Infinity, right: Infinity, bottom: Infinity }
      : { left: 0, top: 0, right: innerWidth, bottom: innerHeight };
    const root = [document.body, document.documentElement];
    for (let at = element; at.parentElement && !root.includes(at.parentElement);) {
      if (getComputedStyle(at).position === "fixed") break;
      at = at.parentElement;
      if (at === within) break;
      const style = getComputedStyle(at);
      if (style.overflowX === "visible" && style.overflowY === "visible") continue;
      const edge = at.getBoundingClientRect();
      seen.left = Math.max(seen.left, edge.left);
      seen.top = Math.max(seen.top, edge.top);
      seen.right = Math.min(seen.right, edge.right);
      seen.bottom = Math.min(seen.bottom, edge.bottom);
    }
    return seen;
  };
  // The part of `element`'s box that `above` leaves in view.
  const clip = (element, within = null) => {
    const box = element.getBoundingClientRect();
    const seen = above(element, within);
    return {
      left: Math.max(box.left, seen.left),
      top: Math.max(box.top, seen.top),
      right: Math.min(box.right, seen.right),
      bottom: Math.min(box.bottom, seen.bottom),
    };
  };
  const shown = (element, within = null) => {
    if (element.closest("[inert]")) return false;
    const visible = element.checkVisibility({
      contentVisibilityAuto: true,
      opacityProperty: true,
      visibilityProperty: true,
    });
    const seen = clip(element, within);
    return visible && seen.right > seen.left && seen.bottom > seen.top;
  };
  const inside = (rect, seen) =>
    rect.left >= seen.left - 1 &&
    rect.right <= seen.right + 1 &&
    rect.top >= seen.top - 1 &&
    rect.bottom <= seen.bottom + 1;
  // Each word of an element's own text, with its first box (`rect`) and every box it breaks into (`rects`).
  const words = (element) => {
    const list = [];
    for (const node of element.childNodes) {
      if (node.nodeType !== Node.TEXT_NODE) continue;
      for (const match of node.textContent.matchAll(/\S+/gu)) {
        const range = document.createRange();
        range.setStart(node, match.index);
        range.setEnd(node, match.index + match[0].length);
        const rects = [...range.getClientRects()];
        if (rects[0])
          list.push({ word: match[0], top: Math.round(rects[0].top), rect: rects[0], rects });
      }
    }
    return list;
  };
  // The text a picture shows: rendered text, without what is hidden.
  const text = (element) => element.innerText.replace(/\s+/gu, " ").trim();
  const CONTROLS =
    'button, [role="button"], a[href], input:not([type="hidden"]), textarea, select, summary';
  const meets = (a, b) =>
    Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 &&
    Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1;
  const label = (element) =>
    (text(element) || element.getAttribute("aria-label") || element.tagName).slice(0, 30);
  const scroller = (element) => {
    for (let at = element.parentElement; at; at = at.parentElement)
      if (["auto", "scroll"].includes(getComputedStyle(at).overflowY)) return at;
    return null;
  };
  // The sticky box `element` sits in, short of `area`, if any.
  const stickyBox = (element, area) => {
    for (let at = element; at && at !== area; at = at.parentElement)
      if (getComputedStyle(at).position === "sticky") return at;
    return null;
  };
  // Each shown word that the shown part of a control other than its own covers, or that lies outside its own control
  // where that control's ancestors show it (not a deliberately truncated label), scrolled into view or not, in `scope`
  // or in a scrolling area in it with the control; not one that scrolls under a control: in a scrolling area that does
  // not hold it, or under a sticky box that does not hold it.
  const over = (scope) => {
    // The scrolling area in `scope` that holds `element`, else `scope`: what scrolls with it.
    const viewOf = (element) => {
      const area = scroller(element);
      return area && scope.contains(area) ? area : scope;
    };
    const controls = [...scope.querySelectorAll(CONTROLS)].filter((control) =>
      shown(control, viewOf(control)),
    );
    const found = [];
    for (const element of [scope, ...scope.querySelectorAll("*")]) {
      if (
        ![...element.childNodes].some(
          (node) => node.nodeType === Node.TEXT_NODE && node.textContent.trim(),
        )
      )
        continue;
      const box = element.getBoundingClientRect();
      const area = scroller(element);
      const view = viewOf(element);
      // A visually hidden text (a 1px box, as `sr-only` gives) shows nothing; one left no width is `squeezed`'s.
      if (box.width <= 1 || box.height <= 1 || !shown(element, view)) continue;
      const seen = clip(element, view);
      const own = element.closest(CONTROLS);
      const truncated = getComputedStyle(element).textOverflow === "ellipsis";
      for (const { word, rects } of words(element)) {
        const parts = rects.filter((rect) => meets(rect, seen));
        const around = own && above(own, view);
        if (
          own &&
          !truncated &&
          rects.some((rect) => meets(rect, around) && !inside(rect, own.getBoundingClientRect()))
        )
          found.push({ word, by: `outside ${label(own)}` });
        const other = controls.find((control) => {
          const bar = stickyBox(control, area);
          return (
            control !== own &&
            !control.contains(element) &&
            (!area || area.contains(control)) &&
            (!bar || bar.contains(element)) &&
            parts.some(
              (rect) =>
                meets(rect, control.getBoundingClientRect()) && meets(rect, clip(control, view)),
            )
          );
        });
        if (other) found.push({ word, by: label(other) });
      }
    }
    return found;
  };
  // The first word of each rendered text in `scope` left no width to show it in, as a flex item shrunk to nothing, once
  // for the outermost box left none; not a visually hidden one (a 1px box).
  const squeezed = (scope) => {
    const none = [];
    for (const element of [scope, ...scope.querySelectorAll("*")]) {
      const box = element.getBoundingClientRect();
      if (box.width > 1 || box.height <= 1 || element.closest("[inert]")) continue;
      if (none.some((outer) => outer.contains(element))) continue;
      if (!element.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
      if (element.innerText?.trim()) none.push(element);
    }
    return none.map((element) => element.innerText.trim().split(/\s+/u)[0]);
  };
  // Whether an ancestor of `field` in `scope` lets the player scroll sideways to all of what the window and its
  // ancestors leave hidden of it.
  const reachable = (field, scope) => {
    const box = field.getBoundingClientRect();
    const seen = clip(field, scope);
    const hidden = box.width - Math.max(0, seen.right - seen.left);
    for (let at = field.parentElement; at && at !== scope; at = at.parentElement) {
      const overflow = getComputedStyle(at).overflowX;
      if (overflow === "visible") continue;
      return ["auto", "scroll"].includes(overflow) && at.scrollWidth - at.clientWidth >= hidden - 1;
    }
    return false;
  };
  // Each rendered native field in `scope` whose own text its shown part cuts off, by its box or, unless `pans` matches it
  // and an ancestor scrolls to all of it (`reachable`), by an ancestor: a date or time field whose parts reach past it,
  // or a select whose chosen option is wider than it less the arrow's room (20px).
  const cut = (scope) => {
    const canvas = document.createElement("canvas").getContext("2d");
    const DATED = ["date", "time", "datetime-local", "month", "week"];
    return [...scope.querySelectorAll("select, input")]
      .filter(
        (field) =>
          field.checkVisibility() && (field.tagName === "SELECT" || DATED.includes(field.type)),
      )
      .flatMap((field) => {
        const style = getComputedStyle(field);
        const padding = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight);
        const seen = clip(field, scope);
        const pan = pans && field.matches(pans) && reachable(field, scope);
        const shownWidth = pan ? Infinity : seen.right - seen.left;
        const room = Math.min(field.clientWidth, shownWidth) - padding;
        let needs = field.scrollWidth - padding;
        if (field.tagName === "SELECT") {
          canvas.font = style.font;
          needs = canvas.measureText(field.selectedOptions[0]?.text ?? "").width + 20;
        }
        return needs > room + 1
          ? [
              {
                field: `${field.tagName.toLowerCase()} "${field.selectedOptions?.[0]?.text ?? field.value}"`,
                by: Math.round(needs - room),
              },
            ]
          : [];
      });
  };
  // The dialog, or the vertically scrolling area in it, whose content is widest past its box; by how much, and the
  // innermost rendered elements that reach past its content's right edge. Not a native field's own sideways scroll
  // (`data-field-pan`, scrolling), whose field `cut` measures.
  const wider = (dialog) => {
    const areas = [dialog, ...dialog.querySelectorAll("*")].filter(
      (element) =>
        (element === dialog ||
          (["auto", "scroll"].includes(getComputedStyle(element).overflowY) &&
            !(
              element.hasAttribute("data-field-pan") &&
              ["auto", "scroll"].includes(getComputedStyle(element).overflowX)
            ))) &&
        element.checkVisibility(),
    );
    const by = (element) => element.scrollWidth - element.clientWidth;
    const area = areas.reduce((widest, element) => (by(element) > by(widest) ? element : widest));
    if (by(area) <= 0) return { wider: 0, widening: [] };
    const box = area.getBoundingClientRect();
    const edge =
      box.left +
      area.clientLeft +
      area.clientWidth -
      parseFloat(getComputedStyle(area).paddingRight);
    const past = (element) =>
      element instanceof globalThis.HTMLElement &&
      element.checkVisibility() &&
      element.getBoundingClientRect().right > edge + 1;
    const widening = [...area.querySelectorAll("*")]
      .filter((element) => past(element) && ![...element.children].some(past))
      .slice(0, 3)
      .map((element) => `${element.tagName.toLowerCase()} "${label(element)}"`);
    return { wider: by(area), widening };
  };
  const describe = (scope, skip) => {
    const box = scope.getBoundingClientRect();
    const buttons = [
      ...scope.querySelectorAll(
        'button, [role="button"], a[href], input[type="button"], input[type="submit"], summary',
      ),
    ]
      .filter((button) => shown(button) && !(skip && button.closest(skip)))
      .map((button) => {
        const at = button.getBoundingClientRect();
        return {
          text: (text(button) || button.getAttribute("aria-label") || "").slice(0, 60),
          left: Math.round(at.left - box.left),
          top: Math.round(at.top - box.top),
          width: Math.round(at.width),
          height: Math.round(at.height),
          variant: button.dataset.variant ?? null,
        };
      });
    const alone = [];
    for (const element of scope.querySelectorAll("p, h1, h2, h3, li, span, label, div")) {
      if (!shown(element) || (skip && element.closest(skip))) continue;
      const list = words(element);
      const tops = [...new Set(list.map((word) => word.top))];
      if (tops.length < 2) continue;
      // Only a text the picture shows whole.
      const seen = clip(element);
      if (!list.every((word) => inside(word.rect, seen))) continue;
      const last = list.filter((word) => word.top === tops.at(-1));
      if (last.length === 1)
        alone.push({ word: last[0].word, lines: tops.length, text: text(element).slice(0, 100) });
    }
    return { width: Math.round(box.width), height: Math.round(box.height), buttons, alone };
  };
  const target =
    holding && document.querySelector(holding)?.closest('[role="dialog"], [role="alertdialog"]');
  const dialogs = [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')]
    .filter((dialog) => shown(dialog) && (!holding || dialog === target))
    .map((dialog) => ({
      title: dialog.querySelector('[data-slot="dialog-title"], h2, h3')?.textContent.trim() ?? null,
      rows: [...dialog.querySelectorAll("[data-dialog-actions]")].map((row) =>
        row.hasAttribute("data-stacked") ? "stacked" : "side by side",
      ),
      ...describe(dialog, null),
      ...wider(dialog),
      over: over(dialog),
      squeezed: squeezed(dialog),
      cut: cut(dialog),
    }));
  return {
    url: location.pathname + location.search,
    fontSize: getComputedStyle(document.documentElement).fontSize,
    dialogs,
    page: describe(document.body, '[role="dialog"], [role="alertdialog"]'),
  };
}
