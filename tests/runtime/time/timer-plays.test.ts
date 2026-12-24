import assert from "node:assert/strict";
import baseTest from "node:test";

import { createFreshGeneratedSession } from "../../../src/runtime/chain/session.js";
import { createXorShift32State, nextXorShift32 } from "../../../src/runtime/random/random.js";
import type { PlayStep } from "../../helpers/expected-play/trace.js";
import type { PlainData } from "../../helpers/generated-play/record.js";
import {
  answer,
  assertSequencesRise,
  at,
  events,
  FRESH,
  generated,
  outcomeAt,
  RUN,
  said,
  serviced,
  shownTimerProperties,
  stateAt,
  timed,
  timeline,
  timers,
  warnings,
} from "./timer-play.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// Async and blocking timers on generated code: handles, their lifecycle, rounds and draws, and expiry blocks that
// interrupt asks and waits, each play also restored from its save at every stop, the two required equal.

test("a blocking timer evaluates a named display expression like an async timer", async () => {
  // Operands written out of order are still evaluated in source order, and the display shows the evaluated value.
  const order = await timed(
    'let log = ""\nfunction mode { log = "${log}display "\nreturn "mystery" }\nfunction seconds { log = "${log}duration "\nreturn 1 s }\ntimer(display: mode(), duration: seconds())\nsay log\nexit',
    timeline(1_000),
  );
  assert.equal(stateAt(order, 0).foregroundAction?.kind, "delay");
  assert.equal(stateAt(order, 0).foregroundAction?.display, "mystery");
  assert.equal(stateAt(order, 0).foregroundAction?.deadlineMs, 1_000);
  assert.deepEqual(said(order), ["display duration "]);

  const invalid = await timed('let mode = "loud"\ntimer(duration: 1 s, display: mode)\nexit', [
    RUN,
  ]);
  assert.equal(invalid.failure?.code, "TSR050");
});

test("a timer's label shows its value as a text field does", async () => {
  // V30 §16: a blocking and an asynchronous timer's label is a text field, which shows a number or `null` as text.
  const blocking = await timed("timer(duration: 1 ms, label: null)\nexit", [RUN]);
  assert.equal(stateAt(blocking).foregroundAction?.label, "null");
  const started = await timed(
    "let n = 3\ntimer(async: true, duration: 1 s, label: n)\nwait 2 s\nexit",
    [RUN],
  );
  assert.deepEqual(
    timers(stateAt(started)).map((action) => action.timer.label),
    ["3"],
  );
});

test("a whole-second range may carry a trailing seconds unit", async () => {
  const trace = await timed("timer (5..10) s\nexit", [RUN]);
  const action = stateAt(trace).foregroundAction!;
  assert.equal(action.kind, "delay");
  const seconds = (action.deadlineMs - action.createdAtMs) / 1_000;
  assert.ok(Number.isInteger(seconds) && seconds >= 5 && seconds < 10, String(seconds));
});

test("nested timers created by an expiry block leave the terminal wait valid", async () => {
  const trace = await timed(
    "timer async 1 s {\n  timer async 1 s\n}\nwait 3 s\nexit",
    timeline(1_000, 3_000),
  );
  assert.equal(trace.ending, "halted");
  const requested = events(trace).flatMap((event) =>
    event.kind === "actionRequested" ? [event.action] : [],
  );
  const started = requested.filter((action) => action.kind === "timer");
  const delay = requested.find((action) => action.kind === "delay")!;
  // The outer timer starts at 0 ms; its expiry block starts the nested one-second timer at 1000 ms.
  assert.deepEqual(
    started.map((action) => [action.createdAtMs, action.timer.deadlineMs]),
    [
      [0, 1_000],
      [1_000, 2_000],
    ],
  );
  assert.notEqual(started[0]!.actionId, started[1]!.actionId);
  assert.notEqual(started[0]!.timer.timerId, started[1]!.timer.timerId);
  assert.deepEqual(
    events(trace).flatMap(({ kind, settlement }) =>
      kind === "actionCompleted" && "completedAtMs" in settlement
        ? [[settlement.actionId, settlement.settlementKind, settlement.completedAtMs]]
        : [],
    ),
    [
      [started[0]!.actionId, "finished", 1_000],
      [started[1]!.actionId, "finished", 2_000],
      [delay.actionId, "completed", 3_000],
    ],
  );
  assert.equal(events(trace).filter((event) => event.kind === "exit").length, 1);
});

test("an async timer returns a typed handle whose reads follow scene time", async () => {
  const trace = await timed(
    [
      'let t = timer async mystery 10 s "Deadline"',
      'say "${t.state} ${t.display} ${t.label} ${t.remaining} ${t.elapsed} ${t.remaining > 9 s}"',
      "wait 4 s",
      'say "${t.remaining} ${t.elapsed}"',
      "wait 7 s",
      'say "${t.state} ${t.remaining} ${t.elapsed}"',
      "exit",
    ].join("\n"),
    timeline(4_000, 11_000),
    { compileWarnings: shownTimerProperties(1) },
  );
  assert.deepEqual(said(trace), [
    "running mystery Deadline 10 seconds 0 seconds true",
    "6 seconds 4 seconds",
    "finished 0 seconds 10 seconds",
  ]);
  assert.equal(trace.ending, "halted");
  assert.ok(
    events(trace).some(
      ({ kind, settlement }) =>
        kind === "actionCompleted" &&
        settlement.actionKind === "timer" &&
        settlement.settlementKind === "finished",
    ),
  );
});

test("pause, resume, and stop follow the four lifecycle states with idempotent no-ops", async () => {
  const trace = await timed(
    [
      "let t = timer async 10 s",
      "wait 2 s",
      "t.pause()",
      "t.pause()",
      "wait 5 s",
      'say "${t.state} ${t.remaining} ${t.elapsed}"',
      "t.resume()",
      "t.resume()",
      "wait 1 s",
      'say "${t.state} ${t.remaining} ${t.elapsed}"',
      "t.stop()",
      "t.stop()",
      'say "${t.state} ${t.remaining} ${t.elapsed}"',
      "t.resume()",
      "t.pause()",
      "t.remaining += 5 s",
      't.display = "hidden"',
      "t.repeatDuration = 5 s",
      'say "${t.state} ${t.remaining}"',
      "exit",
    ].join("\n"),
    timeline(2_000, 7_000, 8_000),
  );
  assert.deepEqual(said(trace), [
    "paused 8 seconds 2 seconds",
    "running 7 seconds 3 seconds",
    "stopped 0 seconds 3 seconds",
    "stopped 0 seconds",
  ]);
  assert.deepEqual(
    warnings(trace),
    Array.from({ length: 5 }, () => "TSW010"),
  );
  assert.equal(trace.ending, "halted");
});

test("adjusting remaining changes only the current round and zero expires it immediately", async () => {
  const trace = await timed(
    [
      "let fired = 0",
      "let t = timer async 10 s {",
      "  fired += 1",
      "}",
      "t.remaining -= 4 s",
      'say "${t.remaining}"',
      "t.pause()",
      "t.remaining = 20 s",
      'say "${t.state} ${t.remaining}"',
      "t.remaining -= 1 h",
      'say "${t.state} ${t.remaining} fired ${fired}", instant',
      "wait 1 s",
      'say "fired ${fired}"',
      "exit",
    ].join("\n"),
    timeline(1_000),
  );
  assert.deepEqual(said(trace), [
    "6 seconds",
    "paused 20 seconds",
    "finished 0 seconds fired 1",
    "fired 1",
  ]);
});

test("an answer added to a timer's remaining time adds to the time read before the question", async () => {
  // V30 §5, in a script without a block: 60 s read, then 20 s of thinking and the answer 10.
  for (const statement of [
    't.remaining += askInteger("Extra?") * 1 s',
    't.remaining = t.remaining + askInteger("Extra?") * 1 s',
  ]) {
    const trace = await timed(
      `let t = timer(duration: 60 s, async: true)\n${statement}\nsay "\${t.remaining}", instant\nexit`,
      [RUN, at(20_000), answer("10", "number"), RUN],
      { fork: true },
    );
    assert.deepEqual(said(trace), ["Extra?", "1 minute 10 seconds"], statement);
  }
});

test("a += adds to the value read before a zero timer in its right side starts its block", async () => {
  // V30 §5: 1 read, then the block stores 100, then 1 + 1 is stored.
  const trace = await timed(
    'let o = { n: 1 }\no.n += [timer(duration: 0 s, async: true) { o.n = 100 }].length\nsay "${o.n}", instant\nexit',
    [RUN],
  );
  assert.deepEqual(said(trace), ["2"]);
});

test("a paused repeating timer expiring at zero stays paused with a full next round", async () => {
  const trace = await timed(
    [
      "let t = timer(duration: 3 s, async: true, repeat: true)",
      "t.pause()",
      "t.remaining = 0 s",
      'say "${t.state} ${t.remaining}"',
      "t.repeatDuration = 5 s",
      "t.resume()",
      "wait 4 s",
      'say "${t.remaining} ${t.elapsed}"',
      "exit",
    ].join("\n"),
    timeline(3_000, 4_000),
  );
  assert.deepEqual(said(trace), ["paused 3 seconds", "4 seconds 4 seconds"]);
});

test("repeating ranges redraw each round from the session RNG, including during catch-up", async () => {
  const source = [
    "let rounds = []",
    "let t = timer(duration: (1..=4) s, async: true, repeat: true) {",
    "  rounds.add(t.elapsed)",
    '  say "${t.elapsed}"',
    "}",
    "wait 30 s",
    'say "${rounds.length}"',
    "exit",
  ].join("\n");
  const late = await timed(source, timeline(30_000));
  // Stepwise: each round's expiry and the wait's end observed on time, 13 deadlines from this seed.
  const stepwise = await timed(source, serviced(13));
  // The same seed gives the same rounds, draws, and output whether time is observed late or stepwise.
  assert.deepEqual(events(late), events(stepwise));
  assert.deepEqual(stateAt(late), stateAt(stepwise));
  assert.deepEqual(late.variables, stepwise.variables);

  const lines = said(late);
  const expiriesMs = lines
    .slice(0, -1)
    .map((text) => Number(text.replace(/ seconds?$/u, "")) * 1_000);
  assert.equal(lines.at(-1), String(expiriesMs.length));
  const roundsMs = expiriesMs.map((ms, index) => ms - (expiriesMs[index - 1] ?? 0));
  // Every round lasts whole seconds in 1..=4, and rounds keep expiring until the wait ends.
  assert.ok(
    roundsMs.every((ms) => ms % 1_000 === 0 && ms >= 1_000 && ms <= 4_000),
    String(roundsMs),
  );
  assert.ok(30_000 - expiriesMs.at(-1)! < 4_000, String(expiriesMs));
  // Later rounds are drawn again from the session RNG instead of repeating the first round: one draw per round, with
  // the range's inclusive upper bound still reachable.
  assert.ok(new Set(roundsMs).size > 1, String(roundsMs));
  assert.ok(roundsMs.slice(1).includes(4_000), String(roundsMs));
  // EVIDENCE: invariant: a projected state's generator is today's `xorshift32-v1` state record.
  const first = stateAt(late, 0).rng as { algorithm: string; state: number };
  const expected = createXorShift32State(first.state);
  for (let round = 0; round < expiriesMs.length; round += 1) nextXorShift32(expected);
  assert.deepEqual(stateAt(late).rng, { ...expected });
});

test("an expiry block interrupts an unanswered ask and the prompt returns afterwards", async () => {
  const trace = await timed(
    [
      "let t = timer async 5 s {",
      '  say "Hurry up.", instant',
      "  wait 2 s",
      '  say "Still waiting."',
      "}",
      'let name = askText "Name?"',
      'say "Hello ${name}"',
      "exit",
    ].join("\n"),
    [RUN, at(5_000), RUN, answer("Early"), at(7_000), RUN, answer("Ada"), RUN],
  );
  const prompt = stateAt(trace, 0).foregroundAction!;
  assert.equal(prompt.kind, "interaction");
  assert.equal(stateAt(trace, 2).foregroundAction?.kind, "delay", "the block now waits");
  assert.equal(outcomeAt(trace, 3), "suspendedAction", "the interrupted prompt is inert");
  // The prompt stood still for the two seconds the block ran.
  assert.deepEqual(
    stateAt(trace, 5).foregroundAction,
    { ...prompt, pausedMs: 2_000 },
    "the same prompt is re-presented",
  );
  assert.equal(outcomeAt(trace, 6), "completed");
  // The question is said once; the returning field does not say it again.
  assert.deepEqual(said(trace), ["Name?", "Hurry up.", "Still waiting.", "Hello Ada"]);
  assert.equal(trace.ending, "halted");
});

test("an expiry block that changes the default speaker leaves the interrupted ask's speaker", async () => {
  const trace = await timed(
    [
      "speaker mistress {}",
      "speaker guide {}",
      "speaker mistress",
      "let t = timer async 5 s {",
      "  speaker guide",
      "  wait 2 s",
      "}",
      'let name = askText "Name?"',
      'say "Hello ${name}"',
      "exit",
    ].join("\n"),
    [RUN, at(5_000), RUN, at(7_000), RUN, answer("Ada"), RUN],
  );
  const speakerId = (identifier: string) =>
    stateAt(trace, 0).speakers.find((speaker) => speaker.identifier === identifier)?.id;
  const prompt = stateAt(trace, 0).foregroundAction!;
  assert.equal(prompt.kind, "interaction");
  assert.equal(prompt.speakerId, speakerId("mistress"));
  assert.equal(stateAt(trace, 2).foregroundAction?.kind, "delay", "the block now waits");
  // The prompt stood still for the two seconds the block ran.
  assert.deepEqual(
    stateAt(trace, 4).foregroundAction,
    { ...prompt, pausedMs: 2_000 },
    "the same prompt is re-presented",
  );
  assert.equal(stateAt(trace, 4).defaultSpeaker, speakerId("guide"));
  assert.equal(outcomeAt(trace, 5), "completed");
  assert.deepEqual(
    events(trace).flatMap((event) =>
      event.kind === "say" ? [`${event.speaker?.identifier}: ${event.text}`] : [],
    ),
    ["mistress: Name?", "guide: Hello Ada"],
  );
});

test("exit in an expiry block cancels the interrupted ask without assigning it", async () => {
  const trace = await timed(
    [
      "let t = timer async 5 s {",
      '  say "Too slow."',
      "  exit",
      "}",
      'let name = askText "Name?"',
      'say "never ${name}"',
      "exit",
    ].join("\n"),
    [RUN, at(5_000), RUN, answer("late")],
  );
  assert.equal(stateAt(trace, 0).foregroundAction?.kind, "interaction");
  assert.deepEqual(said(trace), ["Name?", "Too slow."]);
  assert.equal(stateAt(trace, 2).status, "halted");
  assert.equal(events(trace, 2).at(-1)?.kind, "exit");
  assert.equal(outcomeAt(trace, 3), "staleAction");
});

test("an interrupted wait stands still and continues with its remaining time after the block", async () => {
  const trace = await timed(
    [
      "let t = timer async 1 s {",
      '  say "block start"',
      "  wait 5 s",
      '  say "block end"',
      "}",
      "wait 3 s",
      'say "main after wait"',
      "exit",
    ].join("\n"),
    timeline(1_000, 3_000, 6_000, 7_999, 8_000),
  );
  const wait = stateAt(trace, 0).foregroundAction!;
  // The main wait would have ended at 3 s; it stands still while the block runs.
  assert.equal(
    events(trace, 4).some(
      ({ kind, settlement }) => kind === "actionCompleted" && settlement.actionId === wait.actionId,
    ),
    false,
  );
  assert.deepEqual(said(trace, 4), ["block start"], "the interrupted path stays suspended");
  assert.deepEqual(said(trace, 6), ["block start", "block end"]);
  // It had two of its three seconds left when the block started at 1 s, and the block ended at 6 s.
  const resumed = stateAt(trace, 6).foregroundAction!;
  assert.equal(resumed.actionId, wait.actionId);
  assert.equal(resumed.kind, "delay");
  assert.equal(resumed.deadlineMs, 8_000);
  assert.deepEqual(said(trace, 8), ["block start", "block end"]);
  assert.deepEqual(said(trace), ["block start", "block end", "main after wait"]);
});

test("expiry blocks run one at a time in due order, and later expiries queue behind a waiting block", async () => {
  const trace = await timed(
    [
      'let a = timer async 3 s { say "A" }',
      "let b = timer async 1 s {",
      '  say "B start"',
      "  wait 5 s",
      '  say "B end"',
      "}",
      'let c = timer async 2 s { say "C" }',
      "wait 20 s",
      'say "main"',
      "exit",
    ].join("\n"),
    timeline(10_000, 24_999, 25_000),
  );
  // B's wait ends at 6 s, so a late observation at 10 s runs the whole block and then the queued C and A.
  assert.deepEqual(said(trace, 2), ["B start", "B end", "C", "A"]);
  // The main wait stood still for the five seconds B ran, so it ends at 25 s instead of 20 s.
  assert.deepEqual(said(trace, 4), ["B start", "B end", "C", "A"]);
  assert.deepEqual(said(trace), ["B start", "B end", "C", "A", "main"]);
});

test("stop cancels queued expiry blocks of that timer only", async () => {
  // fast's second block waits 2 s, so its next round and other's expiry queue behind it before it stops fast.
  const trace = await timed(
    [
      "let count = 0",
      "let fast = timer(duration: 1 s, async: true, repeat: true) {",
      "  count += 1",
      "  if count == 2 {",
      "    wait 2 s",
      "    fast.stop()",
      "  }",
      "}",
      'let other = timer async 3 s { say "other ${count}" }',
      "wait 10 s",
      'say "count ${count} ${fast.state}"',
      "exit",
    ].join("\n"),
    timeline(10_000, 20_000),
    { compileWarnings: [] },
  );
  assert.deepEqual(said(trace), ["other 2", "count 2 stopped"]);
});

test("stop() on a finished timer cancels its queued expiry block; the timer stays finished without a warning", async () => {
  const source = [
    "function start {",
    '  let note = "never"',
    "  let started = timer async 500 ms {",
    '    say "${note}"',
    "  }",
    "  return started",
    "}",
    "let t = start()",
    "timer async 400 ms {",
    "  wait 200 ms",
    "  t.stop()",
    "  t.stop()",
    '  say "${t.state} ${t.remaining}"',
    "  wait 100 ms",
    "}",
    "wait 2 s",
    "exit",
  ].join("\n");
  // The block waits from 400 ms to 600 ms; t finishes at 500 ms and its block queues behind it.
  const compileWarnings: string[] = [];
  const trace = await timed(source, timeline(600, 700, 2_300), { compileWarnings });
  assert.deepEqual(said(trace, 2), ["finished 0 seconds"]);
  assert.deepEqual(stateAt(trace, 2).pendingTimerHandlers, []);
  assert.deepEqual(said(trace), ["finished 0 seconds"]);
  assert.deepEqual(warnings(trace), []);
  assert.equal(trace.ending, "halted");

  // Cancelling the block also releases the function's record that only the block shared, as the save while the block
  // still waits shows.
  const session = createFreshGeneratedSession(await generated(source, compileWarnings), FRESH);
  session.run();
  session.observeTime(600);
  session.run();
  // EVIDENCE: fixture: a generated save is plain JSON data whose state holds its records' `scopes`.
  const saved = JSON.parse(session.exportSave()) as { state: { scopes: PlainData[] } };
  assert.deepEqual(saved.state.scopes, []);
});

test("a forced expiry runs its block before exit, and exit stops the timers still running", async () => {
  const trace = await timed(
    [
      'let later = timer async 100 s { say "never" }',
      'let now = timer async 50 s { say "forced ${later.state}" }',
      "now.remaining = 0 s",
      "exit",
    ].join("\n"),
    [RUN],
  );
  assert.deepEqual(said(trace), ["forced running"]);
  assert.equal(trace.ending, "halted");
  const state = stateAt(trace);
  assert.equal(timers(state).length, 0);
  // EVIDENCE: invariant: a plain play's variables are main's root bindings, here timer handles.
  const bindings = trace.variables as { name: string; value: { kind: string; timerId: number } }[];
  const settled = (name: string) => {
    const handle = bindings.find((binding) => binding.name === name)!.value;
    assert.equal(handle.kind, "timerHandle", name);
    return state.settledTimers.find((timer) => timer.timerId === handle.timerId)?.state;
  };
  assert.deepEqual([settled("now"), settled("later")], ["finished", "stopped"]);
  assert.equal(state.settledTimers.length, 2);
});

test("an expiry block interrupting a function keeps caller scopes, loops, and temporaries", async () => {
  const trace = await timed(
    [
      "let log = []",
      'let t = timer(duration: 1 s, async: true, repeat: true) { log.add("tick") }',
      "function work(n) {",
      "  let total = 0",
      "  for i in 0..n {",
      "    wait 2 s",
      "    total += i",
      "  }",
      "  return total",
      "}",
      'say "total ${work(3) + 1} ticks ${log.length}"',
      "exit",
    ].join("\n"),
    timeline(...Array.from({ length: 6 }, (_, index) => (index + 1) * 1_000)),
  );
  assert.deepEqual(said(trace), ["total 4 ticks 6"]);
});

test("paced output from an expiry block holds the block for its reading time before the prompt returns", async () => {
  // The default smart pacing: each say has a reading time.
  const paced = { seed: 0x1234_5678 };
  const reading =
    (offset: number): PlayStep =>
    (before) =>
      at(stateAt({ operations: before }).foregroundAction!.deadlineMs + offset);
  const ask = await timed(
    [
      'let t = timer async 2 s { say "Think faster, please." }',
      'let name = askText "Name?"',
      'say "Hello ${name}"',
      "exit",
    ].join("\n"),
    [RUN, at(2_000), RUN, reading(-1), RUN, reading(0), RUN, answer("Bo"), RUN],
    { fresh: paced },
  );
  // The field comes back once the block's message has been read.
  assert.equal(stateAt(ask, 2).foregroundAction?.kind, "chatPacingGate");
  assert.equal(stateAt(ask, 4).foregroundAction?.kind, "chatPacingGate");
  assert.equal(stateAt(ask, 6).foregroundAction?.kind, "interaction");
  assert.equal(outcomeAt(ask, 7), "completed");
  assert.deepEqual(said(ask), ["Name?", "Think faster, please.", "Hello Bo"]);
});

for (const [scenario, source, rounds] of [
  [
    "recorded elapsed times",
    [
      "let log = []",
      'let t = timer(duration: (1..=2) s, async: true, repeat: true, label: "beat") {',
      "  log.add(t.elapsed)",
      "  if log.length == 3 {",
      "    t.pause()",
      "  }",
      "}",
      'let u = timer async mystery 2 s { say "u ${t.state}" }',
      "function pause(n) {",
      "  wait n s",
      "  return n",
      "}",
      "repeat 2 {",
      '  say "waited ${pause(3)}"',
      "}",
      "t.resume()",
      "t.remaining = 0 s",
      "timer 1 s",
      'say "done ${log.length} ${t.elapsed}"',
      "exit",
    ].join("\n"),
    5,
  ],
  // An expiry due during a reading time, and a repeat expiring while its own block waits.
  [
    "reading time",
    'timer async 1 s { say "handler", 0 s }\nsay "one", 2 s\nsay "two", 1 s\nwait 10 s\nexit',
    4,
  ],
  [
    "waiting expiry block",
    "let n = 0\nlet t = timer(duration: 1 s, async: true, repeat: true) { n += 1\nwait 2 s\nif n == 2 { t.stop() } }\nwait 10 s\nexit",
    6,
  ],
] as const) {
  test(`async timers and interrupts resume identically from every save: ${scenario}`, async () => {
    const trace = await timed(source, serviced(rounds), { fork: true });
    assert.equal(trace.ending, "halted", source);
    assertSequencesRise(trace);
  });
}

test("a parameter default starts its timer only when the argument is left out", async () => {
  const trace = await timed(
    [
      'let own = timer async 5 s { say "own" }',
      "function make(n, t = timer async 1 s { n += 1",
      '  say "made ${n}" }) {',
      "  wait 2 s",
      '  say "body ${n}"',
      "  return t",
      "}",
      "let first = make(1)",
      "let second = make(5, own)",
      'say "${first.state} ${second.state}"',
      "exit",
    ].join("\n"),
    serviced(3),
    { fork: true, compileWarnings: [] },
  );
  assert.equal(trace.ending, "halted");
  assert.deepEqual(said(trace), ["made 2", "body 2", "body 5", "finished running"]);
  assertSequencesRise(trace);
});

test("timer actions cannot be completed by the Playroom", async () => {
  const session = createFreshGeneratedSession(
    await generated("let t = timer async 5 s\nwait 10 s\nexit"),
    FRESH,
  );
  session.run();
  const before = session.exportSave();
  const timer = session
    .inspectState()
    .state.backgroundActions.find((action) => action.kind === "timer")!;
  const result = session.completeAction({
    actionId: timer.actionId,
    actionKind: "delay",
    payload: { kind: "time", currentSessionTimeMs: 6_000 },
  });
  assert.equal(result.outcome.kind, "invalidPayload");
  assert.deepEqual(result.events, []);
  assert.equal(session.exportSave(), before);
});
