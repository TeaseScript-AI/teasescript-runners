// The Playroom browser smoke's pacing skips (#3224), taking the driver's `cdp`.
import {
  delay,
  evaluate,
  focusSeen,
  key,
  navigate,
  physicalClick,
  pressAt,
  pressEnter,
  pressPoint,
  pressSpace,
  setViewport,
  settled,
  touchTap,
  typeInto,
  value,
  waitFor,
} from "../driver.mjs";

const field = "document.querySelector('[data-composer-input]')";
const message = (text) =>
  `[...document.querySelectorAll('.transcript-entry')].find((row) => row.textContent.includes(${JSON.stringify(text)}))`;
// The message `text` shows with a pacing gate.
const gated = (text) => `!!${message(text)} && !!document.querySelector('[data-composer-pacing]')`;

// The Playroom's controls and fields, which keep their own presses (RuntimeInteraction.vue, `playerControls`).
const CONTROLS =
  "button, a, input, textarea, select, label, summary, [contenteditable], [role=button], [role=link], [role=menuitem], [role=separator], [role=slider], [role=tab]";

/**
 * The next trusted pointerdown and pointerup the document sees, for the message `text`, against this fixture's checks of
 * a skip gesture: at the pointerdown the gate shows, on that message, on no control; while held no wheel, cancel or move
 * over 4 px; at the pointerup, of that pointer, the down target still connected, no text selected, the gate shown.
 * `missed` names what failed; at the capture-phase pointerup it records whether `next` already shows.
 */
const PRESS = (text, next) => `(() => {
  const press = { missed: ['no pointerdown'] };
  let from = null;
  const listeners = {
    pointerdown: (event) => {
      if (!event.isTrusted) return;
      from = event;
      press.missed = ['no pointerup'];
      if (!document.querySelector('[data-composer-pacing]')) press.missed.push('no gate at the pointerdown');
      if (!event.target.closest?.('.transcript-entry')?.textContent.includes(${JSON.stringify(text)})) press.missed.push('not on the message: ' + event.target.nodeName);
      if (event.target.closest?.(${JSON.stringify(CONTROLS)})) press.missed.push('on a control: ' + event.target.closest(${JSON.stringify(CONTROLS)}).nodeName);
    },
    pointermove: (event) => { if (from && Math.hypot(event.clientX - from.clientX, event.clientY - from.clientY) > 4) press.missed.push('a move'); },
    pointercancel: () => { if (from) press.missed.push('a cancel'); },
    wheel: () => { if (from) press.missed.push('a wheel'); },
    pointerup: (event) => {
      if (!from || !event.isTrusted) return;
      press.nextAlreadyShown = ${gated(next)};
      press.missed = press.missed.filter((missed) => missed !== 'no pointerup');
      if (event.pointerId !== from.pointerId) press.missed.push('another pointer');
      if (!from.target.isConnected) press.missed.push('its target left the page');
      if (!document.getSelection()?.isCollapsed) press.missed.push('text selected');
      if (!document.querySelector('[data-composer-pacing]')) press.missed.push('no gate at the pointerup');
      from = null;
      for (const [type, listener] of Object.entries(listeners)) document.removeEventListener(type, listener, true);
    },
  };
  for (const [type, listener] of Object.entries(listeners)) document.addEventListener(type, listener, true);
  window.__press = press;
})()`;

/** A missed observation: no point held, or timely evidence of a skip gesture's delivery on the message was missing. */
class MissedPress extends Error {}

// The press row's one budget, from its entry, over the point, the press's delivery and the next gate (#4065).
const BUDGET_MS = 5_000;

// A point of the visible message `text`, scrolled into view, that the page hit-tests as the message and no control: its
// centre, else a quarter height; null when there is none.
const POINT = (text) => `(() => {
  const row = ${message(text)};
  if (!row?.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return null;
  row.scrollIntoViewIfNeeded(true);
  const box = row.getBoundingClientRect();
  for (const fraction of [0.5, 0.25, 0.75]) {
    const point = { x: box.left + box.width / 2, y: box.top + box.height * fraction };
    const hit = point.y >= 0 && point.y < innerHeight ? document.elementFromPoint(point.x, point.y) : null;
    if (hit && row.contains(hit) && !hit.closest(${JSON.stringify(CONTROLS)})) return point;
  }
  return null;
})()`;

/**
 * Presses the gated message `text` at the first `POINT` read twice alike, 100 ms apart, and passes when `PRESS` saw a
 * skip gesture and `next` then shows, each request sent and its reply received within `BUDGET_MS` of entry (a press under
 * way finishes its release). No point or no timely delivery throws `MissedPress`; no next gate in time, the next gate at
 * the pointerup, or a missing or malformed record fails; a driver error keeps its own message.
 */
async function pressSkips(cdp, text, next) {
  const deadline = performance.now() + BUDGET_MS;
  const within = async (run, late) => {
    if (performance.now() >= deadline) throw late;
    const result = await run();
    if (performance.now() >= deadline) throw late;
    return result;
  };
  const pause = (ms, late) => {
    if (deadline - performance.now() <= ms) throw late;
    return within(() => delay(ms), late);
  };
  const missed = (why) => new MissedPress(`A missed observation: ${why}`);
  const noPoint = missed(`no point of "${text}" held as the message's own within ${BUDGET_MS} ms`);
  const noDelivery = missed(
    `delivery of the press on "${text}" was not observed within ${BUDGET_MS} ms`,
  );
  const noGate = new Error(
    `An eligible press on the message was observed, but the next pacing gate was not observed within ${BUDGET_MS} ms`,
  );
  let point;
  for (let last = null; ; last = point) {
    point = await within(() => value(cdp, POINT(text)), noPoint);
    if (point && last && point.x === last.x && point.y === last.y) break;
    await pause(100, noPoint);
  }
  await within(() => value(cdp, PRESS(text, next)), noDelivery);
  await within(() => pressAt(cdp, point), noDelivery);
  const press = await within(() => value(cdp, "window.__press"), noDelivery);
  const shape =
    Array.isArray(press?.missed) &&
    (press.missed.length > 0 || typeof press.nextAlreadyShown === "boolean");
  if (!shape)
    throw new Error(`The press recorder gave no record of the press: ${JSON.stringify(press)}`);
  if (press.nextAlreadyShown === true)
    throw new Error("The next pacing gate was already present at pointerup");
  if (press.missed.length > 0)
    throw missed(`the press on "${text}" was no skip gesture (${press.missed.join(", ")})`);
  while (!(await within(() => value(cdp, gated(next)), noGate))) await pause(50, noGate);
}

/** From a new session of `pacing-skip`: Space in the empty composer skips the first gate, and a press the second. */
async function spaceThenPress(cdp, origin) {
  await navigate(cdp, `${origin}/player/?package=pacing-skip`);
  await waitFor(cdp, `!!document.querySelector('[data-session-activation] button')`);
  await physicalClick(cdp, "[data-session-activation] button");
  await waitFor(cdp, gated("A Space skips me."), 10_000, "The first gate did not show");

  await focusSeen(cdp, field);
  await pressSpace(cdp);
  await waitFor(cdp, gated("A press skips me."), 8_000, "Space in the empty composer did not skip");

  await pressSkips(cdp, "A press skips me.", "Neither a control nor a Space after text skips me.");
}

/**
 * Space in the empty composer and a press on a message skip a pacing gate; a press on a Playroom control and Space in a
 * composer holding text do not, and the gate they left then skips. Each gate of `pacing-skip` lasts ten minutes, so
 * the next message within the wait can only come from a skip; a wrong skip that shows after the 3 s wait can pass. A
 * missed press (`MissedPress`) plays the package once more from the start, and fails a second time.
 */
export async function pacingSkipScenario(cdp, origin) {
  await setViewport(cdp, 1280, 800);
  await spaceThenPress(cdp, origin).catch(async (error) => {
    if (!(error instanceof MissedPress)) throw error;
    console.error(`pacingSkip: ${error.message}; playing again from the start`);
    await spaceThenPress(cdp, origin);
  });

  const theme = `document.querySelector('[data-theme-mode-control]').getAttribute('aria-label')`;
  const before = await value(cdp, theme);
  await physicalClick(cdp, "[data-theme-mode-control]");
  await delay(3_000);
  const ended = `!!${message("The end.")}`;
  if (await value(cdp, ended)) throw new Error("A press on the theme control skipped the gate");
  if ((await value(cdp, theme)) === before) throw new Error("The theme control did not switch");
  // The theme as it was, for the scenarios after this one.
  await physicalClick(cdp, "[data-theme-mode-control]");

  await typeInto(cdp, "[data-composer-input]", "Draft");
  await pressSpace(cdp);
  await delay(3_000);
  if (await value(cdp, ended)) throw new Error("Space in a composer holding text skipped the gate");
  const draft = await value(cdp, `${field}.value`);
  if (draft !== "Draft ")
    throw new Error(`Space after text typed no space: ${JSON.stringify(draft)}`);

  await typeInto(cdp, "[data-composer-input]", "");
  await pressSpace(cdp);
  await waitFor(cdp, ended, 8_000, "The gate the control and the text Space left did not skip");
}

// The Pixel's Chrome sends a new tab's tap's compat events and click about 250 ms late, hit-tested then, the click with
// the touch's pointer (#3089). This holds them back. `__lateTaps(how, order)` sends the presses' in `order` ("late": the
// click with the press's pointer; "pointerless"; "drop": none) once `control` stands still under each point, returning
// per press what stood there, whether its click was cancelled, its ms since release and its pointer, else `{ missed }`.
const HOLD_TAPS = (control) => `{
  const held = (event) => { if (event.isTrusted) { event.stopImmediatePropagation(); event.preventDefault(); } };
  const types = ['mousedown', 'mouseup', 'click'];
  for (const type of types) window.addEventListener(type, held, true);
  const presses = [];
  window.addEventListener('pointerdown', (event) => {
    if (event.isTrusted) presses.push([event.pointerId, event.pointerType, Math.round(event.clientX), Math.round(event.clientY), null]);
  }, { capture: true });
  window.addEventListener('pointerup', (event) => {
    const press = presses.findLast(([pointerId]) => pointerId === event.pointerId);
    if (event.isTrusted && press) press[4] = performance.now();
  }, { capture: true });
  window.__lateTaps = (how, order = [0]) => new Promise((resolve) => {
    for (const type of types) window.removeEventListener(type, held, true);
    if (how === 'drop') return resolve(null);
    let still = 0, last = '';
    const missed = (why) => resolve({ missed: why });
    const asked = performance.now();
    const look = (frames) => {
      const control = [...document.querySelectorAll('[data-foreground-controls] button')]
        .find((button) => button.textContent.trim() === ${JSON.stringify(control)});
      if (!control) {
        if (performance.now() - asked >= 8000) return resolve({ absent: ${JSON.stringify(control)} + ' did not come in 8 s' });
        return requestAnimationFrame(() => look(frames));
      }
      const r = control.getBoundingClientRect();
      const now = [r.left, r.top, r.width, r.height].join();
      still = now === last ? still + 1 : 0;
      last = now;
      const under = ([, , x, y]) => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
      if (!(still >= 2 && order.every((index) => under(presses[index])))) {
        if (frames >= 120) return missed(${JSON.stringify(control)} + ' was not steady under all requested points in 120 frames');
        return requestAnimationFrame(() => look(frames + 1));
      }
      if (order.some((index) => presses[index][4] === null)) return missed('a press had no release');
      const since = Math.max(...order.map((index) => performance.now() - presses[index][4]));
      if (how === 'late' && since >= ${CLEANUP_MS} - 1)
        return missed('the oldest release came ' + Math.round(since) + ' ms before the replay, past the guard\\'s cleanup');
      return resolve(order.map((index) => {
          const [pointerId, pointerType, x, y, up] = presses[index];
          const at = document.elementFromPoint(x, y);
          let cancelled = null;
          for (const type of types) {
            const init = { bubbles: true, cancelable: true, composed: true, detail: 1, clientX: x, clientY: y,
              button: 0, buttons: type === 'mousedown' ? 1 : 0 };
            const event = type === 'click' && how === 'late'
              ? new PointerEvent(type, { ...init, pointerId, pointerType })
              : new MouseEvent(type, init);
            document.elementFromPoint(x, y)?.dispatchEvent(event);
            if (type === 'click') cancelled = event.defaultPrevented;
          }
          const stood = at?.closest('button')?.textContent.trim() ?? at?.tagName ?? null;
          return [stood, cancelled, Math.round(performance.now() - up), pointerId];
        }));
    };
    requestAnimationFrame(() => look(0));
  });
}`;

// The guard's cleanup after a release (`LATE_CLICK_MS`, `useFreshPress.ts`): a later click is owed no stop.
const CLEANUP_MS = 2_500;

/** A late click its case cannot judge (`__lateTaps`' `missed`): no observation, so it plays again (`untilJudged`). */
export class MissedReplay extends Error {}

/**
 * A case's plays at most while each misses (#7553). Misses come in runs under load: on the loaded desktop worker 123 of
 * 179 replays missed again. There five plays left 6 and 12 of 60 runs not judged, where two plays would have failed 25
 * and 27 cases; with four copies alone nothing missed.
 */
const PLAYS = 5;

/**
 * Plays `cell`, each time from its new session, until one play judges, at most `plays` times. A `MissedReplay` is no
 * observation and plays again; any other failure fails at once. Where none judged it fails as "Not judged", naming each
 * play's miss.
 */
export async function untilJudged(cell, plays = PLAYS) {
  const misses = [];
  while (misses.length < plays) {
    try {
      return await cell();
    } catch (error) {
      if (!(error instanceof MissedReplay)) throw error;
      misses.push(`play ${misses.length + 1}: ${error.message}`);
      if (misses.length < plays)
        console.error(`${error.message}; playing the case again from a new session`);
    }
  }
  throw new Error(
    `Not judged: none of ${plays} plays could observe the late click. ${misses.join("; ")}`,
  );
}

/**
 * `__lateTaps(how, order)`'s answer, or `MissedReplay` for its `missed` (the control not steady in 120 frames after it
 * came, or the release past the guard's cleanup). A control that did not come in 8 s (`absent`) fails: no skip, no miss.
 */
async function lateTaps(cdp, how, order, what) {
  const late = await evaluate(cdp, `return window.__lateTaps('${how}', ${JSON.stringify(order)})`);
  if (late?.absent) throw new Error(`${what}: ${late.absent} after the skip`);
  if (late?.missed) throw new MissedReplay(`${what}: a missed observation: ${late.missed}`);
  return late;
}

/**
 * From a new session of `skip-tap` at the Pixel's css size, a press on Welcome during its gate, its compat events held:
 * a touch, or with `mouse` a mouse press. Returns the press's point.
 */
async function heldSkip(cdp, origin, mouse = false) {
  await setViewport(cdp, 392, 745);
  await navigate(cdp, `${origin}/player/?package=skip-tap`);
  await touchTap(cdp, "[data-session-start]");
  await waitFor(cdp, gated("Welcome"), 15_000, "No Welcome with its gate");
  const point = await pressPoint(cdp, message("Welcome"), "Welcome");
  const [x, y] = [Math.round(point.x), Math.round(point.y)];
  await value(cdp, HOLD_TAPS("Begin"));
  if (mouse) await pressAt(cdp, { x, y });
  else {
    await cdp.call("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
    await cdp.call("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  }
  return { x, y };
}

const begun = `!!${message("Begun.")}`;
const FOREGROUND = "[data-foreground-controls] button";
const shown = (control) =>
  `[...document.querySelectorAll('${FOREGROUND}')].some((button) => button.textContent.trim() === '${control}')`;

/**
 * The held presses' late events, in `order`, reach `control` under each press's point; each click is stopped and
 * `control` waits, unpressed (`pressed` false). With no steady hit, or the oldest release past the guard's cleanup,
 * nothing is sent and `MissedReplay` thrown; where `control` never came, the case fails.
 */
async function lateClicksStopped(cdp, { control, pressed, order = [0], what }) {
  const late = await lateTaps(cdp, "late", order, what);
  order.forEach((press, index) => {
    const [stood, cancelled, sinceUp, pointerId] = late[index];
    if (stood !== control)
      throw new Error(`${what}: ${control} did not come under press ${press}'s point: ${stood}`);
    if (!cancelled)
      throw new Error(
        `${what}: press ${press}'s late click, of pointer ${pointerId} ${sinceUp} ms after its release, was not stopped`,
      );
  });
  await delay(1_000);
  if (await value(cdp, pressed)) throw new Error(`${what}: a late click pressed ${control}`);
  if (!(await value(cdp, shown(control)))) throw new Error(`${what}: ${control} is gone`);
}
const beginStopped = (what) => ({ control: "Begin", pressed: begun, what });

/**
 * A tap that skips a reading time presses nothing else (#3089). Its click, arriving with its pointer once Begin stands
 * under the point as on the phone, leaves Begin waiting, also where another finger's press, which skips nothing, went
 * down on the message before it; a tap on Begin then presses it. Enter on the focused Begin presses it, and so does a
 * click that names no pointer. Each case with a late click plays again after a missed replay (`untilJudged`).
 */
export async function pacingSkipTapScenario(cdp, origin) {
  await untilJudged(async () => {
    await heldSkip(cdp, origin);
    await lateClicksStopped(cdp, beginStopped("The skip tap"));
    await touchTap(cdp, FOREGROUND);
    await waitFor(cdp, begun, 8_000, "A tap on Begin, which stood there, did not press it");
  });

  // A second finger down on the message, once Begin stands, before the first tap's late events.
  await untilJudged(async () => {
    await heldSkip(cdp, origin);
    await evaluate(cdp, "return new Promise((resolve) => setTimeout(resolve, 400))");
    const other = await pressPoint(cdp, message("Welcome"), "Welcome");
    const second = { x: Math.round(other.x), y: Math.round(other.y) };
    await cdp.call("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [second] });
    try {
      await lateClicksStopped(cdp, beginStopped("With another touch down"));
    } finally {
      await cdp.call("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    }
  });

  await untilJudged(async () => {
    await heldSkip(cdp, origin);
    const [[pointerless]] = await lateTaps(cdp, "pointerless", [0], "The pointerless click");
    if (pointerless !== "Begin")
      throw new Error(`Begin did not come under the point: ${pointerless}`);
    await waitFor(cdp, begun, 8_000, "A click that names no pointer did not press Begin");
  });

  await heldSkip(cdp, origin, true);
  await evaluate(cdp, "return window.__lateTaps('drop')");
  await waitFor(cdp, shown("Begin"), 8_000, "No Begin after the skip press");
  await value(cdp, `document.querySelector('${FOREGROUND}').focus()`);
  await pressEnter(cdp);
  await waitFor(
    cdp,
    begun,
    8_000,
    "Enter on Begin after a skip press whose click never came did not press it",
  );
}

const accepted = `!!${message("Accepted")}`;
const proceedStopped = (what, order) => ({ control: "Proceed", pressed: accepted, order, what });
const touch = (cdp, type, point) =>
  cdp.call("Input.dispatchTouchEvent", { type, touchPoints: point ? [point] : [] });

/**
 * From a new session of `skip-tap-two-gates` at the Pixel's css size, its compat events held: a point near the foot of
 * the first message, where Proceed stands once both gates are skipped. The message enters below the view, which then
 * follows it, so its point is read once it stands in view and still (#7553).
 */
async function twoGates(cdp, origin) {
  await setViewport(cdp, 392, 745);
  await navigate(cdp, `${origin}/player/?package=skip-tap-two-gates`);
  await touchTap(cdp, "[data-session-start]");
  await waitFor(cdp, gated("First message"), 15_000, "No first message with its gate");
  const first = message("First message");
  await waitFor(
    cdp,
    `(${first}?.getBoundingClientRect().bottom ?? Infinity) <= innerHeight`,
    8_000,
    "The first message did not come into view",
  );
  const point = await settled(
    cdp,
    first,
    "the first message",
    `return { x: Math.round(box.x + box.width / 2), y: Math.floor(box.bottom) - 9 };`,
    { scroll: false },
  );
  await value(cdp, HOLD_TAPS("Proceed"));
  return point;
}
const secondGate = gated("Another message");

/**
 * Each skip press keeps its own guard (#3089, the design round 104488): two skip taps' late clicks, in either order,
 * both stopped at Proceed, which a fresh tap then presses. A mouse skip whose click is lost leaves its next press, held
 * past the first's cleanup time, guarded, and another finger's cancelled press leaves the mouse's late click stopped.
 * Each case plays again after a missed replay (`untilJudged`).
 */
export async function pacingSkipTwoGatesScenario(cdp, origin) {
  for (const order of [
    [0, 1],
    [1, 0],
  ]) {
    await untilJudged(async () => {
      const point = await twoGates(cdp, origin);
      await touch(cdp, "touchStart", point);
      await touch(cdp, "touchEnd");
      await waitFor(cdp, secondGate, 8_000, "No second gate after the first skip tap");
      await touch(cdp, "touchStart", { x: point.x + 12, y: point.y });
      await touch(cdp, "touchEnd");
      await lateClicksStopped(
        cdp,
        proceedStopped(`Two skip taps' clicks in order ${order}`, order),
      );
      await touchTap(cdp, FOREGROUND);
      await waitFor(
        cdp,
        accepted,
        8_000,
        `A fresh tap on Proceed after order ${order} did not press it`,
      );
    });
  }

  await untilJudged(async () => {
    const point = await twoGates(cdp, origin);
    await pressAt(cdp, point);
    await waitFor(cdp, secondGate, 8_000, "No second gate after the mouse skip");
    const mouse = (type) =>
      cdp.call("Input.dispatchMouseEvent", { type, ...point, button: "left", clickCount: 1 });
    await mouse("mousePressed");
    await delay(3_000);
    await mouse("mouseReleased");
    await lateClicksStopped(cdp, proceedStopped("A mouse press held past the cleanup time", [1]));
    await physicalClick(cdp, FOREGROUND);
    await waitFor(
      cdp,
      accepted,
      8_000,
      "A fresh click on Proceed after the held press did not press it",
    );
  });

  await untilJudged(async () => {
    const point = await twoGates(cdp, origin);
    await pressAt(cdp, point);
    await waitFor(cdp, secondGate, 8_000, "No second gate after the mouse skip");
    await touch(cdp, "touchStart", point);
    await touch(cdp, "touchCancel");
    await touch(cdp, "touchStart", point);
    await touch(cdp, "touchEnd");
    await lateClicksStopped(
      cdp,
      proceedStopped("The mouse's click after another pointer's cancel", [0]),
    );
    await physicalClick(cdp, FOREGROUND);
    await waitFor(
      cdp,
      accepted,
      8_000,
      "A fresh click on Proceed after the cancel did not press it",
    );
  });
}

/**
 * A camera control stops its own `pointerdown` before it bubbles (`ViewfinderControls.vue`): after a mouse skip whose
 * click is lost, the mouse's next click on the mirror button flips the picture first time (#3089, 104488).
 */
export async function pacingSkipCameraScenario(cdp, origin) {
  await setViewport(cdp, 1280, 760);
  await cdp.call("Browser.setPermission", {
    origin,
    permission: { name: "camera" },
    setting: "granted",
  });
  await navigate(cdp, `${origin}/player/?package=skip-tap-camera`);
  await physicalClick(cdp, "[data-session-start]");
  const video = "document.querySelector('[data-viewfinder] video')";
  await waitFor(
    cdp,
    `${gated("First message")} && ${video}?.readyState >= 2`,
    15_000,
    "No first message with its gate beside a playing camera",
  );
  const point = await pressPoint(cdp, message("First message"), "First message");
  await value(cdp, HOLD_TAPS("Proceed"));
  await pressAt(cdp, point);
  await evaluate(cdp, "return window.__lateTaps('drop')");
  const mirrored = `${video}.classList.contains('viewfinder-mirrored')`;
  const before = await value(cdp, mirrored);
  await physicalClick(cdp, "[data-viewfinder-mirror]");
  await waitFor(
    cdp,
    `${mirrored} === ${!before}`,
    2_000,
    "The mirror button's first click after a skip press whose click was lost did not flip the picture",
  );
  await cdp.call("Browser.resetPermissions");
}

const SCROLLER = "document.querySelector('.transcript-scroll')";

/**
 * From a new session of `pacing-skip-scroll`, a mouse press held on its gated message while `move` moves the view, then
 * released where it went down: whether "Skipped." shows within 3 s. Fails where `move` left the view where it was, or
 * with `still` where it moved the view.
 */
async function heldWhileMoved(cdp, origin, move, still = false) {
  await setViewport(cdp, 1280, 800);
  await navigate(cdp, `${origin}/player/?package=pacing-skip-scroll`);
  await waitFor(cdp, `!!document.querySelector('[data-session-activation] button')`);
  await physicalClick(cdp, "[data-session-activation] button");
  await waitFor(
    cdp,
    gated("A held press skips me."),
    15_000,
    "No gate on the held press's message",
  );
  const point = await pressPoint(cdp, message("A held press skips me."), "the gated message");
  const button = (type) =>
    cdp.call("Input.dispatchMouseEvent", {
      type,
      x: point.x,
      y: point.y,
      button: "left",
      clickCount: 1,
    });
  const before = await value(cdp, `${SCROLLER}.scrollTop`);
  await button("mousePressed");
  await move();
  await delay(300);
  // A key scrolls smoothly, over the browser's frames, which a busy worker starts late (#9413).
  if (!still)
    await waitFor(
      cdp,
      `${SCROLLER}.scrollTop !== ${before}`,
      5_000,
      "The view did not move while the press was held",
    );
  else if ((await value(cdp, `${SCROLLER}.scrollTop`)) !== before)
    throw new Error("The view moved while the press was held");
  await button("mouseReleased");
  for (let waited = 0; waited < 3_000; waited += 100) {
    if (await value(cdp, `!!${message("Skipped.")}`)) return true;
    await delay(100);
  }
  return false;
}

/**
 * A press held on a gated message skips it at its release while the conversation scrolls by itself, as it does to
 * follow a message that entered, and does not where the player moves the view with a conversation key (#7641); a key
 * that cannot move the view, End at the conversation's end, leaves it a skip.
 */
export async function pacingSkipScrollScenario(cdp, origin) {
  if (!(await heldWhileMoved(cdp, origin, () => evaluate(cdp, `${SCROLLER}.scrollTop -= 40`))))
    throw new Error("A press held while the conversation scrolled by itself did not skip");
  if (await heldWhileMoved(cdp, origin, () => key(cdp, "PageUp")))
    throw new Error("A press held while a key moved the conversation skipped");
  if (!(await heldWhileMoved(cdp, origin, () => key(cdp, "End"), true)))
    throw new Error("A press held while End left the conversation at its end did not skip");
}
