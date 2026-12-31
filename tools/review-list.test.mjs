import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { resolveFrom, reviewList } from "./review-list.mjs";

const git = (cwd, ...args) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], {
    cwd,
    encoding: "utf8",
  });

function write(root, files) {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
}

/** The command's "Changed tests" section for a test file changed from `base` to `head`, beside `files`. */
function changedTests(t, base, head, files = {}) {
  const root = mkdtempSync(join(tmpdir(), "review-list-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  git(root, "init", "-q", "-b", "main");
  write(root, { ...files, "tests/b.test.ts": base });
  git(root, "add", ".");
  git(root, "commit", "-q", "-m", "base");
  write(root, { "tests/b.test.ts": head });
  const script = fileURLToPath(new URL("review-list.mjs", import.meta.url));
  const out = execFileSync(process.execPath, [script, "--base", "HEAD"], {
    cwd: root,
    encoding: "utf8",
  });
  return out.slice(out.indexOf("## Changed tests"), out.indexOf("\n\n## New exports"));
}

test("the lists name a change's new comment, its added, changed and removed tests and its new export", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "review-list-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  git(root, "init", "-q", "-b", "main");
  const firstCase = '// The first case reads one.\ntest("stays", () => {\n  check(one());\n});\n';
  const helper = 'function one() {\n  const test = Number;\n  return test("1");\n}\n';
  const page = (fixture, body) =>
    `const FIXTURE = String.raw\`\n// Mounts the view.\nconst digits = /\\d+/u;\n${fixture}\`;\n` +
    `evaluate(page, () => {\n${body}  return window.state;\n});\n`;
  const notes = (step) => `const NOTES = String.raw\`\n// A step.\nsay "Hi"${step}\n\`;\n`;
  write(root, {
    "src/a.ts": "export const kept = 1;\n",
    "tools/page.mjs": page("", ""),
    "tools/notes.mjs": notes(""),
    "tests/a.test.ts":
      firstCase + helper + 'test("goes", () => {});\ntest("edited", () => {\n  check(1);\n});\n',
  });
  git(root, "add", ".");
  git(root, "commit", "-q", "-m", "base");
  write(root, {
    "src/a.ts": "export const kept = 1;\n// Why added exists.\nexport function added() {}\n",
    "tests/a.test.ts":
      firstCase +
      helper.replace('test("1")', 'test(" 1")') +
      'test("edited", () => {\n  // The first case reads one.\n  check(2);\n});\ntest("new", () => {});\n',
    "tests/a.oracle.ts": 'test("oracle", () => {});\n',
    "tools/page.mjs": page("// The digits a key ends in.\n", "  // What the page reports.\n"),
    "tools/notes.mjs": notes(" then"),
  });
  const { comments, unread, tests, exports } = reviewList(root, "HEAD");
  await t.test(
    "the comment list includes a copy of a base comment and a String.raw literal's code",
    () => {
      assert.deepEqual(comments, [
        "src/a.ts:2-2 Why added exists.",
        "tests/a.test.ts:10-10 The first case reads one.",
        "tools/page.mjs:4-4 The digits a key ends in.",
        "tools/page.mjs:7-7 What the page reports.",
      ]);
      assert.deepEqual(unread, ["tools/notes.mjs"]);
    },
  );
  await t.test("a helper edit between tests is listed on its own, credited to neither test", () => {
    assert.deepEqual(tests, [
      'added   tests/a.oracle.ts:1 "oracle"',
      "changed outside tests tests/a.test.ts:7-7",
      'changed tests/a.test.ts:9 "edited"',
      'added   tests/a.test.ts:13 "new"',
      'removed tests/a.test.ts "goes"',
    ]);
  });
  assert.deepEqual(exports, ["src/a.ts added"]);
});

test("the command ends with the reading list, ready to answer, and with how, where the change has an item", (t) => {
  const root = mkdtempSync(join(tmpdir(), "review-list-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  git(root, "init", "-q", "-b", "main");
  write(root, { "tools/a.mjs": "" });
  git(root, "add", ".");
  git(root, "commit", "-q", "-m", "base");
  const at = git(root, "rev-parse", "HEAD").slice(0, 10);
  const script = fileURLToPath(new URL("review-list.mjs", import.meta.url));
  // (from a folder of the checkout as well as its top)
  const listed = () => {
    const args = [script, "--base", "HEAD"];
    const cwd = join(root, "tools");
    const out = execFileSync(process.execPath, args, { cwd, encoding: "utf8" });
    return out.slice(out.indexOf("\nReading list ") + 1);
  };
  assert.equal(listed(), `Reading list ${at} on ${at}: 0 items\n`);
  write(root, { "tools/a.mjs": `function f(a) {\n${"  if (a) a();\n".repeat(19)}}\n` });
  const items =
    `Reading list ${at} on ${at}: 1 item, answered by <the builder | the reviewer>\n` +
    "1. f (tools/a.mjs:1): 20 branches, new or under another name\n   -> \n\nWrite behind each arrow stays, simpler, test, gone or noted, ";
  assert.equal(listed().slice(0, items.length), items);
});

test("the other comments of a unit the change touches are listed apart from those on changed lines", (t) => {
  const root = mkdtempSync(join(tmpdir(), "review-list-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  git(root, "init", "-q", "-b", "main");
  const file = (value, note = "") =>
    `export function f() {\n  // Why one.\n  return ${value};\n${note}}\n`;
  write(root, { "src/a.ts": file(1) });
  git(root, "add", ".");
  git(root, "commit", "-q", "-m", "base");
  write(root, { "src/a.ts": file(2, "  // Why two.\n") });
  const script = fileURLToPath(new URL("review-list.mjs", import.meta.url));
  const out = execFileSync(process.execPath, [script, "--base", "HEAD"], {
    cwd: root,
    encoding: "utf8",
  });
  assert.equal(
    out.slice(out.indexOf("## Changed comments"), out.indexOf("\n\n## Changed tests")),
    [
      "## Changed comments: 1",
      "1. src/a.ts:4-4 Why two.",
      "",
      "## Comments of touched units: 1",
      "1. src/a.ts:2-2 Why one. (in function f (lines 1-5))",
    ].join("\n"),
  );
});

test("a base branch that is not on main lists the stacked change alone and says what it compared with; one that conflicts is refused, and a tree is taken as it is (#9691)", (t) => {
  const root = mkdtempSync(join(tmpdir(), "review-list-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const commit = (branch, files) => {
    git(root, "switch", "-q", branch);
    write(root, files);
    git(root, "add", ".");
    git(root, "commit", "-q", "-m", "step");
    return git(root, "rev-parse", "--short=10", "HEAD").trim();
  };
  git(root, "init", "-q", "-b", "main");
  git(root, "commit", "-q", "--allow-empty", "-m", "start");
  commit("main", { "src/a.ts": "export const a = 1;\n" });
  git(root, "switch", "-q", "-c", "lower");
  const lower = commit("lower", { "src/a.ts": "export const b = 1;\n" });
  git(root, "switch", "-q", "-c", "upper");
  commit("upper", { "src/upper.ts": "export const upper = 1;\n" });
  const main = commit("main", { "src/main.ts": "export const main = 1;\n" });
  git(root, "update-ref", "refs/remotes/origin/main", "main");
  git(root, "switch", "-q", "upper");
  git(root, "merge", "-q", "--no-edit", "main");
  const script = fileURLToPath(new URL("review-list.mjs", import.meta.url));
  const run = (base) =>
    spawnSync(process.execPath, [script, "--base", base], { cwd: root, encoding: "utf8" });
  const listed = (base, from) => {
    const { stdout, stderr } = run(base);
    const first = `review-list: the working tree against ${base} (${from})\n`;
    assert.equal(stdout.slice(0, first.length), first, stderr);
    assert.match(
      stdout,
      /\n## New exports: 1\n1\. src\/upper\.ts upper\n\nReading list \w+ on \w+: 0 items\n$/u,
    );
  };
  listed("lower", `what HEAD holds of it and of origin/main: ${lower} and ${main}`);
  const tree = git(root, "merge-tree", "--write-tree", "lower", "main").trim();
  listed(tree, "that tree itself");

  const other = commit("main", { "src/a.ts": "export const c = 1;\n" });
  git(root, "update-ref", "refs/remotes/origin/main", "main");
  git(root, "switch", "-q", "upper");
  git(root, "merge", "-q", "--no-edit", "-X", "ours", "main");
  const refused = run("lower");
  assert.deepEqual([refused.status, refused.stdout], [2, ""]);
  assert.equal(
    refused.stderr,
    `review-list: no one base for lower (what HEAD holds of it and of origin/main: ${lower} and ${other}; ` +
      "conflict on src/a.ts): give a tree as --base, such as the first line of " +
      `git merge-tree --write-tree ${lower} ${other}, which lists those files too\n`,
  );
  assert.match(run("nothing").stderr, /nothing is no commit and no tree/u);
});

test("a test edited only by removing a line is listed as changed", (t) => {
  const trims = 'test("trims", () => {\n  check(" a ".trim());\n';
  assert.equal(
    changedTests(t, `${trims}  check("b");\n});\n`, `${trims}});\n`),
    '## Changed tests: 1\n1. changed tests/b.test.ts:1 "trims"',
  );
});

test("a changed test a held list names by its file, whole or by title, is marked skipped with the issue it waits for, and as one that may be under a helper's file or by a template title, a nested template and an escaped `${` read as they parse (#5978); and one line says how to check any other test", (t) => {
  const tests = (body) =>
    [
      "held",
      "helped",
      "${name}: mode",
      '${n ? `in ${n}` : "out"}: nest',
      "uses \\${n} as text",
      "free",
    ]
      .map((title) => `test(\`${title}\`, () => {\n  ${body}\n});\n`)
      .join("");
  const list = [
    "const LISTED = [",
    '  { file: "tests/b.test.ts", test: "held", issue: 12 },',
    '  { file: "tests/helpers/h.ts", test: "helped", issue: 34 },',
    '  { file: "tests/b.test.ts", test: "one: mode", issue: 78 },',
    '  { file: "tests/b.test.ts", test: "two: mode", issue: 56 },',
    '  { file: "tests/b.test.ts", test: "out: nest", issue: 21 },',
    '  { file: "tests/b.test.ts", test: "uses ${n} as text", issue: 22 },',
    '  { file: "tests/other.test.ts", test: "free", issue: 90 },',
    "];",
  ].join("\n");
  const waits = "SKIPPED while it fails, no evidence: waits for";
  const some = "may be SKIPPED, then no evidence: a title that fits it waits for";
  const check = (held) =>
    `${held} tests or whole test files ("*") are skipped while they fail. Before you name a test as what guards ` +
    "something, also one of a file you did not change, see that it is none of them: " +
    "node tools/review-list.mjs --held tests/ITS/FILE.test.ts";
  assert.equal(
    changedTests(t, tests("check(1);"), tests("check(2);"), {
      "tests/helpers/core-refusals.ts": `${list}\n`,
    }),
    [
      "## Changed tests: 6",
      `1. changed tests/b.test.ts:1 "held" (${waits} #12, core-refusals.ts)`,
      `2. changed tests/b.test.ts:4 "helped" (${some} #34, core-refusals.ts)`,
      `3. changed tests/b.test.ts:7 "\${name}: mode" (${some} #56, #78, core-refusals.ts)`,
      `4. changed tests/b.test.ts:10 "\${n ? \`in \${n}\` : "out"}: nest" (${some} #21, core-refusals.ts)`,
      `5. changed tests/b.test.ts:13 "uses \\\${n} as text" (${waits} #22, core-refusals.ts)`,
      '6. changed tests/b.test.ts:16 "free"',
      check(7),
    ].join("\n"),
  );
  const whole =
    'const LISTED = [\n  { file: "tests/b.test.ts", test: "*", issue: 5, kind: "differs" },\n];\n';
  assert.equal(
    changedTests(t, 'test("a", () => 1);\n', 'test("a", () => 2);\n', {
      "tests/helpers/player-refusals.ts": whole,
    }),
    `## Changed tests: 1\n1. changed tests/b.test.ts:1 "a" (${waits} #5, player-refusals.ts)\n${check(1)}`,
  );
});

test("--held names by title the held tests of a file, also those a helper it imports registers, and says what it cannot see (Q-746)", (t) => {
  const root = mkdtempSync(join(tmpdir(), "review-list-held-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  write(root, {
    "tests/runtime/a.test.ts":
      'import { expectedTest } from "../helpers/play/play.js";\nconst expected = expectedTest(1);\n' +
      'expected("helped", () => {});\ntest("runs", () => {});\ntest(`one of ${1}`, () => {});\n' +
      "for (const { name } of ROWS) test(name, () => {});\n",
    "tests/runtime/d.test.ts": 'test("runs", () => {});\n',
    "tests/runtime/b.test.ts": 'test("helped", () => {});\n',
    "tests/runtime/c.test.ts": 'test("a", () => {});\n',
    "tests/helpers/core-refusals.ts": [
      "const LISTED = [",
      '  { file: "tests/helpers/play/play.ts", test: "helped", issue: 34 },',
      '  { file: "tests/runtime/a.test.ts", test: "one of 1", issue: 56 },',
      '  { file: "tests/runtime/a.test.ts", test: "a row", issue: 78 },',
      '  { file: "tests/runtime/c.test.ts", test: "*", issue: 90 },',
      "];\n",
    ].join("\n"),
  });
  git(root, "init", "-q", "-b", "main");
  const script = fileURLToPath(new URL("review-list.mjs", import.meta.url));
  // (from a folder that is not the checkout's root, as a shell often stands in)
  const held = (...files) =>
    spawnSync(process.execPath, [script, "--held", ...files], {
      cwd: join(root, "tests/runtime"),
      encoding: "utf8",
    });
  const files = ["a.test.ts", join(root, "dist/tests/runtime/b.test.js"), "c.test.ts", "d.test.ts"];
  const { status, stdout } = held(...files);
  assert.equal(status, 0);
  assert.deepEqual(stdout.trimEnd().split("\n"), [
    "tests/runtime/a.test.ts: held tests",
    '  held, so skipped: #56 "one of 1"',
    '  held, so skipped: #78 "a row"',
    '  held, so skipped: #34 "helped"',
    "  1 calls have no written title, and a helper's test may be held: run the file, which prints each skipped test",
    // (a file that does not import that helper can have a test of the same title)
    "tests/runtime/b.test.ts: held tests",
    '  may be held (or another file\'s test of this title is): #34 "helped"',
    "tests/runtime/c.test.ts: held whole, so every test skipped: #90",
    "tests/runtime/d.test.ts: no test held",
  ]);
  const none = held("gone.test.ts");
  assert.deepEqual([none.status, none.stdout], [2, ""]);
  assert.match(none.stderr, /gone\.test\.ts: no such test file/u);
});

test("an edited helper and a row removed from a table are listed outside the tests that use them, in one line per file", (t) => {
  const file = (row, check) =>
    `const ROWS = [\n  "a",\n${row}];\nfunction assertCell(row) {\n  check(${check});\n}\n` +
    'test("cell", () => assertCell(ROWS[0]));\n';
  assert.equal(
    changedTests(t, file('  "b",\n', "row.length"), file("", "row.length > 0")),
    "## Changed tests: 1\n1. changed outside tests tests/b.test.ts: 2 ranges in lines 2-5",
  );
});

test("untracked files are counted as added, and the command says first how many (#4394)", (t) => {
  const root = mkdtempSync(join(tmpdir(), "review-list-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  git(root, "init", "-q", "-b", "main");
  write(root, { "src/a.ts": "export const kept = 1;\n" });
  git(root, "add", ".");
  git(root, "commit", "-q", "-m", "base");
  write(root, {
    "copy/dist/b.js": "// A copied file.\nexport const b = 1;\n",
    "notes.txt": "not code\n",
  });
  const script = fileURLToPath(new URL("review-list.mjs", import.meta.url));
  const run = spawnSync(process.execPath, [script, "--base", "HEAD"], {
    cwd: root,
    encoding: "utf8",
  });
  assert.equal(run.status, 0, run.stderr);
  assert.equal(
    run.stderr,
    "review-list: 1 untracked file(s) count as added whole (the first: copy/dist/b.js); a review of a commit runs " +
      "in a checkout without them\n",
  );
  assert.match(run.stdout, /## Changed comments: 1\n1\. copy\/dist\/b\.js:1/u);
});

test("from a checkout without packages, the touched units compare against the fallback's Prettier, and where none resolves, against the base as committed, saying so", (t) => {
  // (the command's copy has no node_modules; a hook resolves its packages from this checkout's, as the fallback
  // resolves them from the host's main, except `refused`)
  const bare = mkdtempSync(join(tmpdir(), "review-list-bare-"));
  const root = mkdtempSync(join(tmpdir(), "review-list-"));
  t.after(() => {
    rmSync(bare, { recursive: true, force: true });
    rmSync(root, { recursive: true, force: true });
  });
  for (const path of [
    "review-list.mjs",
    "reading-list.mjs",
    "issues/forge.mjs",
    "issues/stacks.mjs",
    "oxlint",
    "repository-checks",
    "test-runner",
  ])
    cpSync(join(import.meta.dirname, path), join(bare, "tools", path), { recursive: true });
  const packages = pathToFileURL(join(import.meta.dirname, "../")).href;
  const hook = (refused) => {
    const path = join(bare, `hook-${refused}.mjs`);
    writeFileSync(
      path,
      'import { registerHooks } from "node:module";\n' +
        "registerHooks({ resolve(specifier, context, next) {\n" +
        `  if (specifier === ${JSON.stringify(refused)})\n` +
        '    throw Object.assign(new Error(`refused ${specifier}`), { code: "ERR_MODULE_NOT_FOUND" });\n' +
        "  try { return next(specifier, context); } catch (error) {\n" +
        '    if (error?.code !== "ERR_MODULE_NOT_FOUND" || /^[./]|:/u.test(specifier)) throw error;\n' +
        `    return next(specifier, { ...context, parentURL: ${JSON.stringify(packages)} });\n` +
        "  }\n} });\n",
    );
    return pathToFileURL(path).href;
  };
  git(root, "init", "-q", "-b", "main");
  // (Prettier writes `(x) => x`; without it, f's line differs from the base's by its tokens)
  const file = (arrow, value) =>
    `export function f() {\n  // Why f.\n  return [1].map(${arrow});\n}\n\n` +
    `export function g() {\n  // Why g.\n  return ${value};\n}\n`;
  write(root, { "src/a.ts": file("x => x", 1) });
  git(root, "add", ".");
  git(root, "commit", "-q", "-m", "base");
  write(root, { "src/a.ts": file("(x) => x", 2) });
  const { NODE_OPTIONS: _options, NODE_PATH: _path, ...env } = process.env;
  const run = (refused) => {
    const result = spawnSync(
      process.execPath,
      ["--import", hook(refused), join(bare, "tools/review-list.mjs"), "--base", "HEAD"],
      { cwd: root, encoding: "utf8", env },
    );
    const { stdout } = result;
    return [
      result.status,
      result.stderr,
      stdout.slice(
        stdout.indexOf("## Comments of touched units"),
        stdout.indexOf("\n\n## Changed tests"),
      ),
    ];
  };
  const g = "src/a.ts:7-7 Why g. (in function g (lines 6-9))";
  assert.deepEqual(run("none"), [0, "", `## Comments of touched units: 1\n1. ${g}`]);
  assert.deepEqual(run("prettier"), [
    0,
    "touched units: this checkout resolves no Prettier, so each base is compared as committed, and a change " +
      "Prettier alone makes counts as touched\n",
    `## Comments of touched units: 2\n1. src/a.ts:2-2 Why f. (in function f (lines 1-4))\n2. ${g}`,
  ]);
});

test("a package the checkout cannot resolve is resolved from the fallback, and any other import fails as before", () => {
  const missing = Object.assign(new Error("missing"), { code: "ERR_MODULE_NOT_FOUND" });
  const context = { parentURL: "file:///head/tools/review-list.mjs" };
  const next = (specifier, { parentURL }) => {
    if (parentURL === context.parentURL) throw missing;
    return { url: `${parentURL}node_modules/${specifier}` };
  };
  const hook = resolveFrom("file:///main/");
  assert.deepEqual(hook("ts-morph", context, next), { url: "file:///main/node_modules/ts-morph" });
  for (const specifier of ["./local.mjs", "/abs.mjs", "node:fs", "#internal"])
    assert.throws(() => hook(specifier, context, next), missing, specifier);
  const other = new Error("unreadable");
  const unreadable = (specifier, { parentURL }) => {
    if (parentURL === context.parentURL) throw other;
    return next(specifier, { parentURL });
  };
  assert.throws(() => hook("ts-morph", context, unreadable), other);
});
