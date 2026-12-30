// ADR 0033 §§1, 10. Run as part of checker.mjs --push or on its own with --update.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { parse } from "../../dist/src/parser.js";
import { reach } from "../../dist/src/type-inference/checker/reach.js";
import { Walk } from "../../dist/src/type-inference/checker/walk.js";
import { judge } from "../../dist/src/type-inference/checker/judge.js";
import { bodies } from "../../dist/src/type-inference/checker/bodies.js";
import { readCases } from "../../tools/probe/play-cases.mjs";

const shapes = {
  variables: (n) => make(n, (i) => ["let v" + i + " = " + i, "say v" + i + " + 1, instant"]),
  helpers: (n) =>
    make(n, (i) => [
      "function h" + i + "(a) { let b = a + 1",
      "return b }",
      "let v" + i + " = h" + i + "(" + i + ")",
    ]),
  buttons: (n) =>
    make(n, (i) => [
      "let v" + i + " = 0",
      'showPermanentButton "B' + i + '" { v' + i + " = v" + i + " + 1 }",
      "let q" + i + ' = askBoolean("Go?")',
    ]),
  chainedCalls: (n) => [
    "function keep(v) { return v }",
    "let v0 = page",
    ...make(n - 1, (i) => ["let v" + (i + 1) + " = keep(v" + i + ")"]),
    "v0 = 1",
  ],
  quiz: (n) => [
    "let score = 0",
    "function add { score += 1 }",
    ...make(n, (i) => ['if askBoolean("Q' + i + '?") { add() }']),
  ],
  byScore: (n) => [
    "let score = 0",
    "function add(p) { score += p }",
    ...make(n, (i) => [`if askBoolean("Q${i}?") { add(${i % 5}) }`]),
    "say score",
  ],
  points: (n) => [
    ...make(n, (i) => [
      `let points${i} = 0`,
      `if askBoolean("Completed ${i}?") { points${i} = 1 }`,
    ]),
    ...make(n, (i) => [`say points${i}, instant`]),
  ],
  tally: (n) => [
    ...make(n, (i) => [
      `let answer${i} = askBoolean("Q${i}?")`,
      `if answer${i} { say "Yes", instant }`,
    ]),
    ...make(n, (i) => [`say answer${i}, instant`]),
  ],
  direct: (n) => [
    "let score = 0",
    ...make(n, (i) => ['if askBoolean("Q' + i + '?") { score += 1 }']),
  ],
  tests: (n) => [
    "function count(v) {",
    "  let score = 0",
    ...make(n, () => ["  if v != null { score += v }"]),
    "  return score",
    "}",
    "let points = count(1)",
  ],
  reset: (n) => [
    ...make(n, (i) => ["let x" + i + " = 1"]),
    "function reset {",
    ...make(n, (i) => ["x" + i + " = 0"]),
    "}",
    "reset()",
  ],
};
function make(n, lines) {
  return Array.from({ length: n }, (_, i) => lines(i)).flat();
}

function count(name, source) {
  const { program, diagnostics } = parse(source);
  assert.deepEqual(diagnostics, [], name);
  const start = performance.now();
  const graph = reach({
    files: [{ program, source, path: "main.tease" }],
    options: { globals: ["page"] },
  });
  const walk = new Walk(graph);
  const judgment = judge(walk);
  assert.deepEqual(
    judgment.diagnostics.filter((d) => d.severity === "error"),
    [],
    name,
  );
  const plan = bodies(walk, judgment);
  const visits = walk.table.worked;
  const kinds = walk.frames.filter((f) => f.body.source.kind === "functionDeclaration").length;
  const counts = {
    work: graph.work.total,
    // Counting visits alone misses a growing set of alternatives per join.
    ...(name.startsWith("byScore-")
      ? {
          alternatives: Array.from(
            { length: walk.table.size },
            (_, i) => walk.table.get(i).length,
          ).reduce((a, b) => a + b, 0),
        }
      : {}),
    visits,
    rounds: walk.rounds,
    kinds,
    bodies: plan.functions.length,
  };
  console.log(
    name,
    JSON.stringify(counts),
    Math.round(performance.now() - start) + "ms",
    Math.round(process.resourceUsage().maxRSS / 1024) + "MiB peak",
  );
  return counts;
}

export function growth(cases, update) {
  const actual = {};
  for (const [shape, lines] of Object.entries(shapes))
    for (const n of shape === "tests" ? [40, 160, 320] : [500, 1000, 2000]) {
      const name = shape + "-" + n;
      actual[name] = count(name, [...lines(n), "exit"].join("\n"));
    }
  for (const one of cases)
    if (/^(rot-\d+|r7-many-arguments-that-turn-round|ring-long)$/.test(one.name))
      actual[one.name] = count(one.name, one.files[0].source);
  const baseline = new URL("checker-cost.json", import.meta.url);
  if (update) writeFileSync(baseline, JSON.stringify(actual, null, 2) + "\n");
  else
    assert.deepEqual(
      actual,
      JSON.parse(readFileSync(baseline, "utf8")),
      "Counts changed. Explain any rise and tighten falls with --update.",
    );
}
if (import.meta.main) {
  const { cases } = readCases(
    readFileSync(new URL("checker-cases.txt", import.meta.url), "utf8"),
    "bar",
  );
  growth(cases, process.argv.includes("--update"));
}
