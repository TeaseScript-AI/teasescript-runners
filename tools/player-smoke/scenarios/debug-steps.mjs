// Debug's Step and Run on a session of generated code (#3027, docs/DEBUGGER.md "Execution modes"): the Steps section
// in its states (the prepared Start, armed and not; at a stop of each phase; running; no debug form), Now at a stop, and
// the panel at 360 px, as pictures for the look's review. `PLAYER_SMOKE_PICTURES` names the folder they go to; unset,
// none is written.
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  addInitScript,
  delay,
  evaluate,
  loaded,
  navigate,
  physicalClick,
  pressEscape,
  removeInitScript,
  picture,
  setViewport,
  value,
  visible,
  waitFor,
} from "../driver.mjs";
import { tone } from "./generated-media.mjs";

const START = "[data-session-start]";
const LAUNCHER = '[data-tools-focus="launcher:Debug"]';
const STEP = '[data-debug-steps-action="step"]';
const RUN = '[data-debug-steps-action="run"]';
const line = `(document.querySelector('[data-debug-steps-line]')?.textContent.trim() ?? null)`;
const lineIs = (text) => `${line} === ${JSON.stringify(text)}`;
const place = `(document.querySelector('[data-debug-steps-place]')?.textContent.trim() ?? null)`;
/** Whether Steps stands at a stop: before `phase` (its words), at `at`. */
const stopIs = (phase, at) =>
  `${lineIs(`Stopped before ${phase}`)} && ${place} === ${JSON.stringify(at)}`;
const placeIs = (at) => `${place} === ${JSON.stringify(at)}`;
const enabled = (selector) => `document.querySelector('${selector}')?.disabled === false`;
const atStop = `(${line}?.startsWith("Stopped before") ?? false)`;
const stopShown = `JSON.stringify([${line}, ${place}])`;
/** Whether Now shows the session waiting at the `wait` at `at` (its path and line). */
const waitingAt = (at) =>
  `document.querySelector('[data-debug-now-waiting]')?.textContent.replace(/\\s+/g, ' ').trim() === ${JSON.stringify(`Wait · ${at}`)}`;

/** Whether a press at the middle of `selector`'s element reaches it: shown, and not under a drawer or overlay. */
const pressable = (selector) => `(() => {
  const element = document.querySelector('${selector}');
  const box = element?.getBoundingClientRect();
  return !!box && box.width > 0 && element.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
})()`;

/** Whether the Debug panel stands inside the viewport, its opening done. */
const settled = `(() => {
  const box = document.querySelector('[data-debug-panel]')?.getBoundingClientRect();
  return !!box && box.left >= 0 && box.right <= innerWidth && !document.getAnimations().some((each) => each.playState === 'running');
})()`;

/** Turns Settings' Debug menu on and opens the Debug panel. */
async function openDebug(cdp) {
  if (!(await value(cdp, visible("[data-settings-trigger]"))))
    await physicalClick(cdp, "[data-player-top-bar] [data-sidebar=trigger]");
  await waitFor(cdp, visible("[data-settings-trigger]"));
  await physicalClick(cdp, "[data-settings-trigger]");
  await waitFor(cdp, visible('[data-player-setting="debug-menu"]'));
  await physicalClick(cdp, '[data-player-setting="debug-menu"]');
  await waitFor(
    cdp,
    `document.querySelector('[data-player-setting="debug-menu"]')?.getAttribute('aria-checked') === 'true'`,
  );
  await pressEscape(cdp);
  await waitFor(cdp, `!document.querySelector('[data-player-settings]')`);
  if (!(await value(cdp, pressable('[data-debug-tab="now"]')))) {
    if (!(await value(cdp, visible(LAUNCHER))))
      await physicalClick(cdp, "[data-player-top-bar] [data-sidebar=trigger]");
    await waitFor(cdp, visible(LAUNCHER));
    await physicalClick(cdp, LAUNCHER);
  }
  await waitFor(cdp, pressable('[data-debug-tab="now"]'));
}

async function press(cdp, selector) {
  await waitFor(cdp, pressable(selector));
  await physicalClick(cdp, selector);
}

/**
 * Presses Step at each stop until `reached` holds, once a stop: the next press waits until the page shows the step left
 * the stop it pressed at, so a page slow to show a step takes no second one past `what` (#5094). A stop is told from
 * the next by its line and place; each may take 8 s to show.
 */
export async function stepUntil(cdp, reached, what, pressStep = () => press(cdp, STEP)) {
  for (let presses = 0; presses <= 8; presses += 1) {
    await waitFor(
      cdp,
      `${reached} || ${atStop}`,
      8_000,
      `Step showed no stop on its way to ${what}`,
    );
    if (await value(cdp, reached)) return;
    const pressedAt = await value(cdp, stopShown);
    await pressStep();
    await waitFor(
      cdp,
      `${stopShown} !== ${JSON.stringify(pressedAt)}`,
      8_000,
      `Step did not leave ${pressedAt} on its way to ${what}`,
    );
  }
  throw new Error(`Step never reached ${what}: ${await value(cdp, stopShown)}`);
}

/**
 * `debug-steps` played with Debug at `width`: the prepared Start, armed by Step; started before its first statement;
 * stepped into its `repeat` and its timer's block; Run.
 */
async function stepThrough(cdp, origin, width, height, prefix) {
  await setViewport(cdp, width, height);
  await navigate(cdp, `${origin}/player/?package=debug-steps`);
  await waitFor(cdp, visible(START));
  await openDebug(cdp);
  await waitFor(
    cdp,
    `${lineIs("Choose Step to stop before the first statement when you start.")} && ${enabled(STEP)}`,
  );
  await picture(cdp, `${prefix}-start`);
  await press(cdp, STEP);
  await waitFor(
    cdp,
    lineIs("The session will stop before its first statement when you start. Run cancels this."),
  );
  await picture(cdp, `${prefix}-start-armed`);
  // The panel may cover the start page on a narrow screen.
  if (!(await value(cdp, pressable(START)))) await pressEscape(cdp);
  await press(cdp, START);
  await waitFor(cdp, stopIs("the statement", "main.tease:1:1"), 8_000, "the first stop");
  // The stop opens the panel: the picture waits until it has settled, with Step and Now in view.
  await waitFor(
    cdp,
    `${settled} && ${pressable(STEP)} && ${pressable('[data-debug-tab="now"]')}`,
    8_000,
    "the panel",
  );
  await picture(cdp, `${prefix}-stop`);
  await press(cdp, STEP);
  await waitFor(cdp, stopIs("the loop", "main.tease:2:1"), 8_000, "the loop's stop");
  await picture(cdp, `${prefix}-stop-loop`);
  await press(cdp, STEP);
  await waitFor(cdp, placeIs("main.tease:3:3"), 8_000, "the round's statement");
  await press(cdp, STEP);
  await waitFor(cdp, stopIs("the next round", "main.tease:2:1"), 8_000, "the next round's stop");
  await picture(cdp, `${prefix}-stop-round`);
  // The second round, then the `if`'s condition.
  await stepUntil(cdp, stopIs("the condition", "main.tease:5:4"), "the condition");
  await picture(cdp, `${prefix}-stop-condition`);
  // On to the wait, where Step stays armed, and into the timer's block when it fires (#3897).
  await stepUntil(cdp, placeIs("main.tease:9:3"), "the timer's block");
  // Now's call chain, open, names the timer's block the stop stands in.
  await value(
    cdp,
    `document.querySelector('[data-debug-now-calls-toggle]')?.scrollIntoView({ block: 'center' })`,
  );
  await press(cdp, "[data-debug-now-calls-toggle]");
  await waitFor(cdp, visible("[data-debug-now-calls]"), 8_000, "the call chain");
  await picture(cdp, `${prefix}-stop-timer`);
  await press(cdp, RUN);
  await waitFor(cdp, lineIs("Stepping off"), 8_000, "Run");
  await picture(cdp, `${prefix}-running`);
}

/** The pictures of `debug-steps` at 1440 and 360 px. */
export async function debugStepsScenario(cdp, origin) {
  await stepThrough(cdp, origin, 1440, 900, "wide");
  await stepThrough(cdp, origin, 360, 780, "narrow");
}

/**
 * The panel at a stop it is open for: open on Variables, the first stop keeps that tab; closed by a click while a Step's
 * reply is under way, the stop it reaches opens it on Now.
 */
export async function debugStepsPanelScenario(cdp, origin) {
  await setViewport(cdp, 1440, 900);
  await navigate(cdp, `${origin}/player/?package=debug-steps`);
  await waitFor(cdp, visible(START));
  await openDebug(cdp);
  await waitFor(cdp, enabled(STEP));
  await press(cdp, STEP);
  await press(cdp, '[data-debug-tab="variables"]');
  await press(cdp, START);
  await waitFor(cdp, placeIs("main.tease:1:1"), 8_000, "the first stop");
  await waitFor(
    cdp,
    `${settled} && ${pressable('[data-debug-tab="variables"]')}`,
    8_000,
    "the panel",
  );
  const selected = (tab) =>
    `document.querySelector('[data-debug-tab="${tab}"]')?.getAttribute('aria-selected') === 'true'`;
  if (!(await value(cdp, selected("variables"))))
    throw new Error("The first stop took the open panel off Variables.");
  await picture(cdp, "wide-stop-open-variables");
  // Step, and the panel closed before its reply: the next stop opens it again, on Now.
  await value(
    cdp,
    `(() => {
      document.querySelector('${STEP}').click();
      document.querySelector('${LAUNCHER}').click();
    })()`,
  );
  await waitFor(
    cdp,
    `${placeIs("main.tease:2:1")} && ${selected("now")}`,
    8_000,
    "the panel opened on Now",
  );
}

/** `wait-say`, whose build a tool wrote: Steps says it has no debug form, and why. */
export async function debugStepsUnavailableScenario(cdp, origin) {
  await setViewport(cdp, 1440, 900);
  await navigate(cdp, `${origin}/player/?package=wait-say`);
  await waitFor(cdp, visible(START));
  await openDebug(cdp);
  await waitFor(
    cdp,
    lineIs("Stepping is not available for this Tease."),
    8_000,
    "the unavailable line",
  );
  await picture(cdp, "wide-unavailable");
}

const sessionKept = `Promise.all(['teasescript-debug-rooms', 'teasescript-kept-sessions'].map((name) => new Promise((resolve) => {
  const request = indexedDB.open(name);
  request.onsuccess = () => {
    const database = request.result;
    if (!database.objectStoreNames.contains('sessions')) return resolve(false);
    const count = database.transaction('sessions').objectStore('sessions').count();
    count.onsuccess = () => { database.close(); resolve(count.result > 0); };
    count.onerror = () => resolve(false);
  };
  request.onerror = () => resolve(false);
}))).then((kept) => kept.includes(true))`;

/** Reloads the page, which keeps what the visit stored. */
async function reload(cdp) {
  await cdp.call("Page.reload");
  await loaded(cdp);
}

/** The scopes each kept-session store holds, for a diagnosis. */
function keptScopes(cdp) {
  return evaluate(
    cdp,
    `return Promise.all(['teasescript-debug-rooms', 'teasescript-kept-sessions'].map((name) => new Promise((resolve) => {
      const request = indexedDB.open(name);
      request.onsuccess = () => {
        const database = request.result;
        if (!database.objectStoreNames.contains('sessions')) return resolve(name + ': none');
        const all = database.transaction('sessions').objectStore('sessions').getAll();
        all.onsuccess = () => resolve(name + ': ' + all.result.map((record) => record.scope).join(','));
      };
      request.onerror = () => resolve(name + ': error');
    })))`,
  );
}

/**
 * A copy of `debug-steps` at `packagesRoot`, served at `origin`: a session kept at a stop, then a tool writes the
 * package's build, so it has no debug form, and the page loads again: the start page's card says why the kept stop
 * cannot continue, at 1440 and 360 px.
 */
export async function debugStepsKeptScenario(cdp, origin, packagesRoot) {
  await setViewport(cdp, 1440, 900);
  await navigate(cdp, `${origin}/player/?package=debug-steps`);
  await waitFor(cdp, visible(START));
  await openDebug(cdp);
  await waitFor(cdp, enabled(STEP), 8_000, "Step");
  await press(cdp, STEP);
  await press(cdp, START);
  await waitFor(cdp, stopIs("the statement", "main.tease:1:1"), 8_000, "the first stop");
  await press(cdp, STEP);
  await waitFor(cdp, stopIs("the loop", "main.tease:2:1"), 8_000, "the loop's stop");
  for (const deadline = Date.now() + 8_000; !(await evaluate(cdp, `return ${sessionKept}`));) {
    if (Date.now() > deadline) throw new Error("The stop was not kept.");
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  // Loaded again with the debug form (a reload keeps what the visit stored; `navigate` starts a visit without it), the
  // page offers Continue.
  await reload(cdp);
  await waitFor(cdp, visible(START), 8_000, "the start page again");
  const offered = await value(cdp, `document.querySelector('${START}')?.textContent.trim()`);
  if (!offered.startsWith("Continue")) throw new Error(`A reload at the stop offers ${offered}.`);
  // The server's own release build, written into the folder as a tool writes one: the same plan, no debug form.
  const response = await fetch(`${origin}/dev-package/debug-steps/generated-build.json`);
  if (!response.ok) throw new Error(`The release build was not served: ${response.status}`);
  await writeFile(join(packagesRoot, "debug-steps", "generated-build.json"), await response.text());
  const card = "[data-outdated-session]";
  for (const [width, height, prefix] of [
    [1440, 900, "wide"],
    [360, 780, "narrow"],
  ]) {
    await setViewport(cdp, width, height);
    await reload(cdp);
    await waitFor(cdp, visible(card), 8_000, "the card").catch(async (error) => {
      await picture(cdp, `${prefix}-kept-failure`);
      const shown = await value(
        cdp,
        "`${location.search} ${document.body.innerText.slice(0, 600)}`",
      );
      const kept = await keptScopes(cdp);
      throw new Error(`${error.message}; the page shows: ${shown}; kept: ${JSON.stringify(kept)}`);
    });
    // The panel may cover the start page on a narrow screen.
    if (!(await value(cdp, pressable(START)))) await pressEscape(cdp);
    await waitFor(
      cdp,
      `${pressable(START)} && !document.getAnimations().some((each) => each.playState === 'running')`,
      8_000,
      "the start page",
    );
    await picture(cdp, `${prefix}-kept-unavailable`);
  }
  // Its reason under Technical details.
  await press(cdp, `${card} [data-problem-technical-toggle]`);
  await waitFor(
    cdp,
    `document.querySelector('${card}')?.textContent.includes('The prebuilt version')`,
    8_000,
    "the reason",
  );
  await picture(cdp, "narrow-kept-unavailable-details");
  const text = await value(cdp, `document.querySelector('${card}')?.textContent ?? ''`);
  for (const part of [
    "Debug isn't available for this Tease right now, so this session can't continue yet.",
    "Try again later, or choose Start debug session to start over (this replaces the kept session).",
    "The prebuilt version of this Tease has no stepping support.",
  ])
    if (!text.includes(part)) throw new Error(`The card lacks "${part}": ${text}`);
  // Start begins anew: the card goes.
  await press(cdp, START);
  await waitFor(cdp, `!document.querySelector('${card}')`, 8_000, "the session");
}

/** `debug-steps` replaced by a script that plays a tone on repeat while it waits, then says `b` and waits a minute. */
export const DEBUG_STEPS_AUDIO_FILES = Object.freeze({
  "main.tease": [
    'playAudio(file: "tone.wav", async: true, repeat: true)',
    'say "a", instant',
    "wait 2 s",
    'say "b", instant',
    "wait 60 s",
    "exit",
  ].join("\n"),
  "tone.wav": tone(3_000),
});

/**
 * A live audio element across a statement stop: with Step armed during the first wait, +10 s jumps and ends at the stop
 * before `say "b"`, where the tone is paused and never played again, and stands still while the stop holds; Run plays
 * it again.
 */
export async function debugStepsAudioScenario(cdp, origin) {
  await setViewport(cdp, 1440, 900);
  // Counts each media play, and keeps the elements played, from the next document.
  const identifier = await addInitScript(
    cdp,
    `window.__plays = 0;
      window.__media = new Set();
      const play = HTMLMediaElement.prototype.play;
      HTMLMediaElement.prototype.play = function () {
        window.__plays += 1;
        window.__media.add(this);
        return play.call(this);
      };`,
  );
  try {
    await navigate(cdp, `${origin}/player/?package=debug-steps`);
    await waitFor(cdp, visible(START));
    await openDebug(cdp);
    await press(cdp, START);
    const playing = "[...window.__media].some((element) => !element.paused)";
    await waitFor(cdp, playing, 8_000, "the tone plays");
    // Step pressed before the wait starts stops before a statement ahead of it (#5612).
    await waitFor(cdp, waitingAt("main.tease:3"), 8_000, "the first wait");
    await waitFor(cdp, enabled(STEP), 8_000, "Step");
    await press(cdp, STEP);
    await waitFor(cdp, lineIs("Step stops before the next statement."), 8_000, "Step armed");
    const plays = await value(cdp, "window.__plays");
    await press(cdp, '[data-development-time-action="advance-10s"]');
    await waitFor(
      cdp,
      stopIs("the statement", "main.tease:4:1"),
      8_000,
      "the stop the jump reached",
    );
    const paused = "[...window.__media].every((element) => element.paused)";
    await waitFor(cdp, paused, 2_000, "the tone paused at the stop");
    const position = await value(
      cdp,
      "[...window.__media].map((element) => element.currentTime).join()",
    );
    await delay(800);
    const after = await value(
      cdp,
      "[...window.__media].map((element) => element.currentTime).join()",
    );
    if (position !== after) throw new Error(`The tone moved at the stop: ${position} → ${after}`);
    const playsAtStop = await value(cdp, "window.__plays");
    if (playsAtStop !== plays)
      throw new Error(
        `The tone was played ${playsAtStop - plays} times from the jump to the stop.`,
      );
    await press(cdp, RUN);
    await waitFor(cdp, playing, 8_000, "the tone plays after Run");
  } finally {
    await removeInitScript(cdp, identifier);
  }
}

export const DEBUG_STEPS_AUDIO_ENDED_FILES = Object.freeze({
  "main.tease": [
    'playAudio(file: "tone.wav", async: true, repeat: true)',
    "wait 6 s",
    'say "after", instant',
    "wait 60 s",
    "exit",
  ].join("\n"),
  "tone.wav": tone(1_400),
});

/**
 * A jump that reaches a stop while its media already stand still: with Step armed in the wait, +10 s runs while the
 * jump's `stepTime` reply, the tone's `ended` handler, the page's intervals and the clock's timed wake-ups are held, until
 * the element has played to its natural end, which no other play restarts while the jump runs; the reply then
 * publishes the stop, where the jump's seek of the ended element calls no `play()`. Run plays it again.
 */
export async function debugStepsAudioEndedScenario(cdp, origin) {
  await setViewport(cdp, 1440, 900);
  const identifier = await addInitScript(
    cdp,
    `window.__witness = { plays: 0, seeks: 0, element: null, hold: false, sampling: true, id: null, held: [], ended: null };
      const play = HTMLMediaElement.prototype.play;
      HTMLMediaElement.prototype.play = function () {
        if (this.src.endsWith("tone.wav")) {
          window.__witness.plays += 1;
          window.__witness.element = this;
          // A play the media device's seek after a jump makes (\`jumped\` on its call stack).
          const seek = /\\.jumped \\(/.test(new Error().stack ?? "");
          if (seek) window.__witness.seeks += 1;
          // While the jump runs, the ended tone stays ended: the samples of its steps would restart it before the stop
          // shows, which a real run meets only when a sample comes first.
          else if (!window.__witness.sampling) return Promise.resolve();
        }
        return play.call(this);
      };
      const setInterval = window.setInterval;
      window.setInterval = function (callback, delay, ...args) {
        return setInterval(function (...values) {
          if (window.__witness.sampling) callback.apply(this, values);
        }, delay, ...args);
      };
      // The scene clock's wake-ups wait too: an observation would sample the media before the jump's reply shows.
      window.__witness.deferred = [];
      const setTimeout = window.setTimeout;
      window.setTimeout = function (callback, delay, ...args) {
        return setTimeout(function (...values) {
          if (window.__witness.sampling || !(delay > 0)) callback.apply(this, values);
          else window.__witness.deferred.push(() => callback.apply(this, values));
        }, delay, ...args);
      };
      const listenToElement = HTMLMediaElement.prototype.addEventListener;
      HTMLMediaElement.prototype.addEventListener = function (type, callback, options) {
        if (type !== "ended") return listenToElement.call(this, type, callback, options);
        return listenToElement.call(this, type, (event) => {
          if (!window.__witness.sampling && this.src.endsWith("tone.wav"))
            window.__witness.ended = () => callback.call(this, event);
          else callback.call(this, event);
        }, options);
      };
      const postMessage = Worker.prototype.postMessage;
      Worker.prototype.postMessage = function (request, ...rest) {
        if (window.__witness.hold && request.op === "stepTime" && window.__witness.id === null) {
          window.__witness.worker = this;
          window.__witness.id = request.id;
        }
        return postMessage.call(this, request, ...rest);
      };
      const listen = Worker.prototype.addEventListener;
      Worker.prototype.addEventListener = function (type, callback, options) {
        if (type !== "message") return listen.call(this, type, callback, options);
        return listen.call(this, type, (event) => {
          // A recording save can follow the reply with the same id. The recorder needs both in order.
          const jump = window.__witness;
          if (jump.hold && this === jump.worker && event.data.id === jump.id)
            jump.held.push(() => callback.call(this, event));
          else callback.call(this, event);
        }, options);
      };`,
  );
  try {
    await navigate(cdp, `${origin}/player/?package=debug-steps`);
    await waitFor(cdp, visible(START));
    await openDebug(cdp);
    await press(cdp, START);
    await waitFor(cdp, "window.__witness.element?.paused === false", 8_000, "the tone plays");
    await waitFor(cdp, waitingAt("main.tease:2"), 8_000, "the wait");
    await waitFor(cdp, enabled(STEP), 8_000, "Step");
    await press(cdp, STEP);
    await waitFor(cdp, lineIs("Step stops before the next statement."), 8_000, "Step armed");
    await evaluate(cdp, "window.__witness.hold = true; window.__witness.sampling = false");
    await press(cdp, '[data-development-time-action="advance-10s"]');
    await waitFor(cdp, "window.__witness.held.length > 0", 8_000, "the jump's reply held");
    await waitFor(
      cdp,
      "window.__witness.element?.ended === true && window.__witness.element.paused",
      8_000,
      "the tone played to its end",
    );
    await evaluate(
      cdp,
      "window.__witness.hold = false; for (const deliver of window.__witness.held.splice(0)) deliver()",
    );
    await waitFor(cdp, placeIs("main.tease:3:1"), 8_000, "the stop the jump reached");
    // A clock observation before the stop shows may still play the repeating tone again, as the running session does;
    // the jump's own seek at the stop plays nothing.
    const seeks = await value(cdp, "window.__witness.seeks");
    const paused = await value(cdp, "window.__witness.element.paused");
    await evaluate(
      cdp,
      "window.__witness.sampling = true; window.__witness.ended?.(); for (const each of window.__witness.deferred.splice(0)) each();",
    );
    if (seeks !== 0 || !paused)
      throw new Error(
        `The jump's seek played the tone ${seeks} times; at the stop it is ${paused ? "paused" : "playing"}.`,
      );
    await press(cdp, RUN);
    await waitFor(
      cdp,
      "window.__witness.element?.paused === false",
      8_000,
      "the tone plays after Run",
    );
  } finally {
    await removeInitScript(cdp, identifier);
  }
}
