// A session of generated code on its package address in a real browser (#2831, #2830's smallest proof, #3029): the
// package `--package` names (`PACKAGES`) at `/player/?package=<id>`, started; its wait observed in the Playroom's host
// object; the page hidden, as a player leaves it; its keep read from the kept-session store; the page reloaded before
// the wait's deadline; Continue; the wait completing at the kept scene time, the package's last `say` and the end
// dialog. Before that, the same keep made invalid in the store (`refusedTrial`): the reloaded page offers Start alone,
// whose click begins anew. A pass or fail with what it observed, not a scenario of `drive.mjs`. First, on a host that
// serves the same build and no development package (`confinement`): the build's engine Worker, started on `/player/` as
// a page can start it, unnamed or under any name, refuses a `prepare` that carries a build and imports nothing of it,
// and loads no package's build; `/player/?package=absent` shows the route's notice, and its own Worker
// refuses a build sent to it; and an id or a redirect never makes a Worker load a manifest or a file it names from
// anywhere but its package's own address on its own origin (`..`, and a redirect to a second origin). A package address
// plays only generated code
// (#1695): the kit of a checkout before that measures the interpreter. From the instrumented variant's bridge log and the
// probe's records it measures the keep after hiding (its capture, size and commit), the restore, and the first
// publication after the Continue press (`measures`).
//   PLAYWRIGHT_PACKAGE=<package.json> node tools/player-gate/generated-wait.mjs --engine chromium|firefox|webkit|pixel
//     [--route generated] [--package wait-say|timer-block-wait] --tree TREE --player-app DIR --packages DIR --out FILE
// `--packages` holds `wait-say/main.tease`, a copy of `tests/helpers/generated-waiting/modules/wait-say.tease`, whose
// build the confinement sends whatever `--package` plays.
// The build at `--player-app` gives the driver the host object: a gate variant (`variants/vite.config.mjs`). On the
// Pixel (PIXEL_SERIAL set, under the phone lock) the host is reached through `adb reverse`, the page is hidden by
// `KEYCODE_HOME` and brought back, and the reload is the page's own. Exit 0 when it passed, 1 when not, 2 when the kit
// cannot run. First it releases every host, reverse and browser it set up; a reverse stays, and is named, while Chrome
// may have a tab on its port (`removeReverse`).
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import { clearOrigin } from "./lib/cdp.mjs";
import {
  adb,
  cannotRun,
  CannotRun,
  cdpSession,
  openEngine,
  phoneBattery,
  removeReverse,
} from "./lib/engines.mjs";
import { startGateHost } from "./lib/host.mjs";
import { countedError, gateProbe, probeConfig } from "./lib/probe.mjs";
import { activate, pollUntil, readGate, waitForState } from "./lib/player.mjs";

/** The package whose build the confinement sends, from `--packages`. */
const CONFINED = "wait-say";
/**
 * Each package with the wait its keep is made at, whether a timer's block runs there, and its end. `timer-block-wait`
 * is written here and built by its host. A block preempts the main wait, which stands still meanwhile
 * (docs/runtime/TIME-AND-MEDIA.md, "Timers and scene time"): the block waits from 1 s to 21 s, so the 10 s wait ends
 * at 30 s.
 */
const PACKAGES = {
  "wait-say": {
    source: null,
    waiting: { transcript: "before", deadlineMs: 20_000 },
    block: false,
    ended: { transcript: "before|after", atMs: 20_000 },
  },
  "timer-block-wait": {
    source: [
      'say "before", instant',
      "timer async 1 s {",
      '  say "block", instant',
      "  wait 20 s",
      '  say "block done", instant',
      "}",
      "wait 10 s",
      'say "after", instant',
      "exit",
      "",
    ].join("\n"),
    waiting: { transcript: "before|block", deadlineMs: 21_000 },
    block: true,
    ended: { transcript: "before|block|block done|after", atMs: 30_000 },
  },
};
const OPEN_MS = 120_000;
/** How long a keep may take after the page was hidden. */
const KEPT_MS = 30_000;
/** How long the page stays shown while it waits, so that the keep holds scene time that moved on. */
const SHOWN_MS = 3_000;
/** How late the session may end, past the package's end in scene time and past its rest in wall time after Continue. */
const LATE_MS = 2_000;
const CHROME = "com.android.chrome/com.google.android.apps.chrome.Main";

const { values } = parseArgs({
  options: {
    engine: { type: "string" },
    route: { type: "string", default: "generated" },
    package: { type: "string", default: CONFINED },
    tree: { type: "string" },
    "player-app": { type: "string" },
    packages: { type: "string" },
    out: { type: "string" },
  },
});
if (!values.engine || !values.tree || !values["player-app"] || !values.packages || !values.out) {
  console.error(
    "player-gate: cannot run: usage: generated-wait.mjs --engine E --tree TREE --player-app DIR --packages DIR --out FILE",
  );
  process.exit(2);
}
const pixel = values.engine === "pixel";
if (values.route !== "generated") {
  console.error(
    "player-gate: cannot run: --route is generated: a package address plays only generated code (#1695), and a checkout before that measures today's engine",
  );
  process.exit(2);
}
const PACKAGE = values.package;
if (!Object.hasOwn(PACKAGES, PACKAGE)) {
  console.error(`player-gate: cannot run: --package is one of ${Object.keys(PACKAGES).join(", ")}`);
  process.exit(2);
}
const PLAYED = PACKAGES[PACKAGE];
const SCOPE = `development-package:${PACKAGE}`;
const PRESS = ["pointerdown", "touchstart", "click"];

/** What the Playroom's host object shows of its session, read in the page. */
function shown(page) {
  return page.evaluate(() => {
    const session = globalThis.__gatePlayer?.session.value ?? null;
    if (session === null) return null;
    const { state } = session;
    return {
      status: state.status,
      foreground: state.foregroundAction?.kind ?? null,
      deadlineMs: state.foregroundAction?.deadlineMs ?? null,
      currentSessionTimeMs: state.currentSessionTimeMs,
      observedSessionTimeMs: state.observedSessionTimeMs,
      transcript: session.transcriptEntries.map((entry) => entry.text),
    };
  });
}

/** Polls `shown` until `predicate` holds, or fails naming `what` after `timeoutMs`. */
const until = (page, predicate, timeoutMs, what) =>
  pollUntil(page, shown, predicate, timeoutMs, what);

/**
 * The kept session of the route's scope as the store holds it: its save's length, observed scene time, and whether it
 * holds a running block's frame.
 */
function stored(page) {
  return page.evaluate(
    (scope) =>
      new Promise((resolve) => {
        const request = globalThis.indexedDB.open("teasescript-kept-sessions");
        request.onerror = () => resolve(null);
        request.onsuccess = () => {
          const database = request.result;
          if (!database.objectStoreNames.contains("sessions"))
            return (database.close(), resolve(null));
          const read = database.transaction("sessions").objectStore("sessions").get(scope);
          read.onerror = () => (database.close(), resolve(null));
          read.onsuccess = () => {
            database.close();
            const text = read.result?.snapshotJson ?? null;
            if (text === null) return resolve(null);
            const observed = /"observedSessionTimeMs":(\d+(?:\.\d+)?)/u.exec(text);
            resolve({
              characters: text.length,
              save: text.startsWith('{"format":"teasescript-save"'),
              observedMs: observed === null ? null : Number(observed[1]),
              block: text.includes('"kind":"block"'),
            });
          };
        };
      }),
    SCOPE,
  );
}

/**
 * Makes the route's kept session invalid where it is stored: its save's observed scene time a text, which no save holds.
 * Gives whether it was changed.
 */
function invalidate(page) {
  return page.evaluate(
    (scope) =>
      new Promise((resolve) => {
        const request = globalThis.indexedDB.open("teasescript-kept-sessions");
        request.onerror = () => resolve(false);
        request.onsuccess = () => {
          const database = request.result;
          const transaction = database.transaction("sessions", "readwrite");
          const sessions = transaction.objectStore("sessions");
          let changed = false;
          const read = sessions.get(scope);
          read.onsuccess = () => {
            const record = read.result;
            const text = record?.snapshotJson;
            if (typeof text !== "string") return;
            const invalid = text.replace(
              /"observedSessionTimeMs":(\d+(?:\.\d+)?)/u,
              '"observedSessionTimeMs":"$1"',
            );
            if (invalid === text) return;
            sessions.put({ ...record, snapshotJson: invalid });
            changed = true;
          };
          transaction.oncomplete = () => (database.close(), resolve(changed));
          transaction.onerror = transaction.onabort = () => (database.close(), resolve(false));
        };
      }),
    SCOPE,
  );
}

/** The instrumented variant's bridge log and the probe's records, read in the page. */
function logs(page) {
  return page.evaluate(() => ({
    bridge: globalThis.__gateBridgeLog ?? [],
    gate: globalThis.__gate,
  }));
}

/** `op`'s first request posted at or after `after` in `bridge`: when it was posted and replied, and its reply's size. */
function request(bridge, op, after) {
  const post = bridge.find((entry) => entry.dir === "post" && entry.op === op && entry.at >= after);
  if (post === undefined) return null;
  const reply = bridge.find((entry) => entry.dir === "reply" && entry.id === post.id);
  return {
    postMs: post.at,
    replyMs: reply?.at ?? null,
    ms: reply === undefined ? null : reply.at - post.at,
    size: reply?.size ?? null,
  };
}

/** The keep after the page was hidden: the bridge's capture, and the store's first commit of this scope after it. */
function keepMeasure({ bridge, gate }) {
  const hidden = gate.lifecycle.find(
    (event) => event.type === "visibilitychange" && event.visibility === "hidden",
  );
  if (hidden === undefined) return null;
  const commit = gate.transactions.find(
    (transaction) =>
      transaction.start >= hidden.t &&
      transaction.outcome === "complete" &&
      transaction.puts.some((put) => put.store === "sessions" && put.scope === SCOPE),
  );
  const put = commit?.puts.find((entry) => entry.store === "sessions" && entry.scope === SCOPE);
  return {
    hiddenMs: hidden.t,
    capture: request(bridge, "captureKeep", hidden.t),
    commitMs: commit === undefined ? null : commit.end - hidden.t,
    characters: put?.length ?? null,
    observedMs: put?.observedMs ?? null,
  };
}

/** On the reloaded page: the restore, and the first publication after the Continue press (the `continue` reply). */
function continueMeasure({ bridge, gate }) {
  const press = gate.inputs.find((input) => input.trusted && PRESS.includes(input.type));
  const restore = request(bridge, "restoreKept", 0);
  if (press === undefined) return { pressMs: null, restore, continued: null };
  const continued = request(bridge, "continue", press.t);
  return {
    pressMs: press.t,
    restore,
    restoreFromPressMs: restore?.replyMs == null ? null : restore.replyMs - press.t,
    continued,
    firstPublicationFromPressMs: continued?.replyMs == null ? null : continued.replyMs - press.t,
  };
}

/** The URL of the build's engine Worker entry, as a page of the build constructs it. */
function engineWorkerUrl() {
  const worker = readdirSync(join(values["player-app"], "assets")).find((file) =>
    /^engine\.worker-.*\.js$/u.test(file),
  );
  if (worker === undefined) throw new Error("The Playroom build has no engine Worker");
  return `/player/assets/${worker}`;
}

/**
 * Installed in a page (`addInitScript`): `__gatePrepares(engine, sources, firstId)` sends `prepare` with each of
 * `sources` to the engine Worker `engine`, in order, from request `firstId` on, and gives the replies and whether a
 * module reported its import; with `keep`, it also keeps each engine Worker the page constructs (`__gateEngines`),
 * each with the promise of its `ready` (`gateReady`): a request posted before its host listens is lost.
 */
function installPrepares(keep) {
  globalThis.__gatePrepares = async (engine, sources, firstId) => {
    let imported = false;
    const replies = new Map();
    engine.addEventListener("message", ({ data }) => {
      if (data?.gateImported === true) imported = true;
      else if (data?.kind === "reply") replies.get(data.id)?.(data);
    });
    const answered = [];
    for (const [index, source] of sources.entries()) {
      const id = firstId + index;
      answered.push(
        await new Promise((resolve) => {
          replies.set(id, resolve);
          setTimeout(() => resolve({ timedOut: true, source: source.kind }), 30_000);
          engine.postMessage({
            v: 1,
            kind: "request",
            id,
            session: null,
            basis: null,
            op: "prepare",
            args: { source },
          });
        }),
      );
    }
    // A module's top level runs at its import, before any reply about it: a marker it posted has arrived by now.
    return { answered, imported };
  };
  if (!keep) return;
  const Native = globalThis.Worker;
  globalThis.__gateEngines = [];
  globalThis.Worker = class extends Native {
    constructor(...args) {
      super(...args);
      this.gateReady = new Promise((resolve) =>
        this.addEventListener("message", ({ data }) => data?.kind === "ready" && resolve()),
      );
      globalThis.__gateEngines.push(this);
    }
  };
}

/**
 * The package's publication at `origin`, its module marked to report its import (`gateImported`) to the page: its
 * manifest, which names the marked module, and `texts`, each file's by its name.
 */
async function markedPublication(origin) {
  const read = async (name) => {
    const reply = await fetch(`${origin}/dev-package/${CONFINED}/${name}`);
    if (!reply.ok) throw new CannotRun(`${name} of ${CONFINED}: HTTP ${reply.status}`);
    return reply.text();
  };
  const manifest = JSON.parse(await read("manifest.json"));
  const { build } = manifest;
  const module = `globalThis.postMessage?.({ gateImported: true });\n${await read(build.module.name)}`;
  const sha256 = createHash("sha256").update(module).digest("hex");
  const name = `${CONFINED}-${sha256.slice(0, 12)}.mjs`;
  build.module = { name, size: Buffer.byteLength(module), sha256 };
  const texts = new Map([
    ["manifest.json", JSON.stringify(manifest)],
    [build.table.name, await read(build.table.name)],
    [name, module],
  ]);
  return { build, texts };
}
let marked = null;
/** Answers `name`, a file of the marked publication, to any origin; 404 for any other. */
function answerMarked(response, name) {
  const text = marked.texts.get(name);
  response.writeHead(text === undefined ? 404 : 200, {
    "Content-Type": "application/json",
    "Access-Control-Allow-Origin": "*",
    "Cache-Control": "no-store",
  });
  response.end(text);
}

/** What the host without development packages and the second origin were asked for a build. */
const fetched = { root: 0, foreign: 0 };
/** The second origin, to which that host redirects one package's endpoint. */
let foreignOrigin = null;

/**
 * The host without development packages' own responses: the marked publication at its root, where `..` would lead, and at
 * the address of package `redirected` a redirect to the second origin, which serves it to any origin.
 */
function escapes(request, response, pathname) {
  if (marked.texts.has(pathname.slice(1))) {
    fetched.root += 1;
    answerMarked(response, pathname.slice(1));
    return true;
  }
  const redirected = "/dev-package/redirected/";
  if (pathname.startsWith(redirected)) {
    response.writeHead(302, { Location: `${foreignOrigin}/${pathname.slice(redirected.length)}` });
    response.end();
    return true;
  }
  return false;
}

/**
 * What a host that serves this build and no development package does with generated code (`origin`): the Worker
 * started on plain `/player/` under each of the names a page can give, and the Worker the package address's page starts
 * for a package the server does not have, each sent a `prepare` that carries the package's build (its module marked
 * to report its import) and one of the package by id.
 */
async function confinement(opened, origin) {
  const table = marked.texts.get(marked.build.table.name);
  const module = marked.texts.get(marked.build.module.name);
  const sources = [
    { kind: "build", ...marked.build, table, module },
    { kind: "package", id: CONFINED },
  ];
  const url = engineWorkerUrl();
  const plain = await opened.page();
  let workers;
  let escaped;
  try {
    await plain.page.addInitScript(installPrepares, false);
    await plain.page.goto(`${origin}/player/`, { waitUntil: "commit" });
    workers = await plain.page.evaluate(
      async ({ url, sources }) => {
        const results = [];
        for (const name of [undefined, "teasescript-engine-generated", "generated"]) {
          const engine = new globalThis.Worker(url, { type: "module", name });
          const started = await new Promise((resolve) => {
            engine.addEventListener("error", (event) => resolve(`error: ${String(event.message)}`));
            engine.addEventListener(
              "message",
              ({ data }) => data?.kind === "ready" && resolve("ready"),
            );
            setTimeout(() => resolve("no ready within 30 s"), 30_000);
          });
          if (started !== "ready") {
            results.push({ name: name ?? null, started });
            engine.terminate();
            continue;
          }
          results.push({
            name: name ?? null,
            ...(await globalThis.__gatePrepares(engine, sources, 1)),
          });
          engine.terminate();
        }
        return results;
      },
      { url, sources },
    );
    // An id that leads out of the package's address, and an address that redirects to the second origin, each with its
    // manifest still to read and with the build that names.
    escaped = await plain.page.evaluate(
      async ({ url, named }) => {
        const engine = new globalThis.Worker(url, { type: "module" });
        await new Promise((resolve) => {
          engine.addEventListener("message", ({ data }) => data?.kind === "ready" && resolve());
          setTimeout(resolve, 30_000);
        });
        const sources = ["..", "redirected"].flatMap((id) => [
          { kind: "package", id },
          { kind: "package", id, named },
        ]);
        const answered = await globalThis.__gatePrepares(engine, sources, 1);
        engine.terminate();
        return answered;
      },
      { url, named: marked.build },
    );
  } finally {
    await plain.close();
  }
  console.log(`generated-wait ${values.engine} ${values.route}: plain page's Workers answered`);
  const route = await opened.page();
  let absent;
  try {
    // The page's own engine Worker, kept as it is constructed.
    await route.page.addInitScript(installPrepares, true);
    await route.page.goto(`${origin}/player/?package=absent`, { waitUntil: "commit" });
    await route.page.getByText("This Tease can't be opened").waitFor({ timeout: OPEN_MS });
    absent = await route.page.evaluate(async (sources) => {
      const engine = globalThis.__gateEngines[0];
      if (engine === undefined) return { notice: true, worker: false };
      const ready = await Promise.race([
        engine.gateReady.then(() => true),
        new Promise((resolve) => setTimeout(() => resolve(false), 30_000)),
      ]);
      if (!ready) return { notice: true, worker: true, ready };
      // Request IDs past any the page's own client sent.
      return {
        notice: true,
        worker: true,
        ...(await globalThis.__gatePrepares(engine, sources, 1_000_000)),
      };
    }, sources);
  } finally {
    await route.close();
  }
  console.log(
    `generated-wait ${values.engine} ${values.route}: the absent package's route answered`,
  );
  const refusedAll = ({ answered = [], imported }) =>
    !imported &&
    answered[0]?.ok === false &&
    answered[0].error?.code === "arguments" &&
    answered[1]?.ok === false;
  const escapesRefused =
    !escaped.imported &&
    escaped.answered.every((reply) => reply.ok === false) &&
    fetched.root === 0 &&
    fetched.foreign === 0;
  return {
    ok: workers.every(refusedAll) && absent.worker && refusedAll(absent) && escapesRefused,
    workers,
    absent,
    escaped: { ...escaped, fetched: { ...fetched } },
  };
}

/**
 * On `page`, a fresh page of `opened`: the package started on `origin`, its wait observed, the page hidden, and its keep
 * read from the store, which it gives; `mark` names each step's time. A page error the probe counts goes to `errors`.
 */
async function keptAtWait(opened, page, origin, mark, errors) {
  const cdp = await cdpSession(opened, page);
  if (pixel) await clearOrigin(cdp, new URL(origin).origin);
  await page.addInitScript(gateProbe, probeConfig({}));
  page.on("pageerror", (error) => {
    if (countedError(error)) errors.push(String(error));
  });
  await page.goto(`${origin}/player/?package=${PACKAGE}`, { waitUntil: "commit" });
  await activate(opened, page, "Start", OPEN_MS);
  mark("started");
  const waiting = await until(
    page,
    (state) =>
      state.foreground === "delay" &&
      state.status === "waiting" &&
      state.transcript.join("|") === PLAYED.waiting.transcript,
    OPEN_MS,
    "No wait after Start",
  );
  mark("waiting");
  if (waiting.deadlineMs !== PLAYED.waiting.deadlineMs)
    throw new Error(`The wait is not the package's: ${JSON.stringify(waiting)}`);
  await page.waitForTimeout(SHOWN_MS);
  // The keep the hiding makes observes time first, so it holds the scene time that moved while the page was shown;
  // an earlier keep, if any, holds less. The page's own view may not have observed time since the wait began.
  const hiddenMs = SHOWN_MS / 2;
  // The page hidden: the probe's hidden `visibilitychange` on the desktop, the phone's home key on the Pixel.
  if (pixel) {
    adb(opened.serial, "shell", "input", "keyevent", "KEYCODE_HOME");
    await sleep(5000);
    adb(opened.serial, "shell", "am", "start", "-n", CHROME);
    await sleep(2000);
  } else await page.evaluate(() => globalThis.__gateHide());
  mark("hidden");
  const keptBy = Date.now() + KEPT_MS;
  let kept = await stored(page);
  while (
    (kept === null || kept.observedMs === null || kept.observedMs < hiddenMs) &&
    Date.now() < keptBy
  ) {
    await page.waitForTimeout(100);
    kept = await stored(page);
  }
  if (kept === null || kept.observedMs === null || kept.observedMs < hiddenMs)
    throw new Error(`The hidden page's keep not within ${KEPT_MS} ms: ${JSON.stringify(kept)}`);
  mark("kept");
  if (!kept.save) throw new Error("The kept state is not a save of generated code");
  if (kept.observedMs >= PLAYED.waiting.deadlineMs)
    throw new Error(`Kept past the wait's deadline: ${kept.observedMs} ms`);
  if (kept.block !== PLAYED.block)
    throw new Error(`The keep ${PLAYED.block ? "holds no" : "holds a"} running block's frame`);
  errors.push(...(await readGate(page)).errors.map((error) => error.text));
  return kept;
}

async function closeTrialPage(opened, page, origin, close) {
  if (pixel)
    await cdpSession(opened, page)
      .then((cdp) => clearOrigin(cdp, new URL(origin).origin))
      .catch(() => {});
  await close();
}

/**
 * The keep made invalid in the store, then a real reload: the start page offers Start alone, as for a kept session that
 * cannot be read (docs/ui/player-ui/SESSION.md, "Session start and user activation"), and its click begins anew,
 * a `start` request and no `continue` (the instrumented bridge's log), reaching the package's wait before the keep's
 * scene time.
 */
async function refusedTrial(opened, origin) {
  const { page, close } = await opened.page();
  const errors = [];
  const marks = {};
  const mark = (name) => (marks[name] = Date.now());
  try {
    const kept = await keptAtWait(opened, page, origin, mark, errors);
    if (!(await invalidate(page))) throw new Error("The keep was not made invalid");
    const changed = await stored(page);
    if (changed === null || changed.observedMs !== null)
      throw new Error(`The stored keep is not the invalid one: ${JSON.stringify(changed)}`);
    mark("invalidated");
    await page.reload({ waitUntil: "commit" });
    mark("reloaded");
    // The Playroom's own choice, made once it has checked the kept session, and what the start page renders of it.
    await waitForState(
      page,
      "(state) => state.start?.enabled === true",
      OPEN_MS,
      "No start control after the reload",
    );
    const offered = await page.evaluate(() => {
      const area = globalThis.document.querySelector("[data-session-activation]");
      return {
        activation: globalThis.__gatePlayer.activation.value,
        outdated: globalThis.__gatePlayer.outdatedSession.value ?? null,
        controls: [...(area?.querySelectorAll("button") ?? [])].map((button) =>
          button.textContent.trim(),
        ),
        notice: globalThis.document.querySelector("[data-outdated-session]") !== null,
      };
    });
    mark("offered");
    const startAlone =
      offered.activation === "start" &&
      offered.outdated === null &&
      offered.controls.length === 1 &&
      offered.controls[0] === "Start" &&
      !offered.notice;
    if (!startAlone) return { ok: false, error: "Not Start alone", kept, offered, marks, errors };
    await activate(opened, page, "Start", OPEN_MS);
    mark("pressed");
    const fresh = await until(
      page,
      (state) =>
        state.foreground === "delay" &&
        state.status === "waiting" &&
        state.transcript.join("|") === PLAYED.waiting.transcript,
      OPEN_MS,
      "No wait after Start",
    );
    mark("waiting again");
    errors.push(...(await readGate(page)).errors.map((error) => error.text));
    const { bridge, gate } = await logs(page);
    const press = gate.inputs.find((input) => input.trusted && PRESS.includes(input.type));
    const begun = {
      start: press !== undefined && request(bridge, "start", press.t) !== null,
      continued: bridge.some((entry) => entry.dir === "post" && entry.op === "continue"),
    };
    return {
      ok:
        errors.length === 0 &&
        begun.start &&
        !begun.continued &&
        fresh.observedSessionTimeMs < kept.observedMs,
      kept,
      offered,
      begun,
      fresh,
      marks,
      errors,
    };
  } catch (error) {
    return { ok: false, error: String(error?.stack ?? error), marks, errors };
  } finally {
    await closeTrialPage(opened, page, origin, close);
  }
}

/** The valid keep and a real reload while its wait runs: Continue goes on from it to the package's end. */
async function trial(opened, origin) {
  const { page, close } = await opened.page();
  const errors = [];
  const marks = {};
  const measures = {};
  const mark = (name) => (marks[name] = Date.now());
  try {
    const kept = await keptAtWait(opened, page, origin, mark, errors);
    measures.keep = keepMeasure(await logs(page));
    // A real reload while it waits: the page and its Worker go, and the start page offers Continue.
    await page.reload({ waitUntil: "commit" });
    mark("reloaded");
    // The time a continuation takes counts from the press, so that a restarted wait first observed late cannot pass.
    await activate(opened, page, "Continue", OPEN_MS, async () => mark("pressed"));
    mark("continued");
    const resumed = await until(
      page,
      (state) => state.foreground === "delay",
      OPEN_MS,
      "No wait after Continue",
    );
    mark("resumed");
    const { atMs } = PLAYED.ended;
    const ended = await until(
      page,
      (state) => state.status === "halted",
      atMs + OPEN_MS,
      "No end after the wait",
    );
    mark("ended");
    await page.locator("[data-session-end-dialog]").waitFor({ timeout: OPEN_MS });
    mark("endDialog");
    errors.push(...(await readGate(page)).errors.map((error) => error.text));
    measures.continue = continueMeasure(await logs(page));
    // Continued, not started again: it resumed at the kept scene time or later, and ended at its end within the rest
    // of the play after the press, and within less than a whole play, which a restart takes at least.
    const pressedToEnd = marks.ended - marks.pressed;
    return {
      ok:
        errors.length === 0 &&
        ended.transcript.join("|") === PLAYED.ended.transcript &&
        resumed.transcript.join("|") === PLAYED.waiting.transcript &&
        resumed.deadlineMs === PLAYED.waiting.deadlineMs &&
        resumed.observedSessionTimeMs >= kept.observedMs &&
        ended.currentSessionTimeMs >= atMs &&
        ended.currentSessionTimeMs < atMs + LATE_MS &&
        pressedToEnd < atMs - kept.observedMs + LATE_MS &&
        pressedToEnd < atMs,
      kept,
      resumed,
      ended,
      marks,
      measures,
      errors,
    };
  } catch (error) {
    return { ok: false, error: String(error?.stack ?? error), marks, measures, errors };
  } finally {
    await closeTrialPage(opened, page, origin, close);
  }
}

const hosts = [];
const servers = [];
const reversed = [];
let opened = null;
let empty = null;
let written = null;
let exitCode = 1;

/** The origin of a server listening on `port` of this machine, reached through `adb reverse` on the Pixel. */
function reached(port) {
  if (!pixel) return `http://127.0.0.1:${port}`;
  const serial = process.env.PIXEL_SERIAL ?? cannotRun("PIXEL_SERIAL is not set");
  adb(serial, "reverse", `tcp:${port}`, `tcp:${port}`);
  reversed.push({ serial, port });
  return `http://localhost:${port}`;
}

/** Starts a gate host of the build over `packagesRoot`, with its own responses `answer`, and gives its origin. */
async function served(packagesRoot, answer = null) {
  const host = await startGateHost({
    tree: values.tree,
    packagesRoot,
    playerApp: values["player-app"],
    answer,
  });
  hosts.push(host);
  return pixel ? reached(host.port) : host.origin;
}

/** Starts the second origin, which serves the marked publication, each request counted. */
async function foreign() {
  const server = createServer((request, response) => {
    fetched.foreign += 1;
    answerMarked(response, (request.url ?? "/").slice(1));
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  servers.push(server);
  return reached(server.address().port);
}

try {
  // A package written here is served from its own folder, built by the host from its file.
  if (PLAYED.source !== null) {
    written = mkdtempSync(join(tmpdir(), "generated-wait-package-"));
    mkdirSync(join(written, PACKAGE));
    writeFileSync(join(written, PACKAGE, "main.tease"), PLAYED.source);
  }
  const origin = await served(written ?? values.packages);
  const packaged = written === null ? origin : await served(values.packages);
  marked = await markedPublication(packaged);
  // A host of the same build that serves no development package.
  empty = mkdtempSync(join(tmpdir(), "generated-wait-"));
  foreignOrigin = await foreign();
  const elsewhere = await served(empty, escapes);
  opened = await openEngine(values.engine, { origins: [origin, elsewhere] });
  const battery = pixel ? phoneBattery(opened.serial) : null;
  const confined = await confinement(opened, elsewhere);
  const refused = await refusedTrial(opened, origin);
  console.log(
    `generated-wait ${values.engine} ${values.route} ${PACKAGE}: the invalid keep ${refused.ok ? "was refused" : "FAILED"}`,
  );
  const played = await trial(opened, origin);
  const result = !confined.ok
    ? {
        ...played,
        ok: false,
        error: "Generated code ran, or was not refused, on a host without development packages",
        confinement: confined,
        refused,
      }
    : !refused.ok
      ? {
          ...played,
          ok: false,
          error: "The invalid keep was not refused, or Start did not begin anew",
          confinement: confined,
          refused,
        }
      : { ...played, confinement: confined, refused };
  appendFileSync(
    values.out,
    `${JSON.stringify({ engine: values.engine, route: values.route, package: PACKAGE, version: opened.version, battery, ...result })}\n`,
  );
  console.log(
    `generated-wait ${values.engine} ${values.route} ${PACKAGE}: ${result.ok ? "ok" : `FAILED ${result.error ?? JSON.stringify(result).slice(0, 600)}`}`,
  );
  exitCode = result.ok ? 0 : 1;
} catch (error) {
  if (!(error instanceof CannotRun)) throw error;
  console.error(`player-gate: cannot run: ${error.message}`);
  exitCode = 2;
} finally {
  await opened?.close().catch((error) => console.error(`player-gate: closing failed: ${error}`));
  for (const { serial, port } of reversed)
    try {
      await removeReverse(serial, port);
    } catch (error) {
      console.error(`player-gate: removing the reverse of ${port} failed: ${error}`);
    }
  for (const host of hosts) await host.close();
  for (const server of servers) await new Promise((done) => server.close(done));
  if (empty !== null) rmSync(empty, { recursive: true, force: true });
  if (written !== null) rmSync(written, { recursive: true, force: true });
}
process.exit(exitCode);
