import type { InstructionPlan } from "../../src/plan/model.js";
import { planAnalyses } from "../../src/plan/plan-analyses.js";
import type { ProgramFacts, ProgramPlace } from "../../src/plan/program-facts.js";
import { readGeneratedTable } from "../../src/plan/read-program-facts.js";
import { ProgramTable } from "../../src/compiler/javascript/places.js";
import { debugEvents } from "../../src/runtime/chain/debug-events.js";
import { debugMarks } from "../../src/runtime/chain/debug-marks.js";
import { validatedPlanSha256 } from "../../src/runtime/debug/source-sidecar.js";

/** The facts of `plan` as a play reads them. */
export function factsOf(plan: InstructionPlan): ProgramFacts {
  const table = new ProgramTable(plan, validatedPlanSha256(plan)).table(planAnalyses(plan));
  return readGeneratedTable(table).facts;
}

/** The places of a generated table, by their ID, as a play reads them. */
export function placesOf(table: unknown): readonly ProgramPlace[] {
  return readGeneratedTable(table).facts.places;
}

/** The marks, unit rows and event rows of a debug form's table, as a play reads them. */
export function debugRowsOf(given: unknown) {
  const { table, facts, temporaries } = readGeneratedTable(given);
  if (table.debug === undefined) throw new Error("The table is no debug form's.");
  const { marks, units } = debugMarks(facts, temporaries, table.debug);
  const events = debugEvents(facts, facts.rows, table.debug.events).rows;
  return { marks, units, events: events.map(({ ordinary: _, ...row }) => row) };
}
