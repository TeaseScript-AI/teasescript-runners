import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  globSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  costlyTestFiles,
  costlyTestSeconds,
  otherTestSeconds,
  pretestSeconds,
  testFilesAtOnce,
} from "./costly-test-files.mjs";
import { UNKNOWN_TO_COSTLY, unknownToCostly } from "../check-changed.mjs";
import {
  isTypeCoreTestFile,
  leftOutTestFiles,
  refusalEntries,
  shardFiles,
  shardOption,
  shardSeconds,
  suiteName,
  suiteTestFiles,
} from "./test-shards.mjs";

const files = [
  ...costlyTestFiles,
  ...Array.from({ length: 298 }, (_, i) => `other-${String(i).padStart(3, "0")}.test.js`),
].reverse();

test("every test file is in exactly one shard, the costly ones first in each; a type-core test file the table does not list too, at the default seconds (#2088)", () => {
  const unlisted = "type-core-unlisted.test.js";
  assert.equal(costlyTestSeconds[unlisted], undefined);
  const all = [...files, unlisted];
  for (const count of [1, 2, 3, 4]) {
    const shards = Array.from({ length: count }, (_, i) => shardFiles(all, i + 1, count));
    assert.deepEqual(shards.flat().sort(), [...all].sort(), `${count} shards`);
    for (const shard of shards) {
      const costly = shard.filter((file) => costlyTestFiles.includes(file));
      assert.deepEqual(shard.slice(0, costly.length), costly, `${count} shards`);
    }
  }
  // (the order the files come in changes nothing)
  assert.deepEqual(shardFiles([...files].reverse(), 2, 3), shardFiles(files, 2, 3));
  assert.equal(shardSeconds([unlisted], 1, 1), otherTestSeconds);
});

test("the suite is each regular test file at any depth, but none behind a link", (t) => {
  const root = mkdtempSync(join(tmpdir(), "suite-test-files-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const file of [
    "a.test.js",
    "player/b.test.js",
    "player/helper.js",
    "player/debug/c.test.js",
    // (three folders down and deeper, #2689; a `helpers/` below the top is a folder like any other)
    "player/debug/deeper/f.test.js",
    "player/debug/deeper/helpers/h.test.js",
    // (what the build writes beside a compiled test file is not a test file)
    "a.test.d.ts",
    "a.test.js.map",
  ]) {
    mkdirSync(join(root, file, ".."), { recursive: true });
    writeFileSync(join(root, file), "");
  }
  // (a link named as a test file is not one, whether it points at a folder or at a test file)
  symlinkSync("player", join(root, "alias.test.js"));
  symlinkSync("a.test.js", join(root, "link.test.js"));
  symlinkSync("b.test.js", join(root, "player", "link.test.js"));
  symlinkSync("c.test.js", join(root, "player", "debug", "link.test.js"));
  assert.deepEqual(suiteTestFiles(root, ".test.js"), [
    "a.test.js",
    "player/b.test.js",
    "player/debug/c.test.js",
    "player/debug/deeper/f.test.js",
    "player/debug/deeper/helpers/h.test.js",
  ]);
  // (a type-core test file in a folder is one the costly table must list, as one at the top is)
  assert.deepEqual(
    unknownToCostly([
      "tests/type-core-new.test.ts",
      "tests/type-core/type-core-new.test.ts",
      "tests/type-core/deep/deeper/type-core-new.test.ts",
      "tests/helpers/type-core-new.test.ts",
      "tests/type-core/new.test.ts",
    ]),
    [
      "tests/type-core-new.test.ts",
      "tests/type-core/type-core-new.test.ts",
      "tests/type-core/deep/deeper/type-core-new.test.ts",
    ],
  );
});

test("a test file the suite would not run is refused by its path, unless another step runs it (#2689)", (t) => {
  const suiteWith = (file) => {
    const root = mkdtempSync(join(tmpdir(), "suite-test-files-"));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    for (const name of ["a.test.ts", file]) {
      mkdirSync(join(root, name, ".."), { recursive: true });
      writeFileSync(join(root, name), "");
    }
    return () => suiteTestFiles(root, ".test.ts");
  };
  for (const file of [
    "helpers/d.test.ts",
    "fixtures/player/e.test.ts",
    "player/debug/deeper/f.test.mjs",
    "g.test.js",
    "h.test.tsx",
    // (another step runs only the `.test.mjs` files directly in its folder)
    "families/property/test/deeper/model.test.mjs",
    "families/property/test/model.test.js",
    "families/property/model.test.mjs",
    // (a name Node's glob does not match, in the folder another step runs)
    "families/property/test/.model.test.mjs",
  ])
    assert.throws(suiteWith(file), (error) =>
      error.message.includes(`${file}: a test file the suite does not run`),
    );
  assert.deepEqual(suiteWith("families/property/test/model.test.mjs")(), ["a.test.ts"]);
  // (and the repository's own tests/ holds none; the step that runs the others selects exactly the files left to it)
  const root = join(import.meta.dirname, "../..");
  assert.ok(suiteTestFiles(join(root, "tests"), ".test.ts").length > 0);
  const families = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).scripts[
    "test:families"
  ];
  const glob = /node tools\/test-runner\/node-test\.mjs "([^"]+)"/u.exec(families)?.[1];
  const folder = join(root, "tests/families/property/test");
  assert.deepEqual(
    globSync(glob, { cwd: root }).sort(),
    readdirSync(folder)
      .filter((name) => /\.test\.[cm]?[jt]sx?$/u.test(name))
      .map((name) => `tests/families/property/test/${name}`)
      .sort(),
  );
});

test("the suite is the test files the build's tsc compiles from tests/, and the others are refused by name (#2689)", (t) => {
  const root = mkdtempSync(join(tmpdir(), "suite-compiled-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const names = [
    "a.test.ts",
    "player/debug/deeper/b.test.ts",
    "node_modulesx/c.test.ts",
    "player/.jspm_packages/d.test.ts",
    ".e.test.ts",
    "player/.debug/f.test.ts",
    "node_modules/g.test.ts",
    "bower_components/g.test.ts",
    "jspm_packages/g.test.ts",
    "player/node_modules/deeper/h.test.ts",
    "Jspm_PacKages/j.test.ts",
    // (near names: a Kelvin sign for the K, a long s for the s)
    "jspm_pac\u212Aages/k.test.ts",
    "bower_component\u017F/l.test.ts",
  ];
  for (const name of names) {
    mkdirSync(join(root, "tests", name, ".."), { recursive: true });
    writeFileSync(join(root, "tests", name), "");
  }
  // (the repository's own patterns, as the build's `tsc` reads them; `tests/` holds only these files here)
  const repository = join(import.meta.dirname, "../..");
  const { include, exclude } = JSON.parse(readFileSync(join(repository, "tsconfig.json"), "utf8"));
  writeFileSync(join(root, "tsconfig.json"), JSON.stringify({ include, exclude }));
  const listed = spawnSync(
    join(repository, "node_modules/.bin/tsc"),
    ["--listFilesOnly", "-p", join(root, "tsconfig.json")],
    { encoding: "utf8" },
  );
  assert.equal(listed.status, 0, listed.stdout + listed.stderr);
  const compiled = listed.stdout
    .split("\n")
    .filter((file) => file.startsWith(join(root, "tests", "")))
    .map((file) => relative(join(root, "tests"), file).split(sep).join("/"));
  assert.deepEqual(compiled.sort(), [
    "a.test.ts",
    "bower_component\u017F/l.test.ts",
    "jspm_pac\u212Aages/k.test.ts",
    "node_modulesx/c.test.ts",
    "player/debug/deeper/b.test.ts",
  ]);
  const refused = names.filter((name) => !compiled.includes(name));
  assert.throws(
    () => suiteTestFiles(join(root, "tests"), ".test.ts"),
    (error) =>
      error.message.startsWith(
        `${refused
          .map((name) => join(root, "tests", name))
          .sort()
          .join(", ")}: a test file the suite does not run`,
      ),
  );
  for (const name of refused) rmSync(join(root, "tests", name));
  assert.deepEqual(suiteTestFiles(join(root, "tests"), ".test.ts"), compiled.sort());
});

test("a compiled test file is named by its path under dist/tests/, and is type-core by its own name", () => {
  assert.equal(suiteName(resolve("dist/tests/a.test.js")), "a.test.js");
  assert.equal(suiteName(resolve("dist/tests/player/b.test.js")), "player/b.test.js");
  for (const name of [
    "type-core-x.test.js",
    "type-core/type-core-x.test.js",
    "player/type-core-x.test.ts",
  ])
    assert.ok(isTypeCoreTestFile(name), name);
  for (const name of ["x.test.js", "type-core/x.test.js", "player/x-type-core-y.test.js"])
    assert.ok(!isTypeCoreTestFile(name), name);
});

test("the shards' estimated ends, the last after the pre-test checks, differ by no more than the costliest file", () => {
  assert.equal(shardSeconds([], 1, 2), 0);
  assert.equal(shardSeconds([], 2, 2), pretestSeconds);
  for (const count of [2, 3]) {
    const loads = Array.from({ length: count }, (_, i) =>
      shardSeconds(shardFiles(files, i + 1, count), i + 1, count),
    );
    assert.ok(
      Math.max(...loads) - Math.min(...loads) <= Math.max(...Object.values(costlyTestSeconds)),
      `${count} shards: ${loads.map((load) => load.toFixed(0)).join(", ")}`,
    );
  }
  assert.deepEqual(shardFiles(files, 1, 1), [
    ...costlyTestFiles,
    ...files.filter((f) => !costlyTestFiles.includes(f)).sort(),
  ]);
});

test("the costliest files fill shard 1's slots, and the next starts in shard 2 after the pre-test checks", () => {
  // (fixed seconds, so the rule holds apart from the measured weights: a regeneration moves those, #2010; names out of
  // cost order and a shuffled input, so the order comes from the seconds alone)
  const costliest = ["x.test.js", "z.test.js", "y.test.js", "w.test.js"];
  const weights = {
    costlyTestFiles: costliest,
    costlyTestSeconds: { "x.test.js": 400, "z.test.js": 300, "y.test.js": 200, "w.test.js": 150 },
    otherTestSeconds: 5,
    pretestSeconds: 100,
    testFilesAtOnce: 3,
  };
  const input = ["y.test.js", "w.test.js", "x.test.js", "z.test.js"];
  assert.deepEqual(shardFiles(input, 1, 2, weights), ["x.test.js", "z.test.js", "y.test.js"]);
  assert.deepEqual(shardFiles(input, 2, 2, weights), ["w.test.js"]);
  assert.equal(shardSeconds(["x.test.js", "z.test.js", "y.test.js"], 1, 2, weights), 400);
  assert.equal(shardSeconds(["w.test.js"], 2, 2, weights), 250);
  // (pre-test checks that outlast the third file's slot send the next file to shard 1)
  const longPretest = { ...weights, pretestSeconds: 250 };
  assert.deepEqual(shardFiles(input, 1, 2, longPretest), costliest);
  assert.deepEqual(shardFiles(input, 2, 2, longPretest), []);
  // (small files take shard 1's free slots while shard 2 runs its pre-test checks: one more than its free slots, so that
  // the last would start in shard 2 without them)
  const small = Array.from({ length: 3 }, (_, i) => `small-${i}.test.js`);
  assert.deepEqual(shardFiles(["x.test.js", ...small], 2, 2, weights), []);
  assert.deepEqual(shardFiles(["x.test.js", ...small], 2, 2, { ...weights, pretestSeconds: 0 }), [
    "small-2.test.js",
  ]);
});

test("every file with seconds exists, costliest first; a type-core test file without them is named, not refused (#2088)", (t) => {
  const tests = join(import.meta.dirname, "../../tests");
  // (a file the type core's list leaves out exists, and keeps its seconds for when it runs again, #5692)
  const sources = [...suiteTestFiles(tests, ".test.ts"), ...leftOutTestFiles(tests, ".test.ts")];
  const suite = sources.map((file) => file.replace(/\.ts$/, ".js"));
  assert.ok(suite.some(isTypeCoreTestFile));
  // (a new type-core test file runs in full until the coordinator lands its entry from the merge's CI runs: the line
  // `check-changed` prints, here on every run until then)
  const unknown = unknownToCostly(sources.map((file) => `tests/${file}`));
  if (unknown.length > 0) t.diagnostic(`${unknown.join(", ")}: ${UNKNOWN_TO_COSTLY}`);
  assert.deepEqual(
    costlyTestFiles.filter((file) => !suite.includes(file)),
    [],
  );
  // (costliest first, the order the full suite starts them in)
  assert.deepEqual(
    costlyTestFiles,
    [...costlyTestFiles].sort((a, b) => costlyTestSeconds[b] - costlyTestSeconds[a]),
  );
});

test("--shard=i/N names shard i of N, and anything else malformed is refused", () => {
  assert.deepEqual(shardOption("--shard=2/3"), { index: 2, count: 3 });
  assert.deepEqual(shardOption("--shard=2/3:even"), { index: 2, count: 3, even: true });
  assert.equal(shardOption("dist/tests/a.test.js"), null);
  for (const bad of [
    "--shard=0/2",
    "--shard=3/2",
    "--shard=1/0",
    "--shard=1/2:odd",
    "--shard=x/2",
    "--shard=1",
    "--shard",
  ])
    assert.throws(() => shardOption(bad), /--shard=i\/N/, bad);
});

test("the filter's two shards run every compiled test file once between them, one in a folder too, keep each one's seconds and failure by its path, and refuse a shard beside files", (t) => {
  const filter = fileURLToPath(new URL("../test-output-filter.mjs", import.meta.url));
  const cwd = mkdtempSync(join(tmpdir(), "test-shards-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  mkdirSync(join(cwd, "dist", "tests"), { recursive: true });
  // (the costliest files, at least one more than a shard runs at once and as many as the measured seconds need for
  // both shards to run some: the last starts after the pre-test checks; and four others, one a name no list holds)
  const others = ["a.test.js", "b.test.js", "unlisted-new.test.js", "player/c.test.js"];
  const withCostly = (count) => [...costlyTestFiles.slice(0, count), ...others];
  let costly = testFilesAtOnce + 1;
  while (
    costly < costlyTestFiles.length &&
    [1, 2].some((shard) => shardFiles(withCostly(costly), shard, 2).length === 0)
  )
    costly += 1;
  const names = withCostly(costly);
  mkdirSync(join(cwd, "dist", "tests", "player"));
  for (const name of names) {
    // (a costly file's name is its path under dist/tests/, in a folder for most)
    mkdirSync(dirname(join(cwd, "dist", "tests", name)), { recursive: true });
    writeFileSync(
      join(cwd, "dist", "tests", name),
      `import { test } from "node:test";\ntest(${JSON.stringify(`ran ${name}`)}, () => {${name === "b.test.js" ? " throw new Error('fails');" : " if (process.env.TEST_FILES_AT_ONCE) throw new Error('reaches a test');"}});\n`,
    );
  }
  // (here on the LXC too, where a shard would go through focused-run: as inside one focused-run started)
  const environment = { ...process.env, FOCUSED_RUN_INSIDE: "1" };
  delete environment.NODE_TEST_CONTEXT;
  const run = (...args) =>
    spawnSync(process.execPath, [filter, ...args], {
      cwd,
      encoding: "utf8",
      env: environment,
      input: "",
    });
  const ran = (shard) => {
    // (with TEST_FILE_SECONDS, as CI runs it: each file the shard ran has its seconds there)
    environment.TEST_FILE_SECONDS = join(cwd, `seconds-${shard.replace("/", "of")}.json`);
    environment.TEST_FILES_AT_ONCE = "2";
    const result = run("--full-output", `--shard=${shard}`);
    // (a failed test's name is printed again in the failures' list)
    const files = [
      ...new Set(result.stdout.matchAll(/ran (\S+\.test\.js)/g).map((found) => found[1])),
    ];
    const failed = files.filter((file) => file === "b.test.js");
    assert.equal(result.status, failed.length, result.stderr);
    const kept = JSON.parse(readFileSync(environment.TEST_FILE_SECONDS, "utf8"));
    assert.equal(kept.filesAtOnce, 2);
    assert.deepEqual(Object.keys(kept.seconds).sort(), [...files].sort());
    assert.ok(Object.values(kept.seconds).every((seconds) => seconds > 0));
    assert.deepEqual(kept.failed, failed);
    delete environment.TEST_FILE_SECONDS;
    delete environment.TEST_FILES_AT_ONCE;
    return files;
  };
  const [first, second] = [ran("1/2"), ran("2/2")];
  assert.ok(first.length > 0 && second.length > 0, `${first} | ${second}`);
  assert.deepEqual([...first, ...second].sort(), [...names].sort());
  // (a shard of more than there are files: empty, which its last line says)
  const empty = run(`--shard=${names.length * 2}/${names.length * 2}`);
  assert.equal(empty.status, 0, empty.stderr);
  assert.match(empty.stdout, /shard \d+\/\d+ is empty: .* NO TEST RAN; give --shard=i\/N .*\n$/u);
  for (const args of [
    ["dist/tests/a.test.js", "--shard=1/2"],
    ["--shard=1/2", "dist/tests/a.test.js"],
  ]) {
    const refused = run(...args);
    assert.equal(refused.status, 1, args.join(" "));
    assert.match(refused.stderr, /, give --test-shard=i\/N before them\.\n$/u, args.join(" "));
  }
});

test("the held lists, read as one, leave a whole listed file out of the suite and refuse an entry they cannot read (#5692)", (t) => {
  const root = mkdtempSync(join(tmpdir(), "suite-left-out-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const name of [
    "tests/a.test.ts",
    "tests/player/b.test.ts",
    "dist/tests/a.test.js",
    "dist/tests/player/b.test.js",
  ]) {
    mkdirSync(join(root, name, ".."), { recursive: true });
    writeFileSync(join(root, name), "");
  }
  mkdirSync(join(root, "tests/helpers"));
  const list = (line) =>
    writeFileSync(
      join(root, "tests/helpers/core-refusals.ts"),
      ["// prettier-ignore", "const LISTED: readonly Entry[] = [", line, "];", ""].join("\n"),
    );
  list('  { file: "tests/player/b.test.ts", test: "*", issue: 3966 },');
  assert.deepEqual(suiteTestFiles(join(root, "tests"), ".test.ts"), ["a.test.ts"]);
  assert.deepEqual(suiteTestFiles(join(root, "dist/tests"), ".test.js"), ["a.test.js"]);
  list('  { file: "tests/player/b.test.ts", test: "a listed test", issue: 5691 },');
  assert.deepEqual(suiteTestFiles(join(root, "tests"), ".test.ts"), [
    "a.test.ts",
    "player/b.test.ts",
  ]);
  // (the Playroom's list beside it is read with it, each entry naming its list, #7354)
  const playerList = join(root, "tests/helpers/player-refusals.ts");
  writeFileSync(
    playerList,
    "// prettier-ignore\nconst LISTED: readonly Held[] = [\n" +
      '  { file: "tests/player/b.test.ts", test: "*", issue: 3966 },\n];\n',
  );
  assert.deepEqual(suiteTestFiles(join(root, "tests"), ".test.ts"), ["a.test.ts"]);
  assert.deepEqual(
    refusalEntries(join(root, "tests")).map(({ list, line, test }) => [list, line, test]),
    [
      ["tests/helpers/core-refusals.ts", 3, "a listed test"],
      ["tests/helpers/player-refusals.ts", 3, "*"],
    ],
  );
  rmSync(playerList);
  list('  { file: "tests/c.test.ts", test: "*", issue: 3966 },');
  assert.throws(
    () => suiteTestFiles(join(root, "tests"), ".test.ts"),
    /core-refusals\.ts:3: tests\/c\.test\.ts: a whole-file entry whose file does not exist/u,
  );
  list('  { file: "tests/a.test.ts", test: "*" },');
  assert.throws(
    () => suiteTestFiles(join(root, "tests"), ".test.ts"),
    /core-refusals\.ts:3: a malformed entry/u,
  );
  // (the first wrong line is named, whatever is wrong with it)
  list(
    '  { file: "tests/c.test.ts", test: "*", issue: 3966 },\n   { file: "tests/a.test.ts", test: "x", issue: 1 },',
  );
  assert.throws(
    () => suiteTestFiles(join(root, "tests"), ".test.ts"),
    /core-refusals\.ts:3: tests\/c\.test\.ts: a whole-file entry whose file does not exist/u,
  );
});
