// Whether an element is about to move: the driver's `settled` and the layout window (`layout-shift.mjs`) both ask before
// they take a place for where it stays.

/**
 * Whether a running animation or transition that ends can move `element`: it runs on the element or on what holds it, not
 * on a pseudo-element, and animates more than paint. A transition can hold its first frames (#7926, #8355), so a place
 * that keeps still does not show this. Self-contained, as its source runs in the page.
 */
export function willMove(element) {
  const { Document, document } = globalThis;
  // What in a keyframe moves nothing: its timing, and what only paints, of the custom properties the Playroom's colours.
  const still =
    /^(?:offset|computedOffset|easing|composite|opacity|visibility|color|\w+Color|background\w*|boxShadow|textShadow|filter|backdropFilter|fill|stroke|outline\w*|--photo-edge|--player-field)$/u;
  // Past a scenario's own `getAnimations`.
  return Document.prototype.getAnimations
    .call(document)
    .some(
      ({ playState, effect }) =>
        playState === "running" &&
        effect?.pseudoElement === null &&
        effect.target?.contains(element) &&
        effect.getComputedTiming().endTime !== Infinity &&
        effect
          .getKeyframes()
          .some((frame) => Object.keys(frame).some((property) => !still.test(property))),
    );
}
