// The Playroom browser smoke's soft keyboard (#2597), taking the driver's `cdp`: a phone's size with touch emulated,
// and the keyboard stood in for by the visual viewport's height with Gboard up on the Pixel (391 of 745 css px).
// The cases read the settled state; before the keyboard's resize a blur or a picker may still show the raised layout
// for up to about a tenth of a second (105554).
import { CAME_IN, delay, evaluate, insertText, navigate, value, waitFor } from "../driver.mjs";

const UP = 391;
const DOWN = 745;
const FIELD = "document.querySelector('[data-composer-input]')";
const SEND = "document.querySelector('.composer-container button[type=submit]')";
const KEYBOARD = "document.querySelector('[data-player-keyboard]')?.dataset.playerKeyboard";
const said = (text) =>
  `[...document.querySelectorAll('.transcript-entry')].some((row) => row.textContent.includes(${JSON.stringify(text)}))`;
const done = `[...document.querySelectorAll('[data-foreground-controls] button')].some((b) => b.textContent.trim() === 'Done')`;

const keyboard = (cdp, height, width = 392) =>
  cdp.call("Emulation.setDeviceMetricsOverride", {
    width,
    height,
    deviceScaleFactor: 1,
    mobile: true,
  });

/**
 * A touch held 120 ms, as a finger's is: a quicker release can beat the keyboard's closing and hide a lost tap. It
 * goes where the element was drawn: the conversation places what an update adds in the frame that draws it.
 */
async function touch(cdp, expression) {
  const [x, y] = await evaluate(
    cdp,
    `const element = ${expression};
    const ready = () => ${CAME_IN}(element) ? Promise.resolve() : new Promise((next) => requestAnimationFrame(next)).then(ready);
    return ready().then(() => new Promise((drawn) => requestAnimationFrame(() => setTimeout(drawn)))).then(() => { const r = element.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; });`,
  );
  await cdp.call("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
  await delay(120);
  await cdp.call("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
}

/**
 * A new session of `soft-keyboard`'s `branch` at the phone's size with touch, its first field touched and the
 * keyboard up, which the page reads as `raised`; `body` runs, and the emulation ends whatever it does. A list of
 * choices is touched in its order; `width` starts the window wider, and `rise` false leaves the keyboard down.
 */
async function played(cdp, origin, branch, question, body, { width = 392, rise = true } = {}) {
  await keyboard(cdp, DOWN, width);
  await cdp.call("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 1 });
  try {
    await navigate(cdp, `${origin}/player/?package=soft-keyboard`);
    await waitFor(cdp, "!!document.querySelector('[data-session-start]')", 15_000, "No Start");
    await touch(cdp, "document.querySelector('[data-session-start]')");
    for (const label of [branch].flat()) {
      const choice = `[...document.querySelectorAll('[data-foreground-controls] button')].find((b) => b.textContent.trim() === ${JSON.stringify(label)})`;
      await waitFor(cdp, `!!${choice}`, 15_000, `No ${label}`);
      await touch(cdp, choice);
    }
    await waitFor(
      cdp,
      `${said(question)} && !!${FIELD} && !${FIELD}.disabled`,
      15_000,
      `No ${question}`,
    );
    await touch(cdp, FIELD);
    await waitFor(
      cdp,
      `document.activeElement === ${FIELD}`,
      5_000,
      `${question}'s field took no focus`,
    );
    if (rise) {
      await keyboard(cdp, UP);
      await waitFor(
        cdp,
        `${KEYBOARD} === 'raised'`,
        5_000,
        `The keyboard up at ${question} did not read as raised`,
      );
    }
    await body();
  } finally {
    await cdp.call("Emulation.setTouchEmulationEnabled", { enabled: false });
    await cdp.call("Emulation.clearDeviceMetricsOverride");
  }
}

/**
 * `text` typed and Send touched; once `next` shows with the keyboard still up, the page still reads it as raised and the
 * new field holds the focus, `atNext` runs, and the touch on Send after `again` is typed keeps the keyboard
 * (`inputmode` stays `text` at its pointerdown, pointerup and click) and sends.
 */
async function keptThroughReplacement(cdp, text, next, again, atNext = async () => {}) {
  await insertText(cdp, text);
  await touch(cdp, SEND);
  await waitFor(cdp, `${said(next)} && !!${FIELD} && !${FIELD}.disabled`, 8_000, `No ${next}`);
  await delay(300);
  const [read, focused] = await value(cdp, `[${KEYBOARD}, document.activeElement === ${FIELD}]`);
  if (read !== "raised")
    throw new Error(`At ${next} with the keyboard up the page read it as ${read}`);
  if (!focused) throw new Error(`At ${next} the new field holds no focus`);
  await atNext();
  await insertText(cdp, again);
  await value(
    cdp,
    `window.__modes = []; for (const type of ['pointerdown', 'pointerup', 'click']) window.addEventListener(type, () => window.__modes.push(${FIELD}?.inputMode ?? null), { capture: true }); 0`,
  );
  await touch(cdp, SEND);
  await waitFor(cdp, done, 8_000, `Send after ${next} did not send`);
  const modes = await value(cdp, "window.__modes");
  if (modes.join() !== "text,text,text")
    throw new Error(
      `The touch on Send at ${next} set inputmode ${modes.join()}, closing the keyboard`,
    );
}

/**
 * Text to password: the keyboard up across the replacement stays raised, and the first Send sends (#2597). The answer is
 * long, alone taller than the room above the composer; settled, "Secret?" shows whole above the composer and below the
 * conversation's top, and Return to latest stays hidden: the player's own answer does not count toward what the update
 * adds (#6591).
 */
export async function softKeyboardTextToPasswordScenario(cdp, origin) {
  await played(cdp, origin, "Text to password", "First?", () =>
    keptThroughReplacement(
      cdp,
      "Walk past the post office, turn left at the bridge, follow the river as far as the park and take the path by the lake.",
      "Secret?",
      "pw",
      async () => {
        await delay(700);
        await shownWhole(cdp, "Secret?");
      },
    ),
  );
}

/**
 * Where the last row holding `text` stands: how far its top is above the conversation's top (`above`), how far its
 * bottom is behind the composer's top (`below`), and whether Return to latest shows, read on a visible page.
 */
async function placed(cdp, text) {
  const place = await value(
    cdp,
    `(() => {
      const row = [...document.querySelectorAll('.transcript-entry')].findLast((entry) => entry.textContent.includes(${JSON.stringify(text)})).getBoundingClientRect();
      const top = document.querySelector('.transcript-scroll').getBoundingClientRect().top;
      return { above: top - row.top, below: row.bottom - document.querySelector('.composer-container').getBoundingClientRect().top, latest: !!document.querySelector('.return-to-latest'), visibility: document.visibilityState };
    })()`,
  );
  if (place.visibility !== "visible") throw new Error(`${text} read on a ${place.visibility} page`);
  return place;
}

/** In `state`, the row holding `text` shows whole above the composer and Return to latest stays hidden. */
async function shownWhole(cdp, text, state = "With the keyboard up") {
  const { above, below, latest } = await placed(cdp, text);
  if (above > 0)
    throw new Error(`${state}, ${text} starts ${Math.round(above)} px above the conversation`);
  if (below > 0)
    throw new Error(`${state}, ${text} ends ${Math.round(below)} px behind the composer`);
  if (latest) throw new Error(`${state}, Return to latest shows at ${text}`);
}

/**
 * A form sent with a toggle changed in the same task, so that the edit is still on its way and the answer shows no
 * predicted line, only the runtime's entry: that entry, a line a field and taller than the room above the composer, is
 * the player's own answer too, so "Reason?" shows whole and Return to latest stays hidden (#6591).
 */
export async function softKeyboardFormAnswerScenario(cdp, origin) {
  await played(cdp, origin, "Form", "Plan?", async () => {
    await value(
      cdp,
      `window.__predicted = false;
      new MutationObserver(() => { if (document.querySelector('.transcript-scroll [data-message-id^="predicted-"]')) window.__predicted = true; })
        .observe(document.querySelector('.transcript-scroll'), { childList: true, subtree: true });
      document.querySelector('[data-form-field=tea]').click();
      document.querySelector('[data-form-actions] button').click(); 0`,
    );
    await waitFor(cdp, said("Reason?"), 8_000, "No Reason?");
    await delay(1000);
    if (await value(cdp, "window.__predicted"))
      throw new Error("The form's answer showed a predicted line: the edit was not on its way");
    await shownWhole(cdp, "Reason?");
  });
}

export async function softKeyboardPasswordToTextScenario(cdp, origin) {
  await played(cdp, origin, "Password to text", "Secret?", () =>
    keptThroughReplacement(cdp, "pw", "After?", "stay"),
  );
}

/**
 * A question taller than the room above the composer, in an update that does not open the conversation: the keyboard
 * rising at its field keeps the end, so "Your word?" shows whole above the composer with Return to latest hidden, and
 * the answer sent next is followed: "Secret?" shows whole (#6591).
 */
export async function softKeyboardTallQuestionScenario(cdp, origin) {
  await played(cdp, origin, ["Tall question", "Left"], "Your word?", async () => {
    await delay(300);
    await shownWhole(cdp, "Your word?");
    await insertText(cdp, "stay");
    await touch(cdp, SEND);
    await waitFor(cdp, said("Secret?"), 8_000, "No Secret?");
    await delay(700);
    await shownWhole(cdp, "Secret?");
  });
}

/**
 * The window narrowing from 820 px to the phone's width while the reader follows, the keyboard down: the question
 * re-wraps taller than the room, and the conversation keeps its end, so "Your word?" shows whole, Return to latest
 * stays hidden, and the answer sent next is followed: "Secret?" shows whole (#6591).
 */
export async function softKeyboardNarrowedScenario(cdp, origin) {
  await played(
    cdp,
    origin,
    ["Wide question", "Left"],
    "Your word?",
    async () => {
      await keyboard(cdp, DOWN);
      await delay(700);
      await shownWhole(cdp, "Your word?", "Narrowed");
      await insertText(cdp, "stay");
      await touch(cdp, SEND);
      await waitFor(cdp, said("Secret?"), 8_000, "No Secret?");
      await delay(700);
      await shownWhole(cdp, "Secret?", "Narrowed");
    },
    { width: 820, rise: false },
  );
}

/**
 * A long answer typed with the keyboard down, as on a hardware keyboard: the composer grows past the room the
 * question left, and the conversation keeps its end, so "Your word?" shows whole and Return to latest stays hidden,
 * and the answer sent is followed: "Secret?" shows whole (#6591).
 */
export async function softKeyboardComposerGrowthScenario(cdp, origin) {
  await played(
    cdp,
    origin,
    ["Long answer", "Left"],
    "Your word?",
    async () => {
      await insertText(
        cdp,
        "Walk past the post office, turn left at the bridge, follow the river as far as the park and take the path by the lake. Then go on along the shore to the old mill and wait there.",
      );
      await delay(700);
      await shownWhole(cdp, "Your word?", "With the composer grown");
      await touch(cdp, SEND);
      await waitFor(cdp, said("Secret?"), 8_000, "No Secret?");
      await delay(700);
      await shownWhole(cdp, "Secret?", "After the long answer");
    },
    { rise: false },
  );
}

/**
 * A typed answer, then an update whose question fills the composer with a long prefill: the composer grows with the
 * update, not with the player's typing, and following keeps the end: the newest question shows whole above the
 * composer and Return to latest stays hidden (#6591; owner, 2026-12-16).
 */
export async function softKeyboardPrefilledScenario(cdp, origin) {
  await played(
    cdp,
    origin,
    ["Prefilled", "Left"],
    "First?",
    async () => {
      await insertText(cdp, "stay");
      await touch(cdp, SEND);
      await waitFor(cdp, said("Your word?"), 8_000, "No Your word?");
      await delay(1000);
      await shownWhole(cdp, "Your word?", "Prefilled");
    },
    { rise: false },
  );
}

/**
 * A touch on the Stage, which takes no focus, with the keyboard still up: nothing is focused after it, and the page no
 * longer reads the keyboard as raised once settled (only `focusout` tells it so; a touch on a message focuses its
 * scroller).
 */
export async function softKeyboardBlurScenario(cdp, origin) {
  await played(cdp, origin, "Text to password", "First?", async () => {
    await touch(cdp, "document.querySelector('.stage-media-frame')");
    await waitFor(
      cdp,
      "document.activeElement === document.body",
      5_000,
      "After the touch on the Stage something holds the focus",
    );
    await waitFor(
      cdp,
      `${KEYBOARD} === 'closed'`,
      5_000,
      "After the field lost the focus the page read the keyboard as raised",
    );
  });
}

/**
 * Text to a date picker and back, the keyboard closing at the picker, which takes no typing, and rising at the next
 * text field: settled, closed at the picker and raised again at the text field, as at the base.
 */
export async function softKeyboardPickerScenario(cdp, origin) {
  await played(cdp, origin, "Picker", "First?", async () => {
    await insertText(cdp, "stay");
    await touch(cdp, SEND);
    await waitFor(cdp, `${said("Day?")} && ${FIELD}?.type === 'date'`, 8_000, "No Day?");
    await keyboard(cdp, DOWN);
    await delay(300);
    const atPicker = await value(cdp, KEYBOARD);
    if (atPicker !== "closed")
      throw new Error(`At the picker with the keyboard down the page read it as ${atPicker}`);
    await value(
      cdp,
      `(() => { const field = ${FIELD}; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, '2026-12-13'); field.dispatchEvent(new Event('input', { bubbles: true })); })()`,
    );
    await touch(cdp, SEND);
    await waitFor(
      cdp,
      `${said("Last?")} && !!${FIELD} && ${FIELD}.type !== 'date'`,
      8_000,
      "No Last?",
    );
    await keyboard(cdp, UP);
    await delay(300);
    const atText = await value(cdp, KEYBOARD);
    if (atText !== "raised")
      throw new Error(`At the text field after the picker the keyboard up read as ${atText}`);
  });
}
