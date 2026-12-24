import assert from "node:assert/strict";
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
