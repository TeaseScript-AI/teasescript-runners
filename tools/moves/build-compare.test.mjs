import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const tool = fileURLToPath(new URL("./build-compare.mjs", import.meta.url));

/** A scratch folder of `t`'s own (`root`): `tree(name, files)` writes a tree in it; `run` runs the tool. */
function workspace(t) {
  const root = mkdtempSync(join(tmpdir(), "build-compare-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const tree = (name, files) => {
    for (const [file, text] of Object.entries(files)) {
      mkdirSync(dirname(join(root, name, file)), { recursive: true });
      writeFileSync(join(root, name, file), text);
    }
    return join(root, name);
  };
  const run = (...args) => spawnSync(process.execPath, [tool, ...args], { encoding: "utf8" });
  return { root, tree, run };
}

test("two trees are `same` only when every file is in both, byte for byte; each file apart is named", (t) => {
  const { root, tree, run } = workspace(t);
  const files = { "a.js": "export const a = 1;\n", "deep/b.js": "export const b = 2;\n" };
  const base = tree("base", files);
  const same = run(base, tree("same", files));
  assert.equal(same.status, 0, same.stderr);
  assert.equal(same.stdout, "same: 2 files\n");
  // (a link in a tree's path is followed before `..`: `link/../dist` is `real/dist`, not `./dist`)
  tree("dist", files);
  tree("real/dist", { ...files, "a.js": "export const a = 2;\n" });
  mkdirSync(join(root, "real/sub"));
  symlinkSync("real/sub", join(root, "link"));
  const linked = run(`${root}/link/../dist`, base);
  assert.equal(linked.status, 1, linked.stdout);
  assert.match(linked.stdout, /^differs: a\.js$/mu);
  // (names by their bytes: a literal U+FFFD is a valid name; a byte that is not UTF-8 is refused)
  writeFileSync(join(tree("valid", files), "\uFFFD.js"), "x");
  writeFileSync(join(tree("valid-too", files), "\uFFFD.js"), "x");
  const valid = run(join(root, "valid"), join(root, "valid-too"));
  assert.equal(valid.stdout, "same: 3 files\n", valid.stderr);
  writeFileSync(Buffer.from(`${tree("invalid", files)}/\xff.js`, "latin1"), "x");
  const invalid = run(join(root, "invalid"), base);
  assert.equal(invalid.status, 2, invalid.stdout);
  assert.match(invalid.stderr, /a name that is not UTF-8$/mu);
  const fewer = run(base, tree("fewer", { "a.js": files["a.js"] }));
  assert.equal(fewer.status, 1, fewer.stderr);
  assert.match(fewer.stdout, /^only in base: deep\/b\.js$/mu);
  const apart = run(
    base,
    tree("apart", { "a.js": "export const a = 1; \n", "deep/c.js": "export const c = 3;\n" }),
  );
  assert.equal(apart.status, 1, apart.stderr);
  assert.equal(
    apart.stdout,
    "differs: a.js\nonly in head: deep/c.js\nonly in base: deep/b.js\n" +
      "files: base 2, head 2; identical 0, differ 1, only in head 1, only in base 1\n",
  );
});

test("--rename pairs a renamed folder's or file's base files with the head's; a rename that pairs nothing, or two, cannot run", (t) => {
  const { tree, run } = workspace(t);
  const base = tree("base", {
    "runtime/evaluation/a.js": "a\n",
    "runtime/evaluation/deep/b.js": "b\n",
    "runtime/old.js": "o\n",
    "keep.js": "k\n",
  });
  const head = tree("head", {
    "runtime/expression-rules/a.js": "a\n",
    "runtime/expression-rules/deep/b.js": "b\n",
    "runtime/new.js": "o\n",
    "keep.js": "k\n",
  });
  const renames = [
    "--rename",
    "runtime/evaluation/=runtime/expression-rules/",
    "--rename",
    "runtime/old.js=runtime/new.js",
  ];
  const same = run(...renames, base, head);
  assert.equal(same.status, 0, same.stderr);
  assert.equal(same.stdout, "same: 4 files, 3 renamed\n");
  // negative: without --rename, the renamed files are each in one tree only
  const unmapped = run(base, head);
  assert.equal(unmapped.status, 1, unmapped.stderr);
  assert.match(unmapped.stdout, /only in head 3, only in base 3$/mu);
  const changed = tree("changed", {
    "runtime/expression-rules/a.js": "a changed\n",
    "runtime/expression-rules/deep/b.js": "b\n",
    "runtime/new.js": "o\n",
    "keep.js": "k\n",
  });
  const differs = run(...renames, base, changed);
  assert.equal(differs.status, 1, differs.stderr);
  assert.match(
    differs.stdout,
    /^differs: runtime\/expression-rules\/a\.js \(base runtime\/evaluation\/a\.js\)$/mu,
  );
  const cannot = (args, message) => {
    const ran = run(...args, base, head);
    assert.equal(ran.status, 2, ran.stdout);
    assert.match(ran.stderr, message);
  };
  cannot(
    ["--rename", "runtime/nothing/=runtime/x/"],
    /--rename runtime\/nothing\/: names no base file/u,
  );
  cannot(
    ["--rename", "runtime/=r/", "--rename", "runtime/evaluation/=runtime/expression-rules/"],
    /named by two --rename/u,
  );
  cannot(["--rename", "runtime/old.js=keep.js"], /keep\.js: the name of two base files/u);
  cannot(["--rename", "runtime/evaluation/=runtime/x.js"], /--rename takes OLD=NEW/u);
  for (const pair of [
    "runtime/old.js=./runtime/new.js",
    "runtime//evaluation/=x/",
    "keep.js=keep.js",
  ])
    cannot(["--rename", pair], /--rename takes OLD=NEW/u);
  // (a leading U+FEFF is part of a name, so OLD names only the file spelled so)
  const marked = tree("marked", { "\uFEFFold.js": "o\n" });
  const plain = tree("plain", { "new.js": "o\n" });
  const unmarked = run("--rename", "old.js=new.js", marked, plain);
  assert.equal(unmarked.status, 2, unmarked.stdout);
  assert.match(unmarked.stderr, /--rename old\.js: names no base file/u);
  const both = tree("both", { "old.js": "o\n", "\uFEFFold.js": "o\n" });
  const kept = run("--rename", "old.js=new.js", both, plain);
  assert.equal(kept.status, 1, kept.stderr);
  assert.match(kept.stdout, /^only in base: \uFEFFold\.js$/mu);
});
