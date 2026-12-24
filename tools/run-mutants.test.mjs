import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { gitIsolated } from "./fixture-git.mjs";
import {
  BOUND_SECONDS,
  idleBounded,
  killRecorded,
  spawnTool,
  waitFor,
} from "./runner-test-support.mjs";

const TOOL = new URL("./run-mutants.mjs", import.meta.url).pathname;
const env = gitIsolated(process.env);

/** TEST of the fixtures: it logs its mutant, fails on a wrong sum or value, and waits where told to (`idleBounded`). */
const CHECK = `import { appendFileSync, existsSync, writeFileSync } from "node:fs";
appendFileSync("ran.log", \`[\${process.env.SX_MUTANT}]\\n\`);
const { add } = await import("./lib.mjs");
const { value } = await import("./dist/value.mjs");
if (add(0, 0) === "hang" || (process.env.SX_MUTANT !== "" && existsSync("wait-in-mutant"))) {
  writeFileSync("started", String(process.pid));
  ${idleBounded}
} else if (add(1, 2) !== 3 || value !== 1) process.exit(1);
`;
/** The fixtures' build: `value.ts` to `dist/value.mjs`, failing as tsc does on the word BROKEN, waiting on WAIT. */
const BUILD = `import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
const text = readFileSync("value.ts", "utf8");
if (text.includes("BROKEN")) {
  console.log("value.ts(1,22): error TS2304: Cannot find name 'BROKEN'.");
  process.exit(2);
}
if (text.includes("WAIT")) {
  writeFileSync("started", String(process.pid));
  ${idleBounded}
} else {
  mkdirSync("dist", { recursive: true });
  writeFileSync("dist/value.mjs", text);
}
`;
/** Two functions with lines between and after, so that each mutant's hunk and a scratch edit at `// 5` stay apart. */
const LIB = [
  "export const add = (a, b) => a + b;",
  "",
  ...[1, 2, 3, 4, 5, 6, 7].map((n) => `// ${n}`),
  "",
  "export const negate = (a) => -a;",
  "",
  ...[8, 9, 10, 11].map((n) => `// ${n}`),
  "",
].join("\n");
const SCRATCH = LIB.replace("// 5", "// 5, a scratch edit");

const git = (root, ...args) => execFileSync("git", args, { cwd: root, env, encoding: "utf8" });

/** A committed fixture repository with the files above, `extra` among them. */
function fixture(t, extra = {}) {
  const root = mkdtempSync(join(tmpdir(), "run-mutants-test-"));
  // (the build or TEST that waits runs in a process group of the tool's own, which the test's end does not reach)
  killRecorded(t, root, "started");
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const files = {
    ".gitignore": "dist/\nran.log\nstarted\nout/\n",
    "check.mjs": CHECK,
    "build.mjs": BUILD,
    "lib.mjs": LIB,
    "value.ts": "export const value = 1;\n",
    ...extra,
  };
  for (const [path, text] of Object.entries(files)) writeFileSync(join(root, path), text);
  git(root, "init", "-q");
  git(root, "add", ".");
  git(root, "commit", "-q", "-m", "fixture");
  mkdirSync(join(root, "mutants"));
  return root;
}

/** Writes `git diff`'s mutant of `path` with `from` replaced by `to` as FOLDER/NAME.patch, leaving the file as it was. */
function mutant(root, name, path, from, to, folder = "mutants") {
  const before = readFileSync(join(root, path), "utf8");
  assert.ok(before.includes(from));
  writeFileSync(join(root, path), before.replace(from, to));
  writeFileSync(join(root, folder, `${name}.patch`), git(root, "diff", "--", path));
  writeFileSync(join(root, path), before);
}

function edit(root, name, path, from, to) {
  const text = `${path}\n<<<<<<< SEARCH\n${from}\n=======\n${to}\n>>>>>>> REPLACE\n`;
  writeFileSync(join(root, "mutants", `${name}.edit`), text);
}

const ARGS = [
  "--patches",
  "mutants",
  "--build",
  "node build.mjs",
  "--out",
  "out",
  "--",
  "node",
  "check.mjs",
];

const run = (root, args = ARGS) =>
  spawnSync("node", [TOOL, ...args], {
    cwd: root,
    env,
    encoding: "utf8",
    timeout: BOUND_SECONDS * 1000,
  });

/** Each file `git status` lists with its content, the state a run must leave as it found it. */
function state(root) {
  const listed = git(root, "status", "--porcelain=v1", "-z", "--untracked-files=all")
    .split("\0")
    .filter(Boolean);
  return listed.map((entry) => [entry, readFileSync(join(root, entry.slice(3)), "utf8")]);
}

const ranLog = (root) => readFileSync(join(root, "ran.log"), "utf8");

const ended = (pid) => {
  try {
    process.kill(pid, 0);
    return false;
  } catch {
    return true;
  }
};

test("a set's verdicts, TEST not run on a failed build, and each mutant's own hunks reversed beside scratch edits", (t) => {
  const root = fixture(t);
  mutant(root, "a-sum", "lib.mjs", "a + b", "a - b");
  edit(root, "c-broken", "value.ts", "value = 1", "value = BROKEN");
  edit(root, "d-value", "value.ts", "value = 1", "value = 2");
  // (a mutant whose TEST waits past --each, in a set whose --each is far past the time a TEST takes to log and end or
  // reach its wait on a loaded worker, so that it alone times out)
  mkdirSync(join(root, "hanging"));
  mutant(root, "b-negate", "lib.mjs", "-a;", "a;", "hanging");
  mutant(root, "e-hang", "lib.mjs", "a + b;", 'a === 0 ? "hang" : a + b;', "hanging");
  writeFileSync(join(root, "lib.mjs"), SCRATCH);
  writeFileSync(join(root, "notes.txt"), "untracked\n");
  const before = state(root);

  const result = run(root);
  const hang = run(root, ["--patches", "hanging", "--each", "30", ...ARGS.slice(2)]);

  assert.equal(result.status, 1, result.stdout + result.stderr);
  const verdicts = result.stdout.split("\n").map((line) =>
    line
      .match(/^([\w-]+): ([a-z ]+),/u)
      ?.slice(1)
      .join(" "),
  );
  assert.deepEqual(verdicts.filter(Boolean), [
    "a-sum killed",
    "c-broken did not build",
    "d-value killed",
  ]);
  assert.match(
    result.stdout,
    /c-broken: did not build, [\d.]+ s: value\.ts\(1,22\): error TS2304/u,
  );
  assert.match(result.stdout, /3 mutants, 3 run: 2 killed, 1 did not build;/u);
  assert.equal(hang.status, 1, hang.stdout + hang.stderr);
  assert.match(hang.stdout, /each mutant's bound 30 s;/u);
  assert.match(hang.stdout, /^b-negate: survived, [\d.]+ s/mu);
  assert.match(hang.stdout, /^e-hang: timed out, [\d.]+ s/mu);
  assert.match(hang.stdout, /2 mutants, 2 run: 1 survived, 1 timed out;/u);
  assert.equal(ranLog(root), "[]\n[a-sum]\n[d-value]\n[]\n[b-negate]\n[e-hang]\n");
  assert.deepEqual(state(root), before);
  assert.ok(ended(Number(readFileSync(join(root, "started"), "utf8"))));
});

test("a set whose every mutant is killed exits 0, and dist/ is rebuilt after a built last mutant", (t) => {
  const root = fixture(t);
  edit(root, "d-value", "value.ts", "value = 1", "value = 2");

  const result = run(root);

  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /1 mutant, 1 run: 1 killed; control passed/u);
  assert.equal(readFileSync(join(root, "dist/value.mjs"), "utf8"), "export const value = 1;\n");
});

test("a mutant of a new, intent-to-add file is killed, and the file is given back as it was, not from Git", (t) => {
  const root = fixture(t);
  writeFileSync(join(root, "new.mjs"), "if (1 + 2 !== 3) process.exit(1);\n");
  git(root, "add", "--intent-to-add", "new.mjs");
  edit(root, "a-sum", "new.mjs", "1 + 2", "1 - 2");
  const before = state(root);
  assert.ok(before.some(([entry]) => entry === " A new.mjs"));

  const result = run(root, [
    "--patches",
    "mutants",
    "--build",
    "none",
    "--out",
    "out",
    "--",
    "node",
    "new.mjs",
  ]);

  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /1 mutant, 1 run: 1 killed; control passed/u);
  assert.deepEqual(state(root), before);
});

test("a mutant that does not apply to the tree as it is refuses the set before anything runs", (t) => {
  const root = fixture(t);
  mutant(root, "a-sum", "lib.mjs", "a + b", "a - b");
  mutant(root, "b-negate", "lib.mjs", "-a;", "a;");
  edit(root, "c-twice", "lib.mjs", "(a", "(x");
  const rename =
    "diff --git a/lib.mjs b/moved.mjs\nsimilarity index 100%\nrename from lib.mjs\nrename to moved.mjs\n";
  writeFileSync(join(root, "mutants", "d-rename.patch"), rename);
  writeFileSync(join(root, "lib.mjs"), LIB.replace("-a;", "0 - a;"));
  const before = state(root);

  const result = run(root);

  assert.equal(result.status, 2, result.stdout + result.stderr);
  assert.match(
    result.stderr,
    /^run-mutants: b-negate: does not apply: .*\nc-twice: block 1's find text is more than once.*\nd-rename: it renames/mu,
  );
  assert.doesNotMatch(result.stderr, /a-sum/u);
  assert.deepEqual(state(root), before);
  assert.equal(existsSync(join(root, "dist")) || existsSync(join(root, "ran.log")), false);
});

test("a failing control stops the set before any mutant", (t) => {
  const root = fixture(t);
  mutant(root, "a-sum", "lib.mjs", "a + b", "a - b");
  writeFileSync(join(root, "value.ts"), "export const value = 3;\n");

  const result = run(root);

  assert.equal(result.status, 1);
  assert.match(result.stdout, /^control: failed \(exit 1; .*\): the set stops$/mu);
  assert.equal(ranLog(root), "[]\n");
});

/** TEST naming its failures as the test filter does for a sum (a list with its file) and a negation, as TAP does for dist/. */
const LISTED = `const { add, negate } = await import("./lib.mjs");
const { value } = await import("./dist/value.mjs");
if (add(1, 2) !== 3) {
  console.log("✖ adds (1.2ms)\\n\\n✖ failing tests:\\n\\ntest at tests/sum.test.js:4:1\\n✖ adds (1.2ms)");
  process.exit(1);
}
if (negate(2) !== -2) {
  console.log("✖ negates (0.4ms)");
  process.exit(1);
}
if (value !== 1) {
  console.log("not ok 1 - value is one (\\\\#7185)\\n  ---\\n  location: '" + process.cwd() + "/tests/value.test.js:2:1'\\n  ...");
  process.exit(1);
}
`;

test("with claims.tsv beside the mutants, plants.tsv gives each one's claim, name, verdict, tests and suites; a mutant with no claim or a claim of no mutant writes why in its place, and the set runs all the same (#7185)", (t) => {
  const root = fixture(t, { "check.mjs": LISTED });
  mutant(root, "a-sum", "lib.mjs", "a + b", "a - b");
  mutant(root, "b-negate", "lib.mjs", "-a;", "a;");
  mutant(root, "c-comment", "lib.mjs", "// 5", "// five");
  edit(root, "d-value", "value.ts", "value = 1", "value = 2");
  const claims = join(root, "mutants", "claims.tsv");
  writeFileSync(
    claims,
    "a-sum\tadd sums\nb-negate.patch\tnegate negates\n\nc-comment\ta comment is no code\nd-value\tthe build's value\n",
  );

  const claimed = run(root);

  assert.equal(claimed.status, 1, claimed.stdout + claimed.stderr);
  assert.equal(
    readFileSync(join(root, "out", "plants.tsv"), "utf8"),
    "add sums\ta-sum\tkilled\tadds\ttests/sum.test.js\n" +
      "negate negates\tb-negate\tkilled\tnegates\t\n" +
      "a comment is no code\tc-comment\tsurvived\t\t\n" +
      "the build's value\td-value\tkilled\tvalue is one (#7185)\ttests/value.test.js\n",
  );
  assert.match(claimed.stdout, /^plants\.tsv: 4 lines, from claims\.tsv, in /mu);
  writeFileSync(claims, "a-sum\tadd sums\nb-negate\nd-value\t \nzz\tnone\n");
  const refused = run(root);
  const why =
    "plants.tsv not written: claims.tsv:2 is no NAME<tab>CLAIM line; claims.tsv:3 is no NAME<tab>CLAIM line; no claim for b-negate, c-comment, d-value; a claim names no mutant: zz";
  assert.equal(refused.status, 1, refused.stdout + refused.stderr);
  assert.equal(readFileSync(join(root, "out", "plants-refused.txt"), "utf8"), `${why}\n`);
  assert.ok(!existsSync(join(root, "out", "plants.tsv")), "the earlier run's plants.tsv is gone");
  assert.equal(refused.stdout.split("\n").filter((line) => line === why).length, 2);
  assert.match(refused.stdout, /4 mutants, 4 run: 3 killed, 1 survived;/u);
  rmSync(claims);
  run(root);
  for (const name of ["plants.tsv", "plants-refused.txt"])
    assert.ok(
      !existsSync(join(root, "out", name)),
      `without claims.tsv, the earlier ${name} is gone`,
    );
  for (const name of ["plants.tsv", "plants-refused.txt"])
    writeFileSync(join(root, name), "kept\n");
  const top = run(root, ["--patches", "mutants", "--out", ".", "--build", "none", "--", "true"]);
  assert.equal(top.status, 2, top.stdout + top.stderr);
  for (const name of ["plants.tsv", "plants-refused.txt"])
    assert.equal(readFileSync(join(root, name), "utf8"), "kept\n", `a refused --out keeps ${name}`);
});

/** TEST as commands end: it refuses a value it takes for a stale build's, or names a failure as the smoke or Node does. */
const REFUSES = `import { readFileSync } from "node:fs";
const { add } = await import("./lib.mjs");
const said = {
  2: "Error: The Playroom build dist/player-app is older than value.ts: run \`pnpm run build:tree\`.",
  3: "player-browser-smoke: FAIL camera: no picture\\nplayer-browser-smoke: FAIL photo2: none\\n" +
    "player-browser-smoke: FAIL 2 of 3 scenarios failed: camera, photo2",
  4: "✖ the source has one value (0.4ms)",
  5: "not ok 1 - unfinished # TODO",
  6: "not ok 1 - unfinished # todo later\\nnot ok 2 - real \\\\# hash",
}[/= (\\d)/.exec(readFileSync("value.ts", "utf8"))[1]];
if (said) console.log(said);
process.exit(said || add(1, 2) !== 3 ? 1 : 0);
`;

test("with --build none, a failure that names no test, or only a TODO, is no kill of a mutant a build reads, but a verdict that says what to do; one that names a test or a smoke scenario is, as any of a file no build reads and any after a build (#8097)", (t) => {
  const root = fixture(t, { "check.mjs": REFUSES });
  edit(root, "a-refused", "value.ts", "value = 1", "value = 2");
  edit(root, "b-scenarios", "value.ts", "value = 1", "value = 3");
  edit(root, "c-source", "value.ts", "value = 1", "value = 4");
  edit(root, "d-script", "lib.mjs", "a + b", "a - b");
  edit(root, "e-todo", "value.ts", "value = 1", "value = 5");
  edit(root, "f-past-todo", "value.ts", "value = 1", "value = 6");
  const names = ["a-refused", "b-scenarios", "c-source", "d-script", "e-todo", "f-past-todo"];
  const claims = names.map((name) => `${name}\tc\n`).join("");
  writeFileSync(join(root, "mutants", "claims.tsv"), claims);
  const plants = () => readFileSync(join(root, "out", "plants.tsv"), "utf8").split("\n");

  const unbuilt = run(root, ARGS.with(ARGS.indexOf("node build.mjs"), "none"));
  assert.equal(unbuilt.status, 1, unbuilt.stdout + unbuilt.stderr);
  assert.deepEqual(plants(), [
    "c\ta-refused\tnot built and no failing test named\t\t",
    "c\tb-scenarios\tkilled\tcamera; photo2\t",
    "c\tc-source\tkilled\tthe source has one value\t",
    "c\td-script\tkilled\t\t",
    "c\te-todo\tnot built and no failing test named\t\t",
    "c\tf-past-todo\tkilled\treal # hash\t",
    "",
  ]);
  assert.match(
    unbuilt.stdout,
    /^a-refused: not built and no failing test named, [\d.]+ s: exit 1; a build reads value\.ts: leave out --build none; .*a-refused\.out \(diff /mu,
  );
  assert.match(unbuilt.stdout, /6 run: 2 not built and no failing test named, 4 killed;/u);

  const built = run(root);
  assert.equal(built.status, 0, built.stdout + built.stderr);
  assert.equal(plants()[0], "c\ta-refused\tkilled\t\t");
});

test("a TEST that ends with 77 failed nothing and did not play all of itself: not played, no kill and not survived (#7911)", (t) => {
  const check =
    'const { add } = await import("./lib.mjs");\nprocess.exit(add(1, 2) === 3 ? 0 : 77);\n';
  const root = fixture(t, { "check.mjs": check });
  mutant(root, "a-sum", "lib.mjs", "a + b", "a - b");
  const result = run(root);
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stdout, /^a-sum: not played, [\d.]+ s: exit 77: /mu);
  assert.match(result.stdout, /1 mutant, 1 run: 1 not played;/u);
  writeFileSync(join(root, "check.mjs"), "process.exit(77);\n");
  const control = run(root);
  assert.equal(control.status, 1);
  assert.match(
    control.stdout,
    /^control: did not play all of itself \(exit 77; .*\): the set stops; run it on/mu,
  );
});

test("a TEST that edits a mutated file stops the set and keeps the record until the file is settled", (t) => {
  const edits = `import { appendFileSync as edit } from "node:fs";\nif (process.env.SX_MUTANT === "a-sum") edit("lib.mjs", "//\\n");\n`;
  const root = fixture(t, { "check.mjs": edits + CHECK });
  mutant(root, "a-sum", "lib.mjs", "a + b", "a - b");
  mutant(root, "b-negate", "lib.mjs", "-a;", "a;");

  const result = run(root);

  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(
    result.stdout,
    /^a-sum: killed, .*\nnot restored, the record kept in .*\nlib\.mjs: differs from before the mutant after its hunks were reversed; as it was before the mutant: .*\nthe set stops$/mu,
  );
  assert.equal(readFileSync(join(root, "lib.mjs"), "utf8"), `${LIB}//\n`);
  assert.equal(ranLog(root), "[]\n[a-sum]\n");
  assert.match(run(root).stderr, /^run-mutants: an earlier run left mutant a-sum applied/u);
  writeFileSync(join(root, "lib.mjs"), LIB);
  assert.equal(run(root, ["--restore"]).status, 0);
  assert.equal(existsSync(join(root, ".git/run-mutants")), false);
});

/** Starts a run whose mutant's build or TEST waits, and resolves once it waits: {child, testPid, done}. */
async function waitingRun(t, root) {
  const { child, done } = spawnTool(t, "node", [TOOL, ...ARGS], { cwd: root, env });
  const started = () => readFileSync(join(root, "started"), "utf8");
  return { child, testPid: Number(await waitFor("the mutant's wait", started, child)), done };
}

test("SIGTERM during a mutant's build ends its process group, restores the tree and names dist/'s build", async (t) => {
  const root = fixture(t);
  edit(root, "a-slow", "value.ts", "value = 1;", "value = 1; // WAIT");
  const { child, testPid, done } = await waitingRun(t, root);

  child.kill("SIGTERM");
  const { code, stdout } = await done;

  assert.equal(code, 143, stdout);
  assert.match(
    stdout,
    /^interrupted by SIGTERM during a-slow\na-slow's files are restored\ndist\/ holds a-slow's build: `node build\.mjs` rebuilds it$/mu,
  );
  assert.equal(readFileSync(join(root, "value.ts"), "utf8"), "export const value = 1;\n");
  assert.ok(ended(testPid));
  assert.equal(existsSync(join(root, ".git/run-mutants")), false);
});

test("after a run ended by SIGKILL, a new run is refused until --restore reverses the mutant", async (t) => {
  const root = fixture(t);
  mutant(root, "a-sum", "lib.mjs", "a + b", "a - b");
  writeFileSync(join(root, "lib.mjs"), SCRATCH);
  writeFileSync(join(root, "wait-in-mutant"), "");
  const { child, testPid, done } = await waitingRun(t, root);

  child.kill("SIGKILL");
  await done;
  process.kill(testPid, "SIGKILL");

  assert.match(
    run(root).stderr,
    /an earlier run left mutant a-sum applied: `node tools\/run-mutants\.mjs --restore`/u,
  );
  const restored = run(root, ["--restore"]);
  assert.equal(restored.status, 0, restored.stdout + restored.stderr);
  assert.equal(
    restored.stdout,
    "run-mutants: a-sum's files are restored\ndist/ holds a-sum's build: `node build.mjs` rebuilds it\n",
  );
  assert.equal(readFileSync(join(root, "lib.mjs"), "utf8"), SCRATCH);
  assert.equal(existsSync(join(root, ".git/run-mutants")), false);
});
