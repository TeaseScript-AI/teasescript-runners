// Where the route refuses a value alone in a context, it refuses the command at the same site with the same text: split
// from type-core-declared-positions.test.ts for its time (#7283).

import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileProjectWithBackend } from "../../src/compiler.js";
import { CandidateOutsideSlice, CORE_BACKEND } from "../../src/type-inference/core/backend.js";
import { HELD_MODES } from "../helpers/type-core-held-host.js";
import { CONTEXTS, type Sample } from "../helpers/type-core/declared-samples.js";
import { filesOf } from "../helpers/type-core/row-templates.js";
import { TABLE_REFUSAL, refusalOf, inContext, IN_CONTEXTS } from "./declared-positions-samples.js";
import { skipping } from "../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

test("where the route refuses a value alone in a context, it refuses the command at the same site with the same text", () => {
  const refusal = (
    row: Sample["row"],
    source: string,
    mode: (typeof HELD_MODES)[number],
  ): string | null => {
    try {
      mode.run(() =>
        compileProjectWithBackend(filesOf(row, source), { globals: ["hostValue"] }, CORE_BACKEND),
      );
      return null;
    } catch (error) {
      if (!(error instanceof CandidateOutsideSlice)) throw error;
      return `${error.what}: ${source.slice(error.site.start, error.site.end)}`;
    }
  };
  let refused = 0;
  // (the positions share their sampled values: a source of a value alone is compiled once in each mode)
  const alones = new Map<string, string | null>();
  const refusalAlone = (
    row: Sample["row"],
    source: string,
    mode: (typeof HELD_MODES)[number],
  ): string | null => {
    const key = `${mode.name} ${JSON.stringify(filesOf(row, source))}`;
    const known = alones.get(key);
    if (known !== undefined) return known;
    const given = refusal(row, source, mode);
    alones.set(key, given);
    return given;
  };
  // (a command's operand: the readers of a unit's amount and of a built-in's argument run first, `judge`)
  for (const sample of IN_CONTEXTS.filter((each) => refusalOf(each.row)[0] === TABLE_REFUSAL))
    for (const context of Object.keys(CONTEXTS))
      for (const mode of HELD_MODES) {
        const alone = refusalAlone(
          sample.row,
          inContext(sample, `let v = ${sample.value}`, context),
          mode,
        );
        if (alone === null) continue;
        refused += 1;
        assert.equal(
          refusal(sample.row, inContext(sample, sample.command, context), mode),
          alone,
          `${sample.command} ${context}`,
        );
      }
  // (the date's conversion where the host global is null: its default is only null there)
  assert.ok(refused > 0);
});
