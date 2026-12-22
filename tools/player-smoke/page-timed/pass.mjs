// One play of the page-timed fixture (`tests/fixtures/packages/page-timed`, 12 steps of a choice answered by text, a
// choice that shows another photo and a plain button), timed by the page itself:
//
//   node tools/player-smoke/page-timed/pass.mjs TREE [--dry] [--frames] [--browser-trace] [--package DIR] [--timer]
//     [--preference KEY=VALUE]...
//
// On the phone, as `phone-run.mjs`'s COMMAND (it sets PIXEL_SERIAL and PHONE_OUT), on power or on battery: the battery
// read before the play goes into `pass.json`. TREE is a built checkout with its `node_modules`, as `sx-job lay COMMIT
// DIR` makes one. Its playground server (`serve.mjs`), on a new port (a fresh origin) reached through `adb reverse`,
// adds the page script; Chrome opens `/player/?package=page-timed` by an Android VIEW intent, and every touch is real
// (`adb shell input tap`). A first tap at a blank point of the start page, which the page reports in client pixels, maps
// client to screen pixels (up to three tries, 4 s apart). Then Start and each offered button in turn (option
// `taps % count`), at least 2.3 s apart, until the session ends. Only after the play are the reverse removed, and the tab
// closed and its origin's data cleared through DevTools, each attempted and, where it fails, named in `pass.log` and
// `pass.json`'s `cleanup`; a pass that is stopped does none of the three (`phone-run.mjs` then removes the reverse).
// During the play no debugger is attached. With `--dry`, the queue's headless Chromium plays
// instead, its touches dispatched over a DevTools session at the client points, no calibration and no adb (`SX_OUT`
// for PHONE_OUT): to check a change before a phone run; its figures are not the phone's.
// `--frames`: the page script's frame loop (`page-script.mjs`), for each turn's missed callback slots (`slots.mjs`);
// without it the page runs as for the baseline (`baseline.mjs`). `--browser-trace` (implies `--frames`): Chrome's
// tracing over the debugging connection, on the phone or dry, from before the page opens to the play's end, every
// process, `BROWSER_TRACE_CATEGORIES`, into `browser-trace.json` (`trace-figures.mjs` reads it); a debugger is then
// attached, so every figure of that play is "tracing attached". On the phone it needs `PLAYWRIGHT_PACKAGE`
// (`phone-run.mjs` sets it).
// `--package DIR`: plays the package in DIR instead (#6933), which must be a variant of the fixture offering its buttons
// in its 12 steps, such as one with older rows before them; only that DIR holds a `main.tease` is checked (a usage error
// otherwise). DIR's parent is served as the packages' folder, and DIR's name, encoded in the address, is the package's.
// `--timer`: for a package that shows a timer, its ticking leaves the room still (`pageScript`'s `timer`).
// `--preference KEY=VALUE` (repeatable): a Playroom preference stored before the Playroom starts, as an A/B option
// (`player-controls-tint=subtle`, #6860); a malformed one is a usage error (`page-script.mjs`' `preferenceScript`).
// Writes afresh into PHONE_OUT `page-timing.jsonl` (each note the page posted), `pass.log` and `pass.json`: `{ failure,
// kinds, turns, cleanup }` (`figures.mjs`' `passOutcome`; on the phone also `battery`, `{ level, status, charging }`;
// `failure` also `page-not-loaded`, `touch-not-received`, for a play that stopped `turn-not-played`, or
// `trace-not-recorded` where the trace could not be read whole, the play's cleanup having run all the same). A dry
// pass's `pass.json` also has `worker` (`worker.mjs`' `workerRecord`) and, where its photo effect shows a busy worker,
// the failure `spoiled` (`worker.mjs`): its figures are no result. Exit status: 0 the pass played every turn; 1 it
// failed, as `pass.json` says; 2 usage.
import { execFileSync } from "node:child_process";
import { appendFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { charging, readBattery } from "../phone-battery.mjs";
import { STEPS, passOutcome } from "./figures.mjs";
import { pageScript, preferenceScript } from "./page-script.mjs";
import { playedPackage, startPageTimedServer, treeServer } from "./serve.mjs";
import { spoiled, workerReading, workerRecord } from "./worker.mjs";

const CALIBRATION = [90, 1170];
const CHROME = "com.android.chrome";
// DevTools' recording categories: the main thread's tasks and their stacks, style, layout, paint, raster and decodes,
// the compositor's frames with their presentation (`PipelineReporter`), user-timing marks, and JavaScript samples.
const BROWSER_TRACE_CATEGORIES = [
  "devtools.timeline",
  "disabled-by-default-devtools.timeline",
  "disabled-by-default-devtools.timeline.frame",
  "disabled-by-default-devtools.timeline.stack",
  "blink.user_timing",
  "latencyInfo",
  "loading",
  "toplevel",
  "v8.execute",
  "disabled-by-default-v8.cpu_profiler",
];
const delay = (ms) => new Promise((done) => setTimeout(done, ms));

/** Starts tracing the whole of `browser` (`--browser-trace`); the function it returns stops it and writes `file`. */
async function startBrowserTrace(browser, file, log) {
  const session = await browser.newBrowserCDPSession();
  let fullest = 0;
  session.on("Tracing.bufferUsage", ({ percentFull, value }) => {
    fullest = Math.max(fullest, percentFull ?? value ?? 0);
  });
  await session.send("Tracing.start", {
    traceConfig: {
      includedCategories: BROWSER_TRACE_CATEGORIES,
      recordMode: "recordAsMuchAsPossible",
    },
    transferMode: "ReturnAsStream",
    bufferUsageReportingInterval: 1000,
  });
  return async () => {
    const complete = new Promise((done) => session.once("Tracing.tracingComplete", done));
    await session.send("Tracing.end");
    const { stream, dataLossOccurred } = await complete;
    writeFileSync(file, "");
    for (;;) {
      const { data, base64Encoded, eof } = await session.send("IO.read", {
        handle: stream,
        size: 1 << 20,
      });
      appendFileSync(file, base64Encoded ? Buffer.from(data, "base64") : data);
      if (eof) break;
    }
    await session.send("IO.close", { handle: stream });
    await session.detach().catch(() => {});
    log(
      `browser trace: buffer at most ${Math.round(fullest * 100)} % full, data lost: ${dataLossOccurred}`,
    );
    if (dataLossOccurred) throw new Error("the browser trace lost data");
  };
}

/** A failure the pass names in `pass.json`. */
class PassFailure extends Error {
  constructor(reason, detail) {
    super(detail);
    this.reason = reason;
  }
}

/** Ends the trace (`stop`, or null) and then runs `cleanup` whatever the trace did; a trace that failed fails the pass. */
async function closing(stop, cleanup) {
  let failed = null;
  if (stop !== null) await stop().catch((error) => (failed = error));
  if (failed === null) return cleanup();
  const left = await cleanup().then(
    () => "",
    (error) => `; closing: ${error.message}`,
  );
  throw new PassFailure("trace-not-recorded", failed.message + left);
}

/** The phone's Chrome: opened by intent, touched by `adb shell input tap` at screen points the calibration gives. */
function phoneDevice(serial, log, traceFile) {
  const adb = (...args) => execFileSync("adb", ["-s", serial, ...args], { encoding: "utf8" });
  let origin = null;
  let offset = null;
  let port = null;
  let stopTrace = null;
  return {
    adb,
    async open(server, address) {
      port = server.address().port;
      origin = `http://localhost:${port}`;
      adb("reverse", `tcp:${port}`, `tcp:${port}`);
      if (traceFile !== null) {
        const manifest = process.env.PLAYWRIGHT_PACKAGE;
        if (!manifest)
          throw new Error("PLAYWRIGHT_PACKAGE is not set: --browser-trace needs Playwright");
        const { chromium } = createRequire(manifest)("playwright");
        const browser = await chromium.connectOverCDP("http://127.0.0.1:9222", {
          noDefaults: true,
        });
        const stop = await startBrowserTrace(browser, traceFile, log);
        stopTrace = async () => {
          try {
            await stop();
          } finally {
            await browser.close().catch(() => {});
          }
        };
      }
      adb("shell", "input", "keyevent", "KEYCODE_WAKEUP");
      adb(
        "shell",
        "am",
        "start",
        "-a",
        "android.intent.action.VIEW",
        "-d",
        `'${origin}${address}'`,
        "-p",
        CHROME,
      );
    },
    /** Maps client to screen pixels from the page's report of a touch at a blank point. */
    async calibrate(touchAfter, dpr) {
      for (let attempt = 1; attempt <= 3; attempt++) {
        const touch = await touchAfter(() =>
          adb("shell", "input", "tap", ...CALIBRATION.map(String)),
        );
        log(
          `calibration tap ${attempt}: ${touch === null ? "no touch reached the page" : `client ${touch.x},${touch.y} on ${touch.target}`}`,
        );
        if (touch !== null) {
          offset = [CALIBRATION[0] - touch.x * dpr, CALIBRATION[1] - touch.y * dpr];
          return;
        }
      }
      throw new PassFailure(
        "touch-not-received",
        "no calibration touch reached the page after three taps",
      );
    },
    async tap([x, y], dpr) {
      const at = [Math.round(x * dpr + offset[0]), Math.round(y * dpr + offset[1])];
      adb("shell", "input", "tap", ...at.map(String));
      return at;
    },
    /**
     * Ends the trace; removes the reverse, closes the play's tab and clears its origin's data over DevTools, each
     * attempted, and throws naming each that failed.
     */
    async close() {
      await closing(stopTrace, async () => {
        if (port === null) return;
        const failures = [];
        const firstLine = (error) => error.message.split("\n")[0];
        try {
          adb("reverse", "--remove", `tcp:${port}`);
        } catch (error) {
          failures.push(`the port's reverse not removed: ${firstLine(error)}`);
        }
        let engine = null;
        try {
          const { openEngine } = await import("../../player-gate/lib/engines.mjs");
          engine = await openEngine("pixel");
        } catch (error) {
          failures.push(
            `no DevTools connection, so the play's tab not closed and its origin's data not cleared: ${firstLine(error)}`,
          );
        }
        if (engine !== null) {
          let cleaning = null;
          try {
            cleaning = await engine.page();
            for (const other of cleaning.context.pages())
              if (other !== cleaning.page && other.url().startsWith(origin)) await other.close();
          } catch (error) {
            failures.push(`the play's tab not closed: ${firstLine(error)}`);
          }
          // Before the cleaning tab closes: once Chrome's last tab has closed, it may open none to clear through (#6948).
          try {
            await engine.clearOrigins([origin]);
          } catch (error) {
            failures.push(`its origin's data not cleared: ${firstLine(error)}`);
          }
          await cleaning?.close();
          await engine.close();
        }
        if (failures.length > 0) throw new Error(failures.join("; "));
      });
    },
  };
}

/** The queue's headless Chromium (`--dry`): touches over DevTools at client points. */
async function dryDevice(traceFile, log) {
  const { openEngine } = await import("../../player-gate/lib/engines.mjs");
  const engine = await openEngine("chromium");
  const { page, close } = await engine.page();
  const stopTrace =
    traceFile === null ? null : await startBrowserTrace(page.context().browser(), traceFile, log);
  await page.setViewportSize({ width: 392, height: 745 });
  const session = await page.context().newCDPSession(page);
  const touch = async (type, points) =>
    session.send("Input.dispatchTouchEvent", { type, touchPoints: points });
  return {
    async open(server, address) {
      await page.goto(`http://localhost:${server.address().port}${address}`);
    },
    async calibrate() {},
    async tap([x, y]) {
      await touch("touchStart", [{ x, y }]);
      await delay(100);
      await touch("touchEnd", []);
      return [x, y];
    },
    async close() {
      await closing(stopTrace, async () => {
        try {
          await close();
        } finally {
          await engine.close();
        }
      });
    },
  };
}

/** Plays the fixture on `device`, the page's notes arriving in `notes`; returns the labels it tapped, in order. */
async function play(device, notes, log) {
  const latest = (test) => notes.findLast(test);
  async function waitFor(test, ms, reason, what) {
    for (const until = Date.now() + ms; Date.now() < until; await delay(200)) {
      const found = latest(test);
      if (found !== undefined) return found;
    }
    throw new PassFailure(reason, `no ${what} within ${ms / 1000} s`);
  }
  const hello = await waitFor((note) => note.kind === "hello", 90_000, "page-not-loaded", "page");
  log(`hello ${JSON.stringify(hello)}`);
  let offer = await waitFor(
    (note) => note.kind === "offer" && note.start !== null,
    60_000,
    "page-not-loaded",
    "Start",
  );
  await device.calibrate(async (tap) => {
    const before = notes.length;
    tap();
    // The page posts a touch 2.5 s after it.
    for (const until = Date.now() + 4000; Date.now() < until; await delay(200)) {
      const touch = notes.slice(before).find((note) => note.kind === "touch");
      if (touch !== undefined) return touch;
    }
    return null;
  }, offer.dpr);
  offer = latest((note) => note.kind === "offer");
  if (offer.start === null)
    throw new PassFailure("turn-not-played", "the calibration tap took Start away");
  log(`tap Start at ${(await device.tap(offer.start, offer.dpr)).join(",")}`);
  const taps = [];
  let seen = offer.seq;
  while (taps.length < STEPS * 3 + 3) {
    offer = await waitFor(
      (note) => note.kind === "offer" && note.seq > seen && (note.buttons.length > 0 || note.ended),
      30_000,
      "turn-not-played",
      `offer after ${taps.length} taps`,
    );
    if (offer.ended) break;
    await delay(900);
    offer = latest((note) => note.kind === "offer");
    if (offer.ended || offer.buttons.length === 0) continue;
    const button = offer.buttons[taps.length % offer.buttons.length];
    taps.push(button.label);
    log(
      `tap ${taps.length} ${JSON.stringify(button.label)} at ${(await device.tap(button.at, offer.dpr)).join(",")}`,
    );
    seen = offer.seq;
    await delay(2300);
  }
  // The last turn's note comes 2.5 s after its release.
  await delay(3000);
  return taps;
}

async function main() {
  const usage =
    "usage: node tools/player-smoke/page-timed/pass.mjs TREE [--dry] [--frames] [--browser-trace] [--package DIR] [--timer] [--preference KEY=VALUE]...\n";
  let parsed;
  try {
    parsed = parseArgs({
      allowPositionals: true,
      options: {
        dry: { type: "boolean", default: false },
        frames: { type: "boolean", default: false },
        package: { type: "string" },
        timer: { type: "boolean", default: false },
        preference: { type: "string", multiple: true, default: [] },
        "browser-trace": { type: "boolean", default: false },
      },
    });
  } catch (error) {
    if (!error.code?.startsWith("ERR_PARSE_ARGS_")) throw error;
    process.stderr.write(`${error.message}\n${usage}`);
    return 2;
  }
  const { positionals, values } = parsed;
  if (positionals.length !== 1) {
    process.stderr.write(usage);
    return 2;
  }
  let played;
  let preferences;
  try {
    played = playedPackage(values.package);
    preferences = preferenceScript(values.preference);
    await treeServer(positionals[0]);
  } catch (error) {
    process.stderr.write(`${error.message}\n${usage}`);
    return 2;
  }
  const out = values.dry ? process.env.SX_OUT : process.env.PHONE_OUT;
  if (!out)
    throw new Error(
      values.dry ? "SX_OUT is not set" : "PHONE_OUT is not set: run under phone-run.mjs",
    );
  const serial = process.env.PIXEL_SERIAL;
  if (!values.dry && !serial) throw new Error("PIXEL_SERIAL is not set: run under phone-run.mjs");
  for (const file of ["page-timing.jsonl", "pass.log"]) writeFileSync(join(out, file), "");
  // Written only at the pass's end: a pass that crashed leaves none.
  rmSync(join(out, "pass.json"), { force: true });
  const log = (line) =>
    appendFileSync(join(out, "pass.log"), `${new Date().toISOString().slice(11, 19)} ${line}\n`);
  if (values.preference.length > 0) log(`preferences ${values.preference.join(" ")}`);
  const notes = [];
  const result = (outcome) => {
    writeFileSync(join(out, "pass.json"), `${JSON.stringify(outcome, null, 2)}\n`);
    log(
      outcome.failure === null
        ? "played"
        : `FAILED ${outcome.failure.reason}: ${outcome.failure.detail}`,
    );
    return outcome.failure === null ? 0 : 1;
  };
  const traceFile = values["browser-trace"] ? join(out, "browser-trace.json") : null;
  const frames = values.frames || traceFile !== null;
  const before = values.dry ? workerReading() : null;
  const device = values.dry ? await dryDevice(traceFile, log) : phoneDevice(serial, log, traceFile);
  let battery = null;
  if (!values.dry) {
    const { level, status } = readBattery(device.adb("shell", "dumpsys", "battery"));
    battery = { level, status, charging: charging({ status }) };
    log(`battery ${JSON.stringify(battery)}`);
  }
  const server = await startPageTimedServer(
    positionals[0],
    (note) => {
      notes.push(note);
      appendFileSync(join(out, "page-timing.jsonl"), `${JSON.stringify(note)}\n`);
    },
    played.root,
    preferences + pageScript({ frames, timer: values.timer }),
  );
  let taps = [];
  let stopped = null;
  let closed = null;
  let cleanup = null;
  try {
    await device.open(server, played.address);
    taps = await play(device, notes, log);
  } catch (error) {
    if (!(error instanceof PassFailure)) throw error;
    stopped = { reason: error.reason, detail: error.message };
  } finally {
    await device.close().catch((error) => {
      log(`closing: ${error.message}`);
      cleanup = error.message;
      if (error instanceof PassFailure) closed = { reason: error.reason, detail: error.message };
    });
    server.closeAllConnections();
    server.close();
  }
  const outcome = passOutcome(notes, taps, STEPS);
  if (!values.dry)
    return result({ ...outcome, failure: stopped ?? closed ?? outcome.failure, battery, cleanup });
  const worker = workerRecord(before, workerReading());
  log(`worker: ${JSON.stringify(worker)}`);
  const failure = stopped ?? closed ?? outcome.failure ?? spoiled(outcome.kinds);
  return result({ ...outcome, failure, worker, cleanup });
}

process.exit(await main());
