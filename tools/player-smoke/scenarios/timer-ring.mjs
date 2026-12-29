// The browser smoke's timer ring steps (#7145), taking the driver's `cdp`, on a copy of `page-timed` with
// `TIMER_RING_FILES` over it: a five-second timer, then a twenty-minute one and a minute one beside it, each started by
// its button. The ring moves in steps of one pixel of its travel, at most 30 a second and at least one a second, sampled
// from the scene clock; the minute one, entering beside another, between those bounds.
// The five-second ring is judged by the frames the page ran, not by a count of steps in a window, which a loaded worker
// starves of frames (#7553): it steps in each frame a step after its last one, and in none sooner.
// Between them the timer region renders nothing: its transition group, rendered again, adds and removes a clone of a
// timer to read its move class (#7145).
// At the end, at the smallest timer size and beside a nine-hour timer, no timer's digits reach its ring's track (#7253).
import { clickLabelled, navigate, value, waitFor } from "../driver.mjs";

export const TIMER_RING_FILES = {
  "main.tease": `speaker guide {
    title: "Guide"
}
speaker guide
say "Ready.", instant
let first = askChoice "Short", "Skip"
let short = timer async 5 s "Short"
let second = askChoice "Long", "End"
let long = timer async 1200 s "Long warm up, then hold the position"
let third = askChoice "Minute", "End"
let minute = timer async 60 s "Minute"
let fourth = askChoice "Hour", "End"
let hour = timer async 9 h "Hour"
let fifth = askChoice "End", "Stay"
exit
`,
};
// Each change of a ring's arc, and each child added to or removed from the timer region, counted; on each arc its
// shortest step, in its drawing's units. Each animation frame the page runs, by its time, and the frames in which the
// five-second ring stepped: a frame's callbacks run before the arc changes they cause are observed.
const COUNT = `(() => {
  window.__ringChanges = 0;
  window.__regionChanges = 0;
  window.__frames = [];
  window.__shortSteps = [];
  const frame = window.requestAnimationFrame.bind(window);
  window.requestAnimationFrame = (callback) => frame((frameMs) => {
    if (window.__frames.at(-1) !== frameMs) window.__frames.push(frameMs);
    callback(frameMs);
  });
  new MutationObserver((records) => {
    for (const { type, target } of records) {
      if (type === 'attributes' && target.matches?.('.timer-arc')) {
        window.__ringChanges++;
        const short = target.closest('.timer-display')?.getAttribute('aria-label')?.startsWith('Short');
        if (short && window.__shortSteps.at(-1) !== window.__frames.at(-1)) window.__shortSteps.push(window.__frames.at(-1));
        const arc = parseFloat(target.getAttribute('stroke-dasharray'));
        if (arc > target.__arc) target.__step = Math.min(target.__step ?? Infinity, arc - target.__arc);
        target.__arc = arc;
      }
      if (type === 'childList' && target.matches?.('.timer-region')) window.__regionChanges++;
    }
  }).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['stroke-dasharray'] });
})()`;
const WINDOW_MS = 2000;
// At 1440 x 900 the five-second timer's ring steps 30 times a second, its next step due 1 ms short of 1/30 s after its
// last (`periodicGapMs`). A frame that late or later must step, the window's start standing for a step before it; one
// less than 25 ms after the last step, the next frame, must not. A window is judged where it holds 10 steps or due
// frames: a quiet worker gives about 60, a loaded one 12 to 38 (#7553).
const SHORT = { dueMs: 1000 / 30 - 1, aheadMs: 25, judged: 10 };
// The twenty-minute one steps once a second (2 a window).
const LONG_MOST = 3;
// Plays of the whole scenario where one could not be judged, or the minute step came out over its bound, which a loaded
// worker's late wakes cause (1.15 px in 7 of 60 plays at four at once, #7553).
const PLAYS = 3;
// The minute ring's shortest step in CSS pixels of its box (100 units of its drawing): one, and up to a frame's travel
// more (0.1 px at this size), as each frame draws its own time's place (#7278).
const MINUTE_STEP = `(() => {
  const display = [...document.querySelectorAll('.timer-display')].find((t) => t.getAttribute('aria-label')?.startsWith('Minute'));
  return (display.querySelector('.timer-arc').__step * display.querySelector('.timer-ring').offsetWidth) / 100;
})()`;
// Per timer shown, its digits' text and an estimate of their room: the CSS pixels from the farthest corner of their
// ink's box to the track's inner edge, each digit taken as an eight, whose ink is wide.
const DIGITS_CLEAR = `[...document.querySelectorAll('.timer-display')].map((display) => {
  const time = display.querySelector('.timer-time');
  const range = document.createRange();
  range.selectNodeContents(time);
  const text = range.getBoundingClientRect();
  const style = getComputedStyle(time);
  const context = document.createElement('canvas').getContext('2d');
  // The font shorthand reads empty beside \`font-variant-numeric\`.
  context.font = [style.fontWeight, style.fontSize, style.fontFamily].join(' ');
  context.letterSpacing = style.letterSpacing;
  const ink = context.measureText(time.textContent.replace(/[0-9]/g, '8'));
  const drawn = parseFloat(style.scale) || 1;
  const baseline = text.top + ink.fontBoundingBoxAscent * drawn;
  const ring = display.querySelector('.timer-ring').getBoundingClientRect();
  const track = display.querySelector('.timer-track');
  const inner = ((track.r.baseVal.value - parseFloat(getComputedStyle(track).strokeWidth) / 2) / 100) * ring.width;
  const across = Math.max(
    Math.abs(text.left - ink.actualBoundingBoxLeft * drawn - ring.left - ring.width / 2),
    Math.abs(text.left + ink.actualBoundingBoxRight * drawn - ring.left - ring.width / 2),
  );
  const down = Math.max(
    Math.abs(baseline - ink.actualBoundingBoxAscent * drawn - ring.top - ring.height / 2),
    Math.abs(baseline + ink.actualBoundingBoxDescent * drawn - ring.top - ring.height / 2),
  );
  return { digits: time.textContent, clear: inner - Math.hypot(across, down) };
})`;
/** Whether the minute ring's shortest step, in CSS pixels, is one pixel at the first frame it is due. */
export const minuteStepFits = (px) => px > 0.99 && px < 1.1;

/**
 * The five-second ring's steps in a window from `fromMs` to `toMs`, judged by `frames`, the times of the frames the page
 * ran, and `steps`, those in which it stepped: the frames in the window that came `SHORT.dueMs` or more after its last
 * step, or the window's start where it has none, without stepping (`stalls`), the steps less than `SHORT.aheadMs` after
 * the last (`ahead`), and how many frames were judged (each step, and each stall).
 */
export function judgeSteps(frames, steps, fromMs, toMs) {
  const stepped = new Set(steps);
  const verdict = { stalls: [], ahead: [], judged: 0, frames: 0, longestGapMs: 0 };
  let last;
  let previous;
  for (const frameMs of frames.filter((ms) => ms <= toMs)) {
    const inWindow = frameMs >= fromMs;
    if (inWindow) {
      verdict.frames++;
      if (previous !== undefined)
        verdict.longestGapMs = Math.max(verdict.longestGapMs, frameMs - previous);
    }
    previous = frameMs;
    if (stepped.has(frameMs)) {
      if (inWindow && last !== undefined && frameMs - last < SHORT.aheadMs)
        verdict.ahead.push(frameMs);
      if (inWindow) verdict.judged++;
      last = frameMs;
    } else if (inWindow && frameMs - (last ?? fromMs) >= SHORT.dueMs) {
      verdict.stalls.push(frameMs);
      verdict.judged++;
    }
  }
  return verdict;
}

async function choose(cdp, label) {
  const offered = `[...document.querySelectorAll('[data-foreground-controls] button')].some((b) => b.textContent.trim() === '${label}')`;
  await waitFor(cdp, offered, 15_000, `No ${label}`);
  await clickLabelled(cdp, label, "[data-foreground-controls] button");
}

/**
 * The ring's and the region's changes in `WINDOW_MS` from 0.5 s after timer `name`, started by `label`, shows; for the
 * five-second one (`Short`), its steps judged by frames.
 */
async function changes(cdp, label, name) {
  await choose(cdp, label);
  await waitFor(
    cdp,
    `[...document.querySelectorAll('.timer-display')].some((t) => t.getAttribute('aria-label')?.startsWith('${name}'))`,
    8_000,
    `No ${name} timer`,
  );
  await new Promise((resolve) => setTimeout(resolve, 500));
  const counts = "[window.__ringChanges, window.__regionChanges, performance.now()]";
  const [ring, region, fromMs] = await value(cdp, counts);
  await new Promise((resolve) => setTimeout(resolve, WINDOW_MS));
  const [ringAfter, regionAfter, toMs] = await value(cdp, counts);
  const changed = { ring: ringAfter - ring, region: regionAfter - region };
  if (name !== "Short") return changed;
  const [frames, steps] = await value(cdp, "[window.__frames, window.__shortSteps]");
  return { ...changed, steps: judgeSteps(frames, steps, fromMs, toMs) };
}

/** The digits of the twenty-minute, the minute and a nine-hour timer at 96 px, each with its clearance to the track. */
async function digitsAtSmallest(cdp) {
  await choose(cdp, "Hour");
  await cdp.call("Emulation.setDeviceMetricsOverride", {
    width: 360,
    height: 667,
    deviceScaleFactor: 1,
    mobile: true,
  });
  await waitFor(
    cdp,
    `(() => {
      const timers = [...document.querySelectorAll('.timer-display')];
      return timers.length === 3 && timers.every((t) => t.offsetWidth === 96 && !t.getAnimations().length);
    })()`,
    8_000,
    "No three timers at 96 px",
  );
  return value(cdp, DIGITS_CLEAR);
}

/** One play: the three timers' windows, the minute ring's shortest step, and the digits' room at the smallest size. */
async function play(cdp, origin) {
  await cdp.call("Emulation.setDeviceMetricsOverride", {
    width: 1440,
    height: 900,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await navigate(cdp, `${origin}/player/?package=page-timed`);
  await waitFor(
    cdp,
    "!!document.querySelector('[data-session-activation] button')",
    15_000,
    "No Start",
  );
  await value(
    cdp,
    `(${COUNT}, document.querySelector('[data-session-activation] button').click(), 0)`,
  );
  const short = await changes(cdp, "Short", "Short");
  await new Promise((resolve) => setTimeout(resolve, 3000));
  const long = await changes(cdp, "Long", "Long");
  const minute = await changes(cdp, "Minute", "Minute");
  const minuteStep = await value(cdp, MINUTE_STEP);
  return { short, long, minute, minuteStep, digits: await digitsAtSmallest(cdp) };
}

/**
 * Fails at once where the five-second ring stalls or steps ahead, the twenty-minute one steps other than once to
 * `LONG_MOST` times in a window, the minute one steps by under a pixel, the region's children change, or digits reach
 * their ring's track; plays again, up to `PLAYS` plays, where a play could not be judged or its minute step was over.
 */
export async function timerRingScenario(cdp, origin) {
  const unjudged = [];
  try {
    for (let k = 1; k <= PLAYS; k++) {
      const { short, long, minute, minuteStep, digits } = await play(cdp, origin);
      const { stalls, ahead, judged, frames, longestGapMs } = short.steps;
      if (
        stalls.length + ahead.length > 0 ||
        long.ring < 1 ||
        long.ring > LONG_MOST ||
        minuteStep <= 0.99 ||
        short.region + long.region + minute.region > 0
      )
        throw new Error(
          `The 5 s ring did not step in ${stalls.length} frames ${Math.round(SHORT.dueMs)} ms or more after its last step and stepped ${ahead.length} times less than ${SHORT.aheadMs} ms after it (none); in ${WINDOW_MS} ms the 1200 s one stepped ${long.ring} times (1 to ${LONG_MOST}); a 60 s one's shortest step was ${minuteStep} px (1 to 1.1); the region's children changed ${short.region}, ${long.region} and ${minute.region} times (none)`,
        );
      const over = digits.filter(({ clear }) => clear <= 0);
      if (over.length > 0)
        throw new Error(
          `At 96 px the estimated ink box of these digits reaches the ring's track: ${over.map((t) => `${t.digits} by ${-t.clear.toFixed(1)} px`).join(", ")}`,
        );
      if (judged >= SHORT.judged && minuteStepFits(minuteStep))
        return { short, long, minute, minuteStep, digits, plays: k };
      unjudged.push(
        `play ${k}: ${judged} of the 5 s ring's frames judged (${SHORT.judged} needed) of ${frames} the page ran in ${WINDOW_MS} ms, the longest ${Math.round(longestGapMs)} ms apart; the 60 s ring's shortest step ${minuteStep} px (1 to 1.1)`,
      );
    }
    throw new Error(`Could not judge the rings in ${PLAYS} plays: ${unjudged.join("; ")}`);
  } finally {
    await cdp.call("Emulation.clearDeviceMetricsOverride");
  }
}
