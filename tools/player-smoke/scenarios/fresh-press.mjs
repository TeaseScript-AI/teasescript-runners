// The browser smoke's fresh press on an answer control (#7702, #8027), taking the driver's `cdp`.
import { assertEqual, evaluate, navigate, setViewport, value, waitFor } from "../driver.mjs";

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

/** In the page: resolves after four frames, by when the Playroom knows of a button placed before whether it shows. */
const FRAMES =
  "(async () => { for (let frame = 0; frame < 4; frame++) await new Promise(requestAnimationFrame); })()";

/**
 * A press that began before the question showed answers nothing of it, also when its click lands on the next question
 * (the down held while the earlier question was answered) or it began on a button still transparent. One that began on
 * a button that shows counts, also while the button comes in, whichever pointer its click names (WebKit names its mouse
 * in a tap's); so does a click with no down known.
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
  // A down held while Left is answered by a key's click, which names pointer -1; its click lands on Near.
  await value(cdp, down(90, choice("Left")));
  await value(cdp, `(${choice("Left")}).click()`);
  await waitFor(cdp, `!!(${choice("Near")})`, 8_000, "Near did not show");
  await value(cdp, click(90, choice("Near")));
  await waits(cdp, "Near", "A press held from Left");
  await evaluate(cdp, `await ${FRAMES};`);
  await value(cdp, down(78, choice("Near")));
  await value(cdp, `(${choice("Near")}).dispatchEvent(new PointerEvent('pointerup', ${init(78)}))`);
  await value(cdp, click(79, choice("Near")));
  await waitFor(
    cdp,
    `!(${choice("Near")})`,
    8_000,
    "A tap on Near whose click names another pointer did not answer it",
  );
  await waitFor(cdp, `!!(${choice("Next")})`, 8_000, "Next did not show");
  // Next is pressed with no down known. With the next step's Left held transparent, a press begins on it, which ends with
  // Left held halfway in; then one begins and ends there. The fade is the scenario's own, since the conversation drops
  // an entrance where updates come faster than it can glide.
  const pressed = await evaluate(
    cdp,
    `${click(81, choice("Next"))};
    const left = await new Promise((placed) => {
      const watching = new MutationObserver(() => {
        const button = ${choice("Left")};
        if (button) placed(button);
      });
      watching.observe(document.body, { childList: true, subtree: true });
      setTimeout(() => placed(null), 8000);
    });
    if (!left) return "never placed";
    const fade = left.closest('[data-foreground-controls]').animate({ opacity: [0, 1] }, 200);
    fade.pause();
    await ${FRAMES};
    ${down(82, "left")};
    fade.currentTime = 100;
    await ${FRAMES};
    ${click(82, "left")};
    await ${FRAMES};
    if (${choice("Left")} !== left) return "answered by a press that began while it was transparent";
    ${down(83, "left")};
    ${click(83, "left")};
    return "pressed as it came in";`,
  );
  assertEqual(pressed, "pressed as it came in", "The next step's Left");
  await waitFor(
    cdp,
    "document.body.innerText.includes('Step 2: you picked left.')",
    8_000,
    "A press on Left while it came in did not answer it",
  );
}
