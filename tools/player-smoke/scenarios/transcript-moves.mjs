/*
 * The conversation's moves in the real `Transcript.vue` on the Playroom's Vite configuration. `kept` checks each
 * `MOVES` row outside `SETTLED` at both sampled times, before and after release where the fixture holds a scroll
 * report; `mount`, `removals`, the follow moves and the `DRIVEN` moves have their own checks. Every move's page also
 * keeps `rulesBroken`'s rules. `FIXTURE` is a `String.raw` template: a backtick in it, a comment's included, ends it,
 * and the page then does not mount.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "vite";
import { fileURLToPath } from "node:url";
import { evaluate, focusSeen, key, pressPoint, setViewport, value, waitFor } from "../driver.mjs";
import { watchOpening } from "../page-opening.mjs";
import { withCleanup } from "../stop-record.mjs";
import { FIXTURE } from "./transcript-moves-page.mjs";

/** Whether `state` is where `move` left the view. */
function kept(move, result, state) {
  if (move.startsWith("home"))
    return state.firstRowTop !== null && Math.abs(state.firstRowTop) <= 2;
  if (["growthAbove", "prependBehindFlush"].includes(move) || move.startsWith("reader"))
    return state.tracked !== null && Math.abs(state.tracked - result.expected) <= 2;
  if (move === "resize")
    return (
      state.reading?.id === result.before?.reading?.id &&
      Math.abs(state.reading.top - result.before.reading.top) <= 2
    );
  return state.end;
}
const REMOVALS_SHOWN = {
  grown: [41, []],
  first: [40, ["row-40"]],
  away: [40, ["row-40"]],
  removedBoth: [39, ["row-0", "row-40"]],
  home: [39, ["row-0", "row-40"]],
  end: [39, ["row-0", "row-40"]],
};
/**
 * What the `removals` move missed: at every sample no Vue error; the grown message at the end, the view away before the
 * second removal, then after a resize Home at the top with `row-1` first and End at the end.
 */
function removalsMissed(result) {
  const { grown, away, home, end } = result;
  const misses = [];
  for (const [name, [rows, gone]] of Object.entries(REMOVALS_SHOWN)) {
    const state = result[name];
    if (state.rows !== String(rows) || state.ids.some((id) => gone.includes(id)))
      misses.push(
        `${rows} rows${gone.length > 0 ? ` without ${gone.join(" or ")}` : ""} at ${name}`,
      );
    if (state.errors.length > 0) misses.push(`no Vue error by ${name}`);
  }
  if (!(grown.end && grown.height > 600))
    misses.push("the last message grown past 600 px at the end");
  if (!(!away.end && away.shown))
    misses.push("the view away from the end with Return to latest shown");
  if (!(Math.abs(home.firstRowTop) <= 2 && !home.end && home.first === "row-1"))
    misses.push("Home with row-1, in the first position, at the top of the resized view");
  if (!(end.viewport === 700 && end.end && !end.shown))
    misses.push("End at the end of the resized view with Return to latest hidden");
  return misses;
}
const SETTLED = new Map([
  [
    "burstMount",
    {
      query: "?view=320&rows=41&rowHeight=45",
      viewport: 320,
      setup: "mount",
      mounted: { count: 41, first: "row-0", rowHeight: 45 },
    },
  ],
  [
    "burstEnd",
    {
      query: "?view=320&rows=1&rowHeight=45",
      viewport: 320,
      setup: "append",
      mounted: { count: 1, first: "row-0", rowHeight: 45 },
      appended: { count: 40, first: "burst-0", rowHeight: 45 },
    },
  ],
  [
    "tallMount",
    {
      query: "?view=320&lines=30",
      viewport: 320,
      setup: "mount",
      mounted: { count: 1, first: "tall" },
    },
  ],
  [
    "tallEnd",
    {
      query: "?view=320&lines=30",
      viewport: 320,
      setup: "scroll",
      mounted: { count: 1, first: "tall" },
    },
  ],
]);
/** The moves whose premise is a scroll report held until after the move: the fixture must have held one. */
const HELD = new Set([
  "homeHeldReport",
  "readerAppend",
  "readerResize",
  "readerInset",
  "readerPrepend",
]);
const MOVES = [
  "home",
  "homeAfterScroll",
  "homeHeldReport",
  "resize",
  "end",
  "returnToLatest",
  "atEnd",
  "glide",
  "mount",
  "burstMount",
  "burstEnd",
  "tallMount",
  "tallEnd",
  "readerAppend",
  "readerResize",
  "readerInset",
  "readerPrepend",
  "readerPrependNearTop",
  "growthAbove",
  "prependBehindFlush",
  "removalRegroups",
  "removalRegroupsProse",
  "removalRegroupsSameHeight",
  "removalDrawnInPlace",
  "manualReturnGlides",
  "followGrowth",
  "followGrowthReduce",
  "removals",
  "pageUpAfterBurst",
  "wheelAfterBurst",
  "wheelToMeasuredRow",
  "wheelWithBurst",
  "keyInterference",
  "keyLimits",
  "keysByPreference",
  "estimatedFit",
  "clearanceFirst",
  "awayNearEndGrows",
  "restsNearEnd",
  "stationaryTouch",
  "thumbPresses",
  "readerDecision",
  "readerKeyLanding",
  "selectionBound",
];
// The moves Node drives with checks of their own; the fixture's `run` plays every other one.
const DRIVEN = new Set([
  "pageUpAfterBurst",
  "wheelAfterBurst",
  "wheelToMeasuredRow",
  "wheelWithBurst",
  "keyInterference",
  "keyLimits",
  "keysByPreference",
  "removalDrawnInPlace",
  "manualReturnGlides",
  "estimatedFit",
  "clearanceFirst",
  "awayNearEndGrows",
  "restsNearEnd",
  "stationaryTouch",
  "thumbPresses",
  "readerDecision",
  "readerKeyLanding",
  "selectionBound",
]);
// The moves played with motion, those of a key's smooth scroll among them; every other one, `followGrowthReduce` among
// them, has reduced motion, and `keysByPreference` sets both itself.
const MOTION = new Set([
  "glide",
  "growthAbove",
  "followGrowth",
  "removalDrawnInPlace",
  "manualReturnGlides",
  "pageUpAfterBurst",
  "keyInterference",
  "keyLimits",
  "readerDecision",
  "readerKeyLanding",
]);
/**
 * What a follow move missed: following, the view ends at the end with the tracked row moved by the change. With
 * motion it is drawn first where it was, at most half the change away, then glides; with reduced motion it is at its
 * new place from the first frame and nothing glides.
 */
function followMissed(move, result) {
  const { expected, grew, motion, after } = result;
  const at = (top, target) => top !== null && Math.abs(top - target) <= 2;
  const misses = [];
  if (!(after.end && at(after.tracked, expected - grew)))
    misses.push(`the end with the tracked row ${grew} px above where it was`);
  const first = motion[0]?.tracked ?? null;
  if (move.endsWith("Reduce")) {
    if (!motion.every((sample) => at(sample.tracked, expected - grew) && !sample.glides))
      misses.push("the tracked row at its new place from the first frame, with no glide");
  } else if (!(
    first !== null &&
    first <= expected + 2 &&
    first > expected - grew / 2 &&
    motion.some((sample) => sample.glides)
  ))
    misses.push("the tracked row drawn first where it was, then a glide");
  return misses;
}
/** The moves `PLAYER_SMOKE_MOVES=a,b` names, in the table's order, or all of them; an unknown name fails. */
function selectedMoves() {
  const named = (process.env.PLAYER_SMOKE_MOVES ?? "").split(",").filter((name) => name !== "");
  const unknown = named.filter((name) => !MOVES.includes(name));
  if (unknown.length > 0)
    throw new Error(
      `PLAYER_SMOKE_MOVES names no move: ${unknown.join(", ")}. Known: ${MOVES.join(", ")}`,
    );
  return named.length === 0 ? MOVES : MOVES.filter((move) => named.includes(move));
}
// The page of each move that sets one outside `SETTLED`.
const QUERIES = {
  mount: "?mount",
  removals: "?view=320&rows=41&removals",
  removalRegroups: "?removals&regroup=bubble&font=21",
  removalRegroupsProse: "?removals&regroup=prose&font=19&rows=24",
  removalRegroupsSameHeight: "?removals&regroup=same&rows=24",
  removalDrawnInPlace: "?removals&away&rows=32",
  manualReturnGlides: "?removals&rows=32",
  pageUpAfterBurst: "?view=320&rows=41&rowHeight=20",
  wheelAfterBurst: "?view=320&rows=41&rowHeight=20",
  wheelToMeasuredRow: "?view=320&rows=41&rowHeight=20",
  wheelWithBurst: "?view=320&rows=41&rowHeight=20",
  keyInterference: "?view=320&rows=41&rowHeight=20",
  keyLimits: "?view=320&rows=41&rowHeight=20",
  keysByPreference: "?view=320&rows=41&rowHeight=20",
  estimatedFit: "?view=140&rows=40",
  clearanceFirst: "?view=340&rows=40",
  awayNearEndGrows: "?view=320&rows=41&rowHeight=20",
  restsNearEnd: "?view=320&rows=41&rowHeight=20",
  stationaryTouch: "?rows=40",
  thumbPresses: "?view=320&rows=41&rowHeight=20",
  readerDecision: "?view=320&rows=41&rowHeight=20",
  readerKeyLanding: "?view=320&rows=30",
  selectionBound: "?view=320&rows=120",
};

/**
 * What `thumbPresses` missed: a mouse drag of the thumb 30 px up, then a press on the track's top, each moving the view
 * up, under the page's rules (the presses read no layout).
 */
async function thumbPressesMissed(cdp) {
  const mouse = (type, { x, y }) =>
    cdp.call("Input.dispatchMouseEvent", {
      type,
      x,
      y,
      button: "left",
      buttons: type === "mouseReleased" ? 0 : 1,
      clickCount: 1,
    });
  const read = () =>
    value(
      cdp,
      `(() => {
        const box = (slot) => document.querySelector('[data-slot="' + slot + '"]').getBoundingClientRect();
        const thumb = box("scroll-area-thumb");
        const track = box("scroll-area-scrollbar");
        return { top: document.querySelector(".transcript-scroll").scrollTop, thumb: { x: (thumb.left + thumb.right) / 2, y: (thumb.top + thumb.bottom) / 2 }, track: { x: (track.left + track.right) / 2, y: track.top + 4 } };
      })()`,
    );
  await evaluate(cdp, 'return window.fixture.settle("before the drag");');
  const before = await read();
  await mouse("mousePressed", before.thumb);
  await mouse("mouseMoved", { x: before.thumb.x, y: before.thumb.y - 30 });
  await mouse("mouseReleased", { x: before.thumb.x, y: before.thumb.y - 30 });
  await evaluate(cdp, 'return window.fixture.settle("after the drag");');
  const dragged = await read();
  await mouse("mousePressed", dragged.track);
  await mouse("mouseReleased", dragged.track);
  await evaluate(cdp, 'return window.fixture.settle("after the track press");');
  const pressed = await read();
  const misses = [];
  if (!(dragged.top < before.top - 30)) misses.push("the drag moving the view up");
  if (!(pressed.top < dragged.top)) misses.push("the track press moving the view up");
  return misses.length > 0
    ? `${misses.join("; ")}: ${JSON.stringify({ before, dragged, pressed })}`
    : null;
}

/**
 * What `pageUpAfterBurst` missed: one real Page Up, the browser's smooth scroll, once 41 rows of 20 px settled at the
 * end with the first rendered row less than a page (280 px) above the view, so that the Page Up reaches rows not yet
 * drawn. Each sample is the settled view, read in the page.
 */
async function pageUpAfterBurstMissed(cdp) {
  const before = await evaluate(cdp, 'return window.fixture.settle("before Page Up");');
  await focusSeen(cdp, "document.querySelector('.transcript-scroll')");
  await key(cdp, "PageUp");
  const after = await evaluate(cdp, 'return window.fixture.settle("after Page Up");');
  const misses = [];
  if (!(
    before.viewport === 320 &&
    before.rows === "41" &&
    before.distance === 0 &&
    before.firstTop > -280
  ))
    misses.push(
      "41 history rows reported at the end of a 320 px view, the first rendered one less than 280 px above it",
    );
  // Chrome's Page Up step in a 320 px view, with a tolerance of 2 px on the rounded distance.
  if (!(Math.abs(after.distance - 280) <= 2)) misses.push("one Page Up to 280 px from the end");
  return misses.length > 0 ? `${misses.join("; ")}: ${JSON.stringify({ before, after })}` : null;
}

/**
 * What a wheel move missed: one real wheel turn up once 41 rows of 20 px settled at the end of a 320 px view.
 * `wheelAfterBurst` turns 280 px and must settle 280 px from the end; `wheelToMeasuredRow`, every row drawn once
 * before, targets `scrollTop` 420 and must settle with `row-5` at the view's top; `wheelWithBurst` turns 280 px and
 * must settle with `row-11` at the view's top. Rounded readings, with 2 px of tolerance, of the settled view.
 */
async function wheelMissed(cdp, move) {
  const view = "document.querySelector('.transcript-scroll')";
  if (move === "wheelToMeasuredRow") await evaluate(cdp, "return window.fixture.measureRows();");
  const before = await evaluate(cdp, 'return window.fixture.settle("before the wheel");');
  const top = await evaluate(cdp, `return ${view}.scrollTop;`);
  const point = await pressPoint(cdp, view);
  const turn = move === "wheelToMeasuredRow" ? top - 420 : 280;
  if (move === "wheelWithBurst") await evaluate(cdp, "window.fixture.burstAtScroll();");
  await cdp.call("Input.dispatchMouseEvent", {
    type: "mouseWheel",
    ...point,
    deltaX: 0,
    deltaY: -turn,
  });
  const after = await evaluate(cdp, 'return window.fixture.settle("after the wheel");');
  const atTop = await evaluate(
    cdp,
    `const box = ${view}.getBoundingClientRect();
     const row = [...${view}.querySelectorAll(".transcript-entry")].find((entry) => entry.getBoundingClientRect().bottom > box.top + 1);
     return row && { id: row.dataset.messageId, top: Math.round(row.getBoundingClientRect().top - box.top) };`,
  );
  const misses = [];
  if (!(before.viewport === 320 && before.rows === "41" && before.distance === 0))
    misses.push("41 history rows reported at the end of a 320 px view");
  if (move === "wheelAfterBurst" && !(Math.abs(after.distance - 280) <= 2))
    misses.push("the wheel turn to 280 px from the end");
  if (move === "wheelToMeasuredRow" && !(atTop?.id === "row-5" && Math.abs(atTop.top) <= 2))
    misses.push("row-5 at the view's top");
  if (
    move === "wheelWithBurst" &&
    !(after.rows === "82" && atTop?.id === "row-11" && Math.abs(atTop.top) <= 2)
  )
    misses.push("82 rows reported and row-11 at the view's top");
  return misses.length > 0
    ? `${misses.join("; ")}: ${JSON.stringify({ before, after, atTop })}`
    : null;
}

// The events a key's move can meet (#3564, #3536), each with a Page Up from the end, and three with a Page Down to it;
// `inserted` puts a message before the history, as a prepend does.
const INTERFERENCE = [
  "arrives",
  "changes",
  "goes",
  "inserted",
  "originGoes",
  "composerGrows",
  "windowGrows",
  "windowShrinks",
  "home",
  "end",
  "wheel",
  "stall",
].map((event) => [event, false]);
INTERFERENCE.push(["arrives", true], ["composerGrows", true], ["windowShrinks", true]);

/**
 * What `keyInterference` missed: for each event, the view after the key and the event at the move's first scroll
 * event, against the view after the key, the move left to finish, and the same event, each on a page of its own (`open`
 * navigates to one): the row at the view's top and its offset (1 px apart at most), the end or not, Return to latest
 * or not, and whether a message after them is followed.
 */
async function interferenceMissed(cdp, open) {
  const misses = [];
  for (const [event, down] of INTERFERENCE) {
    const views = [];
    for (const during of [true, false]) {
      await open();
      await evaluate(
        cdp,
        `return window.fixture.interference(${JSON.stringify(event)}, ${during}, ${down});`,
      );
      if (event === "wheel")
        await cdp.call("Input.dispatchMouseEvent", {
          type: "mouseWheel",
          ...(await pressPoint(cdp, "document.querySelector('.transcript-scroll')")),
          deltaX: 0,
          deltaY: -100,
        });
      views.push(await evaluate(cdp, "return window.fixture.interferenceResult();"));
    }
    const [met, after] = views;
    const { writes } = met;
    delete met.writes;
    delete after.writes;
    if (
      met.row !== after.row ||
      Math.abs(met.top - after.top) > 1 ||
      met.end !== after.end ||
      met.shown !== after.shown ||
      met.follows !== after.follows
    )
      misses.push(
        `${down ? "Page Down" : "Page Up"} with ${event}: during the move ${JSON.stringify(met)}, after it ${JSON.stringify(after)}, writes during it ${JSON.stringify(writes)}`,
      );
  }
  return misses.length > 0 ? misses.join("; ") : null;
}

/**
 * What `selectionBound` missed: a selection keeps at most as many rows mounted as the window mounts, so after the travel
 * no more than twice the rows mounted before it, and the selection still there.
 */
async function selectionBoundMissed(cdp) {
  const result = await evaluate(cdp, "return window.fixture.selectionBound();");
  return result.selected && result.after <= 2 * result.before
    ? null
    : `at most twice the rows: ${JSON.stringify(result)}`;
}

/**
 * What `keyLimits` missed: a Page Down during a move past the top goes one page from the top, within 2 px; and one past
 * the end, which grows as it moves, goes down at least half a page, and the next Page Up goes up again. How far exactly
 * is no requirement (owner, #3632): the move may have reached the end before it grew, which the view then follows.
 */
async function keyLimitsMissed(cdp) {
  const result = await evaluate(cdp, "return window.fixture.keyLimits();");
  const misses = [];
  if (!(Math.abs(result.clamped - result.step) <= 2)) misses.push("one page from the top");
  if (!(result.end > Math.max(result.oldEnd, result.from + result.step + 2)))
    misses.push("an end that grew beyond one page from where the Page Down started");
  if (!(result.grown - result.from >= result.step / 2 && result.back < result.grown))
    misses.push("a Page Down towards the growing end, then a Page Up back");
  return misses.length > 0 ? `${misses.join("; ")}: ${JSON.stringify(result)}` : null;
}

/**
 * The presses one after another in one view with every row drawn: [keys pressed together, how far the view goes in all,
 * whether a message arrives with them]. A page is seven eighths of the 320 px view, a line 40 px.
 */
const KEY_PRESSES = [
  [["PageUp"], -280, false],
  [["ArrowUp"], -40, false],
  [["ArrowUp", "ArrowUp"], -80, false],
  [["ArrowDown"], 40, false],
  [["PageDown"], 280, false],
  [["PageUp", "PageDown"], 0, false],
  [["PageUp"], -280, true],
];

/**
 * What `keysByPreference` missed (#8476): each of `KEY_PRESSES` goes as far with the reduced-motion preference as
 * without it, within 2 px. With it, every frame after the keys shows the view there; without it, some show it on its way.
 */
async function keysByPreferenceMissed(cdp) {
  const misses = [];
  for (const preference of ["no-preference", "reduce"]) {
    await cdp.call("Emulation.setEmulatedMedia", {
      features: [{ name: "prefers-reduced-motion", value: preference }],
    });
    await evaluate(cdp, "return window.fixture.keysFromEnd();");
    let moving = 0;
    for (const [keys, distance, arrives] of KEY_PRESSES) {
      const result = await evaluate(
        cdp,
        `return window.fixture.keysPressed(${JSON.stringify(keys)}, ${arrives});`,
      );
      const there = (top) => Math.abs(top - result.before - distance) <= 2;
      const away = result.places.filter((top) => !there(top)).length;
      moving += away;
      if (!there(result.after) || (preference === "reduce" && away > 0))
        misses.push(
          `${keys.join(" and ")}${arrives ? " with a message" : ""} by ${distance} px${preference === "reduce" ? " in the first frame" : ""} (${preference}): ${JSON.stringify(result)}`,
        );
    }
    if (preference === "no-preference" && moving === 0)
      misses.push("a frame of a key's smooth scroll without the preference");
  }
  return misses.length > 0 ? misses.join("; ") : null;
}

/**
 * The player's one input, alone or met by an update (#6920): [case, change, met at, from, wheel deltaY or key, expected].
 * "follows" is at the end at rest and after one more message; "reads" keeps the row at the view's top through it;
 * "endReads" reads at the end; "alone" reads the row and offset of the last "reads" case before it.
 */
const READER_WHEELS = [
  ["a brush that moves nothing", "none", "wheel", "end", -0.25, "follows"],
  ["a notch back alone", "none", "wheel", "end", -96, "reads"],
  ["a notch back, four messages at its event", "append", "wheel", "end", -96, "alone"],
  ["a notch back, the clearance gone at its event", "cut", "wheel", "end", -96, "endReads"],
  ["a brush, the clearance gone at its event", "cut", "wheel", "end", -0.25, "follows"],
  [
    "a notch down past the end, four messages at its event",
    "append",
    "wheel",
    "above",
    96,
    "follows",
  ],
  [
    "a notch down past the end, four messages at its scroll",
    "append",
    "scroll",
    "above",
    96,
    "follows",
  ],
  ["Page Up alone", "none", "keydown", "end", "PageUp", "reads"],
  [
    "Page Up, the message it crosses grown at its first scroll",
    "grow",
    "scroll",
    "end",
    "PageUp",
    "alone",
  ],
];

/**
 * What `readerDecision` missed: each case of `READER_WHEELS` on a page of its own (`open`); then, each on its own page,
 * a press on the conversation with a reply at the end in the first frame drawn after them, brushes and notches each
 * frame that move nothing and do not keep a reply from the end past one wait, and notches whose scroll shows late.
 */
async function readerDecisionMissed(cdp, open) {
  const misses = [];
  let alone = null;
  for (const [name, change, at, from, input, expected] of READER_WHEELS) {
    await open();
    await evaluate(
      cdp,
      `return window.fixture.readerWheel(${JSON.stringify(change)}, ${JSON.stringify(at)}, ${JSON.stringify(from)});`,
    );
    if (typeof input === "string") {
      await focusSeen(cdp, "document.querySelector('.transcript-scroll')");
      await key(cdp, input);
    } else
      await cdp.call("Input.dispatchMouseEvent", {
        type: "mouseWheel",
        ...(await pressPoint(cdp, "document.querySelector('.transcript-scroll')")),
        deltaX: 0,
        deltaY: input,
      });
    const {
      met: ran,
      rest,
      after,
    } = await evaluate(cdp, "return window.fixture.readerWheelResult();");
    const reads = !after.end && after.row === rest.row && Math.abs(after.top - rest.top) <= 1;
    const met = {
      follows: rest.end && after.end,
      reads,
      endReads: reads && rest.end,
      alone:
        reads && alone !== null && rest.row === alone.row && Math.abs(rest.top - alone.top) <= 1,
    }[expected];
    if (expected === "reads") alone = rest;
    if (!ran) misses.push(`${name}: the update did not run`);
    else if (!met)
      misses.push(`${name}: ${expected}, got ${JSON.stringify({ rest, after, alone })}`);
  }
  await open();
  const distance = await evaluate(cdp, "return window.fixture.pressThenReply();");
  if (distance > 1)
    misses.push(`a press, then a reply: at the end in the first frame, got ${distance} px from it`);
  for (const [deltaY, count] of [
    [-0.25, 5],
    [-96, 9],
  ]) {
    await open();
    const off = await evaluate(cdp, `return window.fixture.brushes(${deltaY}, ${count});`);
    if (off > 1)
      misses.push(
        `turns of ${deltaY} px each frame that move nothing, a reply at the first: at the end ${count - 1} frames on, got ${off} px from it`,
      );
  }
  for (const [deltaY, second] of [
    [-96, false],
    [96, false],
    [-96, true],
  ]) {
    await open();
    const off = await evaluate(cdp, `return window.fixture.lateWheel(${deltaY}, ${second});`);
    if (off > 1)
      misses.push(
        `a ${second ? "second " : ""}turn of ${deltaY} px ${deltaY < 0 ? "back, where it led" : "past the end, at the end"}, its scroll four frames late: got ${off} px from there`,
      );
  }
  return misses.length > 0 ? misses.join("; ") : null;
}

/**
 * What `readerKeyLanding` missed: Page Up from the end with a message above its destination growing 70 ms after the
 * key, against the same Page Up with the growth once it rests (#6920): the same row and offset, still reading after one
 * more message. A landing that leaves the browser's smooth scroll running goes on to the old destination.
 */
async function readerKeyLandingMissed(cdp, open) {
  const results = {};
  for (const at of ["after", "during"]) {
    await open();
    await evaluate(cdp, `return window.fixture.readerKeyLanding(${JSON.stringify(at)});`);
    await focusSeen(cdp, "document.querySelector('.transcript-scroll')");
    await key(cdp, "PageUp");
    results[at] = await evaluate(
      cdp,
      `return window.fixture.readerKeyLandingResult(${JSON.stringify(at)});`,
    );
  }
  const { after: control, during } = results;
  const reads = (result) =>
    !result.after.end &&
    result.after.row === result.rest.row &&
    Math.abs(result.after.top - result.rest.top) <= 1;
  if (!control.met || !during.met) return `the growth to run: ${JSON.stringify(results)}`;
  if (
    !reads(control) ||
    !reads(during) ||
    during.rest.row !== control.rest.row ||
    Math.abs(during.rest.top - control.rest.top) > 2
  )
    return `the row and offset of the Page Up whose growth came once it rested, reading: ${JSON.stringify(results)}`;
  return null;
}

/** What `awayNearEndGrows` missed: 40 px from the end, then the row read where it was after a row below grew. */
async function awayNearEndMissed(cdp) {
  const result = await evaluate(cdp, "return window.fixture.awayNearEndGrows();");
  return result.away.visibility === "visible" &&
    result.grown.visibility === "visible" &&
    Math.abs(result.away.distance - 40) <= 1 &&
    Math.abs(result.grown.row - result.away.row) <= 1
    ? null
    : `40 px from the end after a slow scroll back with a message under way, then row 35 where it was after a row below grows, each read on a visible page: ${JSON.stringify(result)}`;
}

/** What `restsNearEnd` missed: 16 px from the end as the message comes in, at the end, then 16 px from it at rest. */
async function restsNearEndMissed(cdp) {
  const result = await evaluate(cdp, "return window.fixture.restsNearEnd();");
  return String(result) === "16,0,16"
    ? null
    : `the view 16, 0 and 16 px from the end, as a message comes in, at rest, and at the rest of a scroll back with nothing new: ${JSON.stringify(result)}`;
}

/** What `stationaryTouch` missed: after the release and after the cancel, the view at the end with Return to latest hidden. */
async function stationaryTouchMissed(cdp) {
  const result = await evaluate(cdp, "return window.fixture.stationaryTouch();");
  const ended = ({ distance, shown, visibility }) =>
    distance <= 1 && !shown && visibility === "visible";
  return ended(result.released.after) && ended(result.cancelled.after)
    ? null
    : `at the end with Return to latest hidden after the release and after the cancel, each read on a visible page: ${JSON.stringify(result)}`;
}

/**
 * What `estimatedFit` or `clearanceFirst` missed: the view at the end with Return to latest hidden once the update
 * settled and again after the room shrinks; for `estimatedFit`, the update's rows mounted while the conversation took
 * the view to be scrolling.
 */
async function endKeptMissed(cdp, move) {
  const result = await evaluate(cdp, `return window.fixture.${move}();`);
  const misses = [];
  if (result.settled.visibility !== "visible" || result.risen.visibility !== "visible")
    misses.push("each read on a visible page");
  if (result.scrolling === false)
    misses.push("the conversation's end of scrolling pending as the update arrives");
  for (const phase of ["settled", "risen"])
    if (result[phase].distance > 1 || result[phase].shown)
      misses.push(`at the end, Return to latest hidden, ${phase}`);
  return misses.length > 0 ? `${misses.join("; ")}: ${JSON.stringify(result)}` : null;
}

/**
 * What a removal above a scrolled-back reader missed, with motion allowed (#6628): from the removal on, no glide and the
 * line read where it was in every frame and once settled, each read of a visible page.
 */
async function removalDrawnMissed(cdp) {
  const result = await evaluate(cdp, "return window.fixture.removalDrawn();");
  const expected = result.before.line;
  const samples = [result.before, ...result.trace, result.after];
  const misses = [];
  if (samples.some(({ line, visibility }) => line === null || visibility !== "visible"))
    misses.push("the line read on a visible page in each read");
  if (result.trace.some(({ glides }) => glides)) misses.push("no glide");
  if (Math.abs(result.after.line - expected) > 1)
    misses.push(`the line read settled at ${expected}`);
  if (result.trace.some(({ line }) => Math.abs(line - expected) > 1))
    misses.push(`the line read at ${expected} in every frame`);
  if (result.errors.length > 0) misses.push("no Vue error");
  return misses.length > 0 ? `${misses.join("; ")}: ${JSON.stringify(result)}` : null;
}

/**
 * What `manualReturnGlides` missed, with motion allowed (#6628): the reader back at the end by hand within the
 * update's 250 ms, the history glides in a frame after the clearance grows, and the view settles at the end, each read
 * of a visible page.
 */
async function manualReturnMissed(cdp) {
  const result = await evaluate(cdp, "return window.fixture.manualReturn();");
  const samples = [result.scrolled, result.returned, ...result.trace, result.after];
  const misses = [];
  if (samples.some(({ visibility }) => visibility !== "visible"))
    misses.push("each read on a visible page");
  if (!(result.scrolled.distance > 100 && result.returned.distance <= 2 && result.within < 250))
    misses.push("the reader 124 px back, then at the end within the update's 250 ms");
  if (!result.trace.some(({ glides }) => glides)) misses.push("a glide after the clearance grows");
  if (result.after.distance > 2) misses.push("the view settled at the end");
  if (result.errors.length > 0) misses.push("no Vue error");
  return misses.length > 0 ? `${misses.join("; ")}: ${JSON.stringify(result)}` : null;
}

const NOT_MOUNTED = "The transcript fixture did not mount";

/** What a move's page broke of the rules its fixture counts, or null. */
function rulesBroken(rules) {
  if (rules.stopped !== null) return `the layout rules' loop stopped: ${rules.stopped}`;
  return rules.reads.length > 0 || rules.late.length > 0 || rules.putOff.length > 0
    ? `the conversation read layout outside its size report (${rules.reads.join("; ")}), left a scroll unreported for a frame (${rules.late.join("; ")}) or showed rows unmeasured for a frame (${rules.putOff.join("; ")})`
    : null;
}
// What the page shows of its fixture, for the record of one that does not mount.
const MOUNT_STATE = `({
  url: location.href,
  readyState: document.readyState,
  evaluated: window.fixtureEvaluated === true,
  ready: window.fixture?.ready === true,
  app: document.querySelector("#app")?.childElementCount ?? null,
  scrollHeight: document.querySelector(".transcript-scroll")?.scrollHeight ?? null,
})`;

/** The Playroom's Vite server with the fixture's page, its prepared dependencies in `cacheDir`. */
function fixtureServer(cacheDir) {
  const root = fileURLToPath(new URL("../../../", import.meta.url));
  return createServer({
    configFile: `${root}player/vue/vite.config.ts`,
    cacheDir,
    logLevel: "error",
    server: { host: "127.0.0.1", port: 0, strictPort: false },
    plugins: [
      {
        name: "transcript-moves-fixture",
        enforce: "pre",
        resolveId: (id) =>
          id.endsWith("/transcript-moves-fixture.js") ? "\0transcript-moves-fixture" : undefined,
        load: (id) => (id === "\0transcript-moves-fixture" ? FIXTURE : undefined),
        configureServer(vite) {
          vite.middlewares.use((request, response, next) => {
            if (!request.url?.includes("transcript-moves.html")) return next();
            vite
              .transformIndexHtml(
                "/player/transcript-moves.html",
                '<html><body><div id="app"></div><script type="module" src="/player/transcript-moves-fixture.js"></script></body></html>',
              )
              .then((html) => {
                response.setHeader("Content-Type", "text/html");
                response.end(html);
              }, next);
          });
        },
      },
    ],
  });
}

/** Plays the selected moves on the fixture's page at `port`. */
async function playMoves(cdp, port) {
  const moves = selectedMoves();
  const failures = [];
  // The rules of the page a move leaves, read before the next page opens and after the last.
  let ruledMove = null;
  const rulesKept = async () => {
    const rules = ruledMove === null ? null : await value(cdp, "window.fixture?.rules");
    const broken = rules ? rulesBroken(rules) : null;
    if (broken !== null) failures.push(`${ruledMove}: ${broken}`);
  };
  const resetMedia = () => cdp.call("Emulation.setEmulatedMedia", { features: [] });
  await withCleanup(async () => {
    for (const move of moves) {
      const plan = SETTLED.get(move);
      await cdp.call("Emulation.setEmulatedMedia", {
        features: [
          { name: "prefers-reduced-motion", value: MOTION.has(move) ? "no-preference" : "reduce" },
        ],
      });
      // A dev server's first page waits for Vite to prepare its modules, longer than a built page loads. The page
      // before it loses its fixture first, so the wait below reads the new page's. A page that does not mount is
      // recorded with what it did meanwhile.
      const open = async () => {
        await rulesKept();
        ruledMove = move;
        await evaluate(cdp, "window.fixture = undefined;");
        const opening = await watchOpening(cdp);
        await withCleanup(async () => {
          await opening.navigate({
            url: `http://127.0.0.1:${port}/player/transcript-moves.html${QUERIES[move] ?? plan?.query ?? ""}`,
          });
          const mounted = plan
            ? `window.fixture?.ready === true && document.querySelector('.transcript-scroll') !== null`
            : `window.fixture?.ready === true && document.querySelector('.transcript-scroll')?.scrollHeight > 600`;
          try {
            await waitFor(cdp, mounted, 60_000, NOT_MOUNTED);
          } catch (error) {
            if (error.message !== NOT_MOUNTED) throw error;
            const record = await opening.record(MOUNT_STATE);
            throw new Error(`${NOT_MOUNTED}: ${JSON.stringify(record)}`);
          }
        }, opening.stop);
      };
      // The table opens a page for each of its runs.
      // The mount row is judged inside the viewport, which a run of this scenario alone leaves smaller than its view; the
      // moves after it get the viewport back.
      const viewport = move === "mount" ? await value(cdp, "[innerWidth, innerHeight]") : null;
      if (viewport) await setViewport(cdp, 1280, 800);
      if (move !== "keyInterference" && move !== "readerDecision" && move !== "readerKeyLanding")
        await open();
      if (move === "mount") {
        try {
          await evaluate(cdp, "return window.fixture.mount();");
        } catch (error) {
          failures.push(`mount: ${error.message}`);
        }
        await setViewport(cdp, ...viewport);
        continue;
      }
      if (DRIVEN.has(move)) {
        try {
          const missed =
            move === "pageUpAfterBurst"
              ? await pageUpAfterBurstMissed(cdp)
              : move === "keyInterference"
                ? await interferenceMissed(cdp, open)
                : move === "keyLimits"
                  ? await keyLimitsMissed(cdp)
                  : move === "removalDrawnInPlace"
                    ? await removalDrawnMissed(cdp)
                    : move === "manualReturnGlides"
                      ? await manualReturnMissed(cdp)
                      : move === "estimatedFit" || move === "clearanceFirst"
                        ? await endKeptMissed(cdp, move)
                        : move === "awayNearEndGrows"
                          ? await awayNearEndMissed(cdp)
                          : move === "stationaryTouch"
                            ? await stationaryTouchMissed(cdp)
                            : move === "thumbPresses"
                              ? await thumbPressesMissed(cdp)
                              : move === "readerDecision"
                                ? await readerDecisionMissed(cdp, open)
                                : move === "readerKeyLanding"
                                  ? await readerKeyLandingMissed(cdp, open)
                                  : move === "selectionBound"
                                    ? await selectionBoundMissed(cdp)
                                    : move === "keysByPreference"
                                      ? await keysByPreferenceMissed(cdp)
                                      : move === "restsNearEnd"
                                        ? await restsNearEndMissed(cdp)
                                        : await wheelMissed(cdp, move);
          if (missed !== null) failures.push(`${move}: expected ${missed}`);
        } catch (error) {
          failures.push(`${move}: ${error.message}`);
        }
        continue;
      }
      let result;
      try {
        result = await evaluate(
          cdp,
          `return window.fixture.run(${JSON.stringify(move)}, ${JSON.stringify(plan)});`,
        );
      } catch (error) {
        failures.push(`${move}: ${error.message}`);
        continue;
      }
      if (plan) continue;
      if (move.startsWith("removalRegroups")) {
        const moved = result.filter(
          ({ expected, after }) =>
            [expected, after].some(
              ({ top, visibility }) => top === null || visibility !== "visible",
            ) || Math.abs(after.top - expected.top) > 1,
        );
        if (moved.length > 0)
          failures.push(
            `${move}: expected each first line where it was: ${JSON.stringify(result)}`,
          );
        continue;
      }
      if (move === "removals") {
        const misses = removalsMissed(result);
        if (misses.length > 0)
          failures.push(`removals: expected ${misses.join("; ")}: ${JSON.stringify(result)}`);
        continue;
      }
      if (HELD.has(move) && !(result.held > 0)) {
        failures.push(`${move}: no scroll report was held: ${JSON.stringify(result)}`);
        continue;
      }
      if (move === "growthAbove" && !(result.grew > result.fromEnd && result.grew < result.view)) {
        failures.push(
          `growthAbove: the message did not grow by more than the view was from the end and less than the view: ${JSON.stringify(result)}`,
        );
        continue;
      }
      if (move === "growthAbove" && result.glided) {
        failures.push(
          `growthAbove: the history glided for a scrolled-back reader: ${JSON.stringify(result)}`,
        );
        continue;
      }
      if (move.startsWith("follow")) {
        const misses = followMissed(move, result);
        if (misses.length > 0)
          failures.push(`${move}: expected ${misses.join("; ")}: ${JSON.stringify(result)}`);
        continue;
      }
      for (const when of ["during", "after"])
        if (!kept(move, result, result[when]))
          failures.push(`${move} (${when} the scroll report): ${JSON.stringify(result)}`);
      // A message at the end glides in only with motion.
      if (typeof result.animations === "number" && result.animations > 0 !== (move === "glide"))
        failures.push(`${move}: ${result.animations} animations of the history`);
    }
    await rulesKept();
  }, resetMedia);
  if (failures.length > 0) throw new Error(failures.join("\n"));
}

export async function transcriptMovesScenario(cdp) {
  // By default Vite's prepared dependencies lie in `node_modules/.vite`, which checkouts can share through a linked
  // `node_modules`: a server that starts from another checkout empties it, and this one then answers `504` for them,
  // without a reload.
  const cacheDir = await mkdtemp(join(tmpdir(), "transcript-moves-vite-"));
  const removeCache = () => rm(cacheDir, { recursive: true, force: true });
  // Each cleanup is tried however the one before it ended, and the first failure stands (#5628).
  await withCleanup(async () => {
    const server = await fixtureServer(cacheDir);
    const close = () => server.close();
    await withCleanup(async () => {
      await server.listen();
      await playMoves(cdp, server.httpServer.address().port);
    }, close);
  }, removeCache);
}
