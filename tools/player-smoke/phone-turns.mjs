// Turns of a real Playroom session timed on the test phone (#5473; earlier #1800 to #1803): every input and every turn
// the clock or a media end starts, from the release to the effect drawn, split into stages, with the frames missed
// after. The figures and their definitions, the "drawn" time among them, are `phone-turns-measures.mjs`'s.
//
// Its figures are taken with DevTools attached (CDP) and with synthetic touches, which skip Android's input path, and
// attaching slows Chrome: on the Pixel 4a the page's own figure for the same turns, real touches by adb, rose with the
// tool attached by 50 to 70 ms on `main` and by 12 to 29 ms on a light build (111473 on #5473). `page-timed/side-by-side.mjs`
// gives both figures for the same kinds of turn; `--page-timing` has the page time itself in this tool's pass too.
//
//   node tools/player-smoke/phone-turns.mjs package DIR [ROUNDS]
//     writes the fixture packages `turns` and `turns-long` (the same after 1000 earlier messages) into DIR: ROUNDS
//     rounds (4 by default) of a choice, a typed word, a number, a Continue to the next photo, a tone played to its end,
//     a wait, three messages each after its reading time, a blocking timer, a popup, a form, a plain button ("Next")
//     and a heavy step (a loop of 20 000 rounds), odd rounds with audio playing and every third with a background timer
//     running; a permanent button. Photos of 1067×1600 from ImageMagick (`magick`) with fixed seeds, tones written here.
//   flock -o ~/opt/phone-bench/phone.lock node tools/player-smoke/phone-run.mjs OUT -- \
//     node tools/player-smoke/phone-turns.mjs MODE DIR PACKAGE [options]
//     runs from a built checkout (the working directory) with DIR holding PACKAGE, and writes into OUT (`PHONE_OUT`,
//     or `SX_OUT` with `--dry`) `turns.json` (each page's record and the driver's inputs) and `phone-turns.log` (the
//     summary tables, and the turns counted by their `visibility`). MODE is one of:
//     play     answers whatever the session asks until it ends or `--minutes` (5) pass: a popup's button, a form's
//              submit, a photo request's skip, a link, a typed answer ("seven", or a number from 1 up to 3 that moves
//              on when the same question comes back, sent with the keyboard up), else
//              the foreground's buttons in turn; `--press-permanent` also presses a permanent button once in each wait;
//              `--keyboard down|up|alternate` (down) says whether a tap after a typed answer closes the keyboard first;
//     open     `--times` (5) cold opens to the first message (site data cleared), each followed by a reload that
//              continues the kept session;
//     reader   with a long conversation: six swipes through it, the composer focused (the keyboard opens) and a word
//              typed key by key.
//     `--trace` traces the whole run in segments (Chrome's timeline with JS stacks of forced style and layout, and the
//     V8 sampling profiler) into OUT/trace-NNN.json, a new one at each drain and before each navigation, each with a
//     User Timing mark `sync` that the document's notes also hold; a traced run's times carry the trace's cost. `--dry`
//     plays in the queue's headless Chromium with touch
//     emulated, no keyboard and no adb, to check a change before a phone run; its times are not the phone's.
//     `--page-timing` has the server add the page-timed script (`page-timed/serve.mjs`) and writes what the page posts
//     to OUT/page-timing.jsonl.
//   node tools/player-smoke/phone-turns.mjs split OUT ASSETS
//     for a traced run in OUT, where each kind's turns spend each stage (`phone-turns-measures.mjs`): the main
//     thread's parts (`threadSplit`), the engine Worker's in the engine stage, and the sampling profiler's script time
//     by function, self and inclusive for the Playroom's and the engine's own functions, through the source maps of
//     ASSETS (the measured build's `dist/player-app/assets`); forced style and layout by the script frame that forced
//     it. Means over the kind's turns, in ms; a turn the trace does not cover whole is left out.
//
// Before a tap with Android's keyboard up (`keyboardShown`) that `--keyboard` wants down, the focused element is blurred
// as a player closes it, up to three tries.
import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { SourceMap } from "node:module";
import { basename, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  cell,
  drawnAt,
  figuresOf,
  missedFrames,
  summary,
  threadSplit,
  turnsOf,
} from "./phone-turns-measures.mjs";

const PHOTOS = ["photo-a", "photo-b", "photo-c"];
const USAGE =
  "usage: node tools/player-smoke/phone-turns.mjs package DIR [ROUNDS]\n" +
  "       node tools/player-smoke/phone-turns.mjs play|open|reader DIR PACKAGE [--minutes M] [--times N]\n" +
  "         [--keyboard down|up|alternate] [--press-permanent] [--trace] [--dry] [--page-timing]\n" +
  "       node tools/player-smoke/phone-turns.mjs split OUT ASSETS\n";

/** The fixture's script of `rounds` rounds, after `earlier` messages. */
function turnsScript(rounds, earlier = 0) {
  const lines = [
    "// The phone's turns (`tools/player-smoke/phone-turns.mjs`): each kind of turn a round.",
    'speaker guide {\n    title: "Guide"\n}',
    "speaker guide",
    'showPermanentButton "Ping" {\n    say "Pinged.", instant\n}',
    'showImage "images/photo-a.jpg"',
  ];
  if (earlier > 0)
    lines.push(`for line in 1..=${earlier} {\n    say "Earlier message \${line}.", instant\n}`);
  lines.push(`say "${rounds} rounds follow.", instant`);
  for (let r = 1; r <= rounds; r++) {
    const say = (text, instant = true) => `say "Round ${r}: ${text}"${instant ? ", instant" : ""}`;
    if (r % 2 === 1) lines.push('playAudio async repeat "sounds/hum.wav"');
    if (r % 3 === 0)
      lines.push(
        `timer async 40 s {\n    say "Round ${r}: the background timer ended.", instant\n}`,
      );
    lines.push(
      say("pick a side."),
      `let side${r} = askChoice left: "Left", right: "Right"`,
      say("a side was picked. Now type a word."),
      `let word${r} = askText "Type a word"`,
      say("the word arrived. Now a number."),
      `let number${r} = askNumber "Type a number"`,
      say("the number arrived. Continue for the next photo."),
      'showButton "Continue"',
      `showImage "images/${PHOTOS[r % 3]}.jpg"`,
      say("the photo changed. Tone plays a tone to its end."),
      'showButton "Tone"',
      'playAudio "sounds/tone.wav"',
      say("the tone ended. A wait of 2 s follows."),
      "wait 2 s",
      say("the wait is over. Three messages follow, each after its reading time."),
      say("the first of three.", false),
      say("the second of three.", false),
      say("the third of three.", false),
      "timer 2 s",
      say("the timer is over. A popup follows."),
      `showPopup "Round ${r}: a popup."`,
      say("the popup closed. A form follows."),
      `let form${r} = askForm("Round ${r}: a form", fields: { name: "Ada" }, submit: "Send form")`,
      say("the form arrived. Next is a plain button."),
      'showButton "Next"',
      say("the button was pressed. Count runs a heavy step."),
      'showButton "Count"',
      `let total${r} = 0`,
      `for step in 1..=20000 {\n    total${r} += step % 7\n}`,
      say(`counted \${total${r}}.`),
    );
    if (r % 2 === 1) lines.push("stopAudio");
  }
  lines.push('say "The rounds are over.", instant', "exit", "");
  return lines.join("\n");
}

/** A mono 16-bit WAV of a sine tone. */
function tone(seconds, hz, rate = 22050) {
  const samples = Math.round(seconds * rate);
  const data = Buffer.alloc(44 + samples * 2);
  data.write("RIFF", 0);
  data.writeUInt32LE(36 + samples * 2, 4);
  data.write("WAVEfmt ", 8);
  data.writeUInt32LE(16, 16);
  data.writeUInt16LE(1, 20);
  data.writeUInt16LE(1, 22);
  data.writeUInt32LE(rate, 24);
  data.writeUInt32LE(rate * 2, 28);
  data.writeUInt16LE(2, 32);
  data.writeUInt16LE(16, 34);
  data.write("data", 36);
  data.writeUInt32LE(samples * 2, 40);
  for (let i = 0; i < samples; i++)
    data.writeInt16LE(Math.round(Math.sin((2 * Math.PI * hz * i) / rate) * 6000), 44 + i * 2);
  return data;
}

async function writePackages(dir, rounds) {
  for (const [name, earlier] of [
    ["turns", 0],
    ["turns-long", 1000],
  ]) {
    const root = join(dir, name);
    await mkdir(join(root, "images"), { recursive: true });
    await mkdir(join(root, "sounds"), { recursive: true });
    await writeFile(join(root, "main.tease"), turnsScript(rounds, earlier));
    await writeFile(join(root, "sounds", "tone.wav"), tone(1, 440));
    await writeFile(join(root, "sounds", "hum.wav"), tone(2, 220));
    for (const [seed, photo] of PHOTOS.entries())
      execFileSync("magick", [
        "-seed",
        String(seed + 1),
        "-size",
        "1067x1600",
        "plasma:fractal",
        "-quality",
        "80",
        join(root, "images", `${photo}.jpg`),
      ]);
  }
}

// Installed before the Playroom's code, the page's record (version 2): notes in page time (Worker messages, the
// planned time of the wake-up whose task sends a request, cache reads, decodes, media starts, resumes, playing and
// ends, the Stage's `src`, rows with their index, Start shown, room changes), input events, every animation frame and
// the long animation frames. `__drain()` hands them over and starts afresh.
const STEPS = `(() => {
  const now = () => Math.round(performance.now() * 10) / 10;
  const steps = [];
  const note = (window.__note = (kind, detail, extra, flag) => steps.push(extra === undefined ? [now(), kind, detail ?? null] : flag === undefined ? [now(), kind, detail ?? null, extra] : [now(), kind, detail ?? null, extra, flag]));
  note("record", 2);
  note("visibility", document.visibilityState);
  document.addEventListener("visibilitychange", () => note("visibility", document.visibilityState));
  const short = (s) => String(s ?? "").replace(/^.*\\//, "").slice(0, 48);
  const match = Cache.prototype.match;
  Cache.prototype.match = function (request, options) {
    const name = short(typeof request === "string" ? request : request.url);
    note("match", name);
    return match.call(this, request, options).then((response) => (note("matched", response ? name : name + " miss"), response));
  };
  const objectURL = URL.createObjectURL;
  URL.createObjectURL = function (object) { const url = objectURL.call(this, object); note("objectURL", short(url)); return url; };
  const decode = HTMLImageElement.prototype.decode;
  HTMLImageElement.prototype.decode = function () { const name = short(this.src); note("decode", name); return decode.call(this).then(() => note("decoded", name)); };
  const what = (data) => data && typeof data === "object" ? [data.kind, data.op, data.type, data.id].filter((x) => x !== undefined).join(" ") : typeof data;
  const replies = (window.__replies = []);
  // The task of a wake-up: a timeout's callback, and the requests it or its next 50 ms send.
  let wake = null;
  const Base = window.Worker;
  window.Worker = class extends Base {
    constructor(url, options) {
      super(url, options);
      const name = /engine/.test(String(url)) ? "engine" : /stagePhoto/.test(String(url)) ? "photoWorker" : short(url);
      this.addEventListener("message", (event) => {
        note(name + "<", what(event.data));
        if (name !== "engine") return;
        replies.push(event.data);
        if (replies.length > 20) replies.shift();
        // Once a read between turns found where a reply holds the foreground action, each reply's is noted as it changes.
        let action = window.__actionPath ? event.data : undefined;
        for (const key of window.__actionPath ?? []) action = action?.[key];
        if (action === undefined) return;
        const asked = action ? (action.kind === "interaction" ? action.interactionKind : action.kind) : "none";
        if (asked !== window.__asked) note("asked", (window.__asked = asked));
      });
      const post = this.postMessage;
      this.postMessage = (...args) => {
        if (name === "engine" && wake && now() - wake.fired < 50) { note("wake", wake.planned); wake = null; }
        note(name + ">", what(args[0]));
        return post.apply(this, args);
      };
    }
  };
  const timeout = window.setTimeout;
  window.setTimeout = function (handler, delay, ...rest) {
    if (typeof handler !== "function") return timeout.call(this, handler, delay, ...rest);
    const planned = now() + Math.max(0, Number(delay) || 0);
    return timeout.call(this, function (...args) { wake = { planned, fired: now() }; return handler.apply(this, args); }, delay, ...rest);
  };
  const playing = (window.__playing = new Set());
  const heard = new WeakSet();
  const endedAt = new Map();
  const play = HTMLMediaElement.prototype.play;
  HTMLMediaElement.prototype.play = function () {
    const element = this;
    const name = () => short(element.currentSrc || element.src);
    // A start plays a paused element from its beginning, not a repeat's new round just after its end.
    if (element.paused && element.currentTime < 0.05 && !(now() - (endedAt.get(name()) ?? -1e9) < 150)) note("play", name());
    else if (element.paused) note("resume", name());
    if (!heard.has(element)) {
      heard.add(element);
      element.addEventListener("playing", () => (playing.add(element), note("playing", name())));
      element.addEventListener("pause", () => playing.delete(element));
      element.addEventListener("ended", () => (playing.delete(element), endedAt.set(name(), now()), note("ended", name())));
    }
    return play.call(element);
  };
  const input = [];
  for (const type of ["pointerdown", "pointerup", "click", "keydown", "input"])
    document.addEventListener(type, (event) => input.push({ type, at: Math.round(event.timeStamp * 10) / 10,
      target: type === "click" ? String(event.target?.closest?.("button")?.textContent ?? event.target?.tagName ?? "").trim().slice(0, 20) : undefined }), { capture: true });
  visualViewport?.addEventListener("resize", () => note("viewport", Math.round(visualViewport.height)));
  const frames = [];
  const frame = (t) => { frames.push(Math.round(t * 10) / 10); requestAnimationFrame(frame); };
  requestAnimationFrame(frame);
  const ROOM = "[data-runtime-interaction], [data-popup-dialog], [data-session-start], [role=dialog]";
  new MutationObserver((records) => {
    const root = document.documentElement;
    let room = false;
    for (const record of records) {
      const target = record.target.nodeType === 1 ? record.target : record.target.parentElement;
      if (record.type === "attributes" && target === root) note(record.attributeName, root.hasAttribute(record.attributeName));
      else if (record.type === "attributes" && target?.matches?.("img.stage-media")) note("src", short(target.getAttribute("src")));
      else if (record.type === "childList") {
        for (const node of record.addedNodes) {
          if (node.nodeType !== 1) continue;
          for (const row of node.matches?.(".transcript-entry") ? [node] : node.querySelectorAll?.(".transcript-entry") ?? [])
            note("row", row.textContent.trim().slice(0, 40), row.dataset.index === undefined ? null : Number(row.dataset.index), row.querySelector(".choice-marker") !== null);
          const start = node.matches?.("[data-session-start]") ? node : node.querySelector?.("[data-session-start]");
          if (start) note("start-shown", start.textContent.trim().slice(0, 20));
          if (node.matches?.(ROOM) || node.querySelector?.(ROOM)) room = true;
        }
        if (record.removedNodes.length && [...record.removedNodes].some((node) => node.nodeType === 1 && (node.matches?.(ROOM) || node.querySelector?.(ROOM)))) room = true;
      }
      if (!room && target?.closest?.(ROOM)) room = true;
    }
    if (room) note("fg");
  }).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ["src", "disabled", "data-photo-colour"] });
  const loaf = [];
  new PerformanceObserver((list) => {
    for (const e of list.getEntries()) loaf.push({ start: Math.round(e.startTime), duration: Math.round(e.duration), render: Math.round(e.renderStart), style: Math.round(e.styleAndLayoutStart), blocking: Math.round(e.blockingDuration),
      scripts: e.scripts.map((s) => [s.invoker.slice(0, 60), Math.round(s.startTime), Math.round(s.duration), Math.round(s.forcedStyleAndLayoutDuration)]) });
  }).observe({ type: "long-animation-frame", buffered: true });
  window.__drain = () => {
    const part = { steps: steps.splice(0), input: input.splice(0), frames: frames.splice(0), loaf: loaf.splice(0) };
    note("drain");
    return part;
  };
})()`;

// What the session asks now, read between turns: the engine's foreground action from its latest replies, the control
// the driver answers it with (`how`), and the room's state.
const OFFER = `(() => {
  const shown = (el) => !!el && el.getClientRects().length > 0 && !el.disabled && el.getAttribute("aria-disabled") !== "true";
  const all = (selector) => [...document.querySelectorAll(selector)].filter(shown);
  const find = (value, path) => {
    if (!value || typeof value !== "object" || path.length > 7) return undefined;
    if (!Array.isArray(value) && "foregroundAction" in value) return [...path, "foregroundAction"];
    for (const [key, item] of Object.entries(value)) { const found = find(item, [...path, key]); if (found) return found; }
    return undefined;
  };
  let action;
  for (let i = window.__replies.length - 1; i >= 0 && action === undefined; i--) {
    const path = find(window.__replies[i], []);
    if (path) { window.__actionPath ??= path; action = path.reduce((value, key) => value[key], window.__replies[i]); }
  }
  const asked = action ? (action.kind === "interaction" ? action.interactionKind : action.kind) : null;
  const rows = [...document.querySelectorAll(".transcript-entry[data-index]")].map((row) => Number(row.dataset.index));
  const state = {
    photo: !!document.querySelector("img.stage-media[src]:not([src=''])"),
    audio: window.__playing.size > 0,
    timer: !!document.querySelector(".timer-display"),
    rows: rows.length ? Math.max(...rows) + 1 : 0,
  };
  const base = { asked, state, ended: !!document.querySelector("[data-session-end-dialog]"), permanent: all("[data-permanent-button]").length > 0 };
  const offer = (how, selector, list) => ({ ...base, how, selector, count: list.length, labels: list.map((b) => b.textContent.trim().slice(0, 30)) });
  const pairs = [["popup", "[data-popup-dialog] [data-popup-button]"], ["form", "[data-form-actions] button"], ["skip", "[data-image-skip]"], ["link", "[data-open-url]"]];
  for (const [how, selector] of pairs) { const list = all(selector); if (list.length) return offer(how, selector, list); }
  const composer = document.querySelector("[data-composer-input]");
  if (["text", "number", "integer", "password"].includes(asked) && composer && !composer.disabled) return offer("type", "[data-composer-input]", [composer]);
  const buttons = all("[data-foreground-controls] button");
  if (buttons.length) return offer("tap", "[data-foreground-controls] button", buttons);
  return offer(null, null, []);
})()`;

const nth = (selector, index) =>
  `[...document.querySelectorAll(${JSON.stringify(selector)})].filter((el) => el.getClientRects().length > 0 && !el.disabled && el.getAttribute("aria-disabled") !== "true")[${index}]`;
const button = (text) =>
  `[...document.querySelectorAll("button")].find((b) => b.textContent.trim() === ${JSON.stringify(text)} && b.offsetParent !== null && !b.disabled)`;
const COMPOSER = "document.querySelector('[data-composer-input]')";
const START = "document.querySelector('[data-session-start]')";
const CATEGORIES = [
  "devtools.timeline",
  "disabled-by-default-devtools.timeline",
  "disabled-by-default-devtools.timeline.frame",
  "disabled-by-default-devtools.timeline.stack",
  "disabled-by-default-v8.cpu_profiler",
  "blink.user_timing",
];

// The driver, the phone page and the smoke server, loaded when a run starts: the server needs a built checkout,
// `package` does not.
let d;

/** A page on the phone (or the queue's Chromium with `dry`) over the smoke server, recording as `STEPS` says. */
async function openRun(dir, { dry, trace, out, pageTiming }) {
  d = await import("./driver.mjs");
  const phonePage = await import("./phone-page.mjs");
  const { startSmokeServer } = await import("./server.mjs");
  const phone = dry
    ? { ...phonePage, keyboardShown: () => false, openPhonePage: dryPage }
    : phonePage;
  if (pageTiming) await writeFile(join(out, "page-timing.jsonl"), "");
  const onPageNote = pageTiming
    ? (note) => appendFileSync(join(out, "page-timing.jsonl"), `${JSON.stringify(note)}\n`)
    : null;
  const { server } = await startSmokeServer(resolve(dir), null, onPageNote);
  const page = await phone.openPhonePage(server);
  const { cdp } = page;
  const lines = [];
  const documents = [];
  let current = null;
  let segment = 0;
  let tracing = null;
  const fresh = (label) => ({
    label,
    record: { steps: [], input: [], frames: [], loaf: [] },
    inputs: [],
  });
  /** Ends the trace's segment into OUT/trace-NNN.json. */
  const endSegment = async () => {
    if (!tracing) return;
    const complete = new Promise((done) => {
      const off = cdp.on("Tracing.tracingComplete", () => (off(), done()));
    });
    await cdp.call("Tracing.end");
    await complete;
    tracing.stop();
    await writeFile(
      join(out, `trace-${String(++segment).padStart(3, "0")}.json`),
      JSON.stringify({ traceEvents: tracing.events }),
    );
    tracing = null;
  };
  const startSegment = async () => {
    if (!trace) return;
    const events = [];
    tracing = {
      events,
      stop: cdp.on("Tracing.dataCollected", ({ value }) => events.push(...value)),
    };
    await cdp.call("Tracing.start", {
      traceConfig: { includedCategories: CATEGORIES },
      transferMode: "ReportEvents",
    });
  };
  /** The segment's User Timing mark `sync` and the same note, in the document now shown. */
  const sync = () =>
    trace
      ? d.value(cdp, `(performance.mark('sync'), window.__note?.('sync', ${segment + 1}), 0)`)
      : null;
  /** Moves the page's record into the current document's. */
  const take = async () => {
    const part = await d.value(cdp, "window.__drain ? window.__drain() : null");
    if (part && current)
      for (const key of Object.keys(current.record)) current.record[key].push(...part[key]);
  };
  /** A new document: the old one's record taken, a segment of its own started before the navigation, synced after. */
  const navigateTo = async (label, go) => {
    if (current) await take();
    await endSegment();
    current = fresh(label);
    documents.push(current);
    await startSegment();
    await go();
    await sync();
  };
  const run = {
    cdp,
    phone,
    page,
    documents,
    log: (line) => (console.log(line), lines.push(line)),
    /** Starts a new page record for the document `url` loads (each document has its own page time). */
    load: (url, label) => navigateTo(label, () => d.navigate(cdp, url)),
    reload: (label) =>
      navigateTo(label, async () => {
        await cdp.call("Page.reload");
        await d.waitFor(cdp, "document.readyState === 'complete'", 30_000, "No reload");
      }),
    input: (entry) => current.inputs.push(entry),
    /** Takes the page's record and ends the trace's segment, starting none: before the report. */
    async settle() {
      await take();
      await endSegment();
    },
    /** Moves the page's record into the run's, and, when tracing, ends the trace's segment and starts the next. */
    async drain() {
      await take();
      if (!trace) return;
      await endSegment();
      await startSegment();
      await sync();
    },
    async close() {
      try {
        // The page posts a turn 2.5 s after its release: the last one's note, before the page goes.
        if (pageTiming) await d.delay(3000);
        await take();
        await endSegment();
      } finally {
        await page.done();
        server.closeAllConnections();
        await new Promise((done) => server.close(done));
        await writeFile(join(out, "turns.json"), JSON.stringify({ documents }));
        await writeFile(join(out, "phone-turns.log"), lines.join("\n") + "\n");
      }
    },
  };
  run.log(`browser ${page.version} dry ${dry} trace ${trace} page-timing ${pageTiming}`);
  if (!dry)
    run.log(
      "Taken with DevTools attached and synthetic touches: attaching raised the page's own figure by 50 to 70 ms on " +
        "main and by 12 to 29 ms on a light build (111473 on #5473); page-timed/side-by-side.mjs gives it without.",
    );
  const touchOnly = dry
    ? [
        ["hover", "none"],
        ["any-hover", "none"],
        ["pointer", "coarse"],
        ["any-pointer", "coarse"],
      ]
    : [];
  if (dry)
    await cdp.call("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
  await cdp.call("Emulation.setEmulatedMedia", {
    features: [["prefers-reduced-motion", "no-preference"], ...touchOnly].map(([name, value]) => ({
      name,
      value,
    })),
  });
  await d.addInitScript(cdp, STEPS);
  return run;
}

/** Closes Android's keyboard as a player would; throws when it stays up. */
async function closeKeyboard(run) {
  for (let attempt = 1; attempt <= 3; attempt++) {
    if (!run.phone.keyboardShown()) return;
    await d.value(run.cdp, "(document.activeElement?.blur?.(), 0)");
    for (let wait = 0; wait < 10 && run.phone.keyboardShown(); wait++) await d.delay(300);
    await d.delay(600);
  }
  if (run.phone.keyboardShown()) throw new Error("The keyboard stayed up");
}

/**
 * Notes a mark, touches `control` and records the input; returns after the turn's 2.3 s. A control outside the visual
 * viewport (under the keyboard, or scrolled away) is first brought in by scrolling the conversation to its end and the
 * control into view, as Return to latest would; one that stays outside throws.
 */
async function tap(run, control, entry, release = "pointerup") {
  const place = `(() => { const el = ${control}; const box = el?.getBoundingClientRect(); if (!box) return null; const top = visualViewport?.offsetTop ?? 0;
    const hit = el.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2));
    return { top: box.top - top, bottom: box.bottom - top, height: visualViewport?.height ?? innerHeight, offset: top, hit }; })()`;
  const outside = (box) => box === null || box.bottom > box.height || box.top < 0;
  let box = await d.value(run.cdp, place);
  if (outside(box)) {
    await d.value(
      run.cdp,
      `(() => { const view = document.querySelector('.transcript-scroll'); if (view) view.scrollTop = view.scrollHeight; ${control}?.scrollIntoView({ block: "nearest" }); return 0; })()`,
    );
    await d.delay(900);
    box = await d.value(run.cdp, place);
    if (outside(box)) throw new Error(`The ${entry.kind} control stays outside the view`);
  }
  if (!box.hit) throw new Error(`Something covers the ${entry.kind} control at its centre`);
  const mark = await d.value(
    run.cdp,
    `(window.__note('mark', ${JSON.stringify(entry.kind)}), performance.now())`,
  );
  await run.phone.touchCentre(run.cdp, control);
  run.input({ ...entry, mark, release, place: box });
  await d.delay(2300);
}

async function startSession(run, pkg, label) {
  await run.load(`${run.page.origin}/player/?package=${encodeURIComponent(pkg)}`, label);
  await d.waitFor(run.cdp, `!!${START}`, 60_000, "No Start");
  await d.delay(800);
  await tap(run, START, { kind: "start", how: "tap", label: "Start", state: null });
  await d.waitFor(
    run.cdp,
    "!!document.querySelector('.transcript-entry')",
    30_000,
    "No conversation",
  );
}

async function play(run, pkg, { minutes, keyboard, pressPermanent }) {
  await startSession(run, pkg, `play ${pkg}`);
  const deadline = Date.now() + minutes * 60_000;
  let turns = 0;
  let lastDrain = Date.now();
  let waiting;
  let pressed = false;
  let same = 0;
  let before = null;
  while (Date.now() < deadline) {
    let offer = await d.value(run.cdp, OFFER);
    if (offer.ended) break;
    if (offer.how === null) {
      if (offer.asked !== waiting) {
        waiting = offer.asked;
        pressed = false;
        await d.value(run.cdp, `(window.__note('waiting', ${JSON.stringify(waiting)}), 0)`);
      }
      if (pressPermanent && offer.permanent && !pressed) {
        pressed = true;
        await tap(run, nth("[data-permanent-button]", 0), {
          kind: "permanent",
          how: "permanent",
          label: null,
          state: { ...offer.state, keyboardUp: run.phone.keyboardShown() },
        });
        continue;
      }
      await d.delay(1000);
      continue;
    }
    await d.delay(900);
    offer = await d.value(run.cdp, OFFER);
    if (offer.how === null) continue;
    if (Date.now() - lastDrain > 15_000) {
      await run.drain();
      lastDrain = Date.now();
      await d.delay(300);
    }
    pressed = false;
    waiting = undefined;
    // The same control at the same conversation length a fourth time stops the run: three taps changed nothing.
    const signature = `${offer.how} ${offer.labels.join("/")} ${offer.state.rows}`;
    same = signature === before ? same + 1 : 0;
    before = signature;
    if (same >= 3) throw new Error(`Stuck: ${signature} did not change after ${same} taps`);
    turns++;
    let control = nth(offer.selector, offer.how === "tap" ? turns % offer.count : offer.count - 1);
    let answer;
    if (offer.how === "type") {
      await run.phone.touchCentre(run.cdp, COMPOSER);
      await d.delay(1200);
      // A script that asks again for an answer out of its range gets the next number.
      answer = offer.asked === "text" ? "seven" : String(1 + (same % 3));
      await run.cdp.call("Input.insertText", { text: answer });
      await d.delay(400);
      control = button("Send");
    } else if (run.phone.keyboardShown()) {
      const down = keyboard === "down" || (keyboard === "alternate" && turns % 2 === 1);
      if (down) await closeKeyboard(run);
    }
    await tap(run, control, {
      kind: offer.asked ?? offer.how,
      how: offer.how,
      label: offer.labels[offer.how === "tap" ? turns % offer.count : offer.count - 1] ?? null,
      answer,
      state: { ...offer.state, keyboardUp: run.phone.keyboardShown() },
    });
    if (offer.how === "link")
      for (const other of run.page.page.context().pages())
        if (other !== run.page.page) await other.close();
  }
  run.log(`TURNS ${turns}${Date.now() >= deadline ? " (time up)" : ""}`);
}

async function open(run, pkg, times) {
  for (let i = 1; i <= times; i++) {
    await run.cdp.call("Storage.clearDataForOrigin", {
      origin: run.page.origin,
      storageTypes: "all",
    });
    await startSession(run, pkg, `open ${i}`);
    await d.waitForKept(run.cdp, "interaction");
    await d.delay(1500);
    await run.reload(`continue ${i}`);
    await d.waitFor(run.cdp, `${START}?.textContent.trim() === "Continue"`, 60_000, "No Continue");
    await d.delay(800);
    await tap(run, START, { kind: "continue", how: "tap", label: "Continue", state: null });
    await d.delay(3000);
    await run.drain();
  }
}

async function reader(run, pkg) {
  await startSession(run, pkg, `reader ${pkg}`);
  await d.waitFor(run.cdp, `!!${button("Left")}`, 60_000, "No first question");
  await d.delay(3000);
  await run.drain();
  const [width, height] = await d.value(run.cdp, "[innerWidth, innerHeight]");
  for (let swipe = 1; swipe <= 6; swipe++) {
    const [from, to] = swipe % 2 ? [0.35, 0.75] : [0.75, 0.35];
    const mark = await d.value(run.cdp, "(window.__note('mark', 'scroll'), performance.now())");
    const x = width / 2;
    await run.cdp.call("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [{ x, y: height * from }],
    });
    for (let step = 1; step <= 12; step++) {
      await d.delay(20);
      const y = height * (from + ((to - from) * step) / 12);
      await run.cdp.call("Input.dispatchTouchEvent", {
        type: "touchMove",
        touchPoints: [{ x, y }],
      });
    }
    await run.cdp.call("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    run.input({
      kind: "scroll",
      how: "swipe",
      label: null,
      state: null,
      mark,
      release: "pointerdown",
    });
    await d.delay(2000);
  }
  await tap(run, button("Left"), { kind: "choice", how: "tap", label: "Left", state: null });
  await d.waitFor(run.cdp, `!!${COMPOSER} && !${COMPOSER}.disabled`, 20_000, "No composer");
  if (run.phone.keyboardShown()) await closeKeyboard(run);
  await d.delay(900);
  await tap(run, COMPOSER, { kind: "focus", how: "tap", label: null, state: null });
  const mark = await d.value(run.cdp, "(window.__note('mark', 'typing'), performance.now())");
  if (run.phone.keyboardShown()) run.phone.typeOnGboard("hello");
  else
    for (const letter of "hello") {
      await run.cdp.call("Input.insertText", { text: letter });
      await d.delay(150);
    }
  run.input({ kind: "typing", how: "keys", label: null, state: null, mark, release: "input" });
  await d.delay(1500);
}

/** The figures of a run's documents, a summary table per document. */
function report(run) {
  for (const { label, record, inputs } of run.documents) {
    const turns = turnsOf(record, inputs);
    const figures = figuresOf(record, turns);
    run.log(`\n## ${label}: ${figures.length} turns`);
    if (figures.length) run.log(summary(figures));
    const states = new Map();
    for (const { visibility } of figures) states.set(visibility, (states.get(visibility) ?? 0) + 1);
    run.log(
      `turns by visibilityState from release to effect drawn: ${[...states].map(([state, n]) => `${state} ${n}`).join(", ") || "-"}`,
    );
    const keyed = (kind) => inputs.filter((input) => input.kind === kind);
    for (const input of keyed("scroll")) {
      const start = record.input.find(
        (event) => event.type === "pointerdown" && event.at >= input.mark,
      )?.at;
      if (start !== undefined)
        run.log(
          `scroll at ${Math.round(start)}: missed ${missedFrames(record, start, 1500)} frames in 1.5 s`,
        );
    }
    for (const input of keyed("typing")) {
      const keys = record.input.filter(
        (event) => event.type === "input" && event.at >= input.mark && event.at < input.mark + 8000,
      );
      const drawn = keys.map((key) => Math.round(drawnAt(record, key.at) - key.at));
      run.log(
        `typing: ${keys.length} keys, each drawn after ${cell(drawn)} ms; missed ${keys.length ? missedFrames(record, keys[0].at, keys.at(-1).at - keys[0].at + 500) : "-"} frames`,
      );
    }
    if (/^(open|continue) /.test(label)) {
      // The Start or Continue control's own insertion; a first-version record only has the room's first change.
      const start =
        (record.steps.find(([, kind]) => kind === "start-shown") ??
          record.steps.find(([, kind]) => kind === "fg"))?.[0] ?? null;
      const shown = start === null ? "-" : Math.round(drawnAt(record, start));
      run.log(`${label}: its Start or Continue drawn ${shown} ms after the navigation`);
    }
  }
}

/** A source position of the measured build, as `source:line name` through ASSETS' source maps. */
function placer(assets) {
  const maps = new Map();
  return (url, line, column, name) => {
    const file = basename(String(url ?? "").split("?")[0]);
    if (!file) return `(${name || "native"})`;
    if (!maps.has(file)) {
      let map = null;
      try {
        map = new SourceMap(JSON.parse(readFileSync(join(assets, `${file}.map`), "utf8")));
      } catch {
        // A file without a map (a Worker's own chunk name, an extension) keeps its URL's name.
      }
      maps.set(file, map);
    }
    const entry = maps.get(file)?.findEntry(line, column);
    if (!entry?.originalSource) return `${file} ${name || ""}`.trim();
    const source = entry.originalSource
      .replace(/^.*node_modules\/(@[^/]+\/[^/]+|[^/]+)\/.*$/, "npm:$1")
      .replace(/^.*?\/((player|src)\/)/, "$1");
    return `${source}:${entry.originalLine + 1}${entry.name ? ` ${entry.name}` : ""}`;
  };
}

/** The sampling profiler's samples of thread `tid` of process `pid`: each its time (µs) and stack, innermost first. */
function samplesOf(traceEvents, pid, tid) {
  const profile = traceEvents.find((e) => e.name === "Profile" && e.pid === pid && e.tid === tid);
  if (!profile) return [];
  const nodes = new Map();
  const samples = [];
  let t = profile.args.data.startTime;
  for (const e of traceEvents) {
    if (e.name !== "ProfileChunk" || e.pid !== pid || e.id !== profile.id) continue;
    const chunk = e.args.data.cpuProfile ?? {};
    for (const node of chunk.nodes ?? []) nodes.set(node.id, node);
    const deltas = e.args.data.timeDeltas ?? [];
    (chunk.samples ?? []).forEach((id, i) => {
      t += deltas[i] ?? 0;
      samples.push({ t, id });
    });
  }
  return samples.map(({ t, id }, i) => {
    const stack = [];
    for (let node = nodes.get(id); node; node = nodes.get(node.parent)) stack.push(node.callFrame);
    return { t, step: Math.min(Math.max((samples[i + 1]?.t ?? t) - t, 0), 2000) / 1000, stack };
  });
}

async function split(out, assets) {
  const where = placer(assets);
  const frame = (f) => where(f.url, f.lineNumber, f.columnNumber, f.functionName);
  const own = (name) => /^(player|src)\//.test(name);
  const { documents } = JSON.parse(await readFile(join(out, "turns.json"), "utf8"));
  const kinds = new Map();
  const add = (table, key, ms) => (table[key] = (table[key] ?? 0) + ms);
  for (const file of (await readdir(out)).filter((f) => /^trace-\d{3}\.json$/.test(f)).sort()) {
    const segment = Number(file.slice(6, 9));
    const { traceEvents } = JSON.parse(await readFile(join(out, file), "utf8"));
    const sync = traceEvents.find(
      (e) => e.name === "sync" && String(e.cat).includes("user_timing"),
    );
    const document = documents.find(({ record }) =>
      record.steps.some(([, kind, detail]) => kind === "sync" && detail === segment),
    );
    if (!sync || !document) continue;
    const syncAt = document.record.steps.find(([, k, d]) => k === "sync" && d === segment)[0];
    const us = (ms) => ms * 1000 + sync.ts - syncAt * 1000;
    let last = 0;
    for (const e of traceEvents)
      if (Number.isFinite(e.ts)) last = Math.max(last, e.ts + (e.dur ?? 0));
    const names = new Map(
      traceEvents
        .filter((e) => e.ph === "M" && e.name === "thread_name")
        .map((e) => [`${e.pid}:${e.tid}`, e.args.name]),
    );
    const threadEvents = (pid, tid) =>
      traceEvents.filter((e) => e.pid === pid && e.tid === tid && e.ph === "X");
    const main = threadEvents(sync.pid, sync.tid);
    const workers = [...names]
      .filter(([key, name]) => key.startsWith(`${sync.pid}:`) && /Worker/.test(name))
      .map(([key]) => Number(key.split(":")[1]));
    const mainSamples = samplesOf(traceEvents, sync.pid, sync.tid);
    const turns = turnsOf(document.record, document.inputs);
    const all = figuresOf(document.record, turns);
    for (const [index, turn] of turns.entries()) {
      const f = all[index];
      const r = turn.release;
      if (f.effectDrawn === null || us(r) < sync.ts || us(r + f.effectDrawn) > last) continue;
      const change = r + f.effectDrawn - f.frame;
      const stages =
        f.before === null
          ? [
              ["to the change", r, change],
              ["frame", change, r + f.effectDrawn],
            ]
          : [
              ["before", r, r + f.before],
              ["engine", r + f.before, r + f.before + f.engine],
              ["back", r + f.before + f.engine, change],
              ["frame", change, r + f.effectDrawn],
            ];
      if (!kinds.has(f.kind)) kinds.set(f.kind, { turns: 0, stages: {} });
      const kind = kinds.get(f.kind);
      kind.turns++;
      for (const [stage, from, to] of stages) {
        const into = (kind.stages[stage] ??= {
          ms: 0,
          parts: {},
          self: {},
          inclusive: {},
          forced: {},
        });
        into.ms += to - from;
        for (const [part, ms] of Object.entries(threadSplit(main, us(from), us(to), mainSamples)))
          add(into.parts, part, ms);
        const sampled = [{ samples: mainSamples, prefix: "" }];
        if (stage === "engine") {
          // The engine's Worker is the one busiest in this stage.
          const [busy] = workers
            .map((tid) => [tid, threadSplit(threadEvents(sync.pid, tid), us(from), us(to))])
            .sort((a, b) => (a[1].idle ?? 0) - (b[1].idle ?? 0));
          if (busy) {
            for (const [part, ms] of Object.entries(busy[1])) add(into.parts, `worker ${part}`, ms);
            sampled.push({ samples: samplesOf(traceEvents, sync.pid, busy[0]), prefix: "worker " });
          }
        }
        for (const { samples, prefix } of sampled)
          for (const sample of samples) {
            if (sample.t < us(from) || sample.t > us(to) || sample.stack.length === 0) continue;
            // A sample's time is clipped to the stage, as the thread's parts are.
            const step = Math.min(sample.step, (us(to) - sample.t) / 1000);
            const top = sample.stack[0];
            if (!top.url && /^\((idle|program)\)$/.test(top.functionName)) continue;
            add(into.self, prefix + frame(top), step);
            for (const name of new Set(sample.stack.map(frame).filter(own)))
              add(into.inclusive, prefix + name, step);
          }
        for (const e of main) {
          const overlap = Math.min(e.ts + (e.dur ?? 0), us(to)) - Math.max(e.ts, us(from));
          if (!/^(UpdateLayoutTree|Layout)$/.test(e.name) || overlap <= 0) continue;
          const stack = e.args?.beginData?.stackTrace ?? e.args?.data?.stackTrace;
          if (!stack?.length) continue;
          // A trace's stack positions count from 1, the profiler's from 0.
          const forcing = stack.map((f) =>
            where(f.url, (f.lineNumber ?? 1) - 1, (f.columnNumber ?? 1) - 1, f.functionName),
          );
          const via = own(forcing[0]) ? "" : ` via ${forcing.find(own) ?? "-"}`;
          add(into.forced, `${e.name} by ${forcing[0]}${via}`, overlap / 1000);
        }
      }
    }
  }
  const mean = (ms, n) => Math.round((ms / n) * 10) / 10;
  const top = (table, n, count) =>
    Object.entries(table)
      .sort((a, b) => b[1] - a[1])
      .slice(0, n)
      .map(([key, ms]) => `${mean(ms, count)} ${key}`);
  const lines = [];
  for (const [name, { turns, stages }] of kinds) {
    lines.push(`\n## ${name} (${turns} traced turns)`);
    for (const [stage, s] of Object.entries(stages)) {
      lines.push(`- ${stage}: ${mean(s.ms, turns)} ms; ${top(s.parts, 6, turns).join("; ")}`);
      lines.push(`  - self: ${top(s.self, 8, turns).join("; ") || "-"}`);
      lines.push(`  - inclusive, own functions: ${top(s.inclusive, 8, turns).join("; ") || "-"}`);
      if (Object.keys(s.forced).length)
        lines.push(`  - forced: ${top(s.forced, 5, turns).join("; ")}`);
    }
  }
  await writeFile(join(out, "phone-turns-split.md"), lines.join("\n") + "\n");
  console.log(lines.join("\n"));
}

/** The queue's headless Chromium in place of the phone's (`--dry`). */
async function dryPage(server) {
  const { openEngine } = await import("../player-gate/lib/engines.mjs");
  const engine = await openEngine("chromium");
  const { page, close } = await engine.page();
  await page.setViewportSize({ width: 392, height: 745 });
  const session = await page.context().newCDPSession(page);
  const cdp = d.noteLoads({
    call: (method, params = {}) => session.send(method, params).then((result) => ({ result })),
    on(method, listener) {
      session.on(method, listener);
      return () => session.off(method, listener);
    },
  });
  await cdp.call("Page.enable");
  await cdp.call("Runtime.enable");
  return {
    cdp,
    page,
    origin: `http://localhost:${server.address().port}`,
    version: engine.version,
    done: async () => (await close(), await engine.close()),
  };
}

async function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      minutes: { type: "string", default: "5" },
      times: { type: "string", default: "5" },
      keyboard: { type: "string", default: "down" },
      "press-permanent": { type: "boolean", default: false },
      trace: { type: "boolean", default: false },
      dry: { type: "boolean", default: false },
      "page-timing": { type: "boolean", default: false },
    },
  });
  const [mode, dir, third] = positionals;
  const minutes = Number(values.minutes);
  const times = Number(values.times);
  const rounds = Number(third ?? "4");
  const valid =
    dir !== undefined &&
    (mode === "package"
      ? Number.isInteger(rounds) && rounds >= 1
      : mode === "split"
        ? third !== undefined
        : ["play", "open", "reader"].includes(mode) &&
          third !== undefined &&
          minutes > 0 &&
          Number.isInteger(times) &&
          times >= 1 &&
          ["up", "down", "alternate"].includes(values.keyboard));
  if (!valid) {
    process.stderr.write(USAGE);
    process.exit(2);
  }
  if (mode === "package") await writePackages(dir, rounds);
  else if (mode === "split") await split(dir, third);
  else {
    const out = values.dry ? process.env.SX_OUT : process.env.PHONE_OUT;
    if (!out)
      throw new Error(
        values.dry
          ? "--dry writes into SX_OUT, which is not set"
          : "PHONE_OUT is not set: run under phone-run.mjs",
      );
    const run = await openRun(dir, {
      dry: values.dry,
      trace: values.trace,
      out,
      pageTiming: values["page-timing"],
    });
    try {
      if (mode === "play")
        await play(run, third, {
          minutes,
          keyboard: values.keyboard,
          pressPermanent: values["press-permanent"],
        });
      else if (mode === "open") await open(run, third, times);
      else await reader(run, third);
    } catch (error) {
      run.log(`ERROR ${error instanceof Error ? error.message.split("\n")[0] : String(error)}`);
      process.exitCode = 1;
    } finally {
      await run.settle().catch(() => {});
      report(run);
      await run.close();
    }
  }
  process.exit(process.exitCode ?? 0);
}

await main();
