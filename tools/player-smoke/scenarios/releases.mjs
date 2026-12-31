// The Playroom browser smoke's releases of one Tease on its own address (#6334): a kept session plays out on the release
// it started with after a newer one is published, and a Start plays the release that is latest at its press. The
// expected answers are the owner's (97726 and 97852 on #6334) and the coordinator's plan decision (98513), written
// before the build ran.
import { deepStrictEqual } from "node:assert";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { publishRelease } from "../../../dist/playground/package-releases.js";
import { publishedFile } from "../../../dist/player/publication/publish-build.js";
import { OLDEST_RUNTIME_ABI } from "../../../dist/src/runtime/entries/abi.js";
import {
  addInitScript,
  assertEqual,
  clickLabelled,
  delay,
  evaluate,
  navigate,
  physicalClick,
  pressEscape,
  removeInitScript,
  setInputFiles,
  setViewport,
  value,
  waitFor,
  waitForKept,
  waitUntil,
} from "../driver.mjs";
import { heldRoutes } from "../held-routes.mjs";
import { ANSWER_WAITS } from "../page-clock.mjs";
import { startSmokeServer } from "../server.mjs";
import { debugMenuOn } from "./debug-recording.mjs";
import { tone } from "./generated-media.mjs";

const ID = "release-probe";
const SCOPE = `development-package:${ID}`;
const CLIP = "sounds/clip.wav";
/** Each publication's clip: the same path, other bytes, told apart by their duration in seconds. */
const SECONDS = { A: 12, B: 8, C: 4, D: 6, E: 10 };

const source = (word) => `---
title: "Release probe"
---
let visits = load("visits", default: 0)
visits += 1
save visits as "visits"
say "Opening ${word}."
playAudio "${CLIP}"
say "After the clip ${word}."
let first = askChoice 1: "First choice", 2: "Other choice"
exit
`;

/**
 * The package folder, published as the host does: `publish(word)` writes that version and gives its release's name;
 * `write` writes it without publishing. With `camera`, the Tease asks for a photo first.
 */
export async function releasedPackage(root) {
  await rm(join(root, ".releases", ID), { recursive: true, force: true });
  const folder = join(root, ID);
  await rm(folder, { recursive: true, force: true });
  await mkdir(join(folder, "sounds"), { recursive: true });
  const names = {};
  const write = async (word, text = word, camera = false) => {
    const script = source(text);
    await writeFile(
      join(folder, "main.tease"),
      camera ? script.replace('say "Opening', 'let photo = takePhoto()\nsay "Opening') : script,
    );
    await writeFile(join(folder, CLIP), tone(SECONDS[word] * 1_000));
  };
  const read = async (word, file) =>
    JSON.parse(
      gunzipSync(await readFile(join(root, ".releases", ID, names[word], file))).toString(),
    );
  return {
    names,
    write,
    async publish(word, text = word, camera = false) {
      await write(word, text, camera);
      names[word] = await publishRelease(root, ID);
      return names[word];
    },
    remove: (word) => rm(join(root, ".releases", ID, names[word]), { recursive: true }),
    manifest: (word) => read(word, "manifest.json.gz"),
    /** The route end of `word`'s table, which every load of its build asks for. */
    async table(word) {
      const { build } = await this.manifest(word);
      return `/releases/${names[word]}/${build.table.name}`;
    },
    /** The answers that make `word` the release of an older engine: its manifest, and the table that names. */
    async older(word) {
      const manifest = await this.manifest(word);
      const { code, table } = manifest.build;
      const runtimeAbi = OLDEST_RUNTIME_ABI - 1;
      const older = { ...(await read(word, `${table.name}.gz`)), runtimeAbi };
      const file = publishedFile("older", "table.json", JSON.stringify(older));
      const build = { ...manifest.build, code: { ...code, runtimeAbi }, table: file };
      const route = `/releases/${names[word]}/`;
      return [
        [`${route}manifest.json`, { ...manifest, build }],
        [`${route}${file.name}`, older],
      ];
    },
  };
}

/**
 * Records, in the document's dataset where any world reads it, each play of a medium, attached or not: its source,
 * duration and the position it started from (`plays`), and the last position of the one playing (`clip`).
 */
// The script runs before the document's own element exists, so each write looks it up then.
export const WATCH_PLAYS = `const seen = new WeakSet();
const data = () => document.documentElement.dataset;
const play = HTMLMediaElement.prototype.play;
HTMLMediaElement.prototype.play = function () {
  if (!seen.has(this)) {
    seen.add(this);
    this.addEventListener('playing', () => {
      const plays = JSON.parse(data().plays ?? '[]');
      plays.push({ source: this.currentSrc, duration: this.duration, from: this.currentTime });
      data().plays = JSON.stringify(plays);
    });
    this.addEventListener('timeupdate', () => {
      data().clip = JSON.stringify({ source: this.currentSrc, at: this.currentTime });
    });
  }
  return play.call(this);
};`;

const PLAYS = "JSON.parse(document.documentElement.dataset.plays ?? '[]')";

const CLIP_AT = (seconds) =>
  `((clip) => clip !== null && clip.source.includes('/files/${CLIP}') && clip.at >= ${seconds})(JSON.parse(document.documentElement.dataset.clip ?? 'null'))`;
/** What a failed wait reports of the page: its last text and the media it played. */
const SHOWN = `JSON.stringify({ text: document.body?.innerText.slice(0, 600) ?? null, plays: document.documentElement.dataset.plays ?? null, clip: document.documentElement.dataset.clip ?? null })`;
// A reload has no body for a moment.
const TEXT = (text) => `document.body?.textContent.includes(${JSON.stringify(text)}) === true`;
const START = "[data-session-start]";
const startText = (text) => `document.querySelector('${START}')?.textContent.trim() === '${text}'`;
/** Wraps the page's Worker so that a case can lose the engine's (`loseEngine`). */
const WORKERS = `const Original = window.Worker;
window.engines = [];
window.Worker = class extends Original {
  constructor(url, ...rest) {
    super(url, ...rest);
    if (String(url).includes("engine.worker")) window.engines.push(this);
  }
};`;
const loseEngine = (cdp) =>
  evaluate(
    cdp,
    `const engine = window.engines.at(-1);
    engine.terminate();
    engine.dispatchEvent(new ErrorEvent("error", { message: "lost" }));`,
  );

/**
 * Checks the plays recorded on the page: the clip of `word`'s release only, its bytes (by their duration), from at least
 * `from` seconds; and that the server served no clip of another release since the requests were cleared.
 */
function assertClip(plays, requests, release, word, from, what) {
  const route = `/dev-package/${ID}/releases/${release}/files/${CLIP}`;
  const clips = plays.filter((play) => play.source.includes(`/files/${CLIP}`));
  if (clips.length === 0) throw new Error(`${what}: no clip played`);
  for (const play of clips) {
    if (!new URL(play.source).pathname.endsWith(route))
      throw new Error(`${what}: played ${play.source}, not release ${word}'s clip`);
    if (Math.abs(play.duration - SECONDS[word]) > 0.5)
      throw new Error(
        `${what}: the clip lasts ${play.duration} s, not ${word}'s ${SECONDS[word]} s`,
      );
  }
  if (clips[0].from < from)
    throw new Error(`${what}: the clip started at ${clips[0].from} s, not at its kept position`);
  const other = requests.filter(
    (request) => request.includes(`/files/${CLIP}`) && !request.includes(route),
  );
  if (other.length > 0) throw new Error(`${what}: the server served ${other.join(", ")}`);
}

/** The saved data the direct Playroom keeps of the probe: its localStorage entries and its kept session. */
export const directData = (cdp) =>
  evaluate(
    cdp,
    `return new Promise((resolve) => {
      const values = Object.keys(localStorage).filter((key) => key.includes(${JSON.stringify(SCOPE)})).sort()
        .map((key) => [key, localStorage.getItem(key)]);
      const opening = indexedDB.open('teasescript-kept-sessions');
      opening.onsuccess = () => {
        const tx = opening.result.transaction(['sessions', 'plans']);
        const session = tx.objectStore('sessions').get(${JSON.stringify(SCOPE)});
        const plan = tx.objectStore('plans').get(${JSON.stringify(SCOPE)});
        tx.oncomplete = () => {
          opening.result.close();
          resolve({ values, session: session.result ?? null, plan: plan.result ?? null });
        };
      };
    })`,
  );

/** The direct path: the Tease at its own address, with the Playroom's own storage. */
async function direct(cdp, origin, releases, requests, answers, holds, served) {
  const waitPage = (expression, failure, timeout = 20_000) =>
    waitFor(cdp, expression, timeout, failure).catch(async (error) => {
      throw new Error(
        `${error.message}: ${await value(cdp, SHOWN).catch(() => "")} served ${served.join(", ")}`,
      );
    });
  const address = `${origin}/player/?package=${ID}`;
  const a = await releases.publish("A");
  await navigate(cdp, address);
  await waitFor(cdp, startText("Start"), 15_000, "No Start");
  await physicalClick(cdp, START);
  await waitPage(`${TEXT("Opening A.")} && ${CLIP_AT(6)}`, "Start did not play A's clip");
  await waitForKept(cdp, /"code":\{"plan":"sha256:/u, SCOPE);
  await delay(1_000);

  // Leave with A's whole clip cached. Even with A's server unanswered, Continue resumes it at the kept point. Its
  // publication's check is accepted and never answered until the page's limit on it ends it (#6504), whose timer this
  // fires once the check is held.
  await cdp.call("Page.navigate", { url: `${origin}/smoke/` });
  await waitFor(cdp, "location.pathname === '/smoke/'");
  await releases.publish("B");
  for (const route of [await releases.table("A"), `/releases/${a}/files/${CLIP}`])
    answers.set(route, null);
  const check = `/releases/${a}/manifest.json`;
  holds.hold(check);
  const limit = await addInitScript(cdp, ANSWER_WAITS);
  try {
    await cdp.call("Page.navigate", { url: address });
    for (let tries = 0; !holds.requested(check); tries++) {
      if (tries === 100) throw new Error("A's publication was not checked");
      await delay(100);
    }
    assertEqual(await value(cdp, "window.__answerWaitsEnd()"), 1, "Limits on the held check");
  } finally {
    await removeInitScript(cdp, limit);
  }
  await waitFor(
    cdp,
    startText("Continue"),
    15_000,
    "No Continue after the limit on the unanswered check, or B's publication took it away",
  );
  requests.length = 0;
  await physicalClick(cdp, START);
  await waitPage(`${TEXT("Opening A.")} && ${CLIP_AT(5)}`, "Continue did not resume A's clip");
  assertEqual(await value(cdp, TEXT("Opening B.")), false, "Continue played B");
  assertClip(await value(cdp, PLAYS), requests, a, "A", 4.5, "Continue");
  await waitPage(TEXT("After the clip A."), "A's session did not go on after its clip");
  assertEqual(await value(cdp, TEXT("A sound could not be played.")), false, "Cached clip failed");
  answers.clear();
  holds.release(check);
  await delay(1_000);

  // The latest pointer does not answer: Continue does not need it.
  answers.set("/latest.json", 503);
  await cdp.call("Page.reload");
  await waitFor(cdp, startText("Continue"), 15_000, "An unanswered latest took Continue away");
  answers.clear();

  // Without cached files the unanswered release still blocks opening, preserving the keep.
  const before = await directData(cdp);
  await cdp.call("Network.clearBrowserCache");
  answers.set(`/releases/${a}/manifest.json`, 503);
  await cdp.call("Page.reload");
  await waitPage(TEXT("This Tease can't be opened"), "An unanswered release read as gone");
  assertEqual(
    await value(cdp, `document.querySelector('${START}') === null`),
    true,
    "Start over the keep",
  );
  answers.clear();
  assertEqual(
    JSON.stringify(await directData(cdp)),
    JSON.stringify(before),
    "The failed open changed the saved data",
  );

  // Cache A again. A 404 must still win over the cache.
  await cdp.call("Page.reload");
  await waitFor(cdp, startText("Continue"), 15_000, "A did not reopen");
  await releases.remove("A");
  await cdp.call("Page.reload");
  await waitFor(cdp, startText("Start"), 15_000, "Continue for a removed release");
  assertEqual(
    JSON.stringify(await directData(cdp)),
    JSON.stringify(before),
    "The start page changed the saved data",
  );
  // C is published after the page offered Start: the press plays C, the latest then.
  const c = await releases.publish("C");
  requests.length = 0;
  await physicalClick(cdp, START);
  await waitPage(
    `${TEXT("Opening C.")} && ${CLIP_AT(1)}`,
    "Start did not play the latest at its press",
  );
  assertClip(await value(cdp, PLAYS), requests, c, "C", 0, "Start");
  await waitPage(TEXT("After the clip C."), "C's session did not go on after its clip");
  await delay(1_000);

  // D is published while C's session plays; C ends on C, and the Start after its end plays D.
  await releases.publish("D");
  await clickLabelled(cdp, "First choice");
  await waitPage(
    "!!document.querySelector('[data-session-end-dialog]')",
    "C's session did not end",
  );
  assertEqual(await value(cdp, TEXT("Opening D.")), false, "C's session played D");
  await physicalClick(cdp, "[data-session-end-close]");
  // The dialog is gone once its Start takes focus back; a press before then meets the closing dialog.
  await waitFor(
    cdp,
    `${startText("Start")} && document.activeElement === document.querySelector('${START}') && !document.querySelector('[data-session-end-dialog]')`,
    15_000,
    "No Start after the end",
  );
  await evaluate(
    cdp,
    "delete document.documentElement.dataset.plays; delete document.documentElement.dataset.clip",
  );
  requests.length = 0;
  await physicalClick(cdp, START);
  await waitPage(
    `${TEXT("Opening D.")} && ${CLIP_AT(1)}`,
    "The Start after the end did not play the latest",
  );
  assertClip(await value(cdp, PLAYS), requests, releases.names.D, "D", 0, "Start after the end");

  // E changes only the clip, so its code is D's: with D removed, D's keep does not go on with E's clip.
  await waitPage(TEXT("After the clip D."), "D's session did not go on after its clip");
  await delay(1_000);
  await releases.publish("E", "D");
  await releases.remove("D");
  await cdp.call("Page.reload");
  await waitFor(cdp, startText("Start"), 15_000, "D's keep went on with another release's clip");
}

/** In a server's `answers`, one that breaks off after its first bytes. */
const BROKEN_OFF = Symbol("broken off");

/**
 * The direct path over a package root of its own. For route ends of package `id` in `answers` serve the given status or JSON,
 * close the connection for `null`, or break off (`BROKEN_OFF`). A request in `holds` (`heldRoutes`) waits until released.
 */
export async function releaseServer(root, id = ID) {
  const { server, origin } = await startSmokeServer(root);
  const [playroom] = server.listeners("request");
  const requests = [];
  const served = [];
  const answers = new Map();
  const holds = heldRoutes(
    playroom,
    (path, end) => path.startsWith(`/dev-package/${id}/`) && path.endsWith(end),
  );
  server.removeAllListeners("request");
  server.on("request", (request, response) => {
    requests.push(`${request.url} ${request.headers.range ?? ""}`.trim());
    if (request.url?.startsWith("/dev-package/")) served.push(request.url);
    if (holds.takes(request, response)) return;
    const path = new URL(request.url ?? "/", "http://host").pathname;
    for (const [end, answer] of answers)
      if (path.startsWith(`/dev-package/${id}/`) && path.endsWith(end)) {
        if (answer === null) {
          request.socket.destroy();
          return;
        }
        if (answer === BROKEN_OFF) {
          response.writeHead(200, { "Cache-Control": "no-store", "Content-Length": 1_000 });
          response.write('{"format":', () => request.socket.destroy());
          return;
        }
        response.statusCode = typeof answer === "number" ? answer : 200;
        response.setHeader("Cache-Control", "no-store");
        response.end(typeof answer === "number" ? "" : JSON.stringify(answer));
        return;
      }
    return playroom(request, response);
  });
  return { server, origin, requests, served, answers, holds };
}

export async function releaseKeepsSessionScenario(cdp) {
  const root = await mkdtemp(join(tmpdir(), "release-probe-"));
  const { server, origin, requests, served, answers, holds } = await releaseServer(root);
  const watch = await addInitScript(cdp, WATCH_PLAYS);
  try {
    await setViewport(cdp, 1440, 900);
    await direct(cdp, origin, await releasedPackage(root), requests, answers, holds, served);
    // Each on a fresh visit, whose storage is empty, and a package of its own.
    for (const repaired of [
      pressChooses,
      endedKeep,
      withoutReleases,
      unansweredOpen,
      closedBuildAtOpen,
      closedBuildAtStart,
      refusedKeep,
      recoveryStart,
      supersededStart,
      importOnItsRelease,
      importAnotherRelease,
      importWithoutReleases,
      importAfterAdoption,
      owedImportRecovered,
      owedImportStillRefused,
      owedImportGone,
      malformedRelease,
      refusedLatest,
      preview,
    ]) {
      answers.clear();
      holds.clear();
      requests.length = 0;
      await repaired(
        cdp,
        `${origin}/player/?package=${ID}`,
        await releasedPackage(root),
        answers,
        holds,
        requests,
      );
    }
  } finally {
    await removeInitScript(cdp, watch);
    holds.clear();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await rm(root, { recursive: true, force: true });
  }
}

/** Opens `address` afresh and waits for its offer `label`. */
export async function opened(cdp, address, label) {
  await navigate(cdp, address);
  await waitFor(cdp, startText(label), 15_000, `No ${label}`);
}

/** Plays the release a fresh visit offers to its first choice, kept. */
export async function playedToChoice(cdp, address, word) {
  await opened(cdp, address, "Start");
  await physicalClick(cdp, START);
  await waitFor(cdp, TEXT(`After the clip ${word}.`), 24_000, `${word} did not reach its choice`);
  // The message can show while the browser still keeps the preceding play or pacing gate.
  await waitForKept(cdp, /"foregroundAction":\{"kind":"interaction"/u, SCOPE);
}

/** Exports the session the page runs (Settings) and gives its file's path, in `folder`. */
export async function exportedSession(cdp, folder) {
  await cdp.call("Page.setDownloadBehavior", { behavior: "allow", downloadPath: folder });
  await physicalClick(cdp, "[data-settings-trigger]");
  await physicalClick(cdp, "[data-export-saved-data]");
  await waitFor(cdp, "!!document.querySelector('[data-export-kind-session]:not([aria-disabled])')");
  await physicalClick(cdp, "[data-export-kind-session]");
  await waitFor(cdp, "!!document.querySelector('[data-export-download]:not([aria-disabled])')");
  await physicalClick(cdp, "[data-export-download]");
  let file;
  await waitUntil(
    cdp,
    async () =>
      (file = (await readdir(folder)).find((name) => name.endsWith(".teasesession.json.gz"))),
    8_000,
    "No exported session",
  );
  return join(folder, file);
}

/** Opens the import's review of the session file at `path` (Settings). */
export async function importReview(cdp, path) {
  await physicalClick(cdp, "[data-settings-trigger]");
  await physicalClick(cdp, "[data-import-saved-data]");
  await setInputFiles(cdp, "[data-import-file]", [path]);
  await waitFor(
    cdp,
    "!!document.querySelector('[data-import-session-review]')",
    10_000,
    "No review",
  );
}

/** Confirms the open review and closes the import's dialogs once it settled; gives what it said. */
export async function confirmedImport(cdp) {
  await physicalClick(cdp, "[data-import-confirm]");
  const settled = "document.querySelector('[data-import-done], [data-import-problem]')";
  await waitFor(cdp, `!!${settled}`, 15_000, "The import did not settle");
  const said = await value(cdp, `${settled}.innerText`);
  for (const open of ["[data-saved-data-import]", "[data-player-settings]"]) {
    await pressEscape(cdp);
    await waitFor(cdp, `!document.querySelector('${open}')`, 10_000, "The import stayed open");
  }
  return said;
}

/** A session exported at a choice and reviewed on a fresh visit, optionally after a publication. */
async function imported(cdp, address, word, publish, { beforeOpen, beforeReview } = {}) {
  const folder = await mkdtemp(join(tmpdir(), "release-import-"));
  try {
    await publish(word);
    await playedToChoice(cdp, address, word);
    const file = await exportedSession(cdp, folder);
    await beforeOpen?.();
    await opened(cdp, address, "Start");
    await beforeReview?.();
    await importReview(cdp, file);
  } finally {
    // The review read the file whole.
    await rm(folder, { recursive: true, force: true });
  }
}

/** An import on the release it was exported from continues there, also once a later release is published. */
async function importOnItsRelease(cdp, address, releases) {
  await imported(cdp, address, "C", releases.publish);
  await confirmedImport(cdp);
  await waitFor(cdp, startText("Continue"), 15_000, "The imported session offered no Continue");
  await releases.publish("B");
  await cdp.call("Page.reload");
  await waitFor(
    cdp,
    startText("Continue"),
    15_000,
    "B's publication took the import's Continue away",
  );
}

export async function importAnotherRelease(cdp, address, releases, answers, holds, requests) {
  const folder = await mkdtemp(join(tmpdir(), "release-switch-"));
  try {
    const a = await releases.publish("A");
    await opened(cdp, address, "Start");
    await physicalClick(cdp, START);
    await waitFor(cdp, CLIP_AT(1), 15_000, "A did not play");
    const path = await exportedSession(cdp, folder);
    const json = gunzipSync(await readFile(path)).toString();
    await releases.publish("C");
    await playedToChoice(cdp, address, "C");
    const before = JSON.stringify(await directData(cdp));
    requests.length = 0;
    await importReview(cdp, path);
    assertEqual(JSON.stringify(await directData(cdp)), before, "Review replaced C");
    assertEqual(await value(cdp, TEXT("After the clip C.")), true, "Review ended C");
    await confirmedImport(cdp);
    await waitFor(cdp, startText("Continue"), 15_000, "No Continue on A");
    assertEqual((await directData(cdp)).plan.release, a, "Imported plan release");
    assertEqual(
      requests.filter((r) => r.endsWith(`/releases/${a}/manifest.json`)).length,
      1,
      "Reads of A",
    );
    await evaluate(cdp, "document.documentElement.dataset.plays = '[]'");
    await physicalClick(cdp, START);
    await waitFor(cdp, CLIP_AT(1), 15_000, "Continue did not play A");
    assertClip(await value(cdp, PLAYS), requests, a, "A", 0, "Import");

    const d = await releases.publish("D", "A");
    await opened(cdp, address, "Start");
    const legacy = join(folder, "old.teasesession.json");
    await writeFile(
      legacy,
      json.replace('"version":2', '"version":1').replace(`"release":"${a}",`, ""),
    );
    await importReview(cdp, legacy);
    await confirmedImport(cdp);
    await waitFor(cdp, startText("Continue"), 15_000, "No legacy Continue");
    assertEqual((await directData(cdp)).plan.release, d, "Legacy import did not take D");

    const kept = JSON.stringify(await directData(cdp));
    const right = await releases.manifest("A");
    const { format, version, identity, build } = right;
    const code = { ...build.code, generator: build.code.generator + 1 };
    const manifest = `/releases/${a}/manifest.json`;
    const other = "another version of this Tease";
    const errors = [
      { path: "main.tease", line: 1, column: 1, severity: "error", code: "TSV002", message: "M" },
    ];
    for (const [what, served, message] of [
      ["no answer", [[manifest, 503]], "Try again in a moment"],
      ["an answer that breaks off", [[manifest, BROKEN_OFF]], "Try again in a moment"],
      ["a release gone", [[manifest, 404]], other],
      ["a malformed manifest", [[manifest, "malformed"]], other],
      ["a script with errors", [[manifest, { format, version, identity, errors }]], other],
      ["an older engine's build", await releases.older("A"), other],
      [
        "a table of other code",
        [[manifest, { ...right, build: { ...build, code } }]],
        "Try again in a moment",
      ],
    ]) {
      for (const [route, answer] of served) answers.set(route, answer);
      await physicalClick(cdp, "[data-settings-trigger]");
      await physicalClick(cdp, "[data-import-saved-data]");
      await setInputFiles(cdp, "[data-import-file]", [path]);
      await waitFor(cdp, TEXT(message), 10_000, `No refusal for ${what}`);
      assertEqual(
        await value(cdp, "!!document.querySelector('[data-import-confirm]')"),
        false,
        "Confirmation after refusal",
      );
      answers.clear();
      assertEqual(JSON.stringify(await directData(cdp)), kept, "Refusal replaced D");
      for (const open of ["[data-saved-data-import]", "[data-player-settings]"]) {
        await pressEscape(cdp);
        await waitFor(cdp, `!document.querySelector('${open}')`, 10_000, "Dialog stayed open");
      }
    }
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

/** An import on a Tease without releases continues, as on the base. */
async function importWithoutReleases(cdp, address, releases) {
  await imported(cdp, address, "C", releases.write);
  await confirmedImport(cdp);
  await waitFor(cdp, startText("Continue"), 15_000, "The imported session offered no Continue");
}

/** A review whose page adopted another release before its confirmation imports nothing: B's keep stays B's. */
async function importAfterAdoption(cdp, address, releases, answers, holds) {
  let published;
  await imported(cdp, address, "C", releases.publish, {
    beforeReview: async () => {
      const b = await releases.publish("B");
      published = `/releases/${b}/manifest.json`;
      holds.hold(published);
      await physicalClick(cdp, START);
      for (let tries = 0; !holds.requested(published); tries++) {
        if (tries === 100) throw new Error("B's publication was not requested");
        await delay(100);
      }
    },
  });
  holds.release(published);
  await waitFor(cdp, TEXT("Opening B."), 15_000, "B did not start");
  await waitForKept(cdp, /"code":\{"plan":"sha256:/u, SCOPE);
  // B has saved visits before "Opening B.", but its keeps can advance past the write during review.
  const keptB = async () => {
    const { plan, session, values } = await directData(cdp);
    assertEqual(plan?.release, releases.names.B, "B's kept release");
    assertEqual(session !== null, true, "B's kept session is missing");
    assertEqual(session.staged, undefined, "A session import was staged");
    const { code, state } = JSON.parse(session.snapshotJson);
    const { temporalCaptures, nextEventSequence } = state;
    return { plan, code, started: temporalCaptures[0].epochMs, values, nextEventSequence };
  };
  const { nextEventSequence: beforeSequence, ...before } = await keptB();
  const said = await confirmedImport(cdp);
  assertEqual(
    said.includes("can't be imported right now"),
    true,
    "A review of another release imported over the page's",
  );
  const { nextEventSequence: afterSequence, ...after } = await keptB();
  assertEqual(afterSequence >= beforeSequence, true, "A refused import rolled back B's session");
  deepStrictEqual(after, before, "A refused import changed B's session or saved values");
}

/**
 * The browser refuses the import's finish, as a full storage does (the refusal of `storage.mjs`'s owed-finish case): the
 * import is committed, its finish owed.
 */
export const REFUSE_FINISH = `const openTransaction = IDBDatabase.prototype.transaction;
IDBDatabase.prototype.transaction = function (stores, ...rest) {
  const all = ["sessions", "plans", "events", "media"].every((name) => [].concat(stores).includes(name));
  if (all && Object.keys(localStorage).some((key) => key.startsWith("player-storage-import:")))
    throw new DOMException("The storage is full.", "QuotaExceededError");
  return openTransaction.call(this, stores, ...rest);
};`;

/**
 * The open reads the stage the values selected. Publish B before the import for a switch with its finish still
 * refused on reload, and after the import for a same-release review with storage recovered on reload.
 */
async function owedImport(cdp, address, releases, refusing) {
  await imported(cdp, address, "C", releases.publish, {
    beforeOpen: refusing ? () => releases.publish("B") : undefined,
  });
  const refusal = refusing ? await addInitScript(cdp, REFUSE_FINISH) : null;
  try {
    await evaluate(cdp, REFUSE_FINISH);
    await confirmedImport(cdp);
    await waitFor(cdp, startText("Continue"), 15_000, "The owed import offered no Continue");
    assertEqual((await directData(cdp)).session.staged.release, releases.names.C, "Staged release");
    if (!refusing) await releases.publish("B");
    await cdp.call("Page.reload");
    await waitFor(cdp, `${startText("Continue")} || ${startText("Start")}`, 15_000, "No offer");
    assertEqual(
      await value(cdp, startText("Continue")),
      true,
      `B's publication took an owed import's Continue away${refusing ? " while the storage refuses" : ""}`,
    );
    await physicalClick(cdp, START);
    await waitFor(cdp, TEXT("First choice"), 15_000, "The owed import did not continue");
    assertEqual(await value(cdp, TEXT("After the clip C.")), true, "The owed import lost C");
    assertEqual(await value(cdp, TEXT("Opening B.")), false, "The owed import played B");
  } finally {
    if (refusal !== null) await removeInitScript(cdp, refusal);
  }
}
const owedImportRecovered = (cdp, address, releases) => owedImport(cdp, address, releases, false);
const owedImportStillRefused = (cdp, address, releases) => owedImport(cdp, address, releases, true);

/** An owed import whose release the host removed gives Start alone, as any kept release gone does; the stage stays. */
async function owedImportGone(cdp, address, releases) {
  await imported(cdp, address, "C", releases.publish);
  await evaluate(cdp, REFUSE_FINISH);
  await confirmedImport(cdp);
  await waitFor(cdp, startText("Continue"), 15_000, "The owed import offered no Continue");
  await releases.publish("B");
  await releases.remove("C");
  await cdp.call("Page.reload");
  await waitFor(cdp, startText("Start"), 15_000, "A gone owed import's release held the page");
}

/** A stored release that is no release's name is no session, for the open and the restore alike: B's Start. */
async function malformedRelease(cdp, address, releases, answers) {
  await releases.publish("C");
  await playedToChoice(cdp, address, "C");
  await releases.publish("B");
  // The package's own folder does not answer: a keep read as one without releases would open it.
  answers.set(`${ID}/manifest.json`, 503);
  for (const stored of [17, "", "not-a-release"]) {
    await evaluate(
      cdp,
      `return new Promise((resolve, reject) => {
        const opening = indexedDB.open("teasescript-kept-sessions");
        opening.onsuccess = () => {
          const db = opening.result;
          const writing = db.transaction("plans", "readwrite");
          const plans = writing.objectStore("plans");
          const row = plans.get(${JSON.stringify(SCOPE)});
          row.onsuccess = () => plans.put({ ...row.result, release: ${JSON.stringify(stored)} });
          writing.oncomplete = () => { db.close(); resolve(true); };
          writing.onerror = () => reject(writing.error);
        };
      })`,
    );
    await cdp.call("Page.reload");
    await waitFor(
      cdp,
      `${startText("Start")} || ${TEXT("This Tease can't be opened")}`,
      15_000,
      "The page did not settle",
    );
    assertEqual(
      await value(cdp, startText("Start")),
      true,
      `A stored ${JSON.stringify(stored)} held the page`,
    );
  }
}

/** A fresh open whose latest this Playroom refuses reads the pointer once: no fallback but a kept release's. */
async function refusedLatest(cdp, address, releases, answers, holds, requests) {
  await releases.publish("C");
  for (const [route, answer] of await releases.older("C")) answers.set(route, answer);
  requests.length = 0;
  await navigate(cdp, address);
  await waitFor(cdp, TEXT("This Tease can't be opened"), 15_000, "A refused latest opened");
  assertEqual(
    requests.filter((request) => request.includes(`/dev-package/${ID}/latest.json`)).length,
    1,
    "A refused latest read the pointer again",
  );
}

/** The press chooses the release: one published while the camera prompt is open does not play. */
async function pressChooses(cdp, address, releases) {
  await releases.publish("C", "C", true);
  const prompt = await addInitScript(
    cdp,
    `if (navigator.mediaDevices) navigator.mediaDevices.getUserMedia = () => new Promise((resolve, reject) => {
      window.answerCamera = () => reject(new DOMException("Refused", "NotAllowedError"));
    });`,
  );
  try {
    await opened(cdp, address, "Start");
    await physicalClick(cdp, START);
    await waitFor(cdp, "typeof window.answerCamera === 'function'", 10_000, "No camera prompt");
    await releases.publish("B", "B", true);
    await evaluate(cdp, "window.answerCamera()");
    await waitFor(
      cdp,
      `${TEXT("Opening C.")} || ${TEXT("Opening B.")}`,
      15_000,
      "Start played nothing",
    );
    assertEqual(
      await value(cdp, TEXT("Opening C.")),
      true,
      "Start played a release published after its press",
    );
  } finally {
    await removeInitScript(cdp, prompt);
  }
}

/** A kept session that ended does not hold the page to its release: its route not answering, the page offers Start. */
async function endedKeep(cdp, address, releases, answers) {
  const c = await releases.publish("C");
  await opened(cdp, address, "Start");
  await physicalClick(cdp, START);
  await waitFor(cdp, TEXT("After the clip C."), 24_000, "C did not reach its choice");
  await clickLabelled(cdp, "First choice");
  await waitFor(
    cdp,
    "!!document.querySelector('[data-session-end-dialog]')",
    15_000,
    "C did not end",
  );
  await waitForKept(cdp, /"status":"halted"/u, SCOPE);
  await releases.publish("B");
  answers.set(`/releases/${c}/manifest.json`, 503);
  await cdp.call("Page.reload");
  await waitFor(cdp, startText("Start"), 15_000, "An ended keep blocked Start");
}

/** A Tease without releases whose pointer does not answer at the press plays what the page prepared. */
async function withoutReleases(cdp, address, releases, answers) {
  await releases.write("C");
  await opened(cdp, address, "Start");
  answers.set("/latest.json", 503);
  await physicalClick(cdp, START);
  await waitFor(
    cdp,
    TEXT("Opening C."),
    15_000,
    "An unanswered pointer stopped a Tease without releases",
  );
}

/**
 * The pointer's answer at an open: a name opens that release (the cases above), 404 the package itself
 * (`withoutReleases`), and none opens nothing.
 */
async function unansweredOpen(cdp, address, releases, answers) {
  await releases.publish("C");
  answers.set("/latest.json", 503);
  await navigate(cdp, address);
  await waitFor(
    cdp,
    TEXT("This Tease can't be opened"),
    15_000,
    "An unanswered pointer opened a Tease",
  );
}

/**
 * The build the engine's host reads when the page opens, closed by the host without an answer, as the limit on its
 * wait ends it in the engine's Worker (#6547): the card of a load that failed.
 */
async function closedBuildAtOpen(cdp, address, releases, answers) {
  await releases.publish("C");
  answers.set(await releases.table("C"), null);
  await navigate(cdp, address);
  await waitFor(cdp, TEXT("This Tease can't be opened"), 15_000, "A closed build opened a Tease");
}

/** As `closedBuildAtOpen`, at a Start that plays a release published after the open: the Playroom's error (#6547). */
async function closedBuildAtStart(cdp, address, releases, answers) {
  await releases.publish("C");
  await opened(cdp, address, "Start");
  await releases.publish("B");
  answers.set(await releases.table("B"), null);
  await physicalClick(cdp, START);
  await waitFor(
    cdp,
    TEXT("The Playroom ran into an error"),
    15_000,
    "A Start whose build was closed showed no error",
  );
}

/** A kept release whose build or manifest this Playroom refuses for good gives the latest's Start, which says why. */
async function refusedKeep(cdp, address, releases, answers) {
  await refusedKeepOf(cdp, address, releases, answers, () => releases.older("C"));
  // What a release from before the manifest answers.
  await refusedKeepOf(cdp, address, releases, answers, (route) => [
    [`${route}manifest.json`, { format: "teasescript-published-script-poc", version: 1 }],
  ]);
}

async function refusedKeepOf(cdp, address, releases, answers, served) {
  const c = await releases.publish("C");
  await playedToChoice(cdp, address, "C");
  await cdp.call("Network.clearBrowserCache");
  for (const [route, answer] of await served(`/releases/${c}/`)) answers.set(route, answer);
  await releases.publish("B");
  await cdp.call("Page.reload");
  await waitFor(
    cdp,
    `${startText("Start")} && !!document.querySelector('[data-outdated-session]')`,
    15_000,
    "A refused kept release held the page",
  );
  await physicalClick(cdp, START);
  await waitFor(cdp, TEXT("Opening B."), 15_000, "The Start did not play the latest");
  await cdp.call("Page.navigate", { url: new URL("/smoke/", address).href });
  await waitFor(cdp, "location.pathname === '/smoke/'");
}

/** A Start after the Worker's loss plays the release its press chose while the page's own build is still unanswered. */
async function recoveryStart(cdp, address, releases, answers, holds) {
  const workers = await addInitScript(cdp, WORKERS);
  try {
    await releases.publish("C");
    await opened(cdp, address, "Start");
    await releases.publish("B");
    await loseEngine(cdp);
    await waitFor(cdp, startText("Start"), 15_000, "The loss took the Start away");
    holds.hold(await releases.table("C"));
    await physicalClick(cdp, START);
    await waitFor(
      cdp,
      TEXT("Opening B."),
      15_000,
      "The Start after a loss needed the page's release",
    );
  } finally {
    await removeInitScript(cdp, workers);
  }
}

/**
 * A Start a room switch replaced while its build loaded adopts nothing: a later loss of the Worker on the Debug room's
 * start page offers that room's Start again.
 */
async function supersededStart(cdp, address, releases, answers, holds) {
  const workers = await addInitScript(cdp, WORKERS);
  try {
    await releases.publish("C");
    await opened(cdp, address, "Start");
    await releases.publish("B");
    const build = await releases.table("B");
    holds.hold(build);
    await physicalClick(cdp, START);
    for (let tries = 0; !holds.requested(build); tries++) {
      if (tries === 100) throw new Error("B's build was not requested");
      await delay(100);
    }
    await debugMenuOn(cdp);
    await waitFor(cdp, startText("Start debug session"), 15_000, "No Debug Start");
    holds.release(build);
    await delay(800);
    await loseEngine(cdp);
    // The start page shows the loss's outcome at once: the Playroom's error, or its Start again.
    await delay(1_500);
    assertEqual(
      await value(cdp, TEXT("The Playroom ran into an error")),
      false,
      "A replaced Start changed what a recovery prepares",
    );
    await waitFor(cdp, startText("Start debug session"), 15_000, "The loss took the Debug Start");
  } finally {
    await removeInitScript(cdp, workers);
  }
}

/** The preview (`&dev`) of the same Tease continues the release its keep names. */
async function preview(cdp, address, releases) {
  await releases.publish("C");
  await opened(cdp, address, "Start");
  await physicalClick(cdp, START);
  await waitFor(cdp, TEXT("After the clip C."), 24_000, "C did not reach its choice");
  await waitForKept(cdp, /"code":\{"plan":"sha256:/u, SCOPE);
  await releases.publish("B");
  await cdp.call("Page.navigate", { url: `${address}&dev` });
  await waitFor(
    cdp,
    startText("Continue"),
    15_000,
    "The preview did not continue the kept release",
  );
}
