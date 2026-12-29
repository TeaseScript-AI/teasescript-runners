import assert from "node:assert/strict";
import test from "node:test";

import { compileSourceWithBackend } from "../../src/compiler.js";
import { CandidateOutsideSlice, CORE_BACKEND } from "../../src/type-inference/core/backend.js";
import { CARRIER_ROLES, operandsOf } from "../../src/type-inference/core/carriers.js";
import { withConsumerOrder } from "../../src/type-inference/core/consumers.js";
import { CoreProgram } from "../../src/type-inference/core/program.js";
import { withSolverSeam } from "../../src/type-inference/core/solver.js";
import { compactAnalysis, coreRequest } from "../helpers/type-core-analysis.js";
import { syntaxOf } from "../helpers/type-core/derived/type-core-derived.js";
import { derive } from "../helpers/type-core/derived/type-core-derived-checks.js";
import { cellSites, cellStopAsDerived } from "../helpers/type-core/derived/cell-stops.js";
import { reservedAsWritten } from "../helpers/type-core/derived/reserved-written.js";
import {
  evaluate,
  type PredictedRun,
} from "../helpers/type-core/derived/type-core-derived-runs.js";
import { recordDifferences, recordOf } from "../helpers/type-core-records.js";
import {
  assignments,
  derivedContent,
  derivedStores,
  plannedContent,
  plannedStores,
  runGlobals,
} from "../helpers/type-core-route.js";
import { COMPOSITIONS, roleClasses, ROLES } from "../helpers/type-core/type-core-roles.js";
import { recordsOf, shapesOf } from "../helpers/type-core/type-core-rule.js";

/*
 * The role matrix (S6-CARRIERS revision 5), beside the floor. Its purpose is the carrier table (`CARRIER_ROLES`):
 * every role it lists takes its role at each placement of the data and owes the rule function's records there, and a
 * shape the candidate route takes plans the checked stores its record derives and runs as derived under every host
 * value; the others report the route's reason. The floor leaves to this test the shapes it holds as they
 * are. The placements: inside a literal operand, the whole operand, the operation's own read, a member's receiver
 * (`type-core-roles.ts` holds the table and the compositions). Each placement is a class of the rule function
 * (`type-core-rule.ts`), its shapes each named and inline, without and with a later store, compared exactly in both
 * orders; a placement a role cannot have names why. A role the table gains without its row fails here.
 */

/**
 * #4461: `values` loses a dict literal's cell, which is checked as the literal is built (V30 §12 and §40), where the
 * derived runs check the read whole: a failure's code alone is compared, its site in the dict test's row.
 */
function codeOnly(shape: { readonly name: string }, run: PredictedRun): PredictedRun {
  if (!shape.name.startsWith("projection/dict values/") || run.failure === null) return run;
  return { ...run, failure: run.failure.split("@")[0]! };
}

/**
 * r4-509: a misfit beside the value that decides its literal cell stops with TSR058 at its own place as the literal is
 * built (V30 §12), nothing said, where the derived runs take it further: a host `null` before an `otherwise`, which
 * would replace it, and a host value that is no text in a button's `text:`, which the ask would show or refuse.
 */
function stopAtCell(
  shape: { readonly name: string; readonly source: string },
  inputs: Readonly<Record<string, unknown>>,
  derived: PredictedRun,
): PredictedRun {
  const value = inputs["hostValue"];
  const stops =
    (shape.name.startsWith("otherwise/operand/literal operand/") &&
      value === null &&
      derived.status === "halted") ||
    (/^choice\/option (element )?text\/literal operand\//.test(shape.name) &&
      typeof value !== "string");
  if (!stops) return derived;
  const operand = /\[[^[\]]*, (hostValue|parcel)\]\[1\]/.exec(shape.source);
  assert.ok(operand !== null, `${shape.name}: its literal operand`);
  const start = operand.index + operand[0].lastIndexOf(operand[1]!);
  return {
    ...derived,
    status: "failed",
    failure: `TSR058@${start}:${start + operand[1]!.length}`,
    said: [],
  };
}

/**
 * #4551 (ruling 138457): a cell reserved beside the shape's known whole number is checked as an integer as its literal
 * is built, before any other effect of the shape, so a host value that is no whole number stops there with TSR058,
 * nothing said, where the twin's derived run goes on.
 */
function misfitAtCell(
  cells: readonly string[],
  inputs: Readonly<Record<string, unknown>>,
  derived: PredictedRun,
): PredictedRun {
  const value = inputs["hostValue"];
  if (cells.length === 0 || (typeof value === "number" && Number.isInteger(value))) return derived;
  assert.equal(cells.length, 1, "one reserved cell");
  return { ...derived, status: "failed", failure: `TSR058@${cells[0]!}`, said: [] };
}

test("every carrier role's placements owe the rule function's complete C1, C9 and C10 records, in both orders", (t) => {
  assert.deepEqual(Object.keys(ROLES).sort(), [...CARRIER_ROLES].sort());
  const { classes, none } = roleClasses();
  const all = shapesOf(classes);
  const wrong: string[] = [];
  const outside = new Map<string, number>();
  let routed = 0;
  let verified = 0;
  for (const shape of all) {
    // (the shape takes its role: a carrier of its program has that operand); the request serves every
    // analysis of the shape below
    const request = coreRequest([{ path: "main.tease", source: shape.source }]);
    assert.ok(request !== null, shape.name);
    const program = new CoreProgram(request);
    program.index();
    if (
      ![...program.projOf.keys(), ...program.opOf.keys()].some((value) =>
        operandsOf(program, value).some((operand) => operand.role === shape.carrier),
      )
    )
      wrong.push(`${shape.name}: no carrier of its program has the role`);
    const { compared: actual, record } = recordsOf(request);
    if (JSON.stringify(actual) !== JSON.stringify(shape.expected))
      wrong.push(
        `${shape.name}: ${JSON.stringify(actual)}, the rule owes ${JSON.stringify(shape.expected)}`,
      );
    // the plan and its runs where the candidate route takes the shape, derived from its record
    let plan;
    try {
      plan = compileSourceWithBackend(shape.source, { globals: ["hostValue"] }, CORE_BACKEND).plan;
    } catch (error) {
      if (!(error instanceof CandidateOutsideSlice)) throw error;
      const what = error.what.replace(/^this /, "");
      outside.set(what, (outside.get(what) ?? 0) + 1);
      continue;
    }
    routed += 1;
    try {
      assert.ok(plan !== null, shape.name);
      // (#4551, ruling 138457: a reserved cell's plan and runs as its written twin's, a misfit stopping at the cell)
      const twin = reservedAsWritten(request);
      const syntax = syntaxOf(twin === null ? shape.source : twin.written.files[0]!.source);
      const { stores, content } = derive(
        syntax,
        twin === null ? record : recordsOf(twin.written).record,
      );
      assert.deepEqual(
        plannedContent(plan, shape.source),
        derivedContent(content, shape.source),
        `${shape.name}: S7 content`,
      );
      assert.deepEqual(
        plannedStores(plan),
        derivedStores(stores),
        `${shape.name}: the checked stores`,
      );
      const cells = cellSites(plan);
      for (const inputs of assignments(["hostValue"])) {
        const derived = evaluate(syntax, stores, inputs, false, content).run;
        const ran = runGlobals(plan, inputs);
        assert.deepEqual(
          codeOnly(shape, cellStopAsDerived(ran, derived, plan, cells)),
          codeOnly(
            shape,
            // (a reserved cell stops a host `null` too, as it stops any value that is no whole number)
            twin === null
              ? stopAtCell(shape, inputs, derived)
              : misfitAtCell(twin.cells, inputs, derived),
          ),
          `${shape.name} with ${JSON.stringify(inputs)}`,
        );
      }
      verified += 1;
    } catch (error) {
      wrong.push(`${shape.name}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  t.diagnostic(
    `${all.length} shapes in ${classes.length} role placements compared exactly, ` +
      `${routed} on the candidate route, ${verified} plan-and-run comparisons completed; outside the slice ` +
      `(later port steps; the records only): ${[...outside].map(([what, count]) => `${what} ${count}`).join(", ")}; ` +
      `no shape: ${none.join("; ")}`,
  );
  assert.deepEqual(wrong, [], wrong.join("\n"));
});

/**
 * long-comment -- the records each role-matrix composition owes, which its generated source cannot show
 * The role matrix's compositions (S6-CARRIERS), as exact records in both orders: seven of the eight choice
 * regressions (inline data a published choice selects owes the store's boundary at the host value, beside C13's warning
 * where it is a button's value, an unselected property none), a carrier of a carrier and a carrier inside a literal inside a carrier (inline and named), inline and
 * named data in one selected collection (the named data's C1 at the selecting expression, the inline data's boundary
 * alone) and inline data or a host member beside an own read's named data (the merged
 * item's C1 at the store's value, the member's own place's at its read), a choice over a held list (the
 * record boundary beside C1), a union holding a reference across two carriers (a list or the speaker from an
 * unrestricted dict's values; opaque by dispatch, checked at its consumer), and nullable root and inner receivers of a
 * member (beside each receiver's C5 check). The eighth, plain options (`askChoice 1, hostValue`), and the mixed
 * selected-value and absent-value-text lists in both element orders are the cells test's.
 */
test("the role matrix's compositions give their exact records, in both orders", () => {
  for (const [name, source, text] of COMPOSITIONS) {
    const request = coreRequest([{ path: "main.tease", source: `${source}exit\n` }]);
    assert.ok(request !== null, name);
    const expected = recordOf(text);
    const forward = compactAnalysis(request);
    const reversed = withSolverSeam({ reverseWorklist: true }, () =>
      withConsumerOrder(
        (list) => [...list].reverse(),
        () => compactAnalysis(request),
      ),
    );
    assert.deepEqual(recordDifferences(expected, forward), [], name);
    assert.deepEqual(recordDifferences(expected, reversed), [], `${name} reversed`);
  }
});
