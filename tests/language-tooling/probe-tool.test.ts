import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import baseTest from "node:test";
import { CHILD_BOUND_MS } from "../helpers/child-bound.js";
import { skipping } from "../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// The compiled test runs from dist/tests; the tool lives in tools/ at the checkout root.
const probe = fileURLToPath(new URL("../../../tools/probe.mjs", import.meta.url));

function runProbe(source: string, args: readonly string[], timeout?: number) {
  return spawnProbe([...args, "-"], source, timeout);
}

/** (60 s by default, so that a probe that hangs in every test fails them all before the runner stops the file.) */
function spawnProbe(args: readonly string[], input?: string, timeout = 60_000) {
  const child = spawnSync(process.execPath, [probe, ...args], { input, encoding: "utf8", timeout });
  return { status: child.status, stdout: child.stdout, stderr: child.stderr };
}

test("probe reports compile errors with 1-based positions and exits 1", () => {
  const result = runProbe('let x = toInteger("a")\nexit\n', []);
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stdout, /^<stdin>:1:19 error TSV043 /m);
});

test("probe --run moves past an authored reading time", () => {
  const result = runProbe('say "a", 2 s\nsay "b"\nexit\n', ["--run"]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^say: b$/m);
  assert.match(result.stdout, /^halted, script time 2000 ms$/m);
});

test("probe --run stops at a timer's button before a later deadline passes", () => {
  const source =
    'timer async 1 s {\n  showButton "Continue", timeout: 1 s\n  say "after button"\n}\n' +
    'wait 10 s\nsay "after wait"\nexit\n';
  const result = runProbe(source, ["--run"]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^waiting, script time 1000 ms, waiting for button$/m);
  assert.doesNotMatch(result.stdout, /after button|after wait/);
});

test("probe --run reads the given clock in the given time zone as script time passes", () => {
  // Amsterdam keeps summer time (UTC+2) until 2026-10-25.
  const result = runProbe('say "${getDateTime()}"\nwait 90 s\nsay "${getTime()}"\nexit\n', [
    "--run",
    "--clock",
    "2026-10-04T16:30:00Z",
    "--zone",
    "Europe/Amsterdam",
  ]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^say: 2026-10-04 18:30$/m);
  assert.match(result.stdout, /^say: 18:31:30$/m);
});

test("probe refuses a clock or time zone it cannot use", () => {
  for (const [option, value] of [
    // Date.parse alone would move this on to March 2.
    ["--clock", "2026-02-30T12:00:00Z"],
    // Date.parse alone would read this in the host's own time zone.
    ["--clock", "2026-10-04T18:30:00"],
    ["--zone", "Mars/Base"],
  ] as const) {
    const result = runProbe("exit\n", ["--run", option, value]);
    assert.equal(result.status, 2, `${option} ${value}`);
    assert.ok(result.stderr.includes(value), result.stderr);
    assert.equal(result.stdout, "");
  }
});

test("probe --run runs a folder or several files as a project from its main.tease", () => {
  const directory = mkdtempSync(join(tmpdir(), "probe-project-"));
  try {
    mkdirSync(join(directory, "scenes"));
    const file = (path: string, source: string) => writeFileSync(join(directory, path), source);
    file(
      "main.tease",
      'say "start"\ncall "scenes/intro.tease"\nsay "back"\ngoto "scenes/end.tease"\n',
    );
    file("scenes/intro.tease", 'say "intro"\nend\n');
    file("scenes/end.tease", 'say "end"\nexit\n');
    const folder = spawnProbe(["--run", directory]);
    assert.equal(folder.status, 0, folder.stderr);
    assert.match(folder.stdout, /^say: start\nsay: intro\nsay: back\nsay: end\nexit\nhalted$/m);
    // Only the given files, at their paths from the folder that holds them both.
    const files = spawnProbe([
      join(directory, "scenes", "intro.tease"),
      join(directory, "main.tease"),
    ]);
    assert.equal(files.status, 0, files.stderr);
    assert.match(files.stdout, /^main\.tease:4:6 warning TSV082 .*'scenes\/end\.tease'/m);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("probe --run reads the player profile a JSON file gives", () => {
  const directory = mkdtempSync(join(tmpdir(), "probe-player-profile-"));
  try {
    const file = join(directory, "player-profile.json");
    writeFileSync(file, '{"firstName": "Alex", "gender": "female", "petNames": ["puppy", "pet"]}');
    const source =
      'say "${playerProfile.firstName}, ${playerProfile.heShe}, ${playerProfile.petNames[1]}"\n' +
      'player.copyFrom(playerProfile)\nsay "${player.firstName}"\nexit\n';
    const result = runProbe(source, ["--run", "--player-profile", file]);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /^say: Alex, she, pet$/m);
    assert.match(result.stdout, /^say: Alex$/m);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("probe refuses a player profile it cannot use", () => {
  const directory = mkdtempSync(join(tmpdir(), "probe-player-profile-"));
  try {
    for (const [name, content, reason] of [
      ["not-json.json", '{"firstName": "Alex",}', "JSON"],
      // The session's own check: a name list is a list of texts.
      ["text-list.json", '{"petNames": "puppy"}', "playerProfile.petNames"],
      ["missing.json", null, "ENOENT"],
    ] as const) {
      const file = join(directory, name);
      if (content !== null) writeFileSync(file, content);
      const result = runProbe("exit\n", ["--run", "--player-profile", file]);
      assert.equal(result.status, 2, name);
      assert.ok(result.stderr.includes(`--player-profile ${file}: `), result.stderr);
      assert.ok(result.stderr.includes(reason), result.stderr);
      assert.equal(result.stdout, "");
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("probe --json output stays complete through a pipe", () => {
  // Far more than comes through an early exit (on Linux 146,176 bytes did), which would cut the JSON off: long lines, as
  // each event costs time.
  const line = "x".repeat(2_000);
  const source = `for i in 1..=300 { say "${line}", instant }\nexit\n`;
  const result = runProbe(source, ["--run", "--json"], CHILD_BOUND_MS);
  assert.equal(result.status, 0, result.stderr);
  assert.ok(result.stdout.length > 500_000);
  const output: { run: { status: string; events: string[] } } = JSON.parse(result.stdout);
  assert.equal(output.run.status, "halted");
  assert.equal(output.run.events.at(-1), "exit");
});

test("probe --run stops at the first player interaction", () => {
  const result = runProbe('let n = askInteger "How many?"\nsay "${n}"\nexit\n', ["--run"]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^waiting, waiting for \w+$/m);
  assert.doesNotMatch(result.stdout, /^halted/m);
});

test("probe --run plays generated code, which counts no steps, and stops a busy loop itself", () => {
  // Generated code has no step limit (no TSR037, ADR 0027 §2): the loop runs on until the probe stops it.
  const result = runProbe("wait 1 s\nlet i = 0\nwhile i >= 0 {\n  i = i + 1\n}\nexit\n", ["--run"]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^running, script time 1000 ms, stopped by the probe /m);
});

test("probe --run reports a runtime failure and exits 3", () => {
  const result = runProbe('let parts = "x,abc".split(",")\nsay "${toInteger(parts[1])}"\nexit\n', [
    "--run",
  ]);
  assert.equal(result.status, 3, result.stderr);
  assert.match(result.stdout, /^runtime failure TSR058 at <stdin>:2:/m);
  assert.match(result.stdout, /^failed$/m);
});
