import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";
import { pathToFileURL } from "node:url";

import { playScript } from "../../autoplayer/play.js";
import type { Report } from "../../autoplayer/report.js";

const root = mkdtempSync(join(tmpdir(), "kinds-"));
after(() => rmSync(root, { recursive: true }));

// Each 4242 of a script played here is a text once its program runs, as if the compiler had let a text through there,
// and each 4243 is 1.5. A text of the program can quote the line, so one in a text stays.
const hooks = registerHooks({
  load(url, context, next) {
    const loaded = next(url, context);
    if (!url.startsWith(pathToFileURL(root).href)) return loaded;
    const source = String(loaded.source).replaceAll(/"(?:[^"\\]|\\.)*"|\b424[23]\b/gu, (found) =>
      found === "4242" ? '"let through"' : found === "4243" ? "1.5" : found,
    );
    return { ...loaded, source };
  },
});
after(() => hooks.deregister());

async function played(source: string, steps = 60): Promise<Report> {
  const folder = mkdtempSync(join(root, "script-"));
  const path = join(folder, "main.tease");
  writeFileSync(path, source);
  const options = { seconds: 30, steps, seed: 1, patience: 20_000, off: new Set<string>() };
  return playScript(path, folder, options);
}

/** Each place that held several kinds, with each kind and the line that brought it; `*` where GOD had put it in. */
const told = ({ kinds }: Report): string[] =>
  kinds.map(
    ({ about, place, seen }) =>
      `${about} ${place}: ${seen
        .map(
          ({ kind, at, changed }) =>
            `${kind} ${at?.replace(/^.*:/u, "") ?? "-"}${changed === null ? "" : "*"}`,
        )
        .sort()
        .join(", ")}`,
  );
const watch = ({ watches }: Report) => watches.find(({ name }) => name === "kinds")!;

test("names a place that the compiler let another kind into, with the lines that brought each", async () => {
  const cases = [
    ["let n = 1\nn = 4242\nsay n\nexit", "compiler n: number 1, string 2"],
    // Two lines that no play has both of, and one line that brings now this and now that.
    [
      'let n = 1\nlet answer = askChoice "One", "Two"\nif answer == "One" { n = 2 } else { n = 4242 }\nsay n\nexit',
      "compiler n: number 1, number 3, string 3",
    ],
    [
      "global kept = 0\nfunction put(value) { kept = value }\nput(7)\nput(4242)\nsay kept\nexit",
      "compiler kept: number 1, number 2, string 2",
    ],
    // A round of a loop, a part of an object, an element that comes by a method or by `+=`, one value of two kinds.
    [
      "let last = 4242\nfor each in [1, 2] {\n  say each\n  each = last\n}\nexit",
      "compiler each: number 2, string 4",
    ],
    [
      "let shop = { price: 1 }\nshop.price = 4242\nsay shop.price\nexit",
      "compiler shop.price: number 1, string 2",
    ],
    [
      "let rows = []\nrows.add(1)\nrows[0] = 4242\nsay rows.length\nexit",
      "compiler rows[]: number 2, string 3",
    ],
    [
      "let rows = [1]\nrows += [4242]\nsay rows.length\nexit",
      "compiler rows[]: number 1, string 2",
    ],
    ["let rows = [1, 4242]\nsay rows.length\nexit", "compiler rows[]: number 1, string 1"],
    // By another name of the element, or of a speaker; seven steps deep.
    [
      "let rows = [{ n: 1 }]\nrows.first.n = 4242\nsay rows.length\nexit",
      "compiler rows[].n: number 1, string 2",
    ],
    [
      "speaker vera { score: 1 }\nfunction adjust(who, by) { who.score = by }\nadjust(vera, 4242)\nsay vera.score\nexit",
      "compiler vera.score: number 1, string 2",
    ],
    [
      "let book = { weeks: [{ days: [{ scores: [{ points: 1 }] }] }] }\nlet copy = book\ncopy.weeks[0].days[0].scores[0].points = 4242\nsay copy.weeks.length\nexit",
      "compiler copy.weeks[].days[].scores[].points: number 2, string 3",
    ],
    // Against a written type, also where no other line ever brings what belongs there.
    ["let n: integer = 4242\nsay n\nexit", "compiler n: string 1"],
    [
      "let rows: integer[] = [1, 4243]\nsay rows.length\nexit",
      "compiler rows[]: number that is not whole 1",
    ],
  ] as const;
  const found = [];
  for (const [source] of cases) found.push([source, ...told(await played(source))]);
  assert.deepEqual(found, cases);
});

test("counts each store once for a kind, however many values of the list have it", async () => {
  const source =
    "let rows = [1, 4242, 2, 4242]\nrepeat 2 {\n  rows = [1, 2]\n}\nsay rows.length\nexit";
  const [found] = (await played(source, 0)).kinds;
  assert.deepEqual(
    found!.seen.map(({ kind, visits }) => [kind, visits]),
    [
      ["number", 2],
      ["string", 1],
      ["number", 1],
    ],
  );
});

test("says nothing of a place that holds what the language lets it hold", async () => {
  for (const source of [
    'let n = 1\nn = 2.5\nlet word: string? = null\nword = "a"\nsay word\nexit',
    'let either: integer | string = 1\neither = "a"\nsay either\nexit',
    // Helpers that take a number from one line and a text from another, also through other helpers and a bare `list`.
    `function last(value) {
  let kept = value
  return kept
}
function through(value) { return last(value) }
function put(row: list, value) {
  row[0] = value
  return row
}
say through(1)
say through("a")
say put([1], 2).length
say put(["a"], "b").length
exit`,
  ])
    assert.deepEqual(told(await played(source)), [], source);
  // A line that fails before it stores brings nothing.
  const failed = await played(
    "function early { score = 1 }\nearly()\nlet score = 0\nsay score\nexit",
  );
  assert.equal(watch(failed).looks, 0);
});

test("knows which call a function's variables belong to, also in a copy of a session and in a block", async () => {
  const source = (second: string) => `function goOn {
  let answer = askChoice "Go on", "Leave"
  if answer == "Leave" { exit }
}
function ask(first, second) {
  let kept = first
  timer async 1 s {
    kept = second
  }
  goOn()
  kept = second
  say kept
}
ask("a", "b")
wait 2 s
ask(1, ${second})
exit`;
  const right = await played(source("2"), 300);
  assert.deepEqual(told(right), []);
  assert.equal(watch(right).lost, 0);
  assert.deepEqual(told(await played(source("4242"), 300)), [
    "compiler kept: number 6, string 11, string 8",
  ]);
  // Pausing the timer in the call runs its block first, which calls a function too.
  const paused = await played(`function help { say "help", instant }
function show(value, left: integer? = 8) {
  let kept = value
  say kept, instant
}
let countdown = timer async 1 s
timer async 5 ms {
  countdown.stop()
  countdown = timer(duration: 5 ms, async: true, persist: true) {
    help()
    wait 1 ms
  }
}
wait 10 ms
show(1, countdown.pause())
show("a")
wait 50 ms
exit`);
  assert.deepEqual([told(paused), watch(paused).lost], [[], 0]);
});

test("tells a place that takes what comes from outside from a fault, and names what it put in itself", async () => {
  for (const [source, expected] of [
    // Nobody wrote what is stored: a number and a text are both right there.
    [
      'let data = fromJson("{\\"a\\": null}", default: dict{})\nsay "${data.length}"\nexit',
      ["outside data[]: number 1*, string 1*"],
    ],
    // The script's own values in a dict that came from outside: anything may be beside anything.
    [
      'let data = fromJson("{}", default: dict{})\ndata["volume"] = 6\ndata["name"] = 4242\nsay "ok"\nexit',
      ["unsure data[]: number 2, string 3"],
    ],
    // The same under the name `values`, and through another name of a speaker.
    [
      'let packet = { values: fromJson("[1, \\"skip\\"]", default: []) }\nfor row in packet.values { say toJson(row) }\nexit',
      [
        "outside packet.values[]: boolean 1*, number 1, string 1",
        "outside row: boolean 2*, number 2, string 2",
      ],
    ],
    [
      'speaker vera { scores: [] }\nlet other = vera\nother.scores = fromJson("[1, \\"skip\\"]", default: [])\nfor row in vera.scores { say toJson(row) }\nexit',
      [
        "outside vera.scores[]: boolean 3*, number 3, string 3",
        "outside row: boolean 4*, number 4, string 4",
      ],
    ],
    // One drawn from it.
    [
      'let data = fromJson("[1, \\"skip\\"]", default: [])\nrepeat 12 {\n  let row = data.random()\n  say toJson(row)\n}\nexit',
      [
        "outside data[]: boolean 1*, number 1, string 1",
        "outside row: boolean 3*, number 3, string 3",
      ],
    ],
    // What comes from outside only says which way play goes.
    [
      'let data = fromJson("{\\"on\\": true}", default: dict{})\nlet n = 1\nif data["on"] == true { say "On" } else { n = 4242 }\nsay n\nexit',
      ["unsure n: number 2, string 3*", "outside data[]: boolean 1, number 1*, string 1*"],
    ],
    // Which part this is changes each time.
    [
      'let a = { n: 1, inner: { inner: { n: "deep" } } }\nrepeat 2 { a = a.inner }\nsay "done"\nexit',
      ["unsure a.n: number 1, string 2"],
    ],
    // The default says what comes, so the run takes nothing else, and a text there is a fault.
    [
      'let data = fromJson("{}", default: { volume: 5 })\nfunction put(value) { data.volume = value }\nput(6)\nput(4242)\nsay "ok"\nexit',
      ["compiler data.volume: number 1, number 2, string 2"],
    ],
  ] as const)
    assert.deepEqual(told(await played(source)), expected, source);
});
