// The states `pictures.mjs` pictures, as journeys: each journey runs in a fresh browser context, reaches its states
// through the page's own controls and pictures them in the order `states` lists. The Teases they play are the test
// packages named in `PACKAGES` and the sources in `FIXTURES`. A journey with `fixedTime` plays with its pages' `Date`
// standing at that moment. See `pictures.mjs` for the contract.

import { CONVERSATION_ENTRANCE_MS } from "../../player/presentation/conversation-entrance.ts";

/** The sizes pictured by default, and those of the approved set: a phone's and a desktop's. */
export const SIZES = ["360x667", "1280x600"];

/** Test packages (tests/fixtures/packages) the journeys open. */
export const PACKAGES = [
  "kept-session",
  "broken",
  "unreadable-file",
  "composer-area",
  "import-text",
  "public-keys",
];

/** Teases of their own, written as `<name>/main.tease` beside the test packages. */
export const FIXTURES = {
  "saver-b": '---\ntitle: "Second Tease"\n---\nsave 2 as "b.visits"\nsay "Saved.", instant\nexit\n',
  stops:
    '---\ntitle: "Stops"\n---\nlet t = askText "A date?"\nlet d = toDate(t)\nsay "${d}"\nexit\n',
  draws:
    '---\ntitle: "Draws"\n---\nsave 1 as "draws.visits"\nlet go = askChoice "Draw", "Stop"\nlet die = randomInteger(1..=6)\nsay "integer ${die}"\nlet again = askChoice "Typed", "Stop"\nlet n = randomInteger(1..=1000)\nsay "integer ${n}"\nlet last = askChoice "Shuffle", "Stop"\nlet items = [1, 2, 3]\nitems.shuffle()\nsay "shuffled"\nexit\n',
  outdated: '---\ntitle: "Outdated"\n---\nlet n = askChoice 1: "One", 2: "Two"\nexit\n',
  // A creator's words, a draw's bounds, outcomes and shuffle items longer than a phone's dialog is wide at a larger text
  // size, in states of their own, so that the approved states keep their content (#7268).
  "long-words":
    '---\ntitle: "Long words"\n---\nshowPopup(message: "Read https://example.com/teases/the-long-walk/notes-for-the-reader.html first.", buttonText: "Nutzungsbedingungen akzeptieren")\nexit\n',
  "long-draws":
    '---\ntitle: "Long draws"\n---\nsave 1 as "long.visits"\nlet go = askChoice "Draw", "Stop"\nlet n = randomPert(1, 1000000000000000000, 2000000000000000000)\nsay "integer ${n}"\nlet last = askChoice "Shuffle", "Stop"\nlet items = ["Wednesday", "Winter", "Water", "Nutzungsbedingungen"]\nitems.shuffle()\nsay "shuffled"\nexit\n',
  "long-outcomes":
    '---\ntitle: "Long outcomes"\n---\nsave 1 as "outcomes.visits"\nlet go = askChoice "Draw", "Stop"\nlet pick = ["Donaudampfschifffahrtsgesellschaftskapitän", "Three"].random\nsay "${pick}"\nexit\n',
};

/** States the Playroom has that no journey reaches, each with why: listed as not shown. */
export const UNREACHABLE = {
  "debug-export": "the shipped Playroom does not offer the debug export (`debugExportOffered`)",
  "error-loss-continue":
    "the Playroom restarts a session's first loss by itself, so the loss form with Continue and no restart before it is not reached",
};

const settle = (ms) => new Promise((done) => setTimeout(done, ms));
const OFFERED = ".hallway:not([hidden]) [data-hallway-entry]:not([aria-disabled])";
// The Playroom's own entries and Saved data: a hallway that also offers the Debug room shows its own beside them.
const entry = (name) =>
  `.hallway:not([hidden]) [data-hallway-entry="${name}"][data-hallway-room="normal"]:not([aria-disabled])`;
const saved = (action) =>
  `.hallway:not([hidden]) [data-hallway-saved="${action}"][data-hallway-room="normal"]`;
const choice = (frame, label) => frame.getByRole("button", { name: label, exact: true });
/** Presses the choice `label` once the controls have come in: the Playroom takes no press that began earlier (#7702). */
async function press(frame, label) {
  const button = choice(frame, label);
  await button.waitFor();
  await settle(CONVERSATION_ENTRANCE_MS);
  await button.click();
}
const savedData = (page) =>
  page.locator('.hallway:not([hidden]) .hallway-saved[data-hallway-room="normal"] > summary');
const field = (frame) =>
  frame.locator('textarea, input[inputmode], input[type="number"], input[type="text"]').first();

/** The room's frame once one of `room` (`normal` or `debug`) is ready. */
async function readyFrame(page, room = "normal") {
  await page.waitForFunction((debug) => {
    const frame = globalThis.document.querySelector('iframe[data-room="ready"]');
    return frame !== null && frame.src.includes("room=debug") === debug;
  }, room === "debug");
  return (await page.waitForSelector('iframe[data-room="ready"]')).contentFrame();
}
/** Presses the hallway's `name` entry (start or continue); the room's frame. */
async function enter(page, name) {
  await page.locator(entry(name)).click();
  return readyFrame(page);
}
async function hallwayShown(page) {
  await page.waitForSelector(OFFERED);
  await page.waitForFunction(() => globalThis.document.querySelectorAll("iframe").length === 0);
}
/** Escape until neither Settings nor a phone's sidebar sheet covers `frame`'s room. */
async function uncover(page, frame) {
  for (let tries = 0; tries < 3; tries += 1) {
    const covered = await frame
      .locator('[data-player-settings], [data-slot="sheet-content"]')
      .first()
      .isVisible()
      .catch(() => false);
    if (!covered) return;
    await page.keyboard.press("Escape");
    await settle(400);
  }
}
async function showMenu(frame) {
  if (await frame.locator("[data-settings-trigger]").isVisible()) return;
  await frame.locator('[data-player-top-bar] [aria-label="Show sidebar"]').click();
  await settle(400);
  const menu = frame.locator('[data-tools-focus="show-menu"]');
  if (await menu.isVisible()) await menu.click();
}
async function openSettings(frame) {
  if (!(await frame.locator("[data-player-settings]").isVisible())) {
    await showMenu(frame);
    await frame.locator("[data-settings-trigger]").click();
  }
  await frame.locator("[data-player-settings]").waitFor();
}
async function openDebugPanel(frame) {
  if (await frame.locator("[data-debug-panel]").isVisible()) return;
  await showMenu(frame);
  await frame.locator('[data-tools-focus="launcher:Debug"]').click();
  await frame.locator("[data-debug-panel]").waitFor();
}
/**
 * Turns Debug on in Settings, Settings then closed; the frame of the room that then plays, the same or, where the page
 * opens Debug in a room of its own, that room.
 */
async function debugOn(page, frame) {
  await openSettings(frame);
  await frame.locator('[data-player-setting="debug-menu"]').click();
  await settle(1500);
  const room = await (await page.waitForSelector('iframe[data-room="ready"]')).contentFrame();
  await uncover(page, room);
  return room;
}
/** The export dialog's text for `kind`: `saved`, every Tease chosen, or `session`. */
async function exportText(page, kind) {
  const dialog = page.locator("[data-saved-data-export]");
  await dialog.waitFor();
  if (kind === "session") await dialog.locator("[data-export-kind-session]").check();
  else if (await dialog.locator("[data-export-all]").isVisible())
    await dialog.locator("[data-export-all]").click();
  await dialog.locator('[data-export-tab="text"]').click();
  await page.waitForFunction(
    () =>
      (
        globalThis.document.querySelector("[data-saved-data-export] [data-export-text]")?.value ??
        ""
      ).length > 20,
  );
  return dialog.locator("[data-export-text]").inputValue();
}
/** The dialogs and panels shown in `page` and its frames. */
async function shownLayers(page) {
  const counts = await Promise.all(
    page
      .frames()
      .map((frame) =>
        frame
          .evaluate(
            () =>
              [
                ...globalThis.document.querySelectorAll(
                  '[role="dialog"], [role="alertdialog"], [data-player-notification-panel]',
                ),
              ].filter((element) => element.checkVisibility()).length,
          )
          .catch(() => 0),
      ),
  );
  return counts.reduce((sum, count) => sum + count, 0);
}
/**
 * Presses Escape and waits until one dialog or panel fewer shows: a fixed pause once left the notification panel open
 * behind a slow close, and a later state was pictured with it (#7503).
 */
async function closeDialog(page) {
  const before = await shownLayers(page);
  await page.keyboard.press("Escape");
  for (let waited = 0; (await shownLayers(page)) >= before; waited += 100) {
    if (waited >= 5000)
      throw new Error(`Escape closed none of the ${before} dialogs and panels shown`);
    await settle(100);
  }
  await settle(400);
}
// What Review import shows for each outcome a journey expects.
const REVIEWED = {
  saved: "[data-import-review-step]",
  session: "[data-import-session-review]",
  refused: "[data-import-problem]",
};
/** Reviews `text` in the open Import dialog and waits for the `outcome` it expects: `saved`, `session` or `refused`. */
async function importReview(page, text, outcome) {
  const dialog = page.locator('[role="dialog"]').filter({ has: page.locator("[data-import-tab]") });
  await dialog.waitFor();
  await dialog.locator('[data-import-tab="text"]').click();
  await dialog.locator("[data-import-text]").fill(text);
  await dialog.locator("[data-import-review]").click();
  await page.locator(REVIEWED[outcome]).waitFor();
}
/** Ends the engine's Worker in `frame`, as a lost engine. */
const lose = (frame) =>
  frame.evaluate(() =>
    globalThis.__workers
      .at(-1)
      .dispatchEvent(new globalThis.ErrorEvent("error", { message: "lost by pictures" })),
  );
/** The `draws` Tease in Debug with each draw's outcome asked: Debug on, its panel's Choose outcomes; the room's frame. */
async function askedDraws(page) {
  let frame = await enter(page, "start");
  await choice(frame, "Draw").waitFor();
  frame = await debugOn(page, frame);
  await choice(frame, "Draw").waitFor();
  await openDebugPanel(frame);
  await frame.locator("[data-debug-random-active]").click();
  await uncover(page, frame);
  return frame;
}

/**
 * Each journey: `name`, the `states` it pictures in order, and `run({ open, shot, rewrite })`: `open.hosted(tease)` and
 * `open.plain(tease)` give a page on the parent host or the Playroom alone, `shot(page, state, frame?)` pictures the next
 * state, `rewrite(tease, source)` replaces a fixture's main.tease (`null`: back to `FIXTURES`).
 */
export const JOURNEYS = [
  {
    name: "hallway",
    states: ["hallway-start", "hallway-cannot-start", "hallway-unreadable", "hallway-missing"],
    async run({ open, shot }) {
      const page = await open.hosted("kept-session");
      await hallwayShown(page);
      await shot(page, "hallway-start");
      for (const [tease, state] of [
        ["broken", "hallway-cannot-start"],
        ["unreadable-file", "hallway-unreadable"],
        ["no-such-tease", "hallway-missing"],
      ]) {
        await open.hosted(tease, page);
        await page.waitForSelector(".hallway-notice, .tab-message:not([hidden])", {
          timeout: 30_000,
        });
        await shot(page, state);
      }
    },
  },
  {
    name: "kept",
    states: [
      "room-playing",
      "settings-saved-data",
      "export-file",
      "export-session-text",
      "hallway-continue",
      "hallway-saved-data",
      "export-saved-text",
      "import-choose",
      "import-several-review",
      "import-session-review",
      "restart-question",
      "the-end",
      "hallway-clear-question",
    ],
    async run({ open, shot }) {
      // A second Tease with saved data, for the several-Teases forms.
      const page = await open.hosted("saver-b");
      let frame = await enter(page, "start");
      // Left by Exit, whose hallway waits for the keep that stores the value with the end.
      await frame.locator("[data-session-end-close]").click();
      await hallwayShown(page);
      await open.hosted("kept-session", page);
      await hallwayShown(page);
      frame = await enter(page, "start");
      await choice(frame, "One point").waitFor();
      await shot(page, "room-playing", frame);
      await openSettings(frame);
      await frame.locator('[data-player-setting="saved-data"]').scrollIntoViewIfNeeded();
      await shot(page, "settings-saved-data", frame);
      await frame.locator("[data-export-saved-data]").click();
      await page.locator("[data-saved-data-export]").waitFor();
      await shot(page, "export-file");
      const sessionText = await exportText(page, "session");
      await shot(page, "export-session-text");
      await closeDialog(page);
      await page.goBack();
      await hallwayShown(page);
      await page.locator(entry("continue")).waitFor();
      await shot(page, "hallway-continue");
      await savedData(page).click();
      await shot(page, "hallway-saved-data");
      await page.locator(saved("export")).click();
      const savedText = await exportText(page, "saved");
      await shot(page, "export-saved-text");
      await closeDialog(page);
      await page.locator(`${saved("import")}:not([aria-disabled])`).click();
      await shot(page, "import-choose");
      await importReview(page, savedText, "saved");
      await shot(page, "import-several-review");
      await closeDialog(page);
      await page.locator(`${saved("import")}:not([aria-disabled])`).click();
      await importReview(page, sessionText, "session");
      await shot(page, "import-session-review");
      await closeDialog(page);
      await page.locator(entry("restart")).click();
      await page.locator('[role="dialog"]').waitFor();
      await shot(page, "restart-question");
      await closeDialog(page);
      frame = await enter(page, "continue");
      await press(frame, "One point");
      await frame.locator("[data-session-end-dialog]").waitFor();
      await shot(page, "the-end", frame);
      await frame.locator("[data-session-end-close]").click();
      await hallwayShown(page);
      if (!(await page.locator(saved("clear")).isVisible())) await savedData(page).click();
      await page.locator(`${saved("clear")}:not([aria-disabled])`).click();
      await page.locator('[role="dialog"]').waitFor();
      await shot(page, "hallway-clear-question");
    },
  },
  {
    name: "import-one",
    states: ["import-one-review", "import-done"],
    async run({ open, shot }) {
      const page = await open.hosted("kept-session");
      const frame = await enter(page, "start");
      await choice(frame, "One point").waitFor();
      await page.goBack();
      await hallwayShown(page);
      await savedData(page).click();
      await page.locator(saved("export")).click();
      const text = await exportText(page, "saved");
      await closeDialog(page);
      await page.locator(`${saved("import")}:not([aria-disabled])`).click();
      await importReview(page, text, "saved");
      await shot(page, "import-one-review");
      await page.locator("[data-import-confirm]").click();
      await page.waitForSelector("[data-import-done]");
      await shot(page, "import-done");
    },
  },
  {
    name: "start-saved",
    states: ["hallway-start-saved-data", "import-text-refused"],
    async run({ open, shot }) {
      // A session played to its end: the hallway's Start, Saved data open; Import refusing a text that is no export.
      const page = await open.hosted("kept-session");
      const frame = await enter(page, "start");
      await press(frame, "One point");
      await frame.locator("[data-session-end-dialog]").waitFor();
      await frame.locator("[data-session-end-close]").click();
      await hallwayShown(page);
      await savedData(page).click();
      await page.locator(saved("clear")).waitFor();
      await shot(page, "hallway-start-saved-data");
      await page.locator(`${saved("import")}:not([aria-disabled])`).click();
      await importReview(page, "not an export", "refused");
      await shot(page, "import-text-refused");
    },
  },
  {
    name: "stops",
    states: ["error-script", "after-first-loss", "notifications", "restart-details", "error-loss"],
    async run({ open, shot }) {
      let page = await open.hosted("stops");
      let frame = await enter(page, "start");
      await field(frame).fill("5");
      await field(frame).press("Enter");
      await frame.locator("[data-session-error-dialog]").waitFor();
      await shot(page, "error-script", frame);
      // A lost engine: the restart's notice and its Details, then a loss again: the stop dialog's loss form.
      page = await open.hosted("kept-session", page);
      frame = await enter(page, "start");
      await choice(frame, "One point").waitFor();
      await lose(frame);
      await settle(2500);
      // (the restart the loss starts has ended once the choice shows again)
      await choice(frame, "One point").waitFor();
      await shot(page, "after-first-loss", frame);
      await frame.locator("[data-notification-bell]").click();
      await frame.locator("[data-player-notification-panel]").waitFor();
      await shot(page, "notifications", frame);
      await frame.locator("[data-notice-action]").first().click();
      await frame.locator('[data-slot="dialog-content"]').waitFor();
      await shot(page, "restart-details", frame);
      await closeDialog(page);
      await closeDialog(page);
      await choice(frame, "One point").waitFor();
      await lose(frame);
      await frame.locator("[data-session-error-dialog]").waitFor({ timeout: 8000 });
      await shot(page, "error-loss", frame);
    },
  },
  {
    name: "wait",
    states: ["wait"],
    async run({ open, shot }) {
      const page = await open.hosted("kept-session");
      const frame = await enter(page, "start");
      await choice(frame, "One point").waitFor();
      // The engine's requests held: it does not answer.
      await frame.evaluate(() => {
        globalThis.__hold = true;
      });
      await press(frame, "One point");
      await frame.locator("[data-session-wait-keep]").waitFor({ timeout: 15_000 });
      await shot(page, "wait", frame);
    },
  },
  ...[
    ["Popup", "tease-popup"],
    ["Export", "tease-export-text"],
    ["Lock dialog", "tease-lock"],
  ].map(([label, state]) => ({
    name: state,
    states: [state],
    // The lock dialog proposes a moment from now: its pages' clock stands still, so that two pictures agree (#7503).
    ...(state === "tease-lock" ? { fixedTime: new Date("2026-01-05T09:30:00Z") } : {}),
    async run({ open, shot }) {
      const page = await open.hosted("composer-area");
      const frame = await enter(page, "start");
      await press(frame, label);
      await frame.locator('[role="dialog"]').waitFor();
      await shot(page, state, frame);
    },
  })),
  {
    name: "tease-import-text",
    states: ["tease-import-text"],
    async run({ open, shot }) {
      const page = await open.hosted("import-text");
      const frame = await enter(page, "start");
      await frame
        .getByRole("dialog")
        .filter({ has: frame.getByRole("button", { name: "Load file" }) })
        .waitFor();
      await shot(page, "tease-import-text", frame);
    },
  },
  {
    name: "tease-unlock",
    states: ["tease-unlock"],
    async run({ open, shot }) {
      // A lock for a public key, then its unlock: the request to send with Copy and Download, and the key's field.
      const page = await open.hosted("public-keys");
      const frame = await enter(page, "start");
      await frame
        .locator("[data-lock-public-keys]")
        .fill("age1szy34zwzdlhaxywum5gj5pvjp9z5auwqjl9m3kmv3gmz7t5tg9uqx4gu67");
      await frame.locator("[data-lock-submit]").click();
      await frame.locator("[data-unlock-age-copy]").waitFor();
      await shot(page, "tease-unlock", frame);
    },
  },
  {
    name: "plain",
    states: [
      "start-page",
      "start-page-cannot-start",
      "start-page-missing",
      "settings-plain",
      "settings-clear-question",
      "start-page-continue",
      "plain-the-end",
      "error-script-debug",
      "error-loss-after-restart",
    ],
    async run({ open, shot }) {
      const page = await open.plain("kept-session");
      await page.locator("[data-session-start]").waitFor();
      await shot(page, "start-page");
      await open.plain("broken", page);
      await page.locator("[data-problem-summary]").waitFor();
      await shot(page, "start-page-cannot-start");
      await open.plain("no-such-tease", page);
      await page.locator("[data-problem-summary]").waitFor();
      await shot(page, "start-page-missing");
      await open.plain("kept-session", page);
      await page.locator("[data-session-start]").waitFor();
      await openSettings(page.mainFrame());
      await page.locator('[data-player-setting="saved-data"]').scrollIntoViewIfNeeded();
      await shot(page, "settings-plain");
      await page
        .locator('[data-player-setting="saved-data"] button', { hasText: "Clear" })
        .last()
        .click();
      await page.locator("[data-clear-saved-data-confirm]").waitFor();
      await page.locator("[data-clear-saved-data-confirm]").scrollIntoViewIfNeeded();
      await shot(page, "settings-clear-question");
      await closeDialog(page);
      await uncover(page, page.mainFrame());
      await page.locator("[data-session-start]").click();
      await choice(page, "One point").waitFor();
      await settle(3000);
      await page.reload({ waitUntil: "domcontentloaded" });
      await page.locator("[data-session-start]", { hasText: "Continue" }).waitFor();
      await shot(page, "start-page-continue");
      await page.locator("[data-session-start]").click();
      await press(page, "One point");
      await page.locator("[data-session-end-dialog]").waitFor();
      await shot(page, "plain-the-end");
      // A script stop with Debug on offer.
      await open.plain("stops", page);
      await page.locator("[data-session-start]").waitFor();
      await openSettings(page.mainFrame());
      await page.locator('[data-player-setting="debug-menu"]').click();
      await uncover(page, page.mainFrame());
      await page.locator("[data-session-start]").click();
      await field(page).fill("5");
      await field(page).press("Enter");
      await page.locator("[data-session-error-dialog]").waitFor();
      await shot(page, "error-script-debug");
      // Two losses: the first restarts by itself, the second shows the loss form after that restart.
      await open.plain("kept-session", page);
      await page.locator("[data-session-start]").click();
      await choice(page, "One point").waitFor();
      await lose(page);
      await settle(2500);
      await choice(page, "One point").waitFor();
      await lose(page);
      await page.locator("[data-session-error-dialog]").waitFor({ timeout: 8000 });
      await shot(page, "error-loss-after-restart");
    },
  },
  {
    name: "outdated",
    states: ["hallway-outdated"],
    async run({ open, shot, rewrite }) {
      const page = await open.hosted("outdated");
      const frame = await enter(page, "start");
      await choice(frame, "One").waitFor();
      // Kept, then the Tease changes under it.
      await page.waitForFunction(
        async () =>
          new Promise((done) => {
            const opening = globalThis.indexedDB.open("teasescript-player-data");
            opening.onsuccess = () => {
              const get = opening.result
                .transaction("sessions")
                .objectStore("sessions")
                .getKey(["local", "development-package:outdated", "normal"]);
              get.onsuccess = () => {
                opening.result.close();
                done(get.result !== undefined);
              };
              get.onerror = () => done(false);
            };
            opening.onerror = () => done(false);
          }),
        null,
        { polling: 300, timeout: 15_000 },
      );
      await page.goBack();
      await hallwayShown(page);
      rewrite(
        "outdated",
        FIXTURES.outdated.replace(
          "let n",
          'say "Changed."\nlet m = askChoice 1: "A", 2: "B"\nlet n',
        ),
      );
      try {
        await page.reload({ waitUntil: "domcontentloaded" });
        // Start, described by the notice why the kept session cannot continue.
        await page.locator(`${entry("start")}[aria-describedby="hallway-notice-text"]`).waitFor();
        await shot(page, "hallway-outdated");
      } finally {
        rewrite("outdated", null);
      }
    },
  },
  {
    name: "restart-refused",
    states: [
      "error-restart-refused",
      "error-restart-refused-details",
      "restart-refused-exit",
      "restart-refused-continue",
    ],
    // Its details name how long before the loss the last line ran: its pages' clock stands still (#7503).
    fixedTime: new Date("2026-01-05T09:30:00Z"),
    async run({ open, shot }) {
      // The kept session's plan text replaced by `{}`, which names no build, so the restart after a loss meets a fresh
      // engine that refuses its save (#6393): the loss form over the session and its Technical details, then Exit, then
      // the start page's Continue, refused again.
      const page = await open.plain("outdated");
      await page.locator("[data-session-start]").click();
      await choice(page, "One").waitFor();
      // Kept: the first keep stores the plan's text.
      await page.waitForFunction(
        async () =>
          new Promise((done) => {
            const opening = globalThis.indexedDB.open("teasescript-kept-sessions");
            opening.onerror = () => done(false);
            opening.onsuccess = () => {
              const count = opening.result.transaction("plans").objectStore("plans").count();
              count.onsuccess = () => {
                opening.result.close();
                done(count.result > 0);
              };
              count.onerror = () => done(false);
            };
          }),
        null,
        { polling: 300, timeout: 15_000 },
      );
      await page.evaluate(
        () =>
          new Promise((done, fail) => {
            setTimeout(() => fail(new Error("the kept plans were not rewritten")), 10_000);
            const opening = globalThis.indexedDB.open("teasescript-kept-sessions");
            opening.onerror = () => fail(opening.error);
            opening.onsuccess = () => {
              try {
                const writing = opening.result.transaction("plans", "readwrite");
                writing.oncomplete = () => done(opening.result.close());
                writing.onerror = () => fail(writing.error);
                const cursor = writing.objectStore("plans").openCursor();
                cursor.onsuccess = () => {
                  const at = cursor.result;
                  if (at === null) return;
                  at.update({ ...at.value, planJson: "{}" });
                  at.continue();
                };
              } catch (error) {
                fail(error);
              }
            };
          }),
      );
      await lose(page);
      await page.locator("[data-session-error-dialog]").waitFor({ timeout: 15_000 });
      await shot(page, "error-restart-refused");
      await page.locator("[data-session-error-technical-toggle]").click();
      await page.locator("[data-session-error-technical]").waitFor();
      await shot(page, "error-restart-refused-details");
      await page.getByRole("button", { name: "Exit", exact: true }).click();
      await page.locator("[data-session-start]", { hasText: "Continue" }).waitFor();
      await shot(page, "restart-refused-exit");
      await page.locator("[data-session-start]").click();
      await page.locator("[data-session-start]", { hasText: "Start" }).waitFor({ timeout: 15_000 });
      await shot(page, "restart-refused-continue");
    },
  },
  {
    name: "sidebar",
    states: ["sidebar-open", "sidebar-gear-focused", "sidebar-closed"],
    async run({ open, shot }) {
      // The room's sidebar open, each tool with its name and the gear beside Exit at its foot; the gear's name as its
      // tooltip at keyboard focus; then the sidebar closed (#6822).
      const page = await open.hosted("kept-session");
      const frame = await enter(page, "start");
      await choice(frame, "One point").waitFor();
      await showMenu(frame);
      await frame.locator("[data-room-exit]").waitFor();
      await shot(page, "sidebar-open", frame);
      await frame.locator("[data-room-exit]").focus();
      await page.keyboard.press("Shift+Tab");
      await frame
        .locator('[data-slot="tooltip-content"]', { hasText: "Settings" })
        .first()
        .waitFor();
      await shot(page, "sidebar-gear-focused", frame);
      await frame.locator('[data-tools-surface] [data-sidebar="trigger"]').first().click();
      await frame.locator('[data-player-top-bar] [aria-label="Show sidebar"]').waitFor();
      await shot(page, "sidebar-closed", frame);
    },
  },
  {
    name: "tabs",
    states: ["second-tab"],
    async run({ open, shot }) {
      const first = await open.hosted("kept-session");
      const frame = await enter(first, "start");
      await choice(frame, "One point").waitFor();
      const second = await open.hosted("kept-session");
      await second.waitForSelector(".tab-message:not([hidden])");
      await shot(second, "second-tab");
    },
  },
  {
    name: "debug",
    states: [
      "debug-room",
      "debug-storage-edit",
      "debug-storage-refused",
      "debug-storage-advanced",
      "debug-storage-delete",
    ],
    async run({ open, shot }) {
      const page = await open.hosted("kept-session");
      let frame = await enter(page, "start");
      await choice(frame, "One point").waitFor();
      frame = await debugOn(page, frame);
      await choice(frame, "One point").waitFor();
      await shot(page, "debug-room", frame);
      await openDebugPanel(frame);
      await frame.locator('[data-debug-tab="storage"]').click();
      await frame.locator("[data-debug-storage-edit]").first().click();
      await frame.locator('[data-slot="dialog-content"]').waitFor();
      await shot(page, "debug-storage-edit", frame);
      await frame.locator("[data-storage-editor-value]").fill("oops");
      await frame.locator("[data-storage-editor-save]").click();
      await frame.locator("[data-storage-editor-problem]").waitFor();
      await shot(page, "debug-storage-refused", frame);
      await frame.locator("[data-storage-editor-type]").selectOption("advanced");
      await shot(page, "debug-storage-advanced", frame);
      await closeDialog(page);
      await frame.locator("[data-debug-storage-delete]").first().click();
      await frame.locator('[data-slot="dialog-content"]').waitFor();
      await shot(page, "debug-storage-delete", frame);
    },
  },
  {
    name: "draws",
    states: ["debug-draw-listed", "debug-draw-value", "debug-draw-order"],
    async run({ open, shot }) {
      const page = await open.hosted("draws");
      const frame = await askedDraws(page);
      const picker = frame.locator("[data-random-draw-picker]");
      await press(frame, "Draw");
      await picker.waitFor();
      await shot(page, "debug-draw-listed", frame);
      await picker.getByRole("button", { name: "3", exact: true }).click();
      await uncover(page, frame);
      await press(frame, "Typed");
      await picker.waitFor();
      await shot(page, "debug-draw-value", frame);
      await frame.locator("[data-random-draw-value]").fill("7");
      await picker.locator("button", { hasText: "Use this value" }).click();
      await uncover(page, frame);
      await press(frame, "Shuffle");
      await picker.waitFor();
      await shot(page, "debug-draw-order", frame);
    },
  },
  {
    name: "tease-popup-long-words",
    states: ["tease-popup-long-words"],
    async run({ open, shot }) {
      const page = await open.hosted("long-words");
      const frame = await enter(page, "start");
      await frame.locator("[data-popup-message]").waitFor();
      await shot(page, "tease-popup-long-words", frame);
    },
  },
  {
    name: "many",
    states: ["import-many-review", "export-many-file", "export-many-text"],
    async run({ open, shot }) {
      // 99 Teases' saved data, one with a long name, in a file with a long name: Import's review, then Export's list.
      const { storageTransferFile } =
        await import("../../dist/player/persistence/storage-transfer.js");
      const scripts = Array.from({ length: 99 }, (_, i) => ({
        scope: `development-package:archive${i}`,
        name: i === 0 ? "A".repeat(90) : `Archive ${i}`,
        photos: [],
        entries: [{ key: "score", value: 1 }],
      }));
      const file = await storageTransferFile({ scripts, images: [] }, false);
      const buffer = Buffer.from(await file.arrayBuffer());
      const page = await open.plain("kept-session");
      await page.locator("[data-session-start]").waitFor();
      await openSettings(page);
      await page.locator("[data-import-saved-data]").click();
      await page
        .locator("[data-import-file]")
        .setInputFiles({ name: `${"A".repeat(80)}.json`, mimeType: "application/json", buffer });
      await page.locator("[data-import-confirm]").waitFor();
      await shot(page, "import-many-review");
      await page.locator("[data-import-confirm]").click();
      await page.waitForFunction(
        () => globalThis.document.body.innerText.includes("Saved data imported."),
        undefined,
        { timeout: 60_000 },
      );
      await closeDialog(page);
      await openSettings(page);
      await page.locator("[data-export-saved-data]").click();
      await page.locator("[data-export-summary]").waitFor();
      await page.locator("[data-export-all]").click();
      // The list scrolls in its own box, at every text size: a viewport as tall as its rows scrolls nothing (#7268).
      const list = page.locator("[data-saved-data-export] [data-reka-scroll-area-viewport]");
      const moved = await list.evaluate((viewport) => {
        viewport.scrollTop = 100;
        const top = viewport.scrollTop;
        viewport.scrollTop = 0;
        return top;
      });
      if (moved === 0) throw new Error("Export's list of 99 Teases does not scroll in its box");
      await shot(page, "export-many-file");
      await exportText(page, "saved");
      await shot(page, "export-many-text");
    },
  },
  {
    name: "stops-long",
    states: ["error-script-long-details"],
    async run({ open, shot }) {
      // An answer the date's conversion refuses, one long word, in the opened Technical details.
      const page = await open.hosted("stops");
      const frame = await enter(page, "start");
      await field(frame).fill("WednesdaySeptember23");
      await field(frame).press("Enter");
      await frame.locator("[data-session-error-technical-toggle]").click();
      await frame.locator("[data-session-error-technical]").waitFor();
      await shot(page, "error-script-long-details", frame);
    },
  },
  {
    name: "draws-long",
    states: ["debug-draw-long-value", "debug-draw-long-order"],
    async run({ open, shot }) {
      const page = await open.hosted("long-draws");
      const frame = await askedDraws(page);
      const picker = frame.locator("[data-random-draw-picker]");
      await press(frame, "Draw");
      await picker.waitFor();
      await shot(page, "debug-draw-long-value", frame);
      await frame.locator("[data-random-draw-value]").fill("7");
      await picker.locator("button", { hasText: "Use this value" }).click();
      await uncover(page, frame);
      await press(frame, "Shuffle");
      await picker.waitFor();
      await shot(page, "debug-draw-long-order", frame);
    },
  },
  {
    name: "outcomes-long",
    states: ["debug-draw-long-outcome"],
    async run({ open, shot }) {
      const page = await open.hosted("long-outcomes");
      const frame = await askedDraws(page);
      await press(frame, "Draw");
      await frame.locator("[data-random-draw-outcome]").first().waitFor();
      await shot(page, "debug-draw-long-outcome", frame);
    },
  },
];
