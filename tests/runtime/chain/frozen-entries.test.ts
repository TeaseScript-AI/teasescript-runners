import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

import { frozenEntries, writeEntries } from "../../helpers/frozen-files.js";
import { A_LISTED_TEST } from "../../helpers/core-refusals.js";

// The record mode of the runtime's frozen files (#5396): the loader takes exactly a file's entries, and a record run,
// which only the recorder starts, replaces a file only with every entry it holds and no other, after no test failed.

const HOW = "how this file is recorded";
const RECORDER = join(import.meta.dirname, "../../../../tools/test-runner/record-frozen.mjs");

function scratch(t: test.TestContext): string {
  const folder = mkdtempSync(join(tmpdir(), "frozen-entries-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const file = join(folder, "frozen.json");
  writeEntries(
    file,
    { how: HOW, commit: "c0" },
    ["a", "b"],
    new Map(Object.entries({ a: 1, b: [2] })),
  );
  return file;
}

test("the loader takes exactly a file's keys, and the writer only every case's entry and no other", (t) => {
  const file = scratch(t);
  const committed = readFileSync(file, "utf8");
  assert.deepEqual(frozenEntries(file, ["b", "a"], HOW).value("b"), [2]);
  assert.throws(() => frozenEntries(file, ["a", "b"], HOW).match("a", 2));
  assert.throws(() => frozenEntries(file, ["a"], HOW), /not the entries of its cases/u);

  assert.throws(() => frozenEntries(file, ["a", "b"], HOW, true, false, null), /handed no commit/u);
  const partial = frozenEntries<unknown>(file, ["a", "b"], HOW, true, false, "c1");
  partial.match("a", 1);
  assert.throws(() => partial.match("c", 3), /c is no case of the file/u);
  const extra = new Map(Object.entries({ a: 1, c: 3 }));
  for (const [keys, why] of [
    [["a"], /an entry of no case/u],
    [["a", "a"], /a key given twice/u],
  ] as const)
    assert.throws(() => writeEntries(file, { how: HOW, commit: "c1" }, keys, extra), why);

  const whole = frozenEntries<unknown>(file, ["a", "b"], HOW, true, false, "c0");
  whole.match("b", [2]);
  whole.match("a", 1);
  writeEntries(file, { how: HOW, commit: "c0" }, whole.keys, whole.recorded);
  assert.equal(readFileSync(file, "utf8"), committed, "the same entries, the same text");
});

test("the recorder runs each file whole, without the caller's options, and a failed or partial run leaves the file as it was", (t) => {
  const file = scratch(t);
  const committed = readFileSync(file, "utf8");
  // (the recorder's checkout: a repository of its own, as a queue tree has none)
  const checkout = dirname(file);
  const git = (...args: string[]) =>
    spawnSync("git", args, { cwd: checkout, encoding: "utf8" }).stdout.trim();
  git("init", "-q");
  git(
    "-c",
    "user.name=frozen",
    "-c",
    "user.email=frozen@example.invalid",
    "commit",
    "-q",
    "--allow-empty",
    "-m",
    "frozen",
  );
  const helper = pathToFileURL(join(import.meta.dirname, "../../helpers/frozen-files.js")).href;
  const testFile = join(checkout, "frozen.test.js");
  // (outside a test runner's own environment, as a person starts it)
  const { NODE_TEST_CONTEXT: _context, ...environment } = process.env;
  const record = (body: string, nodeOptions = "") => {
    writeFileSync(
      testFile,
      `import test from "node:test";
import { frozenEntries } from ${JSON.stringify(helper)};
const frozen = frozenEntries(${JSON.stringify(file)}, ["a", "b"], "");
test("records", () => { ${body} });
`,
    );
    const run = spawnSync(process.execPath, [RECORDER, testFile], {
      cwd: checkout,
      encoding: "utf8",
      env: { ...environment, NODE_OPTIONS: nodeOptions },
    });
    return { status: run.status, output: run.stdout + run.stderr };
  };
  const both = 'frozen.match("a", 5); frozen.match("b", 6);';

  const failing = record(`${both} throw new Error("a failing test");`);
  assert.equal(failing.status, 1, failing.output);
  assert.match(failing.output, /not written \(a test failed\)/u);
  assert.equal(readFileSync(file, "utf8"), committed);
  const oneEntry = record('frozen.match("a", 5);');
  assert.equal(oneEntry.status, 0, oneEntry.output);
  assert.match(oneEntry.output, /not written \(1 not recorded, as b\)/u);
  assert.equal(readFileSync(file, "utf8"), committed);
  // (an option, and a name the runner would read as a glob, each naming an existing test file)
  for (const name of ["-only.test.js", "froze[n].test.js"]) {
    writeFileSync(join(checkout, name), "");
    const refused = spawnSync(process.execPath, [RECORDER, name], {
      cwd: checkout,
      encoding: "utf8",
      env: environment,
    });
    assert.equal(refused.status, 2, refused.stderr);
    assert.ok(refused.stderr.includes(`not a compiled test file: ${name}`), refused.stderr);
  }
  assert.equal(readFileSync(file, "utf8"), committed);

  // `NODE_OPTIONS`' selection would skip the test, and with it every entry.
  const selected = record(both, "--test-name-pattern=nothing");
  assert.equal(selected.status, 0, selected.output);
  assert.doesNotMatch(selected.output, /not written/u);
  const written = JSON.parse(readFileSync(file, "utf8"));
  assert.deepEqual(
    [written.entries, written.recorded.commit],
    [{ a: 5, b: 6 }, git("rev-parse", "HEAD")],
  );
});

/**
 * A run, as `node --test`, of a test the list of #5692 holds (its first entry of a test file's test) whose body passes,
 * registered as its file registers it, with the switches `switches` set (`TEASESCRIPT_RECORD_FROZEN`, as the recorder
 * sets it). Its output names the issue its body ran under (`heldIssue`) and what stopped it where the run skipped it (`skippedListed`).
 */
function listedRun(t: test.TestContext, switches: Readonly<Record<string, string>>) {
  const folder = mkdtempSync(join(tmpdir(), "frozen-listed-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  assert.ok(A_LISTED_TEST !== undefined, "a listed test of a test file");
  const { file, test: name, issue } = A_LISTED_TEST;
  const url = pathToFileURL(join(folder, "dist", file.replace(/\.ts$/u, ".js"))).href;
  const helper = pathToFileURL(join(import.meta.dirname, "../../helpers/core-refusals.js")).href;
  const testFile = join(folder, "listed.test.mjs");
  writeFileSync(
    testFile,
    `import test, { after } from "node:test";
import { heldIssue, skippedListed, skipping } from ${JSON.stringify(helper)};
const listed = skipping(test, ${JSON.stringify(url)});
listed(${JSON.stringify(name)}, () => { console.log("held under #" + heldIssue()); });
after(() => { console.log("skipped: " + JSON.stringify(skippedListed(${JSON.stringify(url)}, ${JSON.stringify(name)})?.stop)); });
`,
  );
  const {
    NODE_TEST_CONTEXT: _context,
    TEASESCRIPT_LISTED: _listed,
    TEASESCRIPT_RECORD_FROZEN: _record,
    ...environment
  } = process.env;
  const run = spawnSync(process.execPath, ["--test", testFile], {
    encoding: "utf8",
    env: { ...environment, ...switches },
  });
  return { status: run.status, output: run.stdout + run.stderr, issue };
}

test("a record run holds a listed test whose body passes: it is skipped and its frozen rows kept, and a listed mode is refused there (#5978)", (t) => {
  const record = { TEASESCRIPT_RECORD_FROZEN: "1" };
  const { status, output, issue } = listedRun(t, record);
  assert.equal(status, 0, output);
  assert.match(output, new RegExp(`held under #${issue}\\b`, "u"));
  assert.match(output, new RegExp(`skipped until #${issue} lands`, "u"));
  assert.match(output, /skipped: null/u);
  const moded = listedRun(t, { ...record, TEASESCRIPT_LISTED: "plain" });
  assert.notEqual(moded.status, 0, moded.output);
  assert.match(moded.output, /TEASESCRIPT_LISTED does not run in a record run/u);
});

test("outside a record run, a listed test whose body passes fails, naming its entry", (t) => {
  const { status, output, issue } = listedRun(t, {});
  assert.equal(status, 1, output);
  assert.match(
    output,
    new RegExp(`listed under #${issue} in tests/helpers/core-refusals\\.ts but passes`, "u"),
  );
  assert.match(output, /skipped: undefined/u);
});
