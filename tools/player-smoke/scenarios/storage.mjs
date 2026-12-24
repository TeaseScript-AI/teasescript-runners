// The Playroom browser smoke's storage and session scenarios: script storage, kept sessions, saved data and session
// transfers, the debug export and the rewind history, each taking the driver's `cdp` or a fresh profile's port.
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { ENGINES, loseEngines, recordEngine } from "../engine-loss.mjs";
import { recordingStops, withCleanup } from "../stop-record.mjs";
import {
  addInitScript,
  assertEqual,
  boxes,
  connectCdp,
  delay,
  deleteRecordings,
  evaluate,
  focusSeen,
  holdQuota,
  liftQuota,
  loaded,
  navigate,
  openPicker,
  physicalClick,
  pressShown,
  physicalClickOn,
  picture,
  pressEscape,
  pressPoint,
  reloadKept,
  removeInitScript,
  scrollTo,
  setInputFiles,
  setViewport,
  solidPng,
  typeInto,
  useImage,
  value,
  visible,
  waitFor,
  waitForKept,
} from "../driver.mjs";

// The compiled sweep of the rewind history databases pages left, run against the browser's real IndexedDB.
const DEBUG_HISTORY_MODULE_URL = "/smoke/debug/debug-history-indexeddb.js";

export async function scriptStorageScenario(cdp, origin) {
  await setViewport(cdp, 1440, 900);
  const start = "[data-session-activation] button";
  const messages = `[...document.querySelectorAll('.transcript-entry')].map((entry) => entry.textContent)`;
  const openSettings = async () => {
    await physicalClick(cdp, "[data-settings-trigger]");
    await waitFor(cdp, `!!document.querySelector('[data-player-settings]')`);
    await waitFor(cdp, `!!document.querySelector('[data-clear-saved-data]')`);
  };
  // A new visit to the conversation package, which starts a new session.
  const address = `${origin}/player/?package=conversation`;
  const reloadBeforeStart = async () => {
    await navigate(cdp, address);
    await waitFor(
      cdp,
      `!!document.querySelector('${start}') && !document.querySelector('[data-player-settings]')`,
    );
  };
  const clearBeforeStart = async () => {
    await openSettings();
    // The dialog eases to its new height (its `duration-200`), holding still at first, which `settled` takes for rest.
    const resizeWindow = async (height) => {
      await setViewport(cdp, 1440, height);
      await evaluate(
        cdp,
        `const dialog = document.querySelector('[data-player-settings]');
        await Promise.all(dialog.getAnimations().map((animation) => animation.finished));`,
      );
    };
    await waitFor(
      cdp,
      `document.querySelector('[data-clear-saved-data]')?.disabled === false`,
      15_000,
      "Saved data can be cleared before Start after the provider has loaded",
    );
    // In a window that shows part of Clear, a press where it shows asks at once: Clear stays under it (#8038).
    await resizeWindow(650);
    await pressShown(cdp, "document.querySelector('[data-clear-saved-data]')");
    await waitFor(
      cdp,
      `!!document.querySelector('[data-clear-saved-data-confirm]')`,
      8_000,
      "A press on the visible part of Clear asked nothing",
    );
    await resizeWindow(900);
    await physicalClick(cdp, "[data-clear-saved-data-confirm]");
    await waitFor(
      cdp,
      `document.querySelector('[data-player-setting="saved-data"]')?.textContent.includes("This Tease's saved data was cleared.")`,
    );
  };

  // This is the package's first run in main's fresh Chromium profile.
  await navigate(cdp, address);
  await waitFor(cdp, `!!document.querySelector('${start}')`);
  await physicalClick(cdp, start);
  // Reach the introductory Session message, after the returning-visit branch, so its absence is conclusive.
  await waitFor(
    cdp,
    `${messages}.some((text) => text.includes('Some messages make you wait.'))`,
    15_000,
  );
  assertEqual(
    await value(cdp, `${messages}.some((text) => text.includes('Back again'))`),
    false,
    "The first visit has no returning-visit message",
  );

  await reloadBeforeStart();
  await physicalClick(cdp, start);
  await waitFor(
    cdp,
    `${messages}.some((text) => text.includes('Back again. Visit 2.'))`,
    15_000,
    "Reloading after the package's first visible message must show Back again. Visit 2.",
  );
  await openSettings();
  assertEqual(
    await value(cdp, `document.querySelector('[data-clear-saved-data]').disabled`),
    true,
    "Saved data cannot be cleared while the session runs",
  );

  await reloadBeforeStart();
  await clearBeforeStart();
  // Clearing publishes an empty generation and removes the values saved before it, in real browser storage.
  assertEqual(
    await value(
      cdp,
      `(() => {
        const names = Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index));
        const head = localStorage.getItem('player-storage-head:"development-package:conversation"') !== null;
        const values = names.filter((name) => name.includes('"development-package:conversation"') && !name.startsWith('player-storage-head:') && !name.startsWith('player-storage-name:'));
        return head + ' head, ' + values.length + ' values';
      })()`,
    ),
    "true head, 0 values",
    "Clearing leaves only the scope's empty head",
  );
  await reloadBeforeStart();
  await physicalClick(cdp, start);
  // Reach the introductory Session message so an absent returning-visit line is conclusive.
  await waitFor(
    cdp,
    `${messages}.some((text) => text.includes('Some messages make you wait.'))`,
    15_000,
  );
  assertEqual(
    await value(cdp, `${messages}.some((text) => text.includes('Back again'))`),
    false,
    "Clearing saved data resets the package's visit count",
  );
  // Saves after the clear persist in the published generation and load fresh after a reload.
  await reloadBeforeStart();
  await physicalClick(cdp, start);
  await waitFor(
    cdp,
    `${messages}.some((text) => text.includes('Back again. Visit 2.'))`,
    15_000,
    "A save after clearing must load after a reload",
  );

  // Leave the conversation scenario the package's first-visit state.
  await reloadBeforeStart();
  await clearBeforeStart();
  await reloadBeforeStart();

  // A denied read makes the next run session-local and disables clearing even before Start.
  const deniedStorage = await addInitScript(
    cdp,
    `Object.defineProperty(Storage.prototype, 'length', {
      get() { throw new Error('Storage denied for smoke'); }
    });`,
  );
  try {
    await reloadBeforeStart();
    await openSettings();
    assertEqual(
      await value(cdp, `document.querySelector('[data-clear-saved-data]').disabled`),
      true,
      "Saved data cannot be cleared when storage is session-local",
    );
    await physicalClick(cdp, '[data-player-settings] [data-slot="dialog-close"]');
    await waitFor(cdp, `!document.querySelector('[data-player-settings]')`);
    await physicalClick(cdp, start);
    await waitFor(cdp, `${messages}.some((text) => text.includes('Hello.'))`);
  } finally {
    await removeInitScript(cdp, deniedStorage);
  }
  await reloadBeforeStart();
  assertEqual(
    await value(
      cdp,
      `(() => { try { return localStorage.length >= 0; } catch { return false; } })()`,
    ),
    true,
    "Browser storage is usable again before the next scenario",
  );
}

/**
 * At the kept question of the page's session, an error of the Playroom itself, then a lost engine Worker: the error's
 * dialog stays until it closes, and then the Playroom restarts the session (#3143). The transcript's own wheel handler,
 * given an event whose every field throws, hands Vue the error; dispatched, the page's own listeners would read it first.
 */
async function errorThenLoss(cdp, question) {
  const dialog = "[data-session-error-dialog]";
  const shown = `document.querySelector('${dialog}')?.getAttribute('data-stop') === 'playroom'`;
  await waitForKept(cdp, "One point");
  const engines = await value(cdp, ENGINES);
  await evaluate(
    cdp,
    `for (const element of document.querySelectorAll('*')) {
      const listeners = Object.getOwnPropertySymbols(element).find((key) => key.description === '_vei');
      const wheel = listeners && element[listeners].onWheel;
      if (!wheel) continue;
      return void wheel(new Proxy({}, { get(_event, field) {
        if (field === '_vts') return Date.now() + 1000;
        throw new RangeError('thrown by the smoke');
      } }));
    }
    throw new Error('No element takes a wheel');`,
  );
  await waitFor(cdp, shown, 8_000, "The Playroom's error opened no dialog");
  await loseEngines(cdp, "lost by the smoke after an error");
  assertEqual(
    await value(cdp, `${shown} && ${ENGINES} === ${engines}`),
    true,
    "A lost engine replaced the open dialog of the Playroom's error",
  );
  await physicalClick(cdp, `${dialog} [data-session-error-close]`);
  await waitFor(
    cdp,
    `${ENGINES} > ${engines} && ${question} && !document.querySelector('${dialog}')`,
    8_000,
    "The session did not restart once the error's dialog closed",
  );
}

export async function keptSessionScenario(cdp, origin, profile) {
  await setViewport(cdp, 1440, 900);
  const start = "[data-session-start]";
  const messages = `[...document.querySelectorAll('.transcript-entry')].map((entry) => entry.textContent)`;
  const choice = (label) =>
    `[...document.querySelectorAll('[data-foreground-controls] button')].find((button) => button.textContent.trim() === '${label}')`;
  const reloadOnceKept = (text) => reloadKept(cdp, text);
  const dialog = "[data-session-error-dialog]";
  const workers = await addInitScript(
    cdp,
    `{ const Base = window.Worker; window.Worker = class extends Base { constructor(...args) { super(...args); ${recordEngine("args[0]")} } }; }`,
  );
  await navigate(cdp, `${origin}/player/?package=kept-session`);
  await waitFor(cdp, `document.querySelector('${start}')?.textContent.trim() === 'Start'`);
  assertEqual(
    await value(
      cdp,
      `document.querySelector('[data-start-title]')?.textContent + ' / ' + document.querySelector('[data-start-author]')?.textContent`,
    ),
    "Kept session fixture / by Author fixture",
    "The start page shows the header's title and author",
  );
  assertEqual(
    await value(cdp, `document.activeElement === document.querySelector('${start}')`),
    true,
    "Start takes focus on the start page",
  );
  await physicalClick(cdp, start);
  await waitFor(cdp, `!!${choice("One point")}`);

  // A lost engine Worker at the kept question (`loseEngines`, which fails here if a lost Worker answers): the Playroom
  // restarts the session by itself, without a dialog, and the bell asks for attention. A second loss there, before the
  // session moved on, opens the stop dialog with Continue focused; Escape shows the start page with Continue in Start's
  // place, focused.
  await waitForKept(cdp, "One point");
  const engines = await value(cdp, ENGINES);
  await loseEngines(cdp);
  await waitFor(
    cdp,
    `${ENGINES} > ${engines} && !!${choice("One point")} && !document.querySelector('${dialog}')`,
    8_000,
    "The session did not restart by itself after the loss",
  );
  assertEqual(
    await value(
      cdp,
      `document.querySelector('[data-notification-bell]')?.getAttribute('aria-label')`,
    ),
    "Notifications, 1 need attention",
    "The restart's row asks for attention at the bell",
  );
  await waitForKept(cdp, "One point");
  await loseEngines(cdp, "lost by the smoke again");
  await waitFor(
    cdp,
    `document.querySelector('${dialog}')?.getAttribute('data-stop') === 'loss'`,
    8_000,
    "The stop dialog did not open after the second loss",
  );
  assertEqual(
    await value(
      cdp,
      `JSON.stringify([document.querySelector('${dialog} [data-session-error-summary]')?.textContent.trim(), document.querySelector('${dialog} [data-session-error-close]')?.textContent.trim(), document.activeElement === document.querySelector('${dialog} [data-connection-recover]')])`,
    ),
    JSON.stringify(["The Playroom restarted after an error and stopped again.", "Exit", true]),
    "The second loss's dialog says so, offers Exit, and Continue takes focus",
  );
  // Its Technical details give where the session last waited.
  await physicalClick(cdp, `${dialog} [data-session-error-technical-toggle]`);
  await waitFor(
    cdp,
    `/^\\S+\\.tease, line \\d+/.test(document.querySelector('${dialog} [data-session-error-place]')?.textContent.trim() ?? '')`,
    5_000,
    "The loss's Technical details did not give the last known place",
  );
  await pressEscape(cdp);
  await waitFor(
    cdp,
    `!document.querySelector('${dialog}') && document.querySelector('${start}')?.textContent.trim() === 'Continue' && document.activeElement === document.querySelector('${start}')`,
    5_000,
    "Escape did not show the start page with the recovery focused",
  );

  await reloadOnceKept("One point");
  await waitFor(cdp, `document.querySelector('${start}')?.textContent.trim() === 'Continue'`);
  // The choice appears as soon as Continue leaves the page. On a touch device the composer takes no focus then, so no
  // software keyboard opens.
  const point = await pressPoint(cdp, `document.querySelector('${start}')`);
  await cdp.call("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 1 });
  try {
    await cdp.call("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [point] });
    await cdp.call("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await waitFor(cdp, `!!${choice("One point")}`);
    await delay(300);
    assertEqual(
      await value(cdp, `!!document.activeElement?.matches('[data-composer-input]')`),
      false,
      "The composer took focus after Continue on a device without hover",
    );
  } finally {
    await cdp.call("Emulation.setTouchEmulationEnabled", { enabled: false });
  }
  assertEqual(
    await value(
      cdp,
      `${messages}.flatMap((text) => text.match(/This is visit \\d+\\./g) ?? []).join()`,
    ),
    "This is visit 1.",
    "Continue resumes the kept session without running its start again",
  );

  await physicalClick(cdp, `[data-foreground-controls] button`);
  await waitFor(cdp, `!!document.querySelector('[data-session-end-dialog]')`);
  assertEqual(
    await value(
      cdp,
      `!document.querySelector('${start}') && ${messages}.some((text) => text.includes('You chose 1.'))`,
    ),
    true,
    "After exit the session stays behind the end dialog",
  );
  await physicalClick(cdp, "[data-session-end-close]");
  await waitFor(
    cdp,
    `document.querySelector('${start}')?.textContent.trim() === 'Start' && document.activeElement === document.querySelector('${start}')`,
    5_000,
    "Closing the end dialog returns to the start page, whose Start takes focus",
  );
  await cdp.call("Page.reload");
  await waitFor(cdp, `document.querySelector('${start}')?.textContent.trim() === 'Start'`);
  await physicalClick(cdp, start);
  await waitFor(
    cdp,
    `${messages}.some((text) => text.includes('This is visit 2.'))`,
    8_000,
    "A session that ended is not kept: the next one starts anew",
  );
  await errorThenLoss(cdp, `!!${choice("One point")}`);
  await removeInitScript(cdp, workers);

  // The kept save names an older revision, as after a Playroom update: Start, which takes focus, comes with why the
  // session cannot continue, and the revisions under Technical details, collapsed at first. Once the second visit is kept
  // at its choice (the earlier keep can still hold the `save` acknowledgement, #5113), the reloaded page rewrites that
  // save before its own code reads it, so no keep of the page before can come after the edit.
  const keptAtChoice = `return new Promise((resolve, reject) => {
    const request = indexedDB.open('teasescript-kept-sessions');
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const session = request.result.transaction('sessions').objectStore('sessions').get('development-package:kept-session');
      session.onsuccess = () => {
        request.result.close();
        const saved = JSON.parse(session.result?.snapshotJson ?? 'null');
        resolve(saved?.format === 'teasescript-save' && saved.state?.foregroundAction?.kind === 'interaction' ? saved.version : null);
      };
      session.onerror = () => reject(session.error);
    };
  })`;
  const keptBy = Date.now() + 8_000;
  let supported;
  while ((supported = await evaluate(cdp, keptAtChoice)) === null) {
    if (Date.now() > keptBy) throw new Error("The second visit was not kept");
    await delay(50);
  }
  const olderSave = await addInitScript(
    cdp,
    `{
      const request = indexedDB.open('teasescript-kept-sessions');
      request.onsuccess = () => {
        const transaction = request.result.transaction('sessions', 'readwrite');
        const sessions = transaction.objectStore('sessions');
        const session = sessions.get('development-package:kept-session');
        session.onsuccess = () => {
          const saved = JSON.parse(session.result.snapshotJson);
          sessions.put({ ...session.result, snapshotJson: JSON.stringify({ ...saved, version: saved.version - 1 }) });
          window.__olderSave = saved.version - 1;
        };
        transaction.oncomplete = () => request.result.close();
      };
    }`,
  );
  try {
    await cdp.call("Page.reload");
    await loaded(cdp);
  } finally {
    await removeInitScript(cdp, olderSave);
  }
  const outdated = "[data-outdated-session]";
  await waitFor(
    cdp,
    `document.querySelector('${start}')?.textContent.trim() === 'Start' && !!document.querySelector('${outdated}')`,
  );
  assertEqual(
    await value(cdp, "window.__olderSave"),
    supported - 1,
    "The reloaded page rewrote the kept save",
  );
  assertEqual(
    await value(
      cdp,
      `[document.querySelector('[data-start-title]')?.textContent, ...[...document.querySelectorAll('${outdated} h2, ${outdated} [data-problem-summary]')].map((element) => element.textContent), document.activeElement === document.querySelector('${start}'), document.querySelector('${outdated} [data-problem-technical-toggle]')?.getAttribute('aria-expanded')].join(' / ')`,
    ),
    "Kept session fixture / This session can't continue / The Playroom has been updated and can no longer resume this session. Choose Start to begin this Tease again. / true / false",
    "The start page says why the kept session cannot continue, and Start takes focus",
  );
  // Opening Technical details moves neither the toggle nor the text above it (#6992), also where the opened page first
  // overflows its height, which a scroll bar that takes width would shift sideways.
  await setViewport(cdp, 1440, 540);
  await waitFor(cdp, "innerHeight === 540", 5_000, "The window did not take 540 px");
  // The page lays out at the new height by the second frame after the resize.
  await evaluate(
    cdp,
    "return new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))",
  );
  const overflows = `(() => { const page = document.querySelector('[data-session-activation] [data-reka-scroll-area-viewport]') ?? document.querySelector('[data-session-activation]'); return page.scrollHeight > page.clientHeight; })()`;
  assertEqual(await value(cdp, overflows), false, "The closed page overflows at 1440 × 540");
  const card = [
    `${outdated} [data-problem-technical-toggle]`,
    `${outdated} h2`,
    `${outdated} [data-problem-summary]`,
    "[data-start-title]",
  ];
  const closed = await boxes(cdp, card);
  await physicalClick(cdp, `${outdated} [data-problem-technical-toggle]`);
  // The save reader's refusal with its code, then the revisions (`useKeptSession.ts`).
  const technical = `TSK001: The save's version is not ${supported}, the one this runtime reads. Saved revision: ${supported - 1}. Supported revision: ${supported}.`;
  await waitFor(
    cdp,
    `[...document.querySelectorAll('${outdated} [data-problem-technical] li > span')].some((span) => span.textContent.trim() === ${JSON.stringify(technical)})`,
    5_000,
    "Technical details do not give the save reader's refusal and the kept save's revisions",
  );
  assertEqual(await boxes(cdp, card), closed, "Opening Technical details moved the card");
  assertEqual(await value(cdp, overflows), true, "The opened page does not overflow at 1440 × 540");
  // Nor does closing them after a scroll that the closed page could not keep.
  assertEqual(
    await scrollTo(cdp, "[data-session-activation] [data-reka-scroll-area-viewport]", 20),
    20,
    "The opened page did not scroll by 20 px",
  );
  const scrolled = await boxes(cdp, card);
  await physicalClick(cdp, `${outdated} [data-problem-technical-toggle]`);
  await waitFor(
    cdp,
    `!document.querySelector('${outdated} [data-problem-technical]')`,
    5_000,
    "Technical details did not close",
  );
  assertEqual(
    await boxes(cdp, card),
    scrolled,
    "Closing Technical details after a scroll moved the card",
  );
  await setViewport(cdp, 1440, 900);

  // Start over that kept session under a quota at the origin's usage: the store refuses the new session's first save,
  // which would replace the session kept before, and that session stays kept (#4506).
  const keptVersion = `return new Promise((resolve, reject) => {
    const request = indexedDB.open('teasescript-kept-sessions');
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const session = request.result.transaction('sessions').objectStore('sessions').get('development-package:kept-session');
      session.onsuccess = () => {
        request.result.close();
        resolve(JSON.parse(session.result?.snapshotJson ?? 'null')?.version ?? null);
      };
      session.onerror = () => reject(session.error);
    };
  })`;
  // Chromium's IndexedDB takes up a quota override only seconds after it is set (probed in Chromium 156), so the smoke
  // waits until a write to a database of its own is refused.
  // The Start's sweep would give back the room of earlier sessions' recordings, which no page holds now.
  await deleteRecordings(cdp);
  await holdQuota(cdp, origin);
  // The Playroom shows nothing at a refused keep, so the smoke counts the session writes the quota refuses.
  await evaluate(
    cdp,
    `const open = IDBDatabase.prototype.transaction; window.__smokeQuotaRefusals = 0; IDBDatabase.prototype.transaction = function (...args) { const transaction = open.apply(this, args); if ([args[0]].flat().includes('sessions')) transaction.addEventListener('abort', () => { if (transaction.error?.name === 'QuotaExceededError') window.__smokeQuotaRefusals += 1; }); return transaction; };`,
  );
  try {
    await physicalClick(cdp, start);
    await waitFor(
      cdp,
      `!!${choice("One point")} && window.__smokeQuotaRefusals > 0`,
      8_000,
      "The quota refused no save of the new session",
    );
    assertEqual(
      await evaluate(cdp, keptVersion),
      supported - 1,
      "A refused first save leaves the session kept before",
    );
  } finally {
    await liftQuota(cdp, origin);
  }

  // A chosen picture the script shows after its saved reference was deleted comes back with the session, although a
  // later visit reclaims the stored photo no saved value references.
  const chosen = join(profile, "kept-photo.png");
  await writeFile(chosen, solidPng(24, 16, [200, 90, 40]));
  const stageImage = `(() => { const image = document.querySelector('.stage-media'); return !!image && image.complete && image.naturalWidth > 0 && image.getAttribute('src').startsWith('blob:'); })()`;
  await navigate(cdp, `${origin}/player/?package=kept-photo`);
  await waitFor(cdp, `document.querySelector('${start}')?.textContent.trim() === 'Start'`);
  await physicalClick(cdp, start);
  await waitFor(
    cdp,
    visible("[data-composer-attach]"),
    8_000,
    "The image request offered no paperclip",
  );
  await openPicker(cdp);
  await setInputFiles(cdp, "[data-composer-file]", [chosen]);
  await useImage(cdp);
  await waitFor(
    cdp,
    `${stageImage} && !!${choice("Done")}`,
    8_000,
    "The chosen picture is not shown",
  );
  await reloadOnceKept("Done");
  await waitFor(cdp, `document.querySelector('${start}')?.textContent.trim() === 'Continue'`);
  await physicalClick(cdp, start);
  await waitFor(
    cdp,
    `${stageImage} && !!${choice("Done")}`,
    8_000,
    "The picture the kept session shows did not come back after a reload",
  );
}

// Exports a package's saved data from Playroom Settings in the default build, Debug menu off: the file holds the
// script's saved values and its saved photo.
export async function savedDataExportScenario(cdp, origin, profile) {
  const chosen = join(profile, "saved.png");
  await writeFile(chosen, solidPng(24, 16, [30, 160, 90]));
  const downloads = join(profile, "downloads");
  await mkdir(downloads, { recursive: true });
  await cdp.call("Page.setDownloadBehavior", { behavior: "allow", downloadPath: downloads });
  await setViewport(cdp, 1440, 900);
  await navigate(cdp, `${origin}/player/?package=saved-photo`);
  await waitFor(cdp, `!!document.querySelector('[data-session-activation] button')`);
  await physicalClick(cdp, "[data-session-activation] button");
  await waitFor(
    cdp,
    visible("[data-composer-attach]"),
    8_000,
    "The image request offered no paperclip",
  );
  await openPicker(cdp);
  await setInputFiles(cdp, "[data-composer-file]", [chosen]);
  await useImage(cdp);
  await waitFor(
    cdp,
    `document.body.textContent.includes("Saved.")`,
    8_000,
    "The script did not save its photo",
  );
  await physicalClick(cdp, "[data-settings-trigger]");
  await physicalClick(cdp, "[data-export-saved-data]");
  await waitFor(
    cdp,
    `!!document.querySelector('[data-export-file-name]')`,
    8_000,
    "The export offered no download",
  );
  const file = await downloadExport(cdp, downloads, "The export file");
  const exported = JSON.parse(gunzipSync(await readFile(file)).toString("utf8"));
  const script = exported.scripts?.find(
    (candidate) => candidate.scope === "development-package:saved-photo",
  );
  assertEqual(
    JSON.stringify(script?.entries.map((entry) => entry.key).sort()),
    JSON.stringify(["photo", "score"]),
    "The export's saved values",
  );
  const photo = script.entries.find((entry) => entry.key === "photo").value;
  assertEqual(
    exported.images.some((image) => image.reference === photo),
    true,
    "The export does not hold the saved photo",
  );
  for (const dialog of ["[data-saved-data-export]", "[data-player-settings]"]) {
    await pressEscape(cdp);
    await waitFor(cdp, `!document.querySelector(${JSON.stringify(dialog)})`);
  }
  return { file };
}

/** Presses Download for the export Settings offers; its file's path in `downloads` once there (`what` names it). */
async function downloadExport(cdp, downloads, what) {
  const name = await value(cdp, `document.querySelector('[data-export-file-name]').textContent`);
  await physicalClick(cdp, "[data-export-download]");
  const deadline = Date.now() + 8_000;
  while (!(await readdir(downloads)).includes(name)) {
    if (Date.now() > deadline) throw new Error(`${what} was not downloaded`);
    await delay(50);
  }
  return join(downloads, name);
}

// Runs `run` on a page of a fresh browser profile, as on another device, and removes the profile afterwards.
async function inFreshProfile(debugPort, run) {
  const browser = await connectCdp(
    (await (await fetch(`http://127.0.0.1:${debugPort}/json/version`)).json()).webSocketDebuggerUrl,
  );
  const { result: context } = await browser.call("Target.createBrowserContext");
  let cdp;
  return withCleanup(
    async () => {
      const { result: target } = await browser.call("Target.createTarget", {
        url: "about:blank",
        browserContextId: context.browserContextId,
      });
      cdp = await connectCdp(`ws://127.0.0.1:${debugPort}/devtools/page/${target.targetId}`);
      await cdp.call("Page.enable");
      await cdp.call("Runtime.enable");
      await setViewport(cdp, 1440, 900);
      return await recordingStops(cdp, "fresh-profile", () => run(cdp));
    },
    async () => {
      cdp?.close();
      try {
        await browser.call("Target.disposeBrowserContext", {
          browserContextId: context.browserContextId,
        });
      } finally {
        browser.close();
      }
    },
  );
}

// Imports the export into a fresh browser profile, as on another device: once confirmed, the next Start shows the saved
// photo again.
export async function savedDataImportScenario(debugPort, origin, exported) {
  await inFreshProfile(debugPort, async (cdp) => {
    const start = "[data-session-activation] button";
    await navigate(cdp, `${origin}/player/?package=saved-photo`);
    await waitFor(cdp, `!!document.querySelector('${start}')`);
    await physicalClick(cdp, "[data-settings-trigger]");
    await waitFor(
      cdp,
      `document.querySelector('[data-import-saved-data]')?.disabled === false`,
      8_000,
    );
    await physicalClick(cdp, "[data-import-saved-data]");
    await waitFor(cdp, `!!document.querySelector('[data-saved-data-import]')`);
    await setInputFiles(cdp, "[data-import-file]", [exported.file]);
    await waitFor(
      cdp,
      `!!document.querySelector('[data-import-confirm]')`,
      8_000,
      "The chosen file was not reviewed",
    );
    await physicalClick(cdp, "[data-import-confirm]");
    await waitFor(
      cdp,
      `document.body.innerText.includes("Saved data imported.")`,
      8_000,
      "The import did not finish",
    );
    for (const dialog of ["[data-saved-data-import]", "[data-player-settings]"]) {
      await pressEscape(cdp);
      await waitFor(cdp, `!document.querySelector(${JSON.stringify(dialog)})`);
    }
    await physicalClick(cdp, start);
    await waitFor(
      cdp,
      `document.body.innerText.includes("Your saved photo is back.")`,
      8_000,
      "The imported data did not load at Start",
    );
    await waitFor(
      cdp,
      `(() => { const image = document.querySelector('.stage-media'); return !!image && image.complete && image.naturalWidth === 24; })()`,
      8_000,
      "The imported photo is not on the Stage",
    );
  });
}

// A session of `saved-photo` exported at its last question in one fresh profile and imported in another, as on another
// device: Continue there shows the photo only the session holds and the transcript, and the session goes on to its end.
export async function sessionTransferScenario(debugPort, origin, profile) {
  const saved = join(profile, "session-saved.png");
  const unsaved = join(profile, "session-unsaved.png");
  await writeFile(saved, solidPng(24, 16, [30, 160, 90]));
  await writeFile(unsaved, solidPng(20, 12, [200, 60, 60]));
  const downloads = join(profile, "session-downloads");
  await mkdir(downloads, { recursive: true });
  const start = "[data-session-activation] button";
  const unsavedShown = `(() => { const image = document.querySelector('.stage-media'); return !!image && image.complete && image.naturalWidth === 20; })()`;
  const file = await inFreshProfile(debugPort, async (cdp) => {
    await cdp.call("Page.setDownloadBehavior", { behavior: "allow", downloadPath: downloads });
    await navigate(cdp, `${origin}/player/?package=saved-photo`);
    await waitFor(cdp, `document.querySelector('${start}')?.textContent.trim() === 'Start'`);
    await physicalClick(cdp, start);
    for (const [chosen, shown] of [
      [saved, `document.body.textContent.includes("Saved.")`],
      [unsaved, unsavedShown],
    ]) {
      await waitFor(
        cdp,
        visible("[data-composer-attach]"),
        8_000,
        "The image request offered no paperclip",
      );
      await openPicker(cdp);
      await setInputFiles(cdp, "[data-composer-file]", [chosen]);
      await useImage(cdp);
      await waitFor(cdp, shown, 8_000, "The script did not go on with the image");
    }
    await physicalClick(cdp, "[data-settings-trigger]");
    await physicalClick(cdp, "[data-export-saved-data]");
    await waitFor(
      cdp,
      `document.querySelector('[data-export-kind-session]:not([aria-disabled])') !== null`,
    );
    await physicalClick(cdp, "[data-export-kind-session]");
    await waitFor(
      cdp,
      `!!document.querySelector('[data-export-session]') && !!document.querySelector('[data-export-download]')`,
      8_000,
      "The session export offered no download",
    );
    const path = await downloadExport(cdp, downloads, "The session export");
    assertEqual(
      path,
      join(downloads, "Saved-photo-session.teasesession.json.gz"),
      "The session export's file",
    );
    const exported = JSON.parse(gunzipSync(await readFile(path)).toString("utf8"));
    assertEqual(
      `${exported.format} ${exported.scope} ${exported.entries.map((entry) => entry.key).sort()} ${exported.media.length}`,
      "teasescript-session development-package:saved-photo photo,score 2",
      "The session export holds the script's saved values and both photos",
    );
    // An event the session-transfer event check refuses, at reading, which is not on the reader's closed list, so the
    // dialog shows the session's export-again sentence; and a checkpoint revision the build's reader does not read, at
    // review, which is another version.
    const unestablished = [];
    const wrongFormat = join(profile, "session-unsupported-version.json");
    await writeFile(wrongFormat, JSON.stringify({ ...exported, version: 999 }));
    for (const [label, document, words] of [
      [
        "session-damaged-event.json",
        { ...exported, events: [{ kind: "say" }] },
        "This session could not be read. Export it again, then try importing the new file or text.",
      ],
      [
        "session-older-checkpoint.json",
        { ...exported, checkpoint: { ...exported.checkpoint, version: 1 } },
        "This session comes from another version of this Tease or of the Playroom, so it can't continue here. Continue it where it was exported.",
      ],
    ]) {
      const damaged = join(profile, label);
      await writeFile(damaged, JSON.stringify(document));
      unestablished.push([damaged, words]);
    }
    return { path, unestablished, wrongFormat };
  });
  await inFreshProfile(debugPort, async (cdp) => {
    await navigate(cdp, `${origin}/player/?package=saved-photo`);
    await waitFor(cdp, `document.querySelector('${start}')?.textContent.trim() === 'Start'`);
    await physicalClick(cdp, "[data-settings-trigger]");
    await waitFor(
      cdp,
      `document.querySelector('[data-import-saved-data]')?.disabled === false`,
      8_000,
    );
    await physicalClick(cdp, "[data-import-saved-data]");
    await waitFor(cdp, `!!document.querySelector('[data-saved-data-import]')`);
    for (const [damaged, words] of file.unestablished) {
      // The format version's own refusal first, so the sentence below is this file's, not the last one's.
      await setInputFiles(cdp, "[data-import-file]", [file.wrongFormat]);
      await waitFor(
        cdp,
        `document.querySelector('[data-import-problem]')?.textContent.trim() === "This Playroom can't read this version of the exported session."`,
        8_000,
        "The dialog did not show the transfer reader's refusal",
      );
      await setInputFiles(cdp, "[data-import-file]", [damaged]);
      await waitFor(
        cdp,
        `document.querySelector('[data-import-problem]')?.textContent.trim() === ${JSON.stringify(words)}`,
        8_000,
        `The import of ${damaged} did not show "${words}"`,
      );
    }
    await setInputFiles(cdp, "[data-import-file]", [file.path]);
    await waitFor(
      cdp,
      `!!document.querySelector('[data-import-session-review]')`,
      8_000,
      "The session file was not reviewed",
    );
    await physicalClick(cdp, "[data-import-confirm]");
    await waitFor(
      cdp,
      `document.body.innerText.includes("Session imported.")`,
      8_000,
      "The session import did not finish",
    );
    for (const dialog of ["[data-saved-data-import]", "[data-player-settings]"]) {
      await pressEscape(cdp);
      await waitFor(cdp, `!document.querySelector(${JSON.stringify(dialog)})`);
    }
    await waitFor(
      cdp,
      `document.querySelector('${start}')?.textContent.trim() === 'Continue'`,
      8_000,
      "The imported session is not offered to continue",
    );
    await physicalClick(cdp, start);
    await waitFor(
      cdp,
      `${unsavedShown} && [...document.querySelectorAll('.transcript-entry')].some((entry) => entry.textContent.includes('Saved.'))`,
      8_000,
      "Continue did not go on with the imported session's photo and transcript",
    );
    await typeInto(cdp, "[data-composer-input]", "nothing");
    await physicalClick(cdp, ".composer-send");
    await waitFor(
      cdp,
      `!!document.querySelector('[data-session-end-dialog]')`,
      8_000,
      "The imported session did not go on to its end",
    );
  });
  await importWhole(debugPort, origin, file.path);
}

// The owner's words where a page cannot tell whether a session import committed (#4261).
const IMPORT_UNREADABLE =
  "Session imported, but this browser can't open it right now. Reload the page to continue. Start begins a new session with its saved data instead.";
const NOTHING_IMPORTED =
  "Nothing was imported: this browser could not save the session's data, for example because storage is full.";
// Once a marker is written, every transaction over the kept sessions' four stores, a finish's, is refused.
const REFUSE_FINISH = `const open = IDBDatabase.prototype.transaction;
IDBDatabase.prototype.transaction = function (stores, ...rest) {
  const all = ['sessions', 'plans', 'events', 'media'].every((name) => [].concat(stores).includes(name));
  if (all && Object.keys(localStorage).some((key) => key.startsWith('player-storage-import:')))
    throw new DOMException('The storage is full.', 'QuotaExceededError');
  return open.call(this, stores, ...rest);
};`;

/**
 * A session import commits by its values' head (#4261), in IndexedDB and local storage: unable to read the head after
 * it, the dialog ends as after an import and the start page says so beside Start, a reload continues it, and Start
 * discards its stage; every finish refused, a page in page memory cannot tell, and a reload continues it and removes
 * stage and marker; a refused stage's photo write imports nothing; Clear over a closed database decides by the markers.
 */
async function importWhole(debugPort, origin, path) {
  const start = "[data-session-activation] button";
  const scope = "development-package:saved-photo";
  const offers = (label) => `document.querySelector('${start}')?.textContent.trim() === '${label}'`;
  const reviewed = async (cdp) => {
    await navigate(cdp, `${origin}/player/?package=saved-photo`);
    await waitFor(cdp, offers("Start"));
    await physicalClick(cdp, "[data-settings-trigger]");
    await waitFor(cdp, `document.querySelector('[data-import-saved-data]')?.disabled === false`);
    await physicalClick(cdp, "[data-import-saved-data]");
    await waitFor(cdp, `!!document.querySelector('[data-saved-data-import]')`);
    await setInputFiles(cdp, "[data-import-file]", [path]);
    await waitFor(cdp, `!!document.querySelector('[data-import-session-review]')`, 8_000);
  };
  const closeDialogs = async (cdp) => {
    for (const dialog of ["[data-saved-data-import]", "[data-player-settings]"]) {
      await pressEscape(cdp);
      await waitFor(cdp, `!document.querySelector(${JSON.stringify(dialog)})`);
    }
  };
  // The scope's kept record has a staged import, and local storage a marker of the scope.
  const stored = (cdp) =>
    evaluate(
      cdp,
      `const marked = Object.keys(localStorage).some((key) => key.startsWith('player-storage-import:') && key.includes(${JSON.stringify(JSON.stringify(scope))}));
      return new Promise((resolve, reject) => {
        const request = indexedDB.open('teasescript-kept-sessions');
        request.onsuccess = () => {
          const read = request.result.transaction('sessions').objectStore('sessions').get(${JSON.stringify(scope)});
          read.onsuccess = () => {
            request.result.close();
            resolve({ staged: read.result?.staged !== undefined, marked });
          };
          read.onerror = () => reject(read.error);
        };
        request.onerror = () => reject(request.error);
      })`,
    );
  await inFreshProfile(debugPort, async (cdp) => {
    await reviewed(cdp);
    // From the head's write on, this page cannot read the head while `refusingHead` holds.
    await evaluate(
      cdp,
      `const write = Storage.prototype.setItem;
      const read = Storage.prototype.getItem;
      window.readStored = (key) => read.call(localStorage, key);
      Storage.prototype.setItem = function (key, value) {
        write.call(this, key, value);
        if (key.startsWith('player-storage-head:')) window.refusingHead = true;
      };
      Storage.prototype.getItem = function (key) {
        if (window.refusingHead && key.startsWith('player-storage-head:')) throw new DOMException('The storage cannot be read.', 'SecurityError');
        return read.call(this, key);
      };`,
    );
    await physicalClick(cdp, "[data-import-confirm]");
    const said = `document.body.innerText.includes(${JSON.stringify(IMPORT_UNREADABLE)})`;
    await waitFor(cdp, said, 8_000, "The import did not say that the session cannot be opened now");
    await picture(cdp, "session-import-unreadable-dialog");
    // Committed: the dialog ends as after an import, its reads refused and healed, and offers no second confirmation.
    const heads = `Object.keys(localStorage).filter((key) => key.startsWith('player-storage-head:')).map((key) => key + '=' + window.readStored(key)).join()`;
    const ended = `!document.querySelector('[data-import-confirm]') && !!document.querySelector('[data-import-done]')?.innerText.includes(${JSON.stringify(IMPORT_UNREADABLE)})`;
    const head = await evaluate(cdp, `return ${heads};`);
    assertEqual(head.startsWith("player-storage-head:"), true, "The head the import wrote");
    assertEqual(
      await evaluate(cdp, `return ${ended};`),
      true,
      "The committed dialog, its reads refused",
    );
    await evaluate(cdp, "window.refusingHead = false;");
    await delay(300);
    assertEqual(
      await evaluate(cdp, `return ${ended};`),
      true,
      "The committed dialog, its reads healed",
    );
    assertEqual(
      await evaluate(cdp, `return ${heads};`),
      head,
      "The head after the committed dialog",
    );
    await evaluate(cdp, "window.refusingHead = true;");
    // The dialog's own Close, then the settings.
    await physicalClick(cdp, "[data-import-done] button");
    await waitFor(cdp, `!document.querySelector('[data-saved-data-import]')`);
    await pressEscape(cdp);
    await waitFor(cdp, `!document.querySelector('[data-player-settings]')`);
    await waitFor(
      cdp,
      `${offers("Start")} && ${said}`,
      8_000,
      "The start page did not offer Start with the words",
    );
    await picture(cdp, "session-import-unreadable-start");
    await cdp.call("Page.reload");
    await waitFor(cdp, offers("Continue"), 8_000, "A reload did not continue the import");
  });
  await inFreshProfile(debugPort, async (cdp) => {
    await reviewed(cdp);
    await evaluate(cdp, REFUSE_FINISH);
    await physicalClick(cdp, "[data-import-confirm]");
    await waitFor(
      cdp,
      `document.body.innerText.includes("Session imported.")`,
      8_000,
      "The import did not finish",
    );
    assertEqual(
      JSON.stringify(await stored(cdp)),
      '{"staged":true,"marked":true}',
      "The stage and marker the refused finish left",
    );
    // A page whose kept sessions' database does not open keeps them in page memory: over the durable marker, it
    // cannot tell whether the import committed, and leaves the stage and the marker.
    const memory = await addInitScript(
      cdp,
      `const open = IDBFactory.prototype.open;
      IDBFactory.prototype.open = function (name, ...rest) {
        if (name === 'teasescript-kept-sessions') throw new DOMException('Not allowed.', 'SecurityError');
        return open.call(this, name, ...rest);
      };`,
    );
    await cdp.call("Page.reload");
    await waitFor(
      cdp,
      `${offers("Start")} && document.body.innerText.includes(${JSON.stringify(IMPORT_UNREADABLE)})`,
      8_000,
      "A page in page memory did not offer Start with the words over the marker",
    );
    await removeInitScript(cdp, memory);
    await cdp.call("Page.reload");
    await waitFor(cdp, offers("Continue"), 8_000, "A reload did not continue the staged import");
    assertEqual(
      JSON.stringify(await stored(cdp)),
      '{"staged":false,"marked":false}',
      "The stage and marker after the reload's read",
    );
  });
  await inFreshProfile(debugPort, async (cdp) => {
    await reviewed(cdp);
    // The stage's photo write refused inside its transaction, once admitted: the stage aborts, and nothing is imported.
    await evaluate(
      cdp,
      `let refused = false;
      for (const name of ['add', 'put']) {
        const write = IDBObjectStore.prototype[name];
        IDBObjectStore.prototype[name] = function (...args) {
          if (!refused && this.name === 'media' && [...this.transaction.objectStoreNames].includes('sessions')) {
            refused = true;
            this.transaction.abort();
            throw new DOMException('The storage is full.', 'QuotaExceededError');
          }
          return write.apply(this, args);
        };
      }`,
    );
    await physicalClick(cdp, "[data-import-confirm]");
    await waitFor(
      cdp,
      `document.body.innerText.includes(${JSON.stringify(NOTHING_IMPORTED)})`,
      8_000,
      "A refused stage did not say that nothing was imported",
    );
    assertEqual(
      JSON.stringify(await stored(cdp)),
      '{"staged":false,"marked":false}',
      "The stores a refused stage left",
    );
  });
  await inFreshProfile(debugPort, async (cdp) => {
    await reviewed(cdp);
    // The head unreadable after its write, and the finish refused while it runs: committed, staged, and unknown here.
    await evaluate(
      cdp,
      `const write = Storage.prototype.setItem;
      const read = Storage.prototype.getItem;
      let written = false;
      Storage.prototype.setItem = function (key, value) {
        write.call(this, key, value);
        if (key.startsWith('player-storage-head:')) written = true;
      };
      Storage.prototype.getItem = function (key) {
        if (written && key.startsWith('player-storage-head:')) throw new DOMException('The storage cannot be read.', 'SecurityError');
        return read.call(this, key);
      };
      window.refusingFinish = true;
      const open = IDBDatabase.prototype.transaction;
      IDBDatabase.prototype.transaction = function (stores, ...rest) {
        const all = ['sessions', 'plans', 'events', 'media'].every((name) => [].concat(stores).includes(name));
        if (window.refusingFinish && all && written) throw new DOMException('The storage is full.', 'QuotaExceededError');
        return open.call(this, stores, ...rest);
      };`,
    );
    await physicalClick(cdp, "[data-import-confirm]");
    const said = `document.body.innerText.includes(${JSON.stringify(IMPORT_UNREADABLE)})`;
    await waitFor(cdp, said, 8_000, "The import did not say that the session cannot be opened now");
    await closeDialogs(cdp);
    await waitFor(
      cdp,
      `${offers("Start")} && ${said}`,
      8_000,
      "The start page did not offer Start",
    );
    // Start over the unknown result discards the stage its read named, in IndexedDB, before it begins.
    await evaluate(cdp, "window.refusingFinish = false;");
    await physicalClick(cdp, start);
    // The button goes at the click, before its discard; the session's composer shows once the Start began.
    await waitFor(cdp, visible("[data-composer-attach]"), 8_000, "The Start did not begin");
    assertEqual(
      JSON.stringify(await stored(cdp)),
      '{"staged":false,"marked":false}',
      "The stage and marker after the Start's discard",
    );
  });
  // Another connection's upgrade closes the page's kept-session database: Clear decides by the scope's import markers,
  // and clears only where its scan finds none.
  for (const markers of ["none", "marked", "refusedScan"])
    await inFreshProfile(debugPort, async (cdp) => {
      await navigate(cdp, `${origin}/player/?package=saved-photo`);
      await waitFor(cdp, offers("Start"));
      const marker = `player-storage-import:${JSON.stringify([scope, "e".repeat(32)])}`;
      if (markers === "marked")
        await evaluate(cdp, `localStorage.setItem(${JSON.stringify(marker)}, '1');`);
      // The scan of the stored names is refused; reads and writes of named items go on.
      if (markers === "refusedScan")
        await evaluate(
          cdp,
          `Storage.prototype.key = function () { throw new DOMException('The storage cannot be read.', 'SecurityError'); };`,
        );
      const head = `return localStorage.getItem(${JSON.stringify(`player-storage-head:${JSON.stringify(scope)}`)});`;
      const before = await evaluate(cdp, head);
      assertEqual(
        await evaluate(
          cdp,
          `return indexedDB.databases().then((found) => new Promise((resolve, reject) => {
            const { version } = found.find((database) => database.name === 'teasescript-kept-sessions');
            const open = indexedDB.open('teasescript-kept-sessions', version + 1);
            open.onsuccess = () => { open.result.close(); resolve('upgraded'); };
            open.onerror = () => reject(open.error);
            open.onblocked = () => resolve('blocked');
          }));`,
        ),
        "upgraded",
        "Another connection's upgrade of the kept-session database",
      );
      await physicalClick(cdp, "[data-settings-trigger]");
      await waitFor(
        cdp,
        `document.querySelector('[data-clear-saved-data]')?.disabled === false`,
        15_000,
      );
      await physicalClick(cdp, "[data-clear-saved-data]");
      await waitFor(cdp, `!!document.querySelector('[data-clear-saved-data-confirm]')`);
      await physicalClick(cdp, "[data-clear-saved-data-confirm]");
      const cleared = markers === "none";
      const said = cleared
        ? "This Tease's saved data was cleared."
        : "Could not clear this Tease's saved data.";
      await waitFor(
        cdp,
        `document.querySelector('[data-player-setting="saved-data"]')?.textContent.includes(${JSON.stringify(said)})`,
        8_000,
        `Clear after the upgrade did not say: ${said}`,
      );
      assertEqual((await evaluate(cdp, head)) === before, !cleared, "The head Clear left");
    });
}

// A session of generated code (`ask` on its package address) exported at its button in one fresh
// profile and imported in another: Continue there shows the transcript and goes on to the end. `origin` serves `ask`'s
// development package with its generated build.
export async function generatedSessionTransferScenario(debugPort, origin, profile) {
  const downloads = join(profile, "generated-session-downloads");
  await mkdir(downloads, { recursive: true });
  const address = `${origin}/player/?package=ask`;
  const start = "[data-session-activation] button";
  const control = (label) =>
    `[...document.querySelectorAll('[data-foreground-controls] button')].find((button) => button.textContent.trim() === '${label}')`;
  const file = await inFreshProfile(debugPort, async (cdp) => {
    await cdp.call("Page.setDownloadBehavior", { behavior: "allow", downloadPath: downloads });
    await navigate(cdp, address);
    await waitFor(cdp, `document.querySelector('${start}')?.textContent.trim() === 'Start'`);
    await physicalClick(cdp, start);
    await waitFor(cdp, visible("[data-composer-input]"), 8_000, "The name was not asked");
    await typeInto(cdp, "[data-composer-input]", "Ada");
    await physicalClick(cdp, ".composer-send");
    await waitFor(cdp, `!!${control("Continue")}`, 8_000, "The button did not show");
    await physicalClick(cdp, "[data-settings-trigger]");
    await physicalClick(cdp, "[data-export-saved-data]");
    await waitFor(
      cdp,
      `document.querySelector('[data-export-kind-session]:not([aria-disabled])') !== null`,
    );
    await physicalClick(cdp, "[data-export-kind-session]");
    await waitFor(
      cdp,
      `!!document.querySelector('[data-export-session]') && !!document.querySelector('[data-export-download]')`,
      8_000,
      "The session export offered no download",
    );
    return downloadExport(cdp, downloads, "The session export");
  });
  await inFreshProfile(debugPort, async (cdp) => {
    await navigate(cdp, address);
    await waitFor(cdp, `document.querySelector('${start}')?.textContent.trim() === 'Start'`);
    await physicalClick(cdp, "[data-settings-trigger]");
    await waitFor(
      cdp,
      `document.querySelector('[data-import-saved-data]')?.disabled === false`,
      8_000,
    );
    await physicalClick(cdp, "[data-import-saved-data]");
    await waitFor(cdp, `!!document.querySelector('[data-saved-data-import]')`);
    await setInputFiles(cdp, "[data-import-file]", [file]);
    await waitFor(
      cdp,
      `!!document.querySelector('[data-import-session-review]')`,
      8_000,
      "The session file was not reviewed",
    );
    await physicalClick(cdp, "[data-import-confirm]");
    await waitFor(
      cdp,
      `document.body.innerText.includes("Session imported.")`,
      8_000,
      "The session import did not finish",
    );
    for (const dialog of ["[data-saved-data-import]", "[data-player-settings]"]) {
      await pressEscape(cdp);
      await waitFor(cdp, `!document.querySelector(${JSON.stringify(dialog)})`);
    }
    await waitFor(
      cdp,
      `document.querySelector('${start}')?.textContent.trim() === 'Continue'`,
      8_000,
      "The imported session is not offered to continue",
    );
    await physicalClick(cdp, start);
    await waitFor(
      cdp,
      `!!${control("Continue")} && [...document.querySelectorAll('.transcript-entry')].some((entry) => entry.textContent.includes('Ada'))`,
      8_000,
      "Continue did not go on with the imported session's transcript and button",
    );
    await physicalClickOn(cdp, control("Continue"), "the Continue button");
    await waitFor(cdp, `!!${control("right")}`, 8_000, "The choice did not show");
    await physicalClickOn(cdp, control("right"), "the right choice");
    await waitFor(
      cdp,
      `!!document.querySelector('[data-session-end-dialog]')`,
      8_000,
      "The imported session did not go on to its end",
    );
  });
}

// A session of generated code (`storage-default-waits` on its package address) that asks for a
// level and saves it, played to its end and then again in the same profile, where the saved level shows without the
// ask; its saved data, exported there and imported into a fresh profile, does the same. `origin` serves its package with
// its generated build.
export async function generatedStoragePlayScenario(debugPort, origin, profile) {
  const downloads = join(profile, "generated-storage-downloads");
  await mkdir(downloads, { recursive: true });
  const address = `${origin}/player/?package=storage-default-waits`;
  const start = "[data-session-activation] button";
  // Each message's text, without its speaker's name.
  const said = `[...document.querySelectorAll('.transcript-entry [data-slot="bubble-content"]')].map((bubble) => {
    const text = bubble.cloneNode(true);
    for (const label of text.querySelectorAll('[data-slot="message-header"], .sr-only')) label.remove();
    return text.textContent.trim();
  })`;
  // Starts the play and waits for its end dialog: the saved level and the slow default's value show, and no ask.
  const playsSaved = async (cdp, what) => {
    await navigate(cdp, address);
    await waitFor(cdp, `document.querySelector('${start}')?.textContent.trim() === 'Start'`);
    await physicalClick(cdp, start);
    await waitFor(
      cdp,
      `!!document.querySelector('[data-session-end-dialog]')`,
      8_000,
      `${what} did not go on to its end`,
    );
    assertEqual(JSON.stringify(await value(cdp, said)), '["7","5"]', `${what}: its messages`);
  };
  const file = await inFreshProfile(debugPort, async (cdp) => {
    await cdp.call("Page.setDownloadBehavior", { behavior: "allow", downloadPath: downloads });
    await navigate(cdp, address);
    await waitFor(cdp, `document.querySelector('${start}')?.textContent.trim() === 'Start'`);
    await physicalClick(cdp, start);
    await waitFor(cdp, visible("[data-composer-input]"), 8_000, "The level was not asked");
    await typeInto(cdp, "[data-composer-input]", "7");
    await physicalClick(cdp, ".composer-send");
    await waitFor(
      cdp,
      `!!document.querySelector('[data-session-end-dialog]')`,
      8_000,
      "The first play did not go on to its end",
    );
    await playsSaved(cdp, "The second play");
    await pressEscape(cdp);
    await waitFor(cdp, `!document.querySelector('[data-session-end-dialog]')`);
    await physicalClick(cdp, "[data-settings-trigger]");
    await physicalClick(cdp, "[data-export-saved-data]");
    await waitFor(
      cdp,
      `!!document.querySelector('[data-export-file-name]')`,
      8_000,
      "The export offered no download",
    );
    const path = await downloadExport(cdp, downloads, "The saved data");
    // The package's scope holds the level.
    const exported = JSON.parse(gunzipSync(await readFile(path)).toString("utf8"));
    assertEqual(
      JSON.stringify(
        exported.scripts?.find(
          (script) => script.scope === "development-package:storage-default-waits",
        )?.entries,
      ),
      '[{"key":"level","value":7}]',
      "The saved data of the package's scope",
    );
    return path;
  });
  await inFreshProfile(debugPort, async (cdp) => {
    await navigate(cdp, address);
    await waitFor(cdp, `document.querySelector('${start}')?.textContent.trim() === 'Start'`);
    await physicalClick(cdp, "[data-settings-trigger]");
    await waitFor(
      cdp,
      `document.querySelector('[data-import-saved-data]')?.disabled === false`,
      8_000,
    );
    await physicalClick(cdp, "[data-import-saved-data]");
    await waitFor(cdp, `!!document.querySelector('[data-saved-data-import]')`);
    await setInputFiles(cdp, "[data-import-file]", [file]);
    await waitFor(
      cdp,
      `!!document.querySelector('[data-import-confirm]')`,
      8_000,
      "The saved data was not reviewed",
    );
    await physicalClick(cdp, "[data-import-confirm]");
    await waitFor(
      cdp,
      `document.body.innerText.includes("Saved data imported.")`,
      8_000,
      "The import did not finish",
    );
    await playsSaved(cdp, "The play after the import");
  });
}

// A script error in the default build with the Debug menu off: the stop dialog opens by itself, with where the script
// stopped under Technical details only. On the package address, which plays generated code, the dialog offers neither
// Open in Debug nor a debug export, and Settings offers the Debug menu, off, and no debug export.
export async function debugExportScenario(cdp, origin, profile) {
  const picture = join(profile, "debug-picture.png");
  await writeFile(picture, solidPng(20, 10, [40, 90, 200]));
  const answer = "Ada-private-answer";
  await setViewport(cdp, 1440, 900);
  await failOn(cdp, `${origin}/player/?package=debug-failure`, answer, picture);
  assertEqual(
    await value(
      cdp,
      `!!document.querySelector('[data-session-error-export], [data-session-error-debug]')`,
    ),
    false,
    "The package address's stop dialog offers Open in Debug or a debug export with the Debug menu off",
  );
  await pressEscape(cdp);
  await waitFor(cdp, `!document.querySelector('[data-session-error-dialog]')`);
  await physicalClick(cdp, "[data-settings-trigger]");
  await waitFor(cdp, `!!document.querySelector('[data-player-setting="testing"]')`);
  assertEqual(
    await value(
      cdp,
      `[document.querySelector('[data-player-setting="debug-menu"]')?.getAttribute('aria-checked') ?? null, !!document.querySelector('[data-player-setting="debug-export"]')].join(' ')`,
    ),
    "false false",
    "The package address's Settings offer the Debug menu, off, and no debug export",
  );
}

/**
 * Plays `debug-failure` at `address` to its script error: the name `answer`, then the photo at `picture`; the stop
 * dialog then says where the script stopped under Technical details only.
 */
async function failOn(cdp, address, answer, picture) {
  await navigate(cdp, address);
  await waitFor(cdp, `!!document.querySelector('[data-session-activation] button')`);
  await physicalClick(cdp, "[data-session-activation] button");
  await waitFor(
    cdp,
    `document.querySelector('[data-composer-input]')?.placeholder === 'Your name'`,
  );
  await focusSeen(cdp, `document.querySelector('[data-composer-input]')`);
  await cdp.call("Input.insertText", { text: answer });
  await physicalClick(cdp, ".composer-send");
  await waitFor(
    cdp,
    visible("[data-composer-attach]"),
    8_000,
    "The image request offered no paperclip",
  );
  await openPicker(cdp);
  await setInputFiles(cdp, "[data-composer-file]", [picture]);
  await useImage(cdp);
  await waitFor(
    cdp,
    `document.querySelector('[data-session-error-dialog]')?.getAttribute('data-stop') === 'script'`,
    8_000,
    "The stop dialog did not open",
  );
  await physicalClick(cdp, "[data-session-error-technical-toggle]");
  await waitFor(
    cdp,
    `document.querySelector('[data-session-error-location]')?.textContent.trim() === 'main.tease, line 10' && !/main\\.tease|line 10/.test(document.querySelector('[data-session-error-summary]')?.textContent ?? 'main.tease')`,
    5_000,
    "The stop dialog did not say where the script stopped under Technical details only",
  );
}

/**
 * The rewind history databases pages left in the browser's IndexedDB: the sweep the engine's host runs at its start
 * deletes a leftover at once and one another connection holds open once that closes it, and spares a database it did not
 * name.
 */
export async function debugHistoryStorageScenario(cdp, origin) {
  await navigate(cdp, `${origin}/`);
  const result = await evaluate(
    cdp,
    `return (async () => {
      const spill = await import(${JSON.stringify(`${origin}${DEBUG_HISTORY_MODULE_URL}`)});
      const prefix = "teasescript-debug-history-";
      const names = async () => (await indexedDB.databases()).map((info) => info.name);
      const open = (name) =>
        new Promise((resolve, reject) => {
          const request = indexedDB.open(name, 1);
          request.onupgradeneeded = () => request.result.createObjectStore("snapshots");
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error);
        });
      const pause = () => new Promise((resolve) => setTimeout(resolve, 300));
      const stale = prefix + crypto.randomUUID();
      (await open(stale)).close();
      const held = prefix + crypto.randomUUID();
      const heldConnection = await open(held);
      const unrelated = "teasescript-smoke-unrelated";
      (await open(unrelated)).close();
      await spill.sweepDebugHistories();
      await pause();
      const afterSweep = await names();
      const heldWrites = await new Promise((resolve) => {
        const transaction = heldConnection.transaction("snapshots", "readwrite");
        transaction.objectStore("snapshots").put("kept", 1);
        transaction.oncomplete = () => resolve(true);
        transaction.onerror = transaction.onabort = () => resolve(false);
      });
      heldConnection.close();
      await pause();
      const afterClosed = await names();
      indexedDB.deleteDatabase(unrelated);
      return { stale, held, unrelated, afterSweep, heldWrites, afterClosed };
    })()`,
  );
  const { stale, held, unrelated, afterSweep, afterClosed } = result;
  if (
    afterSweep.includes(stale) ||
    !afterSweep.includes(held) ||
    !result.heldWrites ||
    afterClosed.includes(held) ||
    !afterClosed.includes(unrelated)
  )
    throw new Error(`Debug history IndexedDB sweep: ${JSON.stringify(result)}`);
}
