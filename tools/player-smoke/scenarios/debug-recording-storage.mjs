// The Playroom browser smoke's cases of what survives when the browser's storage refuses a Debug recording in the ways
// design round 7 chose (docs/DEBUGGER.md "Recording", #3040 comments 68451 and 68453), on real IndexedDB in
// `debug-random`'s debug room: faults are planted at the native boundary, and a connection of the smoke's own reads what
// survived.
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  addInitScript,
  deleteRecordings,
  delay,
  evaluate,
  holdQuota,
  liftQuota,
  navigate,
  physicalClick,
  physicalClickOn,
  removeInitScript,
  setViewport,
  value,
  visible,
  waitFor,
  waitUntil,
} from "../driver.mjs";
import { visit } from "./debug-recording-continue.mjs";
import { debugMenuOn } from "./debug-recording.mjs";

const START = "[data-session-start]";
const SCOPE = "development-package:debug-random";
const button = (label) =>
  `[...document.querySelectorAll('[data-foreground-controls] button')].find((button) => button.textContent.trim() === ${JSON.stringify(label)})`;
const NOTICE = `document.body.innerText.includes("Debug recording stopped.")`;

// The fault planter: counts the recording's row transactions; `config.withhold` holds the page's view of that
// transaction's end (its commit or rollback happens), `config.fault` refuses transaction `at` as `kind` says, and
// `config.holdOpen` holds a recording's open success until `window.__wire.deliverOpen()`.
const planter = (config) => `
  window.__wire = { transactions: 0, sizes: {}, deliver: null, deliverOpen: null };
  const config = ${JSON.stringify(config)};
  window.__nativeOpen ??= IDBFactory.prototype.open;
  if (config.holdOpen) {
    const open = IDBFactory.prototype.open;
    IDBFactory.prototype.open = function (name, ...rest) {
      const request = open.call(this, name, ...rest);
      if (name.startsWith("teasescript-recording-")) {
        const native = Object.getOwnPropertyDescriptor(IDBRequest.prototype, "onsuccess");
        Object.defineProperty(request, "onsuccess", {
          set(callback) {
            native.set.call(this, callback === null ? null : function (event) {
              window.__wire.deliverOpen = () => callback.call(this, event);
            });
          },
          get() { return native.get.call(this); },
        });
      }
      return request;
    };
  }
  const transaction = IDBDatabase.prototype.transaction;
  IDBDatabase.prototype.transaction = function (stores, mode, ...rest) {
    const wire = [stores].flat().includes("wire") && mode === "readwrite" && this.name.startsWith("teasescript-recording-");
    // Refused for quota as the browser refuses it, without any write of the player's refused.
    if (wire && config.fault?.kind === "quota" && config.fault.at === window.__wire.transactions + 1) {
      window.__wire.transactions += 1;
      throw new DOMException("The quota was exceeded.", "QuotaExceededError");
    }
    const made = transaction.call(this, stores, mode, ...rest);
    if (wire) {
      made.__number = ++window.__wire.transactions;
      window.__wire.sizes[made.__number] = 0;
    }
    return made;
  };
  const add = IDBObjectStore.prototype.add;
  IDBObjectStore.prototype.add = function (row, ...rest) {
    const made = this.transaction;
    if (made.__number === undefined) return add.call(this, row, ...rest);
    const index = ++window.__wire.sizes[made.__number];
    const fault = config.fault?.at === made.__number ? config.fault.kind : null;
    if (fault === "throw" && index === 2) throw new DOMException("The row could not be cloned.", "DataCloneError");
    const request = add.call(this, row, ...rest);
    // The same key again: the native request fails, after the row before it succeeded.
    if (fault === "duplicate" && index === 2) add.call(this, row, ...rest);
    if (fault === "abort" && index === 1) request.addEventListener("success", () => made.abort());
    if (config.withhold?.kind === "abort" && config.withhold.at === made.__number && index === 1)
      request.addEventListener("success", () => made.abort());
    return request;
  };
  for (const event of ["oncomplete", "onabort"]) {
    const native = Object.getOwnPropertyDescriptor(IDBTransaction.prototype, event);
    Object.defineProperty(IDBTransaction.prototype, event, {
      ...native,
      set(callback) {
        if (config.withhold === undefined || config.withhold.at !== this.__number || callback === null)
          return native.set.call(this, callback);
        return native.set.call(this, function (end) {
          window.__wire.deliver = () => callback.call(this, end);
        });
      },
    });
  }
`;

// Each recording's rows, ordinals and head, read by a connection of the smoke's own that creates none, and what the
// planter counted.
const STATE = `return (async () => {
  const names = (await indexedDB.databases()).map((d) => d.name).filter((n) => n.startsWith("teasescript-recording-"));
  const done = (request) => new Promise((ok, fail) => { request.onsuccess = () => ok(request.result); request.onerror = () => fail(request.error); });
  const recordings = [];
  for (const name of names) {
    // The smoke's own reads go past a planted refusal; a recording deleted since the listing is not made again.
    const request = (window.__nativeOpen ?? IDBFactory.prototype.open).call(indexedDB, name);
    request.onupgradeneeded = () => request.transaction.abort();
    const db = await done(request).catch(() => null);
    if (db === null) continue;
    const stores = [...db.objectStoreNames];
    const rows = stores.includes("wire") ? await done(db.transaction("wire").objectStore("wire").getAll()) : null;
    // The journal's end, which the head's store keeps beside the head.
    const head = stores.includes("head") ? await done(db.transaction("head").objectStore("head").get("end")) : null;
    db.close();
    recordings.push({ name, keys: rows?.map((row) => row.ordinal) ?? null, rows, head: head ?? null });
  }
  return { recordings, wire: window.__wire ?? null, notice: ${NOTICE} };
})()`;
const state = (cdp) => evaluate(cdp, STATE);
// The recordings' names alone: opening one whose deletion waits would wait behind it.
const NAMES = `return indexedDB.databases().then((databases) => databases.map((d) => d.name).filter((n) => n.startsWith("teasescript-recording-")))`;

function expect(condition, what, seen) {
  if (!condition) throw new Error(`${what}: ${JSON.stringify(seen)}`);
}
const dense = (keys, through) =>
  keys !== null && keys.length === through && keys.every((key, index) => key === index + 1);

async function press(cdp, label) {
  await waitFor(cdp, `!!${button(label)}`, 15_000, label);
  await physicalClickOn(cdp, button(label), label);
}
async function site(cdp, turn) {
  if (turn > 1) await press(cdp, "Again");
  await waitFor(cdp, `document.body.innerText.includes("site ${turn}: ")`, 15_000, `site ${turn}`);
}

/** A fresh page of the debug room with `config` planted; with `start`, its session started on "Sites". */
async function open(cdp, origin, config, { start = true } = {}) {
  const planted = await addInitScript(cdp, planter(config));
  await navigate(cdp, `${origin}/player/?package=debug-random&room=debug`);
  await waitFor(cdp, visible(START), 20_000, "the debug room's start page");
  if (start) {
    await physicalClick(cdp, START);
    await press(cdp, "Sites");
    await site(cdp, 1);
  }
  return planted;
}

export async function debugRecordingStorageScenario(cdp, origin) {
  await setViewport(cdp, 1440, 900);
  await navigate(cdp, `${origin}/player/?package=debug-random&room=debug`);
  await deleteRecordings(cdp);

  // Each publication the Playroom shows has its witness in the recording (#3040 pull request 2), the terminal one the
  // session ends on included, which keeps that view whole; Start's save follows its reply (pull request 3).
  {
    const planted = await open(cdp, origin, {});
    for (let turn = 2; turn <= 7; turn += 1) await site(cdp, turn);
    await press(cdp, "Again");
    await waitFor(cdp, `!!document.querySelector('[data-session-end-dialog]')`, 15_000, "the end");
    await delay(500);
    const [recording] = (await state(cdp)).recordings;
    const rows = recording?.rows ?? [];
    const witnesses = rows.filter((row) => row.kind === "witness");
    const terminal = witnesses.at(-1)?.presentation?.state?.status;
    // Start's request, and its reply, which its save names, its payload after it.
    const request = rows.find(
      (row) => row.kind === "request" && JSON.stringify(row.message).includes('"op":"start"'),
    );
    const reply = rows.find(
      (row) =>
        row.kind === "reply" && row.connection === request?.connection && row.id === request.id,
    );
    const save = rows.findIndex(
      (row) =>
        row.kind === "save" &&
        row.receipt.connection === reply?.connection &&
        row.receipt.id === reply.id &&
        row.receipt.ordinal === reply.ordinal,
    );
    expect(
      witnesses.length >= 3 &&
        terminal !== undefined &&
        !["ready", "running", "waiting"].includes(terminal) &&
        save >= 0 &&
        rows[save + 1]?.kind === "savePayload" &&
        rows[save + 1].descriptor === rows[save].ordinal &&
        rows[save + 1].save.length > 0,
      "Each shown publication is witnessed, the terminal one too, and Start's save is recorded",
      rows.map(
        (row) =>
          `${row.ordinal} ${row.kind}${row.kind === "witness" ? ` ${row.presentation?.state?.status ?? ""}` : ""}`,
      ),
    );
    await removeInitScript(cdp, planted);
  }

  // A refused transaction rolls back whole, whether a row throws, a request fails or it is aborted after a row
  // succeeded: what stays is the first transaction's ordinals, nothing later is written but the head's stop, on that
  // end, the notice shows, and play goes on.
  for (const kind of ["throw", "duplicate", "abort"]) {
    const planted = await open(cdp, origin, {
      withhold: { at: 1, kind: "commit" },
      fault: { at: 2, kind },
    });
    // The first transaction's end is withheld so that the rows of the next turn gather into the second.
    await site(cdp, 2);
    await evaluate(cdp, "window.__wire.deliver()");
    await waitFor(cdp, NOTICE, 10_000, `Recording stopped after a refused ${kind}`);
    await site(cdp, 3);
    await delay(500);
    const seen = await state(cdp);
    const [recording] = seen.recordings;
    expect(
      seen.recordings.length === 1 &&
        seen.wire.transactions === 3 &&
        seen.wire.sizes[2] >= 2 &&
        seen.wire.sizes[3] === 0 &&
        dense(recording.keys, seen.wire.sizes[1]) &&
        recording.head?.stopped === true &&
        recording.head.ordinal === seen.wire.sizes[1],
      `A refused ${kind} rolls back its whole transaction and nothing later is written`,
      seen,
    );
    await removeInitScript(cdp, planted);
  }

  // After a confirmed first transaction, the frontier stays at it while the second's end is unheard, whether that
  // transaction committed or rolled back, and nothing later is written; heard, a commit moves the frontier past both
  // and a rollback stops the recording at the first. The Playroom's journal and storage modules, on this browser's
  // IndexedDB under the planter, where the frontier can be read.
  for (const kind of ["commit", "abort"]) {
    const planted = await open(cdp, origin, { withhold: { at: 2, kind } }, { start: false });
    await evaluate(
      cdp,
      `return (async () => {
        const { browserRecordingEnvironment, createRecording, recordingHead } = await import("/smoke/persistence/debug-recording/recording-database.js");
        const { RecordingJournal } = await import("/smoke/persistence/debug-recording/recording-journal.js");
        window.__stops = 0;
        const build = { commit: null, dirty: null, mode: null, appVersion: null };
        const journal = (window.__journal = new RecordingJournal(Infinity, () => (window.__stops += 1), recordingHead("smoke-frontier", build)));
        window.__held = await createRecording(browserRecordingEnvironment(), "smoke-frontier", build, 10_000, () => journal.fail());
        journal.bind(window.__held);
        journal.requested("smoke", 1, { id: 1 }, true);
        await journal.settled();
        journal.requested("smoke", 2, { id: 2 }, true);
        journal.requested("smoke", 3, { id: 3 }, true);
      })()`,
    );
    await waitFor(
      cdp,
      "window.__wire.deliver !== null",
      10_000,
      `the second transaction's ${kind}`,
    );
    // This case's recording by its name: an earlier case's, of the same scope, may still be there.
    const name = await evaluate(cdp, "return window.__held.name");
    const look = async () => ({
      ...(await evaluate(
        cdp,
        "return { frontier: window.__journal.frontier, transactions: window.__wire.transactions, stops: window.__stops }",
      )),
      keys: (await state(cdp)).recordings.find((recording) => recording.name === name)?.keys,
    });
    const unheard = await look();
    await evaluate(cdp, "window.__wire.deliver(); return window.__journal.settled()");
    const heard = await look();
    const expected =
      kind === "commit"
        ? [
            { frontier: 1, transactions: 2, stops: 0, keys: [1, 2] },
            { frontier: 3, transactions: 3, stops: 0, keys: [1, 2, 3] },
          ]
        : [
            { frontier: 1, transactions: 2, stops: 0, keys: [1] },
            // The third marks the stop on the first's end, with no row.
            { frontier: 1, transactions: 3, stops: 1, keys: [1] },
          ];
    expect(
      JSON.stringify([unheard, heard]) === JSON.stringify(expected),
      `The frontier waits for a ${kind} the page has not heard, and nothing later is written meanwhile`,
      { unheard, heard },
    );
    await evaluate(cdp, "return window.__held.release()");
    await removeInitScript(cdp, planted);
  }

  // Storage the quota refuses stops the recording and deletes it, and lifting the quota does not make it again.
  {
    const planted = await open(cdp, origin, {});
    await site(cdp, 2);
    await holdQuota(cdp, origin);
    await site(cdp, 3);
    await waitFor(cdp, NOTICE, 10_000, "Recording stopped at the quota");
    await waitUntil(
      cdp,
      async () => (await evaluate(cdp, NAMES)).length === 0,
      10_000,
      "The recording stopped for quota was not deleted",
    );
    const refused = await state(cdp);
    await liftQuota(cdp, origin);
    await site(cdp, 4);
    await delay(500);
    const after = await state(cdp);
    expect(
      refused.recordings.length === 0 && after.recordings.length === 0,
      "A refused quota deletes the recording, and its lifting does not make it again",
      { refused, after },
    );
    await removeInitScript(cdp, planted);
  }
  {
    // The recording's own write refused for quota, and none of the player's: the recording still gives its space back.
    const planted = await open(cdp, origin, { fault: { at: 2, kind: "quota" } });
    await site(cdp, 2);
    await waitFor(cdp, NOTICE, 10_000, "Recording stopped at its own quota refusal");
    await waitUntil(
      cdp,
      async () => (await evaluate(cdp, NAMES)).length === 0,
      10_000,
      "The recording refused for quota on its own was not deleted",
    );
    await removeInitScript(cdp, planted);
  }

  // A recording that cannot open stops, with no notice as it kept nothing (#5924), play goes on, and the recordings
  // there were stay as they were: its lock refused before its callback, its database refusing to open, or its creation
  // aborted after a store was made.
  const openFaults = {
    lock: `const request = LockManager.prototype.request;
      LockManager.prototype.request = function (name, ...rest) {
        if (name.startsWith("teasescript-recording-") && !name.endsWith("-lock"))
          return Promise.reject(new DOMException("The lock was denied.", "SecurityError"));
        return request.call(this, name, ...rest);
      };`,
    open: `const open = (window.__nativeOpen = IDBFactory.prototype.open);
      IDBFactory.prototype.open = function (name, ...rest) {
        if (name.startsWith("teasescript-recording-")) throw new DOMException("Storage was denied.", "UnknownError");
        return open.call(this, name, ...rest);
      };`,
    upgrade: `const create = IDBDatabase.prototype.createObjectStore;
      IDBDatabase.prototype.createObjectStore = function (name, ...rest) {
        const store = create.call(this, name, ...rest);
        if (name === "wire" && this.name.startsWith("teasescript-recording-")) store.transaction.abort();
        return store;
      };`,
  };
  for (const [boundary, fault] of Object.entries(openFaults)) {
    const before = await state(cdp);
    const faulted = await addInitScript(cdp, fault);
    const planted = await open(cdp, origin, {});
    await site(cdp, 2);
    const after = await state(cdp);
    // Nothing was recorded, so nothing stopped: no notice (#5924).
    expect(!after.notice, `A failed ${boundary} shows no notice`, after);
    expect(
      JSON.stringify(after.recordings) === JSON.stringify(before.recordings),
      `A failed ${boundary} leaves the recordings as they were`,
      { before: before.recordings, after: after.recordings },
    );
    await removeInitScript(cdp, faulted);
    await removeInitScript(cdp, planted);
  }
  {
    // A new recording under the name of one there is, as a repeated UUID would give, is refused and leaves it whole.
    // The one there is: a session's, whose page then goes.
    await removeInitScript(cdp, await open(cdp, origin, {}));
    await site(cdp, 2);
    const [existing] = (await state(cdp)).recordings;
    const repeat = await addInitScript(
      cdp,
      `const uuid = crypto.randomUUID.bind(crypto);
      crypto.randomUUID = () => (window.__repeatArmed ? ((window.__repeatArmed = false), ${JSON.stringify(existing.name.slice(-36))}) : uuid());`,
    );
    const planted = await open(cdp, origin, {}, { start: false });
    const before = await state(cdp);
    await evaluate(cdp, "window.__repeatArmed = true");
    await physicalClick(cdp, START);
    await press(cdp, "Sites");
    await site(cdp, 1);
    await site(cdp, 2);
    const after = await state(cdp);
    expect(
      after.wire.transactions === 0 &&
        JSON.stringify(after.recordings) === JSON.stringify(before.recordings),
      "A name in use is refused and its recording stays whole",
      { before: before.recordings, after },
    );
    await removeInitScript(cdp, repeat);
    await removeInitScript(cdp, planted);
  }
  {
    // An open whose success comes after the deadline stops the recording at the deadline, lets the script's lock go
    // then while the recording's own lock waits for that success, and deletes the database it created once it comes;
    // the earlier recordings stay.
    const before = await state(cdp);
    const planted = await open(cdp, origin, { holdOpen: true });
    // Past the opening's 10 s deadline.
    await delay(11_000);
    const atDeadline = await evaluate(
      cdp,
      `return navigator.locks.query().then(({ held }) => held.map((lock) => lock.name).filter((name) => name.startsWith("teasescript-recording-")))`,
    );
    const late = atDeadline.find((name) => !name.endsWith("-lock"));
    await evaluate(cdp, "window.__wire.deliverOpen()");
    await waitUntil(
      cdp,
      () =>
        evaluate(
          cdp,
          `return indexedDB.databases().then((all) => !all.some((database) => database.name === ${JSON.stringify(late)}))`,
        ),
      8_000,
      "The late recording was not deleted",
    );
    await site(cdp, 2);
    const after = await state(cdp);
    expect(
      atDeadline.length === 1 &&
        late !== undefined &&
        after.wire.transactions === 0 &&
        JSON.stringify(after.recordings) === JSON.stringify(before.recordings),
      "A late open lets the script's lock go at the deadline, keeps its own and deletes what it created",
      { atDeadline, before: before.recordings, after },
    );
    await removeInitScript(cdp, planted);
  }
  {
    // The script's lock held past the deadline: the request is cancelled before its grant, and its release neither
    // opens a recording nor sweeps the ended one there is.
    await removeInitScript(cdp, await open(cdp, origin, {}));
    await site(cdp, 2);
    await navigate(cdp, `${origin}/player/?package=debug-random&room=debug`);
    await waitFor(cdp, visible(START), 20_000, "the debug room's start page");
    // Read once its page is gone, so that its recording has ended.
    const { recordings: before } = await state(cdp);
    await evaluate(
      cdp,
      `return crypto.subtle.digest("SHA-256", new TextEncoder().encode(${JSON.stringify(SCOPE)})).then((digest) => {
        const key = [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("").slice(0, 32);
        navigator.locks.request("teasescript-recording-" + key + "-lock", () => new Promise((release) => (window.__releaseScript = release)));
      })`,
    );
    await physicalClick(cdp, START);
    await press(cdp, "Sites");
    await site(cdp, 1);
    await delay(11_000);
    await evaluate(cdp, "window.__releaseScript()");
    await site(cdp, 2);
    await delay(1_000);
    const { recordings: after } = await state(cdp);
    expect(
      JSON.stringify(after) === JSON.stringify(before),
      "A late grant after the deadline neither opens a recording nor sweeps the earlier one",
      { before, after },
    );
  }

  // Another connection that deletes the open recording stops it and closes it, and the deletion goes through; so does
  // clearing the site's data. Play goes on, and the recording is not made again.
  {
    await removeInitScript(cdp, await open(cdp, origin, {}));
    await site(cdp, 2);
    const [recording] = (await state(cdp)).recordings;
    const deletion = await evaluate(
      cdp,
      `return new Promise((settled) => {
        const request = indexedDB.deleteDatabase(${JSON.stringify(recording.name)});
        request.onsuccess = () => settled("deleted");
        request.onerror = () => settled("failed");
        setTimeout(() => settled("pending"), 5_000);
      })`,
    );
    await waitFor(cdp, NOTICE, 10_000, "Recording stopped at another connection's deletion");
    await site(cdp, 3);
    const after = await state(cdp);
    expect(
      deletion === "deleted" && after.recordings.length === 0,
      "Another connection's deletion stops the recording and goes through",
      { deletion, after },
    );
  }
  {
    await removeInitScript(cdp, await open(cdp, origin, {}));
    await site(cdp, 2);
    await cdp.call("Storage.clearDataForOrigin", {
      origin: new URL(origin).origin,
      storageTypes: "indexeddb",
    });
    await waitFor(cdp, NOTICE, 10_000, "Recording stopped when the site's data was cleared");
    await site(cdp, 3);
    const after = await state(cdp);
    expect(after.recordings.length === 0, "Cleared site data is not recorded again", after);
  }

  // A Clear whose deletion another connection blocks still clears; the recording's lock stays held until the deletion
  // goes through, once that connection closes.
  {
    await removeInitScript(cdp, await open(cdp, origin, {}));
    const ends = `!!document.querySelector("[data-session-end-dialog]")`;
    for (let turn = 2; turn < 20 && !(await value(cdp, ends)); turn += 1) {
      if (await value(cdp, `!!${button("Again")}`))
        await physicalClickOn(cdp, button("Again"), "Again");
      await delay(1_000);
    }
    await waitFor(cdp, ends, 15_000, "the end");
    await physicalClick(cdp, "[data-session-end-close]");
    await waitFor(cdp, visible(START), 15_000, "the start page before the clear");
    const [recording] = (await state(cdp)).recordings;
    // Opens the recording there is, and none that is gone.
    await evaluate(
      cdp,
      `return new Promise((opened, failed) => {
        const request = indexedDB.open(${JSON.stringify(recording.name)});
        request.onupgradeneeded = () => request.transaction.abort();
        request.onsuccess = () => opened(void (window.__inspecting = request.result));
        request.onerror = () => failed(request.error);
      })`,
    );
    const settings = `!!document.querySelector("[data-player-settings]")`;
    for (let attempt = 0; attempt < 5 && !(await value(cdp, settings)); attempt += 1) {
      await physicalClick(cdp, "[data-settings-trigger]");
      await delay(1_000);
    }
    await waitFor(
      cdp,
      `document.querySelector("[data-clear-saved-data]")?.disabled === false`,
      15_000,
      "Clear",
    );
    await physicalClick(cdp, "[data-clear-saved-data]");
    await waitFor(cdp, `!!document.querySelector("[data-clear-saved-data-confirm]")`);
    await physicalClick(cdp, "[data-clear-saved-data-confirm]");
    await waitFor(
      cdp,
      `document.querySelector('[data-player-setting="saved-data"]')?.textContent.includes("This Tease's saved data was cleared.")`,
    );
    const LOCKED = `return navigator.locks.query().then(({ held }) => held.some((lock) => lock.name === ${JSON.stringify(recording.name)}))`;
    const blocked = { locked: await evaluate(cdp, LOCKED), names: await evaluate(cdp, NAMES) };
    await evaluate(cdp, "window.__inspecting.close()");
    await waitUntil(
      cdp,
      async () => !(await evaluate(cdp, LOCKED)) && (await evaluate(cdp, NAMES)).length === 0,
      10_000,
      "The blocked deletion did not finish once the other connection closed",
    );
    expect(
      blocked.locked && blocked.names.includes(recording.name),
      "A blocked deletion keeps the recording's lock until it goes through",
      blocked,
    );
  }
}

/** `recording-space`'s main.tease with `payload` as about 200 KB of random text, which compresses little. */
export const RECORDING_SPACE_FILES = {
  "main.tease": readFileSync(
    new URL("../../../tests/fixtures/packages/recording-space/main.tease", import.meta.url),
    "utf8",
  ).replace('let payload = ""', `let payload = "${randomBytes(147_000).toString("base64url")}"`),
};

const STEP = (step) =>
  `[...document.querySelectorAll('[data-foreground-controls] button')].find((b) => b.textContent.trim() === "Step ${step}")`;
// Whether `bytes` random bytes, which do not compress, fit in a scratch database of the page's origin; refuses where
// that database cannot be deleted again, which would change the space left to play.
const FITS = (bytes) => `return new Promise((resolve, reject) => {
  const opening = indexedDB.open("smoke-space-probe");
  opening.onupgradeneeded = () => opening.result.createObjectStore("probe");
  opening.onerror = () => reject(opening.error);
  opening.onsuccess = () => {
    const db = opening.result;
    const data = new Uint8Array(${bytes});
    for (let from = 0; from < data.length; from += 65536) crypto.getRandomValues(data.subarray(from, from + 65536));
    const end = (fits) => {
      db.close();
      const deleting = indexedDB.deleteDatabase("smoke-space-probe");
      deleting.onsuccess = () => resolve(fits);
      deleting.onerror = () => reject(deleting.error);
    };
    const transaction = db.transaction("probe", "readwrite");
    transaction.oncomplete = () => end(true);
    transaction.onabort = () => (transaction.error?.name === "QuotaExceededError" ? end(false) : reject(transaction.error));
    transaction.objectStore("probe").put(data, 1);
  };
})`;
// The latest step the kept session's snapshot names, read by a connection of the smoke's own.
const KEPT_STEP = `return new Promise((resolve, reject) => {
  const opening = indexedDB.open("teasescript-kept-sessions");
  opening.onsuccess = () => {
    const db = opening.result;
    const get = db.transaction("sessions").objectStore("sessions").get("development-package:recording-space");
    get.onerror = () => (db.close(), reject(get.error));
    get.onsuccess = () => {
      db.close();
      const steps = [...(get.result?.snapshotJson ?? "").matchAll(/"Step (\\d+)"/g)].map(([, step]) => +step);
      resolve(steps.length === 0 ? null : Math.max(...steps));
    };
  };
  opening.onerror = () => reject(opening.error);
})`;
// The first kept-session write the page makes once `window.__refuseKeep` is set, refused for quota as the browser does
// when the transaction is made; `made` counts the ones that committed.
const KEEP_PLANTER = `
  window.__keeps = { refused: 0, made: 0 };
  const make = IDBDatabase.prototype.transaction;
  IDBDatabase.prototype.transaction = function (stores, mode, ...rest) {
    const keep = mode === "readwrite" && this.name === "teasescript-kept-sessions" && [stores].flat().includes("sessions");
    if (keep && window.__refuseKeep) {
      window.__refuseKeep = false;
      window.__keeps.refused += 1;
      throw new DOMException("The quota was exceeded.", "QuotaExceededError");
    }
    const made = make.call(this, stores, mode, ...rest);
    if (keep) made.addEventListener("complete", () => (window.__keeps.made += 1));
    return made;
  };
`;
// Each kept-session transaction the page makes: the snapshots it puts and whether the browser refused it for quota.
const KEEP_LEDGER = `
  window.__keepLedger = [];
  const transact = IDBDatabase.prototype.transaction;
  const put = IDBObjectStore.prototype.put;
  const entries = new WeakMap();
  IDBDatabase.prototype.transaction = function (stores, mode, ...rest) {
    const made = transact.call(this, stores, mode, ...rest);
    if (mode === "readwrite" && this.name === "teasescript-kept-sessions") {
      const entry = { snapshots: [], refused: false };
      window.__keepLedger.push(entry);
      entries.set(made, entry);
      made.addEventListener("abort", () => (entry.refused = made.error?.name === "QuotaExceededError"));
    }
    return made;
  };
  IDBObjectStore.prototype.put = function (value, ...rest) {
    const entry = entries.get(this.transaction);
    if (entry !== undefined && typeof value?.snapshotJson === "string") entry.snapshots.push(value.snapshotJson);
    return put.call(this, value, ...rest);
  };
`;
// The kept snapshots the browser refused for quota, and how often each was submitted.
const REFUSED_SUBMISSIONS = `return window.__keepLedger
  .filter((entry) => entry.refused)
  .flatMap((entry) => entry.snapshots)
  .map((snapshot) => window.__keepLedger.flatMap((entry) => entry.snapshots).filter((each) => each === snapshot).length)`;

/**
 * The player's kept session outranks Debug's recording for the origin's space (#3040 comment 69145): a keep the browser
 * refuses for quota stops the recording and deletes its database, and is made again; under a capped quota the keeps
 * reach the last step, and with Debug off no notice shows during the capped answers; after a Continue whose copy the
 * quota refuses, the next keeps are written.
 */
export async function recordingSpaceScenario(cdp, origin) {
  await setViewport(cdp, 1280, 800);
  const planted = await addInitScript(cdp, KEEP_PLANTER);
  const address = `${origin}/player/?package=recording-space`;
  const answer = async (step) => {
    await waitFor(cdp, `!!${STEP(step)}`, 20_000, `Step ${step}`);
    await physicalClickOn(cdp, STEP(step), `Step ${step}`);
  };
  const keptAt = (step, what) =>
    waitUntil(cdp, async () => (await evaluate(cdp, KEPT_STEP)) === step, 20_000, what);
  const recordings = () => evaluate(cdp, NAMES);

  // A keep the browser refuses before any write of the recording's is: the recording goes, and the keep is made again,
  // so that an answer with the refusal commits as many keeps as one without.
  await navigate(cdp, address);
  await deleteRecordings(cdp);
  await navigate(cdp, address);
  await waitFor(cdp, visible(START), 25_000, "the start page");
  await physicalClick(cdp, START);
  await keptAt(0, "the first keep");
  const made = () => value(cdp, "window.__keeps.made");
  await delay(1_000);
  const atStart = await made();
  await answer(0);
  await keptAt(1, "the keep of an answer");
  await delay(1_000);
  const plain = (await made()) - atStart;
  const before = await recordings();
  await evaluate(cdp, "window.__refuseKeep = true");
  await answer(1);
  await keptAt(2, "the refused keep, made again");
  await delay(1_000);
  const refused = {
    refused: await value(cdp, "window.__keeps.refused"),
    plain,
    withRefusal: (await made()) - atStart - plain,
    before,
    after: await recordings(),
    notice: await value(cdp, "document.body.innerText.includes('keep the session as it is now')"),
  };
  expect(
    refused.refused === 1 &&
      refused.withRefusal === plain &&
      before.length === 1 &&
      refused.after.length === 0 &&
      !refused.notice,
    "A keep refused for quota deletes the recording, shows no notice and is made again",
    refused,
  );

  // The origin's quota capped after the first keep, shown taken up before any answer (1 MiB of random bytes fits, 6 MiB
  // does not): the keeps reach the last step, as without a recording, and no notice shows on the way.
  await navigate(cdp, address);
  await deleteRecordings(cdp);
  await navigate(cdp, address);
  await waitFor(cdp, visible(START), 25_000, "the start page");
  await physicalClick(cdp, START);
  await keptAt(0, "the first keep");
  await holdQuota(cdp, origin);
  await cdp.call("Storage.overrideQuotaForOrigin", {
    origin: new URL(origin).origin,
    quotaSize: 3_500_000,
  });
  await waitUntil(
    cdp,
    async () => (await evaluate(cdp, FITS(1024 * 1024))) === true,
    60_000,
    "1 MiB fitting",
  );
  expect((await evaluate(cdp, FITS(6 * 1024 * 1024))) === false, "6 MiB refused under the cap", {});
  await evaluate(
    cdp,
    `window.__notices = [];
    const read = () => {
      const text = document.body?.innerText ?? "";
      for (const notice of ["We couldn't update some of your saved data", "Debug recording stopped"])
        if (text.includes(notice)) window.__notices.push(notice);
    };
    read();
    new MutationObserver(read).observe(document.body, { subtree: true, childList: true, characterData: true });`,
  );
  for (let step = 0; step < 32; step += 1) await answer(step);
  await waitFor(cdp, `!!${STEP(32)}`, 20_000, "Step 32");
  await keptAt(32, "the keep of the last step");
  const capped = { notices: await value(cdp, "window.__notices"), recordings: await recordings() };
  await liftQuota(cdp, origin);
  expect(
    capped.notices.length === 0 && capped.recordings.length === 0,
    "Under the quota the keeps reach the last step, the recording gave its space back, and no notice shows",
    capped,
  );

  // A normal keep at Step 12 whose recording went on in the debug room, continued under a quota its copy does not
  // fit: the copy is refused; a refused keep is submitted once, never again, and the keeps of the next answers are
  // written, which a reload continues (#3040 comments 69764, 73963, 73975; 74304 on #5525).
  await navigate(cdp, address);
  await deleteRecordings(cdp);
  await navigate(cdp, address);
  await waitFor(cdp, visible(START), 25_000, "the start page");
  await physicalClick(cdp, START);
  for (let step = 0; step < 12; step += 1) {
    await answer(step);
    await keptAt(step + 1, `the keep of Step ${step + 1}`);
  }
  await debugMenuOn(cdp);
  await waitFor(
    cdp,
    `new URL(location.href).searchParams.get('room') === 'debug'`,
    15_000,
    "the debug room",
  );
  await waitFor(
    cdp,
    `!document.querySelector('[data-player-settings]')`,
    15_000,
    "Settings closed",
  );
  await answer(12);
  await answer(13);
  await delay(500);
  // `visit`, unlike `navigate`, keeps the kept session.
  await visit(cdp, `${origin}/src/text-hash.js`);
  // 100,000 bytes above the usage: no room for the copy, and the keeps fit only where the recording gives its space back.
  await holdQuota(cdp, origin);
  const { usage } = (await cdp.call("Storage.getUsageAndQuota", { origin: new URL(origin).origin }))
    .result;
  await cdp.call("Storage.overrideQuotaForOrigin", {
    origin: new URL(origin).origin,
    quotaSize: usage + 100_000,
  });
  await waitUntil(
    cdp,
    async () => (await evaluate(cdp, FITS(512 * 1024))) === false,
    60_000,
    "512 KiB refused",
  );
  const ledger = await addInitScript(cdp, KEEP_LEDGER);
  await visit(cdp, address);
  await waitFor(
    cdp,
    `document.querySelector('${START}')?.textContent.includes('Continue')`,
    25_000,
    "Continue",
  );
  await delay(4_500);
  await physicalClick(cdp, START);
  for (let step = 12; step < 16; step += 1) {
    await answer(step);
    await delay(350);
  }
  await waitFor(cdp, `!!${STEP(16)}`, 20_000, "Step 16");
  await keptAt(16, "the keep of Step 16 after a refused copy");
  const submissions = await evaluate(cdp, REFUSED_SUBMISSIONS);
  await liftQuota(cdp, origin);
  await removeInitScript(cdp, ledger);
  await visit(cdp, address);
  await waitFor(
    cdp,
    `document.querySelector('${START}')?.textContent.includes('Continue')`,
    25_000,
    "the reloaded Continue",
  );
  await physicalClick(cdp, START);
  await waitFor(cdp, `!!${STEP(16)}`, 20_000, "Step 16 after the reload");
  expect(
    submissions.length > 0 && submissions.every((count) => count === 1),
    "A keep the quota refused is submitted once, not again",
    { submissions },
  );
  await removeInitScript(cdp, planted);
}
