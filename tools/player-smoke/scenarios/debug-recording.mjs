// The Playroom browser smoke's Debug recording (docs/DEBUGGER.md "Recording", #3040) on `debug-random`'s "Sites": one
// recording from every Start and Continue, held by its page and swept once no page holds it; its committed prefix; a
// refused write stopping it with a notice only Debug shows, withdrawn by the next recording; a clear of the script's
// saved data deleting its recordings and no other script's; and a package's development preview recording too.
import {
  delay,
  evaluate,
  navigate,
  physicalClick,
  physicalClickOn,
  pressEscape,
  setViewport,
  value,
  visible,
  waitFor,
  waitUntil,
} from "../driver.mjs";

const START = "[data-session-start]";
const ROWS = `[...document.querySelectorAll('.transcript-entry')].map((entry) => entry.textContent.trim())`;
const button = (label, root = "document") =>
  `[...${root}.querySelectorAll('[data-foreground-controls] button')].find((button) => button.textContent.trim() === ${JSON.stringify(label)})`;
const STOPPED = "Debug recording stopped.";
const NOTICE_SHOWN = `document.body.innerText.includes(${JSON.stringify(STOPPED)})`;

/**
 * Each recording of the origin, by name, as the page function `project` makes it of `{ name, held, head, rows }`:
 * whether a page holds it, its `head` store's entry `key` and its wire rows.
 */
export const recordingsRead = (key, project) => `return (async () => {
  const names = (await indexedDB.databases()).map((d) => d.name).filter((n) => n.startsWith('teasescript-recording-')).sort();
  const held = (await navigator.locks.query()).held.map((lock) => lock.name);
  const done = (request) => new Promise((ok) => { request.onsuccess = () => ok(request.result); request.onerror = () => ok(null); });
  const recordings = [];
  for (const name of names) {
    // A recording deleted after the listing is not made again by this open.
    const db = await new Promise((ok) => { const r = indexedDB.open(name); r.onupgradeneeded = () => r.transaction.abort(); r.onsuccess = () => ok(r.result); r.onerror = () => ok(null); });
    if (db === null) continue;
    const rows = await done(db.transaction('wire').objectStore('wire').getAll());
    const head = await done(db.transaction('head').objectStore('head').get(${JSON.stringify(key)}));
    db.close();
    recordings.push((${project})({ name, held: held.includes(name), head, rows }));
  }
  return recordings;
})()`;
// Each recording's name, whether a page holds it, its script, its rows, and the end of its dense prefix.
const RECORDINGS = recordingsRead(
  "head",
  `({ name, held, head, rows }) => {
    let prefix = 0;
    while (rows[prefix]?.ordinal === prefix + 1) prefix += 1;
    return {
      name, held, scope: head?.scope ?? null, rows: rows.length, prefix,
      requests: rows.filter((row) => row.kind === 'request').length, replies: rows.filter((row) => row.kind === 'reply').length,
    };
  }`,
);
const recordings = (cdp) => evaluate(cdp, RECORDINGS);
const heldOne = async (cdp) => {
  const held = (await recordings(cdp)).filter((recording) => recording.held);
  return held.length === 1 ? held[0] : null;
};

function expect(condition, what, seen) {
  if (!condition) throw new Error(`${what}: ${JSON.stringify(seen)}`);
}

async function press(cdp, expression, what) {
  await waitFor(cdp, `!!${expression}`, 15_000, what);
  await physicalClickOn(cdp, expression, what);
}
async function again(cdp, turn) {
  await press(cdp, button("Again"), `Again before site ${turn}`);
  await waitFor(
    cdp,
    `${ROWS}.some((row) => row.includes('site ${turn}: '))`,
    15_000,
    `site ${turn}`,
  );
}
/** Starts "Sites", again where a click comes while a closing dialog still takes it. */
async function startSites(cdp) {
  await waitFor(cdp, visible(START), 15_000, "the start page");
  const waiting = `${visible(START)} && !${button("Sites")}`;
  for (let attempt = 0; attempt < 5 && (await value(cdp, waiting)); attempt += 1) {
    await waitFor(cdp, takesClick(START), 15_000, "Start taking the click");
    await physicalClick(cdp, START);
    await delay(1_000);
  }
  await press(cdp, button("Sites"), "Sites");
  await waitFor(cdp, `${ROWS}.some((row) => row.includes('site 1: '))`, 15_000, "site 1");
}
/** Presses Again until the session ends: a room change may still hold input when the press comes. */
async function toTheEnd(cdp) {
  const ends = `!!document.querySelector('[data-session-end-dialog]')`;
  for (let attempt = 0; attempt < 12 && !(await value(cdp, ends)); attempt += 1) {
    if (await value(cdp, `!!${button("Again")}`))
      await physicalClickOn(cdp, button("Again"), "Again");
    await delay(1_000);
  }
  await waitFor(cdp, ends, 15_000, "the end");
}
/** Opens Settings, again where a click comes while a closing dialog still takes it. */
export async function openSettings(cdp) {
  if (!(await value(cdp, visible("[data-settings-trigger]"))))
    await physicalClick(cdp, "[data-player-top-bar] [data-sidebar=trigger]");
  const open = `!!document.querySelector('[data-player-settings]')`;
  for (let attempt = 0; attempt < 5 && !(await value(cdp, open)); attempt += 1) {
    await waitFor(cdp, takesClick("[data-settings-trigger]"), 15_000, "Settings taking the click");
    await physicalClick(cdp, "[data-settings-trigger]");
    await delay(1_000);
  }
  await waitFor(cdp, open, 8_000, "Settings");
}

/** Whether the element `selector` matches is what a press at its centre reaches, as no closing dialog covers it. */
export const takesClick = (selector) => `(() => {
  const target = document.querySelector(${JSON.stringify(selector)});
  if (target === null) return false;
  const box = target.getBoundingClientRect();
  const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
  return hit !== null && target.contains(hit);
})()`;

/** Turns Settings' Debug menu on, which goes on in the debug room. */
export async function debugMenuOn(cdp) {
  await openSettings(cdp);
  await waitFor(cdp, visible('[data-player-setting="debug-menu"]'));
  await physicalClick(cdp, '[data-player-setting="debug-menu"]');
  await waitFor(
    cdp,
    `document.querySelector('[data-player-setting="debug-menu"]')?.getAttribute('aria-checked') === 'true'`,
  );
  await pressEscape(cdp);
}

export async function debugRecordingScenario(cdp, origin) {
  await setViewport(cdp, 1440, 900);
  const normal = `${origin}/player/?package=debug-random`;
  await navigate(cdp, normal);

  // A Start in the normal room with Debug off records: one recording, held by this page, its rows a dense prefix of
  // requests and their replies.
  await startSites(cdp);
  for (const turn of [2, 3]) await again(cdp, turn);
  await delay(500);
  const first = await heldOne(cdp);
  expect(
    first !== null &&
      first.scope === "development-package:debug-random" &&
      first.prefix === first.rows &&
      first.requests > 0 &&
      first.replies > 0,
    "A Start records one held recording, a dense prefix of the wire",
    await recordings(cdp),
  );

  // A write the browser refuses stops the recording: play goes on, and "Recording stopped" does not show in normal
  // play. Not for quota, which would delete the recording (debugRecordingStorage).
  await evaluate(
    cdp,
    `const make = (window.__nativeTransaction = IDBDatabase.prototype.transaction);
    IDBDatabase.prototype.transaction = function (stores, mode, ...rest) {
      if ([stores].flat().includes("wire") && mode === "readwrite" && this.name.startsWith("teasescript-recording-"))
        throw new DOMException("The transaction was refused.", "UnknownError");
      return make.call(this, stores, mode, ...rest);
    };`,
  );
  await again(cdp, 4);
  await delay(1_000);
  // The page goes on with its next recordings, which the browser does not refuse.
  await evaluate(cdp, "IDBDatabase.prototype.transaction = window.__nativeTransaction");
  expect(!(await value(cdp, NOTICE_SHOWN)), "Recording stopped shows in normal play", first);

  // The Debug menu on goes on in the debug room with the same recording, where the notice shows.
  await debugMenuOn(cdp);
  await waitFor(
    cdp,
    `new URL(location.href).searchParams.get('room') === 'debug'`,
    15_000,
    "the debug room",
  );
  await waitFor(cdp, NOTICE_SHOWN, 10_000, "Recording stopped in the debug room");
  expect(
    (await heldOne(cdp))?.name === first.name,
    "Debug on keeps the recording",
    await recordings(cdp),
  );

  // A session that ended keeps its recording; the page's next Start begins another, which withdraws the notice and
  // deletes the one the page let go.
  await toTheEnd(cdp);
  await physicalClick(cdp, "[data-session-end-close]");
  await waitFor(cdp, visible(START), 15_000, "the debug room's start page");
  expect(
    (await heldOne(cdp))?.name === first.name,
    "An ended session's page holds its recording",
    await recordings(cdp),
  );
  await startSites(cdp);
  await delay(500);
  const fresh = await recordings(cdp);
  expect(
    fresh.length === 1 && fresh[0].held && fresh[0].name !== first.name,
    "A Start deletes the recordings no page holds",
    fresh,
  );
  expect(!(await value(cdp, NOTICE_SHOWN)), "A new recording withdraws Recording stopped", fresh);

  // An ended session's recording stays after a reload, until the next Start.
  await toTheEnd(cdp);
  await cdp.call("Page.reload");
  await waitFor(cdp, visible(START), 15_000, "the debug room's start page after a reload");
  const afterEnd = await recordings(cdp);
  expect(
    afterEnd.length === 1 && afterEnd[0].name === fresh[0].name && !afterEnd[0].held,
    "An ended session's recording stays",
    afterEnd,
  );
  await startSites(cdp);
  await delay(500);
  const next = await recordings(cdp);
  expect(
    next.length === 1 && next[0].held && next[0].name !== fresh[0].name,
    "A Start after a reload deletes the recording no page holds",
    next,
  );

  // Another page of the origin records another script: both are held while both pages are open; then that page's stays,
  // unheld.
  await evaluate(
    cdp,
    `const frame = document.createElement('iframe'); frame.id = 'other-page'; frame.style.cssText = 'width:900px;height:700px'; frame.src = ${JSON.stringify(`${origin}/player/?package=rewind`)}; document.body.append(frame);`,
  );
  const inFrame = `document.getElementById('other-page')?.contentDocument`;
  await waitFor(
    cdp,
    `${inFrame}?.querySelector('${START}')?.textContent.trim() === 'Start'`,
    20_000,
    "the other page's Start",
  );
  await evaluate(cdp, `${inFrame}.querySelector('${START}').click()`);
  await waitFor(cdp, `!!${button("Red", inFrame)}`, 15_000, "the other page's session");
  await waitUntil(
    cdp,
    async () => (await recordings(cdp)).filter((recording) => recording.held).length === 2,
    10_000,
    "Two pages do not hold two recordings",
  );
  await evaluate(cdp, `document.getElementById('other-page').remove()`);
  await waitUntil(
    cdp,
    async () => (await recordings(cdp)).filter((recording) => recording.held).length === 1,
    10_000,
    "The other page's lock was not released",
  );

  // Clearing this script's saved data deletes its recordings, the ended one this page holds included, and no other
  // script's.
  await toTheEnd(cdp);
  await physicalClick(cdp, "[data-session-end-close]");
  await waitFor(cdp, visible(START), 15_000, "the start page before the clear");
  expect(
    (await heldOne(cdp)) !== null,
    "The ended session's page holds its recording",
    await recordings(cdp),
  );
  await openSettings(cdp);
  await waitFor(
    cdp,
    `document.querySelector('[data-clear-saved-data]')?.disabled === false`,
    15_000,
    "Clear saved data",
  );
  await physicalClick(cdp, "[data-clear-saved-data]");
  await waitFor(cdp, `!!document.querySelector('[data-clear-saved-data-confirm]')`);
  await physicalClick(cdp, "[data-clear-saved-data-confirm]");
  await waitFor(
    cdp,
    `document.querySelector('[data-player-setting="saved-data"]')?.textContent.includes("This Tease's saved data was cleared.")`,
  );
  const cleared = await recordings(cdp);
  expect(
    cleared.length === 1 && cleared[0].scope === "development-package:rewind",
    "A clear deletes this script's recordings and no other script's",
    cleared,
  );

  // The development preview of a package records its sessions too: its Start begins a recording and sweeps the rest.
  await navigate(cdp, `${origin}/player/?package=rewind&dev`);
  await waitFor(
    cdp,
    `document.querySelector('${START}')?.textContent.trim() === 'Start'`,
    20_000,
    "the preview's Start",
  );
  await physicalClick(cdp, START);
  await waitFor(cdp, `!!${button("Red")}`, 15_000, "the preview's session");
  await waitUntil(
    cdp,
    async () => {
      const now = await recordings(cdp);
      return (
        now.length === 1 &&
        now[0].held &&
        now[0].scope === "development-package:rewind" &&
        now[0].name !== cleared[0].name
      );
    },
    10_000,
    "The preview's Start did not record",
  );
}
