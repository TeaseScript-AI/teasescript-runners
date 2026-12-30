import assert from "node:assert/strict";
import test from "node:test";
import {
  attempt,
  attempting,
  declareTitle,
  type ExpectedData,
  type ExpectedOperation,
  type ExpectedRow,
  expectedText,
  fixturesData,
  frozenStart,
  keepHeldRows,
  newRecording,
  type PlayInput,
  playRows,
  recordedData,
  type RecordedPlay,
  type Recording,
  rowOf,
  unwritten,
} from "../../helpers/expected-play/expected-play.js";
import { generateJavaScript } from "../../../src/compiler/javascript/generate.js";
import type { SkippedRun } from "../../helpers/core-refusals.js";
import { compileValidPlan } from "../../helpers/compile-valid-plan.js";
import { loadPlay, playTrace } from "../../helpers/expected-play/trace.js";
import { tableSpan } from "../../../src/plan/table-spans.js";
import { planAnalyses } from "../../../src/plan/plan-analyses.js";
import { eventsOf, first, moduleText, program, say } from "./hand-written.js";

// The expected plays' own controls (`tests/helpers/expected-play/expected-play.ts`), over rows given in memory: a play
// passes its own row, and fails a missing row, an extra event, a change its row does not name, fields in another
// order, and a row it does not play; a record run's layout and shared fixtures file; the load's refusals (`loadPlay`);
// and layer one's step made from the play so far.

/** A play of two says and an exit, and its row and base state as an expected file holds them. */
async function played() {
  const source = 'say "a", instant\nsay "b", instant\nexit';
  const { plan, table } = program(source);
  const a = say(plan, table, 0, '"a"', 0);
  const b = say(plan, table, 1, '"b"', 1);
  const body = [a.code, b.code, `return rt.exit(null, ${table.place(first(plan, "exit").index)});`];
  const input: PlayInput = {
    plan,
    source,
    program: {
      module: moduleText(body.join(" "), [a.constant, b.constant]),
      table: table.table(planAnalyses(plan)),
    },
    fresh: { seed: 7 },
  };
  const build = await loadPlay(plan, input.program);
  const trace = playTrace({ build, fresh: input.fresh, operations: [{ kind: "run" }] });
  return {
    input,
    row: rowOf(trace, source, input.fresh, trace.start, "halted"),
    start: trace.start,
    trace,
    build,
  };
}

/** `row` with its first operation, its only one, replaced by `change` of it. */
function changed(
  row: ExpectedRow,
  change: (operation: ExpectedOperation) => ExpectedOperation,
): ExpectedRow {
  const [operation] = row.operations;
  assert.ok(operation !== undefined && row.operations.length === 1);
  return { ...row, operations: [change(operation)] };
}

test("a play passes its own row and gives its trace", async () => {
  const { input, row, start } = await played();
  const [trace] = await playRows([input], [row], start);
  assert.ok(trace !== undefined);
  assert.equal(trace.ending, "halted");
  assert.deepEqual(
    eventsOf(trace).map((event) => event.kind),
    ["say", "say", "exit"],
  );
});

test("a play with no row fails, naming the row and how a new one is made", async () => {
  const { input, start } = await played();
  await assert.rejects(
    playRows([input], [], start),
    /No expected row 0 .*a new row is recorded as the file's header says/u,
  );
});

test("an expected file is written a row's event and changed field a line and reads back as itself; the fixtures' file takes exactly one play per entry, on the first title's base state", async () => {
  const data: ExpectedData = {
    recorded: { how: "h", commit: "c0", start: { status: "ready" } },
    tests: {
      t: [
        {
          source: "s",
          fresh: { seed: 7 },
          ending: "halted",
          operations: [
            {
              operation: { kind: "run" },
              outcome: null,
              interrupt: null,
              calls: [],
              events: [{ kind: "say" }, { kind: "exit" }],
              changed: { status: "halted", n: -0 },
            },
          ],
          variables: [],
        },
        {
          source: "s",
          fresh: { seed: 7 },
          ending: "given",
          holds: "records-without-state",
          operations: [
            { operation: { kind: "run" }, outcome: null, interrupt: null, calls: [], events: [] },
          ],
        },
      ],
    },
  };
  const text = expectedText(data);
  const lines = text.split("\n");
  for (const line of ['{"kind":"say"},', '{"kind":"exit"}', '"status": "halted",', '"n": -0'])
    assert.ok(lines.includes(line), line);
  assert.deepEqual(JSON.parse(text), data);

  // Two plays of other seeds: the file's base state is the first title's, and the other's row, made against it, passes.
  const { input, trace, build } = await played();
  const seven: RecordedPlay = { trace, ended: "halted", source: input.source };
  const eight: RecordedPlay = {
    trace: playTrace({ build, fresh: { seed: 8 }, operations: [{ kind: "run" }] }),
    ended: "halted",
    source: input.source,
  };
  assert.notDeepEqual(seven.trace.start, eight.trace.start);
  const plays = new Map([
    ["b", seven],
    ["a", eight],
  ]);
  const provenance = { how: "h", commit: "c0" };
  const fixtures = fixturesData(provenance, ["b", "a"], plays);
  assert.deepEqual(Object.keys(fixtures.tests), ["a", "b"]);
  assert.deepEqual(fixtures.recorded.start, eight.trace.start);
  const [row] = fixtures.tests["b"]!;
  assert.ok(row !== undefined && !("holds" in row));
  await playRows([input], [row], fixtures.recorded.start);
  assert.throws(() => fixturesData(provenance, ["a"], plays), /1 of no entry, as 'b'/u);
  assert.throws(() => fixturesData(provenance, ["a", "b", "c"], plays), /1 not recorded, as 'c'/u);
  assert.throws(() => fixturesData(provenance, ["a", "b", "a"], plays), /an entry given twice/u);
});

test("a record run keeps its files for a title declared twice, a play that failed also where it was caught whatever it threw, a test that did not end, or no play", async () => {
  const recording = newRecording();
  declareTitle(recording, "t");
  const state: { failure: string | null } = { failure: null };
  assert.throws(() => attempt(state, () => declareTitle(recording, "t")), /'t' is declared twice/u);
  assert.match(state.failure ?? "", /^failed: 't' is declared twice/u);
  assert.equal(unwritten(recording, state.failure), state.failure);
  assert.equal(unwritten(recording, null), "1 not recorded, as 't'");
  recording.finished.add("t");
  assert.equal(unwritten(recording, null), "no play recorded");
  recording.start = {};
  assert.equal(unwritten(recording, null), null);
  // A rejection of no Error is noted, and is the one the caller sees.
  const odd: unknown = Object.create(null);
  const rejected: { failure: string | null } = { failure: null };
  await assert.rejects(
    attempting(rejected, () => Promise.reject(odd)),
    (thrown) => thrown === odd,
  );
  assert.equal(rejected.failure, "failed");
});

test("a record run takes a held title's rows up to the refusal that stops its test and says what it keeps; it keeps them all of a test that waits on another answer, passes or plays other sources, leaves out one the file has no rows of, and keeps the file, naming the held titles, where one may be renamed, the start differs or there is no file (#5978, Q-788)", () => {
  const row = (source: string, ending = "halted"): ExpectedRow => ({
    source,
    fresh: { seed: 7 },
    ending,
    operations: [
      {
        operation: { kind: "run" },
        outcome: null,
        interrupt: null,
        events: [{ kind: "say" }],
        changed: { status: "halted", n: -0 },
      },
    ],
    variables: [],
  });
  const frozen: ExpectedData = {
    recorded: { how: "h", commit: "c0", start: { status: "ready" } },
    tests: { a: [row("a0")], held: [row("h0"), row("h1")], b: [row("b0")] },
  };
  const entry = { file: "f", test: "held", issue: 5692 };
  const refused: SkippedRun = { entry, stop: "refused here\nand more" };
  const said: string[] = [];
  /** A run of the three titles from `start`, the held one's test ended early with the row `played`, played last. */
  const run = (start: { status: string }, played = row("h0", "failed")) => {
    const recording = newRecording();
    for (const title of ["a", "held", "b"]) declareTitle(recording, title);
    recording.start = start;
    for (const [title, rows] of [
      ["a", row("a1")],
      ["b", row("b1")],
      ["held", played],
    ] as const)
      recording.tests.set(title, [rows]);
    recording.finished.add("a").add("b");
    return recording;
  };
  const keep = (recording: Recording, skipped = refused, data: ExpectedData | null = frozen) =>
    keepHeldRows(
      recording,
      (title) => (title === "held" ? skipped : undefined),
      () => data,
      (line) => said.push(line),
    );
  for (const [skipped, played, first, line] of [
    [
      refused,
      undefined,
      row("h0", "failed"),
      /: 1 of 2 rows recorded again, the last 1 kept .*\. Its test then stops, .*: refused here and more$/u,
    ],
    [
      refused,
      row("other"),
      row("h0"),
      /: its rows are kept as frozen, as it plays other sources or options/u,
    ],
    [
      refused,
      { ...row("h0"), fresh: { seed: 8 } },
      row("h0"),
      /it plays other sources or options/u,
    ],
    [
      { entry, stop: null },
      undefined,
      row("h0"),
      /kept as frozen, as its test runs to its end now/u,
    ],
    [
      { entry: { ...entry, kind: "differs" }, stop: "refused" },
      undefined,
      row("h0"),
      /kept as frozen, as its plays may be the wrong answer/u,
    ],
  ] as const) {
    const recording = run({ status: "ready" }, played);
    assert.equal(keep(recording, skipped), null);
    assert.equal(unwritten(recording, null), null);
    assert.equal(
      expectedText(recordedData(recording, { how: "h", commit: "c1" })),
      expectedText({
        recorded: { ...frozen.recorded, commit: "c1" },
        tests: { a: [row("a1")], held: [first, row("h1")], b: [row("b1")] },
      }),
    );
    assert.match(said.pop() ?? "", line);
  }
  assert.equal(
    keep(run({ status: "moved" })),
    "the recorded start differs from the frozen one, which the rows of held 'held' read against",
  );
  const bare = run({ status: "ready" });
  assert.equal(keep(bare, refused, { ...frozen, tests: { a: [row("a0")] } }), null);
  assert.deepEqual([unwritten(bare, null), bare.tests.has("held")], [null, false]);
  assert.match(
    said.pop() ?? "",
    /^held 'held' \(#5692\): no rows in the file; nothing to do if it plays none/u,
  );
  assert.match(
    keep(run({ status: "ready" }), refused, {
      ...frozen,
      tests: { a: [row("a0")], "its old name": [row("h0")] },
    }) ?? "",
    /^the file has no rows of held 'held', and rows of 'its old name', which no test declares/u,
  );
  assert.match(
    keep(run({ status: "ready" }), refused, null) ?? "",
    /^held, with no frozen rows: 'held'; .* write them into the file by hand/u,
  );
});

test("a play with an event its row lacks fails at its events", async () => {
  const { input, row, start } = await played();
  const fewer = changed(row, (operation) => ({ ...operation, events: operation.events.slice(1) }));
  await assert.rejects(playRows([input], [fewer], start), /operation 0: events/u);
});

test("a play that changes a field its row does not name fails at that field", async () => {
  const { input, row, start } = await played();
  const unnamed = changed(row, (operation) => {
    const { status: _status, ...rest } = operation.changed;
    return { ...operation, changed: rest };
  });
  await assert.rejects(playRows([input], [unnamed], start), /operation 0: state\.status/u);
});

test("a play whose state has its row's fields in another order fails at their order", async () => {
  const { input, row, start } = await played();
  assert.ok(typeof start === "object" && start !== null && !Array.isArray(start));
  const { speakers, ...rest } = start;
  assert.ok(speakers !== undefined && Object.keys(start).at(-1) !== "speakers");
  await assert.rejects(
    playRows([input], [row], { ...rest, speakers }),
    /operation 0: state \(its fields, in order\)/u,
  );
});

test("a row the test does not play fails it", async () => {
  const { input, row, start } = await played();
  await assert.rejects(playRows([input], [row, row], start), /played 1 of its 2 expected rows/u);
});

test("on the generator's output, a play passes its own row and fails one whose say has another text", async () => {
  const source = 'say "a", instant\nexit';
  const plan = compileValidPlan(source);
  const input: PlayInput = { plan, source, program: generateJavaScript(plan), fresh: { seed: 7 } };
  const build = await loadPlay(plan, input.program);
  const trace = playTrace({ build, fresh: input.fresh, operations: [{ kind: "run" }] });
  const row = rowOf(trace, source, input.fresh, trace.start, "halted");
  await playRows([input], [row], trace.start);
  const wrong = changed(row, (operation) => {
    const [said, ...rest] = operation.events;
    const text = JSON.stringify(said);
    assert.ok(text.includes('"text":"a"'));
    // EVIDENCE: test-only: the say event as JSON, its text changed.
    return {
      ...operation,
      events: [JSON.parse(text.replace('"text":"a"', '"text":"b"')), ...rest],
    };
  });
  await assert.rejects(playRows([input], [wrong], trace.start), /operation 0: events/u);
});

test("the load refuses a name the library lacks, reached or not, before the program function runs; rt used otherwise before the import; a text without the waiting form's catch; and a default export that is no program", async () => {
  const { input, row, start } = await played();
  assert.ok("module" in input.program);
  const { module, table } = input.program;
  const refused = (program: PlayInput["program"], message: RegExp) =>
    assert.rejects(playRows([{ ...input, program }], [row], start), message);
  const edited = (from: string, to: string) => {
    assert.equal(module.split(from).length, 2, from);
    return { module: module.replace(from, to), table };
  };
  await refused(
    edited(
      "export default function program(rt) {",
      "export default function program(rt) { throw new Error('ran'); if (false) rt.nope();",
    ),
    /main\.tease reads what the runtime library does not have: rt\.nope\./u,
  );
  await refused(
    edited(
      "export default function program(rt) {",
      "globalThis.loadPlayRan = true;\nexport default function program(rt) { const r = rt;",
    ),
    /main\.tease: Error: A generated module uses rt other than as rt\.<name>/u,
  );
  assert.equal(Object.hasOwn(globalThis, "loadPlayRan"), false, "the module was not imported");
  await refused(edited("      rt.fault(e, fr, v);\n", ""), /is not in the waiting form/u);
  await refused(
    edited("export default function program(rt) {", "export default 1;\nfunction program(rt) {"),
    /default export must be its program function/u,
  );
});

test("the load takes only a table of its own form and plan, captured as plain data before it reads a field or imports the module", async () => {
  const { plan, table } = program("exit");
  const module = moduleText(`return rt.exit(null, ${table.place(first(plan, "exit").index)});`, []);
  const own = table.table(planAnalyses(plan));
  // Each load imports a module that sets its own mark; a table refused first leaves that mark unset.
  let marks = 0;
  const load = (given: unknown) => {
    const mark = `loadPlayMark${(marks += 1)}`;
    return {
      mark,
      loaded: loadPlay(plan, { module: `globalThis.${mark} = true;\n${module}`, table: given }),
    };
  };
  const refused = async (given: unknown, message: RegExp) => {
    const { mark, loaded } = load(given);
    await assert.rejects(loaded, message);
    assert.equal(Object.hasOwn(globalThis, mark), false, String(message));
  };
  const other = program("let x = 1\nexit");
  await refused(other.table.table(planAnalyses(other.plan)), /belongs to another plan/u);
  await refused({ places: own.places }, /format is missing/u);
  await refused({ ...own, format: "wrong" }, /format must be/u);
  await refused({ ...own, version: 999 }, /is of version 999; this runtime reads version 3/u);
  const holed = [...own.places];
  delete holed[0];
  await refused({ ...own, places: holed }, /must be plain data: \w+ at table\.places/u);
  await refused(Object.assign(new Date(0), own), /must be plain data: \w+ at table/u);
  const span = tableSpan(plan.instructions[0]!.span);
  const inherited = Object.assign(Object.create({ kind: "place" }), { instruction: 0, span });
  await refused(
    { ...own, places: own.places.map((place, index) => (index === 0 ? inherited : place)) },
    /must be plain data: \w+ at table\.places\[0\]/u,
  );
  let reads = 0;
  const accessor = Object.defineProperty({ ...own }, "format", {
    enumerable: true,
    get: () => {
      reads += 1;
      return own.format;
    },
  });
  await refused(accessor, /must be plain data: \w+ at table/u);
  assert.equal(reads, 0, "the capture reads no accessor");
  const third = [{ instruction: 0, span, third: 7 }, ...own.places];
  await refused({ ...own, places: third }, /places\[0\]\.third has no meaning here/u);
  const { mark, loaded } = load(own);
  await loaded;
  assert.equal(Object.hasOwn(globalThis, mark), true);
});

test("a step made from the play so far answers the action the operation before it left pending", async () => {
  const plan = compileValidPlan('let name = askText "Name?"\nsay "Hello ${name}", instant\nexit');
  const build = await loadPlay(plan, generateJavaScript(plan));
  const trace = playTrace({
    build,
    fresh: { seed: 7 },
    operations: [
      { kind: "run" },
      (traces) => {
        // EVIDENCE: fixture: a projected state holds today's `foregroundAction`, here the pending ask.
        const state = traces.at(-1)!.state as {
          readonly foregroundAction: { readonly actionId: number };
        };
        return {
          kind: "completeAction",
          request: {
            actionId: state.foregroundAction.actionId,
            actionKind: "interaction",
            interactionKind: "text",
            payload: { kind: "submittedText", submittedText: "Ada" },
          },
        };
      },
      { kind: "run" },
    ],
  });
  assert.equal(trace.operations[1]!.operation.kind, "completeAction");
  assert.ok(eventsOf(trace).some((event) => event.kind === "say" && event.text === "Hello Ada"));
});

test("a record run takes the frozen file's start where its first title is listed, whose play gave it, and else the run's own (#5978)", () => {
  const frozen: ExpectedData = {
    recorded: { how: "h", commit: "c0", start: { status: "ready" } },
    tests: { first: [], second: [] },
  };
  assert.deepEqual(
    frozenStart(frozen, (title) => title === "first"),
    { status: "ready" },
  );
  assert.equal(
    frozenStart(frozen, (title) => title === "second"),
    null,
  );
  assert.equal(
    frozenStart(null, () => true),
    null,
  );
});
