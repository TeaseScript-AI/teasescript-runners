// pins: a store check's work per mode | line /^\s*\[\d{4,}, \d+\],$/u
// The work a long copied key's store check charges after the analysis (#1605): its growth with the copy chain, and its
// charges in every mode.

import assert from "node:assert/strict";
import test from "node:test";
import { analyseCore } from "../../../src/type-inference/core/answers.js";
import { WorkLedger, type WorkCounter } from "../../../src/type-inference/core/budget.js";
import { storeContracts } from "../../../src/type-inference/core/check-result/check-result.js";
import { inMode } from "../../helpers/type-core-oracles.js";
import { COPY_CHAIN_FAMILIES } from "../../helpers/type-core/families/copy-chains.js";
import {
  type Sized,
  sized,
  type Measured,
  steepCounters,
} from "../../helpers/type-core/type-core-work.js";

/**
 * The work the store checks charge after a family's analysis (`storeContracts`), every unit by counter (apart work
 * too, as #1605 measured it) with the analysis's syntax nodes, in a mode; and the analysis's charged total.
 */
function storeWork(
  { name, request }: Sized,
  reversed: boolean,
  unshared: boolean,
): Measured & { readonly analysis: number } {
  const counts = new Map<WorkCounter, number>();
  let total = 0;
  let analysis = 0;
  const { charge } = WorkLedger.prototype;
  const run = (): void => {
    const answers = analyseCore(request);
    assert.equal(answers.budget.exhausted, null, `${name}: within the allowance`);
    analysis = answers.budget.total;
    counts.set("syntaxNodes", answers.budget.counts.get("syntaxNodes") ?? 0);
    WorkLedger.prototype.charge = function (this: WorkLedger, counter, units = 1) {
      if (counter !== "syntaxNodes") counts.set(counter, (counts.get(counter) ?? 0) + units);
      total += units;
      charge.call(this, counter, units);
    };
    try {
      assert.deepEqual(
        [...storeContracts(answers, request).values()].map((result) => result.state),
        ["complete"],
        name,
      );
    } finally {
      WorkLedger.prototype.charge = charge;
    }
  };
  inMode({ reversed, unshared }, run);
  return { total, counts, analysis };
}

/**
 * #1605: the check's contract at each level of the stored value (its element, its element's element) stands one step
 * below its parent's position (`positions.ts`), never every wrapper's whole path again, so the work the store checks
 * charge after the analysis grows with the chain at k = 16 → 32 (3.38 to 3.76 per doubling on `3d052bf43`). The series
 * to k = 128 and the analysis beside a long key without copies are #1609's evidence, outside CI.
 */
test("a long copied key's store check grows with its copy chain in every mode (#1605)", () => {
  const measure =
    (unshared: boolean) =>
    (at: Sized, reversed: boolean): Measured =>
      storeWork(at, reversed, unshared);
  assert.deepEqual(
    [
      ...steepCounters(COPY_CHAIN_FAMILIES, false, measure(false), [16, 32]),
      ...steepCounters(COPY_CHAIN_FAMILIES, true, measure(true), [16, 32]),
    ],
    [],
  );
});

/**
 * #1605: what a long copied key's store check charges at k = 16 in each mode, with its analysis's charged total: a
 * regression oracle of this construction only, so a level's work charged nowhere shows. The analysis captures the
 * store's contract before its walk (#1526 phase B), so most of the check's work is charged there, the store at the
 * element's (`b.q….f[0] = …`) too since the slice's syntax holds it (#3706).
 */
test("a long copied key's store check charges its positions' work, in every mode (#1605)", () => {
  const measured = COPY_CHAIN_FAMILIES.map((family) => {
    const at = sized(family, 16);
    return [false, true].flatMap((reversed) =>
      [false, true].map((unshared) => {
        const { total, analysis } = storeWork(at, reversed, unshared);
        return [analysis, total];
      }),
    );
  });
  assert.deepEqual(measured, [
    [
      [8355, 56],
      [7441, 56],
      [8355, 56],
      [7441, 56],
    ],
    [
      // (this family and the next: one unit for #4262's copy rule; three for the receiver's admitted type, and the
      // analysis three or four for its warning's words, #5710)
      [9300, 50],
      [8386, 50],
      [9299, 50],
      [8385, 50],
    ],
    [
      [10817, 63],
      [9724, 63],
      [10818, 63],
      [9723, 63],
    ],
  ]);
});
