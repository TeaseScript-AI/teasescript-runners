import assert from "node:assert/strict";
import test from "node:test";

import { compileProject, parse, validateSemantics } from "../../src/index.js";

// Where a source gives a name its lasting ID, and what it says to one that stands elsewhere, has another form, or is of
// two things (V30 §14).

/** Every error of `main.tease`, and of `other.tease` where there is one, by its place and the text it stands at. */
function told(main: string, other?: string) {
  const files = [{ path: "main.tease", source: main }];
  if (other !== undefined) files.push({ path: "other.tease", source: other });
  return compileProject(files).files.flatMap(({ path, diagnostics }) =>
    diagnostics
      .filter(({ severity }) => severity === "error")
      .map(({ code, message, span: { start, end } }) => {
        const text = (path === "main.tease" ? main : other!).slice(start.offset, end.offset);
        const file = path === "main.tease" ? "" : `${path}:`;
        return { error: `${file}${code} ${start.line + 1}:${start.column + 1} ${text}`, message };
      }),
  );
}

const errors = (main: string, other?: string) => told(main, other).map(({ error }) => error);

const VERA = 'speaker vera~h2v7d {\n  alias: "Vera"\n}\n';

test("a name can have a lasting ID where a save can point at it, and nowhere else", () => {
  for (const [right, wrong, at] of [
    ["let score~k3x9m = 0\nscore = 1", "let score = 0\nscore~k3x9m = 1", "2:6"],
    ["let score~k3x9m = 0\nsay score", "let score = 0\nsay score~k3x9m", "2:10"],
    ['const top~k3x9m = 5\nsay "${top}"', 'const top = 5\nsay "${top~k3x9m}"', "2:11"],
    ["function go~k3x9m { exit }\ngo()", "function go { exit }\ngo~k3x9m()", "2:3"],
    // The first word of a file, where the built-in `player` is made too.
    [
      'n = 1\nglobal n~k3x9m = 0\nsay as player "a"',
      'n~k3x9m = 1\nglobal n = 0\nsay as player "a"',
      "1:2",
    ],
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
    const { diagnostics } = validateSemantics(parse(`${wrong}\nexit`).program);
    assert.deepEqual(
      diagnostics.map(({ code }) => code),
      ["TSV082"],
      wrong,
    );
  }
  assert.deepEqual(
    errors("if true { global level~k3x9m = 0 }\nglobal const top~m4q8t = 5\nexit"),
    [],
  );
});

test("signs of another form are no lasting ID, wherever they stand", () => {
  for (const id of ["K3X9M", "k3x9", "k3x9ma", "k3xim", "k3xlm", "k3xom", "k3xum", "k3x9m~a7k2p"])
    assert.deepEqual(errors(`let score~${id} = 0\nexit`), [`TSV083 1:10 ~${id}`]);
  assert.deepEqual(errors("let score = 0\nsay score~k3x9\nexit"), ["TSV083 2:10 ~k3x9"]);
});

test("a lasting ID is of one thing in the whole project", () => {
  const main = "let left~w5n3c = 1\nexit";
  assert.deepEqual(errors(main, "let left~m4q8t = 1\nend"), []);
  const [twice, ...more] = told(main, "function praise~w5n3c { exit }");
  assert.equal(twice!.error, "other.tease:TSV084 1:16 ~w5n3c");
  assert.match(
    twice!.message,
    /^The function 'praise' has the same lasting ID as the variable 'left' on line 1 of main\.tease\./u,
  );
  assert.deepEqual(more, []);
});

test("a slip in a script with lasting IDs keeps the one error that names it", () => {
  // An error of the name stands at the name alone.
  assert.deepEqual(errors("let a~k3x9m = 1\nlet a~m4q8t = 2\nexit"), ["TSV001 2:5 a"]);
  assert.deepEqual(errors("let wait~k3x9m = 1\nexit"), ["TSV001 1:5 wait"]);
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
