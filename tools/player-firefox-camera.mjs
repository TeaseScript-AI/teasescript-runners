// Requires Playwright CLI and its Playwright-managed Firefox, after `pnpm run build`.
// pnpm run test:player:firefox-camera
import { execFile, spawnSync } from "node:child_process";
import { readdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { createPlaygroundServer } from "../dist/playground/server.js";
import { artifactsFolder, settleArtifacts } from "./failure-artifacts.mjs";

const firefox = playwrightFirefox();
if (firefox === null || spawnSync("playwright-cli", ["--version"]).status !== 0) {
  console.log(
    "player-firefox-camera: SKIP needs playwright-cli on PATH and a Playwright-managed Firefox; the camera was NOT checked in Firefox",
  );
  process.exit(0);
}

const server = createPlaygroundServer();
await new Promise((resolve, reject) => {
  server.once("error", reject);
  server.listen(0, "127.0.0.1", resolve);
});
// The browser's configuration and the Playwright CLI's output, kept only when the run fails (`tools/failure-artifacts.mjs`).
const scratch = artifactsFolder("player-firefox-camera");
const session = `player-firefox-camera-${process.pid}`;
// Asynchronous, so this process keeps serving the Playroom while the browser loads it.
async function cli(...args) {
  let stdout;
  try {
    ({ stdout } = await promisify(execFile)("playwright-cli", [`-s=${session}`, ...args], {
      cwd: scratch,
      encoding: "utf8",
    }));
  } catch (error) {
    throw new Error(`${error.message}${error.stdout ?? ""}`);
  }
  if (stdout.includes("### Error")) throw new Error(stdout);
  return stdout;
}

// Firefox's fake camera runs through Firefox's real capture pipeline with a generated picture and no permission prompt.
async function checks(page, url) {
  const context = page.context();
  const decodedPhotos = () =>
    [...document.querySelectorAll("img")].filter(
      (image) => image.src.startsWith("blob:") && image.complete && image.naturalWidth > 0,
    ).length;
  const savedPhoto = (tab) =>
    tab.evaluate(
      () =>
        new Promise((resolve, reject) => {
          const opening = window.indexedDB.open("teasescript-kept-sessions");
          opening.onerror = () => reject(opening.error);
          opening.onsuccess = () => {
            const reading = opening.result.transaction("values").objectStore("values");
            const row = reading.get(["development-camera", "camera.photo"]);
            row.onerror = () => {
              opening.result.close();
              reject(row.error);
            };
            row.onsuccess = () => {
              opening.result.close();
              try {
                resolve(row.result === undefined ? null : JSON.parse(row.result).value);
              } catch (error) {
                reject(error);
              }
            };
          };
        }),
    );
  // The session's next keep stores a saved photo, after the message that follows the save shows.
  const nextPhoto = async (tab, before) => {
    let photo = before;
    for (let wait = 0; photo === before && wait < 100; wait += 1) {
      await tab.waitForTimeout(100);
      photo = await savedPhoto(tab);
    }
    return photo;
  };
  // `video` replaces the Playroom's camera constraints, for example to get a wide camera. `abortDetachedPlay` reproduces
  // the Owner's Firefox with a real camera: `play()` on a video element outside the document rejects with an AbortError
  // at once, although the element then plays.
  async function start(
    unsizedMilliseconds,
    { scenario = url, video = undefined, abortDetachedPlay = false } = {},
  ) {
    const tab = await context.newPage();
    const messages = [];
    tab.on(
      "console",
      (message) => message.text().startsWith("[playroom]") && messages.push(message.text()),
    );
    tab.on("pageerror", (error) => messages.push(`pageerror: ${error.message}`));
    if (abortDetachedPlay)
      await tab.addInitScript(() => {
        const play = HTMLMediaElement.prototype.play;
        HTMLMediaElement.prototype.play = function () {
          const playing = play.call(this);
          if (this.isConnected) return playing;
          playing.catch(() => {});
          return Promise.reject(
            new DOMException(
              "The fetching process for the media resource was aborted by the user agent at the user's request.",
              "AbortError",
            ),
          );
        };
      });
    if (unsizedMilliseconds !== undefined) {
      // A real Firefox camera reports the video playable before its first frame has a size.
      await tab.addInitScript(
        ([milliseconds, video]) => {
          let sizedAt = Infinity;
          for (const name of ["videoWidth", "videoHeight"]) {
            const native = Object.getOwnPropertyDescriptor(HTMLVideoElement.prototype, name);
            Object.defineProperty(HTMLVideoElement.prototype, name, {
              configurable: true,
              get() {
                return performance.now() < sizedAt ? 0 : native.get.call(this);
              },
            });
          }
          const getUserMedia = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
          navigator.mediaDevices.getUserMedia = async (constraints) => {
            const stream = await getUserMedia(video ? { ...constraints, video } : constraints);
            sizedAt = performance.now() + milliseconds;
            return stream;
          };
        },
        [unsizedMilliseconds, video],
      );
    }
    await tab.goto(scenario);
    await tab.locator("[data-session-activation] button").click();
    return { tab, messages };
  }
  const shows = (tab, text, timeout = 10_000) =>
    tab.getByText(text, { exact: true }).waitFor({ timeout });
  const check = (value, message) => {
    if (!value) throw new Error(message);
  };

  // The Owner's Firefox camera: frames without a size for a while after the camera opens, and an aborted `play()`.
  let { tab, messages } = await start(1_500, { abortDetachedPlay: true });
  await shows(tab, "Got you. That one is mine now.");
  await tab.waitForFunction(decodedPhotos);
  check(
    messages.length === 0,
    `A late-sized first frame or an aborted play() reported: ${messages.join(" | ")}`,
  );
  const first = await nextPhoto(tab, null);
  check(String(first).startsWith("captured-media:"), `The photo was not saved: ${first}`);
  await tab.close();

  // A new run shows the saved photo, and a new photo replaces it.
  ({ tab, messages } = await start());
  await shows(tab, "Look what I kept from last time.");
  await tab.waitForFunction(decodedPhotos);
  await tab.locator("button", { hasText: "Take another, Mistress" }).click();
  await shows(tab, "Got you. That one is mine now.");
  await tab.waitForFunction(decodedPhotos);
  check(messages.length === 0, `A new run reported: ${messages.join(" | ")}`);
  const second = await nextPhoto(tab, first);
  check(
    second !== first && String(second).startsWith("captured-media:"),
    `The new photo was not saved: ${second}`,
  );
  await tab.close();

  // A camera that never delivers a sized frame cannot hold the script: it continues without a photo.
  ({ tab, messages } = await start(1e9));
  await shows(tab, "Look what I kept from last time.");
  await tab.locator("button", { hasText: "Take another, Mistress" }).click();
  await shows(tab, "No camera? Then you stay unseen, for now. We go on without a photo.", 20_000);
  // Exactly the capture diagnostic: an unhandled rejection from releasing the video would add a page error.
  check(
    messages.length === 1 &&
      messages[0].includes("could not capture a photo (failed, NotReadableError)"),
    `A camera without frames reported: ${messages.join(" | ")}`,
  );
  check((await savedPhoto(tab)) === second, "A camera without frames replaced the saved photo");
  await tab.close();
  // The script's camera view plays the same camera, also when its first frames have no size yet, and the photo follows.
  // In the window and over the Stage, the view plays the wide camera's frames once they have a size.
  ({ tab, messages } = await start(1_500, {
    scenario: url.replace("scenario=camera", "scenario=viewfinder"),
    video: { width: 1280, height: 720 },
  }));
  const wide = (selector) =>
    tab.waitForFunction((selector) => {
      const video = document.querySelector(`${selector} [data-viewfinder] video`);
      return video?.videoWidth === 1280 && !video.paused;
    }, selector);
  await wide("[data-floating-viewfinder]");
  await tab.locator("button", { hasText: "I'm ready, Mistress" }).click();
  await shows(tab, "There you are. I'll keep that one.");
  await tab.waitForFunction(decodedPhotos);
  await tab.locator("button", { hasText: "Put me on your Stage" }).click();
  await wide("[data-stage-camera]");
  // Firefox's fake camera is the only camera, so there is no other one to switch to.
  check(
    (await tab.locator("[data-viewfinder-switch]").count()) === 0,
    "A single camera offered a camera switch",
  );
  // A camera whose frames stop opens again; Firefox pauses a video whose camera ended.
  const stopped = await tab.evaluate(() => {
    const track = document
      .querySelector("[data-stage-camera] [data-viewfinder] video")
      .srcObject.getVideoTracks()[0];
    track.stop();
    return track.id;
  });
  await tab.waitForFunction(
    (stopped) => {
      const video = document.querySelector("[data-stage-camera] [data-viewfinder] video");
      const track = video?.srcObject?.getVideoTracks()[0];
      return track?.readyState === "live" && track.id !== stopped && !video.paused;
    },
    stopped,
    { timeout: 10_000 },
  );
  await tab.locator("button", { hasText: "Back to the window" }).click();
  await wide("[data-floating-viewfinder]");
  // The script keeps running after hideCamera, so only hiding, not the end of the session, can remove the view.
  await tab.locator("button", { hasText: "Yes, Mistress" }).click();
  await shows(tab, "Good. That's enough looking for now.");
  check((await tab.locator("[data-viewfinder]").count()) === 0, "hideCamera left a camera view");
  check(messages.length === 0, `The viewfinder run reported: ${messages.join(" | ")}`);
  await tab.close();
  return "PASS a late-sized first frame with an aborted play(), the saved photo in a new run, a camera without frames, and the viewfinder without a camera switch and reopened after its frames stopped";
}

let passed = false;
try {
  const config = join(scratch, "browser.json");
  writeFileSync(
    config,
    JSON.stringify({
      browser: {
        browserName: "firefox",
        isolated: true,
        launchOptions: {
          executablePath: firefox,
          headless: true,
          firefoxUserPrefs: {
            "media.navigator.streams.fake": true,
            "media.navigator.permission.disabled": true,
          },
        },
      },
    }),
  );
  // The scenario plays in the script's own room, whose saved photo the checks read from the kept sessions' database.
  const url = `http://127.0.0.1:${server.address().port}/player/?dev&scenario=camera`;
  await cli("open", "about:blank", "--config", config);
  const output = await cli(
    "run-code",
    `async page => (${checks.toString()})(page, ${JSON.stringify(url)})`,
  );
  const result = output.match(/^### Result\r?\n"(PASS [^"\n]+)"$/mu)?.[1];
  if (!result) throw new Error(output);
  console.log(`player-firefox-camera: ${result}`);
  passed = true;
} finally {
  // A run passes only when its check passes and its browser closes: any other end keeps the artifacts.
  let closed = false;
  try {
    await cli("close");
    closed = true;
  } finally {
    await new Promise((resolve) => server.close(resolve));
    settleArtifacts("player-firefox-camera", scratch, passed && closed);
  }
}

/** The newest Playwright-managed Firefox: Playwright drives only its own Firefox build. */
function playwrightFirefox() {
  const root = process.env.PLAYWRIGHT_BROWSERS_PATH || join(homedir(), ".cache", "ms-playwright");
  let names;
  try {
    names = readdirSync(root);
  } catch {
    return null;
  }
  const revisions = names.flatMap((name) => /^firefox-(\d+)$/.exec(name)?.[1] ?? []).map(Number);
  if (revisions.length === 0) return null;
  return join(root, `firefox-${Math.max(...revisions)}`, "firefox", "firefox");
}
