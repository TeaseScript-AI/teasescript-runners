// Debug's Random draws on a session of generated code (#3027, docs/DEBUGGER.md "Random draws"), on the `debug-random`
// fixture in its debug room: the picker at each kind of author's draw, Next time and the sites' list, what waits while
// the picker asks, Step into a draw, a timer's round in catch-up, a reload and a lost Worker while a draw waits, and the
// page's construction: the debug form before a control, the shown session holding it, a kept draw's natural outcome at
// Continue, and the wait dialog over the picker.
import {
  addInitScript,
  delay,
  evaluate,
  key,
  loaded,
  navigate,
  physicalClick,
  physicalClickOn,
  pressAt,
  pressEnter,
  pressEscape,
  pressPoint,
  removeInitScript,
  setViewport,
  swipe,
  touchTapOn,
  typeInto,
  value,
  visible,
  waitFor,
} from "../driver.mjs";
// Each loss here is `loseEngines`'s, which fails the scenario if a lost Worker answers.
import { loseEngines, recordEngine } from "../engine-loss.mjs";
import { layoutWindow } from "../layout-shift.mjs";

const START = "[data-session-start]";
const LAUNCHER = '[data-tools-focus="launcher:Debug"]';
const SWITCH = "[data-debug-random-active]";
const PICKER = "[data-random-draw-picker]";
const STOP = "[data-session-error-dialog]";
const STEP = '[data-debug-steps-action="step"]';
const RUN = '[data-debug-steps-action="run"]';
const WAIT = "[data-session-wait-dialog]";
// `nextPicker`, `answer` and the opening's outcome wait on the engine Worker's reply, which a loaded worker can give
// after more than 8 s, correctly (#5332); bounded as the driver's first view.
const REPLY_MS = 30_000;
// The session's clock reached the timer before +1 min in 6 of 26 rooms on a loaded laptop at threefold CPU throttling
// (#5803).
const TIMER_ROOMS_AT_MOST = 3;
// A minute's catch-up, from the answer to the jump's log line, at sixfold page throttling (#5803).
const CATCH_UP_MS = 45_000;
const LOG_LINES = `[...document.querySelectorAll('[data-debug-log] li')].map((line) => line.textContent.trim())`;

/**
 * What stops the scenario, or `null`: a jump whose last time step, the last of `steps` (`stepTime` posts with their
 * replies, `recordPosts`), was refused, as when the Playroom's own clock reads the session between two of its steps
 * (#6573). Its log line, `logged`, only shows it: the skipped time it says leaves out the real time that clock read,
 * so a whole minute can read "59 s".
 */
export function refusedJumpFault(steps, logged) {
  if (steps.at(-1)?.reply !== "failed") return null;
  return `+1 min advanced by less than a minute, its last time step refused (#6573): Debug's log reads ${JSON.stringify(logged)}`;
}

/**
 * Records each request posted to an engine Worker from the next page load on, in order with the replies (`at`,
 * `repliedAt`): the Worker, op, whether it carries a random control, plan token, `resolveDraw`'s resolution (`natural`,
 * `untried`, else `chosen`), `stepTime`'s target, `adoptRandom`'s session, `continue`'s capture as JSON, `drawCode`'s
 * site, and the reply's kind (`loadDebugForm`'s `available`), `empty` (no result) and session.
 */
function recordPosts(cdp) {
  return addInitScript(
    cdp,
    `{ const Base = window.Worker; window.__randomWorkers = []; window.__randomPosts = []; let order = 0;
       window.Worker = class extends Base {
         constructor(...args) {
           super(...args);
           ${recordEngine("args[0]")}
           const worker = window.__randomWorkers.push(this) - 1;
           this.addEventListener('message', ({ data }) => {
             if (data?.kind !== 'reply') return;
             const post = window.__randomPosts.find((each) => each.worker === worker && each.id === data.id);
             if (post) Object.assign(post, { repliedAt: order++,
               reply: data.ok ? (data.result?.outcome?.kind ?? data.result?.kind ?? 'ok') : 'failed',
               empty: data.result == null, pendingDraw: data.result?.drawId ?? null, session: data.session ?? null });
           });
         }
       };
       const post = Base.prototype.postMessage;
       Base.prototype.postMessage = function (message, ...rest) {
         if (typeof message?.op === 'string') {
           const intent = message.args?.intent ?? message.args?.random?.intent;
           const outcome = message.args?.outcome;
           window.__randomPosts.push({ worker: window.__randomWorkers.indexOf(this), id: message.id, op: message.op,
             at: order++, control: intent?.control != null, plan: message.args?.plan ?? null,
             resolution: message.op === 'resolveDraw' ? (typeof outcome === 'string' ? outcome : 'chosen') : null,
             targetMs: message.args?.targetMs ?? null,
             drawId: message.op === 'resolveDraw' ? message.args.drawId : null,
             site: message.op === 'drawCode' ? (message.args?.site?.id ?? null) : null,
             adopted: message.op === 'adoptRandom' ? message.args.session : null,
             capture: message.op === 'continue' ? JSON.stringify(message.args?.capture ?? null) : null });
         }
         return Reflect.apply(post, this, [message, ...rest]);
       }; }`,
  );
}
const posts = (cdp) => value(cdp, "window.__randomPosts");
/**
 * Throws unless, on the last Worker in `trace`, some request carries a control and each one that does was posted after
 * that Worker answered a `loadDebugForm` as `available`: for its own plan where it is a `start`, and for the plan of the
 * request that introduced its session where it is an `adoptRandom`. Where `controlled` is false, throws unless no
 * request carries one. Returns that Worker's requests.
 */
function formBeforeControl(trace, controlled, what) {
  const last = Math.max(...trace.map(({ worker }) => worker));
  const own = trace.filter(({ worker }) => worker === last);
  const carrying = own.filter(({ control }) => control);
  const ops = own.map(({ op, control: carried }) => (carried ? `${op}+control` : op)).join(", ");
  if (!controlled) {
    if (carrying.length > 0) throw new Error(`${what}: a control without the debug form: ${ops}`);
    return own;
  }
  const introducedBy = (session, at) =>
    own.find(
      (each) =>
        each.session === session &&
        each.repliedAt < at &&
        ((each.op === "start" && each.reply === "ok") ||
          (each.op === "restoreKept" && each.reply === "restored")),
    );
  const planOf = (each) =>
    each.op === "start"
      ? each.plan
      : each.op === "adoptRandom"
        ? (introducedBy(each.adopted, each.at)?.plan ?? null)
        : undefined;
  const loaded = (each) =>
    own.some(
      (form) =>
        form.op === "loadDebugForm" &&
        form.reply === "available" &&
        form.repliedAt < each.at &&
        (planOf(each) === undefined || form.plan === planOf(each)),
    );
  if (carrying.length === 0 || !carrying.every(loaded))
    throw new Error(`${what}: no control after its plan's debug form was loaded: ${ops}`);
  return own;
}

/** Throws unless `actual` and `expected` have the same JSON. */
function same(actual, expected, what) {
  if (JSON.stringify(actual) !== JSON.stringify(expected))
    throw new Error(
      `${what}: expected ${JSON.stringify(expected)}, received ${JSON.stringify(actual)}`,
    );
}

const pressable = (expression) => `(() => {
  const element = ${expression};
  const box = element?.getBoundingClientRect();
  return !!box && box.width > 0 && element.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
})()`;
const query = (selector) => `document.querySelector(${JSON.stringify(selector)})`;
const ROWS = `[...document.querySelectorAll('.transcript-entry')].map((entry) => entry.textContent.trim())`;
const choiceButton = (label) =>
  `[...document.querySelectorAll('[data-foreground-controls] button')].find((button) => button.textContent.trim() === ${JSON.stringify(label)})`;
const stopText = `(${query(STOP)}?.textContent.replace(/\\s+/g, ' ').trim() ?? null)`;
const shows = (selector) => `!!${query(selector)}`;
// An outcome button's label as it shows: its text without the count a screen reader hears.
const LABEL = `(button) => [...button.childNodes].filter((node) => !(node instanceof Element && node.classList.contains('sr-only'))).map((node) => node.textContent).join(' ').replace(/\\s+/g, ' ').trim()`;
const PICKER_VIEW = `(() => {
  const picker = ${query(PICKER)};
  if (!picker) return null;
  const all = (selector) => [...picker.querySelectorAll(selector)];
  return {
    kind: picker.dataset.randomDrawKind,
    site: picker.dataset.randomDrawSite,
    // The draw's file as its reveal names it, or as it shows where it fits: folders, then the name.
    location: (() => { const shown = picker.querySelector('[data-random-draw-location]'); const name = shown?.querySelector('[data-path-reveal]')?.getAttribute('aria-label'); return name ? name.split(' / ') : shown ? [...(shown.querySelector('.location-label .location-folders')?.textContent.split('/') ?? []), shown.querySelector('.location-label > span')?.textContent].map((part) => part?.trim()).filter(Boolean) : []; })(),
    code: !!picker.querySelector('[data-random-draw-source]'),
    outcomes: all('[data-random-draw-outcome]').map(${LABEL}),
    field: !!picker.querySelector('[data-random-draw-value]'),
    hint: picker.querySelector('[data-random-draw-hint]')?.textContent.trim() ?? null,
    items: all('[data-random-draw-item]').map((each) => each.textContent.replace(/\\s+/g, ' ').trim()),
    history: !!picker.querySelector('[data-random-draw-history]'),
    focusRandom: document.activeElement === picker.querySelector('[data-random-draw-natural]'),
  };
})()`;
const SITES = `[...document.querySelectorAll('[data-debug-random-site]')].map((each) => each.firstElementChild.textContent.replace(/\\s+/g, ' ').trim())`;
// What the page shows, for a failure's message: the start button, the conversation's controls and last rows, and the
// wait dialog.
const PAGE = `({ start: ${query(START)}?.textContent.trim() ?? null, controls: [...document.querySelectorAll('[data-foreground-controls] button')].map((button) => button.textContent.trim()), rows: ${ROWS}.slice(-4), wait: ${shows(WAIT)} })`;
const STEPS_LINE = `[${query("[data-debug-steps-line]")}?.textContent.trim(), ${query("[data-debug-steps-place]")}?.textContent.trim()].filter(Boolean).join(' ')`;

/** Opens the Debug panel where it is not in view; a launcher press while the narrow drawer moves gets another. */
async function openPanel(cdp) {
  const now = query('[data-debug-tab="now"]');
  for (let presses = 0; !(await value(cdp, pressable(now))); presses += 1) {
    if (presses === 3) throw new Error("The Debug panel did not open");
    if (!(await value(cdp, visible(LAUNCHER))))
      await physicalClick(cdp, "[data-player-top-bar] [data-sidebar=trigger]");
    await waitFor(cdp, visible(LAUNCHER), 8_000, "the Debug launcher");
    await physicalClick(cdp, LAUNCHER);
    await waitFor(cdp, pressable(now), 3_000).catch(() => {});
  }
}
/** Presses the element `expression` gives once a press reaches it, past the narrow screen's panel. */
async function press(cdp, expression, what) {
  await waitFor(cdp, `!!${expression}`, 8_000, what);
  if (!(await value(cdp, pressable(expression)))) await pressEscape(cdp);
  await waitFor(cdp, pressable(expression), 8_000, `a press on ${what}`);
  await physicalClickOn(cdp, expression, what);
}
/** The debug room's start page with the Debug panel open, at `width`. */
async function debugRoom(cdp, origin, [width, height] = [1440, 900]) {
  await setViewport(cdp, width, height);
  await navigate(cdp, `${origin}/player/?package=debug-random&room=debug`);
  await waitFor(cdp, visible(START), 8_000, "the start page");
  await openPanel(cdp);
}
async function chooseOutcomes(cdp) {
  await openPanel(cdp);
  await waitFor(cdp, shows(SWITCH), 8_000, "Choose outcomes");
  await physicalClick(cdp, SWITCH);
  await waitFor(cdp, `${query(SWITCH)}?.getAttribute('aria-checked') === 'true'`);
}
/** Presses the conversation's button `label` and waits until the press was taken. */
async function choose(cdp, label) {
  await waitFor(cdp, `!!${choiceButton(label)}`, 8_000, `the "${label}" button`);
  const rows = await value(cdp, `${ROWS}.length`);
  await press(cdp, choiceButton(label), `"${label}"`);
  await waitFor(
    cdp,
    `!${choiceButton(label)} || ${ROWS}.length > ${rows} || ${shows(PICKER)}`,
    8_000,
    `the "${label}" press`,
  );
}
/** The picker once it shows, else what stopped the session. */
async function nextPicker(cdp, ms = REPLY_MS) {
  for (const deadline = Date.now() + ms; Date.now() < deadline; await delay(50)) {
    const seen = await value(cdp, `({ picker: ${PICKER_VIEW}, stop: ${stopText} })`);
    if (seen.picker !== null || seen.stop !== null) return seen;
  }
  return value(cdp, `({ picker: ${PICKER_VIEW}, stop: ${stopText} })`);
}
async function picker(cdp, kind) {
  const seen = await nextPicker(cdp);
  if (seen.picker?.kind !== kind)
    throw new Error(
      `Expected the picker at a ${kind} draw: ${JSON.stringify(seen)}; the page: ${JSON.stringify(await value(cdp, PAGE))}`,
    );
  return seen.picker;
}
const inPicker = (expression) =>
  `(() => { const picker = ${query(PICKER)}; return picker && ${expression}; })()`;
const outcome = (label) =>
  inPicker(
    `[...picker.querySelectorAll('[data-random-draw-outcome]')].find((button) => (${LABEL})(button).split(' ×')[0] === ${JSON.stringify(label)})`,
  );
// The picker's draw's file, shown as how many paths and whether in the code block, how many tools show, and whether
// the file and every tool end above the code's scrolling area.
const CODE_HEADER = `(() => {
  const picker = ${query(PICKER)};
  const frame = picker.querySelector('[data-random-draw-source] [data-code-block-frame]');
  const code = frame.querySelector('[data-code-block]').getBoundingClientRect();
  const paths = picker.querySelectorAll('[data-random-draw-location]');
  const tools = [...frame.querySelectorAll('[data-code-block-tools] button')].filter((tool) => tool.checkVisibility({ visibilityProperty: true }));
  return {
    paths: paths.length,
    pathInBlock: frame.contains(paths[0]),
    tools: tools.length,
    aboveCode: [paths[0], ...tools].every((each) => !!each && each.getBoundingClientRect().bottom <= code.top),
  };
})()`;
// The picker's code is in: its lines show, or the latest `drawCode` reply for its site (`recordPosts`) holds none.
const CODE_IN = `${shows(`${PICKER} [data-random-draw-source] [data-code-line]`)} || (() => {
  const site = ${query(PICKER)}?.dataset.randomDrawSite;
  const asked = (window.__randomPosts ?? []).findLast((each) => each.op === 'drawCode' && each.site === site);
  return asked?.repliedAt !== undefined && (asked.reply === 'failed' || asked.empty);
})()`;
/**
 * Answers the draw shown: an outcome's label, `natural` (Random), `untried` (Least tried), a number typed into Outcome,
 * or `down` (the first item moved down, then Use this order); waits until the draw went. Presses once the picker's code
 * is in (#6520).
 */
async function answer(cdp, how) {
  await waitFor(cdp, CODE_IN, REPLY_MS, "the draw's code");
  const before = await value(
    cdp,
    `({ site: ${query(PICKER)}?.dataset.randomDrawSite, rows: ${ROWS}.length })`,
  );
  const use = inPicker(`picker.querySelector('[data-random-draw-use]')`);
  if (how === "natural")
    await physicalClickOn(
      cdp,
      inPicker(`picker.querySelector('[data-random-draw-natural]')`),
      "Random",
    );
  else if (how === "untried")
    await physicalClickOn(
      cdp,
      inPicker(`picker.querySelector('[data-random-draw-untried]')`),
      "Least tried",
    );
  else if (how === "down") {
    await physicalClickOn(
      cdp,
      inPicker(`picker.querySelector('[aria-label="Move down"]')`),
      "Move down",
    );
    await physicalClickOn(cdp, use, "Use this order");
  } else if (typeof how === "number") {
    await typeInto(cdp, `${PICKER} [data-random-draw-value]`, String(how));
    await physicalClickOn(cdp, use, "Use this value");
  } else await physicalClickOn(cdp, outcome(how), how);
  await waitFor(
    cdp,
    `(() => { const picker = ${query(PICKER)}; return !picker || picker.dataset.randomDrawSite !== ${JSON.stringify(before.site)} || ${ROWS}.length > ${before.rows}; })()`,
    REPLY_MS,
    "the draw to go on",
  );
}
async function setNext(cdp, option) {
  const item = `${PICKER} [data-random-draw-next-option="${option}"]`;
  await physicalClick(cdp, item);
  await waitFor(cdp, `${query(item)}?.dataset.state === 'checked'`);
}
// What the six kinds said: a row's text holds its speaker too, so each is read by its words.
const KINDS_SAID = `${ROWS}.map((row) => /(?:chance|integer|pick|weighted|number) \\S+$|order \\S \\S \\S$/.exec(row)?.[0]).filter(Boolean)`;
async function noFault(cdp, what) {
  same(await value(cdp, stopText), null, `${what}: the session goes on`);
}

const FIELD = `${PICKER} [data-random-draw-value]`;
const USE = `${PICKER} [data-random-draw-use]`;
/**
 * At a phone's size and at the scenario's own, a typed value the Outcome field refuses, and its correction, move
 * neither the field nor the picker's actions and Next time's options (#5613).
 */
async function refusalKeepsLayout(cdp) {
  const stay = [
    FIELD,
    USE,
    `${PICKER} [data-random-draw-untried]`,
    `${PICKER} [data-random-draw-natural]`,
    ...["ask", "random", "untried"].map(
      (option) => `${PICKER} [data-random-draw-next-option="${option}"]`,
    ),
  ];
  for (const [width, height] of [
    [360, 667],
    [1440, 900],
  ]) {
    await setViewport(cdp, width, height);
    // The press scrolls the field into view first where it is not: before the window, so that the window sees no scroll.
    await pressPoint(cdp, query(FIELD));
    // The narrow screen's Debug panel covers the picker until Escape closes it.
    if (!(await value(cdp, pressable(query(FIELD))))) await pressEscape(cdp);
    await waitFor(cdp, pressable(query(FIELD)), 8_000, "a press on the Outcome field");
    await layoutWindow(cdp, {
      name: "1.5 typed and submitted",
      stay,
      // Typed and submitted, so that a refusal shown at the submit is measured as well as one shown while typing.
      action: async () => {
        await typeInto(cdp, FIELD, "1.5");
        await pressEnter(cdp);
      },
      // The empty field's Use is disabled too, but the field is not refused.
      reached: {
        refused: `${query(FIELD)}?.getAttribute('aria-invalid') === 'true' && ${query(USE)}?.disabled === true`,
      },
    });
    await layoutWindow(cdp, {
      name: "0.25 typed over 1.5",
      stay,
      action: () => typeInto(cdp, FIELD, "0.25"),
      reached: { taken: `${query(USE)}?.disabled === false` },
    });
  }
}

/**
 * Choose outcomes on at the start page: the picker at each of the six kinds of draw with its outcomes, the Outcome
 * field or the items to order, its code with the draw's line highlighted and the draw marked, the file once in the
 * code's header row and no tool over the code, and Random focused; each answered. The Outcome field's refusal and its
 * correction move none of its actions (`refusalKeepsLayout`).
 */
export async function debugRandomKindsScenario(cdp, origin) {
  await debugRoom(cdp, origin);
  await waitFor(cdp, shows("#debug-random"), 8_000, "The debug room offers no Random draws");
  await chooseOutcomes(cdp);
  await press(cdp, query(START), "Start");
  await choose(cdp, "Kinds");
  const expected = [
    ["chance", { outcomes: ["true", "false"] }, "true", [9, "chance(50)"]],
    [
      "randomInteger",
      { outcomes: ["1", "2", "3", "4", "5", "6"] },
      "4",
      [11, "randomInteger(1..=6)"],
    ],
    [
      "collectionRandom",
      { outcomes: ['"red"', '"green"', '"blue"'] },
      '"blue"',
      [14, "colours.random()"],
    ],
    // Weight 0 has no button.
    [
      "randomWeighted",
      { outcomes: ['"light"', '"heavy"'] },
      '"heavy"',
      [16, 'randomWeighted(dict{ "light": 3, "none": 0, "heavy": 1 })'],
    ],
    ["random", { field: true }, 0.25, [18, "random()"]],
    ["shuffle", { items: ['"a"', '"b"', '"c"'] }, "down", [21, "items.shuffle()"]],
  ];
  for (const [kind, shape, how, code] of expected) {
    const seen = await picker(cdp, kind);
    same(
      { outcomes: seen.outcomes, field: seen.field, items: seen.items },
      { outcomes: [], field: false, items: [], ...shape },
      `The ${kind} picker`,
    );
    same(
      [seen.focusRandom, seen.location],
      [true, ["debug-random", "main.tease"]],
      `The ${kind} picker's focus and place`,
    );
    const source = `${PICKER} [data-random-draw-source]`;
    await waitFor(cdp, shows(`${source} [data-code-line]`), 8_000, `the ${kind} draw's code`);
    same(
      await value(
        cdp,
        `[${query(`${source} [data-code-highlight]`)}?.dataset.codeLine,
          [...document.querySelectorAll(${JSON.stringify(`${source} [data-code-mark]`)})]
            .map((each) => each.textContent).join("")]`,
      ),
      [String(code[0]), code[1]],
      `The ${kind} draw's line and mark in its code`,
    );
    if (kind === "chance")
      same(
        await value(cdp, CODE_HEADER),
        { paths: 1, pathInBlock: true, tools: 3, aboveCode: true },
        "The code's header row: the path once, in the block, and no tool over the code (#7099)",
      );
    if (kind === "random") {
      if (!/^From 0\b/.test(seen.hint ?? ""))
        throw new Error(`The Outcome field's range: ${seen.hint}`);
      await refusalKeepsLayout(cdp);
    }
    await answer(cdp, how);
  }
  await waitFor(cdp, `!!${choiceButton("Done")}`, 8_000, "Done");
  same(
    await value(cdp, KINDS_SAID),
    ["chance true", "integer 4", "pick blue", "weighted heavy", "number 0.25", "order b a c"],
    "The outcomes chosen",
  );
}

// The deep path of #7099's design round: unbroken (U) and hyphenated (H) parts, the draw in a file of three statements
// and a trailing empty line.
const WORDS =
  "On The Way To The Old Observatory On The Far Side Of The Misty Mountain At Dawn".split(" ");
const U = WORDS.join("");
const H = WORDS.join("-");
/** The package `debugRandomPathScenario` plays, by its files; its name is `DEEP_PATH.name`. */
export const DEEP_PATH = {
  name: U,
  folders: ["rooms", U, H],
  files: {
    "main.tease": `---\ntitle: "Deep path"\n---\nsave 1 as "deep.visits"\nlet part = askChoice kinds: "Kinds", later: "Later"\ngoto "rooms/${U}/${H}/${U}.tease"\n`,
    [`rooms/${U}/${H}/${U}.tease`]: 'let coin = chance(50)\nsay "chance ${coin}", instant\nexit\n',
  },
};
// The draw's file in a reveal (#7099): where its name and folders do not fit on one line, the name with a chevron is a
// button named by the whole path, which unfolds the folders in the same row and folds again by Escape, the dialog under
// it staying open.
const REVEAL = (scope) => `${scope} [data-path-reveal]`;
const revealed = (scope) => `${query(REVEAL(scope))}?.getAttribute('aria-expanded') === 'true'`;
const UNFOLDED = (scope) => `${scope} [data-full-path]`;
const UNFOLDING_ENDED = (scope) =>
  `${query(UNFOLDED(scope))}?.closest('.location-track').getAnimations().length === 0`;
const REST = '.location-file > [aria-hidden="true"]';
const FOLDERS = ".location-folders > span";
// Whether the unfolded path's part is in sight: the name's rest by its first line, the folders by their last, inside the
// clip, with nothing hiding the part. The button stands over the name's first line, so what is drawn on top is not asked;
// a name that fits in the button has no rest.
const PART_SEEN = (scope, part) => `(() => {
  const text = ${query(UNFOLDED(scope))};
  const element = text?.querySelector(${JSON.stringify(part)});
  if (!element) return !!text && ${JSON.stringify(part)} === ${JSON.stringify(REST)};
  const clip = text.getBoundingClientRect();
  const range = document.createRange();
  range.selectNodeContents(element);
  const box = [...range.getClientRects()].filter((each) => each.width > 0).at(${JSON.stringify(part)} === ${JSON.stringify(REST)} ? 0 : -1);
  return !!box && box.top >= clip.top && box.bottom <= clip.bottom && box.left >= clip.left && box.right <= clip.right
    && element.checkVisibility({ opacityProperty: true, visibilityProperty: true });
})()`;
// The unfolded path's text, `name|folders` without spaces: the name's beginning in the button, then its rest.
const SHOWN_PATH = (scope) => `(() => {
  const text = ${query(UNFOLDED(scope))};
  const name = ${query(REVEAL(scope))}.textContent.replace('…', '') + (text.querySelector(${JSON.stringify(REST)})?.textContent ?? '');
  return (name + '|' + text.querySelector(${JSON.stringify(FOLDERS)}).textContent).replace(/\\s/g, '');
})()`;
// A dialog's description, the text its `aria-describedby` names, or null where it names none that exists.
const DESCRIPTION = (dialog) =>
  `(() => { const id = ${query(dialog)}?.getAttribute('aria-describedby'); return (id && document.getElementById(id)?.textContent) ?? null; })()`;
/** Unfolds and folds the path in `scope`, the dialog described by `description` as it is unfolded. */
async function unfoldsAndFolds(cdp, scope, expected, description, what) {
  // The path measures itself before it shows its reveal, which can be after the code under it shows (#9837).
  await waitFor(cdp, shows(REVEAL(scope)), 4_000, `${what}'s reveal`);
  same(
    await value(cdp, `${query(REVEAL(scope))}?.getAttribute('aria-label')`),
    expected.join(" / "),
    `${what}: the reveal's name`,
  );
  await press(cdp, query(REVEAL(scope)), `${what}'s reveal`);
  await waitFor(cdp, revealed(scope), 4_000, `${what}'s path unfolded`);
  // Until its unfolding ends, the code under the path still shows where a swipe over it would start (#7839).
  await waitFor(cdp, UNFOLDING_ENDED(scope), 4_000, `${what}'s path wholly unfolded`);
  await waitFor(cdp, PART_SEEN(scope, REST), 4_000, `${what}: the name's rest in sight`);
  // The folders' end comes into sight by a swipe over the unfolded path, as a person scrolls it.
  await swipe(cdp, query(UNFOLDED(scope)), 120, `${what}'s unfolded path`);
  await waitFor(
    cdp,
    PART_SEEN(scope, FOLDERS),
    4_000,
    `${what}: the last folder scrolled into sight`,
  );
  same(
    await value(cdp, SHOWN_PATH(scope)),
    `${expected.at(-1)}|${expected.slice(0, -1).join("/")}`,
    `${what}: the unfolded path`,
  );
  same(await value(cdp, DESCRIPTION(scope)), description, `${what}'s description, unfolded`);
  await pressEscape(cdp);
  await waitFor(cdp, `!(${revealed(scope)})`, 4_000, `${what}'s path folded by Escape`);
}

/**
 * The deep path (`DEEP_PATH`, served by the caller as a package of its own) at 360 × 667 in the picker and in Expand:
 * its code keeps 7 lines' room; each reveal unfolds the whole path and folds by Escape; in Expand the next Escape
 * closes it, the picker still asking (#7099).
 */
export async function debugRandomPathScenario(cdp, origin) {
  await setViewport(cdp, 360, 667);
  await navigate(cdp, `${origin}/player/?package=${DEEP_PATH.name}&room=debug`);
  await waitFor(cdp, visible(START), 8_000, "the start page");
  await chooseOutcomes(cdp);
  await press(cdp, query(START), "Start");
  await choose(cdp, "Kinds");
  await picker(cdp, "chance");
  await waitFor(cdp, CODE_IN, REPLY_MS, "the draw's code");
  const parts = [DEEP_PATH.name, ...DEEP_PATH.folders, `${U}.tease`];
  // Its file of 4 lines keeps the room of 7, so that the dialog does not change height with the next draw's file.
  same(
    await value(
      cdp,
      `(() => { const code = ${query(`${PICKER} [data-code-block]`)}; return code.clientHeight >= 7 * parseFloat(getComputedStyle(code).lineHeight); })()`,
    ),
    true,
    "The short file's code keeps 7 lines' room",
  );
  // Its grip starts from those 7 rows: a step down keeps them, a step up gives 6.
  const GRIP = query(`${PICKER} [data-random-draw-source] [data-code-block-resize]`);
  await evaluate(cdp, `${GRIP}.focus();`);
  const rowsAfter = [];
  for (const step of ["ArrowDown", "ArrowUp", "ArrowDown"]) {
    await key(cdp, step);
    rowsAfter.push(await value(cdp, `${GRIP}.getAttribute('aria-valuenow')`));
  }
  same(rowsAfter, ["7", "6", "7"], "The short file's grip, down, up and down");
  // The picker is described by its path, as it is folded; Expand, titled by it, has no description.
  await unfoldsAndFolds(cdp, PICKER, parts, parts.join(" / "), "The picker");
  // The picker's Expand, pressed next, stands only while Escape left the picker open.
  await press(cdp, query(`${PICKER} [data-code-block-expand]`), "Expand");
  await waitFor(cdp, shows("[data-code-block-lightbox] [data-code-line]"), 8_000, "the full view");
  await unfoldsAndFolds(cdp, "[data-code-block-lightbox]", parts, null, "Expand");
  same(
    // Its state, which a close changes at once, while the closing view still shows.
    await value(cdp, `${query("[data-code-block-lightbox]")}?.dataset.state ?? null`),
    "open",
    "Expand after Escape folded its path",
  );
  await pressEscape(cdp);
  await waitFor(cdp, `!${shows("[data-code-block-lightbox]")}`, 4_000, "Expand closed by Escape");
  await answer(cdp, "natural");
  await noFault(cdp, "Deep path");
}

/**
 * One site drawn seven times: Prefer untried set at its first draw (answered 1) takes 2 and 3 without asking and lists the
 * site; Reset asks again, with each outcome's count and the earlier outcomes; Least tried takes an outcome tried least;
 * Earlier outcomes opens at its newest; Random set asks no more.
 */
export async function debugRandomSitesScenario(cdp, origin) {
  const recorder = await recordPosts(cdp);
  try {
    await sitesDrawn(cdp, origin);
  } finally {
    await removeInitScript(cdp, recorder);
  }
}
/** The outcome that the Sites part says at its draw `turn`, once it has said it. */
async function siteSaid(cdp, turn) {
  const row = `${ROWS}.find((row) => row.includes('site ${turn}: '))`;
  await waitFor(cdp, `!!${row}`, 8_000, `site ${turn}`);
  const said = await value(cdp, row);
  const outcome = /site \d+: (\d)/.exec(said)?.[1];
  if (outcome === undefined) throw new Error(`Draw ${turn} said no outcome: ${said}`);
  return outcome;
}
async function sitesDrawn(cdp, origin) {
  await debugRoom(cdp, origin);
  await chooseOutcomes(cdp);
  await press(cdp, query(START), "Start");
  await choose(cdp, "Sites");
  await picker(cdp, "randomInteger");
  await setNext(cdp, "untried");
  await answer(cdp, "1");
  const taken = [];
  for (const turn of [2, 3]) {
    await choose(cdp, "Again");
    taken.push(await siteSaid(cdp, turn));
    same(await value(cdp, shows(PICKER)), false, `Draw ${turn} asks nothing`);
  }
  same(taken.sort(), ["2", "3"], "Prefer untried takes the outcomes not taken yet");
  await openPanel(cdp);
  same(await value(cdp, SITES), ["main.tease:28:20 · Prefer untried"], "The sites' list");
  await physicalClick(cdp, "[data-debug-random-reset]");
  await waitFor(cdp, `!${shows("[data-debug-random-site]")}`, 4_000, "Reset");
  // The site's read held: the picker waits for its counts and earlier outcomes, so that they move nothing (#7099).
  await evaluate(
    cdp,
    `const post = Worker.prototype.postMessage; window.__heldTried = [];
    window.__releaseTried = () => { Worker.prototype.postMessage = post; for (const [to, message, rest] of window.__heldTried.splice(0)) post.call(to, message, ...rest); };
    Worker.prototype.postMessage = function (message, ...rest) {
      if (message?.op === 'randomTried') return void window.__heldTried.push([this, message, rest]);
      return post.call(this, message, ...rest);
    };
    return true;`,
  );
  await choose(cdp, "Again");
  await waitFor(cdp, `window.__heldTried.length > 0`, 8_000, "the read of the site's counts");
  await delay(1_000);
  same(await value(cdp, shows(PICKER)), false, "The picker while its counts are asked for");
  await evaluate(cdp, `window.__releaseTried(); return true;`);
  const counted = await picker(cdp, "randomInteger");
  same(
    [counted.outcomes, counted.history],
    [["1 ×1", "2 ×1", "3 ×1"], true],
    "The picker as it opens: each outcome's count and the earlier outcomes",
  );
  // Opened at the rows the outcomes need (up to four), not at the one row it had before they arrived.
  same(
    await value(
      cdp,
      `${query(`${PICKER} [data-random-draw-history] [data-code-block-resize]`)}?.getAttribute('aria-valuenow')`,
    ),
    "3",
    "Earlier outcomes' rows",
  );
  await answer(cdp, "1");
  await choose(cdp, "Again");
  await picker(cdp, "randomInteger");
  await waitFor(cdp, `${PICKER_VIEW}?.outcomes.join() === '1 ×2,2 ×1,3 ×1'`, 4_000, "the counts");
  await answer(cdp, "untried");
  same(
    (await posts(cdp)).findLast(({ op }) => op === "resolveDraw")?.resolution,
    "untried",
    "Least tried's request",
  );
  const fifth = await siteSaid(cdp, 5);
  if (fifth !== "2" && fifth !== "3") throw new Error(`Least tried took ${fifth}`);
  await choose(cdp, "Again");
  await picker(cdp, "randomInteger");
  // Five earlier outcomes in four rows: the newest, numbered 5, shows at the bottom.
  await waitFor(
    cdp,
    shows(`${PICKER} [data-random-draw-history] [data-code-line="5"]`),
    4_000,
    "the 5th",
  );
  same(
    await value(
      cdp,
      `(() => {
        const block = ${query(`${PICKER} [data-random-draw-history] [data-code-block]`)};
        const line = block.querySelector('[data-code-line="5"]').getBoundingClientRect();
        const box = block.getBoundingClientRect();
        return line.top >= box.top - 1 && line.bottom <= box.bottom + 1;
      })()`,
    ),
    true,
    "Earlier outcomes at its newest",
  );
  await setNext(cdp, "random");
  await answer(cdp, "natural");
  await choose(cdp, "Again");
  await siteSaid(cdp, 7);
  same(await value(cdp, shows(PICKER)), false, "Next time Random asks nothing");
  await openPanel(cdp);
  same(await value(cdp, SITES), ["main.tease:28:20 · Random"], "The sites' list");
  await noFault(cdp, "Sites");
}

/**
 * While the picker asks only its allowlist takes input: Choose outcomes, Debug, Step, Run and Settings wait, the
 * panel's tabs do not; Choose outcomes turned on in a running session asks at the next draw. Then Step: the time line at
 * a stop shows before a draw's statement, goes while its picker asks and returns at the next stop.
 */
export async function debugRandomWaitingScenario(cdp, origin) {
  const recorder = await recordPosts(cdp);
  try {
    await waitingAtTheDraw(cdp, origin);
  } finally {
    await removeInitScript(cdp, recorder);
  }
}
async function waitingAtTheDraw(cdp, origin) {
  // The picker is centred in the viewport, so at 1440 px the sidebar as it opens puts it over the panel's tabs.
  await debugRoom(cdp, origin, [1920, 900]);
  await press(cdp, query(START), "Start");
  await waitFor(cdp, `!!${choiceButton("Kinds")}`, 8_000, "the choice");
  await chooseOutcomes(cdp);
  await choose(cdp, "Kinds");
  await picker(cdp, "chance");
  await openPanel(cdp);
  const posted = (await posts(cdp)).length;
  for (const [selector, what] of [
    [SWITCH, "Choose outcomes"],
    ["[data-debug-active]", "Debug"],
    [STEP, "Step"],
    [RUN, "Run"],
    ["[data-settings-trigger]", "Settings"],
  ]) {
    await physicalClickOn(cdp, query(selector), what);
    await delay(300);
    same(
      await value(
        cdp,
        `[${query(PICKER)}?.dataset.randomDrawKind, ${shows("[data-player-settings]")}]`,
      ),
      ["chance", false],
      `${what} waits for the outcome`,
    );
  }
  same(
    await value(cdp, `${query(SWITCH)}.getAttribute('aria-checked')`),
    "true",
    "Choose outcomes",
  );
  // No press reached the host either.
  same(
    (await posts(cdp))
      .slice(posted)
      .map(({ op }) => op)
      .filter((op) =>
        [
          "randomControl",
          "adoptRandom",
          "releaseRandom",
          "setDebugMode",
          "debugStep",
          "debugRun",
        ].includes(op),
      ),
    [],
    "The requests of the presses that wait",
  );
  await physicalClick(cdp, '[data-debug-tab="log"]');
  await waitFor(
    cdp,
    `${query('[data-debug-tab="log"]')}?.dataset.state === 'active'`,
    4_000,
    "the Log tab",
  );
  await answer(cdp, "natural");
  await picker(cdp, "randomInteger");

  // A Start armed by Step: stopped before the draw's statement, then the draw's picker.
  await debugRoom(cdp, origin);
  await chooseOutcomes(cdp);
  await physicalClick(cdp, STEP);
  await press(cdp, query(START), "Start");
  const stepTo = async (place) => {
    for (
      const deadline = Date.now() + 8_000;
      !(await value(cdp, `${STEPS_LINE}.endsWith(${JSON.stringify(place)})`));
    ) {
      if (Date.now() > deadline)
        throw new Error(`Step never reached ${place}: ${await value(cdp, STEPS_LINE)}`);
      if (await value(cdp, shows(PICKER))) throw new Error(`A picker before ${place}`);
      if (await value(cdp, `!!${choiceButton("Kinds")}`)) await choose(cdp, "Kinds");
      else {
        await openPanel(cdp);
        if (await value(cdp, `${query(STEP)}?.disabled === false`)) await physicalClick(cdp, STEP);
      }
      await delay(300);
    }
  };
  await stepTo("main.tease:9:5");
  await openPanel(cdp);
  await physicalClick(cdp, STEP);
  await picker(cdp, "chance");
  same(await value(cdp, STEPS_LINE), "Stopped before the statement main.tease:9:5", "At the draw");
  await answer(cdp, "natural");
  await waitFor(
    cdp,
    `${STEPS_LINE} === 'Stopped before the statement main.tease:10:5'`,
    8_000,
    "the next stop",
  );
  await noFault(cdp, "Waiting");

  // A short phone with the auto-hiding title bar: the picker comes with the Debug drawer open over the bar. A tap on its
  // scrim closes it, as with no picker, a tap on the bar reveals it, and its buttons then act (#7384).
  await debugRoom(cdp, origin, [360, 667]);
  await chooseOutcomes(cdp);
  await press(cdp, query(START), "Start");
  await choose(cdp, "Kinds");
  await picker(cdp, "chance");
  try {
    // The auto-hiding bar, set as Settings' A/B tests set it, once the bar's own sidebar button has done its part above;
    // the storage event brings it to this page as a change from another tab does.
    await evaluate(
      cdp,
      `localStorage.setItem('player-titlebar-variant', 'overlap');
      dispatchEvent(new StorageEvent('storage', { key: 'player-titlebar-variant', newValue: 'overlap', storageArea: localStorage }));`,
    );
    await waitFor(
      cdp,
      shows('[data-player-top-bar][data-placement="overlap"]'),
      4_000,
      "the auto-hiding bar",
    );
    // Opened and done sliding in, so that the drawer's edge below is where it stays.
    await waitFor(
      cdp,
      `${query('[data-slot="sheet-content"]')}?.getAnimations().length === 0`,
      8_000,
      "the drawer with the picker",
    );
    // The bar is transparent until revealed, so the taps go to places, not to shown elements: the scrim right of the
    // drawer, then the bar's empty end of its title, both at the bar's height.
    const [scrim, bar] = await value(
      cdp,
      `(() => {
        const title = ${query("[data-player-top-bar] h1")}.getBoundingClientRect();
        const drawer = ${query('[data-slot="sheet-content"]')}.getBoundingClientRect();
        const y = title.y + title.height / 2;
        return [{ x: (drawer.right + innerWidth) / 2, y }, { x: title.right - 4, y }];
      })()`,
    );
    const tapAt = async (point) => {
      await cdp.call("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [point] });
      await cdp.call("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    };
    await tapAt(scrim);
    await waitFor(cdp, `!${shows('[data-slot="sheet-content"]')}`, 4_000, "the drawer to close");
    await tapAt(bar);
    await waitFor(cdp, shows("[data-player-top-bar][data-revealed]"), 4_000, "the bar revealed");
    const theme = await value(cdp, "document.documentElement.dataset.playerTheme");
    for (const [selector, done, what] of [
      [
        "[data-theme-mode-control]",
        `document.documentElement.dataset.playerTheme !== ${JSON.stringify(theme)}`,
        "the other theme",
      ],
      ["[data-fullscreen-control]", "document.fullscreenElement !== null", "fullscreen"],
      ["[data-notification-bell]", shows("[data-player-notification-panel]"), "the notifications"],
    ]) {
      await touchTapOn(cdp, query(selector), selector);
      await waitFor(cdp, done, 4_000, `${what} with the picker open`);
    }
    same(await value(cdp, shows(PICKER)), true, "The picker after the title bar's buttons");
  } finally {
    await evaluate(cdp, "localStorage.removeItem('player-titlebar-variant')");
    await evaluate(cdp, "localStorage.removeItem('player-theme-mode')");
  }
}

/**
 * Step into a `repeat` whose count draws, where no statement stop stands before the draw: its picker at the unit row,
 * then the stop before the round's statement. A ranged repeating timer: its first duration asks, +1 min reaches its next
 * round in catch-up, which asks while +10 s waits; Next time Random lets the catch-up end.
 */
export async function debugRandomStepsAndTimeScenario(cdp, origin) {
  const recorder = await recordPosts(cdp);
  try {
    await stepsAndTime(cdp, origin);
  } finally {
    await removeInitScript(cdp, recorder);
  }
}
/** In the debug room with outcomes on, Start, Loop under Step, and Step to the stop before the loop. */
async function stepToLoop(cdp, origin) {
  await debugRoom(cdp, origin);
  await chooseOutcomes(cdp);
  await press(cdp, query(START), "Start");
  await waitFor(cdp, `!!${choiceButton("Loop")}`, 8_000, "the choice");
  await openPanel(cdp);
  await waitFor(cdp, `${query(STEP)}?.disabled === false`, 8_000, "Step");
  await physicalClick(cdp, STEP);
  await choose(cdp, "Loop");
  for (
    const deadline = Date.now() + 8_000;
    (await value(cdp, STEPS_LINE)) !== "Stopped before the loop main.tease:33:5";
  ) {
    if (Date.now() > deadline)
      throw new Error(`Step never reached the loop: ${await value(cdp, STEPS_LINE)}`);
    await openPanel(cdp);
    if (await value(cdp, `${query(STEP)}?.disabled === false`)) await physicalClick(cdp, STEP);
    await delay(300);
  }
}

async function stepsAndTime(cdp, origin) {
  await stepToLoop(cdp, origin);
  await physicalClick(cdp, STEP);
  same((await picker(cdp, "randomInteger")).site, "main.tease:33:12", "The count's draw");
  await answer(cdp, "2");
  await waitFor(
    cdp,
    `${STEPS_LINE} === 'Stopped before the statement main.tease:34:9'`,
    8_000,
    "the round's stop",
  );
  await openPanel(cdp);
  await physicalClick(cdp, RUN);
  await waitFor(cdp, `!!${choiceButton("Done")}`, 8_000, "Done");
  same(await value(cdp, `${ROWS}.filter((row) => row.endsWith('round')).length`), 2, "Two rounds");

  // The timer's first 2 to 4 s pass in real time, so the session's own clock can reach its next round before +1 min
  // does, as on a loaded machine; the press then posts no time step and the part starts again in a fresh room (#5803).
  for (let room = 1; ; room += 1) {
    await debugRoom(cdp, origin);
    await chooseOutcomes(cdp);
    await press(cdp, query(START), "Start");
    await choose(cdp, "Timer");
    await picker(cdp, "duration");
    await answer(cdp, "natural");
    await openPanel(cdp);
    await waitFor(
      cdp,
      `${query('[data-development-time-action="advance-1min"]')}?.disabled === false`,
      8_000,
      "+1 min",
    );
    const before = (await posts(cdp)).length;
    await physicalClick(cdp, '[data-development-time-action="advance-1min"]');
    await picker(cdp, "timerRepeat");
    if ((await posts(cdp)).slice(before).some(({ op }) => op === "stepTime")) break;
    if (room === TIMER_ROOMS_AT_MOST)
      throw new Error(
        `+1 min: the session's own clock reached the timer's next round first, in ${room} rooms`,
      );
  }
  const pulses = `Number(${ROWS}.map((row) => /pulse (\\d+)$/.exec(row)?.[1]).filter(Boolean).at(-1) ?? 0)`;
  // Time skips wait for the outcome: their buttons are off while the picker asks.
  same(
    await value(
      cdp,
      `[...document.querySelectorAll('[data-development-time-action]')].map((button) => button.disabled)`,
    ),
    [true, true, true],
    "The time skips while the picker asks",
  );
  // A press on +10 s asks for no time while the picker asks, when the catch-up stands, nor beyond the minute once the
  // outcome is in.
  const steps = async () => (await posts(cdp)).filter(({ op }) => op === "stepTime");
  const asked = await steps();
  const minute = Math.max(...asked.map(({ targetMs }) => targetMs));
  // Pressed where it shows: the driver's own press refuses a disabled button.
  await pressAt(
    cdp,
    await value(
      cdp,
      `(() => { const box = ${query('[data-development-time-action="advance-10s"]')}.getBoundingClientRect(); return { x: box.left + box.width / 2, y: box.top + box.height / 2 }; })()`,
    ),
  );
  await delay(300);
  same((await steps()).length, asked.length, "The time asked for while the picker asks");
  await setNext(cdp, "random");
  await answer(cdp, "natural");
  // The jump ends with its log line, its rounds in by then: a minute of 2 to 4 s rounds.
  await waitFor(
    cdp,
    `${LOG_LINES}.some((line) => line.startsWith("⏩"))`,
    CATCH_UP_MS,
    "the jump's end",
  );
  const fault = refusedJumpFault(await steps(), await value(cdp, LOG_LINES));
  if (fault !== null) throw new Error(fault);
  same(await value(cdp, `${pulses} >= 10`), true, "The catch-up's rounds");
  await delay(500);
  same(Math.max(...(await steps()).map(({ targetMs }) => targetMs)), minute, "The time asked for");
  await noFault(cdp, "Steps and time");
}

/**
 * A reload while a draw waits, the page hidden there first (the Playroom keeps a session then): Continue goes on from
 * the draw with its natural outcome, with Choose outcomes off as after every load.
 */
export async function debugRandomKeptScenario(cdp, origin) {
  await debugRoom(cdp, origin);
  const before = await keptNow(cdp);
  await chooseOutcomes(cdp);
  await press(cdp, query(START), "Start");
  await choose(cdp, "Loop");
  await picker(cdp, "randomInteger");
  await hidePage(cdp);
  await keptWith(cdp, "drawId", before);
  await cdp.call("Page.reload");
  await loaded(cdp);
  await waitFor(
    cdp,
    `${query(START)}?.textContent.trim() === 'Continue debug session'`,
    8_000,
    "Continue",
  );
  await press(cdp, query(START), "Continue");
  await waitFor(cdp, `!!${choiceButton("Done")}`, 8_000, "the session to go on");
  same(await value(cdp, shows(PICKER)), false, "No picker after the load");
  await noFault(cdp, "Kept");
}

/**
 * A lost Worker, then its recovery with Choose outcomes still on: kept at the choice (lost there, as its press has the
 * session kept at the draw, #6520), at the draw (the page hidden there), and at a 3 s wait before a draw.
 * The fresh Worker's form is asked for before any request carries the control; kept at the draw, the draw goes on
 * naturally once the session holds the control, and the next draw asks. Nothing ends by `RandomSuspendUnsupported`.
 */
export async function debugRandomLostScenario(cdp, origin) {
  const recorder = await recordPosts(cdp);
  try {
    for (const part of ["Kinds", "Draw", "Later"]) {
      await debugRoom(cdp, origin);
      const before = await keptNow(cdp);
      await chooseOutcomes(cdp);
      await press(cdp, query(START), "Start");
      await waitFor(cdp, `!!${choiceButton("Kinds")}`, 8_000, "the choice");
      if (part === "Kinds") await keptWith(cdp, "", before);
      else await choose(cdp, part === "Draw" ? "Kinds" : part);
      if (part === "Draw") {
        await picker(cdp, "chance");
        await hidePage(cdp);
        await keptWith(cdp, "drawId", before);
      } else if (part === "Later") {
        // A wait presents no interaction: the hidden page keeps the session at it once the wait shows.
        await waitFor(cdp, visible("[data-debug-countdown]"), 4_000, "the wait");
        await hidePage(cdp);
        await keptWith(cdp, '"foregroundAction":{"kind":"delay"', before);
      }
      await loseAndContinue(cdp);
      if (part === "Kinds") await choose(cdp, "Kinds");
      await picker(cdp, part === "Draw" ? "randomInteger" : "chance").catch((error) => {
        throw new Error(`Lost at ${part}: ${error.message}`);
      });
      const own = formBeforeControl(await posts(cdp), true, `Lost at ${part}`);
      if (part === "Draw") {
        const adopted = own.findIndex(({ op, control }) => op === "adoptRandom" && control);
        const kept = own.findIndex(({ op }) => op === "resolveDraw");
        if (adopted === -1 || kept === -1 || adopted > kept || own[kept].resolution !== "natural")
          throw new Error(
            `The kept draw goes on naturally only after the session holds the control: ${own.map(({ op, resolution }) => resolution ?? op).join(", ")}`,
          );
        same(await value(cdp, `${KINDS_SAID}.length`), 1, "The kept draw went on");
      }
      await noFault(cdp, `Lost at ${part}`);
    }
  } finally {
    await removeInitScript(cdp, recorder);
  }
}
/**
 * Loses the engine Worker: the Playroom restarts the session by itself, or, after a loss before the session moved on,
 * the loss dialog's Continue does (#5955). Returns once a new Worker started; each caller waits for what the restored
 * session shows, as a held or refused debug form delays or replaces the restored session.
 */
async function loseAndContinue(cdp) {
  const before = await value(cdp, "window.__randomWorkers.length");
  await loseEngines(cdp);
  const lossDialog = `${query(STOP)}?.getAttribute('data-stop') === 'loss'`;
  await waitFor(
    cdp,
    `${lossDialog} || window.__randomWorkers.length > ${before}`,
    8_000,
    "the restart or the loss dialog",
  );
  if (!(await value(cdp, lossDialog))) return;
  await physicalClick(cdp, `${STOP} [data-connection-recover]`);
  await waitFor(cdp, `!${shows(STOP)}`, 8_000, "the loss dialog to close");
}

/**
 * The plan's debug form before any request that carries the control, by the page's own request order; where the form
 * cannot be had, no control and no Choose outcomes. `build` holds (`hold(ms)`) or refuses (`refuse(on)`) the smoke
 * server's debug bundle and counts its answers (`answered()`).
 */
export async function debugRandomFormScenario(cdp, origin, build) {
  const recorder = await recordPosts(cdp);
  try {
    await copiedWhileHeld(cdp, origin, build);
    await keptStartPage(cdp, origin);
    await debugTurnedOn(cdp, origin, build, "held");
    await debugTurnedOn(cdp, origin, build, "refused");
    await lostAtDraw(cdp, origin, build, "held");
    await lostAtDraw(cdp, origin, build, "refused");
    await lostAtChoiceRefused(cdp, origin, build);
    await formRetried(cdp, origin, build);
  } finally {
    build.refuse(false);
    await removeInitScript(cdp, recorder);
  }
}
const offered = (cdp) => value(cdp, shows(SWITCH));
/** A normal room's session copied into the debug room while the bundle is held: the next draw asks. */
async function copiedWhileHeld(cdp, origin, build) {
  await setViewport(cdp, 1440, 900);
  await navigate(cdp, `${origin}/player/?package=debug-random`);
  await press(cdp, query(START), "Start");
  await waitFor(cdp, `!!${choiceButton("Kinds")}`, 8_000, "the choice");
  build.hold(5_000);
  if (!(await value(cdp, visible("[data-settings-trigger]"))))
    await physicalClick(cdp, "[data-player-top-bar] [data-sidebar=trigger]");
  await physicalClick(cdp, "[data-settings-trigger]");
  await physicalClick(cdp, '[data-player-setting="debug-menu"]');
  await waitFor(
    cdp,
    `${query('[data-player-setting="debug-menu"]')}?.getAttribute('aria-checked') === 'true'`,
  );
  await pressEscape(cdp);
  await waitFor(
    cdp,
    `new URLSearchParams(location.search).get('room') === 'debug'`,
    15_000,
    "the debug room",
  );
  await chooseOutcomes(cdp);
  await choose(cdp, "Kinds");
  await picker(cdp, "chance");
  formBeforeControl(await posts(cdp), true, "The copy");
  await noFault(cdp, "The copy");
}
/** A debug session kept at the choice, the page loaded again: its start page offers Continue. */
async function keptChoice(cdp, origin) {
  await debugRoom(cdp, origin);
  const before = await keptNow(cdp);
  await press(cdp, query(START), "Start");
  await waitFor(cdp, `!!${choiceButton("Kinds")}`, 8_000, "the choice");
  await keptWith(cdp, "", before);
  await cdp.call("Page.reload");
  await loaded(cdp);
  await waitFor(
    cdp,
    `${query(START)}?.textContent.trim() === 'Continue debug session'`,
    8_000,
    "Continue",
  );
  await openPanel(cdp);
}
/** The start page of a kept session holds no form of the restored plan: Choose outcomes shows only after Continue. */
async function keptStartPage(cdp, origin) {
  await keptChoice(cdp, origin);
  same(await offered(cdp), false, "Choose outcomes before Continue");
  await press(cdp, query(START), "Continue");
  await waitFor(cdp, `!!${choiceButton("Kinds")}`, 8_000, "the choice");
  await waitFor(cdp, shows(SWITCH), 8_000, "Choose outcomes after Continue");
}
/**
 * Debug turned on in a session continued with Debug off, which has no debug form: with the bundle held, Choose outcomes
 * shows once it is loaded and the next draw asks; refused, it never shows and the draws go on naturally.
 */
async function debugTurnedOn(cdp, origin, build, bundle) {
  await keptChoice(cdp, origin);
  await physicalClick(cdp, "[data-debug-active]");
  await waitFor(cdp, `${query("[data-debug-active]")}?.getAttribute('aria-checked') === 'false'`);
  await press(cdp, query(START), "Continue");
  await waitFor(cdp, `!!${choiceButton("Kinds")}`, 8_000, "the choice");
  const answered = build.answered();
  build.hold(3_000);
  build.refuse(bundle === "refused");
  await openPanel(cdp);
  await physicalClick(cdp, "[data-debug-active]");
  await delay(1_000);
  same(await offered(cdp), false, `Choose outcomes while the bundle is ${bundle}`);
  for (const deadline = Date.now() + 8_000; build.answered() === answered; await delay(100))
    if (Date.now() > deadline) throw new Error("The debug bundle was not asked for");
  if (bundle === "held") {
    await chooseOutcomes(cdp);
    await choose(cdp, "Kinds");
    await picker(cdp, "chance");
    formBeforeControl(await posts(cdp), true, "Debug on, the bundle held");
  } else {
    await delay(500);
    same(await offered(cdp), false, "Choose outcomes after the refusal");
    await choose(cdp, "Kinds");
    await waitFor(cdp, `!!${choiceButton("Done")} || ${shows(STOP)}`, 8_000, "Done");
    formBeforeControl(await posts(cdp), false, "Debug on, the bundle refused");
    build.refuse(false);
  }
  await noFault(cdp, `Debug on, the bundle ${bundle}`);
}
/**
 * A lost Worker kept at a draw with Choose outcomes on. The fresh Worker's bundle held: the kept draw takes its natural
 * outcome and the next draw asks. Refused: the restart fails, so the dialog over the stopped session offers Continue,
 * which, still refused, opens the start page's Start with the card that says why (#6417); no control is sent and
 * nothing ends by `RandomSuspendUnsupported`; the session stays kept: with the bundle served, a reload offers Continue.
 */
async function lostAtDraw(cdp, origin, build, bundle) {
  await debugRoom(cdp, origin);
  const before = await keptNow(cdp);
  await chooseOutcomes(cdp);
  await press(cdp, query(START), "Start");
  await choose(cdp, "Kinds");
  await picker(cdp, "chance");
  await hidePage(cdp);
  await keptWith(cdp, "drawId", before);
  build.hold(3_000);
  build.refuse(bundle === "refused");
  await loseAndContinue(cdp);
  if (bundle === "held") {
    await picker(cdp, "randomInteger");
    formBeforeControl(await posts(cdp), true, "Lost at a draw, the bundle held");
  } else {
    await waitFor(
      cdp,
      `${query(`${STOP}[data-stop="loss"] [data-session-error-summary]`)}?.textContent.trim() === "The Playroom couldn't restart this session."`,
      15_000,
      "the dialog that the restart failed",
    );
    formBeforeControl(await posts(cdp), false, "Lost at a draw, the automatic restart refused");
    same(
      await value(cdp, `${query(`${STOP} [data-connection-recover]`)}?.textContent.trim()`),
      "Continue",
      "The failed restart's dialog offers",
    );
    await physicalClick(cdp, `${STOP} [data-connection-recover]`);
    await waitFor(cdp, `!${shows(STOP)}`, 8_000, "the dialog to close");
    await waitFor(
      cdp,
      `${query(START)}?.textContent.trim() === 'Start debug session'`,
      15_000,
      "Start",
    );
    await waitFor(
      cdp,
      `${visible("[data-outdated-session]")} && document.querySelector('[data-outdated-session]').textContent.includes("Debug isn't available for this Tease right now")`,
      8_000,
      "the card that Debug is not available",
    );
    formBeforeControl(await posts(cdp), false, "Lost at a draw, Continue refused");
    same(await offered(cdp), false, "Choose outcomes without the form");
    build.refuse(false);
    await cdp.call("Page.reload");
    await loaded(cdp);
    await waitFor(
      cdp,
      `${query(START)}?.textContent.trim() === 'Continue debug session'`,
      8_000,
      "Continue once the bundle is served",
    );
  }
  await noFault(cdp, `Lost at a draw, the bundle ${bundle}`);
}
// The Start a lost Worker's page offers.
const LOST_START = `[...document.querySelectorAll('button')].find((button) => /^(Start again|Start debug session)$/.test(button.textContent.trim()) && button.getBoundingClientRect().width > 0)`;
/**
 * A load of the debug form that succeeds after one that failed, for the same Worker and plan: Steps, the section and the
 * control all take it. The fresh Worker's bundle refused, its Start runs naturally and Steps says why; served again, the
 * next Start loads the form, asks at its draw, and Choose outcomes shows.
 */
async function formRetried(cdp, origin, build) {
  await navigate(cdp, `${origin}/player/?package=debug-random-opening&room=debug`);
  await waitFor(cdp, visible(START), 8_000, "the start page");
  await chooseOutcomes(cdp);
  build.refuse(true);
  await loseEngines(cdp);
  await press(cdp, LOST_START, "the Start a lost Worker's page offers");
  await waitFor(cdp, `!!${choiceButton("End")}`, 8_000, "the session with its bundle refused");
  await openPanel(cdp);
  await waitFor(
    cdp,
    `${STEPS_LINE}.startsWith('Stepping is not available')`,
    8_000,
    "Steps' refusal",
  );
  build.refuse(false);
  await choose(cdp, "End");
  await waitFor(cdp, visible("[data-session-end-close]"), 8_000, "the end dialog");
  await physicalClick(cdp, "[data-session-end-close]");
  await press(cdp, query(START), "Start with the bundle served");
  await picker(cdp, "chance");
  await answer(cdp, "true");
  await openPanel(cdp);
  same(
    [await offered(cdp), (await value(cdp, STEPS_LINE)).startsWith("Stepping is not available")],
    [true, false],
    "Choose outcomes and Steps after the form loaded",
  );
  await noFault(cdp, "The form retried");
}

/**
 * A lost Worker kept at the choice before a draw, with Choose outcomes on, its fresh Worker's bundle refused: Continue
 * goes on without the control and without Choose outcomes; the draws take their natural outcomes. Lost at the choice:
 * after its press the Playroom keeps the session again, at the draw (docs/DEBUGGER.md "Random draws", #6520).
 */
async function lostAtChoiceRefused(cdp, origin, build) {
  await debugRoom(cdp, origin);
  const before = await keptNow(cdp);
  await chooseOutcomes(cdp);
  await press(cdp, query(START), "Start");
  await waitFor(cdp, `!!${choiceButton("Kinds")}`, 8_000, "the choice");
  await keptWith(cdp, "", before);
  build.refuse(true);
  await loseAndContinue(cdp);
  await choose(cdp, "Kinds");
  await waitFor(cdp, `!!${choiceButton("Done")} || ${shows(STOP)}`, 8_000, "Done");
  formBeforeControl(await posts(cdp), false, "Lost at the choice, the bundle refused");
  same(await offered(cdp), false, "Choose outcomes without the form");
  build.refuse(false);
  await noFault(cdp, "Lost at the choice, the bundle refused");
}

/**
 * The session shown holds the control whenever Choose outcomes is on: a session continued with the switch off takes it
 * when the switch is turned on, at a choice and over a wait that Auto-skip ends.
 */
export async function debugRandomAdoptScenario(cdp, origin) {
  for (const part of ["Kinds", "Later"]) {
    await keptChoice(cdp, origin);
    await press(cdp, query(START), "Continue");
    await waitFor(cdp, `!!${choiceButton("Kinds")}`, 8_000, "the choice");
    if (part === "Later") await choose(cdp, "Later");
    await chooseOutcomes(cdp);
    if (part === "Later") await physicalClick(cdp, '[aria-label="Auto-skip"][role="switch"]');
    else await choose(cdp, "Kinds");
    await picker(cdp, "chance");
    await noFault(cdp, `Adopted at ${part}`);
  }
}

/**
 * While a draw waits for an answer the engine does not give, the wait dialog's actions take input over the picker's:
 * Keep waiting closes the dialog and leaves the session as it was; Stop this Tease ends it and its Worker, back to a
 * start page that offers no Choose outcomes from that Worker's form.
 */
export async function debugRandomWaitDialogScenario(cdp, origin) {
  const withhold = await addInitScript(
    cdp,
    `{ const post = Worker.prototype.postMessage;
       Worker.prototype.postMessage = function (message, ...rest) {
         if (message?.op === 'resolveDraw' && window.__withholdDraw) return;
         return Reflect.apply(post, this, [message, ...rest]);
       }; }`,
  );
  try {
    for (const action of ["keep", "stop"]) {
      await debugRoom(cdp, origin);
      await chooseOutcomes(cdp);
      await press(cdp, query(START), "Start");
      await choose(cdp, "Kinds");
      await picker(cdp, "chance");
      await evaluate(cdp, "window.__withholdDraw = true;");
      await physicalClickOn(
        cdp,
        inPicker(`picker.querySelector('[data-random-draw-natural]')`),
        "Random",
      );
      await waitFor(cdp, visible(WAIT), 15_000, "the wait dialog");
      await physicalClick(cdp, `[data-session-wait-${action}]`);
      await waitFor(cdp, `!${shows(WAIT)}`, 4_000, `the wait dialog after ${action}`);
      if (action === "keep") await noFault(cdp, "Keep waiting");
      else {
        await waitFor(cdp, `${visible(START)} && !${shows(PICKER)}`, 4_000, "the start page");
        await openPanel(cdp);
        same(await offered(cdp), false, "Choose outcomes from the ended Worker's form");
      }
    }
  } finally {
    await removeInitScript(cdp, withhold);
  }
}

/**
 * Sends while draws wait (fixture `debug-random-handoff`, two draws in a row): Debug turned off while a fresh Worker's
 * form loads goes with the Start ("drawn mode" and "end mode", Debug as the script reads it after the draws and at the
 * end); a Continue kept at the first draw, refused at the second, is sent again once that is resolved.
 */
export async function debugRandomHandoffScenario(cdp, origin, build) {
  const recorder = await recordPosts(cdp);
  const room = `${origin}/player/?package=debug-random-handoff&room=debug`;
  const debugOff = async () => {
    await openPanel(cdp);
    await physicalClick(cdp, "[data-debug-active]");
    await waitFor(cdp, `${query("[data-debug-active]")}?.getAttribute('aria-checked') === 'false'`);
  };
  // Debug as the script read it after the draws and at the end, each `"true"`, `"false"` or `null`.
  const ended = async (what) => {
    await waitFor(cdp, `!!${choiceButton("End")}`, 10_000, `${what}: the choice`);
    await choose(cdp, "End");
    await waitFor(
      cdp,
      `${ROWS}.some((row) => /end mode (true|false)$/.test(row))`,
      8_000,
      `${what}: the end`,
    );
    return value(
      cdp,
      `['drawn', 'end'].map((when) => new RegExp(when + ' mode (true|false)$').exec(${ROWS}.find((row) => row.includes(when + ' mode')))?.[1] ?? null)`,
    );
  };
  try {
    await setViewport(cdp, 1440, 900);
    // Debug off while the fresh Worker's form loads: the Start, sent after, carries Debug off.
    await navigate(cdp, room);
    await waitFor(cdp, visible(START), 8_000, "the start page");
    await chooseOutcomes(cdp);
    await loseEngines(cdp);
    build.hold(4_000);
    await press(cdp, LOST_START, "the Start a lost Worker's page offers");
    await waitFor(
      cdp,
      `window.__randomPosts.some((each) => each.worker === 1 && each.op === 'loadDebugForm' && each.repliedAt === undefined)`,
      8_000,
      "the fresh Worker's form loading",
    );
    await debugOff();
    same(
      await ended("Debug off before the Start"),
      ["false", "false"],
      "Debug off before the Start: the script's Debug",
    );
    // A Continue at the first of two draws: refused at the second, sent again once it is answered.
    await navigate(cdp, room);
    await waitFor(cdp, visible(START), 8_000, "the start page");
    await chooseOutcomes(cdp);
    const before = await keptNow(cdp);
    await press(cdp, query(START), "Start");
    await picker(cdp, "chance");
    await hidePage(cdp);
    await keptWith(cdp, "drawId", before);
    await loseAndContinue(cdp);
    await picker(cdp, "chance");
    await answer(cdp, "true");
    await waitFor(
      cdp,
      `!!${choiceButton("End")}`,
      10_000,
      "Continue at the first draw: the choice",
    );
    await waitFor(
      cdp,
      "window.__randomPosts.some((each) => each.op === 'continue' && each.reply === 'recorded')",
      8_000,
      "the Continue sent again",
    );
    same(await sentAgain(cdp, "continue", "recorded"), true, "Continue sent again after the draw");
    await noFault(cdp, "Handoff");
  } finally {
    await removeInitScript(cdp, recorder);
  }
}

// Requests that read and run no script.
const READS = new Set([
  "planMetadata",
  "viewCalls",
  "drawCode",
  "randomTried",
  "loadDebugForm",
  "randomControl",
]);
/**
 * Whether `op` was refused at a draw on the last Worker and then, once that draw's resolution was answered `resolved`,
 * sent again before any other request of the session but reads, the same request (for a `continue`, its capture), and
 * answered `taken` (`recordPosts`).
 */
async function sentAgain(cdp, op, taken) {
  const own = (await posts(cdp)).filter(
    ({ worker }, _, all) => worker === Math.max(...all.map((each) => each.worker)),
  );
  const refused = own.findIndex((each) => each.op === op && each.reply === "randomDrawPending");
  const resolved = own.findIndex(
    (each, index) =>
      index > refused &&
      each.op === "resolveDraw" &&
      each.drawId === own[refused]?.pendingDraw &&
      each.reply === "resolved",
  );
  const next = own.findIndex(
    (each, index) => index > resolved && each.at > own[resolved]?.repliedAt && !READS.has(each.op),
  );
  return (
    refused !== -1 &&
    resolved !== -1 &&
    own[next]?.op === op &&
    own[next].capture === own[refused].capture &&
    own[next].reply === taken
  );
}

/**
 * A draw before the first interaction, which the Start itself runs (fixture `debug-random-opening`), with Choose
 * outcomes on: it asks before anything is said, and the `start` carries the control, at Start, at Reload session and
 * Reset session after the end, and at the Start a lost Worker's page offers, its fresh Worker's bundle held (`build`).
 */
export async function debugRandomOpeningScenario(cdp, origin, build) {
  const recorder = await recordPosts(cdp);
  const room = `${origin}/player/?package=debug-random-opening&room=debug`;
  // The opening draw asks before its line is said, from a `start` that carried the control.
  const opening = async (what) => {
    await picker(cdp, "chance").catch((error) => {
      throw new Error(`${what}: ${error.message}`);
    });
    same(
      await value(cdp, `${ROWS}.some((row) => /opening (true|false)$/.test(row))`),
      false,
      `${what}: said before`,
    );
    const own = formBeforeControl(await posts(cdp), true, what);
    same(own.findLast(({ op }) => op === "start")?.control, true, `${what}: the Start's control`);
    await answer(cdp, "true");
    await waitFor(
      cdp,
      `${ROWS}.some((row) => row.endsWith('opening true'))`,
      REPLY_MS,
      `${what}: the outcome`,
    );
  };
  try {
    await setViewport(cdp, 1440, 900);
    await navigate(cdp, room);
    await waitFor(cdp, visible(START), 8_000, "the start page");
    await chooseOutcomes(cdp);
    await press(cdp, query(START), "Start");
    await opening("Start");
    for (const action of ["reload", "reset"]) {
      await choose(cdp, "End");
      await waitFor(cdp, visible("[data-session-end-close]"), 8_000, "the end dialog");
      await physicalClick(cdp, "[data-session-end-close]");
      await waitFor(
        cdp,
        `${query(START)}?.textContent.trim() === 'Start debug session'`,
        8_000,
        "Start",
      );
      await press(cdp, query(`[data-debug-${action}]`), action);
      await opening(action);
    }
    await navigate(cdp, room);
    await waitFor(cdp, visible(START), 8_000, "the start page");
    await chooseOutcomes(cdp);
    build.hold(3_000);
    await loseEngines(cdp);
    // The lost Worker's form counts for nothing: the switch goes, the setting stays.
    await waitFor(cdp, `!!${LOST_START}`, 8_000, "the Start a lost Worker's page offers");
    await openPanel(cdp);
    same(await offered(cdp), false, "Choose outcomes from the lost Worker's form");
    await press(cdp, LOST_START, "the Start a lost Worker's page offers");
    await opening("Start after a lost Worker");
  } finally {
    await removeInitScript(cdp, recorder);
  }
}

/** Lets the page keep its session as a hidden page does. */
async function hidePage(cdp) {
  await evaluate(
    cdp,
    `Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
     document.dispatchEvent(new Event('visibilitychange'));
     delete document.visibilityState;`,
  );
}
/** The debug room's kept session records, each as its JSON. */
function keptNow(cdp) {
  return evaluate(
    cdp,
    `return new Promise((resolve) => {
      const request = indexedDB.open('teasescript-debug-rooms');
      request.onsuccess = () => {
        const database = request.result;
        if (!database.objectStoreNames.contains('sessions')) { database.close(); return resolve([]); }
        const all = database.transaction('sessions').objectStore('sessions').getAll();
        all.onsuccess = () => { database.close(); resolve(all.result.map((record) => JSON.stringify(record))); };
        all.onerror = () => resolve([]);
      };
      request.onerror = () => resolve([]);
    })`,
  );
}
/**
 * Waits until the debug room keeps a record that holds `text`, read without the escapes of the state it nests, and was
 * not among `before` (`keptNow`).
 */
async function keptWith(cdp, text, before) {
  for (const deadline = Date.now() + 8_000; ; await delay(100)) {
    const kept = await keptNow(cdp);
    if (
      kept.some((record) => record.replaceAll("\\", "").includes(text) && !before.includes(record))
    )
      return;
    if (Date.now() > deadline) throw new Error(`The debug room kept no new session with ${text}`);
  }
}

/**
 * Records the page's requests to its engine Worker with their replies (`handoffTrace`: `op`, `sent`, `delivered`,
 * `result`, the draw a reply's view stands at, `argument`), and holds the first reply to `window.handoffGate` until
 * `window.handoffRelease()`: the first that answers `window.handoffMatch` where one is set, else the first whose view
 * stands at a draw.
 */
function drawReplyGate(cdp) {
  return addInitScript(
    cdp,
    `{ const Base = window.Worker; const post = Base.prototype.postMessage; const records = new WeakMap(); let sequence = 0;
       window.handoffTrace = [];
       window.Worker = class extends Base {
         constructor(...args) {
           super(...args);
           const mine = new Map();
           records.set(this, mine);
           this.addEventListener('message', (event) => {
             const reply = event.data;
             const entry = mine.get(reply?.id);
             if (!entry || reply?.kind !== 'reply') return;
             Object.assign(entry, { result: reply.ok ? (reply.result?.outcome?.kind ?? reply.result?.kind ?? 'ok') : 'failed',
               draw: reply.view?.state?.randomDraw?.drawId ?? null });
             if (entry.op === window.handoffGate && !window.handoffRelease &&
                 (window.handoffMatch ? entry.result === window.handoffMatch : entry.draw !== null)) {
               event.stopImmediatePropagation();
               window.handoffHeld = { ...entry };
               window.handoffRelease = () => {
                 window.handoffGate = null;
                 window.handoffRelease = null;
                 entry.delivered = ++sequence;
                 this.dispatchEvent(new MessageEvent('message', { data: reply }));
               };
               return;
             }
             entry.delivered ??= ++sequence;
           });
         }
       };
       Base.prototype.postMessage = function (message, ...rest) {
         if (typeof message?.op === 'string') {
           const entry = { op: message.op, id: message.id, sent: ++sequence,
             argument: message.op === 'resolveDraw' ? (typeof message.args?.outcome === 'string' ? message.args.outcome : 'chosen')
               : message.op === 'setDebugMode' ? message.args?.on
               : message.op === 'start' ? { debugMode: message.args?.options?.debugMode, controlled: message.args?.random?.intent?.control != null }
               : null };
           records.get(this)?.set(message.id, entry);
           window.handoffTrace.push(entry);
         }
         return Reflect.apply(post, this, [message, ...rest]);
       }; }`,
  );
}
// Requests that run no script and change nothing the session runs with.
const QUIET = [
  "viewCalls",
  "debugView",
  "randomTried",
  "captureKeep",
  "captureKept",
  "planMetadata",
  "drawCode",
  "loadDebugForm",
  "randomControl",
];
const DEBUG_ACTIVE = `${query("[data-debug-active]")}?.getAttribute('aria-checked')`;

/**
 * A reply that brings a draw, held while Debug, or Choose outcomes alone, is turned off (`chooseOnly`), with the page
 * hidden first where `hide`: once it is delivered, the draw goes on naturally, once, with no observation before it,
 * and Debug's change is taken right after it, before any other request that runs script; a Run comes only once Debug
 * is off. Returns the trace from the held reply on.
 */
async function offWhileHeld(cdp, op, act, { chooseOnly = false, hide = false } = {}) {
  await evaluate(
    cdp,
    `window.handoffGate = ${JSON.stringify(op)}; window.handoffHeld = null; window.handoffRelease = null;`,
  );
  await act();
  await waitFor(cdp, "!!window.handoffHeld", 8_000, `${op}: its reply with a draw`);
  if (hide) await hidePage(cdp);
  await openPanel(cdp);
  await physicalClick(cdp, chooseOnly ? SWITCH : "[data-debug-active]");
  if (chooseOnly) {
    await waitFor(
      cdp,
      `${query(SWITCH)}?.getAttribute('aria-checked') === 'false'`,
      4_000,
      "Choose outcomes off",
    );
    same(await value(cdp, DEBUG_ACTIVE), "true", `${op}: Debug stays on`);
  } else await waitFor(cdp, `${DEBUG_ACTIVE} === 'false'`, 4_000, `${op}: Debug off`);
  await evaluate(cdp, "window.handoffRelease();");
  // The trace is read once the draw's resolution, and Debug off's change sent after its reply where Debug goes off, have
  // replied: a change sent while the draw waited is refused (`randomDrawPending`) and sent again after it (#5803).
  const resolved = `window.handoffTrace.find((each) => each.op === 'resolveDraw' && each.sent > window.handoffHeld.sent && each.result !== undefined)`;
  await waitFor(
    cdp,
    chooseOnly
      ? `!!${resolved}`
      : `((resolution) => !!resolution && window.handoffTrace.some((each) => each.op === 'setDebugMode' && each.sent > resolution.delivered && each.result !== undefined))(${resolved})`,
    8_000,
    `${op}: the draw's resolution${chooseOnly ? "" : " and Debug off"}`,
  );
  const trace = (
    await value(cdp, "window.handoffTrace.filter((each) => each.sent >= window.handoffHeld.sent)")
  ).slice(1);
  const resolutions = trace.filter((each) => each.op === "resolveDraw");
  same(
    resolutions.map(({ argument, result }) => [argument, result]),
    [["natural", "resolved"]],
    `${op}: the draw's resolution`,
  );
  const [resolution] = resolutions;
  same(
    trace.filter((each) => each.op === "observeInput" && each.sent < resolution.sent).length,
    0,
    `${op}: no observation before the draw's own resolution`,
  );
  const next = trace.find((each) => each.sent > resolution.delivered && !QUIET.includes(each.op));
  const modes = trace.filter((each) => each.op === "setDebugMode");
  if (chooseOnly) same(modes, [], `${op}: Debug mode left as it is`);
  else {
    same(
      [next?.op, next?.argument, next?.result],
      ["setDebugMode", false, "set"],
      `${op}: Debug off taken next`,
    );
    same(
      trace.every((each) => each.op !== "debugRun" || each.sent > next.delivered),
      true,
      `${op}: a Run only once Debug is off`,
    );
  }
  same(await value(cdp, stopText), null, `${op}: no error stop`);
  return trace;
}

/**
 * Debug, or Choose outcomes alone, turned off while a reply that brings a draw is on its way (a Step, Run, choice,
 * deadline, also on a hidden page, time skip, Start or Continue): the draw goes on naturally to the next interaction,
 * Choose outcomes off alone keeps a Step stop, and refused input is taken before Debug off's Run. A picker that waits for
 * its answer holds Debug.
 */
export async function debugRandomWithdrawnScenario(cdp, origin) {
  const gate = await drawReplyGate(cdp);
  const recorder = await recordPosts(cdp);
  const handoff = async () => {
    await setViewport(cdp, 1440, 900);
    await navigate(cdp, `${origin}/player/?package=debug-random-handoff&room=debug`);
    await waitFor(cdp, visible(START), 8_000, "the start page");
    await chooseOutcomes(cdp);
  };
  const started = async (part) => {
    await debugRoom(cdp, origin);
    await chooseOutcomes(cdp);
    await press(cdp, query(START), "Start");
    await waitFor(cdp, `!!${choiceButton(part)}`, 8_000, part);
  };
  const toLoop = () => stepToLoop(cdp, origin);
  const reaches = (label, what) => waitFor(cdp, `!!${choiceButton(label)}`, 8_000, what);
  try {
    await toLoop();
    await offWhileHeld(cdp, "debugStep", () => physicalClick(cdp, STEP));
    await reaches("Done", "Step into the loop count, Debug off: Done");

    await toLoop();
    await offWhileHeld(cdp, "debugStep", () => physicalClick(cdp, STEP), { chooseOnly: true });
    await waitFor(
      cdp,
      `${STEPS_LINE}.startsWith('Stopped before')`,
      8_000,
      "Choose outcomes off: the Step stop stays",
    );

    await handoff();
    await openPanel(cdp);
    await physicalClick(cdp, STEP);
    await press(cdp, query(START), "Start");
    await waitFor(cdp, `${query(RUN)}?.disabled === false`, 8_000, "Run");
    await offWhileHeld(cdp, "debugRun", () => physicalClick(cdp, RUN));
    await reaches("End", "Run into the draws, Debug off: End");

    await started("Kinds");
    await offWhileHeld(cdp, "selectChoice", () => press(cdp, choiceButton("Kinds"), "Kinds"));
    await reaches("Done", "A choice, Debug off: Done");

    await started("Kinds");
    await offWhileHeld(cdp, "selectChoice", () => press(cdp, choiceButton("Kinds"), "Kinds"), {
      chooseOnly: true,
    });
    await reaches("Done", "A choice, Choose outcomes off: Done");

    for (const options of [{}, { hide: true }, { hide: true, chooseOnly: true }]) {
      const what = `A deadline${options.hide ? " on a hidden page" : ""}, ${options.chooseOnly ? "Choose outcomes" : "Debug"} off`;
      await started("Later");
      await offWhileHeld(cdp, "observeTime", () => choose(cdp, "Later"), options);
      await reaches("Done", `${what}: Done`);
    }

    await started("Later");
    await choose(cdp, "Later");
    await offWhileHeld(cdp, "stepTime", () =>
      physicalClick(cdp, '[data-development-time-action="advance-1min"]'),
    );
    await reaches("Done", "A time skip, Debug off: Done");

    await handoff();
    await offWhileHeld(cdp, "start", () => press(cdp, query(START), "Start"));
    same(
      (await value(cdp, "window.handoffHeld")).argument,
      { debugMode: true, controlled: true },
      "The Start as it was sent",
    );
    await reaches("End", "A Start, Debug off: End");
    same(
      await sentAgain(cdp, "setDebugMode", "set"),
      true,
      "A Start: Debug mode sent again after the draw",
    );
    await choose(cdp, "End");
    await waitFor(
      cdp,
      `${ROWS}.some((row) => row.endsWith('end mode false'))`,
      8_000,
      "A Start: end mode false",
    );

    // The picker holds Debug while its own answer is on its way, and the next draw asks.
    await handoff();
    await evaluate(
      cdp,
      "window.handoffGate = 'resolveDraw'; window.handoffHeld = null; window.handoffRelease = null;",
    );
    await press(cdp, query(START), "Start");
    await picker(cdp, "chance");
    await physicalClickOn(cdp, outcome("true"), "the first outcome");
    // A stop says whether the answer went to the Worker and whether its reply came: this page's requests, since its
    // load a short list (#5803).
    await waitFor(
      cdp,
      "!!window.handoffHeld",
      8_000,
      "the answer's reply with the next draw",
    ).catch(async (error) => {
      const trace = await value(cdp, "window.handoffTrace ?? 'no handoffTrace'").catch(
        (read) => `unread: ${read.message}`,
      );
      throw new Error(`${error.message}; the page's requests: ${JSON.stringify(trace)}`);
    });
    await openPanel(cdp);
    await physicalClick(cdp, "[data-debug-active]");
    same(await value(cdp, DEBUG_ACTIVE), "true", "Debug while the picker's answer waits");
    await evaluate(cdp, "window.handoffRelease();");
    await picker(cdp, "chance");
    await answer(cdp, "true");
    await reaches("End", "The second draw answered: End");

    // Stepped to a statement of two draws, kept at the first and continued in another time zone, Debug turned off while
    // the kept draw's natural resolution brings the second: the refused input is taken, in order, before the Run, and
    // the Run only once the session has Debug off. `flips`: Debug turned on while the refusal of Debug off is held, and
    // off again while the Continue's own reply is held.
    for (const flips of [false, true]) {
      const what = `Continue at two draws in one statement${flips ? ", Debug turned on and off again" : ""}`;
      await cdp.call("Emulation.setTimezoneOverride", { timezoneId: "UTC" });
      await navigate(cdp, `${origin}/player/?package=debug-random-capture&room=debug`);
      await waitFor(cdp, visible(START), 8_000, "the start page");
      await chooseOutcomes(cdp);
      const before = await keptNow(cdp);
      await openPanel(cdp);
      await physicalClick(cdp, STEP);
      await press(cdp, query(START), "Start");
      await waitFor(cdp, `${query(STEP)}?.disabled === false`, 8_000, "the first statement's stop");
      await physicalClick(cdp, STEP);
      await picker(cdp, "chance");
      await hidePage(cdp);
      await keptWith(cdp, "drawId", before);
      await cdp.call("Emulation.setTimezoneOverride", { timezoneId: "Pacific/Honolulu" });
      // Releases the held reply, where one is, and holds the next reply to `op` that answers `match`, in one turn of the
      // page, so that no reply comes between.
      const holdNext = (op, match) =>
        evaluate(
          cdp,
          `window.handoffRelease?.(); window.handoffGate = ${JSON.stringify(op)};
           window.handoffMatch = ${JSON.stringify(match)}; window.handoffHeld = null; window.handoffRelease = null;`,
        );
      const debugTo = async (on) => {
        await openPanel(cdp);
        await physicalClick(cdp, "[data-debug-active]");
        await waitFor(
          cdp,
          `${DEBUG_ACTIVE} === '${on}'`,
          4_000,
          `${what}: Debug ${on ? "on" : "off"}`,
        );
      };
      await holdNext("resolveDraw", null);
      await loseAndContinue(cdp);
      await waitFor(cdp, "!!window.handoffHeld", 8_000, `${what}: the kept draw's resolution`);
      const from = await value(cdp, "window.handoffHeld.sent");
      await debugTo(false);
      if (flips) {
        await holdNext("setDebugMode", "randomDrawPending");
        await waitFor(cdp, "!!window.handoffHeld", 8_000, `${what}: Debug off refused`);
        await debugTo(true);
        await holdNext("continue", "recorded");
        await waitFor(cdp, "!!window.handoffHeld", 8_000, `${what}: the Continue recorded`);
        await debugTo(false);
      }
      await evaluate(cdp, "window.handoffRelease(); window.handoffMatch = null;");
      await reaches("End", `${what}: End`);
      const sent = await value(
        cdp,
        `window.handoffTrace.filter((each) => each.sent > ${from} && ['setDebugMode', 'continue', 'debugRun'].includes(each.op))`,
      );
      const taken = sent.filter(({ result }) => result !== "randomDrawPending");
      const run = taken.find(({ op }) => op === "debugRun");
      const recorded = taken.find(({ op, result }) => op === "continue" && result === "recorded");
      const off = taken.findLast(
        ({ op, argument, result, sent: at }) =>
          op === "setDebugMode" &&
          argument === false &&
          result === "set" &&
          run !== undefined &&
          at < run.sent,
      );
      same(
        [
          recorded !== undefined && run !== undefined && recorded.delivered < run.sent,
          off !== undefined && off.delivered < run.sent,
          // Steady off: Debug off is taken before the Continue is sent again.
          flips || (off !== undefined && recorded !== undefined && off.delivered < recorded.sent),
          await value(
            cdp,
            `${ROWS}.find((row) => row.includes('Run mode'))?.endsWith('Run mode false')`,
          ),
        ],
        [true, true, true, true],
        `${what}: the Continue and Debug off taken before the Run, which reads Debug off`,
      );
    }
    await noFault(cdp, "Withdrawn");
  } finally {
    await cdp.call("Emulation.setTimezoneOverride", { timezoneId: "" });
    await removeInitScript(cdp, recorder);
    await removeInitScript(cdp, gate);
  }
}
