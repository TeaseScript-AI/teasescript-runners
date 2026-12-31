import assert from "node:assert/strict";
import test from "node:test";

import { NamesWatch, neverThere, type Seen } from "../../autoplayer/names-watch.js";
import { type Report, textOf } from "../../autoplayer/report.js";
import { played, playedIn } from "../helpers/autoplayer/let-through.js";

/** Each name that was never there, with what would have held it, the lines that asked and the name like it. */
const told = ({ names }: Report): string[] =>
  names!.never
    .map(({ holder, name, at, near }) => {
      const lines = at.map((line) => line.replace(/^.*:/u, "")).join(" ");
      return `${holder} ${name} ${lines}${near === null ? "" : `, like ${near}`}`;
    })
    .sort();

test("tells a name that the script asks for and that no play ever held", async () => {
  // `answer` is one of a hundred, so that the way that fills `feeling` is a rare one.
  const story = (rare: string): string => `let game = fromJson("{}", default: dict{})
let answer = askInteger("How many?")
game["mood"] = "calm"
if answer == 73 { ${rare} }
if game["feeling"] is string { say "It shows." } else { say "Nothing shows." }
save answer as "level"
for key in ["levle", "page", "page"] { if load(key, default: 1) == 1 { say "You start over." } }
exit`;
  const wrong = await played(story('say "Right."'), 200);
  assert.deepEqual(told(wrong), ["dict feeling 5", "save levle 7, like level", "save page 7"]);
  const text = textOf(wrong);
  const times = (name: string): number =>
    wrong.names!.never.find((each) => each.name === name)!.times;
  assert.equal(times("page"), 2 * times("levle"));
  assert.ok(text.includes(`"page" ${times("page")} times, "levle" ${times("levle")} times (`));
  assert.match(text, /no play ever held: 3\n[^]* {4}in a dict, asked by \S+:5: "feeling" \d+ t/u);
  assert.deepEqual(told(await played(story('game["feeling"] = "good"'), 200)), [
    "save levle 7, like level",
    "save page 7",
  ]);
});

test("knows every way to ask for a name, and every way for one to be there", async () => {
  // GOD types no JSON.
  const asked = await played(`let person = { name: "Vera" }
save person as "kept"
let rows = [person]
let game = dict{ "a": dict{ "b": 1 } }
let bag = dict{ "key": "gold" }
let given = askText "Your save?"
let read = fromJson(given, default: dict{})
let known = fromJson("{\\"c\\": [{ \\"d\\": 1 }]}", default: dict{})
say bag.get("one", default: "none")
if bag.contains("two") { say "Two" }
if game["a"]["three"] is integer { say "Three" }
if known["c"][0]["four"] is integer { say "Four" }
if known["c"][0]["d"] is integer { say "D" }
if known["d"] is integer { say "D" }
let five: string? = load("five", default: null)
if read["b"] is integer { say "B" }
if rows.first is object { say "Row" }
let kept = load("kept", default: { name: "" })
if kept.age is integer { say "Age" }
function later(key) {
  wait 1 ms
  return key
}
if kept.six[later("seven")] is integer { say "Six" }
if game["eight"][later("b")] is integer { say "Eight" }
exit`);
  assert.deepEqual(told(asked), [
    "dict eight 25",
    "dict four 12",
    "dict one 9",
    "dict three 11",
    "dict two 10",
    "object age 19",
    "object six 24",
    "save five 15",
  ]);
  assert.deepEqual(asked.names!.defaultedJson, ["main.tease:7"]);
  // What a default completes was there and what it replaces was not; an ask's own arguments are none of the script's, and
  // a saved `null` is no key.
  const base = 'dict{ "base": { score: 0, keep: "old" } }';
  const held = await played(`let book = dict{ "start": 1 }
if book.contains("visit") { say "Visit" }
if book.contains("gone") { say "Gone" }
let kept = fromJson("{\\"visit\\": { \\"keep\\": \\"ok\\", \\"score\\": \\"wrong\\" }}", default: ${base})
let lost = fromJson("{\\"gone\\": { \\"keep\\": \\"ok\\" }}", default: ${base})
let nothing: integer? = null
save nothing as "one"
save 2 as "two"
save null as "two"
let rows = [
  load("one", default: 1),
  load("two", default: 2),
  load("three", default: 3)
]
let form = askForm "Who?", fields: { town: "Here" }
let line = linearRegression([1, 2])
save { x: 1 } as "form"
let saved = load("form", default: { x: 1 })
if saved.town is string { say "Town" }
if saved.slope is number { say "Slope" }
if saved.message is string { say "Message" }
for text in ["no JSON", "[]"] { say fromJson(text, default: [1]).length }
exit`);
  assert.deepEqual(told(held), [
    "dict gone 3",
    "object message 21",
    "save one 11",
    "save three 13",
  ]);
  assert.deepEqual(held.names!.defaultedJson, ["main.tease:4", "main.tease:5"]);
  // GOD tries a "red" there: `proof` is saved in that play alone, and what only that play asks for does not count.
  const changed = `function fetch(key) { return load(key, default: 1) }
let x = fetch("level")
if x == "red" {
  save 3 as "proof"
  say load("other", default: 0)
}
say load("proof", default: 0)
exit`;
  for (const [off, names] of [
    ["", ["level 1"]],
    ["kinds", ["level 1", "proof 1"]],
  ] as const) {
    const { never } = (await played(changed, 0, { off })).names!;
    assert.deepEqual(never.map(({ name, times }) => `${name} ${times}`).sort(), names);
  }
  assert.equal((await playedIn(changed, 0, { off: "names" })).script.names.looks, 0);
});

test("tells of two runs only what neither held, and leaves out what one may have held unseen", () => {
  const run = (asked: readonly string[], save: readonly string[], isFull = false): Seen => ({
    never: asked.map((name) => ({ holder: "save", name, at: ["main.tease:1"], times: 1 })),
    held: { save, dict: [], object: [] },
    full: isFull ? ["save"] : [],
  });
  const merged = (...runs: readonly Seen[]): readonly unknown[] => {
    const { never, unsure } = neverThere(runs);
    return [...never.map(({ name, near, by }) => [name, near, by.join()]), unsure];
  };
  const asks = run(["levle", "end"], ["start"]);
  for (const [other, answer] of [
    [run(["end"], ["level"]), [["end", null, "0,1"], ["levle", "level", "0"], 0]],
    [run([], ["end"]), [["levle", null, "0"], 0]],
    // One that asked itself knows, however much it held.
    [run(["end"], ["level"], true), [["end", null, "0,1"], 1]],
    // `max` is no slip for `min`.
    [
      run(["game.max"], ["game.min"]),
      [["levle", null, "0"], ["end", null, "0"], ["game.max", null, "1"], 0],
    ],
  ] as const)
    assert.deepEqual(merged(asks, other), answer);
  // A name that comes when no more can be kept is there all the same.
  const names = new NamesWatch(
    () => false,
    () => "",
  );
  for (const name of ["late", "never"]) names.asks("dict", name, 0);
  for (let each = 0; each < 6_000; each += 1) names.holds("dict", `key${each}`);
  names.holds("dict", "late");
  names.asks("dict", "late", 0);
  names.asks("dict", "key1", 0);
  const seen = names.seen(String);
  assert.deepEqual(
    [seen.never.map(({ name }) => name), seen.full, names.lost],
    [["never"], ["dict"], 1],
  );
});
