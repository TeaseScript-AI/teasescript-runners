import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { filesNaming, filesToAdd, namingWords } from "./test-naming.mjs";

/** A checkout under a new temporary folder with `files` (path under it: text), each `tests/` test file also built. */
function checkout(t, files, { built = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), "test-naming-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const write = (path, text) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  for (const [path, text] of Object.entries(files)) {
    write(path, text);
    if (built && /^tests\/.*\.test\.ts$/u.test(path))
      write(`dist/${path.replace(/\.ts$/u, ".js")}`, "");
  }
  return root;
}

const under = (root, files) => files.map((file) => join(root, "dist", "tests", file));

test("a test file names a word as a whole identifier, in code or in a string", (t) => {
  const root = checkout(t, {
    "tests/code.test.ts": "const answers = askForm(fields);",
    "tests/values/source.test.ts": 'run("let a = askForm fields: {}\\nexit");',
    "tests/longer.test.ts": "askFormat(); taskForm(); $askForm; askForm$; askForm2;",
    "tests/helpers/forms.ts": "askForm",
    "tests/notes.md": "askForm",
  });
  assert.deepEqual(
    filesNaming(["askForm"], root).files,
    under(root, ["code.test.js", "values/source.test.js"]),
  );
});

test("several words select each file once, and count the files naming each word", (t) => {
  const root = checkout(t, {
    "tests/both.test.ts": "say(); askForm();",
    "tests/say.test.ts": "say();",
  });
  const { files, counts } = filesNaming(["askForm", "say", "askForm"], root);
  assert.deepEqual(files, under(root, ["both.test.js", "say.test.js"]));
  assert.deepEqual(
    [...counts],
    [
      ["askForm", 1],
      ["say", 2],
    ],
  );
});

test("a word no test file names is refused, also beside one that matches", (t) => {
  const root = checkout(t, { "tests/form.test.ts": "askForm();" });
  assert.throws(() => filesNaming(["askForm", "askFrom"], root), {
    message: "no test file names 'askFrom'",
  });
});

test("a selected test file with no compiled file is refused", (t) => {
  const root = checkout(t, { "tests/form.test.ts": "askForm();" }, { built: false });
  assert.throws(
    () => filesNaming(["askForm"], root),
    /dist\/tests\/form\.test\.js.*pnpm run build/u,
  );
});

test("a selected test file whose name Node would read as a glob is refused", (t) => {
  const root = checkout(t, { "tests/[a].test.ts": "askForm();" });
  assert.throws(() => filesNaming(["askForm"], root), /tests\/\[a\]\.test\.ts as a glob/u);
});

test("a selected file is added once, unless a named path is the same file in another spelling", (t) => {
  const root = checkout(t, { "tests/a.test.ts": "", "tests/b.test.ts": "" });
  const [a, b] = under(root, ["a.test.js", "b.test.js"]);
  symlinkSync(a, join(root, "link.test.js"));
  assert.deepEqual(filesToAdd([], [join(root, "link.test.js")], [a, b]), [b]);
});

test("a named folder, or one file named twice in two spellings, is refused", (t) => {
  const root = checkout(t, { "tests/a.test.ts": "" });
  const [a] = under(root, ["a.test.js"]);
  assert.throws(() => filesToAdd([], [join(root, "dist", "tests")], [a]), /not the folder/u);
  // Node reads a path that names a folder as that folder before it globs, also where the glob matches a file.
  mkdirSync(join(root, "dist", "tests", "[a].test.js"));
  assert.throws(
    () => filesToAdd([join(root, "dist", "tests", "[a].test.js")], [a], [a]),
    /not the folder/u,
  );
  symlinkSync(a, join(root, "link.test.js"));
  assert.throws(
    () => filesToAdd([], [a, join(root, "link.test.js")], [a]),
    /are one file; name it once/u,
  );
});

test("the words end at the first argument that is not an identifier, and there must be one", () => {
  assert.deepEqual(namingWords(["askForm", "$say", "dist/tests/a.test.js", "b"]), {
    words: ["askForm", "$say"],
    rest: ["dist/tests/a.test.js", "b"],
  });
  assert.deepEqual(namingWords(["say", "--test-only"]).rest, ["--test-only"]);
  assert.throws(() => namingWords(["dist/tests/a.test.js"]), /at least one word/u);
  assert.throws(() => namingWords([]), /at least one word/u);
});
