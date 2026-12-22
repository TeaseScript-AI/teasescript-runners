// The figures of `phone-turns.mjs`'s turns, from the page's continuous record of a run (each document of its
// `turns.json`: `record` holds the page's notes, input events, animation frames and long animation frames; `inputs` the
// driver's). All times are the document's page time (`performance.now()`, ms).
//
// A turn starts at its release: an input turn at the page's first `pointerup` after the driver's mark; a turn the clock
// starts at the time its wake-up was planned for (a `setTimeout` deadline, the `wake` note the page writes before the
// request that wake-up's task sends), or at a media element's `ended` with a request within 100 ms. Each request belongs
// to one turn: an input turn's is its first request but an `observeTime` (the clock sends one when something is due),
// and a request already an input turn's starts no other. A clock turn is named by the engine's foreground
// action then (the page's `asked`, the driver's `waiting`). Turns may overlap: a turn's changes are looked for up to
// 1 s after its reply (or its release, without one), a clock turn's only after its reply. In ms from the release:
// - request, reply: the turn's request to the engine's Worker, and the Worker's reply with the same ID; an input turn
//   whose first request observes input before its answer (the first later request that observes nothing, within 1 s)
//   owns both, and its reply is the answer's;
// - change: the turn's first change in the room (a new conversation row, the foreground's controls or a dialog, the
//   Stage image's `src`); answerRow, nextRow: the player's answer's row and the next script row. A row is new when its
//   index is past every row's before the release (a row the list mounts again is not), and an answer when the page
//   noted its choice marker (a row's fifth field, #6980; in an older record, its text begins "›") or it is an input
//   turn's typed answer, whichever turn looks;
// - effect: what the turn is for: the Stage photo (`src` set) where it changes, else the start of audio (`play` to its
//   `playing`) where the reply starts a file (a `play` within 200 ms of the reply; the page notes a `play` only from the
//   start of a paused element, not a resume or a repeat's new round, a file played within 150 ms of its own `ended`;
//   the Playroom's data-URL sounds are left out),
//   else the next script row, else the first change. Its kind names a turn with such an effect "photo" or "audio
//   start", and any other by what was asked;
// - …Drawn: when the frame that first draws that change ends: the end of the long animation frame whose render starts
//   at or after it, where the change was made inside that frame or no frame began between them, else the first
//   animation frame after it plus one 60 Hz interval. A frame's start alone is earlier by up to a long frame's length
//   (#1802, 109328). Audio has no frame: its effect is drawn at `playing`;
// - stages, only for a request, reply and effect in that order: before (release to request), engine (request to reply,
//   the Worker's work and both messages), back (reply to the effect's change); frame (the change to its drawn frame:
//   render, style, layout, paint) for any effect; a row the Playroom shows before its request is off the path;
// - late: animation frames past the first, rounded up, before the effect is drawn (0 within 16.7 ms);
// - missed: animation frame slots with no frame in the 500 ms after the release, at 60 Hz;
// - forced: forced style and layout of the long animation frames' scripts that start from the release to the effect
//   drawn;
// - visibility: the page's `visibilityState` from the release to the effect drawn (to the turn's end without one): the
//   state noted last before the release, then each change, joined by "→"; "unknown" where the page noted none. A turn
//   hidden for part of its time is counted as any other, carrying its state.
// Records of the first version (no `record` note) have no row index (a row is new when its text is, and an answer when
// it begins "›" or is a word or number the driver types), `due` notes for wake-ups of 100 ms or more instead of `wake`
// (a request belongs to the latest within 100 ms before it), and a `play` for every call (a file played within 5 s
// before, or within 150 ms of its `ended`, is no start). A traced run's figures carry the trace's own cost.

const INTERVAL = 1000 / 60;
// The engine's foreground actions that end in time; the clock's turn while another waits is named "clock, <it> open".
const TIMED = new Set(["delay", "chatPacingGate", "mediaPlayback"]);
const WINDOW = 4000;
// Requests that keep or read the session rather than answer: not a turn's request.
const KEEPING = /capture|release|read|planMetadata|debug|trace|codeLines|drawCode/i;
const isRequest = (step) => step[1] === "engine>" && !KEEPING.test(String(step[2] ?? ""));
const idOf = (detail) => /(\d+)\s*$/.exec(String(detail ?? ""))?.[1] ?? null;

/** When the frame that first draws a change made at `at` ends; `null` for no `at`. */
export function drawnAt(record, at) {
  if (at === null) return null;
  const next = record.frames.find((t) => t > at);
  const long = record.loaf.find((frame) => frame.render > 0 && frame.render >= at);
  if (long && (long.start <= at || next === undefined || next >= long.start))
    return long.start + long.duration;
  return next === undefined ? null : next + INTERVAL;
}

/** Animation frame slots with no frame in the `windowMs` after `from`, gaps across either edge included. */
export function missedFrames(record, from, windowMs = 500) {
  const to = from + windowMs;
  const frames = record.frames;
  let missed = 0;
  for (let i = 1; i < frames.length; i++) {
    const [a, b] = [frames[i - 1], frames[i]];
    if (b < from) continue;
    if (a > to) break;
    const slots = Math.round((b - a) / INTERVAL) - 1;
    for (let k = 1; k <= slots; k++) {
      const t = a + (k * (b - a)) / (slots + 1);
      if (t >= from && t <= to) missed++;
    }
  }
  return missed;
}

/** Frames past the first before `ms` has passed: 0 within one 60 Hz interval; `null` for none. */
export const framesLate = (ms) =>
  ms === null ? null : Math.max(0, Math.ceil(ms / INTERVAL - 1e-9) - 1);

/** The page's `visibilityState` from `from` to `to`, as the header's `visibility` says. */
export function visibilityOver(record, from, to) {
  const notes = record.steps.filter(([, kind]) => kind === "visibility");
  const states = [notes.findLast(([t]) => t <= from), ...notes.filter(([t]) => t > from && t <= to)]
    .filter((note) => note !== undefined)
    .map(([, , state]) => state)
    .filter((state, i, all) => i === 0 || state !== all[i - 1]);
  return states.length ? states.join("→") : "unknown";
}

/**
 * The run's turns in order: the driver's input turns at their release, and the turns the clock or a media end starts,
 * each with `release`, `end` and its request's place in the notes (`requestIndex`, `null` for none); an input turn
 * whose release the page did not see is left out.
 */
export function turnsOf(record, inputs) {
  const steps = record.steps;
  const second = steps.some(([, kind]) => kind === "record");
  const claimed = new Set();
  const turns = [];
  for (const input of inputs) {
    const up = record.input.find(
      (event) =>
        event.type === input.release && event.at >= input.mark && event.at < input.mark + 3000,
    );
    if (!up) continue;
    const index = steps.findIndex(
      (step) =>
        step[0] >= up.at &&
        step[0] < up.at + 1500 &&
        isRequest(step) &&
        !/observeTime/.test(String(step[2])),
    );
    if (index >= 0) claimed.add(index);
    const answering =
      index >= 0 && /observeInput/.test(String(steps[index][2]))
        ? steps.findIndex(
            (step, j) =>
              j > index &&
              step[0] < steps[index][0] + 1000 &&
              isRequest(step) &&
              !/observe(Time|Input)/.test(String(step[2])),
          )
        : -1;
    if (answering >= 0) claimed.add(answering);
    turns.push({
      ...input,
      release: up.at,
      requestIndex: index >= 0 ? index : null,
      answerIndex: answering >= 0 ? answering : null,
    });
  }
  const anchor = second ? "wake" : "due";
  const used = new Set();
  let waiting = null;
  const waitingAt = [];
  steps.forEach(([, kind, detail], i) => {
    if (kind === "waiting" || kind === "asked") waiting = detail;
    waitingAt[i] = waiting;
  });
  steps.forEach((step, j) => {
    if (!isRequest(step) || claimed.has(j)) return;
    // The wake-up or media end it answers: the latest unused one within 100 ms before it.
    let i = j - 1;
    while (i >= 0 && step[0] - steps[i][0] <= 100) {
      const kind = steps[i][1];
      if ((kind === anchor || kind === "ended") && !used.has(i)) break;
      i--;
    }
    if (i < 0 || step[0] - steps[i][0] > 100) return;
    used.add(i);
    claimed.add(j);
    const [t, kind, detail] = steps[i];
    const named = waitingAt[i];
    turns.push({
      kind:
        kind === "ended"
          ? "media end"
          : TIMED.has(named)
            ? named
            : `clock, ${named ?? "unknown"} open`,
      how: kind === "ended" ? "ended" : "due",
      release: kind === "ended" ? t : detail,
      requestIndex: j,
      state: null,
    });
  });
  turns.sort((a, b) => a.release - b.release);
  turns.forEach((turn) => (turn.end = turn.release + WINDOW));
  return turns;
}

/** One turn's figures, each `null` where its step did not happen. */
export function turnFigures(record, turn, answers = new Set()) {
  const { release: r, end } = turn;
  const steps = record.steps;
  const second = steps.some(([, kind]) => kind === "record");
  const first = (from, test, until = end) => {
    if (from === null) return null;
    for (const step of steps) if (step[0] >= from && step[0] < until && test(step)) return step[0];
    return null;
  };
  const since = (t) => (t === null ? null : Math.round((t - r) * 10) / 10);
  const span = (a, b) => (a === null || b === null ? null : Math.round((b - a) * 10) / 10);
  const asked = turn.requestIndex === null ? null : steps[turn.requestIndex];
  const request = asked?.[0] ?? null;
  const id = idOf(steps[turn.answerIndex ?? turn.requestIndex]?.[2]);
  const reply = first(
    request,
    ([, kind, d]) =>
      kind === "engine<" && String(d).startsWith("reply") && (id === null || idOf(d) === id),
  );
  // Rows: new by index (or, in a first-version record, by text), an answer by its marker (or an older record's "›"),
  // the typed answer or `answers`.
  const before = steps.filter(([t, kind]) => kind === "row" && t < r);
  const last = Math.max(-1, ...before.map((step) => step[3] ?? -1));
  const seen = new Set(before.map((step) => step[2]));
  const isNew = (step) =>
    step[1] === "row" && (second ? (step[3] ?? -1) > last : !seen.has(step[2]));
  const typed = (text) =>
    turn.answer !== undefined ? text === turn.answer : !second && /^(seven|\d+)$/.test(text);
  const isAnswer = (step) =>
    answers.has(step[0]) ||
    step[4] === true ||
    (step[4] === undefined && String(step[2]).startsWith("›")) ||
    typed(String(step[2]).trim());
  const clock = turn.how === "due" || turn.how === "ended";
  const from = clock ? reply : r;
  const until = Math.min(end, (reply ?? r) + 1000);
  const change = first(
    from,
    (step) => isNew(step) || step[1] === "fg" || (step[1] === "src" && step[2] !== ""),
    until,
  );
  const answer = first(r, (step) => isNew(step) && isAnswer(step), until);
  const next = first(from, (step) => isNew(step) && !isAnswer(step), until);
  const photo = first(from, (step) => step[1] === "src" && step[2] !== "", until);
  const repeat = (t, file) =>
    !second &&
    steps.some(
      ([u, kind, detail]) =>
        detail === file &&
        u < t &&
        ((kind === "ended" && t - u < 150) || (kind === "play" && t - u < 5000)),
    );
  const started = steps.find(
    ([t, kind, detail]) =>
      kind === "play" &&
      reply !== null &&
      t >= reply &&
      t < Math.min(end, reply + 200) &&
      !String(detail).includes(";base64,") &&
      !repeat(t, detail),
  );
  const play = started?.[0] ?? null;
  const playing = first(play, ([, kind, d]) => kind === "playing" && d === started[2]);
  const kind = photo !== null ? "photo" : playing !== null ? "audio start" : turn.kind;
  const effect = photo ?? (playing !== null ? play : (next ?? change));
  const effectDrawn = photo === null && playing !== null ? playing : drawnAt(record, effect);
  const ordered = request !== null && reply !== null && request <= reply;
  const onPath = ordered && effect !== null && reply <= effect;
  const forced = record.loaf.reduce(
    (sum, frame) =>
      sum +
      frame.scripts
        .filter(([, start]) => effectDrawn !== null && start >= r && start <= effectDrawn)
        .reduce((s, script) => s + script[3], 0),
    0,
  );
  const effectFigure = since(effectDrawn);
  const changeFigure = since(drawnAt(record, change));
  return {
    kind,
    how: turn.how,
    label: turn.label ?? null,
    state: turn.state,
    request: since(request),
    engine: ordered ? span(request, reply) : null,
    answerRow: since(answer),
    answerDrawn: since(drawnAt(record, answer)),
    nextRow: since(next),
    nextDrawn: since(drawnAt(record, next)),
    photoDrawn: since(photo === null ? null : drawnAt(record, photo)),
    playing: since(playing),
    before: onPath ? span(r, request) : null,
    back: onPath ? span(reply, effect) : null,
    frame: span(effect, effectDrawn),
    effectDrawn: effectFigure,
    late: framesLate(effectFigure),
    visibility: visibilityOver(record, r, effectDrawn ?? end),
    changeDrawn: changeFigure,
    changeLate: framesLate(changeFigure),
    missed: missedFrames(record, r),
    forced: Math.round(forced),
    effectAt: effect,
    answerAt: answer,
    replyAt: reply,
  };
}

const clockTurn = (turn) => turn.how === "due" || turn.how === "ended";

/**
 * The figures of `turns` (`turnsOf`'s), each effect charged to one turn: an input turn's before a clock turn's, and
 * among clock turns the one whose reply came last before it. A turn it is not charged to (a clock tick that showed
 * nothing, overlapping a turn that did) keeps its request and engine figures and has no effect, change, answer or
 * forced time. An input turn's answer row is an answer for every turn.
 */
export function figuresOf(record, turns) {
  const answers = new Set(
    turns.filter((turn) => !clockTurn(turn)).map((turn) => turnFigures(record, turn).answerAt),
  );
  const figures = turns.map((turn) => turnFigures(record, turn, answers));
  const owner = new Map();
  figures.forEach((figure, i) => {
    if (figure.effectAt === null) return;
    const held = owner.get(figure.effectAt);
    const wins =
      held === undefined ||
      (clockTurn(turns[held]) &&
        (!clockTurn(turns[i]) ||
          (figure.replyAt ?? -Infinity) > (figures[held].replyAt ?? -Infinity)));
    if (wins) owner.set(figure.effectAt, i);
  });
  const none = { before: null, back: null, frame: null, effectDrawn: null, late: null };
  const unseen = {
    nextRow: null,
    nextDrawn: null,
    photoDrawn: null,
    playing: null,
    answerRow: null,
  };
  const gone = { answerDrawn: null, effectAt: null, answerAt: null, forced: 0 };
  return figures.map((figure, i) =>
    figure.effectAt === null || owner.get(figure.effectAt) === i
      ? figure
      : {
          ...figure,
          ...none,
          ...unseen,
          ...gone,
          kind: turns[i].kind,
          changeDrawn: null,
          changeLate: null,
          visibility: visibilityOver(record, turns[i].release, turns[i].end),
        },
  );
}

/** The median and range of `values`, ignoring `null`, as text: "median (min–max)", with "n k" where some are missing. */
export function cell(values) {
  const kept = values.filter((value) => value !== null).sort((a, b) => a - b);
  if (kept.length === 0) return "-";
  const mid = kept.length >> 1;
  const median = kept.length % 2 ? kept[mid] : (kept[mid - 1] + kept[mid]) / 2;
  const round = (value) => Math.round(value);
  const range = `${round(median)} (${round(kept[0])}–${round(kept.at(-1))})`;
  return kept.length < values.length ? `${range} n ${kept.length}` : range;
}

const COLUMNS = [
  "before",
  "engine",
  "back",
  "frame",
  "effectDrawn",
  "late",
  "changeDrawn",
  "changeLate",
  "missed",
  "forced",
];

/** A table of figures by `keyOf` (a figure's kind by default), a row per key in first-seen order with its count. */
export function summary(figures, keyOf = (figure) => figure.kind) {
  const groups = new Map();
  for (const figure of figures) {
    const key = keyOf(figure);
    if (key === null) continue;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(figure);
  }
  const lines = [
    `| turn (n) | ${COLUMNS.join(" | ")} |`,
    `| --- |${" --- |".repeat(COLUMNS.length)}`,
  ];
  for (const [key, group] of groups)
    lines.push(
      `| ${key} (${group.length}) | ${COLUMNS.map((column) => cell(group.map((f) => f[column]))).join(" | ")} |`,
    );
  return lines.join("\n");
}

// The parts of a thread's time in a trace, by the innermost event running: style and layout inside script are forced.
// A message task runs no frame, so its style and layout are forced too: the microtasks it runs (Vue's update, an `await`
// continuing) have no event of their own.
const SCRIPT =
  /^(FunctionCall|EventDispatch|TimerFire|FireAnimationFrame|v8\.callFunction|V8\.Execute|RunMicrotasks|EvaluateScript|v8\.run|FireIdleCallback|ResizeObserver|IntersectionObserverController::computeIntersections)$/;
const FORCING = /^HandlePostMessage$/;
// The profiler's pseudo-frames for time that runs no script.
const NOT_SCRIPT = /^\((idle|program|garbage collector|root)\)$/;
const PARTS = [
  [/^(UpdateLayoutTree|RecalculateStyles)$/, "style"],
  [/^Layout$/, "layout"],
  [
    /^(Paint|PrePaint|Layerize|UpdateLayer|UpdateLayerTree|CompositeLayers|Commit|PaintImage)$/,
    "paint",
  ],
  [/GC/, "garbage collection"],
  [/Compile|^ParseHTML|^ParseAuthorStyleSheet|^v8\.parse/i, "parse and compile"],
  [/^(Decode Image|ImageDecodeTask|Decode LazyPixelRef)$/, "image decode"],
];

/**
 * A thread's ms by part between `from` and `to` (trace µs): each moment to the innermost complete event running, as
 * script, style, layout, paint, garbage collection, parse and compile, image decode or "other <name>" (style and layout
 * inside script forced), else "idle". Profiler `samples` (`{ t` µs`, step` ms`, stack }`, innermost first) move the
 * script they sample inside an "other" event to "script".
 */
export function threadSplit(events, from, to, samples = []) {
  const shown = events
    .filter((e) => e.ph === "X" && (e.dur ?? 0) > 0 && e.ts < to && e.ts + e.dur > from)
    .sort((a, b) => a.ts - b.ts || (b.dur ?? 0) - (a.dur ?? 0));
  const parts = {};
  const add = (part, us) => us > 0 && (parts[part] = (parts[part] ?? 0) + us / 1000);
  const name = (e, inScript) => {
    const part = PARTS.find(([pattern]) => pattern.test(e.name))?.[1];
    if ((part === "style" || part === "layout") && inScript) return `forced ${part}`;
    if (part) return part;
    return SCRIPT.test(e.name) ? "script" : `other ${e.name}`;
  };
  // Walk the moments where an event starts or ends; at each, the innermost open event owns the time since.
  const marks = [];
  for (const e of shown) {
    marks.push([Math.max(e.ts, from), 1, e]);
    marks.push([Math.min(e.ts + (e.dur ?? 0), to), -1, e]);
  }
  marks.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const open = [];
  const others = [];
  let last = from;
  for (const [t, kind, e] of marks) {
    const inner = open.at(-1);
    const part = inner
      ? name(
          inner,
          open.slice(0, -1).some((o) => SCRIPT.test(o.name) || FORCING.test(o.name)),
        )
      : "idle";
    add(part, t - last);
    if (part.startsWith("other ") && t > last) others.push([last, t, part]);
    last = t;
    if (kind === 1) open.push(e);
    else open.splice(open.lastIndexOf(e), 1);
  }
  add("idle", to - last);
  for (const { t, step, stack } of samples) {
    if (t < from || t >= to || !stack.length || NOT_SCRIPT.test(stack[0].functionName ?? ""))
      continue;
    const held = others.find(([start, end]) => t >= start && t < end);
    if (!held) continue;
    const ms = Math.min(step, (held[1] - t) / 1000, parts[held[2]]);
    parts[held[2]] -= ms;
    add("script", ms * 1000);
  }
  return parts;
}
