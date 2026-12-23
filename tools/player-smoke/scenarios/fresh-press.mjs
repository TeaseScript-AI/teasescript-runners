// The browser smoke's fresh press on an answer control (#7702, #7703), taking the driver's `cdp`.
import { CAME_IN, assertEqual, navigate, setViewport, value, waitFor } from "../driver.mjs";

const choice = (label) =>
  `[...document.querySelectorAll('[data-foreground-controls] button')].find((button) => button.textContent.trim() === '${label}')`;
const init = (pointerId) =>
  `{ pointerId: ${pointerId}, pointerType: 'touch', isPrimary: true, button: 0, bubbles: true, cancelable: true, composed: true }`;

/** Pointer `pointerId`'s down on `target`, or its click there (`detail` 1, as a tap's), alone. */
const down = (pointerId, target) =>
  `(${target}).dispatchEvent(new PointerEvent('pointerdown', ${init(pointerId)}))`;
const click = (pointerId, target) =>
  `(${target}).dispatchEvent(new PointerEvent('click', { ...${init(pointerId)}, detail: 1 }))`;

/** Fails where `label` no longer waits: a click answered it. */
async function waits(cdp, label, what) {
  assertEqual(await value(cdp, `!(${choice(label)})`), false, `${what} answered ${label}`);
}

/** Waits until the question showing `label` has come in, as the driver's physical presses do. */
async function cameIn(cdp, label) {
  await waitFor(
    cdp,
    `!!(${choice(label)}) && ${CAME_IN}(${choice(label)})`,
    8_000,
    `${label} did not come in`,
  );
}

/**
 * A press that began before the question showed answers nothing of it, also when its click lands on the next question
 * (the down held while the earlier question was answered). Once the controls had come in, a tap counts whichever
 * pointer its click names (WebKit names its mouse in a tap's), and so does a click with no down known.
 */
export async function freshPressScenario(cdp, origin) {
  await setViewport(cdp, 360, 667);
  await navigate(cdp, `${origin}/player/?package=page-timed`);
  await waitFor(
    cdp,
    "!!document.querySelector('[data-session-activation] button')",
    15_000,
    "No Start",
  );
  // An event's time is when it was made: this down began before the question showed.
  await value(cdp, `(window.__earlyDown = new PointerEvent('pointerdown', ${init(70)}), 0)`);
  await value(cdp, "document.querySelector('[data-session-activation] button').click()");
  await waitFor(cdp, `!!(${choice("Left")})`, 8_000, "Left did not show");
  await value(cdp, `(${choice("Left")}).dispatchEvent(window.__earlyDown)`);
  await value(cdp, click(70, choice("Left")));
  await waits(cdp, "Left", "A press that began before Left showed");
  await cameIn(cdp, "Left");
  // A down held while Left is answered by a key's click, which names pointer -1; its click lands on Near.
  await value(cdp, down(90, choice("Left")));
  await value(cdp, `(${choice("Left")}).click()`);
  await waitFor(cdp, `!!(${choice("Near")})`, 8_000, "Near did not show");
  await value(cdp, click(90, choice("Near")));
  await waits(cdp, "Near", "A press held from Left");
  await cameIn(cdp, "Near");
  await value(cdp, down(78, choice("Near")));
  await value(cdp, `(${choice("Near")}).dispatchEvent(new PointerEvent('pointerup', ${init(78)}))`);
  await value(cdp, click(79, choice("Near")));
  await waitFor(
    cdp,
    `!(${choice("Near")})`,
    8_000,
    "A tap on Near whose click names another pointer did not answer it",
  );
  await cameIn(cdp, "Next");
  await value(cdp, click(81, choice("Next")));
  await waitFor(
    cdp,
    `!(${choice("Next")})`,
    8_000,
    "A click with no down known did not press Next",
  );
}
