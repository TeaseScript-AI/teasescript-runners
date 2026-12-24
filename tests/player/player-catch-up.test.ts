import assert from "node:assert/strict";
import baseTest, { before, type TestContext } from "node:test";
import { effectScope, type Ref } from "vue";

import {
  activatePlayerRuntimeButton as rawActivatePlayerRuntimeButton,
  adoptPlayerRuntimeCatchUp as rawAdoptPlayerRuntimeCatchUp,
  beginPlayerRuntimeCatchUp as rawBeginPlayerRuntimeCatchUp,
  completePlayerRuntimeStorageWrite as rawCompletePlayerRuntimeStorageWrite,
  observePlayerRuntimeTime as rawObservePlayerRuntimeTime,
  playerRuntimeKeptStateJson as rawPlayerRuntimeKeptStateJson,
  skipPlayerRuntimePacing as rawSkipPlayerRuntimePacing,
  stepPlayerRuntimeCatchUp,
  type PlayerRuntimeSession,
  type PlayerRuntimeSessionOptions,
} from "../../player/runtime/runtime-adapter.js";
import { pendingPlayerRuntimeStorageWrite } from "../../player/runtime/runtime-view.js";
import { loadPlayerModule } from "../helpers/player-modules.js";
import { loadHostFacade, onHost } from "../helpers/player/host-sessions.js";
import { sourceStart, type PlanStart } from "../helpers/prepared-plan.js";
import type { PlayerBridge } from "../../player/runtime/player-bridge.js";
import { inProcessBackend } from "../helpers/player/worker-topology.js";
import { generatedBuildOf, generatedSessionOf } from "../helpers/player/generated-builds.js";
import { fixedStartSeeds } from "../helpers/player/start-seed.js";
import { holdClocks } from "../helpers/player/page-clocks.js";
import { skipping } from "../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// The adapter's functions, also on the sessions the composables' host holds (`helpers/player/host-sessions.ts`).
const activatePlayerRuntimeButton = onHost(rawActivatePlayerRuntimeButton);
const adoptPlayerRuntimeCatchUp = onHost(rawAdoptPlayerRuntimeCatchUp);
const beginPlayerRuntimeCatchUp = onHost(rawBeginPlayerRuntimeCatchUp);
const completePlayerRuntimeStorageWrite = onHost(rawCompletePlayerRuntimeStorageWrite);
const observePlayerRuntimeTime = onHost(rawObservePlayerRuntimeTime);
const playerRuntimeKeptStateJson = onHost(rawPlayerRuntimeKeptStateJson);
const skipPlayerRuntimePacing = onHost(rawSkipPlayerRuntimePacing);

// The Playroom catches up a late time observation on a copy of the session, one timed event at a time, so it can give
// the browser a turn between tasks, and the session adopts the copy in one publication. One observation of the same
// scene time is the oracle: a script plays the same however late or often the Playroom observes time (V30 §Time), and
// what the Playroom shows is what one late observation shows, only without the freeze.

const sessionOptions: PlayerRuntimeSessionOptions = { wallClockMs: Date.UTC(2026, 0, 1) };

/** The canonical result of a session of generated code, as the Playroom plays one: its save and its events. */
function savedResult(session: PlayerRuntimeSession) {
  return { save: playerRuntimeKeptStateJson(session), events: session.events };
}

/** A fresh session of `source`'s build in the test's realm. */
const builtSession = (source: string, options = sessionOptions) =>
  generatedSessionOf(generatedBuildOf(source), options);

/** One late observation of `atMs` on `source`'s build. */
async function builtLate(source: string, atMs: number, options = sessionOptions) {
  return observePlayerRuntimeTime(await builtSession(source, options), atMs).session;
}

/** Catches up to `targetMs` one step per call, as a Playroom that gives the browser a turn after every step. */
function caughtUpInSteps(session: PlayerRuntimeSession, targetMs: number) {
  const catchUp = beginPlayerRuntimeCatchUp(session, targetMs)!;
  let steps = 0;
  for (; stepPlayerRuntimeCatchUp(catchUp, () => false) === "more"; steps += 1) {
    assert.equal(session.state.observedSessionTimeMs, 0, "the session stays as it is meanwhile");
  }
  return { session: adoptPlayerRuntimeCatchUp(session, catchUp)!, steps };
}

test("a catch-up in steps gives the session that one late observation gives", async () => {
  const scripts = [
    'say "a", instant\nwait 1 s\nlet t = timer async 2 s { say "block", instant }\nwait 3 s\nsay "b", instant\nt.stop()\nwait 1 s\nexit',
    'timer async 3 s { say "three", instant }\nlet e = showButton "Done", timeout: 5 s\nsay "after ${e}", instant\ntimer async 2 s { say "late", instant }\nlet f = showButton "More"\nexit',
    'let t = timer(duration: 1 s, async: true, repeat: true)\ntimer async 2 s { t.repeatDuration = 10 s }\nwait 5 s\nsay "${t.remaining} ${t.elapsed}", instant\nexit',
    'say "First", 2 s\nsay "Second", 3 s\nsay "Third", instant\nexit',
    'repeat 4 {\n  wait (1..=2) s\n  say "${randomInteger(1..=6)}", instant\n}\nexit',
    // Silent rounds that draw their lengths settle one by one, so each is a step.
    'let t = timer(duration: (1..=2) ms, async: true, repeat: true)\nwait 50 ms\nsay "${t.elapsed}", instant\nt.stop()\nexit',
    // Issue #841's shape: work, then a short rest, over and over.
    'let n = 0\nrepeat 50 {\n  repeat 100 {}\n  n += 1\n  wait 1 ms\n}\nsay "${n}", instant\nexit',
  ];
  for (const source of scripts) {
    const { session, steps } = caughtUpInSteps(await builtSession(source), 12_000);
    assert.ok(steps > 2, `${steps} steps: ${source}`);
    assert.equal(session.state.observedSessionTimeMs, 12_000, source);
    assert.deepEqual(savedResult(session), savedResult(await builtLate(source, 12_000)), source);
  }
});

test("a save during a catch-up waits for the host at the scene time one late observation gives", async () => {
  const source =
    'timer async 2 s {\n  save 1 as "seen"\n  say "saved", instant\n}\nwait 1 s\nsay "one", instant\nwait 5 s\nsay "end", instant\nexit';
  const storage = { ...sessionOptions, scriptStorage: [], persistentScriptStorage: true };
  const acknowledged = (session: PlayerRuntimeSession) => {
    const write = pendingPlayerRuntimeStorageWrite(session.state);
    assert.ok(write, "the block's save waits for the host");
    return completePlayerRuntimeStorageWrite(session, write.actionId, true).session;
  };
  const { session } = caughtUpInSteps(await builtSession(source, storage), 12_000);
  assert.equal(session.state.observedSessionTimeMs, 12_000);
  assert.deepEqual(
    savedResult(acknowledged(session)),
    savedResult(acknowledged(await builtLate(source, 12_000, storage))),
  );
});

// The Vue session host and its scene clock, loaded through the build tool like the Playroom loads them.
interface SessionHost {
  readonly bridge: Promise<PlayerBridge>;
  readonly session: Readonly<Ref<PlayerRuntimeSession | null>>;
  prepare(create: PlanStart): void;
  activate(): Promise<void>;
  observe(): Promise<PlayerRuntimeSession | null>;
  update(next: PlayerRuntimeSession): void;
}
let usePlayerSession: (options: { readonly bridge: Promise<PlayerBridge> }) => SessionHost;

before(async () => {
  await loadHostFacade();
  const module: Record<string, unknown> = await loadPlayerModule(
    "player/vue/src/session/usePlayerSession.ts",
  );
  assert.equal(typeof module.usePlayerSession, "function");
  // EVIDENCE: validation: Vite loaded the real source module and the export is callable; this is its host API.
  usePlayerSession = module.usePlayerSession as typeof usePlayerSession;
});

/**
 * Starts `source` in a Playroom whose monotonic clock moves on a millisecond at each reading, as if the Playroom's work
 * took that long, so a catch-up uses up its task after a few steps. Deadline wake-ups fire only when `wakeUp` lets
 * them; a catch-up goes on in tasks of its own. `late` moves the clock on as a page in the background would and lets
 * the page show again.
 */
async function mount(context: TestContext, source: string) {
  // Event targets are the only browser surface these scripts use, with the silent audio elements Start primes.
  const surface = {
    document: new EventTarget(),
    window: new EventTarget(),
    Audio: class {
      src = "";
      play = async () => {};
      pause() {}
      load() {}
      removeAttribute() {}
    },
  };
  for (const [name, value] of Object.entries(surface)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    context.after(() => {
      if (previous) Object.defineProperty(globalThis, name, previous);
      else Reflect.deleteProperty(globalThis, name);
    });
  }
  context.mock.timers.enable({ apis: ["setTimeout"] });
  // The page's Start gives the engine's default seed, which the sessions built here to compare with start from.
  fixedStartSeeds(context);
  let nowMs = 0;
  holdClocks(
    context,
    () => (nowMs += 1),
    () => nowMs,
  );
  const posts: unknown[] = [];
  const bridge = inProcessBackend({
    wrapPort: (port) => ({
      ...port,
      post: (message) => {
        posts.push(
          typeof message === "object" && message !== null && "op" in message ? message.op : message,
        );
        port.post(message);
      },
    }),
  });
  const scope = effectScope();
  const host = scope.run(() => usePlayerSession({ bridge }))!;
  context.after(() => scope.stop());
  host.prepare(await sourceStart(host.bridge, source, () => ({ ...sessionOptions })));
  await host.activate();
  return {
    host,
    posts,
    unmount: () => scope.stop(),
    late(milliseconds: number) {
      nowMs += milliseconds;
      document.dispatchEvent(new Event("visibilitychange"));
    },
    wakeUp(milliseconds: number) {
      nowMs += milliseconds;
      context.mock.timers.tick(milliseconds);
    },
  };
}

/** Lets the tasks of a catch-up run until the session has observed `atLeastMs`. */
async function caughtUp(host: SessionHost, atLeastMs: number) {
  for (let round = 0; host.session.value!.state.observedSessionTimeMs < atLeastMs; round += 1) {
    assert.ok(round < 1_000, "the catch-up ends");
    await new Promise((resolve) => setImmediate(resolve));
  }
}

// A block every 10 ms while the script waits for the player.
const rounds =
  'let rounds = 0\ntimer(duration: 10 ms, async: true, repeat: true, display: "hidden") {\n  rounds += 1\n}\nlet elapsed = showButton "Done"\nsay "${rounds} rounds", instant\nexit';

test("a late observation catches up over several tasks and then shows one late observation's session", async (context) => {
  const { host, late } = await mount(context, rounds);
  const shown = host.session.value;
  late(1_000);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(host.session.value, shown, "another task ran before the catch-up was done");
  await caughtUp(host, 1_000);
  const session = host.session.value!;
  assert.ok(session.state.observedSessionTimeMs >= 1_000);
  assert.deepEqual(
    savedResult(session),
    savedResult(await builtLate(rounds, session.state.observedSessionTimeMs)),
  );
});

test("in a hidden page, a catch-up a late wake-up starts goes on without timers", async (context) => {
  const { host, wakeUp } = await mount(context, rounds);
  // Hidden pages throttle timers, and animation frames do not run in them at all.
  Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
  const shown = host.session.value;
  wakeUp(1_000);
  assert.equal(host.session.value, shown, "a catch-up is under way");
  // No timer fires from here on.
  await caughtUp(host, 1_000);
  assert.ok(host.session.value!.state.observedSessionTimeMs >= 1_000);
});

test("input during a catch-up lands at the scene time it arrives at, after the whole late observation", async (context) => {
  const { host, late, posts } = await mount(context, rounds);
  const started = posts.length;
  late(1_000);
  assert.ok(host.session.value!.state.observedSessionTimeMs < 1_000, "a catch-up is under way");
  // As the Playroom's interaction does: observe, then answer what is presented.
  const observed = (await host.observe())!;
  const atMs = observed.state.observedSessionTimeMs;
  assert.ok(atMs >= 1_000);
  host.update(activatePlayerRuntimeButton(observed)!.session);
  await caughtUp(host, 1_000);
  assert.deepEqual(
    posts.slice(started),
    ["beginCatchUp", "dropCatchUp", "observeTime"],
    "the observation drops the catch-up's copy and observes on the session",
  );
  const answered = host.session.value!;
  assert.equal(answered.transcriptEntries.at(-1)?.text, `${Math.floor(atMs / 10)} rounds`);
  assert.deepEqual(
    savedResult(answered),
    savedResult(activatePlayerRuntimeButton(await builtLate(rounds, atMs))!.session),
  );
});

test("an operation on the session during a catch-up drops the copy, and the session observes in one go", async (context) => {
  const source =
    'let rounds = 0\ntimer(duration: 10 ms, async: true, repeat: true, display: "hidden") {\n  rounds += 1\n}\nsay "Read me", 20 s\nlet elapsed = showButton "Done"\nexit';
  const { host, late } = await mount(context, source);
  late(1_000);
  const shown = host.session.value!;
  assert.equal(shown.state.observedSessionTimeMs, 0, "a catch-up is under way");
  // An operation that does not observe first, as a form draft does, applies to the session as it is shown.
  host.update(skipPlayerRuntimePacing(shown)!.session);
  await caughtUp(host, 1_000);
  const session = host.session.value!;
  const skipped = skipPlayerRuntimePacing(await builtSession(source))!;
  assert.deepEqual(
    savedResult(session),
    savedResult(
      observePlayerRuntimeTime(skipped.session, session.state.observedSessionTimeMs).session,
    ),
  );
});

test("a script that fails during a catch-up fails as one late observation fails it", async (context) => {
  const source =
    "function draw(percent) {\n  return chance(percent)\n}\nwait 10 ms\nsay draw(101), instant\nexit";
  const { host, late, posts } = await mount(context, source);
  const started = posts.length;
  late(1_000);
  await caughtUp(host, 1_000);
  assert.deepEqual(
    posts.slice(started),
    ["beginCatchUp", "stepCatchUp", "observeTime"],
    "the copy fails at its step, and the session observes itself",
  );
  const session = host.session.value!;
  assert.equal(session.state.status, "failed");
  assert.deepEqual(
    savedResult(session),
    savedResult(await builtLate(source, session.state.observedSessionTimeMs)),
  );
});

test("leaving the Playroom ends a catch-up, also one that several opportunities stepped", async (context) => {
  const { host, late, unmount } = await mount(context, rounds);
  const shown = host.session.value;
  late(1_000);
  window.dispatchEvent(new Event("pageshow"));
  unmount();
  for (let round = 0; round < 50; round += 1) await new Promise((resolve) => setImmediate(resolve));
  assert.equal(host.session.value, shown);

  // A second mount in a child test, whose teardown restores its globals before the first mount's.
  context.mock.timers.reset();
  await context.test(
    "a Playroom left after two step requests of its copy posts no step or adoption",
    async (child) => {
      const again = await mount(child, rounds);
      const before = again.host.session.value;
      const from = again.posts.length;
      again.late(1_000);
      window.dispatchEvent(new Event("pageshow"));
      const steps = () => again.posts.slice(from).filter((op) => op === "stepCatchUp").length;
      for (let round = 0; steps() < 2; round += 1) {
        assert.ok(round < 1_000, "two step requests");
        await new Promise((resolve) => setImmediate(resolve));
      }
      const left = again.posts.length;
      again.unmount();
      for (let round = 0; round < 50; round += 1)
        await new Promise((resolve) => setImmediate(resolve));
      assert.equal(again.host.session.value, before);
      assert.deepEqual(
        again.posts.slice(left).filter((op) => op === "stepCatchUp" || op === "adoptCatchUp"),
        [],
        "no step or adoption is posted once the Playroom is left",
      );
    },
  );
});
