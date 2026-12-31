import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import baseTest from "node:test";

import { savedAtDebugStop } from "../../../src/runtime/chain/save.js";
import {
  createFreshGeneratedSession,
  type GeneratedRandomOptions,
  type GeneratedRuntimeSession,
  restoreGeneratedSession,
} from "../../../src/runtime/chain/session.js";
import { RuntimeDebugContext } from "../../../src/runtime/debug/debug-trace.js";
import type { RandomDecision, RandomOutcome } from "../../../src/runtime/random/random-control.js";
import { built, NATURAL, SEED } from "./paused-draws.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// A draw paused before a session's first instruction (#4637): the session has not started, as the interpreter reported
// it there ("Controlled randomness", docs/runtime/DEBUGGING.md: the state is the one before the unit). Expected answers
// are the interpreter's status at the same pause, and the save's form from design round 1 (#4637, comment 52583).

const SUSPEND = { kind: "suspend" } as const;
const FIRST = 'let x = randomInteger(1..=3)\nsay "${x}", instant\nexit';

/** Pauses at every draw; or answers the first draw naturally and pauses at the second. */
const pausing = (atSecond = false): GeneratedRandomOptions => {
  let draws = 0;
  return {
    randomControl: {
      mayPause: true,
      decide: () => (atSecond && ++draws === 1 ? NATURAL : SUSPEND),
    },
  };
};

type Command = "run" | "step" | "stepToEvent" | "observe";

function pausedSession(source: string, commands: readonly Command[], atSecond = false) {
  return built(source, "debug").then((build) => {
    const session = createFreshGeneratedSession(
      build,
      { seed: SEED },
      undefined,
      pausing(atSecond),
    );
    for (const command of commands)
      if (session.view().randomDraw === null) {
        if (command === "observe") session.observeTime(1);
        else session[command]();
      }
    assert.notEqual(session.view().randomDraw, null, "paused");
    return { build, session };
  });
}

/** The fields of a save's state, `JSON.parse`d from its text. */
function stateOf(save: string): Record<string, unknown> {
  // EVIDENCE: fixture: a save's text is its envelope, the session's fields under `state`.
  return (JSON.parse(save) as { state: Record<string, unknown> }).state;
}

/** Resumes the paused draw naturally with no control, under a trace of its own: what it said and the trace's origin. */
function resumed(session: GeneratedRuntimeSession) {
  const debugTrace = new RuntimeDebugContext();
  const { events } = session.resumeRandomDraw(
    { drawId: session.view().randomDraw!.drawId, outcome: "natural" },
    { randomControl: null, debugTrace },
  );
  return {
    said: events.flatMap((event) => (event.kind === "say" ? [event.text] : [])),
    origin: debugTrace.status().origin,
  };
}

test("a draw paused before the first instruction leaves the session ready in its view, its save and its restore", async () => {
  const build = await built(FIRST, "debug");
  const natural = resumed(
    (() => {
      const session = createFreshGeneratedSession(build, { seed: SEED }, undefined, pausing());
      session.run();
      return session;
    })(),
  ).said;
  for (const root of ["run", "stepToEvent"] as const) {
    // What a host may give and change before the first instruction stays, as its fields: a nested global, scene time,
    // storage, stored files, a Continue capture and Debug mode.
    const session = createFreshGeneratedSession(
      build,
      {
        seed: SEED,
        initialSessionTimeMs: 420,
        scriptStorage: [{ key: "old", value: "keep" }],
        storedFiles: ["stored:one"],
        globals: { bag: { kind: "list", items: [17, "lobby"] } },
      },
      undefined,
      pausing(),
    );
    session.applyExternalStorageEdit({ key: "new", value: 17 });
    session.observeTime(600);
    session.recordContinueCapture({ wallClockMs: 1730000000180 });
    session.setDebugMode(true);
    session[root]();
    const view = session.view();
    assert.deepEqual(
      [view.status, view.place, view.randomDraw !== null],
      ["ready", null, true],
      root,
    );
    const save = session.exportSave();
    const state = stateOf(save);
    assert.deepEqual([state.status, state.chain], ["ready", []], root);
    assert.equal(savedAtDebugStop(save), true, root);
    const restored = restoreGeneratedSession(build, save, undefined, pausing());
    assert.deepEqual(restored.view(), view, root);
    assert.deepEqual(restored.inspectState().globals, session.inspectState().globals, root);
    assert.deepEqual(stateOf(restored.exportSave()), state, root);
    // Both open a new trace at the start, as the interpreter did at a ready snapshot's first instruction.
    const live = resumed(session);
    assert.deepEqual(live, { said: natural, origin: "start" }, root);
    assert.deepEqual(resumed(restored), live, root);
  }
});

test("a pause again in the first unit keeps its earlier answers and host result", async () => {
  const build = await built(
    'say "${counter()} ${randomInteger(1..=3)} ${randomInteger(4..=6)} ${randomInteger(7..=9)}", instant\nexit',
    "debug",
    ["counter"],
  );
  let calls = 0;
  let draws = 0;
  const session = createFreshGeneratedSession(
    build,
    { seed: SEED },
    { counter: () => ++calls },
    {
      randomControl: {
        mayPause: true,
        decide: () =>
          ++draws === 1 ? { kind: "choose", outcome: { kind: "number", value: 3 } } : SUSPEND,
      },
    },
  );
  session.run();
  const again = restoreGeneratedSession(build, session.exportSave(), undefined, pausing());
  again.resumeRandomDraw({
    drawId: again.view().randomDraw!.drawId,
    outcome: { kind: "number", value: 6 },
  });
  assert.equal(again.view().status, "ready");
  const save = again.exportSave();
  // EVIDENCE: fixture: the session is paused at a draw, whose random control holds it pending.
  assert.equal((stateOf(save).randomControl as { forcedChoices: number }).forcedChoices, 2);
  assert.match(resumed(restoreGeneratedSession(build, save)).said[0]!, /^1 3 6 [789]$/);
  assert.equal(calls, 1);
});

test("a draw paused after anything ran keeps the session running", async () => {
  const cases: [string, string, Command[], boolean][] = [
    ["after the startup", `speaker vera { displayName: "Vera" }\n${FIRST}`, ["run"], false],
    ["after a wait", `wait 1 ms\n${FIRST}`, ["run", "observe", "run"], false],
    [
      "at the first statement again",
      'label top\nlet x = randomInteger(1..=3)\nsay "${x}", instant\nif x != 2 {\n    goto top\n}\nexit',
      ["run"],
      true,
    ],
    ["at a statement stop", FIRST, ["step", "run", "step"], false],
  ];
  for (const [name, source, commands, atSecond] of cases) {
    const { build, session } = await pausedSession(source, commands, atSecond);
    assert.equal(session.view().status, "running", name);
    const save = session.exportSave();
    assert.equal(restoreGeneratedSession(build, save).view().status, "running", name);
  }
});

test("a resolution and a run each read their trace once; a resolution calls its host's admitted hook only once its check admits it, before anything changes", async () => {
  const { session } = await pausedSession(`wait 1 ms\n${FIRST}`, ["run", "observe", "run"]);
  let calls = 0;
  const unchanged = (session: GeneratedRuntimeSession) => {
    const before = session.exportSave();
    return () => {
      calls++;
      assert.equal(session.exportSave(), before);
    };
  };
  const { drawId } = session.view().randomDraw!;
  const stale = { drawId: drawId + 1, outcome: "natural" } as const;
  assert.equal(
    session.resumeRandomDraw(stale, { admitted: unchanged(session) }).outcome.kind,
    "staleDraw",
  );
  assert.equal(calls, 0);
  const resolve = { drawId, outcome: "natural" } as const;
  let reads = 0;
  const debugTrace = new RuntimeDebugContext();
  const traced = {
    get debugTrace() {
      reads++;
      return debugTrace;
    },
    admitted: unchanged(session),
  };
  assert.equal(session.resumeRandomDraw(resolve, traced).outcome.kind, "resolved");
  assert.deepEqual([calls, reads], [1, 1]);
  session.run(traced);
  assert.equal(reads, 2);
});

const number = (value: number) => ({ kind: "number", value }) as const;
const choose = (outcome: RandomOutcome) => ({ kind: "choose", outcome }) as const;
/** Answers each draw by `decisions` in turn, then pauses. */
const deciding = (decisions: readonly RandomDecision[]): GeneratedRandomOptions => {
  let at = 0;
  return { randomControl: { mayPause: true, decide: () => decisions[at++] ?? SUSPEND } };
};

test("every author's draw kind resumes restored as live from its first unit", async () => {
  const images = [
    { path: "a.jpg", keywords: ["room"] },
    { path: "b.jpg", keywords: ["room"] },
  ];
  const picks = {
    "picks/a.tease": 'say "=a=", instant\nend',
    "picks/b.tease": 'say "=b=", instant\nend',
  };
  const say = (expression: string) =>
    `say "=\${randomInteger(1..=9)}= =\${${expression}}=", instant\nexit`;
  const cases: [string, Readonly<Record<string, string>>, boolean][] = [
    ...[
      "random()",
      "chance(30)",
      "randomInteger(2..6)",
      'randomWeighted(dict{ "a": 2, "b": 0, "c": 3 })',
      "randomNormal(10, 2)",
      "randomBeta(2, 5)",
      "randomPert(1, 2, 3)",
      '"${["a", "b"]}"',
      '[dict{ "b": 1, "a": 2 }, dict{ "z": 0 }, dict{}].random().values.join()',
      "[[2.5, -1], [3], []].shuffle() == null",
    ].map((expression): [string, Readonly<Record<string, string>>, boolean] => [
      expression,
      { "main.tease": say(expression) },
      true,
    ]),
    ['showImage tagged "room"', { "main.tease": 'showImage tagged "room"\nexit' }, false],
    ['call "picks/*.tease"', { "main.tease": 'call "picks/*.tease"\nexit', ...picks }, false],
    ["wait (1..=3) s", { "main.tease": "wait (1..=3) s\nexit" }, false],
  ];
  for (const [name, files, afterChosen] of cases) {
    const build = await built(files, "debug", [], images);
    const live = createFreshGeneratedSession(
      build,
      { seed: SEED },
      undefined,
      deciding(afterChosen ? [choose(number(7))] : []),
    );
    live.run();
    assert.equal(live.view().status, "ready", name);
    const restored = restoreGeneratedSession(build, live.exportSave());
    const request = { drawId: live.view().randomDraw!.drawId, outcome: "natural" } as const;
    assert.deepEqual(
      restored.resumeRandomDraw(request, pausing()),
      live.resumeRandomDraw(request, pausing()),
      name,
    );
  }
});

test("a ready save whose draw chooses among values 10,000 levels deep resumes restored as live, on a small stack", () => {
  // On a 256 KiB stack a recursive walk of the restored candidates overflows, so the resume must not make one (#4840).
  const helpers = new URL("./paused-draws.js", import.meta.url).href;
  const sessions = new URL("../../../src/runtime/chain/session.js", import.meta.url).href;
  const script = `
    import assert from "node:assert/strict";
    const { built, SEED } = await import(${JSON.stringify(helpers)});
    const { createFreshGeneratedSession, restoreGeneratedSession } = await import(${JSON.stringify(sessions)});
    let value = 1;
    for (let level = 0; level < 10_000; level++) value = { kind: "list", items: [value] };
    const options = () => ({ kind: "list", items: [value, 2] });
    const build = await built('say "\${options().random() == null}", instant\\nexit', "debug", ["options"]);
    const policy = { randomControl: { mayPause: true, decide: () => ({ kind: "suspend" }) } };
    const live = createFreshGeneratedSession(build, { seed: SEED }, { options }, policy);
    live.run();
    assert.equal(live.view().status, "ready");
    const restored = restoreGeneratedSession(build, live.exportSave());
    const request = { drawId: live.view().randomDraw.drawId, outcome: "natural" };
    const said = (session) =>
      session.resumeRandomDraw(request, { randomControl: null }).events.flatMap((event) => event.kind === "say" ? [event.text] : []);
    assert.deepEqual(said(restored), ["false"]);
    assert.deepEqual(said(live), ["false"]);
  `;
  const child = spawnSync(
    process.execPath,
    ["--stack-size=256", "--input-type=module", "-e", script],
    { encoding: "utf8", timeout: 60_000 },
  );
  assert.equal(child.status, 0, child.stderr || String(child.error));
});
