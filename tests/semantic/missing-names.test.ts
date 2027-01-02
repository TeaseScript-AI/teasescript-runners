import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileProject } from "../../src/compiler.js";
import { looksMisspelled } from "../../src/nearest-name.js";
import { skipping } from "../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// A name that no line of the script fills in (V30 §25 and §40, ADR 0021 rule 4.6, #9434): a warning, and a hint where the
// name may come from outside and looks like one that a line fills in.

/** The diagnostics of a project whose `main.tease` is `main`, as `warning TSV081 2:4`, another file's with its path. */
function found(main: string, others: Readonly<Record<string, string>> = {}): string[] {
  return messages(main, others).map(([place]) => place);
}

function messages(main: string, others: Readonly<Record<string, string>> = {}) {
  const files = Object.entries({ "main.tease": `${main}\nexit`, ...others });
  return compileProject(files.map(([path, source]) => ({ path, source }))).diagnostics.map(
    ({ path, severity, code, span, message }) =>
      [
        `${severity} ${code} ${path === "main.tease" ? "" : `${path} `}${span.start.line + 1}:${span.start.column + 1}`,
        message,
      ] as const,
  );
}

const GAME = 'let game = dict{ "mood": "calm" }\n';
const OUTSIDE =
  'let text = askText "JSON?"\nlet game = fromJson(text, default: dict{ "mood": "calm" })\n';

test("a key that no line adds is a warning at a test of it, and another at a use of it", () => {
  for (const [line, wanted] of [
    ['if game["moood"] is string { say "x" }', "warning TSV081 2:4"],
    ['if "calm" != game["moood"] { say "x" }', "warning TSV081 2:14"],
    ['if game["moood"] == game["mood"] { say "x" }', "warning TSV081 2:4"],
    ['switch game["moood"] { case "calm" { say "x" } }', "warning TSV081 2:8"],
    ['say game.contains("moood")', "warning TSV081 2:5"],
    ['say game.get("moood", default: "x")', "warning TSV081 2:5"],
    ['say game["moood"]', "warning TSV043 2:5"],
    // (a calculation inside a comparison stops)
    ['if game["moood"] + "x" == "y" { say "x" }', "warning TSV043 2:4"],
    ['game.remove("moood")', "warning TSV043 2:1"],
    ['game["moood"] += "x"', "warning TSV043 2:1"],
  ] as const) {
    assert.deepEqual(found(GAME + line), [wanted], line);
    assert.deepEqual(
      found(GAME + line.replace("moood", "mood")).filter((each) => !each.includes("TSV065")),
      [],
      line,
    );
  }
});

test("a key is filled in wherever a line of the project adds it", () => {
  const read = 'if game["door"] == "open" { say "x" }';
  for (const lines of [
    `if chance(50) { game["door"] = "open" }\n${read}`,
    `open()\n${read}\nfunction open { game["door"] = "open" }`,
    `let key = "door"\ngame[key] = "open"\n${read}`,
    `let key = askText "Key?"\ngame[key] = "open"\n${read}`,
    `if chance(50) { game = dict{ "door": "open" } }\n${read}`,
    `if chance(50) { game = fresh() }\n${read}\nfunction fresh { return dict{ "door": "open" } }`,
    `if false { game["door"] = "open" }\n${read}`,
  ])
    assert.deepEqual(
      found(GAME + lines).filter((each) => !each.includes("TSV065")),
      [],
      lines,
    );
  assert.deepEqual(
    found(`global game = dict{ "mood": "calm" }\ncall "b.tease"\n${read}`, {
      "b.tease": 'game["door"] = "open"\nend',
    }),
    [],
  );
  const twice = 'global game = dict{ "door": "open" }, default: dict{ "mood": "calm" }\n';
  assert.deepEqual(found(twice + read), []);
  assert.deepEqual(found(`${twice}say game.contains("dooor")`), ["warning TSV081 2:5"]);
});

test("taking keys out, changing one of its values, and changing a copy add no key", () => {
  for (const line of [
    'game.remove("mood")',
    "game.clear()",
    'let copy = game\ncopy["door"] = "open"',
  ]) {
    const at = line.split("\n").length + 2;
    assert.deepEqual(
      found(`${GAME}${line}\nsay game.contains("door")`),
      [`warning TSV081 ${at}:5`],
      line,
    );
  }
  assert.deepEqual(
    found('let game = dict{ "mood": [1] }\ngame["mood"].add(2)\nsay game.contains("door")'),
    ["warning TSV081 3:5"],
  );
});

test("a key that a call or a copy brings to a dict is not missed", () => {
  assert.deepEqual(
    found(
      `${GAME}say look(game)\nsay look(dict{ "door": "red" })\nfunction look(g: dict[string, string]) { return g.contains("door") }`,
    ),
    [],
  );
  assert.deepEqual(
    found(`${GAME}let copy = game\ncopy["door"] = "red"\nsay copy.contains("door")`),
    [],
  );
  assert.deepEqual(found('let toys = ["mood"]\nlet has = toys.contains("moood")\nsay has'), []);
});

test("the warning for a missing key stands in place of the one for code that it keeps from running", () => {
  for (const [lines, wanted] of [
    ['if game.contains("moood") { say "x" }', ["warning TSV081 2:4"]],
    ['if not game.contains("moood") { say "x" } else { say "y" }', ["warning TSV081 2:8"]],
    ['while game.contains("moood") { say "x" }', ["warning TSV081 2:7"]],
    ['if game["moood"] is null { say "x" } else { say "y" }', ["warning TSV081 2:4"]],
    ['if game["moood"] == null { say "x" } else { say "y" }', ["warning TSV081 2:4"]],
    // (another part of the condition decides it, or the missing key alone keeps the other part from deciding)
    [
      'let door = "red"\nif door is integer and not game.contains("moood") { say "x" }',
      ["warning TSV081 3:28", "warning TSV065 3:53"],
    ],
    [
      'let door = "red"\nif door is integer or game.contains("moood") { say "x" }',
      ["warning TSV081 3:23"],
    ],
    ['if game.contains("moood") { say "x" } else { exit }\nsay "y"', ["warning TSV081 2:4"]],
    // (an exit that never runs is always told of)
    ['if game.contains("moood") { exit }\nsay "y"', ["warning TSV081 2:4", "warning TSV066 2:29"]],
  ] as const)
    assert.deepEqual(found(GAME + lines), wanted, lines);
  const scene =
    'global game = dict{ "mood": "calm" }\nif game.contains("moood") { call "b.tease" }';
  // (a file starts nowhere else, and what follows its own end never runs with the key either)
  assert.deepEqual(found(scene, { "b.tease": 'say "x"\nend\nsay "y"' }), [
    "warning TSV081 2:4",
    "warning TSV065 b.tease 3:1",
  ]);
});

test("a test that a helper hides is not told, and keeps the warning for the code behind it", () => {
  const id = "\nfunction id(value) { return value }";
  assert.deepEqual(
    found(`${GAME}say game.contains("moood")\nif id(game).contains("moood") { say "x" }${id}`),
    ["warning TSV081 2:5", "warning TSV065 3:33"],
  );
});

test("asking for the names takes nothing from another check's work", () => {
  // (a text near the longest that the compiler follows, read once for the saved value and once for its color)
  assert.deepEqual(
    found(
      'let data = "x".repeat(2500000)\nsave data as "slot"\nsay "[color=wrong-color]${data.substring(0, 5)}[/color]"',
    ),
    ["error TSC008 3:5"],
  );
});

test("a name is read whatever stands before it", () => {
  const loaded = 'say load("levle", default: 1)';
  for (const [lines, warning, told] of [
    [`save 3 as "levle"\n${loaded}\nsave 5 as "level"`, "TSV081 2:10", false],
    [`let v = "v"\nsave 3 as "le\${v}le"\n${loaded}\nsave 5 as "level"`, "TSV081 3:10", false],
    [`save 5 as "level"\n${loaded}`, "TSV081 2:10", true],
    [`${GAME}say game["moood"]`, "TSV043 2:5", true],
  ] as const)
    // (names are read from the last line up, and the last one here leaves them work for 24 letters down to none)
    for (let size = 4_999_988; size <= 5_000_000; size += 1) {
      const costly = `${lines}\nlet data = "x".repeat(${size})\nsave data.substring(0, 2) as "log"`;
      assert.equal(found(costly).includes(`warning ${warning}`), told, `${size}: ${lines}`);
    }
});

test("a name that may come from outside is a hint, and only beside one that looks like it", () => {
  assert.deepEqual(messages(`${OUTSIDE}say game.contains("moood")`), [
    ["info TSV081 3:5", `There is a key "mood". Is "moood" the right one?`],
  ]);
  assert.deepEqual(found(`${OUTSIDE}say game.contains("door")`), []);
  const stats = 'let game = load("stats", default: { mood: "calm" })\n';
  assert.deepEqual(messages(`${stats}say game.moood is string`), [
    ["info TSV081 2:5", `There is a property "mood". Is "moood" the right one?`],
  ]);
  assert.deepEqual(found(`${stats}say game.door is string`), []);
});

test("a load of a name that no line saves is a warning where no line loads the saved one, else a hint", () => {
  const load = 'say load("levle", default: 1)';
  const asked = 'let x = askText "Name?"\n';
  for (const [lines, wanted] of [
    [`save 5 as "level"\n${load}`, ["warning TSV081 2:10"]],
    [`save 5 as "level"\n${load}\nsay load("level", default: 1)`, ["info TSV081 2:10"]],
    [`save 5 as "level"\n${load}\nsave 1 as ("levle")`, []],
    [`save 5 as "level"\n${load}\nif false { save 1 as "levle" }`, ["warning TSV065 3:12"]],
    [`save null as "level"\n${load}`, []],
    // (a near name that is no slip for it)
    ['save 5 as "game.min_time"\nsay load("game.max_time", default: 1)', []],
    [`const none = null\nsave none as "level"\n${load}`, []],
    [
      `const none = null\nsave 5 as "level"\nsave none as "levle"\n${load}`,
      ["warning TSV081 4:10"],
    ],
    [
      `save 5 as "level"\n${load}\nif false { say load("level", default: 1) }`,
      ["info TSV081 2:10", "warning TSV065 3:12"],
    ],
    [`${asked}save 5 as "level"\nsave 1 as "room\${x}"\n${load}`, ["warning TSV081 4:10"]],
    [`${asked}save 5 as "level"\nsay load("le\${x}el", default: 1)\n${load}`, ["info TSV081 4:10"]],
  ] as const)
    assert.deepEqual(found(lines), wanted, lines);
});

test("each message names what is missing and what looks like it", () => {
  const said = (main: string, others?: Readonly<Record<string, string>>): string[] =>
    messages(main, others).map(([, message]) => message);
  assert.deepEqual(said(`${GAME}say game["moood"]\nsay game.contains("door")`), [
    `'game' has no key "moood", and no line adds it. If the Tease reaches this use, it will stop with an error. There is a key "mood".`,
    `'game' has no key "door", and no line adds it, so this line never finds it. Its only key is "mood".`,
  ]);
  // (a warning that stands there already gets the name, and no hint beside it)
  assert.match(
    said('let game = load("stats", default: { mood: 1 })\nsay game.moood').join("\n"),
    /^'game' may not have property 'moood' here\..* There is a property "mood"\.$/u,
  );
  assert.deepEqual(
    said('call "b.tease"\nsay load("levle", default: 1)', { "b.tease": 'save 5 as "level"\nend' }),
    [
      `No line saves "levle", so this gives the default unless an older version of the script saved it. There is a "level", saved on line 1 of b.tease, and no line loads it.`,
    ],
  );
  assert.deepEqual(
    said('let old = load("Score", default: 0)\nsave load("score", default: old) as "score"'),
    [
      `No line saves "Score". There is a "score", saved on line 2. Is "Score" from an older version of the script?`,
    ],
  );
  // (a computed name may be this one, so no message says that no line saves it)
  assert.deepEqual(
    messages(
      'let x = askText "Name?"\nsave 5 as "level"\nsave 1 as "le${x}le"\nsay load("levle", default: 1)',
    ),
    [["info TSV081 4:10", `There is a "level", saved on line 2. Is "levle" the right one?`]],
  );
});

test("a message shows a long key cut, and at most ten keys", () => {
  const keys = Array.from({ length: 12 }, (_, at) => `k${at}: 1`).join(", ");
  const message = messages(
    `let game = dict{ ${keys} }\nsay game.contains("${"x".repeat(2_000)}")`,
  )[0]![1];
  assert.ok(message.startsWith(`'game' has no key "${"x".repeat(1_024)}…", and no line adds it`));
  assert.ok(message.endsWith('"k8", "k9", and 2 more.'));
});

test("a name that may be right looks misspelled by capitals, signs or one word that is near", () => {
  for (const [name, other] of [
    ["Job", "job"],
    ["game.level", "gameLevel"],
    ["stats.levle", "stats.level"],
  ] as const)
    assert.equal(looksMisspelled(name, other), true, name);
  for (const [name, other] of [
    ["game.max_time", "game.min_time"],
    ["toys.crop", "toys.rope"],
    ["pics_invalid", "pics_valid"],
    ["my.levle.mood", "my.level.moood"],
  ] as const)
    assert.equal(looksMisspelled(name, other), false, name);
});
test("only a save of what is surely not null offers its name", () => {
  const load = 'say load("levle", default: "easy")';
  const asked = 'let rank = askText "Rank?"\n';
  const about = (lines: string): string[] => found(lines).filter((each) => each.includes("TSV081"));
  for (const [lines, warned] of [
    [`${asked}save rank.find(/expert/) as "level"\n${load}`, false],
    [`save [null].random() as "level"\n${load}`, false],
    [`save nothing() as "level"\n${load}\nfunction nothing { return null }`, false],
    [`${asked}save rank.find(/expert/) otherwise "easy" as "level"\n${load}`, true],
    [
      `${asked}let hit = rank.find(/expert/)\nif hit is not null { save hit as "level" }\n${load}`,
      true,
    ],
    [`save "an expert".find(/expert/) as "level"\n${load}`, true],
    // (the asked name's own save may store something, so no message says that no line saves it)
    [`${asked}save "yes" as "level"\nsave rank.find(/easy/) as "levle"\n${load}`, false],
  ] as const) {
    assert.equal(about(lines).length, warned ? 1 : 0, lines);
    // (the hint, where a line loads the other name too)
    const both = lines.replace(load, `${load}\nsay load("level", default: "easy")`);
    assert.equal(about(both).length, warned ? 1 : 0, both);
  }
});

test("a save whose search was given up offers its name in no order", () => {
  // (a story's log of ordinary length: six such searches take more work than the known values have)
  const people = ["Alice", "Mo", "Dana", "Evelyn", "Alex", "Kai", "Sam", "Robin"];
  const log = Array.from(
    { length: 80 },
    (_, at) =>
      `${people[at % people.length]} walked along the old road to tower ${"abcdefgh"[at % 7]}.`,
  ).join(" ");
  const save = (what: string): string =>
    `save story.find(/[a-zA-Z ]{1,32} earned a ${what}/) as "${what}"`;
  const others = ["token", "bonus", "badge", "prize", "gem"].map(save);
  const script = (story: string, saves: readonly string[]): string =>
    [`let story = "${story}"`, ...saves, 'say load("metal", default: "iron")'].join("\n");
  assert.deepEqual(found(script(log, [save("medal"), ...others])), []);
  assert.deepEqual(found(script(log, [...others, save("medal")])), []);
  assert.deepEqual(found(script(`${log} Sam earned a medal.`, [...others, save("medal")])), [
    "warning TSV081 8:10",
  ]);
});
