// The Playroom browser smoke's play of media by a session of generated code on a package address.
import {
  addInitScript,
  delay,
  GENERATED_CODE,
  navigate,
  physicalClick,
  removeInitScript,
  setViewport,
  value,
  waitFor,
  waitForKept,
} from "../driver.mjs";
import { messages } from "./generated-package.mjs";

/**
 * Watches the page's media, by source, from its next document: `window.__heard[src]`, and in `window.__notices` the
 * title of each toast shown. Returns the init script's identifier, which the caller removes.
 */
function watchMedia(cdp) {
  return addInitScript(
    cdp,
    // By source, as an element plays one medium after another: whether it was found muted or at volume 0 at its play
    // or a later `volumechange`, and its played ranges and duration. The Playroom pauses a medium at its projected end
    // itself, which can come before the browser's `ended`, then removes its source, so a pause is read before it runs.
    `window.__heard = {};
      // Each toast's title, once per toast element, kept after the toast expires.
      window.__notices = [];
      const toasts = new WeakSet();
      new MutationObserver(() => {
        for (const toast of document.querySelectorAll('[data-sonner-toast]')) {
          const text = toast.querySelector('[data-title]')?.textContent.trim();
          if (text && !toasts.has(toast)) {
            toasts.add(toast);
            window.__notices.push(text);
          }
        }
      }).observe(document, { subtree: true, childList: true, characterData: true });
      const watched = new WeakSet();
      const silent = (element) => element.muted || element.volume === 0;
      const read = (element) => {
        const heard = window.__heard[element.src];
        if (!element.src || heard === undefined) return;
        const played = element.played;
        heard.played = Array.from({ length: played.length }, (_, index) => [played.start(index), played.end(index)]);
        if (Number.isFinite(element.duration)) heard.duration = element.duration;
      };
      const play = HTMLMediaElement.prototype.play;
      HTMLMediaElement.prototype.play = function () {
        if (!watched.has(this)) {
          watched.add(this);
          this.addEventListener("volumechange", () => {
            if (silent(this) && window.__heard[this.src]) window.__heard[this.src].audible = false;
          });
          for (const type of ["timeupdate", "ended"]) this.addEventListener(type, () => read(this));
        }
        window.__heard[this.src] ??= { audible: true, played: [], duration: null };
        if (silent(this)) window.__heard[this.src].audible = false;
        return play.call(this);
      };
      const pause = HTMLMediaElement.prototype.pause;
      HTMLMediaElement.prototype.pause = function () {
        read(this);
        return pause.call(this);
      };`,
  );
}

/**
 * The waiting fixture `media-start` played to its end on `?package=media-start`, its package served by
 * `withGeneratedPackage` with `GENERATED_MEDIA_FILES`. Checks the bell's played range, the end dialog, a transcript
 * entry containing `next.mp4`, a kept snapshot with a generated-plan marker, and a missing-video notice for each of its
 * two videos, which the fixture deliberately provides no file for.
 */
export async function generatedMediaScenario(cdp, origin) {
  await setViewport(cdp, 1440, 900);
  const identifier = await watchMedia(cdp);
  try {
    await navigate(cdp, `${origin}/player/?package=media-start`);
    await waitFor(cdp, `!!document.querySelector('[data-session-activation] button')`);
    await physicalClick(cdp, "[data-session-activation] button");
    const bell = "'/dev-package/media-start/files/bell.mp3'";
    // Heard to its end: never found silent, and one played range from 0 to its duration, which this smoke allows to end
    // 1 ms short.
    await waitFor(
      cdp,
      `Object.entries(window.__heard).some(([source, heard]) =>
        source.endsWith(${bell}) && heard.audible && heard.duration !== null && heard.played.length === 1 &&
        heard.played[0][0] === 0 && heard.played[0][1] >= heard.duration - 0.001)`,
      15_000,
      "The generated session's blocking bell was not heard to its end",
    );
    await waitFor(
      cdp,
      `!!document.querySelector('[data-session-end-dialog]')`,
      15_000,
      "The generated session with media did not play to its end",
    );
    // The last say, the printed `next.mp4` handle, is in the transcript.
    await waitFor(
      cdp,
      `[...document.querySelectorAll('.transcript-entry')].some((entry) => entry.textContent.includes('next.mp4'))`,
      5_000,
      "The transcript did not show the last say, the printed next.mp4 handle",
    );
    // The fixture's two videos have no file: the Playroom reports each in a toast of one short line, and the
    // notification panel keeps one entry per path, as `playerNotices.unusableMedia` keys it.
    await waitFor(
      cdp,
      `window.__notices.filter((text) => text === 'A video could not be played.').length === 2`,
      5_000,
      "The Playroom did not report each missing video in a toast",
    );
    // After the end dialog, a session the Playroom keeps names a generated plan; whether it is the ended one is unread.
    await waitForKept(cdp, GENERATED_CODE);
    await physicalClick(cdp, "[data-session-end-close]");
    // (the bell, once the closing end dialog's overlay no longer takes a press at its centre)
    await waitFor(
      cdp,
      `(() => {
        const bell = document.querySelector('[data-notification-bell]');
        if (bell === null) return false;
        const box = bell.getBoundingClientRect();
        return bell.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2));
      })()`,
      5_000,
      "The notification bell could not be pressed after the end dialog closed",
    );
    await physicalClick(cdp, "[data-notification-bell]");
    await waitFor(
      cdp,
      `['film.mp4', 'next.mp4'].every((file) => document.querySelector('[data-player-notice="unusable-media:' + file + '"]')?.textContent.includes('A video could not be played.'))`,
      5_000,
      "The notification panel did not list each missing video",
    );
    // Its Technical details, collapsed until opened, name the path and the problem.
    const details = (file) =>
      `document.querySelector('[data-player-notice="unusable-media:${file}"] [data-notice-details]')`;
    if (await value(cdp, `!!${details("film.mp4")}`))
      throw new Error("A notice's Technical details showed before they were opened");
    await physicalClick(
      cdp,
      '[data-player-notice="unusable-media:film.mp4"] [data-notice-details-toggle]',
    );
    await waitFor(
      cdp,
      `${details("film.mp4")}?.textContent.trim().startsWith('film.mp4: not found')`,
      5_000,
      "The missing video's Technical details did not name its path and problem",
    );
  } finally {
    await removeInitScript(cdp, identifier);
  }
}

/**
 * The waiting fixture `media-cue-pass` played to its end on `?package=media-cue-pass`, its package served by
 * `withGeneratedPackage` with `GENERATED_MEDIA_BLOCK_FILES` (#3035): a play with blocks on generated code. Checks the
 * beat heard to its end, then the end dialog over a transcript of its two passes' cue and finish blocks' says in order.
 */
export async function generatedMediaBlocksScenario(cdp, origin) {
  await setViewport(cdp, 1440, 900);
  const identifier = await watchMedia(cdp);
  try {
    await navigate(cdp, `${origin}/player/?package=media-cue-pass`);
    await waitFor(cdp, `!!document.querySelector('[data-session-activation] button')`);
    await physicalClick(cdp, "[data-session-activation] button");
    const beat = "'/dev-package/media-cue-pass/files/beat.mp3'";
    await waitFor(
      cdp,
      `Object.entries(window.__heard).some(([source, heard]) =>
        source.endsWith(${beat}) && heard.audible && heard.duration !== null && heard.played.length === 1 &&
        heard.played[0][0] === 0 && heard.played[0][1] >= heard.duration - 0.001)`,
      15_000,
      "The generated session's beat with blocks was not heard to its end",
    );
    await waitFor(
      cdp,
      `!!document.querySelector('[data-session-end-dialog]')`,
      15_000,
      "The generated session with media blocks did not play to its end",
    );
    // The transcript under the end dialog: the two passes' cue and finish blocks' says in order, nothing after them.
    const says = [
      "start 0 seconds",
      "one",
      "end 2 seconds",
      "start 0 seconds",
      "one",
      "end 4 seconds",
      "finish finished",
    ];
    const deadline = Date.now() + 5_000;
    let shown = await messages(cdp);
    while (JSON.stringify(shown) !== JSON.stringify(says)) {
      if (Date.now() > deadline)
        throw new Error(
          `The ended transcript showed ${JSON.stringify(shown)}, not the blocks' says in order`,
        );
      await delay(100);
      shown = await messages(cdp);
    }
  } finally {
    await removeInitScript(cdp, identifier);
  }
}

/** The fixture's audio files: one tone each, a 3-second 8 kHz mono WAV, which the browser plays by its content. */
export const GENERATED_MEDIA_FILES = Object.freeze({
  "music.mp3": tone(3_000),
  "bell.mp3": tone(3_000),
});

/** `media-cue-pass`'s beat, one pass of 2 seconds, which the fixture plays twice. */
export const GENERATED_MEDIA_BLOCK_FILES = Object.freeze({ "beat.mp3": tone(2_000) });

/** A sine tone of `durationMs` as an unsigned 8-bit PCM WAV file. */
export function tone(durationMs) {
  const rate = 8_000;
  const samples = Math.round((rate * durationMs) / 1_000);
  const file = Buffer.alloc(44 + samples);
  file.write("RIFF", 0, "ascii");
  file.writeUInt32LE(36 + samples, 4);
  file.write("WAVEfmt ", 8, "ascii");
  file.writeUInt32LE(16, 16);
  file.writeUInt16LE(1, 20);
  file.writeUInt16LE(1, 22);
  file.writeUInt32LE(rate, 24);
  file.writeUInt32LE(rate, 28);
  file.writeUInt16LE(1, 32);
  file.writeUInt16LE(8, 34);
  file.write("data", 36, "ascii");
  file.writeUInt32LE(samples, 40);
  for (let index = 0; index < samples; index += 1)
    file[44 + index] = Math.round(128 + 40 * Math.sin((2 * Math.PI * 440 * index) / rate));
  return file;
}
