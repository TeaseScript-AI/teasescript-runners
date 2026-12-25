import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileSource } from "../../src/compiler.js";
import { skipping } from "../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

/** The messages with `code` that a script gets. */
function messages(source: string, code: string): string[] {
  return compileSource(source)
    .diagnostics.filter((diagnostic) => diagnostic.code === code)
    .map((diagnostic) => diagnostic.message);
}

function compiles(source: string): void {
  const result = compileSource(source);
  assert.deepEqual(
    result.diagnostics.map((diagnostic) => diagnostic.message),
    [],
    source,
  );
  assert.notEqual(result.plan, null, source);
}

/** That `line`, whose storage key `key` has no quotes, is told so. */
function toldOfQuotes(line: string, key: string): void {
  const [speaker, name] = key.split(".");
  assert.deepEqual(
    messages(`speaker anna { }\n${line}\nexit`, "TSV043").filter((text) => text.includes("key")),
    [
      `This storage key has no quotes, so it reads the property '${name}' of speaker '${speaker}', which has no value here. A key is text. A fixed name stands in quotes, as in 'save points as "score"'. For a key that changes, use a value that holds text before this line.`,
    ],
    line,
  );
}

test("a storage key without quotes is told that it reads a property, and what a key is", () => {
  for (const [line, key] of [
    ["save 1 as player.score", "player.score"],
    ["save 1 as (player.score)", "player.score"],
    ['save "Al" as player.firstName', "player.firstName"],
    ["save 1 as player.score.week", "player.score"],
    ["delete player.score", "player.score"],
    ["let s = load player.score, default: 0", "player.score"],
    ['let s = load player.score, default: askInteger "Score?"', "player.score"],
  ] as const)
    toldOfQuotes(line, key);
  compiles('let points = 1\nsave points as "score"\nexit');
  compiles('let slot = "week 1"\nsave 1 as slot\nexit');
});

test("a storage key without quotes that begins with a declared speaker is told the same", () => {
  toldOfQuotes("save 1 as anna.mood", "anna.mood");
  toldOfQuotes('say as anna "${load(speaker.mood, default: "none")}"', "anna.mood");
});

test("a speaker's property that is no whole storage key, or is given later, keeps the advice to give it earlier", () => {
  for (const line of ['save 1 as "slot." + player.slot', 'save player.slot as "slot"'])
    assert.match(
      messages(`${line}\nexit`, "TSV043").join("\n"),
      /Assign 'player\.slot' before this line\.$/m,
      line,
    );
  assert.match(
    messages("save 1 as player.firstName\nplayer.copyFrom(playerProfile)\nexit", "TSV043").join(
      "\n",
    ),
    /The copy on line 2 comes only later\. Copy the player profile before this line/,
  );
});

test("a global that cannot start with its value is told what its start value must suit", () => {
  const suits =
    "Give 'g' a start value that suits every place that reads it before its new value comes.";
  const later =
    "it with that value, as in 'global score = 0', and assign the new value on a later line, as in 'score = points'. A value that is chosen once needs a line that runs once. Null suits only where the type allows it and those places handle null.";
  for (const [source, way] of [
    [
      "let v = 1\nglobal g = v",
      "Do that with 'default:', as in 'global score = points, default: 0', or declare",
    ],
    ['global g = askBoolean "Ready?"', "Declare"],
    ["function f { return 1 }\nglobal g = f()", "Declare"],
  ] as const) {
    const [message, ...rest] = messages(`${source}\nexit`, "TSV055");
    assert.deepEqual(rest, [], source);
    assert.equal(message!.slice(message!.indexOf("Give")), `${suits} ${way} ${later}`, source);
  }
  // Both ways, for a global that another one reads at the start and whose new value may never come.
  for (const lines of [
    'global team = names, default: ["guest"]',
    'global team = ["guest"]\nteam = names',
  ])
    compiles(
      `if askBoolean "Add a name?" {\nlet names = ["Ana"]\n${lines}\n}\nglobal opening = team[0]\nsay opening\nexit`,
    );
});

test("a missing argument is named in words that hold at every place in the call", () => {
  const F = 'function f(a, b) { say "${a} ${b}" }\n';
  assert.deepEqual(messages(`${F}f(a: 1)\nexit`, "TSV024"), [
    "f() needs a value for 'b'. Give that value by name, with 'b:' in front of it.",
  ]);
  compiles(`${F}f(a: 1, b: 2)\nf(b: 2, a: 1)\nexit`);
});

test("a loop of label and goto is told to leave with goto or exit, not with break", () => {
  const loop = (way: string): string => `label rest\nwait 5 s\n${way}goto rest\nlabel done\nexit`;
  assert.deepEqual(messages(loop(""), "TSV058"), [
    "If this loop starts, it has no way to stop. To leave the loop, add a condition with a 'goto' to a label outside it. To finish the session, add a condition with 'exit'.",
  ]);
  compiles(loop('if askBoolean "Stop?" { goto done }\n'));
  assert.deepEqual(messages(loop('if askBoolean "Stop?" { exit }\n'), "TSV058"), []);
});
