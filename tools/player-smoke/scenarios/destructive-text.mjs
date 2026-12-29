// The Playroom browser smoke's destructive text (#4674), on a lock dialog's refusal and the stop dialog's marked
// expression, settled: each glyph pixel where a copy of the text laid out by `LAYOUT` alone places it paints as that
// copy in the written text colour on the written backing, and the two colours read at the text target by WCAG 2.1.

// A property outside `LAYOUT` that lays the text out otherwise fails the scenario; add it there if the change is meant.
// Not claimed: the other places destructive text shows, a colour transition, a display other than 8-bit sRGB, and
// glyphs a stylesheet rule hides on the copy as on the text (by tag or descendant, or `::first-letter`).
import { join } from "node:path";
import { writeFile } from "node:fs/promises";
import {
  evaluate,
  navigate,
  openPicker,
  physicalClick,
  screenshot,
  setInputFiles,
  setViewport,
  solidPng,
  typeInto,
  useImage,
  value,
  visible,
  waitFor,
} from "../driver.mjs";

const PLACES = [
  {
    name: "the lock dialog's refused public key",
    text: "[data-lock-public-keys-hint]",
    backing: "surface-floating",
    async reach(cdp) {
      await waitFor(
        cdp,
        `!!document.querySelector('[data-lock-dialog="lock"]')`,
        15_000,
        "the lock dialog",
      );
      await typeInto(cdp, "[data-lock-public-keys]", "not a key");
      await evaluate(cdp, "document.querySelector('[data-lock-public-keys]').blur()");
      await waitFor(
        cdp,
        "document.querySelector('[data-lock-public-keys-hint]')?.textContent.trim() !== ''",
        4_000,
        "the refusal",
      );
    },
    package: "public-keys",
  },
  {
    name: "the stop dialog's marked expression",
    text: "[data-session-error-failing]",
    backing: "accent-tint",
    async reach(cdp, picture) {
      await waitFor(
        cdp,
        "document.querySelector('[data-composer-input]')?.placeholder === 'Your name'",
      );
      await typeInto(cdp, "[data-composer-input]", "Ada");
      await physicalClick(cdp, ".composer-send");
      await waitFor(cdp, visible("[data-composer-attach]"), 8_000, "the image request");
      await openPicker(cdp);
      await setInputFiles(cdp, "[data-composer-file]", [picture]);
      await useImage(cdp);
      await waitFor(
        cdp,
        "!!document.querySelector('[data-session-error-technical-toggle]')",
        8_000,
        "the stop",
      );
      await physicalClick(cdp, "[data-session-error-technical-toggle]");
      await waitFor(
        cdp,
        "!!document.querySelector('[data-session-error-failing]')",
        4_000,
        "the marked line",
      );
    },
    package: "debug-failure",
  },
];

const [LOCK, STOP] = PLACES;
const RUNS = [
  { place: LOCK, theme: { mode: "dark", contrast: "high" } },
  { place: STOP, theme: { mode: "light", contrast: "standard" } },
  { place: STOP, theme: { mode: "light", contrast: "high" } },
];

// WCAG 2.1's contrast of two sRGB byte triples (https://www.w3.org/TR/WCAG21/#dfn-relative-luminance).
function wcag(first, second) {
  const luminance = (bytes) =>
    bytes
      .map((byte) => byte / 255)
      .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
      .reduce((sum, c, index) => sum + c * [0.2126, 0.7152, 0.0722][index], 0);
  const [lighter, darker] = [luminance(first), luminance(second)].sort((a, b) => b - a);
  return (lighter + 0.05) / (darker + 0.05);
}

// The bytes of a written `color(srgb …)` or `rgb()` theme variable; anything else is refused.
function bytesOf(css, what) {
  const srgb = /^color\(srgb ([\d.]+) ([\d.]+) ([\d.]+)\)$/u.exec(css);
  const rgb = /^rgb\((\d+(?:\.\d+)?),? (\d+(?:\.\d+)?),? (\d+(?:\.\d+)?)(?: \/ 1)?\)$/u.exec(css);
  if (srgb) return srgb.slice(1).map((component) => Math.round(Number(component) * 255));
  if (rgb) return rgb.slice(1).map((component) => Math.round(Number(component)));
  throw new Error(`${what} is not written as sRGB bytes: ${css}`);
}

// Each pixel of the PNG `png` as "r,g,b", in order, decoded by the page's canvas.
async function pixels(cdp, png) {
  return evaluate(
    cdp,
    `return (async () => {
      const image = new Image();
      image.src = "data:image/png;base64,${png.toString("base64")}";
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = image.width;
      canvas.height = image.height;
      const context = canvas.getContext("2d");
      context.drawImage(image, 0, 0);
      const data = context.getImageData(0, 0, image.width, image.height).data;
      const all = [];
      for (let index = 0; index < data.length; index += 4)
        all.push(data[index] + "," + data[index + 1] + "," + data[index + 2]);
      return all;
    })()`,
  );
}

// The text's glyphs left out, without their decoration (the stop mark's wavy underline), over the page as it is.
const BARE_STYLE = `[data-destructive-text-bare], [data-destructive-text-bare] * { transition: none !important;
  color: transparent !important; -webkit-text-fill-color: transparent !important;
  text-decoration-color: transparent !important; }`;

// The text's box as painted, its glyphs left out (`bare`) or as they are.
async function capture(cdp, selector, clip, bare) {
  await evaluate(
    cdp,
    `document.querySelector('${selector}').toggleAttribute('data-destructive-text-bare', ${bare});
    return new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));`,
  );
  return pixels(cdp, await screenshot(cdp, { clip }));
}

// What lays text out in normal flow, block and inline boxes, the copy below takes from the text; nothing that paints.
const LAYOUT = [
  "display",
  "box-sizing",
  "width",
  "height",
  "min-width",
  "min-height",
  "max-width",
  "max-height",
  "position",
  "top",
  "right",
  "bottom",
  "left",
  "float",
  "clear",
  "vertical-align",
  "margin-top",
  "margin-right",
  "margin-bottom",
  "margin-left",
  "padding-top",
  "padding-right",
  "padding-bottom",
  "padding-left",
  "border-top-width",
  "border-right-width",
  "border-bottom-width",
  "border-left-width",
  "border-top-style",
  "border-right-style",
  "border-bottom-style",
  "border-left-style",
  "font-family",
  "font-size",
  "font-style",
  "font-weight",
  "font-stretch",
  "font-variant",
  "font-feature-settings",
  "font-variation-settings",
  "font-kerning",
  "font-optical-sizing",
  "font-size-adjust",
  "font-synthesis",
  "line-height",
  "letter-spacing",
  "word-spacing",
  "white-space-collapse",
  "text-wrap-mode",
  "word-break",
  "overflow-wrap",
  "line-break",
  "hyphens",
  "text-align",
  "text-align-last",
  "text-indent",
  "text-transform",
  "tab-size",
  "direction",
  "unicode-bidi",
  "writing-mode",
  "text-orientation",
  "text-rendering",
  "-webkit-font-smoothing",
];
const LAYOUT_HINT =
  "If the text's layout changed on purpose, the property that changed it belongs in LAYOUT (destructive-text.mjs).";

// A copy of the text in the top layer at its place, which nothing on the page covers or clips and no attribute rule
// reaches: each element's `LAYOUT` over dropped attributes, no paint but glyphs, those in `ink` over `ground`, its
// first text run's box moved onto the text's. Its box as painted, as `capture`; `null` removes the copy.
async function captureCopy(cdp, selector, clip, ink, ground) {
  await evaluate(
    cdp,
    `const run = (root) => { const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) if (walker.currentNode.textContent.trim()) {
        const range = document.createRange(); range.selectNodeContents(walker.currentNode); return range.getClientRects()[0]; } };
    let host = document.querySelector('[data-destructive-text-copy]');
    if (${JSON.stringify(ink)} === null) { host?.remove(); return; }
    if (!host) {
      const text = document.querySelector('${selector}');
      host = document.createElement('div');
      host.dataset.destructiveTextCopy = '';
      host.popover = 'manual';
      host.style.cssText = 'position:fixed;inset:0;width:100vw;height:100vh;margin:0;padding:0;border:0;overflow:visible;pointer-events:none';
      const style = document.createElement('style');
      style.textContent = '[data-destructive-text-copy] *::before, [data-destructive-text-copy] *::after { display: none !important; }';
      host.append(style);
      const copy = text.cloneNode(true);
      const nodes = [[text, copy], ...[...text.querySelectorAll('*')].map((node, index) => [node, copy.querySelectorAll('*')[index]])];
      for (const [from, to] of nodes) {
        const computed = getComputedStyle(from);
        for (const attribute of [...to.attributes]) to.removeAttribute(attribute.name);
        for (const name of ${JSON.stringify(LAYOUT)}) to.style.setProperty(name, computed.getPropertyValue(name), 'important');
        for (const [name, value] of [['background', 'none'], ['border-color', 'transparent'], ['outline', 'none'], ['text-decoration-color', 'transparent'], ['visibility', 'visible']])
          to.style.setProperty(name, value, 'important');
      }
      const box = text.getBoundingClientRect();
      for (const [name, value] of [['position', 'absolute'], ['margin', '0'], ['left', box.left + 'px'], ['top', box.top + 'px']]) copy.style.setProperty(name, value, 'important');
      host.append(copy);
      document.body.append(host);
      host.showPopover();
      const [want, have] = [run(text), run(copy)];
      copy.style.setProperty('left', (box.left + want.left - have.left) + 'px', 'important');
      copy.style.setProperty('top', (box.top + want.top - have.top) + 'px', 'important');
    }
    host.style.background = ${JSON.stringify(ground)};
    for (const node of host.querySelectorAll(':scope > :not(style), :scope > :not(style) *'))
      for (const name of ['color', '-webkit-text-fill-color']) node.style.setProperty(name, ${JSON.stringify(ink)}, 'important');
    return new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));`,
  );
  return ink === null ? null : pixels(cdp, await screenshot(cdp, { clip }));
}

/**
 * Destructive text on a dialog and on the stop dialog's mark, in the whole pixels of its box. Glyph pixels are those
 * the copy paints black on white, cores wholly black. On the page each paints as the copy in the written ink on the
 * written backing, which paints each core in that ink; without glyphs, the written backing; the two read.
 */
export async function destructiveTextScenario(cdp, origin, profile) {
  await setViewport(cdp, 1280, 600);
  const picture = join(profile, "destructive-text.png");
  await writeFile(picture, solidPng(48, 32, [90, 120, 150]));
  for (const { place, theme } of RUNS) {
    const what = `${place.name}, ${theme.mode} ${theme.contrast}`;
    await navigate(cdp, `${origin}/player/?package=${place.package}`);
    await evaluate(cdp, `localStorage.setItem('player-contrast', '${theme.contrast}');`);
    await navigate(cdp, `${origin}/player/?package=${place.package}`);
    await waitFor(
      cdp,
      "!!document.querySelector('[data-session-activation] button')",
      15_000,
      what,
    );
    if ((await value(cdp, "document.documentElement.dataset.playerTheme")) !== theme.mode)
      await physicalClick(cdp, `[aria-label="Switch to ${theme.mode} theme"]`);
    await waitFor(cdp, `document.documentElement.dataset.playerTheme === '${theme.mode}'`);
    await physicalClick(cdp, "[data-session-activation] button");
    await place.reach(cdp, picture);
    await evaluate(
      cdp,
      `document.querySelector('${place.text}').scrollIntoView({ block: 'center' })`,
    );
    // Settled: the dialog's own entrance over.
    await waitFor(
      cdp,
      `document.querySelector('${place.text}').closest('[role=dialog]').getAnimations({ subtree: true }).every((animation) => animation.playState !== 'running')`,
      5_000,
      `${what}: settled`,
    );
    const written = await value(
      cdp,
      `(() => { const style = getComputedStyle(document.documentElement);
          return [style.getPropertyValue('--theme-status-error-text').trim(), style.getPropertyValue('--theme-${place.backing}').trim()]; })()`,
    );
    const text = bytesOf(written[0], `${what}: --theme-status-error-text`);
    const backing = bytesOf(written[1], `${what}: --theme-${place.backing}`);
    const box = await value(
      cdp,
      `(() => { const box = document.querySelector('${place.text}').getBoundingClientRect();
          return { x: box.x, y: box.y, width: box.width, height: box.height }; })()`,
    );
    await evaluate(
      cdp,
      `const style = document.createElement('style');
      style.dataset.destructiveTextBare = '';
      style.textContent = ${JSON.stringify(BARE_STYLE)};
      document.head.append(style);`,
    );
    const [left, top] = [Math.ceil(box.x), Math.ceil(box.y)];
    const clip = {
      x: left,
      y: top,
      width: Math.floor(box.x + box.width) - left,
      height: Math.floor(box.y + box.height) - top,
      scale: 1,
    };
    const painted = await capture(cdp, place.text, clip, false);
    const bare = await capture(cdp, place.text, clip, true);
    await evaluate(
      cdp,
      `document.querySelector('${place.text}').removeAttribute('data-destructive-text-bare');
      document.querySelector('style[data-destructive-text-bare]').remove();`,
    );
    const black = await captureCopy(cdp, place.text, clip, "black", "white");
    const inked = await captureCopy(cdp, place.text, clip, written[0], written[1]);
    await captureCopy(cdp, place.text, clip, null, null);
    const glyphs = black.flatMap((pixel, index) => (pixel === "255,255,255" ? [] : [index]));
    const cores = glyphs.filter((index) => black[index] === "0,0,0");
    if (cores.length === 0)
      throw new Error(
        `${what}: of ${glyphs.length} glyph pixels, none is wholly glyph. ${LAYOUT_HINT}`,
      );
    const offInk = cores.filter((index) => inked[index] !== text.join(","));
    if (offInk.length > 0)
      throw new Error(
        `${what}: drawn in the written text colour ${text.join(",")}, ${offInk.length} of ${cores.length} glyph cores paint other than it, such as ${inked[offInk[0]]}`,
      );
    const offGlyphs = glyphs.filter((index) => painted[index] !== inked[index]);
    if (offGlyphs.length > 0)
      throw new Error(
        `${what}: ${offGlyphs.length} of ${glyphs.length} glyph pixels paint other than the copy in the written text colour on the written backing, such as ${painted[offGlyphs[0]]} for ${inked[offGlyphs[0]]}. ${LAYOUT_HINT}`,
      );
    const offBacking = glyphs.filter((index) => bare[index] !== backing.join(","));
    if (offBacking.length > 0)
      throw new Error(
        `${what}: under ${offBacking.length} of ${glyphs.length} glyph pixels the backing paints other than the written ${backing.join(",")}, such as ${bare[offBacking[0]]}`,
      );
    const target = theme.contrast === "high" ? 7 : 4.5;
    const ratio = wcag(text, backing);
    if (ratio < target)
      throw new Error(
        `${what}: ${text.join(",")} on ${backing.join(",")} reads at ${ratio} to 1, under ${target}`,
      );
  }
  await evaluate(cdp, "localStorage.setItem('player-contrast', 'standard');");
}
