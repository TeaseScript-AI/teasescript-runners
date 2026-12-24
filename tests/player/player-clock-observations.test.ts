/*
 * The scene clock over the bridge: how one of its observations lives and ends: overlapping and queued
 * observations, refusals and their retries, retirement, replacement and disposal, and the deadlines and barriers of the
 * clock's own and explicit observations. What session work waits for the clock is `player-clock-work.test.ts`.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import baseTest, { type TestContext } from "node:test";
import vm from "node:vm";
import ts from "typescript";
import { computed, effectScope, ref, shallowRef, watch, type ShallowRef } from "vue";

import { formatTimer, timerProgressRatio } from "../../player/presentation/presentation.js";
import type { PlayerTimerPresentation } from "../../player/presentation/model.js";
import type { SessionRequestOptions } from "../../player/runtime/player-bridge.js";
import type { PlayerSession } from "../../player/runtime/runtime-view.js";
import { loadPlayerModule } from "../helpers/player-modules.js";
import type { ClockTicket } from "../../player/runtime/clock-ticket.js";
import { clockTicket } from "../helpers/clock-ticket.js";
import { untypedBridge, untypedClient } from "../helpers/bridge/untyped.js";
import {
  observeOnHost,
  refusal,
  settle,
  mount,
  asShown,
  mountClock,
} from "../helpers/player/clock-host.js";
import { reportsInto } from "../helpers/player/rewind-host.js";
import { skipping } from "../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// The clock observes inside a section of the shown session, so its basis is read at its own turn.
function atMsOf(post: { readonly args: unknown }): number {
  // EVIDENCE: fixture: an `observeTime` post's arguments, as the clock sends them.
  const args = post.args as { readonly atMs: number };
  return args.atMs;
}

test("two overlapping observations both succeed, and the later's time is what the session observed", async (context) => {
  const player = await mount(context);
  const from = player.posts.length;
  const [first, second] = await Promise.all([player.host.observe(), player.host.observe()]);
  assert.notEqual(first, null);
  assert.notEqual(second, null);
  const observations = player.posts.slice(from).filter((post) => post.op === "observeTime");
  assert.equal(observations.length, 2, "both are posted, neither refused");
  assert.equal(
    player.host.session.value?.state.observedSessionTimeMs,
    Math.max(...observations.map(atMsOf)),
  );
});

test("an observation behind an earlier section that published succeeds, at its own time", async (context) => {
  const player = await mount(context);
  const bridge = await player.host.bridge;
  const shown = player.host.session.value!;
  let open!: () => void;
  const opened = new Promise<void>((resolve) => (open = resolve));
  // EVIDENCE: fixture: the shown session is a publication of this bridge.
  const earlier = bridge.section(asShown(shown), clockTicket(), async (section) => {
    await opened;
    // A publication that moves the revision, not the time.
    await section.send("setDebugMode", { on: true });
  });
  const observing = player.host.observe();
  open();
  await earlier;
  const observed = await observing;
  assert.notEqual(observed, null, "not refused for the basis the earlier section moved");
  const last = player.posts.filter((post) => post.op === "observeTime").at(-1)!;
  assert.equal(player.host.session.value?.state.observedSessionTimeMs, atMsOf(last));
});

test("an observation refused twice returns null without publishing and retains its future deadline", async (context) => {
  const player = await mount(context);
  const shown = player.host.session.value;
  player.gate.refuse("observeTime", 2, "basis");
  const armed = player.timeouts.armed;
  const from = player.attempts.length;
  assert.equal(await player.host.observe(), null);
  await settle();
  assert.equal(
    player.attempts.slice(from).filter((op) => op === "observeTime").length,
    2,
    "one retry",
  );
  assert.equal(player.host.session.value, shown, "nothing published");
  assert.equal(player.timeouts.armed, armed + 1, "release retains the future deadline");
});

test("a refusal of another kind is not retried", async (context) => {
  const player = await mount(context);
  player.gate.refuse("observeTime", 1, "session");
  const from = player.attempts.length;
  await assert.rejects(player.host.observe());
  assert.equal(player.attempts.slice(from).filter((op) => op === "observeTime").length, 1);
});

// An observation's completion publishes and schedules nothing once it is retired.
test("a rejection after disposal arms no timer", async (context) => {
  const player = await mount(context);
  player.gate.hold("observeTime");
  // A page-hide opportunity: fire and forget, its failure handled by the clock.
  window.dispatchEvent(new Event("pagehide"));
  await settle();
  player.scope.stop();
  const armed = player.timeouts.armed;
  // An error the clock handles by going on from the latest session: disposed, it schedules nothing.
  player.gate.release(new Error("The reply failed."));
  await settle();
  assert.equal(player.timeouts.armed, armed);
});

test("a newer publication of the session during an observation is what the observation returns", async (context) => {
  const player = await mount(context);
  const bridge = await player.host.bridge;
  player.gate.hold("observeTime");
  const observing = player.host.observe();
  await settle();
  // Meanwhile the host publishes the session again, past the session's queue (the facade), after the observation ran.
  const shown = player.host.session.value!;
  observeOnHost(shown, shown.state.observedSessionTimeMs + 50_000, []);
  player.gate.release();
  const observed = await observing;
  await settle();
  assert.equal(observed, player.host.session.value, "the newest shown");
  // EVIDENCE: fixture: as above.
  assert.equal(observed?.revision, bridge.latest(asShown(shown))?.revision);
});

test("an unmount or a replacement with an observation in flight publishes nothing", async (context) => {
  for (const interference of ["unmount", "replacement"] as const) {
    await context.test(interference, async (inner) => {
      const player = await mount(inner);
      player.gate.hold("observeTime");
      const observing = player.host.observe();
      await settle();
      if (interference === "unmount") player.scope.stop();
      else {
        await player.start();
      }
      const shown = player.host.session.value;
      player.gate.release();
      assert.equal(await observing, null);
      await settle();
      assert.equal(player.host.session.value, shown);
    });
  }
});

// The barrier: a retired observation still sends at its turn, so the work queued behind it follows an observation.
test("a later observation does not take the hidden page's observation from the keep queued behind it", async (context) => {
  const player = await mount(context);
  const bridge = await player.host.bridge;
  const shown = player.host.session.value!;
  let open!: () => void;
  const opened = new Promise<void>((resolve) => (open = resolve));
  // EVIDENCE: fixture: the shown session is a publication of this bridge.
  const earlier = bridge.section(asShown(shown), clockTicket(), () => opened);
  const from = player.posts.length;
  player.hide();
  // The keep's capture is queued behind the hidden page's observation; then another observation retires that one.
  await settle();
  const later = player.host.observe();
  open();
  await earlier;
  await later;
  await settle(40);
  const ops = player.posts
    .slice(from)
    .map((post) => post.op)
    .filter((op) => op === "observeTime" || op === "captureKeep");
  assert.deepEqual(ops, ["observeTime", "captureKeep", "observeTime"]);
  const kept = player.posts.slice(from).find((post) => post.op === "captureKeep")!;
  assert.ok(
    (kept.atMs ?? 0) > shown.state.observedSessionTimeMs,
    "the keep captures the visible time",
  );
});

test("a retired observation's reply publishes nothing, while the next one's waits", async (context) => {
  const player = await mount(context);
  player.gate.hold("observeTime", 2);
  const first = player.host.observe();
  await settle();
  const second = player.host.observe();
  await settle();
  const shown = player.host.session.value!;
  player.gate.releaseFirst();
  await first;
  await settle();
  assert.equal(player.host.session.value, shown, "the retired one publishes nothing");
  // A healthy reply still reaches the store: stored, not shown, and its successor owns what shows next (P's provenance).
  const bridge = await player.host.bridge;
  assert.ok(
    bridge.latest(asShown(shown))!.revision > shown.revision,
    "the retired one's reply is stored",
  );
  player.gate.release();
  assert.notEqual(await second, null);
  assert.notEqual(player.host.session.value, shown, "the live one publishes");
});

test("an old observation's rejection after a replacement arms no timer", async (context) => {
  const player = await mount(context);
  player.gate.hold("observeTime");
  window.dispatchEvent(new Event("pagehide"));
  await settle();
  await player.start();
  await settle();
  const armed = player.timeouts.armed;
  player.gate.release(new Error("The reply failed."));
  await settle();
  assert.equal(player.timeouts.armed, armed);
});

test("every completion effect of an observation goes through its one lifetime decision", () => {
  const path = new URL("../../../player/vue/src/session/useRuntimeSceneClock.ts", import.meta.url);
  const text = readFileSync(path, "utf8");
  const file = ts.createSourceFile("clock.ts", text, ts.ScriptTarget.Latest, true);
  let observing: ts.FunctionDeclaration | undefined;
  const generations: string[] = [];
  file.forEachChild(function visit(node): void {
    if (ts.isFunctionDeclaration(node) && node.name?.text === "observing") observing = node;
    if (ts.isPropertyAccessExpression(node) && node.getText(file) === "observation.generation") {
      let at: ts.Node | undefined = node;
      while (at !== undefined && !(ts.isFunctionDeclaration(at) && at.name !== undefined))
        at = at.parent;
      generations.push(
        at !== undefined && ts.isFunctionDeclaration(at) ? (at.name?.text ?? "") : "(none)",
      );
    }
    node.forEachChild(visit);
  });
  assert.ok(observing?.body, "the clock has its observation");
  assert.deepEqual(generations, ["whileLive"], "only the decision reads an observation's lifetime");
  // An admit-list: every call `observing` makes outside `whileLive`'s effect argument is one named here as having no
  // completion effect; any other call, a new helper included, fails until it is classified.
  const effectFree = new Set([
    "cancel",
    "owned",
    "sceneTimeMs",
    "mediaReports",
    "bridgeOf",
    "bridgeOf(shown).section",
    // The section's ticket: a type, with no state behind it.
    "mintClockTicket",
    // The time, media and sleep read at the observation's turn, and sent; a sleep the engine recorded counts as
    // followed also for a retired observation.
    "sendObservation",
    "refusalCode",
    "endsQuietly",
    "engineError",
    "whileLive",
  ]);
  // The one effect outside the decision: an engine error stops the run that asked, whose activation decides whether it
  // still lives (#2263); a later observation retires the observation, not the run.
  const runOwned = new Set(["report"]);
  const decided: string[] = [];
  const undecided: string[] = [];
  observing.body.forEachChild(function visit(node): void {
    if (ts.isCallExpression(node)) {
      const callee = node.expression.getText(file);
      let inside = false;
      for (
        let at: ts.Node | undefined = node.parent;
        at !== undefined && at !== observing;
        at = at.parent
      )
        if (
          (ts.isArrowFunction(at) || ts.isFunctionExpression(at)) &&
          ts.isCallExpression(at.parent) &&
          at.parent.expression.getText(file) === "whileLive" &&
          at.parent.arguments[1] === at
        )
          inside = true;
      // The admitted observation's release re-derives the wake, owned by its token (`requested === admitted`), not by its
      // lifetime: publication and recovery stay under `whileLive`.
      let release = false;
      for (
        let at: ts.Node | undefined = node;
        at !== undefined && at !== observing;
        at = at.parent
      ) {
        if (ts.isTryStatement(at) && at.finallyBlock?.getText(file).includes(node.getText(file))) {
          release = true;
          assert.match(at.finallyBlock.getText(file), /if \(requested === admitted\)/);
        }
      }
      if (release)
        assert.ok(["scheduleWakeUp", "basisOf"].includes(callee), `${callee} in the release`);
      else (inside ? decided : undecided).push(callee);
    }
    node.forEachChild(visit);
  });
  assert.deepEqual(
    undecided.filter((callee) => !effectFree.has(callee) && !runOwned.has(callee)),
    [],
    "a call outside the decision that is not classified as effect-free or owned by the asking run",
  );
  // The effects are decided; a helper inside the decision is decided with them.
  for (const effect of ["publishLater", "recover"])
    assert.ok(decided.includes(effect), `${effect} is decided`);
});

test("a deadline that passes while an explicit observation waits is observed after that observation's reply fails", async (context) => {
  const player = await mount(context, 'wait 10 ms\nshowButton "Done"\nexit');
  player.gate.hold("observeTime");
  const observed = player.host.observe().catch(() => null);
  await settle();
  const from = player.posts.length;
  // An actual outstanding runtime deadline fires while the observation's reply waits.
  player.elapse(20);
  context.mock.timers.tick(20);
  await settle();
  player.gate.release(new Error("The reply failed."));
  await observed;
  await settle(60);
  player.elapse(1000);
  context.mock.timers.tick(1000);
  await settle(60);
  assert.ok(
    player.posts.slice(from).some((p) => p.op === "observeTime" || p.op === "beginCatchUp"),
    "the consumed opportunity is recovered after failure",
  );
});

test("a failed observation that no caller awaits leaves its passed deadline observed", async (context) => {
  const player = await mount(context);
  player.gate.hold("observeTime");
  window.dispatchEvent(new Event("pagehide"));
  await settle();
  context.mock.timers.tick(20);
  await settle();
  const armed = player.timeouts.armed;
  player.gate.release(new Error("The reply failed."));
  await settle();
  assert.ok(player.timeouts.armed > armed, "live recovery arms a wake-up");
});

test("an older observation's completion does not release the admission of a newer one that waits", async (context) => {
  const player = await mount(context);
  const bridge = await player.host.bridge;
  const raw = untypedBridge(bridge);
  const request = raw.request.bind(raw);
  let begins = 0;
  context.mock.method(
    raw,
    "request",
    (session: PlayerSession, op: string, args: unknown, options?: SessionRequestOptions) => {
      if (op === "beginCatchUp") begins++;
      return request(session, op, args, options);
    },
  );
  player.gate.hold("observeTime", 2);
  const first = player.host.observe();
  await settle();
  const second = player.host.observe();
  const from = player.posts.length;
  player.gate.releaseFirst();
  await first;
  await settle();
  player.late(1000);
  await settle();
  assert.equal(begins, 0, "successor still blocks opportunity admission before its queue turn");
  player.gate.release();
  await second;
  player.late(1000);
  await settle(60);
  assert.ok(
    player.posts.slice(from).some((p) => p.op === "beginCatchUp"),
    "settled token releases opportunity",
  );
});

test("an observation whose section is refused before its body releases its admission", async (context) => {
  const player = await mount(context);
  const bridge = await player.host.bridge;
  const original = bridge.section.bind(bridge);
  let reject = true;
  context.mock.method(bridge, "section", (...args: Parameters<typeof original>) => {
    if (reject) {
      reject = false;
      throw new Error("pre-body ownership rejection");
    }
    return original(...args);
  });
  window.dispatchEvent(new Event("pagehide"));
  await settle();
  const from = player.posts.length;
  player.late(1000);
  await settle(60);
  assert.ok(
    player.posts.slice(from).some((p) => p.op === "beginCatchUp"),
    "rejected token does not block later work",
  );
});

test("a deadline passed during a retired observation is observed after its successor fails", async (context) => {
  const player = await mount(context, 'wait 10 ms\nshowButton "Done"\nexit');
  player.gate.hold("observeTime", 2);
  window.dispatchEvent(new Event("pagehide"));
  await settle();
  const successor = player.host.observe().catch(() => null);
  player.gate.releaseFirst();
  await settle();
  player.elapse(20);
  context.mock.timers.tick(20);
  await settle();
  player.gate.release(new Error("successor failed"));
  await successor;
  await settle();
  player.elapse(1000);
  context.mock.timers.tick(1000);
  await settle(60);
  assert.equal(
    player.host.session.value?.state.foregroundAction?.kind,
    "interaction",
    "deadline progresses after retired observation and failed successor",
  );
});

test("an explicit observation's publication schedules the deadline that passed during it, without media", async (context) => {
  const player = await mount(context, 'wait 10 ms\nshowButton "Done"\nexit');
  player.gate.hold("observeTime");
  const observed = player.host.observe();
  await settle();
  player.elapse(20);
  context.mock.timers.tick(20);
  await settle();
  player.gate.release();
  await observed;
  await settle();
  context.mock.timers.tick(1);
  await settle(60);
  assert.equal(player.host.session.value?.state.foregroundAction?.kind, "interaction");
});

test("an observation reads time and media progress at its turn, and again for its basis retry", async (context) => {
  const player = await mount(context);
  const bridge = await player.host.bridge;
  const shown = player.host.session.value!;
  await bridge.request(asShown(shown), "reportMediaLoad", {
    mediaId: 1,
    report: { kind: "loaded", durationMs: 1000 },
  });
  const module = await loadPlayerModule("player/vue/src/session/useRuntimeSceneClock.ts");
  // EVIDENCE: validation: Vite loaded the real source module; this is the composable's own signature, its first two inputs.
  const useClock = module.useRuntimeSceneClock as (
    session: ShallowRef<unknown>,
    reports: () => readonly unknown[],
  ) => { observe(): Promise<PlayerSession | null> };
  let progress = 100;
  const scope = effectScope();
  context.after(() => scope.stop());
  const clock = scope.run(() =>
    useClock(shallowRef(bridge.latest(asShown(shown))), () => [
      { mediaId: 1, segment: 1, progressMs: progress },
    ]),
  )!;
  const section = untypedClient(bridge.client).section.bind(bridge.client);
  const argumentsSent: { atMs: number; media: { progressMs: number }[] }[] = [];
  context.mock.method(
    untypedClient(bridge.client),
    "section",
    (session: string, ticket: ClockTicket, body: Parameters<typeof section>[2]) =>
      section(session, ticket, (send) =>
        body((op, args, basis, onReply) => {
          if (op === "observeTime") {
            // EVIDENCE: fixture: `observeTime`'s arguments, as the clock sends them.
            argumentsSent.push(args as { atMs: number; media: { progressMs: number }[] });
            if (argumentsSent.length === 1) {
              progress = 400;
              player.elapse(100);
              return Promise.reject(refusal("basis"));
            }
          }
          return send(op, args, basis, onReply);
        }),
      ),
  );
  let open!: () => void;
  const wait = new Promise<void>((resolve) => (open = resolve));
  const earlier = bridge.section(asShown(shown), clockTicket(), () => wait);
  const observed = clock.observe();
  progress = 200;
  player.elapse(200);
  open();
  await earlier;
  assert.notEqual(await observed, null);
  assert.equal(argumentsSent.length, 2);
  assert.deepEqual(
    argumentsSent.map((a) => a.media[0]!.progressMs),
    [200, 400],
  );
  assert.ok(
    argumentsSent[1]!.atMs >= argumentsSent[0]!.atMs + 100,
    "retry resamples monotonic time",
  );
});

test("an observation of a replaced session schedules nothing for the session that replaced it", async (context) => {
  const player = await mountClock(context, false);
  let open!: () => void;
  const waiting = new Promise<void>((resolve) => (open = resolve));
  const earlier = player.bridge.section(asShown(player.initial), clockTicket(), () => waiting);
  const observed = player.clock.observe();
  player.clock.catchUp();
  const next = await player.bridge.start(player.shown.value!.planToken, {}, false);
  player.shown.value = next;
  await settle();
  const armed = player.timeouts.armed;
  open();
  await earlier;
  await observed;
  await settle();
  assert.equal(
    player.timeouts.armed,
    armed,
    "an old observation cannot schedule for the replacement",
  );
  await player.advance(20);
  assert.equal(player.shown.value?.state.foregroundAction?.kind, "interaction");
});

test("an older observation's release does not schedule again for a newer one", async (context) => {
  const player = await mountClock(context, false);
  player.gate.hold("observeTime", 2);
  const old = player.clock.observe();
  await settle();
  const latest = player.clock.observe().catch(() => null);
  await player.advance(20);
  const armed = player.timeouts.armed;
  player.gate.releaseFirst();
  await old;
  await settle();
  assert.equal(player.timeouts.armed, armed, "old release cannot serve the successor's wish");
  player.gate.release(new Error("failed successor"));
  await latest;
  await settle();
  assert.equal(player.timeouts.armed, armed + 1, "installed release arms once");
  await player.advance(2);
  assert.equal(player.shown.value?.state.foregroundAction?.kind, "interaction");
});

test("a joined barrier with no deadline left asks for no further observations", async (context) => {
  const player = await mount(context, 'showButton "Done"\nexit');
  const bridge = await player.host.bridge;
  let open!: () => void;
  const waiting = new Promise<void>((resolve) => (open = resolve));
  const earlier = bridge.section(asShown(player.host.session.value!), clockTicket(), () => waiting);
  const before = player.attempts.filter((op) => op === "observeTime").length;
  window.dispatchEvent(new Event("pagehide"));
  window.dispatchEvent(new Event("pagehide"));
  open();
  await earlier;
  await settle();
  const observed = player.attempts.filter((op) => op === "observeTime").length;
  assert.equal(observed, before + 1, "the two barriers send one observation");
  const armed = player.timeouts.armed;
  context.mock.timers.tick(1000);
  await settle();
  assert.equal(player.attempts.filter((op) => op === "observeTime").length, observed);
  assert.equal(player.timeouts.armed, armed, "and arms nothing");
});

for (const delayMs of [undefined, 0])
  test(`two barriers in one task behind a holder that spans scene time share one observation: ${delayMs === undefined ? "microtask" : "0 ms"} replies`, async (context) => {
    const player = await mount(context, 'wait 100 ms\nshowButton "Done"\nexit', delayMs);
    const bridge = await player.host.bridge;
    let open!: () => void;
    const waiting = new Promise<void>((resolve) => (open = resolve));
    const earlier = bridge.section(
      asShown(player.host.session.value!),
      clockTicket(),
      () => waiting,
    );
    const before = player.posts.filter((post) => post.op === "observeTime").length;
    window.dispatchEvent(new Event("pagehide"));
    window.dispatchEvent(new Event("pagehide"));
    player.elapse(200);
    // No transport delay: the trusted queue holder, rather than a late reply, spans scene time.
    open();
    await earlier;
    for (let n = 0; n < 10; n++) {
      if (delayMs === 0) context.mock.timers.tick(1);
      await settle();
    }
    assert.equal(
      player.posts.filter((post) => post.op === "observeTime").length - before,
      1,
      "the second barrier joins the first, still waiting for its turn",
    );
    assert.equal(
      player.host.session.value?.state.foregroundAction?.kind,
      "interaction",
      "that one observation, read at its turn, covers the wait",
    );
  });

/** The times of the clock's observations the host received since `from`. */
const observedAt = (player: { posts: readonly { op: string; args: unknown }[] }, from: number) =>
  player.posts
    .slice(from)
    .filter((post) => post.op === "observeTime")
    .map((post) => {
      // EVIDENCE: fixture: the host's `observeTime` op admits only `{ atMs, media }` (engine-bridge ops/session.ts).
      const args = post.args as { atMs: number };
      return args.atMs;
    });

const CUE = 'playAudio async "cue.mp3" {\n  at 500 ms {\n    say "Cue", instant\n  }\n}';

for (const [name, medium, expected] of [
  ["a cue when it comes due", CUE, [500]],
  [
    "a repeat with nothing due not at all, its passes ending meanwhile",
    'playAudio(file: "cue.mp3", async: true, repeat: true, endAt: 200 ms)',
    [],
  ],
] as const)
  test(`with no sampling, the clock observes ${name}, before and after an observation of its own (#6744)`, async (context) => {
    const player = await mountClock(context, true, "wait 5 s\nexit", { medium });
    player.stopSampling();
    const from = player.posts.length;
    await player.advance(450);
    assert.deepEqual(observedAt(player, from), [], "nothing is due before the cue");
    await player.advance(100);
    assert.deepEqual(observedAt(player, from), expected);
    // Reported progress now covers what played: a silent pass it covers is no event either.
    await player.clock.observe();
    await player.advance(300);
    assert.deepEqual(observedAt(player, from), [...expected, 550]);
  });

test("a medium that has yet to leave a cue at its start is observed every 100 ms, not at every turn (#6744)", async (context) => {
  const player = await mountClock(context, true, "wait 5 s\nexit", {
    medium: 'playAudio async "cue.mp3" {\n  at 0 ms {\n    say "Start", instant\n  }\n}',
    played: () => 0,
  });
  player.stopSampling();
  const from = player.posts.length;
  await player.advance(350);
  assert.deepEqual(observedAt(player, from), [100, 200, 300]);
});

test("a failure before the clock's own observation reaches the host does not park its deadline", async (context) => {
  const player = await mountClock(context, true);
  const clone = globalThis.structuredClone;
  let failed = 0;
  context.mock.method(
    globalThis,
    "structuredClone",
    (value: unknown, options?: StructuredSerializeOptions) => {
      const observeTime =
        typeof value === "object" &&
        value !== null &&
        "kind" in value &&
        value.kind === "request" &&
        "op" in value &&
        value.op === "observeTime";
      if (observeTime && failed === 0) {
        failed += 1;
        throw new Error("The request could not cross.");
      }
      return clone(value, options);
    },
  );
  await player.advance(400);
  assert.equal(failed, 1);
  assert.equal(player.shown.value?.state.foregroundAction?.kind, "interaction");
});

test("with no deadline left, a release schedules nothing", async (context) => {
  const player = await mountClock(context, false);
  player.gate.hold("observeTime");
  const observed = player.clock.observe();
  await settle();
  await player.advance(20);
  player.gate.release();
  await observed;
  await settle();
  await player.advance(2);
  assert.equal(player.shown.value?.state.foregroundAction?.kind, "interaction");
  const armed = player.timeouts.armed;
  await player.clock.observe();
  await settle();
  assert.equal(
    player.timeouts.armed,
    armed,
    "a consumed wish is not retained for another admission",
  );
});

for (const refusals of [2, 4])
  test(`a passed deadline after ${refusals} basis refusals on the real host: observed, or parked until a publication`, async (context) => {
    const player = await mountClock(context, false);
    let open!: () => void;
    const waiting = new Promise<void>((resolve) => (open = resolve));
    const earlier = player.bridge.section(asShown(player.initial), clockTicket(), () => waiting);
    const client = untypedClient(player.bridge.client);
    const section = client.section.bind(client);
    let left = refusals;
    let rejected = 0;
    context.mock.method(
      client,
      "section",
      (id: string, ticket: ClockTicket, body: Parameters<typeof section>[2]) =>
        section(id, ticket, (send) =>
          body(async (op, args, basis, onReply) => {
            const refuse = op === "observeTime" && left > 0;
            if (refuse) left--;
            try {
              return await send(op, args, refuse ? (basis ?? 0) + 1000 : basis, onReply);
            } catch (error) {
              if (refuse) rejected++;
              throw error;
            }
          }),
        ),
    );
    const observed = player.clock.observe();
    await player.advance(20); // the real deadline is consumed while this token waits
    open();
    await earlier;
    await observed;
    await settle();
    await player.advance(1000);
    assert.equal(rejected, refusals, "every refusal traversed the real host");
    const reached = player.shown.value?.state.foregroundAction?.kind;
    if (refusals === 2) {
      assert.equal(
        reached,
        "interaction",
        "the clock's own observation after the refused one reaches the deadline",
      );
      return;
    }
    // The clock's own observation was refused twice on a basis no publication changed: it waits for one (#2263).
    assert.notEqual(reached, "interaction", "parked on the unchanged basis");
    const sent = player.posts.filter((post) => post.op === "observeTime").length;
    player.clock.catchUp();
    await player.advance(100);
    assert.equal(
      player.posts.filter((post) => post.op === "observeTime").length,
      sent,
      "nothing more is sent",
    );
    await player.clock.observe();
    await player.advance(100);
    assert.equal(
      player.shown.value?.state.foregroundAction?.kind,
      "interaction",
      "a publication lifts it",
    );
  });

test("a basis refused on every attempt bounds the clock's own observations", async (context) => {
  const player = await mountClock(context, false);
  const client = untypedClient(player.bridge.client);
  const section = client.section.bind(client);
  let rejected = 0;
  context.mock.method(
    client,
    "section",
    (id: string, ticket: ClockTicket, body: Parameters<typeof section>[2]) =>
      section(id, ticket, (send) =>
        body(async (op, args, basis, onReply) => {
          try {
            return await send(
              op,
              args,
              op === "observeTime" ? (basis ?? 0) + 1000 : basis,
              onReply,
            );
          } catch (error) {
            rejected++;
            throw error;
          }
        }),
      ),
  );
  await player.advance(30);
  const at30 = rejected;
  await player.advance(100);
  assert.equal(rejected, at30, "with no new publication, the automatic refusal chain terminates");
});

test("a session the host halted gets no more of the clock's own observations", async (context) => {
  const player = await mountClock(context, false);
  await player.bridge.halt(asShown(player.initial));
  assert.equal(await player.clock.observe(), null);
  const attempts = player.attempts.length,
    armed = player.timeouts.armed;
  await player.advance(100);
  player.clock.catchUp();
  await settle();
  assert.equal(player.attempts.length, attempts);
  assert.equal(player.timeouts.armed, armed);
});

test("an explicit observation's publication lifts the wait on an unchanged basis", async (context) => {
  const player = await mountClock(
    context,
    false,
    'wait 10 ms\nwait 100 ms\nshowButton "Done"\nexit',
  );
  let open!: () => void;
  const earlier = player.bridge.section(
    asShown(player.initial),
    clockTicket(),
    () => new Promise<void>((resolve) => (open = resolve)),
  );
  const client = untypedClient(player.bridge.client);
  const section = client.section.bind(client);
  let left = 4,
    rejected = 0;
  context.mock.method(
    client,
    "section",
    (id: string, ticket: ClockTicket, body: Parameters<typeof section>[2]) =>
      section(id, ticket, (send) =>
        body(async (op, args, basis, onReply) => {
          const refusing = op === "observeTime" && left > 0;
          if (refusing) left--;
          try {
            return await send(op, args, refusing ? (basis ?? 0) + 1000 : basis, onReply);
          } catch (error) {
            if (refusing) rejected++;
            throw error;
          }
        }),
      ),
  );
  const observed = player.clock.observe();
  await player.advance(20);
  open();
  await earlier;
  await observed;
  await settle();
  await player.advance(20);
  assert.equal(rejected, 4);
  assert.equal(
    player.shown.value?.state.observedSessionTimeMs,
    0,
    "the automatic chain parked without progress",
  );
  await player.clock.observe();
  assert.ok(
    player.shown.value!.state.observedSessionTimeMs >= 40,
    "an external explicit observation establishes a fresh basis",
  );
  await player.advance(100);
  assert.equal(
    player.shown.value?.state.foregroundAction?.kind,
    "interaction",
    "the later deadline resumes automatically on the new basis",
  );
});

test("after an injected failed delivery parks automatic work, one opportunity reaches the deadline once a publication is stored only", async (context) => {
  const player = await mountClock(context, false);
  player.stopSampling();
  const clone = globalThis.structuredClone;
  let failedReply = 0;
  context.mock.method(
    globalThis,
    "structuredClone",
    (value: unknown, options?: StructuredSerializeOptions) => {
      const observedReply =
        typeof value === "object" &&
        value !== null &&
        "kind" in value &&
        value.kind === "reply" &&
        "ok" in value &&
        value.ok === true &&
        "result" in value &&
        typeof value.result === "object" &&
        value.result !== null &&
        "kind" in value.result &&
        value.result.kind === "observed";
      if (observedReply && failedReply === 0) {
        failedReply += 1;
        throw new Error("The success reply could not cross.");
      }
      return clone(value, options);
    },
  );
  await assert.rejects(
    player.bridge.request(asShown(player.initial), "observeTime", { atMs: 0, media: [] }),
    /could not cross/,
  );
  await player.advance(100);
  const parked = player.attempts.length;
  await player.advance(50);
  assert.equal(player.attempts.length, parked, "parked: both sends were refused on their basis");
  // A publication applied to the store only: the shown reference stays.
  const shown = player.shown.value!;
  assert.equal(observeOnHost(shown, 0, []).outcome.kind, "observed");
  assert.ok(player.bridge.latest(shown)!.revision > shown.revision);
  assert.equal(player.shown.value, shown);
  player.clock.catchUp();
  await player.advance(100);
  assert.equal(player.shown.value?.state.foregroundAction?.kind, "interaction");
});

// #2263: when the success reply of the clock's own observation cannot be posted, the host has observed and the page
// never sees it: every later observation is refused on its basis and the deadline parks. The failure stops the session
// with a Playroom error instead, as an answer's does.

/** Fails the in-process host's first success reply to `op`: it posts each reply through `structuredClone`. */
function failSuccessPost(context: TestContext, op: string): () => boolean {
  const clone = globalThis.structuredClone;
  const opOf = new Map<unknown, unknown>();
  let failed = false;
  context.mock.method(
    globalThis,
    "structuredClone",
    (value: unknown, options?: StructuredSerializeOptions) => {
      if (typeof value === "object" && value !== null && "kind" in value && "id" in value) {
        if (value.kind === "request" && "op" in value) opOf.set(value.id, value.op);
        const success = value.kind === "reply" && "ok" in value && value.ok === true;
        if (!failed && success && opOf.get(value.id) === op) {
          failed = true;
          throw new Error("The reply could not be posted.");
        }
      }
      return clone(value, options);
    },
  );
  return () => failed;
}

test("the clock's own observation whose reply could not be posted stops the session with a Playroom error", async (context) => {
  const reported: unknown[] = [];
  reportsInto(context, reported);
  const player = await mount(context, 'wait 5 s\nshowButton "Done"\nexit');
  const failed = failSuccessPost(context, "observeTime");
  for (let step = 0; step < 60 && player.host.hostError.value === null; step += 1) {
    player.elapse(200);
    context.mock.timers.tick(200);
    await settle();
  }
  assert.equal(failed(), true, "the observation's reply failed");
  assert.equal(player.host.hostError.value, "Error", "the session stops with a Playroom error");
  assert.equal(reported.length, 1);
  assert.notEqual(player.host.session.value?.state.foregroundAction?.kind, "interaction");
});

// A later observation admitted while the failure is on its way retires the clock's own work, but not the run that
// asked: it still stops. A barrier's observation and a catch-up's adoption each.
for (const op of ["observeTime", "adoptCatchUp"] as const)
  test(`a lost ${op} reply stops the session also after a later observation began`, async (context) => {
    const reported: unknown[] = [];
    reportsInto(context, reported);
    const player = await mount(context, 'wait 5 s\nshowButton "Done"\nexit');
    const failed = failSuccessPost(context, op);
    // The failure is held until the later observation is admitted.
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let held = false;
    const hold = async <T>(reply: Promise<T>): Promise<T> => {
      try {
        return await reply;
      } catch (error) {
        held = true;
        await gate;
        throw error;
      }
    };
    const client = untypedClient((await player.host.bridge).client);
    if (op === "observeTime") {
      const section = client.section.bind(client);
      context.mock.method(
        client,
        "section",
        (id: string, ticket: ClockTicket, body: Parameters<typeof section>[2]) =>
          section(id, ticket, (send) =>
            body((sent, args, basis, onReply) =>
              sent === op
                ? hold(send(sent, args, basis, onReply))
                : send(sent, args, basis, onReply),
            ),
          ),
      );
      player.hide();
    } else {
      const request = client.request.bind(client);
      context.mock.method(
        client,
        "request",
        (sent: string, args: unknown, options?: Parameters<typeof request>[2]) =>
          sent === op ? hold(request(sent, args, options)) : request(sent, args, options),
      );
      player.late(10_000);
    }
    await settle(100);
    assert.equal(failed() && held, true, "the reply failed, and its failure waits");
    const later = player.host.observe();
    release();
    await later;
    await settle(100);
    assert.equal(player.host.hostError.value, "Error", "the run that asked stops");
    assert.equal(reported.length, 1);
  });

type FrameRef = { readonly value: number | null };
const unsampled = (): FrameRef => ({ value: null });
/** Advances `player` a millisecond at a time (`step`, `until`), keeping the frames each of `of` takes, in order. */
function frameLog(player: { advance(ms: number): Promise<void> }, of: Record<string, FrameRef>) {
  const taken = Object.fromEntries(Object.keys(of).map((name): [string, number[]] => [name, []]));
  const step = async () => {
    await player.advance(1);
    for (const [name, { value }] of Object.entries(of))
      if (value !== null && value !== taken[name]!.at(-1)) taken[name]!.push(value);
  };
  const until = async (done: () => boolean, what: string) => {
    for (let ms = 0; ms < 2000 && !done(); ms++) await step();
    if (!done()) assert.fail(`${what} within 2 s`);
  };
  return { taken, step, until };
}

// The harness's frames come at each multiple of 16 ms of its mocked clock.
test("the display estimate is sampled at animation frames, each holding demand's cadence at the first frame it is due and at most once per its own frames, and not while none holds (#7278)", async (context) => {
  const player = await mountClock(context, false);
  const clock = player.clock;
  const asked = context.mock.method(globalThis, "requestAnimationFrame");
  const shown = ref(true);
  const fast = ref(true);
  const of = { slow: unsampled(), fast: unsampled() };
  player.clockScope.run(() => {
    // At 980 ms, its second frame is due at 992, a frame before one of the faster's (every 48).
    of.slow = clock.refreshWhile(
      () => shown.value,
      () => 980,
    );
    of.fast = clock.refreshWhile(
      () => shown.value && fast.value,
      () => 40,
    );
  });
  const log = frameLog(player, of);
  await log.until(() => of.slow.value !== null, "a first frame");
  const start = of.slow.value!;
  await log.until(() => performance.now() >= start + 1000, "1 s in");
  assert.deepEqual(log.taken, {
    slow: [start, start + 992],
    fast: Array.from({ length: 21 }, (_, k) => start + 48 * k),
  });
  // The slower alone, its next frame a timeout away, then none.
  fast.value = false;
  await log.until(() => performance.now() >= start + 1100, "1.1 s in");
  shown.value = false;
  await settle();
  const estimate = clock.displayTimeMs.value;
  const frameCount = asked.mock.callCount();
  await player.advance(1100);
  assert.deepEqual(
    [clock.displayTimeMs.value, asked.mock.callCount()],
    [estimate, frameCount],
    "no demand holds: no sample, and no frame asked for",
  );
});

test("a demand that comes to a cadence another holds takes that one's next frame, and moves none of its frames, though its own last frame was earlier than that one's (#7278)", async (context) => {
  const player = await mountClock(context, false);
  const clock = player.clock;
  // Sampled once at 300 ms just after a frame of the one at 96 ms, then at 96 after that one's next frame.
  const cadence = ref(300);
  const joins = ref(false);
  const of = { held: unsampled(), joining: unsampled() };
  player.clockScope.run(() => {
    of.held = clock.refreshWhile(
      () => true,
      () => 96,
    );
    of.joining = clock.refreshWhile(
      () => joins.value,
      () => cadence.value,
    );
  });
  const log = frameLog(player, of);
  await log.until(() => of.held.value !== null, "a first frame");
  const start = of.held.value!;
  const at = async (ms: number) => log.until(() => performance.now() >= start + ms, `${ms} ms in`);
  await at(8);
  joins.value = true;
  await at(104);
  cadence.value = 96;
  await at(400);
  assert.deepEqual(log.taken, {
    held: [0, 96, 192, 288, 384].map((ms) => start + ms),
    joining: [16, 192, 288, 384].map((ms) => start + ms),
  });
});

test("a demand that comes to a cadence in an earlier callback of the frame that cadence is due at is sampled at that frame, with the cadence's own (#7278)", async (context) => {
  const player = await mountClock(context, false);
  const clock = player.clock;
  // Frames as a browser runs them: each frame's callbacks in the order asked for, each one's microtasks before the next.
  let asked: Array<{ id: number; callback: FrameRequestCallback }> = [];
  let running: typeof asked = [];
  let lastId = 0;
  const runFrame = async () => {
    const frameMs = performance.now();
    [running, asked] = [asked, []];
    for (let next = running.shift(); next !== undefined; next = running.shift()) {
      next.callback(frameMs);
      await Promise.resolve();
      await Promise.resolve();
    }
  };
  context.mock.method(globalThis, "requestAnimationFrame", (callback: FrameRequestCallback) => {
    if (asked.length === 0) setTimeout(() => void runFrame(), 16 - (performance.now() % 16));
    asked.push({ id: ++lastId, callback });
    return lastId;
  });
  context.mock.method(globalThis, "cancelAnimationFrame", (id: number) => {
    asked = asked.filter((frame) => frame.id !== id);
    running = running.filter((frame) => frame.id !== id);
  });
  // A callback asked for before the clock's, at every frame, that lets a second demand hold at `joinAt`.
  const joins = ref(false);
  let joinAt: number | null = null;
  const joiner = (frameMs: number) => {
    if (frameMs === joinAt) joins.value = true;
    requestAnimationFrame(joiner);
  };
  requestAnimationFrame(joiner);
  const of = { held: unsampled(), joined: unsampled() };
  player.clockScope.run(() => {
    of.held = clock.refreshWhile(
      () => true,
      () => 96,
    );
    of.joined = clock.refreshWhile(
      () => joins.value,
      () => 96,
    );
  });
  const log = frameLog(player, of);
  await log.until(() => of.held.value !== null, "a first frame");
  const start = of.held.value!;
  joinAt = start + 96;
  await log.until(() => performance.now() >= start + 300, "300 ms in");
  assert.deepEqual(log.taken, {
    held: [start, start + 96, start + 192, start + 288],
    joined: [start + 96, start + 192, start + 288],
  });
});

test("a demand that holds anew starts afresh: at a cadence no other holds, it is sampled at the next frame, whatever was sampled for it or for the demand it replaces (#7278)", async (context) => {
  const player = await mountClock(context, false);
  const clock = player.clock;
  const replaced = effectScope();
  const replacing = effectScope();
  const shown = ref(false);
  const cadence = ref(80);
  const of = { replaced: unsampled(), held: unsampled(), shown: unsampled() };
  replaced.run(() => {
    of.replaced = clock.refreshWhile(
      () => true,
      () => 174,
    );
  });
  const log = frameLog(player, of);
  await log.until(() => of.replaced.value !== null, "a first frame");
  const start = of.replaced.value!;
  const at = async (ms: number) => log.until(() => performance.now() >= start + ms, `${ms} ms in`);
  // The sole demand at 174 ms is replaced by another 4 ms after its frame, where its next one is a timeout away.
  await at(4);
  replaced.stop();
  replacing.run(() => {
    of.held = clock.refreshWhile(
      () => true,
      () => 174,
    );
    // Sampled at 80 ms, hidden, shown again at 174 beside `held`, then at 96 before a frame at 174 is due.
    of.shown = clock.refreshWhile(
      () => shown.value,
      () => cadence.value,
    );
  });
  await at(24);
  shown.value = true;
  await at(36);
  shown.value = false;
  await at(48);
  shown.value = true;
  cadence.value = 174;
  await at(56);
  cadence.value = 96;
  await at(240);
  assert.deepEqual(log.taken, {
    replaced: [start],
    held: [start + 16, start + 192],
    shown: [start + 32, start + 64, start + 160],
  });
});

/** `TimerDisplay.vue`'s own script without its imports, as JavaScript, with the names a test reads exposed. */
const timerDisplayScript = (() => {
  const source = readFileSync("player/vue/src/interaction/TimerDisplay.vue", "utf8");
  const script = source.split('<script setup lang="ts">')[1]!.split("</script>")[0]!;
  const ast = ts.createSourceFile("timer.ts", script, ts.ScriptTarget.Latest, true);
  const body = ts.factory.updateSourceFile(
    ast,
    ast.statements.filter((node) => !ts.isImportDeclaration(node)),
  );
  return `${
    ts.transpileModule(ts.createPrinter().printFile(body), {
      compilerOptions: { target: ts.ScriptTarget.ES2022 },
    }).outputText
  }\nglobalThis.display = { displayedTime, elapsed, ownFrame };`;
})();

interface ShownTimer {
  readonly displayedTime: { readonly value: string };
  readonly elapsed: { readonly value: number };
  readonly ownFrame: { readonly value: number | null };
}
/**
 * `TimerDisplay.vue`'s script for a timer of `totalSeconds` (a visible one of 120 s unless given) `remaining()` seconds
 * from its end, its ring `width` px wide, running; with `live`, for the entry it gives instead; with `entry`, for the
 * entry its prop holds, as the development preview gives it.
 */
function showTimer(
  clock: { refreshWhile: unknown; displayTimeMs: { readonly value: number } },
  remaining: () => number,
  width: { value: number },
  {
    kind = "visible",
    reduced = false,
    totalSeconds = 120,
    live,
    entry,
  }: {
    kind?: string;
    reduced?: boolean;
    totalSeconds?: number;
    live?: () => PlayerTimerPresentation | undefined;
    entry?: { readonly value: PlayerTimerPresentation };
  } = {},
): ShownTimer {
  const timer = { id: "t", totalSeconds, remainingSeconds: totalSeconds };
  const sandbox = vm.createContext({
    computed,
    shallowRef,
    watch,
    inject: () => clock.refreshWhile,
    sceneTimeRefresh: Symbol("sceneTimeRefresh"),
    useTemplateRef: () => ref(null),
    useElementSize: () => ({ width }),
    usePreferredReducedMotion: () => ref(reduced ? "reduce" : "no-preference"),
    defineProps: () =>
      entry
        ? {
            get timer() {
              return entry.value;
            },
            kind,
            label: null,
          }
        : {
            timer,
            kind,
            label: null,
            live:
              live ??
              (() => ({
                ...timer,
                remainingSeconds: remaining(),
                deadlineMs: clock.displayTimeMs.value + remaining() * 1000,
              })),
          },
    formatTimer,
    timerProgressRatio,
  });
  vm.runInContext(timerDisplayScript, sandbox);
  // EVIDENCE: fixture: the script's own refs, which its last line exposes.
  return sandbox.display as ShownTimer;
}

test("a two-minute ring's digits read the ring's place, also where a digits sample crosses a second between two of its frames (#7278)", async (context) => {
  const player = await mountClock(context, false);
  const clock = player.clock;
  const startMs = clock.displayTimeMs.value;
  const remaining = () => 120 - (clock.displayTimeMs.value - startMs) / 1000;
  let display!: ShownTimer;
  player.clockScope.run(() => {
    // Another presentation samples every 250 ms, as a Debug countdown does; the ring's step at 100 px is 424 ms.
    clock.refreshWhile(
      () => true,
      () => 250,
    );
    display = showTimer(clock, remaining, ref(100));
  });
  const arcSecond = () => formatTimer(Math.ceil(120 * (1 - display.elapsed.value) - 1e-9));
  let crossing: { readonly frameMs: number | null; readonly digits: string } | null = null;
  let after: string | null = null;
  for (let ms = 0; ms < 1500 && after === null; ms++) {
    await player.advance(1);
    assert.equal(
      display.displayedTime.value,
      arcSecond(),
      `the digits in the arc's second at ${ms} ms`,
    );
    if (crossing === null && Math.ceil(remaining()) === 119)
      crossing = { frameMs: display.ownFrame.value, digits: display.displayedTime.value };
    else if (crossing !== null && display.ownFrame.value !== crossing.frameMs)
      after = display.displayedTime.value;
  }
  assert.ok(crossing !== null, "a sample crossed into 1:59");
  assert.deepEqual(
    { digits: crossing.digits, after },
    { digits: "2:00", after: "1:59" },
    "the sample that crossed came between two ring frames, and the digits waited for the ring's",
  );
});

test("a ring's first frame draws that frame's place, not the place its timer arrived with, before its size is known (#7278)", async (context) => {
  const player = await mountClock(context, false);
  const clock = player.clock;
  const startMs = clock.displayTimeMs.value;
  const remaining = () => 120 - (clock.displayTimeMs.value - startMs) / 1000;
  const shownRemaining = () => 120 * (1 - display.elapsed.value);
  // The timer arrives with 120 s left; the first frame comes 60 ms later, before the ring's box is laid out.
  const frames = globalThis.requestAnimationFrame;
  let first = true;
  context.mock.method(globalThis, "requestAnimationFrame", (callback: FrameRequestCallback) => {
    if (!first) return frames(callback);
    first = false;
    setTimeout(() => callback(performance.now()), 60);
    return 0;
  });
  const width = ref(0);
  let display!: ShownTimer;
  player.clockScope.run(() => {
    display = showTimer(clock, remaining, width);
  });
  await settle();
  assert.equal(shownRemaining(), 120, "the place it arrived with, before any frame");
  for (let ms = 0; ms < 100 && display.ownFrame.value === null; ms++) await player.advance(1);
  const firstFrame = display.ownFrame.value;
  if (firstFrame === null) assert.fail("a frame of its own within 100 ms");
  assert.ok(
    Math.abs(shownRemaining() - 119.94) < 1e-9,
    `the first frame draws its own place, 60 ms in (${shownRemaining()} s left)`,
  );
  // Laid out at 100 px, a step of 424 ms: the next frame of its own moves by what its gap holds.
  width.value = 100;
  const placeAtFirst = shownRemaining();
  for (let ms = 0; ms < 1000 && display.ownFrame.value === firstFrame; ms++)
    await player.advance(1);
  const gapMs = display.ownFrame.value! - firstFrame;
  assert.ok(gapMs >= 424 - 1, `the next frame a step later (${gapMs} ms)`);
  assert.ok(
    Math.abs(placeAtFirst - shownRemaining() - gapMs / 1000) < 1e-9,
    "it moves by its own gap",
  );
});

test("two demands that come to one cadence from others take the same frames, from the first one due after the earlier of their last ones (#7278)", async (context) => {
  const player = await mountClock(context, false);
  const clock = player.clock;
  // Two rings sized apart, at 100 and 110 ms, the second shown 64 ms after the first; then both at 40 ms.
  const first = ref(100);
  const second = ref(110);
  const secondShown = ref(false);
  const of = { first: unsampled(), second: unsampled() };
  player.clockScope.run(() => {
    of.first = clock.refreshWhile(
      () => true,
      () => first.value,
    );
    of.second = clock.refreshWhile(
      () => secondShown.value,
      () => second.value,
    );
  });
  const log = frameLog(player, of);
  await log.until(() => of.first.value !== null, "a first frame");
  const start = of.first.value!;
  await log.until(() => performance.now() >= start + 60, "60 ms in");
  secondShown.value = true;
  await log.until(() => of.second.value !== null, "the second's first frame");
  first.value = 40;
  second.value = 40;
  await log.until(() => performance.now() >= start + 130, "130 ms in");
  assert.deepEqual(log.taken, {
    first: [0, 80, 128].map((ms) => start + ms),
    second: [64, 80, 128].map((ms) => start + ms),
  });
});

test("a ring moves at frames of its own only, also when it comes to another ring's cadence between samples for others, and a jump shows at once (#7278)", async (context) => {
  const player = await mountClock(context, false);
  const clock = player.clock;
  const startMs = clock.displayTimeMs.value;
  const skipped = ref(0);
  const remaining = () => 120 - skipped.value - (clock.displayTimeMs.value - startMs) / 1000;
  const others = ref(true);
  const width = ref(100);
  let wide!: ShownTimer;
  let ring!: ShownTimer;
  player.clockScope.run(() => {
    // Samples for others at every frame, while `others` holds.
    clock.refreshWhile(
      () => others.value,
      () => 10,
    );
    // A ring 600 px wide, a step of 71 ms; another at 100 px, a step of 424 ms, until it is 600 px wide too.
    wide = showTimer(clock, remaining, ref(600));
    ring = showTimer(clock, remaining, width);
  });
  let last = { place: ring.elapsed.value, frame: ring.ownFrame.value };
  const step = async () => {
    await player.advance(1);
    const now = { place: ring.elapsed.value, frame: ring.ownFrame.value };
    if (now.place !== last.place && now.frame === last.frame)
      assert.fail(`the ring moved at ${performance.now()} ms, not at a frame of its own`);
    last = now;
  };
  const until = async (done: () => boolean, what: string) => {
    for (let ms = 0; ms < 2000 && !done(); ms++) await step();
    if (!done()) assert.fail(`${what} within 2 s`);
  };
  await until(() => ring.ownFrame.value !== null, "a first frame");
  const ringFrame = ring.ownFrame.value!;
  await until(() => performance.now() >= ringFrame + 200, "200 ms after it");
  // Resized just after a frame of the wide ring, it takes that one's next frame; the samples between are others'.
  const wideFrame = wide.ownFrame.value;
  await until(() => wide.ownFrame.value !== wideFrame, "a frame of the wide ring");
  width.value = 600;
  await until(() => ring.ownFrame.value !== ringFrame, "a frame of its own");
  assert.equal(ring.ownFrame.value, wide.ownFrame.value, "the wide ring's next frame");
  // An observation between its frames, with no sample for others since its last one, publishes the estimate.
  others.value = false;
  const lastOwn = ring.ownFrame.value;
  await until(() => ring.ownFrame.value !== lastOwn, "a frame of its own");
  await until(() => performance.now() >= ring.ownFrame.value! + 75, "75 ms after it");
  await clock.observe();
  await step();
  const before = { ...last };
  skipped.value = 10;
  await settle();
  assert.ok(
    ring.ownFrame.value === before.frame && ring.elapsed.value - before.place > 10 / 120 - 1e-3,
    `10 s skipped shows at once: from ${before.place} to ${ring.elapsed.value}`,
  );
});

const FRAME_60_HZ = 1000 / 60;
/**
 * The time a frame bears, from its exact time on the 60 Hz grid: exact; rounded down to a tenth of a millisecond, as
 * Chromium's; or (`short`) so rounded from a quarter of a tenth earlier, so that a frame on a whole tenth bears the tenth
 * before it (#7531).
 */
const STAMPS = {
  exact: (frameMs: number) => frameMs,
  down: (frameMs: number) => Math.floor(frameMs * 10) / 10,
  short: (frameMs: number) => Math.floor(frameMs * 10 - 0.25) / 10,
};
/**
 * Frames at 60 Hz, each bearing its exact time as `stamp` gives it, served as browsers serve the clock's (played in
 * #7512): one asked for in a frame comes at the next; one asked for while none runs comes at the next (`next`: Chrome on
 * Android, WebKit), or at once with the time of the frame last begun (`lastBegun`: Chromium on a desktop, which serves
 * the next within two frames of the last) or with about now (`now`: Firefox). Returns the exact times of the frames run.
 */
function framesAt60(
  context: TestContext,
  serves: "next" | "lastBegun" | "now",
  stamp: (frameMs: number) => number = STAMPS.exact,
): number[] {
  const run: number[] = [];
  let asked = new Map<number, FrameRequestCallback>();
  let lastId = 0;
  let pending: ReturnType<typeof setTimeout> | undefined;
  let inFrame = false;
  const runAt = (frameMs: number) => {
    pending = undefined;
    const callbacks = [...asked.values()];
    asked = new Map();
    run.push(frameMs);
    inFrame = true;
    for (const callback of callbacks) callback(stamp(frameMs));
    inFrame = false;
  };
  context.mock.method(globalThis, "requestAnimationFrame", (callback: FrameRequestCallback) => {
    asked.set(++lastId, callback);
    if (pending !== undefined) return lastId;
    const now = performance.now();
    const running = now - (run.at(-1) ?? -Infinity) <= 2 * FRAME_60_HZ + 1;
    // Frames counted from 0, so that a frame's time is exact, and the next one is after `now`.
    const begun = Math.floor((now * 60) / 1000);
    if (!inFrame && serves === "now") pending = setTimeout(() => runAt(now + 0.5), 0);
    else if (!inFrame && serves === "lastBegun" && !running) {
      pending = setTimeout(() => runAt((begun * 1000) / 60), 0);
    } else {
      const next = ((begun + 1) * 1000) / 60;
      pending = setTimeout(() => runAt(next), Math.ceil(next - now));
    }
    return lastId;
  });
  context.mock.method(globalThis, "cancelAnimationFrame", (id: number) => {
    asked.delete(id);
    if (asked.size > 0) return;
    clearTimeout(pending);
    pending = undefined;
  });
  return run;
}

/** A frame the clock ran: its exact time, the millisecond it ran in, and the timers whose displays it changed. */
type RailFrame = {
  readonly frameMs: number;
  readonly atMs: number;
  readonly changed: readonly string[];
};
/**
 * The clock on `source`'s session with a 90 px Timer display per timer, over 5.1 s of frames served as `serves`, bearing
 * times as `stamps`, `during(ms)` before each millisecond; each display reads its live entry, or (`byProp`) a prop
 * following it. Returns each frame the clock ran, each display change, and (`stale`) each millisecond at which a display
 * the clock samples nothing for (its timer stands still, or the clock is held) shows other than its entry's reading.
 */
async function railFrames(
  context: TestContext,
  source: string,
  {
    reduced = false,
    serves = "next",
    stamps = "exact",
    byProp = false,
    during,
  }: {
    reduced?: boolean;
    serves?: "next" | "lastBegun" | "now";
    stamps?: keyof typeof STAMPS;
    byProp?: boolean;
    during?: (ms: number, clock: { paused: { value: boolean }; observe(): Promise<void> }) => void;
  } = {},
) {
  const player = await mountClock(context, false, source);
  const clock = player.clock;
  const run = framesAt60(context, serves, STAMPS[stamps]);
  const live = (id: string) => clock.timers.value.find((entry) => entry.id === id);
  const displays = clock.timers.value.map((first) => ({
    id: first.id,
    shown: player.clockScope.run(() => {
      const entry = shallowRef(first);
      watch(
        () => live(first.id),
        (now) => {
          if (now) entry.value = now;
        },
      );
      return showTimer(clock, () => 0, ref(90), {
        kind: first.kind,
        reduced,
        totalSeconds: first.totalSeconds,
        ...(byProp ? { entry } : { live: () => live(first.id) }),
      });
    })!,
  }));
  const look = () =>
    displays.map(({ shown }) => `${shown.elapsed.value} ${shown.displayedTime.value}`);
  const reads = (entry: PlayerTimerPresentation) =>
    `${timerProgressRatio(entry.remainingSeconds, entry.totalSeconds)} ${formatTimer(Math.ceil(entry.remainingSeconds))}`;
  let last = look();
  const frames: RailFrame[] = [];
  const changes: Array<{ readonly atMs: number; readonly changed: readonly string[] }> = [];
  const stale: number[] = [];
  for (let ms = 0; ms < 5100; ms++) {
    during?.(ms, { paused: player.paused, observe: async () => void (await clock.observe()) });
    const ran = run.length;
    await player.advance(1);
    const now = look();
    const changed = displays.filter((_, k) => now[k] !== last[k]).map(({ id }) => id);
    for (const frameMs of run.slice(ran))
      frames.push({ frameMs, atMs: performance.now(), changed });
    if (changed.length > 0) changes.push({ atMs: performance.now(), changed });
    for (const [k, { id }] of displays.entries()) {
      const entry = live(id);
      const still = entry?.deadlineMs === null || player.paused.value;
      if (entry?.kind === "visible" && still && now[k] !== reads(entry))
        stale.push(performance.now());
    }
    last = now;
  }
  return { frames, changes, stale, ids: displays.map(({ id }) => id) };
}
/** The frames after the first 1.1 s that changed nothing; by then a step's wake has told the clock how frames come. */
const emptyFrames = (frames: readonly RailFrame[]) =>
  frames
    .filter(({ atMs, changed }) => atMs > 1100 && changed.length === 0)
    .map(({ frameMs }) => frameMs);
/** The frames after the first 1.1 s at which timer `id`'s display changed, as counts of 60 Hz frames between. */
const framesBetween = (frames: readonly RailFrame[], id: string) => {
  const at = frames.filter(({ atMs, changed }) => atMs > 1100 && changed.includes(id));
  return at.slice(1).map(({ frameMs }, k) => (frameMs - at[k]!.frameMs) / FRAME_60_HZ);
};

const SERVES = ["next", "lastBegun", "now"] as const;
// Firefox's frames bear the time they run, a little after the wake: a step comes up to a quarter frame late.
const onFrames = (gaps: readonly number[], frames: number, serves: (typeof SERVES)[number]) =>
  gaps.every((gap) => gap - frames > -1e-6 && gap - frames < (serves === "now" ? 0.25 : 1e-6));

for (const serves of SERVES)
  for (const [name, durationsMs, stamps, frames] of [
    // The smoke's ring at 90 px: a step of 236 ms, the first frame at or after it 15 frames on.
    ["60 s", [60000], "exact", [15]],
    // Steps 1 ms on either side of the 28th frame's time, less the clock's slack (#7531).
    ["119000 and 119007 ms, with frame times rounded down", [119000, 119007], "down", [28, 29]],
  ] as const) {
    // Firefox's frames bear the time they run, off the grid.
    if (serves === "now" && stamps !== "exact") continue;
    test(`a running timer's display changes at each frame the clock runs, its ring's steps at today's frames: ${name}, where frames asked for while none runs come as "${serves}" (#7512)`, async (context) => {
      const source = `${durationsMs.map((ms) => `timer async ${ms} ms`).join("\n")}\nshowButton "Ready"\nexit`;
      const rail = await railFrames(context, source, { serves, stamps });
      assert.deepEqual(emptyFrames(rail.frames), [], "no frame without a change");
      for (const [k, id] of rail.ids.entries()) {
        const steps = framesBetween(rail.frames, id);
        assert.ok(
          steps.length >= Math.floor(4000 / (frames[k]! * FRAME_60_HZ)) - 1 &&
            onFrames(steps, frames[k]!, serves),
          `${id}'s steps ${frames[k]} frames apart: ${steps}`,
        );
      }
    });
  }

for (const serves of SERVES)
  test(`the fastest ring steps every other frame, as before #7512, where frames come as "${serves}"`, async (context) => {
    // 7 s at 90 px: 30 steps a second; the frame between two steps may run (#7529).
    const fastest = await railFrames(context, 'timer async 7 s\nshowButton "Ready"\nexit', {
      serves,
    });
    const steps = framesBetween(fastest.frames, fastest.ids[0]!);
    assert.ok(steps.length >= 100 && onFrames(steps, 2, serves), `steps 2 frames apart: ${steps}`);
  });

for (const serves of ["next", "lastBegun"] as const)
  for (const [name, offsetsMs, stamps] of [
    ["one second that changes a third of a millisecond after a frame", [17], "exact"],
    ["two that change together", [0, 0], "exact"],
    ["two that change three frames apart", [0, 50], "exact"],
    ["two that change 60 ms apart, the first on a frame", [0, 60], "exact"],
    // The second at 2100 ms on the frame there, five frames after the first's, whose time may fall short of it (#7531).
    ["two that change 99 ms apart, the second on a frame bearing its time", [1, 100], "down"],
    ["two that change 99 ms apart, the second on a frame bearing a tenth less", [1, 100], "short"],
  ] as const)
    test(`a once-a-second ring changes at the first frame its second has changed by, and runs no other: ${name}, frames served as "${serves}" (#7512)`, async (context) => {
      const source = `${offsetsMs.map((ms) => `timer async ${600000 + ms} ms`).join("\n")}\nshowButton "Ready"\nexit`;
      const rail = await railFrames(context, source, { serves, stamps });
      // A frame on or after a second, bearing a time short of it, finds nothing due; the next serves it (#7606).
      const fallsShort = (frameMs: number) =>
        offsetsMs.some(
          (offsetMs) =>
            STAMPS[stamps](frameMs) < Math.floor((frameMs - offsetMs) / 1000) * 1000 + offsetMs,
        );
      const spares = emptyFrames(rail.frames).filter((frameMs) => !fallsShort(frameMs));
      assert.deepEqual(spares, [], "no frame without a change");
      for (const [k, id] of rail.ids.entries()) {
        const changedAt = rail.frames
          .filter(
            ({ frameMs, changed }) => frameMs > 1500 && frameMs < 4500 && changed.includes(id),
          )
          .map(({ frameMs }) => frameMs);
        // Its second changes at whole seconds plus its offset, from scene time 0 at the frame time 0, and shows at the
        // first frame whose time reaches it.
        const firstFrames = [2, 3, 4].map((second) => {
          let frame = 0;
          while (STAMPS[stamps]((frame * 1000) / 60) < second * 1000 + offsetsMs[k]!) frame++;
          return (frame * 1000) / 60;
        });
        assert.deepEqual(changedAt, firstFrames, `${id}'s seconds at their first frames`);
      }
    });

for (const serves of SERVES)
  test(`a once-a-second ring given its entry by prop, as the development preview does, runs no frame without a change, where frames come as "${serves}" (#7512)`, async (context) => {
    const rail = await railFrames(context, 'timer async 600 s\nshowButton "Ready"\nexit', {
      serves,
      byProp: true,
    });
    assert.deepEqual(emptyFrames(rail.frames), [], "no frame without a change");
  });

for (const [name, source] of [
  ["a mystery timer", 'timer async mystery 60 s\nshowButton "Ready"\nexit'],
  [
    "a timer paused from 1 s to 3 s",
    'let t = timer async 60 s\nwait 1 s\nt.pause()\nwait 2 s\nt.resume()\nshowButton "Ready"\nexit',
  ],
  [
    "a blocking timer a block interrupts from 1 s to 3 s",
    "timer async hidden 1 s {\n  wait 2 s\n}\ntimer 60 s\nexit",
  ],
] as const)
  for (const reduced of [false, true])
    test(`the clock runs no frame for a timer that shows no running time: ${name}${reduced ? ", with reduced motion" : ""} (#7512)`, async (context) => {
      const rail = await railFrames(context, source, { reduced });
      if (name === "a mystery timer") return assert.deepEqual(rail.frames, [], "no frame at all");
      assert.deepEqual(emptyFrames(rail.frames), [], "no frame without a change");
      assert.deepEqual(rail.stale, [], "it shows the remaining time it stands at");
      assert.ok(
        rail.changes.some(({ atMs }) => atMs > 3100),
        "it changes once it runs again",
      );
    });

test("while scene time stands still, the clock runs no frame for a running timer, which shows the time it stands at, and samples it again once time moves on (#7512)", async (context) => {
  const rail = await railFrames(context, 'timer async 60 s\nshowButton "Ready"\nexit', {
    during: (ms, clock) => {
      // An observation between two steps, then a hold.
      if (ms === 1490) void clock.observe();
      if (ms === 1500) clock.paused.value = true;
      if (ms === 3500) clock.paused.value = false;
    },
  });
  assert.deepEqual(
    rail.frames.filter(({ atMs }) => atMs > 1500 && atMs <= 3500),
    [],
    "no frame while held",
  );
  assert.deepEqual(rail.stale, [], "it shows the time it stands at");
  assert.deepEqual(emptyFrames(rail.frames), [], "no frame without a change");
  assert.ok(
    rail.changes.some(({ atMs }) => atMs > 3600),
    "it changes once time moves on",
  );
});

test("with reduced motion a running timer's display is sampled every 250 ms (#7512)", async (context) => {
  const rail = await railFrames(context, 'timer async 120 s\nshowButton "Ready"\nexit', {
    reduced: true,
  });
  const samples = framesBetween(rail.frames, rail.ids[0]!);
  assert.ok(samples.length >= 15 && onFrames(samples, 15, "next"), `every 15 frames: ${samples}`);
});
