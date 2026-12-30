import assert from "node:assert/strict";
import baseTest from "node:test";
import { generateJavaScript } from "../../src/compiler/javascript/generate.js";
import type { InstructionPlan } from "../../src/plan/model.js";
import { compileProject } from "../../src/compiler.js";
import { compiled } from "./literals.js";
import { loadPlay, playTrace } from "../helpers/expected-play/trace.js";
import { fault, type Files, wrongLines } from "./played.js";
import { skipping } from "../helpers/core-refusals.js";
import { placesOf } from "../helpers/plan-facts.js";

const test = skipping(baseTest, import.meta.url);

// `generateJavaScript(plan, { unadmitted: "stop" })`, a comparison instrument: a form not built yet is the call
// `rt.unadmitted(K, P)` and generation goes on. These tests read the module's table, and play it on generated code with
// what V30 gives it.

const STOP = { unadmitted: "stop" } as const;
const HOST = { globals: ["h", "g"] };

/** The plan of `source`, which must compile. */
function plan(source: string): InstructionPlan {
  const result = compiled(source, HOST);
  assert.ok(result !== null, source);
  return result;
}

test("the table says a module was generated under the option, and only then", () => {
  const admitted = plan('say "a", instant\nexit');
  const { unadmitted, ...rest } = generateJavaScript(admitted, STOP).table;
  assert.equal(unadmitted, "stop");
  // Otherwise the table and the module of an admitted plan are those without the option.
  assert.deepEqual(rest, generateJavaScript(admitted).table);
  assert.equal(generateJavaScript(admitted, STOP).module, generateJavaScript(admitted).module);
});

test("a startup declaration of another file than main.tease has its own file's place under the option", async () => {
  // A global of `other.tease` whose start value fails for `h` = 0: its fault's place must name that file.
  const sources: Files = {
    "main.tease": 'say "a", instant\nexit',
    "other.tease": "global ratio = 10 / h\nexit",
  };
  const result = compileProject(
    Object.entries(sources).map(([path, source]) => ({ path, source })),
    HOST,
  );
  assert.ok(!result.diagnostics.some((diagnostic) => diagnostic.severity === "error"));
  const built = result.plan!;
  const other = built.files.findIndex((file) => file.path === "other.tease");
  assert.ok(other > 0);
  const declaration = built.instructions.findIndex(
    (instruction) => instruction.kind === "declareGlobal" && instruction.name === "ratio",
  );
  assert.ok(declaration !== -1);
  const { table } = generateJavaScript(built, STOP);
  const files = placesOf(table)
    .filter((place) => place.instruction === declaration)
    .map((place) => place.file);
  assert.ok(files.length > 0);
  assert.deepEqual(new Set(files), new Set([other]));
  // Played with `h` = 0, its start value fails at its own file's place before main's say: the globals are set up at
  // the session's start, `main.tease` first, then the others (V30 §12); a division by zero (TSR036).
  const trace = playTrace({
    build: await loadPlay(built, generateJavaScript(built, STOP)),
    fresh: { seed: 7, globals: { h: 0 } },
    operations: [{ kind: "run" }],
  });
  assert.equal(
    wrongLines(trace, sources, [fault("TSR036", "operation", "10 / h", { file: "other.tease" })]),
    null,
  );
});
