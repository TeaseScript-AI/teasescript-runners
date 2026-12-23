import assert from "node:assert/strict";
import baseTest from "node:test";

import {
  activatePlayerRuntimeButton,
  createPlayerRuntimeRestorePoint,
  observePlayerRuntimeTime,
  playerRuntimeKeptStateJson,
  restoreGeneratedPlayerSession,
  type PlayerRuntimeSession,
} from "../../player/runtime/runtime-adapter.js";
import {
  playerRuntimeDeadlines,
  playerRuntimeForeground,
} from "../../player/runtime/runtime-view.js";
import type { GeneratedPlayerRunner, HeldBuild } from "../../player/runtime/generated-runner.js";
import { compileSource } from "../../src/compiler.js";
import { validateInstructionPlan } from "../../src/plan/validation.js";
import type { PlayerEvent } from "../../player/runtime/runtime-adapter.js";
import { compileValidPlan } from "../helpers/compile-valid-plan.js";
import {
  generatedRunner,
  generatedStart,
  restoredFrom,
  saveOf,
} from "../helpers/player/generated-builds.js";
import { servedPlay } from "../helpers/player/served-play.js";
import { keptStateOf } from "../helpers/player/state-values.js";
import { skipping } from "../helpers/player-refusals.js";

const test = skipping(baseTest, import.meta.url);

function seconds(milliseconds: number) {
  return { kind: "duration", milliseconds };
}

/** The root's value `name` in `save`. */
function bindingIn(save: string, name: string) {
  return keptStateOf(save).values[name];
}

/** The root's value `name` in `session`'s save. */
function binding(session: PlayerRuntimeSession, name: string) {
  return bindingIn(playerRuntimeKeptStateJson(session), name);
}

function observe(session: PlayerRuntimeSession, atMs: number): PlayerRuntimeSession {
  const observed = observePlayerRuntimeTime(session, atMs);
  assert.equal(observed.outcome.kind, "observed");
  return observed.session;
}

function click(session: PlayerRuntimeSession): PlayerRuntimeSession {
  const activated = activatePlayerRuntimeButton(session);
  assert.equal(activated?.outcome.kind, "completed");
  return activated.session;
}

function settlementKinds(events: readonly PlayerEvent[]): string[] {
  return events.flatMap((event) =>
    event.kind === "actionCompleted" && event.settlement.actionKind === "interaction"
      ? [event.settlement.settlementKind]
      : [],
  );
}

function playerMessages(session: PlayerRuntimeSession): string[] {
  return session.transcriptEntries.flatMap((entry) =>
    entry.kind === "message" && entry.speakerId === "user" ? [entry.text] : [],
  );
}

test("a click before the timeout returns the elapsed scene time as a duration", async () => {
  const source =
    'let elapsed = showButton "Continue", timeout: 5 s\nif elapsed < 2 s { say "That was quick.", instant }\nexit';
  for (const { clickAtMs, quick } of [
    { clickAtMs: 1_500, quick: true },
    { clickAtMs: 2_500, quick: false },
  ]) {
    let { session } = await generatedStart(source);
    assert.deepEqual(playerRuntimeDeadlines(session.state), [5_000]);
    session = observe(session, clickAtMs);
    assert.equal(playerRuntimeForeground(session)?.kind, "show-button");
    session = click(session);
    assert.equal(session.state.status, "halted");
    assert.deepEqual(binding(session, "elapsed"), seconds(clickAtMs));
    assert.deepEqual(playerMessages(session), ["Continue"]);
    assert.equal(
      session.transcriptEntries.some((entry) => entry.text === "That was quick."),
      quick,
    );
    assert.deepEqual(settlementKinds(session.events), ["completed"]);
  }
});

test("a reached timeout removes the button without a chat message and returns the timeout", async () => {
  for (const { timeout, milliseconds } of [
    { timeout: "5 s", milliseconds: 5_000 },
    { timeout: "500 ms", milliseconds: 500 },
    { timeout: "0.25 min", milliseconds: 15_000 },
    { timeout: "limit", milliseconds: 2_000 },
  ]) {
    let { session } = await generatedStart(
      `let limit = 2 s\nlet elapsed = showButton "Continue", timeout: ${timeout}\nsay "Too slow.", instant\nexit`,
    );
    assert.deepEqual(playerRuntimeDeadlines(session.state), [milliseconds], timeout);
    session = observe(session, milliseconds - 1);
    assert.equal(playerRuntimeForeground(session)?.kind, "show-button", timeout);
    session = observe(session, milliseconds);
    assert.equal(session.state.status, "halted", timeout);
    assert.equal(playerRuntimeForeground(session), null);
    assert.deepEqual(binding(session, "elapsed"), seconds(milliseconds), timeout);
    assert.deepEqual(playerMessages(session), [], timeout);
    assert.ok(session.events.every((event) => event.kind !== "playerTranscript"));
    assert.deepEqual(settlementKinds(session.events), ["timedOut"]);
    assert.equal(session.transcriptEntries.at(-1)?.text, "Too slow.");
  }
});

test("without a timeout the button waits for the click however late time is observed", async () => {
  let { session } = await generatedStart('let elapsed = showButton "Continue"\nexit');
  assert.deepEqual(playerRuntimeDeadlines(session.state), []);
  session = observe(session, 3_600_000);
  assert.equal(playerRuntimeForeground(session)?.kind, "show-button");
  session = click(session);
  assert.deepEqual(binding(session, "elapsed"), seconds(3_600_000));
});

test("an ignored result keeps the button result-free", async () => {
  for (const source of ['showButton "Continue", timeout: 2 s', 'showButton "Continue"']) {
    const plan = compileValidPlan(`${source}\nsay "Next", instant\nexit`);
    const instruction = plan.instructions.find((candidate) => candidate.kind === "interaction");
    assert.equal(instruction?.kind, "interaction");
    assert.equal(instruction.destinationTemporary, null, source);
    assert.equal(instruction.expectedResult, "none", source);
  }
  let { session } = await generatedStart(
    'showButton "Continue", timeout: 2 s\nsay "Next", instant\nexit',
  );
  session = observe(session, 2_000);
  assert.equal(session.state.status, "halted");
  const settlement = savedState(playerRuntimeKeptStateJson(session)).lastSettlement;
  assert.equal(settlement.actionKind, "interaction");
  assert.equal(settlement.settlementKind, "timedOut");
  assert.equal(settlement.result, null);
  assert.equal(session.transcriptEntries.at(-1)?.text, "Next");
});

test("options appear in either order and evaluate in source order", async () => {
  const record =
    'let order = ""\nfunction record(value) {\n  order = "${order}${value} "\n  return value\n}';
  for (const { options, order } of [
    { options: 'timeout: record(3 s), background: record("gold")', order: "Go 3 seconds gold " },
    { options: 'background: record("gold"), timeout: record(3 s)', order: "Go gold 3 seconds " },
  ]) {
    let { session } = await generatedStart(
      `${record}\nspeaker guide { name: "Guide" }\nlet result = { elapsed: showButton as guide record("Go"), ${options} }\nexit`,
    );
    assert.equal(binding(session, "order"), order);
    const foreground = playerRuntimeForeground(session);
    assert.equal(foreground?.kind, "show-button");
    assert.ok(foreground.authoredFill !== undefined);
    session = observe(session, 3_000);
    assert.deepEqual(binding(session, "result"), {
      kind: "object",
      properties: [{ name: "elapsed", value: seconds(3_000) }],
    });
  }
});

test("a button works as a value inside interpolation", async () => {
  const session = observe(
    (await generatedStart('say "You waited ${showButton "Go", timeout: 1 s}.", instant\nexit'))
      .session,
    1_000,
  );
  assert.equal(session.state.status, "halted");
  assert.equal(session.transcriptEntries.at(-1)?.text, "You waited 1 second.");
});

test("the compiler rejects a timeout it can see is invalid and names the fix", () => {
  for (const { source, code, fix } of [
    { source: 'showButton "Go", timeout: 0 s', code: "TSV011", fix: "Remove 'timeout:'" },
    { source: 'showButton "Go", timeout: -1 s', code: "TSV011", fix: "Remove 'timeout:'" },
    { source: 'let e = showButton "Go", timeout: 0 ms', code: "TSV011", fix: "Remove 'timeout:'" },
    { source: 'showButton "Go", timeout: -2 s', code: "TSV011", fix: "Remove 'timeout:'" },
    { source: 'showButton "Go", timeout: 2 min - 150 s', code: "TSV011", fix: "Remove 'timeout:'" },
    { source: 'showButton "Go", timeout: 1e15 s', code: "TSV011", fix: "shorter timeout" },
    // An overflowing step is the language-wide overflow error, even when later arithmetic would bring the value back.
    { source: 'showButton "Go", timeout: 1e300 s * 1e10', code: "TSV050", fix: "shorter duration" },
    {
      source: 'showButton "Go", timeout: 1e300 h / 1e-300',
      code: "TSV050",
      fix: "shorter duration",
    },
    {
      source: 'showButton "Go", timeout: (1 / (1e308 * 10) + 1) * 1 s',
      code: "TSV050",
      fix: "smaller values",
    },
    {
      source: 'showButton "Go", timeout: 1 s + 1 h / (1e300 * 1e10)',
      code: "TSV050",
      fix: "smaller values",
    },
    {
      source: 'showButton "Go", timeout: 9007199254740992 ms',
      code: "TSV011",
      fix: "shorter timeout",
    },
    { source: 'showButton "Go", timeout: 5\nexit', code: "TSV043", fix: "such as '5 s'" },
    { source: 'let n = 5\nshowButton "Go", timeout: n\nexit', code: "TSV043", fix: "'n s'" },
    { source: 'showButton "Go", timeout: "5"\nexit', code: "TSV043", fix: "such as '30 s'" },
    {
      source: 'let t = true\nshowButton "Go", timeout: t\nexit',
      code: "TSV043",
      fix: "such as '30 s'",
    },
    { source: 'showButton "Go", timeout: [5]\nexit', code: "TSV043", fix: "such as '30 s'" },
    {
      source: 'showButton "Go", timeout: 2 calendar days\nexit',
      code: "TSV043",
      fix: "A calendar day or month has no fixed length",
    },
    { source: 'showButton "Go", timeout: 1 s, timeout: 2 s', code: "TSP032", fix: "one timeout:" },
    { source: 'showButton "Go", 5', code: "TSP032", fix: "background: and timeout:" },
    { source: 'showButton("Go", 5)\nexit', code: "TSV043", fix: "such as '5 s'" },
    { source: 'showButton("Go", 5 s, timeout: 6 s)', code: "TSP032", fix: "Duplicate" },
    { source: 'showButton("Go", 5 s, "gold")', code: "TSP032", fix: "Name the colour" },
    { source: 'showButton(timeout: 5 s, text: "Go")', code: "TSP032", fix: "yet" },
    { source: 'showButton("Go", text: "Stop")', code: "TSP032", fix: "one text" },
    { source: "showButton()", code: "TSP032", fix: "needs its text" },
    { source: 'showButton("Go"), timeout: 5 s', code: "TSP032", fix: "inside its parentheses" },
    { source: 'let t = showButton("Go"), timeout: 5 s', code: "TSP032", fix: "inside its" },
    {
      source: 'showButton "Go", timeout:',
      code: "TSP028",
      fix: "Expected a button timeout after 'timeout:', such as '30 s' or '500 ms'.",
    },
    {
      source: 'function f(elapsed = showButton "Go") {\n}',
      code: "TSV032",
      fix: "parameter defaults",
    },
    {
      source: 'function f(text = "${showButton "Go"}") {\n}',
      code: "TSV032",
      fix: "parameter defaults",
    },
  ]) {
    const diagnostics = compileSource(source).diagnostics;
    assert.equal(diagnostics[0]?.code, code, source);
    assert.ok(diagnostics[0]?.message.includes(fix), `${source}: ${diagnostics[0]?.message}`);
  }
  // The examples of a missing timeout compile after 'timeout:'.
  for (const example of ["30 s", "500 ms"])
    compileValidPlan(`showButton "Go", timeout: ${example}\nexit`);
});

test("a timeout the compiler cannot know fails at runtime before the button appears", async () => {
  for (const { source, message } of [
    {
      source: "function pick(value) {\n  return value\n}\nlet limit = pick(0 s)",
      message: "greater than zero",
    },
    {
      source: "function pick(value) {\n  return value\n}\nlet limit = pick(-3 s)",
      message: "greater than zero",
    },
    {
      source: 'function pick(value) {\n  return value\n}\nlet limit = pick("5")',
      message: "greater than zero",
    },
    {
      source: "function pick(value) {\n  return value\n}\nlet limit = pick(5)",
      message: "a duration",
    },
    {
      source: "function pick(value) {\n  return value\n}\nlet limit = pick(1e300 s)",
      message: "too long for scene time to reach",
    },
  ]) {
    const { session } = await generatedStart(
      `${source}\nlet elapsed = showButton "Go", timeout: limit\nexit`,
    );
    assert.equal(session.state.status, "failed", source);
    assert.equal(session.state.foregroundAction, null);
    assert.ok(session.events.every((event) => event.kind !== "actionRequested"));
    const failure = session.state.failure;
    assert.equal(failure?.code, "TSR050", source);
    assert.ok(failure.message.includes(message), failure.message);
  }
});

test("a save while the button is shown resumes with its original start and deadline", async () => {
  const start = await generatedStart('let elapsed = showButton "Continue", timeout: 5 s\nexit');
  const session = observe(start.session, 1_200);
  const restorePoint = createPlayerRuntimeRestorePoint(session);
  const clicked = restoredFrom(start.held, restorePoint);
  start.held.readSave(playerRuntimeKeptStateJson(clicked));
  assert.deepEqual(playerRuntimeForeground(clicked), playerRuntimeForeground(session));
  assert.deepEqual(playerRuntimeDeadlines(clicked.state), [5_000]);
  assert.deepEqual(binding(click(observe(clicked, 1_800)), "elapsed"), seconds(1_800));
  const timedOut = observe(restoredFrom(start.held, restorePoint), 5_000);
  assert.deepEqual(binding(timedOut, "elapsed"), seconds(5_000));

  for (const [source, said, endMs] of [
    [
      'let elapsed = showButton "Continue", timeout: 2 s\nsay "Waited ${elapsed}.", instant\nexit',
      ["Waited 2 seconds."],
      2_000,
    ],
    [
      'speaker guide { name: "Guide" }\nsay "Ready?"\nshowButton as guide "Continue", timeout: 1.5 s, background: "gold"\nwait 1 s\nexit',
      ["Ready?"],
      2_500,
    ],
    // The block holds the button from 1 s to 6 s; its timeout leaves that time out.
    [
      'timer async 1 s { wait 5 s }\nlet elapsed = showButton "Continue", timeout: 3 s\nsay "${elapsed}"\nexit',
      ["3 seconds"],
      8_000,
    ],
  ] as const) {
    const { runner, events } = await servedPlay(source);
    assert.deepEqual(
      events.flatMap((event) => (event.kind === "say" ? [event.text] : [])),
      said,
      source,
    );
    assert.equal(runner.view().currentSessionTimeMs, endMs, source);
  }
});

/** Runs `runner` and observes each time in turn, checking the save at each; its events and last save. */
function playAt(held: HeldBuild, runner: GeneratedPlayerRunner, times: readonly number[]) {
  const events: PlayerEvent[] = [...runner.run().events];
  for (const atMs of times) {
    events.push(...runner.observeTime(atMs).events, ...runner.run().events);
    held.readSave(saveOf(runner));
  }
  return { events, save: saveOf(runner) };
}

test("a timeout reached during catch-up matches observing every deadline on time", async () => {
  for (const { source, onTime } of [
    {
      // The script continues at the timeout, not at the late observation.
      source:
        'let elapsed = showButton "Go", timeout: 2 s\nwait 1 s\nsay "Done after ${elapsed}."\nexit',
      onTime: [2_000, 3_000],
    },
    {
      // An expiry block suspends the button past its deadline; the button times out when the block returns.
      source:
        'timer async 1 s { wait 5 s }\nlet elapsed = showButton "Go", timeout: 3 s\nsay "After ${elapsed}."\nexit',
      onTime: [1_000, 6_000],
    },
    {
      // A block that returns before the deadline leaves the button to time out on schedule; the block's paced
      // message is consumed when the button returns.
      source:
        'timer async 1 s { say "Tick." }\nlet elapsed = showButton "Go", timeout: 3 s\nsay "After ${elapsed}."\nexit',
      onTime: [1_000, 3_000],
    },
  ]) {
    const { held, runner } = await generatedRunner(source);
    const fresh = saveOf(runner);
    const late = playAt(held, held.restore(fresh), [60_000]);
    const timely = playAt(held, held.restore(fresh), [...onTime, 60_000]);
    assert.deepEqual(late.events, timely.events, source);
    assert.equal(late.save, timely.save, source);
    assert.equal(keptStateOf(late.save).state.status, "halted");
    assert.deepEqual(settlementKinds(late.events), ["timedOut"]);
  }
  // Suspended by the block, the button is inert, and the Playroom observes only the block's own deadline.
  const { held, runner } = await generatedRunner(
    'timer async 1 s { wait 5 s }\nshowButton "Go", timeout: 3 s\nexit',
  );
  playAt(held, runner, [1_000]);
  assert.equal(runner.view().foregroundAction?.kind, "delay");
  const shown = restoreGeneratedPlayerSession(held.restore(saveOf(runner)), []);
  assert.deepEqual(playerRuntimeDeadlines(shown.state), [6_000]);
});

test("a button appears when the reading time before it ends, and its timeout starts then", async () => {
  const { held, runner, events } = await generatedRunner(
    'say "Ready?", 2 s\nlet elapsed = showButton "Go", timeout: 3 s\nsay "Waited ${elapsed}.", instant\nexit',
  );
  assert.equal(runner.view().foregroundAction?.kind, "chatPacingGate");
  assert.equal(
    events.some((event) => event.kind === "actionRequested" && event.action.kind === "interaction"),
    false,
  );
  runner.observeTime(2_000);
  runner.run();
  const button = runner.view().foregroundAction;
  assert.equal(button?.kind, "interaction");
  assert.deepEqual([button.createdAtMs, button.timeoutMs], [2_000, 3_000]);
  assert.deepEqual(runner.view().backgroundActions, []);
  // It times out three seconds after it appeared, not after the message.
  const shown = saveOf(runner);
  const early = held.restore(shown);
  playAt(held, early, [3_000]);
  assert.equal(early.view().foregroundAction?.kind, "interaction");
  const done = playAt(held, held.restore(shown), [5_000]);
  assert.deepEqual(bindingIn(done.save, "elapsed"), seconds(3_000));
});

test("a click that arrives after the timeout does not revive the button", async () => {
  const { runner } = await generatedRunner('let elapsed = showButton "Go", timeout: 1 s\nexit');
  const actionId = runner.view().foregroundAction!.actionId;
  runner.observeTime(1_000);
  const timedOut = saveOf(runner);
  const late = runner.completeAction({
    actionId,
    actionKind: "interaction",
    interactionKind: "button",
    payload: { kind: "activate" },
  });
  assert.equal(late.outcome.kind, "alreadySettled");
  assert.equal(late.outcome.settlement.actionKind, "interaction");
  assert.equal(late.outcome.settlement.settlementKind, "timedOut");
  assert.deepEqual(late.events, []);
  assert.equal(saveOf(runner), timedOut);
});

/** The fields of a save's state these tests read or edit. */
type Saved = Record<string, unknown> & {
  foregroundAction: Record<string, unknown>;
  lastSettlement: Record<string, unknown>;
  interactionResultHandoff: Record<string, unknown>;
};

function savedState(save: string): Saved {
  // EVIDENCE: fixture: a save the session just wrote, at a button or its settlement.
  return (JSON.parse(save) as { state: Saved }).state;
}

test("plan validation rejects malformed button results", () => {
  const plan = compileValidPlan('let elapsed = showButton "Go", timeout: 5 s\nexit');
  // A valued button's result is consumed right after it, as for any result interaction.
  const consumed = compileValidPlan('let elapsed = showButton "Go", timeout: 1 s\nwait 1 s\nexit');
  const at = consumed.instructions.findIndex((candidate) => candidate.kind === "interaction");
  const wait = consumed.instructions.find((candidate) => candidate.kind === "wait")!;
  const skipped = consumed.instructions.map((candidate, index) =>
    index === at + 1 ? { ...wait, span: candidate.span } : candidate,
  );
  assert.equal(validateInstructionPlan({ ...consumed, instructions: skipped }).valid, false);

  const instruction = plan.instructions.find((candidate) => candidate.kind === "interaction")!;
  const index = plan.instructions.indexOf(instruction);
  assert.ok("preparedUi" in instruction && instruction.preparedUi.kind === "button");
  for (const [name, change] of [
    ["result-free domain with a destination", { expectedResult: "none" }],
    ["text domain", { expectedResult: "string" }],
    [
      "timeout aliasing the label",
      {
        preparedUi: {
          ...instruction.preparedUi,
          timeoutTemporary: instruction.preparedUi.buttonLabelTemporary,
        },
      },
    ],
  ] as const) {
    const instructions = plan.instructions.map((candidate, at) =>
      at === index ? { ...candidate, ...change } : candidate,
    );
    assert.equal(validateInstructionPlan({ ...plan, instructions }).valid, false, name);
  }
});
