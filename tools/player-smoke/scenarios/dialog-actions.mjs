// The Playroom browser smoke's dialog action row (docs/ui/DESIGN-AND-REVIEW-UI.md "Defaults and the control
// baseline"), on a Tease's export dialog: Close, Download and Copy side by side and right-aligned where they fit the
// row, and stacked at full width with Copy on top where they do not; decided again when the window narrows, when the
// player's text size changes and when a label changes. A text size far from the row's edge keeps each step's answer
// certain. Stacked, the dialog scrolls, and its focused lowest button brought into view keeps the dialog's padding below
// it (docs/ui/playroom-ui/LAYOUT-INPUT-AND-THEMES.md, "dialog that scrolls").
import {
  clickLabelled,
  evaluate,
  navigate,
  physicalClick,
  setViewport,
  settled,
  value,
  waitFor,
} from "../driver.mjs";

const ROW = "[data-export-text-close]";

/** The row's box and each button's, with its label, in the order they stand in the row. */
const boxes = (cdp) =>
  value(
    cdp,
    `JSON.stringify((() => {
      const row = document.querySelector('${ROW}').closest('[data-dialog-actions]');
      const box = (element) => { const r = element.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, width: r.width }; };
      return { row: box(row), buttons: [...row.querySelectorAll('button')].map((b) => ({ label: b.textContent.trim(), ...box(b) })) };
    })())`,
  ).then(JSON.parse);

function expect(holds, what, state) {
  if (!holds) throw new Error(`Dialog actions: ${what}: ${JSON.stringify(state)}`);
}

/**
 * Once the dialog's own transitions end (its `duration-200` also eases its padding after a text-size change), the dialog
 * at its top, Close (the stacked row's lowest) then focused and brought into view as `useDialogInView` brings the
 * focused control in: whether Close started out of view, and the room left between it and the dialog's edge.
 */
const roomBelowFocused = (cdp) =>
  evaluate(
    cdp,
    `const close = document.querySelector('${ROW}');
    const dialog = close.closest('[role="dialog"]');
    await Promise.all(dialog.getAnimations().map((animation) => animation.finished));
    dialog.scrollTop = 0;
    const edge = () => dialog.getBoundingClientRect().bottom - parseFloat(getComputedStyle(dialog).borderBottomWidth);
    const outOfView = close.getBoundingClientRect().bottom > edge();
    close.focus({ preventScroll: true });
    close.scrollIntoView({ block: 'nearest' });
    return { outOfView, room: edge() - close.getBoundingClientRect().bottom, padding: parseFloat(getComputedStyle(dialog).paddingBottom) };`,
  );

/** The row stands on one line, its buttons in source order from Close to Copy, the last one at the row's right edge. */
function sideBySide(seen, size) {
  const { row, buttons } = seen;
  expect(buttons.length === 3, `${size}: three buttons`, seen);
  expect(
    buttons.every((button) => Math.abs(button.top - buttons[0].top) < 1),
    `${size}: the buttons stand on one line`,
    seen,
  );
  expect(
    buttons.map((button) => button.label).join() === "Close,Download,Copy" &&
      buttons.every((button, at) => at === 0 || button.left > buttons[at - 1].right),
    `${size}: Close, Download and Copy from left to right`,
    seen,
  );
  expect(
    Math.abs(buttons[2].right - row.right) < 1,
    `${size}: the buttons end at the row's right edge`,
    seen,
  );
}

export async function dialogActionsScenario(cdp, origin) {
  await setViewport(cdp, 1280, 600);
  await navigate(cdp, `${origin}/player/?package=composer-area`);
  await waitFor(cdp, `!!document.querySelector('[data-session-activation] button')`);
  await physicalClick(cdp, "[data-session-activation] button");
  await waitFor(
    cdp,
    `[...document.querySelectorAll('[data-foreground-controls] button')].some((button) => button.textContent.trim() === 'Export')`,
    8_000,
    "Dialog actions: composer-area showed no Export",
  );
  await clickLabelled(cdp, "Export", "[data-foreground-controls] button");
  await waitFor(
    cdp,
    `!!document.querySelector('${ROW}')`,
    8_000,
    "Dialog actions: no export dialog",
  );
  sideBySide(await boxes(cdp), "1280 × 600");

  const stackedNow = (stacked) =>
    `${stacked ? "" : "!"}document.querySelector('${ROW}').closest('[data-dialog-actions]').hasAttribute('data-stacked')`;
  // A player's text size: the root's font size, which the Playroom's sizes follow.
  const textSize = (size) => evaluate(cdp, `document.documentElement.style.fontSize = '${size}'`);

  await textSize("22px");
  await waitFor(cdp, stackedNow(false), 4_000, "Dialog actions: the row stacked at 1280 × 600");
  await setViewport(cdp, 360, 667);
  await waitFor(cdp, stackedNow(true), 4_000, "Dialog actions: the row did not stack at 360 × 667");
  const stacked = await boxes(cdp);
  expect(
    stacked.buttons.every((button) => Math.abs(button.width - stacked.row.width) < 1),
    "360 × 667: each button takes the row's whole width",
    stacked,
  );
  const fromTop = [...stacked.buttons].sort((a, b) => a.top - b.top).map((button) => button.label);
  expect(
    fromTop.join() === "Copy,Download,Close",
    "360 × 667: Copy on top, Close at the bottom",
    stacked,
  );
  const room = await roomBelowFocused(cdp);
  expect(
    room.outOfView,
    "360 × 667: the stacked dialog scrolls, Close out of view at its top",
    room,
  );
  expect(
    Math.abs(room.room - room.padding) < 1,
    "360 × 667: Close brought into view keeps the dialog's padding below it",
    room,
  );
  // A label that changes, as Vue writes it, decides again while stacked, where the buttons' box keeps its size: changed
  // once the row stands still, so no later resize of the stack (a scrollbar it brings) decides in its place.
  const relabel = (short) =>
    `for (const button of document.querySelector('${ROW}').closest('[data-dialog-actions]').querySelectorAll('button')) {
        const label = [...button.childNodes].find((node) => node.nodeType === Node.TEXT_NODE && node.nodeValue.trim());
        ${short ? "label.long = label.nodeValue; label.nodeValue = label.nodeValue.trim()[0];" : "label.nodeValue = label.long;"}
      }`;
  await settled(
    cdp,
    `document.querySelector('${ROW}').closest('[data-dialog-actions]')`,
    "Dialog actions: the stacked row",
    relabel(true),
  );
  await waitFor(
    cdp,
    stackedNow(false),
    4_000,
    "Dialog actions: the row stayed stacked with short labels",
  );
  await evaluate(cdp, relabel(false));
  await waitFor(
    cdp,
    stackedNow(true),
    4_000,
    "Dialog actions: the row did not stack again with its labels",
  );

  await textSize("12px");
  await waitFor(
    cdp,
    stackedNow(false),
    4_000,
    "Dialog actions: the row stayed stacked with small text",
  );
  sideBySide(await boxes(cdp), "360 × 667 with small text");
  // The text size and window the smoke's scenarios start in.
  await textSize("");
  await setViewport(cdp, 1440, 900);
}
