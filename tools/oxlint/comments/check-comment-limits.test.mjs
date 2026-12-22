import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { isolateGit } from "../../fixture-git.mjs";
import { checkAll, checkChanged } from "./check-comment-limits.mjs";

isolateGit();

const tool = fileURLToPath(new URL("./check-comment-limits.mjs", import.meta.url));

/** Writes `text` to `path` under `root`, or a link to `text.link`. */
function write(root, path, text) {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  if (typeof text === "object") symlinkSync(text.link, join(root, path));
  else writeFileSync(join(root, path), text);
}

/** `use`'s result on a temporary folder holding `files` (path to text). */
function inFolder(files, use) {
  const root = mkdtempSync(join(tmpdir(), "comment-limits-"));
  try {
    for (const [path, text] of Object.entries(files)) write(root, path, text);
    return use(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

/** The findings over every comment of `files`, each as `path:line: <its message up to the first colon>`. */
const refused = (files) =>
  inFolder(files, (root) =>
    checkAll(root).found.map(
      ({ fileName, line, message }) => `${fileName}:${line}: ${message.split(":")[0]}`,
    ),
  );

const lines = (count, prefix = "// ") =>
  Array.from({ length: count }, (_, at) => `${prefix}line ${at + 1} of the reason`).join("\n");
const block = (count) => `/**\n${lines(count, " * ")}\n */`;

test("each case refuses its example and passes the one beside it", () => {
  for (const [name, source, expected] of [
    ["five lines", `${block(5)}\nexport const a = 1;\n`, "a.ts:1: a comment of 5 lines"],
    ["four lines", `${block(4)}\nexport const a = 1;\n`, null],
    [
      "type annotations are not counted",
      "/**\n * One.\n * Two.\n * Three.\n * Four.\n * @param {string} name\n * @returns {number}\n */\nexport function a(name) {}\n",
      null,
    ],
    ["a titled divider", "// Functions ----------\nconst a = 1;\n", "a.ts:1: a section divider"],
    ["a rule", "// ==========\nconst a = 1;\n", "a.ts:1: a section divider"],
    ["a list label", "// ---- origin: a native receiver\nconst a = 1;\n", null],
    [
      "code",
      "// const total = sum(rows);\n// if (total > 0) {\nconst a = 1;\n",
      "a.ts:1: commented-out code",
    ],
    ["prose naming a call", "// `flush()` runs last;\nconst a = 1;\n", null],
    [
      "type annotations are read by no case",
      '/**\n * @typedef {{\n *   a: "}}",\n *   b: number,\n *   c: number,\n *   d: number,\n * }} Shape\n * @param {number} yesterday\n */\nexport function age(yesterday) {}\n',
      null,
    ],
    [
      "a quoted brace ends no annotation",
      '/**\n * @param {"{"} token\n * formerly the count\n */\nexport function f(token) {}\n',
      'a.ts:1: history in a comment ("formerly")',
    ],
    [
      "a template literal type spans lines",
      "/**\n * @typedef {{\n * tag: `\n * }}\n * `,\n * a: number,\n * b: number,\n * c: number,\n * d: number,\n * }} Shape\n */\nconst x = 1;\n",
      null,
    ],
    [
      "a brace after the type is prose",
      "/**\n * @param {string} token - the opening { character\n * formerly the count\n */\nexport function f(token) {}\n",
      'a.ts:1: history in a comment ("formerly")',
    ],
    [
      "an annotation outside a doc comment is prose",
      "// @type {string} formerly the count\nconst a = 1;\n",
      'a.ts:1: history in a comment ("formerly")',
    ],
    [
      "a call is no declaration",
      "function readonlyBuffers() {}\n// Buffers are readonly.\nreadonlyBuffers();\n",
      null,
    ],
    [
      "a call with a function argument is no declaration",
      "function readonlyBuffers(callback) {}\n// Buffers are readonly.\nreadonlyBuffers(function () {\n});\n",
      null,
    ],
    [
      "a declaration inside the next line's statement, a call's object property, is not the next line's",
      "// Buffers are readonly.\nconsume({ readonlyBuffers: receive() });\n",
      null,
    ],
    [
      "a declaration inside the next line's statement, a variable inside an `if`, is not the next line's",
      "// Buffers are readonly.\nif (ready) { const readonlyBuffers = Object.freeze([]); }\n",
      null,
    ],
    [
      "a declaration inside the next line's statement, a variable inside a call, is not the next line's",
      "// Buffers are readonly.\nconsume(() => { const readonlyBuffers = Object.freeze([]); });\n",
      null,
    ],
    [
      "a declaration inside the next line's statement, a function inside a call, is not the next line's",
      "// Buffers are readonly.\nconsume(() => { function readonlyBuffers() {} });\n",
      null,
    ],
    [
      "a declaration inside the next line's statement, a class inside a call, is not the next line's",
      "// Buffers are readonly.\nconsume(() => { class ReadonlyBuffers {} });\n",
      null,
    ],
    [
      "a declaration inside the next line's statement, a variable inside a block, is not the next line's",
      "// Buffers are readonly.\n{ const readonlyBuffers = Object.freeze([]); }\n",
      null,
    ],
    [
      "a declaration inside the next line's statement, a variable inside a `try`, is not the next line's",
      "// Buffers are readonly.\ntry { const readonlyBuffers = Object.freeze([]); } catch {}\n",
      null,
    ],
    [
      "a template's constraint and a class's type are annotations",
      "/**\n * @template {{\n *   formerly: number\n * }} T\n */\nfunction identity(value) { return value; }\n/** @extends {Formerly} */\nclass A {}\n",
      null,
    ],
    ["a usage line", "//   node tools/check.mjs [--base <ref>]\nconst a = 1;\n", null],
    [
      "history",
      "// since #2378 a call is a stop too\nconst a = 1;\n",
      'a.ts:1: history in a comment ("since #2378")',
    ],
    ["a state", "// false when the record is no longer kept\nconst a = 1;\n", null],
    [
      "the name restated",
      "/** The entries of calls. */\nexport interface CallEntries {}\n",
      "a.ts:1: a comment that only repeats the name below it (CallEntries)",
    ],
    [
      "the name restated above a doc comment and its declaration on one line",
      "// Buffers are readonly.\n/** Keeps a constraint. */ const readonlyBuffers = [];\n",
      "a.ts:1: a comment that only repeats the name below it (readonlyBuffers)",
    ],
    [
      "more than the name",
      "/** The entries of calls, in source order. */\nexport interface CallEntries {}\n",
      null,
    ],
  ])
    assert.deepEqual(refused({ "a.ts": source }), expected === null ? [] : [expected], name);
  // (a moved pin's ground in tests/ names its change by `since #N`)
  assert.deepEqual(
    refused({ "tests/a.test.ts": "// since #2378 a call is a stop too\nconst a = 1;\n" }),
    [],
  );
});

test("one comment is a block comment or a run of `//` lines alone on consecutive lines at one column", () => {
  const four = lines(4);
  for (const [name, file, source, expected] of [
    ["a run of five", "a.ts", `${lines(5)}\nconst a = 1;\n`, ["a.ts:1: a comment of 5 lines"]],
    ["a comment after code stands alone", "a.ts", `const a = 1; // the first\n${four}\n`, []],
    ["a blank line splits", "a.ts", `${four}\n\n${four}\n`, []],
    ["another column splits", "a.ts", `${four}\n  // inside\nconst a = 1;\n`, []],
    ["a string is no comment", "a.ts", `const a = \`\n${lines(6)}\n\`;\n`, []],
    ["JSX text is no comment", "a.tsx", "export const view = <p>// formerly</p>;\n", []],
    [
      "a comment after a script's tag stands alone",
      "a.vue",
      `<script setup>${lines(1)}\n${four}\n</script>\n`,
      [],
    ],
    [
      "a script's JSX text is no comment",
      "a.vue",
      '<script setup lang="tsx">\nconst v = <p>// formerly</p>;\n</script>\n',
      [],
    ],
    [
      "a lone CR before a script ends a line",
      "a.vue",
      "<!-- a\rb -->\n<script setup>\n// formerly the count\nconst x = 1;\n</script>\n",
      ['a.vue:4: history in a comment ("formerly")'],
    ],
  ])
    assert.deepEqual(refused({ [file]: source }), expected, name);
  // (a template's comment is not read; a script's is, at its line in the file)
  assert.deepEqual(
    refused({
      "a.vue": `<template>\n  <!--\n${lines(6)}\n  -->\n</template>\n<script setup lang="ts">\n${block(5)}\nconst a = 1;\n</script>\n`,
    }),
    ["a.vue:12: a comment of 5 lines"],
  );
});

test("comments a tool reads, set forms, licences and generated files are outside the rule", () => {
  const four = lines(4);
  for (const [name, source] of [
    [
      "a lint directive",
      `// oxlint-disable-next-line no-debugger -- fixture\n${four}\ndebugger;\n`,
    ],
    ["an EVIDENCE: reason", `// EVIDENCE: validation: checked above.\n${four}\nconst a = 1;\n`],
    [
      "a type-check marker",
      `// @ts-expect-error the fixture is malformed\n${four}\nconst a = 1;\n`,
    ],
    ["a globals list", "/* global\n  a,\n  b,\n  c,\n  d,\n  e */\n"],
    ["a pin mark", `// pins: a total | line /x/\n${four}\n`],
    [
      "a moved pin's ground",
      `// 18 units more at demand 64 since #1828: one more walk;\n${four}\n`,
    ],
    ["a licence", `/*!\n${lines(6, " * ")}\n * Copyright the authors\n */\n`],
    [
      "a generated file",
      `// Generated by tools/generate.mjs. Do not edit.\n\n${lines(5)}\n// ----------\n`,
    ],
    [
      "a generated file, marked later in its first comment",
      `/**\n * The case pairs.\n * @generated\n */\n${lines(5)}\n`,
    ],
  ])
    assert.deepEqual(refused({ "a.ts": source }), [], name);
  // (near forms are read: prose that begins with "global", a pin's ground without its change)
  assert.deepEqual(
    refused({
      "a.ts": `/* global names are the session's\n${lines(4, " * ")} */\n// 18 units more at demand 64: one more walk;\n${four}\n`,
    }),
    ["a.ts:1: a comment of 5 lines", "a.ts:6: a comment of 5 lines"],
  );
});

test("EVIDENCE: exempts as a comment's first text or a directive's reason, a directive as its own line (#3070)", () => {
  const five = lines(5);
  const directive =
    "// oxlint-disable-next-line no-debugger -- EVIDENCE: fixture: a stop since #12";
  assert.deepEqual(
    refused({
      // (EVIDENCE: after the first text, as in the issue)
      "a.ts": `${lines(4)}\n// EVIDENCE: validation: checked above.\nconst a = 1;\n`,
      // (a directive after prose: the prose is read, the directive line not)
      "c.ts": `${five}\n${directive}\ndebugger;\n`,
      // (a block comment that is no directive, though a later line begins as one)
      "d.ts": `/*\n${lines(4, " * ")}\n * @ts-ignore the fixture\n */\nconst a = 1;\n`,
      // (a directive's reason does not exempt the prose beside it from the other cases)
      "e.ts": `// Moved here since #12.\n${directive}\ndebugger;\n`,
      "f.ts":
        "// Cache entries.\n// @ts-expect-error the fixture is malformed\nconst cacheEntries: number = 1;\n",
    }),
    [
      "a.ts:1: a comment of 5 lines",
      "c.ts:1: a comment of 5 lines",
      "d.ts:1: a comment of 5 lines",
      'e.ts:1: history in a comment ("since #12")',
      "f.ts:1: a comment that only repeats the name below it (cacheEntries)",
    ],
  );
  // (the near misses: what a tool reads is still left out)
  assert.deepEqual(
    refused({
      "b.ts": `/**\n * EVIDENCE: validation: checked above.\n${lines(5, " * ")}\n */\nconst a = 1;\n`,
      "d.ts": `${directive}\n// @ts-expect-error since #12\ndebugger;\n`,
      "e.ts": `/* oxlint-disable-next-line no-debugger -- EVIDENCE: fixture:\n${lines(5, "   ")} */\ndebugger;\n`,
      "f.ts": `${lines(4)}\n// prettier-ignore\nconst a={b:1};\n`,
    }),
    [],
  );
});

test("the cap's refusal says how many characters must go to fit four lines at the comment's indent", () => {
  // Four lines of 95 columns after `  // ` hold 380; five lines of 80 hold 404 with their joining spaces.
  const long = lines(5, "  // ").replace(/line \d+ of the reason/gu, "x".repeat(80));
  const source = `function f() {\n${long}\n  const a = 1;\n\n${lines(5, "  // ")}\n  return a;\n}\n`;
  assert.deepEqual(
    inFolder({ "a.ts": source }, (root) =>
      checkAll(root).found.map(({ message }) => message.split(";")[0]),
    ),
    [
      "a comment of 5 lines: cut it to 4 or fewer by removing about 24 of its 404 characters (4 lines of 100 columns at this indent hold about 380), not by rewording it",
      "a comment of 5 lines: cut it to 4 or fewer by rewrapping it: its 104 characters fit the about 380 that 4 lines of 100 columns hold at this indent",
    ],
  );
});

const marker = "// long-comment -- each quirk below was verified on a device";

test("a long-comment marker with a reason lifts the cap, and only the cap, for its comment", () => {
  for (const [name, source, expected] of [
    ["a marker with a reason", `${marker}\n${lines(5)}\nconst a = 1;\n`, []],
    ["the same comment without it", `${lines(6)}\nconst a = 1;\n`, ["a comment of 6 lines"]],
    [
      "a marker in a doc comment",
      `/**\n * ${marker.slice(3)}\n${lines(5, " * ")}\n */\nexport const a = 1;\n`,
      [],
    ],
    ["no reason", `// long-comment\n${lines(5)}\n`, ["a long-comment marker without a reason"]],
    [
      "an empty reason",
      `// long-comment --\n${lines(5)}\n`,
      ["a long-comment marker without a reason"],
    ],
    [
      "a reason in another form",
      `// long-comment: verified on a device\n${lines(5)}\n`,
      ["a long-comment marker without a reason"],
    ],
    ...["-- ", "-- ...", "-- 4.0 (!)"].map((rest) => [
      `a reason without a word: long-comment ${rest}`,
      `// long-comment ${rest}\n${lines(5)}\n`,
      ["a long-comment marker without a reason"],
    ]),
    [
      "a reason of words, whatever they say",
      `// long-comment -- It must be long\n${lines(5)}\n`,
      [],
    ],
    [
      "a reason without its space",
      `// long-comment --verified on a device\n${lines(5)}\n`,
      ["a long-comment marker without a reason"],
    ],
    [
      "prose that begins with the word",
      "// long-comment is the token this scanner reads.\nconst a = 1;\n",
      [],
    ],
    [
      "prose that begins with the word on a later line",
      `${marker}\n// long-comment is the token this scanner reads.\n${lines(4)}\n`,
      [],
    ],
    [
      "a marker on four lines",
      `${marker}\n${lines(4)}\n`,
      ["a long-comment marker on a comment of 4 lines"],
    ],
    [
      "a marker after the first line",
      `${lines(2)}\n${marker}\n${lines(3)}\n`,
      ["a long-comment marker after the comment's first line", "a comment of 6 lines"],
    ],
    [
      "a word that only begins like it",
      `// long-comments are rare\n${lines(5)}\n`,
      ["a comment of 6 lines"],
    ],
    ["a divider", `${marker}\n${lines(4)}\n// ----------\n`, ["a section divider"]],
    [
      "history",
      `${marker}\n${lines(4)}\n// since #2378 a call is a stop too\n`,
      ['history in a comment ("since #2378")'],
    ],
    [
      "code",
      `${marker}\n${"// const total = sum(rows);\n".repeat(5)}const a = 1;\n`,
      ["commented-out code"],
    ],
    [
      "the name restated",
      `${marker}\n${"// Sentinel.\n".repeat(5)}export const sentinel = 1;\n`,
      ["a comment that only repeats the name below it (sentinel)"],
    ],
  ])
    assert.deepEqual(
      refused({ "a.ts": source }),
      expected.map((message) => `a.ts:1: ${message}`),
      name,
    );
});

test("the check counts the tree's long-comment markers and how many the change adds", () => {
  const long = (name) => `${marker}\n${lines(5)}\nexport const ${name} = 1;\n`;
  const inString = `const s = \`\n${marker}\n${lines(5)}\n\`;\n`;
  assert.equal(
    inFolder(
      {
        "a.ts": long("a"),
        "b.ts": `${long("b")}${long("c")}`,
        "s.ts": inString,
        "p.ts": "// long-comment is the token this scanner reads.\nconst p = 1;\n",
      },
      (root) => checkAll(root).exceptions,
    ),
    3,
  );
  const counted = (base, head, then) =>
    repository(base, head, (root, git) => {
      then?.(root, git);
      const { exceptions, added } = checkChanged(root, "main");
      return [exceptions, added];
    });
  assert.deepEqual(counted({ "a.ts": long("a") }, { "b.ts": long("b"), "s.ts": inString }), [2, 1]);
  assert.deepEqual(
    counted({ "a.ts": long("a") }, { "a.ts": null, "b.ts": long("a") }),
    [1, 0],
    "a move",
  );
  assert.deepEqual(counted({ "a.ts": long("a") }, { "a.ts": "\n" }), [0, -1], "a removal");
  assert.deepEqual(
    counted({ "a.ts": "\n" }, {}, (root) => write(root, "u.ts", long("u"))),
    [1, 1],
    "an untracked file",
  );
  assert.deepEqual(
    counted({ ".gitignore": "i.ts\n", "a.ts": "\n" }, {}, (root) => write(root, "i.ts", long("i"))),
    [1, 1],
    "an ignored file, which --all reads too",
  );
});

/** `use`'s result on a repository with `base` committed on `main` and `head` on `work` (a path's `null` deletes it). */
function repository(base, head, use) {
  return inFolder(base, (root) => {
    const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" });
    git("init", "-q", "-b", "main");
    git("add", "-A");
    git("commit", "-q", "-m", "base");
    git("switch", "-q", "-c", "work");
    for (const [path, text] of Object.entries(head))
      if (text === null) rmSync(join(root, path));
      else write(root, path, text);
    git("add", "-A");
    git("commit", "-q", "--allow-empty", "-m", "head");
    return use(root, git);
  });
}

/** The comments the change from `base` to `head` refuses against `main`, as `path:line`, after `then` ran. */
const changedRefusals = (base, head, then = () => {}) =>
  repository(base, head, (root, git) => {
    then(root, git);
    return checkChanged(root, "main").found.map(({ fileName, line }) => `${fileName}:${line}`);
  });

test("outside a touched unit, only new and changed comments are read: an edited long comment is refused, a moved one is not", () => {
  const long = `${block(6)}\nexport const a = 1;\n`;
  const moved = `${block(6)}\nexport function b() {}\n`;
  // (a change to code alone, beside a long comment and a divider, refuses nothing)
  assert.deepEqual(
    changedRefusals(
      { "a.ts": `${long}// ----------\n` },
      { "a.ts": `${long.replace("1;", "2;")}// ----------\n` },
    ),
    [],
  );
  assert.deepEqual(changedRefusals({ "a.ts": "export const a = 1;\n" }, { "a.ts": long }), [
    "a.ts:1",
  ]);
  assert.deepEqual(
    changedRefusals({ "a.ts": long }, { "a.ts": long.replace("line 3", "line three") }),
    ["a.ts:1"],
    "an edit",
  );
  assert.deepEqual(
    changedRefusals({ "a.ts": long }, { "a.ts": long.replace(" * line 3 of the reason\n", "") }),
    [],
    "a removed line adds none",
  );
  const rewrapped = [
    "class C {",
    "  /**",
    "   * line 1 of the reason line 2 of the reason",
    ...[3, 4, 5, 6].map((at) => `   * line ${at} of the reason`),
    "   */",
    "  b() {}",
    "}",
    "",
  ].join("\n");
  const unwrapped = [
    "class C {",
    "/**",
    ...[1, 2, 3, 4, 5, 6].map((at) => ` * line ${at} of the reason`),
    " */",
    "b() {}",
    "}",
    "",
  ].join("\n");
  for (const [name, base, head] of [
    [
      "within a file",
      { "a.ts": `export const a = 1;\n${moved}` },
      { "a.ts": `${moved}export const a = 1;\n` },
    ],
    ["to another file", { "a.ts": moved }, { "a.ts": "\n", "b.ts": moved }],
    ["with its file", { "a.ts": moved }, { "a.ts": null, "c/b.ts": moved }],
    ["re-indented and rewrapped", { "a.ts": unwrapped }, { "a.ts": rewrapped }],
  ])
    assert.deepEqual(changedRefusals(base, head), [], name);
  // Outside a touched unit, a copy of a comment the base of a touched file has is not read, even when it restates its
  // new declaration's name and the kept comment does not restate its own.
  for (const [name, base, head] of [
    [
      "two copies of one moved comment",
      { "a.ts": moved },
      { "a.ts": "\n", "b.ts": moved, "c.ts": moved },
    ],
    [
      "a copy of a comment a deletion kept",
      { "a.ts": `/**\n *\n${lines(5, " * ")}\n */\nexport const a = 1;\n` },
      {
        "a.ts": `${block(5)}\nexport const a = 1;\n`,
        "b.ts": `${block(5)}\nexport const b = 1;\n`,
      },
    ],
    [
      "a copy beside a comment kept on an edited line",
      { "a.ts": "const a = 1; // formerly the count\n" },
      {
        "a.ts": "const a = 2; // formerly the count\n",
        "b.ts": "const b = 1; // formerly the count\n",
      },
    ],
    [
      "a copy that repeats its name beside a kept comment",
      { "a.ts": "const n = 1; /** The entries of calls. */\ninterface Registry {}\n" },
      {
        "a.ts":
          "/** The entries of calls. */\ninterface CallEntries {}\nconst n = 2; /** The entries of calls. */\ninterface Registry {}\n",
      },
    ],
  ])
    assert.deepEqual(changedRefusals(base, head), [], name);
  assert.deepEqual(
    changedRefusals({ "a.ts": moved }, { "b.ts": moved }),
    ["b.ts:1"],
    "a copy of a comment in a file the change does not touch",
  );
  // (a repository tool's header states its contract, IMPLEMENTATION-AND-REVIEW.md requires it; after code it is read)
  assert.deepEqual(
    changedRefusals(
      { "tools/t.mjs": `#!/usr/bin/env node\n${lines(6)}\nexport const t = 1;\n${lines(6)}\n` },
      {
        "tools/t.mjs": `#!/usr/bin/env node\n${lines(6).replace("line 3", "line three")}\nexport const t = 1;\n${lines(6).replace("line 3", "line three")}\n`,
      },
    ),
    ["tools/t.mjs:9"],
    "a tool's edited header",
  );
  const usage = "// node tests/x/run.mjs <area>\n";
  assert.deepEqual(
    changedRefusals(
      {
        "tests/x/run.mjs": `${usage}${lines(6)}\nexport const t = 1;\n`,
        "tests/x/b.mjs": `${lines(6)}\nexport const t = 1;\n`,
      },
      {
        "tests/x/run.mjs": `${usage}${lines(6).replace("line 3", "line three")}\nexport const t = 1;\n`,
        "tests/x/b.mjs": `${lines(6).replace("line 3", "line three")}\nexport const t = 1;\n`,
      },
    ),
    ["tests/x/b.mjs:1"],
    "a command script's edited header outside tools/, and a long first comment that runs nothing",
  );
  assert.match(
    inFolder(
      { "tools/t.mjs": `import "node:fs";\n${lines(6)}\nexport const t = 1;\n` },
      (root) => checkAll(root).found[0].message,
    ),
    /move it above the imports/u,
    "a tool's long first comment after its imports is told where a header goes",
  );
  assert.deepEqual(
    changedRefusals({ "a.ts": moved }, {}, (root) => {
      chmodSync(join(root, "a.ts"), 0o755);
      write(root, "b.ts", moved.replace("function b() {}", "const b = 1;"));
    }),
    [],
    "a copy of a comment in a file whose mode alone changed",
  );
  assert.deepEqual(
    changedRefusals(
      { ".gitattributes": "a.ts -diff\n", "a.ts": "\n" },
      { "a.ts": `${block(5)}\n` },
    ),
    ["a.ts:1"],
    "a file Git diffs as binary",
  );
  assert.deepEqual(
    changedRefusals({ "an example.mjs": "\n" }, { "an example.mjs": `${block(5)}\n` }),
    ["an example.mjs:1"],
    "a file name with a space",
  );
  assert.deepEqual(
    changedRefusals(
      { "a.ts": "export const x = 1;\r" },
      { "a.ts": `export const x = 1;\r${lines(5).replaceAll("\n", "\r")}\r` },
    ),
    ["a.ts:2"],
    "lines a lone CR ends",
  );
  assert.deepEqual(
    changedRefusals({ "a.ts": "\n" }, {}, (root) => write(root, "u.ts", moved)),
    ["u.ts:1"],
    "an untracked file",
  );
  assert.deepEqual(
    changedRefusals({ "a.ts": "\n" }, { "b.ts": "\n" }, (root, git) => {
      git("switch", "-q", "main");
      write(root, "m.ts", moved);
      git("add", "-A");
      git("commit", "-q", "-m", "later");
      git("switch", "-q", "work");
    }),
    [],
    "what the base gains after the branch leaves it",
  );
});

test("a comment whose only change is a repository-root citation of a Markdown file the change renames is no change", () => {
  const doc = "# A document\n\nIts text, long enough for Git to see the rename.\n";
  /** A six-line comment citing `cited` above a function whose body holds a six-line comment citing it too. */
  const citing = (cited, { word = "reason", value = 1 } = {}) =>
    [
      `// See ${cited} "Its section".`,
      ...[2, 3, 4, 5, 6].map((at) => `// line ${at} of the ${word}`),
      "export function f() {",
      `  // Also ${cited}.`,
      ...[2, 3, 4, 5, 6].map((at) => `  // inner line ${at}`),
      `  return ${value};`,
      "}",
      "",
    ].join("\n");
  const base = {
    "docs/ui/OLD.md": doc,
    "docs/ui/SECOND.md": `${doc}Second.\n`,
    "docs/other/OLD.md": doc,
    "docs/ui/KEPT.md": doc,
  };
  const renamed = { "docs/ui/OLD.md": null, "docs/flat/sub/NEW.md": doc };
  const both = (file) => [`${file}:1`, `${file}:8`];
  /** The refusals of the change from `before` to `after` in `file`, with `head` and `extra` beside it. */
  const change = (file, before, after, head = renamed, extra = {}) =>
    changedRefusals({ ...base, ...extra, [file]: before }, { ...head, [file]: after });
  for (const [name, file, cited, into] of [
    ["a full path", "a.ts", "docs/ui/OLD.md", "docs/flat/sub/NEW.md"],
    [
      "in marks with a fragment",
      "docs/x/a.ts",
      "`docs/ui/OLD.md#its-section`.",
      "`docs/flat/sub/NEW.md#its-section`.",
    ],
  ])
    assert.deepEqual(change(file, citing(cited), citing(into)), [], name);
  assert.deepEqual(
    change("docs/a.ts", citing("docs/ui/OLD.md"), citing("docs/flat/sub/NEW.md"), {
      ...renamed,
      "docs/docs/flat/sub/NEW.md/x.md": "Another document.\n",
    }),
    [],
    "a folder reading that names only a folder",
  );
  const two = {
    ...renamed,
    "docs/ui/SECOND.md": null,
    "docs/flat/SECOND-NEW.md": `${doc}Second.\n`,
  };
  assert.deepEqual(
    change(
      "a.ts",
      citing("docs/ui/OLD.md and docs/ui/SECOND.md"),
      citing("docs/flat/sub/NEW.md and docs/ui/SECOND.md"),
      two,
    ),
    [],
    "one of two renamed citations updated",
  );
  assert.deepEqual(
    change("a.ts", citing("docs/ui/OLD.md"), citing("docs/flat/sub/NEW.md", { word: "cause" })),
    ["a.ts:1"],
    "a word changed beside the citation, in the first comment only",
  );
  for (const [name, file, before, after, head = renamed, extra = {}] of [
    ["a relative citation", "docs/ui/a.ts", citing("./OLD.md"), citing("../flat/sub/NEW.md")],
    ["a bare citation", "docs/ui/a.ts", citing("OLD.md"), citing("../flat/sub/NEW.md")],
    ["a path no rename gives", "a.ts", citing("docs/ui/KEPT.md"), citing("docs/ui/KEPT2.md")],
    ["a changed fragment", "a.ts", citing("docs/ui/OLD.md#a"), citing("docs/flat/sub/NEW.md#b")],
    [
      "a run the renamed path only ends",
      "a.ts",
      citing("other+docs/ui/OLD.md"),
      citing("other+docs/flat/sub/NEW.md"),
    ],
    [
      "a run the renamed path only begins",
      "a.ts",
      citing("docs/ui/OLD.md.bak"),
      citing("docs/flat/sub/NEW.md.bak"),
    ],
    [
      "an old path the folder also reads",
      "docs/a.ts",
      citing("docs/ui/OLD.md"),
      citing("docs/flat/sub/NEW.md"),
      renamed,
      { "docs/docs/ui/OLD.md": doc },
    ],
    [
      "a new path the folder also reads",
      "docs/a.ts",
      citing("docs/ui/OLD.md"),
      citing("docs/flat/sub/NEW.md"),
      { ...renamed, "docs/docs/flat/sub/NEW.md": doc },
    ],
    [
      "a move Git does not see",
      "a.ts",
      citing("docs/ui/OLD.md"),
      citing("docs/flat/sub/NEW.md"),
      { "docs/ui/OLD.md": null, "docs/flat/sub/NEW.md": "Other text.\n" },
    ],
    [
      "a retarget beside an untouched comment that cites the renamed file",
      "a.ts",
      `${citing("docs/ui/KEPT.md")}// See docs/ui/OLD.md.\n`,
      `${citing("docs/flat/sub/NEW.md")}// See docs/ui/OLD.md.\n`,
    ],
    [
      "a rename at the root, cited bare",
      "a.ts",
      citing("OLD.md"),
      citing("NEW.md"),
      { "OLD.md": null, "NEW.md": doc },
      { "OLD.md": doc },
    ],
    [
      "kept files a trailing comma also names",
      "a.ts",
      citing("docs/ui/OLD.md,"),
      citing("docs/flat/sub/NEW.md,"),
      renamed,
      { "docs/ui/OLD.md,": "Kept.\n", "docs/flat/sub/NEW.md,": "Kept.\n" },
    ],
    [
      "a kept head file the fragment also names",
      "a.ts",
      citing("docs/ui/OLD.md#a"),
      citing("docs/flat/sub/NEW.md#a"),
      renamed,
      { "docs/flat/sub/NEW.md#a": "Kept.\n" },
    ],
    [
      "a kept folder a leading mark also names",
      "a.ts",
      citing("'docs/ui/OLD.md'"),
      citing("'docs/flat/sub/NEW.md'"),
      renamed,
      { "'docs/ui/OLD.md": "Kept.\n" },
    ],
  ])
    assert.deepEqual(change(file, before, after, head, extra), both(file), name);
  assert.deepEqual(
    changedRefusals(
      { ...base, "docs/other/a.ts": citing("./OLD.md"), "docs/ui/b.ts": citing("docs/ui/OLD.md") },
      {
        ...renamed,
        "docs/other/a.ts": citing("./NEW.md"),
        "docs/other/NEW.md": "Other text.\n",
        "docs/ui/b.ts": `${citing("docs/ui/OLD.md")}export const g = 2;\n`,
      },
    ),
    both("docs/other/a.ts"),
    "a path-only edit in one file beside an unrenamed citation of the renamed file in another",
  );
  assert.deepEqual(
    change("a.ts", citing("docs/ui/OLD.md"), citing("docs/flat/sub/NEW.md", { value: 2 })),
    both("a.ts"),
    "a changed line of code beside a retargeted citation keeps its unit read",
  );
  const comment = (cited) =>
    [`// See ${cited}.`, ...[2, 3, 4, 5, 6].map((at) => `// line ${at} of the reason`)].join("\n");
  assert.deepEqual(
    change(
      "a.ts",
      `${comment("docs/ui/OLD.md")}\nexport const a = 1;\n`,
      `${comment("docs/flat/sub/NEW.md")}\n\n${comment("docs/flat/sub/NEW.md")}\nexport const a = 1;\n`,
    ),
    ["a.ts:1", "a.ts:8"],
    "two comments one hunk makes from one base comment",
  );
  const tail = [2, 3, 4, 5, 6].map((at) => `// line ${at} of the reason`).join("\n");
  assert.deepEqual(
    change(
      "a.ts",
      `// See docs/ui/OLD.md\n//\n// moved words\n${tail}\nexport const a = 1;\n`,
      `// See docs/flat/sub/NEW.md moved words\n//\n${tail}\nexport const a = 1;\n`,
    ),
    ["a.ts:1"],
    "words a deletion-only hunk moves into the citation's line",
  );
  const long = "a".repeat(250);
  assert.deepEqual(
    change(
      "a.ts",
      citing(`\`docs/ui/OLD.md#${long}\``),
      citing(`\`docs/flat/sub/NEW.md#${long}\``),
    ),
    [],
    "a fragment too long for a file name",
  );
  assert.deepEqual(
    changedRefusals(
      { ...base, "a.ts": citing("docs/ui/OLD.md,") },
      { ...renamed, "a.ts": citing("docs/flat/sub/NEW.md,") },
      (root) => symlinkSync("missing.md", join(root, "docs/flat/sub/NEW.md,")),
    ),
    both("a.ts"),
    "a reading that reaches a link in the working tree, here a dangling one",
  );
  assert.deepEqual(
    change(
      "docs/a.ts",
      citing("docs/ui/OLD.md"),
      citing("docs/flat/sub/NEW.md"),
      { ...renamed, "docs/docs": null },
      { "docs/docs": { link: "../elsewhere" }, "elsewhere/ui/OLD.md": "Another document.\n" },
    ),
    both("docs/a.ts"),
    "a base folder reading through a linked folder, whose files Git does not list",
  );
  assert.deepEqual(
    change(
      "a.ts",
      citing("docs/ui/OLD.md"),
      citing("docs/flat/sub/NEW.md"),
      { "docs/ui/OLD.md": null, "docs/flat/sub/NEW.md": { link: "guide.md" } },
      {
        "docs/ui/OLD.md": { link: "guide.md" },
        "docs/ui/guide.md": "One guide.\n",
        "docs/flat/sub/guide.md": "Another guide.\n",
      },
    ),
    both("a.ts"),
    "a renamed Markdown link, which now reaches another document",
  );
  assert.deepEqual(
    changedRefusals(
      { ...base, "docs/a.ts": citing("docs/ui/OLD.md") },
      { ...renamed, "docs/a.ts": citing("docs/flat/sub/NEW.md") },
      (root, git) => {
        mkdirSync(join(root, "docs/docs"));
        const commit = git("rev-parse", "HEAD").trim();
        git("update-index", "--add", "--cacheinfo", `160000,${commit},docs/docs`);
      },
    ),
    both("docs/a.ts"),
    "a folder reading that reaches a submodule the change adds",
  );
  // (root reads every folder)
  if (process.getuid?.() !== 0)
    assert.deepEqual(
      repository(
        { ...base, "docs/a.ts": citing("docs/ui/OLD.md") },
        { ...renamed, "docs/a.ts": citing("docs/flat/sub/NEW.md") },
        (root) => {
          mkdirSync(join(root, "docs/docs"), { mode: 0o000 });
          try {
            return checkChanged(root, "main").found.map(
              ({ fileName, line }) => `${fileName}:${line}`,
            );
          } finally {
            chmodSync(join(root, "docs/docs"), 0o755);
          }
        },
      ),
      both("docs/a.ts"),
      "a folder reading the working tree may not look into",
    );
  assert.deepEqual(
    change("a.ts", citing("docs/ui/OLD.md#title-😀"), citing("docs/flat/sub/NEW.md#title-😀"), {
      ...renamed,
      "docs/flat/sub/NEW.md#title-�": "Kept.\n",
    }),
    [],
    "a fragment read by whole characters, beside a kept name of a cut one",
  );
  assert.deepEqual(
    change(
      "a.ts",
      citing("docs/ui/OLD.md#topic/../NEW.md"),
      citing("docs/flat/sub/NEW.md#topic/../NEW.md"),
    ),
    both("a.ts"),
    "a reading with a `..` segment, which a link could take to another file",
  );
  const reasons = [3, 4, 5, 6, 7].map((at) => ` * line ${at} of the reason`).join("\n");
  assert.deepEqual(
    change(
      "a.ts",
      `/* line 2 of the reason\n${reasons}\n * See docs/ui/OLD.md\n\n * for the reasoning. */\n\nexport const a = 1;\n`,
      `/* line 2 of the reason\n${reasons}\n * See docs/flat/sub/NEW.md for the reasoning. */\n\n// A separate comment.\n\nexport const a = 1;\n`,
    ),
    ["a.ts:1"],
    "a later hunk that turns the old comment's tail into another comment",
  );
});

test("the comments of the smallest unit holding a changed line of code are read; a move, a rename or the formatter changes none", () => {
  const old = (indent) => lines(6, `${indent}// `);
  /** The refusals as `path:line`, and the unit that brings a comment into scope, as `in function f`. */
  const scoped = (base, head) =>
    repository(base, head, (root) =>
      checkChanged(root, "main").found.map(({ fileName, line, message }) => {
        const unit = / \(((?:in|above) .+) \(lines? [\d-]+\), which the change touches\)$/u.exec(
          message,
        );
        return `${fileName}:${line}${unit === null ? "" : ` ${unit[1]}`}`;
      }),
    );
  const f = (body, indent = "  ") => `function f() {\n${old(indent)}\n${body}}\n`;
  const vue = (parameters) =>
    `<script setup lang="ts">\n${old("")}\nview.adjust = ${parameters} => {\n${old("  ")}\n  return delta;\n};\n</script>\n`;
  for (const [name, base, head, expected] of [
    [
      "a method",
      `class C {\n  m() {\n${old("    ")}\n    return 1;\n  }\n}\n`,
      `class C {\n  m() {\n${old("    ")}\n    return 2;\n  }\n}\n`,
      ["a.ts:3 in method m"],
    ],
    [
      "a type member, its neighbour's comment not read",
      `interface I {\n${old("  ")}\n  a: number;\n${old("  ")}\n  b: number;\n}\n`,
      `interface I {\n${old("  ")}\n  a: string;\n${old("  ")}\n  b: number;\n}\n`,
      ["a.ts:2 above member a"],
    ],
    [
      "a table entry, its neighbour's comment not read",
      `export const ROWS = [\n${old("  ")}\n  ["a", 1],\n${old("  ")}\n  ["b", 2],\n];\n`,
      `export const ROWS = [\n${old("  ")}\n  ["a", 3],\n${old("  ")}\n  ["b", 2],\n];\n`,
      ['a.ts:2 above table entry "["a", 3]"'],
    ],
    [
      "a test",
      `test("t", () => {\n${old("  ")}\n  check(1);\n});\n`,
      `test("t", () => {\n${old("  ")}\n  check(2);\n});\n`,
      ['a.ts:2 in test "t"'],
    ],
    [
      "a test whose callback is wrapped",
      `test("t", (() => {\n${old("  ")}\n  check(1);\n}));\n`,
      `test("t", (() => {\n${old("  ")}\n  check(2);\n}));\n`,
      ['a.ts:2 in test "t"'],
    ],
    [
      "a test whose callback is a name",
      `${old("")}\ntest("t", { timeout: 100 }, run);\n`,
      `${old("")}\ntest("t", { timeout: 200 }, run);\n`,
      ['a.ts:1 above test "t"'],
    ],
    [
      "a nested unit, the smallest, its first line replaced",
      f("  const x = 1;\n  function g(y = 1) {\n" + `${old("    ")}\n    return x;\n  }\n`),
      f("  const x = 1;\n  function g(y = 2) {\n" + `${old("    ")}\n    return x;\n  }\n`),
      ["a.ts:10 in function g"],
    ],
    [
      "a returned function, with its return",
      f(`  const a = 0;\n${old("  ")}\n  return (x = 1) => x;\n`),
      f(`  const a = 0;\n${old("  ")}\n  return (x = 2) => x;\n`),
      ["a.ts:9 above function"],
    ],
    [
      "a doc comment above the unit",
      `${block(6)}\nexport function f() {\n  return 1;\n}\n`,
      `${block(6)}\nexport function f() {\n  return 2;\n}\n`,
      ["a.ts:1 above function f"],
    ],
    [
      "a block comment whose last line holds code, above no unit",
      `${block(6)} const n = 1;\nexport function f() {\n  return 1;\n}\n`,
      `${block(6)} const n = 1;\nexport function f() {\n  return 2;\n}\n`,
      [],
    ],
    [
      "a space in a string",
      f('  return "a b";\n'),
      f('  return "ab";\n'),
      ["a.ts:2 in function f"],
    ],
    [
      "a removed line",
      f("  check(1);\n  return 1;\n"),
      f("  return 1;\n"),
      ["a.ts:2 in function f"],
    ],
    [
      "an edited comment, which is read and touches no unit",
      f("  check(1);\n  // Short.\n  return 1;\n"),
      f("  check(1);\n  // Short, and true.\n  return 1;\n"),
      [],
    ],
    [
      "a move, re-indented into another file",
      { "a.ts": `export const a = 1;\n${f("  return 1;\n")}` },
      {
        "a.ts": "export const a = 1;\n",
        "b.ts": `if (ok) {\n${f("    return 1;\n", "    ").replace(/^/gmu, "  ")}}\n`,
      },
      [],
    ],
    [
      "a rename",
      `function f(count) {\n${old("  ")}\n  return count + 1;\n}\nexport const g = f(1);\n`,
      `function total(n) {\n${old("  ")}\n  return n + 1;\n}\nexport const g = total(1);\n`,
      [],
    ],
    [
      "the formatter's rewrap, trailing comma and quotes",
      f('  return call("x", first);\n'),
      f("  return call(\n    'x',\n    first,\n  );\n"),
      [],
    ],
    ...[
      ["arrow parentheses", "  return [1].map(x => x + 1);\n", "  return [1].map((x) => x + 1);\n"],
      ["quoted keys", '  return { "key": 1 };\n', "  return { key: 1 };\n"],
      ["constructor parentheses", "  return new Date;\n", "  return new Date();\n"],
    ].map(([form, base, head]) => [`the formatter alone: ${form}`, f(base), f(head), []]),
    [
      "a deletion beside the formatter's changes, in the nested function it is in",
      `function outer() {\n  check(1);\n  function inner() {\n${old("    ")}\n    remove(7);\n   }\n  return new Date;\n}\n`,
      `function outer() {\n  check(1);\n  function inner() {\n${old("    ")}\n  }\n  return new Date();\n}\n`,
      ["a.ts:4 in function inner"],
    ],
    [
      "an assigned function inside a function",
      f(`  const a = 0;\n${old("  ")}\n  channel.port1.onmessage = (x = 1) => x;\n`),
      f(`  const a = 0;\n${old("  ")}\n  channel.port1.onmessage = (x = 2) => x;\n`),
      ["a.ts:9 above function channel.port1.onmessage"],
    ],
    [
      "an assigned function at the top of a .vue script",
      { "a.vue": vue("(item, delta)") },
      { "a.vue": vue("(item, delta = 0)") },
      ["a.vue:2 above function view.adjust", "a.vue:9 in function view.adjust"],
    ],
  ])
    assert.deepEqual(
      scoped(
        typeof base === "string" ? { "a.ts": base } : base,
        typeof head === "string" ? { "a.ts": head } : head,
      ),
      expected,
      name,
    );
  const kept = (body) => `function f() {\n  ${marker}\n${lines(5, "  // ")}\n${body}}\n`;
  repository({ "a.ts": kept("  return 1;\n") }, { "a.ts": kept("  return 2;\n") }, (root) => {
    const { found, kept: markers } = checkChanged(root, "main");
    assert.deepEqual(found, [], "a marked comment of a touched unit is accepted");
    assert.deepEqual(
      markers,
      [
        {
          fileName: "a.ts",
          line: 2,
          reason: "each quirk below was verified on a device",
          why: " (in function f (lines 1-9), which the change touches)",
        },
      ],
      "and its marker listed",
    );
  });
});

test("its command reads a base's changes or every comment, and cannot run without one of them", () => {
  repository({ "a.ts": "\n" }, { "a.ts": `${block(5)}\n` }, (root) => {
    const run = (...args) =>
      spawnSync(process.execPath, [tool, ...args], { cwd: root, encoding: "utf8" });
    const changed = run("--base", "main");
    assert.equal(changed.status, 1, changed.stderr);
    assert.match(changed.stdout, /^a\.ts:1:1: a comment of 5 lines: /u);
    assert.match(
      changed.stdout,
      /\ncheck-comment-limits: 1 comments read, new or changed since main \(merge base [0-9a-f]{9}\), 0 of them only in a unit it touches; 1 refused\ncheck-comment-limits: long-comment exceptions: 0 in the tree, \+0 against the merge base\n$/u,
    );
    const all = run("--all");
    assert.equal(all.status, 1);
    assert.match(
      all.stdout,
      /; 1 refused\ncheck-comment-limits: long-comment exceptions: 0 in the tree\n$/u,
    );
    for (const args of [[], ["--base"], ["--base", "nothing"]])
      assert.equal(run(...args).status, 2, args.join(" "));
  });
});
