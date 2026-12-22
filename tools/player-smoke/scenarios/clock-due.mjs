// When the Playroom observes time while sound plays (#6744), on `clock-due`: a looping sound with nothing due, a sound
// with two cues and a finish beside it, a timer beside it, and a range repeating silently beside it. Each window counts
// the observations the page asks the engine Worker for (`observeTime`, `observeInput`, catch-up's tasks) and returns
// them with when they were asked. Expected, from the claim: no observation while only the loop plays; each other one
// at something due (a keep's moment, a cue, a finish, the timer's expiry); the cues in order; the range restarting at
// its end, never more than 150 ms past it.
import {
  addInitScript,
  delay,
  navigate,
  physicalClickOn,
  picture,
  removeInitScript,
  setViewport,
  value,
  waitFor,
} from "../driver.mjs";
import { messages } from "./generated-package.mjs";

const PACKAGE = "clock-due";
const OBSERVING = ["observeTime", "observeInput", "beginCatchUp", "stepCatchUp"];

// Counts each request the page posts to a Worker or a port whose op observes time, with its time; keeps each media
// element the page plays.
const COUNTER = `(() => {
  const state = { from: null, asked: [], media: new Set() };
  Object.defineProperty(window, "__clockDue", { value: state });
  const ops = new Set(${JSON.stringify(OBSERVING)});
  for (const Kind of [Worker, MessagePort]) {
    const post = Kind.prototype.postMessage;
    Kind.prototype.postMessage = function (message, ...rest) {
      if (state.from !== null && message?.kind === "request" && ops.has(message.op))
        state.asked.push([message.op, Math.round(performance.now() - state.from)]);
      return post.call(this, message, ...rest);
    };
  }
  const play = HTMLMediaElement.prototype.play;
  HTMLMediaElement.prototype.play = function (...args) {
    state.media.add(this);
    return play.apply(this, args);
  };
})()`;

const PLAYING = "[...window.__clockDue.media].some((m) => !m.paused && m.currentTime > 0)";
const RANGE = `[...window.__clockDue.media].find((m) => m.src.endsWith("cues.wav") && !m.paused)`;
const CUES = `[...window.__clockDue.media].find((m) => m.src.endsWith("cues.wav"))`;
const BUBBLES = "[...document.querySelectorAll('.transcript-entry [data-slot=bubble]')]";
const RANGE_PLAYING = `!!${RANGE}`;
const choice = (label) =>
  `[...document.querySelectorAll('[data-foreground-controls] button')].find((b) => b.textContent.trim() === ${JSON.stringify(label)})`;

/** Runs `act` as one window: the observations asked meanwhile, each as `[op, ms from the window's start]`. */
async function counted(cdp, act) {
  await value(
    cdp,
    "(window.__clockDue.asked = [], window.__clockDue.from = performance.now(), true)",
  );
  try {
    await act();
  } finally {
    await value(cdp, "window.__clockDue.from = null");
  }
  return value(cdp, "window.__clockDue.asked");
}

/** Clicks the choice `label` and waits until the question with `next` among its choices shows. */
async function answer(cdp, label, next) {
  // A message that arrives moves the question while its entrance plays: the click waits for it to finish.
  await delay(800);
  await physicalClickOn(cdp, choice(label));
  try {
    await waitFor(cdp, `!!${choice(next)}`, 10_000, `No question after ${label}`);
  } catch (error) {
    await picture(cdp, `clock-due-after-${label}`);
    const shown = await value(
      cdp,
      `({ question: [...document.querySelectorAll('[data-foreground-controls] button')].map((b) => b.textContent.trim()),
          messages: [...document.querySelectorAll('.transcript-entry')].slice(-4).map((e) => e.textContent.trim()) })`,
    );
    throw new Error(`${error.message}: ${JSON.stringify(shown)}`);
  }
}

/** Waits until a transcript message holds `text`: each text waited for is said once, and a question may follow it. */
const said = (cdp, text, ms) =>
  waitFor(
    cdp,
    `[...document.querySelectorAll('.transcript-entry [data-slot=bubble]')].some((b) => b.textContent.includes(${JSON.stringify(text)}))`,
    ms,
    `No "${text}"`,
  );

export async function clockDueScenario(cdp, origin) {
  const counter = await addInitScript(cdp, COUNTER);
  // A window tall enough for the transcript and the question both: a short one keeps the choices under the composer.
  await setViewport(cdp, 1280, 900);
  try {
    await navigate(cdp, `${origin}/player/?package=${PACKAGE}`);
    await waitFor(cdp, "!!document.querySelector('[data-session-start]')", 15_000, "No Start");
    await physicalClickOn(cdp, "document.querySelector('[data-session-start]')");
    await waitFor(cdp, `!!${choice("Loop")}`, 15_000, "No first question");
    await answer(cdp, "Loop", "Cues");
    await waitFor(cdp, PLAYING, 10_000, "No sound playing");
    await delay(1_500);
    const windows = {};
    // A loop plays and a question waits: nothing is due.
    windows.loop = await counted(cdp, () => delay(3_000));
    windows.cues = await counted(cdp, async () => {
      await answer(cdp, "Cues", "Timer");
      // Each cue shows before the sound's own progress reaches the next cue or its end, measured on its element, so a
      // late wake fails it and a slow machine does not.
      const next = { "Half a second.": 1, "One second.": 1.5 };
      for (const until = Date.now() + 5_000; ; await delay(20)) {
        const [at, ended, shown] = await value(
          cdp,
          `(() => { const m = ${CUES}; return [m?.currentTime ?? 0, m?.ended ?? false, ${BUBBLES}.map((b) => b.textContent)]; })()`,
        );
        for (const [cue, nextS] of Object.entries(next))
          if ((ended || at >= nextS) && !shown.some((text) => text.includes(cue)))
            throw new Error(`"${cue}" had not shown when the sound reached ${at} s`);
        if (shown.some((text) => text.includes("Finished."))) break;
        if (Date.now() > until) throw new Error('No "Finished."');
      }
    });
    const shown = (await messages(cdp)).filter((text) =>
      ["Half a second.", "One second.", "Finished."].some((cue) => text.includes(cue)),
    );
    if (shown.join("|") !== "Half a second.|One second.|Finished.")
      throw new Error(`The cues showed out of order: ${JSON.stringify(shown)}`);
    windows.timer = await counted(cdp, async () => {
      await answer(cdp, "Timer", "Range");
      await said(cdp, "Timer done.", 5_000);
    });
    // A range ending before its source's end repeats with no event: the device's own pass end restarts it. The range's
    // element is read every 20 ms; it never plays far past the range's end (0.7 s), and it starts a pass again.
    await answer(cdp, "Range", "End");
    await waitFor(cdp, RANGE_PLAYING, 10_000, "The range does not play");
    const positions = [];
    windows.range = await counted(cdp, async () => {
      for (let at = 0; at < 2_500; at += 20) {
        positions.push(await value(cdp, `${RANGE}?.currentTime ?? null`));
        await delay(20);
      }
    });
    // Only measured positions count: a missing element (`null`) is no drop to zero.
    const measured = positions.filter((position) => position !== null);
    const restarts = measured.filter((now, index) => index > 0 && now < measured[index - 1]).length;
    const furthest = Math.max(...measured);
    if (restarts < 3 || !(furthest < 0.85))
      throw new Error(`The range played to ${furthest} s, restarting ${restarts} times in 2.5 s`);
    windows.rangeFurthest = furthest;
    return windows;
  } finally {
    await cdp.call("Emulation.clearDeviceMetricsOverride");
    await removeInitScript(cdp, counter);
  }
}
