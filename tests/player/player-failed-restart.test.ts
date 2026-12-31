import assert from "node:assert/strict";
import test, { before, type TestContext } from "node:test";

import { HOST_ANSWER_WAIT_MS, loadGeneratedBuild } from "../../playground/package-catalog.js";
import { MANIFEST_FORMAT, MANIFEST_VERSION } from "../../player/publication/manifest.js";
import {
  browser,
  FORMS,
  loadDebugStepsPage,
  page,
  pause,
  place,
  replies,
  says,
  SCOPE,
  stores,
  type Page,
} from "../helpers/player/debug-steps-page.js";
import {
  donorsOf,
  json,
  keepEarlier,
  open,
  refuseRequest,
  rejectRestore,
  storesOf,
} from "../helpers/player/session-import-harness.js";
import { until } from "../helpers/player/worker-topology.js";

before(loadDebugStepsPage);

/** A browser with saved values and an earlier kept session. */
async function browserOf(context: TestContext) {
  const { earlier } = await donorsOf(context);
  const at = storesOf();
  await keepEarlier(at, earlier, [{ key: "earlier", value: 1 }]);
  return at;
}

/*
 * The dialog after the Playroom's own restart failed (#6393; docs/ui/playroom-ui/START-RESUME-AND-END-A-SESSION.md,
 * "Session end and failure"): Continue restarts as the Playroom does, and a save its check refuses shows the start page
 * with Start; Exit shows the start page with Continue in Start's place. Over the earlier session, kept.
 */
/** What each cause does to the restart's restore: the engine refuses it, or the request fails with no reply at once. */
const MET = {
  restoreRejected: "the engine's refusal",
  restoreLost: "a failure without a reply",
} as const;
const AFTER_FAILED_RESTART = [
  { cause: "restoreRejected", choice: "Continue", refused: true },
  { cause: "restoreLost", choice: "Continue", refused: false },
  { cause: "restoreRejected", choice: "Exit", refused: true },
] as const;

for (const { cause, choice, refused } of AFTER_FAILED_RESTART)
  test(`after a restart whose restore met ${MET[cause]}, ${choice} ${refused ? "over the refusal" : "on a host that restores"}`, async (context) => {
    browser(context);
    const at = await browserOf(context);
    const fail = (bridge: Page["bridge"]) =>
      void (cause === "restoreRejected"
        ? rejectRestore(context, bridge)
        : refuseRequest(context, bridge, "restoreKept", Infinity));
    const wire = replies();
    const clicked = replies();
    const p = await open(context, at, wire, {
      next: [
        { beforePrepare: fail },
        { wire: clicked, ...(refused ? { beforePrepare: fail } : {}) },
      ],
    });
    void wire.hold("captureKeep");
    await p.player.activate();
    await until(() => p.player.session.value?.state.status === "waiting", "the run", "host");
    const seen = json(p.player.session.value!.events);
    const stored = await at.state();
    p.lose();
    await until(() => p.player.recovery.value !== null, "the dialog", "host");
    assert.deepEqual(p.player.recovery.value, { offer: "continue", where: "session" }, "Continue");
    assert.equal(
      p.player.lossAfter.value,
      "failedRestart",
      "The Playroom couldn't restart this session.",
    );
    assert.deepEqual(json(p.player.session.value?.events), seen, "the stopped conversation stays");
    if (choice === "Exit") {
      p.player.recoveryToStartPage();
      assert.deepEqual(
        p.player.recovery.value,
        { offer: "continue", where: "page" },
        "Continue in Start's place",
      );
      assert.deepEqual(await at.state(), stored, "the stores as they were");
      assert.equal(p.player.session.value, null, "the start page");
      return;
    }
    void clicked.hold("captureKeep");
    void p.player.activate();
    await until(
      () =>
        p.player.activation.value !== null ||
        p.player.notices.value.some((n) => n.key === "restarted"),
      "Continue's end",
      "host",
    );
    await pause(20);
    assert.equal(p.player.recovery.value, null, "no dialog");
    if (refused) {
      assert.equal(p.player.activation.value, "start", "the start page with Start");
      assert.equal(p.player.session.value, null, "nothing begins");
      return;
    }
    assert.equal(p.player.activation.value, null, "no start page");
    assert.equal(p.player.session.value?.connection, p.replacements[1]?.bridge, "the click's host");
    assert.deepEqual(
      clicked.ops().filter((op) => op === "start" || op === "continue"),
      ["continue"],
      "the save continued",
    );
    const { earlier } = await donorsOf(context);
    assert.deepEqual(
      json(p.player.session.value!.events.slice(0, earlier.events.length)),
      json(earlier.events),
      "the kept session goes on",
    );
    // Details list the loss, restarted by the click, and the failed attempt before it.
    assert.deepEqual(
      p.player.restartLog.value.map(({ outcome }) => outcome),
      ["restarted", "failed"],
      "Details",
    );
  });

/*
 * A Debug room's session saved at a statement stop, whose restart after a loss meets its Debug form unavailable, by its
 * manifest or by the package reader's deadline (#6393): the dialog keeps Continue, with the start page's explanation and its
 * reason in Technical details; a Continue that meets it again shows that explanation with Start, and only that Start
 * replaces the save. Reopened with the form available, the save continues at its stop.
 */
for (const cause of ["manifest", "deadline"] as const)
  for (const then of ["reopen", "Start"] as const)
    test(`a Debug session saved at a stop, its restart's Debug form unavailable by ${cause}: Continue, then ${then}`, async (context) => {
      const surface = browser(context);
      const repositories = stores();
      const original = Object.getOwnPropertyDescriptor(globalThis, "location");
      Object.defineProperty(globalThis, "location", {
        configurable: true,
        value: new URL("https://example.test/"),
      });
      context.after(() => {
        if (original) Object.defineProperty(globalThis, "location", original);
        else Reflect.deleteProperty(globalThis, "location");
      });
      // The package reader's deadline, run at once where the server never answers.
      let deadline = () => {};
      const timeout = globalThis.setTimeout;
      // EVIDENCE: fixture: the stand-in keeps setTimeout's call shape and only holds the reader's deadline for the fetch.
      context.mock.method(globalThis, "setTimeout", ((run: () => void, ms?: number) => {
        if (ms === HOST_ANSWER_WAIT_MS) deadline = run;
        return timeout(run, ms);
      }) as typeof setTimeout);
      context.mock.method(globalThis, "fetch", async (url: URL, init?: RequestInit) => {
        assert.match(url.pathname, /\/debug-manifest\.json$/);
        if (cause === "manifest")
          return Response.json({
            format: MANIFEST_FORMAT,
            version: MANIFEST_VERSION,
            reason: "No stepping support.",
          });
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(init.signal!.reason));
          queueMicrotask(deadline);
        });
      });
      // Each replacement host's read of the form, `unavailable` by the manifest or rejected at the deadline.
      const unavailable = () => {
        const read = loadGeneratedBuild("test", "debug");
        read.catch(() => {});
        return read;
      };
      const reason = cause === "manifest" ? /No stepping support\./ : /10 seconds/;
      const p = await page(context, repositories, FORMS.debug, true, FORMS.release, {
        wire: replies(),
        next: [{ debug: unavailable() }, { debug: unavailable() }],
      });
      await until(() => p.view()?.step === "offered", "the debug form", "host");
      p.debug.steps.value!.step();
      await p.player.activate();
      await until(() => place(p.view()) === "main.tease:1:1", "the first stop", "host");
      for (const line of [2, 3]) {
        p.debug.steps.value!.step();
        await until(() => place(p.view()) === `main.tease:${line}:1`, "the step", "host");
      }
      surface.hideAndShow();
      const kept = () => repositories.debugRooms.session(SCOPE);
      let saved: Awaited<ReturnType<typeof kept>> = null;
      await until(
        () => {
          void kept().then((found) => (saved = found));
          return (
            saved?.events.some((event) => JSON.stringify(event).includes("start true")) === true
          );
        },
        "the save at the stop",
        "host",
      );
      const snapshot = saved!.snapshotJson;
      const warning =
        "Debug isn't available for this Tease right now, so this session can't continue yet. Try again later, or choose {start} to start over (this replaces the kept session).";
      p.lose();
      await until(() => p.player.recovery.value !== null, "the dialog", "host");
      assert.deepEqual(p.player.recovery.value, { offer: "continue", where: "session" });
      const details = p.player.lossError.value?.message ?? "";
      assert.ok(details.startsWith(`${warning.replace("{start}", "Start")} `), "the explanation");
      assert.match(details, reason, "its reason");
      assert.ok(
        p.player.restartLog.value.some(({ outcome }) => outcome === "failed"),
        "Details",
      );
      // Exit, then a Continue that meets the form unavailable again: the explanation with Start.
      p.player.recoveryToStartPage();
      await p.player.activate();
      await until(() => p.player.activation.value === "start", "Start", "host");
      assert.equal(p.player.outdatedSession.value?.summary, warning, "the explanation with Start");
      assert.match(p.player.outdatedSession.value?.message ?? "", reason, "its reason with Start");
      assert.equal((await kept())?.snapshotJson, snapshot, "the save as it was");
      if (then === "Start") {
        await p.player.activate();
        await until(() => says(p.player).length > 0, "the new session", "host");
        surface.hideAndShow();
        let replaced = false;
        await until(
          () => {
            void kept().then(
              (found) => (replaced = found !== null && found.snapshotJson !== snapshot),
            );
            return replaced;
          },
          "the save replaced",
          "host",
        );
        return;
      }
      p.scope.stop();
      const again = await page(context, repositories, FORMS.debug, true, FORMS.release);
      assert.equal(again.player.activation.value, "continue");
      await again.player.activate();
      await until(() => place(again.view()) === "main.tease:3:1", "the stop again", "host");
      assert.deepEqual(says(again.player), ["start true"], "the session as it was");
    });
