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

const AUDITED: readonly MomentRow[] = [
  // (its mode is an object and a text, both written by the parser over the one word, so that no `let` can name either)
  { claim: "a message with a mode", script: `say bubble "x"\nexit`, got: {} },
  ...MOMENT_ROWS,
];

test("the finished walk hands on every value that a live variable holds, and finds nothing else when it runs on, on each deciding script", async () => {
  const statesOf = await auditedWalk();
  const audits = AUDITED.map((row) => ({ row, ...auditRow(row, statesOf) }));
  assert.deepEqual(
    audits.flatMap(({ row, found }) => found.map((lack) => `${row.claim}: ${lack}`)),
    [],
  );
  const idle = RULES.filter((rule) => audits.every(({ compared }) => compared[rule] === 0));
  assert.deepEqual(idle, [], "rules that held nothing against anything");
});

for (const [rule, fault, line] of [
  ["left", "the walk forgets what a call leaves", "this.#keep(callee, state, node);\n"],
  [
    "again",
    "a value is read before one of its own node that it asks for",
    "if (unread.has(value))\n                this.#read(value, state, node, unread);\n",
  ],
] as const)
  test(`the audit finds what is lost when ${fault}`, async () => {
    const statesOf = await auditedWalk(line);
    assert.ok(
      AUDITED.some((row) =>
        auditRow(row, statesOf).found.some((lack) => lack.startsWith(`${rule}: `)),
      ),
      "the audit found nothing",
    );
  });
