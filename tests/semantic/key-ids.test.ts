import assert from "node:assert/strict";
import test from "node:test";

import { compileProject, compileSource } from "../../src/index.js";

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
    assert.deepEqual(told(source), [], source);
    assert.deepEqual(compileSource(`${source}exit`).plan!.keys, keys, source);
  }
});

test("an ID elsewhere in a key, or on two things, is an error that keeps the ID the key has", () => {
  const LOADED = "A key has its lasting ID where it is loaded.";
  const OUT = `Leave '~k3x9m' out here and write 'points'. ${LOADED}`;
  const VALUE = `The lasting ID of a key stands behind a name before the first '${"${"}', as in 'dish~k3x9m.${"${…}"}'. Move '~k3x9m' there, or leave it out.`;
  for (const [source, code, message] of [
    [`${load("points~k3x9m")}delete "points~k3x9m"\n`, "TSV082", OUT],
    [`${load("points~k3x9m")}save 1 as "points~k3x9m"\n`, "TSV082", OUT],
    // Left out here it would be lost: the load has none.
    [
      `${load("points")}save 1 as "points~k3x9m"\n`,
      "TSV082",
      `Move '~k3x9m' to the 'load' on line 1 and write 'points' here. ${LOADED}`,
    ],
    [`${WHO}${load("${who}~k3x9m")}`, "TSV082", VALUE],
    [`${WHO}${load("dish.${who}~k3x9m")}`, "TSV082", VALUE],
    [
      load("~k3x9m"),
      "TSV082",
      "A lasting ID stands behind the name of a key, as in 'points~k3x9m'. Write a name before '~k3x9m', or leave it out.",
    ],
    [
      load("dish~k3x9m.Jo"),
      "TSV082",
      `Leave '~k3x9m' out here and write 'dish.Jo'. The lasting ID of a key without '${"${"}' stands at its end, as in 'points~k3x9m'.`,
    ],
    [
      `${WHO}${load("a~m4q8t.b~k3x9m.${who}")}`,
      "TSV082",
      `Leave '~k3x9m' out here and write 'a.b.${"${…}"}'. A key has one lasting ID.`,
    ],
    [
      `${load("points~m4q8t")}${load("points~k3x9m", "again")}`,
      "TSV088",
      "The key 'points' has another lasting ID, '~m4q8t' on line 1. A key has one. Write '~m4q8t' here too.",
    ],
    [
      `${load("points~k3x9m")}${load("score~k3x9m", "again")}`,
      "TSV084",
      "The key 'score' has the same lasting ID as the key 'points' on line 1. Each thing needs an ID of its own. Take '~k3x9m' out behind the name that is new.",
    ],
    [
      `let level~k3x9m = 0\n${load("points~k3x9m")}`,
      "TSV084",
      "The key 'points' has the same lasting ID as the variable 'level' on line 1. Each thing needs an ID of its own. Take '~k3x9m' out behind the name that is new.",
    ],
  ] as const)
    assert.deepEqual(told(source), [{ at: `${code} ~k3x9m`, message }], source);
});

test("a load without the ID that another load of its key has gets a warning, in another file too", () => {
  const AFTER =
    "Without its lasting ID this 'load' goes on with the old name when the key gets a new one.";
  assert.deepEqual(told(`${WHO}${load("dish~m4q8t.${who}")}${load("dish.${who}", "again")}`), [
    {
      at: 'TSV089 "dish.${who}"',
      message: `Write 'dish~m4q8t.${"${…}"}' here too, as on line 2. ${AFTER}`,
    },
  ]);
  const { files } = compileProject([
    { path: "main.tease", source: `${load("points~k3x9m")}call "other.tease"\nexit` },
    { path: "other.tease", source: `${load("points")}end` },
  ]);
  assert.deepEqual(
    files.map(({ diagnostics }) => diagnostics.map(({ message }) => message)),
    [[], [`Write 'points~k3x9m' here too, as on line 1 of main.tease. ${AFTER}`]],
  );
  // A line to copy keeps it.
  assert.match(
    told('say load("points~k3x9m")\n')[0]!.message,
    /'load\("points~k3x9m", default: value\)'/u,
  );
});
