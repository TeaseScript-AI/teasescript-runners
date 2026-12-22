// The browser smoke's timer ring steps (#7145), taking the driver's `cdp`, on a copy of `page-timed` with
// `TIMER_RING_FILES` over it: a five-second timer, then a ten-minute one and a minute one beside it, each started by its
// button. The ring moves in steps of one pixel of its travel, at most 30 a second and at least one a second, sampled
// from the scene clock; the minute one, entering beside another, between those bounds.
// Between them the timer region renders nothing: its transition group, rendered again, adds and removes a clone of a
// timer to read its move class (#7145).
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
let long = timer async 600 s "Long"
let third = askChoice "Minute", "End"
let minute = timer async 60 s "Minute"
let fourth = askChoice "End", "Stay"
exit
`,
};
// Each change of a ring's arc, and each child added to or removed from the timer region, counted; on each arc its
// shortest step, in its drawing's units.
const COUNT = `(() => {
  window.__ringChanges = 0;
  window.__regionChanges = 0;
  new MutationObserver((records) => {
    for (const { type, target } of records) {
      if (type === 'attributes' && target.matches?.('.timer-arc')) {
        window.__ringChanges++;
        const arc = parseFloat(target.getAttribute('stroke-dasharray'));
        if (arc > target.__arc) target.__step = Math.min(target.__step ?? Infinity, arc - target.__arc);
        target.__arc = arc;
      }
      if (type === 'childList' && target.matches?.('.timer-region')) window.__regionChanges++;
    }
  }).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['stroke-dasharray'] });
})()`;
const WINDOW_MS = 2000;
// Per window, at 1440 x 900 (a 128 px ring): the five-second timer's ring steps every 34 ms (59 a window), far more often
// than the 250 ms the digits alone need (8); the ten-minute one's once a second (2).
const SHORT = { least: 40, most: 61 };
const LONG_MOST = 3;
// The minute ring's shortest step in CSS pixels of its box (100 units of its drawing): one, and up to a frame's travel
// more (0.1 px at this size), as each frame draws its own time's place (#7278).
const MINUTE_STEP = `(() => {
  const display = [...document.querySelectorAll('.timer-display')].find((t) => t.getAttribute('aria-label')?.startsWith('Minute'));
  return (display.querySelector('.timer-arc').__step * display.querySelector('.timer-ring').offsetWidth) / 100;
})()`;
/** Whether the minute ring's shortest step, in CSS pixels, is one pixel at the first frame it is due. */
export const minuteStepFits = (px) => px > 0.99 && px < 1.1;

/** The ring's and the region's changes in `WINDOW_MS` from 0.5 s after timer `name`, started by `label`, shows. */
async function changes(cdp, label, name) {
  const offered = `[...document.querySelectorAll('[data-foreground-controls] button')].some((b) => b.textContent.trim() === '${label}')`;
  await waitFor(cdp, offered, 15_000, `No ${label}`);
  await clickLabelled(cdp, label, "[data-foreground-controls] button");
  await waitFor(
    cdp,
    `[...document.querySelectorAll('.timer-display')].some((t) => t.getAttribute('aria-label')?.startsWith('${name}'))`,
    8_000,
    `No ${name} timer`,
  );
  await new Promise((resolve) => setTimeout(resolve, 500));
  const counts = "[window.__ringChanges, window.__regionChanges]";
  const [ring, region] = await value(cdp, counts);
  await new Promise((resolve) => setTimeout(resolve, WINDOW_MS));
  const [ringAfter, regionAfter] = await value(cdp, counts);
  return { ring: ringAfter - ring, region: regionAfter - region };
}

/**
 * A five-second timer's ring steps between `SHORT`'s bounds in a window, a ten-minute one's once to `LONG_MOST` times, a
 * minute one's by one pixel, and the region's children do not change in these windows.
 */
export async function timerRingScenario(cdp, origin) {
  await cdp.call("Emulation.setDeviceMetricsOverride", {
    width: 1440,
    height: 900,
    deviceScaleFactor: 1,
    mobile: false,
  });
  try {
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
    if (
      short.ring < SHORT.least ||
      short.ring > SHORT.most ||
      long.ring < 1 ||
      long.ring > LONG_MOST ||
      !minuteStepFits(minuteStep) ||
      short.region + long.region + minute.region > 0
    )
      throw new Error(
        `In ${WINDOW_MS} ms a ring stepped ${short.ring} times for a 5 s timer (${SHORT.least} to ${SHORT.most}) and ${long.ring} for a 600 s one (1 to ${LONG_MOST}); a 60 s one's shortest step was ${minuteStep} px (1 to 1.1); the region's children changed ${short.region}, ${long.region} and ${minute.region} times (none)`,
      );
    return { short, long, minute, minuteStep };
  } finally {
    await cdp.call("Emulation.clearDeviceMetricsOverride");
  }
}
