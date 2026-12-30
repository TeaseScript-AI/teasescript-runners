import assert from "node:assert/strict";
import test from "node:test";

import { compileProject } from "../../src/index.js";

// Where a source gives a name its lasting ID, and what it says to one that stands elsewhere, has another form, or is of
// two things (V30 §14).

type Files = string | Readonly<Record<string, string>>;

/** Every error of a project, or of a `main.tease` alone, as `[file:]code line:column` and the text it stands at. */
function errors(files: Files): readonly string[] {
  const sources = typeof files === "string" ? { "main.tease": files } : files;
  return compileProject(
    Object.entries(sources).map(([path, source]) => ({ path, source })),
  ).files.flatMap(({ path, diagnostics }) =>
    diagnostics
      .filter(({ severity }) => severity === "error")
      .map(({ code, span: { start, end } }) => {
        const text = sources[path]!.slice(start.offset, end.offset);
        const file = path === "main.tease" ? "" : `${path}:`;
        return `${file}${code} ${start.line + 1}:${start.column + 1} ${text}`;
      }),
  );
}

const VERA = 'speaker vera~h2v7d {\n  alias: "Vera"\n}\n';

test("a name can have a lasting ID where a save can point at it, and nowhere else", () => {
  for (const [right, wrong, at] of [
    ["let score~k3x9m = 0\nscore = 1", "let score = 0\nscore~k3x9m = 1", "2:6"],
    ["let score~k3x9m = 0\nsay score", "let score = 0\nsay score~k3x9m", "2:10"],
    ['const top~k3x9m = 5\nsay "${top}"', 'const top = 5\nsay "${top~k3x9m}"', "2:11"],
    ["function go~k3x9m { exit }\ngo()", "function go { exit }\ngo~k3x9m()", "2:3"],
    ["global level~k3x9m = 0\nsay level", "global level = 0\nsay level~k3x9m", "2:10"],
    [`${VERA}speaker vera`, `${VERA}speaker vera~k3x9m`, "4:13"],
    ["let a~k3x9m = 0\nif true { let b = a }", "let a = 0\nif true { let b~k3x9m = a }", "2:16"],
    ["function go~k3x9m(a) { say a }", "function go(a~k3x9m) { say a }", "1:14"],
    ["let all~k3x9m = [1]\nfor a in all { say a }", "for a~k3x9m in [1] { say a }", "1:6"],
    ["label top", "label top~k3x9m", "1:10"],
    ["---\ntags: easy: 1\n---", "---\ntags: easy~k3x9m: 1\n---", "2:11"],
  ] as const) {
    assert.deepEqual(errors(`${right}\nexit`), [], right);
    assert.deepEqual(errors(`${wrong}\nexit`), [`TSV082 ${at} ~k3x9m`], wrong);
  }
  assert.deepEqual(
    errors("if true { global level~k3x9m = 0 }\nglobal const top~m4q8t = 5\nexit"),
    [],
  );
});

test("signs of another form are no lasting ID, wherever they stand", () => {
  for (const id of ["K3X9M", "k3x9", "k3x9ma", "k3xim", "k3xlm", "k3xom", "k3xum", "k3_9m"])
    for (const source of [`let score~${id} = 0\nexit`, `let score = 0\nsay score~${id}\nexit`])
      assert.deepEqual(
        errors(source).map((error) => error.replace(/ \d+:\d+/u, "")),
        [`TSV083 ~${id}`],
        source,
      );
  assert.deepEqual(errors("let score~k3x9m~a7k2p = 0\nexit"), ["TSV083 1:10 ~k3x9m~a7k2p"]);
});

test("a lasting ID is of one thing in the whole project", () => {
  const main = "let left~w5n3c = 1\nexit";
  assert.deepEqual(errors({ "main.tease": main, "b.tease": "let left~m4q8t = 1\nend" }), []);
  const twice = { "main.tease": main, "b.tease": "function praise~w5n3c { exit }" };
  assert.deepEqual(errors(twice), ["b.tease:TSV084 1:16 ~w5n3c"]);
  const [, file] = compileProject(
    Object.entries(twice).map(([path, source]) => ({ path, source })),
  ).files;
  assert.match(
    file!.diagnostics[0]!.message,
    /^The function 'praise' has the same lasting ID as the variable 'left' on line 1 of main\.tease\./u,
  );
});

test("a slip in a script with lasting IDs keeps the one error that names it", () => {
  // An error of the name stands at the name alone.
  assert.deepEqual(errors("let a~k3x9m = 1\nlet a~m4q8t = 2\nexit"), ["TSV001 2:5 a"]);
  for (const [source, expected] of [
    // Below a lost brace each `let` would stand in a block, where no name has an ID.
    ["let a~k3x9m = 1\nif true {\n  say a\nlet b~m4q8t = 2\nsay b\nexit", ["TSP007"]],
    ["function go~k3x9m\n  say 1\n}\nlet b~m4q8t = 2\nexit", ["TSP018"]],
    ["let a~k3x9m = [1 2]\nlet b~m4q8t = 2\nexit", ["TSP017"]],
  ] as const) {
    const plain = source.replaceAll(/~[0-9a-z]{5}/gu, "");
    const codes = (text: string) => errors(text).map((error) => error.split(" ")[0]);
    assert.deepEqual(codes(source), expected, source);
    assert.deepEqual(codes(plain), expected, plain);
  }
});
