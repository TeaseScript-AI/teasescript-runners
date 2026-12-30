import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileProject } from "../../../src/compiler.js";
import { generateJavaScript } from "../../../src/compiler/javascript/generate.js";
import {
  type GeneratedBuild,
  loadBuild,
  type ProgramFunction,
} from "../../../src/runtime/chain/build.js";
import {
  createFreshGeneratedSession,
  type GeneratedRandomOptions,
  type GeneratedRuntimeSession,
  restoreGeneratedSession,
} from "../../../src/runtime/chain/session.js";
import type { GeneratedLibrary } from "../../../src/runtime/entries/library.js";
import { createXorShift32State } from "../../../src/runtime/random/random.js";
import { randomFunction } from "../../../src/runtime/expression-rules/draws.js";
import { copySpan } from "../../../src/plan/source-location.js";
import {
  expireTimerAction,
  RoundRecorder,
} from "../../../src/runtime/operations/timer-lifecycle.js";
import {
  compileRandomPolicy,
  controlledIndex,
  RandomControl,
  RandomDecideRequired,
  RandomDecisionError,
  type RandomControlOptions,
  type RandomOutcome,
} from "../../../src/runtime/random/random-control.js";
import { RuntimeSessionError } from "../../../src/runtime/errors.js";
import { skipping } from "../../helpers/core-refusals.js";
import { factsOf } from "../../helpers/plan-facts.js";

const test = skipping(baseTest, import.meta.url);

// What a host of a session of generated code meets around its answers (#3027 step 5, ruling 44702 and the ruling on
// the count): where a control is given and for how long, a control without `decide`, options read once, the count's
// limit, a `decide` that calls the session, a choice before a fault in a staged `say`, and the save's count.

const SEED = 7;
/** `randomInteger(1..=3)`'s natural results from seed 7, the first and the second draw: 1 and 1. */
const NATURAL = "1";
const SOURCE = [
  "wait 1 s",
  "say randomInteger(1..=3), instant",
  "wait 1 s",
  "say randomInteger(1..=3), instant",
  "exit",
].join("\n");

async function built(
  source: string,
  form: "release" | "debug",
): Promise<GeneratedBuild<GeneratedLibrary>> {
  const { diagnostics, plan } = compileProject([{ path: "main.tease", source }]);
  assert.deepEqual(diagnostics, []);
  const { module, table } = generateJavaScript(plan!, form === "debug" ? { form } : {});
  const imported: unknown = await import(
    `data:text/javascript;base64,${Buffer.from(module).toString("base64")}`
  );
  assert.ok(typeof imported === "object" && imported !== null && "default" in imported);
  // EVIDENCE: `PROGRAM_HEAD` writes `program(rt)` as the module's default export.
  return loadBuild(plan!, table, imported.default as ProgramFunction<GeneratedLibrary>);
}

const choose = (value: number): RandomControlOptions => ({
  decide: () => ({ kind: "choose", outcome: { kind: "number", value } }),
});
const said = (session: GeneratedRuntimeSession, options?: GeneratedRandomOptions): string[] =>
  session.run(options).events.flatMap((event) => (event.kind === "say" ? [event.text] : []));
/** Past the first wait, then the first say. */
function toFirstSay(session: GeneratedRuntimeSession, options?: GeneratedRandomOptions): string[] {
  session.run();
  session.observeTime(1000, []);
  return said(session, options);
}

for (const form of ["release", "debug"] as const) {
  test(`${form}: a control without decide is refused before anything runs, at creation, restore and a command`, async () => {
    const build = await built(SOURCE, form);
    for (const randomControl of [{}, { filter: { kinds: [] } }] as const)
      assert.throws(
        () => createFreshGeneratedSession(build, { seed: SEED }, undefined, { randomControl }),
        RandomDecideRequired,
      );
    const session = createFreshGeneratedSession(build, { seed: SEED });
    session.run();
    const save = session.exportSave();
    assert.throws(
      () => restoreGeneratedSession(build, save, undefined, { randomControl: {} }),
      RandomDecideRequired,
    );
    session.observeTime(1000, []);
    const before = session.exportSave();
    assert.throws(
      () => session.run({ randomControl: { filter: { sites: [] } } }),
      RandomDecideRequired,
    );
    assert.equal(session.exportSave(), before, "the refused command changed nothing");
    assert.deepEqual(said(session), [NATURAL]);
  });

  test(`${form}: a command's control holds for that command; null leaves it natural; forks and restores take their own`, async () => {
    const build = await built(SOURCE, form);
    const other = await built(SOURCE, form === "debug" ? "release" : "debug");
    const session = createFreshGeneratedSession(build, { seed: SEED }, undefined, {
      randomControl: choose(3),
    });
    assert.deepEqual(toFirstSay(session, { randomControl: choose(2) }), ["2"]);
    const save = session.exportSave();
    const plays: [string, GeneratedRuntimeSession, string][] = [
      ["the session's own", session, "3"],
      ["a fork", session.fork(), "3"],
      ["a fork given null", session.fork({ randomControl: null }), NATURAL],
      ["a fork given its own", session.fork({ randomControl: choose(2) }), "2"],
      ["forkInto the other form", session.forkInto(other), "3"],
      ["a restore", restoreGeneratedSession(build, save), NATURAL],
      [
        "a restore given a control",
        restoreGeneratedSession(build, save, undefined, { randomControl: choose(2) }),
        "2",
      ],
    ];
    for (const [name, branch, shown] of plays) {
      branch.observeTime(2000, []);
      assert.deepEqual(said(branch), [shown], name);
      assert.equal(branch.view().forcedRandomChoices, shown === NATURAL ? 1 : 2, name);
    }
    const plain = createFreshGeneratedSession(build, { seed: SEED }, undefined, {
      randomControl: choose(3),
    });
    assert.deepEqual(toFirstSay(plain, { randomControl: null }), [NATURAL]);
    assert.equal(plain.inspectState().state.randomControl, null);
  });

  test(`${form}: each command's control replaces the session's for that command, and its null leaves it natural`, async () => {
    // Each play's draw: the session's control chooses 3, the command's 2; natural is 1 (and a round of 1 s).
    const repeats = { filter: { kinds: ["timerRepeat"] } } as const;
    const deadline = (session: GeneratedRuntimeSession) =>
      session
        .inspectState()
        .state.backgroundActions.flatMap((action) =>
          action.kind === "timer" && action.timer.range !== null ? [action.timer.deadlineMs] : [],
        )[0];
    const build = await built(SOURCE, form);
    for (const command of ["run", "runOn"] as const)
      for (const [given, shown] of [
        [choose(2), "2"],
        [null, NATURAL],
      ] as const) {
        const session = createFreshGeneratedSession(build, { seed: SEED }, undefined, {
          randomControl: choose(3),
        });
        session.run();
        session.observeTime(1000, []);
        const result = session[command]({ randomControl: given });
        assert.deepEqual(
          result.events.flatMap((event) => (event.kind === "say" ? [event.text] : [])),
          [shown],
          `${command} ${shown}`,
        );
        // The next command keeps the session's own control again.
        session.observeTime(2000, []);
        assert.deepEqual(said(session), ["3"], `${command} ${shown}, then run`);
      }
    const timed = await built(
      ["let t = timer(duration: (1..=3) s, async: true, repeat: true)", "wait 5 s", "exit"].join(
        "\n",
      ),
      form,
    );
    for (const [given, expected] of [
      [{ ...repeats, ...choose(2) }, 3000],
      [null, 2000],
      [undefined, 4000],
    ] as const) {
      const session = createFreshGeneratedSession(timed, { seed: SEED }, undefined, {
        randomControl: { ...repeats, ...choose(3) },
      });
      session.run();
      session.observeTime(1000, [], given === undefined ? undefined : { randomControl: given });
      assert.equal(deadline(session), expected, `observeTime ${expected}`);
    }
    // Plan round 1's play: a failed media report drops a cue that held catch-up, and a repeat round due at 1 s is drawn.
    const media = await built(
      [
        'let m = playAudio async "m.mp3" {',
        "  at 1 s {",
        '    say "cue", instant',
        "  }",
        "}",
        "let t = timer(duration: (1..=3) s, async: true, repeat: true)",
        'save 77 as "inside"',
        "wait 10 s",
        "exit",
      ].join("\n"),
      form,
    );
    for (const [given, expected] of [
      [{ ...repeats, ...choose(2) }, 3000],
      [null, 2000],
      [undefined, 4000],
    ] as const) {
      const session = createFreshGeneratedSession(
        media,
        { seed: SEED, persistentScriptStorage: true },
        undefined,
        { randomControl: { ...repeats, ...choose(3) } },
      );
      session.run();
      session.reportMediaLoad(1, { kind: "loaded", durationMs: 5000 });
      session.run();
      session.observeTime(1000, [{ mediaId: 1, segment: 1, progressMs: 1000 }]);
      session.reportMediaLoad(
        1,
        { kind: "failed" },
        given === undefined ? undefined : { randomControl: given },
      );
      assert.equal(deadline(session), expected, `reportMediaLoad ${expected}`);
    }
    const other = await built(SOURCE, form === "debug" ? "release" : "debug");
    const forked = createFreshGeneratedSession(build, { seed: SEED }, undefined, {
      randomControl: choose(3),
    });
    forked.run();
    const into = forked.forkInto(other, { randomControl: choose(2) });
    into.observeTime(1000, []);
    assert.deepEqual(said(into), ["2"], "forkInto given its own");
  });

  test(`${form}: each option is read once, so a host object whose second read differs plays its first`, async () => {
    const build = await built(SOURCE, form);
    let reads = 0;
    const session = createFreshGeneratedSession(build, { seed: SEED });
    const result = toFirstSay(session, {
      get randomControl() {
        reads += 1;
        return reads === 1 ? choose(3) : null;
      },
    });
    assert.deepEqual([result, reads], [["3"], 1]);
    let decides = 0;
    const getter = {
      get decide() {
        decides += 1;
        return decides === 1 ? choose(2).decide : undefined;
      },
    };
    // EVIDENCE: test-only: a host object whose `decide` getter gives a function once, then nothing.
    const randomControl = getter as RandomControlOptions;
    const created = createFreshGeneratedSession(build, { seed: SEED }, undefined, {
      randomControl,
    });
    assert.deepEqual([toFirstSay(created), decides], [["2"], 1]);
  });

  test(`${form}: a decide that calls the session ends it as RandomDecisionError`, async () => {
    const build = await built(SOURCE, form);
    const session: GeneratedRuntimeSession = createFreshGeneratedSession(
      build,
      { seed: SEED },
      undefined,
      {
        randomControl: {
          decide: () => {
            session.view();
            return { kind: "natural" };
          },
        },
      },
    );
    session.run();
    session.observeTime(1000, []);
    assert.throws(
      () => session.run(),
      (error: unknown) =>
        error instanceof RandomDecisionError && error.cause instanceof RuntimeSessionError,
    );
    assert.throws(() => session.view(), RuntimeSessionError);
  });

  test(`${form}: a choice before a fault that discards a staged say keeps its receipt and its count`, async () => {
    const build = await built(
      [
        "let items = [1]",
        "items.removeFirst()",
        'say "${random()} ${items.random}", instant',
        "exit",
      ].join("\n"),
      form,
    );
    const session = createFreshGeneratedSession(build, { seed: SEED }, undefined, {
      randomControl: {
        decide: () => ({ kind: "choose", outcome: { kind: "number", value: 0.5 } }),
      },
    });
    const result = session.run();
    assert.deepEqual(
      result.events.map((event) => (event.kind === "runtimeFailure" ? event.code : event.kind)),
      ["TSR019"],
    );
    const outcome: RandomOutcome = { kind: "number", value: 0.5 };
    assert.deepEqual(result.randomChoices, [
      { drawId: SEED, site: "main.tease:3:8", kind: "random", outcome },
    ]);
    assert.equal(session.view().forcedRandomChoices, 1);
  });

  test(`${form}: a draw nested in a prepared path's key and in a method receiver's key asks the host`, async () => {
    // The family's matrix is representative: it plays each place's own draws, not every draw nested in a key.
    const build = await built(
      [
        'let rows = dict{ "true": ["a"], "false": ["b"] }',
        'rows["${chance(30)}"][0] = "z"',
        'rows["${chance(30)}"].add("z")',
        'say "=${rows["true"][0]}${rows["false"][0]}${rows["false"].length}=", instant',
        "exit",
      ].join("\n"),
      form,
    );
    const seen: { kind: string; site: string; support: unknown }[] = [];
    const session = createFreshGeneratedSession(build, { seed: SEED }, undefined, {
      randomControl: {
        decide: ({ kind, site, support }) => {
          seen.push({ kind, site, support });
          return { kind: "choose", outcome: { kind: "boolean", value: false } };
        },
      },
    });
    assert.deepEqual(said(session), ["=az2="]);
    const support = { kind: "chance", percent: 30 };
    assert.deepEqual(seen, [
      { kind: "chance", site: "main.tease:2:9", support },
      { kind: "chance", site: "main.tease:3:9", support },
    ]);
    // The first natural draw from seed 7 at 30 percent is true (the family's `chance(30)` case), so its say differs.
    assert.notDeepEqual(said(createFreshGeneratedSession(build, { seed: SEED })), ["=az2="]);
  });

  test(`${form}: a save holds the count as { forcedChoices, pending: null }`, async () => {
    const build = await built(SOURCE, form);
    const session = createFreshGeneratedSession(build, { seed: SEED }, undefined, {
      randomControl: choose(3),
    });
    toFirstSay(session);
    const save = session.exportSave();
    const parsed: { state: Record<string, unknown> } = JSON.parse(save);
    assert.deepEqual(parsed.state.randomControl, { forcedChoices: 1, pending: null });
    assert.equal(restoreGeneratedSession(build, save).exportSave(), save);
  });
}

test("Debug: step and step to event take the command's control", async () => {
  const build = await built(
    ["say randomInteger(1..=3), instant", "say randomInteger(1..=3), instant", "exit"].join("\n"),
    "debug",
  );
  const session = createFreshGeneratedSession(build, { seed: SEED }, undefined, {
    randomControl: choose(1),
  });
  session.step();
  assert.deepEqual(session.run().events, []);
  const first = session.step({ randomControl: choose(3) });
  assert.deepEqual(
    first.events.flatMap((event) => (event.kind === "say" ? [event.text] : [])),
    ["3"],
  );
  const next = session.stepToEvent({ randomControl: choose(2) });
  assert.deepEqual(
    next.events.flatMap((event) => (event.kind === "say" ? [event.text] : [])),
    ["2"],
  );
  assert.deepEqual(
    [
      first.randomChoices?.[0]?.site,
      next.randomChoices?.[0]?.site,
      session.view().forcedRandomChoices,
    ],
    ["main.tease:1:5", "main.tease:2:5", 2],
  );
});

test("a draw its plan instruction does not register is refused under control, before the generator advances", () => {
  const { plan } = compileProject([
    {
      path: "main.tease",
      source: "say randomInteger(1..=3), instant\nsay random(), instant\nexit",
    },
  ]);
  assert.ok(plan !== null);
  const facts = factsOf(plan);
  // An empty filter selects no draw, and the origin is still checked.
  const policy = compileRandomPolicy(facts, {
    filter: { kinds: [] },
    decide: () => ({ kind: "natural" }),
  });
  const control = new RandomControl(facts, policy);
  const say = plan.instructions.findIndex((instruction) => instruction.kind === "say");
  const at = (column: number) => ({
    so: column,
    sl: 0,
    sc: column,
    eo: column + 1,
    el: 0,
    ec: column + 1,
  });
  const rng = createXorShift32State(SEED);
  assert.equal(
    controlledIndex(rng, control, say, at(4), "randomInteger", 3, () => [1, 2, 3], null, null),
    0,
  );
  assert.notEqual(rng.state, SEED, "the registered draw sampled");
  for (const [instruction, column, kind] of [
    [say, 0, "randomInteger"],
    [say, 4, "random"],
    [say + 1, 4, "randomInteger"],
  ] as const) {
    const before = rng.state;
    assert.throws(
      () =>
        controlledIndex(
          rng,
          control,
          instruction,
          at(column),
          kind,
          3,
          () => [1, 2, 3],
          null,
          null,
        ),
      /is no draw that instruction \d+ of the plan registers/,
    );
    assert.equal(rng.state, before, `${instruction} ${column} ${kind}`);
  }
});

test("the shared draws and a repeat round refuse a draw their instruction does not register, before the generator advances", async () => {
  const build = await built(
    [
      "say randomInteger(1..=3), instant",
      "let t = timer(duration: (1..=3) s, async: true, repeat: true)",
      "wait 5 s",
      "exit",
    ].join("\n"),
    "release",
  );
  const { facts } = build;
  const control = new RandomControl(
    facts,
    compileRandomPolicy(facts, { filter: { kinds: [] }, decide: () => ({ kind: "natural" }) }),
  );
  const say = facts.sites.findIndex((site) => site.kind === "say");
  const timer = facts.sites.findIndex((site) => site.kind === "startTimer");
  const span = copySpan({ so: 4, sl: 0, sc: 4, eo: 24, el: 0, ec: 24 });
  const range = { kind: "range", start: 1, end: 3, inclusive: true } as const;
  const draws = (drawInstruction: number) => ({
    trace: null,
    control,
    capabilities: {},
    startValue: null,
    snapshot: { rng: createXorShift32State(SEED) },
    drawInstruction,
    drawId: 0,
  });
  const registered = draws(say);
  assert.equal(randomFunction(registered, "randomInteger", [range], {}, span), 1);
  const unregistered = draws(timer);
  assert.throws(
    () => randomFunction(unregistered, "randomInteger", [range], {}, span),
    /is no draw that instruction \d+ of the plan registers/,
  );
  assert.equal(unregistered.snapshot.rng.state, SEED, "the refused draw did not sample");

  // A repeat round whose timer names the `say` as its owner, which registers no repeat round there.
  const session = createFreshGeneratedSession(build, { seed: SEED });
  session.run();
  const state = session.inspectState().state;
  const action = state.backgroundActions.find((candidate) => candidate.kind === "timer")!;
  const rng = { ...state.rng };
  const before = rng.state;
  assert.throws(
    () =>
      expireTimerAction(
        // EVIDENCE: test-only: the round's draw reads only the generator; the refusal comes before anything else.
        { rng } as never,
        // EVIDENCE: test-only: the session's own timer, its owner changed to an instruction that registers no round.
        { ...action, timer: { ...action.timer }, owningInstruction: say } as never,
        action.timer.deadlineMs!,
        span,
        [],
        // EVIDENCE: test-only: no hook runs before the refused draw.
        {} as never,
        RoundRecorder.of(
          "dueRound",
          () => null,
          () => control,
        ),
        true,
      ),
    /is no draw that instruction \d+ of the plan registers/,
  );
  assert.equal(rng.state, before, "the refused round did not sample");
});
