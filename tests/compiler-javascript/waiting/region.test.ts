import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileProject } from "../../../src/compiler.js";
import { FRAME_LOCALS } from "../../../src/compiler/javascript/expressions.js";
import { generateJavaScript } from "../../../src/compiler/javascript/generate.js";
import type { InstructionPlan } from "../../../src/plan/model.js";
import { planNames } from "../../../src/plan/names.js";
import { regionSlots } from "../../../src/plan/slot-order.js";
import { loadBuild, type ProgramFunction } from "../../../src/runtime/chain/build.js";
import {
  createFreshGeneratedSession,
  restoreGeneratedSession,
} from "../../../src/runtime/chain/session.js";
import type { GeneratedLibrary } from "../../../src/runtime/entries/library.js";
import { type Expected, exit, fault, says } from "../played.js";
import { wrongRow } from "./played-rows.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

function compiled(source: string): InstructionPlan {
  const result = compileProject([{ path: "main.tease", source }]);
  assert.deepEqual(
    result.diagnostics.filter((diagnostic) => diagnostic.severity === "error"),
    [],
  );
  return result.plan!;
}

test("main.tease's root region runs on the chain to its exit or a fault, saved and restored once it ended", async () => {
  const rows: readonly (readonly [name: string, source: string, lines: readonly Expected[]])[] = [
    // A label's place has no case: no admitted `goto` enters it.
    ["exit", "let n = 2\nlabel top\nsay n, instant\nexit", [...says("2"), exit("exit")]],
    // A list index beyond its end (TSR025, `docs/runtime/ERRORS.md`) ends the root region (V30 §30).
    ["fault", "let items = [1]\nsay items[3], instant\nexit", [fault("TSR025", "key", "3")]],
  ];
  for (const [name, files, lines] of rows)
    assert.equal(await wrongRow({ files, lines, ways: ["R"] }), null, name);
});

test("a fault in a block leaves the frame at the faulting instruction with its native and promoted slots, saved and restored", async () => {
  // `x` is the last native slot but one; the loop's position and the block's `y` come after it, promoted.
  const repeats = "repeat 0 {\n}\n".repeat(FRAME_LOCALS - 2);
  const source = `let items = [1]\n${repeats}for x in [7, 8] {\n  let y = x + 1\n  say items[y], instant\n}\nexit`;
  const plan = compiled(source);
  const slots = regionSlots(plan, planNames(plan), { kind: "root", file: 0 });
  const named = (name: string): number =>
    slots.findIndex((slot) => slot.kind === "variable" && slot.variable.name === name);
  const at = [
    named("x"),
    slots.findIndex((slot) => slot.kind === "loop" && slot.part === "position"),
    named("y"),
  ];
  assert.deepEqual(
    at.map((index) => index >= FRAME_LOCALS),
    [false, true, true],
  );
  const faulting = plan.instructions.findIndex(
    ({ kind, span }) => kind === "say" && source.slice(span.so, span.eo).includes("items[y]"),
  );
  const { module, table } = generateJavaScript(plan);
  const imported: unknown = await import(
    `data:text/javascript;base64,${Buffer.from(module).toString("base64")}`
  );
  assert.ok(typeof imported === "object" && imported !== null && "default" in imported);
  // EVIDENCE: the module's one export is `program(rt)` (`PROGRAM_HEAD`), which gives the program's parts.
  const build = loadBuild(plan, table, imported.default as ProgramFunction<GeneratedLibrary>);
  const session = createFreshGeneratedSession(build, { seed: 7 });
  session.run();
  assert.equal(session.view().status, "failed");
  const state = session.inspectState();
  const [frame] = state.chain;
  // In the loop's first round: `x` 7, one item taken, `y` 8.
  assert.deepEqual(
    [frame?.place, ...at.map((index) => frame?.slots[index])],
    [2 * faulting, 7, 1, 8],
  );
  assert.deepEqual(restoreGeneratedSession(build, session.exportSave()).inspectState(), state);
});

/** The frame entries a region calls before it reads its place, and a frame with no slot. */
interface StubLibrary {
  readonly load: () => never[];
  readonly fault: () => void;
}
interface StubFrame {
  readonly activation: Readonly<Record<string, never>>;
  readonly place: number;
  readonly slots: never[];
}

test("a region entered at a place its switch does not have throws a plain Error naming the region as written", async () => {
  // A file's path that would end a template literal or run as code in one, entered by a `goto`.
  const path = 'a`${b}"c.tease';
  const result = compileProject([
    { path: "main.tease", source: 'goto "a`\\${b}\\"c.tease"' },
    { path, source: "exit" },
  ]);
  assert.deepEqual(
    result.diagnostics.filter((diagnostic) => diagnostic.severity === "error"),
    [],
  );
  const { module } = generateJavaScript(result.plan!);
  // EVIDENCE: the stage's module exports `program(rt)`, which returns its regions (`programModule`).
  const loaded = (await import(`data:text/javascript,${encodeURIComponent(module)}`)) as {
    default(rt: StubLibrary): { files: readonly ((frame: StubFrame) => void)[] };
  };
  const rt = { load: () => [], fault: () => undefined };
  assert.throws(
    () => loaded.default(rt).files[1]!({ activation: {}, place: 1, slots: [] }),
    (error) =>
      error instanceof Error && error.message === `No resume place 1 in ${path}'s root region.`,
  );
});
