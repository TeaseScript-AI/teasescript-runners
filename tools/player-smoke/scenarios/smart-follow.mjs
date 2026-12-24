// The Playroom browser smoke's smart-follow scenario, taking the driver's `cdp`.
import {
  assertEqual,
  clickLabelled,
  evaluate,
  focusSeen,
  key,
  navigate,
  physicalClick,
  setViewport,
  value,
  waitFor,
} from "../driver.mjs";

// The smart-follow fixture's ask, which it says as a row, and the rows its two permanent buttons add.
const PROMPT = "Type anything to stop";
const FIRST = "The first appended message.";
const SECOND = "The second appended message.";

// The page side of `smartFollowScenario`: a ledger that applies `INTERVALS`, the claim's one home.
const FOLLOW = `(() => {
  const view = () => document.querySelector('.transcript-scroll');
  const entries = () => [...document.querySelectorAll('.transcript-entry')];
  const body = (entry) => {
    const bubble = entry.querySelector('[data-slot="bubble-content"]')?.cloneNode(true);
    for (const label of bubble?.querySelectorAll('[data-slot="message-header"], .sr-only') ?? []) label.remove();
    return bubble?.textContent.trim() ?? null;
  };
  const near = (place, frozen) => !!place && Math.abs(place.offset - frozen.offset) <= 2;
  // The claim: an interval opens at its trusted input's capture and closes at the next or the final read. Windows and
  // growth waits run from capture (a Playroom slow to take an input is outside them), layout after a growth from it;
  // a pair must latch before a window's end. Pairs compare IDs (Page Up's also the offset), later frames ID and
  // position. The ask is its row and an editable field: an idle chat field after the prompt is not told apart.
  const INTERVALS = [
    { input: 'End', rows: 41, window: 8_000,
      outcome: (s) => s.latest && !s.shown && s.editable && s.last.position === 41 && s.last.body === ${JSON.stringify(PROMPT)} },
    { input: 'Page Up', rows: 41, window: 4_000, freezes: true,
      outcome: (s, frozen) => !s.latest && s.shown && (frozen ? near(s.anchor, frozen) : !!s.top) },
    { input: 'Append one', rows: 41, grows: 15_000, window: 8_000, anchored: true,
      before: (s, frozen) => near(s.anchor, frozen), outcome: (s, frozen) => near(s.anchor, frozen) },
    { input: 'Return to latest', rows: 42, window: 8_000,
      outcome: (s) => s.latest && !s.shown && s.last.position === 42 && s.last.body === ${JSON.stringify(FIRST)} },
    { input: 'Append two', rows: 42, grows: 10_000, window: 2_000,
      before: (s) => s.latest && !s.shown && s.last.position === 42,
      outcome: (s) => s.latest && !s.shown && s.last.position === 43 && s.last.body === ${JSON.stringify(SECOND)} },
  ];
  // Times, all on the page's clock and each refused unless finite: an input's is the \`performance.now()\` of its
  // capture (its event's \`timeStamp\` kept beside it), a growth's that of the observer delivery that first saw the
  // new count, a frame's its animation-frame timestamp.
  const ledger = { inputs: [], growths: [], breach: null, frames: 0, largestGap: 0, intervals: INTERVALS.map(() => ({})) };
  let current = -1;
  let [lastFrame, frozen, previous] = [null, null, null];
  // The view's scroll offset at the last two sampled frames: a window's end tells a view still moving (#5803).
  let scrollTops = [null, null];
  const breach = (why, extra) => {
    ledger.breach ??= { interval: INTERVALS[current]?.input ?? 'start', why, ...extra };
  };
  // A sample of the frame.
  const sample = () => {
    const rows = entries();
    const top = view().getBoundingClientRect().top;
    const place = (entry) => entry && { id: entry.dataset.messageId, position: Number(entry.getAttribute('aria-posinset')), offset: entry.getBoundingClientRect().top - top };
    const field = document.querySelector('[data-composer-input]');
    const last = rows.at(-1);
    const scroll = view();
    return {
      count: Number(rows[0]?.getAttribute('aria-setsize')),
      rows: rows.map((entry) => ({ id: entry.dataset.messageId, position: Number(entry.getAttribute('aria-posinset')) })),
      latest: scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop <= 2,
      shown: !!document.querySelector('.return-to-latest'),
      editable: !!field && !field.disabled && !field.readOnly,
      last: last ? { id: last.dataset.messageId, position: Number(last.getAttribute('aria-posinset')), body: body(last) } : {},
      top: place(rows.find((entry) => entry.getBoundingClientRect().bottom > top + 1)),
      anchor: frozen && place(rows.find((entry) => entry.dataset.messageId === frozen.id)),
    };
  };
  // An absent or empty position reads as 0, which no row has.
  const malformed = (s) => !Number.isInteger(s.count) || s.rows.length === 0 || s.rows.some((row) => !row.id || !Number.isInteger(row.position) || row.position < 1);
  // The same row in both qualifying frames, by ID: the new anchor, also still; the frozen anchor; else the last row.
  const same = (a, b, spec) => spec.freezes
    ? a.top.id === b.top.id && Math.abs(a.top.offset - b.top.offset) < 0.5
    : spec.anchored ? a.anchor.id === b.anchor.id : a.last.id === b.last.id;
  // The row a latched outcome is about: Page Up's top row, then its frozen anchor; the anchor; else the last row.
  const judged = (s, spec) => spec.freezes && !frozen ? s.top : spec.freezes || spec.anchored ? s.anchor : s.last;
  const frame = (time) => {
    if (!Number.isFinite(time)) return breach("a frame's time is not a number", { time: String(time) });
    if (lastFrame !== null) ledger.largestGap = Math.max(ledger.largestGap, time - lastFrame);
    [lastFrame, ledger.frames] = [time, ledger.frames + 1];
    requestAnimationFrame(frame);
    if (ledger.breach || current < 0 || current >= INTERVALS.length) return;
    const spec = INTERVALS[current];
    const state = ledger.intervals[current];
    let s;
    try {
      s = sample();
    } catch (error) {
      return breach('the sample threw: ' + (error?.message ?? String(error)));
    }
    scrollTops = [scrollTops[1], view().scrollTop];
    if (malformed(s)) return breach('a row without an ID or a whole list position, or no whole count', { sample: s });
    // Deadlines first, each against the time of what it bounds.
    const growth = state.growth;
    if (spec.grows && !growth && time - state.at >= spec.grows) return breach('no growth within ' + spec.grows + ' ms of the input');
    if (spec.grows && growth && growth.at - state.at >= spec.grows) return breach('the growth came ' + Math.round(growth.at - state.at) + ' ms after the input');
    const from = spec.grows ? growth?.at : state.at;
    // Each frame inside the window counts, holding or not: the breach tells no timely sample from no timely pair.
    if (!state.latched && from !== undefined && time - from >= spec.window) {
      const why = state.observed ? 'the outcome did not hold in two frames within ' + spec.window + ' ms' : 'no observation fell inside the ' + spec.window + ' ms window';
      const load = ledger.frames + ' frames, the longest gap ' + Math.round(ledger.largestGap) + ' ms, scrollTop ' + scrollTops.map(String).join(' then ');
      return breach(why + ' (' + load + ')', { sample: s, frame: Math.round(time), end: Math.round(from + spec.window) });
    }
    if (from !== undefined) state.observed = true;
    const rows = spec.rows + (growth ? 1 : 0);
    if (s.count !== rows) return breach('the count is ' + s.count + ', not ' + rows, { sample: s });
    if (spec.grows && !growth) {
      if (!spec.before(s, frozen)) breach('the view changed before the growth', { sample: s, frozen });
      return;
    }
    const holds = spec.outcome(s, frozen);
    const row = judged(s, spec);
    if (state.latched) {
      if (!holds) breach('the outcome stopped holding after it latched', { sample: s, frozen });
      else if (row?.id !== state.row.id || row?.position !== state.row.position)
        breach('the judged row changed after the latch', { sample: s, row: state.row });
      return;
    }
    if (holds && previous && same(previous, s, spec)) {
      state.row = { id: row.id, position: row.position };
      if (spec.freezes) frozen = s.top;
      state.latched = Math.round(time);
    }
    previous = holds ? s : null;
  };
  requestAnimationFrame(frame);
  new MutationObserver(() => {
    const now = Number(document.querySelector('.transcript-entry')?.getAttribute('aria-setsize'));
    const before = ledger.growths.at(-1)?.to ?? ledger.seen;
    if (now === before) return;
    const at = performance.now();
    if (!Number.isFinite(at)) return breach("a growth's time is not a number", { at: String(at) });
    const growth = { at, from: before, to: now };
    ledger.growths.push(growth);
    if (current < 0) return;
    if (current >= INTERVALS.length) return breach('the count changed after the final read', { growth });
    const spec = INTERVALS[current];
    const state = ledger.intervals[current];
    if (spec.grows && !state.growth && growth.from === spec.rows && growth.to === spec.rows + 1) state.growth = growth;
    else breach('the count changed from ' + growth.from + ' to ' + growth.to, { growth });
  }).observe(document, { subtree: true, childList: true, attributes: true });
  ledger.seen = Number(document.querySelector('.transcript-entry')?.getAttribute('aria-setsize'));
  // The inputs, seen in window capture before the Playroom's own handlers: a trusted End or Page Up keydown on the
  // transcript's view, a trusted click in a permanent button or the Return to latest control.
  const inputOf = (event) => {
    if (event.type === 'keydown') return { End: 'End', PageUp: 'Page Up' }[event.key];
    const control = event.target.closest?.('[data-permanent-button], .return-to-latest');
    return control && (control.matches('.return-to-latest') ? 'Return to latest' : control.textContent.trim());
  };
  const record = (event) => {
    const name = inputOf(event);
    if (!INTERVALS.some((spec) => spec.input === name)) return;
    const at = performance.now();
    ledger.inputs.push({ name, at, timeStamp: event.timeStamp, trusted: event.isTrusted });
    if (!Number.isFinite(at)) return breach("an input's capture time is not a number", { at: String(at) });
    const next = INTERVALS[current + 1];
    if (!event.isTrusted) return breach('an untrusted ' + name);
    if (event.type === 'keydown' && event.target !== view()) return breach(name + ' outside the transcript view');
    if (next?.input !== name) return breach('a ' + name + ' where ' + (next?.input ?? 'no input') + ' was due');
    if (current >= 0 && !ledger.intervals[current].latched) return breach(name + ' before the outcome latched');
    [current, previous] = [current + 1, null];
    ledger.intervals[current].at = at;
  };
  addEventListener('keydown', record, true);
  addEventListener('click', record, true);
  window.__follow = {
    // "saw no" when the page never saw the input.
    latch: (name) => new Promise((resolve) => {
      const index = INTERVALS.findIndex((spec) => spec.input === name);
      const asked = performance.now();
      const check = () => {
        if (ledger.breach) return resolve({ ok: false, ...ledger.breach, ledger });
        if (ledger.intervals[index].latched) return resolve({ ok: true });
        if (current < index && performance.now() - asked > 10_000) return resolve({ ok: false, interval: name, why: 'the page saw no ' + name, ledger });
        requestAnimationFrame(check);
      };
      check();
    }),
    // The final read: it closes the last interval and returns the ledger.
    finish: () => {
      if (current !== INTERVALS.length - 1) breach('the final read before the last interval');
      current = INTERVALS.length;
      return { ok: ledger.breach === null, ...ledger };
    },
  };
})();`;

/**
 * Smart follow on the `smart-follow` package, whose rows the scenario adds itself by pressing permanent buttons: the
 * inputs and outcomes of `INTERVALS` in `FOLLOW`, sent in order, each after the page latched the one before.
 * Interleavings and batched entries stay with `transcriptMovesScenario`.
 */
export async function smartFollowScenario(cdp, origin) {
  await setViewport(cdp, 1280, 800);
  await start(cdp, origin);
  const view = `document.querySelector('.transcript-scroll')`;
  await waitFor(cdp, `!!${view}`, 8_000, "The smart-follow package showed no transcript");
  await evaluate(cdp, FOLLOW);
  const failed = (outcome) =>
    new Error(`Smart follow, ${outcome.interval}: ${outcome.why}: ${JSON.stringify(outcome)}`);
  const step = async (name, input) => {
    await input();
    const outcome = await evaluate(cdp, `return window.__follow.latch(${JSON.stringify(name)});`);
    if (!outcome.ok) throw failed(outcome);
  };
  await waitFor(
    cdp,
    `(() => { const field = document.querySelector('[data-composer-input]'); return document.querySelector('.transcript-entry')?.getAttribute('aria-setsize') === '41' && !!field && !field.disabled && !field.readOnly; })()`,
    8_000,
    "The smart-follow package did not show its 41 rows and an editable field",
  );
  await focusSeen(cdp, view);
  await step("End", () => key(cdp, "End"));
  await step("Page Up", () => key(cdp, "PageUp"));
  await step("Append one", () => clickLabelled(cdp, "Append one", "[data-permanent-button]"));
  // A player types on after a mouse press on a button that stays (ANSWER-AND-USE-DIALOGS.md, "Input growth, focus, and
  // keyboard behavior").
  assertEqual(
    await value(cdp, `document.activeElement?.matches('[data-composer-input]') ?? false`),
    true,
    "The composer had no focus after a mouse press on a permanent button",
  );
  await step("Return to latest", () => physicalClick(cdp, ".return-to-latest"));
  await step("Append two", () => clickLabelled(cdp, "Append two", "[data-permanent-button]"));
  const ledger = await value(cdp, "window.__follow.finish()");
  if (!ledger.ok) throw failed({ ...ledger.breach, ledger });
}

async function start(cdp, origin) {
  await navigate(cdp, `${origin}/player/?package=smart-follow`);
  await waitFor(cdp, `!!document.querySelector('[data-session-activation] button')`);
  await physicalClick(cdp, "[data-session-activation] button");
}

/** How far the view is from its end once it shows `rows` rows and has stood still for 12 frames. */
const restsFromEnd = (cdp, rows) =>
  evaluate(
    cdp,
    `return new Promise((resolve) => {
      let [last, still, frames] = [null, 0, 0];
      const check = () => {
        const view = document.querySelector('.transcript-scroll');
        const shown = document.querySelector('.transcript-entry')?.getAttribute('aria-setsize') === '${rows}';
        const place = shown ? [view.scrollTop, view.scrollHeight, view.clientHeight].join() : null;
        still = place !== null && place === last ? still + 1 : 0;
        last = place;
        if (still >= 12) return resolve(view.scrollHeight - view.clientHeight - view.scrollTop);
        if ((frames += 1) > 600) return resolve(null);
        requestAnimationFrame(check);
      };
      check();
    });`,
  );

/**
 * The follow of a player at the end who scrolls nothing, over the two rows they add, at ten window heights: whether the
 * end falls on a pixel of the screen, or up to half a one beside it, differs from height to height (#8149).
 */
export async function followAtHeightsScenario(cdp, origin) {
  const lost = [];
  for (let height = 800; height < 810; height += 1) {
    await setViewport(cdp, 1280, height);
    await start(cdp, origin);
    const left = [await restsFromEnd(cdp, 41)];
    for (const [label, rows] of [
      ["Append one", 42],
      ["Append two", 43],
    ]) {
      await clickLabelled(cdp, label, "[data-permanent-button]");
      left.push(await restsFromEnd(cdp, rows));
    }
    if (left.some((distance) => distance === null || Math.abs(distance) > 2))
      lost.push(`${height} px high: ${left.join(", ")}`);
  }
  if (lost.length > 0)
    throw new Error(
      `The conversation left a player who had not scrolled, in px from its end at Start and after each message, in a window ${lost.join("; ")}. At another density than 1, read #8120 first: main loses such a player at some heights`,
    );
}
