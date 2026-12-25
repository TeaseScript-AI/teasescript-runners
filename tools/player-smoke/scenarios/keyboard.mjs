/*
 * The Playroom's keyboard as the owner decided it (#3564): the conversation scrolls by key without having focus, Space
 * on it never scrolls and does what it does in the empty composer, a held key presses no new button, and Return to
 * latest gives focus back to the composer; a link's button whose tab the browser blocked has the default focus; the
 * composer has default focus after a key, never after a touch, and after a mouse only with a desktop's pointers (#6793).
 * A link in the conversation keeps focus while messages arrive past it, and Tab goes on from it (#6920); its whole
 * address shows and can be read to its end (#8610). The composer takes the focus that goes with its control, and no
 * other (#8598).
 * Each compared state is read in the page, in one evaluate, once the view settled; the waits between the moves read a
 * predicate there.
 */
import { POINTERS, withMachine } from "../machine.mjs";
import {
  addInitScript,
  clickLabelled,
  delay,
  evaluate,
  focusSeen,
  insertText,
  key,
  navigate,
  physicalClick,
  physicalClickOn,
  pressEnter,
  pressSpace,
  removeInitScript,
  setViewport,
  touchTapOn,
  typeInto,
  waitFor,
} from "../driver.mjs";

const KEYS = `window.__keys = {
  read() {
    const view = document.querySelector('.transcript-scroll');
    const field = document.querySelector('[data-composer-input]');
    const active = document.activeElement;
    const first = view.querySelector('.transcript-entry[aria-posinset="1"]');
    return {
      top: Math.round(view.scrollTop),
      // The first message's top below the view's top, or null where it is not drawn.
      first: first && Math.round(first.getBoundingClientRect().top - view.getBoundingClientRect().top),
      distance: Math.round(view.scrollHeight - view.clientHeight - view.scrollTop),
      focus: active === view ? 'conversation' : active === field ? 'field' : active === document.body ? 'nothing'
        : active?.textContent?.trim() || active?.tagName,
      caret: field && [field.selectionStart, field.selectionEnd],
      text: field?.value,
      latest: document.querySelector('.return-to-latest') !== null,
      controls: [...document.querySelectorAll('[data-foreground-controls] button')].map((button) => button.textContent.trim()),
    };
  },
  settled() {
    const view = document.querySelector('.transcript-scroll');
    return new Promise((resolve) => {
      let [seen, still, since] = [null, 0, performance.now()];
      const frame = () => {
        const now = JSON.stringify(window.__keys.read());
        if (now !== seen) [seen, still, since] = [now, 0, performance.now()];
        else still += 1;
        if (still >= 10 && performance.now() - since >= 150) resolve(window.__keys.read());
        else requestAnimationFrame(frame);
      };
      requestAnimationFrame(frame);
    });
  },
};`;
const settled = (cdp) => evaluate(cdp, "return window.__keys.settled();");
const field = "document.querySelector('[data-composer-input]')";
const view = "document.querySelector('.transcript-scroll')";

function expect(holds, what, state) {
  if (!holds) throw new Error(`Keyboard: ${what}: ${JSON.stringify(state)}`);
}

async function pressShiftSpace(cdp) {
  for (const type of ["keyDown", "keyUp"])
    await cdp.call("Input.dispatchKeyEvent", {
      type,
      key: " ",
      code: "Space",
      windowsVirtualKeyCode: 32,
      modifiers: 8,
      ...(type === "keyDown" ? { text: " " } : {}),
    });
}

async function holdEnter(cdp, focused) {
  const enter = { key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 };
  await cdp.call("Input.dispatchKeyEvent", { type: "keyDown", ...enter, text: "\r" });
  await waitFor(cdp, focused, 8_000, "Keyboard: focus did not reach the button");
  for (let repeat = 0; repeat < 3; repeat += 1)
    await cdp.call("Input.dispatchKeyEvent", {
      type: "keyDown",
      ...enter,
      text: "\r",
      autoRepeat: true,
    });
  await cdp.call("Input.dispatchKeyEvent", { type: "keyUp", ...enter });
}

async function scrollKeys(cdp, origin) {
  await navigate(cdp, `${origin}/player/?package=smart-follow`);
  await waitFor(cdp, `!!document.querySelector('[data-session-activation] button')`);
  await physicalClick(cdp, "[data-session-activation] button");
  await waitFor(
    cdp,
    `document.querySelector('.transcript-entry')?.getAttribute('aria-setsize') === '41' && !!${field} && !${field}.readOnly`,
    8_000,
    "Keyboard: the smart-follow package did not show its 41 rows and an editable field",
  );
  await evaluate(cdp, KEYS);
  await focusSeen(cdp, field);
  await key(cdp, "Home");
  const home = await settled(cdp);
  expect(
    home.first !== null && Math.abs(home.first) <= 1 && home.focus === "field",
    "Home in the empty composer scrolls to the first message",
    home,
  );
  await key(cdp, "End");
  const end = await settled(cdp);
  expect(
    end.distance <= 2 && !end.latest && end.focus === "field",
    "End in the empty composer scrolls to the latest",
    end,
  );
  await insertText(cdp, "Draft one\nDraft two");
  const typed = await settled(cdp);
  await key(cdp, "PageUp");
  await waitFor(
    cdp,
    "window.__keys.read().latest",
    8_000,
    "Keyboard: Page Up showed no Return to latest",
  );
  const page = await settled(cdp);
  expect(
    page.latest && page.focus === "field" && String(page.caret) === String(typed.caret),
    "Page Up in a composer with text scrolls the conversation and leaves the caret",
    { typed, page },
  );
  await key(cdp, "Home");
  const caret = await settled(cdp);
  expect(
    caret.top === page.top && caret.caret[0] === "Draft one\n".length,
    "Home in a composer with text moves the caret, not the conversation",
    { page, caret },
  );
  await physicalClick(cdp, ".return-to-latest");
  const returned = await settled(cdp);
  expect(
    returned.distance <= 2 && !returned.latest && returned.focus === "field",
    "Return to latest gives focus back to the composer",
    returned,
  );
  await typeInto(cdp, "[data-composer-input]", "");
  await key(cdp, "PageUp");
  await focusSeen(cdp, view);
  const before = await settled(cdp);
  await pressSpace(cdp);
  const space = await settled(cdp);
  await pressShiftSpace(cdp);
  const shiftSpace = await settled(cdp);
  expect(
    before.focus === "conversation" &&
      space.top === before.top &&
      shiftSpace.top === before.top &&
      shiftSpace.text === "",
    "Space and Shift+Space on the conversation do not scroll it",
    { before, space, shiftSpace },
  );
  // Two presses in a row each scroll their page, the second from where the first goes.
  await key(cdp, "End");
  const bottom = await settled(cdp);
  await key(cdp, "PageUp");
  await key(cdp, "PageUp");
  const twice = await settled(cdp);
  expect(
    twice.distance - bottom.distance >= 2 * (page.distance - typed.distance) - 2,
    "two Page Ups in a row scroll two pages",
    { bottom, page, twice },
  );
}

async function buttonKeys(cdp, origin) {
  await navigate(cdp, `${origin}/player/?package=composer-area`);
  await waitFor(cdp, `!!document.querySelector('[data-session-activation] button')`);
  await physicalClick(cdp, "[data-session-activation] button");
  await waitFor(
    cdp,
    `[...document.querySelectorAll('[data-foreground-controls] button')].some((button) => button.textContent.trim() === 'Form')`,
    8_000,
    "Keyboard: composer-area showed no Form",
  );
  await evaluate(cdp, KEYS);
  await clickLabelled(cdp, "Form", "[data-foreground-controls] button");
  const name = `document.querySelector('button[data-form-field="name"]')`;
  await waitFor(cdp, `!!${name}`, 8_000, "Keyboard: the form showed no name field");
  await physicalClick(cdp, 'button[data-form-field="name"]');
  await waitFor(
    cdp,
    `document.activeElement === ${field}`,
    8_000,
    "Keyboard: the name field did not open",
  );
  await insertText(cdp, "Bea");
  await holdEnter(
    cdp,
    `document.activeElement === ${name} && !document.querySelector('[data-editing]')`,
  );
  const held = await evaluate(
    cdp,
    `return window.__keys.settled().then((state) => ({ ...state, onField: document.activeElement === ${name}, editing: !!document.querySelector('[data-editing]') }));`,
  );
  expect(
    held.onField && !held.editing,
    "a held Enter does not press the field's button that took focus while it was down",
    held,
  );
  await clickLabelled(cdp, "Continue", "[data-foreground-controls] button");
  await waitFor(
    cdp,
    `window.__keys.read().controls.includes('Done')`,
    8_000,
    "Keyboard: no Done after the form",
  );
  await focusSeen(cdp, view);
  await pressShiftSpace(cdp);
  const shiftSpace = await settled(cdp);
  expect(
    String(shiftSpace.controls) === "Done",
    "Shift+Space on the conversation does nothing",
    shiftSpace,
  );
  await pressSpace(cdp);
  await waitFor(
    cdp,
    `!window.__keys.read().controls.includes('Done')`,
    8_000,
    "Keyboard: Space on the conversation did not press the preselected Done",
  );
}

/**
 * `composer-states`' automatic link after a choice clicked by mouse, its tab blocked (`window.open` gives `null`): the
 * link's button the Playroom's own attempt hid shows again with the default focus.
 */
async function blockedLinkFocus(cdp, origin) {
  const blocked = await addInitScript(
    cdp,
    "window.__opens = 0; window.open = () => { window.__opens += 1; return null; };",
  );
  try {
    await navigate(cdp, `${origin}/player/?package=composer-states`);
    await waitFor(cdp, `!!document.querySelector('[data-session-activation] button')`);
    await physicalClick(cdp, "[data-session-activation] button");
    await waitFor(
      cdp,
      `[...document.querySelectorAll('.transcript-entry')].some((row) => row.textContent.includes('Your word?'))`,
      10_000,
      "Keyboard: composer-states asked no word",
    );
    await delay(500);
    await typeInto(cdp, "[data-composer-input]", "x");
    await pressEnter(cdp);
    await waitFor(
      cdp,
      `[...document.querySelectorAll('[data-foreground-controls] button')].some((button) => button.textContent.trim() === 'Link')`,
      8_000,
      "Keyboard: composer-states showed no Link",
    );
    await clickLabelled(cdp, "Link", "[data-foreground-controls] button");
    await waitFor(
      cdp,
      `window.__opens === 1 && !!document.querySelector('[data-open-url]')`,
      8_000,
      "Keyboard: no link button after one blocked attempt",
    );
    await delay(300);
    const state = await evaluate(
      cdp,
      "return { focused: !!document.activeElement?.matches('[data-open-url]'), visibility: document.visibilityState };",
    );
    expect(
      state.focused && state.visibility === "visible",
      "a link's button shown after its blocked tab has the default focus",
      state,
    );
  } finally {
    await removeInitScript(cdp, blocked);
  }
}

// The first mounted link holds focus while messages arrive and the rows that follow the end move past its row: it stays
// active and Tab goes on from it to the next element (#6920). Focused after a click, it shows no ring, so the
// conversation does not bring it into view.
async function focusedRowKept(cdp, origin) {
  await navigate(cdp, `${origin}/player/?package=links-arriving`);
  await waitFor(cdp, `!!document.querySelector('[data-session-activation] button')`);
  await physicalClick(cdp, "[data-session-activation] button");
  await waitFor(
    cdp,
    `document.querySelector('.transcript-entry')?.getAttribute('aria-setsize') === '41' && !!${field} && !${field}.readOnly`,
    8_000,
    "Keyboard: the links-arriving package did not show its 41 rows and an editable field",
  );
  await evaluate(cdp, KEYS);
  await settled(cdp);
  // A click on the conversation takes focus from the composer's field, whose ring a script's focus would carry on.
  await physicalClickOn(
    cdp,
    `[...${view}.querySelectorAll('[data-slot="bubble-content"]')].at(-1)`,
    "the last message",
  );
  await settled(cdp);
  await evaluate(
    cdp,
    `window.__held = ${view}.querySelector('a[href]');
    window.__heldRow = Number(window.__held.closest('.transcript-entry').getAttribute('aria-posinset'));
    window.__held.focus({ preventScroll: true });`,
  );
  // Arrivals until every other mounted row lies after the link's.
  const passed = `return [...${view}.querySelectorAll('.transcript-entry')]
    .map((row) => Number(row.getAttribute('aria-posinset')))
    .every((position) => position === window.__heldRow || position > window.__heldRow + 1);`;
  for (let count = 42; !(await evaluate(cdp, passed)); count += 1) {
    if (count > 100)
      expect(false, "sixty arrivals move the rows past the focused link", {
        ...(await settled(cdp)),
        ...(await evaluate(
          cdp,
          `const rows = [...${view}.querySelectorAll('.transcript-entry')].map((row) => Number(row.getAttribute('aria-posinset')));
          return { held: window.__heldRow, rows: [rows[0], rows[1], rows.at(-1)], ring: window.__held.matches(':focus-visible'),
            linkTop: Math.round(window.__held.getBoundingClientRect().top - ${view}.getBoundingClientRect().top) };`,
        )),
      });
    await evaluate(
      cdp,
      "[...document.querySelectorAll('button')].find((button) => button.textContent.trim() === 'Append one').click();",
    );
    await waitFor(
      cdp,
      `${view}.querySelector('.transcript-entry')?.getAttribute('aria-setsize') === '${count}'`,
      8_000,
      `Keyboard: message ${count} did not arrive`,
    );
    await settled(cdp);
  }
  const held = await evaluate(
    cdp,
    `const held = window.__held;
    const tabbable = [...document.querySelectorAll('a[href], button:not([disabled]), input:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])')]
      .filter((element) => element.getClientRects().length > 0 && getComputedStyle(element).visibility !== 'hidden');
    window.__next = tabbable[tabbable.indexOf(held) + 1] ?? null;
    return { active: document.activeElement === held, connected: held.isConnected, focus: window.__keys.read().focus };`,
  );
  expect(
    held.active && held.connected,
    "a focused link keeps focus as messages arrive past its row",
    held,
  );
  await cdp.call("Input.dispatchKeyEvent", {
    type: "keyDown",
    key: "Tab",
    code: "Tab",
    windowsVirtualKeyCode: 9,
  });
  await cdp.call("Input.dispatchKeyEvent", {
    type: "keyUp",
    key: "Tab",
    code: "Tab",
    windowsVirtualKeyCode: 9,
  });
  const next = await evaluate(
    cdp,
    "return { next: window.__next !== null && document.activeElement === window.__next, focus: window.__keys.read().focus };",
  );
  expect(next.next, "Tab from that link reaches the element after it", next);
}

// The link with a keyboard's focus shows its address, the one it opens, while the conversation shows the link; a link
// under the mouse shows its own alone meanwhile; and the arrows read an address the window is too low for (#8610).
async function linkAddresses(cdp, origin) {
  await setViewport(cdp, 620, 420, { touch: false });
  await navigate(cdp, `${origin}/player/?package=link-addresses`);
  await waitFor(cdp, `!!document.querySelector('[data-session-activation] button')`);
  await physicalClick(cdp, "[data-session-activation] button");
  await waitFor(
    cdp,
    `document.querySelector('.transcript-entry')?.getAttribute('aria-setsize') === '34' && !!${field}`,
  );
  await evaluate(cdp, KEYS);
  // A key in the composer's field is editing, after which a script's focus still counts as the mouse's.
  await evaluate(cdp, "document.activeElement.blur();");
  await key(cdp, "Home");
  await waitFor(cdp, `${view}.querySelectorAll('a').length === 3`);
  await settled(cdp);
  const link = (index) => `${view}.querySelectorAll('a')[${index}]`;
  const shows = (index, what) =>
    waitFor(
      cdp,
      `(() => {
        const tips = [...document.querySelectorAll('[data-link-address]')].filter((tip) => tip.checkVisibility({ visibilityProperty: true }));
        const link = ${index === null ? null : link(index)};
        if (link === null) return tips.length === 0;
        const described = document.getElementById(link.getAttribute('aria-describedby'));
        return tips.length === 1 && tips[0].contains(described) && described.textContent.trim() === link.href
          && tips[0].querySelector('span').textContent === link.href;
      })()`,
      8_000,
      `Keyboard: ${what}`,
    );
  const mouse = async (x, y) => {
    for (const step of [0, 1])
      await cdp.call("Input.dispatchMouseEvent", { type: "mouseMoved", x: x + step, y });
  };

  await evaluate(cdp, `${link(0)}.focus();`);
  await shows(0, "a link with a keyboard's focus did not show its address");
  const change = (label) =>
    evaluate(
      cdp,
      `[...document.querySelectorAll('button')].find((button) => button.textContent.trim() === '${label}').click();`,
    );
  await change("Change the notes");
  await waitFor(cdp, `${link(0)}.href === 'https://two.example/notes'`);
  await shows(0, "a changed link did not show and describe its new address");

  const at = await evaluate(
    cdp,
    `const box = ${link(1)}.getBoundingClientRect();
    return { x: Math.round(box.left + 10), y: Math.round(box.top + box.height / 2) };`,
  );
  await mouse(at.x, at.y);
  await shows(1, "the link under the mouse did not show its address alone");

  // Longer than the tooltip's delay, so that a hover that still waits would have shown by then.
  const stays = async (index, what) => {
    await delay(1_000);
    await shows(index, what);
  };
  // A scroll that moves the page a little under a mouse that stands still, on the link or, with `off`, away from it.
  const nudge = async (deltaY, { off = false } = {}) => {
    const from = (await settled(cdp)).top;
    await cdp.call("Input.dispatchMouseEvent", {
      type: "mouseWheel",
      x: at.x + 1,
      y: at.y,
      deltaX: 0,
      deltaY,
    });
    await waitFor(cdp, `${view}.scrollTop !== ${from}`);
    const { top } = await settled(cdp);
    const hit = await evaluate(
      cdp,
      `const under = document.elementFromPoint(${at.x + 1}, ${at.y})?.closest('a') ?? null;
      return under === ${off ? "null" : link(1)};`,
    );
    expect(hit && top === from + deltaY, `the mouse is ${off ? "off" : "still on"} the link`, {
      from,
      top,
      hit,
    });
  };
  const focus = () => evaluate(cdp, `${link(0)}.blur(); ${link(0)}.focus();`);
  // What the browser sends when the player goes to another tab and comes back with the mouse where it was, at `x`: the
  // focused link loses the focus and gets it again, and on a scaled display the mouse's place is up to a pixel off.
  const comeBack = (x, y) =>
    evaluate(
      cdp,
      `const focused = document.activeElement, under = document.elementFromPoint(${x + 1}, ${y});
      const place = { bubbles: true, pointerType: 'mouse', clientX: ${x + 1}, clientY: ${y} };
      focused.dispatchEvent(new FocusEvent('blur'));
      under.dispatchEvent(new PointerEvent('pointerout', { ...place, relatedTarget: null }));
      focused.dispatchEvent(new FocusEvent('focus'));
      for (const type of ['pointerover', 'pointermove']) under.dispatchEvent(new PointerEvent(type, place));`,
    );
  await nudge(6);
  await stays(1, "a small scroll took the address of the link under the mouse");
  await focus();
  await shows(0, "a later focus did not show its address over the mouse's");
  await nudge(-6);
  await stays(0, "a small scroll gave the mouse's link the address back over a later focus");
  await comeBack(at.x + 1, at.y);
  await stays(0, "a mouse that stood still took the address when the player came back to the page");
  await mouse(at.x + 4, at.y);
  await shows(1, "a mouse that moves on its link did not show its address");
  await comeBack(at.x + 5, at.y);
  await stays(1, "an earlier focus took the address when the player came back to the page");
  // Slowly over the room between the link and its tooltip, where Reka's own tooltips stay open.
  const between = await evaluate(
    cdp,
    `const tip = document.querySelector('[data-link-address]').getBoundingClientRect();
    const link = ${link(1)}.getBoundingClientRect();
    return (Math.max(tip.top, link.top) + Math.min(tip.bottom, link.bottom)) / 2;`,
  );
  await mouse(at.x + 4, between);
  await delay(600);
  await mouse(at.x + 4, between);
  await shows(1, "a mouse on its slow way to the tooltip lost the address");
  await mouse(5, 5);
  await shows(0, "the focused link's address did not come back");

  await evaluate(cdp, `${link(0)}.blur();`);
  await stays(null, "an address stayed without a focus or a mouse");
  await focus();
  await key(cdp, "Escape");
  await comeBack(6, 5);
  await stays(null, "an address closed with Escape came back with the player");
  await evaluate(cdp, `${link(0)}.blur();`);
  await mouse(at.x, at.y);
  await key(cdp, "Escape");
  await stays(null, "a waiting hover came after Escape");
  await mouse(5, 5);
  await mouse(at.x, at.y);
  await focus();
  await stays(0, "a waiting hover came over a later focus");
  await mouse(5, 5);
  await evaluate(cdp, `${link(0)}.blur();`);
  await mouse(at.x, at.y);
  await shows(1, "the link under the mouse did not show its address without a focus");
  await nudge(6);
  await stays(1, "a small scroll without a focus took the address of the link under the mouse");
  await nudge(-6);
  // Off the link and not yet on the next one, with the link still in the conversation's view.
  await nudge(22, { off: true });
  await stays(null, "an address stayed after the page took its link from under the mouse");
  await nudge(-22);

  await focus();
  await mouse(at.x + 4, at.y);
  await shows(1, "the link under the mouse did not show its address again");
  await change("Write the summary out");
  await shows(0, "the focused link's address did not come back when the other link's went");
  await mouse(5, 5);

  // Just above the conversation's view, over the stage, not out of the window, where the tooltip hides by itself.
  const above = `return ${link(0)}.getBoundingClientRect().bottom <= ${view}.getBoundingClientRect().top;`;
  for (let press = 0; press < 10 && !(await evaluate(cdp, above)); press += 1) {
    await key(cdp, "ArrowDown");
    await settled(cdp);
  }
  const top = await evaluate(cdp, `return ${link(0)}.getBoundingClientRect().top;`);
  expect(top > 0 && (await evaluate(cdp, above)), "the link stands above the view", { top });
  await shows(null, "an address stayed after its link left the view");
  await key(cdp, "Home");
  await shows(0, "the address did not come back with its link");

  await evaluate(cdp, `${link(2)}.focus();`);
  await shows(2, "the long address did not show");
  const span = "document.querySelector('[data-link-address] > span')";
  const atEnd = `${span}?.scrollTop > 0 && ${span}.scrollTop + ${span}.clientHeight >= ${span}.scrollHeight - 1`;
  const before = await settled(cdp);
  for (let press = 0; press < 40 && !(await evaluate(cdp, `return ${atEnd};`)); press += 1)
    await key(cdp, "ArrowDown");
  const after = await settled(cdp);
  expect(
    (await evaluate(cdp, `return ${atEnd};`)) && after.top === before.top,
    "Arrow Down reads a long address to its end with the conversation still",
    { before, after },
  );
}

export { POINTERS };

/** A browser with `pointers`, one of `POINTERS`; `run` gets its DevTools connection. */
export const withPointers = (pointers, run) => withMachine({ pointers }, run);

export async function keyboardScenario(cdp, origin) {
  await setViewport(cdp, 1280, 800);
  await scrollKeys(cdp, origin);
  await buttonKeys(cdp, origin);
  await blockedLinkFocus(cdp, origin);
  await focusedRowKept(cdp, origin);
  await linkAddresses(cdp, origin);
}

const composerFocused = "return document.activeElement?.matches('[data-composer-input]') ?? false;";
const START = "document.querySelector('[data-session-activation] button')";
const button = (label) =>
  `[...document.querySelectorAll('[data-foreground-controls] button')].find((button) => button.textContent.trim() === ${JSON.stringify(label)})`;

/** A press of the element `expression` evaluates to, by `input`: `mouse`, `touch` or `key` (Enter on it). */
async function press(cdp, input, expression) {
  if (input === "mouse") return physicalClickOn(cdp, expression);
  if (input === "touch") return touchTapOn(cdp, expression);
  await evaluate(cdp, `${expression}.focus(); return true;`);
  return pressEnter(cdp);
}

const every = (answers) => ({ mouse: answers, touch: answers, touchWithHover: answers });
/**
 * Each cell's press on Start and on the first choice, and the composer's expected focus after each, per `POINTERS`
 * kind (#6793): never after a touch; always after a key; after a mouse only with a desktop's pointers, as on a phone a
 * mouse's press raises the keyboard too. The last input decides, so two cells mix inputs.
 */
const FOCUS_CELLS = [
  [
    "mouse",
    "mouse",
    { mouse: [true, true], touch: [false, false], touchWithHover: [false, false] },
  ],
  ["touch", "touch", every([false, false])],
  ["key", "key", every([true, true])],
  ["key", "touch", every([true, false])],
  ["touch", "key", every([false, true])],
];

/**
 * The composer's default focus after Start and after a choice (`FOCUS_CELLS`), each cell's answers printed, then
 * compared. No touch emulation: CDP's rewrites every browser's pointer and hover media queries to touch only, while a
 * dispatched touch still arrives as a touch pointer (read with and without it on the smoke's Chromium, #6793).
 */
export async function defaultFocusScenario(origin) {
  const cells = [];
  for (const pointers of Object.keys(POINTERS))
    await withPointers(POINTERS[pointers], async (cdp) => {
      await setViewport(cdp, 392, 745, { touch: false });
      for (const [onStart, onChoice, expected] of FOCUS_CELLS) {
        const name = `Default focus (${pointers}, ${onStart} then ${onChoice})`;
        await navigate(cdp, `${origin}/player/?package=page-timed`);
        await waitFor(cdp, `!!${START}`, 15_000, `${name}: no Start`);
        await press(cdp, onStart, START);
        await waitFor(cdp, `!!${button("Right")}`, 10_000, `${name}: no choice`);
        await delay(300);
        const afterStart = await evaluate(cdp, composerFocused);
        await press(cdp, onChoice, button("Right"));
        await waitFor(cdp, `!!${button("Far")}`, 10_000, `${name}: no 2nd choice`);
        await delay(300);
        const afterChoice = await evaluate(cdp, composerFocused);
        cells.push({
          pointers,
          onStart,
          onChoice,
          afterStart,
          afterChoice,
          expected: expected[pointers],
        });
      }
    });
  for (const cell of cells) console.log(`default focus: ${JSON.stringify(cell)}`);
  const wrong = cells.filter(
    (cell) => cell.afterStart !== cell.expected[0] || cell.afterChoice !== cell.expected[1],
  );
  expect(wrong.length === 0, "default focus by the input pressed", wrong);
}

/** Stands on the button `label` (`selector` its kind), as a player's Tab does, and waits until it is gone. */
async function standUntilGone(cdp, selector, label, meanwhile = async () => {}) {
  const find = `[...document.querySelectorAll(${JSON.stringify(selector)})].find((one) => one.textContent.trim() === ${JSON.stringify(label)})`;
  await waitFor(cdp, `!!${find}`, 10_000, `Focus: no ${label}`);
  const stood = await evaluate(
    cdp,
    `const one = ${find}; one.focus(); return document.activeElement === one;`,
  );
  expect(stood, `${label} takes the focus`, stood);
  await meanwhile();
  await waitFor(cdp, `!${find}`, 10_000, `Focus: ${label} stayed`);
}

/**
 * A control that goes with the focus on it (#8598): the composer takes the focus, so the answer typed next arrives, or
 * the first button of a choice that follows; but not after a touch, whose keyboard it would raise, nor where the player
 * left the focus on nothing.
 */
export async function lostFocusScenario(origin) {
  const TIMED = "[data-foreground-controls] button";
  const PERMANENT = "[data-permanent-button]";
  const heard = (text) =>
    `[...document.querySelectorAll('.transcript-entry')].some((row) => row.textContent.includes(${JSON.stringify(text)}))`;
  const answers = async (cdp, words) => {
    await waitFor(
      cdp,
      `document.activeElement?.matches('[data-composer-input]') === true`,
      8_000,
      `Focus: the composer did not take it before "${words}"`,
    );
    await insertText(cdp, "yes");
    await pressEnter(cdp);
    await waitFor(cdp, heard(words), 8_000, `Focus: "${words}" was not said`);
  };
  const start = async (cdp, input) => {
    await navigate(cdp, `${origin}/player/?package=focus-lost`);
    await waitFor(cdp, `!!${START}`, 15_000, "Focus: no Start");
    await press(cdp, input, START);
  };
  await withPointers(POINTERS.mouse, async (cdp) => {
    await setViewport(cdp, 1280, 800, { touch: false });
    await start(cdp, "key");
    await standUntilGone(cdp, TIMED, "Obey");
    await answers(cdp, "Heard yes first.");
    await standUntilGone(cdp, PERMANENT, "Mercy", () => pressEnter(cdp));
    await answers(cdp, "Heard yes second.");
    await standUntilGone(cdp, PERMANENT, "Later", () =>
      evaluate(cdp, "document.activeElement.blur(); return true;"),
    );
    await delay(300);
    const left = await evaluate(cdp, "return document.activeElement === document.body;");
    expect(left, "a focus left on nothing stays there as a button goes", left);
    await focusSeen(cdp, field);
    await insertText(cdp, "yes");
    await pressEnter(cdp);
    // A Tab, unlike the script's focus below, makes the next question's buttons the player's place.
    await key(cdp, "Tab");
    await standUntilGone(cdp, TIMED, "Kneel");
    await waitFor(
      cdp,
      `document.activeElement === ${button("Red")}`,
      8_000,
      "Focus: the choice after a button that went did not take it",
    );
  });
  await withPointers(POINTERS.touch, async (cdp) => {
    await setViewport(cdp, 392, 745, { touch: false });
    await start(cdp, "touch");
    await standUntilGone(cdp, TIMED, "Obey");
    await delay(300);
    const taken = await evaluate(cdp, composerFocused);
    expect(!taken, "after a touch the composer does not take the focus", taken);
  });
}
