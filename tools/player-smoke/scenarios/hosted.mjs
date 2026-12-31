// The Playroom browser smoke's hosted scenario: the playground's parent page frames the Playroom of another origin and
// keeps its Tease's session and saved values (docs/DATA-AND-API.md "The parent's port").
//
// A module of one's own (PLAYER_SMOKE_EXTRA, tools/player-browser-smoke.mjs) imports what these scenarios open, start and
// continue a room with, from `${process.env.SX_CHECKOUT}/tools/player-smoke/scenarios/hosted.mjs` in a queue job:
//
//   await withHostedServer(async (parent) => {
//     await driver.navigate(cdp, `${parent}/?package=kept-session`);
//     await startKept(cdp); // Start, until its choice shows and the parent has a session
//     await cdp.call("Page.reload"); // leaves the room, as these scenarios do
//     const room = await enter(cdp, "continue"); // the context of the new room, for `inFrame` and `waitInFrame`
//     await waitInFrame(cdp, room, `!!${choice("One point")}`);
//   });
import { createServer } from "node:http";
import { framedListener, parentListener } from "../../../dist/playground/parent-host.js";
import {
  addInitScript,
  assertEqual,
  connectCdp,
  delay,
  evaluate,
  FIRST_VIEW_MS,
  key,
  navigate,
  physicalClickOn,
  physicalClick,
  pressAt,
  pressEscape,
  removeInitScript,
  setViewport,
  value,
  waitFor,
  waitUntil,
} from "../driver.mjs";
import {
  consoleRefusal,
  playroomBuild,
  readsRecordings,
  recordingRefused,
} from "../changed-build.mjs";
import { heldRoutes } from "../held-routes.mjs";
import { ANSWER_WAITS } from "../page-clock.mjs";
import { assertHands } from "../pointer-shapes.mjs";
import { startSmokeServer } from "../server.mjs";
import { POINTERS, withPointers } from "./keyboard.mjs";

/** The hallway's button for `entry` in `room`'s group, while it takes a press. */
export const HALLWAY = (entry, room = "normal") =>
  `.hallway:not([hidden]) [data-hallway-entry="${entry}"][data-hallway-room="${room}"]:not([aria-disabled])`;
/** The open Restart question's title, as its dialog is named. */
const RESTART_TITLE = `document.getElementById(document.querySelector('[data-restart-confirm]').getAttribute('aria-labelledby')).textContent.trim()`;

const CONVERSATION = "document.querySelector('.transcript-scroll')";

/**
 * A finger in a room (#7997): one that slips up at the newest message and turns scrolls the conversation back. While a
 * pinch magnifies the parent's page, which the room hears from it, a finger moves that page.
 */
async function fingersInRoom(cdp, frame, contained) {
  await cdp.call("Emulation.setDeviceMetricsOverride", {
    width: 1440,
    height: 900,
    deviceScaleFactor: 2,
    mobile: true,
  });
  await cdp.call("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
  // Which touches land on the conversation: a finger that misses it proves nothing about it.
  await inFrame(
    cdp,
    frame,
    `void addEventListener("touchstart", ({ target }) => (window.__onConversation = ${CONVERSATION}.contains(target)), { capture: true, passive: true })`,
  );
  /** One finger from the shown middle of the conversation through `turns`, each a distance in CSS px of the shown part. */
  const finger = async (...turns) => {
    await inFrame(
      cdp,
      frame,
      `void ((${CONVERSATION}.scrollTop = 1e6), (window.__onConversation = false))`,
    );
    await delay(300);
    const { top, bottom } = await inFrame(
      cdp,
      frame,
      `(({ top, bottom }) => ({ top, bottom }))(${CONVERSATION}.getBoundingClientRect())`,
    );
    const shown = await evaluate(
      cdp,
      "const v = visualViewport; return { from: v.offsetTop, to: v.offsetTop + v.height, x: v.width / 2 };",
    );
    let y = (Math.max(top, shown.from) + Math.min(bottom, shown.to)) / 2 - shown.from;
    const touch = (type, touchPoints) =>
      cdp.call("Input.dispatchTouchEvent", { type, touchPoints });
    await touch("touchStart", [{ x: shown.x, y }]);
    if (!(await inFrame(cdp, frame, "window.__onConversation")))
      throw new Error(`A finger at ${Math.round(y)} px did not start on the conversation`);
    for (const turn of turns)
      for (let step = 0; step < 10; step += 1) {
        y += turn / 10;
        await touch("touchMove", [{ x: shown.x, y }]);
        await delay(16);
      }
    await touch("touchEnd", []);
    await delay(300);
  };
  const back = () =>
    inFrame(
      cdp,
      frame,
      `(({ scrollHeight, clientHeight, scrollTop }) => scrollHeight - clientHeight - scrollTop)(${CONVERSATION})`,
    );
  const pinched = async (scale) => {
    await cdp.call("Emulation.setPageScaleFactor", { pageScaleFactor: scale });
    await waitInFrame(
      cdp,
      frame,
      `document.documentElement.hasAttribute("data-parent-magnified") === ${scale > 1}`,
    );
  };
  const turned = async (state) => {
    await finger(-30, 150);
    const read = await back();
    if (read < 60) throw new Error(`${state}, a finger that turned scrolled back ${read} px`);
  };
  // A phone of a broken density gives the room a broken width, of which the browser reports the whole pixels (#8177);
  // here a zoom of its frame does.
  await evaluate(cdp, "document.querySelector('iframe').style.zoom = '1.05'");
  await delay(300);
  assertEqual(
    await inFrame(
      cdp,
      frame,
      `[document.documentElement.getBoundingClientRect().width - visualViewport.width > 0.3, document.documentElement.hasAttribute("data-player-magnified")].join()`,
    ),
    "true,false",
    "A room of a broken width counts as magnified",
  );
  await turned("In a fresh room of a broken width");
  await evaluate(cdp, "document.querySelector('iframe').style.zoom = ''");
  // At 1.4 the shown part still reaches into the conversation.
  await pinched(1.4);
  assertEqual(await contained(), "contain|auto|auto", "The magnified room keeps the finger");
  const from = await evaluate(cdp, "return visualViewport.offsetTop");
  await finger(-150);
  // After a pull back and a jump to the end the first finger can move nothing (#8173).
  await finger(-150);
  const moved = (await evaluate(cdp, "return visualViewport.offsetTop")) - from;
  if (moved < 40)
    throw new Error(`Two fingers moved the page around the magnified room ${moved} px`);
  await pinched(1);
  assertEqual(await contained(), "contain|contain|contain", "The room at its own size again");
  await turned("After the pinch back");
  await cdp.call("Emulation.setTouchEmulationEnabled", { enabled: false });
}

/**
 * The hallway's Start enters the room, whose session and saved value the parent keeps; Export shows the saved data on
 * the parent's page; Continue goes on after a reload and the sidebar's Exit; the end's Exit returns to Start, no room.
 * The export imports into a new session's room, restores the value and opens no room; Back during its commit waits.
 * The hallway's Saved data clears after a wake. Hosted Clear is the owner's (90443 on #5853).
 */
export async function hostedPlayroomScenario(cdp) {
  await withHostedServer(async (parent) => {
    await setViewport(cdp, 1440, 900);
    await navigate(cdp, `${parent}/?package=kept-session`);
    // Saved data offers Clear beside Start, where no session can continue, and not beside Continue (92775 on #5853).
    const clearOffered = () =>
      evaluate(cdp, `return !!document.querySelector('[data-hallway-saved="clear"]')`);
    await waitFor(cdp, `!!document.querySelector('${HALLWAY("start")}')`, 15_000, "No Start");
    assertEqual(await clearOffered(), true, "Saved data did not offer Clear beside Start");
    // The hallway keeps its look once a parent dialog came and went, though the room's stylesheet the dialogs load
    // stays on the page (#6251): every computed property of each element under it and of its ::before, ::after,
    // ::marker and ::details-content, once transitions ended; custom properties, which show nothing by themselves, left
    // out.
    const look = () =>
      evaluate(
        cdp,
        `document.activeElement?.blur();
        const all = (style) => Object.fromEntries(Array.from(style).filter((name) => !name.startsWith('--'))
          .map((name) => [name, style.getPropertyValue(name)]));
        return Promise.all(document.getAnimations().map((each) => each.finished)).then(() =>
          [...document.querySelectorAll('.hallway, .hallway *, .tab-status')].map((node, at) => ({
            node: at + ' ' + node.tagName.toLowerCase() + (typeof node.className === 'string' && node.className ? '.' + node.className.split(' ').join('.') : ''),
            styles: Object.fromEntries(['', '::before', '::after', '::marker', '::details-content']
              .map((pseudo) => [pseudo, all(getComputedStyle(node, pseudo || null))])),
          })));`,
      );
    const firstLook = await look();
    await evaluate(cdp, `document.querySelector('.hallway-saved summary').click()`);
    await evaluate(cdp, `document.querySelector('[data-hallway-saved="export"]').click()`);
    await waitFor(cdp, `!!document.querySelector('[data-saved-data-export]')`, 8_000, "No export");
    await assertHands(cdp, "the hallway under its Export dialog", "button");
    await pressEscape(cdp);
    await waitFor(cdp, `!document.querySelector('[data-saved-data-export]')`, 8_000, "Export open");
    await evaluate(cdp, `document.querySelector('.hallway-saved summary').click()`);
    assertEqual(firstChange(firstLook, await look()), null, "A dialog changed the hallway's look");
    // At a phone's density, which an emulated page takes into its styles only as it loads.
    await cdp.call("Emulation.setDeviceMetricsOverride", {
      width: 1440,
      height: 900,
      deviceScaleFactor: 2,
      mobile: false,
    });
    // Pinched in the hallway already: the room hears it at its welcome (#7997).
    await cdp.call("Emulation.setPageScaleFactor", { pageScaleFactor: 2 });
    let frame = await enter(cdp, "start");
    await waitInFrame(
      cdp,
      frame,
      `document.body.textContent.includes('This is visit 1.') && !!${choice("One point")}`,
    );
    await waitUntil(
      cdp,
      async () => (await parentRows(cdp)).kept,
      8_000,
      "The parent did not keep the session",
    );
    assertEqual(
      (await parentRows(cdp)).visits,
      '{"v":1,"value":1}',
      "The parent keeps the saved value",
    );
    const magnified = `document.documentElement.hasAttribute("data-parent-magnified")`;
    assertEqual(
      [
        await evaluate(cdp, "return visualViewport.scale"),
        await inFrame(cdp, frame, magnified),
      ].join(),
      "2,true",
      "A room entered from a magnified hallway does not know it",
    );
    await cdp.call("Emulation.setPageScaleFactor", { pageScaleFactor: 1 });
    await waitInFrame(cdp, frame, `!${magnified}`);
    // A phone's pull to refresh, which this browser lacks, is off for the shown page only while a room stands (#7965).
    const pulled = "getComputedStyle(document.documentElement).overscrollBehaviorY";
    const contained = async () =>
      [
        await evaluate(cdp, `return ${pulled}`),
        await inFrame(cdp, frame, pulled),
        await inFrame(cdp, frame, `getComputedStyle(${CONVERSATION}).overscrollBehaviorY`),
      ].join("|");
    assertEqual(
      await contained(),
      "contain|contain|contain",
      "A finger moving down could load the page again in a room, or the conversation hands its scroll on",
    );
    // With a mouse the conversation keeps its own height, also at a density where a phone's is rounded (#7997,
    // `soft-keyboard.mjs`).
    assertEqual(
      await inFrame(
        cdp,
        frame,
        "[devicePixelRatio, getComputedStyle(document.querySelector('.transcript-scroll')).maxHeight].join()",
      ),
      "2,none",
      "With a mouse the conversation's height is rounded",
    );
    await fingersInRoom(cdp, frame, contained);
    await setViewport(cdp, 1440, 900);

    // Export on the parent's page, as text, from the room's Settings; Escape closes it and Export has focus again.
    await inFrame(cdp, frame, `document.querySelector('[data-settings-trigger]').click()`);
    await waitInFrame(cdp, frame, `!!document.querySelector('[data-export-saved-data]')`);
    await inFrame(cdp, frame, `document.querySelector('[data-export-saved-data]').click()`);
    await chooseText(cdp, "export", "[data-export-text]");
    await waitUntil(
      cdp,
      () => evaluate(cdp, `return document.querySelector('[data-export-text]')?.value.length > 0`),
      8_000,
      "The parent's export gave no text",
    );
    // The shown Tease, whose title is known, is named by its title alone (86963 on #5800).
    assertEqual(
      await evaluate(
        cdp,
        `const row = document.querySelector('[data-export-script="development-package:kept-session"]');
        return row !== null && row.textContent.includes('Kept session fixture') && !row.textContent.includes('development-package:kept-session')`,
      ),
      true,
      "Export showed the scope beside a known title",
    );
    const exported = await evaluate(
      cdp,
      `return document.querySelector('[data-export-text]').value`,
    );
    await copiesCapturedText(cdp, exported);
    await pressEscape(cdp);
    await waitInFrame(
      cdp,
      frame,
      `document.hasFocus() && document.activeElement?.hasAttribute('data-export-saved-data') === true`,
      "Export did not take focus again after the parent's dialog closed",
    );
    // Focus that leaves the frame and comes back finds that control again (`parentInput.ts`).
    await evaluate(
      cdp,
      `const status = document.querySelector('.tab-status');
      status.tabIndex = -1;
      status.focus();
      document.querySelector('iframe').focus();`,
    );
    await waitInFrame(
      cdp,
      frame,
      `document.hasFocus() && document.activeElement?.hasAttribute('data-export-saved-data') === true`,
      "Export did not take focus again once focus came back to the frame",
    );
    await evaluate(cdp, `document.querySelector('.tab-status').removeAttribute('tabindex')`);

    await cdp.call("Page.reload");
    await waitFor(cdp, `!!document.querySelector('${HALLWAY("continue")}')`, 15_000, "No Continue");
    assertEqual(await clearOffered(), false, "Saved data offered Clear beside Continue");
    // Import from the hallway that offers Continue says that it ends that session, as in the room (93525 on #6099).
    await reviewHallwayImport(cdp, exported);
    assertEqual(
      await importConfirmation(cdp),
      "true|End and replace",
      "The hallway's Import beside Continue did not say it ends the session",
    );
    await pressEscape(cdp);
    await waitFor(cdp, `!document.querySelector('[data-saved-data-import]')`, 8_000);
    frame = await enter(cdp, "continue");
    await waitInFrame(
      cdp,
      frame,
      `!!${choice("One point")} && document.body.textContent.includes('This is visit 1.')`,
      "Continue did not return to the kept choice",
    );

    await sidebarCase(cdp, frame);
    // The sidebar's Exit during the session, a real press: the hallway at once, its Continue focused, no dialog in the
    // room or the parent until the frame is gone, and no write of the session or saved data at the leave (#6159).
    await evaluate(
      cdp,
      `window.__leaveWrites = 0;
      window.__leaveDialogs = 0;
      for (const name of ['put', 'add', 'delete', 'clear']) {
        const own = IDBObjectStore.prototype[name];
        IDBObjectStore.prototype[name] = function (...args) {
          if (['sessions', 'values'].includes(this.name)) window.__leaveWrites += 1;
          return Reflect.apply(own, this, args);
        };
      }
      ${DIALOG_WATCH("window.__leaveDialogs += 1")}`,
    );
    const roomDialogs = [];
    const stopListening = cdp.on("Runtime.consoleAPICalled", ({ args }) => {
      if (args[0]?.value === ROOM_DIALOG) roomDialogs.push(args[0].value);
    });
    await inFrame(cdp, frame, DIALOG_WATCH(`console.debug(${JSON.stringify(ROOM_DIALOG)})`));
    // The room's watch is heard: Settings, a dialog, reports itself, then closes.
    await inFrame(cdp, frame, `document.querySelector('[data-settings-trigger]').click()`);
    await waitUntil(
      cdp,
      async () => roomDialogs.length > 0,
      8_000,
      "The room's dialog watch was not heard",
    );
    await inFrame(
      cdp,
      frame,
      `document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`,
    );
    await waitInFrame(cdp, frame, `!document.querySelector('[data-player-settings]')`);
    roomDialogs.length = 0;
    // The keep of the session Continue showed may still be under way: the count starts after a second with no call
    // that writes the parent's stores.
    let writes = -1;
    await waitUntil(
      cdp,
      async () => {
        const now = await evaluate(cdp, `return window.__leaveWrites`);
        const still = now === writes;
        writes = now;
        if (!still) await delay(1_000);
        return still;
      },
      15_000,
      "The parent's writes did not stand still before the press",
    );
    await evaluate(cdp, `window.__leaveWrites = 0`);
    await pressAt(cdp, await roomPoint(cdp, frame, "[data-room-exit]"));
    await waitFor(
      cdp,
      `!document.querySelector('iframe') && document.activeElement?.matches('${HALLWAY("continue")}') === true`,
      8_000,
      "The sidebar's Exit did not return to the hallway's Continue, focused",
    );
    stopListening();
    assertEqual(
      await evaluate(cdp, `return [window.__leaveWrites, window.__leaveDialogs].join('|')`),
      "0|0",
      "The sidebar's Exit wrote the session or saved data, or the parent showed a dialog",
    );
    assertEqual(roomDialogs.length, 0, "The room showed a dialog on the way out");
    // Also after the parent's dialogs, whose stylesheet stays on the page.
    assertEqual(
      await evaluate(cdp, `return ${pulled}`),
      "auto",
      "The hallway lost the browser's pull to refresh",
    );
    // The browser goes back to the hallway magnified as it was left there; `physicalClickOn` presses by the page at its
    // own size (#8745).
    await cdp.call("Emulation.setPageScaleFactor", { pageScaleFactor: 1 });
    frame = await enter(cdp, "continue");
    await waitInFrame(
      cdp,
      frame,
      `!!${choice("One point")} && document.body.textContent.includes('This is visit 1.')`,
      "Continue after the sidebar's Exit did not return to the kept choice",
    );

    // Enter held on Exit through the leave repeats on the hallway's focused Continue, which takes only a fresh press.
    await inFrame(cdp, frame, `document.querySelector('[data-room-exit]').focus()`);
    await enterKey(cdp, "keyDown");
    await waitFor(
      cdp,
      `!document.querySelector('iframe') && document.activeElement?.matches('${HALLWAY("continue")}') === true`,
      8_000,
      "Enter on the sidebar's Exit did not return to the hallway's Continue, focused",
    );
    await enterKey(cdp, "keyDown", true);
    await enterKey(cdp, "keyUp");
    await delay(300);
    assertEqual(await frames(cdp), 0, "A held Enter opened the room again from the hallway");
    await enterKey(cdp, "keyDown");
    await enterKey(cdp, "keyUp");
    await roomReady(cdp, "A fresh Enter on the hallway's Continue did not open the room");
    frame = await playroomFrame(cdp);
    await waitInFrame(cdp, frame, `!!${choice("One point")}`);

    // The end, whose Exit returns to the hallway with Start and no room.
    await inFrame(cdp, frame, `${choice("One point")}.click()`);
    await waitInFrame(cdp, frame, `!!document.querySelector('[data-session-end-close]')`);
    // The end reaches the parent with the room's next keep, which an Exit before its transaction refuses, leaving the
    // keep before the end to offer Continue (docs/DATA-AND-API.md, "The parent's port"; #7514).
    const endShown = performance.now();
    await waitUntil(
      cdp,
      () => parentEnded(cdp),
      15_000,
      "The parent did not keep the session's end",
    );
    console.log(
      `player-browser-smoke: hostedPlayroom: waited ${Math.round(performance.now() - endShown)} ms from seeing the end dialog until the parent kept the end`,
    );
    await inFrame(cdp, frame, `document.querySelector('[data-session-end-close]').click()`);
    await waitFor(
      cdp,
      `!!document.querySelector('${HALLWAY("start")}') && !document.querySelector('iframe')`,
      8_000,
      "The end dialog's Exit did not return to the hallway's Start",
    );

    // A new session keeps a new value; the saved data exported before imports from its room and restores the value. A
    // saved-data import opens no room: the hallway's Start shows under its result (91351 on #5853, clause 4).
    frame = await enter(cdp, "start");
    await waitInFrame(cdp, frame, `document.body.textContent.includes('This is visit 2.')`);
    await waitUntil(
      cdp,
      async () => (await parentRows(cdp)).visits === '{"v":1,"value":2}',
      8_000,
      "The parent did not keep the new value",
    );
    await reviewImport(cdp, frame, exported);
    await evaluate(cdp, `document.querySelector('[data-import-confirm]').click()`);
    await waitUntil(
      cdp,
      () => evaluate(cdp, `return document.body.innerText.includes('Saved data imported.')`),
      8_000,
      "The parent's import did not end",
    );
    assertEqual(
      (await parentRows(cdp)).visits,
      '{"v":1,"value":1}',
      "The import restores the value",
    );
    await pressEscape(cdp);
    await waitFor(
      cdp,
      `!!document.querySelector('${HALLWAY("start")}') && !document.querySelector('iframe')`,
      8_000,
      "The saved-data import did not leave the hallway's Start with no room",
    );

    // Back during a confirmed import's commit waits for it, the room and its dialog shown meanwhile, then leaves: the
    // import commits (92797 on #6099). The commit waits behind a write of the smoke's own to the parent's `heads`.
    frame = await enter(cdp, "start");
    await waitUntil(
      cdp,
      async () => (await parentRows(cdp)).visits === '{"v":1,"value":2}',
      8_000,
      "The parent did not keep the next value",
    );
    await reviewImport(cdp, frame, exported);
    await evaluate(cdp, HOLD_HEADS);
    try {
      await evaluate(cdp, `document.querySelector('[data-import-confirm]').click()`);
      await evaluate(cdp, "history.back()");
      await new Promise((resolve) => setTimeout(resolve, 1_000));
      assertEqual(
        await evaluate(
          cdp,
          `return JSON.stringify([document.querySelectorAll('iframe').length, !!document.querySelector('[data-saved-data-import]')])`,
        ),
        "[1,true]",
        "Back did not wait for the import's commit with the room and its dialog shown",
      );
    } finally {
      await evaluate(cdp, "window.__holdingHeads = false");
    }
    await waitFor(
      cdp,
      `!!document.querySelector('.hallway:not([hidden]) [data-hallway-entry]') && !document.querySelector('iframe')`,
      8_000,
      "Back during the import's commit did not return to the hallway",
    );
    assertEqual(
      (await parentRows(cdp)).visits,
      '{"v":1,"value":1}',
      "The import Back waited for did not commit",
    );

    // A wake while the hallway's Saved data asks leaves its dialog working: Clear then clears (93257 on #6099).
    await waitFor(
      cdp,
      `!!document.querySelector('${HALLWAY("start")}')`,
      8_000,
      "No Start to clear beside",
    );
    await evaluate(cdp, `document.querySelector('[data-hallway-saved="clear"]').click()`);
    await waitFor(
      cdp,
      `!!document.querySelector('[data-parent-confirm-clear]')`,
      8_000,
      "Clear did not ask",
    );
    await wakeHallway(cdp);
    await evaluate(cdp, `document.querySelector('[data-parent-confirm-clear]').click()`);
    await waitUntil(
      cdp,
      async () => (await parentRows(cdp)).visits === null,
      8_000,
      "Clear after a wake cleared nothing",
    );
    // Beside Start, Import says nothing of a session (and, Clear having emptied it, replaces nothing).
    await waitFor(
      cdp,
      `!!document.querySelector('${HALLWAY("start")}')`,
      8_000,
      "No Start after Clear",
    );
    await reviewHallwayImport(cdp, exported);
    assertEqual(
      await importConfirmation(cdp),
      "false|Import",
      "The hallway's Import beside Start spoke of a session",
    );
    await pressEscape(cdp);
    await waitFor(cdp, `!document.querySelector('[data-saved-data-import]')`, 8_000);

    // A Restart confirmed after a wake opens the room on a new session (93352 on #6099).
    frame = await enter(cdp, "start");
    await waitInFrame(cdp, frame, `document.body.textContent.includes('This is visit 1.')`);
    await waitUntil(cdp, async () => (await parentRows(cdp)).kept, 8_000, "No session kept");
    await cdp.call("Page.reload");
    await waitFor(cdp, `!!document.querySelector('${HALLWAY("restart")}')`, 15_000, "No Restart");
    await physicalClick(cdp, HALLWAY("restart"));
    await waitFor(
      cdp,
      `!!document.querySelector('[data-restart-confirm-restart]')`,
      8_000,
      "Restart did not ask",
    );
    assertEqual(
      await value(cdp, RESTART_TITLE),
      "Restart the Playroom's session?",
      "The Playroom's Restart beside the Debug room's asked of another room",
    );
    await wakeHallway(cdp);
    await evaluate(cdp, `document.querySelector('[data-restart-confirm-restart]').click()`);
    await roomReady(cdp, "Restart after a wake opened no room");
    frame = await playroomFrame(cdp);
    await waitInFrame(cdp, frame, `document.body.textContent.includes('This is visit 2.')`);
  });
  // On an origin of its own, with nothing kept.
  await withHostedServer(async (parent) => {
    await backCase(cdp, parent);
  });
}

/**
 * One Back leaves the room and one more the page, though the page was loaded again in the room or Forward pressed in the
 * hallway, and Forward reaches a page opened after the room (#8595).
 */
async function backCase(cdp, parent) {
  const at = {
    hallway: `!document.querySelector('iframe') && !!document.querySelector('${HALLWAY("continue")}')`,
    before: `location.href === 'about:blank'`,
    onward: `location.pathname === '/onward'`,
  };
  const go = async (step, shows) => {
    await evaluate(cdp, `setTimeout(() => history.${step}())`);
    // A step between two entries that both show the hallway changes nothing to wait for.
    await delay(500);
    await waitFor(cdp, at[shows], 8_000, `The browser's ${step} did not show: ${shows}`);
  };
  await cdp.call("Page.navigate", { url: "about:blank" });
  await navigate(cdp, `${parent}/?package=kept-session`);
  await startKept(cdp);
  await cdp.call("Page.reload");
  await enter(cdp, "continue");
  await go("back", "hallway");
  await go("forward", "hallway");
  await go("back", "before");

  await go("forward", "hallway");
  await enter(cdp, "continue");
  await cdp.call("Page.navigate", { url: `${parent}/onward` });
  await waitFor(cdp, at.onward, 8_000, "The later page did not open");
  await go("back", "hallway");
  await go("forward", "onward");
  await go("back", "hallway");
  await go("back", "before");
}

/**
 * The page hidden and shown again, as a switch to another tab or app does, until the hallway read again. The queue's
 * browser cannot hide the page, so this sets its visibility and fires the event a switch fires.
 */
async function wakeHallway(cdp) {
  await evaluate(
    cdp,
    `window.__savedBefore = document.querySelector('.hallway-saved');
    for (const state of ['hidden', 'visible']) {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
      document.dispatchEvent(new Event('visibilitychange'));
    }`,
  );
  await waitFor(
    cdp,
    `!!document.querySelector('.hallway-saved') && document.querySelector('.hallway-saved') !== window.__savedBefore`,
    8_000,
    "The wake did not read the hallway again",
  );
}

/**
 * Holds the parent's `heads` store behind a write transaction of the smoke's own, so that a commit that writes it waits,
 * until `window.__holdingHeads` is false.
 */
const HOLD_HEADS = `return new Promise((held) => {
  const opening = indexedDB.open('teasescript-player-data');
  opening.onsuccess = () => {
    const store = opening.result.transaction(['heads'], 'readwrite').objectStore('heads');
    window.__holdingHeads = true;
    const spin = () => {
      if (window.__holdingHeads) store.count().onsuccess = spin;
      else opening.result.close();
    };
    spin();
    held();
  };
})`;

/** Opens the parent's import from the room's Settings and reviews `text`, up to its confirmation. */
async function reviewImport(cdp, frame, text) {
  await inFrame(cdp, frame, `document.querySelector('[data-settings-trigger]').click()`);
  await waitInFrame(cdp, frame, `!!document.querySelector('[data-import-saved-data]')`);
  await inFrame(cdp, frame, `document.querySelector('[data-import-saved-data]').click()`);
  await reviewOpenImport(cdp, text);
}

/** Opens the hallway's Saved data Import and reviews `text`, up to its confirmation. */
async function reviewHallwayImport(cdp, text) {
  await evaluate(cdp, `document.querySelector('[data-hallway-saved="import"]').click()`);
  await reviewOpenImport(cdp, text);
}

/** Whether the reviewed import says it ends the current session, and its confirmation's shown words, as `ends|words`. */
function importConfirmation(cdp) {
  return evaluate(
    cdp,
    `const dialog = document.querySelector('[data-saved-data-import]');
    return dialog.textContent.includes('This ends your current session.') + '|' + dialog.querySelector('[data-import-confirm]').innerText.trim()`,
  );
}

/** Reviews `text` in the parent's open import, up to its confirmation. */
async function reviewOpenImport(cdp, text) {
  await waitFor(
    cdp,
    `!!document.querySelector('[data-saved-data-import] [data-import-tab="text"]')`,
    8_000,
    "The parent did not open its import",
  );
  // The dialog's opening focus passes through the dialog and ends on its first tab, which it selects: the press on Text
  // comes once that tab has the focus (97970 on #6151).
  await waitFor(
    cdp,
    `document.activeElement?.matches('[data-saved-data-import] [data-import-tab="file"]') === true`,
    8_000,
    "The parent's import did not focus its first tab",
  );
  await chooseText(cdp, "import", "[data-import-text]");
  await evaluate(
    cdp,
    `const field = document.querySelector('[data-import-text]'); field.value = ${JSON.stringify(text)}; field.dispatchEvent(new Event('input', { bubbles: true }))`,
  );
  await evaluate(cdp, `document.querySelector('[data-import-review]').click()`);
  await waitFor(
    cdp,
    `!!document.querySelector('[data-import-confirm]')`,
    8_000,
    "The parent did not review the import",
  );
}

/**
 * Presses the Text tab of the parent's open `dialog` ("import" or "export") as a person does, and waits until Text holds
 * with its `field` shown. A bare mousedown chose Text but left the focus on File, whose focus coming back chose File
 * again (128736 on #6673).
 */
async function chooseText(cdp, dialog, field) {
  const tab = `document.querySelector('[data-saved-data-${dialog}] [data-${dialog}-tab="text"]')`;
  await physicalClickOn(cdp, tab, `The parent's ${dialog} Text tab`);
  await waitFor(
    cdp,
    `${tab}?.getAttribute('aria-selected') === 'true' && !!document.querySelector(${JSON.stringify(field)})`,
    8_000,
    `The parent's ${dialog} did not keep Text`,
  );
}

/** The room's choice named `label`, as an expression for `inFrame` and `waitInFrame`. */
export const choice = (label) =>
  `[...document.querySelectorAll('[data-foreground-controls] button')].find((button) => button.textContent.trim() === ${JSON.stringify(label)})`;

/** Runs `action` in the page it is evaluated in at each change while a dialog is open there. */
const DIALOG_WATCH = (action) =>
  `new MutationObserver(() => {
    if (document.querySelector('[role="dialog"], [role="alertdialog"], dialog[open]')) ${action};
  }).observe(document.documentElement, { subtree: true, childList: true, attributes: true });`;
/** The room's dialog watch's console line; the test's listener keeps it, to be read once the frame is gone. */
const ROOM_DIALOG = "#6159 room dialog";

/** Where a person presses the element `selector` matches in the room `context`, in the parent page's coordinates. */
async function roomPoint(cdp, context, selector) {
  const inRoom = await inFrame(
    cdp,
    context,
    `(() => { const box = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
      return { x: box.left + box.width / 2, y: box.top + box.height / 2 }; })()`,
  );
  const frame = await evaluate(
    cdp,
    `const box = document.querySelector('iframe').getBoundingClientRect(); return { x: box.left, y: box.top };`,
  );
  return { x: frame.x + inRoom.x, y: frame.y + inRoom.y };
}

/** A real Enter `type` (`keyDown` or `keyUp`) to the focused element; `repeat` marks a held key's repeat. */
function enterKey(cdp, type, repeat = false) {
  return cdp.call("Input.dispatchKeyEvent", {
    type,
    key: "Enter",
    code: "Enter",
    windowsVirtualKeyCode: 13,
    ...(type === "keyDown" ? { text: "\r", autoRepeat: repeat } : {}),
  });
}

/**
 * Debug's rewind in the framed Debug room (docs/DEBUGGER.md "Rewind", #3040 row 6a), with the frame's own recording and
 * seek Worker, entered by Debug on in the Playroom (#6097): Back to here shows the first point under the bar's status,
 * and Back to live the live session again. A build with local changes refuses Back to here instead (`recordingRefused`,
 * #5998).
 */
export async function hostedRewindScenario(cdp) {
  await withHostedServer(async (parent) => {
    await setViewport(cdp, 1440, 900);
    await navigate(cdp, `${parent}/?package=rewind`);
    const status = `(document.querySelector('[data-rewind-status]')?.textContent.trim() ?? null)`;
    const rows = `[...document.querySelectorAll('.transcript-entry')].map((entry) => entry.textContent.trim())`;
    const playroom = await enter(cdp, "start");
    await waitInFrame(cdp, playroom, `!!${choice("Red")}`, "The first ask did not show");
    await inFrame(cdp, playroom, `document.querySelector('[data-settings-trigger]').click()`);
    await waitInFrame(
      cdp,
      playroom,
      `!!document.querySelector('[data-player-setting="debug-menu"]')`,
    );
    await inFrame(
      cdp,
      playroom,
      `document.querySelector('[data-player-setting="debug-menu"]').click()`,
    );
    // Debug on goes on in the Debug room, whose Debug menu is on (95296 on #6151).
    await roomReady(cdp, "Debug on did not go on in the Debug room", "debug");
    const frame = await playroomFrame(cdp);
    await waitInFrame(
      cdp,
      frame,
      `!!${choice("Red")}`,
      "The Debug room did not continue at the first ask",
    );
    await inFrame(cdp, frame, `${choice("Red")}.click()`);
    await waitInFrame(
      cdp,
      frame,
      `!!${choice("Left")} && !!document.querySelector('[data-back-to-here]')`,
      "The second ask did not offer Back to here",
    );
    const live = await inFrame(cdp, frame, rows);
    const build = playroomBuild();
    if (!readsRecordings(build)) {
      const seen = consoleRefusal(cdp);
      try {
        await recordingRefused("hostedRewind", "the framed rewind", build, {
          press: () => inFrame(cdp, frame, `document.querySelector('[data-back-to-here]').click()`),
          refused: seen.refused,
          played: async () => (await inFrame(cdp, frame, status))?.startsWith("Reviewing") === true,
        });
      } finally {
        seen.stop();
      }
      return;
    }

    // Again while an answer's own work refuses it as busy for a moment.
    await waitUntil(
      cdp,
      async () => {
        await inFrame(cdp, frame, `document.querySelector('[data-back-to-here]').click()`);
        await new Promise((resolve) => setTimeout(resolve, 250));
        return (await inFrame(cdp, frame, status)) !== null;
      },
      10_000,
      "The framed Back to here stayed refused",
    );
    await waitUntil(
      cdp,
      async () => (await inFrame(cdp, frame, status)) === "Reviewing · Point 1 of 2",
      60_000,
      "The framed rewind did not show the first point",
    );
    assertEqual(
      !!(await inFrame(cdp, frame, `!!${choice("Blue")}`)),
      true,
      "The first ask shows again",
    );

    await inFrame(cdp, frame, `document.querySelector('[data-rewind-return]').click()`);
    await waitInFrame(
      cdp,
      frame,
      `${status} === null && !!${choice("Left")}`,
      "Back to live did not show the live session",
    );
    assertEqual(
      JSON.stringify(await inFrame(cdp, frame, rows)),
      JSON.stringify(live),
      "Back to live shows the live transcript",
    );
  });
}

/**
 * The Debug room beside the Playroom (#6097): Debug on goes on in the Debug room as a copy kept apart; its Exit returns to
 * its group, the Playroom's Continue unchanged. Debug on over a kept debug session asks first: Cancel plays on, Overwrite
 * copies (A5); Restart session asks, and Clear deletes the Debug room at once (97821 on #6097). A launch without Debug
 * offers it nowhere (B1); a frame that could not reach its parent opens no Debug room store of its own.
 */
export async function hostedDebugRoomScenario(cdp) {
  for (const launch of [{ debug: false }, {}])
    await withHostedServer(async (parent) => {
      await setViewport(cdp, 1440, 900);
      await navigate(cdp, `${parent}/?package=kept-session`);
      await waitFor(
        cdp,
        `!!document.querySelector('${HALLWAY("start", "normal")}')`,
        15_000,
        "No hallway",
      );
      assertEqual(
        await evaluate(
          cdp,
          `return document.querySelector('[data-hallway-room="debug"]') === null`,
        ),
        true,
        `The hallway of a launch with ${JSON.stringify(launch)} offers no Debug room`,
      );
      const frame = await enter(cdp, "start");
      await waitInFrame(cdp, frame, `!!${choice("One point")}`);
      await inFrame(cdp, frame, `document.querySelector('[data-settings-trigger]').click()`);
      await waitInFrame(cdp, frame, `!!document.querySelector('[data-player-settings]')`);
      assertEqual(
        await inFrame(cdp, frame, `!!document.querySelector('[data-player-setting="debug-menu"]')`),
        false,
        `The Playroom of a launch with ${JSON.stringify(launch)} offers no Debug`,
      );
    }, launch);
  await withHostedServer(async (parent) => {
    await setViewport(cdp, 1440, 900);
    await navigate(cdp, `${parent}/?package=kept-session`);
    let frame = await enter(cdp, "start");
    await waitInFrame(
      cdp,
      frame,
      `document.body.textContent.includes('This is visit 1.') && !!${choice("One point")}`,
    );
    await waitUntil(cdp, async () => (await parentRows(cdp)).kept, 8_000, "No session kept");
    await inFrame(cdp, frame, `document.querySelector('[data-settings-trigger]').click()`);
    await waitInFrame(cdp, frame, `!!document.querySelector('[data-player-setting="debug-menu"]')`);
    await inFrame(
      cdp,
      frame,
      `document.querySelector('[data-player-setting="debug-menu"]').click()`,
    );
    await roomReady(cdp, "Debug on did not go on in the Debug room", "debug");
    frame = await playroomFrame(cdp);
    await waitInFrame(
      cdp,
      frame,
      `!!${choice("One point")} && document.body.textContent.includes('This is visit 1.')`,
      "The Debug room did not continue the Playroom's copy",
    );
    const copied = await parentRows(cdp, "debug");
    assertEqual(
      JSON.stringify([copied.kept, copied.visits]),
      JSON.stringify([true, '{"v":1,"value":1}']),
      "The Debug room keeps the copy",
    );

    await inFrame(cdp, frame, `${choice("One point")}.click()`);
    await waitInFrame(cdp, frame, `!!document.querySelector('[data-session-end-close]')`);
    await inFrame(cdp, frame, `document.querySelector('[data-session-end-close]').click()`);
    await waitFor(
      cdp,
      `document.activeElement?.matches('[data-hallway-room="debug"].primary') === true && !document.querySelector('iframe')`,
      8_000,
      "The Debug room's Exit did not return to its group",
    );
    await waitFor(
      cdp,
      `!!document.querySelector('${HALLWAY("continue")}')`,
      8_000,
      "The Playroom's Continue went",
    );

    frame = await enter(cdp, "continue");
    await waitInFrame(cdp, frame, `!!${choice("One point")}`, "The Playroom did not continue");
    const debugOn = () =>
      inFrame(
        cdp,
        frame,
        `(document.querySelector('[data-player-setting="debug-menu"]') ?? document.querySelector('[data-settings-trigger]')).click()`,
      ).then(() =>
        inFrame(
          cdp,
          frame,
          `document.querySelector('[data-player-setting="debug-menu"]')?.click()`,
        ),
      );
    await debugOn();
    await waitFor(
      cdp,
      `!!document.querySelector('[data-overwrite-confirm]')`,
      8_000,
      "Debug on did not ask first",
    );
    await evaluate(cdp, `document.querySelector('[data-overwrite-confirm-cancel]').click()`);
    await waitFor(
      cdp,
      `!document.querySelector('[data-overwrite-confirm]')`,
      8_000,
      "Cancel did not close the question",
    );
    await new Promise((resolve) => setTimeout(resolve, 500));
    assertEqual(
      await evaluate(
        cdp,
        `return [...document.querySelectorAll('iframe')].map((each) => new URL(each.src).searchParams.get('room') ?? 'normal').join()`,
      ),
      "normal",
      "Cancel left the Playroom playing, alone",
    );
    await waitInFrame(
      cdp,
      frame,
      `!!${choice("One point")}`,
      "The Playroom does not play on after Cancel",
    );
    await debugOn();
    await waitFor(
      cdp,
      `!!document.querySelector('[data-overwrite-confirm]')`,
      8_000,
      "Debug on did not ask again",
    );
    await evaluate(cdp, `document.querySelector('[data-overwrite-confirm-overwrite]').click()`);
    await roomReady(cdp, "Overwrite did not go on in the Debug room", "debug");
    frame = await playroomFrame(cdp);
    await waitInFrame(
      cdp,
      frame,
      `!!${choice("One point")}`,
      "The Debug room did not continue the new copy",
    );
    // Back: both rooms offer Continue. Restart session's Cancel keeps the focus on the room that asked (97813 on #6097).
    await evaluate(cdp, "history.back()");
    await waitFor(
      cdp,
      `!document.querySelector('iframe') && !!document.querySelector('${HALLWAY("restart", "debug")}') && !!document.querySelector('${HALLWAY("restart")}')`,
      8_000,
      "Back did not offer both rooms' Restart session",
    );
    await physicalClick(cdp, HALLWAY("restart", "debug"));
    await waitFor(
      cdp,
      `!!document.querySelector('[data-restart-confirm-cancel]')`,
      8_000,
      "Restart session did not ask",
    );
    assertEqual(
      await value(cdp, RESTART_TITLE),
      "Restart the Debug room's session?",
      "The Debug room's Restart session asked of another room",
    );
    await evaluate(cdp, `document.querySelector('[data-restart-confirm-cancel]').click()`);
    await waitFor(
      cdp,
      `!document.querySelector('[data-restart-confirm]') && document.activeElement?.matches('${HALLWAY("restart", "debug")}') === true`,
      8_000,
      "Cancel did not return the focus to the Debug room's Restart session",
    );

    // The sidebar's Exit in the Debug room, a real press: the hallway, its Debug room's Continue focused (97701 on #6159).
    frame = await enter(cdp, "continue", "The Debug room offered no Continue", "debug");
    await waitInFrame(cdp, frame, `!!${choice("One point")}`, "The Debug room did not continue");
    await pressAt(cdp, await roomPoint(cdp, frame, "[data-room-exit]"));
    await waitFor(
      cdp,
      `!document.querySelector('iframe') && document.activeElement?.matches('${HALLWAY("continue", "debug")}') === true`,
      8_000,
      "The Debug room's Exit did not return to the hallway's Debug room Continue, focused",
    );

    // Clear: asked, then the Debug room's session and saved data go at once, the Playroom's stay, and the next Start
    // begins from zero, not from the Playroom's saved data again.
    const playroomRows = JSON.stringify(await parentRows(cdp));
    const clear = `[data-hallway-saved="clear"][data-hallway-room="debug"]`;
    const pressClear = async () => {
      await evaluate(
        cdp,
        `document.querySelector('.hallway-saved[data-hallway-room="debug"]').open = true`,
      );
      await physicalClick(cdp, clear);
      await waitFor(
        cdp,
        `!!document.querySelector('[data-parent-confirm-clear]')`,
        8_000,
        "Clear did not ask",
      );
    };
    await pressClear();
    await evaluate(cdp, `document.querySelector('[data-parent-confirm-cancel]').click()`);
    await waitFor(
      cdp,
      `!document.querySelector('[data-parent-confirm]')`,
      8_000,
      "Cancel did not close Clear's question",
    );
    assertEqual((await parentRows(cdp, "debug")).kept, true, "Cancel cleared nothing");
    await pressClear();
    await evaluate(cdp, `document.querySelector('[data-parent-confirm-clear]').click()`);
    await waitFor(
      cdp,
      `!!document.querySelector('${HALLWAY("start", "debug")}') && !document.querySelector('.hallway-saved[data-hallway-room="debug"]')`,
      8_000,
      "Clear did not leave the Debug room's group with Start alone",
    );
    assertEqual(await frames(cdp), 0, "Clear opens no room");
    assertEqual(
      JSON.stringify(await parentRows(cdp, "debug")),
      JSON.stringify({ kept: false, visits: null, owed: 0 }),
      "Clear deletes the Debug room's session and saved data and marks no recording",
    );
    assertEqual(JSON.stringify(await parentRows(cdp)), playroomRows, "Clear leaves the Playroom's");
    frame = await enter(cdp, "start", "The Debug room's group did not offer Start", "debug");
    await waitInFrame(
      cdp,
      frame,
      `document.body.textContent.includes('This is visit 1.')`,
      "The Debug room's Start after Clear did not begin from zero",
    );
  });

  // A hosted frame that could not reach its parent opens no Debug room store of its own (96660 on #6151): the parent's
  // deadline shows that the Tease could not open, and Try again opens the Debug room.
  await withHostedServer(async (parent, _holds, failHosting) => {
    const opened = [];
    const unlisten = cdp.on("Runtime.bindingCalled", ({ name, payload }) => {
      if (name === "smokeOwnDebugStore") opened.push(payload);
    });
    await cdp.call("Runtime.addBinding", { name: "smokeOwnDebugStore" });
    const script = await addInitScript(
      cdp,
      `{
        const open = IDBFactory.prototype.open;
        IDBFactory.prototype.open = function (name, ...rest) {
          if (name === "teasescript-debug-rooms") globalThis.smokeOwnDebugStore(location.href);
          return open.call(this, name, ...rest);
        };
      }`,
    );
    try {
      await setViewport(cdp, 1440, 900);
      await navigate(cdp, `${parent}/?package=kept-session`);
      await waitFor(
        cdp,
        `!!document.querySelector('${HALLWAY("start", "debug")}')`,
        15_000,
        "No Debug room's Start",
      );
      failHosting();
      await physicalClick(cdp, HALLWAY("start", "debug"));
      await waitFor(
        cdp,
        card("failed"),
        16_000,
        "A frame that could not reach its parent does not show that the Tease could not open",
      );
      await evaluate(cdp, "document.querySelector('.tab-message-action button').click()");
      await roomReady(cdp, "Try again did not open the Debug room", "debug");
      assertEqual(
        JSON.stringify(opened),
        "[]",
        "A hosted frame opens no Debug room store of its own",
      );
    } finally {
      await removeInitScript(cdp, script);
      await cdp.call("Runtime.removeBinding", { name: "smokeOwnDebugStore" });
      unlisten();
    }
  });
}

/**
 * One Tease plays in one tab (docs/DATA-AND-API.md "The parent's port"): a second tab of it, its hallway still showing
 * Start, asks nothing at Clear and shows no frame and a card with no button, and the first plays on (owner, 87360 on
 * #5456; #5968). Once the first tab lets the Tease go, the second shows the hallway, whose Continue goes on from the kept
 * step; the first, opened again, shows the second.
 */
export async function hostedTabsScenario(cdp, debugPort) {
  await withHostedServer(async (parent) => {
    await setViewport(cdp, 1440, 900);
    const url = `${parent}/?package=kept-session`;
    await navigate(cdp, url);
    const tab = await secondTab(debugPort, url);
    const second = tab.cdp;
    try {
      assertEqual(
        await value(cdp, "document.visibilityState"),
        "hidden",
        "The first tab is not behind the second (#6519)",
      );
      const start = `!!document.querySelector('${HALLWAY("start")}')`;
      await waitFor(second, start, 15_000, "The second tab showed no Start");
      const frame = await startKept(cdp);
      assertEqual(await evaluate(second, `return ${start}`), true, "The second tab left Start");
      await evaluate(second, `document.querySelector('[data-hallway-saved="clear"]').click()`);
      const shown = `${card("elsewhere")} && !document.querySelector('iframe') && !document.querySelector('.tab-message-action button')`;
      await waitFor(second, shown, 8_000, "Clear in the second tab did not show the first");
      assertEqual(
        await evaluate(second, `return !!document.querySelector('[data-parent-confirm-clear]')`),
        false,
        "Clear in the second tab asked",
      );
      assertEqual(await frames(cdp), 1, "The first tab frames the Playroom once");
      await waitInFrame(cdp, frame, `!!${choice("One point")}`, "The first tab does not play on");
      // The first tab lets the Tease go, its page left as is (no visit that clears its data): the second shows the
      // hallway, whose Continue goes on from the kept step.
      await cdp.call("Page.navigate", { url: "about:blank" });
      await continuesKept(second, "The second tab after the first let the Tease go");
      assertEqual(await frames(second), 1, "The second tab frames the Playroom once");
      await cdp.call("Page.navigate", { url });
      await waitFor(
        cdp,
        `${card("elsewhere")} && !document.querySelector('iframe')`,
        8_000,
        "The first tab did not show the second",
      );
    } finally {
      await tab.close();
    }
  });
}

/**
 * Each way the parent's export reaches the clipboard writes the text its gesture captured: Copy the whole text, the
 * browser's copy (Ctrl+C) the selection at the key press. A selection moved right after the gesture, or while a
 * declined Clipboard API write is pending before the older copy, changes nothing; where the older copy cannot write,
 * nothing is written and the dialog says so. Focus emulation, which the copies need, is on only while they run.
 */
async function copiesCapturedText(cdp, text) {
  await cdp.call("Browser.grantPermissions", {
    permissions: ["clipboardReadWrite", "clipboardSanitizedWrite"],
  });
  await cdp.call("Emulation.setFocusEmulationEnabled", { enabled: true });
  try {
    await copiesInFocus(cdp, text);
  } finally {
    await cdp.call("Emulation.setFocusEmulationEnabled", { enabled: false });
  }
}

async function copiesInFocus(cdp, text) {
  const field = `document.querySelector('[data-export-text]')`;
  const ready = `!document.querySelector('[data-export-copy]').disabled && ${field}.selectionEnd === ${field}.value.length`;
  const copyStatus = `document.querySelector('[data-export-copy-status]').textContent.trim()`;
  // The page's own writes again, then a sentinel; `declining` holds each Clipboard API write until it is declined.
  const reset = (declining, older) =>
    evaluate(
      cdp,
      `return (async () => {
        delete navigator.clipboard.writeText;
        delete document.execCommand;
        await navigator.clipboard.writeText('sentinel');
        globalThis.smokeCopy = { done: false };
        const write = Clipboard.prototype.writeText;
        Object.defineProperty(navigator.clipboard, 'writeText', { configurable: true, value: (copied) =>
          ${declining}
            ? new Promise((_, reject) => { globalThis.smokeCopy.decline = () => reject(new DOMException('Refused', 'NotAllowedError')); })
            : write.call(navigator.clipboard, copied).finally(() => { globalThis.smokeCopy.done = true; }) });
        const exec = Document.prototype.execCommand;
        Object.defineProperty(document, 'execCommand', { configurable: true, value: (...command) => {
          globalThis.smokeCopy.done = true;
          return ${older} && exec.apply(document, command);
        } });
      })()`,
    );
  const moveTo = (start, end) => `${field}.setSelectionRange(${start}, ${end});`;
  for (const gesture of ["button", "native"]) {
    const captured = gesture === "button" ? text : text.slice(0, 5);
    const elsewhere = gesture === "button" ? [0, 5] : [0, 6];
    for (const leg of ["modern", "older"]) {
      for (const moved of [false, true]) {
        const what = `${gesture} copy by the ${leg} leg, selection ${moved ? "moved" : "unchanged"}`;
        await reset(leg === "older", true);
        // Focused anew, the field selects its whole text after the check.
        await evaluate(cdp, `${field}.blur(); ${field}.focus()`);
        await waitUntil(cdp, () => value(cdp, ready), 8_000, `Not ready for the ${what}`);
        if (gesture === "native") await evaluate(cdp, moveTo(0, 5));
        // A move right after the gesture's own handler: the listener runs after the dialog's.
        const after = moved && leg === "modern" ? moveTo(...elsewhere) : "";
        const target =
          gesture === "button" ? `document.querySelector('[data-export-copy]')` : field;
        await evaluate(
          cdp,
          `${target}.addEventListener('${gesture === "button" ? "click" : "copy"}', () => { ${after} }, { once: true })`,
        );
        if (gesture === "button") await physicalClick(cdp, "[data-export-copy]");
        else await key(cdp, "c", { modifiers: 2 });
        if (leg === "older") {
          await waitUntil(
            cdp,
            () => value(cdp, `globalThis.smokeCopy.decline !== undefined`),
            8_000,
            `No Clipboard API write for the ${what}`,
          );
          if (moved) await evaluate(cdp, moveTo(...elsewhere));
          await evaluate(cdp, `globalThis.smokeCopy.decline()`);
        }
        await waitUntil(
          cdp,
          () => value(cdp, `globalThis.smokeCopy.done`),
          8_000,
          `The ${what} did not write`,
        );
        await waitUntil(
          cdp,
          async () => (await value(cdp, copyStatus)) === "Copied.",
          8_000,
          `The ${what} was not reported`,
        );
        assertEqual(
          await evaluate(cdp, `return navigator.clipboard.readText()`),
          captured,
          `The ${what} writes the captured text`,
        );
      }
    }
  }
  // The older copy cannot write: nothing is written, and the dialog says the copy did not happen.
  await reset(true, false);
  await physicalClick(cdp, "[data-export-copy]");
  await waitUntil(
    cdp,
    () => value(cdp, `globalThis.smokeCopy.decline !== undefined`),
    8_000,
    "No Clipboard API write for the failed copy",
  );
  await evaluate(cdp, `globalThis.smokeCopy.decline()`);
  await waitUntil(
    cdp,
    async () =>
      (await value(cdp, copyStatus)) ===
      "Copying is not available here. Download the file instead.",
    8_000,
    "A copy that did not happen was not reported",
  );
  assertEqual(
    await evaluate(cdp, `return navigator.clipboard.readText()`),
    "sentinel",
    "A copy that did not happen writes nothing",
  );
  await evaluate(cdp, `delete navigator.clipboard.writeText; delete document.execCommand;`);
}

/**
 * The first element, pseudo-element and property that differ between two of the hallway's looks, or `null`; an element
 * is named by its position in document order, its tag and its classes.
 */
function firstChange(before, after) {
  if (before.length !== after.length)
    return `${before.length} elements before, ${after.length} after`;
  for (const [at, { node, styles }] of before.entries()) {
    if (after[at].node !== node) return `${node} before, ${after[at].node} after`;
    for (const [pseudo, was] of Object.entries(styles)) {
      const now = after[at].styles[pseudo];
      const name = [...new Set([...Object.keys(was), ...Object.keys(now)])].find(
        (each) => was[each] !== now[each],
      );
      if (name !== undefined)
        return `${node}${pseudo} ${name}: ${was[name]} before, ${now[name]} after`;
    }
  }
  return null;
}

/**
 * Runs `run` with the origin of a parent page over a second smoke server, which serves the framed Playroom and the test
 * packages alone, the routes both hold (`heldRoutes`), each the end of a package route, and a function after which the
 * Playroom's server answers its next `/player/hosting.json` with 503. The parent's launch has `launch` as its Debug field
 * (`parentListener`).
 */
export async function withHostedServer(run, launch) {
  const { server } = await startSmokeServer();
  const [served] = server.listeners("request");
  const holds = heldRoutes(
    served,
    (path, end) => path.startsWith("/dev-package/") && path.endsWith(end),
  );
  const playroom = (request, response) => {
    if (!holds.takes(request, response)) served(request, response);
  };
  const ports = { scheme: "http", frame: server.address().port, parent: 0 };
  const framed = framedListener(playroom, ports);
  let failsHosting = false;
  server.removeAllListeners("request");
  server.on("request", (request, response) => {
    if (failsHosting && request.url?.split("?", 1)[0] === "/player/hosting.json") {
      failsHosting = false;
      return void response.writeHead(503).end();
    }
    return framed(request, response);
  });
  const parentServer = createServer(parentListener(playroom, ports, launch));
  try {
    await new Promise((resolve, reject) => {
      parentServer.once("error", reject);
      parentServer.listen(0, "127.0.0.1", resolve);
    });
    ports.parent = parentServer.address().port;
    await run(`http://127.0.0.1:${ports.parent}`, holds, () => {
      failsHosting = true;
    });
  } finally {
    holds.clear();
    await new Promise((resolve) => parentServer.close(resolve));
    await new Promise((resolve) => server.close(resolve));
  }
}

// For each connection, the worlds `playroomFrame` made whose frame has not been waited on since: the next wait in each
// is its frame's first view and takes `FIRST_VIEW_MS`, as the first wait after a page's load does (#5803).
const unshown = new WeakMap();

/**
 * Waits until a room's frame is ready, of any room or of the Debug room (`room` "debug"). Opening a room loads the
 * Playroom in a new frame, so it takes a load's limit; the parent page itself waits longer still (#7810).
 */
function roomReady(cdp, failure, room = null) {
  const READY = `document.querySelector('iframe[data-room="ready"]')`;
  return waitFor(
    cdp,
    room === null ? `!!${READY}` : `${READY}?.src.includes('room=${room}') === true`,
    FIRST_VIEW_MS,
    failure,
  );
}

/** An execution context in the Playroom frame of the page, once it has one: a world of its own over the frame's DOM. */
async function playroomFrame(cdp) {
  let frameId = null;
  await waitUntil(
    cdp,
    async () => {
      const tree = (await cdp.call("Page.getFrameTree")).result.frameTree;
      frameId =
        tree.childFrames?.find(({ frame }) => frame.url.includes("/player/"))?.frame.id ?? null;
      return frameId !== null;
    },
    15_000,
    "The parent did not frame the Playroom",
  );
  const world = await cdp.call("Page.createIsolatedWorld", { frameId, worldName: "hosted-smoke" });
  unshown.set(cdp, (unshown.get(cdp) ?? new Set()).add(world.result.executionContextId));
  return world.result.executionContextId;
}

/** The value of `expression` in the room whose execution context is `context` (`enter`). */
export async function inFrame(cdp, context, expression) {
  const response = await cdp.call("Runtime.evaluate", {
    expression,
    contextId: context,
    returnByValue: true,
  });
  if (response.result.exceptionDetails)
    throw new Error(JSON.stringify(response.result.exceptionDetails));
  return response.result.result.value;
}

/** Waits until `expression` is true in the room whose execution context is `context` (`enter`). */
export function waitInFrame(
  cdp,
  context,
  expression,
  failure = `Timed out waiting in the frame for: ${expression}`,
) {
  return waitUntil(
    cdp,
    async () => (await inFrame(cdp, context, expression)) === true,
    unshown.get(cdp)?.delete(context) ? FIRST_VIEW_MS : 15_000,
    failure,
  );
}

/** Whether the parent keeps the fixture's session, its saved `visits` and how many Clears owe deletions, in the parent. */
function parentRows(cdp, room = "normal") {
  return evaluate(
    cdp,
    `return new Promise((resolve) => {
      const opening = indexedDB.open('teasescript-player-data');
      opening.onsuccess = () => {
        const key = ['local', 'development-package:kept-session', '${room}'];
        const tx = opening.result.transaction(['sessions', 'values', 'receipts']);
        const session = tx.objectStore('sessions').getKey(key);
        const visits = tx.objectStore('values').get([...key, 'visits']);
        const owed = tx.objectStore('receipts').count(IDBKeyRange.bound([...key, 0], [...key, 0, []]));
        tx.oncomplete = () => {
          opening.result.close();
          resolve({
            kept: session.result !== undefined,
            visits: visits.result ?? null,
            owed: owed.result,
          });
        };
      };
      opening.onerror = () => resolve({ kept: false, visits: null, owed: 0 });
    })`,
  );
}

/** Whether the parent keeps the fixture's session as ended by `exit`: its last kept event's kind. */
function parentEnded(cdp) {
  return evaluate(
    cdp,
    `return new Promise((resolve) => {
      const opening = indexedDB.open('teasescript-player-data');
      opening.onsuccess = () => {
        const key = ['local', 'development-package:kept-session', 'normal'];
        const tx = opening.result.transaction(['sessions', 'events']);
        let ended = false;
        const session = tx.objectStore('sessions').get(key);
        session.onsuccess = () => {
          const count = session.result?.eventCount ?? 0;
          if (count === 0) return;
          const last = tx.objectStore('events').get([...key, count - 1]);
          last.onsuccess = () => (ended = JSON.parse(last.result ?? 'null')?.kind === 'exit');
        };
        tx.oncomplete = () => {
          opening.result.close();
          resolve(ended);
        };
      };
      opening.onerror = () => resolve(false);
    })`,
  );
}

/** Opens a second tab of the browser on `url`, after `before(cdp)`; resolves with its connection and its close. */
async function secondTab(debugPort, url, before = async () => {}) {
  const browser = await connectCdp(
    (await (await fetch(`http://127.0.0.1:${debugPort}/json/version`)).json()).webSocketDebuggerUrl,
  );
  const { result: target } = await browser.call("Target.createTarget", { url: "about:blank" });
  const cdp = await connectCdp(`ws://127.0.0.1:${debugPort}/devtools/page/${target.targetId}`);
  await cdp.call("Page.enable");
  await cdp.call("Runtime.enable");
  await before(cdp);
  await navigate(cdp, url);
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

const card = (kind) => `document.querySelector('.tab-message')?.dataset.tabView === '${kind}'`;
const frames = (cdp) => evaluate(cdp, "return document.querySelectorAll('iframe').length");

/**
 * Presses the hallway's `entry`, "start" or "continue" ("restart" asks first), in the tab of `cdp` and waits until its
 * room is ready (`data-room`); resolves with the room's execution context.
 */
export async function enter(
  cdp,
  entry,
  failure = `The hallway did not offer ${entry}`,
  room = "normal",
) {
  await waitFor(cdp, `!!document.querySelector('${HALLWAY(entry, room)}')`, 15_000, failure);
  await physicalClick(cdp, HALLWAY(entry, room));
  await roomReady(cdp, `${failure}: its room did not open`);
  return playroomFrame(cdp);
}

/**
 * Presses the hallway's Start of `kept-session` in the tab of `cdp` and waits until the room's choice shows and the
 * parent has a session.
 */
export async function startKept(cdp) {
  const frame = await enter(cdp, "start");
  await waitInFrame(cdp, frame, `!!${choice("One point")}`);
  await waitUntil(cdp, async () => (await parentRows(cdp)).kept, 8_000, "No session kept");
  return frame;
}

/**
 * A hosted room's composer, with a mouse, has default focus at its first choice, though the room has seen no input: the
 * hallway's Start is pressed in the parent page (#6793).
 */
export async function hostedDefaultFocusScenario() {
  await withPointers(POINTERS.mouse, (cdp) =>
    withHostedServer(async (parent) => {
      await setViewport(cdp, 1280, 800);
      await navigate(cdp, `${parent}/?package=kept-session`);
      const frame = await enter(cdp, "start");
      await waitInFrame(cdp, frame, `!!${choice("One point")}`);
      await delay(300);
      const focused = await inFrame(
        cdp,
        frame,
        "document.activeElement?.matches('[data-composer-input]') ?? false",
      );
      console.log(`hosted default focus: ${JSON.stringify({ focused })}`);
      assertEqual(focused, true, "The hosted room's composer had no default focus with a mouse");
    }),
  );
}

/**
 * The hallway of the tab of `cdp` offers Continue of `kept-session`, which goes on at the kept choice of visit 1: the
 * committed selection.
 */
export async function continuesKept(cdp, failure) {
  const frame = await enter(cdp, "continue", failure);
  await waitInFrame(
    cdp,
    frame,
    `!!${choice("One point")} && document.body.textContent.includes('This is visit 1.') && !document.body.textContent.includes('visit 2')`,
    `${failure}: Continue is not at the kept choice of visit 1`,
  );
}

/**
 * The playing tab's Playroom lost while a second tab shows it: the first shows the Tease closed there with Try again, and
 * the second, the Tease free once the first's writes settled, shows the hallway, whose Continue goes on from the
 * committed selection with one frame.
 */
export async function hostedFrameLossScenario(cdp, debugPort) {
  await withHostedServer(async (parent) => {
    const url = `${parent}/?package=kept-session`;
    const a = await secondTab(debugPort, url);
    let b = null;
    try {
      await startKept(a.cdp);
      b = await secondTab(debugPort, url);
      await waitFor(b.cdp, card("elsewhere"), 8_000, "B does not show A");
      await evaluate(a.cdp, "document.querySelector('iframe').src = 'about:blank'");
      await waitFor(a.cdp, card("closed"), 10_000, "A does not show the Tease closed there");
      await continuesKept(b.cdp, "B after A's Playroom was lost");
      assertEqual(await frames(b.cdp), 1, "B frames the Playroom once");
      assertEqual(await frames(a.cdp), 0, "A frames nothing");
      await evaluate(a.cdp, "document.querySelector('.tab-message-action button').click()");
      await waitFor(a.cdp, card("elsewhere"), 8_000, "A's Try again does not show B");
    } finally {
      await b?.close();
      await a.close();
    }
  });
}

/**
 * In the tab of `cdp`, the first Playroom document gets an image that does not arrive until `release()`, so that its
 * welcome comes before its own `load`.
 */
async function stallFirstLoad(cdp) {
  let held = null;
  let first = true;
  cdp.on(
    "Fetch.requestPaused",
    async ({ requestId, request, responseStatusCode, responseHeaders }) => {
      if (request.url.includes("/smoke-stalled-image")) return void (held = requestId);
      if (
        first &&
        responseStatusCode !== undefined &&
        new URL(request.url).pathname === "/player/"
      ) {
        first = false;
        const { result } = await cdp.call("Fetch.getResponseBody", { requestId });
        const html = Buffer.from(result.body, result.base64Encoded ? "base64" : "utf8").toString();
        const body = html.replace(
          "</body>",
          '<img hidden alt="" src="/smoke-stalled-image"></body>',
        );
        return cdp.call("Fetch.fulfillRequest", {
          requestId,
          responseCode: responseStatusCode,
          responseHeaders,
          body: Buffer.from(body).toString("base64"),
        });
      }
      // A request whose document went meanwhile has nothing to continue.
      return cdp.call("Fetch.continueRequest", { requestId }).catch(() => {});
    },
  );
  await cdp.call("Fetch.enable", {
    patterns: [
      { urlPattern: "*/player/*", resourceType: "Document", requestStage: "Response" },
      { urlPattern: "*/smoke-stalled-image*", requestStage: "Request" },
    ],
  });
  return {
    stalled: () => held !== null,
    // The image's request goes with its document: once that was replaced, there is nothing to fail.
    release: () =>
      held === null
        ? null
        : cdp
            .call("Fetch.failRequest", { requestId: held, errorReason: "Aborted" })
            .catch(() => {}),
  };
}

/**
 * The playing frame reloaded, after its document's own `load` and before it (its welcome first): the document that was
 * welcomed is the tab's, so either way the tab shows the Tease closed there with Try again, and frees it; a second tab
 * then continues the kept session.
 */
export async function hostedFrameReloadScenario(cdp, debugPort) {
  for (const early of [false, true]) {
    await withHostedServer(async (parent) => {
      const url = `${parent}/?package=kept-session`;
      let stall = null;
      const a = await secondTab(debugPort, url, async (tab) => {
        if (early) stall = await stallFirstLoad(tab);
      });
      let b = null;
      try {
        const frame = await startKept(a.cdp);
        const loaded = await inFrame(a.cdp, frame, "document.readyState === 'complete'");
        if (early) {
          assertEqual(stall.stalled() && !loaded, true, "A's first document has not loaded");
        } else
          await waitInFrame(a.cdp, frame, "document.readyState === 'complete'", "A did not load");
        await inFrame(a.cdp, frame, "setTimeout(() => location.reload(), 0)");
        await waitFor(
          a.cdp,
          card("closed"),
          15_000,
          `A does not show the Tease closed there (early: ${early})`,
        );
        assertEqual(await frames(a.cdp), 0, "A frames nothing");
        b = await secondTab(debugPort, url);
        await continuesKept(b.cdp, `B after A's frame reloaded (early: ${early})`);
        assertEqual(await frames(b.cdp), 1, "B frames the Playroom once");
        await evaluate(a.cdp, "document.querySelector('.tab-message-action button').click()");
        await waitFor(a.cdp, card("elsewhere"), 8_000, "A's Try again does not show B");
      } finally {
        await stall?.release();
        await b?.close();
        await a.close();
      }
    });
  }
}

/**
 * A chosen dark mode stays when the Playroom's page loads anew (#5896): the direct page's after a reload, and a hosted
 * Playroom's in the frame the parent mounts next, as after an import, here at Continue after the parent's reload. A
 * player who never chose sees the light default. The development preview, which binds the theme, keeps High contrast too.
 */
export async function themeModeKeptScenario(cdp, origin) {
  const mode = "document.documentElement.dataset.playerTheme";
  const control = "[data-theme-mode-control]";
  const contrast = `document.querySelector('[data-player-setting="contrast"]')`;
  await setViewport(cdp, 1440, 900);
  // A reload's new document, not the old one still answering.
  const reload = async () => {
    await evaluate(cdp, "window.__beforeReload = true");
    await cdp.call("Page.reload");
    await waitFor(
      cdp,
      `!window.__beforeReload && !!document.querySelector('${control}')`,
      15_000,
      "No mode control after the reload",
    );
  };
  try {
    await navigate(cdp, `${origin}/player/?package=page-timed`);
    await evaluate(cdp, `localStorage.removeItem("player-theme-mode")`);
    await reload();
    assertEqual(await value(cdp, mode), "light", "A player who never chose");
    await physicalClick(cdp, control);
    await waitFor(cdp, `${mode} === 'dark'`, 4_000, "The control did not switch to dark");
    await reload();
    assertEqual(await value(cdp, mode), "dark", "The direct page after a reload");
    await evaluate(cdp, `localStorage.setItem("player-contrast", "high")`);
    await navigate(cdp, `${origin}/player/?dev&package=page-timed`);
    await waitFor(cdp, `!!document.querySelector('${control}')`, 15_000, "No preview mode control");
    assertEqual(await value(cdp, mode), "dark", "The development preview's mode");
    await physicalClick(cdp, "[data-settings-trigger]");
    await waitFor(cdp, `!!${contrast}`, 8_000, "No contrast setting in the preview");
    assertEqual(
      await value(cdp, `${contrast}.value`),
      "high",
      "The development preview's contrast",
    );
  } finally {
    await evaluate(
      cdp,
      `localStorage.removeItem("player-theme-mode"); localStorage.removeItem("player-contrast");`,
    );
  }
  await withHostedServer(async (parent) => {
    await navigate(cdp, `${parent}/?package=kept-session`);
    let frame = await startKept(cdp);
    assertEqual(await inFrame(cdp, frame, mode), "light", "A hosted player who never chose");
    await inFrame(cdp, frame, `document.querySelector('${control}').click()`);
    await waitInFrame(cdp, frame, `${mode} === 'dark'`, "The hosted control did not switch");
    await cdp.call("Page.reload");
    frame = await enter(cdp, "continue");
    assertEqual(await inFrame(cdp, frame, mode), "dark", "The hosted Playroom's next frame");
  });
}

/**
 * A kept session with a stored event the room does not read (#6047): the hallway offers it by its save and last event,
 * having asked the host for the manifest and nothing else; at Continue the room refuses it, and the hallway shows Start
 * with why. The saved data stays, and the session a new Start keeps continues.
 */
export async function hostedRefusedSessionScenario(cdp) {
  await withHostedServer(async (parent) => {
    await setViewport(cdp, 1440, 900);
    await navigate(cdp, `${parent}/?package=kept-session`);
    await startKept(cdp);
    await cdp.call("Page.reload");
    await waitFor(cdp, `!!document.querySelector('${HALLWAY("continue")}')`, 15_000, "No Continue");
    await evaluate(
      cdp,
      `return new Promise((resolve) => {
        const opening = indexedDB.open('teasescript-player-data');
        opening.onsuccess = () => {
          const events = opening.result.transaction(['events'], 'readwrite').objectStore('events');
          events.put('{"kind":"none","sequence":1}', ['local', 'development-package:kept-session', 'normal', 0]);
          events.transaction.oncomplete = () => { opening.result.close(); resolve(); };
        };
      })`,
    );
    const outdated = `document.querySelector('.hallway:not([hidden])')?.textContent ?? ''`;
    await cdp.call("Page.reload");
    await waitFor(cdp, `!!document.querySelector('${HALLWAY("continue")}')`, 15_000, "No Continue");
    assertEqual(
      await evaluate(
        cdp,
        `return performance.getEntriesByType('resource').map(({ name }) => new URL(name).pathname).filter((path) => path.startsWith('/dev-package/')).join()`,
      ),
      "/dev-package/kept-session/manifest.json",
      "The parent page asked the host for more than the manifest",
    );
    await physicalClick(cdp, HALLWAY("continue"));
    await waitFor(
      cdp,
      `!!document.querySelector('${HALLWAY("start")}') && !!document.querySelector('[data-hallway-saved="clear"]') && !document.querySelector('iframe') && ["Your session can't continue", "You'll need to start again. Your saved data won't be lost.", "This Playroom can't read this session (malformed)."].every((text) => (${outdated}).includes(text))`,
      15_000,
      "A session the room refused did not return to the hallway's Start",
    );
    const { kept, visits } = await parentRows(cdp);
    assertEqual(
      JSON.stringify([kept, visits]),
      JSON.stringify([true, '{"v":1,"value":1}']),
      "What the parent keeps after the refused Continue",
    );
    const frame = await enter(cdp, "start");
    await waitInFrame(cdp, frame, `document.body.textContent.includes('This is visit 2.')`);
    await waitUntil(
      cdp,
      async () => (await parentRows(cdp)).visits === '{"v":1,"value":2}',
      8_000,
      "The new session was not kept",
    );
    await cdp.call("Page.reload");
    const again = await enter(cdp, "continue");
    await waitInFrame(cdp, again, `document.body.textContent.includes('This is visit 2.')`);
  });
}

/**
 * Reads the host does not answer (#6547): on the parent's load an unanswered manifest ends at the limit, with why; at
 * Start a build the host closes, as the limit does in the frame's Worker, gives Try again before the parent's own wait
 * for the room ends. An answer that began and is still worked on (#9606) meets no limit: the hallway waits.
 */
export async function hostedUnansweredReadsScenario(cdp) {
  const clock = await addInitScript(cdp, ANSWER_WAITS);
  try {
    // (a screen reader hears it too, where it last heard that the Tease opens)
    const shown = `document.querySelector('.hallway')?.textContent.includes("This Tease can't be opened") === true && document.querySelector('.hallway')?.textContent.includes('no answer within 10 seconds') === true && document.querySelector('.tab-status').textContent.startsWith("This Tease can't be opened.")`;
    await withHostedServer(async (parent, holds) => {
      holds.hold("/manifest.json");
      await cdp.call("Page.navigate", { url: `${parent}/?package=kept-session` });
      for (let tries = 0; !holds.requested("/manifest.json"); tries++) {
        if (tries === 100) throw new Error("The manifest was not requested");
        await delay(100);
      }
      await waitFor(
        cdp,
        "window.__answerWaitsPending() === 1",
        15_000,
        "Reads other than the manifest unanswered",
      );
      assertEqual(await value(cdp, "window.__answerWaitsEnd()"), 1, "Limits on the manifest");
      await waitFor(cdp, shown, 15_000, "The hallway did not go on after the manifest's limit");
    });
    await withHostedServer(async (parent, holds) => {
      holds.holdEnd("/manifest.json");
      await cdp.call("Page.navigate", { url: `${parent}/?package=kept-session` });
      await waitFor(
        cdp,
        `document.querySelector('.hallway[data-waiting]') !== null && document.querySelector('.tab-status').textContent === 'Opening this Tease…'`,
        15_000,
        "The hallway did not say that it waits",
      );
      await waitUntil(
        cdp,
        async () => holds.requested("/manifest.json"),
        15_000,
        "The host did not come to the manifest's end",
      );
      await waitFor(
        cdp,
        "window.__answerWaitsPending() === 0",
        15_000,
        "A limit on an answer that began",
      );
      holds.release("/manifest.json");
      await waitFor(cdp, `!!document.querySelector('${HALLWAY("start")}')`, 15_000, "No Start");
    });
  } finally {
    await removeInitScript(cdp, clock);
  }
  await withHostedServer(async (parent, holds) => {
    await navigate(cdp, `${parent}/?package=kept-session`);
    await waitFor(cdp, `!!document.querySelector('${HALLWAY("start")}')`, 15_000, "No Start");
    holds.close(".table.json");
    await physicalClick(cdp, HALLWAY("start"));
    await waitFor(
      cdp,
      `${card("failed")} && document.body.textContent.includes("This Tease couldn't open here") && document.querySelector('.tab-message-action button:not([aria-disabled])')?.textContent.trim() === 'Try again'`,
      15_000,
      "A closed build at the hallway's Start did not say the Tease couldn't open",
    );
  });
}

/**
 * The room's open sidebar (#6822): each tool with its name, and one bottom row of the gear alone, named Settings, and
 * Exit. Its width handle stops at the widest menu that still docks, here at 1024 px wide 1024 − 480 − 224 − 1 = 319 px;
 * a larger browser font, without a resize, still turns the dock into the drawer where it no longer fits. The room is
 * left at 1440 × 900 with the default font and the menu at 16 rem.
 */
async function sidebarCase(cdp, frame) {
  assertEqual(
    await inFrame(
      cdp,
      frame,
      `(() => {
        const seen = (element) => {
          const box = element?.getBoundingClientRect();
          return !!box && box.width > 0 && box.height > 0 && element.checkVisibility({ opacityProperty: true, visibilityProperty: true });
        };
        const named = (button) => {
          const label = button?.querySelector('[data-launcher-label]');
          return seen(button?.querySelector('svg')) && seen(label) && label.textContent === button.getAttribute('aria-label');
        };
        const tools = [...document.querySelectorAll('[data-tools-focus^="launcher:"]')].filter(named);
        const gear = document.querySelector('[data-settings-trigger]');
        const exit = document.querySelector('[data-room-exit]');
        const row = Math.abs(gear.getBoundingClientRect().top - exit.getBoundingClientRect().top) <= 2;
        return [tools.map((button) => button.getAttribute('aria-label')).join(','), seen(gear.querySelector('svg')), gear.getAttribute('aria-label'), gear.innerText.trim(), named(exit), exit.innerText.trim(), row].join('|');
      })()`,
    ),
    "A/B tests|true|Settings||true|Exit|true",
    "The open sidebar did not name its tools, or its bottom row is not the gear beside Exit",
  );
  await inFrame(
    cdp,
    frame,
    `document.querySelector('[data-tools-focus="launcher:A/B tests"]').focus()`,
  );
  await key(cdp, "b", { modifiers: 2 });
  await waitInFrame(
    cdp,
    frame,
    `document.activeElement?.getAttribute('aria-label') === 'Show sidebar'`,
    "Ctrl+B on a tool did not leave the focus on Show sidebar",
  );
  await key(cdp, "b", { modifiers: 2 });
  await waitInFrame(
    cdp,
    frame,
    `document.querySelector('.player-sidebar')?.getAttribute('data-sidebar-visible') === 'true'`,
    "Ctrl+B did not open the sidebar again",
  );
  const shape = `(() => {
    const menu = document.querySelector('[data-launcher]');
    return [Math.round(menu.getBoundingClientRect().width), document.querySelector('.player-sidebar').getAttribute('data-player-horizontal'), document.querySelector('.menu-resize-edge')?.getAttribute('aria-valuemax') ?? 'none'].join('|');
  })()`;
  await setViewport(cdp, 1024, 700);
  await inFrame(cdp, frame, `document.querySelector('.menu-resize-edge').focus()`);
  await key(cdp, "End");
  await waitInFrame(
    cdp,
    frame,
    `${shape} === '319|comfortable|319'`,
    "At 1024 px the width handle did not stop at the widest menu that still docks",
  );
  await key(cdp, "Home");
  await setViewport(cdp, 970, 700);
  await waitInFrame(
    cdp,
    frame,
    `${shape} === '208|comfortable|265'`,
    "At 970 px the narrowest menu did not dock",
  );
  await cdp.call("Page.setFontSizes", { fontSizes: { standard: 20 } });
  await waitInFrame(
    cdp,
    frame,
    `document.querySelector('.player-sidebar').getAttribute('data-player-horizontal') === 'constrained'`,
    "A larger browser font left the dock where it no longer fits",
  );
  await cdp.call("Page.setFontSizes", { fontSizes: { standard: 16 } });
  await setViewport(cdp, 1440, 900);
  await waitInFrame(
    cdp,
    frame,
    `${shape} === '208|comfortable|384'`,
    "At 1440 px the dock did not return",
  );
  await inFrame(cdp, frame, `document.querySelector('.menu-resize-edge').focus()`);
  for (let step = 0; step < 3; step++) await key(cdp, "ArrowRight");
  await waitInFrame(
    cdp,
    frame,
    `${shape} === '256|comfortable|384'`,
    "The menu did not return to 16 rem",
  );
  await inFrame(cdp, frame, `document.activeElement?.blur()`);
}
