/**
 * Whether `element` is rendered (`checkVisibility` with opacity and visibility), does not skip its own contents
 * (`content-visibility: hidden`), has a box with area inside the viewport and `container`, and is what the browser
 * hit-tests first at that part's centre, itself or a descendant; sent to pages as source. It does not establish that
 * anything is painted: any other state that leaves it so passes (a zero-alpha filter, a transparent mask, among others).
 */
export function hitAtCentre(element, container = null) {
  if (!element?.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false;
  if (globalThis.getComputedStyle(element).contentVisibility === "hidden") return false;
  const box = element.getBoundingClientRect();
  const bounds = container?.getBoundingClientRect();
  const left = Math.max(box.left, bounds?.left ?? 0, 0);
  const right = Math.min(box.right, bounds?.right ?? Infinity, globalThis.innerWidth);
  const top = Math.max(box.top, bounds?.top ?? 0, 0);
  const bottom = Math.min(box.bottom, bounds?.bottom ?? Infinity, globalThis.innerHeight);
  if (right - left <= 0 || bottom - top <= 0) return false;
  const [hit] = globalThis.document.elementsFromPoint((left + right) / 2, (top + bottom) / 2);
  return hit !== undefined && element.contains(hit);
}
