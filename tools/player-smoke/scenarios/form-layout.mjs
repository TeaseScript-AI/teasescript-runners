// The Playroom browser smoke's long form (`tests/fixtures/packages/form-layout`, #6991), taking the driver's `cdp`, at a
// phone's size, where its 20 toggles wrap into rows.
import {
  evaluate,
  navigate,
  physicalClick,
  pressPoint,
  setViewport,
  value,
  waitFor,
} from "../driver.mjs";
import { layoutWindow } from "../layout-shift.mjs";

const FIELDS = "[...document.querySelectorAll('[data-form-controls] [data-form-field]')]";

// The queue's fonts draw ✓ and ✗ equally wide, where the phone the defect was found on did not (#6991): the form takes ✓
// from the workers' own DejaVu Sans at twice its size, so that a toggle that does not keep its widest mark changes width.
const WIDE_CHECK = `const style = document.createElement('style');
  style.textContent = '@font-face { font-family: wide-check; unicode-range: U+2713; size-adjust: 200%; src: local("DejaVu Sans"); } [data-form-controls] { font-family: wide-check, ui-sans-serif, system-ui, sans-serif; }';
  document.head.append(style);
  return document.fonts.load('16px wide-check', '✓').then(() => {
    const probe = (mark) => { const span = document.createElement('span'); span.textContent = mark; document.querySelector('[data-form-controls]').append(span); const width = span.getBoundingClientRect().width; span.remove(); return width; };
    return [probe('✓'), probe('✗')];
  });`;

/**
 * A form of 20 toggles: the conversation alone scrolls it (no other element of its region scrolls, the composer's
 * aside), and pressing each toggle, on or off, moves or resizes none of the form's buttons (`layoutWindow`).
 */
export async function formLayoutScenario(cdp, origin) {
  try {
    await setViewport(cdp, 360, 667);
    await navigate(cdp, `${origin}/player/?package=form-layout`);
    await waitFor(cdp, "!!document.querySelector('[data-session-start]')", 15_000, "No Start");
    await physicalClick(cdp, "[data-session-start]");
    await waitFor(cdp, `${FIELDS}.length === 20`, 15_000, "No form of 20 toggles");
    const scrollers = await value(
      cdp,
      `[...document.querySelector('.conversation-region').querySelectorAll('*')]
        .filter((e) => !e.matches('[data-composer-input]') && /auto|scroll|overlay/.test(getComputedStyle(e).overflowY))
        .map((e) => e.className)`,
    );
    if (scrollers.length !== 1 || !scrollers[0].split(" ").includes("transcript-scroll"))
      throw new Error(
        `The long form's region scrolls in ${JSON.stringify(scrollers)}, not the conversation alone`,
      );
    const [check, cross] = await evaluate(cdp, WIDE_CHECK);
    if (!(check > cross + 2))
      throw new Error(
        `✓ is not drawn wider than ✗ (${check} and ${cross} px): the local DejaVu Sans did not load`,
      );
    const ids = await value(cdp, `${FIELDS}.map((field) => field.dataset.formField)`);
    const stay = [
      ...ids.map((id) => `[data-form-field="${id}"]`),
      "[data-form-actions] > :nth-child(1)",
      "[data-form-actions] > :nth-child(2)",
    ];
    for (const id of ids) {
      const field = `document.querySelector('[data-form-field="${id}"]')`;
      // The field goes to the middle of the room above the composer, which floats over the conversation's bottom, by
      // the wheel: a reader's own move, which ends the conversation's follow of the new form, where a write of
      // `scrollTop` does not, so that the follow does not move the form during the press's window.
      const { pressed, delta, x, y } = await value(
        cdp,
        `(() => {
          const scroller = document.querySelector('.transcript-scroll');
          const room = [scroller.getBoundingClientRect().top, document.querySelector('[data-composer-shell]').getBoundingClientRect().top];
          const box = ${field}.getBoundingClientRect();
          const { left, width } = scroller.getBoundingClientRect();
          return { pressed: ${field}.getAttribute('aria-pressed'), delta: Math.round(box.top + box.height / 2 - (room[0] + room[1]) / 2), x: left + width / 2, y: (room[0] + room[1]) / 2 };
        })()`,
      );
      if (delta !== 0)
        await cdp.call("Input.dispatchMouseEvent", {
          type: "mouseWheel",
          x,
          y,
          deltaX: 0,
          deltaY: delta,
        });
      await pressPoint(cdp, field, id);
      await layoutWindow(cdp, {
        name: `${id} pressed`,
        stay,
        action: () => physicalClick(cdp, `[data-form-field="${id}"]`),
        reached: {
          pressed: `${field}.getAttribute('aria-pressed') === '${pressed === "true" ? "false" : "true"}'`,
        },
      });
    }
  } finally {
    await cdp.call("Emulation.clearDeviceMetricsOverride");
  }
}
