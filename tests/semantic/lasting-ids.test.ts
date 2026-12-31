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
    ["let score~k3x9m = 0\nscore = 1\nsay score", "let score = 0\nscore~k3x9m = 1", "2:6"],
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
    [
      `${VERA}let all = [timer async 5 s { speaker vera}]`,
      `${VERA}let all = [timer async 5 s { speaker vera~k3x9m}]`,
      "4:42",
    ],
    ["let a~k3x9m = 0\nif true { let b = a }", "let a = 0\nif true { let b~k3x9m = a }", "2:16"],
    ["function go~k3x9m(a) { say a }", "function go(a~k3x9m) { say a }", "1:14"],
    ["let all~k3x9m = [1]\nfor a in all { say a }", "for a~k3x9m in [1] { say a }", "1:6"],
    ["label top", "label top~k3x9m", "1:10"],
    ["---\ntags: easy: 1\n---", "---\ntags: easy~k3x9m: 1\n---", "2:11"],
  ] as const) {
    assert.deepEqual(errors(`${right}\nexit`), [], right);
    assert.deepEqual(errors(`${wrong}\nexit`), [`TSV093 ${at} ~k3x9m`], wrong);
  }
  // Whoever checks a program alone hears of its IDs too.
  const { diagnostics } = validateSemantics(parse("let a = 0\nsay a~k3x9m\nexit").program);
  assert.deepEqual(
    diagnostics.map(({ code }) => code),
    ["TSV093"],
  );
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

test("a lasting ID with a wrong sign in it is one error, whatever that sign is as code", () => {
  const LET = ["let score", " = 0"] as const;
  for (const [id, [before, after]] of [
    // no character of the language, an operator, the start of a text, a closing brace
    ["k3€9m", LET],
    ["\u00a03x9m", LET],
    ["k3-9m", ["let score", ": integer = 0"]],
    ["!3x9m", LET],
    ['k3"9m', LET],
    ["k3x9}", LET],
    // a sign that a declaration goes on with, and a blank, over a sign or between two
    ["k3=x9m", LET],
    ["k3 9m", LET],
    // either, in each other declaration
    ...(
      [
        ["global const score", ": integer = 0"],
        ["function go", "(a) { say a }"],
        ["global function go", " { exit }"],
        ["speaker vera", ' { alias: "V" }'],
        ["enum mood", " { calm, angry }"],
      ] as const
    ).flatMap((made) => [["k3x!m", made] as const, ["k3:9m", made] as const]),
  ] as const) {
    const at = before.length + 1;
    const source = `${before}~${id}${after}\nexit`;
    assert.deepEqual(errors(source), [`TSV083 1:${at} ~${id}`], source);
  }
  // A parenthesis or a brace typed before the one that opens the parameters or the block.
  assert.deepEqual(errors("function go~k3(9m(a) { say a }\nexit"), ["TSV083 1:12 ~k3(9m"]);
  assert.deepEqual(errors("function go~k3{9m { exit }\nexit"), ["TSV083 1:12 ~k3{9m"]);
  assert.deepEqual(errors("function go~k3{9m(a) { say a }\nexit"), ["TSV083 1:12 ~k3{9m"]);
  // An '=' that makes another sign with the one before or behind it.
  assert.deepEqual(errors("let score~=3x9m = 0\nexit"), ["TSV083 1:10 ~=3x9m"]);
  assert.deepEqual(errors("let score~k3x9==0\nexit"), ["TSV083 1:10 ~k3x9="]);
  // The block on the next line.
  assert.deepEqual(errors("function go~k3:9m\n{ exit }\nexit"), ["TSV083 1:12 ~k3:9m"]);
  // Beside an error of the parser, which comes first in the text or later.
  assert.deepEqual(errors("let a = [1 2]\nlet b~k3x!m = 0\nexit").toSorted(), [
    "TSP017 1:12 ",
    "TSV083 2:6 ~k3x!m",
  ]);
  assert.deepEqual(errors("let b~k3:9m = 0\nlet a = [1 2]\nexit").toSorted(), [
    "TSP017 2:12 ",
    "TSV083 1:6 ~k3:9m",
  ]);
  assert.deepEqual(errors("let score~k3:9m /* note */ = [1 2]\nexit").toSorted(), [
    "TSP017 1:33 ",
    "TSV083 1:10 ~k3:9m",
  ]);
  // Where the parser reads the file once more for another slip: a word with a capital, a text that is not closed.
  assert.deepEqual(
    errors("let b~k3:9m = 0\nSay b\nexit"),
    ["TSV083 1:6 ~k3:9m", ...errors("let b~k3x9m = 0\nSay b\nexit")].toSorted(),
  );
  assert.deepEqual(errors('let b~k3:9m = 0\nsay "b\nexit').toSorted(), [
    'TSL003 2:5 "b',
    "TSV083 1:6 ~k3:9m",
  ]);
});

test("behind a '~' in a declaration, what goes on with it is no sign of the ID", () => {
  for (const line of [
    "let score~k3x9m=0",
    "let score~k3x9m:integer=0",
    "function go~k3x9m{ exit }",
    'speaker vera~h2v7d{ alias: "V" }',
    "let score~k3x9m = 0 // k3x9m!",
  ])
    assert.deepEqual(errors(`${line}\nexit`), [], line);
  // Another word behind a whole ID.
  assert.deepEqual(errors("let a~k3x9m,b = 1\nexit"), ["TSP014 1:12 "]);
  // An ID that is too short, and its type or its parameter behind it.
  assert.deepEqual(errors("let day~k3x:date = getDate()\nexit"), ["TSV083 1:8 ~k3x"]);
  assert.deepEqual(errors("let day~k:date = getDate()\nexit"), ["TSV083 1:8 ~k"]);
  assert.deepEqual(errors("let score~k3x:points = 1\nexit"), [
    "TSP021 1:15 points",
    "TSV083 1:10 ~k3x",
  ]);
  assert.deepEqual(errors('speaker vera~h2v7.alias = "V"\nexit'), [
    "TSP002 1:18 ",
    "TSV083 1:13 ~h2v7",
  ]);
  assert.deepEqual(errors("function go~k3x(ab) { say ab }\nexit"), ["TSV083 1:12 ~k3x"]);
  assert.deepEqual(errors("function go~k3x(ab: integer) { say ab }\nexit"), ["TSV083 1:12 ~k3x"]);
  assert.deepEqual(errors("function go~k3x{by(1) }\nfunction by(a) { say a }\nexit"), [
    "TSV083 1:12 ~k3x",
  ]);
  for (const line of [
    'function go~k3{say { name: "Bo" } }',
    'function go~k3x(ab: string = "Hello ${1}") { say ab }',
  ])
    assert.deepEqual(errors(`${line}\nexit`), [`TSV083 1:12 ${/~\w+/u.exec(line)![0]}`], line);
  // The same with a slip of its own further on, or in the parameters.
  assert.deepEqual(errors("function go~k3(ab: string) { say [1 2] }\nexit").toSorted(), [
    "TSP017 1:37 ",
    "TSV083 1:12 ~k3",
  ]);
  const slip = 'function go~k3x(ab: string = "a" { say ab }';
  assert.deepEqual(errors(`${slip}\nexit`).toSorted(), ["TSP017 1:33 ", "TSV083 1:12 ~k3x"]);
  assert.deepEqual(errors(`let b~k3:9m = 0\n${slip}\nexit`).toSorted(), [
    "TSP017 2:33 ",
    "TSV083 1:6 ~k3:9m",
    "TSV083 2:12 ~k3x",
  ]);
  // Below a line that is not finished, where the parser first passes over the head of a declaration.
  for (const [line, at] of [
    ["function go~k:date { return getDate() }", "3:12 ~k"],
    ['function go~k3{say { name: "Bo" } }', "3:12 ~k3"],
    ["let day~k:date? = null", "3:8 ~k"],
  ] as const)
    assert.deepEqual(
      errors(`function show~k3(9m\n{ say 1 }\n${line}\nexit`),
      ["TSV083 1:14 ~k3(9m", `TSV083 ${at}`],
      line,
    );
  // No sign of the ID is left.
  assert.deepEqual(errors("let day~:date = getDate()\nexit"), ["TSV083 1:8 ~"]);
  // A '~' that makes no name's ID stays what it was.
  for (const line of ["let score ~= 0", "let score~ = 0", "let score = 3 ~ 4", "score~!3x9m = 0"])
    assert.ok(
      !errors(`let a = 0\n${line}\nexit`).some((error) => error.startsWith("TSV083")),
      line,
    );
});

test("a fix for a name with a lasting ID keeps that ID", () => {
  for (const source of [
    "let score~k3x9m: integer = 0\nscore = null\nexit",
    'let score~k3x9m = load("k", default: null)\nexit',
    'let score~k3x9m = "a"\nscore = 10\nexit',
  ]) {
    const [first] = told(source);
    const type = /before '=' in (?:the|its) declaration, as in '(: [^']+)'/u.exec(
      first!.message,
    )?.[1];
    assert.ok(type !== undefined, first!.message);
    assert.ok(!/(?:let|const|global) /u.test(first!.message), first!.message);
    const mended = source.replace(/(~k3x9m)(?:: \w+)? =/u, `$1${type} =`);
    assert.deepEqual(errors(mended), [], mended);
  }
});

test("a lasting ID is of one thing in the whole project", () => {
  const main = "let left~w5n3c = 1\nexit";
  assert.deepEqual(errors(main, "let left~m4q8t = 1\nend"), []);
  const [twice, ...more] = told(main, "function praise~w5n3c { exit }");
  assert.equal(twice!.error, "other.tease:TSV084 1:16 ~w5n3c");
  assert.match(
    twice!.message,
    /^'~w5n3c' stands on the variable 'left' on line 1 of main\.tease and on the function 'praise' on line 1, /u,
  );
  assert.deepEqual(more, []);
  // A use of a name is of the thing with that ID that its file makes by the name, else of one that only the creator knows.
  const [use, ...none] = told("let left~w5n3c = 1\nsay left~w5n3c\nexit");
  assert.match(use!.message, /'left' has '~w5n3c' there, on line 1\. Write 'left' here\.$/u);
  assert.deepEqual(none, []);
  assert.deepEqual(errors("let left~w5n3c = 1\nlet right = 2\nsay right~w5n3c\nexit"), [
    "TSV084 3:10 ~w5n3c",
  ]);
  const [had, ...others] = told("let left = 1\nsay left~w5n3c\nexit");
  assert.equal(had!.error, "TSV093 2:9 ~w5n3c");
  assert.deepEqual(others, []);
  assert.match(
    had!.message,
    / What had '~w5n3c' in your previous version\? Put it back there first, and then write 'left' here\.$/u,
  );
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
