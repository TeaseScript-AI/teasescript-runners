import assert from "node:assert/strict";
import test from "node:test";

import { functionRow, methodRow } from "../../../src/type-inference/checker/built-ins.js";
import type { Row } from "../../../src/type-inference/checker/forms.js";
import { KindTable } from "../../../src/type-inference/checker/kinds.js";
import { type Case, FUNCTION_CASES, kindsOf, METHOD_CASES, refusedBy } from "./built-ins/cases.js";

function holds(rowOf: (name: string) => Row | null, all: readonly Case[]): void {
  const table = new KindTable();
  for (const { name, says, right, gives, wrong, waits } of all) {
    const own = rowOf(name);
    assert.ok(own !== null, `${name} has a row`);
    const inputs = right.map((sides) => kindsOf(table, sides));
    const said = `${name}, ${says}`;
    assert.deepEqual(refusedBy(own, inputs), [], said);
    assert.equal(own.gives(inputs, table), kindsOf(table, gives), said);
    const refused = wrong.inputs.map((sides) => kindsOf(table, sides));
    assert.deepEqual(refusedBy(own, refused), [wrong.at], said);
    assert.equal(own.waits, waits === true, said);
  }
}

test("a built-in function takes, gives and waits as V30 says", () => {
  holds(functionRow, FUNCTION_CASES);
});
test("a method takes, gives and waits as V30 says", () => {
  holds(methodRow, METHOD_CASES);
});
