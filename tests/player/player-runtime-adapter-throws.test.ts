import assert from "node:assert/strict";
import baseTest from "node:test";
import {
  advancePlayerRuntimeTime,
  applyPlayerRuntimeStorageEdit,
  continuePlayerRuntimeSession,
  createPlayerRuntimeRestorePoint,
  observePlayerRuntimeTime,
  reportPlayerRuntimeMediaLoad,
  resumePlayerRuntimeRandomDraw,
  selectPlayerRuntimeChoice,
  setPlayerRuntimeRandomControl,
  submitPlayerRuntimeComposer,
  type PlayerRuntimeSession,
} from "../../player/runtime/runtime-adapter.js";
import { playerRuntimeForeground } from "../../player/runtime/runtime-view.js";
import { DEFAULT_TEMPORAL_CONTEXT } from "../../src/index.js";
import { generatedStart, restoredFrom } from "../helpers/player/generated-builds.js";
import { skipping } from "../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

/**
 * `script` started, then given a random control whose host decision throws at each `random()` it draws, so that an
 * operation that reaches one throws in the middle of its run, which ends a session of generated code.
 */
async function startedWithFailingDecision(script: string): Promise<PlayerRuntimeSession> {
  const { session } = await generatedStart(script);
  setPlayerRuntimeRandomControl(session, {
    filter: { kinds: ["random"] },
    decide: () => {
      throw new Error("host decision failed");
    },
  });
  return session;
}

const DECISION_FAILED = { name: "RandomDecisionError" };

test("a session whose state cannot be exported still fails where its error stands", async (context) => {
  const { session: waiting } = await generatedStart(
    "wait 1 s\nlet zero = dynamic(0)\nlet result = 1 / zero\nexit\nfunction dynamic(value) {\n    return value\n}",
  );
  // A save the engine cannot write, as one that holds a list too long for V8 to enumerate.
  const unwritable = new RangeError("Too many properties to enumerate");
  // EVIDENCE: invariant: a session of generated code's runner has `exportSave` (`generated-runner.ts`).
  const runner = waiting.engine.runtimeAt(waiting) as { exportSave(): string };
  context.mock.method(runner, "exportSave", () => {
    throw unwritable;
  });
  assert.throws(
    () => createPlayerRuntimeRestorePoint(waiting),
    (error) => error === unwritable,
  );
  const failed = advancePlayerRuntimeTime(waiting, 5_000);
  assert.equal(failed.state.status, "failed");
  // Division by zero, in the source's third line.
  const { failure } = failed.state;
  assert.deepEqual(
    [failure?.code, failure?.path, failure?.span.start.line],
    ["TSR036", "main.tease", 2],
  );
});

test("a random decision that calls its session is refused there, and the call it decides goes on", async () => {
  for (const rethrow of [false, true]) {
    let { session } = await generatedStart(
      'wait 1 s\nlet x = [1, 2, 3].random()\nsay "${x}", instant\nexit',
    );
    session = observePlayerRuntimeTime(session, 500).session;
    const shown = session.state;
    let refused: unknown = null;
    setPlayerRuntimeRandomControl(session, {
      decide: () => {
        try {
          observePlayerRuntimeTime(session, 600);
        } catch (error) {
          refused = error;
          if (rethrow) throw error;
        }
        return { kind: "natural" };
      },
    });
    if (rethrow) {
      assert.throws(
        () => observePlayerRuntimeTime(session, 1_000),
        (error: unknown) =>
          error instanceof Error && error.name === "RandomDecisionError" && error.cause === refused,
      );
      // The Playroom keeps the state it showed.
      assert.equal(session.state, shown);
    } else {
      // The decided call finishes as it would without the nested call.
      const observed = observePlayerRuntimeTime(session, 1_000).session;
      assert.equal(observed.state.status, "halted");
    }
    assert.ok(refused instanceof Error && refused.name === "RuntimeSessionError");
  }
});

test("after a call throws, the publication the Playroom shows stays, and the session's next call throws again", async () => {
  // A timer block throws in its middle, at its draw, after it changed the state.
  const source = [
    "let go = true",
    "timer async 1 s {",
    '  say "before", instant',
    "  if go {",
    '    say "deep ${random()}", instant',
    "  }",
    "}",
    'let pick = askChoice again: ["Again"]',
    'say "done", instant',
    "exit",
  ].join("\n");
  const session = await startedWithFailingDecision(source);
  const shown = session.state;
  const transcript = session.transcriptEntries;
  assert.throws(() => observePlayerRuntimeTime(session, 1_000), DECISION_FAILED);
  // What the Playroom shows is the state before the call: the say before the error is not shown.
  assert.equal(session.state, shown);
  assert.equal(session.transcriptEntries, transcript);
  // The runner ended with the throw and is not rebuilt: its next call throws the same error.
  assert.throws(() => observePlayerRuntimeTime(session, 500), DECISION_FAILED);
  const foreground = playerRuntimeForeground(session);
  assert.ok(foreground?.kind === "choose");
  assert.throws(
    () => selectPlayerRuntimeChoice(session, foreground.options[0]!.id),
    DECISION_FAILED,
  );
});

test("an answer whose run throws, and an observation whose timer throws after an applied storage edit, leave the publication the Playroom shows", async () => {
  // The answer's run throws at the draw in the block it enters.
  const checked = [
    'let name = askText "Name"',
    'if name != "ok" {',
    '  say "deep ${random()}", instant',
    "}",
    'say "${name}", instant',
    "exit",
  ].join("\n");
  const answering = await startedWithFailingDecision(checked);
  const shown = answering.state;
  assert.throws(() => submitPlayerRuntimeComposer(answering, "x".repeat(100)), DECISION_FAILED);
  assert.equal(answering.state, shown);

  // A storage edit is applied, and the next observation's timer throws at the state after it.
  const timer = [
    "let go = true",
    "timer async 1 s {",
    "  if go {",
    '    say "deep ${random()}", instant',
    "  }",
    "}",
    'let pick = askChoice again: ["Again"]',
    "exit",
  ].join("\n");
  const edited = applyPlayerRuntimeStorageEdit(await startedWithFailingDecision(timer), {
    key: "big",
    value: "x",
  });
  assert.equal(edited.outcome.kind, "applied");
  const editedState = edited.session.state;
  assert.throws(() => observePlayerRuntimeTime(edited.session, 1_000), DECISION_FAILED);
  assert.equal(edited.session.state, editedState);
});

test("a refusal the host does not keep leaves the later publication as it was shown", async () => {
  // The second timer block, which the first observation does not reach, throws at its draw.
  const source = [
    "timer async 1 s {",
    '  say "late ${random()}", instant',
    "}",
    "let seen = 0",
    "timer async 300 ms {",
    "  seen = 1",
    "}",
    'let pick = askChoice again: ["Again"]',
    "exit",
  ].join("\n");
  const shown = await startedWithFailingDecision(source);
  // As the Playroom's media host does, the session shown stays when a report is refused.
  const refused = reportPlayerRuntimeMediaLoad(shown, 99, { kind: "loaded", durationMs: 1 });
  assert.equal(refused.outcome.kind, "unknownMedia");
  const later = observePlayerRuntimeTime(shown, 500).session;
  assert.ok(later.revision > refused.session.revision);
  const state = later.state;
  assert.throws(() => observePlayerRuntimeTime(later, 1_000), DECISION_FAILED);
  assert.equal(later.state, state);
});

test("Continue of a session paused at a random draw is refused, and the draw resolves as before", async () => {
  // As the Playroom's host runs a session under a control: in its debug form, where an author's draw can pause.
  const start = await generatedStart(
    'wait 1 s\nlet x = randomInteger(1..=6)\nsay "${x}", instant\nexit',
    {},
    "debug",
  );
  let session = start.session;
  setPlayerRuntimeRandomControl(session, {});
  session = observePlayerRuntimeTime(session, 1000).session;
  session = restoredFrom(start.held, createPlayerRuntimeRestorePoint(session));
  const paused = session.state;
  const refused = continuePlayerRuntimeSession(session, {
    wallClockMs: 0,
    temporalContext: DEFAULT_TEMPORAL_CONTEXT,
  });
  assert.equal(refused.outcome.kind, "randomDrawPending");
  assert.deepEqual(refused.session.state, paused);
  const resumed = resumePlayerRuntimeRandomDraw(refused.session, {
    drawId: paused.randomDraw!.drawId,
    outcome: "natural",
  });
  assert.equal(resumed.outcome.kind, "resolved");
  assert.equal(resumed.session.state.status, "halted");
});

test("a storage edit while a draw is paused is refused, and a resolution whose continuation throws leaves the paused state shown", async () => {
  let { session } = await generatedStart(
    'let t = timer(duration: (1..=2) s, async: true, repeat: true) {\n  say "${random()}", instant\n}\nwait 10 s\nexit',
  );
  setPlayerRuntimeRandomControl(session, { filter: { kinds: ["timerRepeat"] } });
  session = observePlayerRuntimeTime(session, 3000).session;
  const shown = session.state;
  const refused = applyPlayerRuntimeStorageEdit(session, { key: "k", value: "x" });
  assert.equal(refused.outcome.kind, "randomDrawPending");
  assert.deepEqual(refused.session.state, shown);
  setPlayerRuntimeRandomControl(session, {
    filter: { kinds: ["random"] },
    decide: () => {
      throw new Error("host decision failed");
    },
  });
  assert.throws(
    () =>
      resumePlayerRuntimeRandomDraw(session, {
        drawId: shown.randomDraw!.drawId,
        outcome: "natural",
      }),
    { name: "RandomDecisionError" },
  );
  assert.equal(session.state, shown);
});
