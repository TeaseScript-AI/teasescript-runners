// The Playroom browser smoke's driver: the CDP connection, with bounded calls whose failures name their method, and the
// reads, coordinate presses and keyboard, text and focus steps every scenario takes through it, each taking the
// connection (`cdp`) first. A dispatch's reply says only that CDP took it: each scenario's outcome is its verdict, and
// hit-testing and focus are the browser's when the input arrives.
import { mkdir, writeFile } from "node:fs/promises";
import { createServer as createNetServer } from "node:net";
import { join } from "node:path";
import { crc32, deflateSync } from "node:zlib";
import { willMove } from "./moving.mjs";

// An image request's preview on the Stage, once it shows.
const decodedPreview = `(() => { const image = document.querySelector('[data-stage-preview]'); return !!image && image.complete && image.naturalWidth > 0; })()`;
/**
 * Waits up to 8 s, as `waitFor` (30 s as the first wait after a load), until the element `expression` evaluates to is
 * visible, enabled and still, with no animation that `willMove` it, scrolled into view unless `scroll` is false; then
 * runs `then` in the page with `element` and `box`, in the same task, and returns its value. Its failure gives what the
 * last frame saw. Each page call polls at most 8 s, within the connection's 30 s.
 */
export async function settled(cdp, expression, what, then, { scroll = true } = {}) {
  // A tab behind another runs no animation frames (#6244).
  await cdp.call("Page.bringToFront");
  const deadline = Date.now() + waitLimit(cdp, 8_000);
  for (;;) {
    const slice = Math.max(0, Math.min(8_000, deadline - Date.now()));
    const outcome = await evaluate(
      cdp,
      `return new Promise((resolve) => {
      const begun = performance.now();
      const deadline = begun + ${slice};
      let [last, still, frames, moving] = [null, 0, 0, false];
      const willMove = ${willMove};
      const check = () => {
        frames += 1;
        const element = ${expression};
        const shown = !!element?.checkVisibility({ opacityProperty: true, visibilityProperty: true });
        const ready = shown && !element.matches(':disabled');
        if (ready && ${scroll === true}) element.scrollIntoViewIfNeeded(true);
        const box = ready ? element.getBoundingClientRect() : null;
        const place = box && [box.left, box.top, box.width, box.height].join();
        moving = !!place && willMove(element);
        still = place && place === last && !moving ? still + 1 : 0;
        last = place;
        if (still >= 2) return resolve({ value: (() => { ${then} })() });
        if (performance.now() > deadline)
          return resolve({ missed: { frames, ms: Math.round(performance.now() - begun), found: !!element, shown,
            disabled: !!element?.matches(':disabled'), place, moving } });
        requestAnimationFrame(check);
      };
      requestAnimationFrame(check);
    })`,
    );
    if (!("missed" in outcome)) return outcome.value;
    if (Date.now() >= deadline)
      throw new Error(`${what} is not visible and enabled (${JSON.stringify(outcome.missed)})`);
  }
}

/** Where a person presses the element `expression` evaluates to: its centre once `settled`. */
export function pressPoint(cdp, expression, what = expression) {
  return settled(
    cdp,
    expression,
    what,
    `return { x: box.left + box.width / 2, y: box.top + box.height / 2 };`,
  );
}

/** A physical click at the centre of the element `expression` evaluates to. */
export async function physicalClickOn(cdp, expression, what = expression) {
  await pressAt(cdp, await pressPoint(cdp, expression, what));
}

/** A physical click at `point`, as `pressPoint` gives it; the page hit-tests it when it arrives. */
export async function pressAt(cdp, point) {
  for (const type of ["mousePressed", "mouseReleased"]) {
    await cdp.call("Input.dispatchMouseEvent", {
      type,
      x: point.x,
      y: point.y,
      button: "left",
      clickCount: 1,
    });
  }
}

// A physical click at the centre of the element `selector` matches.
export function physicalClick(cdp, selector) {
  return physicalClickOn(cdp, `document.querySelector(${JSON.stringify(selector)})`, selector);
}

/**
 * A touch tap at the centre of the element `expression` evaluates to, once `settled`, where a scenario checks what a
 * touch reaches (its pointer events, and any click Chromium makes of it), asserting the outcome itself;
 * `physicalClickOn` otherwise. It turns no touch emulation on, which changes the page's media features. Its scroll into
 * view would hide a page's move from a recording, where `pressShown` presses the element where it shows.
 */
export async function touchTapOn(cdp, expression, what = expression) {
  await tapAt(cdp, await pressPoint(cdp, expression, what));
}

// One finger down and up at `point`, in a tab in front: Chromium answers no touch in a tab behind another.
async function tapAt(cdp, point) {
  await cdp.call("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [{ x: point.x, y: point.y }],
  });
  await cdp.call("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
}

// A touch tap at the centre of the element `selector` matches.
export function touchTap(cdp, selector) {
  return touchTapOn(cdp, `document.querySelector(${JSON.stringify(selector)})`, selector);
}

// Where a press reaches `element`, in the page once `settled`: the centre of its part inside the view, else the point
// of a 9 × 9 grid over that part nearest the centre that the browser hit-tests to it, or why none does.
const HIT_POINT = `
  const [left, right] = [Math.max(box.left, 0), Math.min(box.right, innerWidth)];
  const [top, bottom] = [Math.max(box.top, 0), Math.min(box.bottom, innerHeight)];
  if (right <= left || bottom <= top) return { missed: 'it is outside the view' };
  const [x, y] = [(left + right) / 2, (top + bottom) / 2];
  const reaches = (at) => { const hit = document.elementFromPoint(at.x, at.y); return !!hit && element.contains(hit); };
  const grid = [{ x, y }];
  for (let column = 0; column < 9; column++)
    for (let row = 0; row < 9; row++)
      grid.push({ x: left + ((right - left) * (column + 0.5)) / 9, y: top + ((bottom - top) * (row + 0.5)) / 9 });
  const reached = grid.filter(reaches).sort((one, other) => Math.hypot(one.x - x, one.y - y) - Math.hypot(other.x - x, other.y - y));
  if (reached.length > 0) return reached[0];
  const hit = document.elementFromPoint(x, y);
  return { missed: 'no point of it reaches it; its centre lands on ' + (hit ? hit.outerHTML.slice(0, 160) : 'nothing') };`;

/**
 * Where a press reaches the element `expression` evaluates to in the view (`HIT_POINT`), once `settled` but not scrolled
 * into view; throws where none does: it is outside the view, or other elements, an overlay or a room that lets input
 * pass, are hit first all over it.
 */
export async function shownPoint(cdp, expression, what = expression) {
  const point = await settled(cdp, expression, what, HIT_POINT, { scroll: false });
  if ("missed" in point)
    throw new Error(`${what} cannot be pressed where it shows: ${point.missed}`);
  return point;
}

// Whether the page has touch, as touch emulation gives it: a finger presses it then, the mouse otherwise.
function hasTouch(cdp) {
  return value(cdp, "navigator.maxTouchPoints > 0");
}

/**
 * A press where the element `expression` evaluates to shows (`shownPoint`): a finger's tap where the page has touch, a
 * click otherwise.
 */
export async function pressShown(cdp, expression, what = expression) {
  const point = await shownPoint(cdp, expression, what);
  await ((await hasTouch(cdp)) ? tapAt(cdp, point) : pressAt(cdp, point));
}

/**
 * Moves the content under the element `expression` evaluates to by `pixels` (positive towards its end), from where the
 * element shows (`shownPoint`): where the page has touch, a finger's drag (down, 15 moves 16 ms apart, up), which
 * Chromium may carry on as a fling; otherwise one turn of the mouse wheel. It returns once the input is sent, not once
 * the page stops. Chromium's synthesized scroll gesture scrolled no page under touch emulation (#6996).
 */
export async function swipe(cdp, expression, pixels, what = expression) {
  const { x, y } = await shownPoint(cdp, expression, what);
  if (!(await hasTouch(cdp))) {
    await cdp.call("Input.dispatchMouseEvent", {
      type: "mouseWheel",
      x,
      y,
      deltaX: 0,
      deltaY: pixels,
    });
    return;
  }
  const height = await value(cdp, "innerHeight");
  if (y - pixels < 0 || y - pixels > height)
    throw new Error(
      `A swipe of ${pixels} px from ${what}, ${Math.round(y)} px down, would leave the view`,
    );
  const at = (moved) => [{ x, y: y - moved, id: 1 }];
  await cdp.call("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: at(0) });
  for (let step = 1; step <= 15; step++) {
    await cdp.call("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: at((pixels * step) / 15),
    });
    await delay(16);
  }
  await cdp.call("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
}

/**
 * Puts the Playroom into `mode`, `light` or `dark`, through its own theme control, which it keeps for the origin's later
 * visits, by a tap, which leaves no tooltip in a picture; fails where its root's mode is then another. The browser's
 * emulated colour preference does not set it: pictures taken so in "dark" were the light ones (#6996).
 */
export async function playroomMode(cdp, mode) {
  if (mode !== "light" && mode !== "dark")
    throw new Error(`The Playroom has no mode ${JSON.stringify(mode)}: light or dark`);
  const shown = "document.documentElement.dataset.playerTheme";
  if ((await value(cdp, shown)) !== mode) await touchTap(cdp, "[data-theme-mode-control]");
  const deadline = Date.now() + 8_000;
  let seen = await value(cdp, shown);
  while (seen !== mode && Date.now() < deadline) {
    await delay(50);
    seen = await value(cdp, shown);
  }
  if (seen !== mode)
    throw new Error(
      `The Playroom shows ${JSON.stringify(seen)} after its theme control, not ${mode}`,
    );
}

/** A physical click on the button whose text is `label`, among the elements `scope` matches. */
export function clickLabelled(cdp, label, scope = "button") {
  return physicalClickOn(
    cdp,
    `[...document.querySelectorAll(${JSON.stringify(scope)})].find((element) => element.textContent.trim() === ${JSON.stringify(label)})`,
    `the "${label}" button`,
  );
}

// Keyboard focus on the element `expression` evaluates to, once `settled`, in the same task, without a press, which
// would act (a press on the conversation skips pacing).
export async function focusSeen(cdp, expression, options = {}) {
  await settled(cdp, expression, expression, `element.focus(${JSON.stringify(options)});`);
}

export async function insertText(cdp, text) {
  await cdp.call("Input.insertText", { text });
}

/** A real key press, down and up: a named key such as `Backspace`, with optional editing commands. */
export async function key(cdp, name, { modifiers = 0, commands } = {}) {
  const code = /^[A-Za-z]$/u.test(name) ? `Key${name.toUpperCase()}` : name;
  const event = {
    key: name,
    code,
    windowsVirtualKeyCode: /^[A-Za-z]$/u.test(name)
      ? name.toUpperCase().charCodeAt(0)
      : {
          Backspace: 8,
          Tab: 9,
          PageUp: 33,
          PageDown: 34,
          End: 35,
          Home: 36,
          ArrowUp: 38,
          ArrowDown: 40,
        }[name],
    modifiers,
  };
  await cdp.call("Input.dispatchKeyEvent", {
    type: "keyDown",
    ...event,
    ...(commands ? { commands } : {}),
  });
  await cdp.call("Input.dispatchKeyEvent", { type: "keyUp", ...event });
}

/**
 * Installs `source` in every document the page loads from now on. Returns what `removeInitScript` takes; a reply without
 * an identifier fails here, so no scenario leaves a script installed by reading the reply wrong.
 */
export async function addInitScript(cdp, source) {
  const reply = await cdp.call("Page.addScriptToEvaluateOnNewDocument", { source });
  const identifier = reply?.result?.identifier;
  if (typeof identifier !== "string")
    throw new Error(`The page took no init script: ${JSON.stringify(reply?.error ?? reply)}`);
  return identifier;
}

/** Removes the init script `addInitScript` installed. */
export async function removeInitScript(cdp, identifier) {
  const reply = await cdp.call("Page.removeScriptToEvaluateOnNewDocument", { identifier });
  if (reply?.error)
    throw new Error(`The init script was not removed: ${JSON.stringify(reply.error)}`);
}

/** Writes the page as `name`.png into `PLAYER_SMOKE_PICTURES`, where it is set. */
export async function picture(cdp, name) {
  const folder = process.env.PLAYER_SMOKE_PICTURES;
  if (!folder) return;
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, `${name}.png`), await screenshot(cdp));
}

/** The page as a PNG, `options` as `Page.captureScreenshot` takes them. */
export async function screenshot(cdp, options = {}) {
  const reply = await cdp.call("Page.captureScreenshot", { format: "png", ...options });
  const data = reply?.result?.data;
  if (typeof data !== "string")
    throw new Error(`The page gave no screenshot: ${JSON.stringify(reply?.error ?? reply)}`);
  return Buffer.from(data, "base64");
}

/** A real Enter in the focused element: its key code and its text, as a keyboard sends them. */
export async function pressEnter(cdp) {
  for (const type of ["keyDown", "keyUp"])
    await cdp.call("Input.dispatchKeyEvent", {
      type,
      key: "Enter",
      code: "Enter",
      windowsVirtualKeyCode: 13,
      ...(type === "keyDown" ? { text: "\r" } : {}),
    });
}

/** Replaces a text field's text: a press on the field, Select All, then the new text typed or deleted. */
export async function typeInto(cdp, selector, text) {
  await physicalClick(cdp, selector);
  await key(cdp, "a", { modifiers: 2, commands: ["selectAll"] });
  if (text === "") await key(cdp, "Backspace");
  else await insertText(cdp, text);
}

// A real Escape key, which closes the dialog on top.
export async function pressEscape(cdp) {
  for (const type of ["keyDown", "keyUp"])
    await cdp.call("Input.dispatchKeyEvent", {
      type,
      key: "Escape",
      code: "Escape",
      windowsVirtualKeyCode: 27,
    });
}

// A real Space key: unless a handler prevents its default, it types a space into the focused field.
export async function pressSpace(cdp) {
  for (const type of ["keyDown", "keyUp"]) {
    await cdp.call("Input.dispatchKeyEvent", {
      type,
      key: " ",
      code: "Space",
      windowsVirtualKeyCode: 32,
      ...(type === "keyDown" ? { text: " " } : {}),
    });
  }
}

// Whether the user can see the element: rendered, not `display: none`, `visibility: hidden` or fully transparent.
export function visible(selector) {
  return `document.querySelector(${JSON.stringify(selector)})?.checkVisibility({ opacityProperty: true, visibilityProperty: true }) === true`;
}

// The start page shows the script's header, and the session it starts is kept: a reload continues it where it was, also
// with a photo only the session holds, and after `exit` the session stays behind the end dialog until it is closed,
// which returns to the start page.
/**
 * Reloads the page once the session the Playroom keeps holds `match` (`waitForKept`), such as the label of the
 * interaction it should come back to: keeping is asynchronous browser storage.
 */
export async function reloadKept(cdp, match) {
  await waitForKept(cdp, match);
  await cdp.call("Page.reload");
}

/** What every keep of generated code holds, its code's identity; `waitForKept` takes it as its `match`. */
export const GENERATED_CODE = /"code":\{"plan":"sha256:[0-9a-f]{64}"/u;

/** The rows of the kept sessions' `store` on the page's origin, as `[key, record]`; none without the database or it. */
function keptRows(cdp, store) {
  return evaluate(
    cdp,
    `return new Promise((resolve, reject) => {
      const request = indexedDB.open('teasescript-kept-sessions');
      let absent = false;
      request.onerror = () => (absent ? resolve([]) : reject(request.error));
      // A read never makes the database: the Playroom's own first open must create its stores.
      request.onupgradeneeded = () => {
        absent = true;
        request.transaction.abort();
      };
      request.onsuccess = () => {
        const database = request.result;
        if (!database.objectStoreNames.contains('${store}')) {
          database.close();
          return resolve([]);
        }
        const store = database.transaction('${store}').objectStore('${store}');
        const keys = store.getAllKeys();
        const values = store.getAll();
        values.onsuccess = () => {
          database.close();
          resolve(keys.result.map((key, index) => [key, values.result[index]]));
        };
        values.onerror = () => {
          database.close();
          reject(values.error);
        };
      };
    })`,
  );
}

/** The sessions the Playroom keeps on the page's origin, as `[scope, snapshot text]`, none where it keeps none. */
const keptSessions = async (cdp) =>
  (await keptRows(cdp, "sessions")).map(([scope, record]) => [String(scope), record.snapshotJson]);

/** The references of the photos and files the kept sessions' database holds for `scope`. */
export const keptPhotos = async (cdp, scope) =>
  (await keptRows(cdp, "media"))
    .filter(([[of]]) => of === scope)
    .map(([[, reference]]) => reference);

/** The saved values the direct Playroom keeps for `scope`, by key; by default for every scope, by `[scope, key]`. */
export async function savedValues(cdp, scope) {
  const rows = await keptRows(cdp, "values");
  return Object.fromEntries(
    rows
      .filter(([[of]]) => scope === undefined || of === scope)
      .map(([[of, key], text]) => [
        scope === undefined ? JSON.stringify([of, key]) : key,
        JSON.parse(text).value,
      ]),
  );
}

/** The snapshot text the Playroom keeps for `scope` (`development-package:<id>`, …) on the page's origin, or "". */
export async function keptSave(cdp, scope) {
  return (await keptSessions(cdp)).find(([kept]) => kept === scope)?.[1] ?? "";
}

/**
 * Waits up to 8 s until a session the Playroom keeps, of `scope` where given, holds `match`, and returns its snapshot
 * text: a string is a JSON string value it holds whole, a RegExp is tested on the text. A keep of generated code holds
 * its code's identity (`GENERATED_CODE`), its state and values, and its pending action's kind, such as
 * `"chatPacingGate"`, but no message's text; a keep of the engine's own state also holds its messages' text.
 */
export async function waitForKept(cdp, match, scope = null) {
  const holds = (text) =>
    typeof match === "string" ? text.includes(JSON.stringify(match)) : match.test(text);
  let seen = [];
  let found = null;
  const timedOut = "waitForKept: no match in time";
  try {
    await waitUntil(
      cdp,
      async () => {
        seen = (await keptSessions(cdp)).filter(([kept]) => scope === null || kept === scope);
        found = seen.find(([, text]) => holds(text))?.[1] ?? null;
        return found !== null;
      },
      8_000,
      timedOut,
    );
  } catch (error) {
    if (error?.message !== timedOut) throw error;
    throw new Error(
      `No session the Playroom keeps${scope === null ? "" : ` for ${scope}`} holds ${match}: ${
        seen.length === 0
          ? "none is kept"
          : seen.map(([kept, text]) => `${kept} keeps ${text.slice(0, 200)}`).join("; ")
      }`,
    );
  }
  return found;
}

/**
 * Opens the file picker with the paperclip, or another `control` that opens it; the native dialog itself is suppressed,
 * and `setInputFiles` answers it.
 */
export async function openPicker(cdp, control = "[data-composer-attach]") {
  await evaluate(
    cdp,
    `document.querySelector('[data-composer-file]').addEventListener('click', (event) => event.preventDefault(), { once: true });`,
  );
  await physicalClick(cdp, control);
}

/** "Use image" answers an image request once the file or photo given for it stands on the Stage as its preview. */
export async function useImage(cdp) {
  await waitFor(
    cdp,
    `(${decodedPreview}) && document.querySelector('[data-image-control="use"]')?.getAttribute('aria-disabled') !== 'true'`,
    8_000,
    "The image given shows no preview to use",
  );
  await physicalClick(cdp, '[data-image-control="use"]');
}

/** Sets the files of a file input, as the native picker does, through the DevTools protocol. */
export async function setInputFiles(cdp, selector, files) {
  const document = await cdp.call("DOM.getDocument", { depth: 0 });
  const node = await cdp.call("DOM.querySelector", {
    nodeId: document.result.root.nodeId,
    selector,
  });
  await cdp.call("DOM.setFileInputFiles", { files, nodeId: node.result.nodeId });
}

/** A small opaque PNG of one color. */
export function solidPng(width, height, [red, green, blue]) {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const framed = Buffer.alloc(body.length + 8);
    framed.writeUInt32BE(data.length, 0);
    body.copy(framed, 4);
    framed.writeUInt32BE(crc32(body), body.length + 4);
    return framed;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // bits per channel
  header[9] = 2; // RGB
  const row = Buffer.from([0, ...Array.from({ length: width }, () => [red, green, blue]).flat()]);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(Buffer.concat(Array.from({ length: height }, () => row)))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

export async function click(cdp, selector) {
  await evaluate(cdp, `document.querySelector(${JSON.stringify(selector)}).click()`);
}

// By connection, whether a page loaded in its window is on a phone (`setViewport`), and those `pointersFor` gave touch.
const phoneWindows = new WeakMap();
const givenTouch = new WeakSet();

/**
 * The window at `width` × `height` page pixels, at the density the browser started with (`machine.mjs`). A page loaded
 * or reloaded in it is on a phone, with touch for the mouse, where the window is narrower than 600 px, unless `touch`
 * says otherwise; the page shown keeps its pointers, as a window a player resizes does.
 */
export async function setViewport(cdp, width, height, { touch = width < 600 } = {}) {
  await cdp.call("Emulation.setDeviceMetricsOverride", {
    width,
    height,
    deviceScaleFactor: 0,
    mobile: width < 600,
  });
  phoneWindows.set(cdp, touch);
}

/**
 * Gives the page about to load the pointers of its window, by `call`: null where they stay, else the switch. Chromium's
 * touch emulation, switched off, also from a page that had none, leaves that page no pointer until the next load.
 */
function pointersFor(cdp, call) {
  const touch = phoneWindows.get(cdp) === true;
  if (touch === givenTouch.has(cdp)) return null;
  givenTouch[touch ? "add" : "delete"](cdp);
  return call("Emulation.setTouchEmulationEnabled", { enabled: touch, maxTouchPoints: 1 });
}

// What a visit starts without: the sessions the Playroom keeps for scripts (docs/ui/playroom-ui/START-RESUME-AND-END-A-SESSION.md
// "Session start and user activation"), whose database holds the saved values too, which stay, and the debug rooms
// (DEBUGGER.md "Debug room").
const VISIT_DATABASES = ["teasescript-kept-sessions", "teasescript-debug-rooms"];

// How long a page may take to load: Chromium took up to 11.4 s from sending the navigation to the load at 24-fold CPU
// throttling, and a page was still loading after 9 s on a host at load 86 (#5032).
const PAGE_LOAD_MS = 30_000;

// How long the first view after a load or reload may take: the Playroom's start page took up to 15.7 s at 24-fold CPU
// throttling, with nothing shown before it (#5094).
export const FIRST_VIEW_MS = 30_000;

// The connections that sent a navigation or a reload since their last wait (`waitFor`, `waitUntil`, `settled`).
const loadedSinceWait = new WeakSet();

/**
 * `connection`, whose navigations and reloads it now notes: each gives its page the window's pointers (`setViewport`),
 * and the first wait after it takes `FIRST_VIEW_MS`. Touch that a scenario switches on itself stays on until it ends it.
 */
export function noteLoads(connection) {
  const call = connection.call.bind(connection);
  connection.call = (method, params) => {
    if (method === "Emulation.setTouchEmulationEnabled") givenTouch.delete(connection);
    if (method !== "Page.navigate" && method !== "Page.reload") return call(method, params);
    loadedSinceWait.add(connection);
    const switched = pointersFor(connection, call);
    return switched === null ? call(method, params) : switched.then(() => call(method, params));
  };
  return connection;
}

/** `timeout`, or `FIRST_VIEW_MS` where longer when `cdp` loaded a page since its last wait, which this takes as one. */
function waitLimit(cdp, timeout) {
  return loadedSinceWait.delete(cdp) ? Math.max(timeout, FIRST_VIEW_MS) : timeout;
}

/**
 * Waits up to `timeout` until the page has loaded, after a navigation or a reload. The limit also holds over a read in
 * flight, which a navigation can keep waiting and which `waitFor` makes once more after its own deadline. Its timer is
 * armed before the first read's, so at the default a held read stops as a page load, not as a transport failure.
 */
export function loaded(cdp, timeout = PAGE_LOAD_MS) {
  const failure = `The page did not load within ${timeout / 1_000} s`;
  return withTimeout(
    Promise.resolve().then(() => poll(cdp, `document.readyState === 'complete'`, timeout, failure)),
    timeout,
    failure,
  );
}

/**
 * Opens `url` as a visit without kept sessions and debug rooms on its origin, whatever page it comes from; saved values
 * stay. Its first document deletes those sessions and rooms before the Playroom's scripts run, whose use of them waits
 * for that; a reload keeps what the visit stored (`keptSessionScenario`).
 * Not for leaving a page: on `about:blank` the deletion fails; a raw `Page.navigate` leaves without clearing.
 */
export async function navigate(cdp, url) {
  const deletion = await addInitScript(
    cdp,
    `window.__visitDeletions = Object.fromEntries(${JSON.stringify(VISIT_DATABASES)}.map((name) => {
      const outcome = { state: 'pending' };
      if (name === 'teasescript-kept-sessions') {
        const opening = indexedDB.open(name);
        let absent = false;
        opening.onupgradeneeded = () => { absent = true; opening.transaction.abort(); };
        opening.onerror = () => { outcome.state = absent ? 'deleted' : 'failed: ' + opening.error; };
        opening.onsuccess = () => {
          const database = opening.result;
          const stores = [...database.objectStoreNames].filter((store) => store !== 'values');
          const clearing = database.transaction(stores, 'readwrite');
          for (const store of stores) clearing.objectStore(store).clear();
          clearing.oncomplete = () => { database.close(); outcome.state = 'deleted'; };
          clearing.onabort = () => { database.close(); outcome.state = 'failed: ' + clearing.error; };
        };
        return [name, outcome];
      }
      const request = indexedDB.deleteDatabase(name);
      request.onsuccess = () => { outcome.state = 'deleted'; };
      request.onerror = () => { outcome.state = 'failed: ' + request.error; };
      request.onblocked = () => { outcome.state = 'blocked'; };
      return [name, outcome];
    }));`,
  );
  try {
    const response = await cdp.call("Page.navigate", { url });
    if (response?.result?.errorText) throw new Error(response.result.errorText);
    await loaded(cdp);
  } finally {
    await removeInitScript(cdp, deletion);
  }
  await poll(
    cdp,
    `Object.values(window.__visitDeletions ?? {}).every((outcome) => !['pending', 'blocked'].includes(outcome.state))`,
    8_000,
    `The visit's databases were not deleted: ${url}`,
  );
  const outcomes = await value(cdp, `JSON.stringify(window.__visitDeletions ?? null)`);
  const deleted = JSON.parse(outcomes);
  if (deleted === null || VISIT_DATABASES.some((name) => deleted[name]?.state !== "deleted"))
    throw new Error(`The visit to ${url} did not start without its databases: ${outcomes}`);
}

/**
 * Waits up to `timeout` until `expression` holds; as the first wait after a navigation or a reload, up to 30 s, the
 * first view's limit, where `timeout` is shorter.
 */
export function waitFor(
  cdp,
  expression,
  timeout = 8_000,
  failure = `Timed out waiting for: ${expression}`,
) {
  return poll(cdp, expression, waitLimit(cdp, timeout), failure);
}

/** `waitFor` over `check`, a read of the page of its own that resolves to whether the wait is over. */
export function waitUntil(cdp, check, timeout = 8_000, failure = "Timed out waiting") {
  return pollUntil(check, waitLimit(cdp, timeout), failure);
}

/** `waitFor` without the first view's limit, for the driver's own waits on a load. */
function poll(cdp, expression, timeout, failure) {
  return pollUntil(() => value(cdp, expression), timeout, failure);
}

async function pollUntil(check, timeout, failure) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await check()) return;
    await delay(50);
  }
  // A read sent before the deadline can answer after it with an older page, so the page is read once more.
  if (await check()) return;
  throw new Error(failure);
}

/** Runs `expression`, a function body that may `await`, in the page, and resolves with what it returns, by value. */
export async function evaluate(cdp, expression) {
  const response = await cdp.call("Runtime.evaluate", {
    expression: `(async () => { ${expression} })()`,
    awaitPromise: true,
    returnByValue: true,
  });
  if (response?.result?.exceptionDetails)
    throw new Error(JSON.stringify(response.result.exceptionDetails));
  return response?.result?.result?.value;
}

export async function value(cdp, expression) {
  const response = await cdp.call("Runtime.evaluate", { expression, returnByValue: true });
  if (response?.result?.exceptionDetails)
    throw new Error(JSON.stringify(response.result.exceptionDetails));
  return response?.result?.result?.value;
}

/** The window's box of the first element each selector matches, null for none, as one string to compare. */
export function boxes(cdp, selectors) {
  return value(
    cdp,
    `JSON.stringify(${JSON.stringify(selectors)}.map((selector) => { const box = document.querySelector(selector)?.getBoundingClientRect(); return box ? [box.left, box.top, box.width, box.height] : null; }))`,
  );
}

/**
 * Scrolls the first element `selector` matches to `top` once its scroll range has held for two frames (a resize just
 * before is laid out), or after 60 frames whatever it does, and gives its scroll position two frames later, laid out.
 */
export function scrollTo(cdp, selector, top) {
  return evaluate(
    cdp,
    `const element = document.querySelector(${JSON.stringify(selector)});
    return new Promise((resolve) => {
      let [last, still, frames] = [null, 0, 0];
      const step = () => {
        const range = element.scrollHeight - element.clientHeight;
        still = range === last ? still + 1 : 0;
        last = range;
        frames += 1;
        if (still < 2 && frames < 60) return requestAnimationFrame(step);
        element.scrollTop = ${top};
        requestAnimationFrame(() => requestAnimationFrame(() => resolve(element.scrollTop)));
      };
      requestAnimationFrame(step);
    });`,
  );
}

export function assertEqual(actual, expected, message) {
  if (actual !== expected) throw new Error(`${message}: expected ${expected}, received ${actual}`);
}

export async function reservePort() {
  const server = createNetServer();
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  await new Promise((resolve) => server.close(resolve));
  if (port === 0) throw new Error("Could not reserve a browser debugging port.");
  return port;
}

// A loaded worker has taken more than 30 s to start Chromium (#8149); a fast start waits no longer for this bound.
const BROWSER_START_MS = 90_000;

export async function waitForTarget(port, bound = BROWSER_START_MS) {
  const started = performance.now();
  const deadline = started + bound;
  // The failure that says most about the endpoint, given as the thrown error's cause: the last transport, status or
  // body error, else the deadline's own abort.
  let cause;
  // One deadline on the monotonic clock for each request, its body and the pause between: an endpoint that stalls
  // ends the wait at it.
  for (let left = bound; left > 0; left = deadline - performance.now()) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/json/list`, {
        signal: AbortSignal.timeout(Math.ceil(left)),
      });
      if (response.ok) {
        const targets = await response.json();
        const page = targets.find((target) => target.type === "page");
        if (page?.webSocketDebuggerUrl && performance.now() < deadline) return page;
      } else cause = new Error(`/json/list answered HTTP ${response.status}.`);
    } catch (error) {
      if (error?.name !== "TimeoutError" || cause === undefined) cause = error;
    }
    await delay(Math.max(0, Math.min(50, deadline - performance.now())));
  }
  throw new Error(
    `Chromium DevTools endpoint did not become available within ${Math.round(performance.now() - started)} ms.`,
    cause === undefined ? undefined : { cause },
  );
}

/**
 * What a spawned browser said about its start, watched from right after `spawn`: `said()`, the last `limit` characters
 * of its stderr, read as they come, so that it never blocks on a full pipe (an unread one holds 64 KiB); and
 * `startError()`, the error a failed spawn emits (EMFILE, ENOENT), when the child has no stderr stream at all. Throws
 * nothing, so a failed start still reaches the smoke's stop and cleanup.
 */
export function watchBrowser(browser, limit = 8192) {
  let tail = "";
  let startError = null;
  browser.once("error", (error) => {
    startError ??= error;
  });
  const stream = browser.stderr;
  if (stream) {
    stream.setEncoding("utf8");
    stream.on("data", (chunk) => {
      tail = (tail + chunk).slice(-limit);
    });
    stream.on("error", () => {}); // (a read error leaves the tail as it is)
  }
  return { said: () => tail, startError: () => startError };
}

/**
 * `waitForTarget` for the spawned `browser`, whose failure says why from `watched` (`watchBrowser`): the spawn's error,
 * else whether Chromium exited, and its stderr's last lines; a failed start otherwise shows nothing of why (#5539).
 */
export async function waitForBrowser(port, browser, watched, bound = BROWSER_START_MS) {
  try {
    return await waitForTarget(port, bound);
  } catch (error) {
    const failed = watched.startError();
    const state =
      failed !== null
        ? `Chromium did not start: ${failed.message}`
        : browser.exitCode !== null
          ? `Chromium exited with code ${browser.exitCode}`
          : browser.signalCode !== null
            ? `Chromium was ended by ${browser.signalCode}`
            : "Chromium is still running";
    const lines = watched.said().trim();
    throw new Error(
      `${error.message}\n${state}; its stderr${lines === "" ? " is empty" : `, last lines:\n${lines}`}`,
      { cause: error.cause },
    );
  }
}

// Keep DevTools waits bounded so a stalled browser still reaches main's cleanup path.
export async function connectCdp(url) {
  const socket = new WebSocket(url);
  const pending = new Map();
  // The page's last console lines and uncaught exceptions, which a stop records (`stop-record.mjs`).
  const consoleLines = [];
  // The listeners of each event method, which `on` adds.
  const listeners = new Map();
  let nextId = 1;
  await withTimeout(
    new Promise((resolve, reject) => {
      socket.addEventListener("open", resolve, { once: true });
      socket.addEventListener("error", reject, { once: true });
    }),
    30_000,
    "Chromium DevTools socket did not open",
  );
  // A call that fails names its method, and the start of its expression for `Runtime.evaluate`; a lost, unanswered or
  // unsent call is the driver's transport failing, said so, not a Playroom verdict.
  const failed = (method, params, what) =>
    new Error(
      `Chromium DevTools ${method}${method === "Runtime.evaluate" ? ` of ${JSON.stringify(String(params.expression).replace(/\s+/gu, " ").slice(0, 120))}` : ""} ${what}`,
    );
  const transport = (method, params, what) =>
    failed(method, params, `${what}: a driver transport failure, not a Playroom verdict`);
  socket.addEventListener("message", (event) => {
    const message = JSON.parse(String(event.data));
    if (
      message.method === "Runtime.consoleAPICalled" ||
      message.method === "Runtime.exceptionThrown"
    ) {
      consoleLines.push(consoleLine(message.params));
      if (consoleLines.length > 50) consoleLines.shift();
    }
    for (const { listener } of listeners.get(message.method) ?? []) listener(message.params);
    const waiter = pending.get(message.id);
    if (waiter === undefined) return;
    pending.delete(message.id);
    if (message.error === undefined) waiter.resolve(message);
    else
      waiter.reject(
        failed(waiter.method, waiter.params, `failed: ${JSON.stringify(message.error)}`),
      );
  });
  socket.addEventListener("close", () => {
    for (const waiter of pending.values())
      waiter.reject(transport(waiter.method, waiter.params, "lost its socket"));
    pending.clear();
  });
  return noteLoads({
    /** Resolves with the protocol's whole reply `{ id, result }`, so a caller reads `.result`; an error reply rejects. */
    call(method, params = {}) {
      const id = nextId++;
      return withTimeout(
        new Promise((resolve, reject) => {
          pending.set(id, { resolve, reject, method, params });
          try {
            socket.send(JSON.stringify({ id, method, params }));
          } catch (error) {
            reject(transport(method, params, `could not be sent (${error.message})`));
          }
        }),
        30_000,
        transport(method, params, "did not respond within 30 s").message,
      ).finally(() => pending.delete(id));
    },
    /** The last 50 console lines and uncaught exceptions of the pages it drove since `Runtime.enable`. */
    consoleTail() {
      return [...consoleLines];
    },
    /** Calls `listener` with the params of each `method` event until the returned function is called. */
    on(method, listener) {
      if (!listeners.has(method)) listeners.set(method, new Set());
      // Its own entry, so that a second call of the returned function removes no other registration.
      const entry = { listener };
      listeners.get(method).add(entry);
      return () => listeners.get(method).delete(entry);
    },
    close() {
      socket.close();
    },
  });
}

/** One line of a `Runtime.consoleAPICalled` or `Runtime.exceptionThrown` event's params, with the time it came. */
/**
 * Opens another tab of the browser whose DevTools listen on `debugPort`, runs `before` with its connection, then loads
 * `url` there, leaving what its origin stores as it is (unlike `navigate`); resolves with its connection and its close.
 */
export async function openTab(debugPort, url, before = async () => {}) {
  const browser = await connectCdp(
    (await (await fetch(`http://127.0.0.1:${debugPort}/json/version`)).json()).webSocketDebuggerUrl,
  );
  const { result: target } = await browser.call("Target.createTarget", { url: "about:blank" });
  const cdp = await connectCdp(`ws://127.0.0.1:${debugPort}/devtools/page/${target.targetId}`);
  await cdp.call("Page.enable");
  await cdp.call("Runtime.enable");
  await before(cdp);
  const response = await cdp.call("Page.navigate", { url });
  if (response?.result?.errorText) throw new Error(response.result.errorText);
  await loaded(cdp);
  let closed = false;
  return {
    cdp,
    async close() {
      if (closed) return;
      closed = true;
      cdp.close();
      await browser.call("Target.closeTarget", { targetId: target.targetId });
      browser.close();
    },
  };
}

export function consoleLine({ type, args, exceptionDetails }) {
  const text = exceptionDetails
    ? (exceptionDetails.exception?.description ?? exceptionDetails.text)
    : args.map((arg) => arg.value ?? arg.description ?? arg.type).join(" ");
  return `${new Date().toISOString()} ${type ?? "exception"}: ${String(text).slice(0, 1_000)}`;
}

export function withTimeout(promise, milliseconds, message) {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error(message)), milliseconds);
    promise.then(
      (value) => {
        clearTimeout(timeout);
        resolve(value);
      },
      (error) => {
        clearTimeout(timeout);
        reject(error);
      },
    );
  });
}

export function delay(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

/**
 * Whether a write of `bytes` to a scratch database of the page's origin is refused for the quota; the scratch database
 * is deleted again, so that it takes no room.
 */
function quotaRefuses(cdp, bytes) {
  return evaluate(
    cdp,
    `return new Promise((resolve) => {
      const finish = (refused) => {
        const deleting = indexedDB.deleteDatabase('smoke-quota-probe');
        deleting.onsuccess = deleting.onerror = deleting.onblocked = () => resolve(refused);
      };
      const request = indexedDB.open('smoke-quota-probe');
      request.onupgradeneeded = () => request.result.createObjectStore('probe');
      request.onerror = () => finish(request.error?.name === 'QuotaExceededError');
      request.onsuccess = () => {
        const transaction = request.result.transaction('probe', 'readwrite');
        transaction.objectStore('probe').put('x'.repeat(${bytes}), 'probe');
        transaction.oncomplete = () => (request.result.close(), finish(false));
        transaction.onabort = () => (request.result.close(), finish(transaction.error?.name === 'QuotaExceededError'));
      };
    })`,
  );
}

/**
 * Holds `origin`'s quota at its usage, until `liftQuota`, which a scratch write shows; Chromium 156 takes an override up
 * seconds late, later after each change, and its usage can lag a deletion, so the hold follows that usage for up to
 * 60 s.
 */
export async function holdQuota(cdp, origin) {
  const quotaOrigin = new URL(origin).origin;
  const until = Date.now() + 60_000;
  let held = null;
  for (let probe = 0; !(await quotaRefuses(cdp, 1)); probe += 1) {
    const { usage } =
      probe % 8 === 0
        ? (await cdp.call("Storage.getUsageAndQuota", { origin: quotaOrigin })).result
        : { usage: held };
    if (Date.now() > until)
      throw new Error(`Chromium did not take up the quota (held at ${held}, usage ${usage})`);
    if (usage !== held) {
      held = usage;
      await cdp.call("Storage.overrideQuotaForOrigin", { origin: quotaOrigin, quotaSize: usage });
    }
    await delay(250);
  }
}

export async function liftQuota(cdp, origin) {
  await cdp.call("Storage.overrideQuotaForOrigin", { origin: new URL(origin).origin });
  const until = Date.now() + 30_000;
  while (await quotaRefuses(cdp, 1 << 20)) {
    if (Date.now() > until) throw new Error("Chromium did not lift the quota");
    await delay(250);
  }
}

/**
 * Deletes every Debug recording of the page's origin (docs/DEBUGGER.md "Recording"), for a page that holds none: it
 * takes no lock, and returns at `blocked`, before a deletion another connection blocks finishes.
 */
export function deleteRecordings(cdp) {
  return evaluate(
    cdp,
    `return (async () => {
      for (const { name } of await indexedDB.databases())
        if (name.startsWith('teasescript-recording-'))
          await new Promise((resolve) => { const r = indexedDB.deleteDatabase(name); r.onsuccess = r.onerror = r.onblocked = () => resolve(); });
    })()`,
  );
}

/** Settles once the Chromium process `browser` closed, exited or failed to start. */
export function waitForBrowserClose(browser) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      browser.off("close", finish);
      browser.off("exit", finish);
      browser.off("error", finish);
      resolve();
    };

    browser.on("close", finish);
    browser.on("exit", finish);
    browser.on("error", finish);
    if (browser.exitCode !== null || browser.signalCode !== null) finish();
  });
}

/** Ends the Chromium process `browser`, by SIGTERM and then SIGKILL, until `browserClosed` settles. */
export async function terminateBrowser(browser, browserClosed) {
  if (browser.exitCode === null && browser.signalCode === null) browser.kill("SIGTERM");
  try {
    await withTimeout(browserClosed, 5_000, "Chromium did not exit after SIGTERM");
    return;
  } catch {
    if (browser.exitCode === null && browser.signalCode === null) browser.kill("SIGKILL");
  }
  await withTimeout(browserClosed, 5_000, "Chromium did not exit after SIGKILL");
}
