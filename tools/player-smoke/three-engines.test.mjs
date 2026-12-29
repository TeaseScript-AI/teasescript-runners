import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { layOut, readOptions, submitArgs } from "./three-engines.mjs";

// What the scenarios are played with needs a build: tests/player/three-engines-plays.test.ts.

const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const WHO = ["--owner", "o", "--campaign", "c"];

test("a command names its module, its trees and what plays; a wrong one says what is wrong", () => {
  const options = readOptions(["dir/my.mjs", COMMIT, `${COMMIT}+fix/a+b.patch`, ...WHO]);
  assert.deepEqual(options.trees, [
    { commit: COMMIT, patch: null, label: "0123456789" },
    { commit: COMMIT, patch: "fix/a+b.patch", label: "0123456789+a+b.patch" },
  ]);
  assert.deepEqual(options.engines, ["chromium", "firefox", "webkit"]);
  assert.deepEqual(readOptions([...WHO, "--wait", "0123456789ab"]).ids, ["0123456789ab"]);
  for (const [argv, wrong] of [
    [["my.mjs", COMMIT], /--owner and --campaign/u],
    [["my.mjs", ...WHO], /a commit/u],
    [["my.mjs", COMMIT, COMMIT, ...WHO], /two trees are both 0123456789/u],
    [["my.mjs", COMMIT, ...WHO, "--engines", "safari"], /no engine safari/u],
    [["my.mjs", COMMIT, ...WHO, "--engines", "webkit,webkit"], /webkit is named twice/u],
    [["my.mjs", COMMIT, ...WHO, "--only", ""], /--only names no scenario/u],
    [["my.mjs", COMMIT, ...WHO, "--limit", "0"], /--limit takes/u],
    [[...WHO, "--wait", "job"], /--wait takes the ids/u],
  ])
    assert.match(readOptions(argv), wrong);
});

test("a tree's job gets the module, what lies beside it and its patch, and each word whole", () => {
  const options = readOptions([
    ...WHO,
    "dir/it's mine.mjs",
    `${COMMIT}+fix.patch`,
    "--with=dir/cases.json",
    "--packages=pk",
    "--only=a,b",
    "--for=ready",
  ]);
  const args = submitArgs(options, options.trees[0]);
  const after = (name) => args.flatMap((arg, at) => (arg === name ? [args[at + 1]] : []));
  assert.deepEqual(after("--in"), ["dir/it's mine.mjs", "dir/cases.json", "packages=pk"]);
  assert.deepEqual([after("--checkout"), after("--patch")], [[COMMIT], ["fix.patch"]]);
  assert.deepEqual([after("--for"), after("--unmerged").length], [["ready"], 1]);
  const command = args.at(-1);
  assert.ok(command.includes(`"$SX_IN/"'it'\\''s mine.mjs'`), command);
  assert.ok(command.includes(`'--only' 'a,b'`), command);
});

test("a module the job would refuse is refused before anything is queued, and one it takes is queued", () => {
  const home = mkdtempSync(join(tmpdir(), "three-engines-test-"));
  const put = (name, text, mode) => writeFileSync(join(home, name), text, { mode });
  try {
    put("sx-job", `#!/bin/sh\necho "$@" >> "${home}/calls"\nexit 1\n`, 0o755);
    // The commit has the test package `house`; one named `old` has no hosted Playroom.
    put("git", `#!/bin/sh\ncase "$*" in ls-tree*) echo house ;; *old:*) exit 1 ;; esac\n`, 0o755);
    put("words.mjs", `export const word = "hello";\n`);
    mkdirSync(join(home, "mine/house"), { recursive: true });
    mkdirSync(join(home, "mine/lobby"));
    mkdirSync(join(home, "other/lobby"), { recursive: true });
    put("other/names.json", `["lobby"]`);
    put(
      "runner.patch",
      `--- a/tools/player-smoke/real-keys.mjs\n+++ b/tools/player-smoke/real-keys.mjs\n`,
    );
    const play = (tree, module, ...more) => {
      put("calls", "");
      put("my.mjs", module);
      const tool = join(import.meta.dirname, "three-engines.mjs");
      const { status, stderr } = spawnSync(
        process.execPath,
        [tool, join(home, "my.mjs"), tree, ...WHO, ...more],
        { env: { ...process.env, PATH: `${home}:${process.env.PATH}` }, encoding: "utf8" },
      );
      return { status, stderr, queued: readFileSync(join(home, "calls"), "utf8") };
    };
    const run = (...given) => play(COMMIT, ...given);
    const good = `import { word } from "./words.mjs";\nexport const scenarios = { async talk() { return word; } };\n`;
    const beside = ["--with", join(home, "words.mjs")];
    for (const [module, more, said] of [
      [
        `export const scenarios = { talk: () => Promise.resolve(1) };\n`,
        [],
        /talk is not an async/u,
      ],
      [good, [...beside, "--only", "talk,walk"], /has no scenario walk/u],
      // In the job it would not lie beside the module.
      [good, [], /Cannot find module .*words\.mjs/u],
      // The played commit's own test packages count, not this checkout's.
      [good, [...beside, "--packages", join(home, "mine")], /house in .*\/mine also named/u],
    ]) {
      const { status, stderr, queued } = run(module, ...more);
      assert.match(stderr, said);
      assert.deepEqual([status, queued], [2, ""]);
    }
    const older = play("old", good, ...beside);
    assert.match(older.stderr, /old is from before the hosted Playroom/u);
    assert.deepEqual([older.status, older.queued], [2, ""]);
    // The packages lie beside the module, and this checkout's runner is laid over the commit's.
    const names = `import names from "./packages/names.json" with { type: "json" };\n`;
    const taken = run(`${names}${good}`, ...beside, "--packages", join(home, "other"));
    assert.match(taken.queued, /--in runner=\S+ .*cp -r "\$SX_IN\/runner\/\." \. && node /u);
    // A patch of the runner is what it plays.
    const patched = play(`${COMMIT}+${join(home, "runner.patch")}`, good, ...beside);
    assert.match(patched.queued, /^submit /u);
    assert.doesNotMatch(patched.queued, /runner=/u);
    // What only the job has proves nothing here.
    const there = run(`import "/no/such/module.mjs";\n${good}`, ...beside);
    assert.match(there.stderr, /queued without a check of the scenarios: .*no\/such\/module/u);
    assert.match(there.queued, /^submit /u);
  } finally {
    rmSync(home, { recursive: true });
  }
});

const told = (tree, engine, scenario, rest) => ({ tree, engine, scenario, seconds: 1, ...rest });
const toPlay = (tree, engines) => ({ tree, engines, scenarios: ["same", "apart"] });

test("the table gives each answer once with who gave it, and is whole only where all answered", () => {
  const one = [
    toPlay("t", ["chromium", "webkit"]),
    told("t", "chromium", "same", { answer: { focus: "field" } }),
    told("t", "webkit", "same", { answer: { focus: "field" } }),
    told("t", "chromium", "apart", { answer: 1 }),
    told("t", "webkit", "apart", { answer: 2 }),
  ];
  assert.deepEqual(layOut([{ label: "t", told: one }]), {
    lines: ["same", '  all: {"focus":"field"}', "apart", "  chromium: 1", "  webkit: 2"],
    whole: true,
  });
  const two = [toPlay("u", ["webkit"]), told("u", "webkit", "same", { stopped: "no field" })];
  assert.deepEqual(
    layOut([
      { label: "t", told: one },
      { label: "u", told: two },
    ]),
    {
      lines: [
        "same",
        '  t: {"focus":"field"}',
        "  u: STOPPED: no field",
        "apart",
        "  chromium on t: 1",
        "  webkit on t: 2",
        "  u: NO ANSWER",
      ],
      whole: false,
    },
  );
  // A tree that never played is not among "all".
  assert.deepEqual(
    layOut([
      { label: "t", told: one.filter(({ scenario }) => scenario !== "apart") },
      { label: "u", told: [] },
    ]),
    { lines: ["same", '  t: {"focus":"field"}', "apart", "  t: NO ANSWER"], whole: false },
  );
});
