// The Playroom browser smoke's Debug recovery after a lost engine Worker (docs/DEBUGGER.md "Recording", #3040 part
// 5a-2), on `recording-space` in its debug room: behind the loss's dialog, Variables keep a view they hold, or else read
// the recovered point from a recovery Worker of its own; a Continue, Start or Clear during its read or proof goes on,
// its Worker ended. `build.hold(on)` holds the recovery Worker's loads of the build, which its replay makes. A Playroom
// build with local changes finds no recovered point instead, without loading the build, which the scenario checks and
// stops at (#5998).
import {
  addInitScript,
  delay,
  evaluate,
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
import { playroomBuild, readsRecordings, recordingRefused } from "../changed-build.mjs";

const START = "[data-session-start]";
const LAUNCHER = '[data-tools-focus="launcher:Debug"]';
const STOP = "[data-session-error-dialog]";
const pressable = (selector) =>
  `(() => { const element = document.querySelector(${JSON.stringify(selector)}); return element !== null && element.offsetParent !== null && !element.disabled; })()`;
// The Variables tab's groups, each with its rows' text.
const GROUPS = `[...document.querySelectorAll('[data-debug-variable-group]')].map((group) => [group.getAttribute('aria-label'), [...group.querySelectorAll('[data-debug-variable]')].map((row) => row.textContent.replace(/\\s+/g, ' ').trim())])`;
const REPLY_MS = 30_000;

/**
 * Run in a recovery Worker in place of its entry `real` while the page's `__smokeHoldOpen` is set: each IndexedDB open
 * answers only after the page posts `__smokeReleaseOpen`, saying `__smokeOpenHeld` once it has arrived, and each
 * transaction it starts says `__smokeTransaction`.
 */
function heldOpen(real) {
  const { IDBFactory, IDBRequest, IDBDatabase } = globalThis;
  const open = IDBFactory.prototype.open;
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  globalThis.addEventListener("message", (event) => {
    if (event.data === "__smokeReleaseOpen") release();
  });
  IDBFactory.prototype.open = function (...args) {
    const request = open.apply(this, args);
    const native = Object.getOwnPropertyDescriptor(IDBRequest.prototype, "onsuccess");
    Object.defineProperty(request, "onsuccess", {
      set(callback) {
        native.set.call(
          this,
          callback === null
            ? null
            : function (event) {
                globalThis.postMessage({ kind: "__smokeOpenHeld" });
                void gate.then(() => callback.call(this, event));
              },
        );
      },
      get() {
        return native.get.call(this);
      },
    });
    return request;
  };
  const transaction = IDBDatabase.prototype.transaction;
  IDBDatabase.prototype.transaction = function (stores, ...rest) {
    globalThis.postMessage({ kind: "__smokeTransaction" });
    return transaction.call(this, stores, ...rest);
  };
  void import(real);
}

/**
 * On the page: while `__commits.mode` is "hold", the report of each write of the recording's rows waits for
 * `__releaseCommits()`; while it is "refuse", each such write is aborted, counted in `__commits.refused`. Each write
 * of rows is counted by database in `__commits.writes`.
 */
function pageHooks() {
  const { IDBDatabase, IDBTransaction } = globalThis;
  const commits = (globalThis.__commits = { mode: null, held: [], refused: 0, writes: {} });
  globalThis.__releaseCommits = () => {
    commits.mode = null;
    for (const report of commits.held.splice(0)) report();
  };
  const transaction = IDBDatabase.prototype.transaction;
  const complete = Object.getOwnPropertyDescriptor(IDBTransaction.prototype, "oncomplete");
  IDBDatabase.prototype.transaction = function (stores, mode, ...rest) {
    const made = transaction.call(this, stores, mode, ...rest);
    if (mode !== "readwrite" || ![stores].flat().includes("wire")) return made;
    commits.writes[this.name] = (commits.writes[this.name] ?? 0) + 1;
    if (commits.mode === "hold")
      Object.defineProperty(made, "oncomplete", {
        set(callback) {
          complete.set.call(
            this,
            callback === null
              ? null
              : (event) => commits.held.push(() => callback.call(this, event)),
          );
        },
        get() {
          return complete.get.call(this);
        },
      });
    else if (commits.mode === "refuse") {
      commits.refused += 1;
      const store = made.objectStore;
      made.objectStore = function (...names) {
        this.abort();
        return store.apply(this, names);
      };
    }
    return made;
  };
}

/**
 * Records each Worker the page makes: its script, whether the page ended it, and for a recovery Worker made while
 * `localStorage.__smokeHoldOpen` is set (`heldOpen`), whether its open is held and how many transactions it began;
 * and installs `pageHooks`.
 */
const WORKERS = `{ (${pageHooks.toString()})(); const Base = window.Worker; window.__workers = []; const heldOpen = ${heldOpen.toString()};
  window.Worker = class extends Base {
    constructor(url, ...rest) {
      const recovery = String(url).includes('recovery.worker');
      // After a loss the smoke causes, the Playroom's own restart gets no engine: its dialog stands, with Continue.
      if (String(url).includes('engine.worker') && window.__refuseRestart) { window.__refuseRestart = false; throw new Error('refused by the smoke'); }
      const real = JSON.stringify(new URL(url, location.href).href);
      // In place of the entry, while __smokeHoldOpen is set: heldOpen; while __smokeRefuseLock is set: the Worker's Web Locks refuse every request.
      const source = !recovery ? null : localStorage.getItem('__smokeHoldOpen') === '1' ? '(' + heldOpen + ')(' + real + ');'
        : localStorage.getItem('__smokeRefuseLock') === '1' ? "navigator.locks.request = () => Promise.reject(new DOMException('refused by the smoke', 'NotAllowedError')); import(" + real + ");" : null;
      super(source === null ? url : URL.createObjectURL(new Blob([source], { type: 'text/javascript' })), ...rest);
      const entry = { url: String(url), ended: false, worker: this, openHeld: false, transactions: 0, leased: false, log: [], chosen: null };
      this.addEventListener('message', ({ data }) => {
        entry.log.push('from ' + JSON.stringify(data).slice(0, 200));
        if (data?.kind === '__smokeOpenHeld') entry.openHeld = true;
        if (data?.kind === '__smokeTransaction') entry.transactions += 1;
        if (window.__loseOnView === entry.chosen && data?.kind === 'reply' && data.id === entry.chosen) window.__loseOnView = 'published';
      });
      this.addEventListener('error', (event) => entry.log.push('error ' + event.message));
      const post = this.postMessage;
      this.postMessage = function (message, ...more) {
        entry.log.push('to ' + JSON.stringify(message).slice(0, 200));
        if (recovery && message?.kind === 'lease') entry.leased = true;
        if (message?.op === 'selectChoice') window.__choicesSent = (window.__choicesSent ?? 0) + 1;
        const result = post.call(this, message, ...more);
        // Once window.__loseOnView is set, the engine is lost as Debug asks a view after the next choice's reply: the
        // view of the publication it shows never comes.
        if (window.__loseOnView === 'armed' && message?.op === 'selectChoice') window.__loseOnView = entry.chosen = message.id;
        else if (window.__loseOnView === 'published' && message?.op === 'debugView') {
          window.__loseOnView = false;
          window.__refuseRestart = true;
          queueMicrotask(() => { this.terminate(); this.dispatchEvent(new ErrorEvent('error', { message: 'lost by the smoke' })); });
        } else if (window.__failOnView && recovery && message?.kind === 'view') {
          // The recovery Worker reports a failure once Debug asked its first view, before it answers.
          window.__failOnView = false;
          this.dispatchEvent(new ErrorEvent('error', { message: 'failed by the smoke' }));
        }
        return result;
      };
      window.__workers.push(entry);
      const end = this.terminate;
      this.terminate = function () { entry.ended = true; return end.call(this); };
    }
  }; }`;
const workers = (kind) =>
  `window.__workers.filter((each) => each.url.includes(${JSON.stringify(kind)})).map(({ ended, openHeld, transactions }) => ({ ended, openHeld, transactions }))`;
/**
 * Ends every engine Worker the page made with an error, as a crash does: it answers nothing more. The Playroom's own
 * restart (#5955) then fails, so that the loss's dialog stands, as Debug's recovered view needs.
 */
const loseEngine = (cdp) =>
  evaluate(
    cdp,
    `window.__refuseRestart = true; for (const each of window.__workers) if (each.url.includes('engine.worker')) { each.worker.terminate(); each.worker.dispatchEvent(new ErrorEvent('error', { message: 'lost by the smoke' })); }`,
  );

function expect(condition, what, seen) {
  if (!condition) throw new Error(`${what}: ${JSON.stringify(seen)}`);
}

// The next "Step N" choice the session asks, whatever N.
const NEXT_STEP = `[...document.querySelectorAll('[data-foreground-controls] button')].find((button) => /^Step \\d+$/.test(button.textContent.trim()))`;
const stepShown = `${NEXT_STEP}?.textContent.trim() ?? null`;
const CHOICES_SENT = "window.__choicesSent ?? 0";

/** Presses the next Step, waits for the press to send its choice to the engine, then for the Step after it. */
async function step(cdp) {
  await waitFor(cdp, `!!${NEXT_STEP}`, REPLY_MS, "a Step");
  const before = await value(cdp, stepShown);
  const sent = await value(cdp, CHOICES_SENT);
  await physicalClickOn(cdp, NEXT_STEP, before);
  await waitFor(cdp, `${CHOICES_SENT} > ${sent}`, 8_000, `${before}'s press sending its choice`);
  await waitFor(
    cdp,
    `${stepShown} !== ${JSON.stringify(before)}`,
    REPLY_MS,
    `the Step after ${before}`,
  );
}

/**
 * Opens "Recording space" in its debug room, Starts or Continues its debug session, takes two Steps with Debug's
 * Variables shown; resolves with their groups.
 */
async function stepsWithVariables(cdp, origin) {
  await navigate(cdp, `${origin}/player/?package=recording-space&room=debug`);
  await waitFor(cdp, visible(START), REPLY_MS, "the start page");
  await physicalClick(cdp, START);
  for (const _ of [1, 2]) await step(cdp);
  if (!(await value(cdp, pressable('[data-debug-tab="now"]')))) {
    if (!(await value(cdp, visible(LAUNCHER))))
      await physicalClick(cdp, "[data-player-top-bar] [data-sidebar=trigger]");
    await waitFor(cdp, visible(LAUNCHER));
    await physicalClick(cdp, LAUNCHER);
  }
  await showTab(cdp, "variables");
  await waitFor(
    cdp,
    `${GROUPS}.some(([, rows]) => rows.some((row) => row.includes('step')))`,
    REPLY_MS,
    "the live variables",
  );
  return value(cdp, GROUPS);
}

async function showTab(cdp, name) {
  await waitFor(cdp, pressable(`[data-debug-tab="${name}"]`));
  await physicalClick(cdp, `[data-debug-tab="${name}"]`);
  await waitFor(cdp, tabShown(name));
}
const tabShown = (name) =>
  `document.querySelector('[data-debug-tab="${name}"]')?.getAttribute('aria-selected') === 'true'`;

/**
 * With Debug on Now, loses the engine Worker and waits for the loss's dialog; then, the dialog left open (closing it
 * gives way to the start page), shows Variables with the press a tab takes, which the modal dialog keeps from the mouse.
 */
async function loseAndAskVariables(cdp) {
  await showTab(cdp, "now");
  await loseEngine(cdp);
  await waitFor(
    cdp,
    `document.querySelector('${STOP}')?.getAttribute('data-stop') === 'loss'`,
    8_000,
    "the loss dialog",
  );
  await evaluate(cdp, `window.__refuseRestart = false`);
  await evaluate(
    cdp,
    `document.querySelector('[data-debug-tab="variables"]').dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }))`,
  );
  await waitFor(cdp, tabShown("variables"), 8_000, "Variables shown behind the loss dialog");
}
const OFFER = `${STOP} [data-connection-recover]`;
const LOADING = "!!document.querySelector('[data-debug-recovery-loading]')";
// The recordings whose Web Lock the page holds.
const RECORDINGS = `navigator.locks.query().then(({ held }) => held.map(({ name }) => name).filter((name) => name.startsWith('teasescript-recording-')))`;
const recordings = (cdp) => evaluate(cdp, `return ${RECORDINGS};`);

/** Asks Settings to clear the script's saved data; `CLEARED` once it did. */
async function clearSavedData(cdp) {
  await physicalClick(cdp, "[data-settings-trigger]");
  await waitFor(
    cdp,
    `document.querySelector('[data-clear-saved-data]')?.disabled === false`,
    REPLY_MS,
    "Clear in Settings",
  );
  await physicalClick(cdp, "[data-clear-saved-data]");
  await waitFor(cdp, `!!document.querySelector('[data-clear-saved-data-confirm]')`);
  await physicalClick(cdp, "[data-clear-saved-data-confirm]");
}
const CLEARED = `!!document.querySelector('[data-player-setting="saved-data"]')?.textContent.includes("This Tease's saved data was cleared.")`;
const recovering = () => workers("recovery.worker");
const RECOVERIES = `window.__workers.filter((each) => each.url.includes('recovery.worker'))`;
const LAST = `${RECOVERIES}.at(-1)`;
const UNAVAILABLE = visible("[data-debug-recovery-unavailable]");
// Ends the last recovery Worker natively, behind the page's client, as the browser would end it: no event says so.
const vanish = (cdp) =>
  evaluate(cdp, `Object.getPrototypeOf(window.Worker.prototype).terminate.call(${LAST}.worker)`);
// The recovery Workers' Web Locks still held or asked for.
const RECOVERY_LOCKS = `navigator.locks.query().then(({ held, pending }) => [...held, ...pending].map(({ name }) => name).filter((name) => name.startsWith('playroom-recovery-worker:')))`;
// Whether recovery Worker `which` answered Debug with a view of its point: what tells a recovered view from the page's.
const answered = (which) =>
  `!!${which}?.log.some((line) => line.startsWith('from {"kind":"view"') && !line.includes('"view":null'))`;

/**
 * Waits for the last recovery Worker to answer a view and Variables to show `groups`, saying on failure what the
 * recovery Workers said and what Variables show.
 */
async function variablesShow(cdp, groups, what) {
  await waitFor(
    cdp,
    `${answered(LAST)} && JSON.stringify(${GROUPS}) === ${JSON.stringify(JSON.stringify(groups))}`,
    REPLY_MS,
    what,
  ).catch(async (error) => {
    const log = await value(
      cdp,
      `window.__workers.filter((each) => each.url.includes('recovery.worker')).map((each) => each.log)`,
    );
    const shown = await value(cdp, `document.querySelector('[data-debug-variables]')?.innerText`);
    throw new Error(
      `${error.message}; recovery Workers: ${JSON.stringify(log)}; expected: ${JSON.stringify(groups)}; shown: ${JSON.stringify(shown)}`,
    );
  });
}

/**
 * Takes a Step and loses the engine as Variables ask its view, so that they hold no view of the publication shown: the
 * case in which a loss's recovery searches (one they held of an earlier publication goes). Resolves, the loss's dialog
 * open, with the groups recovery should show: `groups` with their step's number one on.
 */
async function loseUnviewed(cdp, groups) {
  await evaluate(cdp, `window.__loseOnView = 'armed'`);
  await step(cdp);
  await waitFor(
    cdp,
    `document.querySelector('${STOP}')?.getAttribute('data-stop') === 'loss'`,
    8_000,
    "the loss as Variables ask the Step's view",
  );
  await evaluate(cdp, `window.__refuseRestart = false`);
  return JSON.parse(
    JSON.stringify(groups).replace(/"step(\d+)"/gu, (_, count) => `"step${Number(count) + 1}"`),
  );
}

export async function debugRecoveryScenario(cdp, origin, build) {
  await setViewport(cdp, 1440, 900);
  const tracker = await addInitScript(cdp, WORKERS);
  try {
    // A loss where Variables hold the view of the publication shown: they keep it, and nothing is searched.
    const kept = await stepsWithVariables(cdp, origin);
    await loseAndAskVariables(cdp);
    await delay(1_000);
    expect(
      (await value(cdp, recovering())).length === 0 && !(await value(cdp, LOADING)),
      "No search where Variables hold the view",
      await value(cdp, recovering()),
    );
    expect(
      JSON.stringify(await value(cdp, GROUPS)) === JSON.stringify(kept),
      "Variables keep the view they held",
      await value(cdp, GROUPS),
    );

    // Without a view held, and the page's commits of the rows held: the search waits for them, saying Loading; once
    // committed, Variables show the recovered point from one recovery Worker, and closing the dialog ends it.
    const two = await stepsWithVariables(cdp, origin);
    await evaluate(cdp, `window.__commits.mode = 'hold'`);
    const three = await loseUnviewed(cdp, two);
    await waitFor(cdp, LOADING, 8_000, "Loading while the commits are held").catch(
      async (error) => {
        const seen = await value(
          cdp,
          `[${recovering()}, ${LAST}?.log, document.querySelector('[data-debug-variables]')?.innerText]`,
        );
        throw new Error(`${error.message}: ${JSON.stringify(seen)}`);
      },
    );
    await delay(1_000);
    expect(
      (await value(cdp, LOADING)) &&
        !(await value(cdp, `${LAST}.log.some((line) => line.includes('"lease"'))`)),
      "No lease before the commits",
      await value(cdp, `${LAST}.log`),
    );
    const playroom = playroomBuild();
    if (!readsRecordings(playroom)) {
      // A replay loads the build first: no load held means none began.
      build.hold(true);
      const loads = build.held();
      await evaluate(cdp, `window.__releaseCommits()`);
      const said = (reply) => `${LAST}.log.some((line) => line.startsWith('from ${reply}'))`;
      const unread = `${said('{"kind":"returned","read":true}')} && ${said('{"kind":"recovered","point":null}')} && document.querySelector('[data-debug-variables]')?.innerText.includes('Unavailable') === true`;
      await recordingRefused(
        "debugRecovery",
        "the recovery",
        playroom,
        {
          press: async () => {},
          refused: async () =>
            (await value(cdp, unread)) && build.held() === loads
              ? "the recovery Worker read the recording and answered with no point, and the build was not loaded once; Variables show Unavailable"
              : null,
          played: () =>
            value(
              cdp,
              `${answered(LAST)} && JSON.stringify(${GROUPS}) === ${JSON.stringify(JSON.stringify(three))}`,
            ),
        },
        REPLY_MS,
      );
      build.hold(false);
      return;
    }
    await evaluate(cdp, `window.__releaseCommits()`);
    await variablesShow(cdp, three, "the recovered point once the held commits arrived");
    const holding = await value(cdp, recovering());
    expect(
      holding.filter((each) => !each.ended).length === 1 && (await value(cdp, `${LAST}.leased`)),
      "One recovery Worker, lent the recording, holds the point",
      holding,
    );
    await physicalClick(cdp, `${STOP} [data-session-error-close]`);
    await waitFor(cdp, visible(START), 8_000, "the start page after the loss dialog");
    await waitFor(cdp, `${LAST}.ended`, 8_000, "the dialog's close ending the recovery Worker");

    // A recovery Worker that reports a failure while the page's commits are held: Unavailable at once, before they
    // commit, and no lease is lent.
    const failing = await stepsWithVariables(cdp, origin);
    await evaluate(cdp, `window.__commits.mode = 'hold'`);
    await loseUnviewed(cdp, failing);
    await waitFor(cdp, LOADING, 8_000, "Loading before the failure");
    await evaluate(
      cdp,
      `${LAST}.worker.dispatchEvent(new ErrorEvent('error', { message: 'failed by the smoke' }))`,
    );
    await waitFor(cdp, UNAVAILABLE, 8_000, "Unavailable while the commits are held");
    expect(
      !(await value(cdp, `${LAST}.log.some((line) => line.includes('"lease"'))`)),
      "No lease to a Worker that failed",
      await value(cdp, `${LAST}.log`),
    );
    await evaluate(cdp, `window.__releaseCommits(); window.__commits.mode = null`);
    await physicalClick(cdp, OFFER);
    await step(cdp);

    // A recovery Worker that reports a failure once Debug asked the view of the point it recovered, before it answers:
    // Unavailable.
    const asked = await stepsWithVariables(cdp, origin);
    await evaluate(cdp, `window.__failOnView = true`);
    await loseUnviewed(cdp, asked);
    await waitFor(cdp, UNAVAILABLE, REPLY_MS, "Unavailable after a failure at the first view");
    expect(
      (await value(cdp, `${LAST}.log`)).some((line) =>
        line.startsWith('from {"kind":"recovered","point":{'),
      ) && !(await value(cdp, answered(LAST))),
      "The failure came after the point and before its view",
      await value(cdp, `${LAST}.log`),
    );
    await physicalClick(cdp, OFFER);
    await step(cdp);

    // A recovery Worker whose Web Locks refuse the lock of its life: it reports that as a failure, and Variables say
    // Unavailable.
    await evaluate(cdp, `localStorage.setItem('__smokeRefuseLock', '1')`);
    const refusing = await stepsWithVariables(cdp, origin);
    await loseUnviewed(cdp, refusing);
    await waitFor(cdp, UNAVAILABLE, REPLY_MS, "Unavailable after the Worker's lock was refused");
    expect(
      (await value(cdp, `${LAST}.log`)).some((line) => line.startsWith("error ")) &&
        !(await value(cdp, `${LAST}.log`)).some((line) => line.includes('"alive"')),
      "The refused lock reported as the Worker's error, with no alive",
      await value(cdp, `${LAST}.log`),
    );
    await evaluate(cdp, `localStorage.removeItem('__smokeRefuseLock')`);
    await physicalClick(cdp, OFFER);
    await step(cdp);

    // A refused commit of the publication's rows, taken with Variables hidden so that none holds its view: no row of it is
    // committed, so nothing is searched and Variables show no view; Continue goes on. Where the commit refused holds the
    // publication's own witness, a recovery Worker starts; it is lent no cut and ends (#7729).
    await stepsWithVariables(cdp, origin);
    await showTab(cdp, "now");
    await evaluate(cdp, `window.__commits.mode = 'refuse'`);
    await step(cdp);
    await waitFor(cdp, `window.__commits.refused > 0`, REPLY_MS, "a refused commit");
    const earlier = (await value(cdp, recovering())).length;
    await loseAndAskVariables(cdp);
    await delay(1_000);
    await waitFor(
      cdp,
      `${RECOVERIES}.every((each) => each.ended) && !${LOADING}`,
      REPLY_MS,
      "No recovery Worker left after a refused commit",
    );
    expect(
      (await value(cdp, recovering())).length <= earlier + 1 &&
        !(await value(cdp, `${RECOVERIES}.some((each) => each.leased)`)),
      "No search after a refused commit",
      await value(cdp, `${RECOVERIES}.map((each) => each.log)`),
    );
    expect(
      (await value(cdp, GROUPS)).length === 0,
      "No view of the Step after a refused commit",
      await value(cdp, GROUPS),
    );
    await evaluate(cdp, `window.__commits.mode = null`);
    await physicalClick(cdp, OFFER);
    await step(cdp);

    // A search that ends without the point, its replay's build refused: Variables say Unavailable; Continue goes on.
    const lacking = await stepsWithVariables(cdp, origin);
    build.refuse(true);
    await loseUnviewed(cdp, lacking);
    await waitFor(
      cdp,
      visible("[data-debug-recovery-unavailable]"),
      REPLY_MS,
      "Unavailable after a search without a point",
    ).catch(async (error) => {
      const seen = await value(
        cdp,
        `[${recovering()}, ${LAST}?.log, document.querySelector('[data-debug-variables]')?.innerText]`,
      );
      throw new Error(`${error.message}: ${JSON.stringify(seen)}`);
    });
    expect(
      await value(cdp, `${LAST}.ended`),
      "No recovery Worker after a search without a point",
      false,
    );
    build.refuse(false);
    await physicalClick(cdp, OFFER);
    await step(cdp);

    // While the recovery Worker's replay waits for the build: Loading; Continue goes on as without it, and the Worker,
    // ended, publishes nothing.
    const five = await stepsWithVariables(cdp, origin);
    build.hold(true);
    const held = build.held();
    await loseUnviewed(cdp, five);
    for (let tries = 0; build.held() === held && tries < 300; tries += 1) await delay(100);
    expect(build.held() > held, "The recovery Worker's replay waits for the build", build.held());
    expect(await value(cdp, LOADING), "Variables show Loading while recovery searches", false);
    await physicalClick(cdp, OFFER);
    await waitFor(cdp, `${LAST}.ended`, 8_000, "Continue ending the recovery Worker");
    build.hold(false);
    await step(cdp);
    expect(
      !(await value(cdp, LOADING)) && (await value(cdp, recovering())).every((each) => each.ended),
      "No Loading and no recovery Worker after Continue",
      await value(cdp, recovering()),
    );

    // The recording deleted while the recovery Worker proves: its read closed, nothing blocks the deletion, and the
    // Worker ends unheard, its point of a recording the page no longer holds.
    const six = await stepsWithVariables(cdp, origin);
    build.hold(true);
    const proving = build.held();
    await loseUnviewed(cdp, six);
    for (let tries = 0; build.held() === proving && tries < 300; tries += 1) await delay(100);
    expect(
      build.held() > proving,
      "The replay waits for the build before the deletion",
      build.held(),
    );
    const deleted = await evaluate(
      cdp,
      `return ${RECORDINGS}.then((names) => Promise.all(names.map((name) => new Promise((settle) => { const deleting = indexedDB.deleteDatabase(name); deleting.onsuccess = () => settle('deleted'); deleting.onblocked = () => settle('blocked'); deleting.onerror = () => settle('failed'); }))));`,
    );
    expect(
      deleted.length > 0 && deleted.every((each) => each === "deleted"),
      "The deletion during the proof",
      deleted,
    );
    await waitFor(cdp, `${LAST}.ended`, 8_000, "the deletion ending the recovery Worker");
    build.hold(false);
    await delay(500);
    expect(!(await value(cdp, answered(LAST))), "No recovered view after the deletion", true);
    await physicalClick(cdp, OFFER);
    await step(cdp);

    // While the recovery Worker's open of the recording is held: Continue goes on at once, writing nothing to that
    // recording meanwhile (here it goes to another; at its end, `debug-recording-loss.test.ts`); the read, once its open
    // arrives, closes without a transaction, and only then does its Worker end.
    await evaluate(cdp, `localStorage.setItem('__smokeHoldOpen', '1')`);
    const seven = await stepsWithVariables(cdp, origin);
    const [reading] = await recordings(cdp);
    await loseUnviewed(cdp, seven);
    await waitFor(
      cdp,
      `${LAST}?.openHeld === true`,
      REPLY_MS,
      "the recovery Worker's open held",
    ).catch(async (error) => {
      const seen = await value(cdp, `[${recovering()}, ${LAST}?.log, ${GROUPS}, ${LOADING}]`);
      throw new Error(`${error.message}: ${JSON.stringify(seen)}`);
    });
    await physicalClick(cdp, OFFER);
    const writes = `window.__commits.writes[${JSON.stringify(reading)}] ?? 0`;
    const before = await value(cdp, writes);
    await step(cdp);
    expect(!(await value(cdp, `${LAST}.ended`)), "The Worker waits for its read to close", true);
    expect(
      (await value(cdp, writes)) === before,
      "No write to the recording while its read is open",
      await value(cdp, writes),
    );
    await evaluate(cdp, `${LAST}.worker.postMessage('__smokeReleaseOpen')`);
    await waitFor(cdp, `${LAST}.ended`, 8_000, "the Worker ending once its read closed");
    expect(
      (await value(cdp, `${LAST}.transactions`)) === 0,
      "A read returned before its open arrived starts no transaction",
      await value(cdp, `${LAST}.transactions`),
    );

    // The recovery Worker gone without a word while its open is held: Variables say Unavailable, and a Clear after the
    // dialog's close lets the recording go.
    const silent = await stepsWithVariables(cdp, origin);
    const [left] = await recordings(cdp);
    await loseUnviewed(cdp, silent);
    await waitFor(
      cdp,
      `${LAST}?.openHeld === true`,
      REPLY_MS,
      "the open held before the Worker vanishes",
    );
    await vanish(cdp);
    await waitFor(cdp, UNAVAILABLE, 8_000, "Unavailable once the Worker vanished");
    expect(await value(cdp, `${LAST}.ended`), "The page ended the vanished Worker", false);
    await physicalClick(cdp, `${STOP} [data-session-error-close]`);
    await waitFor(cdp, visible(START), 8_000, "the start page after the vanished Worker");
    await clearSavedData(cdp);
    await waitFor(cdp, CLEARED, REPLY_MS, "the Clear after the vanished Worker");
    await waitUntil(
      cdp,
      async () => !(await recordings(cdp)).includes(left),
      8_000,
      "the recording let go after the vanished Worker",
    );

    // A Start, and a Clear, while the read of a recovery the dialog's close revoked waits for its open: Start goes on,
    // Clear waits for the read; the read starts no transaction and closes, its Worker ends, then the recording goes. A
    // Clear whose read's Worker vanishes instead goes on once it is gone.
    for (const action of ["Start", "Clear", "Clear, the Worker vanishing"]) {
      const shown = await stepsWithVariables(cdp, origin);
      const [lost] = await recordings(cdp);
      await loseUnviewed(cdp, shown);
      await waitFor(cdp, `${LAST}?.openHeld === true`, REPLY_MS, `the open held before ${action}`);
      await physicalClick(cdp, `${STOP} [data-session-error-close]`);
      await waitFor(cdp, visible(START), 8_000, `the start page before ${action}`);
      if (action === "Start") {
        await physicalClick(cdp, START);
        await step(cdp);
      } else await clearSavedData(cdp);
      expect(
        !(await value(cdp, `${LAST}.ended`)),
        `The Worker waits for its read after ${action}`,
        true,
      );
      expect(
        (await recordings(cdp)).includes(lost),
        `The recording held while its read is open after ${action}`,
        lost,
      );
      if (action !== "Start")
        expect(!(await value(cdp, CLEARED)), "Clear waits for the read", true);
      if (action === "Clear, the Worker vanishing") await vanish(cdp);
      else await evaluate(cdp, `${LAST}.worker.postMessage('__smokeReleaseOpen')`);
      await waitFor(cdp, `${LAST}.ended`, 8_000, `the Worker ending after ${action}`);
      if (action !== "Start")
        await waitFor(cdp, CLEARED, REPLY_MS, "the Clear once the read closed");
      await waitUntil(
        cdp,
        async () => !(await recordings(cdp)).includes(lost),
        8_000,
        `the recording let go after ${action}`,
      );
      expect(
        (await value(cdp, `${LAST}.transactions`)) === 0,
        `A read returned before its open arrived starts no transaction (${action})`,
        await value(cdp, `${LAST}.transactions`),
      );
    }
    // Every recovery Worker ended: none of their locks is held or asked for.
    await waitUntil(
      cdp,
      async () => (await evaluate(cdp, `return ${RECOVERY_LOCKS};`)).length === 0,
      8_000,
      "no recovery Worker's lock left",
    );

    // The document replaced while its recovery Worker holds the point shown: once the old document is gone, neither the
    // recording's lock nor the Worker's lock, nor the page's request for it, is left.
    await evaluate(cdp, `localStorage.removeItem('__smokeHoldOpen')`);
    const replaced = await loseUnviewed(cdp, await stepsWithVariables(cdp, origin));
    await variablesShow(cdp, replaced, "the recovered point before the document is replaced");
    const [old] = await recordings(cdp);
    const lives = await evaluate(cdp, `return ${RECOVERY_LOCKS};`);
    expect(lives.length === 2, "The Worker's lock held, and asked for by the page", lives);
    await navigate(cdp, `${origin}/player/?package=recording-space`);
    await waitFor(cdp, visible(START), REPLY_MS, "the new document's start page");
    await waitUntil(
      cdp,
      async () =>
        !(await recordings(cdp)).includes(old) &&
        (await evaluate(cdp, `return ${RECOVERY_LOCKS};`)).length === 0,
      8_000,
      "nothing of the replaced document's locks left",
    );
  } finally {
    await evaluate(cdp, `localStorage.removeItem('__smokeHoldOpen')`).catch(() => {});
    await evaluate(cdp, `localStorage.removeItem('__smokeRefuseLock')`).catch(() => {});
    build.refuse(false);
    build.hold(false);
    await removeInitScript(cdp, tracker);
  }
}
