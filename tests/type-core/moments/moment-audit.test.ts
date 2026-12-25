import assert from "node:assert/strict";
import test from "node:test";

import { DefinitionIndex } from "../../../src/type-inference/core/definitions.js";
import { CoreProgram } from "../../../src/type-inference/core/program.js";
import {
  audit,
  type Audit,
  auditedWalk,
  RULES,
  type StatesOf,
} from "../../helpers/type-core/moment-audit.js";
import {
  MOMENT_ROWS,
  type MomentRow,
  ROW_HOST_VALUES,
} from "../../helpers/type-core/moment-rows.js";
import { coreRequest } from "../../helpers/type-core-analysis.js";

function auditRow({ claim, script, files = {} }: MomentRow, statesOf: StatesOf): Audit {
  const sources = Object.entries({ "main.tease": script, ...files }).map(([path, source]) => ({
    path,
    source,
  }));
  const request = coreRequest(sources, Object.keys(ROW_HOST_VALUES));
  assert.ok(request !== null, `${claim}: does not parse`);
  const program = new CoreProgram(request);
  program.index();
  const definitions = new DefinitionIndex(program);
  return audit(program, definitions, statesOf(program, definitions));
}

test("what the finished walk hands on lacks no value that a live variable holds, on each deciding script", async () => {
  const statesOf = await auditedWalk();
  const audits = MOMENT_ROWS.map((row) => ({ row, ...auditRow(row, statesOf) }));
  assert.deepEqual(
    audits.flatMap(({ row, found }) => found.map((lack) => `${row.claim}: ${lack}`)),
    [],
  );
  const idle = RULES.filter((rule) => audits.every(({ compared }) => compared[rule] === 0));
  assert.deepEqual(idle, [], "rules that held nothing against anything");
});

test("the audit finds what is lost when the walk forgets what a call leaves", async () => {
  const statesOf = await auditedWalk("this.#keep(callee, state, node);\n");
  assert.ok(
    MOMENT_ROWS.some((row) =>
      auditRow(row, statesOf).found.some((lack) => lack.startsWith("left: ")),
    ),
    "the audit found nothing",
  );
});
