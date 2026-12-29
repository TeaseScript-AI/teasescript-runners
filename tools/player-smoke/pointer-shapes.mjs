import { assertEqual, value } from "./driver.mjs";

/**
 * Every control in the document now, a label that presses its checkbox, radio or switch included, as
 * `{ name, on, cursor }`: `on` unless it or a group around it is disabled, and its computed style's pointer. A hidden
 * or covered control counts too: it hit-tests nothing. It runs in the page, so callers send its source there.
 */
export function pointerShapes() {
  const ticks = '[role="checkbox"], [role="switch"], input[type="checkbox"], input[type="radio"]';
  const controls = `a[href], button, select, summary, label, [role^="menuitem"], ${ticks}`;
  return [...globalThis.document.querySelectorAll(controls)].flatMap((element) => {
    const pressed = element.matches("label") ? element.querySelector(ticks) : element;
    if (pressed === null) return [];
    const name = element.getAttribute("aria-label") ?? element.textContent;
    return {
      name: `${element.getAttribute("role") ?? element.localName} "${name.trim().replace(/\s+/gu, " ").slice(0, 40)}"`,
      on:
        !pressed.matches(":disabled, [data-disabled]") &&
        !pressed.closest('[aria-disabled="true"]'),
      cursor: globalThis.getComputedStyle(element).cursor,
    };
  });
}

/**
 * Fails unless the page, `where`, styles a hand on exactly the enabled controls it holds now
 * (docs/ui/playroom-ui/LAYOUT-INPUT-AND-THEMES.md, "Neutral controls"), and one of them is a `kind`.
 */
export async function assertHands(cdp, where, kind) {
  const shapes = await value(cdp, `(${pointerShapes})()`);
  assertEqual(
    shapes.some(({ name, on }) => on && name.startsWith(`${kind} `)),
    true,
    `${where} shows a ${kind} to press`,
  );
  assertEqual(
    JSON.stringify(shapes.filter(({ on, cursor }) => on !== (cursor === "pointer"))),
    "[]",
    `The mouse's pointer over the controls of ${where}`,
  );
}
