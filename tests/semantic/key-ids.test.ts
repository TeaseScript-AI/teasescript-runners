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

test("an ID at a wrong place in a key is an error, which asks what had it before", () => {
  const ask = (place: string) =>
    `A storage key has its lasting ID in its 'load', or in its 'save' if nothing loads it: ${place}. What had '~k3x9m' in your previous version? First check that the original key or name still has its ID. Then take it out here.`;
  const WHOLE = ask("at the end, as in 'name~k3x9m'");
  const FAMILY = ask("behind a name before the first '${', as in 'name~k3x9m.${…}'");
  for (const [source, message, times = 1] of [
    [`${load("points~k3x9m")}save 1 as "points~k3x9m"\n`, WHOLE],
    ['save 1 as "points"\ndelete "points~k3x9m"\n', WHOLE],
    [load("dish~k3x9m.Jo"), WHOLE],
    [load("~k3x9m"), WHOLE],
    // The one at the right place is not told to go, nor the load without one to follow it.
    [`${load("points~k3x9m~k3x9m")}${load("points", "again")}`, WHOLE],
    [load("bonus~k3x9m~k3x9m.daily"), WHOLE, 2],
    [`${WHO}${load("dish.${who}.best~k3x9m")}`, FAMILY],
    [`${WHO}${load("~k3x9m.dish.${who}")}`, FAMILY],
    [`${WHO}${load("dish~k3x9m~k3x9m.${who}")}`, FAMILY],
    [`${WHO}${load("~k3x9m.dish~k3x9m.${who}")}`, FAMILY],
  ] as const)
    assert.deepEqual(
      told(source),
      Array.from({ length: times }, () => ({ at: "TSV093 ~k3x9m", message })),
      source,
    );
});

test("one ID on two things, or two on one key, is one error, which asks what had it before", () => {
  const twice = (id: string, things: string) =>
    `'~${id}' stands on ${things}, and it can be of one thing only. What had this ID in your previous version? Make sure it still has the ID where it belongs. Remove the other copies.`;
  const more = (key: string, line: number) =>
    `Another lasting ID of the key '${key}', '~m4q8t', stands on line ${line}, and a key has one. What had each of its IDs in your previous version? First check that the original key or name still has its ID. Then leave only the key's own.`;
  for (const [source, at, message] of [
    // Nothing else is said about either thing, nor about another ID on one of them.
    [
      `let points~k3x9m = load("points", default: 0)\nsave points as "points~k3x9m"\n`,
      "TSV084 ~k3x9m",
      twice("k3x9m", "the variable 'points' on line 1 and on the key 'points' on line 2"),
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
    [`${WHO}${load("dish~m4q8t.new~k3x9m.${who}")}`, "TSV088 ~k3x9m", more("dish.new.${…}", 2)],
    [
      `${load("points~m4q8t")}${load("points", "again")}save 1 as "points~k3x9m"\n`,
      "TSV088 ~k3x9m",
      more("points", 1),
    ],
  ] as const)
    assert.deepEqual(told(source), [{ at, message }], source);
});

test("a load without the ID that another load of its key has gets a warning, in another file too", () => {
  const lacks = (key: string, id: string, place: string) =>
    `This 'load' has no lasting ID, and another one of the key '${key}' has '~${id}', on ${place}. Did this key have it in your previous version, or is it a new ID? Add it here only if it is new or belonged to this key. If unsure, check the last release first. Without it, this 'load' goes on with the old name when the key gets a new one. If something else had it, put it back there instead.`;
  assert.deepEqual(told(`${WHO}${load("dish~m4q8t.${who}")}${load("dish.${who}.best", "best")}`), [
    { at: 'TSV089 "dish.${who}.best"', message: lacks("dish.${…}", "m4q8t", "line 2") },
  ]);
  const other = (third: string) =>
    compileProject([
      { path: "main.tease", source: `${load("points~k3x9m")}call "other.tease"\nexit` },
      { path: "other.tease", source: `${load("points")}end` },
      { path: "third.tease", source: `${third}end` },
    ]).files[1]!.diagnostics.map(({ message }) => message);
  assert.deepEqual(other(""), [lacks("points", "k3x9m", "line 1 of main.tease")]);
  // What had the ID may stand in a script that has a syntax error yet.
  assert.deepEqual(other(`let broken = ]\n${load("score~k3x9m")}`), []);
  // An example of a load without its default shows no key with an ID, which may not be the key's.
  assert.match(told('say load("points~k3x9m")\n')[0]!.message, /'load\(key, default: value\)'/u);
});
