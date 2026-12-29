// One notch of the wheel moves the conversation the same distance wherever the pointer is over it: the reading column,
// its left and right margins and the scroll thumb (owner, 2026-12-16, #6920), with one scrollable element in the
// conversation's region. A wheel in lines, as a mouse in Firefox gives, is left to the browser: nothing in the page
// moves the view for it or cancels it, which the case's own pixel notch could not show.
import {
  assertEqual,
  delay,
  evaluate,
  navigate,
  physicalClick,
  setViewport,
  value,
  waitFor,
} from "../driver.mjs";

const VIEW = "document.querySelector('.transcript-scroll')";
/** Where the view starts for the column, margin, edge and thumb comparison: away from both ends. */
const FROM = 600;
const NOTCH = 100;
/** The message across the view's middle, and its top: what a player sees a notch move. */
const SHOWN = `(() => {
  const view = ${VIEW}.getBoundingClientRect();
  const middle = (view.top + Math.min(view.bottom, document.querySelector(".composer-container")?.getBoundingClientRect().top ?? view.bottom)) / 2;
  const row = [...document.querySelectorAll(".transcript-entry")].find((entry) => { const box = entry.getBoundingClientRect(); return box.top <= middle && box.bottom > middle; });
  return row ? { id: row.dataset.messageId, top: row.getBoundingClientRect().top } : null;
})()`;

/**
 * The points, each x at the middle of its band and y at the middle of the view above the composer; the thumb's is taken
 * where the thumb is once the view rests at {@link FROM}.
 */
const POINTS = `(() => {
  const view = ${VIEW}.getBoundingClientRect();
  const column = document.querySelector('.transcript-history').getBoundingClientRect();
  const track = document.querySelector('.transcript [data-slot="scroll-area-scrollbar"]').getBoundingClientRect();
  const y = view.top + Math.min(view.height, track.height) / 2;
  return {
    column: { x: (column.left + column.right) / 2, y },
    leftMargin: { x: (view.left + column.left) / 2, y, width: column.left - view.left },
    rightMargin: { x: (track.right + view.right) / 2, y, width: view.right - track.right },
  };
})()`;
const THUMB = `(() => {
  const thumb = document.querySelector('.transcript [data-slot="scroll-area-thumb"]').getBoundingClientRect();
  const point = { x: (thumb.left + thumb.right) / 2, y: (thumb.top + thumb.bottom) / 2 };
  return { ...point, hit: document.elementFromPoint(point.x, point.y)?.dataset.slot ?? null };
})()`;

async function settle(cdp) {
  let last = null;
  for (let frame = 0, same = 0; frame < 120 && same < 6; frame += 1) {
    await delay(32);
    const top = await value(cdp, `${VIEW}.scrollTop`);
    same = top === last ? same + 1 : 0;
    last = top;
  }
  return last;
}

export async function conversationWheelScenario(cdp, origin) {
  // Wide enough for margins beside the column also with the sidebar open.
  await setViewport(cdp, 1600, 800);
  await navigate(cdp, `${origin}/player/?package=updates`);
  await waitFor(cdp, `!!document.querySelector('[data-session-activation] button')`);
  await physicalClick(cdp, "[data-session-activation] button");
  await waitFor(
    cdp,
    `Number(document.querySelector('.transcript-entry')?.getAttribute('aria-setsize') ?? 0) === 43`,
    8_000,
    "The updates package did not show its messages",
  );
  // The points once the layout rests: a sidebar the page restores open may still be sliding in.
  let points = await value(cdp, POINTS);
  for (let read = 0; read < 20; read += 1) {
    await delay(250);
    const again = await value(cdp, POINTS);
    const rests = JSON.stringify(again) === JSON.stringify(points);
    points = again;
    if (rests) break;
  }
  for (const margin of ["leftMargin", "rightMargin"])
    assertEqual(
      points[margin].width > 16,
      true,
      `The ${margin} is wider than 16 px at 1600 px: ${JSON.stringify(points)}`,
    );
  const scrollable = `[...document.querySelector('.conversation-region').querySelectorAll('*')].filter((element) => {
    const style = getComputedStyle(element);
    return /auto|scroll/.test(style.overflowY) && element.scrollHeight > element.clientHeight + 1;
  }).map((element) => element.classList.contains("transcript-scroll"))`;
  assertEqual(
    JSON.stringify(await value(cdp, scrollable)),
    JSON.stringify([true]),
    "The conversation's region scrolls in one element",
  );
  // From the end, as a player who has not scrolled yet meets it, then again once the rows there are measured: the
  // message in view moves one notch (#6990's final review: rows first measured during the notch cut it short). Last in
  // steps of 4 px, as of a slow trackpad: each stays within the latest region, and together they get out of it.
  for (const [moment, step] of [
    ["fresh", NOTCH],
    ["measured", NOTCH],
    ["slow", 4],
  ]) {
    if (moment !== "fresh") {
      await evaluate(
        cdp,
        `${VIEW}.scrollTo({ top: ${VIEW}.scrollHeight, behavior: "instant" }); return true;`,
      );
      await settle(cdp);
    }
    const before = await value(cdp, SHOWN);
    for (let turned = 0; turned < NOTCH; turned += step) {
      await cdp.call("Input.dispatchMouseEvent", {
        type: "mouseWheel",
        ...points.column,
        deltaX: 0,
        deltaY: -step,
      });
      if (step < NOTCH) await delay(32);
    }
    await settle(cdp);
    const after = await value(
      cdp,
      `(() => { const row = document.querySelector('[data-message-id="${before?.id}"]'); return row ? row.getBoundingClientRect().top : null; })()`,
    );
    assertEqual(
      before !== null && after !== null && after - before.top >= NOTCH - 10,
      true,
      `One notch from the end (${moment}) moved the message in view by ${after === null || before === null ? "?" : after - before.top} px`,
    );
  }
  const moved = {};
  for (const name of [...Object.keys(points), "thumb"]) {
    await evaluate(cdp, `${VIEW}.scrollTo({ top: ${FROM}, behavior: "instant" }); return true;`);
    const from = await settle(cdp);
    const point = name === "thumb" ? await value(cdp, THUMB) : points[name];
    if (name === "thumb")
      assertEqual(
        point.hit,
        "scroll-area-thumb",
        `The thumb's middle is the thumb: ${JSON.stringify(point)}`,
      );
    await cdp.call("Input.dispatchMouseEvent", {
      type: "mouseWheel",
      x: point.x,
      y: point.y,
      deltaX: 0,
      deltaY: -NOTCH,
    });
    moved[name] = from - (await settle(cdp));
    // A notch in lines, which the browser alone scrolls: dispatched to what is under the pointer, it is not cancelled
    // and moves nothing.
    const lines = await value(
      cdp,
      `(() => {
        const top = ${VIEW}.scrollTop;
        const event = new WheelEvent("wheel", { deltaY: -3, deltaMode: WheelEvent.DOM_DELTA_LINE, bubbles: true, cancelable: true, clientX: ${point.x}, clientY: ${point.y} });
        document.elementFromPoint(${point.x}, ${point.y}).dispatchEvent(event);
        return { cancelled: event.defaultPrevented, moved: ${VIEW}.scrollTop - top };
      })()`,
    );
    assertEqual(
      JSON.stringify(lines),
      JSON.stringify({ cancelled: false, moved: 0 }),
      `A line notch over the ${name}`,
    );
  }
  assertEqual(
    moved.column > NOTCH / 2,
    true,
    `One notch over the column moved the conversation: ${JSON.stringify(moved)}`,
  );
  for (const name of ["leftMargin", "rightMargin", "thumb"])
    assertEqual(
      Math.abs(moved[name] - moved.column) <= 1,
      true,
      `One notch over the ${name} moved the conversation as over the column: ${JSON.stringify(moved)}`,
    );
}
