import assert from "node:assert/strict";
import baseTest from "node:test";

import { createFreshGeneratedSession } from "../../src/runtime/chain/session.js";
import type { InterpreterEvent } from "../../src/runtime/events.js";
import type { SerializableRuntimeValue } from "../../src/values/value-shapes.js";
import { compileValidPlan } from "../helpers/compile-valid-plan.js";
import { PlayHost } from "../helpers/generated-play/fixtures.js";
import {
  type ButtonTally,
  type GeneratedPlayInput,
  heard,
  playGenerated,
} from "../helpers/generated-play/generated-play.js";
import { completesForegroundAction, outcomeKind, Play } from "../helpers/generated-play/play.js";
import { projectEvents, projectRecord, type SideRecord } from "../helpers/generated-play/record.js";
import { waitingSide } from "../helpers/generated-waiting/waiting-side.js";
import { emittedBuild } from "../helpers/type-core/emitted-build.js";
import { skipping } from "../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// `Play`'s schedule on generated code (#1695): what a play answers, presses, observes and counts, each stated; and the
// projection of its records.

const FRESH = { seed: 7 };

/** `source` played on its generated code: how it ended, how many answers it gave, and what it said and asked. */
async function played(source: string, input: Omit<GeneratedPlayInput, "plan" | "fresh"> = {}) {
  const events: InterpreterEvent[] = [];
  const { ended, answers } = await playGenerated({
    plan: compileValidPlan(source),
    fresh: FRESH,
    events,
    ...input,
  });
  return { ended, answers, heard: heard(events), events };
}

/** A generated session of `source`, in today's view (`waitingSide`), not yet run. */
function generated(source: string) {
  const plan = compileValidPlan(source);
  const build = { ...emittedBuild(plan), plan };
  return waitingSide(createFreshGeneratedSession(build, FRESH), build);
}

/** What `events` gave, in order: each line said, each action settled and its time, each permanent button shown and pressed. */
function steps(events: readonly InterpreterEvent[]): string[] {
  return events.flatMap((event) =>
    event.kind === "say"
      ? [event.text]
      : event.kind === "actionCompleted"
        ? [
            `${event.settlement.actionKind} settled${"completedAtMs" in event.settlement ? ` at ${event.settlement.completedAtMs}` : ""}`,
          ]
        : event.kind === "actionRequested" && event.action.kind === "permanentButton"
          ? ["button shown"]
          : event.kind === "permanentButtonPressed"
            ? ["pressed"]
            : [],
  );
}

/** A watch that writes into `into` each observation's time (`@<ms>`), then the `steps` of each run and observation. */
function timeline(into: string[]): NonNullable<GeneratedPlayInput["wrap"]> {
  const gave = (events: readonly unknown[]) => {
    // EVIDENCE: invariant: `waitingSide` gives each event in today's shape (`InstructionOwners.event`).
    into.push(...steps(events as readonly InterpreterEvent[]));
  };
  return (side) => ({
    ...side,
    run: () => {
      const result = side.run();
      gave(result.events);
      return result;
    },
    observeTime: (nowMs, reports) => {
      into.push(`@${nowMs}`);
      const result = side.observeTime(nowMs, reports);
      gave(result.events);
      return result;
    },
  });
}

test("each policy answers its own way: the first option or the last", async () => {
  const source = 'let c = askChoice "a", "b"\nsay "${c}"\nexit';
  for (const [play, said] of [
    ["first", "a"],
    ["last", "b"],
  ] as const) {
    const run = await played(source, { play });
    assert.deepEqual([run.ended, run.heard], ["halted", ["[input]", said]], play);
  }
});

test("a required field is edited, each edit accepted, and the submitted form's answer reaches the script", async () => {
  const updates: (string | null)[] = [];
  const run = await played(
    'let answers = askForm fields: { n: { type: "integer" } }\nsay "${answers.n}"\nexit',
    {
      wrap: (side) => ({
        ...side,
        updateInteraction: (request) => {
          const result = side.updateInteraction(request);
          updates.push(outcomeKind(result.outcome));
          return result;
        },
      }),
    },
  );
  assert.deepEqual(
    [run.ended, run.heard, updates],
    ["halted", ["[input]", "1"], ["updated", "updated", "updated"]],
  );
});

test("two tagged photos both succeed, each with its tags in capture order", async () => {
  let side: ReturnType<typeof generated> | undefined;
  const run = await played(
    'let first = takePhoto(tags: ["a"])\nlet second = takePhoto(tags: ["b"])\nexit',
    { wrap: (given) => (side = given) },
  );
  assert.equal(run.ended, "halted");
  assert.deepEqual(
    side!.state().snapshot.capturedImages.map((image) => image.tags),
    [[{ name: "a", value: null }], [{ name: "b", value: null }]],
  );
});

test("a block that becomes due during a wait runs at its time while the wait goes on", async () => {
  const order: string[] = [];
  const run = await played(
    'let t = timer async 1 s {\n  say "tick"\n}\nwait 5 s\nsay "done"\nexit',
    { wrap: timeline(order) },
  );
  // The wait's own observation runs the timer at its 1 s; the block's reading time holds the wait 1.8 s longer.
  assert.deepEqual(
    [run.ended, order],
    [
      "halted",
      [
        "@5000",
        "timer settled at 1000",
        "tick",
        "chatPacingGate settled at 2800",
        "@6800",
        "delay settled at 6800",
        "done",
        "@8600",
        "chatPacingGate settled at 8600",
      ],
    ],
  );
});

test("no observation passes the scene-time bound", async () => {
  const observed: number[] = [];
  const watch: GeneratedPlayInput["wrap"] = (side) => ({
    ...side,
    observeTime: (nowMs, reports) => {
      observed.push(nowMs);
      return side.observeTime(nowMs, reports);
    },
  });
  const delay = await played('wait 3600 s\nsay "late"\nexit', {
    end: { sceneTimeMs: 60_000 },
    wrap: watch,
  });
  assert.equal(delay.ended, "bound");
  assert.deepEqual(observed, [60_000]);
  observed.length = 0;
  // A blocking play longer than the bound (the play reports 10 s loaded); blocking media cannot repeat endlessly.
  const media = await played('playAudio "long.mp3"\nsay "after"\nexit', {
    end: { sceneTimeMs: 5_000 },
    wrap: watch,
  });
  assert.equal(media.ended, "bound");
  assert.ok(observed.length > 0 && observed.every((time) => time <= 5_000));
});

test("a wait a block interrupts counts as an answer once it settles", async () => {
  const run = await played(
    'let t = timer async 1 s {\n  say "tick", instant\n}\nwait 2 s\nlet a = askText "later"\nexit',
    { end: { answers: 1 } },
  );
  assert.deepEqual([run.ended, run.answers], ["bound", 1]);
});

test("every foreground action a run or a load report settles counts against the answer bound", async () => {
  const settled = await played(
    'let t = timer async 1 s {\n  say "tick", instant\n  wait 500 ms\n}\nplayAudio "long.mp3"\nlet a = askText "later"\nexit',
    { end: { answers: 2 } },
  );
  assert.deepEqual([settled.ended, settled.answers], ["bound", 2]);
  const loaded = await played('let m = playAudio async "long.mp3"\nlet a = askText "later"\nexit', {
    end: { answers: 1 },
  });
  assert.deepEqual([loaded.ended, loaded.answers], ["bound", 1]);
});

test("the host opens only text it locked itself", async () => {
  const foreign = await played(
    'let opened = decryptText("bG9ja2VkOmhlbGxv", password: "p", default: "no")\nsay opened, instant\nexit',
  );
  assert.equal(foreign.ended, "unanswered: lock");
  const own = await played(
    'let locked = encryptText("hello", password: "p", publicKey: false, timeLock: false)\nlet opened = decryptText(locked, password: "p", default: "no")\nsay opened, instant\nexit',
  );
  assert.deepEqual([own.ended, own.heard], ["halted", ["hello"]]);
});

test("an input refused for pending work again after the work drained ends the play", () => {
  const side = generated('let a = askText "?"\nexit');
  side.run();
  const play = new Play(side, new PlayHost(), "first", { answers: 10, sceneTimeMs: 60_000 });
  const answer = {
    kind: "completeAction",
    request: { actionId: 1, actionKind: "interaction", interactionKind: "text" },
  } as const;
  const pending = { kind: "executionPending" };
  assert.notEqual(typeof play.next(answer, pending, []), "string");
  assert.notEqual(typeof play.next({ kind: "run" }, null, []), "string");
  assert.equal(play.next(answer, pending, []), "unanswered: text");
});

const BUTTON = 'showPermanentButton "B" {\n  say "B ran", instant\n}\nwait 1 s\nexit';
/** A's block shows two buttons of one block, each saying its caption, while the last wait goes on. */
const LATE_BUTTONS =
  'function offer(caption: string) {\n  showPermanentButton caption {\n    say caption, instant\n  }\n}\nwait 1 s\nwait 1 s\nwait 1 s\nshowPermanentButton "A" {\n  offer("One")\n  offer("Two")\n}\nwait 1 s\nexit';

test("the buttons a block shows after three waits are pressed, and their blocks run", async () => {
  const run = await played(LATE_BUTTONS, { presses: "shown" });
  assert.deepEqual(
    [run.ended, steps(run.events)],
    [
      "halted",
      [
        "delay settled at 1000",
        "delay settled at 2000",
        "delay settled at 3000",
        "button shown",
        "pressed",
        "button shown",
        "button shown",
        "pressed",
        "One",
        "pressed",
        "Two",
        "delay settled at 4000",
      ],
    ],
  );
});

const tally = (): ButtonTally => ({ shown: 0, again: 0, limited: 0, presses: {} });

test("a button its own block led to is not pressed: shown again directly, through another block, or after a wait", async () => {
  const rows = {
    // The seed's own pick, which would press 1 again at the third wait, is not made.
    twice: [
      'function offer {\n  showPermanentButton "Again" {\n    offer()\n    offer()\n  }\n}\noffer()\nwait 1 s\nwait 1 s\nwait 1 s\nexit',
      [1],
      { shown: 3, again: 2, limited: 0, presses: { pressed: 1 } },
    ],
    toggled: [
      'function pause {\n  showPermanentButton "Pause" {\n    resume()\n  }\n}\nfunction resume {\n  showPermanentButton "Resume" {\n    pause()\n  }\n}\npause()\nwait 1 s\nwait 1 s\nexit',
      [1, 2],
      { shown: 3, again: 1, limited: 0, presses: { pressed: 2 } },
    ],
    waiting: [
      'function offer {\n  showPermanentButton "Again" {\n    wait 1 ms\n    offer()\n  }\n}\noffer()\nwait 1 ms\nexit',
      [1],
      { shown: 2, again: 1, limited: 0, presses: { pressed: 1 } },
    ],
  } as const;
  for (const [name, [source, pressed, counted]] of Object.entries(rows)) {
    const buttons = tally();
    const run = await played(source, { play: { seed: 1 }, presses: "shown", buttons });
    assert.equal(run.ended, "halted", name);
    assert.deepEqual(
      run.events.flatMap((event) =>
        event.kind === "permanentButtonPressed" ? [event.buttonId] : [],
      ),
      pressed,
      name,
    );
    assert.deepEqual(buttons, counted, name);
  }
});

test("what the pressing play leaves unpressed is counted: a timer's button seen as a waiting block's, a block's buttons past its tenth press, a self-removing block's eleventh", async () => {
  const offer =
    'function offer(caption: string) {\n  showPermanentButton caption {\n    say caption, instant\n    if caption == "One" {\n      wait 1 ms\n    }\n  }\n}\n';
  const waits = `${"wait 1 ms\n".repeat(5)}exit`;
  const rows = {
    // `Two`, shown by the timer while `One`'s block waits, is taken for `One`'s.
    timer: [
      `${offer}offer("One")\ntimer async 1 ms {\n  offer("Two")\n}\n${waits}`,
      1,
      { again: 1, limited: 0 },
    ],
    menu: [
      `for n in 1..13 {\n  showPermanentButton "${"${n}"}" {\n    say "${"${n}"}", instant\n  }\n}\nwait 1 s\nexit`,
      10,
      { again: 0, limited: 2 },
    ],
    // Removed before its wait, the button is gone at the stop where its block runs.
    removing: [
      `let own = showPermanentButton "Placeholder" {\n  say "unused", instant\n}\nown.remove()\nfunction offer {\n  own = showPermanentButton "Again" {\n    own.remove()\n    wait 1 ms\n    say "ran", instant\n    offer()\n  }\n}\noffer()\n${waits}`,
      10,
      { again: 0, limited: 1 },
    ],
  } as const;
  for (const [name, [source, pressed, left]] of Object.entries(rows)) {
    const buttons = tally();
    const run = await played(source, { presses: "shown", buttons });
    assert.equal(run.ended, "halted", name);
    assert.deepEqual(
      { pressed: buttons.presses.pressed, again: buttons.again, limited: buttons.limited },
      { pressed, ...left },
      name,
    );
  }
});

test("a press behind a held storage write is taken at once, its block running after the write's answer (#3708)", async () => {
  // At the 2 s timer's turn, scene time is behind the observed 3 s while the first timer's write waits for its answer:
  // the press is admitted at its observed time (docs/runtime/TIME-AND-MEDIA.md, Permanent buttons).
  const buttons = tally();
  const events: InterpreterEvent[] = [];
  const { ended } = await playGenerated({
    plan: compileValidPlan(
      'timer async 1 s {\n  showPermanentButton "New" {\n    say "New ran", instant\n  }\n  save 1 as "held"\n}\ntimer async 2 s {\n  say "tick", instant\n}\nwait 3 s\nwait 1 s\nexit',
    ),
    fresh: { ...FRESH, persistentScriptStorage: true },
    presses: "shown",
    buttons,
    events,
  });
  assert.deepEqual(
    [ended, steps(events)],
    [
      "halted",
      [
        "timer settled at 1000",
        "button shown",
        "timer settled at 2000",
        "pressed",
        "storageWrite settled at 2000",
        "tick",
        "New ran",
        "delay settled at 4000",
        "delay settled at 5000",
      ],
    ],
  );
  assert.deepEqual(buttons, { shown: 1, again: 0, limited: 0, presses: { pressed: 1 } });
});

test("the tally counts the buttons shown and each press's outcome", async () => {
  const buttons = tally();
  await played(BUTTON, {
    presses: [
      { atMs: 0, buttonId: 1, stopped: true },
      { atMs: 0, buttonId: 9, stopped: true },
    ],
    buttons,
  });
  assert.deepEqual(buttons, {
    shown: 1,
    again: 0,
    limited: 0,
    presses: { pressed: 1, unknownButton: 1 },
  });
});

test("an answer is a foreground action completing: every settled action kind is classified", () => {
  type Completion = Extract<InterpreterEvent, { readonly kind: "actionCompleted" }>;
  const answers: Record<Completion["settlement"]["actionKind"], boolean> = {
    delay: true,
    interaction: true,
    chatPacingGate: true,
    mediaPlayback: true,
    storageWrite: true,
    capture: true,
    fileStore: true,
    lock: true,
    timer: false,
    media: false,
    permanentButton: false,
  };
  const side = generated('say "x"\nwait 2 s\nexit');
  // EVIDENCE: invariant: `waitingSide` gives each event in today's shape (`InstructionOwners.event`).
  const ran = side.run().events as readonly InterpreterEvent[];
  assert.ok(ran.length > 0);
  assert.ok(!ran.some(completesForegroundAction));
  // EVIDENCE: invariant: as above.
  const waited = (side.observeTime(2_000, []).events as readonly InterpreterEvent[]).find(
    (event) => event.kind === "actionCompleted",
  );
  assert.ok(waited !== undefined && completesForegroundAction(waited));
  for (const [actionKind, answer] of Object.entries(answers)) {
    // EVIDENCE: fixture: a delay's completion with another kind; the classifier reads only that kind.
    const event = { ...waited, settlement: { ...waited.settlement, actionKind } } as Completion;
    assert.equal(completesForegroundAction(event), answer, actionKind);
  }
});

test("a 10,000-level value is projected without exhausting the call stack", () => {
  let deep: SerializableRuntimeValue = 0;
  for (let level = 0; level < 10_000; level += 1) deep = { kind: "list", items: [deep] };
  assert.doesNotThrow(() => projectEvents([deep]));
});

/** A record's plain part, as the projection reads it after a copy through JSON. */
type Json = Record<string, unknown>;

function isJson(value: unknown): value is Json {
  return typeof value === "object" && value !== null;
}

function jsonList(value: unknown): Json[] {
  assert.ok(Array.isArray(value));
  return value.filter(isJson);
}

/** Moves the owner of the timed record `target` to the next instruction. */
function moveOwner(target: unknown): void {
  assert.ok(isJson(target) && typeof target.owningInstruction === "number");
  target.owningInstruction += 1;
}

test("the projection compares a delay's and a reading time's owning instruction wherever each stands", () => {
  // A delay settles at 1 s and the say after it requests its reading time: requests, a completion, the last
  // settlement and the foreground action, of both kinds.
  const side = generated('wait 1 s\nsay "first"\nexit');
  const events = [
    ...side.run().events,
    ...side.observeTime(1_000, []).events,
    ...side.run().events,
  ];
  const text = JSON.stringify({ outcome: null, events, ...side.state() });
  const record = (): SideRecord => JSON.parse(text);
  const projected = JSON.stringify(projectRecord(record()));
  const eventsOf = (copy: unknown) => jsonList(isJson(copy) ? copy.events : null);
  const snapshotOf = (copy: unknown): Json => {
    const snapshot = isJson(copy) ? copy.snapshot : null;
    assert.ok(isJson(snapshot));
    return snapshot;
  };
  const request = (kind: string) => (copy: unknown) => {
    moveOwner(
      eventsOf(copy).find(
        (event) =>
          event.kind === "actionRequested" && isJson(event.action) && event.action.kind === kind,
      )?.action,
    );
  };
  const places: readonly (readonly [string, (copy: unknown) => void])[] = [
    ["the delay's request", request("delay")],
    ["the reading time's request", request("chatPacingGate")],
    [
      "the delay's completion",
      (copy) =>
        moveOwner(eventsOf(copy).find((event) => event.kind === "actionCompleted")?.settlement),
    ],
    ["the last settlement", (copy) => moveOwner(snapshotOf(copy).lastSettlement)],
    ["the foreground action", (copy) => moveOwner(snapshotOf(copy).foregroundAction)],
  ];
  for (const [name, at] of places) {
    const copy = record();
    at(copy);
    assert.notEqual(JSON.stringify(projectRecord(copy)), projected, name);
  }
  // The rest of the interpreter's place is still dropped.
  const copy = record();
  const foreground = snapshotOf(copy).foregroundAction;
  assert.ok(isJson(foreground) && typeof foreground.scopeDepth === "number");
  foreground.scopeDepth += 1;
  assert.equal(JSON.stringify(projectRecord(copy)), projected);
});
