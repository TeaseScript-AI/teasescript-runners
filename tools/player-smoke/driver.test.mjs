import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import {
  GENERATED_CODE,
  loaded,
  navigate,
  noteLoads,
  pressPoint,
  reservePort,
  setViewport,
  value,
  waitFor,
  waitForBrowser,
  waitForKept,
  watchBrowser,
  waitUntil,
} from "./driver.mjs";

test("a browser start that fails says whether the browser exited and its stderr's last lines (#5539)", async () => {
  // a stand-in browser that opens no debugging port: it writes its reason to stderr and exits 3
  const browser = spawn(
    process.execPath,
    [
      "-e",
      'process.stderr.write("x".repeat(9000) + "\\nno display here\\n"); process.exitCode = 3;',
    ],
    { stdio: ["ignore", "ignore", "pipe"] },
  );
  const watched = watchBrowser(browser, 100);
  await new Promise((resolve) => browser.once("close", resolve));
  await assert.rejects(waitForBrowser(await reservePort(), browser, watched, 300), (error) => {
    assert.match(
      error.message,
      /^Chromium DevTools endpoint did not become available within \d+ ms\.\n/u,
    );
    assert.match(
      error.message,
      /\nChromium exited with code 3; its stderr, last lines:\nx+\nno display here$/u,
    );
    assert.ok(error.message.length < 300, "only the tail of a long stderr is kept");
    return true;
  });
});

test("a browser spawn that fails is named as such, also from a child without stderr, and the watch throws nothing (#5539)", async () => {
  // a missing executable: Node gives a child whose exitCode reads -2, which is no exit of the browser
  const missing = spawn("/nonexistent/chromium", [], { stdio: ["ignore", "ignore", "pipe"] });
  const watchedMissing = watchBrowser(missing);
  await new Promise((resolve) => missing.once("close", resolve));
  await assert.rejects(
    waitForBrowser(await reservePort(), missing, watchedMissing, 200),
    (error) => {
      assert.match(
        error.message,
        /\nChromium did not start: spawn \/nonexistent\/chromium ENOENT; its stderr is empty$/u,
      );
      return true;
    },
  );
  // a spawn past the open-files limit (EMFILE): a child with no stderr stream at all, whose error comes after spawn
  const crowded = Object.assign(new EventEmitter(), {
    stderr: undefined,
    exitCode: null,
    signalCode: null,
  });
  const watchedCrowded = watchBrowser(crowded);
  crowded.emit("error", Object.assign(new Error("spawn chromium EMFILE"), { code: "EMFILE" }));
  await assert.rejects(
    waitForBrowser(await reservePort(), crowded, watchedCrowded, 200),
    (error) => {
      assert.match(
        error.message,
        /\nChromium did not start: spawn chromium EMFILE; its stderr is empty$/u,
      );
      return true;
    },
  );
});

/**
 * A page whose `document.readyState` is `complete` from `completeAt` on (never with `null`), as the driver's own
 * expression reads it; with `heldMs`, a read answers only with the connection's transport failure after that long, as
 * one a navigation keeps waiting does after the connection's 30 s.
 */
function page({ completeAt = null, heldMs = null }) {
  return {
    call(_method, { expression }) {
      if (heldMs !== null)
        return new Promise((_resolve, reject) =>
          setTimeout(() => reject(new Error("Runtime.evaluate did not respond")), heldMs),
        );
      const complete = completeAt !== null && Date.now() >= completeAt;
      const document = { readyState: complete ? "complete" : "interactive" };
      return Promise.resolve({
        result: { result: { value: new Function("document", `return ${expression}`)(document) } },
      });
    },
  };
}

/** Runs the mocked clock in steps of 50 ms until `promise` settles; its outcome, and the clock then. */
async function settle(t, promise) {
  let outcome = null;
  promise.then(
    (value) => (outcome = { value }),
    (error) => (outcome = { error }),
  );
  while (outcome === null && Date.now() < 120_000) {
    await new Promise((resolve) => setImmediate(resolve));
    t.mock.timers.tick(50);
  }
  return { ...outcome, at: Date.now() };
}

test("a page load is waited for past 8 s, and a page that does not load stops the run at 30 s", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 0 });
  const slow = await settle(t, loaded(page({ completeAt: 9_000 })));
  assert.equal(slow.error, undefined);
  assert.ok(slow.at >= 9_000 && slow.at < 10_000, `loaded at ${slow.at} ms`);
  for (const stuck of [page({}), page({ heldMs: 120_000 })]) {
    const start = Date.now();
    const stopped = await settle(t, loaded(stuck));
    assert.match(stopped.error?.message ?? "", /The page did not load within/u);
    assert.ok(
      stopped.at - start >= 30_000 && stopped.at - start < 31_000,
      `stopped after ${stopped.at - start} ms`,
    );
  }
});

// On the real clock: the mocked one runs no promise work between two timers due at once.
test("a read held as long as the page's limit stops the run as a page load", async () => {
  await assert.rejects(loaded(page({ heldMs: 200 }), 200), /The page did not load within/u);
});

test("a page has the pointers of the window it loads in, and keeps them through a resize", async () => {
  const switched = [];
  const page = viewAfterLoads(0);
  const cdp = noteLoads({
    call(method, params) {
      if (method === "Emulation.setTouchEmulationEnabled") switched.push(params.enabled);
      return page.call(method, params);
    },
  });
  const load = async (...window) => {
    await setViewport(cdp, ...window);
    await navigate(cdp, "x");
    return switched.splice(0);
  };
  // Chromium takes the mouse from a page whose touch is switched off, also where it had none (#8149).
  assert.deepEqual(await load(1440, 900), []);
  await setViewport(cdp, 360, 667);
  assert.deepEqual(switched, []);
  assert.deepEqual(await load(360, 667, { touch: false }), []);
  assert.deepEqual(await load(360, 667), [true]);
  assert.deepEqual(await load(392, 745), []);
  assert.deepEqual(await load(1440, 900), [false]);
  // A reload is a load too.
  await setViewport(cdp, 360, 780);
  await cdp.call("Page.reload");
  assert.deepEqual(switched.splice(0), [true]);
  // The next scenario's window is a desktop's, and it asks for touch itself, as `screenEdge` does.
  await setViewport(cdp, 1440, 900);
  await cdp.call("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 1 });
  await navigate(cdp, "x");
  assert.deepEqual(switched, [true]);
});

/**
 * A loaded page whose first view shows `shownAfter` ms after each navigation or reload, as `document.shown`, and as
 * every element `settled` waits for but one named `absent`; that page call answers once its element shows or its own
 * deadline passes. A navigation finds the visit's databases deleted.
 */
function viewAfterLoads(shownAfter) {
  let loadedAt = Date.now();
  const shown = () => Date.now() - loadedAt >= shownAfter;
  const slices = [];
  const window = {
    __visitDeletions: {
      "teasescript-kept-sessions": { state: "deleted" },
      "teasescript-debug-rooms": { state: "deleted" },
    },
  };
  return noteLoads({
    slices,
    call(method, { expression } = {}) {
      if (method === "Page.reload" || method === "Page.navigate") loadedAt = Date.now();
      if (method === "Page.addScriptToEvaluateOnNewDocument")
        return Promise.resolve({ result: { identifier: "visit" } });
      if (method !== "Runtime.evaluate") return Promise.resolve({ result: {} });
      if (expression.includes("requestAnimationFrame")) {
        const slice = Number(/begun \+ (\d+);/u.exec(expression)[1]);
        slices.push(slice);
        const absent = expression.includes("absent");
        const left = absent ? slice : Math.max(0, shownAfter - (Date.now() - loadedAt));
        return new Promise((resolve) =>
          setTimeout(
            () =>
              resolve({
                result: {
                  result: {
                    value: shown() && !absent ? { value: { x: 1, y: 1 } } : { missed: {} },
                  },
                },
              }),
            Math.min(left, slice),
          ),
        );
      }
      const document = { readyState: "complete", shown: shown() };
      return Promise.resolve({
        result: {
          result: {
            value: new Function("document", "window", `return ${expression}`)(document, window),
          },
        },
      });
    },
  });
}

test("the first wait after a reload has 30 s for a view that takes 12 s, and any other wait 8 s", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 0 });
  const page = viewAfterLoads(12_000);
  const shown = () => waitFor(page, "document.shown");
  await page.call("Page.reload");
  // The driver's own wait for the load takes nothing from the first view's limit.
  await settle(t, loaded(page));
  const first = await settle(t, shown());
  assert.equal(first.error, undefined);
  assert.ok(first.at >= 12_000 && first.at < 13_000, `shown at ${first.at} ms`);
  // A wait on a read of its own is a first wait too.
  await page.call("Page.reload");
  assert.equal(
    (
      await settle(
        t,
        waitUntil(page, () => value(page, "document.shown")),
      )
    ).error,
    undefined,
  );
  await page.call("Page.reload");
  await settle(t, waitFor(page, "true"));
  const start = Date.now();
  const second = await settle(t, shown());
  assert.match(second.error?.message ?? "", /Timed out waiting for: document\.shown/u);
  assert.ok(
    second.at - start >= 8_000 && second.at - start < 9_000,
    `stopped after ${second.at - start} ms`,
  );
  const never = viewAfterLoads(Infinity);
  await never.call("Page.navigate", { url: "x" });
  const begun = Date.now();
  const stopped = await settle(t, waitFor(never, "document.shown"));
  assert.ok(
    stopped.at - begun >= 30_000 && stopped.at - begun < 31_000,
    `stopped after ${stopped.at - begun} ms`,
  );
});

test("after a navigation, the first settled wait has 30 s in page calls of at most 8 s, and a later one 8 s", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 0 });
  const page = viewAfterLoads(12_000);
  // navigate's own waits on the load and on the visit's databases take nothing from the first view's limit.
  assert.equal((await settle(t, navigate(page, "x"))).error, undefined);
  const first = await settle(t, pressPoint(page, "button"));
  assert.equal(first.error, undefined);
  assert.ok(first.at >= 12_000 && first.at < 13_000, `settled at ${first.at} ms`);
  assert.ok(Math.max(...page.slices) <= 8_000, `page calls of ${page.slices.join(", ")} ms`);
  const start = Date.now();
  const missed = await settle(t, pressPoint(page, "absent"));
  assert.match(missed.error?.message ?? "", /is not visible and enabled/u);
  assert.ok(
    missed.at - start >= 8_000 && missed.at - start < 9_000,
    `stopped after ${missed.at - start} ms`,
  );
});

const ENDS_AT = 10;
/**
 * A page of one button at rest whose holder, or a neighbour of it, runs `animation` until it has run `ENDS_AT` animation
 * frames, which its `frames` counts.
 */
function pageAnimating({ on = "holder", playState = "running", endTime = 200, frame }) {
  const button = {
    checkVisibility: () => true,
    matches: () => false,
    scrollIntoViewIfNeeded() {},
    getBoundingClientRect: () => ({ left: 10, top: 10, width: 80, height: 30 }),
  };
  const targets = {
    holder: { contains: (element) => element === button },
    neighbour: { contains: () => false },
  };
  const page = { frames: 0 };
  class Document {
    getAnimations() {
      if (page.frames >= ENDS_AT) return [];
      const effect = {
        pseudoElement: null,
        target: targets[on],
        getComputedTiming: () => ({ endTime }),
        getKeyframes: () => [
          { offset: 0, computedOffset: 0, easing: "ease", composite: "auto", ...frame },
        ],
      };
      return [{ playState, effect }];
    }
  }
  const document = Object.assign(new Document(), { button });
  const globals = {
    document,
    globalThis: { Document, document },
    requestAnimationFrame: (run) => setImmediate(() => run((page.frames += 1))),
  };
  page.call = async (method, { expression } = {}) =>
    method === "Runtime.evaluate"
      ? {
          result: {
            result: {
              value: await new Function(...Object.keys(globals), `return ${expression}`)(
                ...Object.values(globals),
              ),
            },
          },
        }
      : { result: {} };
  return page;
}

test("a press waits while a transition of what holds the element can still move it, and for no other animation (#8355)", async () => {
  const height = { height: "400px" };
  // Each row: [animation, whether the press waits for its end].
  const rows = [
    [{ frame: height }, true],
    [{ frame: { "--inset": "var(--inset-open)" } }, true],
    [{ frame: height, on: "neighbour" }, false],
    [{ frame: height, playState: "paused" }, false],
    [{ frame: height, endTime: Infinity }, false],
    [{ frame: { opacity: "0" } }, false],
    [{ frame: { "--photo-edge": "rgb(0, 0, 0)" } }, false],
  ];
  for (const [animation, waits] of rows) {
    const page = pageAnimating(animation);
    assert.deepEqual(await pressPoint(page, "document.button"), { x: 50, y: 25 });
    assert.equal(page.frames >= ENDS_AT, waits, JSON.stringify(animation));
  }
});

test("a keep of generated code is found by what it holds, and a keep that is not there fails naming what is kept", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 0 });
  // A keep of generated code, as the Playroom writes one: no message's text, its code's identity and its pending action.
  const kept = `{"format":"teasescript-save","code":{"plan":"sha256:${"a".repeat(64)}","generator":89},"state":{"foregroundAction":{"kind":"chatPacingGate"}}}`;
  // A keep of the engine's own state holds its messages' text and no code identity.
  const own = `{"format":"teasescript-snapshot","events":[{"kind":"say","text":"Goodbye, Ann"}]}`;
  const sessions = [
    ["development-package:goodbye", { snapshotJson: kept }],
    ["development-package:own", { snapshotJson: own }],
  ];
  const cdp = {
    call: async (method) =>
      method === "Runtime.evaluate" ? { result: { result: { value: sessions } } } : { result: {} },
  };
  assert.equal(await waitForKept(cdp, GENERATED_CODE, "development-package:goodbye"), kept);
  assert.equal(await waitForKept(cdp, "chatPacingGate"), kept);
  assert.equal(await waitForKept(cdp, "Goodbye, Ann"), own);
  const message = await settle(t, waitForKept(cdp, "Goodbye"));
  assert.match(
    message.error?.message ?? "",
    /^No session the Playroom keeps holds Goodbye: development-package:goodbye keeps \{"format"/u,
  );
  assert.ok(message.at >= 8_000 && message.at < 9_000, `failed at ${message.at} ms`);
  const notGenerated = await settle(t, waitForKept(cdp, GENERATED_CODE, "development-package:own"));
  assert.match(notGenerated.error?.message ?? "", /development-package:own keeps \{"format"/u);
  const elsewhere = await settle(t, waitForKept(cdp, GENERATED_CODE, "development-package:porch"));
  assert.match(
    elsewhere.error?.message ?? "",
    /^No session the Playroom keeps for development-package:porch holds .+: none is kept$/u,
  );
  const lost = {
    call: async () => {
      throw new Error("the DevTools socket closed");
    },
  };
  await assert.rejects(waitForKept(lost, GENERATED_CODE), /^Error: the DevTools socket closed$/u);
});
