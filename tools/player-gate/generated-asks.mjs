// The Playroom answering a session of generated code's asks in a real browser (#3032): a package's build
// (`tools/generated-build/write-package.mjs`; `ask-play` unless `--package ask-form-play`) at
// `/player/?package=<name>`, started; each ask answered and each form edited through its own control
// (`ask-play`'s reading time skipped with Space, on the Pixel a tap on the chat); the page reloaded at one ask, with no
// hiding, from the keep at a newly presented ask; Continue; every later ask answered, to the end dialog. The same in
// the development preview (`/player/?package=<name>&dev`), which plays the same build; it passes when both routes show
// the same asks and the same transcript.
// Each route's record says how its link settled and which tabs it opened.
//   PLAYWRIGHT_PACKAGE=<package.json> node tools/player-gate/generated-asks.mjs --engine chromium|firefox|webkit|pixel
//     [--package ask-play|ask-form-play] --tree TREE --player-app DIR --packages DIR --out FILE
// The build at `--player-app` gives the driver the host object: a gate variant (`variants/vite.config.mjs`). On the
// Pixel (PIXEL_SERIAL set, under the phone lock) the host is reached through `adb reverse` and the origin's site data is
// cleared before and after each route. Exit 0 when it passed, 1 when not, 2 when the kit cannot run; every host,
// reverse and browser it set up is released first.
import { appendFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { clearOrigin } from "./lib/cdp.mjs";
import { adb, CannotRun, cdpSession, openEngine } from "./lib/engines.mjs";
import { startGateHost } from "./lib/host.mjs";
import { countedError, gateProbe, probeConfig } from "./lib/probe.mjs";
import { activate, pollUntil, press, readGate } from "./lib/player.mjs";

const OPEN_MS = 120_000;
const STEP_MS = 30_000;
/** On the Pixel, a player's pause before each tap: its Chrome clicks a tap about 300 ms after the touch ends. */
const TAP_GAP_MS = 600;

/**
 * Each package's actions in order: what the session waits for and how the player answers it: `space` (the composer's
 * skip key), `press` a control by selector (and text), `type` into the composer and Enter, or `url` (the link opens by
 * itself, else its button); `fill` types first. A step with `form` answers nothing: it waits for the form's values and
 * edited field. The page reloads before the step whose keep holds `reload`.
 */
const ASK_PLAY = [
  { waits: "chatPacingGate", space: true },
  { waits: "button", press: "[data-foreground-controls] button", text: "Begin" },
  { waits: "button", press: "[data-foreground-controls] button", text: "Go" },
  { waits: "popup", press: "[data-popup-button]", text: "OK" },
  { waits: "popup", press: "[data-popup-button]", text: "OK" },
  { waits: "url", url: true },
  { waits: "text", type: "Ada" },
  { waits: "number", type: "7" },
  {
    waits: "choice",
    press: "[data-foreground-controls] button",
    text: "right",
    reload: '"kind":"choice"',
  },
  { waits: "temporal", type: "2026-11-18" },
  { waits: "temporal", type: "14:30" },
  { waits: "temporal", type: "2026-11-18T14:30" },
  { waits: "password", type: "hunter2" },
];
const field = (id, form) => ({ waits: "form", form, press: `[data-form-field="${id}"]` });
const formAction = (text) => ({ waits: "form", press: "[data-form-actions] button", text });
const ASK_FORM_PLAY = [
  field("enabled", [[true, 1, null], null]),
  field("level", [[true, 0, null], null]),
  field("name", [[true, 0, null], "name"]),
  { waits: "form", form: [[true, 0, "Ada"], null], type: "Ada" },
  field("name", [[true, 0, "Ada"], "name"]),
  { ...formAction("Clear"), form: [[true, 0, null], null] },
  field("name", [[true, 0, null], "name"]),
  { ...formAction("Back"), form: [[true, 0, null], null] },
  field("name", [[true, 0, null], "name"]),
  { ...formAction("Continue"), fill: "Bea" },
  { ...formAction("No"), reload: '"text":"No"' },
  { waits: "image", press: "[data-image-skip]" },
  { waits: "image", press: "[data-image-skip]" },
  { waits: "export", press: "[data-export-text-close]" },
];
const PACKAGES = {
  "ask-play": {
    steps: ASK_PLAY,
    passes: (route) => JSON.stringify(route.transcript.slice(-2)) === '["Ada","right"]',
  },
  "ask-form-play": {
    steps: ASK_FORM_PLAY,
    passes: (route) =>
      JSON.stringify(route.settled) === '["form","form","image","image","export"]' &&
      route.transcript.includes("✓ enabled, level: Low, name: Bea"),
  },
};

const { values } = parseArgs({
  options: {
    engine: { type: "string" },
    tree: { type: "string" },
    "player-app": { type: "string" },
    packages: { type: "string" },
    out: { type: "string" },
    package: { type: "string", default: "ask-play" },
  },
});
if (
  !["chromium", "firefox", "webkit", "pixel"].includes(values.engine) ||
  !Object.hasOwn(PACKAGES, values.package) ||
  !values.tree ||
  !values["player-app"] ||
  !values.packages ||
  !values.out
) {
  console.error(
    "player-gate: cannot run: usage: generated-asks.mjs --engine chromium|firefox|webkit|pixel [--package ask-play|ask-form-play] --tree TREE --player-app DIR --packages DIR --out FILE",
  );
  process.exit(2);
}
const pixel = values.engine === "pixel";
const PACKAGE = values.package;
const { steps: STEPS, passes } = PACKAGES[PACKAGE];

/**
 * What the session waits for, its action, a form's values and edited field, its status, the kinds of the asks settled
 * and the transcript.
 */
function shown(page) {
  return page.evaluate(() => {
    const session = globalThis.__gatePlayer?.session.value ?? null;
    if (session === null) return null;
    const action = session.state.foregroundAction;
    return {
      status: session.state.status,
      waits: action === null ? null : action.kind === "interaction" ? action.ui.kind : action.kind,
      actionId: action?.actionId ?? null,
      form: action?.form ? [action.form.values, action.form.editor?.fieldId ?? null] : null,
      settled: session.events.flatMap((event) =>
        event.kind === "actionCompleted" && event.settlement.actionKind === "interaction"
          ? [event.settlement.interactionKind]
          : [],
      ),
      transcript: session.transcriptEntries.map((entry) => entry.text),
    };
  });
}

/** Polls `shown` until `predicate` holds, or fails naming `what`. */
const until = (page, predicate, what, timeoutMs = STEP_MS) =>
  pollUntil(page, shown, predicate, timeoutMs, what);

/** Whether the store's kept session of `scope` holds `text`: the keep taken when the ask it names was presented. */
function keptHolding(page, scope, text) {
  return page.evaluate(
    ({ scope, text }) =>
      new Promise((resolve) => {
        const request = globalThis.indexedDB.open("teasescript-kept-sessions");
        request.onerror = () => resolve(false);
        request.onsuccess = () => {
          const database = request.result;
          if (!database.objectStoreNames.contains("sessions"))
            return (database.close(), resolve(false));
          const read = database.transaction("sessions").objectStore("sessions").get(scope);
          read.onerror = () => (database.close(), resolve(false));
          read.onsuccess = () => {
            database.close();
            resolve((read.result?.snapshotJson ?? "").includes(text));
          };
        };
      }),
    { scope, text },
  );
}

/** Presses the control at `selector` whose text is `text`, or the first when `text` is undefined. */
async function pressText(opened, page, selector, text) {
  if (text === undefined) return press(opened, page, selector);
  const index = await page.evaluate(
    ({ selector, text }) =>
      [...globalThis.document.querySelectorAll(selector)].findIndex(
        (element) => element.textContent.trim() === text,
      ),
    { selector, text },
  );
  if (index === -1) throw new Error(`No '${text}' at ${selector}`);
  await press(opened, page, selector, index);
}

/** Answers `step` on `page`, or makes its edit, the session waiting at `state`; a link's answer is noted in `link`. */
async function answer(opened, page, step, state, link) {
  if (step.fill) await page.locator("[data-composer-input]").fill(step.fill);
  if (pixel && (step.space || step.press)) await page.waitForTimeout(TAP_GAP_MS);
  if (step.space && pixel) {
    // A tap on the chat, as a player skips on a phone: near its top, where no control appears. On the message itself,
    // the next button appeared under the finger before that late click, which pressed it.
    const box = await page.locator(".player-composition").boundingBox();
    const at = { x: box.x + box.width / 2, y: box.y + 80 };
    const cdp = await cdpSession(opened, page);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [at] });
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  } else if (step.space) {
    await page.locator("[data-composer-input]").focus();
    await page.keyboard.press("Space");
  } else if (step.press) await pressText(opened, page, step.press, step.text);
  else if (step.type) {
    const input = page.locator("[data-composer-input]");
    await input.fill(step.type);
    await input.press("Enter");
  } else if (step.url) {
    // A link the session asked for just now opens by itself; where the browser blocks that, its button opens it.
    const settled = await until(page, (now) => now.actionId !== state.actionId, "", 3_000).then(
      () => true,
      () => false,
    );
    link.settledBy = settled ? "itself" : "button";
    if (!settled) await press(opened, page, "[data-open-url]");
  }
  if (step.form)
    await until(
      page,
      (now) =>
        now.actionId === state.actionId && JSON.stringify(now.form) === JSON.stringify(step.form),
      `No edit to ${JSON.stringify(step.form)}`,
    );
  else await until(page, (now) => now.actionId !== state.actionId, `No answer to ${step.waits}`);
}

/** One play of the package on `route`: what each step waited for, the transcript at the end, and the page's errors. */
async function trial(opened, origin, route) {
  const generated = route === "generated";
  const scope = `development-package:${PACKAGE}`;
  const { page, context, close } = await opened.page();
  const errors = [];
  const waited = [];
  const link = { settledBy: null, tabs: [], shownAfter: null, lifecycle: null };
  // A link's tab, which the Playroom opens, is noted after 2 s, with whether the Playroom's page was visible then, and
  // closed: nothing of this play happens there.
  const tabOpened = (tab) => {
    if (tab === page) return;
    void (async () => {
      await new Promise((done) => setTimeout(done, 2_000));
      const playroom = await page
        .evaluate(() => globalThis.document.visibilityState)
        .catch(() => "unread");
      link.tabs.push({ url: tab.url(), playroom });
      await tab.close().catch(() => {});
    })();
  };
  context.on("page", tabOpened);
  try {
    if (pixel) await clearOrigin(await cdpSession(opened, page), new URL(origin).origin);
    await page.addInitScript(gateProbe, probeConfig({}));
    page.on("pageerror", (error) => {
      if (countedError(error)) errors.push(String(error));
    });
    await page.goto(`${origin}/player/?package=${PACKAGE}${generated ? "" : "&dev"}`, {
      waitUntil: "commit",
    });
    await activate(opened, page, "Start", OPEN_MS);
    for (const step of STEPS) {
      let state = await until(
        page,
        (now) => now.waits !== null,
        `Nothing to answer for ${step.waits}`,
      );
      // A link the session asked for just now may have opened, and settled, before the driver saw it.
      if (step.url && state.waits !== "url" && state.settled.includes("url")) {
        waited.push("url");
        link.settledBy = "itself";
        link.shownAfter = await shownAfterLink(page, link);
        continue;
      }
      if (step.reload) {
        const by = Date.now() + STEP_MS;
        while (!(await keptHolding(page, scope, step.reload))) {
          if (Date.now() > by) throw new Error(`No keep holding ${step.reload}`);
          await page.waitForTimeout(100);
        }
        await page.reload({ waitUntil: "commit" });
        await activate(opened, page, "Continue", OPEN_MS);
        state = await until(page, (now) => now.waits !== null, "Nothing to answer after Continue");
      }
      waited.push(step.form ? `${state.waits} edit` : state.waits);
      if (state.waits !== step.waits)
        throw new Error(`Waits for ${state.waits}, not ${step.waits}`);
      await answer(opened, page, step, state, link);
      if (step.url) link.shownAfter = await shownAfterLink(page, link);
    }
    const ended = await until(page, (now) => now.status === "halted", "No end");
    await page.locator("[data-session-end-dialog]").waitFor({ timeout: STEP_MS });
    const gate = await readGate(page);
    errors.push(...gate.errors.map((error) => error.text));
    const { transcript, settled } = ended;
    return { ok: errors.length === 0, waited, transcript, settled, link, errors };
  } catch (error) {
    // The last inputs the page received, to tell a press that never arrived from one the Playroom did not take.
    const inputs = await readGate(page).then(
      (gate) => gate.inputs.slice(-12),
      () => null,
    );
    return { ok: false, error: String(error?.stack ?? error), waited, link, inputs, errors };
  } finally {
    context.off("page", tabOpened);
    if (pixel)
      await cdpSession(opened, page)
        .then((cdp) => clearOrigin(cdp, new URL(origin).origin))
        .catch(() => {});
    await close();
  }
}

/**
 * After the link: the Playroom's tab brought to the front once the link's tab closed, and whether its page is visible
 * there; and its visibility changes so far.
 */
async function shownAfterLink(page, link) {
  await page.waitForTimeout(3_000);
  await page.bringToFront();
  link.lifecycle = (await readGate(page)).lifecycle.map(
    ({ type, visibility }) => `${type}:${visibility}`,
  );
  return page.evaluate(() => globalThis.document.visibilityState);
}

let host = null;
let opened = null;
let reversed = null;
let exitCode = 1;
try {
  host = await startGateHost({
    tree: values.tree,
    packagesRoot: values.packages,
    playerApp: values["player-app"],
  });
  const origin = pixel ? `http://localhost:${host.port}` : host.origin;
  opened = await openEngine(values.engine, { origins: [origin] });
  if (pixel) {
    adb(opened.serial, "reverse", `tcp:${host.port}`, `tcp:${host.port}`);
    reversed = { serial: opened.serial, port: host.port };
  }
  const generated = await trial(opened, origin, "generated");
  const preview = await trial(opened, origin, "preview");
  const same =
    JSON.stringify([generated.waited, generated.transcript, generated.settled]) ===
    JSON.stringify([preview.waited, preview.transcript, preview.settled]);
  const ok = generated.ok && preview.ok && same && passes(generated);
  appendFileSync(
    values.out,
    `${JSON.stringify({ engine: values.engine, package: PACKAGE, version: opened.version, ok, generated, preview })}\n`,
  );
  console.log(
    `generated-asks ${values.engine} ${PACKAGE}: ${ok ? "ok" : `FAILED ${JSON.stringify({ generated, preview }).slice(0, 900)}`}`,
  );
  exitCode = ok ? 0 : 1;
} catch (error) {
  if (!(error instanceof CannotRun)) throw error;
  console.error(`player-gate: cannot run: ${error.message}`);
  exitCode = 2;
} finally {
  await opened?.close().catch((error) => console.error(`player-gate: closing failed: ${error}`));
  if (reversed !== null)
    try {
      adb(reversed.serial, "reverse", "--remove", `tcp:${reversed.port}`);
    } catch (error) {
      console.error(`player-gate: removing the reverse failed: ${error}`);
    }
  await host?.close();
}
process.exit(exitCode);
