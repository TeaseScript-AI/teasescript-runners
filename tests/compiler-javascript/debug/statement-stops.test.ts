import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileProject } from "../../../src/compiler.js";
import { generateJavaScript } from "../../../src/compiler/javascript/generate.js";
import type { InstructionPlan } from "../../../src/plan/model.js";
import { playTrace, type PlayTrace } from "../../helpers/expected-play/trace.js";
import { CASES, type StopCase, TIMED } from "./statement-stops.cases.js";
import { steppedBuild, type StopPolicy } from "./stepped.js";
import { skipping } from "../../helpers/core-refusals.js";
import { debugRowsOf } from "../../helpers/plan-facts.js";

const test = skipping(baseTest, import.meta.url);

// The debug form's stops and continues (`generateJavaScript`'s `form: "debug"`, #4082) over the cases of
// `statement-stops.cases.ts`: each played on the release form, and on the debug form without the capability, with one
// that never stops, and with one that stops at every mark and goes on at once.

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
 * The play of `plan` in one form: its stops, and its library calls but in the debug play without `d` (`steppedBuild`).
 */
async function played(plan: InstructionPlan, row: StopCase, policy: StopPolicy | null) {
  const { build, stops, calls } = await steppedBuild(plan, policy, policy !== "absent");
  const trace = playTrace({
    build,
    fresh: { seed: 7, globals: {} },
    operations: row.operations ?? TIMED,
  });
  return { trace, stops, calls };
}

/** The texts the play's says showed, in order. */
function says(trace: PlayTrace): unknown[] {
  return trace.operations.flatMap(({ events }) =>
    (Array.isArray(events) ? events : []).flatMap((event) =>
      typeof event === "object" && event !== null && !Array.isArray(event) && event.kind === "say"
        ? [event.text]
        : [],
    ),
  );
}

/** The mark a recorded call asks about (`steppedBuild`), or `null` for a library call. */
const askOf = (call: unknown): number | null =>
  Array.isArray(call) && call[0] === "ask" && typeof call[1] === "number" ? call[1] : null;

/** Whether a recorded call is one of `steppedBuild`'s markers: `name`, or an ask, a unit row's, an entry or a load. */
const marker = (call: unknown, ...names: readonly string[]): boolean =>
  Array.isArray(call) &&
  (names.length === 0 ? ["ask", "unit", "enter", "load"] : names).includes(String(call[0]));

/** The library calls of a recorded list, without its asks, its unit rows', entries and loads. */
const libraryCalls = (calls: readonly unknown[]): unknown[] =>
  calls.filter((call) => !marker(call));

/** Each entry of a region loads its frame once, first, and nothing else loads one. */
function oneLoadPerEntry(calls: readonly unknown[], play: string): void {
  calls.forEach((call, at) => {
    if (marker(call, "enter"))
      assert.ok(marker(calls[at + 1], "load"), `${play}: an entry at ${at} loads no frame`);
    if (marker(call, "load"))
      assert.ok(marker(calls[at - 1], "enter"), `${play}: a load at ${at} is no entry's`);
  });
}

/** The source text of each mark in `stops`, from its span in the file whose instructions hold it. */
function stopTexts(
  plan: InstructionPlan,
  files: Readonly<Record<string, string>>,
  stops: readonly number[],
) {
  const { marks } = debugRowsOf(generateJavaScript(plan, { form: "debug" }).table);
  return stops.map((mark) => {
    const { instruction, span } = marks[mark]!;
    const file = plan.files.find(
      (each) => instruction >= each.startInstruction && instruction < each.endInstruction,
    )!;
    return files[file.path]!.slice(span.so, span.eo);
  });
}

for (const [name, row] of Object.entries(CASES))
  test(`${name}: stops in its stated order and plays as the release form`, async () => {
    const plan = compiled(row.files);
    const release = await played(plan, row, null);
    assert.deepEqual(says(release.trace), row.says);
    assert.equal(release.trace.ending, row.ending);
    oneLoadPerEntry(release.calls, "release");
    let visits: number[] | null = null;
    for (const policy of ["absent", "never", "every"] as const) {
      const debug = await played(plan, row, policy);
      assert.deepEqual(debug.trace, release.trace, policy);
      if (policy === "absent") continue;
      // Each visit of a mark asks once: the asks are the stated stops, in order, and with every mark each one stops.
      const asks = debug.calls.map(askOf).filter((mark) => mark !== null);
      if (visits === null) assert.deepEqual(stopTexts(plan, row.files, asks), row.stops, policy);
      else assert.deepEqual(asks, visits, policy);
      visits = asks;
      assert.deepEqual(debug.stops, policy === "every" ? asks : [], policy);
      // The release play's library calls, one load per region entry, and no boundary's check right after an ask.
      oneLoadPerEntry(debug.calls, policy);
      assert.deepEqual(libraryCalls(debug.calls), libraryCalls(release.calls), policy);
      debug.calls.forEach((call, at) => {
        if (askOf(call) === null) return;
        const next = debug.calls[at + 1];
        assert.ok(
          !Array.isArray(next) || !["due", "releaseHandoff"].includes(String(next[0])),
          `${policy}: ${JSON.stringify(next)} after ${JSON.stringify(call)}`,
        );
      });
    }
  });
