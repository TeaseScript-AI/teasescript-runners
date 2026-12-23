// The Playroom browser smoke's Debug room on a package address (docs/DEBUGGER.md "Playroom Debug", #3027): with the
// Debug menu off nothing but its switch is new, and with Debug on the inspection room shows what a session of generated
// code holds.
import { join } from "node:path";
import { writeFile } from "node:fs/promises";
import {
  addInitScript,
  assertEqual,
  evaluate,
  focusSeen,
  navigate,
  openPicker,
  physicalClick,
  pressEscape,
  removeInitScript,
  setInputFiles,
  setViewport,
  solidPng,
  typeInto,
  useImage,
  value,
  visible,
  waitFor,
} from "../driver.mjs";
import { assertHands } from "../pointer-shapes.mjs";

const WIDTHS = [
  [1440, 900],
  [390, 844],
];
const START = "[data-session-start]";
const STOP = "[data-session-error-dialog]";
const LAUNCHER = '[data-tools-focus="launcher:Debug"]';
const SKIP = '[data-development-time-action="skip"]';

/**
 * Records every request the page posts to its engine Worker from its load on, as `{ op, session, args }`, in
 * `window.__debugRoomPosts`; a message without an `op` is no request. Returns what `removeInitScript` takes.
 */
function recordPosts(cdp) {
  return addInitScript(
    cdp,
    `{
      window.__debugRoomPosts = [];
      const post = Worker.prototype.postMessage;
      Worker.prototype.postMessage = function (message, ...rest) {
        if (typeof message?.op === "string")
          window.__debugRoomPosts.push(structuredClone({ op: message.op, session: message.session ?? message.args?.session ?? null, args: message.args ?? null }));
        return Reflect.apply(post, this, [message, ...rest]);
      };
    }`,
  );
}
const posts = (cdp) => value(cdp, "window.__debugRoomPosts");

/** Shows the tools menu, from the sidebar's trigger on a narrow screen. */
async function showTools(cdp) {
  if (!(await value(cdp, visible("[data-settings-trigger]"))))
    await physicalClick(cdp, "[data-player-top-bar] [data-sidebar=trigger]");
  await waitFor(cdp, visible("[data-settings-trigger]"));
}
/** Opens Playroom Settings from the tools menu. */
async function openSettings(cdp) {
  await showTools(cdp);
  await physicalClick(cdp, "[data-settings-trigger]");
  await waitFor(cdp, visible('[data-player-setting="testing"]'));
}
/** Closes Settings, and on a narrow screen the tools drawer it opened from, until the start button takes a press. */
async function closeSettings(cdp) {
  await pressEscape(cdp);
  await waitFor(cdp, `!document.querySelector('[data-player-settings]')`);
  if (await value(cdp, visible("[data-tools-surface]"))) await pressEscape(cdp);
}
/** Whether a press at the middle of `selector`'s element reaches it: shown, and not under a drawer or overlay. */
const pressable = (selector) => `(() => {
  const element = document.querySelector('${selector}');
  const box = element?.getBoundingClientRect();
  return !!box && box.width > 0 && element.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
})()`;
/** Presses the start page's button once a press reaches it, past a closing drawer. */
async function start(cdp) {
  await waitFor(cdp, pressable(START));
  await physicalClick(cdp, START);
}

/** The tools menu's launchers, and Settings' Testing controls with each switch's state (`null` for a button). */
async function menuAndSettings(cdp) {
  await showTools(cdp);
  const launchers = await value(
    cdp,
    `[...document.querySelectorAll('[data-tools-focus^="launcher:"]')].map((each) => each.dataset.toolsFocus)`,
  );
  await openSettings(cdp);
  const testing = await value(
    cdp,
    `[...document.querySelectorAll('[data-player-setting="testing"] label, [data-player-setting="testing"] button:not([role="switch"])')].map((row) => [row.textContent.trim(), row.querySelector('[role="switch"]')?.getAttribute('aria-checked') ?? null])`,
  );
  await closeSettings(cdp);
  return { launchers, testing };
}

/** Plays `debug-failure` at `address` to its script error with the name `answer` and the photo at `picture`. */
async function fail(cdp, address, answer, picture) {
  await navigate(cdp, address);
  await start(cdp);
  await waitFor(
    cdp,
    `document.querySelector('[data-composer-input]')?.placeholder === 'Your name'`,
  );
  await focusSeen(cdp, `document.querySelector('[data-composer-input]')`);
  await cdp.call("Input.insertText", { text: answer });
  await physicalClick(cdp, ".composer-send");
  await waitFor(cdp, visible("[data-composer-attach]"));
  await openPicker(cdp);
  await setInputFiles(cdp, "[data-composer-file]", [picture]);
  await useImage(cdp);
  await waitFor(cdp, `document.querySelector('${STOP}')?.dataset.stop === 'script'`);
}
/** The stop dialog's disclosure and its actions, apart. */
const stopDialog = (cdp) =>
  value(
    cdp,
    `({
      technical: !!document.querySelector('${STOP} [data-session-error-technical-toggle]'),
      actions: [...document.querySelectorAll('${STOP} button:not([data-session-error-technical-toggle])')].map((each) => each.textContent.trim()).filter(Boolean),
    })`,
  );

/** What a player sees with the Debug menu off, on the surfaces the page's Debug option reaches. */
export async function menuOffSurfaces(cdp, origin) {
  const seen = [];
  for (const [width, height] of WIDTHS) {
    await setViewport(cdp, width, height);
    await navigate(cdp, `${origin}/player/?package=house`);
    await waitFor(cdp, visible(START));
    const { launchers, testing } = await menuAndSettings(cdp);
    await start(cdp);
    await waitFor(cdp, `!!document.querySelector('[data-foreground-controls] button')`);
    const house = await value(
      cdp,
      `({
        welcome: [...document.querySelectorAll('.transcript-entry')].filter((row) => row.textContent.includes('Welcome to the house')).map((row) => [...row.querySelectorAll('button')].map((each) => each.textContent.trim())),
        foreground: [...document.querySelectorAll('[data-foreground-controls] button')].map((each) => each.textContent.trim()),
      })`,
    );
    seen.push({ width, launchers, testing, ...house });
  }
  return seen;
}

/** `menuOffSurfaces`' answer at both widths: Settings' Debug menu switch, off, before A/B tests. */
const MENU_OFF = WIDTHS.map(([width]) => ({
  width,
  launchers: ["launcher:A/B tests"],
  testing: [
    ["Debug menu", "false"],
    ["A/B tests", "true"],
  ],
  welcome: [[]],
  foreground: ["Leave"],
}));

/**
 * With the Debug menu off on a plain package address, only Settings' Debug menu switch is new; its stop dialog is
 * `debugExportScenario`'s.
 */
export async function debugMenuOffScenario(cdp, origin) {
  assertEqual(
    JSON.stringify(await menuOffSurfaces(cdp, origin)),
    JSON.stringify(MENU_OFF),
    "What the package address shows with the Debug menu off",
  );
}

/** Opens the Debug panel from the tools menu. */
async function openPanel(cdp) {
  if (!(await value(cdp, pressable('[data-debug-tab="now"]')))) {
    if (!(await value(cdp, visible(LAUNCHER))))
      await physicalClick(cdp, "[data-player-top-bar] [data-sidebar=trigger]");
    await waitFor(cdp, visible(LAUNCHER));
    await physicalClick(cdp, LAUNCHER);
  }
  await waitFor(cdp, pressable('[data-debug-tab="now"]'));
}
/** Shows the panel's tab `name`. */
async function showTab(cdp, name) {
  await waitFor(cdp, pressable(`[data-debug-tab="${name}"]`));
  await physicalClick(cdp, `[data-debug-tab="${name}"]`);
  await waitFor(
    cdp,
    `document.querySelector('[data-debug-tab="${name}"]')?.getAttribute('aria-selected') === 'true'`,
  );
}
/** Reads `snapshot` in the page until `ready` holds of that same reading, and returns it: the wait and the read are one. */
async function readWhen(cdp, snapshot, ready, what) {
  const deadline = Date.now() + 8_000;
  let reading;
  do {
    reading = await value(
      cdp,
      `(() => { const seen = ${snapshot}; return { ready: (${ready})(seen), seen }; })()`,
    );
    if (reading.ready) return reading.seen;
    await new Promise((resolve) => setTimeout(resolve, 50));
  } while (Date.now() < deadline);
  throw new Error(`Timed out waiting for ${what}: ${JSON.stringify(reading.seen)}`);
}

/** The room's panel, Now, Variables and chat as the waiting `debug-room` package shows them. */
async function waitingRoom(cdp) {
  await openPanel(cdp);
  await showTab(cdp, "now");
  await waitFor(
    cdp,
    `document.querySelector('[data-debug-now-waiting]')?.textContent.includes('main.tease:17')`,
  );
  await waitFor(
    cdp,
    `/ambience\\.wav[\\s\\S]*Playing/.test(document.querySelector('[data-debug-now-media]')?.textContent ?? '')`,
  );
  await waitFor(
    cdp,
    `document.querySelector('[data-debug-now-image] [data-status]')?.dataset.status === 'displayed'`,
  );
  const panel = await value(
    cdp,
    `({
      tabs: [...document.querySelectorAll('[data-debug-tab]')].map((each) => each.dataset.debugTab),
      exportButton: !!document.querySelector('[data-debug-export-open]'),
      image: [document.querySelector('[data-debug-now-image-path]')?.textContent.trim(), document.querySelector('[data-debug-now-image] [data-status]')?.dataset.status],
      calls: document.querySelector('[data-debug-now-calls-toggle]')?.textContent.trim().replace(/\\s+/g, ' '),
      timers: document.querySelector('[data-debug-now-timers-toggle]')?.textContent.trim().replace(/\\s+/g, ' '),
      chat: { explain: !!document.querySelector('[data-explain-values]'), back: !!document.querySelector('[data-back-to-here]') },
    })`,
  );
  await showTab(cdp, "variables");
  const variables = await readWhen(
    cdp,
    `({
      groups: [...document.querySelectorAll('[data-debug-variable-group]')].map((group) => [group.getAttribute('aria-label'), [...group.querySelectorAll('[data-debug-variable]')].map((row) => [...row.querySelectorAll('span, code')].map((each) => each.textContent.trim()).filter(Boolean))]),
      open: document.querySelector('[data-debug-background-toggle]')?.dataset.state,
      heading: document.querySelector('[data-debug-background-toggle]')?.textContent.trim(),
      traced: ['[data-debug-trace-status]', '#debug-variables-chat', '[data-debug-selected-message]'].filter((selector) => document.querySelector(selector)),
    })`,
    "(seen) => seen.groups.length === 2",
    "the Variables tab's two groups",
  );
  return { ...panel, variables };
}
const WAITING_ROOM = {
  tabs: ["now", "variables", "log", "storage"],
  exportButton: false,
  image: ["images/hall.svg", "displayed"],
  calls: "Call chain (1)",
  timers: "Timers (1)",
  chat: { explain: false, back: false },
  variables: {
    groups: [
      [
        "main.tease",
        [
          ["points", "7"],
          ["pulse", "<timer>"],
        ],
      ],
      ["pauseHere() in main.tease", [["marker", '"inside"']]],
    ],
    open: "open",
    heading: "Live variables",
    traced: [],
  },
};

/**
 * The inspection room over `debug-room`: Debug on from Settings in the normal room goes on in the debug room; its
 * panel, and on a narrow screen its tabs from the drawer; storage edits, a duration's fraction read and saved whole;
 * Skip event to the end; `room=debug`; then `debug-failure` stopped in the room and Open in Debug, at both widths. That
 * the page's composables post the host only what it admits is `player-generated-debug-room.test.ts`'s.
 */
export async function debugRoomScenario(cdp, origin, profile) {
  const picture = join(profile, "debug-room-picture.png");
  await writeFile(picture, solidPng(20, 10, [40, 90, 200]));
  const recorder = await recordPosts(cdp);
  try {
    await setViewport(cdp, 1440, 900);
    await navigate(cdp, `${origin}/player/?package=debug-room`);
    await start(cdp);
    await waitFor(
      cdp,
      `[...document.querySelectorAll('.transcript-entry')].some((row) => row.textContent.includes('inside'))`,
    );
    await openSettings(cdp);
    await assertHands(cdp, "the room under Settings", "label");
    await physicalClick(cdp, '[data-player-setting="debug-menu"]');
    await waitFor(
      cdp,
      `document.querySelector('[data-player-setting="debug-menu"]')?.getAttribute('aria-checked') === 'true'`,
    );
    await closeSettings(cdp);
    assertEqual(
      JSON.stringify(await waitingRoom(cdp)),
      JSON.stringify(WAITING_ROOM),
      "The waiting room",
    );
    // With Live variables closed, a publication meanwhile (+10 s) asks no Debug view, which would hold nothing.
    await physicalClick(cdp, "[data-debug-background-toggle]");
    await waitFor(
      cdp,
      `document.querySelector('[data-debug-background-toggle]')?.dataset.state === 'closed'`,
    );
    const closed = (await posts(cdp)).length;
    await physicalClick(cdp, '[data-development-time-action="advance-10s"]');
    await waitFor(
      cdp,
      `window.__debugRoomPosts.slice(${closed}).some(({ op }) => op === 'stepTime')`,
    );
    await waitFor(
      cdp,
      `document.querySelector('[data-development-time-action="advance-10s"]')?.disabled === false`,
    );
    assertEqual(
      JSON.stringify(
        (await posts(cdp))
          .slice(closed)
          .filter(({ op }) => op === "debugView")
          .map(({ args }) => args.request),
      ),
      "[]",
      "Live variables closed asks no Debug view",
    );
    await physicalClick(cdp, "[data-debug-background-toggle]");
    await setViewport(cdp, 390, 844);
    await openPanel(cdp);
    for (const tab of ["now", "variables", "log", "storage"]) await showTab(cdp, tab);
    await setViewport(cdp, 1440, 900);
    // A saved value edited in the room reaches the live session.
    await showTab(cdp, "storage");
    await waitFor(cdp, `!!document.querySelector('[data-debug-storage-edit]')`);
    await physicalClick(cdp, "[data-debug-storage-edit]");
    await waitFor(cdp, visible("[data-storage-editor-value]"));
    await typeInto(cdp, "[data-storage-editor-value]", "8");
    await physicalClick(cdp, "[data-storage-editor-save]");
    await waitFor(cdp, visible("[data-debug-storage-saved]"));
    assertEqual(
      await value(
        cdp,
        `document.querySelector('[data-debug-storage-saved]').textContent.trim().startsWith('Saved ')`,
      ),
      true,
      "Saved",
    );
    await waitFor(cdp, `!document.querySelector('[data-storage-editor]')`);
    await waitFor(
      cdp,
      `document.querySelector('[data-debug-storage-row] [data-storage-preview]')?.textContent.trim() === '8'`,
      8_000,
      "the saved 8",
    );
    // A duration's fraction the room kept from before durations were whole reads whole, and one typed as stored JSON
    // saves whole, rounded half away from zero (#4130).
    await evaluate(
      cdp,
      `return new Promise((resolve, reject) => {
        const request = indexedDB.open('teasescript-debug-rooms');
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const transaction = request.result.transaction('rooms', 'readwrite');
          transaction.objectStore('rooms').put({ scope: 'development-package:debug-room', values: JSON.stringify([{ key: 'saved', value: { kind: 'duration', milliseconds: 0.6 } }]) });
          transaction.onerror = () => reject(transaction.error);
          transaction.oncomplete = () => {
            request.result.close();
            resolve(null);
          };
        };
      })`,
    );
    const shown = `document.querySelector('[data-debug-storage-row] [data-storage-preview]')?.textContent.trim()`;
    await physicalClick(cdp, "[data-debug-storage-refresh]");
    assertEqual(
      await readWhen(cdp, shown, "(seen) => seen !== '8'", "the kept fraction"),
      "1 millisecond",
      "A kept fraction reads whole",
    );
    await physicalClick(cdp, "[data-debug-storage-edit]");
    await waitFor(cdp, visible("[data-storage-editor-value]"));
    await typeInto(cdp, "[data-storage-editor-value]", '{"kind":"duration","milliseconds":2.5}');
    await physicalClick(cdp, "[data-storage-editor-save]");
    assertEqual(
      JSON.stringify(
        await readWhen(
          cdp,
          `({ problem: document.querySelector('[data-storage-editor-problem]')?.textContent.trim() ?? null, shown: ${shown} })`,
          "(seen) => seen.problem !== null || seen.shown !== '1 millisecond'",
          "the typed fraction",
        ),
      ),
      JSON.stringify({ problem: null, shown: "3 milliseconds" }),
      "A typed fraction saves whole",
    );
    await showTab(cdp, "log");
    await waitFor(cdp, visible("[data-debug-log]"));
    // Skip event ends the wait, and the script with it, before the timer's deadline: the end dialog covers the room.
    await showTab(cdp, "now");
    await waitFor(cdp, `document.querySelector('${SKIP}')?.disabled === false`);
    await physicalClick(cdp, SKIP);
    await waitFor(cdp, visible("[data-session-end-dialog]"));
    assertEqual(
      await value(
        cdp,
        `[document.querySelector('[data-debug-now-next]')?.textContent.trim(), document.activeElement?.matches('[data-session-end-close]')].join(' ')`,
      ),
      "Ended true",
      "Now behind the end dialog",
    );
    const views = (await posts(cdp)).filter(({ op }) => op === "debugView");
    assertEqual(views.length > 0, true, "The room asked a Debug view");
    for (const { args } of views)
      // The bridge sends the view's request beside its session (`PlayerBridge.debugView`).
      assertEqual(
        JSON.stringify([
          args.request.messages,
          args.request.selected,
          args.request.image,
          !!args.request.variables,
        ]),
        "[null,null,false,true]",
        "A Debug view asks the live variables only",
      );
    await physicalClick(cdp, "[data-session-end-close]");

    // The debug room's address opens the room with the Debug menu on.
    await navigate(cdp, `${origin}/player/?package=debug-room&room=debug`);
    await waitFor(cdp, visible(START));
    await waitFor(cdp, `!!document.querySelector('${LAUNCHER}')`);

    for (const [width, height] of WIDTHS) {
      await setViewport(cdp, width, height);
      await fail(cdp, `${origin}/player/?package=debug-failure&room=debug`, "Ada", picture);
      assertEqual(
        JSON.stringify(await stopDialog(cdp)),
        JSON.stringify({ technical: true, actions: ["Close", "Open in Debug"] }),
        `The stop dialog in the room at ${width} px`,
      );
      const stopped = (await posts(cdp)).length;
      await physicalClick(cdp, "[data-session-error-debug]");
      await waitFor(cdp, `!document.querySelector('${STOP}')`);
      await waitFor(
        cdp,
        `document.querySelector('[data-debug-now-next]')?.textContent.includes('TSR036')`,
      );
      assertEqual(
        await value(
          cdp,
          `[document.activeElement?.matches('[data-debug-tab="now"]'), document.querySelector('[data-debug-tab="now"]')?.getAttribute('aria-selected')].join(' ')`,
        ),
        "true true",
        "Open in Debug shows the Now tab and focuses it",
      );
      const all = await posts(cdp);
      const handover = all.slice(stopped);
      const calls = (list) => [
        ...new Set(list.filter(({ op }) => op === "viewCalls").map(({ session }) => session)),
      ];
      assertEqual(
        calls(all.slice(0, stopped)).length > 0 && calls(handover).length > 0,
        true,
        "Both call views were asked",
      );
      assertEqual(
        JSON.stringify(
          calls(handover).filter((session) => !calls(all.slice(0, stopped)).includes(session)),
        ),
        "[]",
        "Open in Debug shows the failed session",
      );
      assertEqual(
        JSON.stringify(
          handover.filter(({ op }) => ["prepare", "start", "restoreKept"].includes(op)),
        ),
        "[]",
        "Open in Debug starts or restores nothing",
      );
      await showTab(cdp, "variables");
      await waitFor(cdp, `document.querySelectorAll('[data-debug-variable]').length === 3`);
      assertEqual(
        await value(
          cdp,
          `[...document.querySelectorAll('[data-debug-variable]')].map((row) => row.querySelector('span')?.textContent.trim()).join(' ')`,
        ),
        "name picture zero",
        "The failed session's live variables",
      );
    }
  } finally {
    await removeInitScript(cdp, recorder);
  }
}
