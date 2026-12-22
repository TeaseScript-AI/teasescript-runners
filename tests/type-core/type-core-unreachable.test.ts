import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileProject } from "../../src/compiler.js";
import { analyseCore } from "../../src/type-inference/core/answers.js";
import {
  asked,
  coreCheckResult,
  coreFacts,
} from "../../src/type-inference/core/check-result/check-result.js";
import { SliceIndex } from "../../src/type-inference/core/check-result/slice-index.js";
import { coreRequest } from "../helpers/type-core-analysis.js";
import { skipping } from "../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// The statements the flow graph builds no node of their own for (a speaker, a function, a `global` without `default:`,
// `while`, `switch`), in every position and region where the language lets them stand (#2499), and the statements
// after a call that never returns or a label, by ADR 0022 §4.3.

const KINDS: Readonly<Record<string, string>> = {
  speaker: 'speaker vera { name: "Vera" }',
  function: 'function greet {\n  say "hi"\n}',
  global: "global level = 1",
  while: 'while hostValue == null {\n  say "w"\n}',
  switch:
    'switch hostValue {\n  case 1 {\n    say "one"\n  }\n  default {\n    say "other"\n  }\n}',
};

const indent = (text: string): string =>
  text
    .split("\n")
    .map((line) => `  ${line}`)
    .join("\n");

/** Each position: the statements around the kind's statement. */
const POSITIONS: Readonly<Record<string, (statement: string) => string>> = {
  reached: (s) => `${s}\nsay "end"`,
  "after exit": (s) => `say "a"\nexit\n${s}`,
  "after while true": (s) => `while true {\n  say "x"\n}\n${s}`,
  "in if false": (s) => `if false {\n${indent(s)}\n}\nsay "end"`,
  "in while false": (s) => `while false {\n${indent(s)}\n}\nsay "end"`,
  "in a reached else if": (s) =>
    `if false {\n  say "a"\n} else if true {\n${indent(s)}\n}\nsay "end"`,
  "in a dead else if": (s) => `if true {\n  say "a"\n} else if true {\n${indent(s)}\n}\nsay "end"`,
  "after return": (s) => `say "a"\nreturn\n${s}`,
};

/** Each region: the project's files, `main.tease` first, with the positioned statements in it. */
const REGIONS: Readonly<Record<string, (body: string) => Readonly<Record<string, string>>>> = {
  "the first file": (b) => ({ "main.tease": b }),
  "a second file": (b) => ({ "main.tease": 'goto "side.tease"', "side.tease": b }),
  "a function called live": (b) => ({ "main.tease": `function f {\n${indent(b)}\n}\nf()` }),
  "an uncalled function": (b) => ({ "main.tease": `function f {\n${indent(b)}\n}\nsay "end"` }),
  "a function called from dead code": (b) => ({
    "main.tease": `function f {\n${indent(b)}\n}\nexit\nf()`,
  }),
  "a live timer block": (b) => ({
    "main.tease": `timer async 30 s "T" {\n${indent(b)}\n}\nsay "end"`,
  }),
  "a dead timer block": (b) => ({ "main.tease": `exit\ntimer async 30 s "T" {\n${indent(b)}\n}` }),
  "a timer block in a function": (b) => ({
    "main.tease": `function f {\n  timer async 30 s "T" {\n${indent(indent(b))}\n  }\n}\nf()`,
  }),
};

const FILE_REGIONS = new Set(["the first file", "a second file"]);
const FUNCTION_REGIONS = new Set([
  "a function called live",
  "an uncalled function",
  "a function called from dead code",
]);

/**
 * Where the language lets a program of the family stand: a function only at a file's top level, and `return` only in a
 * function's or a block's code.
 */
function stands(kind: string, position: string, region: string): boolean {
  if (kind === "function" && (!FILE_REGIONS.has(region) || position.startsWith("in ")))
    return false;
  if (position === "after return" && !FUNCTION_REGIONS.has(region) && !region.includes("timer"))
    return false;
  return true;
}

const project = (files: Readonly<Record<string, string>>) =>
  Object.entries(files).map(([path, source]) => ({ path, source: `${source}\n` }));

test("a statement without a flow node stands where the language lets it, and the core's check result answers it, for every kind, position and region", () => {
  const misclassified: string[] = [];
  let standing = 0;
  for (const [kind, statement] of Object.entries(KINDS))
    for (const [position, place] of Object.entries(POSITIONS))
      for (const [region, files] of Object.entries(REGIONS)) {
        const request = coreRequest(project(files(place(statement))));
        if ((request !== null) !== stands(kind, position, region)) {
          misclassified.push(`${kind} ${position} in ${region}`);
          continue;
        }
        if (request === null) continue;
        standing += 1;
        asked(analyseCore(request), (answers) => {
          const index = new SliceIndex(request.files.map((file) => file.program));
          coreCheckResult(answers, index, request);
          coreFacts(answers, index, request);
        });
      }
  assert.deepEqual(misclassified, []);
  assert.ok(standing >= 4 * 5 * 8);
});

/**
 * A project's statements reported as never running (`TSV065`), by file and line; it must compile, as each project here
 * does (warnings only).
 */
function unreachable(files: Readonly<Record<string, string>>): string[] {
  const { plan, diagnostics } = compileProject(project(files), { globals: ["hostValue"] });
  assert.notEqual(plan, null, JSON.stringify(diagnostics));
  return diagnostics
    .filter((d) => d.code === "TSV065")
    .map((d) => `${d.path}:${d.span.start.line + 1}`);
}

test("a statement that cannot run is TSV065 at its own line: a no-node statement after exit or in `if false`, a dead block, the code after a returning file's `end`; a declaration runs nothing (ADR 0022 §4.3, §6.1)", () => {
  for (const [kind, statement] of Object.entries(KINDS)) {
    const declaration = ["speaker", "function", "global"].includes(kind);
    assert.deepEqual(unreachable({ "main.tease": `${statement}\nsay "end"\nexit` }), [], kind);
    assert.deepEqual(
      unreachable({ "main.tease": `say "a"\nexit\n${statement}` }),
      declaration ? [] : ["main.tease:3"],
      `${kind} after exit`,
    );
    if (kind !== "function")
      assert.deepEqual(
        unreachable({ "main.tease": `if false {\n${indent(statement)}\n}\nsay "end"\nexit` }),
        declaration ? [] : ["main.tease:2"],
        `${kind} in if false`,
      );
  }
  const timer = 'timer async 30 s "T" {\n  say "t"\n}';
  assert.deepEqual(unreachable({ "main.tease": `${timer}\nsay "end"\nexit` }), []);
  assert.deepEqual(unreachable({ "main.tease": `say "a"\nexit\n${timer}` }), ["main.tease:3"]);
  assert.deepEqual(
    unreachable({
      "main.tease": 'call "scene.tease"\nsay "after"\nexit',
      "scene.tease": 'say "in"\nend\nsay "dead"',
    }),
    ["scene.tease:3"],
  );
});

test("a call counts as returning, and a label as reached by a goto that can run, never by one that cannot (ADR 0022 §4.3)", () => {
  // (a statement call of a function that exits: tests/semantic/unreachable-code.test.ts)
  for (const [declaration, calls] of [
    ['function f {\n  say "bye"\n  exit\n}', ["let x = f()", "say f()"]],
    ['function f {\n  while true {\n    say "x"\n  }\n}', ["f()", "let x = f()", "say f()"]],
  ] as const)
    for (const call of calls)
      assert.deepEqual(
        unreachable({ "main.tease": `${declaration}\n${call}\nsay "after"\nexit` }),
        [],
        `${declaration} / ${call}`,
      );
  // (so the file still needs its ending after such a call: TSV052 where it has none)
  const unended = compileProject(
    project({ "main.tease": 'function f {\n  exit\n}\nf()\nsay "after"' }),
  );
  assert.deepEqual(
    [unended.plan, unended.diagnostics.filter((d) => d.severity === "error").map((d) => d.code)],
    [null, ["TSV052"]],
  );
  // (a label after exit that a goto enters runs; a goto after exit cannot run, and nor can the label it alone enters)
  assert.deepEqual(
    unreachable({ "main.tease": 'goto later\nexit\nlabel later\nsay "after"\nexit' }),
    [],
  );
  assert.deepEqual(
    unreachable({ "main.tease": 'say "done"\nexit\ngoto work\nlabel work\nsay "stranded"\nexit' }),
    ["main.tease:3", "main.tease:5"],
  );
});
