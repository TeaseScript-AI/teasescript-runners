// The per-call region's walks charged step by step (#4831): each walk the issue names visits a collection of the
// witness's width, and every element it visits costs the compile's ledger its units as it is taken.

import assert from "node:assert/strict";
import test from "node:test";

import { analysed } from "../../helpers/type-core/region-requests.js";
import { WITNESSES } from "../../helpers/type-core/region-witnesses.js";

test("each element a witness's walk visits costs the region its units (#4831)", () => {
  const units = (source: string): number => {
    const { result, root } = analysed(source);
    assert.ok(!(result instanceof Error) && result.plan !== null, String(result));
    const counts = root.work.counts();
    return (counts.get("regionSteps") ?? 0) + (counts.get("regionWork") ?? 0);
  };
  for (const [name, { source, added }] of Object.entries(WITNESSES)) {
    const more = units(source(16)) - units(source(8));
    assert.ok(more >= added, `${name}: ${more} < ${added}`);
  }
});
