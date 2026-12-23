// The Playroom browser smoke's conversation and layout scenarios on `/player/`, each taking the driver's `cdp`.
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import {
  addInitScript,
  assertEqual,
  boxes,
  click,
  delay,
  evaluate,
  focusSeen,
  insertText,
  navigate,
  physicalClick,
  pressAt,
  pressEscape,
  pressPoint,
  pressSpace,
  removeInitScript,
  scrollTo,
  setViewport,
  settled,
  value,
  waitFor,
} from "../driver.mjs";
import { hitAtCentre } from "../hit-at-centre.mjs";
import { PAGE_CLOCK, advanceClock } from "../page-clock.mjs";
import { openSettings } from "./debug-recording.mjs";

// The test package `conversation` on the built Playroom, played by generated code with trusted input, so the Start click
// is the user activation its audio relies on. Checks rely on the package's authored text and timer labels.
const CONVERSATION = "/player/?package=conversation";

/** The SHA-256 of the conversation package's file at `path`, as the server addresses it (`/dev-package/conversation/files/…`). */
async function packageDigest(path) {
  const file = path.replace(/^\/dev-package\/conversation\/files\//u, "");
  const bytes = await readFile(
    new URL(`../../../tests/fixtures/packages/conversation/${file}`, import.meta.url),
  );
  return createHash("sha256").update(bytes).digest("hex");
}

// The Playroom also runs over plain HTTP on a local network, where browsers withhold secure-context APIs such as
// crypto.randomUUID; it must still start and play.
export async function insecureOriginScenario(cdp, origin) {
  await navigate(cdp, `${origin}${CONVERSATION}`);
  await waitFor(cdp, `!!document.querySelector('[data-session-activation] button')`);
  assertEqual(
    await value(cdp, `window.isSecureContext`),
    false,
    "The local-network origin is secure",
  );
  await physicalClick(cdp, "[data-session-activation] button");
  await waitFor(
    cdp,
    `document.querySelectorAll('.transcript-entry').length > 0`,
    8_000,
    "The Playroom did not start over plain HTTP",
  );
}

// The package's patience timer (`tests/fixtures/packages/conversation/main.tease`): its question, the message its 12 s
// timeout says, the reply, and the labels of the choice after it.
const QUESTION = "Your name";
const TIMEOUT_MARKER = "Too slow. Let's try again.";
const ANSWER = "Sam";
const REPLY = "Sam. Nice to meet you.";
const CHOICES = JSON.stringify(["Go left", "Go right"]);

/**
 * The page side of the one attempt at the question (`answerQuestion`), armed by the read that first sees it editable and
 * empty: the field, form, composer token and read time are kept, and the trusted `beforeinput` and native `submit` are each
 * admitted once, only while the same live field, form and token show the question and no timeout was seen. `check` is the
 * same test for the driver's focus, text and Send sampling.
 */
const ATTEMPT = `window.__attempt = null;
  window.__armAttempt = () => {
    const field = document.querySelector('[data-composer-input]');
    const form = field.closest('form');
    const attempt = { field, form, token: field.dataset.composerToken ?? null, readAt: performance.now(), submitter: null, text: false, submit: false, refusals: [], armed: true };
    const live = () => {
      if (window.__seen.timeoutAt !== null) return 'the timeout message showed';
      if (document.querySelector('[data-composer-input]') !== field || !field.isConnected || field.closest('form') !== form) return 'the field or its form was replaced';
      if ((field.dataset.composerToken ?? null) !== attempt.token) return 'another ask in the same field';
      if (field.disabled || field.readOnly) return 'the field is not editable';
      if (field.placeholder !== ${JSON.stringify(QUESTION)}) return 'the hint is ' + JSON.stringify(field.placeholder);
      return null;
    };
    const refuse = (event, step, why) => {
      event.preventDefault();
      event.stopImmediatePropagation();
      attempt.refusals.push({ step, why, at: performance.now(), hint: field.placeholder, timeoutAt: window.__seen.timeoutAt });
    };
    const text = (event) => {
      if (!event.isTrusted || !attempt.armed) return;
      const why = attempt.text ? 'a second edit' : live() ?? (event.target !== field ? 'it reached another element'
        : document.activeElement !== field ? 'the field lost focus'
        : !event.cancelable || event.inputType !== 'insertText' || event.isComposing || event.data !== ${JSON.stringify(ANSWER)} ? 'not the one insertion of the answer' : null);
      if (why !== null) refuse(event, 'text delivery', why);
      else attempt.text = true;
    };
    const submit = (event) => {
      if (!event.isTrusted || !attempt.armed) return;
      const why = attempt.submit ? 'a second submit' : live() ?? (event.target !== form ? 'another form'
        : attempt.submitter === null || event.submitter !== attempt.submitter ? 'not the Send sampled'
        : field.value !== ${JSON.stringify(ANSWER)} ? 'the field holds ' + JSON.stringify(field.value)
        : !event.cancelable ? 'not cancelable' : null);
      if (why !== null) refuse(event, 'submit', why);
      else attempt.submit = true;
    };
    addEventListener('beforeinput', text, true);
    addEventListener('submit', submit, true);
    Object.assign(attempt, {
      check: live,
      disarm() {
        attempt.armed = false;
        removeEventListener('beforeinput', text, true);
        removeEventListener('submit', submit, true);
      },
      evidence: () => ({ readAt: attempt.readAt, text: attempt.text, submit: attempt.submit, refusals: attempt.refusals, timeoutAt: window.__seen.timeoutAt, now: performance.now() }),
    });
    window.__attempt = attempt;
  };`;

/**
 * Samples at each DOM mutation batch, image `load` and media event: row texts, each row's last text by list position,
 * reply rows by ID, the timeout message's first sighting, each Stage `src` hit at its centre with its path, the seconds
 * each media `src` played between samples both finding it unmuted with volume (a mute between them goes unseen);
 * `__contents` digests each `src`; the latch passes one Space keydown while the pacing marker shows at the row count seen.
 */
const CONVERSATION_RECORDER = `(() => {
  const hitAtCentre = ${String(hitAtCentre)};
  window.__seen = { texts: new Set(), positions: {}, count: 0, ids: new Set(), feedback: {}, withoutId: false, choice: false, timeoutAt: null, stage: [], audio: {} };
  window.__played = [];
  window.__contents = {};
  const digest = (src) => {
    window.__contents[src] ??= fetch(src).then((response) => response.arrayBuffer()).then((bytes) => crypto.subtle.digest('SHA-256', bytes))
      .then((hash) => [...new Uint8Array(hash)].map((byte) => byte.toString(16).padStart(2, '0')).join(''), (error) => 'unread: ' + error);
  };
  const heard = new WeakMap();
  const rows = () => Number(document.querySelector('.transcript-entry')?.getAttribute('aria-setsize') ?? 0);
  const sample = () => {
    const seen = window.__seen;
    const choice = seen.choice;
    for (const entry of document.querySelectorAll('.transcript-entry')) {
      seen.texts.add(entry.textContent);
      seen.positions[entry.getAttribute('aria-posinset')] = entry.textContent.trim();
      seen.count = Number(entry.getAttribute('aria-setsize'));
      if (seen.timeoutAt === null && entry.textContent.includes(${JSON.stringify(TIMEOUT_MARKER)}))
        seen.timeoutAt = performance.now();
      const id = entry.dataset.messageId;
      const speaker = entry.dataset.speakerId;
      const candidate = window.__attempt?.submit && !choice && speaker !== undefined && speaker !== 'user';
      // A candidate without an ID is recorded as such, never keyed.
      if (!id) {
        if (candidate) seen.withoutId = true;
        continue;
      }
      if (!seen.ids.has(id) && candidate) seen.feedback[id] = '';
      seen.ids.add(id);
      // A reply row's body, without its header, as it last showed.
      if (id in seen.feedback) {
        const bubble = entry.querySelector('[data-slot="bubble-content"]')?.cloneNode(true);
        for (const label of bubble?.querySelectorAll('[data-slot="message-header"], .sr-only') ?? []) label.remove();
        seen.feedback[id] = bubble?.textContent.trim() ?? '';
      }
    }
    seen.choice ||= ${CHOICES}.every((label) => [...document.querySelectorAll('[data-foreground-controls] button')].some((button) => button.textContent.trim() === label));
    // A Stage image counts when it is complete, with a natural width, and hit at its centre (hitAtCentre), and its src
    // is not the last one counted.
    const image = document.querySelector('.stage-media');
    if (image && image.complete && image.naturalWidth > 0 && hitAtCentre(image)) {
      const src = image.getAttribute('src');
      if (seen.stage.at(-1)?.src !== src) {
        seen.stage.push({ src, source: image.dataset.stageSource });
        digest(src);
      }
    }
    for (const element of window.__played) {
      const now = { src: element.currentSrc, time: element.currentTime, at: performance.now() / 1_000, playing: !element.paused && !element.seeking, audible: !element.muted && element.volume > 0 };
      const before = heard.get(element);
      heard.set(element, now);
      if (!now.src) continue;
      digest(now.src);
      // Played since a sample that found it playing, never more than the time that passed; a seek is no play.
      if (before?.audible && before.playing && now.audible && !element.seeking && before.src === now.src && now.time > before.time)
        seen.audio[now.src] = (seen.audio[now.src] ?? 0) + Math.min(now.time - before.time, (now.at - before.at) * element.playbackRate + 0.05);
    }
  };
  new MutationObserver(sample).observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
  addEventListener('load', sample, true);
  // The Playroom's media elements are detached, so their events reach no window listener.
  const play = HTMLMediaElement.prototype.play;
  HTMLMediaElement.prototype.play = function () {
    if (!window.__played.includes(this)) {
      window.__played.push(this);
      for (const type of ['timeupdate', 'pause', 'ended', 'play', 'volumechange', 'seeking']) this.addEventListener(type, sample);
    }
    return play.call(this);
  };
  ${ATTEMPT}
  addEventListener('keydown', (event) => {
    const intended = window.__spaceFor;
    if (event.key !== ' ' || intended === undefined) return;
    window.__spaceFor = undefined;
    if (document.querySelector('[data-composer-pacing]') && rows() === intended) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  }, { capture: true });
})();`;

export async function conversationScenario(cdp, origin) {
  const identifier = await addInitScript(
    cdp,
    `${CONVERSATION_RECORDER}
      window.__errors = [];
      const error = console.error;
      console.error = (...args) => {
        window.__errors.push(args.map(String).join(' '));
        error.apply(console, args);
      };
      // Chromium reports a ResizeObserver whose callback changed layout again in the same frame as an error event; the
      // remaining notifications arrive in the next frame, so it is no failure.
      addEventListener('error', (event) => {
        if (!String(event.message).startsWith('ResizeObserver loop')) window.__errors.push(String(event.message));
      });
      addEventListener('unhandledrejection', (event) => window.__errors.push(String(event.reason)));`,
  );
  await setViewport(cdp, 1440, 900);
  await playConversation(cdp, `${origin}${CONVERSATION}`);
  await removeInitScript(cdp, identifier);
}

/** Plays the package at `url` with every check, each row the transcript's list counts seen. */
async function playConversation(cdp, url) {
  await navigate(cdp, url);
  await waitFor(
    cdp,
    `!!document.querySelector('[data-session-activation] button')`,
    undefined,
    "The conversation offered no Start",
  );
  assertEqual(
    await value(cdp, `document.querySelectorAll('.transcript-entry').length`),
    0,
    "The conversation ran before Start",
  );
  await physicalClick(cdp, "[data-session-activation] button");

  let spaceButtonChecked = false;
  let answered = false;
  let finished = false;
  const started = Date.now();
  // The page as the loop acts on it. The read that first sees the question editable and empty arms its one attempt.
  const read = () =>
    value(
      cdp,
      `(() => {
        const input = document.querySelector('[data-composer-input]');
        const entries = [...document.querySelectorAll('.transcript-entry')];
        if (window.__attempt === null && input && !input.disabled && !input.readOnly && input.placeholder === ${JSON.stringify(QUESTION)} && input.value === '' && window.__seen.timeoutAt === null)
          window.__armAttempt();
        return {
          rows: Number(entries[0]?.getAttribute('aria-setsize') ?? 0),
          // A control is actionable only while it is neither disabled nor read-only.
          buttons: [...document.querySelectorAll('[data-foreground-controls] button')].filter((button) => !button.disabled).map((button) => button.textContent.trim()),
          placeholder: input && !input.disabled && !input.readOnly ? input.placeholder : null,
          // A skippable pacing gate shows: Space in the empty composer settles it. The composer is enabled also while
          // nothing is asked, so being enabled says nothing about a gate.
          pacing: !!document.querySelector('[data-composer-pacing]'),
          attempt: window.__attempt?.evidence() ?? null,
          timeoutAt: window.__seen.timeoutAt,
          now: performance.now(),
        };
      })()`,
    );
  const showsFinish = ({ buttons }) => buttons.length === 1 && buttons[0] === "Finish";
  let previous = null;
  try {
    while (!finished) {
      let state = await read();
      // A read that returns after the deadline may have been taken before it, so the page is read once more.
      if (Date.now() > started + 120_000 && !showsFinish(state)) state = await read();
      if (Date.now() > started + 120_000 && !showsFinish(state)) {
        const { placeholder, buttons, rows, pacing } = state;
        const observed = { elapsedMs: Date.now() - started, placeholder, buttons, rows, pacing };
        throw new Error(
          `The conversation did not reach Finish in time; last observed: ${JSON.stringify(observed)}`,
        );
      }

      // The patience timeout ends the question's one attempt: it is reported, and its "Understood" button is never
      // pressed to reopen it.
      if (state.timeoutAt !== null && !answered)
        throw new Error(
          missedQuestion(
            "the question",
            state.attempt ?? { ...state, readAt: null, refusals: [] },
            undefined,
            previous?.now,
          ),
        );
      previous = state;
      if (state.buttons.includes("Go right")) {
        if (!answered)
          throw new Error(`The choice after "${QUESTION}" showed before its answer was seen`);
        await physicalClick(cdp, "[data-foreground-controls] button:last-of-type");
      } else if (
        !spaceButtonChecked &&
        state.buttons.length === 1 &&
        state.buttons[0] === "I'm seated"
      ) {
        spaceButtonChecked = true;
        await spaceButtonCheck(cdp);
      } else if (state.buttons.length === 1) {
        finished = state.buttons[0] === "Finish";
        await physicalClick(cdp, "[data-foreground-controls] button");
      } else if (state.attempt !== null && !answered) {
        await answerQuestion(cdp);
        answered = true;
      } else if (state.pacing) {
        // A skippable pacing gate shows: Space in the empty composer only hurries the play along, which a gate also does
        // on its own; the smoke asserts nothing about it.
        await focusSeen(cdp, `document.querySelector('[data-composer-input]')`);
        await value(cdp, `window.__spaceFor = ${state.rows}`);
        await pressSpace(cdp);
      }
      await delay(150);
    }
  } catch (error) {
    await disarm(cdp, error);
  }

  // Finish completes the last interaction and the script exits: no control remains and input is disabled.
  await waitFor(
    cdp,
    `!document.querySelector('[data-foreground-controls] button') && document.querySelector('[data-composer-input]')?.disabled === true`,
  );
  await waitFor(cdp, `!document.querySelector('.stage-media')`);
  const seen = await value(
    cdp,
    `({ texts: [...window.__seen.texts], positions: window.__seen.positions, count: window.__seen.count, feedback: window.__seen.feedback, withoutId: window.__seen.withoutId, stage: window.__seen.stage, audio: window.__seen.audio })`,
  );
  // One feedback row, by its ID, with exactly the reply to the answer typed, and none without an ID.
  assertEqual(
    JSON.stringify({ rows: Object.values(seen.feedback), withoutId: seen.withoutId }),
    JSON.stringify({ rows: [REPLY], withoutId: false }),
    "The conversation's feedback rows to the typed answer",
  );
  assertEqual(spaceButtonChecked, true, "The Space and showButton check ran");
  const contents = await evaluate(
    cdp,
    `return Promise.all(Object.entries(window.__contents).map(([src, hash]) => hash.then((digest) => [src, digest]))).then(Object.fromEntries);`,
  );
  // Two images, in order, each the package file its path names, byte for byte: rendered sources grouped by path, as one
  // image may be rendered again from a new URL, and no source of the second also one of the first.
  const images = ["garden", "bench"].map(
    (name) => `/dev-package/conversation/files/images/${name}.svg`,
  );
  const shown = [];
  for (const { src, source } of seen.stage) {
    if (shown.at(-1)?.source !== source) shown.push({ source, sources: [] });
    shown.at(-1).sources.push(src);
  }
  const unlike = [];
  for (const { src, source } of seen.stage)
    if (contents[src] !== (await packageDigest(source))) unlike.push(source);
  if (
    JSON.stringify(shown.map((image) => image.source)) !== JSON.stringify(images) ||
    shown[1].sources.some((src) => shown[0].sources.includes(src)) ||
    unlike.length > 0
  )
    throw new Error(
      `The Stage did not show the package's images: ${JSON.stringify(seen.stage)}; not the file its path names: ${JSON.stringify(unlike)}`,
    );
  // The seconds each package sound played between samples that found it unmuted with volume, whichever pooled element
  // and URL played it; the pool's silence is none of them.
  const heard = {};
  for (const name of ["ambience", "bell"]) {
    const digest = await packageDigest(`/dev-package/conversation/files/sounds/${name}.wav`);
    heard[name] = Object.entries(seen.audio)
      .filter(([src]) => contents[src] === digest)
      .reduce((sum, [, seconds]) => sum + seconds, 0);
  }
  if (!Object.values(heard).every((seconds) => seconds > 0.2)) {
    throw new Error(
      `Both sounds must play over 0.2 s unmuted at a volume above 0: ${JSON.stringify(heard)}`,
    );
  }
  for (const text of ["That was the bell.", "That's all for now."]) {
    if (!seen.texts.some((entry) => entry.includes(text)))
      throw new Error(`Missing message: ${text}`);
  }

  assertEqual(
    JSON.stringify(await value(cdp, `window.__errors`)),
    "[]",
    "The conversation reported errors in the console",
  );
  // Every row the list counts, each as it last showed.
  const rows = Array.from({ length: seen.count }, (_, index) => seen.positions[index + 1]);
  if (seen.count === 0 || rows.includes(undefined))
    throw new Error(`Rows of the ${seen.count} were never seen: ${JSON.stringify(seen.positions)}`);
}

/**
 * The question missed at `step`, because of `why`, in the package's 12 s patience window, with the gaps measured on page time
 * from its read and from the first observation of the timeout's message; with no read, the gap from the last read before
 * it (`sampledAt`), between which and the timeout's message nothing was seen.
 */
function missedQuestion(step, seen, why, sampledAt) {
  const since = (from) =>
    from === null || from === undefined ? null : Math.round(seen.now - from);
  const cause =
    why ??
    seen.refusals.at(-1)?.why ??
    (seen.readAt === null
      ? "no read saw it before the timeout: a missed observation"
      : "the delivery did not come");
  const read =
    seen.readAt === null
      ? `never read; ${since(sampledAt) ?? "?"} ms since the last read before the timeout's message`
      : `${since(seen.readAt)} ms after its read`;
  const timeout =
    seen.timeoutAt === null
      ? "no timeout seen"
      : `${since(seen.timeoutAt)} ms after the timeout's message first showed`;
  return `The question "${QUESTION}" (12 s patience window) was missed at ${step}: ${cause}; ${read}; ${timeout}; refusals: ${JSON.stringify(seen.refusals)}`;
}

/**
 * The one attempt at the question, which the loop's read armed: the focus, the answer's one insertion and Send, each
 * after the page's `check`, and each delivery's evidence read before the next step, then the answer's reply and next
 * choice. A refused step or a delivery that did not come fails the run.
 */
async function answerQuestion(cdp) {
  const evidence = () => value(cdp, "window.__attempt.evidence()");
  const refused = async (step, why) => new Error(missedQuestion(step, await evidence(), why));
  // A sampling whose own wait ran out while the page had moved on is refused for that, not for the wait.
  const sample = (step, ...args) =>
    settled(cdp, ...args).catch(async (error) => {
      const why = error.message.startsWith(`${args[1]} is not visible and enabled (`)
        ? await value(cdp, "window.__attempt.check()")
        : null;
      if (why === null) throw error;
      throw await refused(step, why);
    });
  const focus = await sample(
    "the focus",
    "window.__attempt.field",
    "the question's field",
    "const why = window.__attempt.check(); if (why === null) element.focus(); return why;",
  );
  if (focus !== null) throw await refused("the focus", focus);
  const text = await value(cdp, "window.__attempt.check()");
  if (text !== null) throw await refused("the text", text);
  await insertText(cdp, ANSWER);
  if (!(await evidence()).text) throw await refused("the text delivery");
  const send = await sample(
    "the Send sample",
    "window.__attempt.form.querySelector('.composer-send')",
    "Send",
    "const why = window.__attempt.check(); if (why !== null) return { why }; window.__attempt.submitter = element; return { x: box.left + box.width / 2, y: box.top + box.height / 2 };",
  );
  if (send.why !== undefined) throw await refused("the Send sample", send.why);
  await pressAt(cdp, send);
  if (!(await evidence()).submit) throw await refused("the submit");
  // Judged and reported from the same read; the reply's text is judged once the play ends.
  const observe = () =>
    value(
      cdp,
      `({ ...window.__attempt.evidence(), replies: window.__seen.feedback, withoutId: window.__seen.withoutId, labels: [...document.querySelectorAll('[data-foreground-controls] button')].map((button) => button.textContent.trim()), now: performance.now() })`,
    );
  const done = (seen) =>
    Object.keys(seen.replies).length > 0 &&
    JSON.parse(CHOICES).every((label) => seen.labels.includes(label));
  const deadline = Date.now() + 8_000;
  let seen = await observe();
  while (!done(seen) && Date.now() < deadline) {
    await delay(50);
    seen = await observe();
  }
  // A read sent before the deadline can answer after it with an older page, so the page is read once more.
  if (!done(seen)) seen = await observe();
  if (!done(seen)) {
    // The timeout's message and no row exactly the reply in this read: the question's time ran out (#3443).
    if (seen.timeoutAt !== null && !Object.values(seen.replies).includes(REPLY))
      throw new Error(
        missedQuestion(
          "the outcome",
          seen,
          "the timeout's message showed and no reply row is the reply",
        ),
      );
    const timeout =
      seen.timeoutAt === null
        ? "not seen"
        : `seen ${Math.round(seen.now - seen.timeoutAt)} ms before`;
    throw new Error(
      `The answer was admitted at submit; the read that ended its outcome wait showed reply rows ${JSON.stringify(seen.replies)}${seen.withoutId ? " and a reply row without an ID" : ""}, choice labels ${JSON.stringify(seen.labels)}, and the timeout's message ${timeout}`,
    );
  }
  await value(cdp, "window.__attempt.disarm()");
}

/** Throws `error`, the first failure. */
async function disarm(cdp, error) {
  try {
    await value(cdp, "window.__attempt?.disarm()");
  } catch (cleanup) {
    console.error(
      `conversation: the question's attempt was not disarmed either: ${cleanup.message}`,
    );
  }
  throw error;
}

// Space in the empty composer presses the showButton "I'm seated", which is preselected: the message the package says
// after it appears, before the smoke clicks anything.
async function spaceButtonCheck(cdp) {
  await focusSeen(cdp, `document.querySelector('[data-composer-input]')`);
  await pressSpace(cdp);
  const answered = `[...window.__seen.texts].some((text) => text.includes("Rest until that clock runs out."))`;
  // The showButton waits for its press: nothing else answers it.
  await waitFor(
    cdp,
    answered,
    undefined,
    "Space in the empty composer did not press the showButton",
  );
}

/**
 * `?package=<id>` opens a package of the server's package root as one project: the Playroom starts a valid one at its
 * main.tease, the playground compiles it, and one that does not compile shows each diagnostic with its file and line.
 * The built Playroom grants itself the camera on this address: `house` makes no `getUserMedia` calls from page
 * initialization through the counter read after its Stage image and welcome appear.
 */
export async function packageScenario(cdp, origin) {
  await setViewport(cdp, 1440, 900);
  const identifier = await addInitScript(
    cdp,
    `window.__played = [];
      const play = HTMLMediaElement.prototype.play;
      HTMLMediaElement.prototype.play = function () {
        if (!window.__played.includes(this)) window.__played.push(this);
        return play.call(this);
      };
      window.__cameraRequests = 0;
      const getUserMedia = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
      navigator.mediaDevices.getUserMedia = (constraints) => {
        window.__cameraRequests += 1;
        return getUserMedia(constraints);
      };`,
  );
  try {
    await navigate(cdp, `${origin}/player/?package=house`);
    await waitFor(cdp, `!!document.querySelector('[data-session-activation] button')`);
    await physicalClick(cdp, "[data-session-activation] button");
    await waitFor(
      cdp,
      `(() => {
        const image = document.querySelector('.stage-media');
        return !!image && image.complete && image.naturalWidth > 0 &&
          image.dataset.stageSource === '/dev-package/house/files/images/hall.svg' &&
          [...document.querySelectorAll('.transcript-entry')].some((entry) => entry.textContent.includes('Welcome to the house, guest.'));
      })()`,
      8_000,
      "The house package did not start at main.tease with its own Stage image",
    );
    assertEqual(
      await value(cdp, "window.__cameraRequests"),
      0,
      "house called getUserMedia by the time the counter was read after the Stage image and welcome appeared",
    );
    await waitFor(
      cdp,
      `window.__played.some((element) => element.src.endsWith('/dev-package/house/files/sounds/chime.wav') &&
        (element.currentTime > 0 || element.ended) && !element.muted && element.volume > 0)`,
      10_000,
      "The house package did not play its own sound",
    );
  } finally {
    await removeInitScript(cdp, identifier);
  }

  // A package that does not compile says so in plain words, with its errors under Technical details, collapsed.
  await navigate(cdp, `${origin}/player/?package=unreadable-file`);
  await waitFor(
    cdp,
    `document.querySelector('[data-problem-summary]')?.textContent === "A file of this Tease can't be read, so the Tease can't start. The creator of this Tease needs to fix the file."`,
    8_000,
    "The Playroom did not say that a file of the package cannot be read",
  );
  assertEqual(
    await value(
      cdp,
      `document.querySelector('[data-problem-technical-toggle]')?.getAttribute('aria-expanded') === 'false' && !document.querySelector('[data-problem-technical]')`,
    ),
    true,
    "The Playroom did not start with the technical details collapsed",
  );
  assertEqual(
    await value(
      cdp,
      `document.querySelector('[data-composer-shell]')?.checkVisibility({ visibilityProperty: true }) ?? false`,
    ),
    false,
    "The Playroom showed the composer behind a Tease that cannot start",
  );

  await navigate(cdp, `${origin}/player/?package=broken`);
  await waitFor(cdp, `!!document.querySelector('[data-problem-technical-toggle]')`);
  // The closed card stands centred in the window below the bar, and opening Technical details moves neither the toggle
  // nor the text above it (#6992).
  assertEqual(
    await value(
      cdp,
      `(() => { const card = document.querySelector('[data-script-failure] section').getBoundingClientRect(); const region = document.querySelector('[data-script-failure]').getBoundingClientRect(); return Math.abs(card.top + card.height / 2 - innerHeight / 2) <= 1 && Math.abs(card.left + card.width / 2 - (region.left + region.width / 2)) <= 1; })()`,
    ),
    true,
    "The closed card is not centred",
  );
  const card = [
    "[data-problem-technical-toggle]",
    "[data-script-failure] h2",
    "[data-problem-summary]",
  ];
  const closed = await boxes(cdp, card);
  await physicalClick(cdp, "[data-problem-technical-toggle]");
  await waitFor(
    cdp,
    `document.querySelector('[data-problem-technical]')?.textContent.includes("rooms/cellar.tease, line 3, column 9") === true`,
    8_000,
    "The Playroom did not show the broken package's diagnostic",
  );
  assertEqual(await boxes(cdp, card), closed, "Opening Technical details moved the card");
  assertEqual(
    await value(
      cdp,
      `document.querySelector('[data-script-failure]').textContent.includes("Unknown variable 'candle'.") && !document.querySelector('[data-session-activation]')`,
    ),
    true,
    "The Playroom showed Start or no message for a package that does not compile",
  );
  // Closing them after a resize and a scroll that the closed page could not keep moves nothing either.
  await setViewport(cdp, 1440, 280);
  await waitFor(cdp, "innerHeight === 280", 5_000, "The window did not take 280 px");
  assertEqual(
    await scrollTo(cdp, "[data-script-failure] [data-reka-scroll-area-viewport]", 20),
    20,
    "The opened page did not scroll by 20 px at 1440 × 280",
  );
  const scrolled = await boxes(cdp, card);
  await physicalClick(cdp, "[data-problem-technical-toggle]");
  await waitFor(
    cdp,
    "!document.querySelector('[data-problem-technical]')",
    5_000,
    "Technical details did not close",
  );
  assertEqual(
    await boxes(cdp, card),
    scrolled,
    "Closing Technical details after a scroll moved the card",
  );
  // A wheel over the empty room beside the card scrolls the page back, as one over the card does (#7007).
  const beside = await value(
    cdp,
    `(() => { const page = document.querySelector('[data-script-failure]').getBoundingClientRect(); const card = document.querySelector('[data-script-failure] section').getBoundingClientRect(); return { x: (page.left + card.left) / 2, y: 200 }; })()`,
  );
  await cdp.call("Input.dispatchMouseEvent", {
    type: "mouseWheel",
    ...beside,
    deltaX: 0,
    deltaY: -400,
  });
  await waitFor(
    cdp,
    "document.querySelector('[data-script-failure] [data-reka-scroll-area-viewport]').scrollTop === 0",
    5_000,
    "A wheel beside the card did not scroll the page back",
  );
  // Opening Technical details past the window shows the scroll bar to a pointer that never left the page (#7919).
  await setViewport(cdp, 1440, 300);
  await waitFor(cdp, "innerHeight === 300", 5_000, "The window did not take 300 px");
  await physicalClick(cdp, "[data-problem-technical-toggle]");
  await waitFor(
    cdp,
    "!!document.querySelector('[data-script-failure] [data-slot=scroll-area-thumb]')",
    5_000,
    "The opened page showed no scroll bar",
  );
  await setViewport(cdp, 1440, 900);

  await navigate(cdp, `${origin}/?package=house`);
  await waitFor(
    cdp,
    `document.querySelector('#loaded-example-name')?.textContent === 'Package house' && document.querySelector('#file-select').value === 'main.tease' && document.querySelector('#source-revision').textContent.endsWith('is current.')`,
    8_000,
    "The playground did not open the house package at main.tease and compile it",
  );

  await navigate(cdp, `${origin}/?package=broken`);
  await waitFor(
    cdp,
    `[...document.querySelectorAll('#diagnostics .diagnostic-button')].some((button) => button.textContent.includes('rooms/cellar.tease (3:9)'))`,
    8_000,
    "The playground did not list the broken package's diagnostic with its file",
  );
  await click(cdp, "#diagnostics .diagnostic-button");
  assertEqual(
    await value(
      cdp,
      `(() => { const source = document.querySelector('#source-code'); return document.querySelector('#file-select').value + ':' + source.value.slice(source.selectionStart, source.selectionEnd); })()`,
    ),
    "rooms/cellar.tease:candle",
    "The playground diagnostic did not select its source",
  );
}

/**
 * Entrances (`entrances` package): while the player follows, an update taller than the view keeps the end, with Return
 * to latest hidden, as do the message after it and an update of two entries taller than the view (owner, 2026-12-16).
 */
export async function entrancesScenario(cdp, origin) {
  await setViewport(cdp, 1280, 800);
  const entries = `Number(document.querySelector('.transcript-entry')?.getAttribute('aria-setsize') ?? 0)`;
  const atEnd = `(() => { const view = document.querySelector('.transcript-scroll'); return view.scrollHeight - view.clientHeight - view.scrollTop <= 2 && !document.querySelector('.return-to-latest'); })()`;
  await navigate(cdp, `${origin}/player/?package=entrances`);
  await waitFor(cdp, `!!document.querySelector('[data-session-activation] button')`);
  await physicalClick(cdp, "[data-session-activation] button");
  await waitFor(cdp, `!!document.querySelector('[data-foreground-controls] button')`, 8_000);
  await physicalClick(cdp, "[data-foreground-controls] button");
  await waitFor(cdp, `${entries} === 19`, 8_000, "The tall update did not arrive");
  await waitFor(cdp, atEnd, 4_000, "An update taller than the view did not keep the end");
  await waitFor(cdp, `${entries} === 20`, 8_000, "No message arrived after the tall update");
  await delay(400);
  assertEqual(
    await value(cdp, atEnd),
    true,
    "The message after the tall update did not keep the end",
  );
  await physicalClick(cdp, "[data-foreground-controls] button");
  await waitFor(cdp, `${entries} === 22`, 8_000, "The tall message did not arrive");
  await waitFor(cdp, atEnd, 4_000, "A two-entry update taller than the view did not keep the end");
}

/**
 * Messages changed in place (`updates` package): a message whose text grows while it is above the view keeps the text
 * being read still as the reader scrolls up past it, the change adds no entry and is spoken by the status region, and
 * a change that removes the focused link leaves focus on its message. The fixture's changes come at one and two hours;
 * the scenario moves the page's clock to each once the counter is out of view or the link has focus.
 */
export async function messageUpdatesScenario(cdp, origin) {
  await setViewport(cdp, 1280, 800);
  const clock = await addInitScript(cdp, PAGE_CLOCK);
  try {
    await navigate(cdp, `${origin}/player/?package=updates`);
  } finally {
    await removeInitScript(cdp, clock);
  }
  await waitFor(cdp, `!!document.querySelector('[data-session-activation] button')`);
  await physicalClick(cdp, "[data-session-activation] button");
  const entries = `Number(document.querySelector('.transcript-entry')?.getAttribute('aria-setsize') ?? 0)`;
  await waitFor(cdp, `${entries} === 43`, 8_000, "The updates package did not show its messages");
  const viewport = `document.querySelector('.transcript-scroll')`;
  // Measure the counter at its first height, then read further down, with the counter above the view.
  await focusSeen(cdp, viewport);
  await cdp.call("Input.dispatchKeyEvent", { type: "keyDown", key: "Home", code: "Home" });
  await cdp.call("Input.dispatchKeyEvent", { type: "keyUp", key: "Home", code: "Home" });
  await delay(300);
  // Far enough down that the counter is no longer rendered, so its change is measured only on the way back up.
  const counterShown = `[...document.querySelectorAll('.transcript-entry')].some((row) => row.textContent.includes('Strokes:'))`;
  for (let step = 0; step < 20 && (await value(cdp, counterShown)); step += 1) {
    await evaluate(cdp, `${viewport}.scrollTop += 200; return true;`);
    await delay(100);
  }
  assertEqual(await value(cdp, counterShown), false, "The counter stayed rendered");
  const rulesLink = `document.querySelector('.transcript-entry a[href="https://example.com/rules"]')`;
  const counterGrown = `document.querySelector('[data-message-update-announcement]')?.textContent.includes('Strokes: 1') === true`;
  assertEqual(
    await value(cdp, `(${counterGrown}) + '|' + (${counterShown})`),
    "false|false",
    "The counter, grown and rendered, before its time",
  );
  // Under an open dialog the change is spoken too: the region is not hidden from a screen reader there (#8443).
  await openSettings(cdp);
  await advanceClock(cdp, 3_600_000);
  await waitFor(cdp, counterGrown, 10_000, "The counter's change was not announced");
  assertEqual(
    await value(
      cdp,
      `!!document.querySelector('[data-player-settings]') && document.querySelector('[data-message-update-announcement]').closest('[aria-hidden="true"]') === null`,
    ),
    true,
    "The announcement is hidden under Settings",
  );
  await pressEscape(cdp);
  await waitFor(cdp, `!document.querySelector('[data-player-settings]')`);
  assertEqual(await value(cdp, entries), 43, "A changed message added an entry");
  // Scroll up step by step past the changed counter: the text in view moves exactly as far as each step.
  const rect = await pressPoint(cdp, viewport);
  const tops = `Object.fromEntries([...document.querySelectorAll('.transcript-entry')].map((row) => [row.dataset.messageId, row.getBoundingClientRect().top]))`;
  let passed = false;
  let observed = 0;
  const density = await value(cdp, "devicePixelRatio");
  const slack = density === 1 ? 0.5 : 1 / density + 0.1;
  for (let step = 0; step < 40 && !passed; step += 1) {
    passed = await value(cdp, counterShown);
    const before = await value(cdp, tops);
    await cdp.call("Input.dispatchMouseEvent", {
      type: "mouseWheel",
      ...rect,
      deltaX: 0,
      deltaY: -60,
    });
    await delay(250);
    const after = await value(cdp, tops);
    const moved = new Set(
      Object.keys(before)
        .filter((id) => id in after && before[id] > rect.y - 100 && before[id] < rect.y + 100)
        .map((id) => after[id] - before[id]),
    );
    if (moved.size > 0) {
      observed += 1;
      // The browser puts the view on a pixel of the screen, which at another density is no whole page pixel.
      if ([...moved].some((by) => Math.abs(by - 60) > slack))
        throw new Error(
          `The text in view jumped while scrolling up 60 px past a changed message: it moved by ${[...moved].join(", ")} px`,
        );
    }
  }
  passed ||= await value(cdp, counterShown);
  assertEqual(passed, true, "Scrolling up did not reach the changed counter");
  assertEqual(observed > 0, true, "Scrolling up compared no text in view");
  // Focus on a link that a change removes stays on its message.
  await cdp.call("Input.dispatchKeyEvent", { type: "keyDown", key: "Home", code: "Home" });
  await cdp.call("Input.dispatchKeyEvent", { type: "keyUp", key: "Home", code: "Home" });
  await waitFor(cdp, `!!${rulesLink}`);
  await focusSeen(cdp, rulesLink, { preventScroll: true });
  assertEqual(
    await value(cdp, `document.activeElement === ${rulesLink}`),
    true,
    "The link had no focus before its removal's time",
  );
  await advanceClock(cdp, 3_600_000);
  await waitFor(
    cdp,
    `document.activeElement?.matches('.transcript-entry[tabindex="-1"]') && document.activeElement.textContent.includes('The rules are gone.')`,
    8_000,
    "Focus did not stay on the message whose link a change removed",
  );
}
