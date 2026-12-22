// Requires Playwright CLI and a Playroom development preview of this checkout.
// pnpm run test:player:preview [-- http://localhost:5173/player/]
// Without a URL, it starts the preview itself (`tools/player-preview-server.mjs`): on 127.0.0.1, on a port Vite
// chooses, with a dependency cache in a temporary folder of its own, removed in the run's cleanup. The preview's standard input is a pipe this process holds,
// and the preview exits when that input ends, so it ends with this run however the run ends.
// Before any check, the preview must answer `<url>__checkout` (`player/vue/vite.config.ts`) with this checkout's real
// path, as `text/plain`; a preview of another checkout, or one that does not say which checkout it serves, is refused.
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  closeSync,
  mkdtempSync,
  openSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { artifactsFolder, settleArtifacts } from "./failure-artifacts.mjs";
import { shownWithin } from "./player-smoke/shown-within.mjs";

const checkout = realpathSync(fileURLToPath(new URL("..", import.meta.url)));
// Playwright CLI keeps its sessions by name for the whole user, across checkouts and jobs, so a name from the process id
// alone could meet a session another run left behind under a reused id; this run's session is its own.
const session = `player-preview-${process.pid}-${randomBytes(6).toString("hex")}`;
/**
 * The run's artifacts (`tools/failure-artifacts.mjs`), kept only when it fails: the browser's configuration and the
 * Playwright CLI's output, a failing group's screenshot and trace, and a started preview's log.
 */
let artifacts = "";
/** A started preview's dependency cache, in a temporary folder of its own: removed in the run's cleanup, never kept. */
let cache;

/** Refuses a URL whose preview does not answer `__checkout` with this checkout's real path. */
async function checkIdentity(url) {
  const endpoint = new URL("__checkout", url.endsWith("/") ? url : `${url}/`);
  const answer = await fetch(endpoint).catch((error) => error);
  // An older preview answers the path with its page, as it does any path it does not know.
  const served =
    answer instanceof Response &&
    answer.ok &&
    answer.headers.get("content-type")?.startsWith("text/plain")
      ? await answer.text()
      : null;
  if (served !== checkout)
    throw new Error(
      `${url} is no development preview of this checkout (${checkout}): ${
        served !== null
          ? `it serves ${served}`
          : answer instanceof Response
            ? `${endpoint} answered ${answer.status} ${answer.headers.get("content-type") ?? "without a type"}, not a checkout`
            : `${endpoint} failed: ${answer.message}`
      }. Pass the URL of this checkout's preview (\`pnpm run dev:player\`), or none to have one started.`,
    );
}

/** The last lines of a started preview's log. */
const logTail = (preview) => readFileSync(preview.log, "utf8").split("\n").slice(-20).join("\n");

/**
 * Starts this checkout's preview. Its end is recorded from the moment it is spawned, as `ended` (a promise) and
 * `status`, so that an end that comes while this process is blocked in a browser command is still known afterwards.
 */
function startPreview() {
  const log = join(artifacts, "preview.log");
  // A file, not a pipe: a pipe this process does not read while a browser command blocks it would stall the server.
  const output = openSync(log, "w");
  const child = spawn(
    process.execPath,
    [fileURLToPath(new URL("player-preview-server.mjs", import.meta.url)), cache],
    { cwd: checkout, stdio: ["pipe", output, output] },
  );
  closeSync(output);
  // Ending the input of a preview that has already ended fails; that end is reported from `ended`.
  child.stdin?.on("error", () => {});
  const preview = { child, log, status: undefined };
  preview.ended = new Promise((resolve) => {
    child.once("error", (error) => resolve(`could not start (${error.message})`));
    child.once("exit", (code, signal) =>
      resolve(signal === null ? `exited with ${code}` : `ended by ${signal}`),
    );
  }).then((status) => (preview.status = status));
  return preview;
}

/** The URL a started preview reports once it listens; fails if it ends first or is not ready within two minutes. */
async function readyPreview(preview) {
  const deadline = Date.now() + 120_000;
  for (;;) {
    const url = /^READY (\S+)\n/mu.exec(readFileSync(preview.log, "utf8"))?.[1];
    if (url !== undefined) return url;
    if (preview.status !== undefined)
      throw new Error(`The preview ${preview.status} before it was ready:\n${logTail(preview)}`);
    if (Date.now() > deadline)
      throw new Error(`The preview was not ready within two minutes:\n${logTail(preview)}`);
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

function cli(...args) {
  const result = spawnSync("playwright-cli", [`-s=${session}`, ...args], {
    cwd: artifacts,
    encoding: "utf8",
  });
  if (result.error) throw result.error;
  if (result.status !== 0 || result.stdout.includes("### Error")) {
    throw new Error(result.stderr + result.stdout);
  }
  return result.stdout;
}

// The tools menu opens tools into the sidebar, which keeps them while it is hidden and shown again; on a narrow screen
// the sidebar is a drawer that Escape closes.
async function toolsMenuChecks(page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.reload();
  const launcher = (name) => page.locator("[data-launcher] button").filter({ hasText: name });
  const opened = ["Layout Debug", "Visual Lab"];
  const shows = (names) =>
    page.waitForFunction(
      (names) =>
        JSON.stringify(
          [...document.querySelectorAll(".tool-panel-content > [data-tool]")]
            .map((element) => element.getAttribute("data-tool"))
            .sort(),
        ) === JSON.stringify(names),
      names,
    );
  await launcher("Visual Lab").click();
  await page.locator('[data-tool="Visual Lab"] [data-panel-pin]').click();
  await launcher("Layout Debug").click();
  await shows(opened);
  await page.getByRole("button", { name: "Hide sidebar", exact: true }).click();
  await page.getByRole("button", { name: "Show sidebar", exact: true }).click();
  await shows(opened);
  await page.getByRole("button", { name: "Hide sidebar", exact: true }).click();
  await page.setViewportSize({ width: 390, height: 700 });
  await page.getByRole("button", { name: "Show sidebar", exact: true }).click();
  await shows(opened);
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Show sidebar", exact: true }).waitFor();
  await page.setViewportSize({ width: 1440, height: 900 });
  return "PASS the tools menu opens tools that the sidebar keeps, also in the narrow drawer that Escape closes";
}

// Fullscreen goes on and off from the keyboard with focus kept on its control; a refused change is reported, and a
// browser without fullscreen offers the control disabled.
async function fullscreenChecks(page) {
  const check = (value, message) => {
    if (!value) throw new Error(message);
  };
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.reload();
  const fullscreen = page.locator("[data-fullscreen-control]");
  await fullscreen.focus();
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => document.fullscreenElement === document.documentElement);
  await page.getByRole("button", { name: "Exit fullscreen", exact: true }).waitFor();
  check(
    await fullscreen.evaluate((element) => document.activeElement === element),
    "Entering fullscreen from the keyboard must keep control focus",
  );
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => !document.fullscreenElement);
  await page.getByRole("button", { name: "Enter fullscreen", exact: true }).waitFor();
  check(
    await fullscreen.evaluate((element) => document.activeElement === element),
    "Leaving fullscreen from the keyboard must keep control focus",
  );
  await page.evaluate(() => {
    document.documentElement.requestFullscreen = () => Promise.reject(new Error("test rejection"));
  });
  await fullscreen.click();
  await page.getByRole("alert").filter({ hasText: "Fullscreen could not be changed" }).waitFor();
  const unsupported = await page.context().newPage();
  await unsupported.addInitScript(() =>
    Object.defineProperty(document, "fullscreenEnabled", { get: () => false }),
  );
  await unsupported.goto(page.url());
  await unsupported.locator("[data-fullscreen-control]").waitFor();
  check(
    await unsupported.locator("[data-fullscreen-control]").isDisabled(),
    "Unsupported fullscreen must remain disabled",
  );
  await unsupported.close();
  return "PASS fullscreen goes on and off, reports a refused change, and is disabled where unsupported";
}

async function playerSettingsChecks(page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.reload();
  const openSettings = async () => {
    await page.locator("[data-settings-trigger]").click();
    await page.getByRole("dialog", { name: "Playroom Settings" }).waitFor();
  };
  const closeSettings = async () => {
    await page.keyboard.press("Escape");
    await page.getByRole("dialog", { name: "Playroom Settings" }).waitFor({ state: "hidden" });
  };
  const secondaryText = () =>
    page.evaluate(() => document.documentElement.style.getPropertyValue("--theme-text-secondary"));
  // Owner decision: contrast is a user setting in every build.
  await openSettings();
  const contrast = page.locator('[data-player-setting="contrast"]');
  // A fresh browser profile shows the defaults; invalid stored values must fall back to them.
  const current = async () => ({ contrast: await contrast.inputValue() });
  const defaults = await current();
  const standard = await secondaryText();
  await contrast.selectOption("high");
  await page.waitForFunction(
    (before) =>
      document.documentElement.style.getPropertyValue("--theme-text-secondary") !== before,
    standard,
  );
  // The A/B tests switch removes the A/B tests panel from the tools menu and adds it back (owner decision 2026-10-14).
  const abTests = page.locator('[data-tools-focus="launcher:A/B tests"]');
  await abTests.waitFor({ state: "attached" });
  await page.locator('[data-player-setting="ab-tests-menu"]').click();
  await abTests.waitFor({ state: "detached" });
  await page.locator('[data-player-setting="ab-tests-menu"]').click();
  await abTests.waitFor({ state: "attached" });
  // The preview opts out of Debug: Settings offers neither the Debug menu nor its export.
  if (
    (await page
      .locator('[data-player-setting="debug-menu"], [data-player-setting="debug-export"]')
      .count()) > 0
  )
    throw new Error("The preview's Settings offer Debug");
  await closeSettings();
  await page.getByRole("button", { name: "Switch to dark theme", exact: true }).click();
  await openSettings();
  if ((await contrast.inputValue()) !== "high") throw new Error("Switching theme reset contrast");
  await closeSettings();
  await page.getByRole("button", { name: "Switch to light theme", exact: true }).click();

  // Settings are browser-local presentation preferences that survive a reload.
  await page.reload();
  await openSettings();
  if ((await contrast.inputValue()) !== "high")
    throw new Error("Playroom Settings were not restored after reload");
  await closeSettings();
  // Stored text is external input: unknown values fall back to the defaults.
  await page.evaluate(() => {
    localStorage.setItem("player-contrast", "bogus");
  });
  await page.reload();
  await openSettings();
  if (JSON.stringify(await current()) !== JSON.stringify(defaults))
    throw new Error("Invalid stored Playroom Settings did not fall back to the defaults");
  await closeSettings();
  // Another tab's write arrives as a storage event; it must apply and stay validated.
  const otherTab = (key, value) =>
    page.evaluate(
      ([key, value]) => {
        localStorage.setItem(key, value);
        window.dispatchEvent(
          new StorageEvent("storage", { key, newValue: value, storageArea: localStorage }),
        );
      },
      [key, value],
    );
  const beforeTab = await secondaryText();
  await otherTab("player-contrast", "high");
  await page.waitForFunction(
    (before) =>
      document.documentElement.style.getPropertyValue("--theme-text-secondary") !== before,
    beforeTab,
  );
  await openSettings();
  if (JSON.stringify(await current()) !== JSON.stringify({ ...defaults, contrast: "high" }))
    throw new Error("Storage events did not apply validated Playroom Settings");
  await closeSettings();

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.evaluate(() => {
    localStorage.removeItem("player-contrast");
    localStorage.removeItem("player-ab-tests-menu");
  });
  return "PASS Playroom Settings open and close, apply, persist, validate stored and cross-tab values, and offer no Debug";
}

async function mediaPlaybackChecks(page) {
  const check = (value, message) => {
    if (!value) throw new Error(message);
  };
  // Observe the Playroom's audio elements. As in a browser that grants no audio, every play() is refused until a click on
  // "Enable audio", the user's activation, and admitted from then on. This check does not say which play() the click
  // caused: that the notice's action retries each refused element, with the source it was refused with, before it
  // returns is `tests/player/player-session-images.test.ts`'s and `tests/player/player-media-device.test.ts`'s to prove.
  await page.addInitScript(() => {
    window.__played = [];
    const play = HTMLMediaElement.prototype.play;
    let activated = false;
    window.addEventListener(
      "click",
      (event) => {
        if (
          event.target instanceof Element &&
          event.target.closest("button")?.textContent.trim() === "Enable audio"
        )
          activated = true;
      },
      true,
    );
    HTMLMediaElement.prototype.play = function () {
      if (!activated) return Promise.reject(new DOMException("Refused", "NotAllowedError"));
      window.__played.push(this);
      return play.call(this);
    };
  });
  page.keepActivation = true;
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.reload();
  // Nothing runs before explicit Start: no transcript, no Stage image, no audio.
  const start = page.getByRole("button", { name: "Start", exact: true });
  await start.waitFor();
  check((await page.locator(".transcript-entry").count()) === 0, "The script ran before Start");
  check((await page.locator(".stage-media").count()) === 0, "The Stage showed media before Start");
  await start.click();
  // The authored Stage image comes from the runtime and the host's asset resolution.
  await page.locator(".stage-media").waitFor();
  const firstImage = await page.locator(".stage-media").getAttribute("src");
  // Refused audio offers a deliberate retry. That the runtime records no progress meanwhile is
  // `tests/player/player-media-device.test.ts`'s to prove; here no play() is admitted before Enable audio.
  const retry = page.getByRole("button", { name: "Enable audio", exact: true });
  await retry.waitFor();
  check(
    await page.evaluate(() => window.__played.length === 0),
    "A play() was admitted before Enable audio",
  );
  // The toast may expire, so the panel keeps the retry; it is the only way to continue, so it has no dismissal.
  await page.locator("[data-notification-bell]").click();
  const panelNotice = page.locator(
    '[data-player-notification-panel] [data-player-notice="audio-blocked"]',
  );
  check(
    (await panelNotice.locator("[data-notice-dismiss]").count()) === 0,
    "The blocked-audio notice must not be dismissible",
  );
  await panelNotice.getByRole("button", { name: "Enable audio", exact: true }).click();
  // After it, a story element plays: audibly, with measured progress, and the Playroom then releases it.
  await page
    .waitForFunction(() => {
      window.__story ??= window.__played.find((element) => element.currentTime > 0.2);
      return window.__story !== undefined;
    })
    .catch((error) => {
      throw new Error("No admitted story audio exceeded 0.2 s after Enable audio.", {
        cause: error,
      });
    });
  await retry.waitFor({ state: "hidden" });
  check(
    await page.evaluate(() => !window.__story.muted && window.__story.volume > 0),
    "Audio must play audibly, not muted",
  );
  // The runtime settles playback from measured progress and the Playroom releases the element.
  await page.waitForFunction(() => !window.__story.getAttribute("src"), null, { timeout: 5000 });
  // A later showImage replaces the Stage image with another source, loaded and shown within the Stage (`shownWithin`):
  // a cleared, failed, hidden or zero-area image is no replacement. Cover and opacity are not judged.
  await page.getByRole("button", { name: "Stay by the water", exact: true }).click();
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await page.evaluate(`window.__shownWithin = ${String(shownWithin)}`);
  await page
    .waitForFunction((previous) => {
      const image = document.querySelector(".stage-media");
      const source = image?.getAttribute("src");
      return (
        !!source &&
        source !== previous &&
        image.complete &&
        image.naturalWidth > 0 &&
        window.__shownWithin(image, image.closest(".player-stage"))
      );
    }, firstImage)
    .catch((error) => {
      throw new Error(
        `The later showImage did not replace the Stage image with another, loaded and shown within the Stage (rendered, not visibility-hidden, a positive area inside it; cover and opacity not judged): ${error.message}`,
      );
    });
  page.keepActivation = false;
  return "PASS Start gating, runtime Stage image, no audio before Enable audio, then audible measured playback, a replaced Stage image";
}

async function transcriptNativeWheelChecks(page) {
  const check = (condition, message) => {
    if (!condition) throw new Error(message);
  };
  await page.setViewportSize({ width: 1800, height: 1000 });
  await page.reload();
  const viewport = page.locator(".transcript-scroll");
  const track = page.locator('.transcript [data-slot="scroll-area-scrollbar"]');
  // While the start page shows, the transcript is laid out but hidden from hit tests.
  await viewport.waitFor();
  await page.waitForFunction(() => document.querySelector(".transcript-scroll")?.scrollTop > 0);
  // The reported browser emits a nested MouseEvent-shaped wheel with no deltas.
  // Replay that packet alongside genuine browser input, including over the thumb.
  await page.evaluate(() => {
    window.addEventListener(
      "wheel",
      (event) => {
        if (event.isTrusted)
          event.target.dispatchEvent(new MouseEvent("wheel", { bubbles: true, cancelable: true }));
      },
      true,
    );
  });
  const malformed = await track.evaluate((el) => {
    const viewport = document.querySelector(".transcript-scroll");
    viewport.scrollTop = 100;
    const before = viewport.scrollTop;
    el.dispatchEvent(new MouseEvent("wheel", { bubbles: true, cancelable: true }));
    return { before, after: viewport.scrollTop };
  });
  check(malformed.before === malformed.after, "Malformed scrollbar wheel resets the viewport");

  for (const zone of ["text", "track", "left-margin", "right-margin"]) {
    const point = await page.evaluate((zone) => {
      const viewport = document.querySelector(".transcript-scroll");
      const track = document.querySelector('.transcript [data-slot="scroll-area-scrollbar"]');
      const rect = (zone === "track" ? track : viewport).getBoundingClientRect();
      const x =
        rect.x +
        (zone === "track"
          ? 4
          : zone === "left-margin"
            ? 20
            : zone === "right-margin"
              ? rect.width - 20
              : rect.width / 2);
      const y = rect.y + 50;
      return { x, y, nativeOwner: viewport.contains(document.elementFromPoint(x, y)) };
    }, zone);
    check(point.nativeOwner, `${zone} is outside the native transcript scroll owner`);
    await page.mouse.move(point.x, point.y);
    await viewport.evaluate((el) => {
      el.scrollTop = 0;
    });
    await page.waitForTimeout(100);
    for (let packet = 0; packet < 16; packet++) await page.mouse.wheel(0, 6);
    await page.waitForFunction(
      () => Math.abs(document.querySelector(".transcript-scroll").scrollTop - 96) <= 2,
    );
    await page.mouse.wheel(0, -1000);
    await page.waitForFunction(() => document.querySelector(".transcript-scroll").scrollTop === 0);
    await page.mouse.wheel(0, 1000);
    await page.waitForFunction(() => {
      const el = document.querySelector(".transcript-scroll");
      return Math.abs(el.scrollHeight - el.clientHeight - el.scrollTop) <= 2;
    });
  }
  // Keeping the thumb inside the native owner must preserve the existing drag.
  const thumb = await page.locator('.transcript [data-slot="scroll-area-thumb"]').boundingBox();
  const bounds = await track.boundingBox();
  await page.mouse.move(thumb.x + thumb.width / 2, thumb.y + thumb.height / 2);
  await page.mouse.down();
  await page.mouse.move(bounds.x + 4, bounds.y, { steps: 6 });
  await page.mouse.up();
  await page.waitForFunction(() => document.querySelector(".transcript-scroll").scrollTop === 0);
  await page.getByRole("button", { name: "Return to latest", exact: true }).click();
  await page.waitForFunction(() => {
    const el = document.querySelector(".transcript-scroll");
    return Math.abs(el.scrollHeight - el.clientHeight - el.scrollTop) <= 2;
  });
  return "PASS native transcript wheel ownership across text, margins and thumb, malformed input, burst and drag";
}

// A refused answer shows the composer's notice, which floats directly above the field and does not cover it; it may
// cover the question's buttons. In the states measured it is painted whole, with nothing of the session's own content
// over it: it lies in the viewport, no ancestor clips it, and every third of every line of its text looks different
// with the notice shown than with it hidden. (A focused control's tooltip may lie over it, by the layer order at its
// z-index in `Composer.vue`; none is open here.) The buttons, the field and the last messages stay where they are while
// it shows and once it went. A press or touch dismisses it. 390x420 stands for a phone with its keyboard open.
async function composerNoticeChecks(page) {
  const baseUrl = page.url().split("?")[0];
  // Read once the entrances and glides have ended.
  const layout = () =>
    page.evaluate(async () => {
      const finite = document
        .getAnimations()
        .filter((animation) => animation.effect?.getComputedTiming().endTime !== Infinity);
      await Promise.all(finite.map((animation) => animation.finished.catch(() => {})));
      return JSON.stringify(
        [
          ...document.querySelectorAll("[data-foreground-controls] button"),
          document.querySelector("[data-composer-shell]"),
          ...[...document.querySelectorAll(".transcript-entry")].slice(-2),
        ].map((element) => {
          const { x, y, width, height } = element.getBoundingClientRect();
          return [x, y, width, height];
        }),
      );
    });
  // The notice leaves by itself after 6 s (`useAnswerSubmission.ts`: `setTimeout(clearNotice, 6000)`). A timer of
  // that delay set while the hook below is armed gets a native no-op timer in its place. Frames and every other timer
  // run as usual.
  const expiry = 6000;
  // A notice gone before a press or touch would leave its dismissal untested.
  const present = async (when) => {
    if (!(await page.locator(".composer-notice").isVisible()))
      throw new Error(`The composer's notice was gone before ${when}`);
  };
  const dismiss = async (press, release) => {
    await page.evaluate(() => {
      window.pressedStage = null;
      window.recordPress = (event) =>
        (window.pressedStage ??= event.target.closest(".player-stage") !== null);
      window.addEventListener("pointerdown", window.recordPress, { capture: true });
    });
    let onStage;
    try {
      try {
        await press();
        await page.locator(".composer-notice").waitFor({ state: "hidden", timeout: 2000 });
      } finally {
        await release();
      }
    } finally {
      onStage = await page.evaluate(() => {
        window.removeEventListener("pointerdown", window.recordPress, { capture: true });
        return window.pressedStage;
      });
    }
    if (onStage !== true) throw new Error("The press did not reach the stage");
  };
  let before;
  const invalidAnswer = async () => {
    await page.getByRole("button", { name: "Stay by the water", exact: true }).waitFor();
    const input = page.locator("[data-runtime-interaction] textarea");
    await input.fill("Not an option");
    before = await layout();
    await page.evaluate(() => (window.noticeExpiry.armed = true));
    await input.press("Enter");
    // The composer's own feedback; the Playroom notice live regions are separate status regions.
    await page.locator(".composer-notice[role='status']").waitFor();
    // `showNotice` sets the timer in the same call as the text this wait sees.
    const withheld = await page.evaluate(() => {
      window.noticeExpiry.armed = false;
      return window.noticeExpiry.withheld;
    });
    if (withheld !== 1) throw new Error(`Expected one matching timer, observed ${withheld}`);
    if ((await layout()) !== before) throw new Error("The composer's notice moved the layout");
    const covers = await page.evaluate(() => {
      const notice = document.querySelector(".composer-notice").getBoundingClientRect();
      const field = document.querySelector("[data-composer-input]").getBoundingClientRect();
      return (
        field.top < notice.bottom &&
        field.bottom > notice.top &&
        field.left < notice.right &&
        field.right > notice.left
      );
    });
    if (covers) throw new Error("The composer's notice covers the field");
    const unseen = await page.evaluate(() => {
      const notice = document.querySelector(".composer-notice");
      const box = notice.getBoundingClientRect();
      const inside = (outer) =>
        box.left >= outer.left - 0.5 &&
        box.right <= outer.right + 0.5 &&
        box.top >= outer.top - 0.5 &&
        box.bottom <= outer.bottom + 0.5;
      if (!inside({ left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight }))
        return "outside the viewport";
      for (let element = notice.parentElement; element; element = element.parentElement) {
        const style = getComputedStyle(element);
        const clips =
          style.overflowX !== "visible" ||
          style.overflowY !== "visible" ||
          style.clipPath !== "none";
        if (
          clips &&
          element !== document.documentElement &&
          !inside(element.getBoundingClientRect())
        )
          return `clipped by ${element.tagName}.${element.className}`;
      }
      return "";
    });
    if (unseen) throw new Error(`The composer's notice does not paint whole: ${unseen}`);
    // What the screen shows: each third of each line of its text, with the notice shown and hidden by the probe.
    const segments = await page.evaluate(() => {
      const range = document.createRange();
      range.selectNodeContents(document.querySelector(".composer-notice"));
      return [...range.getClientRects()]
        .filter((line) => line.width > 6 && line.height > 6)
        .flatMap((line) =>
          [0, 1, 2].map((third) => ({
            x: line.left + (third * line.width) / 3,
            y: line.top,
            width: line.width / 3,
            height: line.height,
          })),
        );
    });
    if (segments.length === 0) throw new Error("The composer's notice has no text to see");
    const notice = (visibility) =>
      page.evaluate((value) => {
        document.querySelector(".composer-notice-slot").style.visibility = value;
      }, visibility);
    const shoot = async () => {
      const shots = [];
      for (const clip of segments) shots.push(await page.screenshot({ clip }));
      return shots;
    };
    const shown = await shoot();
    await notice("hidden");
    const hidden = await shoot();
    await notice("");
    const blank = segments.findIndex((_, index) => shown[index].equals(hidden[index]));
    if (blank !== -1)
      throw new Error(`The composer's notice is not painted at ${JSON.stringify(segments[blank])}`);
  };
  const unmoved = async () => {
    const after = await layout();
    if (after !== before)
      throw new Error(`The composer's notice left the layout moved: ${before} → ${after}`);
  };
  await page.setViewportSize({ width: 920, height: 560 });
  // `tests/player/player-composer-state.test.ts`, "notice clearers", tests the expiry this withholds.
  await page.addInitScript((delay) => {
    const native = window.setTimeout;
    window.noticeExpiry = { armed: false, withheld: 0 };
    window.setTimeout = function (handler, timeout, ...rest) {
      if (!window.noticeExpiry.armed || timeout !== delay) return native(handler, timeout, ...rest);
      window.noticeExpiry.withheld++;
      return native(() => {}, 2 ** 31 - 1);
    };
  }, expiry);
  await page.goto(baseUrl);
  await invalidAnswer();
  await page.locator(".player-stage").hover();
  if (!(await page.locator(".player-stage").isEnabled()))
    throw new Error("The stage is not enabled");
  await present("the press that dismisses it");
  await dismiss(
    () => page.mouse.down(),
    () => page.mouse.up(),
  );
  await unmoved();
  // Touch first: a coarse pointer gives the composer wider edge gutters, which the notice must not be blamed for.
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 1 });
  for (const height of [700, 420]) {
    await page.setViewportSize({ width: 390, height });
    await page.goto(baseUrl);
    await invalidAnswer();
    const stage = await page.locator(".player-stage").boundingBox();
    const touch = { x: stage.x + stage.width / 2, y: stage.y + stage.height / 2 };
    await present("the touch that dismisses it");
    await dismiss(
      () => cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [touch] }),
      () => cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] }),
    );
    await unmoved();
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  return "PASS a refused answer's composer notice paints whole, moves nothing, and a press or touch dismisses it";
}

async function composerMouseFocusChecks(page) {
  const check = (value, message) => {
    if (!value) throw new Error(message);
  };
  await page.goto(page.url().split("?")[0]);
  await page.getByRole("button", { name: "Stay by the water", exact: true }).waitFor();
  const input = page.locator("[data-runtime-interaction] textarea");
  const inputFocused = () =>
    page.evaluate(() => document.activeElement === document.querySelector("[data-composer-input]"));
  await page
    .waitForFunction(
      () => document.activeElement === document.querySelector("[data-composer-input]"),
      undefined,
      { timeout: 2000 },
    )
    .catch(() => {});
  check(await inputFocused(), "The composer did not receive default focus");
  check(
    (await page.locator("html").getAttribute("data-player-keyboard-focus")) === "false",
    "Default composer focus revealed a keyboard-navigation outline",
  );
  await input.fill("Not an option");
  await page
    .locator("[data-runtime-interaction]")
    .getByRole("button", { name: "Send", exact: true })
    .click();
  await page.locator(".composer-notice").waitFor();
  check(await inputFocused(), "Mouse Send moved editing focus away from the composer");
  await page.keyboard.type(" again");
  check(
    (await input.inputValue()).endsWith(" again"),
    "Typing after mouse Send did not reach the composer",
  );
  return "PASS default composer focus and mouse Send keeps editing focus";
}

// In the buttons scenario the first interaction appears as Start leaves the page. Focus then belongs to nothing, so
// with a mouse the composer takes it, as for any other interaction, and keeps it when a message is clicked.
async function startComposerFocusChecks(page) {
  const check = (value, message) => {
    if (!value) throw new Error(message);
  };
  await page.goto(`${page.url().split("?")[0]}?dev&scenario=buttons`);
  await page
    .locator("[data-foreground-controls]")
    .getByRole("button", { name: "Done counting", exact: true })
    .waitFor();
  const inputFocused = () =>
    page.evaluate(() => document.activeElement?.matches("[data-composer-input]") === true);
  await page
    .waitForFunction(
      () => document.activeElement?.matches("[data-composer-input]") === true,
      undefined,
      { timeout: 2000 },
    )
    .catch(() => {});
  check(await inputFocused(), "The composer did not take focus after Start");
  check(
    (await page.locator("html").getAttribute("data-player-keyboard-focus")) === "false",
    "Focus after Start revealed a keyboard-navigation outline",
  );
  // A click on a message does not take typing focus, so Space presses the showButton, which is preselected.
  await page.locator("[data-slot=bubble]").last().click();
  await page
    .waitForFunction(
      () => document.activeElement?.matches("[data-composer-input]") === true,
      undefined,
      { timeout: 2000 },
    )
    .catch(() => {});
  check(await inputFocused(), "A click on a message took typing focus from the composer");
  // A permanent button focused from the keyboard keeps its own Space; one pressed with the mouse gives typing focus
  // back to the composer once its block has run.
  const count = page.locator("[data-permanent-button]").filter({ hasText: "Count one" });
  const counted = async (text) => {
    await page.locator("[data-slot=bubble]").filter({ hasText: text }).waitFor();
    await page.waitForFunction(
      () =>
        document.querySelector("[data-permanent-button]")?.getAttribute("aria-disabled") !== "true",
    );
  };
  await count.focus();
  await page.keyboard.press("Space");
  await counted("That makes 1.");
  check(
    await count.evaluate((element) => document.activeElement === element),
    "A permanent button pressed with Space lost its keyboard focus",
  );
  await count.click();
  await counted("That makes 2.");
  await page
    .waitForFunction(
      () => document.activeElement?.matches("[data-composer-input]") === true,
      undefined,
      { timeout: 2000 },
    )
    .catch(() => {});
  check(await inputFocused(), "A permanent button pressed with the mouse kept typing focus");
  // So does the fullscreen control pressed with the mouse.
  await page.locator("[data-fullscreen-control]").click();
  await page.waitForFunction(() => document.fullscreenElement === document.documentElement);
  await page
    .waitForFunction(
      () => document.activeElement?.matches("[data-composer-input]") === true,
      undefined,
      { timeout: 2000 },
    )
    .catch(() => {});
  check(await inputFocused(), "The fullscreen control pressed with the mouse kept typing focus");
  await page.keyboard.press("Space");
  await page
    .locator("[data-foreground-controls]")
    .getByRole("button", { name: "Done counting", exact: true })
    .waitFor({ state: "detached", timeout: 2000 });
  return "PASS the composer takes and keeps focus, also after a permanent button or the fullscreen control pressed with the mouse, where Space presses the showButton";
}

async function composerSendFocusChecks(page) {
  const check = (value, message) => {
    if (!value) throw new Error(message);
  };
  const context = await page
    .context()
    .browser()
    .newContext({
      viewport: { width: 390, height: 700 },
      isMobile: true,
      hasTouch: true,
      deviceScaleFactor: 2,
    });
  const mobile = await context.newPage();
  try {
    await mobile.goto(page.url().split("?")[0]);
    await mobile.getByRole("button", { name: "Stay by the water", exact: true }).waitFor();
    const input = mobile.locator("[data-runtime-interaction] textarea");
    const send = mobile
      .locator("[data-runtime-interaction]")
      .getByRole("button", { name: "Send", exact: true });
    await input.fill("Not an option");
    await mobile.evaluate(() => {
      window.__composerFocusCalls = 0;
      const original = HTMLTextAreaElement.prototype.focus;
      HTMLTextAreaElement.prototype.focus = function (...args) {
        if (this.matches("[data-composer-input]")) window.__composerFocusCalls++;
        return original.apply(this, args);
      };
    });
    // A shorter visual viewport represents an open software keyboard.
    await mobile.setViewportSize({ width: 390, height: 420 });
    await send.tap();
    await mobile.locator(".composer-notice").waitFor();
    check(
      await mobile.evaluate(
        () =>
          window.__composerFocusCalls === 0 &&
          document.activeElement === document.querySelector("[data-composer-input]"),
      ),
      "Send dismissed focus from an active composer input",
    );
    // Android Back can dismiss the keyboard without blurring the textarea.
    await mobile.setViewportSize({ width: 390, height: 700 });
    check(
      await mobile.evaluate(
        () => document.activeElement === document.querySelector("[data-composer-input]"),
      ),
      "The dismissed-keyboard case must retain textarea focus before Send",
    );
    await send.tap();
    check(
      await mobile.evaluate(
        () =>
          window.__composerFocusCalls === 0 &&
          document.activeElement === document.querySelector("[data-composer-input]") &&
          document.querySelector("[data-composer-input]").inputMode === "none",
      ),
      "Send lost hardware-keyboard focus or left the software keyboard enabled",
    );
    await mobile.keyboard.type(" again");
    check(
      (await input.inputValue()).endsWith(" again"),
      "Hardware typing did not reach the composer",
    );
    await input.tap();
    check(
      await input.evaluate((element) => element.inputMode === "text"),
      "Tapping the input did not allow the software keyboard again",
    );
    await input.fill("Stay by the water");
    await mobile.evaluate(() => {
      window.__composerFocusCalls = 0;
    });
    await send.tap();
    await mobile.getByRole("button", { name: "Continue", exact: true }).waitFor();
    check(
      await mobile.evaluate(() => window.__composerFocusCalls === 0),
      "Completed Send submission refocused the composer input",
    );
    return "PASS touch Send preserves hardware focus and software keyboard state";
  } finally {
    await context.close();
  }
}

async function sidebarShortcutChecks(page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.reload();
  const hide = page.getByRole("button", { name: "Hide sidebar", exact: true });
  const show = page.getByRole("button", { name: "Show sidebar", exact: true });
  await hide.waitFor();
  // Owner decision: Ctrl/Meta+B stays global but never fires from text editing.
  // The first choice's arrival can move focus to the composer, so the group waits for that choice.
  await page.getByRole("button", { name: "Stay by the water", exact: true }).waitFor();
  await page.locator("[data-composer-input]").focus();
  await page.waitForFunction(
    () => document.activeElement === document.querySelector("[data-composer-input]"),
  );
  for (const shortcut of ["Control+b", "Meta+b"]) {
    await page.keyboard.press(shortcut);
    if (!(await hide.isVisible()))
      throw new Error(`${shortcut} in the composer toggled the sidebar`);
  }
  await page.locator("[data-composer-input]").blur();
  await page.keyboard.press("Control+b");
  await show.waitFor();
  await page.keyboard.press("Meta+b");
  await hide.waitFor();
  return "PASS Ctrl/Meta+B toggles the sidebar outside text editing only";
}

// A keyboard user can see where focus is: keyboard focus adds a visible mark that the resting control lacks.
async function focusIndicatorChecks(page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.reload();
  await page.locator('[data-launcher] button[aria-label="Visual Lab"]').click();
  for (const label of ["Reset timers", "Stay by the water"]) {
    const button = page.getByRole("button", { name: label, exact: true });
    await button.scrollIntoViewIfNeeded();
    const resting = await button.evaluate((el) => getComputedStyle(el).boxShadow);
    // A key press makes the following script focus keyboard focus for the browser (:focus-visible) and the Playroom.
    // Chromium ignores `focus({ focusVisible: true })`, so after the launcher click it would stay pointer focus.
    await page.keyboard.press("Tab");
    const focused = await button.evaluate(async (el) => {
      el.focus();
      await Promise.all(el.getAnimations().map((animation) => animation.finished));
      const style = getComputedStyle(el);
      return {
        focusVisible: el.matches(":focus-visible"),
        outline:
          style.outlineStyle !== "none" &&
          Number.parseFloat(style.outlineWidth) > 0 &&
          style.outlineColor !== "rgba(0, 0, 0, 0)",
        shadow: style.boxShadow,
      };
    });
    // A changed shadow counts only if some part of it is not transparent.
    const visibleShadow =
      focused.shadow !== resting &&
      focused.shadow.split(/,(?![^(]*\))/u).some((part) => !/^\s*rgba\(0, 0, 0, 0\)/u.test(part)) &&
      focused.shadow !== "none";
    if (!focused.focusVisible || !(focused.outline || visibleShadow))
      throw new Error(`${label}: keyboard focus shows no indicator ${JSON.stringify(focused)}`);
    await button.evaluate((el) => el.blur());
  }
  return "PASS keyboard focus shows a visible indicator";
}

const groups = [
  toolsMenuChecks,
  playerSettingsChecks,
  fullscreenChecks,
  mediaPlaybackChecks,
  transcriptNativeWheelChecks,
  composerNoticeChecks,
  composerMouseFocusChecks,
  startComposerFocusChecks,
  composerSendFocusChecks,
  sidebarShortcutChecks,
  focusIndicatorChecks,
];

async function runGroup(browserPage, run, url, artifacts) {
  // The Playroom mounts after its async root chunk loads, which can follow the load event.
  // Every navigation therefore waits for the mounted shell, including pages that groups open.
  const pagePrototype = Object.getPrototypeOf(browserPage);
  if (!pagePrototype.playerWaitsForMount) {
    pagePrototype.playerWaitsForMount = true;
    for (const name of ["goto", "reload"]) {
      const navigate = pagePrototype[name];
      pagePrototype[name] = async function (...args) {
        const response = await navigate.apply(this, args);
        await this.waitForSelector("#player-shell", { state: "attached" });
        // The Playroom runs no script before explicit Start; groups other than the activation checks start it here, once
        // Start or Continue appears, which can be after the shell.
        if (!this.keepActivation) await this.locator("[data-session-start]").click();
        return response;
      };
    }
  }
  const context = await browserPage
    .context()
    .browser()
    .newContext({ viewport: { width: 1440, height: 900 }, ignoreHTTPSErrors: true });
  const page = await context.newPage();
  await context.tracing.start({ screenshots: true, snapshots: true, sources: true });
  try {
    await page.goto(url);
    return await run(page);
  } catch (error) {
    // Artifacts are best-effort; never replace the original failure with a capture error.
    const captureErrors = [];
    await page.screenshot({ path: artifacts + ".png" }).catch((e) => captureErrors.push(e));
    await context.tracing.stop({ path: artifacts + ".zip" }).catch((e) => captureErrors.push(e));
    if (captureErrors.length > 0) {
      error.message += `\n(artifact capture also failed: ${captureErrors.map((e) => e.message).join("; ")})`;
    }
    throw error;
  } finally {
    await context.close().catch(() => {});
  }
}

/**
 * Runs `step`; if a started preview has ended by then, fails with that end and the preview's log instead, the step's own
 * failure as its cause: the step may have passed on what it had loaded, or failed for the end, which its error does not
 * say.
 */
async function whilePreviewRuns(preview, phase, step) {
  let result;
  let failure;
  try {
    result = await step();
  } catch (error) {
    failure = error;
  }
  if (preview !== undefined) {
    await new Promise((resolve) => setTimeout(resolve, 10));
    if (preview.status !== undefined)
      throw new Error(`The preview ${preview.status} during ${phase}:\n${logTail(preview)}`, {
        cause: failure,
      });
  }
  if (failure !== undefined) throw failure;
  return result;
}

/** Runs every group against `given`, or against a preview it starts when `given` is undefined. */
async function main(given) {
  if (given !== undefined) await checkIdentity(given);
  artifacts = artifactsFolder("player-preview-checks");
  let preview;
  let passed = false;
  try {
    let url = given;
    if (url === undefined) {
      cache = mkdtempSync(join(tmpdir(), "player-preview-cache-"));
      preview = startPreview();
      url = await readyPreview(preview);
      console.log(`player-preview-checks: started this checkout's preview at ${url}`);
      await whilePreviewRuns(preview, "the identity check", () => checkIdentity(url));
    }
    const config = join(artifacts, "browser.json");
    writeFileSync(
      config,
      JSON.stringify({
        browser: {
          contextOptions: { ignoreHTTPSErrors: true },
          // X11 agents may report no pointer; exercise the real desktop hover CSS as well as touch tests.
          launchOptions: {
            args: [
              "--blink-settings=primaryHoverType=2,availableHoverTypes=2,primaryPointerType=4,availablePointerTypes=4",
            ],
          },
        },
      }),
    );
    await whilePreviewRuns(preview, "the browser's start", () =>
      cli("open", url, "--config", config),
    );
    for (const group of groups) {
      console.log(`player-preview-checks: RUN ${group.name}`);
      const output = await whilePreviewRuns(preview, group.name, () =>
        cli(
          "run-code",
          // A group travels as its source, without this module's imports: the helper it uses travels beside it.
          `async page => { ${String(shownWithin)}\nreturn (${runGroup.toString()})(page, ${group.toString()}, ${JSON.stringify(url)}, ${JSON.stringify(join(artifacts, group.name))}); }`,
        ),
      );
      const result = output.match(/^### Result\r?\n"(PASS [^"\n]+)"$/mu)?.[1];
      if (!result) throw new Error(output);
      console.log(`player-preview-checks: ${result}`);
    }
    passed = true;
  } finally {
    // A run passes only when its checks pass and its browser closes: any other end keeps the artifacts.
    let closed = false;
    try {
      cli("close");
      closed = true;
    } finally {
      try {
        // Its input's end ends the preview; `ended` settles however and whenever it ended.
        if (preview !== undefined) {
          preview.child.stdin?.end();
          await preview.ended;
        }
      } finally {
        if (cache !== undefined) rmSync(cache, { recursive: true, force: true });
        settleArtifacts("player-preview-checks", artifacts, passed && closed);
      }
    }
  }
}

// Imported, it runs nothing.
if (import.meta.main) await main(process.argv[2] || undefined);
