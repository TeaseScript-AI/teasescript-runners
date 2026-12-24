// The Playroom browser smoke's instant answers and composer states scenarios, taking the driver's `cdp`.
import { createServer } from "node:http";
import {
  addInitScript,
  assertEqual,
  clickLabelled,
  delay,
  evaluate,
  focusSeen,
  navigate,
  physicalClick,
  pressEnter,
  pressSpace,
  removeInitScript,
  setViewport,
  typeInto,
  value,
  waitFor,
  waitUntil,
} from "../driver.mjs";
import { PAGE_CLOCK } from "../page-clock.mjs";

// The scenario moves the page's clock (`PAGE_CLOCK`) past a block's timer just before an answer, so the block falls due
// inside that answer's own observation and no wake of the Playroom's runs it first.

/**
 * From page load, after `PAGE_CLOCK`: the time unshifted (`window.__now`); every `animate` call on a row element itself,
 * with its key and whether it is an entrance (its first and last keyframes are the entrance's endpoints: faded and
 * lowered, then shown and in place), into `window.__entered` while it is a list; the entrances into `window.__entrances`;
 * and the time of the next click or Enter (`__inputAt`).
 */
const ENTRANCES = `(() => {
  window.__now = () => performance.now() - (window.__timeShift ?? 0);
  const y = (translate) => Number.parseFloat(String(translate ?? '0 0').trim().split(/\\s+/u)[1] ?? '0') || 0;
  const fadeAndRise = (keyframes) => keyframes.length >= 2 &&
    Number(keyframes[0].opacity) < 1 && y(keyframes[0].translate) > 0 &&
    Number(keyframes.at(-1).opacity) === 1 && y(keyframes.at(-1).translate) === 0;
  const animate = Element.prototype.animate;
  window.__entrances = new WeakSet();
  Element.prototype.animate = function (keyframes, options) {
    const animation = animate.call(this, keyframes, options);
    if (this.matches?.('.transcript-entry')) {
      const entrance = fadeAndRise(animation.effect.getKeyframes());
      if (entrance) window.__entrances.add(animation);
      window.__entered?.push({ key: this.dataset.rowKey, entrance });
    }
    return animation;
  };
  const answers = (event) => event.type === 'click' || event.key === 'Enter';
  for (const type of ['click', 'keydown'])
    window.addEventListener(type, (event) => { if (window.__inputAt === null && answers(event)) window.__inputAt = window.__now(); }, { capture: true });
})();`;

/**
 * Records the page in pre-paint frame callbacks, up to 240 samples in its own `window.__frames`, on `__now`'s clock:
 * each row's key, message id, text, body, element mark, opacity, offset and whether an entrance runs on it with its
 * opacity below 1, its top over 1 px below its place and, stepped in the row's first frame (`stepped`), fading in and
 * rising on; the foreground buttons and any disabled; the composer. A later recorder ends its callbacks.
 */
const RECORDER = `
  let marks = window.__rowMarks ?? new WeakMap();
  window.__rowMarks = marks;
  window.__nextMark ??= 0;
  const recorded = (window.__frames = []);
  window.__recorderStopped = null;
  window.__entered = [];
  window.__inputAt = null;
  // The row's opacity, and its drawn top less its laid-out top (its parent's place, and a \`translateY\` of its own).
  const look = (row) => {
    const parent = row.offsetParent;
    const placed = parent ? parent.getBoundingClientRect().top + parent.clientTop + row.offsetTop - parent.scrollTop + (row.style.transform ? new DOMMatrixReadOnly(row.style.transform).m42 : 0) : null;
    return { opacity: Number(getComputedStyle(row).opacity), offset: placed === null ? null : row.getBoundingClientRect().top - placed };
  };
  // The row's own entrance set to a quarter, a half and three quarters of its active interval, read there and set back
  // in this callback (its start time when resolved, else its current time); null when it has no finite interval.
  const stepped = (row, animation) => {
    const { startTime, currentTime } = animation;
    const { delay, activeDuration } = animation.effect.getComputedTiming();
    if (!(activeDuration > 0 && Number.isFinite(activeDuration))) return null;
    const samples = [];
    try {
      for (const fraction of [0.25, 0.5, 0.75]) {
        animation.currentTime = delay + activeDuration * fraction;
        samples.push(look(row));
      }
    } finally {
      if (startTime !== null) animation.startTime = startTime;
      else animation.currentTime = currentTime;
    }
    return samples;
  };
  const gradual = (samples) => samples?.every(({ opacity, offset }, index) => opacity > 0 && opacity < 1 && offset > 0 && (index === 0 || (opacity > samples[index - 1].opacity && offset < samples[index - 1].offset))) === true;
  const seen = new WeakSet();
  const record = () => {
    const rows = [...document.querySelectorAll('.transcript-entry')].map((row) => {
      if (!marks.has(row)) marks.set(row, ++window.__nextMark);
      const { opacity, offset } = look(row);
      const entrance = row.getAnimations().find((animation) => animation.playState === 'running' && window.__entrances.has(animation));
      const first = !seen.has(row);
      seen.add(row);
      const steps = first && entrance ? stepped(row, entrance) : undefined;
      const bubble = row.querySelector('[data-slot="bubble-content"]')?.cloneNode(true);
      for (const label of bubble?.querySelectorAll('[data-slot="message-header"], .sr-only, .choice-marker[aria-hidden=true]') ?? []) label.remove();
      return { key: row.dataset.rowKey, id: row.dataset.messageId, index: Number(row.dataset.index), user: row.dataset.speakerId === 'user', text: row.textContent.trim(), body: bubble ? bubble.textContent : null, mark: marks.get(row), entering: !!entrance && opacity < 1 && offset > 1 && gradual(steps), opacity, offset, stepped: steps };
    });
    const buttons = [...document.querySelectorAll('[data-foreground-controls] button')].map((button) => ({ text: button.textContent.trim(), disabled: button.disabled || button.getAttribute('aria-disabled') === 'true' }));
    const field = document.querySelector('[data-composer-input]');
    const send = document.querySelector('.composer-container button[type=submit]');
    recorded.push({ at: window.__now(), rows, buttons, field: field ? { disabled: field.disabled, value: field.value } : null, send: send ? send.disabled : null });
  };
  const frame = () => {
    if (window.__frames !== recorded) return;
    try {
      record();
    } catch (error) {
      window.__recorderStopped = String(error);
      return;
    }
    if (recorded.length < 240) requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
  return true;
`;

const button = (label) =>
  `[...document.querySelectorAll('[data-foreground-controls] button')].some((b) => b.textContent.trim() === ${JSON.stringify(label)})`;
// The top of the row with `key` in the view, while it is drawn.
const top = (key) => `(() => {
  const view = document.querySelector('.transcript-scroll').getBoundingClientRect();
  const row = document.querySelector('.transcript-entry[data-row-key="' + ${key} + '"]');
  return row ? Math.round(row.getBoundingClientRect().top - view.top) : null;
})()`;

/** The frames since the recorder started, once the page settled, which end with this read. */
async function frames(cdp) {
  await delay(1_200);
  const { stopped, ...recording } = await evaluate(
    cdp,
    `const recording = { stopped: window.__recorderStopped, frames: window.__frames, entered: window.__entered, inputAt: window.__inputAt };
    window.__frames = null;
    return recording;`,
  );
  if (stopped !== null) throw new Error(`The recorder of the page's frames stopped: ${stopped}`);
  return recording;
}

/**
 * Checks that one animation started on the row `key` itself, an entrance (`ENTRANCES`), entering in the row's first
 * recorded frame (`RECORDER`); later frames are not read. Under `PAGE_CLOCK` a Vue update reads one time, so a pass
 * shows nothing of real time passing between admission and entrance.
 */
function enteredOnce({ frames, entered }, key, what) {
  const own = entered.filter((entry) => entry.key === key);
  const first = frames
    .find((frame) => frame.rows.some((row) => row.key === key))
    ?.rows.find((row) => row.key === key);
  if (own.length === 1 && own[0].entrance && first?.entering) return;
  const entrances = own.filter((entry) => entry.entrance).length;
  const shown =
    first === undefined
      ? "never drawn"
      : `${first.entering ? "" : "not "}entering (opacity ${first.opacity}, ${first.offset?.toFixed(1)} px below its place, ${first.stepped === null ? "an entrance that could not be stepped" : `stepped ${JSON.stringify(first.stepped ?? "no entrance running")}`})`;
  throw new Error(
    `${what}: ${own.length} animations of its own, ${entrances} of them an entrance; ${shown} in its first frame`,
  );
}

/**
 * Checks the first frame after the click or Enter that answered: a predicted row whose body is `text` exactly (the
 * bubble's text without its header, screen-reader labels and choice marker, which go unchecked), none of `controls`
 * among the foreground buttons, and no sampled foreground button, composer or submit control disabled. Returns the row.
 */
function answeredAtOnce({ frames, inputAt }, text, controls, what) {
  if (inputAt === null) throw new Error(`${what}: no click or Enter answered`);
  const before = frames.find((frame) => frame.at > inputAt);
  const predicted = before?.rows.find(
    (row) => row.user && row.id.startsWith("predicted-") && row.body === text,
  );
  if (!predicted)
    throw new Error(
      `${what}: the first frame after the input showed no answer: ${JSON.stringify(before?.rows.map((row) => row.body))}`,
    );
  const left = before.buttons.filter((b) => controls.includes(b.text)).map((b) => b.text);
  if (left.length > 0)
    throw new Error(
      `${what}: the first frame after the input still showed ${JSON.stringify(left)}`,
    );
  assertEqual(
    before.buttons.some((b) => b.disabled) ||
      before.field?.disabled === true ||
      before.send === true,
    false,
    `${what}: something was disabled while the answer was under way`,
  );
  return predicted;
}

/**
 * Checks the answer `text` shown at once (`answeredAtOnce`), then that the runtime's row took over its key and element and
 * that the row entered (`enteredOnce`). Returns its row key.
 */
function shownAtOnce(recording, text, controls, what) {
  const { frames } = recording;
  const predicted = answeredAtOnce(recording, text, controls, what);
  const settled = frames.at(-1).rows.find((row) => row.key === predicted.key);
  if (!settled || settled.id.startsWith("predicted-"))
    throw new Error(`${what}: the runtime's row did not take the answer's row over`);
  assertEqual(
    settled.mark,
    predicted.mark,
    `${what}: the runtime's row replaced the answer's element`,
  );
  enteredOnce(recording, predicted.key, `${what}: the answer's row`);
  return predicted.key;
}

/**
 * Instant answers (`instant-answers` package): an answer shows in the frame after its click or key, controls gone and
 * nothing greyed, and the runtime's row takes its row and element over. A block falling due within the answer puts its
 * tall message first, and following keeps the end; scrolled up, the text read stays put. A typed answer the block refused
 * leaves, its text back in the composer. Typing changes nothing in the conversation.
 */
export async function instantAnswersScenario(cdp, origin) {
  await setViewport(cdp, 1280, 800);
  const identifier = await addInitScript(cdp, PAGE_CLOCK);
  const entrances = await addInitScript(cdp, ENTRANCES);
  try {
    await navigate(cdp, `${origin}/player/?package=instant-answers`);
    await waitFor(cdp, `!!document.querySelector('[data-session-activation] button')`);
    await physicalClick(cdp, "[data-session-activation] button");
    await waitFor(cdp, button("Red"), 10_000, "The first choice did not show");
    await delay(800);

    // 1. A choice, following the conversation.
    await evaluate(cdp, RECORDER);
    await clickLabelled(cdp, "Red");
    shownAtOnce(await frames(cdp), "Red", ["Red", "Blue"], "A clicked choice");

    // 2. A block's tall message lands before the answer, following.
    await waitFor(cdp, button("Left"), 8_000, "The second choice did not show");
    await delay(800);
    await evaluate(cdp, RECORDER);
    await evaluate(cdp, `window.__timeShift = 700_000; return true;`);
    await clickLabelled(cdp, "Left");
    const left = await frames(cdp);
    const leftAnswer = shownAtOnce(
      left,
      "Left",
      ["Left", "Right"],
      "An answer a block's message overtook",
    );
    const after = left.frames.at(-1).rows;
    const block = after.find((row) => row.text.includes("Line 1 of the first block"));
    if (!block) throw new Error("The first block's message did not show");
    const answerRow = after.find((row) => row.key === leftAnswer);
    assertEqual(
      block.index < answerRow.index,
      true,
      "The block's message did not land before the answer",
    );
    // Following keeps the end, the block's tall message above it, with Return to latest hidden (owner, 2026-12-16).
    await waitFor(
      cdp,
      `(() => { const view = document.querySelector('.transcript-scroll'); return view.scrollHeight - view.clientHeight - view.scrollTop <= 2 && !document.querySelector('.return-to-latest'); })()`,
      4_000,
      "Following did not keep the end after the block's message",
    );

    // 3. The same, scrolled up: the text being read stays where it is.
    await waitFor(cdp, button("Up"), 8_000, "The third choice did not show");
    await delay(800);
    // The reader scrolls up with the wheel, as a reader does.
    const view = await value(
      cdp,
      `(() => { const r = document.querySelector('.transcript-scroll').getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }; })()`,
    );
    for (let step = 0; step < 5; step += 1) {
      await cdp.call("Input.dispatchMouseEvent", {
        type: "mouseWheel",
        ...view,
        deltaX: 0,
        deltaY: -60,
      });
      await delay(60);
    }
    await waitFor(
      cdp,
      `!!document.querySelector('.return-to-latest')`,
      4_000,
      "The wheel did not scroll up",
    );
    await delay(500);
    const reading = await value(
      cdp,
      `(() => { const view = document.querySelector('.transcript-scroll').getBoundingClientRect(); const row = [...document.querySelectorAll('.transcript-entry')].find((row) => { const { top, bottom } = row.getBoundingClientRect(); return top - view.top <= 100 && bottom - view.top > 100; }); return row?.dataset.rowKey ?? null; })()`,
    );
    // The row at the reader's eye, a little below the top of the view, whose top may be above it.
    if (reading === null) throw new Error("No row was in view to read");
    // Its buttons scroll with the conversation, out of view, and the driver would scroll to one it clicks; the reader
    // answers in the composer, outside it.
    await typeInto(cdp, "[data-composer-input]", "Up");
    await delay(300);
    const readingTop = await value(cdp, top(JSON.stringify(reading)));
    await evaluate(cdp, RECORDER);
    await evaluate(cdp, `window.__timeShift = 1_300_000; return true;`);
    await pressEnter(cdp);
    const up = await frames(cdp);
    shownAtOnce(up, "Up", ["Up", "Down"], "An answer a block's message overtook while scrolled up");
    const secondBlock = up.frames
      .at(-1)
      .rows.find((row) => row.text.includes("Line 1 of the second block"));
    if (!secondBlock) throw new Error("The second block's message did not show");
    // Rendered below the view the reader holds, not seen there: the row's entrance, not what the reader sees.
    enteredOnce(up, secondBlock.key, "The second block's message, scrolled up");
    const readingAfter = await value(cdp, top(JSON.stringify(reading)));
    assertEqual(
      readingAfter !== null && Math.abs(readingAfter - readingTop) <= 2,
      true,
      `Scrolled up, the text being read moved (${readingTop} → ${readingAfter})`,
    );

    // 4. A typed answer a block refused: its row goes, its text is back.
    await physicalClick(cdp, ".return-to-latest");
    await waitFor(
      cdp,
      `[...document.querySelectorAll('.transcript-entry')].some((row) => row.textContent.includes('Your word?'))`,
      8_000,
      "The typed question did not show",
    );
    await delay(800);
    await typeInto(cdp, "[data-composer-input]", "hello");
    // 5. Typing changes nothing in the conversation.
    await evaluate(
      cdp,
      `window.__transcriptMutations = 0; new MutationObserver((records) => { window.__transcriptMutations += records.length; }).observe(document.querySelector('.transcript-history'), { subtree: true, childList: true, attributes: true, characterData: true }); return true;`,
    );
    await cdp.call("Input.insertText", { text: " there" });
    await delay(300);
    assertEqual(
      await value(cdp, "window.__transcriptMutations"),
      0,
      "Typing in the composer changed the conversation",
    );
    await evaluate(cdp, RECORDER);
    await evaluate(cdp, `window.__timeShift = 1_900_000; return true;`);
    await pressEnter(cdp);
    const refused = await frames(cdp);
    const predictedKey = answeredAtOnce(refused, "hello there", [], "A typed answer").key;
    assertEqual(
      refused.frames.at(-1).rows.some((row) => row.key === predictedKey),
      false,
      "A refused answer stayed in the conversation",
    );
    enteredOnce(refused, predictedKey, "A refused answer, shown and gone");
    await waitFor(
      cdp,
      `document.querySelector('[data-composer-input]')?.value === 'hello there'`,
      4_000,
      "A refused answer's text did not come back",
    );
  } finally {
    await removeInitScript(cdp, entrances);
    await removeInitScript(cdp, identifier);
  }
}

/** A stand-in for the browser's `window.open`: the first tab is blocked, a later one opens; each call counted. */
const BLOCKED_FIRST_TAB = `(() => {
  window.__opens = [];
  window.open = (url) => {
    window.__opens.push(url);
    return window.__opens.length === 1 ? null : { opener: window, document: { createElement: () => ({ click() { window.__opens.push(this.href); } }) } };
  };
})();`;

/** The tab `openUrlTab` opens on a click in Chromium: the site there is told no referrer and finds no opener. */
async function openedTabIsToldNothing(cdp, origin) {
  const visits = [];
  const site = createServer((request, response) => {
    const { pathname, searchParams } = new URL(request.url, "http://site");
    if (pathname === "/") visits.push(`header ${request.headers.referer ?? "none"}`);
    if (pathname === "/told") visits.push(searchParams.get("page"));
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(
      pathname === "/"
        ? `<script>fetch("/told?page=" + encodeURIComponent("page " + (document.referrer || "none") + ", opener " + window.opener)).then(() => close())</script>`
        : "",
    );
  });
  await new Promise((resolve) => site.listen(0, "127.0.0.1", resolve));
  try {
    await navigate(cdp, `${origin}/smoke/`);
    await evaluate(
      cdp,
      `const { openUrlTab } = await import("/smoke/url-tab.js");
      const open = document.createElement("button");
      open.textContent = "Open";
      open.onclick = () => { window.__opened = openUrlTab("http://127.0.0.1:${site.address().port}/"); };
      document.body.append(open);`,
    );
    await physicalClick(cdp, "button");
    await waitUntil(cdp, () => visits.length >= 2, 8_000, "The tab did not reach its address");
    assertEqual(
      `${await value(cdp, "window.__opened")}: ${visits.join("; ")}`,
      "true: header none; page none, opener null",
      "What the site in openUrl's tab was told",
    );
  } finally {
    site.closeAllConnections();
    site.close();
  }
}

/**
 * Composer states (`composer-states` package): Space in the empty composer types a space only while a text question
 * waits. An `openUrl` whose tab the browser blocks is tried once and shows its button, focused, with no notice. A popup
 * closes in the frame of its click; when the block's question overtakes that close, the notice says so, and the popup
 * shows again once the block is answered, its button focused.
 */
export async function composerStatesScenario(cdp, origin) {
  await setViewport(cdp, 1280, 800);
  await openedTabIsToldNothing(cdp, origin);
  const clock = await addInitScript(cdp, PAGE_CLOCK);
  const tabs = await addInitScript(cdp, BLOCKED_FIRST_TAB);
  const field = `document.querySelector('[data-composer-input]')`;
  const said = (text) =>
    `[...document.querySelectorAll('.transcript-entry')].some((row) => row.textContent.includes(${JSON.stringify(text)}))`;
  const start = async () => {
    await navigate(cdp, `${origin}/player/?package=composer-states`);
    await waitFor(cdp, `!!document.querySelector('[data-session-activation] button')`);
    await physicalClick(cdp, "[data-session-activation] button");
    await waitFor(cdp, said("Your word?"), 10_000, "The text question did not show");
    await delay(500);
  };
  try {
    // Space in the empty composer: a space while a text question waits, nothing while only buttons wait.
    await start();
    await focusSeen(cdp, field);
    await pressSpace(cdp);
    assertEqual(await value(cdp, `${field}.value`), " ", "Space at a text question typed no space");
    await typeInto(cdp, "[data-composer-input]", "x");
    await pressEnter(cdp);
    await waitFor(cdp, button("Link"), 8_000, "The choices did not show");
    await delay(500);
    await focusSeen(cdp, field);
    await pressSpace(cdp);
    await delay(300);
    assertEqual(
      await value(cdp, `${field}.value + '|' + ${button("Link")}`),
      "|true",
      "Space at the choices typed or answered",
    );

    // The automatic link whose tab the browser blocked: its button and no notice; the button opens it.
    await clickLabelled(cdp, "Link");
    await waitFor(cdp, `!!document.querySelector('[data-open-url]')`, 8_000, "No link button");
    await delay(300);
    assertEqual(
      await value(cdp, `document.activeElement?.matches('[data-open-url]') ?? false`),
      true,
      "The blocked link's button had no focus after a mouse press",
    );
    assertEqual(
      await value(
        cdp,
        `[window.__opens.length, document.querySelector('.composer-notice')?.textContent.trim() ?? ''].join('|')`,
      ),
      "1|",
      "A blocked automatic link: tried once, no notice",
    );
    await physicalClick(cdp, "[data-open-url]");
    await waitFor(
      cdp,
      said("After the link."),
      8_000,
      "The link's button did not let the script go on",
    );
    assertEqual(
      await value(cdp, `window.__opens.join('|')`),
      "||https://example.com/",
      "The link's button did not open its address",
    );

    // A popup closes in the frame of its click; the block's question overtakes the close, and once the block is
    // answered the popup shows again with its button focused.
    await start();
    await typeInto(cdp, "[data-composer-input]", "x");
    await pressEnter(cdp);
    await waitFor(cdp, button("Popup"), 8_000, "The choices did not show");
    await delay(500);
    await clickLabelled(cdp, "Popup");
    const popup = `document.querySelector('[role=dialog]')`;
    await waitFor(cdp, `!!${popup}`, 8_000, "The popup did not show");
    await delay(500);
    await evaluate(
      cdp,
      `window.__timeShift = 700_000; document.addEventListener('click', () => requestAnimationFrame(() => { window.__popupAfterClick = !!${popup}; }), { capture: true, once: true }); return true;`,
    );
    await clickLabelled(cdp, "OK", "[role=dialog] button");
    await waitFor(cdp, `window.__popupAfterClick !== undefined`, 2_000);
    assertEqual(
      await value(cdp, `window.__popupAfterClick`),
      false,
      "The popup did not close at once",
    );
    await waitFor(
      cdp,
      said("A block's question?"),
      8_000,
      "The block did not overtake the popup's close",
    );
    const overtaken = await value(cdp, `!!${popup}`);
    await typeInto(cdp, "[data-composer-input]", "b");
    await pressEnter(cdp);
    await waitFor(cdp, `!!${popup}`, 8_000, "The overtaken popup did not show again");
    await delay(300);
    const again = await value(cdp, `${popup}.contains(document.activeElement)`);
    assertEqual(
      `${overtaken} / ${again}`,
      "false / true",
      "The overtaken popup: shown under the block / focused once it shows again",
    );
    await clickLabelled(cdp, "OK", "[role=dialog] button");
    await waitFor(
      cdp,
      said("After the popup."),
      8_000,
      "The popup's close did not let the script go on",
    );
  } finally {
    await removeInitScript(cdp, tabs);
    await removeInitScript(cdp, clock);
  }
}
