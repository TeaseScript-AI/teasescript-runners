// Pictures of the Playroom for UI work (#6317), hosted in its real parent page and, for its start page's states, on its
// own page: each named state, reached through the page's own controls, at 360 × 667 (a phone: mobile viewport and touch)
// and at 1280 × 600, light theme, each shown dialog's footer (its last action row, else its lowest button) scrolled
// into view, which shows in the picture where that dialog is in front: aligned to the bottom of the view with its
// scroll margin (the room a dialog keeps below its actions), not scrolled to the dialog's end, so more can follow it.
// So that a state pictured twice gives the same pixels (#7503), animations and transitions are finished or stopped,
// each read-only text field, whose text (an export, a report) differs from run to run, is covered, and the picture
// waits until the page stops changing. A queue job on the desktop worker, from a built checkout:
//
//   sx-job submit --host desktop --owner O --checkout SHA --merged-with main -- \
//     bash -c 'cd "$SX_CHECKOUT" && node tools/player-pictures/pictures.mjs [--only NAME,…] \
//       [--sizes 360x667,1280x600] [--text-sizes 16,32]'
//   node tools/player-pictures/pictures.mjs --list   (anywhere: the journeys, their states and the unreachable ones)
//
// NAME is a journey or a state; a state runs its whole journey. Into `$SX_OUT` (else `--out DIR`): `<state>-<size>.png`
// for each state pictured (`$SX_OUT` wins over `--out`: two runs in one job, such as a before and an after, each unset
// it, `env -u SX_OUT … --out DIR`, or they write into one folder); it refuses to run without `$SX_CHECKOUT`, which a
// job with named checkouts (`--checkout NAME=SHA`) sets only as `$SX_CHECKOUT_<NAME>`: give it per run. Also
// `measures.txt`, each picture's dialogs with the buttons it shows (text@left,top
// width×height variant, relative to the dialog), `WIDER by N` where its content is N px wider than its box, an `OVER`
// line for each word a control other than its own covers or that lies outside its own control, scrolled into view or
// not, a `SQUEEZED` line for each text left no width, a `CUT` line for each date, time or select field whose shown part
// cuts off its own text, and the lone last words of the texts it shows whole, or the page's buttons where no dialog
// shows, then each state not pictured and the counts; `pictures.json`, the same as data, with the browser's name and
// version, `expected` (each `<state>-<size>` selected) and `whole` (every journey at the default sizes, each journey
// played to its end or its failure: what `screens.mjs` takes as a set);
// `errors/<journey>-<size>-tab<n>.png`, each tab of a journey that failed.
//
// `--text-sizes` plays every size again at each browser font size given in px, as a player's own text setting sets it
// (Chromium's `Page.setFontSizes`, so rem media queries follow it too); `<size>` is then `360x667-32px`.
//
// The states are `journeys.mjs`'s: each journey plays in a fresh browser context, on the test packages and fixture
// Teases it names, and pictures its states in its list's order. A change that needs a state adds its picture to the
// journey whose path reaches it, or a journey of its own, in that change.
// A journey that fails on a timeout plays once more in a fresh context; each such second play is named in
// `pictures.json` (`retried`), `measures.txt` (`SECOND PLAY`) and the run's page (#7589).
//
// A step that fails, such as a selector that no longer matches or a screen other than the one the state expects, fails
// the state it was going to picture, by name, with its error; the journey's later states are not pictured, and the next
// journey runs. Run on a base that cannot show a state (a control the change adds), that state fails the same way: that
// is the base's answer. A state the Playroom has but no journey can reach stays out of the journeys and is listed in
// `UNREACHABLE` with why, as "not shown". Not in it: judging the pictures, or comparing two heads' pictures.
//
// Exit 0 when every selected state is pictured at each size, 1 when one is not, 2 when it cannot run: not a queue job,
// no Playroom build, or no Playwright, which is not a dependency of the repository but loaded from the package.json
// PLAYWRIGHT_PACKAGE names (on the desktop worker, as `tools/player-gate/lib/engines.mjs` does).
// Playwright's Chromium hides scroll bars by default (`--hide-scrollbars`), so these pictures show none; a play that
// judges scroll bars launches with `ignoreDefaultArgs: ["--hide-scrollbars"]` (#7174).
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { stalePlayroomBuild } from "../player-smoke/playroom-build.mjs";
import { FIXTURES, JOURNEYS, PACKAGES, SIZES, UNREACHABLE } from "./journeys.mjs";
import { footers, geometry, leaveScrollAreas } from "./page.mjs";
import { measuresText, pictureJourney, select } from "./report.mjs";

const root = resolve(import.meta.dirname, "../..");
const { values } = parseArgs({
  options: {
    only: { type: "string", default: "" },
    sizes: { type: "string", default: SIZES.join(",") },
    "text-sizes": { type: "string", default: "" },
    out: { type: "string" },
    list: { type: "boolean", default: false },
  },
});
const cannotRun = (message) => {
  process.stderr.write(`player-pictures: ${message}\n`);
  process.exit(2);
};

if (values.list) {
  for (const journey of JOURNEYS) console.log(`${journey.name}: ${journey.states.join(", ")}`);
  for (const [state, reason] of Object.entries(UNREACHABLE))
    console.log(`not shown ${state}: ${reason}`);
  process.exit(0);
}
let journeys;
try {
  journeys = select(JOURNEYS, values.only ? values.only.split(",") : []);
} catch (error) {
  cannotRun(error.message);
}
const sizes = values.sizes.split(",").map((size) => size.split("x").map(Number));
if (sizes.some((size) => size.length !== 2 || !size.every((n) => Number.isInteger(n) && n > 0)))
  cannotRun(`--sizes takes WIDTHxHEIGHT,…, not ${values.sizes}`);
const textSizes = values["text-sizes"] ? values["text-sizes"].split(",").map(Number) : [null];
if (textSizes.some((px) => px !== null && !(Number.isInteger(px) && px > 0)))
  cannotRun(`--text-sizes takes PX,…, not ${values["text-sizes"]}`);
/** A size's name in the files: `360x667`, or `360x667-32px` at a text size. */
const tagOf = (size, px) => size.join("x") + (px === null ? "" : `-${px}px`);
if (!process.env.SX_CHECKOUT)
  cannotRun("runs as a queue job on the desktop worker; this file's header gives the command");
const out = resolve(process.env.SX_OUT ?? values.out ?? cannotRun("no $SX_OUT and no --out"));
const stale = existsSync(join(root, "dist/playground/parent-host.js"))
  ? stalePlayroomBuild(root)
  : "the parent host dist/playground/parent-host.js is missing: run `pnpm run build:tree`.";
if (stale !== null) cannotRun(stale);
let chromium;
try {
  ({ chromium } = createRequire(
    process.env.PLAYWRIGHT_PACKAGE ?? cannotRun("no PLAYWRIGHT_PACKAGE"),
  )("playwright"));
} catch (error) {
  cannotRun(`Playwright does not load from ${process.env.PLAYWRIGHT_PACKAGE}: ${error.message}`);
}

/** The test packages and fixture Teases, in a scratch folder the run may rewrite. */
function packagesFolder() {
  const at = mkdtempSync(join(process.env.SX_SCRATCH ?? tmpdir(), "player-pictures-"));
  for (const name of PACKAGES)
    cpSync(join(root, "tests/fixtures/packages", name), join(at, name), { recursive: true });
  for (const name of Object.keys(FIXTURES)) rewrite(at, name, null);
  return at;
}
function rewrite(folder, name, source) {
  mkdirSync(join(folder, name), { recursive: true });
  writeFileSync(join(folder, name, "main.tease"), source ?? FIXTURES[name]);
}

/** The Playroom's playground on `tease.localhost` and its parent host on 127.0.0.1, both over `packages`. */
async function host(packages) {
  const { startSmokeServer } = await import("../player-smoke/server.mjs");
  const { server } = await startSmokeServer(packages);
  const ports = { scheme: "http", frame: server.address().port, parent: 0 };
  const [handler] = server.listeners("request");
  const { framedListener, parentListener } = await import("../../dist/playground/parent-host.js");
  server.removeAllListeners("request");
  server.on("request", framedListener(handler, ports));
  const parent = createServer(parentListener(handler, ports));
  await new Promise((ok, fail) => parent.listen(0, "127.0.0.1", ok).once("error", fail));
  ports.parent = parent.address().port;
  const close = () =>
    Promise.all(
      [server, parent].map(
        (each) =>
          new Promise((done) => {
            each.close(done);
            each.closeAllConnections();
          }),
      ),
    );
  return { ports, close };
}

// In every frame: each engine Worker kept in `__workers`, and its messages held while `__hold` is set.
const INSTRUMENT = `(() => {
  const Base = window.Worker;
  if (!Base) return;
  window.__workers = [];
  window.Worker = class extends Base { constructor(...args) { super(...args); window.__workers.push(this); } };
  const post = Base.prototype.postMessage;
  Base.prototype.postMessage = function (message, ...rest) {
    if (window.__hold) return;
    return post.call(this, message, ...rest);
  };
})();`;

async function contextFor(browser, ports, [width, height], fixedTime) {
  const phone = width < 400;
  const context = await browser.newContext({
    viewport: { width, height },
    colorScheme: "light",
    isMobile: phone,
    hasTouch: phone,
  });
  await context.addInitScript(INSTRUMENT);
  // (Playwright's `setFixedTime`: `Date` stands still, timers run; a journey that needs the clock to move has none)
  if (fixedTime) await context.clock.setFixedTime(fixedTime);
  await context.route("**/launch.json", async (route) => {
    const response = await route.fetch();
    await route.fulfill({
      response,
      json: { ...(await response.json()), frameOrigin: `http://tease.localhost:${ports.frame}` },
    });
  });
  await context.route("**/player/hosting.json", (route) =>
    route.fulfill({ json: { parentOrigin: `http://127.0.0.1:${ports.parent}` } }),
  );
  return context;
}

// A state is pictured once two screenshots this far apart agree (a scroll bar's thumb that fades out after a tap, a
// late render), at most SETTLE_TRIES times; else its last screenshot, its record marked `unsettled` (#7503).
const SETTLE_MS = 300;
const SETTLE_TRIES = 10;
// Playwright's timeout, the one failure a second play may clear
const TIMEOUT = /\bTimeout \d+ms exceeded\b/u;

/** The screenshot of `page` once it stops changing: `{ bytes, settled }`. */
async function settled(page, room) {
  const shoot = () =>
    page.screenshot({
      animations: "disabled",
      mask: [page, ...(room ? [room] : [])].map((at) => at.locator("textarea[readonly]")),
    });
  let last = await shoot();
  for (let tries = 1; tries < SETTLE_TRIES; tries++) {
    await page.waitForTimeout(SETTLE_MS);
    const next = await shoot();
    if (next.equals(last)) return { bytes: next, settled: true };
    last = next;
  }
  return { bytes: last, settled: false };
}

/** Opens `url` in `page`, or a new page of `context` with the browser's font size `px` (null: its default). */
async function opened(context, url, page, px) {
  let at = page;
  if (!at) {
    at = await context.newPage();
    if (px !== null)
      await (
        await context.newCDPSession(at)
      ).send("Page.setFontSizes", { fontSizes: { standard: px } });
  }
  at.setDefaultTimeout(20_000);
  await at.goto(url, { waitUntil: "domcontentloaded" });
  return at;
}

mkdirSync(join(out, "errors"), { recursive: true });
const packages = packagesFolder();
const hosted = await host(packages);
const browser = await chromium.launch({ headless: true });
const records = {};
const outcomes = [];
// the journeys played a second time after a timeout: { journey, size, state, error } (#7589)
const retried = [];
// (true once every selected journey has played at every size, so that a run cut short is no whole set)
let ended = false;
try {
  for (const [size, px] of sizes.flatMap((size) => textSizes.map((px) => [size, px]))) {
    const tag = tagOf(size, px);
    for (const journey of journeys)
      for (let play = 1; ; play += 1) {
        const context = await contextFor(browser, hosted.ports, size, journey.fixedTime);
        const open = {
          hosted: (tease, page) =>
            opened(context, `http://127.0.0.1:${hosted.ports.parent}/?package=${tease}`, page, px),
          plain: (tease, page) =>
            opened(
              context,
              `http://127.0.0.1:${hosted.ports.frame}/player/?package=${tease}&direct`,
              page,
              px,
            ),
        };
        const take = async (page, state, frame) => {
          // The room's frame, where one is open and no other is named.
          const room =
            frame ??
            (await page
              .$('iframe[data-room="ready"]')
              .then((at) => at?.contentFrame() ?? null)
              .catch(() => null));
          const inRoom = room !== null && room !== page.mainFrame() ? room : null;
          // (the pointer off every control, so that no scroll bar shown on hover shows by chance; and every scroll area
          // told the pointer left, as a move out of the room's frame does not always tell the frame's: reka hides a
          // hover scroll bar 600 ms after, so the waits below outlast it: Q-525)
          await page.mouse.move(0, 0);
          for (const at of inRoom ? [page, inRoom] : [page]) await at.evaluate(leaveScrollAreas);
          await page.waitForTimeout(500);
          const footer = [
            ...(await page.evaluate(footers)),
            ...(inRoom ? await inRoom.evaluate(footers) : []),
          ];
          await page.waitForTimeout(300);
          const picture = await settled(page, inRoom);
          writeFileSync(join(out, `${state}-${tag}.png`), picture.bytes);
          records[`${state}-${tag}`] = {
            state,
            size: tag,
            ...(picture.settled ? {} : { unsettled: true }),
            footer,
            page: await page.evaluate(geometry),
            ...(inRoom ? { room: await inRoom.evaluate(geometry) } : {}),
          };
        };
        const results = await pictureJourney(
          journey,
          { open, rewrite: (name, source) => rewrite(packages, name, source) },
          take,
        );
        const failed = results.find(({ outcome }) => outcome === "failed");
        // A timeout on a loaded worker plays the journey once more, in a fresh context, and the run names it, so that a
        // hang that comes and goes stays countable; a second failure, or any other, is the failure (#7589).
        if (failed && play === 1 && TIMEOUT.test(failed.error)) {
          retried.push({
            journey: journey.name,
            size: tag,
            state: failed.state,
            error: failed.error,
          });
          console.log(
            `${journey.name} ${tag}: second play after a timeout at ${failed.state}: ${failed.error}`,
          );
          await context.close();
          continue;
        }
        for (const result of results) outcomes.push({ ...result, size: tag });
        console.log(
          `${journey.name} ${tag}: ${failed ? `FAILED ${failed.state}: ${failed.error}` : "ok"}`,
        );
        if (failed)
          for (const [index, page] of context.pages().entries())
            await page
              .screenshot({ path: join(out, "errors", `${journey.name}-${tag}-tab${index}.png`) })
              .catch(() => {});
        await context.close();
        break;
      }
  }
  ended = true;
} finally {
  writeFileSync(
    join(out, "pictures.json"),
    JSON.stringify(
      {
        browser: `chromium ${browser.version()}`,
        expected: sizes.flatMap((size) =>
          textSizes.flatMap((px) =>
            journeys.flatMap(({ states }) => states.map((state) => `${state}-${tagOf(size, px)}`)),
          ),
        ),
        whole: ended && !values.only && values.sizes === SIZES.join(",") && !values["text-sizes"],
        records,
        outcomes,
        retried,
        unreachable: UNREACHABLE,
      },
      null,
      1,
    ),
  );
  writeFileSync(join(out, "measures.txt"), measuresText(records, outcomes, UNREACHABLE, retried));
  await browser.close();
  await hosted.close();
  rmSync(packages, { recursive: true, force: true });
}
process.exit(outcomes.every(({ outcome }) => outcome === "pictured") ? 0 : 1);
