// The script the page-timed server puts at the head of the Playroom's page (`serve.mjs`), so that the page times its
// own turns: with no debugger attached on the phone's plain play; a dry play's touches come over a DevTools session,
// and a traced play has tracing attached (`pass.mjs`). It reads the page only as a page: the release's event, rows appearing, the
// Stage photo's address, animation frames, `visibilityState`. Each note goes to the serving server as
// `POST /page-timing`, JSON:
// - `hello`: `userAgent`, `dpr` and `visibility`, once;
// - `touch`: each `pointerdown`'s client point (`x`, `y`) and the tag of its target, 2.5 s after it;
// - `offer`: what a driver may tap once the room has been still for 600 ms and no turn is open: `start` (the Start
//   control's centre, or null), `buttons` (each shown foreground button's `label` and centre `at`), `ended`, `dpr`;
//   only when it differs from the last offer; with `timer`, a visible timer's ticking leaves the room still;
// - `turn`, 2.5 s after each primary `pointerup`: `label` (the button's text), `release` (the event's own timestamp),
//   `visibility` (the state at the release, then each change), and for `answer` (a new row `answerRow` takes), `nextRow`
//   (the first new row that is not one) and `photo` (the Stage photo's new address): `{ at, ran }`, the change's time
//   in the task that made it and when the frame callback after it ran, the moment that frame starts to be made; null
//   where it did not come.
// With the frame loop (`pageScript({ frames: true })`, #5473), a `turn` also has `frames`, the timestamp of each frame
// callback from the release to the first past 500 ms after it, from a callback chain the release starts;
// `frameBefore`, the start of the frame current at the release (`document.timeline.currentTime`), and `frameDown`, the
// same at the primary pointer's `pointerdown`, for a release whose own stamp is later than it (`slots.mjs` reads them);
// and `mark`, the `name` and `at` (its `startTime`) of a user-timing mark made in the release's handler, by which a
// trace's clock is set against the page's (`trace-figures.mjs`). The loop adds a callback to each frame of the window.
// Every note has `kind`, `seq` (from 1) and `now`; times are the page's `performance.now()`, ms.

/**
 * Whether a conversation row is a player's answer: it holds the choice marker (`TranscriptMessage.vue`), whatever a
 * screen reader hears before it (#6980).
 */
export function answerRow(row) {
  return row.querySelector(".choice-marker") !== null;
}

/** The page's side, run as the first script of the page; it must use nothing outside itself but `answerRow`. */
export function pageTiming({ frames = false } = {}) {
  // A browser's globals, which the repository's lint does not know in a Node module.
  const { document, navigator, requestAnimationFrame, MutationObserver, Element } = globalThis;
  let seq = 0;
  const post = (kind, data) =>
    void fetch("/page-timing", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ kind, seq: (seq += 1), now: performance.now(), ...data }),
      keepalive: true,
    }).catch(() => {});
  const shown = (element) =>
    element.getClientRects().length > 0 &&
    !element.disabled &&
    element.getAttribute("aria-disabled") !== "true";
  const centre = (element) => {
    const box = element.getBoundingClientRect();
    return [Math.round(box.left + box.width / 2), Math.round(box.top + box.height / 2)];
  };
  const ROWS = ".transcript-entry[data-index]";
  const PHOTO = "img.stage-media:not([data-stage-preview])";
  const lastRow = () =>
    Math.max(-1, ...[...document.querySelectorAll(ROWS)].map((row) => Number(row.dataset.index)));
  const photoSrc = () => document.querySelector(PHOTO)?.getAttribute("src") ?? null;

  post("hello", {
    userAgent: navigator.userAgent,
    dpr: globalThis.devicePixelRatio,
    visibility: document.visibilityState,
  });

  let turn = null;
  let releases = 0;
  // The frame current at each primary pointer's `pointerdown`, by pointer.
  const downFrames = new Map();
  document.addEventListener("visibilitychange", () =>
    turn?.visibility.push(document.visibilityState),
  );
  document.addEventListener(
    "pointerdown",
    (event) => {
      if (frames && event.isPrimary)
        downFrames.set(event.pointerId, document.timeline?.currentTime ?? null);
      const touch = { x: event.clientX, y: event.clientY, target: event.target?.tagName ?? null };
      setTimeout(() => post("touch", touch), 2500);
    },
    { capture: true },
  );
  document.addEventListener(
    "pointerup",
    (event) => {
      if (!event.isPrimary) return;
      const mark = frames ? performance.mark(`turn-release-${(releases += 1)}`) : null;
      const current = {
        label: event.target?.closest?.("button")?.textContent?.trim().slice(0, 30) ?? "",
        release: event.timeStamp,
        rowsBefore: lastRow(),
        srcBefore: photoSrc(),
        visibility: [document.visibilityState],
        answer: null,
        nextRow: null,
        photo: null,
      };
      if (frames)
        Object.assign(current, {
          frames: [],
          frameBefore: document.timeline?.currentTime ?? null,
          frameDown: downFrames.get(event.pointerId) ?? null,
          mark: { name: mark.name, at: mark.startTime },
        });
      turn = current;
      if (frames) {
        const tick = (time) => {
          current.frames.push(time);
          if (time < current.release + 500) requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      }
      setTimeout(() => {
        if (turn === current) turn = null;
        const { label, release, visibility, answer, nextRow, photo } = current;
        const loop = frames
          ? {
              frames: current.frames,
              frameBefore: current.frameBefore,
              frameDown: current.frameDown,
              mark: current.mark,
            }
          : {};
        post("turn", { label, release, visibility, answer, nextRow, photo, ...loop });
        offerSoon();
      }, 2500);
    },
    { capture: true },
  );
  const changed = (current, field, at) => {
    const change = { at, ran: null };
    current[field] = change;
    requestAnimationFrame(() => (change.ran = performance.now()));
  };
  const newPhoto = (current, image) =>
    current.photo === null &&
    image.matches(PHOTO) &&
    (image.getAttribute("src") ?? "") !== "" &&
    image.getAttribute("src") !== current.srcBefore;
  new MutationObserver((records) => {
    const current = turn;
    if (current === null) return;
    const at = performance.now();
    for (const record of records) {
      if (record.type === "attributes") {
        if (newPhoto(current, record.target)) changed(current, "photo", at);
        continue;
      }
      for (const node of record.addedNodes) {
        if (!(node instanceof Element)) continue;
        for (const row of node.matches(ROWS) ? [node] : node.querySelectorAll(ROWS)) {
          if (Number(row.dataset.index) <= current.rowsBefore) continue;
          const answer = answerRow(row);
          if (answer && current.answer === null) changed(current, "answer", at);
          else if (!answer && current.nextRow === null) changed(current, "nextRow", at);
        }
        const image = node.matches(PHOTO) ? node : node.querySelector(PHOTO);
        if (image !== null && newPhoto(current, image)) changed(current, "photo", at);
      }
    }
  }).observe(document, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ["src"],
  });

  let offerTimer;
  let lastOffer = "";
  function offerSoon() {
    clearTimeout(offerTimer);
    offerTimer = setTimeout(offer, 600);
  }
  function offer() {
    if (turn !== null) return offerSoon();
    const start = [...document.querySelectorAll("[data-session-start]")].find(shown);
    const state = {
      start: start === undefined ? null : centre(start),
      buttons: [...document.querySelectorAll("[data-foreground-controls] button")]
        .filter(shown)
        .map((button) => ({
          label: button.textContent?.trim().slice(0, 30) ?? "",
          at: centre(button),
        })),
      ended: document.querySelector("[data-session-end-dialog]") !== null,
      dpr: globalThis.devicePixelRatio,
    };
    const key = JSON.stringify(state);
    if (key === lastOffer) return;
    lastOffer = key;
    post("offer", state);
  }
  new MutationObserver(offerSoon).observe(document, {
    subtree: true,
    childList: true,
    attributes: true,
  });
  offerSoon();
}

// A visible timer and its region (`TimerRegion.vue`) change every second: with `timer`, the offer's observer passes over
// a batch of their changes alone. Without it the script is the one the phone baseline measures, unchanged.
const OBSERVER = "new MutationObserver(offerSoon)";
const TIMER_OBSERVER = `new MutationObserver((records) => { if (!records.every((record) => record.target instanceof Element && record.target.closest('[role="timer"], .timer-region') !== null)) offerSoon(); })`;

/**
 * The page's `<script>` element's text, with the frame loop where `frames`, carrying `answerRow`; with `timer`, for a
 * package that shows a timer, its ticking leaves the room still.
 */
export function pageScript({ frames = false, timer = false } = {}) {
  let timing = String(pageTiming);
  if (timer) {
    if (timing.split(OBSERVER).length !== 2)
      throw new Error(`pageTiming has no single ${OBSERVER}`);
    timing = timing.replace(OBSERVER, TIMER_OBSERVER);
  }
  return `(() => {\nconst answerRow = ${answerRow};\n(${timing})(${JSON.stringify({ frames })});\n})();`;
}
export const PAGE_SCRIPT = pageScript();

/**
 * A script that stores each Playroom preference `KEY=VALUE` (`pass.mjs --preference`) before the Playroom starts, so
 * that a pass on a fresh origin plays an A/B option; it throws for a key other than `player-` and lower-case letters,
 * digits and hyphens, or a value other than letters, digits, dots and hyphens.
 */
export function preferenceScript(entries) {
  return entries
    .map((entry) => {
      const match = /^(player-[a-z0-9-]+)=([A-Za-z0-9.-]+)$/u.exec(entry);
      if (!match)
        throw new Error(`--preference takes KEY=VALUE, KEY beginning "player-": ${entry}`);
      return `localStorage.setItem(${JSON.stringify(match[1])}, ${JSON.stringify(match[2])});`;
    })
    .join("");
}
