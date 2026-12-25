import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { armedTest } from "../helpers/armed-test.js";

const { look, heldToList, unseenFaults, NO_FAULT, madeScript, madeSmall, sourceOf } =
  await armedTest();

test("the armed test sees each fault it plants in itself, and says so of one it does not see", () => {
  assert.deepEqual(unseenFaults(look), []);
  const unseen: string[] = unseenFaults(look, () => NO_FAULT);
  assert.equal(unseen.length, 4);
  for (const fault of unseen) assert.match(fault, /NOT SEEN/);
});

// (the difference leaves only null, #4309: once that is repaired, take another script of the lists)
const STOPS = `let ys = [null, 1]
let a = 1
if true {
  a = ys.difference([1])[0]
}
exit
`;
// (a timer's `display` checks its own store and warns)
const RIGHT = `let count: integer = 1
count = hostValue
say "\${count}", instant
let clock = timer async 1 s { say "over", instant }
clock.display = hostValue
clock.display = "hidden"
exit
`;
// (each call gives `kept` a type of its own, V30 §11, and so what it gives to `use` and `score`)
const OF_CALLS = `=== calls
@@ globals {"hostValue": 4}
function hold(value) {
  let kept = value
  return kept
}
function use(value) {
  let score = value
  say "\${score}", instant
}
hold("Sure")
use(hold(hostValue))
exit
`;
// (a built-in called twice and a loop's variable of the same name give no per-call type to the store, #4309)
const BUILT_IN = `=== built-in
function hold(value) { return value }
hold("Sure")
for whole in [hold(1)] { say whole, instant }
let rows = [{ a: 1, b: 1 }, { a: 1, b: 1 }]
let ys = [null, max(rows, by: "a")]
let whole = max(rows, by: "b")
if true {
  whole = ys.difference([1])[0]
}
exit
`;
const ENDS = `=== ends
@@ globals {"flag": true}
function first(value) {
  say value, instant
  exit
}
function second(value) {
  say value, instant
  exit
}
if flag { first(1) }
second("a")
exit
`;
const right = `=== right\n@@ globals {"hostValue": 4}\n${RIGHT}`;
const heldText = (text: string): string[] => heldToList(look, "a list", text);
const PLAIN = "=== plain\nlet x = 1\nsay x, instant\nexit\n";

test("a list fails on a stop it lacks, on one that comes no more and where nothing was watched", () => {
  assert.deepEqual(heldText(`=== known\n@@ expect store 4 (#4309)\n${STOPS}${right}`), []);
  const [added, ...others] = heldText(`=== new\n${STOPS}${PLAIN}`);
  assert.match(added!, /^new: NEW: store 4: /);
  assert.deepEqual(others, []);
  assert.deepEqual(heldText(PLAIN.replace("\n", "\n@@ expect store 1 (#4650)\n")), [
    "plain: listed, but stops no more: store 1",
  ]);
  // (one name in two functions is two reads)
  const first = "\n@@ expect read 2 value (#7018)\n@@ expect read 3 value (#7018)\n";
  assert.deepEqual(
    heldText(ENDS.replace("\n", first) + PLAIN).map((fault) => /^.*? value/.exec(fault)?.[0]),
    ["ends: NEW: read 6 value", "ends: NEW: read 7 value"],
  );
  assert.deepEqual(heldText('=== idle\nsay "x"\nexit\n'), [
    "NOTHING WAS WATCHED: stores: 0",
    "NOTHING WAS WATCHED: stores reached: 0",
    "NOTHING WAS WATCHED: reads: 0",
    "NOTHING WAS WATCHED: reads reached: 0",
  ]);
  assert.match(heldText("=== broken\nlet x = \nexit\n")[0]!, /^broken: not played whole: /);
  const wrong = (listed: string) =>
    `=== wrong\n@@ expect error ${listed} (#7978)\nlet x = 1\nx = "a"\nexit\n${right}`;
  assert.deepEqual(heldText(wrong("2 TSV041")), []);
  assert.deepEqual(heldText(wrong("1 TSV041")), [
    "wrong: another error: error 2 TSV041",
    "wrong: listed, but no more: error 1 TSV041",
  ]);
  assert.deepEqual(heldText(wrong("2 TSV041").replace('"a"', "2")), [
    "wrong: listed, but stops no more: error 2 TSV041",
  ]);
  assert.deepEqual(heldText(`=== long\nrepeat 999 { wait 1 ms }\nexit\n${PLAIN}`), [
    "long: not played whole: a play of it was cut off after 200 moves",
  ]);
});

test("a play that does not end is said, and keeps the wrong value it met before", async () => {
  const { look: hurried } = await armedTest(2_000);
  const source = STOPS.replace("exit", "while on {}\nexit");
  const { finds, missed } = hurried([{ path: "main.tease", source }], { globals: { on: true } });
  assert.deepEqual(
    finds.map(({ question, line }: { question: string; line: number }) => [question, line]),
    [["store", 3]],
  );
  assert.deepEqual(missed, ["a play of it does not end"]);
});

test("a seed makes one script on every tree, and a find in it is made small", () => {
  const { script } = madeScript("pairs", 7);
  assert.deepEqual(madeScript("pairs", 7).script, script);
  const calls = (made: unknown) => /^f\d+\(.*hostA/m.test(sourceOf(made));
  const seed = Array.from({ length: 50 }, (_, at) => at).find((at) =>
    calls(madeScript("pairs", at).script),
  );
  const small = madeSmall(madeScript("pairs", seed).script, true, calls);
  assert.match(sourceOf(small.script), /^f\d+\(.*hostA.*\)\nwait 9 ms\nexit\n$/);
});

test("the command prints a script with a find as a case it reads back, and counts a call's own type apart", (t) => {
  const folder = mkdtempSync(join(tmpdir(), "armed-test-tool-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const file = join(folder, "cases.txt");
  const other = `=== known\n@@ clock 2042-06-08T12:00:00Z\n@@ file other.tease\nexit\n@@ file main.tease\n`;
  writeFileSync(file, other + STOPS + right + OF_CALLS + BUILT_IN);
  const tool = fileURLToPath(new URL("../../../tools/armed-test.mjs", import.meta.url));
  const ran = spawnSync(process.execPath, [tool, "--cases", file], { encoding: "utf8" });
  assert.equal(ran.status, 1, ran.stderr);
  const [printed, counts] = ran.stdout.split(/^(?=\{)/m);
  const { finds } = JSON.parse(counts!);
  assert.deepEqual([finds.store, finds.untold], [2, 0]);
  assert.ok(finds["of a call's own type"] >= 2);
  assert.deepEqual(printed!.match(/^=== .*|^@@ clock.*/gm), [
    "=== known",
    "@@ clock 2042-06-08T12:00:00Z",
    "=== built-in",
  ]);
  assert.deepEqual(heldText(printed!), []);
});
