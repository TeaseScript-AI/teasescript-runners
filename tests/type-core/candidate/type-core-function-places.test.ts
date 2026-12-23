// What the candidate route publishes at a function's places (#2806): every cell of its table
// (`tests/helpers/type-core/function-places.ts`), and every read of a written parameter in its body, in every mode.

import assert from "node:assert/strict";
import baseTest from "node:test";

import type { CompilationResult } from "../../../src/compiler.js";
import { DiagnosticSeverity } from "../../../src/diagnostics.js";
import { CandidateOutsideSlice } from "../../../src/type-inference/core/backend.js";
import { planCheckList } from "../../helpers/plan-checks.js";
import { MODES, inMode } from "../../helpers/type-core-oracles.js";
import { candidate } from "../../helpers/type-core/type-core-candidate-setup.js";
import {
  CELLS,
  type Cell,
  type Shown,
  COMPOSED_CELLS,
  DERIVED_ROWS,
  type DerivedRow,
  MARK_CELLS,
  PARAMETER_ROWS,
  SPELLED_CONTROLS,
  TRANSFER_CELLS,
  USE_CELLS,
} from "../../helpers/type-core/function-places.js";
import { childTest } from "../../helpers/child-bound.js";
import { skipping } from "../../helpers/core-refusals.js";
import {
  differences,
  published,
  type Published,
  VARIANTS,
} from "../../helpers/type-core/rewording/rewording.js";
import { SCRIPTS } from "../../helpers/type-core/rewording/scripts.js";

const test = skipping(baseTest, import.meta.url);

/** A compile's diagnostics with their text and place. */
const shown = (result: CompilationResult) =>
  result.diagnostics.map((d) => ({
    severity: d.severity,
    code: d.code,
    message: d.message,
    at: [d.span.start.offset, d.span.end.offset],
  }));

/** A compile's diagnostics by severity, code and offsets, sorted. */
const spanned = (result: CompilationResult): string[] =>
  result.diagnostics
    .map((d) => JSON.stringify([d.severity, d.code, d.span.start.offset, d.span.end.offset]))
    .sort();

/** A stated diagnostic (`Shown`) as `spanned` writes it, in `source`. */
function placed(source: string, [severity, code, text, holder = text]: Shown): string {
  const start = source.indexOf(holder) + holder.indexOf(text);
  return JSON.stringify([severity, code, start, start + text.length]);
}

/** Whether a plan checks `place`'s type. */
const checks = (plan: NonNullable<CompilationResult["plan"]>, place: string): boolean =>
  planCheckList(plan).some((c) => c.field === "typeCheck" && c.place === place);

/** Fails where a cell's answer in some mode is not its stated outcome (`Outcome`). */
function check(cell: Cell): void {
  const name = `${cell.transfer} / ${cell.place} / ${cell.value}`;
  for (const mode of MODES)
    inMode(mode, () => {
      const at = `${name} (${JSON.stringify(mode)})`;
      const { outcome } = cell;
      if (outcome.kind === "declined") {
        assert.throws(
          () => candidate(cell.source),
          (error: unknown) => error instanceof CandidateOutsideSlice && error.what === outcome.what,
          at,
        );
        return;
      }
      const route = candidate(cell.source);
      switch (outcome.kind) {
        case "stated": {
          const erred = outcome.diagnostics.some(([severity]) => severity === "error");
          assert.equal(route.plan === null, erred, `${at}: ${JSON.stringify(shown(route))}`);
          assert.deepEqual(
            spanned(route),
            outcome.diagnostics.map((d) => placed(cell.source, d)).sort(),
            at,
          );
          if (outcome.checked !== undefined)
            assert.ok(
              checks(route.plan!, outcome.checked),
              `${at}: no check of ${outcome.checked}`,
            );
          break;
        }
        case "warned": {
          assert.notEqual(route.plan, null, at);
          assert.ok(checks(route.plan!, outcome.checked), `${at}: no check of ${outcome.checked}`);
          const start = cell.source.indexOf(outcome.value);
          const warning = {
            severity: DiagnosticSeverity.Warning,
            code: "TSV041",
            message: outcome.message,
            at: [start, start + outcome.value.length],
          };
          assert.deepEqual(shown(route), [warning], at);
          break;
        }
        case "unchecked":
          assert.notEqual(route.plan, null, at);
          assert.deepEqual(shown(route), [], at);
          assert.ok(!checks(route.plan!, outcome.place), `${at}: a check of ${outcome.place}`);
          break;
        case "worded": {
          assert.equal(route.plan, null, at);
          const start = cell.source.indexOf(outcome.at);
          assert.deepEqual(
            shown(route),
            [
              {
                severity: DiagnosticSeverity.Error,
                code: "TSV041",
                message: outcome.message,
                at: [start, start + outcome.at.length],
              },
            ],
            at,
          );
          break;
        }
        case "r8":
          assert.notEqual(route.plan, null, at);
          assert.deepEqual(shown(route), [], at);
          break;
        case "plan only":
          assert.notEqual(route.plan, null, at);
          assert.deepEqual(
            shown(route).filter((d) => d.severity === DiagnosticSeverity.Error),
            [],
            at,
          );
          break;
      }
    });
}

test("each cell of the publication table at a function's places", () => {
  for (const cell of CELLS) check(cell);
});

test("an error at a function's argument, default, returned value or end has its stated code and place, and a reworded one its sentence, whatever the value", () => {
  for (const cell of TRANSFER_CELLS) check(cell);
});

test("a composed value at a written transfer: fits, unknown with its warning, depends with its kept check", () => {
  for (const cell of COMPOSED_CELLS) check(cell);
});

test("a use of an untyped parameter's value that each call takes plans over all calls", () => {
  for (const cell of USE_CELLS) check(cell);
});

test("the untyped-parameter mark stops at a written type: a written place fed from an untyped parameter", () => {
  for (const cell of MARK_CELLS) check(cell);
});

test("a written parameter's read in its body is answered by its written type as far as it spells, else by its calls", () => {
  for (const row of PARAMETER_ROWS) {
    const name = `${row.form} / ${row.transfer} / ${row.use}`;
    const start = row.source.indexOf(row.read, row.source.indexOf(") {\n"));
    const at = [start, start + row.read.length];
    // (where the transfers answer the read, the stated error at it, or none)
    const stated =
      row.route !== "today"
        ? row.route
        : row.today === null
          ? null
          : { severity: "error", ...row.today };
    for (const mode of MODES)
      inMode(mode, () => {
        const where = `${name} (${JSON.stringify(mode)})`;
        const route = candidate(row.source);
        if (stated === null) {
          assert.notEqual(route.plan, null, where);
          assert.deepEqual(shown(route), [], where);
          return;
        }
        const { severity, ...diagnostic } = stated;
        const error = severity === "error";
        assert.equal(route.plan === null, error, where);
        assert.deepEqual(
          shown(route),
          [
            {
              severity: error ? DiagnosticSeverity.Error : DiagnosticSeverity.Warning,
              ...diagnostic,
              at,
            },
          ],
          where,
        );
        if (!error && row.use === "written store")
          assert.match(
            JSON.stringify(route.plan),
            /"typeCheck":\{"type":\{"kind":"integer"\}/,
            where,
          );
      });
  }
});

test("a diagnostic the route takes from a function's transfers is V30's over all calls, or declines where that answer cannot stand in; on a spelled part it is published", () => {
  const check = (row: DerivedRow) => {
    for (const mode of MODES)
      inMode(mode, () => {
        const at = `${row.form} / ${row.use} (${JSON.stringify(mode)})`;
        const { declined } = row;
        if (declined !== null) {
          assert.throws(
            () => candidate(row.source),
            (error: unknown) => error instanceof CandidateOutsideSlice && error.what === declined,
            at,
          );
          return;
        }
        const route = candidate(row.source);
        assert.deepEqual(
          route.diagnostics.map((d) => `${d.code}:${d.severity}`).sort(),
          [...row.published].sort(),
          at,
        );
      });
  };
  for (const row of DERIVED_ROWS) check(row);
  for (const row of SPELLED_CONTROLS) check(row);
});

let asBuilt: Promise<readonly Published[]> | undefined;

for (const variant of VARIANTS)
  childTest(
    `with the compiler's messages reworded (${variant}) every script keeps its plan, codes and places, but as listed (#7231, #8077)`,
    async () => {
      const built = await (asBuilt ??= published(null, SCRIPTS));
      const reworded = await published(variant, SCRIPTS);
      const found = SCRIPTS.map(({ files }, i) => ({
        files,
        differs: differences(built[i]!, reworded[i]!),
      })).filter(({ differs }) => differs.length > 0);
      const listed = SCRIPTS.flatMap(({ files, held }) => {
        const differs = held?.[variant];
        return differs === undefined ? [] : [{ files, differs }];
      });
      assert.deepEqual(
        found,
        listed,
        "a decision reads a message's words, a check's label or an object's identity: carry the fact in a field; " +
          "a listed script that no longer differs loses its `held` entry (tests/helpers/type-core/rewording/scripts.ts)",
      );
    },
    2,
  );
