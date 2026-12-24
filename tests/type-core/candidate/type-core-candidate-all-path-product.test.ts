import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { compileSourceWithBackend } from "../../../src/compiler.js";
import { analyseCore } from "../../../src/type-inference/core/answers.js";
import { CandidateOutsideSlice, CORE_BACKEND } from "../../../src/type-inference/core/backend.js";
import { SliceIndex } from "../../../src/type-inference/core/check-result/slice-index.js";
import { planCheckList } from "../../helpers/plan-checks.js";
import { sampled } from "../../helpers/sweep.js";
import { coreRequest } from "../../helpers/type-core-analysis.js";
import { runGlobals } from "../../helpers/type-core-route.js";
import {
  judge,
  productCases,
  type Compiled,
  type ProductCase,
  type Verdict,
} from "../../helpers/type-core/all-path-product.js";

/**
 * The rows the route does not answer as V30 says, each with its issue or ruling and the route's answer in a few words
 * (`judge`'s summary). The fixture's manifest says how they were made.
 */
const HELD: Readonly<Record<string, readonly [string, string]>> = JSON.parse(
  readFileSync(
    new URL("../../../../tests/fixtures/type-core/all-path-product-held.json", import.meta.url),
    "utf8",
  ),
);

const GLOBALS = ["raw", "rawPick", "hostValue"];

function compiled(source: string): Compiled {
  try {
    return {
      result: compileSourceWithBackend(source, { globals: GLOBALS }, CORE_BACKEND),
      refusal: null,
    };
  } catch (error) {
    if (error instanceof CandidateOutsideSlice) return { result: null, refusal: error.what };
    throw error;
  }
}

/**
 * #4551: whether the analysis reserves any literal cell of the source (a row holds one host value's literal), which is
 * then checked as its literal is built: the read takes a checked value (V30 §12), so the row plays whatever the model
 * states, a misfit stopping at the cell.
 */
function reserves(source: string): boolean {
  const request = coreRequest([{ path: "main.tease", source }], GLOBALS);
  if (request === null) return false;
  // (with the index the candidate route gives the analysis, where literal cells may be reserved)
  const index = new SliceIndex(request.files.map((file) => file.program));
  return analyseCore(request, true, 0, undefined, true, index).reservesCells;
}

const verdictOf = (c: ProductCase): Verdict =>
  judge(
    c,
    compiled(c.source),
    (plan, line) =>
      planCheckList(plan)
        .filter((check) => check.line === line)
        .map((check) => check.type ?? check.place ?? ""),
    (plan, globals) => {
      const run = runGlobals(plan, globals);
      return {
        halted: run.status === "halted",
        said: run.said.map((s) => s.text),
        failure: run.failure,
      };
    },
  );

/** What a row's verdict leaves wrong against its held answer, or against V30 where none holds; `null` where nothing. */
function wrongOf(
  c: ProductCase,
  verdict: Verdict,
  held: readonly [string, string] | undefined,
): string | null {
  if (verdict.through) return `${c.name}: lets a value through`;
  if (reserves(c.source))
    return verdict.summary === "plan unchecked"
      ? null
      : `${c.name}: ${verdict.summary}, stated plan unchecked (its cell reserved, #4551)`;
  if (held !== undefined ? verdict.summary === held[1] : verdict.meets) return null;
  return `${c.name}: ${verdict.summary}, stated ${held === undefined ? c.expected.kind : `${held[1]} (${held[0]})`}`;
}

/**
 * #4440's product (`all-path-product.ts`): each sampled source of each family at each location, compiled on the
 * candidate route and played on its stated inputs, answers as V30 says (its model's answer, stated before any run), or,
 * where the route holds a row at the base's answer by an issue or a ruling, as the base answers it. No source lets a
 * value through that a run stops at the read.
 */
test("a proof on every way into a read answers as V30 says over the generated product of producers, ways and paths, and a held row as at the base (#4440, #4424, #4255)", () => {
  const cases = productCases();
  const names = new Set(cases.map((c) => c.name));
  // (a renamed case would leave its held answer unasked; every row a ruling holds has one)
  assert.deepEqual(
    Object.keys(HELD).filter((name) => !names.has(name)),
    [],
  );
  assert.deepEqual(
    cases
      .filter((c) => c.expected.kind === "base" && HELD[c.name] === undefined)
      .map((c) => c.name),
    [],
  );
  const lists = new Map<string, ProductCase[]>();
  for (const c of cases) {
    const list = `${c.family} | ${c.name.split(" | ")[1]}`;
    lists.set(list, [...(lists.get(list) ?? []), c]);
  }
  const wrong: string[] = [];
  let asked = 0;
  // (a row #5318 made answer as V30 says, asked in every run: its earlier hold is refused, #5517)
  const outgrown =
    "two producers in a row | property | join E number | loop exit E number, leaving | straight";
  let refused = false;
  for (const list of lists.values())
    for (const c of new Set([...sampled(list), ...list.filter((each) => each.name === outgrown)])) {
      asked += 1;
      const verdict = verdictOf(c);
      const failure = wrongOf(c, verdict, HELD[c.name]);
      if (failure !== null) wrong.push(failure);
      if (c.name === outgrown) refused = wrongOf(c, verdict, ["#4108", "plan checked"]) !== null;
    }
  assert.deepEqual(wrong, []);
  assert.ok(asked > 250, `${asked} sources asked`);
  assert.ok(refused);
});
