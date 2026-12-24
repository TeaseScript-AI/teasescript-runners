// The browser smoke with reduced motion asked for (#7898), taking the driver's `cdp`.
import {
  assertEqual,
  clickLabelled,
  evaluate,
  navigate,
  physicalClick,
  pressEscape,
  pressPoint,
  setViewport,
  value,
  visible,
  waitFor,
} from "../driver.mjs";

// Notes each animation and transition that starts on a layer, an overlay or the toasts' list. A layer goes by its own
// slot here, not by Reka's marker, on which the rule in style.css rests.
const WATCH = `
  window.__moves = [];
  for (const type of ['animationstart', 'transitionrun'])
    document.addEventListener(type, (event) => {
      if (event.target.matches('[data-slot$="-content"], [data-slot$="-overlay"], [data-sonner-toaster]'))
        window.__moves.push((event.target.dataset.slot ?? 'toasts') + ' ' + (event.animationName || event.propertyName));
    }, true);
`;

/** Lets four frames pass: a motion that began has sent its event by then. */
const frames = (cdp) =>
  evaluate(
    cdp,
    "for (let frame = 0; frame < 4; frame++) await new Promise(requestAnimationFrame);",
  );

async function openAndClose(cdp, selector, open, close = () => pressEscape(cdp)) {
  await open();
  await waitFor(cdp, visible(selector));
  await frames(cdp);
  await close();
  await waitFor(cdp, `!document.querySelector('${selector}')`, 4_000, `${selector} stayed`);
  await frames(cdp);
}

/** A dialog, a menu, a tooltip and the drawer show and leave, and a toast crosses to a phone's width, without motion. */
export async function reducedMotionScenario(cdp, origin) {
  const asked = (setting) =>
    cdp.call("Emulation.setEmulatedMedia", {
      features: [{ name: "prefers-reduced-motion", value: setting }],
    });
  await asked("reduce");
  try {
    await setViewport(cdp, 1440, 900);
    await navigate(cdp, `${origin}/player/?package=rewind-stage`);
    await waitFor(cdp, visible("[data-session-start]"));
    await evaluate(cdp, WATCH);
    const press = (selector) => () => physicalClick(cdp, selector);
    await openAndClose(cdp, "[data-player-settings]", press("[data-settings-trigger]"));
    await physicalClick(cdp, '[data-tools-focus^="launcher:"]');
    await openAndClose(cdp, "[data-slot=dropdown-menu-content]", press(".panel-settings-trigger"));
    const move = (x, y) => cdp.call("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
    const { x, y } = await pressPoint(cdp, "document.querySelector('[data-theme-mode-control]')");
    await openAndClose(
      cdp,
      "[data-slot=tooltip-content]",
      () => move(x, y),
      () => move(x, 600),
    );
    await physicalClick(cdp, "[data-session-start]");
    // The menu is gone before the click moves the focus: it still ends where the player clicked.
    await openAndClose(
      cdp,
      "[data-slot=dropdown-menu-content]",
      press(".panel-settings-trigger"),
      press("[data-composer-input]"),
    );
    const focused = "document.activeElement.matches('[data-composer-input]')";
    assertEqual(
      await value(cdp, focused),
      true,
      "The click beside a menu gave the message field the focus",
    );
    await clickLabelled(cdp, "Stop timer");
    await waitFor(cdp, visible("[data-sonner-toast]"));
    await setViewport(cdp, 420, 900);
    await waitFor(cdp, visible('[data-player-horizontal="constrained"]'));
    await openAndClose(
      cdp,
      "[data-slot=sheet-content]",
      press("[data-player-top-bar] [data-sidebar=trigger]"),
    );
    assertEqual(await value(cdp, "window.__moves.join()"), "", "Motion with reduced motion asked");
  } finally {
    await asked("");
  }
}
