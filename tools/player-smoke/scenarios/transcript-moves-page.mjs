/*
 * The page's own script for the transcript-moves scenario, which serves it to the page through its Vite plugin
 * (`transcript-moves.mjs`, whose header says what a backtick in it does): it mounts the real `Transcript.vue` and plays
 * a move.
 */
import { parseMessageMarkup } from "../../../dist/src/message-markup.js";
import { hitAtCentre } from "../hit-at-centre.mjs";

export const FIXTURE = String.raw`
import { createApp, h, nextTick, ref } from "vue";
import Transcript from "/src/transcript/Transcript.vue";
import "/src/style.css";

// Its imports loaded and evaluated, for the record of a page that does not mount (#5628).
window.fixtureEvaluated = true;
const speakers = {
  guide: { name: "Guide", accent: "#336699", avatar: "G", fontFamily: "sans-serif" },
  other: { name: "Guest", accent: "#993366", avatar: "O", fontFamily: "sans-serif" },
};
// The conversation's end-of-scroll reports not yet run: a 150 ms timer from each scroll event (SCROLLING_MS in
// Transcript.vue), until which Return to latest stays hidden (#5612).
const reports = new Set();
{
  const setTimeout = window.setTimeout;
  const clearTimeout = window.clearTimeout;
  window.setTimeout = function (callback, ms, ...args) {
    if (ms !== 150) return setTimeout.call(this, callback, ms, ...args);
    const id = setTimeout.call(this, (...values) => {
      reports.delete(id);
      callback(...values);
    }, ms, ...args);
    reports.add(id);
    return id;
  };
  window.clearTimeout = function (id) {
    reports.delete(id);
    return clearTimeout.call(this, id);
  };
}
// The rules the conversation's code does not show (#6920): it reads layout only in its size report (reads); a scroll
// gets that report, its observer's (the one that observes the view), in its own frame (late); and a row it mounts is
// measured in the frame it shows in (putOff: a row its observer has not measured by the second frame start it is
// connected at, or a report the browser puts off to the next frame, the "ResizeObserver loop" error, while a mounted
// row is still unmeasured).
const rules = { reads: [], late: [], putOff: [], stopped: null };
{
  Error.stackTraceLimit = 40;
  let reporting = 0;
  let scrolledAt = null;
  let frameAt = 0;
  const unmeasured = new Set();
  const measured = new WeakSet();
  let connected = new Set();
  const Observer = window.ResizeObserver;
  window.ResizeObserver = class extends Observer {
    constructor(callback) {
      super((changes, observer) => {
        reporting += 1;
        if (this.transcript)
          for (const change of changes) {
            unmeasured.delete(change.target);
            measured.add(change.target);
          }
        try {
          callback(changes, observer);
        } finally {
          reporting -= 1;
          if (this.transcript) scrolledAt = null;
        }
      });
      this.transcript = false;
    }
    observe(target, options) {
      if (target.matches(".transcript-scroll")) this.transcript = true;
      return super.observe(target, options);
    }
  };
  const note = (name) => {
    if (reporting > 0) return;
    // The frames: this function's, the counting wrapper's, then the reader's.
    const caller = (new Error().stack ?? "").split("\n")[3] ?? "";
    if (caller.includes("/src/transcript/") && rules.reads.length < 20) rules.reads.push(name + " " + caller.trim());
  };
  const count = (owner, names) => {
    for (const name of names) {
      const own = Object.getOwnPropertyDescriptor(owner, name);
      if (own.get)
        Object.defineProperty(owner, name, { ...own, get() { note(name); return own.get.call(this); } });
      else
        owner[name] = function (...values) { note(name); return own.value.apply(this, values); };
    }
  };
  count(Element.prototype, ["clientTop", "clientLeft", "clientWidth", "clientHeight", "scrollTop", "scrollLeft", "scrollWidth", "scrollHeight", "getBoundingClientRect", "getClientRects"]);
  count(HTMLElement.prototype, ["offsetTop", "offsetLeft", "offsetWidth", "offsetHeight", "offsetParent", "innerText"]);
  count(Range.prototype, ["getBoundingClientRect", "getClientRects"]);
  count(window, ["getComputedStyle"]);
  new MutationObserver((records) => {
    for (const record of records) {
      for (const node of record.addedNodes) if (node instanceof Element && node.matches(".transcript-entry")) unmeasured.add(node);
      for (const node of record.removedNodes) unmeasured.delete(node);
    }
  }).observe(document, { childList: true, subtree: true });
  document.addEventListener("scroll", (event) => {
    if (event.target instanceof Element && event.target.matches(".transcript-scroll")) scrolledAt ??= performance.now();
  }, { capture: true, passive: true });
  const look = () => {
    if (scrolledAt !== null && scrolledAt < frameAt && rules.late.length < 20) {
      rules.late.push("a scroll at " + Math.round(scrolledAt) + " ms, unreported at " + Math.round(performance.now()) + " ms");
      scrolledAt = null;
    }
    // A row connected at the last frame's start has had that frame's reports.
    const now = new Set(document.querySelectorAll(".transcript-entry"));
    for (const row of now)
      if (connected.has(row) && !measured.has(row) && rules.putOff.length < 20)
        rules.putOff.push("unmeasured a frame: " + row.dataset.messageId);
    connected = now;
    frameAt = performance.now();
  };
  const frame = () => {
    try {
      look();
    } catch (error) {
      rules.stopped = String(error);
      return;
    }
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
  window.addEventListener("error", (event) => {
    if (!String(event.message).includes("ResizeObserver loop")) return;
    const rows = [...unmeasured].filter((row) => row.isConnected).map((row) => row.dataset.messageId);
    if (rows.length > 0 && rules.putOff.length < 20) rules.putOff.push(rows.join(","));
  });
}
// A move's page may set the view's height and the rows it mounts with: view=<px>, rows=<count>, or lines=<count> for one
// message of that many lines; rowHeight=<px> fixes the height of each history and burst row.
const page = new URLSearchParams(location.search);
if (page.has("rowHeight")) {
  const style = document.createElement("style");
  style.textContent = '.transcript-entry:is([data-message-id^="row-"], [data-message-id^="burst-"]) { height: ' + Number(page.get("rowHeight")) + "px !important; box-sizing: border-box !important; overflow: hidden !important }";
  document.head.append(style);
}
const history = (count, prefix) => Array.from({ length: count }, (_, index) => ({ id: prefix + index, kind: "message", speakerId: "guide", text: "History " + index }));
const entries = ref(
  page.has("lines")
    ? [{ id: "tall", kind: "message", speakerId: "guide", text: Array.from({ length: Number(page.get("lines")) }, (_, index) => "Line " + (index + 1)).join("\n") }]
    : history(Number(page.get("rows") ?? 40), "row-"),
);
const revision = ref(1);
const height = ref(Number(page.get("view") ?? 480));
const inset = ref(0);
const pending = ref(null);
// The removed rows, which the session's store extends in place and announces by the revision.
const removed = [];
// The regrouping removals' rows (regroup=bubble, prose or same): row 6 is another speaker's, so that its removal takes
// row 7's name away. For bubbles row 20 is too, so that row 21's removal gives row 22 its name; row 30, whose removal
// takes row 31's name away below the row read; and row 13, before row 14, which a script cleared: its body is an empty
// paragraph. Each row's text is parsed markup, as a script's, and font=<px> sets the root font size, whose fractional
// layout the measurement keeps.
const regroup = page.get("regroup");
// A removal above a scrolled-back reader (away): row 1 is another speaker's, so that its removal takes row 2's name away.
if (page.has("away")) entries.value[1].speakerId = "other";
if (regroup !== null) {
  if (page.has("font")) document.documentElement.style.fontSize = page.get("font") + "px";
  const parsed = ${JSON.stringify(Object.fromEntries(Array.from({ length: 40 }, (_, index) => [index, parseMessageMarkup("History " + index)])))};
  for (const [index, entry] of entries.value.entries()) entry.content = parsed[index];
  entries.value[6].speakerId = "other";
  if (regroup === "bubble") {
    entries.value[13].speakerId = "other";
    Object.assign(entries.value[14], { text: "", content: ${JSON.stringify(parseMessageMarkup(""))} });
    entries.value[20].speakerId = "other";
    entries.value[30].speakerId = "other";
  }
  if (regroup === "prose")
    for (const index of [5, 6, 7])
      entries.value[index].presentation = { kind: "prose", position: null, align: null, color: null, font: null, background: null };
}
// The Vue errors of the removals page, which its move checks; other pages leave them to Vue.
const errors = [];
const app = createApp({
  setup: () => () =>
    h("div", { style: "height:" + height.value + "px;width:600px;display:flex;position:relative" }, [
      h(Transcript, { entries: entries.value, speakers, revision: revision.value, bottomInset: inset.value, pending: pending.value, removedRows: removed }),
    ]),
});
if (page.has("removals"))
  app.config.errorHandler = (error) => {
    errors.push(String(error));
    console.error(error);
  };
app.mount("#app");

const frames = (count) => new Promise((resolve) => {
  const step = (left) => (left === 0 ? resolve() : requestAnimationFrame(() => step(left - 1)));
  step(count);
});
let added = 0;
async function append(text, id = "added-" + added++) {
  entries.value.push({ id, kind: "message", speakerId: "guide", text });
  revision.value += 1;
  await nextTick();
  await nextTick();
}
const TALL = Array.from({ length: 30 }, (_, index) => "Line " + (index + 1) + " of a message taller than the view.").join("\n");
// The player's answer, shown until its entry arrives; then its entry and a reply arrive together.
const ANSWER = { id: "answer", renderKey: "answer", kind: "message", speakerId: "guide", text: "The player's answer." };
async function showAnswer() {
  pending.value = ANSWER;
  revision.value += 1;
  await nextTick();
  await frames(12);
}
async function settle() {
  entries.value.push({ ...ANSWER, id: "answer-entry" });
  pending.value = null;
  await append("A reply to the answer.");
}
const MOUNT_MESSAGE = "A message during the mount.";
const mountAppended = page.has("mount") ? append(MOUNT_MESSAGE) : null;

// The first message's top below the view's top, or null where it is not drawn; and whether Home put it at the top.
function atFirst(view) {
  const first = view.querySelector('.transcript-entry[aria-posinset="1"]');
  return first && Math.round(first.getBoundingClientRect().top - view.getBoundingClientRect().top);
}
const homed = (view) => atFirst(view) !== null && Math.abs(atFirst(view)) <= 2;

// The view at rest: the sample and the view's offset and height unchanged for 10 frames, no end-of-scroll report pending.
async function settled(view, sample, phase) {
  let quietFrames = 0;
  let seen = null;
  const scrolled = () => (quietFrames = 0);
  view.addEventListener("scroll", scrolled);
  try {
    for (let frame = 0; frame < 600; frame += 1) {
      await frames(1);
      const state = sample();
      const now = JSON.stringify([view.scrollTop, view.scrollHeight, state]);
      if (now !== seen) {
        seen = now;
        scrolled();
      } else quietFrames += 1;
      if (quietFrames >= 10 && reports.size === 0) return state;
    }
    throw new Error(phase + ": the view did not settle within 600 frames" + (reports.size > 0 ? ", an end-of-scroll report pending" : "") + ": " + JSON.stringify(sample()));
  } finally {
    view.removeEventListener("scroll", scrolled);
  }
}

// Holds the view's scroll events from start() until release(), which delivers one of each kind held and returns how
// many scroll events it held: the report of a move is a scroll event, not a scrollend.
function scrollEvents(view) {
  let holding = false;
  let count = 0;
  const held = new Set();
  const hold = (event) => {
    if (!holding || event.target !== view) return;
    event.stopImmediatePropagation();
    held.add(event.type);
    if (event.type === "scroll") count += 1;
  };
  window.addEventListener("scroll", hold, { capture: true });
  window.addEventListener("scrollend", hold, { capture: true });
  return {
    get holding() {
      return holding;
    },
    start() {
      holding = true;
    },
    release() {
      holding = false;
      window.removeEventListener("scroll", hold, { capture: true });
      window.removeEventListener("scrollend", hold, { capture: true });
      const types = [...held];
      held.clear();
      for (const type of types) view.dispatchEvent(new Event(type));
      return count;
    },
  };
}

/*
 * Holds the timers of a scroll's rest (150 ms, SCROLLING_MS in Transcript.vue): the scroll rests where a move calls
 * rest(), and never because a busy page stalled between two steps (#9325).
 */
function holdRests() {
  const { setTimeout, clearTimeout } = window;
  const held = new Map();
  let last = 0;
  window.setTimeout = function (callback, ms, ...args) {
    if (ms !== 150) return setTimeout.call(this, callback, ms, ...args);
    last -= 1;
    held.set(last, () => callback(...args));
    return last;
  };
  window.clearTimeout = function (id) {
    if (!held.delete(id)) clearTimeout.call(this, id);
  };
  return function rest() {
    const due = [...held.values()];
    held.clear();
    for (const run of due) run();
  };
}

/*
 * After the reader's own scroll to the end, the conversation's end-of-scroll report waits 150 ms. When it fires, the
 * report runs and a message arrives, all before Home's scroll event: Home moves in that task before the report
 * (homeAfterScroll), or moved before the report fired, its scroll events held (homeHeldReport).
 */
async function homeAfterScroll(view, key, place, early) {
  const timeout = window.setTimeout;
  let onReport = null;
  window.setTimeout = function (callback, ms, ...args) {
    return timeout.call(this, () => {
      if (ms !== 150 || onReport === null) return callback(...args);
      const run = onReport;
      onReport = null;
      run(() => callback(...args));
    }, ms);
  };
  const events = scrollEvents(view);
  try {
    await frames(12);
    const scrolled = () => new Promise((resolve) => view.addEventListener("scroll", resolve, { once: true }));
    let event = scrolled();
    view.scrollTop -= 2;
    await event;
    event = scrolled();
    view.scrollTop += 2;
    await event;
    const before = place();
    await new Promise((resolve, reject) => {
      onReport = async (report) => {
        try {
          if (!early) {
            key("Home");
            for (let turn = 0; turn < 8; turn += 1) await Promise.resolve();
          }
          report();
          await append("A message after the move.");
          resolve();
        } catch (error) {
          reject(error);
        }
      };
      timeout(() => reject(new Error("no end-of-scroll report was pending")), 3000);
      if (early) {
        events.start();
        key("Home");
      }
    });
    await frames(8);
    const during = place();
    const held = events.release();
    await frames(4);
    return { before, during, after: place(), held };
  } finally {
    window.setTimeout = timeout;
    events.release();
  }
}

// Two removals as the session's store presents them: the entry replaced by one marked removed and its index merged
// into the removed rows in place. The last message grows and is removed at the end; after a requested scroll of 600 px
// up the first is removed; then a resize, Home and End.
async function removals(view, key, position) {
  const remove = async (index) => {
    entries.value[index] = { ...entries.value[index], removed: true };
    removed.splice(0, removed.length, ...[...removed, index].sort((left, right) => left - right));
    revision.value += 1;
    await frames(12);
  };
  const last = entries.value.length - 1;
  const lastRow = () => view.querySelector('[data-message-id="' + entries.value[last].id + '"]');
  // Where the view is, the reported row count, the rendered IDs and the Vue errors so far.
  const sample = () => ({
    ...position(),
    rows: view.querySelector(".transcript-entry")?.getAttribute("aria-setsize") ?? null,
    ids: [...view.querySelectorAll(".transcript-entry")].map((row) => row.dataset.messageId),
    errors: [...errors],
  });
  await frames(12);
  entries.value[last] = { ...entries.value[last], text: Array.from({ length: 40 }, (_, index) => "Line " + (index + 1)).join("\n") };
  revision.value += 1;
  await frames(12);
  const grown = { ...sample(), height: lastRow()?.getBoundingClientRect().height ?? null };
  await remove(last);
  const first = sample();
  view.scrollTop -= 600;
  const away = await settled(view, sample, "away");
  await remove(0);
  const removedBoth = sample();
  height.value = 700;
  await frames(12);
  key("Home");
  await frames(18);
  const home = { ...sample(), first: view.querySelector('.transcript-entry[aria-posinset="1"]')?.dataset.messageId ?? null };
  key("End");
  await frames(18);
  return { grown, first, away, removedBoth, home, end: { ...sample(), viewport: view.clientHeight } };
}

// Every row measured, at the end: then the reader's scroll moves only by what the reader scrolled.
async function measureEveryRow(view, key) {
  key("Home");
  await frames(5);
  for (let step = 0; step < 30 && view.scrollHeight - view.clientHeight - view.scrollTop > 2; step += 1) {
    view.scrollTop = Math.min(view.scrollTop + 240, view.scrollHeight - view.clientHeight);
    await frames(4);
  }
  key("End");
  await frames(18);
}

// The tracked row's drawn top and whether the history glides, at each of the next count frames.
async function drawn(place, count) {
  const history = document.querySelector(".transcript-history");
  const samples = [];
  for (let frame = 0; frame < count; frame += 1) {
    await frames(1);
    samples.push({ tracked: place().tracked, glides: history.getAnimations().length > 0 });
  }
  return samples;
}

const lines = (count) => Array.from({ length: count }, (_, line) => "Line " + (line + 1)).join("\n");

// Scrolls until the top of row "index" is 7 px above the view's top, toward the row while it is not rendered.
async function positionReader(view, index) {
  const viewTop = () => view.getBoundingClientRect().top;
  const row = () => view.querySelector('[data-message-id="row-' + index + '"]');
  for (let step = 0; Math.abs((row()?.getBoundingClientRect().top ?? Infinity) - viewTop() + 7) > 1; step += 1) {
    if (step === 40) throw new Error("row-" + index + " did not reach 7 px above the view's top");
    const first = Number(view.querySelector(".transcript-entry")?.dataset.messageId.slice(4) ?? 0);
    view.scrollTop += row() === null ? (first < index ? 300 : -300) : row().getBoundingClientRect().top - viewTop() + 7;
    await settled(view, () => Math.round(view.scrollTop), "row " + index);
  }
}

// The reader scrolls back 300 px and rests; a rendered message wholly above the view then gets 16 lines in place, more
// than the view's distance from the end, so the old end would clamp the correction (#2873), and less than the view, so
// a glide would show. The row read stays, unmoved.
async function growthAbove(view, key, place, track) {
  await measureEveryRow(view, key);
  view.scrollTop -= 300;
  const reader = (await settled(view, place, "the reader's scroll")).reading;
  track(reader.id);
  const viewTop = view.getBoundingClientRect().top;
  const above = [...view.querySelectorAll(".transcript-entry")].filter((row) => row.getBoundingClientRect().bottom <= viewTop).at(-1);
  if (above === undefined) throw new Error("growthAbove: no rendered row wholly above the view");
  const index = entries.value.findIndex((entry) => entry.id === above.dataset.messageId);
  const fromEnd = view.scrollHeight - view.clientHeight - view.scrollTop;
  const height = view.scrollHeight;
  entries.value[index] = { ...entries.value[index], contentSequence: 1, text: lines(16) };
  revision.value += 1;
  const motion = await drawn(place, 12);
  const during = place();
  const after = await settled(view, place, "the growth");
  return { expected: reader.top, fromEnd, view: view.clientHeight, grew: view.scrollHeight - height, glided: motion.some((sample) => sample.glides), during, after };
}

// Following at the end, the last message changes in place to a count of lines; the motion is drawn from the next tick.
async function follow(view, key, place, track, count) {
  await measureEveryRow(view, key);
  const reader = (await settled(view, place, "the end")).reading;
  track(reader.id);
  const height = view.scrollHeight;
  const last = entries.value.length - 1;
  entries.value[last] = { ...entries.value[last], contentSequence: 1, text: lines(count) };
  revision.value += 1;
  await nextTick();
  const motion = await drawn(place, 5);
  const after = await settled(view, place, "the change");
  return { expected: reader.top, grew: view.scrollHeight - height, motion, after };
}

// The reader at 668 px; two older messages of one and fourteen lines are prepended. The prepend's absolute anchor write
// waits behind the flush that renders them, whose measurements correct it: the row read stays only when the writes are
// made in the order asked.
async function prependBehindFlush(view, key, place, track) {
  await measureEveryRow(view, key);
  view.scrollTop = 668;
  const reader = (await settled(view, place, "the reader's scroll")).reading;
  track(reader.id);
  const older = history(2, "older-");
  older[1].text = lines(14);
  entries.value = [...older, ...entries.value];
  revision.value += 1;
  await frames(12);
  const during = place();
  const after = await settled(view, place, "the prepend");
  return { expected: reader.top, during, after };
}

// A removal regroups the message after it while the row read spans the view's top 7 px below its own top: the row
// read's first line settles where it was (#6627). Row 7, the row read, loses its name; for bubbles row 22 then gains
// one, row 31 loses one below the row read, row 28, and the cleared row 14 loses one above row 16 while the reader
// scrolls back; "same" also gives row 7 new text of the same height. Each line's top is read beside the page's
// visibilityState.
async function removalRegroups(view, key, mode) {
  await measureEveryRow(view, key);
  const viewTop = () => view.getBoundingClientRect().top;
  const line = (index) => {
    const row = view.querySelector('[data-message-id="row-' + index + '"]');
    const text = row === null ? null : document.createTreeWalker(row, NodeFilter.SHOW_TEXT, { acceptNode: (node) => node.data.includes("History ") ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP }).nextNode();
    if (text === null) return { top: null, visibility: document.visibilityState };
    const range = document.createRange();
    range.selectNodeContents(text);
    return { top: Math.round(range.getClientRects()[0].top - viewTop()), visibility: document.visibilityState };
  };
  const results = [];
  const steps = mode === "bubble" ? [[6, 7], [21, 22], [30, 28], [13, 16, "back"]] : [[6, 7]];
  for (const [gone, read, back] of steps) {
    await positionReader(view, read);
    if (back) {
      // Scrolling back: the removal comes with the scroll event of a move up to the place.
      view.scrollTop += 132;
      await settled(view, () => Math.round(view.scrollTop), "below row " + read);
      const scrolled = new Promise((resolve) => view.addEventListener("scroll", resolve, { once: true }));
      view.scrollTop -= 132;
      await scrolled;
    }
    const expected = line(read);
    entries.value[gone] = { ...entries.value[gone], removed: true };
    removed.splice(0, removed.length, ...[...removed, gone].sort((left, right) => left - right));
    // "same" plays only row 7.
    if (mode === "same")
      entries.value[read] = { ...entries.value[read], contentSequence: 1, text: "History 7 again", content: ${JSON.stringify(parseMessageMarkup("History 7 again"))} };
    revision.value += 1;
    await nextTick();
    const after = await settled(view, () => line(read), "the removal");
    results.push({ row: read, expected, after });
  }
  return results;
}

async function runSettled(view, key, position, plan) {
  const { mounted, appended, setup } = plan;
  async function check(phase, group, at, { offset = 0, overflow = true, thumb = "hidden" } = {}) {
    // The thumb shows for 700 ms at the least and hides again, which on a slow machine is before the view has settled
    // (#7698): so it is looked at in every frame since the move, just before this.
    const moved = performance.now();
    const seen = { thumbShown: false, hidEarly: false };
    const state = await settled(view, () => {
      if (position().thumb === "visible") seen.thumbShown = true;
      else if (seen.thumbShown && performance.now() - moved < 700) seen.hidEarly = true;
      const listSizes = new Set();
      const heights = [];
      let firstTop = null;
      const viewTop = view.getBoundingClientRect().top;
      for (const row of view.querySelectorAll(".transcript-entry")) {
        listSizes.add(Number(row.getAttribute("aria-setsize")));
        const index = Number(row.getAttribute("aria-posinset")) - 1;
        const entry = entries.value[index];
        if (index < offset || !entry || entry.id !== row.dataset.messageId) continue;
        const box = row.getBoundingClientRect();
        heights.push(box.height);
        if (index === offset) firstTop = box.top - viewTop;
      }
      return {
        ...position(),
        viewport: view.clientHeight,
        count: entries.value.length - offset,
        listSizes: [...listSizes],
        mountedFirst: entries.value[0]?.id ?? null,
        first: entries.value[offset]?.id ?? null,
        firstTop,
        heights,
      };
    }, phase);
    const misses = [];
    const description = offset === 0 ? "mounted" : "appended";
    if (state.viewport !== plan.viewport) misses.push("expected a " + plan.viewport + " px viewport");
    if (state.count !== group.count)
      misses.push("expected " + group.count + " " + description + " rows");
    else if (state.listSizes.length !== 1 || state.listSizes[0] !== offset + group.count)
      misses.push("expected the transcript to present " + (offset + group.count) + " logical rows");
    if (state.mountedFirst !== mounted.first || state.first !== group.first)
      misses.push("expected to keep " + mounted.first + " and begin the " + description + " group with " + group.first);
    // Each row of a group with a fixed row height renders at that height, so the group is its count times it; a tall
    // message's one row is measured whole.
    let height = null;
    if (group.rowHeight === undefined) height = state.heights.reduce((sum, row) => sum + row, 0);
    else if (state.heights.length > 0 && state.heights.every((row) => Math.abs(row - group.rowHeight) <= 0.5))
      height = state.count * group.rowHeight;
    else misses.push("expected each " + description + " row to be " + group.rowHeight + " px");
    if (height !== null && overflow && !(height > state.viewport))
      misses.push("expected the " + description + " rows to be taller than the viewport");
    if (height !== null && !overflow && !(height <= state.viewport))
      misses.push("expected the " + description + " rows to fit in the viewport");
    if (misses.length) throw new Error(phase + ": " + misses.join("; ") + ": " + JSON.stringify(state));

    const thumbAs = { visible: seen.thumbShown && !seen.hidEarly, hidden: !seen.thumbShown && state.thumb === "hidden" };
    const positions = {
      // The view's own moves show no thumb, the reader's do (owner, 2026-12-16): End from away is the reader's.
      end: [state.end && !state.shown && thumbAs[thumb], "be at the end with Return to latest hidden and the thumb " + thumb],
      away: [!state.end && state.shown && thumbAs.visible, "show Return to latest and the thumb away from the end"],
    };
    const [matches, expected] = positions[at];
    if (!matches) throw new Error(phase + ": expected to " + expected + ": " + JSON.stringify({ ...state, ...seen }));
  }

  if (setup === "mount") {
    await check("mounted outcome", mounted, "end");
    return;
  }
  if (setup === "append") {
    await check("before the burst", mounted, "end", { overflow: false });
    entries.value.push(...history(40, "burst-"));
    revision.value += 1;
    await check("after the burst", appended, "end", { offset: mounted.count });
  } else if (setup === "scroll") {
    await check("before scrolling up", mounted, "end");
    view.scrollTop -= 300;
    await check("after scrolling up", mounted, "away");
    // End from rest: the thumb the scroll showed has hidden.
    for (let frame = 0; frame < 120 && position().thumb !== "hidden"; frame += 1) await frames(1);
  } else {
    throw new Error("unknown settled move setup: " + setup);
  }
  key("End");
  await check("End outcome", appended ?? mounted, "end", {
    offset: appended ? mounted.count : 0,
    thumb: setup === "scroll" ? "visible" : "hidden",
  });
}

// Every row measured: from the top to the end half a view at a time, each step held until the height stays for two
// frames, until the history is 41 rows of 20 px and the messages after them, then End, so that no estimate is
// corrected under a later move.
async function measureAll(view, key, still) {
  const drawn = async () => {
    for (let frame = 0, height = null, same = 0; frame < 30 && same < 2; frame += 1) {
      same = view.scrollHeight === height ? same + 1 : 0;
      height = view.scrollHeight;
      await frames(1);
    }
  };
  const added = () =>
    [...view.querySelectorAll(".transcript-entry:not([data-message-id^='row-'])")].reduce((sum, entry) => sum + entry.getBoundingClientRect().height, 0);
  const measured = () => view.scrollHeight - view.clientHeight - added() <= 41 * 20 + 2;
  for (let round = 0; round < 6 && !measured(); round += 1) {
    view.scrollTop = 0;
    await drawn();
    for (let step = 0; step < 200 && view.scrollHeight - view.clientHeight - view.scrollTop > 2; step += 1) {
      view.scrollTop += view.clientHeight / 2;
      await drawn();
    }
    key("End");
    await still("End");
  }
  key("End");
  await still("End");
  if (!measured())
    throw new Error("measureAll: the history is " + view.scrollHeight + " px high, not 41 rows of 20 px under the view and " + added() + " px after them");
}

const hitAtCentre = ${String(hitAtCentre)};
window.fixture = {
  ready: true,
  rules,
  /**
   * The mount move (#3399): within one deadline, set before anything it awaits, the mount's append ends and then, on
   * three frames in a row, the view is at its end with the appended message hit at its centre (hitAtCentre, no paint)
   * and inside it. A wait or a frame's read that ends at or after the deadline fails with what was missing.
   */
  async mount() {
    const bound = 5_000;
    const deadline = performance.now() + bound;
    const within = (promise, missing) => new Promise((resolve, reject) => {
      const fail = () => reject(new Error(missing + " within " + bound + " ms"));
      const timer = setTimeout(fail, Math.max(0, deadline - performance.now()));
      promise.then((value) => {
        clearTimeout(timer);
        if (performance.now() >= deadline) fail();
        else resolve(value);
      }, reject);
    });
    if (mountAppended === null) throw new Error("the page was opened without ?mount");
    await within(mountAppended, "the mount's append did not end");
    const view = document.querySelector(".transcript-scroll");
    const state = () => {
      const row = [...view.querySelectorAll(".transcript-entry")].find((entry) => entry.textContent.includes(MOUNT_MESSAGE));
      const box = row?.getBoundingClientRect();
      const frame = view.getBoundingClientRect();
      return {
        end: view.scrollHeight - view.clientHeight - view.scrollTop <= 2,
        drawn: row !== undefined,
        hitAtCentre: hitAtCentre(row, view),
        inside: !!box && box.left >= frame.left - 1 && box.right <= frame.right + 1 && box.top >= frame.top - 1 && box.bottom <= frame.bottom + 1,
      };
    };
    let last = null;
    for (let held = 0, seen = 0; held < 3; seen += 1) {
      const missing = seen === 0 ? "no frame came after the append" : "the view held its end with the message drawn, hit at its centre and inside it on " + held + " of 3 frames (" + seen + " frames came; last " + JSON.stringify(last) + ")";
      await within(frames(1), missing);
      last = state();
      if (performance.now() >= deadline) throw new Error("frame " + (seen + 1) + "'s read ended at or after the deadline of " + bound + " ms, " + held + " of 3 frames held before it (" + JSON.stringify(last) + ")");
      held = last.end && last.drawn && last.hitAtCentre && last.inside ? held + 1 : 0;
    }
    return last;
  },
  settle(phase) {
    const view = document.querySelector(".transcript-scroll");
    return settled(view, () => ({
      distance: Math.round(view.scrollHeight - view.clientHeight - view.scrollTop),
      viewport: view.clientHeight,
      rows: view.querySelector(".transcript-entry")?.getAttribute("aria-setsize") ?? null,
      firstTop: Math.round((view.querySelector(".transcript-entry")?.getBoundingClientRect().top ?? 0) - view.getBoundingClientRect().top),
    }), phase);
  },
  // Every row drawn once, so measured, and the view back at the end.
  async measureRows() {
    const view = document.querySelector(".transcript-scroll");
    await measureEveryRow(view, (name) => view.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true })));
  },
  // The reader scrolled back with row 2 7 px above the view's top; row 1 is removed. Each frame from the removal on,
  // the top of row 2's line, whether the history glides and the page's visibilityState, then the settled line (#6628).
  async removalDrawn() {
    const view = document.querySelector(".transcript-scroll");
    const key = (name) => view.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true }));
    const history = document.querySelector(".transcript-history");
    const [read, text, gone] = ["row-2", "History 2", 1];
    const line = () => {
      const row = view.querySelector('[data-message-id="' + read + '"]');
      const node = row === null ? null : document.createTreeWalker(row, NodeFilter.SHOW_TEXT, { acceptNode: (candidate) => candidate.data.includes(text) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP }).nextNode();
      if (node === null) return null;
      const range = document.createRange();
      const start = node.data.indexOf(text);
      range.setStart(node, start);
      range.setEnd(node, start + text.length);
      return Math.round(range.getClientRects()[0].top - view.getBoundingClientRect().top);
    };
    const sample = () => ({ line: line(), glides: history.getAnimations().length > 0, visibility: document.visibilityState });
    await measureEveryRow(view, key);
    await positionReader(view, 2);
    const before = await settled(view, sample, "the reader's scroll");
    const trace = [];
    entries.value[gone] = { ...entries.value[gone], removed: true };
    removed.splice(0, removed.length, ...[...removed, gone].sort((left, right) => left - right));
    revision.value += 1;
    for (let frame = 0; frame < 30; frame += 1) {
      await frames(1);
      trace.push(sample());
    }
    return { before, trace, after: await settled(view, sample, "the removal"), errors: [...errors] };
  },
  // The reader scrolled back 124 px; an update changes a message in place; within its live time the reader comes back
  // to the end by hand and the composer's clearance grows by 70 px. Each frame after the clearance, whether the history
  // glides, then the settled distance to the end, beside the page's visibilityState (#6628).
  async manualReturn() {
    const view = document.querySelector(".transcript-scroll");
    const key = (name) => view.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true }));
    const history = document.querySelector(".transcript-history");
    const sample = () => ({ distance: Math.round(view.scrollHeight - view.clientHeight - view.scrollTop), glides: history.getAnimations().length > 0, visibility: document.visibilityState });
    await measureEveryRow(view, key);
    view.scrollTop -= 124;
    const scrolled = await settled(view, sample, "the reader's scroll");
    const last = entries.value.length - 1;
    entries.value[last] = { ...entries.value[last] };
    revision.value += 1;
    const updated = performance.now();
    await nextTick();
    const back = new Promise((resolve) => view.addEventListener("scroll", resolve, { once: true }));
    view.scrollTop = view.scrollHeight - view.clientHeight;
    await back;
    const returned = sample();
    inset.value = 70;
    const within = performance.now() - updated;
    const trace = [];
    for (let frame = 0; frame < 20; frame += 1) {
      await frames(1);
      trace.push(sample());
      if (trace.at(-1).glides) break;
    }
    return { scrolled, returned, within, trace, after: await settled(view, sample, "the clearance"), errors: [...errors] };
  },
  // Appends 41 rows at the first scroll event below the view's offset now: a burst arriving at that scroll report.
  burstAtScroll() {
    const view = document.querySelector(".transcript-scroll");
    const from = view.scrollTop;
    const listen = () => {
      if (view.scrollTop >= from) return;
      view.removeEventListener("scroll", listen);
      entries.value.push(...history(41, "burst-"));
      revision.value += 1;
    };
    view.addEventListener("scroll", listen);
  },
  // A key's move that something else meets (#3564), on 41 measured rows of 20 px: the move starts at the end, or a
  // page above it when down; during applies the event at the move's first scroll event, else once the move settled
  // (a wheel turn comes from Node when this returns). A stall, four Page Ups into rows not yet measured, puts the view
  // at once where the move goes, as a browser that drew no frame of it does, so that the rows there are drawn only
  // after the view reached them. The result is where the view settles.
  async interference(event, during, down) {
    const view = document.querySelector(".transcript-scroll");
    const key = (name) => view.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true }));
    const still = (phase) => settled(view, () => view.scrollTop, phase);
    if (event === "changes") await append("A message that grows.", "grows");
    if (event !== "stall") await measureAll(view, key, still);
    // The opened view at rest at its end, the transcript's own move there done, before the stall's keys (#5612).
    else {
      const distance = await settled(view, () => Math.round(view.scrollHeight - view.clientHeight - view.scrollTop), "the opened view");
      if (distance > 2) throw new Error("the opened view came to rest " + distance + " px from its end");
    }
    const scrollTo = view.scrollTo;
    window.fixture.writes = [];
    view.scrollTo = function (...args) {
      window.fixture.writes.push([Math.round(view.scrollTop), JSON.stringify(args[0])]);
      return scrollTo.apply(this, args);
    };
    if (down) {
      key("PageUp");
      await still("Page Up");
    }
    const top = () => {
      const box = view.getBoundingClientRect();
      return [...view.querySelectorAll(".transcript-entry")].find((row) => row.getBoundingClientRect().bottom > box.top + 1);
    };
    const origin = Number(top()?.dataset.messageId?.slice("row-".length));
    const press = () => {
      for (let count = event === "stall" ? 4 : 1; count > 0; count -= 1) key(down ? "PageDown" : "PageUp");
    };
    const apply = {
      arrives: () => append("A message during the move."),
      changes: () => {
        const index = entries.value.findIndex((entry) => entry.id === "grows");
        entries.value[index] = { ...entries.value[index], text: Array.from({ length: 12 }, (_, line) => "Grown line " + line).join("\n") };
        revision.value += 1;
      },
      goes: () => {
        removed.push(2);
        revision.value += 1;
      },
      inserted: () => {
        entries.value = [{ id: "older", kind: "message", speakerId: "guide", text: "An older message" }, ...entries.value];
        revision.value += 1;
      },
      originGoes: () => {
        removed.push(origin);
        revision.value += 1;
      },
      composerGrows: () => (inset.value += 96),
      windowGrows: () => (height.value += 64),
      windowShrinks: () => (height.value -= 64),
      home: () => key("Home"),
      end: () => key("End"),
      wheel: () => {},
      stall: () => {
        const asked = window.fixture.writes.findLast(([, write]) => write.includes('"smooth"'));
        if (asked !== undefined) scrollTo.call(view, { top: JSON.parse(asked[1]).top, behavior: "instant" });
      },
    }[event];
    if (during)
      return new Promise((resolve) => {
        const first = () => {
          view.removeEventListener("scroll", first);
          apply();
          resolve();
        };
        view.addEventListener("scroll", first);
        press();
      });
    else {
      press();
      await still("the key's move");
      await apply();
    }
  },
  async interferenceResult() {
    const view = document.querySelector(".transcript-scroll");
    const sample = () => {
      const box = view.getBoundingClientRect();
      const row = [...view.querySelectorAll(".transcript-entry")].find((entry) => entry.getBoundingClientRect().bottom > box.top + 1);
      return {
        row: row?.dataset.messageId ?? null,
        top: Math.round((row?.getBoundingClientRect().top ?? 0) - box.top),
        end: view.scrollHeight - view.clientHeight - view.scrollTop <= 2,
        shown: document.querySelector(".return-to-latest") !== null,
      };
    };
    const state = await settled(view, sample, "after the event");
    state.writes = window.fixture.writes.slice(0, 12);
    await append("A message after the event.", "probe");
    const after = await settled(view, sample, "after a message");
    return { ...state, follows: after.end };
  },
  // A reachable destination: six Page Ups from the end pass the top, and a Page Down during that move goes one page
  // from the top. A committed end: a Page Down past the end, whose last row grows by 200 px at its first scroll
  // event, goes down though the end moves, and the next Page Up goes back up.
  async keyLimits() {
    const view = document.querySelector(".transcript-scroll");
    const key = (name) => view.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true }));
    const still = (phase) => settled(view, () => Math.round(view.scrollTop), phase);
    await measureAll(view, key, still);
    for (let press = 0; press < 6; press += 1) key("PageUp");
    let reversed = false;
    view.addEventListener("scroll", () => {
      if (!reversed) key("PageDown");
      reversed = true;
    }, { once: true });
    const clamped = await still("the reversal");
    key("Home");
    await still("Home");
    // From the first message, a view below the leading space, one Page Down leaves less than a page to the end.
    key("PageDown");
    const from = await still("a Page Down");
    const oldEnd = Math.round(view.scrollHeight - view.clientHeight);
    const grow = document.createElement("style");
    grow.textContent = '.transcript-entry[data-message-id="row-40"] { height: 220px !important }';
    view.addEventListener("scroll", () => document.head.append(grow), { once: true });
    key("PageDown");
    const grown = await still("the Page Down past the end");
    const end = Math.round(view.scrollHeight - view.clientHeight);
    key("PageUp");
    const back = await still("the Page Up after it");
    return { clamped, step: Math.round(view.clientHeight * 0.875), from, grown, back, oldEnd, end };
  },
  // The view at its end with every row drawn, from which keysPressed starts.
  async keysFromEnd() {
    const view = document.querySelector(".transcript-scroll");
    const key = (name) => view.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true }));
    await measureAll(view, key, (phase) => settled(view, () => Math.round(view.scrollTop), phase));
  },
  // Keys pressed in one task, with a message in it too where one arrives: the view's offset before them, in each frame
  // after until it rests, and at rest.
  async keysPressed(names, arrives) {
    const view = document.querySelector(".transcript-scroll");
    const before = Math.round(view.scrollTop);
    for (const name of names) view.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true }));
    if (arrives) append("A message with the keys.");
    const places = [];
    const after = await settled(view, () => {
      places.push(Math.round(view.scrollTop));
      return places.at(-1);
    }, "after the keys");
    return { before, places, after };
  },
  // A select-all, then the view moved page by page through the whole conversation to its top (#6920): the rows mounted.
  async selectionBound() {
    const view = document.querySelector(".transcript-scroll");
    const still = (phase) => settled(view, () => Math.round(view.scrollTop), phase);
    const mounted = () => view.querySelectorAll(".transcript-entry").length;
    await still("the end");
    const before = mounted();
    getSelection().selectAllChildren(document.body);
    while (view.scrollTop > 0) {
      view.scrollTop -= view.clientHeight;
      await still("a page back");
    }
    return { before, after: mounted(), selected: getSelection().toString().length > 0 };
  },
  // An answer and its reply that fit, their rows mounted while the conversation takes the view to be scrolling (#6591).
  // On the Pixel the scroll event of the browser's clamp, as the composer empties after Send, reaches the conversation
  // before its own write, and the update arrives within the 150 ms after it. That event is dispatched here in that
  // order, after the render and before the transcript's write. Then the room shrinks, as when the keyboard rises.
  async estimatedFit() {
    const view = document.querySelector(".transcript-scroll");
    const read = () => ({ distance: Math.round(view.scrollHeight - view.clientHeight - view.scrollTop), shown: document.querySelector(".return-to-latest") !== null, visibility: document.visibilityState });
    inset.value = 60;
    await frames(12);
    await showAnswer();
    inset.value = 20;
    await nextTick();
    const clamped = view.scrollTop;
    view.dispatchEvent(new Event("scroll"));
    await frames(3);
    const scrolling = reports.size > 0;
    await settle();
    await frames(30);
    const settled = read();
    height.value -= 40;
    await frames(30);
    return { clamped, scrolling, settled, risen: read() };
  },
  // An answer and its reply that fit, then the keyboard's rise in the Pixel's order (#6591):
  // the composer's clearance shrinks with the view, and its watch reaches the transcript before the view's resize report.
  async clearanceFirst() {
    const view = document.querySelector(".transcript-scroll");
    const read = () => ({ distance: Math.round(view.scrollHeight - view.clientHeight - view.scrollTop), shown: document.querySelector(".return-to-latest") !== null, visibility: document.visibilityState });
    inset.value = 77;
    await frames(12);
    await showAnswer();
    entries.value.push({ ...ANSWER, id: "answer-entry" });
    pending.value = null;
    await append(lines(6));
    await frames(30);
    const settled = read();
    height.value -= 180;
    inset.value = 65;
    await frames(30);
    return { settled, risen: read() };
  },
  // The player's one input (#6920), from Node, on the conversation at its end or 80 px above it (from), met at its first
  // event or its first scroll event (at) by an update (change): "append" adds four messages, "cut" takes the composer's
  // 160 px clearance away, "grow" makes the message two above the view's top 200 px high.
  async readerWheel(change, at, from) {
    const view = document.querySelector(".transcript-scroll");
    if (change === "cut") inset.value = 160;
    await frames(12);
    if (from === "above") view.scrollTop -= 80;
    await settled(view, () => Math.round(view.scrollTop), "the start");
    window.readerMet = change === "none";
    const box = view.getBoundingClientRect();
    const rows = [...view.querySelectorAll(".transcript-entry")];
    const crossed = rows[rows.findIndex((entry) => entry.getBoundingClientRect().bottom > box.top + 1) - 2];
    const apply = () => {
      window.readerMet = true;
      if (change === "cut") inset.value = 0;
      else if (change === "grow") {
        crossed.style.setProperty("height", "200px", "important");
        entries.value.find((entry) => entry.id === crossed.dataset.messageId).text = "A longer message. ".repeat(20);
        revision.value += 1;
      } else {
        entries.value.push(...history(4, "met-"));
        revision.value += 1;
      }
    };
    if (change !== "none") view.addEventListener(at, apply, { once: true, capture: true });
  },
  // The view at rest after the input, then after one more message: the row at its top, and whether it is at the end;
  // and whether the update ran.
  async readerWheelResult() {
    const view = document.querySelector(".transcript-scroll");
    const sample = () => {
      const box = view.getBoundingClientRect();
      const row = [...view.querySelectorAll(".transcript-entry")].find((entry) => entry.getBoundingClientRect().bottom > box.top + 1);
      return { row: row?.dataset.messageId ?? null, top: Math.round((row?.getBoundingClientRect().top ?? 0) - box.top), end: view.scrollHeight - view.clientHeight - view.scrollTop <= 2 };
    };
    const rest = await settled(view, sample, "after the wheel");
    await append("A message after the wheel.", "probe");
    return { met: window.readerMet, rest, after: await settled(view, sample, "after a message") };
  },
  // Page Up from the end with the composer's 112 px clearance (#6920, round 1's guard), the message eight above the
  // view's top made six lines longer 70 ms after the key ("during") or once the move rests ("after").
  async readerKeyLanding(at) {
    const view = document.querySelector(".transcript-scroll");
    inset.value = 112;
    await frames(12);
    await settled(view, () => Math.round(view.scrollTop), "the start");
    const box = view.getBoundingClientRect();
    const top = [...view.querySelectorAll(".transcript-entry")].find((entry) => entry.getBoundingClientRect().bottom > box.top + 1);
    const entry = entries.value[entries.value.findIndex((row) => row.id === top.dataset.messageId) - 8];
    window.readerMet = false;
    window.readerGrow = () => {
      window.readerMet = true;
      entry.text = "The route you can take across the river is still open, past the old railway station. ".repeat(6);
      revision.value += 1;
    };
    if (at === "during") document.addEventListener("keydown", () => setTimeout(window.readerGrow, 70), { once: true, capture: true });
  },
  // The view at rest after the Page Up, its message grown, then after one more message; and whether the growth ran.
  async readerKeyLandingResult(at) {
    const view = document.querySelector(".transcript-scroll");
    const sample = () => {
      const box = view.getBoundingClientRect();
      const row = [...view.querySelectorAll(".transcript-entry")].find((entry) => entry.getBoundingClientRect().bottom > box.top + 1);
      return { row: row?.dataset.messageId ?? null, top: Math.round((row?.getBoundingClientRect().top ?? 0) - box.top), end: view.scrollHeight - view.clientHeight - view.scrollTop <= 2 };
    };
    if (at === "after") {
      await settled(view, sample, "after Page Up");
      window.readerGrow();
    }
    const rest = await settled(view, sample, "after the growth");
    await append("A message after the move.", "probe");
    return { met: window.readerMet, rest, after: await settled(view, sample, "after a message") };
  },
  // A press on the conversation, as on an answer's choice, and a reply in the same task: the distance to the end in the
  // first frame drawn after them, as a press holds no placement (#6920).
  async pressThenReply() {
    const view = document.querySelector(".transcript-scroll");
    await settled(view, () => Math.round(view.scrollTop), "the start");
    view.querySelector(".transcript-entry:last-child").dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    entries.value.push(...history(4, "reply-"));
    revision.value += 1;
    // The first frame's callbacks run before its layout report; the second's after it.
    await frames(2);
    return Math.round(view.scrollHeight - view.clientHeight - view.scrollTop);
  },
  // A turn of the wheel whose scroll, in whole pixels, shows four frames after its event, as on a busy machine, four
  // messages arriving at the event (#7698): back from the end, or past it from 80 px before it; a second one comes five
  // frames after a turn that moved nothing. How far the view then rests from where the turn back alone leads, or from
  // the end.
  async lateWheel(deltaY, second) {
    const view = document.querySelector(".transcript-scroll");
    const top = () => Math.round(view.scrollTop);
    const end = () => Math.round(view.scrollHeight - view.clientHeight);
    await settled(view, top, "the end");
    if (deltaY > 0) view.scrollTop -= 80;
    const from = await settled(view, top, "the start");
    if (Math.abs(end() - from - (deltaY > 0 ? 80 : 0)) > 1) throw new Error("a late wheel from " + from + " of " + end());
    const turn = () => view.querySelector(".transcript-entry:last-child").dispatchEvent(new WheelEvent("wheel", { deltaY, bubbles: true }));
    if (second) {
      turn();
      await frames(5);
    }
    turn();
    entries.value.push(...history(4, "late-"));
    revision.value += 1;
    await frames(4);
    const turned = Math.round(deltaY);
    view.scrollTop += turned;
    const rest = await settled(view, top, "after the late notch");
    return Math.abs(rest - (deltaY < 0 ? from + turned : end()));
  },
  // Wheel events that do not move the conversation, one each frame, the first met by four messages: the distance to the
  // end at the last, as more of them extend no wait (#6920).
  async brushes(deltaY, count) {
    const view = document.querySelector(".transcript-scroll");
    await settled(view, () => Math.round(view.scrollTop), "the start");
    const row = view.querySelector(".transcript-entry:last-child");
    for (let frame = 0; frame < count; frame += 1) {
      await frames(1);
      row.dispatchEvent(new WheelEvent("wheel", { deltaY, bubbles: true }));
      if (frame === 0) {
        entries.value.push(...history(4, "brushed-"));
        revision.value += 1;
      }
    }
    return Math.round(view.scrollHeight - view.clientHeight - view.scrollTop);
  },
  // A reader who scrolls 40 px up from the end in slow steps, so out of the latest region, though a message comes in
  // under way (#8120); a row below then grows by 40 px: the row read stays where it was (#6591).
  async awayNearEndGrows() {
    const view = document.querySelector(".transcript-scroll");
    const read = () => ({ row: Math.round(view.querySelector('[data-message-id="row-35"]').getBoundingClientRect().top - view.getBoundingClientRect().top), distance: Math.round(view.scrollHeight - view.clientHeight - view.scrollTop), visibility: document.visibilityState });
    const rest = holdRests();
    await frames(3);
    for (let step = 0; step < 5; step += 1) {
      view.scrollTop -= 8;
      await frames(2);
      if (step === 1) await append("A message under way.");
      await frames(2);
    }
    rest();
    await frames(30);
    const away = read();
    const grow = document.createElement("style");
    grow.textContent = '.transcript-entry[data-message-id="row-40"] { height: 60px !important }';
    document.head.append(grow);
    await frames(30);
    return { away, grown: read() };
  },
  // A follower who scrolls 16 px up, within the latest region, as a message comes in, and rests; the end is back in
  // the next frame, where the scroll goes on, 16 px up, and rests: with nothing new, it stays there (#8120, #9325).
  async restsNearEnd() {
    const view = document.querySelector(".transcript-scroll");
    const distance = () => Math.round(view.scrollHeight - view.clientHeight - view.scrollTop);
    const rest = holdRests();
    await frames(3);
    view.scrollTop -= 16;
    await frames(2);
    await append("A message under way.");
    await frames(2);
    const out = [distance()];
    rest();
    await frames(1);
    out.push(distance());
    view.scrollTop -= 16;
    await frames(4);
    rest();
    await frames(30);
    return [...out, distance()];
  },
  // A finger resting on the conversation, which never moves it, while an update that fits arrives: released, then
  // cancelled; then one too tall for the view (#6591, the final review). The touch's end settles the follow.
  async stationaryTouch() {
    const view = document.querySelector(".transcript-scroll");
    const read = () => ({ distance: Math.round(view.scrollHeight - view.clientHeight - view.scrollTop), shown: document.querySelector(".return-to-latest") !== null, visibility: document.visibilityState });
    const touch = async (end, text) => {
      view.dispatchEvent(new Event("touchstart", { bubbles: true }));
      await append(text);
      await frames(20);
      const during = read();
      view.dispatchEvent(new Event(end, { bubbles: true }));
      await frames(30);
      return { during, after: read() };
    };
    await frames(3);
    const released = await touch("touchend", "A message while a finger rests.");
    const cancelled = await touch("touchcancel", "Another message while a finger rests.");
    const tall = await touch("touchend", TALL);
    const row = view.querySelector('[data-message-id="added-2"]');
    return { released, cancelled, tall: { ...tall, first: Math.round(row.getBoundingClientRect().top - view.getBoundingClientRect().top) } };
  },
  async run(move, plan) {
    const view = document.querySelector(".transcript-scroll");
    const key = (name) => view.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true }));
    const rows = () => [...view.querySelectorAll(".transcript-entry")].map((row) => ({ id: row.dataset.messageId, top: Math.round(row.getBoundingClientRect().top - view.getBoundingClientRect().top) }));
    // The tracked row's top: the row the reader reads.
    let tracked = null;
    const position = () => ({
      top: view.scrollTop,
      // The first message's top below the view's top, or null where it is not drawn: 0 at Home.
      firstRowTop: atFirst(view),
      end: view.scrollHeight - view.clientHeight - view.scrollTop <= 2,
      shown: document.querySelector(".return-to-latest") !== null,
      thumb: document.querySelector('[data-slot="scroll-area-scrollbar"]')?.dataset.state ?? null,
    });
    const place = () => ({
      ...position(),
      reading: rows().find((row) => row.top >= -2) ?? null,
      tracked: rows().find((row) => row.id === tracked)?.top ?? null,
    });
    await frames(3);
    if (plan) return runSettled(view, key, position, plan);
    if (move === "homeAfterScroll" || move === "homeHeldReport")
      return homeAfterScroll(view, key, place, move === "homeHeldReport");
    if (move === "removals") return removals(view, key, position);
    if (move === "growthAbove") return growthAbove(view, key, place, (id) => (tracked = id));
    if (move === "prependBehindFlush") return prependBehindFlush(view, key, place, (id) => (tracked = id));
    if (move.startsWith("removalRegroups")) return removalRegroups(view, key, regroup);
    if (move === "followGrowth" || move === "followGrowthReduce") return follow(view, key, place, (id) => (tracked = id), 5);
    // Reading the top, for a move away from it.
    if (move === "end" || move === "returnToLatest" || move === "resize") {
      key("Home");
      for (let frame = 0; frame < 60 && !(homed(view) && document.querySelector(".return-to-latest")); frame += 1)
        await frames(1);
    }
    if (move.startsWith("reader")) await measureEveryRow(view, key);
    if (move === "atEnd" || move === "glide") await frames(15);
    const before = place();
    const events = scrollEvents(view);
    // From a move's own scroll on, the browser's scroll events wait; the message arrives right after that scroll.
    const scrollTo = view.scrollTo;
    let arrived = null;
    const afterMove = ["home", "end", "returnToLatest", "resize"].includes(move);
    view.scrollTo = function (...args) {
      scrollTo.apply(this, args);
      if (!afterMove || events.holding) return;
      events.start();
      queueMicrotask(() => (arrived = append("A message after the move.")));
    };
    let expected = 0;
    let animations = null;
    if (move === "home") key("Home");
    else if (move === "end") key("End");
    else if (move === "returnToLatest") {
      const button = document.querySelector(".return-to-latest");
      if (button === null) throw new Error("Home offered no Return to latest");
      button.click();
    } else if (move === "resize") height.value = 700;
    else if (move === "atEnd" || move === "glide") {
      arrived = append("A message at the end.");
      await arrived;
      // The conversation places the view, and starts its glide, in the frame's layout report.
      await frames(1);
      animations = document.querySelector(".transcript-history").getAnimations().length;
    } else if (move.startsWith("reader")) {
      // Near the top, the conversation sees the reader's offset before the prepend. The others scroll up 500 px, and
      // that scroll's event waits.
      if (move === "readerPrependNearTop") {
        key("Home");
        const near = () => homed(view) && rows().some((row) => row.id === "row-2");
        for (let frame = 0; frame < 60 && !near(); frame += 1) await frames(1);
        if (!near()) throw new Error(move + ": Home did not reach the first message with row-2 rendered");
        let reported = false;
        view.addEventListener("scroll", () => (reported = true), { once: true });
        view.scrollTop += rows().find((row) => row.id === "row-2").top + 7;
        for (let frame = 0; frame < 60 && !reported; frame += 1) await frames(1);
        if (!reported) throw new Error(move + ": the reader's scroll was not reported");
      }
      events.start();
      if (move !== "readerPrependNearTop") view.scrollTop -= 500;
      const reader = place().reading;
      tracked = reader.id;
      expected = reader.top;
      if (move === "readerAppend") arrived = append("A message after the reader's scroll.");
      else {
        if (move === "readerResize") height.value = 700;
        else if (move === "readerInset") inset.value = 180;
        else if (move === "readerPrepend" || move === "readerPrependNearTop") {
          entries.value = Array.from({ length: 3 }, (_, index) => ({ id: "older-" + index, kind: "message", speakerId: "guide", text: "Older history " + index })).concat(entries.value);
          revision.value += 1;
        }
        arrived = nextTick().then(() => nextTick());
      }
    }
    await frames(4);
    if (arrived === null) throw new Error(move + ": the move did not scroll");
    await arrived;
    await frames(8);
    const during = place();
    view.scrollTo = scrollTo;
    const held = events.release();
    await frames(8);
    return { before, expected, animations, during, after: place(), held };
  },
};
`;
