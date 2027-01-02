import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

// The compiled test runs from dist/tests; the tool lives in tools/ at the checkout root.
const probe = fileURLToPath(new URL("../../../tools/probe.mjs", import.meta.url));

const CASES = `=== typed
@@ expect the number typed
@@ answers ["4"]
let a = askNumber("How many?")
say "You said \${a}"
exit
=== timer runs while the player waits
@@ answers [{"waitMs": 3000}, "Go"]
timer async 2 s {
  say "ring"
}
showButton "Go"
say "gone"
exit
=== refused by the compiler
let x = toInteger("a")
exit
=== media ends before a later timer
@@ media {"a.mp3": 1500}
timer async 1.75 s {
  say "late"
}
playAudio "a.mp3"
exit
=== wrong answers, then right ones
@@ answers [{"lead": "Bo", "size": 4}, "Lead", "lead", "Bo", "size", "4", "OK", "yes", "Yes"]
let party = askForm "Your party", fields: { lead: { type: "text" }, size: { type: "integer" } }
let on = askChoice "Yes", "No"
exit
=== a text, a press and a password, then a text where a picture is asked
@@ answers ["a note", "OK", "abc", "a note", "Skip", {"kind": "image", "reference": "photo-1"}]
let note = importText()
showPopup "Stand there."
let secret = askPassword("Which word?")
say "\${note}, \${secret}"
let picture = askImage("Show me.")
exit
=== never ends
@@ globals {"on": true}
while on {
}
exit
`;

test("probe --play answers a script as a player does, and gives each case's messages, lines and end", (t) => {
  const folder = mkdtempSync(join(tmpdir(), "probe-play-tool-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const file = join(folder, "cases.txt");
  writeFileSync(file, CASES);
  const ran = spawnSync(process.execPath, [probe, "--play", "--json", file], {
    encoding: "utf8",
    timeout: 60_000,
  });
  assert.equal(ran.status, 0, ran.stderr);
  const [typed, timer, refused, media, wrong, plain, endless, ...more] = ran.stdout
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  assert.equal(more.length, 0);
  // (what a request carries is the interaction's own business)
  const lines = (record: { lines: string[] }) =>
    record.lines.filter((line) => !line.startsWith("requested"));
  assert.deepEqual(lines(typed), ["say: How many?", "player: 4", "say: You said 4", "exit"]);
  assert.equal(typed.end, "halted");
  assert.equal(typed.restore, undefined);
  assert.deepEqual(lines(timer), [
    "settled timer: finished",
    "say: ring",
    "player: Go",
    "say: gone",
    "exit",
  ]);
  assert.equal(timer.end, "halted at 3000 ms");
  assert.deepEqual(refused.diagnostics[0].slice(0, 3), ["error", "TSV043", "1:19"]);
  assert.equal(refused.plan, null);
  assert.equal(media.end, "halted at 1500 ms");
  assert.doesNotMatch(media.lines.join("\n"), /late/);
  assert.deepEqual(lines(wrong), [
    "say: Your party",
    'answer {"lead":"Bo","size":4} refused: a form is answered field by field: ["lead", "Bo", "size", "4", "OK"]',
    'answer "Lead" refused: nothing here takes that text; taken here: "OK", "lead", "size"',
    "player: lead: Bo, size: 4",
    'answer "yes" refused: invalidPayload (That is wrong. Type the exact text of one button, or use the choice buttons.); taken here: "Yes", "No"',
    "player: Yes",
    "exit",
  ]);
  assert.deepEqual(lines(plain), [
    "say: Which word?",
    "say: a note, ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    "say: Show me.",
    'answer "a note" refused: nothing here takes that text; taken here: {"kind": "image", "reference": "photo-1"}',
    'answer "Skip" refused: invalidPayload (This image request cannot be skipped, so it needs an image.); taken here: {"kind": "image", "reference": "photo-1"}',
    "player: Image",
    "exit",
  ]);
  assert.match(endless.limited, /more than 4 s|too busy/);
});

test("probe --play --saves-from goes on with a build's saves by an engine of that same build, live and in Debug, to the same end", (t) => {
  const folder = mkdtempSync(join(tmpdir(), "probe-saves-from-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const file = join(folder, "cases.txt");
  writeFileSync(file, CASES);
  const root = fileURLToPath(new URL("../../..", import.meta.url));
  const only = "timer runs while the player waits,media ends before a later timer";
  const args = ["--play", "--saves-from", root, "--json", "--only", only, file];
  const ran = spawnSync(process.execPath, [probe, ...args], { encoding: "utf8", timeout: 60_000 });
  assert.equal(ran.status, 0, ran.stderr);
  const builds = ran.stdout
    .trim()
    .split("\n")
    .flatMap((line) => JSON.parse(line).builds);
  assert.deepEqual(
    builds.map(({ form, end }) => `${form} ${end}`),
    [
      "release halted at 3000 ms",
      "debug halted at 3000 ms",
      "release halted at 1500 ms",
      "debug halted at 1500 ms",
    ],
  );
  for (const { waits, saves } of builds) {
    assert.ok(waits > 0);
    assert.deepEqual(saves, [{ from: 1, to: waits, answer: "same" }]);
  }
});
