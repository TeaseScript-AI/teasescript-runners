import assert from "node:assert/strict";
import test from "node:test";

import { compileProject, compileSource } from "../../src/index.js";
import { compileValidPlan } from "../helpers/compile-valid-plan.js";

// A lasting ID in the text of a storage key: which keys the plan gives one, and what the source says to an ID that
// stands elsewhere, is one of two for a key, or lacks at another load (V30 §14).

const WHO = 'let who = "Jo"\n';
const load = (key: string, name = "n") => `let ${name} = load("${key}", default: 0)\n`;

/** The diagnostics about lasting IDs of `source`, each with the text it stands at, by its line and column. */
const told = (source: string) =>
  compileSource(`${source}exit`).diagnostics.map(({ code, message, span: { start, end } }) => ({
    at: `${code} ${`${source}exit`.split("\n")[start.line]!.slice(start.column, end.column)}`,
    message,
  }));

test("a key written as text has the ID behind it, and everything else reads the key without it", () => {
  const POINTS = { name: "points", lastingId: "k3x9m" };
  const DISH = { name: "dish.", lastingId: "m4q8t", family: true };
  for (const [source, keys] of [
    [`${load("points~k3x9m")}save 1 as "points"\ndelete "points"\n`, [POINTS]],
    [`${load("points~k3x9m")}${load("points~k3x9m", "again")}`, [POINTS]],
    // A key that nothing loads.
    ['save 3 as ("points~k3x9m")\n', [POINTS]],
    [`${WHO}${load("dish~m4q8t.${who}")}save 1 as "dish.${"${who}"}"\n`, [DISH]],
    [`${WHO}${load("dish.~m4q8t${who}")}`, [DISH]],
    // One of a family with an ID of its own, and a whole key of a family's name.
    [
      `${WHO}${load("dish~m4q8t.${who}")}${load("dish.Jo~h2v7d", "jo")}${load("dish.~c6r2p", "all")}`,
      [{ name: "dish.", lastingId: "c6r2p" }, DISH, { name: "dish.Jo", lastingId: "h2v7d" }],
    ],
    // Other signs behind a '~' are the key's, and a text elsewhere is no key.
    [`${load("a~b")}${load("points~k3x9", "short")}${load("points~k3x9ma", "long")}`, []],
    ['say "points~k3x9m"\n', []],
  ] as const) {
    assert.deepEqual(compileValidPlan(`${source}exit`).keys, keys, source);
  }
});

test("an error about an ID in a key says which signs to move or take out, never the key without them", () => {
  const LOADED = "A key has its lasting ID where it is loaded.";
  const TWO =
    "This key has '~m4q8t' too. A key has one lasting ID. Keep the one that it had first, and take the other out.";
  const VALUE =
    "The lasting ID of a key stands behind a name before the first '${', as in 'dish~k3x9m.${…}'. Move '~k3x9m' there, or take it out.";
  const SAME = "Each thing needs an ID of its own. Take '~k3x9m' out behind the name that is new.";
  for (const [source, code, message] of [
    [
      `${load("points~k3x9m")}delete "points~k3x9m"\n`,
      "TSV093",
      `Take '~k3x9m' out here. ${LOADED}`,
    ],
    [
      `${load("points~k3x9m")}save 1 as "points~k3x9m"\n`,
      "TSV093",
      `Take '~k3x9m' out here. ${LOADED}`,
    ],
    // Taken out here it would be lost: the load has none.
    [
      `${WHO}${load("dish.${who}.best")}save 1 as "dish~k3x9m.\${who}.best"\n`,
      "TSV093",
      `Move '~k3x9m' to the 'load' on line 2, behind 'dish'. ${LOADED}`,
    ],
    [`${WHO}${load("${who}~k3x9m")}`, "TSV093", VALUE],
    [`${WHO}${load("dish.${who}~k3x9m")}`, "TSV093", VALUE],
    [
      load("~k3x9m"),
      "TSV093",
      "A lasting ID stands behind the name of a key, as in 'points~k3x9m'. Write a name before '~k3x9m', or take it out.",
    ],
    [
      load("dish~k3x9m.Jo"),
      "TSV093",
      "Move '~k3x9m' to the end of this key, or take it out where it is another key's. The lasting ID of a key without '${' stands at its end, as in 'points~k3x9m'.",
    ],
    // Which of two the key had first, only the creator knows.
    [`${WHO}${load("dish~m4q8t.new~k3x9m.${who}")}`, "TSV093", TWO],
    [`${WHO}${load("dish~m4q8t.${who}")}${load("dish~m4q8t.Jo~k3x9m", "jo")}`, "TSV093", TWO],
    [
      `${load("points~m4q8t")}${load("points~k3x9m", "again")}`,
      "TSV088",
      "The key 'points' has another lasting ID, '~m4q8t' on line 1. A key has one lasting ID. Write the one that it had first at both.",
    ],
    [
      `${WHO}${load("points~k3x9m")}${load("dish~k3x9m.${who}", "again")}`,
      "TSV084",
      `The key 'dish.\${…}' has the same lasting ID as the key 'points' on line 2. ${SAME}`,
    ],
    [
      `let level~k3x9m = 0\n${load("points~k3x9m")}`,
      "TSV084",
      `The key 'points' has the same lasting ID as the variable 'level' on line 1. ${SAME}`,
    ],
  ] as const)
    assert.deepEqual(told(source), [{ at: `${code} ~k3x9m`, message }], source);
});

test("a load without the ID that another load of its key has gets a warning, in another file too", () => {
  const AFTER =
    "Without its lasting ID this 'load' goes on with the old name when the key gets a new one.";
  assert.deepEqual(told(`${WHO}${load("dish~m4q8t.${who}")}${load("dish.${who}.best", "best")}`), [
    {
      at: 'TSV089 "dish.${who}.best"',
      message: `Put '~m4q8t' behind 'dish' here too, as on line 2. ${AFTER}`,
    },
  ]);
  const { files } = compileProject([
    { path: "main.tease", source: `${load("points~k3x9m")}call "other.tease"\nexit` },
    { path: "other.tease", source: `${load("points")}end` },
  ]);
  assert.deepEqual(
    files.map(({ diagnostics }) => diagnostics.map(({ message }) => message)),
    [[], [`Put '~k3x9m' behind 'points' here too, as on line 1 of main.tease. ${AFTER}`]],
  );
  // A line to copy keeps it.
  assert.match(
    told('say load("points~k3x9m")\n')[0]!.message,
    /'load\("points~k3x9m", default: value\)'/u,
  );
});
