import assert from "node:assert/strict";
import baseTest from "node:test";

import { generateJavaScript } from "../../../src/compiler/javascript/generate.js";
import { wholeDuration } from "../../../src/duration.js";
import {
  createFreshGeneratedSession,
  type GeneratedRuntimeSession,
} from "../../../src/runtime/chain/session.js";
import type { FreshRuntimeOptions } from "../../../src/runtime/snapshot/state.js";
import { validateInstructionPlan } from "../../../src/plan/validation.js";
import { compileValidPlan } from "../../helpers/compile-valid-plan.js";
import {
  loadPlay,
  type OperationTrace,
  type PlayStep,
  type PlayTrace,
  playTrace,
} from "../../helpers/expected-play/trace.js";
import type { PlainData } from "../../helpers/generated-play/record.js";
import { eventsOf } from "../entries/hand-written.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// A say's reading time on generated code: what it waits for, how it ends, and what its text, speaker and pacing
// evaluate, each play also restored from its save at every stop, the two required equal.

const RUN = { kind: "run" } as const;
const at = (nowMs: number) => ({ kind: "observeTime", nowMs, reports: [] }) as const;

/** The projected state after `trace`'s operation `index` (from the end when negative). */
function stateAt(trace: { readonly operations: readonly OperationTrace[] }, index = -1) {
  // EVIDENCE: invariant: a trace's state is `projectRecord`'s projection of a snapshot, in today's snapshot shape.
  return trace.operations.at(index)!.state as {
    readonly status: string;
    readonly foregroundAction: {
      readonly kind: string;
      readonly actionId: number;
      readonly deadlineMs: number;
      readonly createdAtMs: number;
      readonly skippable: boolean;
    } | null;
    readonly backgroundActions: PlainData[];
    readonly liveMessages: PlainData[];
    readonly pendingTimerHandlers: PlainData[];
    readonly rng: { readonly state: number };
    readonly nextActionId: number;
    readonly currentSessionTimeMs: number;
    readonly observedSessionTimeMs: number;
    readonly lastSettlement: PlainData;
    readonly failure: { readonly code: string; readonly message: string } | null;
    readonly speakers: {
      readonly identifier: string;
      readonly properties: { readonly name: string; readonly value: PlainData }[];
    }[];
    readonly globals: { readonly name: string }[];
  };
}

/** A skip of the reading time the operation before it left. */
const skip: PlayStep = (before) => ({
  kind: "completeAction",
  request: {
    actionId: stateAt({ operations: before }).foregroundAction!.actionId,
    actionKind: "chatPacingGate",
    payload: { kind: "skip" },
  },
});

/** The observation of the deadline the operation before it left. */
const deadline: PlayStep = (before) =>
  at(stateAt({ operations: before }).foregroundAction!.deadlineMs);

/** The play of `source`, required equal when restored from its save at every stop. */
async function played(
  source: string,
  operations: readonly PlayStep[],
  fresh: FreshRuntimeOptions = {},
  compile: Parameters<typeof compileValidPlan>[1] = {},
  compileWarnings: readonly string[] = [],
): Promise<PlayTrace> {
  const plan = compileValidPlan(source, compile, compileWarnings);
  const build = await loadPlay(plan, generateJavaScript(plan));
  const plain = playTrace({ build, fresh, operations });
  const restored = playTrace({ build, fresh, operations, continued: { restoreAtStops: true } });
  assert.deepEqual(restored.operations, plain.operations, "the restored play is the plain one");
  return plain;
}

/** The projected events of `trace`'s operation `index`. */
function eventsAt(trace: PlayTrace, index: number) {
  // EVIDENCE: invariant: a trace's events are `projectRecord`'s projected event records.
  return trace.operations[index]!.events as {
    kind: string;
    text?: string;
    settlement?: { settlementKind: string; actionKind: string };
    action?: { kind: string; createdAtMs: number; deadlineMs: number };
  }[];
}

function said(trace: PlayTrace): unknown[] {
  return eventsOf(trace).flatMap((event) => (event.kind === "say" ? [event.text] : []));
}

function variable(trace: PlayTrace, name: string): PlainData | undefined {
  // EVIDENCE: invariant: a plain play's variables are main's root bindings as plain `{ name, value }` records.
  const bindings = trace.variables as { readonly name: string; readonly value: PlainData }[];
  return bindings.find((binding) => binding.name === name)?.value;
}

function property(trace: PlayTrace, speaker: string, name: string): PlainData | undefined {
  return stateAt(trace)
    .speakers.find((candidate) => candidate.identifier === speaker)
    ?.properties.find((candidate) => candidate.name === name)?.value;
}

/** The random number generator's state after a play that draws `draws` times and does nothing else, at `seed`. */
async function drawn(draws: number, seed: number): Promise<number> {
  const trace = await played(`${"let x = random()\n".repeat(draws)}exit`, [RUN], { seed });
  return stateAt(trace).rng.state;
}

test("instant stays an identifier when its pacing expression continues, and a function named instant paces", async () => {
  const compiled = compileValidPlan(
    [
      "let instant = { steps: [1 s], pause: 1 s }",
      'say "plus", instant.steps[0] + 1 s',
      'say "index", instant.steps[0]',
      'say "property", instant.pause',
      "exit",
    ].join("\n"),
  );
  const says = compiled.instructions.filter(
    (instruction): instruction is Extract<typeof instruction, { kind: "say" }> =>
      instruction.kind === "say",
  );
  assert.deepEqual(
    says.map((instruction) =>
      typeof instruction.pacing === "object" ? instruction.pacing.kind : instruction.pacing,
    ),
    ["binary", "index", "property"],
  );

  const trace = await played(
    'function instant(value) { return value }\nsay "call", instant(2 s)\nexit',
    [RUN],
  );
  assert.equal(stateAt(trace).foregroundAction?.kind, "chatPacingGate");
  assert.equal(stateAt(trace).foregroundAction?.deadlineMs, 2_000);
});

test("a say whose text draws and calls, and whose pacing calls, evaluates each once", async () => {
  const source = [
    'let log = ""',
    "function textValue {",
    "  let ignored = random()",
    '  log = "${log}text"',
    '  return "hello"',
    "}",
    "function pace {",
    '  log = "${log}pace"',
    "  return 1 s",
    "}",
    "say textValue(), pace()",
    "exit",
  ].join("\n");
  const trace = await played(source, [RUN, deadline, RUN], { seed: 77 });
  assert.deepEqual(said(trace), ["hello"]);
  assert.equal(variable(trace, "log"), "textpace");
  assert.equal(stateAt(trace).rng.state, await drawn(1, 77));
});

test("a say shows its speaker as it was before its text's call changed it, and the call runs once", async () => {
  const trace = await played(
    [
      'speaker vera { displayName: "Before" }',
      "let calls = 0",
      "function mutate {",
      "  calls = calls + 1",
      '  vera.displayName = "After"',
      '  return "hello"',
      "}",
      "say as vera mutate(), instant",
      "exit",
    ].join("\n"),
    [RUN],
  );
  const says = eventsOf(trace).filter((event) => event.kind === "say");
  assert.equal(says.length, 1);
  // EVIDENCE: invariant: a projected say event holds its text and the speaker as shown.
  const output = says[0] as { text: string; speaker: { displayName: string } };
  assert.equal(output.text, "hello");
  assert.equal(output.speaker.displayName, "Before");
  assert.equal(variable(trace, "calls"), 1);
  assert.equal(property(trace, "vera", "displayName"), "After");
});

for (const [speaker, text, pacing, expected, gateMs, compileWarnings] of [
  [
    "say as vera",
    '"${speaker.title} ${textValue()}"',
    "instant",
    "Captain hello",
    null,
    ["TSV042", "TSV043"],
  ],
  [
    "say as vera",
    '"${speaker.title} hello"',
    "pace()",
    "Captain hello",
    1_000,
    ["TSV042", "TSV043"],
  ],
  ["say as vera", '"hello"', "speaker.delay + pace()", "hello", 2_000, []],
  [
    "say",
    '"${speaker.title} ${textValue()}"',
    "instant",
    "Captain hello",
    null,
    ["TSV042", "TSV043"],
  ],
  ["say", '"hello"', "speaker.delay + pace()", "hello", 2_000, []],
] as const) {
  const name = `${speaker} ${text}, ${pacing}`;
  test(`speaker reads across calls: ${name}`, async () => {
    const trace = await played(
      [
        'speaker vera { title: "Captain"\ndelay: 1 s }',
        "speaker vera",
        'function textValue { return "hello" }',
        "function pace { return 1 s }",
        `${speaker} ${text}, ${pacing}`,
        "exit",
      ].join("\n"),
      [RUN],
      {},
      {},
      compileWarnings,
    );
    // EVIDENCE: invariant: a projected say event holds its text and the speaker as shown.
    const output = eventsOf(trace).find((event) => event.kind === "say") as
      { text: string; speaker: { identifier: string } } | undefined;
    assert.equal(output?.text, expected, name);
    assert.equal(output?.speaker.identifier, "vera", name);
    // vera.delay is 1 s and pace() returns 1 s; instant creates no reading time.
    const gate = stateAt(trace).foregroundAction;
    assert.deepEqual(
      gate?.kind === "chatPacingGate" ? [gate.deadlineMs - gate.createdAtMs] : [],
      gateMs === null ? [] : [gateMs],
      name,
    );
  });
}

test("a say whose text call waits shows its speaker's values after a restore at that wait", async () => {
  const trace = await played(
    [
      'speaker vera { title: "Captain"\ndelay: 1 s }',
      "function textValue {",
      "  wait 1 ms",
      '  return "hello"',
      "}",
      "function pace { return 1 s }",
      'say as vera "${speaker.title} ${textValue()}", speaker.delay + pace()',
      "exit",
    ].join("\n"),
    [RUN, at(1), RUN],
  );
  assert.equal(stateAt(trace, 0).foregroundAction?.kind, "delay");
  assert.deepEqual(said(trace), ["Captain hello"]);
});

test("a paced say shows its message and holds the script at the say for its reading time", async () => {
  const trace = await played('say "first"\nsay "second"\nexit', [RUN]);
  assert.deepEqual(
    eventsOf(trace).map((event) => event.kind),
    ["say", "actionRequested"],
  );
  const state = stateAt(trace);
  assert.equal(state.status, "waiting");
  assert.equal(state.foregroundAction?.kind, "chatPacingGate");
  // A fresh session's first action takes its first action ID.
  assert.equal(state.foregroundAction?.actionId, 1);
  // Default smart pacing for one word: 1500 + max(1 * 300, 5 * 30) = 1800 ms.
  assert.equal(state.foregroundAction?.deadlineMs, 1_800);
  assert.deepEqual(state.backgroundActions, []);
});

test("a skip ends the reading time and the next say runs at once", async () => {
  const trace = await played(
    'say "${["first", "first-alt"]}"\nsay "${["second", "second-alt"]}"\nexit',
    [RUN, skip, RUN],
    { seed: 77 },
  );
  assert.equal(stateAt(trace, 0).foregroundAction?.kind, "chatPacingGate");
  // The skip draws nothing: the next message is chosen when it runs.
  assert.deepEqual(stateAt(trace, 1).rng, stateAt(trace, 0).rng);
  // EVIDENCE: invariant: a trace's outcome is the operation's projected outcome record.
  const outcome = trace.operations[1]!.outcome as { kind: string };
  assert.equal(outcome.kind, "completed");
  assert.deepEqual(
    eventsAt(trace, 1).map((event) => event.settlement?.settlementKind ?? event.kind),
    ["skipped"],
  );
  const next = eventsAt(trace, 2).flatMap((event) => (event.kind === "say" ? [event.text] : []));
  assert.equal(next.length, 1);
  assert.ok(["second", "second-alt"].includes(next[0]!));
});

test("a reading time in an if, a loop, a call and a recursive call ends and the script goes on", async () => {
  for (const source of [
    'if true { say "branch" }\nsay "after"\nexit',
    'repeat 1 { say "loop" }\nsay "after"\nexit',
    'function f { say "call" }\nf()\nsay "after"\nexit',
    'function f(count) { if count == 0 { say "recursive" } else { f(count - 1) } }\nf(1)\nsay "after"\nexit',
  ]) {
    const trace = await played(source, [RUN, deadline, RUN]);
    assert.equal(stateAt(trace, 0).foregroundAction?.kind, "chatPacingGate", source);
    const after = eventsAt(trace, 2).flatMap((event) => (event.kind === "say" ? [event.text] : []));
    assert.deepEqual(after, ["after"], source);
  }
});

test("the smart reading time follows the shown text and the session's pacing settings", async () => {
  for (const [source, fresh, text, deadlineMs] of [
    ['let texts = ["short", "selected text"]\nsay "${texts}"\nexit', { seed: 77 }, "short", 1_800],
    ['say "one\\ttwo\\nthree"\nexit', {}, "one\ttwo\nthree", 2_400],
    [
      'say "hello 😀"\nexit',
      { baseDelayMs: 7, delayPerWordMs: 11, delayPerCharacterMs: 13 },
      "hello 😀",
      98,
    ],
  ] as const) {
    const trace = await played(source, [RUN], fresh);
    assert.equal(stateAt(trace).foregroundAction?.kind, "chatPacingGate", source);
    assert.equal(stateAt(trace).foregroundAction?.deadlineMs, deadlineMs, source);
    assert.deepEqual(said(trace), [text], source);
  }

  const immediate = await played('say "no gate"\nexit', [RUN], {
    baseDelayMs: 0,
    delayPerWordMs: 0,
    delayPerCharacterMs: 0,
  });
  assert.deepEqual(
    eventsOf(immediate).map((event) => event.kind),
    ["say", "exit"],
  );
  assert.equal(stateAt(immediate).nextActionId, 1);
  assert.equal(stateAt(immediate).lastSettlement, null);
});

test("a say's skip policy is its own word, else its speaker's default, else skippable", async () => {
  for (const [source, expected] of [
    ['speaker vera { defaultSaySkippable: true }\nsay unskippable "text"\nexit', false],
    ['speaker vera { defaultSaySkippable: true }\nsay as vera unskippable "text"\nexit', false],
    [
      'speaker vera { defaultSaySkippable: true }\nspeaker vera\nsay unskippable "text"\nexit',
      false,
    ],
    ['speaker vera { defaultSaySkippable: false }\nsay as vera "text"\nexit', false],
    ['speaker vera { defaultSaySkippable: true }\nsay as vera "text"\nexit', true],
    ['say "text"\nexit', true],
  ] as const) {
    const trace = await played(source, [RUN]);
    assert.equal(stateAt(trace).foregroundAction?.skippable, expected, source);
  }

  // Each message's reading time has its own skip policy.
  const sequence = await played(
    [
      "speaker vera { defaultSaySkippable: false }",
      'say as vera "first"',
      'say as vera skippable "second"',
      "exit",
    ].join("\n"),
    [RUN, deadline, RUN],
  );
  assert.equal(stateAt(sequence, 0).foregroundAction?.skippable, false);
  assert.equal(stateAt(sequence).foregroundAction?.skippable, true);

  // A host value hides the number from the compiler, which refuses a known non-boolean value itself (#552).
  const refused = await played(
    "speaker vera { defaultSaySkippable: flag }\nexit",
    [RUN],
    { globals: { flag: 1 } },
    { globals: ["flag"] },
  );
  assert.equal(stateAt(refused).status, "failed");
  assert.equal(stateAt(refused).speakers.length, 0);
  // Only the host value is a global; the failed declaration commits nothing.
  assert.deepEqual(
    stateAt(refused).globals.map((binding) => binding.name),
    ["flag"],
  );
});

test("a negative pacing fails the say before its draw and its message", async () => {
  const trace = await played(
    "speaker ada {}\nsay as ada random(), pacing\nexit",
    [RUN],
    { seed: 77, globals: { pacing: wholeDuration(-1000) } },
    { globals: ["pacing"] },
    ["TSV078"],
  );
  assert.equal(stateAt(trace).rng.state, 77);
  assert.deepEqual(
    eventsOf(trace).map((event) => event.kind),
    ["runtimeFailure"],
  );
});

for (const [scenario, source, fresh] of [
  ["unrepresentable pacing", "say random(), 9007199254740991 s\nexit", { seed: 77 }],
  [
    "non-finite pacing",
    "function dynamic(value) {\n    return value\n}\nlet zero = dynamic(0)\nsay random(), 1 s / zero\nexit",
    { seed: 77 },
  ],
  [
    "deadline past the scene-time limit",
    "say random(), 1 s\nexit",
    { seed: 77, initialSessionTimeMs: Number.MAX_SAFE_INTEGER },
  ],
] as const) {
  test(`a say fails before the draw: ${scenario}`, async () => {
    const trace = await played(source, [RUN], fresh);
    assert.equal(stateAt(trace).status, "failed", source);
    assert.equal(stateAt(trace).rng.state, 77, source);
    assert.deepEqual(
      eventsOf(trace).map((event) => event.kind),
      ["runtimeFailure"],
      source,
    );
    if ("initialSessionTimeMs" in fresh)
      assert.equal(
        stateAt(trace).failure?.message,
        "Scene time has reached its limit, so this say cannot pause. Use 'instant' instead.",
      );
  });
}

test("a say failing at its pacing undoes its text's collection changes and draw", async () => {
  // Each say draws or removes before its pacing is refused; the binding keeps its unchanged collection.
  for (const [source, items] of [
    ["let items = [1, 2]\nsay items.removeFirst(), pacing\nexit", { kind: "list", items: [1, 2] }],
    [
      'let items = dict { a: 1, b: 2 }\nsay items.remove("a"), pacing\nexit',
      {
        kind: "dict",
        entries: [
          { key: "a", value: 1 },
          { key: "b", value: 2 },
        ],
      },
    ],
  ] as const) {
    const trace = await played(
      source,
      [RUN],
      {
        seed: 77,
        baseDelayMs: 0,
        delayPerWordMs: 0,
        delayPerCharacterMs: 0,
        globals: { pacing: wholeDuration(-1000) },
      },
      { globals: ["pacing"] },
      ["TSV078"],
    );
    assert.equal(trace.ending, "failed", source);
    assert.equal(stateAt(trace).failure?.code, "TSR050", source);
    assert.equal(
      stateAt(trace).failure?.message,
      "Say pacing must be a duration of at least 0 seconds, but this is -1 second.",
      source,
    );
    assert.deepEqual(
      eventsOf(trace).map((event) => event.kind),
      ["runtimeFailure"],
      source,
    );
    assert.equal(stateAt(trace).rng.state, 77, source);
    assert.deepEqual(variable(trace, "items"), items, source);
  }
});

/** A session of generated code for `source`, run once. */
async function session(
  source: string,
  fresh: FreshRuntimeOptions = {},
  compile: Parameters<typeof compileValidPlan>[1] = {},
): Promise<GeneratedRuntimeSession> {
  const plan = compileValidPlan(source, compile);
  const running = createFreshGeneratedSession(
    await loadPlay(plan, generateJavaScript(plan)),
    fresh,
  );
  running.run();
  return running;
}

function skipOf(actionId: number) {
  return { actionId, actionKind: "chatPacingGate", payload: { kind: "skip" } };
}

function gateOf(running: GeneratedRuntimeSession) {
  const gate = running.inspectState().state.foregroundAction;
  assert.ok(gate?.kind === "chatPacingGate");
  return gate;
}

test("a say at the scene-time limit fails before its speaker warning; smart says hold and an instant one does not", async () => {
  // A speaker without a display name would warn, but the deadline past the scene-time limit refuses the say first:
  // no warning is shown.
  const refused = await played('speaker vera { }\nsay as vera "first"\nexit', [RUN], {
    initialSessionTimeMs: Number.MAX_SAFE_INTEGER,
  });
  assert.equal(stateAt(refused).failure?.code, "TSR050");
  assert.equal(
    stateAt(refused).failure?.message,
    "Scene time has reached its limit, so this say cannot pause. Use 'instant' instead.",
  );
  assert.equal(stateAt(refused).foregroundAction, null);
  assert.deepEqual(
    eventsOf(refused).map((event) => event.kind),
    ["runtimeFailure"],
  );

  // Each smart message holds the script for its reading time; the instant one after them creates none.
  const flow = await played(
    'speaker vera { }\nsay as vera "first"\nsay as vera "second"\nsay "third", instant\nexit',
    [RUN, deadline, RUN, deadline, RUN],
  );
  const kinds = (index: number) => eventsAt(flow, index).map((event) => event.text ?? event.kind);
  assert.deepEqual(kinds(0), ["developerWarning", "first", "actionRequested"]);
  assert.deepEqual(kinds(2), ["second", "actionRequested"]);
  assert.deepEqual(kinds(4), ["third", "exit"]);
  assert.equal(flow.ending, "halted");
  assert.deepEqual(stateAt(flow).backgroundActions, []);
});

test("skipping an unskippable reading time is refused and changes nothing", async () => {
  const running = await session('say unskippable "first"\nsay "second"\nexit');
  const before = running.exportSave();
  const refused = running.completeAction(skipOf(gateOf(running).actionId));
  assert.equal(refused.outcome.kind, "invalidPayload");
  assert.deepEqual(refused.events, []);
  assert.equal(running.exportSave(), before);
});

test("a late observation settles the reading time at its deadline and the wait after it starts then", async () => {
  const trace = await played('say "first"\nwait 1 s\nexit', [RUN, at(5_000), RUN]);
  assert.equal(stateAt(trace, 0).foregroundAction?.deadlineMs, 1_800);
  assert.deepEqual(
    eventsAt(trace, 1).map((event) => event.settlement?.actionKind ?? event.kind),
    ["chatPacingGate"],
  );
  // The script can continue, so scene time stops at the reading time's end until it waits again.
  const observed = stateAt(trace, 1);
  assert.deepEqual(
    [observed.status, observed.currentSessionTimeMs, observed.observedSessionTimeMs],
    ["running", 1_800, 5_000],
  );
  const exited = eventsAt(trace, 2);
  assert.deepEqual(
    exited.map((event) => event.kind),
    ["actionRequested", "actionCompleted", "exit"],
  );
  assert.deepEqual([exited[0]!.action?.createdAtMs, exited[0]!.action?.deadlineMs], [1_800, 2_800]);
  // The wait ends, and scene time catches up to the observation.
  assert.equal(stateAt(trace).currentSessionTimeMs, 5_000);
});

test("an observation while a settled reading time's continuation is pending settles nothing until the script runs", async () => {
  const trace = await played('say "first", 5 s\nwait 1 ms\nexit', [RUN, at(5_000), at(5_001), RUN]);
  assert.equal(stateAt(trace, 1).status, "running");
  assert.deepEqual(trace.operations[2]!.events, []);
  const clocks = (index: number) => stateAt(trace, index);
  assert.deepEqual(
    [clocks(2).currentSessionTimeMs, clocks(2).observedSessionTimeMs],
    [5_000, 5_001],
  );
  // The wait starts when the reading time ends; scene time then catches up through it to the exit.
  assert.deepEqual(
    eventsAt(trace, 3).map((event) => event.kind),
    ["actionRequested", "actionCompleted", "exit"],
  );
  assert.equal(clocks(3).currentSessionTimeMs, 5_001);
  assert.equal(trace.ending, "halted");
});

test("exit after a paced say ends the session only after its reading time", async () => {
  const running = await session('say "first", 5 s\nexit');
  const gate = gateOf(running);
  assert.deepEqual(running.observeTime(4_999).events, []);
  running.observeTime(gate.deadlineMs);
  const exited = running.run();
  assert.deepEqual(
    exited.events.map((event) => event.kind),
    ["exit"],
  );
  assert.equal(running.view().status, "halted");
  const replay = running.completeAction(skipOf(gate.actionId));
  assert.equal(replay.outcome.kind, "alreadySettled");
  assert.deepEqual(replay.events, []);
});

test("an exact reading time waits that long, and a zero one creates no action", async () => {
  const exact = await played('say "first", 0.5 s\nexit', [RUN]);
  assert.equal(stateAt(exact).foregroundAction?.kind, "chatPacingGate");
  assert.equal(stateAt(exact).foregroundAction?.deadlineMs, 500);
  const zero = await played('say "now", 0 s\nexit', [RUN]);
  assert.deepEqual(
    eventsOf(zero).map((event) => event.kind),
    ["say", "exit"],
  );
  assert.equal(stateAt(zero).nextActionId, 1);
  assert.equal(stateAt(zero).lastSettlement, null);
});

test("a reading time's completion is completed, then already settled, and a wait's is refused", async () => {
  const running = await session('say "first"\nwait 10 s\nexit');
  const gate = gateOf(running);
  const skipped = running.completeAction(skipOf(gate.actionId));
  assert.equal(skipped.outcome.kind, "completed");
  assert.equal(
    skipped.events.some((event) => event.kind === "playerTranscript"),
    false,
  );
  const duplicate = running.completeAction(skipOf(gate.actionId));
  assert.equal(duplicate.outcome.kind, "alreadySettled");
  assert.deepEqual(duplicate.events, []);

  running.run();
  const delay = running.inspectState().state.foregroundAction;
  assert.ok(delay?.kind === "delay");
  const before = running.exportSave();
  // A wait accepts no host completion, whatever kind the request claims.
  assert.equal(running.completeAction(skipOf(delay.actionId)).outcome.kind, "invalidPayload");
  assert.equal(running.exportSave(), before);
});

test("after each settlement its action is already settled, the one before it stale, an unknown one unknown", async () => {
  const running = await session('say "first"\nwait 1 s\nshowButton "Continue"\nexit');
  const pacing = gateOf(running);
  running.completeAction(skipOf(pacing.actionId));
  assert.equal(running.inspectState().state.lastSettlement?.actionId, pacing.actionId);
  assert.equal(running.completeAction(skipOf(pacing.actionId)).outcome.kind, "alreadySettled");

  running.run();
  const delay = running.inspectState().state.foregroundAction;
  assert.ok(delay?.kind === "delay");
  running.observeTime(1_000);
  assert.equal(running.inspectState().state.lastSettlement?.actionId, delay.actionId);
  const time = { kind: "time", currentSessionTimeMs: 1_000 };
  assert.equal(
    running.completeAction({ actionId: delay.actionId, actionKind: "delay", payload: time }).outcome
      .kind,
    "alreadySettled",
  );
  assert.equal(running.completeAction(skipOf(pacing.actionId)).outcome.kind, "staleAction");

  running.run();
  const interaction = running.inspectState().state.foregroundAction;
  assert.ok(interaction?.kind === "interaction");
  running.completeAction({
    actionId: interaction.actionId,
    actionKind: "interaction",
    interactionKind: "button",
    payload: { kind: "activate" },
  });
  assert.equal(running.inspectState().state.lastSettlement?.actionId, interaction.actionId);
  assert.equal(
    running.completeAction({ actionId: delay.actionId, actionKind: "delay", payload: time }).outcome
      .kind,
    "staleAction",
  );
  assert.equal(running.completeAction(skipOf(999)).outcome.kind, "unknownAction");
});

test("assigning a speaker's defaultSaySkippable a non-boolean fails and keeps the boolean", async () => {
  const refused = await played(
    "speaker vera { defaultSaySkippable: true }\nvera.defaultSaySkippable = answer\nexit",
    [RUN],
    { globals: { answer: "no" } },
    { globals: ["answer"] },
    ["TSV043"],
  );
  assert.equal(stateAt(refused).status, "failed");
  assert.equal(property(refused, "vera", "defaultSaySkippable"), true);
  const accepted = await played(
    "speaker vera { defaultSaySkippable: true }\nvera.defaultSaySkippable = false\nexit",
    [RUN],
  );
  assert.equal(property(accepted, "vera", "defaultSaySkippable"), false);
});

test("a reading time's malformed completion or observation is refused and changes nothing", async () => {
  const running = await session('say "first"\nexit');
  const before = running.exportSave();
  const gate = gateOf(running);
  for (const [kind, result] of [
    [
      "wrongActionKind",
      running.completeAction({
        actionId: gate.actionId,
        actionKind: "delay",
        payload: { kind: "time", currentSessionTimeMs: 0 },
      }),
    ],
    [
      "invalidPayload",
      running.completeAction({
        actionId: gate.actionId,
        actionKind: "chatPacingGate",
        payload: { kind: "wrong" },
      }),
    ],
    ["invalidPayload", running.completeAction(skipOf(0))],
    ["invalidObservation", running.observeTime(Number.POSITIVE_INFINITY)],
    ["invalidObservation", running.observeTime(-1)],
  ] as const) {
    assert.equal(result.outcome.kind, kind);
    assert.deepEqual(result.events, []);
    assert.equal(running.exportSave(), before);
  }
});

test("the second say's pacing call runs only after the first message's reading time", async () => {
  const trace = await played(
    [
      'function pace(value) {\n  say "paced", instant\n  return value\n}',
      'say "first", 5 s',
      'say "second", pace(5 s)',
      "exit",
    ].join("\n"),
    [RUN, at(5_000), RUN],
  );
  const says = (index: number) =>
    eventsAt(trace, index).flatMap((event) => (event.kind === "say" ? [event.text] : []));
  assert.deepEqual(says(0), ["first"]);
  assert.deepEqual(says(2), ["paced", "second"]);
  const gate = stateAt(trace).foregroundAction;
  assert.equal(gate?.kind, "chatPacingGate");
  assert.equal(gate!.deadlineMs - gate!.createdAtMs, 5_000);
});

test("each state of a reading time's life saves and reads back as it is", async () => {
  // `played` restores from the save at every stop and requires the save to write the same text again.
  const lives = [
    ['let line = say "first"\nline.text = "changed"\nexit', [RUN], "of a message used as a value"],
    [
      'let t = timer async 1 s { say "Ping", instant }\nsay "first"\nexit',
      [RUN, at(1_500)],
      "with a queued expiry block",
    ],
  ] as const;
  const kinds: string[] = [];
  for (const [source, operations, label] of lives) {
    const trace = await played(source, operations);
    kinds.push(`${label}: ${stateAt(trace).foregroundAction?.kind ?? "none"}`);
    const state = stateAt(trace);
    if (label === "of a message used as a value") assert.equal(state.liveMessages.length, 1);
    if (label === "with a queued expiry block") assert.equal(state.pendingTimerHandlers.length, 1);
  }
  assert.deepEqual(kinds, [
    "of a message used as a value: chatPacingGate",
    "with a queued expiry block: chatPacingGate",
  ]);
});

test("a say plan with a missing or invalid skip policy, pacing, speaker, value or span is refused at its path", () => {
  const base = compileValidPlan('speaker vera {}\nsay as vera skippable "text", 1 s\nexit');
  const sayIndex = base.instructions.findIndex((instruction) => instruction.kind === "say");
  const say = `$.instructions[${sayIndex}]`;
  // oxlint-disable-next-line typescript/no-explicit-any -- EVIDENCE: fixture table: callbacks omit fields and introduce invalid values and shapes to exercise instruction-plan validation.
  const invalidPlans: Array<[string, string, (candidate: any) => void]> = [
    [
      "missing skip policy",
      `${say}.skipPolicy`,
      (candidate) => {
        delete candidate.instructions[sayIndex].skipPolicy;
      },
    ],
    [
      "invalid skip policy",
      `${say}.skipPolicy`,
      (candidate) => {
        candidate.instructions[sayIndex].skipPolicy = "later";
      },
    ],
    [
      "missing pacing",
      `${say}.pacing`,
      (candidate) => {
        delete candidate.instructions[sayIndex].pacing;
      },
    ],
    [
      "malformed pacing expression",
      `${say}.pacing`,
      (candidate) => {
        candidate.instructions[sayIndex].pacing = { kind: "missing" };
      },
    ],
    [
      "invalid speaker",
      `${say}.speaker`,
      (candidate) => {
        candidate.instructions[sayIndex].speaker = 123;
      },
    ],
    [
      "malformed value",
      `${say}.value`,
      (candidate) => {
        candidate.instructions[sayIndex].value = { kind: "literal", value: () => "bad" };
      },
    ],
    [
      "malformed location",
      `${say}.span`,
      (candidate) => {
        candidate.instructions[sayIndex].span.so = -1;
      },
    ],
  ];
  for (const [label, path, mutate] of invalidPlans) {
    const hostile = structuredClone(base);
    mutate(hostile);
    const validation = validateInstructionPlan(hostile);
    assert.equal(validation.valid, false, label);
    assert.ok(
      validation.errors.some(
        (error) =>
          error.code === "TSC002" && (error.path === path || error.path.startsWith(`${path}.`)),
      ),
      label,
    );
  }
});
