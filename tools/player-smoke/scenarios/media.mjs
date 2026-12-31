// The Playroom browser smoke's media and camera scenarios: photo colours and the vignette, the camera and its view,
// each taking the driver's `cdp`.
import { stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { inflateSync } from "node:zlib";
import Color from "colorjs.io";
import {
  addInitScript,
  assertEqual,
  clickLabelled,
  delay,
  evaluate,
  navigate,
  openPicker,
  physicalClick,
  pressPoint,
  removeInitScript,
  savedValues,
  screenshot,
  setInputFiles,
  setViewport,
  solidPng,
  useImage,
  value,
  visible,
  waitFor,
  waitUntil,
} from "../driver.mjs";
import { layoutWindow } from "../layout-shift.mjs";
import { readPng } from "../../player-pictures/png.mjs";
import { FIXTURE_PACKAGES } from "../server.mjs";

const capturedImages = `[...document.querySelectorAll('img')].filter((image) => image.src.startsWith('blob:') && image.complete && image.naturalWidth > 0).length`;

// Presses the foreground button labelled `label` once it is offered.
async function pressForeground(cdp, label) {
  await waitFor(
    cdp,
    `[...document.querySelectorAll('[data-foreground-controls] button')].some((button) => button.textContent.trim() === ${JSON.stringify(label)})`,
  );
  await clickLabelled(cdp, label, "[data-foreground-controls] button");
}

// Whether the Stage shows the photo whose source ends with `/name`: loaded, not broken, and visible.
const stageShows = (name) =>
  `(() => { const image = document.querySelector('img.stage-media'); return !!image && image.complete && image.naturalWidth > 0 && image.checkVisibility() && image.dataset.stageSource.endsWith(${JSON.stringify(`/${name}`)}); })()`;
// Chooses the option `optionValue` of the `<select>` `selector`, once it is visible and enabled.
async function chooseOption(cdp, selector, optionValue) {
  await pressPoint(cdp, `document.querySelector(${JSON.stringify(selector)})`, selector);
  await evaluate(
    cdp,
    `const select = document.querySelector(${JSON.stringify(selector)});
    select.value = ${JSON.stringify(optionValue)};
    select.dispatchEvent(new Event('change', { bubbles: true }));`,
  );
}

// Chooses Settings' contrast `option`, waits until the theme's secondary text colour changes, and closes Settings.
async function chooseContrast(cdp, option) {
  await physicalClick(cdp, "[data-settings-trigger]");
  await waitFor(cdp, `!!document.querySelector('[data-player-setting="contrast"]')`);
  const secondary = `document.documentElement.style.getPropertyValue('--theme-text-secondary')`;
  const before = await value(cdp, secondary);
  await chooseOption(cdp, '[data-player-setting="contrast"]', option);
  await waitFor(
    cdp,
    `${secondary} !== ${JSON.stringify(before)}`,
    3_000,
    `Contrast ${option} was not applied`,
  );
  await physicalClick(cdp, '[data-player-settings] [data-slot="dialog-close"]');
  await waitFor(cdp, `!document.querySelector('[data-player-settings]')`);
}

// The `[r, g, b]` bytes of the PNG `png` at each `[x, y]` of `points`, decoded by the page's canvas.
function pixelsAt(cdp, png, points) {
  return evaluate(
    cdp,
    `return (async () => {
      const image = new Image();
      image.src = "data:image/png;base64,${png.toString("base64")}";
      await image.decode();
      const canvas = Object.assign(document.createElement("canvas"), { width: image.width, height: image.height });
      const context = canvas.getContext("2d");
      context.drawImage(image, 0, 0);
      return ${JSON.stringify(points)}.map(([x, y]) => [...context.getImageData(x, y, 1, 1).data.slice(0, 3)]);
    })()`,
  );
}

/**
 * Photo colours: the Stage photo colours the background, fading in 0.3 s unless a fade time is chosen, the photo accent
 * and fade time A/B tests change the Playroom, only a dropdown A/B test has a Next option, and the empty Stage gives the
 * theme's colours back. Text on the background and in a message bubble is readable, in both modes and in Standard and
 * High contrast.
 */
export async function photoColourScenario(cdp, origin, profile) {
  await setViewport(cdp, 1440, 900);
  const chosen = join(profile, "photo-colour-chosen.png");
  await writeFile(chosen, solidPng(48, 32, [200, 40, 120]));
  // The theme's colour roles on the root, which every tool, dialog and layer on `body` reads: the theme's, as on a page
  // without a photo.
  const rootRoles = `(() => { const { style } = document.documentElement; return Object.fromEntries([...style].filter((name) => /^--(theme|story-accent)-/.test(name)).map((name) => [name, style.getPropertyValue(name)])); })()`;
  // WCAG relative luminance of a colour as the screen shows it.
  const luminance = `const luminance = (colour) => { const context = document.createElement('canvas').getContext('2d'); context.fillStyle = colour; context.fillRect(0, 0, 1, 1); return [...context.getImageData(0, 0, 1, 1).data].slice(0, 3).map((value) => { const v = value / 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0); };`;
  const background = `getComputedStyle(document.querySelector('.player-viewport-canvas')).backgroundColor`;
  // The lower WCAG contrast of the text on the background and of a message bubble's text, as the screen shows them now.
  const contrast = `(() => {
    ${luminance}
    const ratio = (first, second) => { const [high, low] = [luminance(first), luminance(second)].sort((a, b) => b - a); return (high + 0.05) / (low + 0.05); };
    const bubble = getComputedStyle(document.querySelector('.message-speaker'));
    return Math.min(ratio(bubble.color, bubble.backgroundColor), ratio(getComputedStyle(document.body).color, ${background}));
  })()`;
  const photo = `document.documentElement.hasAttribute('data-photo-colour')`;
  // The background's fade, on the canvas.
  const fading = `Document.prototype.getAnimations.call(document).some((animation) => animation.playState === 'running' && animation.effect?.target?.matches?.('.player-viewport-canvas'))`;
  // Judged once the change has settled, never while the colours fade.
  const readable = async (label) => {
    await waitFor(cdp, `!${fading}`, 3_000, `${label}: the colours did not settle`);
    const ratio = await value(cdp, contrast);
    assertEqual(ratio >= 4.5, true, `${label}: text at ${ratio.toFixed(2)} to 1`);
  };
  const switchMode = async (mode) => {
    await physicalClick(cdp, `[aria-label="Switch to ${mode} theme"]`);
    await waitFor(cdp, `document.documentElement.dataset.playerTheme === '${mode}'`);
  };
  const press = (label) => pressForeground(cdp, label);
  await navigate(cdp, `${origin}/player/?package=photo-colour`);
  await waitFor(cdp, `!!document.querySelector('[data-session-activation] button')`);
  // A Playroom opened without the parent page has no hallway, so no Exit (#6159).
  assertEqual(
    await value(cdp, `!!document.querySelector('[data-room-exit]')`),
    false,
    "An unhosted Playroom showed Exit",
  );
  const rootTheme = JSON.stringify(await value(cdp, rootRoles));
  const themeBackground = await value(cdp, background);
  await physicalClick(cdp, "[data-session-activation] button");
  await waitFor(cdp, photo, 8_000, "The Stage photo did not colour the Playroom");
  assertEqual(
    JSON.stringify(await value(cdp, rootRoles)),
    rootTheme,
    "The photo coloured the root, which the tools read",
  );
  await waitFor(cdp, `document.querySelectorAll('.transcript-entry').length >= 3`);
  await readable("The first photo");
  assertEqual(
    (await value(cdp, background)) === themeBackground,
    false,
    "The photo left the painted background unchanged",
  );
  // With no fade time chosen, the colours fade in 0.3 s, the fade time test's B.
  const fadeDuration = `document.documentElement.style.getPropertyValue('--photo-fade-duration')`;
  assertEqual(
    JSON.stringify(
      await value(cdp, `[localStorage.getItem('player-photo-fade-time'), ${fadeDuration}]`),
    ),
    JSON.stringify([null, "300ms"]),
    "With no fade time chosen, the photo colours do not fade in 0.3 s",
  );
  // The A/B tests panel opens from the tools menu. A radio button already takes any option in one click, so only a
  // test shown as a dropdown, such as the photo colour family, has a Next option.
  const abTests = '[data-tools-focus="launcher:A/B tests"]';
  await physicalClick(cdp, abTests);
  await waitFor(cdp, visible('[aria-label="Next option: Photo colour family"]'));
  assertEqual(
    await value(
      cdp,
      `[...document.querySelectorAll('[data-ab-test]')].every((test) => !!test.querySelector('select') === [...test.querySelectorAll('button')].some((button) => button.textContent.trim() === 'Next option'))`,
    ),
    true,
    "An A/B test has a Next option although it is not a dropdown, or a dropdown test has none",
  );
  // Each radio button applies its option at once: the photo accent changes the Playroom's colours, the fade time the
  // fade's duration. The second press goes back to the default.
  for (const [test, option, original, changed] of [
    ["photo-accent", "photo", "theme", `JSON.stringify(${rootRoles})`],
    ["photo-fade-time", "0.6s", "0.3s", fadeDuration],
  ]) {
    const radio = (choice) => `[data-ab-test="${test}"] input[value="${choice}"]`;
    const before = await value(cdp, changed);
    await physicalClick(cdp, radio(option));
    await waitFor(
      cdp,
      `${changed} !== ${JSON.stringify(before)}`,
      3_000,
      `The ${test} A/B test's ${option} left the Playroom as it was`,
    );
    await physicalClick(cdp, radio(original));
    await waitFor(cdp, `${changed} === ${JSON.stringify(before)}`);
  }
  // The fade time test's C, Off: a colour change fades nothing.
  const fadeTime = (choice) => `[data-ab-test="photo-fade-time"] input[value="${choice}"]`;
  await physicalClick(cdp, fadeTime("off"));
  await physicalClick(cdp, abTests);
  await waitFor(cdp, `!document.querySelector('[data-tool="A/B tests"]')`);
  await switchMode("dark");
  assertEqual(
    await value(cdp, fading),
    false,
    "With the fade time Off, the dark mode's colours faded",
  );
  await readable("Dark mode");
  await physicalClick(cdp, abTests);
  await waitFor(cdp, visible(fadeTime("0.3s")));
  await physicalClick(cdp, fadeTime("0.3s"));
  await physicalClick(cdp, abTests);
  await waitFor(cdp, `!document.querySelector('[data-tool="A/B tests"]')`);
  await chooseContrast(cdp, "high");
  await readable("Dark mode, High contrast");
  await waitFor(cdp, visible("[data-composer-attach]"));
  await openPicker(cdp);
  await setInputFiles(cdp, "[data-composer-file]", [chosen]);
  await useImage(cdp);
  await press("Next");
  await waitFor(cdp, stageShows("red.svg"), 5_000, "The next photo did not show");
  await readable("The next photo");
  await switchMode("light");
  await readable("Light mode, High contrast");
  await chooseContrast(cdp, "standard");
  await readable("Light mode");
  // The first photo, shown again, comes from the Playroom's Cache Storage and brings its colour back.
  await waitFor(cdp, `!${fading}`, 3_000);
  const nextBackground = await value(cdp, background);
  await press("Back");
  await waitFor(cdp, stageShows("green.jpg"), 5_000, "The first photo did not show again");
  await waitFor(
    cdp,
    `!${fading} && ${background} !== ${JSON.stringify(nextBackground)}`,
    3_000,
    "The first photo shown again did not bring its colour",
  );
  assertEqual(
    await evaluate(
      cdp,
      `return caches.open('teasescript-stage-photos').then((cache) => cache.keys()).then((keys) => keys.map((request) => request.url.split('/').at(-1)).sort().join(' '))`,
    ),
    "green.jpg red.svg",
    "The Playroom's Cache Storage does not keep the script's photos",
  );
  for (const label of ["Again", "Hide"]) await press(label);
  await waitFor(cdp, `!${photo}`, 5_000, "The empty Stage kept the photo's colours");
  await readable("The theme's return");
  assertEqual(
    JSON.stringify(await value(cdp, `[${rootRoles}, ${background}]`)),
    JSON.stringify([JSON.parse(rootTheme), themeBackground]),
    "The empty Stage's colours are not the theme's",
  );
}

/**
 * Photo formats (#7727): the next Stage photo the script names is decoded ahead whatever its type, an animated GIF
 * included, and then shows with no read of its file in its turn. A decode is told by its file's length, which differs
 * for each of the package's images.
 */
export async function photoFormatsScenario(cdp, origin) {
  const images = join(FIXTURE_PACKAGES, "photo-formats", "images");
  const lengths = Object.fromEntries(
    await Promise.all(
      ["still.png", "still.jpg", "still.avif", "frames.gif"].map(async (name) => [
        name,
        (await stat(join(images, name))).size,
      ]),
    ),
  );
  const notes = await addInitScript(
    cdp,
    `(() => {
      const notes = (window.__photoNotes = { reads: [], decoded: [] });
      const lengths = new Map();
      const objectURL = URL.createObjectURL;
      URL.createObjectURL = function (object) { const url = objectURL.call(this, object); lengths.set(url, object.size); return url; };
      const match = Cache.prototype.match;
      Cache.prototype.match = function (request, options) { notes.reads.push(String(typeof request === "string" ? request : request.url).split("/").at(-1)); return match.call(this, request, options); };
      const decode = HTMLImageElement.prototype.decode;
      HTMLImageElement.prototype.decode = function () { const length = lengths.get(this.src); return decode.call(this).then(() => { notes.decoded.push(length); }); };
    })()`,
  );
  try {
    await navigate(cdp, `${origin}/player/?package=photo-formats`);
    await waitFor(cdp, `!!document.querySelector('[data-session-activation] button')`);
    await physicalClick(cdp, "[data-session-activation] button");
    await waitFor(cdp, stageShows("still.webp"), 8_000, "The first photo did not show");
    for (const name of ["still.png", "still.jpg", "still.avif", "frames.gif"]) {
      await waitFor(
        cdp,
        `window.__photoNotes.decoded.includes(${lengths[name]})`,
        5_000,
        `${name} was not decoded ahead`,
      );
      const reads = await value(cdp, `window.__photoNotes.reads.length`);
      await pressForeground(cdp, "Next");
      await waitFor(cdp, stageShows(name), 5_000, `${name} did not show`);
      assertEqual(
        await value(
          cdp,
          `window.__photoNotes.reads.slice(${reads}).includes(${JSON.stringify(name)})`,
        ),
        false,
        `${name} was read in its turn instead of shown from its decode ahead`,
      );
    }
  } finally {
    await removeInitScript(cdp, notes);
  }
}

/**
 * A sound the script waits for (`playAudio async` in the house, before its button Leave): its requests fail for a second
 * and a half, and it is heard without a notice (#8191); then none is ever answered, and after ten seconds, here a tenth
 * as long, the notice shows and the script goes on (#8567).
 */
export async function soundWithoutNetworkScenario(cdp, origin) {
  const notes = await addInitScript(
    cdp,
    `(() => {
      window.__heard = 0;
      const play = HTMLMediaElement.prototype.play;
      HTMLMediaElement.prototype.play = function () { if (!this.src.startsWith("data:")) this.addEventListener("playing", () => window.__heard++, { once: true }); return play.call(this); };
    })()`,
  );
  let answer;
  const off = cdp.on("Fetch.requestPaused", ({ requestId }) => answer(requestId));
  await cdp.call("Fetch.enable", { patterns: [{ urlPattern: "*/chime.wav*" }] });
  const leave = `[...document.querySelectorAll('[data-foreground-controls] button')].some((button) => button.textContent.trim() === 'Leave')`;
  const notice = `document.querySelector('[data-sonner-toast]')?.textContent.includes('A sound could not be played.') === true`;
  let seconds;
  const visit = async () => {
    await navigate(cdp, `${origin}/player/?package=house`);
    await waitFor(cdp, `!!document.querySelector('[data-session-activation] button')`);
    await physicalClick(cdp, "[data-session-activation] button");
    await waitFor(cdp, leave, 20_000, "The story did not go on after the sound");
  };
  try {
    let back = null;
    answer = (requestId) => {
      back ??= Date.now() + 1500;
      const call =
        Date.now() < back
          ? cdp.call("Fetch.failRequest", { requestId, errorReason: "InternetDisconnected" })
          : cdp.call("Fetch.continueRequest", { requestId });
      return call.catch(() => {});
    };
    await visit();
    await waitFor(cdp, "window.__heard > 0", 5_000, "The sound the network lost was not heard");
    assertEqual(await value(cdp, notice), false, "A sound that was heard got the notice");
    answer = () => {};
    seconds = await addInitScript(
      cdp,
      `{
        const setTimer = window.setTimeout;
        window.setTimeout = (handler, ms, ...rest) => setTimer(handler, ms === 1000 ? 100 : ms, ...rest);
      }`,
    );
    await visit();
    await waitFor(cdp, notice, 2_000, "No notice said that the sound could not be played");
  } finally {
    off();
    await cdp.call("Fetch.disable");
    if (seconds !== undefined) await removeInitScript(cdp, seconds);
    await removeInitScript(cdp, notes);
  }
}

/**
 * Photo vignette (`photo-vignette`): text under the vignette beside a wide Stage photo stays readable on the painted
 * background in both modes and contrasts: prose, inline code, colours, a link, a coloured speaker's bubble, and the
 * player's colour on the player's message, a plain answer and a form's summary. With the glyphs transparent, a
 * screenshot gives the background behind each line; the ink meets the authored-colour targets on every sampled pixel.
 */
export async function photoVignetteScenario(cdp, origin) {
  await setViewport(cdp, 1440, 900);
  // Points inside each line of authored text, clear of a code span's border, where the text is shown: not scrolled out
  // of the transcript, in its faded top edge or under the composer, whose box lets a point through to a row below it.
  const samples = `(() => { const scroller = document.querySelector('.transcript-scroll'); const view = scroller.getBoundingClientRect(); const fade = document.createElement('div'); fade.style.cssText = 'position: absolute; height: var(--transcript-top-fade, 0px)'; scroller.append(fade); const ceiling = view.top + fade.getBoundingClientRect().height; fade.remove(); const floor = Math.min(view.bottom, document.querySelector('.composer-container')?.getBoundingClientRect().top ?? Infinity); return [...document.querySelectorAll('.prose :is(span, a), :is(.message-speaker, .message-player) :is(span, a)')].filter((element) => !element.closest('[data-slot="message-header"], .sr-only') && [...element.childNodes].some((node) => node.nodeType === Node.TEXT_NODE && node.textContent.trim() !== '')).flatMap((element) => [...element.getClientRects()].flatMap((box) => [0, 1, 2].flatMap((row) => [0, 1, 2, 3, 4, 5].map((column) => ({ text: element.textContent.trim().slice(0, 24), ink: getComputedStyle(element).color, x: Math.round(box.left + 3 + ((box.width - 6) * column) / 5), y: Math.round(box.top + 3 + ((box.height - 6) * row) / 2) }))))).filter(({ x, y }, index, all) => { const hit = document.elementFromPoint(x, y); return y > ceiling && y < floor && hit !== null && hit.closest('.prose, .message-speaker, .message-player') !== null && hit.textContent.includes(all[index].text.slice(0, 4)); }); })()`;
  // Each kind of authored text, among them both inline code examples, is read where it is shown: a kind out of view is
  // scrolled into view, as a reader does, and read there, wherever the Playroom lays the conversation out.
  const kinds = [
    "Plain grey",
    "Grey code",
    "Inline grey",
    "Link",
    "Light prose",
    "Dark prose",
    "grey code",
    "Player message",
    "› Player answer",
    "name: Ada",
    "tea",
  ];
  const readable = async (label, enhanced) => {
    // Each reading starts at the latest rows, where a reader is after a turn; the player's rows above are scrolled to.
    if (await value(cdp, `!!document.querySelector('.return-to-latest')`)) {
      await physicalClick(cdp, ".return-to-latest");
      await waitFor(cdp, `!document.querySelector('.return-to-latest')`);
      await delay(300);
    }
    const unread = new Set(kinds);
    const scrolled = new Set();
    while (unread.size > 0) {
      const points = await value(cdp, samples);
      const shown = new Set(points.map(({ text }) => text).filter((text) => unread.has(text)));
      if (shown.size === 0) {
        const [next] = unread;
        if (scrolled.has(next)) throw new Error(`${label}: no visible sample of "${next}"`);
        scrolled.add(next);
        const find = `[...document.querySelectorAll('.prose :is(span, a), :is(.message-speaker, .message-player) :is(span, a)')].find((element) => element.textContent.trim().slice(0, 24) === ${JSON.stringify(next)})`;
        // A row the conversation does not draw while it is far out of view is drawn once the view is at the other
        // end: the player's rows are at the top, the rest at the bottom.
        await evaluate(
          cdp,
          `const view = document.querySelector('.transcript-scroll'); if (!${find}) view.scrollTop = view.scrollTop > (view.scrollHeight - view.clientHeight) / 2 ? 0 : view.scrollHeight;`,
        );
        await delay(300);
        await evaluate(cdp, `${find}?.scrollIntoView({ block: 'center' })`);
        await delay(300);
        continue;
      }
      await evaluate(
        cdp,
        `const style = document.createElement('style'); style.id = 'smoke-hidden-glyphs'; style.textContent = '.transcript-entry, .transcript-entry * { -webkit-text-fill-color: transparent !important; text-decoration-color: transparent !important; text-shadow: none !important; }'; document.head.append(style);`,
      );
      await delay(100);
      const shot = await screenshot(cdp);
      await evaluate(cdp, `document.getElementById('smoke-hidden-glyphs').remove();`);
      const painted = await pixelsAt(
        cdp,
        shot,
        points.map(({ x, y }) => [x, y]),
      );
      for (const [index, { text, ink, x, y }] of points.entries()) {
        const background = new Color(
          "srgb",
          painted[index].map((byte) => byte / 255),
        );
        const wcag = Color.contrast(background, ink, "WCAG21");
        const apca = Math.abs(Color.contrast(background, ink, "APCA"));
        const passes = enhanced
          ? wcag >= 7 && apca >= 55
          : apca >= 55 || (wcag >= 3.5 && apca >= 40);
        assertEqual(
          passes,
          true,
          `${label}: "${text}" at ${x},${y} on the painted background: WCAG ${wcag.toFixed(2)}, APCA ${apca.toFixed(1)}`,
        );
      }
      for (const text of shown) unread.delete(text);
    }
  };
  // The background fades to a new colour; the text is read once it has settled.
  const settled = `!Document.prototype.getAnimations.call(document).some((animation) => animation.playState === 'running' && animation.effect?.target?.matches?.('.player-viewport-canvas'))`;
  const switchMode = async (mode, holdMs = 0) => {
    // A main thread held right after the click's own handlers, as on a busy page: the fade's transitions start late.
    if (holdMs > 0)
      await evaluate(
        cdp,
        `window.addEventListener('click', () => { for (const until = performance.now() + ${holdMs}; performance.now() < until; ); }, { once: true });`,
      );
    await physicalClick(cdp, `[aria-label="Switch to ${mode} theme"]`);
    await waitFor(cdp, `document.documentElement.dataset.playerTheme === '${mode}'`);
    await waitFor(cdp, settled, 3_000, `The ${mode} colours did not settle`);
  };
  await navigate(cdp, `${origin}/player/?package=photo-vignette`);
  await waitFor(cdp, `!!document.querySelector('[data-session-activation] button')`);
  await physicalClick(cdp, "[data-session-activation] button");
  const offered = (label) =>
    `[...document.querySelectorAll('[data-foreground-controls] button')].some((button) => button.textContent.trim() === ${JSON.stringify(label)})`;
  await waitFor(cdp, offered("Player answer"));
  await clickLabelled(cdp, "Player answer", "[data-foreground-controls] button");
  await waitFor(cdp, offered("Send form"));
  await clickLabelled(cdp, "Send form", "[data-foreground-controls] button");
  await waitFor(cdp, offered("Done"));
  await waitFor(
    cdp,
    `document.documentElement.hasAttribute('data-photo-colour') && document.querySelectorAll('.prose').length === 3`,
    8_000,
    "The wide photo did not colour the Playroom",
  );
  await waitFor(cdp, settled, 3_000, "The photo's colours did not settle");
  await delay(300);
  await readable("Light, Standard", false);
  await switchMode("dark");
  await readable("Dark, Standard", false);
  await chooseContrast(cdp, "high");
  await readable("Dark, High", true);
  await switchMode("light");
  await readable("Light, High", true);
  await chooseContrast(cdp, "standard");
  // A frame late enough to start the fade's transitions after its timer once left the authored colours adapted to a
  // half-faded background for good (#2031); the colours must settle readable even then.
  await switchMode("dark", 250);
  await readable("Dark, Standard, after a late frame", false);
  // The mode is a stored preference: the scenarios after this one load at the default.
  await evaluate(cdp, `localStorage.removeItem("player-theme-mode");`);
}

// The colour of one point of the page as the screen shows it, from a one-pixel screenshot: the first pixel of a PNG's
// first row keeps its bytes under every row filter.
async function pixelAt(cdp, [x, y]) {
  const png = await screenshot(cdp, { clip: { x, y, width: 1, height: 1, scale: 1 } });
  const data = [];
  for (let at = 8; at < png.length; at += png.readUInt32BE(at) + 12)
    if (png.toString("ascii", at + 4, at + 8) === "IDAT")
      data.push(png.subarray(at + 8, at + 8 + png.readUInt32BE(at)));
  return [...inflateSync(Buffer.concat(data)).subarray(1, 4)];
}

/**
 * The Photo colour fade: the background alone fades, from the colour on screen, also when a photo comes during a fade.
 * A photo turn under Theme accent changes no root style and runs no `getAnimations`; a mode change also fades the
 * vignette and steps each control once; Off and reduced motion, even mid-fade, fade nothing. No control moves.
 */
export async function photoFadeBackgroundScenario(cdp, origin) {
  await setViewport(cdp, 392, 745);
  await navigate(cdp, `${origin}/player/?package=page-timed`);
  // The mode is a stored preference: the scenario leaves it as it found it.
  const startMode = await value(cdp, `document.documentElement.dataset.playerTheme`);
  try {
    // The scenario's own reads go past the Playroom's `getAnimations`, which a photo turn counts.
    const animations = `Document.prototype.getAnimations.call(document)`;
    const fades = `${animations}.filter((animation) => animation.effect?.pseudoElement === '::after' && animation.effect.target?.matches('.player-viewport-canvas'))`;
    const canvasColour = `getComputedStyle(document.querySelector('.player-viewport-canvas')).backgroundColor`;
    // The colour's bytes as the page paints a solid of it.
    const bytes = (colour) =>
      value(
        cdp,
        `(() => { const context = document.createElement('canvas').getContext('2d'); context.fillStyle = ${colour}; context.fillRect(0, 0, 1, 1); return [...context.getImageData(0, 0, 1, 1).data].slice(0, 3); })()`,
      );
    const apart = (first, second) =>
      Math.max(...first.map((byte, index) => Math.abs(byte - second[index])));
    // Two animation frames, so that what was set is on screen.
    const frames = () =>
      evaluate(
        cdp,
        `return new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));`,
      );
    const offered = (label) =>
      `[...document.querySelectorAll('[data-foreground-controls] button')].some((button) => button.textContent.trim() === ${JSON.stringify(label)})`;
    const press = async (label) => {
      await waitFor(cdp, offered(label));
      await clickLabelled(cdp, label, "[data-foreground-controls] button");
    };
    // The Playroom's reads of the canvas's computed style: a photo turn that interrupts no fade makes none.
    await evaluate(
      cdp,
      `window.__canvasReads = 0; const read = window.getComputedStyle; window.getComputedStyle = function (element, ...rest) { if (element?.matches?.('.player-viewport-canvas')) window.__canvasReads += 1; return read.call(this, element, ...rest); };`,
    );
    const readsSince = async (name) => {
      assertEqual(await value(cdp, `window.__canvasReads`), 0, `${name} read the canvas's style`);
    };
    const zeroReads = () => evaluate(cdp, `window.__canvasReads = 0;`);
    // Asked before the action that starts a fade: the page itself holds it, at the first frame in which each of `parts`,
    // `[animations, count]`, gives its count, at `time` where given. A fade ends within 0.6 s, before a busy worker
    // looks again (#9412).
    const holdNext = (parts, time) =>
      evaluate(
        cdp,
        `const until = performance.now() + 8_000;
        window.__heldFade = new Promise((resolve) => {
          const look = () => {
            const parts = [${parts.map(([animations, count]) => `[${animations}, ${count}]`).join(", ")}];
            const running = parts.every(([animations, count]) => animations.length === count);
            if (!running && performance.now() < until) return requestAnimationFrame(look);
            for (const animation of parts.flatMap(([animations]) => animations)) { animation.pause(); ${time === undefined ? "" : `animation.currentTime = ${time};`} }
            resolve(running);
          };
          requestAnimationFrame(look);
        });`,
      );
    const heldFade = async (failure) => {
      if (!(await evaluate(cdp, `return window.__heldFade;`))) throw new Error(failure);
    };
    await waitFor(cdp, `!!document.querySelector('[data-session-activation] button')`);
    await physicalClick(cdp, "[data-session-activation] button");
    await waitFor(
      cdp,
      `document.documentElement.hasAttribute('data-photo-colour') && ${fades}.length === 0`,
    );
    await readsSince("The first photo's turn");
    // The vignette over the canvas changes with the photo's box; without it a point shows the canvas's colour alone.
    await evaluate(
      cdp,
      `document.head.append(Object.assign(document.createElement('style'), { id: 'smoke-no-vignette', textContent: '.player-viewport-vignette { display: none !important; }' }));`,
    );
    // A point that shows the canvas: in no image, and painted in the canvas's colour at rest.
    const candidates = await value(
      cdp,
      `(() => { const { innerWidth: width, innerHeight: height } = window; return [[2, 0.3], [width - 3, 0.3], [2, 0.5], [width - 3, 0.5], [2, 0.75], [width - 3, 0.75]].map(([x, share]) => [x, Math.round(height * share)]).filter(([x, y]) => !document.elementsFromPoint(x, y).some((element) => element.matches('img, video'))); })()`,
    );
    let point;
    const rest = await bytes(canvasColour);
    for (const candidate of candidates)
      if (apart(await pixelAt(cdp, candidate), rest) <= 1) {
        point = candidate;
        break;
      }
    if (point === undefined)
      throw new Error(`No point shows the canvas's colour: ${JSON.stringify(candidates)}`);

    // A photo turn, its fade held 120 ms in.
    await press("Left");
    // Send, an opaque control: the layer fades under the Playroom, so Send shows the same during the fade.
    const send = await value(
      cdp,
      `(() => { const box = document.querySelector('.composer-send').getBoundingClientRect(); return [Math.round(box.left + box.width / 2), Math.round(box.top + box.height / 2)]; })()`,
    );
    const sendAtRest = await pixelAt(cdp, send);
    await zeroReads();
    await waitFor(cdp, offered("Near"));
    await holdNext([[fades, 1]], 120);
    await press("Near");
    await heldFade("The photo turn started no fade of the canvas");
    await readsSince("A settled photo turn");
    await frames();
    const held = await pixelAt(cdp, point);
    const target = await bytes(canvasColour);
    assertEqual(
      apart(held, rest) > 4 && apart(held, target) > 4,
      true,
      `The held fade showed ${held}, not between ${rest} and ${target}`,
    );
    const sendHeld = await pixelAt(cdp, send);
    assertEqual(
      apart(sendHeld, sendAtRest) <= 2,
      true,
      `Send showed ${sendHeld} during the fade, ${sendAtRest} before it`,
    );
    // The next photo, while that fade is held: its fade's first frame is the frame on screen.
    await press("Next");
    await press("Left");
    await waitFor(cdp, offered("Near"));
    await holdNext([[`${fades}.filter((fade) => fade.playState === 'running')`, 1]], 0);
    await press("Near");
    await heldFade("The next photo started no fade");
    await frames();
    assertEqual(await value(cdp, `${fades}.length`), 1, "The interrupted fade was not replaced");
    const first = await pixelAt(cdp, point);
    assertEqual(
      apart(first, held) <= 2,
      true,
      `The next fade started at ${first}, after ${held} on screen`,
    );
    await evaluate(cdp, `${fades}[0].play();`);
    await waitFor(cdp, `${fades}.length === 0`, 3_000, "The next fade did not end");
    assertEqual(
      apart(await pixelAt(cdp, point), await bytes(canvasColour)) <= 1,
      true,
      "The canvas did not land on its colour",
    );
    await evaluate(cdp, `document.getElementById('smoke-no-vignette').remove();`);

    const stay = [".player-top-bar-actions", "[data-composer-input]", "[data-theme-mode-control]"];
    const rootStyle = `JSON.stringify([...document.documentElement.style].map((name) => [name, document.documentElement.style.getPropertyValue(name)]))`;
    await evaluate(
      cdp,
      `window.__canvasBefore = ${canvasColour}; window.__rootBefore = ${rootStyle};
      window.__flushes = 0; document.getAnimations = () => { window.__flushes += 1; return ${animations}; };`,
    );
    await press("Next");
    await press("Left");
    await layoutWindow(cdp, {
      name: "a photo turn under the background-only fade",
      stay,
      action: () => clickLabelled(cdp, "Near", "[data-foreground-controls] button"),
      reached: {
        fading: `${fades}.length === 1`,
        landed: `${fades}.length === 0 && ${canvasColour} !== window.__canvasBefore`,
      },
    });
    await evaluate(cdp, `delete document.getAnimations;`);
    assertEqual(await value(cdp, `window.__flushes`), 0, "A photo turn ran getAnimations");
    assertEqual(
      await value(cdp, `${rootStyle} === window.__rootBefore`),
      true,
      "A photo turn changed the root's style",
    );
    await press("Next");
    await waitFor(cdp, offered("Left"));
    const mode = await value(cdp, `document.documentElement.dataset.playerTheme`);
    await layoutWindow(cdp, {
      name: "a mode change under the background-only fade",
      stay: [...stay, "[data-foreground-controls]"],
      action: () => physicalClick(cdp, "[data-theme-mode-control]"),
      reached: {
        fading: `document.documentElement.dataset.playerTheme !== '${mode}' && ${fades}.length === 1 && ${animations}.some((animation) => animation.transitionProperty === '--photo-edge')`,
        landed: `document.documentElement.dataset.playerTheme !== '${mode}' && ${fades}.length === 0`,
      },
    });
    // A mode change steps every control once: no control's own colour transition runs two frames after it.
    const easing = `${animations}.filter((animation) => animation instanceof CSSTransition && /(^|-)color$|^(fill|stroke|box-shadow)$/.test(animation.transitionProperty)).length`;
    await physicalClick(cdp, "[data-theme-mode-control]");
    await waitFor(cdp, `document.documentElement.dataset.playerTheme === '${mode}'`);
    assertEqual(await frames().then(() => value(cdp, easing)), 0, "A control eased a mode change");
    await physicalClick(cdp, "[data-theme-mode-control]");
    await waitFor(
      cdp,
      `document.documentElement.dataset.playerTheme !== '${mode}' && ${fades}.length === 0`,
      3_000,
    );
    await cdp.call("Emulation.setEmulatedMedia", {
      features: [{ name: "prefers-reduced-motion", value: "reduce" }],
    });
    await physicalClick(cdp, "[data-theme-mode-control]");
    await waitFor(cdp, `document.documentElement.dataset.playerTheme === '${mode}'`);
    assertEqual(
      await frames().then(() => value(cdp, `${fades}.length`)),
      0,
      "A mode change faded the canvas under reduced motion",
    );

    // Live switches, in the A/B tests panel beside the Playroom: Off and reduced motion during a fade.
    await cdp.call("Emulation.setEmulatedMedia", {
      features: [{ name: "prefers-reduced-motion", value: "" }],
    });
    await setViewport(cdp, 1280, 800);
    const radio = (test, choice) => `[data-ab-test="${test}"] input[value="${choice}"]`;
    const abTests = '[data-tools-focus="launcher:A/B tests"]';
    // The sidebar the phone width closed stays closed.
    if (!(await value(cdp, visible(abTests))))
      await physicalClick(cdp, "[data-player-top-bar] [data-sidebar=trigger]");
    await physicalClick(cdp, abTests);
    await waitFor(cdp, visible(radio("photo-fade-time", "0.6s")));
    await physicalClick(cdp, radio("photo-fade-time", "0.6s"));
    // The vignette's two transitions: its edge colour on the canvas and its opacity on its own element.
    const vignette = `${animations}.filter((animation) => animation instanceof CSSTransition && animation.effect.target?.matches?.('.player-viewport-canvas, .player-viewport-vignette') && ['--photo-edge', 'opacity'].includes(animation.transitionProperty))`;
    for (const [still, unset, name] of [
      [
        () => physicalClick(cdp, radio("photo-fade-time", "off")),
        () => physicalClick(cdp, radio("photo-fade-time", "0.6s")),
        "Off",
      ],
      [
        () =>
          cdp.call("Emulation.setEmulatedMedia", {
            features: [{ name: "prefers-reduced-motion", value: "reduce" }],
          }),
        () =>
          cdp.call("Emulation.setEmulatedMedia", {
            features: [{ name: "prefers-reduced-motion", value: "" }],
          }),
        "Reduced motion",
      ],
    ]) {
      await holdNext([
        [fades, 1],
        [vignette, 2],
      ]);
      await physicalClick(cdp, "[data-theme-mode-control]");
      await heldFade(`A mode change before ${name} did not fade the canvas and its vignette`);
      await still();
      assertEqual(
        await frames().then(() =>
          value(cdp, `JSON.stringify([${fades}.length, ${vignette}.length])`),
        ),
        "[0,0]",
        `${name} chosen during the fade left the layer's fade or the vignette's running`,
      );
      await unset();
    }
    // A settled photo turn at 0.6 s, Off and with reduced motion reads no style either.
    const shown = `document.querySelector('img.stage-media:not([data-stage-preview])')?.getAttribute('src')`;
    for (const [set, unset, name] of [
      [() => undefined, () => undefined, "0.6 s"],
      [
        () => physicalClick(cdp, radio("photo-fade-time", "off")),
        () => physicalClick(cdp, radio("photo-fade-time", "0.6s")),
        "Off",
      ],
      [
        () =>
          cdp.call("Emulation.setEmulatedMedia", {
            features: [{ name: "prefers-reduced-motion", value: "reduce" }],
          }),
        () =>
          cdp.call("Emulation.setEmulatedMedia", {
            features: [{ name: "prefers-reduced-motion", value: "" }],
          }),
        "Reduced motion",
      ],
    ]) {
      await set();
      if (await value(cdp, offered("Next"))) await press("Next");
      await press("Left");
      const before = await value(cdp, shown);
      await waitFor(cdp, `${fades}.length === 0`, 3_000);
      await zeroReads();
      await press("Near");
      await waitFor(cdp, `${shown} !== ${JSON.stringify(before)} && ${fades}.length === 0`, 8_000);
      await frames();
      await readsSince(`A settled photo turn at ${name}`);
      await unset();
    }
  } finally {
    await cdp.call("Emulation.setEmulatedMedia", {
      features: [{ name: "prefers-reduced-motion", value: "" }],
    });
    await evaluate(cdp, `localStorage.removeItem("player-photo-fade-time");`);
    if ((await value(cdp, `document.documentElement.dataset.playerTheme`)) !== startMode)
      await physicalClick(cdp, "[data-theme-mode-control]");
  }
}

/**
 * Leaving each A/B choice: every option of every test the A/B tests panel offers, read from the panel, chosen and its
 * default chosen again, leaves the root's and the canvas's attributes and inline properties, and every
 * choice, the top bar's actions and the composer as painted, as on a fresh page at the defaults (#6860; the writers:
 * `player/vue/src/README.md`). Left out: the photo family's share (a number).
 */
export async function abChoicesLeaveScenario(cdp, origin) {
  await setViewport(cdp, 1280, 800);
  // A fresh page at the defaults; the storage as it was afterwards.
  const kept = await value(cdp, `JSON.stringify(Object.entries(localStorage))`).catch(() => "[]");
  const fresh = await addInitScript(cdp, `localStorage.clear();`);
  try {
    await navigate(cdp, `${origin}/player/?package=page-timed`);
  } finally {
    await removeInitScript(cdp, fresh);
  }
  try {
    await waitFor(cdp, `!!document.querySelector('[data-session-activation] button')`);
    await physicalClick(cdp, "[data-session-activation] button");
    await waitFor(cdp, `document.documentElement.hasAttribute('data-photo-colour')`);
    const abTests = '[data-tools-focus="launcher:A/B tests"]';
    if (!(await value(cdp, visible(abTests))))
      await physicalClick(cdp, "[data-player-top-bar] [data-sidebar=trigger]");
    await physicalClick(cdp, abTests);
    await waitFor(
      cdp,
      `!!document.querySelector('[data-ab-test] input[type=radio], [data-ab-test] select')`,
    );
    // Each test with its options and its default, as the panel shows them.
    const tests = await value(
      cdp,
      `[...document.querySelectorAll('[data-ab-test]')].map((test) => { const select = test.querySelector('select'); const radios = [...test.querySelectorAll('input[type=radio]')]; return { test: test.dataset.abTest, select: !!select, options: select ? [...select.options].map((option) => option.value) : radios.map((radio) => radio.value), chosen: select ? select.value : radios.find((radio) => radio.checked)?.value }; })`,
    );
    const choose = async ({ test, select }, option) => {
      const selector = select
        ? `[data-ab-test="${test}"] select`
        : `[data-ab-test="${test}"] input[value="${option}"]`;
      await evaluate(
        cdp,
        `document.querySelector(${JSON.stringify(selector)}).scrollIntoView({ block: "center" });`,
      );
      if (select) await chooseOption(cdp, selector, option);
      else await physicalClick(cdp, selector);
      const took = select
        ? `document.querySelector(${JSON.stringify(selector)}).value === ${JSON.stringify(option)}`
        : `document.querySelector(${JSON.stringify(selector)}).checked`;
      await waitFor(cdp, took, 3_000, `The panel did not take ${test} ${option}`);
    };
    // At rest: no fade, then two frames.
    const settled = async () => {
      await waitFor(
        cdp,
        `Document.prototype.getAnimations.call(document).every((animation) => animation.playState !== 'running')`,
        5_000,
      );
      await evaluate(
        cdp,
        `return new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));`,
      );
    };
    // The root and the canvas as written, with each property's priority; and every choice, the top bar's actions and
    // their buttons, and the composer's bar as painted.
    const painted = [
      "[data-foreground-controls] button",
      ".player-top-bar-actions",
      ".player-top-bar-actions button",
      ".conversation-glass",
    ];
    const missing = await value(
      cdp,
      `${JSON.stringify(painted)}.filter((selector) => !document.querySelector(selector))`,
    );
    assertEqual(missing.join(", "), "", "The guard's controls are not on the page");
    const controls = `${JSON.stringify(painted)}.map((selector) => [...document.querySelectorAll(selector)].map((element) => { const style = getComputedStyle(element); return [style.backgroundColor, style.backgroundImage, style.color, style.borderColor]; }))`;
    const state = `JSON.stringify([[document.documentElement, document.querySelector('.player-viewport-canvas')].map((element) => [[...element.attributes].filter((attribute) => attribute.name !== 'style').map((attribute) => [attribute.name, attribute.value]).sort(), [...element.style].sort().map((name) => [name, element.style.getPropertyValue(name), element.style.getPropertyPriority(name)])]), ${controls}])`;
    await settled();
    const start = await value(cdp, state);
    const left = [];
    let played = 0;
    for (const each of tests)
      for (const option of each.options) {
        if (option === each.chosen) continue;
        await choose(each, option);
        await settled();
        await choose(each, each.chosen);
        await settled();
        played += 1;
        if ((await value(cdp, state)) !== start) left.push(`${each.test} ${option}`);
      }
    if (played < tests.length)
      throw new Error(`The panel offered ${played} choices over ${tests.length} tests`);
    assertEqual(
      left.join(", "),
      "",
      "Leaving these A/B choices (and the ones after a first) left the root, the canvas or a control otherwise than at the defaults",
    );
  } finally {
    await evaluate(
      cdp,
      `localStorage.clear(); for (const [key, entry] of ${kept}) localStorage.setItem(key, entry);`,
    );
  }
}

export async function cameraScenario(cdp, origin) {
  const url = `${origin}/player/?dev&scenario=camera`;
  const start = async () => {
    await navigate(cdp, url);
    await waitFor(cdp, `!!document.querySelector('[data-session-activation] button')`);
    await physicalClick(cdp, "[data-session-activation] button");
  };
  const takeNewPhoto = () => clickLabelled(cdp, "Take another, Mistress");
  const savedPhoto = async () =>
    (await savedValues(cdp, "development-camera"))["camera.photo"] ?? null;
  /** The saved reference once a keep of the session stored another than `before`. */
  const nextPhoto = async (before) => {
    let seen = null;
    await waitUntil(
      cdp,
      async () => (seen = await savedPhoto()) !== before,
      10_000,
      "The photo reference was not saved",
    );
    return seen;
  };
  const storedPhotos = () =>
    evaluate(
      cdp,
      `return new Promise((resolve, reject) => {
        const request = indexedDB.open('teasescript-saved-media');
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const database = request.result;
          const store = database.objectStoreNames[0];
          const keys = database.transaction(store).objectStore(store).getAllKeys();
          // Only this scenario's scope: other scenarios may keep saved photos of their own.
          keys.onsuccess = () => { database.close(); resolve(keys.result.filter(([namespace]) => namespace === 'development-camera').map(([, reference]) => reference)); };
        };
      })`,
    );

  await cdp.call("Browser.setPermission", {
    origin,
    permission: { name: "camera" },
    setting: "granted",
  });
  await start();
  await waitFor(cdp, `document.body.innerText.includes('Got you. That one is mine now.')`);
  await waitFor(cdp, `${capturedImages} === 1`, 8_000, "The camera's photo did not show");
  const first = await nextPhoto(null);
  assertEqual(String(first).startsWith("captured-media:"), true, "The photo reference was saved");
  assertEqual((await storedPhotos()).includes(first), true, "The saved photo was stored durably");

  // A new run loads the saved reference and shows the same stored photo.
  await start();
  await waitFor(cdp, `document.body.innerText.includes('Look what I kept from last time.')`);
  await waitFor(
    cdp,
    `${capturedImages} === 1`,
    8_000,
    "The saved photo did not resolve in a new run",
  );
  await takeNewPhoto();
  await waitFor(cdp, `document.body.innerText.includes('Got you. That one is mine now.')`);
  const second = await nextPhoto(first);
  assertEqual(String(second).startsWith("captured-media:"), true, "The new photo was saved");

  // The next mount reclaims the replaced photo, which no saved value references.
  await navigate(cdp, url);
  await waitUntil(
    cdp,
    async () => JSON.stringify(await storedPhotos()) === JSON.stringify([second]),
    8_000,
    "The replaced photo was not reclaimed",
  );

  await cdp.call("Browser.setPermission", {
    origin,
    permission: { name: "camera" },
    setting: "denied",
  });
  await start();
  await waitFor(cdp, `document.body.innerText.includes('Look what I kept from last time.')`);
  await takeNewPhoto();
  await waitFor(
    cdp,
    `document.body.innerText.includes('No camera? Then you stay unseen, for now. We go on without a photo.')`,
  );
  assertEqual(await savedPhoto(), second, "A denied camera replaced the saved photo");

  // A forged reference in saved data is ordinary text: it resolves to no photo, and the script continues.
  await evaluate(
    cdp,
    `return new Promise((resolve, reject) => {
      const opening = indexedDB.open('teasescript-kept-sessions');
      opening.onerror = () => reject(opening.error);
      opening.onsuccess = () => {
        const writing = opening.result.transaction('values', 'readwrite');
        writing.objectStore('values').put('{"v":1,"value":"captured-media:00000000-0000-4000-8000-000000000000:1"}', ['development-camera', 'camera.photo']);
        writing.oncomplete = () => { opening.result.close(); resolve(); };
        writing.onabort = () => { opening.result.close(); reject(writing.error); };
      };
    })`,
  );
  await start();
  await waitFor(cdp, `document.body.innerText.includes('Look what I kept from last time.')`);
  await delay(500);
  assertEqual(await value(cdp, capturedImages), 0, "A forged reference resolved to a photo");
  await takeNewPhoto();
  await waitFor(
    cdp,
    `document.body.innerText.includes('No camera? Then you stay unseen, for now. We go on without a photo.')`,
  );
  await cdp.call("Browser.resetPermissions");
}

// On a phone-sized screen the camera view's controls take real clicks in the window and over the Stage, whose top lies
// under the Playroom's top controls: the mirror button flips the picture, and the switch opens the other fake camera. A
// camera that stops delivering frames opens again.
export async function viewfinderScenario(cdp, origin) {
  const video = (view) => `document.querySelector('${view} [data-viewfinder] video')`;
  const playing = (view) => `${video(view)}?.readyState >= 2 && !${video(view)}.paused`;
  const mirrored = (view) => `${video(view)}?.classList.contains('viewfinder-mirrored')`;
  const camera = (view) => `${video(view)}?.srcObject?.getVideoTracks()[0]?.getSettings().deviceId`;
  const flips = async (view) => {
    const before = await value(cdp, mirrored(view));
    await physicalClick(cdp, `${view} [data-viewfinder-mirror]`);
    await waitFor(
      cdp,
      `${mirrored(view)} === ${!before}`,
      2_000,
      `A click on the mirror button in ${view} did not flip the picture`,
    );
  };
  await cdp.call("Browser.setPermission", {
    origin,
    permission: { name: "camera" },
    setting: "granted",
  });
  await setViewport(cdp, 390, 844);
  await navigate(cdp, `${origin}/player/?dev&scenario=viewfinder`);
  await waitFor(cdp, `!!document.querySelector('[data-session-activation] button')`);
  await physicalClick(cdp, "[data-session-activation] button");
  await waitFor(cdp, playing("[data-floating-viewfinder]"));
  await flips("[data-floating-viewfinder]");
  await clickLabelled(cdp, "I'm ready, Mistress");
  await waitFor(cdp, `document.body.innerText.includes("There you are. I'll keep that one.")`);
  await clickLabelled(cdp, "Put me on your Stage");
  await waitFor(cdp, playing("[data-stage-camera]"));
  await flips("[data-stage-camera]");
  await waitFor(
    cdp,
    `!!document.querySelector('[data-stage-camera] [data-viewfinder-switch]')`,
    4_000,
    "Two cameras offered no camera switch",
  );
  const before = await value(cdp, camera("[data-stage-camera]"));
  await physicalClick(cdp, "[data-stage-camera] [data-viewfinder-switch]");
  await waitFor(
    cdp,
    `${playing("[data-stage-camera]")} && ${camera("[data-stage-camera]")} !== ${JSON.stringify(before)}`,
    8_000,
    "The camera switch did not open the other camera",
  );
  // A camera whose frames stop, as when another app took it while the browser was in the background, opens again.
  const track = `${video("[data-stage-camera]")}?.srcObject?.getVideoTracks()[0]`;
  const stopped = await evaluate(cdp, `const track = ${track}; track.stop(); return track.id;`);
  await waitFor(
    cdp,
    `${playing("[data-stage-camera]")} && ${track}?.readyState === 'live' && ${track}.id !== ${JSON.stringify(stopped)}`,
    10_000,
    "A camera whose frames stopped did not open again",
  );
  await selfTimerReads(cdp, origin);
  await cdp.call("Browser.resetPermissions");
}

/**
 * The self-timer's count reads over a black and over a white picture (#8037): late in a second, some of the number
 * stands at a contrast of 3 or more to the picture, WCAG's figure for large text. A copy held still beside the running
 * count is pictured, so that no number changes meanwhile.
 */
async function selfTimerReads(cdp, origin) {
  await navigate(cdp, `${origin}/player/?package=kept-photo`);
  await waitFor(cdp, `!!document.querySelector('[data-session-activation] button')`);
  await physicalClick(cdp, "[data-session-activation] button");
  await pressForeground(cdp, "Open camera");
  await waitFor(cdp, `document.querySelector('[data-stage-camera] video')?.readyState >= 2`);
  await pressForeground(cdp, "Self-timer (5 s)");
  await waitFor(cdp, `!!document.querySelector('[data-image-capture-countdown]')`);
  const box = await evaluate(
    cdp,
    `const count = document.querySelector('.image-capture-countdown');
    const copy = count.cloneNode(true);
    count.after(copy);
    count.style.visibility = 'hidden';
    for (const animation of copy.firstElementChild.getAnimations()) { animation.pause(); animation.currentTime = 900; }
    const { left, top, width, height } = copy.firstElementChild.getBoundingClientRect();
    return { x: left, y: top, width, height, scale: 1 };`,
  );
  // The grey bytes at a contrast of 3 to black (0.1 relative luminance) and to white (0.3).
  for (const [picture, filter, reads] of [
    ["black", "brightness(0)", (byte) => byte >= 89],
    ["white", "brightness(0) invert(1)", (byte) => byte <= 149],
  ]) {
    await value(
      cdp,
      `(document.querySelector('[data-stage-camera] video').style.filter = '${filter}', 0)`,
    );
    const { rgba } = readPng(await screenshot(cdp, { clip: box }));
    let read = 0;
    for (let at = 0; at < rgba.length; at += 4)
      if ([rgba[at], rgba[at + 1], rgba[at + 2]].every(reads)) read++;
    const share = read / (rgba.length / 4);
    if (share < 0.02)
      throw new Error(
        `The self-timer's count cannot be read over a ${picture} picture: ${(share * 100).toFixed(1)} % of its box stands out`,
      );
  }
}

// On a package address of the development server the built Playroom grants itself the camera. With fake capture
// configured, the `capture` package reaches the end dialog and reports a photo reference, played by generated code.
export async function packageCameraScenario(cdp, generated) {
  const start = async (url) => {
    await navigate(cdp, url);
    await waitFor(cdp, `!!document.querySelector('[data-session-activation] button')`);
    await physicalClick(cdp, "[data-session-activation] button");
  };
  await cdp.call("Browser.setPermission", {
    origin: generated,
    permission: { name: "camera" },
    setting: "granted",
  });
  try {
    await start(`${generated}/player/?package=capture`);
    await waitFor(
      cdp,
      `!!document.querySelector('[data-session-end-dialog]')`,
      15_000,
      "capture did not take its photos to its end",
    );
    assertEqual(
      await value(
        cdp,
        `/captured-media:[0-9a-f-]{36}:[1-9][0-9]*$/u.test(document.querySelector('.transcript-entry')?.textContent.trim() ?? '')`,
      ),
      true,
      "capture said no photo",
    );
  } finally {
    await cdp.call("Browser.resetPermissions");
  }
}
