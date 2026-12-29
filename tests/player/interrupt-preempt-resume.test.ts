import assert from "node:assert/strict";
import baseTest from "node:test";

import {
  observePlayerRuntimeTime,
  type PlayerEvent,
  type PlayerRuntimeSession,
} from "../../player/runtime/runtime-adapter.js";
import type { GeneratedPlayerRunner, HeldBuild } from "../../player/runtime/generated-runner.js";
import {
  playerRuntimeAwaitsHost,
  playerRuntimeDeadlines,
  playerRuntimeTimers,
} from "../../player/runtime/runtime-view.js";
import type { RuntimeForegroundActionSnapshot } from "../../src/runtime/actions/model.js";
import { runtimeTimedWork, type FreshRuntimeOptions } from "../../src/playback.js";
import { generatedRunner, generatedStart, saveOf } from "../helpers/player/generated-builds.js";
import { servedPlay } from "../helpers/player/served-play.js";
import { skipping } from "../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

/*
 * Preempt and resume (owner decision on #829, 2026-10-11): while a timer, media, or button block runs, everything the
 * main path waits on stands still, and after a normal return it continues with its remaining time. Asynchronous timers
 * and media keep running, and a wait for media to end ends with the media. Each block below starts at 1 s and runs
 * for 2 s, so a 3-s wait that it interrupts ends at 5 s instead of 3 s.
 */

const BLOCK = "timer async 1 s {\n  wait 2 s\n}";

/** A generated session at the default reading speed, driven by time observations, media reports, and clicks. */
class Story {
  readonly held: HeldBuild;
  runner: GeneratedPlayerRunner;
  readonly events: PlayerEvent[];

  private constructor(
    held: HeldBuild,
    runner: GeneratedPlayerRunner,
    events: readonly PlayerEvent[],
  ) {
    this.held = held;
    this.runner = runner;
    this.events = [...events];
  }

  /** A session of `source` after its first run. */
  static async of(
    source: string,
    options: Pick<FreshRuntimeOptions, "persistentScriptStorage" | "wallClockMs"> = {},
  ): Promise<Story> {
    const { held, runner, events } = await generatedRunner(source, options);
    return new Story(held, runner, events);
  }

  get view() {
    return this.runner.view();
  }

  #run(): void {
    this.events.push(...this.runner.run().events);
  }

  /** Observes `nowMs`, with the playback progress of each `[mediaId, progressMs]`. */
  at(nowMs: number, ...progress: readonly (readonly [number, number])[]): this {
    const reports = progress.map(([mediaId, progressMs]) => {
      const media = this.view.backgroundActions.find(
        (action) => action.kind === "media" && action.media.mediaId === mediaId,
      );
      const segment = media?.kind === "media" ? media.media.segment : 0;
      return { mediaId, segment, progressMs };
    });
    const observed = this.runner.observeTime(nowMs, reports);
    assert.equal(observed.outcome.kind, "observed");
    this.events.push(...observed.events);
    this.#run();
    return this;
  }

  load(mediaId: number, durationMs: number): this {
    const loaded = this.runner.reportMediaLoad(mediaId, { kind: "loaded", durationMs });
    assert.equal(loaded.outcome.kind, "accepted");
    this.events.push(...loaded.events);
    this.#run();
    return this;
  }

  press(buttonId: number): string {
    const pressed = this.runner.pressPermanentButton(buttonId);
    this.events.push(...pressed.events);
    this.#run();
    return pressed.outcome.kind;
  }

  said(): string[] {
    return this.events.flatMap((event) => (event.kind === "say" ? [event.text] : []));
  }
}

/** The foreground actions a main path waits on with three seconds of time, each followed by "Done.". */
const WAITS = [
  "wait 3 s",
  "timer 3 s",
  'say "Read this.", 3 s',
  'let elapsed = showButton "Go", timeout: 3 s',
  'let answers = askForm fields: { n: { type: "integer", value: 1 } }, timeout: 3 s, onTimeout: "submit"',
];

test("an interrupted wait, blocking timer, reading time, and showButton or askForm timeout stand still during the block", async () => {
  for (const wait of WAITS) {
    const story = await Story.of(`${BLOCK}\n${wait}\nsay "Done.", instant\nexit`);
    const waiting = story.view.foregroundAction;
    story.at(1_000);
    // The block waits; the interrupted action is inert and keeps its two remaining seconds.
    const blockWait = story.view.foregroundAction;
    assert.equal(blockWait?.kind, "delay", wait);
    assert.notEqual(blockWait?.actionId, waiting?.actionId, wait);
    story.at(3_000);
    const resumed = story.view.foregroundAction;
    assert.equal(resumed?.actionId, waiting?.actionId, wait);
    if (resumed?.kind === "interaction") assert.equal(resumed.pausedMs, 2_000, wait);
    else
      assert.equal(
        resumed?.kind === "delay" || resumed?.kind === "chatPacingGate" ? resumed.deadlineMs : null,
        5_000,
        wait,
      );
    story.at(4_999);
    assert.notEqual(story.said().at(-1), "Done.", wait);
    story.at(5_000);
    assert.equal(story.said().at(-1), "Done.", wait);
    assert.equal(story.view.status, "halted", wait);
  }
});

test("a button's elapsed time leaves out the time a block interrupted it", async () => {
  const story = await Story.of(
    `${BLOCK}\nlet elapsed = showButton "Go"\nsay "\${elapsed}", instant\nexit`,
  );
  story.at(1_000).at(3_000).at(4_000);
  const button = story.view.foregroundAction;
  assert.equal(button?.kind, "interaction");
  const activated = story.runner.completeAction({
    actionId: button!.actionId,
    actionKind: "interaction",
    interactionKind: "button",
    payload: { kind: "activate" },
  });
  assert.equal(activated.outcome.kind, "completed");
  story.at(4_000);
  // Shown at 0 s and pressed at 4 s, of which 2 s were the block's.
  assert.deepEqual(story.said(), ["2 seconds"]);
});

test("a message in a block holds the return to an interrupted question for its reading time", async () => {
  for (const [pacing, returnsAtMs] of [
    ["2 s", 3_000],
    ["instant", 1_000],
  ] as const) {
    const story = await Story.of(
      [
        'showPermanentButton "Hint" {',
        `  say "Try the red one.", ${pacing}`,
        "}",
        'let name = askText "Name?"',
        "exit",
      ].join("\n"),
    );
    story.at(1_000);
    assert.equal(story.press(1), "pressed", pacing);
    assert.deepEqual(story.said(), ["Name?", "Try the red one."], pacing);
    if (returnsAtMs > 1_000) {
      story.at(returnsAtMs - 1);
      assert.equal(story.view.foregroundAction?.kind, "chatPacingGate", pacing);
      story.at(returnsAtMs);
    }
    const field = story.view.foregroundAction;
    assert.equal(field?.kind, "interaction", pacing);
    assert.equal(
      field?.kind === "interaction" ? field.pausedMs : null,
      returnsAtMs > 1_000 ? 2_000 : undefined,
      pacing,
    );
  }
});

test("a goto or exit in a block cancels the interrupted action of each kind", async () => {
  for (const wait of WAITS) {
    for (const leave of ["goto away", "exit"]) {
      const story = await Story.of(
        [
          `timer async 1 s {\n  ${leave}\n}`,
          wait,
          'say "Done.", instant',
          "exit",
          // Only the goto leads to the label.
          ...(leave === "exit" ? [] : ["label away", 'say "Away.", instant', "exit"]),
        ].join("\n"),
      );
      const before = story.said();
      story.at(1_000).at(10_000);
      assert.deepEqual(
        story.said(),
        [...before, ...(leave === "exit" ? [] : ["Away."])],
        `${leave}: ${wait}`,
      );
      assert.equal(story.view.status, "halted", `${leave}: ${wait}`);
    }
  }
});

test("asynchronous timers keep running during a block, and their blocks run after it", async () => {
  const story = await Story.of(
    ['let t = timer async 2 s { say "Async.", instant }', BLOCK, "wait 10 s", "exit"].join("\n"),
  );
  story.at(1_000).at(2_000);
  // The block's own timer finished at 1 s; the async timer finished on time at 2 s, and its block waits.
  assert.deepEqual(
    story.events.flatMap((event) =>
      event.kind === "actionCompleted" && event.settlement.actionKind === "timer"
        ? [event.settlement.completedAtMs]
        : [],
    ),
    [1_000, 2_000],
  );
  assert.deepEqual(story.said(), []);
  story.at(3_000);
  assert.deepEqual(story.said(), ["Async."]);
});

test("a wait for media to end ends with its media, also while a block runs", async () => {
  const story = await Story.of(
    [
      "timer async 1 s {",
      "  wait 5 s",
      "}",
      'playAudio "sounds/bell.mp3"',
      'say "After the bell.", instant',
      "exit",
    ].join("\n"),
  );
  story.load(1, 3_000).at(1_000, [1, 1_000]);
  assert.equal(story.view.foregroundAction?.kind, "delay");
  // The bell ends at 3 s during the block; the main path goes on as soon as the block returns.
  story.at(3_000, [1, 3_000]);
  assert.deepEqual(story.said(), []);
  story.at(6_000);
  assert.deepEqual(story.said(), ["After the bell."]);
  assert.equal(story.view.status, "halted");
});

test("a block that interrupted a waiting action plays on to the end, through a save at each wait", async () => {
  for (const wait of [...WAITS, 'playAudio "sounds/bell.mp3"']) {
    const { runner, events } = await servedPlay(
      [
        "timer async 1 s {",
        '  say "Ping.", 1 s',
        "  wait 1 s",
        "}",
        wait,
        'say "Done.", instant',
        "exit",
      ].join("\n"),
      { mediaDurationMs: 4_000 },
    );
    const said = events.flatMap((event) => (event.kind === "say" ? [event.text] : []));
    assert.deepEqual(
      said,
      [...(wait.startsWith("say") ? ["Read this."] : []), "Ping.", "Done."],
      wait,
    );
    // The block holds a waiting action from 1 s to 3 s; the bell plays on, to its end at 4 s.
    assert.equal(runner.view().currentSessionTimeMs, wait.startsWith("play") ? 4_000 : 5_000, wait);
  }
});

function observe(session: PlayerRuntimeSession, atMs: number): PlayerRuntimeSession {
  const observed = observePlayerRuntimeTime(session, atMs);
  assert.equal(observed.outcome.kind, "observed");
  return observed.session;
}

test("the Playroom shows an interrupted blocking timer standing still and schedules no observation for it", async () => {
  let session = observe((await generatedStart(`${BLOCK}\ntimer 3 s\nexit`)).session, 1_000);
  const remaining = (atMs: number) =>
    playerRuntimeTimers(session.state, atMs).map((timer) => timer.remainingSeconds);
  assert.deepEqual(remaining(1_000), [2]);
  assert.deepEqual(remaining(2_500), [2]);
  // Only the block's own wait is due; the timer stands still.
  assert.deepEqual(playerRuntimeDeadlines(session.state), [3_000]);
  session = observe(session, 3_000);
  assert.deepEqual(remaining(3_000), [2]);
  assert.deepEqual(remaining(4_000), [1]);
  assert.deepEqual(playerRuntimeDeadlines(session.state), [5_000]);
});

/**
 * How a Playroom lets a block run on, for each source of a block that waits 2 s: a timer's and a media cue's block is due
 * at 1 s, and a button's when the Playroom clicks it on observing `atMs`.
 */
const BLOCK_SOURCES = [
  {
    name: "timer",
    block: BLOCK,
    start: (story: Story) => story,
    at: (story: Story, atMs: number) => story.at(atMs),
    due: (story: Story, atMs: number) => story.at(atMs),
    dueAtMs: () => 1_000,
  },
  {
    name: "media cue",
    block: 'let music = playAudio async "music.mp3" {\n  at 1 s {\n    wait 2 s\n  }\n}',
    start: (story: Story) => story.load(1, 60_000),
    at: (story: Story, atMs: number) => story.at(atMs, [1, atMs]),
    due: (story: Story, atMs: number) => story.at(atMs, [1, atMs]),
    dueAtMs: () => 1_000,
  },
  {
    name: "permanent button",
    block: 'showPermanentButton "Hint" {\n  wait 2 s\n}',
    start: (story: Story) => story,
    at: (story: Story, atMs: number) => story.at(atMs),
    due: (story: Story, atMs: number) => {
      assert.equal(story.at(atMs).press(1), "pressed");
      return story;
    },
    dueAtMs: (atMs: number) => atMs,
  },
] as const;

/**
 * Statements that make the main path wait on a foreground action of each kind, keyed by kind so that a new kind needs
 * its rows. Each row gives the deadline at which time settles or times out the action, or `null`, and whether the
 * action waits for the host alone, so that a Playroom's time jump stops at it. A block interrupts the action, which then
 * resumes as it was with `resumesWith` changed, or the action is a host step that the block waits for until the Playroom
 * settles it with `settledBy`; meanwhile scene time stands at the block's due time if the step `holdsCatchUp` (owner
 * decision on #829, 2026-10-11, and the host steps in docs/runtime/TIME-AND-MEDIA.md).
 */
const FOREGROUND_ROWS: {
  readonly [K in RuntimeForegroundActionSnapshot["kind"]]: readonly (
    | {
        readonly source: string;
        readonly deadlineMs: number | null;
        readonly awaitsHost: boolean;
        readonly resumesWith: Readonly<Record<string, number>>;
      }
    | {
        readonly source: string;
        readonly deadlineMs: number | null;
        readonly awaitsHost: boolean;
        readonly holdsCatchUp: boolean;
        readonly settledBy: Readonly<Record<string, string>>;
      }
  )[];
} = {
  // A wait and a reading time keep the time they had left.
  delay: [
    {
      source: "wait 3 s",
      deadlineMs: 3_000,
      awaitsHost: false,
      resumesWith: { createdAtMs: 2_000, deadlineMs: 5_000 },
    },
  ],
  chatPacingGate: [
    {
      source: 'say "Read this.", 3 s',
      deadlineMs: 3_000,
      awaitsHost: false,
      resumesWith: { createdAtMs: 2_000, deadlineMs: 5_000 },
    },
  ],
  // An interaction leaves out the time it stood still; a password field is shown anew too.
  interaction: [
    {
      source: 'let name = askText "Name?"',
      deadlineMs: null,
      awaitsHost: false,
      resumesWith: { pausedMs: 2_000 },
    },
    {
      source: 'let elapsed = showButton "Go", timeout: 3 s',
      deadlineMs: 3_000,
      awaitsHost: false,
      resumesWith: { pausedMs: 2_000 },
    },
    {
      source: 'let code = askPassword "Code?"',
      deadlineMs: null,
      awaitsHost: false,
      resumesWith: { pausedMs: 2_000, resumes: 1 },
    },
  ],
  // A media wait is not timed.
  mediaPlayback: [
    { source: 'playAudio "sounds/bell.mp3"', deadlineMs: null, awaitsHost: false, resumesWith: {} },
  ],
  // A lock's dialog asks again; its work step is a host step.
  lock: [
    {
      source: 'let locked = encryptText("x")',
      deadlineMs: null,
      awaitsHost: false,
      resumesWith: { resumes: 1 },
    },
    {
      source: 'let locked = encryptText("x", password: "p", publicKey: false, timeLock: false)',
      deadlineMs: null,
      awaitsHost: true,
      holdsCatchUp: false,
      settledBy: { kind: "locked", text: "AAAA" },
    },
  ],
  // A block may read the value a write stored, so it runs at its due time once the host acknowledged the write.
  storageWrite: [
    {
      source: 'save 2 as "k"',
      deadlineMs: null,
      awaitsHost: true,
      holdsCatchUp: true,
      settledBy: { kind: "stored" },
    },
  ],
  capture: [
    {
      source: "let photo = takePhoto()",
      deadlineMs: null,
      awaitsHost: true,
      holdsCatchUp: false,
      settledBy: { kind: "unavailable", reason: "denied" },
    },
  ],
  fileStore: [
    {
      source: 'let file = fileFromBase64("YWJj", default: null)',
      deadlineMs: null,
      awaitsHost: true,
      holdsCatchUp: false,
      settledBy: { kind: "failed" },
    },
  ],
};

test("a block from each source interrupts each foreground action that is no host step, and waits for a host step", async () => {
  /** The deadline of the main path's action as timed work, or `null`, and whether a Playroom's time jump waits. */
  const timing = (story: Story, actionId: number) => {
    const { view } = story;
    const work = runtimeTimedWork(view).find((candidate) => candidate.actionId === actionId);
    return { deadlineMs: work?.deadlineMs ?? null, awaitsHost: playerRuntimeAwaitsHost(view) };
  };
  for (const source of BLOCK_SOURCES) {
    for (const [kind, rows] of Object.entries(FOREGROUND_ROWS)) {
      for (const row of rows) {
        const name = `${source.name} block during ${row.source}`;
        const story = source.start(
          await Story.of(`${source.block}\n${row.source}\nsay "Done.", instant\nexit`, {
            persistentScriptStorage: true,
            wallClockMs: Date.UTC(2026, 9, 14, 12, 0, 0),
          }),
        );
        const waiting = story.view.foregroundAction!;
        assert.equal(waiting.kind, kind, name);
        if (waiting.kind === "lock")
          assert.equal(waiting.phase, "resumesWith" in row ? "ask" : "work", name);
        assert.deepEqual(
          timing(story, waiting.actionId),
          { deadlineMs: row.deadlineMs, awaitsHost: row.awaitsHost },
          name,
        );
        // A host step is observed late, at 1.5 s, so that a step that holds catch-up keeps scene time behind.
        const observedMs = "resumesWith" in row ? 1_000 : 1_500;
        source.due(story, observedMs);
        // The state at the block's due time saves as it is, an interrupted action and a waiting block alike.
        const save = saveOf(story.runner);
        story.runner = story.held.restore(save);
        assert.equal(saveOf(story.runner), save, name);
        const completion = (payload: Readonly<Record<string, string>>) =>
          story.runner.completeAction({
            actionId: waiting.actionId,
            actionKind: waiting.kind,
            ...(waiting.kind === "interaction" ? { interactionKind: waiting.interactionKind } : {}),
            payload,
          });
        if ("resumesWith" in row) {
          // The block runs; the interrupted action is inert until it returns.
          assert.equal(story.view.foregroundAction?.kind, "delay", name);
          assert.equal(
            story.view.interruptions[0]?.suspendedAction?.actionId,
            waiting.actionId,
            name,
          );
          assert.equal(completion({ kind: "skip" }).outcome.kind, "suspendedAction", name);
          source.at(story, 3_000);
          assert.deepEqual(story.view.foregroundAction, { ...waiting, ...row.resumesWith }, name);
        } else {
          // The block waits until the host step settles, and then runs at once.
          assert.equal(story.view.interruptions.length, 0, name);
          assert.equal(story.view.queuedBlocks, 1, name);
          assert.deepEqual(story.view.foregroundAction, waiting, name);
          assert.equal(
            story.view.currentSessionTimeMs,
            row.holdsCatchUp ? source.dueAtMs(observedMs) : observedMs,
            name,
          );
          const settled = completion(row.settledBy);
          assert.equal(settled.outcome.kind, "completed", name);
          source.at(story, observedMs);
          // The block runs and interrupts nothing.
          assert.equal(story.view.foregroundAction?.kind, "delay", name);
          assert.equal(story.view.interruptions.length, 1, name);
          assert.equal(story.view.interruptions[0]!.suspendedAction, null, name);
          source.at(story, 4_000);
          assert.equal(story.said().at(-1), "Done.", name);
        }
      }
    }
  }
});
