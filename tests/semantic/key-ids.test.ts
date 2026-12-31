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
    [
      `${load("points~k3x9m")}${load("points~k3x9m", "again")}save 1 as "points"\ndelete "points"\n`,
      [POINTS],
    ],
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
    [
      `${load("a~b")}${load("points~k3x9", "short")}${load("points~k3x9ma", "long")}say "points~k3x9m"\n`,
      [],
    ],
  ] as const) {
    assert.deepEqual(compileValidPlan(`${source}exit`).keys, keys, source);
  }
});

test("an error about an ID in a key asks what had it before, unless the key has it at a right place too", () => {
  const LOADED = "A key has its lasting ID where it is loaded.";
  const ask = (rule: string, key: string, then: string) =>
    `${rule} Was '~k3x9m' of the key '${key}' in your previous version? If so, ${then}. If something else had it, put it back there. Then take it out here.`;
  const nameless = (example: string) =>
    `A lasting ID stands behind the name of a key, as in '${example}', and there is no name here. What had '~k3x9m' in your previous version? Put it back there, and take it out here.`;
  for (const [source, message] of [
    [
      `${load("points~k3x9m")}save 1 as "points~k3x9m"\n`,
      "Take '~k3x9m' out here. The 'load' on line 1 has it, and the key 'points' has its lasting ID only there.",
    ],
    [load("points~k3x9m~k3x9m"), "Take '~k3x9m' out here. This key has it twice."],
    [
      `${load("a.b~k3x9m")}${load("a~k3x9m.b", "again")}`,
      "Move '~k3x9m' behind 'a.b' here, as on line 1. The lasting ID of a key without '${' stands at its end.",
    ],
    [
      `${WHO}${load("dish.${who}.best")}save 1 as "dish~k3x9m.\${who}.best"\n`,
      ask(LOADED, "dish.${…}", "put it behind 'dish' in the 'load' on line 2"),
    ],
    [
      'save 1 as "points"\ndelete "points~k3x9m"\n',
      ask(
        "A key has its lasting ID where it is saved.",
        "points",
        "put it behind 'points' in the 'save' on line 1",
      ),
    ],
    [
      'delete "points~k3x9m"\n',
      ask(
        "A key has its lasting ID where it is loaded or saved, and nothing does that here.",
        "points",
        "write a 'load' or 'save' of the key with '~k3x9m' in it",
      ),
    ],
    // One question for a key, at its load.
    [
      `${WHO}delete "dish~k3x9m.\${who}"\n${load("dish.${who}.best~k3x9m")}`,
      ask(
        "The lasting ID of a key with '${' stands behind a name before the first one.",
        "dish.${…}",
        "put it behind 'dish'",
      ),
    ],
    [
      load("dish~k3x9m.Jo"),
      ask(
        "The lasting ID of a key without '${' stands at its end.",
        "dish.Jo",
        "put it behind 'dish.Jo'",
      ),
    ],
    [`${WHO}${load("${who}~k3x9m")}`, nameless("dish~k3x9m.${…}")],
    [load("~k3x9m"), nameless("points~k3x9m")],
  ] as const)
    assert.deepEqual(told(source), [{ at: "TSV093 ~k3x9m", message }], source);
});

test("one ID on two things, or two on one key, is one error, which asks what had it before", () => {
  const twice = (id: string, things: string, places = "") =>
    `'~${id}' stands on ${things}, and it can be of one thing only. Which of them had it in your previous version? Leave it there, and take it out everywhere else. If something else had it, put it back there first.${places}`;
  const two = (key: string, first: string, site: string) =>
    `The key '${key}' has two lasting IDs, '~m4q8t' on ${first} and '~k3x9m' here. A key has one. Keep the one that it had in your previous version, at each '${site}' of the key. If something else had the other one, put it back there first. Then take the other one out.`;
  for (const [source, at, message] of [
    // Nothing else is said about either thing, nor about another ID on one of them.
    [
      `let points~k3x9m = load("points", default: 0)\nsave points as "points~k3x9m"\n`,
      "TSV084 ~k3x9m",
      twice(
        "k3x9m",
        "the variable 'points' on line 1 and on the key 'points' on line 2",
        " The place for the key 'points' is the 'load' on line 1.",
      ),
    ],
    [
      `${WHO}${load("dish~m4q8t.${who}")}${load("dish~m4q8t.Jo~k3x9m", "jo")}${load("dish.Jo", "again")}`,
      "TSV084 ~m4q8t",
      twice("m4q8t", "the key 'dish.${…}' on line 2 and on the key 'dish.Jo' on line 3"),
    ],
    [
      `${load("points~k3x9m")}${load("bonus~k3x9m", "b")}delete "old~k3x9m"\n`,
      "TSV084 ~k3x9m",
      twice(
        "k3x9m",
        "the key 'points' on line 1, the key 'bonus' on line 2 and on the key 'old' on line 3",
      ),
    ],
    [
      `${WHO}${load("dish~m4q8t.new~k3x9m.${who}")}`,
      "TSV088 ~k3x9m",
      two("dish.new.${…}", "line 2", "load"),
    ],
    [
      `${load("points~m4q8t")}${load("points", "again")}save 1 as "points~k3x9m"\n`,
      "TSV088 ~k3x9m",
      two("points", "line 1", "load"),
    ],
    [
      'save 1 as "points~m4q8t"\ndelete "points~k3x9m"\n',
      "TSV088 ~k3x9m",
      two("points", "line 1", "save"),
    ],
  ] as const)
    assert.deepEqual(told(source), [{ at, message }], source);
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
  // An example of a load without its default shows no key with an ID, which may not be the key's.
  assert.match(told('say load("points~k3x9m")\n')[0]!.message, /'load\(key, default: value\)'/u);
});
