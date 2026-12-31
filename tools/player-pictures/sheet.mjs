// Labelled sheets of pictures already taken, one version beside another, for the owner and a UI design review: a built
// screen beside its prototype, or before beside after (#9574). A queue job on the desktop worker:
//
//   sx-job submit --wait --host desktop --class light --timeout 5m --owner O --commit main \
//     --in built=FOLDER --in prototype=FOLDER -- bash -c 'cd "$SX_TREE" && node tools/player-pictures/sheet.mjs \
//       Built="$SX_IN/built" Prototype="$SX_IN/prototype" --state three="Strictness, 3 options" \
//       --crop Tablet=0,560,820,520'
//
// Each LABEL=FOLDER is a version, its pictures the folder's own `SCREEN-STATE.png` files (STATE has no hyphen), with
// the same names in each version. Each SCREEN gives one sheet, `$SX_OUT/SCREEN.png` (else `--out DIR`): the pictures at
// their own size, a row for each version, or all in one row where that is at most `ROW_PX` wide. Above each stand its
// version, state, screen and whole size.
//
// --state STATE=TEXT          the words for a state; states come in the order given here, then the others by name
// --crop SCREEN=X,Y,W,H       show only that part of the pictures of each screen whose name starts with SCREEN
// --only SCREEN               only the screens whose name starts with SCREEN; repeatable, as the other two are
//
// A picture that one version has and another lacks is named in its place on the sheet and in the output. A picture that
// every version lacks cannot be known. Exit 0 when each sheet is whole, 1 when a picture was missing (the sheets are
// written all the same), 2 when it cannot run: wrong arguments, or no Playwright, which is loaded as `pictures.mjs`
// does. Not in it: taking the pictures (`pictures.mjs`, or a play of your own with `player-smoke/three-engines.mjs`)
// and judging what differs (`screens.mjs`).
import { mkdirSync, readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { escape } from "./pair-page.mjs";

const ROW_PX = 2400;
const GAP_PX = 14;

/** `NAME=VALUE` as `[NAME, VALUE]`, split at the first `=`. */
function pair(text, what) {
  const at = text.indexOf("=");
  if (at < 1 || at === text.length - 1) throw new Error(`${what} is not NAME=VALUE: ${text}`);
  return [text.slice(0, at), text.slice(at + 1)];
}

/** `{ x, y, width, height }` of `X,Y,W,H`. */
function cropOf(text) {
  const parts = /^(\d+),(\d+),([1-9]\d*),([1-9]\d*)$/u.exec(text);
  if (parts === null) throw new Error(`a crop is X,Y,W,H in whole pixels, not ${text}`);
  const [x, y, width, height] = parts.slice(1).map(Number);
  return { x, y, width, height };
}

/** The pictures of `folder`, by name without `.png`: `{ bytes, width, height }`. */
function picturesOf(folder) {
  const pictures = new Map();
  for (const file of readdirSync(folder).filter((name) => name.endsWith(".png"))) {
    const bytes = readFileSync(join(folder, file));
    if (bytes.toString("latin1", 1, 4) !== "PNG") throw new Error(`${file} is not a PNG file`);
    pictures.set(file.slice(0, -4), {
      bytes,
      width: bytes.readUInt32BE(16),
      height: bytes.readUInt32BE(20),
    });
  }
  return pictures;
}

/**
 * The sheets of `versions` (`{ label, pictures }`, as `picturesOf` gives them): `{ screen, columns, cells }`, each cell
 * `{ title, note, picture, crop }`, `picture` null where that version lacks it and `crop` the part shown. `states` and
 * `crops` are `[name, value]` pairs, a crop's name and each of `only` the start of a screen's.
 */
export function sheetsOf(versions, { states = [], crops = [], only = [] } = {}) {
  const wording = new Map(states);
  const order = [...wording.keys()];
  const place = (state) => (order.includes(state) ? order.indexOf(state) : order.length);
  const screens = new Map();
  for (const name of versions.flatMap(({ pictures }) => [...pictures.keys()]).toSorted()) {
    const at = name.lastIndexOf("-");
    const screen = at < 1 ? name : name.slice(0, at);
    if (only.length > 0 && !only.some((start) => screen.startsWith(start))) continue;
    if (at < 1 || at === name.length - 1)
      throw new Error(`${name}.png is not named SCREEN-STATE.png`);
    screens.set(screen, (screens.get(screen) ?? new Set()).add(name.slice(at + 1)));
  }
  if (screens.size === 0)
    throw new Error(
      only.length > 0
        ? `no screen's name starts with ${only.join(" or ")}`
        : "no PNG file in any version",
    );
  return [...screens].map(([screen, found]) => {
    const shown = [...found].toSorted((a, b) => place(a) - place(b));
    const part = crops.find(([start]) => screen.startsWith(start))?.[1];
    const cells = versions.flatMap(({ label, pictures }) =>
      shown.map((state) => {
        const name = `${screen}-${state}`;
        const picture = pictures.get(name) ?? null;
        const size = picture ?? versions.map((each) => each.pictures.get(name)).find(Boolean);
        const crop = part ?? { x: 0, y: 0, width: size.width, height: size.height };
        if (crop.x + crop.width > size.width || crop.y + crop.height > size.height)
          throw new Error(
            `the crop of ${screen} reaches past ${name}.png, ${size.width} × ${size.height}`,
          );
        return {
          title: `${label} · ${wording.get(state) ?? state}`,
          note:
            picture === null
              ? `No ${name}.png in ${label}`
              : `${screen.replaceAll("-", " ")}, ${part ? "part of " : ""}${size.width} × ${size.height}`,
          picture,
          crop,
        };
      }),
    );
    const width = cells.reduce((sum, { crop }) => sum + crop.width + GAP_PX, GAP_PX);
    return { screen, columns: width <= ROW_PX ? cells.length : shown.length, cells };
  });
}

/** The HTML page of one of `sheetsOf`'s sheets, its pictures within it. */
export function sheetPage({ columns, cells }) {
  const figures = cells.map(({ title, note, picture, crop }) => {
    const image =
      picture === null
        ? ""
        : `<img src="data:image/png;base64,${picture.bytes.toString("base64")}" style="margin:-${crop.y}px 0 0 -${crop.x}px">`;
    return `<figure><figcaption><b>${escape(title)}</b><br>${escape(note)}</figcaption><div style="width:${crop.width}px;height:${crop.height}px">${image}</div></figure>`;
  });
  return `<!doctype html><meta charset="utf-8"><style>
body { margin: 0; font: 14px/1.4 system-ui, sans-serif; color: #2b2126; }
main { display: grid; width: max-content; gap: ${GAP_PX}px; padding: ${GAP_PX}px; background: #f3f1ee;
  grid-template-columns: repeat(${columns}, max-content); }
figure { display: grid; grid-row: span 2; grid-template-rows: subgrid; margin: 0; row-gap: 6px; }
figcaption { width: 0; min-width: 100%; overflow-wrap: anywhere; }
b { font-size: 17px; }
div { overflow: hidden; background: #ddd8d2; }
img { display: block; }
</style><main>${figures.join("")}</main>`;
}

async function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      state: { type: "string", multiple: true, default: [] },
      crop: { type: "string", multiple: true, default: [] },
      only: { type: "string", multiple: true, default: [] },
      out: { type: "string" },
    },
  });
  if (positionals.length < 2) throw new Error("give at least two versions, each LABEL=FOLDER");
  const out = process.env.SX_OUT ?? values.out;
  if (!out) throw new Error("no $SX_OUT and no --out");
  const versions = positionals.map((each) => {
    const [label, folder] = pair(each, "a version");
    return { label, pictures: picturesOf(folder) };
  });
  const sheets = sheetsOf(versions, {
    states: values.state.map((each) => pair(each, "--state")),
    crops: values.crop.map((each) => {
      const [screen, part] = pair(each, "--crop");
      return [screen, cropOf(part)];
    }),
    only: values.only,
  });
  if (!process.env.PLAYWRIGHT_PACKAGE) throw new Error("no PLAYWRIGHT_PACKAGE");
  const { chromium } = createRequire(process.env.PLAYWRIGHT_PACKAGE)("playwright");
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    mkdirSync(out, { recursive: true });
    for (const sheet of sheets) {
      await page.setContent(sheetPage(sheet));
      // A picture that cannot be read fails here, not as a broken image on the sheet.
      await page.evaluate(() =>
        Promise.all([...globalThis.document.images].map((image) => image.decode())),
      );
      const path = resolve(out, `${sheet.screen}.png`);
      await page.locator("main").screenshot({ path });
      console.log(path);
    }
  } finally {
    await browser.close();
  }
  const missing = sheets.flatMap(({ cells }) => cells.filter(({ picture }) => picture === null));
  for (const { note } of missing) console.error(`sheet: ${note}`);
  if (missing.length > 0) process.exitCode = 1;
}

if (import.meta.main)
  await main().catch((error) => {
    console.error(`sheet: ${error.message}`);
    process.exitCode = 2;
  });
