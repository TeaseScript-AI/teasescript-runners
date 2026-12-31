import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileProject } from "../../src/compiler.js";
import { ProgramTable } from "../../src/compiler/javascript/places.js";
import { generateJavaScript } from "../../src/compiler/javascript/generate.js";
import type { InstructionPlan } from "../../src/plan/model.js";
import { sourceFile } from "../../src/plan/program-facts.js";
import { tableSpan } from "../../src/plan/table-spans.js";
import { RUNTIME_ABI } from "../../src/runtime/entries/library.js";
import { skipping } from "../helpers/core-refusals.js";
import { planAnalyses } from "../../src/plan/plan-analyses.js";
import { readGeneratedTable } from "../../src/plan/read-program-facts.js";

const test = skipping(baseTest, import.meta.url);

// The table tells the runtime and Debug where each part of a generated program comes from in the plan.

type Files = Readonly<Record<string, string>>;

const FILES: Files = {
  "main.tease": [
    "global level = 1",
    "speaker guide {",
    '    firstName: "Ann"',
    "}",
    'let stored: integer = load("stored", default: 0)',
    "function wait2 {",
    "    wait 2 s",
    "}",
    "function quick: integer {",
    "    return 1",
    "}",
    "label top",
    'let tick = timer async hidden 1 s { say "tick", instant }',
    'showPermanentButton "Stop" {',
    "    wait2()",
    "}",
    'let music = playAudio async "music.mp3" {',
    "    at 1 s {",
    '        say "one", instant',
    "    }",
    "    finish {",
    '        say "done", instant',
    "    }",
    "}",
    'call "rooms/side.tease"',
    "exit",
  ].join("\n"),
  "rooms/side.tease": [
    "global function shout {",
    '    say "!", instant',
    "}",
    "global speed = 2",
    "label start",
    "shout()",
    "end",
  ].join("\n"),
};

function compiled(files = FILES): InstructionPlan {
  const result = compileProject(Object.entries(files).map(([path, source]) => ({ path, source })));
  assert.deepEqual(
    result.diagnostics.filter((diagnostic) => diagnostic.severity === "error"),
    [],
  );
  return result.plan!;
}

test("the table names the plan and the runtime level it is for, and has a place in each file", () => {
  const plan = compiled();
  const table = new ProgramTable(plan, "0".repeat(64)).table(planAnalyses(plan));
  assert.equal(table.format, "teasescript-generated-table");
  // The level of the entries it calls, which `loadBuild` requires to be the runtime's own.
  assert.equal(table.runtimeAbi, RUNTIME_ABI);
  assert.equal(table.planSha256, "0".repeat(64));
  for (const file of plan.files)
    assert.ok(
      table.places.includes(file.startInstruction) && table.places.includes(file.entryInstruction),
      file.path,
    );
  // A place that is an operand's own names it; one of a whole instruction names that alone.
  for (const place of table.places)
    if (typeof place !== "number")
      assert.notDeepEqual(place.span, tableSpan(plan.instructions[place.instruction]!.span));
});

test("a place is registered once per instruction and span, before those only the facts name", () => {
  const plan = compiled();
  const table = new ProgramTable(plan, "0".repeat(64));
  const before = table.places.count;
  const say = plan.instructions.findIndex((instruction) => instruction.kind === "say");
  const first = table.place(say);
  assert.equal(first, before);
  assert.equal(table.place(say), first);
  const own = plan.instructions[say]!.span;
  const span = { ...own, so: own.so + 1, sc: own.sc + 1 };
  assert.equal(table.place(say, span), before + 1);
  const { places, facts } = table.table(planAnalyses(plan));
  assert.deepEqual(places.slice(before, before + 2), [
    say,
    { instruction: say, span: tableSpan(span) },
  ]);
  assert.ok(places.length > before + 2);
  // Written again, it registers nothing more.
  assert.deepEqual(table.table(planAnalyses(plan)).facts, facts);
  assert.equal(table.places.count, places.length);
});

/** A path tested in the first statement of a file, and the accesses of its preparation in their order, by hand. */
const FIRST_PATHS: readonly (readonly [string, readonly string[]])[] = [
  ["heroes[0].stats[key()]", ["heroes", "0", "heroes[0]", "heroes[0].stats"]],
  ["(heroes[0].stats)[key()]", ["heroes", "0", "heroes[0]", "heroes[0].stats"]],
  ["(heroes[0]).stats[key()]", ["heroes", "0", "heroes[0]", "(heroes[0]).stats"]],
];

test("the first places of a path's preparation are its accesses, in a file's first statement too", () => {
  for (const [path, accesses] of FIRST_PATHS) {
    const source = `if ${path} is string { say "yes", instant }\nend\nfunction key {\n  wait 1 ms\n  return "name"\n}`;
    const plan = compiled({
      "main.tease":
        'global heroes = [{ stats: dict{ name: "Ann" } }]\ncall "rooms/check.tease"\nexit',
      "rooms/check.tease": source,
    });
    const entry = plan.files[1]!.entryInstruction;
    assert.equal(plan.instructions[entry]!.kind, "prepareReference");
    for (const form of ["release", "debug"] as const) {
      const { table } = generateJavaScript(plan, form === "debug" ? { form } : {});
      const { places } = readGeneratedTable(table).facts;
      const from = places.findIndex(({ instruction }) => instruction === entry);
      const past = places.findIndex(({ instruction }, id) => id > from && instruction !== entry);
      assert.deepEqual(
        places.slice(from, past).map(({ span }) => source.slice(span.so, span.eo)),
        accesses,
        `${path}, ${form}`,
      );
    }
  }
});

/** Sources by file, and the release form's `spanLines` of each, by hand. */
const LINES: readonly (readonly [string, Files, readonly (readonly number[])[]])[] = [
  ["one line", { "main.tease": "exit" }, [[4]]],
  ["a line end last", { "main.tease": 'say "a", instant\nexit\n' }, [[17, 5, 0]]],
  ["CRLF", { "main.tease": 'say "a", instant\r\nexit\r\n' }, [[18, 6, 0]]],
  ["lines without a span", { "main.tease": 'say "a", instant\n\n\nexit' }, [[19, 0, 0, 4]]],
  ["a character of two units", { "main.tease": 'say "😀", instant\nexit' }, [[18, 4]]],
  [
    "a declaration of another file, which main.tease's start runs",
    {
      "main.tease": 'say as dom "a", instant\nexit',
      "cast.tease": 'speaker dom {\n  title: "xyz"\n}',
    },
    [
      [24, 4],
      [14, 15, 1],
    ],
  ],
  [
    "an operand on a line of its own, whose place only Debug has",
    { "main.tease": 'function f(x: string) { say x, instant }\nlet s = "hello"\nf(\n  s\n)\nexit' },
    [[41, 16, 7, 0, 2, 4]],
  ],
  [
    "an operand on a line of its own, whose place the code names",
    { "main.tease": "let xs = [1]\nsay (\n  xs[5]\n), instant\nexit" },
    [[13, 6, 8, 11, 4]],
  ],
];

/** The line and the column of `offset` in `source`, from 0. */
function lineAndColumn(source: string, offset: number): readonly [number, number] {
  const before = source.slice(0, offset).split("\n");
  return [before.length - 1, before.at(-1)!.length];
}

test("a table's spans read back with the lines and columns of the source", () => {
  for (const [name, files, lines] of [
    ...LINES,
    ["files with functions and blocks", FILES, null] as const,
  ]) {
    const plan = compiled(files);
    const release = generateJavaScript(plan).table;
    if (lines !== null) assert.deepEqual(release.spanLines, lines, name);
    for (const table of [release, generateJavaScript(plan, { form: "debug" }).table]) {
      const { facts } = readGeneratedTable(table);
      const sites = facts.sites.map(({ span }, at) => ({ span, file: sourceFile(facts, at) }));
      for (const { span, file } of [...sites, ...facts.places]) {
        const source = files[facts.files[file]!.path]!;
        const [sl, sc] = lineAndColumn(source, span.so);
        const [el, ec] = lineAndColumn(source, span.eo);
        assert.deepEqual(span, { so: span.so, sl, sc, eo: span.eo, el, ec }, name);
      }
    }
  }
});

test("spans that say of one line that it starts at two places give no table", () => {
  const plan = compiled({ "main.tease": 'say "a", instant\nexit' });
  const table = new ProgramTable(plan, "0".repeat(64));
  const { span } = plan.instructions.at(-1)!;
  table.place(0, { ...span, so: span.so - 1 });
  assert.throws(() => table.table(planAnalyses(plan)), /starts elsewhere than/u);
});
