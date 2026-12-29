import assert from "node:assert/strict";
import baseTest from "node:test";

import {
  createFreshGeneratedSession,
  type GeneratedEvent,
  type GeneratedRuntimeSession,
  restoreGeneratedSession,
} from "../../../src/runtime/chain/session.js";
import { generated } from "./timer-play.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// A permanent button's click behind a storage write that holds catch-up (#3708): taken at the observed time, its block
// queued once the scene reaches that time, after the work due by then (docs/runtime/TIME-AND-MEDIA.md, Permanent
// buttons). Each play runs on generated code; one representative play also restored at every stop and forked. The
// says, the presses' outcomes and the ending are stated from the design.

/** A host operation on `session`: its outcome's kind and events. */
type Step = (session: GeneratedRuntimeSession) => {
  readonly outcome: { readonly kind: string };
  readonly events: readonly GeneratedEvent[];
};

const observe =
  (nowMs: number): Step =>
  (session) =>
    session.observeTime(nowMs, []);
/** An observation that reports medium 1, loaded at 0, at `nowMs` into its playback segment. */
const observeAudio =
  (nowMs: number): Step =>
  (session) => {
    const media = session.view().backgroundActions.find((action) => action.kind === "media");
    assert.ok(media?.kind === "media");
    return session.observeTime(nowMs, [
      { mediaId: 1, segment: media.media.segment, progressMs: nowMs },
    ]);
  };
const loadAudio: Step = (session) => session.reportMediaLoad(1, { kind: "loaded", durationMs: 7 });
/** The steps that press a button, whose outcomes a play counts. */
const PRESSES = new WeakSet<Step>();
const press = (buttonId: number): Step => {
  const step: Step = (session) => session.pressPermanentButton(buttonId);
  PRESSES.add(step);
  return step;
};
const acknowledge: Step = (session) =>
  session.completeAction({
    actionId: session.view().foregroundAction!.actionId,
    actionKind: "storageWrite",
    payload: { kind: "stored" },
  });

/** A at 100 queues its block behind the write, which holds the scene there; B at 101 is admitted. */
const HELD: readonly Step[] = [observe(100), press(1), observe(101), press(2)];

const block = (name: string, lines: readonly string[] = [`say "${name}", instant`]) =>
  [`let ${name} = showPermanentButton "${name}" {`, ...lines.map((line) => `  ${line}`), "}"].join(
    "\n",
  );

/** Buttons a, b and c, `before` the write, then the write, and `after` it. */
function script({
  blocks = {},
  before = [],
  after = ['say "back", instant', "wait 1 s"],
}: {
  readonly blocks?: Readonly<Record<string, readonly string[]>>;
  readonly before?: readonly string[];
  readonly after?: readonly string[];
}) {
  return [
    ...["a", "b", "c"].map((name) => block(name, blocks[name])),
    ...before,
    'save 1 as "seen"',
    ...after,
    "exit",
  ].join("\n");
}

/** Plain play, and the restore and fork at each stop that one representative case also takes. */
const PLAIN = { plain: {} } as const;
const WAYS = {
  plain: {},
  restored: { restoreAtStops: true },
  forked: { forkAtStops: true },
} as const;

const FRESH = { seed: 1, persistentScriptStorage: true };

/**
 * Plays `source` by `steps`, each followed by a run to the next stop, in each of `ways`, which continue the session at
 * the first stop and on both sides of each run, each continuation required to save as the session it continues: what was
 * said and each click taken, in order, then how the play ended and the count of each refusal of a click.
 */
async function played(
  source: string,
  steps: readonly Step[],
  ways: Readonly<
    Record<string, { readonly restoreAtStops?: boolean; readonly forkAtStops?: boolean }>
  > = PLAIN,
  compileWarnings: readonly string[] = [],
) {
  const build = await generated(source, compileWarnings);
  const plays: string[][] = [];
  for (const options of Object.values(ways)) {
    let session = createFreshGeneratedSession(build, FRESH);
    const continued = () => {
      const save = session.exportSave();
      if (options.restoreAtStops === true) session = restoreGeneratedSession(build, save);
      if (options.forkAtStops === true) session = session.fork();
      assert.equal(session.exportSave(), save);
    };
    const events: GeneratedEvent[] = [...session.run().events];
    continued();
    const presses: Record<string, number> = {};
    for (const step of [...steps, observe(2_000)]) {
      const { outcome, events: stepped } = step(session);
      events.push(...stepped);
      continued();
      events.push(...session.run().events);
      continued();
      if (PRESSES.has(step)) presses[outcome.kind] = (presses[outcome.kind] ?? 0) + 1;
    }
    const ended = session.view().status;
    plays.push([
      ...events.flatMap((event) =>
        event.kind === "say"
          ? [event.text]
          : event.kind === "permanentButtonPressed"
            ? [`pressed ${event.buttonId}`]
            : [],
      ),
      `ended ${ended}`,
      ...Object.entries(presses)
        .filter(([kind]) => kind !== "pressed")
        .map(([kind, count]) => `${kind} ${count}`),
    ]);
  }
  for (const play of plays.slice(1)) assert.deepEqual(play, plays[0], "the ways play alike");
  return plays[0]!;
}

test("an admitted click runs at its time, before a timer due after it that removes its button, the scene observed past both before the acknowledgement", async () => {
  const timer = ["let t = timer async 102 ms {", "  b.remove()", '  say "timer", instant', "}"];
  assert.deepEqual(await played(script({ before: timer }), [...HELD, observe(103), acknowledge]), [
    "pressed 1",
    "pressed 2",
    "a",
    "back",
    "b",
    "timer",
    "ended halted",
  ]);
});

test("a click at a later observed time runs after the work due in between, and a click at the time of due work after it, in the order they were made", async () => {
  const between = ["let t = timer async 102 ms {", '  say "between", instant', "}"];
  assert.deepEqual(
    await played(script({ before: between }), [...HELD, observe(103), press(3), acknowledge], WAYS),
    ["pressed 1", "pressed 2", "pressed 3", "a", "back", "b", "between", "c", "ended halted"],
  );
  const equal = ["let t = timer async 101 ms {", '  say "equal", instant', "}"];
  assert.deepEqual(
    await played(script({ before: equal }), [...HELD, press(3), acknowledge], WAYS),
    ["pressed 1", "pressed 2", "pressed 3", "a", "back", "equal", "b", "c", "ended halted"],
  );
});

test("a second click of an admitted button is busy, and its block runs once", async () => {
  assert.deepEqual(await played(script({}), [...HELD, press(2), acknowledge]), [
    "pressed 1",
    "pressed 2",
    "a",
    "back",
    "b",
    "ended halted",
    "busy 1",
  ]);
});

test("an admitted click whose button work due by its time removes, or whose session ends before it, never runs", async () => {
  const removal = ["let t = timer async 101 ms {", "  b.remove()", '  say "removed", instant', "}"];
  assert.deepEqual(await played(script({ before: removal }), [...HELD, acknowledge]), [
    "pressed 1",
    "pressed 2",
    "a",
    "back",
    "removed",
    "ended halted",
  ]);
  assert.deepEqual(
    await played(script({ after: ['say "back", instant'] }), [...HELD, acknowledge]),
    ["pressed 1", "pressed 2", "a", "back", "ended halted"],
  );
});

test("an admitted click joins the queue at its time behind a block that waits across it, before a block due later", async () => {
  const late = ["let t = timer async 120 ms {", '  say "late", instant', "}"];
  const waiting = { a: ['say "a", instant', "wait 50 ms", 'say "a end", instant'] };
  assert.deepEqual(
    await played(script({ blocks: waiting, before: late }), [...HELD, acknowledge]),
    ["pressed 1", "pressed 2", "a", "a end", "b", "late", "back", "ended halted"],
  );
});

// A at 100 is queued behind the write. B at 107 is admitted. The page observes 151 before acknowledgement.
const admittedClick = (observing: (nowMs: number) => Step) => [
  observing(100),
  press(1),
  observing(107),
  press(2),
  observing(151),
  acknowledge,
];

test("silent rounds stop at an admitted click so its block reads the timer at that time", async () => {
  // Rounds of 7 ms from 0 leave 5 ms at 107.
  const timer = [
    "let r = timer(duration: 7 ms, async: true, repeat: true)",
    'function read { say "${r.remaining}", instant }',
  ];
  assert.deepEqual(
    await played(
      script({ blocks: { b: ["read()"] }, before: timer }),
      admittedClick(observe),
      PLAIN,
      [],
    ),
    ["pressed 1", "pressed 2", "a", "back", "5 milliseconds", "ended halted"],
  );
});

test("a repeating medium stops at an admitted click so its block reads the elapsed time", async () => {
  const audio = [
    'let m = playAudio(file: "m", async: true, repeat: 100 times)',
    'function read { say "${m.elapsed}", instant }',
  ];
  assert.deepEqual(
    await played(
      script({ blocks: { b: ["read()"] }, before: audio }),
      [loadAudio, ...admittedClick(observeAudio)],
      PLAIN,
      [],
    ),
    ["pressed 1", "pressed 2", "a", "back", "107 milliseconds", "ended halted"],
  );
});

test("a click while an earlier click waits for its time joins behind it, also once the scene stands at that time", async () => {
  // After the first write, a second one holds the scene again at 101, where the timer's block is queued and B waits;
  // the script runs on at 101 to its wait before the clicks of that time, as it does before any input.
  const late = ["let t = timer async 101 ms {", '  say "timer", instant', "}"];
  const after = ['say "back", instant', 'save 2 as "again"', 'say "again", instant', "wait 1 s"];
  assert.deepEqual(
    await played(script({ before: late, after }), [...HELD, acknowledge, press(3), acknowledge]),
    [
      "pressed 1",
      "pressed 2",
      "a",
      "back",
      "pressed 3",
      "timer",
      "again",
      "b",
      "c",
      "ended halted",
    ],
  );
});
