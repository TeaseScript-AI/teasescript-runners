// The browser smoke's press on an answer control (#7702), and on a timed button that comes again at each beat (#8027),
// taking the driver's `cdp`.
import {
  assertEqual,
  clickLabelled,
  delay,
  evaluate,
  navigate,
  pressPoint,
  setViewport,
  value,
  waitFor,
} from "../driver.mjs";

const choice = (label) =>
  `[...document.querySelectorAll('[data-foreground-controls] button')].find((button) => button.textContent.trim() === '${label}')`;
/** The mouse's pointer in every browser; the other pointers here are fingers. */
const MOUSE = 1;
const init = (pointerId, place = "") =>
  `{ pointerId: ${pointerId}, pointerType: '${pointerId === MOUSE ? "mouse" : "touch"}', isPrimary: true, button: 0, bubbles: true, cancelable: true, composed: true, ${place} }`;

/** Pointer `pointerId`'s down or release on `target`, or both the release of `released` there and the click after it. */
const down = (pointerId, target) =>
  `(${target}).dispatchEvent(new PointerEvent('pointerdown', ${init(pointerId)}))`;
const up = (pointerId, target, place) =>
  `(${target}).dispatchEvent(new PointerEvent('pointerup', ${init(pointerId, place)}))`;
const click = (pointerId, target, released = pointerId) =>
  `((at) => { ${released === null ? "" : `${up(released, "at")};`} at.dispatchEvent(new PointerEvent('click', { ...${init(pointerId)}, detail: 1 })); })(${target})`;

/** Fails where `label` no longer waits: a click answered it. */
async function waits(cdp, label, what) {
  assertEqual(await value(cdp, `!(${choice(label)})`), false, `${what} answered ${label}`);
}

/** In the page: resolves after four frames, by when the Playroom knows of a button placed before whether it shows. */
const FRAMES =
  "(async () => { for (let frame = 0; frame < 4; frame++) await new Promise(requestAnimationFrame); })()";

/** Pointer `pointerId`'s down on the button `label`, once that shows. */
const holds = (cdp, pointerId, label) =>
  evaluate(cdp, `await ${FRAMES}; ${down(pointerId, choice(label))};`);

/**
 * A press that began before the question showed, or on a button still transparent, answers nothing, and one that began
 * beside the buttons answers none that came under it. A tap on a button that shows, or that WebKit gives to one nearby,
 * counts for that button, whichever pointer its click names (WebKit's names its mouse) and whichever button it lands on;
 * so does a click with no down known.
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
  // A finger down beside Left, held while another answers Left; its click lands on Near, which was not there yet.
  const unused = "document.querySelector('.transcript-scroll')";
  await value(cdp, down(90, unused));
  await evaluate(cdp, `await ${FRAMES};`);
  await value(cdp, down(71, choice("Left")));
  await value(cdp, click(71, choice("Left")));
  await waitFor(cdp, `!!(${choice("Near")})`, 8_000, "Near did not show");
  await value(cdp, click(90, choice("Near")));
  await waits(cdp, "Near", "A press held from beside Left");
  // Near has to have come in: a tap beside it counts only where it keeps its place.
  await evaluate(
    cdp,
    `const top = () => ${choice("Near")}.getBoundingClientRect().top;
    for (let last = null; last !== top(); await ${FRAMES}) last = top();`,
  );
  await value(cdp, down(76, unused));
  await value(
    cdp,
    `((at) => { at.style.translate = '0 4px'; ${up(76, "at")}; })(${choice("Near")})`,
  );
  await value(cdp, click(76, choice("Near"), null));
  await waits(cdp, "Near", "A press that began beside the buttons, with Near moved under it,");
  await value(cdp, `(${choice("Near")}.style.translate = '', 0)`);
  // The mouse's middle button, which gives no click, and then a tap in WebKit that lands just beside Near and lifts in
  // it, which gives Near a click that names the mouse.
  await holds(cdp, MOUSE, "Far");
  await value(cdp, up(MOUSE, choice("Far")));
  await value(cdp, down(78, unused));
  await value(
    cdp,
    `((at) => { const { left, top } = at.getBoundingClientRect(); ${up(78, "at", "clientX: left, clientY: top")}; })(${choice("Near")})`,
  );
  await value(cdp, click(MOUSE, choice("Near"), null));
  await waitFor(
    cdp,
    "document.body.innerText.includes('the near photo is shown')",
    8_000,
    "A tap beside Near whose click names another pointer did not answer it",
  );
  await waitFor(cdp, `!!(${choice("Next")})`, 8_000, "Next did not show");
  // Next is pressed with no down known. With the next step's Left held transparent, a press begins on it and one beside
  // it, which end with Left held halfway in; then one begins there, with Right under the finger by the time of the click.
  // The fade is the scenario's own: the conversation drops an entrance where updates come faster than it can glide.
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
    ${down(84, unused)};
    fade.currentTime = 100;
    await ${FRAMES};
    ${click(82, "left")};
    ${click(84, "left")};
    await ${FRAMES};
    if (${choice("Left")} !== left) return "answered by a press that began while it was transparent";
    ${down(83, "left")};
    ${click(83, choice("Right"))};
    return "pressed as it came in";`,
  );
  assertEqual(pressed, "pressed as it came in", "The next step's Left");
  await waitFor(
    cdp,
    "document.body.innerText.includes('Step 2: you picked left.')",
    8_000,
    "A press on Left while it came in did not answer it",
  );
  await timedButtons(cdp, origin);
}

/**
 * A finger that ends once its button is gone lets the conversation follow on. A timed button that comes again at each
 * beat stays, also where its text counts or after a line and a sound's start, and takes a press held over a beat. A press
 * held into another button answers nothing: one that reads otherwise after a line, or comes after an answer, as a
 * timer's question or from the script's next line.
 */
async function timedButtons(cdp, origin) {
  await navigate(cdp, `${origin}/player/?package=timed-buttons`);
  await waitFor(cdp, "!!document.querySelector('[data-session-activation] button')", 15_000);
  await value(cdp, "document.querySelector('[data-session-activation] button').click()");
  await waitFor(cdp, `!!(${choice("Beat")})`, 8_000, "Beat did not show");
  await evaluate(
    cdp,
    `window.__touched = ${choice("Beat")}; window.__touched.dispatchEvent(new TouchEvent('touchstart', { bubbles: true }));`,
  );
  await clickLabelled(cdp, "Beat", "[data-foreground-controls] button");
  const shown = "document.querySelector('[data-foreground-controls] button')";
  const pause = `(${shown}?.textContent.includes('PAUSE') ? ${shown} : null)`;
  await waitFor(cdp, `!!(${pause})`, 8_000, "No beat showed its PAUSE");
  await evaluate(
    cdp,
    "window.__touched.dispatchEvent(new TouchEvent('touchend', { bubbles: true }));",
  );
  await waitFor(
    cdp,
    `(() => { const box = (${pause}).getBoundingClientRect(); return (${pause}).contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)); })()`,
    8_000,
    "The conversation did not follow after a finger whose button was gone",
  );
  await heldOverBeat(cdp, shown, "Paused.");
  await waitFor(cdp, `${shown}?.textContent.trim() === 'STOP'`, 8_000, "No beat showed its STOP");
  await heldOverBeat(cdp, shown, "Stopped.");
  await waitFor(cdp, `!!(${choice("Ready")})`, 8_000, "Ready did not show");
  await holds(cdp, 90, "Ready");
  await waitFor(cdp, `!!(${choice("Thank you")})`, 8_000, "Thank you did not show");
  await value(cdp, click(90, choice("Thank you")));
  await waits(cdp, "Thank you", "A press held from Ready");
  await holds(cdp, 91, "Thank you");
  await value(cdp, `(${choice("Thank you")}).click()`);
  await waitFor(
    cdp,
    `document.body.innerText.includes('Once more.') && !!(${choice("Thank you")})`,
    8_000,
    "The second Thank you did not show",
  );
  await value(cdp, click(91, choice("Thank you")));
  await waits(cdp, "Thank you", "A press held from the first Thank you");
  await value(cdp, `(${choice("Thank you")}).click()`);
  await waitFor(cdp, `!!(${choice("Keep playing")})`, 8_000, "Keep playing did not show");
  await holds(cdp, MOUSE, "Keep playing");
  await waitFor(cdp, `!!(${choice("Check in")})`, 8_000, "Check in did not show");
  // With another of its buttons still held, a mouse clicks before its release.
  await value(cdp, click(MOUSE, choice("Check in"), null));
  await waits(cdp, "Check in", "A press held from Keep playing");
  await value(cdp, `(${choice("Check in")}).click()`);
  await waitFor(cdp, `!!(${choice("Keep playing")})`, 8_000, "Keep playing did not come back");
  await value(cdp, `(${choice("Keep playing")}).click()`);
  await waitFor(cdp, `!!(${choice("Go on")})`, 8_000, "Go on did not show");
  await holds(cdp, 93, "Go on");
  await value(cdp, `(window.__standing = ${choice("Go on")}, 0)`);
  await waitFor(
    cdp,
    `!!(${choice("Go on")}) && ${choice("Go on")} !== window.__standing`,
    8_000,
    "The second Go on did not show",
  );
  await value(cdp, click(93, choice("Go on")));
  await waits(cdp, "Go on", "A press held from the first Go on, over a sound's start,");
}

/** Holds the mouse on the button that `shown` finds over a beat of 300 ms, and expects the script to say `said`. */
async function heldOverBeat(cdp, shown, said) {
  await delay(500);
  await evaluate(cdp, `window.__standing = ${shown};`);
  const point = await pressPoint(cdp, shown);
  const press = { ...point, button: "left", clickCount: 1 };
  // The page is busy as the press ends, so the time of the button it is on has run out before the click is heard.
  await evaluate(
    cdp,
    "document.addEventListener('pointerup', () => { const end = performance.now() + 350; while (performance.now() < end); }, { capture: true, once: true });",
  );
  await cdp.call("Input.dispatchMouseEvent", { type: "mousePressed", ...press });
  // Over 350 ms, so past a beat's 300: the same button, that neither comes in again nor glides along with a line.
  // A press in the update that brings the line finds it where it shows, not lower until the next frame.
  const left = await evaluate(
    cdp,
    `const until = performance.now() + 350;
    const top = () => window.__standing.getBoundingClientRect().top;
    const stood = top();
    let off = 0;
    const updates = new MutationObserver(() => (off = Math.max(off, Math.abs(top() - stood))));
    updates.observe(document.body, { childList: true, subtree: true });
    while (performance.now() < until) {
      await new Promise(requestAnimationFrame);
      const button = ${shown};
      if (button !== window.__standing) return 'its element';
      for (let part = button.closest('[data-foreground-controls]'); part; part = part.parentElement)
        if (part.getAnimations().length > 0) return 'its place, with ' + part.className;
    }
    updates.disconnect();
    return off > 1 ? 'its place in an update, by ' + off + ' px' : null;`,
  );
  assertEqual(left, null, `What the button of "${said}" left over a beat`);
  await cdp.call("Input.dispatchMouseEvent", { type: "mouseReleased", ...press });
  await waitFor(
    cdp,
    `document.body.innerText.includes(${JSON.stringify(said)})`,
    8_000,
    `A press held over a beat did not count: no "${said}"`,
  );
}
