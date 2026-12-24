// The browser smoke's Tab stops between Send and a permanent button (#8635), taking the driver's `cdp`.
import {
  assertEqual,
  evaluate,
  insertText,
  key,
  navigate,
  physicalClick,
  pressEnter,
  setViewport,
  value,
  visible,
  waitFor,
} from "../driver.mjs";

const button = (name) => `showPermanentButton "${name}" {\n    say "${name}.", instant\n}\n`;
export const RAIL_STOPS_FILES = {
  "main.tease": `---
title: "Rail stops"
---
${button("Pause")}let work = timer async 10 min "Work"
let rest = timer async 5 min "Alternate between shoulder stretches and breathing exercises"
let first = askText "First?"
rest.remaining = 85 min
let second = askText "Second?"
${["Skip", "Slower", "Faster", "Leave"].map(button).join("")}let laps = timer async 12 min "Laps"
let third = askText "Third?"
exit
`,
};

const field = "[data-composer-input]";
const focusField = (cdp) => evaluate(cdp, `document.querySelector('${field}').focus();`);
async function stopsToPause(cdp) {
  await focusField(cdp);
  const stops = [];
  while (stops.at(-1) !== "Pause" && stops.length < 6) {
    await key(cdp, "Tab");
    stops.push(
      await value(
        cdp,
        "document.activeElement.ariaLabel ?? document.activeElement.textContent.trim()",
      ),
    );
  }
  return stops.join();
}

/** Tab goes from Send to a permanent button; the clocks' and the buttons' box are stops, with a name, while they scroll. */
export async function railStopsScenario(cdp, origin) {
  await setViewport(cdp, 1366, 768);
  await navigate(cdp, `${origin}/player/?package=work-sources`);
  await waitFor(cdp, visible("[data-session-start]"));
  await physicalClick(cdp, "[data-session-start]");
  await waitFor(cdp, visible(field));
  await waitFor(cdp, visible('[data-permanent-button="1"]'));
  const buttons = ".stage-right-rail-controls [data-reka-scroll-area-viewport]";
  const unmeasured = await value(cdp, `document.querySelector('${buttons}').tabIndex`);
  assertEqual(unmeasured, -1, "The buttons' box is a stop before the first Tab");
  // The long label leaves its ring at five minutes and fits at 85, whose digits are smaller; no box changes its size.
  const time = (text) => `document.querySelector('.timer-pane').innerText.includes('${text}')`;
  await waitFor(cdp, time("\\n4:"));
  assertEqual(
    await stopsToPause(cdp),
    "Send,Timers,Pause",
    "The stops beside a label that scrolls",
  );
  const answer = async () => {
    await focusField(cdp);
    await insertText(cdp, "Go");
    await pressEnter(cdp);
  };
  await answer();
  await waitFor(cdp, time("1:24:"));
  assertEqual(await stopsToPause(cdp), "Send,Pause", "The stops beside clocks that fit");
  await answer();
  await waitFor(cdp, "document.querySelectorAll('.timer-pane [role=timer]').length === 3");
  await setViewport(cdp, 390, 844, { touch: false });
  await waitFor(cdp, visible('[data-player-horizontal="constrained"]'));
  assertEqual(
    await stopsToPause(cdp),
    "Send,Timers,Background controls and status,Pause",
    "The stops beside clocks and buttons that scroll",
  );
}
