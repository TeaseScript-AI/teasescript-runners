import assert from "node:assert/strict";
import "../helpers/player/animation-frames.js";
import baseTest, { before, type TestContext } from "node:test";
import { effectScope, watch, type Ref } from "vue";

import {
  activatePlayerRuntimeButton as rawActivatePlayerRuntimeButton,
  advancePlayerRuntimeTime as rawAdvancePlayerRuntimeTime,
  completePlayerRuntimeStorageWrite as rawCompletePlayerRuntimeStorageWrite,
  createPlayerRuntimeRestorePoint as rawCreatePlayerRuntimeRestorePoint,
  observePlayerRuntimeTime as rawObservePlayerRuntimeTime,
  playerRuntimeKeptStateJson as rawPlayerRuntimeKeptStateJson,
  reportPlayerRuntimeMediaLoad as rawReportPlayerRuntimeMediaLoad,
  stepPlayerRuntimeTime as rawStepPlayerRuntimeTime,
  type PlayerRuntimeSession,
  type PlayerRuntimeSessionOptions,
} from "../../player/runtime/runtime-adapter.js";
import {
  nextPlayerRuntimeEventMs,
  pendingPlayerRuntimeStorageWrite,
  playerRuntimeDeadlines,
  playerRuntimeUrlRequest,
} from "../../player/runtime/runtime-view.js";
import type { ScriptStorageProvider } from "../../player/persistence/script-storage.js";
import type { MediaProgressReport } from "../../src/index.js";
import type { FreshRuntimeOptions } from "../../src/playback.js";
import { generatedStart, restoredFrom } from "../helpers/player/generated-builds.js";
import { harness } from "../helpers/player/media/player-media.js";
import { loadPlayerModule } from "../helpers/player-modules.js";
import { loadHostFacade, onHost } from "../helpers/player/host-sessions.js";
import { sourceStart, type PlanStart } from "../helpers/prepared-plan.js";
import type { PlayerBridge } from "../../player/runtime/player-bridge.js";
import { inProcessBackend } from "../helpers/player/worker-topology.js";
import { skipping } from "../helpers/core-refusals.js";
import { mount as mountClockHost, settle } from "../helpers/player/clock-host.js";
import type { ClientPort } from "../../player/engine-bridge/client.js";
import {
  browser as pageBrowser,
  formsOf,
  loadDebugStepsPage,
  page,
  replies,
  sceneClock,
  says,
  stores,
} from "../helpers/player/debug-steps-page.js";
import { until as untilHost } from "../helpers/player/worker-topology.js";

const test = skipping(baseTest, import.meta.url);

// The adapter's functions, also on the sessions the composables' host holds (`helpers/player/host-sessions.ts`).
const activatePlayerRuntimeButton = onHost(rawActivatePlayerRuntimeButton);
const advancePlayerRuntimeTime = onHost(rawAdvancePlayerRuntimeTime);
const completePlayerRuntimeStorageWrite = onHost(rawCompletePlayerRuntimeStorageWrite);
const createPlayerRuntimeRestorePoint = onHost(rawCreatePlayerRuntimeRestorePoint);
const observePlayerRuntimeTime = onHost(rawObservePlayerRuntimeTime);
const playerRuntimeKeptStateJson = onHost(rawPlayerRuntimeKeptStateJson);
const reportPlayerRuntimeMediaLoad = onHost(rawReportPlayerRuntimeMediaLoad);
const stepPlayerRuntimeTime = onHost(rawStepPlayerRuntimeTime);

// Development time controls (#615) jump scene time through ordinary observations. A jump must give exactly the
// session that observing the same scene time in real time gives, so its oracles here are independent observation
// schedules: the Playroom's deadline wake-ups, one late observation, and a fine sampling of 1× media playback.

function said(session: PlayerRuntimeSession): string[] {
  return session.transcriptEntries.flatMap((entry) =>
    entry.kind === "message" ? [entry.text] : [],
  );
}

/** The canonical result of a session, without the adapter's presentation cache: its save and its events. */
function canonical(session: PlayerRuntimeSession) {
  return { save: playerRuntimeKeptStateJson(session), events: session.events };
}

/** A fresh session of `source`'s generated build, made anew, so that it shares no timeline with another. */
async function started(source: string, options: FreshRuntimeOptions = {}) {
  return (await generatedStart(source, options)).session;
}

/** Observes at every deadline the session reports, as the Playroom's wake-ups do, and finally at `targetMs`. */
function observeEveryDeadline(session: PlayerRuntimeSession, targetMs: number) {
  for (;;) {
    const observedMs = session.state.observedSessionTimeMs;
    const due = playerRuntimeDeadlines(session.state).filter((deadline) => deadline > observedMs);
    const nowMs = Math.min(targetMs, ...due);
    session = observePlayerRuntimeTime(session, nowMs).session;
    if (nowMs >= targetMs) return session;
  }
}

test("a jump gives the session that observing every deadline on time gives", async () => {
  const scripts = [
    'say "a"\nwait 1 s\nlet t = timer async 2 s { say "block" }\nwait 3 s\nsay "b"\nt.stop()\nwait 1 s\nexit',
    'let t = timer(duration: 1 s, async: true, repeat: true)\ntimer async 2 s { t.repeatDuration = 10 s }\nwait 5 s\nsay "${t.remaining} ${t.elapsed}"\nexit',
    'let t = timer async 3 s { say "too late" }\ntimer async 1 s {\n  wait 1 s\n  t.stop()\n}\nwait 10 s\nexit',
    'timer async 3 s { say "three", instant }\nlet e = showButton "Done", timeout: 5 s\nsay "after ${e}", instant\ntimer async 2 s { say "late", instant }\nlet f = showButton "More"\nexit',
  ];
  for (const source of scripts) {
    const onTime = observeEveryDeadline(await started(source), 12_000);
    const late = observePlayerRuntimeTime(await started(source), 12_000).session;
    const jumped = advancePlayerRuntimeTime(await started(source), 12_000);
    let skipped = await started(source);
    for (let next = nextPlayerRuntimeEventMs(skipped.state); next !== null && next < 12_000;) {
      skipped = advancePlayerRuntimeTime(skipped, next);
      next = nextPlayerRuntimeEventMs(skipped.state);
    }
    skipped = advancePlayerRuntimeTime(skipped, 12_000);
    assert.deepEqual(canonical(jumped), canonical(onTime), `jump: ${source}`);
    assert.deepEqual(canonical(late), canonical(onTime), `late: ${source}`);
    assert.deepEqual(canonical(skipped), canonical(onTime), `skips: ${source}`);
  }
});

test("+10 s at a button runs timers and its timeout in scene-time order and shows in elapsed time", async () => {
  let session = advancePlayerRuntimeTime(
    await started(
      'timer async 3 s { say "three", instant }\nlet e = showButton "Done", timeout: 5 s\nsay "after ${e}", instant\ntimer async 2 s { say "late", instant }\nlet f = showButton "More"\nexit',
    ),
    10_000,
  );
  assert.deepEqual(said(session), ["three", "after 5 seconds", "late"]);
  assert.deepEqual(
    session.events.flatMap((event) =>
      event.kind === "actionCompleted" && event.settlement.actionKind === "timer"
        ? [event.settlement.completedAtMs]
        : [],
    ),
    [3_000, 7_000],
  );
  assert.equal(session.state.observedSessionTimeMs, 10_000);
  assert.equal(session.state.foregroundAction?.kind, "interaction", "More waits for the player");

  // A jump is real scene time: a button's elapsed result and timestamp differences include it.
  session = advancePlayerRuntimeTime(
    await started(
      'let before = getAbsoluteDateTime()\nlet elapsed = showButton "Done"\nlet after = getAbsoluteDateTime()\nsay "${elapsed} ${after - before}", instant\nexit',
      { wallClockMs: Date.UTC(2026, 0, 1) },
    ),
    10_000,
  );
  session = advancePlayerRuntimeTime(session, 70_000);
  assert.deepEqual(said(activatePlayerRuntimeButton(session)!.session), [
    "Done",
    "1 minute 10 seconds 1 minute 10 seconds",
  ]);
});

test("a jump waits for a write a block makes, and saves before and after it restore normally", async () => {
  const source =
    'timer async 2 s {\n  save 1 as "seen"\n  say "saved", instant\n}\nlet elapsed = showButton "Done"\nsay "Waited ${elapsed}", instant\nexit';
  const options: FreshRuntimeOptions = { scriptStorage: [], persistentScriptStorage: true };
  const build = (await generatedStart(source, options)).held;
  const finish = (session: PlayerRuntimeSession) => {
    const write = pendingPlayerRuntimeStorageWrite(session.state)!;
    session = completePlayerRuntimeStorageWrite(session, write.actionId, true).session;
    session = advancePlayerRuntimeTime(session, 10_000);
    const restored = restoredFrom(build, createPlayerRuntimeRestorePoint(session));
    return [session, restored].map(
      (current) => activatePlayerRuntimeButton(advancePlayerRuntimeTime(current, 15_000))!.session,
    );
  };

  // The block's write holds the jump at the block's scene time, where the host answers it.
  const held = advancePlayerRuntimeTime(await started(source, options), 10_000);
  assert.equal(held.state.observedSessionTimeMs, 2_000);
  assert.ok(pendingPlayerRuntimeStorageWrite(held.state));
  assert.equal(advancePlayerRuntimeTime(held, 10_000), held, "no time passes before the answer");

  const [continued, restoredAfter] = finish(held);
  const [restoredBefore] = finish(
    restoredFrom(
      build,
      createPlayerRuntimeRestorePoint(
        advancePlayerRuntimeTime(await started(source, options), 10_000),
      ),
    ),
  );
  assert.deepEqual(canonical(restoredBefore!), canonical(continued!));
  assert.deepEqual(canonical(restoredAfter!), canonical(continued!));
  assert.equal(continued!.state.status, "halted");
  assert.deepEqual(
    continued!.events.flatMap((event) => (event.kind === "say" ? [event.text] : [])),
    ["saved", "Waited 15 seconds"],
  );
  assert.deepEqual(
    continued!.events.flatMap((event) =>
      event.kind === "actionCompleted" && event.settlement.actionKind === "storageWrite"
        ? [event.settlement.completedAtMs]
        : [],
    ),
    [2_000],
  );
});

test("a jump plays running audio on at 1× through cues, seeks, pauses, and resumes", async () => {
  const source = [
    'let music = playAudio async repeat "loop.mp3" {',
    "  at 0 s {",
    '    say "start ${music.elapsed}", instant',
    "  }",
    "  at 1 s {",
    '    say "cue ${music.elapsed}", instant',
    "    music.position = 0 s",
    "  }",
    "}",
    'timer async 1.5 s {\n  music.pause()\n  say "paused ${music.position}", instant\n}',
    'timer async 2.5 s {\n  music.resume()\n  say "resumed ${music.position}", instant\n}',
    'let e = showButton "Done"',
    "exit",
  ].join("\n");
  const loaded = async () =>
    reportPlayerRuntimeMediaLoad(await started(source), 1, { kind: "loaded", durationMs: 4_000 })
      .session;
  // A Playroom that samples every 10 ms while the audio plays at exactly 1×.
  let sampled = await loaded();
  for (let nowMs = 10; nowMs <= 3_600; nowMs += 10) {
    const reports: MediaProgressReport[] = [];
    for (const action of sampled.state.backgroundActions) {
      if (action.kind !== "media" || action.media.state !== "running") continue;
      const last = action.media.points.at(-1)!;
      reports.push({
        mediaId: action.media.mediaId,
        segment: action.media.segment,
        progressMs: last.progressMs + (nowMs - last.atMs),
      });
    }
    sampled = observePlayerRuntimeTime(sampled, nowMs, reports).session;
  }
  const jumped = advancePlayerRuntimeTime(await loaded(), 3_600);
  assert.deepEqual(said(jumped), [
    "start 0 seconds",
    "cue 1 second",
    "start 1 second",
    "paused 500 milliseconds",
    "resumed 500 milliseconds",
    "cue 2 seconds",
    "start 2 seconds",
  ]);
  assert.deepEqual(canonical(jumped), canonical(sampled));
});

test("Skip goes to the end of blocking audio once it loaded; loading audio has no timed event", async () => {
  let session = await started('playAudio "voice.mp3"\nsay "after", instant\nexit');
  assert.equal(nextPlayerRuntimeEventMs(session.state), null);
  session = observePlayerRuntimeTime(session, 300).session;
  session = reportPlayerRuntimeMediaLoad(session, 1, { kind: "loaded", durationMs: 4_000 }).session;
  assert.equal(nextPlayerRuntimeEventMs(session.state), 4_300);
  session = advancePlayerRuntimeTime(session, nextPlayerRuntimeEventMs(session.state)!);
  assert.deepEqual(said(session), ["after"]);
  assert.equal(session.state.status, "halted");
});

test("a jump passes silent timer rounds and cue-free media passes like one late observation", async () => {
  const source = [
    "timer(duration: 1 ms, async: true, repeat: true)",
    'playAudio(file: "tick.mp3", async: true, repeat: 3000 times) {',
    "  finish {",
    '    say "ticks done", instant',
    "  }",
    "}",
    'let e = showButton "Done"',
    "exit",
  ].join("\n");
  // Rounds of a repeating timer without a block and passes without cues run nothing; only the audio's end is an event.
  assert.equal(nextPlayerRuntimeEventMs((await started(source)).state), null);
  const loaded = async () =>
    reportPlayerRuntimeMediaLoad(await started(source), 1, { kind: "loaded", durationMs: 2 })
      .session;
  let jumped = await loaded();
  const steps: number[] = [];
  for (let next = stepPlayerRuntimeTime(jumped, 10_000); next !== jumped;) {
    jumped = next;
    steps.push(jumped.state.observedSessionTimeMs);
    // Bounded, so observing each round or pass fails here instead of running for hours.
    assert.ok(steps.length <= 2, `steps at ${steps.slice(0, 5).join(", ")}`);
    next = stepPlayerRuntimeTime(jumped, 10_000);
  }
  assert.deepEqual(steps, [6_000, 10_000]);
  const late = await loaded();
  const media = late.state.backgroundActions.find((action) => action.kind === "media");
  assert.ok(media?.kind === "media");
  const observed = observePlayerRuntimeTime(late, 10_000, [
    { mediaId: media.media.mediaId, segment: media.media.segment, progressMs: 10_000 },
  ]).session;
  assert.deepEqual(said(jumped), ["ticks done"]);
  assert.deepEqual(canonical(jumped), canonical(observed));
});

test("after a jump the device plays from the jumped playhead and measures on from there", async () => {
  const player = await harness(
    'let music = playAudio async repeat "loop.mp3" {\n  at 3 s {\n    say "cue ${music.position}"\n  }\n}\nlet e = showButton "Done"\nexit',
  );
  player.start();
  const [element] = player.elements;
  element!.metadata(4);
  player.tick(1_000);
  const segment = player.session.state.backgroundActions.find((action) => action.kind === "media");
  player.jump(3_500);
  assert.deepEqual(player.texts(), ["cue 3 seconds"]);
  // The jump stays in the segment, so only the jump moves the element.
  assert.equal(element!.position, 3.5);
  assert.equal(element!.paused, false);
  player.tick(400);
  const media = player.session.state.backgroundActions.find((action) => action.kind === "media");
  assert.ok(media?.kind === "media" && segment?.kind === "media");
  assert.equal(media.media.segment, segment.media.segment);
  assert.equal(
    media.media.points.at(-1)!.progressMs,
    3_900,
    "the seek is not measured as playback",
  );
});

// The composable, loaded through the build tool like the Playroom loads it.
interface DevelopmentTimeHost {
  readonly autoSkip: Ref<boolean>;
  readonly canAdvance: Readonly<Ref<boolean>>;
  advanceBy(milliseconds: number): Promise<void>;
}
/** `runtime-input.ts`'s `InputSectionHost`, which the test only passes on. */
type InputSections = (...args: never[]) => Promise<never>;
interface SessionHost {
  readonly bridge: Promise<PlayerBridge>;
  readonly session: Readonly<Ref<PlayerRuntimeSession | null>>;
  readonly activation: Readonly<Ref<"start" | "continue" | null>>;
  readonly hostError: Readonly<Ref<string | null>>;
  prepare(create: PlanStart): void;
  prepareScript(plan: string, create: PlanStart): Promise<void>;
  activate(): Promise<void>;
  update(next: PlayerRuntimeSession): void;
  observe(): Promise<PlayerRuntimeSession | null>;
  pressPermanentButton(buttonId: number): Promise<void>;
  /** The input sections of the composer's answers (`runtime-input.ts`'s `runInput`). */
  readonly inputSection: InputSections;
  readonly chat: Readonly<Ref<number>>;
  readonly terminal: Readonly<Ref<"freezing" | "stopped" | "lost" | null>>;
  epoch(): number;
  inputEpoch(): number;
  onEpoch(work: () => void): () => void;
  prepareInput(): true | Promise<boolean>;
  readonly lock: {
    readonly dialog: Readonly<Ref<{ readonly busy: boolean } | null>>;
    submit(answer: { readonly password: string; readonly timeLockMs: null }): void;
  };
  loadScriptStorage(): Promise<void>;
  scriptStorageOptions(): PlayerRuntimeSessionOptions;
}
let usePlayerSession: (options: {
  readonly bridge: Promise<PlayerBridge>;
  scriptStorage?: ScriptStorageProvider;
}) => SessionHost;
let useDevelopmentTime: (
  player: SessionHost,
  initial: { autoSkip: boolean },
  log: (text: string) => void,
) => DevelopmentTimeHost;
/** What `useAnswerSubmission` takes from its page (`RuntimeInteraction.vue`), as far as opening a link uses it. */
interface SubmissionHost {
  readonly composer: { eraseSecrets(): void };
  readonly forms: { unacknowledged(): number; commitField(): void; stepField(): void };
  session(): PlayerRuntimeSession | null;
  stoppedSession(): null;
  chat(): number;
  epoch(): number;
  inputEpoch(): number;
  onEpoch(work: () => void): () => void;
  terminal(): "freezing" | "stopped" | "lost" | null;
  inputSection(): InputSections;
  prepareInput(): true | Promise<boolean>;
  publish(session: PlayerRuntimeSession): void;
  unansweredMessage(): string;
  submitLock(): void;
  nextFrame(): Promise<void>;
}
// The page's answer submission, in a scope the test ends, offering each link the session asks to open at once as the
// link shows, as `RuntimeInteraction.vue` does; the browser blocks every tab. Gives how many tabs it tried to open.
let offerLinks: (context: TestContext, player: SessionHost) => () => number;

before(async () => {
  await loadHostFacade();
  await loadDebugStepsPage();
  const session: Record<string, unknown> = await loadPlayerModule(
    "player/vue/src/session/usePlayerSession.ts",
  );
  const time: Record<string, unknown> = await loadPlayerModule(
    "player/vue/src/debug/useDevelopmentTime.ts",
  );
  const answers: Record<string, unknown> = await loadPlayerModule(
    "player/vue/src/interaction/useAnswerSubmission.ts",
  );
  assert.equal(typeof session.usePlayerSession, "function");
  assert.equal(typeof time.useDevelopmentTime, "function");
  assert.equal(typeof answers.useAnswerSubmission, "function");
  // EVIDENCE: validation: Vite loaded the real source modules and the exports are callable; this is their host API.
  usePlayerSession = session.usePlayerSession as typeof usePlayerSession;
  // EVIDENCE: validation: as above.
  useDevelopmentTime = time.useDevelopmentTime as typeof useDevelopmentTime;
  // EVIDENCE: validation: as above; a link's opening reads no form of its host, of its composer only `eraseSecrets`.
  const useAnswerSubmission = answers.useAnswerSubmission as (host: SubmissionHost) => {
    openUrl(open: (session: PlayerRuntimeSession) => boolean, auto: boolean): void;
  };
  offerLinks = (context, player) => {
    let tabs = 0;
    const scope = effectScope();
    context.after(() => scope.stop());
    scope.run(() => {
      const submission = useAnswerSubmission({
        composer: { eraseSecrets: () => {} },
        forms: { unacknowledged: () => 0, commitField: () => {}, stepField: () => {} },
        session: () => player.session.value,
        stoppedSession: () => null,
        chat: () => player.chat.value,
        epoch: () => player.epoch(),
        inputEpoch: () => player.inputEpoch(),
        onEpoch: (work) => player.onEpoch(work),
        terminal: () => player.terminal.value,
        inputSection: () => player.inputSection,
        prepareInput: () => player.prepareInput(),
        publish: (session) => player.update(session),
        unansweredMessage: () => "",
        submitLock: () => {},
        // A painted frame of a 60 Hz page.
        nextFrame: () => new Promise((resolve) => setTimeout(resolve, 16)),
      });
      watch(
        () => {
          const shown = player.session.value;
          return shown === null ? undefined : playerRuntimeUrlRequest(shown)?.actionId;
        },
        () =>
          submission.openUrl(() => {
            tabs += 1;
            return false;
          }, true),
        { immediate: true },
      );
    });
    return () => tabs;
  };
});

// The browser surface the session host uses without a camera.
function stubBrowser(context: TestContext) {
  const values = {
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
  for (const [name, value] of Object.entries(values)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    context.after(() => {
      if (previous) Object.defineProperty(globalThis, name, previous);
      else Reflect.deleteProperty(globalThis, name);
    });
  }
}

async function mount(
  context: TestContext,
  source: string,
  initial: { autoSkip: boolean },
  scriptStorage?: ScriptStorageProvider,
  backend: { readonly delayMs?: number; readonly wrapPort?: (port: ClientPort) => ClientPort } = {},
) {
  stubBrowser(context);
  const scope = effectScope();
  const logged: string[] = [];
  const mounted = scope.run(() => {
    const player = usePlayerSession({
      bridge: inProcessBackend(backend),
      ...(scriptStorage === undefined ? {} : { scriptStorage }),
    });
    const time = useDevelopmentTime(player, initial, (text) => logged.push(text));
    return { player, time, logged, unmount: () => scope.stop() };
  });
  assert.ok(mounted);
  context.after(() => scope.stop());
  await mounted.player.loadScriptStorage();
  mounted.player.prepare(
    await sourceStart(mounted.player.bridge, source, () => mounted.player.scriptStorageOptions()),
  );
  await mounted.player.activate();
  return mounted;
}

const later = () => new Promise((resolve) => setTimeout(resolve, 20));

test("+10 s continues after the host stores a block's write, at the block's scene time", async (context) => {
  const writes: string[] = [];
  const { player, time, logged } = await mount(
    context,
    'timer async 2 s {\n  save 1 as "seen"\n  say "saved", instant\n}\nlet elapsed = showButton "Done"\nexit',
    { autoSkip: false },
    {
      scope: "test",
      load: async () => [],
      write: async (key) => void writes.push(key),
      replace: async () => {},
      clear: async () => {},
    },
  );
  await time.advanceBy(10_000);
  const session = player.session.value!;
  assert.deepEqual(writes, ["seen"]);
  assert.deepEqual(said(session), ["saved"]);
  assert.ok(session.state.observedSessionTimeMs >= 10_000);
  assert.deepEqual(
    session.events.flatMap((event) =>
      event.kind === "actionCompleted" && event.settlement.actionKind === "storageWrite"
        ? [event.settlement.completedAtMs]
        : [],
    ),
    [2_000],
  );
  assert.deepEqual(logged, ["⏩ 10 s skipped"]);
});

test("+10 s works during chat pacing, also from a pending save, and not after the session ended", async (context) => {
  let answer = () => {};
  const { player, time, logged } = await mount(
    context,
    'save 1 as "seen"\nsay "First", 20 s\nsay "Second", instant\nlet done = showButton "Done"\nexit',
    { autoSkip: false },
    {
      scope: "test",
      load: async () => [],
      write: () => new Promise<void>((resolve) => (answer = resolve)),
      replace: async () => {},
      clear: async () => {},
    },
  );
  // The jump starts while the host stores the save and continues once it answered.
  assert.equal(player.session.value!.state.foregroundAction?.kind, "storageWrite");
  assert.equal(time.canAdvance.value, true);
  const jumped = time.advanceBy(10_000);
  await later();
  answer();
  await jumped;
  let session = player.session.value!;
  assert.ok(session.state.observedSessionTimeMs >= 10_000);
  assert.equal(session.state.foregroundAction?.kind, "chatPacingGate");
  assert.deepEqual(said(session), ["First"], "First paces for 20 s");
  // A jump during the pause passes its end, and the next message follows.
  assert.equal(time.canAdvance.value, true);
  await time.advanceBy(10_000);
  session = player.session.value!;
  assert.deepEqual(said(session), ["First", "Second"]);
  assert.deepEqual(logged, ["⏩ 10 s skipped", "⏩ 10 s skipped"]);
  player.update(activatePlayerRuntimeButton(session)!.session);
  assert.equal(player.session.value!.state.status, "halted");
  assert.equal(time.canAdvance.value, false);
});

test("a jump logs only the scene time it advanced, not real time observed while the host answered", async (context) => {
  let answer = () => {};
  const { player, time, logged } = await mount(
    context,
    'save 1 as "seen"\nsay "First", 20 s\nlet done = showButton "Done"\nexit',
    { autoSkip: false },
    {
      scope: "test",
      load: async () => [],
      write: () => new Promise<void>((resolve) => (answer = resolve)),
      replace: async () => {},
      clear: async () => {},
    },
  );
  const jumped = time.advanceBy(50);
  // After one task the jump has observed its start and waits for the host to store the save.
  await new Promise((resolve) => setTimeout(resolve, 0));
  const targetMs = player.session.value!.state.observedSessionTimeMs + 50;
  // Ordinary observations, as a timer's wake-up makes, pass that target meanwhile; the jump ends without a step.
  for (let waited = 0; player.session.value!.state.observedSessionTimeMs < targetMs; waited += 10) {
    assert.ok(waited < 5_000, "real time was not observed");
    await new Promise((resolve) => setTimeout(resolve, 10));
    await player.observe();
  }
  answer();
  await jumped;
  assert.deepEqual(logged, []);
});

test("auto-skip completes waits but leaves the player's think time and background timers real", async (context) => {
  const { player } = await mount(
    context,
    'wait 30 s\nlet first = showButton "Done"\ntimer async 5 s { say "timer", instant }\nlet second = showButton "Again"\nexit',
    { autoSkip: true },
  );
  await later();
  let session = player.session.value!;
  assert.equal(session.state.foregroundAction?.kind, "interaction");
  const skippedTo = session.state.observedSessionTimeMs;
  assert.ok(skippedTo >= 30_000 && skippedTo < 31_000, `${skippedTo}`);
  player.update(activatePlayerRuntimeButton(session)!.session);
  await later();
  session = player.session.value!;
  assert.deepEqual(said(session), ["Done"], "the timer runs in real time while Again waits");
  assert.ok(session.state.observedSessionTimeMs < skippedTo + 1_000);
});

test("a long jump yields between tasks, and unmounting the Playroom stops it", async (context) => {
  const { player, time, logged, unmount } = await mount(
    context,
    'timer(duration: 1 ms, async: true, repeat: true) {\n  let x = 1\n}\nlet e = showButton "Done"\nexit',
    { autoSkip: false },
  );
  const fromMs = player.session.value!.state.observedSessionTimeMs;
  let yielded = false;
  setTimeout(() => {
    yielded = true;
    unmount();
  }, 0);
  await time.advanceBy(60_000);
  assert.ok(yielded, "the jump let other tasks run");
  const reachedMs = player.session.value!.state.observedSessionTimeMs;
  assert.ok(reachedMs > fromMs && reachedMs < fromMs + 60_000, `${fromMs} → ${reachedMs}`);
  assert.equal(logged.length, 1, "the part that was jumped is logged");
});

// The jump on a slow page (#6573), with the clock's host (`clock-host.ts`): its gate holds a reply from its caller, whose
// section keeps the session's queue meanwhile, and the test moves its timers and monotonic clock.
type ClockHost = Awaited<ReturnType<typeof mountClockHost>>;
const PULSES =
  "let pulses = 0\nlet pulse = timer(duration: 10 ms, async: true, repeat: true) {\n  pulses += 1\n}\n";

/** The clock host's Playroom as the session host it is. */
function sessionHostOf(player: ClockHost): SessionHost {
  const host: object = player.host;
  // EVIDENCE: fixture: `mountClockHost` makes its Playroom with the real `usePlayerSession`, whose host has these members.
  return host as SessionHost;
}

/** Development time over `player`'s Playroom, with what it logs. */
function timeOf(player: ClockHost) {
  const logged: string[] = [];
  const host = sessionHostOf(player);
  const time = player.scope.run(() =>
    useDevelopmentTime(host, { autoSkip: false }, (text) => logged.push(text)),
  )!;
  return { time, logged };
}

/** Ticks the mocked timers on until `done`, a task at a time; `performance.now()` moves on as it is read. */
async function until(context: TestContext, done: () => boolean, label: string) {
  for (let task = 0; !done(); task += 1) {
    assert.ok(task < 5_000, label);
    context.mock.timers.tick(1);
    await settle();
  }
}

/** Whether `promise` has settled, read as it goes; the caller still awaits `promise` for its outcome. */
function settledFlag(promise: Promise<unknown>) {
  const flag = { done: false };
  void promise.then(
    () => (flag.done = true),
    () => (flag.done = true),
  );
  return flag;
}

/** The ops the host received from `from` on. */
const opsFrom = (player: ClockHost, from: number) => player.posts.slice(from).map(({ op }) => op);

test("while a jump steps, the clock's own wake-up observes nothing; after it, the clock wakes again", async (context) => {
  const player = await mountClockHost(context, `${PULSES}wait 600 s\nexit`);
  const { time, logged } = timeOf(player);
  player.gate.hold("stepTime");
  const jump = time.advanceBy(1_000);
  const jumped = settledFlag(jump);
  await settle();
  const from = player.posts.length;
  assert.equal(player.posts.at(-1)?.op, "stepTime", "the first step waits for its reply");
  // The timer's next round comes due in real time while that reply waits, as on a slow page.
  player.elapse(50);
  context.mock.timers.tick(50);
  await settle();
  assert.deepEqual(opsFrom(player, from), [], "nothing of the clock's own between two steps");
  player.gate.release();
  await until(context, () => jumped.done, "the jump ends");
  await jump;
  assert.deepEqual(logged, ["⏩ 1 s skipped"]);
  const after = player.posts.length;
  player.elapse(50);
  context.mock.timers.tick(50);
  await settle();
  assert.ok(
    opsFrom(player, after).some((op) => op === "observeTime" || op === "beginCatchUp"),
    "the clock's wake-up observes after the jump",
  );
});

test("the creator's own press while a jump steps ends the jump early", async (context) => {
  const wire = replies();
  const { player, time, logged } = await mount(
    context,
    `${PULSES}let stop = showPermanentButton "Stop" {\n  say "stopped", instant\n}\nwait 600 s\nexit`,
    { autoSkip: false },
    undefined,
    { delayMs: 5, wrapPort: wire.wrapPort },
  );
  const fromMs = player.session.value!.state.observedSessionTimeMs;
  const held = wire.hold("stepTime");
  const jumped = time.advanceBy(1_000);
  const deliver = await held;
  // The press waits in the session's queue behind the first step.
  const pressed = player.pressPermanentButton(1);
  await new Promise((resolve) => setTimeout(resolve, 20));
  deliver();
  await Promise.all([jumped, pressed]);
  assert.deepEqual(said(player.session.value!), ["stopped"]);
  assert.ok(player.session.value!.state.observedSessionTimeMs < fromMs + 1_000);
  assert.equal(logged.length, 1);
  assert.notEqual(logged[0], "⏩ 1 s skipped");
});

/** Script storage in memory, each write of which `write` answers. */
const storageOf = (write: () => Promise<void> = async () => {}): ScriptStorageProvider => ({
  scope: "test",
  load: async () => [],
  write,
  replace: async () => {},
  clear: async () => {},
});

test(
  "a jump through saves steps only once the host answered each, the clock running meanwhile",
  { timeout: 30_000 },
  async (context) => {
    // A save the jump meets, which the host answers a task after the clock's own publication.
    {
      let answer = () => {};
      let writing = false;
      const wire = replies();
      const { player, time } = await mount(
        context,
        'timer async 1001 ms { say "beat", instant }\nwait 1 s\nsave 1 as "seen"\nsay "saved", instant\nwait 6 s\nsay "due", instant\nwait 30 s\nexit',
        { autoSkip: false },
        storageOf(
          () =>
            new Promise<void>((resolve) => {
              writing = true;
              answer = resolve;
            }),
        ),
        { wrapPort: wire.wrapPort },
      );
      // The clock's own observation reaches the timer's round (its block waits for the save) while the save is stored: the
      // jump takes no step for that publication, and the host answers a task later.
      let stepsMeanwhile: string[] | null = null;
      const stop = watch(
        player.session,
        (session) => {
          if (!writing || session === null || session.state.observedSessionTimeMs < 1_001) return;
          writing = false;
          const from = wire.posts.length;
          setImmediate(() => {
            stepsMeanwhile = wire.ops(from).filter((op) => op === "stepTime");
            answer();
          });
        },
        { flush: "sync" },
      );
      context.after(stop);
      const fromMs = player.session.value!.state.observedSessionTimeMs;
      await time.advanceBy(10_000);
      assert.deepEqual(
        stepsMeanwhile,
        [],
        "no step between the clock's publication and the answer",
      );
      const answered = wire.ops().indexOf("completeStorageWrite");
      assert.deepEqual(
        wire
          .ops()
          .slice(0, answered)
          .filter((op) => op === "stepTime"),
        ["stepTime"],
        "the step that reaches the save is the last before its answer",
      );
      assert.deepEqual(said(player.session.value!), ["beat", "saved", "due"]);
      assert.ok(player.session.value!.state.observedSessionTimeMs >= fromMs + 10_000);
    }
    // A jump pressed while a save is stored.
    {
      let answer = () => {};
      // A step before the answer is held, so the jump cannot run on without one.
      const wire = replies();
      const { player, time } = await mount(
        context,
        'save 1 as "seen"\nwait 6 s\nsay "due", instant\nwait 60 s\nexit',
        { autoSkip: false },
        storageOf(() => new Promise<void>((resolve) => (answer = resolve))),
        { wrapPort: wire.wrapPort },
      );
      const held = wire.hold("stepTime");
      const jumped = time.advanceBy(10_000);
      await new Promise((resolve) => setTimeout(resolve, 20));
      assert.deepEqual(
        wire.ops().filter((op) => op === "stepTime"),
        [],
        "no step while the save is stored",
      );
      answer();
      (await held)();
      await jumped;
      assert.deepEqual(said(player.session.value!), ["due"]);
      assert.ok(player.session.value!.state.observedSessionTimeMs >= 10_000);
    }
    // Several saves across a timer (the first final review's A): it says first, as without the jump.
    {
      const { player, time } = await mount(
        context,
        'timer async 1150 ms { say "beat", instant }\nwait 1 s\nsave 1 as "old"\nsave 2 as "next"\nsave 3 as "third"\nsave 4 as "fourth"\nsay "done", instant\nwait 100 s\nexit',
        { autoSkip: false },
        storageOf(),
        { delayMs: 60 },
      );
      const fromMs = player.session.value!.state.observedSessionTimeMs;
      await time.advanceBy(10_000);
      assert.deepEqual(said(player.session.value!), ["beat", "done"]);
      assert.ok(player.session.value!.state.observedSessionTimeMs >= fromMs + 10_000);
    }
  },
);

test("a jump goes on past a media load the Playroom reports while it steps (#6588)", async (context) => {
  const wire = replies();
  const { player, time, logged } = await mount(
    context,
    'wait 1 s\nplayAudio async "voice.mp3"\nwait 5 s\nsay "due", instant\nwait 60 s\nexit',
    { autoSkip: false },
    undefined,
    // A step's reply takes longer than a task's time: the jump yields after each step.
    { delayMs: 20, wrapPort: wire.wrapPort },
  );
  const fromMs = player.session.value!.state.observedSessionTimeMs;
  await time.advanceBy(10_000);
  const ops = wire.ops();
  const reported = ops.indexOf("reportMediaLoad");
  assert.ok(
    reported >= 0 && ops.indexOf("stepTime", reported) > reported,
    "a step follows the load's report",
  );
  assert.deepEqual(said(player.session.value!), ["due"]);
  assert.ok(player.session.value!.state.observedSessionTimeMs >= fromMs + 10_000);
  assert.equal(logged.length, 1);
});

test("a jump whose Debug panel goes away sends no further step", async (context) => {
  const wire = replies();
  let posted = () => {};
  const { player } = await mount(
    context,
    `${PULSES}wait 600 s\nexit`,
    { autoSkip: false },
    undefined,
    {
      delayMs: 2,
      wrapPort: (port) => {
        const wrapped = wire.wrapPort(port);
        return { ...wrapped, post: (message) => (wrapped.post(message), posted()) };
      },
    },
  );
  // A second panel's time controls over the same session, retired while its jump's first batch steps.
  const panel = effectScope();
  const time = panel.run(() => useDevelopmentTime(player, { autoSkip: false }, () => {}))!;
  let retiredAt = -1;
  posted = () => {
    if (retiredAt >= 0 || wire.ops().filter((op) => op === "stepTime").length < 2) return;
    retiredAt = wire.posts.length;
    panel.stop();
  };
  await time.advanceBy(10_000);
  assert.deepEqual(
    wire.ops(retiredAt).filter((op) => op === "stepTime"),
    [],
  );
});

test("a jump whose connection is lost while it steps ends with what it reached", async (context) => {
  pageBrowser(context);
  const forms = formsOf(`${PULSES}wait 600 s\nexit`);
  const wire = replies();
  const { player, debug, lose } = await page(context, stores(), forms.debug, true, forms.release, {
    wire,
  });
  await player.activate();
  const held = wire.hold("stepTime");
  const jumped = debug.time.value!.advanceBy(10_000);
  const deliver = await held;
  lose();
  deliver();
  await jumped;
});

test("a jump ends at a link the Playroom opens by itself until its attempt ran, which it shows, before what follows it (#6600)", async (context) => {
  const real = performance.now.bind(performance);
  let lateMs = 0;
  context.mock.method(performance, "now", () => real() + lateMs);
  // Also where a save's answer, in a later batch, is what first shows the link, and where the jump's own opening
  // observation is what first asks for it: 1.5 s pass, unobserved, before the press.
  for (const [late, before] of [
    [0, ""],
    [0, 'save 1 as "before"\n'],
    [1_500, ""],
  ] as const) {
    const { player, time, logged } = await mount(
      context,
      `timer async 2 s { say "two", instant }\ntimer async 5 s { say "due", instant }\nwait 1 s\n${before}openUrl("https://example.com")\nsay "tab", instant\nwait 100 s\nexit`,
      { autoSkip: false },
      storageOf(),
      { delayMs: 2 },
    );
    // The Playroom accepts the link as it shows, and its attempt waits a frame, which the jump does not pass.
    offerLinks(context, player);
    lateMs += late;
    await time.advanceBy(10_000);
    const shown = player.session.value!;
    assert.equal(
      playerRuntimeUrlRequest(shown)?.atOnce,
      true,
      `the link's request shows: ${before}`,
    );
    assert.deepEqual(
      [said(shown), shown.state.observedSessionTimeMs < 2_000, logged.length <= 1],
      [[], true, true],
    );
  }
  // A link the Playroom tried, which shows again after a block, never ends a jump, also where the block came between
  // the attempt's acceptance and its run, which drops it (#6622); one it never tried does. It tries each link once.
  for (const [tried, blockMs, tabs] of [
    [true, 1_000, 1],
    [true, 10, 0],
    [false, 1_000, 0],
  ] as const) {
    const { player, time } = await mount(
      context,
      `timer async 3 s { say "three", instant }\ntimer async 6 s { say "six", instant }\ntimer async ${blockMs} ms { wait 1 s }\nopenUrl("https://example.com")\nsay "tab", instant\nwait 180 s\nexit`,
      { autoSkip: false },
      undefined,
      { delayMs: 15 },
    );
    const opened = tried ? offerLinks(context, player) : () => 0;
    if (tried) await new Promise((resolve) => setTimeout(resolve, 400));
    // The block holds the foreground when the jump is pressed: 1.5 s on for the block at 1 s.
    if (blockMs === 1_000) lateMs += 1_500;
    await player.observe();
    const fromMs = player.session.value!.state.observedSessionTimeMs;
    await time.advanceBy(10_000);
    const shown = player.session.value!;
    assert.deepEqual(
      [said(shown), shown.state.observedSessionTimeMs >= fromMs + 10_000, opened()],
      tried ? [["three", "six"], true, tabs] : [[], false, tabs],
      `tried: ${tried}, the block at ${blockMs} ms`,
    );
  }
});

test("the creator's answer to a lock dialog that shows while a jump steps ends the jump", async (context) => {
  const wire = replies();
  const { player, time, logged } = await mount(
    context,
    `${PULSES}wait 1 s\nlet locked = encryptText("text", password: true, publicKey: false, timeLock: false)\nsay "answered", instant\nwait 5 s\nsay "due", instant\nwait 100 s\nsave locked as "last"\nexit`,
    { autoSkip: false },
    storageOf(),
    // Slow replies keep the jump stepping while the lock service works out the creator's answer.
    { delayMs: 5, wrapPort: wire.wrapPort },
  );
  const fromMs = player.session.value!.state.observedSessionTimeMs;
  // The dialog shows at a publication of the jump, and the creator answers it while the jump steps on.
  const stop = watch(player.lock.dialog, (dialog) => {
    if (dialog === null || dialog.busy) return;
    stop();
    player.lock.submit({ password: "fixture words", timeLockMs: null });
  });
  context.after(stop);
  await time.advanceBy(10_000);
  const ops = wire.ops();
  const answered = ops.indexOf("answerLock");
  assert.ok(answered >= 0, "the creator answered the dialog");
  assert.deepEqual(
    ops.slice(answered).filter((op) => op === "stepTime"),
    [],
    "no step after it",
  );
  assert.ok(player.session.value!.state.observedSessionTimeMs < fromMs + 10_000);
  assert.equal(logged.length, 1);
});

/** A Debug page of `source` with Choose outcomes on and its session started, its scene clock moved by the test. */
async function choosing(context: TestContext, source: string) {
  const shown = pageBrowser(context);
  const clock = sceneClock(context);
  const forms = formsOf(source);
  const wire = replies();
  const mounted = await page(context, stores(), forms.debug, true, forms.release, { wire });
  const { player, debug } = mounted;
  await untilHost(
    () => debug.random.value?.available.value === true,
    "Choose outcomes is offered",
    "host",
  );
  debug.random.value!.enabled.value = true;
  await player.activate();
  /** Picks Natural for each draw the page shows until `jumped` ends; how many it picked. */
  const pickEach = async (jumped: Promise<void>) => {
    const done = settledFlag(jumped);
    let picks = 0;
    for (;;) {
      await untilHost(
        () => done.done || player.randomDraw.value !== null,
        "the jump shows each draw",
        "host",
      );
      if (done.done) break;
      await player.resolveRandomDraw(player.randomDraw.value!.drawId, "natural");
      picks += 1;
    }
    await jumped;
    return picks;
  };
  return { ...mounted, shown, clock, wire, pickEach };
}

test("a jump waits at a draw for its pick, also where the draw has a statement mark, and goes on after it", async (context) => {
  const { player, debug, pickEach } = await choosing(
    context,
    'wait 1 s\nlet roll = randomInteger(1..=6)\nwait 4 s\nsay "due", instant\nwait 100 s\nsave roll as "last"\nexit',
  );
  assert.equal(await pickEach(debug.time.value!.advanceBy(10_000)), 1);
  assert.deepEqual(says(player), ["due"]);
  assert.ok(player.session.value!.state.observedSessionTimeMs >= 10_000);
});

test("a jump pressed while the clock's observation reaches a draw shows that draw, and each later one (#6574)", async (context) => {
  // Skip event has no target there, as the next round waits for its draw: it shows the draw and ends.
  for (const press of ["+1 min", "Skip event"] as const) {
    const { player, debug, shown, clock, wire, pickEach, bridge } = await choosing(
      context,
      'let pulse = timer(duration: (2..=4) s, async: true, repeat: true) {\n  say "pulse", instant\n}\nwait 600 s\nsave 1 as "end"\nexit',
    );
    await untilHost(() => player.randomDraw.value !== null, "the first round's draw", "host");
    await player.resolveRandomDraw(player.randomDraw.value!.drawId, "natural");
    // The first round comes due, and the clock's observation of it waits for its reply while the jump is pressed.
    const held = wire.hold("observeTime");
    clock.advance(4_000);
    shown.show();
    const release = await held;
    const time = debug.time.value!;
    const jumped = press === "Skip event" ? time.skip() : time.advanceBy(60_000);
    release();
    if (press === "Skip event") {
      await jumped;
      const held = bridge.latest(player.session.value!)?.state.randomDraw;
      assert.ok(held, "the store holds a draw");
      assert.equal(
        player.randomDraw.value?.drawId,
        held.drawId,
        "the page shows the draw the store holds",
      );
      continue;
    }
    assert.ok((await pickEach(jumped)) > 0);
    assert.ok(player.session.value!.state.observedSessionTimeMs >= 64_000);
  }
});
