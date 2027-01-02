import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileSource } from "../../src/compiler.js";
import { skipping } from "../helpers/core-refusals.js";
import { playValid } from "../helpers/runtime/emitted-play.js";

const test = skipping(baseTest, import.meta.url);

/** A script whose `lead` may be either of two speakers, neither of which has a property. */
const drawn =
  "speaker anna { }\nspeaker vera { }\nlet cast = [anna, vera]\nlet lead = cast.random()\n";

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
    ['save "Al" as player.firstName', "player.firstName"],
    ["save 1 as ((player.score).week)", "player.score"],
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
  assert.match(
    messages(
      'speaker anna { slot: "evening" }\nspeaker vera { slto: "noon" }\nsave 1 as anna.slto\nexit',
      "TSV043",
    ).join("\n"),
    /which has no value here\. Did you mean 'slot'\? A key is text\./,
  );
});

test("a storage key without quotes is told of them where it may run later, or through a variable", () => {
  for (const line of ["save 1 as player.score", "let s = load player.firstName, default: 0"])
    assert.match(
      messages(`let b = showPermanentButton "Save" {\n${line}\n}\nwait 1 s\nexit`, "TSV043").join(
        "\n",
      ),
      /^'\w+' may not have property '\w+' here\. If it does not, the Tease stops with an error at this line\. This storage key has no quotes, so it reads that property\. A key is text\. A fixed name stands in quotes, as in 'save points as "score"'\./,
      line,
    );
  for (const name of ["mood", "title"])
    assert.match(
      messages(`${drawn}save 1 as lead.${name}\nexit`, "TSV043").join("\n"),
      new RegExp(
        `^This storage key has no quotes, so it reads the property '${name}' of 'lead', which has no value here\\. A key is text\\.`,
      ),
    );
});

test("exportText without parentheses is given an example that compiles", () => {
  const [message] = messages('exportText "Day 1: done"', "TSP017");
  const example = /'(exportText\(.*\))'/.exec(message ?? "")?.[1];
  assert.ok(example !== undefined, message);
  compiles(`${example}\nexit`);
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
    /The copy on line 2 never runs before this line\. Copy the player profile before this line/,
  );
  const button = 'let b = showPermanentButton "Save" {\nsave 1 as player.firstName\n}\nwait 1 s';
  assert.match(
    messages(`${button}\nplayer.copyFrom(playerProfile)\nexit`, "TSV043").join("\n"),
    /^'player' may not have property 'firstName' here\. [^.]*\. Copy the player profile before this line/,
  );
  assert.match(
    messages('speaker anna { gender: "robot" }\nsave 1 as anna.heShe\nexit', "TSV043").join("\n"),
    /Assign 'anna\.heShe' before this line\.$/,
  );
  for (const [source, advice] of [
    [
      'speaker anna { mood: "evening" }\nfunction keep(who: speaker) { save 1 as who.mood }\nkeep(anna)',
      /Every speaker it may be needs 'mood' in its block/,
    ],
    [
      'speaker anna { }\nfunction keep(who) { save 1 as who.mood }\nkeep({ mood: "evening" })\nkeep(anna)',
      /Every speaker it may be needs 'mood' in its block/,
    ],
    [
      'speaker anna { }\nanna.mood = "evening"\nsave 1 as anna.mood',
      /so it has no 'mood'\. Give 'mood' a start value in the 'global speaker anna' block\.$/,
    ],
    [
      `${drawn}save 1 as lead.title\nlead.title = "evening"`,
      /neither has a 'title' yet\. Assign 'anna\.title' before this line\.$/,
    ],
  ] as const)
    assert.match(messages(`${source}\nexit`, "TSV043").join("\n"), advice, source);
});

test("a storage key's receiver that may be a loaded value keeps the advice that keeps each value under its own key", () => {
  const told = (jade: string, line: string, card: string, calls: string): string =>
    `speaker jade { ${jade} }\nfunction use(${card}) { ${line} }\nsave 8 as "red"\nsave 9 as "gold"\nsave 10 as "green"\nsave 61 as "score"\nlet a = "A"\n${calls}use(jade)\nexit`;
  const loaded = ["red", "gold"]
    .map((route) => `use(load(a, default: { route: "${route}" }))\n`)
    .join("");
  const kept = { red: 8, gold: 9, green: 10, score: 61 };
  for (const [line, said, stored, warnings] of [
    ["save 1 as card.route", [], { red: 1, gold: 1, green: 1, score: 61 }, []],
    ['say "${load(card.route, default: 0)}"', ["8", "9", "10"], kept, ["TSV042"]],
    ["delete card.route", [], { score: 61 }, []],
  ] as const) {
    const advice = messages(told("", line, "card", loaded), "TSV043").join("\n");
    assert.match(advice, /Every speaker it may be needs 'route' in its block/, line);
    assert.doesNotMatch(advice, /quotes/, line);
    const followed = playValid(told('route: "green"', line, "card", loaded), {
      warnings: [...warnings, "TSV043", "TSV043", "TSV078", "TSV078"],
    });
    assert.deepEqual(followed.said, said, line);
    assert.deepEqual(
      Object.fromEntries(
        followed.session.inspectState().state.scriptStorage.map(({ key, value }) => [key, value]),
      ),
      stored,
      line,
    );
    assert.match(
      messages(told("", line, "card: speaker", ""), "TSV043").join("\n"),
      /This storage key has no quotes/,
      line,
    );
  }
});

test("a global that cannot start with its value is told what its start value must suit", () => {
  const suits =
    "Give 'g' a start value that suits every place that reads it before its new value comes.";
  const later =
    "it with that value, as in '= 0', and assign the new value on a later line, as in 'score = points'. A value that is chosen once needs a line that runs once. Null suits only where the type allows it and those places handle null.";
  for (const [source, way] of [
    [
      "let v = 1\nglobal g = v",
      "Do that with 'default:', as in '= points, default: 0', or declare",
    ],
    ['global g = askChoice "Ready?"', "Declare"],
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
      `if askChoice "Add a name?" {\nlet names = ["Ana"]\n${lines}\n}\nglobal opening = team[0]\nsay opening\nexit`,
    );
});

test("a literal's outside value in a start value is sent to the story, where it is tested (#8504)", () => {
  const speaker = (value: string): string => `speaker shop {\n  p: ${value}\n}\n`;
  const WHOLE = "where a test shows that the value is a whole number (integer).";
  const property = `Start the property without this value, and assign the property in the story`;
  const variable = `Start 'p' without this value, and assign 'p' in the story`;
  for (const [written, fix, start, assigned, type] of [
    [speaker("[1, hostValue]"), `${property} ${WHOLE}`, speaker("[1]"), "shop.p", "integer"],
    [
      speaker("[{n: 1}, hostValue]"),
      `${property} after a test of the value's type.`,
      speaker("[{n: 1}]"),
      "shop.p",
      "object",
    ],
    ["global p = [1, hostValue][0]\n", `${variable} ${WHOLE}`, "global p = 1\n", "p", "integer"],
    [
      "global p = 1, default: [1, hostValue][0]\n",
      `${variable} ${WHOLE}`,
      "global p = 1, default: 1\n",
      "p",
      "integer",
    ],
    [
      "global const p = [1, hostValue][0]\n",
      `${variable} ${WHOLE} For that, change 'global const' to 'global'.`,
      "global p = 1\n",
      "p",
      "integer",
    ],
  ] as const) {
    const [warning] = compileSource(`${written}exit`, { globals: ["hostValue"] }).diagnostics;
    assert.ok(warning?.message.includes(` A start value cannot test a type. ${fix}`), written);
    const value = /(?:p: |p = (?:1, default: )?)(.*)\n/u.exec(written)![1]!;
    const followed = `${start}if hostValue is ${type} {\n  ${assigned} = ${value}\n}\nexit`;
    const fits = type === "integer" ? 3 : { kind: "object" as const, properties: [] };
    for (const hostValue of [fits, 2.5])
      assert.equal(playValid(followed, { globals: { hostValue } }).status, "halted", followed);
  }
});

test("a literal's outside value beside a global's default is kept in a variable, which the story sets (#8504)", () => {
  const [warning] = compileSource("global p = [1, hostValue][0], default: 1\nexit", {
    globals: ["hostValue"],
  }).diagnostics;
  assert.match(warning!.message, /Keep 'hostValue' in a new variable declared with the type/u);
  const followed = "let kept: integer = hostValue\nglobal p = [1, kept][0], default: 1\nexit";
  const played = playValid(followed, { globals: { hostValue: 3 }, warnings: ["TSV041"] });
  assert.equal(played.status, "halted");
});

test("the variable a literal's outside value is kept in has a name the script does not use (#8504)", () => {
  const [warning] = compileSource("let checked = 3\nlet p = [1.5, hostValue][0]\nexit", {
    globals: ["hostValue"],
  }).diagnostics;
  assert.match(warning!.message, /'let checked2: number = hostValue', and use 'checked2' here/u);
});

/** The warnings, in a script that loads `bag`, of a value from outside that may be of another type. */
function loadedWarnings(source: string): string[] {
  return messages(`${source}\nexit`, "TSV041").filter((message) =>
    message.includes("may be a value of another type here"),
  );
}

test("a loaded collection whose later lines decide its elements is told the type to write on its variable (#8849)", () => {
  const load = 'load("bag", default: [])';
  for (const [source, plain, typed] of [
    [
      `let bag = ${load}\nbag.add("key")\nsave bag as "bag"`,
      "let bag =",
      "let bag: list[string] =",
    ],
    [`global bag = ${load}\nbag.add(1)`, "global bag =", "global bag: list[integer] ="],
    [`let bag = []\nbag = ${load}\nbag.add("key")`, "let bag =", "let bag: list[string] ="],
    ['let bag = load("bag", default: set[])\nbag.add(1.5)', "let bag =", "let bag: set[number] ="],
    [
      'let bag = fromJson("{}", default: dict{})\nbag["a"] = true',
      "let bag =",
      "let bag: dict[string, boolean] =",
    ],
  ] as const) {
    const followed = source.replace(plain, typed);
    const type = /bag(: .+) =$/u.exec(typed)![1]!;
    const fix = ` Put the type of 'bag' before '=' in the declaration, as in '${type}': a value of another type then gives the default.`;
    const warnings = loadedWarnings(source);
    assert.equal(warnings.length, 1, source);
    assert.ok(warnings[0]!.endsWith(fix), `${source}: ${warnings[0]!}`);
    compiles(`${followed}\nexit`);
  }
});

test("a loaded collection keeps the check of its elements where a type on its variable would not do (#8849)", () => {
  const start = 'let bag = load("bag", default: [])\nbag.add("key")';
  for (const source of [
    // The variable's type does not read the value.
    'let bag = []\nbag.addAll(load("bag", default: []))\nbag.add("key")',
    // A list between the variable and its elements may be null, which the message does not know.
    'let bag = load("bag", default: dict{})\nbag["a"] = [1]\nbag["b"] = null',
    // The type of a key would reach another line.
    `${start}\nlet other = load("bag", default: [])\nother.add(1)`,
    `${start}\nbag = load("old", default: [])\nsave [1] as "old"`,
    `${start}\nsave [1] as "bag"`,
    `function f {\n  let bag = [1]\n  save bag as "bag"\n}\nfunction g {\n${start}\n}\nf()\ng()`,
    // The variable is given what the type does not take.
    `${start}\nbag = fromJson("[]", default: null)`,
    `${start}\nbag.add(1)`,
    // No add to a written `list[object]` compiles yet (#3706).
    'let bag = load("bag", default: [])\nbag.add({n: 1})',
  ]) {
    const warnings = loadedWarnings(source).join("\n");
    assert.match(warnings, /heck that every element of /u, source);
    assert.doesNotMatch(warnings, /before '='/u, source);
  }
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
  compiles(loop('if askChoice "Stop?" { goto done }\n'));
  assert.deepEqual(messages(loop('if askChoice "Stop?" { exit }\n'), "TSV058"), []);
});
