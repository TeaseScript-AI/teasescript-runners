import assert from "node:assert/strict";
import test from "node:test";

import {
  GeneratedBuildRefused,
  loadBuild,
  type ProgramFunction,
} from "../../../src/runtime/chain/build.js";
import { createFreshGeneratedSession } from "../../../src/runtime/chain/session.js";
import type { GeneratedLibrary } from "../../../src/runtime/entries/library.js";
import { RuntimeSessionError } from "../../../src/runtime/errors.js";
import type { GeneratedTable } from "../../../src/plan/generated-table.js";
import type { MalformedTable } from "../../helpers/malformed-table.js";
import { projectEvents, projectRecord } from "../../helpers/generated-play/record.js";
import {
  generatedFixture,
  loadPlanned,
  waitingPlan,
  waitingSide,
} from "../../helpers/generated-waiting/waiting-side.js";
import { planAnalyses } from "../../../src/plan/plan-analyses.js";
import { compareStructures, renderPath } from "../../helpers/runtime-state-comparison.js";
import { frozenEntries, recordAgain } from "../../helpers/frozen-files.js";
import { program, say } from "../entries/hand-written.js";

// `rt.unadmitted` in a session of generated code as a test loads its build: a table that says `unadmitted: "stop"`,
// which the test asks for. The build load refuses such a table everywhere else.

const FRESH = { seed: 7 };

/** The reference fixtures that stop at a form, with the form and the entry that stops there. */
const STOPS = [
  ["reference-stop-call", "instruction:callFunction:reference", "call"],
  ["reference-stop-ask", "instruction:say:ask", "say"],
] as const;
/**
 * The projection of each record before the reference fixtures' stops, first frozen from generated code where the
 * comparison with the interpreter, retired since (#1695), matched them up to the form.
 */
const PREFIXES = frozenEntries<unknown>(
  "tests/runtime/chain/expected/unadmitted-prefixes.json",
  STOPS.map(([name]) => name),
  "node tools/test-runner/record-frozen.mjs dist/tests/runtime/chain/unadmitted.test.js, after a build",
);

/** That `actual` is `expected` with its fields in the same order, as the comparison counted it. */
function same(actual: unknown, expected: unknown, what: string, hint = ""): void {
  const compared = compareStructures(actual, expected);
  assert.ok(compared.equal, `${what} at ${renderPath(compared.mismatches[0]?.path ?? [])}${hint}`);
}
const SOURCE = 'say "a", instant\nsay "b", instant\nexit';
const FORM = "instruction:say:paced";

/**
 * `SOURCE`'s plan and table, and a module whose root region says "a" and then reaches `rt.unadmitted` inside the
 * region's catch, as the stage writes one; the module's `frames` are the frames its region ran. The table says
 * `unadmitted: "stop"`, as the stage's does under that option.
 */
async function stopping() {
  const { plan, table } = program(SOURCE);
  const instruction = plan.instructions.findLastIndex((item) => item.kind === "say");
  const a = say(plan, table, 0, '"a"', 0);
  const stop = { form: FORM, instruction };
  const text = [
    `const K = JSON.parse(${JSON.stringify(JSON.stringify([a.constant, stop]))});`,
    "export const frames = [];",
    "export default function program(rt) {",
    "  function file0(fr) {",
    "    frames.push(fr);",
    "    try {",
    `      ${a.code}`,
    `      rt.unadmitted(K[1], ${table.place(instruction)});`,
    '      throw new Error("ran past rt.unadmitted");',
    "    } catch (e) {",
    "      rt.fault(e, fr, []);",
    "      throw e;",
    "    }",
    "  }",
    "  return { files: [file0], functions: {} };",
    "}",
  ].join("\n");
  const module: unknown = await import(
    `data:text/javascript;base64,${Buffer.from(text).toString("base64")}`
  );
  assert.ok(
    typeof module === "object" &&
      module !== null &&
      "default" in module &&
      typeof module.default === "function" &&
      "frames" in module &&
      Array.isArray(module.frames),
  );
  // EVIDENCE: the module's default export is its `program(rt)`, checked a function above.
  const stopped = module.default as ProgramFunction<GeneratedLibrary>;
  return {
    plan,
    table: { ...table.table(planAnalyses(plan)), unadmitted: "stop" } satisfies GeneratedTable,
    stopped,
    stop,
    frames: module.frames,
  };
}

test("a run that reaches rt.unadmitted through a region's catch ends with the outcome unadmitted, not a failure", async () => {
  const { table, stopped, stop, frames } = await stopping();
  const build = loadBuild(table, stopped, { unadmitted: "stop" });
  const session = createFreshGeneratedSession(build, FRESH);
  const result = session.run();
  assert.deepEqual(result.unadmitted, stop);
  same(
    projectEvents(result.events),
    [
      {
        kind: "say",
        presentation: {
          kind: "bubble",
          position: null,
          align: null,
          font: null,
          color: null,
          background: null,
        },
        sequence: 1,
        speaker: null,
        content: {
          kind: "messageMarkup",
          blocks: [{ kind: "paragraph", lines: [{ text: "a", spans: [], ending: "" }] }],
          visibleText: "a",
        },
        text: "a",
        span: {
          start: { offset: 0, line: 0, column: 0 },
          end: { offset: 16, line: 0, column: 16 },
        },
      },
    ],
    "the say",
  );
  // The catch's `rt.fault` recorded nothing: a recorded fault moves the frame to its instruction's place.
  assert.equal(frames.length, 1);
  assert.equal(frames[0].place, build.roots[0]!.entry);
  const named = (error: unknown) =>
    error instanceof RuntimeSessionError &&
    error.message.includes(`ended at the form '${FORM}' (instruction ${stop.instruction})`);
  assert.throws(() => session.run(), named);
  assert.throws(() => session.view(), named);
  assert.throws(() => session.observeTime(0), named);
  assert.throws(() => session.fork(), named);
  assert.throws(() => session.completeAction({}), named);
});

test('the build load refuses a table that says unadmitted unless it is "stop" and the loader asks for it', async () => {
  const { table, stopped } = await stopping();
  const refused = (error: unknown) =>
    error instanceof GeneratedBuildRefused &&
    error.reason === "unadmitted form" &&
    error.message === "The build is not admitted by this runtime: unadmitted form.";
  assert.throws(() => loadBuild(table, stopped), refused);
  for (const value of ["go", null, true, undefined])
    assert.throws(
      () =>
        loadBuild({ ...table, unadmitted: value } satisfies MalformedTable, stopped, {
          unadmitted: "stop",
        }),
      { name: "TypeError", message: "A generated table's unadmitted must be stop." },
      String(value),
    );
  assert.equal(loadBuild(table, stopped, { unadmitted: "stop" }).unadmitted, true);
  // A stopping module handed over with a table without the field loads, asked for or not, and fails at the call: the
  // library has no `unadmitted` there. Nothing reads the module's text.
  const { unadmitted: _, ...plain } = table;
  for (const options of [{}, { unadmitted: "stop" } as const]) {
    const build = loadBuild(plain satisfies GeneratedTable, stopped, options);
    assert.equal(build.unadmitted, false);
    assert.throws(
      () => createFreshGeneratedSession(build, FRESH).run(),
      (error: unknown) =>
        error instanceof TypeError && /unadmitted is not a function/u.test(error.message),
    );
  }
});

test("a stopping module holding a prepared reference at its form plays to it, the handle it holds there dropped", async () => {
  for (const [name, form, entry] of STOPS) {
    // The generator's output stopping at the entry that would run the form, the reference it prepared held.
    const fixture = await generatedFixture(waitingPlan(name), { unadmitted: "stop" });
    let rt: GeneratedLibrary | undefined;
    let held: number | undefined;
    const build = loadPlanned(
      fixture.plan,
      fixture.table,
      (library: GeneratedLibrary) => {
        rt = library;
        const stopping: GeneratedLibrary = Object.create(library);
        const stop = (place: number): never => {
          held = library.pending;
          return library.unadmitted!({ form, instruction: 4 }, place);
        };
        return fixture.program(
          Object.assign(
            stopping,
            entry === "call"
              ? { call: (place: number) => stop(place) }
              : { say: (_constant: unknown, place: number) => stop(place) },
          ),
        );
      },
      { unadmitted: "stop" },
    );
    // Its wait of 1 s requested, then settled at its deadline, each record projected by `projectRecord`; then the run
    // that reaches the form with no event.
    const session = createFreshGeneratedSession(build, FRESH);
    const side = waitingSide(session, build);
    // The call stack after each, which the comparison compared beside the projection: no frame before the stop.
    const record = (result: ReturnType<typeof side.run>) => {
      assert.deepEqual(session.callStack(), [], name);
      return projectRecord({ events: result.events, outcome: result.outcome, ...side.state() });
    };
    const prefix = [record(side.run()), record(side.observeTime(1000, []))];
    if (PREFIXES.record) PREFIXES.match(name, prefix);
    else same(prefix, PREFIXES.value(name), name, recordAgain());
    const last = session.run();
    assert.deepEqual([last.events, last.unadmitted], [[], { form, instruction: 4 }], name);
    assert.deepEqual([held, rt?.pending], [1, 0], name);
  }
});
