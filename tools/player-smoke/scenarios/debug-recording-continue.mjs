// The Playroom browser smoke's Continue in Debug's recording (docs/DEBUGGER.md "Recording", design round 6, #3040
// comments 68207 and 68209), on `debug-random`'s "Sites" in the normal room: a reload's Continue goes on in its keep's
// recording where the keep's cut is its end; copies it through an older cut, or out of a stopped one, into a new one;
// roots a new one at the kept save where the rows do not give the cut; starts its own where another page holds the
// recording; after a lost Worker, the Playroom's own restart goes on from the last kept point in this page's own; and a
// Continue a Start replaced lets its recording go, which a Clear then deletes.
import {
  addInitScript,
  delay,
  evaluate,
  navigate,
  physicalClick,
  physicalClickOn,
  pressEscape,
  removeInitScript,
  setViewport,
  value,
  visible,
  waitFor,
  waitUntil,
} from "../driver.mjs";
import { ENGINES, loseEngines, recordEngine } from "../engine-loss.mjs";
import { debugMenuOn, openSettings, recordingsRead } from "./debug-recording.mjs";

const START = "[data-session-start]";
const ROWS = `[...document.querySelectorAll('.transcript-entry')].map((entry) => entry.textContent.trim())`;
const button = (label, root = "document") =>
  `[...${root}.querySelectorAll('[data-foreground-controls] button')].find((button) => button.textContent.trim() === ${JSON.stringify(label)})`;

// Each recording of the origin: its name, whether a page holds it, its journal's end (`head`) and its rows.
const RECORDINGS = recordingsRead("end", "(recording) => recording");
const recordings = (cdp) => evaluate(cdp, RECORDINGS);
const heldOnes = async (cdp) => (await recordings(cdp)).filter((recording) => recording.held);

/** Opens `url` keeping the origin's databases, unlike the driver's `navigate`, which starts a visit without them. */
export async function visit(cdp, url) {
  const response = await cdp.call("Page.navigate", { url });
  if (response?.result?.errorText) throw new Error(response.result.errorText);
  await waitFor(
    cdp,
    `document.readyState === "complete" && location.href === ${JSON.stringify(url)}`,
    30_000,
    url,
  );
}

/** Changes recording `name` from a page of the origin with no Playroom: `change` runs with its database `db`. */
async function change(cdp, origin, name, change) {
  await visit(cdp, `${origin}/src/text-hash.js`);
  await evaluate(
    cdp,
    `return (async () => {
      const db = await new Promise((ok, fail) => { const r = indexedDB.open(${JSON.stringify(name)}); r.onsuccess = () => ok(r.result); r.onerror = () => fail(r.error); });
      const sha = async (text) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)))].map((b) => b.toString(16).padStart(2, "0")).join("");
      const done = (request) => new Promise((ok, fail) => { request.onsuccess = () => ok(request.result); request.onerror = () => fail(request.error); });
      await (${change})(db, sha, done);
      db.close();
    })()`,
  );
}

// A row of an unanswered attempt after the recording's end, with the journal's end after it: the end the keep names is
// older.
const TAIL = `async (db, sha, done) => {
  const head = await done(db.transaction("head").objectStore("head").get("end"));
  const row = { ordinal: head.ordinal + 1, connection: "tail", kind: "request", id: 1, posted: false, message: null };
  const json = JSON.stringify(row);
  const prefix = await sha(head.prefix + "\\n" + json);
  const writing = db.transaction(["wire", "head"], "readwrite");
  writing.objectStore("wire").add(row);
  writing.objectStore("head").put({ ...head, ordinal: row.ordinal, prefix, units: head.units + json.length }, "end");
  await new Promise((ok) => (writing.oncomplete = ok));
}`;
// The recording's end marked stopped, as a stop past its budget leaves it.
const STOPPED = `async (db, sha, done) => {
  const head = await done(db.transaction("head").objectStore("head").get("end"));
  const writing = db.transaction("head", "readwrite");
  writing.objectStore("head").put({ ...head, stopped: true }, "end");
  await new Promise((ok) => (writing.oncomplete = ok));
}`;
// Each recorded capture holds another save than the one kept: no cut is the reply that captured the kept save.
const ALTERED = `async (db, sha, done) => {
  const rows = await done(db.transaction("wire").objectStore("wire").getAll());
  const writing = db.transaction("wire", "readwrite");
  for (const row of rows)
    if (typeof row.reply?.result?.snapshotJson === "string")
      writing.objectStore("wire").put({ ...row, reply: { ...row.reply, result: { ...row.reply.result, snapshotJson: row.reply.result.snapshotJson + " " } } });
  await new Promise((ok) => (writing.oncomplete = ok));
}`;
// The recording's first row changed, its head, ordinals and capture left as they were: its rows no longer give the cut.
const EARLIER = `async (db, sha, done) => {
  const [row] = await done(db.transaction("wire").objectStore("wire").getAll());
  const writing = db.transaction("wire", "readwrite");
  writing.objectStore("wire").put({ ...row, changed: true });
  await new Promise((ok) => (writing.oncomplete = ok));
}`;

// The save the page keeps for `debug-random`.
const KEPT_SAVE = `return (async () => {
  const db = await new Promise((ok, fail) => { const r = indexedDB.open('teasescript-kept-sessions'); r.onsuccess = () => ok(r.result); r.onerror = () => fail(r.error); });
  const rows = await new Promise((ok) => { const r = db.transaction('sessions').objectStore('sessions').getAll(); r.onsuccess = () => ok(r.result); });
  db.close();
  return rows.find((row) => String(row.scope).includes('debug-random'))?.snapshotJson ?? null;
})()`;

// The kept session of `debug-random` with its link removed, as a keep before any recording leaves it.
const UNLINKED = `return (async () => {
  const db = await new Promise((ok, fail) => { const r = indexedDB.open('teasescript-kept-sessions'); r.onsuccess = () => ok(r.result); r.onerror = () => fail(r.error); });
  const rows = await new Promise((ok) => { const r = db.transaction('sessions').objectStore('sessions').getAll(); r.onsuccess = () => ok(r.result); });
  const row = rows.find((each) => String(each.scope).includes('debug-random'));
  delete row.recording;
  const writing = db.transaction('sessions', 'readwrite');
  writing.objectStore('sessions').put(row);
  await new Promise((ok) => (writing.oncomplete = ok));
  db.close();
})()`;

// The cut `debug-random`'s kept session names, or `null`.
const KEPT_LINK = KEPT_SAVE.replace("?.snapshotJson ?? null", "?.recording ?? null");

/**
 * A fault planted before the page loads, at the first row transaction of a recording: `refuse` throws it, `hold` keeps
 * its commit from the page until `window.__smokeRelease()`.
 */
const firstWrite = (fault) => `{
  window.__smokeRelease = null;
  window.__smokeFault = null;
  const transaction = IDBDatabase.prototype.transaction;
  const complete = Object.getOwnPropertyDescriptor(IDBTransaction.prototype, 'oncomplete');
  IDBDatabase.prototype.transaction = function (stores, mode, ...rest) {
    const first = mode === 'readwrite' && this.name.startsWith('teasescript-recording-') && [stores].flat().includes('wire') && window.__smokeFault === null;
    if (first) window.__smokeFault = this.name;
    if (first && ${JSON.stringify(fault)} === 'refuse') throw new DOMException('Refused by the smoke', 'UnknownError');
    const made = transaction.call(this, stores, mode, ...rest);
    if (first && ${JSON.stringify(fault)} === 'hold')
      Object.defineProperty(made, 'oncomplete', { set(callback) { complete.set.call(this, (event) => { window.__smokeRelease = () => callback.call(this, event); }); } });
    return made;
  };
}`;

function expect(condition, what, seen) {
  if (!condition) throw new Error(`${what}: ${JSON.stringify(seen)?.slice(0, 2_000)}`);
}

async function again(cdp, turn, root = "document") {
  await waitFor(cdp, `!!${button("Again", root)}`, 15_000, `Again before site ${turn}`);
  await physicalClickOn(cdp, button("Again", root), `Again before site ${turn}`);
  await waitFor(
    cdp,
    `${ROWS}.some((row) => row.includes('site ${turn}: '))`,
    15_000,
    `site ${turn}`,
  );
}

/**
 * Opens the normal room, which offers Continue, and clicks it once the recording its keep names had the moment it takes
 * to open, as a player's click has.
 */
async function continueAt(cdp, normal) {
  await visit(cdp, normal);
  await waitFor(
    cdp,
    `document.querySelector('${START}')?.textContent.includes('Continue')`,
    15_000,
    "Continue",
  );
  await delay(300);
  await physicalClick(cdp, START);
}

const rowsOf = (recording) => recording.rows.map((row) => JSON.stringify(row));

/** A fresh visit of the normal room played to its second site ("Sites", then Again); the recording a page holds then. */
async function playSitesToSecond(cdp, normal) {
  await navigate(cdp, normal);
  await waitFor(cdp, visible(START), 15_000, "the start page");
  await physicalClick(cdp, START);
  await waitFor(cdp, `!!${button("Sites")}`, 15_000, "Sites");
  await physicalClickOn(cdp, button("Sites"), "Sites");
  await waitFor(cdp, `${ROWS}.some((row) => row.includes('site 1: '))`, 15_000, "site 1");
  await again(cdp, 2);
  await delay(800);
  const [held] = await heldOnes(cdp);
  return held;
}

export async function debugRecordingContinueScenario(cdp, origin) {
  await setViewport(cdp, 1440, 900);
  const normal = `${origin}/player/?package=debug-random`;
  const first = await playSitesToSecond(cdp, normal);

  // At its keep's cut, the recording's end, a reload's Continue goes on in it: its rows before stay as they were, a
  // `continue` row names the cut, and the new page's requests come under a connection of its own.
  await continueAt(cdp, normal);
  await again(cdp, 3);
  await delay(800);
  const appended = await heldOnes(cdp);
  const before = rowsOf(first);
  const after = appended.length === 1 ? rowsOf(appended[0]) : [];
  // Rows the first page wrote after it was read come before the Continue's own.
  const at = appended[0]?.rows.findIndex((row) => row.kind === "continue") ?? -1;
  const joint = appended[0]?.rows[at];
  // What the new connection sent before the click comes right after the `continue` row: the restore among it, before
  // the run's binding the click sends.
  const ops = (appended[0]?.rows.slice(at + 1) ?? [])
    .filter((row) => row.kind === "request")
    .map((row) => row.message?.op);
  const restored = ops.indexOf("restoreKept");
  const connections = (rows) =>
    new Set(rows.filter((row) => row.kind === "request").map((row) => row.connection));
  expect(
    appended.length === 1 &&
      appended[0].name === first.name &&
      after.slice(0, before.length).join("\n") === before.join("\n") &&
      at >= before.length &&
      joint.from?.ordinal === at &&
      first.name.endsWith(joint.from.uuid) &&
      restored >= 0 &&
      restored < ops.indexOf("beginRecording") &&
      ![...connections(appended[0].rows.slice(at))].some((id) =>
        connections(appended[0].rows.slice(0, at)).has(id),
      ),
    "A Continue at its keep's cut goes on in that recording",
    {
      first: first?.name,
      appended: appended.map((recording) => [recording.name, recording.rows.length]),
      joint,
      ops: ops.slice(0, 8),
    },
  );

  // An attempt recorded after the keep makes its cut older: the Continue copies the rows through the cut into a new
  // recording and goes on there; the one it copied stays as it was.
  const source = appended[0];
  await change(cdp, origin, source.name, TAIL);
  await continueAt(cdp, normal);
  await again(cdp, 4);
  await delay(800);
  const all = await recordings(cdp);
  const fork = all.find((recording) => recording.held);
  const kept = all.find((recording) => recording.name === source.name);
  // The copy holds the earlier Continue's row too: this Continue's is its last.
  const cut = fork?.rows.filter((row) => row.kind === "continue").at(-1)?.from?.ordinal ?? -1;
  expect(
    fork !== undefined &&
      fork.name !== source.name &&
      kept !== undefined &&
      !kept.held &&
      kept.rows.length >= source.rows.length + 1 &&
      cut > 0 &&
      cut < kept.rows.length &&
      rowsOf(fork).slice(0, cut).join("\n") === rowsOf(kept).slice(0, cut).join("\n") &&
      fork.rows[cut]?.kind === "continue",
    "A Continue at an older cut copies the recording through it",
    {
      cut,
      read: source.rows.length,
      joint: fork?.rows[cut]?.kind,
      all: all.map((recording) => [recording.name, recording.held, recording.rows.length]),
    },
  );

  // A stopped recording takes no more rows, even at its keep's cut: the Continue copies it through the cut.
  await change(cdp, origin, fork.name, STOPPED);
  await continueAt(cdp, normal);
  await again(cdp, 5);
  await delay(800);
  const later = await recordings(cdp);
  const copy = later.find((recording) => recording.held);
  const stopped = later.find((recording) => recording.name === fork.name);
  const through = copy?.rows.filter((row) => row.kind === "continue").at(-1)?.from?.ordinal ?? -1;
  expect(
    copy !== undefined &&
      copy.name !== fork.name &&
      stopped?.head?.stopped === true &&
      !stopped.held &&
      through > 0 &&
      through <= stopped.rows.length &&
      copy.rows[through]?.kind === "continue",
    "A Continue at a stopped recording copies it through the cut",
    {
      through,
      stopped: stopped && [stopped.rows.length, stopped.head],
      all: later.map((recording) => [recording.name, recording.held, recording.rows.length]),
    },
  );

  // A recording whose rows before the cut changed, at its keep's cut otherwise: no append, and no copy either; the
  // Continue roots a recording of its own at the kept save, that very save.
  const save = await evaluate(cdp, KEPT_SAVE);
  await change(cdp, origin, copy.name, EARLIER);
  await continueAt(cdp, normal);
  await again(cdp, 6);
  await delay(800);
  const unproved = await heldOnes(cdp);
  expect(
    unproved.length === 1 &&
      unproved[0].name !== copy.name &&
      unproved[0].rows[0]?.kind === "continue" &&
      unproved[0].rows[0].from === null &&
      typeof save === "string" &&
      unproved[0].rows[0].save === save,
    "A Continue whose rows do not give the cut roots a recording of its own at the kept save",
    unproved.map((recording) => [recording.name, recording.rows[0]?.from, recording.rows.length]),
  );

  // A recording whose cut is not the capture of the kept save: the Continue roots a recording of its own too.
  await change(cdp, origin, unproved[0].name, ALTERED);
  await continueAt(cdp, normal);
  // Without another Again: "Sites" has seven.
  await waitFor(cdp, `!!${button("Again")}`, 15_000, "the continued session");
  await delay(800);
  const rooted = await heldOnes(cdp);
  expect(
    rooted.length === 1 &&
      rooted[0].name !== unproved[0].name &&
      rooted[0].rows[0]?.kind === "continue" &&
      rooted[0].rows[0].from === null,
    "A Continue whose cut is not the kept save's capture roots a recording of its own",
    rooted.map((recording) => [recording.name, recording.rows[0]]),
  );

  // Another page that holds the recording: this page's Continue starts one of its own and leaves that one alone.
  await evaluate(
    cdp,
    `const frame = document.createElement('iframe'); frame.id = 'other-page'; frame.style.cssText = 'width:900px;height:700px'; frame.src = ${JSON.stringify(normal)}; document.body.append(frame);`,
  );
  const inFrame = `document.getElementById('other-page')?.contentDocument`;
  await waitFor(
    cdp,
    `${inFrame}?.querySelector('${START}')?.textContent.includes('Continue')`,
    20_000,
    "the other page's Continue",
  );
  await evaluate(cdp, `${inFrame}.querySelector('${START}').click()`);
  await waitUntil(
    cdp,
    async () => (await heldOnes(cdp)).length === 2,
    10_000,
    "The other page's Continue does not hold a recording of its own",
  );
  const both = await heldOnes(cdp);
  expect(
    both.some((recording) => recording.name === rooted[0].name),
    "The other page's Continue leaves this page's recording alone",
    both.map((recording) => recording.name),
  );
  await evaluate(cdp, `document.getElementById('other-page').remove()`);

  // A lost Worker (`loseEngines`, which fails here if a lost Worker answers): the Playroom's own restart (#5955) goes on
  // from this page's own recording, at its end or in a copy through the cut; either way its `continue` row names the
  // cut, and the rows through the cut are the recording's.
  const workers = await addInitScript(
    cdp,
    `{ const Base = window.Worker; window.Worker = class extends Base { constructor(...args) { super(...args); ${recordEngine("args[0]")} } }; }`,
  );
  await continueAt(cdp, normal);
  await again(cdp, 7);
  await delay(800);
  const [lost] = await heldOnes(cdp);
  // The restart's own `continue` row names the lost recording at a cut none of its rows before the loss named: in the
  // recording itself or in a copy, whose copied rows carry the earlier ones.
  const cutOf = (row) => `${row.from?.uuid}@${row.from?.ordinal}`;
  const cutsBefore = new Set(
    (lost?.rows ?? []).filter((row) => row.kind === "continue").map(cutOf),
  );
  const restartRow = (recording) =>
    recording?.rows.findLast(
      (row) =>
        row.kind === "continue" &&
        lost?.name.endsWith(row.from?.uuid ?? "-") &&
        !cutsBefore.has(cutOf(row)),
    );
  const engines = await value(cdp, ENGINES);
  await loseEngines(cdp);
  await removeInitScript(cdp, workers);
  await waitFor(
    cdp,
    `${ENGINES} > ${engines} && !!${button("Again")} && !document.querySelector('[data-session-error-dialog]')`,
    8_000,
    "the restart by itself",
  );
  let recovered = [];
  let going;
  await waitUntil(
    cdp,
    async () => {
      recovered = await recordings(cdp);
      going = recovered.find((recording) => recording.held);
      return restartRow(going) !== undefined;
    },
    8_000,
    "The restart's Continue row is not recorded",
  );
  const left = recovered.find((recording) => recording.name === lost?.name);
  const continued = restartRow(going);
  const upTo = continued?.from?.ordinal ?? -1;
  expect(
    lost !== undefined &&
      going !== undefined &&
      left !== undefined &&
      lost.name.endsWith(continued?.from?.uuid ?? "-") &&
      upTo > 0 &&
      rowsOf(going).slice(0, upTo).join("\n") === rowsOf(left).slice(0, upTo).join("\n") &&
      (going.name === lost.name || going.rows[upTo]?.kind === "continue"),
    "The restart goes on from this page's recording",
    {
      lost: lost?.name,
      continued,
      all: recovered.map((recording) => [recording.name, recording.held, recording.rows.length]),
    },
  );
}

/**
 * A Continue the debug room's Start replaced lets its recording go, which a Clear deletes; and the Continue's recording
 * where the browser refuses or delays its first write: a new root that cannot write leaves the earlier recording; a
 * keep made while a copy commits names the copy, once the copy committed.
 */
export async function debugRecordingContinueFaultsScenario(cdp, origin) {
  await setViewport(cdp, 1440, 900);
  const normal = `${origin}/player/?package=debug-random`;
  const played = () => playSitesToSecond(cdp, normal);

  await played();
  // A Continue offered, then replaced by the debug room's Start: it lets its recording go, and a Clear deletes it.
  await visit(cdp, normal);
  await waitUntil(
    cdp,
    async () => (await heldOnes(cdp)).length === 1,
    10_000,
    "The offered Continue holds its keep's recording",
  );
  await debugMenuOn(cdp);
  await waitFor(
    cdp,
    `new URL(location.href).searchParams.get('room') === 'debug'`,
    15_000,
    "the debug room",
  );
  await waitFor(
    cdp,
    `document.querySelector('${START}')?.textContent.trim() === 'Start debug session'`,
    15_000,
    "the debug room's Start",
  );
  // The Settings the Debug menu closed is gone before they open again: a closing one still shows its Clear.
  await waitFor(
    cdp,
    `!document.querySelector('[data-player-settings]')`,
    10_000,
    "Settings closed",
  );
  await openSettings(cdp);
  await waitFor(
    cdp,
    `document.querySelector('[data-clear-saved-data]')?.disabled === false`,
    15_000,
    "Clear",
  );
  await physicalClick(cdp, "[data-clear-saved-data]");
  await waitFor(
    cdp,
    `!!document.querySelector('[data-clear-saved-data-confirm]')`,
    10_000,
    "confirm",
  );
  await physicalClick(cdp, "[data-clear-saved-data-confirm]");
  await waitFor(
    cdp,
    `document.querySelector('[data-player-setting="saved-data"]')?.textContent.includes("This Tease's saved data was cleared.")`,
    10_000,
    "This Tease's saved data was cleared",
  );
  const cleared = await recordings(cdp);
  expect(
    cleared.length === 0,
    "A Clear after a Continue the debug room's Start replaced deletes its recordings",
    cleared.map((recording) => [recording.name, recording.held]),
  );

  // A keep without its cut: the Continue roots a new recording, whose first write the browser refuses. The earlier
  // recording stays: the sweep waits for the new one's first commit.
  const earlier = await played();
  await evaluate(cdp, UNLINKED);
  const refusing = await addInitScript(cdp, firstWrite("refuse"));
  await continueAt(cdp, normal);
  await waitFor(cdp, `typeof window.__smokeFault === 'string'`, 10_000, "the refused first write");
  await again(cdp, 3);
  await delay(800);
  await removeInitScript(cdp, refusing);
  const afterRefusal = await recordings(cdp);
  expect(
    afterRefusal.some((recording) => recording.name === earlier?.name && recording.rows.length > 0),
    "A Continue's new recording that cannot write leaves the earlier one",
    afterRefusal.map((recording) => [recording.name, recording.held, recording.rows.length]),
  );

  // A stopped recording at the keep's cut is copied; the copy's first write is held while the session plays and keeps.
  const source = await played();
  await change(cdp, origin, source.name, STOPPED);
  const holding = await addInitScript(cdp, firstWrite("hold"));
  await continueAt(cdp, normal);
  await waitFor(cdp, `typeof window.__smokeRelease === 'function'`, 10_000, "the held copy");
  await again(cdp, 3);
  await delay(800);
  await evaluate(cdp, `window.__smokeRelease()`);
  await delay(800);
  await removeInitScript(cdp, holding);
  const link = await evaluate(cdp, KEPT_LINK);
  const [copy] = await heldOnes(cdp);
  expect(
    copy !== undefined &&
      copy.name !== source?.name &&
      typeof link?.uuid === "string" &&
      copy.name.endsWith(link.uuid) &&
      link.ordinal <= copy.head.ordinal,
    "A keep made while its Continue's copy commits names the copy",
    { link, copy: copy && [copy.name, copy.head] },
  );

  // A Debug keep restored over the Worker a normal session of the same page used: the restore and its reply go to the
  // Continue's recording, after its `continue` row.
  const debugRoom = async (start) => {
    await openSettings(cdp);
    await physicalClick(cdp, '[data-player-setting="debug-menu"]');
    await waitFor(
      cdp,
      `new URL(location.href).searchParams.get('room') === 'debug'`,
      15_000,
      "the debug room",
    );
    await pressEscape(cdp);
    await waitFor(
      cdp,
      `!document.querySelector('[data-player-settings]')`,
      10_000,
      "Settings closed",
    );
    await waitFor(
      cdp,
      `document.querySelector('${START}')?.textContent.trim() === '${start}'`,
      15_000,
      start,
    );
  };
  await navigate(cdp, normal);
  await waitFor(cdp, visible(START), 15_000, "the start page");
  await debugRoom("Start debug session");
  await physicalClick(cdp, START);
  await waitFor(cdp, `!!${button("Sites")}`, 15_000, "Sites in Debug");
  await physicalClickOn(cdp, button("Sites"), "Sites in Debug");
  await waitFor(cdp, `${ROWS}.some((row) => row.includes('site 1: '))`, 15_000, "site 1 in Debug");
  await again(cdp, 2);
  await delay(800);
  await visit(cdp, normal);
  await waitFor(
    cdp,
    `document.querySelector('${START}')?.textContent.trim() === 'Start'`,
    15_000,
    "the normal Start",
  );
  await physicalClick(cdp, START);
  await waitFor(cdp, `!!${button("Kinds")}`, 15_000, "Kinds");
  await physicalClickOn(cdp, button("Kinds"), "Kinds");
  await waitFor(cdp, `!!${button("Done")}`, 15_000, "Done");
  await physicalClickOn(cdp, button("Done"), "Done");
  await waitFor(
    cdp,
    `!!document.querySelector('[data-session-end-close]')`,
    15_000,
    "the end dialog",
  );
  await physicalClick(cdp, "[data-session-end-close]");
  await waitFor(
    cdp,
    `!document.querySelector('[data-session-end-close]')`,
    10_000,
    "the end dialog closed",
  );
  await debugRoom("Continue debug session");
  await delay(300);
  await physicalClick(cdp, START);
  await again(cdp, 3);
  await delay(800);
  const [reused] = await heldOnes(cdp);
  const joint = reused?.rows.findLastIndex((row) => row.kind === "continue") ?? -1;
  const reusedOps = (reused?.rows.slice(joint + 1) ?? [])
    .filter((row) => row.kind === "request")
    .map((row) => row.message?.op);
  expect(
    joint >= 0 &&
      reusedOps.includes("restoreKept") &&
      reusedOps.indexOf("restoreKept") < reusedOps.indexOf("beginRecording"),
    "A Debug keep restored over a Worker a normal session used records its restore in its Continue's recording",
    { recording: reused?.name, ops: reusedOps.slice(0, 8) },
  );
}
