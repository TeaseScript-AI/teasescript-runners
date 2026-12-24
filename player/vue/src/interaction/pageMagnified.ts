/**
 * Whether a pinch magnifies this page: the browser shows less of it than its width. Not said in a frame, whose visual
 * viewport is its own and comes in whole pixels, so that a lost fraction would count as a pinch (#8177): its parent
 * page tells it (`PARENT_MAGNIFIED`).
 */
export function pageMagnified(): boolean {
  // The page's own width, whatever part of it shows: no scale enters it, nor whether the page fits its screen.
  const whole = document.documentElement.getBoundingClientRect().width;
  return window.parent === window && whole - (window.visualViewport?.width || whole) >= 0.1;
}
