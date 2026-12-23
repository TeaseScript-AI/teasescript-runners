// What the candidate route publishes at a function's places (#2806): every cell of its table
// (`tests/helpers/type-core/function-places.ts`), and every read of a written parameter in its body, in every mode.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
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
import { skipping } from "../../helpers/core-refusals.js";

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

/** The two function-place refusals' words, as their module renders them, each with another wording of it. */
const REWORDED: readonly (readonly [string, string])[] = [
  [
    "a check or a diagnostic at a function's parameter or result without a written type",
    "a check or a diagnostic at an untyped parameter or result of a function",
  ],
  [
    "a diagnostic that depends on an answer taken from a function's transfers",
    "a diagnostic whose answer comes from what a function's transfers carry",
  ],
];

/** A source with its host globals, and whether the route's listings of its gates are published too. */
type Hosted = readonly [source: string, globals: readonly string[], listed?: true];

/**
 * Each source's candidate compile, and where `listed` its gates and screen census, published whole (`JSON`), in a
 * process of its own; with `reword`, the words of `REWORDED` changed in the module that renders them, that module's
 * count of changes beside.
 */
function publishedApart(
  sources: readonly Hosted[],
  reword: boolean,
): { edits: number; out: string[] } {
  const words = new URL(
    "../../../src/type-inference/core/check-result/slice-index.js",
    import.meta.url,
  ).href;
  const compiler = new URL("../../../src/compiler.js", import.meta.url).href;
  const core = new URL("../../../src/type-inference/core/backend.js", import.meta.url).href;
  const backend = new URL("../../../src/type-inference/backend.js", import.meta.url).href;
  const analysis = new URL("../../helpers/type-core-analysis.js", import.meta.url).href;
  const script = `
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
let edits = 0;
if (${reword})
  registerHooks({
    load(url, context, next) {
      const result = next(url, context);
      if (url !== ${JSON.stringify(words)}) return result;
      let source = String(result.source);
      for (const [from, to] of ${JSON.stringify(REWORDED)}) {
        const parts = source.split(JSON.stringify(from));
        edits += parts.length - 1;
        source = parts.join(JSON.stringify(to));
      }
      return { ...result, source };
    },
  });
const { compileSourceWithBackend } = await import(${JSON.stringify(compiler)});
const { CandidateOutsideSlice, CORE_BACKEND, coreGates, coreScreenCensus } = await import(
  ${JSON.stringify(core)}
);
const { TypeAnalysisRefused } = await import(${JSON.stringify(backend)});
const { coreRequest } = await import(${JSON.stringify(analysis)});
const settled = (run) => {
  try {
    return run();
  } catch (error) {
    if (!(error instanceof CandidateOutsideSlice || error instanceof TypeAnalysisRefused)) throw error;
    return { refused: error };
  }
};
const out = JSON.parse(readFileSync(0, "utf8")).map(([source, globals, listed]) => {
  const request = () => coreRequest([{ path: "main.tease", source }], globals);
  return JSON.stringify({
    compiled: settled(() => {
      const { plan, diagnostics } = compileSourceWithBackend(source, { globals }, CORE_BACKEND);
      return { plan, diagnostics };
    }),
    ...(listed
      ? { gates: settled(() => coreGates(request())), census: settled(() => coreScreenCensus(request())) }
      : {}),
  });
});
process.stdout.write(JSON.stringify({ edits, out }));
`;
  const child = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    input: JSON.stringify(sources),
    encoding: "utf8",
    maxBuffer: 1 << 30,
  });
  assert.equal(child.status, 0, child.stderr);
  // EVIDENCE: fixture: the child writes one JSON object of its count and its compiles.
  return JSON.parse(child.stdout) as { edits: number; out: string[] };
}

/**
 * Scripts whose function places the route answers otherwise than the cells: per call, the listing's lift deciding its
 * retry without environments (`pair`); by a check the parameter's value chooses (#2768, accepted record r4-540).
 */
const LISTED: readonly Hosted[] = [
  [
    'function pair(a, b) {\n  return a + b\n}\nsay pair(1, 2)\nsay pair("x", "y")\nexit\n',
    [],
    true,
  ],
  [
    'function announce(old, fresh) {\n  wait 1 ms\n  old = fresh\n  say old, instant\n}\nannounce(0, score)\nannounce("New", badge)\nexit',
    ["score", "badge"],
    true,
  ],
];

// #7231: whether the route answers a refusal per call, over all calls or by a chosen check, and which refusals the
// listings lift, read its reason, never its words, so a wording of its own changes the words alone.
test("the function-place refusals reworded, every cell and row keeps its plan and diagnostics, and the listed scripts their gates and census, only their words changed", () => {
  const sources: Hosted[] = [
    ...[
      ...[CELLS, TRANSFER_CELLS, COMPOSED_CELLS, USE_CELLS, MARK_CELLS].flat(),
      ...PARAMETER_ROWS,
      ...DERIVED_ROWS,
      ...SPELLED_CONTROLS,
    ].map((row): Hosted => [row.source, ["hostValue"]]),
    ...LISTED,
  ];
  const plain = publishedApart(sources, false);
  const reworded = publishedApart(sources, true);
  assert.equal(reworded.edits, REWORDED.length);
  for (const [from, to] of REWORDED)
    assert.ok(
      reworded.out.some((published) => published.includes(to)),
      `no compile shows the rewording of "${from}"`,
    );
  sources.forEach(([source], i) => {
    let back = reworded.out[i]!;
    for (const [from, to] of REWORDED) back = back.split(to).join(from);
    assert.equal(back, plain.out[i], source);
  });
});
