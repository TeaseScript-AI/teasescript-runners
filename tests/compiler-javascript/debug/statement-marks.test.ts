import assert from "node:assert/strict";
import baseTest from "node:test";

import { compiledStatements, compileProject } from "../../../src/compiler.js";
import { generateJavaScript } from "../../../src/compiler/javascript/generate.js";
import type { GeneratedProgram } from "../../../src/compiler/javascript/model.js";
import { UncompiledPlan } from "../../../src/compiler/javascript/refusal.js";
import {
  type MarkPhase,
  type StatementMark,
  statementMarks,
} from "../../../src/compiler/javascript/statement-marks.js";
import type { StatementFact } from "../../../src/compiler/statement-facts.js";
import type { InstructionPlan, PlanSourceLocation } from "../../../src/plan/model.js";
import {
  ALL_PLACES,
  CALL_IN_LET,
  GLOBAL_DEFAULT,
  PREPARED_REPEAT,
  PREPARED_SWITCH,
  KINDS,
  type KindRow,
  type Mark,
  PLACE_MARKS,
  PLACES,
  type Place,
} from "./statement-marks.cases.js";
import { skipping } from "../../helpers/core-refusals.js";
import { debugRowsOf } from "../../helpers/plan-facts.js";

const test = skipping(baseTest, import.meta.url);

// The debug form (`generateJavaScript`'s `form: "debug"`) over the inventory of `statement-marks.cases.ts`: its marks
// (`statementMarks`, from the statements the compilation recorded), its module and table against the release form's,
// and its refusals by name, each mark as a whole row the fixture states (#4082).

/** The compiled plan of `files`, which must compile without an error. */
function compiled(files: Readonly<Record<string, string>>): InstructionPlan {
  const result = compileProject(Object.entries(files).map(([path, source]) => ({ path, source })));
  assert.deepEqual(
    result.diagnostics.filter((diagnostic) => diagnostic.severity === "error"),
    [],
    JSON.stringify(files),
  );
  return result.plan!;
}

/**
 * The marks of `plan`, after checking the debug form against the release form: its first line the release one's with
 * the form named, its constants and places the release form's first, the rest of its table the release table's, and
 * `debug.marks` added, each mark with a place of its own below every resume place.
 */
function debugMarks(plan: InstructionPlan): readonly StatementMark[] {
  const release = generateJavaScript(plan);
  const [releaseHead, releaseConstants] = release.module.split("\n", 2);
  assert.match(releaseHead!, /^\/\/ TeaseScript program\. Generator /u);
  const debug = generateJavaScript(plan, { form: "debug" });
  const [debugHead, debugConstants] = debug.module.split("\n", 2);
  assert.equal(
    debugHead,
    releaseHead!.replace("TeaseScript program.", "TeaseScript program, debug form."),
  );
  // The pool's JSON text up to its release items' end (`]");` dropped), then the debug form's own items, if any.
  const stem = releaseConstants!.slice(0, -']");'.length);
  assert.ok(
    debugConstants === releaseConstants ||
      debugConstants!.startsWith(stem.endsWith("[") ? stem : `${stem},`),
  );
  const { debug: _debug, places: debugPlaces, ...table } = debug.table;
  const { places: releasePlaces, ...releaseTable } = release.table;
  assert.deepEqual(table, releaseTable);
  assert.deepEqual(debugPlaces.slice(0, releasePlaces.length), releasePlaces);
  const { marks } = debugRowsOf(debug.table);
  const places = marks.map(({ place }) => place);
  assert.ok(places.every((place) => Number.isSafeInteger(place) && place < 0));
  assert.equal(new Set(places).size, places.length);
  return marks.map(({ phase, instruction, span }) => ({ phase, instruction, span }));
}

/** `so` up to `eo` of `text` as a plan span: its offsets, and the zero-based line and column of each. */
function spanOf(text: string, so: number, eo: number): PlanSourceLocation {
  const at = (offset: number) => {
    const before = text.slice(0, offset);
    const line = before.split("\n").length - 1;
    return [line, offset - (before.lastIndexOf("\n") + 1)] as const;
  };
  const [sl, sc] = at(so);
  const [el, ec] = at(eo);
  return { so, sl, sc, eo, el, ec };
}

/**
 * The instruction a mark of `span` in file `file` stands before, independent of the facts: for a `round`, and a loop's
 * mark with no instruction inside its span (a prepless loop, whose `loopStart` holds its condition or count), the
 * `loopStart` whose span starts where the mark's does; otherwise the earliest instruction of the file, `main.tease`'s
 * startup left out, whose span lies inside the mark's.
 */
function instructionOf(
  plan: InstructionPlan,
  file: number,
  phase: MarkPhase,
  span: PlanSourceLocation,
): number {
  const { startInstruction, endInstruction, entryInstruction } = plan.files[file]!;
  const from = file === 0 ? entryInstruction : startInstruction;
  const indices = Array.from({ length: endInstruction - from }, (_, at) => from + at);
  const inside = indices.find((index) => {
    const own = plan.instructions[index]!.span;
    return own.so >= span.so && own.eo <= span.eo;
  });
  const loop = indices.find((index) => {
    const instruction = plan.instructions[index]!;
    return instruction.kind === "loopStart" && instruction.span.so === span.so;
  });
  const found = phase === "round" || inside === undefined ? loop : inside;
  assert.ok(found !== undefined, `no instruction for a ${phase} mark at ${span.so}`);
  return found;
}

/**
 * The rows `expected` states: texts from the fixture, anchors from the compiled instructions. Each text is found in
 * the files in plan order after the previous mark's start (at `Mark`'s occurrence), a `round` at its `entry`'s; spans
 * with lines and columns, instructions by `instructionOf`; in instruction order, an `entry` before its `round`.
 */
function expectedRows(
  plan: InstructionPlan,
  files: Readonly<Record<string, string>>,
  expected: readonly Mark[],
): StatementMark[] {
  let file = 0;
  let cursor = 0;
  let previous = -1;
  const rows = expected.map(([phase, text, occurrence = 0]) => {
    for (;;) {
      const source = files[plan.files[file]!.path]!;
      let found = phase === "round" ? previous : source.indexOf(text, cursor);
      for (let skip = 0; skip < occurrence && found >= 0; skip += 1)
        found = source.indexOf(text, found + 1);
      if (found >= 0 && source.startsWith(text, found)) {
        previous = found;
        cursor = found + 1;
        const span = spanOf(source, found, found + text.length);
        return { phase, instruction: instructionOf(plan, file, phase, span), span };
      }
      assert.ok(
        file + 1 < plan.files.length,
        `no ${phase} mark ${JSON.stringify(text)} in the files`,
      );
      file += 1;
      cursor = 0;
    }
  });
  const order = { statement: 0, test: 0, entry: 0, round: 1 };
  return rows.sort((a, b) => a.instruction - b.instruction || order[a.phase] - order[b.phase]);
}

/** The marks of the `main.tease` that calls a row's `e.tease`. */
const CALLER: readonly Mark[] = [
  ["statement", 'call "e.tease"'],
  ["statement", "exit"],
];

const indented = (source: string, place: string): string => {
  const at = place.split("\n").find((line) => line.trim() === "S")!;
  const indent = at.slice(0, at.indexOf("S"));
  return source.replaceAll("\n", `\n${indent}`);
};

function play(row: KindRow, place: Place): void {
  const template = PLACES[place];
  const statement = indented(row.source, template);
  const main = [template.replace("S", statement), ...(row.top === undefined ? [] : [row.top])].join(
    "\n",
  );
  const files =
    row.called === true
      ? { "main.tease": 'call "e.tease"\nexit', "e.tease": main }
      : { "main.tease": main, ...row.files };
  const plan = compiled(files);
  const marks = debugMarks(plan);
  const own = PLACE_MARKS[place];
  const text = ([phase, value, occurrence]: Mark): Mark => [
    phase,
    value.replace("S", statement),
    occurrence,
  ];
  const expected = [
    ...(row.called === true ? CALLER : []),
    ...own.before.map(text),
    ...row.marks.map(([phase, value, occurrence]): Mark => [
      phase,
      indented(value, template),
      occurrence,
    ]),
    ...own.after,
    ...(row.topMarks ?? []),
  ];
  // The emitted rows, whole and in their emitted order, against the rows the fixture states.
  assert.deepEqual(marks, expectedRows(plan, files, expected), `${place}:\n${main}`);
}

for (const [kind, row] of Object.entries(KINDS))
  test(`${kind}: its marks in each listed place the language admits it in`, () => {
    for (const place of row.places ?? ALL_PLACES) play(row, place);
  });

test("a global with default: gives its assignment's one mark", () => play(GLOBAL_DEFAULT, "root"));

test("a statement that starts with a call is marked from its own start to its own end", () =>
  play(CALL_IN_LET, "root"));

test("a repeat whose count calls stands its entry before the call and its round before the loop", () =>
  play(PREPARED_REPEAT, "root"));

test("a switch whose subject is prepared is marked at the whole subject", () => {
  play(PREPARED_SWITCH, "root");
});

test("plans with one text give one debug form (spellings that differ only in blanks)", () => {
  for (const [first, second] of [
    [
      'say "lead", instant\nswitch   1 {\n case 1 { say "x", instant }\n}\nexit',
      'say "lead", instant\n  switch 1 {\n case 1 { say "x", instant }\n}\nexit',
    ],
    [
      'say "lead", instant\nif   true { say "x", instant }\nexit',
      'say "lead", instant\n  if true { say "x", instant }\nexit',
    ],
    ['repeat (2 ) { say "r", instant }\nexit', 'repeat (2)  { say "r", instant }\nexit'],
    ['while (false ) { say "w", instant }\nexit', 'while (false)  { say "w", instant }\nexit'],
  ]) {
    const [a, b] = [first!, second!].map((source) => compiled({ "main.tease": source }));
    assert.equal(JSON.stringify(a), JSON.stringify(b), first);
    const [left, right]: GeneratedProgram[] = [a!, b!].map((plan) =>
      generateJavaScript(plan, { form: "debug" }),
    );
    assert.equal(left!.module, right!.module, first);
    assert.equal(JSON.stringify(left!.table), JSON.stringify(right!.table), first);
  }
});

test("the marks' refusals by name, given facts that do not fit the plan", () => {
  const plan = compiled({
    "main.tease":
      'let n = 0\nwhile n < 2 {\n  n += 1\n}\nif n > 1 {\n  say "y", instant\n}\nq()\nexit\nfunction q {\n  say "q", instant\n}',
  });
  const facts = compiledStatements(plan)!;
  const refused = (given: readonly StatementFact[] | undefined, form: string) =>
    assert.throws(() => statementMarks(plan, given), { name: "GenerationRefused", form });
  const at = (statement: StatementFact["class"]) => facts.find((fact) => fact.class === statement)!;
  const without = (fact: StatementFact) => facts.filter((each) => each !== fact);
  const replaced = (fact: StatementFact, by: StatementFact) =>
    facts.map((each) => (each === fact ? by : each));
  refused(undefined, "debug:facts");
  const exit = facts.find((fact) => plan.instructions[fact.start]!.kind === "exit")!;
  refused(without(exit), "debug:instruction:exit");
  refused(
    [...facts, exit].sort((a, b) => a.start - b.start),
    "debug:statements",
  );
  const loop = at("while");
  refused(replaced(loop, { ...loop, end: loop.end + 1 }), "debug:statements");
  refused(replaced(loop, { ...loop, decides: null }), "debug:statements");
  refused(replaced(loop, { ...loop, class: "rounds" }), "debug:statements");
  refused(replaced(at("if"), { ...at("if"), decides: loop.decides }), "debug:statements");
  refused(replaced(exit, { ...exit, end: plan.instructions.length + 1 }), "debug:statements");
  // Into the function's region, which follows the root's.
  refused(
    replaced(exit, { ...exit, end: plan.files[0]!.rootEndInstruction + 1 }),
    "debug:statements",
  );
  // EVIDENCE: a class outside the union, which only a fact built by hand carries, is what this refusal names.
  const unplaced = "other" as StatementFact["class"];
  refused(replaced(exit, { ...exit, class: unplaced }), "debug:statement:other");
});

test("the debug form takes only a compiled plan, and not under unadmitted", () => {
  const plan = compiled({ "main.tease": 'say "x", instant\nexit' });
  assert.equal(compiledStatements(structuredClone(plan)), undefined);
  assert.throws(() => generateJavaScript(structuredClone(plan), { form: "debug" }), UncompiledPlan);
  assert.throws(() => generateJavaScript(plan, { form: "debug", unadmitted: "stop" }), TypeError);
});
