import assert from "node:assert/strict";
import { execFile, execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

import { isolateGit } from "./fixture-git.mjs";

isolateGit();
const SCRIPT = fileURLToPath(new URL("same-code.mjs", import.meta.url));
let root;
const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();

/**
 * Writes `files` (`null` deletes one, `{ symlinkTo }` makes it a symlink, `{ text, mode }` sets its mode) and commits
 * them, returning the commit.
 */
function commit(files) {
  for (const [path, content] of Object.entries(files)) {
    const file = join(root, path);
    const target = content?.symlinkTo;
    if (content === null || target) git("rm", "-q", "--ignore-unmatch", path);
    mkdirSync(dirname(file), { recursive: true });
    if (target) symlinkSync(target, file);
    else if (content?.mode) writeFileSync(file, content.text);
    else if (content !== null) writeFileSync(file, content);
    if (content?.mode) chmodSync(file, content.mode);
  }
  git("add", "-A");
  git("commit", "-q", "-m", "step");
  return git("rev-parse", "HEAD");
}

function sameCode(refs, { cwd = root, env = process.env } = {}) {
  const run = spawnSync(process.execPath, [SCRIPT, ...refs], { cwd, env, encoding: "utf8" });
  return { status: run.status, lines: run.stdout.trimEnd().split("\n") };
}

let start, commented;
before(() => {
  root = mkdtempSync(join(tmpdir(), "same-code-"));
  git("init", "-q", "-b", "main");
  start = commit({
    "a.ts": "export const x: number = 1;\n",
    "b.ts": "export const y = 2;\n",
    "broken.ts": "export const w = 1;\n",
    "choice.d.ts": "export declare const enum C { V = 1 }\n",
    "latin.ts": 'export const s = "a";\n',
    "link.ts": { symlinkTo: "a.ts" },
    "mode.ts": { text: "#!/usr/bin/env node\nexport {};\n", mode: 0o755 },
    "pure.ts":
      "export const v = /* @__PURE__ */ f();\nexport const w = f();\nfunction f() {\n  return 1;\n}\n",
    "refs.ts": '/// <reference types="node" />\nexport {};\n',
    "req.ts": 'import a = require("./a.js");\nexport const v = a;\n',
    "spaced.ts": '/// <reference path="./a  b.d.ts" />\nexport {};\n',
    "sub/keep.md": "# Keep\n",
    "types.ts": "export type T = number;\n",
    "view.vue": "<template></template>\n",
  });
  git("checkout", "-q", "-b", "change");
  commented = commit({ "a.ts": "// Why x is one.\nexport const x: number = 1; /* trailing */\n" });
  git("checkout", "-q", "main");
  commit({
    "b.ts": "export const y = 3;\n",
    "mode.ts": { text: "#!/usr/bin/env node\nexport {};\n", mode: 0o644 },
    "pure.ts":
      "export const v = f();\nexport const w = /* @__PURE__ */ f();\nfunction f() {\n  return 1;\n}\n",
    "refs.ts": '/// <reference types="node" preserve="true" />\nexport {};\n',
    "req.ts": 'import a = require("./b.js");\nexport const v = a;\n',
    "spaced.ts": '/// <reference path="./a b.d.ts" />\nexport {};\n',
  });
});
after(() => rmSync(root, { recursive: true, force: true }));

test("a comment-only change runs the same, counted from the merge base over the whole tree", () => {
  // (a ref with its commit, which can move between two runs, and a base beside the merge base it gave)
  const at = (name) => `${name} (${git("rev-parse", name).slice(0, 10)})`;
  const expected = {
    status: 0,
    lines: [
      "same a.ts",
      `1 changed files from ${start.slice(0, 10)}, the merge base with ${at("main")}, to ${at("change")}, 0 differ, 0 not compared`,
    ],
  };
  assert.deepEqual(sameCode(["main", "change"]), expected);
  const relative = {
    GIT_CONFIG_COUNT: "3",
    GIT_CONFIG_KEY_2: "diff.relative",
    GIT_CONFIG_VALUE_2: "true",
  };
  const fromSub = { cwd: join(root, "sub"), env: { ...process.env, ...relative } };
  assert.deepEqual(sameCode(["main", "change"], fromSub), expected);
});

test("a code change differs, and so do a mode and a comment TypeScript or a bundler reads", () => {
  assert.deepEqual(sameCode([start, "main"]), {
    status: 1,
    lines: [
      "DIFFERS b.ts",
      "DIFFERS (mode 100755 to 100644) mode.ts",
      "DIFFERS (a read comment or its lines) pure.ts",
      "DIFFERS (a read comment or its lines) refs.ts",
      "DIFFERS req.ts",
      "DIFFERS (a read comment or its lines) spaced.ts",
      `6 changed files from ${start.slice(0, 10)} to main (${git("rev-parse", "main").slice(0, 10)}), 6 differ, 0 not compared`,
    ],
  });
});

test("--help prints the usage with the exit codes and exits 0", () => {
  const { status, lines } = sameCode(["--help"]);
  assert.equal(status, 0);
  assert.match(lines.join("\n"), /^usage: .* 3: it could not run$/u);
  // (after another word it is a path like any other)
  const asPath = sameCode(["--trees", start, start, "--help"]);
  assert.deepEqual([asPath.status, asPath.lines[0]], [2, "not compared (in neither tree) --help"]);
});

test("a file it cannot judge is named and not compared, and an added and a deleted file that runs differ", () => {
  git("checkout", "-q", "change");
  const unjudged = commit({
    "broken.ts": "export const w = 1;\n}\n",
    "choice.d.ts": "export declare const enum C { V = 2 }\n",
    "latin.ts": Buffer.from('export const s = "\xe9";\n', "latin1"),
    "link.ts": { symlinkTo: "b.ts" },
    "notes.md": "# Notes\n",
    "types.ts": "export type T = string;\n",
    "view.vue": "<template><p></p></template>\n",
  });
  assert.deepEqual(sameCode([commented, unjudged]), {
    status: 2,
    lines: [
      "not compared (does not parse) broken.ts",
      "not compared (types only) choice.d.ts",
      "not compared (not UTF-8) latin.ts",
      "not compared (not a regular file) link.ts",
      "not compared (added) notes.md",
      "not compared (types only) types.ts",
      "not compared (not .ts or .js) view.vue",
      `7 changed files from ${commented.slice(0, 10)} to ${unjudged}, 0 differ, 7 not compared`,
    ],
  });
  const moved = commit({ "b.ts": null, "c.mjs": "export const z = 3;\n" });
  assert.deepEqual(sameCode([unjudged, moved]), {
    status: 1,
    lines: [
      "deleted b.ts",
      "added c.mjs",
      `2 changed files from ${unjudged.slice(0, 10)} to ${moved}, 2 differ, 0 not compared`,
    ],
  });
});

test("two deltas are the same change where B's head is A's change applied to B's base, by the same rules, or where that does not apply, by their lines (#6341)", () => {
  const lines = (...values) =>
    values.map((value, at) => `export const v${at} = ${value};\n`).join("");
  git("checkout", "-q", "-b", "parent", start);
  const binary = (byte) => Buffer.from([0, byte]);
  const parent = commit({
    "adjacent.ts": lines(1, 2, 3, 4),
    "lines.ts": lines(1, 2, 3, 4),
    "newline.txt": "old\n",
    "references.ts": '/// <reference path="./a b.d.ts" />\nexport {};\n',
    "split.ts": "export const a = 1;\nexport const b = 2;\n",
    "x.bin": binary(1),
  });
  const child = commit({
    "adjacent.ts": lines(1, 9, 3, 9),
    "c.ts": "export const c = 1;\n",
    "doc.md": "# Doc\n",
    "lines.ts": lines(1, 2, 3, 5),
    "newline.txt": "new",
    "references.ts": '/// <reference path="./a  b.d.ts" />\nexport {};\n',
    "split.ts": "export const a = 3;\nexport const b = 4;\n",
    "x.bin": binary(2),
  });
  // (the parent lands with another change to the files the child changes, their modes too, and with one of the child's
  // files already, and with a line between two the child changes, which splits its one hunk in two; the child is
  // rebased onto it)
  git("checkout", "-q", "-b", "landed", start);
  const landed = commit({
    "adjacent.ts": { text: lines(1, 2, 3, 4), mode: 0o755 },
    "doc.md": "# Doc\n",
    "lines.ts": { text: lines(0, 2, 3, 4), mode: 0o755 },
    "newline.txt": "old\n",
    "references.ts": '/// <reference path="./a b.d.ts" />\nexport {};\n',
    "split.ts": "export const a = 1;\nexport const c = 5;\nexport const b = 2;\n",
    "x.bin": { text: binary(1), mode: 0o755 },
  });
  const rebased = commit({
    "adjacent.ts": { text: lines(1, 9, 3, 9), mode: 0o755 },
    "c.ts": "export const c = 1;\n",
    "lines.ts": { text: lines(0, 2, 3, 5), mode: 0o755 },
    "newline.txt": "new",
    "references.ts": '/// <reference path="./a  b.d.ts" />\nexport {};\n',
    "split.ts": "export const a = 3;\nexport const c = 5;\nexport const b = 4;\n",
    "x.bin": { text: binary(2), mode: 0o755 },
  });
  const paired = {
    status: 0,
    lines: [
      "same adjacent.ts",
      "same c.ts",
      "same doc.md",
      "same lines.ts",
      "same newline.txt",
      "same references.ts",
      "same delta split.ts",
      "same x.bin",
      `8 changed files in A from ${parent.slice(0, 10)} to ${child} or B from ${landed.slice(0, 10)} to ${rebased}, 0 differ, 0 not compared`,
    ],
  };
  assert.deepEqual(sameCode(["--pair", parent, child, "--pair", landed, rebased]), paired);
  assert.deepEqual(sameCode(["--pair", parent, child, landed, rebased]), paired);
  // (B's base changes the line A's change changes, the line between the two it changes in another file, so that Git's
  // merge refuses both, and a third file, which B's head changes back; B's head adds a file A's change does not; an
  // inter-hunk context set in Git's configuration does not join a delta's two hunks; a missing final newline that
  // moves from the removed line to the added one is named with the line it follows)
  git("checkout", "-q", "-b", "clashing", parent);
  git("config", "diff.interHunkContext", "3");
  const clashing = commit({
    "adjacent.ts": lines(1, 2, 8, 4),
    "b.ts": "export const y = 9;\n",
    "lines.ts": lines(1, 2, 3, 7),
    "newline.txt": "different\nold",
    "references.ts": { text: '/// <reference path="./a b.d.ts" />\nexport {};\n', mode: 0o755 },
  });
  const other = commit({
    "adjacent.ts": lines(1, 9, 8, 9),
    "b.ts": "export const y = 2;\n",
    "c.ts": "// Why c is one.\nexport const c = 1;\n",
    "d.ts": "export const d = 1;\n",
    "lines.ts": lines(1, 2, 3, 5),
    "newline.txt": "different\nnew\n",
    "notes.md": "# Notes\n",
    "split.ts": "export const a = 3;\nexport const b = 4;\n",
    "x.bin": binary(2),
  });
  assert.deepEqual(sameCode(["--pair", parent, child, "--pair", clashing, other]), {
    status: 1,
    lines: [
      "same delta adjacent.ts",
      "DIFFERS b.ts",
      "same c.ts",
      "added d.ts",
      "not compared (deleted) doc.md",
      "DIFFERS (delta) lines.ts",
      "  A only: -export const v3 = 4;",
      "  B only: -export const v3 = 7;",
      "DIFFERS (delta) newline.txt",
      "  A only: -old",
      "  A only: +new",
      "  A only: \\ No newline at end of file",
      "  B only: -old",
      "  B only: \\ No newline at end of file",
      "  B only: +new",
      "not compared (added) notes.md",
      "DIFFERS (a read comment or its lines) references.ts",
      "same split.ts",
      "same x.bin",
      `11 changed files in A from ${parent.slice(0, 10)} to ${child} or B from ${clashing.slice(0, 10)} to ${other}, 5 differ, 2 not compared`,
    ],
  });
});

test("--trees compares the two trees themselves, where the merge base hides a change after a rebase (#4841)", () => {
  // (the change adds a late increment and is replayed; main removes the early one; the change is squashed onto main
  // without a conflict, so the landed code counts once where the replayed code counted twice)
  const counter = (early, late) =>
    [
      "export function f() {",
      "  let count = 0;",
      ...(early ? ["  count++;"] : []),
      ...Array.from({ length: 8 }, (_, step) => `  // step ${step}`),
      ...(late ? ["  count++;"] : []),
      "  return count;",
      "}",
      "",
    ].join("\n");
  git("checkout", "-q", "-b", "counted-main", start);
  const base = commit({ "count.ts": counter(true, false) });
  git("checkout", "-q", "-b", "counted", base);
  const replayed = commit({ "count.ts": counter(true, true) });
  git("checkout", "-q", "counted-main");
  commit({ "count.ts": counter(false, false) });
  git("merge", "-q", "--squash", "counted");
  git("commit", "-q", "-m", "landed");
  const landed = git("rev-parse", "HEAD");
  assert.equal(git("show", `${landed}:count.ts`), counter(false, true).trimEnd());
  assert.deepEqual(sameCode([replayed, landed]), {
    status: 0,
    lines: [
      "same count.ts",
      `1 changed files from ${base.slice(0, 10)}, the merge base with ${replayed}, to ${landed}, 0 differ, 0 not compared`,
    ],
  });
  assert.deepEqual(sameCode(["--trees", replayed, landed]), {
    status: 1,
    lines: [
      "DIFFERS count.ts",
      `1 changed files from the tree of ${replayed} to that of ${landed}, 1 differ, 0 not compared`,
    ],
  });
});

test("--trees with paths judges only those files, where the merge base counts main's other changes (#4841)", () => {
  // (the replayed batch changes a.ts; main then changes b.ts, and the change lands with a.ts's comment cut)
  git("checkout", "-q", "-b", "batch", start);
  const replayed = commit({ "a.ts": "// Why x is two.\nexport const x: number = 2;\n" });
  git("checkout", "-q", "-b", "batch-main", start);
  commit({ "b.ts": "export const y = 4;\n" });
  const landed = commit({ "a.ts": "export const x: number = 2;\n" });
  assert.deepEqual(sameCode([replayed, landed]), {
    status: 1,
    lines: [
      "DIFFERS a.ts",
      "DIFFERS b.ts",
      `2 changed files from ${start.slice(0, 10)}, the merge base with ${replayed}, to ${landed}, 2 differ, 0 not compared`,
    ],
  });
  assert.deepEqual(sameCode(["--trees", replayed, landed, "a.ts"]), {
    status: 0,
    lines: [
      "same a.ts",
      `1 changed files from the tree of ${replayed} to that of ${landed}, 0 differ, 0 not compared`,
    ],
  });
  assert.deepEqual(sameCode(["--trees", replayed, landed]), {
    status: 1,
    lines: [
      "same a.ts",
      "DIFFERS b.ts",
      `2 changed files from the tree of ${replayed} to that of ${landed}, 1 differ, 0 not compared`,
    ],
  });
});

test("--trees counts a file in one tree only as differing whatever its kind, and names a path in neither", () => {
  git("checkout", "-q", "-b", "sides", start);
  const added = commit({
    "b.ts": "export const y = 5;\n",
    "notes.md": "# Notes\n",
    "sub/keep.md": null,
  });
  const paths = ["*.ts", "notes.md", "sub/keep.md"];
  assert.deepEqual(sameCode(["--trees", start, added, ...paths]), {
    status: 1,
    lines: [
      "not compared (in neither tree) *.ts",
      "added notes.md",
      "deleted sub/keep.md",
      `3 changed files from the tree of ${start} to that of ${added}, 2 differ, 1 not compared`,
    ],
  });
  assert.deepEqual(sameCode(["--trees", start, added, "nowhere.ts"]).status, 2);
  assert.equal(sameCode(["--trees", start]).status, 3);
  // (a revision set or an option is no commit, so nothing is compared)
  for (const operand of [`${added}^!`, `^${added}`, "-R"])
    assert.equal(sameCode(["--trees", start, operand]).status, 3, operand);
});

test("--trees refuses an operand that names a tree, where a folder's name holds a peel suffix (comment 53119)", () => {
  const dir = mkdtempSync(join(tmpdir(), "same-code-peel-"));
  const run = (...args) => execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();
  try {
    run("init", "-q");
    writeFileSync(join(dir, "count.ts"), "export const count = 1;\n");
    run("add", "count.ts");
    run("commit", "-qm", "baseline");
    mkdirSync(join(dir, "bundle"));
    mkdirSync(join(dir, "bundle^{commit}"));
    writeFileSync(join(dir, "bundle/count.ts"), "export const count = 2;\n");
    writeFileSync(join(dir, "bundle^{commit}/count.ts"), "export const count = 1;\n");
    run("add", "bundle", "bundle^{commit}");
    run("commit", "-qm", "snapshots");
    for (const operands of [
      ["HEAD^", "HEAD:bundle"],
      ["HEAD:bundle", "HEAD^"],
    ])
      for (const paths of [[], ["count.ts"]])
        assert.deepEqual(
          sameCode(["--trees", ...operands, ...paths], { cwd: dir }),
          { status: 3, lines: [""] },
          [...operands, ...paths].join(" "),
        );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

const DIRECTED = "DIFFERS (a file with a TypeScript directive)";
const linked = (reference) =>
  `const a = 1;\n/** mail@link.example refers to ${reference}. */\nexport const b = "x";\n`;
const expecting = (between) =>
  `/* @ts-expect-error: verifies the rejected type. */ export const value =\n${between}  "bad" satisfies number;\n`;
const reached = (directive, broken) =>
  `${directive} export const value =\n  (${broken ? "\n " : ""} "bad" satisfies number);\n`;
/**
 * The comment rule's cases, which the central queue's `tests/strip-comments.py` takes over when its copy of this rule,
 * `sx-fill carry`'s, is regenerated from this tool: `[file, before, after, verdict]`.
 */
const RULE_CASES = [
  [
    "plain.ts",
    "export const a = 1;\n",
    "// Why a is one.\nexport const a = 1; /* one */\n",
    "same",
  ],
  ["spacing.ts", "export const b = f(1, 2);\n", "export   const b = f( 1,2 );\n\n", "same"],
  [
    "nocheck.ts",
    "export const c = 1;\n",
    "// @ts-nocheck\nexport const c = 1;\n",
    "DIFFERS (a file with a TypeScript directive)",
  ],
  [
    "semicolon.ts",
    "export function d() {\n  return 1;\n}\n",
    "export function d() {\n  return 1\n}\n",
    "DIFFERS",
  ],
  [
    "newline.mjs",
    "export function e(x) {\n  return x;\n}\n",
    "export function e(x) {\n  return\n  x;\n}\n",
    "DIFFERS",
  ],
  ["plain.mjs", "export const f = 1;\n", "export const f = 1;\n// Landing replay probe.\n", "same"],
  ["code.mjs", "export const g = 1;\n", "export const g = 2;\n", "DIFFERS"],
  ["doc.ts", "export const h = 1;\n", "/** What h holds. */\nexport const h = 1;\n", "same"],
  [
    "tagged.js",
    "export const i = 1;\n",
    "/** @type {number} */\nexport const i = 1;\n",
    "DIFFERS (a read comment or its lines)",
  ],
  ["parens.ts", "export const j = 1 + 2;\n", "export const j = (1 + 2);\n", "DIFFERS"],
  // (TypeScript's printer keeps a shebang)
  [
    "shebang.mjs",
    "#!/usr/bin/env node\nexport {};\n",
    "#!/usr/bin/env -S node\nexport {};\n",
    "DIFFERS",
  ],
  // (a file with a TypeScript directive is compared byte for byte: spacing alone differs there)
  [
    "expect.ts",
    '// @ts-expect-error\nexport const k: number = "k";\n',
    '// @ts-expect-error\nexport const k: number  = "k";\n',
    "DIFFERS (a file with a TypeScript directive)",
  ],
  [
    "check.js",
    "// @ts-check\nexport const c = 1;\n",
    "// @ts-check\n\nexport const c = 1;\n",
    "DIFFERS (a file with a TypeScript directive)",
  ],
  [
    "upper.ts",
    "// @TS-IGNORE\nexport const u = 1;\n",
    "// @TS-IGNORE\nexport const  u = 1;\n",
    "DIFFERS (a file with a TypeScript directive)",
  ],
  [
    "lint.mjs",
    // (a lint directive is the landing CI's to check: the replay neither builds nor runs on it)
    "// oxlint-disable-next-line no-control-regex\nexport const r = 1;\n",
    "export const r = 1;\n",
    "same",
  ],
  // (Node refuses a byte order mark before a shebang)
  [
    "bom.mjs",
    "#!/usr/bin/env node\nexport {};\n",
    "\u{feff}#!/usr/bin/env node\nexport {};\n",
    "not compared (does not parse)",
  ],
  ["crlf.mjs", "export const t = `a\nb`;\n", "export const t = `a\r\nb`;\n", "DIFFERS"],
  // (#5898: an issue, a ruling, a hyphenated word and a backticked name are no mark, and the comment's own lines count
  // for nothing)
  [
    "prose.ts",
    "/**\n * #5869: it refuses as before, as its answer is not V30's, which a run-time check does not stand\n * for (ruling 78169); `kindsFit` already holds its lift.\n */\nexport const l = 1;\n",
    "/**\n * #5869: it refuses, as its answer is not V30's (ruling 78169); `kindsFit` holds its lift.\n */\nexport const l = 1;\n",
    "same",
  ],
  // (a read comment's own line)
  [
    "own.ts",
    "export const a = 1; export const b = 2; // @see a\n",
    "export const a = 1;\nexport const b = 2; // @see a\n",
    "DIFFERS (a read comment or its lines)",
  ],
  // (spacing before a read comment, and a plain comment past the line it reaches)
  [
    "before.ts",
    "export const a = 1;\n// @see a\nexport const b = 2;\n",
    "export const a = 1;\n\n// @see a\nexport const b = 2;\n",
    "same",
  ],
  [
    "distant.ts",
    "// @see q\nexport const r = 1;\n// The ASCII codes of it.\nexport const q = 2;\n",
    "// @see q\nexport const r = 1;\n// The ASCII character codes of it.\nexport const q = 2;\n",
    "same",
  ],
  // (a directive acts on the next line that holds code: a plain comment inserted before that line or split off it, a
  // line break after its first token, a later line joined onto it, a no-break space before a comment between them, each
  // moves a diagnostic into or out of its reach, `BUILT` below; its file is compared byte for byte)
  ["gap.ts", expecting(""), expecting("  /* A run-time check follows. */\n"), DIRECTED],
  ["split.ts", expecting("  /* A note. */"), expecting("  /* A note. */\n"), DIRECTED],
  [
    "break.ts",
    reached("/* @ts-expect-error */", false),
    reached("/* @ts-expect-error */", true),
    DIRECTED,
  ],
  [
    "join.ts",
    '/* @ts-expect-error */ export const value = [\n  1,\n  "bad" satisfies number];\n',
    '/* @ts-expect-error */ export const value = [\n  1, "bad" satisfies number];\n',
    DIRECTED,
  ],
  [
    "ignore.ts",
    reached("/* A note.\n * @ts-ignore */", false),
    reached("/* A note.\n * @ts-ignore */", true),
    DIRECTED,
  ],
  [
    "nbsp.ts",
    '// @ts-expect-error\n// Note.\nexport const value = "bad" satisfies number;\n',
    '// @ts-expect-error\n\u00a0// Note.\nexport const value = "bad" satisfies number;\n',
    DIRECTED,
  ],
  // (TypeScript takes a directive's name with more letters after it)
  [
    "suffix.ts",
    '// @ts-expect-errorX\n// Note.\nexport const value = "bad" satisfies number;\n',
    '// @ts-expect-errorX\n\u00a0// Note.\nexport const value = "bad" satisfies number;\n',
    DIRECTED,
  ],
  // (a JSDoc link, one with its name escaped, which TypeScript 6.0.3 reads as a use of `a` once `@link` stands raw, a
  // bundler's annotation and a `///` directive, each made prose)
  ["jsdoc.ts", linked("{@link a}"), linked("this"), "DIFFERS (a read comment or its lines)"],
  [
    "escaped.ts",
    linked("{@\\u006cink a}"),
    linked("this"),
    "DIFFERS (a read comment or its lines)",
  ],
  [
    "annotation.ts",
    "export const b = /* #__PURE__ */ String(1);\n",
    "export const b = /* Pure. */ String(1);\n",
    "DIFFERS (a read comment or its lines)",
  ],
  [
    "reference.ts",
    '/// <reference types="node" />\nexport const b = 1;\n',
    "// A reference to node.\nexport const b = 1;\n",
    "DIFFERS (a read comment or its lines)",
  ],
  // (a blank line after the line a read comment reaches, and a lint directive on a block comment's later line)
  [
    "blank.ts",
    "/** @see next */\nexport const value = 1;\nexport const next = 1;\n",
    "/** @see next */\nexport const value = 1;\n\nexport const next = 1;\n",
    "same",
  ],
  [
    "lint-block.ts",
    "/* A note.\n * oxlint-disable-next-line no-debugger\n */\nexport const c = 1;\n",
    "/* A note. */\nexport const c = 1;\n",
    "same",
  ],
];

test("a code file is the same only where its tokens, its syntax and the comments a tool reads are, on the queue's cases too", () => {
  git("checkout", "-q", "-b", "rule", start);
  const before = commit(Object.fromEntries(RULE_CASES.map(([file, text]) => [file, text])));
  const after = commit(Object.fromEntries(RULE_CASES.map(([file, , text]) => [file, text])));
  const lines = [...RULE_CASES]
    .sort(([x], [y]) => Buffer.compare(Buffer.from(x), Buffer.from(y)))
    .map(([file, , , verdict]) => `${verdict} ${file}`);
  const differ = RULE_CASES.filter(([, , , verdict]) => verdict.startsWith("DIFFERS")).length;
  const counts = `${differ} differ, 1 not compared`;
  assert.deepEqual(sameCode([before, after]), {
    status: 1,
    lines: [
      ...lines,
      `${lines.length} changed files from ${before.slice(0, 10)} to ${after}, ${counts}`,
    ],
  });
});

/** What the build's tsc says of a rule case before and after: the reason why its two texts differ. */
const BUILT = {
  "gap.ts": ["clean", "TS1360 TS2578"],
  "split.ts": ["clean", "TS1360 TS2578"],
  "break.ts": ["clean", "TS1360 TS2578"],
  "join.ts": ["TS1360 TS2578", "clean"],
  "ignore.ts": ["clean", "TS1360"],
  "nbsp.ts": ["clean", "TS1360 TS2578"],
  "suffix.ts": ["clean", "TS1360 TS2578"],
  "jsdoc.ts": ["clean", "TS6133"],
};

test("the build's tsc reads the directives and the link of the rule's cases, so their moves change its answer", () => {
  const dir = mkdtempSync(join(tmpdir(), "same-code-tsc-"));
  try {
    // (the native tsc, with the build's `noUnusedLocals`: a link is a use, and a moved diagnostic leaves its directive
    // unused; one run reads every text, each a module of its own)
    const tsc = join(dirname(SCRIPT), "..", "node_modules", ".bin", "tsc");
    const names = Object.keys(BUILT).flatMap((file) => [`before-${file}`, `after-${file}`]);
    for (const [file, before, after] of RULE_CASES)
      if (Object.hasOwn(BUILT, file)) {
        writeFileSync(join(dir, `before-${file}`), before);
        writeFileSync(join(dir, `after-${file}`), after);
      }
    const options = ["--noEmit", "--strict", "--noUnusedLocals", "--target", "es2022"];
    const { stdout, stderr } = spawnSync(tsc, [...options, "--pretty", "false", ...names], {
      cwd: dir,
      encoding: "utf8",
    });
    const found = [...stdout.matchAll(/^(?:(.+)\(\d+,\d+\): )?error (TS\d+)\b/gmu)];
    // (an error of no text here, such as an option tsc refuses, would say nothing of the cases)
    assert.ok(stderr === "" && found.every(([, name]) => names.includes(name)), stdout + stderr);
    const errors = (name) => {
      const codes = found.filter((error) => error[1] === name).map(([, , code]) => code);
      return [...new Set(codes)].sort().join(" ") || "clean";
    };
    const answers = Object.keys(BUILT).map((file) => [
      file,
      [errors(`before-${file}`), errors(`after-${file}`)],
    ]);
    assert.deepEqual(Object.fromEntries(answers), BUILT, stdout + stderr);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** More comments the replay's build or run reads, each made prose by a commit. */
const MARKS = [
  "/** Kept as {@link a}. */",
  "/* #__NO_SIDE_EFFECTS__ */",
  "//# sourceMappingURL=a.js.map",
  "//# sourceURL=a.js",
  "/*! A licence. */",
  "//! A licence.",
];

test("a comment the replay's build or run reads is read", () => {
  git("checkout", "-q", "-b", "marks", start);
  const file = (index) => `mark-${index}.ts`;
  const code = "export const v = 1;\n";
  const before = commit(Object.fromEntries(MARKS.map((mark, i) => [file(i), `${mark}\n${code}`])));
  const after = commit(Object.fromEntries(MARKS.map((_, i) => [file(i), `// Prose.\n${code}`])));
  assert.deepEqual(sameCode([before, after]), {
    status: 1,
    lines: [
      ...MARKS.map((_, i) => `DIFFERS (a read comment or its lines) ${file(i)}`),
      `${MARKS.length} changed files from ${before.slice(0, 10)} to ${after}, ${MARKS.length} differ, 0 not compared`,
    ],
  });
});

test("--baseline gives each kind of pair in the design round's matrix its verdict, exit 0 only where the replay stands (#4841, comment 53306)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "same-code-baseline-"));
  const run = (...args) => execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();
  const tree = (files) => {
    for (const [path, content] of Object.entries(files)) {
      const file = join(dir, path);
      if (content === null) rmSync(file);
      else {
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, content);
      }
    }
    run("add", "-A");
    run("commit", "-q", "--allow-empty", "-m", "step");
    return run("rev-parse", "HEAD");
  };
  const on = (from, files) => {
    run("checkout", "-q", "--detach", from);
    return tree(files);
  };
  const LIST = "tests/families/baseline-inputs.txt";
  const HEADER = "# generated by tests/families/baseline-inputs.mjs\n";
  const listed = [
    "src/fixture.ts",
    "src/other.ts",
    "tests/families/gen.mjs",
    "tests/fixtures/cells.jsonl",
  ];
  const MODES = "tests/helpers/type-core-oracles-modes.ts";
  const list = (paths) => `${HEADER}${paths.join("\n")}\n`;
  const fixture = (body = "  return String(entry);\n", cells = "readonly string[]") =>
    `export interface Row {\n  readonly cells: ${cells};\n}\nexport function label(entry: unknown): string {\n${body}}\n`;
  const ORACLE = "tests/helpers/type-core-oracles.ts";
  const oracle =
    'export { modes } from "./type-core-oracles-modes.js";\nexport const oracle = (x: number): number => x;\n';
  const COMMENT = "\n// Landing replay probe.\n";
  try {
    run("init", "-q", "-b", "main");
    const main = tree({
      [LIST]: list([...listed, MODES]),
      "src/fixture.ts": fixture(),
      "src/other.ts": "export const other = 1;\n",
      "tests/families/gen.mjs": 'export const cases = [["source", "say 1"]];\n',
      "tests/fixtures/cells.jsonl": '{"name":"a"}\n',
      [ORACLE]: oracle,
      [MODES]: 'export const modes = ["forward"];\n',
      "pnpm-lock.yaml": "lockfileVersion: '9.0'\n",
      "pnpm-workspace.yaml": "verifyDepsBeforeRun: error\n",
    });
    const fork = on(main, { "src/fixture.ts": fixture("  return String(entry).trim();\n") });
    const counter = (increments) =>
      fixture(`  let count = 0;\n${"  count++;\n".repeat(increments)}  return String(count);\n`);
    const tail = (lines) => {
      const differ = lines.filter((line) => !/^(?:same|not compared) /u.test(line)).length;
      const unjudged = lines.filter((line) => line.startsWith("not compared ")).length;
      return `${differ} differ, ${unjudged} not compared`;
    };
    // [member, replayed, landed, status, lines (of the landed and the replayed head's names)]: each member's verdict is the design
    // round's (expected.tsv: `stands` is exit 0, `replay` any other)
    const same = (files, path) => [main, on(main, files), 0, () => [`same ${path}`]];
    const differs = (files, line) => [main, on(main, files), 1, () => [line]];
    const cases = {
      equal: [main, on(main, {}), 0, () => []],
      "round1-merge-base-refusal": [
        on(fork, { "src/fixture.ts": fixture() }),
        on(fork, { "src/fixture.ts": fixture() + COMMENT }),
        0,
        () => ["same src/fixture.ts"],
      ],
      "round2-rebase-squash": [
        on(main, { "src/fixture.ts": counter(2) }),
        on(main, { "src/fixture.ts": counter(1) }),
        1,
        () => ["DIFFERS src/fixture.ts"],
      ],
      "round3-deleted-input": [
        main,
        on(main, {
          "tests/families/gen.mjs": null,
          [LIST]: list([...listed.filter((path) => !path.endsWith("gen.mjs")), MODES]),
          "src/fixture.ts": fixture() + COMMENT,
        }),
        1,
        () => ["same src/fixture.ts", `DIFFERS (listed at ${main} only) tests/families/gen.mjs`],
      ],
      "data-jsonl": [
        main,
        on(main, { "tests/fixtures/cells.jsonl": '{"name":"a-probe"}\n' }),
        2,
        () => ["not compared (not .ts or .js) tests/fixtures/cells.jsonl"],
      ],
      "added-input": [
        main,
        on(main, {
          "tests/families/probe.mjs": "export const cases = [];\n",
          [LIST]: list([...listed.slice(0, 3), "tests/families/probe.mjs", listed[3], MODES]),
        }),
        1,
        (landed) => [`DIFFERS (listed at ${landed} only) tests/families/probe.mjs`],
      ],
      "renamed-input": [
        main,
        on(main, {
          "tests/families/gen.mjs": null,
          "tests/families/gen-renamed.mjs": 'export const cases = [["source", "say 1"]];\n',
          [LIST]: list([...listed.slice(0, 2), "tests/families/gen-renamed.mjs", listed[3], MODES]),
        }),
        1,
        (landed) => [
          `DIFFERS (listed at ${landed} only) tests/families/gen-renamed.mjs`,
          `DIFFERS (listed at ${main} only) tests/families/gen.mjs`,
        ],
      ],
      "manifest-order": differs(
        { [LIST]: list([listed[1], listed[0], ...listed.slice(2), MODES]) },
        `DIFFERS (another order) ${LIST}`,
      ),
      "manifest-header": [
        main,
        on(main, {
          [LIST]: list([...listed, MODES]).replace(HEADER, "# Rerendered header probe\n"),
        }),
        0,
        () => [],
      ],
      "no-manifest": differs({ [LIST]: null }, `deleted ${LIST}`),
      "oracle-code": differs(
        { [ORACLE]: oracle.replace("=> x;", "=> x + 1;") },
        `DIFFERS ${ORACLE}`,
      ),
      "oracle-comment": same({ [ORACLE]: oracle + COMMENT }, ORACLE),
      "oracle-added-import": [
        main,
        on(main, {
          "tests/helpers/probe.ts": "export const probe = 1;\n",
          [ORACLE]: `${oracle}export { probe } from "./probe.js";\n`,
        }),
        1,
        (landed) => [
          `DIFFERS (the oracle library's probe.js only at ${landed}) tests/helpers/probe.ts`,
          `DIFFERS ${ORACLE}`,
        ],
      ],
      "oracle-and-listed-comment": same(
        { [MODES]: `export const modes = ["forward"];\n${COMMENT}` },
        MODES,
      ),
      // (three listed files judged: a read comment, a generator's code and a directive)
      "listed-differ": [
        main,
        on(main, {
          "src/other.ts": "/** @see other */\nexport const other = 1;\n",
          "tests/families/gen.mjs": 'export const cases = [["source", "say 2"]];\n',
          [MODES]: '// @ts-nocheck\nexport const modes = ["forward"];\n',
        }),
        1,
        () => [
          "DIFFERS (a read comment or its lines) src/other.ts",
          "DIFFERS tests/families/gen.mjs",
          `DIFFERS (a file with a TypeScript directive) ${MODES}`,
        ],
      ],
      // (two listed files judged: a comment in a generator, and types alone)
      "listed-files": [
        main,
        on(main, {
          "src/fixture.ts": fixture(undefined, "readonly (string | number)[]"),
          "tests/families/gen.mjs": `export const cases = [["source", "say 1"]];\n${COMMENT}`,
        }),
        2,
        () => ["not compared (types only) src/fixture.ts", "same tests/families/gen.mjs"],
      ],
      lockfile: differs(
        { "pnpm-lock.yaml": "lockfileVersion: '9.0'\n# Lock identity probe.\n" },
        "DIFFERS (an install input) pnpm-lock.yaml",
      ),
      "lock-workspace": differs(
        { "pnpm-workspace.yaml": "verifyDepsBeforeRun: install\n" },
        "DIFFERS (an install input) pnpm-workspace.yaml",
      ),
      "lock-npmrc": differs(
        { ".npmrc": "strict-peer-dependencies=true\n" },
        "DIFFERS (an install input) .npmrc",
      ),
      "lock-pnpmfile-cjs": differs(
        { ".pnpmfile.cjs": "module.exports = { hooks: {} };\n" },
        "DIFFERS (an install input) .pnpmfile.cjs",
      ),
      "lock-pnpmfile-mjs": differs(
        { ".pnpmfile.mjs": "export const hooks = {};\n" },
        "DIFFERS (an install input) .pnpmfile.mjs",
      ),
      "lock-patch": differs(
        { "patches/probe.patch": "A probe file under the pnpm install inputs.\n" },
        "DIFFERS (an install input) patches/probe.patch",
      ),
      combined: [
        main,
        on(main, {
          "src/fixture.ts": fixture() + COMMENT,
          [ORACLE]: oracle + COMMENT,
          "pnpm-workspace.yaml": "verifyDepsBeforeRun: error\n# Install configuration probe.\n",
        }),
        1,
        () => [
          "DIFFERS (an install input) pnpm-workspace.yaml",
          "same src/fixture.ts",
          `same ${ORACLE}`,
        ],
      ],
      // beyond the matrix: a listed path its commit lacks gives no key to compare
      "listed-missing": [
        main,
        on(main, { [LIST]: list([...listed, "tests/families/gone.mjs", MODES]) }),
        2,
        (landed) => [`not compared (listed at ${landed}, which lacks it) tests/families/gone.mjs`],
      ],
      // and an oracle file the landed tree lacks, where the entry that imports it is the same
      "oracle-file-gone": [
        on(main, {
          "tests/helpers/probe.ts": "export const probe = 1;\n",
          [ORACLE]: `${oracle}export { probe } from "./probe.js";\n`,
        }),
        on(main, { [ORACLE]: `${oracle}export { probe } from "./probe.js";\n` }),
        1,
        (_, replayed) => [
          `DIFFERS (the oracle library's probe.js only at ${replayed}) tests/helpers/probe.ts`,
        ],
      ],
      // and the list and the oracle library read as sx-fill reads them: a no-break space before an import, which
      // Python's `\s` matches; a list of no path, which gives no key; a list with CRLF line ends
      "oracle-import-spacing": [
        on(main, {
          "tests/helpers/probe.ts": "export const probe = 1;\n",
          [ORACLE]: `${oracle}export { probe } from\u{a0}"./probe.js";\n`,
        }),
        on(main, {
          "tests/helpers/probe.ts": "export const probe = 2;\n",
          [ORACLE]: `${oracle}export { probe } from\u{a0}"./probe.js";\n`,
        }),
        1,
        () => ["DIFFERS tests/helpers/probe.ts"],
      ],
      "manifest-no-path": [
        main,
        on(main, { [LIST]: HEADER }),
        2,
        (landed) => [`not compared (it names no path at ${landed}) ${LIST}`],
      ],
      "manifest-crlf": same(
        {
          [LIST]: list([...listed, MODES]).replaceAll("\n", "\r\n"),
          "src/fixture.ts": fixture() + COMMENT,
        },
        "src/fixture.ts",
      ),
    };
    // (eight at once: each run loads TypeScript)
    const members = Object.entries(cases);
    const verdict = ([member, [replayed, landed]]) =>
      new Promise((resolve) =>
        execFile(
          process.execPath,
          [SCRIPT, "--baseline", replayed, landed],
          { cwd: dir, encoding: "utf8" },
          (error, stdout) =>
            resolve([member, { status: error?.code ?? 0, lines: stdout.trimEnd().split("\n") }]),
        ),
      );
    const results = [];
    while (members.length > 0)
      results.push(...(await Promise.all(members.splice(0, 8).map(verdict))));
    for (const [member, result] of results) {
      const [replayed, landed, status, lines] = cases[member];
      const expected = lines(landed, replayed);
      const span = `in the baseline keys of ${replayed} and ${landed}`;
      assert.deepEqual(
        result,
        {
          status,
          lines: [...expected, `${expected.length} changed files ${span}, ${tail(expected)}`],
        },
        member,
      );
    }
    // (several landed commits on one replayed: each one's lines in turn, and the worst status)
    const byReplayed = Map.groupBy(Object.values(cases), ([replayed]) => replayed);
    const [replayed, many] = [...byReplayed].toSorted(([, a], [, b]) => b.length - a.length)[0];
    const several = sameCode(["--baseline", replayed, ...many.map(([, landed]) => landed)], {
      cwd: dir,
    });
    assert.ok(many.length > 1);
    assert.deepEqual(
      several.lines,
      results.filter(([member]) => cases[member][0] === replayed).flatMap(([, { lines }]) => lines),
    );
    assert.equal(
      several.status,
      [1, 2, 0].find((status) => many.some(([, , each]) => each === status)),
    );
    assert.equal(sameCode(["--baseline", main], { cwd: dir }).status, 3);
    assert.equal(sameCode(["--baseline", main, `${main}:src`], { cwd: dir }).status, 3);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
