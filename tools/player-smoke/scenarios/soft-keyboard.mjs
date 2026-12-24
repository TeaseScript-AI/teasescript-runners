// The Playroom browser smoke's soft keyboard (#2597), taking the driver's `cdp`: a phone's size with touch emulated,
// and the keyboard stood in for by the visual viewport's height with Gboard up on the Pixel (391 of 745 css px).
// The cases read the settled state; before the keyboard's resize a blur or a picker may still show the raised layout
// for up to about a tenth of a second (105554).
import {
  addInitScript,
  assertEqual,
  delay,
  evaluate,
  insertText,
  navigate,
  removeInitScript,
  value,
  waitFor,
} from "../driver.mjs";

const UP = 391;
const DOWN = 745;
const FIELD = "document.querySelector('[data-composer-input]')";
const SEND = "document.querySelector('.composer-container button[type=submit]')";
const KEYBOARD = "document.querySelector('[data-player-keyboard]')?.dataset.playerKeyboard";
const said = (text) =>
  `[...document.querySelectorAll('.transcript-entry')].some((row) => row.textContent.includes(${JSON.stringify(text)}))`;
const done = `[...document.querySelectorAll('[data-foreground-controls] button')].some((b) => b.textContent.trim() === 'Done')`;

const keyboard = (cdp, height, width = 392, screenWidth = width, deviceScaleFactor = 1) =>
  cdp.call("Emulation.setDeviceMetricsOverride", {
    width,
    height,
    screenWidth,
    screenHeight: DOWN,
    deviceScaleFactor,
    mobile: true,
  });

/**
 * A touch held 120 ms, as a finger's is: a quicker release can beat the keyboard's closing and hide a lost tap. It
 * goes where the element was drawn: the conversation places what an update adds in the frame that draws it.
 */
async function touch(cdp, expression) {
  const [x, y] = await evaluate(
    cdp,
    `return new Promise((drawn) => requestAnimationFrame(() => setTimeout(drawn))).then(() => { const r = ${expression}.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; });`,
  );
  await cdp.call("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
  await delay(120);
  await cdp.call("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
}

/**
 * A new session of `soft-keyboard`'s `branch` at the phone's size with touch, its first field touched and the
 * keyboard up, which the page reads as `raised`; `body` runs, and the emulation ends whatever it does. A list of
 * choices is touched in its order; `width` starts the window wider, `density` gives the screen that many pixels to a
 * CSS pixel, and `rise` false leaves the keyboard down.
 */
async function played(cdp, origin, branch, question, body, options = {}) {
  const { width = 392, rise = true, density = 1 } = options;
  await keyboard(cdp, DOWN, width, width, density);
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
 * How high the conversation stands in a room of a broken height, and how high it counts. A higher count leaves a sliver
 * to scroll at the end, which takes each finger from a phone's magnified page (#7997). Under two screen pixels to a CSS
 * pixel it keeps its height, as the rounding could stop the following there (#8120).
 */
const heightInBrokenRoom = (cdp) =>
  evaluate(
    cdp,
    `const view = document.querySelector(".transcript-scroll");
    const room = view.parentElement;
    const { cssText } = room.style;
    room.style.cssText += "; flex: none; height: 298.55px";
    const read = Math.round(view.getBoundingClientRect().height * 10) / 10 + " of " + view.clientHeight;
    room.style.cssText = cssText;
    return read;`,
  );

/**
 * No frame of a pinch lays the page out again (#7853), at the layout's limits either: 961 px docks the sidebar, 24 px
 * short of the display keeps the composer off its edge, 700 px counts as low, and a desktop site fits below scale 1.
 * Magnified, the keyboard leaves the room it leaves at the page's own size, and a finger over the conversation at its
 * end brings the message field into view.
 */
export async function softKeyboardMagnifiedScenario(cdp, origin) {
  // A frame without one of the elements reads as an error `kept` refuses: thrown, it would end the reading unseen.
  const LAYOUT = `(() => { try { const box = (selector) => document.querySelector(selector).getBoundingClientRect(); const size = (r) => [r.width, r.height].map(Math.round).join(' x '); const room = box('.player-viewport-canvas'); const { playerHorizontal, playerVertical } = document.querySelector('[data-player-vertical]').dataset; return 'room ' + size(room) + ' at ' + [room.left, room.top].map(Math.round) + ', field ' + size(box('[data-composer-input]')) + ', width ' + playerHorizontal + ', height ' + playerVertical; } catch (error) { return 'unreadable: ' + error.message; } })()`;
  const pinched = async (scale) => {
    await cdp.call("Emulation.setPageScaleFactor", { pageScaleFactor: scale });
    await waitFor(
      cdp,
      `Math.abs(visualViewport.scale - ${scale}) < 0.0001`,
      5_000,
      `No scale ${scale}`,
    );
    await delay(300);
  };
  /** The page's one layout in every frame while it takes each of `scales`; a second one fails. */
  const kept = async (state, scales) => {
    await value(
      cdp,
      `void (window.__layouts = new Set([${LAYOUT}]), (function frame() { if (!window.__layouts) return; window.__layouts.add(${LAYOUT}); requestAnimationFrame(frame); })())`,
    );
    for (const scale of scales) await pinched(scale);
    const layouts = await value(
      cdp,
      "(() => { const seen = [...window.__layouts]; window.__layouts = null; return seen; })()",
    );
    if (layouts.length !== 1 || layouts[0].startsWith("unreadable"))
      throw new Error(`${state}, the page kept no one layout: ${layouts.join(" | ")}`);
    return layouts[0];
  };
  const laidOutAs = (layout, state) =>
    waitFor(cdp, `${LAYOUT} === ${JSON.stringify(layout)}`, 5_000, `${state}, not ${layout}`);
  await played(
    cdp,
    origin,
    "Text to password",
    "First?",
    async () => {
      const down = await kept("Magnified", [2, 1]);
      assertEqual(
        await heightInBrokenRoom(cdp),
        "298.5 of 299",
        "The conversation is rounded at a lower density than a phone's",
      );
      await keyboard(cdp, UP);
      await waitFor(cdp, `${KEYBOARD} === 'raised'`, 5_000, "The keyboard did not read as raised");
      await delay(300);
      const up = await kept("Magnified with the keyboard up", [2]);
      await keyboard(cdp, DOWN);
      await pinched(2);
      await laidOutAs(down, "The keyboard closed on the magnified page");
      await keyboard(cdp, UP);
      await pinched(2);
      await laidOutAs(up, "The keyboard rose on the magnified page");
      await pinched(1);
      await keyboard(cdp, DOWN);
      await pinched(1.3);
      const [x, y, from] = await value(
        cdp,
        `(() => { const r = document.querySelector('.transcript-scroll').getBoundingClientRect(); const v = visualViewport; return [v.width / 2, (r.top + v.offsetTop + v.height) / 2 - v.offsetTop, v.offsetTop].map(Math.round); })()`,
      );
      await cdp.call("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
      for (let moved = 25; moved <= 200; moved += 25) {
        await cdp.call("Input.dispatchTouchEvent", {
          type: "touchMove",
          touchPoints: [{ x, y: y - moved }],
        });
        await delay(16);
      }
      await cdp.call("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      await waitFor(
        cdp,
        `(() => { const v = visualViewport; const r = ${FIELD}.getBoundingClientRect(); return v.offsetTop > ${from} + 50 && r.top >= v.offsetTop && r.bottom <= v.offsetTop + v.height; })()`,
        5_000,
        "A finger over the conversation did not bring the message field into view",
      );
      await laidOutAs(down, "A finger moved the magnified page");
    },
    { rise: false },
  );
  await played(
    cdp,
    origin,
    "Text to password",
    "First?",
    async () => {
      for (const [width, screenWidth] of [
        [961, 961],
        [696, 720],
      ]) {
        await keyboard(cdp, 700, width, screenWidth);
        await delay(300);
        await kept(`Magnified in a window ${width} px wide`, [1.0005, 1.7, 1]);
      }
    },
    { width: 961, rise: false },
  );
  // "Desktop site" in Chrome's menu: the browser ignores the page's own viewport width and takes 980 px.
  const desktopSite = await addInitScript(
    cdp,
    "new MutationObserver((changes, observer) => { const viewport = document.querySelector('meta[name=viewport]'); if (viewport) { observer.disconnect(); viewport.content = 'viewport-fit=cover'; } }).observe(document, { subtree: true, childList: true })",
  );
  try {
    await played(
      cdp,
      origin,
      "Text to password",
      "First?",
      async () => {
        await keyboard(cdp, 700, 979);
        const fit = 979 / 980;
        await pinched(fit);
        await kept("The desktop's page magnified", [1, 1.07557, 1.7, fit]);
      },
      { width: 979, rise: false },
    );
  } finally {
    await removeInitScript(cdp, desktopSite);
  }
}

/**
 * What a player magnifies the page to read stays (#7930): a finger that scrolls or pinches leaves the refusal's notice,
 * and a tap clears it; the notification panel keeps its place on the page, so that a finger brings its far side into view.
 */
export async function softKeyboardMagnifiedNoticesScenario(cdp, origin) {
  const NOTICE = "!!document.querySelector('.composer-notice')?.textContent.trim()";
  const VIEW = "[visualViewport.offsetLeft, visualViewport.offsetTop].map(Math.round).join()";
  const SCROLLED = "Math.round(document.querySelector('.transcript-scroll').scrollTop)";
  /**
   * A hand on the part of the page that shows as it lands: `fingers` touches at points given as shares of that part's
   * width and height, beyond which no finger lands.
   */
  const hand = async () => {
    const [width, height] = await value(cdp, "[visualViewport.width, visualViewport.height]");
    return (type, ...points) =>
      cdp.call("Input.dispatchTouchEvent", {
        type,
        touchPoints: points.map(([x, y], id) => ({ x: x * width, y: y * height, id })),
      });
  };
  /** What `place` reads once it is the same twice, a tenth of a second apart. */
  const rested = async (place) => {
    let last;
    for (let tries = 0; tries < 50; tries += 1, await delay(100)) {
      const now = await value(cdp, place);
      if (now === last) return now;
      last = now;
    }
    throw new Error(`${place} still moved after 5 s, at ${last}`);
  };
  /** One finger from `from` to `to` in steps, as a person moves it, which must change what `place` reads. */
  const swipe = async ([x, y], [toX, toY], place) => {
    const before = await rested(place);
    const fingers = await hand();
    await fingers("touchStart", [x, y]);
    for (let step = 1; step <= 8; step += 1) {
      await fingers("touchMove", [x + ((toX - x) * step) / 8, y + ((toY - y) * step) / 8]);
      await delay(16);
    }
    await fingers("touchEnd");
    if ((await rested(place)) === before)
      throw new Error(`A finger moved nothing: ${place} stayed ${before}`);
  };
  await played(
    cdp,
    origin,
    "Tall question",
    "Tall question",
    async () => {
      await waitFor(
        cdp,
        `[...document.querySelectorAll('[data-foreground-controls] button')].some((b) => b.textContent.trim() === 'Left')`,
        8_000,
        "No choice to answer wrongly",
      );
      const stays = async (after) => {
        if (!(await value(cdp, NOTICE))) throw new Error(`The notice went after ${after}`);
      };
      // A page of its own, unlike a room's (`hosted.mjs`), keeps a phone's pull to refresh off itself (#7965).
      const pullStaysOff = async (size) =>
        assertEqual(
          await value(cdp, "getComputedStyle(document.documentElement).overscrollBehaviorY"),
          "contain",
          `A finger moving down could load the page again, ${size}`,
        );
      await pullStaysOff("at the normal size");
      assertEqual(
        await heightInBrokenRoom(cdp),
        "298 of 298",
        "The conversation is not as high as it counts",
      );
      await evaluate(cdp, `${FIELD}.select()`);
      await insertText(cdp, "neither");
      await touch(cdp, SEND);
      await waitFor(cdp, NOTICE, 8_000, "No notice after a refused answer");
      await delay(300);
      // Down, as the conversation stands at its end.
      await swipe([0.5, 0.67], [0.5, 0.8], SCROLLED);
      await stays("a finger scrolled the conversation");
      let fingers = await hand();
      const spread = (by) => [
        [0.38 - by, 0.3],
        [0.62 + by, 0.3],
      ];
      await fingers("touchStart", spread(0)[0]);
      await fingers("touchStart", ...spread(0));
      for (let step = 1; step <= 8; step += 1) {
        await fingers("touchMove", ...spread(step * 0.03));
        await delay(16);
      }
      await fingers("touchEnd");
      await rested("visualViewport.scale");
      if (!((await value(cdp, "visualViewport.scale")) > 1.5))
        throw new Error("Two fingers did not magnify the page");
      await stays("two fingers magnified the page");
      await pullStaysOff("magnified");
      await swipe([0.8, 0.5], [0.3, 0.5], VIEW);
      await stays("a finger moved the magnified page");
      // The page rests by now: a finger that lands on a moving page stops it, and is no tap.
      fingers = await hand();
      await fingers("touchStart", [0.5, 0.5]);
      await delay(120);
      await fingers("touchEnd");
      await waitFor(cdp, `!${NOTICE}`, 5_000, "The notice stayed after a tap");

      await cdp.call("Emulation.setPageScaleFactor", { pageScaleFactor: 1 });
      await delay(300);
      await touch(cdp, "document.querySelector('[data-notification-bell]')");
      const PANEL = "document.querySelector('[data-player-notification-panel]')";
      await waitFor(cdp, `!!${PANEL}`, 5_000, "No notification panel");
      await delay(400);
      const place = () =>
        value(
          cdp,
          `(() => { const { left, top, right } = ${PANEL}.getBoundingClientRect(); return [left, top, right].map(Math.round).join(); })()`,
        );
      const shown = await place();
      await cdp.call("Emulation.setPageScaleFactor", { pageScaleFactor: 3 });
      await delay(500);
      const farSide = `${PANEL}.getBoundingClientRect().right <= visualViewport.offsetLeft + visualViewport.width`;
      for (let turn = 0; turn < 5 && !(await value(cdp, farSide)); turn += 1)
        await swipe([0.9, 0.35], [0.1, 0.35], VIEW);
      const now = await place();
      if (now !== shown)
        throw new Error(`The panel moved on the magnified page, from ${shown} to ${now}`);
      if (!(await value(cdp, farSide)))
        throw new Error("A finger did not bring the panel's far side into view");
    },
    { rise: false, density: 2 },
  );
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
 * A hint of more than one line shows whole before anything is typed (#8039). Then a long answer typed with the keyboard
 * down, as on a hardware keyboard: the composer grows past the room the question left, and the conversation keeps its
 * end, so "Your word?" shows whole and Return to latest stays hidden, and the answer sent is followed: "Secret?" shows
 * whole (#6591).
 */
export async function softKeyboardComposerGrowthScenario(cdp, origin) {
  await played(
    cdp,
    origin,
    ["Long answer", "Left"],
    "Your word?",
    async () => {
      const hint = await value(
        cdp,
        `(() => { const field = ${FIELD}; const { lineHeight, paddingTop, paddingBottom } = getComputedStyle(field); const px = Number.parseFloat; return { hint: field.placeholder, lines: Math.round((field.scrollHeight - px(paddingTop) - px(paddingBottom)) / px(lineHeight)), cut: field.scrollHeight - field.clientHeight }; })()`,
      );
      if (!hint.hint.startsWith("The way") || hint.lines < 2 || hint.cut > 0)
        throw new Error(
          `The hint does not show whole on lines of its own: ${JSON.stringify(hint)}`,
        );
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

/**
 * A form's upper field typed on a phone's keyboard, which gives each letter as key 229, and sent: the focus the field's
 * button gets back above the conversation is no scroll of the player's, so the question after the form shows (#8617).
 */
export async function softKeyboardFormFieldScenario(cdp, origin) {
  const field = "document.querySelector('[data-form-field=name]')";
  await played(
    cdp,
    origin,
    "Form field",
    "Who?",
    async () => {
      await touch(cdp, field);
      await waitFor(cdp, `document.activeElement === ${FIELD}`, 5_000, "The field took no focus");
      await keyboard(cdp, UP);
      await waitFor(cdp, `${KEYBOARD} === 'raised'`, 5_000, "The keyboard did not read as raised");
      const letter = { key: "Unidentified", code: "", windowsVirtualKeyCode: 229 };
      await cdp.call("Input.dispatchKeyEvent", { type: "rawKeyDown", ...letter });
      await insertText(cdp, "a");
      await cdp.call("Input.dispatchKeyEvent", { type: "keyUp", ...letter });
      await touch(cdp, SEND);
      await waitFor(
        cdp,
        `document.activeElement === ${field}`,
        5_000,
        "No focus back at the field",
      );
      await delay(300);
      await value(cdp, "document.querySelector('[data-form-actions] button').click(); 0");
      await waitFor(cdp, said("Last?"), 8_000, "No Last?");
      await delay(1000);
      await shownWhole(cdp, "Last?");
    },
    { rise: false },
  );
}
