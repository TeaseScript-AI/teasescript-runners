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
  const [typed, timer, refused, media, endless, ...more] = ran.stdout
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
  assert.match(endless.limited, /more than 4 s|too busy/);
});
