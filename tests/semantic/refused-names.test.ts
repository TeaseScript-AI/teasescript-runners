import assert from "node:assert/strict";
import test from "node:test";

import { compileProject, type SemanticValidationOptions } from "../../src/index.js";

// A protected name that a variable was refused (TSV001) is not reported again where a read can see that refusal (#7815).

/** The errors of a file `source`, and of `shared` where there is one, each as its code and its line from 1. */
function errors(source: string, shared?: string, options?: SemanticValidationOptions): string[] {
  const files = [{ path: "main.tease", source }];
  if (shared !== undefined) files.push({ path: "shared.tease", source: shared });
  return compileProject(files, options).files.flatMap(({ path, diagnostics }) =>
    diagnostics.flatMap(({ severity, code, span }) =>
      severity === "error"
        ? [`${path === "main.tease" ? "" : "shared "}${code} ${span.start.line + 1}`]
        : [],
    ),
  );
}

test("a refused variable is reported once, however often code in its scope reads it", () => {
  for (const source of [
    'let date = "Monday"\nsay date\nsay "It is ${(date)}."',
    "let round = 1\nfunction show { say round }\nshow()",
    'for key, date in dict{ "a": 1 } { say date }',
    "function show(date) { timer async 1 s { say date } }\nshow(1)",
    "const date = 1\nsay date",
    "global date = 1\nsay date",
  ])
    assert.deepEqual(errors(`${source}\nexit`), ["TSV001 1"], source);
});

test("every other use of a refused name keeps its error", () => {
  for (const [source, ...expected] of [
    // Before the declaration, and outside its scope.
    ["say date\nlet date = 1", "TSV001 2", "TSV002 1"],
    ["function show(date) { say date }\nshow(1)\nsay date", "TSV001 1", "TSV002 3"],
    ["let date = 1\ndate = 2", "TSV001 1", "TSV003 2"],
    ["let time = 1\ntime()", "TSV001 1", "TSV018 2"],
    ["let time = 1\nlet read = (time)(1)", "TSV001 1", "TSV002 2"],
    ["let debugMode = 1\nlet read = ((debugMode))(1)", "TSV001 1", "TSV019 2"],
    ["function time { exit }\nsay time", "TSV001 1", "TSV002 2"],
    ["let playerProfile = 1\nsay playerProfile", "TSV001 1", "TSV028 2"],
    ["global date = 1\nglobal next = date", "TSV001 1", "TSV002 2"],
    ["let date = 1\nglobal function show { say date }", "TSV001 1", "TSV002 2"],
  ] as const)
    assert.deepEqual(errors(`${source}\nexit`), expected, source);
  assert.deepEqual(errors("say date\nexit", "global date = 1"), ["TSV002 1", "shared TSV001 1"]);
});

test("a name that the host protects is silent only below its declaration's error", () => {
  const options = { builtins: ["step"] };
  assert.deepEqual(errors("let step = 1\nsay step\nexit", undefined, options), ["TSV001 1"]);
  assert.deepEqual(errors("say step\nglobal step = 1\nexit", undefined, options), [
    "TSV028 1",
    "TSV001 2",
  ]);
});
