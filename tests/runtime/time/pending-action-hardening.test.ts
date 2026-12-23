import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileSource } from "../../../src/compiler.js";
import type { PendingActionOf } from "../../../src/runtime/actions/model.js";
import type { PlaceOwner } from "../../../src/runtime/chain/chain.js";
import {
  createFreshGeneratedSession,
  type GeneratedEvent,
  type GeneratedRuntimeSession,
  restoreGeneratedSession,
} from "../../../src/runtime/chain/session.js";
import { MAX_RUNTIME_SESSION_TIME_MS } from "../../../src/runtime/snapshot/state.js";
import { debugBuild } from "../../helpers/runtime/emitted-play.js";
import { rewrittenSave } from "../../helpers/runtime/rewritten-save.js";
import { FRESH, opened } from "./timer-play.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

/** The wait `session` stands at. */
function delayAction(session: GeneratedRuntimeSession) {
  const action = session.view().foregroundAction;
  assert.ok(action?.kind === "delay");
  return action;
}

test("a final root wait round-trips, settles, and resumes into exit", async () => {
  const { build, session } = await opened("wait 1 ms\nexit");
  session.run();
  assert.equal(session.view().status, "waiting");
  const save = session.exportSave();
  const restored = restoreGeneratedSession(build, save);
  assert.equal(restored.exportSave(), save);
  const played = (continued: GeneratedRuntimeSession) => [
    ...continued.observeTime(1, []).events,
    ...continued.run().events,
  ];
  const events = played(session);
  assert.deepEqual(played(restored), events);
  assert.equal(session.view().status, "halted");
  assert.equal(restored.exportSave(), session.exportSave());
  assert.deepEqual(
    events.map((event) => event.kind),
    ["actionCompleted", "exit"],
  );
});

test("a settled final wait runs on at exit", async () => {
  const { build, session } = await opened("wait 1 ms\nwait 1 ms\nexit");
  session.run();
  session.observeTime(1, []);
  session.run();
  session.observeTime(2, []);
  assert.equal(session.view().status, "running");
  restoreGeneratedSession(build, session.exportSave());
  assert.deepEqual(
    session.run().events.map((event) => event.kind),
    ["exit"],
  );
});

test("a settled final delay runs into exit once, and a halted session runs no further", async () => {
  const { session } = await opened('function hidden { say "hidden" }\nwait 1 ms\nexit');
  const waiting = session.run();
  const settled = session.observeTime(1, []);
  assert.deepEqual(
    [...waiting.events, ...settled.events].map((event) => event.sequence),
    [1, 2],
  );
  const completed = session.run();
  assert.equal(session.view().status, "halted");
  assert.deepEqual(
    completed.events.map((event) => [event.kind, event.sequence]),
    [["exit", 3]],
  );
  assert.deepEqual(session.run().events, []);
});

test("zero waits remain immediate, also right before exit", async () => {
  for (const [source, kinds] of [
    ["wait 0 s\nexit", ["exit"]],
    ['wait 0 s\nsay "visible"\nexit', ["say", "exit"]],
    ['say "ordinary"\nexit', ["say", "exit"]],
  ] as const) {
    const { session } = await opened(source, FRESH);
    const { events } = session.run();
    const { state } = session.inspectState();
    assert.deepEqual(
      [session.view().status, state.nextActionId, state.foregroundAction, state.lastSettlement],
      ["halted", 1, null, null],
      source,
    );
    assert.deepEqual(
      events.map((event) => event.kind),
      kinds,
      source,
    );
  }
});

test("a replayed settlement changes nothing", async () => {
  const { session } = await opened("wait 1 ms\nwait 10 ms\nexit");
  session.run();
  session.observeTime(1, []);
  session.run();
  assert.equal(session.view().status, "waiting");
  const active = session.exportSave();
  const settlement = session.inspectState().state.lastSettlement;
  assert.ok(settlement !== null);
  const replay = session.completeAction({
    actionId: settlement.actionId,
    actionKind: "delay",
    payload: {
      kind: "time",
      currentSessionTimeMs: session.inspectState().state.currentSessionTimeMs,
    },
  });
  assert.deepEqual(replay.outcome, { kind: "alreadySettled", settlement });
  assert.deepEqual(replay.events, []);
  assert.equal(session.exportSave(), active);
});

test("a wait converts its unit exactly, keeps a measured fractional start, and fails a deadline past the limit before an action request", async () => {
  // A length is whole milliseconds (#4130): the unit converts exactly and the product is made whole.
  for (const [source, expected] of [
    ["wait 0.5 s", 500],
    ["wait 1 ms", 1],
    ["wait 0.001 s", 1],
    ["wait 0.00005 min", 3],
    ["wait 0.0000005 h", 2],
  ] as const) {
    const { session } = await opened(`${source}\nexit`);
    session.run();
    const delay = delayAction(session);
    assert.equal(delay.deadlineMs, expected, source);
    assert.ok(delay.deadlineMs > delay.createdAtMs, source);
  }

  // Three milliseconds before the limit, a longer wait fails at its operand before any action is requested.
  {
    const source = "wait 4 ms";
    const { session } = await opened(`${source}\nexit`, {
      initialSessionTimeMs: MAX_RUNTIME_SESSION_TIME_MS - 3,
    });
    const { events } = session.run();
    const { failure, status } = session.view();
    assert.equal(status, "failed", source);
    assert.equal(failure?.code, "TSR050", source);
    // The failure points at the authored duration operand after `wait `.
    assert.deepEqual(
      [failure?.span.start.offset, failure?.span.end.offset],
      ["wait ".length, source.length],
      source,
    );
    assert.deepEqual(
      events.map((event) =>
        event.kind === "runtimeFailure"
          ? { kind: event.kind, code: event.code, span: event.span }
          : { kind: event.kind },
      ),
      [{ kind: "runtimeFailure", code: "TSR050", span: failure?.span }],
      source,
    );
    assert.equal(session.view().foregroundAction, null, source);
    assert.equal(session.inspectState().state.nextActionId, 1, source);
  }

  // Waits from a measured fractional start follow each other from where the last one ended.
  const sequential = (await opened("wait 1 ms\nwait 2 ms\nexit", { initialSessionTimeMs: 0.1 }))
    .session;
  sequential.run();
  assert.equal(delayAction(sequential).deadlineMs, 1.1);
  sequential.observeTime(1.1, []);
  sequential.run();
  assert.equal(sequential.view().status, "waiting");
  assert.equal(delayAction(sequential).createdAtMs, 1.1);
  assert.ok(delayAction(sequential).deadlineMs > 1.1);

  // The last fractional start below 2^52 ms: its 1 ms wait's deadline is the next time the clock holds, and restores.
  const largest = await opened("wait 1 ms\nexit", { initialSessionTimeMs: 2 ** 52 - 0.5 });
  largest.session.run();
  assert.equal(delayAction(largest.session).deadlineMs, 2 ** 52);
  const restored = restoreGeneratedSession(largest.build, largest.session.exportSave());
  restored.observeTime(2 ** 52, []);
  assert.equal(restored.view().status, "running");
});

test("wait is a keyword: a call form with a bare number is refused at its parenthesis", () => {
  const callForm = compileSource("wait(1)");
  assert.equal(callForm.plan, null);
  assert.deepEqual(
    callForm.diagnostics.map((diagnostic) => [diagnostic.code, diagnostic.span.start.offset]),
    [["TSP012", "wait".length]],
  );
  assert.equal(compileSource("wait (1 + 2) s\nexit").diagnostics.length, 0);
});

/**
 * For each kind of pending action, a script whose statement starts one, and how it then settles with the most events it
 * can publish: a failed write or an unavailable camera a warning and the completion, a source that cannot load a warning
 * and the completions of its media and of the wait for it, any other action its completion (a timer or button in the
 * statements that follow). Keyed by kind, so a new kind needs its row.
 */
const FULLEST_SETTLEMENTS: {
  readonly [K in PendingActionOf<PlaceOwner>["kind"]]: {
    readonly source: string;
    readonly settle: (
      session: GeneratedRuntimeSession,
      actionId: number,
    ) => { readonly events: readonly GeneratedEvent[] };
  };
} = {
  delay: { source: "wait 1 s\nexit", settle: (s) => s.observeTime(1_000, []) },
  chatPacingGate: {
    source: 'say "Read this.", 1 s\nexit',
    settle: (s) => s.observeTime(1_000, []),
  },
  interaction: {
    source: 'let name = askText(hint: "Name")\nexit',
    settle: (s, actionId) =>
      s.completeAction({
        actionId,
        actionKind: "interaction",
        interactionKind: "text",
        payload: { kind: "submittedText", submittedText: "Ada" },
      }),
  },
  mediaPlayback: {
    source: 'playAudio "sounds/bell.mp3"\nexit',
    settle: (s) => s.reportMediaLoad(1, { kind: "failed" }),
  },
  media: {
    source: 'playAudio "sounds/bell.mp3"\nexit',
    settle: (s) => s.reportMediaLoad(1, { kind: "failed" }),
  },
  storageWrite: {
    source: 'save 2 as "k"\nexit',
    settle: (s, actionId) =>
      s.completeAction({ actionId, actionKind: "storageWrite", payload: { kind: "failed" } }),
  },
  capture: {
    source: "let photo = takePhoto()\nexit",
    settle: (s, actionId) =>
      s.completeAction({
        actionId,
        actionKind: "capture",
        payload: { kind: "unavailable", reason: "denied" },
      }),
  },
  fileStore: {
    source: 'let file = fileFromBase64("YWJj", default: null)\nexit',
    settle: (s, actionId) =>
      s.completeAction({ actionId, actionKind: "fileStore", payload: { kind: "failed" } }),
  },
  lock: {
    source: 'let locked = encryptText("x", password: "p", publicKey: false, timeLock: false)\nexit',
    settle: (s, actionId) =>
      s.completeAction({ actionId, actionKind: "lock", payload: { kind: "locked", text: "AAAA" } }),
  },
  timer: {
    source: "let t = timer async 1 s\nt.stop()\nexit",
    settle: (s, actionId) => stepUntilSettled(s, actionId),
  },
  permanentButton: {
    source: 'let b = showPermanentButton "Hint" {\n  wait 1 s\n}\nb.remove()\nexit',
    settle: (s, actionId) => stepUntilSettled(s, actionId),
  },
};

/** `session` stepped a statement at a time until it settles `actionId`: the events. */
function stepUntilSettled(session: GeneratedRuntimeSession, actionId: number) {
  const events: GeneratedEvent[] = [];
  for (let steps = 0; !settles(events, actionId); steps += 1) {
    assert.ok(steps < 5 && session.view().status !== "failed");
    events.push(...session.step().events);
  }
  return { events };
}

function settles(events: readonly GeneratedEvent[], actionId: number): boolean {
  return events.some(
    (event) => event.kind === "actionCompleted" && event.settlement.actionId === actionId,
  );
}

/** The pending action of `kind` that `session` holds, if any. */
function activeAction(session: GeneratedRuntimeSession, kind: string) {
  const view = session.view();
  return [view.foregroundAction, ...view.backgroundActions].find((action) => action?.kind === kind);
}

test("the statement that starts an action of each kind leaves room for its fullest settlement", async () => {
  for (const [kind, { source, settle }] of Object.entries(FULLEST_SETTLEMENTS)) {
    const build = await debugBuild(source);
    const session = createFreshGeneratedSession(build, {
      ...FRESH,
      persistentScriptStorage: true,
      wallClockMs: Date.UTC(2026, 9, 14, 12, 0, 0),
    });
    // Stepped to the statement that starts the action, and saved there: Step, then Run to the first statement's stop.
    session.step();
    session.run();
    for (let steps = 0; ; steps += 1) {
      const next = session.fork();
      next.step();
      if (activeAction(next, kind) !== undefined) break;
      assert.ok(steps < 10 && next.view().status !== "failed", kind);
      session.step();
    }
    const save = session.exportSave();
    // The fewest event numbers left that the statement starts the action with; with fewer, it fails cleanly, which
    // takes one number for its failure.
    let started: GeneratedRuntimeSession | undefined;
    for (let left = 1; started === undefined; left += 1) {
      assert.ok(left <= 8, kind);
      const crowded = restoreGeneratedSession(
        build,
        rewrittenSave(save, (state) => (state.nextEventSequence = Number.MAX_SAFE_INTEGER - left)),
      );
      crowded.step();
      if (activeAction(crowded, kind) !== undefined) started = crowded;
      else assert.equal(crowded.view().failure?.code, "TSR051", kind);
    }
    const { actionId } = activeAction(started, kind)!;
    assert.ok(settles(settle(started, actionId).events, actionId), kind);
    const settled = started.exportSave();
    assert.equal(restoreGeneratedSession(build, settled).exportSave(), settled, kind);
  }
});
