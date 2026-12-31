// The Playroom browser smoke's Debug rewind (docs/DEBUGGER.md "Rewind", #3040 row 6a) on `rewind`, with the page's own
// recording and seek Worker: Back to here's name, the bar's status while a point loads and shows, the later messages'
// screen-reader prefix, the Tease's controls unavailable while held, focus on the bar, Back to live once with its
// announcement, and Debug off, from the panel or Settings' Debug menu, returning first; on `rewind-stage`, the Stage's
// cached photos kept through a hold; on `rewind-long`, what a point opens on. A build with local changes refuses Back to
// here instead, and each scenario checks that refusal at its own first Back to here, then stops (`refusedHere`, #5998).
import {
  addInitScript,
  delay,
  evaluate,
  navigate,
  physicalClick,
  physicalClickOn,
  pressEscape,
  removeInitScript,
  setViewport,
  value,
  visible,
  waitFor,
} from "../driver.mjs";
import {
  consoleRefusal,
  playroomBuild,
  readsRecordings,
  recordingRefused,
} from "../changed-build.mjs";
import { debugMenuOn, openSettings, takesClick } from "./debug-recording.mjs";

const START = "[data-session-start]";
const LAUNCHER = '[data-tools-focus="launcher:Debug"]';
const ROWS = `[...document.querySelectorAll('.transcript-entry')].map((entry) => entry.textContent.trim())`;
const choice = (label) =>
  `[...document.querySelectorAll('[data-foreground-controls] button')].find((button) => button.textContent.trim() === ${JSON.stringify(label)})`;
const STATUS = `(document.querySelector('[data-rewind-status]')?.textContent.trim() ?? null)`;
// The later messages' caption in view, not under the Stage or the bar.
const LATER_IN_VIEW = `(() => { const label = document.querySelector('[data-future-label]'); const box = label?.getBoundingClientRect(); return !!box && label.contains(document.elementFromPoint(box.x + 4, box.y + box.height / 2)); })()`;
const BACK = "document.querySelector('[data-back-to-here]')";
// A control of the point's interaction in view: a hit at its centre lands in the controls it belongs to.
const CONTROL_IN_VIEW = (control) =>
  `(() => { const element = ${control}; const box = element?.getBoundingClientRect(); const hit = box && document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2); return !!hit && element.closest('[data-foreground-controls]').contains(hit); })()`;
const SAID = `document.querySelector('[data-rewind-announcement]')?.textContent.trim()`;
// A Back's seek reads the recording in a Worker of its own: on a busy worker, more than a reply's time.
const SEEK_MS = 60_000;

function expect(condition, what, seen) {
  if (!condition) throw new Error(`${what}: ${JSON.stringify(seen)}`);
}

async function press(cdp, expression, what) {
  await waitFor(cdp, `!!${expression}`, 15_000, what);
  await physicalClickOn(cdp, expression, what);
}

/**
 * Back to here, again while it is refused as busy: an answer's own work, such as its keep, refuses it for a moment
 * (DEBUGGER.md "Rewind", "Admission").
 */
async function back(cdp) {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    await press(cdp, BACK, "Back to here");
    await delay(250);
    if ((await value(cdp, STATUS)) !== null) return;
  }
  throw new Error("Back to here was refused as busy throughout");
}

/** Back to the first answer, until its point shows. */
async function backToFirst(cdp) {
  await back(cdp);
  await waitFor(cdp, `${STATUS} === 'Reviewing · Point 1 of 2'`, SEEK_MS, "the first point");
}

/** Opens the Debug panel from its launcher where it is closed. */
async function openDebugPanel(cdp) {
  if (!(await value(cdp, visible("[data-debug-active]")))) {
    await waitFor(cdp, `!!document.querySelector('${LAUNCHER}')`, 15_000, "the Debug launcher");
    await physicalClick(cdp, LAUNCHER);
  }
  await waitFor(cdp, visible("[data-debug-active]"), 15_000, "the Debug switch");
}

async function startInDebug(cdp, address) {
  await setViewport(cdp, 1440, 900);
  await navigate(cdp, address);
  await waitFor(cdp, visible(START), 15_000, "the start page");
  await debugMenuOn(cdp);
  await waitFor(
    cdp,
    `!document.querySelector('[data-player-settings]') && ${takesClick(START)}`,
    15_000,
    "Start taking the click after Settings closed",
  );
  await physicalClick(cdp, START);
}

/**
 * Where the Playroom build does not read its recordings (`playroomBuild`), checks that the Back to here `expression`
 * names is refused, says so for scenario `name`, and gives true: the scenario stops there.
 */
async function refusedHere(cdp, name, expression) {
  const build = playroomBuild();
  if (readsRecordings(build)) return false;
  const seen = consoleRefusal(cdp);
  try {
    await recordingRefused(name, "the rewind", build, {
      press: () => physicalClickOn(cdp, expression, "Back to here"),
      refused: seen.refused,
      played: async () => (await value(cdp, STATUS))?.startsWith("Reviewing") === true,
    });
  } finally {
    seen.stop();
  }
  return true;
}

export async function debugRewindScenario(cdp, origin) {
  await startInDebug(cdp, `${origin}/player/?package=rewind`);
  await press(cdp, choice("Red"), "the first ask");
  await waitFor(
    cdp,
    `${ROWS}.some((row) => row.includes('First: Red.')) && !!${choice("Left")}`,
    15_000,
    "the second ask",
  );
  const live = await value(cdp, ROWS);

  // Back to here names the answer it goes back before.
  await waitFor(cdp, `!!${BACK}`, 15_000, "Back to here on the first answer");
  const named = await value(cdp, `${BACK}.getAttribute('aria-label')`);
  expect(named === "Back to here, before you answered Red", "Back to here's name", named);

  // The point shows paused under the bar's status; the live session's later messages are grey, each named Later.
  if (await refusedHere(cdp, "debugRewind", BACK)) return;
  await back(cdp);
  // Back to here went with the click's focus: it is on the bar's Back to live.
  await waitFor(
    cdp,
    `document.activeElement?.matches('[data-rewind-return]') === true`,
    5_000,
    "focus on Back to live",
  );
  const loading = await value(cdp, STATUS);
  expect(
    loading === "Loading · Point 1 of 2" || loading === "Reviewing · Point 1 of 2",
    "the status at the click",
    loading,
  );
  await waitFor(cdp, `${STATUS} === 'Reviewing · Point 1 of 2'`, SEEK_MS, "the first point");
  const LATER = `[...document.querySelectorAll('.transcript-entry[data-future]')].map((entry) => entry.textContent.trim())`;
  // The transcript lays its rows out a frame after they come.
  await waitFor(cdp, `${LATER}.length >= 2`, 5_000, "the later messages").catch(() => {});
  const later = await value(cdp, LATER);
  expect(
    later.length >= 2 && later.every((text) => text.includes("Later:")),
    "the later messages",
    { later, rows: await value(cdp, ROWS) },
  );
  // Under one caption, as a screen reader hears each.
  expect(later[0].includes("Later"), "the later messages' caption", later[0]);
  // The point opens with its first later message in view.
  await waitFor(cdp, LATER_IN_VIEW, 5_000, "the Later caption in view");
  expect(
    !!(await value(cdp, `${choice("Blue")}`)),
    "the first ask shows again",
    await value(cdp, ROWS),
  );
  // The point's own controls stand with what it reached, before Later, and show at entry.
  const placed = await value(
    cdp,
    `(() => { const blue = ${choice("Blue")}?.getBoundingClientRect(); const label = document.querySelector('[data-future-label]')?.getBoundingClientRect(); return !!blue && !!label && blue.bottom <= label.top; })()`,
  );
  expect(placed === true, "the point's controls before Later", await value(cdp, ROWS));
  await waitFor(cdp, CONTROL_IN_VIEW(choice("Blue")), 5_000, "the point's controls in view");

  // The point's controls and the composer stay readable but are unavailable while held (`:disabled`, as a disabled
  // fieldset's controls are).
  const tease = await value(
    cdp,
    `[${choice("Blue")}?.matches(':disabled'), document.querySelector('[data-composer-input]')?.matches(':disabled')]`,
  );
  expect(tease[0] === true && tease[1] === true, "the Tease's controls while held", tease);

  // Forward shows the next point, opening on what it reached: the second ask, the last point, focus on Back to live.
  await physicalClick(cdp, "[data-rewind-forward]");
  await waitFor(cdp, `${STATUS} === 'Reviewing · Point 2 of 2'`, SEEK_MS, "the second point");
  await waitFor(cdp, CONTROL_IN_VIEW(choice("Left")), 5_000, "the second point's controls in view");
  await waitFor(
    cdp,
    `document.activeElement?.matches('[data-rewind-return]') === true`,
    5_000,
    "focus on Back to live at the last point",
  );

  // Debug's settings the hold keeps nothing of are unavailable while it stands.
  await openDebugPanel(cdp);
  const settings = await value(
    cdp,
    `['[aria-label="Auto-skip"]', '[data-development-time-action="advance-10s"]', '[data-debug-random-active]'].map((selector) => { const control = document.querySelector(selector); return control === null ? null : control.disabled; })`,
  );
  expect(
    settings[0] === true && settings[1] === true && settings[2] !== false,
    "Auto-skip, Advance and Choose outcomes unavailable while held",
    settings,
  );

  // Back to live shows the live session again, once, and says so.
  await physicalClick(cdp, "[data-rewind-return]");
  await waitFor(cdp, `${STATUS} === null && !!${choice("Left")}`, 15_000, "the live session");
  const returned = await value(cdp, ROWS);
  expect(JSON.stringify(returned) === JSON.stringify(live), "the live transcript", {
    live,
    returned,
  });
  const said = await value(cdp, SAID);
  expect(said === "Back to live.", "the return's announcement", said);
  // Focus Back to live had goes to the live choice.
  await waitFor(
    cdp,
    `document.activeElement === ${choice("Left")}`,
    5_000,
    "focus on the live choice",
  );

  // Debug off returns first: the live session shows again, and the bar goes.
  await backToFirst(cdp);
  await openDebugPanel(cdp);
  await physicalClick(cdp, "[data-debug-active]");
  await waitFor(
    cdp,
    `${STATUS} === null && !!${choice("Left")}`,
    15_000,
    "the live session at Debug off",
  );
  const off = await value(cdp, ROWS);
  // With Debug off, no answer offers Back to here.
  const unoffered = live.map((row) => row.replace(/^Back to here /u, ""));
  expect(JSON.stringify(off) === JSON.stringify(unoffered), "the live transcript at Debug off", {
    live,
    off,
  });

  // Settings' Debug menu off returns too, and says so with the Debug panel gone.
  await physicalClick(cdp, "[data-debug-active]");
  await backToFirst(cdp);
  await openSettings(cdp);
  await waitFor(cdp, visible('[data-player-setting="debug-menu"]'));
  // Settings hides none of the regions that are there only to speak (#8443).
  const muted = await value(
    cdp,
    `[...document.querySelectorAll('.sr-only[role="status"]')].filter((region) => region.closest('[aria-hidden="true"]')).map((region) => region.outerHTML)`,
  );
  expect(muted.length === 0, "status regions hidden under Settings", muted);
  await physicalClick(cdp, '[data-player-setting="debug-menu"]');
  await pressEscape(cdp);
  // Settings closes before the next click, which it would otherwise take.
  await waitFor(
    cdp,
    `!(${visible('[data-player-setting="debug-menu"]')})`,
    15_000,
    "Settings closed",
  );
  await waitFor(cdp, `${STATUS} === null`, 15_000, "the live session at the Debug menu off");
  const menuOff = await value(cdp, SAID);
  expect(menuOff === "Back to live.", "the announcement at the Debug menu off", menuOff);

  // The live session runs on.
  await physicalClickOn(cdp, choice("Left"), "Left");
  await waitFor(
    cdp,
    `${ROWS}.some((row) => row.includes('Second: Left.'))`,
    15_000,
    "the live session's next answer",
  );
}

const STAGE_PHOTOS = `return (async () => (await (await caches.open('teasescript-stage-photos')).keys()).map((entry) => new URL(entry.url).pathname))();`;

/**
 * A point shown reads; it never rewrites the page's Stage cache (rulings 85792 and 86136): with Red's download refused
 * while it plays, the cache holds Left alone before Back, while the second point shows Red, and after Back to live, which
 * shows Left from the cache with its download refused.
 */
export async function debugRewindStageScenario(cdp, origin) {
  const photo = (name) => `document.querySelector('[data-stage-source$="/images/${name}.svg"]')`;
  const shown = (name) =>
    `!!${photo(name)} && ${photo(name)}.complete && ${photo(name)}.naturalWidth > 0`;
  const onlyLeft = (paths) => paths.length === 1 && paths[0].endsWith("/images/Left.svg");
  const beforeLeft = `document.querySelector('[data-back-to-here][aria-label$="answered Left"]')`;
  await startInDebug(cdp, `${origin}/player/?package=rewind-stage`);
  await cdp.call("Network.enable");
  await cdp.call("Network.setBlockedURLs", { urls: ["*/images/Red.svg"] });
  try {
    await press(cdp, choice("Red"), "the first ask");
    await press(cdp, choice("Left"), "the second ask");
    await waitFor(
      cdp,
      `(${shown("Left")}) && !!${choice("Stay")}`,
      15_000,
      "the live photo at the third ask",
    );
    const before = await evaluate(cdp, STAGE_PHOTOS);
    expect(onlyLeft(before), "the cache before Back", before);
    await cdp.call("Network.setBlockedURLs", { urls: [] });
    if (await refusedHere(cdp, "debugRewindStage", beforeLeft)) return;
    for (let attempt = 0; attempt < 20 && (await value(cdp, STATUS)) === null; attempt += 1) {
      await press(cdp, beforeLeft, "Back to here before Left");
      await delay(250);
    }
    await waitFor(
      cdp,
      `${STATUS}?.startsWith('Reviewing · Point 2 ')`,
      SEEK_MS,
      "the second point",
    );
    await waitFor(cdp, shown("Red"), 15_000, "Red at the second point");
    await delay(1_000);
    const during = await evaluate(cdp, STAGE_PHOTOS);
    expect(onlyLeft(during), "the cache while the point shows", during);
    await cdp.call("Network.setBlockedURLs", { urls: ["*/images/*"] });
    await physicalClick(cdp, "[data-rewind-return]");
    await waitFor(cdp, `${STATUS} === null && !!${choice("Stay")}`, 15_000, "the live session");
    await waitFor(cdp, shown("Left"), 5_000, "the live photo, from the cache");
    const after = await evaluate(cdp, STAGE_PHOTOS);
    expect(onlyLeft(after), "the cache after Back to live", after);
  } finally {
    await cdp.call("Network.setBlockedURLs", { urls: [] });
  }

  // On a phone, where the later messages and the point's controls do not fit together, the point opens on the end of
  // what it reached and its first later message.
  await setViewport(cdp, 360, 667);
  await back(cdp);
  await waitFor(cdp, `${STATUS}?.startsWith('Reviewing · Point 1 ')`, SEEK_MS, "the first point");
  await shows(
    cdp,
    ["document.querySelector('[data-future-label]')"],
    [CAPTION_SHOWN],
    "the Later caption in view on a phone",
  );
  await physicalClick(cdp, "[data-rewind-return]");
  await waitFor(cdp, `${STATUS} === null`, 15_000, "the live session");
}

/**
 * At `width` × `height`, starts `name` in the debug room with the Debug menu on, as an earlier size or scenario may
 * have left it; `before`, evaluated just before Start, prepares the page.
 */
async function debugRoom(cdp, origin, name, width, height, before = "true") {
  await setViewport(cdp, width, height);
  await navigate(cdp, `${origin}/player/?package=${name}`);
  await waitFor(cdp, visible(START), 15_000, "the start page");
  const setting = '[data-player-setting="debug-menu"]';
  await openSettings(cdp);
  await waitFor(cdp, visible(setting), 15_000, "the Debug menu setting");
  const on = `document.querySelector('${setting}')?.getAttribute('aria-checked') === 'true'`;
  if (!(await value(cdp, on))) await physicalClick(cdp, setting);
  await waitFor(cdp, on, 15_000, "the Debug menu on");
  await pressEscape(cdp);
  await waitFor(cdp, `!(${visible(setting)})`, 15_000, "Settings closed");
  await navigate(cdp, `${origin}/player/?package=${name}&room=debug`);
  await waitFor(cdp, visible(START), 15_000, "the debug room's start page");
  await value(cdp, before);
  const started = "!!document.querySelector('[data-foreground-controls] button')";
  for (let attempt = 0; attempt < 5 && !(await value(cdp, started)); attempt += 1) {
    if (await value(cdp, visible(START))) await physicalClick(cdp, START);
    await delay(1_000);
  }
}

/**
 * Where a point opens (86404, 86694): at both minimum sizes the prompt and choices clear of every overlay and of the
 * bar's own room (88966), the caption hidden only where one crosses it, Return to latest yielding at 360 × 667; where
 * all fit, also the caption and first later message, far from the end too; the controls first in the document. A
 * refused Forward leaves the scroll.
 */
export async function debugRewindEntryScenario(cdp, origin) {
  const refusing = await addInitScript(cdp, REFUSE_NEXT_SEEK);
  try {
    for (const [width, height] of [
      [360, 667],
      [1280, 600],
    ]) {
      if (!(await pointOne(cdp, origin, width, height))) return;
      const at = `at ${width} × ${height}`;
      await shows(
        cdp,
        [textOf("Pick a colour."), choice(RED), choice(BLUE)],
        [LATEST_CLEAR],
        `the prompt and the point's controls in view ${at}`,
      );
      await waitFor(cdp, CAPTION_UNCROSSED, 5_000, `the caption hidden only where crossed ${at}`);
      await waitFor(cdp, CONTROLS_FIRST, 5_000, `the controls before the later messages ${at}`);
      if (width === 360) await latestYields(cdp);
      await ownRoom(cdp, at, width !== 360);
      await physicalClick(cdp, "[data-rewind-return]");
      await waitFor(cdp, `${STATUS} === null`, 15_000, "the live session");
    }
    await entry(cdp, origin);
  } finally {
    await removeInitScript(cdp, refusing);
  }
}

/** Waits until each of `items` shows clear of the overlays and each of `checks` holds; a failure names their boxes. */
async function shows(cdp, items, checks, what) {
  await waitFor(cdp, [...items.map(inView), ...checks].join(" && "), 5_000).catch(async () => {
    const around = [
      "document.querySelector('.transcript-scroll')",
      "document.querySelector('.return-to-latest')",
      "...document.querySelector('[data-conversation-overlay]').children",
    ];
    const boxes = await value(
      cdp,
      `[${[...items, ...around].join(", ")}].map((item) => { const box = item?.getBoundingClientRect(); return box ? [Math.round(box.top), Math.round(box.bottom)] : null; })`,
    );
    const held = checks.length === 0 ? [] : await value(cdp, `[${checks.join(", ")}]`);
    throw new Error(`${what}: boxes ${JSON.stringify(boxes)}, checks ${JSON.stringify(held)}`);
  });
}
// Whether what `expression` evaluates to (an element or a range) shows inside the transcript, above the overlays, to
// the pixel the layout rounds to; while held, above the overlay's whole box, where the transcript's clip begins.
const inView = (expression) =>
  `(() => { const box = (${expression})?.getBoundingClientRect(); const view = document.querySelector('.transcript-scroll')?.getBoundingClientRect(); const overlay = document.querySelector('[data-conversation-overlay]'); const held = !!document.querySelector('[data-rewind-inspection]'); const covered = Math.min(held ? overlay.getBoundingClientRect().top : Infinity, ...[...overlay.children].map((child) => child.getBoundingClientRect()).filter((child) => child.height > 0).map((child) => child.top)); return !!box && !!view && box.height > 0 && box.top >= view.top - 1 && box.bottom <= covered + 1; })()`;
// The text of the transcript's message that says `text`, as a range.
const textOf = (text) =>
  `(() => { const walker = document.createTreeWalker(document.querySelector('.transcript-history'), NodeFilter.SHOW_TEXT); for (let node = walker.nextNode(); node; node = walker.nextNode()) if (node.textContent.includes(${JSON.stringify(text)})) { const range = document.createRange(); range.selectNodeContents(node); return range; } return null; })()`;
const FIRST_LATER = "document.querySelector('[data-later-message]')";
// The caption's text shows where no overlay or Return to latest crosses it, and hides only where one does.
const CAPTION_UNCROSSED = `(() => { const label = document.querySelector('[data-future-label]'); if (!label) return false; const box = label.getBoundingClientRect(); const overlay = document.querySelector('[data-conversation-overlay]'); const drawn = [...overlay.children].flatMap((child) => (child.children.length > 0 ? [...child.children] : [child])); const clip = document.querySelector('[data-rewind-inspection]') ? overlay : null; const covers = [...drawn, clip, document.querySelector('.return-to-latest')].filter(Boolean).map((element) => element.getBoundingClientRect()).filter((cover) => cover.height > 0); const crossed = covers.some((cover) => cover.left < box.right && cover.right > box.left && cover.top < box.bottom - 0.5 && cover.bottom > box.top + 0.5); return crossed === (getComputedStyle(label).visibility === 'hidden'); })()`;
// The point's controls come before the first later message's "Later:" in the document, as on the screen, in a list item
// of their own.
const CONTROLS_FIRST = `(() => { const controls = document.querySelector('[data-foreground-controls]'); const later = document.querySelector('.transcript-entry[data-future] .sr-only'); const item = controls?.closest('[role="listitem"]'); return !!item && !!later && !!(controls.compareDocumentPosition(later) & Node.DOCUMENT_POSITION_FOLLOWING) && !item.contains(later) && item.parentElement?.getAttribute('role') === 'none'; })()`;
// The first later message clear of Return to latest, where that shows.
const CLEAR_OF_LATEST = `(() => { const button = document.querySelector('.return-to-latest')?.getBoundingClientRect(); const later = (${FIRST_LATER})?.getBoundingClientRect(); return !!later && (!button || later.bottom <= button.top); })()`;
// Return to latest, where it shows, clear of the point's choices.
const LATEST_CLEAR = `(() => { const latest = document.querySelector('.return-to-latest'); if (!latest || getComputedStyle(latest).visibility === 'hidden') return true; const box = latest.getBoundingClientRect(); return [...document.querySelectorAll('[data-point-controls] button')].every((control) => { const at = control.getBoundingClientRect(); return at.right <= box.left || at.left >= box.right || at.bottom <= box.top || at.top >= box.bottom; }); })()`;
// The caption shows.
const CAPTION_SHOWN = `getComputedStyle(document.querySelector('[data-future-label]')).visibility !== 'hidden'`;
// Return to latest hidden: it takes no focus.
const LATEST_HIDDEN = `(() => { const latest = document.querySelector('.return-to-latest'); if (!latest || getComputedStyle(latest).visibility !== 'hidden') return false; latest.focus(); return document.activeElement !== latest; })()`;
// Return to latest shown; it leaves the page while the view scrolls.
const LATEST_SHOWN = `(() => { const latest = document.querySelector('.return-to-latest'); return !!latest && getComputedStyle(latest).visibility !== 'hidden'; })()`;

/**
 * Return to latest, which would stand over a long choice at 360 × 667, is hidden: it takes no focus and is not in the
 * accessibility tree. A scroll that moves the choices clear of it shows it again.
 */
async function latestYields(cdp) {
  await waitFor(cdp, LATEST_HIDDEN, 5_000, "Return to latest hidden over a choice");
  if (await named(cdp, "Return to latest"))
    throw new Error("Return to latest hidden but in the accessibility tree");
  await value(cdp, "(() => { document.querySelector('.transcript-scroll').scrollTop += 200; })()");
  await waitFor(
    cdp,
    `${LATEST_SHOWN} && ${LATEST_CLEAR}`,
    5_000,
    "Return to latest shown clear of the choices",
  );
  if (!(await named(cdp, "Return to latest")))
    throw new Error("Return to latest shown but not in the accessibility tree");
}
/**
 * Nothing of the conversation shows behind, beside or under the bar and the composer, as the point opens where
 * `opening` (at 360 × 667 Return to latest's row has scrolled already), after a scroll and with a refusal, whose row
 * comes above the commands: they keep their place.
 */
async function ownRoom(cdp, at, opening) {
  if (opening) await nothingBehind(cdp, `as the point opens ${at}`);
  await wheel(cdp, -240);
  await nothingBehind(cdp, `after a scroll ${at}`);
  const before = await value(cdp, FORWARD_BOX);
  await value(cdp, "window.smokeRefuseSeek = true");
  await physicalClick(cdp, "[data-rewind-forward]");
  await waitFor(
    cdp,
    "!!document.querySelector('[data-rewind-problem]')?.textContent.trim()",
    SEEK_MS,
    `Forward refused ${at}`,
  );
  await delay(300);
  const after = await value(cdp, FORWARD_BOX);
  expect(
    Math.abs(after.x - before.x) <= 1 && Math.abs(after.y - before.y) <= 1,
    `Forward in its place with a refusal ${at}`,
    { before, after },
  );
  await nothingBehind(cdp, `with a refusal ${at}`);
  await endClear(cdp, `with a refusal ${at}`);
}
// Scrolled to the end, the transcript's last row ends at or above the overlays' top with the bar at its tallest; it
// checks neither the point's last choice nor that a readable band is left above the bar.
async function endClear(cdp, what) {
  const end = `(() => { const view = document.querySelector('.transcript-scroll'); view.scrollTop = view.scrollHeight; return Math.round(view.scrollTop); })()`;
  for (let attempt = 0, last = -1; attempt < 10; attempt += 1) {
    const now = await value(cdp, end);
    if (now === last) break;
    last = now;
    await delay(300);
  }
  const seen = await value(cdp, LAST_ROW_CLEAR);
  expect(
    seen.bottom <= seen.top + 1,
    `the last row above the bar at the scroll's end ${what}`,
    seen,
  );
}
const LAST_ROW_CLEAR = `(() => { const rows = [...document.querySelectorAll('.transcript-entry')].sort((a, b) => Number(a.dataset.index) - Number(b.dataset.index)); const last = rows.at(-1).getBoundingClientRect(); return { bottom: Math.round(last.bottom), top: Math.round(document.querySelector('[data-conversation-overlay]').getBoundingClientRect().top) }; })()`;
const FORWARD_BOX = `(() => { const box = document.querySelector('[data-rewind-forward]').getBoundingClientRect(); return { x: box.x, y: box.y }; })()`;
// Points from the top of the overlays to the transcript's foot, across its width, where the conversation shows.
const SHOWN_BEHIND = `(() => { const top = document.querySelector('[data-conversation-overlay]').getBoundingClientRect().top; const view = document.querySelector('.transcript-scroll').getBoundingClientRect(); const hits = []; for (let y = top + 1; y < view.bottom - 1; y += 8) for (let x = view.left + 1; x < view.right - 1; x += 16) if (document.elementsFromPoint(x, y).some((element) => element.closest('.transcript-history'))) hits.push([Math.round(x), Math.round(y)]); return hits; })()`;
async function nothingBehind(cdp, what) {
  const hits = await value(cdp, SHOWN_BEHIND);
  expect(
    hits.length === 0,
    `nothing of the conversation behind the bar and the composer ${what}`,
    hits.slice(0, 5),
  );
}
// Scrolls the transcript by `deltaY` with the mouse wheel, over its upper third.
async function wheel(cdp, deltaY) {
  const at = await value(
    cdp,
    `(() => { const box = document.querySelector('.transcript-scroll').getBoundingClientRect(); return { x: box.x + box.width / 2, y: box.y + box.height / 3 }; })()`,
  );
  await cdp.call("Input.dispatchMouseEvent", { type: "mouseWheel", ...at, deltaX: 0, deltaY });
  await delay(600);
}
// Whether the accessibility tree has a node named `name` that it does not ignore.
async function named(cdp, name) {
  const document = await cdp.call("DOM.getDocument", { depth: 0 });
  const found = await cdp.call("Accessibility.queryAXTree", {
    nodeId: document.result.root.nodeId,
    accessibleName: name,
  });
  return found.result.nodes.some((node) => !node.ignored);
}
// The first ask's choices in `rewind-long`, long enough to reach Return to latest's place on a phone.
const RED = "Red: a warm room";
const BLUE = "Blue: the hall";

/**
 * At `width` × `height`, answers Red and Left in `rewind-long` and shows the point before the first answer; false where
 * the build refuses it (`refusedHere`).
 */
async function pointOne(cdp, origin, width, height) {
  await debugRoom(cdp, origin, "rewind-long", width, height);
  await press(cdp, choice(RED), "the first ask");
  // Pressed in the middle of the view, clear of the composer.
  await waitFor(cdp, `!!${choice("Left")}`, 15_000, "the second ask");
  await value(cdp, `${choice("Left")}.scrollIntoView({ block: "center" })`);
  await delay(300);
  await press(cdp, choice("Left"), "the second ask");
  // The third ask's message too: until it is drawn, the first answer's row can still stand from before it (#9412).
  await waitFor(
    cdp,
    `!!${choice("Stay")} && !!${textOf("Last, decide whether to stay.")}`,
    15_000,
    "the third ask",
  );
  const beforeRed = `document.querySelector('[data-back-to-here][aria-label$="answered ${RED}"]')`;
  // The first answer is far above the end: the view goes to the transcript's first rows, after its leading space, until
  // that answer's control is drawn, then puts it in the middle, clear of the composer, in the look that found it.
  await waitFor(
    cdp,
    `(() => {
      const control = ${beforeRed};
      const view = document.querySelector('.transcript-scroll');
      if (control === null) view.scrollTop = view.clientHeight - 80;
      else control.scrollIntoView({ block: "center" });
      return control !== null;
    })()`,
    15_000,
    "Back to here before Red was not drawn at the transcript's first rows",
  );
  if (await refusedHere(cdp, "debugRewindEntry", beforeRed)) return false;
  await delay(300);
  for (let attempt = 0; attempt < 20 && (await value(cdp, STATUS)) === null; attempt += 1) {
    await press(cdp, beforeRed, "Back to here before Red");
    await delay(250);
  }
  const where = `(() => { const view = document.querySelector('.transcript-scroll'); const box = (element) => { const r = element?.getBoundingClientRect(); return r ? [Math.round(r.top), Math.round(r.bottom)] : null; }; return { top: view.scrollTop, room: view.clientHeight, height: view.scrollHeight, lead: box(view.querySelector('.transcript-lead')), first: box(view.querySelector('.transcript-entry')), control: box(${beforeRed}), composer: box(document.querySelector('.composer-container')) }; })()`;
  await waitFor(
    cdp,
    `${STATUS}?.startsWith('Reviewing · Point 1 ')`,
    SEEK_MS,
    "the first point",
  ).catch(async (error) => {
    throw new Error(`${error.message}: ${JSON.stringify(await value(cdp, where))}`);
  });
  return true;
}

// Answers the next seek a page's seek Worker is asked for as failed, once `window.smokeRefuseSeek` is set.
const REFUSE_NEXT_SEEK = `(() => {
  const native = window.Worker;
  window.Worker = class extends native {
    postMessage(message, ...rest) {
      if (window.smokeRefuseSeek && message?.kind === 'seek' && String(this.smokeName).startsWith('playroom-recovery-worker:')) {
        window.smokeRefuseSeek = false;
        queueMicrotask(() => this.dispatchEvent(new MessageEvent('message', { data: { kind: 'sought', id: message.id, found: 'failed', reason: 'smoke' } })));
        return;
      }
      return super.postMessage(message, ...rest);
    }
    constructor(url, options) {
      super(url, options);
      this.smokeName = options?.name;
    }
  };
})();`;

/** Where all fit, a point and the one Forward shows open on the four, and a refused Forward leaves the scroll. */
async function entry(cdp, origin) {
  const opened = (prompt, control, what) =>
    shows(
      cdp,
      [textOf(prompt), control, "document.querySelector('[data-future-label]')", FIRST_LATER],
      [CLEAR_OF_LATEST, CONTROLS_FIRST, CAPTION_SHOWN],
      what,
    );
  const scrolled = `Math.round(document.querySelector('.transcript-scroll').scrollTop)`;
  await pointOne(cdp, origin, 1440, 1100);
  await opened(
    "Pick a colour.",
    choice(BLUE),
    "the first point's prompt, controls, Later and first later message in view",
  );
  // The point's rows stay mounted while the view is away: its controls are the same element after a scroll to the
  // end and back (#6920).
  const controls = "document.querySelector('[data-point-controls]')";
  const opening = await value(cdp, `(window.smokePointControls = ${controls}, ${scrolled})`);
  for (const top of ["view.scrollHeight", opening])
    await value(
      cdp,
      `(() => { const view = document.querySelector('.transcript-scroll'); view.scrollTop = ${top}; })()`,
    ).then(() => delay(400));
  expect(
    await value(cdp, `window.smokePointControls === ${controls} && ${controls}.isConnected`),
    "the point's controls kept while the view was at the end",
    await value(cdp, scrolled),
  );
  // The creator scrolls up; a refused Forward leaves the scroll there.
  const at = await value(
    cdp,
    `(() => { const box = document.querySelector('.transcript-scroll').getBoundingClientRect(); return { x: box.x + box.width / 2, y: box.y + box.height / 3 }; })()`,
  );
  await cdp.call("Input.dispatchMouseEvent", {
    type: "mouseWheel",
    ...at,
    deltaX: 0,
    deltaY: -120,
  });
  await delay(600);
  const kept = await value(cdp, scrolled);
  await value(cdp, "window.smokeRefuseSeek = true");
  await physicalClick(cdp, "[data-rewind-forward]");
  await waitFor(
    cdp,
    "!!document.querySelector('[data-rewind-problem]')?.textContent.trim()",
    SEEK_MS,
    "Forward refused",
  );
  await delay(600);
  const after = await value(cdp, scrolled);
  expect(after === kept, "the scroll at a refused Forward", { kept, after });
  await physicalClick(cdp, "[data-rewind-forward]");
  await waitFor(cdp, `${STATUS}?.startsWith('Reviewing · Point 2 ')`, SEEK_MS, "the second point");
  await opened(
    "Now pick a side.",
    choice("Right"),
    "the second point's prompt, controls, Later and first later message in view",
  );
  await physicalClick(cdp, "[data-rewind-return]");
  await waitFor(cdp, `${STATUS} === null`, 15_000, "the live session");
}
