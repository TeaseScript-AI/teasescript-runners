import assert from "node:assert/strict";
import test, { before } from "node:test";

import {
  browser,
  FORMS,
  formsOf,
  line,
  loadDebugStepsPage,
  page,
  pause,
  place,
  replies,
  says,
  sceneClock,
  SCOPE,
  stores,
  UNAVAILABLE,
  type Gate,
} from "../helpers/player/debug-steps-page.js";
import type { BridgeRequest } from "../../player/engine-bridge/protocol.js";
import type { SessionTransfer } from "../../player/persistence/session-transfer.js";
import { decodeMessage, encodeMessage } from "../../player/engine-bridge/transport.js";
import { inProcessBridge } from "../helpers/bridge/in-process.js";
import { readForImport } from "../helpers/player/transfer-read.js";
import { until } from "../helpers/player/worker-topology.js";

/*
 * Debug's Step and Run in the Playroom (#3027, docs/DEBUGGER.md "Execution modes") through the real composables: the
 * Steps section, Debug Start's arm, time and buttons at a stop, a Storage edit and Debug off there, a session kept at a
 * stop, and one imported at an event hold, which the page shows as today (#4407).
 */

before(loadDebugStepsPage);

test("Back at a statement stop is refused as busy", async (context) => {
  browser(context);
  const rewindSeeks = {
    available: () => true,
    witnessRow: () => 1,
    seek: () => new Promise<never>(() => {}),
    end: async () => {},
  };
  const { player, debug, view } = await page(context, stores(), FORMS.debug, true, FORMS.release, {
    rewindSeeks,
  });
  await until(() => view()?.step === "offered", "the debug form is loaded", "host");
  debug.steps.value!.step();
  await player.activate();
  await until(() => player.session.value?.facts.steps?.stop != null, "the first stop", "host");
  void player.rewind.owner.back(0);
  assert.equal(player.rewind.owner.holds.value, false);
  assert.ok(
    player.notices.value.some(
      (notice) =>
        notice.message === "Can't go back while the session is busy. Try again in a moment.",
    ),
  );
});

test("Step arms the prepared Start, which its click starts before its first statement; at a stop the time controls are off and the buttons inactive; Step goes on, Run runs on", async (context) => {
  browser(context);
  const { player, debug, view } = await page(context, stores());
  await until(() => view()?.step === "offered", "the debug form is loaded", "host");
  assert.equal(line(view()), "Choose Step to stop before the first statement when you start.");
  debug.steps.value!.step();
  assert.deepEqual(view(), {
    line: "The session will stop before its first statement when you start. Run cancels this.",
    place: null,
    reason: null,
    step: null,
    run: true,
  });
  await player.activate();
  await until(() => player.session.value?.facts.steps?.stop != null, "the first stop", "host");
  assert.deepEqual(view(), {
    line: "Stopped before the statement",
    place: "main.tease:1:1",
    reason: null,
    step: "offered",
    run: true,
  });
  assert.deepEqual(
    [debug.time.value!.canSkip.value, debug.time.value!.canAdvance.value],
    [false, false],
  );
  debug.steps.value!.step();
  await until(() => place(view()) === "main.tease:2:1", "the second stop", "host");
  assert.deepEqual(
    player.permanentButtons.value.map((button) => button.busy),
    [true],
  );
  debug.steps.value!.step();
  await until(() => place(view()) === "main.tease:3:1", "the third stop", "host");
  assert.deepEqual(says(player), ["start true"]);
  debug.steps.value!.run();
  await until(() => player.session.value?.state.status === "waiting", "the wait", "host");
  assert.deepEqual(
    [says(player), line(view()), player.permanentButtons.value.map((button) => button.busy)],
    [["start true", "a true"], "Stepping off", [false]],
  );
  assert.equal(debug.time.value!.canAdvance.value, true);
  assert.equal(player.hostError.value, null);
});

test("Run, Debug turned off and a new preparation disarm the prepared Start, which then starts as a plain Start", async (context) => {
  browser(context);
  const { player, debug, view, prepare } = await page(context, stores());
  await until(() => view()?.step === "offered", "the debug form is loaded", "host");
  debug.steps.value!.step();
  debug.steps.value!.run();
  assert.equal(line(view()), "Choose Step to stop before the first statement when you start.");
  // Debug turned off disarms it too.
  debug.steps.value!.step();
  debug.active.value = false;
  debug.active.value = true;
  await until(() => view()?.step === "offered", "the debug form again", "host");
  assert.equal(line(view()), "Choose Step to stop before the first statement when you start.");
  debug.steps.value!.step();
  await prepare();
  await until(() => view()?.step === "offered", "the debug form is loaded again", "host");
  assert.equal(line(view()), "Choose Step to stop before the first statement when you start.");
  await player.activate();
  await until(() => player.session.value?.state.status === "waiting", "the wait", "host");
  assert.deepEqual(
    [says(player), player.session.value!.facts.steps],
    [["start true", "a true"], null],
  );
});

test("the Start's click takes its arm: Debug turned off while it reads the stored values leaves the Start armed, and the stop it reaches runs on with Debug off", async (context) => {
  browser(context);
  let gated = false;
  let open: (() => void) | undefined;
  const wire = replies();
  const { player, debug, view } = await page(
    context,
    stores(() => (gated ? new Promise<void>((resolve) => (open = resolve)) : Promise.resolve())),
    FORMS.debug,
    true,
    FORMS.release,
    { wire },
  );
  await until(() => view()?.step === "offered", "the debug form is loaded", "host");
  debug.steps.value!.step();
  gated = true;
  const started = player.activate();
  await until(() => open !== undefined, "the Start reads the stored values", "host");
  assert.equal(player.activation.value, null, "the click took the prepared Start");
  debug.active.value = false;
  open!();
  await started;
  await until(() => says(player).length === 2, "the Start runs on", "host");
  // EVIDENCE: fixture: `start`'s arguments carry the Debug Start's `debug`.
  const start = wire.posts.find((post) => post.op === "start")!.args as {
    readonly debug?: unknown;
  };
  assert.deepEqual(start.debug, { step: true }, "the arm the click took");
  assert.deepEqual(
    wire.ops().filter((op) => op === "start" || op === "debugRun"),
    ["start", "debugRun"],
  );
  assert.deepEqual(says(player), ["start false", "a false"]);
});

test("scene time stands still at a stop, also across a Step to another stop and a Storage edit there, and goes on from the publication that leaves it: after Run, a Step or Debug off into a wait, and a second queued Run, it counts the time since, once", async (context) => {
  browser(context);
  const clock = sceneClock(context);
  const elapsed = async (
    leave: (
      shown: Awaited<ReturnType<typeof page>>,
      wire: ReturnType<typeof replies>,
    ) => Promise<void>,
    forms = FORMS,
  ) => {
    const wire = replies();
    const shown = await page(context, stores(), forms.debug, true, forms.release, { wire });
    await until(() => shown.view()?.step === "offered", "the debug form", "host");
    shown.debug.steps.value!.step();
    await shown.player.activate();
    await until(
      () => shown.player.session.value?.facts.steps?.stop != null,
      "the first stop",
      "host",
    );
    const at = shown.player.session.value!.state.observedSessionTimeMs;
    clock.advance(2_500);
    await leave(shown, wire);
    clock.advance(450);
    await shown.player.observe();
    const counted = shown.player.session.value!.state.observedSessionTimeMs - at;
    shown.scope.stop();
    return counted;
  };
  const waiting = (shown: Awaited<ReturnType<typeof page>>) =>
    until(
      () =>
        shown.player.session.value?.state.status === "waiting" &&
        shown.player.session.value.facts.steps?.stop == null,
      "the wait",
      "host",
    );
  // Run, after a Step to the next stop and a Storage edit there, which keep the time still.
  assert.equal(
    await elapsed(async (shown) => {
      const at = shown.player.session.value!.state.observedSessionTimeMs;
      shown.debug.steps.value!.step();
      await until(() => place(shown.view()) === "main.tease:2:1", "the next stop", "host");
      clock.advance(1_000);
      await shown.player.editSavedData({ key: "k", value: 1, expected: undefined });
      clock.advance(1_000);
      assert.equal(shown.player.session.value!.state.observedSessionTimeMs, at);
      shown.debug.steps.value!.run();
      await waiting(shown);
    }),
    450,
  );
  // A Step into a wait, armed there.
  const timed = formsOf('wait 5 s\nsay "after", instant\nwait 60 s\nexit');
  assert.equal(
    await elapsed(async (shown) => {
      shown.debug.steps.value!.step();
      await until(
        () =>
          shown.player.session.value?.facts.steps?.stop == null &&
          shown.player.session.value?.facts.steps?.stepping === true,
        "armed in the wait",
        "host",
      );
    }, timed),
    450,
  );
  // Debug off, which runs the session on.
  assert.equal(
    await elapsed(async (shown) => {
      shown.debug.active.value = false;
      await waiting(shown);
    }),
    450,
  );
  // Two Runs queued: the second one's reply, 500 ms after the first released the stop, rebases nothing.
  assert.equal(
    await elapsed(async (shown, wire) => {
      const first = wire.hold("debugRun");
      shown.debug.steps.value!.run();
      const releaseFirst = await first;
      const second = wire.hold("debugRun");
      shown.debug.steps.value!.run();
      releaseFirst();
      const releaseSecond = await second;
      await waiting(shown);
      clock.advance(500);
      releaseSecond();
      await until(
        () => wire.ops().filter((op) => op === "debugRun").length === 2,
        "the second Run",
        "host",
      );
      await pause(20);
    }),
    950,
  );
  // A Storage edit's reply after the release rebases nothing.
  assert.equal(
    await elapsed(async (shown) => {
      shown.debug.steps.value!.run();
      await waiting(shown);
      clock.advance(300);
      await shown.player.editSavedData({ key: "k", value: 1, expected: undefined });
    }),
    750,
  );
});

test("a stop arrives at its first stop, at each Step's stop (the same mark again in a loop too) and where an observation reaches one; a publication at the stop shown is none", async (context) => {
  browser(context);
  const clock = sceneClock(context);
  const loop = formsOf('repeat 3 {\n}\nwait 5 s\nsay "after", instant\nwait 60 s\nexit');
  const { player, debug, view } = await page(context, stores(), loop.debug, true, loop.release);
  await until(() => view()?.step === "offered", "the debug form", "host");
  const arrivals = () => player.statementSteps.arrivals.value;
  debug.steps.value!.step();
  await player.activate();
  await until(() => arrivals() === 1, "the first stop", "host");
  const marks: (string | null)[] = [place(view())];
  for (let step = 2; step <= 5; step += 1) {
    debug.steps.value!.step();
    await until(() => arrivals() === step, `the stop of Step ${step - 1}`, "host");
    marks.push(place(view()));
  }
  assert.ok(
    marks.some((mark, index) => index > 0 && mark === marks[index - 1]),
    `a Step reached the mark it left: ${marks.join(", ")}`,
  );
  await player.editSavedData({ key: "k", value: 1, expected: undefined });
  await pause(20);
  assert.equal(arrivals(), 5, "an edit at the stop is no arrival");
  // Into the wait, armed there; its observation past the wait reaches the next stop.
  // A Step stands armed at a stop too; in the wait, no stop shows.
  const inWait = () =>
    player.session.value?.facts.steps?.stop == null &&
    player.session.value?.facts.steps?.stepping === true;
  while (!inWait()) {
    const before = arrivals();
    debug.steps.value!.step();
    await until(() => arrivals() > before || inWait(), "the next Step", "host");
  }
  const armed = arrivals();
  clock.advance(5_100);
  await player.observe();
  await until(() => arrivals() === armed + 1, "the observation's stop", "host");
});

test("the Steps of Debug turned off do nothing: an old Step or Run neither arms the Start nor reaches a session", async (context) => {
  browser(context);
  const wire = replies();
  const { player, debug, view } = await page(context, stores(), FORMS.debug, true, FORMS.release, {
    wire,
  });
  await until(() => view()?.step === "offered", "the debug form is loaded", "host");
  const retired = debug.steps.value!;
  debug.active.value = false;
  debug.active.value = true;
  await until(() => view()?.step === "offered", "the new Steps' form", "host");
  retired.step();
  assert.equal(line(view()), "Choose Step to stop before the first statement when you start.");
  await player.activate();
  await until(() => player.session.value?.state.status === "waiting", "the wait", "host");
  retired.step();
  retired.run();
  await pause(40);
  assert.deepEqual(
    wire.ops().filter((op) => op === "debugStep" || op === "debugRun"),
    [],
  );
});

test("a session paused at its very first draw is kept there, and kept on from there once the draw is chosen", async (context) => {
  browser(context);
  const drawn = formsOf('let won = chance(50)\nsave 7 as "score"\nshowButton "Go"\nexit');
  const repositories = stores();
  const { player, debug } = await page(context, repositories, drawn.debug, true, drawn.release);
  await until(() => debug.random.value?.available.value === true, "the debug form", "host");
  debug.random.value!.enabled.value = true;
  await player.activate();
  await until(() => player.randomDraw.value !== null, "the first draw", "host");
  assert.equal(player.session.value!.state.status, "ready");
  await pause(100);
  assert.notEqual(await repositories.debugRooms.session(SCOPE), null);
  await player.resolveRandomDraw(player.randomDraw.value!.drawId, "natural");
  await until(() => player.session.value?.state.status === "waiting", "the button", "host");
  assert.deepEqual(await player.readSavedData({ asNow: true }), [{ key: "score", value: 7 }]);
});

test("a Debug Storage edit at a stop is taken there, and the statement Run goes on to reads it", async (context) => {
  browser(context);
  const reads = formsOf(
    'say "start", instant\nlet value = load("k", default: 0)\nsay "value ${value}", instant\nwait 60 s\nexit',
  );
  const { player, debug, view } = await page(context, stores(), reads.debug, true, reads.release);
  await until(() => view()?.step === "offered", "the debug form is loaded", "host");
  debug.steps.value!.step();
  await player.activate();
  await until(() => player.session.value?.facts.steps?.stop != null, "the first stop", "host");
  debug.steps.value!.step();
  await until(() => place(view()) === "main.tease:2:1", "the stop before load", "host");
  assert.deepEqual(await player.editSavedData({ key: "k", value: 7, expected: undefined }), {
    kind: "saved",
  });
  assert.deepEqual(
    [line(view()), place(view())],
    ["Stopped before the statement", "main.tease:2:1"],
  );
  debug.steps.value!.run();
  await until(() => player.session.value?.state.status === "waiting", "the wait", "host");
  assert.deepEqual(says(player), ["start", "value 7"]);
});

test("Debug turned off at a stop sets the mode, then runs on: the next statement reads Debug off", async (context) => {
  browser(context);
  const { player, debug, view } = await page(context, stores());
  await until(() => view()?.step === "offered", "the debug form is loaded", "host");
  debug.steps.value!.step();
  await player.activate();
  await until(() => player.session.value?.facts.steps?.stop != null, "the first stop", "host");
  debug.steps.value!.step();
  debug.steps.value!.step();
  await until(() => place(view()) === "main.tease:3:1", "the stop before a", "host");
  debug.active.value = false;
  await until(() => player.session.value?.state.status === "waiting", "the wait", "host");
  assert.deepEqual(says(player), ["start true", "a false"]);
  assert.equal(player.session.value!.facts.steps?.stepping, false);
  assert.equal(debug.steps.value, null);
});

test("a session kept at a stop: Continue stands at the stop with Debug on, and runs on with the features off", async (context) => {
  const surface = browser(context);
  const repositories = stores();
  const first = await page(context, repositories);
  await until(() => first.view()?.step === "offered", "the debug form is loaded", "host");
  first.debug.steps.value!.step();
  await first.player.activate();
  await until(
    () => first.player.session.value?.facts.steps?.stop != null,
    "the first stop",
    "host",
  );
  first.debug.steps.value!.step();
  first.debug.steps.value!.step();
  await until(() => place(first.view()) === "main.tease:3:1", "the stop before a", "host");
  surface.hideAndShow();
  let kept = false;
  await until(
    () => {
      void repositories.debugRooms.read(SCOPE).then((room) => (kept = room?.session === true));
      return kept;
    },
    "the debug room keeps its session",
    "host",
  );
  first.scope.stop();

  const on = await page(context, repositories);
  assert.equal(on.player.activation.value, "continue");
  await on.player.activate();
  await until(() => on.player.session.value?.facts.steps?.stop != null, "the kept stop", "host");
  assert.deepEqual(
    [says(on.player), line(on.view()), place(on.view())],
    [["start true"], "Stopped before the statement", "main.tease:3:1"],
  );
  on.scope.stop();

  const off = await page(context, repositories, FORMS.debug, false);
  assert.equal(off.player.activation.value, "continue");
  await off.player.activate();
  await until(() => off.player.session.value?.state.status === "waiting", "the wait", "host");
  assert.deepEqual(says(off.player), ["start true", "a false"]);
  assert.equal(off.player.hostError.value, null);
});

test("with no debug form the Steps section says why and offers nothing", async (context) => {
  browser(context);
  const { view } = await page(context, stores(), UNAVAILABLE);
  await until(() => view()?.reason != null, "the form's unavailability", "host");
  assert.deepEqual(view(), {
    line: "Stepping is not available for this Tease.",
    place: null,
    reason: UNAVAILABLE.reason,
    step: null,
    run: false,
  });
});

test("a time jump that reaches a statement stop ends there, and the time controls stay off until Run", async (context) => {
  browser(context);
  const jumped = formsOf('say "a", instant\nwait 1 s\nsay "b", instant\nwait 60 s\nexit');
  const { player, debug, view } = await page(context, stores(), jumped.debug, true, jumped.release);
  await player.activate();
  await until(() => player.session.value?.state.status === "waiting", "the first wait", "host");
  await until(() => view()?.step === "offered", "the debug form is loaded", "host");
  debug.steps.value!.step();
  await until(() => line(view()) === "Step stops before the next statement.", "Step armed", "host");
  await debug.time.value!.advanceBy(10_000);
  assert.deepEqual(
    [line(view()), place(view()), says(player), debug.time.value!.canAdvance.value],
    ["Stopped before the statement", "main.tease:3:1", ["a"], false],
  );
  debug.steps.value!.run();
  await until(() => says(player).includes("b"), "Run", "host");
  assert.equal(debug.time.value!.canAdvance.value, true);
});

test("Steps names each kind of stop: a statement, a loop, its next round and a condition", async (context) => {
  browser(context);
  const phases = formsOf(
    [
      'say "before", instant',
      "repeat 1 {",
      '  say "round", instant',
      "}",
      "if 1 < 2 {",
      '  say "checked", instant',
      "}",
      "wait 60 s",
      "exit",
    ].join("\n"),
  );
  const { player, debug, view } = await page(context, stores(), phases.debug, true, phases.release);
  await until(() => view()?.step === "offered", "the debug form is loaded", "host");
  debug.steps.value!.step();
  await player.activate();
  const seen: string[] = [];
  for (const within = Date.now() + 10_000; !seen.includes("the condition main.tease:5:4");) {
    assert.ok(Date.now() < within, `the stops: ${seen.join(", ")}`);
    await until(() => view()?.step === "offered", "a stop", "host");
    const at = `${line(view())!.replace("Stopped before ", "")} ${place(view())}`;
    if (seen.at(-1) !== at) {
      seen.push(at);
      debug.steps.value!.step();
    }
    await pause(5);
  }
  // Each phase's first stop.
  const firsts = new Map<string, string>();
  for (const at of seen) {
    const [phase, where] = [at.slice(0, at.lastIndexOf(" ")), at.slice(at.lastIndexOf(" ") + 1)];
    if (!firsts.has(phase)) firsts.set(phase, where);
  }
  assert.deepEqual(Object.fromEntries(firsts), {
    "the statement": "main.tease:1:1",
    "the loop": "main.tease:2:1",
    "the next round": "main.tease:2:1",
    "the condition": "main.tease:5:4",
  });
});

/** Says `a`, then waits a minute while a timer's block runs after a second. */
const TIMER = formsOf(
  ['say "a", instant', "timer async 1 s {", '  say "tick", instant', "}", "wait 60 s", "exit"].join(
    "\n",
  ),
);

test("a jump that reaches a stop in a timer's block ends there, with every time control off, and Run does not take it up again", async (context) => {
  browser(context);
  const { player, debug, view } = await page(context, stores(), TIMER.debug, true, TIMER.release);
  await player.activate();
  await until(() => player.session.value?.state.status === "waiting", "the wait", "host");
  await until(() => view()?.step === "offered", "the debug form is loaded", "host");
  debug.steps.value!.step();
  await until(() => line(view()) === "Step stops before the next statement.", "Step armed", "host");
  const ended = await Promise.race([
    debug.time.value!.advanceBy(10_000).then(() => "ended"),
    pause(3_000).then(() => "still jumping"),
  ]);
  assert.deepEqual(
    [ended, line(view()), place(view())],
    ["ended", "Stopped before the statement", "main.tease:3:3"],
  );
  assert.deepEqual(
    [debug.time.value!.canSkip.value, debug.time.value!.canAdvance.value],
    [false, false],
  );
  debug.steps.value!.run();
  await until(() => says(player).includes("tick"), "Run", "host");
  await pause(200);
  assert.ok(player.session.value!.state.observedSessionTimeMs < 10_000, "the jump did not go on");
  assert.equal(debug.time.value!.canSkip.value, true);
});

test("auto-skip stops at a statement stop it reaches, and goes on after Run", async (context) => {
  browser(context);
  const { player, debug, view } = await page(context, stores(), TIMER.debug, true, TIMER.release);
  await player.activate();
  await until(() => player.session.value?.state.status === "waiting", "the wait", "host");
  await until(() => view()?.step === "offered", "the debug form is loaded", "host");
  debug.steps.value!.step();
  await until(() => line(view()) === "Step stops before the next statement.", "Step armed", "host");
  debug.time.value!.autoSkip.value = true;
  await until(() => place(view()) === "main.tease:3:3", "the stop in the timer's block", "host");
  await pause(300);
  assert.deepEqual(
    [place(view()), player.session.value!.state.observedSessionTimeMs < 10_000],
    ["main.tease:3:3", true],
  );
  debug.steps.value!.run();
  await until(() => player.session.value?.state.status === "halted", "the exit", "host");
});

test("at a stop with a timer due, Skip event is off until Run", async (context) => {
  browser(context);
  const due = formsOf(
    [
      "timer async 30 s {",
      '  say "late", instant',
      "}",
      'say "a", instant',
      "wait 60 s",
      "exit",
    ].join("\n"),
  );
  const { player, debug, view } = await page(context, stores(), due.debug, true, due.release);
  await until(() => view()?.step === "offered", "the debug form is loaded", "host");
  debug.steps.value!.step();
  await player.activate();
  await until(() => player.session.value?.facts.steps?.stop != null, "the first stop", "host");
  debug.steps.value!.step();
  await until(() => place(view()) === "main.tease:4:1", "the stop after the timer", "host");
  assert.equal(debug.time.value!.canSkip.value, false);
  debug.steps.value!.run();
  await until(() => player.session.value?.state.status === "waiting", "the wait", "host");
  assert.equal(debug.time.value!.canSkip.value, true);
});

/** Says "first", then waits 10 s before "next": a Step armed in the wait stops before line 3. */
const RECOVERED = formsOf(
  ['say "first", instant', "wait 10 s", 'say "next", instant', "wait 60 s", "exit"].join("\n"),
);

test("a recovered page asks its new host whether the script has a debug form, though both hosts name the plan p1", async (context) => {
  for (const [before, after] of [
    [UNAVAILABLE, RECOVERED.debug],
    [RECOVERED.debug, UNAVAILABLE],
  ] as const) {
    const surface = browser(context);
    const clock = sceneClock(context);
    const fresh = replies();
    const p = await page(context, stores(), before, true, RECOVERED.release, {
      next: [{ debug: after, wire: fresh }],
    });
    await until(() => p.view()?.step !== "waiting", "the first host's answer", "host");
    const plan = p.preparation.plan;
    p.lose();
    await until(() => p.player.stopped.value, "the connection lost", "host");
    await p.player.activate();
    await until(() => says(p.player).includes("first"), "the recovered Start runs", "host");
    const shown = p.player.session.value!;
    // The click took the replacement, which issued the same token.
    assert.equal(shown.connection, p.replacements[0]!.bridge);
    assert.equal(shown.planToken, plan);
    await until(() => p.view()?.step !== "waiting", "the new host's answer", "host");
    assert.equal(fresh.ops().filter((op) => op === "loadDebugForm").length, 1);
    if (after === UNAVAILABLE) {
      assert.deepEqual([p.view()?.step, p.view()?.reason], [null, UNAVAILABLE.reason]);
      assert.deepEqual(
        fresh.ops().filter((op) => op === "debugStep"),
        [],
      );
      assert.equal(p.player.hostError.value, null);
    } else {
      assert.equal(p.view()?.step, "offered");
      p.debug.steps.value!.step();
      await until(
        () => line(p.view()) === "Step stops before the next statement.",
        "armed",
        "host",
      );
      clock.advance(10_050);
      surface.show();
      await until(() => place(p.view()) === "main.tease:3:1", "the stop before line 3", "host");
      assert.equal(p.player.hostError.value, null);
    }
    p.scope.stop();
  }
});

test("a second loss while the replacement prepares keeps the recovery, which goes on in a third host", async (context) => {
  browser(context);
  const interim = replies();
  const third = replies();
  const p = await page(context, stores(), FORMS.debug, true, FORMS.release, {
    next: [{ wire: interim }, { wire: third }],
  });
  await until(() => p.view()?.step === "offered", "the debug form", "host");
  p.lose();
  await until(() => p.player.stopped.value, "the connection lost", "host");
  const holding = interim.hold("prepare");
  const first = p.player.activate();
  const release = await holding;
  p.replacements[0]!.lose();
  await first;
  assert.equal(p.player.recovery.value?.offer, "start", "the recovery stays offered");
  await p.player.activate();
  await until(() => p.player.session.value !== null, "the recovered session", "host");
  assert.equal(p.player.session.value!.connection, p.replacements[1]!.bridge);
  assert.equal(p.player.session.value!.planToken, p.preparation.plan);
  assert.deepEqual(
    interim.ops().filter((op) => op === "start"),
    [],
  );
  assert.deepEqual(
    third.ops().filter((op) => op === "start"),
    ["start"],
  );
  release();
  assert.equal(p.player.stopped.value, false);
});

test("a parked clock basis names its host: a recovered session with the same id and revision is observed", async (context) => {
  const surface = browser(context);
  const clock = sceneClock(context);
  const timed = formsOf(
    ['say "a", instant', "wait 1 s", 'say "b", instant', "wait 60 s", "exit"].join("\n"),
  );
  // The first host refuses each observation's basis, as a stale one (`player-clock-observations.test.ts`).
  const refusing = replies();
  const stale: Gate = {
    ...refusing,
    wrapPort: (underlying) =>
      refusing.wrapPort({
        ...underlying,
        post(message) {
          // EVIDENCE: fixture: the page's client posts only bridge requests on this port.
          const request = decodeMessage(structuredClone(message)) as BridgeRequest;
          underlying.post(
            request.op === "observeTime"
              ? encodeMessage({ ...request, basis: (request.basis ?? 0) + 1_000 })
              : message,
          );
        },
      }),
  };
  const fresh = replies();
  const { keptSessions, debugRooms } = stores();
  const p = await page(context, { keptSessions, debugRooms }, timed.debug, true, timed.release, {
    wire: stale,
    next: [{ wire: fresh }],
  });
  await p.player.activate();
  await until(() => p.player.session.value?.state.status === "waiting", "the wait", "host");
  const lost = p.player.session.value!;
  clock.advance(100);
  surface.show();
  const observations = (gate: Gate) => gate.ops().filter((op) => op === "observeTime").length;
  await until(() => observations(refusing) === 2, "an observation and its retry, refused", "host");
  await pause(15);
  surface.show();
  await pause(15);
  assert.equal(observations(refusing), 2, "the basis parked");
  p.lose();
  await until(() => p.player.recovery.value?.offer === "start", "the recovery offered", "host");
  await p.player.activate();
  const recovered = p.player.session.value!;
  assert.notEqual(recovered.connection, lost.connection);
  assert.deepEqual([recovered.id, recovered.revision], [lost.id, lost.revision]);
  clock.advance(1_000);
  surface.show();
  await until(() => says(p.player).includes("b"), "the recovered session observed", "host");
  assert.ok(observations(fresh) > 0);
});

/** An imported session's transfer whose save stands at the `await` hold of `HELD`'s `wait 2 s` (#4407). */
const HELD = formsOf(['say "a", instant', "wait 2 s", 'say "b", instant', "exit"].join("\n"));
async function heldTransfer(): Promise<SessionTransfer> {
  const donor = await inProcessBridge(undefined, async (_id, form) =>
    form === "debug" ? HELD.debug : HELD.release,
  );
  try {
    const prepared = await donor.client.request("prepare", {
      source: { kind: "package", id: "donor" },
    });
    assert.ok(prepared.result.kind === "prepared");
    const session = await donor.start(
      prepared.result.plan,
      { wallClockMs: 0 },
      false,
      undefined,
      undefined,
      { step: true },
    );
    await donor.request(session, "observeTime", { atMs: 60_000, media: [] });
    for (let turn = 0; turn < 10; turn += 1) {
      await donor.request(session, "debugStepToEvent", null);
      if (donor.latest(session)?.facts.steps?.stop?.kind === "event") break;
    }
    const shown = donor.latest(session)!;
    assert.equal(shown.facts.steps?.stop?.kind, "event");
    const capture = await donor.read(shown, "captureCheckpoint");
    return {
      scope: SCOPE,
      release: null,
      name: null,
      session: {
        checkpointJson: capture.checkpointJson,
        events: shown.events.slice(0, capture.eventsThrough),
      },
      entries: [],
      media: [],
    };
  } finally {
    donor.client.terminate();
  }
}

test("a session imported at an event hold shows as today: no stop line or count, the clock observes, and Debug off leaves it held", async (context) => {
  browser(context);
  const transfer = await heldTransfer();
  const wire = replies();
  // An import goes to the normal room, with the Debug features off; they are turned on once it shows.
  const p = await page(context, stores(), HELD.debug, false, HELD.release, {
    wire,
    room: "normal",
  });
  const review = await p.player.reviewSessionImport(await readForImport(p.player, transfer));
  await p.player.importSession(review);
  assert.equal(p.player.activation.value, "continue");
  await p.player.activate();
  await until(() => p.player.session.value !== null, "the imported session", "host");
  p.debug.active.value = true;
  await until(() => p.view() !== null, "the Steps section", "host");
  assert.equal(p.player.rooms.current.value, "normal");
  const held = p.player.session.value!.facts.steps?.stop;
  assert.equal(held?.kind, "event");
  // Steps says what it says today away from a stop, and no stop is counted.
  assert.deepEqual([line(p.view()), place(p.view())], ["Stepping off", null]);
  assert.equal(p.player.statementSteps.arrivals.value, 0);
  // The clock is not held: an observation reaches the host.
  const from = wire.posts.length;
  await p.player.observe();
  assert.ok(wire.ops().slice(from).includes("observeTime"));
  // Debug off sets the mode and releases nothing, so the session stays held.
  p.debug.active.value = false;
  await until(() => p.player.session.value?.state.debugMode === false, "Debug off", "host");
  await pause(40);
  assert.ok(!wire.ops().slice(from).includes("debugRun"));
  assert.deepEqual(p.player.session.value?.facts.steps?.stop, held);
});
