import assert from "node:assert/strict";
import baseTest from "node:test";

import {
  createFreshGeneratedSession,
  type GeneratedEvent,
  type GeneratedRuntimeSession,
  restoreGeneratedSession,
} from "../../../src/runtime/chain/session.js";
import { type Build, built, compiled, FRESH } from "./event-holds.cases.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// A failed media report at a Debug statement stop (#4396) whose acceptance would let its block start waits, answered
// `executionPending`. Each play shows every stop it reaches saved, its copy playing the next turn alike, and the
// refusal changing nothing, the report delivered again after each operation as the media device does. The named
// sources' plays also equal the release form's of the same schedule, as cases, not as a rule (#4421, comment 42881).

const lines = (...each: readonly string[]) => each.join("\n");
const media = (finish: readonly string[], ...after: readonly string[]) =>
  lines(
    'let m = playAudio async "m.mp3" {',
    "  finish {",
    ...finish.map((line) => `    ${line}`),
    "  }",
    "}",
    ...after,
  );

/** #4396's witness: the root goes on to its end after the stop. */
const WITNESS = media(
  ['say "finish", instant', "wait 2 ms", 'say "done", instant'],
  "wait 20 ms",
  'say "next", instant',
  "exit",
);
/** The same, the root waiting again after the stop. */
const WAITS_AGAIN = media(
  ['say "finish", instant'],
  "wait 20 ms",
  'say "next", instant',
  "wait 1 s",
  "exit",
);
/**
 * Code round 1's source (#4421): the progress observed at the stop before `m.pause()` is recorded there, since a stop
 * holds the script and not the host, and `m.pause()` drains it first, so the medium has finished. The release form
 * pauses it before that progress, so its play differs (`after paused`).
 */
const PAUSES = media(
  ['say "finish", instant'],
  "wait 20 ms",
  "m.pause()",
  'say "after ${m.state}", instant',
  "wait 100 ms",
  "exit",
);

const ended = (session: GeneratedRuntimeSession) =>
  ["halted", "failed"].includes(session.view().status);
/** A waiting session observed a second on, then run, as an observation's continuation runs it. */
const later = (session: GeneratedRuntimeSession): GeneratedEvent[] => [
  ...session.observeTime(session.inspectState().state.observedSessionTimeMs + 1000).events,
  ...session.run().events,
];
const PROGRESS = [{ mediaId: 1, segment: 1, progressMs: 20 }] as const;
const failed = (session: GeneratedRuntimeSession) => session.reportMediaLoad(1, { kind: "failed" });

/**
 * A session of `build` played to the medium's load (10 ms), its wait observed at 20 ms; with `step` armed first, so a
 * debug session stands at the statement stop after the wait. Its events.
 */
function toWait(session: GeneratedRuntimeSession, step: boolean): GeneratedEvent[] {
  const events = [...session.run().events];
  const loaded = session.reportMediaLoad(1, { kind: "loaded", durationMs: 10 });
  assert.equal(loaded.outcome.kind, "accepted");
  events.push(...loaded.events, ...session.run().events);
  if (step) session.step();
  events.push(...session.observeTime(20).events, ...session.run().events);
  return events;
}

/** The release form given the debug play's schedule: the medium's progress, then the failure, at their turn. */
async function reference(source: string): Promise<GeneratedEvent[]> {
  const session = createFreshGeneratedSession(
    await built(compiled({ "main.tease": source }), false),
    FRESH,
  );
  const events = toWait(session, false);
  events.push(...session.observeTime(20, PROGRESS).events);
  events.push(...failed(session).events);
  for (let turn = 0; turn < 20 && !ended(session); turn += 1) events.push(...later(session));
  return events;
}

/** The save of `session`, read back by `build` and written again unchanged. */
function saved(build: Build, session: GeneratedRuntimeSession): GeneratedRuntimeSession {
  const text = session.exportSave();
  const restored = restoreGeneratedSession(build, text);
  assert.equal(restored.exportSave(), text);
  return restored;
}

const ENDS: Readonly<
  Record<string, (session: GeneratedRuntimeSession) => readonly GeneratedEvent[]>
> = {
  Step: (session) => session.step().events,
  Run: (session) => session.runOn().events,
  "Step to event": (session) => session.stepToEvent().events,
};

/**
 * `source` played by a debug session that stands at the root stop when the report comes, then by `operate` to its end,
 * the report delivered again after each turn: each refusal changes nothing, and before each turn the session's save
 * plays that turn as the session does. Its events.
 */
async function stepped(
  source: string,
  operate: (session: GeneratedRuntimeSession) => readonly GeneratedEvent[],
): Promise<GeneratedEvent[]> {
  const build = await built(compiled({ "main.tease": source }));
  const session = createFreshGeneratedSession(build, FRESH);
  const events = toWait(session, true);
  assert.ok(session.statementStop() !== null, "the stop after the wait");
  events.push(...session.observeTime(20, PROGRESS).events);
  let pending = true;
  const deliver = (each: GeneratedRuntimeSession) => {
    const before = each.exportSave();
    const reply = failed(each);
    if (reply.outcome.kind === "executionPending")
      assert.equal(each.exportSave(), before, "the refusal changes nothing");
    return reply;
  };
  assert.deepEqual(deliver(session), {
    events: [],
    outcome: { kind: "executionPending", mediaId: 1 },
  });
  const turn = (each: GeneratedRuntimeSession) => [
    ...(each.view().status === "waiting" ? later(each) : operate(each)),
  ];
  for (let count = 0; count < 20 && !ended(session); count += 1) {
    const copy = saved(build, session);
    const next = turn(session);
    assert.deepEqual(turn(copy), next, "the save plays the turn as the session does");
    if (pending) {
      const again = deliver(session);
      assert.deepEqual(deliver(copy), again);
      pending = again.outcome.kind === "executionPending";
      next.push(...again.events);
    }
    assert.equal(copy.exportSave(), session.exportSave());
    events.push(...next);
  }
  assert.ok(ended(session));
  return events;
}

// The witness with each of its three ends; the second source, whose report is delivered again at its later wait, with
// one.
const PLAYS = [
  ...Object.keys(ENDS).map((end) => ["witness", WITNESS, end] as const),
  ["waits again", WAITS_AGAIN, "Run"] as const,
];
for (const [name, source, end] of PLAYS)
  test(`${name}: at the root stop the report waits; ${end} goes on, every stop saves, and the play is the release form's`, async () => {
    assert.deepEqual(await stepped(source, ENDS[end]!), await reference(source));
  });

test("`m.pause()` after the stop: the report waits there, and every stop saves", async () => {
  await stepped(PAUSES, ENDS.Run!);
});

test("at the root stop a failure short of the medium's end, which starts no block, is accepted, and the stop saves", async () => {
  const build = await built(compiled({ "main.tease": WITNESS }));
  const session = createFreshGeneratedSession(build, FRESH);
  toWait(session, true);
  const stop = session.statementStop();
  assert.ok(stop !== null);
  session.observeTime(20, [{ mediaId: 1, segment: 1, progressMs: 5 }]);
  assert.equal(failed(session).outcome.kind, "accepted");
  assert.deepEqual(saved(build, session).statementStop(), stop);
});

test("at a stop inside a running block the report is accepted, its block queued behind the running one, and every later stop saves", async () => {
  const build = await built(
    compiled({
      "main.tease": media(
        ['say "finish", instant'],
        "let t = timer async 20 ms {",
        '  say "t1", instant',
        '  say "t2", instant',
        "}",
        "wait 50 ms",
        'say "next", instant',
        "exit",
      ),
    }),
  );
  const session = createFreshGeneratedSession(build, FRESH);
  toWait(session, true);
  assert.equal(session.statementStop()?.span.sl, 6, "the stop before the timer's first statement");
  session.observeTime(20, PROGRESS);
  assert.equal(failed(session).outcome.kind, "accepted");
  const says: string[] = [];
  for (let turn = 0; turn < 20 && !ended(session); turn += 1) {
    saved(build, session);
    const events = session.view().status === "waiting" ? later(session) : session.step().events;
    for (const event of events) if (event.kind === "say") says.push(event.text);
  }
  assert.deepEqual(says, ["t1", "t2", "finish", "next"]);
});

test("a report that reads differently at a second read gets the answer of its first read, and the stop saves", async () => {
  const build = await built(compiled({ "main.tease": WITNESS }));
  const session = createFreshGeneratedSession(build, FRESH);
  toWait(session, true);
  session.observeTime(20, PROGRESS);
  const before = session.exportSave();
  // Reads as the second `loaded` report the medium already had, then as `failed` (final review, comment 42997).
  let reads = 0;
  const report = new Proxy(
    { kind: "loaded", durationMs: 10 },
    {
      getOwnPropertyDescriptor(target, key) {
        const field = Reflect.getOwnPropertyDescriptor(target, key);
        if (field !== undefined && key === "kind" && ++reads > 1) field.value = "failed";
        return field;
      },
    },
  );
  assert.deepEqual(session.reportMediaLoad(1, report), {
    events: [],
    outcome: { kind: "ignored" },
  });
  assert.equal(session.exportSave(), before);
});
