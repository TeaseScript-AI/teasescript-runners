import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileSource } from "../../../src/compiler.js";
import type { WaitInstruction } from "../../../src/plan/model.js";
import { validateInstructionPlan } from "../../../src/plan/validation.js";
import {
  createFreshGeneratedSession,
  type GeneratedRuntimeSession,
  restoreGeneratedSession,
} from "../../../src/runtime/chain/session.js";
import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import { compileValidPlan as plan } from "../../helpers/compile-valid-plan.js";
import { playContinued } from "../../helpers/runtime/emitted-play.js";
import { FRESH, generated, opened } from "./timer-play.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

const SEEDS = [0x1234_5678, 0x9e37_79b9, 0x0bad_f00d, 0x7fff_ffff, 0xdead_beef, 0x0f0f_0f0f];

function delayAction(session: GeneratedRuntimeSession) {
  const view = session.view();
  assert.equal(view.status, "waiting");
  assert.ok(view.foregroundAction?.kind === "delay");
  return view.foregroundAction;
}

/** Sessions of `source`'s build with no reading times, each run with a seed to its first stop. */
async function starter(
  source: string,
  globals: Record<string, SerializableRuntimeValue> = {},
  warnings: readonly string[] = [],
) {
  const build = await generated(source, warnings, globals);
  return (seed = SEEDS[0]!) => {
    const session = createFreshGeneratedSession(build, { ...FRESH, seed, globals });
    const { events } = session.run();
    return { build, session, events };
  };
}

async function start(source: string, seed = SEEDS[0]!) {
  return (await starter(source))(seed);
}

function diagnostics(source: string): string[] {
  const result = compileSource(source);
  assert.equal(result.plan, null, `${JSON.stringify(source)} must not compile`);
  return result.diagnostics.map(({ code, span }) =>
    located(code, span.start.offset, span.end.offset),
  );
}

function located(code: string, start: number, end: number): string {
  return `${code} ${start}-${end}`;
}

function expectedAt(source: string, code: string, subject: string): string {
  const start = source.lastIndexOf(subject);
  assert.ok(start >= 0, `${JSON.stringify(subject)} must occur in ${JSON.stringify(source)}`);
  return located(code, start, start + subject.length);
}

test("timer compiles fixed seconds and integer-second ranges into visible foreground delays", async () => {
  const compiled = plan("timer 3 s\ntimer (5..10) s\ntimer (5..=10) s\nwait 2 s\nexit");
  const waits = compiled.instructions.filter(
    (instruction): instruction is WaitInstruction => instruction.kind === "wait",
  );
  assert.deepEqual(
    waits.map((instruction) => instruction.display),
    ["visible", "visible", "visible", "hidden"],
  );

  const { session, events } = await start('timer 3 s\nsay "after"\nexit');
  const action = delayAction(session);
  assert.equal(action.display, "visible");
  assert.equal(action.createdAtMs, 0);
  assert.equal(action.deadlineMs, 3_000);
  assert.deepEqual(
    events.map((event) => event.kind),
    ["actionRequested"],
  );
  assert.ok(events[0]?.kind === "actionRequested");
  assert.equal(events[0].action.kind === "delay" && events[0].action.display, "visible");

  assert.equal(delayAction((await start("wait 3 s\nexit")).session).display, "hidden");
});

test("timer blocks until an explicit observation reaches its deadline", async () => {
  const { session } = await start('timer 2 s\nsay "after"\nexit');
  const early = session.observeTime(1_999, []);
  assert.equal(session.view().status, "waiting");
  assert.deepEqual(early.events, []);
  assert.deepEqual(session.run().events, []);

  const due = session.observeTime(2_000, []);
  assert.equal(session.view().status, "running");
  assert.equal(session.view().foregroundAction, null);
  assert.deepEqual(
    due.events.map((event) => event.kind),
    ["actionCompleted"],
  );
  const done = session.run();
  assert.equal(session.view().status, "halted");
  assert.deepEqual(
    done.events.map((event) => (event.kind === "say" ? event.text : event.kind)),
    ["after", "exit"],
  );
});

test("timer ranges draw one whole second from the session RNG in source order", async () => {
  const exclusive = new Set<number>();
  const inclusive = new Set<number>();
  const [exclusiveStart, inclusiveStart] = [
    await starter("timer (5..7) s\nexit"),
    await starter("timer (5..=7) s\nexit"),
  ];
  for (const seed of SEEDS) {
    for (let offset = 0; offset < 40; offset += 1) {
      const runSeed = (seed + offset * 0x10_0001) >>> 0 || 1;
      exclusive.add(delayAction(exclusiveStart(runSeed).session).deadlineMs);
      inclusive.add(delayAction(inclusiveStart(runSeed).session).deadlineMs);
    }
  }
  assert.deepEqual([...exclusive].sort(), [5_000, 6_000]);
  assert.deepEqual([...inclusive].sort(), [5_000, 6_000, 7_000]);

  const [timerStart, referenceStart] = [
    await starter("timer (10..=20) s\nexit"),
    await starter("let drawn = randomInteger(10..=20)\nwait drawn s\nexit"),
  ];
  for (const seed of SEEDS) {
    const timer = timerStart(seed).session;
    const reference = referenceStart(seed).session;
    assert.equal(delayAction(timer).deadlineMs, delayAction(reference).deadlineMs);
    assert.deepEqual(
      timer.inspectState().state.rng,
      reference.inspectState().state.rng,
      "exactly one RNG draw",
    );
    assert.equal(timerStart(seed).session.exportSave(), timer.exportSave(), "deterministic");
  }

  // Duration expressions evaluate before the draw; draws follow source order.
  const ordered = await start(
    'let first = randomInteger(1..=100)\ntimer (first..first + 50) s\nsay "${randomInteger(1..=100)}"\nexit',
    SEEDS[1],
  );
  const reference = await start(
    'let first = randomInteger(1..=100)\nlet drawn = randomInteger(first..first + 50)\nwait drawn s\nsay "${randomInteger(1..=100)}"\nexit',
    SEEDS[1],
  );
  assert.equal(delayAction(ordered.session).deadlineMs, delayAction(reference.session).deadlineMs);
  const laterDraw = ({ session }: typeof ordered): string => {
    session.observeTime(1_000_000, []);
    const say = session.run().events.find((event) => event.kind === "say");
    assert.ok(say?.kind === "say");
    return say.text;
  };
  const drawn = laterDraw(ordered);
  assert.match(drawn, /^\d+$/u);
  assert.equal(drawn, laterDraw(reference));
});

test("a pending timer's save restores without a redraw or duplicate request", async () => {
  const begin = await starter('timer (30..=90) s\nsay "after"\nexit');
  for (const seed of SEEDS) {
    const { build, session } = begin(seed);
    const action = delayAction(session);
    const save = session.exportSave();
    const restored = restoreGeneratedSession(build, save);
    assert.equal(restored.exportSave(), save);

    assert.deepEqual(restored.run().events, [], "restore neither re-requests nor settles");
    assert.deepEqual(restored.view().foregroundAction, action);

    restored.observeTime(action.deadlineMs - 1, []);
    assert.equal(restored.view().status, "waiting");
    restored.observeTime(action.deadlineMs, []);
    assert.equal(restored.inspectState().state.lastSettlement?.actionId, action.actionId);
    restored.run();
    assert.equal(restored.view().status, "halted");
  }
});

test("timers resume alike from a save at every stop in loops, calls, and before exit", async () => {
  const result = await playContinued(
    [
      "function countdown(seconds) {",
      '    say "Hold for ${seconds} seconds."',
      "    timer seconds s",
      "    return seconds",
      "}",
      "let total = 0",
      "repeat 2 {",
      "    timer (1..=3) s",
      "    total = total + countdown(2)",
      "}",
      'say "total ${total}"',
      "timer (4..8) s",
      "exit",
    ].join("\n"),
    { scenarioName: "blocking timer equivalence" },
  );
  const requested = result.events.filter((event) => event.kind === "actionRequested");
  assert.equal(requested.length, 5);
  assert.ok(
    requested.every((event) => event.action.kind === "delay" && event.action.display === "visible"),
  );
  assert.equal(result.events.filter((event) => event.kind === "actionCompleted").length, 5);
  assert.equal(result.events.at(-1)?.kind, "exit");
});

test("a blocking timer after a paced say starts only when the say's reading time ends", async () => {
  const { build, session } = await opened('say "hello there"\ntimer 1 s\nsay "after"\nexit');
  session.run();
  const gate = session.view().foregroundAction;
  assert.ok(gate?.kind === "chatPacingGate");
  assert.deepEqual(session.view().backgroundActions, []);

  const restored = restoreGeneratedSession(build, session.exportSave());
  restored.observeTime(gate.deadlineMs, []);
  restored.run();
  const timer = delayAction(restored);
  assert.equal(timer.createdAtMs, gate.deadlineMs);
  assert.equal(timer.deadlineMs, gate.deadlineMs + 1_000);

  restored.observeTime(timer.deadlineMs, []);
  const done = restored.run();
  assert.deepEqual(
    done.events.flatMap((event) => (event.kind === "say" ? [event.text] : [])),
    ["after"],
  );
});

test("zero timers are immediate and create no action", async () => {
  const { session, events } = await start('timer 0 s\nsay "now"\nexit');
  assert.equal(session.view().status, "halted");
  assert.equal(session.inspectState().state.nextActionId, 1);
  assert.deepEqual(
    events.map((event) => event.kind),
    ["say", "exit"],
  );
});

for (const [source, code, subject] of [
  ["timer", "TSP012", ""],
  ["timer(10)", "TSP034", "10"],
  ["timer(duration: 1 s, repeat: yes)", "TSP034", "yes"],
  ["timer(duration: 1 s, speed: 2)", "TSP034", "speed"],
  ['timer(label: "x")', "TSP034", 'timer(label: "x")'],
  ["timer 10 s { exit }", "TSV033", "{ exit }"],
  ["timer(duration: 1 s, repeat: true)", "TSV033", "timer(duration: 1 s, repeat: true)"],
  [
    "timer(duration: 1 s, priorityInterrupt: true)",
    "TSV033",
    "timer(duration: 1 s, priorityInterrupt: true)",
  ],
  [
    "timer(duration: 1 s, async: true, priorityInterrupt: true)",
    "TSV033",
    "timer(duration: 1 s, async: true, priorityInterrupt: true)",
  ],
  ["timer(duration: 1 s, async: true, priorityInterrupt: 1 < 2) { exit }", "TSP034", "1 < 2"],
  ["let t = timer 10 s", "TSV033", "timer 10 s"],
  ['timer(duration: 1 s, display: "loud")', "TSV068", '"loud"'],
  ["timer 10 s ms", "TSP033", "ms"],
  ["timer -1 s", "TSV011", "-1 s"],
  ["timer (1.5..3) s", "TSV010", "1.5"],
  ["timer (-2..3) s", "TSV010", "-2..3"],
  ["timer (5..5) s", "TSV010", "5..5"],
  ["timer (6..=5) s", "TSV010", "6..=5"],
  ["let timer = 1", "TSV001", "timer"],
  // Async handle members, handler scope, and repeating-timer rules.
  ["let t = timer async 5 s\nt.restart()", "TSV034", "restart"],
  // A block shares the locals of the code that creates it, not those of another function (V30 §14).
  [
    'function g {\n  let other = 1\n}\nfunction f {\n  timer async 1 s { say "${other}" }\n}',
    "TSV002",
    "other",
  ],
  ["timer async 1 s { return 5 }", "TSV033", "5"],
  [
    "timer(duration: 1 s, async: true, repeat: true)\ntimer(duration: 0 s, async: true, repeat: true)",
    "TSV011",
    "0 s",
  ],
  ["timer(duration: 1 s, display: 5)", "TSV068", "5"],
  ["let t = timer async 5 s\n(t).bogus()", "TSV034", "bogus"],
  ["let t = timer async 5 s\nt.remaining = 1", "TSV041", "1"],
  ["let t = timer async 5 s\nt.display = 1", "TSV041", "1"],
  ["let t = timer async 5 s\nt.pause(1)", "TSV034", "pause"],
  ["timer(duration: (0..2) s, async: true, repeat: true)", "TSV010", "0..2"],
] as const) {
  test(`timer diagnostic ${code}: ${source.replaceAll("\n", " ")}`, () => {
    const found = diagnostics(source);
    const expected = expectedAt(source, code, subject);
    assert.ok(
      found.includes(expected),
      `${JSON.stringify(source)}: ${expected} not in ${found.join(" | ")}`,
    );
  });
}

const dynamic = "function dynamic(value) {\n  return value\n}\n";

async function rejectedDuration(
  source: string,
  code: string,
  subject: string,
  globals: Record<string, SerializableRuntimeValue> = {},
  warnings: readonly string[] = [],
) {
  const begin = await starter(source, globals, warnings);
  for (const seed of SEEDS) {
    const { build, session, events } = begin(seed);
    const { state } = session.inspectState();
    assert.equal(session.view().status, "failed", source);
    assert.equal(state.nextActionId, 1, source);
    assert.deepEqual(
      state.rng,
      createFreshGeneratedSession(build, { ...FRESH, seed, globals }).inspectState().state.rng,
      `${source}: rejection happens before any RNG draw`,
    );
    const failure = events.at(-1);
    assert.ok(failure?.kind === "runtimeFailure", source);
    assert.equal(
      located(failure.code, failure.span.start.offset, failure.span.end.offset),
      expectedAt(source, code, subject),
      source,
    );
  }
}

test("invalid dynamic timer durations fail deterministically before any action", async () => {
  await rejectedDuration("timer d s\nexit", "TSR050", "d", { d: -1 }, ["TSV078"]);
  await rejectedDuration(`${dynamic}let a = dynamic(3)\ntimer (a..a) s\nexit`, "TSR041", "a..a");
  await rejectedDuration(`${dynamic}let a = dynamic(0.5)\ntimer (a..3) s\nexit`, "TSR045", "a..3");
  const source = "timer (a..3) s\nexit";
  await rejectedDuration(source, "TSR050", "a..3", { a: -3 });
  // A range below zero names its own rule, not the kinds a duration may be.
  assert.equal(
    (await starter(source, { a: -3 }))().session.view().failure?.message,
    "A timer range must not start below 0, but this range is -3..3.",
  );
});

test("a timer rejects a text duration before any action", async () => {
  await rejectedDuration("timer d\nexit", "TSR050", "d", { d: "soon" }, ["TSV078"]);
});

test("a wait rejects a range without a unit before any action", async () => {
  const d = { kind: "range", start: 1, end: 3, inclusive: false } as const;
  await rejectedDuration("wait d\nexit", "TSR050", "d", { d }, ["TSV078"]);
});

test("a plan's wait is checked against its own rules", () => {
  // Each variant names the rejected field; an unknown key is reported at the instruction itself.
  const compiled = plan("timer 5 s\nexit");
  const planVariants: ReadonlyArray<
    readonly [field: string, mutate: (instruction: Record<string, unknown>) => void]
  > = [
    ["display", (instruction) => delete instruction.display],
    ["display", (instruction) => (instruction.display = "loud")],
    ["unit", (instruction) => (instruction.unit = "days")],
    ["label", (instruction) => delete instruction.label],
    ["command", (instruction) => (instruction.command = "sleep")],
    ["", (instruction) => (instruction.extra = true)],
  ];
  for (const [field, mutate] of planVariants) {
    const candidate = jsonRecord(JSON.parse(JSON.stringify(compiled)));
    const instructions = candidate.instructions;
    assert.ok(Array.isArray(instructions));
    const index = instructions.findIndex((entry) => jsonRecord(entry).kind === "wait");
    mutate(jsonRecord(instructions[index]));
    const fieldPath = `$.instructions[${index}]${field === "" ? "" : `.${field}`}`;
    assert.ok(
      validateInstructionPlan(candidate).errors.some(
        (error) => error.code === "TSC002" && error.path === fieldPath,
      ),
      `plan validation must reject ${fieldPath}`,
    );
  }
});

function jsonRecord(value: unknown): Record<string, unknown> {
  assert.ok(typeof value === "object" && value !== null && !Array.isArray(value));
  // EVIDENCE: fixture: the value is a parsed JSON object, checked as a non-array object above.
  return value as Record<string, unknown>;
}
