import type {
  RandomOutcome,
  RandomRootOperation,
} from "../../../src/runtime/random/random-control.js";

// The rounds a session of generated code pauses at under `mayPause` (#3027 step 6,
// docs/runtime/DEBUGGING.md#controlled-randomness): a ranged repeating timer's next round reached in catch-up, by each
// way catch-up runs, or why a way has no case in a form. Each case's paused events, scene time, root and the last
// resume's events are written from the source, not from a run.

/**
 * How catch-up runs: an operation's own catch-up, a drive's turn under each command, a resume's, or the drive's after
 * `exit`.
 */
export const REACHED = [
  "observeTime",
  "reportMediaLoad",
  "Run's turn",
  "Step's turn",
  "Step to event's turn",
  "a resume's catch-up",
  "the drive after exit",
] as const;
export type Reached = (typeof REACHED)[number];

export type Form = "release" | "debug";

/** One command on the session. */
export type Command =
  | { readonly op: "run" | "runOn" | "step" | "stepToEvent" }
  | { readonly op: "observeTime"; readonly at: number; readonly reports?: readonly unknown[] }
  | { readonly op: "reportMediaLoad"; readonly id: number; readonly report: unknown }
  | { readonly op: "press"; readonly id: number };

/** An event as a case writes it: a say's text, a request with its deadline, a completion, a warning's code. */
export type Shown =
  | readonly ["say", string]
  | readonly ["request", string, number, number | null]
  | readonly ["complete", string, number]
  | readonly ["developerWarning", string];

export interface Pause {
  /** The generator step the round draws at: its ID is the generator's state after that many steps from the seed. */
  readonly at: number;
  readonly outcome: RandomOutcome | "natural";
  readonly root: Extract<RandomRootOperation, "run" | "step" | "stepToEvent" | "dueWork">;
  readonly eventsBefore?: true;
  /** The events of the command that paused here: the trigger for the first pause, the resume before it otherwise. */
  readonly events: readonly Shown[];
  /** Scene time at the pause: where it stood before the round. */
  readonly time: number;
}

export interface Play {
  /** How this form reaches the round, where it differs from the case's. */
  readonly reached?: readonly Reached[];
  readonly before: readonly Command[];
  readonly trigger: Command;
  readonly pauses: readonly Pause[];
  /** The last resume's events, the state it leaves, and the commands that follow, which the oracle plays too. */
  readonly resumed: readonly Shown[];
  readonly finalTime: number;
  readonly queued?: number;
  /** The statement line the session stops at after the last resume; none where absent. */
  readonly stopLine?: number;
  readonly after?: readonly Command[];
}

export interface RoundCase {
  readonly name: string;
  readonly reached: readonly Reached[];
  readonly source: string;
  readonly fresh?: { readonly persistentScriptStorage?: true };
  /** `path:line:column` of the paused rounds' timer, and the whole seconds its range takes. */
  readonly site: string;
  readonly support: { readonly min: number; readonly max: number };
  /** Earlier draws chosen at once in the paused command, by generator step. */
  readonly chosenBefore?: readonly (readonly [number, RandomOutcome])[];
  /** The frames' kinds at the first pause, bottom first; `["root"]` where absent. */
  readonly chain?: readonly string[];
  readonly forms: Partial<Readonly<Record<Form, Play>>>;
}

const T = "let t = timer(duration: (1..=3) s, async: true, repeat: true)";
const SITE = "main.tease:1:26";
const ONE_TO_THREE = { min: 1, max: 3 } as const;
const three: RandomOutcome = { kind: "number", value: 3 };
const lines = (...parts: string[]) => parts.join("\n");
const run: Command = { op: "run" };
const clock = (at: number, reports?: readonly unknown[]): Command =>
  reports === undefined ? { op: "observeTime", at } : { op: "observeTime", at, reports };
const say = (text: string): Shown => ["say", text];
const request = (kind: string, id: number, deadline: number | null = null): Shown => [
  "request",
  kind,
  id,
  deadline,
];
const complete = (kind: string, id: number): Shown => ["complete", kind, id];
const both = (play: Play): Partial<Record<Form, Play>> => ({ release: play, debug: play });

const blockThenAfter = lines(
  T,
  'timer async 500 ms { say "block", instant }',
  "wait 1 s",
  'say "after", instant',
  "wait 5 s",
  "exit",
);
const blockThenLate = lines(
  T,
  'timer async 500 ms { say "block", instant }',
  'let r = timer(duration: 1200 ms, async: true, repeat: true) { say "late", instant }',
  "wait 5 s",
  "exit",
);

/** An observation pauses at the round, and its resume at the next one: the session `pausedAt` builds. */
export const OBSERVED: RoundCase = {
  name: "a resumed observation pauses again after a chosen round",
  reached: ["observeTime", "a resume's catch-up"],
  source: lines(T, "wait 5 s", "exit"),
  site: SITE,
  support: ONE_TO_THREE,
  forms: both({
    before: [run],
    trigger: clock(2500),
    pauses: [
      { at: 1, outcome: { kind: "number", value: 1 }, root: "dueWork", events: [], time: 0 },
      { at: 2, outcome: three, root: "dueWork", events: [], time: 1000 },
    ],
    resumed: [],
    finalTime: 2500,
    after: [clock(6000)],
  }),
};

export const CASES: readonly RoundCase[] = [
  OBSERVED,
  {
    // The earlier timer's completion stays published; the round's unit starts at its scene time.
    name: "an observation reaches the round after settling other work",
    reached: ["observeTime"],
    source: lines(T, "timer async 500 ms", "wait 5 s", "exit"),
    site: SITE,
    support: ONE_TO_THREE,
    forms: both({
      before: [run],
      trigger: clock(1000),
      pauses: [
        { at: 1, outcome: three, root: "dueWork", events: [complete("timer", 2)], time: 500 },
      ],
      resumed: [],
      finalTime: 1000,
    }),
  },
  {
    name: "an observation reaches the round while a block waits",
    reached: ["observeTime"],
    source: lines(
      T,
      "timer async 500 ms {",
      "  wait 2 s",
      '  say "b", instant',
      "}",
      "wait 5 s",
      "exit",
    ),
    site: SITE,
    support: ONE_TO_THREE,
    chain: ["root", "block"],
    forms: both({
      before: [run, clock(600), run],
      trigger: clock(1500),
      pauses: [{ at: 1, outcome: three, root: "dueWork", events: [], time: 600 }],
      resumed: [],
      finalTime: 1500,
      after: [clock(2600), run],
    }),
  },
  {
    name: "two rounds due together pause at the second",
    reached: ["observeTime"],
    source: lines(
      "let a = timer(duration: (1..=3) s, async: true, repeat: true)",
      "let b = timer(duration: (1..=3) s, async: true, repeat: true)",
      "wait 10 s",
      "exit",
    ),
    site: "main.tease:2:26",
    support: ONE_TO_THREE,
    forms: both({
      before: [run],
      trigger: clock(1000),
      pauses: [{ at: 3, outcome: three, root: "dueWork", events: [], time: 1000 }],
      resumed: [],
      finalTime: 1000,
      after: [clock(5000)],
    }),
  },
  {
    // Catch-up's resume finishes catch-up only: the round queues its own block, which waits for Run.
    name: "a round that queues its own block",
    reached: ["observeTime"],
    source: lines(
      "let t = timer(duration: (1..=3) s, async: true, repeat: true) {",
      '  say "tick", instant',
      "}",
      "wait 5 s",
      "exit",
    ),
    site: SITE,
    support: ONE_TO_THREE,
    forms: both({
      before: [run],
      trigger: clock(1500),
      pauses: [{ at: 1, outcome: three, root: "dueWork", events: [], time: 0 }],
      resumed: [],
      finalTime: 1000,
      queued: 1,
      after: [run, clock(5000), run],
    }),
  },
  {
    name: "a completion due with the round settles first",
    reached: ["observeTime"],
    source: lines("let u = timer async 1 s", T, "wait 5 s", "exit"),
    site: "main.tease:2:26",
    support: ONE_TO_THREE,
    forms: both({
      before: [run],
      trigger: clock(1500),
      pauses: [
        { at: 1, outcome: three, root: "dueWork", events: [complete("timer", 1)], time: 1000 },
      ],
      resumed: [],
      finalTime: 1500,
    }),
  },
  {
    name: "a delay due with the round settles after it",
    reached: ["observeTime"],
    source: lines(T, "wait 1 s", 'say "after", instant', "wait 5 s", "exit"),
    site: SITE,
    support: ONE_TO_THREE,
    forms: both({
      before: [run],
      trigger: clock(1500),
      pauses: [{ at: 1, outcome: three, root: "dueWork", events: [], time: 0 }],
      resumed: [complete("delay", 2)],
      finalTime: 1000,
      after: [run, clock(7000)],
    }),
  },
  {
    // The failed report ends the media and drops its cue, which frees the round; both events stay published.
    name: "a media report reaches the round",
    reached: ["reportMediaLoad"],
    source: lines(
      'let m = playAudio async "m.mp3" {',
      "  at 1 s {",
      '    say "cue", instant',
      "  }",
      "}",
      T,
      'save 77 as "inside"',
      "wait 10 s",
      "exit",
    ),
    fresh: { persistentScriptStorage: true },
    site: "main.tease:6:26",
    support: ONE_TO_THREE,
    forms: both({
      before: [
        run,
        { op: "reportMediaLoad", id: 1, report: { kind: "loaded", durationMs: 5000 } },
        run,
        clock(1000, [{ mediaId: 1, segment: 1, progressMs: 1000 }]),
      ],
      trigger: { op: "reportMediaLoad", id: 1, report: { kind: "failed" } },
      pauses: [
        {
          at: 1,
          outcome: three,
          root: "dueWork",
          events: [["developerWarning", "TSW013"], complete("media", 1)],
          time: 1000,
        },
      ],
      resumed: [],
      finalTime: 1000,
    }),
  },
  {
    name: "a run reaches the round its observation made due before the script started",
    reached: ["Run's turn"],
    source: lines(T, "wait 5 s", "exit"),
    site: SITE,
    support: ONE_TO_THREE,
    forms: both({
      before: [clock(1000)],
      trigger: run,
      pauses: [
        {
          at: 1,
          outcome: three,
          root: "run",
          events: [request("timer", 1, 1000), request("delay", 2, 5000)],
          time: 0,
        },
      ],
      resumed: [],
      finalTime: 1000,
    }),
  },
  {
    name: "a run reaches the round after a button's block returned",
    reached: ["Run's turn"],
    source: lines(
      T,
      'let b = showPermanentButton "Go" {',
      '  say "pressed", instant',
      "}",
      "wait 5 s",
      "exit",
    ),
    site: SITE,
    support: ONE_TO_THREE,
    forms: both({
      before: [run, { op: "press", id: 1 }, clock(1500)],
      trigger: run,
      pauses: [{ at: 1, outcome: three, root: "run", events: [say("pressed")], time: 0 }],
      resumed: [],
      finalTime: 1500,
      after: [clock(5000)],
    }),
  },
  {
    // The paused command's receipt for the earlier draw stays, beside the pending round.
    name: "a run that chose an earlier draw pauses at the round",
    reached: ["Run's turn"],
    source: lines(T, "let x = randomInteger(1..=3)", 'say "${x}", instant', "wait 5 s", "exit"),
    site: SITE,
    support: ONE_TO_THREE,
    chosenBefore: [[1, { kind: "number", value: 2 }]],
    forms: both({
      before: [clock(1500)],
      trigger: run,
      pauses: [
        {
          at: 2,
          outcome: three,
          root: "run",
          events: [request("timer", 1, 1000), say("2"), request("delay", 2, 5000)],
          time: 0,
        },
      ],
      resumed: [],
      finalTime: 1500,
      after: [clock(5000)],
    }),
  },
  {
    // The round's unit starts after the block returned (ruling 45187): the block's frame is gone, its delay waits again.
    // Resuming Run runs on; resuming Step stops at the next statement, as each command would have.
    name: "a command reaches the round after a block returned, then a delay completes",
    reached: ["Run's turn", "Step's turn"],
    source: blockThenAfter,
    site: SITE,
    support: ONE_TO_THREE,
    forms: {
      release: {
        reached: ["Run's turn"],
        before: [run, clock(1500)],
        trigger: run,
        pauses: [{ at: 1, outcome: three, root: "run", events: [say("block")], time: 500 }],
        resumed: [complete("delay", 3), say("after"), request("delay", 4, 6000)],
        finalTime: 1500,
      },
      debug: {
        before: [run, clock(1500), { op: "step" }, run],
        trigger: { op: "step" },
        pauses: [{ at: 1, outcome: three, root: "step", events: [say("block")], time: 500 }],
        resumed: [complete("delay", 3)],
        finalTime: 1000,
        stopLine: 4,
      },
    },
  },
  {
    name: "a resumed run pauses again",
    reached: ["Run's turn", "a resume's catch-up"],
    source: blockThenAfter,
    site: SITE,
    support: ONE_TO_THREE,
    forms: both({
      before: [run, clock(2500)],
      trigger: run,
      pauses: [
        { at: 1, outcome: "natural", root: "run", events: [say("block")], time: 500 },
        {
          at: 2,
          outcome: three,
          root: "run",
          events: [complete("delay", 3), say("after"), request("delay", 4, 6000)],
          time: 1000,
        },
      ],
      resumed: [],
      finalTime: 2500,
      after: [clock(7000)],
    }),
  },
  {
    // Step to event had committed the block's say, so resuming ends at the next turn, before the later block starts;
    // Run in the release form runs that block.
    name: "a command reaches the round after a block's say",
    reached: ["Run's turn", "Step to event's turn"],
    source: blockThenLate,
    site: SITE,
    support: ONE_TO_THREE,
    forms: {
      release: {
        reached: ["Run's turn"],
        before: [run, clock(1500)],
        trigger: run,
        pauses: [{ at: 1, outcome: three, root: "run", events: [say("block")], time: 500 }],
        resumed: [say("late")],
        finalTime: 1500,
        queued: 0,
      },
      debug: {
        before: [run, clock(1500)],
        trigger: { op: "stepToEvent" },
        pauses: [
          {
            at: 1,
            outcome: three,
            root: "stepToEvent",
            eventsBefore: true,
            events: [say("block")],
            time: 500,
          },
        ],
        resumed: [],
        finalTime: 1200,
        queued: 1,
        after: [{ op: "stepToEvent" }, { op: "stepToEvent" }],
      },
    },
  },
  {
    // Nothing was committed before the round, so the resumed command goes on to the later block's say.
    name: "Step to event reaches the round after a block that said nothing",
    reached: ["Step to event's turn"],
    source: lines(
      T,
      "global n = 0",
      "timer async 500 ms {",
      "  n = n + 1",
      "}",
      'let r = timer(duration: 1200 ms, async: true, repeat: true) { say "late", instant }',
      "wait 5 s",
      "exit",
    ),
    site: SITE,
    support: ONE_TO_THREE,
    forms: {
      debug: {
        before: [run, clock(1500)],
        trigger: { op: "stepToEvent" },
        pauses: [{ at: 1, outcome: three, root: "stepToEvent", events: [], time: 500 }],
        resumed: [say("late")],
        finalTime: 1500,
        after: [{ op: "stepToEvent" }, { op: "runOn" }],
      },
    },
  },
  {
    name: "a resumed Step to event pauses again",
    reached: ["Step to event's turn", "a resume's catch-up"],
    source: lines(
      T,
      'timer async 500 ms { say "block", instant }',
      'let r = timer(duration: 2200 ms, async: true, repeat: true) { say "late", instant }',
      "wait 5 s",
      "exit",
    ),
    site: SITE,
    support: ONE_TO_THREE,
    forms: {
      debug: {
        before: [run, clock(2500)],
        trigger: { op: "stepToEvent" },
        pauses: [
          {
            at: 1,
            outcome: "natural",
            root: "stepToEvent",
            eventsBefore: true,
            events: [say("block")],
            time: 500,
          },
          {
            at: 2,
            outcome: three,
            root: "stepToEvent",
            eventsBefore: true,
            events: [],
            time: 1000,
          },
        ],
        resumed: [],
        finalTime: 2200,
        queued: 1,
        after: [{ op: "stepToEvent" }, { op: "stepToEvent" }],
      },
    },
  },
];

/** Each way a round is reached that has no case in a form, with the reason. */
export const IMPOSSIBLE: Partial<Record<`${Reached} in ${Form}`, string>> = {
  "Step's turn in release": "A release build has no statement stops: `step` refuses.",
  "Step to event's turn in release": "A release build has no event holds: `stepToEvent` refuses.",
  "the drive after exit in release":
    "`exit` removes every background action first (`haltSession`): no round is left.",
  "the drive after exit in debug":
    "`exit` removes every background action first (`haltSession`): no round is left.",
};
