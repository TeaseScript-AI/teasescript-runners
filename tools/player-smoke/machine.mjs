// The machines the browser smoke plays on: a desktop with a mouse unless a scenario asks for another, and the screen
// densities at which the placing scenarios play again (#8149). A browser takes both only as it starts: under DevTools'
// emulated density scroll places stay whole page pixels, and its touch emulation knows no pointer but a finger.
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findChromium } from "../find-chromium.mjs";
import {
  connectCdp,
  reservePort,
  terminateBrowser,
  waitForBrowser,
  waitForBrowserClose,
  watchBrowser,
} from "./driver.mjs";
import { recordingStops, withCleanup } from "./stop-record.mjs";

// Blink's pointer and hover types (bit sets: pointer none 1, coarse 2, fine 4; hover none 1, hover 2), which the media
// queries read. A headless browser started without them has no pointer at all.
export const POINTERS = {
  mouse: "primaryHoverType=2,availableHoverTypes=2,primaryPointerType=4,availablePointerTypes=4",
  touch: "primaryHoverType=1,availableHoverTypes=1,primaryPointerType=2,availablePointerTypes=2",
  // Firefox for Android on a Pixel 4a: a touch-only phone whose fingerprint reader counts as hovering (#6793).
  touchWithHover:
    "primaryHoverType=1,availableHoverTypes=3,primaryPointerType=2,availablePointerTypes=2",
};

/** Chromium's arguments for a machine: `pointers`, one of `POINTERS`, and `density` screen pixels per page pixel. */
export const machineArguments = ({ pointers = POINTERS.mouse, density = 1 } = {}) => [
  `--blink-settings=${pointers}`,
  `--force-device-scale-factor=${density}`,
];

/** The screen densities of a browser zoomed to 80, 125, 150 and 175 %, and of a desktop scaled so. */
const DENSITIES = [0.8, 1.25, 1.5, 1.75];

/**
 * The scenarios that place the conversation or a dialog, which also play at each of `DENSITIES`. `transcriptMoves` is
 * not among them: its fixture counts in whole page pixels, and it takes longer at each density than these together.
 */
const PLACING = [
  "conversation",
  "smartFollow",
  "conversationWheel",
  "messageUpdates",
  "entrances",
  "keyboard",
  "pacingSkipScroll",
  "dialogActions",
  "dialogsAtLargeText",
  "formLayout",
  "lock",
];

/**
 * Each placing scenario at each density, by the name it plays under: the scenario's, "At" and the density in percent.
 * `followAtHeights` plays at 0.8 alone, where the browser's rounding of the end showed at the most heights (#8120).
 */
export const AT_DENSITY = new Map(
  [...PLACING.map((scenario) => [scenario, DENSITIES]), ["followAtHeights", [0.8]]].flatMap(
    ([scenario, densities]) =>
      densities.map((density) => [
        `${scenario}At${Math.round(density * 100)}`,
        { scenario, density },
      ]),
  ),
);

/**
 * A browser of its own on `machine` (`machineArguments`); `run` gets its DevTools connection, and its page is recorded
 * as `label` where `run` throws.
 */
export async function withMachine(machine, run, label = "own-browser") {
  const chromium = await findChromium();
  if (chromium === null) throw new Error("No Chromium executable");
  const port = await reservePort();
  const profile = await mkdtemp(join(tmpdir(), "teasescript-machine-"));
  const browser = spawn(
    chromium,
    [
      "--headless=new",
      "--no-sandbox",
      "--disable-gpu",
      "--disable-dev-shm-usage",
      ...machineArguments(machine),
      `--remote-debugging-port=${port}`,
      "--remote-allow-origins=*",
      `--user-data-dir=${profile}`,
      "about:blank",
    ],
    { stdio: ["ignore", "ignore", "pipe"] },
  );
  const watched = watchBrowser(browser);
  const closed = waitForBrowserClose(browser);
  await withCleanup(
    async () => {
      const { webSocketDebuggerUrl } = await waitForBrowser(port, browser, watched);
      const cdp = await connectCdp(webSocketDebuggerUrl);
      try {
        await cdp.call("Page.enable");
        await cdp.call("Runtime.enable");
        await recordingStops(cdp, label, () => run(cdp));
      } finally {
        cdp.close();
      }
    },
    async () => {
      try {
        await terminateBrowser(browser, closed);
      } finally {
        await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
      }
    },
  );
}
