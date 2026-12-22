// A direct use of a parameter without a written type, judged per call (#2686, ADR 0021 rule 1.5): each generated row
// (`direct-requirements.ts`) in every held mode, against its recorded answer. A plan has its runs (V30's or frozen) and
// V30's warning at the use; a refusal of a row V30 plans is outside the closed lists. A V30 error row errs, or plans
// with the answer over all calls, its warning and check, the error #2720's (#3856, #4491 after `exit`, in flow rows).

import assert from "node:assert/strict";
import test from "node:test";

import {
  ACTUALS,
  DEFAULTS,
  directRows,
  flowRows,
  guardRows,
  jointRows,
  repairRows,
  type Row,
  storeRows,
} from "../../helpers/type-core/direct-requirements.js";
import { check, frozenPlays, visited } from "../../helpers/type-core/per-call-route.js";

/**
 * The route's answer to each row of the direct family, by owner, then by default and whether the second call is live
 * (a line each), then by the first call's actual (a group each) and the second's (a character each), in `ACTUALS`'
 * order; `.` where no row exists. A row's shape and binding never change it. `p` a plan, `e` errors, `A`, `B` the
 * function-place refusals by their sentence, `s` another refusal (`per-call-route.ts`).
 */
const DIRECT_ANSWERS: Readonly<Record<string, readonly string[]>> = {
  condition: [
    "ppppp. ppppp. ppppp. ppppp. ppppp. ......", // default none, live
    "ppppp. eeeee. eeeee. eeeee. ppppp. ......", // default none, dead
    "pppppp pppppp pppppp pppppp pppppp pppppp", // default fit, live
    "pppppp eeeeee eeeeee eeeeee pppppp pppppp", // default fit, dead
    "pppppp pppppp pppppp pppppp pppppp pppppp", // default bad, live
    "pppppp eeeeee eeeeee eeeeee pppppp eeeeee", // default bad, dead
    "pppppp pppppp pppppp pppppp pppppp pppppp", // default number, live
    "pppppp eeeeee eeeeee eeeeee pppppp eeeeee", // default number, dead
  ],
  count: [
    "ppppp. ppppp. ppppp. ppppp. ppppp. ......",
    "ppppp. eeeee. eeeee. eeeee. ppppp. ......",
    "pppppp pppppp pppppp pppppp pppppp pppppp",
    "pppppp eeeeee eeeeee eeeeee pppppp pppppp",
    "pppppp pppppp pppppp pppppp pppppp pppppp",
    "pppppp eeeeee eeeeee eeeeee pppppp eeeeee",
    "pppppp pppppp pppppp pppppp pppppp pppppp",
    "pppppp eeeeee eeeeee eeeeee pppppp eeeeee",
  ],
  subtract: [
    "ppppp. ppppp. ppppp. ppppp. ppppp. ......",
    "ppppp. eeeee. eeeee. ppppp. ppppp. ......",
    "pppppp pppppp pppppp pppppp pppppp pppppp",
    "pppppp eeeeee eeeeee pppppp pppppp pppppp",
    "pppppp pppppp pppppp pppppp pppppp pppppp",
    "pppppp eeeeee eeeeee pppppp pppppp eeeeee",
    "pppppp pppppp pppppp pppppp pppppp pppppp",
    "pppppp eeeeee eeeeee pppppp pppppp pppppp",
  ],
  "written-local": [
    "ppppp. ppppp. ppppp. ppppp. ppppp. ......",
    "ppppp. eeeee. eeeee. eeeee. ppppp. ......",
    "pppppp pppppp pppppp pppppp pppppp pppppp",
    "pppppp eeeeee eeeeee eeeeee pppppp pppppp",
    "pppppp pppppp pppppp pppppp pppppp pppppp",
    "pppppp eeeeee eeeeee eeeeee pppppp eeeeee",
    "pppppp pppppp pppppp pppppp pppppp pppppp",
    "pppppp eeeeee eeeeee eeeeee pppppp eeeeee",
  ],
  "written-result": [
    "ppppp. ppppp. ppppp. ppppp. ppppp. ......",
    "ppppp. eeeee. eeeee. eeeee. ppppp. ......",
    "pppppp pppppp pppppp pppppp pppppp pppppp",
    "pppppp eeeeee eeeeee eeeeee pppppp pppppp",
    "pppppp pppppp pppppp pppppp pppppp pppppp",
    "pppppp eeeeee eeeeee eeeeee pppppp eeeeee",
    "pppppp pppppp pppppp pppppp pppppp pppppp",
    "pppppp eeeeee eeeeee eeeeee pppppp eeeeee",
  ],
};

/** The route's answer to each row of the other families, in their order, as `DIRECT_ANSWERS` writes it. */
const ANSWERS: Readonly<Record<string, string>> = {
  joint: [
    "pppppppppepepepepppppppppepepepepppppppp",
    "pepepepepppppppppepepepepepepepepppppppp",
    "pppppppppepepepepppppppppepepepepppppppp",
    "pepepepepepepepepepepepepepepepepppppppp",
    "pppppppppppppppppppppppppppppppppppppppp",
    "pppppppppepepepepppppppppepepepepppppppp",
    "pepepepepepepepepepepepepepepepepppppppp",
    "pppppppppepepepepppppppppepepepepppppppp",
    "pepepepepepepepepepepepepepepepepppppppp",
    "pppppppppppppppppppppppppppppppppppppppp",
  ].join(""),
  guard: [
    "pppppppppppppppppppppppppppppppp",
    "pppppppppppppppppepepepepppppppp",
    "pppppppppepepepepppppppppppppppp",
    "pppppppppepepepepepepepepppppppp",
    "pppppppppepepepepepepepepppppppp",
  ].join(""),
  stores: "pppeeeppppppppppppeeepppeeepppeppppppppeeepppepppppppepppeppp",
  repairs: [
    // the peers, by operator, the right order then the left, each peer kind as `PEERS` lists them
    "pppeepppppppeepppp",
    "ppeeepppeppeeepppe",
    "ppeeepppeppeeepppe",
    "ppeeepppeppeeepppe",
    "ppeeeeepeppeeeeepe",
    "pppeepppepppeepppe",
    "pppeepppepppeepppe",
    "pppeepppepppeepppe",
    "pppeepppepppeepppe",
    // the actuals, the cache's rows, the interpolating string and the compound peer
    "pppppppppppppppppp",
    "pppppppppppepeeepp",
  ].join(""),
  flow: "ppppppppppppppppppppppppppppppppppppppBp",
};

const directAnswer = (row: Row): string => {
  const [owner, , , defaulted, first, second, live] = row.name.split("/");
  const line =
    DIRECT_ANSWERS[owner!]![
      DEFAULTS.findIndex((d) => `default-${d}` === defaulted) * 2 + (live === "dead" ? 1 : 0)
    ]!;
  return line.split(" ")[ACTUALS.findIndex((a) => a === first)]![
    ACTUALS.findIndex((a) => a === second)
  ]!;
};

const FROZEN = frozenPlays("tests/type-core/expected/per-call-direct.json", [
  ...directRows().map((row) => [row, directAnswer(row)] as const),
  ...(
    [
      ["joint", jointRows()],
      ["guard", guardRows()],
      ["stores", storeRows()],
      ["repairs", repairRows()],
      ["flow", flowRows()],
    ] as const
  ).flatMap(([family, rows]) => rows.map((row, i) => [row, ANSWERS[family]![i]!] as const)),
]);

test("a direct use takes each call's own argument: every owner by both calls' actuals", async () => {
  const rows = directRows();
  assert.equal(rows.length, 7370);
  for (const row of visited(rows, (r) =>
    r.name
      .split("/")
      .filter((_, i) => [0, 4, 5].includes(i))
      .join("/"),
  ))
    await check(row, directAnswer(row), FROZEN);
});

test("two parameters of one operation: taken on both formals' kinds over all calls", async () => {
  const rows = jointRows();
  assert.equal(rows.length, ANSWERS["joint"]!.length);
  for (const row of visited(rows, (r) => r.name.split("/").slice(0, 3).join("/")))
    await check(row, ANSWERS["joint"]![rows.indexOf(row)]!, FROZEN);
});

for (const [family, rows] of [
  ["guard", guardRows()],
  ["stores", storeRows()],
  ["repairs", repairRows()],
  ["flow", flowRows()],
] as const)
  test(`the ${family} rows: each its recorded answer, each plan V30's`, async () => {
    const recorded = ANSWERS[family]!;
    assert.equal(rows.length, recorded.length);
    for (const [i, row] of rows.entries()) await check(row, recorded[i]!, FROZEN);
  });
