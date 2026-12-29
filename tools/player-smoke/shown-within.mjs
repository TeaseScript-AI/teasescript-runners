/**
 * Whether `element` is shown within `container`: it is rendered and its visibility is not hidden (`checkVisibility`),
 * and its box overlaps its container's box with a positive area, across and down; without a container it is not.
 * Whether anything covers it, and its opacity, are not judged. It runs in the page, so callers send its source there
 * (`String(shownWithin)`).
 */
export function shownWithin(element, container) {
  if (!container || !element?.checkVisibility({ visibilityProperty: true })) return false;
  const box = element.getBoundingClientRect();
  const bounds = container.getBoundingClientRect();
  const across = Math.min(box.right, bounds.right) - Math.max(box.left, bounds.left);
  const down = Math.min(box.bottom, bounds.bottom) - Math.max(box.top, bounds.top);
  return across > 0 && down > 0;
}
