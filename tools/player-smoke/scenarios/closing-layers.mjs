import {
  addInitScript,
  assertEqual,
  clickLabelled,
  evaluate,
  key,
  navigate,
  physicalClick,
  pressEscape,
  removeInitScript,
  setViewport,
  touchTap,
  value,
  visible,
  waitFor,
  waitForKept,
} from "../driver.mjs";
import { loseEngines, recordEngine } from "../engine-loss.mjs";
import { assertHands } from "../pointer-shapes.mjs";

// Two timers keep the rail mounted while one leaves. The unreadable picture raises a notice.
export const CLOSING_LAYER_FILES = {
  "images/Red.svg": "invalid image",
  "main.tease": `---
title: "Closing layers"
---
let pulse = timer(duration: 1 h, async: true) {
    say "First", instant
}
let laterPulse = timer(duration: 2 h, async: true) {
    say "Second", instant
}
let first = askChoice ["Stop timer"]
pulse.stop()
showImage "images/Red.svg"
let done = askChoice ["Finish"]
say "The last message.", instant
exit
`,
};

const bell = "[data-notification-bell]";
const panel = "[data-player-notification-panel]";
const theme = "[data-theme-mode-control]";
const showTools = "[data-player-top-bar] [data-sidebar=trigger]";
const closing = "[data-slot=dialog-content][data-state=closed]";
// Hold exits across physical clicks.
const held = `${closing}, [data-slot=dialog-overlay][data-state=closed], [data-slot=sheet-content][data-state=closed], [data-slot=sheet-overlay][data-state=closed], [data-slot=dropdown-menu-content][data-state=closed]`;
const HOLD = `
  const style = document.createElement('style');
  style.textContent = '${held} { animation-play-state: paused !important }';
  document.head.append(style);
`;

// Sample shorter exits on the first DOM change, before a frame or a slow driver can miss them.
const WATCH = `
  const samples = window.__closingHits = {};
  const sample = (name, layer) => {
    if (!layer || name in samples) return;
    const box = layer.getBoundingClientRect();
    const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
    samples[name] = hit && !layer.contains(hit) && box.width > 0 && box.height > 0;
  };
  new MutationObserver(() => {
    sample('dock', document.querySelector('[data-slot=sidebar][data-state=collapsed] > .fixed'));
    sample('timer', document.querySelector('.stage-timer-leave-active'));
    sample('toast', document.querySelector('[data-sonner-toast][data-removed=true]'));
    sample('popover', document.querySelector('[data-player-notification-panel][data-state=closed]')?.parentElement);
  }).observe(document.body, {subtree: true, attributes: true, attributeFilter: ['class', 'data-state', 'data-removed']});
`;

// Whether the first frame that holds the last message holds no end dialog yet.
const LAST_FRAME = `
  window.__lastAlone = null;
  const look = () => {
    if (![...document.querySelectorAll('.transcript-entry')].some((row) => row.textContent.includes('The last message.')))
      return requestAnimationFrame(look);
    window.__lastAlone = !document.querySelector('[data-session-end-dialog]');
  };
  requestAnimationFrame(look);
`;

async function finishExit(cdp) {
  await evaluate(
    cdp,
    `document.querySelectorAll('${held}').forEach(el => el.getAnimations().forEach(a => a.finish()))`,
  );
  await waitFor(cdp, `!document.querySelector('${held}')`);
}

/** Presses `target` while `layer` leaves: once it has gone, the focus is, or comes, on `focused`. */
async function pressDuringExit(cdp, layer, target, { hideDock = false, focused = target } = {}) {
  await waitFor(cdp, visible(layer));
  await pressEscape(cdp);
  await waitFor(cdp, visible(`${layer}[data-state=closed]`));
  await physicalClick(cdp, target);
  if (target === bell) await waitFor(cdp, visible(`${panel}[data-state=open]`));
  // With the dock hidden, the menu and Settings return focus to Show sidebar themselves.
  if (hideDock) await key(cdp, "b", { modifiers: 2 });
  await finishExit(cdp);
  if (hideDock) await waitFor(cdp, visible(showTools));
  if (target === bell) {
    assertEqual(
      await value(cdp, visible(`${panel}[data-state=open]`)),
      true,
      `${layer} closed notifications`,
    );
    await pressEscape(cdp);
    await waitFor(cdp, `!document.querySelector('${panel}')`);
  } else {
    await waitFor(
      cdp,
      `document.activeElement.matches('${focused}')`,
      4_000,
      `${layer}, leaving, kept the focus from ${focused}`,
    );
  }
}

async function checkTools(cdp) {
  await physicalClick(cdp, "[data-settings-trigger]");
  await pressDuringExit(cdp, "[data-player-settings]", bell, { hideDock: true });
  await physicalClick(cdp, showTools);
  await physicalClick(cdp, '[data-tools-focus^="launcher:"]');
  await physicalClick(cdp, ".panel-settings-trigger");
  await waitFor(cdp, visible("[data-slot=dropdown-menu-content]"));
  await assertHands(cdp, "a tool panel's menu", "menuitem");
  await pressDuringExit(cdp, "[data-slot=dropdown-menu-content]", bell, { hideDock: true });
  await setViewport(cdp, 420, 900);
  await waitFor(cdp, visible('[data-player-horizontal="constrained"]'));
  await physicalClick(cdp, showTools);
  await pressDuringExit(cdp, "[data-slot=sheet-content]", bell);
  await setViewport(cdp, 1440, 900);
  await waitFor(cdp, visible('[data-player-horizontal="comfortable"]'));
  await physicalClick(cdp, showTools);
}

// Sample the dock on its own, then show it again. During the earlier closes the modal blocks the page underneath.
async function sampleShorterExits(cdp) {
  await evaluate(cdp, WATCH);
  await physicalClick(cdp, "[data-tools-surface] [data-sidebar=trigger]");
  await clickLabelled(cdp, "Stop timer");
  await waitFor(cdp, visible("[data-sonner-toast]"));
  await physicalClick(cdp, bell);
  await waitFor(cdp, visible(panel));
  await pressEscape(cdp);
  for (const name of ["dock", "timer", "toast", "popover"]) {
    await waitFor(cdp, `'${name}' in window.__closingHits`);
    assertEqual(
      await value(cdp, `window.__closingHits.${name}`),
      true,
      `Closing ${name} took the press`,
    );
  }
  await waitFor(cdp, `!document.querySelector('${panel}')`);
  await physicalClick(cdp, showTools);
}

// The two presses #6478 reported, made with `press`: at Start while Settings closes, then at the bell while the end
// dialog closes. `play` answers the questions before Finish.
async function reportedPresses(cdp, input, press, play) {
  const stored = "localStorage.getItem('player-ab-tests-menu')";
  const before = await value(cdp, stored);
  await physicalClick(cdp, "[data-settings-trigger]");
  await waitFor(cdp, visible("[data-player-settings]"));
  await pressEscape(cdp);
  await waitFor(cdp, visible(closing));
  await press(cdp, "[data-session-start]");
  assertEqual(await value(cdp, stored), before, `Start by ${input} changed the A/B tests switch`);
  await waitFor(cdp, visible(".timer-display"));
  await finishExit(cdp);
  await play();
  await evaluate(cdp, LAST_FRAME);
  await clickLabelled(cdp, "Finish");
  await waitFor(cdp, visible("[data-session-end-close]"));
  assertEqual(
    await value(cdp, "window.__lastAlone"),
    true,
    "The last message has a frame before the end dialog's",
  );
  // Keep the new Start waiting behind a transaction until the bell has had the press.
  await evaluate(
    cdp,
    `window.__releaseStart = false;
    return new Promise((resolve, reject) => {
      const request = indexedDB.open('teasescript-kept-sessions');
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const db = request.result;
        const tx = db.transaction('sessions', 'readwrite');
        const store = tx.objectStore('sessions');
        const hold = () => {
          if (!window.__releaseStart) store.get('hold').onsuccess = hold;
        };
        hold();
        db.close();
        resolve();
      };
    })`,
  );
  await physicalClick(cdp, "[data-session-end-close]");
  await waitFor(cdp, visible(closing));
  await press(cdp, bell);
  const open = visible(`${panel}[data-state=open]`);
  await waitFor(cdp, open);
  await evaluate(cdp, "window.__releaseStart = true");
  await waitFor(cdp, visible("[data-session-start]"));
  assertEqual(
    await value(cdp, open),
    true,
    `Returning to Start closed notifications opened by ${input}`,
  );
  await finishExit(cdp);
  await pressEscape(cdp);
  await waitFor(cdp, `!document.querySelector('${panel}')`);
}

export async function closingLayersScenario(cdp, origin) {
  await setViewport(cdp, 1440, 900);
  await navigate(cdp, `${origin}/player/?package=rewind-stage`);
  await waitFor(cdp, visible("[data-session-start]"));
  await evaluate(cdp, HOLD);
  await checkTools(cdp);
  await reportedPresses(cdp, "the mouse", physicalClick, () => sampleShorterExits(cdp));
  await reportedPresses(cdp, "touch", touchTap, () => clickLabelled(cdp, "Stop timer"));
}

// The kept question can restart automatically after a loss. A second loss offers recovery.
export async function closingRecovery(cdp, origin) {
  const tracker = await addInitScript(
    cdp,
    `{const Base = Worker; window.Worker = class extends Base {
      constructor(...args) { super(...args); ${recordEngine("args[0]")} }
    }}`,
  );
  try {
    await navigate(cdp, `${origin}/player/?package=kept-session`);
  } finally {
    await removeInitScript(cdp, tracker);
  }
  await waitFor(cdp, visible("[data-session-start]"));
  await evaluate(cdp, HOLD);
  await physicalClick(cdp, "[data-session-start]");
  await waitForKept(cdp, "One point");
  await loseEngines(cdp);
  await waitFor(cdp, visible("[data-notice-level]"));
  await physicalClick(cdp, bell);
  await physicalClick(cdp, "[data-notice-action]");
  // The mouse leaves typing in the composer while a question waits (ANSWER-AND-USE-DIALOGS.md, "Input growth, focus,
  // and keyboard behavior").
  await pressDuringExit(cdp, "[data-restart-details]", theme, { focused: "[data-composer-input]" });
  await waitForKept(cdp, "One point");
  await loseEngines(cdp, "again");
  // With no question left the start page's Continue takes the focus the mouse left on nothing.
  const recover = "[data-session-start][data-connection-recover]";
  await pressDuringExit(cdp, "[data-session-error-dialog]", theme, { focused: recover });
  await waitFor(cdp, visible(recover));
  assertEqual(
    await value(cdp, `document.activeElement.matches('${recover}')`),
    true,
    "Recovery moved focus",
  );
}
