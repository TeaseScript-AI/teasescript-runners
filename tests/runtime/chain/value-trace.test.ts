import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import baseTest from "node:test";

import { generateJavaScript } from "../../../src/compiler/javascript/generate.js";
import { wholeDuration } from "../../../src/duration.js";
import {
  createFreshGeneratedSession,
  type GeneratedRuntimeSession,
} from "../../../src/runtime/chain/session.js";
import {
  RuntimeDebugContext,
  type RuntimeDebugRecord,
} from "../../../src/runtime/debug/debug-trace.js";
import {
  keepHeld,
  missingEntries,
  RECORD_COMMIT,
  RECORD_FROZEN,
  recordingCommit,
  writeOnExit,
} from "../../helpers/frozen-files.js";
import { compileValidPlan } from "../../helpers/compile-valid-plan.js";
import type { PausableRandomControlOptions } from "../../../src/runtime/random/random-control.js";
import {
  frozenTrace,
  MODES,
  moduleBuild,
  OBSERVATIONS,
  PLAYS,
  recordTrace,
  releaseBuild,
  type TraceCase,
  traceExpectations,
  type TraceExpectation,
  type TraceMode,
  type TraceObservation,
  type TraceRecording,
  traceParity,
  tracePlan,
  debugBuild,
  writeTraceFiles,
} from "../../helpers/value-trace/trace-parity.js";
import { TRACE_CASES } from "./value-trace/cases.js";
import { DECIDED_CASES } from "./value-trace/decided-cases.js";
import { skippedListed, skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// A session of generated code's debug form records where its values come from as the interpreter did, frozen in
// `expected/value-trace.json` and `value-trace-observations.json` (#3027 step 7, #1695; `docs/runtime/DEBUGGING.md`,
// "Debug trace"), through the hooks its regions call (`d.trace`) and the adapters its
// entries call, played through the debug form's emission (`src/compiler/javascript/trace-hooks.ts`).

const FRESH = { seed: 7 };

const CASES: readonly TraceCase[] = [...TRACE_CASES, ...DECIDED_CASES];
const NAMES = CASES.map((item) => item.name);
/** A case's test's title, as its call below writes it (a literal there, so that `tools/review-list.mjs` reads it). */
const titleOf = (name: string) => `${name}: today's trace in every mode`;
const { plays, observations } = RECORD_FROZEN
  ? { plays: {}, observations: {} }
  : traceExpectations();
// The frozen files hold each case and no other, each play its case's modes, and each readable observation its case's
// first mode: checked as the files load, whatever tests a run selects.
if (!RECORD_FROZEN) {
  assert.deepEqual(
    [Object.keys(plays).sort(), Object.keys(observations).sort()],
    [[...NAMES].sort(), [...NAMES].sort()],
    "the cases of expected/value-trace.json and value-trace-observations.json",
  );
  for (const item of CASES) {
    assert.deepEqual(
      Object.keys(plays[item.name]!.checks).sort(),
      [...(item.modes ?? MODES)].sort(),
      item.name,
    );
    assert.equal(observations[item.name]!.mode, (item.modes ?? MODES)[0], item.name);
  }
}
/**
 * In a record run, each case's trace as its play recorded it; both files are written as `writeOnExit` says, a held
 * case's trace as frozen (`keepHeld`).
 */
const recorded = new Map<string, TraceExpectation>();
if (RECORD_FROZEN) {
  const commit = recordingCommit(PLAYS, RECORD_COMMIT);
  writeOnExit(
    `${PLAYS} and ${OBSERVATIONS}`,
    () =>
      keepHeld(
        NAMES,
        recorded,
        (name) => skippedListed(import.meta.url, titleOf(name)) !== undefined,
        () => {
          const frozen = traceExpectations();
          return Object.fromEntries(
            Object.keys(frozen.plays).map((name) => [
              name,
              { play: frozen.plays[name]!, observation: frozen.observations[name]! },
            ]),
          );
        },
      ) ?? missingEntries(NAMES, recorded),
    () => writeTraceFiles(commit, NAMES, recorded),
  );
}

/** What `item`'s play is checked against: in a record run, what it recorded. */
const expectationOf = (item: TraceCase): TraceExpectation =>
  recorded.get(item.name) ?? { play: plays[item.name]!, observation: observations[item.name]! };

for (const item of CASES)
  test(`${item.name}: today's trace in every mode`, async () => {
    const plan = tracePlan(item.source, item.declared);
    const debug = await debugBuild(plan);
    const release = await releaseBuild(plan);
    if (RECORD_FROZEN) {
      const recordings = (item.modes ?? MODES).map((mode) => {
        const verdict = recordTrace(item, mode, debug, release);
        assert.ok("records" in verdict, `${mode}: ${JSON.stringify(verdict)}`);
        if (mode !== "attach")
          assert.ok(verdict.records > 0, `${mode}: the trace recorded nothing`);
        return verdict;
      });
      recorded.set(item.name, frozenTrace(item, recordings));
      // (every check ran as it recorded; one case replays what it recorded)
      if (item !== CASES[0]) return;
    }
    for (const mode of item.modes ?? MODES) {
      const verdict = traceParity(item, mode, debug, release, expectationOf(item));
      assert.ok("records" in verdict, `${mode}: ${JSON.stringify(verdict)}`);
      // A trace attached at the third operation of a shorter play records nothing.
      if (mode !== "attach") assert.ok(verdict.records > 0, `${mode}: the trace recorded nothing`);
    }
  });

// Two cases whose trace is stated here from the trace's rules (`docs/runtime/DEBUGGING.md`, "Debug trace") and not
// frozen: V30 refuses the sources the interpreter's trace was recorded for (#5730). Each mode still plays beside an
// untraced twin and, but for `pause`, the release form (`recordTrace`).

/** The trace's last observation of `item` played in `mode`, on its source's debug and release builds. */
function lastObservation(
  item: TraceCase,
  mode: TraceMode,
  debug: Awaited<ReturnType<typeof debugBuild>>,
  release: Awaited<ReturnType<typeof releaseBuild>>,
): TraceObservation {
  const verdict = recordTrace(item, mode, debug, release);
  assert.ok("last" in verdict && verdict.last !== null, `${mode}: ${JSON.stringify(verdict)}`);
  assert.equal(verdict.last.observation.status.failure, null, `${mode}: the trace failed`);
  return verdict.last.observation;
}

test("a rejected say inside a branch leaves no output, draw, link or decision behind", async () => {
  const source = 'let pace = hostPace\nif pace <= 0 s {\n    say "${["a", "b"]}", pace\n}\nexit';
  const plan = tracePlan(source, ["hostPace"]);
  const [debug, release] = [await debugBuild(plan), await releaseBuild(plan)];
  const accepted = ["decision", "interpolation", "output", "random"];
  // The branch is taken at both paces. A say is rejected at a negative one, which the compiler cannot know (V30 §13).
  for (const [milliseconds, failure, left, draws] of [
    [0, /^$/u, accepted, 1],
    [-1000, /^Say pacing must be a duration of at least 0 seconds/u, [], 0],
  ] as const) {
    const globals = { hostPace: wholeDuration(milliseconds) };
    const session = createFreshGeneratedSession(release, { ...FRESH, globals });
    session.run();
    assert.match(session.view().failure?.message ?? "", failure);
    for (const mode of ["run", "step", "event"] as const) {
      const item = { name: "a say at the host's pace", source, globals };
      const { records, status, outputs, recent } = lastObservation(item, mode, debug, release);
      const label = `${mode} at ${milliseconds} ms`;
      const kinds = records.map(({ kind }) => kind).filter((kind) => accepted.includes(kind));
      assert.deepEqual(kinds.sort(), left, label);
      assert.equal(status.draws, draws, label);
      assert.deepEqual([outputs.length, recent.length], [draws, draws], label);
    }
  }
});

test("a receiver kept for the rest of its statement is explained by the value it selects, where its key changes the list", async () => {
  // `random` draws a position once, the first of two at this seed, before the key removes the first list. The path is
  // followed after the key (V30 §5): the receiver is `[2]`, not the `[0]` that stood there at the draw.
  const source =
    "let rows = [[[[0]], [[5]]], [[[2]], [[3]]]]\nfunction pick(value) {\n    return value\n}\nrows[0].random[rows.removeFirst().length - 2].add(pick(7))\nexit";
  const item = { name: "a kept receiver", source };
  const plan = tracePlan(source);
  const [debug, release] = [await debugBuild(plan), await releaseBuild(plan)];
  for (const mode of ["run", "step", "event", "pause"] as const) {
    const { records, status } = lastObservation(item, mode, debug, release);
    const causes = (record: (typeof records)[number] | undefined) =>
      record?.dependencies.map(({ id }) => {
        const { kind, preview } = records.find((other) => other.id === id)!;
        return [kind, preview];
      });
    assert.equal(status.draws, 1, `${mode}: the trace draws nothing itself`);
    const receivers = records.filter(({ kind }) => kind === "temporary");
    assert.deepEqual(
      receivers.map(({ preview }) => preview),
      ["[2]"],
      mode,
    );
    const removed = ["mutation", "[[[[2]], [[3]]]]"];
    // Each version its path read: the list the draw was made in, the draw, and what the key left.
    const declared = ["declaration", "[[[[0]], [[5]]], [[[2]], [[3]]]]"];
    assert.deepEqual(causes(receivers[0]), [declared, ["random", "[[0]]"], removed], mode);
    const change = records.at(-1);
    assert.deepEqual([change?.kind, change?.preview], ["mutation", "[[[[2, 7]], [[3]]]]"], mode);
    assert.deepEqual(causes(change), [removed, ["return", "7"]], mode);
  }
});

test("a type test that a missing step answers before its key runs is explained by the values that step read", async () => {
  const source =
    "function at { return 0 }\nlet rows = [[5]]\nlet i = 3\nlet answer = rows[i][at()] is null\nsay answer\nexit";
  const item = { name: "a tested step that finds nothing", source };
  const plan = tracePlan(source);
  const [debug, release] = [await debugBuild(plan), await releaseBuild(plan)];
  for (const mode of ["run", "step", "event"] as const) {
    const { records } = lastObservation(item, mode, debug, release);
    const answer = records.find(({ target }) => target === "answer");
    assert.equal(answer?.preview, "true", mode);
    const read = new Set<string | null>();
    const pending = [...answer.dependencies];
    for (let cause = pending.pop(); cause !== undefined; cause = pending.pop()) {
      const record = records.find(({ id }) => id === cause.id)!;
      read.add(record.target);
      pending.push(...record.dependencies);
    }
    assert.ok(read.has("rows") && read.has("i"), `${mode}: ${JSON.stringify([...read])}`);
  }
});

test("the trace files are written in their layout, both or neither; a case named twice or missing, a trace of no case, and modes given twice or that chose otherwise are refused", (t) => {
  const folder = mkdtempSync(join(tmpdir(), "value-trace-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const paths = {
    plays: join(folder, "plays.json"),
    observations: join(folder, "observations.json"),
  };
  // An observation as `observed` gives one, its status and record as the writer lays them out.
  const status =
    '{"epoch":1,"origin":"start","recording":true,"failure":null,"records":1,"firstRecord":2,"lastRecord":2,"nextRecord":3,"truncated":false,"draws":0,"rngAnchorState":610839777,"firstEventSequence":1,"stageImageSet":false}';
  const record =
    '{"id":2,"epoch":1,"kind":"output","target":null,"location":{"path":"main.tease","line":2,"column":1,"endLine":2,"endColumn":6},"sceneTimeMs":0,"preview":"\\"3\\"","previewTruncated":false,"dependencies":[{"id":1,"retained":false}],"omittedDependencies":0,"detail":{"kind":"output","eventSequence":1},"variable":null,"control":null}';
  const observation: TraceObservation = {
    // EVIDENCE: test data: the literal above.
    status: JSON.parse(status),
    // EVIDENCE: test data: the literal above.
    records: [JSON.parse(record)],
    outputs: [2],
    recent: [2],
    image: null,
    byEvent: [[1, 2]],
    storage: [],
    variables: [["x", 1]],
  };
  const run = { operation: { kind: "run" }, sequences: [1], waiting: true } as const;
  const trace: TraceExpectation = {
    play: { operations: [run], checks: { run: [["operation 1", "0123456789abcdef"]] } },
    observation: { mode: "run", label: "operation 1", observation },
  };
  const traces = new Map([["case", trace]]);
  const body = (path: string) => readFileSync(path, "utf8").replace(/^"recorded": .*\n/mu, "");
  writeTraceFiles("c0", ["case"], traces, paths);
  assert.equal(
    body(paths.plays),
    '{\n"plays": {\n"case": {"operations":[{"operation":{"kind":"run"},"sequences":[1],"waiting":true}],"checks":{"run":[["operation 1","0123456789abcdef"]]}}\n}\n}\n',
  );
  assert.equal(
    body(paths.observations),
    [
      "{",
      '"observations": {',
      '"case": {"mode": "run", "label": "operation 1", "observation": {',
      `  "status": ${status},`,
      '  "records": [',
      `    ${record}`,
      "  ],",
      '  "outputs": [2],',
      '  "recent": [2],',
      '  "image": null,',
      '  "byEvent": [[1,2]],',
      '  "storage": [],',
      '  "variables": [["x",1]]',
      "}}",
      "}",
      "}",
      "",
    ].join("\n"),
  );
  // A second file that cannot be replaced, once both are written beside their places, leaves the first as it was.
  const written = readFileSync(paths.plays, "utf8");
  const occupied = join(folder, "occupied");
  mkdirSync(join(occupied, "inside"), { recursive: true });
  assert.throws(
    () => writeTraceFiles("c1", ["case"], traces, { plays: paths.plays, observations: occupied }),
    (error: NodeJS.ErrnoException) => error.syscall === "rename",
  );
  assert.equal(readFileSync(paths.plays, "utf8"), written);
  assert.ok(
    ![`${paths.plays}.recording`, `${occupied}.recording`].some((file) => existsSync(file)),
  );
  for (const [names, refusal] of [
    [["case", "case"], /a case named twice/u],
    [["case", "x"], /x not recorded/u],
    [[], /a trace of no case/u],
  ] as const)
    assert.throws(() => writeTraceFiles("c1", names, traces, paths), refusal);

  const recording = (operations: TraceRecording["operations"]): TraceRecording => ({
    operations,
    checks: [],
    holds: {},
    last: { label: "operation 1", observation },
  });
  for (const [modes, operations, refusal] of [
    [["run", "run"], [], /a mode given twice/u],
    [["run", "step"], [run], /step's host operations/u],
  ] as const)
    assert.throws(
      () =>
        frozenTrace({ name: "n", source: "", modes }, [recording([]), recording([...operations])]),
      refusal,
    );
});

/** `observation` with its first output's sole source changed to another, earlier record. */
function anotherSource(observation: TraceObservation): TraceObservation {
  const output = observation.records.find(
    (record) => record.kind === "output" && record.dependencies.length === 1,
  );
  assert.ok(output !== undefined, "an output names one source");
  const source = output.dependencies[0]!;
  const other = observation.records.find(
    (record) => record.id < output.id && record.id !== source.id,
  );
  assert.ok(other !== undefined, "another record comes before the output");
  const records = observation.records.map((record) =>
    record === output ? { ...record, dependencies: [{ ...source, id: other.id }] } : record,
  );
  return { ...observation, records };
}

test("a record naming another source is refused: by the readable observation, and where only a digest witnesses", async () => {
  // One operation, played in `run` (its readable observation) and in Step (its digest only).
  const item = TRACE_CASES.find((each) => each.slug === "compound-index-store")!;
  const plan = tracePlan(item.source);
  const [debug, release] = [await debugBuild(plan), await releaseBuild(plan)];
  const expected = expectationOf(item);
  const { observation } = expected;
  const readable = traceParity(item, observation.mode, debug, release, {
    ...expected,
    observation: { ...observation, observation: anotherSource(observation.observation) },
  });
  assert.ok(
    "path" in readable && /\/records\/\d+\/dependencies/u.test(readable.path),
    JSON.stringify(readable).slice(0, 300),
  );
  const digested = traceParity(item, "step", debug, release, expected, anotherSource);
  assert.ok(
    "path" in digested && digested.path.includes("the digest"),
    JSON.stringify(digested).slice(0, 300),
  );
});

/** Each operation that takes a trace, called with one: its own arguments, then the options. */
const TRACED_OPERATIONS = [
  ["run", (session, options) => session.run(options)],
  ["step", (session, options) => session.step(options)],
  ["stepToEvent", (session, options) => session.stepToEvent(options)],
  ["runOn", (session, options) => session.runOn(options)],
  ["resumeRandomDraw", (session, options) => session.resumeRandomDraw({}, options)],
  ["observeTime", (session, options) => session.observeTime(0, [], options)],
  ["reportMediaLoad", (session, options) => session.reportMediaLoad(1, {}, options)],
] as const satisfies readonly (readonly [
  string,
  (session: GeneratedRuntimeSession, options: { readonly debugTrace: RuntimeDebugContext }) => void,
])[];

test("only a debug build whose table says trace: true takes a trace, refused by name before anything runs", async () => {
  const plan = tracePlan("let x = 1\nsay x, instant\nexit");
  const release = createFreshGeneratedSession(await releaseBuild(plan), FRESH);
  // A debug table without `trace: true`, as a generator before the trace writes it: its module plays, untraced.
  const { table, module } = generateJavaScript(plan, { form: "debug" });
  const debug = Object.fromEntries(Object.entries(table.debug!).filter(([key]) => key !== "trace"));
  const untraced = createFreshGeneratedSession(
    await moduleBuild(plan, { ...table, debug }, module),
    FRESH,
  );
  for (const [session, refusal] of [
    [release, /A session of a release build takes no debugTrace\./u],
    [untraced, /A session of a debug build whose table has no trace: true takes no debugTrace\./u],
  ] as const) {
    const before = session.inspectState();
    const trace = new RuntimeDebugContext();
    for (const [name, operation] of TRACED_OPERATIONS)
      assert.throws(() => operation(session, { debugTrace: trace }), refusal, name);
    assert.deepEqual(session.inspectState(), before);
    assert.equal(trace.status().firstRecord, null);
    assert.deepEqual(
      session.run().events.map((event) => event.kind),
      ["say", "exit"],
    );
  }
});

// A handoff the module makes wrongly fails the trace, never the play: the traced play's events and save are the
// untraced one's, and the trace reports the failure.
const FIRST_PARK = "if (t !== null) t.parkArgument(3, 0, 1);";
for (const [handoff, slug, change] of [
  [
    "a missing argument park",
    "named-arguments",
    (module: string) => module.replace(FIRST_PARK, ""),
  ],
  [
    "a doubled argument park",
    "named-arguments",
    (module: string) => module.replace(FIRST_PARK, `${FIRST_PARK}\n${FIRST_PARK}`),
  ],
  [
    "arguments parked out of order",
    "named-arguments",
    (module: string) =>
      module
        .replace(FIRST_PARK, "if (t !== null) t.parkArgument(3, 1, 1);")
        .replace("t.parkArgument(3, 1, 0);", "t.parkArgument(3, 0, 0);"),
  ],
  [
    "an argument opened at a place not its call's",
    "named-arguments",
    (module: string) => module.replace("t.openArgument(3);", "t.openArgument(2);"),
  ],
  [
    "an argument parked at a place not its call's",
    "named-arguments",
    (module: string) => module.replace(FIRST_PARK, "if (t !== null) t.parkArgument(2, 0, 1);"),
  ],
  [
    "an expression frame closed at depth 0",
    "named-arguments",
    (module: string) => module.replace("t.close(1);", "t.close(0);"),
  ],
  [
    "a placeholder settled at a place its frame did not open at",
    "placeholder-draw",
    (module: string) => module.replace("t.open(2, 6);", "t.open(2, 7);"),
  ],
] as const)
  test(`${handoff} fails the trace and leaves the play as it is`, async () => {
    const item = TRACE_CASES.find((each) => each.slug === slug)!;
    const plan = tracePlan(item.source);
    const written = await debugBuild(plan);
    const changed = await debugBuild(plan, (module) => {
      const result = change(module);
      assert.notEqual(result, module, "the planted handoff is in the module");
      return result;
    });
    const plain = createFreshGeneratedSession(written, FRESH);
    const traced = createFreshGeneratedSession(changed, FRESH);
    const trace = new RuntimeDebugContext();
    assert.deepEqual(traced.run({ debugTrace: trace }), plain.run());
    assert.equal(traced.exportSave(), plain.exportSave());
    assert.notEqual(trace.status().failure, null);
  });

test("a release session forked into the debug form reads one round's two kinds of local under one scope", async () => {
  const item = TRACE_CASES.find((each) => each.slug === "mixed-round-scope")!;
  const plan = tracePlan(item.source);
  const released = createFreshGeneratedSession(await releaseBuild(plan), FRESH);
  released.run();
  released.observeTime(1000);
  released.run();
  const forked = released.forkInto(await debugBuild(plan));
  const trace = new RuntimeDebugContext();
  forked.observeTime(2000, [], { debugTrace: trace });
  forked.run({ debugTrace: trace });
  const { firstRecord, lastRecord } = trace.status();
  const scopes = new Map<string, number>();
  for (let id = firstRecord!; id <= lastRecord!; id += 1) {
    const variable = trace.record(id)?.variable;
    if (variable !== null && variable !== undefined && typeof variable.scope === "number")
      scopes.set(variable.name, variable.scope);
  }
  assert.ok(scopes.has("personal") && scopes.has("shared"));
  assert.equal(scopes.get("personal"), scopes.get("shared"));
});

test("a released declaration of a scope no slot holds any longer names no record", async () => {
  const item = TRACE_CASES.find((each) => each.slug === "loop-scope-released")!;
  const session = createFreshGeneratedSession(await debugBuild(tracePlan(item.source)), FRESH);
  const trace = new RuntimeDebugContext();
  session.run({ debugTrace: trace });
  const { firstRecord, lastRecord } = trace.status();
  let declaration = null;
  for (let id = firstRecord!; id <= lastRecord!; id += 1) {
    const record = trace.record(id)!;
    if (record.kind === "declaration" && record.variable?.name === "n") declaration = record;
  }
  assert.ok(declaration !== null && declaration.variable !== null);
  trace.release(declaration.id);
  assert.equal(trace.variableRecord(declaration.variable.scope, "n"), null);
});

/**
 * Generated Debug's changes in a whole play of `debug`, its waits observed at their deadlines: the change of `target`
 * at `line`, its dependencies by name (`kind target @line`, or `kind preview` without a target) and how many the cap
 * left out.
 */
function changesOf(debug: Awaited<ReturnType<typeof debugBuild>>, trace: RuntimeDebugContext) {
  const session = createFreshGeneratedSession(debug, FRESH);
  for (let turn = 0; turn < 20; turn += 1) {
    session.run({ debugTrace: trace });
    const action = session.view().foregroundAction;
    if (action?.kind !== "delay") break;
    session.observeTime(action.deadlineMs, [], { debugTrace: trace });
  }
  assert.equal(trace.status().failure, null);
  const records: RuntimeDebugRecord[] = [];
  const { firstRecord, lastRecord } = trace.status();
  for (let id = firstRecord!; id <= lastRecord!; id += 1) records.push(trace.record(id)!);
  const name = (id: number) => {
    const record = trace.record(id)!;
    return record.target === null || record.kind === "temporary"
      ? `${record.kind} ${record.preview}`
      : `${record.kind} ${record.target} @${record.location?.line}`;
  };
  return (kind: string, target: string, line: number) => {
    const change = records.find(
      (record) =>
        record.kind === kind && record.target === target && record.location?.line === line,
    );
    assert.ok(change !== undefined, `no ${kind} of ${target} at line ${line}`);
    return {
      names: change.dependencies.map(({ id }) => name(id)),
      omitted: change.omittedDependencies,
    };
  };
}

test("a method's receiver is read before the properties on its way", async () => {
  // The next test holds this for more changes, but is held itself (#2819).
  const source = [
    "speaker vera {",
    '    toys: ["rope"]',
    "}",
    "function silk: string {",
    "    wait 1 ms",
    '    return "silk"',
    "}",
    'vera.toys = ["cord"]',
    "let cast = [vera]",
    "cast[0].toys.add(silk())",
    "exit",
  ].join("\n");
  const all = changesOf(await debugBuild(tracePlan(source)), new RuntimeDebugContext());
  assert.deepEqual(all("mutation", "vera.toys", 10).names, [
    "declaration cast @9",
    "assignment vera.toys @8",
    'return "silk"',
  ]);
});

test("a change inside a speaker's property through an element names the versions it read, in the order it read them (#4738)", async () => {
  // V30 §5: the path is resolved once, the speaker it reached is held, and the place is used after the arguments or
  // the right side ran; a compound store reads its left value first. Asserted on generated Debug itself, so no
  // window comparison decides it.
  const item = TRACE_CASES.find((each) => each.slug === "speaker-property-reads-across-calls")!;
  const debug = await debugBuild(tracePlan(item.source));
  const all = changesOf(debug, new RuntimeDebugContext());
  const changed = (kind: string, target: string, line: number) => all(kind, target, line).names;
  assert.deepEqual(changed("mutation", "vera.toys", 31), [
    "declaration cast @29",
    "assignment vera.toys @14",
    'return "silk"',
  ]);
  assert.deepEqual(changed("mutation", "bea.toys", 32), [
    "declaration staff @30",
    "assignment host.cast @25",
    "return 0",
    "declaration bea @7",
  ]);
  assert.deepEqual(changed("assignment", "vera.toys", 33), [
    'return "cord"',
    "assignment vera.toys @14",
    "declaration cast @29",
    "temporary 0",
  ]);
  assert.deepEqual(changed("assignment", "vera.info", 34), [
    "return 5",
    "assignment vera.info @19",
    "declaration cast @29",
  ]);
  // The left value 20 is the version stored before the call; the store goes through the version the call left.
  assert.deepEqual(changed("assignment", "vera.scores", 36).slice(0, 4), [
    "temporary 20",
    "return 5",
    "assignment vera.scores @20",
    "declaration cast @29",
  ]);
  // A store that replaces the property itself does not read the version it replaces.
  assert.ok(!changed("assignment", "vera.info", 38).includes("assignment vera.info @37"));
  // Kept to one dependency, a change keeps the container that selected the speaker.
  const first = changesOf(debug, new RuntimeDebugContext({ maxDependencies: 1 }));
  assert.deepEqual(first("mutation", "vera.toys", 31).names, ["declaration cast @29"]);
  assert.deepEqual(first("mutation", "bea.toys", 32).names, ["declaration staff @30"]);
  // A join whose left value was kept across a pause names that kept value first (DEBUGGING.md, where the interpreter
  // names the property's version first): a traced append declines and the compound store parks its left value.
  const joined = changesOf(
    await debugBuild(
      tracePlan(
        [
          "speaker vera {",
          '    toys: ["rope"]',
          "}",
          "function zero: integer {",
          "    wait 1 ms",
          "    return 0",
          "}",
          "let cast = [vera]",
          "cast[0].toys += [toJson(zero()), cast[0].toys.first]",
          "exit",
        ].join("\n"),
      ),
    ),
    new RuntimeDebugContext(),
  );
  assert.deepEqual(joined("assignment", "vera.toys", 9).names, [
    'temporary ["rope"]',
    'temporary "0"',
    "declaration cast @8",
    "declaration vera @1",
  ]);
});

test("kept to one dependency, a change after a walk again keeps its first cause and counts each other once (#4738, #4836)", async () => {
  // The cap keeps the leading dependency and counts every other distinct cause once, as the interpreter did: a walk
  // again after an inline key records no read, for a variable root and for a speaker's property alike.
  const item = TRACE_CASES.find((each) => each.slug === "speaker-property-paths-one-dependency")!;
  const debug = await debugBuild(tracePlan(item.source));
  const whole = changesOf(debug, new RuntimeDebugContext());
  const capped = changesOf(debug, new RuntimeDebugContext({ maxDependencies: 1 }));
  for (const [target, line, first, omitted] of [
    ["ann.toys", 16, "declaration crew @15", 3],
    ["bea.toys", 18, "declaration staff @17", 4],
  ] as const) {
    const { names } = whole("mutation", target, line);
    assert.deepEqual([names[0], names.length - 1], [first, omitted]);
    assert.deepEqual(capped("mutation", target, line), { names: [first], omitted });
  }
});

// Properties of the trace store, whose only tests played the interpreter before (#5467).

const IMMEDIATE = { seed: 7, baseDelayMs: 0, delayPerWordMs: 0, delayPerCharacterMs: 0 };

/**
 * A fresh session of `source`'s debug build, its pacing immediate, with the host functions `builtins`, compiled with
 * the `warnings` it gives (`compileValidPlan`).
 */
async function debugSession(
  source: string,
  builtins: NonNullable<Parameters<typeof createFreshGeneratedSession>[2]> = {},
  randomControl?: PausableRandomControlOptions,
  warnings: readonly string[] = [],
): Promise<GeneratedRuntimeSession> {
  const names = Object.keys(builtins);
  const plan = compileValidPlan(source, names.length === 0 ? {} : { builtins: names }, warnings);
  return createFreshGeneratedSession(
    await debugBuild(plan),
    IMMEDIATE,
    names.length === 0 ? undefined : builtins,
    randomControl === undefined ? undefined : { randomControl },
  );
}

/** Plays `session` to its end, each wait observed at its deadline; the events it gave. */
function played(session: GeneratedRuntimeSession, trace: RuntimeDebugContext) {
  const events = [...session.run({ debugTrace: trace }).events];
  for (let turn = 0; turn < 50 && session.view().status !== "halted"; turn += 1) {
    const action = session.view().foregroundAction;
    assert.equal(action?.kind, "delay", `turn ${turn}: ${session.view().status}`);
    session.observeTime(action!.deadlineMs, [], { debugTrace: trace });
    events.push(...session.run({ debugTrace: trace }).events);
  }
  assert.equal(session.view().status, "halted");
  return events;
}

/** The retained records of `trace`, oldest first. */
function retained(trace: RuntimeDebugContext): RuntimeDebugRecord[] {
  const { firstRecord, lastRecord } = trace.status();
  const records: RuntimeDebugRecord[] = [];
  if (firstRecord === null || lastRecord === null) return records;
  for (let id = firstRecord; id <= lastRecord; id += 1) {
    const record = trace.record(id);
    if (record !== null) records.push(record);
  }
  return records;
}

/** The record of the say among `events` that shows `text`. */
function outputOf(
  trace: RuntimeDebugContext,
  events: ReturnType<GeneratedRuntimeSession["run"]>["events"],
  text: string,
) {
  const said = events.find((event) => event.kind === "say" && event.text === text);
  assert.ok(said !== undefined, `no say of ${text}`);
  const id = trace.outputRecord(said.sequence);
  assert.ok(id !== null, `no output record of ${text}`);
  return trace.record(id)!;
}

test("a say with a bubble presentation records its output without a trace failure", async () => {
  const session = await debugSession('say bubble(color: "teal") "Hi", instant\nexit');
  const trace = new RuntimeDebugContext();
  outputOf(trace, session.run({ debugTrace: trace }).events, "Hi");
  assert.equal(trace.status().failure, null);
});

test("stopAudio explains the state of each sound it stops, like stop() on its handle", async () => {
  const session = await debugSession(
    [
      'let one = playAudio async "one.mp3"',
      'let two = playAudio async "two.mp3"',
      "stopAudio",
      'say "${one.state} ${two.state}", instant',
      "exit",
    ].join("\n"),
    {},
    undefined,
    [],
  );
  const trace = new RuntimeDebugContext();
  const events = [...session.run({ debugTrace: trace }).events];
  for (const mediaId of [1, 2]) {
    session.reportMediaLoad(mediaId, { kind: "loaded", durationMs: 10_000 }, { debugTrace: trace });
    events.push(...session.run({ debugTrace: trace }).events);
  }
  assert.equal(session.view().status, "halted");
  const output = outputOf(trace, events, "stopped stopped");
  // Each sound's state reads the stop of its own handle, as `stop()` on that handle would record it.
  const stops = output.dependencies.map(({ id }) =>
    trace
      .record(id)!
      .dependencies.map((dependency) => trace.record(dependency.id)!)
      .find((record) => record.kind === "mutation" && record.target === "media.stop()"),
  );
  assert.deepEqual(
    stops.map((stop) => stop?.location?.line),
    [3, 3],
  );
  // `stopAudio` stops the sounds in the order they started: `one`'s stop is recorded first.
  assert.ok(stops[0]!.id < stops[1]!.id, `one's stop ${stops[0]!.id}, two's ${stops[1]!.id}`);
});

test("a long chain of unmatched cases keeps only the newest decisions it can name", async () => {
  const cases = 600;
  const session = await debugSession(
    [
      "switch 0 {",
      ...Array.from({ length: cases }, (_, index) => `    case ${index + 1} { }`),
      "    default {",
      "        wait 1 s",
      '        say "done", instant',
      "    }",
      "}",
      "exit",
    ].join("\n"),
  );
  const trace = new RuntimeDebugContext();
  const output = outputOf(trace, played(session, trace), "done");
  // The message, shown after a pause in the default, names the last case; the oldest cases were dropped while the
  // session waited and are neither kept nor recorded.
  const chain: RuntimeDebugRecord[] = [];
  for (let decision = output.control; decision !== null;) {
    const found = trace.record(decision.id);
    assert.ok(found !== null, `decision ${decision.id} is not retained`);
    chain.push(found);
    decision = found.control;
  }
  // The newest decisions, each case's in turn back from the last.
  assert.deepEqual(
    chain.map((decision) => decision.location?.line),
    chain.map((_, index) => cases + 1 - index),
  );
  assert.ok(chain.every((decision) => decision.preview === "false"));
  assert.ok(chain.length > 1 && chain.length <= 256, `${chain.length} decisions recorded`);
  assert.equal(retained(trace).filter((record) => record.kind === "decision").length, chain.length);
});

test("release works once an operation that threw has unwound, and does nothing in its host callbacks", async () => {
  /** Releases from inside a host callback, which must change nothing. */
  const refused = (trace: RuntimeDebugContext) => {
    const before = trace.status();
    assert.ok(before.records > 0);
    trace.release(Infinity);
    assert.deepEqual(trace.status(), before);
  };
  const releasable = (trace: RuntimeDebugContext) => {
    assert.ok(trace.status().records > 0);
    trace.release(Infinity);
    assert.equal(trace.status().records, 0);
  };
  const failure = new Error("host callback failed");
  const fail = (): never => {
    throw failure;
  };
  const rolled = "let original = 1\nlet rolled = randomInteger(1..=6)\nexit";

  // A random decision callback, which runs inside a command.
  let decisions = 0;
  const deciding = new RuntimeDebugContext();
  const decided = await debugSession(
    rolled,
    {},
    {
      decide: () => {
        decisions += 1;
        refused(deciding);
        return { kind: "natural" };
      },
    },
  );
  decided.run({ debugTrace: deciding });
  assert.equal(decisions, 1);
  releasable(deciding);
  const throwing = await debugSession(rolled, {}, { decide: fail });
  const thrown = new RuntimeDebugContext();
  assert.throws(() => throwing.run({ debugTrace: thrown }));
  releasable(thrown);

  // A captured photo's admission, which runs inside a host operation.
  for (const holds of [refused, fail]) {
    const session = await debugSession("let original = 1\nlet photo = takePhoto()\nexit");
    const trace = new RuntimeDebugContext();
    session.run({ debugTrace: trace });
    const action = session.view().foregroundAction!;
    assert.equal(action.kind, "capture");
    const complete = () =>
      session.completeAction(
        {
          actionId: action.actionId,
          actionKind: "capture",
          payload: { kind: "captured", media: { kind: "image", reference: "captured-media:test" } },
        },
        {
          debugTrace: trace,
          capturedMedia: {
            holds: () => {
              holds(trace);
              return true;
            },
          },
        },
      );
    if (holds === fail) assert.throws(complete, failure);
    else assert.equal(complete().outcome.kind, "completed");
    releasable(trace);
  }
});

test("oversized values, wide staged messages, and rollbacks stay within the bounds", async () => {
  const budget = 64 * 1024;
  const placeholders = 1200;
  const longKey = await debugSession(
    [
      'let key = "xxxxxxxx"',
      "for i in 1..=18 {",
      "    key += key",
      "}",
      "save 1 as key",
      "exit",
    ].join("\n"),
  );
  const oversized = new RuntimeDebugContext({ maxAccountedBytes: budget });
  played(longKey, oversized);
  assert.ok(oversized.status().accountedBytes <= budget);

  // A host function inside the staged message reports the trace's size while the say is still staged.
  const staged = new RuntimeDebugContext({ maxAccountedBytes: budget });
  const sizes: number[] = [];
  // Each `${probe()}` shows outside data, so each gets the warning of V30 §13.
  const wide = await debugSession(
    [
      `let s = "${"x".repeat(1024)}"`,
      `say "${"${s}${probe()}".repeat(placeholders)}", instant`,
      "exit",
    ].join("\n"),
    {
      probe: () => {
        sizes.push(staged.status().accountedBytes);
        return "";
      },
    },
    undefined,
    Array.from({ length: placeholders }, () => "TSV042"),
  );
  played(wide, staged);
  assert.equal(sizes.length, placeholders);
  assert.ok(Math.max(...sizes) <= budget, "staged records count toward the bounds");

  // A wide say that fails after its placeholders rolls back what the bounds kept of it; its pacing comes from the host,
  // so that the compiler cannot know it.
  const failing = await debugSession(
    [
      `let s = "${"x".repeat(1024)}"`,
      "let pace: duration = dynamic(-1 s)",
      `say "${"${s}".repeat(placeholders)}", pace`,
      "exit",
    ].join("\n"),
    { dynamic: (call) => call.positional[0]! },
    undefined,
    ["TSV041"],
  );
  const rolledBack = new RuntimeDebugContext({ maxAccountedBytes: budget });
  failing.run({ debugTrace: rolledBack });
  assert.equal(failing.view().status, "failed");
  assert.ok(rolledBack.status().accountedBytes <= budget);
  assert.deepEqual(
    retained(rolledBack).filter((record) => record.kind === "interpolation"),
    [],
  );

  // A staged message reading many distinct variables keeps its rollback bookkeeping within the bounds too.
  const names = Array.from({ length: 300 }, (_, index) => `v${index}`);
  const many = new RuntimeDebugContext({ maxAccountedBytes: 4096 });
  const manySizes: number[] = [];
  const manyReads = await debugSession(
    [
      ...names.map((name, index) => `let ${name} = ${index}`),
      `say "${names.map((name) => `\${${name}}`).join(" ")}\${probe()}", instant`,
      "exit",
    ].join("\n"),
    {
      probe: () => {
        manySizes.push(many.status().accountedBytes);
        return "";
      },
    },
    undefined,
    ["TSV042"],
  );
  played(manyReads, many);
  assert.equal(manySizes.length, 1);
  assert.ok(manySizes[0]! <= 4096, "staged bookkeeping counts toward the bounds");

  // An output larger than the budget is dropped at once, and no index entry outlives it.
  const loud = await debugSession(`say "${"x".repeat(1024)}", instant\nexit`);
  const small = new RuntimeDebugContext({ maxAccountedBytes: 1024 });
  const loudEvents = played(loud, small);
  assert.ok(loudEvents.some((event) => event.kind === "say"));
  for (const event of loudEvents)
    if (event.kind === "say") assert.equal(small.outputRecord(event.sequence), null);

  const tiny = new RuntimeDebugContext({ maxAccountedBytes: 180 });
  played(await debugSession("let r = random()\nexit"), tiny);
  assert.ok(tiny.status().accountedBytes <= 180);
});

test("uncapped causes merge, and releases drop ended aliases, in work proportional to them", async () => {
  /**
   * The work of the scans and sets a merge uses while `run` runs: one for each call of `Set`'s `has` and `add`, and
   * one for each entry `Array`'s `includes` looks at.
   */
  const mergeLookups = (run: () => void): number => {
    const { has, add } = Set.prototype;
    const { includes, indexOf } = Array.prototype;
    let lookups = 0;
    Set.prototype.has = function (this: Set<unknown>, value: unknown): boolean {
      lookups += 1;
      return has.call(this, value);
    };
    Set.prototype.add = function (this: Set<unknown>, value: unknown): Set<unknown> {
      lookups += 1;
      return add.call(this, value);
    };
    Array.prototype.includes = function (this: unknown[], value: unknown, from?: number): boolean {
      const at = indexOf.call(this, value, from);
      lookups += at === -1 ? this.length : at + 1;
      return includes.call(this, value, from);
    };
    try {
      run();
    } finally {
      Set.prototype.has = has;
      Set.prototype.add = add;
      Array.prototype.includes = includes;
    }
    return lookups;
  };
  /** The index lookups `release` makes: calls of `Map`'s `get`. */
  const releaseLookups = (trace: RuntimeDebugContext): number => {
    const get = Map.prototype.get;
    let lookups = 0;
    Map.prototype.get = function (
      this: Map<unknown, unknown>,
      key: unknown,
    ): ReturnType<typeof get> {
      lookups += 1;
      return get.call(this, key);
    };
    try {
      trace.release(Infinity);
    } finally {
      Map.prototype.get = get;
    }
    return lookups;
  };

  // Sums of operands drawn from fewer variables, so a variable comes again on either side of a merge.
  const shapes: Record<string, (operands: readonly string[]) => string> = {
    left: (operands) => operands.join(" + "),
    right: (operands) => operands.reduceRight((inner, operand) => `${operand} + (${inner})`),
    // Groups of one, two, and three operands, nested on alternating sides.
    mixed: (operands) => {
      const groups: string[] = [];
      for (let start = 0, size = 1; start < operands.length; start += size, size = (size % 3) + 1)
        groups.push(`(${operands.slice(start, start + size).join(" + ")})`);
      return groups.reduceRight((inner, group, index) =>
        index % 2 === 0 ? `${group} + (${inner})` : `(${inner}) + ${group}`,
      );
    },
  };
  const merged = async (shape: string, count: number) => {
    const pool = (count * 3) / 4;
    const operands = Array.from({ length: count }, (_, index) => `v${(index * 7) % pool}`);
    const expression = shapes[shape]!(operands);
    const session = await debugSession(
      [
        ...Array.from({ length: pool }, (_, index) => `let v${index} = ${index}`),
        `let total = ${expression}`,
        "exit",
      ].join("\n"),
    );
    const trace = new RuntimeDebugContext({ maxDependencies: Infinity });
    const lookups = mergeLookups(() => session.run({ debugTrace: trace }));
    // Each top-level variable's one record, its declaration.
    const declared = new Map(
      retained(trace)
        .filter((record) => record.kind === "declaration" && record.variable !== null)
        .map((record) => [record.variable!.name, record.id]),
    );
    const sum = trace.record(declared.get("total")!)!;
    assert.equal(sum.omittedDependencies, 0);
    // Evaluation reads the operands from left to right: each variable counts where it is first read.
    const variables = [...new Set(expression.match(/v\d+/gu) ?? [])];
    assert.deepEqual(
      sum.dependencies.map((dependency) => dependency.id),
      variables.map((name) => declared.get(name)),
    );
    return lookups;
  };
  for (const shape of Object.keys(shapes)) {
    const small = await merged(shape, 128);
    const large = await merged(shape, 512);
    // Four times the operands: linear work grows about fourfold, a merge copying the longer side sixteenfold.
    assert.ok(large < 6 * small, `${shape}: ${small} lookups for 128 operands, ${large} for 512`);
  }

  // Each round of the block keeps `value` across a call in a temporary of that round's call, an alias of the same
  // record, and the last release drops all of them: the trace names no ended round's `copy` after it.
  const ended = async (rounds: number) => {
    const session = await debugSession(
      [
        "function zero {",
        "    return 0",
        "}",
        "function arm {",
        "    let value = 1",
        "    return timer(duration: 1 ms, async: true, repeat: true) {",
        "        let copy = value + zero()",
        "        say copy, instant",
        "    }",
        "}",
        "let clock = arm()",
        `wait ${rounds} ms`,
        "clock.stop()",
        "exit",
      ].join("\n"),
    );
    const trace = new RuntimeDebugContext({ maxRecords: 100_000 });
    played(session, trace);
    assert.ok(trace.status().records > rounds);
    const copies = retained(trace)
      .filter((record) => record.variable?.name === "copy")
      .map((record) => record.variable!.scope);
    assert.equal(copies.length, rounds);
    const lookups = releaseLookups(trace);
    assert.deepEqual(
      copies.filter((scope) => trace.variableRecord(scope, "copy") !== null),
      [],
    );
    return lookups;
  };
  const small = await ended(64);
  const large = await ended(256);
  // Four times the rounds: linear work grows about fourfold, looking at the same aliases again sixteenfold.
  assert.ok(large < 6 * small, `${small} index lookups for 64 rounds, ${large} for 256`);

  // Each round lists the root call's temporary as an alias of `none` again, and calls that also keep `none` across a
  // call end: many releases, one at each statement stop, each look at the record while that one alias still names it.
  const listedAgain = async (rounds: number) => {
    const session = await debugSession(
      [
        "let none: number? = null",
        "function zero {",
        "    return 0",
        "}",
        "function peek {",
        "    let copy = [none, zero()]",
        "    return 0",
        "}",
        "function touch {",
        "    let copy = [none, zero()]",
        "    peek()",
        "    peek()",
        "    return 0",
        "}",
        `repeat ${rounds} {`,
        "    let out = none otherwise touch()",
        "}",
        "exit",
      ].join("\n"),
    );
    const trace = new RuntimeDebugContext({ maxRecords: 100_000 });
    let lookups = 0;
    session.step({ debugTrace: trace });
    session.run({ debugTrace: trace });
    for (let stops = 0; session.statementStop() !== null; stops += 1) {
      assert.ok(stops < 10_000);
      lookups += releaseLookups(trace);
      session.step({ debugTrace: trace });
    }
    assert.equal(session.view().status, "halted");
    return lookups + releaseLookups(trace);
  };
  const fewer = await listedAgain(64);
  const more = await listedAgain(256);
  assert.ok(
    more < 6 * fewer,
    `listed again: ${fewer} index lookups for 64 rounds, ${more} for 256`,
  );
});
