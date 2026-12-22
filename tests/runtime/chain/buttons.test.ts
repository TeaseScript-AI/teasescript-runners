import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import type { ScheduledPress } from "../../helpers/generated-play/play.js";
import { loadBuild } from "../../../src/runtime/chain/build.js";
import {
  createFreshGeneratedSession,
  type GeneratedRuntimeSession,
} from "../../../src/runtime/chain/session.js";
import type { FreshRuntimeOptions } from "../../../src/runtime/snapshot/state.js";
import {
  type ExpectedTrace,
  expectedTest,
  fieldOf,
  playedEvents,
  playFixture,
} from "../../helpers/expected-play/expected-play.js";
import type { PlainData } from "../../helpers/generated-play/record.js";
import type { ShowButtonConstant } from "../../../src/runtime/entries/buttons.js";
import type { GeneratedLibrary } from "../../../src/runtime/entries/library.js";
import {
  FIXTURE_COMPILE_OPTIONS,
  generatedFixture,
  waitingFixture,
} from "../../helpers/generated-waiting/waiting-side.js";
import { compileValidPlan } from "../../helpers/compile-valid-plan.js";

// Permanent buttons in generated code (#3023): presses made at given scene times, played as their rows state, plain,
// restored at every stop and forked, and their views stated.

const test = expectedTest(import.meta.url);
const FRESH = { seed: 7 };
const TICKS = { ticksMs: [100] };
/** The host's `hostThing`, which gives an untyped value. */
const HOST = () => ({ hostThing: () => "a" });

/**
 * What a play shows of buttons: its says, its buttons' requests, removals and presses, its timers' settlements, a
 * failure. The rows hold the comparison's projection of the events, whose fields read here it keeps.
 */
function trace(played: ExpectedTrace): string[] {
  return playedEvents(played).flatMap((event) => {
    const action = fieldOf(event, "action");
    const settlement = fieldOf(event, "settlement");
    const text = (value: PlainData | undefined) => String(value);
    switch (fieldOf(event, "kind")) {
      case "say":
        return [text(fieldOf(event, "text"))];
      case "actionRequested":
        return fieldOf(action, "kind") === "permanentButton"
          ? [`show ${text(fieldOf(fieldOf(action, "button"), "buttonId"))}`]
          : [];
      case "actionCompleted":
        return fieldOf(settlement, "actionKind") === "permanentButton"
          ? [`removed ${text(fieldOf(settlement, "buttonId"))}`]
          : fieldOf(settlement, "actionKind") === "timer"
            ? [`timer ${text(fieldOf(settlement, "settlementKind"))}`]
            : [];
      case "permanentButtonPressed":
        return [`pressed ${text(fieldOf(event, "buttonId"))}`];
      case "runtimeFailure":
        return [`failed ${text(fieldOf(event, "code"))}`];
      default:
        return [];
    }
  });
}

for (const [name, what, presses, ended, expected] of [
  [
    "button-press",
    "a press queues the button's block, which writes its creator's variable and parks the wait; a press while it runs is busy, an unknown ID unknown, and remove() twice removes it once",
    [
      { atMs: 500, buttonId: 1 },
      { atMs: 1000, buttonId: 1 },
      { atMs: 2000, buttonId: 1 },
      { atMs: 3000, buttonId: 9 },
      { atMs: 5500, buttonId: 1 },
      { atMs: 9000, buttonId: 1 },
    ],
    "halted",
    // The block's time stands main's wait still, so main goes on at 8 s.
    [
      "show 1",
      "shown",
      "pressed 1",
      "click 1",
      "after wait 1",
      "pressed 1",
      "click 2",
      "after wait 2",
      "pressed 1",
      "click 3",
      "after wait 3",
      "n 3",
      "removed 1",
      "removed",
    ],
  ],
  [
    "button-queue",
    "a block that waits removes a button whose click is queued behind it, which never runs, and its own button, and runs to its end",
    [
      { atMs: 500, buttonId: 2 },
      { atMs: 1000, buttonId: 1 },
      { atMs: 2000, buttonId: 1 },
    ],
    "halted",
    [
      "show 1",
      "show 2",
      "pressed 2",
      "A start",
      "pressed 1",
      "removed 1",
      "removed 2",
      "after remove",
    ],
  ],
  [
    "button-files",
    "a call keeps every button, an end removes the called file's, a goto removes the non-persistent one it leaves and keeps the persistent one, whose block runs in the left activation",
    [
      { atMs: 500, buttonId: 1 },
      { atMs: 1500, buttonId: 3 },
      { atMs: 2500, buttonId: 2 },
      { atMs: 2600, buttonId: 1 },
    ],
    "halted",
    [
      "show 1",
      "show 2",
      "show 3",
      "pressed 1",
      "N ran",
      "removed 3",
      "back",
      "removed 1",
      "next",
      "pressed 2",
      "P ran",
    ],
  ],
  [
    "button-label",
    "a block's goto of a label removes the non-persistent buttons of the activation it continues, with their queued clicks, and keeps a persistent one's, whose block runs first",
    [
      { atMs: 100, buttonId: 3 },
      { atMs: 200, buttonId: 2 },
      { atMs: 200, buttonId: 1 },
      { atMs: 500, buttonId: 3 },
    ],
    "halted",
    [
      "show 1",
      "show 2",
      "show 3",
      "pressed 3",
      "pressed 2",
      "pressed 1",
      "removed 2",
      "removed 3",
      "kept",
      "arrived",
    ],
  ],
  [
    "button-left",
    "a persistent button shown in a left activation keeps a timer its block starts there, and its goto of a label brings that activation back, stops the timer and removes the innermost one's button",
    [
      { atMs: 100, buttonId: 1 },
      { atMs: 200, buttonId: 2 },
      { atMs: 500, buttonId: 2 },
    ],
    "halted",
    [
      "show 1",
      "show 2",
      "show 3",
      "pressed 1",
      "started",
      "pressed 2",
      "timer stopped",
      "removed 3",
      "home 5",
      "pressed 2",
      "home 6",
    ],
  ],
  [
    "button-shared",
    "a button's block shares a variable of the function that showed it, before and after the function returned",
    [
      { atMs: 500, buttonId: 1 },
      { atMs: 1500, buttonId: 1 },
      { atMs: 3000, buttonId: 1 },
      { atMs: 4500, buttonId: 1 },
    ],
    "halted",
    [
      "show 1",
      "pressed 1",
      "count 11",
      "pressed 1",
      "count 12",
      "make sees 12",
      "pressed 1",
      "count 13",
      "removed 1",
      "gone",
    ],
  ],
  [
    "button-exit",
    "an exit in a button's block halts the session with no button and no settlement",
    [
      { atMs: 1000, buttonId: 1 },
      { atMs: 1100, buttonId: 1 },
    ],
    "halted",
    ["show 1", "pressed 1", "bye"],
  ],
  [
    "button-ask",
    "a button's block asks while main's ask waits, a second press is busy, and the answers go in order",
    [
      { atMs: 1000, buttonId: 1, stopped: true },
      { atMs: 1000, buttonId: 1, stopped: true },
    ],
    "halted",
    ["show 1", "Main?", "pressed 1", "In block?", "block got test", "main got test"],
  ],
  [
    "button-timer",
    "a press while a timer's block waits queues the button's block, which runs after it",
    [{ atMs: 1500, buttonId: 1 }],
    "halted",
    ["show 1", "timer finished", "timer start", "pressed 1", "timer end", "button ran"],
  ],
  [
    "button-fault",
    "a fault in a button's block fails the session",
    [{ atMs: 500, buttonId: 1 }],
    "failed",
    ["show 1", "pressed 1", "failed TSR025"],
  ],
  [
    "button-say",
    "a say shows a button, an object and a list holding it, the button once removed, a timer running and stopped, and a template part holding the button faults",
    [],
    "failed",
    [
      "show 1",
      '<permanent button "X">',
      '{ k: <permanent button "X"> }',
      '[<permanent button "X">]',
      "removed 1",
      "<permanent button, removed>",
      "<timer, 5 seconds left>",
      "timer stopped",
      "<timer, stopped>",
      "failed TSV042",
    ],
  ],
  [
    "button-global",
    "a global function of another file shows a button for its caller's activation, which shares the function's variable, is busy while its block waits and goes at the caller's end",
    [
      { atMs: 200, buttonId: 1 },
      { atMs: 250, buttonId: 1 },
      { atMs: 500, buttonId: 1 },
      { atMs: 1500, buttonId: 1 },
    ],
    "halted",
    ["show 1", "pressed 1", "8", "pressed 1", "9", "removed 1"],
  ],
] as const satisfies readonly (readonly [
  string,
  string,
  readonly ScheduledPress[],
  string,
  readonly string[],
])[])
  test(`${what}, also restored and forked at every stop`, async () => {
    const played = await playFixture(name, {
      fresh: FRESH,
      host: HOST,
      record: { clock: TICKS, presses, answers: 100, sceneTimeMs: 20_000 },
      continued: true,
    });
    assert.equal(played.ending, ended);
    assert.deepEqual(trace(played), expected);
  });

/** A fresh session of the fixture `name`. */
async function fresh(name: string): Promise<GeneratedRuntimeSession> {
  const fixture = await waitingFixture(name);
  return createFreshGeneratedSession(
    loadBuild(fixture.plan, fixture.table, fixture.program),
    FRESH,
  );
}

test("a fork made after the button's creator returned shares a copy of its variable: the original's presses go on from its own", async () => {
  const original = await fresh("button-shared");
  const says = (session: GeneratedRuntimeSession, press: number) =>
    Array.from({ length: press }, () => [
      ...session.pressPermanentButton(1).events,
      ...session.run().events,
    ]).flatMap((events) => events.flatMap((event) => (event.kind === "say" ? [event.text] : [])));
  original.run();
  original.observeTime(2000);
  original.run();
  const fork = original.fork();
  assert.deepEqual(says(fork, 2), ["count 11", "count 12"]);
  assert.deepEqual(says(original, 1), ["count 11"]);
});

test("a press after a button's block exited finds the button removed", async () => {
  const session = await fresh("button-exit");
  session.run();
  session.pressPermanentButton(1);
  session.run();
  assert.equal(session.view().status, "halted");
  assert.equal(session.pressPermanentButton(1).outcome.kind, "removedButton");
});

/** An operation of `views`: a press of a button ID, a time observation, a run, or the foreground action's acknowledgement. */
type Step = { readonly press: number } | { readonly observe: number } | "run" | "acknowledge";

/**
 * After each of `steps` on a fresh session of the fixture `name`: its says, a press's outcome, the view's `runnable`
 * and the button projection, which each test states.
 */
async function views(name: string, steps: readonly Step[], fresh: FreshRuntimeOptions = FRESH) {
  const fixture = await waitingFixture(name);
  const session = createFreshGeneratedSession(
    loadBuild(fixture.plan, fixture.table, fixture.program),
    fresh,
  );
  return steps.map((step) => {
    let pressed: string | undefined;
    let events: readonly { readonly kind: string; readonly text?: string }[];
    if (step === "run") events = session.run().events;
    else if (step === "acknowledge") {
      const action = session.view().foregroundAction;
      assert.ok(action !== null);
      events = session.completeAction({
        actionId: action.actionId,
        actionKind: action.kind,
        payload: { kind: "stored" },
      }).events;
    } else if ("press" in step) {
      const done = session.pressPermanentButton(step.press);
      pressed = done.outcome.kind;
      events = done.events;
    } else events = session.observeTime(step.observe).events;
    const said = events.flatMap((event) => (event.kind === "say" ? [event.text] : []));
    return {
      ...(said.length === 0 ? {} : { said }),
      ...(pressed === undefined ? {} : { pressed }),
      runnable: session.view().runnable,
      buttons: session
        .permanentButtonProjection()
        .map(({ buttonId, busy }) => ({ buttonId, busy })),
    };
  });
}

test("right after a press, before a run, the session is runnable and the button busy", async () => {
  const steps: Step[] = ["run", { observe: 500 }, { press: 1 }, { press: 1 }, "run"];
  assert.deepEqual(await views("button-press", steps), [
    { said: ["shown"], runnable: false, buttons: [{ buttonId: 1, busy: false }] },
    { runnable: false, buttons: [{ buttonId: 1, busy: false }] },
    { pressed: "pressed", runnable: true, buttons: [{ buttonId: 1, busy: true }] },
    { pressed: "busy", runnable: true, buttons: [{ buttonId: 1, busy: true }] },
    { said: ["click 1"], runnable: false, buttons: [{ buttonId: 1, busy: true }] },
  ]);
});

test("a press at a timer's deadline, observed but not yet run, is refused with executionPending", async () => {
  const idle = [{ buttonId: 1, busy: false }];
  assert.deepEqual(await views("button-timer", ["run", { observe: 1000 }, { press: 1 }]), [
    { runnable: false, buttons: idle },
    { runnable: true, buttons: idle },
    { pressed: "executionPending", runnable: true, buttons: idle },
  ]);
});

test("a session failed in a button's block keeps the button shown and busy", async () => {
  const idle = [{ buttonId: 1, busy: false }];
  const busy = [{ buttonId: 1, busy: true }];
  assert.deepEqual(await views("button-fault", ["run", { observe: 500 }, { press: 1 }, "run"]), [
    { runnable: false, buttons: idle },
    { runnable: false, buttons: idle },
    { pressed: "pressed", runnable: true, buttons: busy },
    { runnable: false, buttons: busy },
  ]);
});

test("two buttons pressed at one scene time with no run between: the second waits for the first's block", async () => {
  const steps: Step[] = [
    "run",
    { observe: 100 },
    { press: 1 },
    { press: 2 },
    "run",
    { press: 2 },
    "run",
  ];
  const both = [
    { buttonId: 1, busy: false },
    { buttonId: 2, busy: false },
  ];
  assert.deepEqual(await views("button-same", steps), [
    { runnable: false, buttons: both },
    { runnable: false, buttons: both },
    { pressed: "pressed", runnable: true, buttons: [{ buttonId: 1, busy: true }, both[1]] },
    {
      pressed: "executionPending",
      runnable: true,
      buttons: [{ buttonId: 1, busy: true }, both[1]],
    },
    { said: ["first"], runnable: false, buttons: both },
    { pressed: "pressed", runnable: true, buttons: [both[0], { buttonId: 2, busy: true }] },
    { said: ["second"], runnable: false, buttons: both },
  ]);
});

test("two buttons pressed behind a pending storage write run on its acknowledgement, in order, before the next statement", async () => {
  const steps: Step[] = ["run", { observe: 100 }, { press: 1 }, { press: 2 }, "acknowledge", "run"];
  const idle = [
    { buttonId: 1, busy: false },
    { buttonId: 2, busy: false },
  ];
  const busy = [
    { buttonId: 1, busy: true },
    { buttonId: 2, busy: true },
  ];
  assert.deepEqual(
    await views("button-same-storage", steps, { ...FRESH, persistentScriptStorage: true }),
    [
      { runnable: false, buttons: idle },
      { runnable: false, buttons: idle },
      { pressed: "pressed", runnable: false, buttons: [busy[0], idle[1]] },
      { pressed: "pressed", runnable: false, buttons: busy },
      { runnable: true, buttons: busy },
      { said: ["first", "second", "saved"], runnable: false, buttons: [] },
    ],
  );
});

test("a say whose template removes a button and stops a timer before a part or its pacing faults keeps both, in the failed save too; without a fault it removes and stops them", async () => {
  // A failed play is restored from its save too, which holds the button and the timer.
  for (const [which, ended, expected] of [
    [1, "failed", ["show 1", "failed TSR025"]],
    [2, "failed", ["show 1", "failed TSR050"]],
    [3, "halted", ["show 1", "removed 1", "timer stopped", "null null 1", "null"]],
  ] as const) {
    // `hostThing(1)` picks the say that runs, `hostThing(3)` the index it reads, `hostThing(2)` the pacing.
    const values: Readonly<Record<number, number | string>> = {
      1: which,
      2: "bad",
      3: which === 3 ? 0 : 3,
    };
    const hostThing = ({ positional }: { readonly positional: readonly unknown[] }) =>
      values[Number(positional[0])] ?? null;
    const played = await playFixture("button-say-staged", {
      fresh: FRESH,
      record: { presses: [] },
      host: () => ({ hostThing }),
      continued: true,
      // The host's values reach the template's parts, an index and the pacing, so each is checked when it runs.
      warnings: [
        "TSV042",
        "TSV042",
        "TSV043",
        "TSV042",
        "TSV042",
        "TSV078",
        "TSV042",
        "TSV042",
        "TSV042",
      ],
    });
    assert.equal(played.ending, ended, `${which}`);
    assert.deepEqual(trace(played), expected, `${which}`);
  }
});

/** The warnings `button-handle-faults` compiles with, by code in compiler order. */
const HANDLE_FAULTS_WARNINGS = [
  "TSV041",
  ...Array.from({ length: 4 }, () => "TSV020"),
  "TSV042",
  ...Array.from({ length: 14 }, () => "TSV043"),
];

test("a button reached through an untyped value faults: remove() with an argument, read or prepared before a call; a property read; a store, past a property step, past an index step and a join; and remove() removes it", async () => {
  for (const [which, ended, expected] of [
    [1, "failed", ["show 1", "failed TSR028"]],
    [2, "failed", ["show 1", "failed TSR028"]],
    [3, "failed", ["show 1", "failed TSR017"]],
    [4, "failed", ["show 1", "failed TSR003"]],
    [5, "failed", ["show 1", "failed TSR017"]],
    [6, "failed", ["show 1", "failed TSR017"]],
    [7, "failed", ["show 1", "failed TSR003"]],
    [8, "halted", ["show 1", "removed 1", "after"]],
  ] as const) {
    // `hostThing(1)` is the list's untyped first element, `hostThing(2)` picks the case.
    const values: Readonly<Record<number, number | string>> = { 1: "a", 2: which };
    const hostThing = ({ positional }: { readonly positional: readonly unknown[] }) =>
      values[Number(positional[0])] ?? null;
    const played = await playFixture("button-handle-faults", {
      fresh: FRESH,
      record: { presses: [] },
      host: () => ({ hostThing }),
      continued: true,
      warnings: HANDLE_FAULTS_WARNINGS,
    });
    assert.equal(played.ending, ended, `${which}`);
    assert.deepEqual(trace(played), expected, `${which}`);
  }
});
test("the show refuses as a defect a place that is not its instruction's own and a constant of other own keys", async () => {
  // `button-exit` with its show's text a host call, which gives the text operand a place of its own.
  const source = readFileSync("tests/helpers/generated-waiting/modules/button-exit.tease", "utf8");
  const calling = source.replace('"Quit"', '"${hostThing(1)}"');
  assert.notEqual(calling, source);
  const fixture = await generatedFixture(
    compileValidPlan(calling, FIXTURE_COMPILE_OPTIONS, ["TSV042"]),
  );
  const build = loadBuild(fixture.plan, fixture.table, fixture.program);
  const show = fixture.plan.instructions.findIndex(({ kind }) => kind === "showPermanentButton");
  const instruction = fixture.plan.instructions[show];
  assert.ok(instruction?.kind === "showPermanentButton");
  const operand = build.places.findIndex(
    ({ instruction: index, span }) =>
      index === show &&
      span.so === instruction.text.span.so &&
      span.eo === instruction.text.span.eo,
  );
  assert.ok(operand >= 0);
  const host = { hostThing: () => "Quit" };
  const cases: readonly (readonly [
    (constant: ShowButtonConstant) => ShowButtonConstant,
    number | null,
  ])[] = [
    [(constant) => constant, operand],
    [(constant) => ({ ...constant, resume: 17 }), null],
    [
      (constant) => {
        const inherited: ShowButtonConstant = Object.create({ persist: constant.persist });
        return Object.assign(inherited, { block: constant.block, resume: 17 });
      },
      null,
    ],
    [(constant) => Object.defineProperty({ ...constant }, "resume", { value: 17 }), null],
  ];
  for (const [change, place] of cases) {
    const showing = (rt: GeneratedLibrary): ReturnType<typeof fixture.program> => {
      const library: GeneratedLibrary = Object.create(rt);
      return fixture.program(
        Object.assign(library, {
          showPermanentButton: (
            ...[constant, own, shown, captures]: Parameters<GeneratedLibrary["showPermanentButton"]>
          ) => rt.showPermanentButton(change(constant), place ?? own, shown, captures),
        }),
      );
    };
    const session = createFreshGeneratedSession(
      loadBuild(fixture.plan, fixture.table, showing),
      FRESH,
      host,
    );
    assert.throws(() => session.run(), /is no showPermanentButton's own/);
  }
});
