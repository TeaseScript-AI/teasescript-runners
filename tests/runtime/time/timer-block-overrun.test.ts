import assert from "node:assert/strict";
import baseTest from "node:test";

import { type GeneratedEvent } from "../../../src/runtime/chain/session.js";
import { playContinued } from "../../helpers/runtime/emitted-play.js";
import { type Story, story } from "./timer-play.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

/*
 * Developer warning TSW018 (owner decision, 2026-10-12): blocks of one level wait for each other, so a repeating timer whose
 * block takes at least as long as its period starts its next round before the block returns, and the script after the
 * timer cannot continue while that repeats. Debug reports it once per timer, when such a block returns normally.
 */

function overrun(line: number, period: string): string {
  return `The timer at main.tease:${line} started its next round before its block had finished, because the block took at least as long as its period of ${period}. While this repeats, the script after the timer cannot continue. Make the block shorter than the period, or the period longer.`;
}

function warnings(
  events: readonly GeneratedEvent[],
): { code: string; line: number; message: string }[] {
  return events.flatMap((event) =>
    event.kind === "developerWarning"
      ? [{ code: event.code, line: event.span.start.line + 1, message: event.message }]
      : [],
  );
}

/** `source` played with an observation every 500 ms up to `untilMs`, while it waits. */
async function play(source: string, untilMs = 30_000): Promise<Story> {
  const played = await story(source);
  for (
    let nowMs = 500;
    nowMs <= untilMs && played.session.view().status === "waiting";
    nowMs += 500
  )
    played.at(nowMs);
  return played;
}

function ticking(body: string): string {
  return [
    "timer(duration: 2 s, async: true, repeat: true) {",
    `  ${body}`,
    "}",
    "wait 5 s",
    'say "Done", instant',
    "exit",
  ].join("\n");
}

test("a block that takes longer than its period, or exactly as long, reports TSW018 once", async () => {
  for (const body of ['say "Tick.", 3 s', 'say "Tick.", 2 s']) {
    const played = await play(ticking(body));
    assert.deepEqual(
      warnings(played.events),
      [{ code: "TSW018", line: 1, message: overrun(1, "2 seconds") }],
      body,
    );
    assert.equal(played.said().includes("Done"), false, body);
  }
});

test("of a timer with priorityInterrupt, TSW018 also says that basic buttons do nothing and what to give Stop", async () => {
  const source = ticking('say "Tick.", 3 s').replace(
    "repeat: true",
    "repeat: true, priorityInterrupt: true",
  );
  const message = overrun(1, "2 seconds")
    .replace(
      "cannot continue.",
      "cannot continue, and a button without 'priorityInterrupt: true' does nothing.",
    )
    .concat(" Give a button such as Stop 'priorityInterrupt: true' as well.");
  assert.deepEqual(warnings((await play(source)).events), [{ code: "TSW018", line: 1, message }]);
});

test("a block exactly as long as a period in fractional milliseconds reports it too, in one wait or several", async () => {
  // Lengths are whole (#4130), so the fraction is the scene time's: from a start at 0.1 ms, the return time less the
  // block's start can round to a little less than the period, in one wait or two, although the block is as long as a
  // round in the source. After 1 s, a period of (2 / 3) s, made 667 ms, reports as written.
  for (const [period, body, initialSessionTimeMs] of [
    ["(2 / 3) s", ["wait (2 / 3) s"], 1_000],
    ["2 ms", ["wait 1 ms", "wait 1 ms"], 0.1],
    ["3 ms", ["wait 3 ms"], 0.1],
  ] as const) {
    const source = [
      "let n = 0",
      `let t = timer(duration: ${period}, async: true, repeat: true) {`,
      "  n += 1",
      ...body.map((line) => `  ${line}`),
      // The second block stops the timer, so only the first block's return can report.
      "  if n == 2 {",
      "    t.stop()",
      "  }",
      "}",
      "wait 1 s",
      'say "Done after ${n} blocks", instant',
      "exit",
    ].join("\n");
    const { events } = await playContinued(source, { scenarioName: period, initialSessionTimeMs });
    assert.deepEqual(
      warnings(events).map(({ code, line }) => ({ code, line })),
      [{ code: "TSW018", line: 2 }],
      period,
    );
    // One late observation gives the same.
    assert.deepEqual(
      warnings((await story(source, { initialSessionTimeMs })).at(10_000).events),
      warnings(events),
      period,
    );
  }
});

test("a shorter block, a timer that does not repeat, and a block that leaves by goto or exit report nothing", async () => {
  const sources = [
    ticking('say "Tick.", 1 s'),
    ticking('say "Tick.", 3 s').replace(", repeat: true", ""),
    ticking("wait 3 s\n  goto away").replace("exit", 'exit\nlabel away\nsay "Away", instant\nexit'),
    ticking("wait 3 s\n  exit"),
  ];
  for (const source of sources) {
    const played = await play(source);
    assert.deepEqual(warnings(played.events), [], source);
    assert.equal(played.session.view().status, "halted", source);
  }
});

test("rounds that another block held back, and the round running as a held-back block starts, do not count", async () => {
  // The 2-second timer's blocks take no time until the 5-second timer's block holds its rounds due at 6 to 14 s back
  // until 15 s.
  const heldBack = (body: string) =>
    [
      "let slow = false",
      "timer(duration: 5 s, async: true) {",
      "  slow = true",
      "  wait 10 s",
      "}",
      "let t = timer(duration: 2 s, async: true, repeat: true) {",
      `  ${body}`,
      "}",
      "wait 30 s",
      "t.stop()",
      'say "Done", instant',
      "exit",
    ].join("\n");
  // Its waiting blocks then run back to back in no time, and the script goes on.
  const instant = await play(heldBack('say "X", instant'), 60_000);
  assert.deepEqual(warnings(instant.events), []);
  assert.equal(instant.said().at(-1), "Done");
  // Its first waiting block starts mid-round at 15 s and takes 1.5 s: the round that ends during it at 16 s began
  // before it.
  const shorter = await play(heldBack("if slow {\n    wait 1500 ms\n  }"), 30_000);
  assert.deepEqual(warnings(shorter.events), []);
  // One that takes 4.5 s holds the round from 16 to 18 s whole.
  const longer = await play(heldBack("if slow {\n    wait 4500 ms\n  }"), 30_000);
  assert.deepEqual(warnings(longer.events), [
    { code: "TSW018", line: 6, message: overrun(6, "2 seconds") },
  ]);
});

test("a repeating range names the round that ran out during the block", async () => {
  const played = await story(
    "timer(duration: (2..=3) s, async: true, repeat: true) {\n  wait 3 s\n}\nwait 5 s\nexit",
  );
  // The block runs in an activation of its own above the script's.
  for (let nowMs = 500; played.session.inspectState().chain.length === 1; nowMs += 500) {
    assert.ok(nowMs <= 5_000, "the block starts before the wait ends");
    played.at(nowMs);
  }
  // The block started as the first round ran out, and only the round it started can run out while the block runs.
  const timer = played.session.view().backgroundActions.find((action) => action.kind === "timer");
  const roundMs = timer?.kind === "timer" ? timer.timer.roundDurationMs : null;
  assert.ok(roundMs === 2_000 || roundMs === 3_000);
  const startedAtMs = played.session.view().observedSessionTimeMs;
  played
    .at(startedAtMs + 1_000)
    .at(startedAtMs + 2_000)
    .at(startedAtMs + 3_000);
  assert.deepEqual(warnings(played.events), [
    { code: "TSW018", line: 1, message: overrun(1, `${roundMs / 1_000} seconds`) },
  ]);
});

test("a session restored before or after the warning reports it once, at the same return", async () => {
  const { events, said } = await playContinued(
    [
      "let n = 0",
      "let t = timer(duration: 2 s, async: true, repeat: true) {",
      "  n += 1",
      "  wait 3 s",
      // A message after the round ran out keeps the record through the say's staged state.
      '  say "Block ${n} ends.", instant',
      "  if n == 3 {",
      "    t.stop()",
      "  }",
      "}",
      "wait 5 s",
      'say "Done after ${n} blocks", instant',
      "exit",
    ].join("\n"),
    { scenarioName: "block overrun" },
  );
  // The first block's return reports it, the second overruns again without a report, and the third stops the timer.
  assert.deepEqual(warnings(events), [
    { code: "TSW018", line: 2, message: overrun(2, "2 seconds") },
  ]);
  assert.deepEqual(said, [
    "Block 1 ends.",
    "Block 2 ends.",
    "Block 3 ends.",
    "Done after 3 blocks",
  ]);
});
