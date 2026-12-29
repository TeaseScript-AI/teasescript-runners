// The Playroom's colours for a fixed set of inputs, as a checkout's sources give them in headless Chromium, and a
// comparison of two such runs: a change meant to change no colour gives the base's answers, byte for byte (#6745).
//
//   node tools/player-smoke/colour-answers.mjs --play TREE OUT.json   (TREE: a checkout with its node_modules)
//   node tools/player-smoke/colour-answers.mjs --compare BASE.json HEAD.json
//
// --play bundles TREE's `usePlayerTheme` and `readabilityFor` with this checkout's Vite and plays, in order:
// - themes: every photo of `tests/fixtures/photo-swatches/node-vibrant.json` (its swatches by TREE's node-vibrant port)
//   and of a sweep of 12 hues, vivid and muted, each × the three photo families × both modes × both contrasts × the
//   theme's or the photo's accent, as `PlayerApp.vue` passes them, and no photo in each mode and contrast; forwards,
//   then each pair of neighbours twice over (A, B, A, B), then shuffled by a fixed seed. After each state it reads every
//   inline property, with its priority, of the root, the canvas colour the hook returns (`useCanvasFade.ts` paints it),
//   and `data-player-theme`; the root's list is written once, in `lists`, and named by its index, which keeps the page's
//   text within what `--dump-dom` carries.
// - readability: 36 authored colours (12 hues × 3 lightnesses, in `normalizeColor`'s `oklch()` form) on the canvas
//   colour the hook returns, the root's raised surface, and that canvas with the root's chrome as a pair, of the
//   large-vibrant themes with the theme's accent, for each photo above and none, in either mode at standard contrast;
//   each × enhanced contrast × a code tint of 0 and 0.08; forwards, again, then shuffled by a fixed seed. Each answer,
//   or the error it throws.
// --compare exits 0 when both runs hold the same answers for the same cases in the same order, the lists read through
// their indexes; otherwise 1, printing the number of differing cases and the first 20, each with its label and both
// answers.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { findChromium } from "../find-chromium.mjs";
import { compareAnswers } from "./colour-answers-compare.mjs";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));

const PAGE = `
import { effectScope, nextTick, ref } from "vue";
import { defaultPlayerThemeIntents, usePlayerTheme } from "@tree/player/vue/src/shell/usePlayerTheme.ts";
import { readabilityFor } from "@tree/player/vue/src/transcript/messageContrast.ts";
import { photoColours, PHOTO_FAMILIES } from "@tree/player/theme/photo-theme.ts";
import { pickSwatches, quantize } from "@tree/player/theme/node-vibrant/swatches.ts";

function shuffled(list, seed) {
  const out = [...list];
  for (let index = out.length - 1; index > 0; index -= 1) {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    const other = seed % (index + 1);
    [out[index], out[other]] = [out[other], out[index]];
  }
  return out;
}
function hslRgb(hue, saturation, lightness) {
  const chroma = saturation * Math.min(lightness, 1 - lightness);
  const channel = (n) => {
    const k = (n + hue / 30) % 12;
    return Math.round(255 * (lightness - chroma * Math.max(-1, Math.min(k - 3, 9 - k, 1))));
  };
  return [channel(0), channel(8), channel(4)];
}
function photos(histograms) {
  const measured = histograms.map(({ name, words }) => {
    const histogram = new Uint32Array(1 << 15);
    for (const word of words) histogram[word % 2 ** 15] = Math.floor(word / 2 ** 15);
    return { name, swatches: pickSwatches(quantize(histogram)) };
  });
  const swept = [];
  for (let hue = 0; hue < 360; hue += 30)
    for (const [saturation, lightness] of [[1, 0.5], [0.4, 0.45]]) {
      const swatch = { rgb: hslRgb(hue, saturation, lightness), population: 1, share: 0.1 };
      swept.push({
        name: "hsl(" + hue + " " + saturation + " " + lightness + ")",
        swatches: { Vibrant: swatch, LightVibrant: swatch, DarkVibrant: swatch, Muted: null, LightMuted: null, DarkMuted: null },
      });
    }
  return [...measured, ...swept];
}
function states(all) {
  const out = [];
  for (const mode of ["light", "dark"])
    for (const contrast of ["standard", "high"]) {
      const intent = { ...defaultPlayerThemeIntents[mode], contrast };
      out.push({ label: [mode, contrast, "no photo"].join(" "), intent, surfaces: null });
      for (const photo of all)
        for (const family of PHOTO_FAMILIES)
          for (const accent of ["theme", "photo"]) {
            const colours = photoColours(photo.swatches, mode, { family, minShare: 0.02 });
            const seed = accent === "photo" ? colours?.accent : null;
            out.push({
              label: [mode, contrast, photo.name, family, accent].join(" "),
              intent: seed ? { ...intent, accentSeed: seed } : intent,
              surfaces: colours?.surfaces ?? null,
            });
          }
    }
  return out;
}
function inline(element, prefix) {
  const properties = [];
  for (let index = 0; index < element.style.length; index += 1) {
    const name = element.style[index];
    properties.push(prefix + name + ": " + element.style.getPropertyValue(name) + " " + element.style.getPropertyPriority(name));
  }
  return properties;
}
async function playThemes(list) {
  const intent = ref(list[0].intent);
  const surfaces = ref(list[0].surfaces);
  const root = document.documentElement;
  const scope = effectScope();
  const canvas = scope.run(() => usePlayerTheme(intent, surfaces));
  const pairs = list.slice(1).flatMap((state, index) => [list[index], state, list[index], state]);
  const answers = [];
  const lists = [];
  const known = new Map();
  const listed = (properties) => {
    const key = properties.join("\\n");
    if (!known.has(key)) known.set(key, lists.push(properties) - 1);
    return known.get(key);
  };
  for (const [pass, sequence] of [["forwards", list], ["pairs", pairs], ["shuffled", shuffled(list, 6745)]])
    for (const state of sequence) {
      intent.value = state.intent;
      surfaces.value = state.surfaces;
      await nextTick();
      const properties = [listed(inline(root, ""))];
      answers.push({ label: pass + " " + state.label, theme: root.dataset.playerTheme ?? null, properties, canvas: canvas.value });
    }
  scope.stop();
  return { answers, lists };
}
async function backdrops(all) {
  const intent = ref(defaultPlayerThemeIntents.light);
  const surfaces = ref(null);
  const root = document.documentElement;
  const scope = effectScope();
  const canvas = scope.run(() => usePlayerTheme(intent, surfaces));
  const out = [];
  for (const mode of ["light", "dark"])
    for (const photo of [null, ...all]) {
      intent.value = defaultPlayerThemeIntents[mode];
      surfaces.value = photo && (photoColours(photo.swatches, mode, { family: "large-vibrant", minShare: 0.02 })?.surfaces ?? null);
      await nextTick();
      const read = (name) => root.style.getPropertyValue("--theme-" + name);
      const label = mode + " " + (photo?.name ?? "no photo");
      out.push([label + " canvas", canvas.value]);
      out.push([label + " raised", read("surface-raised")]);
      out.push([label + " canvas and chrome", [canvas.value, read("surface-chrome")]]);
    }
  scope.stop();
  return out;
}
function playReadability(sets) {
  const questions = [];
  for (let hue = 0; hue < 360; hue += 30)
    for (const lightness of [0.35, 0.6, 0.85])
      for (const [label, backdrop] of sets)
        for (const enhanced of [false, true])
          for (const tint of [0, 0.08]) {
            const colour = "oklch(" + lightness + " 0.15 " + hue + ")";
            questions.push({ label: [colour, label, enhanced ? "enhanced" : "standard", tint].join(" "), colour, backdrop, enhanced, tint });
          }
  const answers = [];
  for (const [pass, sequence] of [["forwards", questions], ["again", questions], ["shuffled", shuffled(questions, 4567)]])
    for (const { label, colour, backdrop, enhanced, tint } of sequence) {
      let answer;
      try {
        answer = readabilityFor(colour, backdrop, enhanced, tint);
      } catch (error) {
        answer = { error: String(error) };
      }
      answers.push({ label: pass + " " + label, answer: { ...answer } });
    }
  return answers;
}
(async () => {
  const all = photos(JSON.parse(document.getElementById("histograms").textContent));
  const { answers: themes, lists } = await playThemes(states(all));
  const readability = playReadability(await backdrops(all));
  document.getElementById("out").textContent = JSON.stringify({ themes, lists, readability });
})().catch((error) => {
  document.getElementById("out").textContent = JSON.stringify({ failed: String(error?.stack ?? error) });
});
`;

/** The answers TREE's sources give for the set the header names. */
async function playAnswers(tree) {
  const chromium = await findChromium();
  if (chromium === null) throw new Error("no Chromium found (findChromium)");
  const work = mkdtempSync(join(tmpdir(), "colour-answers-"));
  try {
    const entry = join(work, "page.mjs");
    writeFileSync(entry, PAGE);
    const { build } = await import("vite");
    await build({
      root: tree,
      configFile: false,
      logLevel: "warn",
      resolve: {
        alias: { "@tree": tree },
        dedupe: ["vue", "colorjs.io", "@material/material-color-utilities"],
      },
      define: {
        "process.env.NODE_ENV": '"production"',
        __VUE_OPTIONS_API__: "true",
        __VUE_PROD_DEVTOOLS__: "false",
        __VUE_PROD_HYDRATION_MISMATCH_DETAILS__: "false",
      },
      build: {
        lib: { entry, formats: ["iife"], name: "colourAnswers", fileName: () => "page.js" },
        outDir: work,
        emptyOutDir: false,
        minify: false,
      },
    });
    const fixture = JSON.parse(
      readFileSync(join(ROOT, "tests/fixtures/photo-swatches/node-vibrant.json"), "utf8"),
    );
    const histograms = fixture.photos.map(({ photo, histogram }) => {
      const bytes = Buffer.from(histogram, "base64");
      const words = [];
      for (let offset = 0; offset < bytes.length; offset += 4)
        words.push(bytes.readUInt32LE(offset));
      return { name: photo, words };
    });
    const script = readFileSync(join(work, "page.js"), "utf8").replaceAll("</script", "<\\/script");
    writeFileSync(
      join(work, "page.html"),
      `<!doctype html><html><body><pre id="out"></pre><script type="application/json" id="histograms">${JSON.stringify(histograms)}</script><script>${script}</script></body></html>`,
    );
    const dom = execFileSync(
      chromium,
      ["--headless", "--no-sandbox", "--dump-dom", `file://${join(work, "page.html")}`],
      { maxBuffer: 1 << 30, stdio: ["ignore", "pipe", "ignore"] },
    ).toString();
    const text = /<pre id="out">([\s\S]*?)<\/pre>/.exec(dom)?.[1] ?? "";
    const result = JSON.parse(
      text
        .replaceAll("&lt;", "<")
        .replaceAll("&gt;", ">")
        .replaceAll("&quot;", '"')
        .replaceAll("&amp;", "&") || '{"failed":"the page wrote no answers"}',
    );
    if (result.failed) throw new Error(`the page failed: ${result.failed}`);
    return result;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

async function main(argv) {
  if (argv[0] === "--play" && argv.length === 3) {
    const result = await playAnswers(resolve(argv[1]));
    writeFileSync(argv[2], JSON.stringify(result));
    console.log(
      `${argv[2]}: ${result.themes.length} theme states, ${result.readability.length} readability answers`,
    );
    return 0;
  }
  if (argv[0] === "--compare" && argv.length === 3) {
    const [base, head] = argv.slice(1).map((file) => JSON.parse(readFileSync(file, "utf8")));
    const differences = compareAnswers(base, head);
    const cases = (run) => run.themes.length + run.readability.length;
    if (differences.length === 0) {
      console.log(
        `identical: ${base.themes.length} theme states, ${base.readability.length} readability answers`,
      );
      return 0;
    }
    console.log(
      `${differences.length} of ${Math.max(cases(base), cases(head))} cases differ; the first 20:`,
    );
    for (const difference of differences.slice(0, 20)) console.log(JSON.stringify(difference));
    return 1;
  }
  console.error("usage: colour-answers.mjs --play TREE OUT.json | --compare BASE.json HEAD.json");
  return 2;
}

process.exitCode = await main(process.argv.slice(2));
