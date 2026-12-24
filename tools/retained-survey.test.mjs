import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const TOOL = fileURLToPath(new URL("./retained-survey.mjs", import.meta.url));
const FILTER = fileURLToPath(new URL("./test-output-filter.mjs", import.meta.url));
const NO_LIST = "  (which files it should hold is this checkout's: the survey carries no list)\n";

/** A checkout with the type-core test files `a`, `b`, the stop file `c` and `d` a folder down, `files` written in it, the count run there (`args`). */
function count(t, files, args = ["gathered"]) {
  const root = mkdtempSync(join(tmpdir(), "retained-survey-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [file, value] of Object.entries({
    "tests/type-core/a.test.ts": "",
    "tests/type-core/b.test.ts": "",
    "tests/type-core/stop/c.test.ts": "",
    "tests/type-core/messages/d.test.ts": "",
    ...files,
  })) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), typeof value === "string" ? value : JSON.stringify(value));
  }
  return spawnSync(process.execPath, [TOOL, ...args], { cwd: root, encoding: "utf8" });
}

const survey = (file, noted = {}, frozen = {}) => ({ file, switches: 3, noted, frozen });

test("every file surveyed with nothing noted passes, a gathered campaign's other JSON read past", (t) => {
  const run = count(t, {
    "gathered/campaign.json": { jobs: 2 },
    "gathered/1/out/survey/a.test-10.json": survey("a.test.js"),
    "gathered/2/out/survey/b.test-11.json": survey("b.test.js"),
    "gathered/2/out/survey/c.test-13.json": survey("c.test.js"),
    "gathered/2/out/survey/d.test-14.json": survey("d.test.js"),
  });
  assert.equal(run.stdout, `retained survey: 4 files, 0 refusals, 0 frozen writes\n${NO_LIST}`);
  assert.equal(run.status, 0);
});

test("a run carries its own checkout's list, by which a count in another checkout names what is missing; lists that differ are named", (t) => {
  const root = mkdtempSync(join(tmpdir(), "retained-survey-run-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [file, text] of Object.entries({
    "surveyed/tests/type-core/own.test.ts": "",
    "surveyed/tests/type-core/messages/later.test.ts": "",
    "surveyed/tests/runtime/r.test.ts": "",
    "surveyed/dist/tests/type-core/own.test.js": 'require("node:test").test("own", () => {});\n',
    "gathered/own.json": JSON.stringify(survey("own.test.js")),
  })) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  }
  const ran = spawnSync(process.execPath, [FILTER, "dist/tests/type-core/own.test.js"], {
    cwd: join(root, "surveyed"),
    encoding: "utf8",
    env: { ...process.env, RETAINED_SURVEY: join(root, "gathered/1/survey") },
    stdio: ["ignore", "pipe", "pipe"],
  });
  assert.equal(ran.status, 0, ran.stdout + ran.stderr);
  const run = count(t, {}, [join(root, "gathered")]);
  const head = "retained survey: 1 files, 0 refusals, 0 frozen writes\n";
  assert.equal(run.stdout, `${head}  not surveyed: later.test\n`);
  assert.equal(run.status, 1);
  const other = {
    "other/suite.json": { suite: ["type-core/own.test.ts"] },
    "other/later.json": survey("later.test.js"),
  };
  const mixed = count(t, other, [join(root, "gathered"), "other"]);
  assert.equal(mixed.status, 1);
  assert.equal(
    mixed.stdout,
    "retained survey: 2 files, 0 refusals, 0 frozen writes\n" +
      "  not of one commit: the folders' lists of test files differ\n",
  );
});

test("refusals and frozen writes are summed over the processes and listed; a file without a survey is named", (t) => {
  const run = count(t, {
    "gathered/1/a.test-10.json": survey(
      "a.test.js",
      { "a Map": 2 },
      { "read only property @ x": 1 },
    ),
    "gathered/1/a.test-12.json": survey("a.test.js", { "a Map": 1 }),
  });
  assert.equal(
    run.stdout,
    [
      "retained survey: 1 files, 3 refusals, 1 frozen writes",
      "  refused 3x: a Map",
      "  frozen write 1x: read only property @ x",
      "  not surveyed: b.test",
      "  not surveyed: c.test",
      "  not surveyed: d.test",
      NO_LIST,
    ].join("\n"),
  );
  assert.equal(run.status, 1);
});

test("--items lists the files a survey runs, each the count expects: a file the suite leaves out whole is neither (#5851)", (t) => {
  const listed = {
    "tests/helpers/core-refusals.ts": [
      "const LISTED = [",
      '  { file: "tests/type-core/b.test.ts", test: "*", issue: 1 },',
      '  { file: "tests/type-core/a.test.ts", test: "one test", issue: 2 },',
      "];",
      "",
    ].join("\n"),
  };
  // (the files of the checkout that holds the tool, also where it is started elsewhere, which it says, Q-736)
  const own = mkdtempSync(join(tmpdir(), "retained-survey-own-"));
  t.after(() => rmSync(own, { recursive: true, force: true }));
  const tools = fileURLToPath(new URL(".", import.meta.url));
  for (const file of [
    "retained-survey.mjs",
    "test-runner/test-shards.mjs",
    "test-runner/costly-test-files.mjs",
  ])
    cpSync(join(tools, file), join(own, "tools", file));
  for (const [file, text] of Object.entries({
    ...listed,
    "tests/type-core/a.test.ts": "",
    "tests/type-core/b.test.ts": "",
    "tests/type-core/messages/d.test.ts": "",
    "other/tests/type-core/e.test.ts": "",
  })) {
    mkdirSync(dirname(join(own, file)), { recursive: true });
    writeFileSync(join(own, file), text);
  }
  for (const [cwd, said] of [
    [own, ""],
    [join(own, "other"), `the files of ${own}, not of this folder\n`],
  ]) {
    const items = spawnSync(process.execPath, [join(own, "tools/retained-survey.mjs"), "--items"], {
      cwd,
      encoding: "utf8",
    });
    assert.deepEqual(
      [items.status, items.stdout, items.stderr],
      [0, "dist/tests/type-core/a.test.js\ndist/tests/type-core/messages/d.test.js\n", said],
    );
  }
  const run = count(t, { ...listed, "gathered/1/a.test-10.json": survey("a.test.js") });
  assert.equal(
    run.stdout,
    `retained survey: 1 files, 0 refusals, 0 frozen writes\n  not surveyed: c.test\n  not surveyed: d.test\n${NO_LIST}`,
  );
});
