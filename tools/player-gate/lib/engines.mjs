// The browsers the gate kit drives: Chromium, Firefox and WebKit through Playwright, and the Pixel 4a's Chrome over
// CDP (docs/testing/VERIFY-PLAYROOM-AND-BRIDGE.md, the gate kit's section). Playwright is not a dependency of the
// repository: it is loaded from the package.json that PLAYWRIGHT_PACKAGE names (on the desktop worker
// ~/opt/browser-bench/package.json, on the LXC ~/opt/phone-bench/package.json). Without it the kit cannot run, which is
// exit 2, never a skip.
import { execFileSync } from "node:child_process";
import { closePages } from "../../player-smoke/phone-tabs.mjs";
import { clearOriginsThrough } from "./cdp.mjs";
import { createRequire } from "node:module";

export const ENGINES = ["chromium", "firefox", "webkit", "pixel"];

/** The kit cannot run here: no measurement and no failure of one. `drive.mjs` releases what it set up, then exits 2. */
export class CannotRun extends Error {}

/** Throws `CannotRun` with `message`. */
export function cannotRun(message) {
  throw new CannotRun(message);
}

function playwright() {
  const manifest = process.env.PLAYWRIGHT_PACKAGE;
  if (!manifest) cannotRun("PLAYWRIGHT_PACKAGE names no package.json with Playwright");
  try {
    return createRequire(manifest)("playwright");
  } catch (error) {
    return cannotRun(`Playwright does not load from ${manifest}: ${error.message}`);
  }
}

/** The adb serial of the connected phone: PIXEL_SERIAL, as `~/opt/phone-bench/connect.sh` prints it. */
function phoneSerial() {
  const serial = process.env.PIXEL_SERIAL;
  if (!serial) cannotRun("PIXEL_SERIAL is not set; run under the phone lock after connect.sh");
  return serial;
}

/** Runs `adb -s <serial> <args>` and returns its output. */
export function adb(serial, ...args) {
  return execFileSync("adb", ["-s", serial, ...args], { encoding: "utf8" });
}

/**
 * Removes the phone's `adb reverse` of `port` once Chrome lists no tab on it (`phone-tabs.mjs` says why); throws, the
 * reverse left, where one stays or Chrome gives no list.
 */
export async function removeReverse(serial, port) {
  await closePages(({ url }) => URL.parse(url)?.port === String(port));
  adb(serial, "reverse", "--remove", `tcp:${port}`);
}

/** The phone's battery level, temperature and power source, which each of its samples records. */
export function phoneBattery(serial) {
  const text = adb(serial, "shell", "dumpsys", "battery");
  const field = (name) => new RegExp(`^\\s*${name}: (.+)$`, "mu").exec(text)?.[1]?.trim() ?? null;
  const temperature = Number(field("temperature"));
  return {
    level: Number(field("level")),
    temperatureC: Number.isFinite(temperature) ? temperature / 10 : null,
    acPowered: field("AC powered") === "true",
  };
}

/** The desktop viewport every desktop sample uses, the browser smoke's; the Pixel uses the phone's own. */
const DESKTOP = { width: 1440, height: 900 };
/** A phone's page on the desktop: its size, touch, and where the engine has it (not Firefox) its mobile viewport. */
const phonePage = (engine) => ({
  viewport: { width: 412, height: 780 },
  hasTouch: true,
  ...(engine === "firefox" ? {} : { isMobile: true }),
});

/**
 * Opens `engine`; `page()` gives a fresh page: on the desktop in a fresh context (headless, or on `env`'s X display), on
 * the Pixel in Chrome's own profile, whose site data `clearOrigins` removes and which stays running after `close()`. The
 * Pixel refuses `origins` the camera, whose permission sheet would hold a Start, until then or the connection's end.
 */
export async function openEngine(engine, { origins = [], env } = {}) {
  if (!ENGINES.includes(engine)) cannotRun(`unknown engine '${engine}' (${ENGINES.join(", ")})`);
  const { chromium, firefox, webkit } = playwright();
  if (engine === "pixel") {
    const serial = phoneSerial();
    const browser = await chromium.connectOverCDP("http://127.0.0.1:9222", { noDefaults: true });
    const context = browser.contexts()[0];
    if (!context) cannotRun("the phone's Chrome has no browser context over CDP");
    const permissions = await browser.newBrowserCDPSession();
    for (const origin of origins)
      await permissions.send("Browser.setPermission", {
        permission: { name: "camera" },
        setting: "denied",
        origin,
      });
    const opened = new Set();
    return {
      engine,
      serial,
      version: browser.version(),
      cdp: true,
      async page() {
        const page = await context.newPage();
        opened.add(page);
        page.once("close", () => opened.delete(page));
        // The page must be the one shown, or it reports `hidden` and the phone throttles its timers and frames: Chrome
        // to the front, then this tab within it.
        adb(
          serial,
          "shell",
          "am",
          "start",
          "-n",
          "com.android.chrome/com.google.android.apps.chrome.Main",
        );
        await page.bringToFront();
        return { page, context, close: () => page.close().catch(() => {}) };
      },
      /** Clears every kind of site data of each of `origins` and the HTTP cache, through a page of its own. */
      async clearOrigins(origins) {
        const page = await context.newPage();
        try {
          await clearOriginsThrough(await context.newCDPSession(page), origins);
        } finally {
          await page.close().catch(() => {});
        }
      },
      async close() {
        for (const page of opened) await page.close().catch(() => {});
        if (origins.length > 0) await permissions.send("Browser.resetPermissions").catch(() => {});
        await browser.close().catch(() => {});
      },
    };
  }
  const browser = await { chromium, firefox, webkit }[engine].launch(
    env === undefined ? { headless: true } : { headless: false, env },
  );
  return {
    engine,
    serial: null,
    version: browser.version(),
    cdp: engine === "chromium",
    connected: () => browser.isConnected(),
    async page({ touch = false, phone = false } = {}) {
      const context = await browser.newContext(
        phone ? phonePage(engine) : { viewport: DESKTOP, hasTouch: touch },
      );
      const page = await context.newPage();
      return { page, context, close: () => context.close().catch(() => {}) };
    },
    close: () => browser.close().catch(() => {}),
  };
}

/** A CDP session on `page`, or `null` where the engine has none (Firefox, WebKit). */
export async function cdpSession(opened, page) {
  return opened.cdp ? page.context().newCDPSession(page) : null;
}
