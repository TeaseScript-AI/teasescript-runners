import assert from "node:assert/strict";
import { test } from "node:test";

import { checker } from "../../../src/type-inference/checker/index.js";
import { compiled } from "./compile-and-play.js";

/** What the checker says of a script, as `error 3` and `warning 4`. */
const said = (source: string): readonly string[] =>
  compiled(source, checker({ errors: "errors" })).said.map(
    ({ severity, line }) => `${severity} ${line}`,
  );

// Each script is one that ADR 0044 shows, or its neighbour that the same rule makes right.
const SCRIPTS: readonly (readonly [rule: string, source: string, owed: readonly string[]])[] = [
  [
    "5: a wrong kind in what nothing starts yet",
    `function notYet() {\n  let toy = "rope"\n  toy = 5\n}\nexit`,
    ["warning 3"],
  ],
  [
    "6: each call by itself",
    `let last = "nothing"\nfunction reward(what, remember) {\n  if remember { last = what }\n  say "You get \${what}."\n}\nreward("a kiss", true)\nreward(10, false)\nexit`,
    ["error 3"],
  ],
  [
    "6: a test on the kind lets a call skip the line",
    `let last = "nothing"\nfunction reward(what, remember) {\n  if remember and what is string { last = what }\n  say "You get \${what}."\n}\nreward("a kiss", true)\nreward(10, false)\nexit`,
    [],
  ],
  [
    "10: a copy of an empty list has no kind yet",
    `let bag = []\nlet mine = bag\nmine.add(1)\nbag.add("rope")\nexit`,
    [],
  ],
  [
    "10: a copy of a filled list has its kind",
    `let bag = ["apple"]\nlet mine = bag\nmine.add(1)\nexit`,
    ["error 3"],
  ],
  [
    "10: a written type goes along with a copy",
    `let bag: string[] = []\nlet mine = bag\nmine.add(1)\nexit`,
    ["error 3"],
  ],
];
for (const [rule, source, owed] of SCRIPTS)
  test(`rule ${rule}`, () => {
    assert.deepEqual(said(source), owed);
  });
