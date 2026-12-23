// The browser smoke's Stage photos of another aspect (#7137), taking the driver's `cdp`, on a copy of `page-timed` with
// `PHOTO_ASPECT_FILES` over it: one colour in a portrait and a landscape photo, so that a swap changes the aspect alone.
// Each is too large to be kept decoded (4 bytes a pixel above 16 MiB, STAGE-MEDIA-AND-TIMERS.md), so it decodes when it
// shows and the undecoded pass meets it incomplete.
// The vignette's place and the Stage's aspect are written on their own elements (`usePhotoColour.ts`, `Stage.vue`);
// written at the top, each swap restyled nearly the whole Playroom.
import {
  addInitScript,
  clickLabelled,
  navigate,
  removeInitScript,
  solidPng,
  value,
  waitFor,
} from "../driver.mjs";
import { traced } from "./restyle.mjs";

/**
 * The most elements one style recalculation of a swap may restyle. #7137 measured 82 to 142 in the queue's Chromium
 * with the vignette's place and the aspect written at the top, and 1 or 2 with each on its own element.
 */
const MOST_ELEMENTS = 20;
const SCRIPT = `speaker guide {
    title: "Guide"
}
speaker guide
showImage "images/tall.png"
say "Photos of two aspects follow.", instant
wait 1 s
showButton "Wide"
wait 1 s
showImage "images/wide.png"
wait 1 s
showButton "Tall"
wait 1 s
showImage "images/tall.png"
wait 1 s
showButton "End"
exit
`;
export const PHOTO_ASPECT_FILES = {
  "main.tease": SCRIPT,
  "images/tall.png": solidPng(1680, 2520, [70, 110, 160]),
  "images/wide.png": solidPng(2520, 1680, [70, 110, 160]),
};
const IMAGE = "img.stage-media:not([data-stage-preview])";
// A mark at each change of the Stage image's `src` (the first photo's image comes with its own), with whether the image
// was complete then, and two frames after its load; and the frame's `--media-aspect` at every change of its style.
const MARKS = `(() => {
  const marks = (window.__photoAspect = { swaps: 0, complete: [], aspects: [] });
  const watch = () => {
    new MutationObserver((records) => {
      for (const { target } of records) {
        if (target.matches?.('${IMAGE}')) {
          performance.mark('aspect-start:' + ++marks.swaps);
          marks.complete.push(target.complete);
        }
        if (target.matches?.('.stage-media-frame')) marks.aspects.push(target.style.getPropertyValue('--media-aspect'));
      }
    }).observe(document.body, { subtree: true, attributes: true, attributeFilter: ['src', 'style'] });
    document.addEventListener('load', ({ target }) => {
      if (!target.matches?.('${IMAGE}')) return;
      const swap = marks.swaps;
      requestAnimationFrame(() => requestAnimationFrame(() => performance.mark('aspect-end:' + swap)));
    }, true);
  };
  addEventListener('DOMContentLoaded', watch);
})()`;
// The Stage gets a photo the browser has not decoded, so its image is not complete when its `src` changes.
const UNDECODED = `HTMLImageElement.prototype.decode = function () { return Promise.resolve(); };`;

/** The landscape photo, then the portrait one, each by its button, at a phone's size; traced where `trace`. */
async function swaps(cdp, origin, scripts, trace) {
  const installed = [];
  for (const script of scripts) installed.push(await addInitScript(cdp, script));
  try {
    await cdp.call("Emulation.setDeviceMetricsOverride", {
      width: 393,
      height: 851,
      deviceScaleFactor: 1,
      mobile: true,
    });
    await navigate(cdp, `${origin}/player/?package=page-timed`);
    await waitFor(
      cdp,
      "!!document.querySelector('[data-session-activation] button')",
      15_000,
      "No Start",
    );
    await value(cdp, "(document.querySelector('[data-session-activation] button').click(), 0)");
    const offered = (label) =>
      `[...document.querySelectorAll('[data-foreground-controls] button')].some((button) => button.textContent.trim() === ${JSON.stringify(label)})`;
    const play = async () => {
      for (const label of ["Wide", "Tall"]) {
        await waitFor(cdp, offered(label), 15_000, `No ${label}`);
        await clickLabelled(cdp, label, "[data-foreground-controls] button");
      }
      await waitFor(cdp, offered("End"), 15_000, "No End");
    };
    return trace ? await traced(cdp, play) : await play();
  } finally {
    for (const script of installed) await removeInitScript(cdp, script);
    await cdp.call("Emulation.clearDeviceMetricsOverride");
  }
}

/**
 * A swap between a portrait and a landscape photo, each way: every style recalculation from the image's `src` change to
 * two frames after its load restyles at most `MOST_ELEMENTS` elements, and each swap has one at least. Then, with photos
 * not complete when their `src` changes, the Stage's frame goes from each photo's aspect straight to the next's.
 */
export async function photoAspectScenario(cdp, origin) {
  const events = await swaps(cdp, origin, [MARKS], true);
  const marks = new Map(events.filter((e) => e.name.startsWith("aspect-")).map((e) => [e.name, e]));
  const counts = [];
  for (const swap of [1, 2]) {
    const start = marks.get(`aspect-start:${swap}`);
    const end = marks.get(`aspect-end:${swap}`);
    if (!start || !end) throw new Error(`The trace holds no window of swap ${swap}`);
    counts.push(
      events
        .filter(
          (e) =>
            e.name === "UpdateLayoutTree" &&
            e.pid === start.pid &&
            e.tid === start.tid &&
            e.ts >= start.ts &&
            e.ts <= end.ts &&
            typeof e.args?.elementCount === "number",
        )
        .map((e) => e.args.elementCount),
    );
  }
  if (
    counts.some((swap) => swap.length === 0) ||
    counts.flat().some((count) => count > MOST_ELEMENTS)
  )
    throw new Error(
      `A swap of a photo of another aspect restyled no element, or more than ${MOST_ELEMENTS}: ${JSON.stringify(counts)}`,
    );
  await swaps(cdp, origin, [MARKS, UNDECODED], false);
  const { complete, aspects } = await value(cdp, "window.__photoAspect");
  if (complete.length !== 2 || complete.some(Boolean))
    throw new Error(
      `Each swapped photo must be incomplete when its source changes: ${complete.join(", ")}`,
    );
  // From the first photo's aspect on, each change of the frame's aspect, repeats folded.
  const folded = aspects.map(Number).filter((aspect, index, all) => aspect !== all[index - 1]);
  const steps = folded.slice(folded.findIndex((aspect) => aspect > 0));
  const expected = [600 / 900, 900 / 600, 600 / 900];
  if (
    steps.length !== expected.length ||
    steps.some((aspect, index) => Math.abs(aspect - expected[index]) > 1e-6)
  )
    throw new Error(
      `The Stage's frame did not go from each photo's aspect to the next's: ${aspects.join(", ")}`,
    );
  return { elements: counts, aspects };
}
