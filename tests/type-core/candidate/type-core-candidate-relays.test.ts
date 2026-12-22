// A body's requirement of a parameter carried through calls (#2686, ADR 0021 rule 1.5): a read of a parameter without
// a written type outside its tests' guard regions passed whole to another such parameter stands for that parameter's
// values, through every relay and recursion. Each generated row (`relay-requirements.ts`) in every held mode, against its recorded answer, as
// `type-core-candidate-direct.test.ts` checks the direct uses (`per-call-route.ts`).

import assert from "node:assert/strict";
import test from "node:test";

import type { Row } from "../../helpers/type-core/direct-requirements.js";
import { check, frozenPlays, visited } from "../../helpers/type-core/per-call-route.js";
import {
  ACTUALS,
  DEFAULTS,
  decidingRows,
  relayRows,
} from "../../helpers/type-core/relay-requirements.js";

/**
 * The route's answer to each row of the relay family, by the owner's table (`GROUPS`) and the topology's (`TOPOLOGY`),
 * then as `type-core-candidate-direct.test.ts`' `DIRECT_ANSWERS` (a cycle has no default); `-` a row V30 makes an
 * error that the route plans: that error is #4367's or, over all calls, #2720's, so the row is not held to it.
 */
const TABLES: Readonly<Record<string, Readonly<Record<string, readonly string[]>>>> = {
  use: {
    one: [
      "p---p. -----. -----. -----. p---p. ......", // default none, live
      "p---p. eeeee. eeeee. eeeee. p---p. ......", // default none, dead
      "p---pp ------ ------ ------ p---pp p---pp", // default fit, live
      "p---pp eeeeee eeeeee eeeeee p---pp p---pp", // default fit, dead
      "------ ------ ------ ------ ------ ------", // default bad, live
      "------ eeeeee eeeeee eeeeee ------ eeeeee", // default bad, dead
      "------ ------ ------ ------ ------ ------", // default number, live
      "------ eeeeee eeeeee eeeeee ------ eeeeee", // default number, dead
    ],
    "fan-in": [
      "p---p. -----. -----. -----. p---p. ......",
      "p---p. eeeee. eeeee. eeeee. p---p. ......",
      "p---p. -----. -----. -----. p---p. p---p.",
      "p---p. eeeee. eeeee. eeeee. p---p. p---p.",
      "-----. -----. -----. -----. -----. -----.",
      "-----. eeeee. eeeee. eeeee. -----. eeeee.",
      "-----. -----. -----. -----. -----. -----.",
      "-----. eeeee. eeeee. eeeee. -----. eeeee.",
    ],
    "direct-too": [
      "p---p. -----. -----. -----. p---p. ......",
      "p---p. eeeee. eeeee. eeeee. p---p. ......",
      "p---p. -----. -----. -----. p---p. p---p.",
      "p---p. eeeee. eeeee. eeeee. p---p. p---p.",
      "-----. -----. -----. -----. -----. -----.",
      "-----. eeeee. eeeee. eeeee. -----. eeeee.",
      "-----. -----. -----. -----. -----. -----.",
      "-----. eeeee. eeeee. eeeee. -----. eeeee.",
    ],
    cycle: [
      "p---p. -----. -----. -----. p---p. ......",
      "p---p. -----. -----. -----. p---p. ......",
    ],
  },
  condition: {
    one: [
      "p---p. -----. -----. -----. p---p. ......", // default none, live
      "p---p. eeeee. eeeee. eeeee. p---p. ......", // default none, dead
      "p---pp ------ ------ ------ p---pp p---pp", // default fit, live
      "p---pp eeeeee eeeeee eeeeee p---pp p---pp", // default fit, dead
      "------ ------ ------ ------ ------ ------", // default bad, live
      "------ eeeeee eeeeee eeeeee ------ eeeeee", // default bad, dead
      "------ ------ ------ ------ ------ ------", // default number, live
      "------ eeeeee eeeeee eeeeee ------ eeeeee", // default number, dead
    ],
    "fan-in": [
      "p---p. -----. -----. -----. p---p. ......",
      "p---p. eeeee. eeeee. eeeee. p---p. ......",
      "p---p. -----. -----. -----. p---p. p---p.",
      "p---p. eeeee. eeeee. eeeee. p---p. p---p.",
      "-----. -----. -----. -----. -----. -----.",
      "-----. eeeee. eeeee. eeeee. -----. eeeee.",
      "-----. -----. -----. -----. -----. -----.",
      "-----. eeeee. eeeee. eeeee. -----. eeeee.",
    ],
    "direct-too": [
      "p---p. -----. -----. -----. p---p. ......",
      "p---p. eeeee. eeeee. eeeee. p---p. ......",
      "p---p. -----. -----. -----. p---p. p---p.",
      "p---p. eeeee. eeeee. eeeee. p---p. p---p.",
      "-----. -----. -----. -----. -----. -----.",
      "-----. eeeee. eeeee. eeeee. -----. eeeee.",
      "-----. -----. -----. -----. -----. -----.",
      "-----. eeeee. eeeee. eeeee. -----. eeeee.",
    ],
    cycle: [
      "p---p. -----. -----. -----. p---p. ......",
      "p---p. -----. -----. -----. p---p. ......",
    ],
  },
  subtract: {
    one: [
      "p--pp. -----. -----. p--pp. p--pp. ......",
      "p--pp. eeeee. eeeee. p--pp. p--pp. ......",
      "p--ppp ------ ------ p--ppp p--ppp p--ppp",
      "p--ppp eeeeee eeeeee p--ppp p--ppp p--ppp",
      "------ ------ ------ ------ ------ ------",
      "------ eeeeee eeeeee ------ ------ eeeeee",
      "p--ppp ------ ------ p--ppp p--ppp p--ppp",
      "p--ppp eeeeee eeeeee p--ppp p--ppp p--ppp",
    ],
    "fan-in": [
      "p--pp. -----. -----. p--pp. p--pp. ......",
      "p--pp. eeeee. eeeee. p--pp. p--pp. ......",
      "p--pp. -----. -----. p--pp. p--pp. p--pp.",
      "p--pp. eeeee. eeeee. p--pp. p--pp. p--pp.",
      "-----. -----. -----. -----. -----. -----.",
      "-----. eeeee. eeeee. -----. -----. eeeee.",
      "p--pp. -----. -----. p--pp. p--pp. p--pp.",
      "p--pp. eeeee. eeeee. p--pp. p--pp. p--pp.",
    ],
    "direct-too": [
      "p--pp. -----. -----. p--pp. p--pp. ......",
      "p--pp. eeeee. eeeee. p--pp. p--pp. ......",
      "p--pp. -----. -----. p--pp. p--pp. p--pp.",
      "p--pp. eeeee. eeeee. p--pp. p--pp. p--pp.",
      "-----. -----. -----. -----. -----. -----.",
      "-----. eeeee. eeeee. -----. -----. eeeee.",
      "p--pp. -----. -----. p--pp. p--pp. p--pp.",
      "p--pp. eeeee. eeeee. p--pp. p--pp. p--pp.",
    ],
    cycle: [
      "p--pp. -----. -----. p--pp. p--pp. ......",
      "p--pp. -----. -----. p--pp. p--pp. ......",
    ],
  },
  written: {
    one: [
      "p---p. -----. -----. -----. p---p. ......",
      "p---p. eeeee. eeeee. eeeee. p---p. ......",
      "p---pp ------ ------ ------ p---pp p---pp",
      "p---pp eeeeee eeeeee eeeeee p---pp p---pp",
      "------ ------ ------ ------ ------ ------",
      "------ eeeeee eeeeee eeeeee ------ eeeeee",
      "------ ------ ------ ------ ------ ------",
      "------ eeeeee eeeeee eeeeee ------ eeeeee",
    ],
    "fan-in": [
      "p---p. -----. -----. -----. p---p. ......",
      "p---p. eeeee. eeeee. eeeee. p---p. ......",
      "p---p. -----. -----. -----. p---p. p---p.",
      "p---p. eeeee. eeeee. eeeee. p---p. p---p.",
      "-----. -----. -----. -----. -----. -----.",
      "-----. eeeee. eeeee. eeeee. -----. eeeee.",
      "-----. -----. -----. -----. -----. -----.",
      "-----. eeeee. eeeee. eeeee. -----. eeeee.",
    ],
    "direct-too": [
      "p---p. -----. -----. -----. p---p. ......",
      "p---p. eeeee. eeeee. eeeee. p---p. ......",
      "p---p. -----. -----. -----. p---p. p---p.",
      "p---p. eeeee. eeeee. eeeee. p---p. p---p.",
      "-----. -----. -----. -----. -----. -----.",
      "-----. eeeee. eeeee. eeeee. -----. eeeee.",
      "-----. -----. -----. -----. -----. -----.",
      "-----. eeeee. eeeee. eeeee. -----. eeeee.",
    ],
    cycle: [
      "p---p. -----. -----. -----. p---p. ......",
      "p---p. -----. -----. -----. p---p. ......",
    ],
  },
};
const GROUPS: Readonly<Record<string, string>> = {
  condition: "condition",
  count: "use",
  "written-local": "use",
  subtract: "subtract",
  "written-result": "written",
  "written-argument": "written",
};
const TOPOLOGY: Readonly<Record<string, string>> = { two: "one", self: "cycle", swap: "cycle" };

const relayAnswer = (row: Row): string => {
  const [owner, topology, , defaulted, first, second, live] = row.name.split("/");
  const line =
    TABLES[GROUPS[owner!]!]![TOPOLOGY[topology!] ?? topology!]![
      DEFAULTS.findIndex((d) => `default-${d}` === defaulted) * 2 + (live === "dead" ? 1 : 0)
    ]!;
  return line.split(" ")[ACTUALS.findIndex((a) => a === first)]![
    ACTUALS.findIndex((a) => a === second)
  ]!;
};

/** The deciding rows' answers, in `decidingRows`' order, as `TABLES` writes them. */
const DECIDING = [
  "p-p-p-p-pppppp--ep-p",
  "p-ppppepp-ppp-pppppp",
  "e--pp--pppppppp-pp-p",
  // (a guard proving text at the use, behind a relay and, the control, direct; then other cases)
  "epsppeeeeeeeppp-ppp",
  // (a narrowed relayed read, by guard form; a guard of another value; a written list; inverted origins)
  "pppppppp",
].join("");

/** The rows a recorded answer holds, with it. */
function held(rows: readonly Row[], answer: (row: Row, i: number) => string): [Row, string][] {
  const found: [Row, string][] = [];
  for (const [i, row] of rows.entries())
    if (answer(row, i) !== "-") found.push([row, answer(row, i)]);
  return found;
}

const FROZEN = frozenPlays("tests/type-core/expected/per-call-relays.json", [
  ...held(relayRows(), relayAnswer),
  ...held(decidingRows(), (_, i) => DECIDING[i]!),
]);

test("a requirement reaches through relays: every owner and topology by both first calls' actuals", async () => {
  const all = relayRows();
  assert.equal(all.length, 8048);
  const rows = held(all, relayAnswer).map(([row]) => row);
  for (const row of visited(rows, (r) =>
    r.name
      .split("/")
      .filter((_, i) => [0, 1, 4, 5].includes(i))
      .join("/"),
  ))
    await check(row, relayAnswer(row), FROZEN);
});

test("the deciding rows: each its recorded answer, each plan V30's", async () => {
  const rows = decidingRows();
  assert.equal(rows.length, DECIDING.length);
  for (const [row, recorded] of held(rows, (_, i) => DECIDING[i]!))
    await check(row, recorded, FROZEN);
});
