import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileProject, compileSource } from "../../src/compiler.js";
import { skipping } from "../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// `const` and `global const` (V30 §12, Constants) in the name pass: a write to the name, and what may start one.

const COPY = "Copy it into a 'let' variable to make changes.";

test("a constant's name takes no other value, wherever the write stands", () => {
  for (const [source, line] of [
    ["const rounds = 3\nrounds = 4\nexit", 2],
    ["const rounds = 3\nrounds += 1\nexit", 2],
    // (seen by a function, which nothing calls)
    ["const rounds = 3\nfunction more {\n    rounds = 4\n}\nexit", 3],
  ] as const)
    assert.deepEqual(
      compileSource(source).diagnostics.map(({ code, severity, message, span }) => [
        code,
        severity,
        message,
        span.start.line + 1,
      ]),
      [
        [
          "TSV004",
          "error",
          `Cannot change 'rounds' because 'rounds' was declared with 'const' on line 1. ${COPY}`,
          line,
        ],
      ],
      source,
    );
});

test("a goto past a constant's declaration names it, with the one fix a constant has", () => {
  assert.deepEqual(
    compileSource(
      'if outside { goto shown }\nconst rounds = 3\nlabel shown\nsay "${rounds}"\nexit',
      { globals: ["outside"] },
    ).semanticDiagnostics.flatMap((each) => (each.code === "TSV054" ? [each.message] : [])),
    [
      "A goto can reach this line without running 'const rounds' first, so rounds may have no value here. Move the label that the goto jumps to before 'const rounds'.",
    ],
  );
});

test("a write to a global constant names the file that declares it", () => {
  const result = compileProject([
    { path: "main.tease", source: "limit = 4\nexit" },
    { path: "setup.tease", source: "let own = 1\nglobal const limit = 3" },
  ]);
  assert.deepEqual(
    result.diagnostics.map(({ path, code, message }) => [path, code, message]),
    [
      [
        "main.tease",
        "TSV004",
        `Cannot change 'limit' because 'limit' was declared with 'const' on line 2 of setup.tease. ${COPY}`,
      ],
    ],
  );
});

test("a global constant's one value exists before the story, and only a 'global' instead is assigned later", () => {
  const start = "it is set at the start of the session, before the story runs";
  const fix =
    "Use a value that is available then. For a later value, change 'global const' to 'global'.";
  const assigned =
    "Give 'a' a start value that suits every place that reads it before its new value comes. Declare it with that value, as in 'global score = 0', and assign the new value on a later line, as in 'score = points'. A value that is chosen once needs a line that runs once. Null suits only where the type allows it and those places handle null.";
  for (const [declaration, message] of [
    [
      "global const a = n, default: 0",
      `Constant 'a' cannot have a 'default:', which assigns a global again each time its declaration runs: ${start}. ${fix}`,
    ],
    [
      "global const a = n",
      `Constant 'a' cannot start with 'n': ${start}, and 'n' has no value yet. ${fix} ${assigned}`,
    ],
    [
      'global const a = askText "Name?"',
      `The start value of constant 'a' cannot say, ask the player, wait, or play media: ${start}. ${fix} ${assigned}`,
    ],
    [
      "global const a = f()",
      `The start value of constant 'a' cannot call a function: ${start}. ${fix} ${assigned}`,
    ],
  ] as const)
    assert.deepEqual(
      compileSource(
        `function f {\n    let n = 1\n    ${declaration}\n    return n\n}\nf()\nexit`,
      ).semanticDiagnostics.flatMap((each) => (each.code === "TSV055" ? [each.message] : [])),
      [message],
      declaration,
    );
});
