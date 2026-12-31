import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { isolateGit } from "./fixture-git.mjs";

isolateGit();

const tool = fileURLToPath(new URL("./counters.mjs", import.meta.url));
const folders = [];
after(() => folders.forEach((f) => rmSync(f, { recursive: true, force: true })));

const run = (root, ...args) =>
  spawnSync(process.execPath, [tool, root, ...args], { encoding: "utf8" });
const git = (root, ...args) => {
  const r = spawnSync("git", ["-C", root, ...args], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
};

/** A Git checkout of `files` ({path: text}) with all but `untracked` added and committed. */
function checkout(files, untracked = []) {
  const root = mkdtempSync(path.join(tmpdir(), "counters-test-"));
  folders.push(root);
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), text);
  }
  git(root, "init", "-q");
  git(root, "add", ...Object.keys(files).filter((f) => !untracked.includes(f)));
  git(root, "commit", "-q", "-m", "fixture");
  return root;
}

// The directive family: each directive word in each carrier. A carrier is a comment (counted) or text that only looks
// like one (not counted). Its file holds one line per word, so each expected site follows from the two axes alone.
// `only` limits a carrier to one kind of word: TypeScript reads `///` and `/**` openers, the lint rule only `//`, `/*`.
const WORDS = {
  lintDisables: [
    "oxlint-disable",
    "oxlint-disable-line",
    "oxlint-disable-next-line",
    "eslint-disable",
    "eslint-disable-line",
    "eslint-disable-next-line",
  ],
  tsDirectives: ["@ts-expect-error", "@ts-ignore"],
};
const COUNTED = {
  "line comment": { file: "src/line.ts", line: (w) => `// ${w} -- reason` },
  "line comment without a space": { file: "src/tight.ts", line: (w) => `//${w}` },
  "block comment": { file: "src/block.mjs", line: (w) => `/* ${w} */` },
  "trailing comment": { file: "src/trailing.ts", line: (w) => `const x = 1; // ${w}` },
  "triple-slash comment": { file: "src/triple.ts", line: (w) => `/// ${w}`, only: "tsDirectives" },
  "doc comment": { file: "src/doc.ts", line: (w) => `/** ${w} */`, only: "tsDirectives" },
  "JSX expression comment": { file: "src/view.tsx", line: (w) => `const v = <p>{/* ${w} */}</p>;` },
  "Vue script comment": {
    file: "src/View.vue",
    line: (w) => `// ${w}`,
    wrap: (body) => `<template><p>x</p></template>\n<script setup lang="ts">\n${body}\n</script>\n`,
  },
  "Vue script in a component the parser reports an error for": {
    file: "player/Broken.vue",
    line: (w) => `// ${w}`,
    wrap: (body) => `<template><p></template>\n<script setup lang="ts">\n${body}\n</script>\n`,
  },
};
const NOT_COUNTED = {
  string: { file: "src/string.ts", line: (w) => `const s = "// ${w}";` },
  "template literal": { file: "src/template.mjs", line: (w) => `const t = \`\n// ${w}\n\`;` },
  "JSX text": { file: "src/text.tsx", line: (w) => `const p = <p>// ${w}</p>;` },
  "prose comment": { file: "src/prose.ts", line: (w) => `// a mention of \`${w}\`` },
  "longer word": { file: "src/longer.ts", line: (w) => `// ${w}d`, only: "lintDisables" },
  "triple-slash comment": {
    file: "src/triple-lint.ts",
    line: (w) => `/// ${w}`,
    only: "lintDisables",
  },
  "doc comment": { file: "src/doc-lint.ts", line: (w) => `/** ${w} */`, only: "lintDisables" },
  "Vue template comment": {
    file: "src/Template.vue",
    line: (w) => `<!-- ${w} -->`,
    wrap: (body) => `<template>\n${body}\n</template>\n`,
  },
  "block comment opened by a slash": { file: "src/slash.ts", line: (w) => `/*/ ${w} */` },
  // Inside a character class a regular expression can hold `//` and the word, as a text search would read them.
  "regular expression": { file: "src/regex.ts", line: (w) => `const r = /[//${w}]/;` },
  "Vue script setup with src, which Vue refuses": {
    file: "player/Refused.vue",
    line: (w) => `// ${w}`,
    wrap: (body) => `<script setup src="./plain.ts">\n${body}\n</script>\n`,
  },
  "Vue script inside an HTML comment": {
    file: "src/Commented.vue",
    line: (w) => `// ${w}`,
    wrap: (body) => `<template><p>x</p></template>\n<!--\n<script>\n${body}\n</script>\n-->\n`,
  },
  Markdown: { file: "docs/notes.md", line: (w) => `// ${w}` },
  "untracked file": { file: "src/untracked.ts", line: (w) => `// ${w}`, untracked: true },
};

function directiveFixture() {
  const files = {};
  const expected = { lintDisables: [], tsDirectives: [] };
  for (const [carriers, counted] of [
    [COUNTED, true],
    [NOT_COUNTED, false],
  ])
    for (const c of Object.values(carriers)) {
      const words = Object.entries(WORDS).flatMap(([kind, ws]) =>
        !c.only || c.only === kind ? ws.map((w) => [kind, w]) : [],
      );
      // The body's first line is the wrapper's line holding it.
      let line = c.wrap
        ? c
            .wrap("\0")
            .split("\n")
            .findIndex((l) => l.includes("\0")) + 1
        : 1;
      const lines = [];
      for (const [kind, w] of words) {
        if (counted) expected[kind].push(`${c.file}:${line}`);
        lines.push(c.line(w));
        line += c.line(w).split("\n").length;
      }
      files[c.file] = c.wrap ? c.wrap(lines.join("\n")) : `${lines.join("\n")}\n`;
    }
  const untracked = Object.values(NOT_COUNTED)
    .filter((c) => c.untracked)
    .map((c) => c.file);
  return { files, untracked, expected };
}

// Each test-site form, one per line: the counted ones name their kind, the others none; a skip is "off" (without a
// condition), "on condition" or "platform" (a platform guard, #2568).
const SITES = [
  ["skip", 'test.skip("a", () => {});', "off"],
  ["skip", 'it.skip("b", () => {});', "off"],
  ["skip", 'describe.skip("c", () => {});', "off"],
  ["skip", 'suite.skip("d", () => {});', "off"],
  ["skip", 'test("e", { skip: true }, () => {});', "off"],
  ["skip", 'test("f", { skip: process.platform === "win32" }, () => {});', "platform"],
  ["skip", 'test("pa", { skip: "darwin" !== process.platform }, () => {});', "platform"],
  ["skip", 'test("pb", { skip: (process.platform == `win32`) }, () => {});', "platform"],
  [
    "skip",
    'test("pc", { skip: process.platform === "win32" || process.platform === "aix" }, () => {});',
    "platform",
  ],
  [
    "skip",
    'test("pd", { skip: process.platform === "win32" || !tool }, () => {});',
    "on condition",
  ],
  ["skip", 'test("pe", { skip: process.platform.startsWith("win") }, () => {});', "on condition"],
  ["skip", 'test("pf", { skip: os.platform() === "win32" }, () => {});', "on condition"],
  ["skip", 'test("pg", { skip: process.platform === other }, () => {});', "on condition"],
  ["skip", 'test("ph", (t) => { if (process.platform === "win32") t.skip(); });', "on condition"],
  // a binding of the name `process` that is not Node's
  [
    "skip",
    '{ const process = { platform: "a" }; test("pi", { skip: process.platform === "a" }, () => {}); }',
    "on condition",
  ],
  [
    "skip",
    'function pj(process) { test("pj", { skip: process.platform === "a" }, () => {}); }',
    "on condition",
  ],
  [
    "skip",
    'try {} catch (process) { test("pk", { skip: process.platform === "a" }, () => {}); }',
    "on condition",
  ],
  ["skip", 'test.only("g", { "skip": "a reason" }, () => {});', "off"],
  ["skip", 'test("h", (t) => { t.skip("why"); });', "off"],
  ["skip", 'test("sa", { skip }, () => {});', "off"],
  ["skip", 'test("sb", { skip: flag }, () => {});', "off"],
  ["skip", 'test("sc", { skip: `reason` }, () => {});', "off"],
  ["skip", 'test("sd", { skip: !tool }, () => {});', "on condition"],
  ["skip", 'test("se", { skip: has("age") }, () => {});', "on condition"],
  ["skip", 'test("sf", { skip: env.X === "1" ? false : "opt in" }, () => {});', "on condition"],
  ["skip", 'test("sg", { skip: (a && b) }, () => {});', "on condition"],
  ["skip", 'test("sh", (t) => { if (!tool) { t.skip("none"); return; } });', "on condition"],
  ["skip", 'test("si", (t) => { if (tool) {} else t.skip(); });', "on condition"],
  ["skip", 'test("sj", (t) => { x ? t.skip() : 0; });', "on condition"],
  ["skip", 'test("sk", (t) => { missing && t.skip(); });', "on condition"],
  ["skip", 'test("sl", (t) => { if (t.skip()) {} });', "off"],
  ["skip", 'test("sm", (t) => { t.skip() || x; });', "off"],
  ["skip", 'test("sn", (t) => { if (x) [1].forEach(() => { t.skip(); }); });', "off"],
  ["skip", 'test("so", (t) => { [1].forEach(() => { if (x) t.skip(); }); });', "on condition"],
  ["todo", 'test.todo("i");'],
  ["todo", 'it("j", { todo: true });'],
  ["todo", 'test("k", (context) => { context.todo(); });'],
  [null, 'test("l", { skip: false }, () => {});'],
  [null, "walk.skip(value);"],
  [null, 'const s = "test.skip(";'],
  [null, 'test("m", (t) => { story.skip(); });'],
  [null, "function n(t) { t.skip(); }"],
  [null, "test(() => t.skip(), (t) => {});"],
  [null, 'test("r", (u, t) => { t.skip(); });'],
  [null, "test((t) => { t.skip(); }, () => {});"],
  [null, 'it.each([1])("s", (t) => { t.skip(); });'],
];

// The scope family: a context's use inside each binding form, where the form binds the context's own name `t` (it
// hides the context, unless the form evaluates the use in the enclosing scope) or another name `u` (the use is the
// context's). Each case is one line, named by its axis values alone; the expected sites follow from `hides`.
const FORMS = {
  parameter: { hides: true, line: (n, use) => `function f(${n}) { ${use}; }` },
  "destructured parameter": { hides: true, line: (n, use) => `function f({ ${n} }) { ${use}; }` },
  "arrow parameter": { hides: true, line: (n, use) => `const f = (${n}) => ${use};` },
  "block const": { hides: true, line: (n, use) => `{ const ${n} = stub; ${use}; }` },
  "destructured const": {
    hides: true,
    line: (n, use) => `{ const { ${n} } = { ${n}: stub }; ${use}; }`,
  },
  catch: { hides: true, line: (n, use) => `try { throw stub; } catch (${n}) { ${use}; }` },
  "for of": { hides: true, line: (n, use) => `for (const ${n} of [stub]) { ${use}; }` },
  "for let": { hides: true, line: (n, use) => `for (let ${n} = stub; ; ) { ${use}; break; }` },
  "switch let": {
    hides: true,
    line: (n, use) => `switch (0) { case 0: let ${n} = stub; ${use}; }`,
  },
  "named function expression": {
    hides: true,
    line: (n, use) => `const f = function ${n}() { ${use}; };`,
  },
  "named class expression": {
    hides: true,
    line: (n, use) => `const C = class ${n} { m() { ${use}; } };`,
  },
  subtest: { hides: true, line: (n, use) => `await t.test("sub", (${n}) => { ${use}; });` },
  "computed class member": { hides: false, line: (n, use) => `class C { [${use}](${n}) {} }` },
  "computed object member": { hides: false, line: (n, use) => `const o = { [${use}](${n}) {} };` },
};
// A file whose `process` is an import, and the list its skip on `process.platform` belongs in: Node's `process` makes
// it a platform guard, another module's an ordinary condition.
const PROCESS_IMPORTS = {
  "tests/process-default.test.ts": ['import process from "node:process";', "skippedTestsPlatform"],
  "tests/process-namespace.test.ts": [
    'import * as process from "process";',
    "skippedTestsPlatform",
  ],
  "tests/process-other.test.ts": [
    'import { process } from "./host.js";',
    "skippedTestsConditional",
  ],
  "tests/process-other-default.test.ts": [
    'import process from "./host.js";',
    "skippedTestsConditional",
  ],
};
const USES = { shadowed: "t", other: "u" };
const KINDS = ["skip", "todo"];
const SCOPES = Object.entries(FORMS).flatMap(([form, { hides, line }]) =>
  Object.entries(USES).flatMap(([use, name]) =>
    KINDS.map((kind) => ({
      counted: !(hides && use === "shadowed"),
      kind,
      text: `test("${form} ${use} ${kind}", async (t) => { ${line(name, `t.${kind}()`)} });`,
    })),
  ),
);

let fixture;
let result;
let warnings;
before(() => {
  const { files, untracked, expected } = directiveFixture();
  Object.assign(files, {
    "tests/sites.test.ts": `${SITES.map(([, line]) => line).join("\n")}\n`,
    ...Object.fromEntries(
      Object.entries(PROCESS_IMPORTS).map(([file, [line]]) => [
        file,
        `${line}\ntest("x", { skip: process.platform === "win32" }, () => {});\n`,
      ]),
    ),
    "tests/scopes.test.ts": `const stub = { skip() {}, todo() {} };\n${SCOPES.map((c) => c.text).join("\n")}\n`,
    ".oxlintrc.json": JSON.stringify({
      overrides: [
        { files: ["a", "b"], rules: { "no-debugger": "off" } },
        { files: ["c"], rules: { eqeqeq: ["allow", {}], "no-debugger": 0 } },
        // a scope entry, which turns a rule on, and entries without rules: not waiting lists
        { files: ["d"], rules: { "no-debugger": "off", eqeqeq: "error" } },
        { files: ["e"] },
        { rules: {} },
      ],
    }),
    "tools/oxlint/comments/comment-forecasts-allowed.json": JSON.stringify([{}, {}]),
    "tools/oxlint/comments/comment-declarations-waiting.json": JSON.stringify([{}]),
    "tools/oxlint/comments/comment-external-names.json": JSON.stringify([]),
    "tools/repository-checks/imports-waiting.json": JSON.stringify([{}, {}, {}, {}]),
    "tools/oxlint/comments/comment-citations.json": JSON.stringify({
      "src/a.ts": { "#1": 2, "#2": 1 },
      "src/b.ts": { "#1": 4 },
    }),
  });
  fixture = { root: checkout(files, untracked), expected };
  const r = run(fixture.root, "--json");
  assert.equal(r.status, 0, r.stderr);
  result = JSON.parse(r.stdout);
  warnings = r.stderr;
});

test("a directive counts only as a comment, in each carrier, at its line", () => {
  for (const kind of Object.keys(WORDS)) {
    assert.deepEqual(result.sites[kind].toSorted(), fixture.expected[kind].toSorted(), kind);
    assert.equal(result.counters[kind], fixture.expected[kind].length);
  }
});

test("a .vue file the parser reports errors for is named once on stderr, and still counts", () => {
  // Its counted blocks are checked with the directive family; here, the note and the exit status.
  assert.deepEqual(warnings.trim().split("\n").toSorted(), [
    "counters: player/Broken.vue: Element is missing end tag.; counted the script blocks Vue returned",
    'counters: player/Refused.vue: <script setup> cannot use the "src" attribute because its syntax will be ambiguous outside of the component.; counted the script blocks Vue returned',
  ]);
});

test("each node:test skip and todo form counts, and calls that only look like one do not", () => {
  const at = (kind) =>
    SITES.flatMap(([k], i) => (k === kind ? [`tests/sites.test.ts:${i + 1}`] : []));
  const of = (sites) => sites.filter((s) => s.startsWith("tests/sites.test.ts:"));
  assert.deepEqual(of(result.sites.skippedTests), at("skip"));
  assert.deepEqual(of(result.sites.todoTests), at("todo"));
});

test("a skip is a platform guard or on a condition only in the forms the header names, and without one otherwise", () => {
  const at = (when) =>
    SITES.flatMap(([, , w], i) => (w === when ? [`tests/sites.test.ts:${i + 1}`] : []));
  const of = (sites) => sites.filter((s) => s.startsWith("tests/sites.test.ts:"));
  assert.deepEqual(of(result.sites.skippedTestsConditional), at("on condition"));
  assert.deepEqual(of(result.sites.skippedTestsUnconditional), at("off"));
  assert.deepEqual(of(result.sites.skippedTestsPlatform), at("platform"));
  // every skip, also the scope family's, is in exactly one of the three
  const c = result.counters;
  assert.equal(
    c.skippedTestsConditional + c.skippedTestsUnconditional + c.skippedTestsPlatform,
    c.skippedTests,
  );
  assert.deepEqual(
    [
      ...result.sites.skippedTestsConditional,
      ...result.sites.skippedTestsUnconditional,
      ...result.sites.skippedTestsPlatform,
    ].toSorted(),
    result.sites.skippedTests.toSorted(),
  );
});

test("a skip on `process.platform` is a platform guard only where `process` is Node's, also when imported", () => {
  for (const [file, [, list]] of Object.entries(PROCESS_IMPORTS))
    for (const key of ["skippedTestsPlatform", "skippedTestsConditional"])
      assert.deepEqual(
        result.sites[key].filter((site) => site.startsWith(`${file}:`)),
        key === list ? [`${file}:2`] : [],
        `${file} ${key}`,
      );
});

test("a context's use counts only where the binder resolves its name to the test's context", () => {
  for (const kind of KINDS) {
    const site = kind === "skip" ? "skippedTests" : "todoTests";
    const expected = SCOPES.flatMap((c, i) =>
      c.kind === kind && c.counted ? [`tests/scopes.test.ts:${i + 2}`] : [],
    );
    const found = result.sites[site].filter((s) => s.startsWith("tests/scopes.test.ts:"));
    assert.deepEqual(found, expected, kind);
  }
});

test("the lists count their entries, and HEAD is reported", () => {
  const c = result.counters;
  assert.deepEqual(
    [
      c.oxlintOverrideFiles,
      c.forecastsAllowed,
      c.declarationsWaiting,
      c.externalNames,
      c.importsWaiting,
      c.citations,
    ],
    [3, 2, 1, 0, 4, 7],
  );
  assert.equal(result.commit, git(fixture.root, "rev-parse", "HEAD"));
  const text = run(fixture.root);
  assert.equal(text.status, 0, text.stderr);
  assert.match(text.stdout, /^Comment citations: 7$/mu);
});

test("a tree from before tools/oxlint/comments/ counts the lists at their earlier paths", () => {
  const root = checkout({
    "tools/oxlint/comment-forecasts-allowed.json": JSON.stringify([{}]),
    "tools/oxlint/comment-declarations-waiting.json": JSON.stringify([{}, {}]),
    "tools/oxlint/comment-external-names.json": JSON.stringify([{}, {}, {}]),
    "tools/oxlint/comment-citations.json": JSON.stringify({ "src/a.ts": { "#1": 5 } }),
  });
  const r = run(root, "--json");
  assert.equal(r.status, 0, r.stderr);
  const c = JSON.parse(r.stdout).counters;
  assert.deepEqual(
    [c.forecastsAllowed, c.declarationsWaiting, c.externalNames, c.citations],
    [1, 2, 3, 5],
  );
});

test("a missing list is absent, and a list of another shape or a ROOT that is no checkout stops the tool", () => {
  const root = checkout({ "src/a.ts": "export {};\n" });
  const r = run(root, "--json");
  assert.equal(r.status, 0, r.stderr);
  const c = JSON.parse(r.stdout).counters;
  for (const key of [
    "oxlintOverrideFiles",
    "forecastsAllowed",
    "declarationsWaiting",
    "externalNames",
    "importsWaiting",
    "citations",
  ])
    assert.equal(c[key], null, key);
  assert.match(run(root).stdout, /^Comment external names \(may grow\): absent$/mu);

  for (const [file, text, message] of [
    [
      "tools/oxlint/comments/comment-forecasts-allowed.json",
      "{}",
      /comment-forecasts-allowed\.json is not an array/u,
    ],
    [
      ".oxlintrc.json",
      '{"overrides": null}',
      /\.oxlintrc\.json is not an object whose `overrides`/u,
    ],
    [
      ".oxlintrc.json",
      '{"overrides": [{"files": null}]}',
      /\.oxlintrc\.json is not overrides with `files`/u,
    ],
  ]) {
    const m = run(checkout({ [file]: text }), "--json");
    assert.equal(m.status, 2, text);
    assert.match(m.stderr, message);
  }

  const notCheckout = mkdtempSync(path.join(tmpdir(), "counters-test-"));
  folders.push(notCheckout);
  assert.equal(run(notCheckout).status, 2);
  assert.equal(run(path.join(fixture.root, "src")).status, 2);
});

test("the file list holds the code files of more than 2000 lines, as Git counts them, longest first", () => {
  const lines = (n) => "void 0;\n".repeat(n);
  const root = checkout({
    "src/edge.ts": lines(2000),
    "player/over.ts": lines(2001),
    // a last line without a final newline still counts
    "tools/open.mjs": `${lines(2001)}void 0;`,
    "docs/outside.ts": lines(3000),
  });
  const r = run(root, "--json");
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout).structureQuestionFiles, [
    { file: "tools/open.mjs", lines: 2002 },
    { file: "player/over.ts", lines: 2001 },
  ]);
  const text = run(root);
  assert.equal(text.status, 0, text.stderr);
  assert.match(
    text.stdout,
    /^Files the structure check asks its question of \(more than 2000 lines\):\n {2}2002 tools\/open\.mjs\n {2}2001 player\/over\.ts\n$/mu,
  );
});

test("--base lists the files of the list that the change from REF grew or brought over the limit", () => {
  const lines = (n) => "void 0;\n".repeat(n);
  const root = checkout({
    // at the limit at REF by the list's rule: a last line without a final newline counts
    "src/edge.ts": `${lines(1999)}void 0;`,
    "src/over.ts": lines(2001),
    "src/shrink.ts": lines(3000),
    "src/same.ts": lines(2500),
  });
  const changed = {
    "src/edge.ts": lines(2001),
    "src/over.ts": lines(2002),
    "src/shrink.ts": lines(2900),
    "tools/new.mjs": lines(2100),
  };
  for (const [file, text] of Object.entries(changed)) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), text);
  }
  git(root, "add", ...Object.keys(changed));
  git(root, "commit", "-q", "-m", "change");
  const r = run(root, "--json", "--base", "HEAD~1");
  assert.equal(r.status, 0, r.stderr);
  const listed = JSON.parse(r.stdout);
  assert.equal(listed.base, git(root, "rev-parse", "HEAD~1"));
  assert.deepEqual(listed.structureQuestionChanges, [
    { file: "tools/new.mjs", lines: 2100, baseLines: null, change: "new" },
    { file: "src/over.ts", lines: 2002, baseLines: 2001, change: "grew" },
    { file: "src/edge.ts", lines: 2001, baseLines: 2000, change: "crossed" },
  ]);
  const text = run(root, "--base", "HEAD~1");
  assert.equal(text.status, 0, text.stderr);
  assert.match(
    text.stdout,
    /^Of those, the files the change from \w+ grew or brought over the limit:\n.*\(new\)\n.*\(grew, 2001 at base\)\n.*\(crossed, 2000 at base\)\nFunctions the change touched that grew by 8 branches or more in 30 days, to 20 or more:\n {2}none\n$/mu,
  );
  assert.equal(run(root, "--base", "no-such-ref").status, 2);
});

test("@ts- directives are counted in tests and outside, by the path", () => {
  const places = [
    "tests/a.ts",
    "src/a.test.ts",
    "tests/helpers/h.ts",
    "src/a.ts",
    "tools/t.mjs",
    "src/tests/x.ts",
    "src/a.testing.ts",
  ];
  const root = checkout(
    Object.fromEntries(places.map((file) => [file, "// @ts-expect-error\nvoid 0;\n"])),
  );
  const r = run(root, "--json");
  assert.equal(r.status, 0, r.stderr);
  const c = JSON.parse(r.stdout).counters;
  assert.deepEqual([c.tsDirectives, c.tsDirectivesInTests, c.tsDirectivesOutsideTests], [7, 3, 4]);
  const text = run(root);
  assert.equal(text.status, 0, text.stderr);
  assert.match(
    text.stdout,
    /^@ts-expect-error and @ts-ignore: 7\n@ts- directives outside tests: 4\n@ts- directives in tests: 3$/mu,
  );
});

test("the type core's refusal list counts its tests by name, its whole files, each also by kind, the tests in a whole file, and each issue's entries", () => {
  const entry = (file, name, issue, kind = "") =>
    `  { file: ${JSON.stringify(file)}, test: ${JSON.stringify(name)}, issue: ${issue}${kind} },`;
  const list = [
    // (an entry's form above the array is no entry)
    "/*",
    entry("tests/c.test.ts", "*", 9999),
    "*/",
    "const LISTED = [",
    entry("tests/a.test.ts", 'one "quoted"', 3966),
    entry("tests/a.test.ts", "two", 3991, ', kind: "differs"'),
    entry("tests/b.test.ts", "*", 3966),
    entry("tests/b.test.ts", "never registers", 5691),
    "];",
    "",
  ].join("\n");
  const r = run(checkout({ "tests/helpers/core-refusals.ts": list }), "--json");
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  const { refusalTests, refusalTestsDiffers, refusalFiles, refusalFilesDiffers } = out.counters;
  assert.deepEqual(
    [refusalTests, refusalTestsDiffers, refusalFiles, refusalFilesDiffers],
    [3, 1, 1, 0],
  );
  assert.equal(out.counters.refusalTestsUnregistered, 1);
  assert.deepEqual(out.refusalsByIssue, { 3966: 2, 3991: 1, 5691: 1 });
  assert.deepEqual(out.refusalsByIssueKind[3991], { refused: 0, differs: 1 });
  const text = run(checkout({ "a.mjs": "\n" }));
  assert.match(text.stdout, /^Tests the type core's list skips by name: absent$/mu);
  // (a malformed line of the array stops the tool, as it stops the suite's reader: the default kind is not written)
  const written = list.replace(
    entry("tests/a.test.ts", "two", 3991, ', kind: "differs"'),
    entry("tests/a.test.ts", "two", 3991, ', kind: "refused"'),
  );
  const malformed = run(checkout({ "tests/helpers/core-refusals.ts": written }));
  assert.equal(malformed.status, 2, malformed.stdout);
  assert.match(malformed.stderr, /core-refusals\.ts:\d+: a malformed entry/u);
});
