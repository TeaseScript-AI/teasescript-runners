// The Playroom's work at rest and over a tap (#6743) on `work-sources`: a source outside a window's list, or over its
// bound, fails the cell by name. Counted with no hook in the Playroom: the callbacks of `setTimeout`, `setInterval`,
// `requestAnimationFrame`, `requestIdleCallback` and of each constructor on `window` whose name ends in `Observer`, by
// the file that asked; engine Worker messages; Vue updates and mounts by component, where an instance first seen in a
// window and alive at its end counts as a mount only. Not counted: event listeners, microtasks, a watcher that renders
// nothing, the Worker's own work, style and layout (`restyle.mjs`), a component mounted and unmounted in one window.
import { SourceMap } from "node:module";
import {
  addInitScript,
  delay,
  insertText,
  key,
  navigate,
  pressPoint,
  removeInitScript,
  value,
  waitFor,
} from "../driver.mjs";

const PACKAGE = "work-sources";
const REST_MS = 6_000;
const AFTER_REPLY_MS = 800;

/** What the rows of other work stand for in a failure: whose they are. */
const CLOCK = "#6744's, the clock's observations";
const PLAY_AREA = "the play area's, until the owner chooses its architecture (#5473)";

/** `rows` as rows of `owner`'s work, about twice today's figures: there to see a new source, not to hold that work. */
const of = (owner, rows) =>
  Object.fromEntries(Object.entries(rows).map(([source, most]) => [source, { most, owner }]));

/**
 * Each window's closed list: a source and the most callbacks, messages, updates or mounts it may give in the window.
 * This family's rows, bare numbers, are bounds with room for a frequency that shifts by one or two a second; other
 * work's rows name their owner (`of`).
 */
// What `n` publications update in the play area: the conversation panel's slot and what `RuntimeInteraction` renders.
const playArea = (n) =>
  of(PLAY_AREA, {
    "update interaction/RuntimeInteraction.vue": n,
    "update interaction/ConversationSurface.vue": n,
    "update transcript/Transcript.vue": n,
    "update reka-ui Primitive in shell/PlayerComposition.vue": n,
  });
// The timer's display: each tick reaches it alone.
const timerDisplay = (n) => ({
  "update shell/UpdateBoundary.vue in stage/StageRightRail.vue": n,
  "update interaction/TimerRegion.vue": n,
  "update interaction/TimerDisplay.vue": n,
  "update @vue TransitionGroup in interaction/TimerRegion.vue": n,
});
// The keep's five-second interval, one or two in six seconds, which looks whether the session changed (#7789).
const KEEP_LOOKS = { "interval session/persistence/keepMoments.ts": 3 };
const RESTING = {
  question: { ...KEEP_LOOKS },
  // A refused typed answer's notice, left showing at rest (#5847).
  notice: { ...KEEP_LOOKS },
  timer: {
    // The ring's steps, one timeout and one frame each: 60 s at 90 px steps every 236 ms, 24 in six seconds (#7512).
    "timer session/useRuntimeSceneClock.ts": 30,
    "frame session/useRuntimeSceneClock.ts": 30,
    ...timerDisplay(30),
    // The keep's five-second interval and its observation, one or two in six seconds.
    ...of(CLOCK, { "interval session/persistence/keepMoments.ts": 4, "engine Worker": 8 }),
    ...playArea(4),
  },
  sound: {
    "timer session/useRuntimeSceneClock.ts": 30,
    "frame session/useRuntimeSceneClock.ts": 30,
    // A looping sound with nothing due beside the timer: no observation but the keep's, as in the timer's window (#6744).
    ...timerDisplay(30),
    ...of(CLOCK, { "interval session/persistence/keepMoments.ts": 4, "engine Worker": 8 }),
    ...playArea(4),
  },
};
const TAP = {
  ...KEEP_LOOKS,
  // The keyboard's tracking: focus leaves the choice, checked after the task.
  "timer interaction/usePlayerConditions.ts": 2,
  // The reply spoken to a screen reader, one announcement for all of it: the region empties, then takes the text.
  "timer transcript/useMessageUpdateAnnouncements.ts": 2,
  "update shell/UpdateBoundary.vue in shell/PlayerComposition.vue": 4,
  // Each frame until the first that shows the next question's buttons, from which a press on them counts (#8027).
  "frame interaction/useFreshPress.ts": 4,
  ...of(PLAY_AREA, {
    "engine Worker": 6,
    // The answer shown first (a frame, then a timer), and the conversation's placement and rows (#6920).
    "frame interaction/useAnswerSubmission.ts": 2,
    "timer interaction/useAnswerSubmission.ts": 2,
    "frame transcript/Transcript.vue": 8,
    "observer transcript/Transcript.vue": 6,
    "timer transcript/Transcript.vue": 2,
    "update transcript/ConversationScrollbar.vue": 6,
    "observer @vueuse/core/dist/index.js": 10,
    "timer @vueuse/core/dist/index.js": 2,
    "timer @vueuse/shared/dist/index.js": 2,
    // The next question's buttons, fitted to their labels.
    "frame components/PlayerActionButton.vue": 8,
    "observer components/PlayerActionButton.vue": 4,
    "mount interaction/ForegroundControls.vue": 2,
    "mount components/PlayerActionButton.vue in interaction/ForegroundControls.vue": 4,
    "mount components/ui/button/Button.vue in interaction/ForegroundControls.vue": 4,
    "mount reka-ui Primitive in interaction/ForegroundControls.vue": 4,
    // The answer's and the reply's rows.
    "mount transcript/TranscriptMessage.vue": 4,
    "mount transcript/TranscriptLine.vue": 4,
    "mount transcript/TranscriptMarkup.vue": 2,
    "mount components/ui/avatar/Avatar.vue in transcript/TranscriptMessage.vue": 2,
    "mount components/ui/avatar/AvatarFallback.vue in transcript/TranscriptMessage.vue": 2,
    "mount reka-ui AvatarFallback in transcript/TranscriptMessage.vue": 2,
    "mount reka-ui AvatarRoot in transcript/TranscriptMessage.vue": 2,
    "mount reka-ui Primitive in transcript/TranscriptMessage.vue": 24,
    "update transcript/TranscriptMessage.vue": 14,
    "update reka-ui Primitive in transcript/TranscriptMessage.vue": 42,
    "update interaction/Composer.vue": 4,
    "update components/ui/textarea/Textarea.vue in interaction/Composer.vue": 4,
    "update interaction/RuntimeInteraction.vue": 4,
    "update interaction/ConversationSurface.vue": 8,
    "update transcript/Transcript.vue": 8,
    "update reka-ui Primitive in shell/PlayerComposition.vue": 4,
  }),
};
// Each window runs `PROBE` once, its counts exact: one callback of each scheduling function and of the resize, mutation,
// intersection and performance observers. Other `*Observer` kinds pass through the same wrapping loop unprobed. The
// probe's node is held for the window, so none of its observers loses its delivery.
const PROBED = {
  "timer the smoke's probe": 1,
  "interval the smoke's probe": 1,
  "frame the smoke's probe": 1,
  "idle the smoke's probe": 1,
  "observer the smoke's probe": 4,
};
// The controls `overList` names, beside `PROBED`: what the page must do in the window, for the counters the probe
// cannot reach. A timer shown six seconds updates its display at least 12 times; a tap brings the engine's answer, the
// next question and the answer's and the reply's rows.
const RESTING_LEAST = {
  question: PROBED,
  notice: PROBED,
  timer: { ...PROBED, "update interaction/TimerDisplay.vue": 12 },
  sound: { ...PROBED, "update interaction/TimerDisplay.vue": 12 },
};
const TAP_LEAST = {
  ...PROBED,
  "engine Worker": 1,
  "update interaction/RuntimeInteraction.vue": 1,
  "mount transcript/TranscriptMessage.vue": 2,
};
for (const list of [...Object.values(RESTING), TAP]) Object.assign(list, PROBED);

// Named by `askedBy` through its source URL. The node stays on `__workSources` until the window ends: unreferenced, it
// can be collected before the resize and intersection observers deliver.
const PROBE = `(() => {
  const node = (window.__workSources.probeNode = document.createElement("div"));
  setTimeout(() => {}, 0);
  const interval = setInterval(() => clearInterval(interval), 0);
  requestAnimationFrame(() => {});
  requestIdleCallback(() => {}, { timeout: 1000 });
  new MutationObserver((_, observer) => observer.disconnect()).observe(node, { attributes: true });
  node.setAttribute("data-probe", "");
  new ResizeObserver((_, observer) => observer.disconnect()).observe(node);
  new IntersectionObserver((_, observer) => observer.disconnect()).observe(node);
  new PerformanceObserver((_, observer) => observer.disconnect()).observe({ type: "mark" });
  performance.mark("work-sources-probe");
})()
//# sourceURL=work-sources-probe.js`;

const choice = (label) =>
  `[...document.querySelectorAll('[data-foreground-controls] button')].find((b) => b.textContent.trim() === ${JSON.stringify(label)})`;

// Counts, while `on`, each callback of the four scheduling functions and of every `*Observer` constructor on `window`
// (an alias and a kind a later browser adds included) by the stack that asked for it, and each message of the engine's
// Worker; keeps each media element the page plays, to see a sound play.
const COUNTER = `(() => {
  const state = { on: false, counts: new Map(), types: [], instances: new Set(), media: new Set(), probeNode: null };
  Object.defineProperty(window, "__workSources", { value: state });
  const count = (key) => { if (state.on) state.counts.set(key, (state.counts.get(key) ?? 0) + 1); };
  const stackHere = () => {
      const limit = Error.stackTraceLimit;
      Error.stackTraceLimit = 40;
      const stack = new Error().stack;
      Error.stackTraceLimit = limit;
    return stack;
  };
  for (const kind of ["setTimeout", "setInterval", "requestAnimationFrame", "requestIdleCallback"]) {
    const original = window[kind];
    window[kind] = function (callback, ...rest) {
      if (typeof callback !== "function") return original.call(window, callback, ...rest);
      const stack = stackHere();
      return original.call(window, function (...args) {
        count(kind + "\\n" + stack);
        return callback.apply(this, args);
      }, ...rest);
    };
  }
  const observers = Object.getOwnPropertyNames(window).filter((kind) => kind.endsWith("Observer") && typeof window[kind] === "function");
  for (const kind of observers) {
    const Observer = window[kind];
    window[kind] = class extends Observer {
      constructor(callback, ...rest) {
        const stack = stackHere();
        super(function (...args) {
          count("observer\\n" + stack);
          return callback.apply(this, args);
        }, ...rest);
      }
    };
  }
  const Base = window.Worker;
  window.Worker = class extends Base {
    constructor(url, options) {
      super(url, options);
      if (/engine/.test(String(url))) this.addEventListener("message", () => count("message\\nengine Worker"));
    }
  };
  const play = HTMLMediaElement.prototype.play;
  HTMLMediaElement.prototype.play = function (...args) {
    state.media.add(this);
    return play.apply(this, args);
  };
})()`;

// Walks Vue's tree from the mount point, the root instance included. Each instance not seen before gets a beforeUpdate
// hook that counts it under its type and its ancestors' types; at a window's end, such an instance is also counted as a
// mount, without the updates it had in the window; one mounted and unmounted within the window is not counted.
const TRACK = (end) => `(() => {
  const state = window.__workSources;
  const root = document.querySelector("#app")?._vnode;
  if (!root?.component) throw new Error("No Vue instance at #app");
  const typeIndex = (type) => {
    const index = state.types.indexOf(type);
    return index < 0 ? state.types.push(type) - 1 : index;
  };
  const keyOf = (instance) => {
    const chain = [];
    for (let at = instance; at; at = at.parent) chain.push(typeIndex(at.type));
    return chain.join(",");
  };
  const add = (key) => state.counts.set(key, (state.counts.get(key) ?? 0) + 1);
  const found = new Set();
  const visit = (vnode) => {
    if (vnode === null || typeof vnode !== "object") return;
    const instance = vnode.component;
    if (instance) {
      found.add(instance);
      if (!state.instances.has(instance)) {
        const key = keyOf(instance);
        if (${end}) add("mount\\n" + key);
        const hook = () => { if (state.on) add("update\\n" + key); };
        instance.bu = instance.bu ? [...instance.bu, hook] : [hook];
      }
      visit(instance.subTree);
      return;
    }
    if (vnode.suspense) visit(vnode.suspense.activeBranch);
    if (Array.isArray(vnode.children)) for (const child of vnode.children) visit(child);
  };
  visit(root);
  for (const instance of found) state.instances.add(instance);
  return found.size;
})()`;

/** A source map's file as the repository or a package names it, and whether it is the Playroom's own. */
function shortName(file) {
  const modules = file.lastIndexOf("node_modules/");
  if (modules >= 0) return { file: file.slice(modules + "node_modules/".length), own: false };
  const vue = file.indexOf("player/vue/src/");
  if (vue >= 0) return { file: file.slice(vue + "player/vue/src/".length), own: true };
  const player = file.indexOf("player/");
  return { file: player >= 0 ? file.slice(player) : file, own: player >= 0 };
}

/** Reads each script's source map once, and maps a generated position (1-based) to its original file. */
function sourceMaps(origin) {
  const maps = new Map();
  return async (url, line, column) => {
    if (!url.startsWith(origin)) return null;
    if (!maps.has(url))
      maps.set(
        url,
        fetch(`${url}.map`).then(async (response) =>
          response.ok ? new SourceMap(await response.json()) : null,
        ),
      );
    const entry = (await maps.get(url))?.findOrigin(line, column);
    return entry && "fileName" in entry ? shortName(entry.fileName) : null;
  };
}

const FRAME = /\(?(https?:\/\/[^\s()]+):(\d+):(\d+)\)?$/u;

/**
 * The file that asked for a callback: the first frame in the Playroom's own code, else the first mapped frame; `PROBE`'s
 * own callbacks are the smoke's probe.
 */
async function askedBy(stack, map) {
  if (stack.includes("work-sources-probe.js")) return "the smoke's probe";
  let first = null;
  for (const line of stack.split("\n").slice(1)) {
    const frame = FRAME.exec(line.trim());
    const mapped = frame && (await map(frame[1], Number(frame[2]), Number(frame[3])));
    if (!mapped) continue;
    if (mapped.own) return mapped.file;
    first ??= mapped.file;
  }
  return first ?? "unmapped";
}

/**
 * Where a component type is defined: the file of the first token of its setup's (or render's) body, which the source
 * map places in its own file, where the function's first character can map to the code before it.
 */
async function definedIn(cdp, index, map, scripts) {
  const reply = await cdp.call("Runtime.evaluate", {
    expression: `(() => { const t = window.__workSources.types[${index}]; return typeof t === "function" ? t : t.setup ?? t.render; })()`,
  });
  const objectId = reply?.result?.result?.objectId;
  if (!objectId) return null;
  const properties = await cdp.call("Runtime.getProperties", { objectId, ownProperties: true });
  const location = properties?.result?.internalProperties?.find(
    (property) => property.name === "[[FunctionLocation]]",
  )?.value?.value;
  const url = location && scripts.get(location.scriptId);
  if (!url) return null;
  const text = await cdp.call("Runtime.callFunctionOn", {
    objectId,
    functionDeclaration:
      "function () { return Function.prototype.toString.call(this).slice(0, 4000); }",
    returnByValue: true,
  });
  const source = text?.result?.result?.value ?? "";
  let at = 0;
  if (source[0] !== "(" && !/^[\w$]+\s*=>/u.test(source)) at = source.indexOf("(");
  if (source[at] === "(")
    for (let depth = 0; at < source.length; at += 1) {
      if (source[at] === "(") depth += 1;
      else if (source[at] === ")" && --depth === 0) break;
    }
  const body = source.indexOf("{", at);
  const before = source.slice(0, body < 0 ? 0 : body + 1);
  const lines = before.split("\n");
  const line = location.lineNumber + lines.length;
  const column =
    lines.length === 1 ? location.columnNumber + before.length + 1 : lines.at(-1).length + 1;
  return map(url, line, column);
}

/**
 * Names each component type once: the Playroom's own by its file, a library's by its package and name. A feature's
 * component is one of the Playroom's own outside `components/`, its shared kit, with a setup: one with a template
 * alone only places what it is given, as `shell/UpdateBoundary.vue` does.
 */
function componentNames(cdp, map, scripts) {
  const names = new Map();
  return (index) => {
    if (!names.has(index))
      names.set(
        index,
        (async () => {
          const type = `window.__workSources.types[${index}]`;
          const own = await value(cdp, `${type}.__name ?? ${type}.name ?? null`);
          const setup = await value(cdp, `typeof ${type} === "function" || !!${type}.setup`);
          const defined = await definedIn(cdp, index, map, scripts);
          if (defined === null) return { name: own ?? `component ${index}`, feature: false };
          if (!defined.own)
            return {
              name: own ? `${defined.file.split("/")[0]} ${own}` : defined.file,
              feature: false,
            };
          return { name: defined.file, feature: setup && !defined.file.startsWith("components/") };
        })(),
      );
    return names.get(index);
  };
}

/**
 * Runs `act` as one window and returns its work by source: `timer <file>`, `update <component>` and the like. A
 * component that is no feature's is named with the nearest feature's component above it, as
 * `reka-ui SplitterGroup in shell/PlayerComposition.vue`.
 */
async function measured(cdp, origin, act) {
  await value(cdp, TRACK(false));
  await value(cdp, "(window.__workSources.counts.clear(), window.__workSources.on = true)");
  try {
    await value(cdp, PROBE);
    await act();
  } finally {
    await value(cdp, "(window.__workSources.on = false, window.__workSources.probeNode = null)");
  }
  await value(cdp, TRACK(true));
  const counted = await value(cdp, "[...window.__workSources.counts]");
  const scripts = new Map();
  const off = cdp.on("Debugger.scriptParsed", ({ scriptId, url }) => scripts.set(scriptId, url));
  await cdp.call("Debugger.enable");
  await cdp.call("Debugger.disable");
  off();
  const map = sourceMaps(origin);
  const named = componentNames(cdp, map, scripts);
  const work = {};
  for (const [key, count] of counted) {
    const [kind, detail] = key.split(/\n(.*)/su);
    let source;
    if (kind === "update" || kind === "mount") {
      const [self, ...above] = detail.split(",").map(Number);
      const { name, feature } = await named(self);
      let owner = null;
      for (const index of feature ? [] : above) {
        const ancestor = await named(index);
        if (ancestor.feature) {
          owner = ancestor.name;
          break;
        }
      }
      source = `${kind} ${name}${owner === null ? "" : ` in ${owner}`}`;
    } else if (kind === "message") source = detail;
    else
      source = `${{ setInterval: "interval", requestAnimationFrame: "frame", requestIdleCallback: "idle", observer: "observer" }[kind] ?? "timer"} ${await askedBy(detail, map)}`;
    work[source] = (work[source] ?? 0) + count;
  }
  return work;
}

/**
 * The sources outside `list` or over its bound, and those under the least `least` asks of them, as lines; none when
 * the window kept to its list. The least is a control: a count the window must reach, so that a counter that stopped
 * counting (a Vue that no longer runs the hooks, a timer not wrapped) fails rather than passes.
 */
function overList(name, work, list, least = {}) {
  const lines = [];
  for (const [source, count] of Object.entries(work).sort()) {
    const row = list[source];
    if (row === undefined)
      lines.push(`${name}: ${source} ran ${count} times and is not in the list`);
    else if (count > (row.most ?? row))
      lines.push(
        `${name}: ${source} ran ${count} times, over its bound of ${row.most ?? row}${row.owner ? `, a row of ${row.owner}` : ""}`,
      );
  }
  for (const [source, count] of Object.entries(least))
    if ((work[source] ?? 0) < count)
      lines.push(
        `${name}: ${source} ran ${work[source] ?? 0} times, under its least of ${count}${list[source]?.owner ? `, a row of ${list[source].owner}` : ""}`,
      );
  return lines;
}

function checked(windows, lists, least) {
  const failures = Object.entries(windows).flatMap(([name, work]) =>
    overList(name, work, lists[name], least[name]),
  );
  if (failures.length === 0) return windows;
  const table = Object.entries(windows)
    .map(
      ([name, work]) =>
        `${name}:\n${Object.entries(work)
          .sort()
          .map(([source, count]) => `  ${source}: ${count}`)
          .join("\n")}`,
    )
    .join("\n");
  throw new Error(`${failures.join("\n")}\nThe work counted:\n${table}`);
}

/** A touch held 120 ms at `point`, as a finger's. */
async function touch(cdp, { x, y }) {
  await cdp.call("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
  await delay(120);
  await cdp.call("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
}

/**
 * Touches `point`, by default the choice `label`'s centre once it is still, and waits until the question with `next`
 * among its choices shows.
 */
async function answer(cdp, label, next, point = null) {
  await touch(cdp, point ?? (await pressPoint(cdp, choice(label))));
  await waitFor(cdp, `!!${choice(next)}`, 10_000, `No question after ${label}`);
}

/** A phone's size with touch, the counter installed and `work-sources` started at its first question. */
async function started(cdp, origin, run) {
  const counter = await addInitScript(cdp, COUNTER);
  await cdp.call("Emulation.setDeviceMetricsOverride", {
    width: 392,
    height: 745,
    deviceScaleFactor: 1,
    mobile: true,
  });
  await cdp.call("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 1 });
  try {
    await navigate(cdp, `${origin}/player/?package=${PACKAGE}`);
    await waitFor(cdp, "!!document.querySelector('[data-session-start]')", 15_000, "No Start");
    await touch(cdp, await pressPoint(cdp, "document.querySelector('[data-session-start]')"));
    await waitFor(cdp, `!!${choice("Left")}`, 15_000, "No first question");
    await waitFor(cdp, "!!document.querySelector('[data-permanent-button]')", 5_000, "No Ping");
    await delay(1_500);
    return await run();
  } finally {
    await cdp.call("Emulation.setTouchEmulationEnabled", { enabled: false });
    await cdp.call("Emulation.clearDeviceMetricsOverride");
    await removeInitScript(cdp, counter);
  }
}

const PLAYING = "[...window.__workSources.media].some((m) => !m.paused && m.currentTime > 0)";
const SHOWN = `({
  visible: document.visibilityState,
  question: [...document.querySelectorAll('[data-foreground-controls] button')].map((b) => b.textContent.trim()),
  timer: document.querySelector('.timer-display')?.textContent.trim() ?? null,
  ping: !!document.querySelector('[data-permanent-button]'),
  sound: ${PLAYING},
})`;

/**
 * The Playroom left alone for `REST_MS`, before and after showing what `expected` gives, its timer counting. A loop
 * pauses for a moment at the end of each pass, so an expected sound is waited for, not read once.
 */
async function rest(cdp, origin, name, expected) {
  const sounding = () =>
    expected.sound && waitFor(cdp, PLAYING, 2_000, `${name}: no sound playing`);
  await sounding();
  const before = await value(cdp, SHOWN);
  const work = await measured(cdp, origin, () => delay(REST_MS));
  await sounding();
  const after = await value(cdp, SHOWN);
  for (const shown of [before, after])
    if (
      shown.visible !== "visible" ||
      !shown.ping ||
      shown.question.join() !== expected.question.join() ||
      (shown.timer !== null) !== expected.timer ||
      shown.sound !== expected.sound
    )
      throw new Error(`${name}: the page was not at rest as set: ${JSON.stringify(shown)}`);
  if (expected.timer && before.timer === after.timer)
    throw new Error(`${name}: the timer did not count: ${before.timer}`);
  return work;
}

/**
 * The Playroom at rest for six seconds with a question open, and again with a refused typed answer's notice showing; a
 * choice touched at a phone's size with touch emulated, from the touch to `AFTER_REPLY_MS` after the next question
 * shows; then at rest for six seconds each with a timer showing and with a looping sound playing beside the timer. Each
 * window's work keeps to its list in `RESTING` or `TAP`.
 */
export async function playroomWorkScenario(cdp, origin) {
  return started(cdp, origin, async () => {
    const windows = {};
    const question = { question: ["Left", "Right"], timer: false, sound: false };
    windows.question = await rest(cdp, origin, "question", question);
    const field = "document.querySelector('[data-composer-input]')";
    const notice = "!!document.querySelector('.composer-notice')";
    await touch(cdp, await pressPoint(cdp, field));
    await insertText(cdp, "Up");
    await touch(cdp, await pressPoint(cdp, "document.querySelector('.composer-send')"));
    await waitFor(cdp, notice, 5_000, "No notice for a typed answer that matches no choice");
    await delay(1_500);
    windows.notice = await rest(cdp, origin, "notice", question);
    if (!(await value(cdp, notice))) throw new Error("notice: the notice went during the window");
    // Back as before: the text gone, the notice gone with a touch on the Stage, which also takes the focus away.
    await key(cdp, "a", { modifiers: 2, commands: ["selectAll"] });
    await key(cdp, "Backspace");
    await touch(cdp, { x: 196, y: 160 });
    await waitFor(
      cdp,
      `!${notice} && ${field}.value === ''`,
      5_000,
      "The notice or the text stayed",
    );
    await delay(1_500);
    // Found before the window: finding it waits for animation frames of the smoke's own.
    const point = await pressPoint(cdp, choice("Left"));
    windows.tap = await measured(cdp, origin, async () => {
      await answer(cdp, "Left", "Timer", point);
      await delay(AFTER_REPLY_MS);
    });
    await answer(cdp, "Timer", "Sound");
    await delay(1_500);
    windows.timer = await rest(cdp, origin, "timer", {
      question: ["Sound", "Stay"],
      timer: true,
      sound: false,
    });
    await answer(cdp, "Sound", "End");
    await waitFor(cdp, PLAYING, 10_000, "No sound playing");
    await delay(1_500);
    windows.sound = await rest(cdp, origin, "sound", {
      question: ["End", "Again"],
      timer: true,
      sound: true,
    });
    return checked(windows, { ...RESTING, tap: TAP }, { ...RESTING_LEAST, tap: TAP_LEAST });
  });
}
